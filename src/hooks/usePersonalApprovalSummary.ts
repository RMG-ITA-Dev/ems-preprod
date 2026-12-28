import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { PersonalApprovalSummary } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §7): contadores de lo que el usuario puede decidir. No depende del
// período. `as never` hasta regenerar types.ts.
export function usePersonalApprovalSummary() {
  return useQuery({
    queryKey: ["dashboard", "personal", "approvals"],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc("personal_approval_summary" as never).abortSignal(signal);
      if (error) throw error;
      return data as unknown as PersonalApprovalSummary;
    },
    staleTime: 60_000,
  });
}
