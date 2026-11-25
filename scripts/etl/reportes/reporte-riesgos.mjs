// Informe de Riesgos Legacy ↔ EMS: nivel de riesgo, CEAC (número y fecha) y SAN (número y fecha) de cada OT de cliente.
// Lado Legacy: CSV v3 (ya cargado en `ot` por reporte-datos.mjs). Lado EMS: el JSON que devuelve consultas/riesgos-ems.sql (solo lectura).
// Este módulo no toca ninguna base: compara datos en memoria y escribe el archivo indicado.
import ExcelJS from "exceljs";
import { BORDER, COLORS, fill, styleHeader, toDate } from "./reporte-libro.mjs";
import { formatDate } from "./reporte-datos.mjs";

const clean = (value) => String(value ?? "").trim();
const cleanDate = (value) => clean(value).slice(0, 10);

export const RESULT = Object.freeze({
  ok: "Coincide", missing: "Falta en EMS", onlyEms: "Solo en EMS", empty: "Sin dato en ambos", noOt: "Sin OT en el EMS", pending: "Pendiente de EMS", differences: "Con diferencias",
});
const isProblem = (result) => result.startsWith("Distinto") || result === RESULT.missing || result === RESULT.onlyEms;

/** Lee el JSON de consultas/riesgos-ems.sql. Acepta el objeto completo, solo la lista de filas o el texto de la celda. */
export function parseEmsRiskExport(raw) {
  const parsed = typeof raw === "string" ? JSON.parse(raw.replace(/^﻿/, "")) : raw;
  const value = parsed?.datos && typeof parsed.datos === "string" ? JSON.parse(parsed.datos) : parsed;
  const rows = Array.isArray(value) ? value : value?.filas;
  if (!Array.isArray(rows)) throw new Error("el archivo del EMS no trae la lista «filas»");
  return { generatedAt: Array.isArray(value) ? null : (value.generado ?? null), rows };
}

/** Compara un concepto (varios campos) y devuelve el texto de resultado listo para el libro. */
export function compareConcept(legacyFields, emsFields) {
  const legacy = legacyFields.map((field) => clean(field.value)); const ems = emsFields.map((field) => clean(field.value));
  const legacyHas = legacy.some(Boolean); const emsHas = ems.some(Boolean);
  if (!legacyHas && !emsHas) return RESULT.empty;
  if (legacyHas && !emsHas) return RESULT.missing;
  if (!legacyHas && emsHas) return RESULT.onlyEms;
  const different = legacyFields.filter((field, index) => legacy[index] !== ems[index]).map((field) => field.label);
  return different.length ? `Distinto (${different.join(" y ")})` : RESULT.ok;
}

/** Una fila por OT del Legacy, con su par EMS. `emsRows` null = todavía no se trajo el EMS. */
export function buildRiskRows(ot, emsRows) {
  const byCot = new Map();
  for (const row of emsRows ?? []) { const cot = clean(row.cot); if (cot) byCot.set(cot, [...(byCot.get(cot) ?? []), row]); }
  return ot.map((row) => {
    const matches = byCot.get(row.cot) ?? []; const ems = matches[0] ?? null;
    const base = {
      cot: row.cot, cliente: row.cliente, sociedad: row.sociedad, socio: row.socio, gerente: row.gerente, gestion: row.gestion,
      nivelLegacy: row.nivelRiesgo ?? "", ceacNumeroLegacy: row.ceacNumero, ceacFechaLegacy: cleanDate(row.ceacFecha), sanNumeroLegacy: row.sanNumero, sanFechaLegacy: cleanDate(row.sanFecha),
      emsCodigo: "", nivelEms: "", ceacNumeroEms: "", ceacFechaEms: "", sanNumeroEms: "", sanFechaEms: "", estadoRiesgoEms: "", variasEnEms: matches.length > 1,
      nivelResultado: "", ceacResultado: "", sanResultado: "", resultado: emsRows === null ? RESULT.pending : RESULT.noOt,
    };
    if (!ems) return { ...base, nivelResultado: base.resultado, ceacResultado: base.resultado, sanResultado: base.resultado };
    const merged = {
      ...base, emsCodigo: clean(ems.engagement_code), nivelEms: clean(ems.risk_level), ceacNumeroEms: clean(ems.ceac_number), ceacFechaEms: cleanDate(ems.ceac_completed_at),
      sanNumeroEms: clean(ems.san_approval_id), sanFechaEms: cleanDate(ems.san_completed_at), estadoRiesgoEms: clean(ems.risk_status),
    };
    merged.nivelResultado = compareConcept([{ label: "nivel", value: merged.nivelLegacy }], [{ label: "nivel", value: merged.nivelEms }]);
    merged.ceacResultado = compareConcept([{ label: "número", value: merged.ceacNumeroLegacy }, { label: "fecha", value: merged.ceacFechaLegacy }], [{ label: "número", value: merged.ceacNumeroEms }, { label: "fecha", value: merged.ceacFechaEms }]);
    merged.sanResultado = compareConcept([{ label: "número", value: merged.sanNumeroLegacy }, { label: "fecha", value: merged.sanFechaLegacy }], [{ label: "número", value: merged.sanNumeroEms }, { label: "fecha", value: merged.sanFechaEms }]);
    merged.resultado = [merged.nivelResultado, merged.ceacResultado, merged.sanResultado].some(isProblem) || merged.variasEnEms ? RESULT.differences : RESULT.ok;
    return merged;
  });
}

/** Cuenta resultados por concepto y por sociedad (para la hoja Resumen). */
export function summarizeRisk(rows) {
  const count = (key) => { const out = {}; for (const row of rows) out[row[key] || "(vacío)"] = (out[row[key] || "(vacío)"] ?? 0) + 1; return out; };
  const bySociety = {}; for (const row of rows) { const item = (bySociety[row.sociedad] ??= {}); item[row.resultado] = (item[row.resultado] ?? 0) + 1; }
  return { total: rows.length, resultado: count("resultado"), nivel: count("nivelResultado"), ceac: count("ceacResultado"), san: count("sanResultado"), bySociety, variasEnEms: rows.filter((row) => row.variasEnEms).length };
}

const GROUP_COLORS = { identificacion: COLORS.identificacion, nivel: COLORS.honorarios, ceac: COLORS.riesgos, san: COLORS.horas, resumen: COLORS.ems };
const COLUMNS = [
  { key: "cot", header: "COT", width: 13, group: "identificacion" }, { key: "emsCodigo", header: "Código EMS", width: 14, group: "identificacion" },
  { key: "cliente", header: "Cliente", width: 36, group: "identificacion" }, { key: "sociedad", header: "Sociedad", width: 18, group: "identificacion" },
  { key: "gestion", header: "Gestión", width: 9, group: "identificacion", align: "center" }, { key: "socio", header: "Socio", width: 26, group: "identificacion" }, { key: "gerente", header: "Gerente (Legacy)", width: 26, group: "identificacion" },
  { key: "nivelLegacy", header: "Nivel Legacy", width: 12, group: "nivel", align: "center" }, { key: "nivelEms", header: "Nivel EMS", width: 12, group: "nivel", align: "center", ems: true },
  { key: "nivelResultado", header: "Resultado nivel", width: 18, group: "nivel", result: true },
  { key: "ceacNumeroLegacy", header: "N.º CEAC Legacy", width: 13, group: "ceac", align: "center" }, { key: "ceacNumeroEms", header: "N.º CEAC EMS", width: 13, group: "ceac", align: "center", ems: true },
  { key: "ceacFechaLegacy", header: "Fecha CEAC Legacy", width: 13, group: "ceac", kind: "date" }, { key: "ceacFechaEms", header: "Fecha CEAC EMS", width: 13, group: "ceac", kind: "date", ems: true },
  { key: "ceacResultado", header: "Resultado CEAC", width: 22, group: "ceac", result: true },
  { key: "sanNumeroLegacy", header: "N.º SAN Legacy", width: 14, group: "san", align: "center" }, { key: "sanNumeroEms", header: "N.º SAN EMS", width: 14, group: "san", align: "center", ems: true },
  { key: "sanFechaLegacy", header: "Fecha SAN Legacy", width: 13, group: "san", kind: "date" }, { key: "sanFechaEms", header: "Fecha SAN EMS", width: 13, group: "san", kind: "date", ems: true },
  { key: "sanResultado", header: "Resultado SAN", width: 22, group: "san", result: true },
  { key: "estadoRiesgoEms", header: "Estado del riesgo en EMS", width: 16, group: "resumen", align: "center", ems: true }, { key: "resultado", header: "Resultado general", width: 20, group: "resumen", result: true },
];
const GROUPS = [["identificacion", "Identificación"], ["nivel", "Nivel de riesgo"], ["ceac", "CEAC"], ["san", "SAN"], ["resumen", "Resultado"]];

function resultFill(result) {
  if (result.startsWith("Distinto") || result === RESULT.differences) return COLORS.alertaRoja;
  if (result === RESULT.missing || result === RESULT.noOt) return COLORS.alertaNaranja;
  if (result === RESULT.onlyEms) return COLORS.alertaAzul;
  return null;
}

export async function writeWorkbookRiesgos(rows, meta, path) {
  const workbook = new ExcelJS.Workbook(); workbook.creator = "ETL EMS 2.0"; workbook.created = new Date();
  const summary = summarizeRisk(rows); const emsAsOf = meta.emsGeneratedAt ? `${formatDate(meta.emsGeneratedAt.slice(0, 10))} ${meta.emsGeneratedAt.slice(11, 16)}` : null;
  const scope = meta.sociedad ?? "todas las sociedades";

  const readme = workbook.addWorksheet("Léame", { properties: { tabColor: { argb: `FF${COLORS.ems}` } } }); readme.getColumn(1).width = 120;
  const lines = [
    [`Riesgos Legacy ↔ EMS — OT de cliente — ${scope}`, "title"],
    [`Generado el ${meta.generatedAt}. Legacy: respaldo del sistema anterior del 06/11/2026 (16:00). EMS: ${emsAsOf ? `lectura del ${emsAsOf} (hora de La Paz)` : "todavía no se trajo (las columnas EMS quedan vacías)"}.`],
    [""],
    ["Qué es", "h"],
    [`Una fila por OT de cliente del alcance de la migración (${summary.total}). Compara, lado a lado, lo que tenía el sistema anterior y lo que hay hoy en el EMS: nivel de riesgo, CEAC (número y fecha de aprobación) y SAN (número de solicitud y fecha de aprobación). La clave de correspondencia es el COT, que el EMS conserva al final del nombre del encargo.`],
    ["Nivel de riesgo: el sistema anterior lo guarda como 1, 2 o 3; el EMS lo muestra como Bajo, Moderado o Alto (1 = Bajo, 2 = Moderado, 3 = Alto, confirmado por TI el 06/11/2026). Se compara ya traducido."],
    ["SAN: se compara el número de solicitud y su fecha de aprobación; no se incluyen el número de Sentinel ni los datos de emergencia."],
    [""],
    ["Cómo leer los resultados", "h"],
    ["Coincide: ambos lados tienen el mismo dato. Distinto (número, fecha o nivel): ambos lados tienen dato y no es igual. Falta en EMS: el Legacy tiene dato y el EMS no. Solo en EMS: el EMS tiene un dato que el Legacy no tenía (por ejemplo, un cambio hecho después de la carga). Sin dato en ambos: ninguno de los dos lados tiene ese dato. Sin OT en el EMS: no se encontró el encargo."],
    ["Resultado general = «Con diferencias» si algún concepto es Distinto, Falta en EMS o Solo en EMS (o si el EMS tiene más de una OT de trabajo para el mismo COT)."],
    ["Las columnas grises son del EMS; los colores del resultado: rojo = distinto, naranja = falta, azul = solo en EMS."],
    [""],
    ["Fecha de corte", "h"],
    ["El Legacy es una foto fija (respaldo del 06/11/2026). El EMS cambia con el uso: las diferencias que aparezcan pueden ser correcciones hechas después de la carga y no errores de migración."],
  ];
  lines.forEach(([content, style], index) => {
    const cell = readme.getCell(index + 1, 1); cell.value = content; cell.alignment = { wrapText: true, vertical: "top" };
    if (style === "title") cell.font = { bold: true, size: 14, color: { argb: `FF${COLORS.cuota}` } };
    if (style === "h") cell.font = { bold: true, color: { argb: `FF${COLORS.honorarios}` } };
  });

  // Resumen
  const sheetSummary = workbook.addWorksheet("Resumen", { properties: { tabColor: { argb: `FF${COLORS.riesgos}` } } });
  sheetSummary.columns = [{ width: 34 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }];
  let r = 1;
  const put = (values, { header = false, bold = false } = {}) => { values.forEach((value, index) => { const cell = sheetSummary.getCell(r, index + 1); cell.value = value; cell.border = BORDER; if (header) styleHeader(cell, COLORS.honorarios); else if (bold) cell.font = { bold: true }; if (index) cell.alignment = { horizontal: "center" }; }); r += 1; };
  sheetSummary.getCell(r, 1).value = `Resumen — ${scope} (${summary.total} OT)`; sheetSummary.getCell(r, 1).font = { bold: true, size: 13, color: { argb: `FF${COLORS.cuota}` } }; r += 2;
  put(["Resultado general", "OT"], { header: true });
  for (const [key, value] of Object.entries(summary.resultado)) put([key, value]);
  r += 1;
  put(["Por concepto", "Nivel", "CEAC", "SAN"], { header: true });
  const resultKeys = [...new Set([...Object.keys(summary.nivel), ...Object.keys(summary.ceac), ...Object.keys(summary.san)])];
  for (const key of resultKeys) put([key, summary.nivel[key] ?? 0, summary.ceac[key] ?? 0, summary.san[key] ?? 0]);
  r += 1;
  const societies = Object.keys(summary.bySociety); const states = [...new Set(Object.values(summary.bySociety).flatMap((item) => Object.keys(item)))];
  put(["Por sociedad", ...states], { header: true });
  for (const society of societies) put([society, ...states.map((state) => summary.bySociety[society][state] ?? 0)]);
  if (summary.variasEnEms) { r += 1; put([`OT con más de una OT de trabajo en el EMS: ${summary.variasEnEms}`], { bold: true }); }

  // Riesgos
  const sheet = workbook.addWorksheet("Riesgos", { views: [{ state: "frozen", xSplit: 1, ySplit: 2 }], properties: { tabColor: { argb: `FF${COLORS.cuota}` } } });
  COLUMNS.forEach((column, index) => { sheet.getColumn(index + 1).width = column.width; });
  for (const [group, label] of GROUPS) {
    const indexes = COLUMNS.map((column, index) => (column.group === group ? index + 1 : 0)).filter(Boolean); const start = indexes[0]; const end = indexes.at(-1);
    if (end > start) sheet.mergeCells(1, start, 1, end);
    const cell = sheet.getCell(1, start); cell.value = label; styleHeader(cell, GROUP_COLORS[group]);
    for (let c = start; c <= end; c += 1) sheet.getCell(1, c).fill = fill(GROUP_COLORS[group]);
  }
  sheet.getRow(1).height = 20; sheet.getRow(2).height = 36;
  COLUMNS.forEach((column, index) => { const cell = sheet.getCell(2, index + 1); cell.value = column.header; styleHeader(cell, column.ems ? COLORS.ems : GROUP_COLORS[column.group]); });
  rows.forEach((row, rowIndex) => {
    COLUMNS.forEach((column, index) => {
      const cell = sheet.getCell(3 + rowIndex, index + 1); const value = row[column.key];
      cell.value = column.kind === "date" ? toDate(value) : (value === "" || value === undefined ? null : value);
      if (column.kind === "date") cell.numFmt = "dd/mm/yyyy";
      cell.border = BORDER; cell.alignment = { vertical: "top", horizontal: column.align ?? "left", wrapText: column.width >= 30 };
      if (column.ems) cell.fill = fill(COLORS.gris);
      if (column.result) { const color = resultFill(String(value)); if (color) cell.fill = fill(color); }
    });
  });
  sheet.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: COLUMNS.length } };
  sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  return workbook.xlsx.writeFile(path);
}
