import { format } from "date-fns";

/**
 * Nombre automático del encargo: los usuarios ya no lo escriben.
 *
 * - Cliente (funcion 1):        "<RAZÓN SOCIAL EN MAYÚSCULAS> · <abreviatura del servicio> · <fecha de corte>"
 *                               → "BANCO X S.A. · AUD-NR · 31/12/2026" (servicio del mapa de abajo;
 *                               si no está en el mapa, la abreviatura de la práctica: "AUD").
 *                               Desde 2026-12-10 va el nombre corto del cliente si lo tiene
 *                               (engagementClientLabel); si no, la razón social.
 * - No-Cliente (funcion 0/2/3): por ahora el usuario lo escribe a mano, como siempre (decisión
 *                               2026-12-08: se define después con otras áreas). El formato
 *                               "ADM <ÁREA> <Descripción>" queda listo y apagado con
 *                               STRUCTURED_ADMINISTRATIVE_NAME_ENABLED.
 *                               Formato ADM: "ADM GRAL Vacación", la convención que
 *                               ya usaba la firma (2026-12-08). Cliente y fecha no aportan en
 *                               estos (todos son de Ruizmier y cierran el 30/09); lo que los
 *                               distingue es la descripción, que escribe el usuario.
 *
 * La fecha de corte es la fecha de cierre del encargo (dd/MM/yyyy). El año fiscal no va: lo
 * decidió el área usuaria (2026-12-08). El separador es el punto medio porque las razones sociales
 * ya traen puntos ("S.A.", "S.R.L."). En la base se guarda texto plano; la negrita del separador
 * es solo de la pantalla del formulario.
 *
 * El nombre se guarda en la base, así que no depende del idioma del usuario: las funciones van
 * siempre en español. Mismo formato que el script de corrección de encargos ya creados.
 */

/**
 * Interruptor del nombre "ADM <ÁREA> <Descripción>" en los no-Cliente. Apagado (2026-12-08): los
 * administrativos vuelven a nombre libre hasta que lo definan las áreas. No borrar el código
 * del formato ADM: probablemente se use. Para activarlo, poner true.
 */
export const STRUCTURED_ADMINISTRATIVE_NAME_ENABLED: boolean = false;

export const ENGAGEMENT_NAME_MAX_LENGTH = 200;
/** Largo mínimo del nombre escrito a mano (no-Cliente con el formato ADM apagado). */
export const ENGAGEMENT_NAME_MANUAL_MIN_LENGTH = 5;
export const ENGAGEMENT_NAME_SEPARATOR = " · ";
/** Largo máximo de la descripción de un no-Cliente. */
export const ENGAGEMENT_NAME_DESCRIPTION_MAX_LENGTH = 80;

const FUNCION_CLIENTE = 1;

/**
 * Áreas de los no-Cliente: las que ya usaban los administrativos de producción (2026-12-08). Lista
 * fija a propósito, como el mapa de servicios: un área nueva se agrega aquí.
 * Administrativa (0) elige entre estas; Capacitación (2) y Control de Calidad (3) tienen área fija
 * (CAP y CC; CC lo pidió el área usuaria aunque el único de prod se llamaba "ADM RI …").
 */
export const ADMINISTRATIVE_AREAS = ["GRAL", "TH", "AUD", "RI", "SP"] as const;
const FIXED_AREA_BY_FUNCION: Record<number, string> = { 2: "CAP", 3: "CC" };
const ALL_AREAS = new Set<string>([...ADMINISTRATIVE_AREAS, ...Object.values(FIXED_AREA_BY_FUNCION)]);
const ADMINISTRATIVE_PREFIX = "ADM";

/** Área fija de la función (CAP, CC) o null si el usuario la elige (Administrativa). */
export function fixedAdministrativeArea(funcion: number | null | undefined): string | null {
  return funcion != null ? FIXED_AREA_BY_FUNCION[funcion] ?? null : null;
}

/** Áreas que se ofrecen para la función. */
export function administrativeAreaOptions(funcion: number | null | undefined): string[] {
  const fixed = fixedAdministrativeArea(funcion);
  return fixed ? [fixed] : [...ADMINISTRATIVE_AREAS];
}

const normalizeDescription = (description: string | null | undefined) =>
  description?.trim().replace(/\s+/g, " ").slice(0, ENGAGEMENT_NAME_DESCRIPTION_MAX_LENGTH).trim() || null;

/** "ADM <ÁREA> <Descripción>"; null si falta el área o la descripción. */
export function buildAdministrativeName({
  area,
  description,
}: {
  area: string | null | undefined;
  description: string | null | undefined;
}): string | null {
  const desc = normalizeDescription(description);
  if (!area || !desc) return null;
  return `${ADMINISTRATIVE_PREFIX} ${area} ${desc}`;
}

/**
 * Área y descripción de un nombre guardado de no-Cliente, para precargarlas al editar. Un nombre
 * que no sigue "ADM <ÁREA> …" con un área conocida devuelve área null y el nombre entero como
 * descripción, así no se pierde lo que lo distinguía.
 */
export function parseAdministrativeName(name: string | null | undefined): { area: string | null; description: string } {
  const trimmed = name?.trim() ?? "";
  const match = /^ADM\s+(\S+)\s+(.+)$/i.exec(trimmed);
  if (match && ALL_AREAS.has(match[1].toUpperCase())) {
    return { area: match[1].toUpperCase(), description: match[2].trim() };
  }
  return { area: null, description: trimmed };
}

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

/** Largo máximo del nombre corto del cliente (columna `clients.short_name`, varchar(150)). */
export const CLIENT_SHORT_NAME_MAX_LENGTH = 150;

/**
 * Nombre del cliente que va en el nombre del encargo (docs/plan-nombre-corto-cliente.md, 2026-12-10):
 * el nombre corto si tiene algo escrito; si no, la razón social. Las mayúsculas y el recorte los
 * aplica después el armado del nombre, igual para los dos.
 */
export function engagementClientLabel(
  client: { short_name?: string | null; client_legal_name?: string | null } | null | undefined,
): string | undefined {
  if (!client) return undefined;
  return client.short_name?.trim() || client.client_legal_name || undefined;
}

export interface EngagementNameParts {
  clientName: string | null | undefined;
  funcion: number | null | undefined;
  /** Servicio elegido (`servicios.name` y `servicios.code`; solo encargos de Cliente). */
  service?: { name?: string | null; code?: string | null } | null;
  practicaAbbreviation: string | null | undefined;
  closingDate: Date | null | undefined;
  /** Solo no-Cliente (funcion 0/2/3): área (GRAL, TH, …) y descripción escrita por el usuario. */
  area?: string | null;
  description?: string | null;
}

export function isClienteFuncion(funcion: number | null | undefined): boolean {
  return funcion === FUNCION_CLIENTE;
}

export interface EngagementNameSegments {
  /** Razón social en mayúsculas, ya recortada si hace falta para no pasar del máximo. */
  client: string;
  /** Lo que sigue a la razón social, en orden: servicio y fecha de corte. */
  details: string[];
}

/**
 * Cada parte por separado, null la que todavía falta. La pantalla la usa para armar el nombre
 * a medida que se llena el formulario (las partes que faltan se muestran con su etiqueta).
 * Cliente: razón social, servicio y fecha. No-Cliente: área y descripción.
 */
export function buildEngagementNamePreview({
  clientName,
  funcion,
  service,
  practicaAbbreviation,
  closingDate,
  area,
  description,
}: EngagementNameParts): {
  client: string | null;
  service: string | null;
  closingDate: string | null;
  area: string | null;
  description: string | null;
} {
  const client = clientName?.trim().replace(/\s+/g, " ").toLocaleUpperCase("es") || null;
  const serviceLabel =
    funcion === FUNCION_CLIENTE ? serviceAbbreviation(service) ?? (practicaAbbreviation?.trim() || null) : null;
  const closing =
    closingDate && !Number.isNaN(closingDate.getTime()) ? format(closingDate, "dd/MM/yyyy") : null;
  return {
    client,
    service: serviceLabel,
    closingDate: closing,
    area: fixedAdministrativeArea(funcion) ?? (area || null),
    description: normalizeDescription(description),
  };
}

/**
 * El nombre de Cliente por partes. La pantalla las usa por separado: recorta solo la razón social
 * cuando no entra y pinta el separador en negrita. Null si falta un dato o si no es Cliente.
 */
export function buildEngagementNameSegments(parts: EngagementNameParts): EngagementNameSegments | null {
  if (!isClienteFuncion(parts.funcion)) return null;
  const { client, service: serviceLabel, closingDate } = buildEngagementNamePreview(parts);
  if (!client || !serviceLabel || !closingDate) return null;

  const details = [serviceLabel, closingDate];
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
  if (parts.funcion == null) return null;
  if (!isClienteFuncion(parts.funcion)) {
    const { area, description } = buildEngagementNamePreview(parts);
    return buildAdministrativeName({ area, description });
  }
  const segments = buildEngagementNameSegments(parts);
  return segments ? joinEngagementNameSegments(segments) : null;
}
