import { describe, it, expect } from "vitest";
import {
  ALL_PERIODS,
  DEFAULT_HISTORY_FILTERS,
  filterExpenses,
  filterHours,
  periodOptions,
  totalsByCurrency,
  type HistoryFilters,
} from "../personalHistoryAggregation";
import type { PersonalHistoryPayload } from "../personalOverviewTypes";

// dash_personal (plan_v2.md §9.2): filtros, períodos y monedas del histórico.

const eng = (id: string, code: string, short: string | null, legal: string, fn: 0 | 1 | null) => ({
  engagement_id: id,
  engagement_code: code,
  engagement_name: null, client_short_name: short,
  client_legal_name: legal,
  function_code: fn,
});
const expense = (id: string, engagement_id: string, date: string, currency: "BOB" | "USD", amount: number) => ({
  fre_id: id,
  engagement_id,
  request_number: "SF-1",
  expense_date: date,
  status: "aprobado_gerente",
  currency,
  amount,
  description: null,
});

const payload: PersonalHistoryPayload = {
  meta: { has_staff_record: true, history_start: "2026-09-01", history_end: "2026-09-30", through: "2026-10-04" },
  engagements: [
    eng("e1", "002", "Ñandú", "Compañía Andina S.A.", 1),
    eng("e2", "ADM-1", null, "Interno", 0),
  ],
  hours: [
    // Misma semana repartida en dos meses.
    { engagement_id: "e1", week_start: "2026-09-28", month_start: "2026-09-01", hours: 2 },
    { engagement_id: "e1", week_start: "2026-09-28", month_start: "2026-10-01", hours: 6 },
    // Mismo número de semana en otro año.
    { engagement_id: "e1", week_start: "2025-09-29", month_start: "2025-09-01", hours: 4 },
    { engagement_id: "e2", week_start: "2026-09-28", month_start: "2026-10-01", hours: 1 },
  ],
  expenses: [
    expense("x1", "e1", "2026-10-01", "BOB", 100),
    expense("x2", "e1", "2026-09-28", "USD", 7),
    expense("x3", "e2", "2026-09-10", "BOB", 0.5),
  ],
};
const filters = (over: Partial<HistoryFilters>): HistoryFilters => ({ ...DEFAULT_HISTORY_FILTERS, ...over });

describe("filterHours / filterExpenses", () => {
  it.each(["002", "ñandu", "NANDÚ", "compania andina"])("busca '%s' sin mayúsculas ni acentos", (search) => {
    const rows = filterHours(payload, filters({ search }));
    expect(new Set(rows.map((r) => r.engagement.engagement_id))).toEqual(new Set(["e1"]));
  });

  it("el filtro de función afecta horas y gastos", () => {
    expect(filterHours(payload, filters({ group: "administrative" })).map((r) => r.hours)).toEqual([1]);
    expect(filterExpenses(payload, filters({ group: "administrative" })).map((r) => r.fre_id)).toEqual(["x3"]);
    expect(filterExpenses(payload, filters({ group: "client" })).map((r) => r.fre_id)).toEqual(["x1", "x2"]);
  });

  it("vista semana: une los dos meses; vista mes: los separa", () => {
    const byWeek = filterHours(payload, filters({ view: "week", group: "client" }));
    expect(byWeek.map((r) => [r.period, r.hours])).toEqual([
      ["2026-09-28", 8],
      ["2025-09-29", 4],
    ]);
    const byMonth = filterHours(payload, filters({ view: "month", group: "client" }));
    expect(byMonth.map((r) => [r.period, r.hours])).toEqual([
      ["2026-10-01", 6],
      ["2026-09-01", 2],
      ["2025-09-01", 4],
    ]);
  });

  it("el período interno usa la fecha del gasto", () => {
    expect(filterExpenses(payload, filters({ period: "2026-10-01" })).map((r) => r.fre_id)).toEqual(["x1"]);
    expect(filterExpenses(payload, filters({ view: "week", period: "2026-09-28" })).map((r) => r.fre_id)).toEqual([
      "x1",
      "x2",
    ]);
    expect(filterExpenses(payload, filters({ period: ALL_PERIODS }))).toHaveLength(3);
  });

  it("periodOptions une horas y gastos, del más reciente al más antiguo", () => {
    expect(periodOptions(payload, "month")).toEqual(["2026-10-01", "2026-09-01", "2025-09-01"]);
    expect(periodOptions(payload, "week")).toEqual(["2026-09-28", "2026-09-07", "2025-09-29"]);
  });

  it("BOB y USD nunca se suman", () => {
    expect(totalsByCurrency(payload.expenses)).toEqual({ BOB: 100.5, USD: 7 });
  });
});
