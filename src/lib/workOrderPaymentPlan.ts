import type { ExchangeRateMode, InstallmentCalendarState, PaymentInstallmentInput, PaymentInstallmentStatus, PaymentPlanInput } from '@/types/workOrderPaymentPlan';
import { percentageCents, scaled } from './paymentMath.mjs';

// Returns an array of `count` percentages that sum exactly to `total` (default 100.00,
// 2 decimal places). The last row absorbs the rounding remainder. `total` lets callers
// redistribute only the REMAINING percentage when some rows are excluded (0722-156b
// review iteracion 2 #3: cuotas ya facturadas no participan de la redistribucion).
export function distributePercentages(count: number, total: number = 100): number[] {
  if (count <= 0) return [];
  const base = Math.floor((total / count) * 100) / 100;
  const result = Array(count).fill(base);
  const remainder = parseFloat((total - base * count).toFixed(2));
  result[count - 1] = parseFloat((base + remainder).toFixed(2));
  return result;
}

// Computes the installment amount from percentage and the total fee (honorario c/IVA).
export function computeAmount(percentage: number, feeWithTax: number): number {
  return Number(percentageCents(scaled(feeWithTax.toFixed(2), 2), percentage.toFixed(6))) / 100;
}

// Repartir en moneda de la OT; las filas congeladas conservan su importe. Una
// residuo legítimo de la última cuota se conserva si ya está congelado.
// null indica que no se puede conciliar sin modificar una cuota congelada.
export function allocateInstallmentAmounts(
  rows: PaymentInstallmentInput[], total: number, woCurrency: string, rate: number | null | undefined,
): PaymentInstallmentInput[] | null {
  const totalCents = scaled(total.toFixed(2), 2);
  const result = rows.map((row) => ({ ...row }));
  const pending = result.map((row, index) => row.status === 'Pending' ? index : -1).filter((index) => index >= 0);
  if (!result.length) return result;
  const baseAmounts = result.map((row) => percentageCents(totalCents, row.percentage.toFixed(6)));
  const pctSum = result.reduce((sum, row) => sum + scaled(row.percentage.toFixed(6), 6), 0n);
  if (pctSum >= 99990000n && pctSum <= 100010000n) {
    const residual = totalCents - baseAmounts.reduce((sum, amount) => sum + amount, 0n);
    const last = result.length - 1;
    const finalRow = result[last];
    const canonicalLast = baseAmounts[last] + residual;
    // ETL asigna el residuo a la última fila. Si ya está facturada y coincide
    // en su moneda con ese importe, reconocerlo sin convertirla de regreso.
    const canonicalConverted = canonicalLast >= 0n && finalRow.status !== 'Pending'
      ? convertAmount(Number(canonicalLast) / 100, woCurrency, finalRow.currency ?? woCurrency, rate)
      : null;
    const frozenHasResidual = finalRow.amount != null && canonicalConverted != null &&
      scaled(finalRow.amount.toFixed(2), 2) === scaled(canonicalConverted.toFixed(2), 2);
    const target = frozenHasResidual || !pending.length ? last : pending[pending.length - 1];
    baseAmounts[target] += residual;
    if (baseAmounts[target] < 0n) return null;
  }
  for (let index = 0; index < result.length; index++) {
    const row = result[index];
    if (row.status === 'Pending') continue;
    if (row.amount == null) return null;
    // La conversión inversa pierde centavos. Comparar en la moneda persistida
    // con el mismo TC del plan utilizado para calcular la cuota.
    const expected = convertAmount(Number(baseAmounts[index]) / 100, woCurrency, row.currency ?? woCurrency, rate);
    if (expected == null || scaled(expected.toFixed(2), 2) !== scaled(row.amount.toFixed(2), 2)) return null;
  }
  for (const index of pending) {
    const row = result[index];
    const converted = convertAmount(Number(baseAmounts[index]) / 100, woCurrency, row.currency ?? woCurrency, rate);
    if (converted == null) return null;
    row.amount = converted;
  }
  return result;
}

/**
 * Cobranzas Fase 6 (decisión Q29, UI resuelta el 2026-10-20): el monto de una cuota EN SU
 * MONEDA.
 *
 * El honorario está en la moneda de la OT, así que `porcentaje × honorario` da un número en
 * esa moneda. Cuando la cuota se cobra en otra, el cliente paga **el mismo valor convertido**,
 * no un monto distinto: por eso se aplica el tipo de cambio del plan y el porcentaje sigue
 * significando lo que dice. Sin esto, pasar una cuota a bolivianos dejaba el número de dólares
 * con una etiqueta de bolivianos al lado.
 *
 * Solo se convierte entre la moneda de la OT y Bs, que es el único caso que la pantalla ofrece.
 * Sin tipo de cambio no hay conversión posible, así que devuelve el monto sin tocar.
 */
/**
 * Pasa un monto de una moneda a otra con el TC del plan (bolivianos por unidad de la moneda de
 * la OT). Sólo entre Bs y otra moneda: es el único cruce que la pantalla ofrece, y entre dos
 * monedas extranjeras no hay TC del plan que sirva.
 *
 * Devuelve `null` cuando no se puede convertir —falta el TC, o el cruce no pasa por Bs— para
 * que quien llama lo rechace en vez de guardar el mismo número con otra etiqueta, que es
 * exactamente el error que esto evita.
 */
export function convertAmount(
  amount: number,
  from: string,
  to: string,
  bobPerUnit: number | null | undefined,
): number | null {
  if (from === to) return amount;
  if (!bobPerUnit || bobPerUnit <= 0) return null;
  if (to === "BOB") return parseFloat((amount * bobPerUnit).toFixed(2));
  if (from === "BOB") return parseFloat((amount / bobPerUnit).toFixed(2));
  return null;
}

export function computeAmountInCurrency(
  percentage: number,
  feeWithTax: number,
  rowCurrency: string,
  woCurrency: string,
  planRate: number | null | undefined,
): number {
  const base = computeAmount(percentage, feeWithTax);
  if (rowCurrency === woCurrency) return base;
  if (!planRate || planRate <= 0) return base;
  // El TC del plan son bolivianos por unidad de la moneda de la OT.
  const converted = rowCurrency === "BOB" ? base * planRate : base / planRate;
  return parseFloat(converted.toFixed(2));
}

// Fecha de pago = fecha de facturación (YYYY-MM-DD) + `paymentDays` días CALENDARIO.
// Decisión E-07 (20/11/2026, diseño B del ajuste contractual de Pelaez): el plazo contractual
// se cuenta en días calendario, sin saltar fines de semana ni feriados. Antes contaba días
// hábiles; el cambio solo afecta cálculos futuros, las fechas ya guardadas no se recalculan.
// Se suma en UTC sobre la fecha ISO para que el resultado no dependa de la zona del navegador
// ni del horario de verano. Devuelve null si no hay fecha de facturación; un plazo <= 0 (o no
// numérico) deja la misma fecha.
export function computePaymentDate(invoiceDate: string | null, paymentDays: number): string | null {
  if (!invoiceDate) return null;
  const days = Number.isFinite(paymentDays) && paymentDays > 0 ? Math.ceil(paymentDays) : 0;
  const result = new Date(`${invoiceDate}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

// Today's date (YYYY-MM-DD) in Bolivia. The DB equivalent is public.fund_today().
export function todayInLaPaz(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/La_Paz" }).format(new Date());
}

// Whole days between two YYYY-MM-DD dates (b - a). Parsed at midnight UTC so the result is
// a pure date difference, never shifted by the viewer's timezone or by DST.
function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;
}

// Cobranzas Fase 1 (issue #352 / 0923-206) — REGLA UNICA de la condición de calendario.
// Espejo exacto de public.installment_calendar_state(...) en la base, con los mismos casos
// de prueba; si una cambia, la otra también.
//
// Reemplaza a los CINCO criterios de mora que convivían antes, ninguno de los cuales miraba
// la fecha de vencimiento real: getEffectiveInstallmentStatus (pantalla),
// isPaymentDueSoonOrOverdue (indicador de la pestaña), detectOverdue (muerta), el contador
// de avisos y los dashboards. Decisión del operador (Q4): la mora se cuenta desde la fecha
// de facturación REAL más los días de pago pactados. Antes de facturar NO hay mora, como
// mucho "facturación atrasada".
export function installmentCalendarState(
  status: PaymentInstallmentStatus,
  invoiceDate: string | null,
  paymentDueDate: string | null,
  today: string,
  windowDays = 7,
): InstallmentCalendarState {
  if (status === 'Completed') return 'closed';
  // La mora MANUAL (Invoiced -> Overdue, que el operador decidió mantener en Q3) es mora
  // aunque su vencimiento no haya pasado.
  if (status === 'Overdue') return 'overdue';

  if (status === 'Invoiced') {
    if (!paymentDueDate) return 'on_track';
    if (today > paymentDueDate) return 'overdue';
    return daysBetween(today, paymentDueDate) <= windowDays ? 'payment_due_soon' : 'on_track';
  }

  // Pending: su fecha relevante es la de FACTURACIÓN, no la de pago.
  if (!invoiceDate) return 'on_track';
  if (today > invoiceDate) return 'billing_late';
  return daysBetween(today, invoiceDate) <= windowDays ? 'billing_due_soon' : 'on_track';
}

// Fecha de facturación vigente: la reprogramada si la hubo, si no la del contrato.
export function currentInvoiceDate(installment: PaymentInstallmentInput): string | null {
  return installment.current_invoice_date ?? installment.agreed_invoice_date;
}

// Vencimiento vigente: la fecha de facturación REAL + los días de pago (calendario) del plan. El fallback
// a la pactada es defensivo — una cuota facturada sin collection_payment_date es una anomalía
// (invoice_installment() siempre la exige) y dejarla sin fecha la volvería permanentemente
// "en plazo", escondiendo mora real.
export function currentDueDate(installment: PaymentInstallmentInput): string | null {
  return installment.collection_payment_date ?? installment.agreed_payment_date;
}

export function getInstallmentCalendarState(
  installment: PaymentInstallmentInput,
  today: string = todayInLaPaz(),
  windowDays = 7,
): InstallmentCalendarState {
  return installmentCalendarState(
    installment.status,
    currentInvoiceDate(installment),
    currentDueDate(installment),
    today,
    windowDays,
  );
}

// Lo que la fila necesita para pintarse: la etapa persistida, la condición de calendario y,
// cuando hay mora, de cuál de las dos se trata. La pantalla muestra UN SOLO chip "En mora"
// para los dos casos (decisión del operador Q2: priorizar la claridad) y aclara en el
// tooltip si fue marcada a mano o la decidió la fecha.
export function getInstallmentDisplay(
  installment: PaymentInstallmentInput,
  today: string = todayInLaPaz(),
  windowDays = 7,
): {
  stage: PaymentInstallmentStatus;
  calendar: InstallmentCalendarState;
  isOverdue: boolean;
  overdueKind: 'manual' | 'payment' | null;
} {
  const calendar = getInstallmentCalendarState(installment, today, windowDays);
  const isOverdue = calendar === 'overdue';
  return {
    stage: installment.status,
    calendar,
    isOverdue,
    overdueKind: isOverdue ? (installment.status === 'Overdue' ? 'manual' : 'payment') : null,
  };
}

// Banner "hay cuotas por facturar pronto" de la sección: una cuota todavía sin facturar cuya
// fecha de facturación VIGENTE cae dentro de la ventana. Antes miraba `agreed_invoice_date`,
// así que una cuota reprogramada seguía avisando en su fecha original.
export function isAlertDue(installment: PaymentInstallmentInput, windowDays = 7): boolean {
  return getInstallmentCalendarState(installment, todayInLaPaz(), windowDays) === 'billing_due_soon';
}

// Billing indicator (0817-176 §Indicadores, review iteración 2 #1/#2) for a
// fully-approved Work Order's Payment tab:
// - "unconfigured": no installments at all, or none of them ever got an agreed PAYMENT
//   date — the plan's completeness hint in Draft is a non-blocking suggestion (plan_v2.md
//   Open Question #2), so an OT can reach full approval with its payment plan never
//   filled in. Surfacing that as "on track" (green) would be misleading.
// - "complete": every installment is Collected (Completed) AND their percentages sum to
//   ~100% → rendered as the green check ✓ like the other tabs (collection closed 100%
//   of the fee, not just of the recorded rows).
// - "red" (☼): alguna cuota está en riesgo — en mora, por vencer, o con la facturación
//   atrasada. Cobranzas Fase 1 (Q4): la decide la regla única installmentCalendarState, no
//   una comparación propia contra `agreed_payment_date`. Dos cambios reales frente al
//   criterio anterior: una cuota todavía Pendiente con la fecha de PAGO pactada ya pasada
//   dejó de contar como riesgo de cobro (nunca se facturó: ahora cuenta como facturación
//   atrasada, que también pinta rojo), y una cuota facturada tarde se mide contra su
//   vencimiento real.
// - "green" (☼): otherwise — approved and in progress with no payment at risk.
export function computeBillingIndicator(
  installments: PaymentInstallmentInput[],
  today: string = todayInLaPaz(),
): 'red' | 'green' | 'complete' | 'unconfigured' {
  if (installments.length === 0) return 'unconfigured';
  if (installments.every((i) => i.status === 'Completed')) {
    const pctSum = installments.reduce((sum, i) => sum + i.percentage, 0);
    if (Math.abs(pctSum - 100) <= 0.01) return 'complete';
  } else if (!installments.some((i) => !!i.agreed_payment_date)) {
    return 'unconfigured';
  }
  const atRisk: InstallmentCalendarState[] = ['overdue', 'payment_due_soon', 'billing_late', 'billing_due_soon'];
  const hasPaymentAtRisk = installments.some((installment) =>
    atRisk.includes(getInstallmentCalendarState(installment, today, 7)),
  );
  return hasPaymentAtRisk ? 'red' : 'green';
}

// 0722-156b (Fase 2): freeze windows for the two per-installment exchange rate
// snapshots, based ONLY on the persisted `status` column — never on
// getEffectiveInstallmentStatus's screen-only Overdue. A persisted 'Overdue' can only
// be reached from 'Invoiced' (see STATUS_TRANSITIONS in WorkOrderPaymentPlanSection),
// so "status left Pending" and "was ever Invoiced" are equivalent here.
export function isInvoiceRateEditable(status: PaymentInstallmentStatus): boolean {
  return status === 'Pending';
}

// "Not yet frozen for writes" — the broad not-Completed window used by the modo Fijo
// resync (applyExchangeRateMode) and mirrored by the DB freeze trigger's unconditional
// payment_exchange_rate guard. Deliberately NOT the same as the modo Variable capture
// window below: Fijo's resync must still reach a Pending cuota (during Draft, every
// cuota IS Pending — see isPaymentRateCaptureEditable for why Pending is excluded there).
export function isPaymentRateEditable(status: PaymentInstallmentStatus): boolean {
  return status !== 'Completed';
}

// Modo Variable UI capture window — MUST FIX 0722-156b review iteracion 1 #1: a payment
// rate is an independent per-cuota capture only from the moment the cuota is actually
// invoiced onward (Decision #4: "editable durante todo el tramo posterior a la
// facturacion... hasta Completed"), never while still Pending (nothing has been billed
// yet). Distinct from isPaymentRateEditable, which stays broader on purpose for the
// modo Fijo resync above.
export function isPaymentRateCaptureEditable(status: PaymentInstallmentStatus): boolean {
  return status === 'Invoiced' || status === 'Overdue';
}

// Decimal exacto de un number: su representacion mas corta, que es la que llego de la base.
// Multiplicar en binario pierde los empates (531.75 * 11.74 daba 6242.74 en vez de 6242.75).
function toExactDecimal(value: number): { digits: bigint; scale: number } {
  const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
  const negative = mantissa.startsWith("-");
  const [int, frac = ""] = mantissa.replace("-", "").split(".");
  let digits = BigInt(int + frac);
  let scale = frac.length - Number(exponent);
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { digits: negative ? -digits : digits, scale };
}

/** Suma sin ruido binario (0.35 - 0.1 = 0.25). Un valor no finito da NaN, como la suma normal. */
export function sumDecimals(values: readonly number[]): number {
  if (values.some((v) => !Number.isFinite(v))) return NaN;
  const parts = values.map(toExactDecimal);
  const scale = Math.max(0, ...parts.map((p) => p.scale));
  const total = parts.reduce((acc, p) => acc + p.digits * 10n ** BigInt(scale - p.scale), 0n);
  return Number(`${total}e-${scale}`);
}

// Derived amount shown in Bs next to a cuota's invoice/payment cell — never persisted
// (plan_v2.md Proposed Fix §3): `amount` (original currency) × the applicable TC.
// Redondeo identico a round(amount * rate, 2) de PostgreSQL: mitad, alejandose de cero.
export function computeConvertedAmount(amount: number | null, rate: number | null): number | null {
  if (amount == null || rate == null) return null;
  if (!Number.isFinite(amount) || !Number.isFinite(rate) || rate <= 0) return null;
  const a = toExactDecimal(amount);
  const r = toExactDecimal(rate);
  const product = a.digits * r.digits;
  const scale = a.scale + r.scale;
  const magnitude = product < 0n ? -product : product;
  let cents: bigint;
  if (scale <= 2) {
    cents = magnitude * 10n ** BigInt(2 - scale);
  } else {
    const divisor = 10n ** BigInt(scale - 2);
    cents = (magnitude * 2n + divisor) / (2n * divisor);
  }
  return Number(product < 0n ? -cents : cents) / 100;
}

// MUST FIX 0722-156b review iteracion 3 #4: invoice_exchange_rate/payment_exchange_rate
// (modo Variable) se guardan directo en su propio onBlur (Amendment 2026-09-07), sin pasar
// por el flujo de "Guardar" de pagina -- son autonomos, no parte del "resto" del plan. Si
// el guard que bloquea ese guardado directo cuando "el resto del plan tiene cambios sin
// guardar" compara el array de cuotas completo, el propio cambio que el usuario esta
// tipeando ya se refleja ahi (via onInstallmentsChange) antes de que el blur dispare el
// guard, y el campo termina bloqueando su propio guardado. Comparar ignorando estos 2
// campos evita ese autobloqueo, sin dejar de detectar cambios reales pendientes en el
// resto de la fila (porcentaje, fechas via el batch, etc.).
// 1028-214: lo mismo con la fecha de la cotizacion de cada TC, que viaja en el mismo
// guardado directo. Sin excluirlas, traer el TC de una fecha marcaba el plan como sucio.
function withoutSelfSavingRateFields(
  inst: PaymentInstallmentInput,
): Omit<
  PaymentInstallmentInput,
  'invoice_exchange_rate' | 'payment_exchange_rate' | 'invoice_exchange_rate_date' | 'payment_exchange_rate_date'
> {
  const {
    invoice_exchange_rate,
    payment_exchange_rate,
    invoice_exchange_rate_date,
    payment_exchange_rate_date,
    ...rest
  } = inst;
  return rest;
}

export function isPaymentPlanRestDirty(
  installments: PaymentInstallmentInput[],
  originalInstallments: PaymentInstallmentInput[],
  plan: PaymentPlanInput | null,
  originalPlan: PaymentPlanInput | null,
): boolean {
  return (
    JSON.stringify(installments.map(withoutSelfSavingRateFields)) !==
      JSON.stringify(originalInstallments.map(withoutSelfSavingRateFields)) ||
    JSON.stringify(plan) !== JSON.stringify(originalPlan)
  );
}

// Modo Fijo: el TC de creacion del plan se aplica tal cual a las 2 columnas de TC de
// TODAS las cuotas AUN EDITABLES (por estado persistido); una cuota ya congelada
// conserva su valor guardado sin cambios, para que el UPDATE sincronizado sea un no-op
// para el trigger de freeze (nunca reintenta reescribir un TC ya congelado con un valor
// distinto). Modo Variable: cada cuota mantiene su captura independiente, sin cambios.
export function applyExchangeRateMode(
  mode: ExchangeRateMode,
  planExchangeRate: number | null,
  installments: PaymentInstallmentInput[],
): PaymentInstallmentInput[] {
  if (mode !== 'fijo') return installments;
  // 1028-214: el TC del plan no sale de ninguna cotización. Donde se reemplaza el TC, se borra
  // también la fecha de cotización que traía la cuota (igual que el resincronizado de la base,
  // wo_payment_plan_sync_fixed_installments); donde el TC queda congelado, la fecha también.
  return installments.map((inst) => {
    const invoiceEditable = isInvoiceRateEditable(inst.status);
    const paymentEditable = isPaymentRateEditable(inst.status);
    return {
      ...inst,
      invoice_exchange_rate: invoiceEditable ? planExchangeRate : inst.invoice_exchange_rate,
      payment_exchange_rate: paymentEditable ? planExchangeRate : inst.payment_exchange_rate,
      invoice_exchange_rate_date: invoiceEditable ? null : inst.invoice_exchange_rate_date,
      payment_exchange_rate_date: paymentEditable ? null : inst.payment_exchange_rate_date,
    };
  });
}

/**
 * Motivo que guardan reschedule_installment / record_installment_confirmation cuando el gerente
 * confirma una cuota con la fecha de facturacion vencida (la reprograman solas). Es texto del sistema,
 * no del usuario: se guarda en castellano (asi sale en correos y avisos) y la pantalla lo traduce.
 * Debe coincidir con el literal de las dos funciones SQL.
 */
export const AUTO_REASON_PAST_DATE = "Fecha de facturación vencida al confirmar";

/** Clave i18n del motivo si es uno automatico; null si lo escribio una persona. */
export function autoReasonKey(reason: string | null | undefined): string | null {
  return reason?.trim() === AUTO_REASON_PAST_DATE ? "workOrders.paymentPlan.reasonPastDateAuto" : null;
}
