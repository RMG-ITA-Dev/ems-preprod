// dash_personal: contrato de datos de la pestaña "Personal" (payloads de personal_overview_v2(),
// personal_history() y personal_approval_summary()) + el factory "vacío seguro". Sigue el patrón de
// encargoOverviewTypes.ts/carteraOverviewTypes.ts: archivo sin imports de React ni de Supabase, para
// que cualquier módulo que importe solo tipos/el factory no arrastre esas dependencias.
// Contrato exacto: bugs/EMS/dashboard/personal/plan_v2.md §7.

export type EngagementFunctionCode = 0 | 1 | 2 | 3 | null;

export interface PersonalOverviewMeta {
  has_staff_record: boolean;
  today: string; // YYYY-MM-DD (America/La_Paz)
  current_week_start: string;
  operational_end: string;
  history_start: string;
  history_end: string;
  generated_at: string;
}

/** Datos del encargo que comparten la gráfica, la carga y el histórico. */
export interface PersonalEngagementRef {
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string | null;
  client_short_name: string | null;
  client_legal_name: string | null;
  function_code: EngagementFunctionCode;
}

/** Estado de las horas, como lo clasifica dashboard_internal.v_execution_hours. */
export type HoursBucket = "saved" | "pending" | "no_line" | "approved" | "rejected";

export interface PersonalChartItem extends PersonalEngagementRef {
  bucket: HoursBucket;
  hours: number;
}

export interface PersonalChartWeek {
  week_start: string;
  week_end: string;
  items: PersonalChartItem[];
}

export interface PersonalAssignedEngagement extends PersonalEngagementRef {
  end_date: string | null;
  /** null = sin presupuesto de referencia (distinto de 0 horas ejecutadas). */
  reference_hours: number | null;
  executed_hours: number;
}

export interface PersonalAssignment {
  assignment_id: string;
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string;
  function_code: EngagementFunctionCode;
  start_date: string;
  end_date: string;
  hours_per_week: number;
  status: string;
}

export type ComplianceWeekStatus =
  | "APPROVED"
  | "PENDING"
  | "REJECTED"
  | "DRAFT"
  | "NOT_SUBMITTED"
  | "NOT_LOGGED"
  | "FUTURE";

export type ApprovalLineStatus = "pending" | "approved" | "rejected";

export interface PersonalReviewNote {
  approval_id: string;
  approval_status: ApprovalLineStatus;
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string;
  activity_id: string;
  activity_code: string | null;
  notes: string;
}

export interface PersonalComplianceWeek {
  week_start: string;
  week_end: string;
  status: ComplianceWeekStatus;
  saved_hours: number;
  approved_hours: number;
  period_id: string | null;
  // review.md iteración 3, G-01 (2026-09-22): derivado en el RPC como week_end +
  // TS_EMPLOYEE_RETRO_DAYS -- siempre viene poblado, no depende de timesheet_periods.deadline
  // (columna real pero nunca escrita por el flujo de carga de horas).
  deadline: string | null;
  submitted_at: string | null;
  review_notes: PersonalReviewNote[];
}

export type PersonalCurrency = "BOB" | "USD";

export interface PersonalFundAmountsByCurrency {
  currency: PersonalCurrency;
  requested_amount: number;
  disbursed_amount: number;
  expenses_loaded_amount: number;
  manager_approved_amount: number;
  accounting_reviewed_amount: number;
}

export interface PersonalFundExpense {
  expense_id: string;
  expense_date: string;
  description: string | null;
  status: string;
  currency: PersonalCurrency;
  amount: number;
  has_attachment: boolean;
  has_invoice_observation: boolean;
  invoice_observation_notes: string | null;
  returned_by_assistant: boolean;
  manager_notes: string | null;
  rejection_reason: string | null;
}

export interface PersonalFundRequest {
  fund_request_id: string;
  request_number: string | null;
  purpose: string | null;
  status: string;
  request_currency: PersonalCurrency;
  due_back_date: string | null;
  amounts_by_currency: PersonalFundAmountsByCurrency[];
  expenses: PersonalFundExpense[];
  can_add_expenses: boolean;
}

export interface PersonalOverviewPayload {
  meta: PersonalOverviewMeta;
  /** Semana actual y las tres anteriores, ascendente. */
  hours_chart_weeks: PersonalChartWeek[];
  assigned_engagements: PersonalAssignedEngagement[];
  assignments: PersonalAssignment[];
  /** 12 semanas operativas (-9..+2): Atención y Vencimientos. No dependen del período. */
  compliance_weeks: PersonalComplianceWeek[];
  /** Semanas del período elegido: tarjeta de Cumplimiento. */
  period_compliance_weeks: PersonalComplianceWeek[];
  fund_requests: PersonalFundRequest[];
}

export interface PersonalHistoryHours {
  engagement_id: string;
  week_start: string;
  month_start: string;
  hours: number;
}

export interface PersonalHistoryExpense {
  fre_id: string;
  engagement_id: string;
  request_number: string | null;
  expense_date: string;
  status: string;
  currency: PersonalCurrency;
  amount: number;
  description: string | null;
}

export interface PersonalHistoryPayload {
  meta: { has_staff_record: boolean; history_start: string; history_end: string; through: string };
  engagements: PersonalEngagementRef[];
  hours: PersonalHistoryHours[];
  expenses: PersonalHistoryExpense[];
}

/** Solo números: la RPC no expone nombres ni identificadores de terceros. */
export interface PersonalApprovalSummary {
  has_staff_record: boolean;
  timesheets: { work_orders: number; people: number };
  funds: { requests: number; expenses: number; requesters: number };
}

/** Payload "vacío seguro": usado mientras no hay datos (data: null) para que PersonalTab
 * pueda renderizar sin ramificar por null en cada bloque. */
export function emptyPersonalOverviewPayload(): PersonalOverviewPayload {
  const today = new Date().toISOString().slice(0, 10);
  return {
    meta: {
      has_staff_record: false,
      today,
      current_week_start: today,
      operational_end: today,
      history_start: today,
      history_end: today,
      generated_at: today,
    },
    hours_chart_weeks: [],
    assigned_engagements: [],
    assignments: [],
    compliance_weeks: [],
    period_compliance_weeks: [],
    fund_requests: [],
  };
}
