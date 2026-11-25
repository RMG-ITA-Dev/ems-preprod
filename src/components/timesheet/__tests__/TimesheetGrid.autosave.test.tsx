import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { TimesheetGrid } from "../TimesheetGrid";
import type { ApprovedEngagement, ActivityCode, TimeEntry } from "@/hooks/useTimesheetWeek";

/**
 * Autoguardado de la Hoja de tiempo. Bug reportado: con la fila 1 guardándose, el usuario agrega rápido la fila 2,
 * elige encargo y actividad y escribe horas; cuando terminaba el guardado de la fila 1 llegaba la recarga y la fila 2
 * desaparecía con sus horas (la grilla reemplazaba todas las filas con las del servidor).
 */

const upsert = vi.hoisted(() => ({ mutate: vi.fn() }));
// Promesa controlable desde el test, para simular guardados que todavía no terminan.
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/timesheetUtils", () => ({
  toISODateString: (d: Date) => d.toISOString().split("T")[0],
  getDayName: () => "Mon",
  formatDayMonth: () => "20/04",
}));

vi.mock("@/hooks/useTimesheetMutations", () => ({
  useUpsertTimeEntry: () => ({ mutate: vi.fn(), mutateAsync: upsert.mutate, isPending: false }),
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
    upsert.mutate.mockImplementation(() => Promise.resolve({ action: "created", time_id: "t-auto" }));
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
    upsert.mutate.mockImplementationOnce(() => Promise.reject(new Error("boom")));
    const onSaveStatusChange = vi.fn();
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} onSaveStatusChange={onSaveStatusChange} />);

    await addSecondRowWithHours(user);
    await user.tab(); // fuerza el guardado → falla

    const retry = await screen.findByRole("button", { name: "timesheet.retrySave" });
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
    upsert.mutate.mockImplementationOnce(() => Promise.resolve({ action: "created", time_id: "t-new" }));
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    await addSecondRowWithHours(user);
    await user.tab();
    await waitFor(() => expect(document.querySelector('[data-row-save-state="saving"]')).toBeNull());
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

// Review del PR (Codex / Greptile): guardados concurrentes, errores frente a recargas y cambio de semana.
describe("TimesheetGrid — guardados concurrentes y errores (review)", () => {
  beforeEach(() => {
    upsert.mutate.mockReset();
  });

  it("dos celdas guardándose a la vez: al terminar, ninguna queda «guardando» (cada llamada se cierra sola)", async () => {
    const user = userEvent.setup();
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    upsert.mutate.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const onSaveStatusChange = vi.fn();
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} onSaveStatusChange={onSaveStatusChange} />);

    await user.type(hourCells(0)[1], "2");
    await user.tab(); // guarda martes
    await user.type(hourCells(0)[2], "3");
    await user.tab(); // guarda miércoles mientras martes sigue en curso
    expect(upsert.mutate).toHaveBeenCalledTimes(2);

    second.resolve({ action: "created", time_id: "t-wed" });
    first.resolve({ action: "created", time_id: "t-tue" });
    await waitFor(() => expect(document.querySelector('[data-row-save-state="saving"]')).toBeNull());
    expect(onSaveStatusChange).not.toHaveBeenLastCalledWith("saving");
  });

  it("la misma celda editada otra vez durante su guardado: espera y manda el último valor con el id creado", async () => {
    const user = userEvent.setup();
    const first = deferred<unknown>();
    upsert.mutate
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => Promise.resolve({ action: "updated", time_id: "t-new" }));
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    const cell = hourCells(0)[1];
    await user.type(cell, "2");
    await user.tab(); // primer guardado (INSERT) en curso
    await user.clear(cell);
    await user.type(cell, "5");
    await user.tab(); // no sale un segundo INSERT en paralelo
    expect(upsert.mutate).toHaveBeenCalledTimes(1);

    first.resolve({ action: "created", time_id: "t-new" });
    await waitFor(() => expect(upsert.mutate).toHaveBeenCalledTimes(2));
    expect(upsert.mutate.mock.calls[1][0]).toMatchObject({ hours: 5, existingEntryId: "t-new" });
  });

  it("una recarga después de un error no pisa lo escrito: «Reintentar» manda el valor del usuario", async () => {
    const user = userEvent.setup();
    upsert.mutate.mockImplementationOnce(() => Promise.reject(new Error("boom")));
    const { rerender } = render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    const monday = hourCells(0)[0];
    await user.clear(monday);
    await user.type(monday, "6");
    await user.tab(); // falla
    const retry = await screen.findByRole("button", { name: "timesheet.retrySave" });

    // Llega una recarga (otra celda se guardó) con el valor viejo del servidor para esa celda.
    rerender(<TimesheetGrid {...baseProps} entries={[{ ...savedEntry(8) }]} />);
    expect((hourCells(0)[0] as HTMLInputElement).value).toBe("6");

    upsert.mutate.mockImplementationOnce(() => Promise.resolve({ action: "updated", time_id: "t1" }));
    await user.click(retry);
    expect(upsert.mutate.mock.calls[upsert.mutate.mock.calls.length - 1][0]).toMatchObject({ hours: 6, existingEntryId: "t1" });
  });

  it("al cambiar de semana se descartan los errores de la anterior (no queda la semana bloqueada sin «Reintentar»)", async () => {
    const user = userEvent.setup();
    upsert.mutate.mockImplementationOnce(() => Promise.reject(new Error("boom")));
    const onSaveStatusChange = vi.fn();
    const { rerender } = render(
      <TimesheetGrid {...baseProps} entries={[savedEntry(8)]} onSaveStatusChange={onSaveStatusChange} />
    );
    await user.type(hourCells(0)[1], "2");
    await user.tab();
    await screen.findByRole("button", { name: "timesheet.retrySave" });
    expect(onSaveStatusChange).toHaveBeenLastCalledWith("error");

    const nextWeek = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => new Date(d));
    // Misma fila (mismo encargo/actividad) en la semana nueva: antes arrastraba el error de un día que ya no se ve.
    rerender(
      <TimesheetGrid
        {...baseProps}
        weekDates={nextWeek}
        entries={[{ ...savedEntry(4), time_id: "t9", date_worked: "2026-11-30" }]}
        onSaveStatusChange={onSaveStatusChange}
      />
    );
    await waitFor(() => expect(onSaveStatusChange).toHaveBeenLastCalledWith("idle"));
    expect(screen.queryByRole("button", { name: "timesheet.retrySave" })).toBeNull();
  });
});

// Review del PR (2.ª vuelta): contexto del guardado al cambiar de semana y cola del lote «Guardar».
describe("TimesheetGrid — contexto del guardado (review 2)", () => {
  const NEXT_WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => new Date(d));
  // Misma fila (mismo encargo/actividad → mismo uid) en la semana nueva, con otra hora y otro período.
  const nextWeekEntry = { ...savedEntry(4), time_id: "t9", date_worked: "2026-11-30", period_id: "period-2" };

  beforeEach(() => {
    upsert.mutate.mockReset();
    upsert.mutate.mockImplementation(() => Promise.resolve({ action: "created", time_id: "t-auto" }));
  });

  it("al cambiar a una semana ya cargada, lo pendiente se guarda con el período y la fila de SU semana", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TimesheetGrid {...baseProps} periodId="period-1" entries={[savedEntry(8)]} />);
    await user.type(hourCells(0)[1], "2"); // martes de la semana 1, pendiente
    expect(upsert.mutate).not.toHaveBeenCalled();

    rerender(<TimesheetGrid {...baseProps} periodId="period-2" weekDates={NEXT_WEEK} entries={[nextWeekEntry]} />);

    await waitFor(() => expect(upsert.mutate).toHaveBeenCalledTimes(1));
    const params = upsert.mutate.mock.calls[0][0];
    expect(params).toMatchObject({ periodId: "period-1", engagementId: "eng-1", activityId: "act-1", hours: 2, existingEntryId: null });
    expect((params.dateWorked as Date).toISOString().slice(0, 10)).toBe("2026-11-24");
  });

  it("un valor en cola que sale después de cambiar de semana no se pierde ni usa la semana nueva", async () => {
    const user = userEvent.setup();
    const first = deferred<unknown>();
    upsert.mutate.mockImplementationOnce(() => first.promise);
    const { rerender } = render(<TimesheetGrid {...baseProps} periodId="period-1" entries={[savedEntry(8)]} />);

    const cell = hourCells(0)[1];
    await user.type(cell, "2");
    await user.tab(); // INSERT en curso
    await user.clear(cell);
    await user.type(cell, "5");
    await user.tab(); // queda en cola

    // Semana nueva sin esa fila: antes el guardado en cola no la encontraba y descartaba las 5 h.
    rerender(<TimesheetGrid {...baseProps} periodId="period-2" weekDates={NEXT_WEEK} entries={[]} />);
    first.resolve({ action: "created", time_id: "t-new" });

    await waitFor(() => expect(upsert.mutate).toHaveBeenCalledTimes(2));
    expect(upsert.mutate.mock.calls[1][0]).toMatchObject({
      periodId: "period-1",
      engagementId: "eng-1",
      hours: 5,
      existingEntryId: "t-new",
    });
  });

  it("lo que esperó en cola durante «Guardar» sigue marcado «guardando» al salir (Enviar no se habilita antes)", async () => {
    const user = userEvent.setup();
    const batch = deferred<unknown>();
    const queued = deferred<unknown>();
    upsert.mutate.mockImplementationOnce(() => batch.promise).mockImplementationOnce(() => queued.promise);
    const onSaveStatusChange = vi.fn();
    const { rerender } = render(
      <TimesheetGrid {...baseProps} entries={[savedEntry(8)]} onSaveStatusChange={onSaveStatusChange} saveNowTrigger={0} />
    );

    // «Guardar»: el lote manda el lunes (8 h) y queda en curso.
    rerender(
      <TimesheetGrid {...baseProps} entries={[savedEntry(8)]} onSaveStatusChange={onSaveStatusChange} saveNowTrigger={1} />
    );
    expect(upsert.mutate).toHaveBeenCalledTimes(1);

    // Mientras tanto el usuario cambia el lunes y sale de la celda: espera en la cola de la celda.
    const monday = hourCells(0)[0];
    await user.clear(monday);
    await user.type(monday, "6");
    await user.tab();
    expect(upsert.mutate).toHaveBeenCalledTimes(1);

    batch.resolve({ action: "updated", time_id: "t1" });
    await waitFor(() => expect(upsert.mutate).toHaveBeenCalledTimes(2));
    expect(upsert.mutate.mock.calls[1][0]).toMatchObject({ hours: 6, existingEntryId: "t1" });
    // El guardado en cola sigue en curso: la fila y la página siguen en «guardando».
    await waitFor(() => expect(onSaveStatusChange).toHaveBeenLastCalledWith("saving"));
    expect(document.querySelector('[data-row-save-state="saving"]')).not.toBeNull();

    queued.resolve({ action: "updated", time_id: "t1" });
    await waitFor(() => expect(document.querySelector('[data-row-save-state="saving"]')).toBeNull());
  });
});

// Review del PR (3.ª vuelta): id creado por «Guardar» y errores de otra semana.
describe("TimesheetGrid — lote «Guardar» y errores de otra semana (review 3)", () => {
  const NEXT_WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => new Date(d));

  beforeEach(() => {
    upsert.mutate.mockReset();
    vi.mocked(toast.error).mockClear();
  });

  it("una celda nueva editada mientras «Guardar» la inserta sale después con el id creado (no un segundo INSERT)", async () => {
    const user = userEvent.setup();
    const tuesdayInsert = deferred<unknown>();
    upsert.mutate.mockImplementation((params: { hours: number }) =>
      params.hours === 2 ? tuesdayInsert.promise : Promise.resolve({ action: "updated", time_id: "t-other" })
    );
    const { rerender } = render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} saveNowTrigger={0} />);

    const tuesday = hourCells(0)[1];
    await user.type(tuesday, "2"); // celda nueva, pendiente
    rerender(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} saveNowTrigger={1} />); // «Guardar»: INSERT en curso
    await user.clear(tuesday);
    await user.type(tuesday, "5");
    await user.tab(); // espera en la cola de la celda

    tuesdayInsert.resolve({ action: "created", time_id: "t-tue" });
    await waitFor(() =>
      expect(upsert.mutate.mock.calls.some(([params]) => (params as { hours: number }).hours === 5)).toBe(true)
    );
    const queuedCall = upsert.mutate.mock.calls.find(([params]) => (params as { hours: number }).hours === 5)![0];
    expect(queuedCall).toMatchObject({ existingEntryId: "t-tue" });
  });

  it("un guardado que falla después de cambiar de semana no deja en error la semana nueva; avisa con la fecha", async () => {
    const user = userEvent.setup();
    const failing = deferred<unknown>();
    upsert.mutate.mockImplementationOnce(() => failing.promise);
    const onSaveStatusChange = vi.fn();
    const { rerender } = render(
      <TimesheetGrid {...baseProps} entries={[savedEntry(8)]} onSaveStatusChange={onSaveStatusChange} />
    );
    await user.type(hourCells(0)[1], "2");
    await user.tab(); // guardado en curso

    rerender(<TimesheetGrid {...baseProps} weekDates={NEXT_WEEK} entries={[]} onSaveStatusChange={onSaveStatusChange} />);
    failing.reject(new Error("boom"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("timesheet.otherWeekSaveFailed"));
    await waitFor(() => expect(onSaveStatusChange).not.toHaveBeenLastCalledWith("saving"));
    expect(onSaveStatusChange).not.toHaveBeenLastCalledWith("error");
    expect(screen.queryByRole("button", { name: "timesheet.retrySave" })).toBeNull();
  });
});

// Review del PR (4.ª vuelta): no se cambia el par de una fila mientras una de sus celdas se guarda.
describe("TimesheetGrid — par de la fila durante un guardado (review 4)", () => {
  beforeEach(() => {
    upsert.mutate.mockReset();
  });

  it("con un guardado en curso, encargo y actividad de esa fila quedan deshabilitados hasta que termina", async () => {
    const user = userEvent.setup();
    const insert = deferred<unknown>();
    upsert.mutate.mockImplementationOnce(() => insert.promise);
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    await addSecondRowWithHours(user);
    await user.tab(); // INSERT de la fila 2 en curso

    const engagementSelect = screen.getAllByTestId("engagement-select")[1];
    const activitySelect = screen.getAllByTestId("activity-select")[1];
    await waitFor(() => expect(activitySelect).toBeDisabled());
    // El selector de encargo del doble no recibe `disabled`; la fila 1 (sin guardado) sigue habilitada.
    expect(screen.getAllByTestId("activity-select")[0]).not.toBeDisabled();
    expect(engagementSelect).toBeInTheDocument();

    insert.resolve({ action: "created", time_id: "t-new" });
    await waitFor(() => expect(activitySelect).not.toBeDisabled());
  });
});

describe("TimesheetGrid — fila con un error y otra celda guardándose (review 5)", () => {
  beforeEach(() => {
    upsert.mutate.mockReset();
  });

  it("los selectores siguen bloqueados aunque la fila muestre «error»", async () => {
    const user = userEvent.setup();
    const inFlight = deferred<unknown>();
    upsert.mutate
      .mockImplementationOnce(() => Promise.reject(new Error("boom"))) // martes falla
      .mockImplementationOnce(() => inFlight.promise); // miércoles queda en curso
    render(<TimesheetGrid {...baseProps} entries={[savedEntry(8)]} />);

    await user.type(hourCells(0)[1], "2");
    await user.tab();
    await screen.findByRole("button", { name: "timesheet.retrySave" });
    await user.type(hourCells(0)[2], "3");
    await user.tab();

    const activitySelect = screen.getAllByTestId("activity-select")[0];
    expect(document.querySelector('[data-row-save-state="error"]')).not.toBeNull();
    await waitFor(() => expect(activitySelect).toBeDisabled());

    inFlight.resolve({ action: "created", time_id: "t-wed" });
    await waitFor(() => expect(activitySelect).not.toBeDisabled());
  });
});
