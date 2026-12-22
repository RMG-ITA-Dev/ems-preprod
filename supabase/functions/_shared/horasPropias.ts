// supabase/functions/_shared/horasPropias.ts

/**
 * Roles que NO registran horas propias (bugs/EMS/horas/senior_partner/decisiones.md D-01, D-02, D-13).
 *
 * Espejo en TypeScript de `public.rol_exento_horas_propias()` (migración 20261221120000): una sola lista, por
 * `role_key` explícito y nunca por el rol heredado `partner`. `senior_partner` y `partner` son roles distintos
 * (INV-02) y `partner` conserva su obligación.
 *
 * Vive aparte de `dashboard-data/index.ts` a propósito: este archivo no usa APIs de Deno ni importa por URL, así que
 * Vitest lo puede cubrir (`vitest.config.ts` incluye `_shared/__tests__`; el `index.ts` de la función queda fuera).
 */

export const ROLES_EXENTOS_HORAS_PROPIAS: readonly string[] = ["senior_partner"];

export function esRolExentoHorasPropias(roleKey: string | null | undefined): boolean {
  return typeof roleKey === "string" && ROLES_EXENTOS_HORAS_PROPIAS.includes(roleKey);
}

/**
 * Quita de la lista a las personas cuyo rol vigente no registra horas propias. Se aplica ANTES de sumar capacidad y
 * horas, para que el rol exento no cuente como «capacidad obligatoria con cero horas registradas» (D-13).
 *
 * `rolePorAuthUser` mapea `auth_user_id` → `role_key`. Quien no tiene cuenta, o cuyo rol no se conoce, se conserva:
 * la exclusión solo actúa con un `role_key` exento confirmado.
 */
export function excluirExentosDeHorasPropias<T extends { auth_user_id?: string | null }>(
  staff: readonly T[],
  rolePorAuthUser: Readonly<Record<string, string | null | undefined>>,
): T[] {
  return staff.filter((s) => {
    const authId = s.auth_user_id;
    if (!authId) return true;
    return !esRolExentoHorasPropias(rolePorAuthUser[authId]);
  });
}

/**
 * Capacidad semanal que corresponde mostrar: `null` para un rol exento (no tiene capacidad obligatoria de registro),
 * la capacidad recibida para los demás.
 */
export function capacidadSemanalAplicable(roleKey: string | null | undefined, capacidad: number): number | null {
  return esRolExentoHorasPropias(roleKey) ? null : capacidad;
}

/** Estado de semanas sin semanas ni pendientes: lo que devuelve `timesheet-status` a un rol exento. */
export function estadoSemanasVacio() {
  return {
    weeks: [] as unknown[],
    summary: { approved: 0, pending: 0, draft: 0, rejected: 0, missing: 0, overdue: 0 },
  };
}
