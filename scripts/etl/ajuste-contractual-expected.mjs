// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §3 y §4): DATOS ESPERADOS por fase (el «esperado.csv» que Marcelo aprueba).
//
// Función PURA: recibe las reglas (BASE congelada), la preimagen de las 71 OT y los objetivos de presupuesto, y devuelve para cada fase
// (65 honorarios, 70 plan, 75 cobranza, 80 reprogramación) las filas «antes → después» por OT, entidad y campo. De ese mismo CSV sale el SQL.
// Modelo secuencial: el «antes» de una fase es el estado posterior a las fases anteriores (la 75 parte de lo que dejó la 70).
//
// Formato largo, una fila por campo:
//   fase;lote;cot;nivel;entidad;clave;campo;antes;despues;accion;fuente
//   entidad: ot | engagement | work_order | budget_line | expense_budget | plan | installment | note | reschedule
//   clave:   '' | categoria:<práctica>|<nombre> | gasto:<tipo> | cuota:<N> | cuota:<N>|<clase de nota>
//   accion:  igual | update | insert | delete | info | hallazgo | sin_cambio
// Un valor vacío es NULL. Los importes llevan dos decimales; los porcentajes, los que tenga la regla (hasta seis).
import { grossCents, scaled } from "../../src/lib/paymentMath.mjs";
import { BOB_TO_USD, MANAGER_CHANGES, REPROGRAMMING_CANDIDATES, ROUNDING_EXCEPTION_COTS, TAX_RATE, classifyCriticality, fitAdjustment, formatCents, formatBs, paymentFromInvoice } from "./ajuste-contractual-rules.mjs";
import { MATRIX_PRACTICE, nameKey } from "./ajuste-contractual-budget.mjs";
import { csvField } from "./ajuste-contractual-extract.mjs";

export const PHASES = Object.freeze(["65", "70", "75", "80"]);
export const EXPECTED_COLUMNS = Object.freeze(["fase", "lote", "cot", "nivel", "entidad", "clave", "campo", "antes", "despues", "accion", "fuente"]);
// Lotes por nivel de criticidad (E-19), en orden creciente: A = niveles 0 y 1 · B2 = nivel 2 · B3 = nivel 3 · B4 = nivel 4. Un lote sin OT queda sin filas y no se aplica.
export const BATCHES = Object.freeze(["A", "B2", "B3", "B4"]);
export const lotOf = (level) => {
  if (!Number.isInteger(level) || level < 0 || level > 4) throw new Error(`nivel de criticidad fuera de 0 a 4: ${level}`);
  return level <= 1 ? "A" : `B${level}`;
};

const D6 = (value) => scaled(String(value), 6);
const blank = (value) => value === null || value === undefined || value === "";
export const sameNumber = (a, b) => (blank(a) || blank(b) ? blank(a) && blank(b) : D6(a) === D6(b));
const plain = (value) => (blank(value) ? "" : String(value));
const money = (value) => (blank(value) ? "" : formatCents(D6(value) / 10000n));
const cents = (value) => D6(value) / 10000n; // los importes del esquema son numeric(15,2): solo se usa en importes
export const dateOnly = (value) => (blank(value) ? "" : String(value).slice(0, 10));
// Redondeo del esquema: round(sum(horas × tarifa), 2), mitad hacia arriba.
function standardCents(lines, rateOf) {
  let sum = 0n;
  for (const line of lines) sum += D6(line.hours) * D6(rateOf(line)); // escala 12
  return (sum + 5_000_000_000n) / 10_000_000_000n;
}
const sumExpenseCents = (expenses, amountOf) => expenses.reduce((acc, e) => acc + cents(amountOf(e)), 0n);
const centsToText = (value) => formatCents(value);
const tokens = (text) => String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z]+/).filter(Boolean);

// Objetivo de moneda de las OT cuya moneda cambia (para pedir el presupuesto reexpresado).
export function currencyChangesOf({ rules, snapshotByCot, bobRate }) {
  const changes = new Map();
  for (const rule of rules) {
    const before = snapshotByCot.get(rule.cot)?.workOrder?.currency;
    if (!before || before === rule.targetCurrency) continue;
    if (!["BOB", "USD"].includes(before) || !["BOB", "USD"].includes(rule.targetCurrency)) throw new Error(`${rule.cot}: cambio de moneda no soportado ${before} → ${rule.targetCurrency}`);
    const change = { target: rule.targetCurrency, from: before };
    if (rule.targetCurrency === "BOB") { const r = bobRate(rule.cot); if (!r) throw new Error(`${rule.cot}: sin TC documentado para reexpresar a BOB`); change.rate = r.rate; change.rateSource = r.source; }
    changes.set(rule.cot, change);
  }
  return changes;
}

// ---------------------------------------------------------------------------------------------
export function buildExpected({ rules, extractionRows, snapshot, budgetTargets, referenceDate }) {
  const snapshotByCot = new Map(snapshot.ots.map((ot) => [ot.cot, ot]));
  const rowsByCot = new Map();
  for (const row of extractionRows) { const list = rowsByCot.get(row.cot) ?? []; list.push(row); rowsByCot.set(row.cot, list); }
  const out = []; const findings = []; const ots = [];

  for (const rule of [...rules].sort((a, b) => a.cot.localeCompare(b.cot))) {
    const cot = rule.cot; const ot = snapshotByCot.get(cot);
    if (!ot) throw new Error(`${cot}: no está en la preimagen`);
    const rows = []; const finding = (text) => { findings.push(`${cot}: ${text}`); };
    const add = (phase, entity, key, field, before, after, action, source = "") => rows.push({ phase, cot, entity, key, field, before: plain(before), after: plain(after), action, source });
    const diff = (before, after, numeric = false) => (numeric ? !sameNumber(before, after) : plain(before) !== plain(after));
    const decide = (before, after, numeric = false) => (diff(before, after, numeric) ? "update" : "igual");
    for (const issue of rule.issues) finding(`regla: ${issue}`);

    const wo = ot.workOrder; const currencyFrom = wo.currency; const currencyTo = rule.targetCurrency; const currencyChanged = currencyFrom !== currencyTo;
    const fee = rule.fee; const target = budgetTargets.get(cot);
    if (ot.engagement.status !== "active") finding(`encargo en estado «${ot.engagement.status}»: no se escribe sin revisión`);
    if (wo.approval !== "Approved") finding(`OT en estado «${wo.approval}»: el ajuste espera OT aprobadas`);

    // ---- 65 · honorarios ----
    const managerChange = MANAGER_CHANGES[cot];
    if (managerChange) {
      add("65", "engagement", "", "gerente", ot.engagement.managerShortName, managerChange.shortName, ot.engagement.managerShortName === managerChange.shortName ? "igual" : "update", managerChange.source);
    } else {
      const base = tokens(extractionRows.find((r) => r.cot === cot)?.manager); const ems = new Set(tokens(ot.engagement.managerName));
      if (base.length && !base.every((t) => ems.has(t))) finding(`gerente de la BASE «${extractionRows.find((r) => r.cot === cot).manager}» distinto del de EMS «${ot.engagement.managerName}»: no hay decisión de cambio`);
    }
    add("65", "work_order", "", "moneda", currencyFrom, currencyTo, decide(currencyFrom, currencyTo), currencyChanged ? "R-13/E-11" : "");
    let stdAfter; let expAfter;
    if (currencyChanged) {
      if (!target) { finding("falta el presupuesto reexpresado a la moneda destino"); }
      const wanted = new Set(target?.rates.keys() ?? []);
      for (const line of ot.budgetLines) {
        const key = `${line.practice}|${nameKey(line.category)}`; const after = target?.rates.get(key);
        if (after === undefined) finding(`categoría «${line.category}» sin tarifa en la moneda destino`);
        else add("65", "budget_line", `categoria:${line.practice}|${line.category}`, "tarifa", line.rate, after, decide(line.rate, after, true), "tarifa legacy reexpresada (CSV v3, D32)");
        wanted.delete(key);
      }
      for (const key of wanted) finding(`tarifa objetivo sin línea de presupuesto en EMS: ${key}`);
      const wantedExpenses = new Map(target?.expenses ?? []);
      const seenTypes = new Set();
      for (const expense of ot.expenses) {
        const key = nameKey(expense.type);
        if (seenTypes.has(key)) { finding(`tipo de gasto «${expense.type}» repetido en EMS: no se puede reexpresar fila a fila`); continue; }
        seenTypes.add(key);
        const after = wantedExpenses.get(key);
        if (after === undefined) finding(`gasto «${expense.type}» sin importe en la moneda destino`);
        else add("65", "expense_budget", `gasto:${expense.type}`, "importe", expense.amount, after, decide(expense.amount, after, true), "gasto legacy reexpresado (CSV v3, D29)");
        wantedExpenses.delete(key);
      }
      for (const key of wantedExpenses.keys()) finding(`gasto objetivo sin fila en EMS: ${key}`);
      const rateAfter = (line) => target?.rates.get(`${line.practice}|${nameKey(line.category)}`) ?? line.rate;
      stdAfter = standardCents(ot.budgetLines, rateAfter);
      expAfter = ot.expenses.reduce((acc, e) => acc + cents(target?.expenses.get(nameKey(e.type)) ?? e.amount), 0n);
    } else {
      stdAfter = standardCents(ot.budgetLines, (l) => l.rate); expAfter = sumExpenseCents(ot.expenses, (e) => e.amount);
    }
    const stdBefore = standardCents(ot.budgetLines, (l) => l.rate); const expBefore = sumExpenseCents(ot.expenses, (e) => e.amount);
    const honorarioBefore = grossCents(`${centsToText(stdBefore + cents(wo.adjustment) + expBefore)}00`, TAX_RATE);
    const fit = fitAdjustment({ standardCents: stdAfter, expensesCents: expAfter, targetCents: fee.feeCents });
    const adjustmentAfter = centsToText(fit.adjustmentCents);
    add("65", "work_order", "", "ajuste", wo.adjustment, adjustmentAfter, decide(wo.adjustment, adjustmentAfter, true), `honorario ${fit.method}`);
    add("65", "work_order", "", "honorario_con_iva_derivado", formatCents(honorarioBefore), formatCents(fit.achievedCents), "info", "ceil((estándar + ajuste + gastos) ÷ 0,84)");
    add("65", "work_order", "", "honorario_con_iva_BASE", "", formatCents(fee.feeCents), "info", fee.source);
    add("65", "work_order", "", "diferencia_centavos", "", String(fit.diffCents), fit.diffCents === 0n ? "info" : "hallazgo", ROUNDING_EXCEPTION_COTS.includes(cot) ? "excepción de redondeo de CA-2 (E-10)" : "");
    if (fit.diffCents !== 0n && !ROUNDING_EXCEPTION_COTS.includes(cot)) finding(`diferencia de honorario de ${fit.diffCents} centavos fuera de las excepciones de CA-2`);

    // ---- 70 · plan y cuotas ----
    const planAfterMode = currencyTo === "USD" ? "variable" : ot.plan.mode;
    const planAfterRate = currencyTo === "USD" ? (fee.planRate ? String(fee.planRate) : "") : ot.plan.rate;
    if (currencyTo === "USD" && !planAfterRate) finding("OT en USD sin TC de referencia para el plan");
    add("70", "plan", "", "dias_de_pago", ot.plan.days, String(rule.days.days), decide(ot.plan.days, String(rule.days.days), true), rule.days.rule);
    add("70", "plan", "", "modo_tc", ot.plan.mode, planAfterMode, decide(ot.plan.mode, planAfterMode), currencyTo === "USD" ? "todo USD va a TC variable" : "");
    add("70", "plan", "", "tc_referencia", ot.plan.rate, planAfterRate, decide(ot.plan.rate, planAfterRate, true), currencyTo === "USD" ? fee.source : "");
    const beforeFees = ot.installments.filter((i) => i.type === "fee"); const beforeByNumber = new Map(beforeFees.map((i) => [i.number, i]));
    if (ot.installments.some((i) => i.type !== "fee")) finding("tiene cuotas de reembolso de gastos: se excluyen del reparto y deben revisarse");
    const targetNumbers = new Set(rule.rows.map((r) => r.number));
    let structureChanged = beforeFees.length !== rule.rows.length; let datesChanged = false; let ratePlanChanged = currencyTo === "USD" && !sameNumber(ot.plan.rate, planAfterRate);
    for (const target of rule.rows) {
      const before = beforeByNumber.get(target.number); const key = `cuota:${target.number}`; const exists = Boolean(before);
      const billed = target.status !== "Pending";
      let agreedInvoice; let agreedPayment; let agreedSource;
      if (!billed && !target.dates.legacyInvoiceDate) { agreedInvoice = target.dates.agreedInvoiceDate; agreedPayment = target.dates.agreedPaymentDate; agreedSource = target.dates.rule; }
      else if (!billed && exists) {
        // E-26 (v4): sin mes de proyección, la facturación acordada es la que el ETL cargó del Legacy (no se toca) y el pago acordado = facturación + plazo de la OT
        // (el de la BASE, que la fase 70 deja en el plan), en días calendario. El pago que cargó el ETL se calculó con 30 días hábiles y no era dato del Legacy.
        agreedInvoice = dateOnly(before.agreedInvoice);
        agreedPayment = paymentFromInvoice(agreedInvoice, target.dates.paymentFromInvoiceDays) ?? "";
        agreedSource = `E-26: facturación del Legacy; pago acordado recalculado = facturación + ${target.dates.paymentFromInvoiceDays} días calendario (el pago del ETL era de 30 días hábiles)`;
        if (!agreedInvoice) finding(`cuota ${target.number}: sin mes de proyección y sin fecha de facturación del Legacy en la preimagen: E-26 no puede calcular el pago acordado`);
      }
      else if (exists) { agreedInvoice = dateOnly(before.agreedInvoice); agreedPayment = dateOnly(before.agreedPayment); agreedSource = "E-03: conserva la fecha acordada del Legacy"; }
      else { agreedInvoice = ""; agreedPayment = ""; agreedSource = "E-03: cuota nueva sin fecha acordada en el Legacy ni en la BASE"; }
      const rateAfter = currencyTo === "USD" ? "" : planAfterRate;
      const amountAfter = centsToText(target.amountCents);
      const fields = [
        ["porcentaje", before?.percentage, target.percentage, true, "100 × monto ÷ honorario"],
        ["importe", before?.amount, amountAfter, true, "última cuota absorbe el residuo"],
        ["moneda", before?.currency, currencyTo, false, ""],
        ["fecha_acordada_facturacion", dateOnly(before?.agreedInvoice), agreedInvoice, false, agreedSource],
        ["fecha_acordada_pago", dateOnly(before?.agreedPayment), agreedPayment, false, agreedSource],
        ["tc_facturacion", before?.invoiceRate, rateAfter, true, currencyTo === "USD" ? "variable: se captura al facturar" : "fijo: el del plan"],
        ["tc_pago", before?.paymentRate, rateAfter, true, currencyTo === "USD" ? "variable: se captura al cobrar" : "fijo: el del plan"],
      ];
      for (const [field, b, a, numeric, source] of fields) {
        const action = !exists ? "insert" : decide(b, a, numeric);
        add("70", "installment", key, field, b, a, action, source);
        if (exists && (field === "fecha_acordada_facturacion" || field === "fecha_acordada_pago") && action === "update") datesChanged = true;
        if (exists && field === "porcentaje" && action === "update") structureChanged = true;
      }
      if (!exists) structureChanged = true;
    }
    for (const before of beforeFees) {
      if (targetNumbers.has(before.number)) continue;
      if (before.status !== "Pending" || before.events > 0) finding(`cuota ${before.number} sobrante no está pendiente o tiene historial: no se puede dar de baja`);
      add("70", "installment", `cuota:${before.number}`, "baja", "presente", "", "delete", "cuota sobrante (solo pendiente sin vínculos)");
    }
    rule.rows.forEach((target) => { if (target.reschedule) datesChanged = true; });

    // ---- 75 · cobranza ----
    const rateOfPlan = planAfterRate;
    for (const target of rule.rows) {
      if (target.status === "Pending") continue;
      const before = beforeByNumber.get(target.number); const key = `cuota:${target.number}`;
      const usd = currencyTo === "USD";
      const invoiceRate = usd ? target.rate?.rate : rateOfPlan; const paymentRate = target.status === "Completed" ? invoiceRate : (usd ? "" : rateOfPlan);
      if (usd && !invoiceRate) finding(`cuota ${target.number}: sin TC de facturación`);
      add("75", "installment", key, "estado", before ? before.status : "Pending", target.status, "update", `transiciones: ${target.transitions.join(" → ")}`);
      add("75", "installment", key, "fecha_facturacion", "", target.collection?.collectionInvoiceDate, "update", "fecha real de emisión (BASE)");
      add("75", "installment", key, "fecha_vencimiento_pago", "", target.collection?.collectionPaymentDate, "update", "emisión + plazo en días calendario");
      add("75", "installment", key, "fecha_pago_real", "", target.collection?.paymentDateActual, target.status === "Completed" ? "update" : "igual", "fecha real de cobro (BASE)");
      add("75", "installment", key, "tc_facturacion", usd ? "" : plain(rateOfPlan), invoiceRate, usd ? "update" : "igual", target.rate ? `${target.rate.rule}: ${target.rate.source}` : "OT en BOB: el del plan");
      add("75", "installment", key, "tc_pago", usd ? "" : plain(rateOfPlan), paymentRate, usd && target.status === "Completed" ? "update" : "igual", "TC de cobro = TC de facturación (R-07)");
      if (target.inherited) add("75", "installment", key, "fechas_heredadas", "", "1", "info", "R-21: toma las fechas de la primera fila de la OT");
      if (target.rateCheck) add("75", "installment", key, "control_CA6_centavos", "", String(target.rateCheck.diffCents), target.rateCheck.diffCents === 0n ? "info" : "info", target.rateCheck.toleranceCents ? `tolerancia aprobada ±${target.rateCheck.toleranceCents} centavos` : "");
    }
    for (const note of rule.notes) add("75", "note", `cuota:${note.number}|${note.kind}`, "texto", "", note.text, "insert", note.source);

    // ---- 80 · reprogramación ----
    for (const target of rule.rows) {
      const candidate = target.candidate; if (!candidate) continue;
      const key = `cuota:${target.number}`;
      if (candidate.disposition === "reprogramar" && target.reschedule) {
        add("80", "reschedule", key, "fecha_vigente_facturacion", "", target.reschedule.currentInvoiceDate, "update", candidate.why);
        add("80", "reschedule", key, "fecha_vigente_pago", "", target.reschedule.currentPaymentDate, "update", candidate.why);
        add("80", "reschedule", key, "motivo", "", target.reschedule.reason, "insert", "R-22");
      } else add("80", "reschedule", key, "disposicion", "", candidate.disposition, "sin_cambio", candidate.why);
    }

    // ---- nivel de criticidad (máximo de todos los cambios) ----
    const changes = {
      fee: honorarioBefore !== fit.achievedCents || currencyChanged, structure: structureChanged, currency: currencyChanged, rate: ratePlanChanged, manager: Boolean(managerChange && ot.engagement.managerShortName !== managerChange.shortName),
      payment_days: diff(ot.plan.days, rule.days.days, true), dates: datesChanged,
    };
    const billedCount = rule.counts.invoiced + rule.counts.completed;
    const level = classifyCriticality({ cot, changes, billedCount });
    for (const row of rows) { row.level = level.level; row.lot = lotOf(level.level); }
    for (const phase of PHASES) {
      const phaseRows = rows.filter((r) => r.phase === phase);
      const touches = phaseRows.filter((r) => ["update", "insert", "delete"].includes(r.action)).length;
      rows.push({ phase, cot, entity: "ot", key: "", field: "resultado", before: "", after: touches ? `cambia (${touches} campos)` : "sin_cambios", action: touches ? "info" : "sin_cambio", source: level.reason, level: level.level, lot: lotOf(level.level) });
    }
    ots.push({ cot, level: level.level, reason: level.reason, lot: lotOf(level.level), changes, billedCount, fit, stdAfter, expAfter, currencyChanged });
    out.push(...rows);
  }
  const ordered = out.sort((a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || a.lot.localeCompare(b.lot) || a.cot.localeCompare(b.cot));
  return { rows: ordered, findings, ots, referenceDate };
}

// ---------------------------------------------------------------------------------------------
// CSV por fase y lote
// ---------------------------------------------------------------------------------------------
export const csvLine = (values) => values.map((v) => csvField(String(v ?? ""))).join(";");
export function expectedToCsv(rows) {
  const header = EXPECTED_COLUMNS.join(";");
  const lines = rows.map((r) => csvLine([r.phase, r.lot, r.cot, r.level, r.entity, r.key, r.field, r.before, r.after, r.action, r.source]));
  return `${[header, ...lines].join("\n")}\n`;
}
// Parser de ';' con comillas dobles (lo que escribe csvLine). Devuelve filas con las claves de EXPECTED_COLUMNS.
export function parseExpectedCsv(text) {
  const records = []; let field = ""; let record = []; let quoted = false;
  const source = String(text);
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) { if (ch === '"') { if (source[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; } else field += ch; continue; }
    if (ch === '"') quoted = true; else if (ch === ";") { record.push(field); field = ""; } else if (ch === "\n") { record.push(field); records.push(record); record = []; field = ""; } else if (ch !== "\r") field += ch;
  }
  if (field !== "" || record.length) { record.push(field); records.push(record); }
  const [header, ...body] = records;
  if (!header || header.join(";") !== EXPECTED_COLUMNS.join(";")) throw new Error("cabecera del esperado.csv inválida");
  return body.filter((r) => r.length > 1).map((r) => { if (r.length !== EXPECTED_COLUMNS.length) throw new Error(`fila del esperado.csv con ${r.length} columnas: ${r.join(";").slice(0, 80)}`); return Object.fromEntries(EXPECTED_COLUMNS.map((c, i) => [c, r[i]])); });
}
export const lotRows = (rows, phase, lot) => rows.filter((r) => r.fase === phase && r.lote === lot);
export const phaseTouchedCots = (rows, phase) => [...new Set(rows.filter((r) => r.fase === phase && ["update", "insert", "delete"].includes(r.accion)).map((r) => r.cot))].sort();

// Resumen legible de un lote (para el reporte de la compuerta).
export function summarize(rows) {
  const by = (predicate) => rows.filter(predicate).length;
  return {
    rows: rows.length, ots: new Set(rows.map((r) => r.cot ?? r.cot)).size,
    updates: by((r) => (r.accion ?? r.action) === "update"), inserts: by((r) => (r.accion ?? r.action) === "insert"), deletes: by((r) => (r.accion ?? r.action) === "delete"),
  };
}
export { BOB_TO_USD, formatBs, MATRIX_PRACTICE, REPROGRAMMING_CANDIDATES };
