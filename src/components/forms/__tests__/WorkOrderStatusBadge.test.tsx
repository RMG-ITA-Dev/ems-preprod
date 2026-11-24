import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";

// BUG 1112-229: la insignia general del detalle usa la aprobación derivada (Socio + Riesgos)
// cuando recibe `approvalSummary`; sin ella (alta de OT) conserva el comportamiento anterior.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "es" },
  }),
}));

vi.mock("@/hooks/useEmsData", () => ({
  useCategories: () => ({ data: [] }),
  useExpenseTypes: () => ({ data: [] }),
  useSetting: () => ({ data: null }),
}));

vi.mock("@/hooks/useLanguage", () => ({
  useLanguage: () => ({ language: "es" }),
}));

import { WorkOrderStatusBadge } from "@/components/forms/WorkOrderForm";

const badge = (label: string) => screen.getByText(label).closest("div") as HTMLElement;

describe("WorkOrderStatusBadge (BUG 1112-229)", () => {
  it("sin approvalSummary muestra approval_status crudo, como antes", () => {
    render(<WorkOrderStatusBadge approvalStatus="Pending_Approval" isLocked={false} />);
    expect(badge("workOrders.status.pending").className).toContain("text-info");
  });

  it("con approvalSummary=rejected muestra Rechazado aunque approval_status siga pendiente", () => {
    render(<WorkOrderStatusBadge approvalStatus="Pending_Approval" approvalSummary="rejected" isLocked={false} />);
    expect(screen.queryByText("workOrders.status.pending")).toBeNull();
    expect(badge("workOrders.listStatus.rejected").className).toContain("text-destructive");
  });

  it("con approvalSummary=pending_risk muestra qué revisión falta", () => {
    render(<WorkOrderStatusBadge approvalStatus="Pending_Approval" approvalSummary="pending_risk" isLocked={false} />);
    expect(badge("workOrders.listStatus.pendingRisk").className).toContain("text-info");
  });

  it("conserva el candado y el aviso de cambios sin guardar", () => {
    const { container } = render(
      <WorkOrderStatusBadge approvalStatus="Approved" approvalSummary="approved" isLocked isDirty />,
    );
    expect(container.querySelector("svg.lucide-lock")).toBeTruthy();
    expect(screen.getByText("common.unsavedChanges")).toBeInTheDocument();
  });
});
