import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { parseISO } from "date-fns";
import { useWeekStatuses } from "@/hooks/useWeekStatuses";
import {
  TIMESHEET_WEEK_PARAM,
  oldestPendingWeek,
  parseRequestedWeek,
  pendingSearchRange,
  splitPendingWeeks,
  type PendingSearchRange,
} from "@/lib/timesheetEntryWeek";

interface Params {
  staff: { staff_id: string; hire_date?: string | null; termination_date?: string | null } | null | undefined;
  /** Falta algún dato para decidir (personal, políticas, ajustes o permisos). */
  isLoading: boolean;
  retroDays: number;
  trackingStart: string | undefined;
  /** false para quien no envía horas propias: se queda en la semana actual. */
  searchPending: boolean;
  onResolve: (week: Date) => void;
  /** Cambio de semana pedido por un ?week que llega con la hoja ya abierta. */
  onRequest: (week: Date) => void;
}

/** Decide UNA vez, al entrar, qué semana abrir. Después solo atiende un ?week nuevo. */
export function useTimesheetEntryWeek(params: Params): {
  isResolved: boolean;
  /** Lunes de la pendiente que se abrió sola, o null. */
  autoOpenedWeek: string | null;
  /** Rango donde se buscan pendientes; null si no se buscan. */
  pendingRange: PendingSearchRange | null;
} {
  const { staff, isLoading, retroDays, trackingStart, searchPending, onResolve, onRequest } = params;
  const [searchParams, setSearchParams] = useSearchParams();
  const rawWeek = searchParams.get(TIMESHEET_WEEK_PARAM);
  // Ref para el caso sin salto: decidir no debe costar un render extra de toda la hoja.
  const decided = useRef(false);
  const [autoOpenedWeek, setAutoOpenedWeek] = useState<string | null>(null);
  const onRequestRef = useRef(onRequest);
  onRequestRef.current = onRequest;

  const requested = parseRequestedWeek(rawWeek, staff?.hire_date, staff?.termination_date);
  const pendingRange =
    !isLoading && searchPending && staff ? pendingSearchRange(new Date(), retroDays, trackingStart) : null;
  const range = !decided.current && !requested ? pendingRange : null;
  const statuses = useWeekStatuses(range ? staff?.staff_id : undefined, range?.start ?? "", range?.end ?? "", {
    alwaysRefetch: true,
  });
  // Con datos en caché se espera a la relectura: la semana pudo haberse enviado desde entonces.
  const waitingStatuses =
    !!range && !statuses.isError && (statuses.data === undefined || (!!statuses.isFetching && !statuses.isFetchedAfterMount));
  const pending =
    // Si la relectura falló, la caché puede traer una semana ya enviada: se abre la actual.
    range && !waitingStatuses && !statuses.isError
      ? oldestPendingWeek(splitPendingWeeks(statuses.data ?? [], range.editableStart).editable)
      : null;
  const target = requested ?? (pending ? parseISO(pending) : null);
  // Primitivos para que el efecto no se repita en cada render por un Date nuevo.
  const targetTime = target?.getTime() ?? null;
  const requestedTime = requested?.getTime() ?? null;

  useEffect(() => {
    if (!decided.current) {
      if (isLoading || waitingStatuses) return;
      decided.current = true;
      if (targetTime !== null) {
        onResolve(new Date(targetTime));
        if (requestedTime === null) setAutoOpenedWeek(pending);
      }
    } else if (requestedTime !== null) {
      onRequestRef.current(new Date(requestedTime));
    }
    if (rawWeek !== null) {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete(TIMESHEET_WEEK_PARAM);
          return next;
        },
        { replace: true },
      );
    }
  }, [isLoading, waitingStatuses, targetTime, requestedTime, pending, onResolve, rawWeek, setSearchParams]);

  return {
    isResolved: decided.current || (!isLoading && !waitingStatuses && !target),
    autoOpenedWeek,
    pendingRange,
  };
}
