import { describe, it, expect } from "vitest";
import { buildFormSchema, formSchema } from "@/components/forms/ClientForm";
import { buildContactDraftSchema } from "@/components/clients/clientContacts";
import { createInstance } from "i18next";
import en from "@/locales/en.json";
import es from "@/locales/es.json";

// Cobranzas Fase 5 (issue #352) + 1116-237: los contactos son una LISTA con tipo. Una ficha válida tiene al
// menos uno general y uno de cobranza, con nombre y correo (desde el 2026-10-20: el cobro se reclama por correo).
const general = { contact_type: "general" as const, full_name: "Ana Pérez", email: "ana@acme.test", phone: "" };
const cobranza = { contact_type: "cobranza" as const, full_name: "Luis Finanzas", email: "luis@acme.test", phone: "" };
const validBase = {
  client_legal_name: "Acme S.A.",
  tax_id: "1020182020",
  contacts: [general, cobranza],
  parent_client_id: "",
  parent_relationship: "" as const,
  is_active: true,
};

describe("ClientForm — tax_id validation (BUG 0306-76)", () => {
  it("accepts all-digit NIT", () => {
    expect(formSchema.safeParse(validBase).success).toBe(true);
  });
  it("accepts single-digit NIT", () => {
    expect(formSchema.safeParse({ ...validBase, tax_id: "0" }).success).toBe(true);
  });
  it("accepts NIT starting with zero", () => {
    expect(formSchema.safeParse({ ...validBase, tax_id: "01234567" }).success).toBe(true);
  });
  it("accepts NIT of exactly 15 digits", () => {
    expect(formSchema.safeParse({ ...validBase, tax_id: "123456789012345" }).success).toBe(true);
  });
  it("rejects NIT longer than 15 digits", () => {
    const result = formSchema.safeParse({ ...validBase, tax_id: "1234567890123456" });
    expect(result.success).toBe(false);
    // 1028-211: el mensaje pasa por i18n; el `t` por defecto devuelve la clave.
    expect(result.error?.issues[0].message).toBe("validation.taxIdMax15");
  });
  it("rejects alphabetic NIT", () => {
    const result = formSchema.safeParse({ ...validBase, tax_id: "qweeeee" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("NIT must contain only digits (0–9)");
  });
  it("rejects alphanumeric NIT", () => {
    const result = formSchema.safeParse({ ...validBase, tax_id: "123abc" });
    expect(result.success).toBe(false);
  });
  it("rejects NIT with spaces", () => {
    const result = formSchema.safeParse({ ...validBase, tax_id: "123 456" });
    expect(result.success).toBe(false);
  });
  it("rejects empty NIT with required message", () => {
    const result = formSchema.safeParse({ ...validBase, tax_id: "" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("NIT is required");
  });
});

describe("ClientForm — mínimo de contactos (Cobranzas Fase 5 + 1116-237)", () => {
  const withContacts = (contacts: unknown[]) => formSchema.safeParse({ ...validBase, contacts });

  it("rechaza una ficha sin contacto general", () => {
    const r = withContacts([cobranza]);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].message).toBe("validation.contactGeneralRequired");
    expect(r.error?.issues[0].path).toEqual(["contacts"]);
  });

  // El de cobranza es el que faltaba antes: sin él, Cobranzas no sabe a quién reclamarle.
  it("rechaza una ficha sin contacto de cobranza", () => {
    const r = withContacts([general]);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].message).toBe("validation.contactCobranzaRequired");
  });

  it("rechaza si el único de un tipo no tiene correo", () => {
    expect(withContacts([general, { ...cobranza, email: "" }]).success).toBe(false);
    expect(withContacts([{ ...general, email: "  " }, cobranza]).success).toBe(false);
  });

  it("rechaza un nombre que es sólo espacios", () => {
    expect(withContacts([general, { ...cobranza, full_name: "   " }]).success).toBe(false);
  });

  it("acepta varios contactos de cada tipo", () => {
    expect(withContacts([general, cobranza, { ...cobranza, full_name: "Otra" }, { ...general, full_name: "Otro" }]).success).toBe(true);
  });

  // Conservar los contactos existentes: uno importado de ETL sin correo no bloquea el guardado mientras
  // el mínimo esté cubierto por otros. El correo de lo nuevo o editado lo exige el diálogo.
  it("acepta un contacto adicional sin correo si el mínimo está cubierto", () => {
    expect(withContacts([general, cobranza, { ...cobranza, full_name: "Importado", email: "" }]).success).toBe(true);
  });
});

describe("ClientForm — cliente relacionado (1116-237)", () => {
  const rel = (parent_client_id: string, parent_relationship: string) =>
    formSchema.safeParse({ ...validBase, parent_client_id, parent_relationship });

  it("acepta sin relación", () => {
    expect(rel("", "").success).toBe(true);
  });
  it("acepta padre y tipo juntos", () => {
    expect(rel("c-padre", "sucursal_de").success).toBe(true);
  });
  it("rechaza padre sin tipo", () => {
    const r = rel("c-padre", "");
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].path).toEqual(["parent_relationship"]);
    expect(r.error?.issues[0].message).toBe("client.relation.pairRequired");
  });
  it("rechaza tipo sin padre", () => {
    expect(rel("", "proyecto_de").success).toBe(false);
  });
  it("rechaza un tipo fuera del dominio", () => {
    expect(rel("c-padre", "hermano_de").success).toBe(false);
  });
});

describe("ClientForm — contact phone validation (diálogo de contacto)", () => {
  // 1116-237: el teléfono se valida en el diálogo que agrega o edita un contacto.
  const phone = (value: string) =>
    buildContactDraftSchema().safeParse({ contact_type: "general", full_name: "Ana", email: "ana@x.com", phone: value });

  it("accepts the placeholder format with country code", () => {
    expect(phone("+591 12345678").success).toBe(true);
  });
  it("accepts plain digits", () => {
    expect(phone("77712345").success).toBe(true);
  });
  it("accepts parentheses and dashes as separators", () => {
    expect(phone("(591) 2-771234").success).toBe(true);
  });
  it("accepts empty string — the phone is optional", () => {
    expect(phone("").success).toBe(true);
  });
  it("rejects letters (the reported bug: any text was accepted)", () => {
    const result = phone("no tengo");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe(
      "validation.phoneInvalidChars",
    );
  });
  it("rejects separators with no digits at all", () => {
    expect(phone("(( ))").success).toBe(false);
  });
  it("rejects a number that is too short to be a phone", () => {
    const result = phone("12345");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("validation.phoneMinDigits");
  });
  it("rejects a phone longer than 20 characters", () => {
    const result = phone("+591 1234567890123456789");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("validation.phoneMax20");
  });
});

describe("ClientForm — los mensajes de los contactos pasan por i18n", () => {
  // Eran texto fijo en español, y el de formato de correo en inglés: según qué fallara, el
  // formulario mezclaba idiomas.
  const t = (k: string) => `T(${k})`;
  it("contacto faltante y correo inválido salen traducidos", () => {
    const sinCobranza = buildFormSchema(t).safeParse({ ...validBase, contacts: [general] });
    expect(sinCobranza.error?.issues[0].message).toBe("T(validation.contactCobranzaRequired)");
    const malCorreo = buildContactDraftSchema(t).safeParse({ ...general, email: "no-es-correo" });
    expect(malCorreo.error?.issues[0].message).toBe("T(validation.emailInvalid)");
    const sinNombre = buildContactDraftSchema(t).safeParse({ ...general, full_name: " " });
    expect(sinNombre.error?.issues[0].message).toBe("T(validation.contactNameRequired)");
    // 1116-237 (review Codex): los del teléfono tampoco quedan en inglés fijo.
    const malTelefono = buildContactDraftSchema(t).safeParse({ ...general, phone: "no tengo" });
    expect(malTelefono.error?.issues[0].message).toBe("T(validation.phoneInvalidChars)");
  });
});

describe("ClientForm — máximo del NIT en español e inglés (1028-211)", () => {
  // Con los locales reales y no con el mock que devuelve claves. Se prueba el schema y no el
  // input: el campo tiene maxLength=15, así que tecleando no se llega a 16 dígitos.
  const nitDe16 = { ...validBase, tax_id: "1234567890123456" };
  const translatorFor = async (lng: "en" | "es") => {
    const i18n = createInstance();
    await i18n.init({
      lng,
      resources: { en: { translation: en }, es: { translation: es } },
      interpolation: { escapeValue: false },
    });
    return (key: string) => i18n.t(key);
  };

  it("en inglés", async () => {
    const result = buildFormSchema(await translatorFor("en")).safeParse(nitDe16);
    expect(result.error?.issues[0].message).toBe("NIT cannot exceed 15 digits");
  });

  it("en español", async () => {
    const result = buildFormSchema(await translatorFor("es")).safeParse(nitDe16);
    expect(result.error?.issues[0].message).toBe("El NIT no puede superar 15 dígitos");
  });
});
