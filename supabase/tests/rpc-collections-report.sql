-- Reporte Excel de Cobranzas -- docs/plan-reporte-excel-cobranzas.md.
-- Se corre con supabase/tests/local/run-rls-tests.sh contra la base scratch desechable.
-- Una sola transaccion, SIEMPRE hace ROLLBACK.
--
-- Bajo prueba: collections_report_rows(), los datos del reporte Excel.
--   * La puerta: los dos roles de cobranza y admin. El gerente y el Analista de Contabilidad no.
--   * El alcance por sociedad: el Analista de Cobranzas solo ve cuotas de su sociedad.
--   * Junta las cuatro pestanas y marca en cual cae cada cuota (`tab`).
--   * Trae los datos del encargo y de la OT que la pantalla no trae: estado del encargo,
--     oficina, servicio, corte, gestion, socio, gerente, dias de pago, TC del plan y honorarios.
--   * Orden por cliente, OT y numero de cuota.
--   * anon no puede ejecutarla.
--
-- Salida de exito: un NOTICE por chequeo y al final "COLLECTIONS REPORT: ALL CHECKS PASSED".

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


SELECT set_config('app.fund_today', '2026-06-15', true);

-- ── Fixtures ──────────────────────────────────────────────────────────
INSERT INTO public.practicas (practica_id, name, code, abbreviation)
VALUES ('5e000000-0000-4000-8000-0000000000d1', 'CR Practice', 1, 'AUD')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.society (society_id, name) VALUES
  ('50d00000-0000-4000-8000-0000000000d1', 'CR Society A'),
  ('50d00000-0000-4000-8000-0000000000d2', 'CR Society B');

INSERT INTO public.servicios (taxonomy_id, code, name, practica_id) VALUES
  ('9ad00000-0000-4000-8000-0000000000d1', 'CRSV', 'CR Auditoria Externa', (SELECT practica_id FROM public.practicas WHERE code = 1))
ON CONFLICT (taxonomy_id) DO NOTHING;

INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
  ('c1d00000-0000-4000-8000-0000000000d1', 'CR Cliente Alfa', 'CR-TAX-001'),
  ('c1d00000-0000-4000-8000-0000000000d2', 'CR Cliente Beta', 'CR-TAX-002'),
  ('c1d00000-0000-4000-8000-0000000000d3', 'CR Cliente Gamma', 'CR-TAX-003');

CREATE FUNCTION pg_temp.impersonate(p_sub uuid) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true)
$$;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a1d00000-0000-4000-8000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cr-admin@test.local',       '', now(), now(), now(), '{}', '{}'),
  ('a1d00000-0000-4000-8000-0000000000d2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cr-manager@test.local',     '', now(), now(), now(), '{}', '{}'),
  ('a1d00000-0000-4000-8000-0000000000d3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cr-collections@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1d00000-0000-4000-8000-0000000000d4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cr-acctanalyst@test.local', '', now(), now(), now(), '{}', '{}'),
  ('a1d00000-0000-4000-8000-0000000000d5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cr-partner@test.local',     '', now(), now(), now(), '{}', '{}');

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active, practica_id, society_id) VALUES
  ('51d00000-0000-4000-8000-0000000000d1', 'a1d00000-0000-4000-8000-0000000000d1', 'CR',   'Admin',       true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50d00000-0000-4000-8000-0000000000d1'),
  ('51d00000-0000-4000-8000-0000000000d2', 'a1d00000-0000-4000-8000-0000000000d2', 'Ana',  'Gerente',     true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50d00000-0000-4000-8000-0000000000d1'),
  ('51d00000-0000-4000-8000-0000000000d3', 'a1d00000-0000-4000-8000-0000000000d3', 'CR',   'Collections', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50d00000-0000-4000-8000-0000000000d1'),
  ('51d00000-0000-4000-8000-0000000000d4', 'a1d00000-0000-4000-8000-0000000000d4', 'CR',   'AcctAnalyst', true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50d00000-0000-4000-8000-0000000000d1'),
  ('51d00000-0000-4000-8000-0000000000d5', 'a1d00000-0000-4000-8000-0000000000d5', 'Sara', 'Socia',       true, (SELECT practica_id FROM public.practicas WHERE code = 1), '50d00000-0000-4000-8000-0000000000d1');

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a1d00000-0000-4000-8000-0000000000d1', 'admin', 'admin'),
  ('a1d00000-0000-4000-8000-0000000000d2', 'staff', 'manager'),
  ('a1d00000-0000-4000-8000-0000000000d3', 'staff', 'collections_analyst'),
  ('a1d00000-0000-4000-8000-0000000000d4', 'staff', 'accounting_analyst'),
  ('a1d00000-0000-4000-8000-0000000000d5', 'staff', 'partner');

-- E1: sociedad A, oficina La Paz (1), con servicio y socia. OT en BOB con 4 cuotas, una por pestana.
-- E2: sociedad A, oficina Ambos (0), sin servicio. OT en USD con 1 cuota facturada.
-- E3: sociedad B. El Analista de Cobranzas (sociedad A) no la ve; el admin si.
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, practica, funcion, oficina, anio_fiscal, fecha_cierre, society_id, manager_id, partner_id, taxonomy_id) VALUES
  ('e0d00000-0000-4000-8000-0000000000d1', 'c1d00000-0000-4000-8000-0000000000d1', 'CR Auditoria Alfa', 'CR-E1', 1, 1, 1, 2027, '2026-12-31', '50d00000-0000-4000-8000-0000000000d1', '51d00000-0000-4000-8000-0000000000d2', '51d00000-0000-4000-8000-0000000000d5', '9ad00000-0000-4000-8000-0000000000d1'),
  ('e0d00000-0000-4000-8000-0000000000d2', 'c1d00000-0000-4000-8000-0000000000d2', 'CR Auditoria Beta', 'CR-E2', 1, 1, 0, 2026, '2026-09-30', '50d00000-0000-4000-8000-0000000000d1', '51d00000-0000-4000-8000-0000000000d2', NULL, NULL),
  ('e0d00000-0000-4000-8000-0000000000d3', 'c1d00000-0000-4000-8000-0000000000d3', 'CR Auditoria Gamma', 'CR-E3', 1, 1, 2, 2027, '2026-12-31', '50d00000-0000-4000-8000-0000000000d2', '51d00000-0000-4000-8000-0000000000d2', NULL, NULL);

-- Sin lineas de presupuesto: el total c/IVA sale del ajuste. 840 / (1 - 0,16) = 1000.
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, adjustment_amount) VALUES
  ('40d00000-0000-4000-8000-0000000000d1', 'e0d00000-0000-4000-8000-0000000000d1', 'BOB', 'High', 'Draft', 840),
  ('40d00000-0000-4000-8000-0000000000d2', 'e0d00000-0000-4000-8000-0000000000d2', 'USD', 'High', 'Draft', 84),
  ('40d00000-0000-4000-8000-0000000000d3', 'e0d00000-0000-4000-8000-0000000000d3', 'BOB', 'High', 'Draft', 840);

DO $$
DECLARE
  c_admin       uuid := 'a1d00000-0000-4000-8000-0000000000d1';
  c_manager     uuid := 'a1d00000-0000-4000-8000-0000000000d2';
  c_collections uuid := 'a1d00000-0000-4000-8000-0000000000d3';
  c_acctanalyst uuid := 'a1d00000-0000-4000-8000-0000000000d4';
  c_wo1         uuid := '40d00000-0000-4000-8000-0000000000d1';
  c_wo2         uuid := '40d00000-0000-4000-8000-0000000000d2';
  c_wo3         uuid := '40d00000-0000-4000-8000-0000000000d3';
  v_today  date := public.fund_today();
  v_plan1  uuid;
  v_plan2  uuid;
  v_plan3  uuid;
  v_res    jsonb;
  v_rows   jsonb;
  v_row    jsonb;
  v_txt    text;
  denied   boolean;
BEGIN
  PERFORM pg_temp.impersonate(c_manager);
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate, exchange_rate_mode)
  VALUES (c_wo1, 15, 6.96, 'variable') RETURNING plan_id INTO v_plan1;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date, invoice_exchange_rate, payment_exchange_rate)
  VALUES
    (v_plan1, c_wo1, 1, 25, 250, 'Pending', v_today + 5,  v_today + 35, 6.96, 6.96),
    (v_plan1, c_wo1, 2, 25, 250, 'Pending', v_today - 20, v_today + 10, 6.96, 6.96),
    (v_plan1, c_wo1, 3, 25, 250, 'Pending', v_today - 40, v_today - 10, 6.96, 6.96),
    (v_plan1, c_wo1, 4, 25, 250, 'Pending', v_today - 60, v_today - 30, 6.96, 6.96);

  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate, exchange_rate_mode)
  VALUES (c_wo2, 30, 6.97, 'variable') RETURNING plan_id INTO v_plan2;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date, invoice_exchange_rate, payment_exchange_rate)
  VALUES (v_plan2, c_wo2, 1, 100, 100, 'Pending', v_today - 20, v_today + 10, 6.97, 6.97);

  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate, exchange_rate_mode)
  VALUES (c_wo3, 30, 6.96, 'variable') RETURNING plan_id INTO v_plan3;
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, amount, status, agreed_invoice_date, agreed_payment_date, invoice_exchange_rate, payment_exchange_rate)
  VALUES (v_plan3, c_wo3, 1, 100, 1000, 'Pending', v_today + 5, v_today + 35, 6.96, 6.96);

  PERFORM pg_temp.impersonate(c_admin);
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id IN (c_wo1, c_wo2, c_wo3);

  -- Contabilidad mueve las cuotas por las RPC reales (como la suite de la Fase 8).
  PERFORM pg_temp.impersonate(c_collections);
  PERFORM public.invoice_installment(
    (SELECT installment_id FROM public.wo_payment_installments WHERE plan_id = v_plan1 AND installment_number = 2),
    'Pending', v_today + 10, v_today, 6.96);
  PERFORM public.invoice_installment(
    (SELECT installment_id FROM public.wo_payment_installments WHERE plan_id = v_plan1 AND installment_number = 3),
    'Pending', v_today - 10, v_today - 40, 6.96);
  PERFORM public.invoice_installment(
    (SELECT installment_id FROM public.wo_payment_installments WHERE plan_id = v_plan1 AND installment_number = 4),
    'Pending', v_today - 30, v_today - 60, 6.96);
  PERFORM public.collect_installment(
    (SELECT installment_id FROM public.wo_payment_installments WHERE plan_id = v_plan1 AND installment_number = 4),
    'Invoiced', v_today - 25, 6.98);
  PERFORM public.invoice_installment(
    (SELECT installment_id FROM public.wo_payment_installments WHERE plan_id = v_plan2 AND installment_number = 1),
    'Pending', v_today + 10, v_today, 6.97);

  -- ══════════════════════════════════════════════════════════════════
  -- 1. La puerta
  -- ══════════════════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_manager);
  denied := false;
  BEGIN
    PERFORM public.collections_report_rows();
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'COLLECTIONS_FORBIDDEN%' THEN denied := true; ELSE RAISE; END IF;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente del encargo bajo el reporte de Cobranzas';
  END IF;

  PERFORM pg_temp.impersonate(c_acctanalyst);
  denied := false;
  BEGIN
    PERFORM public.collections_report_rows();
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'COLLECTIONS_FORBIDDEN%' THEN denied := true; ELSE RAISE; END IF;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'TEST FAIL - el Analista de Contabilidad bajo el reporte de Cobranzas';
  END IF;
  RAISE NOTICE 'PASS - el gerente y el Analista de Contabilidad no bajan el reporte';

  IF has_function_privilege('anon',
       'public.collections_report_rows(uuid, integer, uuid, uuid, date, date, text, text, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST FAIL - anon puede ejecutar collections_report_rows';
  END IF;
  RAISE NOTICE 'PASS - anon no puede ejecutar el reporte';

  -- ══════════════════════════════════════════════════════════════════
  -- 2. Alcance por sociedad
  -- ══════════════════════════════════════════════════════════════════
  PERFORM pg_temp.impersonate(c_admin);
  v_rows := public.collections_report_rows()->'rows';
  SELECT count(*) INTO v_txt FROM jsonb_array_elements(v_rows) r WHERE r->>'engagement_code' LIKE 'CR-%';
  IF v_txt::int <> 6 THEN
    RAISE EXCEPTION 'TEST FAIL - el admin deberia ver las 6 cuotas, ve %', v_txt;
  END IF;

  PERFORM pg_temp.impersonate(c_collections);
  v_rows := public.collections_report_rows()->'rows';
  SELECT count(*) INTO v_txt FROM jsonb_array_elements(v_rows) r WHERE r->>'engagement_code' LIKE 'CR-%';
  IF v_txt::int <> 5 THEN
    RAISE EXCEPTION 'TEST FAIL - el Analista de Cobranzas deberia ver 5 cuotas (sin la sociedad B), ve %', v_txt;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r WHERE r->>'engagement_code' = 'CR-E3') THEN
    RAISE EXCEPTION 'TEST FAIL - el Analista de Cobranzas ve una cuota de otra sociedad';
  END IF;
  RAISE NOTICE 'PASS - el Analista de Cobranzas solo ve su sociedad; el admin ve todo';

  -- ══════════════════════════════════════════════════════════════════
  -- 3. Las cuatro pestanas juntas, y el orden
  -- ══════════════════════════════════════════════════════════════════
  SELECT string_agg(r->>'engagement_code' || '#' || (r->>'installment_number') || ':' || (r->>'tab'), ',' ORDER BY ord)
    INTO v_txt
    FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(r, ord)
   WHERE r->>'engagement_code' LIKE 'CR-%';
  IF v_txt IS DISTINCT FROM 'CR-E1#1:por_facturar,CR-E1#2:por_cobrar,CR-E1#3:en_mora,CR-E1#4:cobradas,CR-E2#1:por_cobrar' THEN
    RAISE EXCEPTION 'TEST FAIL - pestanas u orden inesperados: %', v_txt;
  END IF;
  RAISE NOTICE 'PASS - junta las cuatro pestanas, marca la de cada cuota y ordena por cliente, OT y cuota';

  -- ══════════════════════════════════════════════════════════════════
  -- 4. Los datos del encargo y de la OT
  -- ══════════════════════════════════════════════════════════════════
  SELECT r INTO v_row FROM jsonb_array_elements(v_rows) r
   WHERE r->>'engagement_code' = 'CR-E1' AND (r->>'installment_number')::int = 4;
  IF (v_row->>'engagement_state')::int <> 4
     OR (v_row->>'oficina')::int <> 1
     OR v_row->>'service_name' IS DISTINCT FROM 'CR Auditoria Externa'
     OR v_row->>'fecha_cierre' IS DISTINCT FROM '2026-12-31'
     OR (v_row->>'anio_fiscal')::int <> 2027
     OR v_row->>'client_legal_name' IS DISTINCT FROM 'CR Cliente Alfa'
     OR v_row->>'partner_name' IS DISTINCT FROM 'Sara Socia'
     OR v_row->>'manager_name' IS DISTINCT FROM 'Ana Gerente'
     OR v_row->>'wo_currency' IS DISTINCT FROM 'BOB'
     OR (v_row->>'payment_days')::int <> 15
     OR (v_row->>'plan_exchange_rate')::numeric <> 6.96
     OR (v_row->>'fee_with_tax')::numeric <> 1000
     OR (v_row->>'percentage')::numeric <> 25
     OR (v_row->>'amount')::numeric <> 250
     OR v_row->>'currency' IS DISTINCT FROM 'BOB'
     OR v_row->>'status' IS DISTINCT FROM 'Completed'
     OR v_row->>'collection_invoice_date' IS DISTINCT FROM (v_today - 60)::text
     OR v_row->>'payment_date_actual' IS NULL
     OR (v_row->>'invoice_exchange_rate')::numeric <> 6.96
     OR (v_row->>'payment_exchange_rate')::numeric <> 6.98 THEN
    RAISE EXCEPTION 'TEST FAIL - la fila cobrada de CR-E1 trae datos inesperados: %', v_row;
  END IF;
  RAISE NOTICE 'PASS - la fila trae estado, oficina, servicio, corte, gestion, socio, gerente, plan, honorarios y TC';

  SELECT r INTO v_row FROM jsonb_array_elements(v_rows) r WHERE r->>'engagement_code' = 'CR-E2';
  IF (v_row->>'oficina')::int <> 0
     OR v_row->'service_name' <> 'null'::jsonb
     OR v_row->'partner_name' <> 'null'::jsonb
     OR v_row->>'currency' IS DISTINCT FROM 'USD'
     OR (v_row->>'plan_exchange_rate')::numeric <> 6.97
     OR (v_row->>'fee_with_tax')::numeric <> 100
     OR (v_row->>'adjustments_total')::numeric <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la fila de CR-E2 trae datos inesperados: %', v_row;
  END IF;
  RAISE NOTICE 'PASS - sin servicio ni socio vienen en null; la OT en USD trae su moneda y su TC';

  -- ══════════════════════════════════════════════════════════════════
  -- 5. Filtros
  -- ══════════════════════════════════════════════════════════════════
  v_rows := public.collections_report_rows(p_currency := 'USD')->'rows';
  SELECT string_agg(r->>'engagement_code', ',') INTO v_txt
    FROM jsonb_array_elements(v_rows) r WHERE r->>'engagement_code' LIKE 'CR-%';
  IF v_txt IS DISTINCT FROM 'CR-E2' THEN
    RAISE EXCEPTION 'TEST FAIL - el filtro de moneda USD trajo %', v_txt;
  END IF;

  v_rows := public.collections_report_rows(p_search := 'Alfa')->'rows';
  SELECT count(*) INTO v_txt FROM jsonb_array_elements(v_rows) r WHERE r->>'engagement_code' LIKE 'CR-%';
  IF v_txt::int <> 4 THEN
    RAISE EXCEPTION 'TEST FAIL - la busqueda por cliente deberia traer 4 cuotas, trajo %', v_txt;
  END IF;

  -- Desde/hasta filtran por la fecha relevante, como la pantalla: la de facturacion antes de
  -- facturar y la de vencimiento despues. Solo la cuota 1 de CR-E1 cae despues de hoy + 5.
  v_rows := public.collections_report_rows(p_date_from := v_today + 5, p_date_to := v_today + 5)->'rows';
  SELECT string_agg(r->>'engagement_code' || '#' || (r->>'installment_number'), ',') INTO v_txt
    FROM jsonb_array_elements(v_rows) r WHERE r->>'engagement_code' LIKE 'CR-%';
  IF v_txt IS DISTINCT FROM 'CR-E1#1' THEN
    RAISE EXCEPTION 'TEST FAIL - el filtro de fechas trajo %', v_txt;
  END IF;
  RAISE NOTICE 'PASS - moneda, busqueda y fechas filtran igual que la pantalla';

  RAISE NOTICE 'COLLECTIONS REPORT: ALL CHECKS PASSED';
END;
$$;

ROLLBACK;
