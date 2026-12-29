-- Facturar sin solicitud del gerente - docs/plan-facturar-sin-solicitud.md.
-- Se corre con supabase/tests/local/run-rls-tests.sh contra la base scratch desechable.
-- Una sola transaccion, SIEMPRE hace ROLLBACK.
--
-- Bajo prueba (cero_02, cero_06, 20260910090000, 20261209090000 y 20261012140000 b3p):
--   * invoice_installment_without_request: quien puede (permiso nuevo: Cobranzas y Gerente de
--     Contabilidad; ni gerente, ni socio, ni admin), motivo obligatorio, sociedad, gastos/exentas,
--     solicitud enviada, solicitud devuelta (D7) y fecha de factura hacia atras.
--   * wo_payment_installments_guard_exchange_rate: sin la RPC (o sin el permiso) sigue
--     BILLING_REQUEST_REQUIRED.
--   * wo_installment_log_event: el motivo queda en la bitacora; la factura normal no lo lleva.
--   * notify_wo_installment_events: contexto invoiced_without_request, campana solo al gerente,
--     correo con copia al socio, Cobranzas y Gerente de Contabilidad (D4/D5).
--   * list_collections_installments: invoiced_without_request con motivo y quien (D9).
--   * Privilegios: anon no ejecuta; la marca no queda viva despues de la RPC.
--
-- Salida de exito: "FACTURAR SIN SOLICITUD: ALL CHECKS PASSED".

BEGIN;

INSERT INTO public.practicas (practica_id, name, code, abbreviation)
VALUES ('5e000000-0000-4000-8000-0000000007a1', 'XF Practice', 1, 'AUD')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.society (society_id, name) VALUES
  ('50c00000-0000-4000-8000-0000000007a1', 'XF Society'),
  ('50c00000-0000-4000-8000-0000000007a2', 'XF Otra Society');

INSERT INTO public.clients (client_id, client_legal_name, tax_id)
VALUES ('c1000000-0000-4000-8000-0000000007a1', 'XF Cliente S.A.', '480265077');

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
  ('a1c00000-0000-4000-8000-0000000007a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'xf-admin@test.local',   '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000007a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'xf-manager@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000007a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'xf-coll@test.local',    '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000007a4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'xf-acctmgr@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000007a5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'xf-partner@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1c00000-0000-4000-8000-0000000007a6', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'xf-coll2@test.local',   '', now(), now(), now(), '{}', '{}');

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active, practica_id, society_id) VALUES
  ('51c00000-0000-4000-8000-0000000007a1', 'a1c00000-0000-4000-8000-0000000007a1', 'XF', 'Admin',    'xf-admin@ruizmier.com',   true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000007a1'),
  ('51c00000-0000-4000-8000-0000000007a2', 'a1c00000-0000-4000-8000-0000000007a2', 'XF', 'Gerente',  'xf-manager@ruizmier.com', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000007a1'),
  ('51c00000-0000-4000-8000-0000000007a3', 'a1c00000-0000-4000-8000-0000000007a3', 'XF', 'Cobranza', 'xf-coll@ruizmier.com',    true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000007a1'),
  ('51c00000-0000-4000-8000-0000000007a4', 'a1c00000-0000-4000-8000-0000000007a4', 'XF', 'GerCont',  'xf-acctmgr@ruizmier.com', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000007a1'),
  ('51c00000-0000-4000-8000-0000000007a5', 'a1c00000-0000-4000-8000-0000000007a5', 'XF', 'Socio',    'xf-partner@ruizmier.com', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000007a1'),
  ('51c00000-0000-4000-8000-0000000007a6', 'a1c00000-0000-4000-8000-0000000007a6', 'XF', 'Cobranza2','xf-coll2@ruizmier.com',   true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50c00000-0000-4000-8000-0000000007a2');

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a1c00000-0000-4000-8000-0000000007a1', 'admin', 'admin'),
  ('a1c00000-0000-4000-8000-0000000007a2', 'staff', 'manager'),
  ('a1c00000-0000-4000-8000-0000000007a3', 'staff', 'collections_analyst'),
  ('a1c00000-0000-4000-8000-0000000007a4', 'staff', 'accounting_manager'),
  ('a1c00000-0000-4000-8000-0000000007a5', 'staff', 'partner'),
  ('a1c00000-0000-4000-8000-0000000007a6', 'staff', 'collections_analyst');

INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, practica, fecha_cierre, society_id, manager_id, partner_id) VALUES
  ('e0000000-0000-4000-8000-0000000007a1', 'c1000000-0000-4000-8000-0000000007a1', 'XF E1', '2026.211.077', 1, '2026-12-31', '50c00000-0000-4000-8000-0000000007a1', '51c00000-0000-4000-8000-0000000007a2', '51c00000-0000-4000-8000-0000000007a5');

INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status) VALUES
  ('40000000-0000-4000-8000-0000000007a1', 'e0000000-0000-4000-8000-0000000007a1', 'USD', 'High', 'Draft');

INSERT INTO public.exchange_rate_history (fecha_vigencia, compra, venta, fuente, canal, actualizado_en, estado)
VALUES (public.fund_today() - 1, 6.97, 6.99, 'test', 'bcb-web', now(), 'vigente')
ON CONFLICT (fecha_vigencia) DO UPDATE SET compra = 6.97;

DO $$
DECLARE
  c_admin   uuid := 'a1c00000-0000-4000-8000-0000000007a1';
  c_manager uuid := 'a1c00000-0000-4000-8000-0000000007a2';
  c_coll    uuid := 'a1c00000-0000-4000-8000-0000000007a3';
  c_acctmgr uuid := 'a1c00000-0000-4000-8000-0000000007a4';
  c_partner uuid := 'a1c00000-0000-4000-8000-0000000007a5';
  c_coll2   uuid := 'a1c00000-0000-4000-8000-0000000007a6';
  s_manager uuid := '51c00000-0000-4000-8000-0000000007a2';
  s_coll    uuid := '51c00000-0000-4000-8000-0000000007a3';
  s_acctmgr uuid := '51c00000-0000-4000-8000-0000000007a4';
  s_partner uuid := '51c00000-0000-4000-8000-0000000007a5';
  c_wo      uuid := '40000000-0000-4000-8000-0000000007a1';
  v_today   date := public.fund_today();
  v_plan    uuid;
  v_i1      uuid;
  v_i2      uuid;
  v_i3      uuid;
  v_exp     uuid;
  v_req     public.wo_installment_billing_requests;
  v_row     public.wo_payment_installments;
  v_payload jsonb;
  v_rows    jsonb;
  v_n       integer;
  v_txt     text;
BEGIN
  -- ── Fixtures: plan en variable, 3 cuotas de honorarios y una fila de gastos ───────
  PERFORM pg_temp.impersonate(c_manager);
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate, exchange_rate_mode)
  VALUES (c_wo, 60, 6.96, 'variable') RETURNING plan_id INTO v_plan;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan, c_wo, 1, 33.333333, 333.33, 'Pending', v_today, v_today + 60)
  RETURNING installment_id INTO v_i1;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan, c_wo, 2, 33.333333, 333.33, 'Pending', v_today + 1, v_today + 61)
  RETURNING installment_id INTO v_i2;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan, c_wo, 3, 33.333334, 333.34, 'Pending', v_today + 2, v_today + 62)
  RETURNING installment_id INTO v_i3;

  PERFORM pg_temp.impersonate(c_admin);
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, installment_type, agreed_invoice_date, agreed_payment_date, currency)
  VALUES (v_plan, c_wo, 4, 0, 120, 'Pending', 'expense_reimbursement', v_today, v_today + 60, 'BOB')
  RETURNING installment_id INTO v_exp;
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = c_wo;

  -- Cuota 2: solicitud enviada y devuelta (D7). Cuota 3: solicitud enviada.
  PERFORM pg_temp.impersonate(c_manager);
  v_req := public.submit_billing_request(v_i2, v_today + 1, 'glosa 2', v_today);
  PERFORM pg_temp.impersonate(c_coll);
  PERFORM public.return_billing_request(v_req.request_id, 'Falta la orden de compra');
  PERFORM pg_temp.impersonate(c_manager);
  PERFORM public.submit_billing_request(v_i3, v_today + 2, 'glosa 3', v_today);

  -- ══ 1. Permiso ════════════════════════════════════════════════════════════════════
  SELECT COUNT(*) INTO v_n FROM public.authorization_role_permissions
   WHERE permission_key = 'work_order.installment.invoice_without_request';
  IF v_n <> 2 OR NOT EXISTS (
       SELECT 1 FROM public.authorization_role_permissions
        WHERE permission_key = 'work_order.installment.invoice_without_request'
          AND role_key = 'collections_analyst' AND scope_key = 'department')
     OR NOT EXISTS (
       SELECT 1 FROM public.authorization_role_permissions
        WHERE permission_key = 'work_order.installment.invoice_without_request'
          AND role_key = 'accounting_manager' AND scope_key = 'department') THEN
    RAISE EXCEPTION 'TEST FAIL - el permiso va solo a Cobranzas y Gerente de Contabilidad, alcance department (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - permiso para Analista de Cobranzas y Gerente de Contabilidad, sin el admin';

  -- ══ 2. Quien puede ════════════════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_manager);
  PERFORM pg_temp.expect_err('el gerente no factura sin solicitud',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, 'urgente', %L, 6.97)$q$, v_i1, v_today + 60, v_today),
    'BILLING_WITHOUT_REQUEST_FORBIDDEN');
  PERFORM pg_temp.impersonate(c_partner);
  PERFORM pg_temp.expect_err('el socio no factura sin solicitud',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, 'urgente', %L, 6.97)$q$, v_i1, v_today + 60, v_today),
    'BILLING_WITHOUT_REQUEST_FORBIDDEN');
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM pg_temp.expect_err('D6 el admin no usa este camino (factura directo)',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, 'urgente', %L, 6.97)$q$, v_i1, v_today + 60, v_today),
    'BILLING_WITHOUT_REQUEST_FORBIDDEN');
  PERFORM pg_temp.impersonate(c_coll2);
  PERFORM pg_temp.expect_err('Cobranzas de otra sociedad no factura',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, 'urgente', %L, 6.97)$q$, v_i1, v_today + 60, v_today),
    'SOCIETY_SCOPE_FORBIDDEN');

  -- ══ 3. Validaciones ═══════════════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_coll);
  PERFORM pg_temp.expect_err('motivo obligatorio',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, '   ', %L, 6.97)$q$, v_i1, v_today + 60, v_today),
    'BILLING_WITHOUT_REQUEST_REASON_REQUIRED');
  PERFORM pg_temp.expect_err('motivo de mas de 1000 caracteres',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, %L, %L, 6.97)$q$, v_i1, v_today + 60, repeat('x', 1001), v_today),
    'BILLING_WITHOUT_REQUEST_REASON_TOO_LONG');
  PERFORM pg_temp.expect_err('la fila de gastos va por el camino normal',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, 'urgente', %L)$q$, v_exp, v_today + 60, v_today),
    'BILLING_WITHOUT_REQUEST_NOT_APPLICABLE');
  PERFORM pg_temp.expect_err('con solicitud enviada se factura con ella',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, 'urgente', %L, 6.97)$q$, v_i3, v_today + 60, v_today),
    'BILLING_REQUEST_OPEN');
  PERFORM pg_temp.expect_err('sigue sin facturarse por el camino normal sin solicitud',
    format($q$SELECT public.invoice_installment(%L, 'Pending', %L, %L, 6.97)$q$, v_i1, v_today + 60, v_today),
    'BILLING_REQUEST_REQUIRED');
  PERFORM pg_temp.expect_err('la fecha de factura no puede ser futura',
    format($q$SELECT public.invoice_installment_without_request(%L, 'Pending', %L, 'urgente', %L, 6.97)$q$, v_i1, v_today + 61, v_today + 1),
    'INSTALLMENT_DATE_FUTURE');

  -- La marca sola no alcanza: sin el permiso, el control la ignora (aunque se ponga a mano).
  DELETE FROM public.authorization_role_permissions
   WHERE role_key = 'collections_analyst' AND permission_key = 'work_order.installment.invoice_without_request';
  PERFORM set_config('app.billing_without_request', 'colado', true);
  PERFORM pg_temp.expect_err('la marca sin el permiso no salta el control (UPDATE directo)',
    format($q$UPDATE public.wo_payment_installments SET status = 'Invoiced', collection_invoice_date = %L, collection_payment_date = %L, invoice_exchange_rate = 6.97 WHERE installment_id = %L$q$,
           v_today, v_today + 60, v_i1),
    'BILLING_REQUEST_REQUIRED');
  PERFORM set_config('app.billing_without_request', '', true);
  INSERT INTO public.authorization_role_permissions (role_key, permission_key, scope_key)
  VALUES ('collections_analyst', 'work_order.installment.invoice_without_request', 'department');

  -- ══ 4. Facturar sin solicitud (Cobranzas), con fecha hacia atras ═════════════════
  DELETE FROM public.notifications; DELETE FROM public.notification_emails;
  v_row := public.invoice_installment_without_request(
    v_i1, 'Pending', v_today + 57, 'Gerente de viaje; el cliente cierra su contabilidad', v_today - 3, 6.97, v_today - 1);
  IF v_row.status <> 'Invoiced' OR v_row.collection_invoice_date <> v_today - 3 OR v_row.invoice_exchange_rate <> 6.97 THEN
    RAISE EXCEPTION 'TEST FAIL - la cuota no quedo facturada con la fecha y el TC reales (%, %, %)',
      v_row.status, v_row.collection_invoice_date, v_row.invoice_exchange_rate;
  END IF;
  IF COALESCE(current_setting('app.billing_without_request', true), '') <> '' THEN
    RAISE EXCEPTION 'TEST FAIL - la marca quedo viva despues de la RPC';
  END IF;
  RAISE NOTICE 'PASS - Cobranzas factura sin solicitud, con fecha anterior y TC real';

  SELECT COUNT(*) INTO v_n FROM public.wo_installment_events
   WHERE installment_id = v_i1 AND action = 'status_change' AND from_status = 'Pending' AND to_status = 'Invoiced'
     AND reason = 'Gerente de viaje; el cliente cierra su contabilidad' AND actor_staff_id = s_coll;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la bitacora guarda el motivo y quien facturo (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el motivo queda en el historial de la cuota';

  -- Aviso (D4/D5): campana solo al gerente; correo al gerente con copia al socio, Cobranzas y Ger. Contabilidad.
  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'wo.installment.billed';
  IF v_n <> 1 OR NOT EXISTS (SELECT 1 FROM public.notifications
                              WHERE type_key = 'wo.installment.billed' AND recipient_staff_id = s_manager) THEN
    RAISE EXCEPTION 'TEST FAIL - campana de cuota facturada solo al gerente (hay %)', v_n;
  END IF;
  SELECT payload INTO v_payload FROM public.notifications
   WHERE type_key = 'wo.installment.billed' AND recipient_staff_id = s_manager;
  IF v_payload->>'context' <> 'invoiced_without_request'
     OR v_payload->>'reason' <> 'Gerente de viaje; el cliente cierra su contabilidad'
     OR v_payload->>'invoiced_by_name' <> 'XF Cobranza'
     OR (v_payload->>'invoice_date')::date <> v_today - 3
     OR (v_payload->>'invoice_exchange_rate')::numeric <> 6.97
     OR v_payload->>'client_name' <> 'XF Cliente S.A.' THEN
    RAISE EXCEPTION 'TEST FAIL - payload del aviso sin solicitud: %', v_payload;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'wo.installment.billed' AND recipient_staff_id = s_manager
     AND cc_staff_ids @> ARRAY[s_partner, s_coll, s_acctmgr];
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - correo al gerente con copia al socio, Cobranzas y Gerente de Contabilidad (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - aviso: campana al gerente, correo con copia al socio, Cobranzas y Gerente de Contabilidad';

  -- ══ 5. Solicitud devuelta (D7): el Gerente de Contabilidad factura sin solicitud ═══
  PERFORM pg_temp.impersonate(c_acctmgr);
  PERFORM public.invoice_installment_without_request(v_i2, 'Pending', v_today + 60, 'Cliente pide la factura hoy', v_today, 6.97);
  SELECT reason INTO v_txt FROM public.wo_installment_events
   WHERE installment_id = v_i2 AND action = 'status_change' AND to_status = 'Invoiced';
  IF v_txt IS DISTINCT FROM 'Cliente pide la factura hoy' THEN
    RAISE EXCEPTION 'TEST FAIL - con la solicitud devuelta tambien se factura sin solicitud (motivo %)', v_txt;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.wo_installment_events
   WHERE installment_id = v_i2 AND action = 'billing_request_returned';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el historial conserva la devolucion (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - D7 con la solicitud devuelta: el historial muestra la devolucion y la factura sin solicitud';

  -- ══ 6. La factura normal no cambia ════════════════════════════════════════════════
  DELETE FROM public.notifications; DELETE FROM public.notification_emails;
  PERFORM pg_temp.impersonate(c_coll);
  PERFORM public.invoice_installment(v_i3, 'Pending', v_today + 60, v_today, 6.97);
  SELECT reason INTO v_txt FROM public.wo_installment_events
   WHERE installment_id = v_i3 AND action = 'status_change' AND to_status = 'Invoiced';
  IF v_txt IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL - la factura con solicitud no lleva motivo (es %)', v_txt;
  END IF;
  SELECT payload INTO v_payload FROM public.notifications
   WHERE type_key = 'wo.installment.billed' AND recipient_staff_id = s_manager;
  IF v_payload->>'context' <> 'invoiced' OR v_payload ? 'reason' THEN
    RAISE EXCEPTION 'TEST FAIL - la factura con solicitud mantiene el aviso de siempre: %', v_payload;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'wo.installment.billed' AND s_partner = ANY (cc_staff_ids);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - en la factura normal el socio no va en copia (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la factura con solicitud sigue igual: sin motivo y sin copia al socio';

  -- ══ 7. Bandeja de Cobranzas (D9) ══════════════════════════════════════════════════
  v_rows := public.list_collections_installments('por_cobrar', p_limit => 50)->'rows';
  SELECT r->'invoiced_without_request' INTO v_payload
    FROM jsonb_array_elements(v_rows) r WHERE r->>'installment_id' = v_i1::text;
  IF v_payload->>'reason' <> 'Gerente de viaje; el cliente cierra su contabilidad' OR v_payload->>'by_name' <> 'XF Cobranza' THEN
    RAISE EXCEPTION 'TEST FAIL - la fila de la bandeja trae el motivo y quien facturo (es %)', v_payload;
  END IF;
  SELECT r->'invoiced_without_request' INTO v_payload
    FROM jsonb_array_elements(v_rows) r WHERE r->>'installment_id' = v_i3::text;
  IF v_payload IS NOT NULL AND v_payload <> 'null'::jsonb THEN
    RAISE EXCEPTION 'TEST FAIL - la cuota facturada con solicitud no se marca (es %)', v_payload;
  END IF;
  RAISE NOTICE 'PASS - la bandeja marca solo las facturadas sin solicitud';

  -- ══ 8. Privilegios ════════════════════════════════════════════════════════════════
  IF has_function_privilege('anon', 'public.invoice_installment_without_request(uuid, text, date, text, date, numeric, date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST FAIL - anon no ejecuta la RPC';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.invoice_installment_without_request(uuid, text, date, text, date, numeric, date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST FAIL - authenticated ejecuta la RPC';
  END IF;
  RAISE NOTICE 'PASS - privilegios: anon nada, authenticated ejecuta';

  -- Dos sesiones a la vez no caben en esta suite: se exige que la cuota se lea con candado ANTES de
  -- buscar la solicitud enviada (si no, una enviada en ese instante se factura como "sin solicitud").
  SELECT p.prosrc INTO v_txt FROM pg_proc p
   WHERE p.oid = 'public.invoice_installment_without_request(uuid, text, date, text, date, numeric, date)'::regprocedure;
  IF position('FOR UPDATE;' IN v_txt) = 0
     OR position('FOR UPDATE;' IN v_txt) > position('wo_installment_billing_requests' IN v_txt) THEN
    RAISE EXCEPTION 'TEST FAIL - la cuota se lee con FOR UPDATE antes de buscar la solicitud enviada';
  END IF;
  RAISE NOTICE 'PASS - la cuota se bloquea antes de buscar la solicitud enviada';

  PERFORM set_config('request.jwt.claims', NULL, true);
  RAISE NOTICE 'FACTURAR SIN SOLICITUD: ALL CHECKS PASSED';
END $$;

ROLLBACK;
