import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// dash_personal (plan_addendum_v1.md §9.2).

const state = vi.hoisted(() => ({ permissions: [] as string[], statusCalls: [] as unknown[] }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useWeekStatuses", () => ({
  useWeekStatuses: (staffId: string | undefined) => {
    state.statusCalls.push(staffId);
    return { data: undefined };
  },
}));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (key: string) => state.permissions.includes(key) }),
}));
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: "s1", hire_date: "2020-01-01", termination_date: null } }),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}(${Object.values(opts).join("|")})` : key),
    i18n: { language: "es" },
  }),
}));

import { FiscalWeekIndicator } from "../FiscalWeekIndicator";

const open = () => {
  render(<FiscalWeekIndicator />);
  fireEvent.click(screen.getByRole("button", { name: /header\.fiscalWeek\.open/ }));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T15:00:00Z"));
  state.permissions = ["timesheet.create", "timesheet.read"];
  state.statusCalls = [];
  navigate.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("FiscalWeekIndicator", () => {
  it("el 14/12/2026 muestra la semana 12 y no consulta estados con el calendario cerrado", () => {
    render(<FiscalWeekIndicator />);
    const button = screen.getByRole("button", { name: "header.fiscalWeek.open(12|2027)" });
    expect(button).toHaveTextContent("header.fiscalWeek.label(12)");
    expect(button).toHaveTextContent("header.fiscalWeek.short(12)");
    expect(state.statusCalls).toEqual([]);
  });

  it("elegir una fecha abre esa semana en la hoja de tiempo", () => {
    open();
    expect(state.statusCalls).toContain("s1");
    fireEvent.click(screen.getByRole("gridcell", { name: "9" }));
    expect(navigate).toHaveBeenCalledWith("/timesheet?week=2026-12-07");
  });

  it("sin timesheet.create no consulta estados ni muestra leyenda", () => {
    state.permissions = ["timesheet.read"];
    open();
    expect(state.statusCalls.every((id) => id === undefined)).toBe(true);
    expect(screen.queryByText("timesheet.legend.approved")).not.toBeInTheDocument();
  });

  it("sin timesheet.read el calendario es de solo lectura", () => {
    state.permissions = [];
    open();
    fireEvent.click(screen.getByRole("gridcell", { name: "9" }));
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("grid")).toBeInTheDocument();
  });
});
