import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { rpcUntyped } from "@/lib/rpcUntyped";
import { createMutationErrorHandler } from "@/lib/error-handler";
import { engagementDeletionCode } from "@/lib/engagementDeletion";
import {
  SCHEDULER_GAPS_KEY,
  SCHEDULER_L1_KEY,
  SCHEDULER_STAFF_LOAD_KEY,
  SCHEDULER_STAFF_TIMELINE_KEY,
} from "@/hooks/scheduler/keys";
import i18n from "@/i18n";

export interface DeleteEngagementInput {
  engagementId: string;
  /** Motivo escrito por quien elimina (1 a 500 caracteres; el servidor lo recorta y lo vuelve a validar). */
  reason: string;
  /** Huella de la vista previa que el usuario tiene a la vista. Si el encargo cambió, ENG_DELETION_CHANGED. */
  expectedRevision: string;
}

// Lo que borrar un encargo deja viejo: el encargo y su OT, matrices, asignaciones, horas, cronómetro, selectores y
// vistas del Scheduler. delete_client usa la misma lista para sus encargos en cascada.
export const ENGAGEMENT_DELETION_KEYS = [
  "engagements",
  "work_orders",
  "work_order",
  "worksheets",
  "worksheet",
  "worksheet-by-engagement",
  "engagements-without-worksheet",
  "engagementAssignments",
  "engagementAggregatedReqs",
  "workOrderStaffingRequirements",
  "risk_work_orders",
  "client_deletion_preview",
  "dashboard",
  "notifications",
  "time-entries",
  "time_entries",
  "all_time_entries",
  "timesheet-period",
  "timesheet-week",
  "period-line-approvals",
  "pending-approvals",
  "pending-approval-summaries",
  "staff-timesheet-for-approval",
  "timesheet-recorded-engagements",
  "timer_entries",
  "timer_entries_unimported",
  // El cronómetro en marcha tiene claves propias: "timer_entries" no las cubre.
  "running_timer",
  "timer_entries_running",
  "approved-engagements",
  "approved-engagements-for-tracker",
  "engagements-for-manual-entry",
  "encargo-engagements",
  SCHEDULER_L1_KEY,
  SCHEDULER_STAFF_LOAD_KEY,
  SCHEDULER_STAFF_TIMELINE_KEY,
  SCHEDULER_GAPS_KEY,
];

// Eliminar encargos (plan_v2 §5): por la RPC delete_engagement. Va en su propio módulo (no desde "@/hooks/mutations")
// para que los tests de la ficha que mockean el índice no tengan que declararlo.
// Sin reintento: una segunda llamada respondería ENG_NOT_FOUND aunque la primera haya borrado.
export function useDeleteEngagement() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ engagementId, reason, expectedRevision }: DeleteEngagementInput) => {
      const { data, error } = await rpcUntyped<string>("delete_engagement", {
        p_engagement_id: engagementId,
        p_reason: reason,
        p_expected_revision: expectedRevision,
      });
      if (error) throw error;
      if (data !== engagementId) throw new Error("ENG_DELETE_UNCONFIRMED: la eliminación no se confirmó");
      return data;
    },
    retry: false,
    onSuccess: (engagementId) => {
      // La vista previa se marca vieja sin volver a pedirla: la ficha sigue montada hasta que navega.
      queryClient.invalidateQueries({ queryKey: ["engagement_deletion_preview", engagementId], refetchType: "none" });
      for (const key of ENGAGEMENT_DELETION_KEYS) queryClient.invalidateQueries({ queryKey: [key] });
      toast.success(i18n.t("engagement.delete.success"));
    },
    onError: (error: Error) => {
      // Los rechazos conocidos los muestra la confirmación, que sigue abierta.
      if (engagementDeletionCode(error?.message)) return;
      createMutationErrorHandler("deleting engagement")(error);
    },
  });
}
