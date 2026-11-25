/**
 * Filas de la Hoja de tiempo (TimesheetGrid): cómo se arman desde las horas guardadas y cómo se combinan con lo que
 * el usuario tiene en pantalla cuando llega una recarga del servidor.
 *
 * Autoguardado: cada celda espera `autoSaveSeconds` antes de guardarse, y cada guardado pide recargar las horas.
 * Antes la recarga REEMPLAZABA todas las filas: una fila nueva que todavía no tenía horas guardadas (o cuya hora
 * aún esperaba su turno) desaparecía y su guardado no encontraba la fila, así que las horas se perdían sin aviso.
 * `mergeGridRows` conserva lo que solo existe en pantalla y lo que todavía no terminó de guardarse.
 */
import type { TimeEntry } from "@/hooks/useTimesheetWeek";

export interface GridRow {
  /**
   * Identidad estable de la fila en pantalla. No cambia al elegir otro encargo o actividad (a diferencia de `id`),
   * así un guardado pendiente sigue encontrando su fila. Las claves de celda son `${uid}-${fecha}`.
   */
  uid: string;
  /** `${engagementId}-${activityId}` cuando la fila ya tiene ambos; si no, un id provisional. */
  id: string;
  engagementId: string;
  activityId: string;
  hours: { [dateStr: string]: number };
  entryIds: { [dateStr: string]: string | null };
}

/** Prefijo de la fila vacía que se agrega sola cuando la semana no tiene horas. */
export const PLACEHOLDER_ROW_PREFIX = "placeholder-";

const pairKey = (row: Pick<GridRow, "engagementId" | "activityId">) => `${row.engagementId}-${row.activityId}`;

export const cellKeyOf = (rowUid: string, dateStr: string) => `${rowUid}-${dateStr}`;

/** Filas desde las horas guardadas: una por (encargo, actividad). Sin horas, una fila vacía (salvo semana aprobada). */
export function buildGridRows(
  entries: Pick<TimeEntry, "engagement_id" | "activity_id" | "date_worked" | "hours_logged" | "time_id">[],
  isFullyApproved: boolean,
): GridRow[] {
  const rowMap = new Map<string, GridRow>();
  entries.forEach((entry) => {
    const key = `${entry.engagement_id}-${entry.activity_id}`;
    if (!rowMap.has(key)) {
      rowMap.set(key, {
        uid: key,
        id: key,
        engagementId: entry.engagement_id,
        activityId: entry.activity_id,
        hours: {},
        entryIds: {},
      });
    }
    const row = rowMap.get(key)!;
    row.hours[entry.date_worked] = entry.hours_logged;
    row.entryIds[entry.date_worked] = entry.time_id;
  });

  const rows = Array.from(rowMap.values());
  if (rows.length === 0 && !isFullyApproved) {
    const uid = `${PLACEHOLDER_ROW_PREFIX}${Date.now()}`;
    rows.push({ uid, id: uid, engagementId: "", activityId: "", hours: {}, entryIds: {} });
  }
  return rows;
}

/**
 * Combina las filas en pantalla (`prev`) con las recién llegadas del servidor (`server`), en la misma semana.
 *
 * - Fila que existe en ambos lados (mismo encargo y actividad): manda el servidor, salvo las celdas con guardado
 *   pendiente o en curso (`pendingCellKeys`), que conservan lo que escribió el usuario.
 * - Fila que solo está en pantalla y nunca se guardó (fila nueva): se conserva tal cual.
 * - Fila que se había guardado y ya no viene del servidor (se borró): se quita, salvo que tenga celdas pendientes;
 *   en ese caso se conserva sin ids para que el guardado la vuelva a crear.
 * - Filas nuevas del servidor (p. ej. tras copiar la semana): se agregan al final.
 * - La fila vacía automática se descarta en cuanto hay otras filas.
 *
 * El orden de las filas en pantalla se respeta.
 */
export function mergeGridRows(
  prev: GridRow[],
  server: GridRow[],
  pendingCellKeys: ReadonlySet<string>,
  dateStrs: string[],
): GridRow[] {
  const serverByPair = new Map<string, GridRow>();
  server.forEach((row) => {
    if (row.engagementId) serverByPair.set(pairKey(row), row);
  });

  const usedPairs = new Set<string>();
  const out: GridRow[] = [];
  let prevPlaceholder: GridRow | undefined;

  for (const row of prev) {
    const pendingDates = dateStrs.filter((d) => pendingCellKeys.has(cellKeyOf(row.uid, d)));
    const key = row.engagementId && row.activityId ? pairKey(row) : null;
    const srv = key && !usedPairs.has(key) ? serverByPair.get(key) : undefined;

    if (srv && key) {
      usedPairs.add(key);
      const hours = { ...srv.hours };
      const entryIds = { ...srv.entryIds };
      for (const d of pendingDates) {
        if (row.hours[d] === undefined) delete hours[d];
        else hours[d] = row.hours[d];
        // La recarga pudo llegar antes de que el servidor viera el INSERT de esta celda: no perder su id local.
        if (!entryIds[d] && row.entryIds[d]) entryIds[d] = row.entryIds[d];
      }
      out.push({ ...row, id: srv.id, hours, entryIds });
      continue;
    }

    if (row.uid.startsWith(PLACEHOLDER_ROW_PREFIX) && !row.engagementId) {
      prevPlaceholder = row;
      continue;
    }

    const wasPersisted = Object.values(row.entryIds).some(Boolean);
    if (!wasPersisted) {
      out.push(row);
    } else if (pendingDates.length > 0) {
      out.push({ ...row, entryIds: {} });
    }
  }

  server.forEach((row) => {
    if (row.engagementId && !usedPairs.has(pairKey(row))) out.push(row);
  });

  if (out.length === 0) {
    const placeholder = prevPlaceholder ?? server.find((row) => !row.engagementId);
    if (placeholder) out.push(placeholder);
  }
  return out;
}
