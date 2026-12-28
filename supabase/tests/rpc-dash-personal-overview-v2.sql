-- Transactional tests for public.personal_overview_v2() (bugs/EMS/dashboard/personal/plan_v2.md
-- §9.1, casos V2-01 a V2-11).
--
-- DONDE CORRE: via supabase/tests/local/run-rls-tests.sh, sobre la base scratch local con
-- 20261227120000_dash_personal_horas_fondos_historico.sql aplicada DOS veces. Una sola
-- transacción que SIEMPRE termina en ROLLBACK, un NOTICE por bloque que pasa, marcador final
-- 'PERSONAL OVERVIEW V2 RPC: ALL CHECKS PASSED'.
--
-- Ids con prefijo 902270. Los fixtures se siembran con session_replication_role = replica (sin
-- triggers de negocio ni comprobación de FK) para poder construir estados que la aplicación
-- alcanza por varios pasos; las aserciones corren ya con 'origin'.

BEGIN;

CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'America/La_Paz')::date
$$;
CREATE FUNCTION pg_temp.week(n integer) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (date_trunc('week', pg_temp.today())::date) + (n * 7)
$$;
CREATE FUNCTION pg_temp.id(p text, n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT (p || '-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.st(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('50902270', n) $$;
CREATE FUNCTION pg_temp.en(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('70902270', n) $$;
CREATE FUNCTION pg_temp.ct(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('c0902270', n) $$;
CREATE FUNCTION pg_temp.ac(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('ac902270', n) $$;
CREATE FUNCTION pg_temp.wo(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('d0902270', n) $$;
CREATE FUNCTION pg_temp.fr(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('f3902270', n) $$;

CREATE FUNCTION pg_temp.chk(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: %', p_msg;
  END IF;
END $$;
CREATE FUNCTION pg_temp.as_user(p_n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', 'a0902270-0000-4000-8000-' || lpad(p_n::text, 12, '0'), 'role', 'authenticated')::text, true)
$$;
CREATE FUNCTION pg_temp.ov(p_user integer, p_s date DEFAULT NULL, p_e date DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_user(p_user);
  RETURN public.personal_overview_v2(COALESCE(p_s, pg_temp.week(-4)), COALESCE(p_e, pg_temp.week(0) + 6));
END $$;
-- Encargo asignado del payload (NULL si no viaja).
CREATE FUNCTION pg_temp.asg(v jsonb, p_eng integer) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT x FROM jsonb_array_elements(v->'assigned_engagements') x WHERE (x->>'engagement_id')::uuid = pg_temp.en(p_eng)
$$;

-- ── Fixture ──────────────────────────────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;

INSERT INTO public.society (society_id, name) VALUES (pg_temp.id('50c02270', 2), 'Sociedad Ajena 902270');
INSERT INTO public.clients (client_id, client_legal_name, tax_id, short_name) VALUES
  (pg_temp.id('60902270', 1), 'Cliente Legal 902270 S.A.', 'NIT-902270-1', 'Corto902270'),
  (pg_temp.id('60902270', 2), 'Cliente Sin Corto 902270', 'NIT-902270-2', NULL);

INSERT INTO public.categories (category_id, category_name, practica_id, display_order, default_role_key,
                               rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd)
SELECT pg_temp.ct(v.n), v.nm, (SELECT practica_id FROM public.practicas WHERE code = 1), v.n, v.rk, 100, 100, 10, 10
FROM (VALUES (1, 'Socio', NULL), (2, 'Asistente', NULL), (3, 'SQR', 'sqr'), (4, 'Senior', NULL)) v(n, nm, rk);

INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id)
SELECT pg_temp.ac(n), 'PV' || n, 'Actividad ' || n || ' 902270', (SELECT practica_id FROM public.practicas WHERE code = 1)
FROM generate_series(1, 6) n;

-- Usuarios: 1 sujeto (assistant), 2 y 3 participantes, 4 sin permiso, 5 admin, 6 Contabilidad,
-- 7 sin ficha.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
SELECT pg_temp.id('a0902270', n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'personal-v2-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
FROM generate_series(1, 7) n;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, short_name, is_active, practica_id, society_id, category_id)
SELECT pg_temp.st(n), pg_temp.id('a0902270', n), '902270', 'P' || n, '902270-' || n, true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
       pg_temp.ct(2)
FROM generate_series(1, 6) n;

INSERT INTO public.authorization_roles (role_key, label_key, display_order, is_system, legacy_app_role)
VALUES ('personal_v2_denied', 'authz.role.personal_v2_denied', 998, false, 'staff');
INSERT INTO public.user_roles (user_id, role_key) VALUES
  (pg_temp.id('a0902270', 1), 'assistant'),
  (pg_temp.id('a0902270', 2), 'assistant'),
  (pg_temp.id('a0902270', 3), 'assistant'),
  (pg_temp.id('a0902270', 4), 'personal_v2_denied'),
  (pg_temp.id('a0902270', 5), 'admin'),
  (pg_temp.id('a0902270', 6), 'accounting_analyst'),
  (pg_temp.id('a0902270', 7), 'assistant')
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

-- Encargos. n | funcion | WO ('ok' Approved, 'emg' Emergency_Approved, 'draft', NULL sin OT) | status | end_date
CREATE TEMP TABLE fx_eng (n integer, funcion integer, wo text, st text, end_off integer, client integer) ON COMMIT DROP;
INSERT INTO fx_eng VALUES
  (1,  1, 'ok',    'active',   60, 1),   -- reparto de 100 h entre 3
  (2,  1, 'ok',    'active',   61, 1),   -- sujeto es SQR
  (3,  1, 'ok',    'active',   62, 1),   -- sujeto es socio con presupuesto en Socio
  (4,  1, NULL,    'active',   63, 2),   -- sin presupuesto
  (5,  1, 'ok',    'active',   64, 1),   -- presupuesto, sujeto sin participación
  (6,  1, 'ok',    'active',   65, 1),   -- categoría con 0 h
  (7,  1, 'emg',   'active',   66, 1),   -- estado efectivo 5, asignación futura
  (8,  0, NULL,    'active',   67, 2),   -- administrativo sin OT
  (9,  1, 'ok',    'active',  -10, 1),   -- fecha fin pasada: sigue elegible
  (10, 1, 'ok',    'active',   68, 1),   -- asignación terminada
  (11, 1, 'ok',    'active',   69, 1),   -- asignación cancelada
  (12, 1, 'ok',    'active',   70, 1),   -- asignación eliminada
  (13, 1, 'draft', 'active',   71, 1),   -- no aprobado
  (14, 1, 'ok',    'completed', 72, 1),  -- no activo
  (20, 1, 'ok',    'active',   90, 1),   -- OT de la sociedad propia (fondos)
  (21, 1, 'ok',    'active',   90, 1);   -- OT de otra sociedad (fondos)

INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, status, fecha_cierre,
                                society_id, funcion, practica, work_order_required, partner_approval_status,
                                start_date, end_date, partner_id, sqr_id, manager_id)
SELECT pg_temp.en(f.n), pg_temp.id('60902270', f.client), 'E902270 ' || f.n, 'PV2-' || lpad(f.n::text, 2, '0'),
       f.st, pg_temp.today() + 365,
       CASE WHEN f.n = 21 THEN pg_temp.id('50c02270', 2)
            ELSE (SELECT society_id FROM public.society WHERE name = 'Harness Test Society') END,
       f.funcion, 1, f.wo IS NOT NULL, CASE WHEN f.funcion <> 1 THEN 'approved' END,
       pg_temp.week(-60), pg_temp.today() + f.end_off,
       CASE WHEN f.n = 3 THEN pg_temp.st(1) END,
       CASE WHEN f.n = 2 THEN pg_temp.st(1) END,
       pg_temp.st(2)
FROM fx_eng f;

INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, approved_at, risk_status)
SELECT pg_temp.wo(f.n), pg_temp.en(f.n), 'BOB', 'High',
       CASE WHEN f.wo = 'draft' THEN 'Draft' ELSE 'Approved' END,
       CASE WHEN f.wo <> 'draft' THEN now() END,
       CASE WHEN f.wo = 'emg' THEN 'Emergency_Approved' ELSE 'Pending' END
FROM fx_eng f WHERE f.wo IS NOT NULL;

-- Presupuesto vigente (matriz aprobada + líneas): E1 100 h Asistente · E2 40 h SQR ·
-- E3 30 h Socio · E5 50 h Asistente · E6 0 h Asistente.
INSERT INTO public.activity_worksheets (id, engagement_id, wo_id, version, status)
SELECT pg_temp.id('a3902270', n), pg_temp.en(n), pg_temp.wo(n), 1, 'approved' FROM unnest(ARRAY[1,2,3,5,6]) n;
INSERT INTO public.wo_budget_lines (wo_id, category_id, budgeted_hours, standard_rate) VALUES
  (pg_temp.wo(1), pg_temp.ct(2), 100, 100),
  (pg_temp.wo(2), pg_temp.ct(3), 40, 100),
  (pg_temp.wo(3), pg_temp.ct(1), 30, 100),
  (pg_temp.wo(5), pg_temp.ct(2), 50, 100),
  (pg_temp.wo(6), pg_temp.ct(2), 0, 100);

-- Asignaciones del sujeto. n encargo | inicio | fin | estado | eliminada
CREATE FUNCTION pg_temp.assign(p_eng integer, p_from date, p_to date, p_status text DEFAULT 'CONFIRMED',
                               p_deleted boolean DEFAULT false, p_staff integer DEFAULT 1) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, start_date, end_date, hours_per_week,
                                             allocation_percent, status, category_id, deleted_at)
  VALUES (pg_temp.en(p_eng), pg_temp.st(p_staff), p_from, p_to, 10, 100, p_status, pg_temp.ct(2),
          CASE WHEN p_deleted THEN now() END)
$$;
SELECT pg_temp.assign(n, pg_temp.week(-6), pg_temp.week(8)) FROM unnest(ARRAY[1,2,3,4,5,6,8,9,13,14]) n;
SELECT pg_temp.assign(1, pg_temp.week(-2), pg_temp.week(2));                      -- duplicada
SELECT pg_temp.assign(7, pg_temp.week(6), pg_temp.week(9));                       -- futura
SELECT pg_temp.assign(10, pg_temp.week(-6), pg_temp.today() - 1);                 -- terminada
SELECT pg_temp.assign(11, pg_temp.week(-6), pg_temp.week(8), 'CANCELLED');
SELECT pg_temp.assign(12, pg_temp.week(-6), pg_temp.week(8), 'CONFIRMED', true);

-- Horas. p_state: saved | pending | approved | rejected | noline | forecast | saved_nullfc
CREATE TEMP TABLE fx_line (period_id uuid, engagement_id uuid, activity_id uuid, state text) ON COMMIT DROP;
CREATE FUNCTION pg_temp.hrs(p_staff integer, p_eng integer, p_act integer, p_date date, p_h numeric, p_state text,
                            p_split integer DEFAULT 1) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_week date := date_trunc('week', p_date)::date;
  v_period uuid;
BEGIN
  IF p_state IN ('pending', 'approved', 'rejected', 'noline') THEN
    SELECT tp.period_id INTO v_period FROM public.timesheet_periods tp
     WHERE tp.staff_id = pg_temp.st(p_staff) AND tp.week_start_date = v_week;
    IF v_period IS NULL THEN
      INSERT INTO public.timesheet_periods (staff_id, week_start_date, week_number, year, submitted_at)
      VALUES (pg_temp.st(p_staff), v_week, 1, 2026, now()) RETURNING period_id INTO v_period;
    END IF;
  END IF;
  INSERT INTO public.time_entries (date_worked, hours_logged, staff_id, engagement_id, activity_id, period_id,
                                   is_forecast, etl_split_index)
  VALUES (p_date, p_h, pg_temp.st(p_staff), pg_temp.en(p_eng), pg_temp.ac(p_act), v_period,
          CASE p_state WHEN 'forecast' THEN true WHEN 'saved_nullfc' THEN NULL ELSE false END, p_split);
  IF p_state IN ('pending', 'approved', 'rejected') THEN
    INSERT INTO fx_line VALUES (v_period, pg_temp.en(p_eng), pg_temp.ac(p_act), p_state);
  END IF;
END $$;

-- Semana actual del sujeto: 8 h administrativas (E8, sin período) + 32 h de cliente repartidas
-- entre los cinco estados (approved 10, pending 8, rejected 6, noline 3, saved 5).
SELECT pg_temp.hrs(1, 8, 1, pg_temp.week(0), 8, 'saved_nullfc');
SELECT pg_temp.hrs(1, 1, 1, pg_temp.week(0), 10, 'approved');
SELECT pg_temp.hrs(1, 1, 2, pg_temp.week(0), 8, 'pending');
SELECT pg_temp.hrs(1, 1, 3, pg_temp.week(0), 6, 'rejected');
SELECT pg_temp.hrs(1, 1, 4, pg_temp.week(0), 3, 'noline');
-- "saved" en la semana actual: sin período, dos segmentos ETL de la misma clave.
SELECT pg_temp.hrs(1, 1, 5, pg_temp.week(0), 2, 'saved', 1);
SELECT pg_temp.hrs(1, 1, 5, pg_temp.week(0), 3, 'saved', 2);
SELECT pg_temp.hrs(1, 1, 6, pg_temp.week(0), 40, 'forecast');
-- Semana -3 (primera de la gráfica) y -4 (fuera).
SELECT pg_temp.hrs(1, 1, 1, pg_temp.week(-3), 7, 'approved');
SELECT pg_temp.hrs(1, 1, 1, pg_temp.week(-4), 9, 'approved');
-- Participantes del reparto de E1 (3 personas), socio/SQR y E5 sin participación del sujeto.
SELECT pg_temp.hrs(2, 1, 1, pg_temp.week(-1), 5, 'approved');
SELECT pg_temp.hrs(3, 1, 1, pg_temp.week(-1), 5, 'pending');
SELECT pg_temp.hrs(1, 2, 1, pg_temp.week(-1), 4, 'approved');
SELECT pg_temp.hrs(1, 3, 1, pg_temp.week(-1), 6, 'approved');
SELECT pg_temp.hrs(2, 5, 1, pg_temp.week(-1), 6, 'approved');
SELECT pg_temp.hrs(1, 6, 1, pg_temp.week(-1), 2, 'approved');
SELECT pg_temp.hrs(1, 4, 1, pg_temp.week(-1), 2, 'approved');

INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status, approved_at)
SELECT DISTINCT period_id, engagement_id, activity_id, state, CASE WHEN state = 'approved' THEN now() END FROM fx_line;

-- Fondos del sujeto: 1 elegible · 2 plazo vencido · 3 sin desembolso · 4 con lote pendiente.
INSERT INTO public.fund_requests (fund_request_id, request_number, requester_staff_id, total_requested_amount,
                                  currency, status, expense_period_month, submitted_at, total_disbursed_amount, disbursed_at)
VALUES
  (pg_temp.fr(1), 'PV2-SF-1', pg_temp.st(1), 100, 'BOB', 'fondos_entregados', date_trunc('month', pg_temp.today())::date, now(), 100, now()),
  (pg_temp.fr(2), 'PV2-SF-2', pg_temp.st(1), 100, 'BOB', 'fondos_entregados', (date_trunc('month', pg_temp.today()) - interval '3 month')::date, now(), 100, now()),
  (pg_temp.fr(3), 'PV2-SF-3', pg_temp.st(1), 100, 'BOB', 'fondos_entregados', date_trunc('month', pg_temp.today())::date, now(), 0, NULL),
  (pg_temp.fr(4), 'PV2-SF-4', pg_temp.st(1), 100, 'BOB', 'fondos_entregados', date_trunc('month', pg_temp.today())::date, now(), 100, now()),
  -- Contabilidad (usuario 6): una solicitud de su sociedad y otra mixta.
  (pg_temp.fr(5), 'PV2-SF-5', pg_temp.st(6), 100, 'BOB', 'pendiente_aprobacion', date_trunc('month', pg_temp.today())::date, now(), 0, NULL),
  (pg_temp.fr(6), 'PV2-SF-6', pg_temp.st(6), 200, 'BOB', 'pendiente_aprobacion', date_trunc('month', pg_temp.today())::date, now(), 0, NULL);
INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, manager_staff_id, allocated_amount, approval_status)
SELECT pg_temp.fr(n), pg_temp.wo(20), pg_temp.st(2), 100, 'aprobado' FROM generate_series(1, 6) n;
INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, manager_staff_id, allocated_amount, approval_status)
VALUES (pg_temp.fr(6), pg_temp.wo(21), pg_temp.st(2), 100, 'pendiente');
INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status, description)
VALUES
  (pg_temp.fr(1), pg_temp.wo(20), pg_temp.today(), 30, 'BOB', 'aprobado_gerente', 'ok'),
  (pg_temp.fr(4), pg_temp.wo(20), pg_temp.today(), 30, 'BOB', 'pendiente_aprobacion', 'lote');

SET LOCAL session_replication_role = origin;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-01: guardas, privilegios, sin ficha y aislamiento
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; v_msg text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    PERFORM public.personal_overview_v2(pg_temp.today(), pg_temp.today());
    RAISE EXCEPTION 'FAIL: sin sesión debía lanzar FORBIDDEN';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    PERFORM pg_temp.chk(v_msg LIKE 'FORBIDDEN%', 'sin sesión: ' || v_msg);
  END;

  PERFORM pg_temp.as_user(4);
  BEGIN
    PERFORM public.personal_overview_v2(pg_temp.today(), pg_temp.today());
    RAISE EXCEPTION 'FAIL: sin permiso debía lanzar FORBIDDEN';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    PERFORM pg_temp.chk(v_msg LIKE 'FORBIDDEN%', 'sin permiso: ' || v_msg);
  END;

  PERFORM pg_temp.as_user(1);
  BEGIN
    PERFORM public.personal_overview_v2(pg_temp.today(), pg_temp.today() - 1);
    RAISE EXCEPTION 'FAIL: rango invertido debía lanzar INVALID_RANGE';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    PERFORM pg_temp.chk(v_msg = 'INVALID_RANGE', 'rango: ' || v_msg);
  END;

  v := pg_temp.ov(7);
  PERFORM pg_temp.chk((v->'meta'->>'has_staff_record')::boolean = false
    AND jsonb_array_length(v->'assigned_engagements') = 0 AND jsonb_array_length(v->'hours_chart_weeks') = 0,
    'sin ficha debía devolver el estado vacío');

  v := pg_temp.ov(5);
  PERFORM pg_temp.chk(jsonb_array_length(v->'assigned_engagements') = 0 AND jsonb_array_length(v->'fund_requests') = 0
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'hours_chart_weeks') w WHERE jsonb_array_length(w->'items') > 0),
    'un admin no ve datos ajenos');

  PERFORM pg_temp.chk(NOT has_function_privilege('anon', 'public.personal_overview_v2(date,date)', 'EXECUTE'), 'anon sin EXECUTE');
  PERFORM pg_temp.chk(has_function_privilege('authenticated', 'public.personal_overview_v2(date,date)', 'EXECUTE'), 'authenticated con EXECUTE');
  PERFORM pg_temp.chk(NOT has_function_privilege('authenticated', 'dashboard_internal.staff_engagement_reference(uuid,uuid[])', 'EXECUTE'),
    'la función interna no se expone');
  RAISE NOTICE 'OK V2-01';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-02 y V2-03: gráfica
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; w0 jsonb; v_total numeric;
BEGIN
  v := pg_temp.ov(1);
  PERFORM pg_temp.chk(jsonb_array_length(v->'hours_chart_weeks') = 4, '4 semanas');
  PERFORM pg_temp.chk((v->'hours_chart_weeks'->0->>'week_start')::date = pg_temp.week(-3)
    AND (v->'hours_chart_weeks'->3->>'week_start')::date = pg_temp.week(0), 'orden ascendente, actual a la derecha');
  w0 := v->'hours_chart_weeks'->3;
  SELECT SUM((i->>'hours')::numeric) INTO v_total FROM jsonb_array_elements(w0->'items') i;
  PERFORM pg_temp.chk(v_total = 40, 'la semana actual suma 40 (8 adm + 32 cliente, sin proyección): ' || v_total);
  PERFORM pg_temp.chk((SELECT SUM((i->>'hours')::numeric) FROM jsonb_array_elements(w0->'items') i
                        WHERE (i->>'function_code')::int = 0) = 8, '8 h administrativas (is_forecast NULL cuenta)');
  PERFORM pg_temp.chk((SELECT jsonb_object_agg(i->>'bucket', (i->>'hours')::numeric)
                         FROM jsonb_array_elements(w0->'items') i WHERE (i->>'engagement_id')::uuid = pg_temp.en(1))
                      = '{"approved": 10, "pending": 8, "rejected": 6, "no_line": 3, "saved": 5}'::jsonb,
    'los cinco estados; los dos segmentos ETL suman 5');
  PERFORM pg_temp.chk((SELECT SUM((i->>'hours')::numeric) FROM jsonb_array_elements(v->'hours_chart_weeks'->0->'items') i) = 7,
    'la semana -3 suma 7 y la -4 queda fuera');
  PERFORM pg_temp.chk((SELECT i->>'client_short_name' FROM jsonb_array_elements(w0->'items') i
                        WHERE (i->>'engagement_id')::uuid = pg_temp.en(1) LIMIT 1) = 'Corto902270', 'nombre corto del cliente');
  RAISE NOTICE 'OK V2-02/V2-03';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-04: encargos elegibles
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; v_codes text;
BEGIN
  v := pg_temp.ov(1);
  SELECT string_agg(x->>'engagement_code', ',' ORDER BY x->>'engagement_code') INTO v_codes
    FROM jsonb_array_elements(v->'assigned_engagements') x;
  PERFORM pg_temp.chk(v_codes = 'PV2-01,PV2-02,PV2-03,PV2-04,PV2-05,PV2-06,PV2-07,PV2-08,PV2-09',
    'elegibles (una fila por encargo): ' || v_codes);
  PERFORM pg_temp.chk((v->'assigned_engagements'->0->>'engagement_code') = 'PV2-09', 'orden por fecha fin del encargo');
  PERFORM pg_temp.chk((pg_temp.asg(v, 9)->>'end_date')::date = pg_temp.today() - 10, 'fecha fin del ENCARGO, no de la asignación');
  PERFORM pg_temp.chk(pg_temp.asg(v, 4)->>'client_short_name' IS NULL
    AND pg_temp.asg(v, 4)->>'client_legal_name' = 'Cliente Sin Corto 902270', 'sin nombre corto viaja el legal');
  -- engagement_name en los encargos asignados y en la gráfica (E8 es administrativo).
  PERFORM pg_temp.chk(pg_temp.asg(v, 8)->>'engagement_name' = 'E902270 8'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'assigned_engagements') x
                     JOIN public.engagements e ON e.engagement_id = (x->>'engagement_id')::uuid
                    WHERE x->>'engagement_name' IS DISTINCT FROM e.engagement_name),
    'assigned_engagements trae el nombre del encargo');
  PERFORM pg_temp.chk((SELECT bool_and(i->>'engagement_name' IS NOT DISTINCT FROM e.engagement_name)
                              AND bool_or((i->>'engagement_id')::uuid = pg_temp.en(8))
                         FROM jsonb_array_elements(v->'hours_chart_weeks') w
                         CROSS JOIN LATERAL jsonb_array_elements(w->'items') i
                         JOIN public.engagements e ON e.engagement_id = (i->>'engagement_id')::uuid),
    'los items de la gráfica traen el nombre del encargo, incluido el administrativo');
  RAISE NOTICE 'OK V2-04';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-05: paridad con Encargo -> Staffing (engagement_overview, encargo completo)
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; o jsonb; p jsonb; a jsonb; n integer;
BEGIN
  v := pg_temp.ov(1);
  FOREACH n IN ARRAY ARRAY[1, 2, 3, 6] LOOP
    PERFORM pg_temp.as_user(5);
    o := public.engagement_overview(pg_temp.en(n), NULL, NULL);
    SELECT x INTO p FROM jsonb_array_elements(o->'detail'->'staffing'->'people') x
     WHERE (x->>'staff_id')::uuid = pg_temp.st(1);
    a := pg_temp.asg(v, n);
    PERFORM pg_temp.chk(p IS NOT NULL, 'Staffing debía listar al sujeto en el encargo ' || n);
    PERFORM pg_temp.chk((a->>'executed_hours')::numeric = (p->>'approved')::numeric + (p->>'pending')::numeric,
      format('ejecutadas E%s: personal %s vs staffing %s', n, a->>'executed_hours', p));
    PERFORM pg_temp.chk((a->>'reference_hours')::numeric IS NOT DISTINCT FROM
      CASE WHEN (p->>'has_budget')::boolean THEN (p->>'reference_hours')::numeric END,
      format('referencia E%s: personal %s vs staffing %s', n, a->>'reference_hours', p));
  END LOOP;
  PERFORM pg_temp.chk((pg_temp.asg(v, 1)->>'reference_hours')::numeric = 33.34, '100 h entre 3: primera por staff_id recibe 33.34');
  PERFORM pg_temp.chk((pg_temp.asg(v, 2)->>'reference_hours')::numeric = 40, 'SQR usa el presupuesto SQR');
  PERFORM pg_temp.chk((pg_temp.asg(v, 3)->>'reference_hours')::numeric = 30, 'socio usa el presupuesto de Socio');
  RAISE NOTICE 'OK V2-05';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-06: referencia ausente
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(1);
  PERFORM pg_temp.chk(pg_temp.asg(v, 4)->>'reference_hours' IS NULL, 'sin presupuesto');
  PERFORM pg_temp.chk((pg_temp.asg(v, 4)->>'executed_hours')::numeric = 2, 'sin presupuesto sí tiene ejecutadas');
  PERFORM pg_temp.chk(pg_temp.asg(v, 5)->>'reference_hours' IS NULL
    AND (pg_temp.asg(v, 5)->>'executed_hours')::numeric = 0, 'sin participación: referencia NULL y 0 ejecutadas');
  PERFORM pg_temp.chk(pg_temp.asg(v, 6)->>'reference_hours' IS NULL, 'categoría con 0 h');
  RAISE NOTICE 'OK V2-06';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-07 y V2-08: el período solo cambia period_compliance_weeks
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE a jsonb; b jsonb; k text; v_start date := pg_temp.week(-52) + 2;
BEGIN
  a := pg_temp.ov(1, pg_temp.week(-4), pg_temp.week(0) + 6);
  b := pg_temp.ov(1, pg_temp.week(-30), pg_temp.week(-20) + 6);
  FOREACH k IN ARRAY ARRAY['compliance_weeks', 'assignments', 'assigned_engagements', 'fund_requests', 'hours_chart_weeks'] LOOP
    PERFORM pg_temp.chk(a->k = b->k, k || ' no debía cambiar con el período');
  END LOOP;
  PERFORM pg_temp.chk(jsonb_array_length(a->'compliance_weeks') = 12, '12 semanas operativas');
  PERFORM pg_temp.chk(jsonb_array_length(b->'period_compliance_weeks') = 11
    AND (b->'period_compliance_weeks'->0->>'week_start')::date = pg_temp.week(-30), 'semanas del período');

  b := pg_temp.ov(1, v_start, pg_temp.week(0) + 6);
  PERFORM pg_temp.chk(jsonb_array_length(b->'period_compliance_weeks') = 53
    AND (b->'period_compliance_weeks'->0->>'week_start')::date = pg_temp.week(-52),
    'un año completo incluye la primera semana parcial');
  RAISE NOTICE 'OK V2-07/V2-08';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-09: paridad con personal_overview() en lo que no cambia
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE a jsonb; b jsonb; v_funds jsonb;
BEGIN
  PERFORM pg_temp.as_user(1);
  a := public.personal_overview(pg_temp.week(-4), pg_temp.week(0) + 6);
  b := pg_temp.ov(1);
  PERFORM pg_temp.chk(a->'compliance_weeks' = b->'compliance_weeks', 'compliance_weeks iguales');
  PERFORM pg_temp.chk(a->'assignments' = b->'assignments', 'assignments iguales');
  SELECT jsonb_agg(x - 'can_add_expenses' ORDER BY ord) INTO v_funds
    FROM jsonb_array_elements(b->'fund_requests') WITH ORDINALITY t(x, ord);
  PERFORM pg_temp.chk(a->'fund_requests' = v_funds, 'fund_requests iguales salvo can_add_expenses');
  RAISE NOTICE 'OK V2-09';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- V2-10 y V2-11: fondos
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; v_flags jsonb;
BEGIN
  v := pg_temp.ov(1);
  SELECT jsonb_object_agg(x->>'request_number', (x->>'can_add_expenses')::boolean) INTO v_flags
    FROM jsonb_array_elements(v->'fund_requests') x;
  PERFORM pg_temp.chk(v_flags = '{"PV2-SF-1": true, "PV2-SF-2": false, "PV2-SF-3": false, "PV2-SF-4": false}'::jsonb,
    'can_add_expenses: ' || v_flags::text);
  RAISE NOTICE 'OK V2-10';

  v := pg_temp.ov(6);
  PERFORM pg_temp.chk((SELECT string_agg(x->>'request_number', ',') FROM jsonb_array_elements(v->'fund_requests') x) = 'PV2-SF-5',
    'Contabilidad no ve la solicitud con una OT de otra sociedad: ' || (v->'fund_requests')::text);
  RAISE NOTICE 'OK V2-11';
END $$;

DO $$
BEGIN
  RAISE NOTICE 'PERSONAL OVERVIEW V2 RPC: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
