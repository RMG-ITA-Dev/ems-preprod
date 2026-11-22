-- Administrativos por sociedad en la carga de horas (2026-11-20).
--
-- Regla: en un encargo no-Cliente (funcion 0/2/3) solo carga horas quien es de su sociedad, lo creó, es su Gerente o
-- Socio, o tiene una asignación no cancelada en él. admin, hr_manager y hr_analyst cargan en cualquiera. Los encargos de
-- Cliente quedan abiertos (engagements.society_id es NOT NULL: no hay administrativos sin sociedad). Lo aplican can_log_administrative_engagement() en
-- list_loggable_engagements() (qué se ve) y el trigger enforce_administrative_engagement_society() en time_entries y
-- timer_entries (qué se guarda). Sin sesión (ETL/cron) y con rol admin el trigger no bloquea; editar las horas de una
-- fila existente tampoco.
--
-- DÓNDE CORRE: supabase/tests/local/run-rls-tests.sh. Transacción única, SIEMPRE hace ROLLBACK. Corre como dueño: la
-- RLS no se evalúa, los triggers BEFORE sí; la identidad sale de request.jwt.claims (auth.uid()).
--
-- Fixture: ids con prefijo 0a5c1120. P = Ruizmier Pelaez, J = Ruizmier Jauregui.
--   S1 senior de P · S2 senior de J (asignación CANCELADA en EP) · S3 senior de J asignado a EP · S4 senior de J,
--   Gerente de EP · S5 hr_analyst de J · S6 admin de J.
--   EP administrativo de P · EC Cliente de P con OT aprobada · EF administrativo de P configurado como encargo de feriados.

BEGIN;

INSERT INTO auth.users (id)
SELECT ('a5c11200-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid FROM generate_series(1, 6) n;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a5c11200-0000-4000-8000-000000000001', 'senior', 'senior'),
  ('a5c11200-0000-4000-8000-000000000002', 'senior', 'senior'),
  ('a5c11200-0000-4000-8000-000000000003', 'senior', 'senior'),
  ('a5c11200-0000-4000-8000-000000000004', 'senior', 'senior'),
  ('a5c11200-0000-4000-8000-000000000005', 'staff',  'hr_analyst'),
  ('a5c11200-0000-4000-8000-000000000006', 'admin',  'admin');

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
SELECT ('5a5c1120-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       ('a5c11200-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       'ADMSOC', 'Staff' || n, true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society
         WHERE name = CASE WHEN n = 1 THEN 'Ruizmier Pelaez S.R.L.' ELSE 'Ruizmier Jauregui S.R.L.' END),
       40, '2020-01-01', 'La Paz'
  FROM generate_series(1, 6) n;

INSERT INTO public.categories (category_id, category_name, practica_id)
VALUES ('ca5c1120-0000-4000-8000-000000000001', 'ADMSOC Cat', (SELECT practica_id FROM public.practicas WHERE code = 1));

INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
  ('6a5c1120-0000-4000-8000-000000000001', 'ADMSOC Cliente', 'ADMSOC-1');

-- Sin triggers: el de 0722-160 exige el cliente interno de la sociedad y recompute_engagement_finalization() movería
-- el estado; aquí solo importa quién puede cargar. activity_required = true evita depender de ADM_ACTIVITY_ID.
SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, status, funcion,
                                work_order_required, activity_required, partner_approval_status,
                                start_date, end_date, fecha_cierre, anio_fiscal, society_id, manager_id)
VALUES
  ('7a5c1120-0000-4000-8000-0000000000e1', '6a5c1120-0000-4000-8000-000000000001', 'ADMSOC EP', 'ADMSOC-EP', 'active', 0,
   false, true, 'approved', '2026-01-01', '2099-12-31', '2099-12-31', 2099,
   (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), '5a5c1120-0000-4000-8000-000000000004'),
  ('7a5c1120-0000-4000-8000-0000000000e3', '6a5c1120-0000-4000-8000-000000000001', 'ADMSOC EC', 'ADMSOC-EC', 'active', 1,
   true, true, NULL, '2026-01-01', '2099-12-31', '2099-12-31', 2099,
   (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), NULL),
  ('7a5c1120-0000-4000-8000-0000000000e4', '6a5c1120-0000-4000-8000-000000000001', 'ADMSOC EF', 'ADMSOC-EF', 'active', 0,
   false, true, 'approved', '2026-01-01', '2099-12-31', '2099-12-31', 2099,
   (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), NULL);
INSERT INTO public.global_settings (setting_key, setting_value) VALUES ('HOLIDAY_ENGAGEMENT_ID', '7a5c1120-0000-4000-8000-0000000000e4')
ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, risk_status) VALUES
  ('8a5c1120-0000-4000-8000-0000000000e3', '7a5c1120-0000-4000-8000-0000000000e3', 'BOB', 'High', 'Approved', 'Approved');
INSERT INTO public.engagement_assignments (engagement_id, staff_id, start_date, end_date, status, category_id)
VALUES
  ('7a5c1120-0000-4000-8000-0000000000e1', '5a5c1120-0000-4000-8000-000000000002', '2026-01-01', '2026-01-31', 'CANCELLED',
   'ca5c1120-0000-4000-8000-000000000001'),
  ('7a5c1120-0000-4000-8000-0000000000e1', '5a5c1120-0000-4000-8000-000000000003', '2026-01-01', '2026-01-31', 'PROPOSED',
   'ca5c1120-0000-4000-8000-000000000001');
SET LOCAL session_replication_role = origin;

INSERT INTO public.activity_codes (activity_code, description, is_system, practica_id)
VALUES ('ADMSOC-ACT', 'Harness Activity ADMSOC', true, NULL)
ON CONFLICT (activity_code) WHERE (is_active = true) DO NOTHING;

-- Intenta una hora como p_sub (NULL = sin sesión) para p_staff; devuelve NULL si entró o el mensaje de error.
CREATE FUNCTION pg_temp.try_hour(p_sub text, p_staff int, p_engagement text, p_date date) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '' ELSE json_build_object('sub', p_sub, 'role', 'authenticated')::text END, true);
  INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, is_forecast)
  VALUES (('5a5c1120-0000-4000-8000-' || lpad(p_staff::text, 12, '0'))::uuid,
          ('7a5c1120-0000-4000-8000-0000000000' || p_engagement)::uuid,
          (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'ADMSOC-ACT' AND is_active),
          p_date, 1, false);
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.sub(n int) RETURNS text LANGUAGE sql AS $$
  SELECT 'a5c11200-0000-4000-8000-' || lpad(n::text, 12, '0')
$$;

CREATE FUNCTION pg_temp.expect_ok(p_label text, p_err text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL %: debía guardarse, dio: %', p_label, p_err;
  END IF;
  RAISE NOTICE 'OK %', p_label;
END $$;

CREATE FUNCTION pg_temp.expect_blocked(p_label text, p_err text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE 'ADMIN_ENGAGEMENT_SOCIETY%' THEN
    RAISE EXCEPTION 'FAIL %: debía rechazarse con ADMIN_ENGAGEMENT_SOCIETY, dio: %', p_label, COALESCE(p_err, 'OK');
  END IF;
  RAISE NOTICE 'OK %', p_label;
END $$;

-- Códigos de list_loggable_engagements() como p_sub, solo del fixture.
CREATE FUNCTION pg_temp.loggable(p_sub text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
  SELECT string_agg(engagement_code, ',' ORDER BY engagement_code) INTO v
    FROM public.list_loggable_engagements(DATE '2026-03-10') WHERE engagement_code LIKE 'ADMSOC-%';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN COALESCE(v, '');
END $$;

DO $$
DECLARE
  v_err text;
  v_list text;
BEGIN
  -- Guardado (time_entries) ───────────────────────────────────────────────────────────────────────────────────────
  PERFORM pg_temp.expect_ok('(1) S1 de P carga en el administrativo de P',
    pg_temp.try_hour(pg_temp.sub(1), 1, 'e1', '2026-03-10'));
  PERFORM pg_temp.expect_blocked('(2) S2 de J no carga en el administrativo de P (su asignación está cancelada)',
    pg_temp.try_hour(pg_temp.sub(2), 2, 'e1', '2026-03-10'));
  PERFORM pg_temp.expect_ok('(3) S3 de J carga en el administrativo de P porque tiene asignación (fuera de sus fechas)',
    pg_temp.try_hour(pg_temp.sub(3), 3, 'e1', '2026-03-10'));
  PERFORM pg_temp.expect_ok('(4) S4 de J carga en el administrativo de P porque es su Gerente',
    pg_temp.try_hour(pg_temp.sub(4), 4, 'e1', '2026-03-10'));
  PERFORM pg_temp.expect_ok('(5) hr_analyst de J carga en el administrativo de P',
    pg_temp.try_hour(pg_temp.sub(5), 5, 'e1', '2026-03-10'));
  PERFORM pg_temp.expect_ok('(6) admin carga por S2 en el administrativo de P',
    pg_temp.try_hour(pg_temp.sub(6), 2, 'e1', '2026-03-10'));
  PERFORM pg_temp.expect_ok('(7) S2 de J carga en el encargo de feriados aunque sea administrativo de P',
    pg_temp.try_hour(pg_temp.sub(2), 2, 'e4', '2026-03-10'));
  PERFORM pg_temp.expect_ok('(8) S2 carga en un encargo de Cliente de P',
    pg_temp.try_hour(pg_temp.sub(2), 2, 'e3', '2026-03-10'));
  PERFORM pg_temp.expect_ok('(9) sin sesión (ETL/cron) se guarda la hora de S2 en el administrativo de P',
    pg_temp.try_hour(NULL, 2, 'e1', '2026-03-11'));

  -- (10) S2 edita las horas de su fila ya guardada en EP: no se bloquea.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.sub(2), 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.time_entries SET hours_logged = 2
     WHERE staff_id = '5a5c1120-0000-4000-8000-000000000002'
       AND engagement_id = '7a5c1120-0000-4000-8000-0000000000e1' AND date_worked = '2026-03-10';
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.expect_ok('(10) S2 edita las horas de una fila existente en el administrativo de P', v_err);

  -- (10b) Review del PR: S2 mueve su fila vieja en EP a otro día: equivale a cargar ese día, se bloquea.
  BEGIN
    UPDATE public.time_entries SET date_worked = '2026-03-13'
     WHERE staff_id = '5a5c1120-0000-4000-8000-000000000002'
       AND engagement_id = '7a5c1120-0000-4000-8000-0000000000e1' AND date_worked = '2026-03-10';
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.expect_blocked('(10b) S2 no mueve a otro día su fila vieja del administrativo de P', v_err);

  -- (11) S2 mueve su fila de Cliente al administrativo de P: se bloquea.
  BEGIN
    UPDATE public.time_entries SET engagement_id = '7a5c1120-0000-4000-8000-0000000000e1', date_worked = '2026-03-12'
     WHERE staff_id = '5a5c1120-0000-4000-8000-000000000002'
       AND engagement_id = '7a5c1120-0000-4000-8000-0000000000e3';
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.expect_blocked('(11) S2 no mueve una fila al administrativo de P', v_err);

  -- (12) Tracker: S2 no inicia un timer en el administrativo de P; S1 sí.
  BEGIN
    INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at)
    VALUES ('5a5c1120-0000-4000-8000-000000000002', '7a5c1120-0000-4000-8000-0000000000e1',
            (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'ADMSOC-ACT' AND is_active),
            TIMESTAMPTZ '2026-03-10 14:00:00+00');
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.expect_blocked('(12a) S2 no inicia un timer en el administrativo de P', v_err);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.sub(1), 'role', 'authenticated')::text, true);
  BEGIN
    INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at)
    VALUES ('5a5c1120-0000-4000-8000-000000000001', '7a5c1120-0000-4000-8000-0000000000e1',
            (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'ADMSOC-ACT' AND is_active),
            TIMESTAMPTZ '2026-03-10 14:00:00+00');
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.expect_ok('(12b) S1 inicia un timer en el administrativo de P', v_err);

  -- (12c/12d) Review del PR: un timer viejo de S2 en EP (creado sin sesión, como antes del cambio) no se mueve a
  -- otro día, pero sí se puede cerrar (ended_at no dispara el guard).
  INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at)
  VALUES ('5a5c1120-0000-4000-8000-000000000002', '7a5c1120-0000-4000-8000-0000000000e1',
          (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'ADMSOC-ACT' AND is_active),
          TIMESTAMPTZ '2026-03-11 14:00:00+00');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.sub(2), 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.timer_entries SET started_at = TIMESTAMPTZ '2026-03-12 14:00:00+00'
     WHERE staff_id = '5a5c1120-0000-4000-8000-000000000002'
       AND started_at = TIMESTAMPTZ '2026-03-11 14:00:00+00';
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.expect_blocked('(12c) S2 no mueve a otro día su timer viejo del administrativo de P', v_err);
  BEGIN
    UPDATE public.timer_entries SET ended_at = TIMESTAMPTZ '2026-03-11 15:00:00+00'
     WHERE staff_id = '5a5c1120-0000-4000-8000-000000000002'
       AND started_at = TIMESTAMPTZ '2026-03-11 14:00:00+00';
    v_err := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.expect_ok('(12d) S2 cierra su timer viejo del administrativo de P', v_err);

  -- Selector (list_loggable_engagements) ─────────────────────────────────────────────────────────────────────────
  v_list := pg_temp.loggable(pg_temp.sub(1));
  IF v_list <> 'ADMSOC-EC,ADMSOC-EF,ADMSOC-EP' THEN
    RAISE EXCEPTION 'FAIL (13): S1 de P debía ver EC, EF y EP, vio: %', v_list;
  END IF;
  RAISE NOTICE 'OK (13) S1 de P ve el administrativo de P';
  v_list := pg_temp.loggable(pg_temp.sub(2));
  IF v_list <> 'ADMSOC-EC,ADMSOC-EF' THEN
    RAISE EXCEPTION 'FAIL (14): S2 de J debía ver EC y EF (no EP), vio: %', v_list;
  END IF;
  RAISE NOTICE 'OK (14) S2 de J no ve el administrativo de P; sí el de Cliente y el de feriados';
  v_list := pg_temp.loggable(pg_temp.sub(3));
  IF v_list <> 'ADMSOC-EC,ADMSOC-EF,ADMSOC-EP' THEN
    RAISE EXCEPTION 'FAIL (15): S3 asignado debía ver EP, vio: %', v_list;
  END IF;
  RAISE NOTICE 'OK (15) S3 de J asignado ve el administrativo de P';

  -- (17) Review del PR: S2 ya tiene horas en EP (las cargó el admin en (6)). EP no está en su lista cargable, pero
  -- list_own_engagement_labels() le devuelve nombre, funcion y practica para nombrar y validar esa fila.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.sub(2), 'role', 'authenticated')::text, true);
  SELECT string_agg(engagement_code || ':' || COALESCE(funcion::text, 'null'), ',') INTO v_list
    FROM public.list_own_engagement_labels(ARRAY['7a5c1120-0000-4000-8000-0000000000e1']::uuid[]);
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_list IS DISTINCT FROM 'ADMSOC-EP:0' THEN
    RAISE EXCEPTION 'FAIL (17): list_own_engagement_labels debía devolver EP con funcion 0 a S2, devolvió: %', v_list;
  END IF;
  RAISE NOTICE 'OK (17) S2 recibe nombre y funcion de EP, donde ya tiene horas, para validar la fila';

  -- Grants: el helper y el trigger no se exponen por PostgREST.
  IF has_function_privilege('anon', 'public.can_log_administrative_engagement(uuid, uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.can_log_administrative_engagement(uuid, uuid, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.enforce_administrative_engagement_society()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.enforce_administrative_engagement_society()', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL (16): anon o authenticated pueden ejecutar el helper o el trigger';
  END IF;
  RAISE NOTICE 'OK (16) helper y trigger sin EXECUTE para anon/authenticated';
END
$$;

ROLLBACK;

\echo 'ADMINISTRATIVOS SOCIEDAD HORAS: ALL CHECKS PASSED'
