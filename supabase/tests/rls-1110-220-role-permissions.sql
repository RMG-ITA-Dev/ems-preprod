-- 1110-220 — Solo Talento Humano y Sistemas crean lo administrativo (bugs/1110-220/plan_v3.md N1-N19, plan_v5.md).
--   · Encargos no-Cliente (funcion 0/2/3) y sus OTs: solo admin, hr_manager y hr_analyst los crean.
--   · plan_v5: en un no-Cliente manager_id es el "Aprobador de horas": obligatorio, elegido entre 14 roles por admin o TH
--     (sin autoasignación). Aprueba horas y mira; no edita aunque sea de TH. TH escribe lo que creó.
--   · Contabilidad (accounting_manager), Riesgos (risk_supervisor) y Secretaría (secretariat_head) no crean ni editan.
--   · Secretaría ve solo lo que gerencia.
--   · TH elige al crear si el no-Cliente lleva OT y si sus horas requieren aprobación.
--
-- Corre desde supabase/tests/local/run-rls-tests.sh, al final (estado definitivo: B5/D1 aplicados). Transacción única,
-- SIEMPRE hace ROLLBACK. Salida de éxito: una NOTICE por chequeo y "1110-220 ROLES: ALL CHECKS PASSED (rolled back)".
--
-- Lo que se prueba ES la base real: alta por create_engagement_with_code como `authenticated` con el claim JWT del
-- usuario (triggers de perfil, autoasignación y reglas administrativas encendidos), RLS de engagements/work_orders
-- (permisivas + RESTRICTIVE "administrative write *") y las funciones de aprobación. Los encargos "ajenos" se siembran
-- como dueño con los triggers de réplica apagados.
--
-- Fixture (prefijo 1102): A accounting_manager · R risk_supervisor · S secretariat_head · M manager (Gerente normal) ·
-- X assistant (carga horas) · H hr_manager · Y hr_analyst · P partner. Todos con ficha Ruizmier Pelaez S.R.L. /
-- práctica code 1 / La Paz (oficina 1).
--   EM administrativo (funcion 0) de M, creado por M, Socio P · EC encargo de Cliente (funcion 1) de M, creado por M.
--   WM OT de EM (sembrada como dueño).
-- Cliente interno de Pelaez: el que siembra run-rls-tests.sh (c1000000-...-160, NIT 1006979026).

BEGIN;

INSERT INTO auth.users (id) VALUES
  ('a1102000-0000-4000-8000-000000000001'), ('a1102000-0000-4000-8000-000000000002'),
  ('a1102000-0000-4000-8000-000000000003'), ('a1102000-0000-4000-8000-000000000004'),
  ('a1102000-0000-4000-8000-000000000005'), ('a1102000-0000-4000-8000-000000000006'),
  ('a1102000-0000-4000-8000-000000000007'), ('a1102000-0000-4000-8000-000000000008');

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a1102000-0000-4000-8000-000000000001', 'manager', 'accounting_manager'),
  ('a1102000-0000-4000-8000-000000000002', 'manager', 'risk_supervisor'),
  ('a1102000-0000-4000-8000-000000000003', 'manager', 'secretariat_head'),
  ('a1102000-0000-4000-8000-000000000004', 'manager', 'manager'),
  ('a1102000-0000-4000-8000-000000000005', 'staff',   'assistant'),
  ('a1102000-0000-4000-8000-000000000006', 'manager', 'hr_manager'),
  ('a1102000-0000-4000-8000-000000000007', 'staff',   'hr_analyst'),
  ('a1102000-0000-4000-8000-000000000008', 'partner', 'partner')
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active, practica_id, society_id, city)
SELECT ('51102000-0000-4000-8000-00000000000' || n)::uuid, ('a1102000-0000-4000-8000-00000000000' || n)::uuid,
       'U' || n, 'R1102', true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
       'La Paz'
FROM (VALUES ('1'), ('2'), ('3'), ('4'), ('5'), ('6'), ('7'), ('8')) AS v(n);

INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active) VALUES
  ('c1102000-0000-4000-8000-000000000001', 'R1102 Cliente externo', 'R1102-TAX-001', true);

INSERT INTO public.activity_codes (activity_code, description, is_system, practica_id)
VALUES ('R1102-ACT', 'Harness Activity 1110-220', true, NULL)
ON CONFLICT (activity_code) WHERE (is_active = true) DO NOTHING;

SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, oficina, practica,
                                fecha_cierre, start_date, end_date, work_order_required, approval_required, is_internal,
                                society_id, manager_id, partner_id, created_by_staff_id)
VALUES
  ('e1102000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000160', 'R1102 EM', 'R1102-EM', 0, 1, 1,
   '2027-12-31', '2026-01-05', '2099-06-30', false, true, true,
   (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
   '51102000-0000-4000-8000-000000000004', '51102000-0000-4000-8000-000000000008', '51102000-0000-4000-8000-000000000004'),
  ('e1102000-0000-4000-8000-000000000002', 'c1102000-0000-4000-8000-000000000001', 'R1102 EC', 'R1102-EC', 1, 1, 1,
   '2027-12-31', '2026-01-05', '2099-06-30', true, true, false,
   (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
   '51102000-0000-4000-8000-000000000004', NULL, '51102000-0000-4000-8000-000000000004');
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, tax_rate, approval_status)
VALUES ('f1102000-0000-4000-8000-000000000001', 'e1102000-0000-4000-8000-000000000001', 'BOB', 'High', 0.13, 'Draft');
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.u(n integer) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT 'a1102000-0000-4000-8000-' || lpad(n::text, 12, '0') $$;

CREATE FUNCTION pg_temp.s(n integer) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT ('51102000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

CREATE FUNCTION pg_temp.impersonate(p_sub text) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true)
$$;

-- Alta administrativa por el RPC real, con el Gerente y la funcion que mande el llamador y work_order_required=false
-- en el payload (el trigger debe forzarlo a true para Talento Humano).
CREATE FUNCTION pg_temp.create_eng(p_name text, p_manager uuid, p_funcion smallint DEFAULT 0) RETURNS public.engagements
LANGUAGE sql AS $$
  SELECT public.create_engagement_with_code(
    p_engagement_name      := p_name,
    p_client_id            := CASE WHEN p_funcion = 1 THEN 'c1102000-0000-4000-8000-000000000001'::uuid
                                   ELSE 'c1000000-0000-4000-8000-000000000160'::uuid END,
    p_partner_id           := NULL,
    p_manager_id           := p_manager,
    p_start_date           := (now() AT TIME ZONE 'America/La_Paz')::date,
    p_end_date             := '2099-12-31'::date,
    p_status               := 'active',
    p_oficina              := 1::smallint,
    p_practica             := 1::smallint,
    p_funcion              := p_funcion,
    p_anio_fiscal          := 2026,
    p_work_order_required  := false,
    p_activity_required    := false,
    p_is_internal          := false,
    p_approval_required    := true,
    p_fecha_cierre         := '2026-03-31'::date,
    p_anio_fiscal_override := false,
    p_society_id           := (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.')
  );
$$;

-- Alta como el usuario: NULL si la base la rechazó.
CREATE FUNCTION pg_temp.try_create_as(p_n integer, p_name text, p_manager uuid, p_funcion smallint DEFAULT 0)
RETURNS public.engagements
LANGUAGE plpgsql AS $$
DECLARE v public.engagements;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(p_n));
  EXECUTE 'SET LOCAL ROLE authenticated';
  v := pg_temp.create_eng(p_name, p_manager, p_funcion);
  EXECUTE 'RESET ROLE';
  RETURN v;
EXCEPTION WHEN OTHERS THEN
  EXECUTE 'RESET ROLE';
  RETURN NULL;
END $$;

-- Filas que alcanza una escritura como el usuario (la RLS de USING oculta filas; la de WITH CHECK da error). -1 si falló.
CREATE FUNCTION pg_temp.rows_as(p_sub text, p_sql text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM pg_temp.impersonate(p_sub);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  EXECUTE 'RESET ROLE';
  RETURN n;
EXCEPTION WHEN OTHERS THEN
  EXECUTE 'RESET ROLE';
  RETURN -1;
END $$;

CREATE FUNCTION pg_temp.count_as(p_sub text, p_sql text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM pg_temp.impersonate(p_sub);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql INTO n;
  EXECUTE 'RESET ROLE';
  RETURN n;
END $$;

-- ── 1. Catálogo ────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_diff text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.authorization_roles
                  WHERE role_key = 'secretariat_head' AND is_active AND legacy_app_role = 'manager'
                    AND label_key = 'authz.role.secretariat_head') THEN
    RAISE EXCEPTION '1110-220 FAIL — falta secretariat_head activo con legacy_app_role manager';
  END IF;

  -- Alcances exactos: lo que cada uno TIENE y, con NULL, lo que NO debe tener.
  SELECT string_agg(role_key || ':' || permission_key || ' esperado ' || coalesce(esperado, 'NADA') || ' tiene ' || coalesce(tiene, 'NADA'), ', ')
    INTO v_diff
    FROM (
      SELECT e.role_key, e.permission_key, e.esperado, rp.scope_key AS tiene
        FROM (VALUES
          ('accounting_manager', 'engagement.read',                'department'),
          ('accounting_manager', 'work_order.read',                'department'),
          ('accounting_manager', 'work_order.payment_plan.approve','department'),
          ('accounting_manager', 'worksheet.read',                 'assigned_engagements'),
          ('accounting_manager', 'timesheet_approval.read',        'assigned_engagements'),
          ('accounting_manager', 'timesheet_approval.approve',     'assigned_engagements'),
          ('accounting_manager', 'timesheet_approval.reject',      'assigned_engagements'),
          ('accounting_manager', 'engagement.create',              NULL),
          ('accounting_manager', 'engagement.update',              NULL),
          ('accounting_manager', 'work_order.create',              NULL),
          ('accounting_manager', 'work_order.update',              NULL),
          ('accounting_manager', 'worksheet.create',               NULL),
          ('risk_supervisor',    'engagement.read',                'department'),
          ('risk_supervisor',    'work_order.risk.read',           'department'),
          ('risk_supervisor',    'work_order.risk.approve',        'department'),
          ('risk_supervisor',    'work_order.read',                'assigned_engagements'),
          ('risk_supervisor',    'worksheet.read',                 'assigned_engagements'),
          ('risk_supervisor',    'timesheet_approval.read',        'assigned_engagements'),
          ('risk_supervisor',    'timesheet_approval.approve',     'assigned_engagements'),
          ('risk_supervisor',    'timesheet_approval.reject',      'assigned_engagements'),
          ('risk_supervisor',    'engagement.create',              NULL),
          ('risk_supervisor',    'engagement.update',              NULL),
          ('risk_supervisor',    'work_order.create',              NULL),
          ('risk_supervisor',    'work_order.update',              NULL),
          ('risk_supervisor',    'worksheet.create',               NULL),
          ('secretariat_head',   'engagement.read',                'assigned_engagements'),
          ('secretariat_head',   'work_order.read',                'assigned_engagements'),
          ('secretariat_head',   'worksheet.read',                 'assigned_engagements'),
          ('secretariat_head',   'timesheet_approval.approve',     'assigned_engagements'),
          ('secretariat_head',   'fund_request.create',            'own'),
          ('secretariat_head',   'engagement.create',              NULL),
          ('secretariat_head',   'engagement.update',              NULL),
          ('secretariat_head',   'work_order.create',              NULL),
          ('secretariat_head',   'work_order.update',              NULL),
          ('secretariat_head',   'worksheet.create',               NULL),
          ('secretariat_head',   'work_order.payment_plan.approve',NULL),
          ('hr_analyst',         'engagement.create',              'assigned_engagements'),
          ('hr_analyst',         'work_order.read',                'assigned_engagements'),
          ('hr_analyst',         'work_order.create',              'assigned_engagements'),
          ('hr_analyst',         'work_order.update',              'assigned_engagements'),
          ('hr_analyst',         'timesheet_approval.approve',     NULL),
          ('hr_analyst',         'worksheet.create',               NULL),
          ('hr_analyst',         'work_order.payment_plan.approve',NULL)
        ) AS e(role_key, permission_key, esperado)
        LEFT JOIN public.authorization_role_permissions rp
          ON rp.role_key = e.role_key AND rp.permission_key = e.permission_key
    ) x
   WHERE tiene IS DISTINCT FROM esperado;
  IF v_diff IS NOT NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — alcances inesperados: %', v_diff;
  END IF;
  IF (SELECT count(*) FROM public.authorization_role_permissions WHERE role_key = 'secretariat_head') <> 18 THEN
    RAISE EXCEPTION '1110-220 FAIL — secretariat_head debía tener 18 permisos';
  END IF;
  IF EXISTS (SELECT 1 FROM public.authorization_role_permissions
              WHERE role_key = 'secretariat_head'
                AND (permission_key LIKE 'competency.%' OR permission_key LIKE 'holiday.%'
                     OR permission_key = 'timesheet_admin_training_approval.manage')) THEN
    RAISE EXCEPTION '1110-220 FAIL — secretariat_head sin competencias, feriados ni capacitación';
  END IF;
  IF EXISTS (SELECT 1 FROM public.authorization_role_permissions
              WHERE role_key IN ('accounting_manager', 'risk_supervisor', 'secretariat_head')
                AND permission_key IN ('work_order.submit', 'engagement.delete')) THEN
    RAISE EXCEPTION '1110-220 FAIL — ninguno de los tres roles firma OT ni borra encargos';
  END IF;
  RAISE NOTICE 'PASS — catálogo: los tres roles solo miran y aprueban; hr_analyst gestiona OTs sin aprobar horas';
END $$;

-- ── 2. Alta: solo admin y Talento Humano crean no-Cliente ──────────────────────────────────────────────────────────
DO $$
DECLARE
  v_n   integer;
  v_eng public.engagements;
BEGIN
  -- Gerente normal y los tres roles: rechazados aunque manden funcion 0.
  FOREACH v_n IN ARRAY ARRAY[1, 2, 3, 4] LOOP
    v_eng := pg_temp.try_create_as(v_n, 'R1102 rechazo ' || v_n, pg_temp.s(v_n));
    IF v_eng.engagement_id IS NOT NULL THEN
      RAISE EXCEPTION '1110-220 FAIL — el sujeto % creó un encargo administrativo', v_n;
    END IF;
  END LOOP;

  -- No-vacuidad: el Gerente normal SÍ tiene engagement.create; lo frena la regla nueva del trigger, no un permiso.
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM pg_temp.create_eng('R1102 rechazo M', pg_temp.s(4));
    RESET ROLE;
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal creó un encargo administrativo';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    -- N1 (solo TH/Sistemas crean) o N12 (el Gerente normal no es Gerente de un administrativo): las dos rechazan.
    IF SQLERRM NOT LIKE '%solo Talento Humano y Sistemas%' AND SQLERRM NOT LIKE '%Gerente no valido%' THEN
      RAISE EXCEPTION '1110-220 FAIL — el rechazo del Gerente normal salió de otra regla: %', SQLERRM;
    END IF;
  END;

  -- hr_manager (plan_v5): ya no se autoasigna; queda el Aprobador que eligió y él como creador.
  v_eng := pg_temp.try_create_as(6, 'R1102 alta H', pg_temp.s(4));
  IF v_eng.engagement_id IS NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_manager debía poder crear un encargo administrativo';
  END IF;
  -- N16/Q3: TH elige si el administrativo lleva OT y si sus horas requieren aprobación (el payload se respeta).
  IF v_eng.manager_id IS DISTINCT FROM pg_temp.s(4) OR v_eng.created_by_staff_id IS DISTINCT FROM pg_temp.s(6)
     OR v_eng.work_order_required IS NOT FALSE OR v_eng.approval_required IS NOT TRUE THEN
    RAISE EXCEPTION '1110-220 FAIL — alta de hr_manager: Aprobador % (esperado el elegido), creador %, OT obligatoria % (esperado false, la elige TH), aprobación %',
      v_eng.manager_id, v_eng.created_by_staff_id, v_eng.work_order_required, v_eng.approval_required;
  END IF;

  -- hr_analyst: elige al Aprobador entre los 14 roles; él queda como creador.
  v_eng := pg_temp.try_create_as(7, 'R1102 alta Y', pg_temp.s(6));
  IF v_eng.engagement_id IS NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst debía poder crear un encargo administrativo con Gerente de TH';
  END IF;
  IF v_eng.manager_id IS DISTINCT FROM pg_temp.s(6) OR v_eng.created_by_staff_id IS DISTINCT FROM pg_temp.s(7)
     OR v_eng.work_order_required IS NOT FALSE OR v_eng.funcion <> 0 OR v_eng.is_internal IS NOT TRUE THEN
    RAISE EXCEPTION '1110-220 FAIL — alta de hr_analyst: Gerente %, creador %, OT obligatoria %, funcion %, interno %',
      v_eng.manager_id, v_eng.created_by_staff_id, v_eng.work_order_required, v_eng.funcion, v_eng.is_internal;
  END IF;

  -- plan_v5: el Analista de TH elige cualquiera de los 14 roles (Gerente normal, Contabilidad de su sociedad, Socio,
  -- Riesgos, Secretaría, otro de TH o él mismo).
  FOREACH v_n IN ARRAY ARRAY[4, 1, 8, 2, 3, 7] LOOP
    IF (pg_temp.try_create_as(7, 'R1102 Y con aprobador ' || v_n, pg_temp.s(v_n))).engagement_id IS NULL THEN
      RAISE EXCEPTION '1110-220 FAIL — hr_analyst debía poder elegir como Aprobador al sujeto %', v_n;
    END IF;
  END LOOP;

  -- plan_v5: fuera de la lista (asistente) o vacío, se rechaza.
  PERFORM pg_temp.impersonate(pg_temp.u(7));
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM pg_temp.create_eng('R1102 Y con asistente', pg_temp.s(5));
    RESET ROLE;
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst puso como Aprobador de horas a un asistente';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    IF SQLERRM NOT LIKE '%Aprobador de horas no valido%' THEN
      RAISE EXCEPTION '1110-220 FAIL — el rechazo del asistente salió de otra regla: %', SQLERRM;
    END IF;
  END;
  PERFORM pg_temp.impersonate(pg_temp.u(7));
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM pg_temp.create_eng('R1102 Y sin aprobador', NULL);
    RESET ROLE;
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst creó un administrativo sin Aprobador de horas';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    IF SQLERRM NOT LIKE '%Aprobador de horas es obligatorio%' THEN
      RAISE EXCEPTION '1110-220 FAIL — el rechazo del Aprobador vacío salió de otra regla: %', SQLERRM;
    END IF;
  END;

  -- plan_v5: el Gerente de Contabilidad solo es Aprobador de encargos de su sociedad.
  UPDATE public.staff SET society_id = (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.')
   WHERE staff_id = pg_temp.s(1);
  IF (pg_temp.try_create_as(7, 'R1102 Y con contabilidad ajena', pg_temp.s(1))).engagement_id IS NOT NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst eligió como Aprobador a Contabilidad de otra sociedad';
  END IF;
  UPDATE public.staff SET society_id = (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.')
   WHERE staff_id = pg_temp.s(1);
  -- Operador 2026-11-16: solo Contabilidad (alcance por sociedad) se limita a la del encargo (arriba). Talento Humano, Riesgos y el
  -- resto de los 15 roles aprueban encargos de cualquier sociedad: aquí el Gerente normal de otra sociedad SI se acepta.
  UPDATE public.staff SET society_id = (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.')
   WHERE staff_id = pg_temp.s(4);
  IF (pg_temp.try_create_as(7, 'R1102 Y con gerente ajeno', pg_temp.s(4))).engagement_id IS NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst no pudo elegir como Aprobador a alguien de otra sociedad';
  END IF;
  UPDATE public.staff SET society_id = (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.')
   WHERE staff_id = pg_temp.s(4);

  -- Admin elige a Contabilidad como Gerente de "alta Y" (admin no está en el fixture: se simula como dueño, que es
  -- lo que deja la regla de admin). Desde aquí Contabilidad es la Gerente elegida de ese encargo.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET manager_id = pg_temp.s(1) WHERE engagement_name = 'R1102 alta Y';
  PERFORM set_config('session_replication_role', 'origin', true);

  -- N13: Talento Humano no crea Control de Calidad (funcion 3); sí Capacitación (2).
  IF (pg_temp.try_create_as(6, 'R1102 calidad H', pg_temp.s(6), 3::smallint)).engagement_id IS NOT NULL
     OR (pg_temp.try_create_as(7, 'R1102 calidad Y', pg_temp.s(6), 3::smallint)).engagement_id IS NOT NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — Talento Humano creó un encargo de Control de Calidad';
  END IF;
  IF (pg_temp.try_create_as(7, 'R1102 capacitacion Y', pg_temp.s(6), 2::smallint)).engagement_id IS NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst debía poder crear Capacitación';
  END IF;

  -- N14: la Política de Planilla es solo de admin; el Gerente normal crea Cliente con OT y aprobación forzadas
  -- aunque el payload mande work_order_required=false.
  v_eng := pg_temp.try_create_as(4, 'R1102 cliente M', pg_temp.s(4), 1::smallint);
  IF v_eng.engagement_id IS NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal debía poder crear un encargo de Cliente';
  END IF;
  IF v_eng.work_order_required IS NOT TRUE OR v_eng.approval_required IS NOT TRUE THEN
    RAISE EXCEPTION '1110-220 FAIL — Cliente de un no-admin: OT obligatoria % y aprobación % debían ser true',
      v_eng.work_order_required, v_eng.approval_required;
  END IF;

  -- Talento Humano no crea Cliente (hr_analyst desde 0817-180; hr_manager desde plan_v3, N9).
  IF (pg_temp.try_create_as(7, 'R1102 cliente Y', pg_temp.s(4), 1::smallint)).engagement_id IS NOT NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst creó un encargo de Cliente';
  END IF;
  IF (pg_temp.try_create_as(6, 'R1102 cliente H', pg_temp.s(6), 1::smallint)).engagement_id IS NOT NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_manager creó un encargo de Cliente';
  END IF;
  RAISE NOTICE 'PASS — alta: solo Talento Humano crea no-Cliente; TH elige al Aprobador entre los 14 roles (obligatorio), la OT y la aprobación';
END $$;

-- ── 3. Candidatos a Aprobador de horas (los ve quien elige: admin y TH) ────────────────────────────────────────────────
DO $$
DECLARE v_ids uuid[];
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(7));
  SET LOCAL ROLE authenticated;
  SELECT array_agg(c.staff_id ORDER BY c.staff_id) INTO v_ids
    FROM public.get_hours_approver_candidates() c WHERE c.staff_id::text LIKE '51102000-%';
  RESET ROLE;
  -- plan_v5: los 14 roles; del fixture, todos menos el asistente (5).
  IF v_ids IS DISTINCT FROM ARRAY[pg_temp.s(1), pg_temp.s(2), pg_temp.s(3), pg_temp.s(4), pg_temp.s(6), pg_temp.s(7), pg_temp.s(8)] THEN
    RAISE EXCEPTION '1110-220 FAIL — candidatos a Aprobador para hr_analyst: % (esperado 1,2,3,4,6,7,8)', v_ids;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc pr CROSS JOIN LATERAL unnest(pr.proargnames) a(n)
              WHERE pr.oid = 'public.get_hours_approver_candidates()'::regprocedure AND a.n IN ('email', 'auth_user_id')) THEN
    RAISE EXCEPTION '1110-220 FAIL — get_hours_approver_candidates expone email o auth_user_id';
  END IF;

  -- Quien no elige (Gerente normal, Socio) no ve la lista aunque tenga engagement.create/.update.
  IF pg_temp.count_as(pg_temp.u(4), 'SELECT count(*) FROM public.get_hours_approver_candidates()') <> 0
     OR pg_temp.count_as(pg_temp.u(8), 'SELECT count(*) FROM public.get_hours_approver_candidates()') <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — un rol que no elige Aprobador vio candidatos';
  END IF;
  IF has_function_privilege('anon', 'public.get_hours_approver_candidates()', 'EXECUTE') THEN
    RAISE EXCEPTION '1110-220 FAIL — anon puede ejecutar get_hours_approver_candidates';
  END IF;

  -- Los grupos del Equipo ya no traen a TH, Contabilidad, Riesgos ni Secretaría; el Gerente normal sigue en manager.
  PERFORM pg_temp.impersonate(pg_temp.u(7));
  SET LOCAL ROLE authenticated;
  IF EXISTS (SELECT 1 FROM public.get_engagement_team_candidates() c
              WHERE c.staff_id IN (pg_temp.s(1), pg_temp.s(2), pg_temp.s(3), pg_temp.s(6), pg_temp.s(7)))
     OR NOT EXISTS (SELECT 1 FROM public.get_engagement_team_candidates() c
                     WHERE c.candidate_group = 'manager' AND c.staff_id = pg_temp.s(4)) THEN
    RESET ROLE;
    RAISE EXCEPTION '1110-220 FAIL — el Equipo debía ofrecer al Gerente normal y a ninguno de TH/Contabilidad/Riesgos/Secretaría';
  END IF;
  RESET ROLE;
  RAISE NOTICE 'PASS — candidatos a Aprobador: 14 roles, solo para admin/TH, sin PII; el Equipo de Cliente sigue con sus gerentes';
END $$;

-- ── 4. Aprobación de horas: el Gerente elegido aprueba; el Analista que creó, no ──────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, is_forecast)
SELECT pg_temp.s(5), e.engagement_id, (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'R1102-ACT'),
       '2026-03-03', 2, false
  FROM public.engagements e
 WHERE e.engagement_name IN ('R1102 alta Y', 'R1102 EM');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_ey uuid := (SELECT engagement_id FROM public.engagements WHERE engagement_name = 'R1102 alta Y');
  v_em uuid := 'e1102000-0000-4000-8000-000000000001';
  v_p  uuid := gen_random_uuid();
BEGIN
  IF NOT public.can_approve_timesheet_line(pg_temp.u(1)::uuid, v_p, v_ey) THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager debía aprobar las líneas del encargo donde lo eligieron Gerente';
  END IF;
  IF public.can_approve_timesheet_line(pg_temp.u(1)::uuid, v_p, v_em) THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager aprobó una línea de un encargo que no gerencia (boleta mixta)';
  END IF;
  IF public.can_approve_timesheet_line(pg_temp.u(7)::uuid, v_p, v_ey) THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst aprobó horas del encargo que creó';
  END IF;
  IF NOT public.can_approve_timesheet_line(pg_temp.u(4)::uuid, v_p, v_em) THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal de un administrativo debía seguir aprobando sus horas';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.get_timesheet_approvers(pg_temp.s(5), '2026-03-02') a
                  WHERE a.approver_staff_id = pg_temp.s(1)) THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager no aparece como aprobador de la semana';
  END IF;
  IF EXISTS (SELECT 1 FROM public.get_timesheet_approvers(pg_temp.s(5), '2026-03-02') a
              WHERE a.approver_staff_id IN (pg_temp.s(2), pg_temp.s(3), pg_temp.s(7))) THEN
    RAISE EXCEPTION '1110-220 FAIL — Riesgos, Secretaría o el Analista de TH aparecen como aprobadores sin gerenciar';
  END IF;
  RAISE NOTICE 'PASS — aprobación: aprueba el Gerente elegido (también el normal), no el Analista creador';
END $$;

-- ── 4b. plan_v5: el Aprobador de horas decide sin el permiso global; solo en su no-Cliente ─────────────────────────────
-- Sujeto 9: senior (no tiene timesheet_approval.approve). EV: no-Cliente con Aprobador 9 y Socio P, sembrado como dueño.
INSERT INTO auth.users (id) VALUES ('a1102000-0000-4000-8000-000000000009');
INSERT INTO public.user_roles (user_id, role, role_key) VALUES ('a1102000-0000-4000-8000-000000000009', 'staff', 'senior')
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;
INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active, practica_id, society_id, city)
VALUES ('51102000-0000-4000-8000-000000000009', 'a1102000-0000-4000-8000-000000000009', 'U9', 'R1102', true,
        (SELECT practica_id FROM public.practicas WHERE code = 1),
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), 'La Paz');
SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, oficina, practica,
                                fecha_cierre, start_date, end_date, work_order_required, approval_required, is_internal,
                                society_id, manager_id, partner_id, created_by_staff_id)
VALUES ('e1102000-0000-4000-8000-000000000009', 'c1000000-0000-4000-8000-000000000160', 'R1102 EV', 'R1102-EV', 0, 1, 1,
        '2027-12-31', '2026-01-05', '2099-06-30', true, true, true,
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        '51102000-0000-4000-8000-000000000009', '51102000-0000-4000-8000-000000000008', '51102000-0000-4000-8000-000000000006');
-- El senior también figura como Socio de EC (Cliente) para probar que ser Aprobador de un no-Cliente no abre Cliente.
UPDATE public.engagements SET partner_id = '51102000-0000-4000-8000-000000000009' WHERE engagement_id = 'e1102000-0000-4000-8000-000000000002';
INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, is_forecast)
VALUES ('51102000-0000-4000-8000-000000000005', 'e1102000-0000-4000-8000-000000000009',
        (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'R1102-ACT'), '2026-03-04', 3, false),
       ('51102000-0000-4000-8000-000000000005', 'e1102000-0000-4000-8000-000000000002',
        (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'R1102-ACT'), '2026-03-04', 1, false);
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at)
VALUES ('d1102000-0000-4000-8000-000000000009', '51102000-0000-4000-8000-000000000005', '2026-03-02', 10, 2026, now())
ON CONFLICT DO NOTHING;
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_ev uuid := 'e1102000-0000-4000-8000-000000000009';
  v_ec uuid := 'e1102000-0000-4000-8000-000000000002';
  v_em uuid := 'e1102000-0000-4000-8000-000000000001';
  v_p  uuid := (SELECT period_id FROM public.timesheet_periods
                 WHERE staff_id = pg_temp.s(5) AND week_start_date = '2026-03-02' LIMIT 1);
BEGIN
  IF EXISTS (SELECT 1 FROM public.authorization_role_permissions WHERE role_key = 'senior' AND permission_key = 'timesheet_approval.approve') THEN
    RAISE EXCEPTION '1110-220 FAIL (fixture) — senior no debía tener timesheet_approval.approve';
  END IF;
  IF NOT public.can_approve_timesheet_line(pg_temp.u(9)::uuid, v_p, v_ev) THEN
    RAISE EXCEPTION '1110-220 FAIL — el senior Aprobador de horas debía aprobar las líneas de su no-Cliente';
  END IF;
  IF public.can_approve_timesheet_line(pg_temp.u(9)::uuid, v_p, v_ec) THEN
    RAISE EXCEPTION '1110-220 FAIL — ser Aprobador de un no-Cliente le abrió aprobar Cliente (Socio sin permiso)';
  END IF;
  -- El Socio de un no-Cliente aprueba el encargo, no las horas.
  IF public.can_approve_timesheet_line(pg_temp.u(8)::uuid, v_p, v_ev) THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio de un no-Cliente decidió horas sin ser su Aprobador';
  END IF;
  -- Período mixto: el senior entra a la boleta por EV y solo ve como aprobables las líneas de EV.
  IF NOT public.can_approve_timesheet(pg_temp.u(9)::uuid, v_p) THEN
    RAISE EXCEPTION '1110-220 FAIL — el senior debía poder abrir la boleta que tiene líneas de su no-Cliente';
  END IF;
  IF pg_temp.count_as(pg_temp.u(9), format('SELECT count(*) FROM public.my_approvable_engagement_ids() id WHERE id IN (%L, %L, %L)', v_ev, v_ec, v_em)) <> 1
     OR pg_temp.count_as(pg_temp.u(9), format('SELECT count(*) FROM public.my_approvable_engagement_ids() id WHERE id = %L', v_ev)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — my_approvable_engagement_ids del senior debía ser solo EV';
  END IF;
  IF pg_temp.count_as(pg_temp.u(9), format('SELECT count(*) FROM public.my_approvable_period_ids() id WHERE id = %L', v_p)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — my_approvable_period_ids del senior no trae la boleta (espejo de can_approve_timesheet)';
  END IF;
  IF pg_temp.count_as(pg_temp.u(9), format('SELECT count(*) FROM public.get_approvable_pairs(ARRAY[%L, %L]::uuid[], ARRAY[%L, %L]::uuid[])', v_p, v_p, v_ev, v_ec)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — get_approvable_pairs del senior debía devolver solo el par de EV';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.get_timesheet_approvers(pg_temp.s(5), '2026-03-02') a WHERE a.approver_staff_id = pg_temp.s(9)) THEN
    RAISE EXCEPTION '1110-220 FAIL — el senior Aprobador no aparece en get_timesheet_approvers';
  END IF;

  -- Switch de horas apagado: sus líneas se autoaprueban, el Aprobador deja de figurar como destinatario por ellas.
  UPDATE public.engagements SET approval_required = false WHERE engagement_id = v_ev;
  IF EXISTS (SELECT 1 FROM public.get_timesheet_approvers(pg_temp.s(5), '2026-03-02') a WHERE a.approver_staff_id = pg_temp.s(9)) THEN
    RAISE EXCEPTION '1110-220 FAIL — con la aprobación de horas apagada el Aprobador seguía como destinatario';
  END IF;
  UPDATE public.engagements SET approval_required = true WHERE engagement_id = v_ev;

  -- Baja o cambio de rol: la asignación guardada deja de dar el privilegio.
  UPDATE public.staff SET is_active = false WHERE staff_id = pg_temp.s(9);
  IF public.can_approve_timesheet_line(pg_temp.u(9)::uuid, v_p, v_ev) THEN
    RAISE EXCEPTION '1110-220 FAIL — un Aprobador dado de baja siguió decidiendo horas';
  END IF;
  UPDATE public.staff SET is_active = true WHERE staff_id = pg_temp.s(9);
  UPDATE public.user_roles SET role_key = 'semisenior' WHERE user_id = pg_temp.u(9)::uuid;
  IF public.can_approve_timesheet_line(pg_temp.u(9)::uuid, v_p, v_ev) THEN
    RAISE EXCEPTION '1110-220 FAIL — un Aprobador que pasó a un rol fuera de la lista siguió decidiendo horas';
  END IF;
  UPDATE public.user_roles SET role_key = 'senior' WHERE user_id = pg_temp.u(9)::uuid;

  -- Cliente intacto: el Gerente normal de EC aprueba; el permiso global sigue mandando ahí.
  IF NOT public.can_approve_timesheet_line(pg_temp.u(4)::uuid, v_p, v_ec) THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente de un encargo de Cliente dejó de aprobar sus horas';
  END IF;
  RAISE NOTICE 'PASS — Aprobador de horas: decide su no-Cliente sin permiso global, no Cliente; el Socio no decide horas; baja/rol lo cortan; switch apagado no avisa';
END $$;
SET LOCAL session_replication_role = replica;
UPDATE public.engagements SET partner_id = NULL WHERE engagement_id = 'e1102000-0000-4000-8000-000000000002';
SET LOCAL session_replication_role = origin;

-- ── 5. OTs: solo Talento Humano, admin y el Socio escriben las de un no-Cliente ───────────────────────────────────────
DO $$
DECLARE
  ins constant text := 'INSERT INTO public.work_orders (engagement_id, currency, season_mode, tax_rate) VALUES (%L, ''BOB'', ''High'', 0.13)';
  upd constant text := 'UPDATE public.work_orders SET adjustment_amount = 0 WHERE wo_id = %L';
  v_ey uuid := (SELECT engagement_id FROM public.engagements WHERE engagement_name = 'R1102 alta Y');
  v_wm uuid := 'f1102000-0000-4000-8000-000000000001';
  v_wy uuid;
BEGIN
  -- Gerente normal de EM: tiene work_order.create y es manager_id, pero la RESTRICTIVE lo frena.
  IF pg_temp.rows_as(pg_temp.u(4), format(ins, 'e1102000-0000-4000-8000-000000000001')) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal creó una OT en un encargo administrativo';
  END IF;
  -- Contabilidad, Gerente elegido de alta Y: no crea.
  IF pg_temp.rows_as(pg_temp.u(1), format(ins, v_ey)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager creó una OT';
  END IF;
  -- plan_v5: con "Requiere OT" apagado (así se crearon alta Y y alta H) no se le crea OT, ni su creador.
  IF pg_temp.rows_as(pg_temp.u(7), format(ins, v_ey)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — se creó una OT en un administrativo sin OT';
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET work_order_required = true WHERE engagement_name IN ('R1102 alta Y', 'R1102 alta H');
  PERFORM set_config('session_replication_role', 'origin', true);
  -- Analista de TH, creador de alta Y: crea.
  IF pg_temp.rows_as(pg_temp.u(7), format(ins, v_ey)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst debía crear la OT del encargo que creó';
  END IF;
  -- plan_v5: el Gerente de TH crea la OT del encargo que creó aunque el Aprobador sea otro.
  IF pg_temp.rows_as(pg_temp.u(6), format(ins, (SELECT engagement_id FROM public.engagements WHERE engagement_name = 'R1102 alta H'))) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_manager debía crear la OT del encargo que creó (Aprobador: el Gerente normal)';
  END IF;
  -- ...y el Gerente normal, Aprobador de ese encargo, no.
  IF pg_temp.rows_as(pg_temp.u(4), format(ins, (SELECT engagement_id FROM public.engagements WHERE engagement_name = 'R1102 alta H'))) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Aprobador de horas creó una OT';
  END IF;
  -- Control: el Gerente normal sí crea en Cliente.
  IF pg_temp.rows_as(pg_temp.u(4), format(ins, 'e1102000-0000-4000-8000-000000000002')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal debía seguir creando OTs de Cliente';
  END IF;

  SELECT wo_id INTO v_wy FROM public.work_orders WHERE engagement_id = v_ey;
  IF pg_temp.rows_as(pg_temp.u(7), format(upd, v_wy)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst debía editar la OT del encargo que creó (filas %, OTs del encargo %)',
      pg_temp.rows_as(pg_temp.u(7), format(upd, v_wy)), (SELECT count(*) FROM public.work_orders WHERE engagement_id = v_ey);
  END IF;
  IF pg_temp.rows_as(pg_temp.u(1), format(upd, v_wy)) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager (Gerente elegido) editó la OT';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(4), format(upd, v_wm)) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal editó la OT de su encargo administrativo';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(8), format(upd, v_wm)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio del encargo administrativo debía poder escribir la OT (firma)';
  END IF;

  -- Lectura: el Gerente normal y el elegido siguen viendo la OT.
  IF pg_temp.count_as(pg_temp.u(4), format('SELECT count(*) FROM public.work_orders WHERE wo_id = %L', v_wm)) <> 1
     OR pg_temp.count_as(pg_temp.u(1), format('SELECT count(*) FROM public.work_orders WHERE wo_id = %L', v_wy)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente debía seguir viendo la OT que no puede editar';
  END IF;
  RAISE NOTICE 'PASS — OTs no-Cliente: crea y edita Talento Humano; el Socio firma; el Gerente que no es TH solo mira';
END $$;

-- ── 6. Edición del encargo no-Cliente ────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  upd_name constant text := 'UPDATE public.engagements SET engagement_name = engagement_name WHERE engagement_name = %L';
BEGIN
  IF pg_temp.rows_as(pg_temp.u(4), format(upd_name, 'R1102 EM')) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal editó su encargo administrativo';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(4), format(upd_name, 'R1102 EC')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal debía seguir editando su encargo de Cliente';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(1), format(upd_name, 'R1102 alta Y')) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager (Gerente elegido) editó el encargo';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(7), format(upd_name, 'R1102 alta Y')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst debía editar el encargo que creó';
  END IF;
  -- N10 ("cada uno lo suyo"): Talento Humano ve todos los administrativos pero edita solo lo que creó o gerencia.
  IF pg_temp.rows_as(pg_temp.u(6), format(upd_name, 'R1102 EM')) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_manager editó un administrativo ajeno';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(6), format(upd_name, 'R1102 alta Y')) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_manager editó el administrativo que creó el Analista';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(6), format(upd_name, 'R1102 alta H')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_manager debía editar el administrativo que creó';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(7), format(upd_name, 'R1102 alta H')) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst editó el administrativo que creó el Gerente de TH';
  END IF;
  IF pg_temp.count_as(pg_temp.u(7), 'SELECT count(*) FROM public.engagements WHERE engagement_name = ''R1102 alta H''') <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst debía VER el administrativo del Gerente de TH (solo lectura)';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(3), format(upd_name, 'R1102 EM')) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — secretariat_head editó un administrativo';
  END IF;
  -- plan_v5: TH Aprobador de un administrativo ajeno no lo edita (ser Aprobador no da edición).
  IF pg_temp.rows_as(pg_temp.u(6), format(upd_name, 'R1102 capacitacion Y')) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_manager editó el administrativo donde solo es Aprobador de horas';
  END IF;
  -- plan_v5 (reemplaza N15): en un no-Cliente la aprobación de horas se puede apagar.
  PERFORM pg_temp.rows_as(pg_temp.u(6), 'UPDATE public.engagements SET approval_required = false WHERE engagement_name = ''R1102 alta H''');
  IF (SELECT approval_required FROM public.engagements WHERE engagement_name = 'R1102 alta H') IS NOT FALSE THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH no pudo apagar la aprobación de horas de su no-Cliente';
  END IF;
  RAISE NOTICE 'PASS — edición no-Cliente: cada uno de TH edita lo que creó y ve lo demás; el Aprobador no edita; la aprobación de horas se elige';
END $$;

-- ── 6b. Control de Calidad (N19): solo admin lo edita; TH lo ve solo si es su Gerente ─────────────────────────────
-- Lo crea admin; admin no está en el fixture, así que se siembra como dueño: EQ con Gerente de TH (H) y Socio P.
SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, oficina, practica,
                                fecha_cierre, start_date, end_date, work_order_required, approval_required, is_internal,
                                society_id, manager_id, partner_id, created_by_staff_id)
VALUES ('e1102000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000160', 'R1102 EQ', 'R1102-EQ', 3, 1, 1,
        '2027-12-31', '2026-01-05', '2099-06-30', false, true, true,
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        '51102000-0000-4000-8000-000000000006', '51102000-0000-4000-8000-000000000008', '51102000-0000-4000-8000-000000000004');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  upd constant text := 'UPDATE public.engagements SET engagement_name = engagement_name WHERE engagement_name = ''R1102 EQ''';
  rd  constant text := 'SELECT count(*) FROM public.engagements WHERE engagement_name = ''R1102 EQ''';
  por constant text := 'SELECT count(*) FROM (SELECT jsonb_array_elements(public.list_portfolio_engagements()) e) x WHERE x.e ->> ''engagement_name'' = ''R1102 EQ''';
  adm constant text := 'SELECT count(*) FROM (SELECT jsonb_array_elements(public.list_administrative_engagements()) e) x WHERE x.e ->> ''engagement_name'' = ''R1102 EQ''';
BEGIN
  IF pg_temp.rows_as(pg_temp.u(6), upd) > 0 OR pg_temp.rows_as(pg_temp.u(8), upd) > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — Control de Calidad: su Gerente de TH o su Socio editaron el encargo (solo admin)';
  END IF;
  IF pg_temp.count_as(pg_temp.u(6), por) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente de TH del encargo de Calidad debía verlo';
  END IF;
  -- El detalle (RLS y portafolio) sigue cerrado; la lista "Todos" de Encargos Administrativos sí lo muestra
  -- (operador 2026-11-12: es consulta sin detalle).
  IF pg_temp.count_as(pg_temp.u(7), rd) <> 0 OR pg_temp.count_as(pg_temp.u(7), por) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Analista de TH abrió un encargo de Calidad ajeno (RLS %, portafolio %)',
      pg_temp.count_as(pg_temp.u(7), rd), pg_temp.count_as(pg_temp.u(7), por);
  END IF;
  -- (Solo el Analista: el fixture no tiene año fiscal y quien no crea encargos solo ve el año vigente.)
  IF pg_temp.count_as(pg_temp.u(7), adm) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el encargo de Calidad debía salir en la lista "Todos" de Encargos Administrativos';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(6), 'INSERT INTO public.work_orders (engagement_id, currency, season_mode, tax_rate) VALUES (''e1102000-0000-4000-8000-000000000003'', ''BOB'', ''High'', 0.13)') <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente de TH creó la OT de un encargo de Calidad';
  END IF;
  RAISE NOTICE 'PASS — Control de Calidad: solo admin lo edita; el detalle lo abre quien figura en él; la lista "Todos" lo muestra';
END $$;

-- ── 7. RPC definer: equipo del encargo ──────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_denied boolean := false;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.save_engagement_assignments('e1102000-0000-4000-8000-000000000001'::uuid, '[]'::jsonb, ARRAY[]::uuid[]);
  EXCEPTION WHEN OTHERS THEN
    v_denied := SQLERRM = 'EAS_DENIED';
  END;
  RESET ROLE;
  IF NOT v_denied THEN
    RAISE EXCEPTION '1110-220 FAIL — save_engagement_assignments dejó al Gerente normal escribir el equipo de un administrativo';
  END IF;
  IF NOT public.can_write_administrative_work('e1102000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION '1110-220 FAIL — can_write_administrative_work sin sesión debía ser true';
  END IF;
  RAISE NOTICE 'PASS — RPC de equipo: el Gerente que no es TH no escribe el equipo de un administrativo';
END $$;

-- ── 8. Lectura: Secretaría ve solo lo que gerencia; Contabilidad por sociedad ─────────────────────────────────────────
DO $$
DECLARE
  rd  constant text := 'SELECT count(*) FROM public.engagements WHERE engagement_id IN (''e1102000-0000-4000-8000-000000000001'', ''e1102000-0000-4000-8000-000000000002'')';
  por constant text := 'SELECT count(*) FROM (SELECT jsonb_array_elements(public.list_portfolio_engagements()) e) x WHERE x.e ->> ''engagement_name'' IN (''R1102 EM'', ''R1102 EC'')';
  vis constant text := 'SELECT count(*) FROM public.my_visible_engagement_ids() id WHERE id IN (''e1102000-0000-4000-8000-000000000001'', ''e1102000-0000-4000-8000-000000000002'')';
BEGIN
  IF pg_temp.count_as(pg_temp.u(3), rd) <> 0 OR pg_temp.count_as(pg_temp.u(3), por) <> 0 OR pg_temp.count_as(pg_temp.u(3), vis) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — secretariat_head vio un administrativo que no gerencia (RLS %, portafolio %, conjunto %)',
      pg_temp.count_as(pg_temp.u(3), rd), pg_temp.count_as(pg_temp.u(3), por), pg_temp.count_as(pg_temp.u(3), vis);
  END IF;
  UPDATE public.engagements SET manager_id = pg_temp.s(3) WHERE engagement_id = 'e1102000-0000-4000-8000-000000000001';
  IF pg_temp.count_as(pg_temp.u(3), rd) <> 1 OR pg_temp.count_as(pg_temp.u(3), por) <> 1 OR pg_temp.count_as(pg_temp.u(3), vis) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — secretariat_head debía ver el administrativo que gerencia (RLS %, portafolio %, conjunto %)',
      pg_temp.count_as(pg_temp.u(3), rd), pg_temp.count_as(pg_temp.u(3), por), pg_temp.count_as(pg_temp.u(3), vis);
  END IF;
  -- Vuelve al Gerente normal del fixture como dueño y sin triggers (EM es un fixture histórico: hoy N12 no lo dejaría).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET manager_id = pg_temp.s(4) WHERE engagement_id = 'e1102000-0000-4000-8000-000000000001';
  PERFORM set_config('session_replication_role', 'origin', true);
  RAISE NOTICE 'PASS — Secretaría ve solo los administrativos que gerencia';

  -- Contabilidad: la ficha (portafolio) abre el administrativo ajeno de su sociedad que ya lee por RLS y, desde
  -- 2026-12-16, también el de Cliente ("Encargos del Cliente").
  IF pg_temp.count_as(pg_temp.u(1), por) <> 2 THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager debía ver EM y EC en el portafolio (ve %)', pg_temp.count_as(pg_temp.u(1), por);
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET society_id = (SELECT society_id FROM public.society WHERE society_id IS DISTINCT FROM
         (SELECT society_id FROM public.staff WHERE staff_id = pg_temp.s(1)) ORDER BY name LIMIT 1)
   WHERE engagement_id IN ('e1102000-0000-4000-8000-000000000001', 'e1102000-0000-4000-8000-000000000002');
  IF pg_temp.count_as(pg_temp.u(1), por) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager vio en el portafolio un encargo de otra sociedad';
  END IF;
  UPDATE public.engagements SET society_id = (SELECT society_id FROM public.staff WHERE staff_id = pg_temp.s(1))
   WHERE engagement_id IN ('e1102000-0000-4000-8000-000000000001', 'e1102000-0000-4000-8000-000000000002');
  PERFORM set_config('session_replication_role', 'origin', true);
  RAISE NOTICE 'PASS — Contabilidad abre los administrativos ajenos y los de Cliente de su sociedad (portafolio), no los de otra';
END $$;

-- ── 9. Avisos (D9, sin cambios en plan_v3) ───────────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_got text;
BEGIN
  -- Alcance 'assigned' = avisos de Gerente: 22 del set (accounting_manager 20: sin los 2 de fondos que ya tiene con
  -- department) + approval.reminder.weekly + approval.reversal_executed. Les llegan como Gerente elegido.
  -- notif (plan_v2 §3.1, D-15, D-25): approval.reminder.weekly (dormido) y timesheet.weekly_submitted (informativo
  -- retirado) ya no tienen concesiones: 2 menos por rol.
  SELECT string_agg(role_key || '=' || n, ', ' ORDER BY role_key) INTO v_got FROM (
    SELECT role_key, count(*) AS n FROM public.notification_role_types
     WHERE role_key IN ('accounting_manager', 'risk_supervisor', 'secretariat_head') AND scope_key = 'assigned'
     GROUP BY role_key) x;
  IF v_got IS DISTINCT FROM 'accounting_manager=20, risk_supervisor=22, secretariat_head=22' THEN
    RAISE EXCEPTION '1110-220 FAIL — conteo de avisos de Gerente inesperado: %', v_got;
  END IF;
  IF (SELECT count(*) FROM public.notification_role_types
       WHERE role_key IN ('accounting_manager', 'risk_supervisor', 'secretariat_head')
         AND type_key = 'approval.reversal_rejected' AND scope_key = 'own') <> 3 THEN
    RAISE EXCEPTION '1110-220 FAIL — los tres roles reciben el rechazo de sus reversiones';
  END IF;
  IF (SELECT count(*) FROM public.notification_role_types
       WHERE role_key = 'secretariat_head' AND scope_key = 'own'
         AND type_key IN ('auth.account.email', 'auth.role.changed')) <> 2 THEN
    RAISE EXCEPTION '1110-220 FAIL — secretariat_head recibe sus avisos de cuenta';
  END IF;
  IF (SELECT count(*) FROM public.notification_role_types
       WHERE role_key = 'accounting_manager' AND scope_key = 'department'
         AND type_key IN ('fund.expense.manager_auto_approved', 'fund.expense.review_auto_approved')) <> 2 THEN
    RAISE EXCEPTION '1110-220 FAIL — accounting_manager perdió el alcance department de sus avisos de fondos';
  END IF;
  IF EXISTS (SELECT 1 FROM public.notification_role_types
              WHERE role_key IN ('accounting_manager', 'risk_supervisor', 'secretariat_head')
                AND (type_key LIKE 'staff.%' OR type_key IN ('approval.training_pending', 'timesheet.pending_approval'))) THEN
    RAISE EXCEPTION '1110-220 FAIL — los tres roles no reciben alta/baja de personal, capacitación ni semanas propias';
  END IF;
  IF (SELECT count(*) FROM public.notification_role_types
       WHERE role_key IN ('accounting_manager', 'risk_supervisor', 'secretariat_head')
         AND type_key = 'approval.reminder.weekly') <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — el recordatorio semanal de aprobaciones esta dormido: ningun rol lo recibe';
  END IF;
  RAISE NOTICE 'PASS — avisos: set de gerente para los tres, sin personal/capacitación, recordatorio semanal dormido';
END $$;

-- ── 10. plan_v5: firma del Socio sin OT, horas sin OT tras aprobación, candado después de la firma ──────────────────────────────
DO $$
DECLARE
  v_eng  public.engagements;
  v_id   uuid;
  v_wo   uuid;
  v_ok   boolean;
  v_n    bigint;
  -- Cambio real (un UPDATE sin cambios no lo frena el candado: no modifica nada).
  upd    constant text := 'UPDATE public.engagements SET engagement_name = engagement_name || ''.'' WHERE engagement_id = %L';
BEGIN
  -- Alta de TH sin OT: nace pendiente de la firma del Socio.
  v_eng := pg_temp.try_create_as(6, 'R1102 sin OT H', pg_temp.s(4));
  v_id := v_eng.engagement_id;
  IF v_id IS NULL OR v_eng.work_order_required IS NOT FALSE OR v_eng.partner_approval_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION '1110-220 FAIL — un no-Cliente sin OT debía nacer pendiente de la firma (id %, OT %, firma %)',
      v_id, v_eng.work_order_required, v_eng.partner_approval_status;
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET partner_id = pg_temp.s(8) WHERE engagement_id = v_id;
  PERFORM set_config('session_replication_role', 'origin', true);

  -- Pendiente sin OT: sin horas, ni en la lista de carga ni por API.
  v_ok := false;
  BEGIN
    INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, is_forecast)
    VALUES (pg_temp.s(5), v_id, (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'R1102-ACT'),
            (now() AT TIME ZONE 'America/La_Paz')::date, 1, false);
  EXCEPTION WHEN OTHERS THEN
    v_ok := SQLERRM LIKE '%engagement partner approval does not allow logging%';
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION '1110-220 FAIL — se cargaron horas en un no-Cliente sin OT';
  END IF;
  IF public.engagement_allows_hours_or_requests(v_id) THEN
    RAISE EXCEPTION '1110-220 FAIL — engagement_allows_hours_or_requests dejó pasar un no-Cliente sin OT';
  END IF;
  IF pg_temp.count_as(pg_temp.u(5), format('SELECT count(*) FROM public.list_loggable_engagements() l WHERE l.engagement_id = %L', v_id)) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — list_loggable_engagements ofrece un no-Cliente sin OT';
  END IF;

  -- La firma no se fabrica por UPDATE directo.
  IF pg_temp.rows_as(pg_temp.u(6), format('UPDATE public.engagements SET partner_approval_status = ''approved'' WHERE engagement_id = %L', v_id)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH aprobó el encargo con un UPDATE directo';
  END IF;

  -- Solo el Socio decide; rechazar exige motivo.
  IF pg_temp.rows_as(pg_temp.u(6), format('SELECT public.decide_engagement_partner_approval(%L, true)', v_id)) <> -1
     OR pg_temp.rows_as(pg_temp.u(4), format('SELECT public.decide_engagement_partner_approval(%L, true)', v_id)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — alguien que no es el Socio aprobó el encargo';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(8), format('SELECT public.decide_engagement_partner_approval(%L, false, ''  '')', v_id)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio rechazó sin motivo';
  END IF;
  -- La llamada va en su propia sentencia: Postgres no garantiza el orden de evaluación de un OR.
  v_n := pg_temp.rows_as(pg_temp.u(8), format('SELECT public.decide_engagement_partner_approval(%L, false, ''falta el detalle'')', v_id));
  IF v_n <> 1 OR (SELECT partner_approval_status FROM public.engagements WHERE engagement_id = v_id) IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio debía poder rechazar con motivo';
  END IF;
  -- Rechazado: el creador TH sigue editando y lo reenvía; el Socio aprueba.
  IF pg_temp.rows_as(pg_temp.u(6), format(upd, v_id)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH no pudo editar un encargo rechazado';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(7), format('SELECT public.resubmit_engagement_partner_approval(%L)', v_id)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — un TH que no lo creó reenvió el encargo';
  END IF;
  v_n := pg_temp.rows_as(pg_temp.u(6), format('SELECT public.resubmit_engagement_partner_approval(%L)', v_id));
  IF v_n <> 1 OR (SELECT partner_approval_status FROM public.engagements WHERE engagement_id = v_id) IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH debía poder reenviar el encargo rechazado';
  END IF;
  -- Aviso al Socio: el reenvío (rechazado -> pendiente) le pide la aprobación.
  IF NOT EXISTS (SELECT 1 FROM public.notifications
                  WHERE type_key = 'engagement.partner_approval_requested'
                    AND recipient_staff_id = pg_temp.s(8) AND entity_id = v_id::text) THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio no recibió el pedido de aprobación del encargo sin OT';
  END IF;
  -- Contador del creador TH: el encargo sin OT figura como "esperando al Socio".
  IF (public.engagement_approval_bucket(pg_temp.s(6), 'Pending_Approval') ->> 'count')::int < 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el contador del creador no incluye el no-Cliente sin OT pendiente';
  END IF;
  IF public.engagement_is_approved_state(v_id, NULL, false) THEN
    RAISE EXCEPTION '1110-220 FAIL — un no-Cliente sin OT pendiente contó como Aprobado';
  END IF;
  v_n := pg_temp.rows_as(pg_temp.u(8), format('SELECT public.decide_engagement_partner_approval(%L, true)', v_id));
  IF v_n <> 1 OR (SELECT partner_approval_status FROM public.engagements WHERE engagement_id = v_id) IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio debía poder aprobar el encargo sin OT';
  END IF;
  IF NOT public.engagement_is_approved_state(v_id, NULL, false) THEN
    RAISE EXCEPTION '1110-220 FAIL — un no-Cliente sin OT firmado debía contar como Aprobado';
  END IF;
  -- El creador TH recibe la decisión del Socio (rechazo y aprobación).
  IF (SELECT count(*) FROM public.notifications
       WHERE type_key = 'engagement.partner_approval_decided' AND recipient_staff_id = pg_temp.s(6)
         AND entity_id = v_id::text) <> 2 THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH debía recibir el rechazo y la aprobación del Socio';
  END IF;

  -- Candado (Q4): firmado, ni el creador TH ni el Socio lo modifican. La aprobación del encargo habilita horas.
  IF pg_temp.rows_as(pg_temp.u(6), format(upd, v_id)) <> -1
     OR pg_temp.rows_as(pg_temp.u(6), format('UPDATE public.engagements SET work_order_required = true WHERE engagement_id = %L', v_id)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH modificó un no-Cliente ya aprobado por el Socio';
  END IF;
  IF NOT public.engagement_allows_hours_or_requests(v_id) THEN
    RAISE EXCEPTION '1110-220 FAIL — un no-Cliente sin OT firmado no admitió horas';
  END IF;

  -- Con OT: mientras la OT no está aprobada se edita; aprobada, candado.
  v_eng := pg_temp.try_create_as(6, 'R1102 con OT H', pg_temp.s(4));
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET work_order_required = true, partner_id = pg_temp.s(8) WHERE engagement_id = v_eng.engagement_id;
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, tax_rate, approval_status)
  VALUES (v_eng.engagement_id, 'BOB', 'High', 0.13, 'Draft') RETURNING wo_id INTO v_wo;
  PERFORM set_config('session_replication_role', 'origin', true);
  IF (SELECT partner_approval_status FROM public.engagements WHERE engagement_id = v_eng.engagement_id) IS NOT NULL THEN
    NULL;  -- columnas escritas como dueño sin triggers: no aplica
  END IF;
  IF pg_temp.rows_as(pg_temp.u(6), format(upd, v_eng.engagement_id)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH no pudo editar su no-Cliente con OT sin aprobar';
  END IF;
  -- La firma la pone el Socio, aunque sea de OTRA sociedad que el encargo (TH de Jauregui, Socio de Pelaez).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET society_id = (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.')
   WHERE engagement_id = v_eng.engagement_id;
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;
  PERFORM set_config('session_replication_role', 'origin', true);
  v_n := pg_temp.rows_as(pg_temp.u(8), format(
    'UPDATE public.work_orders SET approved_by = %L, approved_at = now(), approval_status = ''Approved'' WHERE wo_id = %L',
    pg_temp.s(8), v_wo));
  IF v_n <> 1 OR (SELECT approval_status FROM public.work_orders WHERE wo_id = v_wo) IS DISTINCT FROM 'Approved' THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio de otra sociedad no pudo firmar la OT del no-Cliente (filas %)', v_n;
  END IF;
  IF pg_temp.rows_as(pg_temp.u(6), format(upd, v_eng.engagement_id)) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el creador TH modificó un no-Cliente con la OT ya aprobada';
  END IF;
  -- Cliente no tiene candado: el Gerente normal sigue editando EC aunque tenga OT aprobada.
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, tax_rate, approval_status, approved_at)
  VALUES ('e1102000-0000-4000-8000-000000000002', 'BOB', 'High', 0.13, 'Approved', now())
  ON CONFLICT DO NOTHING;
  PERFORM set_config('session_replication_role', 'origin', true);
  IF pg_temp.rows_as(pg_temp.u(4), format(upd, 'e1102000-0000-4000-8000-000000000002')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el candado alcanzó a un encargo de Cliente';
  END IF;

  -- Control de Calidad sin OT (EQ): el Socio lo firma sin engagement.update.
  IF pg_temp.rows_as(pg_temp.u(8), 'SELECT public.decide_engagement_partner_approval(''e1102000-0000-4000-8000-000000000003'', true)') <> -1 THEN
    NULL;  -- EQ se sembró sin triggers: su firma vale NULL, no 'pending'; se pone pendiente para probar la firma.
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET partner_approval_status = 'pending' WHERE engagement_id = 'e1102000-0000-4000-8000-000000000003';
  PERFORM set_config('session_replication_role', 'origin', true);
  IF pg_temp.rows_as(pg_temp.u(8), 'SELECT public.decide_engagement_partner_approval(''e1102000-0000-4000-8000-000000000003'', true)') <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio de Control de Calidad no pudo firmar su encargo sin OT';
  END IF;

  -- Estado efectivo (SQL, espejo de engagementStatus.ts).
  IF public.effective_engagement_state(NULL, false, NULL, NULL, NULL, NULL, 0::smallint, 'pending') <> 1
     OR public.effective_engagement_state(NULL, false, NULL, NULL, NULL, NULL, 2::smallint, 'approved') <> 4
     OR public.effective_engagement_state(NULL, false, NULL, NULL, NULL, NULL, 3::smallint, 'rejected') <> 8
     OR public.effective_engagement_state(NULL, false, NULL, NULL, NULL, NULL, 1::smallint, NULL) <> 4
     OR public.effective_engagement_state(NULL, false, NULL, NULL, NULL, NULL) <> 4 THEN
    RAISE EXCEPTION '1110-220 FAIL — effective_engagement_state no refleja la firma del Socio sin OT';
  END IF;
  IF has_function_privilege('anon', 'public.decide_engagement_partner_approval(uuid, boolean, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.resubmit_engagement_partner_approval(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '1110-220 FAIL — anon puede ejecutar las RPC de firma';
  END IF;
  -- El Socio de un no-Cliente de OTRA sociedad lo ve en el portafolio (para abrirlo y aprobarlo).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET society_id = (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.')
   WHERE engagement_id = v_id;
  PERFORM set_config('session_replication_role', 'origin', true);
  IF pg_temp.count_as(pg_temp.u(8), format('SELECT count(*) FROM (SELECT jsonb_array_elements(public.list_portfolio_engagements()) e) x WHERE x.e ->> ''engagement_id'' = %L', v_id)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio no ve en el portafolio el no-Cliente de otra sociedad del que es Socio';
  END IF;

  -- El alta sin OT con Socio ya elegido le avisa al Socio en ese momento (no solo al reenviar).
  PERFORM pg_temp.impersonate(pg_temp.u(6));
  SET LOCAL ROLE authenticated;
  v_eng := public.create_engagement_with_code(
    p_engagement_name := 'R1102 sin OT con socio', p_client_id := 'c1000000-0000-4000-8000-000000000160'::uuid,
    p_partner_id := pg_temp.s(8), p_manager_id := pg_temp.s(4),
    p_start_date := (now() AT TIME ZONE 'America/La_Paz')::date, p_end_date := '2099-12-31'::date, p_status := 'active',
    p_oficina := 1::smallint, p_practica := 1::smallint, p_funcion := 0::smallint, p_anio_fiscal := 2026,
    p_work_order_required := false, p_activity_required := false, p_is_internal := false, p_approval_required := true,
    p_fecha_cierre := '2026-03-31'::date, p_anio_fiscal_override := false,
    p_society_id := (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'));
  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM public.notifications
                  WHERE type_key = 'engagement.partner_approval_requested'
                    AND recipient_staff_id = pg_temp.s(8) AND entity_id = v_eng.engagement_id::text) THEN
    RAISE EXCEPTION '1110-220 FAIL — el Socio no recibió el aviso al crear el no-Cliente sin OT (firma %)', v_eng.partner_approval_status;
  END IF;

  -- Creado CON OT y después apagado el switch: pasa a pendiente y el Socio recibe el aviso.
  v_eng := pg_temp.try_create_as(6, 'R1102 OT apagada despues', pg_temp.s(4));
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET work_order_required = true, partner_id = pg_temp.s(8), partner_approval_status = NULL
   WHERE engagement_id = v_eng.engagement_id;
  PERFORM set_config('session_replication_role', 'origin', true);
  v_n := pg_temp.rows_as(pg_temp.u(6), format('UPDATE public.engagements SET work_order_required = false WHERE engagement_id = %L', v_eng.engagement_id));
  IF v_n <> 1 OR NOT EXISTS (SELECT 1 FROM public.notifications
                  WHERE type_key = 'engagement.partner_approval_requested'
                    AND recipient_staff_id = pg_temp.s(8) AND entity_id = v_eng.engagement_id::text) THEN
    RAISE EXCEPTION '1110-220 FAIL — apagar el switch de OT no le pidió la aprobación al Socio (filas %)', v_n;
  END IF;

  -- Avisos gerenciales de un no-Cliente van al TH creador, no al Aprobador de horas.
  IF NOT EXISTS (SELECT 1 FROM public.notif_engagement_managers(v_id) m WHERE m.staff_id = pg_temp.s(6))
     OR EXISTS (SELECT 1 FROM public.notif_engagement_managers(v_id) m WHERE m.staff_id = pg_temp.s(4)) THEN
    RAISE EXCEPTION '1110-220 FAIL — notif_engagement_managers de un no-Cliente debía ser el creador TH y no el Aprobador';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notif_engagement_managers('e1102000-0000-4000-8000-000000000002') m WHERE m.staff_id = pg_temp.s(4)) THEN
    RAISE EXCEPTION '1110-220 FAIL — en Cliente el Gerente sigue recibiendo los avisos gerenciales';
  END IF;
  RAISE NOTICE 'PASS — firma del Socio sin OT (pendiente/rechazo con motivo/reenvío/aprobación), sin horas sin OT, candado tras la firma (con y sin OT), Cliente sin candado';
END $$;

-- ── 11. Review de Codex: cambiar solo la sociedad de un no-Cliente revalida al Aprobador de horas ─────────────────────
-- Sujeto 10: admin (Pelaez). Sujeto 11: manager de Jauregui. ES: no-Cliente de Pelaez con Aprobador Contabilidad (1, el unico rol
-- limitado por sociedad desde 2026-11-16), sembrado como dueño. Admin lo pasa a Jauregui (sociedad + cliente interno, como lo exige 0722-160) sin tocar manager_id.
INSERT INTO auth.users (id) VALUES ('a1102000-0000-4000-8000-000000000010'), ('a1102000-0000-4000-8000-000000000011');
INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a1102000-0000-4000-8000-000000000010', 'admin',   'admin'),
  ('a1102000-0000-4000-8000-000000000011', 'manager', 'manager')
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;
INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active, practica_id, society_id, city) VALUES
  ('51102000-0000-4000-8000-000000000010', 'a1102000-0000-4000-8000-000000000010', 'U10', 'R1102', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), 'La Paz'),
  ('51102000-0000-4000-8000-000000000011', 'a1102000-0000-4000-8000-000000000011', 'U11', 'R1102', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.'), 'La Paz');
SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, oficina, practica,
                                fecha_cierre, start_date, end_date, work_order_required, approval_required, is_internal,
                                society_id, manager_id, partner_id, created_by_staff_id)
VALUES ('e1102000-0000-4000-8000-000000000011', 'c1000000-0000-4000-8000-000000000160', 'R1102 ES', 'R1102-ES', 0, 1, 1,
        '2027-12-31', '2026-01-05', '2099-06-30', false, true, true,
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        '51102000-0000-4000-8000-000000000001', NULL, '51102000-0000-4000-8000-000000000006');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_es  uuid := 'e1102000-0000-4000-8000-000000000011';
  v_jau uuid := (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.');
  v_err text;
BEGIN
  -- Solo sociedad (y su cliente interno): el Aprobador de Pelaez ya no vale.
  BEGIN
    PERFORM pg_temp.impersonate(pg_temp.u(10));
    EXECUTE 'SET LOCAL ROLE authenticated';
    UPDATE public.engagements SET society_id = v_jau, client_id = 'c1000000-0000-4000-8000-000000000161'
     WHERE engagement_id = v_es;
    EXECUTE 'RESET ROLE';
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    v_err := SQLERRM;
  END;
  IF v_err IS NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — admin cambió la sociedad de un no-Cliente y quedó el Aprobador de la sociedad vieja';
  END IF;
  IF v_err NOT LIKE '%Aprobador de horas debe ser de la sociedad%' THEN
    RAISE EXCEPTION '1110-220 FAIL — el rechazo del cambio de sociedad salió de otra regla: %', v_err;
  END IF;
  IF (SELECT society_id FROM public.engagements WHERE engagement_id = v_es)
     IS DISTINCT FROM (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.') THEN
    RAISE EXCEPTION '1110-220 FAIL — el cambio de sociedad rechazado igual se guardó';
  END IF;

  -- Sociedad + Aprobador de la sociedad nueva: pasa.
  IF pg_temp.rows_as(pg_temp.u(10), format(
       'UPDATE public.engagements SET society_id = %L, client_id = %L, manager_id = %L WHERE engagement_id = %L',
       v_jau, 'c1000000-0000-4000-8000-000000000161', pg_temp.s(11), v_es)) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — admin no pudo cambiar la sociedad junto con un Aprobador de la sociedad nueva';
  END IF;

  -- Cliente: la sociedad no restringe al Gerente, cambiarla no revalida. EC lleva como Gerente a alguien que hoy no
  -- sería elegible (Contabilidad), sembrado como dueño: el cambio de sociedad igual pasa.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET manager_id = pg_temp.s(1) WHERE engagement_id = 'e1102000-0000-4000-8000-000000000002';
  PERFORM set_config('session_replication_role', 'origin', true);
  IF pg_temp.rows_as(pg_temp.u(10), format('UPDATE public.engagements SET society_id = %L WHERE engagement_id = %L',
       v_jau, 'e1102000-0000-4000-8000-000000000002')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — cambiar la sociedad de un encargo de Cliente quedó atado al Gerente';
  END IF;
  RAISE NOTICE 'PASS — cambiar la sociedad de un no-Cliente revalida al Aprobador de horas; en Cliente no';
END $$;

-- ── 12. Review de Codex: presupuesto, gastos y plan de pagos de la OT de un no-Cliente ─────────────────────────────────
-- EB: no-Cliente creado por el Gerente de TH (6) con Aprobador el senior (9) y Socio P (8); OT en borrador con una línea
-- de presupuesto, un gasto y un plan de pagos, sembrados como dueño. El TH creador ya no es gerente del encargo: lo
-- alcanza por la rama "TH creador" de my_team_engagement_ids(), que my_team_wo_ids() tiene que reflejar.
UPDATE public.user_roles SET role_key = 'senior'     WHERE user_id = 'a1102000-0000-4000-8000-000000000009';
UPDATE public.user_roles SET role_key = 'hr_manager' WHERE user_id = 'a1102000-0000-4000-8000-000000000006';
UPDATE public.staff SET is_active = true, deleted_at = NULL WHERE staff_id = '51102000-0000-4000-8000-000000000009';
INSERT INTO public.categories (category_id, category_name, practica_id)
VALUES ('c1102000-0000-4000-8000-0000000000ca', 'R1102 Categoria', (SELECT practica_id FROM public.practicas WHERE code = 1));
INSERT INTO public.expense_types (expense_type_id, expense_name)
VALUES ('c1102000-0000-4000-8000-0000000000e7', 'R1102 Gasto');
SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, oficina, practica,
                                fecha_cierre, start_date, end_date, work_order_required, approval_required, is_internal,
                                society_id, manager_id, partner_id, created_by_staff_id)
VALUES ('e1102000-0000-4000-8000-000000000012', 'c1000000-0000-4000-8000-000000000160', 'R1102 EB', 'R1102-EB', 0, 1, 1,
        '2027-12-31', '2026-01-05', '2099-06-30', true, true, true,
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        '51102000-0000-4000-8000-000000000009', '51102000-0000-4000-8000-000000000008', '51102000-0000-4000-8000-000000000006');
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, tax_rate, approval_status)
VALUES ('f1102000-0000-4000-8000-000000000012', 'e1102000-0000-4000-8000-000000000012', 'BOB', 'High', 0.13, 'Draft');
INSERT INTO public.wo_budget_lines (wo_id, category_id, budgeted_hours, standard_rate)
VALUES ('f1102000-0000-4000-8000-000000000012', 'c1102000-0000-4000-8000-0000000000ca', 10, 100);
INSERT INTO public.wo_expense_budget (wo_id, expense_type_id, budgeted_amount)
VALUES ('f1102000-0000-4000-8000-000000000012', 'c1102000-0000-4000-8000-0000000000e7', 500);
INSERT INTO public.wo_payment_plan (wo_id) VALUES ('f1102000-0000-4000-8000-000000000012');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  bl  constant text := 'SELECT count(*) FROM public.wo_budget_lines   WHERE wo_id = ''f1102000-0000-4000-8000-000000000012''';
  ex  constant text := 'SELECT count(*) FROM public.wo_expense_budget WHERE wo_id = ''f1102000-0000-4000-8000-000000000012''';
  pp  constant text := 'SELECT count(*) FROM public.wo_payment_plan   WHERE wo_id = ''f1102000-0000-4000-8000-000000000012''';
  ins constant text := 'INSERT INTO public.wo_budget_lines (wo_id, category_id, budgeted_hours, standard_rate) VALUES '
                       '(''f1102000-0000-4000-8000-000000000012'', ''c1102000-0000-4000-8000-0000000000ca'', 5, 100)';
  inx constant text := 'INSERT INTO public.wo_expense_budget (wo_id, expense_type_id, budgeted_amount) VALUES '
                       '(''f1102000-0000-4000-8000-000000000012'', ''c1102000-0000-4000-8000-0000000000e7'', 50)';
BEGIN
  -- TH creador (no es gerente ni socio del encargo): lee y escribe el presupuesto y los gastos de su OT.
  IF pg_temp.count_as(pg_temp.u(6), bl) <> 1 OR pg_temp.count_as(pg_temp.u(6), ex) <> 1 OR pg_temp.count_as(pg_temp.u(6), pp) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el TH creador no ve el presupuesto/gastos/plan de su OT (líneas %, gastos %, plan %)',
      pg_temp.count_as(pg_temp.u(6), bl), pg_temp.count_as(pg_temp.u(6), ex), pg_temp.count_as(pg_temp.u(6), pp);
  END IF;
  IF pg_temp.rows_as(pg_temp.u(6), ins) <> 1 OR pg_temp.rows_as(pg_temp.u(6), inx) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el TH creador no pudo agregar líneas de presupuesto o gastos a su OT';
  END IF;

  -- Aprobador de horas (senior, sin work_order.read): lee todo en solo lectura.
  IF pg_temp.count_as(pg_temp.u(9), bl) <> 2 OR pg_temp.count_as(pg_temp.u(9), ex) <> 2 OR pg_temp.count_as(pg_temp.u(9), pp) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Aprobador senior no ve el presupuesto/gastos/plan de la OT (líneas %, gastos %, plan %)',
      pg_temp.count_as(pg_temp.u(9), bl), pg_temp.count_as(pg_temp.u(9), ex), pg_temp.count_as(pg_temp.u(9), pp);
  END IF;
  IF pg_temp.rows_as(pg_temp.u(9), ins) <> -1 OR pg_temp.rows_as(pg_temp.u(9), inx) <> -1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Aprobador de horas escribió el presupuesto o los gastos de la OT';
  END IF;

  -- Ajenos: el Gerente normal (work_order.read asignado, fuera del equipo) y el Analista de TH que no lo creó no ven nada.
  IF pg_temp.count_as(pg_temp.u(4), bl) <> 0 OR pg_temp.count_as(pg_temp.u(4), ex) <> 0
     OR pg_temp.count_as(pg_temp.u(7), bl) <> 0 OR pg_temp.count_as(pg_temp.u(7), ex) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — alguien fuera del equipo vio el presupuesto o los gastos de la OT';
  END IF;
  RAISE NOTICE 'PASS — OT no-Cliente: el TH creador lee y escribe presupuesto y gastos; el Aprobador solo lee; los ajenos no ven';
END $$;

-- ── 13. Review de Codex: avisos del Aprobador y switch "Requiere OT" con OT creada ─────────────────────────────────────
DO $$
DECLARE
  v_missing text;
  v_err     text;
BEGIN
  -- Cada uno de los 14 roles que puede ser Aprobador de horas recibe los avisos que le llegan como manager_id del encargo
  -- (horas, reversión ejecutada y los de fondos del gerente de la OT). notify_staff descarta sin error lo que no está.
  SELECT string_agg(r || '/' || t, ', ' ORDER BY r, t) INTO v_missing
    FROM unnest(public.hours_approver_role_keys()) r
   CROSS JOIN unnest(ARRAY['timesheet.team_submitted_for_approval', 'approval.reversal_executed',
                           'fund.request.submitted_for_approval', 'fund.request.cancelled',
                           'fund.expense.submitted_for_approval', 'fund.expense.approval_reminder',
                           'fund.expenses.all_reviewed', 'fund.disbursement.done', 'fund.settlement.recorded',
                           'fund.request.closed', 'fund.expense.manager_auto_approved',
                           'fund.expense.review_auto_approved']) t
   WHERE NOT EXISTS (SELECT 1 FROM public.notification_role_types x WHERE x.role_key = r AND x.type_key = t);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — Aprobadores de horas sin aviso (rol/tipo): %', v_missing;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notification_role_types
                  WHERE role_key = 'hr_analyst' AND type_key = 'approval.reversal_rejected') THEN
    RAISE EXCEPTION '1110-220 FAIL — hr_analyst no recibe el rechazo de sus reversiones';
  END IF;

  -- EB (sección 12) tiene OT: el TH creador no apaga "Requiere OT"; el encargo queda igual.
  BEGIN
    PERFORM pg_temp.impersonate(pg_temp.u(6));
    EXECUTE 'SET LOCAL ROLE authenticated';
    UPDATE public.engagements SET work_order_required = false
     WHERE engagement_id = 'e1102000-0000-4000-8000-000000000012';
    EXECUTE 'RESET ROLE';
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    v_err := SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE '%ya tiene OT%' THEN
    RAISE EXCEPTION '1110-220 FAIL — se apagó "Requiere OT" en un no-Cliente con OT (error: %)', COALESCE(v_err, 'ninguno');
  END IF;
  IF NOT (SELECT work_order_required FROM public.engagements WHERE engagement_id = 'e1102000-0000-4000-8000-000000000012') THEN
    RAISE EXCEPTION '1110-220 FAIL — el switch rechazado igual quedó apagado';
  END IF;
  -- Editar otra cosa del mismo encargo sigue funcionando.
  IF pg_temp.rows_as(pg_temp.u(6), 'UPDATE public.engagements SET engagement_name = ''R1102 EB editado'' '
                                   'WHERE engagement_id = ''e1102000-0000-4000-8000-000000000012''') <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — la regla del switch bloqueó una edición que no lo toca';
  END IF;
  RAISE NOTICE 'PASS — los 14 Aprobadores reciben sus avisos de horas, reversión y fondos; con OT no se apaga "Requiere OT"';
END $$;

-- ── 14. Review de Codex: decisión NULL del Socio y histórico de la lista de administrativos ──────────────────────────
-- EN: no-Cliente sin OT pendiente de la firma del Socio P (8). EH: administrativo de un año fiscal pasado en el que ni el
-- Gerente normal (4) ni el Gerente de TH (6) figuran (creado por admin 10, Aprobador senior 9). Sembrados como dueño.
SET LOCAL session_replication_role = replica;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, funcion, oficina, practica,
                                fecha_cierre, start_date, end_date, work_order_required, approval_required, is_internal,
                                society_id, manager_id, partner_id, created_by_staff_id, partner_approval_status, anio_fiscal)
VALUES ('e1102000-0000-4000-8000-000000000014', 'c1000000-0000-4000-8000-000000000160', 'R1102 EN', 'R1102-EN', 0, 1, 1,
        '2027-12-31', '2026-01-05', '2099-06-30', false, true, true,
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        '51102000-0000-4000-8000-000000000009', '51102000-0000-4000-8000-000000000008', '51102000-0000-4000-8000-000000000006',
        'pending', 2027),
       ('e1102000-0000-4000-8000-000000000015', 'c1000000-0000-4000-8000-000000000160', 'R1102 EH', 'R1102-EH', 0, 1, 1,
        '2020-09-30', '2019-10-01', '2020-09-30', true, true, true,
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        '51102000-0000-4000-8000-000000000009', '51102000-0000-4000-8000-000000000008', '51102000-0000-4000-8000-000000000010',
        NULL, 2020);
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_err text;
  lst   constant text := 'SELECT count(*) FROM jsonb_array_elements(public.list_administrative_engagements()) x '
                         'WHERE x ->> ''engagement_id'' = ''e1102000-0000-4000-8000-000000000015''';
BEGIN
  -- p_approve NULL: se rechaza con su propio error y el encargo sigue pendiente, sin motivo.
  BEGIN
    PERFORM pg_temp.impersonate(pg_temp.u(8));
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.decide_engagement_partner_approval('e1102000-0000-4000-8000-000000000014', NULL, NULL);
    EXECUTE 'RESET ROLE';
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    v_err := SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE 'PARTNER_APPROVAL_DECISION_REQUIRED%' THEN
    RAISE EXCEPTION '1110-220 FAIL — una decisión NULL del Socio no se rechazó con su error (error: %)', COALESCE(v_err, 'ninguno');
  END IF;
  IF (SELECT partner_approval_status FROM public.engagements WHERE engagement_id = 'e1102000-0000-4000-8000-000000000014')
     IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION '1110-220 FAIL — la decisión NULL cambió el estado de la firma';
  END IF;

  -- Histórico: el Gerente normal tiene engagement.create (para Cliente) pero no crea administrativos; no ve EH.
  -- Talento Humano sí lo ve.
  IF NOT EXISTS (SELECT 1 FROM public.authorization_role_permissions
                  WHERE role_key = 'manager' AND permission_key = 'engagement.create') THEN
    RAISE EXCEPTION '1110-220 FAIL — precondición: el Gerente normal debía tener engagement.create';
  END IF;
  IF pg_temp.count_as(pg_temp.u(4), lst) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Gerente normal ve en la lista un administrativo histórico ajeno';
  END IF;
  IF pg_temp.count_as(pg_temp.u(6), lst) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — Talento Humano debía ver el histórico completo de administrativos';
  END IF;
  RAISE NOTICE 'PASS — la decisión NULL del Socio se rechaza; el histórico de administrativos es solo de admin y TH';
END $$;

-- ── 15. Review de Codex (ajustada 2026-11-16): solo el Aprobador con alcance por sociedad pierde la autoridad al cambiar de sociedad ─────────────────────
-- EV (sección 4b): no-Cliente de Pelaez con Aprobador el senior (9). Admin le cambia la sociedad en su ficha; el encargo no
-- se toca, así que el trigger de engagements no corre. La autoridad se revalida al decidir.
DO $$
DECLARE
  v_ev  uuid := 'e1102000-0000-4000-8000-000000000009';
  apr   constant text := 'SELECT count(*) FROM public.my_approvable_engagement_ids() id WHERE id = ''e1102000-0000-4000-8000-000000000009''';
  v_jau uuid := (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.');
  v_pel uuid := (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.');
BEGIN
  IF NOT public.is_hours_approver_of(pg_temp.s(9), v_ev) OR pg_temp.count_as(pg_temp.u(9), apr) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — precondición: el senior debía ser Aprobador vigente de EV';
  END IF;

  -- Operador 2026-11-16: un Aprobador sin alcance por sociedad (el senior) conserva la autoridad aunque su ficha cambie de sociedad.
  UPDATE public.staff SET society_id = v_jau WHERE staff_id = pg_temp.s(9);
  IF NOT public.is_hours_approver_of(pg_temp.s(9), v_ev) OR pg_temp.count_as(pg_temp.u(9), apr) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el Aprobador sin alcance por sociedad perdió la autoridad al cambiar de sociedad';
  END IF;
  UPDATE public.staff SET society_id = v_pel WHERE staff_id = pg_temp.s(9);

  -- Contabilidad (alcance por sociedad) como Aprobador de EV, sembrado como dueño: si pasa a otra sociedad pierde la decisión y la cola.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET manager_id = pg_temp.s(1) WHERE engagement_id = v_ev;
  PERFORM set_config('session_replication_role', 'origin', true);
  IF NOT public.is_hours_approver_of(pg_temp.s(1), v_ev)
     OR pg_temp.count_as(pg_temp.u(1), apr) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — precondición: Contabilidad debía ser Aprobador vigente de EV';
  END IF;
  UPDATE public.staff SET society_id = v_jau WHERE staff_id = pg_temp.s(1);
  IF public.is_hours_approver_of(pg_temp.s(1), v_ev) THEN
    RAISE EXCEPTION '1110-220 FAIL — Contabilidad que pasó a otra sociedad sigue decidiendo las horas del encargo';
  END IF;
  IF pg_temp.count_as(pg_temp.u(1), apr) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — Contabilidad que pasó a otra sociedad sigue viendo el encargo en su cola';
  END IF;
  UPDATE public.staff SET society_id = v_pel WHERE staff_id = pg_temp.s(1);
  IF NOT public.is_hours_approver_of(pg_temp.s(1), v_ev) OR pg_temp.count_as(pg_temp.u(1), apr) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — al volver a la sociedad del encargo, Contabilidad debía recuperar la autoridad';
  END IF;

  -- Se deja EV con su Aprobador original (el senior).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET manager_id = pg_temp.s(9) WHERE engagement_id = v_ev;
  PERFORM set_config('session_replication_role', 'origin', true);
  RAISE NOTICE 'PASS — sin alcance por sociedad el Aprobador conserva la autoridad; Contabilidad la pierde al cambiar de sociedad y la recupera al volver';
END $$;

-- ── 16. Review de Codex: con horas pendientes no se apaga "Requiere aprobación de horas" ──────────────────────────────
-- EB (sección 12): no-Cliente con OT en borrador (sin firma: el TH creador lo edita), approval_required encendido. Se le
-- siembra una línea pendiente, como si quedara de antes de que el Socio revirtiera la firma de la OT.
SET LOCAL session_replication_role = replica;
INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status)
VALUES ('a1102000-0000-4000-8000-0000000000a1', 'd1102000-0000-4000-8000-000000000009', 'e1102000-0000-4000-8000-000000000012',
        (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'R1102-ACT'), 'pending');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_err text;
  off   constant text := 'UPDATE public.engagements SET approval_required = false WHERE engagement_id = ''e1102000-0000-4000-8000-000000000012''';
  has   constant text := 'SELECT count(*) FROM (SELECT public.engagement_has_pending_line_approvals(''e1102000-0000-4000-8000-000000000012'') AS h) x WHERE x.h';
BEGIN
  -- La función que usa el formulario: true para quien ve el encargo; false para quien no lo ve; nunca para anon.
  IF pg_temp.count_as(pg_temp.u(6), has) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — engagement_has_pending_line_approvals no informó las horas pendientes al TH creador';
  END IF;
  IF pg_temp.count_as(pg_temp.u(5), has) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — engagement_has_pending_line_approvals respondió sobre un encargo que el llamador no ve';
  END IF;
  IF has_function_privilege('anon', 'public.engagement_has_pending_line_approvals(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '1110-220 FAIL — anon puede ejecutar engagement_has_pending_line_approvals';
  END IF;

  BEGIN
    PERFORM pg_temp.impersonate(pg_temp.u(6));
    EXECUTE 'SET LOCAL ROLE authenticated';
    EXECUTE off;
    EXECUTE 'RESET ROLE';
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    v_err := SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE '%horas pendientes de aprobación%' THEN
    RAISE EXCEPTION '1110-220 FAIL — se apagó la aprobación de horas con líneas pendientes (error: %)', COALESCE(v_err, 'ninguno');
  END IF;

  -- Decidida la línea, se puede apagar.
  UPDATE public.timesheet_line_approvals SET status = 'approved' WHERE approval_id = 'a1102000-0000-4000-8000-0000000000a1';
  IF pg_temp.rows_as(pg_temp.u(6), off) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — sin horas pendientes, el TH creador debía poder apagar la aprobación de horas';
  END IF;
  RAISE NOTICE 'PASS — con horas pendientes no se apaga la aprobación de horas; la función del formulario solo responde a quien ve el encargo';
END $$;

-- ── 17. Review de Codex (guarda): el Aprobador sin engagement.read abre su no-Cliente desde el portafolio, con la firma ─
-- EN (sección 14): no-Cliente sin OT, firma pendiente, Aprobador el senior (9), que no tiene engagement.read. La ficha
-- (EngagementEdit) sale de list_portfolio_engagements(): el bucket 3d se lo devuelve, con el estado y el motivo de la firma.
DO $$
DECLARE
  v_row jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.authorization_role_permissions
              WHERE role_key = 'senior' AND permission_key = 'engagement.read') THEN
    RAISE EXCEPTION '1110-220 FAIL — precondición: el senior no debía tener engagement.read';
  END IF;
  PERFORM pg_temp.impersonate(pg_temp.u(9));
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT x INTO v_row FROM jsonb_array_elements(public.list_portfolio_engagements()) x
   WHERE x ->> 'engagement_id' = 'e1102000-0000-4000-8000-000000000014';
  EXECUTE 'RESET ROLE';
  IF v_row IS NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — el senior Aprobador no recibe su no-Cliente en list_portfolio_engagements';
  END IF;
  IF NOT (v_row ? 'partner_approval_status') OR NOT (v_row ? 'partner_approval_reason')
     OR v_row ->> 'partner_approval_status' IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION '1110-220 FAIL — el portafolio no trae la firma del Socio del no-Cliente (fila: %)', v_row;
  END IF;
  RAISE NOTICE 'PASS — el Aprobador sin engagement.read recibe su no-Cliente en el portafolio, con estado y motivo de la firma';
END $$;

-- ── 18. Review de Codex: sin OT, la asignación de personal de un no-Cliente la escribe solo admin ────────────────────
-- EN (sección 14): no-Cliente SIN OT, creado por el Gerente de TH (6), Socio P (8). EB (sección 12): no-Cliente CON OT del
-- mismo creador. EC: Cliente; se le apaga "Requiere OT" para probar que Cliente sin OT no cambia. Una asignación sembrada
-- en cada uno, como dueño.
SET LOCAL session_replication_role = replica;
UPDATE public.engagements SET work_order_required = false WHERE engagement_id = 'e1102000-0000-4000-8000-000000000002';
INSERT INTO public.engagement_assignments (assignment_id, engagement_id, staff_id, start_date, end_date, category_id) VALUES
  ('a5102000-0000-4000-8000-000000000014', 'e1102000-0000-4000-8000-000000000014', '51102000-0000-4000-8000-000000000005',
   '2026-03-02', '2026-03-31', 'c1102000-0000-4000-8000-0000000000ca'),
  ('a5102000-0000-4000-8000-000000000012', 'e1102000-0000-4000-8000-000000000012', '51102000-0000-4000-8000-000000000005',
   '2026-03-02', '2026-03-31', 'c1102000-0000-4000-8000-0000000000ca');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_err text;
  ok    constant text := 'SELECT count(*) FROM (SELECT public.engagement_assignment_staffing_allowed(%L) AS a) x WHERE x.a';
BEGIN
  -- La regla: no-Cliente sin OT, no (salvo admin); no-Cliente con OT, sí; Cliente, sí aunque no tenga OT.
  IF pg_temp.count_as(pg_temp.u(6), format(ok, 'e1102000-0000-4000-8000-000000000014')) <> 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — la asignación de un no-Cliente sin OT quedó abierta para el TH creador';
  END IF;
  IF pg_temp.count_as(pg_temp.u(6), format(ok, 'e1102000-0000-4000-8000-000000000012')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — la asignación de un no-Cliente con OT debía seguir abierta';
  END IF;
  IF pg_temp.count_as(pg_temp.u(4), format(ok, 'e1102000-0000-4000-8000-000000000002')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el corte por OT alcanzó a un encargo de Cliente sin OT';
  END IF;
  IF pg_temp.count_as(pg_temp.u(10), format(ok, 'e1102000-0000-4000-8000-000000000014')) <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — admin debía poder escribir la asignación de un no-Cliente sin OT';
  END IF;
  IF has_function_privilege('anon', 'public.engagement_assignment_staffing_allowed(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '1110-220 FAIL — anon puede ejecutar engagement_assignment_staffing_allowed';
  END IF;

  -- RPC: el TH creador no guarda la asignación de EN.
  BEGIN
    PERFORM pg_temp.impersonate(pg_temp.u(6));
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.save_engagement_assignments('e1102000-0000-4000-8000-000000000014', '[]'::jsonb,
                                              ARRAY['a5102000-0000-4000-8000-000000000014']::uuid[]);
    EXECUTE 'RESET ROLE';
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'EAS_DENIED' THEN
    RAISE EXCEPTION '1110-220 FAIL — save_engagement_assignments dejó al TH creador escribir un no-Cliente sin OT (error: %)',
      COALESCE(v_err, 'ninguno');
  END IF;

  -- Directo a la tabla: el TH creador no toca la de EN; la de EB (con OT) sí.
  IF pg_temp.rows_as(pg_temp.u(6), 'UPDATE public.engagement_assignments SET notes = ''x'' '
                                   'WHERE assignment_id = ''a5102000-0000-4000-8000-000000000014''') > 0 THEN
    RAISE EXCEPTION '1110-220 FAIL — el TH creador escribió directo la asignación de un no-Cliente sin OT';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(6), 'UPDATE public.engagement_assignments SET notes = ''x'' '
                                   'WHERE assignment_id = ''a5102000-0000-4000-8000-000000000012''') <> 1 THEN
    RAISE EXCEPTION '1110-220 FAIL — el TH creador debía seguir escribiendo la asignación de su no-Cliente con OT';
  END IF;
  IF (SELECT notes FROM public.engagement_assignments WHERE assignment_id = 'a5102000-0000-4000-8000-000000000014') IS NOT NULL THEN
    RAISE EXCEPTION '1110-220 FAIL — la asignación del no-Cliente sin OT cambió';
  END IF;
  RAISE NOTICE 'PASS — sin OT la asignación de un no-Cliente la escribe solo admin (RPC y tabla); con OT y en Cliente no cambia';
END $$;

-- 19. ETL 16/11: aprobación del encargo sin OT, distinta de la aprobación de sus líneas.
-- Los intentos exitosos se revierten en la subtransacción, sin dejar horas de prueba.
INSERT INTO public.activity_codes(activity_code,description,is_system,practica_id)
VALUES('ADM','Administrative test activity',true,NULL)
ON CONFLICT (activity_code) WHERE (is_active=true) DO NOTHING;
INSERT INTO public.global_settings(setting_key,setting_value)
VALUES('ADM_ACTIVITY_ID',(SELECT activity_id::text FROM public.activity_codes WHERE activity_code='ADM' AND is_active LIMIT 1))
ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value;
CREATE FUNCTION pg_temp.try_admin_time(p_eng uuid, p_day date, p_timer boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  IF p_timer THEN
    INSERT INTO public.timer_entries(staff_id,engagement_id,activity_id,started_at)
    VALUES(pg_temp.s(5),p_eng,(SELECT activity_id FROM public.activity_codes WHERE activity_code='R1102-ACT'),
      (p_day::text || ' 12:00:00-04')::timestamptz);
  ELSE
    INSERT INTO public.time_entries(staff_id,engagement_id,activity_id,date_worked,hours_logged,is_forecast)
    VALUES(pg_temp.s(5),p_eng,(SELECT activity_id FROM public.activity_codes WHERE activity_code='R1102-ACT'),p_day,1,false);
  END IF;
  RAISE EXCEPTION SQLSTATE 'ZX001';
EXCEPTION WHEN SQLSTATE 'ZX001' THEN RETURN NULL;
  WHEN OTHERS THEN RETURN SQLERRM;
END $$;

DO $$
DECLARE
  e public.engagements;
  st text;
  ov smallint;
  err text;
  -- Día hábil (lun-vie): submit_timesheet_safe solo cuenta los días ≤ WORK_DAYS (ISODOW), así que una hora cargada un sábado o domingo
  -- no se envía y "no se pudo enviar horas sin OT" fallaba solo en fin de semana. Sáb/dom usan el viernes anterior.
  day date := (now() AT TIME ZONE 'America/La_Paz')::date
              - (CASE extract(isodow FROM (now() AT TIME ZONE 'America/La_Paz')::date)::int WHEN 6 THEN 1 WHEN 7 THEN 2 ELSE 0 END);
  source text := 'legacy:TimeControlDB_20261106_1600:2027.10.999';
  period uuid;
  activity uuid := (SELECT activity_id FROM public.activity_codes WHERE activity_code='ADM' AND is_active LIMIT 1);
BEGIN
  e := pg_temp.try_create_as(6,'R1102 horas sin OT',pg_temp.s(4));
  IF e.engagement_id IS NULL THEN RAISE EXCEPTION 'fixture sin encargo'; END IF;
  PERFORM set_config('request.jwt.claims','{}',true);
  UPDATE public.engagements SET partner_id=pg_temp.s(8),start_date=day-2,end_date=day+2 WHERE engagement_id=e.engagement_id;

  FOREACH st IN ARRAY ARRAY[NULL,'pending','rejected']::text[] LOOP
    FOREACH ov IN ARRAY ARRAY[NULL,4,5,7]::smallint[] LOOP
      PERFORM set_config('request.jwt.claims','{}',true);
      UPDATE public.engagements SET partner_approval_status=st,engagement_state_override=ov WHERE engagement_id=e.engagement_id;
      err := pg_temp.try_admin_time(e.engagement_id,day);
      IF err IS NULL OR err NOT LIKE '%engagement partner approval does not allow logging%' THEN
        RAISE EXCEPTION 'sin firma (%, override %) admitió horas o falló por otro motivo: %',st,ov,err;
      END IF;
      IF pg_temp.try_admin_time(e.engagement_id,day,true) IS NULL THEN RAISE EXCEPTION 'sin firma admitió timer'; END IF;
      IF pg_temp.count_as(pg_temp.u(5),format('SELECT count(*) FROM public.list_loggable_engagements(%L) l WHERE l.engagement_id=%L',day,e.engagement_id)) <> 0 THEN
        RAISE EXCEPTION 'selector ofrece sin firma (%, override %)',st,ov;
      END IF;
      IF public.engagement_allows_hours_or_requests(e.engagement_id) THEN RAISE EXCEPTION 'helper permite sin firma'; END IF;
    END LOOP;
  END LOOP;

  -- Firma real por RPC del Socio: habilita horas, sin OT.
  PERFORM set_config('request.jwt.claims','{}',true);
  UPDATE public.engagements SET partner_approval_status='pending',engagement_state_override=NULL WHERE engagement_id=e.engagement_id;
  IF pg_temp.rows_as(pg_temp.u(8),format('SELECT public.decide_engagement_partner_approval(%L,true)',e.engagement_id)) <> 1 THEN
    RAISE EXCEPTION 'el Socio no pudo aprobar';
  END IF;
  PERFORM set_config('request.jwt.claims','{}',true);
  FOREACH ov IN ARRAY ARRAY[NULL,4,5,7]::smallint[] LOOP
    PERFORM set_config('request.jwt.claims','{}',true);
    UPDATE public.engagements SET engagement_state_override=ov WHERE engagement_id=e.engagement_id;
    err := pg_temp.try_admin_time(e.engagement_id,day);
    IF err IS NOT NULL THEN RAISE EXCEPTION 'aprobado sin OT rechazó horas (override %): %',ov,err; END IF;
    err := pg_temp.try_admin_time(e.engagement_id,day,true);
    IF err IS NOT NULL THEN RAISE EXCEPTION 'aprobado sin OT rechazó timer: %',err; END IF;
    IF pg_temp.count_as(pg_temp.u(5),format('SELECT count(*) FROM public.list_loggable_engagements(%L) l WHERE l.engagement_id=%L',day,e.engagement_id)) <> 1 THEN
      RAISE EXCEPTION 'selector no ofrece aprobado sin OT (override %)',ov;
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims','{}',true);
  UPDATE public.engagements SET engagement_state_override=NULL WHERE engagement_id=e.engagement_id;
  IF NOT public.engagement_allows_hours_or_requests(e.engagement_id) THEN RAISE EXCEPTION 'helper no permite aprobado'; END IF;
  IF COALESCE(pg_temp.try_admin_time(e.engagement_id,day-3),'') NOT LIKE 'ENGAGEMENT_DATE_RANGE%'
     OR COALESCE(pg_temp.try_admin_time(e.engagement_id,day+3),'') NOT LIKE 'ENGAGEMENT_DATE_RANGE%'
     OR COALESCE(pg_temp.try_admin_time(e.engagement_id,day-3,true),'') NOT LIKE 'ENGAGEMENT_DATE_RANGE%' THEN
    RAISE EXCEPTION 'aprobación saltó las fechas';
  END IF;
  FOREACH ov IN ARRAY ARRAY[1,2,3,6,8]::smallint[] LOOP
    UPDATE public.engagements SET engagement_state_override=ov WHERE engagement_id=e.engagement_id;
    IF pg_temp.try_admin_time(e.engagement_id,day) IS NULL OR public.engagement_allows_hours_or_requests(e.engagement_id) THEN
      RAISE EXCEPTION 'override % admitió horas',ov;
    END IF;
  END LOOP;
  UPDATE public.engagements SET engagement_state_override=NULL,status='cancelled' WHERE engagement_id=e.engagement_id;
  IF pg_temp.try_admin_time(e.engagement_id,day) IS NULL THEN RAISE EXCEPTION 'estado inactivo admitió horas'; END IF;
  UPDATE public.engagements SET status='active',end_date=NULL,engagement_state_override=7 WHERE engagement_id=e.engagement_id;
  IF pg_temp.try_admin_time(e.engagement_id,day) IS NULL THEN RAISE EXCEPTION 'Finalizado sin fin admitió horas'; END IF;

  -- Procedencia importada: propietario, sin inventar firma/fecha; API no puede fabricarla ni borrarla.
  UPDATE public.engagements SET end_date=day+2,engagement_state_override=NULL,partner_approval_status='approved',
    partner_approval_legacy_source=source,partner_approval_decided_by=NULL,partner_approval_decided_at=NULL,partner_approval_reason=NULL
  WHERE engagement_id=e.engagement_id;
  IF pg_temp.try_admin_time(e.engagement_id,day) IS NOT NULL THEN RAISE EXCEPTION 'aprobado legacy no admite horas'; END IF;
  IF pg_temp.rows_as(pg_temp.u(10),format('UPDATE public.engagements SET partner_approval_legacy_source=NULL WHERE engagement_id=%L',e.engagement_id)) <> -1 THEN
    RAISE EXCEPTION 'API admin borró procedencia legacy';
  END IF;
  PERFORM set_config('request.jwt.claims','{}',true);
  IF NOT (SELECT approval_required FROM public.engagements WHERE engagement_id=e.engagement_id)
     OR public.get_line_approver(pg_temp.s(5),e.engagement_id) IS DISTINCT FROM pg_temp.s(4) THEN
    RAISE EXCEPTION 'aprobación legacy cambió el aprobador de líneas';
  END IF;
  -- La aprobación legacy habilita carga, pero enviar crea una línea pendiente que decide manager_id.
  INSERT INTO public.global_settings(setting_key,setting_value) VALUES('WEEKLY_MIN','0')
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value;
  INSERT INTO public.timesheet_periods(staff_id,week_start_date,week_number,year)
    VALUES(pg_temp.s(5),date_trunc('week',day)::date,extract(week FROM day)::int,extract(year FROM day)::int)
    RETURNING period_id INTO period;
  INSERT INTO public.time_entries(staff_id,engagement_id,activity_id,date_worked,hours_logged,is_forecast,period_id)
    VALUES(pg_temp.s(5),e.engagement_id,activity,day,1,false,period);
  IF pg_temp.rows_as(pg_temp.u(5),format('SELECT public.submit_timesheet_safe(%L,%L,ARRAY[%L]::uuid[],ARRAY[%L]::uuid[],false)',
      period,pg_temp.s(5),e.engagement_id,activity)) <> 1 THEN RAISE EXCEPTION 'no se pudo enviar horas sin OT'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.timesheet_line_approvals WHERE period_id=period AND engagement_id=e.engagement_id AND status='pending') THEN
    RAISE EXCEPTION 'aprobación del encargo autoaprobó sus horas';
  END IF;
  IF public.can_approve_timesheet_line(pg_temp.u(8)::uuid,period,e.engagement_id)
     OR NOT public.can_approve_timesheet_line(pg_temp.u(4)::uuid,period,e.engagement_id) THEN
    RAISE EXCEPTION 'se confundió socio con aprobador de líneas';
  END IF;
  IF pg_temp.rows_as(pg_temp.u(4),format('UPDATE public.timesheet_line_approvals SET status=''approved'',approved_by=%L,approved_at=now() WHERE period_id=%L AND engagement_id=%L',
      pg_temp.s(4),period,e.engagement_id)) <> 1 THEN RAISE EXCEPTION 'el aprobador asignado no pudo decidir la línea'; END IF;
  PERFORM set_config('request.jwt.claims','{}',true);
  IF EXISTS(SELECT 1 FROM public.work_orders WHERE engagement_id=e.engagement_id)
     OR EXISTS(SELECT 1 FROM public.fund_request_selectable_work_orders WHERE engagement_id=e.engagement_id) THEN
    RAISE EXCEPTION 'aprobación legacy creó OT o elegibilidad para fondos';
  END IF;
  RAISE NOTICE 'PASS — horas y Tracker sin OT tras aprobación; pendiente/rechazado, overrides, fechas, procedencia y fondos protegidos';
END $$;

-- ── 1116-238: Talento Humano elige sociedad/práctica/oficina al crear Administrativa (0) o Capacitación (2) ─────────
-- H (hr_manager) e Y (hr_analyst) tienen ficha Pelaez / práctica code 1 / La Paz (oficina 1). Crean en Jauregui con su
-- cliente interno (c1000000-...-161), otra práctica y otra oficina; Aprobador = M (manager, sin alcance por sociedad).
-- Control de Calidad (3) sigue siendo solo de admin y Cliente (1/NULL) sigue prohibido para TH. La ficha completa se
-- sigue exigiendo, la pareja cliente interno <-> sociedad la cierra 0722-160 y el UPDATE no cambia.
-- Segunda práctica activa (code 9; el CHECK la limita a 0..9). Si el catálogo ya la trae, se reutiliza activa.
INSERT INTO public.practicas (practica_id, name, code, abbreviation)
VALUES ('5e116238-0000-4000-8000-000000000001', 'R1116 Practica 2', 9, 'RNUEV')
ON CONFLICT (code) DO NOTHING;
UPDATE public.practicas SET is_active = true WHERE code = 9;

-- Alta por el RPC real como el usuario n. Devuelve NULL si se creó, o el SQLERRM del rechazo.
CREATE FUNCTION pg_temp.th_create(p_n integer, p_name text, p_funcion smallint, p_client uuid, p_society_name text,
                                  p_oficina smallint, p_practica smallint)
RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(p_n));
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.create_engagement_with_code(
    p_engagement_name      := p_name,
    p_client_id            := p_client,
    p_partner_id           := NULL,
    p_manager_id           := pg_temp.s(4),
    p_start_date           := (now() AT TIME ZONE 'America/La_Paz')::date,
    p_end_date             := '2099-12-31'::date,
    p_status               := 'active',
    p_oficina              := p_oficina,
    p_practica             := p_practica,
    p_funcion              := p_funcion,
    p_anio_fiscal          := 2026,
    p_work_order_required  := false,
    p_activity_required    := false,
    p_is_internal          := false,
    p_approval_required    := true,
    p_fecha_cierre         := '2026-03-31'::date,
    p_anio_fiscal_override := false,
    p_society_id           := (SELECT society_id FROM public.society WHERE name = p_society_name)
  );
  EXECUTE 'RESET ROLE';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  EXECUTE 'RESET ROLE';
  RETURN SQLERRM;
END $$;

DO $$
DECLARE
  c_pel constant uuid := 'c1000000-0000-4000-8000-000000000160';
  c_jau constant uuid := 'c1000000-0000-4000-8000-000000000161';
  c_ext constant uuid := 'c1102000-0000-4000-8000-000000000001';
  v_err text;
  v_row public.engagements;
BEGIN
  -- TH-1: hr_manager crea Administrativa en Jauregui, práctica 9, oficina 2 (nada coincide con su ficha).
  v_err := pg_temp.th_create(6, 'R1116 TH-1', 0::smallint, c_jau, 'Ruizmier Jauregui S.R.L.', 2::smallint, 9::smallint);
  IF v_err IS NOT NULL THEN RAISE EXCEPTION '1116-238 FAIL TH-1 — hr_manager no pudo crear en otra sociedad: %', v_err; END IF;
  SELECT * INTO v_row FROM public.engagements WHERE engagement_name = 'R1116 TH-1';
  IF v_row.society_id IS DISTINCT FROM (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.')
     OR v_row.practica IS DISTINCT FROM 9 OR v_row.oficina IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION '1116-238 FAIL TH-1 — no persistió sociedad/práctica/oficina elegidas: % / % / %',
      v_row.society_id, v_row.practica, v_row.oficina;
  END IF;
  RAISE NOTICE 'CHECK TH-1 OK: hr_manager crea Administrativa con otra sociedad, práctica y oficina';

  -- TH-2: hr_analyst igual, en Capacitación, con oficina 0 "Ambos".
  v_err := pg_temp.th_create(7, 'R1116 TH-2', 2::smallint, c_jau, 'Ruizmier Jauregui S.R.L.', 0::smallint, 9::smallint);
  IF v_err IS NOT NULL THEN RAISE EXCEPTION '1116-238 FAIL TH-2 — hr_analyst no pudo crear Capacitación en otra sociedad: %', v_err; END IF;
  RAISE NOTICE 'CHECK TH-2 OK: hr_analyst crea Capacitación con otra sociedad y oficina Ambos';

  -- TH-3: Control de Calidad sigue siendo solo de admin.
  v_err := pg_temp.th_create(6, 'R1116 TH-3', 3::smallint, c_jau, 'Ruizmier Jauregui S.R.L.', 2::smallint, 9::smallint);
  IF v_err IS NULL OR v_err NOT LIKE '%no crea encargos de Control de Calidad%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-3 — Control de Calidad de TH no se rechazó por su regla: %', v_err;
  END IF;
  RAISE NOTICE 'CHECK TH-3 OK: TH sigue sin crear Control de Calidad';

  -- TH-4: Cliente sigue prohibido para ambos (con otra sociedad, que es lo que la exención NO cubre).
  v_err := pg_temp.th_create(6, 'R1116 TH-4a', 1::smallint, c_ext, 'Ruizmier Jauregui S.R.L.', 2::smallint, 9::smallint);
  IF v_err IS NULL OR v_err NOT LIKE '%Gerente de Talento Humano solo puede crear%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-4 — Cliente de hr_manager no se rechazó por su regla: %', v_err;
  END IF;
  v_err := pg_temp.th_create(7, 'R1116 TH-4b', 1::smallint, c_ext, 'Ruizmier Jauregui S.R.L.', 2::smallint, 9::smallint);
  IF v_err IS NULL OR v_err NOT LIKE '%Analista de Talento Humano solo puede crear%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-4 — Cliente de hr_analyst no se rechazó por su regla: %', v_err;
  END IF;
  RAISE NOTICE 'CHECK TH-4 OK: TH sigue sin crear encargos de Cliente';

  -- TH-5: pareja cliente interno <-> sociedad inválida (Jauregui con el cliente de Pelaez).
  v_err := pg_temp.th_create(6, 'R1116 TH-5', 0::smallint, c_pel, 'Ruizmier Jauregui S.R.L.', 1::smallint, 1::smallint);
  IF v_err IS NULL OR v_err NOT LIKE '%cliente interno debe corresponder a la sociedad%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-5 — pareja cliente/sociedad inválida no se rechazó por 0722-160: %', v_err;
  END IF;
  RAISE NOTICE 'CHECK TH-5 OK: la pareja cliente interno <-> sociedad se sigue exigiendo';

  -- TH-6: la ficha completa se sigue exigiendo (sin ciudad).
  UPDATE public.staff SET city = NULL WHERE staff_id = pg_temp.s(6);
  v_err := pg_temp.th_create(6, 'R1116 TH-6', 0::smallint, c_jau, 'Ruizmier Jauregui S.R.L.', 2::smallint, 9::smallint);
  UPDATE public.staff SET city = 'La Paz' WHERE staff_id = pg_temp.s(6);
  IF v_err IS NULL OR v_err NOT LIKE '%ficha de personal no tiene sociedad, practica u oficina%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-6 — TH sin ciudad en la ficha no se rechazó por la regla de ficha completa: %', v_err;
  END IF;
  RAISE NOTICE 'CHECK TH-6 OK: TH sigue necesitando la ficha completa';

  -- TH-7: el UPDATE no cambia — TH no mueve sociedad, oficina ni práctica de lo que creó.
  IF pg_temp.rows_as(pg_temp.u(6), format('UPDATE public.engagements SET society_id = %L, client_id = %L WHERE engagement_id = %L',
       (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), c_pel, v_row.engagement_id)) <> -1
     OR pg_temp.rows_as(pg_temp.u(6), format('UPDATE public.engagements SET oficina = 1 WHERE engagement_id = %L', v_row.engagement_id)) <> -1
     OR pg_temp.rows_as(pg_temp.u(6), format('UPDATE public.engagements SET practica = 1 WHERE engagement_id = %L', v_row.engagement_id)) <> -1 THEN
    RAISE EXCEPTION '1116-238 FAIL TH-7 — TH pudo cambiar sociedad/oficina/práctica de un encargo ya creado';
  END IF;
  RAISE NOTICE 'CHECK TH-7 OK: después del alta, sociedad/oficina/práctica siguen bloqueadas para TH';

  -- TH-8: la exención es solo de TH — un Gerente normal sigue atado a su ficha (Cliente con otra oficina).
  v_err := pg_temp.th_create(4, 'R1116 TH-8', 1::smallint, c_ext, 'Ruizmier Pelaez S.R.L.', 2::smallint, 1::smallint);
  IF v_err IS NULL OR v_err NOT LIKE '%deben coincidir exactamente con tu ficha%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-8 — el Gerente normal no quedó atado a su ficha: %', v_err;
  END IF;
  RAISE NOTICE 'CHECK TH-8 OK: la exención no alcanza a otros roles';
END $$;

-- TH-9 (review de Codex): un INSERT REST directo no pasa por las validaciones del RPC, y con la exención la igualdad con
-- la ficha ya no las garantiza. El trigger debe rechazar práctica NULL/inactiva, oficina NULL y sociedad inactiva para TH.
CREATE FUNCTION pg_temp.th_insert_direct(p_n integer, p_name text, p_oficina smallint, p_practica smallint)
RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(p_n));
  EXECUTE 'SET LOCAL ROLE authenticated';
  INSERT INTO public.engagements (client_id, engagement_name, engagement_code, funcion, oficina, practica, fecha_cierre,
                                  start_date, end_date, work_order_required, approval_required, is_internal,
                                  society_id, manager_id)
  VALUES ('c1000000-0000-4000-8000-000000000161', p_name, p_name, 0, p_oficina, p_practica, '2026-03-31',
          (now() AT TIME ZONE 'America/La_Paz')::date, '2099-12-31', true, true, true,
          (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.'), pg_temp.s(4));
  EXECUTE 'RESET ROLE';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  EXECUTE 'RESET ROLE';
  RETURN SQLERRM;
END $$;

DO $$
DECLARE v_err text;
BEGIN
  v_err := pg_temp.th_insert_direct(6, 'R1116 TH-9a', 2::smallint, NULL);
  IF v_err IS NULL OR v_err NOT LIKE '%practica invalida o inactiva%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-9 — INSERT directo de TH con práctica NULL no se rechazó por su regla: %', v_err;
  END IF;

  UPDATE public.practicas SET is_active = false WHERE code = 9;
  v_err := pg_temp.th_insert_direct(7, 'R1116 TH-9b', 2::smallint, 9::smallint);
  UPDATE public.practicas SET is_active = true WHERE code = 9;
  IF v_err IS NULL OR v_err NOT LIKE '%practica invalida o inactiva%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-9 — INSERT directo de TH con práctica inactiva no se rechazó por su regla: %', v_err;
  END IF;

  v_err := pg_temp.th_insert_direct(6, 'R1116 TH-9c', NULL, 9::smallint);
  IF v_err IS NULL OR v_err NOT LIKE '%oficina invalida%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-9 — INSERT directo de TH con oficina NULL no se rechazó por su regla: %', v_err;
  END IF;

  -- Sociedad canónica desactivada: 0722-160 la acepta (compara nombre/NIT), el trigger debe rechazarla.
  UPDATE public.society SET is_active = false WHERE name = 'Ruizmier Jauregui S.R.L.';
  v_err := pg_temp.th_insert_direct(6, 'R1116 TH-9d', 2::smallint, 9::smallint);
  UPDATE public.society SET is_active = true WHERE name = 'Ruizmier Jauregui S.R.L.';
  IF v_err IS NULL OR v_err NOT LIKE '%sociedad invalida o inactiva%' THEN
    RAISE EXCEPTION '1116-238 FAIL TH-9 — INSERT directo de TH con sociedad inactiva no se rechazó por su regla: %', v_err;
  END IF;
  RAISE NOTICE 'CHECK TH-9 OK: un INSERT directo de TH no deja práctica NULL/inactiva, oficina NULL ni sociedad inactiva';
END $$;

DO $$ BEGIN RAISE NOTICE '1110-220 ROLES: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
