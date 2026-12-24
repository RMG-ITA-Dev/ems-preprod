// Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md). Sin React ni Supabase: quién ve el botón, qué devuelve la
// vista previa y cómo se traducen los rechazos de delete_client. El servidor decide todo; esto solo decide qué mostrar.

/** Clase de un encargo frente a la eliminación (client_deletion_engagements en SQL). */
export type EngagementDeletionClass = "draft" | "rejected" | "blocked";
/** Por qué bloquea un encargo: su estado, o historial de horas, reversiones, fondos o cobranza. */
export type EngagementBlockReason = "state" | "hours" | "reversals" | "funds" | "collections";

export interface ClientDeletionEngagement {
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string;
  class: EngagementDeletionClass;
  reason: EngagementBlockReason | null;
  /** Horas no aprobadas que se borran con el encargo, y cuántas personas las cargaron. */
  hours: number;
  people: number;
  forecast_hours: number;
}

export type ClientDeletionCode =
  | "CLIENT_PAYLOAD_INVALID"
  | "CLIENT_DELETE_FORBIDDEN"
  | "CLIENT_NOT_FOUND"
  | "CLIENT_HAS_ENGAGEMENTS"
  | "CLIENT_HAS_CHILDREN"
  | "CLIENT_HAS_BLOCKING_ENGAGEMENTS"
  | "CLIENT_DELETION_CHANGED"
  | "CLIENT_REASON_REQUIRED";

/** Respuesta de client_deletion_preview. `engagements` solo llega con datos para el admin. */
export interface ClientDeletionPreview {
  can_delete: boolean;
  reason: ClientDeletionCode | null;
  engagements: ClientDeletionEngagement[];
}

export interface ClientDeletionFields {
  is_active: boolean | null;
  deactivated_at?: string | null;
  rejected_at?: string | null;
  created_by_staff_id?: string | null;
}

/**
 * ¿Se ofrece el botón Eliminar? Admin siempre; el creador solo con el cliente Inactivo (desactivado por un admin) o
 * Rechazado, no Pendiente ni Activo. Compara staff_id con staff_id, nunca con el id de Auth.
 */
export function canOfferClientDeletion(
  client: ClientDeletionFields,
  roleKey: string | null | undefined,
  myStaffId: string | null | undefined,
): boolean {
  if (roleKey === "admin") return true;
  return (
    !!myStaffId &&
    client.created_by_staff_id === myStaffId &&
    client.is_active === false &&
    (!!client.deactivated_at || !!client.rejected_at)
  );
}

const CODES: ClientDeletionCode[] = [
  "CLIENT_HAS_BLOCKING_ENGAGEMENTS",
  "CLIENT_DELETION_CHANGED",
  "CLIENT_REASON_REQUIRED",
  "CLIENT_HAS_ENGAGEMENTS",
  "CLIENT_HAS_CHILDREN",
  "CLIENT_DELETE_FORBIDDEN",
  "CLIENT_NOT_FOUND",
  "CLIENT_PAYLOAD_INVALID",
];

/** El código estable al inicio del mensaje del servidor, o null si es otro error. */
export function clientDeletionCode(message: string | null | undefined): ClientDeletionCode | null {
  const text = message ?? "";
  return CODES.find((code) => text.startsWith(`${code}:`) || text === code) ?? null;
}

export interface BlockedEngagementRef {
  code: string;
  reason: EngagementBlockReason | null;
}

/**
 * Los encargos que bloquearon, desde el DETAIL (jsonb) que manda delete_client. Si el DETAIL no llega o no se puede
 * leer, se toman del mensaje ("... eliminar: ELIM-11 (state), ELIM-12 (hours)").
 */
export function blockedEngagementsFromError(error: { message?: string; details?: string | null } | null | undefined): BlockedEngagementRef[] {
  if (!error) return [];
  if (error.details) {
    try {
      const parsed = JSON.parse(error.details) as Array<{ engagement_code?: string | null; reason?: string | null }>;
      if (Array.isArray(parsed)) {
        return parsed.map((e) => ({
          code: e.engagement_code ?? "—",
          reason: (e.reason as EngagementBlockReason | null) ?? null,
        }));
      }
    } catch {
      // Cae al mensaje.
    }
  }
  const list = (error.message ?? "").split(/eliminar:\s*/).slice(1).join("");
  if (!list) return [];
  return list.split(/,\s*/).map((item) => {
    const match = item.match(/^(.*?)\s*\((state|hours|reversals|funds|collections)\)\s*$/);
    return match
      ? { code: match[1], reason: match[2] as EngagementBlockReason }
      : { code: item.trim(), reason: null };
  });
}

/** Clave i18n del motivo por el que un encargo bloquea. */
export function blockReasonKey(reason: EngagementBlockReason | null): string {
  return `client.delete.blockReason.${reason ?? "state"}`;
}

/** Clave i18n de un código de rechazo. */
export function clientDeletionCodeKey(code: ClientDeletionCode): string {
  return `client.delete.errors.${code}`;
}
