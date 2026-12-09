import { useEffect, useRef, useState } from "react";
import { useRouteError } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { logger } from "@/lib/logger";

// Si el documento sigue abierto pasado este tiempo, la recarga se canceló (p. ej. el
// navegador mostró un aviso de salida): se habilita el botón para otro intento manual.
const RELOAD_RETRY_MS = 3000;

/**
 * Pantalla de recuperación del `errorElement` de la ruta raíz. Cubre el fallo típico de una
 * pestaña abierta antes de un despliegue (el chunk diferido de la ruta ya no existe y el
 * servidor devuelve HTML) y cualquier otro error de ruta o de render que llegue al router.
 *
 * Se importa de forma estática en App.tsx a propósito: tiene que estar disponible aunque falle
 * el archivo JavaScript de la página pedida. Por eso tampoco depende de AppLayout, de la sesión
 * ni de datos: solo del router y de i18n.
 */
export default function RouteError() {
  const { t } = useTranslation();
  const error = useRouteError();
  const [reloading, setReloading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    logger.error("Route error caught by RouteError:", error);
  }, [error]);

  // El temporizador solo vuelve a habilitar el botón; nunca inicia otra recarga.
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const handleReload = () => {
    if (reloading) return;
    setReloading(true);
    timerRef.current = setTimeout(() => setReloading(false), RELOAD_RETRY_MS);
    window.location.reload();
  };

  return (
    <div
      className="flex min-h-screen flex-col bg-background text-foreground"
      aria-busy={reloading}
      style={{ fontFamily: '"IBM Plex Sans", system-ui, sans-serif' }}
    >
      <header className="flex items-center gap-2 border-b border-border bg-card px-4 py-3 text-sm font-semibold">
        <span aria-hidden="true">RuizmierGroup</span>
        <span aria-hidden="true" className="border-l border-border pl-2 text-primary">
          EMS 2.0
        </span>
        <span className="sr-only">{t("routeError.brand")}</span>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-6 text-center">
        <div
          className="relative grid h-[100px] w-[125px] place-items-center"
          style={{
            background:
              "radial-gradient(ellipse closest-side, hsl(var(--primary) / 0.17), transparent)",
          }}
          aria-hidden="true"
        >
          <div className="grid h-[61px] w-[84px] -translate-x-1.5 -translate-y-1 -rotate-[7deg] content-center gap-1.5 rounded-[7px] border border-t-[9px] border-border bg-card px-[11px] pb-1.5 pt-3.5">
            <div className="h-[3px] w-3/5 rounded bg-border" />
            <div className="h-[3px] rounded bg-border" />
            <div className="h-[3px] w-[54%] rounded bg-border" />
          </div>
          <div className="absolute bottom-2 right-[9px] grid h-[39px] w-[39px] place-items-center rounded-full bg-primary text-primary-foreground shadow-[0_0_0_4px_hsl(var(--background))]">
            <RefreshCw className={reloading ? "h-5 w-5 motion-safe:animate-spin" : "h-5 w-5"} />
          </div>
        </div>

        <div>
          <h1 className="text-[clamp(21px,4vw,27px)] font-semibold leading-tight">
            {t("routeError.title")}
          </h1>
          <p className="mt-1.5 text-muted-foreground">{t("routeError.description")}</p>
        </div>

        <Button
          type="button"
          onClick={handleReload}
          disabled={reloading}
          className="btn-action min-h-11 gap-2 px-4 font-semibold"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          <span>{reloading ? t("routeError.reloading") : t("routeError.reload")}</span>
        </Button>

        <span role="status" aria-live="polite" className="sr-only">
          {reloading ? t("routeError.reloading") : ""}
        </span>
      </main>
    </div>
  );
}
