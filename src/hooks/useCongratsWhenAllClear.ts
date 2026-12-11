import { useCallback } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import i18n from "@/i18n";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { fetchMyNotifications } from "@/hooks/useNotifications";
import { isAllClear, type PendingReviewProfile } from "@/lib/pendingReviews";

/**
 * Felicitación "¡Sin pendientes!" (D-51, D-66, CA-42). Solo en el sistema: aviso emergente, sin
 * campana ni correo.
 *
 * Se llama DESPUÉS de que la acción terminó bien (aprobar o rechazar una boleta completa o los
 * gastos de una solicitud; terminar de resolver una OT de Riesgos; revisar un gasto en
 * Contabilidad). Vuelve a pedir la bandeja al servidor —`staleTime: 0`, los contadores son
 * estado vivo y la acción acaba de cambiarlos— y felicita solo si ya no queda nada en el perfil.
 * Nunca se evalúa al abrir el panel.
 *
 * Una consulta fallida no felicita ni avisa de error: es un extra, no parte de la acción.
 */
export async function congratsWhenAllClear(
  queryClient: QueryClient,
  profile: PendingReviewProfile,
  staffId?: string | null,
): Promise<void> {
  // Los hooks de mutación no tienen acceso a la sesión: la bandeja montada por la campana ya
  // lleva el id propio en su clave (`["notifications", staffId]`), así que se toma de ahí.
  const id =
    staffId ??
    queryClient
      .getQueryCache()
      .findAll({ queryKey: ["notifications"] })
      .map((q) => q.queryKey[1])
      .find((k): k is string => typeof k === "string" && k.length > 0);
  if (!id) return;

  try {
    const payload = await queryClient.fetchQuery({
      queryKey: ["notifications", id],
      queryFn: fetchMyNotifications,
      staleTime: 0,
    });
    if (isAllClear(payload.aggregates, profile)) {
      toast.success(i18n.t("notifications.congrats.allClear"));
    }
  } catch {
    // Sin aviso: ver la nota de arriba.
  }
}

/** Para componentes: devuelve la función a llamar tras la acción exitosa. */
export function useCongratsWhenAllClear(): (profile: PendingReviewProfile) => Promise<void> {
  const queryClient = useQueryClient();
  const { staffRecord } = useCurrentStaff();
  const staffId = staffRecord?.staff_id;
  return useCallback(
    (profile) => congratsWhenAllClear(queryClient, profile, staffId),
    [queryClient, staffId],
  );
}
