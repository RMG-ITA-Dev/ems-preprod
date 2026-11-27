import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

/**
 * Pantallas bajas (en la práctica, un teléfono en horizontal): ahí el header fijo más la barra
 * inferior se comerían ~30 % del alto, así que el header se esconde al bajar y vuelve al subir.
 * Ver docs/plan-boton-volver-arriba-consolidado.md §4.6.
 */
export const SHORT_VIEWPORT_QUERY = "(max-height: 500px)";

/** Movimientos menores a esto no cambian la dirección (evita parpadeo con el scroll inercial). */
export const DIRECTION_TOLERANCE_PX = 8;

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, [query]);

  return matches;
}

interface Options {
  /** Alto del header en px: por encima de esto el header nunca se esconde. */
  headerHeight?: number;
  /** Se consulta antes de esconder el header (p. ej. no esconderlo con un menú suyo abierto). */
  canHideHeader?: () => boolean;
}

interface ScrollToTopState {
  /** La página bajó más de una pantalla: se ofrece "Volver arriba". */
  showBackToTop: boolean;
  /** Solo en pantallas bajas: el usuario está bajando y el header se aparta. */
  headerHidden: boolean;
  /** Fuerza a mostrar el header (p. ej. cuando recibe el foco con Tab). */
  revealHeader: () => void;
}

/**
 * Estado de scroll de la ventana para el header sticky. Quien scrollea es la ventana, no `<main>`
 * (ver el comentario del bug 0722-158 en table-top-scrollbar.tsx), así que se lee `window.scrollY`.
 */
export function useScrollToTopVisibility({
  headerHeight = 64,
  canHideHeader,
}: Options = {}): ScrollToTopState {
  const { pathname } = useLocation();
  const autoHideHeader = useMediaQuery(SHORT_VIEWPORT_QUERY);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [headerHidden, setHeaderHidden] = useState(false);

  const canHideRef = useRef(canHideHeader);
  canHideRef.current = canHideHeader;

  useEffect(() => {
    let frame = 0;
    let lastY = window.scrollY;

    const update = () => {
      frame = 0;
      const y = window.scrollY;
      setShowBackToTop(y > window.innerHeight);

      if (!autoHideHeader || y <= headerHeight) {
        setHeaderHidden(false);
        lastY = y;
        return;
      }

      const delta = y - lastY;
      // Sin actualizar lastY: los movimientos chicos se acumulan hasta pasar la tolerancia.
      if (Math.abs(delta) < DIRECTION_TOLERANCE_PX) return;
      if (delta > 0) {
        if (canHideRef.current?.() ?? true) setHeaderHidden(true);
      } else {
        setHeaderHidden(false);
      }
      lastY = y;
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [autoHideHeader, headerHeight, pathname]);

  const revealHeader = useCallback(() => setHeaderHidden(false), []);

  return { showBackToTop, headerHidden, revealHeader };
}
