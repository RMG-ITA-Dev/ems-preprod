import type { HoursTrackingPersonVm } from "@/components/dashboard/tabs/hoursTrackingOverviewTypes";
import { formatTrackingDate } from "@/components/dashboard/tabs/hoursTrackingOverviewAggregation";

// 1125-242: reporte Excel de Seguimiento de horas. Una fila por persona y una columna por cada
// semana que ALGUIEN debe (la unión de las semanas adeudadas, ordenadas por fecha): las semanas
// que nadie debe no aparecen. La celda dice por qué se debe esa semana ("No enviada · Vencida")
// y queda vacía si esa persona no la debe. Mismo patrón que collectionsExport.ts: la hoja se
// arma en una función pura y `xlsx` se carga solo al exportar.

export interface HoursTrackingExportHeaders {
  person: string;
  practica: string;
  society: string;
  owedWeeks: string;
  sheetName: string;
  kind: { not_submitted: string; rejected: string };
  deadline: { pending: string; overdue: string };
}

/** Semanas adeudadas por al menos una persona, ordenadas de la más antigua a la más reciente. */
export function owedWeekColumns(people: HoursTrackingPersonVm[]): string[] {
  const set = new Set<string>();
  for (const p of people) for (const w of p.weeks) set.add(w.weekStart);
  return [...set].sort();
}

export function buildHoursTrackingSheet(
  people: HoursTrackingPersonVm[],
  headers: HoursTrackingExportHeaders,
): (string | number)[][] {
  const weeks = owedWeekColumns(people);
  const header: (string | number)[] = [
    headers.person,
    headers.practica,
    headers.society,
    headers.owedWeeks,
    ...weeks.map((w) => formatTrackingDate(w)),
  ];
  const rows = people.map((p) => {
    const byWeek = new Map(p.weeks.map((w) => [w.weekStart, w]));
    return [
      p.fullName,
      p.practicaName ?? "",
      p.societyName ?? "",
      p.owedCount,
      ...weeks.map((ws) => {
        const w = byWeek.get(ws);
        return w ? `${headers.kind[w.kind]} · ${headers.deadline[w.deadlineState]}` : "";
      }),
    ];
  });
  return [header, ...rows];
}

/** Escribe el archivo. `xlsx` se carga solo acá, y solo cuando alguien exporta. */
export async function exportHoursTrackingToExcel(
  people: HoursTrackingPersonVm[],
  headers: HoursTrackingExportHeaders,
  filename: string,
): Promise<void> {
  const XLSX = await import("xlsx");
  const data = buildHoursTrackingSheet(people, headers);
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws["!cols"] = data[0].map((_, i) => ({ wch: i === 0 ? 34 : i < 3 ? 22 : i === 3 ? 18 : 24 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, headers.sheetName);
  XLSX.writeFile(wb, filename);
}
