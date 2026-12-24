import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Trash2 } from "lucide-react";
import { toast } from "sonner";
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
import { useEngagementDeletionPreview } from "@/hooks/useEngagementDeletionPreview";
import { useDeleteEngagement } from "@/hooks/mutations/useEngagementDeletion";
import { engagementDeletionCode, engagementDeletionCodeKey } from "@/lib/engagementDeletion";
import { WORK_ORDER_DELETION_REASON_MAX, normalizeDeletionReason } from "@/lib/workOrderDeletion";
import { formatHours } from "@/lib/formatHours";

interface EngagementDeleteButtonProps {
  engagementId: string;
  /** La ficha tiene cambios sin guardar: la confirmación avisa que se pierden. */
  isDirty?: boolean;
  /** La ficha se está guardando: no se puede eliminar a la vez. */
  disabled?: boolean;
  /** El encargo ya no existe (lo eliminó esta confirmación u otra sesión): la ficha libera la salida y navega. */
  onDeleted: () => void;
}

// Eliminar encargo (plan_v2 §8). El botón solo aparece cuando la vista previa (engagement_deletion_preview) dice que se
// puede: creador o admin, encargo Pendiente o Rechazado y sin historial. Al abrir la confirmación la vista previa se
// vuelve a pedir y Eliminar espera a que llegue: lo que se manda es la huella de lo que el usuario tiene a la vista. Si
// el encargo cambió (ENG_DELETION_CHANGED), no se borra nada, el resumen se actualiza y el usuario confirma de nuevo.
// Todo rechazo por elegibilidad o permiso vuelve a pedir la vista previa: Eliminar no se ofrece con datos viejos.
export function EngagementDeleteButton({ engagementId, isDirty, disabled, onDeleted }: EngagementDeleteButtonProps) {
  const { t, i18n } = useTranslation();
  const preview = useEngagementDeletionPreview(engagementId);
  const deleteEngagement = useDeleteEngagement();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  // El rechazo fue ENG_DELETION_CHANGED: si la vista previa nueva bloquea, su motivo reemplaza al aviso.
  const [changed, setChanged] = useState(false);
  // Candado síncrono: isPending llega un render tarde y un doble clic alcanzaría a mandar dos llamadas.
  const inFlight = useRef(false);
  // onDeleted una sola vez, aunque la vista previa vuelva a decir que el encargo no existe.
  const gone = useRef(false);

  const serverReason = preview.data?.reason ?? null;

  // El encargo desapareció mientras la confirmación estaba abierta: no hay nada que confirmar.
  useEffect(() => {
    if (open && serverReason === "ENG_NOT_FOUND" && !gone.current) {
      gone.current = true;
      setOpen(false);
      toast.error(t("engagement.delete.errors.ENG_NOT_FOUND"));
      onDeleted();
    }
  }, [open, serverReason, onDeleted, t]);

  // Fuera de la confirmación abierta, el botón solo existe con permiso confirmado por la última consulta: si falla,
  // React Query conserva la respuesta anterior y esa ya no vale.
  if (!open && (preview.isError || !preview.data?.can_delete)) return null;

  const summary = preview.data?.summary ?? null;
  const pending = deleteEngagement.isPending;
  const normalizedReason = normalizeDeletionReason(reason);
  const ready = preview.isSuccess && preview.data.can_delete && !!preview.data.revision;
  const confirmable = ready && !preview.isFetching && !!normalizedReason && !pending;

  let blockedHint: string | null = null;
  if (preview.isError) blockedHint = t("engagement.delete.errors.generic");
  else if (preview.data && !preview.data.can_delete && serverReason) {
    blockedHint = t(engagementDeletionCodeKey(serverReason));
  }

  const handleConfirm = async () => {
    if (inFlight.current || !confirmable || !normalizedReason || !preview.data?.revision) return;
    inFlight.current = true;
    setError(null);
    setChanged(false);
    try {
      await deleteEngagement.mutateAsync({
        engagementId,
        reason: normalizedReason,
        expectedRevision: preview.data.revision,
      });
      gone.current = true;
      setOpen(false);
      onDeleted();
    } catch (err) {
      const code = engagementDeletionCode((err as { message?: string })?.message);
      if (code === "ENG_NOT_FOUND") {
        gone.current = true;
        setOpen(false);
        toast.error(t("engagement.delete.errors.ENG_NOT_FOUND"));
        onDeleted();
        return;
      }
      if (code === "ENG_DELETION_CHANGED") setChanged(true);
      // Los de motivo o payload no cambian la elegibilidad: se corrigen sin volver a consultar.
      if (code && code !== "ENG_REASON_INVALID" && code !== "ENG_PAYLOAD_INVALID") void preview.refetch();
      setError(code ? t(engagementDeletionCodeKey(code)) : t("engagement.delete.errors.generic"));
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="destructive"
        disabled={!ready || disabled || pending}
        onClick={() => {
          setError(null);
          setChanged(false);
          setOpen(true);
          void preview.refetch();
        }}
      >
        <Trash2 className="h-4 w-4 mr-2" />
        {t("engagement.delete.button")}
      </Button>

      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("engagement.delete.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("engagement.delete.confirmDescription", {
                count: summary?.people ?? 0,
                hours: formatHours(summary?.hours, i18n.language),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {summary && (
            <div className="space-y-1 text-sm">
              <p>
                <span className="font-medium">{summary.engagement_code ?? "—"}</span>{" "}
                <span className="text-muted-foreground">{summary.engagement_name}</span>
              </p>
              {Number(summary.forecast_hours) > 0 && (
                <p>{t("engagement.delete.forecasts", { hours: formatHours(summary.forecast_hours, i18n.language) })}</p>
              )}
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="engagement-delete-reason">{t("engagement.delete.reasonLabel")}</Label>
            <Textarea
              id="engagement-delete-reason"
              value={reason}
              maxLength={WORK_ORDER_DELETION_REASON_MAX}
              placeholder={t("engagement.delete.reasonPlaceholder")}
              disabled={pending}
              onChange={(e) => setReason(e.target.value)}
              aria-describedby="engagement-delete-reason-counter"
            />
            <p id="engagement-delete-reason-counter" className="text-right text-xs text-muted-foreground">
              {t("engagement.delete.reasonCounter", { count: reason.length, max: WORK_ORDER_DELETION_REASON_MAX })}
            </p>
          </div>

          {isDirty && (
            <p className="flex items-start gap-2 text-sm text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t("engagement.delete.unsavedChanges")}
            </p>
          )}

          {/* La vista previa recién pedida dice que ya no se puede: el motivo va dentro de la confirmación. */}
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
              {t("engagement.delete.confirm")}
            </LoadingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
