// Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md): quién ve el botón y cómo se leen los rechazos.
import { describe, it, expect } from "vitest";
import {
  blockedEngagementsFromError,
  canOfferClientDeletion,
  clientDeletionCode,
} from "@/lib/clientDeletion";

const ME = "staff-me";
const inactive = { is_active: false, deactivated_at: "2026-11-30T12:00:00Z", created_by_staff_id: ME };

describe("canOfferClientDeletion", () => {
  it("admin: en cualquier estado, aunque no lo haya creado", () => {
    expect(canOfferClientDeletion({ is_active: true, created_by_staff_id: "otro" }, "admin", null)).toBe(true);
    expect(canOfferClientDeletion({ is_active: false, deactivated_at: null }, "admin", ME)).toBe(true);
  });

  it("creador: solo su cliente Inactivo (desactivado por un admin)", () => {
    expect(canOfferClientDeletion(inactive, "manager", ME)).toBe(true);
  });

  it("creador: también su cliente Rechazado", () => {
    expect(
      canOfferClientDeletion(
        { is_active: false, deactivated_at: null, rejected_at: "2026-12-02T15:00:00Z", created_by_staff_id: ME },
        "manager",
        ME,
      ),
    ).toBe(true);
  });

  it("creador: no su cliente Pendiente ni Activo", () => {
    expect(canOfferClientDeletion({ ...inactive, deactivated_at: null }, "manager", ME)).toBe(false);
    expect(canOfferClientDeletion({ ...inactive, is_active: true }, "manager", ME)).toBe(false);
  });

  it("nadie más, y sin staff no hay autoría", () => {
    expect(canOfferClientDeletion(inactive, "manager", "otro")).toBe(false);
    expect(canOfferClientDeletion({ ...inactive, created_by_staff_id: null }, "manager", null)).toBe(false);
    expect(canOfferClientDeletion(inactive, "manager", undefined)).toBe(false);
  });
});

describe("clientDeletionCode", () => {
  it("lee el código al inicio del mensaje del servidor", () => {
    expect(clientDeletionCode("CLIENT_HAS_CHILDREN: otro cliente lo tiene como padre")).toBe("CLIENT_HAS_CHILDREN");
    expect(clientDeletionCode("CLIENT_HAS_ENGAGEMENTS: el cliente tiene encargos")).toBe("CLIENT_HAS_ENGAGEMENTS");
    expect(clientDeletionCode("CLIENT_HAS_BLOCKING_ENGAGEMENTS: x: A (state)")).toBe("CLIENT_HAS_BLOCKING_ENGAGEMENTS");
    expect(clientDeletionCode("CLIENT_DELETION_CHANGED: los encargos cambiaron")).toBe("CLIENT_DELETION_CHANGED");
    expect(clientDeletionCode("CLIENT_REASON_REQUIRED: falta el motivo")).toBe("CLIENT_REASON_REQUIRED");
  });

  it("cualquier otro error no tiene código", () => {
    expect(clientDeletionCode("network error")).toBeNull();
    expect(clientDeletionCode(undefined)).toBeNull();
    expect(clientDeletionCode("algo CLIENT_NOT_FOUND: en medio")).toBeNull();
  });
});

describe("blockedEngagementsFromError", () => {
  it("usa el DETAIL (jsonb) cuando llega", () => {
    expect(
      blockedEngagementsFromError({
        message: "CLIENT_HAS_BLOCKING_ENGAGEMENTS: ...",
        details: JSON.stringify([
          { engagement_id: "e1", engagement_code: "2027.1", reason: "hours" },
          { engagement_id: "e2", engagement_code: null, reason: "state" },
        ]),
      }),
    ).toEqual([
      { code: "2027.1", reason: "hours" },
      { code: "—", reason: "state" },
    ]);
  });

  it("sin DETAIL, lee la lista del mensaje", () => {
    expect(
      blockedEngagementsFromError({
        message:
          "CLIENT_HAS_BLOCKING_ENGAGEMENTS: el cliente tiene encargos que no se pueden eliminar: 2027.1 (state), 2027.2 (collections), 2027.3 (reversals)",
      }),
    ).toEqual([
      { code: "2027.1", reason: "state" },
      { code: "2027.2", reason: "collections" },
      { code: "2027.3", reason: "reversals" },
    ]);
  });

  it("sin lista, vacío", () => {
    expect(blockedEngagementsFromError({ message: "CLIENT_HAS_CHILDREN: x" })).toEqual([]);
    expect(blockedEngagementsFromError(null)).toEqual([]);
  });
});
