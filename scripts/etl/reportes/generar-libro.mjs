#!/usr/bin/env node
// Genera el libro .xlsx de verificación Legacy ↔ EMS (solo OT de cliente) desde los CSV v3. Solo lee los CSV y escribe el archivo de salida.
// Uso: node scripts/etl/reportes/generar-libro.mjs --dir <carpeta con los CSV v3> [--perfil completo|contabilidad|riesgos] [--ems <riesgos_ems.json>] [--sociedad "Ruizmier Pelaez"|"Ruizmier Jauregui"|ambas] [--out <archivo.xlsx>] [--manifest <snapshot.json>] [--vencida-al AAAA-MM-DD] [--corte-horas AAAA-MM-DD]
import { mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HOURS_CUTOFF, OVERDUE_REFERENCE, SOCIETIES, buildReportData, filterBySociety } from "./reporte-datos.mjs";
import { loadReportSources } from "./reporte-entradas.mjs";
import { writeWorkbook, writeWorkbookContabilidad } from "./reporte-libro.mjs";
import { buildRiskRows, parseEmsRiskExport, writeWorkbookRiesgos } from "./reporte-riesgos.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_MANIFEST = resolve(root, "scripts/etl/snapshots/TimeControlDB_20261106_1600_d41_legacy_total_v1.json");

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]; const value = argv[index + 1];
    if (!["--dir", "--out", "--perfil", "--sociedad", "--manifest", "--vencida-al", "--corte-horas", "--ems"].includes(name) || !value) throw new Error(`argumento no válido: ${name ?? ""}`);
    options[name.slice(2)] = value;
  }
  return options;
}
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.dir) throw new Error("falta --dir (carpeta con los CSV v3)");
  const profile = options.perfil ?? "completo";
  if (!["completo", "contabilidad", "riesgos"].includes(profile)) throw new Error("--perfil debe ser completo, contabilidad o riesgos");
  if (options.ems && profile !== "riesgos") throw new Error("--ems solo aplica al perfil riesgos");
  const society = options.sociedad ?? null;
  if (society && society !== "ambas" && !SOCIETIES.includes(society)) throw new Error(`--sociedad debe ser ${SOCIETIES.map((name) => `"${name}"`).join(", ")} o ambas`);
  const overdueReference = options["vencida-al"] ?? OVERDUE_REFERENCE; const hoursCutoff = options["corte-horas"] ?? HOURS_CUTOFF;
  if (!isDate(overdueReference) || !isDate(hoursCutoff)) throw new Error("las fechas deben tener formato AAAA-MM-DD");
  const { sources, files } = loadReportSources(resolve(options.dir), resolve(options.manifest ?? DEFAULT_MANIFEST));
  const data = buildReportData(sources, { overdueReference, hoursCutoff });
  const generatedAt = new Date().toISOString().slice(0, 10);
  const defaultOut = resolve(root, `bugs/ETL/reportes/salida/Verificacion_Legacy_EMS${{ contabilidad: "_Conta", riesgos: "_Riesgos" }[profile] ?? ""}_${generatedAt.replaceAll("-", "")}.xlsx`);
  const ems = profile === "riesgos" && options.ems ? parseEmsRiskExport(readFileSync(resolve(options.ems), "utf8")) : null;
  const out = resolve(options.out ?? defaultOut);
  const write = profile === "contabilidad" ? writeWorkbookContabilidad : writeWorkbook;
  const writeRisks = (subset, meta, path) => writeWorkbookRiesgos(buildRiskRows(subset.ot, ems ? ems.rows : null), { ...meta, emsGeneratedAt: ems?.generatedAt ?? null }, path);
  // Con --sociedad ambas se escribe un archivo por sociedad (--out es el nombre base: "<base> - <sociedad>.xlsx"); con una sola, --out es el archivo.
  const jobs = society === "ambas" ? SOCIETIES.map((name) => ({ name, path: out.replace(/\.xlsx$/i, "") + ` - ${name}.xlsx` })) : [{ name: society, path: out }];
  const covered = new Set();
  for (const job of jobs) {
    const subset = job.name ? filterBySociety(data, job.name) : data;
    subset.ot.forEach((row) => covered.add(row.cot));
    mkdirSync(dirname(job.path), { recursive: true });
    await (profile === "riesgos" ? writeRisks : write)(subset, { generatedAt, overdueReference, hoursCutoff, sociedad: job.name, files: Object.values(files).map((file) => basename(file)) }, job.path);
    console.log(`Libro generado: ${job.path}`);
    console.log(profile === "riesgos" ? `  ${job.name ?? "Todas las sociedades"} · OT: ${subset.ot.length} · lado EMS: ${ems ? `${ems.rows.length} filas leídas` : "no se trajo (columnas vacías)"}`
      : `  ${job.name ?? "Todas las sociedades"} · OT: ${subset.ot.length} · filas de cuotas y notas: ${subset.cuotas.length} · cuotas vencidas al ${overdueReference}: ${subset.observaciones.vencidas.cuotas}`);
  }
  if (society === "ambas" && covered.size !== data.ot.length) throw new Error(`hay OT sin sociedad conocida: ${data.ot.length - covered.size}`);
}

main().catch((error) => { console.error(`ERROR: ${error.message}`); process.exit(1); });
