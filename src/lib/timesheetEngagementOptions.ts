import type { ApprovedEngagement } from "@/hooks/useTimesheetWeek";

export function sortEngagements(
  engagements: ApprovedEngagement[]
): ApprovedEngagement[] {
  return [...engagements].sort((a, b) => {
    const ca = a.client?.client_legal_name ?? "";
    const cb = b.client?.client_legal_name ?? "";
    if (ca !== cb) return ca.localeCompare(cb);
    const ea = a.engagement_code ?? a.engagement_name;
    const eb = b.engagement_code ?? b.engagement_name;
    return ea.localeCompare(eb);
  });
}

/**
 * BUG 1113-230: forma comparable de un código de encargo. Ignora mayúsculas, espacios, puntos
 * y guiones, así "2026.231.068", "2026231068" y " 2026-231-068 " son el mismo código.
 */
export function normalizeEngagementCode(code: string): string {
  return code.toLowerCase().replace(/[\s.-]/g, "");
}

/**
 * BUG 1113-230: opciones que muestra el selector de la Hoja de Tiempo.
 * - Sin `assignedIds` (sin datos o la consulta falló): todo `available`, como antes.
 * - Con `assignedIds`: los encargos asignados + el encargo cuyo código completo coincide con
 *   `search`. Un código parcial, un nombre o un cliente nunca revelan un encargo no asignado.
 * Los administrativos (funcion 0/2/3) siguen la misma regla: ya no se listan siempre, porque
 * eran de todas las sociedades y, al ser muchos, el popover crecía hasta tapar el buscador.
 * Su código se consulta en /administrative-engagements.
 * Conserva el orden de `available` y no duplica.
 */
export function selectEngagementOptions(
  available: ApprovedEngagement[],
  assignedIds: Set<string> | undefined,
  search: string,
): ApprovedEngagement[] {
  if (!assignedIds) return available;
  const q = normalizeEngagementCode(search);
  return available.filter(
    (e) =>
      assignedIds.has(e.engagement_id) ||
      (q !== "" && e.engagement_code != null && normalizeEngagementCode(e.engagement_code) === q),
  );
}

// BUG 1028-217: rango inclusivo del encargo (fechas civiles yyyy-MM-dd, sin construir Date).
export function engagementCoversDate(
  eng: Pick<ApprovedEngagement, "start_date" | "end_date">,
  dateStr: string
): boolean {
  return (!eng.start_date || eng.start_date <= dateStr) && (!eng.end_date || eng.end_date >= dateStr);
}
