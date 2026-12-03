import { useTranslation } from "react-i18next";
import { CheckCircle2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useAuthorization } from "@/hooks/useAuthorization";
import { useSetClientActive } from "@/hooks/mutations";

interface ClientActivationButtonProps {
  clientId: string;
  isActive: boolean;
  /** `compact`: botón chico para la fila de la lista (solo activa). */
  variant?: "full" | "compact";
  /** La ficha está eliminando el cliente: no se activa ni desactiva a la vez. */
  disabled?: boolean;
}

// 1028-211: activar o desactivar un cliente, con confirmación. Activar: client.activate (Cobranzas,
// Gerente de Contabilidad y admin). Desactivar: solo admin. La RPC set_client_active lo vuelve a exigir. No depende de
// client.update: quien activa no necesariamente puede editar la ficha.
export function ClientActivationButton({ clientId, isActive, variant = "full", disabled = false }: ClientActivationButtonProps) {
  const { t } = useTranslation();
  const { can, roleKey } = useAuthorization();
  const setActive = useSetClientActive();

  if (!can("client.activate")) return null;
  // En la fila de la lista solo se ofrece activar: desactivar es una decisión que se toma en la ficha.
  if (variant === "compact" && isActive) return null;
  // Desactivar es solo de admin (2026-11-06); Cobranzas y Contabilidad solo activan. El backend lo exige igual.
  if (isActive && roleKey !== "admin") return null;

  const next = !isActive;
  const label = next
    ? variant === "compact" ? t("client.activateShort") : t("client.activate")
    : t("client.deactivate");

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          // Activar es la acción principal (morado). Desactivar es secundaria y va en outline (1116-237, feedback
          // de UI: el gris relleno se leía apagado); en la ficha queda junto a Cancelar y Guardar.
          variant={next ? "default" : "outline"}
          // Outline en rojo: es una acción con consecuencias (bloquea encargos nuevos) y no debe confundirse con
          // Cancelar, que también es un botón con borde.
          className={
            next
              ? undefined
              : "min-h-[44px] border-destructive/60 text-destructive hover:border-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-0"
          }
          disabled={setActive.isPending || disabled}
          // En la lista la fila entera navega a la ficha: el clic del botón no debe llegar a ella.
          onClick={(event) => event.stopPropagation()}
        >
          {next ? <CheckCircle2 className="h-4 w-4 mr-1" /> : <XCircle className="h-4 w-4 mr-1" />}
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent onClick={(event) => event.stopPropagation()}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {next ? t("client.activateConfirmTitle") : t("client.deactivateConfirmTitle")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {next ? t("client.activateConfirmDescription") : t("client.deactivateConfirmDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={() => setActive.mutate({ clientId, active: next })}>
            {next ? t("client.activate") : t("client.deactivate")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
