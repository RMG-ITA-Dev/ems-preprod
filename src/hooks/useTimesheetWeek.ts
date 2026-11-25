import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toISODateString, getWorkDays } from "@/lib/timesheetUtils";
import { getFiscalWeekNumber } from "@/lib/fiscalCalculations";
import { useCurrentStaff } from "./useCurrentStaff";
import { useLoggableEngagements, type LoggableEngagement } from "./useLoggableEngagements";
import { useEffect, useMemo } from "react";
import { addDays } from "date-fns";

// BUG 1113-230: margen alrededor de la semana mostrada para las sugerencias por asignación.
const ASSIGNMENT_MARGIN_DAYS = 14;
// Prefijo de query key; useEngagementAssignmentMutations lo invalida al guardar asignaciones.
export const TIMESHEET_ASSIGNED_ENGAGEMENTS_KEY = "timesheet-assigned-engagements";

// Types
export interface TimesheetPeriod {
  period_id: string;
  staff_id: string;
  week_start_date: string;
  week_number: number;
  year: number;
  total_hours: number;
  deadline: string | null;
  is_period_locked: boolean;
  submitted_at: string | null;
  // D41 (ETL): semana histórica importada ya aprobada; null/ausente en semanas creadas desde EMS.
  import_batch?: string | null;
  imported_at?: string | null;
}

export interface TimeEntry {
  time_id: string;
  staff_id: string;
  engagement_id: string;
  activity_id: string;
  date_worked: string;
  hours_logged: number;
  description: string | null;
  period_id: string | null;
  is_forecast: boolean;
}

// BUG 0828-186: tipo movido a useLoggableEngagements.ts (compartido con useApprovedEngagements
// y useManualEntryEngagements); se reexporta con este nombre porque varios módulos ya importan
// `ApprovedEngagement` desde este archivo. Incluye `funcion` (0827-184, ver ese campo en
// LoggableEngagement) para que TimesheetGrid/TimeSheet.tsx sigan funcionando tras el merge.
export type ApprovedEngagement = LoggableEngagement;

export interface ActivityCode {
  /** 1113-235: 'ita' | 'tax' | null (general). Ver isAuditActivityAllowedForRole. */
  specialty?: string | null;
  activity_id: string;
  activity_code: string;
  description: string;
  is_active: boolean;
  is_system: boolean;
  service?: { code: number } | null;
}

export interface TimesheetWeekData {
  period: TimesheetPeriod | null;
  entries: TimeEntry[];
  /** Las horas se están recargando (tras un autoguardado): «Enviar semana» espera a que lleguen. */
  isRefreshingEntries: boolean;
  engagements: ApprovedEngagement[];
  activities: ActivityCode[];
  /**
   * BUG 1113-230: ids de encargos con asignación propia (±2 semanas de la semana mostrada).
   * undefined = sin datos (cargando, error o sin staff) -> el selector no filtra.
   */
  assignedEngagementIds?: Set<string>;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => void;
}

export function useTimesheetWeek(weekStartDate: Date, workDays: number = 5): TimesheetWeekData {
  const { staffRecord, isLoading: staffLoading } = useCurrentStaff();
  const queryClient = useQueryClient();
  const staffId = staffRecord?.staff_id;
  const weekStartStr = toISODateString(weekStartDate);

  // Calculate week end for date range queries
  const weekDates = getWorkDays(weekStartDate, workDays);
  const weekEndStr = toISODateString(weekDates[weekDates.length - 1]);

  // Fetch or create timesheet period
  const periodQuery = useQuery({
    queryKey: ["timesheet-period", staffId, weekStartStr],
    queryFn: async () => {
      if (!staffId) return null;

      // First try to find existing period
      const { data: existing, error: fetchError } = await supabase
        .from("timesheet_periods")
        .select("*")
        .eq("staff_id", staffId)
        .eq("week_start_date", weekStartStr)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (existing) return existing as TimesheetPeriod;

      // Create new period if doesn't exist
      const weekNumber = getFiscalWeekNumber(weekStartDate);

      const { data: newPeriod, error: createError } = await supabase
        .from("timesheet_periods")
        .insert({
          staff_id: staffId,
          week_start_date: weekStartStr,
          week_number: weekNumber,
          year: weekStartDate.getFullYear(),
          total_hours: 0,
        })
        .select()
        .single();

      if (createError) throw createError;
      return newPeriod as TimesheetPeriod;
    },
    enabled: !!staffId && !staffLoading,
  });

  // Fetch time entries for the week
  const entriesQuery = useQuery({
    queryKey: ["time-entries", staffId, weekStartStr, weekEndStr],
    queryFn: async () => {
      if (!staffId) return [];

      const { data, error } = await supabase
        .from("time_entries")
        .select("*")
        .eq("staff_id", staffId)
        .gte("date_worked", weekStartStr)
        .lte("date_worked", weekEndStr)
        .eq("is_forecast", false);

      if (error) throw error;
      return (data || []) as TimeEntry[];
    },
    enabled: !!staffId && !staffLoading,
  });

  // BUG 0828-186: encargos elegibles para cargar horas, vía el RPC list_loggable_engagements
  // (SECURITY DEFINER, gateado por time_entry.create) -- sin filtro de asignación por diseño.
  // BUG 1028-217: refDate = inicio de semana -- también vuelven los Finalizados que terminaron
  // en esta semana o después; TimesheetGrid recorta por solapamiento y bloquea por celda.
  const engagementsQuery = useLoggableEngagements(["approved-engagements", staffId, weekStartStr], {
    refDate: weekStartStr,
    enabled: !!staffId,
    staleTime: 5 * 60 * 1000,
  });

  // BUG 1113-230: encargos donde la persona tiene una asignación que toca la semana mostrada
  // con un margen de ±2 semanas (cierres recientes y arranques próximos). Solo prioriza qué
  // muestra el selector al abrirse -- no autoriza nada: la elegibilidad sigue siendo
  // list_loggable_engagements. Cuenta cualquier estado salvo CANCELLED (las asignaciones
  // nacen PROPOSED y casi nunca se confirman). `staff_id` explícito: el admin ve todas las
  // filas por ea_admin_manage. Fail-open: si falla o aún no resolvió, devuelve undefined y el
  // selector muestra la lista completa de siempre; por eso no entra en isLoading/isError.
  const assignFromStr = toISODateString(addDays(weekStartDate, -ASSIGNMENT_MARGIN_DAYS));
  const assignToStr = toISODateString(addDays(weekDates[weekDates.length - 1], ASSIGNMENT_MARGIN_DAYS));
  const assignmentsQuery = useQuery({
    queryKey: [TIMESHEET_ASSIGNED_ENGAGEMENTS_KEY, staffId, assignFromStr, assignToStr],
    enabled: !!staffId,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase
        .from("engagement_assignments")
        .select("engagement_id")
        .eq("staff_id", staffId!)
        .is("deleted_at", null)
        .neq("status", "CANCELLED")
        .lte("start_date", assignToStr)
        .gte("end_date", assignFromStr)
        .abortSignal(signal);
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.engagement_id));
    },
  });

  // Administrativos por sociedad (2026-11-20): encargos con horas propias en la semana que la lista cargable ya no
  // trae (un administrativo de otra sociedad, o uno que dejó de ser cargable). Sin sus datos la fila perdía el nombre
  // y se validaba como de Cliente: invalidActivityRow bloqueaba el envío. list_own_engagement_labels() solo devuelve
  // encargos donde la persona ya tiene registros. Entra en isLoading/isError/refetch (review del PR): sin estos datos
  // la Hoja no puede validar esas filas, así que un fallo se muestra en vez de bloquear el envío en silencio.
  const missingEngagementIds = useMemo(() => {
    if (!engagementsQuery.isSuccess) return [];
    const loggable = new Set((engagementsQuery.data ?? []).map((e) => e.engagement_id));
    return [...new Set((entriesQuery.data ?? []).map((e) => e.engagement_id))]
      .filter((id) => !loggable.has(id))
      .sort();
  }, [engagementsQuery.isSuccess, engagementsQuery.data, entriesQuery.data]);

  const recordedEngagementsQuery = useQuery({
    queryKey: ["timesheet-recorded-engagements", staffId, missingEngagementIds],
    enabled: !!staffId && missingEngagementIds.length > 0,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<ApprovedEngagement[]> => {
      const { data, error } = await supabase.rpc("list_own_engagement_labels" as never, {
        p_engagement_ids: missingEngagementIds,
      } as never);
      if (error) throw error;
      return (((data ?? []) as unknown) as {
        engagement_id: string;
        engagement_code: string | null;
        engagement_name: string;
        start_date: string | null;
        end_date: string | null;
        funcion: number | null;
        practica: number | null;
      }[]).map((row) => ({
        engagement_id: row.engagement_id,
        engagement_code: row.engagement_code,
        engagement_name: row.engagement_name,
        activity_required: row.funcion == null || row.funcion === 1,
        work_order_required: row.funcion == null || row.funcion === 1,
        is_internal: row.funcion != null && row.funcion !== 1,
        practica: row.practica,
        funcion: row.funcion,
        start_date: row.start_date,
        end_date: row.end_date,
        client: null,
        recordedOnly: true,
      }));
    },
  });

  const engagements = useMemo(() => {
    const loggable = engagementsQuery.data || [];
    const recorded = missingEngagementIds.length > 0 ? recordedEngagementsQuery.data ?? [] : [];
    return recorded.length > 0 ? [...loggable, ...recorded] : loggable;
  }, [engagementsQuery.data, recordedEngagementsQuery.data, missingEngagementIds.length]);

  // Fetch active activity codes
  const activitiesQuery = useQuery({
    queryKey: ["activity-codes-active"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activity_codes")
        .select("*, service:practicas(code)")
        .eq("is_active", true);

      if (error) throw error;
      const suffix = (code: string) => parseInt(code.match(/(\d+)$/)?.[1] ?? '0', 10);
      const prefix = (code: string) => code.replace(/\d+$/, '');
      return [...(data || []) as ActivityCode[]].sort((a, b) => {
        const pa = prefix(a.activity_code), pb = prefix(b.activity_code);
        if (pa !== pb) return pa.localeCompare(pb);
        return suffix(a.activity_code) - suffix(b.activity_code);
      });
    },
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
  });

  const refetch = () => {
    periodQuery.refetch();
    entriesQuery.refetch();
    engagementsQuery.refetch();
    activitiesQuery.refetch();
    if (missingEngagementIds.length > 0) recordedEngagementsQuery.refetch();
  };

  return {
    period: periodQuery.data || null,
    entries: entriesQuery.data || [],
    // Las horas se están recargando (p. ej. tras un autoguardado): los pares que arma el envío salen de `entries`,
    // así que mientras tanto podrían faltar los recién guardados.
    isRefreshingEntries: entriesQuery.isFetching,
    engagements,
    activities: activitiesQuery.data || [],
    assignedEngagementIds: assignmentsQuery.isSuccess ? assignmentsQuery.data : undefined,
    isLoading:
      staffLoading ||
      periodQuery.isLoading ||
      entriesQuery.isLoading ||
      engagementsQuery.isLoading ||
      activitiesQuery.isLoading ||
      recordedEngagementsQuery.isLoading,
    isError:
      periodQuery.isError ||
      entriesQuery.isError ||
      engagementsQuery.isError ||
      activitiesQuery.isError ||
      recordedEngagementsQuery.isError,
    error:
      periodQuery.error ||
      entriesQuery.error ||
      engagementsQuery.error ||
      activitiesQuery.error ||
      recordedEngagementsQuery.error,
    refetch,
  };
}
