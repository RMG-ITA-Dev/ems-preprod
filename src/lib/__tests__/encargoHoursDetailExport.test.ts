import { describe, it, expect } from "vitest";
import {
  activityLabel,
  groupByCategory,
  reportTotals,
  toReportRows,
} from "@/lib/encargoHoursDetailExport";
import type { HoursDetailRow } from "@/components/dashboard/tabs/encargoOverviewTypes";

// 261215-horas_usadas (plan_v2 §9, CA-59..66): el detalle parte de las filas de
// engagement_hours_detail; rechazadas aparte (no suman), actividad, subtotales, total = filtrado.
// Orden: categoría (orden del desglose) -> persona -> semana -> actividad. El Excel vive en
// encargoHoursReportXlsx (pruebas propias).

function row(overrides: Partial<HoursDetailRow> & { staff_id: string }): HoursDetailRow {
  return {
    staff_name: "Ana Gomez",
    category_id: "cat-senior",
    category_name: "Senior",
    category_display_order: 3,
    activity_id: "act-1",
    activity_code: "A01",
    activity_description: "Planificación",
    week_start: "2026-12-07",
    approved: 8,
    pending: 2,
    rejected: 0,
    own_category_name: "Senior",
    is_partner_exec: false,
    ...overrides,
  };
}

describe("toReportRows", () => {
  it("ejecutadas = aprobadas + pendientes; las rechazadas van aparte y no suman (D10)", () => {
    const [r] = toReportRows([row({ staff_id: "s1", approved: 8, pending: 2.25, rejected: 3 })]);
    expect(r).toMatchObject({ approvedHours: 8, pendingHours: 2.25, rejectedHours: 3, executedHours: 10.25 });
  });

  it("(R2-03) las cantidades no finitas o inválidas cuentan como 0 (safeNumber)", () => {
    const [r] = toReportRows([
      row({ staff_id: "s1", approved: Infinity as unknown as number, pending: "x" as unknown as number, rejected: null as unknown as number }),
    ]);
    expect(r).toMatchObject({ approvedHours: 0, pendingHours: 0, rejectedHours: 0, executedHours: 0 });
  });

  it("semana y FY salen de la numeración fiscal (07/12/2026 = semana 11, FY 2027), no de la ISO", () => {
    const [r] = toReportRows([row({ staff_id: "s1", week_start: "2026-12-07" })]);
    expect(r.weekNumber).toBe(11);
    expect(r.fiscalYear).toBe(2027);
  });

  it("categoría NULL -> rótulo «sin clasificar» y conserva la fila (D21)", () => {
    const [r] = toReportRows([row({ staff_id: "s1", category_id: null, category_name: null })], "Sin clasificar");
    expect(r.categoryName).toBe("Sin clasificar");
  });

  it("conserva el socio del encargo con su categoría profesional para la indicación en pantalla", () => {
    const [r] = toReportRows([
      row({ staff_id: "s1", category_name: "Socio", own_category_name: "Director", is_partner_exec: true }),
    ]);
    expect(r).toMatchObject({ categoryName: "Socio", ownCategoryName: "Director", isPartnerExec: true });
  });

  it("ordena por categoría (orden del desglose), persona, semana y actividad: las categorías no se intercalan", () => {
    const rows = toReportRows([
      row({ staff_id: "s2", week_start: "2026-12-14", staff_name: "Zoe" }),
      row({ staff_id: "s1", week_start: "2026-12-07", staff_name: "Zoe", category_name: "Asistente", category_display_order: 8 }),
      row({ staff_id: "s3", week_start: "2026-12-14", staff_name: "Beto", category_name: "Socio", category_display_order: 1 }),
      row({ staff_id: "s4", week_start: "2026-12-07", staff_name: "Ana", category_name: "Asistente", category_display_order: 8 }),
      row({ staff_id: "s5", week_start: "2026-12-07", staff_name: "Ana", category_name: "Asistente", category_display_order: 8, activity_code: "A00" }),
    ]);
    expect(rows.map((r) => r.staffId)).toEqual(["s3", "s2", "s5", "s4", "s1"]);
    // Agrupado: cada categoría queda en un solo bloque, en el orden del desglose.
    expect(groupByCategory(rows).map((g) => g.categoryName)).toEqual(["Socio", "Senior", "Asistente"]);
  });

  it("una categoría sin orden conocido va al final", () => {
    const rows = toReportRows([
      row({ staff_id: "s1", category_name: "Rara", category_display_order: null }),
      row({ staff_id: "s2", category_name: "Socio", category_display_order: 1 }),
    ]);
    expect(rows.map((r) => r.staffId)).toEqual(["s2", "s1"]);
  });
});

describe("activityLabel", () => {
  it("«código — nombre», o lo que exista", () => {
    expect(activityLabel({ activityCode: "A01", activityName: "Planificación" })).toBe("A01 — Planificación");
    expect(activityLabel({ activityCode: "A01", activityName: "" })).toBe("A01");
    expect(activityLabel({ activityCode: "", activityName: "" })).toBe("—");
  });
});

describe("groupByCategory / reportTotals", () => {
  const rows = toReportRows([
    row({ staff_id: "s1", approved: 0.1, pending: 0, rejected: 1 }),
    row({ staff_id: "s2", approved: 0.2, pending: 4.5, rejected: 0 }),
    row({ staff_id: "s3", category_name: "Socio", category_display_order: 1, approved: 6, pending: 0, rejected: 2 }),
  ]);

  it("subtotales por categoría con sumas exactas en centésimas", () => {
    const groups = groupByCategory(rows);
    const senior = groups.find((g) => g.categoryName === "Senior")!;
    expect(senior).toMatchObject({ approvedSubtotal: 0.3, pendingSubtotal: 4.5, rejectedSubtotal: 1, executedSubtotal: 4.8 });
    expect(groups.find((g) => g.categoryName === "Socio")).toMatchObject({ executedSubtotal: 6, rejectedSubtotal: 2 });
  });

  it("total = suma de las filas recibidas (las filtradas) y rechazadas no entran en ejecutadas", () => {
    expect(reportTotals(rows)).toEqual({ approved: 6.3, pending: 4.5, rejected: 3, executed: 10.8 });
    expect(reportTotals(rows.filter((r) => r.categoryName === "Socio"))).toEqual({
      approved: 6,
      pending: 0,
      rejected: 2,
      executed: 6,
    });
  });
});
