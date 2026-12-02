// CLI del paso 95 (corrección del presupuesto de horas por categoría, opción D). Sin conexiones a bases: lee archivos y escribe archivos.
//   manifest         --engagements <csv> --plan-hours <csv> --out <json>     genera el manifiesto cerrado (71 COT de Auditoría) con su SHA-256
//   verify-manifest  --manifest <json>                                       recalcula el SHA del manifiesto y el de los archivos de código que congela
//   report           --manifest <json> --inventory <json> --out-dir <dir>    planifica contra el inventario leído de la base y emite el informe + los CSV del SQL
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseCsv } from "./fase2-input.mjs";
import { ENGAGEMENT_HEADERS, PLAN_HEADERS } from "./fase3-matrix.mjs";
import { MAPPING_VERSION, buildCasillas, d35Projection, textOf, unitsOf } from "./legacy-casillas-v1.mjs";
import { planAll } from "./horas-categoria-plan.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// SHA-256 de un texto con los saltos de línea normalizados a LF: el mismo archivo da el mismo hash en un checkout con CRLF (Windows, core.autocrlf=true) y en uno con LF
// (Linux, macOS, CI). Sin esto el manifiesto, generado en una plataforma, no verificaba en la otra. La conversión latin1 es byte a byte (no altera otros bytes).
export const textSha = (bytes) => sha256(Buffer.from(Buffer.from(bytes).toString("latin1").replaceAll("\r\n", "\n"), "latin1"));
const fileSha = (file) => textSha(readFileSync(file));
const snapshotsSha = () => {
  const dir = path.join(here, "snapshots"); const names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
  return sha256(names.map((n) => `${n}:${fileSha(path.join(dir, n))}`).join("\n"));
};
const codeShas = () => ({ d35: fileSha(path.join(here, "fase3-matrix.mjs")), snapshots: snapshotsSha() });
const mapToObject = (map) => Object.fromEntries([...map].map(([k, v]) => [k, textOf(v)]));
const objectToMap = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, unitsOf(v, k)]));
const canonical = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
const arg = (args, name, optional = false) => {
  const i = args.indexOf(name); if (i < 0 || !args[i + 1]) { if (optional) return undefined; throw new Error(`falta ${name}`); } return args[i + 1];
};

export function buildManifest({ engagements, planRows, engagementsSha, planSha }) {
  const scope = engagements.filter((e) => Number(e.legacy_department_id) === 1);
  const cots = scope.map((e) => String(e.legacy_cot).trim()).sort();
  const set = new Set(cots); const plan = planRows.filter((r) => set.has(String(r.legacy_cot).trim()));
  const target = buildCasillas({ engagements: scope, planRows: plan }); const d35 = d35Projection({ engagements: scope, planRows: plan });
  const targets = {}; let hours = 0n; let linesWithHours = 0; let cells = 0; let sqrLines = 0;
  for (const cot of cots) {
    const t = target.get(cot); const d = d35.get(cot);
    targets[cot] = {
      lines: mapToObject(t.lines), cells: mapToObject(t.cells),
      rows: t.rows.map((r) => ({ planId: r.planId, hours: textOf(r.hours), origin: r.origin, categories: r.categories })),
      d35: { lines: mapToObject(d.lines), cells: mapToObject(d.cells) },
    };
    hours += t.total; linesWithHours += t.lines.size; cells += t.cells.size; if (t.lines.has("SQR")) sqrLines += 1;
  }
  const body = { version: MAPPING_VERSION, sources: { engagements: engagementsSha, planHours: planSha, ...codeShas() }, cots, expected: { ot: cots.length, linesWithHours, cells, hours: textOf(hours), sqrLines }, targets };
  return { ...body, sha: sha256(canonical(body)) };
}

export function loadManifest(file) {
  const manifest = JSON.parse(readFileSync(file, "utf8")); const { sha, ...body } = manifest;
  if (sha !== sha256(canonical(body))) throw new Error("el SHA-256 del manifiesto no coincide con su contenido");
  const targetByCot = new Map(); const d35ByCot = new Map();
  for (const cot of manifest.cots) {
    const t = manifest.targets[cot];
    targetByCot.set(cot, { cot, rows: t.rows.map((r) => ({ planId: r.planId, hours: unitsOf(r.hours, "horas"), origin: r.origin, categories: r.categories })), cells: objectToMap(t.cells), lines: objectToMap(t.lines), total: [...objectToMap(t.cells).values()].reduce((a, b) => a + b, 0n) });
    d35ByCot.set(cot, { cells: objectToMap(t.d35.cells), lines: objectToMap(t.d35.lines) });
  }
  return { manifest, targetByCot, d35ByCot };
}

export function verifyManifest(file) {
  const { manifest } = loadManifest(file); const now = codeShas(); const problems = [];
  if (manifest.version !== MAPPING_VERSION) problems.push(`versión ${manifest.version} ≠ ${MAPPING_VERSION}`);
  for (const key of Object.keys(now)) if (manifest.sources[key] !== now[key]) problems.push(`${key}: el código cambió desde que se generó el manifiesto`);
  return { sha: manifest.sha, problems };
}

// inventario → estado actual por COT. Las horas y las tarifas llegan como texto de numeric.
function currentFromInventory(inventory) {
  const byCot = new Map(inventory.scope.map((cot) => [cot, { lines: [], cells: [] }]));
  for (const l of inventory.lines) byCot.get(l.cot)?.lines.push({ wo_line_id: l.wo_line_id, category: l.category, hours: l.hours, rate: l.rate });
  for (const c of inventory.cells) byCot.get(c.cot)?.cells.push({ id: c.id, category: c.category, activity: c.activity, hours: c.hours });
  for (const cot of [...byCot.keys()]) if (!inventory.wo.some((w) => w.cot === cot)) byCot.delete(cot);
  return byCot;
}

// Precondiciones medidas por el preflight SQL (checks) y control D10 (horasSQR > 0 ⇔ engagements.sqr_id) OT por OT. Lista de problemas; vacía = todo en verde.
export function checkProblems({ checks, inventory, targetByCot, requirePaso90 = true }) {
  const problems = [];
  if (!checks) return ["el inventario no trae las comprobaciones (checks)"];
  for (const key of ["missing_cots", "duplicate_cots", "wo_not_one", "worksheet_not_one"]) if ((checks[key] ?? []).length) problems.push(`${key}: ${checks[key].slice(0, 5).join(", ")}${checks[key].length > 5 ? "…" : ""}`);
  // Un encargo Finalizado (override 7) NO es un problema: el cron finalize-engagements finaliza a diario los encargos vencidos y esta corrección solo reparte las mismas horas
  // y el mismo honorario entre categorías. Se informa como aviso (report.finalized, desde checks.finalized_cots). El inventario trata NULL, 4 (Aprobado explícito) y 7 (Finalizado) como el mismo valor: el cron finalize-engagements pasa a 7 los encargos cuyo estado efectivo es Aprobado (override NULL o 4, engagement_is_approved_state), también después del apply, y la reversa debe seguir siendo posible. Los demás overrides (1, 2, 3, 5, 6, 8, 9) sí entran en el md5: si cambian entre el preflight aprobado y el apply, el apply se niega.
  for (const key of ["wo_not_approved", "worksheet_not_approved", "non_audit_categories", "duplicate_lines", "sqr_category_with_hours"]) if (Number(checks[key]) !== 0) problems.push(`${key} = ${checks[key]} (debe ser 0)`);
  const p = checks.paso90 ?? {};
  if (requirePaso90 && (p.practicas_2_7_inactive !== 6 || p.practicas_0_1_active !== 2 || !p.jauregui_inactive || !p.pelaez_active || p.engagements_jauregui !== 0 || p.engagements_practica_2_7 !== 0)) {
    problems.push(`el paso 90 (baja de Jauregui) no está aplicado en esta base: ${JSON.stringify(p)}`);
  }
  for (const wo of inventory.wo) {
    const t = targetByCot.get(wo.cot); const hasSqrLine = Boolean(t?.lines.has("SQR"));
    if (t && hasSqrLine !== Boolean(wo.has_sqr_id)) problems.push(`D10 ${wo.cot}: horasSQR ${hasSqrLine ? "> 0" : "= 0"} pero sqr_id ${wo.has_sqr_id ? "asignado" : "vacío"}`);
  }
  return problems;
}

export function buildReport({ manifest, targetByCot, d35ByCot, inventory, checks, requirePaso90 = true }) {
  const result = planAll({ manifestCots: manifest.cots, currentByCot: currentFromInventory(inventory), targetByCot, d35ByCot });
  const sum = (key) => result.plans.reduce((s, p) => s + (p.counts[key] ?? 0), 0);
  const totals = { ot: result.plans.length, lines: sum("lines"), linesWithHours: sum("linesWithHours"), zeroLines: sum("zeroLines"), lineInserts: sum("lineInserts"), lineUpdates: sum("lineUpdates"), cells: sum("cells"), cellUpdates: sum("cellUpdates"), cellDeletes: sum("cellDeletes"), cellInserts: sum("cellInserts"), hours: textOf(result.plans.reduce((s, p) => s + (p.hours?.after ?? 0n), 0n)), feeDifferences: result.plans.filter((p) => p.fee && p.fee.before !== p.fee.after).length };
  const problems = checks === undefined ? [] : checkProblems({ checks, inventory, targetByCot, requirePaso90 });
  const outside = checks?.audit_ots_outside_scope ?? [];
  if (result.verdict === "aplicar") {
    const e = manifest.expected;
    if (totals.ot !== e.ot) problems.push(`OT ${totals.ot} ≠ ${e.ot}`);
    if (totals.linesWithHours !== e.linesWithHours) problems.push(`líneas con horas ${totals.linesWithHours} ≠ ${e.linesWithHours}`);
    if (totals.cells !== e.cells) problems.push(`celdas ${totals.cells} ≠ ${e.cells}`);
    if (totals.hours !== e.hours) problems.push(`horas ${totals.hours} ≠ ${e.hours}`);
    if (totals.lineInserts !== e.sqrLines) problems.push(`líneas nuevas ${totals.lineInserts} ≠ SQR esperadas ${e.sqrLines}`);
    if (totals.feeDifferences !== 0) problems.push(`${totals.feeDifferences} OT con honorario distinto`);
  }
  const finalized = [...(checks?.finalized_cots ?? [])].sort();
  return { ...result, totals, problems, outside, finalized };
}

const SEP = ",\n  ";
const sqlText = (value) => `'${String(value).replaceAll("'", "''")}'`;
const sqlNumber = (value) => { if (!/^\d+(\.\d+)?$/.test(String(value))) throw new Error(`número inválido para SQL: ${value}`); return String(value); };
const sqlUuid = (value) => { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value))) throw new Error(`uuid inválido para SQL: ${value}`); return `'${value}'`; };

// Escribe los insumos del SQL como archivos .sql que crean tablas temporales (sin copy: funciona igual con psql de Windows y de Linux).
//   target.sql: objetivo legacy_casillas_v1 (líneas y celdas con horas) · pre.sql: preimagen (para --mode revert) · report.json
export function writeSqlInputs({ manifest, targetByCot, report, inventory, outDir }) {
  mkdirSync(outDir, { recursive: true });
  const lines = []; const cells = [];
  for (const cot of manifest.cots) {
    const t = targetByCot.get(cot);
    for (const [category, units] of [...t.lines].sort()) lines.push(`(${sqlText(cot)}, ${sqlText(category)}, ${sqlNumber(textOf(units))})`);
    for (const [key, units] of [...t.cells].sort()) { const [category, activity] = key.split("|"); cells.push(`(${sqlText(cot)}, ${sqlText(category)}, ${sqlText(activity)}, ${sqlNumber(textOf(units))})`); }
  }
  writeFileSync(path.join(outDir, "target.sql"), [
    "-- Generado por horas-categoria.mjs report. Objetivo legacy_casillas_v1 (solo líneas y celdas con horas > 0).",
    "CREATE TEMP TABLE t_lines (cot text NOT NULL, category text NOT NULL, hours numeric NOT NULL) ON COMMIT DROP;",
    `INSERT INTO t_lines VALUES ${lines.join(SEP)};`,
    "CREATE TEMP TABLE t_cells (cot text NOT NULL, category text NOT NULL, activity text NOT NULL, hours numeric NOT NULL) ON COMMIT DROP;",
    `INSERT INTO t_cells VALUES ${cells.join(SEP)};`, "",
  ].join("\n"), "utf8");
  writeFileSync(path.join(outDir, "pre.sql"), [
    "-- Generado por horas-categoria.mjs report. Preimagen del inventario (líneas y celdas tal como estaban antes de la corrección).",
    "CREATE TEMP TABLE t_pre_lines (wo_line_id uuid NOT NULL, wo_id uuid NOT NULL, category_id uuid NOT NULL, hours numeric NOT NULL, rate numeric NOT NULL) ON COMMIT DROP;",
    `INSERT INTO t_pre_lines VALUES ${inventory.lines.map((l) => `(${sqlUuid(l.wo_line_id)}, ${sqlUuid(l.wo_id)}, ${sqlUuid(l.category_id)}, ${sqlNumber(l.hours)}, ${sqlNumber(l.rate)})`).join(SEP)};`,
    "CREATE TEMP TABLE t_pre_cells (id uuid NOT NULL, worksheet_id uuid NOT NULL, category_id uuid NOT NULL, activity_id uuid NOT NULL, hours numeric NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL) ON COMMIT DROP;",
    `INSERT INTO t_pre_cells VALUES ${inventory.cells.map((c) => `(${sqlUuid(c.id)}, ${sqlUuid(c.worksheet_id)}, ${sqlUuid(c.category_id)}, ${sqlUuid(c.activity_id)}, ${sqlNumber(c.hours)}, ${sqlText(c.created_at)}, ${sqlText(c.updated_at)})`).join(SEP)};`, "",
  ].join("\n"), "utf8");
  writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ verdict: report.verdict, tally: report.tally, totals: report.totals, problems: report.problems, finalized: report.finalized }, null, 2), "utf8");
}

export function printReport(report) {
  const t = report.totals;
  console.log(`Veredicto: ${report.verdict} · clases a/b/c = ${report.tally.a}/${report.tally.b}/${report.tally.c}`);
  console.table({ OT: t.ot, "líneas después": t.lines, "con horas": t.linesWithHours, "en 0 h": t.zeroLines, "SQR nuevas": t.lineInserts, "líneas modificadas": t.lineUpdates, "celdas después": t.cells, "celdas UPDATE": t.cellUpdates, "celdas DELETE": t.cellDeletes, "celdas INSERT": t.cellInserts, "horas": t.hours, "OT con honorario distinto": t.feeDifferences });
  for (const plan of report.plans.filter((p) => p.class === "c").slice(0, 10)) console.log(`  ${plan.cot}: ${plan.reasons.slice(0, 3).join(" | ")}`);
  for (const problem of report.problems) console.log(`  PROBLEMA: ${problem}`);
  if (report.finalized?.length) console.log(`  AVISO: ${report.finalized.length} OT con el encargo Finalizado (override 7; se corrigen igual, mismas horas y mismo honorario): ${report.finalized.join(", ")}`);
  if (report.outside?.length) console.log(`  AUDITORÍA fuera del manifiesto (no se tocan): ${report.outside.length} → ${report.outside.slice(0, 10).join(", ")}${report.outside.length > 10 ? "…" : ""}`);
}

// 0 = aplicar (todo en verde) · 10 = ya aplicado (todo en verde) · 2 = cualquier otra cosa. Una precondición incumplida bloquea también el «ya aplicado»:
// una base con la forma corregida pero con una OT sin aprobar, el control D10 en rojo o sin el paso 90 no se informa como éxito.
export function exitCodeOf(report) {
  if (report.problems.length > 0) return 2;
  if (report.verdict === "aplicar") return 0;
  if (report.verdict === "ya-aplicado") return 10;
  return 2;
}

export function run(args = process.argv.slice(2)) {
  const [command] = args;
  if (command === "manifest") {
    const engagementsFile = arg(args, "--engagements"); const planFile = arg(args, "--plan-hours"); const out = arg(args, "--out");
    const engagements = parseCsv(readFileSync(engagementsFile, "utf8"), ENGAGEMENT_HEADERS, "encargos");
    const planRows = parseCsv(readFileSync(planFile, "utf8"), PLAN_HEADERS, "planificación");
    const manifest = buildManifest({ engagements, planRows, engagementsSha: fileSha(engagementsFile), planSha: fileSha(planFile) });
    mkdirSync(path.dirname(out), { recursive: true }); writeFileSync(out, `${JSON.stringify(manifest, null, 1)}\n`, "utf8");
    console.log(JSON.stringify({ sha: manifest.sha, expected: manifest.expected }, null, 2)); return 0;
  }
  if (command === "verify-manifest") {
    const { sha, problems } = verifyManifest(arg(args, "--manifest"));
    console.log(`manifiesto sha256 ${sha}`); for (const p of problems) console.error(`ERROR: ${p}`); return problems.length ? 1 : 0;
  }
  if (command === "report") {
    const { manifest, targetByCot, d35ByCot } = loadManifest(arg(args, "--manifest"));
    const parsed = JSON.parse(readFileSync(arg(args, "--inventory"), "utf8")); const inventory = parsed.inventory;
    // Solo local puede omitir la comprobación del paso 90 (la base local no es un clon de producción); Test y producción la exigen siempre.
    const report = buildReport({ manifest, targetByCot, d35ByCot, inventory, checks: parsed.checks, requirePaso90: arg(args, "--paso90", true) !== "omitir" });
    printReport(report);
    const outDir = arg(args, "--out-dir", true);
    if (outDir) writeSqlInputs({ manifest, targetByCot, report, inventory, outDir });
    return exitCodeOf(report);
  }
  console.error("uso: horas-categoria.mjs manifest|verify-manifest|report ..."); return 64;
}

// pathToFileURL arma bien la URL en Windows (C:\...) y en Linux/macOS (/home/...); concatenar «file:///» rompía las rutas que ya empiezan con «/».
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.exitCode = run(); } catch (error) { console.error(`ERROR: ${error.message}`); process.exitCode = 1; }
}
