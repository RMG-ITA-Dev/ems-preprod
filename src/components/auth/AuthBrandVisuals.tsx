import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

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
