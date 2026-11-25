// 1116-237: el contacto que muestra la cartera de Cobranzas. Tiene que ser la misma regla que la consulta de la
// cartera (cero_02: `ORDER BY (contact_type = 'cobranza') DESC, created_at LIMIT 1`), porque la ficha la usa para
// avisar a quién pasará a mostrar Cobranzas cuando se retira un contacto.
import { describe, it, expect } from "vitest";
import { collectionsDisplayContact, type ContactDraft } from "@/components/clients/clientContacts";

const c = (full_name: string, contact_type: ContactDraft["contact_type"], created_at?: string): ContactDraft => ({
  full_name,
  contact_type,
  email: `${full_name}@x.com`,
  phone: "",
  ...(created_at ? { created_at } : {}),
});

describe("collectionsDisplayContact", () => {
  it("prefiere un contacto de cobranza aunque el general sea más antiguo", () => {
    const list = [c("General", "general", "2026-01-01T00:00:00Z"), c("Cobranza", "cobranza", "2026-05-01T00:00:00Z")];
    expect(collectionsDisplayContact(list)?.full_name).toBe("Cobranza");
  });

  it("entre los de cobranza, el más antiguo", () => {
    const list = [
      c("Nuevo", "cobranza", "2026-06-01T00:00:00Z"),
      c("Viejo", "cobranza", "2026-02-01T00:00:00Z"),
    ];
    expect(collectionsDisplayContact(list)?.full_name).toBe("Viejo");
  });

  it("uno que todavía no se guardó (sin fecha) va al final de su tipo", () => {
    const list = [c("Borrador", "cobranza"), c("Guardado", "cobranza", "2026-06-01T00:00:00Z")];
    expect(collectionsDisplayContact(list)?.full_name).toBe("Guardado");
  });

  it("sin contactos de cobranza, cae al general", () => {
    expect(collectionsDisplayContact([c("General", "general", "2026-01-01T00:00:00Z")])?.full_name).toBe("General");
  });

  it("lista vacía: ninguno", () => {
    expect(collectionsDisplayContact([])).toBeUndefined();
  });

  it("no reordena la lista recibida", () => {
    const list = [c("B", "general", "2026-02-01T00:00:00Z"), c("A", "cobranza", "2026-01-01T00:00:00Z")];
    collectionsDisplayContact(list);
    expect(list.map((x) => x.full_name)).toEqual(["B", "A"]);
  });
});
