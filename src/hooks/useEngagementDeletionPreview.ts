import { useQuery } from "@tanstack/react-query";
import { rpcUntyped } from "@/lib/rpcUntyped";
import type { EngagementDeletionPreview } from "@/lib/engagementDeletion";

// Eliminar encargos (plan_v2 §7): si se puede eliminar, qué lo impide, qué se borra y la huella que delete_engagement
// exige. Es informativo: delete_engagement vuelve a validar todo con las filas bloqueadas.
export function useEngagementDeletionPreview(engagementId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ["engagement_deletion_preview", engagementId],
    queryFn: async () => {
      const { data, error } = await rpcUntyped<EngagementDeletionPreview>("engagement_deletion_preview", {
        p_engagement_id: engagementId,
      });
      if (error) throw error;
      if (!data || typeof data.can_delete !== "boolean") {
        throw new Error("ENG_DELETION_PREVIEW_INVALID: respuesta inesperada");
      }
      return { ...data, summary: data.summary ?? null, revision: data.revision ?? null };
    },
    enabled: enabled && !!engagementId,
    retry: false,
  });
}
