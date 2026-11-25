import {
  emptyHoursTrackingPayload,
  type HoursTrackingApproverVm,
  type HoursTrackingDeadlineState,
  type HoursTrackingPayload,
  type HoursTrackingPersonVm,
  type HoursTrackingPracticeVm,
  type HoursTrackingViewModel,
  type HoursTrackingWeekKind,
  type HoursTrackingWeekVm,
} from "./hoursTrackingOverviewTypes";

// 1125-242: transforma el payload crudo de `hours_tracking_overview` en el view-model de la
// pestaña. Tolera cualquier forma malformada (null, claves faltantes, números como texto) y
// devuelve un view-model vacío en vez de lanzar.

/** Número finito o 0: nunca NaN/Infinity (el RPC devuelve numeric como número, pero un payload
 *  malformado no debe llegar a la UI). */
export function safeNumber(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}

function asArray<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asKind(value: unknown): HoursTrackingWeekKind {
  return value === "rejected" ? "rejected" : "not_submitted";
}

function asDeadlineState(value: unknown): HoursTrackingDeadlineState {
  return value === "pending" ? "pending" : "overdue";
}

/** Porcentajes de líneas aprobadas/rechazadas/pendientes (0-100). Total 0 devuelve 0 %, nunca NaN. */
export function approvalPercentages(lines: { approved: number; rejected: number; pending: number }): {
  approved: number;
  rejected: number;
  pending: number;
} {
  const approved = safeNumber(lines.approved);
  const rejected = safeNumber(lines.rejected);
  const pending = safeNumber(lines.pending);
  const total = approved + rejected + pending;
  if (total <= 0) return { approved: 0, rejected: 0, pending: 0 };
  return {
    approved: (approved / total) * 100,
    rejected: (rejected / total) * 100,
    pending: (pending / total) * 100,
  };
}

/** Fecha ISO `YYYY-MM-DD` (o timestamp ISO) a `DD/MM/YYYY`, sin pasar por Date (sin husos). */
export function formatTrackingDate(value: string | null | undefined): string {
  if (!value) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : value;
}

export function toHoursTrackingViewModel(
  payload: HoursTrackingPayload | null | undefined,
): HoursTrackingViewModel {
  const root = asRecord(payload ?? emptyHoursTrackingPayload());
  const meta = asRecord(root.meta);
  const submission = asRecord(root.submission);
  const summary = asRecord(submission.summary);
  const approvals = asRecord(root.approvals);
  const lines = asRecord(approvals.lines);

  const societies = asArray(meta.societies)
    .map((s) => asRecord(s))
    .filter((s) => typeof s.society_id === "string")
    .map((s) => ({ society_id: s.society_id as string, name: typeof s.name === "string" ? s.name : "" }));

  const hoursByPractice: HoursTrackingPracticeVm[] = asArray(root.hours_by_practice).map((raw, i) => {
    const r = asRecord(raw);
    const code = r.practica_code === null || r.practica_code === undefined ? null : safeNumber(r.practica_code);
    const clientHours = safeNumber(r.client_hours);
    const adminHours = safeNumber(r.admin_hours);
    return {
      key: code === null ? `none-${i}` : `code-${code}`,
      practicaCode: code,
      isUnassigned: code === null,
      practicaName: asStringOrNull(r.practica_name),
      clientHours,
      adminHours,
      totalHours: clientHours + adminHours,
    };
  });

  const people: HoursTrackingPersonVm[] = asArray(submission.people)
    .map((raw) => {
      const p = asRecord(raw);
      const weeks: HoursTrackingWeekVm[] = asArray(p.weeks)
        .map((w) => asRecord(w))
        .filter((w) => typeof w.week_start === "string")
        .map((w) => ({
          weekStart: w.week_start as string,
          kind: asKind(w.kind),
          deadlineState: asDeadlineState(w.deadline_state),
          savedHours: safeNumber(w.saved_hours),
        }))
        .sort((a, b) => a.weekStart.localeCompare(b.weekStart));
      return {
        staffId: typeof p.staff_id === "string" ? p.staff_id : "",
        fullName: typeof p.full_name === "string" ? p.full_name : "",
        societyName: asStringOrNull(p.society_name),
        practicaName: asStringOrNull(p.practica_name),
        owedCount: safeNumber(p.owed_count),
        overdueCount: safeNumber(p.overdue_count),
        weeks,
      };
    })
    .filter((p) => p.staffId !== "")
    // Vencidas primero, luego más semanas adeudadas, luego nombre (mismo orden que el RPC).
    .sort(
      (a, b) =>
        b.overdueCount - a.overdueCount ||
        b.owedCount - a.owedCount ||
        a.fullName.localeCompare(b.fullName),
    );

  const byApprover: HoursTrackingApproverVm[] = asArray(approvals.by_approver)
    .map((raw, i) => {
      const a = asRecord(raw);
      const id = typeof a.approver_staff_id === "string" ? a.approver_staff_id : null;
      return {
        key: id ?? `none-${i}`,
        approverStaffId: id,
        isUnassigned: id === null,
        approverName: asStringOrNull(a.approver_name),
        distinctUsers: safeNumber(a.distinct_users),
        weeklyTimesheets: safeNumber(a.weekly_timesheets),
        pendingLines: safeNumber(a.pending_lines),
        oldestPendingSince: asStringOrNull(a.oldest_pending_since),
      };
    })
    .sort((a, b) => b.pendingLines - a.pendingLines);

  const approved = safeNumber(lines.approved);
  const rejected = safeNumber(lines.rejected);
  const pending = safeNumber(lines.pending);

  return {
    today: asStringOrNull(meta.today),
    societies,
    defaultSocietyId: asStringOrNull(meta.default_society_id),
    trackingStart: asStringOrNull(meta.tracking_start),
    hoursByPractice,
    totalClientHours: hoursByPractice.reduce((sum, r) => sum + r.clientHours, 0),
    totalAdminHours: hoursByPractice.reduce((sum, r) => sum + r.adminHours, 0),
    submission: {
      trackedPeople: safeNumber(summary.tracked_people),
      upToDate: safeNumber(summary.up_to_date),
      withOwedWeeks: safeNumber(summary.with_owed_weeks),
      people,
    },
    approvals: { approved, rejected, pending, total: approved + rejected + pending, byApprover },
  };
}
