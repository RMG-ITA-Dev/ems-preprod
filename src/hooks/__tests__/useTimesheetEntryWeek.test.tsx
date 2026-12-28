import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import type { ReactNode } from "react";

const statuses = vi.hoisted(() => ({ value: {} as Record<string, unknown>, calls: [] as unknown[] }));
vi.mock("@/hooks/useWeekStatuses", () => ({
  useWeekStatuses: (staffId: string | undefined) => {
    statuses.calls.push(staffId);
    return statuses.value;
  },
}));

import { useTimesheetEntryWeek } from "../useTimesheetEntryWeek";
import { toISODateString } from "@/lib/timesheetUtils";

const staff = { staff_id: "s1", hire_date: "2020-01-01", termination_date: null };

function run(url: string, overrides: Partial<Parameters<typeof useTimesheetEntryWeek>[0]> = {}) {
  const onResolve = vi.fn();
  const onRequest = vi.fn();
  const view = renderHook(
    () => ({
      ...useTimesheetEntryWeek({
        staff,
        isLoading: false,
        retroDays: 47,
        trackingStart: "2026-11-01",
        searchPending: true,
        onResolve,
        onRequest,
        ...overrides,
      }),
      search: useLocation().search,
      navigate: useNavigate(),
    }),
    { wrapper: ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter> },
  );
  const opened = () => onResolve.mock.calls.map((c) => toISODateString(c[0]));
  const requestedWeeks = () => onRequest.mock.calls.map((c) => toISODateString(c[0]));
  return { view, opened, requestedWeeks };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 28, 10));
  statuses.calls = [];
  statuses.value = {
    data: [
      { week_start: "2026-11-30", status: "REJECTED", expected_hours: 40 },
      { week_start: "2026-12-14", status: "DRAFT", expected_hours: 40 },
    ],
  };
});
afterEach(() => vi.useRealTimers());

describe("useTimesheetEntryWeek", () => {
  it("sin semana en el enlace abre la pendiente más antigua, una sola vez", () => {
    const { view, opened } = run("/timesheet");
    view.rerender();
    expect(opened()).toEqual(["2026-11-30"]);
    expect(view.result.current.isResolved).toBe(true);
  });

  it("la semana del enlace manda sobre la pendiente y se quita de la URL", () => {
    const { view, opened } = run("/timesheet?week=2026-12-14");
    expect(opened()).toEqual(["2026-12-14"]);
    expect(view.result.current.search).toBe("");
    expect(statuses.calls.every((id) => id === undefined)).toBe(true);
  });

  it("sin pendientes o sin horas propias que enviar se queda en la actual", () => {
    statuses.value = { data: [] };
    expect(run("/timesheet").opened()).toEqual([]);
    statuses.value = { data: [{ week_start: "2026-11-30", status: "REJECTED", expected_hours: 40 }] };
    expect(run("/timesheet", { searchPending: false }).opened()).toEqual([]);
  });

  it("espera a la relectura antes de decidir con datos en caché", () => {
    statuses.value = { data: [], isFetching: true, isFetchedAfterMount: false };
    const { view } = run("/timesheet");
    expect(view.result.current.isResolved).toBe(false);
  });

  it("si la consulta falla abre la semana actual", () => {
    statuses.value = { data: undefined, isError: true };
    const { view, opened } = run("/timesheet");
    expect(view.result.current.isResolved).toBe(true);
    expect(opened()).toEqual([]);
  });

  it("si la relectura falla no usa la pendiente que quedó en caché", () => {
    statuses.value = { ...statuses.value, isError: true, isFetchedAfterMount: true };
    const { view, opened } = run("/timesheet");
    expect(view.result.current.isResolved).toBe(true);
    expect(opened()).toEqual([]);
  });

  it("un ?week que llega con la hoja abierta pide el cambio de semana y se quita de la URL", () => {
    const { view, opened, requestedWeeks } = run("/timesheet");
    act(() => view.result.current.navigate("/timesheet?week=2026-12-16"));
    expect(requestedWeeks()).toEqual(["2026-12-14"]);
    expect(opened()).toEqual(["2026-11-30"]);
    expect(view.result.current.search).toBe("");

    // La misma semana se puede pedir otra vez.
    act(() => view.result.current.navigate("/timesheet?week=2026-12-14"));
    expect(requestedWeeks()).toEqual(["2026-12-14", "2026-12-14"]);
  });

  it("un ?week inválido con la hoja abierta solo se quita", () => {
    const { view, requestedWeeks } = run("/timesheet");
    act(() => view.result.current.navigate("/timesheet?week=abc"));
    expect(requestedWeeks()).toEqual([]);
    expect(view.result.current.search).toBe("");
  });

  it("un ?week que llega mientras carga manda sobre la pendiente", () => {
    const overrides = { isLoading: true };
    const { view, opened, requestedWeeks } = run("/timesheet", overrides);
    act(() => view.result.current.navigate("/timesheet?week=2026-12-14"));
    overrides.isLoading = false;
    view.rerender();
    expect(opened()).toEqual(["2026-12-14"]);
    expect(requestedWeeks()).toEqual([]);
    expect(view.result.current.autoOpenedWeek).toBeNull();
  });

  it("una pendiente solo fuera de plazo deja la semana actual", () => {
    statuses.value = { data: [{ week_start: "2026-11-02", status: "REJECTED", expected_hours: 40 }] };
    const { view, opened } = run("/timesheet", { retroDays: 24 });
    expect(opened()).toEqual([]);
    expect(view.result.current.isResolved).toBe(true);
    expect(view.result.current.autoOpenedWeek).toBeNull();
  });

  it("informa la semana que abrió sola y el rango de pendientes", () => {
    const { view } = run("/timesheet");
    expect(view.result.current.autoOpenedWeek).toBe("2026-11-30");
    expect(view.result.current.pendingRange).toMatchObject({ start: "2026-11-02", end: "2026-12-27" });
    expect(run("/timesheet", { searchPending: false }).view.result.current.pendingRange).toBeNull();
  });
});
