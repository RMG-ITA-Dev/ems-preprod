// Eliminar encargos (bugs/EMS/encargo/no_edicion/plan_v2.md). Sin React ni Supabase: qué devuelve la vista previa y cómo se
// traducen los rechazos de delete_engagement. El servidor decide todo; esto solo decide qué mostrar.

export type EngagementDeletionCode =
  | "ENG_PAYLOAD_INVALID"
  | "ENG_REASON_INVALID"
  | "ENG_DELETE_FORBIDDEN"
  | "ENG_NOT_FOUND"
  | "ENG_DELETE_STATE"
  | "ENG_HAS_HOURS"
  | "ENG_HAS_REVERSALS"
  | "ENG_HAS_FUNDS"
  | "ENG_HAS_COLLECTIONS"
  | "ENG_DELETION_CHANGED";

/** summary de engagement_deletion_preview (engagement_deletion_summary en SQL). */
export interface EngagementDeletionSummary {
  engagement_code: string | null;
  engagement_name: string | null;
  wo_id: string | null;
  worksheets: number;
  assignments: number;
  timers: number;
  /** Horas guardadas o sin línea de aprobación (las demás bloquean). */
  hours: number;
  people: number;
  forecast_hours: number;
  forecast_people: number;
}

export interface EngagementDeletionPreview {
  can_delete: boolean;
  reason: EngagementDeletionCode | null;
  /** null para quien no puede eliminar por identidad o alcance. */
  summary: EngagementDeletionSummary | null;
  /** Huella del contenido; solo cuando can_delete. delete_engagement la exige. */
  revision: string | null;
}

const CODES: EngagementDeletionCode[] = [
  "ENG_DELETION_CHANGED",
  "ENG_REASON_INVALID",
  "ENG_DELETE_STATE",
  "ENG_HAS_HOURS",
  "ENG_HAS_REVERSALS",
  "ENG_HAS_FUNDS",
  "ENG_HAS_COLLECTIONS",
  "ENG_DELETE_FORBIDDEN",
  "ENG_NOT_FOUND",
  "ENG_PAYLOAD_INVALID",
];

/** El código estable al inicio del mensaje del servidor, o null si es otro error. */
export function engagementDeletionCode(message: string | null | undefined): EngagementDeletionCode | null {
  const text = message ?? "";
  return CODES.find((code) => text.startsWith(`${code}:`) || text === code) ?? null;
}

/** Clave i18n de un código de rechazo. */
export function engagementDeletionCodeKey(code: EngagementDeletionCode): string {
  return `engagement.delete.errors.${code}`;
}
