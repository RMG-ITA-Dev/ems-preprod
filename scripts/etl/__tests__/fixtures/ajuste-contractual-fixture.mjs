// Fixture SINTÉTICA del ajuste contractual (T5 a T8): seis OT con los COT reales que activan las reglas decididas, pero con datos inventados
// ("FIX AJUSTE"), para una base DESECHABLE. De una sola descripción salen: la preimagen (como la que lee el adaptador), las filas de la BASE,
// el esperado.csv, el SQL del fixture y los cuerpos SQL de los lotes. Todo es determinista (sin fechas ni UUID aleatorios).
//
//   154  BOB → USD     presupuesto reexpresado; 3 cuotas 50/30/20: cobrada (TC 10), facturada (TC 10) y pendiente; plan fijo → variable
//   007  BOB           3 cuotas 40/30/30 → 4 cuotas de 25 %; plazo 30 → 15
//   089  BOB           3 cuotas → 2 (baja de la 3.ª); cuotas cobradas con fechas heredadas (R-21: pago anterior a la emisión)
//   098  BOB           cambio de gerente (alias cmunoz); cuota 3 pendiente con nota «el servicio no se terminará»
//   162  BOB           reprogramación R-22 de las cuotas 2 y 3 (acordada = contrato, vigente = proyección)
//   103  USD → BOB     presupuesto USD reexpresado a BOB con TC 6,96 (E-11); 2 cuotas cobradas con nota del contrato en EUR
import { createHash } from "node:crypto";
import { buildOtRules } from "../../ajuste-contractual-rules.mjs";
import { BATCHES, PHASES, buildExpected, expectedToCsv, parseExpectedCsv } from "../../ajuste-contractual-expected.mjs";
import { generateLotSql } from "../../ajuste-contractual-sql.mjs";

export const FIXTURE_REFERENCE_DATE = "2026-11-20";
const uuid = (...parts) => { const h = createHash("md5").update(parts.join("|")).digest("hex"); return `fa${h.slice(0, 6)}-${h.slice(6, 10)}-4${h.slice(11, 14)}-8${h.slice(15, 18)}-${h.slice(18, 30)}`; };
export const IDS = Object.freeze({ society: uuid("society"), client: uuid("client"), practica: uuid("practica"), catSenior: uuid("cat", "senior"), catGerente: uuid("cat", "gerente"), expViaje: uuid("exp", "viaje"),
  adminAuth: uuid("auth", "admin"), m1Auth: uuid("auth", "m1"), cmunozAuth: uuid("auth", "cmunoz"), admin: uuid("staff", "admin"), m1: uuid("staff", "m1"), cmunoz: uuid("staff", "cmunoz") });
export const PRACTICE_CODE = 9;
export const CATEGORY = Object.freeze({ senior: "FIX AJUSTE Senior", gerente: "FIX AJUSTE Gerente" });
export const EXPENSE_TYPE = "FIX AJUSTE Viaje";
const UPDATED = "2026-11-18T00:00:00+00:00";

// ---------------------------------------------------------------------------------------------
// Filas de la BASE (forma del extractor)
// ---------------------------------------------------------------------------------------------
let sourceRow = 1;
const baseRow = (cot, number, extra = {}) => ({
  cot, installment_origin: number, installment_destination: number, source_row: ++sourceRow, status: "Pending", retention: 0, contract_currency: "BOB", manager: "Mamani Chavez Abraham",
  payment_days_raw: "", fee_cell: "", fee_formula: "", fee_value: "", installment_amount: "", invoice_date: "", invoice_amount: "", invoice_tc: "", payment_date: "", received_amount: "", projection_month: "", ...extra,
});
export const EXTRACTION_ROWS = Object.freeze([
  // 154: contrato en USD (1.190,48 × TC 10)
  baseRow("2026.11.154", 1, { status: "Completed", contract_currency: "USD", payment_days_raw: "7", fee_cell: "N2", fee_formula: "1190.48*10", fee_value: "11904.8", installment_amount: "5952.4", invoice_date: "2026-07-10", invoice_amount: "5952.4", invoice_tc: "10", payment_date: "2026-07-20", projection_month: "2026-07" }),
  baseRow("2026.11.154", 2, { status: "Invoiced", contract_currency: "USD", payment_days_raw: "7", installment_amount: "3571.44", invoice_date: "2026-09-02", invoice_amount: "3571.4", invoice_tc: "10", projection_month: "2026-09" }),
  baseRow("2026.11.154", 3, { status: "Pending", contract_currency: "USD", payment_days_raw: "7", installment_amount: "2380.96", projection_month: "2027-01" }),
  // 007: 4 cuotas de 25 %
  baseRow("2027.11.007", 1, { payment_days_raw: "15", fee_cell: "N5", fee_value: "10000", installment_amount: "2500", projection_month: "2027-02" }),
  baseRow("2027.11.007", 2, { payment_days_raw: "15", installment_amount: "2500", projection_month: "2027-03" }),
  baseRow("2027.11.007", 3, { payment_days_raw: "15", installment_amount: "2500", projection_month: "2027-04" }),
  baseRow("2027.11.007", 4, { payment_days_raw: "15", installment_amount: "2500", projection_month: "2027-05" }),
  // 089: dos cuotas cobradas; la 2.ª toma las fechas de la primera (R-21)
  baseRow("2026.21.089", 1, { status: "Completed", fee_cell: "N10", fee_value: "20000", installment_amount: "12000", invoice_date: "2026-04-08", invoice_amount: "12000", payment_date: "2026-02-26" }),
  baseRow("2026.21.089", 2, { status: "Completed", installment_amount: "8000", invoice_amount: "8000" }),
  // 098: gerente nuevo y cuota 3 pendiente con nota
  baseRow("2026.21.098", 1, { status: "Completed", manager: "Muñoz Candelaria", payment_days_raw: "30", fee_cell: "N20", fee_value: "60000", installment_amount: "36000", invoice_date: "2026-03-20", invoice_amount: "36000", payment_date: "2026-03-20" }),
  baseRow("2026.21.098", 2, { status: "Completed", manager: "Muñoz Candelaria", payment_days_raw: "30", installment_amount: "12000", invoice_date: "2026-03-20", invoice_amount: "12000", payment_date: "2026-03-20" }),
  baseRow("2026.21.098", 3, { status: "Pending", manager: "Muñoz Candelaria", payment_days_raw: "30", installment_amount: "12000", projection_month: "2026-12" }),
  // 162: dos cuotas R-22
  baseRow("2026.11.162", 1, { status: "Completed", payment_days_raw: "30", fee_cell: "N30", fee_value: "73080", installment_amount: "36540", invoice_date: "2026-07-27", invoice_amount: "36540", payment_date: "2026-07-31" }),
  baseRow("2026.11.162", 2, { status: "Pending", payment_days_raw: "30", installment_amount: "29232", projection_month: "2027-03" }),
  baseRow("2026.11.162", 3, { status: "Pending", payment_days_raw: "30", installment_amount: "7308", projection_month: "2027-04" }),
  // 103: contrato en euros facturado en bolivianos (la BASE trae «USD»)
  baseRow("2026.21.103", 1, { status: "Completed", contract_currency: "USD", fee_cell: "N40", fee_value: "121967.17", installment_amount: "44627.43", invoice_date: "2026-07-20", invoice_amount: "44627.43", invoice_tc: "7.89866", payment_date: "2026-08-28" }),
  baseRow("2026.21.103", 2, { status: "Completed", contract_currency: "USD", installment_amount: "77339.74", invoice_date: "2026-10-12", invoice_amount: "77339.74", invoice_tc: "13.68845", payment_date: "2026-11-06" }),
]);

// ---------------------------------------------------------------------------------------------
// Preimagen (estado de EMS antes del ajuste)
// ---------------------------------------------------------------------------------------------
const installment = (cot, number, o = {}) => ({
  id: uuid("inst", cot, number), number, type: "fee", status: "Pending", currency: "BOB", percentage: "0", amount: "0", agreedInvoice: null, agreedPayment: null, currentInvoice: null, currentPayment: null,
  collectionInvoice: null, collectionPayment: null, paymentActual: null, invoiceRate: null, paymentRate: null, invoiceRateDate: null, paymentRateDate: null, confirmation: "sin_gestionar", confirmedFor: null, updatedAt: UPDATED, events: 0, ...o,
});
const ot = (cot, o) => ({
  cot,
  engagement: { id: uuid("eng", cot), code: `FIX-${cot}`, managerId: IDS.m1, partnerId: null, status: "active", managerName: "Abraham Mamani Chavez", managerShortName: "ajfix_m1" },
  workOrder: { id: uuid("wo", cot), currency: "BOB", adjustment: "0.00", approval: "Approved", taxRate: "0.16", riskStatus: "Approved", updatedAt: UPDATED },
  budgetLines: [], expenses: [], plan: { id: uuid("plan", cot), days: 30, mode: "fijo", rate: "10.99" }, installments: [], notes: [], ...o,
});
const line = (cot, key, hours, rate) => ({ id: uuid("line", cot, key), categoryId: key === "senior" ? IDS.catSenior : IDS.catGerente, category: CATEGORY[key], practice: PRACTICE_CODE, hours, rate });
const expense = (cot, amount) => ({ id: uuid("expense", cot), typeId: IDS.expViaje, type: EXPENSE_TYPE, amount });
const fees = (cot, specs, currency = "BOB", rate = "10.99") => specs.map(([n, pct, amount, invoice, payment]) => installment(cot, n, { percentage: pct, amount, currency, agreedInvoice: invoice, agreedPayment: payment, invoiceRate: rate, paymentRate: rate }));

export const SNAPSHOT = Object.freeze({
  takenAt: "2026-11-20T12:00:00+00:00", serverVersion: "fixture",
  matches: Object.fromEntries(["2026.11.154", "2027.11.007", "2026.21.089", "2026.21.098", "2026.11.162", "2026.21.103"].map((c) => [c, 1])),
  fingerprints: {},
  ots: [
    ot("2026.11.154", { workOrder: { id: uuid("wo", "2026.11.154"), currency: "BOB", adjustment: "0.00", approval: "Approved", taxRate: "0.16", riskStatus: "Approved", updatedAt: UPDATED },
      budgetLines: [line("2026.11.154", "senior", "100.00", "69.60")], expenses: [expense("2026.11.154", "696.00")],
      installments: fees("2026.11.154", [[1, "50", "4557.15", "2026-06-30", "2026-08-11"], [2, "30", "2734.29", "2026-08-31", "2026-10-12"], [3, "20", "1822.85", "2026-12-01", "2027-01-12"]]) }),
    ot("2027.11.007", { budgetLines: [line("2027.11.007", "gerente", "50.00", "100.00")],
      installments: fees("2027.11.007", [[1, "40", "2380.96", "2026-12-01", "2027-01-12"], [2, "30", "1785.72", "2027-01-01", "2027-02-12"], [3, "30", "1785.71", "2027-02-01", "2027-03-12"]]) }),
    ot("2026.21.089", { workOrder: { id: uuid("wo", "2026.21.089"), currency: "BOB", adjustment: "5000.00", approval: "Approved", taxRate: "0.16", riskStatus: "Approved", updatedAt: UPDATED },
      budgetLines: [line("2026.21.089", "senior", "200.00", "50.00")], expenses: [expense("2026.21.089", "1000.00")],
      installments: fees("2026.21.089", [[1, "50", "9523.81", "2026-04-01", "2026-05-13"], [2, "30", "5714.29", "2026-05-01", "2026-06-12"], [3, "20", "3809.52", "2026-06-01", "2026-07-13"]]) }),
    ot("2026.21.098", { workOrder: { id: uuid("wo", "2026.21.098"), currency: "BOB", adjustment: "18000.00", approval: "Approved", taxRate: "0.16", riskStatus: "Approved", updatedAt: UPDATED },
      budgetLines: [line("2026.21.098", "senior", "300.00", "100.00")], expenses: [expense("2026.21.098", "2000.00")],
      installments: fees("2026.21.098", [[1, "60", "40000.00", "2026-03-01", "2026-04-12"], [2, "20", "13333.33", "2026-06-01", "2026-07-13"], [3, "20", "13333.33", "2026-09-01", "2026-10-13"]]) }),
    ot("2026.11.162", { workOrder: { id: uuid("wo", "2026.11.162"), currency: "BOB", adjustment: "30000.00", approval: "Approved", taxRate: "0.16", riskStatus: "Approved", updatedAt: UPDATED },
      budgetLines: [line("2026.11.162", "gerente", "200.00", "150.00")],
      installments: fees("2026.11.162", [[1, "50", "36540.00", "2026-07-01", "2026-08-12"], [2, "40", "29232.00", "2026-12-01", "2027-01-12"], [3, "10", "7308.00", "2027-02-01", "2027-03-12"]]) }),
    ot("2026.21.103", { workOrder: { id: uuid("wo", "2026.21.103"), currency: "USD", adjustment: "-17927.00", approval: "Approved", taxRate: "0.16", riskStatus: "Approved", updatedAt: UPDATED },
      budgetLines: [line("2026.21.103", "senior", "100.00", "8.00")], expenses: [expense("2026.21.103", "50.00")], plan: { id: uuid("plan", "2026.21.103"), days: 30, mode: "fijo", rate: "6.96" },
      installments: fees("2026.21.103", [[1, "50", "10000.00", "2026-07-01", "2026-08-12"], [2, "50", "10000.00", "2026-10-01", "2026-11-12"]], "USD", "6.96") }),
  ].map((o) => (o.cot === "2026.21.098" ? { ...o, engagement: { ...o.engagement } } : o)),
});

// Presupuesto en la moneda destino (lo que salen de los CSV v3 en la corrida real).
export const BUDGET_TARGETS = new Map([
  ["2026.11.154", { currency: "USD", rates: new Map([[`${PRACTICE_CODE}|${CATEGORY.senior.toLowerCase()}`, "10.00"]]), expenses: new Map([[EXPENSE_TYPE.toLowerCase(), "100.00"]]) }],
  ["2026.21.103", { currency: "BOB", rates: new Map([[`${PRACTICE_CODE}|${CATEGORY.senior.toLowerCase()}`, "55.68"]]), expenses: new Map([[EXPENSE_TYPE.toLowerCase(), "348.00"]]) }],
]);

// ---------------------------------------------------------------------------------------------
// Artefactos derivados
// ---------------------------------------------------------------------------------------------
export function buildFixture() {
  const rules = buildOtRules(EXTRACTION_ROWS, { schedules: new Map(), referenceDate: FIXTURE_REFERENCE_DATE });
  const expected = buildExpected({ rules, extractionRows: EXTRACTION_ROWS, snapshot: SNAPSHOT, budgetTargets: BUDGET_TARGETS, referenceDate: FIXTURE_REFERENCE_DATE });
  const csvByLot = {}; const bodies = {}; const shas = {};
  for (const phase of PHASES) for (const lot of BATCHES) {
    const rows = expected.rows.filter((r) => r.phase === phase && r.lot === lot);
    const csv = expectedToCsv(rows); csvByLot[`${phase}-${lot}`] = csv; shas[`${phase}-${lot}`] = createHash("sha256").update(csv).digest("hex");
    const generated = generateLotSql({ phase, lot, rows: parseExpectedCsv(csv), csvSha256: shas[`${phase}-${lot}`] });
    if (!generated.empty && generated.touches) bodies[`${phase}-${lot}`] = generated.body;
  }
  return { rules, expected, csvFull: expectedToCsv(expected.rows), csvByLot, shas, bodies, fixtureSql: buildFixtureSql(), cleanupSql: buildCleanupSql() };
}

const q = (v) => (v === null || v === undefined || v === "" ? "NULL" : `'${String(v).replaceAll("'", "''")}'`);
const n = (v) => (v === null || v === undefined || v === "" ? "NULL" : String(v));

export function buildFixtureSql() {
  const out = [];
  out.push("-- FIXTURE del ajuste contractual (generado por scripts/etl/__tests__/fixtures/ajuste-contractual-fixture.mjs; no editar a mano).");
  out.push("-- Se aplica en su propia transacción con session_replication_role = replica (solo datos de prueba). Seis OT con COT reales y datos inventados.");
  out.push("BEGIN;", "SET LOCAL session_replication_role = replica;");
  out.push(`INSERT INTO public.society (society_id, name) VALUES (${q(IDS.society)}, 'FIX AJUSTE SOCIEDAD') ON CONFLICT DO NOTHING;`);
  out.push(`INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES (${q(IDS.client)}, 'FIX AJUSTE CLIENTE', '9999999FIX') ON CONFLICT DO NOTHING;`);
  out.push(`INSERT INTO public.practicas (practica_id, name, abbreviation, code) VALUES (${q(IDS.practica)}, 'FIX AJUSTE', 'FIXA', ${PRACTICE_CODE});`);
  out.push(`INSERT INTO public.categories (category_id, category_name, practica_id) VALUES (${q(IDS.catSenior)}, ${q(CATEGORY.senior)}, ${q(IDS.practica)}), (${q(IDS.catGerente)}, ${q(CATEGORY.gerente)}, ${q(IDS.practica)});`);
  out.push(`INSERT INTO public.expense_types (expense_type_id, expense_name) VALUES (${q(IDS.expViaje)}, ${q(EXPENSE_TYPE)});`);
  for (const [auth, email] of [[IDS.adminAuth, "admin@ruizmier.com"], [IDS.m1Auth, "ajfix_m1@fix.invalid"], [IDS.cmunozAuth, "cmunoz@fix.invalid"]]) out.push(`INSERT INTO auth.users (id, email) VALUES (${q(auth)}, ${q(email)});`);
  for (const [staff, auth, first, last, email, alias] of [[IDS.admin, IDS.adminAuth, "Admin", "Bootstrap", "admin@ruizmier.com", "ajfix_admin"], [IDS.m1, IDS.m1Auth, "Abraham", "Mamani Chavez", "ajfix_m1@fix.invalid", "ajfix_m1"], [IDS.cmunoz, IDS.cmunozAuth, "Candelaria", "Muñoz M", "cmunoz@fix.invalid", "cmunoz"]]) {
    out.push(`INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, short_name, society_id, practica_id, is_active) VALUES (${q(staff)}, ${q(auth)}, ${q(first)}, ${q(last)}, ${q(email)}, ${q(alias)}, ${q(IDS.society)}, ${q(IDS.practica)}, true);`);
  }
  out.push(`INSERT INTO public.user_roles (user_id, role, role_key) VALUES (${q(IDS.adminAuth)}, 'admin', 'admin'), (${q(IDS.m1Auth)}, 'manager', 'manager'), (${q(IDS.cmunozAuth)}, 'manager', 'manager');`);
  for (const o of SNAPSHOT.ots) {
    const e = o.engagement; const w = o.workOrder;
    out.push(`INSERT INTO public.engagements (engagement_id, engagement_code, engagement_name, client_id, society_id, fecha_cierre, manager_id, status) VALUES (${q(e.id)}, ${q(e.code)}, ${q(`FIX AJUSTE CLIENTE - Servicio - ${o.cot}`)}, ${q(IDS.client)}, ${q(IDS.society)}, '2027-09-30', ${q(e.managerId)}, 'active');`);
    out.push(`INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, adjustment_amount, approval_status, risk_status, tax_rate, updated_at) VALUES (${q(w.id)}, ${q(e.id)}, ${q(w.currency)}, 'High', ${n(w.adjustment)}, 'Approved', 'Approved', 0.16, ${q(w.updatedAt)});`);
    for (const l of o.budgetLines) out.push(`INSERT INTO public.wo_budget_lines (wo_line_id, wo_id, category_id, budgeted_hours, standard_rate) VALUES (${q(l.id)}, ${q(w.id)}, ${q(l.categoryId)}, ${n(l.hours)}, ${n(l.rate)});`);
    for (const x of o.expenses) out.push(`INSERT INTO public.wo_expense_budget (wo_exp_id, wo_id, expense_type_id, budgeted_amount) VALUES (${q(x.id)}, ${q(w.id)}, ${q(x.typeId)}, ${n(x.amount)});`);
    out.push(`INSERT INTO public.wo_payment_plan (plan_id, wo_id, exchange_rate, payment_days, exchange_rate_mode, updated_at) VALUES (${q(o.plan.id)}, ${q(w.id)}, ${n(o.plan.rate)}, ${o.plan.days}, ${q(o.plan.mode)}, ${q(UPDATED)});`);
    for (const i of o.installments) out.push(`INSERT INTO public.wo_payment_installments (installment_id, plan_id, wo_id, installment_number, agreed_invoice_date, agreed_payment_date, percentage, amount, status, installment_type, currency, invoice_exchange_rate, payment_exchange_rate, updated_at) VALUES (${q(i.id)}, ${q(o.plan.id)}, ${q(w.id)}, ${i.number}, ${q(i.agreedInvoice)}, ${q(i.agreedPayment)}, ${n(i.percentage)}, ${n(i.amount)}, 'Pending', 'fee', ${q(i.currency)}, ${n(i.invoiceRate)}, ${n(i.paymentRate)}, ${q(UPDATED)});`);
  }
  out.push("COMMIT;");
  return `${out.join("\n")}\n`;
}

export function buildCleanupSql() {
  return `-- Limpieza del fixture del ajuste contractual (misma base desechable).
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM public.wo_installment_notes WHERE wo_id IN (SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.wo_installment_events WHERE wo_id IN (SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.wo_payment_installments WHERE wo_id IN (SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.wo_payment_plan WHERE wo_id IN (SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.wo_expense_budget WHERE wo_id IN (SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.wo_budget_lines WHERE wo_id IN (SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.work_orders WHERE engagement_id IN (SELECT engagement_id FROM public.engagements WHERE engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.portfolio_events WHERE engagement_id IN (SELECT engagement_id FROM public.engagements WHERE engagement_name LIKE 'FIX AJUSTE CLIENTE - %');
DELETE FROM public.engagements WHERE engagement_name LIKE 'FIX AJUSTE CLIENTE - %';
DELETE FROM public.user_roles WHERE user_id IN (${[IDS.adminAuth, IDS.m1Auth, IDS.cmunozAuth].map(q).join(",")});
DELETE FROM public.staff WHERE staff_id IN (${[IDS.admin, IDS.m1, IDS.cmunoz].map(q).join(",")});
DELETE FROM auth.users WHERE id IN (${[IDS.adminAuth, IDS.m1Auth, IDS.cmunozAuth].map(q).join(",")});
DELETE FROM public.expense_types WHERE expense_type_id = ${q(IDS.expViaje)};
DELETE FROM public.categories WHERE category_id IN (${q(IDS.catSenior)}, ${q(IDS.catGerente)});
DELETE FROM public.practicas WHERE practica_id = ${q(IDS.practica)};
DELETE FROM public.clients WHERE client_id = ${q(IDS.client)};
DELETE FROM public.society WHERE society_id = ${q(IDS.society)};
COMMIT;
`;
}
