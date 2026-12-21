-- Transactional tests for 261215-horas_usadas -- una sola definición de «horas ejecutadas»
-- (bugs/EMS_implementado/dashboard/261215-horas_usadas/plan_v2.md §9, casos S1-S22; S23 = engagement_hours_export).
--
-- DONDE CORRE: via supabase/tests/local/run-rls-tests.sh, sobre la base scratch local con
-- 20261215120000_261215-horas_usadas_ejecucion_horas.sql aplicada DOS veces. Misma convención
-- que rpc-dash-encargo-engagement-overview.sql: una sola transacción que SIEMPRE termina en
-- ROLLBACK, un NOTICE por bloque que pasa, marcador final
-- '261215 HORAS USADAS: ALL CHECKS PASSED'.
--
-- Cubre aquí: S1-S21 (S11 en dos partes: Encargo vs detalle para todo el fixture, y las cinco RPC
-- sobre el encargo 29; S21 valora las horas imputadas a Socio con la tarifa de la OT o del catálogo).
-- S22 (horas propias de un Director socio de dos encargos) y la parte de S19 de Cartera/Práctica
-- viven en las suites rpc-dash-cartera-portfolio-overview.sql y rpc-dash-socio-partner-overview.sql.
-- Convención compartida con esas suites: la categoría SQR de Auditoría (práctica code=1) se
-- identifica por categories.default_role_key = 'sqr' (dashboard_internal.v_execution_hours).
--
-- Fixture: todos los ids llevan el prefijo 261215 reconocible (pg_temp.id). Reutiliza la
-- sociedad/práctica sembradas UNA VEZ por run-rls-tests.sh ('Harness Test Society' y la práctica
-- code=1 = Auditoría); crea una segunda práctica (code=2) para S4/S19. Las fechas son relativas
-- a «hoy» de La Paz y ancladas por semana (pg_temp.week(n) = lunes de la semana actual + 7n).
--
-- Las mutaciones de datos (S1, S7, S20) corren SIN sesión (pg_temp.anon()): con auth.uid() NULL
-- los guards de los triggers de negocio dejan pasar, igual que el resto de los fixtures.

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
CREATE FUNCTION pg_temp.st(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('51261215', n) $$;
CREATE FUNCTION pg_temp.en(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('71261215', n) $$;
CREATE FUNCTION pg_temp.ct(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('c1261215', n) $$;
CREATE FUNCTION pg_temp.ac(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT pg_temp.id('ac261215', n) $$;
CREATE FUNCTION pg_temp.u(n integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'a1261215-0000-4000-8000-' || lpad(n::text, 12, '0') $$;

-- Período de una persona en la semana de una fecha (mismo id que usa pg_temp.hrs).
CREATE FUNCTION pg_temp.per(p_staff integer, p_date date) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.id('15261215', p_staff * 10000 + ((date_trunc('week', p_date)::date - DATE '2020-01-06') / 7))
$$;

CREATE FUNCTION pg_temp.chk(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: %', p_msg;
  END IF;
END $$;

CREATE FUNCTION pg_temp.anon() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', '', true)
$$;
CREATE FUNCTION pg_temp.as_user(p_n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(p_n), 'role', 'authenticated')::text, true)
$$;

-- RPC como admin (usuario 101). Devuelve el payload completo.
CREATE FUNCTION pg_temp.ov(p_e integer, p_s date, p_f date) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_user(101);
  RETURN public.engagement_overview(pg_temp.en(p_e), p_s, p_f);
END $$;
CREATE FUNCTION pg_temp.det(p_e integer, p_s date, p_f date) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_user(101);
  RETURN public.engagement_hours_detail(pg_temp.en(p_e), p_s, p_f);
END $$;

-- Lectores del payload.
CREATE FUNCTION pg_temp.actual(v jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT (v->'detail'->'budget'->>'actual_hours')::numeric
$$;
CREATE FUNCTION pg_temp.cumcat(v jsonb, p_name text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM((c->>'cumulative_hours')::numeric), 0)
    FROM jsonb_array_elements(v->'detail'->'category_totals') c WHERE c->>'category_name' = p_name
$$;
CREATE FUNCTION pg_temp.budcat(v jsonb, p_name text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM((c->>'budget_hours')::numeric), 0)
    FROM jsonb_array_elements(v->'detail'->'category_totals') c WHERE c->>'category_name' = p_name
$$;
CREATE FUNCTION pg_temp.person(v jsonb, p_staff integer) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT p FROM jsonb_array_elements(v->'detail'->'staffing'->'people') p
   WHERE (p->>'staff_id')::uuid = pg_temp.st(p_staff)
$$;
CREATE FUNCTION pg_temp.detsum(d jsonb, p_col text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM((r->>p_col)::numeric), 0) FROM jsonb_array_elements(d->'rows') r
$$;

-- Estado de cada carga del fixture; las líneas de aprobación se crean DESPUÉS de todas las
-- cargas (protect_approved_time_entries bloquea INSERT de cargas sobre una línea aprobada).
CREATE TEMP TABLE fx_state (time_id uuid PRIMARY KEY, state text NOT NULL) ON COMMIT DROP;

-- Estados: approved | approved_nullfc (is_forecast NULL) | approved_retired (línea aprobada,
-- boleta retirada) | pending | pending_retired | rejected | noline (boleta enviada sin línea) |
-- saved (borrador, sin período) | forecast (proyección).
CREATE FUNCTION pg_temp.hrs(p_n integer, p_staff integer, p_eng integer, p_act integer,
                            p_date date, p_h numeric, p_state text, p_split integer DEFAULT 1)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_period uuid;
  v_sub    boolean;
  v_fc     boolean;
BEGIN
  v_fc := CASE WHEN p_state = 'forecast' THEN true
               WHEN p_state = 'approved_nullfc' THEN NULL
               ELSE false END;
  IF p_state IN ('saved', 'forecast') THEN
    v_period := NULL;
  ELSE
    v_sub := p_state IN ('approved', 'approved_nullfc', 'pending', 'rejected', 'noline');
    v_period := pg_temp.per(p_staff, p_date);
    INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at)
    VALUES (v_period, pg_temp.st(p_staff), date_trunc('week', p_date)::date, 1, 2026,
            CASE WHEN v_sub THEN now() END)
    ON CONFLICT (period_id) DO NOTHING;
    IF (SELECT (tp.submitted_at IS NOT NULL) FROM public.timesheet_periods tp WHERE tp.period_id = v_period)
         IS DISTINCT FROM v_sub THEN
      RAISE EXCEPTION 'FIXTURE: el período de staff % en la semana de % mezcla boletas enviadas y retiradas', p_staff, p_date;
    END IF;
  END IF;
  INSERT INTO public.time_entries (time_id, date_worked, hours_logged, staff_id, engagement_id,
                                   activity_id, period_id, is_forecast, etl_split_index)
  VALUES (pg_temp.id('16261215', p_n), p_date, p_h, pg_temp.st(p_staff), pg_temp.en(p_eng),
          pg_temp.ac(p_act), v_period, v_fc, p_split);
  INSERT INTO fx_state VALUES (pg_temp.id('16261215', p_n), p_state);
END $$;

CREATE FUNCTION pg_temp.apply_states() RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status, approved_at)
  SELECT DISTINCT ON (te.period_id, te.engagement_id, te.activity_id)
         te.period_id, te.engagement_id, te.activity_id,
         CASE WHEN s.state IN ('approved', 'approved_nullfc', 'approved_retired') THEN 'approved'
              WHEN s.state IN ('pending', 'pending_retired') THEN 'pending'
              ELSE 'rejected' END,
         CASE WHEN s.state IN ('approved', 'approved_nullfc', 'approved_retired') THEN now() END
    FROM fx_state s
    JOIN public.time_entries te ON te.time_id = s.time_id
   WHERE s.state IN ('approved', 'approved_nullfc', 'approved_retired', 'pending', 'pending_retired', 'rejected')
     AND NOT EXISTS (SELECT 1 FROM public.timesheet_line_approvals l
                      WHERE l.period_id = te.period_id AND l.engagement_id = te.engagement_id
                        AND l.activity_id = te.activity_id)
   ORDER BY te.period_id, te.engagement_id, te.activity_id, s.state
$$;

-- Encargo de Cliente (funcion=1) con su OT Approved (BOB) salvo p_wo = false.
CREATE FUNCTION pg_temp.eng(p_n integer, p_practica integer,
                            p_partner integer DEFAULT NULL, p_sqr integer DEFAULT NULL,
                            p_override integer DEFAULT NULL, p_wo boolean DEFAULT true,
                            p_start date DEFAULT NULL, p_end date DEFAULT NULL,
                            p_manager integer DEFAULT NULL, p_encargado integer DEFAULT NULL,
                            p_spec_it integer DEFAULT NULL, p_spec_tax integer DEFAULT NULL,
                            p_code text DEFAULT NULL, p_client integer DEFAULT 1)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  status, fecha_cierre, society_id, partner_id, manager_id,
                                  sqr_id, encargado_id, specialist_it_id, specialist_tax_id,
                                  work_order_required, anio_fiscal, engagement_state_override,
                                  funcion, practica, start_date, end_date)
  VALUES (pg_temp.en(p_n), pg_temp.id('61261215', p_client), 'S261215 E' || p_n,
          COALESCE(p_code, 'S261215-' || lpad(p_n::text, 3, '0')),
          'active', pg_temp.today() + 365,
          (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
          pg_temp.st(p_partner), pg_temp.st(p_manager), pg_temp.st(p_sqr), pg_temp.st(p_encargado),
          pg_temp.st(p_spec_it), pg_temp.st(p_spec_tax),
          p_wo, 2026, p_override, 1, p_practica, p_start, p_end);
  IF p_wo THEN
    INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, tax_rate,
                                    adjustment_amount, approval_status, approved_at)
    VALUES (pg_temp.id('d1261215', p_n), pg_temp.en(p_n), 'BOB', 'High', 0.13, 0, 'Approved', now());
  END IF;
END $$;

-- Presupuesto vigente de un encargo: matriz v1 aprobada (id = n del encargo) + línea de
-- wo_budget_lines (D40: total y categoría salen de ahí).
CREATE FUNCTION pg_temp.bl(p_eng integer, p_cat integer, p_hours numeric, p_rate numeric DEFAULT 100) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.activity_worksheets (id, engagement_id, wo_id, version, status)
  VALUES (pg_temp.id('a3261215', p_eng), pg_temp.en(p_eng), pg_temp.id('d1261215', p_eng), 1, 'approved')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.wo_budget_lines (wo_line_id, wo_id, category_id, budgeted_hours, standard_rate)
  VALUES (pg_temp.id('b3261215', p_eng * 100 + p_cat), pg_temp.id('d1261215', p_eng), pg_temp.ct(p_cat), p_hours, p_rate)
  ON CONFLICT (wo_line_id) DO UPDATE SET budgeted_hours = EXCLUDED.budgeted_hours;
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- Fixture base: cliente, 2.ª práctica, categorías, actividades, personas, usuarios
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.practicas WHERE code = 1) THEN
    RAISE EXCEPTION 'FIXTURE: falta la práctica code = 1 (AUD) -- staff.practica_id es NOT NULL.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.society WHERE name = 'Harness Test Society') THEN
    RAISE EXCEPTION 'FIXTURE: falta la sociedad sembrada por run-rls-tests.sh.';
  END IF;
END $$;

INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
  (pg_temp.id('61261215', 1), 'Cliente S261215', 'NIT-S261215-1'),
  (pg_temp.id('61261215', 2), 'Cliente S261215 B', 'NIT-S261215-2');

INSERT INTO public.practicas (practica_id, name, code, abbreviation) VALUES
  (pg_temp.id('e5261215', 2), 'Practica Dos S261215', 2, 'PDS');

-- Categorías: práctica 1 (Socio, Director, Asistente, SQR con default_role_key='sqr') y práctica 2
-- (Socio, Director, Asistente). «Socio» se reconoce por nombre normalizado (v_partner_budget_category).
-- Tarifas de catálogo distintas por categoría (S21): Socio 400, Director 150, resto 50 (alta temporada, BOB).
INSERT INTO public.categories (category_id, category_name, practica_id, display_order, default_role_key,
                               rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd) VALUES
  (pg_temp.ct(1),  'Socio',     (SELECT practica_id FROM public.practicas WHERE code = 1), 1, NULL, 400, 300, 60, 45),
  (pg_temp.ct(2),  'Director',  (SELECT practica_id FROM public.practicas WHERE code = 1), 2, NULL, 150, 120, 25, 20),
  (pg_temp.ct(3),  'Asistente', (SELECT practica_id FROM public.practicas WHERE code = 1), 3, NULL, 50, 40, 8, 6),
  (pg_temp.ct(4),  'SQR',       (SELECT practica_id FROM public.practicas WHERE code = 1), 4, 'sqr', 500, 400, 70, 60),
  (pg_temp.ct(11), 'Socio',     (SELECT practica_id FROM public.practicas WHERE code = 2), 1, NULL, 400, 300, 60, 45),
  (pg_temp.ct(12), 'Director',  (SELECT practica_id FROM public.practicas WHERE code = 2), 2, NULL, 150, 120, 25, 20),
  (pg_temp.ct(13), 'Asistente', (SELECT practica_id FROM public.practicas WHERE code = 2), 3, NULL, 50, 40, 8, 6);

INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id) VALUES
  (pg_temp.ac(1), 'ZH1', 'Actividad Uno S261215',  (SELECT practica_id FROM public.practicas WHERE code = 1)),
  (pg_temp.ac(2), 'ZH2', 'Actividad Dos S261215',  (SELECT practica_id FROM public.practicas WHERE code = 1)),
  (pg_temp.ac(3), 'ZH3', 'Actividad Tres S261215', (SELECT practica_id FROM public.practicas WHERE code = 1));

-- Personas sin usuario (solo cargan horas o figuran en el equipo): st(2) Director, st(3) otro
-- Director, st(4) Socio, st(5..7) Asistentes, st(8) Director (SQR en S3), st(9) Socio (SQR en S3),
-- st(10) sin categoría, st(11) Asistente (S2), st(12) Asistente (S1), st(13) Asistente (S14).
INSERT INTO public.staff (staff_id, first_name, last_name, short_name, is_active, practica_id, society_id, category_id)
SELECT pg_temp.st(v.n), 'S261215', 'P' || lpad(v.n::text, 3, '0'), 'S261215-' || lpad(v.n::text, 3, '0'), true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
       CASE WHEN v.c IS NULL THEN NULL ELSE pg_temp.ct(v.c) END
  FROM (VALUES (2, 2), (3, 2), (4, 1), (5, 3), (6, 3), (7, 3), (8, 2), (9, 1), (10, NULL), (11, 3), (12, 3), (13, 3)) v(n, c);

-- Usuarios 101..113: uno por role_key con acceso posible al Dashboard de Encargo (S12).
-- 101 admin · 102 senior_partner · 103 partner · 104 director · 105 risk_partner · 106 sqr ·
-- 107 manager · 108 ita_manager · 109 tax_manager · 110 senior · 111 semisenior · 112 ita_senior ·
-- 113 tax_senior.
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    SELECT pg_temp.u(n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'horas-usadas-test-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      FROM generate_series(101, 113) n
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, short_name, is_active, practica_id, society_id, category_id)
SELECT pg_temp.st(n), pg_temp.u(n)::uuid, 'S261215', 'U' || n, 'S261215-U' || n, true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'), NULL
  FROM generate_series(101, 113) n;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  (pg_temp.u(101)::uuid, 'admin', 'admin');
INSERT INTO public.user_roles (user_id, role_key) VALUES
  (pg_temp.u(102)::uuid, 'senior_partner'), (pg_temp.u(103)::uuid, 'partner'),
  (pg_temp.u(104)::uuid, 'director'),       (pg_temp.u(105)::uuid, 'risk_partner'),
  (pg_temp.u(106)::uuid, 'sqr'),            (pg_temp.u(107)::uuid, 'manager'),
  (pg_temp.u(108)::uuid, 'ita_manager'),    (pg_temp.u(109)::uuid, 'tax_manager'),
  (pg_temp.u(110)::uuid, 'senior'),         (pg_temp.u(111)::uuid, 'semisenior'),
  (pg_temp.u(112)::uuid, 'ita_senior'),     (pg_temp.u(113)::uuid, 'tax_senior');

-- ══════════════════════════════════════════════════════════════════════════════════════
-- Encargos y cargas de cada escenario
-- ══════════════════════════════════════════════════════════════════════════════════════

-- S1 (eng 1): 12 aprobadas (3×4h) + 4 pendientes + 3 rechazadas + 2 borrador. Persona st(12).
SELECT pg_temp.eng(1, 1);
SELECT pg_temp.hrs(101, 12, 1, 1, pg_temp.week(-3) + 0, 4, 'approved');
SELECT pg_temp.hrs(102, 12, 1, 1, pg_temp.week(-3) + 1, 4, 'approved');
SELECT pg_temp.hrs(103, 12, 1, 1, pg_temp.week(-3) + 2, 4, 'approved');
SELECT pg_temp.hrs(104, 12, 1, 1, pg_temp.week(-2) + 0, 4, 'pending');
SELECT pg_temp.hrs(105, 12, 1, 1, pg_temp.week(-1) + 0, 3, 'rejected');
SELECT pg_temp.hrs(106, 12, 1, 1, pg_temp.week(-1) + 1, 2, 'saved');

-- S2 (eng 2): persona st(11). Cuentan: is_forecast NULL (2), aprobada de boleta retirada (4),
-- autoaprobada (6, línea aprobada sin aprobador), fecha de esta semana (3) = 15. No cuentan:
-- proyección (3) y enviada sin línea (5, D37).
SELECT pg_temp.eng(2, 1);
SELECT pg_temp.hrs(201, 11, 2, 1, pg_temp.week(-3) + 0, 3, 'forecast');
SELECT pg_temp.hrs(202, 11, 2, 1, pg_temp.week(-3) + 1, 2, 'approved_nullfc');
SELECT pg_temp.hrs(203, 11, 2, 1, pg_temp.week(-2) + 0, 5, 'noline');
SELECT pg_temp.hrs(204, 11, 2, 1, pg_temp.week(-1) + 0, 4, 'approved_retired');
SELECT pg_temp.hrs(205, 11, 2, 1, pg_temp.week(-4) + 0, 6, 'approved');
SELECT pg_temp.hrs(206, 11, 2, 1, pg_temp.week(0) + 4, 3, 'approved');

-- S3 (eng 3/4/5, Auditoría): SQR = Director st(8) en el 3, SQR = Socio st(9) en el 4, sin SQR en el 5.
SELECT pg_temp.eng(3, 1, p_sqr => 8);
SELECT pg_temp.eng(4, 1, p_sqr => 9);
SELECT pg_temp.eng(5, 1);
SELECT pg_temp.hrs(301, 8, 3, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(302, 5, 3, 1, pg_temp.week(-3) + 0, 5, 'approved');
SELECT pg_temp.hrs(303, 9, 4, 1, pg_temp.week(-3) + 0, 6, 'approved');
SELECT pg_temp.hrs(304, 8, 5, 1, pg_temp.week(-3) + 0, 4, 'approved');
-- Categoría de asignación distinta (Asistente) para el SQR: no cambia la clasificación (CA-26).
INSERT INTO public.engagement_assignments (assignment_id, engagement_id, staff_id, start_date, end_date,
                                           hours_per_week, allocation_percent, status, category_id) VALUES
  (pg_temp.id('ea261215', 1), pg_temp.en(3), pg_temp.st(8), pg_temp.week(-4), pg_temp.week(0) + 6, 20, 50, 'CONFIRMED', pg_temp.ct(3));

-- S4 (eng 6, práctica 2): el SQR designado NO es SQR fuera de Auditoría (D48): categoría
-- profesional re-mapeada a la práctica del encargo (Director de la práctica 2).
SELECT pg_temp.eng(6, 2, p_sqr => 8);
SELECT pg_temp.hrs(401, 8, 6, 1, pg_temp.week(-3) + 0, 7, 'approved');

-- S5 (eng 7): tres matrices (v1 aprobada, v2 aprobada más reciente, v3 borrador) y dos cargas
-- iguales que solo difieren en etl_split_index. El presupuesto sale de la v2.
SELECT pg_temp.eng(7, 1);
SELECT pg_temp.bl(7, 3, 20);
INSERT INTO public.activity_worksheets (id, engagement_id, wo_id, version, status) VALUES
  (pg_temp.id('a3261215', 7002), pg_temp.en(7), pg_temp.id('d1261215', 7), 2, 'approved'),
  (pg_temp.id('a3261215', 7003), pg_temp.en(7), pg_temp.id('d1261215', 7), 3, 'draft');
INSERT INTO public.activity_worksheet_cells (id, worksheet_id, category_id, activity_id, budget_hours) VALUES
  (pg_temp.id('a4261215', 1), pg_temp.id('a3261215', 7),    pg_temp.ct(3), pg_temp.ac(1), 5),
  (pg_temp.id('a4261215', 2), pg_temp.id('a3261215', 7002), pg_temp.ct(3), pg_temp.ac(1), 12),
  (pg_temp.id('a4261215', 3), pg_temp.id('a3261215', 7002), pg_temp.ct(3), pg_temp.ac(2), 8),
  (pg_temp.id('a4261215', 4), pg_temp.id('a3261215', 7003), pg_temp.ct(3), pg_temp.ac(1), 99);
SELECT pg_temp.hrs(501, 5, 7, 1, pg_temp.week(-3) + 0, 6, 'approved', 1);
SELECT pg_temp.hrs(502, 5, 7, 1, pg_temp.week(-3) + 0, 6, 'approved', 2);
SELECT pg_temp.hrs(503, 5, 7, 2, pg_temp.week(-3) + 0, 4, 'approved');

-- S6 (eng 8): 1.000 presupuestadas; 800 anteriores (10 × 80) + 150 del período (2 × 75).
SELECT pg_temp.eng(8, 1);
SELECT pg_temp.bl(8, 3, 1000);
SELECT pg_temp.hrs(600 + g, 5, 8, 1, pg_temp.week(-40) + g, 80, 'approved') FROM generate_series(0, 9) g;
SELECT pg_temp.hrs(620, 5, 8, 1, pg_temp.week(-10) + 0, 75, 'approved');
SELECT pg_temp.hrs(621, 5, 8, 1, pg_temp.week(-10) + 1, 75, 'approved');

-- S7 (eng 9/10/11): sin presupuesto vigente (OT reabierta / Riesgos rechazada) y presupuesto 0.
SELECT pg_temp.eng(9, 1);
SELECT pg_temp.bl(9, 3, 20);
SELECT pg_temp.hrs(701, 5, 9, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(10, 1);
SELECT pg_temp.bl(10, 3, 20);
SELECT pg_temp.hrs(702, 5, 10, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(11, 1);
SELECT pg_temp.bl(11, 3, 0);
SELECT pg_temp.hrs(703, 5, 11, 1, pg_temp.week(-3) + 0, 10, 'approved');

-- S8 (eng 12..15): reparto del presupuesto de categoría en centésimas.
SELECT pg_temp.eng(12, 1);                       -- 200 / 1 participante
SELECT pg_temp.bl(12, 3, 200);
SELECT pg_temp.hrs(801, 5, 12, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(13, 1);                       -- 200 / 2 participantes + 1 solo con rechazadas
SELECT pg_temp.bl(13, 3, 200);
SELECT pg_temp.hrs(802, 5, 13, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(803, 6, 13, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(804, 7, 13, 1, pg_temp.week(-3) + 0, 5, 'rejected');
SELECT pg_temp.eng(14, 1);                       -- 43 / 3 participantes (uno solo con pendientes)
SELECT pg_temp.bl(14, 3, 43);
SELECT pg_temp.hrs(805, 5, 14, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(806, 6, 14, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(807, 7, 14, 1, pg_temp.week(-3) + 0, 3, 'pending');
SELECT pg_temp.eng(15, 1);                       -- Socio 26 sin ejecución + Asistente 200 / 2; el filtro no redistribuye
SELECT pg_temp.bl(15, 1, 26);
SELECT pg_temp.bl(15, 3, 200);
SELECT pg_temp.hrs(808, 5, 15, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(809, 6, 15, 1, pg_temp.week(-1) + 0, 10, 'approved');

-- S8e (eng 40, review.md it.1 MF-06): una carga de 0 h no es participación ni lleva presupuesto.
-- A (st 5) 8 h aprobadas y B (st 6) una carga aprobada de 0 h; presupuesto de Asistente 200.
SELECT pg_temp.eng(40, 1);
SELECT pg_temp.bl(40, 3, 200);
SELECT pg_temp.hrs(4001, 5, 40, 1, pg_temp.week(-3) + 0, 8, 'approved');
SELECT pg_temp.hrs(4002, 6, 40, 1, pg_temp.week(-3) + 1, 0, 'approved');

-- S24 (eng 41..43, review.md it.1 MF-07 / DH-03): tarifa de las horas de SQR (st 8, 10 h) según la
-- línea SQR de la OT. Catálogo SQR = 500 (alta, BOB). 41: línea de 0 h con tarifa propia 777 -> catálogo
-- (5.000); 42: línea de 10 h a 777 -> la de la OT (7.770); 43: sin línea de SQR -> catálogo (5.000).
-- Cada uno con su gerente (st 12/13/7) para filtrar Práctica a un solo encargo.
SELECT pg_temp.eng(41, 1, p_partner => 4, p_sqr => 8, p_manager => 12);
SELECT pg_temp.bl(41, 4, 0, 777);
SELECT pg_temp.hrs(4101, 8, 41, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(42, 1, p_partner => 4, p_sqr => 8, p_manager => 13);
SELECT pg_temp.bl(42, 4, 10, 777);
SELECT pg_temp.hrs(4201, 8, 42, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(43, 1, p_partner => 4, p_sqr => 8, p_manager => 7);
SELECT pg_temp.bl(43, 3, 5);
SELECT pg_temp.hrs(4301, 8, 43, 1, pg_temp.week(-3) + 0, 10, 'approved');

-- S25 (eng 44/45, review.md it.1 SF-02): el usuario admin (st 101) es SQR designado de dos encargos con
-- línea SQR: uno de Auditoría (6 h presupuestadas) y otro de la práctica 2 (9 h; ahí el SQR no aplica,
-- D48). El KPI de SQR cuenta presupuesto, encargos y lista solo de Auditoría, como sus horas.
SELECT pg_temp.eng(44, 1, p_sqr => 101);
SELECT pg_temp.bl(44, 4, 6);
SELECT pg_temp.eng(45, 2, p_sqr => 101);
SELECT pg_temp.bl(45, 4, 9);

-- S23h (eng 46, review.md it.2 R2-02): el encargo empieza la semana PRÓXIMA y ya tiene 7 h aprobadas el
-- día de inicio. Después del corte (este domingo) no consumen presupuesto: ni en Encargo ni en el Excel.
SELECT pg_temp.eng(46, 1, p_start => pg_temp.week(1));
SELECT pg_temp.bl(46, 3, 50);
SELECT pg_temp.hrs(4601, 5, 46, 1, pg_temp.week(1) + 0, 7, 'approved');

-- S9 (eng 16): finalizado hace meses, cuatro semanas antiguas; sin OT (work_order_required=false).
SELECT pg_temp.eng(16, 1, p_override => 7, p_wo => false, p_start => pg_temp.week(-12), p_end => pg_temp.week(-8) + 6);
SELECT pg_temp.hrs(901, 5, 16, 1, pg_temp.week(-12) + 1, 10, 'approved');
SELECT pg_temp.hrs(902, 5, 16, 1, pg_temp.week(-11) + 1, 10, 'approved');
SELECT pg_temp.hrs(903, 5, 16, 1, pg_temp.week(-10) + 1, 10, 'approved');
SELECT pg_temp.hrs(904, 5, 16, 1, pg_temp.week(-9) + 1, 10, 'approved');

-- S10 (eng 17): 10 h hasta el corte y 20 h en una semana posterior (después del domingo actual).
SELECT pg_temp.eng(17, 1);
SELECT pg_temp.bl(17, 3, 100);
SELECT pg_temp.hrs(1001, 5, 17, 1, pg_temp.week(-2) + 0, 10, 'approved');
SELECT pg_temp.hrs(1002, 5, 17, 1, pg_temp.week(1) + 1, 20, 'approved');

-- S14 (eng 18): más de 1.000 cargas de 1 h (persona st(13), fechas distintas, todas aprobadas y
-- anteriores a la semana -3 para quedar dentro del corte).
SELECT pg_temp.eng(18, 1);
SELECT pg_temp.hrs(20000 + g, 13, 18, 1, pg_temp.week(-175) + g, 1, 'approved') FROM generate_series(0, 1199) g;

-- S17 (eng 21..24): socio del encargo = Director st(2) con 10 h; presupuesto en Socio / Director.
SELECT pg_temp.eng(21, 1, p_partner => 2);       -- Socio 80 / Director 0  -> Socio
SELECT pg_temp.bl(21, 1, 80);
SELECT pg_temp.bl(21, 2, 0);
SELECT pg_temp.hrs(2101, 2, 21, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(22, 1, p_partner => 2);       -- Socio 0 / Director 40  -> Director
SELECT pg_temp.bl(22, 1, 0);
SELECT pg_temp.bl(22, 2, 40);
SELECT pg_temp.hrs(2201, 2, 22, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(23, 1, p_partner => 2);       -- sin línea de Socio / Director 40 -> Director
SELECT pg_temp.bl(23, 2, 40);
SELECT pg_temp.hrs(2301, 2, 23, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(24, 1, p_partner => 2);       -- ninguno -> Director sin presupuesto
SELECT pg_temp.hrs(2401, 2, 24, 1, pg_temp.week(-3) + 0, 10, 'approved');

-- S18 (eng 25): Socio 80 / Director 40; el socio del encargo (st 2) y otro Director (st 3).
SELECT pg_temp.eng(25, 1, p_partner => 2);
SELECT pg_temp.bl(25, 1, 80);
SELECT pg_temp.bl(25, 2, 40);
SELECT pg_temp.hrs(2501, 2, 25, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(2502, 3, 25, 1, pg_temp.week(-3) + 0, 6, 'approved');

-- S19: el socio del encargo es también el SQR. Auditoría (eng 26) -> SQR; otra práctica (eng 27)
-- con presupuesto en Socio -> Socio (D48 y D57).
SELECT pg_temp.eng(26, 1, p_partner => 2, p_sqr => 2);
SELECT pg_temp.bl(26, 1, 50);
SELECT pg_temp.hrs(2601, 2, 26, 1, pg_temp.week(-3) + 0, 5, 'approved');
SELECT pg_temp.eng(27, 2, p_partner => 2, p_sqr => 2);
SELECT pg_temp.bl(27, 11, 50);
SELECT pg_temp.hrs(2701, 2, 27, 1, pg_temp.week(-3) + 0, 5, 'approved');

-- S20 (eng 28): Socio 80 / Director 0; socio del encargo st(2) 10 h, otro Director st(3) 4 h.
SELECT pg_temp.eng(28, 1, p_partner => 2);
SELECT pg_temp.bl(28, 1, 80);
SELECT pg_temp.bl(28, 2, 0);
SELECT pg_temp.hrs(2801, 2, 28, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.hrs(2802, 3, 28, 1, pg_temp.week(-3) + 0, 4, 'approved');

-- S11 (eng 29, las cinco RPC): cliente y gerente propios para poder filtrar Cartera y Práctica a este
-- solo encargo. Socio del encargo st(2) (Director con presupuesto en Socio -> Socio), SQR st(8) y
-- Asistentes. Ejecutadas = 5 (socio) + 4 (SQR) + 6 + 3 (pendiente) = 18; rechazadas 2; borrador 2 (no viaja).
SELECT pg_temp.eng(29, 1, p_partner => 2, p_sqr => 8, p_manager => 10, p_client => 2);
SELECT pg_temp.bl(29, 1, 50);
SELECT pg_temp.bl(29, 3, 30);
SELECT pg_temp.hrs(2901, 2, 29, 1, pg_temp.week(-3) + 0, 5, 'approved');
SELECT pg_temp.hrs(2902, 8, 29, 1, pg_temp.week(-3) + 0, 4, 'approved');
SELECT pg_temp.hrs(2903, 5, 29, 1, pg_temp.week(-2) + 0, 6, 'approved');
SELECT pg_temp.hrs(2904, 5, 29, 1, pg_temp.week(-1) + 0, 3, 'pending');
SELECT pg_temp.hrs(2905, 6, 29, 1, pg_temp.week(-1) + 0, 2, 'rejected');
SELECT pg_temp.hrs(2906, 7, 29, 1, pg_temp.week(-1) + 1, 2, 'saved');

-- S21 (eng 30/31): el socio del encargo st(2) (Director) con 10 h aprobadas y presupuesto en Socio.
-- Eng 30: OT Approved con la línea de Socio a tarifa 250 (ni la de catálogo 400 ni la de Director 150).
-- Eng 31: estado manual 4 y OT NO aprobada (se reabre en el bloque S21): la categoría sigue siendo Socio
-- (D56) y la tarifa sale del catálogo (400). Cada uno con su gerente para filtrar Práctica.
SELECT pg_temp.eng(30, 1, p_partner => 2, p_manager => 4);
SELECT pg_temp.bl(30, 1, 50, 250);
SELECT pg_temp.hrs(3001, 2, 30, 1, pg_temp.week(-3) + 0, 10, 'approved');
SELECT pg_temp.eng(31, 1, p_partner => 2, p_manager => 9, p_override => 4);
SELECT pg_temp.bl(31, 1, 50, 250);
SELECT pg_temp.hrs(3101, 2, 31, 1, pg_temp.week(-3) + 0, 10, 'approved');

-- S12 (eng 101..113 + 120): un encargo por rol; cada uno con 7 h aprobadas + 3 pendientes de st(5).
SELECT pg_temp.eng(101, 1, p_partner => 10, p_code => 'S261215-S12-101');    -- solo lo leen admin y senior_partner (partner_id = st(10), sin usuario)
SELECT pg_temp.eng(102, 1, p_partner => 102, p_code => 'S261215-S12-102');
SELECT pg_temp.eng(103, 1, p_partner => 103, p_code => 'S261215-S12-103');
SELECT pg_temp.eng(104, 1, p_partner => 104, p_code => 'S261215-S12-104');
SELECT pg_temp.eng(105, 1, p_partner => 105, p_code => 'S261215-S12-105');
SELECT pg_temp.eng(106, 1, p_partner => 106, p_code => 'S261215-S12-106');
SELECT pg_temp.eng(107, 1, p_manager => 107, p_code => 'S261215-S12-107');
SELECT pg_temp.eng(108, 1, p_manager => 108, p_code => 'S261215-S12-108');
SELECT pg_temp.eng(109, 1, p_manager => 109, p_code => 'S261215-S12-109');
SELECT pg_temp.eng(110, 1, p_encargado => 110, p_code => 'S261215-S12-110');
SELECT pg_temp.eng(111, 1, p_encargado => 111, p_code => 'S261215-S12-111');
SELECT pg_temp.eng(112, 1, p_encargado => 112, p_code => 'S261215-S12-112');
SELECT pg_temp.eng(113, 1, p_encargado => 113, p_code => 'S261215-S12-113');
-- eng 120: los dos especialistas son SOLO designados (ni gerente ni encargado): no los lee ninguno (D52).
SELECT pg_temp.eng(120, 1, p_spec_it => 112, p_spec_tax => 113, p_code => 'S261215-S12-120');
SELECT pg_temp.hrs(12000 + e * 10 + 1, 5, e, 1, pg_temp.week(-3) + 0, 7, 'approved')
  FROM (SELECT unnest(ARRAY[101,102,103,104,105,106,107,108,109,110,111,112,113,120]) AS e) t;
SELECT pg_temp.hrs(12000 + e * 10 + 2, 5, e, 1, pg_temp.week(-2) + 0, 3, 'pending')
  FROM (SELECT unnest(ARRAY[101,102,103,104,105,106,107,108,109,110,111,112,113,120]) AS e) t;

-- S15 (eng 19): gastos y solicitudes fuera de rango. El solicitante es el socio del encargo.
SELECT pg_temp.eng(19, 1, p_partner => 2, p_manager => 11);  -- gerente sin usuario ni filtro propio: la solicitud de fondos lo exige
SELECT pg_temp.hrs(1501, 5, 19, 1, pg_temp.week(-3) + 0, 5, 'approved');
INSERT INTO public.expense_types (expense_type_id, expense_name) VALUES
  (pg_temp.id('9e261215', 1), 'Viaticos S261215');
INSERT INTO public.wo_expense_budget (wo_exp_id, wo_id, expense_type_id, budgeted_amount) VALUES
  (pg_temp.id('b2261215', 1), pg_temp.id('d1261215', 19), pg_temp.id('9e261215', 1), 1000);
INSERT INTO public.fund_requests (fund_request_id, request_number, requester_staff_id,
                                  total_requested_amount, currency, status, submitted_at) VALUES
  (pg_temp.id('f3261215', 1), 'FR-S261215-1', pg_temp.st(2), 200, 'BOB', 'pendiente_aprobacion', (pg_temp.today() - 20)::timestamptz),
  (pg_temp.id('f3261215', 2), 'FR-S261215-2', pg_temp.st(2), 500, 'BOB', 'fondos_entregados',   (pg_temp.today() - 19)::timestamptz),
  (pg_temp.id('f3261215', 3), 'FR-S261215-3', pg_temp.st(2), 150, 'BOB', 'cerrado',             (pg_temp.today() - 18)::timestamptz);
INSERT INTO public.fund_request_work_orders (fr_wo_id, fund_request_id, wo_id, allocated_amount, approval_status) VALUES
  (pg_temp.id('f4261215', 1), pg_temp.id('f3261215', 1), pg_temp.id('d1261215', 19), 200, 'pendiente'),
  (pg_temp.id('f4261215', 2), pg_temp.id('f3261215', 2), pg_temp.id('d1261215', 19), 500, 'aprobado'),
  (pg_temp.id('f4261215', 3), pg_temp.id('f3261215', 3), pg_temp.id('d1261215', 19), 150, 'aprobado');
INSERT INTO public.fund_request_expenses (fre_id, fund_request_id, wo_id, expense_type_id,
                                          expense_date, amount, currency, status) VALUES
  (pg_temp.id('f2261215', 1), pg_temp.id('f3261215', 2), pg_temp.id('d1261215', 19), pg_temp.id('9e261215', 1),
   pg_temp.today() - 5, 300, 'BOB', 'revisado_asistente'),
  (pg_temp.id('f2261215', 2), pg_temp.id('f3261215', 2), pg_temp.id('d1261215', 19), pg_temp.id('9e261215', 1),
   pg_temp.today() - 3, 50, 'BOB', 'pendiente_aprobacion');

-- Todas las cargas están insertadas: ahora sí, las líneas de aprobación.
SELECT pg_temp.apply_states();

-- ══════════════════════════════════════════════════════════════════════════════════════
-- S1: 12 aprobadas, 4 pendientes enviadas, 3 rechazadas, 2 borrador; luego aprobar, rechazar,
-- retirar y reenviar  ->  16 -> 16 / 12 / 12 / 16 (CA-13..18)
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE
  v jsonb; d jsonb; v_per uuid := pg_temp.per(12, pg_temp.week(-2));
BEGIN
  v := pg_temp.ov(1, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 16
                      AND (v->'detail'->'budget'->>'approved_hours')::numeric = 12
                      AND (v->'detail'->'budget'->>'pending_hours')::numeric = 4,
                      'S1 base: ejecutadas 16 = 12 aprobadas + 4 pendientes, obtuvo ' || (v->'detail'->'budget')::text);
  d := pg_temp.det(1, (v->'meta'->>'period_start')::date, (v->'meta'->>'period_end')::date);
  PERFORM pg_temp.chk(pg_temp.detsum(d, 'approved') = 12 AND pg_temp.detsum(d, 'pending') = 4
                      AND pg_temp.detsum(d, 'rejected') = 3,
                      'S1 detalle: 12 aprobadas / 4 pendientes / 3 rechazadas (visibles, sin sumar); el borrador no viaja: ' || d::text);

  PERFORM pg_temp.anon();
  UPDATE public.timesheet_line_approvals SET status = 'approved', approved_at = now() WHERE period_id = v_per;
  v := pg_temp.ov(1, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 16 AND (v->'detail'->'budget'->>'approved_hours')::numeric = 16
                      AND (v->'detail'->'budget'->>'pending_hours')::numeric = 0,
                      'S1 aprobar las 4 pendientes: 16 aprobadas / 0 pendientes / 16 ejecutadas');

  PERFORM pg_temp.anon();
  UPDATE public.timesheet_line_approvals SET status = 'rejected', approved_at = NULL WHERE period_id = v_per;
  v := pg_temp.ov(1, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 12, 'S1 rechazar las 4: ejecutadas 12, obtuvo ' || pg_temp.actual(v)::text);

  PERFORM pg_temp.anon();
  UPDATE public.timesheet_line_approvals SET status = 'pending' WHERE period_id = v_per;
  UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = v_per;
  v := pg_temp.ov(1, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 12, 'S1 retirar la boleta con la línea pendiente: ejecutadas 12');

  PERFORM pg_temp.anon();
  UPDATE public.timesheet_periods SET submitted_at = now() WHERE period_id = v_per;
  v := pg_temp.ov(1, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 16, 'S1 reenviar la boleta: ejecutadas 16');
  RAISE NOTICE 'OK S1: 16 -> 16 (aprobar) / 12 (rechazar) / 12 (retirar) / 16 (reenviar); rechazadas visibles en el detalle sin sumar';
END $$;

-- ── S2: proyección, is_forecast NULL, enviada sin línea, aprobada de boleta retirada, autoaprobada,
-- fecha de esta semana: solo la proyección y la enviada sin línea quedan fuera ─────────────
DO $$
DECLARE v jsonb; d jsonb;
BEGIN
  v := pg_temp.ov(2, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 15, 'S2 esperaba 15 ejecutadas (2 + 4 + 6 + 3), obtuvo ' || pg_temp.actual(v)::text);
  d := pg_temp.det(2, (v->'meta'->>'period_start')::date, (v->'meta'->>'period_end')::date);
  PERFORM pg_temp.chk(pg_temp.detsum(d, 'approved') = 15 AND pg_temp.detsum(d, 'pending') = 0,
                      'S2 detalle: 15 aprobadas');
  PERFORM pg_temp.chk(jsonb_array_length(d->'inconsistencies') = 1
                      AND (d->'inconsistencies'->0->>'hours')::numeric = 5
                      AND d->'inconsistencies'->0->>'activity_code' = 'ZH1',
                      'S2 la enviada sin línea (5 h) es inconsistencia D37 y no suma: ' || (d->'inconsistencies')::text);
  RAISE NOTICE 'OK S2: proyección y enviada sin línea fuera; NULL, boleta retirada con línea aprobada, autoaprobada y fecha de esta semana dentro (15)';
END $$;

-- ── S3: SQR designado -> SQR solo donde está designado; total igual (CA-23..27) ────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(3, NULL, NULL);          -- SQR = Director st(8) + Asistente st(5)
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'SQR') = 10 AND pg_temp.cumcat(v, 'Director') = 0
                      AND pg_temp.cumcat(v, 'Asistente') = 5 AND pg_temp.actual(v) = 15,
                      'S3 eng 3: SQR 10 / Director 0 / Asistente 5 / total 15, obtuvo ' || (v->'detail'->'category_totals')::text);
  PERFORM pg_temp.chk((pg_temp.person(v, 8)->>'is_sqr')::boolean = true
                      AND pg_temp.person(v, 8)->>'category_name' = 'SQR'
                      AND pg_temp.person(v, 8)->>'own_category_name' = 'Director',
                      'S3 st(8): is_sqr, categoría de ejecución SQR y categoría propia Director (la asignación Asistente no cuenta)');
  v := pg_temp.ov(4, NULL, NULL);          -- SQR = Socio st(9)
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'SQR') = 6 AND pg_temp.cumcat(v, 'Socio') = 0 AND pg_temp.actual(v) = 6,
                      'S3 eng 4: el Socio designado SQR imputa 6 h a SQR, ninguna a Socio');
  v := pg_temp.ov(5, NULL, NULL);          -- el mismo Director st(8), sin SQR
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Director') = 4 AND pg_temp.cumcat(v, 'SQR') = 0 AND pg_temp.actual(v) = 4,
                      'S3 eng 5: la misma persona conserva su categoría profesional donde no es SQR');
  RAISE NOTICE 'OK S3: el SQR designado imputa a SQR solo en su encargo; la misma persona conserva Director en otro; el total no cambia';
END $$;

-- ── S4: SQR de otra práctica (D48) -> categoría profesional ────────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(6, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'SQR') = 0 AND pg_temp.cumcat(v, 'Director') = 7
                      AND (pg_temp.person(v, 8)->>'is_sqr')::boolean = false
                      AND (pg_temp.person(v, 8)->>'category_id')::uuid = pg_temp.ct(12),
                      'S4 fuera de Auditoría el SQR designado conserva su categoría (Director de la práctica del encargo), obtuvo ' || (v->'detail'->'category_totals')::text);
  RAISE NOTICE 'OK S4: SQR designado en un encargo de otra práctica -> categoría profesional re-mapeada a esa práctica (D48)';
END $$;

-- ── S5: presupuesto de la última matriz aprobada; dos cargas iguales con distinto etl_split_index cuentan ─
DO $$
DECLARE v jsonb; b1 jsonb; b2 jsonb;
BEGIN
  v := pg_temp.ov(7, NULL, NULL);
  SELECT b INTO b1 FROM jsonb_array_elements(v->'detail'->'breakdown') b WHERE b->>'activity_code' = 'ZH1';
  SELECT b INTO b2 FROM jsonb_array_elements(v->'detail'->'breakdown') b WHERE b->>'activity_code' = 'ZH2';
  PERFORM pg_temp.chk((b1->>'budget_hours')::numeric = 12 AND (b1->>'actual_hours')::numeric = 12,
                      'S5 ZH1: presupuesto 12 (matriz v2, no la v1 de 5 ni el borrador de 99) y 12 ejecutadas (ambas cargas): ' || b1::text);
  PERFORM pg_temp.chk((b2->>'budget_hours')::numeric = 8 AND (b2->>'actual_hours')::numeric = 4, 'S5 ZH2: 8 presupuestadas / 4 ejecutadas');
  PERFORM pg_temp.chk((v->'detail'->'budget'->>'budget_hours')::numeric = 20 AND pg_temp.actual(v) = 16,
                      'S5 total: 20 presupuestadas (wo_budget_lines) y 16 ejecutadas sin duplicar');
  RAISE NOTICE 'OK S5: presupuesto de la última matriz aprobada; las dos cargas con distinto etl_split_index cuentan, sin duplicar';
END $$;

-- ── S6: 1.000 / 800 anteriores / 150 del período -> acumulado 950, saldo 50, 95 % (CA-41) ───
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(8, pg_temp.week(-10), pg_temp.week(-10) + 6);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 150
                      AND (v->'detail'->'budget'->>'cumulative_hours')::numeric = 950
                      AND (v->'detail'->'budget'->>'remaining_hours')::numeric = 50
                      AND (v->'detail'->'budget'->>'consumed_percent')::numeric = 95
                      AND (v->'detail'->'budget'->>'over_budget')::boolean = false
                      AND (v->'meta'->>'is_partial')::boolean = true,
                      'S6 período: 150 del período, acumulado 950, saldo 50, 95 %, parcial: ' || (v->'detail'->'budget')::text);
  v := pg_temp.ov(8, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 950 AND (v->'meta'->>'is_partial')::boolean = false
                      AND v->'meta'->>'range_mode' = 'full',
                      'S6 completo: 950 ejecutadas, sin aviso de parcial');
  RAISE NOTICE 'OK S6: 1.000 presupuestadas, 800 anteriores + 150 del período = 950, saldo 50, 95 %%';
END $$;

-- ── S7: OT reabierta / Riesgos rechazada -> «sin presupuesto vigente» sin alerta; presupuesto 0 -> % null ─
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.anon();
  -- (a) OT reabierta: la matriz pasa a borrador por sync_worksheet_status_from_work_order().
  UPDATE public.work_orders SET approval_status = 'Draft' WHERE wo_id = pg_temp.id('d1261215', 9);
  -- (b) Riesgos rechaza una OT aprobada (el guard de Riesgos pide un aprobador autorizado).
  ALTER TABLE public.work_orders DISABLE TRIGGER tr_wo_guard_risk_approval;
  UPDATE public.work_orders SET risk_status = 'Rejected' WHERE wo_id = pg_temp.id('d1261215', 10);
  ALTER TABLE public.work_orders ENABLE TRIGGER tr_wo_guard_risk_approval;

  FOR i IN 9..10 LOOP
    v := pg_temp.ov(i, NULL, NULL);
    PERFORM pg_temp.chk(v->'meta'->>'budget_status' = 'none'
                        AND v->'detail'->'budget'->'budget_hours' = 'null'::jsonb
                        AND v->'detail'->'budget'->'remaining_hours' = 'null'::jsonb
                        AND v->'detail'->'budget'->'consumed_percent' = 'null'::jsonb
                        AND (v->'detail'->'budget'->>'over_budget')::boolean = false
                        AND pg_temp.actual(v) = 10,
                        'S7 eng ' || i || ': sin presupuesto vigente, ejecución visible (10), saldo/porcentaje null y sin alerta: ' || (v->'detail'->'budget')::text);
    PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'detail'->'category_totals') c WHERE (c->>'over_budget')::boolean),
                        'S7 eng ' || i || ': ninguna categoría en alerta sin presupuesto vigente');
  END LOOP;

  -- (c) presupuesto vigente con 0 horas: sigue «approved», porcentaje null (sin división por cero).
  v := pg_temp.ov(11, NULL, NULL);
  PERFORM pg_temp.chk(v->'meta'->>'budget_status' = 'approved'
                      AND (v->'detail'->'budget'->>'budget_hours')::numeric = 0
                      AND v->'detail'->'budget'->'consumed_percent' = 'null'::jsonb
                      AND pg_temp.actual(v) = 10,
                      'S7 eng 11: presupuesto 0 -> porcentaje null y ejecución visible: ' || (v->'detail'->'budget')::text);
  RAISE NOTICE 'OK S7: OT reabierta y Riesgos rechazada -> budget_status none sin alerta; presupuesto 0 -> porcentaje null';
END $$;

-- ── S8: reparto en centésimas (CA-46..55) ───────────────────────────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(12, NULL, NULL);
  PERFORM pg_temp.chk((pg_temp.person(v, 5)->>'reference_hours')::numeric = 200, 'S8a: un participante recibe las 200 h');
  v := pg_temp.ov(13, NULL, NULL);
  PERFORM pg_temp.chk((pg_temp.person(v, 5)->>'reference_hours')::numeric = 100
                      AND (pg_temp.person(v, 6)->>'reference_hours')::numeric = 100
                      AND pg_temp.person(v, 7) IS NULL
                      AND jsonb_array_length(v->'detail'->'staffing'->'people') = 2,
                      'S8b: dos participantes 100/100; quien solo tiene rechazadas no entra: ' || (v->'detail'->'staffing'->'people')::text);
  v := pg_temp.ov(14, NULL, NULL);
  PERFORM pg_temp.chk((pg_temp.person(v, 5)->>'reference_hours')::numeric = 14.34
                      AND (pg_temp.person(v, 6)->>'reference_hours')::numeric = 14.33
                      AND (pg_temp.person(v, 7)->>'reference_hours')::numeric = 14.33
                      AND (pg_temp.person(v, 7)->>'pending')::numeric = 3,
                      'S8c: 43 h entre tres = 14,34 / 14,33 / 14,33 (centésima extra por staff_id ASC); solo-pendientes participa: ' || (v->'detail'->'staffing'->'people')::text);
  -- S8d: Socio 26 sin ejecución -> sin distribuir; Asistente 200/2. El período de la semana -1 deja
  -- visible solo a st(6) pero NO redistribuye: st(5) conserva 100 (aparece en people[] con 0 del período).
  v := pg_temp.ov(15, pg_temp.week(-1), pg_temp.week(-1) + 6);
  PERFORM pg_temp.chk((v->'detail'->'staffing'->>'undistributed_hours')::numeric = 26
                      AND (pg_temp.person(v, 5)->>'reference_hours')::numeric = 100
                      AND (pg_temp.person(v, 6)->>'reference_hours')::numeric = 100
                      AND (pg_temp.person(v, 5)->>'approved')::numeric = 0
                      AND (pg_temp.person(v, 6)->>'approved')::numeric = 10,
                      'S8d: sin distribuir 26 y referencias 100/100 aunque el período solo muestre a una persona: ' || (v->'detail'->'staffing')::text);
  PERFORM pg_temp.chk((SELECT SUM((p->>'reference_hours')::numeric) FROM jsonb_array_elements(v->'detail'->'staffing'->'people') p)
                      + (v->'detail'->'staffing'->>'undistributed_hours')::numeric = 226,
                      'S8d: referencias + sin distribuir = presupuesto total (226)');
  RAISE NOTICE 'OK S8: reparto 200/1, 200/2, 43/3 (14,34/14,33/14,33), solo-pendientes entra, solo-rechazadas no, sin redistribuir por filtro';
END $$;

-- ── S8e (MF-06): una carga de 0 h no participa ni recibe presupuesto referencial ─────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(40, NULL, NULL);
  PERFORM pg_temp.chk((pg_temp.person(v, 5)->>'reference_hours')::numeric = 200
                      AND pg_temp.person(v, 6) IS NULL
                      AND jsonb_array_length(v->'detail'->'staffing'->'people') = 1,
                      'S8e: A (8 h) recibe las 200 h y B (carga de 0 h) no participa: ' || (v->'detail'->'staffing'->'people')::text);
  PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'detail'->'staffing'->'weeks') w,
                                         jsonb_array_elements(w->'rows') r WHERE (r->>'staff_id')::uuid = pg_temp.st(6)),
                      'S8e: B tampoco aparece en las filas semanales: ' || (v->'detail'->'staffing'->'weeks')::text);
  RAISE NOTICE 'OK S8e: una carga de 0 h no cuenta como participante ni se lleva presupuesto';
END $$;

-- ── S9: finalizado hace meses -> weeks trae todas sus semanas antiguas (D14) ────────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(16, NULL, NULL);
  PERFORM pg_temp.chk((v->'meta'->>'is_finalized')::boolean = true
                      AND (v->'meta'->>'period_end')::date = pg_temp.week(-8) + 6
                      AND (v->'meta'->>'cumulative_through')::date = pg_temp.week(-8) + 6
                      AND pg_temp.actual(v) = 40
                      AND v->'meta'->>'budget_status' = 'none',
                      'S9: finalizado, completo hasta su fecha final, 40 ejecutadas, sin presupuesto vigente: ' || (v->'meta')::text);
  PERFORM pg_temp.chk(jsonb_array_length(v->'detail'->'staffing'->'weeks') = 5
                      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'detail'->'staffing'->'weeks') w
                                   WHERE (w->>'week_start')::date = pg_temp.week(-12) AND jsonb_array_length(w->'rows') = 1),
                      'S9: weeks trae las 4 semanas antiguas con ejecución + la actual: ' || (v->'detail'->'staffing'->'weeks')::text);
  PERFORM pg_temp.as_user(101);
  PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.list_dashboard_engagements()) e
                                   WHERE (e->>'engagement_id')::uuid = pg_temp.en(16))
                      AND EXISTS (SELECT 1 FROM jsonb_array_elements(public.list_dashboard_engagements(true)) e
                                   WHERE (e->>'engagement_id')::uuid = pg_temp.en(16) AND (e->>'is_finalized')::boolean),
                      'S9: el finalizado solo aparece en el selector con p_include_finalized');
  RAISE NOTICE 'OK S9: encargo finalizado -> weeks incluye todas sus semanas antiguas; selector lo muestra solo al incluir finalizados';
END $$;

-- ── S10: horas posteriores al corte y rango futuro explícito (D41) ──────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(17, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 10
                      AND (v->'detail'->'budget'->>'cumulative_hours')::numeric = 10
                      AND (v->'detail'->'budget'->>'remaining_hours')::numeric = 90
                      AND (v->'meta'->'later_hours'->>'hours')::numeric = 20
                      AND (v->'meta'->'later_hours'->>'first_date')::date = pg_temp.week(1) + 1
                      AND (v->'meta'->'later_hours'->>'last_date')::date = pg_temp.week(1) + 1,
                      'S10 completo: 10 ejecutadas al corte y 20 posteriores avisadas: ' || (v->'meta')::text);
  v := pg_temp.ov(17, pg_temp.week(1), pg_temp.week(1) + 6);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 20
                      AND (v->'detail'->'budget'->>'cumulative_hours')::numeric = 10
                      AND (v->'detail'->'budget'->>'remaining_hours')::numeric = 90
                      AND (v->'meta'->'later_hours'->>'hours')::numeric = 20,
                      'S10 rango futuro explícito: muestra 20, el acumulado y el saldo no cambian (10 / 90)');
  RAISE NOTICE 'OK S10: later_hours correcto; el rango futuro explícito muestra las 20 h sin mover acumulado ni saldo';
END $$;

-- ── S11 (Encargo vs detalle): misma ejecución en el resumen y en el detalle, para todos los
-- encargos del fixture. (La comparación con Cartera y Práctica vive en sus suites.) ──────────
DO $$
DECLARE r record; v jsonb; d jsonb; n int := 0;
BEGIN
  FOR r IN SELECT engagement_id FROM public.engagements WHERE engagement_code LIKE 'S261215-%' ORDER BY engagement_code LOOP
    PERFORM pg_temp.as_user(101);
    v := public.engagement_overview(r.engagement_id, NULL, NULL);
    d := public.engagement_hours_detail(r.engagement_id, (v->'meta'->>'period_start')::date, (v->'meta'->>'period_end')::date);
    PERFORM pg_temp.chk(pg_temp.actual(v) = pg_temp.detsum(d, 'approved') + pg_temp.detsum(d, 'pending')
                        AND (v->'detail'->'budget'->>'approved_hours')::numeric = pg_temp.detsum(d, 'approved')
                        AND (v->'detail'->'budget'->>'pending_hours')::numeric = pg_temp.detsum(d, 'pending'),
                        'S11 ' || (v->'meta'->>'engagement_code') || ': resumen y detalle debían coincidir');
    n := n + 1;
  END LOOP;
  PERFORM pg_temp.chk(n >= 40, 'S11: se esperaban al menos 40 encargos del fixture, hubo ' || n);
  RAISE NOTICE 'OK S11 (Encargo): gráfica = detalle en los % encargos del fixture', n;
END $$;

-- ── S11b: cada fila del detalle trae el orden de su categoría de ejecución (la pantalla agrupa por él) ──
DO $$
DECLARE d jsonb; v jsonb; r jsonb;
BEGIN
  PERFORM pg_temp.as_user(101);
  FOR r IN SELECT jsonb_build_object('eid', engagement_id) FROM public.engagements WHERE engagement_code LIKE 'S261215-%' ORDER BY engagement_code LIMIT 5 LOOP
    v := public.engagement_overview((r->>'eid')::uuid, NULL, NULL);
    d := public.engagement_hours_detail((r->>'eid')::uuid, (v->'meta'->>'period_start')::date, (v->'meta'->>'period_end')::date);
    PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d->'rows') x
                                    WHERE x->>'category_name' IS NOT NULL AND x->>'category_display_order' IS NULL),
                        'S11b: toda fila con categoría debe traer category_display_order');
  END LOOP;
  RAISE NOTICE 'OK S11b: el detalle trae category_display_order en cada fila con categoría';
END $$;

-- ── S12: los 13 roles con acceso posible: resumen = detalle; lo visible está en
-- is_firm_hours_reader() o my_responsible_engagement_ids() (D43/D52) ────────────────────────
DO $$
DECLARE
  r record; x record; v jsonb; d jsonb; v_readable int; v_expected int;
BEGIN
  FOR r IN SELECT * FROM (VALUES (101,'admin'),(102,'senior_partner'),(103,'partner'),(104,'director'),
                                 (105,'risk_partner'),(106,'sqr'),(107,'manager'),(108,'ita_manager'),
                                 (109,'tax_manager'),(110,'senior'),(111,'semisenior'),(112,'ita_senior'),
                                 (113,'tax_senior')) t(n, role_key) LOOP
    PERFORM pg_temp.as_user(r.n);
    v_readable := 0;
    v_expected := CASE WHEN r.role_key IN ('admin', 'senior_partner') THEN 14 ELSE 1 END;
    FOR x IN SELECT engagement_id FROM public.engagements WHERE engagement_code LIKE 'S261215-S12-%' ORDER BY engagement_code LOOP
      v := public.engagement_overview(x.engagement_id, NULL, NULL);
      IF public.can_read_engagement_dashboard(x.engagement_id) THEN
        v_readable := v_readable + 1;
        PERFORM pg_temp.chk((v->'meta'->>'selected_accessible')::boolean, 'S12 ' || r.role_key || ': resumen accesible');
        d := public.engagement_hours_detail(x.engagement_id, (v->'meta'->>'period_start')::date, (v->'meta'->>'period_end')::date);
        PERFORM pg_temp.chk((d->'meta'->>'selected_accessible')::boolean
                            AND pg_temp.detsum(d, 'approved') + pg_temp.detsum(d, 'pending') = pg_temp.actual(v)
                            AND pg_temp.actual(v) = 10,
                            'S12 ' || r.role_key || ': resumen = detalle = 10 h');
        PERFORM pg_temp.chk(public.is_firm_hours_reader() OR x.engagement_id IN (SELECT public.my_responsible_engagement_ids()),
                            'S12 ' || r.role_key || ': lo que ve el Dashboard debe estar en is_firm_hours_reader() o my_responsible_engagement_ids()');
      ELSE
        d := public.engagement_hours_detail(x.engagement_id, pg_temp.week(-6), pg_temp.week(0));
        PERFORM pg_temp.chk(NOT (v->'meta'->>'selected_accessible')::boolean AND v->'detail' = 'null'::jsonb
                            AND NOT (d->'meta'->>'selected_accessible')::boolean
                            AND jsonb_array_length(d->'rows') = 0 AND jsonb_array_length(d->'inconsistencies') = 0,
                            'S12 ' || r.role_key || ': sin acceso, ni el resumen ni el detalle filtran datos');
      END IF;
    END LOOP;
    PERFORM pg_temp.chk(v_readable = v_expected,
                        'S12 ' || r.role_key || ': esperaba leer ' || v_expected || ' encargos, leyó ' || v_readable);
  END LOOP;
  RAISE NOTICE 'OK S12: 13 roles -- resumen = detalle y todo lo visible es del responsable o de la firma; los especialistas solo designados pierden el acceso';
END $$;

-- ── S13: las vistas internas y el esquema no los lee nadie de la API; anon no ejecuta la RPC
-- nueva (42501) ──────────────────────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM 1 FROM dashboard_internal.v_execution_hours LIMIT 1;
    RAISE EXCEPTION 'FAIL: authenticated NO debía leer v_execution_hours';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM dashboard_internal.v_exec_category_map LIMIT 1;
    RAISE EXCEPTION 'FAIL: authenticated NO debía leer v_exec_category_map';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM dashboard_internal.v_partner_budget_category LIMIT 1;
    RAISE EXCEPTION 'FAIL: authenticated NO debía leer v_partner_budget_category';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'OK S13a: authenticated no lee las vistas internas (42501)';
END $$;
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM 1 FROM dashboard_internal.v_execution_hours LIMIT 1;
    RAISE EXCEPTION 'FAIL: anon NO debía leer v_execution_hours';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.engagement_hours_detail('00000000-0000-4000-8000-000000000000'::uuid, current_date - 7, current_date);
    RAISE EXCEPTION 'FAIL: anon NO debía ejecutar engagement_hours_detail';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.list_dashboard_engagements(true);
    RAISE EXCEPTION 'FAIL: anon NO debía ejecutar list_dashboard_engagements(boolean)';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'OK S13b: anon no lee las vistas ni ejecuta las RPC nuevas (42501)';
END $$;
RESET ROLE;

-- ── S14: una fila por carga y más de 1.000 cargas sin truncar ──────────────────────────────
DO $$
DECLARE v jsonb; d jsonb; n_all bigint; n_distinct bigint;
BEGIN
  SELECT count(*), count(DISTINCT time_id) INTO n_all, n_distinct FROM dashboard_internal.v_execution_hours;
  PERFORM pg_temp.chk(n_all = n_distinct, 'S14: v_execution_hours debía traer una fila por time_id (' || n_all || ' vs ' || n_distinct || ')');
  v := pg_temp.ov(18, NULL, NULL);
  d := pg_temp.det(18, (v->'meta'->>'period_start')::date, (v->'meta'->>'period_end')::date);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 1200 AND pg_temp.detsum(d, 'approved') = 1200,
                      'S14: 1.200 cargas de 1 h -> 1.200 ejecutadas en resumen y detalle, obtuvo ' || pg_temp.actual(v)::text);
  RAISE NOTICE 'OK S14: count(*) = count(DISTINCT time_id) (%); 1.200 cargas sin duplicar ni truncar', n_all;
END $$;

-- ── S15: gastos y solicitudes fuera de rango (D45): abiertos y desembolsados siempre visibles ─
DO $$
DECLARE v jsonb;
BEGIN
  -- Rango que no contiene las fechas de los gastos (hoy-5, hoy-3) ni la solicitud cerrada (hoy-18).
  v := pg_temp.ov(19, pg_temp.today() - 2, pg_temp.today() + 2);
  PERFORM pg_temp.chk((v->'detail'->'expenses'->>'executed_bob')::numeric = 0,
                      'S15: el gasto revisado de hoy-5 queda fuera del período (executed 0)');
  PERFORM pg_temp.chk(jsonb_array_length(v->'detail'->'expenses'->'pending') = 1,
                      'S15: el gasto por aprobar de hoy-3 es una obligación y se ve con cualquier rango');
  PERFORM pg_temp.chk(jsonb_array_length(v->'detail'->'expenses'->'requests') = 2
                      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'detail'->'expenses'->'requests') r WHERE r->>'request_number' = 'FR-S261215-1')
                      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'detail'->'expenses'->'requests') r WHERE r->>'request_number' = 'FR-S261215-2')
                      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'detail'->'expenses'->'requests') r WHERE r->>'request_number' = 'FR-S261215-3'),
                      'S15: abierta y desembolsada sin cerrar visibles; la cerrada, fuera de rango, no: ' || (v->'detail'->'expenses'->'requests')::text);
  -- Rango amplio: la cerrada y el gasto revisado entran.
  v := pg_temp.ov(19, pg_temp.today() - 60, pg_temp.today() + 2);
  PERFORM pg_temp.chk((v->'detail'->'expenses'->>'executed_bob')::numeric = 300
                      AND jsonb_array_length(v->'detail'->'expenses'->'requests') = 3,
                      'S15: con rango amplio entran el gasto revisado (300) y la solicitud cerrada');
  RAISE NOTICE 'OK S15: obligaciones (gastos por aprobar, solicitudes abiertas y desembolsadas) siempre visibles; ejecutado y cerradas, por período';
END $$;

-- ── S16: las RPC son de solo lectura: asignaciones, cargas y líneas no cambian ──────────────
DO $$
DECLARE a1 bigint; a2 bigint; t1 bigint; t2 bigint; l1 bigint; l2 bigint; i int;
  th1 numeric; th2 numeric; bh1 numeric; bh2 numeric;
BEGIN
  SELECT count(*) INTO a1 FROM public.engagement_assignments;
  SELECT count(*), COALESCE(SUM(hours_logged), 0) INTO t1, th1 FROM public.time_entries;
  SELECT count(*) INTO l1 FROM public.timesheet_line_approvals;
  SELECT COALESCE(SUM(budgeted_hours), 0) INTO bh1 FROM public.wo_budget_lines;
  FOR i IN 1..8 LOOP
    PERFORM pg_temp.ov(i, NULL, NULL);
    PERFORM pg_temp.det(i, pg_temp.week(-6), pg_temp.week(0));
    PERFORM public.engagement_hours_export(pg_temp.en(i), pg_temp.week(-6), pg_temp.week(0));
  END LOOP;
  SELECT count(*) INTO a2 FROM public.engagement_assignments;
  SELECT count(*), COALESCE(SUM(hours_logged), 0) INTO t2, th2 FROM public.time_entries;
  SELECT count(*) INTO l2 FROM public.timesheet_line_approvals;
  SELECT COALESCE(SUM(budgeted_hours), 0) INTO bh2 FROM public.wo_budget_lines;
  -- review.md it.1 SF-03: conteo Y suma (plan §9): una RPC que alterara horas sin crear filas pasaba.
  PERFORM pg_temp.chk(a1 = a2 AND t1 = t2 AND l1 = l2 AND th1 IS NOT DISTINCT FROM th2 AND bh1 IS NOT DISTINCT FROM bh2,
                      'S16: las RPC no deben escribir (asignaciones/cargas/líneas, suma de horas ni de horas presupuestadas)');
  RAISE NOTICE 'OK S16: engagement_overview/engagement_hours_detail/engagement_hours_export son de solo lectura (asignaciones %, cargas % con % h, líneas %, % h presupuestadas)', a2, t2, th2, l2, bh2;
END $$;

-- ── S17: socio del encargo con categoría Director (D54..D57) ───────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(21, NULL, NULL);          -- Socio 80 / Director 0 -> Socio
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 10 AND pg_temp.cumcat(v, 'Director') = 0
                      AND (pg_temp.person(v, 2)->>'is_partner_exec')::boolean = true
                      AND pg_temp.person(v, 2)->>'category_name' = 'Socio'
                      AND pg_temp.person(v, 2)->>'own_category_name' = 'Director'
                      AND (pg_temp.person(v, 2)->>'reference_hours')::numeric = 80,
                      'S17a: con 80 en Socio y 0 en Director, las horas del socio del encargo van a Socio: ' || (v->'detail'->'category_totals')::text);
  v := pg_temp.ov(22, NULL, NULL);          -- Socio 0 / Director 40 -> Director
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Director') = 10 AND pg_temp.cumcat(v, 'Socio') = 0
                      AND (pg_temp.person(v, 2)->>'is_partner_exec')::boolean = false,
                      'S17b: con Socio en 0 y Director 40, van a Director');
  v := pg_temp.ov(23, NULL, NULL);          -- sin línea de Socio / Director 40 -> Director
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Director') = 10 AND pg_temp.cumcat(v, 'Socio') = 0,
                      'S17c: sin línea de Socio y Director 40, van a Director');
  v := pg_temp.ov(24, NULL, NULL);          -- ninguno -> Director sin presupuesto
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Director') = 10 AND pg_temp.budcat(v, 'Director') = 0
                      AND v->'meta'->>'budget_status' = 'none'
                      AND (pg_temp.person(v, 2)->>'has_budget')::boolean = false,
                      'S17d: sin presupuesto en ninguno, van a Director sin presupuesto');
  RAISE NOTICE 'OK S17: Socio 80/Dir 0 -> Socio; 0/40 -> Director; sin Socio/40 -> Director; ninguno -> Director sin presupuesto';
END $$;

-- ── S18: con presupuesto en ambas, el socio del encargo va a Socio y el otro Director a Director ─
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(25, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 10 AND pg_temp.cumcat(v, 'Director') = 6 AND pg_temp.actual(v) = 16
                      AND pg_temp.person(v, 3)->>'category_name' = 'Director'
                      AND (pg_temp.person(v, 3)->>'is_partner_exec')::boolean = false
                      AND (pg_temp.person(v, 2)->>'reference_hours')::numeric = 80
                      AND (pg_temp.person(v, 3)->>'reference_hours')::numeric = 40,
                      'S18: Socio 10 (socio del encargo), Director 6 (otro Director), total 16 sin repartir; referencias 80 / 40: ' || (v->'detail'->'category_totals')::text);
  RAISE NOTICE 'OK S18: el socio del encargo va a Socio, el otro Director a Director; el total no cambia';
END $$;

-- ── S19: el socio del encargo es también el SQR (D48/D57) ──────────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(26, NULL, NULL);          -- Auditoría: SQR tiene prioridad
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'SQR') = 5 AND pg_temp.cumcat(v, 'Socio') = 0
                      AND (pg_temp.person(v, 2)->>'is_sqr')::boolean = true
                      AND (pg_temp.person(v, 2)->>'is_partner_exec')::boolean = false,
                      'S19a: en Auditoría, el socio que es SQR imputa a SQR');
  v := pg_temp.ov(27, NULL, NULL);          -- otra práctica con presupuesto en Socio: Socio
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 5 AND pg_temp.cumcat(v, 'SQR') = 0
                      AND (pg_temp.person(v, 2)->>'category_id')::uuid = pg_temp.ct(11)
                      AND (pg_temp.person(v, 2)->>'is_sqr')::boolean = false
                      AND (pg_temp.person(v, 2)->>'is_partner_exec')::boolean = true,
                      'S19b: fuera de Auditoría el SQR no aplica y el socio del encargo va a Socio de esa práctica: ' || (v->'detail'->'category_totals')::text);
  RAISE NOTICE 'OK S19: SQR prioritario en Auditoría; en otra práctica con presupuesto en Socio, Socio';
END $$;

-- ── S20: reabrir la OT, dejar Socio en 0 y cambiar el socio del encargo (D56) ──────────────
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.ov(28, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 10 AND pg_temp.cumcat(v, 'Director') = 4,
                      'S20 base: Socio 10 (socio del encargo) / Director 4 (otro Director)');

  PERFORM pg_temp.anon();
  UPDATE public.work_orders SET approval_status = 'Draft' WHERE wo_id = pg_temp.id('d1261215', 28);
  v := pg_temp.ov(28, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 10 AND pg_temp.cumcat(v, 'Director') = 4
                      AND v->'meta'->>'budget_status' = 'none',
                      'S20: reabrir la OT NO cambia la categoría (Socio sigue en 10), aunque el presupuesto vigente desaparece');

  PERFORM pg_temp.anon();
  UPDATE public.wo_budget_lines SET budgeted_hours = 0 WHERE wo_line_id = pg_temp.id('b3261215', 28 * 100 + 1);
  v := pg_temp.ov(28, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 0 AND pg_temp.cumcat(v, 'Director') = 14,
                      'S20: dejar Socio en 0 mueve incluso las horas ya cargadas a Director (10 + 4)');

  PERFORM pg_temp.anon();
  UPDATE public.wo_budget_lines SET budgeted_hours = 80 WHERE wo_line_id = pg_temp.id('b3261215', 28 * 100 + 1);
  UPDATE public.engagements SET partner_id = pg_temp.st(3) WHERE engagement_id = pg_temp.en(28);
  v := pg_temp.ov(28, NULL, NULL);
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 4 AND pg_temp.cumcat(v, 'Director') = 10 AND pg_temp.actual(v) = 14,
                      'S20: al cambiar el socio del encargo, st(3) pasa a Socio (4) y las horas del anterior vuelven a Director (10); total igual');
  RAISE NOTICE 'OK S20: reabrir la OT conserva Socio; Socio en 0 pasa a Director; el socio actual manda y el total no cambia';
END $$;

-- ── S11 (las cinco RPC): el mismo encargo y las mismas fechas dan la misma ejecución en
-- engagement_overview, engagement_hours_detail, portfolio_overview, partner_overview y
-- partner_overview_engagements (eng 29: 15 aprobadas + 3 pendientes; 2 rechazadas aparte) ─────────
DO $$
DECLARE
  ws date := pg_temp.week(-6);
  we date := pg_temp.week(0) + 6;
  v jsonb; d jsonb; c jsonb; p jsonb; pe jsonb; it jsonb;
BEGIN
  v := pg_temp.ov(29, ws, we);
  d := pg_temp.det(29, ws, we);
  PERFORM pg_temp.chk(pg_temp.actual(v) = 18
                      AND (v->'detail'->'budget'->>'approved_hours')::numeric = 15
                      AND (v->'detail'->'budget'->>'pending_hours')::numeric = 3,
                      'S11 Encargo: 18 ejecutadas = 15 aprobadas + 3 pendientes, obtuvo ' || (v->'detail'->'budget')::text);
  PERFORM pg_temp.chk(pg_temp.cumcat(v, 'Socio') = 5 AND pg_temp.cumcat(v, 'SQR') = 4 AND pg_temp.cumcat(v, 'Asistente') = 9
                      AND pg_temp.cumcat(v, 'Director') = 0,
                      'S11 Encargo: socio del encargo en Socio (5), SQR (4), Asistente (9), Director 0: ' || (v->'detail'->'category_totals')::text);
  PERFORM pg_temp.chk(pg_temp.detsum(d, 'approved') = 15 AND pg_temp.detsum(d, 'pending') = 3 AND pg_temp.detsum(d, 'rejected') = 2,
                      'S11 Detalle: 15 / 3 / 2 rechazadas sin sumar, obtuvo ' || (d->'rows')::text);

  -- Cartera: la tabla «Horas por encargo» y el KPI de avance de cartera (filtrados al cliente 2 = solo eng 29).
  PERFORM pg_temp.as_user(101);
  c := public.portfolio_overview(ws, we, 2026, ws, we, pg_temp.id('61261215', 2));
  SELECT i INTO it FROM jsonb_array_elements(c->'engagement_rows') i WHERE (i->>'engagement_id')::uuid = pg_temp.en(29);
  PERFORM pg_temp.chk(it IS NOT NULL AND (it->>'approved_hours')::numeric = 15 AND (it->>'pending_hours')::numeric = 3,
                      'S11 Cartera engagement_rows: 15 / 3, obtuvo ' || COALESCE(it::text, 'NULL'));
  PERFORM pg_temp.chk((c->'kpis'->'portfolio_progress'->>'approved')::numeric = 15
                      AND (c->'kpis'->'portfolio_progress'->>'pending')::numeric = 3,
                      'S11 Cartera portfolio_progress: 15 / 3, obtuvo ' || (c->'kpis'->'portfolio_progress')::text);

  -- Práctica: rentabilidad (horas del período, filtrado al gerente st(10) = solo eng 29) y la tabla de encargos.
  p := public.partner_overview(ws, we, NULL, NULL, pg_temp.st(10));
  PERFORM pg_temp.chk((p->'profitability'->'hours'->>'approved')::numeric = 15
                      AND (p->'profitability'->'hours'->>'pending')::numeric = 3
                      AND (p->'profitability'->'hours'->>'rejected')::numeric = 2,
                      'S11 Práctica partner_overview: 15 / 3 / 2 rechazadas, obtuvo ' || (p->'profitability'->'hours')::text);
  pe := public.partner_overview_engagements(ws, we, NULL, NULL, pg_temp.st(10));
  SELECT i INTO it FROM jsonb_array_elements(pe->'items') i WHERE (i->>'engagement_id')::uuid = pg_temp.en(29);
  PERFORM pg_temp.chk(it IS NOT NULL AND (it->>'approved_hours')::numeric = 15 AND (it->>'pending_hours')::numeric = 3
                      AND (it->>'rejected_hours')::numeric = 2,
                      'S11 Práctica partner_overview_engagements: 15 / 3 / 2, obtuvo ' || COALESCE(it::text, 'NULL'));
  RAISE NOTICE 'OK S11 (cinco RPC): eng 29 -> 15 aprobadas + 3 pendientes (18 ejecutadas) en Encargo, detalle, Cartera, Práctica y su tabla de encargos; las 2 rechazadas solo donde corresponde';
END $$;

-- ── S21: valor de las horas imputadas a Socio (D58). Con OT aprobada, la tarifa de Socio de la OT
-- (250); sin OT aprobada (OT reabierta, estado manual 4), la tarifa de Socio del catálogo (400) ─────
DO $$
DECLARE
  ws date := pg_temp.week(-6);
  we date := pg_temp.week(0) + 6;
  p jsonb;
BEGIN
  PERFORM pg_temp.anon();
  UPDATE public.work_orders SET approval_status = 'Draft' WHERE wo_id = pg_temp.id('d1261215', 31);

  PERFORM pg_temp.as_user(101);
  p := public.partner_overview(ws, we, NULL, NULL, pg_temp.st(4));      -- eng 30: OT aprobada
  PERFORM pg_temp.chk((p->'profitability'->'hours'->>'approved')::numeric = 10
                      AND (p->'profitability'->'money_bob'->>'hours_valued_approved')::numeric = 2500,
                      'S21 con OT aprobada: 10 h × tarifa de Socio de la OT (250) = 2.500, obtuvo ' || (p->'profitability')::text);
  p := public.partner_overview(ws, we, NULL, NULL, pg_temp.st(9));      -- eng 31: OT no aprobada
  PERFORM pg_temp.chk((p->'profitability'->'hours'->>'approved')::numeric = 10
                      AND (p->'profitability'->'money_bob'->>'hours_valued_approved')::numeric = 4000,
                      'S21 sin OT aprobada: 10 h × tarifa de Socio del catálogo (400) = 4.000, obtuvo ' || (p->'profitability')::text);
  RAISE NOTICE 'OK S21: horas imputadas a Socio valoradas con la tarifa de Socio de la OT (2.500) o, sin OT aprobada, del catálogo (4.000)';
END $$;

-- ── S23: engagement_hours_export (Excel del detalle de horas) ──────────────────────────────
-- Mismas horas que engagement_hours_detail; solo approved/pending/rejected (ni borradores,
-- ni proyecciones, ni D37); revisor y fecha solo en aprobadas/rechazadas; orden fijo; rango
-- obligatorio; sesión y permiso exigidos; anon no ejecuta.
CREATE FUNCTION pg_temp.exp(p_e integer, p_s date, p_f date) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_user(101);
  RETURN public.engagement_hours_export(pg_temp.en(p_e), p_s, p_f);
END $$;
CREATE FUNCTION pg_temp.expsum(x jsonb, p_state text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM((e->>'hours')::numeric), 0) FROM jsonb_array_elements(x->'entries') e WHERE e->>'state' = p_state
$$;

-- S23a: en TODOS los encargos del fixture, aprobadas / pendientes / rechazadas = engagement_hours_detail.
DO $$
DECLARE r record; x jsonb; d jsonb; n int := 0;
BEGIN
  FOR r IN SELECT engagement_id FROM public.engagements WHERE engagement_code LIKE 'S261215-%' ORDER BY engagement_code LOOP
    PERFORM pg_temp.as_user(101);
    d := public.engagement_hours_detail(r.engagement_id, pg_temp.week(-60), pg_temp.week(20));
    x := public.engagement_hours_export(r.engagement_id, pg_temp.week(-60), pg_temp.week(20));
    PERFORM pg_temp.chk(pg_temp.expsum(x, 'approved') = pg_temp.detsum(d, 'approved')
                        AND pg_temp.expsum(x, 'pending') = pg_temp.detsum(d, 'pending')
                        AND pg_temp.expsum(x, 'rejected') = pg_temp.detsum(d, 'rejected'),
                        'S23a ' || (x->'meta'->>'engagement_code') || ': el export debía sumar lo mismo que el detalle');
    n := n + 1;
  END LOOP;
  PERFORM pg_temp.chk(n >= 40, 'S23a: se esperaban al menos 40 encargos del fixture, hubo ' || n);
  RAISE NOTICE 'OK S23a: export = detalle (aprobadas, pendientes, rechazadas) en los % encargos del fixture', n;
END $$;

-- S23b: eng 29 (15 aprobadas + 3 pendientes + 2 rechazadas): estados, borradores/proyecciones/D37 fuera.
DO $$
DECLARE
  ws date := pg_temp.week(-6);
  we date := pg_temp.week(0) + 6;
  x jsonb; n_bad int; n_all int;
BEGIN
  x := pg_temp.exp(29, ws, we);
  PERFORM pg_temp.chk(pg_temp.expsum(x, 'approved') = 15 AND pg_temp.expsum(x, 'pending') = 3 AND pg_temp.expsum(x, 'rejected') = 2,
                      'S23b: 15 / 3 / 2, obtuvo ' || (x->'entries')::text);
  SELECT count(*) INTO n_bad
    FROM jsonb_array_elements(x->'entries') e
    JOIN fx_state fs ON fs.time_id = (e->>'time_id')::uuid
   WHERE fs.state IN ('saved', 'forecast', 'noline', 'pending_retired');
  PERFORM pg_temp.chk(n_bad = 0, 'S23b: no deben viajar borradores, proyecciones ni enviadas sin línea: ' || n_bad);
  PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'entries') e WHERE e->>'state' NOT IN ('approved', 'pending', 'rejected')),
                      'S23b: solo approved / pending / rejected');
  -- Todas las cargas aprobadas/pendientes/rechazadas del fixture en ese rango están, una vez cada una.
  SELECT count(*) INTO n_all FROM public.time_entries te JOIN fx_state fs ON fs.time_id = te.time_id
   WHERE te.engagement_id = pg_temp.en(29) AND te.date_worked BETWEEN ws AND we
     AND fs.state IN ('approved', 'approved_nullfc', 'approved_retired', 'pending', 'rejected');
  PERFORM pg_temp.chk(jsonb_array_length(x->'entries') = n_all
                      AND (SELECT count(DISTINCT e->>'time_id') FROM jsonb_array_elements(x->'entries') e) = n_all,
                      'S23b: una fila por carga real; esperaba ' || n_all || ', hubo ' || jsonb_array_length(x->'entries'));
  RAISE NOTICE 'OK S23b: eng 29 -> 15 / 3 / 2, una fila por carga (%), sin borradores ni D37', n_all;
END $$;

-- S23c: revisor y fecha de revisión solo en aprobadas y rechazadas; la pendiente no los trae.
DO $$
DECLARE
  ws date := pg_temp.week(-6);
  we date := pg_temp.week(0) + 6;
  x jsonb; v_name text;
BEGIN
  PERFORM pg_temp.anon();
  UPDATE public.timesheet_line_approvals SET approved_by = pg_temp.st(102)
   WHERE engagement_id = pg_temp.en(29) AND status = 'approved';
  SELECT first_name || ' ' || last_name INTO v_name FROM public.staff WHERE staff_id = pg_temp.st(102);
  x := pg_temp.exp(29, ws, we);
  PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'entries') e
                                   WHERE e->>'state' = 'approved'
                                     AND (e->>'reviewed_by_name' IS DISTINCT FROM v_name OR e->>'reviewed_at' IS NULL)),
                      'S23c: toda aprobada trae el nombre completo del revisor (' || v_name || ') y su fecha: ' || (x->'entries')::text);
  PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'entries') e
                                   WHERE e->>'state' = 'pending'
                                     AND (e->>'reviewed_by_name' IS NOT NULL OR e->>'reviewed_at' IS NOT NULL)),
                      'S23c: la pendiente no trae revisor ni fecha');
  PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'entries') e
                                   WHERE e->>'state' = 'rejected' AND e->>'reviewed_by_name' IS NOT NULL),
                      'S23c: la rechazada del fixture no tiene revisor asignado');
  RAISE NOTICE 'OK S23c: revisor (%) y fecha en aprobadas; sin revisor ni fecha en pendientes', v_name;
END $$;

-- S23d: orden de entries = fecha, persona, código de actividad, time_id.
DO $$
DECLARE
  x jsonb; v_got text; v_want text;
BEGIN
  x := pg_temp.exp(29, pg_temp.week(-6), pg_temp.week(0) + 6);
  SELECT string_agg(e->>'time_id', ',' ORDER BY ord) INTO v_got
    FROM jsonb_array_elements(x->'entries') WITH ORDINALITY t(e, ord);
  SELECT string_agg(e->>'time_id', ',' ORDER BY e->>'date_worked', e->>'staff_name', e->>'activity_code', e->>'time_id') INTO v_want
    FROM jsonb_array_elements(x->'entries') e;
  PERFORM pg_temp.chk(v_got = v_want, 'S23d: entries debía venir ordenado por fecha, persona, actividad y time_id');
  PERFORM pg_temp.chk((SELECT bool_and(e->>'week_start' = date_trunc('week', (e->>'date_worked')::date)::date::text)
                         FROM jsonb_array_elements(x->'entries') e),
                      'S23d: week_start es el lunes de la semana de date_worked');
  RAISE NOTICE 'OK S23d: entries ordenado por fecha, persona, actividad y time_id; week_start = lunes';
END $$;

-- S23e: meta y categorías: la suma del presupuesto = el del resumen y cada categoría de las horas aparece.
DO $$
DECLARE
  ws date := pg_temp.week(-6);
  we date := pg_temp.week(0) + 6;
  x jsonb; v jsonb;
BEGIN
  x := pg_temp.exp(29, ws, we);
  v := pg_temp.ov(29, ws, we);
  PERFORM pg_temp.chk((x->'meta'->>'selected_accessible')::boolean
                      AND x->'meta'->>'engagement_code' = (v->'meta'->>'engagement_code')
                      AND x->'meta'->>'period_start' = ws::text AND x->'meta'->>'period_end' = we::text
                      AND x->'meta'->>'budget_status' = (v->'meta'->>'budget_status')
                      AND (x->'meta'->>'generated_at') ~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$',
                      'S23e: meta del export, obtuvo ' || (x->'meta')::text);
  PERFORM pg_temp.chk((SELECT COALESCE(SUM((c->>'budget_hours')::numeric), 0) FROM jsonb_array_elements(x->'categories') c)
                      = COALESCE((v->'detail'->'budget'->>'budget_hours')::numeric, 0),
                      'S23e: Σ presupuesto por categoría = presupuesto del resumen: ' || (x->'categories')::text);
  PERFORM pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'entries') e
                                   WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'categories') c
                                                      WHERE c->>'category_name' IS NOT DISTINCT FROM e->>'category_name')),
                      'S23e: toda categoría de las horas está en categories');
  PERFORM pg_temp.chk((SELECT COUNT(*) = COUNT(DISTINCT c->>'category_id') FROM jsonb_array_elements(x->'categories') c),
                      'S23e: una fila por categoría');
  RAISE NOTICE 'OK S23e: meta, categorías (Σ presupuesto = resumen) y cobertura de las categorías de las horas';
END $$;

-- S23f: rango obligatorio, sesión, permiso, alcance y privilegios.
DO $$
DECLARE
  x jsonb; r record; v_n int;
BEGIN
  PERFORM pg_temp.as_user(101);
  BEGIN
    PERFORM public.engagement_hours_export(pg_temp.en(29), NULL, pg_temp.week(0));
    RAISE EXCEPTION 'FAIL: fecha inicial nula debía dar INVALID_RANGE';
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk(SQLERRM = 'INVALID_RANGE', 'S23f: nula -> INVALID_RANGE, obtuvo ' || SQLERRM);
  END;
  BEGIN
    PERFORM public.engagement_hours_export(pg_temp.en(29), pg_temp.week(0), NULL);
    RAISE EXCEPTION 'FAIL: fecha final nula debía dar INVALID_RANGE';
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk(SQLERRM = 'INVALID_RANGE', 'S23f: nula -> INVALID_RANGE, obtuvo ' || SQLERRM);
  END;
  BEGIN
    PERFORM public.engagement_hours_export(pg_temp.en(29), pg_temp.week(0), pg_temp.week(-1));
    RAISE EXCEPTION 'FAIL: rango invertido debía dar INVALID_RANGE';
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk(SQLERRM = 'INVALID_RANGE', 'S23f: invertido -> INVALID_RANGE, obtuvo ' || SQLERRM);
  END;

  -- Sin sesión.
  PERFORM pg_temp.anon();
  BEGIN
    PERFORM public.engagement_hours_export(pg_temp.en(29), pg_temp.week(-6), pg_temp.week(0));
    RAISE EXCEPTION 'FAIL: sin sesión debía dar FORBIDDEN';
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk(SQLERRM LIKE 'FORBIDDEN: no session%', 'S23f: sin sesión, obtuvo ' || SQLERRM);
  END;

  -- Usuario sin rol (sin dashboard.engagement.read).
  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', 'a1261215-0000-4000-8000-000000000199', 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.engagement_hours_export(pg_temp.en(29), pg_temp.week(-6), pg_temp.week(0));
    RAISE EXCEPTION 'FAIL: sin permiso debía dar FORBIDDEN';
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk(SQLERRM LIKE 'FORBIDDEN: dashboard.engagement.read%', 'S23f: sin permiso, obtuvo ' || SQLERRM);
  END;

  -- Fuera de alcance: los roles sin acceso a un encargo reciben listas vacías, sin excepción.
  PERFORM pg_temp.as_user(103);
  v_n := 0;
  FOR r IN SELECT engagement_id FROM public.engagements
            WHERE engagement_code LIKE 'S261215-S12-%' AND NOT public.can_read_engagement_dashboard(engagement_id) LOOP
    x := public.engagement_hours_export(r.engagement_id, pg_temp.week(-6), pg_temp.week(0));
    PERFORM pg_temp.chk(NOT (x->'meta'->>'selected_accessible')::boolean
                        AND jsonb_array_length(x->'entries') = 0 AND jsonb_array_length(x->'categories') = 0,
                        'S23f: sin acceso no se filtra nada: ' || x::text);
    v_n := v_n + 1;
  END LOOP;
  PERFORM pg_temp.chk(v_n > 0, 'S23f: el socio (103) debía tener encargos S12 sin acceso para probar');

  PERFORM pg_temp.chk(NOT has_function_privilege('anon', 'public.engagement_hours_export(uuid, date, date)', 'EXECUTE')
                      AND has_function_privilege('authenticated', 'public.engagement_hours_export(uuid, date, date)', 'EXECUTE'),
                      'S23f: anon no ejecuta, authenticated sí');
  RAISE NOTICE 'OK S23f: INVALID_RANGE (nula/invertida), FORBIDDEN sin sesión y sin permiso, sin acceso = listas vacías, anon sin EXECUTE';
END $$;

-- ── S23g (MF-05): el export trae lo ACUMULADO del encargo, no solo lo exportado ───────────────
-- eng 8: 1.000 presupuestadas, 800 anteriores + 150 del período. Exportando solo el período:
-- entries suma 150, pero la categoría trae cumulative_hours = 950 y meta.cumulative_through = corte.
DO $$
DECLARE x jsonb; c jsonb;
BEGIN
  x := pg_temp.exp(8, pg_temp.week(-10), pg_temp.week(-10) + 6);
  SELECT i INTO c FROM jsonb_array_elements(x->'categories') i WHERE i->>'category_name' = 'Asistente';
  PERFORM pg_temp.chk(pg_temp.expsum(x, 'approved') = 150
                      AND (c->>'budget_hours')::numeric = 1000
                      AND (c->>'cumulative_hours')::numeric = 950
                      AND (x->'meta'->>'cumulative_through')::date = pg_temp.week(0) + 6
                      AND (x->'meta'->>'cumulative_from') IS NOT NULL,
                      'S23g: 150 exportadas, acumulado 950 de 1.000 y corte al domingo actual: ' || (x->'meta')::text || ' ' || COALESCE(c::text, 'NULL'));
  -- Sin presupuesto vigente (eng 9: OT reabierta en S7): el acumulado sigue viajando.
  x := pg_temp.exp(9, pg_temp.week(-6), pg_temp.week(0));
  SELECT i INTO c FROM jsonb_array_elements(x->'categories') i WHERE i->>'category_name' = 'Asistente';
  PERFORM pg_temp.chk(x->'meta'->>'budget_status' = 'none' AND (c->>'cumulative_hours')::numeric = 10
                      AND (c->>'budget_hours')::numeric = 0,
                      'S23g sin presupuesto vigente: budget_status none, presupuesto 0, acumulado 10: ' || COALESCE(c::text, 'NULL'));
  RAISE NOTICE 'OK S23g: engagement_hours_export trae el acumulado [inicio, corte] por categoría y el corte, independiente del rango exportado';
END $$;

-- ── S23h (R2-02): el acumulado del Excel usa el MISMO corte que engagement_overview ─────────────
DO $$
DECLARE x jsonb; v jsonb; c jsonb;
BEGIN
  x := pg_temp.exp(46, pg_temp.week(0), pg_temp.week(2) + 6);
  v := pg_temp.ov(46, NULL, NULL);
  SELECT i INTO c FROM jsonb_array_elements(x->'categories') i WHERE i->>'category_name' = 'Asistente';
  PERFORM pg_temp.chk(pg_temp.expsum(x, 'approved') = 7
                      AND (c->>'budget_hours')::numeric = 50
                      AND (c->>'cumulative_hours')::numeric = 0
                      AND (v->'detail'->'budget'->>'cumulative_hours')::numeric = 0
                      AND (x->'meta'->>'cumulative_through')::date = (v->'meta'->>'cumulative_through')::date,
                      'S23h: 7 h exportadas pero acumulado 0 y el mismo corte que Encargo: ' || (x->'meta')::text || ' ' || COALESCE(c::text, 'NULL'));
  RAISE NOTICE 'OK S23h: un encargo que empieza en el futuro no consume presupuesto en el Excel, igual que en Encargo';
END $$;

-- ── S24 (MF-07, DH-03): tarifa de SQR con la línea en 0 h -> catálogo ──────────────────────────
DO $$
DECLARE
  ws date := pg_temp.week(-6);
  we date := pg_temp.week(0) + 6;
  p jsonb;
BEGIN
  PERFORM pg_temp.as_user(101);
  p := public.partner_overview(ws, we, NULL, NULL, pg_temp.st(12));      -- eng 41: línea de 0 h a 777
  PERFORM pg_temp.chk((p->'profitability'->'hours'->>'approved')::numeric = 10
                      AND (p->'profitability'->'money_bob'->>'hours_valued_approved')::numeric = 5000,
                      'S24 línea SQR de 0 h: 10 h × catálogo SQR (500) = 5.000, no 777: ' || (p->'profitability')::text);
  p := public.partner_overview(ws, we, NULL, NULL, pg_temp.st(13));      -- eng 42: línea de 10 h a 777
  PERFORM pg_temp.chk((p->'profitability'->'money_bob'->>'hours_valued_approved')::numeric = 7770,
                      'S24 línea SQR con presupuesto: 10 h × tarifa de la OT (777) = 7.770: ' || (p->'profitability')::text);
  p := public.partner_overview(ws, we, NULL, NULL, pg_temp.st(7));       -- eng 43: sin línea de SQR
  PERFORM pg_temp.chk((p->'profitability'->'money_bob'->>'hours_valued_approved')::numeric = 5000,
                      'S24 sin línea de SQR: 10 h × catálogo SQR (500) = 5.000: ' || (p->'profitability')::text);
  RAISE NOTICE 'OK S24: SQR sin línea o con línea de 0 h -> catálogo (5.000); con presupuesto -> tarifa de la OT (7.770)';
END $$;

-- ── S25 (SF-02): KPI de SQR solo de Auditoría en presupuesto, conteo y lista ──────────────────
DO $$
DECLARE
  ws date := pg_temp.week(-6);
  we date := pg_temp.week(0) + 6;
  p jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.as_user(101);
  p := public.partner_overview(ws, we, NULL, NULL, NULL);
  k := p->'kpis'->'my_sqr_hours';
  PERFORM pg_temp.chk((k->>'budget')::numeric = 6 AND (k->>'engagement_count')::int = 1
                      AND jsonb_array_length(k->'engagements') = 1
                      AND (k->'engagements'->0->>'engagement_id')::uuid = pg_temp.en(44),
                      'S25: SQR designado en Auditoría (6 h) y en la práctica 2 (9 h): solo cuenta el de Auditoría: ' || k::text);
  RAISE NOTICE 'OK S25: my_sqr_hours -- presupuesto 6, 1 encargo y 1 fila de lista (la designación SQR de otra práctica no aplica)';
END $$;

DO $$
BEGIN
  RAISE NOTICE '261215 HORAS USADAS: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
