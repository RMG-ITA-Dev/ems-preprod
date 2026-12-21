import { safeNumber } from "@/lib/queryHelpers";
import { sumHours } from "@/lib/formatHours";
import type {
  CategoryTotal,
  EngagementBreakdownRow,
  EngagementTeam,
  StaffingPerson,
  StaffingWeekRow,
  TeamMember,
} from "./encargoOverviewTypes";

// dash_encargo: funciones puras (sin React ni Supabase) que transforman el payload plano de
// engagement_overview() en la forma que consume EncargoTab. Espeja carteraOverviewAggregation.ts
// (bugs/dashboard/encargo/plan_v2.md §5.3). 261215-horas_usadas (plan_v2 §5): las sumas van en
// centésimas (`sumHours`) para que el TOTAL, los subtotales y el reparto cuadren exactos.

/** Fecha 'YYYY-MM-DD' (o timestamp ISO) -> 'dd/MM/yyyy'. Sin `Date`: no corre un día por zona. */
export function formatDmy(date: string | null | undefined): string {
  if (!date) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
}

export interface GroupedBreakdownCategory {
  category_id: string | null;
  category_name: string | null;
  /** Presupuesto de la categoría: `category_totals` (wo_budget_lines, D40) cuando el payload
   * lo trae; si no, la suma de sus actividades. */
  budget_hours: number;
  /** Ejecutadas del período consultado: suma de sus actividades. */
  actual_hours: number;
  variance_hours: number;
  /** Sobregiro de la categoría sobre la ejecución ACUMULADA de la OT (D27, D43). */
  over_budget: boolean;
  activities: EngagementBreakdownRow[];
}

/** Agrupa el desglose plano de categoría->actividad en categorías con sus actividades
 * anidadas y subtotales (plan_v2.md §4.3/§7.3). Orden: category_display_order (NULLS LAST),
 * luego category_name; las actividades dentro de cada grupo van por activity_code luego
 * activity_id. Una categoría null (no debería ocurrir con datos reales, pero no debe romper
 * el agrupado) cae en un único grupo "sin categoría".
 *
 * 261215-horas_usadas: con `categoryTotals` el presupuesto y el sobregiro de cada categoría
 * salen de `wo_budget_lines` (D40) y no de la suma de actividades; una categoría
 * presupuestada sin filas de actividad se conserva (D4.10), con ejecución 0. */
export function groupBreakdownByCategory(
  rows: EngagementBreakdownRow[],
  categoryTotals?: CategoryTotal[],
): GroupedBreakdownCategory[] {
  type Draft = GroupedBreakdownCategory & { display_order: number | null; budgetSum: number[] };
  const groups = new Map<string, Draft>();
  const totalsByCategory = new Map<string, CategoryTotal>();
  for (const ct of categoryTotals ?? []) totalsByCategory.set(ct.category_id ?? "__none__", ct);

  const draft = (key: string, id: string | null, name: string | null, order: number | null): Draft => {
    let group = groups.get(key);
    if (!group) {
      group = {
        category_id: id,
        category_name: name,
        display_order: order,
        budget_hours: 0,
        actual_hours: 0,
        variance_hours: 0,
        over_budget: false,
        activities: [],
        budgetSum: [],
      };
      groups.set(key, group);
    }
    return group;
  };

  for (const row of rows) {
    const group = draft(row.category_id ?? "__none__", row.category_id, row.category_name, row.category_display_order);
    group.budgetSum.push(safeNumber(row.budget_hours));
    group.activities.push(row);
  }
  for (const [key, ct] of totalsByCategory) {
    draft(key, ct.category_id, ct.category_name, ct.display_order);
  }

  const sortActivities = (a: EngagementBreakdownRow, b: EngagementBreakdownRow) =>
    (a.activity_code ?? "").localeCompare(b.activity_code ?? "") || a.activity_id.localeCompare(b.activity_id);

  return Array.from(groups.entries())
    .map(([key, group]) => {
      const ct = totalsByCategory.get(key);
      const actual = sumHours(group.activities.map((a) => a.actual_hours));
      const budget = ct ? safeNumber(ct.budget_hours) : sumHours(group.budgetSum);
      const { budgetSum: _budgetSum, ...rest } = group;
      return {
        ...rest,
        budget_hours: budget,
        actual_hours: actual,
        variance_hours: sumHours([budget, -actual]),
        over_budget: ct?.over_budget === true,
        activities: [...group.activities].sort(sortActivities),
        // Ejecutadas en toda la vida de la OT: solo decide si la categoría se oculta.
        cumulative_hours: ct ? safeNumber(ct.cumulative_hours) : 0,
      };
    })
    // Las líneas de la OT con 0 h se conservan en la base (paso 95), pero una categoría sin
    // presupuesto, sin horas del período y sin horas acumuladas no aporta nada a la tabla.
    .filter((g) => !(g.budget_hours === 0 && g.actual_hours === 0 && g.cumulative_hours === 0))
    .sort((a, b) => {
      if (a.display_order == null && b.display_order == null) {
        return (a.category_name ?? "").localeCompare(b.category_name ?? "");
      }
      if (a.display_order == null) return 1;
      if (b.display_order == null) return -1;
      return a.display_order - b.display_order || (a.category_name ?? "").localeCompare(b.category_name ?? "");
    })
    .map(({ display_order: _display_order, cumulative_hours: _cumulative_hours, ...group }) => group);
}

/** Fila TOTAL del desglose: cada categoría se suma UNA vez (CA-36); las actividades no
 * entran, porque ya están dentro del subtotal de su categoría. */
export function breakdownTotals(groups: GroupedBreakdownCategory[]): {
  budget_hours: number;
  actual_hours: number;
  variance_hours: number;
} {
  const budget = sumHours(groups.map((g) => g.budget_hours));
  const actual = sumHours(groups.map((g) => g.actual_hours));
  return { budget_hours: budget, actual_hours: actual, variance_hours: sumHours([budget, -actual]) };
}

export interface StaffingViewRow extends StaffingPerson {
  /** Aprobadas / pendientes de la vista (período o semana). */
  approved: number;
  pending: number;
  executed: number;
}

export interface StaffingView {
  rows: StaffingViewRow[];
  /** Presupuesto referencial de quienes participan de la OT pero no tienen ejecución en la vista (D32). */
  outOfPeriodBudget: number;
  /** Presupuesto de categorías sin ningún participante (D25, D32). */
  undistributedBudget: number;
  totals: { reference: number; approved: number; pending: number; executed: number };
}

/** Orden de exhibición de cada categoría (`display_order`), el mismo del desglose por
 * categoría y actividad: Socio, SQR, Director, Gerente… hasta los especialistas. */
export function buildCategoryOrder(
  categoryTotals: CategoryTotal[] | null | undefined,
  breakdown: EngagementBreakdownRow[] | null | undefined,
): Map<string, number> {
  const order = new Map<string, number>();
  for (const row of breakdown ?? []) {
    if (row.category_id && row.category_display_order != null) order.set(row.category_id, row.category_display_order);
  }
  for (const ct of categoryTotals ?? []) {
    if (ct.category_id && ct.display_order != null) order.set(ct.category_id, ct.display_order);
  }
  return order;
}

/** Arma la tabla de Staffing de una vista (período o semana) -- plan_v2.md §3.4/§7.2.
 * `people` trae a TODOS los participantes de la vida de la OT con su presupuesto referencial
 * (que no cambia con el filtro, D23/CA-50); la vista solo decide quién aparece: los que tienen
 * ejecución en ella. El resto suma a «fuera del período». Con `weekRows` la ejecución sale de la
 * semana; sin él, del rango consultado (`people[].approved/pending`).
 * Orden: agrupado por categoría en el orden del desglose (`categoryOrder`; sin orden conocido,
 * al final) y, dentro de cada categoría, por nombre.
 * TOTAL de referencia = visibles + fuera del período + sin distribuir = presupuesto de la OT. */
export function buildStaffingView(
  people: StaffingPerson[],
  weekRows: StaffingWeekRow[] | null | undefined,
  undistributedHours: number,
  categoryOrder?: ReadonlyMap<string, number>,
): StaffingView {
  const byStaff = weekRows ? new Map(weekRows.map((r) => [r.staff_id, r])) : null;
  const visible: StaffingViewRow[] = [];
  const hidden: StaffingPerson[] = [];

  for (const person of people) {
    const source = byStaff ? byStaff.get(person.staff_id) : person;
    const approved = safeNumber(source?.approved);
    const pending = safeNumber(source?.pending);
    const executed = sumHours([approved, pending]);
    if (executed > 0) visible.push({ ...person, approved, pending, executed });
    else hidden.push(person);
  }

  const rank = (p: StaffingPerson) =>
    (p.category_id ? categoryOrder?.get(p.category_id) : undefined) ?? Number.POSITIVE_INFINITY;
  visible.sort(
    (a, b) =>
      (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1) ||
      (a.category_name ?? "").localeCompare(b.category_name ?? "") ||
      a.display_name.localeCompare(b.display_name),
  );

  const outOfPeriodBudget = sumHours(hidden.map((p) => p.reference_hours));
  const undistributedBudget = safeNumber(undistributedHours);
  return {
    rows: visible,
    outOfPeriodBudget,
    undistributedBudget,
    totals: {
      reference: sumHours([...visible.map((r) => r.reference_hours), outOfPeriodBudget, undistributedBudget]),
      approved: sumHours(visible.map((r) => r.approved)),
      pending: sumHours(visible.map((r) => r.pending)),
      executed: sumHours(visible.map((r) => r.executed)),
    },
  };
}

export type TeamRoleKey = "partner" | "manager" | "encargado" | "specialist_it" | "specialist_tax" | "sqr";

export interface TeamRow {
  role: TeamRoleKey;
  member: TeamMember | null;
}

// La tarjeta llena una cuadrícula de 2 columnas por filas: izquierda Socio, Gerente, Esp. ITA;
// derecha SQR, Encargado, Esp. Tax.
const TEAM_ROLE_ORDER: TeamRoleKey[] = ["partner", "sqr", "manager", "encargado", "specialist_it", "specialist_tax"];

/** Los 6 roles formales del encargo, en orden fijo de exhibición (plan_v2.md §4.4/§8.1). */
export function buildTeamRows(team: EngagementTeam): TeamRow[] {
  return TEAM_ROLE_ORDER.map((role) => ({ role, member: team[role] }));
}

export type DaysSinceLabel = { kind: "never" } | { kind: "today" } | { kind: "daysAgo"; count: number };

/** Traduce kpis.last_time_entry/last_approval.days a un token consumible por i18n
 * (kpi.never/kpi.today/kpi.daysAgo con plural _one/_other) -- este módulo no importa
 * react-i18next a propósito. */
export function formatDaysSince(days: number | null): DaysSinceLabel {
  if (days === null) return { kind: "never" };
  if (days <= 0) return { kind: "today" };
  return { kind: "daysAgo", count: days };
}

export interface StaffingRatioLabel {
  logged: number;
  assigned: number;
  noAssignments: boolean;
}

/** KPI Staffing (§4.1): fracción "Cargado > 0 / asignados" de una semana. */
export function staffingRatioLabel(logged: number, assigned: number): StaffingRatioLabel {
  return { logged, assigned, noAssignments: assigned === 0 };
}

export type ApprovalQueueSeverity = "ok" | "critical";

/** Cola de Aprobación: severidad visual del badge de antigüedad de cada persona (review.md
 * iteración 1, MF-05 -- decisión del operador). "critical" es exactamente `item.alert` tal
 * como lo calcula el backend (weeks_old >= alert_weeks, mismo umbral que kpis.pending_
 * approval.aged_hours) -- no hay un escalón intermedio ni un múltiplo adicional: para el
 * negocio, llegar a alert_weeks (3 por defecto) YA es crítico. */
export function approvalQueueSeverity(alert: boolean): ApprovalQueueSeverity {
  return alert ? "critical" : "ok";
}
