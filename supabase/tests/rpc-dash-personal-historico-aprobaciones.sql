-- Transactional tests for public.personal_history() and public.personal_approval_summary()
-- (bugs/EMS/dashboard/personal/plan_v2.md §9.1, casos HA-01 a HA-14).
--
-- DONDE CORRE: via supabase/tests/local/run-rls-tests.sh, sobre la base scratch local con
-- 20261227120000_dash_personal_horas_fondos_historico.sql aplicada DOS veces. Una sola
-- transacción que SIEMPRE termina en ROLLBACK, marcador final
-- 'PERSONAL HISTORY AND APPROVALS RPC: ALL CHECKS PASSED'.
--
-- Ids con prefijo 902271. Los fixtures se siembran con session_replication_role = replica.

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
CREATE FUNCTION pg_temp.st(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('50902271', n) $$;
CREATE FUNCTION pg_temp.en(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('70902271', n) $$;
CREATE FUNCTION pg_temp.wo(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('d0902271', n) $$;
CREATE FUNCTION pg_temp.fr(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('f3902271', n) $$;
CREATE FUNCTION pg_temp.fre(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('f2902271', n) $$;

CREATE FUNCTION pg_temp.chk(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: %', p_msg;
  END IF;
END $$;
CREATE FUNCTION pg_temp.as_user(p_n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', 'a0902271-0000-4000-8000-' || lpad(p_n::text, 12, '0'), 'role', 'authenticated')::text, true)
$$;
CREATE FUNCTION pg_temp.hist(p_user integer, p_s date, p_e date) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_user(p_user);
  RETURN public.personal_history(p_s, p_e);
END $$;
CREATE FUNCTION pg_temp.summary(p_user integer) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_user(p_user);
  RETURN public.personal_approval_summary();
END $$;
CREATE FUNCTION pg_temp.has_eng(v jsonb, p_eng integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'engagements') x WHERE (x->>'engagement_id')::uuid = pg_temp.en(p_eng))
$$;
CREATE FUNCTION pg_temp.eng_hours(v jsonb, p_eng integer) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM((x->>'hours')::numeric), 0) FROM jsonb_array_elements(v->'hours') x
   WHERE (x->>'engagement_id')::uuid = pg_temp.en(p_eng)
$$;
CREATE FUNCTION pg_temp.fre_ids(v jsonb) RETURNS integer[] LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(right(x->>'fre_id', 12)::integer ORDER BY right(x->>'fre_id', 12)::integer), '{}')
    FROM jsonb_array_elements(v->'expenses') x
$$;

-- ── Fixture ──────────────────────────────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;

INSERT INTO public.society (society_id, name) VALUES (pg_temp.id('50c02271', 2), 'Sociedad Ajena 902271');
INSERT INTO public.clients (client_id, client_legal_name, tax_id, short_name) VALUES
  (pg_temp.id('60902271', 1), 'Cliente Legal 902271 S.A.', 'NIT-902271-1', 'Corto902271');
INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id)
SELECT pg_temp.id('ac902271', n), 'PH' || n, 'Actividad ' || n || ' 902271', (SELECT practica_id FROM public.practicas WHERE code = 1)
FROM generate_series(1, 2) n;

-- Usuarios: 1 sujeto del histórico · 2 Gerente M · 3 otro Gerente O · 4 sin permiso · 5 admin ·
-- 6 Aprobador no Cliente (senior) · 7 senior_partner · 8 Gerente de Contabilidad · 9 sin ficha.
-- Personas sin usuario: 11..15 (boletas y solicitudes de terceros).
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
SELECT pg_temp.id('a0902271', n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'personal-hist-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
FROM generate_series(1, 9) n;
INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, short_name, is_active, practica_id, society_id)
SELECT pg_temp.st(n), CASE WHEN n <= 8 THEN pg_temp.id('a0902271', n) END, '902271', 'P' || n, '902271-' || n, true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Harness Test Society')
FROM unnest(ARRAY[1,2,3,4,5,6,7,8,11,12,13,14,15]) n;

INSERT INTO public.authorization_roles (role_key, label_key, display_order, is_system, legacy_app_role)
VALUES ('personal_hist_denied', 'authz.role.personal_hist_denied', 997, false, 'staff');
INSERT INTO public.user_roles (user_id, role_key)
SELECT pg_temp.id('a0902271', v.n), v.r
FROM (VALUES (1, 'assistant'), (2, 'manager'), (3, 'manager'), (4, 'personal_hist_denied'), (5, 'admin'),
             (6, 'senior'), (7, 'senior_partner'), (8, 'accounting_manager'), (9, 'assistant')) v(n, r)
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

-- Encargos: 1..5 histórico del sujeto · 21..23 Cliente para aprobaciones (M, M, O) · 24 no Cliente
-- del Aprobador 6 sin OT · 25 no Cliente del senior_partner · 26 y 27 OT de Contabilidad (propia / ajena).
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, status, fecha_cierre,
                                society_id, funcion, practica, work_order_required, manager_id, partner_id,
                                approval_required, engagement_state_override)
SELECT pg_temp.en(v.n), pg_temp.id('60902271', 1), 'E902271 ' || v.n, 'PH-' || lpad(v.n::text, 2, '0'), v.st,
       pg_temp.today() + 365,
       CASE WHEN v.n = 27 THEN pg_temp.id('50c02271', 2)
            ELSE (SELECT society_id FROM public.society WHERE name = 'Harness Test Society') END,
       v.funcion, 1, v.funcion = 1, CASE WHEN v.mgr IS NOT NULL THEN pg_temp.st(v.mgr) END, NULL, true, v.ovr
FROM (VALUES (1, 1, 2, 'completed', 7), (2, 1, 2, 'active', NULL), (3, 1, 2, 'active', NULL), (4, 1, 2, 'active', NULL),
             (5, 1, 2, 'active', NULL), (21, 1, 2, 'active', NULL), (22, 1, 2, 'active', NULL), (23, 1, 3, 'active', NULL),
             (24, 0, 6, 'active', NULL), (25, 0, 7, 'active', NULL), (26, 1, 8, 'active', NULL), (27, 1, 8, 'active', NULL))
     v(n, funcion, mgr, st, ovr);
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, approved_at)
SELECT pg_temp.wo(n), pg_temp.en(n), 'BOB', 'High', 'Approved', now()
FROM unnest(ARRAY[1,2,3,4,5,21,22,23,26,27]) n;

CREATE FUNCTION pg_temp.hrs(p_staff integer, p_eng integer, p_date date, p_h numeric,
                            p_line text DEFAULT NULL, p_submitted boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_week date := date_trunc('week', p_date)::date;
  v_period uuid;
BEGIN
  IF p_line IS NOT NULL THEN
    SELECT tp.period_id INTO v_period FROM public.timesheet_periods tp
     WHERE tp.staff_id = pg_temp.st(p_staff) AND tp.week_start_date = v_week;
    IF v_period IS NULL THEN
      INSERT INTO public.timesheet_periods (staff_id, week_start_date, week_number, year, submitted_at)
      VALUES (pg_temp.st(p_staff), v_week, 1, 2026, CASE WHEN p_submitted THEN now() END)
      RETURNING period_id INTO v_period;
    END IF;
    INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status)
    VALUES (v_period, pg_temp.en(p_eng), pg_temp.id('ac902271', 1), p_line);
  END IF;
  INSERT INTO public.time_entries (date_worked, hours_logged, staff_id, engagement_id, activity_id, period_id, is_forecast)
  VALUES (p_date, p_h, pg_temp.st(p_staff), pg_temp.en(p_eng), pg_temp.id('ac902271', 1), v_period, false);
END $$;

-- Histórico del sujeto.
SELECT pg_temp.hrs(1, 1, pg_temp.week(-60), 7);
SELECT pg_temp.hrs(1, 1, pg_temp.week(-2), 5);
SELECT pg_temp.hrs(1, 1, pg_temp.week(0), 3);
SELECT pg_temp.hrs(1, 1, pg_temp.week(1), 9);            -- posterior a W+6: fuera
SELECT pg_temp.hrs(1, 2, pg_temp.week(-20), 4);          -- sin actividad en el período
SELECT pg_temp.hrs(1, 5, DATE '2026-09-30', 2);          -- misma semana, dos meses
SELECT pg_temp.hrs(1, 5, DATE '2026-10-01', 6);
SELECT pg_temp.hrs(12, 1, pg_temp.week(-2), 8);          -- horas ajenas: nunca viajan

-- Solicitudes. 1 del sujeto (abierta) · 2 del sujeto (cerrada) · 3 ajena.
INSERT INTO public.fund_requests (fund_request_id, request_number, requester_staff_id, total_requested_amount,
                                  currency, status, expense_period_month)
VALUES (pg_temp.fr(1), 'PH-SF-1', pg_temp.st(1), 100, 'BOB', 'fondos_entregados', DATE '2026-09-01'),
       (pg_temp.fr(2), 'PH-SF-2', pg_temp.st(1), 100, 'BOB', 'cerrado', DATE '2026-09-01'),
       (pg_temp.fr(3), 'PH-SF-3', pg_temp.st(12), 100, 'BOB', 'fondos_entregados', DATE '2026-09-01');

-- Gastos. 20: solo gasto (encargo 3). 1..11 sobre el encargo 4, todos de septiembre 2026.
INSERT INTO public.fund_request_expenses (fre_id, fund_request_id, wo_id, expense_date, amount, currency, status, submitted_at)
VALUES
  (pg_temp.fre(20), pg_temp.fr(1), pg_temp.wo(3), pg_temp.week(-2) + 1, 11, 'BOB', 'aprobado_gerente', now()),
  (pg_temp.fre(1),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-28', 10, 'BOB', 'pendiente_aprobacion', TIMESTAMPTZ '2026-10-03 12:00-04'),
  (pg_temp.fre(2),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'observado', now()),
  (pg_temp.fre(3),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'rechazado', now()),
  (pg_temp.fre(4),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'aprobado_gerente', now()),
  (pg_temp.fre(5),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'USD', 'revisado_asistente', now()),
  (pg_temp.fre(6),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'borrador', NULL),
  (pg_temp.fre(7),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'vencido', NULL),  -- nunca enviado
  (pg_temp.fre(8),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'vencido', NULL),  -- pasó por observado
  (pg_temp.fre(9),  pg_temp.fr(1), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'vencido', now()),
  (pg_temp.fre(10), pg_temp.fr(2), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'revisado_asistente', now()),
  (pg_temp.fre(11), pg_temp.fr(3), pg_temp.wo(4), DATE '2026-09-10', 10, 'BOB', 'aprobado_gerente', now());
INSERT INTO public.fund_request_events (fund_request_id, entity, fre_id, action, from_status, to_status) VALUES
  (pg_temp.fr(1), 'expense', pg_temp.fre(1), 'expense_submitted', 'borrador', 'pendiente_aprobacion'),
  (pg_temp.fr(1), 'expense', pg_temp.fre(1), 'expense_observed', 'pendiente_aprobacion', 'observado'),
  (pg_temp.fr(1), 'expense', pg_temp.fre(1), 'expense_submitted', 'observado', 'pendiente_aprobacion'),
  (pg_temp.fr(1), 'expense', pg_temp.fre(7), 'expense_expired', 'borrador', 'vencido'),
  (pg_temp.fr(1), 'expense', pg_temp.fre(8), 'expense_expired', 'observado', 'vencido');

-- Aprobaciones de horas. M (2) decide 21 y 22; O (3) decide 23.
SELECT pg_temp.hrs(11, 21, pg_temp.week(-3), 4, 'pending');
SELECT pg_temp.hrs(11, 21, pg_temp.week(-2), 4, 'pending');   -- misma persona, 2 boletas
SELECT pg_temp.hrs(12, 21, pg_temp.week(-3), 4, 'pending');
SELECT pg_temp.hrs(12, 22, pg_temp.week(-3), 4, 'pending');
SELECT pg_temp.hrs(13, 23, pg_temp.week(-3), 4, 'pending');   -- la decide O
SELECT pg_temp.hrs(14, 21, pg_temp.week(-3), 4, 'pending', false);  -- boleta retirada
SELECT pg_temp.hrs(15, 21, pg_temp.week(-4), 4, 'approved');  -- ya decidida
-- No Cliente sin OT del Aprobador 6, y del senior_partner (incluida su propia boleta histórica).
SELECT pg_temp.hrs(11, 24, pg_temp.week(-5), 2, 'pending');
SELECT pg_temp.hrs(12, 24, pg_temp.week(-5), 2, 'pending');
SELECT pg_temp.hrs(7, 25, pg_temp.week(-5), 2, 'pending');
SELECT pg_temp.hrs(13, 25, pg_temp.week(-5), 2, 'pending');

-- Fondos por aprobar. 11: 2 OT de M pendientes · 12: fondos entregados, ventana abierta, 2 gastos ·
-- 13: la decide O · 14: plazo vencido con gasto pendiente · 15: mi OT ya aprobada, falta la de O.
INSERT INTO public.fund_requests (fund_request_id, request_number, requester_staff_id, total_requested_amount,
                                  currency, status, expense_period_month, disbursed_at)
VALUES
  (pg_temp.fr(11), 'PH-SF-11', pg_temp.st(11), 100, 'BOB', 'pendiente_aprobacion', date_trunc('month', pg_temp.today())::date, NULL),
  (pg_temp.fr(12), 'PH-SF-12', pg_temp.st(11), 100, 'BOB', 'fondos_entregados', date_trunc('month', pg_temp.today())::date, now()),
  (pg_temp.fr(13), 'PH-SF-13', pg_temp.st(13), 100, 'BOB', 'pendiente_aprobacion', date_trunc('month', pg_temp.today())::date, NULL),
  (pg_temp.fr(14), 'PH-SF-14', pg_temp.st(12), 100, 'BOB', 'fondos_entregados', (date_trunc('month', pg_temp.today()) - interval '3 month')::date, now()),
  (pg_temp.fr(15), 'PH-SF-15', pg_temp.st(14), 100, 'BOB', 'pendiente_aprobacion', date_trunc('month', pg_temp.today())::date, NULL),
  -- Contabilidad (8): una de su sociedad y una mixta.
  (pg_temp.fr(16), 'PH-SF-16', pg_temp.st(15), 100, 'BOB', 'pendiente_aprobacion', date_trunc('month', pg_temp.today())::date, NULL),
  (pg_temp.fr(17), 'PH-SF-17', pg_temp.st(14), 100, 'BOB', 'pendiente_aprobacion', date_trunc('month', pg_temp.today())::date, NULL);
INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, manager_staff_id, allocated_amount, approval_status) VALUES
  (pg_temp.fr(11), pg_temp.wo(21), pg_temp.st(2), 50, 'pendiente'),
  (pg_temp.fr(11), pg_temp.wo(22), pg_temp.st(2), 50, 'pendiente'),
  (pg_temp.fr(12), pg_temp.wo(21), pg_temp.st(2), 100, 'aprobado'),
  (pg_temp.fr(13), pg_temp.wo(23), pg_temp.st(3), 100, 'pendiente'),
  (pg_temp.fr(14), pg_temp.wo(21), pg_temp.st(2), 100, 'aprobado'),
  (pg_temp.fr(15), pg_temp.wo(21), pg_temp.st(2), 50, 'aprobado'),
  (pg_temp.fr(15), pg_temp.wo(23), pg_temp.st(3), 50, 'pendiente'),
  (pg_temp.fr(16), pg_temp.wo(26), pg_temp.st(8), 100, 'pendiente'),
  (pg_temp.fr(17), pg_temp.wo(26), pg_temp.st(8), 50, 'pendiente'),
  (pg_temp.fr(17), pg_temp.wo(27), pg_temp.st(8), 50, 'pendiente');
INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status) VALUES
  (pg_temp.fr(12), pg_temp.wo(21), pg_temp.today(), 5, 'BOB', 'pendiente_aprobacion'),
  (pg_temp.fr(12), pg_temp.wo(21), pg_temp.today(), 6, 'BOB', 'pendiente_aprobacion'),
  (pg_temp.fr(14), pg_temp.wo(21), pg_temp.today() - 90, 7, 'BOB', 'pendiente_aprobacion');

SET LOCAL session_replication_role = origin;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- HA-01: guardas y privilegios
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; v_msg text; f text; sql text;
BEGIN
  FOREACH sql IN ARRAY ARRAY['SELECT public.personal_history(current_date, current_date)',
                             'SELECT public.personal_approval_summary()'] LOOP
    PERFORM set_config('request.jwt.claims', '', true);
    BEGIN
      EXECUTE sql;
      RAISE EXCEPTION 'FAIL: sin sesión debía lanzar FORBIDDEN';
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      PERFORM pg_temp.chk(v_msg LIKE 'FORBIDDEN%', 'sin sesión: ' || v_msg);
    END;
    PERFORM pg_temp.as_user(4);
    BEGIN
      EXECUTE sql;
      RAISE EXCEPTION 'FAIL: sin permiso debía lanzar FORBIDDEN';
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      PERFORM pg_temp.chk(v_msg LIKE 'FORBIDDEN%', 'sin permiso: ' || v_msg);
    END;
  END LOOP;

  BEGIN
    PERFORM pg_temp.hist(1, pg_temp.today(), pg_temp.today() - 1);
    RAISE EXCEPTION 'FAIL: rango invertido';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    PERFORM pg_temp.chk(v_msg = 'INVALID_RANGE', 'rango: ' || v_msg);
  END;

  FOREACH f IN ARRAY ARRAY['public.personal_history(date,date)', 'public.personal_approval_summary()'] LOOP
    PERFORM pg_temp.chk(NOT has_function_privilege('anon', f, 'EXECUTE'), 'anon sin EXECUTE en ' || f);
    PERFORM pg_temp.chk(has_function_privilege('authenticated', f, 'EXECUTE'), 'authenticated con EXECUTE en ' || f);
  END LOOP;

  v := pg_temp.hist(9, pg_temp.today() - 30, pg_temp.today());
  PERFORM pg_temp.chk((v->'meta'->>'has_staff_record')::boolean = false AND v->'hours' = '[]'::jsonb, 'sin ficha (histórico)');
  v := pg_temp.summary(9);
  PERFORM pg_temp.chk((v->>'has_staff_record')::boolean = false AND (v->'timesheets'->>'people')::int = 0, 'sin ficha (resumen)');
  RAISE NOTICE 'OK HA-01';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- HA-02 y HA-03: el período elige encargos; el historial es completo
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.hist(1, pg_temp.week(-2), pg_temp.week(-2) + 6);
  PERFORM pg_temp.chk(pg_temp.has_eng(v, 1), 'encargo cerrado con actividad en el período');
  PERFORM pg_temp.chk(pg_temp.eng_hours(v, 1) = 15, 'anteriores y posteriores hasta W+6, solo propias: ' || pg_temp.eng_hours(v, 1));
  PERFORM pg_temp.chk(NOT pg_temp.has_eng(v, 2), 'sin actividad en el período no entra');
  PERFORM pg_temp.chk(pg_temp.has_eng(v, 3) AND pg_temp.eng_hours(v, 3) = 0 AND 20 = ANY (pg_temp.fre_ids(v)),
    'HA-03: encargo con gasto y sin horas propias');
  PERFORM pg_temp.chk((v->'engagements'->0->>'client_short_name') = 'Corto902271', 'nombre corto');
  PERFORM pg_temp.chk((SELECT bool_and(x->>'engagement_name' IS NOT DISTINCT FROM e.engagement_name)
                         FROM jsonb_array_elements(v->'engagements') x
                         JOIN public.engagements e ON e.engagement_id = (x->>'engagement_id')::uuid),
    'engagements trae el nombre del encargo');
  RAISE NOTICE 'OK HA-02/HA-03';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- HA-04 a HA-07: elegibilidad de gastos
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; o jsonb; v_ids integer[];
BEGIN
  v := pg_temp.hist(1, DATE '2026-09-01', DATE '2026-09-30');
  v_ids := pg_temp.fre_ids(v);
  PERFORM pg_temp.chk(1 = ANY (v_ids), 'HA-04: el gasto del 28/09 enviado el 03/10 es de septiembre');
  o := pg_temp.hist(1, DATE '2026-10-01', DATE '2026-10-31');
  PERFORM pg_temp.chk(NOT pg_temp.has_eng(o, 4), 'HA-04: octubre no lo selecciona');
  PERFORM pg_temp.chk(v_ids @> ARRAY[2, 3, 4, 5] AND NOT 6 = ANY (v_ids), 'HA-05: cinco estados enviados, sin borrador');
  PERFORM pg_temp.chk(NOT 7 = ANY (v_ids) AND v_ids @> ARRAY[8, 9], 'HA-06: vencido solo con evidencia de envío');
  PERFORM pg_temp.chk(10 = ANY (v_ids), 'HA-07: solicitud cerrada incluida');
  PERFORM pg_temp.chk((SELECT COUNT(*) FROM jsonb_array_elements(v->'expenses') x
                        WHERE (x->>'fre_id')::uuid = pg_temp.fre(1)) = 1, 'HA-07: reenviado, una sola fila');
  PERFORM pg_temp.chk(NOT 11 = ANY (v_ids), 'los gastos de otra persona no viajan');
  RAISE NOTICE 'OK HA-04..HA-07';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- HA-08: semana entre dos meses
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; v_by_week numeric; v_by_month numeric; v_rows integer;
BEGIN
  v := pg_temp.hist(1, DATE '2026-09-28', DATE '2026-10-04');
  SELECT SUM((x->>'hours')::numeric), COUNT(*) INTO v_by_week, v_rows FROM jsonb_array_elements(v->'hours') x
   WHERE (x->>'engagement_id')::uuid = pg_temp.en(5) AND x->>'week_start' = '2026-09-28';
  SELECT SUM((x->>'hours')::numeric) INTO v_by_month FROM jsonb_array_elements(v->'hours') x
   WHERE (x->>'engagement_id')::uuid = pg_temp.en(5) AND x->>'month_start' IN ('2026-09-01', '2026-10-01');
  PERFORM pg_temp.chk(v_rows = 2 AND v_by_week = 8 AND v_by_month = 8, 'semana = suma de sus dos meses');
  RAISE NOTICE 'OK HA-08';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- HA-09 a HA-14: contadores
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v jsonb; v_people integer; v_expenses integer;
BEGIN
  v := pg_temp.summary(2);
  PERFORM pg_temp.chk(v->'timesheets' = '{"work_orders": 2, "people": 2}'::jsonb, 'HA-09/HA-10 horas de M: ' || (v->'timesheets')::text);
  PERFORM pg_temp.chk(v->'funds' = '{"requests": 1, "expenses": 2, "requesters": 1}'::jsonb,
    'HA-09/HA-10/HA-13/HA-14 fondos de M: ' || (v->'funds')::text);
  RAISE NOTICE 'OK HA-09/HA-10/HA-14';

  v := pg_temp.summary(6);
  PERFORM pg_temp.chk(v->'timesheets' = '{"work_orders": 0, "people": 2}'::jsonb, 'HA-11 aprobador no Cliente: ' || (v->'timesheets')::text);
  RAISE NOTICE 'OK HA-11';

  v := pg_temp.summary(7);
  PERFORM pg_temp.chk((v->'timesheets'->>'people')::int = 1, 'HA-12 senior_partner sin su propia boleta: ' || (v->'timesheets')::text);
  -- El esperado del admin se calcula como dueño: cuenta todo lo pendiente de la base.
  SELECT COUNT(DISTINCT tp.staff_id) INTO v_people
    FROM public.timesheet_line_approvals tla JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
   WHERE tla.status = 'pending' AND tp.submitted_at IS NOT NULL;
  SELECT COUNT(*) INTO v_expenses FROM public.fund_request_expenses WHERE status = 'pendiente_aprobacion';
  v := pg_temp.summary(5);
  PERFORM pg_temp.chk((v->'timesheets'->>'people')::int = v_people, 'HA-12 admin, todas las horas: ' || v::text);
  PERFORM pg_temp.chk((v->'funds'->>'expenses')::int = v_expenses, 'HA-12 admin, todos los gastos: ' || v::text);
  PERFORM pg_temp.chk((v->'funds'->>'requests')::int = 0, 'las solicitudes solo las decide el gerente de la OT');
  RAISE NOTICE 'OK HA-12';

  v := pg_temp.summary(8);
  PERFORM pg_temp.chk((v->'funds'->>'requests')::int = 1, 'HA-13 alcance por sociedad: ' || (v->'funds')::text);
  RAISE NOTICE 'OK HA-13';
END $$;

DO $$
BEGIN
  RAISE NOTICE 'PERSONAL HISTORY AND APPROVALS RPC: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
