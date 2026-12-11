-- BUG 0923-209 — Solicitar la reversión de boletas de horas aprobadas.
-- (20260929160000_0923-209_timesheet_reversal_requests.sql: tabla
--  timesheet_reversal_requests + request_timesheet_reversal/execute_timesheet_reversal/
--  reject_timesheet_reversal + 3 tipos de notificación approval.reversal_*.)
--
-- Corre desde supabase/tests/local/run-rls-tests.sh, después del set consolidado, el
-- catálogo RBAC y las migraciones de notificaciones. Transacción única, SIEMPRE hace
-- ROLLBACK. Salida de éxito: una NOTICE por chequeo, terminando en
-- "0923-209 REVERSAL: ALL CHECKS PASSED (rolled back)".
--
-- Por qué la mayoría de los pasos NO usan `SET LOCAL ROLE authenticated`: las 3 RPC son
-- SECURITY DEFINER y auth.uid() lee el GUC request.jwt.claims directo (00-shim-auth.sql),
-- sin depender del rol de Postgres — y el owner de la sesión (quien aplicó las migraciones)
-- tiene privilegio EXECUTE implícito sobre sus propias funciones pese al REVOKE de la
-- migración. Sólo el chequeo 10 (RLS de la tabla) necesita el rol `authenticated` de
-- verdad, porque RLS se salta para el owner — por eso va al final.
--
-- Fixture world (ids con prefijo 0923209):
--   S_ADMIN    admin                          — ejecuta y rechaza
--   S_MGR      manager, manager_id de E1      — aprueba/solicita por el camino encargo
--   S_OMGR     manager, SIN relación con E1/E2 — negativo de autorización (check 2)
--   S_OWNER    assistant                       — dueño de PA/PB/PC/PD, solicita alcance semana
--   S_PARTNER  partner                         — dueño de PE, sólo para el check 12
--   E1/E2      encargos, ambos manager_id = S_MGR
--   PA  2 líneas aprobadas (E1, E2)             — checks 2, 4, 5, 6, 9, 10, 11
--   PB  1 línea aprobada (E1), semana MUY pasada — check 3 (alcance semana, sin ventana)
--   PC  1 línea aprobada (E1)                   — check 7 (cascada)
--   PD  1 línea aprobada (E1)                   — check 8 (rechazo)
--   PE  1 línea aprobada (E1), dueño S_PARTNER  — checks 12 (unsubmit_timesheet_safe intacto),
--                                                  15 (rol partner recibe reversal_rejected)
--   PF  1 línea aprobada (E1), YA en Draft       — check 16 (encargo rechaza período no enviado)
--       (submitted_at NULL desde el fixture -- simula un unsubmit parcial que dejó una línea
--       approved suelta, sin necesidad de reproducir unsubmit_timesheet_safe paso a paso)
--   PG  2 líneas aprobadas (E1, E2)              — check 17 (cascada: ejecutar encargo cierra
--                                                  en cascada la solicitud semana pendiente)
--   PH  1 línea aprobada (E1)                    — check 18 (revertir encargo DIRECTO cierra
--                                                  en cascada una solicitud de encargo pendiente
--                                                  sobre el MISMO destino)
--   PJ  1 línea aprobada (E1)                    — check 20 (revertir SEMANA directo cierra en
--                                                  cascada una solicitud SEMANA pendiente)

BEGIN;

-- ── Fixtures (as owner; SECURITY DEFINER RPCs escalan igual, RLS no aplica al owner) ──

INSERT INTO public.practicas (practica_id, name, code, abbreviation)
VALUES ('5e923209-0000-4000-8000-000000000001', '0923-209 Test Practice', 9, 'REV')
ON CONFLICT (practica_id) DO NOTHING;

INSERT INTO public.society (society_id, name)
VALUES ('50c92320-9000-4000-8000-000000000001', '0923-209 Test Society')
ON CONFLICT (society_id) DO NOTHING;

INSERT INTO public.clients (client_id, client_legal_name, tax_id)
VALUES ('c1923209-0000-4000-8000-000000000001', '0923-209 Test Client', '0923209-TAX-001');

INSERT INTO auth.users (id) VALUES
  ('a0923209-0000-4000-8000-000000000001'), -- admin
  ('a0923209-0000-4000-8000-000000000002'), -- manager (E1)
  ('a0923209-0000-4000-8000-000000000003'), -- manager (unrelated)
  ('a0923209-0000-4000-8000-000000000004'), -- owner (assistant)
  ('a0923209-0000-4000-8000-000000000005'); -- partner (check 12)

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0923209-0000-4000-8000-000000000001', 'admin',   'admin'),
  ('a0923209-0000-4000-8000-000000000002', 'manager', 'manager'),
  ('a0923209-0000-4000-8000-000000000003', 'manager', 'manager'),
  ('a0923209-0000-4000-8000-000000000004', 'staff',   'assistant'),
  ('a0923209-0000-4000-8000-000000000005', 'partner', 'partner');

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, practica_id, society_id) VALUES
  ('50923209-0000-4000-8000-000000000001', 'a0923209-0000-4000-8000-000000000001', 'Admin',   'Rev', '5e923209-0000-4000-8000-000000000001', '50c92320-9000-4000-8000-000000000001'),
  ('50923209-0000-4000-8000-000000000002', 'a0923209-0000-4000-8000-000000000002', 'Manager', 'Rev', '5e923209-0000-4000-8000-000000000001', '50c92320-9000-4000-8000-000000000001'),
  ('50923209-0000-4000-8000-000000000003', 'a0923209-0000-4000-8000-000000000003', 'Other',   'Mgr', '5e923209-0000-4000-8000-000000000001', '50c92320-9000-4000-8000-000000000001'),
  ('50923209-0000-4000-8000-000000000004', 'a0923209-0000-4000-8000-000000000004', 'Owner',   'Rev', '5e923209-0000-4000-8000-000000000001', '50c92320-9000-4000-8000-000000000001'),
  ('50923209-0000-4000-8000-000000000005', 'a0923209-0000-4000-8000-000000000005', 'Partner', 'Rev', '5e923209-0000-4000-8000-000000000001', '50c92320-9000-4000-8000-000000000001');

INSERT INTO public.engagements (engagement_id, client_id, engagement_name, manager_id, fecha_cierre, work_order_required, society_id) VALUES
  ('e0923209-0000-4000-8000-000000000001', 'c1923209-0000-4000-8000-000000000001', '0923-209 E1', '50923209-0000-4000-8000-000000000002', '2027-12-31', false, '50c92320-9000-4000-8000-000000000001'),
  ('e0923209-0000-4000-8000-000000000002', 'c1923209-0000-4000-8000-000000000001', '0923-209 E2', '50923209-0000-4000-8000-000000000002', '2027-12-31', false, '50c92320-9000-4000-8000-000000000001');

INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id)
VALUES ('ac923209-0000-4000-8000-000000000001', 'REV-A1', '0923-209 Test Activity', '5e923209-0000-4000-8000-000000000001');

INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at, is_period_locked) VALUES
  ('b0923209-0000-4000-8000-000000000001', '50923209-0000-4000-8000-000000000004', '2021-01-04', 1, 2021, now(), false), -- PA
  ('b0923209-0000-4000-8000-000000000002', '50923209-0000-4000-8000-000000000004', '2020-01-06', 2, 2020, now(), false), -- PB
  ('b0923209-0000-4000-8000-000000000003', '50923209-0000-4000-8000-000000000004', '2020-02-03', 6, 2020, now(), false), -- PC
  ('b0923209-0000-4000-8000-000000000004', '50923209-0000-4000-8000-000000000004', '2020-03-02', 10, 2020, now(), false), -- PD
  ('b0923209-0000-4000-8000-000000000005', '50923209-0000-4000-8000-000000000005', '2020-04-06', 15, 2020, now(), false), -- PE
  ('b0923209-0000-4000-8000-000000000006', '50923209-0000-4000-8000-000000000004', '2020-05-04', 19, 2020, NULL, false), -- PF (ya Draft)
  ('b0923209-0000-4000-8000-000000000007', '50923209-0000-4000-8000-000000000004', '2020-06-01', 23, 2020, now(), false), -- PG
  ('b0923209-0000-4000-8000-000000000008', '50923209-0000-4000-8000-000000000004', '2020-07-06', 28, 2020, now(), false); -- PH

INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_by, approved_at) VALUES
  ('1a923209-0000-4000-8000-000000000001', 'b0923209-0000-4000-8000-000000000001', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PA/E1
  ('1a923209-0000-4000-8000-000000000002', 'b0923209-0000-4000-8000-000000000001', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PA/E2
  ('1a923209-0000-4000-8000-000000000003', 'b0923209-0000-4000-8000-000000000002', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PB/E1
  ('1a923209-0000-4000-8000-000000000004', 'b0923209-0000-4000-8000-000000000003', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PC/E1
  ('1a923209-0000-4000-8000-000000000005', 'b0923209-0000-4000-8000-000000000004', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PD/E1
  ('1a923209-0000-4000-8000-000000000006', 'b0923209-0000-4000-8000-000000000005', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PE/E1
  ('1a923209-0000-4000-8000-000000000007', 'b0923209-0000-4000-8000-000000000006', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PF/E1
  ('1a923209-0000-4000-8000-000000000008', 'b0923209-0000-4000-8000-000000000007', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PG/E1
  ('1a923209-0000-4000-8000-000000000009', 'b0923209-0000-4000-8000-000000000007', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PG/E2
  ('1a923209-0000-4000-8000-000000000010', 'b0923209-0000-4000-8000-000000000008', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()); -- PH/E1

-- Check 20 (review iteración 10, hallazgo #1): PJ es un período enviado y 100% aprobado, dueño
-- S_OWNER, para pedir SEMANA y luego revertir la semana DIRECTO (sin p_request_id).
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at, is_period_locked) VALUES
  ('b0923209-0000-4000-8000-000000000010', '50923209-0000-4000-8000-000000000004', '2020-09-07', 37, 2020, now(), false); -- PJ

INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_by, approved_at) VALUES
  ('1a923209-0000-4000-8000-000000000012', 'b0923209-0000-4000-8000-000000000010', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()); -- PJ/E1

-- ── Reversión por fila (docs/plan-reversion-por-fila-consolidado.md), checks 21-31 ──
--   A2  segunda actividad, para dos filas del mismo encargo.
--   PK  dueño S_OWNER: E1/A1, E1/A2, E2/A1 aprobadas — exclusión, aislamiento, ejecución.
--   PL  dueño S_OWNER: E1/A1 aprobada — semana pendiente bloquea fila; semana directa cierra fila.
--   PM  dueño S_MGR (rol manager): E2/A1 aprobada — el aviso line_rejected llega a un gerente.
--   PN  dueño S_OWNER: E1/A1, E1/A2 aprobadas — D11 (ejecutar fila con la semana en borrador).
INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id)
VALUES ('ac923209-0000-4000-8000-000000000002', 'REV-A2', '0923-209 Test Activity 2', '5e923209-0000-4000-8000-000000000001');

INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at, is_period_locked) VALUES
  ('b0923209-0000-4000-8000-000000000011', '50923209-0000-4000-8000-000000000004', '2020-10-05', 41, 2020, now(), false), -- PK
  ('b0923209-0000-4000-8000-000000000012', '50923209-0000-4000-8000-000000000004', '2020-11-02', 45, 2020, now(), false), -- PL
  ('b0923209-0000-4000-8000-000000000013', '50923209-0000-4000-8000-000000000002', '2020-12-07', 50, 2020, now(), false), -- PM
  ('b0923209-0000-4000-8000-000000000014', '50923209-0000-4000-8000-000000000004', '2021-02-01', 5, 2021, now(), false);  -- PN

INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_by, approved_at) VALUES
  ('1a923209-0000-4000-8000-000000000021', 'b0923209-0000-4000-8000-000000000011', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PK/E1/A1
  ('1a923209-0000-4000-8000-000000000022', 'b0923209-0000-4000-8000-000000000011', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000002', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PK/E1/A2
  ('1a923209-0000-4000-8000-000000000023', 'b0923209-0000-4000-8000-000000000011', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PK/E2/A1
  ('1a923209-0000-4000-8000-000000000024', 'b0923209-0000-4000-8000-000000000012', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PL/E1/A1
  ('1a923209-0000-4000-8000-000000000025', 'b0923209-0000-4000-8000-000000000013', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000003', now()), -- PM/E2/A1
  ('1a923209-0000-4000-8000-000000000026', 'b0923209-0000-4000-8000-000000000014', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()), -- PN/E1/A1
  ('1a923209-0000-4000-8000-000000000027', 'b0923209-0000-4000-8000-000000000014', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000002', 'approved', '50923209-0000-4000-8000-000000000002', now()); -- PN/E1/A2

-- ── Impersonation helper (temp; se va con la sesión) ──────────────────
CREATE FUNCTION pg_temp.impersonate(p_sub text) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config(
    'request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated')::text,
    true
  )
$$;

DO $$
DECLARE
  denied   boolean;
  errmsg   text;
  v_r1     uuid; -- request de MGR sobre PA/E1 (checks 4,5,6,11)
  v_r3     uuid; -- request de MGR sobre PC/E1 (check 7, cascada)
  v_r2     uuid; -- request de OWNER sobre PD, semana (check 8)
  v_r4     uuid; -- request de PARTNER sobre PE, semana (check 15)
  v_r5     uuid; -- request de MGR sobre PG/E1, encargo (check 17, cascada inversa)
  v_r6     uuid; -- request de OWNER sobre PG, semana (check 17, cascada inversa)
  v_r7     uuid; -- request de MGR sobre PH/E1, encargo (check 18, cascada mismo destino)
  v_r8     uuid; -- request de OWNER sobre PJ, semana (check 20, cascada de reversión directa)
  v_result uuid;
  v_status text;
  v_notes  text;
  n        int;
BEGIN
  -- ── Check 1: un manager (no admin) no puede ejecutar → REVERSAL_NOT_ADMIN ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000002');
  denied := false;
  BEGIN
    PERFORM public.execute_timesheet_reversal(
      'b0923209-0000-4000-8000-000000000001', 'engagement',
      'e0923209-0000-4000-8000-000000000001', 'reason', NULL);
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_NOT_ADMIN' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 1: un manager no-admin no fue rechazado con REVERSAL_NOT_ADMIN (denied=%, err=%)', denied, errmsg;
  END IF;
  RAISE NOTICE 'PASS — check 1: un manager no-admin no puede ejecutar (REVERSAL_NOT_ADMIN)';

  -- ── Check 2: un aprobador SIN relación con el encargo no puede solicitar ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000003');
  denied := false;
  BEGIN
    PERFORM public.request_timesheet_reversal(
      'b0923209-0000-4000-8000-000000000001', 'engagement',
      'e0923209-0000-4000-8000-000000000001', 'reason');
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_NOT_AUTHORIZED' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 2: aprobador sin relación con el encargo no fue rechazado con REVERSAL_NOT_AUTHORIZED (denied=%, err=%)', denied, errmsg;
  END IF;
  RAISE NOTICE 'PASS — check 2: un aprobador que no es manager_id/partner_id del encargo no puede solicitar';

  -- ── Check 5: solicitud abierta bloquea una segunda sobre el mismo destino ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000002');
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000001', 'engagement',
    'e0923209-0000-4000-8000-000000000001', 'motivo de solicitud') INTO v_r1;
  IF v_r1 IS NULL THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 5: la solicitud inicial no devolvió request_id';
  END IF;

  denied := false;
  BEGIN
    PERFORM public.request_timesheet_reversal(
      'b0923209-0000-4000-8000-000000000001', 'engagement',
      'e0923209-0000-4000-8000-000000000001', 'segunda solicitud');
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_ALREADY_REQUESTED' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 5: la segunda solicitud sobre el mismo destino no fue rechazada con REVERSAL_ALREADY_REQUESTED (denied=%, err=%)', denied, errmsg;
  END IF;
  RAISE NOTICE 'PASS — check 5: una segunda solicitud abierta sobre el mismo destino da REVERSAL_ALREADY_REQUESTED';

  -- ── Check 4: alcance ENCARGO -- el período no se toca, el otro encargo sigue aprobado ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001');
  SELECT public.execute_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000001', 'engagement',
    'e0923209-0000-4000-8000-000000000001', 'ejecuta encargo', v_r1) INTO v_result;
  IF v_result <> v_r1 THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 4: execute con p_request_id devolvió % en vez de %', v_result, v_r1;
  END IF;

  PERFORM 1 FROM public.timesheet_periods
   WHERE period_id = 'b0923209-0000-4000-8000-000000000001' AND submitted_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 4: submitted_at de PA se tocó en alcance encargo';
  END IF;

  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000001' AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 4: la línea del encargo objetivo (E1) no quedó pending';
  END IF;

  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000002' AND status = 'approved';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 4: la línea de OTRO encargo (E2) del mismo período dejó de estar approved (no-vacuidad)';
  END IF;
  RAISE NOTICE 'PASS — check 4: alcance encargo no toca el período y no afecta a otros encargos de la misma semana';

  -- ── Check 6: ejecutar dos veces la misma solicitud → REVERSAL_NOT_PENDING ──
  denied := false;
  BEGIN
    PERFORM public.execute_timesheet_reversal(
      'b0923209-0000-4000-8000-000000000001', 'engagement',
      'e0923209-0000-4000-8000-000000000001', 'segunda ejecución', v_r1);
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_NOT_PENDING' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 6: ejecutar dos veces la misma solicitud no dio REVERSAL_NOT_PENDING (denied=%, err=%)', denied, errmsg;
  END IF;
  RAISE NOTICE 'PASS — check 6: ejecutar dos veces la misma solicitud da REVERSAL_NOT_PENDING';

  -- ── Check 9: reversión DIRECTA del admin (sin solicitud previa) queda como bitácora ──
  SELECT public.execute_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000001', 'engagement',
    'e0923209-0000-4000-8000-000000000002', 'reversión directa', NULL) INTO v_result;

  PERFORM 1 FROM public.timesheet_reversal_requests
   WHERE request_id = v_result AND is_direct = true AND status = 'executed'
     AND requested_by = '50923209-0000-4000-8000-000000000001';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 9: la reversión directa no dejó una fila is_direct=true/executed a nombre del admin';
  END IF;

  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000002' AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 9: la reversión directa no dejó la línea de E2 en pending';
  END IF;
  RAISE NOTICE 'PASS — check 9: la reversión directa del admin (sin solicitud) deja fila is_direct=true/executed';

  -- ── Check 13 (review iteración 1, hallazgo #5): reintentar un alcance ENCARGO que ya no
  -- tiene líneas approved (PA/E1 ya quedó pending en el check 4) no debe marcarse executed
  -- sin haber revertido nada ──
  denied := false;
  BEGIN
    PERFORM public.execute_timesheet_reversal(
      'b0923209-0000-4000-8000-000000000001', 'engagement',
      'e0923209-0000-4000-8000-000000000001', 'reintento sin nada que revertir', NULL);
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_NOTHING_APPROVED' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 13: revertir un encargo sin líneas approved no dio REVERSAL_NOTHING_APPROVED (denied=%, err=%)', denied, errmsg;
  END IF;
  RAISE NOTICE 'PASS — check 13: ejecutar alcance encargo sin líneas approved (ya revertidas) da REVERSAL_NOTHING_APPROVED en vez de marcar executed';

  -- ── Check 3: alcance SEMANA sobre una semana MUY pasada -- sin ventana ──
  SELECT public.execute_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000002', 'week', NULL, 'ejecuta semana pasada', NULL) INTO v_result;

  PERFORM 1 FROM public.timesheet_periods
   WHERE period_id = 'b0923209-0000-4000-8000-000000000002' AND submitted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 3: submitted_at de PB no quedó NULL tras la reversión de semana';
  END IF;

  SELECT count(*) INTO n FROM public.timesheet_line_approvals
   WHERE period_id = 'b0923209-0000-4000-8000-000000000002' AND status = 'approved';
  IF n <> 0 THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 3: quedaron % líneas approved en PB tras la reversión de semana', n;
  END IF;
  RAISE NOTICE 'PASS — check 3: admin ejecuta alcance semana sobre una semana pasada sin APPROVED_WEEK_RECALL_WINDOW_CLOSED';

  -- ── Check 14 (review iteración 1, hallazgo #5): reintentar un alcance SEMANA sobre un
  -- período que ya volvió a Draft (PB, recién revertido en el check 3) no debe marcarse
  -- executed sin haber revertido nada ──
  denied := false;
  BEGIN
    PERFORM public.execute_timesheet_reversal(
      'b0923209-0000-4000-8000-000000000002', 'week', NULL, 'reintento semana ya draft', NULL);
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_NOT_SUBMITTED' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 14: revertir una semana ya en Draft no dio REVERSAL_NOT_SUBMITTED (denied=%, err=%)', denied, errmsg;
  END IF;
  RAISE NOTICE 'PASS — check 14: ejecutar alcance semana sobre un período ya en Draft da REVERSAL_NOT_SUBMITTED en vez de marcar executed';

  -- ── Check 7: ejecución de alcance SEMANA cierra en cascada las solicitudes de encargo pending del período ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000002');
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000003', 'engagement',
    'e0923209-0000-4000-8000-000000000001', 'solicitud sobre PC') INTO v_r3;

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001');
  PERFORM public.execute_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000003', 'week', NULL, 'ejecuta semana PC', NULL);

  SELECT status, resolution_notes INTO v_status, v_notes
    FROM public.timesheet_reversal_requests WHERE request_id = v_r3;
  IF v_status <> 'executed' OR v_notes <> 'ejecuta semana PC' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 7: la solicitud de encargo pending de PC no cerró en cascada (status=%, notes=%)', v_status, v_notes;
  END IF;
  RAISE NOTICE 'PASS — check 7: ejecutar alcance semana cierra en cascada las solicitudes de encargo pending del mismo período';

  -- ── Check 8: rechazo -- notas obligatorias, no toca línea ni período ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000004');
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000004', 'week', NULL, 'solicitud del dueño') INTO v_r2;

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001');
  denied := false;
  BEGIN
    PERFORM public.reject_timesheet_reversal(v_r2, '');
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_REJECT_NOTES_REQUIRED' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 8: rechazar sin notas no dio REVERSAL_REJECT_NOTES_REQUIRED (denied=%, err=%)', denied, errmsg;
  END IF;

  PERFORM public.reject_timesheet_reversal(v_r2, 'no corresponde revertir');

  SELECT status INTO v_status FROM public.timesheet_reversal_requests WHERE request_id = v_r2;
  IF v_status <> 'rejected' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 8: la solicitud rechazada no quedó en status=rejected (got %)', v_status;
  END IF;

  PERFORM 1 FROM public.timesheet_reversal_requests
   WHERE request_id = v_r2
     AND resolved_by = '50923209-0000-4000-8000-000000000001'
     AND resolved_at IS NOT NULL
     AND resolution_notes = 'no corresponde revertir';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 8: el rechazo no dejó resolved_by/resolved_at/resolution_notes correctos';
  END IF;

  PERFORM 1 FROM public.timesheet_periods
   WHERE period_id = 'b0923209-0000-4000-8000-000000000004' AND submitted_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 8: rechazar una solicitud tocó submitted_at de PD';
  END IF;

  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000005' AND status = 'approved';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 8: rechazar una solicitud alteró la línea de PD/E1';
  END IF;
  RAISE NOTICE 'PASS — check 8: rechazar exige notas y no toca ninguna línea ni el período';

  -- ── Check 11: notificaciones creadas -- admin al solicitar, gerente al ejecutar, ──
  -- solicitante al rechazar -- y ninguna fila en la cola de correo (email_enabled=false) ──
  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000001'
     AND type_key = 'approval.reversal_requested'
     AND entity_id = v_r1::text;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 11: el admin no recibió approval.reversal_requested por la solicitud de MGR sobre PA/E1';
  END IF;

  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000002'
     AND type_key = 'approval.reversal_executed'
     AND entity_id = 'b0923209-0000-4000-8000-000000000001'
     AND payload->>'reason' = 'ejecuta encargo';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 11: el gerente de E1 no recibió approval.reversal_executed al ejecutarse la reversión de PA/E1';
  END IF;

  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000004'
     AND type_key = 'approval.reversal_rejected'
     AND entity_id = v_r2::text
     AND payload->>'scope' = 'week'; -- review iteración 12, hallazgo #2: el aviso lleva el alcance
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 11: el solicitante (dueño) no recibió approval.reversal_rejected';
  END IF;

  SELECT count(*) INTO n FROM public.notification_emails
   WHERE type_key IN ('approval.reversal_requested', 'approval.reversal_executed', 'approval.reversal_rejected');
  IF n <> 0 THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 11: se encolaron % correos para tipos email_enabled=false', n;
  END IF;
  RAISE NOTICE 'PASS — check 11: se crearon las notificaciones esperadas (admin/gerente/solicitante) y ninguna fila de cola de correo';

  -- ── Check 12: unsubmit_timesheet_safe sigue existiendo con su comportamiento intacto ──
  -- (dueño = partner, boleta totalmente aprobada, semana MUY pasada -- debe seguir
  -- exigiendo la ventana de la semana en curso, prueba de que esta migración no la tocó).
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000005');
  denied := false;
  BEGIN
    PERFORM public.unsubmit_timesheet_safe('b0923209-0000-4000-8000-000000000005');
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'APPROVED_WEEK_RECALL_WINDOW_CLOSED' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 12: unsubmit_timesheet_safe no exigió más la ventana de semana en curso (denied=%, err=%) -- ¿se tocó la función?', denied, errmsg;
  END IF;

  PERFORM 1 FROM public.timesheet_periods
   WHERE period_id = 'b0923209-0000-4000-8000-000000000005' AND submitted_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 12: el intento fallido de unsubmit igual tocó submitted_at de PE';
  END IF;
  RAISE NOTICE 'PASS — check 12: unsubmit_timesheet_safe conserva su firma, su chequeo de dueño y su ventana de semana en curso';

  -- ── Check 15 (review iteración 1, hallazgo #3): approval.reversal_rejected debe llegar
  -- también a roles que sólo tienen timesheet_approval.read (p.ej. partner) pero igual son
  -- dueños de su propia boleta y pueden solicitar alcance semana -- antes de la corrección,
  -- notification_role_types no tenía fila para 'partner' y notify_staff descartaba el aviso
  -- en silencio. PE sigue enviada/aprobada/sin bloquear porque el check 12 (unsubmit) falló. ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000005');
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000005', 'week', NULL, 'solicitud del socio') INTO v_r4;

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001');
  PERFORM public.reject_timesheet_reversal(v_r4, 'no corresponde para el socio tampoco');

  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000005'
     AND type_key = 'approval.reversal_rejected'
     AND entity_id = v_r4::text;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 15: un partner que solicitó y fue rechazado no recibió approval.reversal_rejected (¿falta su role_key en notification_role_types?)';
  END IF;
  RAISE NOTICE 'PASS — check 15: approval.reversal_rejected llega también a roles con sólo timesheet_approval.read (partner) cuando son dueños de su propia boleta';

  -- ── Check 16 (review iteración 3, hallazgo #3): rama ENCARGO rechaza un período que ya no
  -- está enviado. PF nace en Draft (submitted_at NULL) con una línea E1 todavía approved --
  -- simula lo que deja un unsubmit PARCIAL (unsubmit_timesheet_safe sólo borra las líneas
  -- approved cuando la boleta está TOTALMENTE aprobada) ──
  denied := false;
  BEGIN
    PERFORM public.execute_timesheet_reversal(
      'b0923209-0000-4000-8000-000000000006', 'engagement',
      'e0923209-0000-4000-8000-000000000001', 'reintento sobre Draft', NULL);
  EXCEPTION WHEN raise_exception THEN
    denied := true; errmsg := SQLERRM;
  END;
  IF NOT denied OR errmsg <> 'REVERSAL_NOT_SUBMITTED' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 16: revertir un encargo sobre un período ya en Draft no dio REVERSAL_NOT_SUBMITTED (denied=%, err=%)', denied, errmsg;
  END IF;

  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000007' AND status = 'approved';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 16: el intento rechazado igual tocó la línea de PF/E1';
  END IF;
  RAISE NOTICE 'PASS — check 16: la rama ENCARGO rechaza un período que ya no está enviado (REVERSAL_NOT_SUBMITTED), sin tocar sus líneas';

  -- ── Check 17 (review iteración 3, hallazgo #4): ejecutar ENCARGO cierra en cascada
  -- (rejected, con aviso real) una solicitud SEMANA pending del mismo período que ya nunca
  -- podrá ejecutarse -- PG queda con una línea pending en cuanto se resuelve el encargo, así
  -- que deja de estar totalmente aprobado ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000002'); -- MGR
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000007', 'engagement',
    'e0923209-0000-4000-8000-000000000001', 'solicitud encargo PG') INTO v_r5;

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000004'); -- OWNER
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000007', 'week', NULL, 'solicitud semana PG') INTO v_r6;

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001'); -- ADMIN
  PERFORM public.execute_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000007', 'engagement',
    'e0923209-0000-4000-8000-000000000001', 'ejecuta encargo PG', v_r5);

  SELECT status, resolution_notes INTO v_status, v_notes
    FROM public.timesheet_reversal_requests WHERE request_id = v_r6;
  IF v_status <> 'rejected' OR v_notes IS NULL OR btrim(v_notes) = '' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 17: la solicitud semana pending de PG no se cerró en cascada como rejected (status=%, notes=%)', v_status, v_notes;
  END IF;

  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000004'
     AND type_key = 'approval.reversal_rejected'
     AND entity_id = v_r6::text;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 17: el dueño (solicitante de la semana) no recibió el aviso de rechazo automático';
  END IF;

  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000008' AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 17: la línea de PG/E1 no quedó pending tras ejecutar el encargo';
  END IF;
  RAISE NOTICE 'PASS — check 17: ejecutar alcance encargo cierra en cascada (rejected, con aviso real) la solicitud semana pendiente del mismo período';

  -- ── Check 18 (review iteración 5, hallazgo #2): revertir un encargo DIRECTO (sin solicitud
  -- previa, botón "Revertir" de "Aprobadas") cierra en cascada, como executed, una solicitud
  -- de encargo pending que ya apuntaba al MISMO (período, encargo) -- sin esto quedaba pending
  -- para siempre: el próximo intento de ejecutarla encuentra 0 líneas approved y falla con
  -- REVERSAL_NOTHING_APPROVED ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000002'); -- MGR
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000008', 'engagement',
    'e0923209-0000-4000-8000-000000000001', 'solicitud encargo PH') INTO v_r7;

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001'); -- ADMIN
  PERFORM public.execute_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000008', 'engagement',
    'e0923209-0000-4000-8000-000000000001', 'revierto directo PH', NULL);

  SELECT status INTO v_status FROM public.timesheet_reversal_requests WHERE request_id = v_r7;
  IF v_status <> 'executed' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 18: la solicitud de encargo pending de PH no se cerró en cascada como executed (status=%)', v_status;
  END IF;

  PERFORM 1 FROM public.timesheet_reversal_requests
   WHERE request_id = v_r7 AND resolved_by = '50923209-0000-4000-8000-000000000001'
     AND resolved_at IS NOT NULL AND resolution_notes = 'revierto directo PH';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 18: la solicitud cerrada en cascada de PH no dejó resolved_by/resolved_at/resolution_notes de la ejecución directa';
  END IF;

  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000010' AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 18: la línea de PH/E1 no quedó pending tras la reversión directa';
  END IF;
  RAISE NOTICE 'PASS — check 18: revertir un encargo directo cierra en cascada (executed) una solicitud de encargo pendiente sobre el mismo destino';

  -- ── Check 20 (review iteración 10, hallazgo #1): revertir la SEMANA DIRECTO (sin solicitud
  -- previa) cierra en cascada, como executed, una solicitud SEMANA pending del MISMO período --
  -- sin esto quedaba en la cola del admin y al ejecutarla fallaba con REVERSAL_NOT_SUBMITTED ──
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000004'); -- OWNER
  SELECT public.request_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000010', 'week', NULL, 'solicitud semana PJ') INTO v_r8;

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001'); -- ADMIN
  PERFORM public.execute_timesheet_reversal(
    'b0923209-0000-4000-8000-000000000010', 'week', NULL, 'revierto semana directo PJ', NULL);

  SELECT status INTO v_status FROM public.timesheet_reversal_requests WHERE request_id = v_r8;
  IF v_status <> 'executed' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 20: la solicitud SEMANA pending de PJ no se cerró en cascada como executed tras la reversión directa (status=%)', v_status;
  END IF;

  PERFORM 1 FROM public.timesheet_reversal_requests
   WHERE request_id = v_r8 AND resolved_by = '50923209-0000-4000-8000-000000000001'
     AND resolved_at IS NOT NULL AND resolution_notes = 'revierto semana directo PJ';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 20: la solicitud SEMANA cerrada en cascada no dejó resolved_by/resolved_at/resolution_notes de la ejecución directa';
  END IF;
  RAISE NOTICE 'PASS — check 20: revertir la semana directo cierra en cascada (executed) una solicitud SEMANA pendiente del mismo período';
END $$;

-- ── Reversión por fila: checks 21-31 ──────────────────────────────────
-- Ejecuta p_sql (como el usuario impersonado) y exige que falle con exactamente p_expected.
CREATE FUNCTION pg_temp.expect_err(p_check text, p_sql text, p_expected text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_err text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN raise_exception THEN
    v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — %: se esperaba %, salió %', p_check, p_expected, COALESCE(v_err, 'sin error');
  END IF;
END $$;

DO $$
DECLARE
  c_owner  constant text := 'a0923209-0000-4000-8000-000000000004';
  c_mgr    constant text := 'a0923209-0000-4000-8000-000000000002';
  c_admin  constant text := 'a0923209-0000-4000-8000-000000000001';
  c_pk     constant text := 'b0923209-0000-4000-8000-000000000011';
  c_e1     constant text := 'e0923209-0000-4000-8000-000000000001';
  c_e2     constant text := 'e0923209-0000-4000-8000-000000000002';
  c_a1     constant text := 'ac923209-0000-4000-8000-000000000001';
  c_a2     constant text := 'ac923209-0000-4000-8000-000000000002';
  v_l1     uuid; -- fila PK/E1/A1
  v_l2     uuid; -- fila PK/E1/A2
  v_e2req  uuid; -- encargo PK/E2 (gerente)
  v_wk     uuid;
  v_ln     uuid;
  v_n1     uuid;
  v_n2     uuid;
  v_n3     uuid;
  v_m      uuid;
  v_status text;
  v_rec    record;
BEGIN
  -- ── Check 21: coherencia de IDs por alcance ──
  PERFORM pg_temp.impersonate(c_owner);
  PERFORM pg_temp.expect_err('check 21a (fila sin actividad)',
    format('SELECT public.request_timesheet_reversal(%L, ''line'', %L, ''m'', NULL)', c_pk, c_e1), 'REVERSAL_BAD_SCOPE');
  PERFORM pg_temp.expect_err('check 21b (semana con actividad)',
    format('SELECT public.request_timesheet_reversal(%L, ''week'', NULL, ''m'', %L)', c_pk, c_a1), 'REVERSAL_BAD_SCOPE');
  PERFORM pg_temp.expect_err('check 21c (alcance nulo)',
    format('SELECT public.request_timesheet_reversal(%L, NULL, %L, ''m'', %L)', c_pk, c_e1, c_a1), 'REVERSAL_BAD_SCOPE');
  PERFORM pg_temp.impersonate(c_mgr);
  PERFORM pg_temp.expect_err('check 21d (encargo con actividad)',
    format('SELECT public.request_timesheet_reversal(%L, ''engagement'', %L, ''m'', %L)', c_pk, c_e1, c_a1), 'REVERSAL_BAD_SCOPE');
  RAISE NOTICE 'PASS — check 21: IDs incoherentes con el alcance dan REVERSAL_BAD_SCOPE (activity_id sobrante no se ignora)';

  -- ── Check 22: sólo el dueño pide una fila; el aprobador del encargo no (D8) ──
  PERFORM pg_temp.expect_err('check 22',
    format('SELECT public.request_timesheet_reversal(%L, ''line'', %L, ''m'', %L)', c_pk, c_e1, c_a1), 'REVERSAL_NOT_AUTHORIZED');
  RAISE NOTICE 'PASS — check 22: el aprobador del encargo no puede pedir la reversión de una fila ajena';

  -- ── Check 23: el dueño pide su fila; duplicado y fila no aprobada ──
  PERFORM pg_temp.impersonate(c_owner);
  SELECT public.request_timesheet_reversal(c_pk::uuid, 'line', c_e1::uuid, 'corrijo A1', c_a1::uuid) INTO v_l1;
  SELECT scope, status INTO v_rec FROM public.timesheet_reversal_requests WHERE request_id = v_l1 AND activity_id = c_a1::uuid;
  IF v_rec.scope IS DISTINCT FROM 'line' OR v_rec.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 23: la solicitud de fila no quedó line/pending con su actividad';
  END IF;
  PERFORM pg_temp.expect_err('check 23 (duplicado)',
    format('SELECT public.request_timesheet_reversal(%L, ''line'', %L, ''otra vez'', %L)', c_pk, c_e1, c_a1), 'REVERSAL_ALREADY_REQUESTED');
  PERFORM pg_temp.expect_err('check 23 (fila inexistente)',
    format('SELECT public.request_timesheet_reversal(%L, ''line'', %L, ''m'', %L)', c_pk, c_e2, c_a2), 'REVERSAL_NOTHING_APPROVED');
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000021' AND status = 'approved';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 23: solicitar alteró la aprobación de la fila';
  END IF;
  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000001' AND type_key = 'approval.reversal_requested'
     AND entity_id = v_l1::text AND payload->>'scope' = 'line' AND payload->>'activity_id' = c_a1
     AND payload->>'week_start_date' = '2020-10-05';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 23: el admin no recibió reversal_requested de la fila con actividad y semana';
  END IF;
  RAISE NOTICE 'PASS — check 23: el dueño pide su fila (sin tocar la aprobación); duplicado y fila no aprobada se rechazan';

  -- ── Check 24: exclusión entre alcances (D3) ──
  -- Dos actividades del mismo encargo pueden coexistir.
  SELECT public.request_timesheet_reversal(c_pk::uuid, 'line', c_e1::uuid, 'corrijo A2', c_a2::uuid) INTO v_l2;
  -- Fila pendiente bloquea semana (dueño) y encargo E1 (gerente).
  PERFORM pg_temp.expect_err('check 24a (semana con fila pendiente)',
    format('SELECT public.request_timesheet_reversal(%L, ''week'', NULL, ''m'')', c_pk), 'REVERSAL_LINE_PENDING');
  PERFORM pg_temp.impersonate(c_mgr);
  PERFORM pg_temp.expect_err('check 24b (encargo con fila pendiente)',
    format('SELECT public.request_timesheet_reversal(%L, ''engagement'', %L, ''m'')', c_pk, c_e1), 'REVERSAL_LINE_PENDING');
  -- Otro encargo (E2) no está bloqueado; y su solicitud bloquea la fila de E2.
  SELECT public.request_timesheet_reversal(c_pk::uuid, 'engagement', c_e2::uuid, 'gerente pide E2') INTO v_e2req;
  PERFORM pg_temp.impersonate(c_owner);
  PERFORM pg_temp.expect_err('check 24c (fila con encargo pendiente)',
    format('SELECT public.request_timesheet_reversal(%L, ''line'', %L, ''m'', %L)', c_pk, c_e2, c_a1), 'REVERSAL_ENGAGEMENT_PENDING');
  RAISE NOTICE 'PASS — check 24: fila bloquea semana y encargo (LINE_PENDING); encargo bloquea fila (ENGAGEMENT_PENDING); filas y encargos distintos conviven';

  -- ── Check 25: reversión DIRECTA de encargo con una fila pendiente → bloqueada (D12) ──
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM pg_temp.expect_err('check 25',
    format('SELECT public.execute_timesheet_reversal(%L, ''engagement'', %L, ''directo'', NULL)', c_pk, c_e1), 'REVERSAL_LINE_PENDING');
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE period_id = c_pk::uuid AND engagement_id = c_e1::uuid AND status = 'approved'
  HAVING count(*) = 2;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 25: la reversión directa bloqueada igual tocó las líneas de E1';
  END IF;
  RAISE NOTICE 'PASS — check 25: el admin no puede revertir directo un encargo con una fila pendiente (REVERSAL_LINE_PENDING)';

  -- ── Check 26: ejecutar la fila A1 — sólo esa aprobación pasa a rejected ──
  PERFORM public.execute_timesheet_reversal(NULL, NULL, NULL, 'revertida por el admin', v_l1);
  SELECT status, review_notes, approved_by INTO v_rec FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000021';
  IF v_rec.status <> 'rejected' OR v_rec.review_notes <> 'revertida por el admin'
     OR v_rec.approved_by IS DISTINCT FROM '50923209-0000-4000-8000-000000000001'::uuid THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 26: la fila no quedó rejected con el motivo y el admin decisor (%, %, %)', v_rec.status, v_rec.review_notes, v_rec.approved_by;
  END IF;
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id IN ('1a923209-0000-4000-8000-000000000022', '1a923209-0000-4000-8000-000000000023') AND status = 'approved'
  HAVING count(*) = 2;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 26: ejecutar la fila tocó otra actividad del encargo u otro encargo';
  END IF;
  PERFORM 1 FROM public.timesheet_periods WHERE period_id = c_pk::uuid AND submitted_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 26: ejecutar la fila tocó submitted_at';
  END IF;
  SELECT status INTO v_status FROM public.timesheet_reversal_requests WHERE request_id = v_l1;
  IF v_status <> 'executed' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 26: la solicitud de A1 no quedó executed (%)', v_status;
  END IF;
  SELECT status INTO v_status FROM public.timesheet_reversal_requests WHERE request_id = v_l2;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 26: ejecutar A1 cerró la solicitud de A2 (%)', v_status;
  END IF;
  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000004' AND type_key = 'approval.line_rejected'
     AND entity_id = '1a923209-0000-4000-8000-000000000021' AND payload->>'notes' = 'revertida por el admin'
     AND payload->>'reviewer' = 'Admin Rev';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 26: el dueño no recibió approval.line_rejected con el motivo y el nombre del admin';
  END IF;
  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000002' AND type_key = 'approval.reversal_executed'
     AND entity_id = c_pk AND payload->>'scope' = 'line' AND payload->>'activity_id' = c_a1;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 26: el gerente del encargo no recibió reversal_executed de la fila';
  END IF;
  -- Reintentar la misma solicitud ya resuelta.
  PERFORM pg_temp.expect_err('check 26 (segunda ejecución)',
    format('SELECT public.execute_timesheet_reversal(NULL, NULL, NULL, ''otra'', %L)', v_l1), 'REVERSAL_NOT_PENDING');
  RAISE NOTICE 'PASS — check 26: ejecutar una fila la deja rejected (motivo + admin), conserva las demás, el envío y la otra solicitud; avisos al dueño y al gerente';

  -- ── Check 27: D11 — ejecutar una fila con la semana ya en borrador ──
  PERFORM pg_temp.impersonate(c_owner);
  SELECT public.request_timesheet_reversal('b0923209-0000-4000-8000-000000000014', 'line', c_e1::uuid, 'n1', c_a1::uuid) INTO v_n1;
  SELECT public.request_timesheet_reversal('b0923209-0000-4000-8000-000000000014', 'line', c_e1::uuid, 'n2', c_a2::uuid) INTO v_n2;
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM public.execute_timesheet_reversal(NULL, NULL, NULL, 'ejecuto n1', v_n1);
  -- Simula el "Retirar envío" parcial del dueño (conserva las aprobaciones).
  UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = 'b0923209-0000-4000-8000-000000000014';
  PERFORM public.execute_timesheet_reversal(NULL, NULL, NULL, 'ejecuto n2 en borrador', v_n2);
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000027' AND status = 'rejected';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 27: la fila B no quedó rejected al ejecutarla con la semana en borrador';
  END IF;
  -- Pedir una fila con la semana en borrador también se puede (plan-reversion-fila-en-borrador,
  -- opción A); semana y encargo siguen exigiendo el envío.
  UPDATE public.timesheet_line_approvals SET status = 'approved' WHERE approval_id = '1a923209-0000-4000-8000-000000000027';
  PERFORM pg_temp.impersonate(c_owner);
  SELECT public.request_timesheet_reversal('b0923209-0000-4000-8000-000000000014', 'line', c_e1::uuid, 'pido en borrador', c_a2::uuid) INTO v_n3;
  PERFORM 1 FROM public.timesheet_reversal_requests
   WHERE request_id = v_n3 AND scope = 'line' AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 27: el dueño no pudo pedir una fila con la semana en borrador';
  END IF;
  PERFORM pg_temp.expect_err('check 27 (semana en borrador)',
    format('SELECT public.request_timesheet_reversal(%L, ''week'', NULL, ''m'')', 'b0923209-0000-4000-8000-000000000014'), 'REVERSAL_NOT_SUBMITTED');
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM public.execute_timesheet_reversal(NULL, NULL, NULL, 'ejecuto n3 en borrador', v_n3);
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000027' AND status = 'rejected';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 27: la fila pedida en borrador no quedó rejected al ejecutarla';
  END IF;
  PERFORM pg_temp.impersonate(c_owner);
  RAISE NOTICE 'PASS — check 27: D11 — el admin ejecuta una fila con la semana en borrador; el dueño también puede pedirla en borrador, la semana no';

  -- ── Check 28: semana pendiente bloquea la fila; semana directa cierra las filas ──
  SELECT public.request_timesheet_reversal('b0923209-0000-4000-8000-000000000012', 'week', NULL, 'semana PL') INTO v_wk;
  PERFORM pg_temp.expect_err('check 28a (fila con semana pendiente)',
    format('SELECT public.request_timesheet_reversal(%L, ''line'', %L, ''m'', %L)', 'b0923209-0000-4000-8000-000000000012', c_e1, c_a1), 'REVERSAL_WEEK_PENDING');
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM public.reject_timesheet_reversal(v_wk, 'no corresponde');
  PERFORM pg_temp.impersonate(c_owner);
  SELECT public.request_timesheet_reversal('b0923209-0000-4000-8000-000000000012', 'line', c_e1::uuid, 'fila PL', c_a1::uuid) INTO v_ln;
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM public.execute_timesheet_reversal('b0923209-0000-4000-8000-000000000012', 'week', NULL, 'semana PL directa', NULL);
  SELECT status INTO v_status FROM public.timesheet_reversal_requests WHERE request_id = v_ln;
  IF v_status <> 'executed' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 28: la reversión directa de semana no cerró la fila pendiente como executed (%)', v_status;
  END IF;
  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000004' AND type_key = 'approval.reversal_rejected'
     AND entity_id = v_wk::text AND payload->>'week_start_date' = '2020-11-02';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 28: el rechazo no llevó la semana en el payload';
  END IF;
  RAISE NOTICE 'PASS — check 28: semana pendiente bloquea la fila (WEEK_PENDING); la semana directa cierra la fila como executed; el rechazo lleva la semana';

  -- ── Check 29: un dueño con rol de gerente recibe approval.line_rejected (concesión nueva) ──
  PERFORM pg_temp.impersonate(c_mgr);
  SELECT public.request_timesheet_reversal('b0923209-0000-4000-8000-000000000013', 'line', c_e2::uuid, 'mi fila', c_a1::uuid) INTO v_m;
  PERFORM pg_temp.impersonate(c_admin);
  PERFORM public.execute_timesheet_reversal(NULL, NULL, NULL, 'revierto la del gerente', v_m);
  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = '50923209-0000-4000-8000-000000000002' AND type_key = 'approval.line_rejected'
     AND entity_id = '1a923209-0000-4000-8000-000000000025';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 29: un dueño con rol manager no recibió approval.line_rejected (¿falta la concesión?)';
  END IF;
  RAISE NOTICE 'PASS — check 29: approval.line_rejected llega a un dueño con rol manager';

  -- ── Check 30: firmas — las nuevas existen, las viejas no, anon no ejecuta ──
  IF to_regprocedure('public.request_timesheet_reversal(uuid,text,uuid,text)') IS NOT NULL
     OR to_regprocedure('public.execute_timesheet_reversal(uuid,text,uuid,text,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 30: sobrevive una firma vieja (sobrecarga ambigua)';
  END IF;
  IF has_function_privilege('anon', 'public.request_timesheet_reversal(uuid,text,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.execute_timesheet_reversal(uuid,text,uuid,text,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.request_timesheet_reversal(uuid,text,uuid,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 30: permisos de ejecución incorrectos en las firmas nuevas';
  END IF;
  RAISE NOTICE 'PASS — check 30: sólo existen las firmas nuevas; anon no las ejecuta y authenticated sí';
END $$;

-- ── Check 32: flujo completo de corrección con submit_timesheet_safe real ──
--   PR  dueño S_OWNER, 16 h: lunes E1/A1 (8 h) y martes E2/A1 (8 h), ambas aprobadas.
--   Ejecutar la fila E1/A1 → retirar → reenviar SIN modificar (sigue rejected) → modificar →
--   reenviar (vuelve a pending) → aprobar. E2/A1 conserva su aprobación todo el tiempo.
INSERT INTO public.global_settings (setting_key, setting_value) VALUES ('WEEKLY_MIN', '16'), ('WEEKLY_MAX', '16')
ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;

INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at, is_period_locked) VALUES
  ('b0923209-0000-4000-8000-000000000015', '50923209-0000-4000-8000-000000000004', '2021-03-01', 9, 2021, now(), false); -- PR

INSERT INTO public.time_entries (time_id, staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast) VALUES
  ('7e923209-0000-4000-8000-000000000001', '50923209-0000-4000-8000-000000000004', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', '2021-03-01', 8, 'b0923209-0000-4000-8000-000000000015', false),
  ('7e923209-0000-4000-8000-000000000002', '50923209-0000-4000-8000-000000000004', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', '2021-03-02', 8, 'b0923209-0000-4000-8000-000000000015', false);

INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_by, approved_at) VALUES
  ('1a923209-0000-4000-8000-000000000031', 'b0923209-0000-4000-8000-000000000015', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now()),
  ('1a923209-0000-4000-8000-000000000032', 'b0923209-0000-4000-8000-000000000015', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now());

DO $$
DECLARE
  c_pr  constant uuid := 'b0923209-0000-4000-8000-000000000015';
  c_own constant uuid := '50923209-0000-4000-8000-000000000004';
  c_e   constant uuid[] := ARRAY['e0923209-0000-4000-8000-000000000001', 'e0923209-0000-4000-8000-000000000002']::uuid[];
  c_a   constant uuid[] := ARRAY['ac923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001']::uuid[];
  v_req uuid;
  v_st  text;
BEGIN
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000004');
  SELECT public.request_timesheet_reversal(c_pr, 'line', c_e[1], 'me equivoqué de día', c_a[1]) INTO v_req;
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001');
  PERFORM public.execute_timesheet_reversal(NULL, NULL, NULL, 'corrige el día', v_req);

  -- "Reversión aprobada": la fila queda rejected con is_reverted, y el aviso al dueño lleva
  -- context 'reverted' (i18next: line_rejected_reverted).
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000031' AND status = 'rejected' AND is_reverted;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: ejecutar la fila no la marcó is_reverted';
  END IF;
  PERFORM 1 FROM public.notifications
   WHERE recipient_staff_id = c_own AND type_key = 'approval.line_rejected'
     AND entity_id = '1a923209-0000-4000-8000-000000000031' AND payload->>'context' = 'reverted';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: el aviso al dueño no llevó context reverted';
  END IF;

  -- now() es constante en la transacción: el rechazo y la edición posterior quedarían con el mismo
  -- updated_at y submit_timesheet_safe exige que la edición sea POSTERIOR. Se fija la cronología
  -- sin disparar los triggers de updated_at: horas cargadas hace 2 h, rechazo hace 1 h.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.time_entries SET updated_at = now() - interval '2 hours' WHERE period_id = c_pr;
  UPDATE public.timesheet_line_approvals SET updated_at = now() - interval '1 hour'
   WHERE approval_id = '1a923209-0000-4000-8000-000000000031';
  PERFORM set_config('session_replication_role', 'origin', true);

  -- "Retirar envío" del dueño con la función real (semana parcial: sin ventana y conserva las
  -- aprobaciones de las demás filas).
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000004');
  PERFORM public.unsubmit_timesheet_safe(c_pr);
  SELECT status INTO v_st FROM public.timesheet_line_approvals WHERE approval_id = '1a923209-0000-4000-8000-000000000032';
  IF v_st IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: retirar el envío borró la aprobación de la otra fila (%)', v_st;
  END IF;

  -- El guardado en lote de la Hoja reescribe cada celda con su mismo valor antes de enviar.
  -- Un UPDATE sin cambios no debe mover updated_at (disparador update_time_entries_updated_at
  -- con WHEN): si lo moviera, la fila parecería corregida y volvería a pending.
  UPDATE public.time_entries SET hours_logged = hours_logged
   WHERE time_id = '7e923209-0000-4000-8000-000000000001';
  PERFORM 1 FROM public.time_entries
   WHERE time_id = '7e923209-0000-4000-8000-000000000001' AND updated_at < now() - interval '90 minutes';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: reescribir una celda con el mismo valor movió updated_at';
  END IF;

  -- Reenviar SIN modificar: la fila sigue rechazada.
  PERFORM public.submit_timesheet_safe(c_pr, c_own, c_e, c_a, false);
  SELECT status INTO v_st FROM public.timesheet_line_approvals WHERE approval_id = '1a923209-0000-4000-8000-000000000031';
  IF v_st <> 'rejected' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: reenviar sin modificar no conservó el rechazo (%)', v_st;
  END IF;

  -- Modificar las horas de la fila y reenviar: vuelve a pending; la otra sigue aprobada.
  PERFORM public.unsubmit_timesheet_safe(c_pr);
  UPDATE public.time_entries SET date_worked = '2021-03-03'
   WHERE time_id = '7e923209-0000-4000-8000-000000000001';
  PERFORM public.submit_timesheet_safe(c_pr, c_own, c_e, c_a, false);
  SELECT status INTO v_st FROM public.timesheet_line_approvals WHERE approval_id = '1a923209-0000-4000-8000-000000000031';
  IF v_st <> 'pending' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: reenviar con la fila modificada no la devolvió a pending (%)', v_st;
  END IF;
  -- Al dejar de estar rechazada, tla_clear_is_reverted apaga la marca.
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000031' AND NOT is_reverted;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: la fila reenviada conservó is_reverted';
  END IF;
  SELECT status INTO v_st FROM public.timesheet_line_approvals WHERE approval_id = '1a923209-0000-4000-8000-000000000032';
  IF v_st <> 'approved' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 32: la otra fila perdió su aprobación en el flujo (%)', v_st;
  END IF;
  RAISE NOTICE 'PASS — check 32: flujo completo -- ejecutar, reescribir sin cambios (no mueve updated_at), reenviar sin cambios (sigue rejected), modificar y reenviar (pending); la otra fila conserva su aprobación';
END $$;

-- ── Check 33: borrar una celda de una fila rechazada cuenta como corrección ──
--   PS  dueño S_OWNER, borrador, 16 h: E1/A1 lunes 8 + martes 4 (rechazada), E2/A1 martes 4
--   (aprobada). El dueño borra el martes de E1/A1, el guardado reescribe el lunes con su mismo
--   valor y mueve las 4 h a una fila nueva E2/A2. Al reenviar, E1/A1 debe volver a pending: sin
--   tla_mark_corrected_on_entry_delete la única fecha que queda (lunes) es anterior al rechazo.
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at, is_period_locked) VALUES
  ('b0923209-0000-4000-8000-000000000016', '50923209-0000-4000-8000-000000000004', '2021-03-08', 10, 2021, NULL, false); -- PS

INSERT INTO public.time_entries (time_id, staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast) VALUES
  ('7e923209-0000-4000-8000-000000000011', '50923209-0000-4000-8000-000000000004', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', '2021-03-08', 8, 'b0923209-0000-4000-8000-000000000016', false),
  ('7e923209-0000-4000-8000-000000000012', '50923209-0000-4000-8000-000000000004', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', '2021-03-09', 4, 'b0923209-0000-4000-8000-000000000016', false),
  ('7e923209-0000-4000-8000-000000000013', '50923209-0000-4000-8000-000000000004', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', '2021-03-09', 4, 'b0923209-0000-4000-8000-000000000016', false);

INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_by, approved_at, review_notes) VALUES
  ('1a923209-0000-4000-8000-000000000041', 'b0923209-0000-4000-8000-000000000016', 'e0923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'rejected', '50923209-0000-4000-8000-000000000002', now(), 'el martes no corresponde'),
  ('1a923209-0000-4000-8000-000000000042', 'b0923209-0000-4000-8000-000000000016', 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000001', 'approved', '50923209-0000-4000-8000-000000000002', now(), NULL);

DO $$
DECLARE
  c_ps  constant uuid := 'b0923209-0000-4000-8000-000000000016';
  c_own constant uuid := '50923209-0000-4000-8000-000000000004';
  v_st  text;
  v_end date;
BEGIN
  -- Cronología: horas cargadas hace 2 h, rechazo hace 1 h (sin disparar los triggers de updated_at).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.time_entries SET updated_at = now() - interval '2 hours' WHERE period_id = c_ps;
  UPDATE public.timesheet_line_approvals SET updated_at = now() - interval '1 hour' WHERE period_id = c_ps;
  PERFORM set_config('session_replication_role', 'origin', true);

  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000004');
  -- El encargo E1 "terminó" antes de la semana: la celda del lunes ya no pasaría
  -- check_time_entry_engagement_dates si se la volviera a escribir. Borrar el martes igual debe
  -- poder hacerse (revisión del PR: el arreglo anterior actualizaba las celdas hermanas y el
  -- borrado fallaba). Se fija sin disparadores y se restaura después del borrado.
  SELECT end_date INTO v_end FROM public.engagements WHERE engagement_id = 'e0923209-0000-4000-8000-000000000001';
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET end_date = '2021-03-05' WHERE engagement_id = 'e0923209-0000-4000-8000-000000000001';
  PERFORM set_config('session_replication_role', 'origin', true);
  -- Corrección: borra el martes de E1/A1, el guardado reescribe el lunes igual, y las 4 h van a E2/A2.
  DELETE FROM public.time_entries WHERE time_id = '7e923209-0000-4000-8000-000000000012';
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET end_date = v_end WHERE engagement_id = 'e0923209-0000-4000-8000-000000000001';
  PERFORM set_config('session_replication_role', 'origin', true);
  -- El borrado queda en la aprobación (corrected_at) y NO toca la celda que queda: actualizarla
  -- volvería a pasar las validaciones de carga y cruzaría bloqueos con otro borrado en paralelo.
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000041' AND corrected_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 33: borrar la celda no marcó corrected_at en la aprobación';
  END IF;
  PERFORM 1 FROM public.time_entries
   WHERE time_id = '7e923209-0000-4000-8000-000000000011' AND updated_at < now() - interval '90 minutes';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 33: borrar una celda tocó updated_at de otra celda de la fila';
  END IF;
  UPDATE public.time_entries SET hours_logged = hours_logged WHERE time_id = '7e923209-0000-4000-8000-000000000011';
  INSERT INTO public.time_entries (time_id, staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
  VALUES ('7e923209-0000-4000-8000-000000000014', c_own, 'e0923209-0000-4000-8000-000000000002', 'ac923209-0000-4000-8000-000000000002', '2021-03-09', 4, c_ps, false);

  PERFORM public.submit_timesheet_safe(c_ps, c_own,
    ARRAY['e0923209-0000-4000-8000-000000000001', 'e0923209-0000-4000-8000-000000000002', 'e0923209-0000-4000-8000-000000000002']::uuid[],
    ARRAY['ac923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000001', 'ac923209-0000-4000-8000-000000000002']::uuid[],
    false);

  SELECT status INTO v_st FROM public.timesheet_line_approvals WHERE approval_id = '1a923209-0000-4000-8000-000000000041';
  IF v_st IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 33: borrar una celda de la fila rechazada no la devolvió a pending (%)', v_st;
  END IF;
  PERFORM 1 FROM public.timesheet_line_approvals
   WHERE approval_id = '1a923209-0000-4000-8000-000000000041' AND corrected_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 33: corrected_at siguió marcado después de pasar a pending';
  END IF;
  SELECT status INTO v_st FROM public.timesheet_line_approvals WHERE approval_id = '1a923209-0000-4000-8000-000000000042';
  IF v_st IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 33: la fila aprobada cambió de estado (%)', v_st;
  END IF;
  RAISE NOTICE 'PASS — check 33: borrar una celda de una fila rechazada (sin tocar las demás) la devuelve a pending al reenviar';
END $$;

-- ── Check 10: RLS -- el solicitante ve su fila, el admin ve todas, un tercero ninguna ──
-- Único paso que necesita el rol `authenticated` de verdad: RLS se salta para el owner.
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  n int;
  v_total int;
BEGIN
  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_total FROM public.timesheet_reversal_requests;
  EXECUTE 'SET LOCAL ROLE authenticated';

  -- El solicitante (MGR) ve al menos su propia solicitud sobre PA/E1.
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000002');
  SELECT count(*) INTO n FROM public.timesheet_reversal_requests
   WHERE requested_by = '50923209-0000-4000-8000-000000000002';
  IF n < 1 THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 10: el solicitante no ve su propia solicitud (n=%)', n;
  END IF;

  -- El admin ve todas las filas, sin excepción.
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000001');
  SELECT count(*) INTO n FROM public.timesheet_reversal_requests;
  IF n <> v_total THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 10: el admin ve % filas en vez de las % totales', n, v_total;
  END IF;

  -- Un tercero sin relación (ni admin, ni solicitante, ni dueño del período, ni aprobador
  -- de ningún encargo involucrado) no ve ninguna.
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000003');
  SELECT count(*) INTO n FROM public.timesheet_reversal_requests;
  IF n <> 0 THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 10: un tercero sin relación ve % filas (fuga de RLS)', n;
  END IF;
  RAISE NOTICE 'PASS — check 10: RLS -- el solicitante ve su fila, el admin ve todas, un tercero no ve ninguna';

  -- Check 31: el aprobador del encargo ve las solicitudes de FILA de otra persona en su encargo
  -- (para deshabilitar su "Solicitar reversión" con la causa, D3).
  PERFORM pg_temp.impersonate('a0923209-0000-4000-8000-000000000002');
  SELECT count(*) INTO n FROM public.timesheet_reversal_requests
   WHERE scope = 'line' AND requested_by = '50923209-0000-4000-8000-000000000004';
  IF n < 1 THEN
    RAISE EXCEPTION '0923-209 REVERSAL FAIL — check 31: el aprobador del encargo no ve las solicitudes de fila de su encargo (n=%)', n;
  END IF;
  RAISE NOTICE 'PASS — check 31: RLS -- el aprobador del encargo ve las solicitudes de fila de su encargo';
  RAISE NOTICE '0923-209 REVERSAL: ALL CHECKS PASSED (rolled back)';
END $$;

RESET ROLE;

ROLLBACK;
