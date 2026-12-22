import React from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { toast } from "sonner";
import { TimesheetGrid } from "../TimesheetGrid";
import type { ApprovedEngagement, ActivityCode, TimeEntry } from "@/hooks/useTimesheetWeek";

// Al elegir un encargo de cliente de Auditoría, el especialista ITA/Tax queda con su única actividad seleccionada.

const mutations = vi.hoisted(() => ({ upsert: vi.fn(), updateActivity: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/timesheetUtils", () => ({
  toISODateString: (d: Date) => d.toISOString().split("T")[0],
  getDayName: () => "Mon",
  formatDayMonth: () => "20/04",
}));

vi.mock("@/hooks/useTimesheetMutations", () => ({
  useUpsertTimeEntry: () => ({ mutate: vi.fn(), mutateAsync: mutations.upsert, isPending: false }),
  useDeleteRowEntries: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateEntryActivity: () => ({ mutate: mutations.updateActivity }),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

vi.mock("../TimesheetEngagementCombobox", () => ({
  TimesheetEngagementCombobox: ({
    engagements,
    value,
    onValueChange,
  }: {
    engagements: ApprovedEngagement[];
    value: string;
    onValueChange: (id: string) => void;
  }) => (
    <select data-testid="engagement-select" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {engagements.map((e) => (
        <option key={e.engagement_id} value={e.engagement_id} />
      ))}
    </select>
  ),
}));

// La opción vacía es necesaria: sin ella jsdom muestra la primera opción aunque el valor sea "".
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    disabled?: boolean;
    children?: React.ReactNode;
  }) => (
    <select
      data-testid="activity-select"
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value }: { value: string }) => <option value={value} />,
}));

const WEEK_DATES = ["2026-04-20", "2026-04-21", "2026-04-22", "2026-04-23", "2026-04-24"].map((d) => new Date(d));

const activity = (id: string, code: number | null, specialty: string | null = null): ActivityCode => ({
  activity_id: id,
  activity_code: id.toUpperCase(),
  description: id,
  is_active: true,
  is_system: code === null,
  service: code === null ? null : { code },
  specialty,
});
const ACTIVITIES = [
  activity("adm", null),
  activity("aud-general", 1),
  activity("aud-ita", 1, "ita"),
  activity("aud-tax", 1, "tax"),
  activity("tax-general", 3),
];

const engagement = (id: string, funcion: number, practica: number | null): ApprovedEngagement => ({
  engagement_id: id,
  engagement_code: id,
  engagement_name: id,
  activity_required: true,
  work_order_required: false,
  is_internal: false,
  practica,
  funcion,
  start_date: null,
  end_date: null,
  client: null,
});
const ENGAGEMENTS = [
  engagement("eng-audit", 1, 1),
  engagement("eng-tax-practice", 1, 3),
  engagement("eng-adm", 0, null),
];

const entry = (engagementId: string, activityId: string): TimeEntry => ({
  time_id: "t1",
  staff_id: "staff-1",
  engagement_id: engagementId,
  activity_id: activityId,
  date_worked: "2026-04-20",
  hours_logged: 4,
  description: null,
  period_id: "period-1",
  is_forecast: false,
});

function renderGrid(
  roleKey: string | null,
  entries: TimeEntry[] = [],
  extra: Partial<React.ComponentProps<typeof TimesheetGrid>> = {},
) {
  render(
    <TimesheetGrid
      weekDates={WEEK_DATES}
      entries={entries}
      engagements={ENGAGEMENTS}
      activities={ACTIVITIES}
      staffId="staff-1"
      periodId="period-1"
      isLocked={false}
      autoSaveSeconds={0}
      lang="en"
      lineApprovals={[]}
      activityRoleContext={{ ready: true, roleKey }}
      adminActivityId="adm"
      activityNotRequiredIds={new Set(["eng-adm"])}
      {...extra}
    />,
  );
}

const engagementSelects = () => screen.getAllByTestId("engagement-select") as HTMLSelectElement[];
const activitySelects = () => screen.getAllByTestId("activity-select") as HTMLSelectElement[];
const chooseInLastRow = (engagementId: string) =>
  fireEvent.change(engagementSelects().at(-1)!, { target: { value: engagementId } });
const addRow = () => fireEvent.click(screen.getByRole("button", { name: /timesheet.addRow/ }));

describe("TimesheetGrid: actividad automática para especialistas", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["ita_manager", "aud-ita"],
    ["ita_senior", "aud-ita"],
    ["ita_assistant", "aud-ita"],
    ["tax_manager", "aud-tax"],
    ["tax_senior", "aud-tax"],
    ["tax_assistant", "aud-tax"],
  ])("%s: fila nueva con encargo de Auditoría queda en %s y habilita las horas", (role, expected) => {
    renderGrid(role, [entry("eng-adm", "adm")]);
    addRow();
    chooseInLastRow("eng-audit");
    expect(activitySelects().at(-1)!.value).toBe(expected);
    expect(activitySelects().at(-1)!).not.toBeDisabled();
    screen.getAllByRole("textbox").forEach((input) => expect(input).not.toBeDisabled());
  });

  it("cambia de encargo administrativo a Auditoría y de vuelta en una fila sin guardar", () => {
    renderGrid("ita_senior", [entry("eng-tax-practice", "tax-general")]);
    addRow();
    chooseInLastRow("eng-adm");
    expect(activitySelects().at(-1)!.value).toBe("adm");
    chooseInLastRow("eng-audit");
    expect(activitySelects().at(-1)!.value).toBe("aud-ita");
    chooseInLastRow("eng-adm");
    expect(activitySelects().at(-1)!.value).toBe("adm");
  });

  it.each([
    ["manager", "eng-audit"],
    ["admin", "eng-audit"],
    ["ita_senior", "eng-tax-practice"],
  ])("%s en %s: la actividad sigue vacía", (role, engagementId) => {
    renderGrid(role, [entry("eng-adm", "adm")]);
    addRow();
    chooseInLastRow(engagementId);
    expect(engagementSelects().at(-1)!.value).toBe(engagementId);
    expect(activitySelects().at(-1)!.value).toBe("");
  });

  it("rol cargando: la actividad sigue vacía", () => {
    renderGrid("ita_senior", [entry("eng-adm", "adm")], {
      activityRoleContext: { ready: false, roleKey: "ita_senior" },
    });
    addRow();
    chooseInLastRow("eng-audit");
    expect(activitySelects().at(-1)!.value).toBe("");
  });

  it("si ya existe la fila de ese encargo y actividad, se fusionan con aviso", () => {
    renderGrid("ita_senior", [entry("eng-audit", "aud-ita")]);
    addRow();
    expect(engagementSelects()).toHaveLength(2);
    chooseInLastRow("eng-audit");
    expect(engagementSelects()).toHaveLength(1);
    expect(toast.warning).toHaveBeenCalledWith("timesheet.rowMerged");
  });

  it("fila con horas sin guardar: no se autoselecciona ni se fusiona con la existente", () => {
    renderGrid("ita_senior", [entry("eng-audit", "aud-ita")], { autoSaveSeconds: 3600 });
    addRow();
    chooseInLastRow("eng-adm");
    // Primera celda de la segunda fila.
    const typedCell = () => screen.getAllByRole("textbox")[WEEK_DATES.length] as HTMLInputElement;
    fireEvent.change(typedCell(), { target: { value: "2" } });
    chooseInLastRow("eng-audit");
    expect(engagementSelects()).toHaveLength(2);
    expect(activitySelects().at(-1)!.value).toBe("");
    expect(typedCell().value).toContain("2");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("si el par ya está aprobado, avisa y la fila no cambia", () => {
    renderGrid("ita_senior", [entry("eng-adm", "adm")], {
      lineApprovals: [
        { engagement_id: "eng-audit", activity_id: "aud-ita", status: "approved" },
      ] as React.ComponentProps<typeof TimesheetGrid>["lineApprovals"],
    });
    addRow();
    chooseInLastRow("eng-audit");
    expect(toast.error).toHaveBeenCalledWith("timesheet.cannotSelectApprovedEngagementActivity");
    expect(engagementSelects().at(-1)!.value).toBe("");
    expect(activitySelects().at(-1)!.value).toBe("");
  });

  it("fila con horas guardadas: conserva el comportamiento anterior y no escribe nada", () => {
    renderGrid("ita_senior", [entry("eng-adm", "adm")]);
    chooseInLastRow("eng-audit");
    expect(engagementSelects()[0].value).toBe("eng-audit");
    expect(activitySelects()[0].value).toBe("");
    expect(mutations.updateActivity).not.toHaveBeenCalled();
    expect(mutations.upsert).not.toHaveBeenCalled();
  });

  it("abrir una semana conserva la actividad guardada aunque no sea la de la especialidad", () => {
    renderGrid("ita_senior", [entry("eng-audit", "aud-general")]);
    expect(activitySelects()[0].value).toBe("aud-general");
    expect(mutations.updateActivity).not.toHaveBeenCalled();
  });
});
