import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TimesheetGrid } from "../TimesheetGrid";
import type { ApprovedEngagement, ActivityCode, TimeEntry } from "@/hooks/useTimesheetWeek";

/**
 * Autoguardado de la Hoja de tiempo. Bug reportado: con la fila 1 guardándose, el usuario agrega rápido la fila 2,
 * elige encargo y actividad y escribe horas; cuando terminaba el guardado de la fila 1 llegaba la recarga y la fila 2
 * desaparecía con sus horas (la grilla reemplazaba todas las filas con las del servidor).
 */

const upsert = vi.hoisted(() => ({ mutate: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/timesheetUtils", () => ({
  toISODateString: (d: Date) => d.toISOString().split("T")[0],
  getDayName: () => "Mon",
  formatDayMonth: () => "20/04",
}));

vi.mock("@/hooks/useTimesheetMutations", () => ({
  useUpsertTimeEntry: () => ({ mutate: upsert.mutate, mutateAsync: vi.fn(), isPending: false }),
  useDeleteRowEntries: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateEntryActivity: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Selector de encargo simplificado: un <select> nativo por fila.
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
        <option key={e.engagement_id} value={e.engagement_id}>
          {e.engagement_code}
        </option>
      ))}
    </select>
  ),
}));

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
    <select data-testid="activity-select" value={value ?? ""} disabled={disabled} onChange={(e) => onValueChange?.(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

vi.mock("@/lib/timesheetActivityRules", () => ({
  normalizeActivityForEngagement: ({ currentActivityId }: { currentActivityId: string }) => ({
    nextActivityId: currentActivityId,
    wasCleared: false,
  }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const WEEK_DATES = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"].map((d) => new Date(d));

const eng = (id: string, code: string): ApprovedEngagement => ({
  engagement_id: id,
  engagement_code: code,
  engagement_name: code,
  activity_required: true,
  work_order_required: false,
  is_internal: false,
  practica: 1,
  funcion: 1,
  start_date: null,
  end_date: null,
  client: null,
});

const act = (id: string, code: string): ActivityCode => ({
  activity_id: id,
  activity_code: code,
  description: code,
  is_active: true,
  is_system: false,
  service: { code: 1 },
});

const ENGAGEMENTS = [eng("eng-1", "E1"), eng("eng-2", "E2")];
const ACTIVITIES = [act("act-1", "AUD-A1"), act("act-2", "AUD-A2")];

const savedEntry = (hours: number): TimeEntry => ({
  time_id: "t1",
  staff_id: "staff-1",
  engagement_id: "eng-1",
  activity_id: "act-1",
  date_worked: "2026-11-23",
  hours_logged: hours,
  description: null,
  period_id: "period-1",
  is_forecast: false,
});

const baseProps = {
  weekDates: WEEK_DATES,
  engagements: ENGAGEMENTS,
  activities: ACTIVITIES,
  staffId: "staff-1",
  periodId: "period-1",
  isLocked: false,
  // Espera larga a propósito: los tests controlan cuándo se guarda (salir de la celda, desmontar). El disparo por
  // temporizador se prueba aparte con una espera corta y temporizadores reales.
  autoSaveSeconds: 60,
  lang: "en",
  lineApprovals: [],
  activityRoleContext: { ready: true, roleKey: null },
};

/** Celdas de horas de la fila `rowIndex` (5 por fila, lun..vie). */
const hourCells = (rowIndex: number) => screen.getAllByRole("textbox").slice(rowIndex * 5, rowIndex * 5 + 5);

async function addSecondRowWithHours(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /timesheet.addRow/ }));
  fireEvent.change(screen.getAllByTestId("engagement-select")[1], { target: { value: "eng-2" } });
  fireEvent.change(screen.getAllByTestId("activity-select")[1], { target: { value: "act-2" } });
  // Se teclea (no fireEvent.change con el valor final): así se ejercita el re-render real de cada pulsación.
  await user.type(hourCells(1)[1], "3");
}

describe("TimesheetGrid — autoguardado y recargas del servidor", () => {
  beforeEach(() => {
    upsert.mutate.mockReset();
  });

  it("una recarga (por el guardado de otra fila) NO borra la fila nueva ni sus horas pendientes; después se guardan", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    await addSecondRowWithHours(user);
    expect(upsert.mutate).not.toHaveBeenCalled(); // la hora de la fila 2 todavía espera su autoguardado

    // Llega la recarga del servidor (p. ej. la fila 1 terminó de guardarse y cambió a 7 h): nuevo arreglo de horas.
    rerender(<TimesheetGrid {...baseProps} entries={[savedEntry(7)]} />);

    expect(screen.getAllByTestId("engagement-select")).toHaveLength(2);
    expect((screen.getAllByTestId("engagement-select")[1] as HTMLSelectElement).value).toBe("eng-2");
    expect((hourCells(1)[1] as HTMLInputElement).value).toBe("3");
    expect((hourCells(0)[0] as HTMLInputElement).value).toBe("7"); // la fila guardada sí toma el valor del servidor

    await user.tab(); // sale de la celda → se guarda
    expect(upsert.mutate).toHaveBeenCalledTimes(1);
    expect(upsert.mutate.mock.calls[0][0]).toMatchObject({
      engagementId: "eng-2",
      activityId: "act-2",
      hours: 3,
      existingEntryId: null,
    });
  });

  it("al salir de la celda se guarda ya, sin esperar el autoguardado", async () => {
    const user = userEvent.setup();
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    await addSecondRowWithHours(user);
    expect(upsert.mutate).not.toHaveBeenCalled();
    await user.tab();
    expect(upsert.mutate).toHaveBeenCalledTimes(1);
    expect(upsert.mutate.mock.calls[0][0]).toMatchObject({ engagementId: "eng-2", hours: 3 });
  });

  it("muestra el estado de la fila: sin guardar mientras espera", async () => {
    const user = userEvent.setup();
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);
    await addSecondRowWithHours(user);
    expect(document.querySelector('[data-row-save-state="pending"]')).not.toBeNull();
  });

  it("si el guardado falla, la celda ofrece «Reintentar» y reintenta con el valor actual", async () => {
    const user = userEvent.setup();
    upsert.mutate.mockImplementationOnce((_params, opts) => opts?.onError?.(new Error("boom")));
    const onSaveStatusChange = vi.fn();
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} onSaveStatusChange={onSaveStatusChange} />);

    await addSecondRowWithHours(user);
    await user.tab(); // fuerza el guardado → falla

    const retry = screen.getByRole("button", { name: "timesheet.retrySave" });
    expect(document.querySelector('[data-row-save-state="error"]')).not.toBeNull();
    expect(onSaveStatusChange).toHaveBeenLastCalledWith("error");

    await user.click(retry);
    expect(upsert.mutate).toHaveBeenCalledTimes(2);
    expect(upsert.mutate.mock.calls[1][0]).toMatchObject({ engagementId: "eng-2", activityId: "act-2", hours: 3 });
  });

  it("no deja agregar otra fila mientras haya una sin encargo o sin actividad", async () => {
    const user = userEvent.setup();
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);
    const addRow = screen.getByRole("button", { name: /timesheet.addRow/ });

    await user.click(addRow);
    expect(addRow).toBeDisabled();
    expect(screen.getAllByText("timesheet.completeRowBeforeAdding").length).toBeGreaterThan(0);

    fireEvent.change(screen.getAllByTestId("engagement-select")[1], { target: { value: "eng-2" } });
    expect(addRow).toBeDisabled(); // falta la actividad
    fireEvent.change(screen.getAllByTestId("activity-select")[1], { target: { value: "act-2" } });
    expect(addRow).not.toBeDisabled();
  });

  it("al desmontar (salir de la página) guarda lo pendiente en vez de descartarlo", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);
    await addSecondRowWithHours(user);
    unmount();
    expect(upsert.mutate).toHaveBeenCalledTimes(1);
    expect(upsert.mutate.mock.calls[0][0]).toMatchObject({ engagementId: "eng-2", hours: 3 });
  });

  it("guarda el id de la hora creada: un segundo cambio de la misma celda actualiza en vez de insertar", async () => {
    const user = userEvent.setup();
    upsert.mutate.mockImplementationOnce((_params, opts) => opts?.onSuccess?.({ action: "created", time_id: "t-new" }));
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    await addSecondRowWithHours(user);
    await user.tab();
    const cell = hourCells(1)[1];
    await user.clear(cell);
    await user.type(cell, "4");
    await user.tab();

    const last = upsert.mutate.mock.calls[upsert.mutate.mock.calls.length - 1][0];
    expect(last).toMatchObject({ hours: 4, existingEntryId: "t-new" });
  });

  it("el autoguardado por tiempo también encuentra la fila nueva después de una recarga", async () => {
    const user = userEvent.setup();
    const props = { ...baseProps, autoSaveSeconds: 0.3 };
    const { rerender } = render(<TimesheetGrid {...props} entries={[savedEntry(8)]} />);
    await addSecondRowWithHours(user);
    rerender(<TimesheetGrid {...props} entries={[savedEntry(7)]} />);
    await waitFor(() => expect(upsert.mutate).toHaveBeenCalledTimes(1));
    expect(upsert.mutate.mock.calls[0][0]).toMatchObject({ engagementId: "eng-2", activityId: "act-2", hours: 3 });
  });
});
