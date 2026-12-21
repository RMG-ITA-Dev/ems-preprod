import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { HoursDetailPayload } from "@/components/dashboard/tabs/encargoOverviewTypes";

// 261215-horas_usadas (plan_v2 §5, §7.3): el detalle de horas pasa de 2 consultas directas a
// tablas (time_entries + timesheet_line_approvals, con RLS) a UN solo RPC
// `engagement_hours_detail` (SECURITY DEFINER), que usa la misma vista de ejecución que el
// resumen -- así detalle y Excel concilian con la gráfica por construcción. Bajo demanda:
// `enabled: open`. `staleTime: 0`: cada apertura relee (las horas se aprueban en otra pantalla).
// El RPC aún no está en src/integrations/supabase/types.ts -- mismo escape `as never` que
// useEncargoOverview.ts. Un error se propaga (nunca se degrada a un detalle vacío).

export function useEngagementHoursDetail(
  engagementId: string | null,
  startDateStr: string | null,
  endDateStr: string | null,
  open: boolean,
) {
  return useQuery({
    queryKey: ["dashboard", "encargo", "hours-detail", engagementId ?? "none", startDateStr, endDateStr],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase
        .rpc(
          "engagement_hours_detail" as never,
          { p_engagement_id: engagementId, p_start: startDateStr, p_end: endDateStr } as never,
        )
        .abortSignal(signal);
      if (error) throw error;
      const payload = (data ?? null) as unknown as HoursDetailPayload | null;
      return {
        meta: payload?.meta ?? { selected_accessible: false },
        rows: payload?.rows ?? [],
        inconsistencies: payload?.inconsistencies ?? [],
      } satisfies HoursDetailPayload;
    },
    staleTime: 0,
    enabled: open && !!engagementId && !!startDateStr && !!endDateStr,
  });
}
