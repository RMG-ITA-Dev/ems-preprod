// supabase/functions/_shared/plantillas/rutas.ts

/**
 * A qué pantalla lleva el botón de cada correo.
 *
 * Espejo de `notificationRoute()` (src/lib/notifications.ts), acotado a los tipos que salen por
 * correo. No se importa aquel: vive en el bundle del navegador, y esto corre en Deno.
 *
 * Que sean dos copias es deliberado pero no gratis: si una ruta cambia en la app, este archivo
 * queda apuntando a una pantalla que ya no existe. El correo seguiría saliendo y el enlace daría
 * 404, que es peor que no tener enlace. Cuando se toque una ruta de la app, se toca acá.
 */

export type DatosRuta = {
  typeKey: string;
  entityId?: string | null;
  payload?: Record<string, unknown> | null;
};

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() ? valor.trim() : null;
}

const CARGOS_DE_ESPECIALISTA = ["specialist_it", "specialist_tax"];

/**
 * `engagement.owners.changed` trae `payload.changes = [{role, direction}]`: true si la persona tiene cambios y TODOS
 * son de cargos de especialista (ITA/TAX). El admin recibe `changes = []` y devuelve false. Espejo de
 * `isSpecialistOnlyOwnersChange` (src/lib/notifications.ts).
 */
function soloCargosDeEspecialista(changes: unknown): boolean {
  if (!Array.isArray(changes) || changes.length === 0) return false;
  return changes.every(
    (c) => typeof c === "object" && c !== null
      && CARGOS_DE_ESPECIALISTA.includes(String((c as { role?: unknown }).role)),
  );
}

/**
 * Devuelve la ruta relativa, o null si no hay a dónde ir.
 *
 * Sin ruta el correo igual se manda —el hecho vale por sí mismo—, pero SIN BOTÓN: hasta
 * 2026-09-16 el null se convertía en el origen pelado (`urlAbsoluta`) y el mensaje salía con
 * "Ver encargo" apuntando a la portada, que es la misma mentira que un enlace roto. Lo decide
 * `renderizarCorreoNotificacion`, y `layout.ts` omite el botón cuando no hay enlace.
 */
export function rutaDeNotificacion(datos: DatosRuta): string | null {
  const { typeKey } = datos;
  const entidad = texto(datos.entityId);
  const payload = datos.payload ?? {};

  // PRIMERO, y antes que cualquier destino: el destinatario no puede abrir esa pantalla. Lo
  // decide `notify_staff` al encolar, que es el único momento en que se sabe de quién es el
  // correo — acá no hay sesión contra la cual chequear permisos. Sin esto el botón llevaba a
  // "Sin acceso" a pantalla completa: risk_partner y risk_supervisor en los avisos de riesgo,
  // senior y collections_analyst en los de plan de pagos. Ver `notif_permiso_de_ruta` en la
  // migración del catálogo.
  //
  // Cobranzas Fase 2 (2026-10-15): `collections_analyst` y los dos roles contables ya NO caen
  // acá en los avisos de plan de pagos — el Carril B / etapa B3p les dio `work_order.read`, que
  // es justo el permiso que `notif_permiso_de_ruta` exige para el módulo `work_order`, así que
  // ahora reciben el botón. El caso de `senior` sigue vigente.
  if (payload.sin_ruta === true) return null;

  // El recordatorio de revisión resume TODAS las solicitudes en revisión: va a la bandeja de
  // Contabilidad, no a una solicitud (calendario de gastos, Fase 3.9).
  if (typeKey === "fund.expense.review_reminder") {
    return "/fund-requests/disbursements?tab=expenses_review";
  }

  // Los eventos de GASTO llevan fre_id en entity_id, que no es parámetro de ninguna ruta: el
  // destino es la pantalla de gastos de su solicitud, cuyo id viaja en el payload.
  if (typeKey.startsWith("fund.expense.")) {
    const solicitud = texto(payload.fund_request_id);
    return solicitud ? `/fund-requests/${solicitud}/expenses` : null;
  }

  // El consolidado se emite sobre la SOLICITUD, no sobre un gasto.
  if (typeKey === "fund.expenses.all_reviewed") {
    return entidad ? `/fund-requests/${entidad}/expenses` : null;
  }

  if (typeKey.startsWith("fund.")) {
    return entidad ? `/fund-requests/${entidad}` : null;
  }

  // Todos los eventos del módulo llevan wo_id en entity_id, incluidos los de cuota: la cuota no
  // tiene pantalla propia, se edita en la pestaña "Plan de pagos" de su orden.
  //
  // 1028-213 (D-17, AC-32): los avisos de Riesgos de la OT (incluido el del paso 1 de emergencia, que recibe quien debe firmar el paso 2) van a /risks/:woId cuando `notify_staff`
  // marcó `payload.ruta = 'risks'` (el destinatario tiene work_order.risk.read). Espejo de
  // `notificationRoute` (src/lib/notifications.ts): si una ruta cambia en la app, se toca acá.
  if (
    (typeKey === "wo.submitted_risk" || typeKey === "wo.risk.resubmitted" ||
      typeKey === "wo.emergency.step1_done" || typeKey === "wo.emergency.deadline_passed") &&
    payload.ruta === "risks"
  ) {
    return entidad ? `/risks/${entidad}` : null;
  }

  // Facturar sin solicitud (D8): los avisos de cuota y de la Solicitud de Facturación abren la pestaña
  // Plan de pagos (`?tab=payment`). Espejo de `isPaymentPlanNotification` (src/lib/notifications.ts).
  if (typeKey.startsWith("wo.installment.") || typeKey.startsWith("wo.billing_request.")) {
    return entidad ? `/work-orders/${entidad}?tab=payment` : null;
  }

  if (typeKey.startsWith("wo.")) {
    return entidad ? `/work-orders/${entidad}` : null;
  }

  // El borrado de encargo es DURO: el trigger emite el id de una fila que ya no existe, así que
  // la pantalla de detalle sólo puede mostrar el cartel de "no disponible". Esto no lo cubre el
  // `sin_ruta` de arriba —el admin SÍ tiene `engagement.read`—, y no es lo mismo: allá la
  // pantalla existe y le queda cerrada, acá directamente no hay pantalla.
  if (typeKey === "engagement.deleted") return null;

  // La asignación de un especialista tampoco tiene a dónde llevar, y por una razón distinta de
  // la del borrado: el encargo EXISTE, pero el destinatario no lo tiene en su portafolio.
  // EngagementEdit.tsx no lee la tabla, lee `list_portfolio_engagements()` (BUG 0828-185), y
  // su bucket `own_management` resuelve a `ita_manager`/`tax_manager` por `manager_id` — las
  // columnas `specialist_it_id` y `specialist_tax_id` no figuran en ninguno de los 4 buckets.
  // Un encargo donde el Gerente ESPECIALISTA sólo es especialista no aparece en la lista, y
  // /engagements/<id> le muestra "encargo no disponible". (Salvo que lo haya creado él: el
  // bucket `creator` sí lo alcanza. El aviso no puede distinguir ese caso.)
  //
  // NO ES LA RLS, aunque lo parezca: `is_assigned_to_engagement()` tampoco mira esas dos
  // columnas, pero `engagements` no tiene ENABLE ROW LEVEL SECURITY —drift de 20260115000154,
  // ver docs/hallazgo-rls-drift-ruta-a.md— así que la policy "engagements read" no se evalúa
  // hoy. Cuando se reactive, la falta de la RLS se suma; no la reemplaza.
  //
  // Tampoco lo cubre el `sin_ruta` de arriba: `ita_manager` y `tax_manager` SÍ tienen
  // `engagement.read`, y lo que les falta es la FILA, no el permiso. Espejo de
  // `notificationRoute` (src/lib/notifications.ts). El correo compensa nombrando cliente y
  // encargo en el detalle.
  if (typeKey === "engagement.specialist_assigned") return null;

  // R14 (notif, 10/12/2026): D-62 suprime `specialist_assigned` para quien ENTRA en el mismo guardado, así que
  // `engagement.owners.changed` es su único aviso y, con el enlace genérico de más abajo, lo llevaría al mismo
  // «encargo no disponible». Si TODOS sus cambios son de cargos de especialista sale sin enlace (y por tanto sin botón),
  // igual que `specialist_assigned`. Si además cambia otro cargo se conserva el enlace. Misma salvedad del creador.
  if (typeKey === "engagement.owners.changed" && soloCargosDeEspecialista(payload.changes)) return null;

  // Acá vivía una excepción a mano para `engagement.sqr_assigned` y `engagement.encargado_assigned`,
  // que apagaba el enlace porque Senior/Semi Senior reciben esas asignaciones sin tener
  // `engagement.read`. La reemplaza el `sin_ruta` de arriba, que cubre la clase entera en vez de
  // dos tipos — y de paso deja de castigar a los gerentes, que SÍ pueden abrir el encargo.
  if (typeKey.startsWith("engagement.")) {
    return entidad ? `/engagements/${entidad}` : null;
  }

  // La hoja de tiempo tiene DOS destinos segun de quien sea la boleta, igual que en la app
  // (`notificationRoute`, case "timesheet"): el acuse propio va a MI hoja —/timesheet no toma la
  // semana por URL, TimeSheet.tsx no lee searchParams— y los avisos sobre la boleta de OTRO al
  // detalle de aprobacion de ese periodo, que si lo toma por ruta.
  //
  // Hoy el unico de los tres que sale por correo es el acuse propio, pero la rama espeja los tres:
  // este archivo se quedo sin rama `timesheet.` desde el principio, y el correo salia con el boton
  // "Ver mi hoja de tiempo" apuntando a la portada. Cubrir la clase entera evita repetirlo cuando
  // la matriz le encienda el correo a otro.
  if (typeKey === "timesheet.own_submit_confirmed") return "/timesheet";
  if (typeKey.startsWith("timesheet.")) {
    return entidad ? `/timesheet/approvals/${entidad}` : null;
  }

  // 1028-211: los avisos de cliente llevan a la ficha (entity_id = client_id), como `notificationRoute`.
  if (typeKey.startsWith("client.")) {
    return entidad ? `/clients/${entidad}` : null;
  }

  // Los eventos de cuenta nacen en `user_roles`, donde lo que hay es un user_id: el disparador
  // resuelve la ficha y la deja en el payload.
  if (typeKey.startsWith("auth.")) {
    const staff = texto(payload.staff_id);
    return staff ? `/staff/${staff}` : null;
  }

  return null;
}

/**
 * A dónde lleva cada bloque del resumen diario (`digest.daily`). Son pantallas que ya existen y
 * las mismas que usa la campana (`PENDING_ALARMS` en src/lib/notifications.ts); si una cambia en la
 * app, se toca acá.
 *
 * `items` sólo desempata los bloques cuyo destino depende de lo que traen: los plazos de fondos
 * (solicitante, gerente o Contabilidad) y las devoluciones (horas o gastos). Sin ruta devuelve null.
 */
export function rutaDeBloqueResumen(bloque: string, items: unknown[] = []): string | null {
  const primero = items[0] && typeof items[0] === "object" ? (items[0] as Record<string, unknown>) : {};
  switch (bloque) {
    case "hours_to_approve":
      return "/timesheet/approvals";
    case "own_hours":
      return "/timesheet";
    case "returns":
      // Las devoluciones de horas viven en la hoja de tiempo; las de gastos, en las solicitudes.
      return typeof primero.type === "string" && primero.type.startsWith("approval.")
        ? "/timesheet"
        : "/fund-requests";
    case "fund_deadlines":
      if (primero.kind === "manager") return "/fund-requests/approvals?tab=expenses";
      if (primero.kind === "review") return "/fund-requests/disbursements?tab=expenses_review";
      return "/fund-requests";
    case "expenses_to_approve":
      return "/fund-requests/approvals?tab=expenses";
    case "expenses_approved_by_manager":
      return "/fund-requests/disbursements?tab=expenses_review";
    case "fund_queues": {
      // Una sola pantalla con una pestaña por cola: el enlace va a la de la primera cola presente.
      const pestana: Record<string, string> = {
        review: "expenses_review",
        disbursement: "to_disburse",
        settlement: "ready_to_settle",
        closure: "in_settlement",
      };
      return `/fund-requests/disbursements?tab=${typeof primero.kind === "string" ? pestana[primero.kind] ?? "to_disburse" : "to_disburse"}`;
    }
    case "installments":
    case "approved_wo":
      return "/work-orders";
    case "assignments":
    case "ending_soon":
      return "/engagements";
    default:
      return null;
  }
}

/**
 * Cuotas para quien entra a Cobranzas (el bloque trae `screen: "collections"`): las pestañas donde están esas cuotas.
 * Las que no se facturaron a tiempo (`late: "billing"`) y las próximas siguen en "Por facturar"; las de pago vencido,
 * en "En mora". Una sección con los dos tipos de atraso lleva los dos enlaces.
 */
export function rutasDeCobranzas(items: Record<string, unknown>[]): string[] {
  const enMora = items.some((i) => i.late === "payment");
  const porFacturar = items.some((i) => i.late !== "payment");
  return [
    ...(enMora ? ["/collections?tab=en_mora"] : []),
    ...(porFacturar ? ["/collections?tab=por_facturar"] : []),
  ];
}

/** Ruta relativa a URL absoluta contra el origen de la aplicación. */
export function urlAbsoluta(base: string, ruta: string | null): string {
  const origen = base.replace(/\/+$/, "");
  if (!ruta) return origen || "/";
  return `${origen}${ruta.startsWith("/") ? ruta : `/${ruta}`}`;
}
