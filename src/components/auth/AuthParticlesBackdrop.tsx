import { useMemo } from "react";
import { Particles, ParticlesProvider } from "@tsparticles/react";
import { loadSlim } from "@tsparticles/slim";
import type { ISourceOptions } from "@tsparticles/engine";
import { cn } from "@/lib/utils";
import { isHolidaySeason } from "@/lib/holidaySeason";

/*
 * Partículas de tsParticles (preset slim) de fondo detrás de la tarjeta del login, en el panel
 * derecho. Este módulo se carga con React.lazy desde Auth.tsx y solo en pantallas grandes sin
 * prefers-reduced-motion: así la librería no entra al bundle principal ni corre en móvil.
 *
 * Colores del logo del cerebro con enlaces en el color primario; tenues para no competir con el
 * formulario. Límites para que no pese: 45 partículas, 30 fps, pausa con la pestaña oculta o
 * fuera de vista.
 *
 * Temporada navideña (1 de diciembre a 6 de enero, fecha local): la red se reemplaza por nieve que
 * cae, sin enlaces. Se decide al montar; fuera de la temporada vuelve sola a la red.
 */

// Copo de seis brazos con ramitas en las puntas, como imagen SVG con el color ya puesto. Lleva
// width/height: sin ellos el navegador le da 300x150 de tamaño propio y el copo sale achatado.
function snowflakeSvg(color: string): string {
  const arm = "M12 2v20M12 5.5 9.5 3M12 5.5 14.5 3M12 18.5 9.5 21M12 18.5 14.5 21";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" ` +
    `stroke-width="1.6" stroke-linecap="round"><path d="${arm}"/>` +
    `<path d="${arm}" transform="rotate(60 12 12)"/><path d="${arm}" transform="rotate(120 12 12)"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// Tema claro: el fondo es casi blanco, así que el copo usa un azul hielo de marca; en oscuro, blanco.
function snowOptions(): ISourceOptions | null {
  const isDark = document.documentElement.classList.contains("dark");
  const flake = tokenColor(isDark ? "--primary-foreground" : "--brand-blue-light");
  if (!flake) return null;
  return {
    fullScreen: { enable: false },
    background: { color: { value: "transparent" } },
    fpsLimit: 30,
    detectRetina: true,
    pauseOnBlur: true,
    pauseOnOutsideViewport: true,
    particles: {
      number: { value: 150, density: { enable: true, width: 900, height: 900 } },
      shape: {
        type: "image",
        options: { image: { src: snowflakeSvg(flake), width: 24, height: 24 } },
      },
      opacity: { value: { min: 0.35, max: 0.85 } },
      // Copos grandes caen más rápido: da sensación de profundidad.
      size: { value: { min: 1.5, max: 7 } },
      rotate: {
        value: { min: 0, max: 360 },
        direction: "random",
        animation: { enable: true, speed: 3 },
      },
      move: {
        enable: true,
        direction: "bottom",
        // Cada copo cae con una inclinación fija de hasta ±10°. Sin `drift`: ese valor se suma a
        // la velocidad horizontal en cada cuadro, sin tope, y los copos terminan volando de lado.
        angle: { value: 20, offset: 0 },
        speed: { min: 2, max: 4 },
        size: true,
        // Peso: cada copo acelera hacia abajo hasta su propia velocidad tope. Así, tras apartarse
        // del cursor, retoma la caída en vez de seguir flotando. El tope varía por copo para que no
        // caigan todos parejo.
        gravity: { enable: true, acceleration: 8, maxSpeed: { min: 1, max: 4 } },
        straight: true,
        outModes: { default: "out" },
      },
    },
    interactivity: {
      detectsOn: "window",
      events: {
        // El cursor aparta los copos cercanos, suave.
        onHover: { enable: true, mode: "repulse" },
        onClick: { enable: false, mode: [] },
      },
      modes: {
        repulse: { distance: 90, duration: 0.6, factor: 40, speed: 0.6, maxSpeed: 20 },
      },
    },
  };
}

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
    if (isHolidaySeason(new Date())) return snowOptions();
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
