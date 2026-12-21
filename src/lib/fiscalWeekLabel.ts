import { getWeekDisplayInfo } from "@/lib/timesheetWeekDisplay";

// Rótulo único de una semana fiscal para el Dashboard de Encargo (261215-horas_usadas, CA-02/CA-03):
// «Semana N · FY AAAA · dd/MM/yyyy–dd/MM/yyyy». La tarjeta de Staffing, el diálogo de semanas y la
// columna «Semana fiscal» del Excel salen de aquí, de modo que muestran el mismo número. La
// numeración es la FISCAL de getWeekDisplayInfo(week_start), nunca la ISO.

export interface FiscalWeekParts {
  week: number;
  fiscalYear: number;
  /** 'dd/MM/yyyy' */
  start: string;
  /** 'dd/MM/yyyy' */
  end: string;
}

/** 'YYYY-MM-DD' -> 'dd/MM/yyyy' (sin Date: no corre un día por zona horaria). */
function dmy(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
}

/** 'YYYY-MM-DD' + 6 días, en UTC. */
function plusSixDays(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10);
}

/** Partes del rótulo de la semana que empieza en `weekStart` (lunes). `null` si la fecha no sirve.
 * Sin `weekEnd` se toma el domingo (inicio + 6 días). */
export function fiscalWeekParts(
  weekStart: string | null | undefined,
  weekEnd?: string | null,
): FiscalWeekParts | null {
  const info = getWeekDisplayInfo(weekStart);
  if (!info.isValid || !weekStart) return null;
  return {
    week: info.weekNumber,
    fiscalYear: info.fiscalYear,
    start: dmy(weekStart),
    end: dmy(weekEnd ?? plusSixDays(weekStart)),
  };
}
