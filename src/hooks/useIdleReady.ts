import { useEffect, useState } from "react";

/** Si el navegador nunca queda libre, se espera como máximo esto. */
const IDLE_TIMEOUT_MS = 1500;
/** Sin requestIdleCallback (Safari), espera fija. */
const FALLBACK_DELAY_MS = 800;

/**
 * Pasa a true cuando el navegador queda libre después de montar, mientras `enabled` sea true.
 * Sirve para diferir trabajo decorativo (p. ej. las partículas del login) y que no coincida con
 * trabajo pesado de la misma navegación, como el cierre de sesión.
 */
export function useIdleReady(enabled: boolean): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setReady(false);
      return;
    }
    const markReady = () => setReady(true);
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(markReady, { timeout: IDLE_TIMEOUT_MS });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(markReady, FALLBACK_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [enabled]);

  return enabled && ready;
}
