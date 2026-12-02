-- Transactional tests for public.check_pending_hours_before_termination(): el corte de
-- "Inicio de carga de horas" (global_settings.TS_TRACKING_START_DATE).
--
-- Contexto: en producción la desactivación de personal reclamaba semanas del sistema anterior y de la
-- ventana de migración (0 h desde hire_date). Ahora la función revisa desde
-- GREATEST(hire_date, hours_tracking_start_date()) cuando el ajuste tiene valor; vacío = sin recorte.
--
-- DONDE CORRE: via supabase/tests/local/run-rls-tests.sh. Una sola transacción que termina en ROLLBACK.
-- Fixture: una persona sin horas cargadas, 4 semanas de vínculo en 2031 (sin feriados: se borran los del
-- rango dentro de la transacción), capacidad 40 h.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.practicas WHERE code = 1) THEN
    RAISE EXCEPTION 'FIXTURE: falta la practica code = 1 (staff.practica_id es NOT NULL).';
  END IF;
END $$;

DELETE FROM public.holidays WHERE holiday_date BETWEEN DATE '2031-01-01' AND DATE '2031-04-30';

INSERT INTO public.society (society_id, name, is_active) VALUES
  ('f1202002-0000-4000-8000-00000000000a', 'Sociedad 1202002', true);

-- Vínculo: lunes 2031-03-03 a viernes 2031-03-28 (semanas 03-03, 03-10, 03-17, 03-24).
INSERT INTO public.staff (staff_id, first_name, last_name, short_name, is_active, practica_id, society_id,
                          hire_date, termination_date, weekly_capacity_hours, city)
VALUES ('51202002-0000-4000-8000-000000000001', '1202002', 'Sujeto01', '1202002-01', true,
        (SELECT practica_id FROM public.practicas WHERE code = 1),
        'f1202002-0000-4000-8000-00000000000a',
        DATE '2031-03-03', NULL, 40, 'La Paz');

CREATE FUNCTION pg_temp.set_start(p_value text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.global_settings WHERE setting_key = 'TS_TRACKING_START_DATE';
  IF p_value IS NOT NULL THEN
    INSERT INTO public.global_settings (setting_key, setting_value) VALUES ('TS_TRACKING_START_DATE', p_value);
  END IF;
END $$;

CREATE FUNCTION pg_temp.weeks() RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(x ->> 'week_start', ',' ORDER BY x ->> 'week_start'), '')
  FROM jsonb_array_elements(public.check_pending_hours_before_termination(
         '51202002-0000-4000-8000-000000000001', DATE '2031-03-28')) x
$$;

DO $$
DECLARE r text;
BEGIN
  -- 1. Sin ajuste (fila ausente): desde hire_date, 4 semanas.
  PERFORM pg_temp.set_start(NULL);
  r := pg_temp.weeks();
  IF r <> '2031-03-03,2031-03-10,2031-03-17,2031-03-24' THEN
    RAISE EXCEPTION 'FAIL 1: sin ajuste debia reclamar las 4 semanas, fue [%]', r;
  END IF;
  RAISE NOTICE 'OK 1: sin ajuste -> desde hire_date';

  -- 2. Ajuste vacío: "Dejar vacío para no aplicar recorte".
  PERFORM pg_temp.set_start('  ');
  r := pg_temp.weeks();
  IF r <> '2031-03-03,2031-03-10,2031-03-17,2031-03-24' THEN
    RAISE EXCEPTION 'FAIL 2: ajuste vacio no debia recortar, fue [%]', r;
  END IF;
  RAISE NOTICE 'OK 2: ajuste vacio -> sin recorte';

  -- 3. Corte en lunes dentro del vínculo: solo desde el corte.
  PERFORM pg_temp.set_start('2031-03-17');
  r := pg_temp.weeks();
  IF r <> '2031-03-17,2031-03-24' THEN
    RAISE EXCEPTION 'FAIL 3: corte 2031-03-17 debia dejar 2 semanas, fue [%]', r;
  END IF;
  RAISE NOTICE 'OK 3: corte en lunes -> semanas desde el corte';

  -- 4. Corte a mitad de semana: se adelanta al lunes siguiente (misma regla que el dashboard).
  PERFORM pg_temp.set_start('2031-03-19');
  r := pg_temp.weeks();
  IF r <> '2031-03-24' THEN
    RAISE EXCEPTION 'FAIL 4: corte miercoles debia moverse al lunes 2031-03-24, fue [%]', r;
  END IF;
  RAISE NOTICE 'OK 4: corte a mitad de semana -> lunes siguiente';

  -- 5. Corte anterior al ingreso: manda hire_date.
  PERFORM pg_temp.set_start('2031-01-06');
  r := pg_temp.weeks();
  IF r <> '2031-03-03,2031-03-10,2031-03-17,2031-03-24' THEN
    RAISE EXCEPTION 'FAIL 5: corte anterior al ingreso no debia cambiar nada, fue [%]', r;
  END IF;
  RAISE NOTICE 'OK 5: corte anterior al ingreso -> manda hire_date';

  -- 6. Corte posterior a la salida: nada pendiente (la baja pasa).
  PERFORM pg_temp.set_start('2031-04-07');
  r := pg_temp.weeks();
  IF r <> '' THEN
    RAISE EXCEPTION 'FAIL 6: corte posterior a la salida no debia reclamar semanas, fue [%]', r;
  END IF;
  RAISE NOTICE 'OK 6: corte posterior a la salida -> sin semanas pendientes';

  PERFORM pg_temp.set_start('2031-03-17');
END $$;

-- 7. Con corte 2031-03-17, una semana completa dentro del rango deja de reclamarse. Se inserta como dueño sin pasar por la app:
-- se desactivan TODOS los triggers de time_entries (incluidas las FK a encargo/actividad: la función solo lee
-- staff_id, date_worked, hours_logged e is_forecast). Corre como superusuario y todo se revierte con el ROLLBACK.
DO $$
DECLARE r text;
BEGIN
  ALTER TABLE public.time_entries DISABLE TRIGGER ALL;
  INSERT INTO public.time_entries (date_worked, hours_logged, staff_id, engagement_id, activity_id, is_forecast)
  SELECT d::date, 8, '51202002-0000-4000-8000-000000000001', gen_random_uuid(), gen_random_uuid(), false
  FROM generate_series(DATE '2031-03-24', DATE '2031-03-28', '1 day') d;
  ALTER TABLE public.time_entries ENABLE TRIGGER ALL;

  r := pg_temp.weeks();
  IF r <> '2031-03-17' THEN
    RAISE EXCEPTION 'FAIL 7: con la semana 2031-03-24 completa solo debia quedar 2031-03-17, fue [%]', r;
  END IF;
  RAISE NOTICE 'OK 7: horas cargadas dentro del rango recortado se siguen contando';
END $$;

DO $$ BEGIN RAISE NOTICE 'CHECK PENDING HOURS TERMINATION: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
