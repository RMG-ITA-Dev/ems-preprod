-- Solicitud de Facturacion — docs/plan-solicitud-facturacion.md.
-- Se corre con supabase/tests/local/run-rls-tests.sh contra la base scratch desechable.
-- Una sola transaccion, SIEMPRE hace ROLLBACK. SIN el atajo de exencion que usan las suites de
-- cobranza: aca se prueba justamente el candado.
--
-- Bajo prueba:
--   * submit_billing_request / withdraw_billing_request / return_billing_request: quien puede (D13),
--     validaciones, la foto armada en el servidor (importes, TC, contactos) y la bitacora.
--   * wo_payment_installments_guard_exchange_rate: sin solicitud enviada no se factura (D17, V1),
--     ni por la RPC ni por UPDATE directo; con solicitud enviada la cuota queda congelada (D12, V2);
--     la exencion (P9) solo la pone un proceso sin sesion.
--   * wo_payment_installments_guard_delete: no se borra una cuota con solicitud enviada (V3).
--   * wo_installment_close_billing_request: facturar cierra la solicitud.
--   * Avisos: enviada (Cobranzas + Gerente de Contabilidad, copia gerente + socio), devuelta (gerente),
--     retirada (campana a Cobranzas).
--   * Privilegios: anon nada; authenticated solo lee la tabla.
--
-- Salida de exito: "SOLICITUD FACTURACION: ALL CHECKS PASSED".

BEGIN;

INSERT INTO public.practicas (practica_id, name, code, abbreviation)
VALUES ('5e000000-0000-4000-8000-0000000000f1', 'CF1 Practice', 1, 'AUD')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.society (society_id, name)
VALUES ('50c00000-0000-4000-8000-0000000005f1', 'SF Society');

INSERT INTO public.clients (client_id, client_legal_name, tax_id)
VALUES ('c1000000-0000-4000-8000-0000000005f1', 'SF Cliente S.A.', '480265027');

INSERT INTO public.client_contacts (client_id, contact_type, full_name, email, created_at) VALUES
  ('c1000000-0000-4000-8000-0000000005f1', 'cobranza', 'Romy Cordero',  'romy@cliente.test',  now() - interval '2 days'),
  ('c1000000-0000-4000-8000-0000000005f1', 'general',  'Ariel Miranda', 'ariel@cliente.test', now() - interval '1 day'),
  ('c1000000-0000-4000-8000-0000000005f1', 'general',  'Inactivo',      'x@cliente.test',     now());
UPDATE public.client_contacts SET is_active = false WHERE full_name = 'Inactivo';

INSERT INTO public.servicios (taxonomy_id, code, name)
VALUES ('7a000000-0000-4000-8000-0000000005f1', 'SFAUD', 'Auditoria Externa');

CREATE FUNCTION pg_temp.impersonate(p_sub uuid) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true)
$$;

-- Corre p_sql y exige que falle con un mensaje que empiece por p_code.
CREATE FUNCTION pg_temp.expect_err(p_label text, p_sql text, p_code text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE p_code || '%' THEN
      RAISE NOTICE 'PASS - %', p_label;
      RETURN;
    END IF;
    RAISE EXCEPTION 'TEST FAIL - % : esperaba %, dio %', p_label, p_code, SQLERRM;
  END;
  RAISE EXCEPTION 'TEST FAIL - % : debia fallar con %', p_label, p_code;
END $$;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a1c00000-0000-4000-8000-0000000005f1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sf-admin@test.local',   '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000005f2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sf-manager@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000005f3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sf-coll@test.local',    '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000005f4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sf-acctmgr@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000005f5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sf-partner@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000005f6', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sf-other@test.local',   '', now(), now(), now(), '{}', '{}');

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active, practica_id, society_id) VALUES
  ('51c00000-0000-4000-8000-0000000005f1', 'a1c00000-0000-4000-8000-0000000005f1', 'SF', 'Admin',   'sf-admin@ruizmier.com',   true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000005f1'),
  ('51c00000-0000-4000-8000-0000000005f2', 'a1c00000-0000-4000-8000-0000000005f2', 'SF', 'Gerente', 'sf-manager@ruizmier.com', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000005f1'),
  ('51c00000-0000-4000-8000-0000000005f3', 'a1c00000-0000-4000-8000-0000000005f3', 'SF', 'Cobranza','sf-coll@ruizmier.com',    true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000005f1'),
  ('51c00000-0000-4000-8000-0000000005f4', 'a1c00000-0000-4000-8000-0000000005f4', 'SF', 'GerCont', 'sf-acctmgr@ruizmier.com', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000005f1'),
  ('51c00000-0000-4000-8000-0000000005f5', 'a1c00000-0000-4000-8000-0000000005f5', 'SF', 'Socio',   'sf-partner@ruizmier.com', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000005f1'),
  ('51c00000-0000-4000-8000-0000000005f6', 'a1c00000-0000-4000-8000-0000000005f6', 'SF', 'Otro',    'sf-other@ruizmier.com',   true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000005f1');

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a1c00000-0000-4000-8000-0000000005f1', 'admin', 'admin'),
  ('a1c00000-0000-4000-8000-0000000005f2', 'staff', 'manager'),
  ('a1c00000-0000-4000-8000-0000000005f3', 'staff', 'collections_analyst'),
  ('a1c00000-0000-4000-8000-0000000005f4', 'staff', 'accounting_manager'),
  ('a1c00000-0000-4000-8000-0000000005f5', 'staff', 'partner'),
  ('a1c00000-0000-4000-8000-0000000005f6', 'staff', 'manager');

-- E1: OT en USD con 3 cuotas de honorarios (para la foto, el TC y el ciclo completo).
-- E2: OT en BOB que queda en Draft (no se puede solicitar).
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, practica, fecha_cierre, society_id, manager_id, partner_id, taxonomy_id) VALUES
  ('e0000000-0000-4000-8000-0000000005f1', 'c1000000-0000-4000-8000-0000000005f1', 'SF E1', '2026.211.045', 1, '2026-12-31', '50c00000-0000-4000-8000-0000000005f1', '51c00000-0000-4000-8000-0000000005f2', '51c00000-0000-4000-8000-0000000005f5', '7a000000-0000-4000-8000-0000000005f1'),
  ('e0000000-0000-4000-8000-0000000005f2', 'c1000000-0000-4000-8000-0000000005f1', 'SF E2', '2026.211.046', 1, '2026-12-31', '50c00000-0000-4000-8000-0000000005f1', '51c00000-0000-4000-8000-0000000005f2', '51c00000-0000-4000-8000-0000000005f5', NULL);

INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status) VALUES
  ('40000000-0000-4000-8000-0000000005f1', 'e0000000-0000-4000-8000-0000000005f1', 'USD', 'High', 'Draft'),
  ('40000000-0000-4000-8000-0000000005f2', 'e0000000-0000-4000-8000-0000000005f2', 'BOB', 'High', 'Draft');

-- TC del BCB: el de ayer (la RPC toma la ultima cotizacion <= la fecha pedida).
INSERT INTO public.exchange_rate_history (fecha_vigencia, compra, venta, fuente, canal, actualizado_en, estado)
VALUES (public.fund_today() - 1, 6.97, 6.99, 'test', 'bcb-web', now(), 'vigente')
ON CONFLICT (fecha_vigencia) DO UPDATE SET compra = 6.97;

DO $$
DECLARE
  c_admin   uuid := 'a1c00000-0000-4000-8000-0000000005f1';
  c_manager uuid := 'a1c00000-0000-4000-8000-0000000005f2';
  c_coll    uuid := 'a1c00000-0000-4000-8000-0000000005f3';
  c_acctmgr uuid := 'a1c00000-0000-4000-8000-0000000005f4';
  c_partner uuid := 'a1c00000-0000-4000-8000-0000000005f5';
  c_other   uuid := 'a1c00000-0000-4000-8000-0000000005f6';
  s_admin   uuid := '51c00000-0000-4000-8000-0000000005f1';
  s_manager uuid := '51c00000-0000-4000-8000-0000000005f2';
  s_coll    uuid := '51c00000-0000-4000-8000-0000000005f3';
  s_acctmgr uuid := '51c00000-0000-4000-8000-0000000005f4';
  s_partner uuid := '51c00000-0000-4000-8000-0000000005f5';
  c_wo1     uuid := '40000000-0000-4000-8000-0000000005f1';
  c_wo2     uuid := '40000000-0000-4000-8000-0000000005f2';
  v_today   date := public.fund_today();
  v_plan1   uuid;
  v_plan2   uuid;
  v_i1      uuid;
  v_i2      uuid;
  v_i3      uuid;
  v_draft   uuid;
  v_exp     uuid;
  v_req     public.wo_installment_billing_requests;
  v_req2    public.wo_installment_billing_requests;
  v_prev    jsonb;
  v_n       integer;
  v_txt     text;
BEGIN
  -- ── Fixtures de plan (gerente) y aprobacion de la OT (admin) ─────────────────────
  PERFORM pg_temp.impersonate(c_manager);
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate, exchange_rate_mode)
  VALUES (c_wo1, 60, 6.96, 'variable') RETURNING plan_id INTO v_plan1;
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate, exchange_rate_mode)
  VALUES (c_wo2, 30, 6.96, 'variable') RETURNING plan_id INTO v_plan2;

  -- 333.33 x 6.97 = 2323.3101 -> 2323.31 (centavos exactos en la foto).
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan1, c_wo1, 1, 33.333333, 333.33, 'Pending', v_today, v_today + 60)
  RETURNING installment_id INTO v_i1;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan1, c_wo1, 2, 33.333333, 333.33, 'Pending', v_today + 30, v_today + 90)
  RETURNING installment_id INTO v_i2;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan1, c_wo1, 3, 33.333334, 333.34, 'Pending', v_today + 60, v_today + 120)
  RETURNING installment_id INTO v_i3;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan2, c_wo2, 1, 100, 900, 'Pending', v_today, v_today + 30)
  RETURNING installment_id INTO v_draft;

  -- P9: una cuota con sesion no puede nacer exenta.
  PERFORM pg_temp.expect_err('P9 nadie con sesion crea una cuota exenta',
    format($q$INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, billing_request_exempt)
              VALUES (%L, %L, 9, 0, 0, 'Pending', %L, true)$q$, v_plan1, c_wo1, v_today),
    'BILLING_REQUEST_EXEMPT_FORBIDDEN');

  PERFORM pg_temp.impersonate(c_admin);
  -- Fila de gastos ejecutados (D18): no pasa por la solicitud.
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, installment_type, agreed_invoice_date, agreed_payment_date, currency)
  VALUES (v_plan1, c_wo1, 4, 0, 120, 'Pending', 'expense_reimbursement', v_today, v_today + 60, 'BOB')
  RETURNING installment_id INTO v_exp;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = c_wo1;

  -- ══ 1. Quien envia (D13) ══════════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_partner);
  PERFORM pg_temp.expect_err('D13 el socio no envia la solicitud',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa')$q$, v_i1, v_today), 'BILLING_REQUEST_FORBIDDEN');
  PERFORM pg_temp.impersonate(c_coll);
  PERFORM pg_temp.expect_err('D13 Cobranzas no envia la solicitud',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa')$q$, v_i1, v_today), 'BILLING_REQUEST_FORBIDDEN');
  PERFORM pg_temp.impersonate(c_other);
  PERFORM pg_temp.expect_err('D13 un gerente de otro encargo no envia',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa')$q$, v_i1, v_today), 'BILLING_REQUEST_FORBIDDEN');

  -- ══ 2. Validaciones ═══════════════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_manager);
  PERFORM pg_temp.expect_err('glosa obligatoria',
    format($q$SELECT public.submit_billing_request(%L, %L, '   ')$q$, v_i1, v_today), 'BILLING_REQUEST_GLOSA_REQUIRED');
  PERFORM pg_temp.expect_err('glosa de mas de 4000 caracteres',
    format($q$SELECT public.submit_billing_request(%L, %L, %L)$q$, v_i1, v_today, repeat('x', 4001)), 'BILLING_REQUEST_GLOSA_TOO_LONG');
  PERFORM pg_temp.expect_err('fecha vigente distinta de la que vio el gerente',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa')$q$, v_i1, v_today + 1), 'INSTALLMENT_STALE');
  PERFORM pg_temp.expect_err('OT no aprobada',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa')$q$, v_draft, v_today), 'INSTALLMENT_LOCKED');
  PERFORM pg_temp.expect_err('D18 la fila de gastos no pasa por la solicitud',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa')$q$, v_exp, v_today), 'BILLING_REQUEST_NOT_APPLICABLE');
  PERFORM pg_temp.expect_err('sin TC registrado para la fecha',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa', %L)$q$, v_i1, v_today, DATE '1990-01-01'), 'EXCHANGE_RATE_REQUIRED');

  -- ══ 2b. Vista previa del modal (Fase 2): la misma foto, sin escribir ═══════════════
  PERFORM pg_temp.impersonate(c_partner);
  PERFORM pg_temp.expect_err('vista previa: el socio no la abre',
    format($q$SELECT public.preview_billing_request(%L, %L)$q$, v_i1, v_today), 'BILLING_REQUEST_FORBIDDEN');
  PERFORM pg_temp.impersonate(c_manager);
  PERFORM pg_temp.expect_err('vista previa: la fila de gastos no pasa por la solicitud',
    format($q$SELECT public.preview_billing_request(%L)$q$, v_exp), 'BILLING_REQUEST_NOT_APPLICABLE');
  PERFORM pg_temp.expect_err('vista previa: OT no aprobada',
    format($q$SELECT public.preview_billing_request(%L)$q$, v_draft), 'INSTALLMENT_LOCKED');
  PERFORM pg_temp.expect_err('vista previa: sin TC para la fecha',
    format($q$SELECT public.preview_billing_request(%L, %L)$q$, v_i1, DATE '1990-01-01'), 'EXCHANGE_RATE_REQUIRED');
  v_prev := public.preview_billing_request(v_i1, v_today);
  IF (v_prev->>'amount')::numeric <> 333.33 OR (v_prev->>'amount_bob')::numeric <> 2323.31
     OR (v_prev->>'exchange_rate')::numeric <> 6.97 OR (v_prev->>'version')::int <> 1
     OR v_prev->>'business_name' <> 'SF Cliente S.A.' OR v_prev->>'service_name' <> 'Auditoria Externa'
     OR v_prev->'last_glosa' <> 'null'::jsonb OR v_prev ? 'request_id' OR v_prev ? 'glosa' THEN
    RAISE EXCEPTION 'TEST FAIL - vista previa de la primera solicitud: %', v_prev;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.wo_installment_billing_requests WHERE installment_id = v_i1;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la vista previa no escribe (hay % solicitudes)', v_n;
  END IF;
  SELECT confirmation_status INTO v_txt FROM public.wo_payment_installments WHERE installment_id = v_i1;
  IF v_txt IS NOT DISTINCT FROM 'confirmada' THEN
    RAISE EXCEPTION 'TEST FAIL - la vista previa no confirma la cuota';
  END IF;
  RAISE NOTICE 'PASS - vista previa: misma foto que el envio, sin escribir, mismos permisos';

  -- Numero de cuota = posicion entre las de honorarios, como la columna N.o del plan (review de Codex).
  -- installment_number queda con huecos si se borra una cuota antes de aprobar: con 1, 3 y 5 guardados,
  -- la de numero 3 es la segunda. Se arma el hueco sin triggers y se deshace enseguida.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.wo_payment_installments SET installment_number = 5 WHERE installment_id = v_i2;
  PERFORM set_config('session_replication_role', 'origin', true);
  v_prev := public.preview_billing_request(v_i3, v_today);
  IF (v_prev->>'installment_number')::int <> 2 OR (v_prev->>'installment_count')::int <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - el numero de cuota debe ser su posicion (2 de 3), no el installment_number guardado: % de %',
      v_prev->>'installment_number', v_prev->>'installment_count';
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.wo_payment_installments SET installment_number = 2 WHERE installment_id = v_i2;
  PERFORM set_config('session_replication_role', 'origin', true);
  RAISE NOTICE 'PASS - el numero de cuota de la solicitud es su posicion en el plan, aunque haya huecos';

  -- ══ 3. Envio y foto ═══════════════════════════════════════════════════════════════
  DELETE FROM public.notifications; DELETE FROM public.notification_emails;
  v_req := public.submit_billing_request(v_i1, v_today, E'Honorarios profesionales.\nCorresponde a: primera cuota.', v_today);

  IF v_req.status <> 'enviada' OR v_req.version <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la solicitud deberia nacer enviada, version 1 (es %, %)', v_req.status, v_req.version;
  END IF;
  IF v_req.business_name <> 'SF Cliente S.A.' OR v_req.nit <> '480265027' THEN
    RAISE EXCEPTION 'TEST FAIL - razon social / NIT de la foto: %, %', v_req.business_name, v_req.nit;
  END IF;
  IF jsonb_array_length(v_req.contacts) <> 1 OR v_req.contacts->0->>'email' <> 'romy@cliente.test' THEN
    RAISE EXCEPTION 'TEST FAIL - contacto principal = contactos de cobranza activos (es %)', v_req.contacts;
  END IF;
  IF jsonb_array_length(v_req.cc_contacts) <> 1 OR v_req.cc_contacts->0->>'email' <> 'ariel@cliente.test' THEN
    RAISE EXCEPTION 'TEST FAIL - con copia a = contactos generales activos (es %)', v_req.cc_contacts;
  END IF;
  IF v_req.engagement_code <> '2026.211.045' OR v_req.service_name <> 'Auditoria Externa'
     OR v_req.manager_name <> 'SF Gerente' OR v_req.fiscal_close_date <> DATE '2026-12-31' THEN
    RAISE EXCEPTION 'TEST FAIL - datos informativos: %, %, %, %', v_req.engagement_code, v_req.service_name, v_req.manager_name, v_req.fiscal_close_date;
  END IF;
  IF v_req.installment_number <> 1 OR v_req.installment_count <> 3 OR v_req.payment_days <> 60 THEN
    RAISE EXCEPTION 'TEST FAIL - cuota n de m / dias de pago: %, %, %', v_req.installment_number, v_req.installment_count, v_req.payment_days;
  END IF;
  IF v_req.currency <> 'USD' OR v_req.amount <> 333.33 OR v_req.wo_total <> 1000.00 THEN
    RAISE EXCEPTION 'TEST FAIL - importe / total OT: % % / %', v_req.currency, v_req.amount, v_req.wo_total;
  END IF;
  IF v_req.exchange_rate <> 6.97 OR v_req.rate_date <> v_today - 1 OR v_req.amount_bob <> 2323.31 THEN
    RAISE EXCEPTION 'TEST FAIL - TC de la cotizacion y BOB al centavo: %, %, %', v_req.exchange_rate, v_req.rate_date, v_req.amount_bob;
  END IF;
  RAISE NOTICE 'PASS - la foto sale del servidor: cliente, contactos, informativos, importes, TC y BOB al centavo';

  SELECT confirmation_status INTO v_txt FROM public.wo_payment_installments WHERE installment_id = v_i1;
  IF v_txt <> 'confirmada' THEN
    RAISE EXCEPTION 'TEST FAIL - enviar la solicitud confirma la cuota (es %)', v_txt;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.wo_installment_events
   WHERE installment_id = v_i1 AND action IN ('confirmation', 'billing_request_sent');
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - la bitacora deberia tener confirmacion + envio (tiene %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - enviar confirma la cuota y deja bitacora';

  -- Avisos del envio (D4).
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.billing_request.sent' AND recipient_staff_id IN (s_coll, s_acctmgr);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - enviada: campana a Cobranzas y Gerente de Contabilidad (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.billing_request.sent' AND recipient_staff_id IN (s_manager, s_partner);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - gerente y socio van en copia, sin campana (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails WHERE type_key = 'wo.billing_request.sent';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - enviada: un correo por principal (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'wo.billing_request.sent'
     AND cc_staff_ids @> ARRAY[s_manager, s_partner];
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la copia al gerente y al socio va en un solo correo (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'wo.billing_request.sent'
     AND payload->'solicitud'->>'glosa' LIKE 'Honorarios profesionales.%'
     AND payload->'solicitud'->>'amount_bob' = '2323.31';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - el correo lleva la foto completa en el payload (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'wo.installment.confirmed';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el aviso de enviada reemplaza al de cuota confirmada (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails WHERE to_email LIKE '%@cliente.test';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - nunca se escribe al contacto del cliente';
  END IF;
  RAISE NOTICE 'PASS - avisos de enviada: Cobranzas + Gerente de Contabilidad, copia gerente + socio, nunca el cliente';

  PERFORM pg_temp.expect_err('una sola solicitud enviada por cuota',
    format($q$SELECT public.submit_billing_request(%L, %L, 'otra')$q$, v_i1, v_today), 'BILLING_REQUEST_OPEN');
  PERFORM pg_temp.expect_err('vista previa con la solicitud enviada',
    format($q$SELECT public.preview_billing_request(%L)$q$, v_i1), 'BILLING_REQUEST_OPEN');
  -- Otra cuota de la misma OT precarga la glosa del ultimo envio de la OT (§4.4).
  v_prev := public.preview_billing_request(v_i2, v_today);
  IF v_prev->>'last_glosa' <> E'Honorarios profesionales.\nCorresponde a: primera cuota.'
     OR v_prev->>'last_glosa_source' <> 'work_order' OR (v_prev->>'installment_number')::int <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - vista previa de la cuota 2: glosa de la OT (%, %)', v_prev->>'last_glosa', v_prev->>'last_glosa_source';
  END IF;
  RAISE NOTICE 'PASS - vista previa: la cuota siguiente precarga la glosa del ultimo envio de la OT';

  -- ══ 3b. Bandeja de Cobranzas (Fase 3): filtro "Solicitud enviada" ═════════════════
  PERFORM pg_temp.impersonate(c_coll);
  v_prev := public.list_collections_installments('por_facturar', p_billing_request => 'enviada');
  SELECT COUNT(*) INTO v_n FROM jsonb_array_elements(v_prev->'rows') r
   WHERE (r->>'installment_id')::uuid = v_i1 AND r->>'billing_request_status' = 'enviada'
     AND (r->>'billing_request_id')::uuid = v_req.request_id;
  IF v_n <> 1 OR jsonb_array_length(v_prev->'rows') <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - bandeja: solo la cuota con la solicitud enviada (%)', v_prev->'rows';
  END IF;
  v_prev := public.list_collections_installments('por_facturar');
  SELECT COUNT(*) INTO v_n FROM jsonb_array_elements(v_prev->'rows') r
   WHERE (r->>'installment_id')::uuid = v_i2 AND r->'billing_request_status' = 'null'::jsonb;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - bandeja sin filtro: la cuota 2 sin solicitud (%)', v_prev->'rows';
  END IF;
  PERFORM pg_temp.expect_err('bandeja: filtro de solicitud desconocido',
    $q$SELECT public.list_collections_installments('por_facturar', p_billing_request => 'devuelta')$q$,
    'COLLECTIONS_FILTER_INVALID');
  RAISE NOTICE 'PASS - bandeja de Cobranzas: filtro de solicitud enviada y estado por fila';
  PERFORM pg_temp.impersonate(c_manager);

  -- ══ 4. Congelado con la solicitud enviada (D12, V2, V3) ═══════════════════════════
  PERFORM pg_temp.expect_err('V2 el gerente no mueve la fecha por UPDATE directo',
    format($q$UPDATE public.wo_payment_installments SET current_invoice_date = %L WHERE installment_id = %L$q$, v_today + 5, v_i1),
    'BILLING_REQUEST_OPEN');
  PERFORM pg_temp.expect_err('V2 el gerente no cambia el monto por UPDATE directo',
    format($q$UPDATE public.wo_payment_installments SET amount = 1 WHERE installment_id = %L$q$, v_i1), 'BILLING_REQUEST_OPEN');
  PERFORM pg_temp.expect_err('D12 reprogramar con la solicitud enviada',
    format($q$SELECT public.reschedule_installment(%L, %L, %L, 'motivo', %L)$q$, v_i1, v_today + 5, v_today + 65, v_today),
    'BILLING_REQUEST_OPEN');
  PERFORM pg_temp.expect_err('D12 "no confirma" con la solicitud enviada',
    format($q$SELECT public.record_installment_confirmation(%L, false, %L, 'motivo', %L, %L)$q$, v_i1, v_today, v_today + 5, v_today + 65),
    'BILLING_REQUEST_OPEN');
  PERFORM pg_temp.expect_err('V3 no se borra una cuota con solicitud enviada',
    format($q$DELETE FROM public.wo_payment_installments WHERE installment_id = %L$q$, v_i1), 'BILLING_REQUEST_OPEN');
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM pg_temp.expect_err('V2 tampoco el admin mueve la fecha con la solicitud enviada',
    format($q$UPDATE public.wo_payment_installments SET current_invoice_date = %L WHERE installment_id = %L$q$, v_today + 5, v_i1),
    'BILLING_REQUEST_OPEN');

  -- ══ 5. Devolucion (D6, D19) ═══════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_manager);
  PERFORM pg_temp.expect_err('el gerente no devuelve',
    format($q$SELECT public.return_billing_request(%L, 'x')$q$, v_req.request_id), 'BILLING_REQUEST_FORBIDDEN');
  PERFORM pg_temp.impersonate(c_coll);
  PERFORM pg_temp.expect_err('devolver exige motivo',
    format($q$SELECT public.return_billing_request(%L, ' ')$q$, v_req.request_id), 'BILLING_REQUEST_REASON_REQUIRED');
  PERFORM pg_temp.expect_err('Cobranzas no retira (es del gerente)',
    format($q$SELECT public.withdraw_billing_request(%L)$q$, v_req.request_id), 'BILLING_REQUEST_FORBIDDEN');

  DELETE FROM public.notifications; DELETE FROM public.notification_emails;
  v_req := public.return_billing_request(v_req.request_id, 'El importe no es el del contrato');
  IF v_req.status <> 'devuelta' OR v_req.close_reason <> 'El importe no es el del contrato' OR v_req.closed_at IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL - devolucion: %, %', v_req.status, v_req.close_reason;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.billing_request.returned' AND recipient_staff_id = s_manager
     AND payload->>'reason' = 'El importe no es el del contrato';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - devuelta: campana al gerente con el motivo (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'wo.billing_request.returned' AND recipient_staff_id <> s_manager;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - devuelta: solo al gerente, el socio no (D19) (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails WHERE type_key = 'wo.billing_request.returned' AND recipient_staff_id = s_manager;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - devuelta: correo al gerente (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - devolucion con motivo, aviso solo al gerente';

  PERFORM pg_temp.expect_err('no se devuelve dos veces',
    format($q$SELECT public.return_billing_request(%L, 'x')$q$, v_req.request_id), 'BILLING_REQUEST_NOT_OPEN');

  -- Devuelta: Cobranzas no puede facturar.
  PERFORM pg_temp.expect_err('D17 con la solicitud devuelta no se factura',
    format($q$SELECT public.invoice_installment(%L, 'Pending', %L, %L, 6.97)$q$, v_i1, v_today + 60, v_today),
    'BILLING_REQUEST_REQUIRED');

  -- ══ 6. Reenvio (version 2), retiro y reenvio (version 3) ══════════════════════════
  PERFORM pg_temp.impersonate(c_manager);
  -- Corregir y reenviar precarga la glosa del envio devuelto de ESTA cuota.
  v_prev := public.preview_billing_request(v_i1, v_today);
  IF v_prev->>'last_glosa_source' <> 'installment' OR (v_prev->>'version')::int <> 2
     OR v_prev->>'last_glosa' <> E'Honorarios profesionales.\nCorresponde a: primera cuota.' THEN
    RAISE EXCEPTION 'TEST FAIL - vista previa tras la devolucion: %', v_prev;
  END IF;
  v_req2 := public.submit_billing_request(v_i1, v_today, 'Glosa corregida', v_today);
  IF v_req2.version <> 2 OR v_req2.status <> 'enviada' THEN
    RAISE EXCEPTION 'TEST FAIL - el reenvio es la version 2 (es %, %)', v_req2.version, v_req2.status;
  END IF;

  DELETE FROM public.notifications;
  v_req2 := public.withdraw_billing_request(v_req2.request_id, 'Cambia la fecha');
  IF v_req2.status <> 'retirada' OR v_req2.close_reason <> 'Cambia la fecha' THEN
    RAISE EXCEPTION 'TEST FAIL - retiro: %, %', v_req2.status, v_req2.close_reason;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.billing_request.withdrawn' AND recipient_staff_id IN (s_coll, s_acctmgr);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - retirada: campana a Cobranzas y Gerente de Contabilidad (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_types WHERE type_key = 'wo.billing_request.withdrawn' AND email_enabled;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - retirada es solo campana';
  END IF;
  RAISE NOTICE 'PASS - reenvio como version nueva; retiro con aviso de campana';

  -- Retirada: ya se puede reprogramar.
  PERFORM public.reschedule_installment(v_i1, v_today + 1, v_today + 59, 'Pide factura un dia despues', v_today);
  v_req2 := public.submit_billing_request(v_i1, v_today + 1, 'Glosa final', v_today);
  IF v_req2.version <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - tercera version esperada (es %)', v_req2.version;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.wo_installment_billing_requests WHERE installment_id = v_i1;
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - el historial guarda los 3 envios (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - retirada se puede reprogramar y reenviar; el historial guarda todo (D6)';

  -- ══ 7. Facturar (D17, V1) ═════════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_coll);
  PERFORM pg_temp.expect_err('V1 sin solicitud no se factura por la RPC',
    format($q$SELECT public.invoice_installment(%L, 'Pending', %L, %L, 6.97)$q$, v_i2, v_today + 60, v_today),
    'BILLING_REQUEST_REQUIRED');
  PERFORM pg_temp.expect_err('V1 sin solicitud no se factura por UPDATE directo',
    format($q$UPDATE public.wo_payment_installments SET status = 'Invoiced', collection_invoice_date = %L, collection_payment_date = %L, invoice_exchange_rate = 6.97 WHERE installment_id = %L$q$,
           v_today, v_today + 60, v_i2),
    'BILLING_REQUEST_REQUIRED');
  PERFORM pg_temp.expect_err('P9 Cobranzas no se pone la exencion',
    format($q$UPDATE public.wo_payment_installments SET billing_request_exempt = true WHERE installment_id = %L$q$, v_i2),
    'BILLING_REQUEST_EXEMPT_FORBIDDEN');

  PERFORM public.invoice_installment(v_i1, 'Pending', v_today + 59, v_today, 6.97);
  SELECT status INTO v_txt FROM public.wo_installment_billing_requests WHERE request_id = v_req2.request_id;
  IF v_txt <> 'facturada' THEN
    RAISE EXCEPTION 'TEST FAIL - facturar cierra la solicitud enviada (es %)', v_txt;
  END IF;
  RAISE NOTICE 'PASS - con la solicitud enviada se factura y la solicitud queda facturada';

  -- D18: la fila de gastos se factura sin solicitud.
  PERFORM public.invoice_installment(v_exp, 'Pending', v_today + 60, v_today);
  RAISE NOTICE 'PASS - D18 la fila de gastos se factura sin solicitud';

  -- P9: la exencion la pone un proceso sin sesion; con ella se factura sin solicitud.
  PERFORM set_config('request.jwt.claims', NULL, true);
  UPDATE public.wo_payment_installments SET billing_request_exempt = true WHERE installment_id = v_i2;
  PERFORM pg_temp.impersonate(c_coll);
  PERFORM public.invoice_installment(v_i2, 'Pending', v_today + 60, v_today, 6.97);
  RAISE NOTICE 'PASS - P9 una cuota exenta se factura sin solicitud';

  -- Admin factura sin solicitud.
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM public.invoice_installment(v_i3, 'Pending', v_today + 60, v_today, 6.97);
  RAISE NOTICE 'PASS - D17 el admin factura sin solicitud';

  -- ══ 7b. Fecha de facturacion vencida (2026-12-22, reporte de Cobranzas) ═══════════
  -- El admin deja la cuota de la OT 2 con fecha pasada (puede: corrige datos) y aprueba la OT.
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM public.reschedule_installment(v_draft, v_today - 4, v_today + 26, 'correccion de datos', v_today);
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = c_wo2;
  PERFORM pg_temp.impersonate(c_manager);
  PERFORM pg_temp.expect_err('fecha vencida: sin la fecha real no se envia',
    format($q$SELECT public.submit_billing_request(%L, %L, 'glosa')$q$, v_draft, v_today - 4), 'INSTALLMENT_DATE_PAST');
  v_req := public.submit_billing_request(v_draft, v_today - 4, 'glosa', NULL, v_today + 1, v_today + 31);
  IF v_req.status <> 'enviada' THEN
    RAISE EXCEPTION 'TEST FAIL - con la fecha real la solicitud no salio';
  END IF;
  IF (SELECT current_invoice_date FROM public.wo_payment_installments WHERE installment_id = v_draft) <> v_today + 1
     OR (SELECT confirmed_for_date FROM public.wo_payment_installments WHERE installment_id = v_draft) <> v_today + 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la cuota no quedo movida y confirmada para la fecha real';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.wo_installment_events
   WHERE installment_id = v_draft AND action = 'rescheduled' AND old_date = v_today - 4 AND new_date = v_today + 1
     AND reason = 'Fecha de facturación vencida al confirmar';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - falta la reprogramacion automatica en la bitacora';
  END IF;
  RAISE NOTICE 'PASS - fecha vencida: la solicitud pide la fecha real, reprograma y confirma en un paso';

  -- ══ 7c. Quien envia va en copia (2026-12-24) ══════════════════════════════════════
  -- El gerente retira y un admin reenvia: el admin recibe la copia de respaldo, junto al gerente y al socio.
  PERFORM public.withdraw_billing_request(v_req.request_id, 'La reenvia el admin');
  PERFORM pg_temp.impersonate(c_admin);
  v_req := public.submit_billing_request(v_draft, v_today + 1, 'glosa admin', NULL);
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'wo.billing_request.sent'
     AND payload->>'request_id' = v_req.request_id::text
     AND cc_staff_ids @> ARRAY[s_admin, s_manager, s_partner];
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - quien envia (admin) va en copia junto al gerente y al socio (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - quien envia la solicitud recibe copia de respaldo';

  -- ══ 8. Privilegios ════════════════════════════════════════════════════════════════
  IF has_table_privilege('anon', 'public.wo_installment_billing_requests', 'SELECT') THEN
    RAISE EXCEPTION 'TEST FAIL - anon no lee la tabla';
  END IF;
  IF has_table_privilege('authenticated', 'public.wo_installment_billing_requests', 'INSERT')
     OR has_table_privilege('authenticated', 'public.wo_installment_billing_requests', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.wo_installment_billing_requests', 'DELETE') THEN
    RAISE EXCEPTION 'TEST FAIL - authenticated solo lee la tabla';
  END IF;
  IF has_function_privilege('anon', 'public.submit_billing_request(uuid, date, text, date, date, date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.withdraw_billing_request(uuid, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.return_billing_request(uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST FAIL - anon no ejecuta las RPC';
  END IF;
  IF has_function_privilege('authenticated', 'public.wo_installment_billing_request_assert(uuid, boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.notif_billing_request_sent(public.wo_installment_billing_requests)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST FAIL - las funciones internas no se exponen';
  END IF;
  SELECT COUNT(*) INTO v_n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'wo_installment_billing_requests' AND cmd <> 'SELECT' AND permissive = 'PERMISSIVE';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - no hay politica de escritura (hay %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'wo_installment_billing_requests' AND policyname = 'society scope' AND permissive = 'RESTRICTIVE';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - falta la restriccion por sociedad';
  END IF;
  RAISE NOTICE 'PASS - privilegios: anon nada, authenticated solo lee, internas cerradas, alcance por sociedad';

  PERFORM set_config('request.jwt.claims', NULL, true);
  RAISE NOTICE 'SOLICITUD FACTURACION: ALL CHECKS PASSED';
END $$;

ROLLBACK;
