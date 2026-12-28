import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { PersonalHistoryPayload } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §7): historial propio de horas y gastos. El RPC deriva la ficha de la
// sesión; aquí solo viaja el período global, que elige los encargos. `as never` hasta regenerar
// types.ts. Un error se relanza y lo muestra la propia tarjeta.
export function usePersonalHistory(startDateStr: string, endDateStr: string) {
  return useQuery({
    queryKey: ["dashboard", "personal", "history", startDateStr, endDateStr],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase
        .rpc("personal_history" as never, { p_start: startDateStr, p_end: endDateStr } as never)
        .abortSignal(signal);
      if (error) throw error;
      return data as unknown as PersonalHistoryPayload;
    },
    staleTime: 60_000,
    enabled: !!startDateStr && !!endDateStr,
  });
}
