import { sumHours } from "@/lib/formatHours";
import { safeNumber } from "@/lib/queryHelpers";
import { clientLabel, isClientFunction } from "./personalOverviewAggregation";
import type {
  PersonalCurrency,
  PersonalEngagementRef,
  PersonalHistoryExpense,
  PersonalHistoryPayload,
} from "./personalOverviewTypes";

// dash_personal (plan_v2.md §8.2): filtros y agrupaciones puras del Análisis histórico. La tabla,
// los totales y el Excel salen de estas mismas filas.

export type HistoryGroupFilter = "all" | "administrative" | "client";
export type HistoryView = "week" | "month";

export const ALL_PERIODS = "all";

export interface HistoryFilters {
  group: HistoryGroupFilter;
  search: string;
  view: HistoryView;
  /** Clave de período (lunes de la semana o día 1 del mes) o ALL_PERIODS. */
  period: string;
}

export const DEFAULT_HISTORY_FILTERS: HistoryFilters = { group: "all", search: "", view: "month", period: ALL_PERIODS };

export interface HistoryHoursRow {
  period: string;
  engagement: PersonalEngagementRef;
  hours: number;
}

export interface HistoryExpenseRow extends PersonalHistoryExpense {
  period: string;
  engagement: PersonalEngagementRef;
}

/** Minúsculas y sin acentos. */
function normalize(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function monthKey(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** Lunes de la semana de una fecha 'YYYY-MM-DD', en UTC (sin corrimiento por zona horaria). */
function weekKey(date: string): string {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  utc.setUTCDate(utc.getUTCDate() - ((utc.getUTCDay() + 6) % 7));
  return utc.toISOString().slice(0, 10);
}

/** Encargos que pasan el filtro de función y la búsqueda (código, nombre corto o legal). */
function matchingEngagements(
  payload: PersonalHistoryPayload,
  filters: Pick<HistoryFilters, "group" | "search">,
): Map<string, PersonalEngagementRef> {
  const needle = normalize(filters.search);
  return new Map(
    (payload.engagements ?? [])
      .filter((e) => {
        if (filters.group !== "all" && isClientFunction(e.function_code) !== (filters.group === "client")) return false;
        if (!needle) return true;
        // Se busca por lo mismo que se ve: en administrativos, el nombre del encargo y no el cliente.
        return [e.engagement_code, clientLabel(e), isClientFunction(e.function_code) ? e.client_legal_name : null].some(
          (v) => normalize(v).includes(needle),
        );
      })
      .map((e) => [e.engagement_id, e]),
  );
}

/** Horas sumadas por período (semana o mes) y encargo, de lo más reciente a lo más antiguo. */
export function filterHours(payload: PersonalHistoryPayload, filters: HistoryFilters): HistoryHoursRow[] {
  const engagements = matchingEngagements(payload, filters);
  const grouped = new Map<string, { period: string; engagement: PersonalEngagementRef; values: number[] }>();
  for (const row of payload.hours ?? []) {
    const engagement = engagements.get(row.engagement_id);
    if (!engagement) continue;
    const period = filters.view === "week" ? row.week_start : row.month_start;
    if (filters.period !== ALL_PERIODS && period !== filters.period) continue;
    const key = `${period}:${row.engagement_id}`;
    const current = grouped.get(key) ?? { period, engagement, values: [] };
    current.values.push(safeNumber(row.hours));
    grouped.set(key, current);
  }
  return [...grouped.values()]
    .map(({ period, engagement, values }) => ({ period, engagement, hours: sumHours(values) }))
    .sort(
      (a, b) =>
        b.period.localeCompare(a.period) ||
        (a.engagement.engagement_code ?? "").localeCompare(b.engagement.engagement_code ?? ""),
    );
}

/** Gastos filtrados. El período sale de la fecha del gasto. */
export function filterExpenses(payload: PersonalHistoryPayload, filters: HistoryFilters): HistoryExpenseRow[] {
  const engagements = matchingEngagements(payload, filters);
  const rows: HistoryExpenseRow[] = [];
  for (const expense of payload.expenses ?? []) {
    const engagement = engagements.get(expense.engagement_id);
    if (!engagement) continue;
    const period = filters.view === "week" ? weekKey(expense.expense_date) : monthKey(expense.expense_date);
    if (filters.period !== ALL_PERIODS && period !== filters.period) continue;
    rows.push({ ...expense, period, engagement });
  }
  return rows.sort((a, b) => b.expense_date.localeCompare(a.expense_date) || a.fre_id.localeCompare(b.fre_id));
}

/** Períodos con datos (horas o gastos), del más reciente al más antiguo. Es la unión porque el
 * período interno se comparte entre las dos pestañas. */
export function periodOptions(payload: PersonalHistoryPayload, view: HistoryView): string[] {
  const keys = [
    ...(payload.hours ?? []).map((r) => (view === "week" ? r.week_start : r.month_start)),
    ...(payload.expenses ?? []).map((e) => (view === "week" ? weekKey(e.expense_date) : monthKey(e.expense_date))),
  ];
  return [...new Set(keys)].sort((a, b) => b.localeCompare(a));
}

/** Importes por moneda; BOB y USD nunca se suman entre sí. */
export function totalsByCurrency(rows: PersonalHistoryExpense[]): Record<PersonalCurrency, number> {
  const sum = (currency: PersonalCurrency) =>
    sumHours(rows.filter((r) => r.currency === currency).map((r) => safeNumber(r.amount)));
  return { BOB: sum("BOB"), USD: sum("USD") };
}
