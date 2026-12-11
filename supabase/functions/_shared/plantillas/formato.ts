// supabase/functions/_shared/plantillas/formato.ts

/**
 * Formato de fechas y montos de los correos (reglas 3 y 4 de AGENTS.md).
 *
 * Lo comparten `notificaciones.ts` (un aviso por suceso) y `resumen.ts` (el resumen diario), y por
 * eso vive aparte: si cada uno tuviera su copia, un monto saldría distinto según el correo.
 *
 * TypeScript puro, sin APIs de Deno ni imports por URL: vitest importa este archivo tal cual.
 */

/**
 * Fecha ISO a DD/MM/YYYY (regla 3 de AGENTS.md).
 *
 * Reordena TEXTO y no construye un `Date` a propósito: `new Date("2026-09-18")` se interpreta como
 * medianoche UTC, y formatearla en cualquier zona al oeste de Greenwich —La Paz es UTC-4— devuelve
 * el día anterior. El payload ya trae la fecha tal como la escribió Postgres desde una columna
 * `date`; no hay nada que convertir, sólo que acomodar.
 *
 * Lo que no calce con el patrón sale tal cual: mostrar una fecha en ISO es peor que la regla, pero
 * mucho mejor que tragarse el dato.
 */
export function fechaDdMmAaaa(valor: string): string {
  const partes = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/.exec(valor);
  return partes ? `${partes[3]}/${partes[2]}/${partes[1]}` : valor;
}

/**
 * Monto con separador de miles y sin decimales (regla 4 de AGENTS.md), precedido por la moneda.
 *
 * Los miles se ponen a mano y no con `toLocaleString("es-BO")` porque el separador de esa locale
 * depende de la versión de ICU del runtime: acá corre Deno y en las pruebas corre Node, y el
 * correo no puede salir distinto según quién lo renderice.
 *
 * Redondea, como `formatAmount()` en la aplicación (src/lib/utils.ts): la cifra exacta vive en la
 * pantalla a la que lleva el botón, y el detalle del correo es una referencia.
 *
 * Lo que no sea un número sale tal cual, igual que las fechas.
 */
export function montoConMoneda(valor: string, moneda: unknown): string {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return valor;

  const entero = Math.round(Math.abs(numero)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const conSigno = `${numero < 0 ? "-" : ""}${entero}`;
  const divisa = typeof moneda === "string" && moneda.trim() ? `${moneda.trim()} ` : "";
  return `${divisa}${conSigno}`;
}
