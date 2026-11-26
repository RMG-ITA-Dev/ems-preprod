import { defaultFilter } from "cmdk";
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
 * BUG 1113-230: opciones que muestra el selector de la Hoja de Tiempo y del Cronómetro.
 * - Sin `assignedIds` (sin datos o la consulta falló): todo `available`, como antes.
 * - Con `assignedIds`: los encargos asignados + el encargo cuyo código completo coincide con
 *   `search`. Un código parcial, un nombre o un cliente nunca revelan un encargo no asignado.
 * Los administrativos (funcion 0/2/3) siguen la misma regla: ya no se listan siempre, porque
 * eran de todas las sociedades y, al ser muchos, el popover crecía hasta tapar el buscador.
 * Su código se consulta en /administrative-engagements. Excepción: `pinnedId`, el encargo de feriados, siempre visible.
 * Conserva el orden de `available` y no duplica.
 */
export function selectEngagementOptions<
  T extends Pick<ApprovedEngagement, "engagement_id" | "engagement_code" | "recordedOnly">,
>(
  available: T[],
  assignedIds: Set<string> | undefined,
  search: string,
  pinnedId?: string | null,
): T[] {
  // Administrativos por sociedad (2026-11-20): un encargo que solo está para nombrar una fila ya cargada
  // (recordedOnly) nunca se ofrece para una fila nueva.
  const selectable = available.filter((e) => !e.recordedOnly);
  if (!assignedIds) return selectable;
  const q = normalizeEngagementCode(search);
  return selectable.filter(
    (e) =>
      assignedIds.has(e.engagement_id) ||
      // El encargo de feriados (HOLIDAY_ENGAGEMENT_ID) siempre está: la Hoja obliga a cargar ahí los feriados y
      // quien es de la otra sociedad no tiene dónde ver su código.
      (pinnedId != null && e.engagement_id === pinnedId) ||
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

/**
 * Filtro de cmdk para los selectores de encargos (Hoja de Tiempo y Cronómetro). cmdk puntúa con el texto tal cual:
 * un código pegado con espacios a ambos lados (" 2026.231.068 ", típico al copiar de Excel o de un correo) quedaba
 * oculto aunque selectEngagementOptions sí lo admitía. Recorta el texto antes de puntuar.
 */
export function trimmedEngagementFilter(value: string, search: string, keywords?: string[]): number {
  return defaultFilter(value, search.trim(), keywords);
}
