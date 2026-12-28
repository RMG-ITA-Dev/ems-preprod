import { describe, it, expect } from "vitest";
import { buildHoursChart, currentWeekHours, WEEKLY_REFERENCE_HOURS } from "../personalHoursAggregation";
import type { HoursBucket, PersonalChartItem } from "../personalOverviewTypes";

// dash_personal (plan_v2.md §9.2): las dos barras suman lo mismo y las Administrativas van en la base.

function item(id: string, code: string, fn: 0 | 1 | 2 | 3 | null, bucket: HoursBucket, hours: number): PersonalChartItem {
  return {
    engagement_id: id,
    engagement_code: code,
    engagement_name: null, client_short_name: "C",
    client_legal_name: "C",
    function_code: fn,
    bucket,
    hours,
  };
}
const week = (items: PersonalChartItem[]) => ({ week_start: "2026-09-21", week_end: "2026-09-27", items });

describe("buildHoursChart", () => {
  it("8 h administrativas + 32 h de cliente: ambas barras suman 40 con la base administrativa", () => {
    const [w] = buildHoursChart([
      week([item("c", "A-CLIENTE", 1, "approved", 32), item("a", "Z-ADMIN", 0, "saved", 8)]),
    ]);
    expect(w.total).toBe(40);
    expect(w.engagementBlocks.map((b) => [b.engagement_id, b.group])).toEqual([
      ["a", "administrative"],
      ["c", "client"],
    ]);
    expect(w.functionBlocks).toEqual([
      { group: "administrative", hours: 8 },
      { group: "client", hours: 32 },
    ]);
  });

  it("orden estable por código, id y estado; NULL es Cliente; 2 y 3 son Administrativas", () => {
    const [w] = buildHoursChart([
      week([
        item("2", "B", null, "saved", 1),
        item("1", "A", 1, "saved", 1),
        item("1", "A", 1, "approved", 1),
        item("3", "C", 2, "pending", 1),
        item("4", "D", 3, "pending", 1),
      ]),
    ]);
    expect(w.engagementBlocks.map((b) => `${b.engagement_code}:${b.bucket}`)).toEqual([
      "C:pending",
      "D:pending",
      "A:approved",
      "A:saved",
      "B:saved",
    ]);
  });

  it("las fracciones no desajustan los totales y los bloques de 0 h no se dibujan", () => {
    const [w] = buildHoursChart([
      week([item("1", "A", 1, "saved", 0.1), item("2", "B", 0, "saved", 0.2), item("3", "C", 1, "saved", 0)]),
    ]);
    expect(w.total).toBe(0.3);
    expect(w.engagementBlocks).toHaveLength(2);
    expect(w.functionBlocks.reduce((s, b) => s + b.hours, 0)).toBeCloseTo(w.total, 10);
  });

  it("currentWeekHours toma la semana actual y la referencia es fija", () => {
    expect(currentWeekHours([week([item("1", "A", 1, "saved", 32)])], "2026-09-21")).toBe(32);
    expect(currentWeekHours([], "2026-09-21")).toBe(0);
    expect(WEEKLY_REFERENCE_HOURS).toBe(40);
  });
});
