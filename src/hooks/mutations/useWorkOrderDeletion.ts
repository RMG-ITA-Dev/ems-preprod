import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { rpcUntyped } from "@/lib/rpcUntyped";
import { createMutationErrorHandler } from "@/lib/error-handler";
import { workOrderDeletionCode } from "@/lib/workOrderDeletion";
import {
  SCHEDULER_GAPS_KEY,
  SCHEDULER_L1_KEY,
  SCHEDULER_STAFF_LOAD_KEY,
  SCHEDULER_STAFF_TIMELINE_KEY,
} from "@/hooks/scheduler/keys";
import i18n from "@/i18n";

export interface DeleteWorkOrderInput {
  woId: string;
  /** Motivo escrito por quien elimina (1 a 500 caracteres; el servidor lo recorta y lo vuelve a validar). */
  reason: string;
  /** Huella de la vista previa que el usuario tiene a la vista. Si la OT cambió, WO_DELETION_CHANGED. */
  expectedRevision: string;
}

// Eliminar OT (docs/plan-eliminar-ot-consolidado.md §5.1). Va en su propio módulo (no en useWorkOrderMutations) para
// que los tests de la ficha que mockean "@/hooks/mutations" no tengan que declararlo.
// Sin reintento: una segunda llamada respondería WO_NOT_FOUND aunque la primera haya borrado.
export function useDeleteWorkOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ woId, reason, expectedRevision }: DeleteWorkOrderInput) => {
      const { data, error } = await rpcUntyped<string>("delete_work_order", {
        p_wo_id: woId,
        p_reason: reason,
        p_expected_revision: expectedRevision,
      });
      if (error) throw error;
      if (data !== woId) throw new Error("WO_DELETE_UNCONFIRMED: la eliminación no se confirmó");
      return data;
    },
    retry: false,
    onSuccess: (woId) => {
      // OT y su vista previa: se marcan viejas sin volver a pedirlas, porque la ficha todavía está montada hasta que
      // navega y la OT ya no existe.
      queryClient.invalidateQueries({ queryKey: ["work_order", woId], refetchType: "none" });
      queryClient.invalidateQueries({ queryKey: ["work_order_deletion_preview", woId], refetchType: "none" });
      queryClient.invalidateQueries({ queryKey: ["work_orders"] });
      // Matrices: quedan sin enlace y listas para crear la OT de nuevo, también la que esté en caché.
      queryClient.invalidateQueries({ queryKey: ["worksheets"] });
      queryClient.invalidateQueries({ queryKey: ["worksheet"] });
      queryClient.invalidateQueries({ queryKey: ["worksheet-by-engagement"] });
      queryClient.invalidateQueries({ queryKey: ["engagements-without-worksheet"] });
      // El estado del encargo se deriva de la OT; la cartera y el panel leen OT.
      queryClient.invalidateQueries({ queryKey: ["engagements"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["risk_work_orders"] });
      queryClient.invalidateQueries({ queryKey: ["risk_work_order", woId] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      // Staffing de la OT y vistas del Scheduler que lo leen.
      queryClient.invalidateQueries({ queryKey: ["workOrderStaffingRequirements"] });
      queryClient.invalidateQueries({ queryKey: ["engagementAggregatedReqs"] });
      queryClient.invalidateQueries({ queryKey: [SCHEDULER_L1_KEY] });
      queryClient.invalidateQueries({ queryKey: [SCHEDULER_STAFF_LOAD_KEY] });
      queryClient.invalidateQueries({ queryKey: [SCHEDULER_STAFF_TIMELINE_KEY] });
      queryClient.invalidateQueries({ queryKey: [SCHEDULER_GAPS_KEY] });
      toast.success(i18n.t("workOrders.delete.success"));
    },
    onError: (error: Error) => {
      // Los rechazos conocidos los muestra la confirmación, que sigue abierta.
      if (workOrderDeletionCode(error?.message)) return;
      createMutationErrorHandler("deleting work order")(error);
    },
  });
}
