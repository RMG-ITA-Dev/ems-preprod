// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §3): REGLAS puras.
//
// Recibe las filas ya extraídas por ajuste-contractual-extract.mjs y calcula lo que EMS debe
// reflejar: moneda, honorario (con la regla `ceil` de EMS), estructura de cuotas, TC de las
// facturadas, plazo y fechas de las pendientes, criticidad. No lee archivos ni toca ninguna
// base: todo el dinero se maneja en CENTAVOS ENTEROS (BigInt) y los porcentajes en seis
// decimales, con la aritmética compartida de src/lib/paymentMath.mjs (la misma de EMS y del ETL).
import { ceilDivide, grossCents, percentageCents, scaled } from "../../src/lib/paymentMath.mjs";

// ---------------------------------------------------------------------------------------------
// Constantes decididas (decisiones.md §4.3 y ajuste_contractual_pelaez_reglas.md)
// ---------------------------------------------------------------------------------------------

export const TAX_RATE = "0.1600"; // 16 % = IVA 13 % + IT 3 % (src/lib/taxRate.ts); NO se altera.

// 13 OT que pasan de BOB a USD (R-13); 103 pasa de USD a BOB; 158 y 163 se quedan en BOB.
export const BOB_TO_USD = Object.freeze(["2026.11.135", "2026.11.136", "2026.11.137", "2026.11.138", "2026.11.139", "2026.11.140", "2026.11.141", "2026.11.145", "2026.11.154", "2026.21.134", "2027.11.011", "2027.11.022", "2027.21.019"]);
export const USD_TO_BOB = Object.freeze(["2026.21.103"]);
export const STAY_BOB = Object.freeze(["2026.11.158", "2026.21.163"]);

// Plazo (R-17): días CALENDARIO; sin dato, 30; excepciones de OT con filas de plazos distintos.
export const PAYMENT_DAYS_DEFAULT = 30;
export const PAYMENT_DAYS_EXCEPTIONS = Object.freeze({ "2026.11.128": 15, "2026.21.163": 7, "2027.11.025": 7, "2027.21.015": 240 });

// TC (R-15, R-24): hasta el 29/06/2026 el TC oficial era 6,96. Una factura anterior a esa fecha
// sin TC en la BASE va a 6,96; una posterior se calcula (facturado ÷ USD de la cuota).
export const OFFICIAL_RATE_BEFORE_CUTOFF = "6.96";
export const RATE_CUTOFF_DATE = "2026-06-29";
// Decisiones explícitas que pisan la BASE. Clave: «COT|cuota de destino».
export const INVOICE_RATE_OVERRIDES = Object.freeze({
  "2027.21.019|1": { rate: "9.80", source: "R-24 (Marcelo, 20/11): el Legacy y la BASE indican 9,80, no 11,68" },
  "2026.11.135|1": { rate: "12.06", source: "cronograma USD de Contabilidad (20/11): Bs 290.026,44 ÷ USD 24.048,63; la BASE decía 11" },
});
// Honorario USD fijado a mano cuando la BASE solo da bolivianos y el TC sale de la primera factura (019).
export const FEE_USD_OVERRIDES = Object.freeze({
  "2027.21.019": { feeUsd: "14375.06", rate: "9.80", source: "R-24 (Marcelo, 20/11): cuota 1 = USD 12.937,55 y honorario USD 14.375,06" },
});

// E-01: la 019 cuota 1 admite Bs 0,01 de diferencia (USD 12.937,55 × 9,80 = 126.787,99 frente a 126.788).
// E-10: la 135 cuota 1 admite Bs 0,04 (USD 24.048,63 × 12,06 = 290.026,48 frente a los 290.026,44 facturados); lo ya facturado y cobrado manda.
export const AMOUNT_TOLERANCE_CENTS = Object.freeze({ "2027.21.019|1": 1n, "2026.11.135|1": 4n });

// CA-2 (E-10): las cinco OT cuyo honorario de la BASE no se puede alcanzar exacto con la regla `ceil` (84·T mod 100 ≥ 84). Cualquier otra con
// método `tolerance` detiene la aprobación de datos. Con el empate de redondeo se elige el centavo MENOR (T−1) mientras el total quede dentro
// de ±0,01 de la BASE.
export const ROUNDING_EXCEPTION_COTS = Object.freeze(["2026.11.139", "2026.11.140", "2026.11.141", "2027.21.006", "2027.21.014"]);
export const FEE_ROUNDING_TOLERANCE_CENTS = 1n;

// E-11: el presupuesto USD de la 103 pasa a BOB con TC 6,96 (TC en USD anterior a la firma del 21/05/2026 y el del plan de la 103 en el Legacy).
// Las cuotas quedan en BOB con los Bs de la BASE; los TC del euro (InforEuro) y el contrato en EUR 11.300 van en la nota de cada cuota.
export const BUDGET_REEXPRESSION_RATES = Object.freeze({
  "2026.21.103": { rate: "6.96", source: "E-11 (Marcelo, 20/11): TC 6,96 en USD, anterior a la firma del 21/05/2026" },
});
export const CONTRACT_CURRENCY_NOTES = Object.freeze({
  "2026.21.103": { contract: "EUR 11.300", eurRates: { 1: { rate: "7,89866", date: "20/07/2026" }, 2: { rate: "13,68845", date: "12/10/2026" } } },
});
// Retención de garantía documentada por Contabilidad (20/11): OT 125 (3 cuotas) y 013 (1 cuota). El importe retenido es facturado − recibido de cada fila.
// E-20 (23/11): la nota dice SOLO el importe retenido, sin porcentaje (en la 125 lo retenido es 12,5 %, 10,38 % y 14,04 % de cada factura, no 10 %).
export const RETENTION_COTS = Object.freeze(["2026.11.125", "2027.11.013"]);

// E-08 y R-16: cuotas pendientes sin mes en la BASE a las que Contabilidad/Marcelo dieron mes.
export const PROJECTION_OVERRIDES = Object.freeze({
  "2027.21.020|3": { month: "2027-04", source: "R-16: la proyección de abril suma las dos cuotas de 15 % (3.ª cuota añadida por Contabilidad)" },
  "2027.21.018|2": { month: "2027-04", source: "E-08 (20/11): informe al 31/01/2027, factura en marzo, ingreso en abril de 2027" },
});

// R-21: cuotas 2 y 3 de 089 y 010 sin fecha propia toman las de la primera fila.
export const DATE_INHERITANCE_COTS = Object.freeze(["2026.21.089", "2027.11.010"]);

// R-20: el gerente de la 098 pasa a Candelaria Muñoz (BASE y titular del contrato). Se resuelve por el alias único del personal (staff.short_name).
// Cualquier otra diferencia entre el gerente de la BASE y el de EMS NO se aplica: se informa como hallazgo.
export const MANAGER_CHANGES = Object.freeze({ "2026.21.098": { shortName: "cmunoz", name: "Candelaria Muñoz", source: "R-20 (Marcelo, 20/11): BASE y titular del contrato" } });

// Casos que siempre son de nivel 4 (decisiones.md §4.2).
export const LEVEL4_COTS = Object.freeze(["2026.11.135", "2026.11.136", "2026.11.137", "2026.11.138", "2026.11.139", "2026.11.140", "2026.11.141", "2026.11.125", "2027.11.013", "2026.21.098", "2026.21.103", "2027.21.019", "2026.21.089", "2027.11.010"]);

// ---------------------------------------------------------------------------------------------
// Utilidades decimales / fechas
// ---------------------------------------------------------------------------------------------

// Texto decimal (hasta 6 decimales) → centavos, redondeando a la mitad hacia arriba.
export function centsFromText(text) {
  const units = scaled(String(text).trim(), 6); // escala 6
  const negative = units < 0n; const abs = negative ? -units : units;
  const cents = (abs + 5000n) / 10000n;
  return negative ? -cents : cents;
}
export function formatCents(cents) {
  const negative = cents < 0n; const abs = negative ? -cents : cents;
  return `${negative ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}
// Porcentaje con seis decimales (texto) de la parte sobre el total, ambos en la misma escala.
export function percentageText(partScaled, totalScaled) {
  if (totalScaled <= 0n) throw new Error("total no positivo al calcular el porcentaje");
  const value = (partScaled * 100n * 1000000n * 2n + totalScaled) / (2n * totalScaled); // escala 6
  const whole = value / 1000000n; const fraction = String(value % 1000000n).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}
export function addCalendarDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}
export const otKey = (cot, number) => `${cot}|${number}`;

export function groupByOt(rows) {
  const map = new Map();
  for (const row of rows) { const list = map.get(row.cot) ?? []; list.push(row); map.set(row.cot, list); }
  for (const list of map.values()) list.sort((a, b) => a.installment_destination - b.installment_destination);
  return map;
}

// ---------------------------------------------------------------------------------------------
// Moneda
// ---------------------------------------------------------------------------------------------

// Moneda a la que debe quedar la OT. La BASE manda (R-11), salvo 103: su contrato es en euros
// y se factura en bolivianos (la BASE trae «USD» pero los importes están en BOB).
export function targetCurrency(cot, baseCurrency) {
  if (USD_TO_BOB.includes(cot)) return "BOB";
  return baseCurrency;
}
// Cambio respecto de la moneda con la que cargó el ETL (`before`: 'BOB' | 'USD').
export function currencyChange(before, target) {
  if (before === target) return null;
  return `${before}->${target}`;
}
// Comprueba que la BASE coincida con las listas decididas: 13 + 1 + 2.
export function validateCurrencyDecisions(baseCurrencyByCot) {
  const problems = [];
  for (const cot of BOB_TO_USD) if (baseCurrencyByCot.get(cot) !== "USD") problems.push(`${cot} debería ser USD en la BASE y es ${baseCurrencyByCot.get(cot) ?? "(ausente)"}`);
  for (const cot of STAY_BOB) if (baseCurrencyByCot.get(cot) !== "BOB") problems.push(`${cot} debería quedar en BOB y la BASE dice ${baseCurrencyByCot.get(cot) ?? "(ausente)"}`);
  for (const cot of USD_TO_BOB) if (targetCurrency(cot, baseCurrencyByCot.get(cot)) !== "BOB") problems.push(`${cot} debería pasar a BOB`);
  return problems;
}

// Reexpresión del presupuesto al cambiar la moneda de la OT. NO divide por el TC: parte de los
// importes ORIGINALES en USD del legacy (CSV v3) y devuelve la fila de encargo con la moneda
// destino para que las funciones del ETL (`budgetInOtCurrency`, `budgetRatesByWorkOrder`,
// `expensePayload`) reexpresen tarifas y gastos con su regla de redondeo hacia arriba.
//   USD  → legacy_currency_raw "1" (importes tal cual, sin TC).
//   BOB  → legacy_currency_raw "0" y un TC documentado; sin TC no hay conversión: la fila se detiene.
export function reexpressEngagementRow(row, target, { rate = null, rateSource = null } = {}) {
  if (target === "USD") return { ...row, legacy_currency_raw: "1", legacy_exchange_rate: row.legacy_exchange_rate ?? "" };
  if (target === "BOB") {
    if (!rate || !rateSource) throw new Error(`conversión a BOB sin TC documentado: ${row.legacy_cot}`);
    scaled(rate, 2);
    return { ...row, legacy_currency_raw: "0", legacy_exchange_rate: rate };
  }
  throw new Error(`moneda destino inválida: ${target}`);
}

// ---------------------------------------------------------------------------------------------
// Honorario
// ---------------------------------------------------------------------------------------------

// EMS no guarda el honorario: lo deriva como ceil((estándar + ajuste + gastos) ÷ (1 − 0,16)) al
// centavo (grossCents). Lo único que se mueve es `adjustment_amount`. Dado el total objetivo T
// (con IVA, en centavos), busca la base b (centavos) tal que ceil(b ÷ 0,84) = T:
//   b ∈ (0,84·(T−1), 0,84·T]. Existe un entero ⇔ 84·T mod 100 < 84.
//   exact     84·T mod 100 = 0     base exacta, sin redondeo.
//   ceil      0 < 84·T mod 100 < 84 alcanzable solo gracias a la regla `ceil`.
//   tolerance 84·T mod 100 ≥ 84    no hay ajuste exacto: se toma el total alcanzable más cercano
//             (T−1 o T+1, ambos a un centavo). Con el empate se elige el MENOR (T−1): nunca se
//             factura más que el contrato.
// La función NO reutiliza `legacyTargetAdjustment` del ETL: esa rechaza los totales alcanzables
// solo con `ceil`.
export function fitAdjustment({ standardCents, expensesCents, targetCents }) {
  if (targetCents < 0n) throw new Error("total objetivo negativo");
  const x = targetCents * 84n; const q = x / 100n; const s = x % 100n;
  let baseCents; let method;
  if (s === 0n) { baseCents = q; method = "exact"; }
  else if (s < 84n) { baseCents = q; method = "ceil"; }
  else { baseCents = q; method = "tolerance"; } // q da T−1 (el menor de los dos más cercanos)
  const achievedCents = ceilDivide(baseCents * 100n, 84n);
  const check = grossCents(`${baseCents / 100n}.${String(baseCents % 100n).padStart(2, "0")}00`, TAX_RATE);
  if (check !== achievedCents) throw new Error("incoherencia interna al ajustar el honorario");
  return {
    method,
    baseCents,
    achievedCents,
    diffCents: achievedCents - targetCents,
    adjustmentCents: baseCents - standardCents - expensesCents,
    reachable: method !== "tolerance",
  };
}

// Interpreta las celdas de honorario de una OT. `rows` son las filas extraídas de ese COT.
//   - OT en BOB: suma de los resultados de las celdas (en bolivianos).
//   - OT en USD con fórmula «USD × TC» (también «(a+b) × TC»): USD = el factor, TC = el multiplicador.
//   - OT en USD sin fórmula de ese tipo (019, 010): el USD se deriva de los bolivianos con un TC
//     explícito (`derivedRate`) — sin TC no hay total y la fila se detiene.
// Devuelve { currency, feeCents, planRate, bobCents, source }.
const USD_FORMULA = /^\(?([\d.]+(?:\+[\d.]+)*)\)?\*([\d.]+)$/;
export function contractFee(otRows, { target, derivedRate = null } = {}) {
  const cot = otRows[0].cot;
  const cells = otRows.filter((r) => r.fee_cell);
  if (!cells.length) throw new Error(`${cot}: sin celda de honorario`);
  const bobCents = cells.reduce((sum, r) => sum + centsFromText(r.fee_value), 0n);
  const currency = target ?? targetCurrency(cot, otRows[0].contract_currency);
  if (currency === "BOB") return { currency, feeCents: bobCents, planRate: null, bobCents, source: "suma_celdas_bob" };
  const parsed = cells.map((r) => { const m = USD_FORMULA.exec(r.fee_formula.replace(/\s+/g, "")); return m ? { usd: m[1].split("+").reduce((a, v) => a + centsFromText(v), 0n), rate: m[2] } : null; });
  if (parsed.every(Boolean)) {
    const rates = new Set(parsed.map((p) => p.rate));
    if (rates.size !== 1) throw new Error(`${cot}: TC distintos en las fórmulas de honorario`);
    const usd = parsed.reduce((sum, p) => sum + p.usd, 0n); const rate = parsed[0].rate;
    const product = (usd * centsFromText(rate) + 50n) / 100n; // USD × TC en centavos de Bs
    if (product < bobCents - 1n || product > bobCents + 1n) throw new Error(`${cot}: USD × TC (${formatCents(product)}) no coincide con la celda (${formatCents(bobCents)})`);
    return { currency, feeCents: usd, planRate: rate, bobCents, source: "formula_usd_por_tc" };
  }
  const override = FEE_USD_OVERRIDES[cot];
  if (override) return { currency, feeCents: centsFromText(override.feeUsd), planRate: override.rate, bobCents, source: `decision: ${override.source}` };
  if (!derivedRate) throw new Error(`${cot}: honorario en USD sin fórmula y sin TC para derivarlo`);
  const usd = (bobCents * 100n * 2n + centsFromText(derivedRate)) / (2n * centsFromText(derivedRate));
  return { currency, feeCents: usd, planRate: derivedRate, bobCents, source: "derivado_bob_div_tc" };
}

// ---------------------------------------------------------------------------------------------
// Plazo
// ---------------------------------------------------------------------------------------------

export function paymentDaysFor(cot, otRows) {
  if (cot in PAYMENT_DAYS_EXCEPTIONS) return { days: PAYMENT_DAYS_EXCEPTIONS[cot], rule: "excepcion_decidida" };
  const values = [...new Set(otRows.map((r) => r.payment_days_raw).filter((v) => v !== ""))];
  if (values.length === 0) return { days: PAYMENT_DAYS_DEFAULT, rule: "sin_dato_30" };
  if (values.length > 1) throw new Error(`${cot}: plazos distintos en la BASE (${values.join(", ")}) sin excepción decidida`);
  const days = Number(values[0]);
  if (!Number.isInteger(days) || days <= 0) throw new Error(`${cot}: plazo inválido «${values[0]}»`);
  return { days, rule: "base_calendario" };
}

// ---------------------------------------------------------------------------------------------
// Cuotas
// ---------------------------------------------------------------------------------------------

// Reparto de las cuotas de honorarios de una OT.
//   - `feeCents`: honorario con IVA en la MONEDA de la OT.
//   - `schedule`: cronograma USD de Contabilidad (135 a 141): el porcentaje sale de USD ÷ honorario.
//   - sin cronograma: porcentaje = importe de la cuota ÷ suma de las celdas de honorario (misma
//     moneda y mismo TC, así que el cociente no depende de la moneda).
// Cada importe = percentageCents(honorario, porcentaje) y la ÚLTIMA cuota absorbe el residuo,
// igual que allocateInstallmentAmounts de EMS. `contractCents` es el importe contractual de esa
// cuota en la moneda de la OT; `diffCents` su diferencia con lo repartido.
export function planInstallments({ cot, otRows, feeCents, bobCents, planRate = null, currency, schedule = null }) {
  const installments = []; const issues = [];
  if (schedule) {
    if (schedule.installments.length !== otRows.length) issues.push(`${cot}: el cronograma trae ${schedule.installments.length} cuotas y la BASE ${otRows.length}`);
    const scheduleFee = centsFromText(schedule.feeUsd);
    if (scheduleFee !== feeCents) issues.push(`${cot}: honorario del cronograma ${formatCents(scheduleFee)} distinto del de la BASE ${formatCents(feeCents)}`);
    schedule.installments.forEach((item, index) => {
      const contractCents = centsFromText(item.amountUsd);
      installments.push({ number: index + 1, row: otRows[index]?.source_row ?? null, percentage: percentageText(contractCents, scheduleFee), contractCents });
    });
  } else {
    const base = otRows.filter((r) => r.fee_cell).reduce((sum, r) => sum + scaled(r.fee_value, 6), 0n);
    for (const row of otRows) {
      if (row.installment_amount === "") { issues.push(`${cot}: la fila ${row.source_row} no trae importe de cuota`); continue; }
      const bobCents = centsFromText(row.installment_amount);
      // Importe contractual en la moneda de la OT: en USD, los bolivianos de la BASE ÷ TC del plan.
      const contractCents = currency === "USD" && planRate ? (bobCents * 100n * 2n + centsFromText(planRate)) / (2n * centsFromText(planRate)) : bobCents;
      installments.push({ number: row.installment_destination, row: row.source_row, percentage: percentageText(scaled(row.installment_amount, 6), base), contractCents });
    }
  }
  // Reparto en centavos con la aritmética de EMS: la última absorbe el residuo.
  let allocated = 0n;
  installments.forEach((item, index) => {
    const isLast = index === installments.length - 1;
    item.amountCents = isLast ? feeCents - allocated : percentageCents(feeCents, item.percentage);
    allocated += isLast ? 0n : item.amountCents;
    item.diffCents = item.amountCents - item.contractCents;
    const tolerance = AMOUNT_TOLERANCE_CENTS[otKey(cot, item.number)] ?? 1n;
    item.withinTolerance = item.diffCents >= -tolerance && item.diffCents <= tolerance;
  });
  const percentageSum = installments.reduce((sum, item) => sum + scaled(item.percentage, 6), 0n);
  const amountSum = installments.reduce((sum, item) => sum + item.amountCents, 0n);
  if (percentageSum < 99990000n || percentageSum > 100010000n) issues.push(`${cot}: porcentajes suman ${percentageSum / 1000000n}.${String(percentageSum % 1000000n).padStart(6, "0")} (CA-1 exige 99,99 a 100,01)`);
  if (amountSum !== feeCents) issues.push(`${cot}: las cuotas suman ${formatCents(amountSum)} y el honorario ${formatCents(feeCents)}`);
  for (const item of installments) if (!item.withinTolerance) issues.push(`${cot} cuota ${item.number}: reparto ${formatCents(item.amountCents)} vs contractual ${formatCents(item.contractCents)} (${formatCents(item.diffCents)})`);
  return { installments, issues, percentageSum, amountSum };
}

// ---------------------------------------------------------------------------------------------
// TC de las cuotas facturadas
// ---------------------------------------------------------------------------------------------

// TC de emisión de una cuota facturada de una OT en USD. Orden de decisión:
//   1. override explícito (019 cuota 1 = 9,80; 135 cuota 1 = 12,06);
//   2. el TC numérico de la BASE;
//   3. factura anterior al 29/06/2026 → 6,96 (TC oficial vigente hasta esa fecha);
//   4. factura posterior → importe facturado (Bs) ÷ USD de la cuota, a dos decimales.
// TC de cobro = TC de emisión (R-07): la diferencia de cambio queda en cero.
export function resolveInvoiceRate({ cot, number, baseRate, invoiceDate, invoicedBobCents, installmentUsdCents }) {
  const override = INVOICE_RATE_OVERRIDES[otKey(cot, number)];
  if (override) return { rate: override.rate, rule: "override_decidido", source: override.source };
  if (baseRate) return { rate: decimalPlain(baseRate), rule: "base", source: "T/C FECHA EMISION de la BASE" };
  if (invoiceDate && invoiceDate < RATE_CUTOFF_DATE) return { rate: OFFICIAL_RATE_BEFORE_CUTOFF, rule: "oficial_hasta_29_06_2026", source: "R-15" };
  if (!invoiceDate) throw new Error(`${cot} cuota ${number}: factura sin fecha, no se puede decidir el TC`);
  if (!invoicedBobCents || !installmentUsdCents || installmentUsdCents <= 0n) throw new Error(`${cot} cuota ${number}: faltan importes para calcular el TC`);
  const rate = (invoicedBobCents * 100n * 2n + installmentUsdCents) / (2n * installmentUsdCents); // escala 2
  return { rate: `${rate / 100n}.${String(rate % 100n).padStart(2, "0")}`, rule: "calculado_facturado_div_usd", source: "R-15: facturado ÷ USD de la cuota" };
}
const decimalPlain = (text) => { const t = String(text); return t.includes(".") ? t.replace(/0+$/, "").replace(/\.$/, "") : t; };

// CA-6: lo facturado en bolivianos debe ser USD de la cuota × TC al centavo, con la tolerancia de
// E-01 solo en 019 cuota 1.
export function checkInvoicedAmount({ cot, number, installmentUsdCents, rate, invoicedBobCents }) {
  const product = (installmentUsdCents * centsFromText(rate) + 50n) / 100n;
  const diff = product - invoicedBobCents; const tolerance = AMOUNT_TOLERANCE_CENTS[otKey(cot, number)] ?? 0n;
  return { ok: diff >= -tolerance && diff <= tolerance, productCents: product, diffCents: diff, toleranceCents: tolerance };
}

// ---------------------------------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------------------------------

// Pendiente con mes de proyección: pago acordado = día 15 de ese mes; factura = pago − plazo.
// Sin mes (E-26, v4): la facturación acordada es la del Legacy, que las reglas NO conocen (vive en la preimagen: `legacyInvoiceDate`), y la fecha de pago
// acordada se recalcula como esa facturación + el plazo de la OT en días calendario (`paymentFromInvoiceDays`; ver `paymentFromInvoice`). El pago que cargó
// el ETL no era dato del Legacy: lo calculó con 30 días hábiles (fase3-transform.mjs:211). Salvo override decidido (PROJECTION_OVERRIDES).
export function pendingDates({ cot, number, projectionMonth, paymentDays }) {
  const override = PROJECTION_OVERRIDES[otKey(cot, number)];
  const month = projectionMonth || override?.month || "";
  if (!month) return { legacyInvoiceDate: true, paymentFromInvoiceDays: paymentDays, agreedInvoiceDate: null, agreedPaymentDate: null, rule: "sin_mes_factura_legacy_mas_plazo (E-26)" };
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`mes de proyección inválido: ${month}`);
  const agreedPaymentDate = `${month}-15`;
  return { legacyInvoiceDate: false, paymentFromInvoiceDays: null, agreedPaymentDate, agreedInvoiceDate: addCalendarDays(agreedPaymentDate, -paymentDays), rule: projectionMonth ? "dia_15_menos_plazo" : `dia_15_menos_plazo (${override.source})` };
}

// E-26: pago acordado = facturación + plazo, en días calendario y UTC (la misma regla de computePaymentDate en src/lib/workOrderPaymentPlan.ts).
// Sin facturación no hay pago que calcular: devuelve null y quien llama lo informa como hallazgo.
export function paymentFromInvoice(invoiceIso, days) {
  if (!invoiceIso) return null;
  if (!Number.isInteger(days) || days <= 0) throw new Error(`plazo inválido para calcular el pago: ${days}`);
  return addCalendarDays(String(invoiceIso).slice(0, 10), days);
}

// Fechas de las cuotas ya facturadas o cobradas. Al facturar se fijan collection_invoice_date y
// collection_payment_date (= emisión + plazo en calendario); al cobrar, payment_date_actual.
// R-21: en 089 y 010 las cuotas sin fecha propia toman las de la primera fila de la OT.
export function inheritCollectionDates(otRows) {
  if (!DATE_INHERITANCE_COTS.includes(otRows[0].cot)) return otRows.map((r) => ({ ...r, inherited: false }));
  const first = otRows[0];
  return otRows.map((r) => {
    if (r.status === "Pending") return { ...r, inherited: false };
    const inheritInvoice = !r.invoice_date && first.invoice_date; const inheritPayment = !r.payment_date && first.payment_date;
    return { ...r, invoice_date: r.invoice_date || first.invoice_date, payment_date: r.payment_date || first.payment_date, inherited: Boolean(inheritInvoice || inheritPayment) };
  });
}
export function collectionDates({ status, invoiceDate, paymentDate, paymentDays }) {
  if (status === "Pending") return { collectionInvoiceDate: null, collectionPaymentDate: null, paymentDateActual: null };
  if (!invoiceDate) throw new Error("cuota facturada sin fecha de emisión");
  const result = { collectionInvoiceDate: invoiceDate, collectionPaymentDate: addCalendarDays(invoiceDate, paymentDays), paymentDateActual: null };
  if (status === "Completed") { if (!paymentDate) throw new Error("cuota cobrada sin fecha de pago"); result.paymentDateActual = paymentDate; }
  return result;
}
// Transiciones permitidas (cada una en su propio UPDATE): Pending → Invoiced → Completed.
export function transitionsTo(status) {
  return { Pending: [], Invoiced: ["Invoiced"], Completed: ["Invoiced", "Completed"] }[status] ?? (() => { throw new Error(`estado desconocido: ${status}`); })();
}
// Una pendiente cuya fecha de facturación ya pasó sigue Pending y se muestra como vencida.
export const isPastDue = (isoDate, referenceDate) => Boolean(isoDate) && isoDate < referenceDate;

// ---------------------------------------------------------------------------------------------
// Notas de cuota (CA-9) y reprogramación (R-22)
// ---------------------------------------------------------------------------------------------

// Importe en bolivianos al estilo del texto contractual: 2.625,00.
export function formatBs(cents) {
  const negative = cents < 0n; const abs = negative ? -cents : cents;
  const whole = String(abs / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, "."); return `${negative ? "-" : ""}${whole},${String(abs % 100n).padStart(2, "0")}`;
}
export const NOTE_TEXTS = Object.freeze({
  retention: (retainedCents) => `retenido Bs ${formatBs(retainedCents)} como garantía. Se paga al terminar el servicio.`,
  serviceNotFinished: "El servicio no se terminará según Contabilidad (19/11/2026).",
  scheduleShare: (share) => `Equivale a ${share} del honorario según el cronograma del contrato.`,
  scheduleUsd: "Importe según el cronograma en USD de Contabilidad (20/11/2026).",
  contractEuro: ({ contract, rate, date }) => `Contrato en ${contract}; factura en bolivianos con el T/C InforEuro del euro de ${date}: ${rate}.`,
  reschedule: "Según proyección de Contabilidad (BASE 18/11/2026).",
});
// Cuotas de 136–138 con peso distinto del contrato: la 1 es 2/13 y la 4 es 3/13; el resto 1/13 (sin nota).
const SCHEDULE_SHARE_COTS = Object.freeze({ "2026.11.136": true, "2026.11.137": true, "2026.11.138": true });
const SCHEDULE_USD_NOTE_COTS = Object.freeze({ "2026.11.135": [1, 2] });
// Notas de cuota que debe llevar una OT según CA-9 (texto ya expandido; Marcelo lo aprueba en la compuerta de la fase 75).
export function buildInstallmentNotes(cot, otRows) {
  const notes = [];
  const push = (number, kind, text, source) => notes.push({ cot, number, kind, text, source });
  for (const row of otRows) {
    const number = row.installment_destination;
    if (row.retention === 1) {
      if (!RETENTION_COTS.includes(cot)) throw new Error(`${cot} cuota ${number}: retención en una OT sin retención documentada por Contabilidad`);
      if (row.invoice_amount === "" || row.received_amount === "") throw new Error(`${cot} cuota ${number}: retención sin importe facturado o recibido`);
      push(number, "retencion", NOTE_TEXTS.retention(centsFromText(row.invoice_amount) - centsFromText(row.received_amount)), `R-18; retenido = facturado − recibido de la fila ${row.source_row}`);
    }
    if (cot === "2026.21.098" && number === 3) push(number, "servicio_no_terminara", NOTE_TEXTS.serviceNotFinished, "R-19");
    if (SCHEDULE_SHARE_COTS[cot] && (number === 1 || number === 4)) push(number, "cronograma", NOTE_TEXTS.scheduleShare(number === 1 ? "2/13" : "3/13"), "cronograma USD de Contabilidad (20/11)");
    if (SCHEDULE_USD_NOTE_COTS[cot]?.includes(number)) push(number, "cronograma_usd", NOTE_TEXTS.scheduleUsd, "cronograma USD de Contabilidad (20/11)");
    const euro = CONTRACT_CURRENCY_NOTES[cot];
    if (euro && euro.eurRates[number]) push(number, "contrato_eur", NOTE_TEXTS.contractEuro({ contract: euro.contract, ...euro.eurRates[number] }), "E-11");
  }
  return notes;
}

// R-22: candidatos a reprogramar y su disposición. Solo se reprograma una cuota PENDIENTE cuyo contrato trae una fecha CONCRETA distinta de la
// proyectada. `contractInvoiceDate` es la fecha de facturación del contrato (la de pago agregando el plazo): pasa a ser la fecha ACORDADA en la
// fase 70; la fase 80 mueve solo las fechas VIGENTES a lo que Contabilidad proyecta y registra el motivo.
export const REPROGRAMMING_CANDIDATES = Object.freeze({
  "2026.11.128|6": { sourceRow: 24, disposition: "excluida", why: "el texto dice «hasta el mes de septiembre»: no es una fecha concreta" },
  "2026.11.162|2": { sourceRow: 33, disposition: "reprogramar", contractInvoiceDate: "2026-12-21", why: "el contrato fija el 21/12/2026; Contabilidad proyecta marzo de 2027" },
  "2026.11.162|3": { sourceRow: 34, disposition: "reprogramar", contractInvoiceDate: "2027-02-19", why: "el contrato fija el 19/02/2027; Contabilidad proyecta abril de 2027" },
  "2027.11.017|1": { sourceRow: 85, disposition: "excluida", why: "la cuota ya está facturada (POR COBRAR): la reprogramación ordinaria solo existe para cuotas pendientes" },
  "2027.11.025|3": { sourceRow: 97, disposition: "excluida", why: "el texto dice «la primera semana de diciembre»: no es una fecha concreta" },
});

// ---------------------------------------------------------------------------------------------
// Agregado por OT
// ---------------------------------------------------------------------------------------------

// TC de referencia para derivar el honorario USD de una OT sin fórmula «USD × TC» (010): el de la
// primera cuota facturada SIN calcularlo (el cálculo exige el USD, que es lo que se deriva).
function derivedRateFor(otRows) {
  const first = otRows.find((r) => r.status !== "Pending" && r.invoice_date);
  if (!first) return null;
  if (first.invoice_tc) return decimalPlain(first.invoice_tc);
  return first.invoice_date < RATE_CUTOFF_DATE ? OFFICIAL_RATE_BEFORE_CUTOFF : null;
}

// Aplica todas las reglas a una OT. `schedule` = cronograma USD (solo 135 a 141).
// Devuelve el detalle por cuota y los hallazgos; no escribe nada. Los hallazgos (`issues`) son
// lo que debe aprobar o corregir Marcelo antes de generar SQL: una OT con hallazgos no se aplica.
export function buildOtRule(cot, rawRows, { schedule = null, referenceDate = null } = {}) {
  const issues = []; const otRows = inheritCollectionDates(rawRows);
  const baseCurrency = otRows[0].contract_currency; const target = targetCurrency(cot, baseCurrency);
  const days = paymentDaysFor(cot, otRows);
  const fee = contractFee(otRows, { target, derivedRate: target === "USD" ? derivedRateFor(otRows) : null });
  const fit = fitAdjustment({ standardCents: 0n, expensesCents: 0n, targetCents: fee.feeCents });
  const roundingException = fit.method === "tolerance";
  if (roundingException && !ROUNDING_EXCEPTION_COTS.includes(cot)) issues.push(`${cot}: honorario ${formatCents(fee.feeCents)} no alcanzable con ceil y no figura entre las cinco excepciones de redondeo de CA-2 (E-10)`);
  if (!roundingException && ROUNDING_EXCEPTION_COTS.includes(cot)) issues.push(`${cot}: figura entre las excepciones de redondeo de CA-2 pero su honorario sí es alcanzable (${fit.method})`);
  if (fit.diffCents < -FEE_ROUNDING_TOLERANCE_CENTS || fit.diffCents > FEE_ROUNDING_TOLERANCE_CENTS) issues.push(`${cot}: honorario alcanzable ${formatCents(fit.achievedCents)} a más de ±0,01 de la BASE ${formatCents(fee.feeCents)}`);
  const plan = planInstallments({ cot, otRows, feeCents: fee.feeCents, bobCents: fee.bobCents, planRate: fee.planRate, currency: fee.currency, schedule });
  issues.push(...plan.issues);

  const byNumber = new Map(plan.installments.map((i) => [i.number, i]));
  // 010: el importe facturado total figura en la primera fila y las demás cuotas no traen importe
  // propio. En ese caso el control de CA-6 se hace sobre el conjunto de cuotas facturadas.
  const aggregated = fee.currency === "USD" && otRows.some((r) => r.status !== "Pending" && r.invoice_amount === "");
  let aggregatedExpected = 0n; let aggregatedInvoiced = 0n;
  const rows = otRows.map((row) => {
    const number = row.installment_destination; const item = byNumber.get(number);
    const out = { cot, number, sourceRow: row.source_row, status: row.status, retention: row.retention === 1, percentage: item?.percentage ?? null, amountCents: item?.amountCents ?? null, inherited: row.inherited };
    if (row.status === "Pending") {
      out.dates = pendingDates({ cot, number, projectionMonth: row.projection_month, paymentDays: days.days });
      const candidate = REPROGRAMMING_CANDIDATES[otKey(cot, number)];
      if (candidate) {
        out.candidate = { disposition: candidate.disposition, why: candidate.why };
        if (candidate.disposition === "reprogramar") {
          if (out.dates.legacyInvoiceDate) issues.push(`${cot} cuota ${number}: candidata a reprogramar sin mes de proyección`);
          else {
            // acordada = contrato; vigente = lo que Contabilidad proyecta (día 15 del mes menos el plazo).
            out.reschedule = { currentInvoiceDate: out.dates.agreedInvoiceDate, currentPaymentDate: out.dates.agreedPaymentDate, reason: NOTE_TEXTS.reschedule };
            out.dates = { ...out.dates, agreedInvoiceDate: candidate.contractInvoiceDate, agreedPaymentDate: addCalendarDays(candidate.contractInvoiceDate, days.days), rule: "fecha_del_contrato_R-22" };
          }
        }
      }
      // «Vencida»: el día 15 del mes proyectado (pago acordado) ya pasó (025 fila 95 y 014 fila 188).
      out.pastDue = referenceDate && out.dates.agreedPaymentDate ? isPastDue(out.dates.agreedPaymentDate, referenceDate) : null;
    } else {
      const billedCandidate = REPROGRAMMING_CANDIDATES[otKey(cot, number)];
      if (billedCandidate) out.candidate = { disposition: billedCandidate.disposition, why: billedCandidate.why };
      try { out.collection = collectionDates({ status: row.status, invoiceDate: row.invoice_date, paymentDate: row.payment_date, paymentDays: days.days }); } catch (error) { issues.push(`${cot} cuota ${number}: ${error.message}`); }
      out.transitions = transitionsTo(row.status);
      if (fee.currency === "USD" && item) {
        try {
          const rate = resolveInvoiceRate({ cot, number, baseRate: row.invoice_tc, invoiceDate: row.invoice_date, invoicedBobCents: row.invoice_amount === "" ? null : centsFromText(row.invoice_amount), installmentUsdCents: item.amountCents });
          out.rate = rate;
          if (aggregated) {
            aggregatedExpected += (item.amountCents * centsFromText(rate.rate) + 50n) / 100n;
            if (row.invoice_amount !== "") aggregatedInvoiced += centsFromText(row.invoice_amount);
          } else if (row.invoice_amount !== "") {
            const check = checkInvoicedAmount({ cot, number, installmentUsdCents: item.amountCents, rate: rate.rate, invoicedBobCents: centsFromText(row.invoice_amount) });
            out.rateCheck = check;
            if (!check.ok) issues.push(`${cot} cuota ${number}: USD ${formatCents(item.amountCents)} × TC ${rate.rate} = Bs ${formatCents(check.productCents)} y la BASE facturó Bs ${row.invoice_amount} (dif. ${formatCents(check.diffCents)})`);
          }
        } catch (error) { issues.push(error.message); }
      }
    }
    return out;
  });
  if (aggregated && aggregatedExpected !== aggregatedInvoiced) {
    issues.push(`${cot}: facturado total Bs ${formatCents(aggregatedInvoiced)} y USD de las cuotas facturadas × TC = Bs ${formatCents(aggregatedExpected)} (control agregado)`);
  }
  const count = (status) => otRows.filter((r) => r.status === status).length;
  let notes = [];
  try { notes = buildInstallmentNotes(cot, otRows); } catch (error) { issues.push(error.message); }
  return {
    cot, baseCurrency, targetCurrency: target, fee, fit, roundingException, days, plan, rows, notes, issues, usesSchedule: Boolean(schedule),
    counts: { total: otRows.length, pending: count("Pending"), invoiced: count("Invoiced"), completed: count("Completed"), retention: otRows.filter((r) => r.retention === 1).length, pendingWithoutMonth: rows.filter((r) => r.dates?.legacyInvoiceDate).length },
  };
}

export function buildOtRules(rows, { schedules = new Map(), referenceDate = null } = {}) {
  const result = [];
  for (const [cot, otRows] of groupByOt(rows)) result.push(buildOtRule(cot, otRows, { schedule: schedules.get(cot) ?? null, referenceDate }));
  return result;
}

// Fila plana por OT para el CSV congelado de reglas (`reglas_por_ot_v4.csv`; v1 a v3 son historia).
export const RULES_CSV_COLUMNS = Object.freeze(["cot", "base_currency", "target_currency", "currency_decision", "fee_target", "fee_source", "plan_rate", "fee_method", "fee_reachable_total", "fee_diff_cents", "fee_rounding_exception", "budget_reexpression", "payment_days", "payment_days_rule", "installments", "pending", "invoiced", "completed", "retention", "pending_without_month", "pending_without_month_dates", "percentage_sum", "uses_usd_schedule", "issues", "notes"]);
function reexpressionLabel(rule) {
  const reexpress = BUDGET_REEXPRESSION_RATES[rule.cot];
  if (reexpress) return `USD->BOB@${reexpress.rate} (E-11)`;
  return BOB_TO_USD.includes(rule.cot) ? "BOB->USD@legacy" : "";
}
export function otRuleToCsvRow(rule) {
  const noMonthNumbers = rule.rows.filter((r) => r.dates?.legacyInvoiceDate).map((r) => r.number);
  const decision = BOB_TO_USD.includes(rule.cot) ? "BOB->USD" : USD_TO_BOB.includes(rule.cot) ? "USD->BOB" : STAY_BOB.includes(rule.cot) ? "se_queda_BOB" : "segun_BASE";
  return {
    cot: rule.cot, base_currency: rule.baseCurrency, target_currency: rule.targetCurrency, currency_decision: decision,
    fee_target: formatCents(rule.fee.feeCents), fee_source: rule.fee.source, plan_rate: rule.fee.planRate ?? "",
    fee_method: rule.fit.method, fee_reachable_total: formatCents(rule.fit.achievedCents), fee_diff_cents: String(rule.fit.diffCents),
    fee_rounding_exception: rule.roundingException ? "1" : "0", budget_reexpression: reexpressionLabel(rule),
    payment_days: String(rule.days.days), payment_days_rule: rule.days.rule,
    installments: String(rule.counts.total), pending: String(rule.counts.pending), invoiced: String(rule.counts.invoiced), completed: String(rule.counts.completed), retention: String(rule.counts.retention), pending_without_month: String(rule.counts.pendingWithoutMonth),
    // v4 (E-26): qué se hace con las fechas de las pendientes sin mes (la facturación del Legacy no cambia; el pago acordado = facturación + plazo en calendario). Entra en el SHA.
    pending_without_month_dates: noMonthNumbers.length ? `cuotas ${noMonthNumbers.join(", ")}: facturación = la del Legacy; pago acordado = facturación + ${rule.days.days} días calendario (E-26)` : "",
    percentage_sum: `${rule.plan.percentageSum / 1000000n}.${String(rule.plan.percentageSum % 1000000n).padStart(6, "0")}`,
    uses_usd_schedule: rule.usesSchedule ? "1" : "0",
    issues: rule.issues.join(" | "),
    // v3 (E-20): los textos de las notas ya expandidos entran en el CSV de reglas y, por tanto, en su SHA (en v1 y v2 ningún SHA los cubría).
    notes: rule.notes.map((n) => `cuota ${n.number} · ${n.kind}: ${n.text}`).join(" | "),
  };
}

// ---------------------------------------------------------------------------------------------
// Criticidad
// ---------------------------------------------------------------------------------------------

// Nivel de una OT según lo que cambia (decisiones.md §4.2). El nivel de la OT es el MÁXIMO de
// todos sus cambios; solo una coincidencia real (nivel 0) recibe cero escrituras.
//   changes: { fee, structure, currency, rate, manager, payment_days, dates }  (booleanos)
//   billedCount: cuotas facturadas o cobradas en la BASE
//   4  cambio de fondo con cuotas facturadas/cobradas, o caso especial
//   3  cambio de fondo sin nada facturado
//   2  solo cobranza real (marcar facturadas/cobradas)
//   1  solo plazo o fechas de pendientes
//   0  sin cambios: se verifica y se registra «sin cambios»
export function classifyCriticality({ cot, changes, billedCount }) {
  const substantive = Boolean(changes.fee || changes.structure || changes.currency || changes.rate || changes.manager);
  if (LEVEL4_COTS.includes(cot)) return { level: 4, reason: "caso especial" };
  if (substantive) return billedCount > 0 ? { level: 4, reason: "cambio de fondo con cuotas facturadas o cobradas" } : { level: 3, reason: "cambio de fondo sin nada facturado" };
  if (billedCount > 0) return { level: 2, reason: "cobranza real sin cambio de monto" };
  if (changes.payment_days || changes.dates) return { level: 1, reason: "solo plazo o fechas de pendientes" };
  return { level: 0, reason: "sin cambios" };
}
