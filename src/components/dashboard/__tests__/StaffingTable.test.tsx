import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { StaffingTable } from "../StaffingTable";
import type { StaffingView } from "@/components/dashboard/tabs/encargoOverviewAggregation";

// 261215-horas_usadas (review.md it.4 R4-01): por debajo de `md` la tabla de Staffing pasa a tarjetas, una por
// persona, con exactamente los mismos números; desde `md` se conserva la tabla.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0
        ? `${key}(${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",")})`
        : key,
    i18n: { language: "es" },
  }),
}));

let mobile = false;
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => mobile }));

const VIEW: StaffingView = {
  rows: [
    {
      staff_id: "s1",
      display_name: "Ana Soto",
      category_id: "c1",
      category_name: "Socio",
      own_category_name: "Director",
      is_sqr: false,
      is_partner_exec: true,
      reference_hours: 120,
      has_assignment: true,
      has_budget: true,
      approved: 30,
      pending: 8,
      executed: 38,
    },
    {
      staff_id: "s2",
      display_name: "Beto Soria",
      category_id: null,
      category_name: null,
      own_category_name: null,
      is_sqr: false,
      is_partner_exec: false,
      reference_hours: 0,
      has_assignment: false,
      has_budget: false,
      approved: 2.5,
      pending: 0,
      executed: 2.5,
    },
  ],
  outOfPeriodBudget: 15,
  undistributedBudget: 26,
  totals: { reference: 161, approved: 32.5, pending: 8, executed: 40.5 },
} as unknown as StaffingView;

describe("StaffingTable", () => {
  beforeEach(() => {
    mobile = false;
  });

  it("escritorio: tabla de cinco columnas con pie y TOTAL, sin tarjetas", () => {
    render(<StaffingTable view={VIEW} />);
    expect(screen.queryByTestId("staffing-cards")).not.toBeInTheDocument();
    const row = screen.getByText("Ana Soto").closest("tr")!;
    expect(row).toHaveTextContent("120");
    expect(row).toHaveTextContent("38");
    expect(row).toHaveTextContent("dashboard.encargo.partnerCategoryHint(category=Director)");
    expect(screen.getByText("dashboard.encargo.total").closest("tr")).toHaveTextContent("40,5");
  });

  it("móvil: una tarjeta por persona con los mismos números, el pie y el TOTAL; sin tabla", async () => {
    mobile = true;
    render(<StaffingTable view={VIEW} />);
    // Las tarjetas se cargan bajo demanda (React.lazy).
    const cards = await screen.findByTestId("staffing-cards");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    const ana = screen.getByText("Ana Soto").parentElement!;
    expect(ana).toHaveTextContent("Socio");
    expect(ana).toHaveTextContent("dashboard.encargo.partnerCategoryHint(category=Director)");
    for (const n of ["120", "30", "8", "38"]) expect(ana).toHaveTextContent(n);

    const beto = screen.getByText("Beto Soria").parentElement!;
    expect(beto).toHaveTextContent("dashboard.encargo.unclassified");
    expect(beto).toHaveTextContent("dashboard.encargo.unassigned");
    expect(beto).toHaveTextContent("dashboard.encargo.noBudget");
    expect(beto).toHaveTextContent("2,5");

    expect(within(cards).getByText("dashboard.encargo.staffing.outOfPeriodBudget").parentElement).toHaveTextContent("15");
    expect(within(cards).getByText("dashboard.encargo.staffing.undistributedBudget").parentElement).toHaveTextContent("26");
    const total = within(cards).getByText("dashboard.encargo.total").parentElement!;
    for (const n of ["161", "32,5", "8", "40,5"]) expect(total).toHaveTextContent(n);
  });

  it("móvil sin filas ni pie: mensaje «sin movimientos» y el TOTAL", async () => {
    mobile = true;
    const empty = { rows: [], outOfPeriodBudget: 0, undistributedBudget: 0, totals: { reference: 0, approved: 0, pending: 0, executed: 0 } } as unknown as StaffingView;
    render(<StaffingTable view={empty} />);
    expect(await screen.findByText("dashboard.encargo.staffing.noRows")).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.total")).toBeInTheDocument();
  });
});
