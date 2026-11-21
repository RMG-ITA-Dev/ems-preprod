#!/usr/bin/env node
// Consola del ajuste contractual de las 71 OT de Pelaez (plan_v2.md §5).
//
// BLOQUE 1 (este archivo): solo lectura del Excel de Contabilidad y escritura de insumos PRIVADOS
// en bugs/plan_pagos/extracto/ y del manifiesto en scripts/etl/snapshots/. NO abre ninguna base,
// no genera SQL y no escribe en Test ni en producción.
//   extract   Lee la hoja BASE, valida, aplica las reglas y congela extracto_contractual_v1.csv,
//             reglas_por_ot_v1.csv y el manifiesto (con SHA-256 de cada fuente y cada salida).
//   verify    Vuelve a leer el Excel y comprueba que lo congelado sigue siendo exactamente lo mismo.
// Los subcomandos snapshot, expected, accept, sql, apply, reconcile y fingerprint-diff del plan
// pertenecen al Bloque 2 y todavía no existen: pedirlos es un error, no una omisión silenciosa.
//
// Sin --write, `extract` solo imprime el resumen. Un archivo ya congelado que difiere de lo
// regenerado NO se pisa (las aprobaciones se vinculan a su SHA): hace falta --replace-frozen.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { assertExtractable, buildAnchors, extractBase, loadWorkbook, parseUsdSchedule, sha256Hex, toCsv } from "./ajuste-contractual-extract.mjs";
import { RULES_CSV_COLUMNS, buildOtRules, otRuleToCsvRow } from "./ajuste-contractual-rules.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (file) => path.relative(ROOT, file).split(path.sep).join("/");

export const PACKAGE_VERSION = "v1";
export const DEFAULTS = Object.freeze({
  xlsx: path.join(ROOT, "bugs/plan_pagos/evidencia/Consulta_Contabilidad_Pelaez_JCA_1_respondida_20261119.xlsx"),
  // SHA-256 de la BASE actualizada, de bugs/plan_pagos/evidencia/SHA256.txt (19/11/2026).
  xlsxSha256: "e180a93b7773c5629bcc6e4788394976dd911fd729d21697774ecf9adca9bbb0",
  schedule: path.join(ROOT, "bugs/plan_pagos/extracto/cronograma_usd_contabilidad_20261120.csv"),
  outDir: path.join(ROOT, "bugs/plan_pagos/extracto"),
  manifest: path.join(ROOT, "scripts/etl/snapshots/ajuste_contractual_pelaez_v1.json"),
  f3Manifest: path.join(ROOT, "scripts/etl/snapshots/TimeControlDB_20261106_1600_d41_legacy_total_v2.json"),
  referenceDate: "2026-11-20",
  expectedRows: 214,
  expectedOts: 71,
});
const BLOCK_2 = ["snapshot", "expected", "accept", "sql", "apply", "reconcile", "fingerprint-diff"];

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
    note: "Insumos congelados del Bloque 1. No contiene SQL ni autoriza escribir en ningún ambiente: cada CSV de fase se aprueba en su compuerta.",
    f3Snapshot: f3 ? { name: f3.snapshot, file: rel(o.f3Manifest), sha256: sha256Hex(readFileSync(o.f3Manifest)), executionDeadline: f3.preflight?.executionDeadline ?? null } : null,
    sources: {
      base: { file: rel(o.xlsx), sha256: baseSha, sheet: "BASE COBRANZAS FY24-FY27" },
      usdSchedule: { file: rel(o.schedule), sha256: sha256Hex(scheduleText) },
    },
    outputs: {
      extracto: { file: rel(path.join(o.outDir, "extracto_contractual_v1.csv")), sha256: sha256Hex(extractoCsv), rows: extraction.rows.length },
      reglas: { file: rel(path.join(o.outDir, "reglas_por_ot_v1.csv")), sha256: sha256Hex(reglasCsv), ots: rules.length },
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

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || ["-h", "--help", "help"].includes(command)) { console.log("Uso: ajuste-contractual.mjs <extract|verify> [--xlsx f] [--schedule f] [--out-dir d] [--manifest f] [--date-overrides f.json] [--write] [--replace-frozen]"); return 0; }
  if (BLOCK_2.includes(command)) { console.error(`«${command}» pertenece al Bloque 2 del plan y todavía no está implementado.`); return 2; }
  if (!["extract", "verify"].includes(command)) { console.error(`subcomando desconocido: ${command}`); return 2; }
  const { values } = parseArgs({ args: rest, options: {
    xlsx: { type: "string" }, schedule: { type: "string" }, "out-dir": { type: "string" }, manifest: { type: "string" }, "date-overrides": { type: "string" },
    write: { type: "boolean", default: false }, "replace-frozen": { type: "boolean", default: false },
  } });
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

  const pkg = await buildPackage(options);
  printSummary(pkg);
  if (!values.write) { console.log("(sin --write: no se escribió nada)"); return 0; }
  const replaceFrozen = values["replace-frozen"];
  const outDir = options.outDir ?? DEFAULTS.outDir;
  console.log(`extracto_contractual_v1.csv: ${writeFrozen(path.join(outDir, "extracto_contractual_v1.csv"), pkg.extractoCsv, { replaceFrozen })}`);
  console.log(`reglas_por_ot_v1.csv: ${writeFrozen(path.join(outDir, "reglas_por_ot_v1.csv"), pkg.reglasCsv, { replaceFrozen })}`);
  console.log(`manifiesto: ${writeFrozen(manifestFile, `${JSON.stringify(pkg.manifest, null, 2)}\n`, { replaceFrozen })}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(`ERROR: ${error.message}`); process.exitCode = 1; });
}
