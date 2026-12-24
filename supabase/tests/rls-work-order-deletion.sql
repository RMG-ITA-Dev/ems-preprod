-- Eliminar OT (docs/plan-eliminar-ot-consolidado.md). Corre desde supabase/tests/local/run-rls-tests.sh.
-- Transacción única, SIEMPRE hace ROLLBACK. Salida de éxito: "WORK ORDER DELETION: ALL CHECKS PASSED (rolled back)".
--
-- Bajo prueba (cada llamada con el JWT del usuario y SET LOCAL ROLE authenticated, salvo donde se dice otro rol):
--   1. Quién: admin (con y sin staff) y el gerente del encargo de Cliente; nadie más (otro gerente, Socio, Riesgos, TH
--      creador). No Cliente: solo admin.
--   2. Estado y firmas: Draft o Rejected sin firmas vigentes; una firma del Socio, de Riesgos o de emergencia (aunque
--      sea solo la primera) bloquea también en Draft, incluido el recorrido "aprobar → Retirar de Aprobación".
--   3. Encargo Cancelado/Finalizado, fondos y cobranza bloquean, también al admin.
--   4. Motivo, huella (WO_DELETION_CHANGED), cascada completa, matrices conservadas y desenlazadas, registro, avisos,
--      atomicidad, segunda llamada.
--   5. RLS y ACL: DELETE directo cerrado (admin incluido), delete_client sigue borrando en cascada, registro solo admin,
--      funciones internas y anon.
--   6. Entrega 2: create_work_order_from_worksheet crea y sincroniza en una transacción; si la sincronización falla no
--      queda OT.
--
-- Mundo (prefijo de0e): U1 admin (con staff) · U2 admin SIN staff · U3 manager (gerente de los encargos) ·
-- U4 manager (otro) · U5 partner (Socio de los encargos) · U6 hr_manager (crea el administrativo) · U7 sqr (Riesgos).
-- Encargo e(n) con su OT w(n). Fixtures con session_replication_role = replica; origin antes de las llamadas.

BEGIN;

-- Solicitud de Facturacion (docs/plan-solicitud-facturacion.md): esta suite prueba facturar y cobrar, no la
-- solicitud. Sus cuotas nacen exentas, como las que ya se pidieron por Excel antes del despliegue (P9). El
-- trigger y su funcion viven solo en esta transaccion (ROLLBACK al final). zzz_: corre despues del guard.
-- La solicitud se prueba en rpc-solicitud-facturacion.sql, sin este atajo.
CREATE FUNCTION public.zzz_test_billing_request_exempt() RETURNS trigger LANGUAGE plpgsql AS $sf$
BEGIN NEW.billing_request_exempt := true; RETURN NEW; END $sf$;
CREATE TRIGGER zzz_test_billing_request_exempt BEFORE INSERT ON public.wo_payment_installments
  FOR EACH ROW EXECUTE FUNCTION public.zzz_test_billing_request_exempt();
-- ALWAYS: algunas suites cargan datos con session_replication_role = replica.
ALTER TABLE public.wo_payment_installments ENABLE ALWAYS TRIGGER zzz_test_billing_request_exempt;
UPDATE public.wo_payment_installments SET billing_request_exempt = true WHERE NOT billing_request_exempt;


SELECT set_config('request.jwt.claims', '', true);

DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    SELECT ('a0de0e00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'eliminar-ot-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      FROM generate_series(1, 7) n
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0de0e00-0000-4000-8000-000000000001', 'admin',   'admin'),
  ('a0de0e00-0000-4000-8000-000000000002', 'admin',   'admin'),
  ('a0de0e00-0000-4000-8000-000000000003', 'manager', 'manager'),
  ('a0de0e00-0000-4000-8000-000000000004', 'manager', 'manager'),
  ('a0de0e00-0000-4000-8000-000000000005', 'partner', 'partner'),
  ('a0de0e00-0000-4000-8000-000000000006', 'staff',   'hr_manager'),
  ('a0de0e00-0000-4000-8000-000000000007', 'staff',   'sqr')
ON CONFLICT DO NOTHING;

-- U2 no tiene fila en staff.
INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
SELECT ('50de0e00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       ('a0de0e00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       'ELIMOT', 'Staff' || n, 'eliminar-ot-' || n || '@ruizmier.com', true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
       40, '2020-01-01', 'La Paz'
  FROM generate_series(1, 7) n
 WHERE n <> 2;

SET LOCAL session_replication_role = replica;

INSERT INTO public.categories (category_id, category_name, practica_id, rate_high_usd, rate_low_usd, rate_high_bob, rate_low_bob)
VALUES ('ca7e0e00-0000-4000-8000-000000000001', 'ELIMOT Categoria', (SELECT practica_id FROM public.practicas WHERE code = 1),
        100, 80, 700, 560);

INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active, deactivated_at)
VALUES ('c0de0e00-0000-4000-8000-000000000001', 'ELIMOT Cliente 1', '880001', true, NULL),
       ('c0de0e00-0000-4000-8000-000000000002', 'ELIMOT Cliente 2', '880002', false, now());

-- Encargos e(n). ovr: engagement_state_override. funcion 1 = Cliente, 2 = administrativo.
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, fecha_cierre, society_id,
                                work_order_required, funcion, engagement_state_override, manager_id, partner_id,
                                created_by_staff_id)
SELECT ('e0de0e00-0000-4000-8000-' || lpad(v.n::text, 12, '0'))::uuid,
       ('c0de0e00-0000-4000-8000-' || lpad(v.cn::text, 12, '0'))::uuid,
       'ELIMOT Encargo ' || v.n, 'ELIMOT-' || lpad(v.n::text, 2, '0'), '2027-12-31',
       (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
       v.funcion = 1, v.funcion, v.ovr::smallint,
       '50de0e00-0000-4000-8000-000000000003', '50de0e00-0000-4000-8000-000000000005',
       CASE WHEN v.funcion = 2 THEN '50de0e00-0000-4000-8000-000000000006'::uuid END
  FROM (VALUES (1, 1, 1, NULL), (2, 1, 1, NULL), (3, 1, 1, NULL), (4, 1, 1, NULL), (5, 1, 1, NULL), (6, 1, 1, NULL),
               (7, 1, 1, NULL), (8, 1, 1, 6), (9, 1, 1, 7), (10, 1, 1, NULL), (11, 1, 1, NULL), (12, 1, 1, NULL),
               (13, 1, 1, NULL), (14, 1, 2, NULL), (15, 1, 1, NULL), (16, 1, 1, NULL), (17, 1, 1, NULL),
               (18, 1, 1, NULL), (20, 2, 1, NULL), (21, 1, 1, NULL), (22, 1, 1, NULL), (23, 1, 1, NULL)) v(n, cn, funcion, ovr);

-- OT w(n) (21 a 23 no tienen: son para la entrega 2).
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, risk_status, approved_at,
                                risk_approved_at, emergency_review_at)
SELECT ('70de0e00-0000-4000-8000-' || lpad(v.n::text, 12, '0'))::uuid,
       ('e0de0e00-0000-4000-8000-' || lpad(v.n::text, 12, '0'))::uuid,
       'BOB', 'High', v.appr, v.risk,
       CASE WHEN v.sig LIKE '%P%' THEN now() END,
       CASE WHEN v.sig LIKE '%R%' THEN now() END,
       CASE WHEN v.sig LIKE '%E%' THEN now() END
  FROM (VALUES
    (1,  'Draft',            'Pending',  ''),    -- completa, la elimina el gerente
    (2,  'Rejected',         'Pending',  ''),    -- la elimina el admin sin staff
    (3,  'Draft',            'Pending',  'P'),   -- firma del Socio vigente (retirada)
    (4,  'Draft',            'Approved', 'R'),   -- Riesgos aprobó
    (5,  'Draft',            'Pending',  'E'),   -- emergencia iniciada
    (6,  'Pending_Approval', 'Pending',  ''),
    (7,  'Approved',         'Approved', 'PR'),
    (8,  'Draft',            'Pending',  ''),    -- encargo Cancelado
    (9,  'Draft',            'Pending',  ''),    -- encargo Finalizado
    (10, 'Draft',            'Pending',  ''),    -- en solicitud de fondos (OT)
    (11, 'Draft',            'Pending',  ''),    -- en solicitud de fondos (gasto)
    (12, 'Draft',            'Pending',  ''),    -- cuota Invoiced
    (13, 'Draft',            'Pending',  ''),    -- fila de gastos facturados
    (14, 'Draft',            'Pending',  ''),    -- administrativo
    (15, 'Draft',            'Pending',  ''),    -- huella, motivo, permisos, atomicidad
    (16, 'Draft',            'Rejected', ''),    -- Riesgos rechazó: se puede
    (17, 'Draft',            NULL,       ''),    -- risk_status desconocido: no
    (18, 'Pending_Approval', 'Pending',  'P'),   -- el Socio aprobó; se retira en la prueba
    (20, 'Draft',            'Pending',  '')     -- cae con delete_client
  ) v(n, appr, risk, sig);

-- Hijos de w1: 2 líneas, 1 gasto, 1 staffing, plan con 2 cuotas Pending, ajuste, nota con versión, 2 matrices con celdas.
INSERT INTO public.wo_budget_lines (wo_id, category_id, budgeted_hours, standard_rate)
VALUES ('70de0e00-0000-4000-8000-000000000001', 'ca7e0e00-0000-4000-8000-000000000001', 10, 700),
       ('70de0e00-0000-4000-8000-000000000001', gen_random_uuid(), 5.5, 500),
       ('70de0e00-0000-4000-8000-000000000015', 'ca7e0e00-0000-4000-8000-000000000001', 3, 700);
INSERT INTO public.wo_expense_budget (wo_id, expense_type_id, budgeted_amount)
VALUES ('70de0e00-0000-4000-8000-000000000001', gen_random_uuid(), 250);
INSERT INTO public.wo_staffing_requirements (wo_id, category_id, staff_count)
VALUES ('70de0e00-0000-4000-8000-000000000001', 'ca7e0e00-0000-4000-8000-000000000001', 2);
INSERT INTO public.wo_payment_plan (plan_id, wo_id)
SELECT ('90de0e00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, ('70de0e00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
  FROM unnest(ARRAY[1, 12, 13]) n;
INSERT INTO public.wo_payment_installments (installment_id, plan_id, wo_id, installment_number, status, installment_type, amount)
VALUES ('91de0e00-0000-4000-8000-000000000011', '90de0e00-0000-4000-8000-000000000001', '70de0e00-0000-4000-8000-000000000001', 1, 'Pending', 'fee', 600),
       ('91de0e00-0000-4000-8000-000000000012', '90de0e00-0000-4000-8000-000000000001', '70de0e00-0000-4000-8000-000000000001', 2, 'Pending', 'fee', 400),
       ('91de0e00-0000-4000-8000-000000000121', '90de0e00-0000-4000-8000-000000000012', '70de0e00-0000-4000-8000-000000000012', 1, 'Invoiced', 'fee', 100),
       ('91de0e00-0000-4000-8000-000000000131', '90de0e00-0000-4000-8000-000000000013', '70de0e00-0000-4000-8000-000000000013', 1, 'Pending', 'expense_reimbursement', 50);
INSERT INTO public.wo_installment_adjustments (installment_id, wo_id, adjustment_type, amount, currency, reason)
VALUES ('91de0e00-0000-4000-8000-000000000011', '70de0e00-0000-4000-8000-000000000001', 'descuento', -10, 'BOB', 'fixture');
INSERT INTO public.wo_installment_notes (note_id, wo_id, body)
VALUES ('92de0e00-0000-4000-8000-000000000001', '70de0e00-0000-4000-8000-000000000001', 'nota');
INSERT INTO public.wo_installment_note_versions (note_id, body)
VALUES ('92de0e00-0000-4000-8000-000000000001', 'nota vieja');
INSERT INTO public.activity_worksheets (id, engagement_id, wo_id, version, status)
VALUES ('93de0e00-0000-4000-8000-000000000011', 'e0de0e00-0000-4000-8000-000000000001', '70de0e00-0000-4000-8000-000000000001', 1, 'archived'),
       ('93de0e00-0000-4000-8000-000000000012', 'e0de0e00-0000-4000-8000-000000000001', '70de0e00-0000-4000-8000-000000000001', 2, 'draft'),
       ('93de0e00-0000-4000-8000-000000000021', 'e0de0e00-0000-4000-8000-000000000021', NULL, 1, 'draft'),
       ('93de0e00-0000-4000-8000-000000000022', 'e0de0e00-0000-4000-8000-000000000022', NULL, 1, 'draft'),
       ('93de0e00-0000-4000-8000-000000000023', 'e0de0e00-0000-4000-8000-000000000023', NULL, 1, 'archived');
INSERT INTO public.activity_worksheet_cells (worksheet_id, category_id, activity_id, budget_hours)
SELECT w.id::uuid, 'ca7e0e00-0000-4000-8000-000000000001', gen_random_uuid(), h
  FROM (VALUES ('93de0e00-0000-4000-8000-000000000011', 4), ('93de0e00-0000-4000-8000-000000000012', 10),
               ('93de0e00-0000-4000-8000-000000000012', 5.5), ('93de0e00-0000-4000-8000-000000000021', 10),
               ('93de0e00-0000-4000-8000-000000000021', 5), ('93de0e00-0000-4000-8000-000000000022', 8),
               ('93de0e00-0000-4000-8000-000000000023', 3)) w(id, h);

-- Fondos (10 y 11).
INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
VALUES (gen_random_uuid(), '70de0e00-0000-4000-8000-000000000010', 100);
INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency)
VALUES (gen_random_uuid(), '70de0e00-0000-4000-8000-000000000011', '2027-01-05', 30, 'BOB');

-- Avisos: de w1 (campana leída y sin leer, correo pending con y sin aviso, correo sent), de w2 (otra OT) y de w15.
INSERT INTO public.notifications (notification_id, recipient_staff_id, type_key, entity_id, read_at)
VALUES ('d0de0e00-0000-4000-8000-000000000101', '50de0e00-0000-4000-8000-000000000005', 'wo.submitted_partner',
        '70de0e00-0000-4000-8000-000000000001', NULL),
       ('d0de0e00-0000-4000-8000-000000000102', '50de0e00-0000-4000-8000-000000000007', 'wo.rejected_risk',
        '70de0e00-0000-4000-8000-000000000001', now()),
       ('d0de0e00-0000-4000-8000-000000000103', '50de0e00-0000-4000-8000-000000000005', 'wo.submitted_partner',
        '70de0e00-0000-4000-8000-000000000016', NULL),
       ('d0de0e00-0000-4000-8000-000000000104', '50de0e00-0000-4000-8000-000000000005', 'wo.submitted_partner',
        '70de0e00-0000-4000-8000-000000000015', NULL);
INSERT INTO public.notification_emails (dedupe_key, notification_id, recipient_staff_id, to_email, type_key, entity_id, status)
VALUES ('elimot-1-pending', 'd0de0e00-0000-4000-8000-000000000101', '50de0e00-0000-4000-8000-000000000005',
        'eliminar-ot-5@ruizmier.com', 'wo.submitted_partner', '70de0e00-0000-4000-8000-000000000001', 'pending'),
       ('elimot-1-pending-sin-aviso', NULL, '50de0e00-0000-4000-8000-000000000005',
        'eliminar-ot-5@ruizmier.com', 'wo.submitted_partner', '70de0e00-0000-4000-8000-000000000001', 'pending'),
       ('elimot-1-sent', 'd0de0e00-0000-4000-8000-000000000102', '50de0e00-0000-4000-8000-000000000007',
        'eliminar-ot-7@ruizmier.com', 'wo.rejected_risk', '70de0e00-0000-4000-8000-000000000001', 'sent'),
       ('elimot-16-pending', 'd0de0e00-0000-4000-8000-000000000103', '50de0e00-0000-4000-8000-000000000005',
        'eliminar-ot-5@ruizmier.com', 'wo.submitted_partner', '70de0e00-0000-4000-8000-000000000016', 'pending');

SET LOCAL session_replication_role = origin;

-- ── Helpers (temp) ────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION pg_temp.err_role(p_sub text, p_role text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
                     CASE WHEN p_sub IS NULL THEN '' ELSE json_build_object('sub', p_sub, 'role', p_role)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', '', true);
    RETURN SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN NULL;
END $$;

CREATE FUNCTION pg_temp.err_rls(p_sub text, p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.err_role(p_sub, 'authenticated', p_sql) $$;

CREATE FUNCTION pg_temp.val_rls(p_sub text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql INTO v;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.rows_rls(p_sub text, p_sql text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN n;
EXCEPTION WHEN OTHERS THEN
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN -1;
END $$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_want text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'WORK ORDER DELETION FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_want, p_got;
  END IF;
  RAISE NOTICE 'PASS — %', p_label;
END $$;

CREATE FUNCTION pg_temp.expect_like(p_label text, p_got text, p_pattern text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_pattern THEN
    RAISE EXCEPTION 'WORK ORDER DELETION FAIL — %: se esperaba un error como [%] y se obtuvo [%]', p_label, p_pattern, p_got;
  END IF;
  RAISE NOTICE 'PASS — %', p_label;
END $$;

CREATE FUNCTION pg_temp.w(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '70de0e00-0000-4000-8000-' || lpad(n::text, 12, '0') $$;
CREATE FUNCTION pg_temp.e(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'e0de0e00-0000-4000-8000-' || lpad(n::text, 12, '0') $$;

CREATE FUNCTION pg_temp.preview_sql(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('SELECT public.work_order_deletion_preview(%L::uuid)::text', pg_temp.w(n)) $$;

-- Huella de la vista previa que pide p_sub (NULL si no puede eliminar).
CREATE FUNCTION pg_temp.rev(p_sub text, n int) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.val_rls(p_sub, format('SELECT public.work_order_deletion_preview(%L::uuid)->>''revision''', pg_temp.w(n))) $$;

-- Llamada como la hace la ficha: con la huella de una vista previa recién pedida (o 'x' si no hubo huella).
CREATE FUNCTION pg_temp.del_sql(p_sub text, n int, p_reason text) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT public.delete_work_order(%L::uuid, %L, %L)', pg_temp.w(n), p_reason,
                COALESCE(pg_temp.rev(p_sub, n), 'x')) $$;

CREATE FUNCTION pg_temp.del(p_sub text, n int) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.err_rls(p_sub, pg_temp.del_sql(p_sub, n, 'Moneda equivocada')) $$;

CREATE FUNCTION pg_temp.exists_wo(n int) RETURNS text LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.work_orders WHERE wo_id = pg_temp.w(n)::uuid)::text $$;

CREATE FUNCTION pg_temp.create_sql(p_ws text, p_currency text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('SELECT public.create_work_order_from_worksheet(%L::uuid, %L, ''High'', 0.13)', p_ws, p_currency) $$;

CREATE FUNCTION pg_temp.reject_trigger() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'FIXTURE_REJECT'; END $f$;

DO $$
DECLARE
  u1 constant text := 'a0de0e00-0000-4000-8000-000000000001';  -- admin con staff
  u2 constant text := 'a0de0e00-0000-4000-8000-000000000002';  -- admin sin staff
  u3 constant text := 'a0de0e00-0000-4000-8000-000000000003';  -- manager, gerente de los encargos
  u4 constant text := 'a0de0e00-0000-4000-8000-000000000004';  -- manager, otro
  u5 constant text := 'a0de0e00-0000-4000-8000-000000000005';  -- partner, Socio de los encargos
  u6 constant text := 'a0de0e00-0000-4000-8000-000000000006';  -- hr_manager, creador del administrativo
  u7 constant text := 'a0de0e00-0000-4000-8000-000000000007';  -- sqr (Riesgos)
  v_prev jsonb;
  v_rev  text;
  v_err  text;
  v_new  text;
BEGIN
  -- ═════ 1. Vista previa ══════════════════════════════════════════════════════════════════════════
  v_prev := pg_temp.val_rls(u3, pg_temp.preview_sql(1))::jsonb;
  PERFORM pg_temp.expect('vista previa del gerente sobre w1: se puede, con resumen y huella',
    concat_ws('|', v_prev->>'can_delete', v_prev->>'reason', v_prev->'summary'->'budget_lines'->>'count',
              v_prev->'summary'->'budget_lines'->>'budgeted_hours', v_prev->'summary'->'payment_plan'->>'installments',
              jsonb_array_length(v_prev->'summary'->'worksheets_unlinked'),
              v_prev->'summary'->'worksheets_unlinked'->0->>'version', (v_prev->>'revision') IS NOT NULL),
    'true|2|15.50|2|2|2|t');
  v_prev := pg_temp.val_rls(u3, pg_temp.preview_sql(3))::jsonb;
  PERFORM pg_temp.expect('vista previa bloqueada por estado: motivo y resumen, sin huella',
    concat_ws('|', v_prev->>'can_delete', v_prev->>'reason', v_prev->'summary'->>'currency', v_prev->'revision'),
    'false|WO_DELETE_STATE|BOB|null');
  v_prev := pg_temp.val_rls(u4, pg_temp.preview_sql(1))::jsonb;
  PERFORM pg_temp.expect('vista previa de otro gerente: sin resumen ni huella',
    concat_ws('|', v_prev->>'can_delete', v_prev->>'reason', v_prev->'summary', v_prev->'revision'),
    'false|WO_DELETE_FORBIDDEN|null|null');

  -- ═════ 2. Quién ═════════════════════════════════════════════════════════════════════════════════
  PERFORM pg_temp.expect_like('otro gerente no elimina', pg_temp.del(u4, 15), 'WO_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('el Socio no elimina', pg_temp.del(u5, 15), 'WO_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('Riesgos no elimina', pg_temp.del(u7, 15), 'WO_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('no Cliente: el TH creador no elimina', pg_temp.del(u6, 14), 'WO_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('no Cliente: el Socio no elimina', pg_temp.del(u5, 14), 'WO_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('no Cliente: el gerente (aprobador) no elimina', pg_temp.del(u3, 14), 'WO_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect('no Cliente: el admin elimina', pg_temp.del(u1, 14), NULL);
  PERFORM pg_temp.expect('w14 ya no existe', pg_temp.exists_wo(14), 'false');
  PERFORM pg_temp.expect_like('OT inexistente', pg_temp.err_rls(u1,
    format('SELECT public.delete_work_order(%L::uuid, %L, %L)', gen_random_uuid(), 'x', 'x')), 'WO_NOT_FOUND%');

  -- ═════ 3. Estado, firmas, encargo, fondos y cobranza ═══════════════════════════════════════════════
  PERFORM pg_temp.expect_like('Draft con firma del Socio vigente', pg_temp.del(u3, 3), 'WO_DELETE_STATE%');
  PERFORM pg_temp.expect_like('Draft con Riesgos aprobado', pg_temp.del(u3, 4), 'WO_DELETE_STATE%');
  PERFORM pg_temp.expect_like('Draft con emergencia iniciada', pg_temp.del(u1, 5), 'WO_DELETE_STATE%');
  PERFORM pg_temp.expect_like('Pending_Approval', pg_temp.del(u1, 6), 'WO_DELETE_STATE%');
  PERFORM pg_temp.expect_like('Approved', pg_temp.del(u1, 7), 'WO_DELETE_STATE%');
  PERFORM pg_temp.expect_like('risk_status desconocido', pg_temp.del(u1, 17), 'WO_DELETE_STATE%');
  -- Retirar de Aprobación (useUnsubmitWorkOrder): vuelve a Draft sin limpiar la firma del Socio.
  UPDATE public.work_orders SET approval_status = 'Draft' WHERE wo_id = pg_temp.w(18)::uuid;
  PERFORM pg_temp.expect('tras retirar, la firma del Socio sigue',
    (SELECT approval_status || '|' || (approved_at IS NOT NULL) FROM public.work_orders WHERE wo_id = pg_temp.w(18)::uuid),
    'Draft|true');
  PERFORM pg_temp.expect_like('aprobar → retirar → eliminar: bloquea', pg_temp.del(u3, 18), 'WO_DELETE_STATE%');
  PERFORM pg_temp.expect_like('encargo Cancelado, también admin', pg_temp.del(u1, 8), 'WO_ENGAGEMENT_CLOSED%');
  PERFORM pg_temp.expect_like('encargo Finalizado, también admin', pg_temp.del(u1, 9), 'WO_ENGAGEMENT_CLOSED%');
  PERFORM pg_temp.expect_like('en solicitud de fondos (OT)', pg_temp.del(u1, 10), 'WO_HAS_FUNDS%');
  PERFORM pg_temp.expect_like('en solicitud de fondos (gasto)', pg_temp.del(u1, 11), 'WO_HAS_FUNDS%');
  PERFORM pg_temp.expect_like('cuota facturada', pg_temp.del(u1, 12), 'WO_HAS_COLLECTIONS%');
  PERFORM pg_temp.expect_like('fila de gastos facturados', pg_temp.del(u1, 13), 'WO_HAS_COLLECTIONS%');
  PERFORM pg_temp.expect('ninguna de las bloqueadas se borró',
    (SELECT count(*) FROM public.work_orders WHERE wo_id IN
       (SELECT pg_temp.w(n)::uuid FROM unnest(ARRAY[3,4,5,6,7,8,9,10,11,12,13,15,17,18]) n))::text, '14');
  PERFORM pg_temp.expect('Draft con Riesgos rechazado: el gerente elimina', pg_temp.del(u3, 16), NULL);
  PERFORM pg_temp.expect('el aviso de w16 se borró', (SELECT count(*) FROM public.notifications
     WHERE entity_id = pg_temp.w(16))::text || '|' || (SELECT count(*) FROM public.notification_emails WHERE entity_id = pg_temp.w(16)), '0|0');

  -- ═════ 4. Motivo, huella y atomicidad (w15) ════════════════════════════════════════════════════════
  PERFORM pg_temp.expect_like('motivo vacío', pg_temp.err_rls(u3, pg_temp.del_sql(u3, 15, '')), 'WO_REASON_INVALID%');
  PERFORM pg_temp.expect_like('motivo solo espacios', pg_temp.err_rls(u3, pg_temp.del_sql(u3, 15, '   ')), 'WO_REASON_INVALID%');
  PERFORM pg_temp.expect_like('motivo nulo', pg_temp.err_rls(u3, pg_temp.del_sql(u3, 15, NULL)), 'WO_REASON_INVALID%');
  PERFORM pg_temp.expect_like('motivo de 501', pg_temp.err_rls(u3, pg_temp.del_sql(u3, 15, repeat('x', 501))), 'WO_REASON_INVALID%');
  PERFORM pg_temp.expect_like('sin huella', pg_temp.err_rls(u3,
    format('SELECT public.delete_work_order(%L::uuid, %L, NULL)', pg_temp.w(15), 'x')), 'WO_PAYLOAD_INVALID%');

  v_rev := pg_temp.rev(u3, 15);
  UPDATE public.wo_budget_lines SET budgeted_hours = 4 WHERE wo_id = pg_temp.w(15)::uuid;
  PERFORM pg_temp.expect_like('una línea cambió desde la vista previa',
    pg_temp.err_rls(u3, format('SELECT public.delete_work_order(%L::uuid, %L, %L)', pg_temp.w(15), 'x', v_rev)),
    'WO_DELETION_CHANGED%');
  v_rev := pg_temp.rev(u3, 15);
  INSERT INTO public.wo_staffing_requirements (wo_id, category_id, staff_count) VALUES (pg_temp.w(15)::uuid, 'ca7e0e00-0000-4000-8000-000000000001', 1);
  PERFORM pg_temp.expect_like('se agregó staffing desde la vista previa',
    pg_temp.err_rls(u3, format('SELECT public.delete_work_order(%L::uuid, %L, %L)', pg_temp.w(15), 'x', v_rev)),
    'WO_DELETION_CHANGED%');
  PERFORM pg_temp.expect('w15 sigue, sin registro', pg_temp.exists_wo(15) || '|' ||
    (SELECT count(*) FROM public.work_order_deletions WHERE wo_id = pg_temp.w(15)::uuid), 'true|0');

  CREATE TRIGGER elimot_reject BEFORE DELETE ON public.work_orders FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_trigger();
  PERFORM pg_temp.expect_like('falla el DELETE final', pg_temp.del(u1, 15), '%FIXTURE_REJECT%');
  DROP TRIGGER elimot_reject ON public.work_orders;
  PERFORM pg_temp.expect('atomicidad: OT, staffing, aviso y registro como estaban',
    concat_ws('|', pg_temp.exists_wo(15),
      (SELECT count(*) FROM public.wo_staffing_requirements WHERE wo_id = pg_temp.w(15)::uuid),
      (SELECT count(*) FROM public.notifications WHERE entity_id = pg_temp.w(15)),
      (SELECT count(*) FROM public.work_order_deletions WHERE wo_id = pg_temp.w(15)::uuid)),
    'true|1|1|0');
  PERFORM pg_temp.expect_like('service_role sin usuario no elimina', pg_temp.err_role(NULL, 'service_role',
    format('SELECT public.delete_work_order(%L::uuid, %L, %L)', pg_temp.w(15), 'x', 'x')), 'WO_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect('el admin elimina w15', pg_temp.del(u1, 15), NULL);

  -- ═════ 5. Cascada, matrices, registro y avisos (w1, gerente) ═════════════════════════════════════
  v_rev := pg_temp.rev(u3, 1);
  v_new := pg_temp.val_rls(u3, format('SELECT public.delete_work_order(%L::uuid, %L, %L)::text', pg_temp.w(1),
                                      '  Moneda equivocada: era USD  ', v_rev));
  PERFORM pg_temp.expect('el gerente elimina w1 y recibe su id', v_new, pg_temp.w(1));
  PERFORM pg_temp.expect('cascada: nada de w1 queda',
    concat_ws('|',
      (SELECT count(*) FROM public.work_orders WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_budget_lines WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_expense_budget WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_staffing_requirements WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_payment_plan WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_payment_installments WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_installment_adjustments WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_installment_notes WHERE wo_id = pg_temp.w(1)::uuid),
      (SELECT count(*) FROM public.wo_installment_note_versions WHERE note_id = '92de0e00-0000-4000-8000-000000000001')),
    '0|0|0|0|0|0|0|0|0');
  PERFORM pg_temp.expect('el encargo sigue', (SELECT count(*) FROM public.engagements WHERE engagement_id = pg_temp.e(1)::uuid)::text, '1');
  PERFORM pg_temp.expect('las dos matrices siguen, sin enlace y con sus celdas',
    (SELECT string_agg(a.version || ':' || coalesce(a.wo_id::text, 'null') || ':' ||
                       (SELECT count(*) FROM public.activity_worksheet_cells c WHERE c.worksheet_id = a.id), ',' ORDER BY a.version)
       FROM public.activity_worksheets a WHERE a.engagement_id = pg_temp.e(1)::uuid),
    '1:null:1,2:null:2');
  PERFORM pg_temp.expect('registro de w1: motivo recortado, gerente, snapshot v1',
    (SELECT concat_ws('|', reason, deleted_by_email, deleted_by_staff_id, deleted_by_name, currency, approval_status,
                      snapshot->>'v', snapshot->'budget_lines'->>'count', snapshot->'payment_plan'->>'amount',
                      jsonb_array_length(snapshot->'worksheets_unlinked'), deleted_by_auth_user_id)
       FROM public.work_order_deletions WHERE wo_id = pg_temp.w(1)::uuid),
    concat_ws('|', 'Moneda equivocada: era USD', 'eliminar-ot-3@ruizmier.com', '50de0e00-0000-4000-8000-000000000003',
              'ELIMOT Staff3', 'BOB', 'Draft', '1', '2', '1000', '2', u3));
  PERFORM pg_temp.expect('avisos de w1: campana borrada; pending borrados (con y sin aviso); sent queda sin aviso',
    concat_ws('|',
      (SELECT count(*) FROM public.notifications WHERE entity_id = pg_temp.w(1)),
      (SELECT string_agg(status || ':' || coalesce(notification_id::text, 'null'), ',')
         FROM public.notification_emails WHERE entity_id = pg_temp.w(1))),
    '0|sent:null');
  PERFORM pg_temp.expect_like('segunda llamada', pg_temp.err_rls(u3,
    format('SELECT public.delete_work_order(%L::uuid, %L, %L)', pg_temp.w(1), 'x', v_rev)), 'WO_NOT_FOUND%');
  PERFORM pg_temp.expect('sin segundo registro',
    (SELECT count(*) FROM public.work_order_deletions WHERE wo_id = pg_temp.w(1)::uuid)::text, '1');
  INSERT INTO public.work_orders (engagement_id, currency, season_mode) VALUES (pg_temp.e(1)::uuid, 'USD', 'High');
  PERFORM pg_temp.expect('el encargo admite una OT nueva',
    (SELECT currency FROM public.work_orders WHERE engagement_id = pg_temp.e(1)::uuid), 'USD');

  PERFORM pg_temp.expect('el admin sin staff elimina la Rejected w2', pg_temp.del(u2, 2), NULL);
  PERFORM pg_temp.expect('registro de w2: correo, sin staff',
    (SELECT concat_ws('|', deleted_by_email, coalesce(deleted_by_staff_id::text, 'null'), approval_status)
       FROM public.work_order_deletions WHERE wo_id = pg_temp.w(2)::uuid),
    'eliminar-ot-2@ruizmier.com|null|Rejected');

  -- ═════ 6. RLS y ACL ═════════════════════════════════════════════════════════════════════════════
  PERFORM pg_temp.expect('DELETE directo del admin: 0 filas',
    pg_temp.rows_rls(u1, format('DELETE FROM public.work_orders WHERE wo_id = %L', pg_temp.w(17)))::text, '0');
  PERFORM pg_temp.expect('DELETE directo del gerente: 0 filas',
    pg_temp.rows_rls(u3, format('DELETE FROM public.work_orders WHERE wo_id = %L', pg_temp.w(17)))::text, '0');
  PERFORM pg_temp.expect('w17 sigue', pg_temp.exists_wo(17), 'true');
  PERFORM pg_temp.expect('delete_client sigue borrando la OT en cascada',
    pg_temp.err_rls(u1, format('SELECT public.delete_client(%L::uuid, %L::uuid[], %L)',
                               'c0de0e00-0000-4000-8000-000000000002', ARRAY[pg_temp.e(20)::uuid], 'motivo de prueba')), NULL);
  PERFORM pg_temp.expect('w20 cayó con el cliente', pg_temp.exists_wo(20), 'false');
  PERFORM pg_temp.expect('el registro lo lee el admin',
    pg_temp.val_rls(u1, 'SELECT count(*) FROM public.work_order_deletions WHERE engagement_code LIKE ''ELIMOT-%'''), '5');
  PERFORM pg_temp.expect('el registro no lo lee el gerente que eliminó',
    pg_temp.val_rls(u3, 'SELECT count(*) FROM public.work_order_deletions WHERE engagement_code LIKE ''ELIMOT-%'''), '0');
  PERFORM pg_temp.expect_like('nadie escribe el registro desde la API',
    pg_temp.err_rls(u1, $q$INSERT INTO public.work_order_deletions (wo_id, engagement_id, approval_status, currency,
                            snapshot, reason, deleted_by_auth_user_id, deleted_by_email)
                            VALUES (gen_random_uuid(), gen_random_uuid(), 'Draft', 'BOB', '{}', 'x', gen_random_uuid(), 'x')$q$),
    'permission denied%');
  PERFORM pg_temp.expect_like('authenticated no ejecuta el check',
    pg_temp.err_rls(u1, format('SELECT public.work_order_deletion_check(%L)', pg_temp.w(17))), 'permission denied%');
  PERFORM pg_temp.expect_like('authenticated no ejecuta el contenido',
    pg_temp.err_rls(u1, format('SELECT public.work_order_deletion_content(%L)', pg_temp.w(17))), 'permission denied%');
  PERFORM pg_temp.expect_like('authenticated no ejecuta la huella',
    pg_temp.err_rls(u1, format('SELECT public.work_order_deletion_revision(%L)', pg_temp.w(17))), 'permission denied%');
  PERFORM pg_temp.expect_like('anon no ejecuta delete_work_order', pg_temp.err_role(NULL, 'anon',
    format('SELECT public.delete_work_order(%L::uuid, %L, %L)', pg_temp.w(17), 'x', 'x')), 'permission denied%');
  PERFORM pg_temp.expect_like('anon no ejecuta la vista previa',
    pg_temp.err_role(NULL, 'anon', pg_temp.preview_sql(17)), 'permission denied%');
  PERFORM pg_temp.expect_like('anon no lee el registro',
    pg_temp.err_role(NULL, 'anon', 'SELECT count(*) FROM public.work_order_deletions'), 'permission denied%');

  -- ═════ 7. Entrega 2: crear la OT desde la matriz ═════════════════════════════════════════════════
  PERFORM pg_temp.expect_like('otro gerente no crea la OT',
    pg_temp.err_rls(u4, pg_temp.create_sql('93de0e00-0000-4000-8000-000000000021', 'USD')),
    'WORKSHEET_NOT_FOUND%');  -- no ve la matriz (RLS de activity_worksheets)
  PERFORM pg_temp.expect('sin OT tras el rechazo',
    (SELECT count(*) FROM public.work_orders WHERE engagement_id = pg_temp.e(21)::uuid)::text, '0');
  PERFORM pg_temp.expect_like('moneda inválida',
    pg_temp.err_rls(u3, pg_temp.create_sql('93de0e00-0000-4000-8000-000000000021', 'EUR')), 'WO_CREATE_PAYLOAD_INVALID%');
  PERFORM pg_temp.expect_like('matriz archivada',
    pg_temp.err_rls(u3, pg_temp.create_sql('93de0e00-0000-4000-8000-000000000023', 'USD')), 'WORKSHEET_ARCHIVED%');
  v_new := pg_temp.val_rls(u3, pg_temp.create_sql('93de0e00-0000-4000-8000-000000000021', 'USD'));
  PERFORM pg_temp.expect('el gerente crea la OT en USD con sus líneas y la matriz enlazada',
    (SELECT concat_ws('|', w.currency, w.approval_status,
                      (SELECT count(*) || ':' || sum(b.budgeted_hours) || ':' || max(b.standard_rate)
                         FROM public.wo_budget_lines b WHERE b.wo_id = w.wo_id),
                      (SELECT a.wo_id = w.wo_id FROM public.activity_worksheets a
                        WHERE a.id = '93de0e00-0000-4000-8000-000000000021'))
       FROM public.work_orders w WHERE w.wo_id = v_new::uuid AND w.engagement_id = pg_temp.e(21)::uuid),
    'USD|Draft|1:15.00:100.00|t');
  PERFORM pg_temp.expect_like('la matriz ya está enlazada',
    pg_temp.err_rls(u3, pg_temp.create_sql('93de0e00-0000-4000-8000-000000000021', 'BOB')), 'WORKSHEET_ALREADY_LINKED%');

  CREATE TRIGGER elimot_reject_sync BEFORE INSERT ON public.wo_budget_lines FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_trigger();
  PERFORM pg_temp.expect_like('falla la sincronización',
    pg_temp.err_rls(u3, pg_temp.create_sql('93de0e00-0000-4000-8000-000000000022', 'USD')), '%FIXTURE_REJECT%');
  DROP TRIGGER elimot_reject_sync ON public.wo_budget_lines;
  PERFORM pg_temp.expect('si la sincronización falla no queda OT y la matriz no cambia',
    (SELECT count(*) FROM public.work_orders WHERE engagement_id = pg_temp.e(22)::uuid) || '|' ||
    (SELECT coalesce(wo_id::text, 'null') FROM public.activity_worksheets WHERE id = '93de0e00-0000-4000-8000-000000000022'),
    '0|null');
  PERFORM pg_temp.expect_like('anon no crea',
    pg_temp.err_role(NULL, 'anon', pg_temp.create_sql('93de0e00-0000-4000-8000-000000000022', 'USD')), 'permission denied%');
END $$;

DO $$ BEGIN RAISE NOTICE 'WORK ORDER DELETION: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
