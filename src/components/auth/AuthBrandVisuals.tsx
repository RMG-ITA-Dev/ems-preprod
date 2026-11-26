import { Component, type ErrorInfo, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { logger } from "@/lib/logger";

/*
 * Piezas visuales del login (Auth.tsx). Todo es decorativo (aria-hidden) y plano: colores sólidos
 * de los tokens de marca, sin degradados. Las animaciones van con `motion-safe:` para respetar
 * prefers-reduced-motion.
 *
 * Paleta: la del logo del cerebro de RuizmierGroup (verde, turquesa, azul, púrpura), tomada de
 * tokens existentes de index.css.
 */

/** Franja de cuatro colores del logo: firma de marca arriba de las tarjetas del login. */
export function BrandColorBar({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("flex h-1 w-full", className)}>
      <span className="flex-1 bg-success" />
      <span className="flex-1 bg-primary" />
      <span className="flex-1 bg-info" />
      <span className="flex-1 bg-brand-purple" />
    </div>
  );
}

/**
 * Límite de error para decoración opcional (p. ej. las partículas cargadas con React.lazy): si
 * falla la descarga del chunk o el render, no muestra nada en vez de reemplazar el login con la
 * pantalla de error.
 */
export class DecorationErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logger.warn("Decoración del login deshabilitada por un error:", error, info);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Tarjeta del login: franja de marca + entrada suave. */
export function AuthCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "relative overflow-hidden bg-card rounded-2xl border border-border shadow-xl",
        "motion-safe:animate-fade-in motion-safe:[animation-duration:500ms]",
        className,
      )}
    >
      <BrandColorBar className="absolute inset-x-0 top-0" />
      {children}
    </div>
  );
}
