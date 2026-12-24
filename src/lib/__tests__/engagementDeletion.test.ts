// Eliminar encargos (plan no_edicion): cómo se leen los rechazos de delete_engagement.
import { describe, it, expect } from "vitest";
import { engagementDeletionCode, engagementDeletionCodeKey } from "@/lib/engagementDeletion";

describe("engagementDeletionCode", () => {
  it.each([
    "ENG_PAYLOAD_INVALID",
    "ENG_REASON_INVALID",
    "ENG_DELETE_FORBIDDEN",
    "ENG_NOT_FOUND",
    "ENG_DELETE_STATE",
    "ENG_HAS_HOURS",
    "ENG_HAS_REVERSALS",
    "ENG_HAS_FUNDS",
    "ENG_HAS_COLLECTIONS",
    "ENG_DELETION_CHANGED",
  ])("lee %s al inicio del mensaje", (code) => {
    expect(engagementDeletionCode(`${code}: detalle`)).toBe(code);
    expect(engagementDeletionCode(code)).toBe(code);
  });

  it("cualquier otro error no tiene código", () => {
    expect(engagementDeletionCode("network error")).toBeNull();
    expect(engagementDeletionCode(undefined)).toBeNull();
    expect(engagementDeletionCode("algo ENG_NOT_FOUND: en medio")).toBeNull();
  });

  it("clave i18n", () => {
    expect(engagementDeletionCodeKey("ENG_HAS_HOURS")).toBe("engagement.delete.errors.ENG_HAS_HOURS");
  });
});
