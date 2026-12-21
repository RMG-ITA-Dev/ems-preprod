// Búsqueda de clientes por NIT, razón social o nombre corto (selector de Cartera). Sin acentos ni
// mayúsculas; los separadores de un NIT escrito con formato no impiden la coincidencia.

/** Separa el texto buscable del identificador único que cmdk exige en `value`. */
export const CLIENT_ID_SEP = " \u00a6";

const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Coincide si el texto buscado está en el valor indexado (sin su identificador interno). */
export function matchesClientSearch(indexed: string, search: string): boolean {
  const q = normalize(search).trim();
  if (q === "") return true;
  const hay = normalize(indexed.split(CLIENT_ID_SEP)[0]);
  if (hay.includes(q)) return true;
  const compact = q.replace(/[\s.\-/]/g, "");
  return compact !== "" && hay.replace(/[\s.\-/]/g, "").includes(compact);
}
