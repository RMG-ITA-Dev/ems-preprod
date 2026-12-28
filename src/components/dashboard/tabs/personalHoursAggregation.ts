import { sumHours } from "@/lib/formatHours";
import { isClientFunction } from "./personalOverviewAggregation";
import type { HoursBucket, PersonalChartItem, PersonalChartWeek } from "./personalOverviewTypes";

// dash_personal (plan_v2.md §8.2): agregación pura de la gráfica de horas. Cada semana tiene dos
// barras con el mismo total: una por encargo y estado, otra por función.

/** Total semanal de referencia de la tarjeta "Esta semana". No interviene en ningún cálculo. */
export const WEEKLY_REFERENCE_HOURS = 40;

export type FunctionGroup = "administrative" | "client";

/** Orden de apilado, de abajo hacia arriba. */
const BUCKET_ORDER: HoursBucket[] = ["approved", "pending", "no_line", "rejected", "saved"];

export interface HoursChartBlock extends PersonalChartItem {
  key: string;
  group: FunctionGroup;
}

export interface HoursChartWeek {
  week_start: string;
  week_end: string;
  total: number;
  /** Barra 1, ordenada desde la base: primero los encargos administrativos. */
  engagementBlocks: HoursChartBlock[];
  /** Barra 2, ordenada desde la base: Administrativas y luego Cliente; sin bloques de 0 h. */
  functionBlocks: { group: FunctionGroup; hours: number }[];
}

export function buildHoursChart(weeks: PersonalChartWeek[]): HoursChartWeek[] {
  return (weeks ?? []).map((week) => {
    const engagementBlocks: HoursChartBlock[] = (week.items ?? [])
      .filter((i) => i.hours > 0)
      .map((i) => ({
        ...i,
        key: `${i.engagement_id}:${i.bucket}`,
        group: isClientFunction(i.function_code) ? ("client" as const) : ("administrative" as const),
      }))
      .sort(
        (a, b) =>
          (a.group === b.group ? 0 : a.group === "administrative" ? -1 : 1) ||
          (a.engagement_code ?? "").localeCompare(b.engagement_code ?? "") ||
          a.engagement_id.localeCompare(b.engagement_id) ||
          BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket),
      );

    const functionBlocks = (["administrative", "client"] as const)
      .map((group) => ({ group, hours: sumHours(engagementBlocks.filter((b) => b.group === group).map((b) => b.hours)) }))
      .filter((b) => b.hours > 0);

    return {
      week_start: week.week_start,
      week_end: week.week_end,
      total: sumHours(engagementBlocks.map((b) => b.hours)),
      engagementBlocks,
      functionBlocks,
    };
  });
}

/** Horas registradas de la semana actual: el total de la última semana de la gráfica. */
export function currentWeekHours(weeks: PersonalChartWeek[], currentWeekStart: string): number {
  const week = (weeks ?? []).find((w) => w.week_start === currentWeekStart);
  return sumHours((week?.items ?? []).map((i) => i.hours));
}
