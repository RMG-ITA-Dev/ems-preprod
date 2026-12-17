// dash_encargo: contrato de datos de la pestaña "Encargo" (payload de engagement_overview())
// + el factory "vacío seguro". Sigue el patrón de carteraOverviewTypes.ts (dash_cartera,
// bugs/dashboard/cartera/plan_v2.md §5.3): archivo sin imports de React ni de Supabase, para
// que cualquier módulo que importe solo tipos/el factory no arrastre esas dependencias.
// Contrato exacto: bugs/dashboard/encargo/plan_v2.md §7.3.

export interface DashboardEngagementItem {
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string;
  client_legal_name: string;
  end_date: string | null;
  /** 261215-horas_usadas §7.1: el selector pide los finalizados con `p_include_finalized`. */
  is_finalized?: boolean;
}

/** 261215-horas_usadas §7.2: modo del rango consultado. `full` = encargo completo (fechas NULL). */
export type EngagementRangeMode = "full" | "period";

export type EngagementBudgetStatus = "approved" | "none";

/** Horas ejecutadas posteriores al corte (semana actual): el aviso con el botón «Ver» (D41). */
export interface LaterHours {
  hours: number;
  first_date: string;
  last_date: string;
}

export interface EngagementOverviewMeta {
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string;
  client_legal_name: string;
  role_key: string;
  today: string; // YYYY-MM-DD (America/La_Paz)
  week_start: string;
  prev_week_start: string;
  period_start: string;
  period_end: string;
  alert_weeks: number;
  selected_accessible: boolean;
  range_mode?: EngagementRangeMode;
  /** Último día incluido en el acumulado (semana actual o fin del encargo). */
  cumulative_through?: string | null;
  /** Hay ejecutadas dentro de [inicio, corte] que quedan fuera del rango consultado. */
  is_partial?: boolean;
  is_finalized?: boolean;
  budget_status?: EngagementBudgetStatus;
  later_hours?: LaterHours | null;
  wo_id?: string | null;
}

export interface TeamMember {
  staff_id: string;
  display_name: string;
}

export interface EngagementTeam {
  partner: TeamMember | null;
  manager: TeamMember | null;
  encargado: TeamMember | null;
  specialist_it: TeamMember | null;
  specialist_tax: TeamMember | null;
  sqr: TeamMember | null;
}

export interface EngagementBreakdownRow {
  category_id: string | null;
  category_name: string | null;
  category_display_order: number | null;
  activity_id: string;
  activity_code: string | null;
  activity_description: string | null;
  budget_hours: number;
  actual_hours: number;
  variance_hours: number;
}

/** Total de una categoría (`wo_budget_lines`, D40): el presupuesto vigente y la ejecución
 * acumulada de toda la OT. `over_budget` marca el sobregiro de la categoría. */
export interface CategoryTotal {
  category_id: string | null;
  category_name: string | null;
  display_order: number | null;
  budget_hours: number;
  cumulative_hours: number;
  over_budget: boolean;
}

/** Participante de la vida de la OT. `approved`/`pending` son las del rango consultado;
 * `reference_hours` es su presupuesto referencial de toda la OT (§3.4). */
export interface StaffingPerson {
  staff_id: string;
  display_name: string;
  category_id: string | null;
  /** Categoría de ejecución (SQR, socio del encargo imputado a Socio, o la profesional). */
  category_name: string | null;
  /** Categoría profesional de la persona. */
  own_category_name: string | null;
  is_sqr: boolean;
  is_partner_exec: boolean;
  reference_hours: number;
  has_assignment: boolean;
  has_budget: boolean;
  approved: number;
  pending: number;
}

export interface StaffingWeekRow {
  staff_id: string;
  approved: number;
  pending: number;
}

/** Semana actual y cada semana con ejecución (§7.2). El número fiscal NO viaja: sale de
 * `getWeekDisplayInfo(week_start)`. */
export interface StaffingWeek {
  week_start: string;
  week_end: string;
  is_current: boolean;
  rows: StaffingWeekRow[];
}

export interface EngagementStaffing {
  undistributed_hours: number;
  people: StaffingPerson[];
  weeks: StaffingWeek[];
}

export type ExpenseStatus = "revisado_asistente" | "pendiente_aprobacion" | "aprobado_gerente";

export interface ExpenseItem {
  fre_id: string;
  expense_date: string;
  description: string | null;
  amount: number;
  currency: string;
  amount_bob: number;
  status: ExpenseStatus;
}

export type RequestDisplayStatus =
  | "pendiente_gerente"
  | "aprobado_pendiente_desembolso"
  | "desembolsado"
  | "observado"
  | "rechazado";

export interface RequestItem {
  fr_wo_id: string;
  fund_request_id: string;
  request_number: string | null;
  allocated_amount: number;
  currency: string;
  allocated_amount_bob: number;
  display_status: RequestDisplayStatus;
  decided_at: string | null;
  submitted_at: string;
}

export interface EngagementExpenses {
  budget_bob: number;
  executed_bob: number;
  executed_percent: number;
  approved: ExpenseItem[];
  pending: ExpenseItem[];
  requests: RequestItem[];
}

export interface ApprovalQueueItem {
  staff_id: string;
  staff_name: string;
  hours: number;
  weeks_old: number;
  alert: boolean;
}

export interface ApprovalQueue {
  total_hours: number;
  distinct_people: number;
  items: ApprovalQueueItem[];
}

export interface EngagementOverviewKpis {
  staffing: {
    current: { logged: number; assigned: number };
    previous: { logged: number; assigned: number };
  };
  pending_approval: { last_week_hours: number; aged_hours: number };
  last_time_entry: { date: string | null; days: number | null };
  last_approval: { date: string | null; days: number | null };
}

/** Consumo (§7.2). Sin presupuesto vigente (`budget_status = 'none'`): `budget_hours`,
 * `remaining_hours` y `consumed_percent` llegan null y `over_budget` es false. */
export interface EngagementBudgetBlock {
  budget_hours: number | null;
  approved_hours: number;
  pending_hours: number;
  /** Ejecutadas del período consultado (aprobadas + pendientes). */
  actual_hours: number;
  /** Ejecutadas acumuladas de la OT hasta el corte. */
  cumulative_hours: number;
  remaining_hours: number | null;
  consumed_percent: number | null;
  over_budget: boolean;
}

export interface EngagementOverviewDetail {
  kpis: EngagementOverviewKpis;
  budget: EngagementBudgetBlock;
  breakdown: EngagementBreakdownRow[];
  category_totals: CategoryTotal[];
  team: EngagementTeam;
  staffing: EngagementStaffing;
  expenses: EngagementExpenses;
  approval_queue: ApprovalQueue;
}

export interface EngagementOverviewPayload {
  meta: EngagementOverviewMeta;
  detail: EngagementOverviewDetail | null;
}

/** Payload "vacío seguro": usado mientras no hay datos (data: null) para que EncargoTab
 * pueda renderizar sin ramificar por null en cada bloque. */
export function emptyEngagementOverviewPayload(): EngagementOverviewPayload {
  return {
    meta: {
      engagement_id: "",
      engagement_code: null,
      engagement_name: "",
      client_legal_name: "",
      role_key: "",
      today: new Date().toISOString().slice(0, 10),
      week_start: "",
      prev_week_start: "",
      period_start: "",
      period_end: "",
      alert_weeks: 3,
      selected_accessible: false,
      range_mode: "full",
      cumulative_through: null,
      is_partial: false,
      is_finalized: false,
      budget_status: "none",
      later_hours: null,
      wo_id: null,
    },
    detail: null,
  };
}

// ---------------------------------------------------------------------------------------
// 261215-horas_usadas §7.3: contrato de engagement_hours_detail(p_engagement_id, p_start,
// p_end). Una fila por persona × categoría de ejecución × actividad × semana.
// ---------------------------------------------------------------------------------------

export interface HoursDetailMeta {
  selected_accessible: boolean;
  engagement_code?: string | null;
  engagement_name?: string | null;
  wo_id?: string | null;
  wo_code?: string | null;
  /** Rango consultado (los nombres que devuelve engagement_hours_detail). */
  period_start?: string | null;
  period_end?: string | null;
}

export interface HoursDetailRow {
  staff_id: string;
  staff_name: string;
  category_id: string | null;
  category_name: string | null;
  category_display_order?: number | null;
  activity_id: string | null;
  activity_code: string | null;
  activity_description: string | null;
  week_start: string;
  approved: number;
  pending: number;
  rejected: number;
  own_category_name: string | null;
  is_partner_exec: boolean;
  is_sqr?: boolean;
}

/** Horas D37: enviadas sin línea de aprobación. No suman; se listan para revisión. */
export interface HoursDetailInconsistency {
  staff_name: string;
  activity_code: string | null;
  date_worked: string;
  hours: number;
}

export interface HoursDetailPayload {
  meta: HoursDetailMeta;
  rows: HoursDetailRow[];
  inconsistencies: HoursDetailInconsistency[];
}
