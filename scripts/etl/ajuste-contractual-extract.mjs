// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §3 y §5): EXTRACTOR de la hoja
// «BASE COBRANZAS FY24-FY27» del Excel de Contabilidad.
//
// Solo LEE. No toca ningún ambiente: de un .xlsx produce filas normalizadas (valor original,
// valor interpretado, hoja, celda, COT completo, número de cuota de origen y destino, regla y
// fuente) que después se congelan en un CSV con su SHA-256. Todo el cálculo contractual
// (honorario, cuotas, TC, fechas) vive en ajuste-contractual-rules.mjs.
//
// Las partes puras (`extractBase`, `parseDateText`, `parseUsdSchedule`, `toCsv`) no abren
// archivos: reciben un libro de exceljs ya cargado, para poder probarlas con un libro sintético.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const SHEET_NAME = "BASE COBRANZAS FY24-FY27";
export const FIRST_DATA_ROW = 2;
export const COT_PATTERN = /^\d{4}\.\d{2}\.\d{3}$/;

// Columnas usadas (A=1). La cabecera esperada se valida entera: un libro con las columnas
// movidas no se interpreta, se rechaza.
export const COLUMNS = Object.freeze({
  estado: 1, ciudad: 2, cliente: 3, cot: 4, sociedad: 5, servicio: 6, corte: 7, gestion: 8,
  fechaContrato: 9, plazo: 10, socio: 11, gerente: 12, moneda: 13, honorario: 14, pagosCuenta: 15,
  formaPago: 16, status: 17, cuota: 18, factura: 19, fechaEmision: 20, importeFacturado: 21,
  tcEmision: 22, fechaPago: 23, importeRecibido: 24,
});
export const PROJECTION_FIRST_COLUMN = 29; // AC = febrero 2026
export const PROJECTION_LAST_COLUMN = 60;  // BH = septiembre 2028

const EXPECTED_HEADERS = Object.freeze({
  1: "ESTADO", 2: "CIUDAD", 3: "CLIENTE", 4: "OT", 5: "SOCIEDAD", 6: "SERVICIO", 7: "CORTE", 8: "GESTION",
  9: "FECHA CONTRATO", 10: "CONDICIONES DE PAGO / DIAS", 11: "SOCIO", 12: "GERENTE", 13: "MONEDA CONTRATO",
  14: "HONORARIOS IMPORTE BOB", 15: "PAGOS A CUENTA", 16: "FORMA DE PAGO", 17: "STATUS", 18: "CUOTA", 19: "FACTURA",
  20: "FECHA DE EMISION", 21: "IMPORTE FACTURADO", 22: "T/C FECHA EMISION", 23: "FECHA DE PAGO", 24: "IMPORTE RECIBIDO",
  25: "IMPORTE POR FACTURAR", 26: "FACTURAS POR COBRAR", 27: "TOTAL POR COBRAR", 28: "PROYECCION",
});

const MONTHS = Object.freeze({
  ENERO: 1, FEBRERO: 2, MARZO: 3, ABRIL: 4, MAYO: 5, JUNIO: 6, JULIO: 7, AGOSTO: 8,
  SEPTIEMBRE: 9, OCTUBRE: 10, NOVIEMBRE: 11, DICIEMBRE: 12,
});
const SPANISH_MONTH_ABBREVIATION = Object.freeze({
  ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, OCT: 10, NOV: 11, DIC: 12,
});

export const STATUS_MAP = Object.freeze({
  OK: { status: "Completed", retention: false },
  "POR COBRAR": { status: "Invoiced", retention: false },
  PENDIENTE: { status: "Pending", retention: false },
  // Retención de garantía: se carga facturada y cobrada por el total (R-18, decisión del 20/11).
  RETENCIONES: { status: "Completed", retention: true },
});

export const sha256Hex = (bufferOrText) => createHash("sha256").update(bufferOrText).digest("hex");

// ---------------------------------------------------------------------------------------------
// Celdas
// ---------------------------------------------------------------------------------------------

// Normaliza una celda de exceljs a { kind, value, formula, text }.
//   kind: empty | number | string | date | error
//   value: number | string | Date | null (el RESULTADO de una fórmula, no la fórmula)
//   formula: texto de la fórmula (sin «=») o null; formulaOk=false si la fórmula no trae resultado.
export function readCell(cell) {
  const raw = cell?.value;
  const address = cell?.address ?? "?";
  if (raw === null || raw === undefined) return { kind: "empty", value: null, formula: null, formulaOk: true, address, text: "" };
  if (raw instanceof Date) return { kind: "date", value: raw, formula: null, formulaOk: true, address, text: raw.toISOString().slice(0, 10) };
  if (typeof raw === "number") return { kind: "number", value: raw, formula: null, formulaOk: true, address, text: String(raw) };
  if (typeof raw === "string") {
    const text = raw.trim();
    return text === "" ? { kind: "empty", value: null, formula: null, formulaOk: true, address, text: "" } : { kind: "string", value: text, formula: null, formulaOk: true, address, text };
  }
  if (typeof raw === "object") {
    if (Array.isArray(raw.richText)) {
      const text = raw.richText.map((part) => part.text).join("").trim();
      return text === "" ? { kind: "empty", value: null, formula: null, formulaOk: true, address, text: "" } : { kind: "string", value: text, formula: null, formulaOk: true, address, text };
    }
    if (raw.error) return { kind: "error", value: null, formula: null, formulaOk: false, address, text: String(raw.error) };
    if (raw.formula !== undefined || raw.sharedFormula !== undefined) {
      const result = raw.result;
      const formula = raw.formula ?? null;
      if (result === null || result === undefined) return { kind: "empty", value: null, formula, formulaOk: false, address, text: "" };
      if (result instanceof Date) return { kind: "date", value: result, formula, formulaOk: true, address, text: result.toISOString().slice(0, 10) };
      if (typeof result === "number") return { kind: "number", value: result, formula, formulaOk: true, address, text: String(result) };
      if (typeof result === "string") {
        const text = result.trim();
        return text === "" ? { kind: "empty", value: null, formula, formulaOk: true, address, text: "" } : { kind: "string", value: text, formula, formulaOk: true, address, text };
      }
      if (typeof result === "object" && result.error) return { kind: "error", value: null, formula, formulaOk: false, address, text: String(result.error) };
      return { kind: "empty", value: null, formula, formulaOk: false, address, text: "" };
    }
    if (raw.text !== undefined) { // hipervínculo
      const text = String(raw.text).trim();
      return { kind: text ? "string" : "empty", value: text || null, formula: null, formulaOk: true, address, text };
    }
  }
  return { kind: "error", value: null, formula: null, formulaOk: false, address, text: "valor de celda no reconocido" };
}

// Número → texto decimal estable (sin ruido de coma flotante: 126788.00000000001 → "126788").
export function decimalText(n, decimals = 6) {
  if (n === null || n === undefined || Number.isNaN(n)) return "";
  const fixed = Number(n).toFixed(decimals);
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

// ---------------------------------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------------------------------

const isRealDate = (y, m, d) => {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
};
const iso = (y, m, d) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

// Texto de fecha de la BASE: la hoja mezcla «dd-mm-yy» y «m/d/yy».
// Reglas, en orden:
//   1. «aaaa-mm-dd» (año de cuatro dígitos primero) es ISO sin ambigüedad.
//   2. Se prueban las dos lecturas (día/mes y mes/día) con calendario real. Si solo una es
//      válida (algún componente > 12), esa gana: regla `unico_valido`.
//   3. Si las dos son válidas y dan fechas distintas, la fecha es AMBIGUA: no se adivina. Se
//      devuelve la lectura por convención del separador (guion = dd-mm-yy, barra = m/d/yy) como
//      PROVISIONAL y ambiguous=true; solo una decisión explícita por celda (`overrides`) la
//      resuelve.
// Devuelve { iso, rule, ambiguous, original } o null si no es una fecha.
export function parseDateText(text, { address = null, overrides = {} } = {}) {
  const original = String(text ?? "").trim();
  if (!original) return null;
  if (address && overrides[address]) {
    const forced = overrides[address];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(forced)) throw new Error(`override de fecha inválido en ${address}: ${forced}`);
    return { iso: forced, rule: "override", ambiguous: false, original };
  }
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(original);
  if (isoMatch) {
    const [y, m, d] = [Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3])];
    return isRealDate(y, m, d) ? { iso: iso(y, m, d), rule: "iso", ambiguous: false, original } : null;
  }
  const match = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2}|\d{4})$/.exec(original);
  if (!match) return null;
  const a = Number(match[1]); const b = Number(match[3]); const separator = match[2];
  const year = match[4].length === 2 ? 2000 + Number(match[4]) : Number(match[4]);
  const dayFirst = isRealDate(year, b, a) ? iso(year, b, a) : null; // a = día, b = mes
  const monthFirst = isRealDate(year, a, b) ? iso(year, a, b) : null; // a = mes, b = día
  if (dayFirst && monthFirst && dayFirst !== monthFirst) {
    return { iso: separator === "/" ? monthFirst : dayFirst, rule: "ambigua_por_separador", ambiguous: true, original };
  }
  const chosen = dayFirst ?? monthFirst;
  if (!chosen) return null;
  return { iso: chosen, rule: dayFirst && monthFirst ? "dia_mes_igual" : "unico_valido", ambiguous: false, original };
}

// Celda de fecha → { raw, iso, rule, ambiguous }. Una fecha nativa de Excel se toma en UTC; si
// trae hora distinta de medianoche se avisa porque la fecha podría correrse de día.
export function interpretDateCell(cellInfo, { overrides = {} } = {}) {
  if (cellInfo.kind === "empty") return { raw: "", iso: null, rule: "vacia", ambiguous: false, hasTime: false };
  if (cellInfo.kind === "date") {
    const d = cellInfo.value; const hasTime = d.getUTCHours() + d.getUTCMinutes() + d.getUTCSeconds() + d.getUTCMilliseconds() !== 0;
    return { raw: d.toISOString(), iso: d.toISOString().slice(0, 10), rule: "excel_nativa", ambiguous: false, hasTime };
  }
  if (cellInfo.kind === "string") {
    if (cellInfo.value === "-") return { raw: "-", iso: null, rule: "guion", ambiguous: false, hasTime: false };
    const parsed = parseDateText(cellInfo.value, { address: cellInfo.address, overrides });
    if (!parsed) return { raw: cellInfo.value, iso: null, rule: "no_interpretable", ambiguous: false, hasTime: false };
    return { raw: cellInfo.value, iso: parsed.iso, rule: parsed.rule, ambiguous: parsed.ambiguous, hasTime: false };
  }
  return { raw: cellInfo.text, iso: null, rule: "no_interpretable", ambiguous: false, hasTime: false };
}

// «FEBRERO\n2026» → «2026-02». También acepta «ENE-27» / «ENE» solo si lleva año.
export function monthHeaderToYm(text) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  const full = /^([A-ZÁÉÍÓÚ]+) (\d{4})$/.exec(clean);
  if (full && MONTHS[full[1]]) return `${full[2]}-${String(MONTHS[full[1]]).padStart(2, "0")}`;
  const short = /^([A-Z]{3})[- ](\d{2}|\d{4})$/.exec(clean);
  if (short && SPANISH_MONTH_ABBREVIATION[short[1]]) {
    const year = short[2].length === 2 ? 2000 + Number(short[2]) : Number(short[2]);
    return `${year}-${String(SPANISH_MONTH_ABBREVIATION[short[1]]).padStart(2, "0")}`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Extracción
// ---------------------------------------------------------------------------------------------

const issue = (code, message, extra = {}) => ({ code, message, fatal: extra.fatal !== false, ...extra });

// Cabecera: las 28 primeras columnas por texto y la cuadrícula de proyección mes a mes sin huecos.
export function readHeaders(sheet) {
  const issues = []; const row = sheet.getRow(1);
  for (const [col, expected] of Object.entries(EXPECTED_HEADERS)) {
    const got = readCell(row.getCell(Number(col))).text.replace(/\s+/g, " ").trim().toUpperCase();
    if (got !== expected) issues.push(issue("HEADER_MISMATCH", `columna ${col}: se esperaba «${expected}» y llegó «${got}»`, { cell: row.getCell(Number(col)).address }));
  }
  const months = [];
  let previous = null;
  for (let col = PROJECTION_FIRST_COLUMN; col <= PROJECTION_LAST_COLUMN; col++) {
    const cell = row.getCell(col); const ym = monthHeaderToYm(readCell(cell).text);
    if (!ym) { issues.push(issue("HEADER_MISMATCH", `la columna ${cell.address} no es un mes de proyección`, { cell: cell.address })); months.push(null); continue; }
    if (previous) {
      const [py, pm] = previous.split("-").map(Number); const next = pm === 12 ? `${py + 1}-01` : `${py}-${String(pm + 1).padStart(2, "0")}`;
      if (ym !== next) issues.push(issue("HEADER_MISMATCH", `la proyección salta de ${previous} a ${ym} en ${cell.address}`, { cell: cell.address }));
    }
    previous = ym; months.push(ym);
  }
  return { months, issues };
}

const noteText = (cell) => {
  const note = cell.note; if (!note) return null;
  const text = typeof note === "string" ? note : (note.texts ?? []).map((part) => part.text ?? "").join("");
  return text.trim() || null;
};

// Proyección de una fila: el mes cuya columna trae importe distinto de cero. Si hay varios, el
// importe más cercano al de la cuota decide (015: la proyección de mayo trae la cuota y la de
// julio es un importe de proyección que EMS no guarda); si no hay un único más cercano, se
// avisa y se toma el primero.
export function pickProjection(entries, cuotaAmount) {
  if (!entries.length) return { month: null, cell: null, amount: null, note: "" };
  if (entries.length === 1) return { month: entries[0].month, cell: entries[0].cell, amount: entries[0].amount, note: "" };
  const ranked = entries.map((e) => ({ ...e, distance: cuotaAmount === null ? Infinity : Math.abs(e.amount - cuotaAmount) })).sort((x, y) => x.distance - y.distance);
  const unique = ranked[0].distance < ranked[1].distance && ranked[0].distance <= 0.01;
  const chosen = unique ? ranked[0] : entries[0];
  return { month: chosen.month, cell: chosen.cell, amount: chosen.amount, note: `proyección múltiple (${entries.map((e) => `${e.cell}=${decimalText(e.amount, 3)}`).join(", ")}); ${unique ? "se toma la que coincide con la cuota" : "SE TOMA LA PRIMERA, REVISAR"}` };
}

// Extrae todas las filas de datos. Opciones:
//   expectedRowCount / expectedOtCount: conteos del manifiesto (desfase → fatal).
//   rowAnchors: { COT: primeraFila } del manifiesto; detecta que la hoja se corrió de fila.
//   expectedRowsPerOt: { COT: n } (opcional).
//   dateOverrides: { "T12": "2026-03-04" } decisión explícita para una fecha ambigua.
// Devuelve { rows, ots, issues, months }. Un fatal en `issues` impide congelar el extracto.
//   destinationOverrides: { fila: numeroDeCuotaDestino } renumeración explícita (por defecto la
//     cuota de destino es el orden de la fila dentro del COT); dos filas al mismo destino = fatal.
export function extractBase(workbook, { expectedRowCount = null, expectedOtCount = null, rowAnchors = null, expectedRowsPerOt = null, dateOverrides = {}, destinationOverrides = {} } = {}) {
  const sheet = workbook.getWorksheet(SHEET_NAME);
  if (!sheet) throw new Error(`falta la hoja «${SHEET_NAME}»`);
  const { months, issues } = readHeaders(sheet);
  if (issues.some((i) => i.fatal)) return { rows: [], ots: [], issues, months };

  const rows = []; const ordinal = new Map(); const seenDestinations = new Set(); const seenRows = new Set();
  const lastRow = sheet.rowCount;
  for (let r = FIRST_DATA_ROW; r <= lastRow; r++) {
    const cells = {}; for (const [name, col] of Object.entries(COLUMNS)) cells[name] = readCell(sheet.getCell(r, col));
    if (cells.cot.kind === "empty") {
      // Fila sin COT: solo se tolera si está completamente vacía en las columnas usadas.
      const used = Object.values(cells).some((c) => c.kind !== "empty");
      if (used) issues.push(issue("MISSING_CELL", `fila ${r} con datos pero sin COT`, { row: r, cell: `D${r}` }));
      continue;
    }
    const cot = String(cells.cot.value).trim();
    const where = (name) => cells[name].address;
    if (!COT_PATTERN.test(cot)) { issues.push(issue("COT_FORMAT", `COT inválido «${cot}» en D${r}`, { row: r, cot, cell: `D${r}` })); continue; }

    for (const name of ["moneda", "status", "cuota"]) {
      if (cells[name].kind === "empty") issues.push(issue("MISSING_CELL", `falta ${name} (${where(name)}) en ${cot}`, { row: r, cot, cell: where(name) }));
    }
    // Una fórmula de una columna que usamos debe traer un resultado verificable.
    for (const name of ["plazo", "honorario", "cuota", "fechaEmision", "importeFacturado", "tcEmision", "fechaPago", "importeRecibido"]) {
      if (cells[name].formula !== null && !cells[name].formulaOk) issues.push(issue("FORMULA_UNVERIFIABLE", `la fórmula de ${where(name)} no trae resultado numérico verificable`, { row: r, cot, cell: where(name) }));
      if (cells[name].kind === "error") issues.push(issue("FORMULA_UNVERIFIABLE", `error de Excel en ${where(name)}: ${cells[name].text}`, { row: r, cot, cell: where(name) }));
    }

    const statusKey = String(cells.status.value ?? "").trim().toUpperCase();
    const statusInfo = STATUS_MAP[statusKey];
    if (!statusInfo && cells.status.kind !== "empty") issues.push(issue("STATUS_UNKNOWN", `estado «${statusKey}» no reconocido en ${where("status")}`, { row: r, cot, cell: where("status") }));
    const currency = String(cells.moneda.value ?? "").trim().toUpperCase();
    if (currency && !["USD", "BOB"].includes(currency)) issues.push(issue("CURRENCY_UNKNOWN", `moneda «${currency}» no reconocida en ${where("moneda")}`, { row: r, cot, cell: where("moneda") }));

    const ordinalNumber = (ordinal.get(cot) ?? 0) + 1; ordinal.set(cot, ordinalNumber);
    const destinationNumber = destinationOverrides[r] ?? ordinalNumber;
    const destinationKey = `${cot}|${destinationNumber}`;
    if (seenDestinations.has(destinationKey) || seenRows.has(r)) issues.push(issue("DUPLICATE_MAPPING", `la fila ${r} mapea a ${destinationKey}, que ya tiene otra fila de origen`, { row: r, cot }));
    seenDestinations.add(destinationKey); seenRows.add(r);

    const emission = interpretDateCell(cells.fechaEmision, { overrides: dateOverrides });
    const payment = interpretDateCell(cells.fechaPago, { overrides: dateOverrides });
    const contractDate = interpretDateCell(cells.fechaContrato, { overrides: dateOverrides });
    for (const [label, d, cell] of [["emisión", emission, cells.fechaEmision], ["pago", payment, cells.fechaPago]]) {
      if (d.ambiguous) issues.push(issue("AMBIGUOUS_DATE", `fecha de ${label} ambigua en ${cell.address} («${d.raw}»): fijar la lectura por celda`, { row: r, cot, cell: cell.address, requiresReview: true }));
      if (d.rule === "no_interpretable") issues.push(issue("DATE_UNPARSEABLE", `fecha de ${label} no interpretable en ${cell.address} («${d.raw}»)`, { row: r, cot, cell: cell.address }));
      if (d.hasTime) issues.push(issue("DATE_HAS_TIME", `la fecha de ${label} en ${cell.address} trae hora: puede correrse de día`, { row: r, cot, cell: cell.address, fatal: false }));
    }

    // T/C de emisión: número, «-», vacío o 0. Solo un número positivo es un TC.
    const tc = cells.tcEmision; let tcValue = null; let tcRule = "sin_tc";
    if (tc.kind === "number") { if (tc.value > 0) { tcValue = decimalText(tc.value, 6); tcRule = "numero"; } else tcRule = "cero"; }
    else if (tc.kind === "string") { const parsed = Number(tc.value.replace(",", ".")); if (tc.value !== "-" && Number.isFinite(parsed) && parsed > 0) { tcValue = decimalText(parsed, 6); tcRule = "texto_numerico"; } else tcRule = tc.value === "-" ? "guion" : "texto_no_numerico"; }

    // Proyección.
    const entries = [];
    for (let col = PROJECTION_FIRST_COLUMN; col <= PROJECTION_LAST_COLUMN; col++) {
      const info = readCell(sheet.getCell(r, col));
      if (info.kind === "number" && info.value !== 0) entries.push({ month: months[col - PROJECTION_FIRST_COLUMN], cell: info.address, amount: info.value });
      else if (info.kind === "string" || info.kind === "date") issues.push(issue("PROJECTION_NOT_NUMERIC", `la proyección de ${info.address} no es numérica («${info.text}»)`, { row: r, cot, cell: info.address }));
      if (info.formula !== null && !info.formulaOk) issues.push(issue("FORMULA_UNVERIFIABLE", `la fórmula de ${info.address} no trae resultado`, { row: r, cot, cell: info.address }));
    }
    const cuotaAmount = cells.cuota.kind === "number" ? cells.cuota.value : null;
    const projection = pickProjection(entries, cuotaAmount);
    if (projection.note.includes("REVISAR")) issues.push(issue("MULTI_PROJECTION", `fila ${r}: ${projection.note}`, { row: r, cot, fatal: false, requiresReview: true }));

    // Notas de celda de toda la fila (son comentarios sin autor, no una columna).
    const notes = [];
    for (let col = 1; col <= PROJECTION_LAST_COLUMN; col++) { const cell = sheet.getCell(r, col); const t = noteText(cell); if (t) notes.push(`${cell.address}: ${t}`); }

    rows.push({
      version: "v1",
      sheet: SHEET_NAME,
      source_row: r,
      source_cell: `D${r}`,
      cot,
      installment_origin: ordinalNumber,
      installment_destination: destinationNumber,
      mapping_rule: destinationOverrides[r] === undefined ? "orden_en_hoja" : "destino_explicito",
      source_status_raw: String(cells.status.value ?? ""),
      status: statusInfo?.status ?? "",
      retention: statusInfo?.retention ? 1 : 0,
      contract_currency: currency,
      payment_days_raw: cells.plazo.kind === "number" ? decimalText(cells.plazo.value, 0) : cells.plazo.text,
      fee_cell: cells.honorario.kind === "empty" ? "" : `N${r}`,
      fee_formula: cells.honorario.formula ?? "",
      fee_value: cells.honorario.kind === "number" ? decimalText(cells.honorario.value, 6) : "",
      payment_form: cells.formaPago.text,
      installment_amount: cuotaAmount === null ? "" : decimalText(cuotaAmount, 6),
      installment_formula: cells.cuota.formula ?? "",
      invoice_date_raw: emission.raw,
      invoice_date: emission.iso ?? "",
      invoice_date_rule: emission.rule,
      invoice_amount: cells.importeFacturado.kind === "number" ? decimalText(cells.importeFacturado.value, 6) : "",
      invoice_tc_raw: tc.text,
      invoice_tc: tcValue ?? "",
      invoice_tc_rule: tcRule,
      payment_date_raw: payment.raw,
      payment_date: payment.iso ?? "",
      payment_date_rule: payment.rule,
      received_amount: cells.importeRecibido.kind === "number" ? decimalText(cells.importeRecibido.value, 6) : "",
      projection_month: projection.month ?? "",
      projection_cell: projection.cell ?? "",
      projection_amount: projection.amount === null ? "" : decimalText(projection.amount, 6),
      projection_note: projection.note,
      partner: cells.socio.text,
      manager: cells.gerente.text,
      contract_date: contractDate.iso ?? (cells.fechaContrato.kind === "string" ? cells.fechaContrato.value : ""),
      source_state: cells.estado.text,
      cell_notes: notes.join(" | "),
      rule: "extracto_directo",
      source: `${SHEET_NAME}!A${r}:BH${r}`,
      review: issues.some((i) => i.row === r && i.requiresReview) ? 1 : 0,
    });
  }

  const ots = [...ordinal.keys()].sort();
  if (expectedRowCount !== null && rows.length !== expectedRowCount) issues.push(issue("ROW_COUNT", `se esperaban ${expectedRowCount} filas y hay ${rows.length}`));
  if (expectedOtCount !== null && ots.length !== expectedOtCount) issues.push(issue("OT_COUNT", `se esperaban ${expectedOtCount} COT y hay ${ots.length}`));
  if (rowAnchors) {
    for (const [cot, expectedFirst] of Object.entries(rowAnchors)) {
      const first = rows.find((row) => row.cot === cot)?.source_row;
      if (first !== expectedFirst) issues.push(issue("ROW_DRIFT", `${cot} empezaba en la fila ${expectedFirst} y ahora en ${first ?? "(ausente)"}`, { cot }));
    }
    for (const cot of ots) if (!(cot in rowAnchors)) issues.push(issue("ROW_DRIFT", `${cot} no figura en el manifiesto`, { cot }));
  }
  if (expectedRowsPerOt) {
    for (const [cot, n] of Object.entries(expectedRowsPerOt)) if ((ordinal.get(cot) ?? 0) !== n) issues.push(issue("ROW_DRIFT", `${cot} tenía ${n} cuotas y ahora ${ordinal.get(cot) ?? 0}`, { cot }));
  }
  return { rows, ots, issues, months };
}

export const fatalIssues = (issues) => issues.filter((i) => i.fatal);
export function assertExtractable(result) {
  const fatals = fatalIssues(result.issues);
  if (fatals.length) throw new Error(`extracto bloqueado por ${fatals.length} hallazgo(s):\n${fatals.map((i) => `- [${i.code}] ${i.message}`).join("\n")}`);
  return result;
}

// Manifiesto de anclas: primera fila y número de filas de cada COT.
export function buildAnchors(rows) {
  const anchors = {}; const counts = {};
  for (const row of rows) { anchors[row.cot] ??= row.source_row; counts[row.cot] = (counts[row.cot] ?? 0) + 1; }
  return { rowAnchors: anchors, rowsPerOt: counts };
}

// ---------------------------------------------------------------------------------------------
// Archivos y CSV
// ---------------------------------------------------------------------------------------------

// Abre el .xlsx, verifica el SHA-256 contra el declarado y devuelve el libro. exceljs se importa
// aquí para que las partes puras no dependan de él.
export async function loadWorkbook(path, { expectedSha256 = null } = {}) {
  const buffer = readFileSync(path);
  const sha256 = sha256Hex(buffer);
  if (expectedSha256 && sha256 !== expectedSha256.toLowerCase()) throw new Error(`SHA-256 del Excel distinto del declarado: esperado ${expectedSha256}, calculado ${sha256}`);
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return { workbook, sha256 };
}

// Cronograma USD de Contabilidad (135 a 141): cot;cliente;honorario_usd_con_iva;mes;cuota_usd.
export function parseUsdSchedule(csvText) {
  const lines = String(csvText).replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = lines.shift()?.split(";").map((h) => h.trim());
  const expected = ["cot", "cliente", "honorario_usd_con_iva", "mes", "cuota_usd"];
  if (!header || expected.some((h, i) => header[i] !== h)) throw new Error(`cabecera del cronograma USD inesperada: ${header?.join(";")}`);
  const byCot = new Map();
  for (const line of lines) {
    const [cot, cliente, fee, month, amount] = line.split(";").map((v) => v.trim());
    if (!COT_PATTERN.test(cot)) throw new Error(`COT inválido en el cronograma USD: ${cot}`);
    if (!/^\d+(\.\d{1,2})?$/.test(fee) || !/^\d+(\.\d{1,2})?$/.test(amount)) throw new Error(`importe inválido en el cronograma USD (${cot} ${month})`);
    const entry = byCot.get(cot) ?? { cot, cliente, feeUsd: fee, installments: [] };
    if (entry.feeUsd !== fee) throw new Error(`honorario inconsistente en el cronograma USD para ${cot}`);
    entry.installments.push({ number: entry.installments.length + 1, month, amountUsd: amount });
    byCot.set(cot, entry);
  }
  return byCot;
}

export function csvField(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
// CSV determinista (LF, separador «;»): el mismo libro da los mismos bytes y el mismo SHA.
export function toCsv(rows, columns = Object.keys(rows[0] ?? {})) {
  return `${[columns.join(";"), ...rows.map((row) => columns.map((c) => csvField(row[c])).join(";"))].join("\n")}\n`;
}
