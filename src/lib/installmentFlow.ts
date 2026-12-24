import type {
  InstallmentCalendarState,
  PaymentInstallmentStatus,
} from "@/types/workOrderPaymentPlan";
import type { BillingRequestStatus } from "@/lib/billingRequest";

// Recorrido de una cuota de honorarios, para la franja que va debajo de cada fila del plan de
// pagos: en que etapa esta y a quien le toca moverla. Es solo lectura de lo que ya hay (estado,
// confirmacion, ultima solicitud); no decide permisos: los botones siguen saliendo de las mismas
// reglas de antes y el servidor valida igual.

export type FlowStepKey = "confirm" | "request" | "invoice" | "collect";
/** done = hecho; current = en esta etapa; warn = en esta etapa con un problema (devuelta, no
 *  confirma); skip = no aplica (cuota exenta u OT sin aprobar); todo = todavia no. */
export type FlowStepState = "done" | "current" | "warn" | "skip" | "todo";
export type FlowOwner = "manager" | "collections" | "none";

/** Lo que hay que hacer ahora. La clave va a i18n `workOrders.paymentPlan.flow.next_<clave>`. */
export type FlowNext =
  | "wait_window" // falta para la fecha: se confirma con el cliente desde 7 dias antes
  | "confirm" // confirmar con el cliente (y, si aplica, pedir la facturacion)
  | "reconfirm" // el cliente no confirmo: confirmar la fecha nueva
  | "request" // confirmada sin solicitud (o retirada): enviar la solicitud
  | "fix_request" // devuelta por Cobranzas: corregir y reenviar
  | "invoice" // solicitud enviada (o cuota sin solicitud confirmada): facturar
  | "collect" // facturada: cobrar
  | "collect_overdue" // en mora: cobrar
  | "done"; // cobrada

export interface FlowStep {
  key: FlowStepKey;
  state: FlowStepState;
}

export interface InstallmentFlow {
  steps: FlowStep[];
  owner: FlowOwner;
  next: FlowNext;
}

export interface InstallmentFlowInput {
  stage: PaymentInstallmentStatus;
  calendar: InstallmentCalendarState;
  isOverdue: boolean;
  confirmationStatus: "sin_gestionar" | "confirmada" | "no_confirmada" | null | undefined;
  /** La cuota pasa por la Solicitud de Facturacion (OT aprobada y no exenta). */
  usesBillingRequest: boolean;
  /** Estado de la ULTIMA solicitud de la cuota, si hay. */
  requestStatus: BillingRequestStatus | null;
}

export function installmentFlow(input: InstallmentFlowInput): InstallmentFlow {
  const { stage, calendar, isOverdue, confirmationStatus, usesBillingRequest, requestStatus } = input;
  const invoiced = stage !== "Pending";
  const collected = stage === "Completed";
  const confirmed = confirmationStatus === "confirmada" || invoiced;
  // En la ventana de confirmar (7 dias antes o atrasada). Antes de eso no hay nada que hacer.
  const inWindow = calendar === "billing_due_soon" || calendar === "billing_late";

  const confirmState: FlowStepState = confirmed
    ? "done"
    : confirmationStatus === "no_confirmada"
      ? "warn"
      : inWindow
        ? "current"
        : "todo";

  let requestState: FlowStepState;
  if (!usesBillingRequest) requestState = "skip";
  else if (invoiced || requestStatus === "facturada") requestState = "done";
  else if (requestStatus === "devuelta") requestState = "warn";
  else if (requestStatus === "enviada") requestState = "done";
  else if (confirmed) requestState = "current";
  else requestState = "todo";

  const readyToInvoice = !invoiced && confirmed && (!usesBillingRequest || requestStatus === "enviada");
  const invoiceState: FlowStepState = invoiced ? "done" : readyToInvoice ? "current" : "todo";
  const collectState: FlowStepState = collected
    ? "done"
    : invoiced
      ? isOverdue || stage === "Overdue"
        ? "warn"
        : "current"
      : "todo";

  let owner: FlowOwner;
  let next: FlowNext;
  if (collected) {
    owner = "none";
    next = "done";
  } else if (invoiced) {
    owner = "collections";
    next = isOverdue || stage === "Overdue" ? "collect_overdue" : "collect";
  } else if (readyToInvoice) {
    owner = "collections";
    next = "invoice";
  } else if (usesBillingRequest && requestStatus === "devuelta") {
    owner = "manager";
    next = "fix_request";
  } else if (confirmed) {
    // Confirmada sin solicitud vigente: la primera, o tras un retiro.
    owner = "manager";
    next = "request";
  } else if (confirmationStatus === "no_confirmada" && inWindow) {
    // La fecha nueva ya esta en la ventana: el gerente vuelve a confirmar. Antes de eso los botones
    // no aparecen, asi que no se le cuenta como pendiente (cae en wait_window).
    owner = "manager";
    next = "reconfirm";
  } else if (inWindow) {
    owner = "manager";
    next = "confirm";
  } else {
    owner = "none";
    next = "wait_window";
  }

  return {
    steps: [
      { key: "confirm", state: confirmState },
      { key: "request", state: requestState },
      { key: "invoice", state: invoiceState },
      { key: "collect", state: collectState },
    ],
    owner,
    next,
  };
}

export type FlowViewer = "manager" | "collections" | "both" | "other";

/** Le toca a quien mira: el admin hace las dos partes. */
export function isViewerTurn(owner: FlowOwner, viewer: FlowViewer): boolean {
  if (owner === "none" || viewer === "other") return false;
  return viewer === "both" || viewer === owner;
}

export interface FlowSummary {
  /** Gerente: confirmar o reconfirmar con el cliente. */
  toConfirm: number;
  /** Gerente: enviar la solicitud (confirmada sin solicitud, o retirada). */
  toRequest: number;
  /** Gerente: devueltas por Cobranzas. */
  returned: number;
  /** Cobranzas: listas para facturar. */
  toInvoice: number;
  /** Cobranzas: facturadas por cobrar (sin mora). */
  toCollect: number;
  /** Cobranzas: en mora. */
  overdue: number;
  /** Cuantas le tocan a quien mira. */
  mine: number;
}

export function summarizeFlows(flows: InstallmentFlow[], viewer: FlowViewer): FlowSummary {
  const s: FlowSummary = { toConfirm: 0, toRequest: 0, returned: 0, toInvoice: 0, toCollect: 0, overdue: 0, mine: 0 };
  for (const f of flows) {
    if (f.next === "confirm" || f.next === "reconfirm") s.toConfirm++;
    else if (f.next === "request") s.toRequest++;
    else if (f.next === "fix_request") s.returned++;
    else if (f.next === "invoice") s.toInvoice++;
    else if (f.next === "collect") s.toCollect++;
    else if (f.next === "collect_overdue") s.overdue++;
    if (isViewerTurn(f.owner, viewer)) s.mine++;
  }
  return s;
}
