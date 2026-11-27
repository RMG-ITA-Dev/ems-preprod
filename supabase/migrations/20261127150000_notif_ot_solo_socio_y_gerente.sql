-- Avisos de OT y plan de pagos: solo al Socio y al Gerente del encargo (2026-11-27).
--
-- Hallazgo del operador: el estado de aprobación de la OT (aprobada por el Socio / por Riesgos, rechazada,
-- revertida, plazo de emergencia), el plan de pagos (cuotas por confirmar, facturación atrasada, ajustes,
-- gastos ejecutados) y las cuotas vencidas llegaban también a los Gerentes ESPECIALISTA ITA/TAX, a quienes
-- esos avisos no les sirven.
--
-- Causa: notif_engagement_managers() devolvía manager_id + specialist_it_id + specialist_tax_id, y todos los
-- disparadores del módulo OT lo usan. Ahora devuelve solo al gerente general (en un no-Cliente, el creador,
-- igual que antes). El contador de cuotas vencidas (alcance `assigned`) deja de contar a los especialistas.
--
-- Lo que NO cambia: los dos avisos que sí son de los tres gerentes —cambio de staffing del encargo
-- (engagement.staffing.changed, aviso a los gerentes) y envío de boleta (notif_timesheet_period_leads)— siguen
-- viendo a los especialistas, ahora con el resolutor nuevo notif_engagement_managers_all(). Tampoco cambia
-- engagement.specialist_assigned (propio de cada especialista) ni ningún alcance de la matriz de ita_manager /
-- tax_manager: un ita_manager que sea gerente general de un encargo sigue recibiendo lo del gerente.
--
-- Además se quitan de la matriz los dos permisos de OT que tenía `senior` (wo.submitted_partner y
-- wo.payment_plan.pending_approval): ningún resolutor se los enviaba, pero contradecían la regla.
-- Los seeds (20260911100100) se editaron igual para que un reset desde cero no los vuelva a crear.
--
-- Nada de esto se aplica aquí a ningún Supabase real: solo se crea el archivo.

-- 1) Resolutor de los TRES gerentes (comportamiento anterior de notif_engagement_managers).
DROP FUNCTION IF EXISTS public.notif_engagement_managers_all(uuid);

CREATE FUNCTION public.notif_engagement_managers_all(p_engagement_id uuid)
    RETURNS TABLE (staff_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  SELECT s FROM (
    SELECT CASE WHEN COALESCE(e.funcion, 1) <> 1 THEN e.created_by_staff_id ELSE e.manager_id END AS s
      FROM public.engagements e WHERE e.engagement_id = p_engagement_id
    UNION
    SELECT e.specialist_it_id  FROM public.engagements e WHERE e.engagement_id = p_engagement_id
    UNION
    SELECT e.specialist_tax_id FROM public.engagements e WHERE e.engagement_id = p_engagement_id
  ) q WHERE s IS NOT NULL
$BODY$;

COMMENT ON FUNCTION public.notif_engagement_managers_all(uuid) IS
  'Los tres gerentes de un encargo (general + especialistas ITA/TAX). Solo para avisos que de verdad son de los tres: staffing del encargo y envio de boleta. Los avisos de OT y plan de pagos usan notif_engagement_managers() (solo el general).';

REVOKE ALL ON FUNCTION public.notif_engagement_managers_all(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notif_engagement_managers_all(uuid) TO service_role;

-- 2) El resolutor de los avisos de OT y plan de pagos: solo el gerente general.
CREATE OR REPLACE FUNCTION public.notif_engagement_managers(p_engagement_id uuid)
    RETURNS TABLE (staff_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- 2026-11-27: solo el gerente general. Los Gerentes ESPECIALISTA ITA/TAX ya no reciben los avisos de
  -- aprobacion de OT ni los del plan de pagos (el operador: solo le deben llegar al gerente y al socio).
  -- 1110-220 (plan_v5 §6.7): en un no-Cliente manager_id es el "Aprobador de horas", no el Gerente: no recibe los avisos
  -- gerenciales (OT, plan de pagos). La gestion es del Talento Humano que lo creo, que ocupa ese lugar aqui.
  SELECT CASE WHEN COALESCE(e.funcion, 1) <> 1 THEN e.created_by_staff_id ELSE e.manager_id END
    FROM public.engagements e
   WHERE e.engagement_id = p_engagement_id
     AND CASE WHEN COALESCE(e.funcion, 1) <> 1 THEN e.created_by_staff_id ELSE e.manager_id END IS NOT NULL
$BODY$;

COMMENT ON FUNCTION public.notif_engagement_managers(uuid) IS
  'Alcance `assigned` de la banda gerencial de un encargo para los avisos de OT y plan de pagos: SOLO el gerente general (manager_id; en no-Cliente, el creador). Los especialistas ITA/TAX quedan fuera (2026-11-27); para los avisos que si son de los tres gerentes existe notif_engagement_managers_all().';

-- 3) Cuotas vencidas (contador `assigned`): solo el gerente general.
CREATE OR REPLACE FUNCTION public.notif_agg_wo_installment_overdue(p_staff_id uuid, p_scope text, p_society_id uuid DEFAULT NULL)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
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
       WHERE public.wo_installment_calendar_state(
               i.status, i.agreed_invoice_date, i.current_invoice_date,
               i.agreed_payment_date, i.collection_payment_date) = 'overdue'
         -- 2026-11-27: solo el gerente general; los especialistas ya no cuentan la mora del encargo.
         AND (p_scope <> 'assigned' OR p_staff_id = e.manager_id)
         AND (p_society_id IS NULL OR e.society_id = p_society_id)
    ) q;
$BODY$;

-- 4) Avisos que SI son de los tres gerentes: mismo cuerpo que antes, con el resolutor _all.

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

CREATE OR REPLACE FUNCTION public.notif_timesheet_period_leads(p_period_id uuid)
    RETURNS TABLE (staff_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- La conducción de los encargos donde esa boleta cargó horas reales. Se resuelve por
  -- `period_id` porque es la misma columna que mira `submit_timesheet_safe` para decidir qué
  -- líneas de aprobación crear: si un encargo no está ahí, no formó parte de este envío.
  --
  -- `encargado_id` queda AFUERA a propósito: lo ocupa un Senior o un Semi Senior, y la
  -- matriz no les da `weekly_submitted` (su celda era el acuse propio, que tiene tipo
  -- aparte). Los dos conjuntos que sí entran son los de PARTE 2, reutilizados tal cual.
  SELECT DISTINCT r.staff_id
    FROM (
      SELECT DISTINCT te.engagement_id
        FROM public.time_entries te
       WHERE te.period_id = p_period_id
         AND te.is_forecast = false
    ) g
    CROSS JOIN LATERAL (
      SELECT staff_id FROM public.notif_engagement_partners(g.engagement_id)
      UNION
      -- 1028-213: notif_engagement_partners ya no incluye al SQR; el aviso de envío de la boleta sí lo conserva.
      SELECT e.sqr_id FROM public.engagements e WHERE e.engagement_id = g.engagement_id
      UNION
      SELECT staff_id FROM public.notif_engagement_managers_all(g.engagement_id)
    ) r
   WHERE r.staff_id IS NOT NULL
$BODY$;

-- 5) La matriz: `senior` no recibe avisos de OT.
DELETE FROM public.notification_role_types
 WHERE role_key = 'senior'
   AND type_key IN ('wo.submitted_partner', 'wo.payment_plan.pending_approval');

-- 6) Limpieza: se eliminan los avisos de OT que ya no le corresponden a su destinatario.
--
-- Dos criterios, los dos sobre el MODULO OT (type_key `wo.%`), que es el que esta migracion corrige:
--   a) el destinatario es Gerente ESPECIALISTA ITA/TAX del encargo y NO es a la vez el Socio ni el gerente
--      general (para quien el aviso si es): son los avisos de la conduccion que antes le llegaban de mas;
--   b) el rol del destinatario ya no tiene concedido ese tipo en la matriz (por ejemplo el `senior` de arriba).
--      notify_staff() solo escribe si la matriz concede el par rol x tipo, asi que una fila que no lo cumple
--      es un resto de una concesion retirada.
--
-- Los correos YA ENVIADOS (status = 'sent') se conservan como registro: lo que se mando, se mando. Los que
-- siguen en cola (pending / failed) se borran junto con su aviso, porque notification_emails.notification_id
-- es ON DELETE SET NULL y, sin esto, el correo huerfano saldria igual en el siguiente drenaje.
--
-- Idempotente: una segunda corrida no encuentra nada que borrar.
DO $$
DECLARE
  v_ids    uuid[];
  v_emails integer;
  v_notifs integer;
  -- Los avisos de OT y plan de pagos que se reparten por notif_engagement_managers() (entity_id = wo_id).
  c_tipos_gerente constant text[] := ARRAY[
    'wo.approved_partner', 'wo.rejected_partner', 'wo.approved_risk', 'wo.rejected_risk',
    'wo.approval_reverted', 'wo.emergency.created', 'wo.emergency.deadline_near', 'wo.client.billing_week',
    'wo.installment.confirmation_pending', 'wo.installment.billing_late', 'wo.installment.note_added',
    'wo.installment.expense_row_created', 'wo.installment.expense_row_amount_changed',
    'wo.installment.adjustment_added', 'wo.installment.adjustment_removed'];
BEGIN
  SELECT COALESCE(array_agg(DISTINCT q.notification_id), ARRAY[]::uuid[])
    INTO v_ids
    FROM (
      -- a) Gerente especialista que no es ni el socio ni el gerente general del encargo.
      SELECT n.notification_id
        FROM public.notifications n
        JOIN public.work_orders w ON w.wo_id::text = n.entity_id
        JOIN public.engagements e ON e.engagement_id = w.engagement_id
       WHERE n.type_key = ANY (c_tipos_gerente)
         AND n.recipient_staff_id IN (e.specialist_it_id, e.specialist_tax_id)
         AND n.recipient_staff_id IS DISTINCT FROM e.partner_id
         AND n.recipient_staff_id IS DISTINCT FROM
             (CASE WHEN COALESCE(e.funcion, 1) <> 1 THEN e.created_by_staff_id ELSE e.manager_id END)
      UNION
      -- b) El rol del destinatario ya no tiene concedido el tipo.
      SELECT n.notification_id
        FROM public.notifications n
        JOIN public.staff s ON s.staff_id = n.recipient_staff_id
        JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
       WHERE n.type_key LIKE 'wo.%'
         AND NOT EXISTS (
           SELECT 1 FROM public.notification_role_types nrt
            WHERE nrt.role_key = ur.role_key AND nrt.type_key = n.type_key)
    ) q;

  DELETE FROM public.notification_emails
   WHERE notification_id = ANY (v_ids) AND status IN ('pending', 'failed');
  GET DIAGNOSTICS v_emails = ROW_COUNT;

  DELETE FROM public.notifications WHERE notification_id = ANY (v_ids);
  GET DIAGNOSTICS v_notifs = ROW_COUNT;

  RAISE NOTICE 'notif_ot_solo_socio_y_gerente: % avisos y % correos en cola eliminados', v_notifs, v_emails;
END $$;
