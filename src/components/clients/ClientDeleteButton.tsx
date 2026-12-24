import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Trash2 } from "lucide-react";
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
import { useClientDeletionPreview } from "@/hooks/useClientDeletionPreview";
import { useDeleteClient } from "@/hooks/mutations";
import { WORK_ORDER_DELETION_REASON_MAX, normalizeDeletionReason } from "@/lib/workOrderDeletion";
import { formatHours } from "@/lib/formatHours";
import {
  blockReasonKey,
  blockedEngagementsFromError,
  canOfferClientDeletion,
  clientDeletionCode,
  clientDeletionCodeKey,
  type BlockedEngagementRef,
  type ClientDeletionCode,
  type ClientDeletionFields,
} from "@/lib/clientDeletion";

interface ClientDeleteButtonProps {
  client: ClientDeletionFields & { client_id: string; client_legal_name: string };
  /** La ficha tiene cambios sin guardar: la confirmación avisa que se pierden. */
  isDirty?: boolean;
  /** La ficha se está guardando: no se puede eliminar a la vez. */
  disabled?: boolean;
  /** Avisa a la ficha que hay una eliminación en curso, para bloquear Guardar, Activar y Cancelar. */
  onDeletingChange?: (deleting: boolean) => void;
  /** Eliminación confirmada por el servidor. La ficha libera el bloqueo de salida y navega. */
  onDeleted: () => void;
}

// Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md §5.3). Se ofrece al admin y al creador de un cliente
// Inactivo; la vista previa (client_deletion_preview) dice si se puede y, al admin, qué encargos caen con el cliente.
// El servidor vuelve a validar todo al confirmar; si rechaza, el motivo queda dentro de la confirmación, que sigue
// abierta. Al abrir la confirmación la vista previa se vuelve a pedir, y Eliminar espera a que llegue: lo que se manda
// a delete_client es la lista de encargos que el usuario tiene a la vista. Si en el servidor ya no es esa
// (CLIENT_DELETION_CHANGED), no se borra nada, la lista se actualiza y el usuario confirma de nuevo.
export function ClientDeleteButton({ client, isDirty, disabled, onDeletingChange, onDeleted }: ClientDeleteButtonProps) {
  const { t, i18n } = useTranslation();
  const { roleKey } = useAuthorization();
  const { staffRecord, isLoading: staffLoading } = useCurrentStaff();
  const offer = canOfferClientDeletion(client, roleKey, staffRecord?.staff_id);
  const preview = useClientDeletionPreview(client.client_id, offer);
  const deleteClient = useDeleteClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Motivo de la eliminación de los encargos en cascada: obligatorio si hay alguno.
  const [deletionReason, setDeletionReason] = useState("");
  // El rechazo fue CLIENT_DELETION_CHANGED: si la vista previa nueva bloquea, su motivo reemplaza al aviso.
  const [changed, setChanged] = useState(false);

  // Mientras se resuelve quién es el usuario no se muestra nada: el admin no depende del staff, el creador sí.
  if (roleKey !== "admin" && staffLoading) return null;
  if (!offer) return null;
  // El servidor dice que este usuario no puede (o el cliente no existe para él): no hay nada que ofrecer.
  const reason = preview.data?.reason ?? null;
  if (reason === "CLIENT_DELETE_FORBIDDEN" || reason === "CLIENT_NOT_FOUND") return null;

  const cascade = (preview.data?.engagements ?? []).filter((e) => e.class !== "blocked");
  const blocked: BlockedEngagementRef[] = (preview.data?.engagements ?? [])
    .filter((e) => e.class === "blocked")
    .map((e) => ({ code: e.engagement_code ?? e.engagement_name, reason: e.reason }));
  const pending = deleteClient.isPending;

  const formatBlocked = (list: BlockedEngagementRef[]) =>
    list.map((e) => `${e.code} (${t(blockReasonKey(e.reason))})`).join(", ");

  const codeMessage = (code: ClientDeletionCode, list: BlockedEngagementRef[]) =>
    t(clientDeletionCodeKey(code), { codes: formatBlocked(list) });

  // Por qué el botón está deshabilitado, o null si se puede usar.
  let blockedHint: string | null = null;
  if (preview.isError) blockedHint = t("client.delete.previewError");
  else if (preview.data && !preview.data.can_delete && reason) blockedHint = codeMessage(reason, blocked);
  const ready = preview.isSuccess && preview.data.can_delete;
  // Dentro de la confirmación: Eliminar solo con la vista previa recién pedida y todavía permitida.
  const refreshing = preview.isFetching;
  const needsReason = (preview.data?.engagements.length ?? 0) > 0;
  const normalizedReason = normalizeDeletionReason(deletionReason);
  const confirmable = ready && !refreshing && (!needsReason || !!normalizedReason);

  const refreshPreview = () => {
    void preview.refetch();
  };

  const handleConfirm = async () => {
    if (!confirmable) return;
    setError(null);
    setChanged(false);
    onDeletingChange?.(true);
    try {
      await deleteClient.mutateAsync({
        clientId: client.client_id,
        // Todos los encargos de la vista previa a la vista: los que caen en cascada (y, si los hubiera, los que bloquean).
        expectedEngagementIds: (preview.data?.engagements ?? []).map((e) => e.engagement_id),
        reason: needsReason ? normalizedReason : null,
      });
      onDeletingChange?.(false);
      setOpen(false);
      onDeleted();
    } catch (err) {
      onDeletingChange?.(false);
      const e = err as { message?: string; details?: string | null };
      const code = clientDeletionCode(e?.message);
      if (code === "CLIENT_DELETION_CHANGED") {
        setChanged(true);
        refreshPreview();
      }
      setError(code ? codeMessage(code, blockedEngagementsFromError(e)) : t("client.delete.errors.generic"));
    }
  };

  const trigger = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="min-h-[44px] border-destructive/60 text-destructive hover:border-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-0"
      disabled={!ready || disabled || pending}
      aria-describedby={blockedHint ? "client-delete-hint" : undefined}
      onClick={() => {
        setError(null);
        setChanged(false);
        setOpen(true);
        refreshPreview();
      }}
    >
      <Trash2 className="h-4 w-4 mr-1" />
      {t("client.delete.button")}
    </Button>
  );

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
          <span id="client-delete-hint" className="sr-only">
            {blockedHint}
          </span>
        </TooltipProvider>
      ) : (
        trigger
      )}

      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("client.delete.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("client.delete.confirmDescription", { name: client.client_legal_name })}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {cascade.length > 0 && (
            <div className="space-y-2 text-sm">
              <p>{t("client.delete.cascadeIntro", { count: cascade.length })}</p>
              <ul className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                {cascade.map((e) => (
                  <li key={e.engagement_id} className="flex flex-wrap gap-x-2">
                    <span className="font-medium">{e.engagement_code ?? "—"}</span>
                    <span className="text-muted-foreground">{e.engagement_name}</span>
                    <span className="text-muted-foreground">· {t(`client.delete.class.${e.class}`)}</span>
                    {(Number(e.hours) > 0 || Number(e.forecast_hours) > 0) && (
                      <span className="w-full text-xs text-muted-foreground">
                        {Number(e.hours) > 0 &&
                          t("client.delete.hoursLost", { hours: formatHours(e.hours, i18n.language), people: e.people })}
                        {Number(e.forecast_hours) > 0 &&
                          ` ${t("engagement.delete.forecasts", { hours: formatHours(e.forecast_hours, i18n.language) })}`}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {needsReason && (
            <div className="space-y-1">
              <Label htmlFor="client-delete-reason">{t("client.delete.reasonLabel")}</Label>
              <Textarea
                id="client-delete-reason"
                value={deletionReason}
                maxLength={WORK_ORDER_DELETION_REASON_MAX}
                placeholder={t("client.delete.reasonPlaceholder")}
                disabled={pending}
                onChange={(e) => setDeletionReason(e.target.value)}
                aria-describedby="client-delete-reason-counter"
              />
              <p id="client-delete-reason-counter" className="text-right text-xs text-muted-foreground">
                {t("client.delete.reasonCounter", { count: deletionReason.length, max: WORK_ORDER_DELETION_REASON_MAX })}
              </p>
            </div>
          )}

          {isDirty && (
            <p className="flex items-start gap-2 text-sm text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t("client.delete.unsavedChanges")}
            </p>
          )}

          {/* La vista previa recién pedida dice que ya no se puede: el motivo va dentro de la confirmación. */}
          {/* Tras CLIENT_DELETION_CHANGED, el motivo nuevo reemplaza al aviso "confirme de nuevo", que ya no se puede seguir. */}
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
              {t("client.delete.confirm")}
            </LoadingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
