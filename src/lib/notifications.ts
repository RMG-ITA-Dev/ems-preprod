/**
 * NOTIFICACIONES — FASE 1: forma del payload de `get_my_notifications()` y funciones puras
 * para agruparlo.
 *
 * Dos formas de entrega, decididas en la matriz (`docs/matriz-notificaciones.md`, D-16):
 *
 * - **Evento** (`delivery = 'event'`): una fila por suceso, con leído/no leído. Avisa la
 *   TRANSICIÓN — "el Gerente X te rechazó la línea del encargo 1042". Llega una vez y se va.
 * - **Agregado** (`delivery = 'aggregate'`): no se persiste, se calcula al vuelo. Mide el
 *   BACKLOG — "seguís teniendo 3 timesheets revertidos". No se va hasta que lo resuelvas.
 *
 * Un mismo hecho puede tener las dos formas cuando puede apilarse. En el panel nunca aparecen
 * juntos: el evento va en "Novedades", el contador en "Pendientes".
 *
 * Este módulo es puro a propósito (sin React, sin Supabase) — mismo criterio que
 * `src/lib/engagementStatus.ts`: toda la lógica testeable sin levantar nada.
 */

import { canSeePlanning } from "@/lib/schedulerAccess";
import { computePaymentDate, todayInLaPaz } from "@/lib/workOrderPaymentPlan";

/** Módulos del catálogo. Espejo de `notification_types.module_key`. */
export type NotificationModule =
  | "auth"
  | "client"
  | "engagement"
  | "worksheet"
  | "work_order"
  | "fund_request"
  | "timesheet"
  | "timesheet_approval"
  | "tracker"
  | "scheduler";

/** Una instancia de notificación de tipo evento. */
export interface NotificationEvent {
  notification_id: string;
  type_key: string;
  module_key: NotificationModule;
  /** Clave i18n: `notifications.types.<type_key>`. */
  label_key: string;
  /** Id del objeto que la disparó (encargo, OT, solicitud…). Puede faltar. */
  entity_id: string | null;
  /** Datos para interpolar en la etiqueta. Su forma la define cada disparador. */
  payload: Record<string, unknown>;
  created_at: string;
  read_at: string | null;
}

/** Un contador, con el detalle que el backend pudo aportar. */
export interface AggregateBucket {
  count: number;
  /** Sólo lo trae `timesheet.overdue`. */
  missing_hours?: number;
  items?: Array<Record<string, unknown>>;
}

/** Lo que devuelve el RPC `get_my_notifications()`. */
export interface NotificationsPayload {
  events: NotificationEvent[];
  /** Indexado por `type_key`. Sólo trae los tipos que la matriz le concede al rol. */
  aggregates: Record<string, AggregateBucket>;
  unread_count: number;
}

export const EMPTY_PAYLOAD: NotificationsPayload = {
  events: [],
  aggregates: {},
  unread_count: 0,
};

/**
 * Normaliza lo que llega del RPC. El backend es `SECURITY DEFINER` y siempre devuelve la
 * forma completa, pero un payload a medias (RPC todavía no aplicado, error de red servido
 * desde caché) no debe reventar el panel.
 */
export function normalizePayload(raw: unknown): NotificationsPayload {
  if (!raw || typeof raw !== "object") return EMPTY_PAYLOAD;
  const p = raw as Partial<NotificationsPayload>;
  return {
    events: Array.isArray(p.events) ? p.events : [],
    aggregates:
      p.aggregates && typeof p.aggregates === "object" ? p.aggregates : {},
    unread_count: typeof p.unread_count === "number" ? p.unread_count : 0,
  };
}

/** Suma de todos los contadores activos. */
export function totalAggregateCount(
  aggregates: Record<string, AggregateBucket>,
): number {
  return Object.values(aggregates).reduce(
    (sum, bucket) => sum + (bucket?.count ?? 0),
    0,
  );
}

/**
 * Número que va sobre la campana: eventos sin leer + backlog pendiente.
 *
 * Se usa `unread_count` (que cuenta TODA la bandeja sin leer) y no `events.length`, porque
 * `get_my_notifications()` recorta los eventos a `p_limit`: con 60 sin leer y un límite de
 * 50, el badge debe decir 60, no 50.
 */
export function bellCount(payload: NotificationsPayload): number {
  return payload.unread_count + totalAggregateCount(payload.aggregates);
}

/** Eventos sin leer, más recientes primero. */
export function unreadEvents(
  events: NotificationEvent[],
): NotificationEvent[] {
  return events.filter((e) => !e.read_at);
}

/**
 * Agrupa eventos por módulo conservando el orden de llegada (el RPC ya los devuelve por
 * `created_at DESC`). Devuelve sólo los módulos con al menos un evento, para que el panel no
 * tenga que filtrar encabezados vacíos.
 */
export function groupEventsByModule(
  events: NotificationEvent[],
): Array<{ module: NotificationModule; events: NotificationEvent[] }> {
  const order: NotificationModule[] = [];
  const buckets = new Map<NotificationModule, NotificationEvent[]>();

  for (const event of events) {
    const existing = buckets.get(event.module_key);
    if (existing) {
      existing.push(event);
    } else {
      buckets.set(event.module_key, [event]);
      order.push(event.module_key);
    }
  }

  return order.map((module) => ({
    module,
    events: buckets.get(module) ?? [],
  }));
}

/** Ids de los eventos sin leer — lo que se le pasa a `mark_notifications_read()`. */
export function unreadIds(events: NotificationEvent[]): string[] {
  return unreadEvents(events).map((e) => e.notification_id);
}

/* ------------------------------------------------------------------------- *
 * Zona "Pendientes" del panel — presentación de los contadores.
 * ------------------------------------------------------------------------- */

/**
 * Secciones de la zona Pendientes. Las dos primeras vienen del packet 0601-130; el resto se
 * agrega por modulo a medida que la Fase 3 suma contadores.
 */
export type PendingSectionKey =
  | "time_control"
  | "engagement_status"
  | "fund_request"
  | "payment_plan"
  | "training"
  | "coverage"
  | "risk";

export interface AlarmSpec {
  typeKey: string;
  section: PendingSectionKey;
  /** Mejora A: a dónde lleva la fila al hacer click. */
  route: string;
  /**
   * Permiso que `App.tsx` le exige a esa ruta. Sin él, la fila NO linkea.
   *
   * No es paranoia: la matriz de notificaciones y la de permisos son independientes, y hoy
   * se contradicen en dos lugares. `wo.installment.*` va a Contabilidad y Cobranzas, que no
   * tienen `work_order.read`; `fund.*.pending` va también al Analista de Contabilidad, que
   * no tenía `fund_disbursement.read` (hoy sí lo tiene). Sin este campo, esas personas hacían click en su
   * propio contador y aterrizaban en la pantalla "Sin acceso" — peor que no poder navegar.
   */
  permission: string;
}

/**
 * Orden FIJO por criticidad (mejora D), no por contador: que las filas no salten de lugar
 * entre refrescos es más importante que ver primero la más numerosa.
 *
 * Cubre los 13 `aggregate` de la matriz — todos los que `get_my_notification_aggregates()`
 * calcula.
 */
export const PENDING_ALARMS: readonly AlarmSpec[] = [
  { typeKey: "timesheet.overdue", section: "time_control", route: "/timesheet", permission: "timesheet.read" },
  { typeKey: "timesheet.reverted", section: "time_control", route: "/timesheet", permission: "timesheet.read" },
  { typeKey: "timesheet.pending_approval", section: "time_control", route: "/timesheet", permission: "timesheet.read" },
  // D-08 (notif): horas que le toca aprobar al aprobador efectivo, contadas POR OT. Reemplaza al
  // aviso por boleta/persona: el backend manda `items = [{ engagement_code, wo_id?, count, urgent }]`.
  // `urgent` = enviada antes del miercoles de la semana pasada y aun pendiente (D-23).
  { typeKey: "approval.lines_to_approve", section: "time_control", route: "/timesheet/approvals?tab=pending", permission: "timesheet_approval.read" },
  { typeKey: "engagement.rejected_by_partner", section: "engagement_status", route: "/engagements", permission: "engagement.read" },
  { typeKey: "engagement.pending_partner_approval", section: "engagement_status", route: "/engagements", permission: "engagement.read" },
  // FASE 3.a — Fondos. Alcance `department`: son la cola de trabajo del area de
  // Contabilidad, no algo del usuario, asi que la ruta lleva a la bandeja del area.
  // Cada contador lleva a SU bandeja del modulo de desembolsos, no a la primera pestania:
  // aprobado_gerente -> to_disburse, listas para liquidar -> ready_to_settle, en_liquidacion
  // (pago/cobro pendiente) -> in_settlement (mapeo de FundRequestDisbursements.tsx).
  { typeKey: "fund.disbursement.pending", section: "fund_request", route: "/fund-requests/disbursements?tab=to_disburse", permission: "fund_disbursement.read" },
  // D-08/D-51: gastos que el gerente registrado tiene por aprobar, por OT. La cola donde se
  // aprueban es la pantalla de Aprobaciones de fondos.
  { typeKey: "fund.expense.approval_pending", section: "fund_request", route: "/fund-requests/approvals?tab=expenses", permission: "fund_approval.read" },
  { typeKey: "fund.expense.review_pending", section: "fund_request", route: "/fund-requests/disbursements?tab=expenses_review", permission: "fund_disbursement.read" },
  { typeKey: "fund.settlement.pending", section: "fund_request", route: "/fund-requests/disbursements?tab=ready_to_settle", permission: "fund_disbursement.read" },
  { typeKey: "fund.request.closure_pending", section: "fund_request", route: "/fund-requests/disbursements?tab=in_settlement", permission: "fund_disbursement.read" },
  // FASE 3.b — cuotas del plan de pagos. No se solapan: "por vencer" cuenta de hoy al
  // domingo, "vencida" cuenta lo anterior a hoy. La vencida va primero por criticidad.
  //
  // Este destino es el de los gerentes (solo reciben la vencida, con chips de sus OT). Gerente de
  // Contabilidad y Cobranzas van a la pantalla de Cobranzas ya filtrada: ver collectionsAlarmRoute().
  { typeKey: "wo.installment.overdue", section: "payment_plan", route: "/work-orders", permission: "work_order.read" },
  { typeKey: "wo.installment.due_this_week", section: "payment_plan", route: "/work-orders", permission: "work_order.read" },
  // FASE 3.d — capacitacion. Va ultimo: es la cola de UN area (ADM y Talento Humano), no
  // algo del usuario, y no compite en criticidad con lo propio.
  //
  // El enlace exige el permiso CON ALCANCE FIRM, no solo el permiso (D-42). El contador
  // cuenta la capacitacion de toda la firma, y `/timesheet/approvals` muestra lo que el
  // usuario aprueba: si los dos alcances no coinciden, el numero de la campana promete mas
  // de lo que la pantalla entrega.
  //
  //   - admin / senior_partner tienen `timesheet_approval.read` con alcance `firm`, que es
  //     lo que abre las policies "Firm-wide read periods"/"Firm-wide read line approvals".
  //     Para ellos la pantalla si muestra lo que el contador cuenta: linkean.
  //   - hr_manager tiene el permiso con alcance `assigned_engagements` (0817-180): el enlace
  //     lo dejaria entrar, pero a una pantalla con menos filas que el numero. No linkea.
  //   - hr_analyst no tiene el permiso (0817-180 deja fuera a los `*_analyst`). No linkea.
  //
  // Talento Humano ve el contador igual —el backlog existe y es suyo—, solo que sin enlace
  // hasta que exista la pantalla de aprobacion de capacitacion. Ese es el permiso que de
  // verdad le calza, `timesheet_admin_training_approval.manage` (alcance `department`, que
  // ambos ya tienen), y que hoy no consume ninguna pantalla.
  { typeKey: "approval.training_pending", section: "training", route: "/timesheet/approvals", permission: "timesheet_approval.firm_read" },
  // FASE 3.h — cobertura. El destino es el Scheduler, que es donde se asigna gente, y no la
  // pantalla de gaps (que muestra otra cosa: los 4 gaps analiticos de la edge function).
  //
  // `scheduler.view` no es un permiso del catalogo RBAC: es un pseudo-permiso que el panel
  // resuelve como "el modulo esta habilitado Y el usuario puede ver encargos". Con
  // VITE_SCHEDULER_ENABLED apagado la ruta /scheduler no existe en App.tsx, asi que la fila
  // se pinta sin enlace en vez de mandar a un 404.
  //
  // O5 + §19 A6/A7 (notif): el contador cuenta OT con posiciones sin cubrir y trae `items` para los tres alcances
  // (el panel pinta hasta 5 chips y un "+N mas"). Cada chip enlaza a `/engagements/<id>#asignaciones` (la ficha baja a
  // esa seccion); la cabecera de la fila va al listado `/engagements`. Por eso el permiso es `engagement.read` y ya
  // no el sintetico `scheduler.view`.
  { typeKey: "scheduler.coverage_gap", section: "coverage", route: "/engagements", permission: "engagement.read" },
  // D-66 (notif): OT que Riesgos tiene por revisar (supervisor: paso 1; socio de Riesgos: paso 2).
  // Lleva a la bandeja de Riesgos, no a la OT: el permiso es el de la propia ruta /risks.
  { typeKey: "wo.risk.review_pending", section: "risk", route: "/risks", permission: "work_order.risk.read" },
];

/**
 * Permiso sintetico del contador de cobertura. Vive aca —y no en el panel— para que el
 * predicado sea testeable sin render.
 *
 * Pregunta por el ROL y no por un permiso, aunque todo el resto de esta tabla rutee por permiso:
 * el Scheduler no tiene permisos `scheduler.*` en el catalogo RBAC, su acceso lo decide
 * `canSeePlanning()` sobre `role_key` (ver el encabezado de schedulerAccess.ts, que explica por
 * que quedo asi). Reusar ese predicado es la unica forma de que el enlace coincida con la puerta.
 *
 * Antes aproximaba con `can("engagement.read")` —"puede ver encargos"— y fallaba en las DOS
 * direcciones, porque los tres conjuntos no coinciden:
 *
 *   * `sqr`, `ita_manager` y `tax_manager` reciben el contador y tienen `engagement.read`, pero
 *     NO estan en SCHEDULER_PLANNING_ROLES: el enlace se pintaba y `/scheduler` —que no tiene
 *     guard de ruta, el gate esta adentro— les mostraba el estado de sin acceso.
 *   * `senior` SI puede entrar al Scheduler y NO tiene `engagement.read` (tiene
 *     `dashboard.engagement.read`, que es otro permiso): se le ocultaba un enlace que abria bien.
 */
export function canOpenScheduler(
  schedulerEnabled: boolean,
  roleKey: string | null | undefined,
): boolean {
  return schedulerEnabled && canSeePlanning(roleKey);
}

/**
 * Permiso sintetico del contador de capacitacion (D-42).
 *
 * No alcanza con TENER `timesheet_approval.read`: hace falta tenerlo con alcance `firm`, que
 * es el unico que abre las policies firmwide de `timesheet_periods`/`timesheet_line_approvals`
 * (cero_05). Con `assigned_engagements` la pantalla muestra solo los encargos del usuario,
 * mientras el contador cuenta toda la firma, y el enlace termina desmintiendo al numero.
 */
export function canOpenTrainingApprovals(
  scope: (permission: string) => string | null,
): boolean {
  return scope("timesheet_approval.read") === "firm";
}

/** Permiso sintetico de la pantalla de Cobranzas: la puerta es por rol (`canDoCollections`), no por la matriz. */
export const COLLECTIONS_VIEW = "collections.view";

/**
 * A donde va un contador de cuotas para quien entra a Cobranzas: las mismas filas que el contador sumo.
 *   - vencidas: la pestaña "En mora" usa la misma regla (wo_installment_calendar_state = 'overdue').
 *   - por vencer: "Por cobrar" (facturadas sin mora) de hoy al domingo, en fecha de La Paz como fund_today().
 */
export function collectionsAlarmRoute(typeKey: string, today: string = todayInLaPaz()): string | null {
  if (typeKey === "wo.installment.overdue") return "/collections?tab=en_mora";
  if (typeKey !== "wo.installment.due_this_week") return null;
  const daysToSunday = (7 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7;
  return `/collections?tab=por_cobrar&desde=${today}&hasta=${computePaymentDate(today, daysToSunday)}`;
}

export interface PendingAlarm extends Omit<AlarmSpec, "route"> {
  count: number;
  /** `null` cuando el usuario no tiene el permiso de la ruta: la fila se pinta sin enlace. */
  route: string | null;
  /** Sólo `timesheet.overdue`. Mejora B: se muestra junto al contador. */
  missingHours?: number;
  items: Array<Record<string, unknown>>;
}

export interface PendingSection {
  section: PendingSectionKey;
  /** Mejora E: subtotal en el encabezado. */
  total: number;
  alarms: PendingAlarm[];
}

/**
 * Arma la zona "Pendientes".
 *
 * Decisión de UX (2026-09-08): las alarmas en cero **no se muestran**, y una sección sin
 * alarmas activas desaparece entera. La campana se escanea en un segundo; cada fila en `(0)`
 * empuja hacia abajo lo que sí importa. El packet pide "un contador por cada alarma", nunca
 * que las vacías se pinten.
 *
 * El gateo por rol ya viene resuelto del backend: `aggregates` sólo trae los tipos que la
 * matriz le concede al usuario. Si a alguien no le corresponde la sección, sus claves no
 * llegan y la sección no se arma.
 */
export function buildPendingSections(
  aggregates: Record<string, AggregateBucket>,
  can?: (permission: string) => boolean,
  /**
   * 1110-220: listado de encargos al que lleva "Estado de encargos generados" cuando hay varios. Quien no tiene el menú
   * Encargos (Talento Humano, Contabilidad, Secretaría) va a Encargos Administrativos; sin este dato, a /engagements.
   */
  engagementListRoute: string = "/engagements",
): PendingSection[] {
  const sections: PendingSection[] = [];

  for (const spec of PENDING_ALARMS) {
    const bucket = aggregates[spec.typeKey];
    const count = bucket?.count ?? 0;
    if (count <= 0) continue;

    const items = Array.isArray(bucket?.items) ? bucket.items : [];
    // 1110-220: "Estado de encargos generados" con UN solo encargo lleva directo a ese encargo; con varios, al listado
    // que corresponde a quien mira (Encargos o Encargos Administrativos).
    let route = spec.route;
    if (spec.section === "engagement_status" || spec.section === "coverage") {
      const single = items.length === 1 ? (items[0] as { engagement_id?: unknown }).engagement_id : null;
      // Cobertura: la ficha abre en la seccion de asignaciones, que es donde se cubre la posicion.
      const hash = spec.section === "coverage" ? COVERAGE_ASSIGNMENTS_HASH : "";
      route = typeof single === "string" && single ? `/engagements/${single}${hash}` : engagementListRoute;
    }
    let permission = spec.permission;
    const collectionsRoute = can?.(COLLECTIONS_VIEW) ? collectionsAlarmRoute(spec.typeKey) : null;
    if (collectionsRoute) {
      route = collectionsRoute;
      permission = COLLECTIONS_VIEW;
    }
    const alarm: PendingAlarm = {
      ...spec,
      permission,
      // El contador se muestra igual —el backlog existe y es suyo—, pero sin enlace si la
      // pantalla destino le está vedada. Sin `can` (tests, render sin sesión) se linkea todo.
      route: !can || can(permission) ? route : null,
      count,
      items,
    };
    if (typeof bucket?.missing_hours === "number" && bucket.missing_hours > 0) {
      alarm.missingHours = bucket.missing_hours;
    }

    const existing = sections.find((s) => s.section === spec.section);
    if (existing) {
      existing.alarms.push(alarm);
      existing.total += count;
    } else {
      sections.push({ section: spec.section, total: count, alarms: [alarm] });
    }
  }

  return sections;
}

/**
 * Los COT que la alarma `timesheet.pending_approval` reporta, ya aplanados y sin repetir
 * (mejora C: se pintan como chips). El backend ya devuelve `DISTINCT` por período; esto
 * deduplica entre períodos, porque el mismo encargo puede estar pendiente en dos semanas.
 */
export function pendingApprovalCots(alarm: PendingAlarm): string[] {
  const seen = new Set<string>();
  for (const item of alarm.items) {
    const cots = (item as { cots?: unknown }).cots;
    if (!Array.isArray(cots)) continue;
    for (const cot of cots) {
      if (typeof cot === "string" && cot) seen.add(cot);
    }
  }
  return [...seen];
}

/**
 * Ancla de la seccion de asignaciones dentro de la ficha del encargo (`EngagementForm`). Los avisos de
 * cobertura la usan para abrir la ficha ya posicionada donde se cubren las posiciones.
 */
export const COVERAGE_ASSIGNMENTS_HASH = "#asignaciones";

/** Cuantos chips de OT pinta "Posiciones por cubrir": el admin puede tener decenas; el resto va como "+N". */
export const COVERAGE_CHIP_LIMIT = 5;

/** Una fila de un contador por OT (D-08): el código del encargo, cuántos pendientes y si urge. */
export interface AlarmOtItem {
  code: string;
  woId: string | null;
  /** Solo los contadores que traen `engagement_id` en el item (cobertura, lineas por aprobar). */
  engagementId: string | null;
  count: number;
  urgent: boolean;
}

/**
 * Destino del chip de una OT en "Posiciones por cubrir": la seccion de asignaciones de ese encargo.
 * `null` si el item no trae encargo (el chip queda como texto dentro de la fila).
 */
export function coverageChipRoute(item: AlarmOtItem): string | null {
  return item.engagementId ? `/engagements/${item.engagementId}${COVERAGE_ASSIGNMENTS_HASH}` : null;
}

/**
 * Los contadores por OT de `approval.lines_to_approve`, `fund.expense.approval_pending` y
 * `wo.risk.review_pending`: `items = [{ engagement_code, wo_id?, count, urgent }]`. Tolera
 * `items` ausente o mal formado (RPC a medias) devolviendo `[]`; las filas sin código o con
 * `count` no positivo se omiten, y las urgentes van primero (D-07: urgencia por antigüedad).
 */
export function alarmOtItems(alarm: PendingAlarm): AlarmOtItem[] {
  const out: AlarmOtItem[] = [];
  for (const item of alarm.items) {
    const row = item as {
      engagement_code?: unknown;
      engagement_id?: unknown;
      wo_id?: unknown;
      count?: unknown;
      urgent?: unknown;
    };
    const count = typeof row.count === "number" ? row.count : 0;
    if (typeof row.engagement_code !== "string" || !row.engagement_code || count <= 0) continue;
    out.push({
      code: row.engagement_code,
      woId: typeof row.wo_id === "string" && row.wo_id ? row.wo_id : null,
      engagementId: typeof row.engagement_id === "string" && row.engagement_id ? row.engagement_id : null,
      count,
      urgent: row.urgent === true,
    });
  }
  // Orden estable: las urgentes primero, el resto conserva el orden del backend.
  return [...out.filter((i) => i.urgent), ...out.filter((i) => !i.urgent)];
}

/** ¿Alguna fila del contador es urgente? (marca de la fila completa). */
export function alarmHasUrgent(alarm: PendingAlarm): boolean {
  return alarmOtItems(alarm).some((i) => i.urgent);
}

/** Encargos que la alarma reporta, para linkear cada uno a su detalle (mejora A/C). */
export function alarmEngagements(
  alarm: PendingAlarm,
): Array<{ id: string; code: string }> {
  const out: Array<{ id: string; code: string }> = [];
  for (const item of alarm.items) {
    const row = item as { engagement_id?: unknown; engagement_code?: unknown };
    if (typeof row.engagement_id === "string" && row.engagement_id) {
      out.push({
        id: row.engagement_id,
        code:
          typeof row.engagement_code === "string" && row.engagement_code
            ? row.engagement_code
            : "—",
      });
    }
  }
  return out;
}

/**
 * Chips de encargo que de verdad hay que pintar (O4, notif): los de `alarmEngagements` MENOS
 * los encargos cuyo codigo ya sale como ficha `codigo · N` en `alarmOtItems`. Un item que trae
 * `engagement_id` y tambien `count` (p. ej. `approval.lines_to_approve`) se pintaba dos veces:
 * `2027.111.027 · 2` y `2027.111.027`.
 */
export function alarmEngagementChips(
  alarm: PendingAlarm,
): Array<{ id: string; code: string }> {
  const counted = new Set(alarmOtItems(alarm).map((i) => i.code));
  return alarmEngagements(alarm).filter((e) => !counted.has(e.code));
}

/* ------------------------------------------------------------------------- *
 * Feed legacy (vw_staffing_alerts) — que se descarta al verlo y que no.
 * ------------------------------------------------------------------------- */

/**
 * Tipos del feed legacy que el catalogo nuevo YA emite, y que por lo tanto no deben pintarse
 * dos veces. Se descartan siempre, vistos o no.
 *
 * `engagement_created` lo cubre `engagement.created` desde la Fase 3.c; `new_user_registered`
 * lo cubre `auth.user.registered` desde la 3.e. Los dos que quedan en la vista
 * (`work_order_pending_approval`, `timesheet_pending_approval`) se DERIVAN DE ESTADO VIVO:
 * existen mientras la OT siga en `Pending_Approval` o queden lineas sin aprobar, asi que no
 * se descartan por "vistos" — eso esconderia trabajo que sigue pendiente.
 *
 * Es el mismo eje que separa `event` de `aggregate` en el catalogo nuevo: informativa = una
 * transicion que se lee una vez; estado vivo = un backlog que persiste hasta resolverse. El
 * feed legacy mezcla las dos porque nacio antes de esa distincion, y se vacia a medida que
 * cada fila gana su emisor.
 */
export const SUPERSEDED_LEGACY_ALERTS: readonly string[] = [
  "engagement_created",
  "new_user_registered",
];

/** Forma minima que necesita el filtro; la vista trae mas columnas. */
export interface LegacyAlertLike {
  alert_type?: string | null;
  seen_at?: string | null;
}

/**
 * Las alertas legacy que siguen mereciendo un lugar en el panel: las que ningun disparador
 * del catalogo emite todavia. `seen_at` no entra en la decision — las que sobreviven son
 * accionables y siguen pendientes, asi que ocultarlas por vistas seria enganoso; el "visto"
 * solo baja el badge.
 */
export function visibleLegacyAlerts<T extends LegacyAlertLike>(
  alerts: T[],
): T[] {
  return alerts.filter(
    (a) => !SUPERSEDED_LEGACY_ALERTS.includes(a.alert_type ?? ""),
  );
}

/**
 * ¿La alerta legacy "WO pendiente de aprobacion" repite un aviso nuevo que el Socio ya tiene en pantalla?
 *
 * "OT enviada a tu aprobacion" (`wo.submitted_partner`, con el codigo del encargo) y la alerta legacy llevan a la misma
 * OT: eran dos filas para un mismo hecho. Mientras el aviso nuevo siga en la campana se oculta la legacy; si el Socio
 * descarta el aviso y la OT sigue pendiente, la legacy vuelve a aparecer (es el recordatorio persistente). El cruce es por
 * `entity_id`, que en ambas es el `wo_id`.
 */
export function isLegacyWoPendingDuplicated(
  alert: { alert_type?: unknown; entity_id?: unknown },
  events: Array<Pick<NotificationEvent, "type_key" | "entity_id">>,
): boolean {
  if (alert.alert_type !== "work_order_pending_approval") return false;
  const id = typeof alert.entity_id === "string" ? alert.entity_id : "";
  if (!id) return false;
  return events.some((e) => e.type_key === "wo.submitted_partner" && e.entity_id === id);
}

/**
 * Parametros con los que se interpola el texto de un evento en la campana.
 *
 * El payload viaja tal como lo escribio el servidor (fechas ISO, cargo en espanol, que es el idioma del correo), asi
 * que aqui se adapta a quien lo mira: toda `*_date` ISO pasa a DD/MM/YYYY (reordenando el texto, sin construir un
 * `Date` que desplace el dia por la zona horaria) y, si el payload trae `role_code`, el cargo se traduce con
 * `notifications.roles.<code>`; sin codigo se conserva `role_label`.
 */
export function notificationLabelParams(
  payload: Record<string, unknown> | null | undefined,
  t: (key: string) => string,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(payload ?? {}) };
  for (const [key, value] of Object.entries(out)) {
    if (!key.endsWith("_date") || typeof value !== "string") continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (m) out[key] = `${m[3]}/${m[2]}/${m[1]}`;
  }
  const code = out.role_code;
  if (typeof code === "string" && code) {
    const key = `notifications.roles.${code}`;
    const label = t(key);
    if (label && label !== key) out.role_label = label;
  }
  return out;
}

/**
 * Clave i18n del texto de un evento. Casi siempre es `label_key`; la nota de un plan de pagos entero (sin cuota) usa
 * `<label_key>_plan` porque no tiene numero de cuota que interpolar ("Nota nueva en la cuota {{installment_number}}"
 * salia con la llave sin resolver).
 */
export function notificationLabelKey(
  event: Pick<NotificationEvent, "type_key" | "label_key" | "payload">,
): string {
  if (event.type_key === "wo.installment.note_added") {
    const n = event.payload?.installment_number;
    if (n === undefined || n === null || n === "") return `${event.label_key}_plan`;
  }
  // D-56b: los gastos enviados a aprobación salen agrupados por solicitud y llevan `n`. Las filas anteriores (un gasto,
  // con monto y sin `n`) conservan su texto.
  if (event.type_key === "fund.expense.submitted_for_approval"
      && event.payload?.n !== undefined && event.payload?.n !== null) {
    return `${event.label_key}_batch`;
  }
  // M7b: el aviso de cuota próxima también sale si ya estaba confirmada; ese texto no pide confirmar de nuevo.
  if (event.type_key === "wo.installment.confirmation_pending" && event.payload?.context === "confirmed") {
    return `${event.label_key}_confirmed`;
  }
  // Fondos: recordatorio de plazo o vencimiento de una solicitud sin ningún gasto registrado. No trae
  // `expense_count`, así que el texto normal saldría con la llave sin resolver.
  if ((event.type_key === "fund.expense.deadline_reminder" || event.type_key === "fund.expense.expired")
      && event.payload?.context === "no_expenses") {
    return `${event.label_key}_no_expenses`;
  }
  // Solicitud de Facturación: el reenvío (versión 2 en adelante) tiene su propio texto.
  if (event.type_key === "wo.billing_request.sent" && event.payload?.context === "resent") {
    return `${event.label_key}_resent`;
  }
  // Cuota facturada, cobrada o facturada sin solicitud del gerente (docs/plan-facturar-sin-solicitud.md):
  // cada contexto tiene su texto. Sin contexto (filas viejas) queda el genérico "cambió de estado".
  if (event.type_key === "wo.installment.billed") {
    const context = event.payload?.context;
    if (context === "invoiced" || context === "completed" || context === "invoiced_without_request") {
      return `${event.label_key}_${context}`;
    }
  }
  return event.label_key;
}

/**
 * A donde lleva una fila del feed legacy al hacer click, o `null` si no navega (tipo sin destino
 * o sin permiso sobre la pantalla). Misma regla que `notificationRoute`: sin destino se pinta
 * como texto, que es preferible a un "Sin acceso".
 *
 *   - `work_order_pending_approval`: entity_id = wo_id -> la OT, donde el Socio firma.
 *   - `timesheet_pending_approval`: entity_id = approval_id, que no es parametro de ninguna ruta
 *     (la vista no expone period_id) -> la bandeja de pendientes de Aprobaciones.
 *
 * Antes de 2026-12-02 estas filas no navegaban: la campana avisaba "OT pendiente" y no habia
 * forma de llegar a la OT desde ahi.
 */
export function legacyAlertRoute(
  alert: { alert_type?: unknown; entity_id?: unknown },
  can: (permission: string) => boolean,
): string | null {
  const id = typeof alert.entity_id === "string" ? alert.entity_id : "";
  switch (alert.alert_type) {
    case "work_order_pending_approval":
      return id && can("work_order.read") ? `/work-orders/${id}` : null;
    case "timesheet_pending_approval":
      return can("timesheet_approval.read") ? "/timesheet/approvals?tab=pending" : null;
    default:
      return null;
  }
}

/* ------------------------------------------------------------------------- *
 * Presentacion de eventos: estado como badge, y destino al hacer click.
 * ------------------------------------------------------------------------- */

/** Tono visual de un estado. El mapeo a clases vive en el panel, no aca. */
export type NotificationStateTone =
  | "success"
  | "warning"
  | "destructive"
  | "neutral";

/**
 * Estados conocidos -> tono. Explicito y no por palabra clave: un `IF texto CONTIENE 'aprob'`
 * parece general hasta que aparece un "no aprobado". Cada modulo de la Fase 3 agrega los
 * suyos aca; lo desconocido cae a `neutral` en vez de pintarse mal.
 */
const STATE_TONES: Record<string, NotificationStateTone> = {
  // Solicitudes de Fondos
  aprobado_gerente: "success",
  cerrado: "success",
  fondos_entregados: "success",
  observado: "warning",
  pendiente_aprobacion: "warning",
  en_liquidacion: "warning",
  rechazado: "destructive",
  cancelado: "destructive",
  // Ordenes de Trabajo (Fase 3.b)
  Approved: "success",
  Emergency_Approved: "success",
  Pending_Approval: "warning",
  Draft: "neutral",
  Rejected: "destructive",
  // Cuotas del plan de pagos. 'Pending' lo comparten la cuota sin facturar y la pista de
  // Riesgos sin veredicto: en los dos casos es "todavia nadie la toco", asi que neutral.
  Pending: "neutral",
  Invoiced: "warning",
  Completed: "success",
  Overdue: "destructive",
};

export function notificationStateTone(state: string): NotificationStateTone {
  return STATE_TONES[state] ?? "neutral";
}

/**
 * El estado que un evento quiere mostrar como badge, si trae alguno.
 *
 * Se buscan tres nombres porque cada modulo nombra distinto lo mismo: `decision` es lo que
 * emite Fondos, `status`/`state` es lo natural en los demas. Un solo lugar para no repetir
 * el criterio en cada disparador.
 */
export function notificationState(event: NotificationEvent): string | null {
  const p = event.payload ?? {};
  for (const key of ["decision", "status", "state"]) {
    const raw = p[key];
    if (typeof raw === "string" && raw) return raw;
  }
  return null;
}

/** Permiso que exige la ruta destino de cada modulo, segun `App.tsx`. */
const MODULE_ROUTE_PERMISSION: Partial<Record<NotificationModule, string>> = {
  fund_request: "fund_request.read",
  work_order: "work_order.read",
  engagement: "engagement.read",
  worksheet: "worksheet.read",
  // El destino de estos tres es la pantalla del PROPIO usuario (su hoja de tiempo, su
  // cronometro), no una bandeja de otros: por eso `timesheet.read` / `time_entry.read`, que
  // los 17 roles que reportan horas tienen con alcance `own`.
  timesheet: "timesheet.read",
  timesheet_approval: "timesheet.read",
  tracker: "time_entry.read",
  client: "client.read",
  // FASE 3.e. El modulo `auth` cubre cuentas Y personal, y las dos mitades terminan en la
  // misma pantalla: la ficha de staff.
  auth: "staff.read",
};

/**
 * Token de sistema para la nota de cierre en cascada de `execute_timesheet_reversal` (review
 * iteración 4, hallazgo #5): antes la RPC guardaba/enviaba una oración fija en español
 * (`v_cascade_note`) como si fuera una nota escrita por una persona, así que un destinatario
 * en inglés la veía sin traducir en su notificación y en "Mis solicitudes". Ahora la RPC
 * guarda/envía este token neutro, y el frontend lo traduce con `approval.reversalCascadeNote`
 * en cada lugar donde se muestre (a diferencia de un motivo/nota real de una persona, que sí
 * queda en el idioma en que se escribió, por diseño).
 */
export const REVERSAL_CASCADE_NOTE_TOKEN = "SYSTEM_CASCADE_WEEK_STALE";

/**
 * Tipos que se apartan del permiso de su modulo, porque su destino es otra pantalla.
 *
 * Los dos eventos de envio AJENO del modulo Timesheets llevan al detalle de aprobacion
 * (`/timesheet/approvals/:periodId`), que exige `timesheet_approval.read` — un permiso que
 * NO tienen los seniors, semis ni asistentes. Sin esta excepcion, el modulo entero se
 * gatearia por `timesheet.read` y esas personas terminarian en "Sin acceso" si algun dia la
 * matriz les concede uno de estos dos tipos.
 */
const TYPE_ROUTE_PERMISSION: Record<string, string> = {
  "timesheet.weekly_submitted": "timesheet_approval.read",
  "timesheet.team_submitted_for_approval": "timesheet_approval.read",
  // 0923-209: los dos avisos sobre una solicitud/ejecución AJENA van a la cola de
  // reversiones de /timesheet/approvals -- igual que los dos de envío de arriba.
  // approval.reversal_rejected NO entra acá: una solicitud SEMANA apunta a la boleta PROPIA
  // del solicitante y cae al default del módulo (timesheet.read); una ENCARGO se resuelve
  // por alcance en notificationRoute (review iteración 12, hallazgo #2).
  "approval.reversal_requested": "timesheet_approval.read",
  "approval.reversal_executed": "timesheet_approval.read",
  // Calendario de gastos (Fase 3.9): el recordatorio de revisión va a la bandeja de Contabilidad.
  "fund.expense.review_reminder": "fund_disbursement.read",
  // D-56: el aviso agrupado a Contabilidad lleva a la misma bandeja de revision.
  "fund.expense.batch_sent_to_review": "fund_disbursement.read",
};

/**
 * 1028-213 (D-17, AC-32): los avisos de Riesgos llevan al detalle del módulo `/risks` para quien
 * tiene `work_order.risk.read`; si no (p. ej. el gerente), a la OT, y solo si puede abrirla. Se
 * resuelven ANTES del gate de permiso del módulo porque el `risk_supervisor` ya no tiene
 * `work_order.read` y, con ese gate, quedaría sin enlace.
 * Mantener sincronizado con supabase/functions/_shared/plantillas/rutas.ts (correo).
 */
const RISK_NOTIFICATION_TYPES = new Set([
  "wo.submitted_risk",
  "wo.risk.resubmitted",
  "wo.emergency.step1_done",
  "wo.emergency.deadline_passed",
]);

/**
 * `engagement.owners.changed` trae `payload.changes = [{role, direction}]`. `true` si la persona tiene cambios y TODOS
 * son de cargos de especialista (ITA/TAX); el admin trae `changes = []` y da `false`. Espejo de
 * `soloCargosDeEspecialista` (supabase/functions/_shared/plantillas/rutas.ts).
 */
export function isSpecialistOnlyOwnersChange(payload: Record<string, unknown> | null | undefined): boolean {
  const changes = payload?.changes;
  if (!Array.isArray(changes) || changes.length === 0) return false;
  return changes.every(
    (c) => typeof c === "object" && c !== null
      && ["specialist_it", "specialist_tax"].includes(String((c as { role?: unknown }).role)),
  );
}

/** Avisos de cuota y de la Solicitud de Facturación: viven en la pestaña Plan de pagos de la OT. */
export function isPaymentPlanNotification(typeKey: string): boolean {
  return typeKey.startsWith("wo.installment.") || typeKey.startsWith("wo.billing_request.");
}

/**
 * A donde lleva un evento al hacer click, o `null` si todavia no hay destino para su modulo
 * o si el usuario no puede abrir esa pantalla.
 *
 * Los modulos se van agregando con su fase; devolver `null` hace que la fila se pinte como
 * texto en vez de como enlace, que es preferible a mandar al usuario a una ruta inventada.
 *
 * El chequeo de permiso es la otra mitad, y hace falta desde la Fase 3.c: `engagement.read`
 * NO lo tienen senior/semisenior/assistant ni sus variantes ITA/TAX, que son justamente
 * quienes reciben `engagement.finalized`, `engagement.encargado_assigned` y
 * `engagement.staffing.changed`. Sin esto, "te asignaron al encargo X" los llevaba a una
 * pantalla "Sin acceso" a pantalla completa.
 */
export function notificationRoute(
  event: NotificationEvent,
  can?: (permission: string) => boolean,
): string | null {
  // 0922-190: la version PROPIA de `engagement.staffing.changed` (context assigned/unassigned)
  // no exige ningun permiso — la RLS `ea_select_own` ya acota "Mis asignaciones" a la fila
  // propia, no la pantalla. Se resuelve ANTES del gate de permiso general de abajo porque ese
  // gate usa `engagement.read` (MODULE_ROUTE_PERMISSION), que es precisamente el permiso que
  // NO tienen senior/semisenior/assistant — los roles que reciben este aviso. La version de
  // EQUIPO (team_assigned/team_unassigned) sigue exigiendolo, via el case "engagement" de abajo.
  if (event.type_key === "engagement.staffing.changed") {
    const context = event.payload?.context;
    if (context === "assigned" || context === "unassigned") {
      return event.entity_id ? `/timesheet/assignments?engagementId=${event.entity_id}` : null;
    }
  }

  // 0923-209 (review iteración 12, hallazgo #2): el rechazo de una solicitud de alcance ENCARGO
  // lo recibe un gerente/socio que pidió revertir líneas de OTRA persona -- su hoja de tiempo
  // (/timesheet) no tiene relación. Va a "Mis solicitudes", donde ve el veredicto y la nota.
  // Exige `timesheet_approval.read`, no `timesheet.read` (un hr_manager tiene el primero y no
  // el segundo). Los avisos sin `scope` (o de alcance SEMANA) siguen al default del módulo.
  if (event.type_key === "approval.reversal_rejected" && event.payload?.scope === "engagement") {
    if (can && !can("timesheet_approval.read")) return null;
    return "/timesheet/approvals?tab=my-requests";
  }

  if (event.module_key === "work_order" && RISK_NOTIFICATION_TYPES.has(event.type_key)) {
    if (!event.entity_id) return null;
    // Sin `can` (llamadores que no gatean) se conserva el destino histórico: la OT.
    if (!can) return `/work-orders/${event.entity_id}`;
    if (can("work_order.risk.read")) return `/risks/${event.entity_id}`;
    return can("work_order.read") ? `/work-orders/${event.entity_id}` : null;
  }

  const permission =
    TYPE_ROUTE_PERMISSION[event.type_key] ??
    MODULE_ROUTE_PERMISSION[event.module_key];
  if (can && permission && !can(permission)) return null;

  switch (event.module_key) {
    case "fund_request": {
      // D-56: los avisos agrupados (n/m gastos) se emiten sobre la SOLICITUD
      // (el id va en el payload o, si falta, en entity_id) y no sobre un gasto. El de
      // Contabilidad (batch_sent_to_review) lleva a la bandeja de revision; el del solicitante, a
      // los gastos de su solicitud.
      if (event.type_key === "fund.expense.batch_sent_to_review") {
        return "/fund-requests/disbursements?tab=expenses_review";
      }
      if (event.type_key === "fund.expense.batch_approved") {
        const requestId = event.payload?.fund_request_id ?? event.entity_id;
        return typeof requestId === "string" && requestId
          ? `/fund-requests/${requestId}/expenses`
          : null;
      }
      // Los eventos de GASTO llevan fre_id en entity_id, que no es parametro de ninguna
      // ruta: el destino es la pantalla de gastos de su solicitud, cuyo id viaja en el
      // payload. Los de SOLICITUD si llevan el fund_request_id directo.
      // El consolidado se emite sobre la SOLICITUD (entity_id = fund_request_id), no sobre
      // un gasto: va al detalle, no a la pantalla de gastos.
      if (event.type_key === "fund.expenses.all_reviewed") {
        return event.entity_id ? `/fund-requests/${event.entity_id}/expenses` : null;
      }
      // Calendario de gastos (Fase 3.9): resume todas las solicitudes en revisión.
      if (event.type_key === "fund.expense.review_reminder") {
        return "/fund-requests/disbursements?tab=expenses_review";
      }
      if (event.type_key.startsWith("fund.expense.")) {
        const requestId = event.payload?.fund_request_id;
        return typeof requestId === "string" && requestId
          ? `/fund-requests/${requestId}/expenses`
          : null;
      }
      // /fund-requests/:id es la vista de revision: es a donde navega la propia pantalla
      // de aprobaciones al hacer click en una fila.
      return event.entity_id ? `/fund-requests/${event.entity_id}` : null;
    }
    case "work_order": {
      // Los de cuota (confirmed / not_confirmed / billed) y los de OT llevan wo_id en entity_id;
      // el aviso de cuota no confirmada trae ademas la fecha nueva en el payload, pero el destino
      // es el mismo: la OT. Todos los eventos del modulo llevan wo_id en entity_id, incluidos los de cuota: la
      // cuota no tiene pantalla propia, se edita en la pestania "Plan de pagos" de su OT.
      // Las pestanias no viajan por URL (WorkOrderForm las abre por estado), asi que el
      // destino es la OT y punto.
      // Facturar sin solicitud (D8): los avisos de cuota y de la solicitud abren directo la pestaña
      // Plan de pagos (`?tab=payment`, el mismo deep-link del dashboard). Sin eso el gerente y el socio
      // caían en Presupuesto. Espejo: supabase/functions/_shared/plantillas/rutas.ts.
      if (!event.entity_id) return null;
      return isPaymentPlanNotification(event.type_key)
        ? `/work-orders/${event.entity_id}?tab=payment`
        : `/work-orders/${event.entity_id}`;
    }
    case "engagement": {
      // El borrado de encargo es DURO: el trigger corre en TG_OP='DELETE' y emite el id de la
      // fila que acaba de desaparecer, asi que /engagements/:id lleva al cartel
      // `engagement.unavailable`. No hay "pantalla donde mirar que paso" — no quedo nada que
      // mirar, y el aviso ya trae el codigo y el nombre en el payload. Vale la regla de arriba:
      // sin enlace se pinta como texto, que es preferible a mandar a una ruta muerta.
      if (event.type_key === "engagement.deleted") return null;

      // La asignacion de un especialista tampoco lleva a ningun lado, y por otra razon: el
      // encargo existe, pero no esta en el portafolio del destinatario. EngagementEdit.tsx no
      // lee la tabla, lee `list_portfolio_engagements()` (BUG 0828-185) via
      // usePortfolioEngagements(), y su bucket `own_management` resuelve a ita_manager/
      // tax_manager por `manager_id`: las columnas `specialist_it_id` y `specialist_tax_id` no
      // figuran en ninguno de los 4 buckets. Sin la fila, la pantalla muestra
      // `engagement.unavailable`. (El bucket `creator` lo salva si el encargo lo creo el mismo;
      // el aviso no puede distinguirlo.)
      //
      // NO ES LA RLS: `is_assigned_to_engagement()` tiene la misma falta, pero `engagements` no
      // tiene ENABLE ROW LEVEL SECURITY hoy —drift de 20260115000154, ver
      // docs/hallazgo-rls-drift-ruta-a.md—, asi que esa policy no se evalua.
      //
      // El chequeo de permiso de arriba no lo ataja: `ita_manager` y `tax_manager` SI tienen
      // `engagement.read`; lo que les falta es la FILA. La fila de la campana queda como texto,
      // con su chip de codigo y su boton de descartar.
      if (event.type_key === "engagement.specialist_assigned") return null;

      // R14 (notif, 10/12/2026): D-62 suprime `specialist_assigned` para quien ENTRA en el mismo guardado, asi que
      // `engagement.owners.changed` es su unico aviso y con el enlace generico de abajo caeria en el mismo
      // `engagement.unavailable`. Si TODOS sus cambios son de cargos de especialista se pinta como texto; si ademas
      // cambia otro cargo se conserva el enlace. Misma salvedad del creador que arriba.
      if (event.type_key === "engagement.owners.changed" && isSpecialistOnlyOwnersChange(event.payload)) return null;

      // R17 (notif, 10/12/2026): el aviso de SOLO salida (`context: "out"`) tampoco enlaza. Quien deja el cargo de gerente
      // sale de su bucket `own_management` en `list_portfolio_engagements()` y, salvo que lo haya creado o su rol lo cubra por
      // otra via, `/engagements/<id>` le muestra `engagement.unavailable`. El correo ya lo omite (la plantilla
      // `engagement.owners.changed:out` no tiene boton): la campana se alinea. Un cambio mixto (entra a otro cargo) conserva el enlace.
      if (event.type_key === "engagement.owners.changed" && event.payload?.context === "out") return null;

      // El resto lleva engagement_id en entity_id, incluidos los team_assigned/team_unassigned
      // de staffing: la asignacion no tiene pantalla propia, se edita en el equipo del encargo.
      // (La version PROPIA, context assigned/unassigned, ya se resolvio arriba, antes del gate
      // de permiso — nunca llega a este punto.)
      return event.entity_id ? `/engagements/${event.entity_id}` : null;
    }
    case "worksheet": {
      // entity_id = el id de la hoja, que es el parametro de /worksheets/:id (WorksheetEdit).
      //
      // Hoy este case no corre: `worksheet.sent_to_quality` (D-38) sale de `activity_worksheets.status
      // = 'approved'`, y la unica via que hoy lo escribe -- la sincronizacion con las aprobaciones
      // de la OT (1028-216) -- no emite ese aviso porque no es un envio a revision. Se
      // agrega igual porque la pantalla YA existe y el permiso que exige YA esta en el
      // catalogo: dejarlo caer al `default` hacia que el dia que exista el paso, quien revisa
      // calidad viera una fila de campana que no se puede abrir.
      return event.entity_id ? `/worksheets/${event.entity_id}` : null;
    }
    case "timesheet": {
      // Dos destinos, segun de quien sea la boleta. El acuse propio va a MI hoja de tiempo
      // (`/timesheet` no toma la semana por URL: TimeSheet.tsx no lee searchParams, asi que
      // el destino es la pantalla y punto). Los dos avisos sobre la boleta de OTRO van al
      // detalle de aprobacion de ese periodo, que si lo toma por ruta.
      if (event.type_key === "timesheet.own_submit_confirmed") return "/timesheet";
      return event.entity_id
        ? `/timesheet/approvals/${event.entity_id}`
        : null;
    }
    case "timesheet_approval": {
      // 0923-209: approval.reversal_requested sólo lo recibe el admin, que siempre tiene la
      // tab "reversals" (la cola) -- entity_id es el request_id, no parametro de ruta, así
      // que el destino es fijo.
      if (event.type_key === "approval.reversal_requested") {
        return "/timesheet/approvals?tab=reversals";
      }
      // approval.reversal_executed lo reciben gerentes/socios de los encargos afectados, que
      // NO son admin -- para ellos la tab "reversals" ni siquiera existe (review iteración 1,
      // hallazgo #9: quedaban en una pantalla en blanco). "pending" es la única tab que
      // cualquier perfil con timesheet_approval.read puede ver, y es la más accionable: las
      // líneas revertidas vuelven a aparecer ahí para volver a aprobarse.
      if (event.type_key === "approval.reversal_executed") {
        return "/timesheet/approvals?tab=pending";
      }
      // El veredicto es sobre una linea MIA: el destino es mi hoja de tiempo, no la bandeja
      // de aprobaciones. `entity_id` es el approval_id, que no es parametro de ninguna ruta.
      return "/timesheet";
    }
    case "tracker": {
      // entity_id = timer_id, que es justo el parametro de /tracker/:id (TrackerEdit): el
      // cronometro que se cerro solo es lo primero que el usuario va a querer corregir.
      return event.entity_id ? `/tracker/${event.entity_id}` : null;
    }
    case "client": {
      // entity_id = client_id, que es el parametro de /clients/:id (ClientEdit).
      return event.entity_id ? `/clients/${event.entity_id}` : null;
    }
    case "auth": {
      // Se rutea por `payload.staff_id` y no por entity_id: los eventos de CUENTA
      // (registro, cambio de rol, borrado) nacen en `user_roles`, donde lo que hay es un
      // user_id. El disparador resuelve la ficha cuando existe y la deja en el payload; sin
      // ficha no hay pantalla a la que ir — es el caso del borrado de cuenta, que solo
      // ocurre cuando NO queda staff vinculado.
      const staffId = event.payload?.staff_id;
      return typeof staffId === "string" && staffId ? `/staff/${staffId}` : null;
    }
    default:
      return null;
  }
}

/**
 * Identificadores cortos que un evento puede mostrar en su segunda linea (numero de
 * solicitud, COT del encargo...). Se pintan como chips debajo del texto.
 *
 * Existe para sacar los identificadores DEL TEXTO: "Contabilidad aprobo tu gasto de BOB 40 ·
 * FR-2026-2027" no entra en el ancho del panel y parte en dos renglones, asi que cada fila
 * ocupaba el doble. El texto se queda con la accion, y la referencia baja a un chip.
 *
 * Es generico a proposito: cada modulo pone en su payload las claves que le sirven, y las que
 * esten se muestran en este orden.
 */
export function notificationMeta(event: NotificationEvent): string[] {
  const p = event.payload ?? {};
  const out: string[] = [];
  // `activity_code` lo traen los eventos de la Fase 3.d: una linea de timesheet se identifica
  // por el par encargo + actividad, y sin el codigo de actividad dos filas del mismo encargo
  // se ven idénticas en el panel.
  //
  // `skill_name` (3.e) no es un codigo sino texto libre; entra igual porque cumple la misma
  // funcion —sacar el identificador DEL TEXTO— y el panel decide la tipografia por la forma
  // del valor, no por la clave.
  //
  // `client_name` lo traen los eventos de encargo, y va PRIMERO porque es lo que ubica al
  // encargo: el nombre se repite entre clientes. Pesa sobre todo en los avisos que no llevan a
  // ninguna pantalla —`engagement.specialist_assigned`, `engagement.deleted`—, donde el texto de
  // la fila es todo lo que el destinatario va a poder leer del hecho.
  for (const key of ["request_number", "client_name", "engagement_code", "activity_code", "cot", "skill_name"]) {
    const raw = p[key];
    if (typeof raw === "string" && raw.trim()) out.push(raw.trim());
  }
  return out;
}

/** ¿El chip es un codigo (COT, actividad, numero de solicitud) o texto libre? */
export function isCodeMeta(value: string): boolean {
  return /^[\w.\-/]+$/.test(value);
}

/**
 * El cambio de rol de un evento `auth.role.changed`, para pintarlo como badges en vez de
 * incrustarlo en el texto.
 *
 * Sin esto la fila decia "Cambio el rol de Giovanna Callizaya: semisenior -> senior" y partia
 * en dos renglones; ademas mostraba el `role_key` crudo, que es una clave interna. El panel
 * traduce cada uno con `authz.role.<role_key>`, que ya existe para los 23 roles.
 */
export function notificationRoleChange(
  event: NotificationEvent,
): { from: string | null; to: string } | null {
  if (event.type_key !== "auth.role.changed") return null;
  const p = event.payload ?? {};
  const to = p.role_key;
  if (typeof to !== "string" || !to) return null;
  const from = p.previous_role_key;
  return {
    from: typeof from === "string" && from ? from : null,
    to,
  };
}
