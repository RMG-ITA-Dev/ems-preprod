import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { notificationRefreshNonce } from "@/lib/notificationNavigation";

/**
 * O6 (notif): clave de remontaje para la pantalla actual.
 *
 * Cuando `location.state` trae un nonce de refresco NUEVO (un clic de aviso hacia la pantalla en
 * la que ya se esta), invalida toda la cache de consultas y sube la clave. `RootLayout` la usa
 * como `key` del `<Outlet>`: el remontaje descarta lo editado y vuelve a ejecutar los
 * inicializadores de la pantalla (filtro de Riesgos, pestana de Fondos...).
 *
 * El nonce que ya venia en la entrada de historial al montar (p. ej. tras recargar con F5, que
 * conserva `history.state`) no cuenta: solo reaccionan los nonces nuevos.
 */
export function useNotificationRefreshKey(): number {
  const location = useLocation();
  const queryClient = useQueryClient();
  const nonce = notificationRefreshNonce(location.state);
  const lastNonce = useRef<string | null>(nonce);
  const [key, setKey] = useState(0);

  useEffect(() => {
    if (!nonce || nonce === lastNonce.current) return;
    lastNonce.current = nonce;
    void queryClient.invalidateQueries();
    setKey((k) => k + 1);
  }, [nonce, queryClient]);

  return key;
}
