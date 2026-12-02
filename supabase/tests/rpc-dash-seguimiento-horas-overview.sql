-- Transactional tests for public.hours_tracking_overview() and its two helpers -- FEAT 1125-242
-- (bugs/1125-242/plan_v2.md, "The SQL suite asserts" 1-10).
--
-- DONDE CORRE: via supabase/tests/local/run-rls-tests.sh, contra la base scratch local con el set consolidado + las
-- migraciones incrementales + 20261125121050_1125-242_dash_hours_tracking_overview.sql aplicados. Misma convencion que
-- rpc-dash-personal-overview.sql: una sola transaccion que SIEMPRE termina en ROLLBACK, un NOTICE por chequeo que pasa,
-- marcador final 'HOURS TRACKING OVERVIEW RPC: ALL CHECKS PASSED (rolled back)'.
--
-- Fixture: todos los ids llevan el sufijo 1125242 (staff 51125242-, usuarios a1125242-, encargos 71125242-, ...).
-- Crea DOS sociedades propias (SA y SB) para que los conteos sean exactos sin depender de otros datos del harness.
--
-- Fechas ANCLADAS POR OFFSET DE SEMANA (pg_temp.w(n) = lunes de la semana actual + 7*n dias) y el rango de consulta
-- cae SIEMPRE en semanas pasadas (W-4 .. W-1): asi el resultado no depende del dia de la semana en que corre la suite
-- (la regla de viernes se prueba aparte, sobre el auxiliar con fechas fijas).
--
-- Mapa de la fixture (todo en SA salvo que se diga SB):
--   Personas (rol assistant salvo que se diga): s1..s5, sH en SA; s6 en SB; s7 (hr_analyst) y s8 (accounting_analyst) sin
--   timesheet.create; s9 con deleted_at; s10 sin cuenta; m1 (manager), m2 (assistant), p1 (ita_manager: socio de respaldo elegible) con hire_date = hoy
--   para quedar fuera del seguimiento (el rango termina antes).
--   Semanas (todas vencidas):
--     s1: W-4 enviada (L01 pend) | W-3 borrador | W-2 enviada (L02 rech, L03 apr) | W-1 sin periodo   -> debe 3 (W-3, W-2, W-1)
--     s2: W-4 enviada importada (L04 apr) | W-3 REABIERTA (L05 apr, L06 pend, L07 rech) | W-2 enviada (L08 pend, adm)
--         | W-1 enviada (L09 apr)                                                                       -> debe 1 (W-3)
--     s3: 4 semanas enviadas con L10..L13 pend (+ L20 en E_CLI_A2, L21 en E_ADM_A2)                     -> al dia
--     s4: contratado el jueves de W-2, sin periodos                                                    -> debe W-2, W-1
--     s5: baja el viernes de W-3, sin periodos                                                         -> debe W-4, W-3
--     s6 (SB): sin periodos                                                                            -> debe 4
--     sH: 4 semanas enviadas; en W-4 las lineas de horas L14..L19                                       -> al dia
--   Conteos esperados en SA: tracked 6 (s1,s2,s3,s4,s5,sH), con deuda 4, al dia 2. En SB: tracked 1, con deuda 1.
--   Lineas SA: aprobadas 10, rechazadas 1, pendientes 10 (m1 7, p1 1, sin responsable 2).
--   Horas SA (practica code 1): cliente 19, admin 9 (funcion 0: 4, funcion 2: 2, funcion 3: 3); fila "sin practica": cliente 5.
--   Review it.1: E_ADM_F2/E_ADM_F3 (funcion 2 y 3, L22/L23 aprobadas en sH W-4) y E_ADM_A3 (no-Cliente, gerente inelegible m2 y socio
--   elegible p1, L24 pendiente de s3 en W-2 -> "sin responsable"); el chequeo 3b prueba rangos que cortan una semana a la mitad.

BEGIN;

CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'America/La_Paz')::date
$$;
CREATE FUNCTION pg_temp.w(n integer) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (date_trunc('week', pg_temp.today()::timestamp)::date) + (n * 7)
$$;
-- Instante de envio de la semana n: miercoles 12:00 hora de La Paz (la fecha local es w(n) + 2).
CREATE FUNCTION pg_temp.sent(n integer) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT ((pg_temp.w(n) + 2)::timestamp + time '12:00') AT TIME ZONE 'America/La_Paz'
$$;
CREATE FUNCTION pg_temp.u(n integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'a1125242-0000-4000-8000-' || lpad(n::text, 12, '0')
$$;
CREATE FUNCTION pg_temp.st(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('51125242-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.impersonate(p_sub text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true)
$$;
-- Rango de consulta de los chequeos de datos: W-4 .. domingo de W-1.
CREATE FUNCTION pg_temp.p_start() RETURNS date LANGUAGE sql STABLE AS $$ SELECT pg_temp.w(-4) $$;
CREATE FUNCTION pg_temp.p_end()   RETURNS date LANGUAGE sql STABLE AS $$ SELECT pg_temp.w(-1) + 6 $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.practicas WHERE code = 1) THEN
    RAISE EXCEPTION 'FIXTURE: falta la practica code = 1 (staff.practica_id es NOT NULL).';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.authorization_permissions WHERE permission_key = 'dashboard.hours_tracking.read') THEN
    RAISE EXCEPTION 'FIXTURE: la migracion 20261125121050_1125-242 no creo el permiso dashboard.hours_tracking.read.';
  END IF;
END $$;

-- El inicio del seguimiento no debe recortar el rango de estos chequeos: lunes lejano (el chequeo 4 lo prueba aparte).
DELETE FROM public.global_settings WHERE setting_key = 'TS_TRACKING_START_DATE';
INSERT INTO public.global_settings (setting_key, setting_value) VALUES ('TS_TRACKING_START_DATE', '2000-01-03');

-- ── Sociedades, cliente, categoria, actividades ──────────────────────────────────────────
INSERT INTO public.society (society_id, name, is_active) VALUES
  ('f1125242-0000-4000-8000-00000000000a', 'Sociedad A 1125242', true),
  ('f1125242-0000-4000-8000-00000000000b', 'Sociedad B 1125242', true);

INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
  ('61125242-0000-4000-8000-000000000001', 'Cliente 1125242', 'NIT-1125242-1');

INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id) VALUES
  ('ac112524-0000-4000-8000-000000000001', 'HA1', 'Actividad Uno 1125242', (SELECT practica_id FROM public.practicas WHERE code = 1)),
  ('ac112524-0000-4000-8000-000000000002', 'HA2', 'Actividad Dos 1125242', (SELECT practica_id FROM public.practicas WHERE code = 1)),
  ('ac112524-0000-4000-8000-000000000003', 'HA3', 'Actividad Tres 1125242', (SELECT practica_id FROM public.practicas WHERE code = 1));

-- ── Usuarios, roles y personal ───────────────────────────────────────────────────────────
-- Usuarios 1..9 y 11..14 con ficha; 21..31 solo para probar el permiso por rol (sin ficha). s10 no tiene cuenta.
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    SELECT pg_temp.u(n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'hours-tracking-test-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      FROM unnest(ARRAY[1,2,3,4,5,6,7,8,9,11,12,13,14,21,22,23,24,25,26,27,28,29,30,31]) n
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role_key) VALUES
  (pg_temp.u(1)::uuid,  'assistant'), (pg_temp.u(2)::uuid,  'assistant'), (pg_temp.u(3)::uuid,  'assistant'),
  (pg_temp.u(4)::uuid,  'assistant'), (pg_temp.u(5)::uuid,  'assistant'), (pg_temp.u(6)::uuid,  'assistant'),
  (pg_temp.u(7)::uuid,  'hr_analyst'), (pg_temp.u(8)::uuid, 'accounting_analyst'), (pg_temp.u(9)::uuid, 'assistant'),
  (pg_temp.u(11)::uuid, 'assistant'),
  (pg_temp.u(12)::uuid, 'manager'), (pg_temp.u(13)::uuid, 'assistant'), (pg_temp.u(14)::uuid, 'ita_manager'),  -- p1: el rol partner NO tiene timesheet_approval.approve; ita_manager si
  (pg_temp.u(21)::uuid, 'admin'), (pg_temp.u(22)::uuid, 'senior_partner'), (pg_temp.u(23)::uuid, 'partner'),
  (pg_temp.u(24)::uuid, 'risk_partner'), (pg_temp.u(25)::uuid, 'director'), (pg_temp.u(26)::uuid, 'accounting_manager'),
  (pg_temp.u(27)::uuid, 'accounting_analyst'), (pg_temp.u(28)::uuid, 'collections_analyst'),
  (pg_temp.u(29)::uuid, 'hr_manager'), (pg_temp.u(30)::uuid, 'hr_analyst'), (pg_temp.u(31)::uuid, 'assistant')
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, short_name, is_active,
                          practica_id, society_id, category_id, hire_date, termination_date, deleted_at)
SELECT pg_temp.st(v.n),
       CASE WHEN v.n = 10 THEN NULL ELSE pg_temp.u(v.n)::uuid END,
       '1125242', 'Sujeto' || lpad(v.n::text, 2, '0'), '1125242-' || lpad(v.n::text, 2, '0'),
       true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       CASE WHEN v.n = 6 THEN 'f1125242-0000-4000-8000-00000000000b'::uuid
            ELSE 'f1125242-0000-4000-8000-00000000000a'::uuid END,
       NULL,
       v.hire_date, v.term_date,
       CASE WHEN v.n = 9 THEN now() ELSE NULL END
  FROM (VALUES
    (1,  NULL::date,       NULL::date),
    (2,  NULL,             NULL),
    (3,  NULL,             NULL),
    (4,  pg_temp.w(-2) + 3, NULL),      -- s4: contratado el jueves de W-2
    (5,  NULL,             pg_temp.w(-3) + 4),  -- s5: baja el viernes de W-3
    (6,  NULL,             NULL),
    (7,  NULL,             NULL),
    (8,  NULL,             NULL),
    (9,  NULL,             NULL),
    (10, NULL,             NULL),
    (11, NULL,             NULL),
    (12, pg_temp.today(),  NULL),       -- m1/m2/p1: fuera del seguimiento (contratados despues del rango)
    (13, pg_temp.today(),  NULL),
    (14, pg_temp.today(),  NULL)
  ) AS v(n, hire_date, term_date);

-- ── Encargos ─────────────────────────────────────────────────────────────────────────────
-- Practica "desconocida": un codigo 0..9 sin fila en practicas (si no hay ninguno, NULL: tambien resuelve a "sin practica").
CREATE FUNCTION pg_temp.unknown_practica() RETURNS smallint LANGUAGE sql STABLE AS $$
  SELECT (SELECT c::smallint FROM generate_series(0, 9) c
           WHERE NOT EXISTS (SELECT 1 FROM public.practicas p WHERE p.code = c) ORDER BY c LIMIT 1)
$$;

ALTER TABLE public.engagements DISABLE TRIGGER trg_enforce_administrative_engagement_rules;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, status, fecha_cierre,
                                society_id, funcion, practica, work_order_required, manager_id, partner_id) VALUES
  -- E_CLI_A: Cliente de SA, gerente elegible m1, socio p1.
  ('71125242-0000-4000-8000-000000000001', '61125242-0000-4000-8000-000000000001', '1125242 E_CLI_A', 'HT-CLI-A', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 1, 1, false, pg_temp.st(12), pg_temp.st(14)),
  -- E_CLI_A2: Cliente de SA, gerente NO elegible (m2: assistant) -> cae al socio p1.
  ('71125242-0000-4000-8000-000000000002', '61125242-0000-4000-8000-000000000001', '1125242 E_CLI_A2', 'HT-CLI-A2', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 1, 1, false, pg_temp.st(13), pg_temp.st(14)),
  -- E_ADM_A: administrativo de SA, aprobador elegible m1.
  ('71125242-0000-4000-8000-000000000003', '61125242-0000-4000-8000-000000000001', '1125242 E_ADM_A', 'HT-ADM-A', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 0, 1, false, pg_temp.st(12), NULL),
  -- E_ADM_A2: administrativo de SA sin aprobador -> "sin responsable".
  ('71125242-0000-4000-8000-000000000004', '61125242-0000-4000-8000-000000000001', '1125242 E_ADM_A2', 'HT-ADM-A2', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 0, 1, false, NULL, NULL),
  -- E_NULL_A: funcion NULL (sus horas no entran ni en Cliente ni en Administrativas).
  ('71125242-0000-4000-8000-000000000005', '61125242-0000-4000-8000-000000000001', '1125242 E_NULL_A', 'HT-NULL-A', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', NULL, 1, false, NULL, NULL),
  -- E_UNK_A: Cliente de SA cuya practica no resuelve a ninguna fila de practicas.
  ('71125242-0000-4000-8000-000000000006', '61125242-0000-4000-8000-000000000001', '1125242 E_UNK_A', 'HT-UNK-A', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 1, pg_temp.unknown_practica(), false, NULL, NULL),
  -- E_CLI_B: Cliente de SB (sociedad distinta de la de quien carga las horas, sH de SA).
  ('71125242-0000-4000-8000-000000000007', '61125242-0000-4000-8000-000000000001', '1125242 E_CLI_B', 'HT-CLI-B', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000b', 1, 1, false, NULL, NULL),
  -- E_ADM_F2 / E_ADM_F3: administrativos de SA con funcion 2 y 3 (review it.1, R10: el plan pide la division 0/2/3).
  ('71125242-0000-4000-8000-000000000008', '61125242-0000-4000-8000-000000000001', '1125242 E_ADM_F2', 'HT-ADM-F2', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 2, 1, false, NULL, NULL),
  ('71125242-0000-4000-8000-000000000009', '61125242-0000-4000-8000-000000000001', '1125242 E_ADM_F3', 'HT-ADM-F3', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 3, 1, false, NULL, NULL),
  -- E_ADM_A3: administrativo de SA con gerente NO elegible (m2: assistant) y socio ELEGIBLE (p1): al no ser Cliente
  -- NO hay respaldo al socio -> "sin responsable" (review it.1, R10: plan, prueba 9).
  ('71125242-0000-4000-8000-000000000010', '61125242-0000-4000-8000-000000000001', '1125242 E_ADM_A3', 'HT-ADM-A3', 'active',
   pg_temp.today() + 90, 'f1125242-0000-4000-8000-00000000000a', 0, 1, false, pg_temp.st(13), pg_temp.st(14));
-- check_wo_approved(): un encargo no-Cliente sin OT solo admite horas con la aprobacion real del Socio.
UPDATE public.engagements SET partner_approval_status = 'approved'
 WHERE engagement_id IN ('71125242-0000-4000-8000-000000000003', '71125242-0000-4000-8000-000000000004',
                         '71125242-0000-4000-8000-000000000008', '71125242-0000-4000-8000-000000000009',
                         '71125242-0000-4000-8000-000000000010');
ALTER TABLE public.engagements ENABLE TRIGGER trg_enforce_administrative_engagement_rules;

-- ── Periodos semanales ───────────────────────────────────────────────────────────────────
-- (id, staff, offset de semana, enviado?)  Periodo id: b1125242-...-<s><w> con s = persona y w = semana (4..1 -> W-4..W-1).
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at) VALUES
  -- s1: W-4 enviada, W-3 borrador, W-2 enviada, W-1 sin periodo
  ('b1125242-0000-4000-8000-000000000104', pg_temp.st(1), pg_temp.w(-4), 1, 2026, pg_temp.sent(-4)),
  ('b1125242-0000-4000-8000-000000000103', pg_temp.st(1), pg_temp.w(-3), 2, 2026, NULL),
  ('b1125242-0000-4000-8000-000000000102', pg_temp.st(1), pg_temp.w(-2), 3, 2026, pg_temp.sent(-2)),
  -- s2: W-4 enviada (importada), W-3 reabierta (submitted_at NULL), W-2 y W-1 enviadas
  ('b1125242-0000-4000-8000-000000000204', pg_temp.st(2), pg_temp.w(-4), 1, 2026, pg_temp.sent(-4)),
  ('b1125242-0000-4000-8000-000000000203', pg_temp.st(2), pg_temp.w(-3), 2, 2026, NULL),
  ('b1125242-0000-4000-8000-000000000202', pg_temp.st(2), pg_temp.w(-2), 3, 2026, pg_temp.sent(-2)),
  ('b1125242-0000-4000-8000-000000000201', pg_temp.st(2), pg_temp.w(-1), 4, 2026, pg_temp.sent(-1)),
  -- s3: cuatro semanas enviadas
  ('b1125242-0000-4000-8000-000000000304', pg_temp.st(3), pg_temp.w(-4), 1, 2026, pg_temp.sent(-4)),
  ('b1125242-0000-4000-8000-000000000303', pg_temp.st(3), pg_temp.w(-3), 2, 2026, pg_temp.sent(-3)),
  ('b1125242-0000-4000-8000-000000000302', pg_temp.st(3), pg_temp.w(-2), 3, 2026, pg_temp.sent(-2)),
  ('b1125242-0000-4000-8000-000000000301', pg_temp.st(3), pg_temp.w(-1), 4, 2026, pg_temp.sent(-1)),
  -- sH: cuatro semanas enviadas
  ('b1125242-0000-4000-8000-000000001104', pg_temp.st(11), pg_temp.w(-4), 1, 2026, pg_temp.sent(-4)),
  ('b1125242-0000-4000-8000-000000001103', pg_temp.st(11), pg_temp.w(-3), 2, 2026, pg_temp.sent(-3)),
  ('b1125242-0000-4000-8000-000000001102', pg_temp.st(11), pg_temp.w(-2), 3, 2026, pg_temp.sent(-2)),
  ('b1125242-0000-4000-8000-000000001101', pg_temp.st(11), pg_temp.w(-1), 4, 2026, pg_temp.sent(-1));

-- s2 W-4: semana importada (procedencia legacy)
UPDATE public.timesheet_periods SET import_batch = 'legacy:test-1125242', imported_at = now(), is_period_locked = true
 WHERE period_id = 'b1125242-0000-4000-8000-000000000204';

-- ── Horas (time_entries) ─────────────────────────────────────────────────────────────────
-- (Van ANTES de las lineas: protect_approved_time_entries() impide insertar horas en una linea ya aprobada.)
-- Cada una dentro de su semana (W(n)+1), vinculada a su periodo; la linea de aprobacion es la del mismo (periodo, encargo, actividad).
INSERT INTO public.time_entries (time_id, date_worked, hours_logged, staff_id, engagement_id, activity_id, period_id, is_forecast) VALUES
  ('d1125242-0000-4000-8000-000000000003', pg_temp.w(-2) + 1, 3,  pg_temp.st(1),  '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000000102', false), -- L03 aprobada: cliente +3
  ('d1125242-0000-4000-8000-000000000005', pg_temp.w(-3) + 1, 6,  pg_temp.st(2),  '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000000203', false), -- L05 aprobada en semana reabierta: cliente +6
  ('d1125242-0000-4000-8000-000000000006', pg_temp.w(-3) + 1, 2,  pg_temp.st(2),  '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000002', 'b1125242-0000-4000-8000-000000000203', false), -- L06 pendiente: excluida
  ('d1125242-0000-4000-8000-000000000007', pg_temp.w(-3) + 1, 1,  pg_temp.st(2),  '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000003', 'b1125242-0000-4000-8000-000000000203', false), -- L07 rechazada: excluida
  ('d1125242-0000-4000-8000-000000000014', pg_temp.w(-4) + 1, 10, pg_temp.st(11), '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', false), -- L14: cliente +10
  ('d1125242-0000-4000-8000-000000000015', pg_temp.w(-4) + 1, 4,  pg_temp.st(11), '71125242-0000-4000-8000-000000000003', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', false), -- L15: administrativas +4
  ('d1125242-0000-4000-8000-000000000016', pg_temp.w(-4) + 1, 7,  pg_temp.st(11), '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000002', 'b1125242-0000-4000-8000-000000001104', false), -- L16 pendiente: excluida
  ('d1125242-0000-4000-8000-000000000017', pg_temp.w(-4) + 1, 3,  pg_temp.st(11), '71125242-0000-4000-8000-000000000005', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', false), -- L17 funcion NULL: excluida
  ('d1125242-0000-4000-8000-000000000018', pg_temp.w(-4) + 1, 5,  pg_temp.st(11), '71125242-0000-4000-8000-000000000006', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', false), -- L18: fila "sin practica" +5
  ('d1125242-0000-4000-8000-000000000019', pg_temp.w(-4) + 1, 8,  pg_temp.st(11), '71125242-0000-4000-8000-000000000007', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', false), -- L19: SB (+8 en SB, nada en SA)
  ('d1125242-0000-4000-8000-000000000022', pg_temp.w(-4) + 1, 2,  pg_temp.st(11), '71125242-0000-4000-8000-000000000008', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', false), -- L22: administrativas funcion 2 +2
  ('d1125242-0000-4000-8000-000000000023', pg_temp.w(-4) + 1, 3,  pg_temp.st(11), '71125242-0000-4000-8000-000000000009', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', false), -- L23: administrativas funcion 3 +3
  -- Pronostico (is_forecast = true) sobre el mismo (periodo, encargo, actividad) de una linea aprobada: no cuenta.
  ('d1125242-0000-4000-8000-000000000100', pg_temp.w(-4) + 2, 40, pg_temp.st(11), '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000001104', true);

-- ── Lineas de aprobacion ─────────────────────────────────────────────────────────────────
-- E1 = E_CLI_A, E2 = E_CLI_A2, EA = E_ADM_A, EA2 = E_ADM_A2, EN = E_NULL_A, EU = E_UNK_A, EB = E_CLI_B
INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_at, review_notes) VALUES
  -- s1
  ('e1125242-0000-4000-8000-000000000001', 'b1125242-0000-4000-8000-000000000104', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L01
  ('e1125242-0000-4000-8000-000000000002', 'b1125242-0000-4000-8000-000000000102', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000002', 'rejected', now(), 'Falta detalle'),   -- L02
  ('e1125242-0000-4000-8000-000000000003', 'b1125242-0000-4000-8000-000000000102', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L03
  -- s2
  ('e1125242-0000-4000-8000-000000000004', 'b1125242-0000-4000-8000-000000000204', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L04 (importada)
  ('e1125242-0000-4000-8000-000000000005', 'b1125242-0000-4000-8000-000000000203', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L05 (reabierta)
  ('e1125242-0000-4000-8000-000000000006', 'b1125242-0000-4000-8000-000000000203', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000002', 'pending',  NULL, NULL),                -- L06 (reabierta)
  ('e1125242-0000-4000-8000-000000000007', 'b1125242-0000-4000-8000-000000000203', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000003', 'rejected', now(), 'Sin respaldo'),    -- L07 (reabierta)
  ('e1125242-0000-4000-8000-000000000008', 'b1125242-0000-4000-8000-000000000202', '71125242-0000-4000-8000-000000000003', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L08 (administrativo)
  ('e1125242-0000-4000-8000-000000000009', 'b1125242-0000-4000-8000-000000000201', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L09
  -- s3
  ('e1125242-0000-4000-8000-000000000010', 'b1125242-0000-4000-8000-000000000304', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L10
  ('e1125242-0000-4000-8000-000000000011', 'b1125242-0000-4000-8000-000000000303', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L11
  ('e1125242-0000-4000-8000-000000000012', 'b1125242-0000-4000-8000-000000000302', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L12
  ('e1125242-0000-4000-8000-000000000013', 'b1125242-0000-4000-8000-000000000301', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L13
  ('e1125242-0000-4000-8000-000000000020', 'b1125242-0000-4000-8000-000000000304', '71125242-0000-4000-8000-000000000002', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L20 (gerente no elegible -> socio)
  ('e1125242-0000-4000-8000-000000000021', 'b1125242-0000-4000-8000-000000000303', '71125242-0000-4000-8000-000000000004', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL),                -- L21 (sin aprobador)
  -- sH (semana W-4)
  ('e1125242-0000-4000-8000-000000000014', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L14 (cliente, 10 h)
  ('e1125242-0000-4000-8000-000000000015', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000003', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L15 (administrativas, 4 h)
  ('e1125242-0000-4000-8000-000000000016', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000001', 'ac112524-0000-4000-8000-000000000002', 'pending',  NULL, NULL),                -- L16 (7 h, pendiente)
  ('e1125242-0000-4000-8000-000000000017', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000005', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L17 (funcion NULL, 3 h)
  ('e1125242-0000-4000-8000-000000000018', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000006', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),              -- L18 (practica desconocida, 5 h)
  ('e1125242-0000-4000-8000-000000000019', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000007', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),             -- L19 (encargo de SB, 8 h)
  ('e1125242-0000-4000-8000-000000000022', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000008', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),             -- L22 (funcion 2, 2 h)
  ('e1125242-0000-4000-8000-000000000023', 'b1125242-0000-4000-8000-000000001104', '71125242-0000-4000-8000-000000000009', 'ac112524-0000-4000-8000-000000000001', 'approved', now(), NULL),             -- L23 (funcion 3, 3 h)
  -- s3, W-2: pendiente en un encargo no-Cliente con gerente inelegible y socio elegible -> "sin responsable"
  ('e1125242-0000-4000-8000-000000000024', 'b1125242-0000-4000-8000-000000000302', '71125242-0000-4000-8000-000000000010', 'ac112524-0000-4000-8000-000000000001', 'pending',  NULL, NULL);                -- L24

-- ══════════════════════════════════════════════════════════════════════════════════════
-- Aserciones 1 y 5: corren COMO DUEÑO (antes de SET LOCAL ROLE)
-- ══════════════════════════════════════════════════════════════════════════════════════

-- ── 1a. Sin sesion -> FORBIDDEN: no session ──────────────────────────────────────────────
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    PERFORM public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), NULL);
    RAISE EXCEPTION 'FAIL: sin sesion debia lanzar FORBIDDEN: no session';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'FORBIDDEN: no session%' THEN
      RAISE EXCEPTION 'FAIL: excepcion inesperada sin sesion: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'OK 1a: sin sesion -> FORBIDDEN: no session';
END $$;

-- ── 5. hours_tracking_due_state (fechas fijas: 2026-11-23 es lunes, 11-26 jueves, 11-27 viernes) ──
DO $$
DECLARE
  cur   date := DATE '2026-11-23';  -- lunes de la semana "actual"
  prev  date := DATE '2026-11-16';
  nxt   date := DATE '2026-11-30';
BEGIN
  IF public.hours_tracking_due_state(cur, DATE '2026-11-23') IS NOT NULL THEN RAISE EXCEPTION 'FAIL 5: lunes de la semana actual debia ser NULL'; END IF;
  IF public.hours_tracking_due_state(cur, DATE '2026-11-26') IS NOT NULL THEN RAISE EXCEPTION 'FAIL 5: jueves de la semana actual debia ser NULL'; END IF;
  IF public.hours_tracking_due_state(cur, DATE '2026-11-27') IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'FAIL 5: viernes debia ser pending'; END IF;
  IF public.hours_tracking_due_state(cur, DATE '2026-11-28') IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'FAIL 5: sabado debia ser pending'; END IF;
  IF public.hours_tracking_due_state(cur, DATE '2026-11-29') IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'FAIL 5: domingo debia ser pending'; END IF;
  IF public.hours_tracking_due_state(cur, DATE '2026-11-30') IS DISTINCT FROM 'overdue' THEN RAISE EXCEPTION 'FAIL 5: lunes siguiente debia ser overdue'; END IF;
  IF public.hours_tracking_due_state(prev, DATE '2026-11-26') IS DISTINCT FROM 'overdue' THEN RAISE EXCEPTION 'FAIL 5: semana anterior debia ser overdue'; END IF;
  IF public.hours_tracking_due_state(prev, DATE '2026-11-23') IS DISTINCT FROM 'overdue' THEN RAISE EXCEPTION 'FAIL 5: semana anterior vista el lunes debia ser overdue'; END IF;
  IF public.hours_tracking_due_state(nxt, DATE '2026-11-29') IS NOT NULL THEN RAISE EXCEPTION 'FAIL 5: semana futura debia ser NULL'; END IF;
  RAISE NOTICE 'OK 5: hours_tracking_due_state (actual jueves NULL; viernes/domingo pending; lunes siguiente y anteriores overdue)';
END $$;

-- ── 4. hours_tracking_start_date ─────────────────────────────────────────────────────────
DO $$
DECLARE r date;
BEGIN
  DELETE FROM public.global_settings WHERE setting_key = 'TS_TRACKING_START_DATE';
  IF public.hours_tracking_start_date() IS DISTINCT FROM DATE '2026-11-02' THEN
    RAISE EXCEPTION 'FAIL 4: sin ajuste debia ser 2026-11-02 (2026-11-01 movido al lunes), fue %', public.hours_tracking_start_date();
  END IF;

  INSERT INTO public.global_settings (setting_key, setting_value) VALUES ('TS_TRACKING_START_DATE', '');
  IF public.hours_tracking_start_date() IS DISTINCT FROM DATE '2026-11-02' THEN
    RAISE EXCEPTION 'FAIL 4: ajuste vacio debia caer a 2026-11-02, fue %', public.hours_tracking_start_date();
  END IF;

  UPDATE public.global_settings SET setting_value = '2026-12-09' WHERE setting_key = 'TS_TRACKING_START_DATE';  -- miercoles
  IF public.hours_tracking_start_date() IS DISTINCT FROM DATE '2026-12-14' THEN
    RAISE EXCEPTION 'FAIL 4: un miercoles debia moverse al lunes siguiente 2026-12-14, fue %', public.hours_tracking_start_date();
  END IF;

  UPDATE public.global_settings SET setting_value = '2026-12-07' WHERE setting_key = 'TS_TRACKING_START_DATE';  -- lunes
  IF public.hours_tracking_start_date() IS DISTINCT FROM DATE '2026-12-07' THEN
    RAISE EXCEPTION 'FAIL 4: un lunes debia quedar igual, fue %', public.hours_tracking_start_date();
  END IF;

  UPDATE public.global_settings SET setting_value = '2026-02-31' WHERE setting_key = 'TS_TRACKING_START_DATE';  -- forma valida, fecha inexistente
  IF public.hours_tracking_start_date() IS DISTINCT FROM DATE '2026-11-02' THEN
    RAISE EXCEPTION 'FAIL 4: fecha inexistente debia caer a 2026-11-02, fue %', public.hours_tracking_start_date();
  END IF;

  UPDATE public.global_settings SET setting_value = 'abc' WHERE setting_key = 'TS_TRACKING_START_DATE';
  IF public.hours_tracking_start_date() IS DISTINCT FROM DATE '2026-11-02' THEN
    RAISE EXCEPTION 'FAIL 4: valor no fecha debia caer a 2026-11-02, fue %', public.hours_tracking_start_date();
  END IF;

  -- Restablece el lunes lejano para los chequeos de datos.
  UPDATE public.global_settings SET setting_value = '2000-01-03' WHERE setting_key = 'TS_TRACKING_START_DATE';
  RAISE NOTICE 'OK 4: inicio del seguimiento (vacio/invalido -> 2026-11-02; no lunes -> lunes siguiente; lunes intacto)';
END $$;

-- La RPC aplica ese inicio: con un inicio posterior al rango no hay semanas evaluadas.
DO $$
DECLARE v jsonb;
BEGIN
  UPDATE public.global_settings SET setting_value = to_char(pg_temp.w(2), 'YYYY-MM-DD') WHERE setting_key = 'TS_TRACKING_START_DATE';
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  IF (v #>> '{submission,summary,tracked_people}')::int <> 0 OR jsonb_array_length(v #> '{submission,people}') <> 0 THEN
    RAISE EXCEPTION 'FAIL 4: con el inicio del seguimiento posterior al rango no debia haber personas en seguimiento: %', v #> '{submission,summary}';
  END IF;
  IF v #>> '{meta,tracking_start}' <> to_char(pg_temp.w(2), 'YYYY-MM-DD') THEN
    RAISE EXCEPTION 'FAIL 4: meta.tracking_start debia reflejar el ajuste, fue %', v #>> '{meta,tracking_start}';
  END IF;
  UPDATE public.global_settings SET setting_value = '2000-01-03' WHERE setting_key = 'TS_TRACKING_START_DATE';
  RAISE NOTICE 'OK 4b: la RPC recorta el seguimiento al inicio configurado (sin personas) y lo informa en meta';
END $$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- Aserciones 1 (resto), 2, 3, 6-10: corren bajo el rol authenticated
-- ══════════════════════════════════════════════════════════════════════════════════════
SET LOCAL ROLE authenticated;

-- ── 1b. Cada uno de los 10 roles concedidos puede llamar; assistant no ──────────────────
DO $$
DECLARE r record; v jsonb;
BEGIN
  FOR r IN SELECT n, k FROM (VALUES
      (21,'admin'), (22,'senior_partner'), (23,'partner'), (24,'risk_partner'), (25,'director'),
      (26,'accounting_manager'), (27,'accounting_analyst'), (28,'collections_analyst'),
      (29,'hr_manager'), (30,'hr_analyst')) AS t(n, k)
  LOOP
    PERFORM pg_temp.impersonate(pg_temp.u(r.n));
    v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), NULL);
    IF v IS NULL OR v -> 'submission' IS NULL THEN
      RAISE EXCEPTION 'FAIL 1: el rol % debia recibir el payload', r.k;
    END IF;
  END LOOP;
  RAISE NOTICE 'OK 1b: los 10 roles concedidos reciben el payload';

  PERFORM pg_temp.impersonate(pg_temp.u(31));
  BEGIN
    PERFORM public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), NULL);
    RAISE EXCEPTION 'FAIL 1: assistant debia recibir FORBIDDEN';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'FORBIDDEN: dashboard.hours_tracking.read%' THEN
      RAISE EXCEPTION 'FAIL 1: excepcion inesperada para assistant: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'OK 1c: assistant -> FORBIDDEN: dashboard.hours_tracking.read';
END $$;

-- ── 1d. Rango invalido ───────────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  BEGIN
    PERFORM public.hours_tracking_overview(pg_temp.p_end(), pg_temp.p_start(), NULL);
    RAISE EXCEPTION 'FAIL 1: inicio > fin debia lanzar INVALID_RANGE';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INVALID_RANGE%' THEN RAISE EXCEPTION 'FAIL 1: excepcion inesperada: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.hours_tracking_overview(NULL, pg_temp.p_end(), NULL);
    RAISE EXCEPTION 'FAIL 1: fecha NULL debia lanzar INVALID_RANGE';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INVALID_RANGE%' THEN RAISE EXCEPTION 'FAIL 1: excepcion inesperada: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'OK 1d: rango invalido o NULL -> INVALID_RANGE';
END $$;

-- ── 1e. Los auxiliares son internos: authenticated no puede llamarlos ────────────────────
DO $$
BEGIN
  BEGIN
    PERFORM public.hours_tracking_due_state(CURRENT_DATE, CURRENT_DATE);
    RAISE EXCEPTION 'FAIL 1: authenticated no debia poder llamar hours_tracking_due_state';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.hours_tracking_start_date();
    RAISE EXCEPTION 'FAIL 1: authenticated no debia poder llamar hours_tracking_start_date';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'OK 1e: los dos auxiliares estan cerrados para authenticated';
END $$;

-- ── 1f. anon no puede ejecutar el RPC ────────────────────────────────────────────────────
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.hours_tracking_overview(CURRENT_DATE - 7, CURRENT_DATE, NULL);
    RAISE EXCEPTION 'FAIL 1: anon no debia poder ejecutar el RPC';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'OK 1f: anon -> permission denied';
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;

-- ── 2. Roles sin timesheet.create nunca aparecen en el envio; deleted_at y sin cuenta tampoco ──
DO $$
DECLARE v jsonb; n int;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  SELECT count(*) INTO n FROM jsonb_array_elements(v #> '{submission,people}') p
   WHERE p ->> 'staff_id' IN (pg_temp.st(7)::text, pg_temp.st(8)::text, pg_temp.st(9)::text, pg_temp.st(10)::text);
  IF n <> 0 THEN
    RAISE EXCEPTION 'FAIL 2: hr_analyst/accounting_analyst/eliminado/sin cuenta no debian aparecer (% filas)', n;
  END IF;
  -- Y no se cuentan entre las personas en seguimiento: SA tiene exactamente 6 (s1,s2,s3,s4,s5,sH).
  IF (v #>> '{submission,summary,tracked_people}')::int <> 6 THEN
    RAISE EXCEPTION 'FAIL 2: SA debia tener 6 personas en seguimiento, tuvo %', v #>> '{submission,summary,tracked_people}';
  END IF;
  RAISE NOTICE 'OK 2: hr_analyst, accounting_analyst, eliminados y sin cuenta quedan fuera del seguimiento';
END $$;

-- ── 2b. admin e it_security_manager no cargan horas: sin timesheet.create, fuera del envio (2026-12-01) ──
-- s7 y s8 toman esos roles solo dentro de este bloque; despues vuelven a hr_analyst / accounting_analyst.
RESET ROLE;
UPDATE public.user_roles SET role_key = 'admin'               WHERE user_id = pg_temp.u(7)::uuid;
UPDATE public.user_roles SET role_key = 'it_security_manager' WHERE user_id = pg_temp.u(8)::uuid;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v jsonb; n int;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  SELECT count(*) INTO n FROM jsonb_array_elements(v #> '{submission,people}') p
   WHERE p ->> 'staff_id' IN (pg_temp.st(7)::text, pg_temp.st(8)::text);
  IF n <> 0 THEN
    RAISE EXCEPTION 'FAIL 2b: admin/it_security_manager no debian aparecer en el envio (% filas)', n;
  END IF;
  IF (v #>> '{submission,summary,tracked_people}')::int <> 6 THEN
    RAISE EXCEPTION 'FAIL 2b: SA debia seguir con 6 personas en seguimiento, tuvo %', v #>> '{submission,summary,tracked_people}';
  END IF;
  RAISE NOTICE 'OK 2b: admin e it_security_manager quedan fuera del seguimiento';
END $$;
RESET ROLE;
UPDATE public.user_roles SET role_key = 'hr_analyst'         WHERE user_id = pg_temp.u(7)::uuid;
UPDATE public.user_roles SET role_key = 'accounting_analyst' WHERE user_id = pg_temp.u(8)::uuid;
SET LOCAL ROLE authenticated;

-- ── 2c. Inactivo (dado de baja) no aparece aunque deba semanas dentro de su vinculo (2026-12-01) ──
-- s5 debe W-4 y W-3 (ver 3). Desactivado, sale del envio y del conteo; se restaura para los chequeos siguientes.
RESET ROLE;
UPDATE public.staff SET is_active = false WHERE staff_id = pg_temp.st(5);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(5)::text) THEN
    RAISE EXCEPTION 'FAIL 2c: s5 inactivo no debia aparecer en el envio';
  END IF;
  IF (v #>> '{submission,summary,tracked_people}')::int <> 5 THEN
    RAISE EXCEPTION 'FAIL 2c: con s5 inactivo SA debia tener 5 personas en seguimiento, tuvo %', v #>> '{submission,summary,tracked_people}';
  END IF;
  RAISE NOTICE 'OK 2c: personal inactivo queda fuera del seguimiento de envio';
END $$;

-- ── 2d. is_active NULL (fila heredada) cuenta como activo: solo false explicito sale del envio ──
RESET ROLE;
UPDATE public.staff SET is_active = NULL WHERE staff_id = pg_temp.st(5);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(5)::text) THEN
    RAISE EXCEPTION 'FAIL 2d: s5 con is_active NULL debia seguir en el envio';
  END IF;
  IF (v #>> '{submission,summary,tracked_people}')::int <> 6 THEN
    RAISE EXCEPTION 'FAIL 2d: con s5 is_active NULL SA debia tener 6 personas en seguimiento, tuvo %', v #>> '{submission,summary,tracked_people}';
  END IF;
  RAISE NOTICE 'OK 2d: is_active NULL cuenta como activo en el seguimiento de envio';
END $$;
RESET ROLE;
UPDATE public.staff SET is_active = true WHERE staff_id = pg_temp.st(5);
SET LOCAL ROLE authenticated;

-- ── 3. Fechas de ingreso y salida ────────────────────────────────────────────────────────
DO $$
DECLARE v jsonb; p jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');

  -- s4: contratado el jueves de W-2 -> esa semana se debe; W-4 y W-3 no; W-1 si.
  SELECT x INTO p FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(4)::text;
  IF p IS NULL THEN RAISE EXCEPTION 'FAIL 3: s4 (contratado el jueves de W-2) debia aparecer'; END IF;
  IF (SELECT jsonb_agg(w ->> 'week_start' ORDER BY w ->> 'week_start') FROM jsonb_array_elements(p -> 'weeks') w)
       IS DISTINCT FROM to_jsonb(ARRAY[pg_temp.w(-2)::text, pg_temp.w(-1)::text]) THEN
    RAISE EXCEPTION 'FAIL 3: s4 debia W-2 y W-1, fue %', p -> 'weeks';
  END IF;

  -- s5: baja el viernes de W-3 -> W-4 y W-3 se deben; la semana posterior a la baja no.
  SELECT x INTO p FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(5)::text;
  IF p IS NULL THEN RAISE EXCEPTION 'FAIL 3: s5 (baja el viernes de W-3) debia aparecer'; END IF;
  IF (SELECT jsonb_agg(w ->> 'week_start' ORDER BY w ->> 'week_start') FROM jsonb_array_elements(p -> 'weeks') w)
       IS DISTINCT FROM to_jsonb(ARRAY[pg_temp.w(-4)::text, pg_temp.w(-3)::text]) THEN
    RAISE EXCEPTION 'FAIL 3: s5 debia W-4 y W-3, fue %', p -> 'weeks';
  END IF;

  -- m1/m2/p1 (contratados despues del rango) no estan en seguimiento.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x
              WHERE x ->> 'staff_id' IN (pg_temp.st(12)::text, pg_temp.st(13)::text, pg_temp.st(14)::text)) THEN
    RAISE EXCEPTION 'FAIL 3: una persona contratada despues del rango no debia aparecer';
  END IF;
  RAISE NOTICE 'OK 3: ingreso a mitad de semana debe esa semana; la semana posterior a la baja no se debe';
END $$;

-- ── 3b. Rangos que cortan una semana a la mitad: la semana solo se debe si hay un dia habil comun al rango y al vinculo ──
-- (review it.1, R8). Antes se probaban por separado el rango y las fechas de ingreso/baja contra la semana.
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));

  -- Rango que termina el martes de W-2: s4 (ingreso el jueves de W-2) aun no trabajaba -> no debe esa semana.
  v := public.hours_tracking_overview(pg_temp.w(-4), pg_temp.w(-2) + 1, 'f1125242-0000-4000-8000-00000000000a');
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(4)::text) THEN
    RAISE EXCEPTION 'FAIL 3b: s4 (ingreso el jueves) no debia deber W-2 en un rango que termina el martes';
  END IF;
  -- Control positivo: si el rango llega al jueves del ingreso, la semana SI se debe.
  v := public.hours_tracking_overview(pg_temp.w(-4), pg_temp.w(-2) + 3, 'f1125242-0000-4000-8000-00000000000a');
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x
                  WHERE x ->> 'staff_id' = pg_temp.st(4)::text AND x #>> '{weeks,0,week_start}' = pg_temp.w(-2)::text) THEN
    RAISE EXCEPTION 'FAIL 3b: s4 debia deber W-2 si el rango incluye el jueves de su ingreso';
  END IF;

  -- Baja anterior al rango dentro de la misma semana: s5 con baja el martes de W-3 y un rango que empieza el miercoles de W-3.
  RESET ROLE;
  UPDATE public.staff SET termination_date = pg_temp.w(-3) + 1 WHERE staff_id = pg_temp.st(5);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.w(-3) + 2, pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(5)::text) THEN
    RAISE EXCEPTION 'FAIL 3b: s5 (baja el martes) no debia deber W-3 en un rango que empieza el miercoles';
  END IF;
  -- Restaura la baja original del fixture (viernes de W-3) para los chequeos siguientes.
  RESET ROLE;
  UPDATE public.staff SET termination_date = pg_temp.w(-3) + 4 WHERE staff_id = pg_temp.st(5);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  RAISE NOTICE 'OK 3b: rango parcial: ingreso posterior o baja anterior al rango no generan deuda de esa semana';
END $$;

-- ── 6. Estado de cada semana ─────────────────────────────────────────────────────────────
DO $$
DECLARE v jsonb; p jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');

  -- s1: W-4 enviada pendiente (no se debe); W-3 borrador -> not_submitted; W-2 rechazada; W-1 sin periodo -> not_submitted.
  SELECT x INTO p FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(1)::text;
  IF (p ->> 'owed_count')::int <> 3 OR (p ->> 'overdue_count')::int <> 3 THEN
    RAISE EXCEPTION 'FAIL 6: s1 debia 3 semanas (3 vencidas), fue %/%', p ->> 'owed_count', p ->> 'overdue_count';
  END IF;
  IF (p -> 'weeks' -> 0) ->> 'week_start' <> pg_temp.w(-3)::text OR (p -> 'weeks' -> 0) ->> 'kind' <> 'not_submitted' THEN
    RAISE EXCEPTION 'FAIL 6: W-3 (borrador) debia ser not_submitted, fue %', p -> 'weeks' -> 0;
  END IF;
  IF (p -> 'weeks' -> 1) ->> 'week_start' <> pg_temp.w(-2)::text OR (p -> 'weeks' -> 1) ->> 'kind' <> 'rejected' THEN
    RAISE EXCEPTION 'FAIL 6: W-2 (enviada con linea rechazada) debia ser rejected, fue %', p -> 'weeks' -> 1;
  END IF;
  IF (p -> 'weeks' -> 2) ->> 'week_start' <> pg_temp.w(-1)::text OR (p -> 'weeks' -> 2) ->> 'kind' <> 'not_submitted' THEN
    RAISE EXCEPTION 'FAIL 6: W-1 (sin periodo) debia ser not_submitted, fue %', p -> 'weeks' -> 2;
  END IF;
  IF (SELECT bool_and(w ->> 'deadline_state' = 'overdue') FROM jsonb_array_elements(p -> 'weeks') w) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL 6: las semanas pasadas debian estar overdue';
  END IF;

  -- s2: solo la semana reabierta (submitted_at NULL, aun con una linea aprobada) se debe; la importada aprobada y la pendiente no.
  SELECT x INTO p FROM jsonb_array_elements(v #> '{submission,people}') x WHERE x ->> 'staff_id' = pg_temp.st(2)::text;
  IF (p ->> 'owed_count')::int <> 1 OR (p -> 'weeks' -> 0) ->> 'week_start' <> pg_temp.w(-3)::text
     OR (p -> 'weeks' -> 0) ->> 'kind' <> 'not_submitted' THEN
    RAISE EXCEPTION 'FAIL 6: s2 debia solo W-3 reabierta como not_submitted, fue %', p;
  END IF;
  -- Horas guardadas de esa semana: 6 + 2 + 1 (cualquier estado de aprobacion, sin pronostico).
  IF ((p -> 'weeks' -> 0) ->> 'saved_hours')::numeric <> 9 THEN
    RAISE EXCEPTION 'FAIL 6: saved_hours de W-3 debia ser 9, fue %', (p -> 'weeks' -> 0) ->> 'saved_hours';
  END IF;

  -- s3 y sH: todas las semanas enviadas (pendiente/aprobada) -> no deben nada.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x
              WHERE x ->> 'staff_id' IN (pg_temp.st(3)::text, pg_temp.st(11)::text)) THEN
    RAISE EXCEPTION 'FAIL 6: s3 y sH (semanas enviadas) no debian aparecer entre quienes deben';
  END IF;

  -- Resumen SA: 6 en seguimiento, 4 con deuda, 2 al dia; cada persona cuenta una vez.
  IF (v #>> '{submission,summary,with_owed_weeks}')::int <> 4 OR (v #>> '{submission,summary,up_to_date}')::int <> 2
     OR jsonb_array_length(v #> '{submission,people}') <> 4 THEN
    RAISE EXCEPTION 'FAIL 6: resumen de SA debia 6/2/4, fue %', v #> '{submission,summary}';
  END IF;
  -- Orden: mas vencidas primero, luego mas semanas, luego nombre -> s1 (3), s4 (2), s5 (2), s2 (1).
  IF (SELECT jsonb_agg(x ->> 'staff_id' ORDER BY ord) FROM jsonb_array_elements(v #> '{submission,people}') WITH ORDINALITY t(x, ord))
       IS DISTINCT FROM to_jsonb(ARRAY[pg_temp.st(1)::text, pg_temp.st(4)::text, pg_temp.st(5)::text, pg_temp.st(2)::text]) THEN
    RAISE EXCEPTION 'FAIL 6: orden de personas inesperado: %', (SELECT jsonb_agg(x ->> 'full_name') FROM jsonb_array_elements(v #> '{submission,people}') x);
  END IF;
  RAISE NOTICE 'OK 6: borrador/sin horas/reabierta = not_submitted; rechazada = rejected; enviada pendiente o aprobada (incl. importada) no se debe; orden y resumen';
END $$;

-- ── 7. Horas: Cliente vs Administrativas por practica del encargo ────────────────────────
DO $$
DECLARE v jsonb; r1 jsonb; rn jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');

  SELECT x INTO r1 FROM jsonb_array_elements(v -> 'hours_by_practice') x WHERE (x ->> 'practica_code')::int = 1;
  IF r1 IS NULL THEN RAISE EXCEPTION 'FAIL 7: falta la fila de la practica code 1'; END IF;
  -- cliente: 3 (L03) + 6 (L05, linea aprobada de una semana reabierta) + 10 (L14) = 19; administrativas: 4 (L15, funcion 0)
  -- + 2 (L22, funcion 2) + 3 (L23, funcion 3) = 9.
  -- Excluidos: 7 (pendiente), 1 (rechazada), 2 (pendiente en semana reabierta), 3 (funcion NULL), 40 (pronostico), 8 (encargo de SB).
  IF (r1 ->> 'client_hours')::numeric <> 19 OR (r1 ->> 'admin_hours')::numeric <> 9 THEN
    RAISE EXCEPTION 'FAIL 7: practica 1 debia cliente 19 / admin 9 (funcion 0, 2 y 3), fue %/%', r1 ->> 'client_hours', r1 ->> 'admin_hours';
  END IF;

  -- Practica que no resuelve -> practica_code NULL (la UI la rotula "Sin practica"): cliente 5.
  SELECT x INTO rn FROM jsonb_array_elements(v -> 'hours_by_practice') x WHERE x -> 'practica_code' = 'null'::jsonb;
  IF rn IS NULL OR (rn ->> 'client_hours')::numeric <> 5 OR (rn ->> 'admin_hours')::numeric <> 0 THEN
    RAISE EXCEPTION 'FAIL 7: la fila sin practica debia cliente 5 / admin 0, fue %', rn;
  END IF;
  IF jsonb_array_length(v -> 'hours_by_practice') <> 2 THEN
    RAISE EXCEPTION 'FAIL 7: SA debia tener exactamente 2 filas (practica 1 y sin practica), tuvo %', v -> 'hours_by_practice';
  END IF;

  -- Fuera del rango no entra nada: una semana sin horas.
  v := public.hours_tracking_overview(pg_temp.w(-8), pg_temp.w(-7) + 6, 'f1125242-0000-4000-8000-00000000000a');
  IF jsonb_array_length(v -> 'hours_by_practice') <> 0 THEN
    RAISE EXCEPTION 'FAIL 7: un rango sin horas debia devolver 0 filas';
  END IF;
  RAISE NOTICE 'OK 7: cliente (funcion 1) vs administrativas (funcion 0, 2 y 3); pendientes, rechazadas, pronostico y funcion NULL excluidos; aprobada de semana reabierta cuenta; practica desconocida -> NULL';
END $$;

-- ── 8. Lineas de aprobacion ──────────────────────────────────────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  -- SA: aprobadas L03,L04,L05,L09,L14,L15,L17,L18,L22,L23 = 10; rechazadas L02 = 1; pendientes L01,L08,L10..L13,L16,L20,L21,L24 = 10.
  -- La semana reabierta de s2 aporta SOLO su linea aprobada (L05): L06 (pend) y L07 (rech) no cuentan. L19 es de SB.
  IF (v #>> '{approvals,lines,approved}')::int <> 10 OR (v #>> '{approvals,lines,rejected}')::int <> 1
     OR (v #>> '{approvals,lines,pending}')::int <> 10 THEN
    RAISE EXCEPTION 'FAIL 8: lineas de SA debian 10/1/10, fueron %', v #> '{approvals,lines}';
  END IF;

  -- Reenviar la semana reabierta restituye sus hermanas: pendientes 11, rechazadas 2.
  UPDATE public.timesheet_periods SET submitted_at = pg_temp.sent(-3) WHERE period_id = 'b1125242-0000-4000-8000-000000000203';
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  IF (v #>> '{approvals,lines,approved}')::int <> 10 OR (v #>> '{approvals,lines,rejected}')::int <> 2
     OR (v #>> '{approvals,lines,pending}')::int <> 11 THEN
    RAISE EXCEPTION 'FAIL 8: tras reenviar debian 10/2/11, fueron %', v #> '{approvals,lines}';
  END IF;
  -- y la semana de s2 sigue debiendose, ahora como rechazada (enviada con la linea rechazada L07), no como no enviada.
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{submission,people}') x
                  WHERE x ->> 'staff_id' = pg_temp.st(2)::text
                    AND x #>> '{weeks,0,week_start}' = pg_temp.w(-3)::text AND x #>> '{weeks,0,kind}' = 'rejected') THEN
    RAISE EXCEPTION 'FAIL 8: tras reenviar, la semana de s2 debia pasar a rejected';
  END IF;
  -- Vuelve a reabrirla para los chequeos siguientes.
  UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = 'b1125242-0000-4000-8000-000000000203';
  RAISE NOTICE 'OK 8: conteo por estado; semana reabierta aporta solo su linea aprobada; reenviar restituye pendientes y rechazadas';
END $$;

-- ── 9. Aprobador responsable ─────────────────────────────────────────────────────────────
DO $$
DECLARE v jsonb; a jsonb; n int;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000a');
  a := v #> '{approvals,by_approver}';
  IF jsonb_array_length(a) <> 3 THEN RAISE EXCEPTION 'FAIL 9: debia haber 3 filas (m1, p1, sin responsable), hubo %', a; END IF;

  -- m1 (gerente elegible de E_CLI_A y aprobador de E_ADM_A): 7 lineas, 4 usuarios, 7 boletas, la mas antigua W-4 + 2 dias.
  IF (a -> 0) ->> 'approver_staff_id' <> pg_temp.st(12)::text OR ((a -> 0) ->> 'pending_lines')::int <> 7
     OR ((a -> 0) ->> 'distinct_users')::int <> 4 OR ((a -> 0) ->> 'weekly_timesheets')::int <> 7
     OR (a -> 0) ->> 'oldest_pending_since' <> (pg_temp.w(-4) + 2)::text THEN
    RAISE EXCEPTION 'FAIL 9: fila de m1 inesperada: %', a -> 0;
  END IF;
  -- La linea de la semana reabierta (L06) no entra a la cola: es pendiente de una boleta que no esta enviada.

  -- Orden de la cola: pendientes DESC -> m1 (7), "sin responsable" (2), p1 (1).
  -- p1: el gerente de E_CLI_A2 no es elegible (assistant) -> cae al socio elegible. 1 linea.
  IF (a -> 2) ->> 'approver_staff_id' <> pg_temp.st(14)::text OR ((a -> 2) ->> 'pending_lines')::int <> 1
     OR ((a -> 2) ->> 'distinct_users')::int <> 1 OR ((a -> 2) ->> 'weekly_timesheets')::int <> 1
     OR (a -> 2) ->> 'oldest_pending_since' <> (pg_temp.w(-4) + 2)::text THEN
    RAISE EXCEPTION 'FAIL 9: fila del socio de respaldo inesperada: %', a -> 2;
  END IF;
  IF (a -> 2) ->> 'approver_name' IS NULL THEN RAISE EXCEPTION 'FAIL 9: el aprobador debia traer nombre'; END IF;

  -- Administrativo sin aprobador elegible -> sin responsable (approver_staff_id NULL): L21 (sin gerente ni socio) y L24 (no-Cliente con
  -- gerente inelegible y socio ELEGIBLE p1: el socio NO es respaldo fuera de Cliente, la linea NO se le atribuye).
  IF (a -> 1) -> 'approver_staff_id' <> 'null'::jsonb OR ((a -> 1) ->> 'pending_lines')::int <> 2
     OR (a -> 1) ->> 'oldest_pending_since' <> (pg_temp.w(-3) + 2)::text THEN
    RAISE EXCEPTION 'FAIL 9: fila "sin responsable" inesperada: %', a -> 1;
  END IF;

  -- La suma de la cola coincide con las lineas pendientes de boletas enviadas (10 con L06 fuera).
  SELECT sum((x ->> 'pending_lines')::int) INTO n FROM jsonb_array_elements(a) x;
  IF n <> 10 THEN RAISE EXCEPTION 'FAIL 9: la cola por aprobador debia sumar 10, sumo %', n; END IF;
  RAISE NOTICE 'OK 9: aprobador por encargo con respaldo al socio elegible (solo Cliente) y "sin responsable" (incl. no-Cliente con gerente inelegible y socio elegible); usuarios/boletas/lineas distintos y fecha mas antigua';
END $$;

-- ── 10. Filtro de sociedad ───────────────────────────────────────────────────────────────
DO $$
DECLARE v jsonb; r1 jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));

  -- SB: el envio se filtra por la sociedad de la PERSONA (solo s6); horas y lineas por la del ENCARGO (E_CLI_B).
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), 'f1125242-0000-4000-8000-00000000000b');
  IF (v #>> '{submission,summary,tracked_people}')::int <> 1 OR (v #>> '{submission,summary,with_owed_weeks}')::int <> 1
     OR (v #>> '{submission,summary,up_to_date}')::int <> 0 OR jsonb_array_length(v #> '{submission,people}') <> 1
     OR (v #>> '{submission,people,0,staff_id}') <> pg_temp.st(6)::text OR (v #>> '{submission,people,0,owed_count}')::int <> 4 THEN
    RAISE EXCEPTION 'FAIL 10: envio de SB debia ser solo s6 con 4 semanas, fue %', v #> '{submission}';
  END IF;
  -- sH es de SA pero cargo 8 h en un encargo de SB: se atribuyen a SB (practica 1, cliente 8), no a SA.
  SELECT x INTO r1 FROM jsonb_array_elements(v -> 'hours_by_practice') x WHERE (x ->> 'practica_code')::int = 1;
  IF jsonb_array_length(v -> 'hours_by_practice') <> 1 OR (r1 ->> 'client_hours')::numeric <> 8 OR (r1 ->> 'admin_hours')::numeric <> 0 THEN
    RAISE EXCEPTION 'FAIL 10: horas de SB debian cliente 8, fueron %', v -> 'hours_by_practice';
  END IF;
  IF (v #>> '{approvals,lines,approved}')::int <> 1 OR (v #>> '{approvals,lines,rejected}')::int <> 0
     OR (v #>> '{approvals,lines,pending}')::int <> 0 THEN
    RAISE EXCEPTION 'FAIL 10: lineas de SB debian 1/0/0, fueron %', v #> '{approvals,lines}';
  END IF;
  IF v #>> '{meta,society_id}' <> 'f1125242-0000-4000-8000-00000000000b' THEN
    RAISE EXCEPTION 'FAIL 10: meta.society_id debia ser SB';
  END IF;

  -- NULL = toda la firma: incluye ambas sociedades de la fixture (el resto de la base puede aportar mas).
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), NULL);
  IF (v #>> '{submission,summary,tracked_people}')::int < 7 OR (v #>> '{submission,summary,with_owed_weeks}')::int < 5 THEN
    RAISE EXCEPTION 'FAIL 10: la firma debia incluir al menos 7 personas y 5 con deuda, fue %', v #> '{submission,summary}';
  END IF;
  IF (v #>> '{approvals,lines,approved}')::int < 9 THEN
    RAISE EXCEPTION 'FAIL 10: la firma debia incluir las 9 aprobadas de SA y SB, fue %', v #> '{approvals,lines}';
  END IF;
  IF v #> '{meta,society_id}' <> 'null'::jsonb THEN RAISE EXCEPTION 'FAIL 10: meta.society_id debia ser null para toda la firma'; END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{meta,societies}') s WHERE s ->> 'name' = 'Sociedad A 1125242')
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{meta,societies}') s WHERE s ->> 'name' = 'Sociedad B 1125242') THEN
    RAISE EXCEPTION 'FAIL 10: meta.societies debia listar las sociedades activas';
  END IF;
  RAISE NOTICE 'OK 10: envio por sociedad de la persona; horas y lineas por la del encargo; NULL = toda la firma';
END $$;

-- ── 11. meta.default_society_id: la sociedad de la ficha de quien llama ──────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(7));  -- s7 (hr_analyst) es de SA
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), NULL);
  IF v #>> '{meta,default_society_id}' <> 'f1125242-0000-4000-8000-00000000000a' THEN
    RAISE EXCEPTION 'FAIL 11: default_society_id debia ser SA, fue %', v #>> '{meta,default_society_id}';
  END IF;
  PERFORM pg_temp.impersonate(pg_temp.u(21));  -- sin ficha
  v := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), NULL);
  IF v #> '{meta,default_society_id}' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'FAIL 11: sin ficha default_society_id debia ser null';
  END IF;
  RAISE NOTICE 'OK 11: default_society_id = sociedad de la ficha de quien llama (null sin ficha)';
END $$;

-- ── 12. El payload no expone datos personales ni importes ────────────────────────────────
DO $$
DECLARE v_text text;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(21));
  v_text := public.hours_tracking_overview(pg_temp.p_start(), pg_temp.p_end(), NULL)::text;
  IF v_text ILIKE '%ruizmier.com%' OR v_text ILIKE '%auth_user_id%' OR v_text ILIKE '%id_number%'
     OR v_text ILIKE '%rate_%' OR v_text ILIKE '%amount%' THEN
    RAISE EXCEPTION 'FAIL 12: el payload no debe exponer email, documento, tarifas ni importes';
  END IF;
  RAISE NOTICE 'OK 12: el payload no contiene email, documento, auth_user_id, tarifas ni importes';
END $$;

RESET ROLE;

DO $$
BEGIN
  RAISE NOTICE 'HOURS TRACKING OVERVIEW RPC: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
