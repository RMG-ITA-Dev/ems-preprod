import { useCallback } from "react";
import type { MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isSameScreen, notificationRefreshState } from "@/lib/notificationNavigation";

/**
 * O6 (notif): manejador de clic para las filas de la campana.
 *
 * `onNavigate` (cerrar el popover) corre siempre. Si el destino es OTRA pantalla, o el clic es
 * "abrir aparte" (boton medio, ctrl/meta/shift/alt), se deja que el `<Link>` navegue como hoy.
 * Si es la pantalla actual se cancela la navegacion del `<Link>` y se navega a la misma ruta con
 * un nonce en `state`: la pantalla se actualiza y, si tiene datos sin guardar, `usePageLeaveLock`
 * pide confirmacion.
 */
export function useNotificationLinkClick(onNavigate: () => void) {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return useCallback(
    (route: string) => (e: MouseEvent) => {
      onNavigate();
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!isSameScreen(pathname, route)) return;
      e.preventDefault();
      navigate(route, { state: notificationRefreshState(), replace: true });
    },
    [navigate, onNavigate, pathname],
  );
}
