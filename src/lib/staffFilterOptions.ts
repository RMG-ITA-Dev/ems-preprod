// BUG 1118-240: los filtros de Socio/Gerente de los listados ofrecían el directorio completo de la
// categoría (useCategoryStaff) en vez de las personas que figuran en las filas que el usuario ve.
// Estas funciones arman las opciones a partir de las filas ya cargadas: cada opción devuelve al
// menos una fila, y quien figura en una fila visible sigue siendo filtrable aunque esté inactivo o
// haya cambiado de categoría.

export type StaffLike =
  | { first_name?: string | null; last_name?: string | null; short_name?: string | null }
  | null
  | undefined;

export interface StaffFilterOption {
  value: string;
  label: string;
}

/** "Nombre Apellido" si están ambos; si no, short_name; si no, el fallback. */
export function staffDisplayLabel(person: StaffLike, fallback: string): string {
  if (!person) return fallback;
  const first = person.first_name?.trim();
  const last = person.last_name?.trim();
  if (first && last) return `${first} ${last}`;
  const short = person.short_name?.trim();
  if (short) return short;
  return fallback;
}

/** Una opción por id no nulo, ordenadas por etiqueta (es). Sin filtrar por categoría ni is_active. */
export function distinctStaffOptions<T>(
  rows: readonly T[] | null | undefined,
  getId: (row: T) => string | null | undefined,
  getLabel: (row: T) => string | null | undefined,
  fallback: string,
): StaffFilterOption[] {
  const seen = new Map<string, string>();
  for (const row of rows ?? []) {
    const id = getId(row);
    if (!id || seen.has(id)) continue;
    const label = getLabel(row)?.trim();
    seen.set(id, label ? label : fallback);
  }
  return [...seen.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, "es"));
}
