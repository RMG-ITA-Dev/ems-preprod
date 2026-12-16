/** NIT genérico de los clientes sin NIT. Es el único que se puede repetir (enforce_client_unique_identity). */
export const NO_NIT_TAX_ID = "99001";

const DUPLICATE_CODES = {
  CLIENT_NIT_DUPLICATE: { field: "tax_id", messageKey: "client.nitDuplicate" },
  CLIENT_NAME_DUPLICATE: { field: "client_legal_name", messageKey: "client.nameDuplicate" },
} as const;

/** Traduce el rechazo por NIT o razón social repetidos; `name` es el cliente que ya existe. Otro error: null. */
export function clientDuplicateError(error: unknown) {
  const { message, details } = (error ?? {}) as { message?: string; details?: string };
  const code = (Object.keys(DUPLICATE_CODES) as Array<keyof typeof DUPLICATE_CODES>).find((c) => message?.includes(c));
  return code ? { ...DUPLICATE_CODES[code], name: details ?? "" } : null;
}
