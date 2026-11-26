import { useQuery } from "@tanstack/react-query";
import { addDays } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { toISODateString } from "@/lib/timesheetUtils";
import { useCurrentStaff } from "./useCurrentStaff";

// BUG 1113-230: margen alrededor del rango mostrado para las sugerencias por asignación.
export const ASSIGNMENT_MARGIN_DAYS = 14;
// Prefijo de query key; useEngagementAssignmentMutations lo invalida al guardar asignaciones.
export const TIMESHEET_ASSIGNED_ENGAGEMENTS_KEY = "timesheet-assigned-engagements";

/**
 * BUG 1113-230: ids de los encargos donde la persona tiene una asignación que toca [from, to] con un margen de
 * ±2 semanas (cierres recientes y arranques próximos). Solo prioriza qué muestra el selector de encargos al
 * abrirse -- no autoriza nada: la elegibilidad sigue siendo list_loggable_engagements. Cuenta cualquier estado
 * salvo CANCELLED (las asignaciones nacen PROPOSED y casi nunca se confirman). `staff_id` explícito: el admin ve
 * todas las filas por ea_admin_manage.
 * Fail-open: mientras carga, si falla o sin staff devuelve undefined y el selector muestra la lista completa.
 * Lo usan la Hoja de Tiempo y el Cronómetro (barra, carga manual y edición de registros).
 */
export function useAssignedEngagementIds(
  staffId: string | null | undefined,
  from: Date | null | undefined,
  to: Date | null | undefined,
): Set<string> | undefined {
  const fromStr = from ? toISODateString(addDays(from, -ASSIGNMENT_MARGIN_DAYS)) : null;
  const toStr = to ? toISODateString(addDays(to, ASSIGNMENT_MARGIN_DAYS)) : null;
  const query = useQuery({
    queryKey: [TIMESHEET_ASSIGNED_ENGAGEMENTS_KEY, staffId, fromStr, toStr],
    enabled: !!staffId && !!fromStr && !!toStr,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase
        .from("engagement_assignments")
        .select("engagement_id")
        .eq("staff_id", staffId!)
        .is("deleted_at", null)
        .neq("status", "CANCELLED")
        .lte("start_date", toStr!)
        .gte("end_date", fromStr!)
        .abortSignal(signal);
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.engagement_id));
    },
  });
  return query.isSuccess ? query.data : undefined;
}

/** Variante del Cronómetro: la persona logueada, un solo día (yyyy-MM-dd) ±2 semanas. */
export function useMyAssignedEngagementIds(refDate: string | null | undefined): Set<string> | undefined {
  const { staffRecord } = useCurrentStaff();
  let day: Date | null = null;
  if (refDate) {
    const [y, m, d] = refDate.split("-").map(Number);
    day = new Date(y, m - 1, d);
  }
  return useAssignedEngagementIds(staffRecord?.staff_id, day, day);
}
