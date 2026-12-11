import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { notificationRefreshNonce } from "@/lib/notificationNavigation";
import { hasDirtyPageLock } from "@/hooks/usePageLeaveLock";

/**
 * O6 (notif): clave de remontaje para la pantalla actual.
 *
 * Cuando `location.state` trae un nonce de refresco NUEVO (un clic de aviso hacia la pantalla en
 * la que ya se esta), invalida toda la cache de consultas y, AL TERMINAR el refetch, sube la clave.
 * Solo el refresco mas reciente remonta. `RootLayout` la usa
 * como `key` del `<Outlet>`: el remontaje descarta lo editado y vuelve a ejecutar los
 * inicializadores de la pantalla (filtro de Riesgos, pestana de Fondos...).
 *
 * El remontaje final solo se aplica si sigue vigente al terminar el refetch: se omite si el usuario ya navego
 * a otra ubicacion, o si la pantalla tiene cambios sin guardar en ese momento (los datos ya se refrescaron
 * por la invalidacion; solo se evita reiniciar el estado local). Si la pantalla ya estaba sucia al iniciar,
 * el usuario confirmo descartar en el dialogo de salida: ese descarte se aplica AL CONFIRMAR (remontaje
 * inmediato) y no queda pendiente, porque autorizaba lo que habia entonces y no lo que se escriba durante
 * la espera. El remontaje posterior al refetch solo ocurre con la pantalla limpia.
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
  // Ubicacion actual (se actualiza en cada render) para detectar que el usuario se fue durante la espera.
  const currentLocationKey = useRef(location.key);
  currentLocationKey.current = location.key;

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
    const originKey = location.key;
    // Descarte confirmado en el dialogo de salida: se aplica ya, no al terminar el refetch (R11).
    if (hasDirtyPageLock()) setKey((k) => k + 1);
    // El remontaje espera a que termine el refetch: si arrancara con la cache vieja, los inicializadores de
    // una sola vez (filtro de Riesgos) fijarian su valor con datos anteriores al aviso. Si el refetch falla,
    // igual se remonta (la pantalla muestra su propio estado de error).
    void queryClient
      .invalidateQueries()
      .catch(() => undefined)
      .finally(() => {
        if (!mounted.current || latest.current !== mine) return;
        if (currentLocationKey.current !== originKey) return;
        if (hasDirtyPageLock()) return;
        setKey((k) => k + 1);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- location.key solo se lee al iniciar el refresco
  }, [nonce, queryClient]);

  return key;
}
