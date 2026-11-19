import { FunctionRegion } from "@supabase/supabase-js";

/**
 * Región fija para las Edge Functions (O-2 del plan de mejoras de la campaña k6).
 *
 * Por defecto Supabase corre la función en la región más cercana a quien llama (para Bolivia,
 * `sa-east-1`), pero la base de producción está en `us-west-2`: cada consulta de la función
 * cruza de continente. Medido en producción (k6, 22–24/10/2026): login 2,17 s → 0,72 s y
 * Scheduler 15,8 s → 3,9 s al fijar `us-west-2`.
 *
 * Es OPT-IN por ambiente: `VITE_EDGE_REGION=us-west-2` en el build de producción. Sin la
 * variable (o con `any`) no se fuerza ninguna región, que es lo correcto en Test/Dev/local,
 * donde la base no está en `us-west-2`. Una región fija no tiene respaldo automático: si
 * `us-west-2` cae, se vuelve a desplegar el frontend con la variable en `any` o sin ella.
 *
 * Uso: `supabase.functions.invoke("nombre", { body, ...edgeRegionOption() })`. Devuelve `{}`
 * cuando no hay región, así que las llamadas quedan idénticas a las de antes.
 */
const VALID_REGIONS = new Set<string>(Object.values(FunctionRegion));

export function edgeRegionOption(): { region?: FunctionRegion } {
  const raw = import.meta.env.VITE_EDGE_REGION?.trim();
  if (!raw || raw === FunctionRegion.Any) return {};
  // Un valor mal escrito no debe romper el login: se ignora (sin región forzada).
  if (!VALID_REGIONS.has(raw)) return {};
  return { region: raw as FunctionRegion };
}
