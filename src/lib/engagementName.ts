import { format } from "date-fns";

/**
 * Nombre automático del encargo: los usuarios ya no lo escriben.
 *
 *   "<RAZÓN SOCIAL EN MAYÚSCULAS> · <abreviatura del servicio> · <fecha de corte>"
 *
 * - Cliente (funcion 1):        "BANCO X S.A. · AUD-NR · 31/12/2026" (servicio del mapa de abajo;
 *                               si no está en el mapa, la abreviatura de la práctica: "AUD")
 * - No-Cliente (funcion 0/2/3): la función va en lugar del servicio y al final una descripción
 *                               que escribe el usuario (obligatoria; sin ella todos los
 *                               administrativos se llamarían igual) →
 *                               "RUIZMIER PELAEZ S.R.L. · Administrativa · 30/09/2027 · Vacación"
 *
 * La fecha de corte es la fecha de cierre del encargo (dd/MM/yyyy). El año fiscal no va: lo
 * decidió el área usuaria (2026-12-08). El separador es el punto medio porque las razones sociales
 * ya traen puntos ("S.A.", "S.R.L."). En la base se guarda texto plano; la negrita del separador
 * es solo de la pantalla del formulario.
 *
 * El nombre se guarda en la base, así que no depende del idioma del usuario: las funciones van
 * siempre en español. Mismo formato que el script de corrección de encargos ya creados.
 */

export const ENGAGEMENT_NAME_MAX_LENGTH = 200;
export const ENGAGEMENT_NAME_SEPARATOR = " · ";
/** Largo máximo de la descripción de un no-Cliente (deja lugar a la razón social en los 200). */
export const ENGAGEMENT_NAME_DESCRIPTION_MAX_LENGTH = 80;

const FUNCION_CLIENTE = 1;

const FUNCION_NAME: Record<number, string> = {
  0: "Administrativa",
  2: "Capacitación",
  3: "Control de Calidad",
};

/**
 * Abreviatura del Servicio para el nombre, decidida con el área usuaria (2026-12-08). Mapa fijo a
 * propósito: el catálogo es editable en Configuración, pero en producción solo están activos estos
 * 4. Se busca primero por NOMBRE del servicio (sin distinguir mayúsculas ni espacios), porque los
 * códigos difieren entre bases (prueba tiene más servicios y otra numeración); el código de la carga
 * inicial (S01..S04) queda como segunda opción. Un servicio que no figura (uno nuevo, o uno
 * renombrado) usa la abreviatura de la práctica como respaldo. El script de corrección de encargos
 * ya creados repite este mismo mapa en SQL.
 */
const SERVICE_ABBREVIATIONS: { name: string; code: string; abbreviation: string }[] = [
  { name: "Audit Engagements Regulados Nuevos", code: "S01", abbreviation: "AUD-RN" },
  { name: "Audit Engagements Regulados Recurrente", code: "S02", abbreviation: "AUD-RR" },
  { name: "Audit Engagements No Regulados Nuevos", code: "S03", abbreviation: "AUD-NN" },
  { name: "Audit Engagements No Regulados Recurrente", code: "S04", abbreviation: "AUD-NR" },
];

const normalizeKey = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("es");

/** Abreviatura del servicio por nombre (primero) o código; undefined si no está en el mapa. */
export function serviceAbbreviation(service: { name?: string | null; code?: string | null } | null | undefined) {
  if (!service) return undefined;
  const name = service.name ? normalizeKey(service.name) : null;
  const code = service.code ? normalizeKey(service.code) : null;
  return (
    SERVICE_ABBREVIATIONS.find((entry) => name && normalizeKey(entry.name) === name) ??
    SERVICE_ABBREVIATIONS.find((entry) => code && normalizeKey(entry.code) === code)
  )?.abbreviation;
}

export interface EngagementNameParts {
  clientName: string | null | undefined;
  funcion: number | null | undefined;
  /** Servicio elegido (`servicios.name` y `servicios.code`; solo encargos de Cliente). */
  service?: { name?: string | null; code?: string | null } | null;
  practicaAbbreviation: string | null | undefined;
  closingDate: Date | null | undefined;
  /** Texto libre al final, solo en no-Cliente (funcion 0/2/3); se ignora en Cliente. */
  description?: string | null;
}

export function isClienteFuncion(funcion: number | null | undefined): boolean {
  return funcion === FUNCION_CLIENTE;
}

/**
 * La descripción de un nombre guardado de no-Cliente, para precargarla al editar: lo que sigue a
 * "RAZÓN SOCIAL · función · fecha · ". Un nombre viejo que no sigue el formato ("ADM GRAL
 * Vacación") se devuelve entero, así no se pierde lo que lo distinguía.
 */
export function extractEngagementNameDescription(name: string | null | undefined): string {
  if (!name) return "";
  const parts = name.split(ENGAGEMENT_NAME_SEPARATOR);
  // Se busca el par "función · fecha" en vez de descartar siempre las 3 primeras partes: la razón
  // social puede traer " · " (ClientForm no lo impide) y correría el corte.
  const functionNames = new Set(Object.values(FUNCION_NAME));
  for (let i = 1; i + 2 < parts.length; i++) {
    if (functionNames.has(parts[i]) && /^\d{2}\/\d{2}\/\d{4}$/.test(parts[i + 1])) {
      return parts.slice(i + 2).join(ENGAGEMENT_NAME_SEPARATOR).trim();
    }
  }
  return name.trim();
}

export interface EngagementNameSegments {
  /** Razón social en mayúsculas, ya recortada si hace falta para no pasar del máximo. */
  client: string;
  /** Lo que sigue a la razón social, en orden: servicio o función, fecha de corte y, en no-Cliente, la descripción. */
  details: string[];
}

/**
 * Cada parte por separado, null la que todavía falta. La pantalla la usa para armar el nombre
 * a medida que se llena el formulario (las partes que faltan se muestran con su etiqueta).
 */
export function buildEngagementNamePreview({
  clientName,
  funcion,
  service,
  practicaAbbreviation,
  closingDate,
  description,
}: EngagementNameParts): {
  client: string | null;
  service: string | null;
  closingDate: string | null;
  /** undefined = no aplica (Cliente); null = falta (no-Cliente sin descripción). */
  description: string | null | undefined;
} {
  const client = clientName?.trim().replace(/\s+/g, " ").toLocaleUpperCase("es") || null;
  const serviceLabel =
    funcion == null
      ? null
      : funcion === FUNCION_CLIENTE
        ? serviceAbbreviation(service) ?? (practicaAbbreviation?.trim() || null)
        : FUNCION_NAME[funcion] ?? null;
  const closing =
    closingDate && !Number.isNaN(closingDate.getTime()) ? format(closingDate, "dd/MM/yyyy") : null;
  const descriptionLabel = isClienteFuncion(funcion) || funcion == null
    ? undefined
    : description?.trim().replace(/\s+/g, " ").slice(0, ENGAGEMENT_NAME_DESCRIPTION_MAX_LENGTH).trim() || null;
  return { client, service: serviceLabel, closingDate: closing, description: descriptionLabel };
}

/**
 * El nombre por partes. La pantalla las usa por separado: recorta solo la razón social cuando no
 * entra y pinta el separador en negrita. Null si falta un dato.
 */
export function buildEngagementNameSegments(parts: EngagementNameParts): EngagementNameSegments | null {
  const { client, service: serviceLabel, closingDate, description } = buildEngagementNamePreview(parts);
  if (!client || !serviceLabel || !closingDate || description === null) return null;

  const details = description ? [serviceLabel, closingDate, description] : [serviceLabel, closingDate];
  // Una razón social muy larga se corta para que práctica y fecha nunca se pierdan.
  const suffixLength = details.reduce((total, part) => total + ENGAGEMENT_NAME_SEPARATOR.length + part.length, 0);
  const maxClientLength = ENGAGEMENT_NAME_MAX_LENGTH - suffixLength;
  return { client: client.slice(0, maxClientLength).trimEnd(), details };
}

export function joinEngagementNameSegments({ client, details }: EngagementNameSegments): string {
  return [client, ...details].join(ENGAGEMENT_NAME_SEPARATOR);
}

/** Devuelve null mientras falte alguno de los datos que componen el nombre. */
export function buildEngagementName(parts: EngagementNameParts): string | null {
  const segments = buildEngagementNameSegments(parts);
  return segments ? joinEngagementNameSegments(segments) : null;
}
