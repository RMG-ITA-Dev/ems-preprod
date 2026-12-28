import { parseISO } from "date-fns";
import { getWeekMonday, toISODateString } from "@/lib/timesheetUtils";

// Semana con la que se abre la hoja de tiempo. Prioridad: la pedida en el enlace (?week=AAAA-MM-DD);
// sin ella, la semana pasada más antigua que el usuario todavía puede regularizar; si no hay, la actual.

export const TIMESHEET_WEEK_PARAM = "week";

/** Espejo del valor por defecto de public.hours_tracking_start_date(). */
const DEFAULT_TRACKING_START = "2026-11-01";

/** Mismos estados que avisa el recordatorio diario (notif_agg_timesheet_overdue / _reverted). */
const PENDING_STATUSES = new Set(["REJECTED", "NOT_LOGGED", "NOT_SUBMITTED", "DRAFT"]);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function timesheetWeekPath(weekStart: string | null | undefined): string {
  return weekStart ? `/timesheet?${TIMESHEET_WEEK_PARAM}=${weekStart}` : "/timesheet";
}

const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/** Lunes de la semana pedida, o null si no es una fecha válida o queda fuera del ingreso/salida. */
export function parseRequestedWeek(
  raw: string | null,
  hireDate?: string | null,
  terminationDate?: string | null,
): Date | null {
  if (!raw || !ISO_DATE.test(raw)) return null;
  const date = parseISO(raw);
  if (Number.isNaN(date.getTime())) return null;
  const monday = getWeekMonday(date);
  if (hireDate && monday < getWeekMonday(parseISO(hireDate))) return null;
  if (terminationDate && monday > getWeekMonday(parseISO(terminationDate))) return null;
  return monday;
}

/** Semanas pasadas donde buscar pendientes: desde la primera que aún es editable
 * (TS_EMPLOYEE_RETRO_DAYS desde su viernes) y no anterior al arranque de la carga en EMS, hasta la
 * semana anterior a la actual. null = no hay ninguna. */
export function pendingSearchRange(
  today: Date,
  retroDays: number,
  trackingStart?: string | null,
): { start: string; end: string } | null {
  const currentMonday = getWeekMonday(today);
  const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  let start = getWeekMonday(addDays(todayDate, -retroDays));
  const daysSinceFriday = Math.round((todayDate.getTime() - addDays(start, 4).getTime()) / 86_400_000);
  if (daysSinceFriday > retroDays) start = addDays(start, 7);

  const parsed = trackingStart && ISO_DATE.test(trackingStart.trim()) ? parseISO(trackingStart.trim()) : null;
  const floor = parsed && !Number.isNaN(parsed.getTime()) ? parsed : parseISO(DEFAULT_TRACKING_START);
  // Primera semana completa: si el arranque cae a mitad de semana, se empieza el lunes siguiente.
  let floorMonday = getWeekMonday(floor);
  if (floorMonday < floor) floorMonday = addDays(floorMonday, 7);
  if (floorMonday > start) start = floorMonday;

  const end = addDays(currentMonday, -1);
  return start > end ? null : { start: toISODateString(start), end: toISODateString(end) };
}

export function oldestPendingWeek(
  weeks: { week_start: string; status: string; expected_hours: number }[],
): string | null {
  return (
    (weeks ?? [])
      // Una semana sin nada cargado y sin horas esperadas (toda feriado) no está pendiente.
      .filter((w) => PENDING_STATUSES.has(w.status) && (w.status !== "NOT_LOGGED" || Number(w.expected_hours) > 0))
      .map((w) => w.week_start)
      .sort()[0] ?? null
  );
}
