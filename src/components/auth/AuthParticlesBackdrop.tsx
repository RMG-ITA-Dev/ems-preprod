import { useMemo } from "react";
import { Particles, ParticlesProvider } from "@tsparticles/react";
import { loadSlim } from "@tsparticles/slim";
import type { ISourceOptions } from "@tsparticles/engine";
import { cn } from "@/lib/utils";

/*
 * Partículas de tsParticles (preset slim) de fondo detrás de la tarjeta del login, en el panel
 * derecho. Este módulo se carga con React.lazy desde Auth.tsx y solo en pantallas grandes sin
 * prefers-reduced-motion: así la librería no entra al bundle principal ni corre en móvil.
 *
 * Colores del logo del cerebro con enlaces en el color primario; tenues para no competir con el
 * formulario. Límites para que no pese: 45 partículas, 30 fps, pausa con la pestaña oculta o
 * fuera de vista.
 */

// tsParticles no entiende `hsl(var(--token))`: se leen los tokens de marca ya resueltos. Sin
// colores de respaldo a propósito: si un token falta, ese color se omite (o no se dibuja nada) en
// vez de pintar una paleta paralela a la de index.css.
function tokenColor(name: string): string | null {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const [h, s, l] = raw.split(/\s+/);
  return h && s && l ? `hsl(${h}, ${s}, ${l})` : null;
}

const PALETTE_TOKENS = ["--success", "--info", "--brand-purple", "--brand-gold"];

export default function AuthParticlesBackdrop({ className }: { className?: string }) {
  const options = useMemo<ISourceOptions | null>(() => {
    const palette = PALETTE_TOKENS.map(tokenColor).filter((c): c is string => c !== null);
    const linkColor = tokenColor("--primary");
    if (palette.length === 0 || !linkColor) return null;
    return {
      fullScreen: { enable: false },
      background: { color: { value: "transparent" } },
      fpsLimit: 30,
      detectRetina: true,
      pauseOnBlur: true,
      pauseOnOutsideViewport: true,
      particles: {
        number: { value: 45, density: { enable: true, width: 900, height: 900 } },
        paint: {
          fill: {
            enable: true,
            color: { value: palette },
          },
        },
        shape: { type: "circle" },
        opacity: { value: { min: 0.35, max: 0.7 } },
        size: { value: { min: 2, max: 5 } },
        links: {
          enable: true,
          distance: 150,
          color: linkColor,
          opacity: 0.25,
          width: 1,
        },
        move: {
          enable: true,
          speed: 0.6,
          direction: "none",
          random: false,
          straight: false,
          outModes: { default: "bounce" },
        },
      },
      interactivity: {
        // "window": escucha en el documento y calcula la posición contra el canvas. "parent" no
        // sirve: el padre del canvas está dentro del contenedor pointer-events-none y debajo de la
        // tarjeta, así que nunca recibe el mouse.
        detectsOn: "window",
        events: {
          // attract: los puntos cercanos se acercan al cursor; grab: líneas hacia el cursor.
          onHover: { enable: true, mode: ["attract", "grab"] },
          onClick: { enable: false, mode: [] },
        },
        modes: {
          // Suave para que no se amontonen detrás de la tarjeta mientras se escribe.
          attract: { distance: 220, duration: 0.4, factor: 1, speed: 1.2, maxSpeed: 30 },
          grab: { distance: 170, links: { opacity: 0.45 } },
        },
      },
    };
  }, []);

  if (!options) return null;

  // z-0: el canvas queda detrás de la tarjeta (z-10). Entra con fundido porque aparece diferido.
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 z-0 animate-fade-in [animation-duration:700ms]",
        className,
      )}
    >
      <ParticlesProvider init={loadSlim}>
        <Particles id="auth-particles" options={options} className="absolute inset-0" />
      </ParticlesProvider>
    </div>
  );
}
