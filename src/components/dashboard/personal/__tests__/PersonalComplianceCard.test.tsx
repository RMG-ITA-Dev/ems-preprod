import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PersonalComplianceCard from "../PersonalComplianceCard";
import type { ComplianceWeekStatus, PersonalComplianceWeek } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §9.2, CA-06).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}(${Object.values(opts).join(",")})` : key),
    i18n: { language: "es" },
  }),
}));

const week = (week_start: string, status: ComplianceWeekStatus): PersonalComplianceWeek => ({
  week_start,
  week_end: week_start,
  status,
  saved_hours: 32,
  approved_hours: 0,
  period_id: null,
  deadline: null,
  submitted_at: null,
  review_notes: [],
});
const renderCard = () =>
  render(
    <MemoryRouter>
      <PersonalComplianceCard
        weeks={[week("2026-09-14", "DRAFT"), week("2026-09-21", "APPROVED")]}
        currentWeekStart="2026-09-21"
      />
    </MemoryRouter>,
  );
const weekButtons = () => screen.getAllByRole("button").filter((b) => b.hasAttribute("aria-pressed"));

describe("PersonalComplianceCard", () => {
  it("número fiscal y lunes a viernes; el rango completo está en el detalle contextual", () => {
    renderCard();
    const [draft, current] = weekButtons();
    expect(draft.textContent).toMatch(/dashboard\.personal\.compliance\.week\(\d+\)14\/09–18\/09/);
    expect(current.getAttribute("title")).toContain("21/09/2026,25/09/2026");
    expect(current.getAttribute("aria-label")).toContain("dashboard.personal.compliance.status.approved");
  });

  it("la semana actual tiene borde azul y conserva su color; el borrador es gris", () => {
    renderCard();
    const [draft, current] = weekButtons();
    expect(current.className).toContain("border-info");
    expect(current.className).toContain("bg-success/10");
    expect(draft.className).toContain("bg-muted");
    expect(draft.className).not.toContain("border-info");
  });

  it("un cambio de ancho del contenedor, sin redimensionar la ventana, muestra las flechas", () => {
    let resize: () => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    renderCard();
    const scroller = weekButtons()[0].parentElement!;
    expect(screen.queryByLabelText("dashboard.personal.compliance.next")).not.toBeInTheDocument();
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 500 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
    act(() => resize());
    expect(screen.getByLabelText("dashboard.personal.compliance.next")).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("al elegir una semana muestra estado, horas y el acceso a la boleta", () => {
    renderCard();
    fireEvent.click(weekButtons()[0]);
    expect(screen.getByText("dashboard.personal.compliance.status.draft")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.compliance.openTimesheet").closest("a")).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/timesheet\?week=\d{4}-\d{2}-\d{2}$/),
    );
  });
});
