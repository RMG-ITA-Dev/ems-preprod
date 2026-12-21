-- Senior Partner sin horas propias (bugs/EMS/horas/senior_partner/plan_v2.md §9.1): migración 20261221120000.
--
-- Enmienda 1: el senior_partner entra a Hoja y Cronómetro y carga BORRADORES como el admin; no es obligado y no puede ENVIAR.
-- Prueba, con datos sintéticos y sobre el esquema final, lo que esa migración cambia:
--   * la matriz de permisos (solo timesheet.create se revoca; el resto de horas, export, self_approve, aprobaciones y seguimiento se conservan) — caso 1;
--   * la RLS: puede cargar borradores (entradas, cronómetro, periodo) pero no insertar líneas aprobadas ni marcar un periodo como enviado por API directa — caso 2;
--   * los guards OWN_HOURS_NOT_ALLOWED (submit, unsubmit, reversión week/line; start_timer sí funciona) — caso 3 y controles en el 4;
--   * que la lectura de firma y la historia quedan intactas — caso 5 y 6 (INV-04, CA-58);
--   * el seguimiento de horas, la aprobación de terceros (y el veto de la línea propia), la campana y los veredictos — casos 7 a 11;
--   * el resumen diario (own_hours, returns, felicitación con responsabilidad efectiva, deduplicación) — caso 12;
--   * la validación previa a la baja — caso 13.
--
-- Se corre desde supabase/tests/local/run-rls-tests.sh, después de aplicar la migración (dos veces). Transacción única, SIEMPRE
-- hace ROLLBACK. Salida de éxito: una NOTICE por caso, terminando en 'SENIOR PARTNER HORAS PROPIAS: ALL CHECKS PASSED (rolled back)'.
--
-- Fixtures (staff 5e5e0000-0000-4000-8000-0000000000NN, usuario a5e5e000-0000-4000-8000-0000000000NN):
--   01 SPA senior_partner (sociedad S1) sin responsabilidades: sin periodos en las semanas recientes, un borrador, una semana
--      aprobada y un cronómetro abierto (el caso 2 escribe borradores propios con su cuenta)
--   02 SPB senior_partner (sociedad S2) Aprobador de horas del no-Cliente E_NC; tiene una boleta propia pendiente histórica
--   03 SPC senior_partner, gerente en una solicitud de fondos `fondos_entregados`
--   04 SPD senior_partner, gerente de una solicitud `borrador` y de un encargo cancelado
--   05 PT1 partner | 06 AD1 admin | 07 IT1 it_security_manager | 08 HR1 hr_manager | 09 M1 manager | 10 AS1 assistant
-- Encargos: E_CLI (Cliente, gerente M1, socio PT1), E_NC (no-Cliente activo, Aprobador SPB), E_OFF (no-Cliente cancelado, SPD),
--           E_CLI2 (Cliente donde SPB es el socio).

BEGIN;

CREATE FUNCTION pg_temp.sid(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('5e5e0000-0000-4000-8000-' || lpad(to_hex(p_n), 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.uid(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a5e5e000-0000-4000-8000-' || lpad(to_hex(p_n), 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.impersonate(p_n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(p_n)::text, 'role', 'authenticated')::text, true)
$$;
CREATE FUNCTION pg_temp.nosession() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', '', true)
$$;
-- Lunes de la semana actual + 7*n días (hora de La Paz).
CREATE FUNCTION pg_temp.w(p_n integer) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT date_trunc('week', ((now() AT TIME ZONE 'America/La_Paz')::date)::timestamp)::date + (7 * p_n)
$$;
-- Ejecuta una sentencia y devuelve el SQLERRM con que falló (NULL si tuvo éxito); el sub-bloque deshace lo parcial.
CREATE FUNCTION pg_temp.try(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;
-- Filas que alcanza una sentencia ejecutada con el rol authenticated real. -1 si falló (RLS rechaza los INSERT con error;
-- UPDATE y DELETE solo ocultan filas).
CREATE FUNCTION pg_temp.rows_as(p_n integer, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(p_n)::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  EXECUTE 'RESET ROLE';
  RETURN n;
EXCEPTION WHEN OTHERS THEN
  EXECUTE 'RESET ROLE';
  RETURN -1;
END $$;
-- Como rows_as, pero devuelve la CAUSA: 'SQLSTATE/mensaje' si la sentencia falló, o 'OK/<filas>' si tuvo éxito. Sirve para afirmar POR QUÉ se
-- rechazó una escritura (Addendum 1, SF-02a): un -1 genérico también lo da un FK o un fixture roto, y la prueba pasaría por la razón equivocada.
CREATE FUNCTION pg_temp.err_as(p_n integer, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint; v_state text; v_msg text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(p_n)::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  EXECUTE 'RESET ROLE';
  RETURN 'OK/' || n;
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
  v_msg := SQLERRM;
  EXECUTE 'RESET ROLE';
  RETURN v_state || '/' || v_msg;
END $$;
-- Filas que VE el usuario (SELECT count).
CREATE FUNCTION pg_temp.count_as(p_n integer, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(p_n)::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql INTO n;
  EXECUTE 'RESET ROLE';
  RETURN n;
END $$;
CREATE FUNCTION pg_temp.expect(p_label text, p_actual text, p_expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_actual IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'SP HORAS FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_expected, p_actual;
  END IF;
END $$;
-- Los bloques del resumen de una persona en un día; NULL si el resumen no le llega.
CREATE FUNCTION pg_temp.blocks(p_n integer, p_day date) RETURNS jsonb LANGUAGE sql AS $$
  SELECT blocks FROM public.notif_emit_daily_digest(p_day, true) WHERE staff_id = pg_temp.sid(p_n)
$$;
-- Una boleta (periodo) con 5 días x 8 h en un encargo. El periodo queda enviado si p_submitted.
CREATE FUNCTION pg_temp.mkperiod(p_period uuid, p_n integer, p_week date, p_eng uuid, p_submitted boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at)
  VALUES (p_period, pg_temp.sid(p_n), p_week, extract(week FROM p_week)::int, extract(isoyear FROM p_week)::int,
          CASE WHEN p_submitted THEN ((p_week + 2)::timestamp + time '12:00') AT TIME ZONE 'America/La_Paz' END);
  INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
  SELECT pg_temp.sid(p_n), p_eng, '5e5ac700-0000-4000-8000-000000000001', p_week + g, 8, p_period, false
    FROM generate_series(0, 4) g;
END $$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
INSERT INTO auth.users (id) SELECT pg_temp.uid(n) FROM generate_series(1, 10) n;

-- role (enum legacy) y role_key (RBAC) por separado: senior_partner no existe en el enum, se mapea a `partner` como en producción.
INSERT INTO public.user_roles (user_id, role, role_key)
SELECT pg_temp.uid(v.n), v.legacy::public.app_role, v.rk
  FROM (VALUES (1, 'partner', 'senior_partner'), (2, 'partner', 'senior_partner'), (3, 'partner', 'senior_partner'),
               (4, 'partner', 'senior_partner'), (5, 'partner', 'partner'), (6, 'admin', 'admin'),
               (7, 'staff', 'it_security_manager'), (8, 'staff', 'hr_manager'), (9, 'manager', 'manager'),
               (10, 'staff', 'assistant')) AS v(n, legacy, rk)
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

INSERT INTO public.society (society_id, name) VALUES
  ('50c5e500-0000-4000-8000-000000000001', 'SP Horas S1'),
  ('50c5e500-0000-4000-8000-000000000002', 'SP Horas S2');

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active, practica_id, society_id, hire_date, city)
SELECT pg_temp.sid(n), pg_temp.uid(n), 'SPH' || n, 'Prueba', 'sph-' || n || '@ruizmier.com', true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       CASE WHEN n = 2 THEN '50c5e500-0000-4000-8000-000000000002'::uuid ELSE '50c5e500-0000-4000-8000-000000000001'::uuid END,
       DATE '2020-01-01', 'La Paz'
  FROM generate_series(1, 10) n;

INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active)
VALUES ('c05e5e00-0000-4000-8000-000000000001', 'SP Horas Cliente', 'SPH-TAX-001', true);

INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id, is_system, is_active)
VALUES ('5e5ac700-0000-4000-8000-000000000001', 'SPH-A1', 'SP horas actividad',
        (SELECT practica_id FROM public.practicas WHERE code = 1), false, true);

-- Encargos, OT, boletas y fondos con los triggers de réplica apagados (como en rpc-notif-reestructuracion): la suite prueba la
-- migración, no los controles de alta de cada tabla.
SET LOCAL session_replication_role = replica;

INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, fecha_cierre, start_date, end_date,
                                work_order_required, approval_required, practica, manager_id, partner_id, society_id, status,
                                partner_approval_status)
VALUES
  ('e05e5e00-0000-4000-8000-000000000001', 'c05e5e00-0000-4000-8000-000000000001', 'SPH E_CLI', 'SPH01', 1, '2099-12-31', '2020-01-06', '2099-06-30',
   false, true, 1, pg_temp.sid(9), pg_temp.sid(5), '50c5e500-0000-4000-8000-000000000001', 'active', NULL),
  ('e05e5e00-0000-4000-8000-000000000002', 'c05e5e00-0000-4000-8000-000000000001', 'SPH E_NC', 'SPH02', 0, '2099-12-31', '2020-01-06', '2099-06-30',
   false, true, 1, pg_temp.sid(2), pg_temp.sid(5), '50c5e500-0000-4000-8000-000000000002', 'active', 'approved'),
  ('e05e5e00-0000-4000-8000-000000000003', 'c05e5e00-0000-4000-8000-000000000001', 'SPH E_OFF', 'SPH03', 0, '2099-12-31', '2020-01-06', '2099-06-30',
   false, true, 1, pg_temp.sid(4), pg_temp.sid(5), '50c5e500-0000-4000-8000-000000000001', 'cancelled', 'approved'),
  ('e05e5e00-0000-4000-8000-000000000004', 'c05e5e00-0000-4000-8000-000000000001', 'SPH E_CLI2', 'SPH04', 1, '2099-12-31', '2020-01-06', '2099-06-30',
   false, true, 1, pg_temp.sid(9), pg_temp.sid(2), '50c5e500-0000-4000-8000-000000000002', 'active', NULL);

INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status)
VALUES ('40e5e500-0000-4000-8000-000000000001', 'e05e5e00-0000-4000-8000-000000000001', 'BOB', 'High', 'Approved');

-- SPA: una semana aprobada hace 8 semanas, un borrador hace 3 y un cronómetro abierto. Sin periodos en el resto de las semanas recientes.
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000001', 1, pg_temp.w(-8), 'e05e5e00-0000-4000-8000-000000000001', true);
INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_by, approved_at)
VALUES ('d05e5e00-0000-4000-8000-000000000001', 'b05e5e00-0000-4000-8000-000000000001', 'e05e5e00-0000-4000-8000-000000000001',
        '5e5ac700-0000-4000-8000-000000000001', 'approved', pg_temp.sid(9), now());
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000002', 1, pg_temp.w(-3), 'e05e5e00-0000-4000-8000-000000000001', false);
-- Una hora propia en E_CLI2, un encargo sin líneas aprobadas: el caso 2 la usa para probar UPDATE y DELETE sin chocar con APPROVED_LINE_LOCKED.
INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
VALUES (pg_temp.sid(1), 'e05e5e00-0000-4000-8000-000000000004', '5e5ac700-0000-4000-8000-000000000001', pg_temp.w(-3), 1, 'b05e5e00-0000-4000-8000-000000000002', false);
INSERT INTO public.timer_entries (timer_id, staff_id, engagement_id, activity_id, started_at, ended_at)
VALUES ('c05e5e00-0000-4000-8000-0000000000a1', pg_temp.sid(1), 'e05e5e00-0000-4000-8000-000000000001',
        '5e5ac700-0000-4000-8000-000000000001', now() - interval '1 hour', NULL);

-- SPB: su propia boleta pendiente histórica en E_NC (la que NO debe ser una tarea de aprobación ni aprobarse a sí mismo).
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000010', 2, pg_temp.w(-2), 'e05e5e00-0000-4000-8000-000000000002', true);
INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status)
VALUES ('d05e5e00-0000-4000-8000-000000000010', 'b05e5e00-0000-4000-8000-000000000010', 'e05e5e00-0000-4000-8000-000000000002',
        '5e5ac700-0000-4000-8000-000000000001', 'pending');

-- AS1: tres boletas enviadas en E_NC (una se aprueba en el caso 8, otra se rechaza en el 10, la tercera queda pendiente hasta el 12),
-- una en E_CLI (aprobable por M1), una en E_CLI2 (cuyo socio es SPB) y un borrador viejo para el envío sin sesión.
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000020', 10, pg_temp.w(-2), 'e05e5e00-0000-4000-8000-000000000002', true);
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000021', 10, pg_temp.w(-3), 'e05e5e00-0000-4000-8000-000000000002', true);
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000022', 10, pg_temp.w(-1), 'e05e5e00-0000-4000-8000-000000000002', true);
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000023', 10, pg_temp.w(-6), 'e05e5e00-0000-4000-8000-000000000001', true);
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000024', 10, pg_temp.w(-7), 'e05e5e00-0000-4000-8000-000000000004', true);
INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status)
VALUES ('d05e5e00-0000-4000-8000-000000000020', 'b05e5e00-0000-4000-8000-000000000020', 'e05e5e00-0000-4000-8000-000000000002', '5e5ac700-0000-4000-8000-000000000001', 'pending'),
       ('d05e5e00-0000-4000-8000-000000000021', 'b05e5e00-0000-4000-8000-000000000021', 'e05e5e00-0000-4000-8000-000000000002', '5e5ac700-0000-4000-8000-000000000001', 'pending'),
       ('d05e5e00-0000-4000-8000-000000000022', 'b05e5e00-0000-4000-8000-000000000022', 'e05e5e00-0000-4000-8000-000000000002', '5e5ac700-0000-4000-8000-000000000001', 'pending'),
       ('d05e5e00-0000-4000-8000-000000000023', 'b05e5e00-0000-4000-8000-000000000023', 'e05e5e00-0000-4000-8000-000000000001', '5e5ac700-0000-4000-8000-000000000001', 'pending'),
       ('d05e5e00-0000-4000-8000-000000000024', 'b05e5e00-0000-4000-8000-000000000024', 'e05e5e00-0000-4000-8000-000000000004', '5e5ac700-0000-4000-8000-000000000001', 'pending');
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000025', 10, DATE '2026-06-01', 'e05e5e00-0000-4000-8000-000000000001', false);

-- PT1: un borrador para probar que un rol que sí registra horas sigue enviando (control).
SELECT pg_temp.mkperiod('b05e5e00-0000-4000-8000-000000000030', 5, DATE '2026-06-01', 'e05e5e00-0000-4000-8000-000000000001', false);

-- Fondos: SPC gerente de una solicitud entregada; SPD gerente de una solicitud en borrador.
INSERT INTO public.fund_requests (fund_request_id, requester_staff_id, total_requested_amount, currency, status, disbursed_at)
VALUES ('f05e5e00-0000-4000-8000-000000000001', pg_temp.sid(10), 400, 'BOB', 'fondos_entregados', now()),
       ('f05e5e00-0000-4000-8000-000000000002', pg_temp.sid(10), 200, 'BOB', 'borrador', NULL);
INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount, manager_staff_id) VALUES
  ('f05e5e00-0000-4000-8000-000000000001', '40e5e500-0000-4000-8000-000000000001', 400, pg_temp.sid(3)),
  ('f05e5e00-0000-4000-8000-000000000002', '40e5e500-0000-4000-8000-000000000001', 200, pg_temp.sid(4));
SET LOCAL session_replication_role = origin;

-- global_settings no se siembra en el harness: las claves que leen el envío y el seguimiento.
INSERT INTO public.global_settings (setting_key, setting_value) VALUES
  ('DAILY_MIN', '0'), ('DAILY_MAX', '12'), ('WEEKLY_MIN', '40'), ('WEEKLY_MAX', '40')
ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;
DELETE FROM public.global_settings WHERE setting_key = 'TS_TRACKING_START_DATE';
INSERT INTO public.global_settings (setting_key, setting_value) VALUES ('TS_TRACKING_START_DATE', '2000-01-03');

DELETE FROM public.notification_emails;
DELETE FROM public.notifications;

-- Huella de lo que tiene SPA (D-15): no debe cambiar por nada de lo que sigue.
-- Huella de la historia de SPA (D-15): sus periodos enviados, las entradas de la semana aprobada y todas sus líneas. Los borradores que
-- carga en el caso 2 no forman parte; lo que no puede cambiar es nada enviado ni aprobado.
CREATE TEMP TABLE sp_huella AS
SELECT md5(
  COALESCE((SELECT string_agg(tp::text, '|' ORDER BY tp.period_id) FROM public.timesheet_periods tp
             WHERE tp.staff_id = pg_temp.sid(1) AND tp.submitted_at IS NOT NULL), '') ||
  COALESCE((SELECT string_agg(te::text, '|' ORDER BY te.time_id) FROM public.time_entries te
             WHERE te.period_id = 'b05e5e00-0000-4000-8000-000000000001'), '') ||
  COALESCE((SELECT string_agg(tla::text, '|' ORDER BY tla.approval_id) FROM public.timesheet_line_approvals tla
             WHERE tla.period_id IN (SELECT period_id FROM public.timesheet_periods WHERE staff_id = pg_temp.sid(1))), '')) AS h;

-- ── Caso 1: la matriz de permisos ───────────────────────────────────────────
DO $$
DECLARE
  v_perm text;
  v_n    integer;
  -- Como el admin: todo lo de horas salvo timesheet.create.
  v_kept constant text[] := ARRAY['time_entry.read', 'time_entry.create', 'time_entry.update', 'time_entry.delete', 'timer.use',
    'timesheet.read', 'timesheet.update_current', 'timesheet.pending_hours.read', 'timesheet.withdraw'];
BEGIN
  IF EXISTS (SELECT 1 FROM public.authorization_role_permissions WHERE role_key = 'senior_partner' AND permission_key = 'timesheet.create') THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 1: senior_partner conserva timesheet.create (define a la población obligada)';
  END IF;
  FOREACH v_perm IN ARRAY v_kept LOOP
    IF NOT EXISTS (SELECT 1 FROM public.authorization_role_permissions WHERE role_key = 'senior_partner' AND permission_key = v_perm) THEN
      RAISE EXCEPTION 'SP HORAS FAIL — caso 1: senior_partner perdió % (la enmienda 1 lo conserva, como el admin)', v_perm;
    END IF;
    -- El admin tiene el mismo permiso: es el modelo.
    IF NOT EXISTS (SELECT 1 FROM public.authorization_role_permissions WHERE role_key = 'admin' AND permission_key = v_perm) THEN
      RAISE EXCEPTION 'SP HORAS FAIL — caso 1 (premisa): el admin no tiene %', v_perm;
    END IF;
  END LOOP;
  -- No-vacuidad: el rol partner (distinto de senior_partner, D-01/INV-02) conserva timesheet.create.
  IF NOT EXISTS (SELECT 1 FROM public.authorization_role_permissions WHERE role_key = 'partner' AND permission_key = 'timesheet.create') THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 1: partner perdió timesheet.create (la migración no debe tocarlo)';
  END IF;
  -- Se conservan (DS-1 y D-14): lectura de firma, seguimiento, autoaprobación (efecto lateral sobre is_auto_approved_category) y export.
  PERFORM pg_temp.expect('caso 1: timesheet_approval.read firm',
    (SELECT scope_key FROM public.authorization_role_permissions WHERE role_key = 'senior_partner' AND permission_key = 'timesheet_approval.read'), 'firm');
  PERFORM pg_temp.expect('caso 1: dashboard.hours_tracking.read firm',
    (SELECT scope_key FROM public.authorization_role_permissions WHERE role_key = 'senior_partner' AND permission_key = 'dashboard.hours_tracking.read'), 'firm');
  PERFORM pg_temp.expect('caso 1: timesheet.self_approve own (DS-1)',
    (SELECT scope_key FROM public.authorization_role_permissions WHERE role_key = 'senior_partner' AND permission_key = 'timesheet.self_approve'), 'own');
  PERFORM pg_temp.expect('caso 1: timesheet.export own',
    (SELECT scope_key FROM public.authorization_role_permissions WHERE role_key = 'senior_partner' AND permission_key = 'timesheet.export'), 'own');
  IF NOT EXISTS (SELECT 1 FROM public.authorization_role_permissions WHERE role_key = 'senior_partner' AND permission_key = 'dashboard.personal.read') THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 1: senior_partner perdió dashboard.personal.read';
  END IF;
  -- admin e it_security_manager siguen sin timesheet.create (decisión anterior de cero_13) y no ganaron nada.
  SELECT count(*) INTO v_n FROM public.authorization_role_permissions
   WHERE role_key IN ('admin', 'it_security_manager') AND permission_key = 'timesheet.create';
  PERFORM pg_temp.expect('caso 1: admin/it_security_manager sin timesheet.create', v_n::text, '0');
  -- El auxiliar identifica solo al senior_partner.
  PERFORM pg_temp.expect('caso 1: rol_exento_horas_propias',
    concat_ws(',', public.rol_exento_horas_propias('senior_partner'), public.rol_exento_horas_propias('partner'),
              public.rol_exento_horas_propias('admin'), public.rol_exento_horas_propias(NULL)), 't,f,f,f');
  RAISE NOTICE 'PASS 1 — senior_partner sin timesheet.create y con el resto de permisos de horas como el admin; conserva firma, seguimiento, self_approve y export; partner intacto';
END $$;

-- ── Caso 2: la RLS (rol authenticated real): borradores sí, líneas aprobadas y envío directo no ──
DO $$
DECLARE
  v_n bigint;
  v_e text;
BEGIN
  -- SPA carga borradores como el admin: entradas, cronómetro (con SPC, que no tiene uno abierto), periodo y total_hours.
  v_n := pg_temp.rows_as(1, format($q$INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
    VALUES ('5e5e0000-0000-4000-8000-000000000001', 'e05e5e00-0000-4000-8000-000000000004', '5e5ac700-0000-4000-8000-000000000001',
            %L, 1, 'b05e5e00-0000-4000-8000-000000000002', false)$q$, pg_temp.w(-3) + 1));
  PERFORM pg_temp.expect('caso 2: SPA inserta una entrada propia', v_n::text, '1');
  v_n := pg_temp.rows_as(3, $q$INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at)
    VALUES ('5e5e0000-0000-4000-8000-000000000003', 'e05e5e00-0000-4000-8000-000000000001', '5e5ac700-0000-4000-8000-000000000001', now())$q$);
  PERFORM pg_temp.expect('caso 2: SPC inserta un cronómetro propio', v_n::text, '1');
  v_n := pg_temp.rows_as(1, format($q$INSERT INTO public.timesheet_periods (staff_id, week_start_date, week_number, year)
    VALUES ('5e5e0000-0000-4000-8000-000000000001', %L, 1, 2026)$q$, pg_temp.w(-1)));
  PERFORM pg_temp.expect('caso 2: SPA crea su periodo (borrador)', v_n::text, '1');
  v_n := pg_temp.rows_as(1, $q$UPDATE public.timesheet_periods SET total_hours = 8 WHERE period_id = 'b05e5e00-0000-4000-8000-000000000002'$q$);
  PERFORM pg_temp.expect('caso 2: SPA actualiza total_hours de su borrador', v_n::text, '1');
  v_n := pg_temp.rows_as(1, $q$UPDATE public.time_entries SET hours_logged = 2
    WHERE staff_id = '5e5e0000-0000-4000-8000-000000000001' AND engagement_id = 'e05e5e00-0000-4000-8000-000000000004'$q$);
  PERFORM pg_temp.expect('caso 2: SPA edita sus entradas', v_n::text, '2');
  v_n := pg_temp.rows_as(1, $q$DELETE FROM public.time_entries
    WHERE staff_id = '5e5e0000-0000-4000-8000-000000000001' AND engagement_id = 'e05e5e00-0000-4000-8000-000000000004'$q$);
  PERFORM pg_temp.expect('caso 2: SPA borra sus entradas de borrador', v_n::text, '2');

  -- Lo que NO puede: una línea aprobada a su nombre, y marcar un periodo como enviado por API directa (insertándolo o actualizándolo).
  -- Cada rechazo afirma su CAUSA (Addendum 1, SF-02a): la línea aprobada la frena la política RLS; el envío directo y el cambio de titular, el trigger.
  v_e := pg_temp.err_as(1, $q$INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status, approved_by)
    VALUES ('b05e5e00-0000-4000-8000-000000000002', 'e05e5e00-0000-4000-8000-000000000001', '5e5ac700-0000-4000-8000-000000000001',
            'approved', '5e5e0000-0000-4000-8000-000000000001')$q$);
  PERFORM pg_temp.expect('caso 2: INSERT de una línea aprobada denegado por la política RLS', v_e,
    '42501/new row violates row-level security policy for table "timesheet_line_approvals"');
  v_e := pg_temp.err_as(1, $q$UPDATE public.timesheet_periods SET submitted_at = now() WHERE period_id = 'b05e5e00-0000-4000-8000-000000000002'$q$);
  PERFORM pg_temp.expect('caso 2: marcar un borrador como enviado por UPDATE directo denegado por el trigger', v_e, '42501/OWN_HOURS_NOT_ALLOWED');
  v_e := pg_temp.err_as(1, format($q$INSERT INTO public.timesheet_periods (staff_id, week_start_date, week_number, year, submitted_at)
    VALUES ('5e5e0000-0000-4000-8000-000000000001', %L, 1, 2026, now())$q$, pg_temp.w(-5)));
  PERFORM pg_temp.expect('caso 2: crear un periodo ya enviado por INSERT directo denegado por el trigger', v_e, '42501/OWN_HOURS_NOT_ALLOWED');
  v_e := pg_temp.err_as(1, $q$UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = 'b05e5e00-0000-4000-8000-000000000001'$q$);
  PERFORM pg_temp.expect('caso 2: retirar el envío de la semana aprobada por UPDATE directo denegado por el trigger', v_e, '42501/OWN_HOURS_NOT_ALLOWED');
  -- Addendum 1, MF-03: tampoco puede cambiar la titularidad de un periodo. (a) el suyo, hacia AS1; (b) como Aprobador de horas de E_NC (SPB), el
  -- periodo ya ENVIADO de AS1 (semana w-3, en la que SPB no tiene periodo propio: sin choque con la unicidad staff+semana) hacia sí mismo, que lo dejaría con un periodo "enviado" propio sin pasar por submit_timesheet_safe.
  v_e := pg_temp.err_as(1, $q$UPDATE public.timesheet_periods SET staff_id = '5e5e0000-0000-4000-8000-00000000000a'
    WHERE period_id = 'b05e5e00-0000-4000-8000-000000000002'$q$);
  PERFORM pg_temp.expect('caso 2: SPA no cede la titularidad de su borrador', v_e, '42501/OWN_HOURS_NOT_ALLOWED');
  v_e := pg_temp.err_as(2, $q$UPDATE public.timesheet_periods SET staff_id = '5e5e0000-0000-4000-8000-000000000002'
    WHERE period_id = 'b05e5e00-0000-4000-8000-000000000021'$q$);
  PERFORM pg_temp.expect('caso 2: SPB (aprobador) no adopta el periodo enviado de AS1', v_e, '42501/OWN_HOURS_NOT_ALLOWED');
  PERFORM pg_temp.expect('caso 2: el periodo de AS1 conserva su titular, su envío y sus entradas',
    (SELECT tp.staff_id::text || '/' || (tp.submitted_at IS NOT NULL)::text || '/' ||
            (SELECT count(*) FROM public.time_entries te WHERE te.period_id = tp.period_id AND te.staff_id = pg_temp.sid(10))::text
       FROM public.timesheet_periods tp WHERE tp.period_id = 'b05e5e00-0000-4000-8000-000000000021'),
    pg_temp.sid(10)::text || '/true/5');
  -- No-vacuidad: el trigger es solo del rol exento; el partner que intenta lo mismo con su periodo falla, pero NO por OWN_HOURS_NOT_ALLOWED
  -- (la política de periodos propios no deja mover el periodo a otra persona).
  v_e := pg_temp.err_as(5, $q$UPDATE public.timesheet_periods SET staff_id = '5e5e0000-0000-4000-8000-00000000000a'
    WHERE period_id = 'b05e5e00-0000-4000-8000-000000000030'$q$);
  IF v_e = '42501/OWN_HOURS_NOT_ALLOWED' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 2: el trigger de titularidad tocó al partner (%)', v_e;
  END IF;
  PERFORM pg_temp.expect('caso 2: SPA sigue con un solo periodo enviado y una línea aprobada',
    (SELECT (SELECT count(*) FROM public.timesheet_periods WHERE staff_id = pg_temp.sid(1) AND submitted_at IS NOT NULL)::text || '/' ||
            (SELECT count(*) FROM public.timesheet_line_approvals WHERE status = 'approved'
               AND period_id IN (SELECT period_id FROM public.timesheet_periods WHERE staff_id = pg_temp.sid(1)))::text), '1/1');

  -- No-vacuidad: el partner puede marcar su periodo como enviado por UPDATE directo (el trigger es solo del senior_partner) y
  -- crear su periodo; el resto de los roles no cambia (D-16).
  v_n := pg_temp.rows_as(5, format($q$INSERT INTO public.timesheet_periods (staff_id, week_start_date, week_number, year)
    VALUES ('5e5e0000-0000-4000-8000-000000000005', %L, 1, 2026)$q$, pg_temp.w(-1)));
  PERFORM pg_temp.expect('caso 2: el partner sí crea su periodo', v_n::text, '1');
  v_n := pg_temp.rows_as(5, $q$UPDATE public.timesheet_periods SET total_hours = 0 WHERE period_id = 'b05e5e00-0000-4000-8000-000000000030'$q$);
  PERFORM pg_temp.expect('caso 2: el partner sí modifica su periodo sin bloquear', v_n::text, '1');
  v_n := pg_temp.rows_as(5, $q$INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at)
    VALUES ('5e5e0000-0000-4000-8000-000000000005', 'e05e5e00-0000-4000-8000-000000000001', '5e5ac700-0000-4000-8000-000000000001', now())$q$);
  PERFORM pg_temp.expect('caso 2: el partner sí inserta en timer_entries', v_n::text, '1');
  v_n := pg_temp.rows_as(8, format($q$INSERT INTO public.timesheet_periods (staff_id, week_start_date, week_number, year, submitted_at)
    VALUES ('5e5e0000-0000-4000-8000-000000000008', %L, 1, 2026, now())$q$, pg_temp.w(-5)));
  PERFORM pg_temp.expect('caso 2: hr_manager conserva el INSERT directo de un periodo (el trigger no es suyo)', v_n::text, '1');
  RAISE NOTICE 'PASS 2 — el senior_partner carga borradores y no puede aprobar líneas ni enviar por API directa; los demás roles no cambian';
END $$;

-- ── Caso 3: los guards de las funciones SECURITY DEFINER ────────────────────
DO $$
DECLARE
  v_err   text;
  v_msg   text;
  v_state text;
  v_n     integer;
BEGIN
  PERFORM pg_temp.impersonate(1);

  -- submit (con el SQLSTATE del contrato de error)
  BEGIN
    PERFORM public.submit_timesheet_safe('b05e5e00-0000-4000-8000-000000000002', pg_temp.sid(1),
      ARRAY['e05e5e00-0000-4000-8000-000000000001']::uuid[], ARRAY['5e5ac700-0000-4000-8000-000000000001']::uuid[], false);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    v_msg := SQLERRM;
  END;
  PERFORM pg_temp.expect('caso 3: submit_timesheet_safe', v_msg || '/' || v_state, 'OWN_HOURS_NOT_ALLOWED/42501');

  v_err := pg_temp.try($q$SELECT public.unsubmit_timesheet_safe('b05e5e00-0000-4000-8000-000000000001')$q$);
  PERFORM pg_temp.expect('caso 3: unsubmit_timesheet_safe', v_err, 'OWN_HOURS_NOT_ALLOWED');
  v_err := pg_temp.try($q$SELECT public.request_timesheet_reversal('b05e5e00-0000-4000-8000-000000000001', 'week', NULL, 'corregir', NULL)$q$);
  PERFORM pg_temp.expect('caso 3: request_timesheet_reversal(week)', v_err, 'OWN_HOURS_NOT_ALLOWED');
  v_err := pg_temp.try($q$SELECT public.request_timesheet_reversal('b05e5e00-0000-4000-8000-000000000001', 'line',
    'e05e5e00-0000-4000-8000-000000000001', 'corregir', '5e5ac700-0000-4000-8000-000000000001')$q$);
  PERFORM pg_temp.expect('caso 3: request_timesheet_reversal(line)', v_err, 'OWN_HOURS_NOT_ALLOWED');
  -- Enmienda 1: la hoja y el cronómetro SÍ le ofrecen encargos y el cronómetro arranca (SPD no tiene uno abierto); lo que no hace es enviar.
  SELECT count(*) INTO v_n FROM public.list_loggable_engagements();
  IF v_n < 1 THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 3: el senior_partner debía ver encargos cargables (%)', v_n;
  END IF;
  PERFORM pg_temp.impersonate(4);
  IF public.start_timer_entry('e05e5e00-0000-4000-8000-000000000001', '5e5ac700-0000-4000-8000-000000000001', NULL) IS NULL THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 3: el senior_partner debía poder iniciar el cronómetro';
  END IF;
  PERFORM pg_temp.impersonate(1);

  -- No-vacuidad: las mismas llamadas de un partner NO chocan con el guard (fallan, si fallan, por otra regla), y le ofrecen encargos.
  PERFORM pg_temp.impersonate(5);
  v_err := pg_temp.try($q$SELECT public.unsubmit_timesheet_safe('b05e5e00-0000-4000-8000-000000000030')$q$);
  IF v_err IS NOT DISTINCT FROM 'OWN_HOURS_NOT_ALLOWED' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 3: el guard de unsubmit tocó al partner';
  END IF;
  v_err := pg_temp.try($q$SELECT public.request_timesheet_reversal('b05e5e00-0000-4000-8000-000000000030', 'week', NULL, 'corregir', NULL)$q$);
  IF v_err IS NOT DISTINCT FROM 'OWN_HOURS_NOT_ALLOWED' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 3: el guard de la reversión tocó al partner';
  END IF;
  SELECT count(*) INTO v_n FROM public.list_loggable_engagements();
  IF v_n < 1 THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 3: el partner debía ver encargos cargables (%).', v_n;
  END IF;
  PERFORM pg_temp.nosession();
  RAISE NOTICE 'PASS 3 — submit, unsubmit y la reversión week/line dan OWN_HOURS_NOT_ALLOWED (42501) al senior_partner y no al partner; el cronómetro y la lista de encargos funcionan';
END $$;

-- ── Caso 4: controles — los demás roles y la ausencia de sesión no cambian (D-16) ──
DO $$
DECLARE
  v_res  jsonb;
  v_id   uuid;
  v_n    bigint;
BEGIN
  PERFORM pg_temp.impersonate(5);
  v_res := public.submit_timesheet_safe('b05e5e00-0000-4000-8000-000000000030', pg_temp.sid(5),
    ARRAY['e05e5e00-0000-4000-8000-000000000001']::uuid[], ARRAY['5e5ac700-0000-4000-8000-000000000001']::uuid[], false);
  IF (v_res->>'new_auto_approved')::int <> 1 THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 4: el partner debía enviar y autoaprobar su hoja (%)', v_res;
  END IF;
  -- start_timer_entry del partner: ya tiene un cronómetro abierto (caso 2): el error es RUNNING_TIMER_EXISTS, no el del guard.
  PERFORM pg_temp.expect('caso 4: el partner llega hasta la regla del cronómetro abierto',
    substr(pg_temp.try($q$SELECT public.start_timer_entry('e05e5e00-0000-4000-8000-000000000001', '5e5ac700-0000-4000-8000-000000000001', NULL)$q$), 1, 20),
    'RUNNING_TIMER_EXISTS');
  -- HR1 (no carga horas, pero no es senior_partner): conserva lo que ya podía hacer hoy.
  PERFORM pg_temp.impersonate(8);
  v_id := public.start_timer_entry('e05e5e00-0000-4000-8000-000000000001', '5e5ac700-0000-4000-8000-000000000001', NULL);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 4: hr_manager debía poder iniciar el cronómetro como hasta ahora';
  END IF;
  v_n := pg_temp.rows_as(8, format($q$INSERT INTO public.timesheet_periods (staff_id, week_start_date, week_number, year)
    VALUES ('5e5e0000-0000-4000-8000-000000000008', %L, 1, 2026)$q$, pg_temp.w(-1)));
  PERFORM pg_temp.expect('caso 4: hr_manager conserva el INSERT de su periodo', v_n::text, '1');
  -- Sin sesión (ETL, service_role): current_role_key() es NULL y el guard no actúa.
  PERFORM pg_temp.nosession();
  v_res := public.submit_timesheet_safe('b05e5e00-0000-4000-8000-000000000025', pg_temp.sid(10),
    ARRAY['e05e5e00-0000-4000-8000-000000000001']::uuid[], ARRAY['5e5ac700-0000-4000-8000-000000000001']::uuid[], false);
  IF (v_res->>'new_pending')::int < 1 THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 4: sin sesión el envío debía seguir funcionando (%)', v_res;
  END IF;
  RAISE NOTICE 'PASS 4 — el partner, hr_manager y la ausencia de sesión conservan su comportamiento';
END $$;

-- ── Caso 5: lectura de firma e historia intactas (los borradores del caso 2 no cuentan) ────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.expect('caso 5: SPA ve las entradas de otra persona (firma)',
    (pg_temp.count_as(1, $q$SELECT count(*) FROM public.time_entries WHERE staff_id = '5e5e0000-0000-4000-8000-00000000000a'$q$) > 0)::text, 'true');
  PERFORM pg_temp.expect('caso 5: SPA ve las entradas de su semana aprobada',
    (pg_temp.count_as(1, $q$SELECT count(*) FROM public.time_entries WHERE period_id = 'b05e5e00-0000-4000-8000-000000000001'$q$))::text, '5');
  PERFORM pg_temp.expect('caso 5: SPA ve sus periodos',
    (pg_temp.count_as(1, $q$SELECT count(*) FROM public.timesheet_periods WHERE staff_id = '5e5e0000-0000-4000-8000-000000000001'$q$) >= 2)::text, 'true');
  PERFORM pg_temp.expect('caso 5: SPA ve las líneas aprobadas propias',
    (pg_temp.count_as(1, $q$SELECT count(*) FROM public.timesheet_line_approvals WHERE approval_id = 'd05e5e00-0000-4000-8000-000000000001'$q$))::text, '1');
  PERFORM pg_temp.expect('caso 5: SPA ve las líneas de otra persona (firma)',
    (pg_temp.count_as(1, $q$SELECT count(*) FROM public.timesheet_line_approvals WHERE period_id = 'b05e5e00-0000-4000-8000-000000000020'$q$))::text, '1');
  -- Nada enviado ni aprobado cambió por lo intentado en los casos 2 y 3 (D-15, CA-53/54).
  PERFORM pg_temp.expect('caso 5: la huella de la historia de SPA no cambió',
    (SELECT md5(
  COALESCE((SELECT string_agg(tp::text, '|' ORDER BY tp.period_id) FROM public.timesheet_periods tp
             WHERE tp.staff_id = pg_temp.sid(1) AND tp.submitted_at IS NOT NULL), '') ||
  COALESCE((SELECT string_agg(te::text, '|' ORDER BY te.time_id) FROM public.time_entries te
             WHERE te.period_id = 'b05e5e00-0000-4000-8000-000000000001'), '') ||
  COALESCE((SELECT string_agg(tla::text, '|' ORDER BY tla.approval_id) FROM public.timesheet_line_approvals tla
             WHERE tla.period_id IN (SELECT period_id FROM public.timesheet_periods WHERE staff_id = pg_temp.sid(1))), ''))),
    (SELECT h FROM sp_huella));
  RAISE NOTICE 'PASS 5 — el senior_partner conserva la consulta de firma y su historia no cambió';
END $$;

-- ── Caso 6: INV-04 — los gerentes no ganan visibilidad sobre la historia del senior_partner (DS-1) ──
DO $$
BEGIN
  PERFORM pg_temp.impersonate(9);
  PERFORM pg_temp.expect('caso 6: M1 no puede aprobar el periodo aprobado de SPA',
    public.can_approve_timesheet(pg_temp.uid(9), 'b05e5e00-0000-4000-8000-000000000001')::text, 'false');
  PERFORM pg_temp.expect('caso 6: M1 no puede aprobar el borrador de SPA',
    public.can_approve_timesheet(pg_temp.uid(9), 'b05e5e00-0000-4000-8000-000000000002')::text, 'false');
  PERFORM pg_temp.expect('caso 6: my_approvable_period_ids de M1 sin periodos de SPA',
    (SELECT count(*) FROM public.my_approvable_period_ids() p
      WHERE p IN ('b05e5e00-0000-4000-8000-000000000001', 'b05e5e00-0000-4000-8000-000000000002'))::text, '0');
  -- Y por la RLS de aprobadores no puede editar los periodos de SPA (D-14 conserva solo su lectura de responsable).
  PERFORM pg_temp.expect('caso 6: M1 no modifica el periodo de SPA',
    pg_temp.rows_as(9, $q$UPDATE public.timesheet_periods SET total_hours = 0 WHERE period_id = 'b05e5e00-0000-4000-8000-000000000002'$q$)::text, '0');
  -- No-vacuidad: M1 sí aprueba la boleta de una persona que no se autoaprueba en su encargo.
  PERFORM pg_temp.expect('caso 6: M1 sí aprueba la boleta de AS1 en E_CLI',
    public.can_approve_timesheet(pg_temp.uid(9), 'b05e5e00-0000-4000-8000-000000000023')::text, 'true');
  PERFORM pg_temp.expect('caso 6: M1 sí modifica el periodo de AS1 que le toca aprobar',
    pg_temp.rows_as(9, $q$UPDATE public.timesheet_periods SET total_hours = 0 WHERE period_id = 'b05e5e00-0000-4000-8000-000000000023'$q$)::text, '1');
  PERFORM pg_temp.nosession();
  RAISE NOTICE 'PASS 6 — conservar timesheet.self_approve evita que los gerentes lean o editen la historia del senior_partner';
END $$;

-- ── Caso 7: el seguimiento de horas ─────────────────────────────────────────
DO $$
DECLARE
  v_s1   constant uuid := '50c5e500-0000-4000-8000-000000000001';
  v_s2   constant uuid := '50c5e500-0000-4000-8000-000000000002';
  v      jsonb;
  v_exp  integer;
  v_hist_a constant date := DATE '2026-05-25';
  v_hist_b constant date := DATE '2026-06-30';
  v_ids  uuid[];
BEGIN
  PERFORM pg_temp.impersonate(6);

  -- Quiénes figuran como obligados en S1 según el permiso timesheet.create (la definición del seguimiento).
  SELECT count(*) INTO v_exp
    FROM public.staff s
    JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
   WHERE s.society_id = v_s1 AND s.staff_id IN (SELECT pg_temp.sid(n) FROM generate_series(1, 10) n)
     AND EXISTS (SELECT 1 FROM public.authorization_role_permissions rp
                  WHERE rp.role_key = ur.role_key AND rp.permission_key = 'timesheet.create');
  IF v_exp < 3 THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 7 (premisa): se esperaban al menos 3 obligados en S1 (PT1, M1, AS1) y hay %', v_exp;
  END IF;

  -- Semanas recientes, sociedad S1.
  v := public.hours_tracking_overview(pg_temp.w(-4), pg_temp.w(-1) + 6, v_s1);
  PERFORM pg_temp.expect('caso 7: obligados de S1', (v #>> '{submission,summary,tracked_people}'), v_exp::text);
  SELECT COALESCE(array_agg((p->>'staff_id')::uuid), '{}') INTO v_ids FROM jsonb_array_elements(v #> '{submission,people}') p;
  IF v_ids && ARRAY[pg_temp.sid(1), pg_temp.sid(3), pg_temp.sid(4)] THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 7: un senior_partner figura entre las personas con semanas adeudadas (%)', v_ids;
  END IF;
  -- No-vacuidad: quienes sí registran horas y no las tienen al día figuran (PT1, M1 y AS1), y las cifras cuadran sin el senior_partner.
  IF NOT (v_ids @> ARRAY[pg_temp.sid(5), pg_temp.sid(9), pg_temp.sid(10)]) THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 7: PT1, M1 y AS1 debían figurar con semanas adeudadas (%)', v_ids;
  END IF;
  PERFORM pg_temp.expect('caso 7: con deuda = personas listadas',
    (v #>> '{submission,summary,with_owed_weeks}'), jsonb_array_length(v #> '{submission,people}')::text);
  PERFORM pg_temp.expect('caso 7: al día = obligados - con deuda',
    (v #>> '{submission,summary,up_to_date}'), ((v #>> '{submission,summary,tracked_people}')::int - (v #>> '{submission,summary,with_owed_weeks}')::int)::text);

  -- Sociedad S2: SPB es la única persona; no es obligado.
  v := public.hours_tracking_overview(pg_temp.w(-4), pg_temp.w(-1) + 6, v_s2);
  PERFORM pg_temp.expect('caso 7: S2 sin obligados', (v #>> '{submission,summary,tracked_people}'), '0');
  PERFORM pg_temp.expect('caso 7: S2 sin personas con deuda', jsonb_array_length(v #> '{submission,people}')::text, '0');
  -- El bloque de aprobaciones SÍ lo incluye como responsable de la boleta pendiente de AS1 (CA-44).
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{approvals,by_approver}') a
                  WHERE (a->>'approver_staff_id')::uuid = pg_temp.sid(2)) THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 7: SPB debía figurar como responsable de aprobaciones (%)', v #> '{approvals,by_approver}';
  END IF;

  -- Sin filtro de sociedad y en un rango histórico.
  v := public.hours_tracking_overview(v_hist_a, v_hist_b, NULL);
  SELECT COALESCE(array_agg((p->>'staff_id')::uuid), '{}') INTO v_ids FROM jsonb_array_elements(v #> '{submission,people}') p;
  IF v_ids && ARRAY[pg_temp.sid(1), pg_temp.sid(2), pg_temp.sid(3), pg_temp.sid(4)] THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 7: un senior_partner figura en un rango histórico (%)', v_ids;
  END IF;
  IF NOT (v_ids @> ARRAY[pg_temp.sid(5)]) THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 7: PT1 debía figurar en el rango histórico (%)', v_ids;
  END IF;
  PERFORM pg_temp.nosession();
  RAISE NOTICE 'PASS 7 — el senior_partner no es obligado en ninguna sociedad ni rango; sí figura como responsable de aprobaciones';
END $$;

-- ── Caso 8: aprobación de terceros intacta; la línea propia no se aprueba ────
DO $$
DECLARE
  v_n bigint;
BEGIN
  PERFORM pg_temp.impersonate(2);
  PERFORM pg_temp.expect('caso 8: SPB puede aprobar la línea de AS1 en su no-Cliente',
    public.can_approve_timesheet_line(pg_temp.uid(2), 'b05e5e00-0000-4000-8000-000000000021', 'e05e5e00-0000-4000-8000-000000000002')::text, 'true');
  v_n := pg_temp.rows_as(2, $q$UPDATE public.timesheet_line_approvals SET status = 'approved', approved_by = '5e5e0000-0000-4000-8000-000000000002',
    approved_at = now() WHERE approval_id = 'd05e5e00-0000-4000-8000-000000000021'$q$);
  PERFORM pg_temp.expect('caso 8: SPB aprueba la línea de AS1 (1 fila)', v_n::text, '1');
  PERFORM pg_temp.expect('caso 8: la línea de AS1 queda aprobada por SPB',
    (SELECT status || '/' || (approved_by = pg_temp.sid(2))::text FROM public.timesheet_line_approvals WHERE approval_id = 'd05e5e00-0000-4000-8000-000000000021'),
    'approved/true');
  -- La línea de su propia boleta histórica no.
  PERFORM pg_temp.expect('caso 8: SPB no puede aprobar su propia línea',
    public.can_approve_timesheet_line(pg_temp.uid(2), 'b05e5e00-0000-4000-8000-000000000010', 'e05e5e00-0000-4000-8000-000000000002')::text, 'false');
  PERFORM pg_temp.expect('caso 8: la línea propia no figura entre los pares aprobables',
    (SELECT count(*) FROM public.get_approvable_pairs(ARRAY['b05e5e00-0000-4000-8000-000000000010']::uuid[],
       ARRAY['e05e5e00-0000-4000-8000-000000000002']::uuid[]))::text, '0');
  v_n := pg_temp.rows_as(2, $q$UPDATE public.timesheet_line_approvals SET status = 'approved', approved_by = '5e5e0000-0000-4000-8000-000000000002',
    approved_at = now() WHERE approval_id = 'd05e5e00-0000-4000-8000-000000000010'$q$);
  PERFORM pg_temp.expect('caso 8: el UPDATE de su línea propia alcanza 0 filas', v_n::text, '0');
  -- Sigue sin autorización general sobre encargos Cliente: es socio de E_CLI2 y no aprueba la boleta de AS1 allí (D-07, CA-42).
  PERFORM pg_temp.expect('caso 8: SPB no aprueba horas de un encargo Cliente donde es socio',
    public.can_approve_timesheet_line(pg_temp.uid(2), 'b05e5e00-0000-4000-8000-000000000024', 'e05e5e00-0000-4000-8000-000000000004')::text, 'false');
  -- No-vacuidad: el gerente del Cliente sí.
  PERFORM pg_temp.expect('caso 8: M1 sí aprueba en E_CLI2 (es su gerente)',
    public.can_approve_timesheet_line(pg_temp.uid(9), 'b05e5e00-0000-4000-8000-000000000024', 'e05e5e00-0000-4000-8000-000000000004')::text, 'true');
  PERFORM pg_temp.nosession();
  RAISE NOTICE 'PASS 8 — el senior_partner aprueba horas de terceros por designación y no la línea de su propia boleta';
END $$;

-- ── Caso 9: la campana ──────────────────────────────────────────────────────
DO $$
DECLARE
  v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(1);
  v := public.get_my_notification_aggregates();
  IF v ? 'timesheet.overdue' OR v ? 'timesheet.reverted' OR v ? 'timesheet.pending_approval' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 9: SPA recibe contadores de horas propias (%)', v;
  END IF;
  PERFORM pg_temp.expect('caso 9: SPA sin tareas de aprobación por ser senior_partner',
    COALESCE(v #>> '{approval.lines_to_approve,count}', '0'), '0');

  PERFORM pg_temp.impersonate(2);
  v := public.get_my_notification_aggregates();
  IF v ? 'timesheet.overdue' OR v ? 'timesheet.reverted' OR v ? 'timesheet.pending_approval' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 9: SPB recibe contadores de horas propias (%)', v;
  END IF;
  -- Las dos boletas pendientes de AS1 (w-2 y w-1): la de w-3 ya se aprobó en el caso 8 y su propia boleta pendiente no cuenta.
  PERFORM pg_temp.expect('caso 9: SPB ve solo las horas de terceros que le toca aprobar',
    v #>> '{approval.lines_to_approve,count}', '2');
  -- No-vacuidad: un partner sí recibe el contador de semanas atrasadas.
  PERFORM pg_temp.impersonate(5);
  v := public.get_my_notification_aggregates();
  IF NOT (v ? 'timesheet.overdue') THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 9: el partner debía seguir recibiendo timesheet.overdue (%)', v;
  END IF;
  PERFORM pg_temp.nosession();
  RAISE NOTICE 'PASS 9 — la campana del senior_partner no trae horas propias y sí las horas de terceros que le corresponde aprobar';
END $$;

-- ── Caso 10: veredictos sobre horas propias ─────────────────────────────────
DO $$
DECLARE
  v_n integer;
BEGIN
  PERFORM pg_temp.nosession();
  -- AD1 rechaza la línea propia de SPB y SPB rechaza la de AS1 (el trigger de veredictos emite al dueño de la boleta).
  UPDATE public.timesheet_line_approvals SET status = 'rejected', approved_by = pg_temp.sid(6), review_notes = 'prueba'
   WHERE approval_id = 'd05e5e00-0000-4000-8000-000000000010';
  UPDATE public.timesheet_line_approvals SET status = 'rejected', approved_by = pg_temp.sid(2), review_notes = 'prueba'
   WHERE approval_id = 'd05e5e00-0000-4000-8000-000000000022';
  SELECT count(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = pg_temp.sid(2) AND type_key IN ('approval.line_rejected', 'approval.line_approved', 'approval.revision_requested');
  PERFORM pg_temp.expect('caso 10: SPB sin veredictos de horas propias', v_n::text, '0');
  SELECT count(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = pg_temp.sid(10) AND type_key = 'approval.line_rejected';
  PERFORM pg_temp.expect('caso 10: AS1 sí recibe el rechazo de su línea (no-vacuidad)', v_n::text, '1');
  -- Los otros dos tipos tampoco le llegan, por la puerta única de escritura.
  PERFORM public.notify_staff('approval.line_approved', pg_temp.sid(1), 'x', '{}'::jsonb);
  PERFORM public.notify_staff('approval.revision_requested', pg_temp.sid(1), 'x', '{}'::jsonb);
  PERFORM public.notify_staff('timesheet.overdue', pg_temp.sid(1), 'x', '{}'::jsonb);
  SELECT count(*) INTO v_n FROM public.notifications WHERE recipient_staff_id = pg_temp.sid(1);
  PERFORM pg_temp.expect('caso 10: notify_staff no escribe horas propias para el senior_partner', v_n::text, '0');
  PERFORM public.notify_staff('approval.line_approved', pg_temp.sid(5), 'x', '{}'::jsonb);
  SELECT count(*) INTO v_n FROM public.notifications WHERE recipient_staff_id = pg_temp.sid(5) AND type_key = 'approval.line_approved';
  PERFORM pg_temp.expect('caso 10: el partner sí recibe sus veredictos (no-vacuidad)', v_n::text, '1');
  RAISE NOTICE 'PASS 10 — los veredictos de horas propias ya no llegan al senior_partner y siguen llegando a los demás';
END $$;

-- ── Caso 11: otros módulos ──────────────────────────────────────────────────
DO $$
DECLARE
  v_n integer;
BEGIN
  PERFORM pg_temp.nosession();
  PERFORM public.notify_staff('client.created', pg_temp.sid(1), NULL, '{}'::jsonb);
  SELECT count(*) INTO v_n FROM public.notifications WHERE recipient_staff_id = pg_temp.sid(1) AND type_key = 'client.created';
  PERFORM pg_temp.expect('caso 11: el senior_partner conserva client.created', v_n::text, '1');
  DELETE FROM public.notifications;
  RAISE NOTICE 'PASS 11 — las notificaciones de otros módulos no cambian';
END $$;

-- ── Caso 12: el resumen diario ──────────────────────────────────────────────
DO $$
DECLARE
  v_mon  date := pg_temp.w(0);
  v_tue  date := pg_temp.w(0) + 1;
  v_b    jsonb;
  v_n    integer;
  v_keys text;
BEGIN
  PERFORM pg_temp.nosession();
  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- SPA: sin responsabilidades, sin horas de terceros y sin bloque de horas propias: sin correo (CA-29, 34, 38).
  PERFORM pg_temp.expect('caso 12: SPA no recibe resumen el lunes', COALESCE(pg_temp.blocks(1, v_mon)::text, 'sin-resumen'), 'sin-resumen');

  -- SPA con un rechazo de horas y una devolución de gastos en la ventana: el bloque conserva solo la de gastos (CA-30, 33).
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload, created_at) VALUES
    (pg_temp.sid(1), 'approval.line_rejected', 'x1', '{"engagement_code":"SPH01","reason":"falta detalle"}'::jsonb,
      ((v_mon - 1)::timestamp + time '12:00') AT TIME ZONE 'America/La_Paz'),
    (pg_temp.sid(1), 'fund.expense.returned_no_support', 'x2', '{"request_number":"FR-1","reason":"sin respaldo"}'::jsonb,
      ((v_mon - 1)::timestamp + time '12:00') AT TIME ZONE 'America/La_Paz');
  v_b := pg_temp.blocks(1, v_mon);
  IF v_b IS NULL OR NOT v_b ? 'returns' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 12: SPA debía recibir el resumen por la devolución de gastos (%)', v_b;
  END IF;
  PERFORM pg_temp.expect('caso 12: returns sin el rechazo de horas propias',
    (SELECT string_agg(i->>'type', ',') FROM jsonb_array_elements(v_b #> '{returns,items}') i), 'fund.expense.returned_no_support');
  IF v_b ? 'own_hours' OR v_b ? 'congrats' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 12: SPA recibió own_hours o felicitación (%)', v_b;
  END IF;
  DELETE FROM public.notifications;

  -- SPB: con horas de terceros por aprobar (la boleta propia no cuenta), sin felicitación ni horas propias (CA-31, 32, 36).
  v_b := pg_temp.blocks(2, v_mon);
  IF v_b IS NULL OR NOT v_b ? 'hours_to_approve' OR v_b ? 'congrats' OR v_b ? 'own_hours' THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 12: SPB con pendientes de terceros debía ver solo hours_to_approve (%)', v_b;
  END IF;
  PERFORM pg_temp.expect('caso 12: SPB cuenta solo la boleta de AS1',
    (SELECT sum((i->>'count')::int)::text FROM jsonb_array_elements(v_b #> '{hours_to_approve,items}') i), '1');
  -- El martes llega lo urgente (la boleta se envió hace más de una semana) y mantiene su urgencia.
  v_b := pg_temp.blocks(2, v_tue);
  PERFORM pg_temp.expect('caso 12: el martes SPB recibe lo urgente', v_b #>> '{hours_to_approve,urgent}', 'true');

  -- SPB al día: aprueba la última boleta de AS1. Con responsabilidad efectiva y sin pendientes (su línea propia no cuenta): solo felicitación (CA-35).
  UPDATE public.timesheet_line_approvals SET status = 'approved', approved_by = pg_temp.sid(2), approved_at = now()
   WHERE approval_id = 'd05e5e00-0000-4000-8000-000000000020';
  DELETE FROM public.notifications;
  v_b := pg_temp.blocks(2, v_mon);
  SELECT string_agg(k, ',' ORDER BY k) INTO v_keys FROM jsonb_object_keys(COALESCE(v_b, '{}'::jsonb)) k;
  PERFORM pg_temp.expect('caso 12: SPB al día solo recibe la felicitación', v_keys, 'congrats');
  PERFORM pg_temp.expect('caso 12: el martes SPB al día no recibe nada', COALESCE(pg_temp.blocks(2, v_tue)::text, 'sin-resumen'), 'sin-resumen');

  -- SPC: gerente de una solicitud entregada, sin gastos por aprobar: felicitación; con un gasto pendiente: no (CA-37).
  IF NOT COALESCE(pg_temp.blocks(3, v_mon) ? 'congrats', false) THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 12: SPC con responsabilidad de fondos y sin pendientes debía recibir la felicitación (%)', pg_temp.blocks(3, v_mon);
  END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status)
  VALUES ('f05e5e00-0000-4000-8000-000000000001', '40e5e500-0000-4000-8000-000000000001', CURRENT_DATE, 100, 'BOB', 'pendiente_aprobacion');
  SET LOCAL session_replication_role = origin;
  IF COALESCE(pg_temp.blocks(3, v_mon) ? 'congrats', false) THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 12: SPC con un gasto por aprobar no debía recibir la felicitación (%)', pg_temp.blocks(3, v_mon);
  END IF;
  DELETE FROM public.fund_request_expenses WHERE fund_request_id = 'f05e5e00-0000-4000-8000-000000000001';

  -- SPD: una solicitud en borrador y un encargo cancelado no son responsabilidad efectiva (DS-2): sin resumen.
  PERFORM pg_temp.expect('caso 12: SPD sin responsabilidad efectiva no recibe resumen', COALESCE(pg_temp.blocks(4, v_mon)::text, 'sin-resumen'), 'sin-resumen');

  -- Controles de D-16: HR1 conserva la felicitación y PT1 el bloque de horas propias.
  IF NOT COALESCE(pg_temp.blocks(8, v_mon) ? 'congrats', false) THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 12: hr_manager debía conservar la felicitación (%)', pg_temp.blocks(8, v_mon);
  END IF;
  IF NOT COALESCE(pg_temp.blocks(5, v_mon) ? 'own_hours', false) THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 12: el partner debía conservar el bloque de horas propias (%)', pg_temp.blocks(5, v_mon);
  END IF;

  -- Dos corridas del mismo día: una sola fila digest.daily por persona (CA-39).
  PERFORM 1 FROM public.notif_emit_daily_digest(v_mon, false);
  PERFORM 1 FROM public.notif_emit_daily_digest(v_mon, false);
  SELECT count(*) INTO v_n FROM public.notification_emails WHERE type_key = 'digest.daily' AND recipient_staff_id = pg_temp.sid(2);
  PERFORM pg_temp.expect('caso 12: una sola fila digest.daily para SPB', v_n::text, '1');
  SELECT count(*) INTO v_n FROM public.notification_emails WHERE type_key = 'digest.daily' AND recipient_staff_id IN (pg_temp.sid(1), pg_temp.sid(4));
  PERFORM pg_temp.expect('caso 12: sin filas digest.daily para los senior_partner sin contenido', v_n::text, '0');
  DELETE FROM public.notification_emails;
  RAISE NOTICE 'PASS 12 — el resumen diario del senior_partner trae solo lo que le corresponde y no se duplica';
END $$;

-- ── Caso 13: la validación previa a la baja ─────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.nosession();
  PERFORM pg_temp.expect('caso 13: el senior_partner no tiene horas faltantes al darse de baja',
    public.check_pending_hours_before_termination(pg_temp.sid(1), current_date)::text, '[]');
  -- No-vacuidad: el partner, con las mismas condiciones, sí las tiene.
  IF public.check_pending_hours_before_termination(pg_temp.sid(5), current_date) = '[]'::jsonb THEN
    RAISE EXCEPTION 'SP HORAS FAIL — caso 13: el partner debía tener horas faltantes al darse de baja';
  END IF;
  RAISE NOTICE 'PASS 13 — la baja de un senior_partner no reclama horas propias; la del partner sí';
END $$;

DO $$ BEGIN RAISE NOTICE 'SENIOR PARTNER HORAS PROPIAS: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
