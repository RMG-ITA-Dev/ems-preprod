// Consola del ajuste contractual de las 71 OT de Pelaez (plan_v2.md §5).
//
// Insumos congelados (Bloque 1 y v2, sin base de datos):
//   extract   Lee la hoja BASE, valida, aplica las reglas y congela extracto_contractual_v1.csv, reglas_por_ot_v4.csv y el manifiesto v4.
//   verify    Vuelve a leer el Excel y comprueba que lo congelado sigue siendo exactamente lo mismo.
// Pasos del ajuste (Bloque 2; se invocan desde scripts/etl/runbook/60..85-ajuste-*.sh con --env, --run-id y --state-dir):
//   snapshot  60 · SOLO LECTURA: preimagen de las 71 OT (antes.json, una sola vez por instalación).
//   preflight 60 · SOLO LECTURA: verificaciones previas (fuentes, triggers, administrador técnico, crones, 098…).
//   expected  genera el esperado.csv de cada lote (65-A … 80-B) desde la preimagen, la BASE congelada y los CSV de F3. No escribe en la base.
//   accept    registra la aprobación de Marcelo del esperado.csv de un lote, ligada a su SHA-256.
//   sql       genera el SQL determinista de un lote desde el CSV aprobado (rechaza un SHA distinto).
//   apply     --mode rollback | commit | repeat: ensayo, aplicación y repetición sin cambios del MISMO cuerpo SQL.
//   reconcile relectura contra el esperado de los lotes aplicados (--resolve decide un COMMIT incierto).
//   close     85 · SOLO LECTURA: relee las 71 OT, cruza los CA y deja cierre.json.
//   fingerprint-diff  compara la huella legacy (L9) contra la contractual y exige que solo cambie lo declarado; con --strict (paso 60, E-21) no admite NINGÚN cambio.
// Fuera de local, todo paso que opera rechaza un código con cambios sin commit (E-22).
//
// Sin --write, `extract` solo imprime el resumen. Un archivo ya congelado que difiere de lo
// regenerado NO se pisa (las aprobaciones se vinculan a su SHA): hace falta --replace-frozen.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Fase1Error } from "./fase1-db.mjs";
import { FingerprintIncompatibleError, SET_NAMES, assertComparableFingerprints, compareFingerprints } from "./fase3-fingerprint.mjs";
import { createAjusteDb, connectionConfig } from "./ajuste-contractual-db.mjs";
import { LOT_ORDER, acquireLock, assertCodeRevision, assertStateDir, codeRevision, loadJournal, opAccept, opApply, opClose, opExpected, opPreflight, opReconcile, opSnapshot, opSql, readJson, saveJournal } from "./ajuste-contractual-ops.mjs";
import { MANAGER_CHANGES } from "./ajuste-contractual-rules.mjs";
import { loadBudgetSource } from "./ajuste-contractual-budget.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { assertExtractable, buildAnchors, extractBase, loadWorkbook, parseUsdSchedule, sha256Hex, toCsv } from "./ajuste-contractual-extract.mjs";
import { RULES_CSV_COLUMNS, buildOtRules, otRuleToCsvRow } from "./ajuste-contractual-rules.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (file) => path.relative(ROOT, file).split(path.sep).join("/");

// v2 (Bloque 2): aplica E-10 (014 quinta excepción, 135 cuota 1 a Bs 0,04) y E-11 (103 a BOB con TC 6,96) y agrega notas y reprogramaciones.
// v3 (Bloque 2b): aplica E-20 (las notas de retención dicen solo el importe retenido, sin porcentaje) y agrega la columna «notes» a las reglas, para que los textos de
// las notas queden bajo el SHA (v1 y v2 no los cubrían). El extracto de la BASE NO cambia: se conserva extracto_contractual_v1.csv con su SHA; las reglas se
// congelan como reglas_por_ot_v3.csv. v1 y v2 no se sobrescriben.
// v4 (Bloque 2c): aplica E-26 (las 20 cuotas pendientes sin mes de proyección conservan la facturación del Legacy y su pago acordado = facturación + plazo de la OT en
// días calendario) y agrega la columna «pending_without_month_dates» a las reglas. El extracto NO cambia. v1, v2 y v3 quedan como historia con sus SHA.
export const PACKAGE_VERSION = "v4";
export const EXTRACT_FILE = "extracto_contractual_v1.csv";
export const RULES_FILE = "reglas_por_ot_v4.csv";
export const PREVIOUS_MANIFEST = "scripts/etl/snapshots/ajuste_contractual_pelaez_v3.json";
export const DEFAULTS = Object.freeze({
  xlsx: path.join(ROOT, "bugs/plan_pagos/evidencia/Consulta_Contabilidad_Pelaez_JCA_1_respondida_20261119.xlsx"),
  // SHA-256 de la BASE actualizada, de bugs/plan_pagos/evidencia/SHA256.txt (19/11/2026).
  xlsxSha256: "e180a93b7773c5629bcc6e4788394976dd911fd729d21697774ecf9adca9bbb0",
  schedule: path.join(ROOT, "bugs/plan_pagos/extracto/cronograma_usd_contabilidad_20261120.csv"),
  outDir: path.join(ROOT, "bugs/plan_pagos/extracto"),
  manifest: path.join(ROOT, "scripts/etl/snapshots/ajuste_contractual_pelaez_v4.json"),
  f3Manifest: path.join(ROOT, "scripts/etl/snapshots/TimeControlDB_20261106_1600_d41_legacy_total_v2.json"),
  referenceDate: "2026-11-20",
  expectedRows: 214,
  expectedOts: 71,
});
const STEP_COMMANDS = ["snapshot", "preflight", "expected", "accept", "sql", "apply", "reconcile", "close", "fingerprint-diff"];

// Genera, en memoria, todo lo que se congela. Es lo que comparten `extract` y `verify`.
export async function buildPackage(options = {}) {
  const o = { ...DEFAULTS, ...options };
  const { workbook, sha256: baseSha } = await loadWorkbook(o.xlsx, { expectedSha256: o.xlsxSha256 });
  const dateOverrides = o.dateOverridesFile ? JSON.parse(readFileSync(o.dateOverridesFile, "utf8")) : {};
  const extraction = assertExtractable(extractBase(workbook, { expectedRowCount: o.expectedRows, expectedOtCount: o.expectedOts, rowAnchors: o.rowAnchors ?? null, expectedRowsPerOt: o.rowsPerOt ?? null, dateOverrides }));
  const scheduleText = readFileSync(o.schedule, "utf8");
  const schedules = parseUsdSchedule(scheduleText);
  const rules = buildOtRules(extraction.rows, { schedules, referenceDate: o.referenceDate });
  const extractoCsv = toCsv(extraction.rows);
  const reglasCsv = toCsv(rules.map(otRuleToCsvRow), RULES_CSV_COLUMNS);
  const anchors = buildAnchors(extraction.rows);
  const count = (predicate) => extraction.rows.filter(predicate).length;
  const f3 = existsSync(o.f3Manifest) ? JSON.parse(readFileSync(o.f3Manifest, "utf8")) : null;
  const manifest = {
    package: "ajuste_contractual_pelaez",
    version: PACKAGE_VERSION,
    scope: "71 OT de Ruizmier Pelaez (bugs/plan_pagos/decisiones.md y plan_v2.md)",
    note: "Insumos congelados (v4 = Bloque 1 + E-10, E-11, E-20 y E-26). No contiene SQL ni autoriza escribir en ningún ambiente: cada CSV de fase se aprueba en su compuerta.",
    amendments: ["E-10", "E-11", "E-12", "E-20", "E-26"],
    supersedes: existsSync(path.join(ROOT, PREVIOUS_MANIFEST)) ? { manifest: PREVIOUS_MANIFEST, sha256: sha256Hex(readFileSync(path.join(ROOT, PREVIOUS_MANIFEST))), reason: "E-26: las 20 cuotas pendientes sin mes de proyección conservan la facturación del Legacy y su pago acordado pasa a ser facturación + plazo de la OT en días calendario (columna pending_without_month_dates); el extracto de la BASE no cambia" } : null,
    f3Snapshot: f3 ? { name: f3.snapshot, file: rel(o.f3Manifest), sha256: sha256Hex(readFileSync(o.f3Manifest)), executionDeadline: f3.preflight?.executionDeadline ?? null } : null,
    sources: {
      base: { file: rel(o.xlsx), sha256: baseSha, sheet: "BASE COBRANZAS FY24-FY27" },
      usdSchedule: { file: rel(o.schedule), sha256: sha256Hex(scheduleText) },
    },
    outputs: {
      extracto: { file: rel(path.join(o.outDir, EXTRACT_FILE)), sha256: sha256Hex(extractoCsv), rows: extraction.rows.length },
      reglas: { file: rel(path.join(o.outDir, RULES_FILE)), sha256: sha256Hex(reglasCsv), ots: rules.length },
    },
    counts: {
      installments: extraction.rows.length, ots: extraction.ots.length,
      completed: count((r) => r.status === "Completed" && r.retention === 0), invoiced: count((r) => r.status === "Invoiced"),
      retention: count((r) => r.retention === 1), pending: count((r) => r.status === "Pending"),
      pendingWithoutMonth: rules.reduce((sum, r) => sum + r.counts.pendingWithoutMonth, 0),
      usdOts: rules.filter((r) => r.targetCurrency === "USD").length, bobOts: rules.filter((r) => r.targetCurrency === "BOB").length,
    },
    exceptions: {
      feeRoundingTolerance: rules.filter((r) => r.fit.method === "tolerance").map((r) => ({ cot: r.cot, diffCents: Number(r.fit.diffCents) })),
      invoicedAmountFindings: rules.filter((r) => r.issues.length).map((r) => ({ cot: r.cot, issues: r.issues })),
      dateOverrides,
    },
    rowAnchors: anchors.rowAnchors,
    rowsPerOt: anchors.rowsPerOt,
  };
  return { manifest, extractoCsv, reglasCsv, rules, extraction };
}

function writeFrozen(file, text, { replaceFrozen }) {
  if (existsSync(file)) {
    const current = readFileSync(file, "utf8");
    if (current === text) return "sin cambios";
    if (!replaceFrozen) throw new Error(`${rel(file)} ya está congelado y difiere de lo regenerado; las aprobaciones se vinculan a su SHA. Usa --replace-frozen solo si Marcelo decidió invalidarlas.`);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return "escrito";
}

function printSummary(pkg) {
  const { manifest, rules } = pkg;
  const c = manifest.counts;
  console.log(`Extracto: ${c.installments} cuotas en ${c.ots} OT (${c.completed} cobradas + ${c.retention} retenciones, ${c.invoiced} facturadas, ${c.pending} pendientes, ${c.pendingWithoutMonth} sin mes).`);
  console.log(`Moneda destino: ${c.usdOts} OT en USD y ${c.bobOts} en BOB.`);
  console.log(`Honorario a ±0,01 por redondeo: ${manifest.exceptions.feeRoundingTolerance.map((e) => e.cot).join(", ") || "(ninguna)"}.`);
  for (const rule of rules.filter((r) => r.issues.length)) for (const text of rule.issues) console.log(`HALLAZGO ${text}`);
  console.log(`SHA-256: extracto ${manifest.outputs.extracto.sha256} · reglas ${manifest.outputs.reglas.sha256}`);
}

// Carga el paquete congelado y comprueba que coincide con su manifiesto (las aprobaciones se vinculan a esos SHA).
async function loadFrozenPackage(manifestFile, options) {
  if (!existsSync(manifestFile)) throw new Fase1Error("BLOQUEADO", `no existe el manifiesto ${rel(manifestFile)}: ejecute «extract --write»`);
  const frozen = JSON.parse(readFileSync(manifestFile, "utf8"));
  const pkg = await buildPackage({ ...options, xlsxSha256: frozen.sources.base.sha256, rowAnchors: frozen.rowAnchors, rowsPerOt: frozen.rowsPerOt });
  for (const key of ["extracto", "reglas"]) {
    if (frozen.outputs[key].sha256 !== pkg.manifest.outputs[key].sha256) throw new Fase1Error("BLOQUEADO", `${key}: lo regenerado difiere del manifiesto congelado`);
    const onDisk = path.join(ROOT, frozen.outputs[key].file);
    if (!existsSync(onDisk) || sha256Hex(readFileSync(onDisk)) !== frozen.outputs[key].sha256) throw new Fase1Error("BLOQUEADO", `${key}: el archivo ${frozen.outputs[key].file} falta o fue modificado`);
  }
  pkg.manifestCounts = frozen.counts; pkg.frozen = frozen; pkg.manifestSha256 = sha256Hex(readFileSync(manifestFile));
  return pkg;
}

// L9 legacy ↔ contractual: solo puede cambiar el conjunto «engagements» y solo en las claves de las 71 OT; todo lo demás debe ser idéntico.
// E-51: deriva tolerada DESPUÉS de la carga, solo con `tolerateDrift` (la consola lo activa con --allow-drift y el runbook SOLO fuera de local). Es lo que ocurre en un ambiente
// real entre la carga y el ajuste sin tocar las 155 OT: (1) «periods»: alguien inició sesión y la app creó el período de su semana (solo claves NUEVAS; ningún período de la carga
// puede cambiar ni desaparecer); (2) «emailQueue»: las asignaciones iniciales (paso 55) encolan `engagement.staffing.changed` en estado pending (solo ese tipo y estado; los correos
// de la carga no pueden cambiar ni desaparecer). Cualquier otra diferencia sigue bloqueando.
const DRIFT_EMAIL_PREFIX = "engagement.staffing.changed|pending|";
function toleratedDrift(row) {
  if (row.name === "periods") return !row.changed.length && !row.missingInB.length && row.missingInA.length ? row.missingInA.length : 0;
  if (row.name === "emailQueue") {
    const keys = [...row.changed, ...row.missingInA];
    return !row.missingInB.length && keys.length && keys.every((key) => key.startsWith(DRIFT_EMAIL_PREFIX)) ? keys.length : 0;
  }
  return 0;
}

export function explainFingerprintDiff(a, b, cots, { tolerateDrift = false } = {}) {
  assertComparableFingerprints(a, b, { labelA: "A (legacy)", labelB: "B (contractual)" });
  const result = compareFingerprints(a, b, { limit: 100000 }); const allowed = new Set(cots); const problems = []; const drift = new Map();
  for (const row of result.rows) {
    if (row.ok) continue;
    if (row.name !== "engagements") {
      const tolerated = tolerateDrift ? toleratedDrift(row) : 0;
      if (tolerated) drift.set(row.name, tolerated); else problems.push(`el conjunto ${row.name} cambió y no está declarado`);
      continue;
    }
    if (row.countA !== row.countB) problems.push(`engagements: cambió la cantidad (${row.countA} → ${row.countB})`);
    for (const key of [...row.changed, ...row.missingInA, ...row.missingInB]) if (!allowed.has(key.replace(/#\d+$/, ""))) problems.push(allowed.size === 0 ? `engagements: cambió ${key} (la comparación estricta del paso 60 no admite ningún cambio)` : `engagements: cambió ${key}, que no es una de las 71 OT`);
  }
  return { ok: problems.length === 0, problems, drift: Object.fromEntries(drift), rows: result.rows.map((r) => ({ name: r.name, ok: r.ok, drift: drift.get(r.name) ?? 0, changed: r.totals?.changed ?? r.changed?.length ?? 0 })) };
}

const VALUE_OPTIONS = { xlsx: { type: "string" }, schedule: { type: "string" }, "out-dir": { type: "string" }, manifest: { type: "string" }, "date-overrides": { type: "string" },
  env: { type: "string" }, "run-id": { type: "string" }, "state-dir": { type: "string" }, "f3-config": { type: "string" }, lot: { type: "string" }, mode: { type: "string" }, by: { type: "string" }, a: { type: "string" }, b: { type: "string" }, "reference-date": { type: "string" } };
const FLAG_OPTIONS = { strict: { type: "boolean", default: false }, "allow-drift": { type: "boolean", default: false },write: { type: "boolean", default: false }, "replace-frozen": { type: "boolean", default: false }, replace: { type: "boolean", default: false }, resolve: { type: "boolean", default: false } };

export async function main(argv, deps = {}) {   // deps.codeRevision: solo para las pruebas (la revisión del código se lee de git)
  const [command, ...rest] = argv;
  if (!command || ["-h", "--help", "help"].includes(command)) { console.log(`Uso: ajuste-contractual.mjs <extract|verify|${STEP_COMMANDS.join("|")}> [opciones]  (ver el encabezado del archivo)`); return 0; }
  if (!["extract", "verify", ...STEP_COMMANDS].includes(command)) { console.error(`subcomando desconocido: ${command}`); return 2; }
  const { values } = parseArgs({ args: rest, options: { ...VALUE_OPTIONS, ...FLAG_OPTIONS } });
  const options = { ...(values.xlsx && { xlsx: path.resolve(values.xlsx), xlsxSha256: null }), ...(values.schedule && { schedule: path.resolve(values.schedule) }), ...(values["out-dir"] && { outDir: path.resolve(values["out-dir"]) }), ...(values["date-overrides"] && { dateOverridesFile: path.resolve(values["date-overrides"]) }) };
  const manifestFile = values.manifest ? path.resolve(values.manifest) : DEFAULTS.manifest;

  if (command === "verify") {
    if (!existsSync(manifestFile)) { console.error(`no existe el manifiesto ${rel(manifestFile)}: ejecuta primero «extract --write»`); return 1; }
    const frozen = JSON.parse(readFileSync(manifestFile, "utf8"));
    const pkg = await buildPackage({ ...options, xlsxSha256: frozen.sources.base.sha256, rowAnchors: frozen.rowAnchors, rowsPerOt: frozen.rowsPerOt, dateOverridesFile: options.dateOverridesFile });
    const problems = [];
    for (const key of ["extracto", "reglas"]) {
      const expected = frozen.outputs[key].sha256; const regenerated = pkg.manifest.outputs[key].sha256;
      if (expected !== regenerated) problems.push(`${key}: lo regenerado (${regenerated}) difiere del manifiesto (${expected})`);
      const onDisk = path.join(ROOT, frozen.outputs[key].file);
      if (!existsSync(onDisk)) problems.push(`${key}: falta ${frozen.outputs[key].file}`);
      else if (sha256Hex(readFileSync(onDisk)) !== expected) problems.push(`${key}: el archivo en disco ${frozen.outputs[key].file} fue modificado`);
    }
    if (sha256Hex(readFileSync(path.join(ROOT, frozen.sources.usdSchedule.file))) !== frozen.sources.usdSchedule.sha256) problems.push("el cronograma USD cambió");
    if (problems.length) { for (const p of problems) console.error(`✗ ${p}`); return 1; }
    console.log(`✓ El extracto y las reglas congelados coinciden con el Excel (${frozen.sources.base.sha256.slice(0, 16)}…).`);
    return 0;
  }

  if (command === "extract") {
    const pkg = await buildPackage(options);
    printSummary(pkg);
    if (!values.write) { console.log("(sin --write: no se escribió nada)"); return 0; }
    const replaceFrozen = values["replace-frozen"];
    const outDir = options.outDir ?? DEFAULTS.outDir;
    console.log(`${EXTRACT_FILE}: ${writeFrozen(path.join(outDir, EXTRACT_FILE), pkg.extractoCsv, { replaceFrozen })}`);
    console.log(`${RULES_FILE}: ${writeFrozen(path.join(outDir, RULES_FILE), pkg.reglasCsv, { replaceFrozen })}`);
    console.log(`manifiesto: ${writeFrozen(manifestFile, `${JSON.stringify(pkg.manifest, null, 2)}\n`, { replaceFrozen })}`);
    return 0;
  }

  // ---- pasos del ajuste ----
  if (command === "fingerprint-diff") {
    if (!values.a || !values.b) { console.error("uso: fingerprint-diff --a <huella legacy L9> --b <huella del destino> [--strict] [--allow-drift]"); return 2; }
    // --strict (paso 60, E-21): el destino debe ser IDÉNTICO a la línea base legacy (ningún cambio permitido, ni siquiera en las 71 OT).
    const cots = values.strict ? [] : (await loadFrozenPackage(manifestFile, options)).rules.map((r) => r.cot);
    let report;
    try { report = explainFingerprintDiff(readJson(path.resolve(values.a)), readJson(path.resolve(values.b)), cots, { tolerateDrift: Boolean(values["allow-drift"]) }); } catch (error) {
      if (error instanceof FingerprintIncompatibleError) { console.error(`ERROR [BASELINE_INCOMPATIBLE]: ${error.message}`); return 4; }
      throw error;
    }
    for (const row of report.rows) console.log(row.drift ? `TOL  ${row.name.padEnd(15)} ${row.drift} claves de deriva tolerada (E-51)` : `${row.ok ? "OK  " : "DIFF"} ${row.name.padEnd(15)}${row.ok ? "" : ` ${row.changed} cambiadas`}`);
    for (const p of report.problems) console.error(`✗ ${p}`);
    console.log(report.ok ? (values.strict ? (Object.keys(report.drift).length ? "PASS — la huella del destino es idéntica a la línea base salvo la deriva tolerada posterior a la carga (E-51: períodos nuevos y correo pending de asignaciones)" : "PASS — la huella del destino es idéntica a la línea base legacy (sin cambios permitidos)") : "PASS — la huella contractual solo difiere de la legacy en las 71 OT declaradas") : (values.strict ? "ERROR — el destino cambió desde la carga de la línea base" : "ERROR — hay diferencias fuera de lo declarado"));
    return report.ok ? 0 : 2;
  }

  const environment = values.env ?? process.env.ETL_AJUSTE_ENV ?? "local"; const runId = values["run-id"] ?? process.env.ETL_AJUSTE_RUN_ID;
  const stateDir = path.resolve(values["state-dir"] ?? process.env.ETL_AJUSTE_STATE_DIR ?? "");
  if (!runId) throw new Fase1Error("CONFIG", "falta --run-id");
  assertStateDir(stateDir, ROOT);
  const config = connectionConfig({ environment, runId, env: process.env });
  const installationId = `ajuste-${environment}-${runId}`;
  const db = createAjusteDb({ config });
  const needsPackage = ["snapshot", "preflight", "expected", "close", "reconcile"].includes(command);
  const pkg = needsPackage ? await loadFrozenPackage(manifestFile, options) : null;
  const revision = assertCodeRevision({ revision: (deps.codeRevision ?? codeRevision)(ROOT), environment, warn: (text) => console.error(`AVISO — ${text}`) });   // E-22: fuera de local, sin cambios sin commit
  // Revisión de review (greptile, 23/11): TODO comando que llega aquí guarda el journal completo (preflight y close también), así que todos toman el candado, y lo toman
  // ANTES de leer el journal: si se cargara antes, otro aplicador podría terminar entre la carga y el candado y esta orden reescribiría una copia vieja
  // (perdiendo un commitIntent o un commit confirmado). El candado se libera siempre, también si la carga o la validación del manifiesto fallan.
  const release = acquireLock(stateDir, command);
  try {
    const journal = loadJournal(stateDir, { create: { environment, installationId, projectRef: config.expectedProjectRef, codeRevision: revision, manifestSha256: pkg?.manifestSha256 ?? null } });
    if (pkg && journal.manifestSha256 && journal.manifestSha256 !== pkg.manifestSha256) throw new Fase1Error("BLOQUEADO", "el manifiesto congelado cambió desde que se creó el journal: use un run-id nuevo o invalide las aprobaciones");
    if (pkg && !journal.manifestSha256) { journal.manifestSha256 = pkg.manifestSha256; saveJournal(stateDir, journal); }
    if (command === "snapshot") { const r = await opSnapshot({ db, pkg, stateDir, journal, replace: values.replace }); console.log(`preimagen de ${r.ots} OT escrita en ${r.file} (sha256 ${r.sha256.slice(0, 16)}…)`); return 0; }
    if (command === "preflight") {
      const f3Journal = path.join(process.env.ETL_F3_STATE_DIR ?? "", `fase3-f3-${environment}-${runId}.journal.json`);
      const r = await opPreflight({ db, pkg, stateDir, journal, manifest: pkg.frozen, repoRoot: ROOT, environment, f3JournalFile: process.env.ETL_F3_STATE_DIR ? f3Journal : null, managerAlias: Object.values(MANAGER_CHANGES)[0]?.shortName });
      for (const c of r.checks) console.log(`${c.ok ? "OK  " : "FALLA"} ${c.id}: ${c.detail}`);
      console.log(r.ok ? "PREFLIGHT 60: en verde (ninguna escritura de negocio)" : "PREFLIGHT 60: BLOQUEADO");
      return r.ok ? 0 : 2;
    }
    if (command === "expected") {
      const f3Config = values["f3-config"] ? path.resolve(values["f3-config"]) : null;
      if (!f3Config) throw new Fase1Error("CONFIG", "falta --f3-config (la configuración privada de F3 de la instalación: de ahí salen los CSV v3 del presupuesto en la moneda destino)");
      const snapshot = readJson(path.join(stateDir, "antes.json"));
      const r = opExpected({ pkg, snapshot, budgetSource: loadBudgetSource(f3Config), referenceDate: values["reference-date"] ?? DEFAULTS.referenceDate, stateDir, journal, replaceFrozen: values["replace-frozen"] });
      console.log(`esperado completo sha256 ${r.fullSha256.slice(0, 16)}… · niveles ${JSON.stringify(r.levels)} · hallazgos ${r.findings.length}`);
      for (const [id, l] of Object.entries(r.lots)) console.log(`  ${id}: ${l.ots} OT, ${l.rows} filas, ${l.writes} escrituras, sha256 ${l.sha256.slice(0, 12)}…`);
      for (const text of r.findings) console.error(`HALLAZGO ${text}`);
      return r.findings.length ? 2 : 0;
    }
    if (command === "accept") { const r = opAccept({ stateDir, journal, lot: values.lot, by: values.by }); console.log(`lote ${r.lot} aprobado por ${values.by}: esperado.csv ${r.csvSha256.slice(0, 16)}…${r.empty ? " (lote vacío: verificado, sin SQL)" : ""}`); return 0; }
    if (command === "sql") { const r = opSql({ stateDir, journal, lot: values.lot }); console.log(r.empty ? `lote ${r.lot} vacío: verificado, sin SQL` : `lote ${r.lot}: ajuste.sql sha256 ${r.sha256.slice(0, 16)}… (${r.cots} OT)`); return 0; }
    if (command === "apply") {
      if (environment !== "local" && values.mode !== "rollback" && process.env.ETL_AJUSTE_WINDOW_CONFIRMED !== config.expectedProjectRef) throw new Fase1Error("CONFIG", `fuera de local, aplicar exige ETL_AJUSTE_WINDOW_CONFIRMED=${config.expectedProjectRef} (ventana exclusiva confirmada por el runbook)`);
      const r = await opApply({ db, stateDir, journal, lot: values.lot, mode: values.mode, pkg });
      console.log(JSON.stringify(r.report ?? r));
      return r.reconcile && !r.reconcile.ok ? 3 : 0;
    }
    if (command === "reconcile") {
      const r = await opReconcile({ db, stateDir, journal, lot: values.lot, pkg, resolve: values.resolve });
      console.log(r.ok ? `lote ${values.lot}: conciliado (${r.ots} OT, cero diferencias sin explicar)` : r.resolved ? r.problems[0] : `NO concilia: ${r.problems.slice(0, 5).join(" | ")}`);
      return r.ok ? 0 : 3;
    }
    if (command === "close") {
      const r = await opClose({ db, pkg, stateDir, journal, repoRoot: ROOT });
      for (const c of r.checks) console.log(`${c.ok ? "OK  " : "FALLA"} ${c.id}: ${c.detail}`);
      console.log(r.ok ? "CIERRE 85: en verde" : "CIERRE 85: BLOQUEADO");
      return r.ok ? 0 : 2;
    }
  } finally { release(); }
  return 0;
}

// Mismos códigos que F1 a F3 y que el README: 2 BLOQUEADO, 3 RECONCILIACION_REQUERIDA, 1 el resto.
export const exitCodeFor = (error) => (error?.code === "BLOQUEADO" || error?.code === "CONFIG" ? 2 : ["RECONCILIACION_REQUERIDA", "SQL_INCIERTO"].includes(error?.code) ? 3 : 1);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(`ERROR${error?.code ? ` [${error.code}]` : ""}: ${error.message}`); process.exitCode = exitCodeFor(error); });
}
