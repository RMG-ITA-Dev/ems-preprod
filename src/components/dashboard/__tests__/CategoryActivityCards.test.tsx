import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import CategoryActivityCards from "../CategoryActivityCards";
import type { GroupedBreakdownCategory } from "@/components/dashboard/tabs/encargoOverviewAggregation";

// 261215-horas_usadas (review.md it.5 R5-02): vista de tarjetas (móvil) del desglose Categoría -> Actividad,
// con los mismos números que la tabla, la alerta de sobregiro / sin presupuesto y el TOTAL.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "es" },
  }),
}));

const GROUPS = [
  {
    category_id: "c1",
    category_name: "Senior",
    budget_hours: 8,
    actual_hours: 10.5,
    variance_hours: -2.5,
    over_budget: true,
    activities: [
      { activity_id: "a1", activity_code: "A01", activity_description: "Planificación", budget_hours: 8, actual_hours: 6, variance_hours: 2 },
      { activity_id: "a2", activity_code: "A02", activity_description: null, budget_hours: 0, actual_hours: 4.5, variance_hours: -4.5 },
    ],
  },
  {
    category_id: "c2",
    category_name: "Asistente",
    budget_hours: 0,
    actual_hours: 3,
    variance_hours: -3,
    over_budget: false,
    activities: [],
  },
] as unknown as GroupedBreakdownCategory[];

describe("CategoryActivityCards", () => {
  it("una tarjeta por categoría con sus actividades y los mismos números que la tabla", () => {
    render(<CategoryActivityCards groups={GROUPS} total={{ budget_hours: 8, actual_hours: 13.5, variance_hours: -5.5 }} />);
    const senior = screen.getByText("Senior").closest("div.rounded-md")!;
    expect(senior).toHaveTextContent("10,5");
    expect(senior).toHaveTextContent("-2,5");
    expect(within(senior as HTMLElement).getByLabelText("dashboard.encargo.overBudget")).toBeInTheDocument();
    expect(senior).toHaveTextContent("Planificación");
    expect(senior).toHaveTextContent("A02"); // sin descripción: el código de la actividad
    expect(senior).toHaveTextContent("+2"); // varianza positiva de la actividad con signo
  });

  it("horas sin presupuesto: alerta amarilla y rótulo; TOTAL al final", () => {
    render(<CategoryActivityCards groups={GROUPS} total={{ budget_hours: 8, actual_hours: 13.5, variance_hours: -5.5 }} />);
    const asistente = screen.getByText("Asistente").closest("div.rounded-md")!;
    expect(within(asistente as HTMLElement).getByLabelText("dashboard.encargo.noBudget")).toBeInTheDocument();
    const total = screen.getByText("dashboard.encargo.total").closest("div.rounded-md")!;
    expect(total).toHaveTextContent("13,5");
    expect(total).toHaveTextContent("-5,5");
  });
});
