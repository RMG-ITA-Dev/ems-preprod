import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useDashboard } from "@/contexts/DashboardContext";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import {
  emptyHoursTrackingPayload,
  type HoursTrackingPayload,
} from "@/components/dashboard/tabs/hoursTrackingOverviewTypes";

// 1125-242 (bugs/1125-242/plan_v2.md): un solo RPC `hours_tracking_overview` (SECURITY DEFINER)
// alimenta la pestaña Seguimiento de horas. Aún no está en src/integrations/supabase/types.ts
// (no se regenera aquí) -- mismo escape `as never` que usePersonalOverview.ts.
//
// `societyId`: undefined = todavía sin resolver (la consulta queda deshabilitada); null = "Toda la
// firma" (se envía p_society_id = null); string = esa sociedad. La key lleva la sociedad y NO se usa
// keepPreviousData: al cambiar de sociedad nunca se muestran cifras de la anterior.

export function useHoursTrackingOverview(
  startDateStr: string,
  endDateStr: string,
  societyId: string | null | undefined,
) {
  return useQuery({
    queryKey: ["dashboard", "seguimiento", "overview", startDateStr, endDateStr, societyId],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase
        .rpc(
          "hours_tracking_overview" as never,
          {
            p_start: startDateStr,
            p_end: endDateStr,
            p_society_id: societyId ?? null,
          } as never,
        )
        .abortSignal(signal);
      if (error) throw error;
      if (!data) return emptyHoursTrackingPayload();
      return data as unknown as HoursTrackingPayload;
    },
    staleTime: 60_000,
    enabled: !!startDateStr && !!endDateStr && societyId !== undefined,
  });
}

/**
 * Sociedad efectiva de la pestaña: la elegida en el filtro; mientras no se haya elegido, la del
 * usuario (staff.society_id). `undefined` mientras la ficha carga; `null` (firma) si la ficha ya
 * cargó y no tiene sociedad.
 */
export function useEffectiveTrackingSociety(): string | null | undefined {
  const { selectedTrackingSocietyId } = useDashboard();
  const { staffRecord, isLoading } = useCurrentStaff();
  if (selectedTrackingSocietyId !== undefined) return selectedTrackingSocietyId;
  if (isLoading) return undefined;
  return staffRecord?.society_id ?? null;
}
