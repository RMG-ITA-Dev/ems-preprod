import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingButton } from "@/components/ui/loading-button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { useRejectClient } from "@/hooks/mutations";
import { REJECTION_REASON_MAX, clientRejectionCode, clientRejectionErrorKey } from "@/lib/clientRejection";
import type { ClientStatus } from "@/lib/clientActivation";

interface ClientRejectionButtonProps {
  clientId: string;
  clientName: string;
  status: ClientStatus;
  /** La ficha tiene cambios sin guardar: rechazar no los guarda, así que se pide guardar o descartar antes. */
  isDirty?: boolean;
  /** La ficha está guardando o eliminando: no se rechaza a la vez. */
  disabled?: boolean;
}

// Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §9.3). Junto a Activar, para quien activa
// (client.activate) y solo con el cliente Pendiente. El motivo es obligatorio; el servidor vuelve a validar permiso,
// sociedad y estado. Si rechaza, el motivo escrito se conserva y el error queda dentro del diálogo. No navega.
export function ClientRejectionButton({ clientId, clientName, status, isDirty, disabled }: ClientRejectionButtonProps) {
  const { t } = useTranslation();
  const { can } = useAuthorization();
  const queryClient = useQueryClient();
  const reject = useRejectClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!can("client.activate") || status !== "pending") return null;

  const pending = reject.isPending;
  const trimmed = reason.trim();
  const tooLong = trimmed.length > REJECTION_REASON_MAX;
  const canConfirm = trimmed.length > 0 && !tooLong && !pending;

  const handleConfirm = async () => {
    if (!canConfirm) return;
    setError(null);
    try {
      await reject.mutateAsync({ clientId, reason: trimmed });
      setOpen(false);
      setReason("");
    } catch (err) {
      const message = (err as { message?: string })?.message;
      setError(t(clientRejectionErrorKey(message)));
      // Otro lo activó o lo rechazó antes: se refresca la ficha para que muestre el estado real.
      if (clientRejectionCode(message) === "CLIENT_NOT_PENDING") {
        queryClient.invalidateQueries({ queryKey: ["clients_full"] });
        queryClient.invalidateQueries({ queryKey: ["clients"] });
      }
    }
  };

  const trigger = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="min-h-[44px] border-destructive/60 text-destructive hover:border-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-0"
      disabled={disabled || pending || isDirty}
      aria-describedby={isDirty ? "client-reject-hint" : undefined}
      onClick={() => {
        setError(null);
        setOpen(true);
      }}
    >
      <Ban className="h-4 w-4 mr-1" />
      {t("client.reject.button")}
    </Button>
  );

  return (
    <>
      {isDirty ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              {/* El botón deshabilitado no recibe eventos: el span lleva el tooltip. */}
              <span tabIndex={0} className="inline-flex">
                {trigger}
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">
              <p>{t("client.reject.unsavedChanges")}</p>
            </TooltipContent>
          </Tooltip>
          <span id="client-reject-hint" className="sr-only">
            {t("client.reject.unsavedChanges")}
          </span>
        </TooltipProvider>
      ) : (
        trigger
      )}

      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("client.reject.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("client.reject.confirmDescription", { name: clientName })}</AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="client-reject-reason">{t("client.reject.reasonLabel")}</Label>
            <Textarea
              id="client-reject-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t("client.reject.reasonPlaceholder")}
              rows={4}
              disabled={pending}
              aria-invalid={tooLong || undefined}
              aria-describedby="client-reject-count"
            />
            <p
              id="client-reject-count"
              className={tooLong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
            >
              {t("client.reject.reasonCount", { count: trimmed.length, max: REJECTION_REASON_MAX })}
            </p>
          </div>

          {error && (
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
              disabled={!canConfirm}
              onClick={handleConfirm}
            >
              {t("client.reject.confirm")}
            </LoadingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
