// 1110-220 — reglas por role_key del alta y la edición de encargos, sin React ni Supabase.
//
// La autoridad real es la base de datos (trigger `enforce_engagement_profile_scope` y las
// políticas UPDATE de `engagements`); esto solo decide qué ofrece la pantalla, para que el
// formulario no muestre editable lo que la RLS va a rechazar al guardar.

import type { ScopeKey } from "@/hooks/useAuthorization";

/**
 * `role_key` que solo crean encargos no-Cliente (funcion 0/2/3): EngagementNew les fuerza el modo
 * administrativo. Espejo del trigger `enforce_engagement_profile_scope` (hr_analyst desde
 * 2026-10-27; hr_manager desde 1110-220 plan_v3, N9). Contabilidad, Riesgos y Secretaría ya no crean
 * encargos.
 * Si se toca uno, tocar el otro.
 */
export const ADMINISTRATIVE_ONLY_CREATOR_ROLE_KEYS = ["hr_analyst", "hr_manager"] as const;

export function isAdministrativeOnlyCreator(roleKey: string | null | undefined): boolean {
  return !!roleKey && (ADMINISTRATIVE_ONLY_CREATOR_ROLE_KEYS as readonly string[]).includes(roleKey);
}

/**
 * 1116-238: ¿Talento Humano elige sociedad (vía cliente interno), práctica y oficina en ESTE alta?
 * Solo al crear y solo en modo administrativo, donde Talento Humano crea Administrativa (0) y
 * Capacitación (2); Control de Calidad es solo de admin. No incluye admin ni senior_partner, que
 * eligen libremente por `canChooseProfileScopeFreely` (EngagementForm). La ficha completa se sigue
 * exigiendo. Espejo del trigger `enforce_engagement_profile_scope` (exención
 * `hr_manager/hr_analyst AND funcion IN (0, 2)`). Si se toca uno, tocar el otro.
 */
export function canOverrideProfileScopeOnCreate(
  roleKey: string | null | undefined,
  { isEdit, administrativeMode }: { isEdit: boolean; administrativeMode: boolean },
): boolean {
  return !isEdit && administrativeMode && isAdministrativeOnlyCreator(roleKey);
}

/**
 * 1110-220 plan_v3 (N1): `role_key` que crean encargos no-Cliente y sus OTs: Sistemas y Talento
 * Humano. Nadie más, aunque tenga `engagement.create` (Gerente normal, ITA/Tax). Espejo del trigger
 * `enforce_engagement_profile_scope`. Si se toca uno, tocar el otro.
 */
export const ADMINISTRATIVE_CREATOR_ROLE_KEYS = ["admin", "hr_manager", "hr_analyst"] as const;

export function isAdministrativeCreator(roleKey: string | null | undefined): boolean {
  return !!roleKey && (ADMINISTRATIVE_CREATOR_ROLE_KEYS as readonly string[]).includes(roleKey);
}

/** Función del encargo no-Cliente (0/2/3). NULL se lee como Cliente en todo el sistema. */
export function isNonClientFuncion(funcion: number | null | undefined): boolean {
  return funcion != null && funcion !== 1;
}

export interface AdministrativeWorkInput {
  roleKey: string | null | undefined;
  /** staff_id del usuario actual; null mientras carga o si no tiene ficha. */
  myStaffId: string | null | undefined;
  engagement: { funcion: number | null; partner_id: string | null; created_by_staff_id?: string | null };
}

/**
 * 1110-220 plan_v3 (N5): ¿la base dejaría escribir el encargo, sus OTs, su matriz, su presupuesto y
 * su equipo? Espejo de `can_write_administrative_work()` (cero_02), que las políticas RESTRICTIVE
 * suman con AND a las de siempre. En un encargo no-Cliente solo escriben admin, el Talento Humano que lo
 * creó (plan_v5, N10) y el Socio del encargo; el Aprobador de horas (manager_id) solo aprueba y mira,
 * aunque sea de TH. Cliente: sin restricción.
 * No concede nada por sí sola: se combina con la regla propia de cada pantalla.
 */
export function canWriteAdministrativeWork({ roleKey, myStaffId, engagement }: AdministrativeWorkInput): boolean {
  if (!isNonClientFuncion(engagement.funcion)) return true;
  // N19: Control de Calidad lo escribe solo admin (y el Socio firma su OT); Talento Humano no.
  if (engagement.funcion === 3) return roleKey === "admin" || (!!myStaffId && engagement.partner_id === myStaffId);
  if (roleKey === "admin") return true;
  if (!myStaffId) return false;
  if (isAdministrativeOnlyCreator(roleKey) && engagement.created_by_staff_id === myStaffId) return true;
  return engagement.partner_id === myStaffId;
}

/**
 * `role_key` a los que se oculta el menú "Encargos" (/engagements, que lista solo encargos de Cliente):
 * no ven encargos de Cliente en el portafolio y todo lo suyo vive en "Encargos Administrativos".
 * El Supervisor de Riesgos NO está: consulta todos los encargos de Cliente (bucket firm de
 * list_portfolio_engagements), solo que no los crea desde ahí (ver `isAdministrativeOnlyCreator`).
 * El Gerente de Contabilidad tampoco, desde 2026-12-16: consulta los de Cliente de su sociedad (bucket 3e).
 */
export const HIDDEN_CLIENT_ENGAGEMENTS_MENU_ROLE_KEYS = [
  "hr_analyst",
  "hr_manager", // 1110-220 plan_v3 (N9): Talento Humano solo gestiona encargos administrativos.
  "secretariat_head",
] as const;

export function showsClientEngagementsMenu(roleKey: string | null | undefined): boolean {
  return !roleKey || !(HIDDEN_CLIENT_ENGAGEMENTS_MENU_ROLE_KEYS as readonly string[]).includes(roleKey);
}

/**
 * Listado al que llevan los contadores de la campana sobre los encargos PROPIOS (estado y cobertura). El Gerente de
 * Contabilidad ve el menú Encargos, pero los suyos son administrativos: no están en esa lista.
 */
export function ownEngagementsListRoute(roleKey: string | null | undefined): string {
  return showsClientEngagementsMenu(roleKey) && roleKey !== "accounting_manager" ? "/engagements" : "/administrative-engagements";
}

/**
 * `role_key` a los que se oculta "Matriz de Trabajo" y "Órdenes de Trabajo" del menú: el Supervisor de
 * Riesgos conserva `worksheet.read` / `work_order.read` con alcance assigned_engagements (migración
 * 0817-180), pero no se le asigna a encargos de Cliente (decisión del operador, 2026-10-26) y revisa las
 * OT desde /risks, así que ambas pantallas le salen siempre vacías. Solo oculta el menú: las rutas y los
 * permisos no cambian.
 */
export const HIDDEN_WORK_MENUS_ROLE_KEYS = ["risk_supervisor"] as const;

export function showsWorkMatrixAndOrdersMenus(roleKey: string | null | undefined): boolean {
  return !roleKey || !(HIDDEN_WORK_MENUS_ROLE_KEYS as readonly string[]).includes(roleKey);
}

export interface EngagementEditTarget {
  manager_id: string | null;
  partner_id: string | null;
  funcion: number | null;
  created_by_staff_id?: string | null;
}

export interface EngagementEditAccessInput {
  can: (permissionKey: string) => boolean;
  scope: (permissionKey: string) => ScopeKey | null;
  roleKey: string | null | undefined;
  /** staff_id del usuario actual; null mientras carga o si no tiene ficha. */
  myStaffId: string | null | undefined;
  engagement: EngagementEditTarget;
}

/**
 * ¿La base de datos dejaría guardar cambios sobre este encargo? Espejo de las dos políticas
 * UPDATE de `engagements`, ambas con `engagement.update`:
 *   - "engagements write update": alcance `firm`, o ser Gerente/Socio (`is_engagement_team_member`,
 *     que solo mira manager_id/partner_id — Encargado, SQR y especialistas NO editan);
 *   - "engagements creator update": haber creado el encargo.
 * 1110-220 plan_v3 (N10): "engagements hr administrative update" se retiró — Talento Humano ve todos
 * los administrativos pero cada uno edita solo lo que creó o gerencia.
 * Y, con AND, la RESTRICTIVE "administrative write update" (1110-220 plan_v3): en no-Cliente solo
 * admin, Talento Humano y el Socio (`canWriteAdministrativeWork`).
 * Sin staff resuelto no se puede comprobar nada por asignación: solo lectura (fail-closed).
 */
export function canEditEngagement({ can, scope, roleKey, myStaffId, engagement }: EngagementEditAccessInput): boolean {
  if (!can("engagement.update")) return false;
  // 1110-220 plan_v3 (N19): el encargo de Control de Calidad lo edita solo admin.
  if (engagement.funcion === 3 && roleKey !== "admin") return false;
  // 1110-220 plan_v3 (N5): RESTRICTIVE "administrative write update" de engagements.
  if (!canWriteAdministrativeWork({ roleKey, myStaffId, engagement })) return false;
  if (scope("engagement.update") === "firm") return true;
  if (!myStaffId) return false;
  return (
    engagement.created_by_staff_id === myStaffId ||
    engagement.manager_id === myStaffId ||
    engagement.partner_id === myStaffId
  );
}

export interface WorkOrderCreateInput {
  roleKey: string | null | undefined;
  myStaffId: string | null | undefined;
  engagement: { funcion: number | null; manager_id: string | null; created_by_staff_id?: string | null };
}

/**
 * ¿Puede crear la OT de este encargo? Espejo de las políticas INSERT de `work_orders`:
 * `wo_create_by_permission` (Gerente del encargo), "wo hr analyst administrative insert" (Analista
 * de TH creador de un no-Cliente) y la RESTRICTIVE "administrative write insert" (1110-220 plan_v3).
 * Cliente: admin o el Gerente. No-Cliente: admin o el Talento Humano (Gerente o Analista) que lo creó
 * (plan_v5); el Aprobador de horas no crea, aunque sea de TH. El permiso `work_order.create` lo gatea la ruta.
 */
export function canCreateWorkOrderFor({ roleKey, myStaffId, engagement }: WorkOrderCreateInput): boolean {
  if (roleKey === "admin") return true;
  if (!myStaffId) return false;
  if (!isNonClientFuncion(engagement.funcion)) return engagement.manager_id === myStaffId;
  if (engagement.funcion === 3) return false; // N19: la OT de Control de Calidad la crea solo admin.
  if (isAdministrativeOnlyCreator(roleKey)) return engagement.created_by_staff_id === myStaffId;
  return false;
}

// ── 1116-239: vistas del listado de Encargos para Socio y Director ──────────────────────────────
// list_portfolio_engagements() ya decide QUÉ filas llegan (Director: solo donde figura como Socio,
// Gerente o SQR; Socio: su sociedad + donde figura en otra). Estas funciones solo reparten esas filas
// en pestañas; no amplían ni recortan el acceso.

export type EngagementScopeView = "mine" | "sqr" | "society";

type EngagementScopeRow = {
  partner_id: string | null;
  manager_id: string | null;
  sqr_id?: string | null;
  society_id?: string | null;
};

/**
 * "Encargos de mi sociedad": el encargo es de la sociedad de la ficha del usuario. El RPC también le
 * devuelve al Socio los de OTRA sociedad donde está asignado (bucket 2b); esos van en "Mis encargos" o
 * "Como SQR", nunca aquí. Sin sociedad resuelta, nada (fail-closed; la tabla está cargando).
 */
export function isMySocietyEngagement(row: EngagementScopeRow, mySocietyId: string | null | undefined): boolean {
  if (!mySocietyId) return false;
  return row.society_id === mySocietyId;
}

/** "Mis encargos": figura como Socio o Gerente. Ni el SQR ni el creador cuentan. */
export function isMyClientEngagement(row: EngagementScopeRow, myStaffId: string | null | undefined): boolean {
  if (!myStaffId) return false;
  return row.partner_id === myStaffId || row.manager_id === myStaffId;
}

/** "Como SQR": figura como SQR y NO como Socio ni Gerente, para que una fila nunca salga en dos pestañas. */
export function isSqrOnlyEngagement(row: EngagementScopeRow, myStaffId: string | null | undefined): boolean {
  if (!myStaffId) return false;
  return row.sqr_id === myStaffId && !isMyClientEngagement(row, myStaffId);
}

/**
 * Pestañas visibles, en orden; null = sin pestañas (lista completa del RPC).
 * Socio: Mis encargos | Como SQR (solo si tiene alguno) | Encargos de mi sociedad.
 * Director: Mis encargos | Como SQR, solo si tiene alguno como SQR; si no, sin pestañas.
 */
export function engagementScopeTabs(
  roleKey: string | null | undefined,
  hasSqrRows: boolean,
): EngagementScopeView[] | null {
  if (roleKey === "partner") return hasSqrRows ? ["mine", "sqr", "society"] : ["mine", "society"];
  if (roleKey === "director") return hasSqrRows ? ["mine", "sqr"] : null;
  return null;
}

/** Vista inicial: el Socio abre en su sociedad (lo mismo que veía antes); el Director en lo suyo. */
export function defaultEngagementScopeView(roleKey: string | null | undefined): EngagementScopeView {
  return roleKey === "partner" ? "society" : "mine";
}

/** ¿La fila entra en la vista? */
export function matchesEngagementScopeView(
  row: EngagementScopeRow,
  view: EngagementScopeView,
  myStaffId: string | null | undefined,
  mySocietyId: string | null | undefined,
): boolean {
  if (view === "society") return isMySocietyEngagement(row, mySocietyId);
  if (view === "sqr") return isSqrOnlyEngagement(row, myStaffId);
  return isMyClientEngagement(row, myStaffId);
}
