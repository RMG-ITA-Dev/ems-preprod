/**
 * Solicitud de Facturacion (docs/plan-solicitud-facturacion.md).
 *
 * El gerente confirma la cuota con el cliente y manda a Cobranzas los datos para facturar. La
 * foto (contactos, razon social, NIT, importes, TC) la arma el servidor: la pantalla solo la
 * muestra (preview_billing_request) y manda la glosa y la fecha del TC (submit_billing_request).
 */

export type BillingRequestStatus = "enviada" | "devuelta" | "retirada" | "facturada";

export interface BillingRequestContact {
  name: string | null;
  email: string | null;
}

/** Lo que el servidor toma de la base al enviar: igual en la vista previa y en la fila guardada. */
export interface BillingRequestSnapshot {
  installment_id: string;
  wo_id: string;
  version: number;
  contacts: BillingRequestContact[];
  cc_contacts: BillingRequestContact[];
  business_name: string | null;
  nit: string | null;
  engagement_code: string | null;
  service_name: string | null;
  manager_name: string | null;
  fiscal_close_date: string | null;
  installment_number: number;
  installment_count: number;
  percentage: number;
  currency: "BOB" | "USD" | "USDT";
  amount: number;
  /** NULL si el plan mezcla monedas: sumarlas no tendria sentido. */
  wo_total: number | null;
  /** Solo en cuotas USD. `rate_date` es la fecha DE LA COTIZACION (un domingo trae la del viernes). */
  exchange_rate: number | null;
  rate_date: string | null;
  amount_bob: number | null;
  payment_days: number;
}

export interface BillingRequestPreview extends BillingRequestSnapshot {
  /** La glosa del ultimo envio de esta cuota o, si no hay, de otra cuota de la misma OT. */
  last_glosa: string | null;
  last_glosa_source: "installment" | "work_order" | null;
}

interface StaffName {
  first_name: string | null;
  last_name: string | null;
}

export interface BillingRequest extends BillingRequestSnapshot {
  request_id: string;
  status: BillingRequestStatus;
  glosa: string;
  sent_by: string | null;
  sent_at: string;
  closed_by: string | null;
  closed_at: string | null;
  close_reason: string | null;
  sender?: StaffName | null;
  closer?: StaffName | null;
}

/** Mismo limite que el CHECK de la tabla. */
export const GLOSA_MAX_LENGTH = 4000;

export function staffName(s: StaffName | null | undefined): string {
  return [s?.first_name, s?.last_name].filter(Boolean).join(" ");
}

/** Las solicitudes de una cuota, de la mas reciente a la mas vieja. */
export function requestsForInstallment(
  requests: BillingRequest[] | undefined,
  installmentId: string | null | undefined,
): BillingRequest[] {
  if (!installmentId) return [];
  return (requests ?? [])
    .filter((r) => r.installment_id === installmentId)
    .sort((a, b) => b.version - a.version);
}

/** El ultimo envio de la cuota: es el que decide el chip y las acciones de la fila. */
export function latestRequestForInstallment(
  requests: BillingRequest[] | undefined,
  installmentId: string | null | undefined,
): BillingRequest | null {
  return requestsForInstallment(requests, installmentId)[0] ?? null;
}

// La glosa va a la factura, que se emite en espanol: la sugerencia no se traduce con la interfaz.
const ORDINALES = [
  "primera", "segunda", "tercera", "cuarta", "quinta",
  "sexta", "séptima", "octava", "novena", "décima",
];
const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

export function ordinalCuota(n: number): string {
  return ORDINALES[n - 1] ?? `${n}.ª`;
}

/** "2026-12-31" -> "31 de diciembre de 2026". */
export function fechaLarga(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} de ${MESES[m - 1]} de ${y}`;
}

/** 33.333333 -> "33,33"; 50 -> "50". */
export function porcentajeCorto(p: number): string {
  return Number(p).toLocaleString("es-BO", { maximumFractionDigits: 2 });
}

/**
 * La sugerencia de glosa (plan §4.4). Los importes y el TC NO van aca: viven en los datos
 * informativos, que se recalculan al cambiar la fecha del TC.
 */
export function suggestedGlosa(
  s: Pick<BillingRequestSnapshot, "service_name" | "fiscal_close_date" | "installment_number" | "percentage">,
): string {
  const servicio = s.service_name?.trim() || "…";
  const cierre = s.fiscal_close_date ? ` al ${fechaLarga(s.fiscal_close_date)}` : "";
  return (
    `Honorarios profesionales por el servicio de ${servicio}${cierre}.\n\n` +
    `Corresponde a: ${ordinalCuota(s.installment_number)} cuota (${porcentajeCorto(s.percentage)}%).`
  );
}

const CORRESPONDE_A = /^Corresponde a:.*$/m;

/**
 * Con que glosa abre el modal: la del envio anterior si hay, si no la sugerencia. Si la anterior
 * es de OTRA cuota de la OT, su linea "Corresponde a: ..." hablaria de esa cuota (Neil lo vio en
 * Test: la cuota 2 abria con "primera cuota"); se reescribe con la de esta. El resto del texto,
 * que el gerente pudo haber redactado a mano, se respeta.
 */
export function initialGlosa(p: BillingRequestPreview): string {
  if (!p.last_glosa) return suggestedGlosa(p);
  if (p.last_glosa_source !== "work_order" || !CORRESPONDE_A.test(p.last_glosa)) return p.last_glosa;
  return p.last_glosa.replace(
    CORRESPONDE_A,
    `Corresponde a: ${ordinalCuota(p.installment_number)} cuota (${porcentajeCorto(p.percentage)}%).`,
  );
}

/**
 * Los errores de las RPC de la solicitud, como clave de traduccion. null = no es de la solicitud
 * (lo resuelve el manejador general del plan de pagos).
 */
const ERROR_KEYS: Array<[string, string]> = [
  ["BILLING_REQUEST_FORBIDDEN", "workOrders.billingRequest.errorForbidden"],
  ["BILLING_REQUEST_OPEN", "workOrders.billingRequest.errorOpen"],
  ["BILLING_REQUEST_NOT_OPEN", "workOrders.billingRequest.errorNotOpen"],
  ["BILLING_REQUEST_GLOSA_REQUIRED", "workOrders.billingRequest.errorGlosaRequired"],
  ["BILLING_REQUEST_GLOSA_TOO_LONG", "workOrders.billingRequest.errorGlosaTooLong"],
  ["BILLING_REQUEST_NOT_APPLICABLE", "workOrders.billingRequest.errorNotApplicable"],
  ["BILLING_REQUEST_REQUIRED", "workOrders.billingRequest.errorRequired"],
  ["BILLING_REQUEST_REASON_REQUIRED", "workOrders.billingRequest.errorReasonRequired"],
  // Facturar sin solicitud del gerente (docs/plan-facturar-sin-solicitud.md).
  ["BILLING_WITHOUT_REQUEST_FORBIDDEN", "workOrders.billingRequest.errorWithoutRequestForbidden"],
  ["BILLING_WITHOUT_REQUEST_REASON_REQUIRED", "workOrders.billingRequest.errorWithoutRequestReasonRequired"],
  ["BILLING_WITHOUT_REQUEST_REASON_TOO_LONG", "workOrders.billingRequest.errorWithoutRequestReasonTooLong"],
  ["BILLING_WITHOUT_REQUEST_NOT_APPLICABLE", "workOrders.billingRequest.errorWithoutRequestNotApplicable"],
];

export function billingRequestErrorKey(message: string): string | null {
  // Token exacto seguido de ":" (asi lo levantan las RPC): BILLING_REQUEST_REQUIRED no debe
  // confundirse con BILLING_REQUEST_REASON_REQUIRED ni con BILLING_REQUEST_GLOSA_REQUIRED.
  for (const [token, key] of ERROR_KEYS) {
    if (message.includes(`${token}:`) || message === token) return key;
  }
  return null;
}
