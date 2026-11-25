import React from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TimesheetGrid } from "../TimesheetGrid";
import type { ApprovedEngagement, ActivityCode, TimeEntry } from "@/hooks/useTimesheetWeek";

/**
 * BUG 1113-230: grilla real + selector real. El selector abre solo con los encargos asignados
 * (los administrativos ya no se listan); un encargo no asignado se encuentra con su código completo y una fila
 * ya registrada en un encargo no asignado conserva su label. El recorte por semana de
 * availableEngagements sigue aplicándose antes del filtro por asignación.
 */

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/timesheetUtils", () => ({
  toISODateString: (d: Date) => d.toISOString().split("T")[0],
  getDayName: () => "Mon",
  formatDayMonth: () => "10/11",
}));

vi.mock("@/hooks/useTimesheetMutations", () => ({
  useUpsertTimeEntry: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useDeleteRowEntries: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateEntryActivity: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/timesheetActivityRules", () => ({
  normalizeActivityForEngagement: ({ currentActivityId }: { currentActivityId: string }) => ({
    nextActivityId: currentActivityId,
    wasCleared: false,
  }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

beforeAll(() => {
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});

// Semana lun 10/11 – vie 14/11/2026.
const WEEK_DATES = [
  new Date("2026-11-10"),
  new Date("2026-11-11"),
  new Date("2026-11-12"),
  new Date("2026-11-13"),
  new Date("2026-11-14"),
];

function eng(
  id: string,
  code: string,
  name: string,
  overrides: Partial<ApprovedEngagement> = {},
): ApprovedEngagement {
  return {
    engagement_id: id,
    engagement_code: code,
    engagement_name: name,
    activity_required: true,
    work_order_required: false,
    is_internal: false,
    practica: null,
    funcion: 1,
    start_date: null,
    end_date: null,
    client: { client_id: `c-${id}`, client_legal_name: `Cliente ${id}` },
    ...overrides,
  };
}

const ASSIGNED = eng("a", "2026.111.001", "Auditoría Anual");
const UNASSIGNED = eng("b", "2026.231.068", "Precios de Transferencia");
const ADMIN = eng("adm", "ADM_01", "Feriados", { funcion: 0, client: null });
// Elegible pero fuera de la semana: availableEngagements lo recorta antes del filtro.
const OUT_OF_WEEK = eng("old", "2025.221.008", "Encargo Cerrado", {
  start_date: "2025-01-01",
  end_date: "2025-12-31",
});
const ENGAGEMENTS = [ASSIGNED, UNASSIGNED, ADMIN, OUT_OF_WEEK];

const ACTIVITY: ActivityCode = {
  activity_id: "act-1",
  activity_code: "A01",
  description: "Activity 1",
  is_active: true,
  is_system: false,
};

const baseProps = {
  weekDates: WEEK_DATES,
  engagements: ENGAGEMENTS,
  activities: [ACTIVITY],
  staffId: "staff-1",
  periodId: "period-1",
  isLocked: false,
  autoSaveSeconds: 0,
  lang: "en",
  lineApprovals: [],
  // 1113-235: rol listo y general (sin filtro de especialidad), como antes del bug.
  activityRoleContext: { ready: true, roleKey: null },
};

function openFirstSelector() {
  return screen.getAllByRole("combobox").find((el) =>
    el.textContent?.includes("timesheet.selectEngagement") ||
    el.textContent?.includes(" - "),
  )!;
}

describe("TimesheetGrid — encargos asignados en el selector (BUG 1113-230)", () => {
  it("opens with assigned engagements only (administrative ones need their full code)", async () => {
    const user = userEvent.setup();
    render(<TimesheetGrid {...baseProps} entries={[]} assignedEngagementIds={new Set(["a"])} />);
    await user.click(openFirstSelector());
    const list = screen.getByRole("listbox");
    expect(within(list).getByText("Auditoría Anual")).toBeTruthy();
    expect(within(list).queryByText("Feriados")).toBeNull();
    expect(within(list).queryByText("Precios de Transferencia")).toBeNull();
  });

  it("selects an unassigned engagement by its full code", async () => {
    const user = userEvent.setup();
    render(<TimesheetGrid {...baseProps} entries={[]} assignedEngagementIds={new Set(["a"])} />);
    await user.click(openFirstSelector());
    await user.type(screen.getByPlaceholderText("timesheet.searchEngagement"), "2026231068");
    await user.click(screen.getByText("Precios de Transferencia"));
    // El popover se cierra y el label de la fila queda con el encargo elegido.
    expect(screen.getByText("2026.231.068 - Precios de Transferencia")).toBeTruthy();
  });

  it("keeps the label of a recorded row on an unassigned engagement", () => {
    const entries: TimeEntry[] = [
      {
        time_id: "t1",
        staff_id: "staff-1",
        engagement_id: "b",
        activity_id: "act-1",
        date_worked: "2026-11-10",
        hours_logged: 4,
        description: null,
        period_id: "period-1",
        is_forecast: false,
      },
    ];
    render(<TimesheetGrid {...baseProps} entries={entries} assignedEngagementIds={new Set(["a"])} />);
    expect(screen.getByText("2026.231.068 - Precios de Transferencia")).toBeTruthy();
  });

  it("does not reveal an engagement outside the week even by its full code", async () => {
    const user = userEvent.setup();
    render(<TimesheetGrid {...baseProps} entries={[]} assignedEngagementIds={new Set(["a", "old"])} />);
    await user.click(openFirstSelector());
    expect(screen.queryByText("Encargo Cerrado")).toBeNull();
    await user.type(screen.getByPlaceholderText("timesheet.searchEngagement"), "2025.221.008");
    expect(screen.queryByText("Encargo Cerrado")).toBeNull();
  });

  it("without assignedEngagementIds shows every engagement of the week (previous behavior)", async () => {
    const user = userEvent.setup();
    render(<TimesheetGrid {...baseProps} entries={[]} />);
    await user.click(openFirstSelector());
    const list = screen.getByRole("listbox");
    expect(within(list).getByText("Precios de Transferencia")).toBeTruthy();
    expect(within(list).queryByText("timesheet.searchByFullCodeHint")).toBeNull();
  });

  // Administrativos por sociedad (2026-11-20, review del PR).
  it("always offers the holiday engagement (holidayEngagementId) without its code", async () => {
    const user = userEvent.setup();
    render(
      <TimesheetGrid {...baseProps} entries={[]} assignedEngagementIds={new Set(["a"])} holidayEngagementId="adm" />,
    );
    await user.click(openFirstSelector());
    const list = screen.getByRole("listbox");
    expect(within(list).getByText("Feriados")).toBeTruthy();
    expect(within(list).queryByText("Precios de Transferencia")).toBeNull();
  });

  it("names a recorded row on a recordedOnly engagement but never offers it for a new row", async () => {
    const user = userEvent.setup();
    const recorded = eng("rec", "ADM-J-01", "Administrativo Jauregui", { funcion: 0, client: null, recordedOnly: true });
    const entries: TimeEntry[] = [
      {
        time_id: "t-rec",
        staff_id: "staff-1",
        engagement_id: "rec",
        activity_id: "act-1",
        date_worked: "2026-11-10",
        hours_logged: 4,
        description: null,
        period_id: "period-1",
        is_forecast: false,
      },
    ];
    render(
      <TimesheetGrid
        {...baseProps}
        engagements={[...ENGAGEMENTS, recorded]}
        entries={entries}
        assignedEngagementIds={new Set(["a", "rec"])}
      />,
    );
    expect(screen.getByText("ADM-J-01 - Administrativo Jauregui")).toBeTruthy();
    await user.click(screen.getByText("ADM-J-01 - Administrativo Jauregui"));
    await user.type(screen.getByPlaceholderText("timesheet.searchEngagement"), "ADM-J-01");
    expect(within(screen.getByRole("listbox")).queryByText("Administrativo Jauregui")).toBeNull();
  });

  // Review del PR: en una fila de un encargo recordedOnly solo se editan las celdas con hora guardada; una celda
  // vacía crearía una fila que el guardado rechaza (ADMIN_ENGAGEMENT_SOCIETY).
  it("on a recordedOnly row keeps the saved cell editable and disables the empty ones", () => {
    const recorded = eng("rec", "ADM-J-01", "Administrativo Jauregui", {
      funcion: 0,
      client: null,
      recordedOnly: true,
      activity_required: false,
    });
    const entries: TimeEntry[] = [
      {
        time_id: "t-rec",
        staff_id: "staff-1",
        engagement_id: "rec",
        activity_id: "act-adm",
        date_worked: "2026-11-10",
        hours_logged: 4,
        description: null,
        period_id: "period-1",
        is_forecast: false,
      },
    ];
    render(
      <TimesheetGrid
        {...baseProps}
        engagements={[...ENGAGEMENTS, recorded]}
        entries={entries}
        activities={[ACTIVITY, { ...ACTIVITY, activity_id: "act-adm", activity_code: "ADM", is_system: true }]}
        activityNotRequiredIds={new Set(["rec"])}
        adminActivityId="act-adm"
      />,
    );
    const row = screen.getByText("ADM-J-01 - Administrativo Jauregui").closest("tr")!;
    const inputs = within(row).getAllByRole("textbox");
    const saved = inputs.find((i) => (i as HTMLInputElement).value === "4")!;
    expect(saved).not.toBeDisabled();
    const empty = inputs.filter((i) => (i as HTMLInputElement).value === "");
    expect(empty.length).toBeGreaterThan(0);
    for (const cell of empty) expect(cell).toBeDisabled();
  });
});
