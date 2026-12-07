// Eliminar OT (docs/plan-eliminar-ot-consolidado.md): reglas puras de la ficha.
import { describe, it, expect } from "vitest";
import {
  canOfferWorkOrderDeletion,
  normalizeDeletionReason,
  workOrderDeletionCode,
  workOrderDeletionDestination,
  type WorkOrderDeletionSummary,
} from "@/lib/workOrderDeletion";

const wo = (approval_status: string, funcion: number | null = 1, manager_id: string | null = "me") => ({
  approval_status,
  engagement: { funcion, manager_id },
});

describe("canOfferWorkOrderDeletion", () => {
  it("solo Draft y Rejected", () => {
    for (const s of ["Draft", "Rejected"]) expect(canOfferWorkOrderDeletion(wo(s), "admin", false, null)).toBe(true);
    for (const s of ["Pending_Approval", "Approved", ""]) expect(canOfferWorkOrderDeletion(wo(s), "admin", true, "me")).toBe(false);
    expect(canOfferWorkOrderDeletion(null, "admin", true, "me")).toBe(false);
  });

  it("admin siempre, también en no Cliente", () => {
    expect(canOfferWorkOrderDeletion(wo("Draft", 2, "otro"), "admin", false, null)).toBe(true);
  });

  it("gerente del encargo de Cliente con work_order.update", () => {
    expect(canOfferWorkOrderDeletion(wo("Draft"), "manager", true, "me")).toBe(true);
    expect(canOfferWorkOrderDeletion(wo("Draft", null), "manager", true, "me")).toBe(true);
  });

  it("sin permiso, sin staff, gerente de otro encargo o no Cliente: no", () => {
    expect(canOfferWorkOrderDeletion(wo("Draft"), "manager", false, "me")).toBe(false);
    expect(canOfferWorkOrderDeletion(wo("Draft"), "manager", true, null)).toBe(false);
    expect(canOfferWorkOrderDeletion(wo("Draft", 1, "otro"), "manager", true, "me")).toBe(false);
    expect(canOfferWorkOrderDeletion(wo("Draft", 2), "hr_manager", true, "me")).toBe(false);
  });
});

describe("normalizeDeletionReason", () => {
  it("recorta y exige 1 a 500 caracteres", () => {
    expect(normalizeDeletionReason("  moneda  ")).toBe("moneda");
    expect(normalizeDeletionReason("   ")).toBeNull();
    expect(normalizeDeletionReason(null)).toBeNull();
    expect(normalizeDeletionReason("x".repeat(500))).toHaveLength(500);
    expect(normalizeDeletionReason("x".repeat(501))).toBeNull();
  });
});

describe("workOrderDeletionCode", () => {
  it("lee el código al inicio del mensaje", () => {
    expect(workOrderDeletionCode("WO_HAS_FUNDS: la OT esta en una solicitud de fondos")).toBe("WO_HAS_FUNDS");
    expect(workOrderDeletionCode("WO_DELETION_CHANGED")).toBe("WO_DELETION_CHANGED");
    expect(workOrderDeletionCode("otro error WO_HAS_FUNDS")).toBeNull();
    expect(workOrderDeletionCode(undefined)).toBeNull();
  });
});

describe("workOrderDeletionDestination", () => {
  const base = { worksheets_unlinked: [] } as unknown as WorkOrderDeletionSummary;
  it("la matriz no archivada de mayor versión", () => {
    expect(workOrderDeletionDestination({
      ...base,
      worksheets_unlinked: [
        { id: "a", version: 3, status: "archived" },
        { id: "b", version: 2, status: "draft" },
        { id: "c", version: 1, status: "approved" },
      ],
    })).toBe("/worksheets/b");
  });

  it("sin matriz utilizable: la lista de OT", () => {
    expect(workOrderDeletionDestination(base)).toBe("/work-orders");
    expect(workOrderDeletionDestination({ ...base, worksheets_unlinked: [{ id: "a", version: 1, status: "archived" }] })).toBe("/work-orders");
    expect(workOrderDeletionDestination(null)).toBe("/work-orders");
  });
});
