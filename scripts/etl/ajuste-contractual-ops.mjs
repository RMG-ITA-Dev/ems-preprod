// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §3 a §6): OPERACIONES de la consola y JOURNAL privado.
//
// Cada operación recibe sus dependencias (adaptador de base, rutas, paquete congelado) para poder probarse con dobles. El journal es un JSON
// externo, escrito de forma ATÓMICA (temporal + renombrado + fsync), que identifica ambiente, instalación, revisión de código y el SHA-256 de
// cada artefacto. NUNCA sustituye una relectura del destino: una marca del journal por sí sola no acredita nada (plan_v2.md §13).
//
// Estados de un lote:  preparado → CSV aprobado → SQL generado → rollback conciliado → commit → relectura conciliada → repetición sin cambios
// Un lote vacío (sin escrituras) se registra como verificado y no genera SQL. Un fallo impide pasar de lote.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { Fase1Error } from "./fase1-db.mjs";
import { sha256Hex } from "./ajuste-contractual-db.mjs";
import { BATCHES, PHASES, buildExpected, currencyChangesOf, expectedToCsv, parseExpectedCsv } from "./ajuste-contractual-expected.mjs";
import { budgetTargetsFor } from "./ajuste-contractual-budget.mjs";
import { BUDGET_REEXPRESSION_RATES } from "./ajuste-contractual-rules.mjs";
import { generateLotSql, GENERATOR_VERSION, PHASE_TRIGGERS } from "./ajuste-contractual-sql.mjs";
import { canon, reconcileAll, sameAsBefore } from "./ajuste-contractual-reconcile.mjs";

// Lotes por nivel de criticidad (E-19), fase a fase y en orden creciente: 65-A, 65-B2, 65-B3, 65-B4, 70-A, … 80-B4.
export const LOT_ORDER = Object.freeze(PHASES.flatMap((phase) => BATCHES.map((lot) => `${phase}-${lot}`)));
export const parseLot = (id) => { const m = /^(65|70|75|80)-(A|B2|B3|B4)$/.exec(String(id)); if (!m) throw new Fase1Error("BLOQUEADO", `lote inválido: ${id} (use 65-A, 65-B2, 65-B3, 65-B4 … 80-B4)`); return { phase: m[1], lot: m[2] }; };
export const LOT_STEPS = Object.freeze(["aprobado", "sql_generado", "rollback_conciliado", "commit", "relectura_conciliada", "repeticion_sin_cambios"]);

// ---------------------------------------------------------------------------------------------
// Archivos y journal
// ---------------------------------------------------------------------------------------------
const FS = Object.freeze({ mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync, unlinkSync });
// Errores que SOLO significan «este sistema no deja abrir o sincronizar un directorio» (Windows/NTFS): los mismos que ignora asignaciones.mjs. Cualquier otro (EIO…) se propaga.
const DIRECTORY_SYNC_UNSUPPORTED = new Set(["EISDIR", "EPERM", "EACCES", "EINVAL", "ENOTSUP", "EBADF"]);
// Escritura atómica y DURABLE: archivo temporal con fsync → rename → fsync del directorio contenedor. Revisión de review (codex, 23/11, iteración 4): sin el último paso un corte de energía
// justo después del rename podía devolver el journal anterior (sin el `commitIntent` guardado antes de un COMMIT). `io` solo se inyecta en pruebas.
export function writeAtomic(file, text, io = FS) {
  io.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; const fd = io.openSync(tmp, "w", 0o600);
  try { io.writeSync(fd, text, undefined, "utf8"); io.fsyncSync(fd); } finally { io.closeSync(fd); }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try { io.renameSync(tmp, file); break; } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error?.code) || attempt === 7) { try { io.unlinkSync(tmp); } catch { /* ya no existe */ } throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
    }
  }
  try { const dirFd = io.openSync(path.dirname(file), "r"); try { io.fsyncSync(dirFd); } finally { io.closeSync(dirFd); } } catch (error) {
    if (!DIRECTORY_SYNC_UNSUPPORTED.has(error?.code)) throw error;
  }
}
export const writeJson = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const fileSha = (file) => sha256Hex(readFileSync(file));

export function assertStateDir(stateDir, repoRoot) {
  if (!stateDir || !path.isAbsolute(stateDir)) throw new Fase1Error("CONFIG", "el directorio de estado del ajuste debe ser una ruta absoluta (ETL_AJUSTE_STATE_DIR)");
  const rel = path.relative(repoRoot, stateDir);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) throw new Fase1Error("CONFIG", "el directorio de estado del ajuste no puede estar dentro del repositorio");
}
export const journalFile = (stateDir) => path.join(stateDir, "journal.json");
export const lotDir = (stateDir, lot) => path.join(stateDir, lot);

// Revisión del código que corre: HEAD, más «+sin-commit» si hay cambios en archivos versionados o archivos nuevos sin versionar en scripts/etl o supabase
// (lo mismo que exige el paso 00 fuera de local, E-22).
export function codeRevision(repoRoot) {
  try {
    const git = (args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const head = git(["rev-parse", "HEAD"]);
    const dirty = git(["status", "--porcelain", "--untracked-files=no"]) !== "" || git(["ls-files", "--others", "--exclude-standard", "--", "scripts/etl", "supabase"]) !== "";
    return `${head}${dirty ? "+sin-commit" : ""}`;
  } catch { return "desconocida"; }
}
// E-22 / P-03: fuera de local un código con cambios sin commit (o cuya revisión no se pudo leer) NO opera; en local solo avisa.
export function assertCodeRevision({ revision, environment, warn = () => {} }) {
  if (revision.endsWith("+sin-commit")) {
    if (environment !== "local") throw new Fase1Error("BLOQUEADO", `el código tiene cambios sin commit (${revision.slice(0, 8)}+sin-commit): ${environment} solo se opera desde un commit subido, sin cambios en archivos versionados ni archivos nuevos sin versionar en scripts/etl o supabase`);
    warn(`el código tiene cambios sin commit (${revision.slice(0, 8)}+sin-commit): en local solo se avisa; fuera de local se bloquearía`);
  } else if (revision === "desconocida") {
    if (environment !== "local") throw new Fase1Error("BLOQUEADO", `no se pudo leer la revisión del código (git): ${environment} no se opera sin verificarla`);
    warn("no se pudo leer la revisión del código (git): en local solo se avisa");
  }
  return revision;
}

export function loadJournal(stateDir, { create = null } = {}) {
  const file = journalFile(stateDir);
  if (existsSync(file)) {
    const journal = readJson(file);
    if (create) {
      if (journal.environment !== create.environment || journal.installationId !== create.installationId || journal.projectRef !== create.projectRef) throw new Fase1Error("BLOQUEADO", "el journal del ajuste es de otra instalación, ambiente o proyecto: use un run-id nuevo");
    }
    return journal;
  }
  if (!create) throw new Fase1Error("BLOQUEADO", "no hay journal del ajuste en este directorio: ejecute primero «snapshot»");
  const journal = { version: 1, ...create, createdAt: new Date().toISOString(), antes: null, expected: null, lots: {}, preflight: null, close: null };
  mkdirSync(stateDir, { recursive: true }); writeJson(file, journal); return journal;
}
export function saveJournal(stateDir, journal) { journal.updatedAt = new Date().toISOString(); writeJson(journalFile(stateDir), journal); return journal; }
export const lotRecord = (journal, id) => { journal.lots[id] ??= { steps: {} }; return journal.lots[id]; };
export const lotDone = (record) => Boolean(record?.steps?.repeticion_sin_cambios || record?.empty === true);

// Un solo aplicador a la vez por instalación (archivo de candado con O_EXCL); el candado de PostgreSQL protege además entre instalaciones.
export function acquireLock(stateDir, command) {
  const file = path.join(stateDir, "journal.lock"); mkdirSync(stateDir, { recursive: true });
  let fd;
  try { fd = openSync(file, "wx", 0o600); } catch (error) {
    if (error?.code === "EEXIST") throw new Fase1Error("BLOQUEADO", `otro aplicador del ajuste está en curso o terminó mal (${path.basename(file)}): ${readFileSync(file, "utf8").trim()}`);
    throw error;
  }
  writeSync(fd, `${command} pid ${process.pid} ${new Date().toISOString()}`); closeSync(fd);
  return () => { try { unlinkSync(file); } catch { /* ya liberado */ } };
}

// ---------------------------------------------------------------------------------------------
// snapshot · preimagen de las 71 OT
// ---------------------------------------------------------------------------------------------
export async function opSnapshot({ db, pkg, stateDir, journal, replace = false }) {
  const file = path.join(stateDir, "antes.json");
  if (existsSync(file) && !replace) throw new Fase1Error("BLOQUEADO", "ya existe antes.json: es la preimagen de esta instalación y no se sobrescribe (--replace solo si Marcelo decidió invalidar las aprobaciones)");
  const cots = pkg.rules.map((r) => r.cot).sort();
  const snapshot = await db.readSnapshot(cots);
  writeJson(file, snapshot);
  journal.antes = { sha256: fileSha(file), takenAt: snapshot.takenAt, ots: snapshot.ots.length };
  if (replace) { journal.expected = null; journal.lots = {}; }
  saveJournal(stateDir, journal);
  return { file, ots: snapshot.ots.length, sha256: journal.antes.sha256 };
}

// ---------------------------------------------------------------------------------------------
// expected · esperado.csv por lote
// ---------------------------------------------------------------------------------------------
export function buildExpectedPackage({ pkg, snapshot, budgetSource, referenceDate }) {
  const snapshotByCot = new Map(snapshot.ots.map((o) => [o.cot, o]));
  const changes = currencyChangesOf({ rules: pkg.rules, snapshotByCot, bobRate: (cot) => BUDGET_REEXPRESSION_RATES[cot] });
  const budgetTargets = budgetSource ? budgetTargetsFor({ source: budgetSource, changes }) : new Map();
  return buildExpected({ rules: pkg.rules, extractionRows: pkg.extraction.rows, snapshot, budgetTargets, referenceDate });
}
export function opExpected({ pkg, snapshot, budgetSource, referenceDate, stateDir, journal, replaceFrozen = false }) {
  if (!journal.antes) throw new Fase1Error("BLOQUEADO", "falta la preimagen: ejecute «snapshot»");
  const exp = buildExpectedPackage({ pkg, snapshot, budgetSource, referenceDate });
  const fullCsv = expectedToCsv(exp.rows);
  const lots = {};
  for (const id of LOT_ORDER) {
    const { phase, lot } = parseLot(id);
    const rows = exp.rows.filter((r) => r.phase === phase && r.lot === lot);
    const csv = expectedToCsv(rows);
    lots[id] = { sha256: sha256Hex(csv), rows: rows.length, writes: rows.filter((r) => ["update", "insert", "delete"].includes(r.action)).length, ots: new Set(rows.map((r) => r.cot)).size, csv };
  }
  // Un esperado ya aprobado no se pisa en silencio: las aprobaciones se vinculan a su SHA.
  for (const id of LOT_ORDER) {
    const approved = journal.lots[id]?.approval;
    if (approved && approved.csvSha256 !== lots[id].sha256 && !replaceFrozen) throw new Fase1Error("BLOQUEADO", `el lote ${id} ya fue aprobado con otro esperado.csv (${approved.csvSha256.slice(0, 12)}…); lo regenerado es distinto (${lots[id].sha256.slice(0, 12)}…). Use --replace-frozen solo si Marcelo invalida esa aprobación`);
  }
  writeAtomic(path.join(stateDir, "esperado_completo.csv"), fullCsv);
  for (const id of LOT_ORDER) writeAtomic(path.join(lotDir(stateDir, id), "esperado.csv"), lots[id].csv);
  if (exp.findings.length) writeAtomic(path.join(stateDir, "hallazgos.txt"), `${exp.findings.join("\n")}\n`); else if (existsSync(path.join(stateDir, "hallazgos.txt"))) unlinkSync(path.join(stateDir, "hallazgos.txt"));
  for (const id of LOT_ORDER) { const record = lotRecord(journal, id); if (record.approval && record.approval.csvSha256 !== lots[id].sha256) { record.steps = {}; delete record.approval; delete record.sql; delete record.empty; } }
  // Un lote SIN filas (ninguna OT de ese nivel) no se aplica: queda verificado de oficio, sin aprobación ni SQL. Si luego trae filas, vuelve a empezar.
  for (const id of LOT_ORDER) {
    const record = lotRecord(journal, id);
    if (lots[id].rows === 0) { if (!record.steps.commit) { record.empty = true; record.noRows = true; record.steps = { sql_generado: { empty: true, noRows: true } }; delete record.approval; delete record.sql; } }
    else if (record.noRows) { delete record.noRows; delete record.empty; record.steps = {}; }
  }
  journal.expected = { fullSha256: sha256Hex(fullCsv), antesSha256: journal.antes.sha256, manifestSha256: journal.manifestSha256 ?? null, findings: exp.findings.length, generatedAt: new Date().toISOString(), lots: Object.fromEntries(Object.entries(lots).map(([id, l]) => [id, { sha256: l.sha256, rows: l.rows, writes: l.writes, ots: l.ots }])) };
  saveJournal(stateDir, journal);
  return { findings: exp.findings, ots: exp.ots, lots: journal.expected.lots, levels: exp.ots.reduce((acc, o) => { acc[o.level] = (acc[o.level] ?? 0) + 1; return acc; }, {}), fullSha256: journal.expected.fullSha256 };
}

// ---------------------------------------------------------------------------------------------
// accept · aprobación del esperado.csv de un lote (la da Marcelo; queda ligada a su SHA)
// ---------------------------------------------------------------------------------------------
export function opAccept({ stateDir, journal, lot, by }) {
  parseLot(lot);
  if (!journal.expected) throw new Fase1Error("BLOQUEADO", "falta el esperado: ejecute «expected»");
  if (journal.expected.findings > 0) throw new Fase1Error("BLOQUEADO", `el esperado tiene ${journal.expected.findings} hallazgos (hallazgos.txt): no se aprueba hasta resolverlos`);
  if (!by || !by.trim()) throw new Fase1Error("BLOQUEADO", "indique quién aprueba (--by)");
  const file = path.join(lotDir(stateDir, lot), "esperado.csv");
  if (!existsSync(file)) throw new Fase1Error("BLOQUEADO", `falta ${lot}/esperado.csv`);
  const sha = fileSha(file);
  if (sha !== journal.expected.lots[lot].sha256) throw new Fase1Error("BLOQUEADO", `${lot}/esperado.csv fue modificado después de generarse (SHA distinto del journal)`);
  const record = lotRecord(journal, lot);
  record.approval = { csvSha256: sha, approvedBy: by.trim(), approvedAt: new Date().toISOString() };
  record.steps.aprobado = { at: record.approval.approvedAt, csvSha256: sha };
  const rows = parseExpectedCsv(readFileSync(file, "utf8"));
  const writes = rows.filter((r) => ["update", "insert", "delete"].includes(r.accion)).length;
  if (writes === 0) { record.empty = true; record.steps.sql_generado = { empty: true }; } else { delete record.empty; }
  saveJournal(stateDir, journal);
  return { lot, csvSha256: sha, writes, empty: writes === 0 };
}

// ---------------------------------------------------------------------------------------------
// sql · SQL determinista desde el CSV aprobado
// ---------------------------------------------------------------------------------------------
export function opSql({ stateDir, journal, lot }) {
  const { phase, lot: letter } = parseLot(lot);
  const record = journal.lots[lot];
  if (!record?.approval) throw new Fase1Error("BLOQUEADO", `el lote ${lot} no tiene aprobación del esperado.csv`);
  const file = path.join(lotDir(stateDir, lot), "esperado.csv"); const sha = fileSha(file);
  if (sha !== record.approval.csvSha256) throw new Fase1Error("BLOQUEADO", `${lot}/esperado.csv cambió después de su aprobación (${record.approval.csvSha256.slice(0, 12)}… → ${sha.slice(0, 12)}…): se rechaza el SHA distinto`);
  const rows = parseExpectedCsv(readFileSync(file, "utf8"));
  const result = generateLotSql({ phase, lot: letter, rows, csvSha256: sha });
  if (result.empty || !result.touches) { record.empty = true; record.steps.sql_generado = { empty: true }; saveJournal(stateDir, journal); return { lot, empty: true }; }
  const sqlFile = path.join(lotDir(stateDir, lot), "ajuste.sql"); writeAtomic(sqlFile, result.body);
  record.sql = { sha256: result.sha256, bytes: Buffer.byteLength(result.body), csvSha256: sha, generator: GENERATOR_VERSION, cots: result.cots.length };
  record.steps.sql_generado = { at: new Date().toISOString(), sha256: result.sha256 };
  saveJournal(stateDir, journal);
  return { lot, empty: false, sha256: result.sha256, cots: result.cots.length };
}

// ---------------------------------------------------------------------------------------------
// apply · ensayo (ROLLBACK), aplicación (COMMIT) y repetición sin cambios
// ---------------------------------------------------------------------------------------------
const previousLotsDone = (journal, lot) => LOT_ORDER.slice(0, LOT_ORDER.indexOf(lot)).every((id) => lotDone(journal.lots[id]));
function readBody(stateDir, record, lot) {
  const file = path.join(lotDir(stateDir, lot), "ajuste.sql");
  if (!record?.sql || !existsSync(file)) throw new Fase1Error("BLOQUEADO", `el lote ${lot} no tiene SQL generado: ejecute «sql --lot ${lot}»`);
  const body = readFileSync(file, "utf8");
  if (sha256Hex(body) !== record.sql.sha256) throw new Fase1Error("BLOQUEADO", `${lot}/ajuste.sql fue modificado después de generarse (SHA distinto del journal)`);
  return body;
}
const touchedCots = (record, lot, stateDir) => { const rows = parseExpectedCsv(readFileSync(path.join(lotDir(stateDir, lot), "esperado.csv"), "utf8")); return [...new Set(rows.map((r) => r.cot))].sort(); };
const repeatOk = (report) => { const counts = report?.counts ?? {}; const writes = Object.keys(counts).filter((k) => !k.endsWith("_noop") && k !== "ot_verificada"); return { ok: writes.length === 0, writes }; };

export async function opApply({ db, stateDir, journal, lot, mode, pkg, now = () => new Date().toISOString() }) {
  parseLot(lot);
  if (!["rollback", "commit", "repeat"].includes(mode)) throw new Fase1Error("BLOQUEADO", `modo inválido: ${mode} (rollback | commit | repeat)`);
  const record = lotRecord(journal, lot);
  if (record.empty) { saveJournal(stateDir, journal); return { lot, empty: true, note: "lote vacío verificado: no hay nada que aplicar" }; }
  if (!previousLotsDone(journal, lot)) throw new Fase1Error("BLOQUEADO", `los lotes anteriores a ${lot} no están cerrados (relectura conciliada y repetición sin cambios)`);
  if (!journal.preflight?.ok) throw new Fase1Error("BLOQUEADO", "el paso 60 (preflight) no está en verde en el journal: ejecútelo antes de modificar");
  if (record.commitIntent && !record.steps.commit) throw new Fase1Error("RECONCILIACION_REQUERIDA", `el lote ${lot} tiene un COMMIT sin resolver (intención escrita sin confirmación): use «reconcile --lot ${lot} --resolve»`);
  const body = readBody(stateDir, record, lot);
  const cots = touchedCots(record, lot, stateDir);
  const dir = lotDir(stateDir, lot);
  const pre = await db.readSnapshot(cots);
  writeJson(path.join(dir, "pre.json"), pre);

  if (mode === "rollback") {
    const result = await db.runBatch({ body, mode: "rollback" });
    const post = await db.readSnapshot(cots);
    const unchanged = sameAsBefore(pre, post);
    const out = { mode: "rollback", at: now(), sqlSha256: record.sql.sha256, csvSha256: record.sql.csvSha256, report: result.report, unchangedAfterRollback: unchanged.ok, problems: unchanged.problems };
    writeJson(path.join(dir, "rollback.json"), out);
    if (!unchanged.ok) throw new Fase1Error("RECONCILIACION_REQUERIDA", `el ROLLBACK de ${lot} dejó diferencias en la base: ${unchanged.problems[0]}`);
    record.steps.rollback_conciliado = { at: out.at, sqlSha256: out.sqlSha256, report: out.report };
    saveJournal(stateDir, journal);
    return { lot, mode, report: result.report };
  }

  if (mode === "commit") {
    const rollbackFile = path.join(dir, "rollback.json");
    if (!existsSync(rollbackFile)) throw new Fase1Error("BLOQUEADO", `falta el ensayo con ROLLBACK de ${lot}`);
    const rollback = readJson(rollbackFile);
    if (rollback.sqlSha256 !== record.sql.sha256 || !rollback.unchangedAfterRollback || !record.steps.rollback_conciliado) throw new Fase1Error("BLOQUEADO", `el ROLLBACK de ${lot} es de otro SQL o no quedó conciliado: repita el ensayo`);
    if (record.steps.commit) throw new Fase1Error("BLOQUEADO", `${lot} ya está confirmado: use «repeat» para comprobar que repetirlo no cambia nada`);
    // P-07: ANTES de escribir se relee el estado de las 71 OT y se compara con la preimagen (antes.json) más lo esperado de los lotes ya aplicados. Si no cuadra, se detiene
    // sin escribir y la causa queda en el journal (una deriva entre el paso 60 y el COMMIT no puede incorporarse como si fuera el «antes» del lote).
    const antes = readJson(path.join(stateDir, "antes.json"));
    const expectedRows = parseExpectedCsv(readFileSync(path.join(stateDir, "esperado_completo.csv"), "utf8"));
    const current = await db.readSnapshot(antes.ots.map((o) => o.cot));
    const drift = reconcileAll({ beforeSnapshot: antes, afterSnapshot: current, expectedRows, appliedLots: LOT_ORDER.filter((id) => id !== lot && journal.lots[id]?.steps?.commit).map(parseLot) });
    record.driftCheck = { at: now(), ok: drift.ok, problems: drift.problems.slice(0, 20), total: drift.problems.length };
    writeJson(path.join(dir, "deriva.json"), { at: record.driftCheck.at, ok: drift.ok, problems: drift.problems, sha256: drift.sha256 });
    if (!drift.ok) { saveJournal(stateDir, journal); throw new Fase1Error("BLOQUEADO", `el destino cambió desde la preimagen y lo ya aplicado: ${drift.problems.length} diferencia(s) (la primera: ${drift.problems[0]}). No se escribió nada; la causa quedó en el journal y en ${lot}/deriva.json`); }
    // Intención durable ANTES de enviar el COMMIT: si la respuesta se pierde, la reconciliación sabe qué se intentó.
    record.commitIntent = { at: now(), sqlSha256: record.sql.sha256, preSha256: sha256Hex(JSON.stringify(pre)) };
    saveJournal(stateDir, journal);
    let result;
    try { result = await db.runBatch({ body, mode: "commit" }); } catch (error) {
      if (error?.code === "SQL_INCIERTO") { record.commitUncertain = { at: now(), reason: error.message }; saveJournal(stateDir, journal); }
      else { delete record.commitIntent; saveJournal(stateDir, journal); }
      throw error;
    }
    const out = { mode: "commit", at: now(), sqlSha256: record.sql.sha256, csvSha256: record.sql.csvSha256, report: result.report };
    writeJson(path.join(dir, "commit.json"), out);
    record.steps.commit = { at: out.at, sqlSha256: out.sqlSha256, report: out.report }; delete record.commitUncertain;
    saveJournal(stateDir, journal);
    const rec = await opReconcile({ db, stateDir, journal, lot, pkg });
    return { lot, mode, report: result.report, reconcile: { ok: rec.ok, problems: rec.problems.slice(0, 20) } };
  }

  // repeat: la misma aplicación, otra vez: cero DML y la base igual.
  if (!record.steps.relectura_conciliada) throw new Fase1Error("BLOQUEADO", `${lot} no tiene la relectura conciliada: ejecute «reconcile --lot ${lot}»`);
  const result = await db.runBatch({ body, mode: "commit" });
  const post = await db.readSnapshot(cots);
  const unchanged = sameAsBefore(pre, post); const repeat = repeatOk(result.report);
  const out = { mode: "repeat", at: now(), sqlSha256: record.sql.sha256, report: result.report, zeroDml: repeat.ok, writes: repeat.writes, unchanged: unchanged.ok, problems: unchanged.problems };
  writeJson(path.join(dir, "noop.json"), out);
  if (!repeat.ok || !unchanged.ok) throw new Fase1Error("RECONCILIACION_REQUERIDA", `repetir ${lot} NO fue un no-op (${repeat.writes.join(", ") || unchanged.problems[0]})`);
  record.steps.repeticion_sin_cambios = { at: out.at, sqlSha256: out.sqlSha256 };
  saveJournal(stateDir, journal);
  return { lot, mode, report: result.report };
}

// ---------------------------------------------------------------------------------------------
// reconcile · relectura contra el esperado de los lotes aplicados (+ resolución de un COMMIT incierto)
// ---------------------------------------------------------------------------------------------
export async function opReconcile({ db, stateDir, journal, lot, pkg, resolve = false }) {
  const record = lotRecord(journal, lot); const dir = lotDir(stateDir, lot);
  const antes = readJson(path.join(stateDir, "antes.json"));
  const expectedRows = parseExpectedCsv(readFileSync(path.join(stateDir, "esperado_completo.csv"), "utf8"));
  const after = await db.readSnapshot(antes.ots.map((o) => o.cot));
  const applied = LOT_ORDER.filter((id) => id !== lot && journal.lots[id]?.steps?.commit).map(parseLot);
  const withLot = [...applied, parseLot(lot)];
  const result = reconcileAll({ beforeSnapshot: antes, afterSnapshot: after, expectedRows, appliedLots: withLot });
  const uncertain = record.commitIntent && !record.steps.commit;
  if (uncertain) {
    if (!resolve) throw new Fase1Error("RECONCILIACION_REQUERIDA", `${lot} tiene un COMMIT sin resolver: relance con --resolve para decidir (todo aplicado, nada aplicado o mezcla)`);
    const preFile = path.join(dir, "pre.json");
    const pre = existsSync(preFile) ? readJson(preFile) : null;
    const lotCots = new Set(pre?.ots?.map((o) => o.cot) ?? []);
    const none = pre ? sameAsBefore({ ...pre, fingerprints: {} }, { ...after, ots: after.ots.filter((o) => lotCots.has(o.cot)), fingerprints: {} }) : null;
    if (result.ok) {
      record.steps.commit = { at: new Date().toISOString(), sqlSha256: record.sql.sha256, reconstructed: true }; delete record.commitIntent; delete record.commitUncertain;
      writeJson(path.join(dir, "commit.json"), { mode: "commit", reconstructed: true, at: record.steps.commit.at, sqlSha256: record.sql.sha256, note: "el COMMIT se aplicó: instalación, SHA, postimagen y efectos coinciden con el esperado" });
    } else if (none?.ok) {
      delete record.commitIntent; delete record.commitUncertain; delete record.steps.rollback_conciliado; saveJournal(stateDir, journal);
      return { ok: false, resolved: "nada_aplicado", problems: ["la preimagen sigue íntegra: no se aplicó nada; repita el ensayo con ROLLBACK"], results: [] };
    } else { record.commitMixed = true; saveJournal(stateDir, journal); throw new Fase1Error("RECONCILIACION_REQUERIDA", `${lot}: estado MEZCLADO (ni el esperado ni la preimagen): la corrida queda bloqueada hasta decidir el reset`); }
  }
  const out = { at: new Date().toISOString(), lot, ok: result.ok, appliedLots: result.appliedLots, ots: result.ots, problems: result.problems, sha256: result.sha256 };
  writeJson(path.join(dir, "conciliacion.json"), out);
  if (result.ok && record.steps.commit) record.steps.relectura_conciliada = { at: out.at, sha256: result.sha256 };
  saveJournal(stateDir, journal);
  if (!result.ok && record.steps.commit) throw Object.assign(new Fase1Error("RECONCILIACION_REQUERIDA", `la relectura de ${lot} NO concilia: ${result.problems[0]}`, { problems: result.problems }), { problems: result.problems });
  return result;
}

// ---------------------------------------------------------------------------------------------
// preflight (paso 60) y cierre (paso 85): SOLO LECTURA
// ---------------------------------------------------------------------------------------------
const check = (id, ok, detail) => ({ id, ok: Boolean(ok), detail });

export async function opPreflight({ db, pkg, stateDir, journal, manifest, repoRoot, environment, f3JournalFile = null, snapshot = null, managerAlias = null }) {
  const checks = [];
  checks.push(check("fuentes", manifest?.sources?.base?.sha256 && manifest?.outputs?.extracto?.sha256, `BASE ${manifest?.sources?.base?.sha256?.slice(0, 12) ?? "?"}…, extracto ${manifest?.outputs?.extracto?.sha256?.slice(0, 12) ?? "?"}…`));
  checks.push(check("manifiesto_f3", manifest?.f3Snapshot?.name, `snapshot F3 ${manifest?.f3Snapshot?.name ?? "?"}, fecha límite ${manifest?.f3Snapshot?.executionDeadline ?? "?"}`));
  if (f3JournalFile) {
    if (existsSync(f3JournalFile)) { const f3 = readJson(f3JournalFile); checks.push(check("f3_aceptada", f3.state === "ACEPTADO" || f3.state === "HORAS_VERIFICADAS" || Object.values(f3.blocks ?? {}).every((b) => b.acceptedAt), `journal F3 en estado ${f3.state}`)); }
    else checks.push(check("f3_aceptada", false, `no existe el journal F3 (${f3JournalFile})`));
  }
  const snap = snapshot ?? await db.readSnapshot(pkg.rules.map((r) => r.cot).sort());
  checks.push(check("71_cot", snap.ots.length === 71, `${snap.ots.length} OT con coincidencia única`));
  checks.push(check("tasa_iva_16", snap.ots.every((o) => canon(o.workOrder.taxRate, "num") === "0.16"), `work_orders.tax_rate = 0,16 en ${snap.ots.filter((o) => canon(o.workOrder.taxRate, "num") === "0.16").length} de ${snap.ots.length} OT (el generador deriva el honorario con 0,84 fijo)`));
  checks.push(check("encargos_activos_ot_aprobadas", snap.ots.every((o) => o.engagement.status === "active" && o.workOrder.approval === "Approved"), "todas activas y aprobadas"));
  const billed = snap.ots.flatMap((o) => o.installments).filter((i) => i.status !== "Pending").length;
  const fees = snap.ots.flatMap((o) => o.installments).filter((i) => i.type === "fee").length;
  const total = pkg.rules.reduce((sum, r) => sum + r.counts.total, 0);
  checks.push(check("estado_de_cuotas", LOT_ORDER.some((id) => /^(70|75)-/.test(id) && journal.lots[id]?.steps?.commit) ? true : billed === 0, `${fees} cuotas fee en EMS (${billed} no pendientes); la BASE trae ${total}`));
  const facts = await db.readFacts(managerAlias);
  checks.push(check("permisos_del_operador", facts.ownsTables === true, `usuario ${facts.currentUser}: ${facts.ownsTables ? "puede alterar triggers de las tablas del lote" : "NO es propietario de las tablas"}`));
  const needed = new Map(Object.values(PHASE_TRIGGERS).flatMap((p) => [...p.disable, ...p.keep]).map(([t, n]) => [`${t}.${n}`, true]));
  const present = new Map(facts.triggers.map((t) => [`${t.table}.${t.name}`, t.enabled]));
  const badTriggers = [...needed.keys()].filter((k) => present.get(k) !== "O");
  checks.push(check("triggers_nominales", badTriggers.length === 0, badTriggers.length ? `ausentes o no activos: ${badTriggers.join(", ")}` : `${needed.size} triggers nombrados presentes y activos`));
  checks.push(check("administrador_tecnico", facts.technicalAdmins === 1, `${facts.technicalAdmins} administrador(es) bootstrap`));
  checks.push(check("crones_notif_pausados", facts.crons.active === 0 && (facts.crons.total > 0 || environment === "local" || facts.crons.sinPgCron), `${facts.crons.active} activos de ${facts.crons.total}`));
  // E-51 (review greptile, 23/11): fuera de local se tolera SOLO el correo pending `engagement.staffing.changed` que encolan las asignaciones del paso 55 (E-49); con los crones notif-% pausados
  // no sale. Cualquier otro tipo de correo pendiente y cualquier correo «sending» siguen bloqueando. En local nada se tolera (misma regla que `--allow-drift` de la comparación L9).
  const tolerated = environment === "local" ? 0 : Math.min(Number(facts.staffingPendingEmails ?? 0), Number(facts.pendingEmails));
  checks.push(check("sin_correos_en_curso", facts.pendingEmails - tolerated === 0, tolerated ? `${facts.pendingEmails - tolerated} correos pendientes o en envío (más ${tolerated} aviso(s) pending de asignaciones tolerado(s), E-51)` : `${facts.pendingEmails} correos pendientes o en envío`));
  if (managerAlias) checks.push(check("gerente_098", facts.manager.matches === 1 && facts.manager.active === 1 && facts.manager.withRole === 1, `alias ${managerAlias}: ${facts.manager.matches} ficha(s), ${facts.manager.active} activa(s), ${facts.manager.withRole} con rol`));
  checks.push(check("una_ot_por_encargo", facts.multiWorkOrderEngagements === 0, `${facts.multiWorkOrderEngagements} encargos con más de una OT`));
  checks.push(check("sin_cuotas_de_reembolso", facts.feeInstallmentsOtherTypes === 0, `${facts.feeInstallmentsOtherTypes} cuotas que no son de honorarios`));
  const revision = codeRevision(repoRoot);
  checks.push(check("codigo_versionado", environment === "local" || !(revision.endsWith("+sin-commit") || revision === "desconocida"), `revisión ${revision.slice(0, 8)}${revision.endsWith("+sin-commit") ? "+sin-commit" : ""}${environment === "local" ? " (en local solo se avisa)" : " (fuera de local no admite cambios sin commit)"}`));
  const out = { at: new Date().toISOString(), environment, codeRevision: revision, manifestSha256: journal.manifestSha256 ?? null, ok: checks.every((c) => c.ok), checks };
  writeJson(path.join(stateDir, "preflight.json"), out);
  journal.preflight = { at: out.at, ok: out.ok, sha256: fileSha(path.join(stateDir, "preflight.json")) };
  saveJournal(stateDir, journal);
  return out;
}

export async function opClose({ db, pkg, stateDir, journal, repoRoot }) {
  const antes = readJson(path.join(stateDir, "antes.json"));
  const expectedRows = parseExpectedCsv(readFileSync(path.join(stateDir, "esperado_completo.csv"), "utf8"));
  const after = await db.readSnapshot(antes.ots.map((o) => o.cot));
  const lots = LOT_ORDER.filter((id) => journal.lots[id]?.steps?.commit).map(parseLot);
  const result = reconcileAll({ beforeSnapshot: antes, afterSnapshot: after, expectedRows, appliedLots: lots });
  const checks = [];
  checks.push(check("lotes_cerrados", LOT_ORDER.every((id) => lotDone(journal.lots[id])), `${LOT_ORDER.filter((id) => lotDone(journal.lots[id])).length} de ${LOT_ORDER.length} lotes cerrados`));
  // E-19: todo lote con escrituras en el esperado vigente debe estar aprobado con ese esperado, aplicado (COMMIT), conciliado y repetido sin cambios; un lote vacío o sin filas solo cuenta como verificado.
  const lotState = (id) => {
    const record = journal.lots[id]; const exp = journal.expected?.lots?.[id];
    if (!exp) return { id, kind: "sin_esperado", ok: false, why: "no está en el esperado vigente" };
    if (exp.writes === 0) return { id, kind: exp.rows === 0 ? "sin_filas" : "vacio", ok: lotDone(record), why: lotDone(record) ? "" : "lote vacío sin verificar" };
    const missing = ["aprobacion", "commit", "relectura_conciliada", "repeticion_sin_cambios"].filter((step) => (step === "aprobacion" ? record?.approval?.csvSha256 !== exp.sha256 : !record?.steps?.[step]));
    if (record?.empty === true) missing.push("marca de vacío contradictoria");
    return { id, kind: "aplicado", ok: missing.length === 0, why: missing.join(", ") };
  };
  const states = LOT_ORDER.map(lotState); const notOk = states.filter((s) => !s.ok);
  checks.push(check("lotes_no_vacios_aplicados_y_conciliados", notOk.length === 0, notOk.length ? `pendientes: ${notOk.map((s) => `${s.id} (${s.why})`).join("; ")}` : `${states.filter((s) => s.kind === "aplicado").length} lotes aplicados y conciliados, ${states.filter((s) => s.kind === "vacio").length} vacíos verificados y ${states.filter((s) => s.kind === "sin_filas").length} sin filas`));
  checks.push(check("conciliacion_global", result.ok, result.ok ? "cero diferencias sin explicar" : result.problems[0]));
  const fees = after.ots.flatMap((o) => o.installments.filter((i) => i.type === "fee"));
  checks.push(check("CA13_214_cuotas", fees.length === 214, `${fees.length} cuotas de honorarios`));
  const count = (s) => fees.filter((i) => i.status === s).length;
  checks.push(check("CA5_estados", count("Completed") === 80 && count("Invoiced") === 11 && count("Pending") === 123, `Completed ${count("Completed")}, Invoiced ${count("Invoiced")}, Pending ${count("Pending")} (esperado 80/11/123)`));
  const bob = after.ots.filter((o) => o.workOrder.currency === "BOB").length;
  checks.push(check("CA3_monedas", after.ots.length - bob === pkg.manifestCounts?.usdOts && bob === pkg.manifestCounts?.bobOts, `${after.ots.length - bob} en USD y ${bob} en BOB`));
  const out = { at: new Date().toISOString(), codeRevision: codeRevision(repoRoot), ok: checks.every((c) => c.ok), checks, reconcileSha256: result.sha256, lots: LOT_ORDER.map((id) => ({ id, kind: lotState(id).kind, steps: Object.keys(journal.lots[id]?.steps ?? {}), sqlSha256: journal.lots[id]?.sql?.sha256 ?? null, csvSha256: journal.lots[id]?.approval?.csvSha256 ?? null })) };
  writeJson(path.join(stateDir, "cierre.json"), out);
  journal.close = { at: out.at, ok: out.ok, sha256: fileSha(path.join(stateDir, "cierre.json")) };
  saveJournal(stateDir, journal);
  return out;
}

export { fileSha };
