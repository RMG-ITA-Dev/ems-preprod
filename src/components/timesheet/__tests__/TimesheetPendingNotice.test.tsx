import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// dash_personal (plan_addendum_v1.md §9.2).

const statuses = vi.hoisted(() => ({ data: [] as unknown[] | undefined, calls: [] as unknown[], isError: false }));
vi.mock("@/hooks/useWeekStatuses", () => ({
  useWeekStatuses: (staffId: string | undefined) => {
    statuses.calls.push(staffId);
    return { data: statuses.data, isError: statuses.isError };
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}(${Object.values(opts).join("|")})` : key),
  }),
}));

import { TimesheetPendingNotice } from "../TimesheetPendingNotice";

const range = { start: "2026-09-28", editableStart: "2026-11-30", end: "2026-12-27" };
const week = (week_start: string, status: string) => ({ week_start, status, expected_hours: 40 });
const onGoToCurrent = vi.fn();
const renderNotice = (props: { viewed: Date; autoOpenedWeek?: string | null; range?: typeof range | null }) =>
  render(
    <TimesheetPendingNotice
      staffId="s1"
      range={props.range === undefined ? range : props.range}
      currentWeekStart={props.viewed}
      autoOpenedWeek={props.autoOpenedWeek ?? null}
      onGoToCurrent={onGoToCurrent}
    />,
  );
const key = (name: string) => new RegExp(`timesheet\\.pendingNotice\\.${name}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 28, 10));
  statuses.calls = [];
  statuses.data = [];
  statuses.isError = false;
  onGoToCurrent.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("TimesheetPendingNotice", () => {
  it("explica que abrió una semana con líneas rechazadas y permite ir a la actual", () => {
    statuses.data = [week("2026-12-14", "REJECTED")];
    renderNotice({ viewed: new Date(2026, 11, 14), autoOpenedWeek: "2026-12-14" });
    expect(screen.getByText("timesheet.pendingNotice.openedRejected(12|14/12/2026|18/12/2026)")).toBeInTheDocument();
    expect(screen.queryByText(key("outside"))).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "timesheet.pendingNotice.goToCurrent" }));
    expect(onGoToCurrent).toHaveBeenCalledTimes(1);
  });

  it("si la consulta falla no muestra los datos que quedaron en caché", () => {
    statuses.data = [week("2026-12-14", "DRAFT")];
    statuses.isError = true;
    renderNotice({ viewed: new Date(2026, 11, 14), autoOpenedWeek: "2026-12-14" });
    expect(screen.queryByTestId("timesheet-pending-notice")).not.toBeInTheDocument();
  });

  it("una semana sin enviar usa su propio motivo", () => {
    statuses.data = [week("2026-12-14", "DRAFT")];
    renderNotice({ viewed: new Date(2026, 11, 14), autoOpenedWeek: "2026-12-14" });
    expect(screen.getByText(key("openedNotSubmitted"))).toBeInTheDocument();
  });

  it("sin motivo al ver otra semana o cuando la abierta ya se envió", () => {
    statuses.data = [week("2026-12-14", "PENDING_APPROVAL")];
    const { container } = renderNotice({ viewed: new Date(2026, 11, 14), autoOpenedWeek: "2026-12-14" });
    expect(container).toBeEmptyDOMElement();
  });

  it("lista hasta 6 semanas fuera de plazo y resume el resto", () => {
    statuses.data = ["09-28", "10-05", "10-12", "10-19", "10-26", "11-02", "11-09", "11-16"].map((d) =>
      week(`2026-${d}`, "NOT_SUBMITTED"),
    );
    renderNotice({ viewed: new Date(2026, 11, 28) });
    const text = screen.getByText(key("outside")).textContent!;
    expect(text).toContain("outside(8|");
    expect(text.match(/weekItem/g)).toHaveLength(6);
    expect(text).toContain("timesheet.pendingNotice.weekItem(1|28/09/2026)");
    expect(text).toContain("timesheet.pendingNotice.more(2)");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("avisa que la semana vista está fuera de plazo y no la repite en la lista", () => {
    statuses.data = [week("2026-11-02", "REJECTED"), week("2026-11-09", "DRAFT")];
    renderNotice({ viewed: new Date(2026, 10, 2) });
    expect(screen.getByText("timesheet.pendingNotice.currentOutside")).toBeInTheDocument();
    expect(screen.getByText(key("outside")).textContent).toContain("outside(1|");
    expect(screen.queryByText(key("opened"))).not.toBeInTheDocument();
  });

  it("sin pendientes no muestra nada y quien no carga horas no consulta", () => {
    expect(renderNotice({ viewed: new Date(2026, 11, 28) }).container).toBeEmptyDOMElement();
    statuses.calls = [];
    expect(renderNotice({ viewed: new Date(2026, 11, 28), range: null }).container).toBeEmptyDOMElement();
    expect(statuses.calls).toEqual([undefined]);
  });
});
