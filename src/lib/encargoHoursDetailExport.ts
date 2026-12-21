import { getWeekDisplayInfo } from "@/lib/timesheetWeekDisplay";
import { sumHours } from "@/lib/formatHours";
import { safeNumber } from "@/lib/queryHelpers";
import type { HoursDetailRow } from "@/components/dashboard/tabs/encargoOverviewTypes";

// 261215-horas_usadas (plan_v2 §5, §7.3, §8; D10, D11, D17): el detalle de horas y su Excel parten
// de las filas del RPC engagement_hours_detail -- persona × categoría de ejecución × actividad ×
// semana, ya clasificadas en el servidor con la misma vista que el resumen --. Aquí no se clasifica
// ni se deduce el estado de ninguna hora (se retiran classifyHoursStatus, buildLineStatusMap y
// aggregateStaffHours, que lo hacían en el cliente con dos consultas). Ejecutadas = aprobadas +
// pendientes; las rechazadas se muestran aparte y no suman (D10). El Excel vive en
// encargoHoursReportXlsx.ts (RPC engagement_hours_export). La numeración de semana y el FY
// salen siempre de getWeekDisplayInfo(week_start) (CA-01..03), nunca de columnas almacenadas.

export interface StaffHoursReportRow {
  staffId: string;
  staffName: string;
  /** Categoría de EJECUCIÓN (SQR, Socio del encargo imputado a Socio, o la profesional). */
  categoryName: string;
  categoryDisplayOrder: number;
  /** Categoría profesional de la persona, para la indicación «socio del encargo» en pantalla. */
  ownCategoryName: string | null;
  isPartnerExec: boolean;
  activityId: string | null;
  activityCode: string;
  activityName: string;
  weekStart: string;
  fiscalYear: number | null;
  weekNumber: number | null;
  approvedHours: number;
  pendingHours: number;
  rejectedHours: number;
  executedHours: number;
}

export interface CategoryGroup {
  categoryName: string;
  rows: StaffHoursReportRow[];
  approvedSubtotal: number;
  pendingSubtotal: number;
  rejectedSubtotal: number;
  executedSubtotal: number;
}

export interface ReportTotals {
  approved: number;
  pending: number;
  rejected: number;
  executed: number;
}

const NO_VALUE = "—";

/** Filas del RPC -> filas del reporte, agrupadas por categoría (orden del desglose: Socio, SQR,
 * Director… hasta los especialistas) y, dentro de cada una, por persona, semana y actividad. `unclassifiedLabel` rotula la categoría NULL («Sin clasificar», D21). */
export function toReportRows(rows: HoursDetailRow[], unclassifiedLabel = "—"): StaffHoursReportRow[] {
  return rows
    .map((r): StaffHoursReportRow => {
      const info = getWeekDisplayInfo(r.week_start);
      const approved = safeNumber(r.approved);
      const pending = safeNumber(r.pending);
      return {
        staffId: r.staff_id,
        staffName: r.staff_name ?? "",
        categoryName: r.category_name ?? unclassifiedLabel,
        categoryDisplayOrder: r.category_display_order ?? 99,
        ownCategoryName: r.own_category_name ?? null,
        isPartnerExec: r.is_partner_exec === true,
        activityId: r.activity_id ?? null,
        activityCode: r.activity_code ?? "",
        activityName: r.activity_description ?? "",
        weekStart: r.week_start,
        fiscalYear: info.isValid ? info.fiscalYear : null,
        weekNumber: info.isValid ? info.weekNumber : null,
        approvedHours: approved,
        pendingHours: pending,
        rejectedHours: safeNumber(r.rejected),
        executedHours: sumHours([approved, pending]),
      };
    })
    .sort(
      (a, b) =>
        a.categoryDisplayOrder - b.categoryDisplayOrder ||
        a.categoryName.localeCompare(b.categoryName) ||
        a.staffName.localeCompare(b.staffName) ||
        a.weekStart.localeCompare(b.weekStart) ||
        a.activityCode.localeCompare(b.activityCode),
    );
}

/** Etiqueta de actividad: «CÓDIGO — descripción» (o la que exista). */
export function activityLabel(row: Pick<StaffHoursReportRow, "activityCode" | "activityName">): string {
  if (row.activityCode && row.activityName) return `${row.activityCode} — ${row.activityName}`;
  return row.activityCode || row.activityName || NO_VALUE;
}

export function reportTotals(rows: StaffHoursReportRow[]): ReportTotals {
  const approved = sumHours(rows.map((r) => r.approvedHours));
  const pending = sumHours(rows.map((r) => r.pendingHours));
  return {
    approved,
    pending,
    rejected: sumHours(rows.map((r) => r.rejectedHours)),
    executed: sumHours([approved, pending]),
  };
}

export function groupByCategory(rows: StaffHoursReportRow[]): CategoryGroup[] {
  const map = new Map<string, StaffHoursReportRow[]>();
  for (const row of rows) {
    const list = map.get(row.categoryName) ?? [];
    list.push(row);
    map.set(row.categoryName, list);
  }
  return Array.from(map.entries()).map(([categoryName, catRows]) => {
    const totals = reportTotals(catRows);
    return {
      categoryName,
      rows: catRows,
      approvedSubtotal: totals.approved,
      pendingSubtotal: totals.pending,
      rejectedSubtotal: totals.rejected,
      executedSubtotal: totals.executed,
    };
  });
}
