// Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md). Sin React ni Supabase: los códigos con que
// reject_client rechaza y su clave i18n. El servidor decide; esto solo decide qué mostrar.

export const REJECTION_REASON_MAX = 1000;

export type ClientRejectionCode =
  | "CLIENT_NOT_PENDING"
  | "CLIENT_REJECTION_REASON_REQUIRED"
  | "CLIENT_REJECTION_REASON_TOO_LONG"
  | "CLIENT_ACTIVATION_FORBIDDEN"
  | "CLIENT_NOT_FOUND"
  | "CLIENT_PAYLOAD_INVALID";

const CODES: ClientRejectionCode[] = [
  "CLIENT_NOT_PENDING",
  "CLIENT_REJECTION_REASON_REQUIRED",
  "CLIENT_REJECTION_REASON_TOO_LONG",
  "CLIENT_ACTIVATION_FORBIDDEN",
  "CLIENT_NOT_FOUND",
  "CLIENT_PAYLOAD_INVALID",
];

/** El código estable al inicio del mensaje del servidor, o null si es otro error. */
export function clientRejectionCode(message: string | null | undefined): ClientRejectionCode | null {
  const text = message ?? "";
  return CODES.find((code) => text.startsWith(`${code}:`) || text === code) ?? null;
}

/** Clave i18n del mensaje que el diálogo muestra para un error de reject_client. */
export function clientRejectionErrorKey(message: string | null | undefined): string {
  const code = clientRejectionCode(message);
  return code ? `client.reject.errors.${code}` : "client.reject.errors.generic";
}
