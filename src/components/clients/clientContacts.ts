import * as z from "zod";

// 1116-237: tipos y reglas de los contactos de la ficha de cliente, compartidos por ClientForm, la lista y el
// diálogo. Viven fuera de los .tsx para no exportar utilidades desde un archivo de componentes.

export type ContactType = "general" | "cobranza";

// 1116-237: tipos de relación con el cliente relacionado (mismo dominio que clients_parent_relationship_check).
export const PARENT_RELATIONSHIPS = ["proyecto_de", "sucursal_de", "administrado_por"] as const;
export type ParentRelationship = (typeof PARENT_RELATIONSHIPS)[number];

/** Un contacto tal como lo edita la ficha (borrador): sin id si todavía no se guardó. */
export interface ContactDraft {
  contact_id?: string;
  contact_type: ContactType;
  full_name: string;
  email: string;
  phone: string;
  /** Solo de los guardados; la cartera de Cobranzas desempata por antigüedad. */
  created_at?: string;
}

type Translate = (key: string) => string;

// Antes era z.string() sin validar: aceptaba cualquier texto. Se permiten dígitos y los separadores de
// uso corriente (+ espacio guion paréntesis) y se exigen al menos 7 dígitos reales, para que ni "abc"
// ni "(( ))" pasen. Vacío sigue siendo válido porque el teléfono es opcional. Los mensajes pasan por
// i18n (AGENTS.md, regla 5); con el `t` por defecto salen las claves, que es lo que ven los tests.
export const buildPhoneSchema = (t: Translate = (k) => k) =>
  z
    .string()
    .trim()
    .max(20, t("validation.phoneMax20"))
    .refine((v) => v === "" || /^\+?[\d\s()-]+$/.test(v), { message: t("validation.phoneInvalidChars") })
    .refine((v) => v === "" || (v.match(/\d/g)?.length ?? 0) >= 7, { message: t("validation.phoneMinDigits") })
    .optional();

/**
 * Lo que valida el diálogo al agregar o editar UN contacto: nombre, correo (obligatorio desde el
 * 2026-10-20: el cobro se reclama por correo) y teléfono. Los contactos importados que nadie toca no
 * pasan por aquí, así que uno de ETL sin correo no bloquea el guardado de la ficha.
 */
export const buildContactDraftSchema = (t: Translate = (k) => k) =>
  z.object({
    contact_type: z.enum(["general", "cobranza"]),
    full_name: z.string().trim().min(1, t("validation.contactNameRequired")),
    email: z.string().trim().min(1, t("validation.emailRequired")).email(t("validation.emailInvalid")),
    phone: buildPhoneSchema(t),
  });

/** Un contacto sirve para el mínimo de la RPC (save_client_contacts) si tiene nombre y correo. */
export const isUsableContact = (c: Pick<ContactDraft, "full_name" | "email">) =>
  c.full_name.trim() !== "" && (c.email ?? "").trim() !== "";

/**
 * El contacto que muestra la cartera de Cobranzas: el de cobranza más antiguo y, si no hay, el general más
 * antiguo. Es la misma regla que la consulta de la cartera (cero_02, `ORDER BY (contact_type = 'cobranza')
 * DESC, created_at`). Los que todavía no se guardaron (sin created_at) van al final de su tipo.
 */
export function collectionsDisplayContact<T extends Pick<ContactDraft, "contact_type" | "created_at">>(
  contacts: readonly T[],
): T | undefined {
  const rank = (c: T) => (c.contact_type === "cobranza" ? 0 : 1);
  return [...contacts].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.created_at && b.created_at) return a.created_at.localeCompare(b.created_at);
    if (a.created_at) return -1;
    if (b.created_at) return 1;
    return 0;
  })[0];
}
