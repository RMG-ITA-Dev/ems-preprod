import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EngagementStaffingDialog } from "../EngagementStaffingDialog";
import type { StaffingPerson, StaffingWeek } from "@/components/dashboard/tabs/encargoOverviewTypes";

// dash_encargo (plan_v2 §9.2) + 261215-horas_usadas (plan_v2 §9): las semanas (la actual y cada una
// con ejecución) ya vienen en props -- navegar NUNCA llama a Supabase (no se mockea el cliente a
// propósito: si el componente lo importara, este archivo fallaría al resolver el módulo). Cinco
// columnas, pie de presupuesto y TOTAL, y rótulo con la numeración FISCAL.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts && Object.keys(opts).length > 0) {
        return `${key}(${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",")})`;
      }
      return key;
    },
    i18n: { language: "es" },
  }),
}));

function person(overrides: Partial<StaffingPerson> & { staff_id: string; display_name: string }): StaffingPerson {
  return {
    category_id: "cat-1",
    category_name: "Senior",
    own_category_name: "Senior",
    is_sqr: false,
    is_partner_exec: false,
    reference_hours: 100,
    has_assignment: true,
    has_budget: true,
    approved: 0,
    pending: 0,
    ...overrides,
  };
}

const PEOPLE: StaffingPerson[] = [
  person({ staff_id: "s1", display_name: "Juan Perez", reference_hours: 100 }),
  person({ staff_id: "s2", display_name: "Pedro Salas", category_name: "Asistente", own_category_name: "Asistente", reference_hours: 50.5, has_assignment: false }),
];

// 07/12/2026 = semana fiscal 11 (FY 2027); 14/12/2026 = 12 (actual); 30/11/2026 = 10.
const WEEKS: StaffingWeek[] = [
  { week_start: "2026-11-30", week_end: "2026-12-06", is_current: false, rows: [{ staff_id: "s1", approved: 4, pending: 0 }] },
  { week_start: "2026-12-07", week_end: "2026-12-13", is_current: false, rows: [{ staff_id: "s1", approved: 9, pending: 1.5 }, { staff_id: "s2", approved: 2, pending: 0 }] },
  { week_start: "2026-12-14", week_end: "2026-12-20", is_current: true, rows: [{ staff_id: "s1", approved: 38, pending: 0 }] },
];

function renderDialog(over: Partial<React.ComponentProps<typeof EngagementStaffingDialog>> = {}) {
  return render(
    <EngagementStaffingDialog open people={PEOPLE} weeks={WEEKS} undistributedHours={26} onOpenChange={vi.fn()} {...over} />,
  );
}

describe("EngagementStaffingDialog", () => {
  it("(a) abre en la semana actual y la rotula con la numeración fiscal (Semana 12 · FY 2027)", () => {
    renderDialog();
    expect(
      screen.getByText("dashboard.encargo.staffing.weekLabel(week=12,fiscalYear=2027,start=14/12/2026,end=20/12/2026)"),
    ).toBeInTheDocument();
    const row = screen.getByText("Juan Perez").closest("tr")!;
    expect(within(row).getAllByText("38")).toHaveLength(2); // aprobadas y ejecutadas
  });

  it("(b) la semana anterior dice «Semana 11 · FY 2027», no la ISO 50 (CA-01)", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByLabelText("dashboard.encargo.staffing.previousWeek"));
    expect(
      screen.getByText("dashboard.encargo.staffing.weekLabel(week=11,fiscalYear=2027,start=07/12/2026,end=13/12/2026)"),
    ).toBeInTheDocument();
  });

  it("(c) las flechas se deshabilitan en la primera y la última semana con datos", async () => {
    const user = userEvent.setup();
    renderDialog();
    const prev = screen.getByLabelText("dashboard.encargo.staffing.previousWeek");
    const next = screen.getByLabelText("dashboard.encargo.staffing.nextWeek");
    expect(next).toBeDisabled(); // ya en la actual (la última)
    await user.click(prev);
    await user.click(prev);
    expect(prev).toBeDisabled();
    await user.click(next);
    expect(prev).not.toBeDisabled();
  });

  it("(d) cinco columnas: Nombre, Presup. ref., Aprobadas, Pendientes, Ejecutadas", () => {
    renderDialog();
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual([
      "dashboard.encargo.hoursDetail.staffName",
      "dashboard.encargo.staffing.refBudget",
      "dashboard.encargo.approved",
      "dashboard.encargo.pending",
      "dashboard.encargo.executed",
    ]);
  });

  it("(e) el pie suma el presupuesto total: visibles + fuera del período + sin distribuir; TOTAL de ejecución", async () => {
    const user = userEvent.setup();
    renderDialog();
    // Semana actual: solo Juan ejecuta (38). Pedro queda «fuera del período» (50,5) y 26 sin distribuir.
    expect(screen.getByText("dashboard.encargo.staffing.outOfPeriodBudget").closest("tr")).toHaveTextContent("50,5");
    expect(screen.getByText("dashboard.encargo.staffing.undistributedBudget").closest("tr")).toHaveTextContent("26");
    const total = screen.getByText("dashboard.encargo.total").closest("tr")!;
    expect(total).toHaveTextContent("176,5"); // 100 + 50,5 + 26
    expect(total).toHaveTextContent("38");

    // Otra semana: el presupuesto de cada persona NO cambia, solo quién aparece.
    await user.click(screen.getByLabelText("dashboard.encargo.staffing.previousWeek"));
    const total2 = screen.getByText("dashboard.encargo.total").closest("tr")!;
    expect(total2).toHaveTextContent("176,5");
    expect(screen.getByText("Pedro Salas")).toBeInTheDocument();
  });

  it("(f) el socio del encargo imputado a Socio muestra «Director · socio del encargo» solo si su categoría profesional es distinta", () => {
    const partner = person({
      staff_id: "p1",
      display_name: "Socio Dir",
      category_name: "Socio",
      own_category_name: "Director",
      is_partner_exec: true,
    });
    const plain = person({ staff_id: "p2", display_name: "Socio Normal", category_name: "Socio", own_category_name: "Socio", is_partner_exec: true });
    const weeks: StaffingWeek[] = [
      { week_start: "2026-12-14", week_end: "2026-12-20", is_current: true, rows: [{ staff_id: "p1", approved: 5, pending: 0 }, { staff_id: "p2", approved: 3, pending: 0 }] },
    ];
    renderDialog({ people: [partner, plain], weeks, undistributedHours: 0 });
    expect(screen.getAllByText(/dashboard\.encargo\.partnerCategoryHint\(category=Director\)/)).toHaveLength(1);
  });

  it("(g) sin asignación y sin presupuesto se identifican, y la ejecución sigue visible (CA-58)", () => {
    renderDialog({
      people: [person({ staff_id: "x", display_name: "Sin Nada", has_assignment: false, has_budget: false, reference_hours: 0 })],
      weeks: [{ week_start: "2026-12-14", week_end: "2026-12-20", is_current: true, rows: [{ staff_id: "x", approved: 7, pending: 0 }] }],
      undistributedHours: 0,
    });
    const row = screen.getByText("Sin Nada").closest("tr")!;
    expect(row).toHaveTextContent("dashboard.encargo.unassigned");
    expect(row).toHaveTextContent("dashboard.encargo.noBudget");
    expect(within(row).getAllByText("7").length).toBeGreaterThan(0);
  });

  it("(h) sin personas ni presupuesto -> staffing.noRows", () => {
    renderDialog({ people: [], weeks: [{ week_start: "2026-12-14", week_end: "2026-12-20", is_current: true, rows: [] }], undistributedHours: 0 });
    expect(screen.getByText("dashboard.encargo.staffing.noRows")).toBeInTheDocument();
  });
});
