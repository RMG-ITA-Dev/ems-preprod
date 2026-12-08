import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { notificationRefreshNonce } from "@/lib/notificationNavigation";

/**
 * O6 (notif): clave de remontaje para la pantalla actual.
 *
 * Cuando `location.state` trae un nonce de refresco NUEVO (un clic de aviso hacia la pantalla en
 * la que ya se esta), invalida toda la cache de consultas y, AL TERMINAR el refetch, sube la clave.
 * Solo el refresco mas reciente remonta. `RootLayout` la usa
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
  // Refresco vigente (el ultimo clic) y pantalla montada: un refresco obsoleto o tardio no remonta.
  const latest = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!nonce || nonce === lastNonce.current) return;
    lastNonce.current = nonce;
    const mine = ++latest.current;
    // El remontaje espera a que termine el refetch: si arrancara con la cache vieja, los inicializadores de
    // una sola vez (filtro de Riesgos) fijarian su valor con datos anteriores al aviso. Si el refetch falla,
    // igual se remonta (la pantalla muestra su propio estado de error).
    void queryClient
      .invalidateQueries()
      .catch(() => undefined)
      .finally(() => {
        if (!mounted.current || latest.current !== mine) return;
        setKey((k) => k + 1);
      });
  }, [nonce, queryClient]);

  return key;
}
