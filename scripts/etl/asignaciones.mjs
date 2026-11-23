// Consola ETL de asignaciones iniciales (bugs/ETL/asignaciones/plan_v2.md): plan → preflight → apply → verify → restore.
// Reutiliza la configuración, el destino y las guardas de F3. `plan`, `preflight` y `verify` solo leen; `apply` y `restore`
// escriben una sola transacción y exigen --write, la ventana ETL_ASIG_WINDOW_CONFIRMED=<ref> y el SHA aprobado.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { Fase1Error, makeRedactor } from "./fase1-db.mjs";
import { acquireLock, readJournal, writeJournal } from "./fase1.mjs";
import { assertTarget, exitCodeFor, journalPathFor, parseConfig, resolveStateDir } from "./fase3.mjs";
import { fingerprint, readInput } from "./fase3-input.mjs";
import { declared } from "./snapshot-manifest.mjs";
import { createAsignacionesDbAdapter } from "./asignaciones-db.mjs";
import {
  TERMINAL_OVERRIDES, applyResolutions, buildUniverse, classifyPairs, collectCandidates, distribute, f3JournalProblem, freezePlan, planDates, planHash,
  preservedColumnsProblem, reconcileExisting, sha256Hex, stable, targetProblems, validatePlan,
} from "./asignaciones-rules.mjs";

export const STATES = Object.freeze(["PENDIENTE", "PLAN_CONGELADO", "PREFLIGHT_VALIDADO", "RESPALDADO", "APLICADO", "VERIFICADO", "REVERTIDO", "RECONCILIACION_REQUERIDA"]);
export const COMMANDS = Object.freeze(["plan", "preflight", "apply", "verify", "restore"]);
// RESPALDADO no está aquí: ahí el COMMIT pudo haberse confirmado y re-planear (y luego respaldar de nuevo) perdería la imagen previa.
// Solo se permite si el destino sigue idéntico al respaldo (ver runPlan).
const PLAN_OVERWRITABLE = ["PENDIENTE", "PLAN_CONGELADO", "PREFLIGHT_VALIDADO", "REVERTIDO"];
const blocked = (message) => { throw new Fase1Error("BLOQUEADO", message); };
const config_ = (message) => { throw new Fase1Error("CONFIG", message); };
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

export const artifactPaths = (stateDir, installationId) => {
  const base = path.join(stateDir, `asignaciones-${installationId}`);
  return { journal: `${base}.journal.json`, plan: `${base}.plan.json`, resoluciones: `${base}.resoluciones.json`, respaldo: `${base}.respaldo.json`, verify: `${base}.verify.json`, excepciones: `${base}.excepciones.json` };
};
const DEFAULT_FS = { mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync };
/**
 * Escritura atómica y durable: el contenido llega a disco (fsync) antes del rename y el directorio se sincroniza después, igual que writeJournal.
 * El respaldo se escribe así antes de cualquier DML: un corte de energía tras el COMMIT no puede dejar un journal RESPALDADO con un respaldo vacío.
 */
export const writeJsonAtomic = (file, value, io = DEFAULT_FS) => {
  io.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const fd = io.openSync(tmp, "w", 0o600);
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  try {
    // writeSync puede escribir menos de lo pedido (disco lleno, interrupciones): se repite hasta completar y se aborta si no avanza.
    for (let offset = 0; offset < data.length;) {
      const written = io.writeSync(fd, data, offset, data.length - offset);
      if (!(written > 0)) throw new Error(`escritura incompleta de ${file}: ${offset} de ${data.length} bytes`);
      offset += written;
    }
    io.fsyncSync(fd);
  } finally { io.closeSync(fd); }
  io.renameSync(tmp, file);
  try { const dirFd = io.openSync(path.dirname(file), "r"); try { io.fsyncSync(dirFd); } finally { io.closeSync(dirFd); } } catch (error) {
    // Solo se ignora lo que Windows reporta al abrir un directorio; un EIO u otro fallo real tras el rename se propaga (el respaldo no estaría durable).
    if (!DIRECTORY_SYNC_UNSUPPORTED.has(error?.code)) throw error;
  }
};
/** Vínculo del journal de F3 con la instalación, el proyecto y el manifiesto configurados (mismo criterio que fase3.mjs). */
const f3Binding = (config) => ({ installationId: config.installationId, projectRef: config.expectedProjectRef, snapshotManifestSha256: config.manifest?.sha256 });
/** Errores de "no se puede abrir o sincronizar un directorio" (Windows): los únicos que se ignoran al sincronizar la entrada del directorio. */
const DIRECTORY_SYNC_UNSUPPORTED = new Set(["EISDIR", "EPERM", "EACCES", "EINVAL", "ENOTSUP", "EBADF"]);
/** Un --out nunca puede apuntar a un artefacto de la instalación, al journal de F3 ni a un archivo de entrada (R-13). */
const sameFile = (a, b) => (process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b);
export function assertOutputNotProtected(ctx, out) {
  const protectedFiles = [...Object.values(ctx.paths), journalPathFor(ctx.stateDir, ctx.config.installationId), ...Object.values(ctx.config.inputs ?? {}).filter((value) => typeof value === "string")];
  const target = path.resolve(out);
  if (protectedFiles.some((file) => sameFile(path.resolve(file), target))) blocked(`--out apunta a un archivo protegido (${target}): el plan, el respaldo, el journal, las resoluciones y las entradas no se sobrescriben; elija otra ruta`);
}

export function createContext({ config, env = process.env, stateDir, db, log = console.log } = {}) {
  return { config, env, stateDir, db: db ?? createAsignacionesDbAdapter({ env }), log, paths: artifactPaths(stateDir, config.installationId) };
}
const loadJournal = (ctx) => readJournal(ctx.paths.journal, { states: STATES }) ?? { version: 1, installationId: ctx.config.installationId, projectRef: ctx.config.expectedProjectRef, state: "PENDIENTE" };
const saveJournal = (ctx, patch) => { const current = loadJournal(ctx); ctx.journal = writeJournal(ctx.paths.journal, { ...current, ...patch }); return ctx.journal; };
function requireWrite(ctx, flags) {
  if (!flags.write) config_("esta orden escribe en el destino: agregue --write");
  if (ctx.env.ETL_ASIG_WINDOW_CONFIRMED !== ctx.config.expectedProjectRef) config_(`falta ETL_ASIG_WINDOW_CONFIRMED=${ctx.config.expectedProjectRef} (ventana de escritura)`);
}

/** Carga un plan congelado y comprueba que es íntegro y de esta instalación. */
export function loadPlan(ctx, file) {
  if (!file || !existsSync(file)) config_("falta --intent <plan.json> (o el archivo no existe)");
  const plan = readJson(file);
  if (plan.kind !== "asignaciones" || plan.version !== 1) blocked("el archivo no es un plan de asignaciones v1");
  if (plan.sha256 !== planHash(plan)) blocked("plan.json alterado: su SHA-256 no coincide con su contenido");
  if (plan.installationId !== ctx.config.installationId || plan.projectRef !== ctx.config.expectedProjectRef) blocked("el plan es de otra instalación o de otro proyecto");
  return plan;
}

// ---------------------------------------------------------------------------------------------
// plan (solo lectura)
const uniq = (list) => [...new Set(list)].sort();
export async function gatherPlan(ctx, { resolucionesFile = null } = {}) {
  const { config, db } = ctx;
  const f3Path = journalPathFor(ctx.stateDir, config.installationId);
  const f3Journal = existsSync(f3Path) ? readJson(f3Path) : null;
  const clientRows = readInput(config.inputs.clientEngagements, "clientEngagements", { manifest: config.manifest });
  const clientFingerprint = fingerprint(clientRows);
  let expectedCount;
  try { expectedCount = declared(config.environment, config.manifest.f3?.clientEngagements, "f3.clientEngagements"); } catch (error) { blocked(error.message); }
  const entries = f3Journal?.units?.["client-engagements"]?.result?.engagements;
  const adminCots = (f3Journal?.units?.["administrative-engagements"]?.result?.engagements ?? []).map((entry) => entry.sourceKey);
  const universeIdsFromJournal = Array.isArray(entries) ? entries.map((entry) => entry.engagementId) : [];
  const dbFacts = universeIdsFromJournal.length ? await db.readUniverseFacts(universeIdsFromJournal) : [];
  const universe = buildUniverse({ journal: f3Journal, clientRows, clientFingerprint, expectedCount, adminCots, dbFacts, binding: f3Binding(config) });
  const { byEngagement: datesByEngagement, startsAfterWindow } = planDates({ universe, clientRows, manifest: config.manifest, environment: config.environment });

  const hours = await db.readOctoberHours(universe.ids);
  const pairs = collectCandidates({ team: universe.engagements.map((entry) => entry.facts), hours });
  const resolutions = resolucionesFile ? readJson(resolucionesFile) : [];
  if (!Array.isArray(resolutions)) blocked("resoluciones.json debe ser un arreglo");
  const staffIds = uniq([...pairs.map((pair) => pair.staffId), ...resolutions.map((resolution) => resolution?.staffId).filter(Boolean)]);
  const staffRows = await db.readStaff(staffIds);
  const staffById = new Map(staffRows.map((row) => [row.staff_id, row]));
  const categoryPractice = new Map((await db.readCategoriesByPractice()).map((row) => [row.category_id, Number(row.practica)]));
  const engagementPractice = new Map(universe.engagements.map((entry) => [entry.engagementId, entry.facts.practica === null || entry.facts.practica === undefined ? null : Number(entry.facts.practica)]));
  const classified = classifyPairs({ pairs, staffById, categoryPractice, engagementPractice });
  const { pairs: resolved, unresolved } = applyResolutions({ classified, resolutions, staffById, categoryPractice, engagementPractice, engagementByCot: new Map(universe.engagements.map((entry) => [entry.cot, entry.engagementId])) });
  if (unresolved.length) {
    const report = unresolved.map((pair) => ({ cot: universe.byId.get(pair.engagementId).cot, staffId: pair.staffId, reason: pair.reason, roles: pair.roles, octoberHours: pair.octoberHours }));
    writeJsonAtomic(ctx.paths.excepciones, { generatedAt: new Date().toISOString(), exceptions: report });
    blocked(`${unresolved.length} excepciones de elegibilidad sin resolver (${ctx.paths.excepciones}); resuélvalas una por una en resoluciones.json y vuelva a planear`);
  }
  const included = resolved.filter((pair) => pair.class === "INCLUIDA");
  const targets = distribute({ included, datesByEngagement, universe });
  const existing = await db.readExistingAssignments(universe.ids);
  const operations = reconcileExisting({ targets, existing, universeIds: universe.ids });
  const allStaffIds = uniq([...staffIds, ...targets.map((target) => target.staffId)]);
  const snapshot = await db.readSnapshot({ universe: universe.ids, staffIds: allStaffIds });
  // Si algo del destino cambió mientras se planeaba, el plan mezclaría dos estados: se rechaza.
  // También los hechos del encargo (gerente, equipo, fechas, estado): son los que eligen personas y fechas, y la huella los incluye.
  // Se compara como conjunto: el orden en que la base devuelve las filas no es un cambio del destino (además las lecturas ya van ordenadas).
  const asSet = (rows) => stable([...rows].map((row) => stable(row)).sort());
  if (asSet(await db.readUniverseFacts(universeIdsFromJournal)) !== asSet(dbFacts) || asSet(await db.readExistingAssignments(universe.ids)) !== asSet(existing) || asSet(await db.readOctoberHours(universe.ids)) !== asSet(hours) || asSet(await db.readStaff(staffIds)) !== asSet(staffRows)) blocked("el destino cambió mientras se calculaba el plan; vuelva a ejecutar plan");

  const plan = {
    version: 1, kind: "asignaciones", installationId: config.installationId, projectRef: config.expectedProjectRef, environment: config.environment,
    generatedAt: new Date().toISOString(),
    universe: { count: universe.ids.length, engagementIds: universe.ids, cots: universe.engagements.map((entry) => entry.cot) },
    inputs: { clientEngagementsFingerprint: clientFingerprint, manifestSha256: config.manifest.sha256 ?? null, resolucionesSha256: resolucionesFile ? sha256Hex(stable(resolutions)) : null },
    state: { stateHash: snapshot.stateHash, staffIds: allStaffIds, universeImage: snapshot.universeImage },
    summary: {
      candidatePairs: pairs.length, included: included.length, inactive: resolved.filter((pair) => pair.class === "INACTIVA").length, excluded: resolved.filter((pair) => pair.class === "EXCLUIDA").length,
      people: new Set(targets.map((target) => target.staffId)).size, startsAfterWindow,
      existingRows: existing.length, updates: operations.updates.length, inserts: operations.inserts.length, deletes: operations.deletes.length, unchanged: operations.unchanged.length,
    },
    omitted: resolved.filter((pair) => ["INACTIVA", "EXCLUIDA"].includes(pair.class)).map((pair) => ({ cot: universe.byId.get(pair.engagementId).cot, staffId: pair.staffId, class: pair.class, roles: pair.roles, octoberHours: pair.octoberHours })),
    targets, operations,
  };
  validatePlan(plan);
  return freezePlan(plan);
}

export async function runPlan(ctx, flags = {}) {
  const journal = loadJournal(ctx);
  const out = flags.out ? path.resolve(flags.out) : ctx.paths.plan;
  if (flags.out) assertOutputNotProtected(ctx, out);
  if (!flags.out && journal.state === "RESPALDADO") {
    const saved = loadBackup(ctx);
    const current = (await ctx.db.readSnapshot({ universe: saved.universe, staffIds: [] })).universeImage;
    if (current !== saved.imageHash) blocked("la instalación está en RESPALDADO y el destino ya no es el del respaldo (el apply pudo confirmarse): no se reescribe el plan ni el respaldo; ejecute apply para conciliar o use --out <archivo> para un plan de comprobación");
  } else if (!flags.out && !PLAN_OVERWRITABLE.includes(journal.state)) blocked(`la instalación está en ${journal.state}: no se reescribe el plan aplicado; use --out <archivo> para un plan de comprobación`);
  const resolucionesFile = flags.resoluciones ?? (existsSync(ctx.paths.resoluciones) ? ctx.paths.resoluciones : null);
  const plan = await gatherPlan(ctx, { resolucionesFile });
  writeJsonAtomic(out, plan);
  if (!flags.out) saveJournal(ctx, { state: "PLAN_CONGELADO", planSha256: plan.sha256, planFile: out, backupSha256: null, applied: null, verified: null, restored: null });
  ctx.log(`plan ${plan.summary.people} personas · ${plan.targets.length} asignaciones · ${plan.summary.updates} actualizar / ${plan.summary.inserts} insertar / ${plan.summary.deletes} borrar / ${plan.summary.unchanged} sin cambio`);
  ctx.log(`OT con inicio posterior al 01/11/2026: ${plan.summary.startsAfterWindow} · inactivas omitidas: ${plan.summary.inactive} · excluidas por resolución: ${plan.summary.excluded}`);
  ctx.log(`archivo: ${out}`); ctx.log(`SHA-256 (se aprueba con este valor): ${plan.sha256}`);
  return plan;
}

// ---------------------------------------------------------------------------------------------
// preflight (solo lectura)
async function assertSourcesUnchanged(ctx, plan) {
  const f3Path = journalPathFor(ctx.stateDir, ctx.config.installationId);
  const f3Journal = existsSync(f3Path) ? readJson(f3Path) : null;
  const closed = f3JournalProblem(f3Journal, f3Binding(ctx.config)); if (closed) blocked(closed);
  const ids = (f3Journal.units?.["client-engagements"]?.result?.engagements ?? []).map((entry) => entry.engagementId).sort();
  if (stable(ids) !== stable(plan.universe.engagementIds)) blocked("el universo del journal F3 ya no es el del plan");
  const rows = readInput(ctx.config.inputs.clientEngagements, "clientEngagements", { manifest: ctx.config.manifest });
  if (fingerprint(rows) !== plan.inputs.clientEngagementsFingerprint) blocked("el CSV de encargos de cliente cambió desde el plan");
}
export async function runPreflight(ctx, flags = {}) {
  const plan = loadPlan(ctx, flags.intent);
  const journal = loadJournal(ctx);
  if (journal.planSha256 && journal.planSha256 !== plan.sha256) blocked("el plan indicado no es el congelado en el journal; regenere el plan");
  if (!["PLAN_CONGELADO", "PREFLIGHT_VALIDADO", "RESPALDADO"].includes(journal.state)) blocked(`preflight exige un plan congelado (estado ${journal.state})`);
  ctx.db.guard?.(ctx.config);
  await assertSourcesUnchanged(ctx, plan);
  const facts = await ctx.db.readTargetFacts(ctx.config.technicalAdminId);
  const problems = targetProblems(facts);
  const universeFacts = await ctx.db.readUniverseFacts(plan.universe.engagementIds);
  if (universeFacts.length !== plan.universe.count) problems.push(`${universeFacts.length} de ${plan.universe.count} encargos existen en el destino`);
  const terminal = universeFacts.filter((row) => TERMINAL_OVERRIDES.includes(Number(row.engagement_state_override)));
  if (terminal.length) problems.push(`${terminal.length} encargos Cancelados, Finalizados o en override 9: no aceptan escrituras de asignaciones (replanifique con una nueva decisión)`);
  const snapshot = await ctx.db.readSnapshot({ universe: plan.universe.engagementIds, staffIds: plan.state.staffIds });
  if (snapshot.stateHash !== plan.state.stateHash) problems.push("el estado del destino cambió desde el plan (huella distinta); regenere el plan");
  if (problems.length) blocked(`preflight con puertas abiertas: ${problems.join("; ")}`);
  saveJournal(ctx, { state: "PREFLIGHT_VALIDADO", planSha256: plan.sha256, preflightAt: new Date().toISOString() });
  ctx.log(`preflight OK: ${plan.summary.deletes} filas se borrarían, ${plan.summary.updates} se actualizarían, ${plan.summary.inserts} se insertarían (existentes en el universo: ${plan.summary.existingRows})`);
  if (ctx.config.environment === "production" && plan.summary.existingRows > 0) ctx.log(`ATENCIÓN producción: hay ${plan.summary.existingRows} asignaciones existentes dentro de los ${plan.universe.count} encargos; decisiones.md esperaba ninguna. Deténgase y consulte antes de aplicar.`);
  return { ok: true, facts, summary: plan.summary };
}

// ---------------------------------------------------------------------------------------------
// apply (una transacción)
const applyPayload = (plan, config, backup) => ({
  technicalAdminId: config.technicalAdminId, universe: plan.universe.engagementIds, staffIds: plan.state.staffIds,
  expectedStateHash: plan.state.stateHash, backupImageHash: backup.imageHash,
  deletes: plan.operations.deletes.map((op) => op.assignmentId),
  updates: plan.operations.updates.map((op) => ({ id: op.assignmentId, categoryId: op.after.categoryId, startDate: op.after.startDate, endDate: op.after.endDate, hours: op.after.hoursPerWeek, allocation: op.after.allocationPercent })),
  inserts: plan.operations.inserts.map((op) => ({ id: op.assignmentId, engagementId: op.engagementId, staffId: op.staffId, categoryId: op.categoryId, startDate: op.startDate, endDate: op.endDate, hours: op.hoursPerWeek, allocation: op.allocationPercent })),
  targets: conformanceTargets(plan),
});
const conformanceTargets = (plan) => plan.targets.map((target) => ({ engagementId: target.engagementId, staffId: target.staffId, categoryId: target.categoryId, startDate: target.startDate, endDate: target.endDate, hours: target.hoursPerWeek, allocation: target.allocationPercent }));
const isConforming = (c, plan) => c.rows === plan.targets.length && c.targets === plan.targets.length && c.targetsMatched === plan.targets.length && c.sumViolations === 0 && c.rangeViolations === 0 && c.ineligibleRows === 0 && c.trigger === "O";
const readConformance = (ctx, plan) => ctx.db.readConformance({ universe: plan.universe.engagementIds, targets: conformanceTargets(plan) });

async function takeBackup(ctx, plan) {
  const rows = await ctx.db.readExistingAssignments(plan.universe.engagementIds);
  const snapshot = await ctx.db.readSnapshot({ universe: plan.universe.engagementIds, staffIds: plan.state.staffIds });
  const backup = { version: 1, kind: "asignaciones-respaldo", installationId: ctx.config.installationId, projectRef: ctx.config.expectedProjectRef, takenAt: new Date().toISOString(), planSha256: plan.sha256, universe: plan.universe.engagementIds, imageHash: snapshot.universeImage, rows };
  const framed = { ...backup, sha256: sha256Hex(stable(backup)) };
  writeJsonAtomic(ctx.paths.respaldo, framed);
  // Se relee lo que quedó en disco (JSON y SHA-256) antes de que apply toque la BD: el lote nunca avanza con un respaldo ilegible.
  if (loadBackup(ctx).sha256 !== framed.sha256) blocked("el respaldo releído del disco no coincide con el que se acaba de escribir");
  return framed;
}
const loadBackup = (ctx) => {
  if (!existsSync(ctx.paths.respaldo)) blocked("no existe el respaldo de esta instalación");
  const backup = readJson(ctx.paths.respaldo); const { sha256: declaredSha, ...rest } = backup;
  if (declaredSha !== sha256Hex(stable(rest))) blocked("respaldo.json alterado: su SHA-256 no coincide con su contenido");
  return backup;
};

export async function runApply(ctx, flags = {}) {
  requireWrite(ctx, flags);
  const plan = loadPlan(ctx, flags.intent);
  if (flags.approve !== plan.sha256) blocked("--approve no coincide con el SHA-256 del plan: apruebe el valor que imprimió plan");
  ctx.db.guard?.(ctx.config);
  const journal = loadJournal(ctx);
  if (journal.planSha256 !== plan.sha256) blocked("el plan indicado no es el congelado en el journal; regenere el plan y repita preflight");

  if (["APLICADO", "VERIFICADO"].includes(journal.state)) {
    const conformance = await readConformance(ctx, plan);
    if (!isConforming(conformance, plan)) blocked("el journal dice APLICADO pero el destino ya no coincide con el plan: revisión manual (ejecute verify)");
    ctx.log("apply: el destino ya coincide con el plan; 0 escrituras");
    return { writes: 0 };
  }
  // RESPALDADO y RECONCILIACION_REQUERIDA significan lo mismo: el respaldo ya existe y la transacción pudo o no confirmarse.
  // Nunca se toma un respaldo nuevo ahí: sobrescribiría la imagen previa con el estado ya aplicado.
  const resuming = ["RESPALDADO", "RECONCILIACION_REQUERIDA"].includes(journal.state);
  if (resuming) {
    // Estado esperado → APLICADO sin DML; respaldo intacto → se repite la misma intención; otra cosa → BLOQUEADO.
    const conformance = await readConformance(ctx, plan);
    if (isConforming(conformance, plan)) {
      // isConforming no mira notes, requirement_id, created_*: si alguien los editó tras el COMMIT, su imagen no se adopta como línea base (restore la pisaría).
      const preserved = preservedColumnsProblem(await ctx.db.readExistingAssignments(plan.universe.engagementIds), loadBackup(ctx).rows, plan.operations);
      if (preserved) blocked(`el destino cumple el plan pero hay ediciones ajenas desde la respuesta perdida: revisión manual (${preserved})`);
      saveJournal(ctx, { state: "APLICADO", applied: { ...(journal.applied ?? {}), reconciledAt: new Date().toISOString(), imageAfter: conformance.universeImage } }); ctx.log("apply: la transacción sí se confirmó; se marca APLICADO sin escrituras"); return { writes: 0 }; }
    const saved = loadBackup(ctx);
    if (saved.planSha256 !== plan.sha256) blocked("el respaldo existente no corresponde a este plan: revisión manual");
    if (conformance.universeImage !== saved.imageHash) blocked("el destino no coincide ni con el respaldo ni con el plan: revisión manual: conserve respaldo.json y no re-planee hasta conciliar");
  } else if (journal.state !== "PREFLIGHT_VALIDADO") blocked(`apply exige preflight validado (estado ${journal.state})`);

  const backup = resuming ? loadBackup(ctx) : await takeBackup(ctx, plan);
  if (!resuming) saveJournal(ctx, { state: "RESPALDADO", backupSha256: backup.sha256 });
  let result;
  try { result = await ctx.db.applyPlan(applyPayload(plan, ctx.config, backup)); } catch (error) {
    if (error.code === "RECONCILIACION_REQUERIDA") saveJournal(ctx, { state: "RECONCILIACION_REQUERIDA", lastError: error.message });
    throw error;
  }
  saveJournal(ctx, { state: "APLICADO", applied: { at: new Date().toISOString(), ...result } });
  ctx.log(`apply OK: ${result.deleted} borradas · ${result.updated} actualizadas · ${result.inserted} insertadas · ${result.rowsAfter} filas en el universo`);
  ctx.log(`respaldo: ${ctx.paths.respaldo}`); ctx.log(`SHA-256 del respaldo (se aprueba restore con este valor): ${backup.sha256}`);
  return { writes: result.deleted + result.updated + result.inserted, result };
}

// ---------------------------------------------------------------------------------------------
// verify (solo lectura)
export async function runVerify(ctx, flags = {}) {
  const plan = loadPlan(ctx, flags.intent);
  // Como preflight/apply/restore: se verifica el plan congelado en el journal, no uno cualquiera (un plan de `--out` no certifica el lote aplicado).
  const frozen = loadJournal(ctx).planSha256;
  if (frozen && frozen !== plan.sha256) blocked("el plan indicado no es el congelado en el journal; verifique con el plan aplicado");
  ctx.db.guard?.(ctx.config);
  const conformance = await readConformance(ctx, plan);
  const report = { installationId: ctx.config.installationId, planSha256: plan.sha256, verifiedAt: new Date().toISOString(), ...conformance, conforming: isConforming(conformance, plan) };
  if (!report.conforming) { writeJsonAtomic(ctx.paths.verify, report); blocked(`verify: el destino no coincide con el plan (${JSON.stringify(conformance)})`); }
  writeJsonAtomic(ctx.paths.verify, report);
  const journal = loadJournal(ctx);
  if (["APLICADO", "VERIFICADO"].includes(journal.state)) saveJournal(ctx, { state: "VERIFICADO", verified: { at: report.verifiedAt, universeImage: conformance.universeImage } });
  ctx.log(`verify OK: ${conformance.rows} filas, ${conformance.targetsMatched} objetivos exactos, 0 sumas fuera de 40 h / 100 %, trigger de avisos habilitado`);
  return report;
}

// ---------------------------------------------------------------------------------------------
// restore (una transacción)
export async function runRestore(ctx, flags = {}) {
  requireWrite(ctx, flags);
  const plan = loadPlan(ctx, flags.intent);
  ctx.db.guard?.(ctx.config);
  const backup = loadBackup(ctx);
  if (flags.approve !== backup.sha256) blocked("--approve no coincide con el SHA-256 del respaldo");
  if (backup.planSha256 !== plan.sha256) blocked("el respaldo no corresponde a este plan");
  const journal = loadJournal(ctx);
  if (!["APLICADO", "VERIFICADO"].includes(journal.state)) blocked(`restore exige un lote aplicado (estado ${journal.state})`);
  // La línea base es la imagen que dejó el apply (inmutable). verify solo la confirma: no la promueve, porque conforming no mira columnas fuera del plan.
  const expectedImageHash = journal.applied?.imageAfter ?? journal.verified?.universeImage;
  if (!expectedImageHash) blocked("no hay imagen registrada tras el lote (ejecute verify antes de restaurar)");
  // Un restore anterior pudo confirmarse sin que llegara la respuesta: el journal sigue en APLICADO/VERIFICADO pero el destino ya es el respaldo.
  const current = (await ctx.db.readSnapshot({ universe: plan.universe.engagementIds, staffIds: plan.state.staffIds })).universeImage;
  if (current === backup.imageHash && current !== expectedImageHash) {
    saveJournal(ctx, { state: "REVERTIDO", restored: { at: new Date().toISOString(), reconciled: true, imageAfter: current } });
    ctx.log("restore: el destino ya coincide con el respaldo; se marca REVERTIDO sin escrituras");
    return { result: { reconciled: true } };
  }
  if (current !== expectedImageHash) blocked("el destino no coincide ni con la imagen tras el lote ni con el respaldo: revisión manual");
  const result = await ctx.db.restoreBackup({
    technicalAdminId: ctx.config.technicalAdminId, universe: plan.universe.engagementIds, staffIds: plan.state.staffIds,
    expectedImageHash, backupImageHash: backup.imageHash, rows: backup.rows,
  });
  saveJournal(ctx, { state: "REVERTIDO", restored: { at: new Date().toISOString(), ...result } });
  ctx.log(`restore OK: ${result.deleted} borradas · ${result.updated} devueltas a su imagen · ${result.inserted} reinsertadas`);
  return { result };
}

// ---------------------------------------------------------------------------------------------
export function parseArgs(argv) {
  const [command, ...tail] = argv; const flags = { command };
  for (let i = 0; i < tail.length; i += 1) {
    const arg = tail[i];
    if (arg === "--write") flags.write = true;
    else if (["--config", "--intent", "--approve", "--resoluciones", "--out"].includes(arg)) { flags[arg.slice(2)] = tail[++i]; if (flags[arg.slice(2)] === undefined) config_(`falta el valor de ${arg}`); }
    else config_(`argumento desconocido: ${arg}`);
  }
  return flags;
}
const LOCKED_COMMANDS = COMMANDS;
export async function main(argv = process.argv.slice(2), env = process.env, { db, log = console.log } = {}) {
  const redact = makeRedactor(env);
  try {
    const flags = parseArgs(argv);
    if (!flags.config || !COMMANDS.includes(flags.command)) config_(`uso: asignaciones <${COMMANDS.join("|")}> --config scripts/etl/fase3.<amb>.config.json [--resoluciones <archivo>] [--intent <plan.json>] [--approve <sha256>] [--write] [--out <archivo>]`);
    const config = parseConfig(readJson(flags.config));
    const stateDir = resolveStateDir(env);
    assertTarget(config, env);
    const ctx = createContext({ config, env, stateDir, db, log });
    const release = LOCKED_COMMANDS.includes(flags.command) ? acquireLock(stateDir, config.installationId, { prefix: "asignaciones" }) : () => {};
    const onSignal = () => { release(); process.exit(1); };
    process.once("SIGINT", onSignal); process.once("SIGTERM", onSignal);
    try {
      if (flags.command === "plan") await runPlan(ctx, flags);
      else if (flags.command === "preflight") await runPreflight(ctx, flags);
      else if (flags.command === "apply") await runApply(ctx, flags);
      else if (flags.command === "verify") await runVerify(ctx, flags);
      else await runRestore(ctx, flags);
    } finally { process.off("SIGINT", onSignal); process.off("SIGTERM", onSignal); release(); }
    return 0;
  } catch (error) {
    console.error(redact(`ERROR [${error.code ?? "ERROR"}]: ${error.message}`));
    return exitCodeFor(error);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
