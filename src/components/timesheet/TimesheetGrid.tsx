import { useState, useEffect, useCallback, useRef, useMemo, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { NumericInput } from "@/components/ui/numeric-input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Plus, Trash2, Loader2, Check, Clock, X, AlertTriangle, Calendar as CalendarIcon, Lock, RotateCcw, CircleDot, MoreVertical } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getDayName, formatDayMonth, toISODateString } from "@/lib/timesheetUtils";
import { sortEngagements } from "@/lib/timesheetEngagementOptions";
import { isDateInAnyWindow, type SegmentsByEngagement } from "@/lib/timesheetAssignmentAdvisory";
import type { TimeEntry, ApprovedEngagement, ActivityCode } from "@/hooks/useTimesheetWeek";
import { TimesheetEngagementCombobox } from "./TimesheetEngagementCombobox";
import { useUpsertTimeEntry, useDeleteRowEntries, useUpdateEntryActivity } from "@/hooks/useTimesheetMutations";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { normalizeActivityForEngagement } from "@/lib/timesheetActivityRules";
import { filterActivitiesForEngagement, getSpecialistAutoActivityId, type ActivityRoleContext } from "@/lib/activityFilters";
import { toast } from "sonner";
import { logger } from "@/lib/logger";
import { buildGridRows, cellKeyOf, mergeGridRows, type GridRow } from "@/lib/timesheetGridRows";

/**
 * Reversión por fila (docs/plan-reversion-por-fila-consolidado.md §5.2): qué ofrece el menú de una
 * fila APROBADA. La página lo calcula (dueño, envío, bloqueo, ventana y solicitudes pendientes) y
 * la grilla sólo lo pinta; la grilla nunca llama a la RPC.
 *   available   — "Solicitar reversión" habilitada.
 *   requested   — ya hay una solicitud de esta fila: badge "Reversión solicitada" y opción deshabilitada.
 *   blocked     — opción deshabilitada; `reason` dice qué proceso falta terminar (D13).
 *   unavailable — sin menú: el candado de siempre, con `reason` (fuera de ventana, período cerrado).
 */
export type LineReversalState =
  | { status: "available" }
  | { status: "requested"; reason: string }
  | { status: "blocked"; reason: string }
  | { status: "unavailable"; reason?: string };

interface LineApproval {
  approval_id: string;
  engagement_id: string;
  activity_id: string;
  status: "pending" | "approved" | "rejected";
  review_notes: string | null;
  /** Rechazada porque el admin aprobó la solicitud de reversión de la fila (no un rechazo de horas). */
  is_reverted?: boolean;
}

/**
 * Estado del autoguardado que la grilla informa a la página:
 * pending = hay celdas esperando su turno para guardarse; error = alguna celda no se pudo guardar.
 */
export type TimesheetSaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

/** Celda escrita que todavía espera su guardado (autoguardado diferido). */
interface PendingSave {
  rowUid: string;
  date: Date;
  hours: number;
  /**
   * Contexto capturado al escribir la celda: semana, período, encargo, actividad (efectiva) e id de la hora. Si el
   * guardado sale después de cambiar de semana, se usa esto y NO las filas ni el período de la semana nueva (allí
   * puede haber otra fila con el mismo uid/par, sin el id de esta hora, y otro period_id).
   */
  weekStart: string;
  periodId: string | null;
  engagementId: string;
  activityId: string;
  existingEntryId: string | null;
}

interface TimesheetGridProps {
  weekDates: Date[];
  entries: TimeEntry[];
  engagements: ApprovedEngagement[];
  activities: ActivityCode[];
  staffId: string;
  periodId: string | null;
  isLocked: boolean;
  autoSaveSeconds: number;
  lang: string;
  lineApprovals: LineApproval[];
  // BUG #29: Callbacks for save status
  onSaveStatusChange?: (status: TimesheetSaveStatus) => void;
  saveNowTrigger?: number;
  // BUG #13: Hour limit props
  dailyMin?: number;
  dailyMax?: number;
  weeklyMin?: number;
  weeklyMax?: number;
  // BUG #5: Per-day hire date locking
  lockedDaysBeforeHire?: Set<number>;
  // Per-day termination date locking
  lockedDaysAfterTermination?: Set<number>;
  // Holiday blocking
  holidayMap?: Map<string, string>;
  holidayEngagementId?: string | null;
  // Non-chargeable engagement policy
  activityNotRequiredIds?: Set<string>;
  adminActivityId?: string | null;
  // Approved-week empty state
  isFullyApproved?: boolean;
  // Fase 6: ventanas de asignación activas del staff, por engagement_id.
  // undefined = datos no disponibles -> advisory OFF. Mapa presente (incluso vacío) =
  // autoritativo -> las celdas con horas positivas no cubiertas se marcan.
  assignmentWindows?: SegmentsByEngagement;
  // BUG 1113-230: encargos con asignación propia; el selector los muestra primero.
  // undefined = sin filtro (comportamiento previo).
  assignedEngagementIds?: Set<string>;
  // BUG 1113-235: rol del usuario para filtrar actividades de Auditoría (selector y arrastre al cambiar de
  // encargo). Requerida a propósito: un render que la omita no debe ofrecer todas las actividades.
  activityRoleContext: ActivityRoleContext;
  // Reversión por fila. Sin estas props, una fila aprobada muestra sólo el candado (comportamiento previo).
  getLineReversalState?: (engagementId: string, activityId: string) => LineReversalState;
  onRequestLineReversal?: (engagementId: string, activityId: string) => void;
}

export function TimesheetGrid({
  weekDates,
  entries,
  engagements,
  activities,
  activityRoleContext,
  staffId,
  periodId,
  isLocked,
  autoSaveSeconds,
  lang,
  lineApprovals,
  onSaveStatusChange,
  saveNowTrigger,
  dailyMin = 8,
  dailyMax = 8,
  weeklyMin = 40,
  weeklyMax = 40,
  lockedDaysBeforeHire,
  lockedDaysAfterTermination,
  holidayMap,
  holidayEngagementId,
  activityNotRequiredIds,
  adminActivityId,
  isFullyApproved = false,
  assignmentWindows,
  assignedEngagementIds,
  getLineReversalState,
  onRequestLineReversal,
}: TimesheetGridProps) {
  const { t } = useTranslation();
  const upsertEntry = useUpsertTimeEntry();
  const deleteRowEntries = useDeleteRowEntries();
  const updateEntryActivity = useUpdateEntryActivity();
  const [deleteRowId, setDeleteRowId] = useState<string | null>(null);
  const [savingCells, setSavingCells] = useState<Set<string>>(new Set());
  const [savedCells, setSavedCells] = useState<Set<string>>(new Set());
  // Celdas escritas que esperan su autoguardado, y celdas cuyo guardado falló (con «Reintentar»).
  const [pendingCells, setPendingCells] = useState<Set<string>>(new Set());
  const [errorCells, setErrorCells] = useState<Map<string, { rowUid: string; dateStr: string }>>(new Map());
  const debounceTimers = useRef<{ [key: string]: ReturnType<typeof setTimeout> }>({});
  // Guardado diferido de cada celda (lo que hay que mandar cuando vence su espera o se fuerza).
  const pendingSavesRef = useRef<Map<string, PendingSave>>(new Map());
  // Celdas con guardado en curso. Junto con pendingSavesRef protegen lo escrito cuando llega una recarga.
  const inFlightCellsRef = useRef<Set<string>>(new Set());
  // Un solo guardado en curso por celda: si la celda cambia mientras tanto, el último valor espera aquí y se manda
  // cuando termina el anterior (con el id que ese devolvió). Evita dos INSERT de la misma hora (índice único) y que
  // dos UPDATE terminen en desorden dejando guardado el valor viejo.
  const queuedSavesRef = useRef<Map<string, PendingSave>>(new Map());
  // Espejo de errorCells para leerlo dentro de efectos: las celdas con error también se protegen de las recargas,
  // así «Reintentar» manda lo que escribió el usuario y no el valor viejo del servidor.
  const errorCellsRef = useRef<Map<string, { rowUid: string; dateStr: string }>>(new Map());

  // Ref to access current rows inside debounced callbacks (fixes stale closure)
  const rowsRef = useRef<GridRow[]>([]);
  const isMountedRef = useRef(true);
  const isBatchSavingRef = useRef(false);

  const weekStartStr = toISODateString(weekDates[0]);
  const weekEndStr = toISODateString(weekDates[weekDates.length - 1]);

  // Convert entries to grid rows
  const initialRows = useMemo(() => buildGridRows(entries, isFullyApproved), [entries, isFullyApproved]);

  const [rows, setRows] = useState<GridRow[]>(initialRows);

  const markCell = (
    setter: Dispatch<SetStateAction<Set<string>>>,
    cellKey: string,
    present: boolean,
  ) => {
    setter((prev) => {
      if (prev.has(cellKey) === present) return prev;
      const next = new Set(prev);
      if (present) next.add(cellKey);
      else next.delete(cellKey);
      return next;
    });
  };

  // Semana visible ahora (se actualiza en cada render): un guardado de otra semana usa su contexto capturado.
  const currentWeekStartRef = useRef(weekStartStr);
  currentWeekStartRef.current = weekStartStr;

  /** Guardado de una celda con el contexto de la semana y la fila actuales. */
  const captureSave = (row: GridRow, date: Date, hours: number): PendingSave => {
    const dateStr = toISODateString(date);
    const effectiveActivityId = activityNotRequiredIds?.has(row.engagementId) && adminActivityId
      ? adminActivityId
      : row.activityId;
    return {
      rowUid: row.uid,
      date,
      hours,
      weekStart: weekStartStr,
      periodId,
      engagementId: row.engagementId,
      activityId: effectiveActivityId,
      existingEntryId: row.entryIds[dateStr] || null,
    };
  };
  // Los callbacks memorizados (handleHoursChange) leen siempre la versión vigente (período y semana actuales).
  const captureSaveRef = useRef(captureSave);
  captureSaveRef.current = captureSave;

  const setCellError = (cellKey: string, value: { rowUid: string; dateStr: string } | null) => {
    if (value) errorCellsRef.current.set(cellKey, value);
    else errorCellsRef.current.delete(cellKey);
    if (!isMountedRef.current) return;
    setErrorCells((prev) => {
      if (!value && !prev.has(cellKey)) return prev;
      const next = new Map(prev);
      if (value) next.set(cellKey, value);
      else next.delete(cellKey);
      return next;
    });
  };

  /**
   * Guarda una celda. Busca la fila por su uid (estable aunque cambie el encargo o la actividad) en el momento de
   * guardar, así usa el encargo/actividad vigentes. Al terminar deja el id de la hora en la fila, para que un segundo
   * cambio de la misma celda actualice en vez de insertar de nuevo.
   *
   * Cada llamada usa mutateAsync y limpia su propio estado: con mutate, TanStack Query solo corre los callbacks por
   * llamada de la ÚLTIMA, y las celdas anteriores quedaban «guardando» para siempre (y la semana sin poder enviarse).
   * existingEntryIdOverride: id que devolvió el guardado anterior de la misma celda (encadenado desde la cola).
   */
  const saveCell = async (save: PendingSave, cellKey: string, existingEntryIdOverride?: string | null) => {
    if (inFlightCellsRef.current.has(cellKey)) {
      queuedSavesRef.current.set(cellKey, save);
      return;
    }
    const dateStr = toISODateString(save.date);
    const sameWeek = save.weekStart === currentWeekStartRef.current;
    // En la misma semana manda la fila viva (por si cambió el encargo o la actividad después de escribir). Si ya se
    // cambió de semana, el contexto capturado: la fila de la semana nueva con el mismo uid es otra.
    const liveRow = sameWeek ? rowsRef.current.find((r) => r.uid === save.rowUid) : undefined;
    // La fila ya no está (el usuario la quitó): no hay nada que guardar.
    if (sameWeek && !liveRow) return;
    const engagementId = liveRow ? liveRow.engagementId : save.engagementId;
    // For activity-not-required rows, use adminActivityId
    const effectiveActivityId = liveRow
      ? (activityNotRequiredIds?.has(liveRow.engagementId) && adminActivityId ? adminActivityId : liveRow.activityId)
      : save.activityId;
    if (!engagementId || !effectiveActivityId) return;

    const rowEntryId = liveRow ? liveRow.entryIds[dateStr] || null : save.existingEntryId;
    const existingEntryId = existingEntryIdOverride !== undefined ? existingEntryIdOverride : rowEntryId;

    inFlightCellsRef.current.add(cellKey);
    if (isMountedRef.current) {
      markCell(setSavingCells, cellKey, true);
      markCell(setSavedCells, cellKey, false);
    }
    setCellError(cellKey, null);

    let nextEntryId: string | null | undefined;
    try {
      const result = await upsertEntry.mutateAsync({
        staffId,
        engagementId,
        activityId: effectiveActivityId,
        dateWorked: save.date,
        hours: save.hours,
        // El período de la semana de la celda, no el de la semana que se ve ahora.
        periodId: save.periodId,
        existingEntryId,
      });
      const savedId =
        result?.action === "deleted" ? null : (result as { time_id?: string } | undefined)?.time_id;
      if (result?.action !== "skipped" && savedId !== undefined) {
        nextEntryId = savedId;
        // Solo si la celda sigue en pantalla (misma semana); si no, la fila con ese uid es de otra semana.
        if (save.weekStart === currentWeekStartRef.current) setRows((prev) =>
          prev.map((r) =>
            r.uid === save.rowUid ? { ...r, entryIds: { ...r.entryIds, [dateStr]: savedId } } : r
          )
        );
      }
      if (isMountedRef.current) {
        markCell(setSavedCells, cellKey, true);
        // Clear saved indicator after 2 seconds
        setTimeout(() => {
          if (isMountedRef.current) markCell(setSavedCells, cellKey, false);
        }, 2000);
      }
    } catch {
      // El toast ya lo muestra el hook; la celda queda marcada con «Reintentar» (salvo que ya haya otro valor en cola,
      // que se manda enseguida).
      if (!queuedSavesRef.current.has(cellKey)) {
        if (save.weekStart === currentWeekStartRef.current) {
          setCellError(cellKey, { rowUid: save.rowUid, dateStr });
        } else {
          // La celda es de otra semana (se cambió mientras se guardaba): marcarla dejaría la semana visible en error
          // sin «Reintentar». Se avisa con la fecha para que el usuario vuelva a cargarla.
          toast.error(t("timesheet.otherWeekSaveFailed", { date: dateStr.split("-").reverse().join("/") }));
        }
      }
    } finally {
      inFlightCellsRef.current.delete(cellKey);
      if (isMountedRef.current) markCell(setSavingCells, cellKey, false);
      const queued = queuedSavesRef.current.get(cellKey);
      if (queued) {
        queuedSavesRef.current.delete(cellKey);
        // El id creado solo vale para el mismo par: si la fila cambió de encargo/actividad entretanto, se usaría el
        // id del par viejo y las horas quedarían ahí (un guardado con id solo actualiza horas).
        const samePair = queued.engagementId === engagementId && queued.activityId === effectiveActivityId;
        void saveCellRef.current(queued, cellKey, samePair ? nextEntryId : undefined);
      }
    }
  };
  // Los temporizadores y el desmontaje llaman siempre a la versión vigente (con props y mutación actuales).
  const saveCellRef = useRef(saveCell);
  saveCellRef.current = saveCell;

  /** Guarda ya una celda con autoguardado pendiente (al salir de la celda, al cambiar de semana, al desmontar). */
  const flushCell = useCallback((cellKey: string) => {
    const timer = debounceTimers.current[cellKey];
    if (timer) {
      clearTimeout(timer);
      delete debounceTimers.current[cellKey];
    }
    const save = pendingSavesRef.current.get(cellKey);
    if (!save) return;
    pendingSavesRef.current.delete(cellKey);
    if (isMountedRef.current) markCell(setPendingCells, cellKey, false);
    void saveCellRef.current(save, cellKey);
  }, []);

  const flushAllCells = useCallback(() => {
    Array.from(pendingSavesRef.current.keys()).forEach(flushCell);
  }, [flushCell]);

  // Al cambiar de semana se guarda ya lo pendiente de la semana anterior (con sus filas y fechas): si se esperara al
  // temporizador, el guardado buscaría la fila entre las de la semana nueva y no la encontraría.
  // Las celdas con error de esa semana se descartan (la página ya pidió confirmación antes de cambiar): si quedaran,
  // una fila con el mismo encargo/actividad en la semana nueva arrastraría un error de un día que ya no se ve y la
  // semana no se podría enviar.
  const prevWeekStartRef = useRef(weekStartStr);
  useEffect(() => {
    if (prevWeekStartRef.current !== weekStartStr) {
      flushAllCells();
      errorCellsRef.current.clear();
      setErrorCells(new Map());
      setSavedCells(new Set());
    }
  }, [weekStartStr, flushAllCells]);

  // Sync rows when entries change. En la misma semana se COMBINA con lo que hay en pantalla (ver mergeGridRows): un
  // reemplazo completo borraba las filas nuevas y las horas que todavía esperaban su guardado.
  useEffect(() => {
    if (prevWeekStartRef.current !== weekStartStr) {
      prevWeekStartRef.current = weekStartStr;
      setRows(initialRows);
      return;
    }
    const protectedCells = new Set([
      ...pendingSavesRef.current.keys(),
      ...inFlightCellsRef.current,
      ...queuedSavesRef.current.keys(),
      ...errorCellsRef.current.keys(),
    ]);
    const dateStrs = weekDates.map(toISODateString);
    setRows((prev) => mergeGridRows(prev, initialRows, protectedCells, dateStrs));
    // weekDates/weekStartStr se leen solo para decidir combinar o reemplazar; el disparador es la recarga.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRows]);

  // Keep rowsRef in sync with current rows state
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  // errorCellsRef sigue al estado también cuando lo cambian el lote «Guardar» o la limpieza de filas.
  useEffect(() => {
    errorCellsRef.current = new Map(errorCells);
  }, [errorCells]);

  // Al desmontar (salir de la página) se guarda lo pendiente en vez de descartarlo.
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      flushAllCells();
    };
  }, [flushAllCells]);

  // BUG 0220-63: Engagement date boundary lookup (must be before saveNowTrigger and handleHoursChange)
  const engagementDateMap = useMemo(() => {
    const map = new Map<string, { start: string | null; end: string | null }>();
    engagements.forEach(eng => {
      map.set(eng.engagement_id, { start: eng.start_date, end: eng.end_date });
    });
    return map;
  }, [engagements]);

  // Administrativos por sociedad (2026-11-20, review del PR): encargos que solo están para nombrar filas ya
  // cargadas. En esas filas se editan las celdas con hora guardada; una celda vacía crearía una fila nueva que el
  // guardado rechaza (ADMIN_ENGAGEMENT_SOCIETY), así que queda deshabilitada.
  const recordedOnlyIds = useMemo(
    () => new Set(engagements.filter((eng) => eng.recordedOnly).map((eng) => eng.engagement_id)),
    [engagements]
  );

  // BUG 0220-63: Week-overlap dropdown filtering (grid-owned)
  const availableEngagements = useMemo(() => {
    const usedIds = new Set(rows.map(r => r.engagementId).filter(Boolean));
    const filtered = engagements.filter(eng => {
      if (usedIds.has(eng.engagement_id)) return true;
      const startOk = !eng.start_date || eng.start_date <= weekEndStr;
      const endOk = !eng.end_date || eng.end_date >= weekStartStr;
      return startOk && endOk;
    });
    return sortEngagements(filtered);
  }, [engagements, rows, weekStartStr, weekEndStr]);

  // BUG #29: Notify parent of save status changes
  // Prioridad: un error pesa más que un guardado en curso, y este más que una celda esperando su turno.
  useEffect(() => {
    if (errorCells.size > 0) {
      onSaveStatusChange?.("error");
    } else if (savingCells.size > 0) {
      onSaveStatusChange?.("saving");
    } else if (pendingCells.size > 0) {
      onSaveStatusChange?.("pending");
    } else if (savedCells.size > 0) {
      onSaveStatusChange?.("saved");
    } else {
      onSaveStatusChange?.("idle");
    }
  }, [errorCells.size, savingCells.size, pendingCells.size, savedCells.size, onSaveStatusChange]);

  // BUG #0213-23: Handle "Save Now" trigger from parent
  const BATCH_SIZE = 10;
  const prevSaveNowTrigger = useRef(0);
  useEffect(() => {
    if (saveNowTrigger && saveNowTrigger > prevSaveNowTrigger.current) {
      prevSaveNowTrigger.current = saveNowTrigger;

      // Double-click guard: ignore if a batch is already in progress
      if (isBatchSavingRef.current) return;

      // Clear all pending debounce timers and save immediately (el lote guarda todas las celdas, incluidas esas).
      Object.entries(debounceTimers.current).forEach(([key, timer]) => {
        clearTimeout(timer);
        delete debounceTimers.current[key];
      });
      pendingSavesRef.current.clear();
      setPendingCells(new Set());

      // 1. Collect all cells that need saving or deleting
      const cellsToSave: {
        cellKey: string;
        rowUid: string;
        dateStr: string;
        params: Parameters<typeof upsertEntry.mutateAsync>[0];
      }[] = [];

      rowsRef.current.forEach((row) => {
        if (!row.engagementId) return;
        // Approved line guard: skip approved (engagement, activity) pairs in batch save
        const rowApproval = lineApprovals.find(la => la.engagement_id === row.engagementId && la.activity_id === row.activityId);
        if (rowApproval?.status === "approved") return;
        const isActNotReq = activityNotRequiredIds?.has(row.engagementId);
        const effectiveActivityId = isActNotReq && adminActivityId ? adminActivityId : row.activityId;
        if (!effectiveActivityId) return;
        weekDates.forEach((date) => {
          const dateStr = toISODateString(date);
          const hours = row.hours[dateStr];
          const existingEntryId = row.entryIds[dateStr] || null;
          const hasHours = hours !== undefined && hours > 0;
          // Only treat explicit zero as deletion (not undefined)
          const needsDeletion = hours === 0 && !!existingEntryId;

          // BUG 0220-63: Engagement date range guard for batch save
          const batchEngDates = engagementDateMap.get(row.engagementId);
          if (batchEngDates && hasHours) {
            if ((batchEngDates.start && dateStr < batchEngDates.start) || (batchEngDates.end && dateStr > batchEngDates.end)) {
              return; // skip out-of-range cells silently in batch (inside forEach, not for-of)
            }
          }

          if (hasHours || needsDeletion) {
            // Celda con un guardado en curso: no se manda en paralelo; su valor actual espera en la cola de la celda.
            const inFlightKey = cellKeyOf(row.uid, dateStr);
            if (inFlightCellsRef.current.has(inFlightKey)) {
              queuedSavesRef.current.set(inFlightKey, captureSaveRef.current(row, date, hasHours ? hours : 0));
              return;
            }
            cellsToSave.push({
              cellKey: cellKeyOf(row.uid, dateStr),
              rowUid: row.uid,
              dateStr,
              params: {
                staffId,
                engagementId: row.engagementId,
                activityId: effectiveActivityId,
                dateWorked: date,
                hours: hasHours ? hours : 0,
                periodId,
                existingEntryId,
              },
            });
          }
        });
      });

      if (cellsToSave.length === 0) return;

      // 2. Mark all cells as saving and lock the batch
      isBatchSavingRef.current = true;
      const allCellKeys = new Set(cellsToSave.map((c) => c.cellKey));
      allCellKeys.forEach((k) => inFlightCellsRef.current.add(k));
      setSavingCells((prev) => new Set([...prev, ...allCellKeys]));

      // 3. Execute batch with concurrency limit
      // Semana del lote e id que devolvió cada celda: lo que se escribió en una celda mientras el lote la guardaba
      // sale después con ESE id (si no, sería un segundo INSERT de la misma hora y chocaría con el índice único).
      const batchWeekStart = weekStartStr;
      const batchEntryIds = new Map<string, string | null>();

      const executeBatch = async () => {
        try {
          const allResults: PromiseSettledResult<unknown>[] = [];

          for (let i = 0; i < cellsToSave.length; i += BATCH_SIZE) {
            const chunk = cellsToSave.slice(i, i + BATCH_SIZE);
            const results = await Promise.allSettled(
              chunk.map((cell) => upsertEntry.mutateAsync(cell.params))
            );
            results.forEach((r, j) => {
              if (r.status !== "fulfilled") return;
              const value = r.value as { action?: string; time_id?: string } | undefined;
              const id = value?.action === "deleted" ? null : value?.time_id;
              if (value?.action !== "skipped" && id !== undefined) batchEntryIds.set(chunk[j].cellKey, id);
            });
            allResults.push(...results);
          }

          const stillSameWeek = batchWeekStart === currentWeekStartRef.current;
          // Los ids nuevos quedan en sus filas (como en el guardado por celda), si la semana sigue en pantalla.
          if (stillSameWeek && batchEntryIds.size > 0) {
            setRows((prev) =>
              prev.map((r) => {
                let entryIds = r.entryIds;
                cellsToSave.forEach((cell) => {
                  if (cell.rowUid !== r.uid || !batchEntryIds.has(cell.cellKey)) return;
                  entryIds = { ...entryIds, [cell.dateStr]: batchEntryIds.get(cell.cellKey) ?? null };
                });
                return entryIds === r.entryIds ? r : { ...r, entryIds };
              })
            );
          }

          // Guard against unmount
          if (!isMountedRef.current) return;

          // Clear all saving indicators atomically
          setSavingCells((prev) => {
            const next = new Set(prev);
            allCellKeys.forEach((key) => next.delete(key));
            return next;
          });

          // Handle results
          const failCount = allResults.filter(
            (r) => r.status === "rejected"
          ).length;

          // Cada celda queda marcada con su resultado: las fallidas con «Reintentar», las demás sin error. Si ya se cambió
          // de semana, no: esas celdas no se ven y el error bloquearía la semana nueva sin botón para reintentar.
          if (stillSameWeek) setErrorCells((prev) => {
            const next = new Map(prev);
            cellsToSave.forEach((cell, i) => {
              if (allResults[i]?.status === "rejected") {
                next.set(cell.cellKey, { rowUid: cell.rowUid, dateStr: cell.dateStr });
              } else {
                next.delete(cell.cellKey);
              }
            });
            return next;
          });

          if (failCount > 0) {
            const errors = allResults
              .filter((r) => r.status === "rejected")
              .map((r) => (r as PromiseRejectedResult).reason);
            logger.error("Batch save partial failure", {
              failCount,
              total: allResults.length,
              errors,
            });
            toast.error(
              t("timesheet.saveDraftPartialError", { count: failCount })
            );
          } else {
            toast.success(t("timesheet.saveDraftSuccess"));
            // Mark successful cells with green checkmark
            const savedKeySet = new Set(cellsToSave.map((c) => c.cellKey));
            setSavedCells((prev) => new Set([...prev, ...savedKeySet]));
            setTimeout(() => {
              if (!isMountedRef.current) return;
              setSavedCells((prev) => {
                const next = new Set(prev);
                savedKeySet.forEach((key) => next.delete(key));
                return next;
              });
            }, 2000);
          }
        } finally {
          allCellKeys.forEach((k) => inFlightCellsRef.current.delete(k));
          // Fail-safe: always clear savingCells and unlock batch flag
          if (isMountedRef.current) {
            setSavingCells((prev) => {
              const next = new Set(prev);
              allCellKeys.forEach((k) => next.delete(k));
              return next;
            });
          }
          isBatchSavingRef.current = false;
          // Lo que se escribió en esas celdas mientras corría el lote esperó en la cola: se manda DESPUÉS de limpiar
          // las marcas del lote, así su marca «guardando» queda puesta hasta que termine.
          allCellKeys.forEach((k) => {
            const queued = queuedSavesRef.current.get(k);
            if (!queued) return;
            queuedSavesRef.current.delete(k);
            const batchCell = cellsToSave.find((c) => c.cellKey === k);
            const samePair =
              !!batchCell &&
              queued.engagementId === batchCell.params.engagementId &&
              queued.activityId === batchCell.params.activityId;
            void saveCellRef.current(queued, k, samePair && batchEntryIds.has(k) ? batchEntryIds.get(k) : undefined);
          });
        }
      };

      executeBatch();
    }
    // lineApprovals/activityNotRequiredIds/adminActivityId are read from the current closure
    // at trigger time via rowsRef; adding them would re-arm the effect on every prop change
    // (unintentionally triggering a batch save). rowsRef keeps their values fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveNowTrigger, weekDates, staffId, periodId, upsertEntry, t, engagementDateMap]);

  const addNewRow = () => {
    const uid = `new-${Date.now()}`;
    setRows([
      ...rows,
      {
        uid,
        id: uid,
        engagementId: "",
        activityId: "",
        hours: {},
        entryIds: {},
      },
    ]);
  };

  // Una fila que desaparece de la pantalla (el usuario la quitó o se fusionó con otra) se lleva sus guardados
  // pendientes y sus errores: si no, el estado quedaría en «sin guardar» para siempre.
  useEffect(() => {
    const liveUids = new Set(rows.map((r) => r.uid));
    let prunedPending = false;
    pendingSavesRef.current.forEach((save, cellKey) => {
      if (liveUids.has(save.rowUid)) return;
      clearTimeout(debounceTimers.current[cellKey]);
      delete debounceTimers.current[cellKey];
      pendingSavesRef.current.delete(cellKey);
      prunedPending = true;
    });
    if (prunedPending) setPendingCells(new Set(pendingSavesRef.current.keys()));
    setErrorCells((prev) => {
      const stale = [...prev.entries()].filter(([, cell]) => !liveUids.has(cell.rowUid));
      if (stale.length === 0) return prev;
      const next = new Map(prev);
      stale.forEach(([key]) => next.delete(key));
      return next;
    });
  }, [rows]);

  const removeRow = (rowId: string) => {
    const row = rows.find((r) => r.id === rowId);
    if (!row) return;

    const entryIdsToDelete = Object.values(row.entryIds).filter(
      (id): id is string => !!id
    );

    // Empty/new row: remove locally, no DB call, no confirmation
    if (entryIdsToDelete.length === 0) {
      setRows((prev) => prev.filter((r) => r.id !== rowId));
      return;
    }

    // Row has saved entries: require confirmation
    setDeleteRowId(rowId);
  };

  const confirmDeleteRow = async () => {
    if (!deleteRowId) return;

    const row = rows.find((r) => r.id === deleteRowId);
    if (!row) {
      setDeleteRowId(null);
      return;
    }

    const entryIdsToDelete = Object.values(row.entryIds).filter(
      (id): id is string => !!id
    );

    if (entryIdsToDelete.length === 0) {
      setRows((prev) => prev.filter((r) => r.id !== deleteRowId));
      setDeleteRowId(null);
      return;
    }

    // Snapshot for rollback
    const previousRows = rows;

    // Optimistic UI removal
    setRows((prev) => prev.filter((r) => r.id !== deleteRowId));

    try {
      await deleteRowEntries.mutateAsync(entryIdsToDelete);
      setDeleteRowId(null);
    } catch (e) {
      // Deterministic logging + rollback
      logger.error("Failed to delete timesheet row entries", e);
      setRows(previousRows);
      setDeleteRowId(null);
      toast.error(t("timesheet.deleteRowError"));
    }
  };

  const handleEngagementChange = (rowId: string, engagementId: string) => {
    const currentRow = rows.find(r => r.id === rowId);
    if (!currentRow) return;

    // Auto-assign ADM activity for activity-not-required engagements.
    // 0827-184: anchored on funcion, not the stored activity_required flag. funcion == null
    // (legacy, unset) is NOT auto-ADM — it fails closed like funcion === 1 (activity required).
    const engagementObj = engagements.find(e => e.engagement_id === engagementId);
    const activityRequired = engagementObj?.funcion == null || engagementObj.funcion === 1;
    const { nextActivityId } = normalizeActivityForEngagement({
      engagementId,
      currentActivityId: currentRow.activityId,
      adminActivityId: adminActivityId ?? null,
      activityRequired,
    });
    // 0827-184: validate the carried-over activity against the real rule
    // (filterActivitiesForEngagement, without a currentActivityId to preserve) instead of a
    // manual service-code comparison — that comparison never cleared a stale activity whose
    // service happened to still match the new practica on a funcion == null (legacy, unset)
    // engagement, defeating its fail-closed guarantee (the selector showed disabled, but the
    // hour cells and submit stayed open because row.activityId was non-empty).
    let activityId = nextActivityId;
    if (activityId) {
      // 1113-235: también la regla por rol — al cambiar de encargo la fila forma un par nuevo.
      const stillValid = filterActivitiesForEngagement(
        activities,
        engagementObj?.funcion,
        engagementObj?.practica,
        undefined,
        activityRoleContext,
      ).some(a => a.activity_id === activityId);
      if (!stillValid) {
        activityId = "";
      }
    }

    // Especialistas ITA/Tax: se selecciona su única actividad de Auditoría. Va antes de los controles de
    // línea aprobada y duplicados para que también la revisen. No aplica a filas con horas guardadas (este
    // cambio no se escribe en la base y la pantalla mostraría una actividad que no está guardada) ni con horas
    // escritas sin guardar: si la fila se fusionara con otra, se perderían su guardado pendiente y su «Reintentar».
    const hasSavedEntries = Object.values(currentRow.entryIds).some(Boolean);
    const hasTypedHours = Object.values(currentRow.hours).some((h) => h > 0);
    if (!activityId && !hasSavedEntries && !hasTypedHours) {
      activityId =
        getSpecialistAutoActivityId(
          activities,
          engagementObj?.funcion,
          engagementObj?.practica,
          activityRoleContext,
        ) ?? "";
    }

    // BUG 0508-106 Plan v3: block only the specific (engagement, activity) pair if approved.
    // Guard moved after normalizeActivityForEngagement so we know the resulting activity.
    // If activityId is empty (activity required, not yet chosen), allow — handleActivityChange guards it.
    if (activityId) {
      const targetApproval = lineApprovals.find(
        la => la.engagement_id === engagementId && la.activity_id === activityId
      );
      if (targetApproval?.status === "approved") {
        toast.error(t("timesheet.cannotSelectApprovedEngagementActivity"));
        return;
      }
    }

    // Check for duplicate — another row with same engagement+activity
    const existingRow = rows.find(r => r.id !== rowId && r.engagementId === engagementId && r.activityId === activityId && activityId !== '');
    if (existingRow) {
      const mergedHours = { ...existingRow.hours };
      const mergedEntryIds = { ...existingRow.entryIds };
      Object.entries(currentRow.hours).forEach(([dateStr, hrs]) => {
        mergedHours[dateStr] = (mergedHours[dateStr] || 0) + (hrs || 0);
      });
      setRows(
        rows
          .map(row => row.id === existingRow.id ? { ...row, hours: mergedHours, entryIds: mergedEntryIds } : row)
          .filter(r => r.id !== rowId)
      );
      toast.warning(t('timesheet.rowMerged'));
      return;
    }

    setRows(
      rows.map((row) =>
        row.id === rowId ? { ...row, engagementId, activityId, id: activityId ? `${engagementId}-${activityId}` : `${engagementId}-new` } : row
      )
    );
  };

  const handleActivityChange = (rowId: string, activityId: string) => {
    const currentRow = rows.find(r => r.id === rowId);
    if (!currentRow) return;
    const engagementId = currentRow.engagementId;

    // BUG 0508-106 Plan v3: block if this (engagement, activity) pair is already approved
    if (engagementId) {
      const targetApproval = lineApprovals.find(
        la => la.engagement_id === engagementId && la.activity_id === activityId
      );
      if (targetApproval?.status === "approved") {
        toast.error(t("timesheet.cannotSelectApprovedEngagementActivity"));
        return;
      }
    }

    // Check for duplicate
    const existingRow = rows.find(r => r.id !== rowId && r.engagementId === engagementId && r.activityId === activityId && engagementId !== '');
    if (existingRow) {
      const mergedHours = { ...existingRow.hours };
      const mergedEntryIds = { ...existingRow.entryIds };
      Object.entries(currentRow.hours).forEach(([dateStr, hrs]) => {
        mergedHours[dateStr] = (mergedHours[dateStr] || 0) + (hrs || 0);
      });
      setRows(
        rows
          .map(row => row.id === existingRow.id ? { ...row, hours: mergedHours, entryIds: mergedEntryIds } : row)
          .filter(r => r.id !== rowId)
      );
      toast.warning(t('timesheet.rowMerged'));
      return;
    }

    setRows(
      rows.map((row) =>
        row.id === rowId ? { ...row, activityId, id: engagementId ? `${engagementId}-${activityId}` : `new-${activityId}` } : row
      )
    );

    // BUG 0227-68: Persist activity change to DB for existing entries
    const existingEntryIds = Object.values(currentRow.entryIds).filter(
      (id): id is string => !!id
    );
    if (existingEntryIds.length > 0) {
      updateEntryActivity.mutate(
        { entryIds: existingEntryIds, newActivityId: activityId },
        {
          onError: () => {
            // Rollback local state on failure
            setRows((prev) =>
              prev.map((row) =>
                row.id === `${engagementId}-${activityId}`
                  ? { ...row, activityId: currentRow.activityId, id: currentRow.id }
                  : row
              )
            );
            toast.error(t("timesheet.activityChangeError"));
          },
        }
      );
    }
  };

  // rowUid: identidad estable de la fila (ver GridRow.uid).
  const handleHoursChange = useCallback(
    (rowUid: string, date: Date, value: string) => {
      const dateStr = toISODateString(date);
      const hours = parseFloat(value) || 0;
      const cellKey = cellKeyOf(rowUid, dateStr);
      const currentRow = rowsRef.current.find((r) => r.uid === rowUid);

      // Holiday guard: check before saving
      const holidayName = holidayMap?.get(dateStr);
      if (holidayName && hours > 0) {
        if (!holidayEngagementId) {
          toast.error(t("timesheet.holidayNotConfiguredAttempt"));
          return;
        }
        if (currentRow && currentRow.engagementId !== holidayEngagementId) {
          toast.error(t("timesheet.holidayBlocked", { name: holidayName }));
          return;
        }
      }

      // BUG 0220-63: Engagement date range guard
      if (currentRow && hours > 0) {
        const engDates = engagementDateMap.get(currentRow.engagementId);
        if (engDates) {
          if ((engDates.start && dateStr < engDates.start) || (engDates.end && dateStr > engDates.end)) {
            toast.error(t("timesheet.dateOutsideEngagementRange"));
            return;
          }
        }
      }

      // Approved line guard — check the specific (engagement, activity) pair
      if (currentRow) {
        const rowApproval = lineApprovals.find(
          la => la.engagement_id === currentRow.engagementId
             && la.activity_id   === currentRow.activityId
        );
        if (rowApproval?.status === "approved") return;
      }

      // Update local state immediately
      setRows((prevRows) =>
        prevRows.map((row) =>
          row.uid === rowUid
            ? { ...row, hours: { ...row.hours, [dateStr]: hours } }
            : row
        )
      );

      // Guardado diferido: queda registrado como pendiente (protegido de las recargas) hasta que vence la espera
      // o el usuario sale de la celda (flushCell).
      if (debounceTimers.current[cellKey]) {
        clearTimeout(debounceTimers.current[cellKey]);
      }
      if (!currentRow) return;
      pendingSavesRef.current.set(cellKey, captureSaveRef.current(currentRow, date, hours));
      markCell(setPendingCells, cellKey, true);
      debounceTimers.current[cellKey] = setTimeout(() => flushCell(cellKey), autoSaveSeconds * 1000);
    },
    [autoSaveSeconds, holidayMap, holidayEngagementId, t, lineApprovals, engagementDateMap, flushCell]
  );

  /** Reintenta una celda cuyo guardado falló, con el valor que muestra ahora. */
  const retryCell = (rowUid: string, dateStr: string) => {
    const row = rowsRef.current.find((r) => r.uid === rowUid);
    const date = weekDates.find((d) => toISODateString(d) === dateStr);
    if (!row || !date) return;
    void saveCell(captureSave(row, date, row.hours[dateStr] ?? 0), cellKeyOf(rowUid, dateStr));
  };

  /** Estado de guardado de una fila, a partir de sus celdas (para el indicador junto al total). */
  const rowSaveState = (rowUid: string): "error" | "saving" | "pending" | "saved" | null => {
    const prefix = `${rowUid}-`;
    const hasAny = (keys: Iterable<string>) => {
      for (const k of keys) if (k.startsWith(prefix)) return true;
      return false;
    };
    if (hasAny(errorCells.keys())) return "error";
    if (hasAny(savingCells)) return "saving";
    if (hasAny(pendingCells)) return "pending";
    if (hasAny(savedCells)) return "saved";
    return null;
  };

  // Fila sin encargo, o sin actividad cuando el encargo la exige (los no-Cliente usan ADM automáticamente).
  const hasIncompleteRow = rows.some(
    (r) => !r.engagementId || (!r.activityId && !activityNotRequiredIds?.has(r.engagementId))
  );

  const calculateRowTotal = (row: GridRow) => {
    return weekDates.reduce(
      (sum, date) => sum + (row.hours[toISODateString(date)] || 0),
      0
    );
  };

  const calculateColumnTotal = (date: Date) => {
    const dateStr = toISODateString(date);
    return rows.reduce((sum, row) => sum + (row.hours[dateStr] || 0), 0);
  };

  const calculateGrandTotal = () => {
    return rows.reduce((sum, row) => sum + calculateRowTotal(row), 0);
  };

  // Un total está bien si cae dentro de [mín, máx] -- misma regla que getDailyHourViolations.
  // Antes se exigía igualdad con el mínimo: con DAILY_MIN 7 / DAILY_MAX 9, un día de 8 h salía en rojo.
  // Se compara en centésimas para no depender de errores de punto flotante (0.1 + 0.2).
  const isWithinLimits = (total: number, min: number, max: number) => {
    const cents = Math.round(total * 100);
    return cents >= Math.round(min * 100) && cents <= Math.round(max * 100);
  };

  const isWeeklyAtTarget = () => {
    const total = calculateGrandTotal();
    return total > 0 && isWithinLimits(total, weeklyMin, weeklyMax);
  };

  // Track used activities per engagement for dropdown filtering
  const usedActivitiesByEngagement = useMemo(() => {
    const map = new Map<string, Set<string>>();
    rows.forEach(row => {
      if (row.engagementId && row.activityId) {
        if (!map.has(row.engagementId)) map.set(row.engagementId, new Set());
        map.get(row.engagementId)!.add(row.activityId);
      }
    });
    return map;
  }, [rows]);

  // Map engagement → service code (practica) to filter activities per row.
  const practicaByEngagement = useMemo(() => {
    const map = new Map<string, number | null>();
    engagements.forEach(e => map.set(e.engagement_id, e.practica));
    return map;
  }, [engagements]);

  // Map engagement → funcion (0827-184) to filter activities per row.
  const funcionByEngagement = useMemo(() => {
    const map = new Map<string, number | null>();
    engagements.forEach(e => map.set(e.engagement_id, e.funcion));
    return map;
  }, [engagements]);


  // Get approval status for a specific (engagement, activity) pair
  const getApprovalStatus = (engagementId: string, activityId: string) => {
    return lineApprovals.find(
      (la) => la.engagement_id === engagementId && la.activity_id === activityId
    );
  };

  const renderApprovalBadge = (engagementId: string, activityId: string) => {
    const approval = getApprovalStatus(engagementId, activityId);
    if (!approval) return null;

    const statusConfig = {
      pending: { icon: Clock, className: "bg-warning/20 text-warning-foreground border-warning/30", label: t("approval.status.pending") },
      approved: { icon: Check, className: "bg-success/20 text-success-foreground border-success/30", label: t("approval.status.approved") },
      rejected: { icon: X, className: "bg-destructive/20 text-destructive border-destructive/30", label: t("approval.status.rejected") },
    };

    // Con una solicitud de reversión abierta la fila sigue aprobada y bloqueada; el badge lo
    // avisa sin cambiar el estado real (el tooltip lo aclara).
    const isReversalRequested =
      approval.status === "approved" && getLineReversalState?.(engagementId, activityId)?.status === "requested";
    if (isReversalRequested) {
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="outline" className="ml-2 text-xs py-0 bg-warning/20 text-warning-foreground border-warning/30">
              <Clock className="h-3 w-3 mr-1" />
              {t("timesheet.lineReversal.badge")}
            </Badge>
          </TooltipTrigger>
          <TooltipContent>
            <p className="max-w-xs">{t("timesheet.lineReversal.badgeTooltip")}</p>
          </TooltipContent>
        </Tooltip>
      );
    }

    // Reversión aprobada: en la base es `rejected` (reutiliza el flujo de corrección), pero el
    // dueño la pidió y el admin la aprobó; mostrarla como "Rechazado" se lee como un error.
    if (approval.status === "rejected" && approval.is_reverted) {
      return (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge
                variant="outline"
                className="ml-2 text-xs py-0 bg-warning/20 text-warning-foreground border-warning/30"
                data-testid="line-reverted-badge"
              >
                <RotateCcw className="h-3 w-3 mr-1" />
                {t("timesheet.lineReversal.approvedBadge")}
              </Badge>
            </TooltipTrigger>
            <TooltipContent>
              <p className="max-w-xs">{t("timesheet.lineReversal.approvedBadgeTooltip")}</p>
            </TooltipContent>
          </Tooltip>
          <p className="mt-1 text-xs text-warning-foreground italic leading-tight w-full">
            {approval.review_notes?.trim()
              ? t("timesheet.lineReversal.approvedNote", { notes: approval.review_notes.trim() })
              : t("timesheet.lineReversal.approvedNoteNoReason")}
          </p>
        </>
      );
    }

    const config = statusConfig[approval.status];
    const Icon = config.icon;

    return (
      <>
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="outline" className={cn("ml-2 text-xs py-0", config.className)}>
              <Icon className="h-3 w-3 mr-1" />
              {config.label}
            </Badge>
          </TooltipTrigger>
          {approval.review_notes && (
            <TooltipContent>
              <p className="max-w-xs">{approval.review_notes}</p>
            </TooltipContent>
          )}
        </Tooltip>
        {approval.status === "rejected" && approval.review_notes?.trim() && (
          <p className="mt-1 text-xs text-destructive/90 italic leading-tight w-full">
            {t("approval.rejectionNote")} {approval.review_notes}
          </p>
        )}
      </>
    );
  };

  // Celda de acciones de una fila aprobada: el candado de siempre o, si la página ofrece la
  // reversión por fila, el menú ⋮ (D5). La causa de una opción deshabilitada va como texto dentro
  // del menú, no como tooltip: un elemento deshabilitado no dispara hover y en móvil no hay hover.
  const renderApprovedRowAction = (engagementId: string, activityId: string) => {
    const state = getLineReversalState?.(engagementId, activityId);
    if (!state || state.status === "unavailable" || !onRequestLineReversal) {
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="inline-flex rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Lock aria-label={t("timesheet.lineApproved")} className="h-4 w-4 text-muted-foreground mx-auto" />
            </span>
          </TooltipTrigger>
          <TooltipContent>
            <p className="max-w-xs">{state?.status === "unavailable" && state.reason ? state.reason : t("timesheet.lineApproved")}</p>
          </TooltipContent>
        </Tooltip>
      );
    }
    const reasonId = `line-reversal-reason-${engagementId}-${activityId}`;
    const reason = state.status === "available" ? null : state.reason;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground"
            aria-label={t("timesheet.lineReversal.rowActions")}
            data-testid="line-reversal-menu"
          >
            <MoreVertical className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel className="flex items-center gap-2 font-normal text-muted-foreground">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            {t("timesheet.lineApproved")}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={state.status !== "available"}
            aria-describedby={reason ? reasonId : undefined}
            onSelect={() => onRequestLineReversal(engagementId, activityId)}
          >
            <RotateCcw className="h-4 w-4 mr-2" aria-hidden="true" />
            {t("timesheet.lineReversal.request")}
          </DropdownMenuItem>
          {reason && (
            <p id={reasonId} className="px-2 pb-2 pt-1 text-xs text-muted-foreground leading-snug">
              {reason}
            </p>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  return (
    <div className="bg-card rounded-xl border border-border overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="bg-muted/50 border-b border-border">
              <th className="text-center p-4 font-semibold text-foreground min-w-[200px] border-r border-border">
                {t("timesheet.engagement")}
              </th>
              <th className="text-center p-4 font-semibold text-foreground min-w-[140px] border-r border-border">
                {t("timesheet.activity")}
              </th>
              {weekDates.map((date, index) => {
                const dateStr = toISODateString(date);
                const holidayName = holidayMap?.get(dateStr);
                return (
                  <th
                    key={index}
                    className={cn(
                      "text-center p-4 font-semibold text-foreground w-20 border-r border-border",
                      holidayName && "bg-warning/10"
                    )}
                  >
                    <div className="capitalize flex items-center justify-center gap-1">
                      {getDayName(date, lang)}
                      {holidayName && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <CalendarIcon className="h-3 w-3 text-warning-foreground" />
                          </TooltipTrigger>
                          <TooltipContent>
                            <p>{t("timesheet.holidayTooltip", { name: holidayName })}</p>
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground font-normal font-mono">
                      {formatDayMonth(date, lang)}
                    </div>
                  </th>
                );
              })}
              <th className="text-center p-4 font-semibold text-foreground w-20 bg-muted border-r border-border">
                {t("timesheet.total")}
              </th>
              <th className="w-10 text-center"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const rowApproval = getApprovalStatus(row.engagementId, row.activityId);
              const isRowApproved = rowApproval?.status === "approved";
              const isRowLocked = isLocked || isRowApproved;
              // Mientras una celda de la fila se guarda, su par (encargo/actividad) no cambia: la hora recién creada
              // quedaría en el par viejo (al cambiar la actividad se mueven solo las horas con id ya conocido).
              // Se mira savingCells directo (no rowSaveState, que da prioridad al error): una fila con una celda fallida y
              // otra guardándose también tiene que quedar bloqueada.
              const isRowSaving = [...savingCells].some((k) => k.startsWith(`${row.uid}-`));
              // 0827-184 review#15: the Select preserves row.activityId for display even when it
              // no longer matches the engagement's funcion/practica (e.g. stale cross-practica
              // activity, or funcion reset to null), so an editable row can look "selected" while
              // holding an invalid activity. Cross-check against the canonical filter (without
              // preserving) to keep hour cells locked until a valid activity is chosen.
              const isActivityInvalidForEngagement =
                !isRowLocked &&
                !!row.engagementId &&
                !!row.activityId &&
                !filterActivitiesForEngagement(
                  activities,
                  funcionByEngagement.get(row.engagementId),
                  practicaByEngagement.get(row.engagementId),
                ).some((act) => act.activity_id === row.activityId);
              return (
              <tr
                key={row.uid}
                className={cn(
                  "border-b border-border hover:bg-muted/30",
                  isRowApproved && !isLocked && "bg-success/5"
                )}
              >
              <td className="p-2 text-left border-r border-border">
                  <div className="flex flex-wrap items-center">
                    <TimesheetEngagementCombobox
                      engagements={availableEngagements}
                      value={row.engagementId}
                      onValueChange={(val) => handleEngagementChange(row.id, val)}
                      disabled={isRowLocked || isRowSaving}
                      placeholder={t("timesheet.selectEngagement")}
                      assignedEngagementIds={assignedEngagementIds}
                      pinnedEngagementId={holidayEngagementId}
                    />
                    {row.engagementId && row.activityId && renderApprovalBadge(row.engagementId, row.activityId)}
                  </div>
                </td>
                <td className="p-2 text-left border-r border-border">
                  <Select
                    value={row.activityId}
                    onValueChange={(val) => handleActivityChange(row.id, val)}
                    disabled={
                      isRowLocked
                      || isRowSaving
                      || !row.engagementId
                      || (activityNotRequiredIds?.has(row.engagementId) ?? false)
                      || funcionByEngagement.get(row.engagementId) == null
                    }
                  >
                    <SelectTrigger className="border-0 bg-transparent focus:ring-1">
                      <SelectValue placeholder={
                        activityNotRequiredIds?.has(row.engagementId)
                          ? t("timesheet.admActivityPlaceholder")
                          : t("timesheet.selectActivity")
                      } />
                    </SelectTrigger>
                    <SelectContent>
                      {filterActivitiesForEngagement(
                        activities,
                        funcionByEngagement.get(row.engagementId),
                        practicaByEngagement.get(row.engagementId),
                        row.activityId,
                        activityRoleContext,
                      ).map((act) => {
                        const isUsedElsewhere = usedActivitiesByEngagement
                          .get(row.engagementId)?.has(act.activity_id) && row.activityId !== act.activity_id;
                        return (
                          <SelectItem key={act.activity_id} value={act.activity_id} disabled={!!isUsedElsewhere}>
                            <span className={cn("font-mono text-xs text-muted-foreground mr-2", isUsedElsewhere && "opacity-50")}>
                              {act.activity_code}
                            </span>
                            <span className={cn(isUsedElsewhere && "opacity-50")}>{act.description}</span>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                </td>
                {weekDates.map((date, dayIndex) => {
                  const dateStr = toISODateString(date);
                  const cellKey = cellKeyOf(row.uid, dateStr);
                  const cellError = errorCells.has(cellKey);
                  const isSaving = savingCells.has(cellKey);
                  const isSaved = savedCells.has(cellKey);
                  const isDayLockedByHire = lockedDaysBeforeHire?.has(dayIndex) ?? false;
                  const isDayLockedByTermination = lockedDaysAfterTermination?.has(dayIndex) ?? false;
                  const holidayName = holidayMap?.get(dateStr);
                  const isHolidayBlocked = !!holidayName && row.engagementId !== holidayEngagementId;
                  const isActivityNotRequired = activityNotRequiredIds?.has(row.engagementId);
                  const isAdmMissing = isActivityNotRequired && !adminActivityId;
                  // BUG 0220-63: Per-cell engagement date range lock
                  const engDates = engagementDateMap.get(row.engagementId);
                  const isBeforeEngStart = !!(engDates?.start && dateStr < engDates.start);
                  const isAfterEngEnd = !!(engDates?.end && dateStr > engDates.end);
                  const isOutOfEngagementRange = isBeforeEngStart || isAfterEngEnd;
                  const isRecordedOnlyEmptyCell = recordedOnlyIds.has(row.engagementId) && !row.entryIds[dateStr];
                  const isDisabled =
                    isRowLocked || isDayLockedByHire || isDayLockedByTermination || isHolidayBlocked || isAdmMissing || isOutOfEngagementRange || !row.engagementId || (!row.activityId && !isActivityNotRequired) || isActivityInvalidForEngagement || isRecordedOnlyEmptyCell;

                  // Fase 6: advisory no bloqueante (bugs/scheduler/fase_6). INVARIANTE: nunca
                  // entra en isDisabled ni en ningún guard de guardado. Se excluyen las ramas
                  // con tooltip propio (fuera de rango de engagement, hire/termination): son
                  // estados mutuamente excluyentes -> sin conflicto de precedencia en cn(), sin
                  // doble tooltip. NO se excluye isRowLocked/isRowApproved/isHolidayBlocked: la
                  // marca debe seguir visible en semanas submitted/approved/locked (§6 del issue,
                  // "No depender solamente de color"; el objetivo exige el advisory en modo
                  // bloqueado).
                  const isStaffUnauthorized =
                    !!assignmentWindows &&
                    !!row.engagementId &&
                    !isOutOfEngagementRange &&
                    !isDayLockedByHire &&
                    !isDayLockedByTermination &&
                    (row.hours[dateStr] ?? 0) > 0 &&
                    !isDateInAnyWindow(assignmentWindows.get(row.engagementId), dateStr);

                  return (
                    <td key={dateStr} className={cn("p-2 relative text-center border-r border-border", isDayLockedByHire && "bg-muted/40", isOutOfEngagementRange && "bg-muted/40", isHolidayBlocked && "bg-warning/5", isStaffUnauthorized && "bg-warning/5")}>
                      {isOutOfEngagementRange ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <div className="relative">
                              <NumericInput
                                decimals={1}
                                locale="en"
                                min={0}
                                max={24}
                                value={row.hours[dateStr] || ""}
                                onChange={(val) =>
                                  handleHoursChange(row.uid, date, String(val))
                                }
                                disabled={true}
                                className={cn(
                                  "w-16 text-center mx-auto border-0 bg-transparent focus:bg-background focus:border font-mono opacity-50"
                                )}
                              />
                            </div>
                          </TooltipTrigger>
                          <TooltipContent>
                            <p>{t("timesheet.cellOutsideEngagementDates")}</p>
                          </TooltipContent>
                        </Tooltip>
                      ) : (isDayLockedByHire || isDayLockedByTermination) ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <div className="relative">
                              <NumericInput
                                decimals={1}
                                locale="en"
                                min={0}
                                max={24}
                                value={row.hours[dateStr] || ""}
                                onChange={(val) =>
                                  handleHoursChange(row.uid, date, String(val))
                                }
                                disabled={true}
                                className="w-16 text-center mx-auto border-0 bg-transparent font-mono opacity-50"
                              />
                            </div>
                          </TooltipTrigger>
                          <TooltipContent>
                            <p>{t("timesheet.dayNotEnabledForEntry")}</p>
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                      <div className="relative">
                        <NumericInput
                          decimals={1}
                          locale="en"
                          min={0}
                          max={24}
                          value={row.hours[dateStr] || ""}
                          onChange={(val) =>
                            handleHoursChange(row.uid, date, String(val))
                          }
                          // Al salir de la celda se guarda ya, sin esperar el autoguardado diferido.
                          onBlur={() => flushCell(cellKey)}
                          disabled={isDisabled}
                          aria-invalid={cellError || undefined}
                          className={cn(
                            "w-16 text-center mx-auto border-0 bg-transparent focus:bg-background focus:border font-mono",
                            isDisabled && "opacity-50",
                            cellError && "border border-destructive text-destructive"
                          )}
                        />
                        {isSaving && (
                          <Loader2 className="absolute right-0 top-1/2 -translate-y-1/2 h-3 w-3 animate-spin text-muted-foreground" />
                        )}
                        {isSaved && (
                          <Check className="absolute right-0 top-1/2 -translate-y-1/2 h-3 w-3 text-success" />
                        )}
                        {cellError && !isSaving && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                aria-label={t("timesheet.retrySave")}
                                onClick={() => retryCell(row.uid, dateStr)}
                                className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex items-center justify-center rounded-sm p-0.5 text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <RotateCcw aria-hidden="true" className="h-3 w-3" />
                              </button>
                            </TooltipTrigger>
                            <TooltipContent><p>{t("timesheet.retrySaveTooltip")}</p></TooltipContent>
                          </Tooltip>
                        )}
                        {isStaffUnauthorized && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                aria-label={t("timesheet.assignmentAdvisory.cellAriaLabel")}
                                className="absolute right-0 top-0 inline-flex items-center justify-center rounded-sm p-1 text-warning focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                              </button>
                            </TooltipTrigger>
                            <TooltipContent><p>{t("timesheet.assignmentAdvisory.cellTooltip")}</p></TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                      )}
                    </td>
                  );
                })}
                <td className="p-2 text-right font-semibold bg-muted/50 font-mono border-r border-border">
                  <div className="flex items-center justify-end gap-1.5">
                    {(() => {
                      // Estado de guardado de la fila: sin guardar / guardando / guardado / error.
                      const state = rowSaveState(row.uid);
                      if (!state) return null;
                      const config = {
                        pending: { Icon: CircleDot, className: "text-warning", label: t("timesheet.rowStatus.pending") },
                        saving: { Icon: Loader2, className: "text-muted-foreground animate-spin", label: t("timesheet.rowStatus.saving") },
                        saved: { Icon: Check, className: "text-success", label: t("timesheet.rowStatus.saved") },
                        error: { Icon: AlertTriangle, className: "text-destructive", label: t("timesheet.rowStatus.error") },
                      }[state];
                      return (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span role="status" aria-label={config.label} data-row-save-state={state} className="inline-flex">
                              <config.Icon aria-hidden="true" className={cn("h-3.5 w-3.5", config.className)} />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent><p>{config.label}</p></TooltipContent>
                        </Tooltip>
                      );
                    })()}
                    <span>{calculateRowTotal(row)}h</span>
                  </div>
                </td>
                <td className="p-2 text-center">
                  {isRowApproved ? (
                    renderApprovedRowAction(row.engagementId, row.activityId)
                  ) : !isLocked ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      onClick={() => removeRow(row.id)}
                      disabled={deleteRowEntries.isPending}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  ) : null}
                </td>
              </tr>
              );
            })}
            {/* Approved empty state */}
            {rows.length === 0 && isFullyApproved && (
              <tr>
                <td colSpan={weekDates.length + 4} className="p-8 text-center text-muted-foreground">
                  <Lock className="h-5 w-5 mx-auto mb-2 opacity-50" />
                  <p>{t("timesheet.approvedNoEntries")}</p>
                </td>
              </tr>
            )}
            {/* Add Row Button */}
            {!isLocked && (
              <tr className="border-b border-border">
                <td colSpan={weekDates.length + 4} className="p-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={addNewRow}
                    // No se agrega otra fila mientras haya una sin encargo o sin actividad: evita filas sueltas y
                    // que el usuario pase a la siguiente antes de completar la anterior.
                    disabled={hasIncompleteRow}
                    title={hasIncompleteRow ? t("timesheet.completeRowBeforeAdding") : undefined}
                    className="w-full text-muted-foreground hover:text-foreground"
                  >
                    <Plus className="h-4 w-4 mr-2" />
                    {t("timesheet.addRow")}
                  </Button>
                  {hasIncompleteRow && (
                    <p className="mt-1 text-center text-xs text-muted-foreground">
                      {t("timesheet.completeRowBeforeAdding")}
                    </p>
                  )}
                </td>
              </tr>
            )}
            {/* Totals Row */}
            <tr className="bg-primary/5 font-semibold">
              <td colSpan={2} className="p-4 text-foreground">
                {t("timesheet.dailyTotals")}
              </td>
              {weekDates.map((date) => {
                const total = calculateColumnTotal(date);
                const hasHours = total > 0;
                const atTarget = hasHours && isWithinLimits(total, dailyMin, dailyMax);
                return (
                  <td
                    key={toISODateString(date)}
                    className={cn(
                      "p-4 text-center font-mono",
                      hasHours && atTarget && "text-foreground bg-success/15",
                      hasHours && !atTarget && "text-destructive bg-destructive/10"
                    )}
                  >
                    <div className="flex items-center justify-center gap-1">
                      {hasHours && !atTarget && <AlertTriangle className="h-3 w-3" />}
                      {total}h
                    </div>
                  </td>
                );
              })}
              <td className={cn(
                "p-4 text-center font-mono",
                calculateGrandTotal() > 0 && isWeeklyAtTarget() && "text-foreground bg-success/15",
                calculateGrandTotal() > 0 && !isWeeklyAtTarget() && "text-destructive bg-destructive/10"
              )}>
                <div className="flex items-center justify-center gap-1">
                  {calculateGrandTotal() > 0 && !isWeeklyAtTarget() && <AlertTriangle className="h-3 w-3" />}
                  {calculateGrandTotal()}h
                </div>
              </td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>

      <AlertDialog
        open={!!deleteRowId}
        onOpenChange={(open) => { if (!open) setDeleteRowId(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("timesheet.deleteRowTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("timesheet.deleteRowDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteRowEntries.isPending}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteRow}
              disabled={deleteRowEntries.isPending}
              className="bg-destructive/70 text-destructive-foreground hover:bg-destructive"
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
