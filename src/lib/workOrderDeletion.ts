// Eliminar OT (docs/plan-eliminar-ot-consolidado.md). Sin React ni Supabase: quién ve el botón, qué devuelve la vista
// previa, cómo se traducen los rechazos de delete_work_order y a dónde se navega después. El servidor decide todo;
// esto solo decide qué mostrar.

export type WorkOrderDeletionCode =
  | "WO_PAYLOAD_INVALID"
  | "WO_REASON_INVALID"
  | "WO_DELETE_FORBIDDEN"
  | "WO_NOT_FOUND"
  | "WO_DELETE_STATE"
  | "WO_ENGAGEMENT_CLOSED"
  | "WO_HAS_FUNDS"
  | "WO_HAS_COLLECTIONS"
  | "WO_DELETION_CHANGED";

/** Matriz que queda sin enlace al borrar la OT. */
export interface UnlinkedWorksheet {
  id: string;
  version: number;
  status: string;
}

/** summary de work_order_deletion_preview (snapshot v1 de work_order_deletion_content). */
export interface WorkOrderDeletionSummary {
  v: number;
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string | null;
  currency: string;
  approval_status: string;
  risk_status: string | null;
  budget_lines: { count: number; budgeted_hours: number };
  expense_budget: { count: number; amount: number };
  staffing_requirements: number;
  payment_plan: { exists: boolean; exchange_rate: number | null; installments: number; amount: number };
  installment_notes: number;
  worksheets_unlinked: UnlinkedWorksheet[];
}

export interface WorkOrderDeletionPreview {
  can_delete: boolean;
  reason: WorkOrderDeletionCode | null;
  /** null para quien no puede eliminar por identidad o alcance. */
  summary: WorkOrderDeletionSummary | null;
  /** Huella del contenido; solo cuando can_delete. delete_work_order la exige. */
  revision: string | null;
}

export interface WorkOrderDeletionFields {
  approval_status?: string | null;
  engagement?: { funcion?: number | null; manager_id?: string | null } | null;
}

/** Estados en que la OT puede eliminarse (las firmas las revisa el servidor). */
export const DELETABLE_WORK_ORDER_STATUSES = ["Draft", "Rejected"] as const;

export const WORK_ORDER_DELETION_REASON_MAX = 500;

/**
 * ¿Se ofrece el botón Eliminar? Solo con la OT en Draft o Rejected. Admin siempre; si no, quien tiene
 * work_order.update y es el gerente del encargo de Cliente (funcion 1). Compara staff_id con staff_id.
 * Las firmas, el estado del encargo, los fondos y la cobranza los decide la vista previa.
 */
export function canOfferWorkOrderDeletion(
  workOrder: WorkOrderDeletionFields | null | undefined,
  roleKey: string | null | undefined,
  canUpdate: boolean,
  myStaffId: string | null | undefined,
): boolean {
  if (!workOrder) return false;
  if (!(DELETABLE_WORK_ORDER_STATUSES as readonly string[]).includes(workOrder.approval_status ?? "")) return false;
  if (roleKey === "admin") return true;
  const engagement = workOrder.engagement;
  return (
    canUpdate &&
    !!myStaffId &&
    !!engagement &&
    (engagement.funcion ?? 1) === 1 &&
    engagement.manager_id === myStaffId
  );
}

/** Motivo normalizado (recortado) o null si no cumple 1 a 500 caracteres. */
export function normalizeDeletionReason(reason: string | null | undefined): string | null {
  const trimmed = (reason ?? "").trim();
  if (trimmed.length < 1 || trimmed.length > WORK_ORDER_DELETION_REASON_MAX) return null;
  return trimmed;
}

const CODES: WorkOrderDeletionCode[] = [
  "WO_DELETION_CHANGED",
  "WO_REASON_INVALID",
  "WO_DELETE_STATE",
  "WO_ENGAGEMENT_CLOSED",
  "WO_HAS_FUNDS",
  "WO_HAS_COLLECTIONS",
  "WO_DELETE_FORBIDDEN",
  "WO_NOT_FOUND",
  "WO_PAYLOAD_INVALID",
];

/** El código estable al inicio del mensaje del servidor, o null si es otro error. */
export function workOrderDeletionCode(message: string | null | undefined): WorkOrderDeletionCode | null {
  const text = message ?? "";
  return CODES.find((code) => text.startsWith(`${code}:`) || text === code) ?? null;
}

/** Clave i18n de un código de rechazo. */
export function workOrderDeletionCodeKey(code: WorkOrderDeletionCode): string {
  return `workOrders.delete.errors.${code}`;
}

/**
 * A dónde ir después de eliminar: la matriz no archivada de mayor versión que quedó sin enlace (ahí se crea la OT de
 * nuevo); si no hay, la lista de OT.
 */
export function workOrderDeletionDestination(summary: WorkOrderDeletionSummary | null | undefined): string {
  const candidates = (summary?.worksheets_unlinked ?? [])
    .filter((w) => w.status !== "archived")
    .sort((a, b) => b.version - a.version);
  return candidates.length > 0 ? `/worksheets/${candidates[0].id}` : "/work-orders";
}
