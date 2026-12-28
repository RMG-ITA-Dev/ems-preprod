import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { parseISO } from "date-fns";
import { useWeekStatuses } from "@/hooks/useWeekStatuses";
import {
  TIMESHEET_WEEK_PARAM,
  oldestPendingWeek,
  parseRequestedWeek,
  pendingSearchRange,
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
}

/** Decide UNA vez, al entrar, qué semana abrir. Después manda la navegación del usuario. */
export function useTimesheetEntryWeek(params: Params): { isResolved: boolean } {
  const { staff, isLoading, retroDays, trackingStart, searchPending, onResolve } = params;
  const [searchParams, setSearchParams] = useSearchParams();
  const [rawWeek] = useState(() => searchParams.get(TIMESHEET_WEEK_PARAM));
  // Ref para el caso sin salto: decidir no debe costar un render extra de toda la hoja.
  const decided = useRef(false);
  const [, setJumped] = useState(false);

  const requested = parseRequestedWeek(rawWeek, staff?.hire_date, staff?.termination_date);
  const range =
    !decided.current && !isLoading && !requested && searchPending && staff
      ? pendingSearchRange(new Date(), retroDays, trackingStart)
      : null;
  const statuses = useWeekStatuses(range ? staff?.staff_id : undefined, range?.start ?? "", range?.end ?? "", {
    alwaysRefetch: true,
  });
  // Con datos en caché se espera a la relectura: la semana pudo haberse enviado desde entonces.
  const waitingStatuses =
    !!range && !statuses.isError && (statuses.data === undefined || (!!statuses.isFetching && !statuses.isFetchedAfterMount));
  const pending = range && !waitingStatuses ? oldestPendingWeek(statuses.data ?? []) : null;
  const target = requested ?? (pending ? parseISO(pending) : null);

  useEffect(() => {
    if (decided.current || isLoading || waitingStatuses) return;
    decided.current = true;
    if (target) {
      onResolve(target);
      setJumped(true);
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
  }, [isLoading, waitingStatuses, target, onResolve, rawWeek, setSearchParams]);

  return { isResolved: decided.current || (!isLoading && !waitingStatuses && !target) };
}
