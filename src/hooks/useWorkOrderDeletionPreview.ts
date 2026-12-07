import { useQuery } from "@tanstack/react-query";
import { rpcUntyped } from "@/lib/rpcUntyped";
import type { WorkOrderDeletionPreview } from "@/lib/workOrderDeletion";

// Eliminar OT (docs/plan-eliminar-ot-consolidado.md §4.4): si se puede eliminar, qué lo impide, qué se borra y la huella
// que delete_work_order exige. Es informativo: delete_work_order vuelve a validar todo con las filas bloqueadas.
// `enabled` lo decide quien llama (canOfferWorkOrderDeletion): sin permiso no se consulta.
export function useWorkOrderDeletionPreview(woId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["work_order_deletion_preview", woId],
    queryFn: async () => {
      const { data, error } = await rpcUntyped<WorkOrderDeletionPreview>("work_order_deletion_preview", {
        p_wo_id: woId,
      });
      if (error) throw error;
      if (!data || typeof data.can_delete !== "boolean") {
        throw new Error("WO_DELETION_PREVIEW_INVALID: respuesta inesperada");
      }
      return { ...data, summary: data.summary ?? null, revision: data.revision ?? null };
    },
    enabled: enabled && !!woId,
    retry: false,
  });
}
