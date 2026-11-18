// Contratos de entrada para ETL Fase 3. Este módulo no abre conexiones ni escribe datos.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ENGAGEMENT_HEADERS, PLAN_HEADERS } from "./fase3-matrix.mjs";
import { parseCsv } from "./fase2-input.mjs";
import { assertEndDateCounts, declared as declaredCount, resolveEndDate } from "./snapshot-manifest.mjs";

export const EXPENSE_HEADERS = ["legacy_expense_budget_id", "legacy_cot", "legacy_currency_raw", "legacy_exchange_rate", "legacy_expense_type_id", "legacy_amount_usd", "disposition"];
export const PAYMENT_HEADERS = ["legacy_plan_payment_id", "legacy_cot", "legacy_installment_number", "legacy_detail", "legacy_percentage", "legacy_invoice_date", "legacy_currency_raw", "legacy_exchange_rate", "legacy_fee_with_tax", "proposed_disposition"];
export const ADMINISTRATIVE_HEADERS_V1 = ["legacy_cot", "legacy_fiscal_year", "legacy_sequence", "legacy_internal_client_id", "legacy_engagement_name", "legacy_partner_profile_id", "legacy_approver_profile_id", "legacy_created_date", "legacy_closing_date", "legacy_active_flag", "legacy_creator_profile_id", "legacy_comments", "legacy_evidence_rows", "legacy_evidence_hours", "selector_profile_count", "total_administrative_engagements"];
// Contrato vigente (18/11/2026): las 16 columnas anteriores + práctica y función EMS. Los manifiestos que NO declaran f3.administrativeByPracticeFunction conservan el CSV
// de 16 columnas y la carga 0/0 de siempre (se pueden seguir reproduciendo los snapshots anteriores); el manifiesto v2 y los siguientes exigen las 18.
export const ADMINISTRATIVE_HEADERS = [...ADMINISTRATIVE_HEADERS_V1, "ems_practice_code", "ems_function_code"];
export const administrativeHeadersFor = (manifest) => (manifest && !manifest.f3?.administrativeByPracticeFunction ? ADMINISTRATIVE_HEADERS_V1 : ADMINISTRATIVE_HEADERS);
// 18/11/2026: la práctica y la función EMS de cada administrativa vienen en el CSV (antes eran 0/0 fijos en el cargador).
// Práctica = código de public.practicas (0 Firmwide, 1 AUD, 2 COM, 3 TAX, 4 PTR, 5 MYA, 6 LEG, 7 GYS). Función: 0 Administrativa, 2 Capacitación (Training), 3 Calidad; la 1 es Cliente y no aplica aquí.
export const ADMINISTRATIVE_PRACTICE_CODES = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]);
export const ADMINISTRATIVE_FUNCTION_CODES = Object.freeze([0, 2, 3]);
export const EXECUTION_HEADERS = ["legacy_execution_id", "legacy_approval_id", "legacy_cot", "legacy_profile_id", "legacy_sqr_profile_id", "legacy_department_id", "legacy_fiscal_year", "legacy_worked_at", "legacy_registered_at", "legacy_day", "legacy_week", "legacy_hours", "legacy_category_id", "legacy_specialty_id", "legacy_sent", "legacy_pending_approval", "legacy_recovery_count", "legacy_last_recovery_at", "legacy_engagement_created_date", "approval_evidence_count", "approved_evidence_count", "disposition"];

// D41 Parte I (13/11/2026): aprobador y fecha REALES de cada hora aprobada, en un archivo lateral por legacy_approval_id (los CSV v3 no se modifican).
// legacy_approved_at es el datetime tal como está en el legacy (sin zona horaria): el cargador lo interpreta como America/La_Paz y conserva el valor original.
export const APPROVAL_HEADERS = ["legacy_approval_id", "legacy_execution_id", "legacy_approver_profile_id", "legacy_approved_at"];

export const INPUT_HEADERS = Object.freeze({
  clientEngagements: ENGAGEMENT_HEADERS,
  planHours: PLAN_HEADERS,
  expenses: EXPENSE_HEADERS,
  payments: PAYMENT_HEADERS,
  administrativeEngagements: ADMINISTRATIVE_HEADERS,
  executions: EXECUTION_HEADERS,
  executionApprovals: APPROVAL_HEADERS,
});
// Entradas opcionales: solo existen con el contrato D41 (f3.hours.contract = "D41" en el manifiesto).
export const OPTIONAL_INPUT_NAMES = Object.freeze(["executionApprovals"]);
export const D41_CONTRACT = "D41";
/** Contrato D41 del manifiesto (horas históricas aprobadas dentro de EMS): devuelve f3.hours.history o null para los manifiestos anteriores (períodos NULL). */
export function historyContract(manifest) { const hours = manifest?.f3?.hours; return hours && hours.contract === D41_CONTRACT ? (hours.history ?? null) : null; }
export const CLIENT_EXCLUSION = "2026.11.108";

export class Fase3InputError extends Error {
  constructor(message, code = "BLOQUEADO") { super(message); this.code = code; }
}

const text = (value) => String(value ?? "").trim();
const key = (...values) => values.map(text).join("|");
const number = (value, label) => {
  if (!/^-?\d+(?:\.\d+)?$/.test(text(value))) throw new Fase3InputError(`${label} no es decimal válido`);
  return Number(value);
};
const unique = (rows, makeKey, label) => {
  const seen = new Set();
  for (const row of rows) { const value = makeKey(row); if (!value || seen.has(value)) throw new Fase3InputError(`${label} duplicada o vacía: ${value || "(vacía)"}`); seen.add(value); }
};
const bool01 = (value, label) => {
  if (!["0", "1", "true", "false"].includes(text(value).toLowerCase())) throw new Fase3InputError(`${label} inválido`);
  return ["1", "true"].includes(text(value).toLowerCase());
};

export function fingerprint(rows) {
  const content = rows.map((row) => Object.keys(row).sort().map((name) => `${name}=${row[name] ?? ""}`).join("\u001f")).join("\n");
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function readInput(file, name, { manifest = null } = {}) {
  const headers = name === "administrativeEngagements" ? administrativeHeadersFor(manifest) : INPUT_HEADERS[name];
  if (!headers) throw new Fase3InputError(`entrada F3 desconocida: ${name}`, "CONFIG");
  return parseCsv(readFileSync(file, "utf8"), headers, name);
}

// Nivel de riesgo de la OT (enmienda F3-Q12, 06/11/2026): el legacy guarda OrdenTrabajoCliente.riesgo como entero y TI confirmó con su
// interfaz que 1 = Bajo, 2 = Moderado y 3 = Alto (los tres valores que admite work_orders_risk_level_check). Cualquier otro valor,
// nulo o vacío bloquea la carga: no se infiere.
export const RISK_LEVEL_BY_LEGACY_CODE = Object.freeze({ 1: "Bajo", 2: "Moderado", 3: "Alto" });
export function riskLevelFromLegacy(code, cot = "") {
  const key = text(code);
  const level = /^[123]$/.test(key) ? RISK_LEVEL_BY_LEGACY_CODE[key] : undefined;
  if (!level) throw new Fase3InputError(`riesgo legacy no reconocido (COT ${cot || "?"}): '${key}'`);
  return level;
}

// El reparto de niveles de riesgo (137 Bajo y 18 Moderado al 06/11) lo declara el manifiesto; null = sin declarar (no se aplica).
export function assertRiskLevelCounts(levels, declared) {
  if (!declared) return;
  const actual = { Bajo: 0, Moderado: 0, Alto: 0 }; for (const level of levels) { if (!(level in actual)) throw new Fase3InputError(`nivel de riesgo desconocido: ${level}`); actual[level] += 1; }
  const diffs = Object.keys(actual).filter((level) => actual[level] !== (declared[level] ?? 0)).map((level) => `${level}: ${actual[level]} de ${declared[level] ?? 0}`);
  if (diffs.length) throw new Fase3InputError(`niveles de riesgo distintos de los del manifiesto (${diffs.join("; ")})`);
}

export function validateClientEngagements(rows) {
  unique(rows, (row) => row.legacy_cot, "COT cliente");
  for (const row of rows) {
    if (text(row.legacy_cot) === CLIENT_EXCLUSION || text(row.legacy_client_id) === "65") throw new Fase3InputError(`COT/cliente excluido en alcance cliente: ${row.legacy_cot}`);
    // Gestiones 2024 a 2027 (D16: las OT de gestión anterior con horas aprobadas desde el 01/01/2026 entran; EMS admite años fiscales 2020 a 2100).
    if (!["2024", "2025", "2026", "2027"].includes(text(row.gestion)) || !["1", "2"].includes(text(row.legacy_approval_status))) throw new Fase3InputError(`encargo cliente fuera de alcance: ${row.legacy_cot}`);
    riskLevelFromLegacy(row.legacy_risk_code, row.legacy_cot);
  }
  return rows;
}

/** Conteo de administrativas por «práctica/función» (p. ej. {"0/0": 22, "1/2": 6}), ordenado por clave. Lo usan la validación contra el manifiesto y el control L1d. */
export function administrativeClassificationCounts(rows) {
  const counts = {};
  for (const row of rows) { const k = `${Number(row.ems_practice_code ?? 0)}/${Number(row.ems_function_code ?? 0)}`; counts[k] = (counts[k] ?? 0) + 1; }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}
export const formatClassificationCounts = (counts) => Object.entries(counts).map(([k, n]) => `${k}:${n}`).join(", ");

export function validateAdministrativeEngagements(rows) {
  unique(rows, (row) => row.legacy_cot, "COT administrativo");
  // Con el CSV de 16 columnas (manifiestos anteriores al 18/11/2026) no hay práctica ni función: se cargan 0/0 como siempre. La presencia de las columnas la fija parseCsv según el manifiesto.
  const classified = rows.length > 0 && "ems_practice_code" in rows[0];
  for (const row of rows) {
    // D12/D22 (10/11/2026): todas las administrativas activas de gestión 2027, sin selector de personal; el total sale del manifiesto.
    if (text(row.legacy_fiscal_year) !== "2027" || !bool01(row.legacy_active_flag, "active_flag")) throw new Fase3InputError(`administrativo fuera de alcance: ${row.legacy_cot}`);
    // El equipo administrativo es socio + gerente (el aprobador del legacy): ambos son obligatorios.
    if (!text(row.legacy_internal_client_id) || !text(row.legacy_partner_profile_id) || !text(row.legacy_approver_profile_id) || !text(row.legacy_engagement_name)) throw new Fase3InputError(`administrativo incompleto: ${row.legacy_cot}`);
    // Práctica y función EMS: enteros del catálogo; sin valor por defecto (una celda vacía es un error, no un 0).
    if (classified && (!/^\d$/.test(text(row.ems_practice_code)) || !ADMINISTRATIVE_PRACTICE_CODES.includes(Number(row.ems_practice_code)))) throw new Fase3InputError(`administrativo con práctica EMS inválida: ${row.legacy_cot}`);
    if (classified && (!/^\d$/.test(text(row.ems_function_code)) || !ADMINISTRATIVE_FUNCTION_CODES.includes(Number(row.ems_function_code)))) throw new Fase3InputError(`administrativo con función EMS inválida: ${row.legacy_cot}`);
  }
  return rows;
}

export function validatePlanHours(rows, clientCots) {
  unique(rows, (row) => row.legacy_plan_hours_id, "PK planificación");
  for (const row of rows) {
    if (!clientCots.has(row.legacy_cot)) throw new Fase3InputError(`planificación sin COT cliente: ${row.legacy_plan_hours_id}`);
    if (number(row.legacy_budget_hours, `horas ${row.legacy_plan_hours_id}`) < 0) throw new Fase3InputError(`horas negativas: ${row.legacy_plan_hours_id}`);
  }
  return rows;
}

export function validateExpenses(rows, clientCots) {
  unique(rows, (row) => row.legacy_expense_budget_id, "PK gasto");
  for (const row of rows) {
    const amount = number(row.legacy_amount_usd, `importe gasto ${row.legacy_expense_budget_id}`);
    if (!clientCots.has(row.legacy_cot) || amount < 0 || !["0", "1"].includes(text(row.legacy_currency_raw))) throw new Fase3InputError(`gasto inválido: ${row.legacy_expense_budget_id}`);
    const expected = amount === 0 ? "omitida_cero" : "migrable";
    if (text(row.disposition) !== expected) throw new Fase3InputError(`disposición de gasto contradice fuente: ${row.legacy_expense_budget_id}`);
    if (amount > 0 && text(row.legacy_currency_raw) === "0" && number(row.legacy_exchange_rate, "TC gasto") <= 0) throw new Fase3InputError(`TC BOB ausente: ${row.legacy_expense_budget_id}`);
  }
  return rows;
}

// Disposiciones de una fila del plan de pagos (columna proposed_disposition del CSV):
//   nota_plan_confirmada | plan_note   → nota del plan («no facturar»); no es una cuota.
//   cuota_facturable | installment      → cuota que nace Pendiente.
//   cuota_facturada | invoiced          → cuota cuyo detalle legacy dice que ya fue facturada (D19/D20): se carga Facturada (no Cobrada).
// El conjunto de notas y de cuotas facturadas lo declara el manifiesto del snapshot (lista explícita COT|cuota, nunca por texto: R-09).
const NOTE_DISPOSITIONS = ["nota_plan_confirmada", "plan_note"]; const INSTALLMENT_DISPOSITIONS = ["cuota_facturable", "installment"]; const INVOICED_DISPOSITIONS = ["cuota_facturada", "invoiced"];
export const paymentKey = (row) => key(row.legacy_cot, row.legacy_installment_number);
export function isPlanNote(row) { return NOTE_DISPOSITIONS.includes(text(row.proposed_disposition)); }
export function isInvoicedInstallment(row) { return INVOICED_DISPOSITIONS.includes(text(row.proposed_disposition)); }
const paymentDispositionKnown = (row) => [...NOTE_DISPOSITIONS, ...INSTALLMENT_DISPOSITIONS, ...INVOICED_DISPOSITIONS].includes(text(row.proposed_disposition));
const sameSet = (actual, expected) => actual.size === expected.size && [...actual].every((item) => expected.has(item));
const diffText = (actual, expected) => `faltan [${[...expected].filter((item) => !actual.has(item)).join(", ")}] y sobran [${[...actual].filter((item) => !expected.has(item)).join(", ")}]`;
export function validatePayments(rows, clientCots, { manifest = null } = {}) {
  unique(rows, (row) => row.legacy_plan_payment_id, "PK pago"); unique(rows, paymentKey, "COT/cuota");
  for (const row of rows) {
    if (!clientCots.has(row.legacy_cot) || number(row.legacy_percentage, "porcentaje") < 0 || !text(row.legacy_invoice_date)) throw new Fase3InputError(`pago inválido: ${row.legacy_plan_payment_id}`);
    if (!paymentDispositionKnown(row)) throw new Fase3InputError(`disposición de pago contradice fuente: ${row.legacy_plan_payment_id}`);
  }
  if (manifest) {
    const notes = new Set(rows.filter(isPlanNote).map(paymentKey)); const expectedNotes = new Set(manifest.planNotes);
    if (!sameSet(notes, expectedNotes)) throw new Fase3InputError(`las notas del plan no coinciden con el manifiesto ${manifest.snapshot}: ${diffText(notes, expectedNotes)}`);
    const invoiced = new Set(rows.filter(isInvoicedInstallment).map(paymentKey)); const expectedInvoiced = new Set(manifest.invoicedInstallments);
    if (!sameSet(invoiced, expectedInvoiced)) throw new Fase3InputError(`las cuotas facturadas no coinciden con el manifiesto ${manifest.snapshot}: ${diffText(invoiced, expectedInvoiced)}`);
  }
  return rows;
}

export function approvedExecution(row) { return text(row.approval_evidence_count) === "1" && text(row.approved_evidence_count) === "1" && text(row.legacy_pending_approval) === "0"; }
export function isMigrableExecution(row) { return approvedExecution(row) && ["migrable_aprobada", "migrable"].includes(text(row.disposition)); }
// A-06 / D39 (12/11/2026): las horas que migran se anclan en el manifiesto (f3.hours). Sin esto, la conciliación L7a compara lo cargado contra el propio CSV y un CSV mal
// extraído (por ejemplo, sin las 22 OT de gestión anterior) pasaría en verde. `hours` ausente (manifiesto del 23/10) = no aplica; un valor null se trata como los demás controles
// (en local no se aplica; en Test y producción bloquea). Compara solo las horas aprobadas (las que carga el ETL).
const hoursUnits = (value) => { const [whole, fraction = ""] = String(value ?? "").trim().split("."); return BigInt(whole || "0") * 10000n + BigInt(fraction.padEnd(4, "0").slice(0, 4) || "0"); };
export function assertExecutionTotals(executions, hours, environment = "local") {
  if (!hours) return;
  const migrable = executions.filter(isMigrableExecution);
  const actual = { rows: migrable.length, total: migrable.reduce((sum, row) => sum + hoursUnits(row.legacy_hours), 0n), persons: new Set(migrable.map((row) => text(row.legacy_profile_id))).size, engagements: new Set(migrable.map((row) => text(row.legacy_cot))).size };
  const lastWorkedDay = migrable.reduce((max, row) => (text(row.legacy_worked_at) > max ? text(row.legacy_worked_at) : max), "");
  const diffs = [];
  for (const key of ["rows", "persons", "engagements"]) { const want = declaredCount(environment, hours[key], `f3.hours.${key}`); if (want !== null && want !== actual[key]) diffs.push(`${key}: ${actual[key]} de ${want}`); }
  const wantTotal = declaredCount(environment, hours.total, "f3.hours.total"); if (wantTotal !== null && hoursUnits(wantTotal) !== actual.total) diffs.push(`total: ${Number(actual.total) / 10000} h de ${wantTotal} h`);
  const cut = declaredCount(environment, hours.lastWorkedDay, "f3.hours.lastWorkedDay"); if (cut !== null && lastWorkedDay > cut) diffs.push(`día trabajado ${lastWorkedDay} posterior al corte ${cut}`);
  if (diffs.length) throw new Fase3InputError(`horas fuera del manifiesto (${diffs.join("; ")})`);
}

// Anclaje de las ENTRADAS (12/11/2026, revisión independiente): lo que EMS debe tener tras cargar las horas (f3.hours.entries) y lo que cae en feriados del calendario de EMS
// vigente (f3.hours.holiday: filas fuente, entradas y horas). A diferencia de assertExecutionTotals, necesita el mapa F2 (oficina de cada persona), así que se aplica al cargar y al
// conciliar, no en `validate`. `entries`/`holiday` ausentes (manifiestos anteriores) = no aplica; null = sin declarar (local lo omite; Test y producción bloquean).
// actual = { entries, holiday: { rows, entries, hours } } con `hours` como texto decimal.
export function assertHourEntryAnchors(actual, hours, environment = "local") {
  if (!hours) return;
  const diffs = []; const check = (label, want, got) => { if (want !== null && want !== got) diffs.push(`${label}: ${got} de ${want}`); };
  if (hours.entries !== undefined) check("entries", declaredCount(environment, hours.entries, "f3.hours.entries"), actual.entries);
  if (hours.holiday !== undefined) {
    check("holiday.rows", declaredCount(environment, hours.holiday.rows, "f3.hours.holiday.rows"), actual.holiday.rows);
    check("holiday.entries", declaredCount(environment, hours.holiday.entries, "f3.hours.holiday.entries"), actual.holiday.entries);
    const wantHours = declaredCount(environment, hours.holiday.hours, "f3.hours.holiday.hours");
    if (wantHours !== null && hoursUnits(wantHours) !== hoursUnits(actual.holiday.hours)) diffs.push(`holiday.hours: ${actual.holiday.hours} h de ${wantHours} h`);
  }
  if (diffs.length) throw new Fase3InputError(`entradas de horas fuera del manifiesto (${diffs.join("; ")})`);
}

// D41 Parte I: anclaje de la historia aprobada en el manifiesto (f3.hours.history): períodos, líneas `approved`, entradas vinculadas y filas del archivo lateral de aprobaciones.
// Se calculan desde los CSV y los mapas de F2 (nunca desde el destino). null = sin declarar: en local se omite; en Test y producción bloquea.
export function assertHistoryAnchors(actual, history, environment = "local") {
  if (!history) return;
  const diffs = []; const check = (label, want, got) => { if (want !== null && got !== undefined && want !== got) diffs.push(`${label}: ${got} de ${want}`); };
  check("periods", declaredCount(environment, history.periods, "f3.hours.history.periods"), actual.periods);
  check("lines", declaredCount(environment, history.lines, "f3.hours.history.lines"), actual.lines);
  check("entriesLinked", declaredCount(environment, history.entriesLinked, "f3.hours.history.entriesLinked"), actual.entriesLinked);
  check("approvals.rows", declaredCount(environment, history.approvals?.rows, "f3.hours.history.approvals.rows"), actual.approvals);
  if (diffs.length) throw new Fase3InputError(`historia aprobada fuera del manifiesto (${diffs.join("; ")})`);
}

// D41 Parte I: el archivo lateral de aprobaciones cubre UNA sola vez cada hora aprobada que migra (legacy_approval_id único, idEjecucionHoras coincidente) y sus datos son
// evidencia: la fecha debe tener el formato del legacy (YYYY-MM-DD HH:MM:SS). Un aprobador o una fecha vacíos NO se rellenan: quedan NULL en EMS (no se atribuye a nadie).
const LEGACY_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
export function validateExecutionApprovals(approvals, executions) {
  const byApproval = new Map(); const dup = [];
  for (const row of approvals) { const id = text(row.legacy_approval_id); if (!/^\d+$/.test(id)) throw new Fase3InputError(`aprobaciones: legacy_approval_id inválido (${id})`); if (byApproval.has(id)) dup.push(id); byApproval.set(id, row); }
  if (dup.length) throw new Fase3InputError(`aprobaciones: ${dup.length} legacy_approval_id repetidos (primero ${dup[0]})`);
  const migrable = executions.filter(isMigrableExecution); const problems = []; const used = new Set();
  for (const execution of migrable) {
    const id = text(execution.legacy_approval_id); const row = byApproval.get(id);
    if (!row) { problems.push(`sin aprobación ${id}`); continue; }
    if (used.has(id)) problems.push(`aprobación usada dos veces ${id}`); used.add(id);
    if (text(row.legacy_execution_id) !== text(execution.legacy_execution_id)) problems.push(`idEjecucionHoras distinto en ${id}`);
    const at = text(row.legacy_approved_at); if (at && (!LEGACY_DATETIME.test(at) || Number.isNaN(Date.parse(`${at.replace(" ", "T")}Z`)))) problems.push(`fecha inválida en ${id}`);
  }
  const extra = approvals.length - migrable.length;
  if (extra !== 0) problems.push(`el archivo trae ${approvals.length} aprobaciones para ${migrable.length} horas aprobadas`);
  if (problems.length) throw new Fase3InputError(`aprobaciones fuera de la cobertura de las horas (${problems.length}): ${problems.slice(0, 3).join("; ")}`);
  return approvals;
}

export function validateExecutions(rows, clientCots) {
  unique(rows, (row) => row.legacy_execution_id, "PK ejecución");
  for (const row of rows) {
    if (!clientCots.has(row.legacy_cot) || number(row.legacy_hours, `horas ejecución ${row.legacy_execution_id}`) <= 0) throw new Fase3InputError(`ejecución inválida: ${row.legacy_execution_id}`);
    // legacy_worked_at es el día trabajado (Semanas); la fecha de registro viaja aparte en legacy_registered_at.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text(row.legacy_worked_at))) throw new Fase3InputError(`día trabajado inválido (se espera AAAA-MM-DD, no la fecha de registro): ${row.legacy_execution_id}`);
    const matches = approvedExecution(row) ? isMigrableExecution(row) : text(row.disposition) === "excluida_no_aprobada";
    if (!matches) throw new Fase3InputError(`disposición de ejecución contradice evidencia: ${row.legacy_execution_id}`);
  }
  return rows;
}

// Ninguna hora puede ser anterior al inicio de su encargo: el inicio es la menor fecha entre la creación y la primera hora trabajada.
export function validateExecutionStarts(executions, clientEngagements) {
  const start = new Map(clientEngagements.map((row) => [row.legacy_cot, text(row.ems_start_date).slice(0, 10)]));
  for (const row of executions.filter(isMigrableExecution)) {
    const first = start.get(row.legacy_cot);
    if (first && text(row.legacy_worked_at) < first) throw new Fase3InputError(`hora anterior al inicio del encargo ${row.legacy_cot}: ${text(row.legacy_worked_at)} < ${first} (ejecución ${row.legacy_execution_id})`);
  }
  return executions;
}

export function validateInputs(inputs, { enforceExpected = false, manifest = null, environment = "local" } = {}) {
  const clientEngagements = validateClientEngagements(inputs.clientEngagements);
  if (manifest?.f3?.financialContract === "legacy-agreed-total-v1") for (const row of clientEngagements) {
    const value = text(row[text(row.legacy_currency_raw) === "1" ? "legacy_fee_usd" : "legacy_fee_bob"]);
    const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(value);
    if (!match) throw new Fase3InputError(`total original legacy ausente o incompatible con centavos: ${row.legacy_cot}`);
    const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
    if (cents * 84n % 100n !== 0n) throw new Fase3InputError(`ajuste exacto no representable en centavos: ${row.legacy_cot}`);
  }
  const clientCots = new Set(clientEngagements.map((row) => row.legacy_cot));
  validateAdministrativeEngagements(inputs.administrativeEngagements);
  validatePlanHours(inputs.planHours, clientCots); validateExpenses(inputs.expenses, clientCots); validatePayments(inputs.payments, clientCots, { manifest }); validateExecutions(inputs.executions, clientCots); validateExecutionStarts(inputs.executions, clientEngagements);
  // D41: con el contrato D41 el archivo lateral de aprobaciones es obligatorio y se valida; sin el contrato no debe existir (los manifiestos anteriores cargan períodos NULL).
  if (manifest && historyContract(manifest)) { if (!inputs.executionApprovals) throw new Fase3InputError("el contrato D41 exige la entrada executionApprovals (aprobador y fecha reales)", "CONFIG"); validateExecutionApprovals(inputs.executionApprovals, inputs.executions); }
  else if (inputs.executionApprovals) throw new Fase3InputError("executionApprovals solo se admite con el contrato D41 del manifiesto", "CONFIG");
  if (enforceExpected) {
    if (!manifest) throw new Fase3InputError("enforceExpected exige el manifiesto del snapshot", "CONFIG");
    // null = sin declarar: en local no se aplica; en Test y producción bloquea (declared lanza).
    const wantClient = declaredCount(environment, manifest.f3.clientEngagements, "f3.clientEngagements"); const wantAdmin = declaredCount(environment, manifest.f3.administrativeEngagements, "f3.administrativeEngagements");
    assertExecutionTotals(inputs.executions, manifest.f3.hours, environment);
    if ((wantClient !== null && clientEngagements.length !== wantClient) || (wantAdmin !== null && inputs.administrativeEngagements.length !== wantAdmin)) throw new Fase3InputError(`el alcance F3 exige ${wantClient} COT cliente y ${wantAdmin} administrativos (manifiesto ${manifest.snapshot})`);
    // 18/11/2026: la cantidad de administrativas por práctica y función también se declara en el manifiesto (opcional: los manifiestos anteriores no la traen).
    if (manifest.f3.administrativeByPracticeFunction) {
      const want = manifest.f3.administrativeByPracticeFunction; const got = administrativeClassificationCounts(inputs.administrativeEngagements);
      const diffs = [...new Set([...Object.keys(want), ...Object.keys(got)])].sort().filter((k) => (want[k] ?? 0) !== (got[k] ?? 0)).map((k) => `${k}: ${got[k] ?? 0} de ${want[k] ?? 0}`);
      if (diffs.length) throw new Fase3InputError(`administrativas por práctica/función fuera del manifiesto (${diffs.join("; ")})`);
    }
    // R403-04: el fin de vigencia (ems_end_date o fin por gestión) y su reparto se comprueban ANTES del reset, no al armar los encargos tras F2.
    if (manifest.f3.endDates) { try { assertEndDateCounts(clientEngagements.map((row) => resolveEndDate(row, manifest.f3.endDates)), manifest.f3.endDates, environment); } catch (error) { throw new Fase3InputError(error.message); } }
  }
  return Object.freeze({ ...inputs, fingerprints: Object.fromEntries(Object.entries(inputs).map(([name, rows]) => [name, fingerprint(rows)])), clientCots });
}
