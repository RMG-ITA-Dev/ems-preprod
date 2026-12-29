-- Reestructuración de avisos y correos (bugs/notif-ot/plan_v2.md §9): migración 20261209090000.
--
-- Prueba, con datos sintéticos y sobre el esquema final, lo que esa migración cambia y no cubre ninguna otra suite:
--   * el resumen diario notif_emit_daily_digest (modo informe, dedupe, lunes contra martes, D-17, urgencia por
--     antigüedad, cuotas en un solo bloque) — casos 1 a 7;
--   * cuotas confirmada / no confirmada / facturada con copia (CC) — casos 8 a 11 y 19;
--   * destinatarios: cambio de responsables, OT, especialistas — casos 12 a 14;
--   * fondos: aviso agrupado n/m, plazos, aprobación por gerente — casos 15 a 17;
--   * la bandera de correo — caso 18;
--   * el aviso del cargo (SQR, encargado, especialistas) al habilitarse el encargo, no en el alta — caso 20
--     (punto 2 de notif, O2/O3, bugs/notif-ot/obs/plan_v2.md).
--
-- Se corre desde supabase/tests/local/run-rls-tests.sh. Transacción única, SIEMPRE ROLLBACK.
-- Salida de éxito: una NOTICE por caso, terminando en 'NOTIF REESTRUCTURACION: ALL CHECKS PASSED'.
--
-- Fixtures (staff 5ad00000-…-0000000000NN, usuario aad00000-…-0000000000NN):
--   01 M manager      02 P partner      03 X assistant     04 C1 collections_analyst  05 C2 collections_analyst
--   06 AM accounting_manager   07 AA accounting_analyst    08 RS risk_supervisor      09 RP risk_partner
--   0a ITA ita_manager (especialista del encargo)          0b ADM admin               0c SEN senior (solicitante)
--   0d HR hr_manager (D-17: no carga horas propias)
-- Encargos: NR01 (socio P, gerente M, especialista ITA) para OT, cuotas y fondos; NR02 (gerente M, aprueba horas)
-- para las boletas.

BEGIN;

-- Solicitud de Facturacion (docs/plan-solicitud-facturacion.md): esta suite prueba facturar y cobrar, no la
-- solicitud. Sus cuotas nacen exentas, como las que ya se pidieron por Excel antes del despliegue (P9). El
-- trigger y su funcion viven solo en esta transaccion (ROLLBACK al final). zzz_: corre despues del guard.
-- La solicitud se prueba en rpc-solicitud-facturacion.sql, sin este atajo.
CREATE FUNCTION public.zzz_test_billing_request_exempt() RETURNS trigger LANGUAGE plpgsql AS $sf$
BEGIN NEW.billing_request_exempt := true; RETURN NEW; END $sf$;
CREATE TRIGGER zzz_test_billing_request_exempt BEFORE INSERT ON public.wo_payment_installments
  FOR EACH ROW EXECUTE FUNCTION public.zzz_test_billing_request_exempt();
-- ALWAYS: algunas suites cargan datos con session_replication_role = replica.
ALTER TABLE public.wo_payment_installments ENABLE ALWAYS TRIGGER zzz_test_billing_request_exempt;
UPDATE public.wo_payment_installments SET billing_request_exempt = true WHERE NOT billing_request_exempt;


CREATE FUNCTION pg_temp.sid(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('5ad00000-0000-4000-8000-' || lpad(to_hex(p_n), 12, '0'))::uuid
$$;

CREATE FUNCTION pg_temp.uid(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('aad00000-0000-4000-8000-' || lpad(to_hex(p_n), 12, '0'))::uuid
$$;

CREATE FUNCTION pg_temp.impersonate(p_n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
                    json_build_object('sub', pg_temp.uid(p_n)::text, 'role', 'authenticated')::text, true)
$$;

CREATE FUNCTION pg_temp.nosession() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', '', true)
$$;

-- El último viernes (hora de La Paz): la boleta del caso 6 se envía ese día; lunes = +3, martes = +4, miércoles = +5.
CREATE FUNCTION pg_temp.fri() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT d - ((extract(isodow FROM d)::int - 5 + 7) % 7)
    FROM (SELECT (now() AT TIME ZONE 'America/La_Paz')::date AS d) t
$$;

-- Los bloques de una persona en un día; NULL si el resumen no le llega.
CREATE FUNCTION pg_temp.blocks(p_n integer, p_day date) RETURNS jsonb LANGUAGE sql AS $$
  SELECT blocks FROM public.notif_emit_daily_digest(p_day, true) WHERE staff_id = pg_temp.sid(p_n)
$$;

CREATE FUNCTION pg_temp.expect(p_label text, p_actual text, p_expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_actual IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_expected, p_actual;
  END IF;
END $$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
INSERT INTO auth.users (id) SELECT pg_temp.uid(n) FROM generate_series(1, 13) n;

INSERT INTO public.user_roles (user_id, role, role_key)
SELECT pg_temp.uid(v.n), v.legacy::public.app_role, v.rk
  FROM (VALUES (1, 'manager', 'manager'), (2, 'manager', 'partner'), (3, 'staff', 'assistant'),
               (4, 'staff', 'collections_analyst'), (5, 'staff', 'collections_analyst'),
               (6, 'manager', 'accounting_manager'), (7, 'staff', 'accounting_analyst'),
               (8, 'manager', 'risk_supervisor'), (9, 'manager', 'risk_partner'),
               (10, 'staff', 'ita_manager'), (11, 'admin', 'admin'), (12, 'senior', 'senior'),
               (13, 'manager', 'hr_manager')) AS v(n, legacy, rk)
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active, practica_id, society_id)
SELECT pg_temp.sid(n), pg_temp.uid(n), 'NR' || n, 'Reest', 'nr-' || n || '@ruizmier.com', true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society ORDER BY name LIMIT 1)
  FROM generate_series(1, 13) n;

INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active)
VALUES ('c0ad0000-0000-4000-8000-000000000001', 'NR Cliente', 'NR-TAX-001', true);

INSERT INTO public.categories (category_id, category_name, practica_id, display_order)
VALUES ('ca0ad000-0000-4000-8000-000000000001', 'NR Categoria',
        (SELECT practica_id FROM public.practicas WHERE code = 1), 1);

-- NR01: OT, cuotas, fondos. Alta sin sesión (los triggers de alta avisan, y se limpian abajo).
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                partner_id, manager_id, specialist_it_id, created_by_staff_id, fecha_cierre, society_id)
VALUES ('e0ad0000-0000-4000-8000-000000000001', 'c0ad0000-0000-4000-8000-000000000001', 'NR Encargo Uno', 'NR01',
        pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(10), pg_temp.sid(1), '2099-12-31',
        (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

-- NR02: boletas. Como en 1110-220: dueño con los triggers de réplica apagados.
SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, fecha_cierre,
                                start_date, end_date, approval_required, manager_id, society_id)
VALUES ('e0ad0000-0000-4000-8000-000000000002', 'c0ad0000-0000-4000-8000-000000000001', 'NR Encargo Dos', 'NR02', 1,
        '2099-12-31', '2020-01-06', '2099-06-30', true, pg_temp.sid(1),
        (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

INSERT INTO public.activity_codes (activity_code, description, is_system, practica_id)
VALUES ('NR-ACT', 'Harness NR reestructuracion', true, NULL)
ON CONFLICT (activity_code) WHERE (is_active = true) DO NOTHING;

-- La boleta de X: enviada el viernes a las 10:00 de La Paz, semana de ese viernes, una línea pendiente.
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at)
VALUES ('b0ad0000-0000-4000-8000-000000000001', pg_temp.sid(3), date_trunc('week', pg_temp.fri())::date,
        extract(week FROM pg_temp.fri())::int, extract(isoyear FROM pg_temp.fri())::int,
        (pg_temp.fri()::timestamp + time '10:00') AT TIME ZONE 'America/La_Paz');

INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status, approved_by)
VALUES ('b0ad0000-0000-4000-8000-000000000001', 'e0ad0000-0000-4000-8000-000000000002',
        (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'NR-ACT'), 'pending', NULL);
SET LOCAL session_replication_role = origin;

DELETE FROM public.notification_emails;
DELETE FROM public.notifications;

-- ── Casos 1 a 7: el resumen diario ──────────────────────────────────────────
DO $$
DECLARE
  v_mon date := pg_temp.fri() + 3;
  v_tue date := pg_temp.fri() + 4;
  v_wed date := pg_temp.fri() + 5;
  v_thu date := pg_temp.fri() + 6;
  v_n   integer;
  v_m   integer;
  v_b   jsonb;
BEGIN
  PERFORM pg_temp.nosession();

  -- 1. El modo informe no escribe: ni correos, ni campana. (Sin pg_cron en el harness no hay tarea que mirar; la
  --    función no toca esquema `cron`.)
  SELECT COUNT(*) INTO v_n FROM public.notif_emit_daily_digest(v_mon, true);
  IF v_n < 1 THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — el lunes con una boleta pendiente debia dar al menos un destinatario';
  END IF;
  SELECT (SELECT COUNT(*) FROM public.notification_emails) + (SELECT COUNT(*) FROM public.notifications) INTO v_m;
  PERFORM pg_temp.expect('caso 1: el modo informe no escribe', v_m::text, '0');
  RAISE NOTICE 'PASS 1 — el modo informe devuelve destinatarios y no escribe nada';

  -- 2. Dos corridas el mismo día: una fila por persona (dedupe por persona y día).
  PERFORM 1 FROM public.notif_emit_daily_digest(v_mon, false);
  SELECT COUNT(*) INTO v_n FROM public.notification_emails WHERE type_key = 'digest.daily';
  PERFORM 1 FROM public.notif_emit_daily_digest(v_mon, false);
  SELECT COUNT(*) INTO v_m FROM public.notification_emails WHERE type_key = 'digest.daily';
  IF v_n < 1 OR v_m <> v_n THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — la segunda corrida duplico filas (% -> %)', v_n, v_m;
  END IF;
  SELECT COUNT(*) INTO v_m FROM (SELECT recipient_staff_id FROM public.notification_emails
                                  WHERE type_key = 'digest.daily' GROUP BY 1 HAVING COUNT(*) > 1) d;
  PERFORM pg_temp.expect('caso 2: una fila por persona y dia', v_m::text, '0');
  -- Y sin campana: el resumen es solo correo.
  SELECT COUNT(*) INTO v_m FROM public.notifications WHERE type_key = 'digest.daily';
  PERFORM pg_temp.expect('caso 2: el resumen no deja campana', v_m::text, '0');
  RAISE NOTICE 'PASS 2 — dos corridas el mismo dia dejan una fila por persona';
  DELETE FROM public.notification_emails;

  -- 3. Lunes con todos los bloques; martes solo lo urgente, devoluciones, plazos del dia y OT aprobadas.
  --    El lunes M aprueba la boleta del viernes (aun no urgente); el martes ese bloque no sale.
  v_b := pg_temp.blocks(1, v_mon);
  IF v_b IS NULL OR NOT v_b ? 'hours_to_approve' THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — el lunes el gerente debia ver las horas por aprobar (%)', v_b;
  END IF;
  v_b := pg_temp.blocks(1, v_tue);
  IF v_b IS NOT NULL AND v_b ? 'hours_to_approve' THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — el martes una boleta no urgente no debia salir (%)', v_b;
  END IF;
  -- Devolucion (a diario) y OT aprobada (a diario): se siembran dentro de la ventana del martes.
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload, created_at)
  VALUES (pg_temp.sid(3), 'approval.line_rejected', 'b0ad0000-0000-4000-8000-000000000001',
          '{"engagement_code":"NR02","reason":"falta detalle"}'::jsonb,
          ((v_tue - 1)::timestamp + time '12:00') AT TIME ZONE 'America/La_Paz');
  v_b := pg_temp.blocks(3, v_tue);
  IF v_b IS NULL OR NOT v_b ? 'returns' THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — el martes las devoluciones debian salir (%)', v_b;
  END IF;
  DELETE FROM public.notifications;
  RAISE NOTICE 'PASS 3 — el lunes sale todo; el martes solo lo urgente, las devoluciones y lo del dia';

  -- 4. Sin bloques no hay correo; el lunes, la felicitación sí sale (HR no tiene nada pendiente).
  IF pg_temp.blocks(13, v_tue) IS NOT NULL THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — una persona sin nada pendiente recibio el resumen del martes (%)',
      pg_temp.blocks(13, v_tue);
  END IF;
  v_b := pg_temp.blocks(13, v_mon);
  IF v_b IS NULL OR NOT v_b ? 'congrats' THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — el lunes la felicitacion debia salir sola (%)', v_b;
  END IF;
  IF (SELECT COUNT(*) FROM jsonb_object_keys(v_b)) <> 1 THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — la felicitacion debia salir como unico bloque (%)', v_b;
  END IF;
  RAISE NOTICE 'PASS 4 — sin bloques no hay correo; el lunes la felicitacion sale sola';

  -- 5. D-17: estos roles no reciben el bloque de horas propias atrasadas (ninguno carga horas propias).
  SELECT COUNT(*) INTO v_n
    FROM public.notif_emit_daily_digest(v_mon, true) d
   WHERE d.blocks ? 'own_hours'
     AND d.staff_id IN (pg_temp.sid(4), pg_temp.sid(5), pg_temp.sid(6), pg_temp.sid(7), pg_temp.sid(8),
                        pg_temp.sid(11), pg_temp.sid(13));
  PERFORM pg_temp.expect('caso 5: los roles de D-17 no reciben horas propias', v_n::text, '0');
  -- No-vacuidad: quien SI carga horas propias (X, assistant) las recibe el lunes.
  IF NOT COALESCE(pg_temp.blocks(3, v_mon) ? 'own_hours', false) THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — caso 5: quien carga horas debia recibir el bloque de horas propias';
  END IF;
  RAISE NOTICE 'PASS 5 — los roles que no cargan horas no reciben el bloque de horas propias';

  -- 6. Boleta enviada el viernes: no urgente el martes, urgente el miércoles y el jueves.
  v_b := pg_temp.blocks(1, v_tue);
  PERFORM pg_temp.expect('caso 6: martes no urgente', COALESCE(v_b->'hours_to_approve'->>'urgent', 'sin-bloque'), 'sin-bloque');
  v_b := pg_temp.blocks(1, v_wed);
  PERFORM pg_temp.expect('caso 6: miercoles urgente', v_b->'hours_to_approve'->>'urgent', 'true');
  v_b := pg_temp.blocks(1, v_thu);
  PERFORM pg_temp.expect('caso 6: jueves urgente', v_b->'hours_to_approve'->>'urgent', 'true');
  -- La urgencia viaja como importancia alta en el correo.
  PERFORM 1 FROM public.notif_emit_daily_digest(v_wed, false);
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'digest.daily' AND recipient_staff_id = pg_temp.sid(1) AND payload->>'importance' = 'high';
  PERFORM pg_temp.expect('caso 6: importancia alta en el correo urgente', v_n::text, '1');
  DELETE FROM public.notification_emails;
  -- Un retiro la saca del bloque.
  SET LOCAL session_replication_role = replica;
  UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = 'b0ad0000-0000-4000-8000-000000000001';
  SET LOCAL session_replication_role = origin;
  v_b := pg_temp.blocks(1, v_wed);
  PERFORM pg_temp.expect('caso 6: un retiro la saca', COALESCE(v_b->'hours_to_approve'->>'urgent', 'sin-bloque'), 'sin-bloque');
  -- Un reenvio usa la fecha nueva: reenviada el martes, el miercoles deja de ser urgente y lo vuelve a ser el miercoles de la semana siguiente.
  SET LOCAL session_replication_role = replica;
  UPDATE public.timesheet_periods
     SET submitted_at = ((pg_temp.fri() + 4)::timestamp + time '10:00') AT TIME ZONE 'America/La_Paz'
   WHERE period_id = 'b0ad0000-0000-4000-8000-000000000001';
  SET LOCAL session_replication_role = origin;
  v_b := pg_temp.blocks(1, v_wed);
  PERFORM pg_temp.expect('caso 6: reenviada el martes ya no es urgente el miercoles (usa la fecha nueva)',
                         COALESCE(v_b->'hours_to_approve'->>'urgent', 'sin-bloque'), 'sin-bloque');
  v_b := pg_temp.blocks(1, pg_temp.fri() + 12);
  PERFORM pg_temp.expect('caso 6: y si lo es el miercoles de la semana siguiente',
                         v_b->'hours_to_approve'->>'urgent', 'true');
  SET LOCAL session_replication_role = replica;
  UPDATE public.timesheet_periods
     SET submitted_at = (pg_temp.fri()::timestamp + time '10:00') AT TIME ZONE 'America/La_Paz'
   WHERE period_id = 'b0ad0000-0000-4000-8000-000000000001';
  SET LOCAL session_replication_role = origin;
  RAISE NOTICE 'PASS 6 — la boleta enviada el viernes es urgente desde el miercoles; un retiro la saca';
END $$;

-- ── Caso 7: las cuotas, cada una en un solo bloque ──────────────────────────
DO $$
DECLARE
  v_mon  date := pg_temp.fri() + 3;
  v_tue  date := pg_temp.fri() + 4;
  v_wo   uuid;
  v_plan uuid;
  v_i1   uuid;
  v_i2   uuid;
  v_i3   uuid;
  v_n    integer;
  v_b    jsonb;
BEGIN
  PERFORM pg_temp.nosession();

  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES ('e0ad0000-0000-4000-8000-000000000001', 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  -- El plan lo crea el gerente del encargo (EXCHANGE_RATE_FORBIDDEN); las cuotas, como el resto, sin sesion.
  PERFORM pg_temp.impersonate(1);
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate) VALUES (v_wo, 30, 6.96)
    RETURNING plan_id INTO v_plan;
  PERFORM pg_temp.nosession();

  -- i1: factura en 5 días (proxima). i2: confirmada pero con la fecha ya pasada (vencida). i3: factura el propio lunes.
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage, amount, status,
                                              agreed_invoice_date, agreed_payment_date,
                                              invoice_exchange_rate, payment_exchange_rate)
  VALUES (v_plan, v_wo, 1, 40, 400, 'Pending', v_mon + 5, v_mon + 35, 6.96, 6.96) RETURNING installment_id INTO v_i1;
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage, amount, status,
                                              agreed_invoice_date, agreed_payment_date,
                                              invoice_exchange_rate, payment_exchange_rate)
  VALUES (v_plan, v_wo, 2, 30, 300, 'Pending', v_mon - 3, v_mon + 27, 6.96, 6.96) RETURNING installment_id INTO v_i2;
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage, amount, status,
                                              agreed_invoice_date, agreed_payment_date,
                                              invoice_exchange_rate, payment_exchange_rate)
  VALUES (v_plan, v_wo, 3, 30, 300, 'Pending', v_mon, v_mon + 30, 6.96, 6.96) RETURNING installment_id INTO v_i3;
  -- El plan solo se carga sobre una OT que no esta aprobada; luego se aprueba (solo approval_status, sin firma:
  -- notify_work_order_events no emite nada por ese salto).
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  UPDATE public.wo_payment_installments
     SET confirmation_status = 'confirmada', confirmed_for_date = v_mon - 3
   WHERE installment_id = v_i2;
  DELETE FROM public.notifications;

  -- Lunes: las tres cuotas, cada una UNA vez para Cobranzas (i2 vencida, i1 y i3 proximas).
  v_b := pg_temp.blocks(4, v_mon) -> 'installments' -> 'items';
  PERFORM pg_temp.expect('caso 7: Cobranzas ve las tres cuotas el lunes', jsonb_array_length(v_b)::text, '3');
  PERFORM pg_temp.expect('caso 7: la confirmada con fecha pasada va a Vencidas',
    (SELECT i->>'bucket' FROM jsonb_array_elements(v_b) i WHERE (i->>'installment_number')::int = 2), 'overdue');
  PERFORM pg_temp.expect('caso 7: la cuota en su propia fecha es Proxima',
    (SELECT i->>'bucket' FROM jsonb_array_elements(v_b) i WHERE (i->>'installment_number')::int = 3), 'upcoming');
  PERFORM pg_temp.expect('caso 7: la de dentro de 5 dias es Proxima',
    (SELECT i->>'bucket' FROM jsonb_array_elements(v_b) i WHERE (i->>'installment_number')::int = 1), 'upcoming');
  SELECT COUNT(*) INTO v_n FROM (SELECT i->>'installment_number' FROM jsonb_array_elements(v_b) i
                                  GROUP BY 1 HAVING COUNT(*) > 1) d;
  PERFORM pg_temp.expect('caso 7: ninguna cuota se repite entre bloques', v_n::text, '0');
  -- El gerente de Contabilidad solo recibe las vencidas.
  PERFORM pg_temp.expect('caso 7: el gerente de Contabilidad solo recibe vencidas',
    (SELECT string_agg(DISTINCT i->>'bucket', ',') FROM jsonb_array_elements(
       pg_temp.blocks(6, v_mon) -> 'installments' -> 'items') i), 'overdue');
  -- Martes: solo vencidas; i3 al dia siguiente de su fecha pasa a vencida.
  v_b := pg_temp.blocks(4, v_tue) -> 'installments' -> 'items';
  PERFORM pg_temp.expect('caso 7: el martes solo salen las vencidas (i2 e i3)', jsonb_array_length(v_b)::text, '2');
  PERFORM pg_temp.expect('caso 7: al dia siguiente la cuota de su fecha esta vencida',
    (SELECT i->>'bucket' FROM jsonb_array_elements(v_b) i WHERE (i->>'installment_number')::int = 3), 'overdue');
  PERFORM pg_temp.expect('caso 7: lo vencido es urgente',
    pg_temp.blocks(4, v_tue) -> 'installments' ->> 'urgent', 'true');
  -- 2026-12-16: el enlace del correo. Contabilidad y Cobranzas a su pantalla, con el tipo de atraso; el gerente, a sus OT.
  PERFORM pg_temp.expect('caso 7: sin facturar a tiempo = atraso de facturación',
    (SELECT string_agg(DISTINCT i->>'late', ',') FROM jsonb_array_elements(v_b) i), 'billing');
  PERFORM pg_temp.expect('caso 7: pantalla de Cobranzas para Cobranzas y Contabilidad, no para el gerente',
    concat_ws('|', pg_temp.blocks(4, v_tue) -> 'installments' ->> 'screen', pg_temp.blocks(6, v_tue) -> 'installments' ->> 'screen',
              COALESCE(pg_temp.blocks(1, v_tue) -> 'installments' ->> 'screen', 'ninguna')), 'collections|collections|ninguna');
  PERFORM pg_temp.expect('caso 7: ... y el gerente sí recibe el bloque',
    (pg_temp.blocks(1, v_tue) ? 'installments')::text, 'true');
  RAISE NOTICE 'PASS 7 — cada cuota va en un solo bloque; vencida desde el dia siguiente a su fecha';

  -- Se dejan para los casos 8 a 11.
  PERFORM set_config('nr.wo', v_wo::text, true);
  PERFORM set_config('nr.plan', v_plan::text, true);
  PERFORM set_config('nr.i1', v_i1::text, true);
END $$;

-- ── Casos 8, 9, 10, 11 y 19: cuotas confirmada / no confirmada / facturada, y la copia (CC) ──────────────
DO $$
DECLARE
  v_wo   uuid := current_setting('nr.wo')::uuid;
  v_hoy  date := (now() AT TIME ZONE 'America/La_Paz')::date;
  v_mon  date := pg_temp.fri() + 3;
  v_i1   uuid;
  v_i2   uuid;
  v_i3   uuid;
  v_row  public.wo_payment_installments;
  v_n    integer;
  v_cc   uuid[];
BEGIN
  SELECT installment_id INTO v_i1 FROM public.wo_payment_installments WHERE wo_id = v_wo AND installment_number = 1;
  SELECT installment_id INTO v_i2 FROM public.wo_payment_installments WHERE wo_id = v_wo AND installment_number = 2;
  SELECT installment_id INTO v_i3 FROM public.wo_payment_installments WHERE wo_id = v_wo AND installment_number = 3;
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- 8. El gerente confirma la cuota 1: Cobranzas (los dos analistas) con campana y correo; el gerente va en copia
  --    SIN campana. Confirmar dos veces la misma fecha da UN aviso por analista.
  PERFORM pg_temp.impersonate(1);
  PERFORM public.record_installment_confirmation(v_i1, true, v_mon + 5, NULL, NULL, NULL);
  PERFORM pg_temp.nosession();

  PERFORM pg_temp.expect('caso 8: campana a los dos analistas de Cobranzas',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',' ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key = 'wo.installment.confirmed'), '04,05');
  PERFORM pg_temp.expect('caso 8: el gerente no recibe campana de la confirmacion',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'wo.installment.confirmed' AND recipient_staff_id = pg_temp.sid(1)), '0');
  PERFORM pg_temp.expect('caso 8 (2026-12-22): el aviso nombra al cliente por su razon social',
    (SELECT string_agg(DISTINCT payload->>'client_name', ',') FROM public.notifications
      WHERE type_key = 'wo.installment.confirmed'), 'NR Cliente');
  PERFORM pg_temp.expect('caso 8: correo a los dos analistas',
    (SELECT COUNT(*)::text FROM public.notification_emails WHERE type_key = 'wo.installment.confirmed'), '2');
  PERFORM pg_temp.expect('caso 8 y 19: el gerente queda en cc_staff_ids de la primera fila',
    (SELECT cc_staff_ids::text FROM public.notification_emails
      WHERE type_key = 'wo.installment.confirmed' AND recipient_staff_id = pg_temp.sid(4)),
    '{' || pg_temp.sid(1)::text || '}');
  PERFORM pg_temp.expect('caso 19: y su direccion en cc_emails',
    (SELECT cc_emails::text FROM public.notification_emails
      WHERE type_key = 'wo.installment.confirmed' AND recipient_staff_id = pg_temp.sid(4)), '{nr-1@ruizmier.com}');
  -- 11. Varios analistas: la copia va SOLO en la primera fila.
  PERFORM pg_temp.expect('caso 11: la segunda fila no lleva copia',
    (SELECT cardinality(cc_staff_ids)::text FROM public.notification_emails
      WHERE type_key = 'wo.installment.confirmed' AND recipient_staff_id = pg_temp.sid(5)), '0');
  PERFORM pg_temp.expect('caso 11: una sola fila con copia',
    (SELECT COUNT(*)::text FROM public.notification_emails
      WHERE type_key = 'wo.installment.confirmed' AND cardinality(cc_staff_ids) > 0), '1');

  PERFORM pg_temp.impersonate(1);
  PERFORM public.record_installment_confirmation(v_i1, true, v_mon + 5, NULL, NULL, NULL);
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 8: confirmar dos veces no duplica la campana',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = 'wo.installment.confirmed'), '2');
  PERFORM pg_temp.expect('caso 8: ni el correo',
    (SELECT COUNT(*)::text FROM public.notification_emails WHERE type_key = 'wo.installment.confirmed'), '2');
  RAISE NOTICE 'PASS 8, 11 y 19 — confirmada: Cobranzas con campana y correo, gerente en copia solo en la primera fila';

  -- 9. "No confirma": UN aviso not_confirmed por analista (con la fecha nueva) y ningun rescheduled.
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  PERFORM pg_temp.impersonate(1);
  PERFORM public.record_installment_confirmation(v_i3, false, v_mon, 'sin liquidez', v_hoy + 60, v_hoy + 90);
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 9: un not_confirmed por analista',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = 'wo.installment.not_confirmed'), '2');
  PERFORM pg_temp.expect('caso 9: con la fecha nueva',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'wo.installment.not_confirmed' AND COALESCE(payload->>'new_date', '') <> ''), '2');
  PERFORM pg_temp.expect('caso 9 (2026-12-22): con el cliente',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'wo.installment.not_confirmed' AND payload->>'client_name' = 'NR Cliente'), '2');
  PERFORM pg_temp.expect('caso 9: y ningun rescheduled',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = 'wo.installment.rescheduled'), '0');
  PERFORM pg_temp.expect('caso 9: correo con copia al gerente',
    (SELECT cc_staff_ids::text FROM public.notification_emails
      WHERE type_key = 'wo.installment.not_confirmed' AND recipient_staff_id = pg_temp.sid(4)),
    '{' || pg_temp.sid(1)::text || '}');
  RAISE NOTICE 'PASS 9 — "no confirma" emite un solo aviso con la fecha nueva';

  -- 10. Facturada y realizada: el gerente es el principal; Cobranzas y el gerente de Contabilidad, en copia;
  --     status_changed se mantiene.
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  UPDATE public.wo_payment_installments
     SET status = 'Invoiced',
         collection_invoice_date = v_hoy - 5,
         collection_payment_date = v_hoy + 25
   WHERE installment_id = v_i2;
  PERFORM pg_temp.expect('caso 10: facturada va al gerente general',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',') FROM public.notifications
      WHERE type_key = 'wo.installment.billed' AND payload->>'context' = 'invoiced'), '01');
  PERFORM pg_temp.expect('caso 10: con copia a Cobranzas y al gerente de Contabilidad',
    (SELECT cc_staff_ids::text FROM public.notification_emails
      WHERE type_key = 'wo.installment.billed' AND recipient_staff_id = pg_temp.sid(1)),
    '{' || pg_temp.sid(4)::text || ',' || pg_temp.sid(5)::text || ',' || pg_temp.sid(6)::text || '}');
  PERFORM pg_temp.expect('caso 10: status_changed se mantiene (Cobranzas y Contabilidad)',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'wo.installment.status_changed' AND recipient_staff_id IN
            (pg_temp.sid(4), pg_temp.sid(5), pg_temp.sid(6))), '3');
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  UPDATE public.wo_payment_installments
     SET status = 'Completed', payment_date_actual = v_hoy
   WHERE installment_id = v_i2;
  PERFORM pg_temp.expect('caso 10: realizada tambien va al gerente general',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',') FROM public.notifications
      WHERE type_key = 'wo.installment.billed' AND payload->>'context' = 'completed'), '01');
  RAISE NOTICE 'PASS 10 — facturada y realizada: gerente principal, copia a Cobranzas y Contabilidad, status_changed se mantiene';

  -- 19. La copia nunca incluye al principal ni repite direcciones.
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  v_n := public.notif_notify_with_cc('wo.installment.billed', ARRAY[pg_temp.sid(1)], 'nr-cc-1', '{}'::jsonb,
                                     ARRAY[pg_temp.sid(1), pg_temp.sid(4), pg_temp.sid(4)]);
  SELECT cc_staff_ids INTO v_cc FROM public.notification_emails
   WHERE type_key = 'wo.installment.billed' AND recipient_staff_id = pg_temp.sid(1);
  PERFORM pg_temp.expect('caso 19: sin el principal y sin repetidos', v_cc::text, '{' || pg_temp.sid(4)::text || '}');
  -- claim_notification_emails devuelve las copias.
  PERFORM pg_temp.expect('caso 19: claim devuelve cc_emails',
    (SELECT c.cc_emails::text FROM public.claim_notification_emails(10) c WHERE c.type_key = 'wo.installment.billed'),
    '{nr-4@ruizmier.com}');
  RAISE NOTICE 'PASS 19 — la copia queda en cc_staff_ids sin el principal ni repetidos, y claim la devuelve';
END $$;

-- ── Caso 12: cambio de responsables ─────────────────────────────────────────
DO $$
DECLARE
  v_eng uuid := 'e0ad0000-0000-4000-8000-000000000001';
BEGIN
  PERFORM pg_temp.nosession();
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- En un solo guardado: el Socio P sale y RP entra; el especialista ITA sale de su cargo y entra al de TAX.
  UPDATE public.engagements
     SET partner_id = pg_temp.sid(9), specialist_it_id = NULL, specialist_tax_id = pg_temp.sid(10)
   WHERE engagement_id = v_eng;

  PERFORM pg_temp.expect('caso 12: P recibe un solo aviso, el de salida',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(2)
        AND payload->'changes' = '[{"role":"partner","direction":"out"}]'::jsonb
        AND payload->>'context' = 'out'), '1');
  PERFORM pg_temp.expect('caso 12: RP recibe un solo aviso, el de entrada',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(9)
        AND payload->'changes' = '[{"role":"partner","direction":"in"}]'::jsonb), '1');
  PERFORM pg_temp.expect('caso 12: ITA recibe UN aviso con las dos novedades (sale de ITA, entra a TAX)',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(10)
        AND jsonb_array_length(payload->'changes') = 2), '1');
  PERFORM pg_temp.expect('caso 12: quien entra no recibe ademas la designacion',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key IN ('engagement.specialist_assigned', 'engagement.sqr_assigned', 'engagement.encargado_assigned')
        AND recipient_staff_id IN (pg_temp.sid(9), pg_temp.sid(10))), '0');
  PERFORM pg_temp.expect('caso 12: el admin recibe campana de auditoria',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(11)), '1');
  PERFORM pg_temp.expect('caso 12: correo individual a quien entra o sale (P, RP e ITA), no al admin',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',' ORDER BY recipient_staff_id::text)
       FROM public.notification_emails WHERE type_key = 'engagement.owners.changed'), '02,09,0a');
  RAISE NOTICE 'PASS 12 — un aviso por persona y guardado, a quien entra y a quien sale, sin la designacion aparte';

  -- Se devuelve el encargo a como estaba para los casos siguientes.
  UPDATE public.engagements
     SET partner_id = pg_temp.sid(2), specialist_it_id = pg_temp.sid(10), specialist_tax_id = NULL
   WHERE engagement_id = v_eng;
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
END $$;

-- ── Casos 13 y 14: OT (Riesgos, rechazos, especialistas) ────────────────────
DO $$
DECLARE
  v_eng uuid := 'e0ad0000-0000-4000-8000-000000000003';
  v_wo  uuid;
BEGIN
  PERFORM pg_temp.nosession();
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, specialist_it_id, created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng, 'c0ad0000-0000-4000-8000-000000000001', 'NR Encargo Tres', 'NR03',
          pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(10), pg_temp.sid(1), '2099-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- La pista de Riesgos exige una sesion autorizada: el admin firma y revierte (como en la suite fase1).
  PERFORM pg_temp.impersonate(11);
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;

  PERFORM pg_temp.expect('caso 13: submitted_partner al Socio',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',') FROM public.notifications
      WHERE type_key = 'wo.submitted_partner'), '02');
  PERFORM pg_temp.expect('caso 13: submitted_risk solo al supervisor de Riesgos',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',') FROM public.notifications
      WHERE type_key = 'wo.submitted_risk'), '08');
  PERFORM pg_temp.expect('caso 13: submitted_partner lleva el dato de cuotas',
    (SELECT (payload->>'has_installments') FROM public.notifications WHERE type_key = 'wo.submitted_partner'), 'false');
  PERFORM pg_temp.expect('caso 13: correo al Socio y al supervisor',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',' ORDER BY recipient_staff_id::text)
       FROM public.notification_emails WHERE type_key IN ('wo.submitted_partner', 'wo.submitted_risk')), '02,08');

  UPDATE public.work_orders SET risk_status = 'Rejected', risk_notes = 'faltan datos' WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 13: el rechazo de Riesgos va solo al gerente general, con correo',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',') FROM public.notifications
      WHERE type_key = 'wo.rejected_risk'), '01');
  PERFORM pg_temp.expect('caso 13: rechazo con correo inmediato',
    (SELECT COUNT(*)::text FROM public.notification_emails
      WHERE type_key = 'wo.rejected_risk' AND recipient_staff_id = pg_temp.sid(1)), '1');

  UPDATE public.work_orders SET emergency_review_by = pg_temp.sid(8), emergency_review_at = now() WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 13: step1_done solo al Socio de Riesgos',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',') FROM public.notifications
      WHERE type_key = 'wo.emergency.step1_done'), '09');
  PERFORM pg_temp.expect('caso 13: step1_done con correo',
    (SELECT COUNT(*)::text FROM public.notification_emails
      WHERE type_key = 'wo.emergency.step1_done' AND recipient_staff_id = pg_temp.sid(9)), '1');
  RAISE NOTICE 'PASS 13 — Riesgos y rechazos llegan solo a quien corresponde, con correo';

  -- 14. El gerente especialista (ITA) no recibe avisos de OT ni de horas del encargo.
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 14: el especialista no recibe avisos de OT ni de horas',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE recipient_staff_id = pg_temp.sid(10)
        AND (type_key LIKE 'wo.%' OR type_key LIKE 'timesheet.%' OR type_key LIKE 'approval.%')), '0');
  PERFORM pg_temp.expect('caso 14: ni ita_manager ni tax_manager tienen wo.approved_risk',
    (SELECT COUNT(*)::text FROM public.notification_role_types
      WHERE type_key = 'wo.approved_risk' AND role_key IN ('ita_manager', 'tax_manager')), '0');
  PERFORM pg_temp.expect('caso 14: el senior no tiene wo.submitted_partner',
    (SELECT COUNT(*)::text FROM public.notification_role_types
      WHERE type_key = 'wo.submitted_partner' AND role_key = 'senior'), '0');
  RAISE NOTICE 'PASS 14 — el especialista no recibe avisos de OT ni de horas';
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
END $$;

-- ── Casos 15, 16 y 17: fondos ───────────────────────────────────────────────
DO $$
DECLARE
  v_wo   uuid;
  v_fr   uuid := 'f0ad0000-0000-4000-8000-000000000001';
  v_fr2  uuid := 'f0ad0000-0000-4000-8000-000000000002';
  v_ids  uuid[];
  v_one  uuid;
  v_hoy  date;
BEGIN
  PERFORM pg_temp.nosession();
  SELECT wo_id INTO v_wo FROM public.work_orders WHERE engagement_id = 'e0ad0000-0000-4000-8000-000000000001';

  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id, start_date, end_date, status)
  SELECT 'e0ad0000-0000-4000-8000-000000000001', pg_temp.sid(12),
         'ca0ad000-0000-4000-8000-000000000001', current_date - 1, current_date + 30, 'CONFIRMED';

  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id, total_requested_amount, currency, status, disbursed_at)
  VALUES (v_fr, pg_temp.sid(12), 400, 'BOB', 'fondos_entregados', now());
  INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount) VALUES (v_fr, v_wo, 400);
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status)
  SELECT v_fr, v_wo, CURRENT_DATE, 100, 'BOB', 'pendiente_aprobacion' FROM generate_series(1, 4);
  SELECT array_agg(fre_id ORDER BY fre_id) INTO v_ids FROM public.fund_request_expenses WHERE fund_request_id = v_fr;
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- 15. Lote de 3 de 4 aprobados por el gerente en UNA sentencia: un batch_approved (n=3, m=4) al solicitante y un
  --     batch_sent_to_review a cada persona de Contabilidad. Y ningun aviso por gasto.
  UPDATE public.fund_request_expenses SET status = 'aprobado_gerente' WHERE fre_id = ANY (v_ids[1:3]);

  PERFORM pg_temp.expect('caso 15: un batch_approved con n=3 y m=4 al solicitante',
    (SELECT concat_ws('|', COUNT(*), MIN(payload->>'n'), MIN(payload->>'m'), MIN(payload->>'stage'))
       FROM public.notifications WHERE type_key = 'fund.expense.batch_approved' AND recipient_staff_id = pg_temp.sid(12)),
    '1|3|4|manager');
  PERFORM pg_temp.expect('caso 15: un batch_sent_to_review por persona de Contabilidad, con n=3',
    (SELECT string_agg(right(recipient_staff_id::text, 2) || ':' || (payload->>'n'), ',' ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key = 'fund.expense.batch_sent_to_review'), '06:3,07:3');
  PERFORM pg_temp.expect('caso 15: sin avisos por gasto',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key IN ('fund.expense.decided', 'fund.expense.sent_to_support_review', 'fund.expense.reviewed')), '0');
  PERFORM pg_temp.expect('caso 15: los avisos agrupados no mandan correo',
    (SELECT COUNT(*)::text FROM public.notification_emails
      WHERE type_key IN ('fund.expense.batch_approved', 'fund.expense.batch_sent_to_review')), '0');

  -- La revision contable de 1 gasto: n=1.
  DELETE FROM public.notifications;
  PERFORM pg_temp.impersonate(6);  -- Contabilidad: la transicion exige expense_settlement.update
  UPDATE public.fund_request_expenses SET status = 'revisado_asistente' WHERE fre_id = v_ids[1];
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 15: revision contable de 1 gasto, n=1',
    (SELECT concat_ws('|', COUNT(*), MIN(payload->>'n'), MIN(payload->>'stage'))
       FROM public.notifications WHERE type_key = 'fund.expense.batch_approved' AND recipient_staff_id = pg_temp.sid(12)),
    '1|1|accounting');
  PERFORM pg_temp.expect('caso 15: la revision contable no vuelve a avisar a Contabilidad',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = 'fund.expense.batch_sent_to_review'), '0');
  RAISE NOTICE 'PASS 15 — el lote aprobado sale como un aviso n/m, sin avisos por gasto';

  -- 16. Plazos: 7 dias antes del dia 3, el dia 3 y el dia 5 si; el dia 4 no.
  --     Periodo noviembre: fecha fin = 03/12; fin de revision = 05/12. Hay un borrador (solicitante), un gasto por
  --     aprobar (gerente) y dos por revisar (Contabilidad).
  SET LOCAL session_replication_role = replica;
  UPDATE public.fund_requests SET expense_period_month = date '2026-11-01' WHERE fund_request_id = v_fr;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status)
  VALUES (v_fr, v_wo, CURRENT_DATE, 50, 'BOB', 'borrador');
  DELETE FROM public.notifications;

  PERFORM public.notif_emit_fund_deadline_reminders(date '2026-11-26');
  PERFORM pg_temp.expect('caso 16: 7 dias antes (26/11): solicitante y gerente, no Contabilidad',
    (SELECT string_agg(right(recipient_staff_id::text, 2) || ':' || type_key, ',' ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key LIKE 'fund.expense.%_reminder'),
    '01:fund.expense.approval_reminder,0c:fund.expense.deadline_reminder');
  PERFORM pg_temp.expect('caso 16: el plazo viaja como DD/MM/YYYY',
    (SELECT DISTINCT payload->>'deadline_label' FROM public.notifications WHERE type_key = 'fund.expense.deadline_reminder'),
    '03/12/2026');

  DELETE FROM public.notifications;
  PERFORM public.notif_emit_fund_deadline_reminders(date '2026-12-03');
  PERFORM pg_temp.expect('caso 16: el dia 3: solicitante, gerente y Contabilidad (primer dia de revision)',
    (SELECT string_agg(right(recipient_staff_id::text, 2) || ':' || type_key, ',' ORDER BY recipient_staff_id::text, type_key)
       FROM public.notifications WHERE type_key LIKE 'fund.expense.%_reminder'),
    '01:fund.expense.approval_reminder,06:fund.expense.review_reminder,07:fund.expense.review_reminder,0c:fund.expense.deadline_reminder');
  PERFORM pg_temp.expect('caso 16: el ultimo dia de registro lo dice',
    (SELECT DISTINCT payload->>'context' FROM public.notifications WHERE type_key = 'fund.expense.deadline_reminder'),
    'last_day');

  DELETE FROM public.notifications;
  PERFORM public.notif_emit_fund_deadline_reminders(date '2026-12-04');
  PERFORM pg_temp.expect('caso 16: el dia 4 no avisa a nadie',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key LIKE 'fund.expense.%_reminder'), '0');

  PERFORM public.notif_emit_fund_deadline_reminders(date '2026-12-05');
  PERFORM pg_temp.expect('caso 16: el dia 5 solo Contabilidad, con el ultimo dia',
    (SELECT string_agg(right(recipient_staff_id::text, 2) || ':' || COALESCE(payload->>'context', '-'), ',' ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key LIKE 'fund.expense.%_reminder'),
    '06:last_day,07:last_day');
  PERFORM pg_temp.expect('caso 16: los plazos de fondos son solo campana',
    (SELECT COUNT(*)::text FROM public.notification_emails WHERE type_key LIKE 'fund.expense.%_reminder'), '0');
  RAISE NOTICE 'PASS 16 — plazos de fondos: dias 3-7, 3 y 5 si; el 4 no';

  -- 17. fund.request.submitted_for_approval: un aviso al gerente con parte pendiente (y correo).
  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id, total_requested_amount, currency, status)
  VALUES (v_fr2, pg_temp.sid(12), 200, 'BOB', 'borrador');
  INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount) VALUES (v_fr2, v_wo, 200);
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  UPDATE public.fund_requests SET status = 'pendiente_aprobacion' WHERE fund_request_id = v_fr2;
  PERFORM pg_temp.expect('caso 17: un aviso al gerente con parte pendiente',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',') FROM public.notifications
      WHERE type_key = 'fund.request.submitted_for_approval'), '01');
  PERFORM pg_temp.expect('caso 17: con correo',
    (SELECT COUNT(*)::text FROM public.notification_emails
      WHERE type_key = 'fund.request.submitted_for_approval' AND recipient_staff_id = pg_temp.sid(1)), '1');
  RAISE NOTICE 'PASS 17 — la solicitud por aprobar avisa una vez al gerente con parte pendiente';
END $$;

-- ── Caso 18: un tipo con email_enabled = false no encola nada ───────────────
DO $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM pg_temp.nosession();
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  -- wo.approved_partner: el gerente lo recibe por campana (alcance assigned) y el tipo NO esta entre los 23.
  v_id := public.notify_staff('wo.approved_partner', pg_temp.sid(1), 'nr-18', '{}'::jsonb);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — caso 18: el aviso de campana no se creo';
  END IF;
  PERFORM pg_temp.expect('caso 18: sin la bandera no hay correo',
    (SELECT COUNT(*)::text FROM public.notification_emails WHERE type_key = 'wo.approved_partner'), '0');
  -- Un tipo con la bandera si encola.
  PERFORM public.notify_staff('wo.rejected_partner', pg_temp.sid(1), 'nr-18b', '{}'::jsonb);
  PERFORM pg_temp.expect('caso 18: con la bandera si hay correo',
    (SELECT COUNT(*)::text FROM public.notification_emails WHERE type_key = 'wo.rejected_partner'), '1');
  RAISE NOTICE 'PASS 18 — solo los tipos con email_enabled encolan correo';
END $$;

-- ── Caso 20: O2/O3 — el aviso del cargo sale al habilitarse el encargo, no en el alta ─────────────────────
-- plan_v2 (punto 2 de notif, 07/12/2026), R1-R3. Fixtures extra: 14 SEM semisenior (encargado) y 15 TAX tax_manager.
-- Cargos: socio P(02, partner), gerente M(01, manager), SQR SEN(0c, senior), encargado SEM(0e), ITA(0a), TAX(0f).
DO $$
DECLARE
  v_eng  uuid;
  v_wo   uuid;
  v_soc  uuid := (SELECT society_id FROM public.society ORDER BY name LIMIT 1);
  v_cli  uuid := 'c0ad0000-0000-4000-8000-000000000001';
  v_n    integer;
  v_asg  constant text[] := ARRAY['engagement.sqr_assigned', 'engagement.encargado_assigned', 'engagement.specialist_assigned'];
BEGIN
  PERFORM pg_temp.nosession();
  INSERT INTO auth.users (id) SELECT pg_temp.uid(n) FROM generate_series(14, 15) n;
  INSERT INTO public.user_roles (user_id, role, role_key)
  SELECT pg_temp.uid(v.n), v.legacy::public.app_role, v.rk
    FROM (VALUES (14, 'staff', 'semisenior'), (15, 'staff', 'tax_manager')) AS v(n, legacy, rk)
  ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;
  INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active, practica_id, society_id)
  SELECT pg_temp.sid(n), pg_temp.uid(n), 'NR' || n, 'Reest', 'nr-' || n || '@ruizmier.com', true,
         (SELECT practica_id FROM public.practicas WHERE code = 1), v_soc
    FROM generate_series(14, 15) n;

  -- 20.1 Alta con OT requerida: solo el socio y el gerente reciben algo.
  v_eng := 'e0ad0000-0000-4000-8000-000000000020';
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  sqr_id, encargado_id, specialist_it_id, specialist_tax_id, created_by_staff_id,
                                  fecha_cierre, society_id)
  VALUES (v_eng, v_cli, 'NR Encargo Veinte', 'NR20', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(12), pg_temp.sid(14),
          pg_temp.sid(10), pg_temp.sid(15), pg_temp.sid(1), '2099-12-31', v_soc);
  PERFORM pg_temp.expect('caso 20.1: en el alta, engagement.created solo al socio y al gerente',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',' ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key = 'engagement.created' AND entity_id = v_eng::text), '01,02');
  PERFORM pg_temp.expect('caso 20.1: en el alta nadie recibe un aviso de cargo (SQR, encargado, especialistas)',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = ANY (v_asg)), '0');

  -- 20.2 La OT se aprueba (Socio, Riesgos y cierre): reciben su aviso de cargo los 4, una vez, y sin "a tu cargo".
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  PERFORM pg_temp.impersonate(11);
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approved_by = pg_temp.sid(2), approved_at = now() WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 20.2: la firma del Socio sola no libera ningun aviso de cargo',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = ANY (v_asg)), '0');
  UPDATE public.work_orders SET risk_status = 'Approved', risk_approved_by = pg_temp.sid(8), risk_approved_at = now()
   WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 20.2: ni la de Riesgos mientras la OT no cierra',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = ANY (v_asg)), '0');
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 20.2: al cerrar la OT salen los 4 avisos de cargo, uno por persona y tipo',
    (SELECT string_agg(right(recipient_staff_id::text, 2) || ':' || type_key || ':' || COALESCE(payload->>'context', '-'), ','
                       ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key = ANY (v_asg)),
    '0a:engagement.specialist_assigned:it,0c:engagement.sqr_assigned:-,0e:engagement.encargado_assigned:-,0f:engagement.specialist_assigned:tax');
  PERFORM pg_temp.expect('caso 20.2: ninguno recibe ademas "a tu cargo"',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.created' AND recipient_staff_id IN (pg_temp.sid(10), pg_temp.sid(12), pg_temp.sid(14), pg_temp.sid(15))), '0');
  PERFORM pg_temp.expect('caso 20.2: socio y gerente no reciben avisos de cargo',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = ANY (v_asg) AND recipient_staff_id IN (pg_temp.sid(1), pg_temp.sid(2))), '0');
  PERFORM pg_temp.expect('caso 20.2: sin correo por evento para estos tipos (CA-O2-06)',
    (SELECT COUNT(*)::text FROM public.notification_emails WHERE type_key = ANY (v_asg)), '0');

  -- 20.3 Revertir y reaprobar la misma OT: no reenvia.
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  -- (work_orders tiene UNIQUE(engagement_id): hoy un encargo no puede tener una segunda OT.)
  PERFORM pg_temp.expect('caso 20.3: la reaprobacion no reenvia (siguen 4 avisos de cargo)',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = ANY (v_asg)), '4');
  RAISE NOTICE 'PASS 20 — alta: solo "a tu cargo" al socio y gerente; avisos de cargo al aprobarse la OT, una sola vez';

  -- 20.4 Una OT rechazada por Riesgos no habilita: la aprobacion con risk_status = Rejected no libera nada.
  v_eng := 'e0ad0000-0000-4000-8000-000000000021';
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  sqr_id, created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng, v_cli, 'NR Encargo Veintiuno', 'NR21', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(12), pg_temp.sid(1),
          '2099-12-31', v_soc);
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status, risk_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft', 'Rejected') RETURNING wo_id INTO v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 20.4: con Riesgos en Rejected la OT no habilita ni avisa',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.sqr_assigned' AND entity_id = v_eng::text), '0');

  -- 20.5 Emergencia: Riesgos (paso 1) y Socio (paso 2) ya firmaron y la OT pasa a Approved: se libera.
  v_eng := 'e0ad0000-0000-4000-8000-000000000022';
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  sqr_id, encargado_id, created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng, v_cli, 'NR Encargo Veintidos', 'NR22', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(12), pg_temp.sid(14),
          pg_temp.sid(1), '2099-12-31', v_soc);
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  PERFORM pg_temp.impersonate(11);
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;
  UPDATE public.work_orders SET emergency_review_by = pg_temp.sid(8), emergency_review_at = now() WHERE wo_id = v_wo;
  UPDATE public.work_orders SET risk_status = 'Emergency_Approved', emergency_partner_by = pg_temp.sid(9),
                                emergency_partner_at = now(), emergency_deadline_at = now() + interval '7 days'
   WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 20.5: la emergencia aprobada por Riesgos, sin la firma del Socio, no libera',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = ANY (v_asg) AND entity_id = v_eng::text), '0');
  UPDATE public.work_orders SET approved_by = pg_temp.sid(2), approved_at = now() WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 20.5: con la firma del Socio la OT pasa a Approved y se libera (SQR y encargado)',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',' ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key = ANY (v_asg) AND entity_id = v_eng::text), '0c,0e');
  RAISE NOTICE 'PASS 20b — una OT rechazada por Riesgos no habilita; la aprobacion por emergencia si';
END $$;

DO $$
DECLARE
  v_eng  uuid;
  v_wo   uuid;
  v_soc  uuid := (SELECT society_id FROM public.society ORDER BY name LIMIT 1);
  v_cli  uuid := 'c0ad0000-0000-4000-8000-000000000001';
  v_asg  constant text[] := ARRAY['engagement.sqr_assigned', 'engagement.encargado_assigned', 'engagement.specialist_assigned'];
BEGIN
  PERFORM pg_temp.nosession();
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- 20.6 Doble cargo: el socio tambien es SQR (NR23) y otro socio (rol ita_manager) tambien es el especialista ITA
  -- (NR27); el gerente no puede ser especialista (chk_engagements_manager_not_specialist).
  -- Sin OT y de Cliente el encargo nace habilitado: el aviso de cargo sale en el alta (caso b), sin repetir.
  v_eng := 'e0ad0000-0000-4000-8000-000000000023';
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  sqr_id, encargado_id, created_by_staff_id, fecha_cierre, society_id,
                                  work_order_required)
  VALUES (v_eng, v_cli, 'NR Encargo Veintitres', 'NR23', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(2), pg_temp.sid(14),
          pg_temp.sid(1), '2099-12-31', v_soc, false);
  PERFORM pg_temp.expect('caso 20.6: el socio (tambien SQR) recibe 1 "a tu cargo" y 0 de SQR',
    (SELECT COUNT(*) FILTER (WHERE type_key = 'engagement.created')::text || '/' ||
            COUNT(*) FILTER (WHERE type_key = 'engagement.sqr_assigned')::text
       FROM public.notifications WHERE recipient_staff_id = pg_temp.sid(2)), '1/0');
  PERFORM pg_temp.expect('caso 20.6: sin OT de Cliente, el encargado recibe su aviso en el alta',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.encargado_assigned' AND recipient_staff_id = pg_temp.sid(14)), '1');
  DELETE FROM public.notifications;
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  specialist_it_id, created_by_staff_id, fecha_cierre, society_id, work_order_required)
  VALUES ('e0ad0000-0000-4000-8000-000000000027', v_cli, 'NR Encargo Veintisiete', 'NR27', pg_temp.sid(10), pg_temp.sid(1),
          pg_temp.sid(10), pg_temp.sid(1), '2099-12-31', v_soc, false);
  PERFORM pg_temp.expect('caso 20.6: el socio (tambien especialista ITA) recibe 1 "a tu cargo" y 0 de especialista',
    (SELECT COUNT(*) FILTER (WHERE type_key = 'engagement.created')::text || '/' ||
            COUNT(*) FILTER (WHERE type_key = 'engagement.specialist_assigned')::text
       FROM public.notifications WHERE recipient_staff_id = pg_temp.sid(10)), '1/0');

  -- 20.7 Sin OT y no-Cliente: nada en el alta; el aviso sale cuando el Socio aprueba el encargo.
  DELETE FROM public.notifications;
  v_eng := 'e0ad0000-0000-4000-8000-000000000024';
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  sqr_id, encargado_id, created_by_staff_id, fecha_cierre, society_id,
                                  funcion, work_order_required)
  VALUES (v_eng, (SELECT client_id FROM public.clients WHERE tax_id = '1006979026'), 'NR Encargo Veinticuatro', 'NR24',
          pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(12), pg_temp.sid(14), pg_temp.sid(1), '2099-12-31',
          (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), 2, false);
  PERFORM pg_temp.expect('caso 20.7: no-Cliente sin OT: en el alta solo "a tu cargo" (socio y gerente)',
    (SELECT COUNT(*) FILTER (WHERE type_key = 'engagement.created')::text || '/' ||
            COUNT(*) FILTER (WHERE type_key = ANY (v_asg))::text FROM public.notifications), '2/0');
  PERFORM set_config('app.partner_approval', 'on', true);
  UPDATE public.engagements
     SET partner_approval_status = 'approved', partner_approval_decided_by = pg_temp.sid(2), partner_approval_decided_at = now()
   WHERE engagement_id = v_eng;
  PERFORM set_config('app.partner_approval', 'off', true);
  PERFORM pg_temp.expect('caso 20.7: con la firma del Socio salen los avisos de cargo',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',' ORDER BY recipient_staff_id::text)
       FROM public.notifications WHERE type_key = ANY (v_asg)), '0c,0e');

  -- 20.8 Cambiar el SQR antes de la aprobacion: el nuevo recibe solo owners.changed; con la OT aprobada, 1 sqr_assigned.
  DELETE FROM public.notifications;
  v_eng := 'e0ad0000-0000-4000-8000-000000000025';
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng, v_cli, 'NR Encargo Veinticinco', 'NR25', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(1),
          '2099-12-31', v_soc);
  DELETE FROM public.notifications;
  UPDATE public.engagements SET sqr_id = pg_temp.sid(12) WHERE engagement_id = v_eng;
  PERFORM pg_temp.expect('caso 20.8: antes de la aprobacion, cambiar el SQR no emite sqr_assigned',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = 'engagement.sqr_assigned'), '0');
  PERFORM pg_temp.expect('caso 20.8: el cambio de responsables sigue auditandose (owners.changed al admin)',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(11)), '1');
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 20.8: al aprobarse la OT, el SQR vigente recibe 1 sqr_assigned',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.sqr_assigned' AND recipient_staff_id = pg_temp.sid(12)), '1');

  -- 20.9 Cargos nulos: sin SQR, encargado ni especialistas, aprobar la OT no crea filas de cargo.
  DELETE FROM public.notifications;
  v_eng := 'e0ad0000-0000-4000-8000-000000000026';
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng, v_cli, 'NR Encargo Veintiseis', 'NR26', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(1), '2099-12-31', v_soc);
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 20.9: con los cargos vacios no hay filas de cargo',
    (SELECT COUNT(*)::text FROM public.notifications WHERE type_key = ANY (v_asg)), '0');

  -- 20.10 Las funciones internas no son invocables por usuarios.
  PERFORM pg_temp.expect('caso 20.10: authenticated y anon no ejecutan las funciones internas',
    (SELECT bool_or(has_function_privilege(r, f, 'EXECUTE'))::text
       FROM unnest(ARRAY['authenticated', 'anon']) r,
            unnest(ARRAY['public.notif_engagement_assignment_release(uuid)',
                         'public.notif_engagement_is_workable(uuid)',
                         'public.notif_agg_scheduler_coverage_gap(uuid,text)',
                         'public.notif_engagement_managers_all(uuid)', 'public.notif_engagement_managers(uuid)']) f), 'false');
  RAISE NOTICE 'PASS 20c — doble cargo sin repetir, encargos sin OT, reasignacion previa, cargos vacios y privilegios';
END $$;

-- ── Caso 21: reviews de la iteración 1 y 2 (bugs/notif-ot/review.md) ─────────────────────────────────────────
-- R1/M10 cola de Riesgos con la emergencia regularizada · R3/M1 privilegios de los resolutores · M2 client.rejected ·
-- M7b aviso de cuota próxima también si está confirmada · R7 días de atraso · M13 plazos de fondos en fin de semana y
-- fecha de cierre · R6/M6 enlaces por bloque · S5 cobertura que faltaba (OT aprobadas, veredictos de horas).
DO $$
DECLARE
  v_soc   uuid := (SELECT society_id FROM public.society ORDER BY name LIMIT 1);
  v_cli   uuid := 'c0ad0000-0000-4000-8000-000000000001';
  v_eng   uuid := 'e0ad0000-0000-4000-8000-000000000030';
  v_eng2  uuid := 'e0ad0000-0000-4000-8000-000000000031';
  v_wo    uuid;
  v_wo2   uuid;
  v_plan  uuid;
  v_i1    uuid;
  v_i2    uuid;
  v_n     integer;
  v_hoy   date := (now() AT TIME ZONE 'America/La_Paz')::date;
  v_fr    uuid := 'f0ad0000-0000-4000-8000-000000000001';
  v_wofr  uuid;
  v_b     jsonb;
BEGIN
  PERFORM pg_temp.nosession();

  -- 21.1 R3/M1: ningún usuario ejecuta los resolutores ni los auxiliares internos; service_role sí. La harness borra el
  --      helper antes de la migración para simular una base con libro, donde nace con los privilegios por defecto.
  PERFORM pg_temp.expect('caso 21.1: authenticated y anon no ejecutan los resolutores internos',
    (SELECT bool_or(has_function_privilege(r, f, 'EXECUTE'))::text
       FROM unnest(ARRAY['authenticated', 'anon']) r,
            unnest(ARRAY['public.notif_engagement_managers_all(uuid)', 'public.notif_engagement_managers(uuid)',
                         'public.notif_digest_block_permission(text,jsonb)', 'public.notif_hito_habil(date)']) f),
    'false');
  PERFORM pg_temp.expect('caso 21.1: service_role conserva el EXECUTE de los resolutores',
    (SELECT bool_and(has_function_privilege('service_role', f, 'EXECUTE'))::text
       FROM unnest(ARRAY['public.notif_engagement_managers_all(uuid)', 'public.notif_engagement_managers(uuid)',
                         'public.notif_digest_block_permission(text,jsonb)', 'public.notif_hito_habil(date)']) f),
    'true');
  RAISE NOTICE 'PASS 21.1 — los resolutores internos solo los ejecuta service_role';

  -- 21.2 M2: client.rejected existe aunque la base ya tuviera registrado el seed (la harness lo borra antes de la
  --      migración): el tipo, con correo, y sus 9 concesiones.
  PERFORM pg_temp.expect('caso 21.2: el tipo client.rejected existe con correo',
    (SELECT email_enabled::text FROM public.notification_types WHERE type_key = 'client.rejected'), 'true');
  PERFORM pg_temp.expect('caso 21.2: client.rejected tiene sus 9 concesiones',
    (SELECT COUNT(*)::text FROM public.notification_role_types WHERE type_key = 'client.rejected'), '9');
  RAISE NOTICE 'PASS 21.2 — client.rejected se asegura en la migración';

  -- 21.3 R1/M10: la regularización de una emergencia cuenta en la cola del supervisor (no en la del Socio de Riesgos).
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng, v_cli, 'NR Encargo Treinta', 'NR30', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(1), '2099-12-31', v_soc);
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  PERFORM pg_temp.impersonate(11);
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;
  UPDATE public.work_orders SET emergency_review_by = pg_temp.sid(8), emergency_review_at = now() WHERE wo_id = v_wo;
  UPDATE public.work_orders SET risk_status = 'Emergency_Approved', emergency_partner_by = pg_temp.sid(9),
                                emergency_partner_at = now(), emergency_deadline_at = now() + interval '7 days'
   WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approved_by = pg_temp.sid(2), approved_at = now() WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 21.3: la emergencia firmada y aprobada no está en la cola del supervisor',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(public.notif_agg_wo_risk_review_pending(pg_temp.sid(8)) -> 'items') i
      WHERE i ->> 'wo_id' = v_wo::text), '0');
  -- El gerente completa los datos de riesgo: risk_status vuelve a Pending con las firmas de emergencia intactas.
  UPDATE public.work_orders SET risk_status = 'Pending' WHERE wo_id = v_wo;
  PERFORM pg_temp.expect('caso 21.3: la regularización pendiente cuenta para el supervisor',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(public.notif_agg_wo_risk_review_pending(pg_temp.sid(8)) -> 'items') i
      WHERE i ->> 'wo_id' = v_wo::text), '1');
  PERFORM pg_temp.expect('caso 21.3: ... y no para el Socio de Riesgos (paso 2 ya firmado)',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(public.notif_agg_wo_risk_review_pending(pg_temp.sid(9)) -> 'items') i
      WHERE i ->> 'wo_id' = v_wo::text), '0');
  PERFORM pg_temp.impersonate(11);
  UPDATE public.work_orders SET risk_status = 'Approved' WHERE wo_id = v_wo;
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 21.3: aprobada la regularización, sale de la cola',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(public.notif_agg_wo_risk_review_pending(pg_temp.sid(8)) -> 'items') i
      WHERE i ->> 'wo_id' = v_wo::text), '0');
  RAISE NOTICE 'PASS 21.3 — la regularización de una emergencia cuenta en la cola de Riesgos hasta su veredicto';

  -- 21.4 S5: las OT aprobadas llegan como bloque del resumen del martes (D-57) al gerente general.
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload, created_at)
  VALUES (pg_temp.sid(1), 'wo.approved_partner', v_wo::text, '{"engagement_code":"NR30"}'::jsonb,
          ((date '2027-01-05' - 1)::timestamp + time '12:00') AT TIME ZONE 'America/La_Paz');
  v_b := pg_temp.blocks(1, date '2027-01-05') -> 'approved_wo' -> 'items';
  PERFORM pg_temp.expect('caso 21.4: el bloque OT aprobadas lista la OT del gerente',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i WHERE i ->> 'engagement_code' = 'NR30'), '1');
  DELETE FROM public.notifications WHERE type_key = 'wo.approved_partner' AND entity_id = v_wo::text;
  RAISE NOTICE 'PASS 21.4 — OT aprobadas en el resumen';

  -- 21.5 S5/A5: los tres veredictos de horas llegan a todos los roles que reciben timesheet.pending_approval.
  PERFORM pg_temp.expect('caso 21.5: los 3 veredictos de horas están concedidos a todos los roles de timesheet.pending_approval',
    (SELECT COUNT(*)::text FROM (
       SELECT t.type_key, r.role_key
         FROM (VALUES ('approval.line_approved'), ('approval.line_rejected'), ('approval.revision_requested')) t(type_key),
              (SELECT DISTINCT role_key FROM public.notification_role_types WHERE type_key = 'timesheet.pending_approval') r
       EXCEPT
       SELECT type_key, role_key FROM public.notification_role_types) d), '0');
  RAISE NOTICE 'PASS 21.5 — veredictos de horas concedidos a los roles que cargan horas';

  -- 21.6 M7b: el aviso de cuota próxima sale también si ya estaba confirmada, con su texto propio, y una sola vez.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng2, v_cli, 'NR Encargo Treinta y uno', 'NR31', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(1), '2099-12-31', v_soc);
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng2, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo2;
  PERFORM pg_temp.impersonate(1);
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate) VALUES (v_wo2, 30, 6.96) RETURNING plan_id INTO v_plan;
  PERFORM pg_temp.nosession();
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage, amount, status,
                                              agreed_invoice_date, agreed_payment_date,
                                              invoice_exchange_rate, payment_exchange_rate)
  VALUES (v_plan, v_wo2, 1, 50, 500, 'Pending', v_hoy + 3, v_hoy + 33, 6.96, 6.96) RETURNING installment_id INTO v_i1;
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage, amount, status,
                                              agreed_invoice_date, agreed_payment_date,
                                              invoice_exchange_rate, payment_exchange_rate)
  VALUES (v_plan, v_wo2, 2, 50, 500, 'Pending', v_hoy + 4, v_hoy + 34, 6.96, 6.96) RETURNING installment_id INTO v_i2;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo2;
  UPDATE public.wo_payment_installments SET confirmation_status = 'confirmada', confirmed_for_date = v_hoy + 3
   WHERE installment_id = v_i1;
  DELETE FROM public.notifications WHERE type_key = 'wo.installment.confirmation_pending';
  PERFORM public.notif_wo_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.installment.confirmation_pending' AND payload ->> 'installment_id' = v_i1::text;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'NOTIF REESTRUCTURACION FAIL — caso 21.6: la cuota próxima ya confirmada no generó aviso';
  END IF;
  PERFORM pg_temp.expect('caso 21.6: el aviso de la confirmada lleva context = confirmed',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'wo.installment.confirmation_pending' AND payload ->> 'installment_id' = v_i1::text
        AND payload ->> 'context' = 'confirmed'), v_n::text);
  PERFORM pg_temp.expect('caso 21.6: el de la sin gestionar no lleva context',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'wo.installment.confirmation_pending' AND payload ->> 'installment_id' = v_i2::text
        AND payload ? 'context'), '0');
  PERFORM public.notif_wo_daily_scheduled();
  PERFORM pg_temp.expect('caso 21.6: correr el cron otra vez el mismo día no repite el aviso',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'wo.installment.confirmation_pending' AND payload ->> 'installment_id' = v_i1::text), v_n::text);
  RAISE NOTICE 'PASS 21.6 — la cuota próxima avisa también si está confirmada, una sola vez';

  -- 21.7 R7: los días de atraso de una cuota Pending se miden desde su fecha de FACTURACIÓN, no desde la de pago.
  --      La cuota 2 de NR31 (Pending) pasa a facturarse hace 3 días y a pagarse en 27: está en mora de FACTURACIÓN.
  SET LOCAL session_replication_role = replica;
  UPDATE public.wo_payment_installments SET agreed_invoice_date = v_hoy - 3, agreed_payment_date = v_hoy + 27
   WHERE installment_id = v_i2;
  SET LOCAL session_replication_role = origin;
  v_b := pg_temp.blocks(4, v_hoy) -> 'installments' -> 'items';
  PERFORM pg_temp.expect('caso 21.7: atraso de una cuota Pending vencida = hoy - su fecha de facturación',
    (SELECT i ->> 'days_late' FROM jsonb_array_elements(v_b) i
      WHERE (i ->> 'installment_number')::int = 2 AND i ->> 'engagement_code' = 'NR31'), '3');
  RAISE NOTICE 'PASS 21.7 — el atraso se cuenta desde la facturación para una cuota por facturar';

  -- 21.8 M13: plazos de fondos en fin de semana. Periodo diciembre/2026: plazo = dom 03/01/2027 (revisión: mar 05/01);
  --      7 días antes = dom 27/12. El resumen solo corre de lunes a viernes: se avisa el viernes anterior.
  SELECT wo_id INTO v_wofr FROM public.work_orders WHERE engagement_id = 'e0ad0000-0000-4000-8000-000000000001';
  SET LOCAL session_replication_role = replica;
  UPDATE public.fund_requests SET expense_period_month = date '2026-12-01', status = 'fondos_entregados'
   WHERE fund_request_id = v_fr;
  SET LOCAL session_replication_role = origin;
  -- Sin ningún gasto (2026-12-29): el resumen también avisa. Se compara antes de cargar los del caso.
  CREATE TEMP TABLE tmp_gastos_218 AS SELECT * FROM public.fund_request_expenses WHERE fund_request_id = v_fr;
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.fund_request_expenses WHERE fund_request_id = v_fr;
  v_b := pg_temp.blocks(12, date '2026-12-25') -> 'fund_deadlines' -> 'items';
  PERFORM pg_temp.expect('caso 21.8: solicitud sin ningún gasto entra al resumen del solicitante',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i
      WHERE i ->> 'kind' = 'requester' AND i ->> 'no_expenses' = 'true' AND i ->> 'expense_count' = '0'), '1');
  INSERT INTO public.fund_request_expenses SELECT * FROM tmp_gastos_218;
  SET LOCAL session_replication_role = origin;
  DROP TABLE tmp_gastos_218;

  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status)
  VALUES (v_fr, v_wofr, CURRENT_DATE, 10, 'BOB', 'borrador'),
         (v_fr, v_wofr, CURRENT_DATE, 10, 'BOB', 'pendiente_aprobacion'),
         (v_fr, v_wofr, CURRENT_DATE, 10, 'BOB', 'aprobado_gerente');

  -- Viernes 25/12/2026: 7 días antes del domingo 03/01 cae en domingo 27/12 -> se avisa hoy; no es el último día.
  v_b := pg_temp.blocks(12, date '2026-12-25') -> 'fund_deadlines' -> 'items';
  PERFORM pg_temp.expect('caso 21.8: el viernes 25/12 avisa el hito de 7 días que cae en domingo (solicitante)',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i
      WHERE i ->> 'kind' = 'requester' AND i ->> 'deadline' = '2027-01-03' AND i ->> 'last_day' = 'false'), '1');
  -- Viernes 01/01/2027: el plazo (domingo 03/01) se avisa hoy y es el último día hábil.
  v_b := pg_temp.blocks(12, date '2027-01-01') -> 'fund_deadlines' -> 'items';
  PERFORM pg_temp.expect('caso 21.8: el viernes 01/01 avisa el plazo que cae en domingo como último día (solicitante)',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i
      WHERE i ->> 'kind' = 'requester' AND i ->> 'deadline' = '2027-01-03' AND i ->> 'last_day' = 'true'), '1');
  v_b := pg_temp.blocks(1, date '2027-01-01') -> 'fund_deadlines' -> 'items';
  PERFORM pg_temp.expect('caso 21.8: ... y al gerente por sus gastos por aprobar',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i
      WHERE i ->> 'kind' = 'manager' AND i ->> 'last_day' = 'true'), '1');
  -- El lunes 04/01 ya no se avisa (el hito se trasladó al viernes).
  PERFORM pg_temp.expect('caso 21.8: el lunes 04/01 el plazo del domingo no se repite',
    COALESCE((pg_temp.blocks(12, date '2027-01-04') -> 'fund_deadlines')::text, 'sin bloque'), 'sin bloque');
  -- Contabilidad: la revisión vence el martes 05/01 (día laborable, sin traslado) y se avisa ese día como último.
  v_b := pg_temp.blocks(6, date '2027-01-05') -> 'fund_deadlines' -> 'items';
  PERFORM pg_temp.expect('caso 21.8: el martes 05/01 Contabilidad ve la revisión como último día',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i
      WHERE i ->> 'kind' = 'review' AND i ->> 'deadline' = '2027-01-05' AND i ->> 'last_day' = 'true'), '1');
  RAISE NOTICE 'PASS 21.8 — los hitos de fondos en fin de semana se avisan el viernes con su fecha real';

  -- 21.9 M13/CA-34: los bloques de gastos abiertos traen la fecha de cierre (lunes 04/01/2027).
  v_b := pg_temp.blocks(1, date '2027-01-04') -> 'expenses_to_approve' -> 'items';
  PERFORM pg_temp.expect('caso 21.9: gastos por aprobar con su fecha límite (día 3 del mes siguiente)',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i WHERE i ->> 'deadline' = '2027-01-03'), '1');
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload, created_at)
  VALUES (pg_temp.sid(6), 'fund.expense.batch_sent_to_review', v_fr::text,
          jsonb_build_object('fund_request_id', v_fr, 'request_number', 'SF-21', 'engagement_code', 'NR01', 'n', 2),
          ((date '2027-01-04' - 1)::timestamp + time '12:00') AT TIME ZONE 'America/La_Paz');
  v_b := pg_temp.blocks(6, date '2027-01-04') -> 'expenses_approved_by_manager' -> 'items';
  PERFORM pg_temp.expect('caso 21.9: gastos aprobados por el gerente con la fecha de la revisión (día 5)',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b, '[]'::jsonb)) i WHERE i ->> 'deadline' = '2027-01-05'), '1');
  DELETE FROM public.notifications WHERE type_key = 'fund.expense.batch_sent_to_review' AND entity_id = v_fr::text;
  RAISE NOTICE 'PASS 21.9 — los bloques de gastos abiertos dicen cuándo vencen';

  -- 21.10 R6/M6: el enlace se decide por bloque con el permiso de SU pantalla. Se quita work_order.read al gerente y a
  --       Cobranzas (dentro de esta transacción): el gerente pierde SOLO ese enlace; Cobranzas no, porque va a su pantalla.
  DELETE FROM public.authorization_role_permissions
   WHERE role_key IN ('manager', 'collections_analyst') AND permission_key = 'work_order.read';
  PERFORM pg_temp.expect('caso 21.10: el gerente sin work_order.read recibe el bloque de cuotas marcado sin_ruta',
    COALESCE(pg_temp.blocks(1, pg_temp.fri() + 3) -> 'installments' ->> 'sin_ruta', 'no'), 'true');
  PERFORM pg_temp.expect('caso 21.10: Cobranzas sin work_order.read conserva el enlace (pantalla de Cobranzas)',
    COALESCE(pg_temp.blocks(4, pg_temp.fri() + 3) -> 'installments' ->> 'sin_ruta', 'no'), 'no');
  PERFORM pg_temp.expect('caso 21.10: el gerente de Contabilidad, que sí puede abrir la pantalla, no lleva la marca',
    COALESCE(pg_temp.blocks(6, pg_temp.fri() + 3) -> 'installments' ->> 'sin_ruta', 'no'), 'no');
  PERFORM pg_temp.expect('caso 21.10: la felicitación nunca lleva sin_ruta (no tiene pantalla)',
    COALESCE(pg_temp.blocks(13, pg_temp.fri() + 3) -> 'congrats' ->> 'sin_ruta', 'no'), 'no');
  RAISE NOTICE 'PASS 21.10 — los enlaces del resumen se deciden por bloque y por rol';

  -- 21.11 R10: «Encargos por finalizar» calcula los días contra HOY y con la fecha vigente del encargo, no con el
  --       payload del aviso. Lunes = fri()+3; el aviso de 7 días del martes anterior (fri()-3) vence el martes (fri()+4).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET end_date = pg_temp.fri() + 4 WHERE engagement_id = 'e0ad0000-0000-4000-8000-000000000001';
  PERFORM set_config('session_replication_role', 'origin', true);
  DELETE FROM public.notifications WHERE type_key = 'engagement.ending_soon';
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload, created_at)
  VALUES (pg_temp.sid(1), 'engagement.ending_soon', 'e0ad0000-0000-4000-8000-000000000001',
          jsonb_build_object('engagement_id', 'e0ad0000-0000-4000-8000-000000000001', 'engagement_code', 'NR01',
                             'engagement_name', 'NR Encargo Uno', 'end_date', pg_temp.fri() + 4, 'days_left', 7),
          ((pg_temp.fri() - 3)::timestamp + time '08:00') AT TIME ZONE 'America/La_Paz');
  v_b := pg_temp.blocks(1, pg_temp.fri() + 3) -> 'ending_soon';
  PERFORM pg_temp.expect('caso 21.11: el aviso de 7 días del martes sale el lunes con 1 día (no con 7)',
    COALESCE(v_b -> 'items' -> 0 ->> 'days_left', 'sin bloque'), '1');
  PERFORM pg_temp.expect('caso 21.11: queda a 1 día, así que el bloque es urgente',
    COALESCE(v_b ->> 'urgent', 'no'), 'true');
  PERFORM pg_temp.expect('caso 21.11: la fecha de fin es la del encargo vivo',
    COALESCE(v_b -> 'items' -> 0 ->> 'end_date', 'sin bloque'), (pg_temp.fri() + 4)::text);
  -- Más el aviso de 1 día del lunes para el mismo encargo: sale una sola vez.
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload, created_at)
  VALUES (pg_temp.sid(1), 'engagement.ending_soon', 'e0ad0000-0000-4000-8000-000000000001',
          jsonb_build_object('engagement_id', 'e0ad0000-0000-4000-8000-000000000001', 'engagement_code', 'NR01',
                             'engagement_name', 'NR Encargo Uno', 'end_date', pg_temp.fri() + 4, 'days_left', 1),
          ((pg_temp.fri() + 3)::timestamp + time '08:00') AT TIME ZONE 'America/La_Paz');
  v_b := pg_temp.blocks(1, pg_temp.fri() + 3) -> 'ending_soon';
  PERFORM pg_temp.expect('caso 21.11: dos avisos del mismo encargo (7 d y 1 d) salen una sola vez',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b -> 'items', '[]'::jsonb)) i WHERE i ->> 'engagement_code' = 'NR01'), '1');
  -- Un aviso de 1 día emitido el domingo para un encargo que termina HOY (lunes): días = 0, urgente.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET end_date = pg_temp.fri() + 3 WHERE engagement_id = 'e0ad0000-0000-4000-8000-000000000002';
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload, created_at)
  VALUES (pg_temp.sid(1), 'engagement.ending_soon', 'e0ad0000-0000-4000-8000-000000000002',
          jsonb_build_object('engagement_id', 'e0ad0000-0000-4000-8000-000000000002', 'engagement_code', 'NR02',
                             'engagement_name', 'NR Encargo Dos', 'end_date', pg_temp.fri() + 3, 'days_left', 1),
          ((pg_temp.fri() + 2)::timestamp + time '08:00') AT TIME ZONE 'America/La_Paz');
  v_b := pg_temp.blocks(1, pg_temp.fri() + 3) -> 'ending_soon';
  PERFORM pg_temp.expect('caso 21.11: el aviso del domingo para un encargo que termina hoy sale con 0 días',
    (SELECT i ->> 'days_left' FROM jsonb_array_elements(COALESCE(v_b -> 'items', '[]'::jsonb)) i WHERE i ->> 'engagement_code' = 'NR02'), '0');
  -- El mismo aviso, pero el encargo ya terminó (ayer): no sale.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET end_date = pg_temp.fri() + 2 WHERE engagement_id = 'e0ad0000-0000-4000-8000-000000000002';
  PERFORM set_config('session_replication_role', 'origin', true);
  v_b := pg_temp.blocks(1, pg_temp.fri() + 3) -> 'ending_soon';
  PERFORM pg_temp.expect('caso 21.11: un encargo que ya terminó no sale aunque el aviso exista',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b -> 'items', '[]'::jsonb)) i WHERE i ->> 'engagement_code' = 'NR02'), '0');
  -- Finalizado/cancelado (override 6): no sale.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET end_date = pg_temp.fri() + 3, engagement_state_override = 6
   WHERE engagement_id = 'e0ad0000-0000-4000-8000-000000000002';
  PERFORM set_config('session_replication_role', 'origin', true);
  v_b := pg_temp.blocks(1, pg_temp.fri() + 3) -> 'ending_soon';
  PERFORM pg_temp.expect('caso 21.11: un encargo finalizado (override 6) no sale',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b -> 'items', '[]'::jsonb)) i WHERE i ->> 'engagement_code' = 'NR02'), '0');
  -- Prórroga: el aviso de 7 días queda obsoleto (faltan 20 días): no sale.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET end_date = pg_temp.fri() + 23 WHERE engagement_id = 'e0ad0000-0000-4000-8000-000000000001';
  PERFORM set_config('session_replication_role', 'origin', true);
  v_b := pg_temp.blocks(1, pg_temp.fri() + 3) -> 'ending_soon';
  PERFORM pg_temp.expect('caso 21.11: un encargo prorrogado fuera de los 7 días no sale',
    (SELECT COUNT(*)::text FROM jsonb_array_elements(COALESCE(v_b -> 'items', '[]'::jsonb)) i WHERE i ->> 'engagement_code' = 'NR01'), '0');
  RAISE NOTICE 'PASS 21.11 — los días del bloque «por finalizar» se calculan contra hoy con la fecha vigente';
END $$;

-- ── Caso 22: R16 (iteración 7 de reviews) — el aviso de SALIDA llega a los roles senior ─────────────────────
-- senior, semisenior, ita_senior y tax_senior no tenían `engagement.owners.changed`: quien SALÍA de encargado o de SQR no
-- recibía nada. Ahora lo tienen con alcance `own`, que en este tipo significa «solo el aviso de SALIDA»: quien ENTRA sigue
-- con su `*_assigned` (y su línea del resumen). Sale el 12 (senior) y el 14 (semisenior); el 2 es partner (`assigned`).
DO $$
DECLARE
  v_eng uuid := 'e0ad0000-0000-4000-8000-000000000050';
  v_soc uuid := (SELECT society_id FROM public.society ORDER BY name LIMIT 1);
  v_cli uuid := 'c0ad0000-0000-4000-8000-000000000001';
BEGIN
  PERFORM pg_temp.nosession();

  -- 22.1 Las concesiones: solo los cuatro roles senior son nuevos; el resto conserva su alcance.
  PERFORM pg_temp.expect('caso 22.1: los cuatro roles senior reciben owners.changed con alcance own',
    (SELECT string_agg(role_key, ',' ORDER BY role_key) FROM public.notification_role_types
      WHERE type_key = 'engagement.owners.changed' AND scope_key = 'own'), 'ita_senior,semisenior,senior,tax_senior');
  PERFORM pg_temp.expect('caso 22.1: senior_partner, partner y director conservan assigned',
    (SELECT string_agg(role_key || '=' || scope_key, ',' ORDER BY role_key) FROM public.notification_role_types
      WHERE type_key = 'engagement.owners.changed' AND role_key IN ('senior_partner', 'partner', 'director')),
    'director=assigned,partner=assigned,senior_partner=assigned');

  -- Encargo sin OT y de Cliente: nace habilitado. El 12 (senior) es SQR y el 14 (semisenior) es encargado.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, partner_id, manager_id,
                                  sqr_id, encargado_id, created_by_staff_id, fecha_cierre, society_id, work_order_required)
  VALUES (v_eng, v_cli, 'NR Encargo Cincuenta', 'NR50', pg_temp.sid(2), pg_temp.sid(1), pg_temp.sid(12), pg_temp.sid(14),
          pg_temp.sid(1), '2099-12-31', v_soc, false);

  -- 22.2 Salen los dos: cada uno recibe UN aviso de salida (campana y correo) y el admin conserva su auditoría.
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  UPDATE public.engagements SET sqr_id = NULL, encargado_id = NULL WHERE engagement_id = v_eng;
  PERFORM pg_temp.expect('caso 22.2: el senior que sale de SQR recibe 1 aviso de salida',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(12)
        AND payload->'changes' = '[{"role":"sqr","direction":"out"}]'::jsonb AND payload->>'context' = 'out'), '1');
  PERFORM pg_temp.expect('caso 22.2: el semisenior que sale de encargado recibe 1 aviso de salida',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(14)
        AND payload->'changes' = '[{"role":"encargado","direction":"out"}]'::jsonb AND payload->>'context' = 'out'), '1');
  PERFORM pg_temp.expect('caso 22.2: y reciben el correo individual (no el admin)',
    (SELECT string_agg(right(recipient_staff_id::text, 2), ',' ORDER BY recipient_staff_id::text)
       FROM public.notification_emails WHERE type_key = 'engagement.owners.changed'), '0c,0e');
  PERFORM pg_temp.expect('caso 22.2: el admin sigue recibiendo su campana de auditoria',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(11)), '1');

  -- 22.3 Entran otra vez: reciben su designación y NO el aviso de cambio de responsable (la entrada no cambia).
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  UPDATE public.engagements SET sqr_id = pg_temp.sid(12), encargado_id = pg_temp.sid(14) WHERE engagement_id = v_eng;
  PERFORM pg_temp.expect('caso 22.3: el senior que entra como SQR recibe su sqr_assigned',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.sqr_assigned' AND recipient_staff_id = pg_temp.sid(12)), '1');
  PERFORM pg_temp.expect('caso 22.3: el semisenior que entra como encargado recibe su encargado_assigned',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.encargado_assigned' AND recipient_staff_id = pg_temp.sid(14)), '1');
  PERFORM pg_temp.expect('caso 22.3: quien entra con alcance own no recibe owners.changed (ni campana ni correo)',
    (SELECT (SELECT COUNT(*) FROM public.notifications
              WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id IN (pg_temp.sid(12), pg_temp.sid(14)))::text || '/' ||
            (SELECT COUNT(*) FROM public.notification_emails
              WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id IN (pg_temp.sid(12), pg_temp.sid(14)))::text), '0/0');

  -- 22.4 Mixto en un solo guardado: el 12 sale de SQR y entra de encargado; el 14 sale de encargado. El 12 recibe el aviso de
  -- salida de SQR Y conserva su encargado_assigned (la salida no cubre ninguna designación: no se suprime por D-62).
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  UPDATE public.engagements SET sqr_id = NULL, encargado_id = pg_temp.sid(12) WHERE engagement_id = v_eng;
  PERFORM pg_temp.expect('caso 22.4: el 12 recibe solo el aviso de salida de SQR',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = pg_temp.sid(12)
        AND payload->'changes' = '[{"role":"sqr","direction":"out"}]'::jsonb), '1');
  PERFORM pg_temp.expect('caso 22.4: y su designacion de encargado no se suprime',
    (SELECT COUNT(*)::text FROM public.notifications
      WHERE type_key = 'engagement.encargado_assigned' AND recipient_staff_id = pg_temp.sid(12)), '1');
  PERFORM pg_temp.expect('caso 22.4: el 14 recibe su aviso de salida de encargado y ninguna designacion',
    (SELECT COUNT(*) FILTER (WHERE type_key = 'engagement.owners.changed' AND payload->'changes' = '[{"role":"encargado","direction":"out"}]'::jsonb)::text || '/' ||
            COUNT(*) FILTER (WHERE type_key = 'engagement.encargado_assigned')::text
       FROM public.notifications WHERE recipient_staff_id = pg_temp.sid(14)), '1/0');

  -- 22.5 Un rol con alcance assigned no cambia: el partner (2) que entra como SQR recibe solo owners.changed (D-62).
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  UPDATE public.engagements SET sqr_id = pg_temp.sid(2) WHERE engagement_id = v_eng;
  PERFORM pg_temp.expect('caso 22.5: el partner que entra como SQR recibe owners.changed y no sqr_assigned',
    (SELECT COUNT(*) FILTER (WHERE type_key = 'engagement.owners.changed' AND payload->'changes' = '[{"role":"sqr","direction":"in"}]'::jsonb)::text || '/' ||
            COUNT(*) FILTER (WHERE type_key = 'engagement.sqr_assigned')::text
       FROM public.notifications WHERE recipient_staff_id = pg_temp.sid(2)), '1/0');
  RAISE NOTICE 'PASS 22 — el aviso de salida llega a los roles senior, su entrada sigue como designacion y D-62 no cambia para el resto';

  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
END $$;

-- ── Caso 23: R15 (iteración 7 de reviews, D-15) — colas de fondos de Contabilidad en el resumen del lunes ─────────────
-- El semanal `fund.reminder.weekly` mandaba a Contabilidad cuatro contadores y no tenía reemplazo. Ahora el resumen del LUNES trae
-- el bloque `fund_queues` con las colas que tengan algo (revisión, desembolso, liquidación, cierre), y sin nada no sale ni el
-- bloque ni el correo. Lunes 14/12/2026; el 6 es accounting_manager, el 7 accounting_analyst y el 4 collections_analyst.
DO $$
DECLARE
  v_lun date := date '2026-12-14';
  v_mar date := date '2026-12-15';
  v_q   jsonb;
BEGIN
  PERFORM pg_temp.nosession();
  -- Estado limpio de fondos (los casos anteriores dejaron solicitudes); con réplica para no pelear con claves foráneas.
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.fund_request_expenses;
  DELETE FROM public.fund_request_work_orders;
  DELETE FROM public.fund_requests;
  SET LOCAL session_replication_role = origin;
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- 23.1 Sin nada pendiente: ni bloque ni correo para Contabilidad.
  PERFORM pg_temp.expect('caso 23.1: sin colas con algo no hay bloque para el gerente de Contabilidad',
    COALESCE(pg_temp.blocks(6, v_lun) ? 'fund_queues', false)::text, 'false');
  PERFORM pg_temp.expect('caso 23.1: ni para el analista, y el analista no recibe correo alguno (sin otros bloques)',
    COALESCE(pg_temp.blocks(7, v_lun) ? 'fund_queues', false)::text || '/' ||
    (SELECT COUNT(*) FROM public.notif_emit_daily_digest(v_lun, true) WHERE staff_id = pg_temp.sid(7))::text, 'false/0');

  -- 23.2 Cifras distintas por cola para detectar un cruce: revisión 1, desembolso 2, liquidación 1, cierre 3.
  SET LOCAL session_replication_role = replica;
  -- Revisión: fondos entregados con un gasto aprobado por el gerente.
  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id, total_requested_amount, currency, status)
  VALUES ('f0ad0000-0000-4000-8000-000000000001', pg_temp.sid(12), 100, 'BOB', 'fondos_entregados');
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status)
  VALUES ('f0ad0000-0000-4000-8000-000000000001', gen_random_uuid(), v_lun, 10, 'BOB', 'aprobado_gerente');
  -- Desembolso: aprobadas por el gerente y sin desembolsar (2).
  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id, total_requested_amount, currency, status)
  SELECT gen_random_uuid(), pg_temp.sid(12), 100, 'BOB', 'aprobado_gerente' FROM generate_series(1, 2);
  -- Liquidación: fondos entregados, sin gastos en curso y con la fecha fin ya pasada.
  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id, total_requested_amount, currency, status, expense_period_month)
  VALUES ('f0ad0000-0000-4000-8000-000000000003', pg_temp.sid(12), 100, 'BOB', 'fondos_entregados', date '2026-01-01');
  -- Cierre: liquidadas y sin cerrar (3); periodo futuro y sin gastos para no contarlas también como liquidación.
  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id, total_requested_amount, currency, status,
                                    expense_period_month, settled_at)
  SELECT gen_random_uuid(), pg_temp.sid(12), 100, 'BOB', 'fondos_entregados', date '2099-01-01', now() FROM generate_series(1, 3);
  SET LOCAL session_replication_role = origin;

  v_q := pg_temp.blocks(6, v_lun) -> 'fund_queues';
  PERFORM pg_temp.expect('caso 23.2: el lunes, el gerente de Contabilidad recibe las cuatro colas con su cifra y en orden',
    (v_q -> 'items')::text,
    '[{"kind": "review", "count": 1}, {"kind": "disbursement", "count": 2}, {"kind": "settlement", "count": 1}, {"kind": "closure", "count": 3}]');
  PERFORM pg_temp.expect('caso 23.2: no es urgente y lleva enlace (Contabilidad puede abrir la pantalla)',
    ((v_q ->> 'urgent') || '/' || COALESCE(v_q ->> 'sin_ruta', 'con enlace')), 'false/con enlace');
  PERFORM pg_temp.expect('caso 23.2: el analista recibe lo mismo (misma concesión y misma sociedad)',
    (pg_temp.blocks(7, v_lun) -> 'fund_queues' -> 'items')::text, (v_q -> 'items')::text);
  PERFORM pg_temp.expect('caso 23.2: Cobranzas y el gerente de la OT no reciben el bloque',
    COALESCE(pg_temp.blocks(4, v_lun) ? 'fund_queues', false)::text || '/' || COALESCE(pg_temp.blocks(1, v_lun) ? 'fund_queues', false)::text,
    'false/false');

  -- 23.3 Cadencia: martes a viernes no sale (es la del semanal, lunes).
  PERFORM pg_temp.expect('caso 23.3: el martes no sale el bloque',
    COALESCE(pg_temp.blocks(6, v_mar) ? 'fund_queues', false)::text, 'false');

  -- 23.4 Cada cola respeta la concesión del rol, como el semanal: sin la de liquidaciones el analista no la ve; el gerente sí.
  DELETE FROM public.notification_role_types WHERE role_key = 'accounting_analyst' AND type_key = 'fund.settlement.pending';
  PERFORM pg_temp.expect('caso 23.4: el analista sin la concesion de liquidaciones no la recibe; el gerente si',
    (SELECT string_agg(i ->> 'kind', ',') FROM jsonb_array_elements(pg_temp.blocks(7, v_lun) -> 'fund_queues' -> 'items') i) || '|' ||
    (SELECT string_agg(i ->> 'kind', ',') FROM jsonb_array_elements(pg_temp.blocks(6, v_lun) -> 'fund_queues' -> 'items') i),
    'review,disbursement,closure|review,disbursement,settlement,closure');
  INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
  VALUES ('accounting_analyst', 'fund.settlement.pending', 'department');

  -- 23.5 Emisión real: el gerente recibe su digest.daily con el bloque; Cobranzas no recibe ninguno por esto.
  PERFORM 1 FROM public.notif_emit_daily_digest(v_lun, false);
  -- El resumen es solo correo (sin campana): se mira la fila de la cola.
  PERFORM pg_temp.expect('caso 23.5: el correo encolado del gerente de Contabilidad lleva el bloque fund_queues, una sola vez',
    (SELECT COUNT(*)::text || '/' || bool_and(payload -> 'blocks' ? 'fund_queues')::text
       FROM public.notification_emails WHERE type_key = 'digest.daily' AND recipient_staff_id = pg_temp.sid(6)), '1/true');
  PERFORM pg_temp.expect('caso 23.5: el del analista tambien, y el de Cobranzas no lo lleva',
    (SELECT COUNT(*) FILTER (WHERE recipient_staff_id = pg_temp.sid(7) AND payload -> 'blocks' ? 'fund_queues')::text || '/' ||
            COUNT(*) FILTER (WHERE recipient_staff_id = pg_temp.sid(4) AND payload -> 'blocks' ? 'fund_queues')::text
       FROM public.notification_emails WHERE type_key = 'digest.daily'), '1/0');

  -- 23.6 Se atiende todo: sin colas con algo, desaparece el bloque y el analista deja de recibir correo.
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.fund_request_expenses;
  DELETE FROM public.fund_requests;
  SET LOCAL session_replication_role = origin;
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
  PERFORM pg_temp.expect('caso 23.6: sin pendientes no hay bloque ni correo para el analista',
    COALESCE(pg_temp.blocks(6, v_lun) ? 'fund_queues', false)::text || '/' ||
    (SELECT COUNT(*) FROM public.notif_emit_daily_digest(v_lun, true) WHERE staff_id = pg_temp.sid(7))::text, 'false/0');
  RAISE NOTICE 'PASS 23 — el resumen del lunes lleva las colas de fondos de Contabilidad solo si tienen algo, por rol y sin correo si no hay nada';

  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;
END $$;

DO $$ BEGIN RAISE NOTICE 'NOTIF REESTRUCTURACION: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
