-- 1113-235 — Actividades de Auditoría según el rol del usuario (trigger enforce_audit_activity_role, cero_02/cero_04)
--
-- Corre desde supabase/tests/local/run-rls-tests.sh. Transacción única, SIEMPRE hace ROLLBACK. Salida de éxito: una
-- NOTICE por chequeo, terminando en "1113-235 AUDIT ACTIVITY ROLE: ALL CHECKS PASSED (rolled back)".
--
-- Regla, en encargos de cliente de Auditoría (funcion = 1, practica = 1), según el rol del DUEÑO de la hora:
--   ita_* -> solo specialty 'ita'; tax_* -> solo 'tax'; admin -> todas; resto (o sin rol) -> solo las generales.
-- El trigger corre como cualquier otro BEFORE trigger: no depende de RLS, así que la suite corre como owner.
--
-- Fixture world (ids con prefijo 235):
--   Staff: ITA (ita_senior), TAX (tax_manager), GEN (manager), ADM (admin), NOR (sin user_roles).
--   Encargos: AUD (cliente, Auditoría), TAXP (cliente, práctica TAX), ADMN (administrativo, funcion 0).
--   Actividades: G1 (AUD general), I1 (AUD ita), T1 (AUD tax), X1 (TAX general), SYS (sistema).

BEGIN;

INSERT INTO public.practicas (code, name, abbreviation, allows_rates_activities, is_active) VALUES
  (1, 'Auditoría', 'AUD', true, true),
  (3, 'Tax & Advisory', 'TAX', true, true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
  ('c1235000-0000-4000-8000-000000000001', '235 Cliente', '235-TAX-001');

INSERT INTO auth.users (id) VALUES
  ('a0235000-0000-4000-8000-00000000000a'), ('a0235000-0000-4000-8000-00000000000b'),
  ('a0235000-0000-4000-8000-00000000000c'), ('a0235000-0000-4000-8000-00000000000d'),
  ('a0235000-0000-4000-8000-00000000000e');

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0235000-0000-4000-8000-00000000000a', 'senior',  'ita_senior'),
  ('a0235000-0000-4000-8000-00000000000b', 'manager', 'tax_manager'),
  ('a0235000-0000-4000-8000-00000000000c', 'manager', 'manager'),
  ('a0235000-0000-4000-8000-00000000000d', 'admin',   'admin');
-- ...e: sin fila en user_roles.

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, practica_id, society_id)
SELECT v.staff_id::uuid, v.user_id::uuid, v.first_name, '235',
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society ORDER BY name LIMIT 1)
FROM (VALUES
  ('50235000-0000-4000-8000-00000000000a', 'a0235000-0000-4000-8000-00000000000a', 'ITA'),
  ('50235000-0000-4000-8000-00000000000b', 'a0235000-0000-4000-8000-00000000000b', 'TAX'),
  ('50235000-0000-4000-8000-00000000000c', 'a0235000-0000-4000-8000-00000000000c', 'GEN'),
  ('50235000-0000-4000-8000-00000000000d', 'a0235000-0000-4000-8000-00000000000d', 'ADM'),
  ('50235000-0000-4000-8000-00000000000e', 'a0235000-0000-4000-8000-00000000000e', 'NOR')
) AS v(staff_id, user_id, first_name);

INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, practica, funcion, fecha_cierre,
                                work_order_required, approval_required, society_id) VALUES
  ('e0235000-0000-4000-8000-000000000001', 'c1235000-0000-4000-8000-000000000001', '235 AUD',  '235-AUD',  1, 1, '2027-12-31', false, true, (SELECT society_id FROM public.society ORDER BY name LIMIT 1)),
  ('e0235000-0000-4000-8000-000000000002', 'c1235000-0000-4000-8000-000000000001', '235 TAXP', '235-TAXP', 3, 1, '2027-12-31', false, true, (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

-- Fechas en el FUTURO a propósito (ver rls-carril-b-b3c2-etiquetas-encargo.sql): con end_date vencida el encargo
-- pasa a Finalizado y check_wo_approved rechazaría las horas del fixture.
UPDATE public.engagements SET start_date = '2026-01-05', end_date = '2099-06-30' WHERE engagement_code LIKE '235-%';

INSERT INTO public.activity_codes (activity_code, description, practica_id, is_system, specialty) VALUES
  ('235-G1', '235 General',  (SELECT practica_id FROM public.practicas WHERE code = 1), false, NULL),
  ('235-I1', '235 IT Audit', (SELECT practica_id FROM public.practicas WHERE code = 1), false, 'ita'),
  ('235-T1', '235 Tax',      (SELECT practica_id FROM public.practicas WHERE code = 1), false, 'tax'),
  ('235-X1', '235 TAX gen',  (SELECT practica_id FROM public.practicas WHERE code = 3), false, NULL);

INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year)
SELECT gen_random_uuid(), s.staff_id, '2026-06-01', 23, 2026
  FROM public.staff s WHERE s.last_name = '235';

-- Inserta una hora y devuelve 'ok' o el mensaje del error (sin abortar la transacción de la suite).
CREATE FUNCTION pg_temp.try_time(p_staff text, p_eng text, p_act text, p_day date DEFAULT '2026-06-01') RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
  VALUES (p_staff::uuid, p_eng::uuid,
          (SELECT activity_id FROM public.activity_codes WHERE activity_code = p_act AND is_active),
          p_day, 1,
          (SELECT period_id FROM public.timesheet_periods WHERE staff_id = p_staff::uuid AND week_start_date = '2026-06-01'),
          false);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.try_timer(p_staff text, p_eng text, p_act text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.timer_entries (timer_id, staff_id, engagement_id, activity_id, started_at, ended_at, duration_minutes)
  VALUES (gen_random_uuid(), p_staff::uuid, p_eng::uuid,
          (SELECT activity_id FROM public.activity_codes WHERE activity_code = p_act AND is_active),
          now() - interval '1 hour', now(), 60);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_want text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_want = 'ok' AND p_got IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION '1113-235 FAIL — %: se esperaba ok y llegó [%]', p_label, p_got;
  ELSIF p_want = 'deny' AND p_got IS DISTINCT FROM 'AUDIT_ACTIVITY_ROLE_MISMATCH' THEN
    RAISE EXCEPTION '1113-235 FAIL — %: se esperaba AUDIT_ACTIVITY_ROLE_MISMATCH y llegó [%]', p_label, p_got;
  END IF;
END $$;

DO $$
DECLARE
  s_ita constant text := '50235000-0000-4000-8000-00000000000a';
  s_tax constant text := '50235000-0000-4000-8000-00000000000b';
  s_gen constant text := '50235000-0000-4000-8000-00000000000c';
  s_adm constant text := '50235000-0000-4000-8000-00000000000d';
  s_nor constant text := '50235000-0000-4000-8000-00000000000e';
  e_aud constant text := 'e0235000-0000-4000-8000-000000000001';
  e_tax constant text := 'e0235000-0000-4000-8000-000000000002';
  v_id uuid;
  v text;
BEGIN
  -- 0. Regla pura
  IF NOT public.audit_activity_allowed_for_role('ita', 'ita_assistant')
     OR public.audit_activity_allowed_for_role(NULL, 'ita_assistant')
     OR NOT public.audit_activity_allowed_for_role('tax', 'tax_senior')
     OR public.audit_activity_allowed_for_role('ita', 'tax_senior')
     OR NOT public.audit_activity_allowed_for_role(NULL, 'senior')
     OR public.audit_activity_allowed_for_role('tax', NULL)
     OR NOT public.audit_activity_allowed_for_role(NULL, NULL)
     OR NOT public.audit_activity_allowed_for_role('ita', 'admin')
     OR NOT public.audit_activity_allowed_for_role(NULL, 'admin') THEN
    RAISE EXCEPTION '1113-235 FAIL — audit_activity_allowed_for_role no cumple la tabla rol × especialidad';
  END IF;
  RAISE NOTICE 'PASS — regla pura: ita_*→ita, tax_*→tax, admin todas, resto generales';

  -- 1. time_entries en un encargo de Auditoría
  PERFORM pg_temp.expect('ita_senior + general', pg_temp.try_time(s_ita, e_aud, '235-G1'), 'deny');
  PERFORM pg_temp.expect('ita_senior + IT Audit', pg_temp.try_time(s_ita, e_aud, '235-I1'), 'ok');
  PERFORM pg_temp.expect('ita_senior + Tax', pg_temp.try_time(s_ita, e_aud, '235-T1', '2026-06-02'), 'deny');
  PERFORM pg_temp.expect('tax_manager + Tax', pg_temp.try_time(s_tax, e_aud, '235-T1'), 'ok');
  PERFORM pg_temp.expect('tax_manager + general', pg_temp.try_time(s_tax, e_aud, '235-G1'), 'deny');
  PERFORM pg_temp.expect('manager + general', pg_temp.try_time(s_gen, e_aud, '235-G1'), 'ok');
  PERFORM pg_temp.expect('manager + IT Audit', pg_temp.try_time(s_gen, e_aud, '235-I1'), 'deny');
  PERFORM pg_temp.expect('manager + Tax', pg_temp.try_time(s_gen, e_aud, '235-T1'), 'deny');
  PERFORM pg_temp.expect('sin rol + general', pg_temp.try_time(s_nor, e_aud, '235-G1'), 'ok');
  PERFORM pg_temp.expect('sin rol + IT Audit', pg_temp.try_time(s_nor, e_aud, '235-I1'), 'deny');
  PERFORM pg_temp.expect('admin + general', pg_temp.try_time(s_adm, e_aud, '235-G1'), 'ok');
  PERFORM pg_temp.expect('admin + IT Audit', pg_temp.try_time(s_adm, e_aud, '235-I1'), 'ok');
  PERFORM pg_temp.expect('admin + Tax', pg_temp.try_time(s_adm, e_aud, '235-T1'), 'ok');
  RAISE NOTICE 'PASS — time_entries: cada rol solo registra en las actividades de Auditoría que le corresponden';

  -- 2. Fuera de Auditoría la regla no aplica (especialista en otra práctica)
  PERFORM pg_temp.expect('ita_senior + encargo TAX', pg_temp.try_time(s_ita, e_tax, '235-X1'), 'ok');
  PERFORM pg_temp.expect('tax_manager + encargo TAX', pg_temp.try_time(s_tax, e_tax, '235-X1'), 'ok');
  RAISE NOTICE 'PASS — en otra práctica no hay restricción por rol';

  -- 3. timer_entries (Tracker / Carga Manual / start_timer_entry)
  PERFORM pg_temp.expect('timer manager + IT Audit', pg_temp.try_timer(s_gen, e_aud, '235-I1'), 'deny');
  PERFORM pg_temp.expect('timer ita_senior + IT Audit', pg_temp.try_timer(s_ita, e_aud, '235-I1'), 'ok');
  PERFORM pg_temp.expect('timer tax_manager + general', pg_temp.try_timer(s_tax, e_aud, '235-G1'), 'deny');
  RAISE NOTICE 'PASS — timer_entries aplica la misma regla';

  -- 4. Históricos: una fila guardada antes de la regla (simulada con el trigger apagado) se sigue editando
  ALTER TABLE public.time_entries DISABLE TRIGGER trg_enforce_audit_activity_role;
  INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
  VALUES (s_gen::uuid, e_aud::uuid, (SELECT activity_id FROM public.activity_codes WHERE activity_code = '235-I1'),
          '2026-06-03', 2,
          (SELECT period_id FROM public.timesheet_periods WHERE staff_id = s_gen::uuid AND week_start_date = '2026-06-01'),
          false)
  RETURNING time_id INTO v_id;
  ALTER TABLE public.time_entries ENABLE TRIGGER trg_enforce_audit_activity_role;

  UPDATE public.time_entries SET hours_logged = 3, description = 'histórico' WHERE time_id = v_id;
  -- Reasignar la misma actividad tampoco cuenta como cambio.
  UPDATE public.time_entries SET activity_id = activity_id WHERE time_id = v_id;
  RAISE NOTICE 'PASS — una fila histórica no permitida se puede editar (horas, descripción) sin revalidar';

  BEGIN
    UPDATE public.time_entries
       SET activity_id = (SELECT activity_id FROM public.activity_codes WHERE activity_code = '235-T1')
     WHERE time_id = v_id;
    RAISE EXCEPTION '1113-235 FAIL — cambiar la actividad a una no permitida debía fallar';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'AUDIT_ACTIVITY_ROLE_MISMATCH' THEN RAISE; END IF;
  END;
  UPDATE public.time_entries
     SET activity_id = (SELECT activity_id FROM public.activity_codes WHERE activity_code = '235-G1')
   WHERE time_id = v_id;
  RAISE NOTICE 'PASS — cambiar la actividad se revalida (a una no permitida falla, a una permitida pasa)';

  -- 5. Un día nuevo con la actividad histórica no permitida es un INSERT y se rechaza
  PERFORM pg_temp.expect('día nuevo histórico', pg_temp.try_time(s_gen, e_aud, '235-I1', '2026-06-04'), 'deny');
  RAISE NOTICE 'PASS — un día nuevo con la actividad no permitida se rechaza';

  -- 6. Manda el rol del dueño, no el de quien edita: un admin no puede mover la hora de un manager a IT Audit
  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', 'a0235000-0000-4000-8000-00000000000d', 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.time_entries
       SET activity_id = (SELECT activity_id FROM public.activity_codes WHERE activity_code = '235-I1')
     WHERE time_id = v_id;
    RAISE EXCEPTION '1113-235 FAIL — el rol del editor (admin) no debía habilitar la actividad para el dueño';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'AUDIT_ACTIVITY_ROLE_MISMATCH' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claims', NULL, true);
  RAISE NOTICE 'PASS — se evalúa el rol del dueño de la hora, no el del editor';

  -- 7. La elegibilidad sigue a la actividad (specialty), no a su código
  UPDATE public.activity_codes SET activity_code = '235-RENUM' WHERE activity_code = '235-I1';
  PERFORM pg_temp.expect('IT Audit renumerada + ita_senior', pg_temp.try_time(s_ita, e_aud, '235-RENUM', '2026-06-05'), 'ok');
  PERFORM pg_temp.expect('IT Audit renumerada + manager', pg_temp.try_time(s_gen, e_aud, '235-RENUM', '2026-06-05'), 'deny');
  RAISE NOTICE 'PASS — renumerar el código no cambia quién puede usar la actividad';

  -- 8. Carga histórica del ETL: misma exención que enforce_holiday_blocking (owner + marca de la transacción)
  PERFORM set_config('etl.f3_historical_hours', 'on', true);
  PERFORM pg_temp.expect('ETL histórico', pg_temp.try_time(s_gen, e_aud, '235-T1', '2026-06-05'), 'ok');
  PERFORM set_config('etl.f3_historical_hours', 'off', true);
  PERFORM pg_temp.expect('sin marca ETL', pg_temp.try_time(s_gen, e_aud, '235-T1', '2026-06-02'), 'deny');
  RAISE NOTICE 'PASS — la exención del ETL histórico solo aplica con su marca';

  RAISE NOTICE '1113-235 AUDIT ACTIVITY ROLE: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
