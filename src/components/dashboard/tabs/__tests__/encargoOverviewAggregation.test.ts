import { describe, it, expect } from "vitest";
import {
  groupBreakdownByCategory,
  breakdownTotals,
  buildStaffingView,
  buildCategoryOrder,
  formatDmy,
  buildTeamRows,
  formatDaysSince,
  staffingRatioLabel,
  approvalQueueSeverity,
} from "../encargoOverviewAggregation";
import type {
  CategoryTotal,
  EngagementBreakdownRow,
  EngagementTeam,
  StaffingPerson,
} from "../encargoOverviewTypes";

function breakdownRow(overrides: Partial<EngagementBreakdownRow>): EngagementBreakdownRow {
  return {
    category_id: "cat-1",
    category_name: "Senior",
    category_display_order: 1,
    activity_id: "act-1",
    activity_code: "ACT1",
    activity_description: "Actividad Uno",
    budget_hours: 10,
    actual_hours: 5,
    variance_hours: 5,
    ...overrides,
  };
}

describe("groupBreakdownByCategory", () => {
  it("(a) vacío -> []", () => {
    expect(groupBreakdownByCategory([])).toEqual([]);
  });

  it("(b) 2 categorías x 2 actividades -> 2 grupos con subtotales correctos", () => {
    const rows = [
      breakdownRow({ category_id: "cat-1", category_name: "Senior", category_display_order: 1, activity_id: "a1", activity_code: "ACT1", budget_hours: 8, actual_hours: 4, variance_hours: 4 }),
      breakdownRow({ category_id: "cat-1", category_name: "Senior", category_display_order: 1, activity_id: "a2", activity_code: "ACT2", budget_hours: 2, actual_hours: 1, variance_hours: 1 }),
      breakdownRow({ category_id: "cat-2", category_name: "Manager", category_display_order: 2, activity_id: "a3", activity_code: "ACT1", budget_hours: 6, actual_hours: 6, variance_hours: 0 }),
      breakdownRow({ category_id: "cat-2", category_name: "Manager", category_display_order: 2, activity_id: "a4", activity_code: "ACT2", budget_hours: 4, actual_hours: 3, variance_hours: 1 }),
    ];
    const groups = groupBreakdownByCategory(rows);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ category_id: "cat-1", budget_hours: 10, actual_hours: 5, variance_hours: 5 });
    expect(groups[0].activities).toHaveLength(2);
    expect(groups[1]).toMatchObject({ category_id: "cat-2", budget_hours: 10, actual_hours: 9, variance_hours: 1 });
  });

  it("(c) categoría sin presupuesto con horas reales sobrevive con varianza negativa", () => {
    const rows = [
      breakdownRow({ category_id: "cat-b", category_name: "Asistente", category_display_order: 3, budget_hours: 0, actual_hours: 6, variance_hours: -6 }),
    ];
    const groups = groupBreakdownByCategory(rows);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ budget_hours: 0, actual_hours: 6, variance_hours: -6 });
  });

  it("(d) orden por category_display_order y luego activity_code", () => {
    const rows = [
      breakdownRow({ category_id: "cat-2", category_name: "Manager", category_display_order: 2, activity_id: "a1", activity_code: "ACT2" }),
      breakdownRow({ category_id: "cat-1", category_name: "Senior", category_display_order: 1, activity_id: "a2", activity_code: "ACT2" }),
      breakdownRow({ category_id: "cat-1", category_name: "Senior", category_display_order: 1, activity_id: "a3", activity_code: "ACT1" }),
    ];
    const groups = groupBreakdownByCategory(rows);
    expect(groups.map((g) => g.category_id)).toEqual(["cat-1", "cat-2"]);
    expect(groups[0].activities.map((a) => a.activity_code)).toEqual(["ACT1", "ACT2"]);
  });

  it("(e) categoría null no rompe el agrupado y queda al final", () => {
    const rows = [
      breakdownRow({ category_id: null, category_name: null, category_display_order: null }),
      breakdownRow({ category_id: "cat-1", category_name: "Senior", category_display_order: 1 }),
    ];
    const groups = groupBreakdownByCategory(rows);
    expect(groups).toHaveLength(2);
    expect(groups[groups.length - 1].category_id).toBeNull();
  });

  it("no incluye filas 0/0 si nunca se agregaron (el filtro vive en el RPC, no acá)", () => {
    // La función confía en que el RPC ya excluyó budget=0 AND actual=0; acá solo se
    // verifica que agrupar no reintroduce filas -- no hay lógica de filtrado adicional.
    const rows: EngagementBreakdownRow[] = [];
    expect(groupBreakdownByCategory(rows)).toEqual([]);
  });
});

describe("groupBreakdownByCategory + category_totals (D40) y breakdownTotals", () => {
  const totals: CategoryTotal[] = [
    { category_id: "cat-1", category_name: "Senior", display_order: 1, budget_hours: 26, cumulative_hours: 30, over_budget: true },
    { category_id: "cat-2", category_name: "Socio", display_order: 2, budget_hours: 100, cumulative_hours: 0, over_budget: false },
  ];

  it("el presupuesto de la categoría sale de category_totals y no de la suma de sus actividades; marca el sobregiro", () => {
    const rows = [
      breakdownRow({ category_id: "cat-1", activity_id: "a1", budget_hours: 8, actual_hours: 4, variance_hours: 4 }),
      breakdownRow({ category_id: "cat-1", activity_id: "a2", activity_code: "ACT2", budget_hours: 2, actual_hours: 1.25, variance_hours: 0.75 }),
    ];
    const [senior] = groupBreakdownByCategory(rows, totals);
    expect(senior).toMatchObject({ category_id: "cat-1", budget_hours: 26, actual_hours: 5.25, variance_hours: 20.75, over_budget: true });
  });

  it("conserva una categoría presupuestada sin filas de actividad (ejecución 0)", () => {
    const groups = groupBreakdownByCategory(
      [breakdownRow({ category_id: "cat-1", budget_hours: 8, actual_hours: 4, variance_hours: 4 })],
      totals,
    );
    expect(groups.map((g) => g.category_id)).toEqual(["cat-1", "cat-2"]);
    expect(groups[1]).toMatchObject({ budget_hours: 100, actual_hours: 0, variance_hours: 100, over_budget: false, activities: [] });
  });

  it("oculta la categoría sin presupuesto, sin horas del período y sin horas acumuladas (línea de 0 h)", () => {
    const withZeroLines: CategoryTotal[] = [
      ...totals,
      { category_id: "cat-3", category_name: "Director", display_order: 3, budget_hours: 0, cumulative_hours: 0, over_budget: false },
      { category_id: "cat-4", category_name: "Supervisor", display_order: 4, budget_hours: 0, cumulative_hours: 0, over_budget: false },
    ];
    const groups = groupBreakdownByCategory(
      [breakdownRow({ category_id: "cat-1", budget_hours: 8, actual_hours: 4, variance_hours: 4 })],
      withZeroLines,
    );
    expect(groups.map((g) => g.category_name)).toEqual(["Senior", "Socio"]);
  });

  it("conserva la categoría sin presupuesto que tuvo horas en otro período (acumuladas > 0)", () => {
    const groups = groupBreakdownByCategory([], [
      { category_id: "cat-3", category_name: "Director", display_order: 3, budget_hours: 0, cumulative_hours: 12, over_budget: true },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ category_name: "Director", budget_hours: 0, actual_hours: 0 });
    expect(groups[0]).not.toHaveProperty("cumulative_hours");
  });

  it("TOTAL suma cada categoría UNA vez (no las actividades) y conserva las centésimas", () => {
    const rows = [
      breakdownRow({ category_id: "cat-1", activity_id: "a1", actual_hours: 0.1, budget_hours: 5, variance_hours: 4.9 }),
      breakdownRow({ category_id: "cat-1", activity_id: "a2", activity_code: "ACT2", actual_hours: 0.2, budget_hours: 5, variance_hours: 4.8 }),
      breakdownRow({ category_id: "cat-2", category_name: "Socio", category_display_order: 2, activity_id: "a3", actual_hours: 3, budget_hours: 0, variance_hours: -3 }),
    ];
    const groups = groupBreakdownByCategory(rows, totals);
    const sum = breakdownTotals(groups);
    expect(sum).toEqual({ budget_hours: 126, actual_hours: 3.3, variance_hours: 122.7 });
    // 100/100/26 = 226 en presupuesto (ejemplo de decisiones §4.13): cada categoría una vez.
    expect(
      breakdownTotals(
        groupBreakdownByCategory([], [
          { category_id: "a", category_name: "A", display_order: 1, budget_hours: 100, cumulative_hours: 0, over_budget: false },
          { category_id: "b", category_name: "B", display_order: 2, budget_hours: 100, cumulative_hours: 0, over_budget: false },
          { category_id: "c", category_name: "C", display_order: 3, budget_hours: 26, cumulative_hours: 0, over_budget: false },
        ]),
      ).budget_hours,
    ).toBe(226);
  });
});

function person(overrides: Partial<StaffingPerson>): StaffingPerson {
  return {
    staff_id: "s1",
    display_name: "Juan Perez",
    category_id: "cat-a",
    category_name: "Asistente",
    own_category_name: "Asistente",
    is_sqr: false,
    is_partner_exec: false,
    reference_hours: 100,
    has_assignment: true,
    has_budget: true,
    approved: 0,
    pending: 0,
    ...overrides,
  };
}

describe("buildStaffingView", () => {
  // Ejemplo de decisiones §4.13: Asistentes 200 (dos participantes), Socio 26 sin ejecución.
  const people = [
    person({ staff_id: "A", display_name: "Asistente A", approved: 0, pending: 0 }),
    person({ staff_id: "B", display_name: "Asistente B", approved: 40, pending: 10 }),
  ];

  it("agrupa por categoría en el orden del desglose (Socio…Asistente…especialistas) y por nombre dentro de cada una", () => {
    const order = buildCategoryOrder(
      [
        { category_id: "c-socio", category_name: "Socio", display_order: 1, budget_hours: 80, cumulative_hours: 0, over_budget: false },
        { category_id: "c-ger", category_name: "Gerente", display_order: 4, budget_hours: 200, cumulative_hours: 0, over_budget: false },
        { category_id: "c-asi", category_name: "Asistente", display_order: 9, budget_hours: 970, cumulative_hours: 0, over_budget: false },
      ],
      [breakdownRow({ category_id: "c-esp", category_name: "Gerente - Especialista ITA", category_display_order: 12 })],
    );
    const mk = (id: string, name: string, cat: string, catName: string) =>
      person({ staff_id: id, display_name: name, category_id: cat, category_name: catName, approved: 1 });
    const view = buildStaffingView(
      [
        mk("1", "mmanjon", "c-asi", "Asistente"),
        mk("2", "kylopez", "c-esp", "Gerente - Especialista ITA"),
        mk("3", "cherrera", "c-asi", "Asistente"),
        mk("4", "cmunoz", "c-ger", "Gerente"),
        mk("5", "rchumacero", "c-socio", "Socio"),
        mk("6", "sin-orden", "c-x", "Zeta"),
      ],
      null,
      0,
      order,
    );
    expect(view.rows.map((r) => r.display_name)).toEqual([
      "rchumacero",
      "cmunoz",
      "cherrera",
      "mmanjon",
      "kylopez",
      "sin-orden",
    ]);
  });

  it("(f) un participante sin ejecución en la vista sale de la tabla y su referencia va a «fuera del período»", () => {
    const view = buildStaffingView(people, null, 26);
    expect(view.rows.map((r) => r.staff_id)).toEqual(["B"]);
    expect(view.rows[0]).toMatchObject({ approved: 40, pending: 10, executed: 50, reference_hours: 100 });
    expect(view.outOfPeriodBudget).toBe(100);
    expect(view.undistributedBudget).toBe(26);
    // TOTAL de referencia = visibles + fuera del período + sin distribuir = 100 + 100 + 26.
    expect(view.totals).toEqual({ reference: 226, approved: 40, pending: 10, executed: 50 });
  });

  it("(g) cambiar de semana NO redistribuye: la referencia de cada persona es la misma en toda vista", () => {
    const period = buildStaffingView(people, null, 26);
    const week = buildStaffingView(people, [{ staff_id: "A", approved: 5, pending: 0 }], 26);
    expect(week.rows.map((r) => r.staff_id)).toEqual(["A"]);
    expect(week.rows[0].reference_hours).toBe(100);
    expect(period.rows[0].reference_hours).toBe(100);
    expect(week.totals.reference).toBe(period.totals.reference);
  });

  it("con filas de semana, la ejecución sale de la semana y no de people[]", () => {
    const view = buildStaffingView(people, [{ staff_id: "B", approved: 2, pending: 1 }], 0);
    expect(view.rows[0]).toMatchObject({ staff_id: "B", approved: 2, pending: 1, executed: 3 });
  });

  it("semana ausente ([]) no rompe: sin filas y todo el presupuesto queda fuera del período", () => {
    const view = buildStaffingView(people, [], 0);
    expect(view.rows).toEqual([]);
    expect(view.outOfPeriodBudget).toBe(200);
    expect(view.totals).toEqual({ reference: 200, approved: 0, pending: 0, executed: 0 });
  });

  it("un Director imputado a Socio (socio del encargo) participa en Socio y conserva su categoría propia", () => {
    const partner = person({
      staff_id: "P",
      display_name: "Socio Director",
      category_id: "cat-socio",
      category_name: "Socio",
      own_category_name: "Director",
      is_partner_exec: true,
      reference_hours: 80,
      approved: 30,
    });
    const view = buildStaffingView([partner], null, 0);
    expect(view.rows[0]).toMatchObject({ category_name: "Socio", own_category_name: "Director", is_partner_exec: true });
    expect(view.totals.reference).toBe(80);
  });

  it("suma en centésimas: 14,34 + 14,33 + 14,33 = 43", () => {
    const three = [
      person({ staff_id: "1", reference_hours: 14.34, approved: 1 }),
      person({ staff_id: "2", reference_hours: 14.33, approved: 1 }),
      person({ staff_id: "3", reference_hours: 14.33, approved: 1 }),
    ];
    expect(buildStaffingView(three, null, 0).totals.reference).toBe(43);
  });
});

describe("formatDmy", () => {
  it("YYYY-MM-DD -> dd/MM/yyyy sin correr el día", () => {
    expect(formatDmy("2026-12-07")).toBe("07/12/2026");
    expect(formatDmy("2026-12-07T23:30:00Z")).toBe("07/12/2026");
  });
  it("vacío o inválido -> —", () => {
    expect(formatDmy(null)).toBe("—");
    expect(formatDmy("xx")).toBe("—");
  });
});

describe("buildTeamRows", () => {
  it("devuelve los 6 roles en orden fijo, con null donde no hay especialista", () => {
    const team: EngagementTeam = {
      partner: { staff_id: "p1", display_name: "Socio" },
      manager: { staff_id: "m1", display_name: "Gerente" },
      encargado: { staff_id: "e1", display_name: "Encargado" },
      specialist_it: { staff_id: "i1", display_name: "Esp IT" },
      specialist_tax: null,
      sqr: { staff_id: "q1", display_name: "SQR" },
    };
    const rows = buildTeamRows(team);
    // Columna izquierda: Socio, Gerente, Esp. ITA; derecha: SQR, Encargado, Esp. Tax (cuadrícula por filas).
    expect(rows.map((r) => r.role)).toEqual(["partner", "sqr", "manager", "encargado", "specialist_it", "specialist_tax"]);
    expect(rows.find((r) => r.role === "specialist_tax")?.member).toBeNull();
  });
});

describe("formatDaysSince", () => {
  it("null -> never", () => {
    expect(formatDaysSince(null)).toEqual({ kind: "never" });
  });
  it("0 -> today", () => {
    expect(formatDaysSince(0)).toEqual({ kind: "today" });
  });
  it("1 -> daysAgo count=1 (singular en la capa i18n)", () => {
    expect(formatDaysSince(1)).toEqual({ kind: "daysAgo", count: 1 });
  });
  it("N -> daysAgo count=N (plural en la capa i18n)", () => {
    expect(formatDaysSince(9)).toEqual({ kind: "daysAgo", count: 9 });
  });
});

describe("staffingRatioLabel", () => {
  it("3/5", () => {
    expect(staffingRatioLabel(3, 5)).toEqual({ logged: 3, assigned: 5, noAssignments: false });
  });
  it("0/0 -> noAssignments", () => {
    expect(staffingRatioLabel(0, 0)).toEqual({ logged: 0, assigned: 0, noAssignments: true });
  });
});

describe("approvalQueueSeverity", () => {
  // review.md iteración 1, MF-05: sin escalón intermedio -- crítico es exactamente el mismo
  // umbral que ya usa el backend para item.alert (weeks_old >= alert_weeks), decisión del
  // operador ("que no pase de alert_weeks, ya es crítico").
  it("alert=false del backend -> ok", () => {
    expect(approvalQueueSeverity(false)).toBe("ok");
  });
  it("alert=true del backend -> critical", () => {
    expect(approvalQueueSeverity(true)).toBe("critical");
  });
});
