import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingButton } from "@/components/ui/loading-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useAuthorization } from "@/hooks/useAuthorization";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { useWorkOrderDeletionPreview } from "@/hooks/useWorkOrderDeletionPreview";
import { useDeleteWorkOrder } from "@/hooks/mutations/useWorkOrderDeletion";
import {
  WORK_ORDER_DELETION_REASON_MAX,
  canOfferWorkOrderDeletion,
  normalizeDeletionReason,
  workOrderDeletionCode,
  workOrderDeletionCodeKey,
  type WorkOrderDeletionFields,
  type WorkOrderDeletionSummary,
} from "@/lib/workOrderDeletion";

const STATUS_LABEL_KEYS: Record<string, string> = {
  Draft: "workOrders.status.draft",
  Pending_Approval: "workOrders.status.pending",
  Approved: "workOrders.status.approved",
  Rejected: "workOrders.status.rejected",
};

interface WorkOrderDeleteButtonProps {
  workOrder: WorkOrderDeletionFields & { wo_id: string };
  /** La ficha tiene cambios sin guardar: Eliminar queda deshabilitado hasta guardarlos o descartarlos. */
  isDirty?: boolean;
  /** La ficha está guardando, enviando, aprobando o resincronizando: no se puede eliminar a la vez. */
  disabled?: boolean;
  /** Avisa a la ficha que hay una eliminación en curso, para bloquear sus otras acciones. */
  onDeletingChange?: (deleting: boolean) => void;
  /** Eliminación confirmada por el servidor, con el resumen que vio el usuario (para elegir a dónde navegar). */
  onDeleted: (summary: WorkOrderDeletionSummary | null) => void;
}

// Eliminar OT (docs/plan-eliminar-ot-consolidado.md §5.2). Se ofrece con la OT en Draft o Rejected al admin y al
// gerente del encargo de Cliente; la vista previa (work_order_deletion_preview) dice si se puede (firmas, encargo,
// fondos, cobranza), qué se borra y la huella del contenido. Al abrir la confirmación la vista previa se vuelve a pedir
// y Eliminar espera a que llegue: lo que se manda es la huella de lo que el usuario tiene a la vista. Si la OT cambió
// (WO_DELETION_CHANGED), no se borra nada, el resumen se actualiza y el usuario confirma de nuevo. El motivo es
// obligatorio y queda en el registro.
export function WorkOrderDeleteButton({ workOrder, isDirty, disabled, onDeletingChange, onDeleted }: WorkOrderDeleteButtonProps) {
  const { t } = useTranslation();
  const { roleKey, can } = useAuthorization();
  const { staffRecord, isLoading: staffLoading } = useCurrentStaff();
  const offer = canOfferWorkOrderDeletion(workOrder, roleKey, can("work_order.update"), staffRecord?.staff_id);
  const preview = useWorkOrderDeletionPreview(workOrder.wo_id, offer);
  const deleteWorkOrder = useDeleteWorkOrder();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  // El rechazo fue WO_DELETION_CHANGED: si la vista previa nueva bloquea, su motivo reemplaza al aviso.
  const [changed, setChanged] = useState(false);
  // Candado síncrono: isPending llega un render tarde y un doble clic alcanzaría a mandar dos llamadas.
  const inFlight = useRef(false);

  // Mientras se resuelve quién es el usuario no se muestra nada: el admin no depende del staff, el gerente sí.
  if (roleKey !== "admin" && staffLoading) return null;
  if (!offer) return null;
  // El servidor dice que este usuario no puede (o la OT no existe para él): no hay nada que ofrecer.
  const serverReason = preview.data?.reason ?? null;
  if (serverReason === "WO_DELETE_FORBIDDEN" || serverReason === "WO_NOT_FOUND") return null;

  const summary = preview.data?.summary ?? null;
  const pending = deleteWorkOrder.isPending;
  const normalizedReason = normalizeDeletionReason(reason);

  // Por qué el botón está deshabilitado, o null si se puede usar.
  let blockedHint: string | null = null;
  if (preview.isError) blockedHint = t("workOrders.delete.previewError");
  else if (preview.data && !preview.data.can_delete && serverReason) blockedHint = t(workOrderDeletionCodeKey(serverReason));
  else if (isDirty) blockedHint = t("workOrders.delete.unsavedChanges");
  const ready = preview.isSuccess && preview.data.can_delete && !!preview.data.revision && !isDirty;
  // Dentro de la confirmación: Eliminar solo con la vista previa recién pedida, todavía permitida, y con motivo.
  const confirmable = ready && !preview.isFetching && !!normalizedReason && !pending;

  const refreshPreview = () => {
    void preview.refetch();
  };

  const handleConfirm = async () => {
    if (inFlight.current || !confirmable || !normalizedReason || !preview.data?.revision) return;
    inFlight.current = true;
    const seen = summary;
    setError(null);
    setChanged(false);
    onDeletingChange?.(true);
    try {
      await deleteWorkOrder.mutateAsync({
        woId: workOrder.wo_id,
        reason: normalizedReason,
        expectedRevision: preview.data.revision,
      });
      onDeletingChange?.(false);
      setOpen(false);
      onDeleted(seen);
    } catch (err) {
      onDeletingChange?.(false);
      const code = workOrderDeletionCode((err as { message?: string })?.message);
      if (code === "WO_DELETION_CHANGED") {
        setChanged(true);
        refreshPreview();
      }
      setError(code ? t(workOrderDeletionCodeKey(code)) : t("workOrders.delete.errors.generic"));
    } finally {
      inFlight.current = false;
    }
  };

  const trigger = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="min-h-[44px] border-destructive/60 text-destructive hover:border-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-0"
      disabled={!ready || disabled || pending}
      aria-describedby={blockedHint ? "work-order-delete-hint" : undefined}
      onClick={() => {
        setError(null);
        setChanged(false);
        setOpen(true);
        refreshPreview();
      }}
    >
      <Trash2 className="h-4 w-4 mr-1" />
      {t("workOrders.delete.button")}
    </Button>
  );

  const items: string[] = [];
  if (summary) {
    if (summary.budget_lines.count > 0) {
      items.push(t("workOrders.delete.budgetLines", {
        count: summary.budget_lines.count,
        hours: Number(summary.budget_lines.budgeted_hours).toLocaleString(undefined, { maximumFractionDigits: 2 }),
      }));
    }
    if (summary.expense_budget.count > 0) items.push(t("workOrders.delete.expenseBudget", { count: summary.expense_budget.count }));
    if (summary.staffing_requirements > 0) items.push(t("workOrders.delete.staffing", { count: summary.staffing_requirements }));
    if (summary.payment_plan.exists) items.push(t("workOrders.delete.paymentPlan", { count: summary.payment_plan.installments }));
    if (summary.installment_notes > 0) items.push(t("workOrders.delete.notes", { count: summary.installment_notes }));
  }

  return (
    <>
      {blockedHint ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              {/* El botón deshabilitado no recibe eventos: el span lleva el tooltip. */}
              <span tabIndex={0} className="inline-flex">
                {trigger}
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">
              <p>{blockedHint}</p>
            </TooltipContent>
          </Tooltip>
          <span id="work-order-delete-hint" className="sr-only">
            {blockedHint}
          </span>
        </TooltipProvider>
      ) : (
        trigger
      )}

      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("workOrders.delete.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("workOrders.delete.confirmDescription", {
                code: summary?.engagement_code ?? summary?.engagement_name ?? "—",
                currency: summary?.currency ?? "—",
                status: t(STATUS_LABEL_KEYS[summary?.approval_status ?? workOrder.approval_status ?? ""] ?? "workOrders.status.draft"),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {items.length > 0 && (
            <div className="space-y-2 text-sm">
              <p>{t("workOrders.delete.willDelete")}</p>
              <ul className="list-disc space-y-1 pl-5">
                {items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-sm text-muted-foreground">{t("workOrders.delete.keeps")}</p>

          <div className="space-y-1">
            <Label htmlFor="work-order-delete-reason">{t("workOrders.delete.reasonLabel")}</Label>
            <Textarea
              id="work-order-delete-reason"
              value={reason}
              maxLength={WORK_ORDER_DELETION_REASON_MAX}
              placeholder={t("workOrders.delete.reasonPlaceholder")}
              disabled={pending}
              onChange={(e) => setReason(e.target.value)}
              aria-describedby="work-order-delete-reason-counter"
            />
            <p id="work-order-delete-reason-counter" className="text-right text-xs text-muted-foreground">
              {t("workOrders.delete.reasonCounter", { count: reason.length, max: WORK_ORDER_DELETION_REASON_MAX })}
            </p>
          </div>

          {/* La vista previa recién pedida dice que ya no se puede: el motivo va dentro de la confirmación. */}
          {/* Tras WO_DELETION_CHANGED, el motivo nuevo reemplaza al aviso "confirme de nuevo", que ya no se puede seguir. */}
          {blockedHint && (!error || changed) && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{blockedHint}</AlertDescription>
            </Alert>
          )}

          {error && !(changed && blockedHint) && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
            <LoadingButton
              type="button"
              variant="destructive"
              loading={pending}
              disabled={!confirmable}
              onClick={handleConfirm}
            >
              {t("workOrders.delete.confirm")}
            </LoadingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
