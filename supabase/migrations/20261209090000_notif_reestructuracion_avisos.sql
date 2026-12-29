-- =====================================================================
-- notif — Reestructuración de avisos y correos (bugs/notif-ot/plan_v2.md)
-- =====================================================================
--
-- Una sola migración, idempotente (IF NOT EXISTS / ON CONFLICT / CREATE OR REPLACE). Aplicada dos veces
-- da lo mismo. NO es parte del juego "cero": los ambientes con libro de migraciones (Test, producción)
-- se saltan los archivos 01/02/03 editados, y esta migración les lleva todo lo decidido el 04/12:
--
--   * cola con copias (CC): columnas cc_staff_ids / cc_emails, notif_attach_cc(), notif_notify_with_cc()
--     y claim_notification_emails() que devuelve cc_emails;
--   * catálogo: 23 tipos con correo individual (el resto queda en campana o va al resumen), 9 tipos
--     nuevos y los dormidos sin concesiones (D-24, D-25, D-32, D-15);
--   * destinatarios: solo Socio y Gerente general en la OT, supervisor de Riesgos en el envío a Riesgos,
--     rechazos de OT al gerente general, entra y sale de cada cargo, clientes con copia al creador;
--   * cuotas: confirmada / no confirmada / facturada con copia, doble confirmación sin duplicado;
--   * fondos: aviso agrupado "n/m gastos", plazos 7 días antes del día 3 y el último día;
--   * el resumen diario (notif_emit_daily_digest) y los contadores por OT de "Pendientes";
--   * tareas programadas: se retiran los 4 resúmenes viejos y se crea notif-digest-daily INACTIVA.
--
-- No toca políticas RLS (decisiones §4.9). Las funciones nuevas son SECURITY DEFINER sin GRANT a
-- authenticated (solo service_role). Nada se enciende aquí: el envío y la tarea del resumen los
-- activa el operador, en ese orden (plan_v2 §12).

-- ---------------------------------------------------------------------
-- 1) Esquema: copias en la cola
-- ---------------------------------------------------------------------
ALTER TABLE public.notification_emails
  ADD COLUMN IF NOT EXISTS cc_staff_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS cc_emails    text[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN public.notification_emails.cc_staff_ids IS
  'Quienes reciben copia de constancia (D-45/D-46): sin campana ni tarea. Se llena con notif_attach_cc(), solo en la fila del primer destinatario principal que tiene correo.';
COMMENT ON COLUMN public.notification_emails.cc_emails IS
  'Direcciones de las copias, congeladas al encolar (minúsculas, sin repetidos y sin el principal). El envío las manda como ccRecipients; con MAIL_TEST_RECIPIENT se descartan.';

-- ---------------------------------------------------------------------
-- 2) Catálogo: tipos nuevos y bandera de correo
-- ---------------------------------------------------------------------
INSERT INTO public.notification_types
  (type_key, module_key, label_key, delivery, display_order, is_active, email_enabled) VALUES
  ('wo.installment.confirmed',          'work_order',         'notifications.types.wo.installment.confirmed',          'event',     110, true, true),
  ('wo.installment.not_confirmed',      'work_order',         'notifications.types.wo.installment.not_confirmed',      'event',     111, true, true),
  ('wo.installment.billed',             'work_order',         'notifications.types.wo.installment.billed',             'event',     112, true, true),
  ('fund.expense.batch_approved',       'fund_request',       'notifications.types.fund.expense.batch_approved',       'event',     113, true, false),
  ('fund.expense.batch_sent_to_review', 'fund_request',       'notifications.types.fund.expense.batch_sent_to_review', 'event',     114, true, false),
  ('digest.daily',                      'timesheet_approval', 'notifications.types.digest.daily',                      'email',     115, true, true),
  ('approval.lines_to_approve',         'timesheet_approval', 'notifications.types.approval.lines_to_approve',         'aggregate', 116, true, false),
  ('fund.expense.approval_pending',     'fund_request',       'notifications.types.fund.expense.approval_pending',     'aggregate', 117, true, false),
  ('wo.risk.review_pending',            'work_order',         'notifications.types.wo.risk.review_pending',            'aggregate', 118, true, false),
  -- Solicitud de Facturacion (docs/plan-solicitud-facturacion.md): enviada y devuelta con correo; retirada solo campana.
  ('wo.billing_request.sent',           'work_order',         'notifications.types.wo.billing_request.sent',           'event',     119, true, true),
  ('wo.billing_request.returned',       'work_order',         'notifications.types.wo.billing_request.returned',       'event',     120, true, true),
  ('wo.billing_request.withdrawn',      'work_order',         'notifications.types.wo.billing_request.withdrawn',      'event',     121, true, false)
ON CONFLICT (type_key) DO UPDATE
   SET module_key    = EXCLUDED.module_key,
       label_key     = EXCLUDED.label_key,
       delivery      = EXCLUDED.delivery,
       display_order = EXCLUDED.display_order,
       is_active     = true,
       email_enabled = EXCLUDED.email_enabled;

-- `client.rejected` (D-29) lo creó la función de rechazo de clientes editando EN SITIO el seed 20260911100100: una base
-- que ya tenía registrado ese seed no lo trae, y sin el tipo `notify_staff` descarta el evento en silencio. Se asegura
-- aquí, sin re-correr el seed (volvería a conceder los tipos dormidos): tipo y sus 9 concesiones, solo si faltan (M2).
INSERT INTO public.notification_types
  (type_key, module_key, label_key, delivery, display_order, is_active, email_enabled) VALUES
  ('client.rejected', 'client', 'notifications.types.client.rejected', 'event', 95, true, true)
ON CONFLICT (type_key) DO NOTHING;

INSERT INTO public.notification_role_types (role_key, type_key, scope_key) VALUES
  ('admin',          'client.rejected', 'own'),
  ('senior_partner', 'client.rejected', 'own'),
  ('partner',        'client.rejected', 'own'),
  ('sqr',            'client.rejected', 'own'),
  ('director',       'client.rejected', 'own'),
  ('manager',        'client.rejected', 'own'),
  ('ita_manager',    'client.rejected', 'own'),
  ('tax_manager',    'client.rejected', 'own'),
  ('risk_partner',   'client.rejected', 'own')
ON CONFLICT DO NOTHING;

-- Con correo individual: exactamente estos 25 (plan_v2 §3.1, más la nota de cuota y la solicitud de facturación enviada y devuelta, y sin fund.request.decided, que es solo campana). Todo lo demás (incluidos los dormidos) en false:
-- lo que se multiplica por boleta, cuota, gasto o asignación va en el resumen (D-06). Lo que ninguna
-- decisión toca se queda como estaba (I-1): auth.role.changed, wo.approval_reverted, wo.emergency.deadline_*,
-- fund.disbursement.done, fund.settlement.* y fund.expense.expired. (fund.request.decided es solo campana, 10/12/2026.)
-- wo.installment.note_added (10/12/2026, a pedido del operador tras la prueba en Test): la nota de una cuota puede traer un
-- dato urgente de Cobranzas/Contabilidad al gerente y al socio, o al revés, y no puede esperar al resumen. Sale un correo
-- por nota y destinatario; ninguna concesión de ese tipo tiene alcance `firm`, así que notify_staff lo encola.
UPDATE public.notification_types nt
   SET email_enabled = (nt.type_key = ANY (ARRAY[
         'auth.role.changed', 'client.pending_activation', 'client.rejected', 'engagement.owners.changed',
         'wo.submitted_partner', 'wo.submitted_risk', 'wo.risk.resubmitted', 'wo.rejected_partner',
         'wo.rejected_risk', 'wo.approval_reverted', 'wo.emergency.deadline_near',
         'wo.emergency.deadline_passed', 'wo.emergency.step1_done',
         'fund.request.submitted_for_approval', 'fund.disbursement.done',
         'fund.settlement.recorded', 'fund.settlement.confirmed', 'fund.expense.expired',
         'wo.installment.confirmed', 'wo.installment.not_confirmed', 'wo.installment.billed',
         'wo.installment.note_added', 'wo.billing_request.sent', 'wo.billing_request.returned', 'digest.daily']))
 WHERE nt.email_enabled IS DISTINCT FROM (nt.type_key = ANY (ARRAY[
         'auth.role.changed', 'client.pending_activation', 'client.rejected', 'engagement.owners.changed',
         'wo.submitted_partner', 'wo.submitted_risk', 'wo.risk.resubmitted', 'wo.rejected_partner',
         'wo.rejected_risk', 'wo.approval_reverted', 'wo.emergency.deadline_near',
         'wo.emergency.deadline_passed', 'wo.emergency.step1_done',
         'fund.request.submitted_for_approval', 'fund.disbursement.done',
         'fund.settlement.recorded', 'fund.settlement.confirmed', 'fund.expense.expired',
         'wo.installment.confirmed', 'wo.installment.not_confirmed', 'wo.installment.billed',
         'wo.installment.note_added', 'wo.billing_request.sent', 'wo.billing_request.returned', 'digest.daily']));

-- ---------------------------------------------------------------------
-- 3) Concesiones
-- ---------------------------------------------------------------------
-- Antes de borrar approval.reminder.weekly: sus roles son la audiencia del contador "horas que te toca
-- aprobar" y de la felicitación del lunes (D-65).
INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'approval.lines_to_approve', 'own'
  FROM public.notification_role_types nrt
 WHERE nrt.type_key = 'approval.reminder.weekly'
ON CONFLICT DO NOTHING;

-- Gastos por aprobar del gerente: quienes hoy reciben el aviso de solicitud por aprobar.
INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'fund.expense.approval_pending', 'own'
  FROM public.notification_role_types nrt
 WHERE nrt.type_key = 'fund.request.submitted_for_approval'
ON CONFLICT DO NOTHING;

-- OT por revisar: la cola de Riesgos.
INSERT INTO public.notification_role_types (role_key, type_key, scope_key) VALUES
  ('risk_supervisor', 'wo.risk.review_pending', 'own'),
  ('risk_partner',    'wo.risk.review_pending', 'own')
ON CONFLICT DO NOTHING;

-- Un solo correo por persona y día laboral: todos los roles lo reciben (D-14).
INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'digest.daily', 'own'
  FROM public.notification_role_types nrt
ON CONFLICT DO NOTHING;

-- Cuotas: confirmada y no confirmada van a Cobranzas (D-34, D-35); facturada o realizada, al gerente (D-36).
INSERT INTO public.notification_role_types (role_key, type_key, scope_key) VALUES
  ('collections_analyst', 'wo.installment.confirmed',     'department'),
  ('collections_analyst', 'wo.installment.not_confirmed', 'department')
ON CONFLICT DO NOTHING;

INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'wo.installment.billed', nrt.scope_key
  FROM public.notification_role_types nrt
 WHERE nrt.type_key = 'wo.installment.confirmation_pending'
   AND nrt.role_key NOT IN ('accounting_manager', 'collections_analyst')
ON CONFLICT DO NOTHING;

-- Solicitud de Facturacion: enviada y retirada van a Cobranzas y al Gerente de Contabilidad (D4); devuelta, al
-- gerente del encargo (mismos roles que reciben la cuota facturada, D6/D19).
INSERT INTO public.notification_role_types (role_key, type_key, scope_key) VALUES
  ('collections_analyst', 'wo.billing_request.sent',      'department'),
  ('accounting_manager',  'wo.billing_request.sent',      'department'),
  ('collections_analyst', 'wo.billing_request.withdrawn', 'department'),
  ('accounting_manager',  'wo.billing_request.withdrawn', 'department')
ON CONFLICT DO NOTHING;

INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'wo.billing_request.returned', nrt.scope_key
  FROM public.notification_role_types nrt
 WHERE nrt.type_key = 'wo.installment.billed'
ON CONFLICT DO NOTHING;

-- Aviso agrupado de gastos aprobados (D-56): al solicitante, y a Contabilidad cuando aprueba el gerente.
INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'fund.expense.batch_approved', nrt.scope_key
  FROM public.notification_role_types nrt
 WHERE nrt.type_key = 'fund.expense.decided'
ON CONFLICT DO NOTHING;

INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'fund.expense.batch_sent_to_review', nrt.scope_key
  FROM public.notification_role_types nrt
 WHERE nrt.type_key = 'fund.expense.sent_to_support_review'
ON CONFLICT DO NOTHING;

-- Recortes de destinatarios.
--   * Dormidos: el acuse propio (D-24), el informativo a la conducción (D-25), el aviso del plan de pagos
--     (D-32) y los cuatro resúmenes viejos (D-15). El tipo queda en el catálogo; sin concesiones no avisa a nadie.
--   * wo.submitted_risk y wo.risk.resubmitted: solo el supervisor de Riesgos (D-30).
--   * wo.approved_risk: ita_manager y tax_manager fuera (D-58); senior fuera de la firma de la OT y del plan.
DELETE FROM public.notification_role_types
 WHERE type_key IN ('timesheet.own_submit_confirmed', 'timesheet.weekly_submitted',
                    'wo.payment_plan.pending_approval', 'timesheet.reminder.daily',
                    'approval.reminder.weekly', 'fund.reminder.weekly', 'wo.installment.reminder.weekly');

DELETE FROM public.notification_role_types
 WHERE (type_key IN ('wo.submitted_risk', 'wo.risk.resubmitted') AND role_key = 'risk_partner')
    OR (type_key = 'wo.approved_risk' AND role_key IN ('ita_manager', 'tax_manager'))
    OR (type_key = 'wo.submitted_partner' AND role_key = 'senior');

-- O5 (punto 2 de notif, 07/12/2026, R6): "Posiciones por cubrir" lo ven solo quienes asignan personal. El alcance
-- lo decide el CARGO (partner_id / manager_id), no el rol: salen sqr y senior (no asignan), partner pasa de
-- `society` a `assigned`; admin y senior_partner conservan `firm` (el admin ve también los chips por OT), y director,
-- manager, ita_manager y tax_manager conservan `assigned`. Idempotente.
DELETE FROM public.notification_role_types
 WHERE type_key = 'scheduler.coverage_gap' AND role_key IN ('sqr', 'senior');

UPDATE public.notification_role_types
   SET scope_key = 'assigned'
 WHERE type_key = 'scheduler.coverage_gap' AND role_key = 'partner' AND scope_key <> 'assigned';

-- Veredictos sobre las horas PROPIAS (aprobada, rechazada, revisión solicitada): la matriz original los daba solo a los
-- roles de staff, y un gerente (p. ej. ita_manager) al que le rechazan sus horas no recibía nada. Reciben quienes envían
-- horas, es decir los mismos roles que tienen `timesheet.pending_approval`. Alcance `own`. Idempotente.
INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, v.type_key, 'own'
  FROM public.notification_role_types nrt
 CROSS JOIN (VALUES ('approval.line_approved'), ('approval.line_rejected'), ('approval.revision_requested')) AS v(type_key)
 WHERE nrt.type_key = 'timesheet.pending_approval'
ON CONFLICT DO NOTHING;

-- R16 (iteración 7 de reviews, 10/12/2026): D-26 avisa también a quien SALE de un cargo, pero senior, semisenior, ita_senior
-- y tax_senior (los roles que reciben sqr_assigned / encargado_assigned) no tenían concesión de engagement.owners.changed y
-- notify_staff descartaba el aviso: el senior al que sacaban de encargado o de SQR no se enteraba. Se concede con alcance
-- `own`, y en este tipo `own` significa «solo el aviso de SALIDA»: quien ENTRA con ese alcance sigue recibiendo su designación
-- (*_assigned, que alimenta su línea «Nuevas asignaciones» del resumen) y no este aviso; lo decide notify_engagement_events.
-- Los demás roles ya tienen el tipo con `assigned`/`firm` y no se tocan (ON CONFLICT DO NOTHING). Sin engagement.read,
-- notify_staff lo marca sin_ruta. Idempotente.
INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
SELECT DISTINCT nrt.role_key, 'engagement.owners.changed', 'own'
  FROM public.notification_role_types nrt
 WHERE nrt.type_key IN ('engagement.sqr_assigned', 'engagement.encargado_assigned')
ON CONFLICT DO NOTHING;

-- client.pending_activation: el admin recibe el correo cuando el creador no tiene sociedad (D-28). Con
-- alcance `firm` notify_staff() no manda correo de eventos, así que pasa a `own`.
UPDATE public.notification_role_types
   SET scope_key = 'own'
 WHERE role_key = 'admin' AND type_key = 'client.pending_activation' AND scope_key <> 'own';

-- ---------------------------------------------------------------------
-- 3a) Resolutores de destinatarios del 27/11 (solo Socio y Gerente general) y contador de mora
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notif_engagement_managers(p_engagement_id uuid)
    RETURNS TABLE (staff_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- 2026-11-27: SOLO el gerente general. Los Gerentes ESPECIALISTA ITA/TAX no reciben los avisos de aprobación de
  -- OT ni los del plan de pagos (decisión del operador: solo le deben llegar al gerente y al socio del encargo).
  -- El aviso que sí es de los tres gerentes (staffing del encargo) usa notif_engagement_managers_all().
  -- 1110-220 (plan_v5 §6.7): en un no-Cliente manager_id es el "Aprobador de horas", no el Gerente: no recibe los avisos
  -- gerenciales (OT, plan de pagos). Sus avisos son los de horas (get_timesheet_approvers) y los de Fondos
  -- (fund_request_work_orders.manager_staff_id). La gestión es del Talento Humano que lo creó, que ocupa ese lugar aquí.
  SELECT CASE WHEN COALESCE(e.funcion, 1) <> 1 THEN e.created_by_staff_id ELSE e.manager_id END
    FROM public.engagements e
   WHERE e.engagement_id = p_engagement_id
     AND CASE WHEN COALESCE(e.funcion, 1) <> 1 THEN e.created_by_staff_id ELSE e.manager_id END IS NOT NULL
$BODY$;

CREATE OR REPLACE FUNCTION public.notif_engagement_managers_all(p_engagement_id uuid)
    RETURNS TABLE (staff_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- Los tres gerentes del encargo: el general y los dos especialistas. Solo para el aviso que de verdad es de los tres:
  -- el cambio de staffing del encargo (notify_engagement_staffing_events). Mismo criterio de no-Cliente que
  -- notif_engagement_managers().
  SELECT s FROM (
    SELECT CASE WHEN COALESCE(e.funcion, 1) <> 1 THEN e.created_by_staff_id ELSE e.manager_id END AS s
      FROM public.engagements e WHERE e.engagement_id = p_engagement_id
    UNION
    SELECT e.specialist_it_id  FROM public.engagements e WHERE e.engagement_id = p_engagement_id
    UNION
    SELECT e.specialist_tax_id FROM public.engagements e WHERE e.engagement_id = p_engagement_id
  ) q WHERE s IS NOT NULL
$BODY$;

-- Resolutores internos (SECURITY DEFINER, sin chequeo del llamador): solo service_role. En una base con libro de
-- migraciones el 03_disparadores editado en sitio se salta, así que `notif_engagement_managers_all` nace AQUÍ con los
-- privilegios por defecto de Supabase (anon/authenticated) y hay que cerrarlos explícitamente (review R3/M1).
REVOKE ALL ON FUNCTION public.notif_engagement_managers(uuid)     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_engagement_managers_all(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notif_engagement_managers(uuid)     TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_engagement_managers_all(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.notif_agg_wo_installment_overdue(p_staff_id uuid, p_scope text, p_society_id uuid DEFAULT NULL)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- Único contador del catálogo que la matriz reparte con DOS alcances: `assigned` para los
  -- gerentes (sus encargos) y `department` para Contabilidad y Cobranzas (todo). Por eso
  -- recibe el scope: sin él, un gerente vería la mora de toda la firma.
  --
  -- `items` sólo se llena en el caso `assigned`, que son pocas filas y se pintan como chips
  -- de COT en el panel. Para Contabilidad la lista puede ser de cientos y no aporta: el
  -- número manda a la pantalla, y la pantalla tiene los filtros.
  SELECT jsonb_build_object(
           'count', COUNT(*),
           'items', CASE WHEN p_scope = 'assigned'
                    THEN COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
                           'engagement_id',   q.engagement_id,
                           'engagement_code', q.engagement_code)), '[]'::jsonb)
                    ELSE '[]'::jsonb END)
    FROM (
      SELECT e.engagement_id,
             COALESCE(e.engagement_code, '—') AS engagement_code
        FROM public.wo_payment_installments i
        JOIN public.work_orders w  ON w.wo_id = i.wo_id
        JOIN public.engagements e  ON e.engagement_id = w.engagement_id
       -- Cobranzas Fase 1 (issue #352): la mora deja de calcularse aqui y pasa a la regla
       -- unica wo_installment_calendar_state() -- el mismo criterio que usan la pantalla,
       -- el indicador de la pestana y los dashboards. Cambia respecto del criterio
       -- anterior en dos casos reales:
       --   * una cuota todavia Pendiente con la fecha de pago pactada ya pasada YA NO
       --     cuenta como mora (nunca se facturo: es facturacion atrasada, Fase 3);
       --   * una cuota facturada tarde se mide contra su vencimiento REAL
       --     (collection_payment_date), no contra el pactado.
       -- La mora MANUAL (status 'Overdue') la sigue contando la propia funcion.
       WHERE public.wo_installment_calendar_state(
               i.status, i.agreed_invoice_date, i.current_invoice_date,
               i.agreed_payment_date, i.collection_payment_date) = 'overdue'
         AND (p_scope <> 'assigned'
              -- 2026-11-27: solo el gerente general; los especialistas ITA/TAX ya no cuentan la mora del encargo.
              OR p_staff_id = e.manager_id)
         -- Alcance por sociedad (2026-10-28): p_society_id NULL = sin limite; con valor, solo esa sociedad.
         AND (p_society_id IS NULL OR e.society_id = p_society_id)
    ) q;
$BODY$;

CREATE OR REPLACE FUNCTION public.notify_engagement_staffing_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_viva_antes boolean;
  v_viva_ahora boolean;
  v_alta       boolean;
  v_baja       boolean;
  v_reemplazo  boolean;
  v_avisos     jsonb;
  v_aviso      jsonb;
  v_staff      uuid;
  v_eng        uuid;
  v_es_alta    boolean;
  v_code       text;
  v_name       text;
  v_who        text;
  v_base       jsonb;
  v_rec        record;
BEGIN
  -- TRES FORMAS DE SACAR A ALGUIEN, y las tres cuentan (decisión del operador 2026-09-10).
  -- Durante un tiempo el comentario decía "tres" y el código miraba dos: el borrado lógico
  -- (`deleted_at`, que es lo que escribe save_engagement_assignments) y el paso a CANCELLED.
  --
  -- La tercera es el REEMPLAZO: `save_engagement_assignments` cambia `staff_id` en la fila que ya
  -- existe, sin tocar `deleted_at` ni `status`. No es un caso raro —esa función tiene una
  -- validación dedicada para él (cero_02, "reasignar la fila a un staff DISTINTO exige la misma
  -- elegibilidad que un insert nuevo")— y sin embargo no encendía ninguno de los dos predicados,
  -- así que la reasignación no le avisaba a NADIE: ni a quien salía, ni a quien entraba, ni a los
  -- gerentes.
  --
  -- Un reemplazo son DOS hechos y se emiten los dos, en ese orden: se fue uno, entró otro.
  --
  -- Los cambios de fechas/horas/porcentaje siguen sin avisar: el Scheduler reescribe esas
  -- columnas seguido y sería puro ruido.
  --
  -- "Viva" se calcula una vez y las tres condiciones se leen de ahí. Antes cada predicado
  -- enumeraba sus combinaciones de `deleted_at` y `status` por separado, y de paso eso hacía que
  -- borrar una fila que YA estaba CANCELLED contara como una baja nueva.
  IF TG_OP = 'INSERT' THEN
    v_viva_antes := false;
    v_viva_ahora := NEW.deleted_at IS NULL AND NEW.status <> 'CANCELLED';
  ELSE
    v_viva_antes := OLD.deleted_at IS NULL AND OLD.status <> 'CANCELLED';
    v_viva_ahora := NEW.deleted_at IS NULL AND NEW.status <> 'CANCELLED';
  END IF;

  v_alta      := NOT v_viva_antes AND v_viva_ahora;
  v_baja      := v_viva_antes AND NOT v_viva_ahora;
  v_reemplazo := TG_OP <> 'INSERT'
             AND v_viva_antes AND v_viva_ahora
             AND NEW.staff_id IS DISTINCT FROM OLD.staff_id;

  -- Cada aviso es (a quién, de qué encargo, si es alta). El reemplazo produce dos; el resto, uno.
  --
  -- La baja lleva el encargo VIEJO y el alta el nuevo, y no es una precaución vacía: nada en la
  -- base impide que un UPDATE directo mueva `engagement_id` —`save_engagement_assignments` no lo
  -- toca y su WHERE lo fija, pero eso es la aplicación, no una restricción—. Con los dos avisos
  -- armados sobre `NEW`, un movimiento entre encargos le decía al que sale que lo sacaron de un
  -- encargo donde nunca estuvo, y dejaba a los gerentes del encargo viejo sin enterarse.
  IF v_reemplazo THEN
    v_avisos := jsonb_build_array(
      jsonb_build_object('staff', OLD.staff_id, 'eng', OLD.engagement_id, 'alta', false),
      jsonb_build_object('staff', NEW.staff_id, 'eng', NEW.engagement_id, 'alta', true));
  ELSIF v_alta OR v_baja THEN
    v_avisos := jsonb_build_array(
      jsonb_build_object('staff', NEW.staff_id, 'eng', NEW.engagement_id, 'alta', v_alta));
  ELSE
    RETURN NULL;
  END IF;

  FOR v_aviso IN SELECT * FROM jsonb_array_elements(v_avisos)
  LOOP
    v_staff   := (v_aviso->>'staff')::uuid;
    v_eng     := (v_aviso->>'eng')::uuid;
    v_es_alta := (v_aviso->>'alta')::boolean;

    -- Encargo y persona se resuelven POR AVISO. En un reemplazo cada mitad nombra a una persona
    -- distinta —el texto que leen los gerentes es "asignaron a Fulano" / "sacaron a Mengano"— y,
    -- si además cambió el encargo, cada mitad habla del suyo.
    SELECT COALESCE(e.engagement_code, ''), COALESCE(e.engagement_name, '')
      INTO v_code, v_name
      FROM public.engagements e
     WHERE e.engagement_id = v_eng;

    SELECT COALESCE(s.first_name || ' ' || s.last_name, '')
      INTO v_who
      FROM public.staff s WHERE s.staff_id = v_staff;

    v_base := jsonb_build_object(
      'engagement_code', v_code,
      'engagement_name', v_name,
      'engagement_id',   v_eng,
      'staff_name',      v_who);

    -- El MISMO type_key con dos redacciones, porque el hecho se lee distinto según de qué lado
    -- estés: "te asignaron a X" vs "asignaron a Fulano a X". `context` es la clave reservada de
    -- i18next y el panel hace t(label_key, {...payload}), así que cada destinatario recibe su
    -- propia variante sin que el catálogo necesite cuatro tipos.
    PERFORM public.notify_staff('engagement.staffing.changed', v_staff,
              v_eng::text,
              v_base || jsonb_build_object('context',
                CASE WHEN v_es_alta THEN 'assigned' ELSE 'unassigned' END));

    FOR v_rec IN SELECT staff_id FROM public.notif_engagement_managers_all(v_eng)
    LOOP
      -- Al propio afectado no se le manda dos veces si además es gerente del encargo.
      IF v_rec.staff_id IS DISTINCT FROM v_staff THEN
        PERFORM public.notify_staff('engagement.staffing.changed', v_rec.staff_id,
                  v_eng::text,
                  v_base || jsonb_build_object('context',
                    CASE WHEN v_es_alta THEN 'team_assigned' ELSE 'team_unassigned' END));
      END IF;
    END LOOP;
  END LOOP;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_engagement_staffing_events fallo para % : %', NEW.assignment_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 3c) Horas: sin acuse propio (D-24) ni informativo a la conducción (D-25)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notify_timesheet_period_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_submitted boolean;
  v_withdrawn boolean;
  v_who       text;
  v_base      jsonb;
  v_approvers uuid[];
  v_rec       record;
  v_id        uuid;
BEGIN
  -- Sólo AFTER UPDATE: el período existe desde que el usuario carga la primera hora
  -- (`submit_timesheet_safe` falla con PERIOD_NOT_FOUND si no está), así que el envío es
  -- siempre un UPDATE. Un INSERT con `submitted_at` ya puesto es carga de datos, no un envío.
  v_submitted := OLD.submitted_at IS NULL     AND NEW.submitted_at IS NOT NULL;
  v_withdrawn := OLD.submitted_at IS NOT NULL AND NEW.submitted_at IS NULL;

  IF NOT (v_submitted OR v_withdrawn) THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(s.first_name || ' ' || s.last_name, '')
    INTO v_who
    FROM public.staff s WHERE s.staff_id = NEW.staff_id;

  v_base := jsonb_build_object(
    'period_id',   NEW.period_id,
    'week_start',  NEW.week_start_date,
    'week_number', NEW.week_number,
    'year',        NEW.year,
    'total_hours', NEW.total_hours,
    'staff_name',  v_who);

  -- D-24: el acuse del envío y del retiro propios ya no es campana ni correo: lo reemplaza el aviso emergente
  -- (toast) del frontend. timesheet.own_submit_confirmed queda dormido.

  IF v_withdrawn THEN
    RETURN NULL;
  END IF;

  -- ── A quien le toca aprobar ──
  -- `get_timesheet_approvers()` es la autoridad, y no las columnas del encargo: descarta a
  -- las categorías autoaprobadas y exige `timesheet_approval.approve` en el rol, así que un
  -- Socio puesto como `partner_id` sin ese permiso no entra (hoy es el caso: el permiso lo
  -- tienen admin y los tres gerentes). La lista se guarda para no volver a avisarles abajo.
  SELECT COALESCE(array_agg(g.approver_staff_id), '{}'::uuid[])
    INTO v_approvers
    FROM public.get_timesheet_approvers(NEW.staff_id, NEW.week_start_date) g;

  FOREACH v_id IN ARRAY v_approvers
  LOOP
    PERFORM public.notify_staff('timesheet.team_submitted_for_approval', v_id,
                                NEW.period_id::text, v_base);
  END LOOP;

  -- D-25: timesheet.weekly_submitted (informativo a la conducción que no aprueba) se quitó. El aprobador efectivo
  -- (get_timesheet_approvers, D-22) es el único que recibe aviso del envío.

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_timesheet_period_events fallo para % : %', NEW.period_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 3d) Encargos: entra y sale de cada cargo (D-26) y sin doble aviso al que entra (D-62)
-- ---------------------------------------------------------------------

-- O2/O3 (punto 2 de notif, 07/12/2026, R1-R3): el aviso del cargo (SQR, encargado, especialistas) sale cuando
-- el encargo ya está habilitado para trabajar, no en el alta. "Habilitado" es la misma regla que los grupos A y
-- B de list_loggable_engagements() (sin el override manual 4/5): una OT aprobada (normal o de emergencia) y no
-- rechazada por Riesgos, o un encargo sin OT que ya puede cargar horas (Cliente, o no-Cliente con la firma del
-- Socio).
CREATE OR REPLACE FUNCTION public.notif_engagement_is_workable(p_engagement_id uuid)
    RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  SELECT EXISTS (
           SELECT 1 FROM public.work_orders wo
            WHERE wo.engagement_id = p_engagement_id
              AND wo.approval_status = 'Approved'
              AND COALESCE(wo.risk_status, '') <> 'Rejected')
      OR EXISTS (
           SELECT 1 FROM public.engagements e
            WHERE e.engagement_id = p_engagement_id
              AND e.work_order_required IS FALSE
              AND (COALESCE(e.funcion, 1) = 1 OR e.partner_approval_status = 'approved'));
$BODY$;

COMMENT ON FUNCTION public.notif_engagement_is_workable(uuid) IS
  'O2/O3: ¿el encargo ya se puede trabajar? OT aprobada (normal o de emergencia) y no rechazada por Riesgos, o encargo sin OT de Cliente / no-Cliente con la firma del Socio. Misma regla que los grupos A y B de list_loggable_engagements, sin el override manual 4/5.';

-- Libera el aviso del cargo: SQR, encargado y los dos especialistas reciben UNA vez su "Te asignaron como ...".
-- Se omite el cargo vacío, a quien ya es socio o gerente del encargo (ya recibió "a tu cargo") y a quien ya tiene
-- ese aviso (leído o descartado incluido: la fila de notifications es el registro de emisión, igual que en los
-- emisores del cron), así que una segunda OT o una reaprobación no lo reenvían. Para los especialistas la clave
-- incluye el `context`: una misma persona que sea ITA y TAX recibe sus dos avisos, como siempre. Devuelve cuántos
-- avisos salieron.
CREATE OR REPLACE FUNCTION public.notif_engagement_assignment_release(p_engagement_id uuid)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_eng     record;
  v_cliente text;
  v_base    jsonb;
  v_rec     record;
  v_ctx     text;
  v_id      uuid;
  v_count   integer := 0;
BEGIN
  SELECT e.engagement_id, e.engagement_code, e.engagement_name, e.client_id,
         e.partner_id, e.manager_id, e.sqr_id, e.encargado_id,
         e.specialist_it_id, e.specialist_tax_id
    INTO v_eng
    FROM public.engagements e
   WHERE e.engagement_id = p_engagement_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  SELECT c.client_legal_name INTO v_cliente
    FROM public.clients c
   WHERE c.client_id = v_eng.client_id;

  v_base := jsonb_build_object(
    'engagement_code', COALESCE(v_eng.engagement_code, ''),
    'engagement_name', COALESCE(v_eng.engagement_name, ''),
    'client_name',     COALESCE(v_cliente, ''),
    'engagement_id',   v_eng.engagement_id);

  FOR v_rec IN
    SELECT t.sid, t.tipo, t.ctx
      FROM (VALUES (1, v_eng.sqr_id,           'engagement.sqr_assigned',        NULL::text),
                   (2, v_eng.encargado_id,     'engagement.encargado_assigned',  NULL::text),
                   (3, v_eng.specialist_it_id, 'engagement.specialist_assigned', 'it'),
                   (4, v_eng.specialist_tax_id,'engagement.specialist_assigned', 'tax')
           ) AS t(orden, sid, tipo, ctx)
     WHERE t.sid IS NOT NULL
     ORDER BY t.orden
  LOOP
    CONTINUE WHEN v_rec.sid IS NOT DISTINCT FROM v_eng.partner_id
               OR v_rec.sid IS NOT DISTINCT FROM v_eng.manager_id;
    v_ctx := v_rec.ctx;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.notifications n
       WHERE n.recipient_staff_id = v_rec.sid
         AND n.type_key           = v_rec.tipo
         AND n.entity_id          = p_engagement_id::text
         AND COALESCE(n.payload->>'context', '') = COALESCE(v_ctx, ''));

    v_id := public.notify_staff(v_rec.tipo, v_rec.sid, p_engagement_id::text,
              v_base || CASE WHEN v_ctx IS NULL THEN '{}'::jsonb
                             ELSE jsonb_build_object('context', v_ctx) END);
    IF v_id IS NOT NULL THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$BODY$;

COMMENT ON FUNCTION public.notif_engagement_assignment_release(uuid) IS
  'O2/O3: emite una vez el aviso "Te asignaron como ..." de SQR, encargado y especialistas ITA/TAX cuando el encargo queda habilitado para trabajar. Omite cargos vacíos, a socio y gerente (ya reciben engagement.created) y a quien ya tiene la fila. Devuelve cuántos avisos salieron.';

REVOKE ALL ON FUNCTION public.notif_engagement_is_workable(uuid)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_engagement_assignment_release(uuid)   FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notif_engagement_is_workable(uuid)        TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_engagement_assignment_release(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.notify_engagement_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_row      record;
  v_base     jsonb;
  v_rec      record;
  v_owners   boolean;
  v_finished boolean;
  v_cliente  text;
  v_id       uuid;
  v_cargo    text;
  v_solo_sale boolean;
  -- D-62: quien ya recibió el aviso de cambio de responsable no recibe además el de designación.
  v_owner_notified uuid[] := '{}';
  -- O2/O3: el aviso del cargo sale al habilitarse el encargo (notif_engagement_is_workable).
  v_workable boolean := false;
  v_released boolean := false;
BEGIN
  -- OLD en el borrado, NEW en todo lo demás: así el resto del cuerpo no repite el CASE.
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;

  -- El CLIENTE viaja en el payload porque es lo que ubica al encargo: "Auditoria Externa 2026"
  -- se repite entre clientes, y el correo de `engagement.specialist_assigned` sale SIN BOTÓN
  -- —el portafolio de 0828-185 no contempla a los especialistas—, así que el texto es lo único
  -- que el destinatario tiene para saber de qué encargo le hablan. `client_id` es NOT NULL, así que
  -- esto sólo queda vacío si el cliente se borró en la misma transacción.
  SELECT c.client_legal_name INTO v_cliente
    FROM public.clients c
   WHERE c.client_id = v_row.client_id;

  v_base := jsonb_build_object(
    'engagement_code', COALESCE(v_row.engagement_code, ''),
    'engagement_name', COALESCE(v_row.engagement_name, ''),
    'client_name',     COALESCE(v_cliente, ''),
    'engagement_id',   v_row.engagement_id);

  -- ── Borrado: sólo auditoría (la matriz se lo da a ADM con alcance firm) ──
  IF TG_OP = 'DELETE' THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_staff_by_roles(ARRAY['admin'])
    LOOP
      PERFORM public.notify_staff('engagement.deleted', v_rec.staff_id,
                                  v_row.engagement_id::text, v_base);
    END LOOP;
    RETURN NULL;
  END IF;

  -- ── Alta ──
  -- O2/O3 (07/12/2026, R1): "Nuevo encargo a tu cargo" es solo del socio y del gerente. SQR, encargado y
  -- especialistas reciben su aviso de cargo cuando el encargo se habilita (notif_engagement_assignment_release),
  -- que en el alta ocurre solo si ya nace habilitado (sin OT de Cliente, o sin OT y ya firmado).
  IF TG_OP = 'INSERT' THEN
    FOR v_rec IN SELECT DISTINCT x AS staff_id
                   FROM unnest(ARRAY[NEW.partner_id, NEW.manager_id]) AS x
                  WHERE x IS NOT NULL
    LOOP
      PERFORM public.notify_staff('engagement.created', v_rec.staff_id,
                                  NEW.engagement_id::text, v_base);
    END LOOP;

    IF public.notif_engagement_is_workable(NEW.engagement_id) THEN
      PERFORM public.notif_engagement_assignment_release(NEW.engagement_id);
    END IF;
  END IF;

  -- ── Cambio de responsables ──
  -- En el alta NO se emite: "cambiaron los responsables" de un encargo que acaba de nacer no
  -- es un hecho — para eso está `engagement.created`.
  IF TG_OP = 'UPDATE' THEN
    v_owners := NEW.partner_id        IS DISTINCT FROM OLD.partner_id
             OR NEW.manager_id        IS DISTINCT FROM OLD.manager_id
             OR NEW.sqr_id            IS DISTINCT FROM OLD.sqr_id
             OR NEW.encargado_id      IS DISTINCT FROM OLD.encargado_id
             OR NEW.specialist_it_id  IS DISTINCT FROM OLD.specialist_it_id
             OR NEW.specialist_tax_id IS DISTINCT FROM OLD.specialist_tax_id;

    IF v_owners THEN
      -- D-26: UN aviso por persona y guardado, a quien ENTRA y a quien SALE de cada cargo, con
      -- payload.changes = [{role, direction: in|out}]. Los admin reciben solo campana (alcance firm) y
      -- sin cambios propios.
      FOR v_rec IN
        WITH cargos AS (
          SELECT 'partner'::text AS cargo, OLD.partner_id AS antes, NEW.partner_id AS despues
          UNION ALL SELECT 'manager',        OLD.manager_id,        NEW.manager_id
          UNION ALL SELECT 'sqr',            OLD.sqr_id,            NEW.sqr_id
          UNION ALL SELECT 'encargado',      OLD.encargado_id,      NEW.encargado_id
          UNION ALL SELECT 'specialist_it',  OLD.specialist_it_id,  NEW.specialist_it_id
          UNION ALL SELECT 'specialist_tax', OLD.specialist_tax_id, NEW.specialist_tax_id
        ), mov AS (
          SELECT c.despues AS sid, c.cargo, 'in'::text AS dir
            FROM cargos c
           WHERE c.despues IS NOT NULL AND c.despues IS DISTINCT FROM c.antes
             -- R16: un rol con concesión `own` de este tipo recibe solo el aviso de SALIDA; su entrada la cubre `*_assigned`.
             AND NOT EXISTS (SELECT 1
                               FROM public.staff s2
                               JOIN public.user_roles ur2 ON ur2.user_id = s2.auth_user_id
                               JOIN public.notification_role_types nrt2 ON nrt2.role_key = ur2.role_key
                              WHERE s2.staff_id = c.despues
                                AND nrt2.type_key = 'engagement.owners.changed'
                                AND nrt2.scope_key = 'own')
          UNION ALL
          SELECT c.antes, c.cargo, 'out'
            FROM cargos c WHERE c.antes IS NOT NULL AND c.antes IS DISTINCT FROM c.despues
        )
        SELECT m.sid AS staff_id,
               jsonb_agg(jsonb_build_object('role', m.cargo, 'direction', m.dir) ORDER BY m.cargo, m.dir) AS changes
          FROM mov m
         GROUP BY m.sid
        UNION ALL
        SELECT a.staff_id, '[]'::jsonb
          FROM public.notif_staff_by_roles(ARRAY['admin']) a
         WHERE NOT EXISTS (SELECT 1 FROM mov m2 WHERE m2.sid = a.staff_id)
      LOOP
        SELECT COALESCE((SELECT c->>'role' FROM jsonb_array_elements(v_rec.changes) c WHERE c->>'direction' = 'in' LIMIT 1),
                        (SELECT c->>'role' FROM jsonb_array_elements(v_rec.changes) c LIMIT 1)),
               NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_rec.changes) c WHERE c->>'direction' = 'in')
          INTO v_cargo, v_solo_sale;
        v_solo_sale := COALESCE(v_solo_sale, false) AND v_cargo IS NOT NULL;

        v_id := public.notify_staff('engagement.owners.changed', v_rec.staff_id,
                  NEW.engagement_id::text,
                  v_base || jsonb_build_object('changes', v_rec.changes)
                  || CASE WHEN v_cargo IS NULL THEN '{}'::jsonb
                          ELSE jsonb_build_object('role_code', v_cargo, 'role_label', CASE v_cargo
                                 WHEN 'partner'        THEN 'Socio'
                                 WHEN 'manager'        THEN 'Gerente general'
                                 WHEN 'sqr'            THEN 'SQR'
                                 WHEN 'encargado'      THEN 'Encargado'
                                 WHEN 'specialist_it'  THEN 'Gerente especialista ITA'
                                 WHEN 'specialist_tax' THEN 'Gerente especialista TAX'
                                 ELSE v_cargo END) END
                  || CASE WHEN v_solo_sale THEN jsonb_build_object('context', 'out') ELSE '{}'::jsonb END);
        -- R16: el aviso de SOLO salida no cubre ninguna designación: si esa persona entró a otro cargo en el mismo guardado
        -- y su entrada se excluyó arriba (rol `own`), su `*_assigned` no debe suprimirse por D-62.
        IF v_id IS NOT NULL AND NOT v_solo_sale THEN
          v_owner_notified := array_append(v_owner_notified, v_rec.staff_id);
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- ── "Te asignaron como SQR / Encargado / Especialista" (alcance `own`) ──
  -- O2/O3 (07/12/2026, R1-R3): solo con el encargo YA habilitado para trabajar (notif_engagement_is_workable).
  -- Antes de eso no sale ninguno, ni en el alta ni al reasignar: cuando el encargo se habilita los emite
  -- notif_engagement_assignment_release con los titulares vigentes (decisión del operador del 10/09/2026, que los
  -- emitía en el alta, queda reemplazada). Quien ya recibió el aviso de cambio de responsable no recibe además el
  -- de designación (D-62).
  IF TG_OP = 'UPDATE' THEN
    v_workable := public.notif_engagement_is_workable(NEW.engagement_id);

    -- Habilitación por el propio encargo (sin OT): pasó a poder trabajarse con este guardado y no hay una OT
    -- aprobada que ya la hubiera liberado. La habilitación por OT la libera notify_work_order_events.
    IF v_workable
       AND NOT (OLD.work_order_required IS FALSE
                AND (COALESCE(OLD.funcion, 1) = 1 OR OLD.partner_approval_status = 'approved'))
       AND NOT EXISTS (SELECT 1 FROM public.work_orders wo
                        WHERE wo.engagement_id = NEW.engagement_id
                          AND wo.approval_status = 'Approved'
                          AND COALESCE(wo.risk_status, '') <> 'Rejected') THEN
      PERFORM public.notif_engagement_assignment_release(NEW.engagement_id);
      v_released := true;
    END IF;

    IF v_workable AND NOT v_released THEN
      IF NEW.sqr_id IS NOT NULL
         AND NEW.sqr_id IS DISTINCT FROM OLD.sqr_id
         AND NOT (NEW.sqr_id = ANY (v_owner_notified)) THEN
        PERFORM public.notify_staff('engagement.sqr_assigned', NEW.sqr_id,
                                    NEW.engagement_id::text, v_base);
      END IF;

      IF NEW.encargado_id IS NOT NULL
         AND NEW.encargado_id IS DISTINCT FROM OLD.encargado_id
         AND NOT (NEW.encargado_id = ANY (v_owner_notified)) THEN
        PERFORM public.notify_staff('engagement.encargado_assigned', NEW.encargado_id,
                                    NEW.engagement_id::text, v_base);
      END IF;

      -- Y lo mismo para los dos gerentes ESPECIALISTAS (D-43). Sin esto, al Gerente ESPECIALISTA
      -- ITA/TAX solo le llegaba `engagement.owners.changed` —"Cambiaron los responsables del
      -- encargo"—, el mismo aviso generico que recibe cuando cambian al Socio o al SQR: tenia que
      -- abrir el encargo para saber si el cambio era sobre el.
      --
      -- UN tipo y no dos, con la especialidad en `context`: el hecho es identico y lo unico que
      -- cambia es la palabra. Mismo criterio que D-09 con `days_left`.
      IF NEW.specialist_it_id IS NOT NULL
         AND NEW.specialist_it_id IS DISTINCT FROM OLD.specialist_it_id
         AND NOT (NEW.specialist_it_id = ANY (v_owner_notified)) THEN
        PERFORM public.notify_staff('engagement.specialist_assigned', NEW.specialist_it_id,
                  NEW.engagement_id::text, v_base || jsonb_build_object('context', 'it'));
      END IF;

      IF NEW.specialist_tax_id IS NOT NULL
         AND NEW.specialist_tax_id IS DISTINCT FROM OLD.specialist_tax_id
         AND NOT (NEW.specialist_tax_id = ANY (v_owner_notified)) THEN
        PERFORM public.notify_staff('engagement.specialist_assigned', NEW.specialist_tax_id,
                  NEW.engagement_id::text, v_base || jsonb_build_object('context', 'tax'));
      END IF;
    END IF;
  END IF;

  -- ── Finalización ──
  -- La señal es el override llegando a 7, venga del cron nocturno
  -- (finalize_due_engagements) o del trigger BEFORE recompute_engagement_finalization, que
  -- lo fija en cualquier UPDATE cuya fecha fin ya pasó. Las dos vías terminan acá.
  v_finished := NEW.engagement_state_override = 7
            AND (TG_OP = 'INSERT' OR OLD.engagement_state_override IS DISTINCT FROM 7);

  IF v_finished THEN
    -- Conducción + equipo vigente. Es el único evento del módulo que baja hasta los
    -- asistentes, y por eso el único que necesita la tabla de staffing.
    FOR v_rec IN
      SELECT staff_id FROM public.notif_staff_by_roles(ARRAY['admin'])
      UNION
      SELECT staff_id FROM public.notif_engagement_owners(NEW.engagement_id)
      UNION
      SELECT staff_id FROM public.notif_engagement_staffed(NEW.engagement_id)
    LOOP
      PERFORM public.notify_staff('engagement.finalized', v_rec.staff_id,
                NEW.engagement_id::text,
                v_base || jsonb_build_object('end_date', NEW.end_date));
    END LOOP;
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_engagement_events fallo para % : %', v_row.engagement_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 3e) Clientes (D-28, D-29): inmediato, con copia de constancia
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notify_client_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_base        jsonb;
  v_rec         record;
  v_deactivated boolean;
  v_society     uuid;
  c_firma constant text[] := ARRAY['senior_partner'];
  -- 1028-211: quien activa clientes. notif_staff_by_roles_in_society deja a admin siempre y a los dos roles con
  -- alcance por sociedad solo si son de la sociedad pedida.
  c_activadores constant text[] := ARRAY['admin', 'accounting_manager', 'collections_analyst'];
BEGIN
  v_base := jsonb_build_object(
    'client_id',         NEW.client_id,
    'client_legal_name', COALESCE(NEW.client_legal_name, ''),
    -- ETL fase 1: la columna se llama tax_id; la clave del payload sigue siendo unique_tax_id
    -- (contrato histórico de las plantillas y de rpc-notificaciones-fase1).
    'unique_tax_id',     COALESCE(NEW.tax_id, ''));

  -- ── Alta (D-37) ──
  IF TG_OP = 'INSERT' THEN
    FOR v_rec IN
      SELECT staff_id FROM public.notif_staff_by_roles(c_firma)
      UNION
      -- El creador. Va por UNION y no con un IF aparte para que no reciba dos filas si
      -- además es el Senior Partner.
      SELECT NEW.created_by_staff_id WHERE NEW.created_by_staff_id IS NOT NULL
    LOOP
      PERFORM public.notify_staff('client.created', v_rec.staff_id,
                                  NEW.client_id::text, v_base);
    END LOOP;

    -- 1028-211: el alta de quien no tiene client.activate nace inactiva (trg_clients_enforce_activation) y
    -- espera a que la active Cobranzas o Contabilidad de la sociedad del creador, o admin. Creador sin
    -- sociedad: solo admin. El aviso nombra al creador para que sepan a quién preguntar.
    IF NOT COALESCE(NEW.is_active, true) THEN
      PERFORM public.notif_client_pending_activation(NEW.created_by_staff_id, NEW.client_id, v_base);
    END IF;
    RETURN NULL;
  END IF;

  -- ── Activación (1028-211) ──
  -- Al creador (para que sepa que ya puede abrir encargos) y a quien activa, solo por campana. La sociedad es la
  -- de los encargos del cliente; si todavía no tiene, la del creador.
  -- La activación no cuenta además como edición.
  IF NOT COALESCE(OLD.is_active, true) AND COALESCE(NEW.is_active, true) THEN
    FOR v_rec IN
      SELECT NEW.created_by_staff_id AS staff_id WHERE NEW.created_by_staff_id IS NOT NULL
      UNION
      SELECT a.staff_id
        FROM (SELECT DISTINCT e.society_id FROM public.engagements e WHERE e.client_id = NEW.client_id
              UNION
              SELECT s.society_id FROM public.staff s
               WHERE s.staff_id = NEW.created_by_staff_id
                 AND NOT EXISTS (SELECT 1 FROM public.engagements e WHERE e.client_id = NEW.client_id)) soc
        CROSS JOIN LATERAL public.notif_staff_by_roles_in_society(c_activadores, soc.society_id) a
      UNION
      -- admin aunque no haya ninguna sociedad (cliente de la carga ETL sin creador ni encargos).
      SELECT staff_id FROM public.notif_staff_by_roles(ARRAY['admin'])
    LOOP
      PERFORM public.notify_staff('client.activated', v_rec.staff_id, NEW.client_id::text,
        v_base || jsonb_build_object('activated_by_name',
          (SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
             FROM public.staff s WHERE s.staff_id = NEW.activated_by_staff_id)));
    END LOOP;
    RETURN NULL;
  END IF;

  -- ── Rechazo (docs/plan-rechazo-cliente-consolidado.md §7.2) ──
  -- reject_client registró el rechazo: solo al creador, con el motivo, para que corrija y reenvíe. Los demás
  -- activadores no reciben aviso (reject_client ya les retiró client.pending_activation).
  IF OLD.rejected_at IS NULL AND NEW.rejected_at IS NOT NULL THEN
    IF NEW.created_by_staff_id IS NOT NULL THEN
      PERFORM public.notif_notify_with_cc('client.rejected', ARRAY[NEW.created_by_staff_id], NEW.client_id::text,
        v_base || jsonb_build_object(
          'rejection_reason', NEW.rejection_reason,
          'rejected_by_name',
            (SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
               FROM public.staff s WHERE s.staff_id = NEW.rejected_by_staff_id)),
        -- D-29: quien rechazó recibe la copia de constancia.
        CASE WHEN NEW.rejected_by_staff_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[NEW.rejected_by_staff_id] END);
    END IF;
    RETURN NULL;
  END IF;

  -- ── Reenvío ──
  -- El creador corrigió su cliente Rechazado (save_client_with_contacts borró el rechazo) y sigue inactivo: vuelve a
  -- Pendiente y se avisa de nuevo a quienes activan, como en el alta, con el motivo anterior. No cuenta como edición.
  IF OLD.rejected_at IS NOT NULL AND NEW.rejected_at IS NULL AND NOT COALESCE(NEW.is_active, true) THEN
    PERFORM public.notif_client_pending_activation(NEW.created_by_staff_id, NEW.client_id,
      v_base || jsonb_build_object('context', 'resubmitted',
                                   'previous_rejection_reason', OLD.rejection_reason));
    RETURN NULL;
  END IF;

  -- ── Inactivación ──
  -- `is_active` es NULLABLE con DEFAULT true, así que se compara con COALESCE: un NULL
  -- heredado no debe leerse como "estaba inactivo" y tragarse el aviso.
  v_deactivated := COALESCE(OLD.is_active, true) AND NOT COALESCE(NEW.is_active, true);

  IF v_deactivated THEN
    FOR v_rec IN
      SELECT staff_id FROM public.notif_staff_by_roles(c_firma)
      UNION
      SELECT staff_id FROM public.notif_client_assigned(NEW.client_id)
    LOOP
      PERFORM public.notify_staff('client.deactivated', v_rec.staff_id,
                                  NEW.client_id::text, v_base);
    END LOOP;

    -- La inactivación NO cuenta además como edición: es el mismo UPDATE y el aviso
    -- específico ya salió, con más audiencia que el genérico.
    RETURN NULL;
  END IF;

  -- ── Edición (D-04) ──
  -- Cualquier cambio de la ficha, sin filtrar por campo: la matriz se lo da sólo a los
  -- gerentes del cliente, que son pocos y para quienes el dato es de trabajo. Se exige un
  -- cambio real —no basta con que corra el UPDATE— porque un "guardar sin tocar nada" no es
  -- una edición y el formulario permite guardar sin cambios.
  --
  -- `updated_at` SE EXCLUYE DE LA COMPARACIÓN, y es la mitad que hace falta para que la frase
  -- de arriba sea cierta. `update_clients_updated_at` es un trigger BEFORE UPDATE que le pone
  -- `now()` en CADA update, así que para cuando corre este AFTER la fila nueva SIEMPRE difiere
  -- de la vieja: `NEW IS DISTINCT FROM OLD` a secas da true siempre y le manda un aviso a cada
  -- gerente por cada guardado, cambie algo o no.
  --
  -- Se compara sobre jsonb menos esa clave en vez de enumerar columnas: la lista se
  -- desactualiza en cuanto alguien agrega un campo a `clients`, y el modo de fallar es
  -- silencioso — dejaría de avisar de un campo nuevo sin que nada lo acuse.
  IF to_jsonb(NEW) - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'updated_at' THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_client_assigned(NEW.client_id)
    LOOP
      PERFORM public.notify_staff('client.updated', v_rec.staff_id,
                                  NEW.client_id::text, v_base);
    END LOOP;
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_client_events fallo para % : %', NEW.client_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 3f) Órdenes de trabajo (base: 0722_160): Riesgos, rechazos y plan de pagos (D-30, D-31, D-32, D-40, D-52)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notify_work_order_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_code       text;
  v_funcion    smallint;
  v_is_client  boolean;
  v_base       jsonb;
  v_rec        record;
  v_submitted  boolean;
  v_rev_socio  boolean;
  v_rev_risk   boolean;
  v_resubmit   boolean;
  v_to_risk    boolean;
  v_emergency  boolean;
  v_inst_count integer;
  -- D-30: el envío y el reenvío a Riesgos son del supervisor; el Socio de Riesgos solo recibe la firma del paso 2.
  c_riesgos       constant text[] := ARRAY['risk_supervisor'];
  c_socio_riesgos constant text[] := ARRAY['risk_partner'];
BEGIN
  SELECT COALESCE(e.engagement_code, ''), e.funcion INTO v_code, v_funcion
    FROM public.engagements e
   WHERE e.engagement_id = NEW.engagement_id;

  -- engagement_code lo pinta el panel como chip (notificationMeta); engagement_id no se usa
  -- hoy en la ruta —el destino es /work-orders/<wo_id>— pero deja el encargo a mano para
  -- cuando la Fase 3.c linkee al detalle del encargo.
  v_base := jsonb_build_object(
    'engagement_code', v_code,
    'engagement_id',   NEW.engagement_id,
    'currency',        NEW.currency);

  -- 0722-160: Cliente es la unica funcion con pista de Riesgos. COALESCE trata funcion NULL
  -- como Cliente, que es el default historico de la columna.
  v_is_client := COALESCE(v_funcion, 1) = 1;

  -- ── Discriminadores ──
  v_submitted := NEW.approval_status = 'Pending_Approval'
             AND OLD.approval_status IN ('Draft', 'Rejected');

  -- La reversión se detecta por la marca de la pista APAGÁNDOSE, no por approval_status:
  -- useRevertSocioApproval/useRevertRiskApproval limpian la firma en la primera sentencia y
  -- reabren la OT en la segunda, y sólo la primera distingue una reversión de un rechazo.
  v_rev_socio := OLD.approved_at      IS NOT NULL AND NEW.approved_at      IS NULL;
  v_rev_risk  := v_is_client AND OLD.risk_approved_at IS NOT NULL AND NEW.risk_approved_at IS NULL;

  -- Reenvío de datos de riesgo tras un veredicto (rechazo, o compleción de los datos que
  -- quedaron pendientes de una aprobación de emergencia).
  v_resubmit := v_is_client
            AND NEW.risk_status = 'Pending'
            AND OLD.risk_status IN ('Rejected', 'Emergency_Approved');

  -- Entrada a la cola de Riesgos. Dos caminos, y ninguno es una transición de risk_status:
  --   * el envío inicial —risk_status ya venía en 'Pending' por DEFAULT, así que no cambia—;
  --   * la reversión de la aprobación de Riesgos (D-23), que devuelve trabajo a esa cola.
  --
  -- `NOT v_resubmit` es obligatorio y no una precaución: useSubmitWorkOrder con
  -- `resetRiskToPending` (reenvío tras un rechazo de Riesgos) cumple las dos condiciones a la
  -- vez, y sin esto el Supervisor recibiría el aviso de entrada Y el de reenvío por el mismo
  -- hecho. Gana el más específico.
  -- El COALESCE no es cosmético: es el único NOT de los discriminadores, y un NULL bajo un
  -- NOT vuelve NULL toda la condición y se traga un aviso legítimo. Los demás se evalúan en
  -- positivo, donde NULL ya se comporta como false (que es lo que queremos: fail-closed).
  --
  -- 0722-160: en una OT administrativa `risk_status = 'Pending'` significa "no aplica", no
  -- "en cola". enforce_administrative_work_order_rules() es BEFORE y lo fuerza a 'Pending'
  -- antes de que este trigger (AFTER) lo lea, asi que sin `v_is_client` TODO envio
  -- administrativo avisaba por panel y correo a risk_partner/risk_supervisor sobre una pista
  -- que la feature elimino y que la UI ni siquiera muestra.
  --
  -- Review fix (Codex, 2da vuelta): el gate NO alcanza con ponerlo aca. `v_resubmit` y
  -- `v_rev_risk` alimentan wo.risk.resubmitted y wo.approval_reverted, y las reparaciones de
  -- datos de mas abajo (bajan risk_status a 'Pending' y limpian risk_approved_at en OTs
  -- administrativas historicas) cumplen las dos condiciones. Por eso los tres discriminadores
  -- de la pista de Riesgos llevan `v_is_client`, no solo este.
  v_to_risk := v_is_client
           AND NEW.risk_status = 'Pending'
           AND ((v_submitted AND OLD.approval_status = 'Draft') OR v_rev_risk)
           AND NOT COALESCE(v_resubmit, false);
  -- 10/12/2026 (a pedido del operador): el reenvio tras un rechazo del SOCIO (Rejected -> Pending_Approval) no vuelve a
  -- avisar a Riesgos. Riesgos no habia dictaminado (risk_status sigue en Pending) y ya tenia la OT en su cola desde el
  -- envio inicial; un segundo "pendiente de revision" por la misma OT es ruido. El reenvio tras un rechazo de RIESGOS
  -- sigue por v_resubmit (wo.risk.resubmitted).

  -- Emergencia = el gerente envió SIN datos de riesgo, justificando. Es la misma condición
  -- que habilita el flujo de dos firmas en el frontend.
  v_emergency := NEW.risk_level IS NULL
             AND NULLIF(btrim(COALESCE(NEW.emergency_justification, '')), '') IS NOT NULL;

  -- ── Envío a aprobación del Socio ──
  IF v_submitted THEN
    -- D-32: el plan de pagos no tiene aviso propio hasta que exista su aprobación por Contabilidad
    -- (wo.payment_plan.pending_approval queda dormido). El aviso de firma del Socio indica que la OT trae cuotas.
    SELECT COUNT(*) INTO v_inst_count FROM public.wo_payment_installments i WHERE i.wo_id = NEW.wo_id;

    FOR v_rec IN SELECT staff_id FROM public.notif_engagement_partners(NEW.engagement_id)
    LOOP
      PERFORM public.notify_staff('wo.submitted_partner', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('status', NEW.approval_status,
                                             'has_installments', v_inst_count > 0,
                                             'installment_count', v_inst_count));
    END LOOP;
  END IF;

  -- ── Entrada a la cola de Riesgos (absorbe assessment_assigned/emergency, D-10) ──
  IF v_to_risk THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_staff_by_roles(c_riesgos)
    LOOP
      -- `context` no es un dato mas: es la clave reservada de i18next. El panel hace
      -- t(label_key, {...payload}), asi que un payload con context='emergency' resuelve
      -- `notifications.types.wo.submitted_risk_emergency` y, si esa clave no existe, cae
      -- sola a la base. Asi una variante de texto no necesita un tipo nuevo en la matriz.
      PERFORM public.notify_staff('wo.submitted_risk', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('risk_level', NEW.risk_level)
                       || CASE WHEN v_emergency
                               THEN jsonb_build_object('context', 'emergency')
                               ELSE '{}'::jsonb END);
    END LOOP;
  END IF;

  -- ── Reenvío de los datos de evaluación ──
  IF v_resubmit THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_staff_by_roles(c_riesgos)
    LOOP
      PERFORM public.notify_staff('wo.risk.resubmitted', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('risk_level', NEW.risk_level));
    END LOOP;
  END IF;

  -- ── Firma del Socio ──
  -- Se compara el timestamp y no `IS NULL -> IS NOT NULL`: un rechazo NO limpia approved_at,
  -- así que tras rechazar y reenviar la segunda firma dejaría la marca ya no-nula y un
  -- chequeo de nulidad se la perdería.
  IF NEW.approved_at IS NOT NULL AND OLD.approved_at IS DISTINCT FROM NEW.approved_at THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_engagement_managers(NEW.engagement_id)
    LOOP
      PERFORM public.notify_staff('wo.approved_partner', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('status', 'Approved'));
    END LOOP;
  END IF;

  -- ── Rechazo del Socio ──
  IF NEW.approval_status = 'Rejected'
     AND OLD.approval_status IS DISTINCT FROM 'Rejected' THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_engagement_managers(NEW.engagement_id)
    LOOP
      PERFORM public.notify_staff('wo.rejected_partner', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('status', 'Rejected',
                                             'reason', COALESCE(NEW.notes, '')));
    END LOOP;
  END IF;

  -- ── Veredicto de Riesgos ──
  -- Cubre las DOS formas de aprobar: la normal ('Approved') y la de emergencia
  -- ('Emergency_Approved', las dos firmas). Decisión del operador 2026-09-10 (D-25): en la
  -- rama de emergencia el Gerente recibe los dos avisos —"Riesgos aprobó la OT" y
  -- "Emergencia aprobada: 7 días para completar"— porque son dos hechos distintos: uno
  -- desbloquea la OT, el otro le abre un plazo con trabajo pendiente.
  --
  -- El `status` va desde la columna y no como literal: así el badge del panel dice
  -- "Aprobada por emergencia" y no miente diciendo "Aprobada" a secas.
  IF NEW.risk_status IN ('Approved', 'Emergency_Approved')
     AND OLD.risk_status IS DISTINCT FROM NEW.risk_status THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_engagement_managers(NEW.engagement_id)
    LOOP
      PERFORM public.notify_staff('wo.approved_risk', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('status', NEW.risk_status));
    END LOOP;
  END IF;

  -- ── Liberación del aviso del cargo (O2/O3, 07/12/2026, R1/R2) ──
  -- La OT pasa a 'Approved' (aprobación normal o de emergencia: la misma condición que habilita cargar horas) y
  -- Riesgos no la rechazó: el encargo queda habilitado y SQR, encargado y especialistas reciben su "Te asignaron
  -- como ...". La segunda OT o una reaprobación no reenvían (notif_engagement_assignment_release es idempotente).
  -- Un fallo aquí no debe tumbar los avisos de la OT: se aísla en su propio bloque.
  IF NEW.approval_status = 'Approved' AND OLD.approval_status IS DISTINCT FROM 'Approved'
     AND COALESCE(NEW.risk_status, '') <> 'Rejected' THEN
    BEGIN
      PERFORM public.notif_engagement_assignment_release(NEW.engagement_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'notif release fallo para encargo % (OT %): %', NEW.engagement_id, NEW.wo_id, SQLERRM;
    END;
  END IF;

  -- El rechazo de Riesgos sube más arriba que la aprobación: la matriz se lo manda también a
  -- socios y directores, porque frena la OT entera.
  IF NEW.risk_status = 'Rejected' AND OLD.risk_status IS DISTINCT FROM 'Rejected' THEN
    FOR v_rec IN
      -- D-31/D-60: el rechazo de Riesgos es solo del gerente general, al instante.
      SELECT staff_id FROM public.notif_engagement_managers(NEW.engagement_id)
    LOOP
      PERFORM public.notify_staff('wo.rejected_risk', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('status', 'Rejected',
                                             'reason', COALESCE(NEW.risk_notes, '')));
    END LOOP;
  END IF;

  -- ── Reversión de Admin (cualquiera de las dos pistas) ──
  IF v_rev_socio OR v_rev_risk THEN
    FOR v_rec IN
      SELECT staff_id FROM public.notif_engagement_partners(NEW.engagement_id)
      UNION
      SELECT staff_id FROM public.notif_engagement_managers(NEW.engagement_id)
    LOOP
      -- `context` = la pista revertida, para que el texto diga cual (ver la nota de
      -- submitted_risk). Si algun dia se revierten las dos en una sola sentencia gana
      -- 'partner'; la clave base es generica y sirve igual.
      PERFORM public.notify_staff('wo.approval_reverted', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object(
                  'context', CASE WHEN v_rev_socio THEN 'partner' ELSE 'risk' END,
                  'status',  NEW.approval_status));
    END LOOP;
  END IF;

  -- ── Emergencia: paso 1 (firma de Riesgos) ──
  IF NEW.emergency_review_at IS NOT NULL
     AND OLD.emergency_review_at IS DISTINCT FROM NEW.emergency_review_at THEN
    -- D-40/D-52: el aviso es para quien firma el paso 2 (Socio de Riesgos), por campana y correo.
    FOR v_rec IN SELECT staff_id FROM public.notif_staff_by_roles(c_socio_riesgos)
    LOOP
      PERFORM public.notify_staff('wo.emergency.step1_done', v_rec.staff_id, NEW.wo_id::text,
                v_base);
    END LOOP;
  END IF;

  -- ── Emergencia: paso 2 firmado -> arranca el plazo de 7 días ──
  -- La señal es `emergency_deadline_at` encendiéndose, que es lo que escribe la segunda firma
  -- (useApproveEmergencyPartner). El aviso dice "tenés 7 días para completar los datos", así
  -- que su dueño es el reloj, no la firma.
  IF NEW.emergency_deadline_at IS NOT NULL
     AND OLD.emergency_deadline_at IS DISTINCT FROM NEW.emergency_deadline_at THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_engagement_managers(NEW.engagement_id)
    LOOP
      PERFORM public.notify_staff('wo.emergency.created', v_rec.staff_id, NEW.wo_id::text,
                v_base || jsonb_build_object('deadline', NEW.emergency_deadline_at,
                                             'status',   NEW.risk_status));
    END LOOP;
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_work_order_events fallo para % : %', NEW.wo_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 5a) Cuotas: no confirmada (D-35) y facturada o realizada (D-36)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notif_installment_rescheduled(
    p_row      public.wo_payment_installments,
    p_old_date date,
    p_reason   text)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_actor uuid := public.get_my_staff_id();
  v_code  text;
  v_curr  text;
  v_eng   uuid;
  v_rec   record;
  v_sent  integer := 0;
  -- record_installment_confirmation(false) lo enciende en su transaccion: la reprogramacion es del "no confirma".
  v_nc    constant boolean := COALESCE(current_setting('app.installment_not_confirmed', true), '') = 'on';
  v_client text;
BEGIN
  -- 2026-12-22 (pedido de Cobranzas): el correo de la cuota nombra al cliente (razon social).
  SELECT e.engagement_id, COALESCE(e.engagement_code, ''), w.currency, cl.client_legal_name
    INTO v_eng, v_code, v_curr, v_client
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
    LEFT JOIN public.clients cl ON cl.client_id = e.client_id
   WHERE w.wo_id = p_row.wo_id;

  -- D-35: "cliente no confirma" = UN aviso con la fecha nueva, a Cobranzas, con copia al gerente. No se emite
  -- ademas el aviso de reprogramacion.
  IF v_nc THEN
    RETURN public.notif_notify_with_cc(
      'wo.installment.not_confirmed',
      ARRAY(SELECT a.staff_id FROM public.notif_staff_by_roles_in_society(ARRAY['collections_analyst'], public.wo_society_id(p_row.wo_id)) a),
      p_row.wo_id::text,
      jsonb_build_object('engagement_code',    v_code,
                         'engagement_id',      v_eng,
                         'client_name',        v_client,
                         'currency',           v_curr,
                         'installment_id',     p_row.installment_id,
                         'installment_number', p_row.installment_number,
                         'amount',             p_row.amount,
                         'old_date',           p_old_date,
                         'new_date',           p_row.current_invoice_date,
                         'reason',             p_reason),
      CASE WHEN v_actor IS NULL THEN '{}'::uuid[] ELSE ARRAY[v_actor] END);
  END IF;

  FOR v_rec IN
    SELECT staff_id FROM public.notif_engagement_partners(v_eng)
    UNION
    SELECT staff_id FROM public.notif_staff_by_roles_in_society(ARRAY['accounting_manager', 'collections_analyst'], public.wo_society_id(p_row.wo_id))
  LOOP
    CONTINUE WHEN v_actor IS NOT NULL AND v_rec.staff_id = v_actor;

    IF public.notify_staff('wo.installment.rescheduled', v_rec.staff_id,
         p_row.wo_id::text,
         jsonb_build_object('engagement_code',    v_code,
                            'engagement_id',      v_eng,
                            'client_name',        v_client,
                            'currency',           v_curr,
                            'installment_id',     p_row.installment_id,
                            'installment_number', p_row.installment_number,
                            'amount',             p_row.amount,
                            'old_date',           p_old_date,
                            'new_date',           p_row.current_invoice_date,
                            'reason',             p_reason)) IS NOT NULL THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$BODY$;

CREATE OR REPLACE FUNCTION public.notify_wo_installment_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_code text;
  v_curr text;
  v_rec  record;
  -- Cobranzas Fase 2 (Q14/Q46): el aviso de cambio de estado de una CUOTA es del circuito de
  -- cobranza -- Gerente de Contabilidad y Analista de Cobranzas. El Analista de Contabilidad
  -- sale (solo hace solicitudes de fondos). OJO: la otra constante con el mismo nombre, en el
  -- disparador de FONDOS de este mismo archivo, SI sigue siendo gerente + analista contable.
  c_contabilidad constant text[] := ARRAY['accounting_manager', 'collections_analyst'];
  v_actor uuid := public.get_my_staff_id();
  v_client text;
  -- Facturar sin solicitud: el motivo (NULL en cualquier otra transicion) y quien facturo.
  v_without text;
  v_actor_name text;
  v_partner uuid;
  v_row_curr text;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;

  -- 2026-12-22 (pedido de Cobranzas): el correo de la cuota nombra al cliente (razon social).
  SELECT COALESCE(e.engagement_code, ''), w.currency, cl.client_legal_name
    INTO v_code, v_curr, v_client
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
    LEFT JOIN public.clients cl ON cl.client_id = e.client_id
   WHERE w.wo_id = NEW.wo_id;

  -- entity_id = wo_id, no installment_id: la cuota no tiene pantalla propia, se edita dentro
  -- de la pestaña "Plan de pagos" de su OT.
  FOR v_rec IN SELECT staff_id FROM public.notif_staff_by_roles_in_society(c_contabilidad, public.wo_society_id(NEW.wo_id))
  LOOP
    -- 2026-10-21: a quien movio la cuota no se le avisa de su propio clic. El aviso sigue
    -- siendo DEPARTAMENTAL -- su valor es que la OTRA persona del circuito se entere-- pero
    -- quien factura treinta cuotas en una manana se comia treinta campanazos propios, y eso
    -- enterraba lo que si importa: una nota del encargo, una reprogramacion. Es la misma regla
    -- que ya seguian todos los avisos de las fases 3, 4, 7 y 9.
    CONTINUE WHEN v_actor IS NOT NULL AND v_rec.staff_id = v_actor;

    PERFORM public.notify_staff('wo.installment.status_changed', v_rec.staff_id,
              NEW.wo_id::text,
              jsonb_build_object(
                'engagement_code',     v_code,
                'client_name',         v_client,
                'currency',            v_curr,
                'installment_id',      NEW.installment_id,
                'installment_number',  NEW.installment_number,
                'amount',              NEW.amount,
                'agreed_payment_date', NEW.agreed_payment_date,
                'status',              NEW.status));
  END LOOP;

  -- D-36: cuota facturada o realizada -> gerente general del encargo, con copia a Cobranzas y al Gerente de
  -- Contabilidad. wo.installment.status_changed se mantiene (invariante: bitacora y avisos de Contabilidad).
  IF NEW.status IN ('Invoiced', 'Completed') THEN
    -- Facturar sin solicitud (docs/plan-facturar-sin-solicitud.md, D4/D5): mismo aviso, contexto propio,
    -- con el motivo, quien facturo, la fecha y el TC, y el socio del encargo tambien en copia.
    IF OLD.status = 'Pending' AND NEW.status = 'Invoiced' THEN
      v_without := NULLIF(current_setting('app.billing_without_request', true), '');
    END IF;
    IF v_without IS NOT NULL THEN
      SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '') INTO v_actor_name
        FROM public.staff s WHERE s.staff_id = v_actor;
      SELECT e.partner_id INTO v_partner
        FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id
       WHERE w.wo_id = NEW.wo_id;
      v_row_curr := COALESCE(NEW.currency, v_curr);
    END IF;

    PERFORM public.notif_notify_with_cc(
      'wo.installment.billed',
      ARRAY(SELECT m.staff_id FROM public.notif_engagement_managers(
              (SELECT w2.engagement_id FROM public.work_orders w2 WHERE w2.wo_id = NEW.wo_id)) m),
      NEW.wo_id::text,
      jsonb_build_object('engagement_code',    v_code,
                         'client_name',        v_client,
                         'currency',           v_curr,
                         'installment_id',     NEW.installment_id,
                         'installment_number', NEW.installment_number,
                         'amount',             NEW.amount,
                         'status',             NEW.status,
                         'context',            CASE WHEN v_without IS NOT NULL THEN 'invoiced_without_request'
                                                    WHEN NEW.status = 'Invoiced' THEN 'invoiced'
                                                    ELSE 'completed' END)
        || CASE WHEN v_without IS NULL THEN '{}'::jsonb ELSE jsonb_strip_nulls(jsonb_build_object(
             'reason',                v_without,
             'invoiced_by_name',      v_actor_name,
             'invoice_date',          NEW.collection_invoice_date,
             'invoice_exchange_rate', CASE WHEN v_row_curr <> 'BOB' THEN NEW.invoice_exchange_rate END)) END,
      ARRAY(SELECT a.staff_id FROM public.notif_staff_by_roles_in_society(
              ARRAY['collections_analyst', 'accounting_manager'], public.wo_society_id(NEW.wo_id)) a)
        || CASE WHEN v_without IS NOT NULL AND v_partner IS NOT NULL THEN ARRAY[v_partner] ELSE '{}'::uuid[] END);
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_wo_installment_events fallo para % : %', NEW.installment_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

CREATE OR REPLACE FUNCTION public.record_installment_confirmation(p_installment_id uuid, p_confirmed boolean, p_expected_invoice_date date DEFAULT NULL, p_note text DEFAULT NULL, p_new_invoice_date date DEFAULT NULL, p_new_payment_due_date date DEFAULT NULL) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_current date;
  v_ya boolean;
  v_today constant date := (now() AT TIME ZONE 'America/La_Paz')::date;
BEGIN
  v_row := public.wo_installment_assert_manager(p_installment_id);
  v_current := COALESCE(v_row.current_invoice_date, v_row.agreed_invoice_date);

  IF p_expected_invoice_date IS DISTINCT FROM v_current THEN
    RAISE EXCEPTION 'INSTALLMENT_STALE: la cuota ya no vence el % (ahora es %); recargue la pagina', p_expected_invoice_date, v_current;
  END IF;

  IF p_confirmed THEN
    IF v_current IS NULL THEN
      RAISE EXCEPTION 'INSTALLMENT_DATE_REQUIRED: la cuota no tiene fecha de facturacion que confirmar';
    END IF;

    -- 2026-12-22 (reporte de Cobranzas): no se confirma una fecha que ya paso. El SIAT no emite facturas con
    -- fecha anterior, asi que esa fecha nunca se cumple. El gerente indica la fecha real (de hoy en adelante):
    -- la cuota se reprograma con motivo automatico y se confirma la fecha nueva, en la misma transaccion.
    -- El admin queda libre para corregir datos.
    IF v_current < v_today AND public.current_role_key() IS DISTINCT FROM 'admin' THEN
      IF p_new_invoice_date IS NULL THEN
        RAISE EXCEPTION 'INSTALLMENT_DATE_PAST: la fecha de facturacion % ya paso; indique la fecha real de facturacion', v_current;
      END IF;
      v_row := public.reschedule_installment(p_installment_id, p_new_invoice_date, p_new_payment_due_date,
                                             'Fecha de facturación vencida al confirmar', v_current);
      v_current := p_new_invoice_date;
    END IF;

    -- La fila ya viene bloqueada (wo_installment_assert_manager: FOR UPDATE). Confirmar dos veces la misma fecha
    -- vigente no repite el aviso.
    v_ya := v_row.confirmation_status = 'confirmada' AND v_row.confirmed_for_date IS NOT DISTINCT FROM v_current;

    UPDATE public.wo_payment_installments
       SET confirmation_status = 'confirmada',
           confirmed_for_date  = v_current,
           confirmed_by        = public.get_my_staff_id(),
           confirmed_at        = now()
     WHERE installment_id = p_installment_id
    RETURNING * INTO v_row;

    INSERT INTO public.wo_installment_events
      (installment_id, wo_id, action, new_date, reason, actor_staff_id)
    -- Sin nota, el motivo queda NULL: la bitacora ya dice "Confirmada" con el texto
    -- traducido de la accion, y un literal guardado aca se mostraba tal cual en ingles.
    VALUES (v_row.installment_id, v_row.wo_id, 'confirmation', v_current,
            NULLIF(btrim(COALESCE(p_note, '')), ''), public.get_my_staff_id());

    -- D-34: aviso a Cobranzas (campana y correo) con copia al gerente. Una falla del modulo de notificaciones no
    -- revierte la confirmacion.
    IF NOT COALESCE(v_ya, false) THEN
      BEGIN
        PERFORM public.notif_installment_confirmed(v_row);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'record_installment_confirmation: fallo el aviso de confirmacion para % : %', p_installment_id, SQLERRM;
      END;
    END IF;

    RETURN v_row;
  END IF;

  -- "El cliente no confirma": la nota y la fecha nueva son obligatorias. Sin ellas, la cuota
  -- quedaria marcada como problematica sin decir que pasa ni para cuando -- que es el vacio
  -- que el issue #352 describe.
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION 'INSTALLMENT_REASON_REQUIRED: si el cliente no confirma, hay que registrar el motivo';
  END IF;
  IF p_new_invoice_date IS NULL THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_REQUIRED: si el cliente no confirma, hay que registrar la nueva fecha de facturacion';
  END IF;

  INSERT INTO public.wo_installment_events
    (installment_id, wo_id, action, old_date, reason, actor_staff_id)
  VALUES (v_row.installment_id, v_row.wo_id, 'confirmation', v_current, p_note, public.get_my_staff_id());

  -- Reprograma en la MISMA transaccion. reschedule_installment deja confirmation_status en
  -- 'sin_gestionar' (la fecha cambio), asi que despues se marca 'no_confirmada': lo que el
  -- gerente registro es que para la fecha ANTERIOR el cliente dijo que no.
  -- D-35: la reprogramacion de "no confirma" emite UN solo aviso (not_confirmed); el GUC es local a la transaccion.
  PERFORM set_config('app.installment_not_confirmed', 'on', true);
  v_row := public.reschedule_installment(p_installment_id, p_new_invoice_date, p_new_payment_due_date, p_note, v_current);
  PERFORM set_config('app.installment_not_confirmed', '', true);

  UPDATE public.wo_payment_installments
     SET confirmation_status = 'no_confirmada',
         confirmed_for_date  = NULL,
         confirmed_by        = public.get_my_staff_id(),
         confirmed_at        = now()
   WHERE installment_id = p_installment_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_installment_confirmation(uuid, boolean, date, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_installment_confirmation(uuid, boolean, date, text, date, date) TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7a) Fondos: sin avisos por gasto de aprobación (D-56)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notify_fund_expense_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_requester uuid;
  v_manager   uuid;
  v_number    text;
  v_payload   jsonb;
  v_rec       record;
  v_faltan    integer;
  -- La bandeja de revision contable. Los dos eventos de abajo deben repartirse SIEMPRE al
  -- mismo conjunto; tenerlos como constante evita que vuelvan a separarse.
  c_contabilidad constant text[] := ARRAY['accounting_analyst', 'accounting_manager'];
  -- Job de plazos (fund_request_run_deadlines): aprueba y vence en lote y manda UN resumen por
  -- solicitud (notif_emit_fund_auto_approval / notif_emit_fund_expired). Los avisos de a un
  -- gasto de abajo se callan mientras corre, para no repetir lo mismo gasto por gasto.
  -- COALESCE: sin el GUC puesto current_setting(..., true) da NULL, y NOT NULL callaba todo.
  v_job       constant boolean := COALESCE(current_setting('app.fund_deadlines', true), '') = 'on';
BEGIN
  SELECT fr.requester_staff_id, COALESCE(fr.request_number, '')
    INTO v_requester, v_number
    FROM public.fund_requests fr
   WHERE fr.fund_request_id = NEW.fund_request_id;

  -- El gerente que aprueba ESTE gasto es el de su OT, no el de toda la solicitud.
  SELECT frw.manager_staff_id INTO v_manager
    FROM public.fund_request_work_orders frw
   WHERE frw.fund_request_id = NEW.fund_request_id
     AND frw.wo_id = NEW.wo_id;

  -- fund_request_id: lo consume notificationRoute() para armar /fund-requests/<id>/expenses.
  v_payload := jsonb_build_object(
    'fund_request_id', NEW.fund_request_id,
    'request_number',  v_number,
    'amount',          NEW.amount,
    'currency',        NEW.currency,
    'description',     COALESCE(NEW.description, ''));

  -- D-56b (10/12/2026, a pedido del operador): los gastos enviados a aprobacion salen agrupados por solicitud y gerente
  -- de la OT (trg_fund_expense_batch_notify), no gasto por gasto.

  -- Decision del gerente sobre el gasto: al solicitante.
  IF OLD.status = 'pendiente_aprobacion'
     AND NEW.status IN ('observado', 'rechazado')
     AND NOT v_job THEN
    PERFORM public.notify_staff('fund.expense.decided',
              v_requester, NEW.fre_id::text,
              v_payload || jsonb_build_object('decision', NEW.status::text));
  END IF;

  -- D-56: la aprobacion del gerente (fund.expense.decided / sent_to_support_review) sale agrupada por
  -- trg_fund_expense_batch_notify (un aviso por solicitud y encargo), no gasto por gasto.

  -- Contabilidad devuelve por falta de respaldo: al solicitante. El flag solo lo puede
  -- encender quien tenga expense_settlement.update (fre_validate_transition), asi que este
  -- ES el rechazo de contabilidad, no el del gerente.
  IF OLD.returned_by_assistant = false AND NEW.returned_by_assistant = true THEN
    PERFORM public.notify_staff('fund.expense.returned_no_support',
              v_requester, NEW.fre_id::text,
              v_payload || jsonb_build_object(
                'reason', COALESCE(NEW.invoice_observation_notes, '')));
  END IF;

  -- El solicitante subio la factura y reenvia: vuelve DIRECTO a contabilidad, sin pasar por
  -- el gerente. La senal es el flag apagandose y no un cambio de status, porque
  -- useResendReturnedExpense() devuelve el status a 'aprobado_gerente' (de donde salio).
  IF OLD.returned_by_assistant = true AND NEW.returned_by_assistant = false THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_staff_by_roles_in_society(c_contabilidad, public.fund_request_society_id(NEW.fund_request_id))
    LOOP
      PERFORM public.notify_staff('fund.expense.resubmitted',
                                  v_rec.staff_id, NEW.fre_id::text, v_payload);
    END LOOP;
  END IF;

  -- Contabilidad aprobo ESTE gasto: solo al solicitante (uno por gasto).
  IF NEW.status = 'revisado_asistente'
     AND OLD.status IS DISTINCT FROM 'revisado_asistente' THEN
    -- D-56: la aprobacion de Contabilidad sale agrupada por trg_fund_expense_batch_notify.

    -- Y si con este quedaron TODOS revisados, el consolidado al gerente.
    --
    -- Alineado con expensePhase() (src/lib/fundRequest.ts) y fund_request_settle: 'rechazado'
    -- cuenta como pendiente mientras el solicitante todavia puede corregirlo (hasta la fecha fin);
    -- despues es final, igual que 'vencido' (calendario, plan-contabilidad-gastos Fase 3).
    SELECT COUNT(*) INTO v_faltan
      FROM public.fund_request_expenses e
      JOIN public.fund_requests fr ON fr.fund_request_id = e.fund_request_id
     WHERE e.fund_request_id = NEW.fund_request_id
       AND e.status NOT IN ('revisado_asistente', 'vencido')
       AND NOT (e.status = 'rechazado'
                AND public.fund_today() > public.fund_request_deadline(fr.expense_period_month));

    IF v_faltan = 0 THEN
      FOR v_rec IN SELECT staff_id
                     FROM public.notif_fund_request_managers(NEW.fund_request_id)
      LOOP
        PERFORM public.notify_staff('fund.expenses.all_reviewed',
                  v_rec.staff_id, NEW.fund_request_id::text,
                  jsonb_build_object('request_number', v_number,
                                     'fund_request_id', NEW.fund_request_id));
      END LOOP;
    END IF;
  END IF;

  -- Contabilidad rechaza un gasto en los días 4 y 5 (calendario, Fase 3): al solicitante. Ya
  -- no puede corregirlo, así que el aviso le explica que no cuenta como gastado.
  IF OLD.status = 'aprobado_gerente' AND NEW.status = 'rechazado' THEN
    PERFORM public.notify_staff('fund.expense.rejected_by_accounting',
              v_requester, NEW.fre_id::text,
              v_payload || jsonb_build_object('reason', COALESCE(NEW.rejection_reason, '')));
  END IF;

  -- Multa IVA: al solicitante.
  IF COALESCE(OLD.iva_penalty_amount, 0) = 0 AND COALESCE(NEW.iva_penalty_amount, 0) > 0 THEN
    PERFORM public.notify_staff('fund.expense.iva_penalty',
              v_requester, NEW.fre_id::text,
              v_payload || jsonb_build_object('penalty', NEW.iva_penalty_amount));
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_fund_expense_events fallo para % : %', NEW.fre_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 5b) Calendario: cuotas por confirmar sin Gerente de Contabilidad (P-4) y plazos de fondos (D-54)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notif_wo_daily_scheduled() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/La_Paz')::date;
  v_rec   record;
  v_dest  record;
  v_type  text;
  v_sent  integer := 0;
  c_riesgos constant text[] := ARRAY['risk_partner', 'risk_supervisor'];
BEGIN
  -- ── 1. Plazo de emergencia por vencer (D-09: dos disparos del mismo tipo) ──
  -- `risk_status = 'Emergency_Approved'` es la condición de "todavía debe los datos": en
  -- cuanto el gerente los completa, useCompleteRiskAssessment lo devuelve a 'Pending' y el
  -- recordatorio se apaga solo.
  FOR v_rec IN
    SELECT w.wo_id, w.engagement_id, w.currency, w.emergency_deadline_at,
           COALESCE(e.engagement_code, '') AS engagement_code,
           (w.emergency_deadline_at - v_today) AS days_left,
           r.staff_id
      FROM public.work_orders w
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
      CROSS JOIN LATERAL (
        SELECT staff_id FROM public.notif_engagement_managers(w.engagement_id)
        UNION
        SELECT staff_id FROM public.notif_staff_by_roles(ARRAY['admin'])
      ) r
     WHERE w.risk_status = 'Emergency_Approved'
       AND w.emergency_deadline_at IS NOT NULL
       AND (w.emergency_deadline_at - v_today) IN (3, 0)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications n
       WHERE n.type_key = 'wo.emergency.deadline_near'
         AND n.entity_id = v_rec.wo_id::text
         AND n.recipient_staff_id = v_rec.staff_id
         AND n.payload->>'days_left' = v_rec.days_left::text
    ) THEN
      IF public.notify_staff('wo.emergency.deadline_near', v_rec.staff_id,
           v_rec.wo_id::text,
           jsonb_build_object('engagement_code', v_rec.engagement_code,
                              'engagement_id',   v_rec.engagement_id,
                              'currency',        v_rec.currency,
                              'deadline',        v_rec.emergency_deadline_at,
                              'days_left',       v_rec.days_left)
           -- El último día no se anuncia como "quedan 0 días": `context` de i18next le da
           -- su propio texto sin gastar un tipo del catálogo (D-09).
           || CASE WHEN v_rec.days_left = 0
                   THEN jsonb_build_object('context', 'last_day')
                   ELSE '{}'::jsonb END) IS NOT NULL THEN
        v_sent := v_sent + 1;
      END IF;
    END IF;
  END LOOP;

  -- ── 2. Plazo de emergencia vencido ──
  -- Un solo aviso por OT y destinatario, sin `days_left`: el hecho no cambia con los días.
  FOR v_rec IN
    SELECT w.wo_id, w.engagement_id, w.currency, w.emergency_deadline_at,
           COALESCE(e.engagement_code, '') AS engagement_code,
           r.staff_id
      FROM public.work_orders w
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
      CROSS JOIN LATERAL (
        SELECT staff_id FROM public.notif_staff_by_roles(c_riesgos)
      ) r
     WHERE w.risk_status = 'Emergency_Approved'
       AND w.emergency_deadline_at IS NOT NULL
       AND w.emergency_deadline_at < v_today
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications n
       WHERE n.type_key = 'wo.emergency.deadline_passed'
         AND n.entity_id = v_rec.wo_id::text
         AND n.recipient_staff_id = v_rec.staff_id
    ) THEN
      IF public.notify_staff('wo.emergency.deadline_passed', v_rec.staff_id,
           v_rec.wo_id::text,
           jsonb_build_object('engagement_code', v_rec.engagement_code,
                              'engagement_id',   v_rec.engagement_id,
                              'currency',        v_rec.currency,
                              'deadline',        v_rec.emergency_deadline_at)) IS NOT NULL THEN
        v_sent := v_sent + 1;
      END IF;
    END IF;
  END LOOP;

  -- ── 3. Semana de facturación del cliente (D-22) ──
  -- Una cuota entra en su semana de facturación cuando su fecha de facturación VIGENTE cae en
  -- la semana corriente (lunes a domingo) y todavía no se facturó. El dedup lleva
  -- installment_id porque una OT puede tener dos cuotas facturables en la misma semana y el
  -- entity_id es la OT.
  --
  -- Cobranzas Fase 1 (issue #352): la fecha vigente es COALESCE(current_invoice_date,
  -- agreed_invoice_date) — la reprogramada si la hubo, si no la del contrato. Contra
  -- `agreed_invoice_date` a secas, una cuota reprogramada avisaba en su semana original (que
  -- ya nadie va a facturar) y callaba en la nueva.
  FOR v_rec IN
    SELECT i.installment_id, i.installment_number, i.amount,
           COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS agreed_invoice_date,
           w.wo_id, w.engagement_id, w.currency,
           COALESCE(e.engagement_code, '') AS engagement_code,
           r.staff_id
      FROM public.wo_payment_installments i
      JOIN public.work_orders w ON w.wo_id = i.wo_id
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
      CROSS JOIN LATERAL (
        SELECT staff_id FROM public.notif_engagement_managers(w.engagement_id)
      ) r
     WHERE i.status = 'Pending'
       AND COALESCE(i.current_invoice_date, i.agreed_invoice_date) IS NOT NULL
       AND COALESCE(i.current_invoice_date, i.agreed_invoice_date) >= date_trunc('week', v_today)::date
       AND COALESCE(i.current_invoice_date, i.agreed_invoice_date) <= date_trunc('week', v_today)::date + 6
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications n
       WHERE n.type_key = 'wo.client.billing_week'
         AND n.entity_id = v_rec.wo_id::text
         AND n.recipient_staff_id = v_rec.staff_id
         AND n.payload->>'installment_id' = v_rec.installment_id::text
    ) THEN
      IF public.notify_staff('wo.client.billing_week', v_rec.staff_id,
           v_rec.wo_id::text,
           jsonb_build_object('engagement_code',    v_rec.engagement_code,
                              'engagement_id',      v_rec.engagement_id,
                              'currency',           v_rec.currency,
                              'installment_id',     v_rec.installment_id,
                              'installment_number', v_rec.installment_number,
                              'amount',             v_rec.amount,
                              'invoice_date',       v_rec.agreed_invoice_date)) IS NOT NULL THEN
        v_sent := v_sent + 1;
      END IF;
    END IF;
  END LOOP;

  -- ── 4. Cobranzas Fase 3: confirmación pendiente y facturación atrasada ──
  -- Los dos salen de la MISMA regla de calendario que usa todo lo demás
  -- (wo_installment_calendar_state), no de una comparación propia: ese fue el problema que
  -- el issue #352 vino a cerrar.
  --
  -- El dedup contra public.notifications lleva installment_id Y la fecha vigente en el
  -- payload. Que lleve la fecha es lo que hace que el aviso NO se repita una vez gestionada
  -- la cuota y SÍ vuelva a salir si se reprograma a una fecha nueva: son dos hechos
  -- distintos, no el mismo repetido.
  FOR v_rec IN
    SELECT i.installment_id, i.installment_number, i.amount,
           COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS invoice_date,
           (i.confirmation_status = 'confirmada') AS confirmed,
           public.wo_installment_calendar_state(
             i.status, i.agreed_invoice_date, i.current_invoice_date,
             i.agreed_payment_date, i.collection_payment_date, v_today) AS calendar_state,
           w.wo_id, w.engagement_id, w.currency,
           COALESCE(e.engagement_code, '') AS engagement_code
      FROM public.wo_payment_installments i
      JOIN public.work_orders w ON w.wo_id = i.wo_id
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
     WHERE i.status = 'Pending'
       -- Solo OT aprobadas, el mismo corte que la pantalla de Cobranzas y las RPC de cobro. Un
       -- plan en borrador no es todavia un contrato: avisar "facturacion atrasada" sobre el le
       -- pide a Contabilidad algo que no puede hacer (INSTALLMENT_LOCKED).
       AND w.approval_status = 'Approved'
       AND public.wo_installment_calendar_state(
             i.status, i.agreed_invoice_date, i.current_invoice_date,
             i.agreed_payment_date, i.collection_payment_date, v_today)
           IN ('billing_due_soon', 'billing_late')
       -- CA-22 / plan §3.5 (review M7b): el aviso de cuota PRÓXIMA sale una sola vez por (cuota, fecha vigente,
       -- destinatario), esté sin gestionar o ya confirmada: Cobranzas y el gerente necesitan saber que se factura pronto.
       -- Una reprogramada trae fecha nueva y vuelve a entrar acá. Si ya estaba confirmada, el payload lo marca
       -- (`context = 'confirmed'`) para que el texto no pida confirmar de nuevo.
  LOOP
    -- El gerente del encargo es quien marca el check (decisión Q11/Q56), así que el
    -- recordatorio de confirmación le llega a él además de a Contabilidad. El de facturación
    -- atrasada es de Contabilidad: son ellos quienes emiten.
    FOR v_dest IN
      SELECT staff_id FROM public.notif_engagement_managers(v_rec.engagement_id)
      UNION
      -- D-33/D-37: la cuota por confirmar (proxima) es del gerente y de Cobranzas; el Gerente de Contabilidad
      -- solo recibe la facturacion atrasada (P-4).
      SELECT staff_id FROM public.notif_staff_by_roles_in_society(
               ARRAY['collections_analyst'] || CASE WHEN v_rec.calendar_state = 'billing_late'
                                                    THEN ARRAY['accounting_manager'] ELSE '{}'::text[] END,
               (SELECT e2.society_id FROM public.engagements e2 WHERE e2.engagement_id = v_rec.engagement_id))
    LOOP
      v_type := CASE WHEN v_rec.calendar_state = 'billing_late'
                     THEN 'wo.installment.billing_late'
                     ELSE 'wo.installment.confirmation_pending' END;

      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n
         WHERE n.type_key = v_type
           AND n.entity_id = v_rec.wo_id::text
           AND n.recipient_staff_id = v_dest.staff_id
           AND n.payload->>'installment_id' = v_rec.installment_id::text
           AND n.payload->>'invoice_date' = v_rec.invoice_date::text
      ) THEN
        IF public.notify_staff(v_type, v_dest.staff_id,
             v_rec.wo_id::text,
             jsonb_build_object('engagement_code',    v_rec.engagement_code,
                                'engagement_id',      v_rec.engagement_id,
                                'currency',           v_rec.currency,
                                'installment_id',     v_rec.installment_id,
                                'installment_number', v_rec.installment_number,
                                'amount',             v_rec.amount,
                                'invoice_date',       v_rec.invoice_date)
             || CASE WHEN v_type = 'wo.installment.confirmation_pending' AND v_rec.confirmed
                     THEN jsonb_build_object('context', 'confirmed') ELSE '{}'::jsonb END) IS NOT NULL THEN
          v_sent := v_sent + 1;
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  RETURN v_sent;
END;
$BODY$;

CREATE OR REPLACE FUNCTION public.notif_emit_fund_deadline_reminders(p_today date DEFAULT NULL)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Recordatorios diarios de plazo:
--   · días 1 a 3 (hasta la fecha fin): al solicitante, si tiene borradores sin enviar o gastos
--     observados/rechazados/devueltos por corregir, o si todavía no registró NINGÚN gasto
--     (context = 'no_expenses', 2026-12-29); y a cada gerente de OT con gastos por aprobar.
--   · días 3 a 5 (hasta el fin de revisión): a los dos roles de Contabilidad, un solo aviso con
--     el total de gastos por revisar. El día 5 dice que hoy vence (context = 'last_day').
DECLARE
  v_today   date := COALESCE(p_today, public.fund_today());
  v_sent    integer := 0;
  v_rec     record;
  v_mgr     record;
  v_payload jsonb;
  v_count   integer;
  v_total   integer;
  v_reqs    integer;
  v_review  date;
BEGIN
  FOR v_rec IN
    SELECT fr.fund_request_id, fr.requester_staff_id, COALESCE(fr.request_number, '') AS request_number,
           public.fund_request_deadline(fr.expense_period_month) AS deadline
      FROM public.fund_requests fr
     WHERE fr.status = 'fondos_entregados'
       -- D-54: 7 dias antes del dia 3 y el ultimo dia (antes: todos los dias del 1 al 3).
       AND v_today IN (public.fund_request_deadline(fr.expense_period_month) - 7,
                       public.fund_request_deadline(fr.expense_period_month))
  LOOP
    v_payload := jsonb_build_object(
      'fund_request_id', v_rec.fund_request_id,
      'request_number',  v_rec.request_number,
      'deadline',        v_rec.deadline,
      'deadline_label',  to_char(v_rec.deadline, 'DD/MM/YYYY'))
      || CASE WHEN v_today = v_rec.deadline THEN jsonb_build_object('context', 'last_day') ELSE '{}'::jsonb END;

    SELECT count(*) FILTER (WHERE e.status IN ('borrador', 'observado', 'rechazado')), count(*)
      INTO v_count, v_total
      FROM public.fund_request_expenses e
     WHERE e.fund_request_id = v_rec.fund_request_id;
    IF (v_count > 0 OR v_total = 0) AND NOT public.notif_fund_sent_today(
         'fund.expense.deadline_reminder', v_rec.requester_staff_id, v_rec.fund_request_id::text) THEN
      PERFORM public.notify_staff('fund.expense.deadline_reminder', v_rec.requester_staff_id,
                v_rec.fund_request_id::text,
                v_payload || CASE WHEN v_total = 0 THEN jsonb_build_object('context', 'no_expenses')
                                  ELSE jsonb_build_object('expense_count', v_count) END);
      v_sent := v_sent + 1;
    END IF;

    FOR v_mgr IN
      SELECT frw.manager_staff_id AS staff_id, count(*) AS n
        FROM public.fund_request_expenses e
        JOIN public.fund_request_work_orders frw
          ON frw.fund_request_id = e.fund_request_id AND frw.wo_id = e.wo_id
       WHERE e.fund_request_id = v_rec.fund_request_id
         AND e.status = 'pendiente_aprobacion'
         AND frw.manager_staff_id IS NOT NULL
       GROUP BY frw.manager_staff_id
    LOOP
      IF NOT public.notif_fund_sent_today(
           'fund.expense.approval_reminder', v_mgr.staff_id, v_rec.fund_request_id::text) THEN
        PERFORM public.notify_staff('fund.expense.approval_reminder', v_mgr.staff_id,
                  v_rec.fund_request_id::text, v_payload || jsonb_build_object('expense_count', v_mgr.n));
        v_sent := v_sent + 1;
      END IF;
    END LOOP;
  END LOOP;

  -- Contabilidad: en un día dado, todas las solicitudes en revisión comparten el mismo fin de
  -- revisión (día 5 del mes en curso), así que un solo aviso con el total alcanza.
  -- Alcance por sociedad (2026-10-28): el resumen se arma POR destinatario, con los gastos de las solicitudes de SU
  -- sociedad (staff_society_scope; NULL = sin limite). Contabilidad de otra sociedad no recibe un conteo ajeno.
  FOR v_mgr IN SELECT staff_id FROM public.notif_staff_by_roles(ARRAY['accounting_analyst', 'accounting_manager'])
  LOOP
    SELECT count(*), count(DISTINCT e.fund_request_id),
           min(public.fund_request_review_deadline(fr.expense_period_month))
      INTO v_count, v_reqs, v_review
      FROM public.fund_request_expenses e
      JOIN public.fund_requests fr ON fr.fund_request_id = e.fund_request_id
     WHERE fr.status = 'fondos_entregados'
       AND e.status = 'aprobado_gerente'
       -- D-54: Contabilidad, el primer dia de revision (dia 3) y el ultimo (dia 5).
       AND v_today IN (public.fund_request_deadline(fr.expense_period_month),
                       public.fund_request_review_deadline(fr.expense_period_month))
       AND (public.staff_society_scope(v_mgr.staff_id) IS NULL
            OR public.fund_request_society_id(fr.fund_request_id) = public.staff_society_scope(v_mgr.staff_id));

    CONTINUE WHEN v_count = 0;
    v_payload := jsonb_build_object(
      'expense_count',  v_count,
      'request_count',  v_reqs,
      'deadline',       v_review,
      'deadline_label', to_char(v_review, 'DD/MM/YYYY'));
    IF v_today = v_review THEN
      v_payload := v_payload || jsonb_build_object('context', 'last_day');
    END IF;
    IF NOT public.notif_fund_sent_today('fund.expense.review_reminder', v_mgr.staff_id, NULL) THEN
      PERFORM public.notify_staff('fund.expense.review_reminder', v_mgr.staff_id, NULL, v_payload);
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$$;

-- ---------------------------------------------------------------------
-- 6a) Contadores por OT en get_my_notification_aggregates (D-08)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_my_notification_aggregates() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_staff    uuid := public.get_my_staff_id();
  v_role     text;
  v_types    text[];
  v_weeks    jsonb;
  v_out      jsonb := '{}'::jsonb;
  v_from     date;
  v_scope_overdue text;
  v_scope_gap     text;
  v_society       uuid;
BEGIN
  IF v_staff IS NULL THEN
    RETURN v_out;
  END IF;

  SELECT ur.role_key INTO v_role
    FROM public.staff s
    JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
   WHERE s.staff_id = v_staff;

  IF v_role IS NULL THEN
    RETURN v_out;
  END IF;

  SELECT array_agg(nrt.type_key) INTO v_types
    FROM public.notification_role_types nrt
    JOIN public.notification_types nt ON nt.type_key = nrt.type_key
   WHERE nrt.role_key = v_role
     AND nt.is_active
     AND nt.delivery = 'aggregate';

  IF v_types IS NULL THEN
    RETURN v_out;
  END IF;

  -- ── Ventana de las alarmas de timesheet ──
  v_from := public.notif_timesheet_window_start();

  -- ── Timesheets ──
  IF v_types && ARRAY['timesheet.overdue','timesheet.reverted','timesheet.pending_approval'] THEN
    -- La fecha de corte va en hora local: CURRENT_DATE es UTC y a partir de las 20:00 en
    -- Bolivia ya es manana (ver 20260911100600_fecha_local_current_date.sql).
    v_weeks := public.get_week_statuses(v_staff, v_from, (now() AT TIME ZONE 'America/La_Paz')::date);
  END IF;

  IF 'timesheet.overdue' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('timesheet.overdue',
               public.notif_agg_timesheet_overdue(v_weeks));
  END IF;

  IF 'timesheet.reverted' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('timesheet.reverted',
               public.notif_agg_timesheet_reverted(v_weeks));
  END IF;

  IF 'timesheet.pending_approval' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('timesheet.pending_approval',
               public.notif_agg_timesheet_pending_approval(v_staff, v_from));
  END IF;

  -- ── Encargos generados: estado actual de la OT, no una ventana ──
  IF 'engagement.rejected_by_partner' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('engagement.rejected_by_partner',
                        public.engagement_approval_bucket(v_staff, 'Rejected'));
  END IF;
  IF 'engagement.pending_partner_approval' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('engagement.pending_partner_approval',
                        public.engagement_approval_bucket(v_staff, 'Pending_Approval'));
  END IF;

  -- ── Solicitudes de Fondos: cola de trabajo de Contabilidad ──
  -- Alcance por sociedad (2026-10-28): para Contabilidad y Cobranzas, solo su sociedad (NULL para el resto).
  v_society := public.staff_society_scope(v_staff);
  IF 'fund.disbursement.pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.disbursement.pending',
                        public.notif_agg_fund_disbursement_pending(v_society));
  END IF;
  IF 'fund.expense.review_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.expense.review_pending',
                        public.notif_agg_fund_expense_review_pending(v_society));
  END IF;
  IF 'fund.settlement.pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.settlement.pending',
                        public.notif_agg_fund_settlement_pending(v_society));
  END IF;
  IF 'fund.request.closure_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.request.closure_pending',
                        public.notif_agg_fund_closure_pending(v_society));
  END IF;

  -- ── Órdenes de Trabajo: cuotas del plan de pagos (FASE 3.b) ──
  IF 'wo.installment.due_this_week' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('wo.installment.due_this_week',
                        public.notif_agg_wo_installment_due_this_week(v_society));
  END IF;
  IF 'wo.installment.overdue' = ANY (v_types) THEN
    -- El scope viene de la matriz, no de una constante: el mismo contador vale `assigned`
    -- para un gerente y `department` para Contabilidad.
    SELECT nrt.scope_key INTO v_scope_overdue
      FROM public.notification_role_types nrt
     WHERE nrt.role_key = v_role
       AND nrt.type_key = 'wo.installment.overdue';

    v_out := v_out || jsonb_build_object('wo.installment.overdue',
                        public.notif_agg_wo_installment_overdue(v_staff, v_scope_overdue, v_society));
  END IF;

  -- ── Aprobaciones de Timesheet: capacitación (FASE 3.d) ──
  IF 'approval.training_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('approval.training_pending',
                        public.notif_agg_approval_training_pending());
  END IF;

  -- ── Scheduler: cobertura (FASE 3.h) ──
  -- Segundo contador que necesita el scope de la matriz, y el primero con TRES alcances
  -- distintos (firm / society / assigned).
  IF 'scheduler.coverage_gap' = ANY (v_types) THEN
    SELECT nrt.scope_key INTO v_scope_gap
      FROM public.notification_role_types nrt
     WHERE nrt.role_key = v_role
       AND nrt.type_key = 'scheduler.coverage_gap';

    v_out := v_out || jsonb_build_object('scheduler.coverage_gap',
                        public.notif_agg_scheduler_coverage_gap(v_staff, v_scope_gap));
  END IF;

  -- ── Pendientes por OT (D-08) ──
  IF 'approval.lines_to_approve' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('approval.lines_to_approve',
                        public.notif_agg_timesheet_lines_to_approve_by_wo(v_staff, v_from));
  END IF;
  IF 'fund.expense.approval_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.expense.approval_pending',
                        public.notif_agg_fund_expense_approval_pending(v_staff));
  END IF;
  IF 'wo.risk.review_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('wo.risk.review_pending',
                        public.notif_agg_wo_risk_review_pending(v_staff));
  END IF;

  RETURN v_out;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 3b) Cliente pendiente de activación (D-28): inmediato a quien activa, con copia al creador
-- ---------------------------------------------------------------------
-- Destinatarios: accounting_manager y collections_analyst de la sociedad del creador (los que tienen
-- client.activate). El admin SOLO cuando el creador no tiene sociedad. El accounting_analyst no recibe: no puede
-- activar. La copia (constancia) es el creador efectivo (created_by_staff_id), cualquiera sea su cargo (D-47).
CREATE OR REPLACE FUNCTION public.notif_client_pending_activation(
    p_creator   uuid,
    p_client_id uuid,
    p_payload   jsonb)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_society uuid;
  v_who     text;
BEGIN
  SELECT s.society_id, NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
    INTO v_society, v_who
    FROM public.staff s
   WHERE s.staff_id = p_creator;

  RETURN public.notif_notify_with_cc(
    'client.pending_activation',
    ARRAY(SELECT a.staff_id
            FROM public.notif_staff_by_roles_in_society(
                   CASE WHEN v_society IS NULL THEN ARRAY['admin']
                        ELSE ARRAY['accounting_manager', 'collections_analyst'] END,
                   v_society) a),
    p_client_id::text,
    COALESCE(p_payload, '{}'::jsonb) || jsonb_build_object('creator_name', v_who),
    CASE WHEN p_creator IS NULL THEN '{}'::uuid[] ELSE ARRAY[p_creator] END);
END;
$BODY$;

COMMENT ON FUNCTION public.notif_client_pending_activation(uuid, uuid, jsonb) IS
  'D-28: client.pending_activation a quienes activan en la sociedad del creador (admin solo si el creador no tiene sociedad), con copia de constancia al creador efectivo.';

REVOKE ALL ON FUNCTION public.notif_client_pending_activation(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notif_client_pending_activation(uuid, uuid, jsonb) TO service_role;

-- ---------------------------------------------------------------------
-- 4) Copias de constancia (D-45, D-46)
-- ---------------------------------------------------------------------
-- notify_staff() queda intacto: el portón sigue siendo único. La copia se agrega DESPUÉS, sobre la fila de
-- correo que notify_staff() acaba de encolar para el destinatario principal (dedupe_key = notification_id).
-- No crea campana ni tarea: es solo constancia (D-46, CA-27).
CREATE OR REPLACE FUNCTION public.notif_attach_cc(p_notification_id uuid, p_cc_staff_ids uuid[])
    RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_ids    uuid[];
  v_emails text[];
  v_updated integer;
BEGIN
  IF p_notification_id IS NULL OR p_cc_staff_ids IS NULL OR cardinality(p_cc_staff_ids) = 0 THEN
    RETURN false;
  END IF;

  -- Activos y con correo; sin el principal ni su dirección; una sola fila por dirección (lower + btrim).
  SELECT COALESCE(array_agg(q.staff_id ORDER BY q.staff_id), '{}'::uuid[]),
         COALESCE(array_agg(q.email    ORDER BY q.staff_id), '{}'::text[])
    INTO v_ids, v_emails
    FROM (
      SELECT DISTINCT ON (lower(btrim(s.email))) s.staff_id, lower(btrim(s.email)) AS email
        FROM public.staff s
        JOIN public.notification_emails e ON e.dedupe_key = p_notification_id::text
       WHERE s.staff_id = ANY (p_cc_staff_ids)
         AND s.is_active
         AND s.deleted_at IS NULL
         AND s.email IS NOT NULL
         AND btrim(s.email) <> ''
         AND s.staff_id <> e.recipient_staff_id
         AND lower(btrim(s.email)) <> lower(btrim(e.to_email))
       ORDER BY lower(btrim(s.email)), s.staff_id
    ) q;

  UPDATE public.notification_emails e
     SET cc_staff_ids = v_ids,
         cc_emails    = v_emails
   WHERE e.dedupe_key = p_notification_id::text
     AND e.status = 'pending';
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN v_updated > 0 AND cardinality(v_ids) > 0;
END;
$BODY$;

COMMENT ON FUNCTION public.notif_attach_cc(uuid, uuid[]) IS
  'Adjunta copias de constancia (cc_staff_ids / cc_emails) a la fila de correo que notify_staff() encoló para un aviso. Sin campana. Descarta inactivos, sin correo, al propio principal y repetidos. true si quedó al menos una copia.';

-- Notifica a una lista de destinatarios principales y adjunta la copia al PRIMERO (orden por staff_id) que
-- tenga fila de correo (I-4): un solo correo lleva la constancia aunque haya varios principales (p. ej.
-- varios analistas de Cobranzas). Si ninguno tiene correo, la copia no sale y queda un WARNING.
CREATE OR REPLACE FUNCTION public.notif_notify_with_cc(
    p_type_key   text,
    p_recipients uuid[],
    p_entity_id  text,
    p_payload    jsonb,
    p_cc         uuid[])
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_id       uuid;
  v_nid      uuid;
  v_sent     integer := 0;
  v_cc_hecha boolean := false;
  v_hay_cc   boolean := p_cc IS NOT NULL AND cardinality(p_cc) > 0;
BEGIN
  FOR v_id IN
    SELECT DISTINCT r FROM unnest(COALESCE(p_recipients, '{}'::uuid[])) AS r WHERE r IS NOT NULL ORDER BY r
  LOOP
    v_nid := public.notify_staff(p_type_key, v_id, p_entity_id, p_payload);
    IF v_nid IS NOT NULL THEN
      v_sent := v_sent + 1;
      IF v_hay_cc AND NOT v_cc_hecha THEN
        v_cc_hecha := public.notif_attach_cc(v_nid, p_cc);
      END IF;
    END IF;
  END LOOP;

  IF v_hay_cc AND NOT v_cc_hecha AND v_sent > 0 THEN
    RAISE WARNING 'notif_notify_with_cc: la copia de % no salio (ningun principal con correo o sin copias validas)', p_type_key;
  END IF;
  RETURN v_sent;
END;
$BODY$;

COMMENT ON FUNCTION public.notif_notify_with_cc(text, uuid[], text, jsonb, uuid[]) IS
  'notify_staff() para varios principales + copia de constancia en la fila del primero con correo (I-4). Devuelve cuántos avisos se emitieron.';

-- ---------------------------------------------------------------------
-- 5) Cuota confirmada (D-34): Cobranzas, con copia al gerente que confirmó
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.notif_installment_confirmed(p_row public.wo_payment_installments)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_actor uuid := public.get_my_staff_id();
  v_code  text;
  v_curr  text;
  v_eng   uuid;
  v_who   text;
  v_client text;
BEGIN
  -- 2026-12-22 (pedido de Cobranzas): el correo de la cuota nombra al cliente (razon social).
  SELECT e.engagement_id, COALESCE(e.engagement_code, ''), w.currency, cl.client_legal_name
    INTO v_eng, v_code, v_curr, v_client
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
    LEFT JOIN public.clients cl ON cl.client_id = e.client_id
   WHERE w.wo_id = p_row.wo_id;

  SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '') INTO v_who
    FROM public.staff s WHERE s.staff_id = v_actor;

  RETURN public.notif_notify_with_cc(
    'wo.installment.confirmed',
    ARRAY(SELECT staff_id FROM public.notif_staff_by_roles_in_society(ARRAY['collections_analyst'], public.wo_society_id(p_row.wo_id))),
    p_row.wo_id::text,
    jsonb_build_object('engagement_code',    v_code,
                       'engagement_id',      v_eng,
                       'client_name',        v_client,
                       'currency',           v_curr,
                       'installment_id',     p_row.installment_id,
                       'installment_number', p_row.installment_number,
                       'amount',             p_row.amount,
                       'invoice_date',       COALESCE(p_row.current_invoice_date, p_row.agreed_invoice_date),
                       'confirmed_by_name',  v_who),
    CASE WHEN v_actor IS NULL THEN '{}'::uuid[] ELSE ARRAY[v_actor] END);
END;
$BODY$;

COMMENT ON FUNCTION public.notif_installment_confirmed(public.wo_payment_installments) IS
  'D-34: cuota confirmada por el gerente -> Cobranzas de la sociedad de la OT por campana y correo; el gerente va en copia (sin campana). Lo llama record_installment_confirmation() solo en la transicion a confirmada para esa fecha vigente.';

-- ---------------------------------------------------------------------
-- 5b) Solicitud de Facturacion (docs/plan-solicitud-facturacion.md)
-- ---------------------------------------------------------------------
-- Enviada (D4): Analista de Cobranzas y Gerente de Contabilidad de la sociedad de la OT por campana y
-- correo; el gerente del encargo, el socio y quien envia, en copia (solo correo). NUNCA el contacto del cliente: sus
-- datos van en el cuerpo. El payload lleva la foto completa (`solicitud`): el correo arma con ella la
-- tabla del Excel. Reemplaza a wo.installment.confirmed cuando la confirmacion viene con solicitud.
CREATE OR REPLACE FUNCTION public.notif_billing_request_sent(p_req public.wo_installment_billing_requests)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_eng     uuid;
  v_partner uuid;
  v_who     text;
BEGIN
  SELECT e.engagement_id, e.partner_id INTO v_eng, v_partner
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
   WHERE w.wo_id = p_req.wo_id;

  SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '') INTO v_who
    FROM public.staff s WHERE s.staff_id = p_req.sent_by;

  RETURN public.notif_notify_with_cc(
    'wo.billing_request.sent',
    ARRAY(SELECT staff_id FROM public.notif_staff_by_roles_in_society(
            ARRAY['collections_analyst', 'accounting_manager'], public.wo_society_id(p_req.wo_id))),
    p_req.wo_id::text,
    jsonb_build_object('engagement_code',    COALESCE(p_req.engagement_code, ''),
                       'engagement_id',      v_eng,
                       'client_name',        p_req.business_name,
                       'currency',           p_req.currency,
                       'installment_id',     p_req.installment_id,
                       'installment_number', p_req.installment_number,
                       'amount',             p_req.amount,
                       'request_id',         p_req.request_id,
                       'version',            p_req.version,
                       'context',            CASE WHEN p_req.version > 1 THEN 'resent' ELSE 'sent' END,
                       'sent_by_name',       v_who,
                       'solicitud',          to_jsonb(p_req)),
    -- 2026-12-24 (pedido del equipo): quien envia (sent_by) tambien va en copia, como respaldo. Si es el
    -- gerente ya estaba; el caso nuevo es el admin. notif_attach_cc descarta repetidos.
    ARRAY(SELECT x FROM unnest(ARRAY(SELECT m.staff_id FROM public.notif_engagement_managers(v_eng) m)
                               || v_partner || p_req.sent_by) x
           WHERE x IS NOT NULL));
END;
$BODY$;

COMMENT ON FUNCTION public.notif_billing_request_sent(public.wo_installment_billing_requests) IS
  'Solicitud de Facturacion enviada -> Cobranzas y Gerente de Contabilidad de la sociedad de la OT (campana y correo) con copia al gerente, al socio del encargo y a quien la envio. Lo llama submit_billing_request().';

-- Devuelta (D6, D19): solo al gerente del encargo, campana y correo, con el motivo. Retirada (D11): campana a
-- Cobranzas y Gerente de Contabilidad de la sociedad, salvo a quien la retiro (un admin, por ejemplo).
CREATE OR REPLACE FUNCTION public.notif_billing_request_closed(p_type_key text, p_req public.wo_installment_billing_requests)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_eng        uuid;
  v_actor      uuid := public.get_my_staff_id();
  v_who        text;
  v_recipients uuid[];
BEGIN
  SELECT e.engagement_id INTO v_eng
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
   WHERE w.wo_id = p_req.wo_id;

  SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '') INTO v_who
    FROM public.staff s WHERE s.staff_id = v_actor;

  IF p_type_key = 'wo.billing_request.returned' THEN
    v_recipients := ARRAY(SELECT m.staff_id FROM public.notif_engagement_managers(v_eng) m);
  ELSIF p_type_key = 'wo.billing_request.withdrawn' THEN
    v_recipients := ARRAY(SELECT a.staff_id FROM public.notif_staff_by_roles_in_society(
                            ARRAY['collections_analyst', 'accounting_manager'], public.wo_society_id(p_req.wo_id)) a
                           WHERE v_actor IS NULL OR a.staff_id <> v_actor);
  ELSE
    RAISE EXCEPTION 'notif_billing_request_closed: tipo no soportado %', p_type_key;
  END IF;

  RETURN public.notif_notify_with_cc(
    p_type_key,
    v_recipients,
    p_req.wo_id::text,
    jsonb_build_object('engagement_code',    COALESCE(p_req.engagement_code, ''),
                       'engagement_id',      v_eng,
                       'client_name',        p_req.business_name,
                       'currency',           p_req.currency,
                       'installment_id',     p_req.installment_id,
                       'installment_number', p_req.installment_number,
                       'amount',             p_req.amount,
                       'request_id',         p_req.request_id,
                       'reason',             p_req.close_reason,
                       'closed_by_name',     v_who),
    '{}'::uuid[]);
END;
$BODY$;

COMMENT ON FUNCTION public.notif_billing_request_closed(text, public.wo_installment_billing_requests) IS
  'Solicitud de Facturacion devuelta (al gerente, campana y correo, con el motivo) o retirada (campana a Cobranzas y Gerente de Contabilidad de la sociedad, salvo quien la retiro).';

-- ---------------------------------------------------------------------
-- 6) Contadores por OT de "Pendientes" (D-08) y felicitación (D-51, D-66)
-- ---------------------------------------------------------------------
-- Horas que le toca aprobar a p_staff_id, por encargo. Una boleta = persona + semana + encargo (un retiro deja
-- de contar porque submitted_at vuelve a NULL; un reenvío usa la fecha nueva). URGENTE desde el miércoles de la
-- semana siguiente a la de envío, en hora de La Paz (D-23).
CREATE OR REPLACE FUNCTION public.notif_agg_timesheet_lines_to_approve_by_wo(
    p_staff_id     uuid,
    p_from         date,
    p_today        date    DEFAULT NULL,
    p_only_urgent  boolean DEFAULT false)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  WITH hoy AS (
    SELECT COALESCE(p_today, (now() AT TIME ZONE 'America/La_Paz')::date) AS d
  ), boletas AS (
    SELECT e.engagement_id,
           COALESCE(e.engagement_code, '—') AS engagement_code,
           tp.period_id,
           tp.staff_id AS owner_id,
           tp.week_start_date,
           tp.week_number,
           (tp.submitted_at AT TIME ZONE 'America/La_Paz')::date AS sent_date,
           COUNT(*) AS lineas
      FROM public.timesheet_line_approvals tla
      JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
      JOIN public.engagements e ON e.engagement_id = tla.engagement_id
     WHERE tla.status = 'pending'
       AND tp.submitted_at IS NOT NULL
       AND tp.week_start_date >= p_from
       AND public.is_hours_approver_of(p_staff_id, tla.engagement_id)
     GROUP BY e.engagement_id, e.engagement_code, tp.period_id, tp.staff_id,
              tp.week_start_date, tp.week_number, tp.submitted_at
  ), marcadas AS (
    SELECT b.*,
           (SELECT h.d FROM hoy h) >= (date_trunc('week', b.sent_date)::date + 9) AS urgent,
           COALESCE(NULLIF(btrim(s.short_name), ''),
                    NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), '') AS owner_name
      FROM boletas b
      LEFT JOIN public.staff s ON s.staff_id = b.owner_id
  ), filtradas AS (
    SELECT m.* FROM marcadas m WHERE NOT p_only_urgent OR m.urgent
  ), por_encargo AS (
    SELECT f.engagement_id, f.engagement_code,
           COUNT(*) AS boletas,
           bool_or(f.urgent) AS urgent,
           jsonb_agg(jsonb_build_object(
             'name',        f.owner_name,
             'week_number', f.week_number,
             'week_start',  f.week_start_date,
             'sent_date',   f.sent_date,
             'lines',       f.lineas,
             'urgent',      f.urgent) ORDER BY f.week_start_date, f.owner_name) AS people
      FROM filtradas f
     GROUP BY f.engagement_id, f.engagement_code
  )
  SELECT jsonb_build_object(
           'count',  COALESCE(SUM(boletas), 0)::integer,
           'urgent', COALESCE(bool_or(urgent), false),
           'items',  COALESCE(jsonb_agg(jsonb_build_object(
                       'engagement_id',   engagement_id,
                       'engagement_code', engagement_code,
                       'count',           boletas,
                       'urgent',          urgent,
                       'people',          people) ORDER BY engagement_code), '[]'::jsonb))
    FROM por_encargo;
$BODY$;

COMMENT ON FUNCTION public.notif_agg_timesheet_lines_to_approve_by_wo(uuid, date, date, boolean) IS
  'D-08/D-21/D-23: horas pendientes que decide p_staff_id (is_hours_approver_of) agrupadas por encargo; cada boleta = persona + semana + encargo. urgent = hoy >= miercoles de la semana siguiente al envio (hora de La Paz). p_only_urgent recorta a lo urgente (resumen de martes a viernes). Sin GRANT a authenticated: lo expone get_my_notification_aggregates().';

CREATE OR REPLACE FUNCTION public.notif_agg_fund_expense_approval_pending(p_staff_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- Gastos subidos por colaboradores que este gerente (registrado en la solicitud, fund_request_work_orders)
  -- todavía no decide, por OT. Urgente nunca por cantidad (D-07): el plazo lo avisa el bloque de plazos.
  SELECT jsonb_build_object(
           'count', COALESCE(SUM(q.n), 0)::integer,
           'items', COALESCE(jsonb_agg(jsonb_build_object(
                      'engagement_code', q.engagement_code,
                      'wo_id',           q.wo_id,
                      'count',           q.n,
                      -- CA-34: fecha límite para aprobar (día 3 del mes siguiente); la más próxima de las solicitudes.
                      'deadline',        q.deadline,
                      'urgent',          false) ORDER BY q.engagement_code), '[]'::jsonb))
    FROM (
      SELECT w.wo_id, COALESCE(e.engagement_code, '—') AS engagement_code, COUNT(*) AS n,
             MIN(public.fund_request_deadline(fr.expense_period_month)) AS deadline
        FROM public.fund_request_expenses x
        JOIN public.fund_requests fr ON fr.fund_request_id = x.fund_request_id
        JOIN public.fund_request_work_orders frw
          ON frw.fund_request_id = x.fund_request_id AND frw.wo_id = x.wo_id
        JOIN public.work_orders w ON w.wo_id = x.wo_id
        JOIN public.engagements e ON e.engagement_id = w.engagement_id
       WHERE x.status = 'pendiente_aprobacion'
         AND frw.manager_staff_id = p_staff_id
       GROUP BY w.wo_id, e.engagement_code
    ) q;
$BODY$;

COMMENT ON FUNCTION public.notif_agg_fund_expense_approval_pending(uuid) IS
  'D-51/D-66: gastos en pendiente_aprobacion cuyo gerente registrado es p_staff_id, por OT. Alimenta "Gastos por aprobar" y la felicitación del aprobador.';

CREATE OR REPLACE FUNCTION public.notif_agg_wo_risk_review_pending(p_staff_id uuid)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- Cola de Riesgos de la persona: el supervisor ve las OT de Cliente enviadas que esperan su veredicto o la firma
  -- del paso 1; el Socio de Riesgos, solo las de emergencia con el paso 1 firmado que esperan el paso 2 (D-30, D-52).
  SELECT jsonb_build_object(
           'count', COUNT(*)::integer,
           'items', COALESCE(jsonb_agg(jsonb_build_object(
                      'engagement_code', q.engagement_code,
                      'wo_id',           q.wo_id,
                      'count',           1,
                      'urgent',          false) ORDER BY q.engagement_code), '[]'::jsonb))
    FROM (
      SELECT w.wo_id, COALESCE(e.engagement_code, '—') AS engagement_code
        FROM public.work_orders w
        JOIN public.engagements e ON e.engagement_id = w.engagement_id
        JOIN public.staff s ON s.staff_id = p_staff_id
        JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
       WHERE COALESCE(e.funcion, 1) = 1
         AND (e.engagement_state_override IS NULL OR e.engagement_state_override NOT IN (6, 7, 8))
         AND (
              (ur.role_key = 'risk_supervisor'
               AND w.approval_status = 'Pending_Approval'
               AND w.risk_status = 'Pending'
               AND w.emergency_review_at IS NULL)
           -- Regularización de una emergencia: el gerente completó los datos (useCompleteRiskAssessment deja la OT
           -- 'Approved' con las dos firmas de emergencia y devuelve risk_status a 'Pending'). approve_wo_risk exige
           -- justo ese estado, así que es una revisión normal pendiente del supervisor (review R1/R4, M10).
           OR (ur.role_key = 'risk_supervisor'
               AND w.approval_status = 'Approved'
               AND w.risk_status = 'Pending'
               AND w.emergency_partner_at IS NOT NULL)
           OR (ur.role_key = 'risk_partner'
               AND w.risk_status = 'Pending'
               AND w.emergency_review_at IS NOT NULL
               AND w.emergency_partner_at IS NULL)
         )
    ) q;
$BODY$;

COMMENT ON FUNCTION public.notif_agg_wo_risk_review_pending(uuid) IS
  'D-66: OT por revisar de la cola de Riesgos de p_staff_id (risk_supervisor: pendientes de veredicto, del paso 1 o de la regularización de una emergencia; risk_partner: paso 2 de la emergencia). Alimenta el contador y la felicitación de Riesgos.';

-- ---------------------------------------------------------------------
-- 6b) Cobertura por OT (O5, punto 2 de notif, 07/12/2026, R4-R6)
-- ---------------------------------------------------------------------
-- "Posiciones por cubrir" deja de sumar posiciones: cuenta las OT con al menos una posición sin cubrir y cada ítem
-- lleva cuántas le faltan a SU OT. Las asignaciones del Scheduler cuelgan de (encargo, categoría), no de la OT; si
-- un encargo tuviera varias OT aprobadas, lo cubierto se reparte entre ellas en orden de aprobación (acumulado por
-- encargo y categoría), así que la regla es determinista y nada se cuenta dos veces. Hoy ningún encargo tiene más de
-- una OT aprobada.
--
-- Alcance (§19 A6): los tres alcances (`firm`: admin y senior_partner; `society`; `assigned`) devuelven los ítems
-- [{wo_id, engagement_id, engagement_code, count}] por OT; `assigned` además filtra por partner_id / manager_id (el cargo,
-- no el rol).
-- La elegibilidad (OT aprobada, override NULL/4/5, asignaciones con vida por delante, hora de La Paz) es la del
-- contador anterior (01_catalogo, D-40).
CREATE OR REPLACE FUNCTION public.notif_agg_scheduler_coverage_gap(p_staff_id uuid, p_scope text)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  WITH req AS (
    SELECT w.wo_id,
           w.engagement_id,
           r.category_id,
           COALESCE(w.approved_at, w.created_at) AS orden,
           SUM(r.staff_count) AS required
      FROM public.wo_staffing_requirements r
      JOIN public.work_orders w ON w.wo_id = r.wo_id
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
     WHERE w.approval_status = 'Approved'
       AND (e.engagement_state_override IS NULL
            OR e.engagement_state_override IN (4, 5))
       AND (p_scope = 'firm'
            OR (p_scope = 'society'
                AND e.society_id = (SELECT s.society_id FROM public.staff s
                                     WHERE s.staff_id = p_staff_id))
            OR (p_scope = 'assigned'
                AND p_staff_id IN (e.partner_id, e.manager_id)))
     GROUP BY w.wo_id, w.engagement_id, r.category_id, COALESCE(w.approved_at, w.created_at)
  ), acum AS (
    SELECT q.*,
           SUM(q.required) OVER (PARTITION BY q.engagement_id, q.category_id
                                     ORDER BY q.orden, q.wo_id) AS req_acum
      FROM req q
  ), asignados AS (
    SELECT a.engagement_id,
           a.category_id,
           COUNT(DISTINCT a.staff_id) AS cubiertas
      FROM public.engagement_assignments a
     WHERE a.deleted_at IS NULL
       AND a.status <> 'CANCELLED'
       AND a.end_date >= (now() AT TIME ZONE 'America/La_Paz')::date
     GROUP BY a.engagement_id, a.category_id
  ), gap AS (
    SELECT c.wo_id,
           c.engagement_id,
           GREATEST(LEAST(c.required, c.req_acum - COALESCE(a.cubiertas, 0)), 0) AS faltan
      FROM acum c
      LEFT JOIN asignados a
             ON a.engagement_id = c.engagement_id
            AND a.category_id   = c.category_id
  ), por_ot AS (
    SELECT g.wo_id, g.engagement_id, SUM(g.faltan)::integer AS faltan
      FROM gap g
     GROUP BY g.wo_id, g.engagement_id
    HAVING SUM(g.faltan) > 0
  )
  SELECT jsonb_build_object(
           'count', COUNT(*)::integer,
           'items', COALESCE(jsonb_agg(jsonb_build_object(
                           'wo_id',           p.wo_id,
                           'engagement_id',   p.engagement_id,
                           'engagement_code', COALESCE(e.engagement_code, '—'),
                           'count',           p.faltan)
                         ORDER BY COALESCE(e.engagement_code, '—'), p.wo_id), '[]'::jsonb))
    FROM por_ot p
    JOIN public.engagements e ON e.engagement_id = p.engagement_id;
$BODY$;

COMMENT ON FUNCTION public.notif_agg_scheduler_coverage_gap(uuid, text) IS
  'O5: contador "Posiciones por cubrir". count = OT aprobadas con al menos una posición sin cubrir (no la suma de posiciones); items (con cualquier alcance, el admin también los ve) = [{wo_id, engagement_id, engagement_code, count = posiciones que faltan a esa OT}]; el alcance assigned filtra por partner_id/manager_id. Lo cubierto por (encargo, categoría) se reparte entre las OT del encargo en orden de aprobación. Cobertura = asignación con vida por delante (end_date >= hoy en La Paz); una que arranca en el futuro SÍ cuenta. No son los 4 gaps analíticos de la edge function scheduler-gaps.';

REVOKE ALL ON FUNCTION public.notif_agg_scheduler_coverage_gap(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notif_agg_scheduler_coverage_gap(uuid, text) TO service_role;

-- ---------------------------------------------------------------------
-- 6a) Nota de cuota: el aviso lleva el número de cuota
-- ---------------------------------------------------------------------
-- El texto "Nota nueva en la cuota {{installment_number}} de …" nunca recibía el número (el payload solo traía
-- installment_id) y la campana mostraba la llave sin resolver. Ahora se agrega `installment_number`; una nota del
-- plan entero (installment_id NULL) no lleva número y la pantalla usa el texto "en el plan de pagos".
-- Misma firma y mismos destinatarios que antes.
CREATE OR REPLACE FUNCTION public.notif_installment_note_added(p_note public.wo_installment_notes)
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_autor_es_contabilidad boolean := COALESCE(p_note.author_role IN ('accounting_manager', 'collections_analyst'), false);
  v_code  text;
  v_curr  text;
  v_eng   uuid;
  v_num   integer;
  v_rec   record;
  v_sent  integer := 0;
  v_client text;
BEGIN
  -- 2026-12-22 (pedido de Cobranzas): el correo de la cuota nombra al cliente (razon social).
  SELECT e.engagement_id, COALESCE(e.engagement_code, ''), w.currency, cl.client_legal_name
    INTO v_eng, v_code, v_curr, v_client
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
    LEFT JOIN public.clients cl ON cl.client_id = e.client_id
   WHERE w.wo_id = p_note.wo_id;

  IF p_note.installment_id IS NOT NULL THEN
    SELECT i.installment_number INTO v_num
      FROM public.wo_payment_installments i
     WHERE i.installment_id = p_note.installment_id;
  END IF;

  FOR v_rec IN
    SELECT staff_id FROM (
      -- Escribió Contabilidad → se avisa al encargo (gerentes y socios).
      -- Escribió el encargo → se avisa a Contabilidad.
      SELECT staff_id FROM public.notif_engagement_managers(v_eng) WHERE v_autor_es_contabilidad
      UNION
      SELECT staff_id FROM public.notif_engagement_partners(v_eng) WHERE v_autor_es_contabilidad
      UNION
      SELECT staff_id FROM public.notif_staff_by_roles_in_society(ARRAY['accounting_manager', 'collections_analyst'], public.wo_society_id(p_note.wo_id))
       WHERE NOT v_autor_es_contabilidad
    ) q
  LOOP
    CONTINUE WHEN p_note.author_staff_id IS NOT NULL AND v_rec.staff_id = p_note.author_staff_id;

    IF public.notify_staff('wo.installment.note_added', v_rec.staff_id,
         p_note.wo_id::text,
         jsonb_strip_nulls(jsonb_build_object(
                            'engagement_code',    v_code,
                            'engagement_id',      v_eng,
                            'client_name',        v_client,
                            'currency',           v_curr,
                            'note_id',            p_note.note_id,
                            'installment_id',     p_note.installment_id,
                            'installment_number', v_num,
                            -- Un extracto, no la nota entera: la campana no es el lugar para
                            -- leerla, es el lugar para enterarse de que existe.
                            'excerpt',            left(p_note.body, 140)))) IS NOT NULL THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$BODY$;

REVOKE ALL ON FUNCTION public.notif_installment_note_added(public.wo_installment_notes) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 7) Aviso agrupado de gastos aprobados (D-56)
-- ---------------------------------------------------------------------
-- Un disparador por SENTENCIA con tablas de transición: lo aprobado en un mismo guardado (por el gerente o por
-- Contabilidad) sale como UN aviso por solicitud y encargo, con n = aprobados en la sentencia y m = gastos enviados
-- de esa solicitud en ese encargo. Reemplaza los avisos por gasto (decided / sent_to_support_review / reviewed
-- en su rama de aprobación), que notify_fund_expense_events() ya no emite.
CREATE OR REPLACE FUNCTION public.notif_fund_expense_batch_notify() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_rec  record;
  v_dest record;
  v_job  constant boolean := COALESCE(current_setting('app.fund_deadlines', true), '') = 'on';
BEGIN
  -- El job de plazos aprueba en lote y manda su propio resumen por solicitud.
  IF v_job THEN
    RETURN NULL;
  END IF;

  FOR v_rec IN
    SELECT fr.requester_staff_id,
           fr.fund_request_id,
           COALESCE(fr.request_number, '') AS request_number,
           w.engagement_id,
           COALESCE(e.engagement_code, '') AS engagement_code,
           mv.stage,
           COUNT(*) AS n,
           (SELECT COUNT(*)
              FROM public.fund_request_expenses x
              JOIN public.work_orders w2 ON w2.wo_id = x.wo_id
             WHERE x.fund_request_id = fr.fund_request_id
               AND w2.engagement_id = w.engagement_id
               AND x.status <> 'borrador') AS m
      FROM (
        SELECT nw.fre_id, nw.fund_request_id, nw.wo_id,
               CASE WHEN nw.status = 'aprobado_gerente' THEN 'manager' ELSE 'accounting' END AS stage
          FROM new_rows nw
          JOIN old_rows od ON od.fre_id = nw.fre_id
         WHERE (od.status = 'pendiente_aprobacion' AND nw.status = 'aprobado_gerente')
            OR (od.status IS DISTINCT FROM 'revisado_asistente' AND nw.status = 'revisado_asistente')
      ) mv
      JOIN public.fund_requests fr ON fr.fund_request_id = mv.fund_request_id
      JOIN public.work_orders w ON w.wo_id = mv.wo_id
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
     GROUP BY fr.requester_staff_id, fr.fund_request_id, fr.request_number, w.engagement_id,
              e.engagement_code, mv.stage
  LOOP
    IF v_rec.requester_staff_id IS NOT NULL THEN
      PERFORM public.notify_staff('fund.expense.batch_approved', v_rec.requester_staff_id,
                v_rec.fund_request_id::text,
                jsonb_build_object('fund_request_id', v_rec.fund_request_id,
                                   'request_number',  v_rec.request_number,
                                   'engagement_id',   v_rec.engagement_id,
                                   'engagement_code', v_rec.engagement_code,
                                   'n',               v_rec.n,
                                   'm',               v_rec.m,
                                   'stage',           v_rec.stage));
    END IF;

    -- Cuando aprueba el gerente, Contabilidad conserva UNA campana agrupada (sus gastos por revisar).
    IF v_rec.stage = 'manager' THEN
      FOR v_dest IN
        SELECT staff_id
          FROM public.notif_staff_by_roles_in_society(ARRAY['accounting_analyst', 'accounting_manager'],
                                                      public.fund_request_society_id(v_rec.fund_request_id))
      LOOP
        PERFORM public.notify_staff('fund.expense.batch_sent_to_review', v_dest.staff_id,
                  v_rec.fund_request_id::text,
                  jsonb_build_object('fund_request_id', v_rec.fund_request_id,
                                     'request_number',  v_rec.request_number,
                                     'engagement_id',   v_rec.engagement_id,
                                     'engagement_code', v_rec.engagement_code,
                                     'n',               v_rec.n));
      END LOOP;
    END IF;
  END LOOP;

  -- D-56b: gastos que ENTRAN a aprobacion (envio inicial y reenvios) -> UN aviso por solicitud y gerente de la OT, con
  -- n = enviados en esta sentencia. El envio en lote del solicitante es una sola sentencia (.in(ids)); un gasto suelto
  -- es el caso n = 1. Solo campana: el correo no cambia (el tipo no lo manda).
  FOR v_rec IN
    SELECT fr.fund_request_id,
           COALESCE(fr.request_number, '') AS request_number,
           frw.manager_staff_id            AS manager_staff_id,
           COUNT(*)                        AS n
      FROM new_rows nw
      JOIN old_rows od ON od.fre_id = nw.fre_id
      JOIN public.fund_requests fr ON fr.fund_request_id = nw.fund_request_id
      JOIN public.fund_request_work_orders frw
        ON frw.fund_request_id = nw.fund_request_id AND frw.wo_id = nw.wo_id
     WHERE nw.status = 'pendiente_aprobacion'
       AND od.status IS DISTINCT FROM 'pendiente_aprobacion'
       AND frw.manager_staff_id IS NOT NULL
     GROUP BY fr.fund_request_id, fr.request_number, frw.manager_staff_id
  LOOP
    PERFORM public.notify_staff('fund.expense.submitted_for_approval', v_rec.manager_staff_id,
              v_rec.fund_request_id::text,
              jsonb_build_object('fund_request_id', v_rec.fund_request_id,
                                 'request_number',  v_rec.request_number,
                                 'n',               v_rec.n));
  END LOOP;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notif_fund_expense_batch_notify fallo: %', SQLERRM;
  RETURN NULL;
END;
$BODY$;

COMMENT ON FUNCTION public.notif_fund_expense_batch_notify() IS
  'D-56: aviso agrupado de gastos aprobados (por el gerente o por Contabilidad) por solicitud y encargo: "del encargo CODIGO se aprobaron n/m gastos". D-56b: tambien los gastos enviados a aprobacion, un aviso por solicitud y gerente con n. Solo campana. Degrada a WARNING.';

DROP TRIGGER IF EXISTS trg_fund_expense_batch_notify ON public.fund_request_expenses;
CREATE TRIGGER trg_fund_expense_batch_notify
  AFTER UPDATE ON public.fund_request_expenses
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.notif_fund_expense_batch_notify();

-- ---------------------------------------------------------------------
-- 7b) Desembolso y liquidacion: un solo correo al solicitante, con copia (D-36b)
-- ---------------------------------------------------------------------
-- Misma funcion que 20260911100200 salvo los bloques del desembolso y la liquidacion registrada. El cierre sigue como estaba.
CREATE OR REPLACE FUNCTION public.notify_fund_request_events() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_payload jsonb;
  v_rec     record;
BEGIN
  v_payload := jsonb_build_object(
    'request_number', COALESCE(NEW.request_number, ''),
    'amount',         NEW.total_requested_amount,
    'currency',       NEW.currency);

  -- Entro a aprobacion: a CADA gerente de las OT. "Entro", no "salio de borrador": cubre el
  -- envio inicial y los reenvios desde observado/rechazado por igual.
  IF NEW.status = 'pendiente_aprobacion'
     AND OLD.status IS DISTINCT FROM 'pendiente_aprobacion' THEN
    FOR v_rec IN SELECT staff_id FROM public.notif_fund_request_managers(NEW.fund_request_id)
    LOOP
      PERFORM public.notify_staff('fund.request.submitted_for_approval',
                                  v_rec.staff_id, NEW.fund_request_id::text, v_payload);
    END LOOP;
  END IF;

  -- Decision del gerente: al solicitante.
  IF OLD.status = 'pendiente_aprobacion'
     AND NEW.status IN ('aprobado_gerente', 'observado', 'rechazado') THEN
    PERFORM public.notify_staff('fund.request.decided',
              NEW.requester_staff_id, NEW.fund_request_id::text,
              v_payload || jsonb_build_object('decision', NEW.status::text));
  END IF;

  -- Desembolso / liquidacion / cierre: al solicitante Y a los gerentes. Se miran los
  -- timestamps y no el status: son hitos independientes de la maquina de estados (la
  -- liquidacion es de dos pasos manuales) y el status puede no moverse.
  --
  -- El UNION no es cosmetico y el DISTINCT de notif_fund_request_managers() no alcanza: el
  -- solicitante PUEDE ser tambien gerente de la OT. `manager` tiene `fund_request.create`, y
  -- `fr_wo_set_manager()` copia `manager_staff_id` desde `engagements.manager_id`, asi que un
  -- Gerente que pide fondos contra una OT de su propio encargo cae en las dos listas. Como
  -- notify_staff() no deduplica --inserta una fila por llamada, y el dedupe_key del correo es
  -- el notification_id, distinto en cada INSERT-- recibia dos campanas y dos correos por hito.
  -- Es el mismo patron que ya usaba la cancelacion, mas abajo.
  -- D-36b (10/12/2026, a pedido del operador): el desembolso sale en UN solo correo al solicitante, con copia de
  -- constancia a los gerentes de las OT, a quien registro el desembolso en Contabilidad y al Gerente de Contabilidad
  -- de la sociedad. Las copias no tienen campana (D-46). Si el solicitante es tambien gerente de la OT, la copia lo
  -- excluye (notif_attach_cc descarta al propio principal), asi que recibe un solo aviso.
  IF OLD.disbursed_at IS NULL AND NEW.disbursed_at IS NOT NULL THEN
    PERFORM public.notif_notify_with_cc(
      'fund.disbursement.done',
      ARRAY[NEW.requester_staff_id],
      NEW.fund_request_id::text,
      -- expense_deadline: hasta cuándo registrar y enviar gastos (2026-12-29).
      v_payload || jsonb_build_object('disbursed', NEW.total_disbursed_amount,
                                      'expense_deadline', public.fund_request_deadline(NEW.expense_period_month)),
      ARRAY(
        SELECT m.staff_id FROM public.notif_fund_request_managers(NEW.fund_request_id) m
        UNION
        SELECT NEW.disbursed_by_staff_id WHERE NEW.disbursed_by_staff_id IS NOT NULL
        UNION
        SELECT a.staff_id FROM public.notif_staff_by_roles_in_society(
                 ARRAY['accounting_manager'], public.fund_request_society_id(NEW.fund_request_id)) a));
  END IF;

  -- D-36b: igual que el desembolso, la liquidacion registrada sale en UN correo al solicitante, con copia de constancia
  -- a los gerentes de las OT, a quien la registro y al Gerente de Contabilidad de la sociedad (sin campana).
  IF OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL THEN
    PERFORM public.notif_notify_with_cc(
      'fund.settlement.recorded',
      ARRAY[NEW.requester_staff_id],
      NEW.fund_request_id::text,
      v_payload || jsonb_build_object('balance', NEW.settlement_balance),
      ARRAY(
        SELECT m.staff_id FROM public.notif_fund_request_managers(NEW.fund_request_id) m
        UNION
        SELECT NEW.settled_by_staff_id WHERE NEW.settled_by_staff_id IS NOT NULL
        UNION
        SELECT a.staff_id FROM public.notif_staff_by_roles_in_society(
                 ARRAY['accounting_manager'], public.fund_request_society_id(NEW.fund_request_id)) a));
  END IF;

  -- Fase 4 (plan-contabilidad-gastos): si el cierre es la confirmación del movimiento de dinero,
  -- el solicitante recibe un aviso propio ("Tu reembolso fue pagado" / "Contabilidad recibió tu
  -- devolución" / "Se aplicó el descuento"), con fecha y hora, EN LUGAR del genérico "Solicitud
  -- cerrada". Los gerentes de OT siguen recibiendo el genérico (decisión de Neil, 2026-10-09).
  IF OLD.settlement_confirmed_at IS NULL AND NEW.settlement_confirmed_at IS NOT NULL THEN
    PERFORM public.notify_staff('fund.settlement.confirmed',
              NEW.requester_staff_id, NEW.fund_request_id::text,
              v_payload || jsonb_build_object(
                'context', CASE NEW.settlement_resolution
                             WHEN 'pago_solicitante'   THEN 'reimbursement'
                             WHEN 'devolucion'         THEN 'return'
                             WHEN 'descuento_planilla' THEN 'payroll'
                           END,
                -- El monto del aviso es el del movimiento, no el solicitado.
                'amount', NEW.settlement_amount,
                'confirmed_label', to_char(NEW.settlement_confirmed_at AT TIME ZONE 'America/La_Paz',
                                           'DD/MM/YYYY HH24:MI'),
                'reference', NEW.settlement_reference));
  END IF;

  IF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL THEN
    FOR v_rec IN
      SELECT NEW.requester_staff_id AS staff_id
       WHERE NEW.settlement_confirmed_at IS NULL
      UNION
      SELECT staff_id FROM public.notif_fund_request_managers(NEW.fund_request_id)
       WHERE NEW.settlement_confirmed_at IS NULL
          OR staff_id IS DISTINCT FROM NEW.requester_staff_id
    LOOP
      PERFORM public.notify_staff('fund.request.closed',
                v_rec.staff_id, NEW.fund_request_id::text, v_payload);
    END LOOP;
  END IF;

  -- Cancelacion: admins (alcance firm) + los gerentes que la autorizaron.
  IF NEW.status = 'cancelado' AND OLD.status IS DISTINCT FROM 'cancelado' THEN
    FOR v_rec IN
      SELECT staff_id FROM public.notif_staff_by_roles(ARRAY['admin'])
      UNION
      SELECT staff_id FROM public.notif_fund_request_managers(NEW.fund_request_id)
    LOOP
      PERFORM public.notify_staff('fund.request.cancelled',
                                  v_rec.staff_id, NEW.fund_request_id::text, v_payload);
    END LOOP;
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_fund_request_events fallo para % : %', NEW.fund_request_id, SQLERRM;
  RETURN NULL;
END;
$BODY$;

-- ---------------------------------------------------------------------
-- 8) Resumen diario unificado (D-14 a D-16, D-18, D-23, D-39, D-54, D-57, D-65)
-- ---------------------------------------------------------------------
-- UN correo por persona y día laboral (09:00 de La Paz) con los bloques que le corresponden, solo si hay algo
-- que contar (excepción: la felicitación del lunes). Lunes: todos los bloques. Martes a viernes: lo urgente, las
-- devoluciones y rechazos, los plazos del día y las OT aprobadas (D-16, CA-12).
--
-- Pendientes = estado vivo. Novedades = filas de campana de la ventana (aunque estén descartadas).
-- Ventana diaria: desde las 09:00 del día hábil anterior hasta las 09:00 de hoy (el lunes, desde el viernes).
-- Los bloques que salen SOLO el lunes leen una ventana semanal (desde el lunes anterior 09:00): con la diaria
-- perderían lo ocurrido de martes a jueves.
--
-- Hito en día no laborable (review M13): el plazo de fondos es el día 3 CALENDARIO del mes siguiente (el de revisión,
-- el día 5) y el resumen solo corre de lunes a viernes. Un hito que cae en sábado o domingo se emite el viernes
-- anterior; el vencimiento real no cambia y el correo sigue diciendo su fecha. No hay calendario de feriados (fuera de
-- alcance, plan §15): un feriado entre semana no se traslada.
CREATE OR REPLACE FUNCTION public.notif_hito_habil(p_fecha date)
    RETURNS date
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $BODY$
  SELECT p_fecha - CASE extract(isodow FROM p_fecha)::integer WHEN 6 THEN 1 WHEN 7 THEN 2 ELSE 0 END;
$BODY$;

-- Permiso que exige la pantalla a la que lleva cada bloque del resumen (review R6/M6). El tipo `digest.daily` hereda el
-- permiso de su módulo (timesheet.read), que no sirve para un correo con bloques de pantallas distintas: Contabilidad y
-- Cobranzas perdían TODOS los enlaces. Aquí se decide por bloque; espejo de rutaDeBloqueResumen (plantillas/rutas.ts) y
-- de PENDING_ALARMS (src/lib/notifications.ts). NULL = sin permiso que exigir.
CREATE OR REPLACE FUNCTION public.notif_digest_block_permission(p_block text, p_items jsonb)
    RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $BODY$
  SELECT CASE p_block
    WHEN 'hours_to_approve'            THEN 'timesheet_approval.read'
    WHEN 'own_hours'                   THEN 'timesheet.read'
    -- Devoluciones de horas viven en la hoja de tiempo; las de gastos, en las solicitudes.
    WHEN 'returns'                     THEN CASE WHEN COALESCE(p_items->0->>'type', '') LIKE 'approval.%'
                                                 THEN 'timesheet.read' ELSE 'fund_request.read' END
    WHEN 'fund_deadlines'              THEN CASE COALESCE(p_items->0->>'kind', '')
                                                 WHEN 'manager' THEN 'fund_approval.read'
                                                 WHEN 'review'  THEN 'fund_disbursement.read'
                                                 ELSE 'fund_request.read' END
    WHEN 'expenses_to_approve'         THEN 'fund_approval.read'
    WHEN 'expenses_approved_by_manager' THEN 'fund_disbursement.read'
    WHEN 'fund_queues'                 THEN 'fund_disbursement.read'
    WHEN 'installments'                THEN 'work_order.read'
    WHEN 'approved_wo'                 THEN 'work_order.read'
    WHEN 'assignments'                 THEN 'engagement.read'
    WHEN 'ending_soon'                 THEN 'engagement.read'
    ELSE NULL
  END;
$BODY$;

-- p_today NULL = fecha de La Paz. p_dry_run = true no escribe nada (CA-16): devuelve quién recibiría qué.
CREATE OR REPLACE FUNCTION public.notif_emit_daily_digest(
    p_today   date    DEFAULT NULL,
    p_dry_run boolean DEFAULT false)
    RETURNS TABLE (staff_id uuid, email text, is_monday boolean, urgent boolean, blocks jsonb)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_today       date := COALESCE(p_today, (now() AT TIME ZONE 'America/La_Paz')::date);
  v_dow         integer := extract(isodow FROM COALESCE(p_today, (now() AT TIME ZONE 'America/La_Paz')::date))::integer;
  v_monday      boolean;
  v_prev        date;
  v_until       timestamptz;
  v_since_day   timestamptz;
  v_since_week  timestamptz;
  v_from        date := public.notif_timesheet_window_start();

  -- Cadencia por bloque (P-1): true = solo el lunes. Cambiarla es cambiar una constante.
  c_asignaciones_solo_lunes   constant boolean := true;
  c_gastos_por_aprobar_lunes  constant boolean := true;
  c_gastos_aprobados_lunes    constant boolean := true;
  c_colas_fondos_lunes        constant boolean := true;

  -- D-17: roles que no cargan horas propias.
  c_sin_horas constant text[] := ARRAY['accounting_manager', 'accounting_analyst', 'collections_analyst',
    'hr_manager', 'hr_analyst', 'admin', 'it_security_manager', 'risk_supervisor', 'secretariat_head'];

  v_r        record;
  v_blocks   jsonb;
  v_urgent   boolean;
  v_items    jsonb;
  v_u        boolean;
  v_h        jsonb;
  v_exp      jsonb;
  v_weeks    jsonb;
  v_overdue  jsonb;
  v_reverted jsonb;
  v_since    timestamptz;
  v_payload  jsonb;
  v_soc      uuid;
  v_hay_fondos_pend boolean;
BEGIN
  v_monday     := v_dow = 1;
  v_prev       := v_today - CASE v_dow WHEN 1 THEN 3 WHEN 7 THEN 2 ELSE 1 END;
  v_until      := (v_today::timestamp + time '09:00') AT TIME ZONE 'America/La_Paz';
  v_since_day  := (v_prev::timestamp  + time '09:00') AT TIME ZONE 'America/La_Paz';
  v_since_week := ((v_today - 7)::timestamp + time '09:00') AT TIME ZONE 'America/La_Paz';

  FOR v_r IN
    SELECT s.staff_id AS sid, lower(btrim(s.email)) AS mail, ur.role_key, s.society_id
      FROM public.staff s
      JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
      JOIN public.notification_role_types nrt
        ON nrt.role_key = ur.role_key AND nrt.type_key = 'digest.daily'
     WHERE s.is_active
       AND s.deleted_at IS NULL
       AND s.email IS NOT NULL
       AND btrim(s.email) <> ''
     ORDER BY s.staff_id
  LOOP
    v_blocks := '{}'::jsonb;
    v_urgent := false;

    -- ── Horas que te toca aprobar (D-21, D-23): urgentes a diario; el resto, el lunes ──
    v_h := public.notif_agg_timesheet_lines_to_approve_by_wo(v_r.sid, v_from, v_today, NOT v_monday);
    IF COALESCE((v_h->>'count')::integer, 0) > 0 THEN
      v_u := COALESCE((v_h->>'urgent')::boolean, false);
      v_blocks := v_blocks || jsonb_build_object('hours_to_approve',
                    jsonb_build_object('urgent', v_u, 'items', v_h->'items'));
      v_urgent := v_urgent OR v_u;
    END IF;

    -- Para la felicitación: horas por aprobar sin recortar por urgencia.
    v_exp := public.notif_agg_fund_expense_approval_pending(v_r.sid);

    -- ── Horas propias atrasadas y semanas devueltas (lunes; D-17 no las recibe) ──
    IF v_monday AND NOT (v_r.role_key = ANY (c_sin_horas)) THEN
      v_weeks    := public.get_week_statuses(v_r.sid, v_from, v_today);
      v_overdue  := public.notif_agg_timesheet_overdue(v_weeks);
      v_reverted := public.notif_agg_timesheet_reverted(v_weeks);
      IF COALESCE((v_overdue->>'count')::integer, 0) + COALESCE((v_reverted->>'count')::integer, 0) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('own_hours', jsonb_build_object(
                      'urgent', false,
                      'overdue',  v_overdue,
                      'reverted', v_reverted));
      END IF;
    END IF;

    -- ── Devoluciones y rechazos (D-18, D-42): a diario, agrupados por solicitud en la plantilla ──
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'type',            n.type_key,
             'engagement_code', n.payload->>'engagement_code',
             'week_start',      n.payload->>'week_start',
             'request_number',  n.payload->>'request_number',
             'fund_request_id', n.payload->>'fund_request_id',
             'reason',          COALESCE(NULLIF(n.payload->>'reason', ''), NULLIF(n.payload->>'notes', '')),
             'description',     n.payload->>'description',
             'amount',          n.payload->'amount',
             'currency',        n.payload->>'currency',
             'penalty',         n.payload->'penalty') ORDER BY n.created_at), '[]'::jsonb)
      INTO v_items
      FROM public.notifications n
     WHERE n.recipient_staff_id = v_r.sid
       AND n.type_key IN ('approval.line_rejected', 'approval.revision_requested',
                          'fund.expense.returned_no_support', 'fund.expense.rejected_by_accounting',
                          'fund.expense.iva_penalty')
       AND n.created_at >= v_since_day AND n.created_at < v_until;
    IF jsonb_array_length(v_items) > 0 THEN
      v_blocks := v_blocks || jsonb_build_object('returns', jsonb_build_object('urgent', false, 'items', v_items));
    END IF;

    -- ── Plazos de fondos (D-54): solo los días que corresponden; el último día es urgente ──
    v_items := '[]'::jsonb;
    v_u := false;

    -- Solicitante: 7 días antes del día 3 y el último día (fecha límite = día 3 del mes siguiente).
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind',            'requester',
             'fund_request_id', q.fund_request_id,
             'request_number',  q.request_number,
             'deadline',        q.deadline,
             'last_day',        public.notif_hito_habil(q.deadline) = v_today,
             'expense_count',   q.n) ORDER BY q.request_number), '[]'::jsonb)
      INTO v_exp
      FROM (
        SELECT fr.fund_request_id, COALESCE(fr.request_number, '') AS request_number,
               public.fund_request_deadline(fr.expense_period_month) AS deadline,
               (SELECT COUNT(*) FROM public.fund_request_expenses e
                 WHERE e.fund_request_id = fr.fund_request_id
                   AND e.status IN ('borrador', 'observado', 'rechazado')) AS n
          FROM public.fund_requests fr
         WHERE fr.requester_staff_id = v_r.sid
           AND fr.status = 'fondos_entregados'
           AND v_today IN (public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month) - 7),
                           public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month)))
      ) q
     WHERE q.n > 0;
    v_items := v_items || v_exp;

    -- Gerente: sus gastos por aprobar, los mismos días.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind',            'manager',
             'fund_request_id', q.fund_request_id,
             'request_number',  q.request_number,
             'deadline',        q.deadline,
             'last_day',        public.notif_hito_habil(q.deadline) = v_today,
             'expense_count',   q.n) ORDER BY q.request_number), '[]'::jsonb)
      INTO v_exp
      FROM (
        SELECT fr.fund_request_id, COALESCE(fr.request_number, '') AS request_number,
               public.fund_request_deadline(fr.expense_period_month) AS deadline,
               COUNT(*) AS n
          FROM public.fund_request_expenses e
          JOIN public.fund_request_work_orders frw
            ON frw.fund_request_id = e.fund_request_id AND frw.wo_id = e.wo_id
          JOIN public.fund_requests fr ON fr.fund_request_id = e.fund_request_id
         WHERE e.status = 'pendiente_aprobacion'
           AND frw.manager_staff_id = v_r.sid
           AND fr.status = 'fondos_entregados'
           AND v_today IN (public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month) - 7),
                           public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month)))
         GROUP BY fr.fund_request_id, fr.request_number, fr.expense_period_month
      ) q;
    v_items := v_items || v_exp;

    -- Contabilidad: primer día de revisión (día 3) y último (día 5).
    IF v_r.role_key IN ('accounting_analyst', 'accounting_manager') THEN
      v_soc := public.staff_society_scope(v_r.sid);
      SELECT jsonb_build_array(jsonb_build_object(
               'kind',          'review',
               'expense_count', q.n,
               'request_count', q.reqs,
               'deadline',      q.review,
               'last_day',      public.notif_hito_habil(q.review) = v_today))
        INTO v_exp
        FROM (
          SELECT COUNT(*) AS n, COUNT(DISTINCT e.fund_request_id) AS reqs,
                 MIN(public.fund_request_review_deadline(fr.expense_period_month)) AS review
            FROM public.fund_request_expenses e
            JOIN public.fund_requests fr ON fr.fund_request_id = e.fund_request_id
           WHERE fr.status = 'fondos_entregados'
             AND e.status = 'aprobado_gerente'
             AND v_today IN (public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month)),
                             public.notif_hito_habil(public.fund_request_review_deadline(fr.expense_period_month)))
             AND (v_soc IS NULL OR public.fund_request_society_id(fr.fund_request_id) = v_soc)
        ) q
       WHERE q.n > 0;
      IF v_exp IS NOT NULL THEN
        v_items := v_items || v_exp;
      END IF;
    END IF;

    IF jsonb_array_length(v_items) > 0 THEN
      SELECT COALESCE(bool_or((i->>'last_day')::boolean), false)
        INTO v_u FROM jsonb_array_elements(v_items) i;
      v_blocks := v_blocks || jsonb_build_object('fund_deadlines', jsonb_build_object('urgent', v_u, 'items', v_items));
      v_urgent := v_urgent OR v_u;
    END IF;

    -- ── Gastos por aprobar (lunes): el gerente registrado ──
    v_exp := public.notif_agg_fund_expense_approval_pending(v_r.sid);
    IF COALESCE((v_exp->>'count')::integer, 0) > 0 AND (v_monday OR NOT c_gastos_por_aprobar_lunes) THEN
      v_blocks := v_blocks || jsonb_build_object('expenses_to_approve',
                    jsonb_build_object('urgent', false, 'items', v_exp->'items'));
    END IF;

    -- ── Gastos aprobados por el gerente (D-56b): Contabilidad ──
    IF v_monday OR NOT c_gastos_aprobados_lunes THEN
      v_since := CASE WHEN c_gastos_aprobados_lunes THEN v_since_week ELSE v_since_day END;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('engagement_code', q.code, 'request_number', q.req, 'n', q.n,
                                                   'deadline', q.review)
                                ORDER BY q.code, q.req), '[]'::jsonb)
        INTO v_items
        FROM (
          SELECT n.payload->>'engagement_code' AS code, n.payload->>'request_number' AS req,
                 SUM(COALESCE((n.payload->>'n')::integer, 0)) AS n,
                 -- CA-34: el correo sobre fondos sin cerrar dice cuándo vence la revisión (día 5 del mes siguiente).
                 MIN(public.fund_request_review_deadline(fr.expense_period_month)) AS review
            FROM public.notifications n
            LEFT JOIN public.fund_requests fr ON fr.fund_request_id = (n.payload->>'fund_request_id')::uuid
           WHERE n.recipient_staff_id = v_r.sid
             AND n.type_key = 'fund.expense.batch_sent_to_review'
             AND n.created_at >= v_since AND n.created_at < v_until
           GROUP BY 1, 2
        ) q;
      IF jsonb_array_length(v_items) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('expenses_approved_by_manager',
                      jsonb_build_object('urgent', false, 'items', v_items));
      END IF;
    END IF;

    -- ── Colas de fondos de Contabilidad (R15, D-15): lo que cubría el semanal `fund.reminder.weekly` ──
    -- Estado vivo de SU sociedad (staff_society_scope; NULL = toda la firma): solicitudes con gastos por revisar, aprobadas
    -- por desembolsar, listas para liquidar y liquidadas por cerrar. Mismos contadores y mismo alcance que la campana. Solo el
    -- lunes (la cadencia del semanal, D-16) y solo con lo que tenga algo: una cola en 0 no aparece y, si ninguna tiene nada ni
    -- hay otro bloque, no se manda correo (CONTINUE WHEN v_blocks = '{}'). Cada cola respeta la concesión del rol, como el semanal.
    IF (v_monday OR NOT c_colas_fondos_lunes) AND v_r.role_key IN ('accounting_manager', 'accounting_analyst') THEN
      v_soc := public.staff_society_scope(v_r.sid);
      SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', k.kind, 'count', (k.agg->>'count')::integer) ORDER BY k.ord),
                      '[]'::jsonb)
        INTO v_items
        FROM (VALUES
                (1, 'review',       'fund.expense.review_pending',  public.notif_agg_fund_expense_review_pending(v_soc)),
                (2, 'disbursement', 'fund.disbursement.pending',    public.notif_agg_fund_disbursement_pending(v_soc)),
                (3, 'settlement',   'fund.settlement.pending',      public.notif_agg_fund_settlement_pending(v_soc)),
                (4, 'closure',      'fund.request.closure_pending', public.notif_agg_fund_closure_pending(v_soc))
             ) AS k(ord, kind, type_key, agg)
       WHERE public.notif_role_tiene(v_r.role_key, k.type_key)
         AND COALESCE((k.agg->>'count')::integer, 0) > 0;
      IF jsonb_array_length(v_items) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('fund_queues', jsonb_build_object('urgent', false, 'items', v_items));
      END IF;
    END IF;

    -- ── Cuotas (D-39): cada cuota UNA vez, en su bloque más grave ──
    --   overdue (URGENTE, a diario) > upcoming (<= 7 días) > confirmed (confirmada sin facturar); estos dos, el lunes.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'bucket',             k.bucket,
             'engagement_code',    k.code,
             'installment_number', k.installment_number,
             'amount',             k.amount,
             'currency',           k.currency,
             'invoice_date',       k.invoice_date,
             'confirmed',          k.confirmed,
             'days_late',          CASE WHEN k.bucket = 'overdue' THEN GREATEST(v_today - k.due_ref, 0) END,
             -- Qué venció: la facturación (pestaña "Por facturar" de Cobranzas) o el pago ("En mora").
             'late',               CASE k.st WHEN 'billing_late' THEN 'billing' WHEN 'overdue' THEN 'payment' END)
             ORDER BY CASE k.bucket WHEN 'overdue' THEN 1 WHEN 'upcoming' THEN 2 ELSE 3 END,
                      k.code, k.installment_number), '[]'::jsonb)
      INTO v_items
      FROM (
        SELECT c.*,
               CASE WHEN c.st IN ('billing_late', 'overdue') THEN 'overdue'
                    WHEN c.st = 'billing_due_soon'           THEN 'upcoming'
                    WHEN c.st = 'on_track' AND c.status = 'Pending' AND c.confirmed THEN 'confirmed'
               END AS bucket
          FROM (
            SELECT i.installment_number, i.amount, w.currency, i.status,
                   COALESCE(e.engagement_code, '—') AS code,
                   e.manager_id, e.society_id,
                   COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS invoice_date,
                   -- Fecha contra la que se mide el atraso (review R7/M7): una cuota Pending está tarde contra su fecha de
                   -- FACTURACIÓN (billing_late); una Invoiced/Overdue, contra su vencimiento de PAGO. Misma regla que
                   -- installment_calendar_state, para que "días de atraso" y el bloque URGENTE hablen de la misma fecha.
                   CASE WHEN i.status = 'Pending'
                        THEN COALESCE(i.current_invoice_date, i.agreed_invoice_date)
                        ELSE COALESCE(i.collection_payment_date, i.agreed_payment_date,
                                      COALESCE(i.current_invoice_date, i.agreed_invoice_date))
                   END AS due_ref,
                   (i.confirmation_status = 'confirmada') AS confirmed,
                   public.wo_installment_calendar_state(
                     i.status, i.agreed_invoice_date, i.current_invoice_date,
                     i.agreed_payment_date, i.collection_payment_date, v_today) AS st
              FROM public.wo_payment_installments i
              JOIN public.work_orders w ON w.wo_id = i.wo_id
              JOIN public.engagements e ON e.engagement_id = w.engagement_id
             WHERE w.approval_status = 'Approved'
               AND i.status IN ('Pending', 'Invoiced', 'Overdue')
          ) c
      ) k
     WHERE k.bucket IS NOT NULL
       AND (v_monday OR k.bucket = 'overdue')
       AND (
            (v_r.role_key = 'collections_analyst' AND k.society_id IS NOT DISTINCT FROM v_r.society_id)
         OR (v_r.role_key = 'accounting_manager' AND k.bucket = 'overdue'
             AND k.society_id IS NOT DISTINCT FROM v_r.society_id)
         OR k.manager_id = v_r.sid
       );
    IF jsonb_array_length(v_items) > 0 THEN
      v_u := EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) i WHERE i->>'bucket' = 'overdue');
      -- `screen`: Contabilidad y Cobranzas (mismos roles que is_collections_role()) van a la pantalla de Cobranzas; el
      -- gerente, a sus órdenes de trabajo.
      v_blocks := v_blocks || jsonb_build_object('installments', jsonb_build_object('urgent', v_u, 'items', v_items)
                    || CASE WHEN v_r.role_key IN ('accounting_manager', 'collections_analyst')
                            THEN jsonb_build_object('screen', 'collections') ELSE '{}'::jsonb END);
      v_urgent := v_urgent OR v_u;
    END IF;

    -- ── Asignaciones (D-27): a la persona asignada ──
    IF v_monday OR NOT c_asignaciones_solo_lunes THEN
      v_since := CASE WHEN c_asignaciones_solo_lunes THEN v_since_week ELSE v_since_day END;
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'type',            n.type_key,
               'context',         n.payload->>'context',
               'engagement_code', n.payload->>'engagement_code',
               'engagement_name', n.payload->>'engagement_name') ORDER BY n.created_at), '[]'::jsonb)
        INTO v_items
        FROM public.notifications n
       WHERE n.recipient_staff_id = v_r.sid
         AND (n.type_key IN ('engagement.sqr_assigned', 'engagement.encargado_assigned', 'engagement.specialist_assigned')
              -- Una linea por encargo (10/12/2026): si la persona ya tiene su designacion de cargo (SQR, encargado o
              -- especialista) en este encargo dentro de la ventana, no se repite como "al equipo de trabajo".
              OR (n.type_key = 'engagement.staffing.changed' AND n.payload->>'context' = 'assigned'
                  AND NOT EXISTS (SELECT 1 FROM public.notifications d
                                   WHERE d.recipient_staff_id = n.recipient_staff_id
                                     AND d.type_key IN ('engagement.sqr_assigned', 'engagement.encargado_assigned', 'engagement.specialist_assigned')
                                     AND d.payload->>'engagement_id' IS NOT DISTINCT FROM n.payload->>'engagement_id'
                                     AND d.created_at >= v_since AND d.created_at < v_until)))
         AND n.created_at >= v_since AND n.created_at < v_until;
      IF jsonb_array_length(v_items) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('assignments', jsonb_build_object('urgent', false, 'items', v_items));
      END IF;
    END IF;

    -- ── Encargos por finalizar (D-55): a 1 día (urgente, a diario); a 7 días, el lunes. Gerente general y Socio ──
    -- El aviso solo decide QUÉ encargos entran (ventana por `created_at` y el `days_left` con que se emitió). Los días que
    -- faltan, la fecha de fin y el nombre se toman del encargo VIVO (review R10): un aviso de 7 días emitido el martes
    -- sale el lunes con 1 día, el de 1 día emitido el fin de semana sale con 0 o ya no sale si el encargo terminó, y una
    -- prórroga o una finalización posterior se respetan. Un encargo con dos avisos en la ventana (7 d y 1 d) sale una vez.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'engagement_code', q.code,
             'engagement_name', q.name,
             'end_date',        q.end_date,
             'days_left',       q.days_left) ORDER BY q.days_left, q.code), '[]'::jsonb)
      INTO v_items
      FROM (
        SELECT DISTINCT ON (e.engagement_id)
               e.engagement_id,
               COALESCE(e.engagement_code, '') AS code,
               COALESCE(e.engagement_name, '') AS name,
               e.end_date,
               (e.end_date - v_today) AS days_left
          FROM public.notifications n
          JOIN public.engagements e ON e.engagement_id = (n.payload->>'engagement_id')::uuid
         WHERE n.recipient_staff_id = v_r.sid
           AND n.type_key = 'engagement.ending_soon'
           AND v_r.sid IN (e.manager_id, e.partner_id)
           AND e.end_date IS NOT NULL
           AND (e.end_date - v_today) BETWEEN 0 AND 7
           AND (e.engagement_state_override IS NULL OR e.engagement_state_override NOT IN (6, 7, 8))
           AND (
                ((n.payload->>'days_left')::integer = 1 AND n.created_at >= v_since_day AND n.created_at < v_until)
             OR ((n.payload->>'days_left')::integer <> 1 AND v_monday AND n.created_at >= v_since_week AND n.created_at < v_until)
           )
         ORDER BY e.engagement_id
      ) q;
    IF jsonb_array_length(v_items) > 0 THEN
      v_u := EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) i WHERE (i->>'days_left')::integer <= 1);
      v_blocks := v_blocks || jsonb_build_object('ending_soon', jsonb_build_object('urgent', v_u, 'items', v_items));
      v_urgent := v_urgent OR v_u;
    END IF;

    -- ── OT aprobadas (D-57): el gerente general, los días en que hubo aprobaciones nuevas ──
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'engagement_code',  q.code,
             'wo_id',            q.wo_id,
             'partner_approved', q.partner_at IS NOT NULL,
             'partner_by',       q.partner_by,
             'partner_date',     (q.partner_at AT TIME ZONE 'America/La_Paz')::date,
             'risk_applies',     q.risk_applies,
             'risk_approved',    q.risk_approved,
             'risk_by',          q.risk_by,
             'risk_date',        (q.risk_at AT TIME ZONE 'America/La_Paz')::date) ORDER BY q.code), '[]'::jsonb)
      INTO v_items
      FROM (
        SELECT w.wo_id, COALESCE(e.engagement_code, '') AS code,
               w.approved_at AS partner_at,
               COALESCE(NULLIF(btrim(sp.short_name), ''), NULLIF(btrim(concat_ws(' ', sp.first_name, sp.last_name)), '')) AS partner_by,
               (COALESCE(e.funcion, 1) = 1) AS risk_applies,
               (w.risk_status IN ('Approved', 'Emergency_Approved')) AS risk_approved,
               COALESCE(w.risk_approved_at, w.emergency_partner_at) AS risk_at,
               COALESCE(NULLIF(btrim(sr.short_name), ''), NULLIF(btrim(concat_ws(' ', sr.first_name, sr.last_name)), '')) AS risk_by
          FROM (SELECT DISTINCT n.entity_id::uuid AS wo_id
                  FROM public.notifications n
                 WHERE n.recipient_staff_id = v_r.sid
                   AND n.type_key IN ('wo.approved_partner', 'wo.approved_risk')
                   AND n.created_at >= v_since_day AND n.created_at < v_until) x
          JOIN public.work_orders w ON w.wo_id = x.wo_id
          JOIN public.engagements e ON e.engagement_id = w.engagement_id
          LEFT JOIN public.staff sp ON sp.staff_id = w.approved_by
          LEFT JOIN public.staff sr ON sr.staff_id = COALESCE(w.risk_approved_by, w.emergency_partner_by)
      ) q;
    IF jsonb_array_length(v_items) > 0 THEN
      v_blocks := v_blocks || jsonb_build_object('approved_wo', jsonb_build_object('urgent', false, 'items', v_items));
    END IF;

    -- ── Felicitación del lunes (D-65): quien no tiene horas ni gastos por aprobar ──
    IF v_monday
       AND public.notif_role_tiene(v_r.role_key, 'approval.lines_to_approve')
       AND COALESCE((v_h->>'count')::integer, 0) = 0
       AND COALESCE((v_exp->>'count')::integer, 0) = 0 THEN
      v_blocks := v_blocks || jsonb_build_object('congrats', jsonb_build_object('urgent', false, 'items', '[]'::jsonb));
    END IF;

    CONTINUE WHEN v_blocks = '{}'::jsonb;

    -- Enlaces por bloque (R6/M6): el bloque lleva `sin_ruta` si el rol no puede abrir SU pantalla. La plantilla omite
    -- solo ese enlace y no mira el `sin_ruta` global que notify_staff calcula con el permiso del módulo del tipo.
    SELECT COALESCE(jsonb_object_agg(x.k,
             CASE WHEN x.perm IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM public.authorization_role_permissions arp
                                        WHERE arp.role_key = v_r.role_key AND arp.permission_key = x.perm)
                  THEN x.b || jsonb_build_object('sin_ruta', true)
                  ELSE x.b END), '{}'::jsonb)
      INTO v_blocks
      FROM (SELECT e.key AS k, e.value AS b,
                   -- La pantalla de Cobranzas se abre por rol y no por permiso: quien recibe `screen` ya entra.
                   CASE WHEN e.value->>'screen' = 'collections' THEN NULL
                        ELSE public.notif_digest_block_permission(e.key, e.value->'items') END AS perm
              FROM jsonb_each(v_blocks) e) x;

    staff_id  := v_r.sid;
    email     := v_r.mail;
    is_monday := v_monday;
    urgent    := v_urgent;
    blocks    := v_blocks;
    RETURN NEXT;

    IF NOT p_dry_run THEN
      v_payload := jsonb_build_object(
        'dedupe',    v_today::text,
        'date',      v_today,
        'is_monday', v_monday,
        'urgent',    v_urgent,
        'blocks',    v_blocks)
        || CASE WHEN v_urgent THEN jsonb_build_object('importance', 'high') ELSE '{}'::jsonb END;
      PERFORM public.notify_staff('digest.daily', v_r.sid, NULL, v_payload);
    END IF;
  END LOOP;

  RETURN;
END;
$BODY$;

COMMENT ON FUNCTION public.notif_emit_daily_digest(date, boolean) IS
  'Resumen diario unificado: un digest.daily por persona y dia habil (09:00 La Paz) con sus bloques; sin bloques no encola nada, salvo la felicitacion del lunes. Lunes: todos los bloques; martes a viernes: urgentes, devoluciones/rechazos, plazos del dia y OT aprobadas. p_dry_run=true devuelve quien recibiria que sin escribir. Idempotente por persona y dia (dedupe). payload.importance=high cuando hay algo urgente.';

REVOKE ALL ON FUNCTION public.notif_attach_cc(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_notify_with_cc(text, uuid[], text, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_installment_confirmed(public.wo_payment_installments) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_billing_request_sent(public.wo_installment_billing_requests) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_billing_request_closed(text, public.wo_installment_billing_requests) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_timesheet_lines_to_approve_by_wo(uuid, date, date, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_fund_expense_approval_pending(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_wo_risk_review_pending(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_fund_expense_batch_notify() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_emit_daily_digest(date, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_digest_block_permission(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_hito_habil(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notif_attach_cc(uuid, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_notify_with_cc(text, uuid[], text, jsonb, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_installment_confirmed(public.wo_payment_installments) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_billing_request_sent(public.wo_installment_billing_requests) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_billing_request_closed(text, public.wo_installment_billing_requests) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_timesheet_lines_to_approve_by_wo(uuid, date, date, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_fund_expense_approval_pending(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_wo_risk_review_pending(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_fund_expense_batch_notify() TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_emit_daily_digest(date, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_digest_block_permission(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_hito_habil(date) TO service_role;

-- ---------------------------------------------------------------------
-- 9) Cola: claim_notification_emails devuelve las copias (CA-25)
-- ---------------------------------------------------------------------
-- Cambia el RETURNS TABLE (cc_emails al final): DROP + CREATE, mismo cuerpo, mismos permisos. No mira
-- email_enabled a propósito (D-13): vaciar la cola es el script de limpieza.
DROP FUNCTION IF EXISTS public.claim_notification_emails(integer);

CREATE FUNCTION public.claim_notification_emails(p_limit integer DEFAULT 50)
RETURNS TABLE (
    email_id   uuid,
    to_email   text,
    to_name    text,
    type_key   text,
    entity_id  text,
    payload    jsonb,
    attempts   integer,
    cc_emails  text[]
)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  c_arriendo constant interval := interval '15 minutes';
BEGIN
  UPDATE public.notification_emails e
     SET status     = 'failed',
         last_error = COALESCE(e.last_error,
                        'El drenaje no cerro el envio: arriendo vencido tras 3 intentos.')
   WHERE e.status = 'sending'
     AND COALESCE(e.claimed_at, e.created_at) < now() - c_arriendo
     AND e.attempts >= 3;

  RETURN QUERY
  WITH tomadas AS (
    SELECT e.email_id
      FROM public.notification_emails e
     WHERE e.status = 'pending'
        OR (e.status = 'sending'
            AND COALESCE(e.claimed_at, e.created_at) < now() - c_arriendo)
     ORDER BY e.created_at
     LIMIT GREATEST(COALESCE(p_limit, 50), 0)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_emails e
     SET status = 'sending', claimed_at = now()
    FROM tomadas t
   WHERE e.email_id = t.email_id
  RETURNING e.email_id, e.to_email, e.to_name, e.type_key, e.entity_id, e.payload, e.attempts, e.cc_emails;
END;
$$;

COMMENT ON FUNCTION public.claim_notification_emails(integer) IS
  'Reclama hasta p_limit correos y los marca sending con claimed_at, SIN gastar intento (eso lo hace begin_notification_email_attempt() por fila). Toma lo pending y tambien lo sending con arriendo vencido (15 min); con 3 intentos gastados eso pasa a failed. Devuelve cc_emails (copias de constancia). FOR UPDATE SKIP LOCKED: dos drenajes simultaneos no toman la misma fila.';

REVOKE ALL ON FUNCTION public.claim_notification_emails(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_emails(integer) TO service_role;

-- ---------------------------------------------------------------------
-- 10) Tareas programadas (D-15, D-20)
-- ---------------------------------------------------------------------
-- Se retiran los cuatro resúmenes viejos (el diario cubre lo que cubrían). notif-digest-daily se crea y se
-- DESACTIVA en la misma transacción: el operador la enciende al final (plan_v2 §12). No se reprograma ninguna
-- tarea existente para no alterar su `active`. Horarios en UTC: 13:00 UTC = 09:00 La Paz.
DO $$
DECLARE
  v_job text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    FOREACH v_job IN ARRAY ARRAY['notif-reminder-timesheet-daily', 'notif-reminder-approval-weekly',
                                 'notif-reminder-fund-weekly', 'notif-reminder-installment-weekly']
    LOOP
      IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = v_job) THEN
        PERFORM cron.unschedule(v_job);
      END IF;
    END LOOP;

    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notif-digest-daily') THEN
      PERFORM cron.schedule('notif-digest-daily', '0 13 * * 1-5',
        $cron$SELECT * FROM public.notif_emit_daily_digest(NULL, false);$cron$);
      PERFORM cron.alter_job(
        (SELECT jobid FROM cron.job WHERE jobname = 'notif-digest-daily'), active := false);
    END IF;
  END IF;
END $$;
