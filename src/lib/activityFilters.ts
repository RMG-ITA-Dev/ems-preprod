// engagements.funcion: 0 administrativa, 1 cliente, 2 capacitación, 3 calidad (0827-184).
const FUNCION_CLIENTE = 1;
const FUNCIONES_ADMINISTRATIVAS = new Set([0, 2, 3]);
// practicas.code de Auditoría (cero_11). La regla de especialidad por rol solo aplica ahí (1113-235).
export const PRACTICA_AUDITORIA = 1;

/**
 * Rol del usuario para filtrar actividades de Auditoría (1113-235). `ready` es false mientras
 * `useAuthorization` carga o falló: en ese caso no se ofrece ninguna actividad de Auditoría.
 */
export interface ActivityRoleContext {
  ready: boolean;
  roleKey: string | null;
}

/** Construye el contexto desde `useAuthorization()`: `no-role` cuenta como listo (rol general). */
export function buildActivityRoleContext(
  status: string | undefined,
  roleKey: string | null | undefined,
): ActivityRoleContext {
  return { ready: status === "ready" || status === "no-role", roleKey: roleKey ?? null };
}

/** Especialidad de Auditoría del rol: `ita_*` → 'ita', `tax_*` → 'tax', cualquier otro → null. */
function auditSpecialtyForRole(roleKey: string | null | undefined): "ita" | "tax" | null {
  if (roleKey?.startsWith("ita_")) return "ita";
  if (roleKey?.startsWith("tax_")) return "tax";
  return null;
}

/**
 * Regla de actividades de Auditoría por rol (1113-235). Espejo exacto de la función SQL
 * `audit_activity_allowed_for_role` (cero_02), que aplica el trigger `enforce_audit_activity_role`.
 * - `admin`: todas.
 * - `ita_*`: solo specialty `'ita'` (Actividades IT Audit).
 * - `tax_*`: solo specialty `'tax'` (Actividades Tax).
 * - Cualquier otro rol o sin rol: solo las generales (specialty null).
 */
export function isAuditActivityAllowedForRole(
  specialty: string | null | undefined,
  roleKey: string | null | undefined,
): boolean {
  if (roleKey === "admin") return true;
  return (specialty ?? null) === auditSpecialtyForRole(roleKey);
}

/** ¿El encargo es de cliente de Auditoría, donde aplica la regla por rol? */
export function isAuditClientEngagement(
  funcion: number | null | undefined,
  practica: number | null | undefined,
): boolean {
  return funcion === FUNCION_CLIENTE && practica === PRACTICA_AUDITORIA;
}

/**
 * Filters activity codes to those applicable to an engagement, anchored on
 * `engagements.funcion` rather than the admin-only `activity_required` flag (0827-184).
 *
 * Rules:
 * - `funcion == null` (legacy/unset): fail-closed, no activities.
 * - `funcion === 1` (cliente): only activities whose service code matches the engagement's
 *   `practica`, excluding system activities (e.g. ADM) and other practices. `practica == null`
 *   yields an empty list.
 * - `funcion` 0/2/3 (administrativa/capacitación/calidad): only the system activity (ADM)
 *   is valid.
 * - Any other `funcion` value (not 0/1/2/3 — outside the DB's `CHECK` constraint): fail-closed,
 *   no activities, same as `funcion == null`.
 * - The currently-selected activity is always kept visible even if it no longer matches
 *   (e.g. the engagement's funcion/practica changed), so the Select never renders blank.
 * - With `roleContext` (1113-235), a client Audit engagement additionally keeps only the
 *   activities the user's role allows (`isAuditActivityAllowedForRole`); while the role is not
 *   ready, none. Without `roleContext` the result is unchanged — the lock/submit guards call it
 *   that way on purpose so already-saved (historical) rows are not invalidated by the role rule.
 */
export function filterActivitiesForEngagement<
  T extends {
    activity_id: string;
    is_system: boolean;
    service?: { code: number } | null;
    specialty?: string | null;
  }
>(
  activities: T[],
  funcion: number | null | undefined,
  practica: number | null | undefined,
  currentActivityId?: string,
  roleContext?: ActivityRoleContext,
): T[] {
  if (funcion == null) {
    return activities.filter((act) => act.activity_id === currentActivityId);
  }
  if (funcion === FUNCION_CLIENTE) {
    const applyRole = !!roleContext && practica === PRACTICA_AUDITORIA;
    return activities.filter(
      (act) =>
        (!act.is_system &&
          practica != null &&
          act.service?.code === practica &&
          (!applyRole ||
            (roleContext?.ready === true &&
              isAuditActivityAllowedForRole(act.specialty, roleContext.roleKey)))) ||
        act.activity_id === currentActivityId,
    );
  }
  if (FUNCIONES_ADMINISTRATIVAS.has(funcion)) {
    return activities.filter(
      (act) => act.is_system || act.activity_id === currentActivityId,
    );
  }
  return activities.filter((act) => act.activity_id === currentActivityId);
}

/**
 * Actividad que se selecciona sola cuando un especialista (`ita_*` / `tax_*`) elige un encargo de
 * cliente de Auditoría: la única que `filterActivitiesForEngagement` le ofrece. Devuelve null si no
 * aplica (otro rol, otra práctica o función, rol sin cargar) o si no hay exactamente una.
 */
export function getSpecialistAutoActivityId<
  T extends {
    activity_id: string;
    is_system: boolean;
    service?: { code: number } | null;
    specialty?: string | null;
  }
>(
  activities: T[],
  funcion: number | null | undefined,
  practica: number | null | undefined,
  roleContext: ActivityRoleContext | undefined,
): string | null {
  if (!isAuditClientEngagement(funcion, practica)) return null;
  if (!roleContext?.ready || !auditSpecialtyForRole(roleContext.roleKey)) return null;
  const allowed = filterActivitiesForEngagement(activities, funcion, practica, undefined, roleContext);
  return allowed.length === 1 ? allowed[0].activity_id : null;
}

/**
 * Filters activity codes for the work-order budget matrix (WorksheetEdit).
 *
 * Unlike `filterActivitiesForEngagement` above, global/system activities (`is_system`,
 * e.g. `ADM`) are never valid here — a matrix cell must always belong to the
 * engagement's own practice (0825-183). Timesheet/Tracker keep using
 * `filterActivitiesForEngagement`, where those same activities are intentionally global
 * for non-client engagements (0827-184).
 *
 * Rules:
 * - An activity is included only when its `practica_id` matches `practiceId` exactly
 *   and it is not a system activity.
 * - A null/undefined `practiceId` (engagement has no practice, or the practice
 *   mapping hasn't resolved) yields an empty list — there is no valid activity to show.
 */
export function filterWorksheetActivitiesByPractice<
  T extends { practica_id: string | null; is_system: boolean }
>(activities: T[], practiceId: string | null | undefined): T[] {
  if (!practiceId) return [];
  return activities.filter((act) => !act.is_system && act.practica_id === practiceId);
}

/**
 * Numeric-aware comparator for activity codes.
 * Sorts by prefix (alphabetical) then by numeric suffix so that
 * AUD-A2 < AUD-A10 < AUD-A11 (instead of the lexicographic AUD-A10 < AUD-A2).
 */
export function compareActivityCodes(a: string, b: string): number {
  const suffix = (code: string) => parseInt(code.match(/(\d+)$/)?.[1] ?? '0', 10);
  const prefix = (code: string) => code.replace(/\d+$/, '');
  const pa = prefix(a), pb = prefix(b);
  if (pa !== pb) return pa.localeCompare(pb);
  return suffix(a) - suffix(b);
}
