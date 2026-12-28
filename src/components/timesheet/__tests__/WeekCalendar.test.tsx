import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

// dash_personal (plan_addendum_v1.md §9.2).

const statuses = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/hooks/useWeekStatuses", () => ({
  useWeekStatuses: (...args: unknown[]) => {
    statuses.calls.push(args);
    return { data: undefined };
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));

import { WeekCalendar } from "../WeekCalendar";
import { toISODateString } from "@/lib/timesheetUtils";

/** La fila (lunes a domingo) cuya primera celda de día es `day` del mes visible. */
const rowOfMonday = (day: number) =>
  screen
    .getAllByRole("row")
    .find((row) => within(row).queryAllByRole("gridcell")[0]?.textContent === String(day))!;
const fiscalWeekOf = (day: number) => within(rowOfMonday(day)).getByTestId("fiscal-week-number").textContent;
const days = (day: number) => within(rowOfMonday(day)).getAllByRole("gridcell").map((c) => c.textContent);
const nextMonth = () => fireEvent.click(screen.getByRole("button", { name: /next month/i }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 28, 10));
  statuses.calls = [];
});
afterEach(() => vi.useRealTimers());

describe("WeekCalendar", () => {
  it("empieza en lunes, con columna FY y la semana 12 para el 14/12/2026", () => {
    render(<WeekCalendar initialMonth={new Date(2026, 11, 1)} />);
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toHaveLength(8);
    expect(headers[0]).toBe("timesheet.calendar.fyColumn");
    expect(headers[1]).toMatch(/^lu/);
    expect(headers[7]).toMatch(/^do/);
    expect(days(14)).toEqual(["14", "15", "16", "17", "18", "19", "20"]);
    expect(fiscalWeekOf(14)).toBe("12");
  });

  it("numera bien al cambiar de mes y de año fiscal; las flechas siguen presentes", () => {
    render(<WeekCalendar initialMonth={new Date(2026, 8, 1)} />);
    expect(screen.getByRole("button", { name: /previous month/i }).querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("button", { name: /next month/i }).querySelector("svg")).not.toBeNull();
    expect(fiscalWeekOf(21)).toBe("52");
    expect(fiscalWeekOf(28)).toBe("1");
    nextMonth();
    expect(fiscalWeekOf(5)).toBe("2");
  });

  it("sin staffId no hay leyenda ni consulta", () => {
    render(<WeekCalendar initialMonth={new Date(2026, 11, 1)} />);
    expect(screen.queryByText("timesheet.legend.approved")).not.toBeInTheDocument();
    expect(statuses.calls.every(([staffId]) => staffId === undefined)).toBe(true);
  });

  it("con staffId pide la grilla de lunes a domingo y muestra la leyenda", () => {
    render(<WeekCalendar staffId="s1" initialMonth={new Date(2026, 11, 1)} />);
    expect(statuses.calls.at(-1)).toEqual(["s1", "2026-11-30", "2027-01-03"]);
    expect(screen.getByText("timesheet.legend.notReported")).toBeInTheDocument();
  });

  it("al elegir una fecha devuelve el lunes de su semana", () => {
    const onSelectWeek = vi.fn();
    render(<WeekCalendar initialMonth={new Date(2026, 11, 1)} onSelectWeek={onSelectWeek} />);
    fireEvent.click(screen.getByRole("gridcell", { name: "17" }));
    expect(onSelectWeek.mock.calls.map(([d]) => toISODateString(d))).toEqual(["2026-12-14"]);
  });
});
