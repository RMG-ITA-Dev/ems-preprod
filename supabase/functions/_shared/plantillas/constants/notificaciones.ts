// supabase/functions/_shared/plantillas/constants/notificaciones.ts

/**
 * Textos de los 22 tipos del catálogo que salen por correo individual (los 23 de
 * bugs/notif-ot/plan_v2.md §3.1, contando `digest.daily`, que arma `../resumen.ts`).
 *
 * Un tipo sin texto acá no se manda: `../notificaciones.ts` falla ruidoso en vez de despachar un
 * correo vacío, y un test fija la lista completa (`TIPOS_CON_CORREO` en
 * `__tests__/plantillas-notificaciones.test.ts`): cada tipo tiene plantilla y no sobra ninguna.
 * Cuando la migración cambie qué tipos mandan correo (`email_enabled`), se cambian las dos listas.
 *
 * Los demás tipos del catálogo (asignaciones, boletas, recordatorios, gastos agrupados…) ya no
 * mandan correo individual: sus novedades viajan en el resumen diario o sólo en la campana.
 *
 * Sólo texto. El armado del mensaje vive en `../notificaciones.ts`.
 */

import type { Copia } from "../layout.ts";

// Las plantillas de correo se ejecutan en la Edge Function y no tienen acceso a i18next. Estos
// son los equivalentes en español de `authz.role.*`: el payload conserva el role_key canónico,
// pero nunca se lo expone como texto técnico a la persona destinataria.
export const NOMBRES_ROL_CORREO: Record<string, string> = {
  admin: "Administrador",
  it_security_manager: "Gerente Nacional de Seguridad TI",
  senior_partner: "Senior Partner",
  partner: "Socio",
  sqr: "Calidad-Riesgo (SQR)",
  director: "Director",
  manager: "Gerente",
  senior: "Senior",
  semisenior: "Semi Senior",
  assistant: "Asistente",
  // Valores de `app_role` legacy: notify_user_account_events() los envía cuando
  // cambia únicamente user_roles.role mediante el RPC deprecado.
  staff: "Asistente",
  viewer: "Visualizador",
  specialist_it: "Especialista IT",
  specialist_tax: "Especialista Tax",
  ita_manager: "Gerente Especialista ITA",
  ita_senior: "Senior Especialista ITA",
  ita_assistant: "Asistente Especialista ITA",
  tax_manager: "Gerente Especialista TAX",
  tax_senior: "Senior Especialista TAX",
  tax_assistant: "Asistente Especialista TAX",
  accounting_manager: "Gerente de Contabilidad",
  accounting_analyst: "Analista de Contabilidad",
  collections_analyst: "Analista de Cobranzas",
  risk_partner: "Socio de Riesgos",
  risk_supervisor: "Supervisor de Riesgos",
  hr_manager: "Gerente de Talento Humano",
  hr_analyst: "Analista de Talento Humano",
  secretariat_head: "Jefe de Secretaría",
};

/**
 * Los cargos de un encargo, tal como los nombra `notify_engagement_events` en `payload.changes`
 * (`role`). `payload.role_label` ya viene resuelto; esto sólo sirve para armar la línea "Cambios"
 * cuando una misma persona entra o sale de más de un cargo en el mismo guardado.
 */
export const NOMBRES_CARGO_ENCARGO: Record<string, string> = {
  partner: "Socio",
  manager: "Gerente general",
  sqr: "SQR",
  encargado: "Encargado",
  specialist_it: "Gerente especialista ITA",
  specialist_tax: "Gerente especialista TAX",
};

export const TEXTOS_NOTIFICACION: Record<string, Copia> = {
  // ── Cuentas ──
  // Dos variantes del mismo tipo: el rol se deriva de la categoría, así que cambiar la categoría
  // de alguien también dispara este aviso. El emisor deja el origen en el payload.
  "auth.role.changed": {
    asunto: "Su rol cambió",
    intro: "Un administrador modificó su rol. Con esto cambia lo que puede hacer en el sistema.",
    boton: "Ver mi ficha",
  },
  "auth.role.changed:category": {
    asunto: "Su categoría cambió",
    intro:
      "Un administrador modificó su categoría y, con ella, su rol en el sistema. Esto cambia lo que puede hacer.",
    boton: "Ver mi ficha",
  },

  // ── Clientes ──
  // 1028-211: el alta de quien no puede activar clientes queda pendiente hasta que la active Cobranzas,
  // Contabilidad o un administrador; mientras tanto el cliente no admite encargos.
  "client.pending_activation": {
    asunto: "Cliente pendiente de activación",
    intro: "Se registró un cliente nuevo que necesita su activación para poder usarse en encargos.",
    boton: "Ver cliente",
  },
  // Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §7.3): el creador corrigió su cliente rechazado y lo
  // reenvió. El motivo anterior va en las líneas de detalle.
  "client.pending_activation:resubmitted": {
    asunto: "Cliente reenviado para activación",
    intro: "Se corrigió y reenvió un cliente que había sido rechazado. Necesita su revisión para poder usarse en encargos.",
    boton: "Ver cliente",
  },
  // Al creador: quien revisa no activó su cliente. El motivo va en las líneas de detalle.
  "client.rejected": {
    asunto: "Cliente rechazado",
    intro: "Su cliente no fue activado. Revise el motivo, corrija la ficha y guárdela para reenviarla a revisión.",
    boton: "Ver cliente",
    cierre: "Si el cliente no corresponde, también puede eliminarlo desde su ficha.",
  },

  // ── Encargos ──
  // D-26: UN aviso por persona y guardado. El emisor deja `changes: [{role, direction}]`,
  // `role_label` (el cargo, ya en español) y `context: 'out'` cuando la persona SOLO sale. Quien
  // entra (o entra y sale de otro cargo) recibe el texto base; `:in` queda por si el emisor lo
  // marca explícito.
  "engagement.owners.changed": {
    asunto: "Cambios en responsables del encargo",
    intro: "Se actualizaron los responsables de un encargo bajo su responsabilidad.",
    boton: "Ver encargo",
  },
  "engagement.owners.changed:in": {
    asunto: "Lo designaron responsable de un encargo",
    intro: "Lo designaron como responsable del encargo que se detalla a continuación.",
    boton: "Ver encargo",
  },
  // Sin botón: quien deja el cargo puede no tener ya el encargo en su portafolio, y el hecho se
  // entiende solo con el detalle (encargo y cargo).
  "engagement.owners.changed:out": {
    asunto: "Dejó de ser responsable de un encargo",
    intro: "Ya no figura como responsable del encargo que se detalla a continuación.",
    cierre: "Aviso informativo: no requiere ninguna acción de su parte.",
  },

  // ── Órdenes de trabajo ──
  "wo.submitted_partner": {
    asunto: "Orden de trabajo pendiente de su aprobación",
    intro: "Una orden de trabajo espera su aprobación como socio.",
    boton: "Revisar orden",
  },
  // D-32: la OT trae plan de pagos; el aviso del Socio lo dice (`payload.has_installments`) y el
  // detalle da la cantidad de cuotas.
  "wo.submitted_partner:installments": {
    asunto: "Orden de trabajo pendiente de su aprobación",
    intro:
      "Una orden de trabajo espera su aprobación como socio. Incluye un plan de pagos: revise también sus cuotas antes de aprobarla.",
    boton: "Revisar orden",
  },
  "wo.submitted_risk": {
    asunto: "Orden de trabajo pendiente de revisión de riesgos",
    intro: "Una orden de trabajo espera la revisión del área de Riesgos.",
    boton: "Revisar orden",
  },
  "wo.rejected_partner": {
    asunto: "Orden de trabajo rechazada por el socio",
    intro: "El socio rechazó una orden de trabajo. Corrija las observaciones y vuelva a enviarla.",
    boton: "Ver orden",
  },
  "wo.rejected_risk": {
    asunto: "Orden de trabajo rechazada por Riesgos",
    intro: "Riesgos rechazó una orden de trabajo. Corrija las observaciones y vuelva a enviarla.",
    boton: "Ver orden",
  },
  "wo.risk.resubmitted": {
    asunto: "Orden de trabajo reenviada a Riesgos",
    intro: "Corrigieron una orden de trabajo y vuelve a la cola de Riesgos.",
    boton: "Revisar orden",
  },
  "wo.emergency.deadline_near": {
    asunto: "Plazo de emergencia por vencer",
    intro: "Una orden de trabajo en emergencia está por llegar a su plazo.",
    boton: "Ver orden",
  },
  "wo.emergency.deadline_passed": {
    asunto: "Plazo de emergencia vencido",
    intro: "Una orden de trabajo en emergencia superó su plazo.",
    boton: "Ver orden",
  },
  // D-40: el paso 1 lo firma el Supervisor de Riesgos; el paso 2 le toca al Socio de Riesgos, que es
  // el único destinatario de este aviso.
  "wo.emergency.step1_done": {
    asunto: "Orden de emergencia pendiente de su firma",
    intro:
      "Se firmó el paso 1 de la revisión de una orden de trabajo en emergencia. Falta su firma como Socio de Riesgos (paso 2).",
    boton: "Revisar orden",
  },
  "wo.approval_reverted": {
    asunto: "Aprobación de orden de trabajo revertida",
    intro: "Revirtieron una aprobación. La orden vuelve a requerir revisión.",
    boton: "Ver orden",
  },

  // ── Cuotas del plan de pagos (D-34, D-35, D-36) ──
  // El correo va a quien gestiona la cobranza o al gerente, y el mismo texto lo recibe quien va en
  // copia. Las tres cuotas no tienen pantalla propia: llevan a la OT, pestaña "Plan de pagos".
  "wo.installment.confirmed": {
    asunto: "Cuota confirmada por el cliente",
    intro: "El gerente confirmó con el cliente la fecha de facturación de una cuota del plan de pagos.",
    boton: "Ver plan de pagos",
  },
  // Solicitud de Facturación (docs/plan-solicitud-facturacion.md). La enviada lleva las tablas del
  // Excel que reemplaza (las arma ./solicitudFacturacion.ts). Va a Cobranzas y al Gerente de
  // Contabilidad, con copia al gerente y al socio; nunca al cliente.
  "wo.billing_request.sent": {
    asunto: "Solicitud de facturación",
    intro:
      "El gerente del encargo confirmó la facturación de una cuota y envía los datos para emitir la factura. Este correo queda como respaldo de lo solicitado.",
    boton: "Ver plan de pagos",
  },
  "wo.billing_request.sent:resent": {
    asunto: "Solicitud de facturación (reenvío)",
    intro:
      "El gerente del encargo corrigió y volvió a enviar la solicitud de facturación de una cuota. Los datos de abajo reemplazan a los del envío anterior.",
    boton: "Ver plan de pagos",
  },
  // El motivo va en las líneas de detalle.
  "wo.billing_request.returned": {
    asunto: "Solicitud de facturación devuelta",
    intro: "Cobranzas devolvió la solicitud de facturación de una cuota. Corrija los datos observados y vuelva a enviarla.",
    boton: "Ver plan de pagos",
  },
  // La nueva fecha y el motivo van en las líneas de detalle.
  "wo.installment.not_confirmed": {
    asunto: "Cuota no confirmada por el cliente",
    intro:
      "El cliente no confirmó una cuota del plan de pagos y se reprogramó su facturación. La nueva fecha figura en el detalle.",
    boton: "Ver plan de pagos",
  },
  // Dos redacciones por `context`: el hecho cambia según la cuota se haya facturado o cobrado.
  "wo.installment.billed": {
    asunto: "Cuota actualizada",
    intro: "Cambió el estado de una cuota del plan de pagos de una orden de trabajo de su encargo.",
    boton: "Ver plan de pagos",
  },
  "wo.installment.billed:invoiced": {
    asunto: "Cuota facturada",
    intro: "Se facturó una cuota del plan de pagos de una orden de trabajo de su encargo.",
    boton: "Ver plan de pagos",
  },
  // Facturar sin solicitud del gerente (docs/plan-facturar-sin-solicitud.md): el motivo, quién facturó, la fecha y el TC
  // van en las líneas de detalle. Va al gerente, con copia al socio, Cobranzas y Gerente de Contabilidad.
  "wo.installment.billed:invoiced_without_request": {
    asunto: "Cuota facturada sin solicitud del gerente",
    intro:
      "Contabilidad facturó una cuota del plan de pagos de una orden de trabajo de su encargo sin la solicitud de facturación del gerente. Abajo está el motivo.",
    boton: "Ver plan de pagos",
  },
  "wo.installment.billed:completed": {
    asunto: "Cuota cobrada",
    intro: "Se registró el cobro de una cuota del plan de pagos de una orden de trabajo de su encargo.",
    boton: "Ver plan de pagos",
  },
  // 10/12/2026: la nota de una cuota (o del plan) va por correo al momento. La reciben el gerente y el socio cuando la
  // escribe Cobranzas/Contabilidad, y Contabilidad y Cobranzas cuando la escribe otro rol: por eso el texto no dice
  // "su encargo". El extracto (140 caracteres) y el número de cuota van en las líneas de detalle; una nota del plan
  // no trae cuota y esa línea se omite sola.
  "wo.installment.note_added": {
    asunto: "Nota nueva en el plan de pagos",
    intro: "Se agregó una nota en el plan de pagos de una orden de trabajo.",
    boton: "Ver plan de pagos",
  },

  // ── Solicitud de fondos ──
  "fund.request.submitted_for_approval": {
    asunto: "Solicitud de fondos pendiente de su aprobación",
    intro: "Una solicitud de fondos espera su aprobación.",
    boton: "Revisar solicitud",
  },
  "fund.disbursement.done": {
    asunto: "Fondos desembolsados",
    intro: "Se registró el desembolso de una solicitud de fondos.",
    boton: "Ver solicitud",
  },
  "fund.settlement.recorded": {
    asunto: "Liquidación registrada",
    intro: "Se registró la liquidación de una solicitud de fondos.",
    boton: "Ver solicitud",
  },
  "fund.expense.expired": {
    asunto: "Gastos vencidos en su solicitud de fondos",
    intro:
      "Algunos gastos no se enviaron hasta la fecha fin y quedaron vencidos. No cuentan como gastado: ese monto se resuelve en la liquidación.",
    boton: "Ver gastos",
  },
  "fund.expense.expired:no_expenses": {
    asunto: "Venció el plazo para registrar gastos de su solicitud de fondos",
    intro:
      "El plazo terminó y su solicitud no tiene gastos registrados. El monto entregado se resuelve en la liquidación. Si usó el dinero, comuníquese con Contabilidad.",
    boton: "Ver solicitud",
  },
  // ── Movimiento de dinero de la liquidación (Fase 4): solo al solicitante ──
  "fund.settlement.confirmed": {
    asunto: "Se confirmó el movimiento de dinero de su solicitud",
    intro: "Contabilidad confirmó el movimiento de dinero de su liquidación y la solicitud quedó cerrada.",
    boton: "Ver solicitud",
  },
  "fund.settlement.confirmed:reimbursement": {
    asunto: "Su reembolso fue pagado",
    intro: "Contabilidad confirmó el pago de su reembolso. La solicitud quedó cerrada.",
    boton: "Ver solicitud",
  },
  "fund.settlement.confirmed:return": {
    asunto: "Contabilidad recibió su devolución",
    intro: "Contabilidad confirmó que recibió su devolución. La solicitud quedó cerrada.",
    boton: "Ver solicitud",
  },
  "fund.settlement.confirmed:payroll": {
    asunto: "Se aplicó el descuento en su planilla",
    intro: "Contabilidad confirmó el descuento en su planilla. La solicitud quedó cerrada.",
    boton: "Ver solicitud",
  },
};

/**
 * Claves del payload que se muestran como detalle, en este orden.
 *
 * Sacan el identificador DEL TEXTO: "Se cerró la solicitud FR-2026-2027 de BOB 1.500" obliga a
 * redactar una frase distinta por tipo. El texto se queda con el hecho, y la referencia baja a
 * una línea aparte.
 *
 * `formato` sólo se declara donde el valor NO llega ya presentable, y se declara CLAVE POR CLAVE
 * en vez de detectarse por patrón: un `notes` o un `reason` que el usuario escriba con forma de
 * fecha es texto suyo, y reordenarlo sería corromperlo.
 *
 *   - `fecha`: vienen de columnas `date` y jsonb las serializa en ISO, así que sin la marca el
 *     correo imprimía "Plazo: 2026-09-18", contra la regla 3 de AGENTS.md (DD/MM/YYYY).
 *   - `monto`: `JSON.parse` convierte el 1500.00 de jsonb en 1500, y String() lo dejaba pasar sin
 *     separador de miles ni moneda. La moneda sale de `payload.currency` y NO tiene línea propia:
 *     "BOB" a secas no le dice nada a nadie, y los disparadores que mandan `amount` mandan
 *     también la moneda.
 */
export const DETALLES_PAYLOAD: { clave: string; etiqueta: string; formato?: "fecha" | "monto" }[] = [
  { clave: "semana", etiqueta: "Semana" },
  { clave: "request_number", etiqueta: "Solicitud" },
  // Gastos vencidos y demás avisos de fondos: cuántos gastos y de cuántas solicitudes.
  { clave: "expense_count", etiqueta: "Gastos" },
  { clave: "request_count", etiqueta: "Solicitudes" },
  // Movimiento de dinero confirmado (Fase 4): cuándo y con qué comprobante.
  { clave: "confirmed_label", etiqueta: "Confirmado" },
  { clave: "reference", etiqueta: "Referencia" },
  // El cliente encabeza al encargo porque es el dato que lo ubica: "Auditoria Externa 2026" se
  // repite entre clientes.
  { clave: "client_name", etiqueta: "Cliente" },
  // 1028-211: los avisos de cliente traen la razón social, el NIT y, en el alta pendiente, quién lo registró.
  { clave: "client_legal_name", etiqueta: "Cliente" },
  { clave: "unique_tax_id", etiqueta: "NIT" },
  { clave: "creator_name", etiqueta: "Registrado por" },
  // Rechazo de clientes: el motivo vigente (al creador) o el anterior (en el reenvío), y quién rechazó.
  { clave: "rejection_reason", etiqueta: "Motivo del rechazo" },
  { clave: "rejected_by_name", etiqueta: "Rechazado por" },
  { clave: "previous_rejection_reason", etiqueta: "Motivo del rechazo anterior" },
  // Codigo y nombre del encargo viajan en claves distintas y se muestran en UNA linea:
  // "Encargo: 12-06" y "Nombre: Auditoria Externa 2026" son dos renglones para un solo dato.
  // Los compone `detallesDeEvento`, igual que hace con la semana.
  { clave: "engagement_code", etiqueta: "Encargo" },
  // Cuotas (D-34 a D-36): el número de la cuota que se confirmó, no confirmó o facturó, y cuántas
  // trae el plan cuando el Socio recibe la OT para aprobar (D-32).
  { clave: "installment_number", etiqueta: "Cuota" },
  { clave: "installment_count", etiqueta: "Cuotas del plan de pagos" },
  // Nota de cuota (wo.installment.note_added): el extracto que guarda notif_installment_note_added.
  { clave: "excerpt", etiqueta: "Nota" },
  // Responsables del encargo (D-26): el cargo ya resuelto en español, y, si la persona entra o
  // sale de varios cargos a la vez, la línea compuesta `cambios` (la arma `detallesDeEvento`).
  { clave: "role_label", etiqueta: "Cargo" },
  { clave: "cambios", etiqueta: "Cambios" },
  { clave: "activity_code", etiqueta: "Actividad" },
  { clave: "amount", etiqueta: "Monto", formato: "monto" },
  { clave: "confirmed_by_name", etiqueta: "Confirmada por" },
  // Solicitud de Facturación: quién la envió y quién la devolvió.
  { clave: "sent_by_name", etiqueta: "Enviada por" },
  { clave: "closed_by_name", etiqueta: "Devuelta por" },
  { clave: "decision", etiqueta: "Decisión" },
  { clave: "reason", etiqueta: "Motivo" },
  { clave: "notes", etiqueta: "Observaciones" },
  { clave: "deadline", etiqueta: "Plazo", formato: "fecha" },
  // Desembolso de fondos: último día del solicitante para registrar y enviar sus gastos.
  { clave: "expense_deadline", etiqueta: "Registrar y enviar gastos hasta", formato: "fecha" },
  { clave: "invoice_date", etiqueta: "Fecha de facturación", formato: "fecha" },
  // Facturar sin solicitud: quién facturó y con qué TC (solo si la cuota no es en Bs).
  { clave: "invoiced_by_name", etiqueta: "Facturada por" },
  { clave: "invoice_exchange_rate", etiqueta: "Tipo de cambio" },
  { clave: "old_date", etiqueta: "Fecha anterior", formato: "fecha" },
  { clave: "new_date", etiqueta: "Nueva fecha de facturación", formato: "fecha" },
  { clave: "previous_role_key", etiqueta: "Rol anterior" },
  { clave: "role_key", etiqueta: "Rol actual" },
];
