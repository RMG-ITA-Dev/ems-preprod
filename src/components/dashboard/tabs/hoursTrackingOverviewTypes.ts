// 1125-242 (bugs/1125-242/plan_v2.md): contrato del RPC `hours_tracking_overview` (pestaña
// Seguimiento de horas) y del view-model que consume HoursTrackingTab.

export type HoursTrackingWeekKind = "not_submitted" | "rejected";
export type HoursTrackingDeadlineState = "pending" | "overdue";

export interface HoursTrackingSociety {
  society_id: string;
  name: string;
}

export interface HoursTrackingPracticeRow {
  /** NULL = el código de práctica del encargo no resuelve a una práctica ("Sin práctica"). */
  practica_code: number | null;
  practica_name: string | null;
  client_hours: number;
  admin_hours: number;
}

export interface HoursTrackingOwedWeek {
  week_start: string;
  kind: HoursTrackingWeekKind;
  deadline_state: HoursTrackingDeadlineState;
  saved_hours: number;
}

export interface HoursTrackingPerson {
  staff_id: string;
  full_name: string;
  society_name: string | null;
  practica_name: string | null;
  owed_count: number;
  overdue_count: number;
  weeks: HoursTrackingOwedWeek[];
}

export interface HoursTrackingApproverRow {
  /** NULL = "Sin responsable". */
  approver_staff_id: string | null;
  approver_name: string | null;
  distinct_users: number;
  weekly_timesheets: number;
  pending_lines: number;
  oldest_pending_since: string | null;
}

export interface HoursTrackingPayload {
  meta: {
    today: string | null;
    range_start: string | null;
    range_end: string | null;
    tracking_start: string | null;
    society_id: string | null;
    default_society_id: string | null;
    societies: HoursTrackingSociety[];
  };
  hours_by_practice: HoursTrackingPracticeRow[];
  submission: {
    summary: { tracked_people: number; up_to_date: number; with_owed_weeks: number };
    people: HoursTrackingPerson[];
  };
  approvals: {
    lines: { approved: number; rejected: number; pending: number };
    by_approver: HoursTrackingApproverRow[];
  };
}

export function emptyHoursTrackingPayload(): HoursTrackingPayload {
  return {
    meta: {
      today: null,
      range_start: null,
      range_end: null,
      tracking_start: null,
      society_id: null,
      default_society_id: null,
      societies: [],
    },
    hours_by_practice: [],
    submission: { summary: { tracked_people: 0, up_to_date: 0, with_owed_weeks: 0 }, people: [] },
    approvals: { lines: { approved: 0, rejected: 0, pending: 0 }, by_approver: [] },
  };
}

// ── View-model ──────────────────────────────────────────────────────────────────────────────

export interface HoursTrackingPracticeVm {
  key: string;
  practicaCode: number | null;
  /** true = fila "Sin práctica" (la UI la rotula con i18n). */
  isUnassigned: boolean;
  practicaName: string | null;
  clientHours: number;
  adminHours: number;
  totalHours: number;
}

export interface HoursTrackingWeekVm {
  weekStart: string;
  kind: HoursTrackingWeekKind;
  deadlineState: HoursTrackingDeadlineState;
  savedHours: number;
}

export interface HoursTrackingPersonVm {
  staffId: string;
  fullName: string;
  societyName: string | null;
  practicaName: string | null;
  owedCount: number;
  overdueCount: number;
  weeks: HoursTrackingWeekVm[];
}

export interface HoursTrackingApproverVm {
  key: string;
  approverStaffId: string | null;
  /** true = fila "Sin responsable" (la UI la rotula con i18n). */
  isUnassigned: boolean;
  approverName: string | null;
  distinctUsers: number;
  weeklyTimesheets: number;
  pendingLines: number;
  oldestPendingSince: string | null;
}

export interface HoursTrackingViewModel {
  /** Fecha de hoy (La Paz) según el servidor; sirve para nombrar el reporte. */
  today: string | null;
  societies: HoursTrackingSociety[];
  defaultSocietyId: string | null;
  trackingStart: string | null;
  hoursByPractice: HoursTrackingPracticeVm[];
  totalClientHours: number;
  totalAdminHours: number;
  submission: {
    trackedPeople: number;
    upToDate: number;
    withOwedWeeks: number;
    people: HoursTrackingPersonVm[];
  };
  approvals: {
    approved: number;
    rejected: number;
    pending: number;
    total: number;
    byApprover: HoursTrackingApproverVm[];
  };
}
