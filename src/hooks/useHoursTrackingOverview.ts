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
//
// JSON.stringify (que usa React Query para el hash de la key) convierte un `undefined` dentro de un
// arreglo en `null`: sin distinguirlo, "sin resolver" y "Toda la firma" compartirían caché y un
// observer deshabilitado devolvería las cifras de la firma (review 1125-242 it.1, R4). Por eso lo
// sin resolver lleva su propio literal en la key.
const UNRESOLVED_KEY = "__unresolved__";

export function useHoursTrackingOverview(
  startDateStr: string,
  endDateStr: string,
  societyId: string | null | undefined,
) {
  return useQuery({
    queryKey: [
      "dashboard", "seguimiento", "overview", startDateStr, endDateStr,
      societyId === undefined ? UNRESOLVED_KEY : societyId,
    ],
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
 * usuario (staff.society_id).
 * - `undefined`: sin resolver (la ficha carga, o su consulta falló: en ese caso `staffError` es true
 *   y la pestaña ofrece reintentar en vez de caer a "Toda la firma").
 * - `null`: "Toda la firma", solo por selección explícita o porque la ficha ya cargó y no tiene sociedad.
 */
export function useTrackingSocietyResolution(): {
  societyId: string | null | undefined;
  staffError: boolean;
  retryStaff: () => void;
} {
  const { selectedTrackingSocietyId } = useDashboard();
  const { staffRecord, isLoading, isError, refetch } = useCurrentStaff();
  const retryStaff = () => {
    void refetch?.();
  };
  if (selectedTrackingSocietyId !== undefined) {
    return { societyId: selectedTrackingSocietyId, staffError: false, retryStaff };
  }
  if (isError && staffRecord === undefined) {
    return { societyId: undefined, staffError: true, retryStaff };
  }
  if (isLoading) return { societyId: undefined, staffError: false, retryStaff };
  return { societyId: staffRecord?.society_id ?? null, staffError: false, retryStaff };
}

export function useEffectiveTrackingSociety(): string | null | undefined {
  return useTrackingSocietyResolution().societyId;
}
