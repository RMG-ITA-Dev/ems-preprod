import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import PersonalWorkloadCard from "../PersonalWorkloadCard";
import type { PersonalAssignedEngagement } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §9.2, CA-05).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}(${Object.values(opts).join(",")})` : key),
    i18n: { language: "es" },
  }),
}));

const engagement = (i: number, over: Partial<PersonalAssignedEngagement> = {}): PersonalAssignedEngagement => ({
  engagement_id: `e${i}`,
  engagement_code: `C-${i}`,
  engagement_name: null, client_short_name: null,
  client_legal_name: `Cliente Legal ${i}`,
  function_code: 1,
  end_date: "2026-10-01",
  reference_hours: 10,
  executed_hours: 2,
  ...over,
});
const bodyRows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1);

describe("PersonalWorkloadCard", () => {
  it("10 de 42 y Ver todos (42)", () => {
    render(<PersonalWorkloadCard engagements={Array.from({ length: 42 }, (_, i) => engagement(i))} />);
    expect(bodyRows()).toHaveLength(10);
    fireEvent.click(screen.getByText("dashboard.personal.assignments.viewAll(42)"));
    expect(bodyRows()).toHaveLength(42);
    fireEvent.click(screen.getByText("dashboard.personal.assignments.showLess"));
    expect(bodyRows()).toHaveLength(10);
  });

  it("nombre legal de respaldo, fecha fin completa y referencia ausente distinta de 0 h", () => {
    render(
      <PersonalWorkloadCard
        engagements={[engagement(1, { reference_hours: null, executed_hours: 0, function_code: null })]}
      />,
    );
    const cells = within(bodyRows()[0]).getAllByRole("cell").map((c) => c.textContent);
    expect(cells).toEqual([
      "C-1 – Cliente Legal 1",
      "dashboard.personal.function.client",
      "01/10/2026",
      "—",
      "0",
    ]);
  });

  it("sin encargos muestra el vacío", () => {
    render(<PersonalWorkloadCard engagements={[]} />);
    expect(screen.getByText("dashboard.personal.empty.noAssignments")).toBeInTheDocument();
  });
});
