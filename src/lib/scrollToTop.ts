/** Id del `<main>` de AppLayout: destino del foco al usar "Volver arriba". */
export const MAIN_CONTENT_ID = "main-content";

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Sube la ventana al inicio (quien scrollea es la ventana, no `<main>`) y deja el foco al
 * comienzo del contenido. El foco sale del botón antes de que este se oculte al llegar arriba;
 * así el teclado y los lectores de pantalla también quedan al inicio.
 */
export function scrollToTop() {
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  document.getElementById(MAIN_CONTENT_ID)?.focus({ preventScroll: true });
}
