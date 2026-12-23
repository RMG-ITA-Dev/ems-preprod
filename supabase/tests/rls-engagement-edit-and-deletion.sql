-- Reporte 14: edición y eliminación de encargos (bugs/EMS/encargo/no_edicion/plan_v2.md §9.1).
-- Corre desde supabase/tests/local/run-rls-tests.sh. Transacción única, SIEMPRE hace ROLLBACK.
-- Bloques: E edición · A asignaciones · D eliminación · V datos vinculados · R registro · T transacción · C cliente · P privilegios.
--
-- Mundo (prefijo de0f): U1 admin con ficha · U2 admin sin ficha · U3 manager (creador y gerente) · U4 senior (dueño de las
-- horas) · U5 ita_manager · U6 tax_manager · U7 manager ajeno · U8 partner (socio de los encargos: los ve, no los creó).
-- Los fixtures se cargan con session_replication_role = replica; las llamadas bajo prueba, con los triggers activos.

BEGIN;
SELECT set_config('request.jwt.claims', '', true);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
SELECT ('a0de0f00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '00000000-0000-0000-0000-000000000000',
       'authenticated', 'authenticated', 'enc14-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}', '{}'
  FROM generate_series(1, 8) n
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_roles (user_id, role, role_key)
SELECT ('a0de0f00-0000-4000-8000-' || lpad(v.n::text, 12, '0'))::uuid, v.r::public.app_role, v.k
  FROM (VALUES (1, 'admin', 'admin'), (2, 'admin', 'admin'), (3, 'manager', 'manager'), (4, 'staff', 'senior'),
               (5, 'manager', 'ita_manager'), (6, 'manager', 'tax_manager'), (7, 'manager', 'manager'),
               (8, 'partner', 'partner')) v(n, r, k)
ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, role_key = EXCLUDED.role_key;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active, practica_id, society_id,
                          weekly_capacity_hours, hire_date, city)
SELECT ('50de0f00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       ('a0de0f00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'ENC14', 'Staff' || n, 'enc14-' || n || '@ruizmier.com',
       true, (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), 40, '2020-01-01', 'La Paz'
  FROM generate_series(1, 8) n WHERE n <> 2;

INSERT INTO public.categories (category_id, category_name, display_order, practica_id)
VALUES ('c0de0f00-ca70-4000-8000-000000000001', 'ENC14 Cat', 9140, (SELECT practica_id FROM public.practicas WHERE code = 1));

-- ── Helpers ─────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION pg_temp.u(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'a0de0f00-0000-4000-8000-' || lpad(n::text, 12, '0') $$;
CREATE FUNCTION pg_temp.s(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('50de0f00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.e(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('e0de0f00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.w(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('70de0f00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.c(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('c0de0f00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

CREATE FUNCTION pg_temp.act(p_sub text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '' ELSE json_build_object('sub', p_sub, 'role', 'authenticated')::text END, true) $$;

CREATE FUNCTION pg_temp.replica(p boolean) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('session_replication_role', CASE WHEN p THEN 'replica' ELSE 'origin' END, true) $$;

CREATE FUNCTION pg_temp.client(n int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active)
  VALUES (pg_temp.c(n), 'ENC14 Cliente ' || n, '1400' || n, true) $$;

-- Encargo n. ovr: override (NULL = derivado). appr NULL = sin OT.
CREATE FUNCTION pg_temp.mk(n int, ovr int DEFAULT 1, appr text DEFAULT NULL, risk text DEFAULT 'Pending',
                           signed boolean DEFAULT false, funcion int DEFAULT 1, wo_req boolean DEFAULT true,
                           client int DEFAULT 1, pas text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.replica(true);
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, status, practica, funcion,
      work_order_required, engagement_state_override, partner_approval_status, start_date, end_date, fecha_cierre,
      society_id, manager_id, partner_id, created_by_staff_id)
  VALUES (pg_temp.e(n), pg_temp.c(client), 'ENC14 Encargo ' || n, 'ENC14-' || n, 'active', 1, funcion, wo_req, ovr::smallint,
      pas, '2026-01-01', '2099-12-31', '2027-12-31',
      (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), pg_temp.s(3), pg_temp.s(8), pg_temp.s(3));
  IF appr IS NOT NULL THEN
    INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, risk_status, approved_at, approved_by)
    VALUES (pg_temp.w(n), pg_temp.e(n), 'BOB', 'High', appr, risk, CASE WHEN signed THEN now() END,
            CASE WHEN signed THEN pg_temp.s(8) END);
  END IF;
  PERFORM pg_temp.replica(false);
END $$;

-- Una hora del encargo n en la categoría k de ejecución: pending, approved, rejected, no_line, saved, withdrawn, forecast.
CREATE FUNCTION pg_temp.hour(n int, k text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_i   int := array_position(ARRAY['pending','approved','rejected','no_line','saved','withdrawn','forecast'], k);
  v_per uuid := ('be0de0f0-0000-4000-8000-' || lpad((n * 10 + v_i)::text, 12, '0'))::uuid;
  v_act uuid := ('ac0de0f0-0000-4000-8000-' || lpad(v_i::text, 12, '0'))::uuid;
BEGIN
  PERFORM pg_temp.replica(true);
  IF k <> 'forecast' THEN
    INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, submitted_at)
    VALUES (v_per, pg_temp.s(4), date '2030-01-07' + (n * 10 + v_i) * 7, v_i, 2100 + n,
            CASE WHEN k IN ('pending', 'approved', 'rejected', 'no_line') THEN now() END);
  END IF;
  INSERT INTO public.time_entries (date_worked, hours_logged, staff_id, engagement_id, activity_id, period_id, is_forecast)
  VALUES ('2026-01-05', 2, pg_temp.s(4), pg_temp.e(n), v_act, CASE WHEN k <> 'forecast' THEN v_per END, k = 'forecast');
  IF k IN ('pending', 'approved', 'rejected', 'withdrawn') THEN
    INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status)
    VALUES (v_per, pg_temp.e(n), v_act, CASE WHEN k = 'withdrawn' THEN 'pending' ELSE k END);
  END IF;
  PERFORM pg_temp.replica(false);
END $$;

CREATE FUNCTION pg_temp.fund(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.replica(true);
  INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
  VALUES (gen_random_uuid(), pg_temp.w(n), 100);
  PERFORM pg_temp.replica(false);
END $$;

CREATE FUNCTION pg_temp.installment(n int, st text, tipo text DEFAULT 'fee') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.replica(true);
  INSERT INTO public.wo_payment_plan (plan_id, wo_id) VALUES (pg_temp.w(n), pg_temp.w(n)) ON CONFLICT DO NOTHING;
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, status, installment_type)
  VALUES (pg_temp.w(n), pg_temp.w(n), 1, st, tipo);
  PERFORM pg_temp.replica(false);
END $$;

CREATE FUNCTION pg_temp.reversal(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.replica(true);
  INSERT INTO public.timesheet_reversal_requests (period_id, scope, engagement_id, requested_by, reason, status)
  VALUES (gen_random_uuid(), 'engagement', pg_temp.e(n), pg_temp.s(4), 'prueba', 'pending');
  PERFORM pg_temp.replica(false);
END $$;

-- Mensaje de error (NULL si entró) con los claims dados, como dueño: prueba los triggers sin RLS.
CREATE FUNCTION pg_temp.try(p_sub text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.act(p_sub);
  EXECUTE p_sql;
  PERFORM pg_temp.act(NULL);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.act(NULL);
  RETURN SQLERRM;
END $$;

-- Valor de una consulta escalar como authenticated; si falla, 'ERR: mensaje'.
CREATE FUNCTION pg_temp.val(p_sub text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.act(p_sub);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE p_sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERR: ' || SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.act(NULL);
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.rows(p_sub text, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  PERFORM pg_temp.act(p_sub);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql;
  GET DIAGNOSTICS v = ROW_COUNT;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.act(NULL);
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'ENC14 FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_want, p_got;
  END IF;
END $$;

CREATE FUNCTION pg_temp.expect_like(p_label text, p_got text, p_pattern text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_pattern THEN
    RAISE EXCEPTION 'ENC14 FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_pattern, p_got;
  END IF;
END $$;

CREATE FUNCTION pg_temp.preview(p_sub text, n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.val(p_sub, format('SELECT public.engagement_deletion_preview(%L)::text', pg_temp.e(n)))::jsonb $$;

-- delete_engagement con la huella dada (o la de una vista previa recién pedida). Devuelve el id o 'ERR: ...'.
CREATE FUNCTION pg_temp.del(p_sub text, n int, p_reason text DEFAULT 'motivo', p_rev text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.val(p_sub, format('SELECT public.delete_engagement(%L, %L, %L)::text', pg_temp.e(n), p_reason,
                                   COALESCE(p_rev, pg_temp.preview(p_sub, n) ->> 'revision', 'sin-huella'))) $$;

CREATE FUNCTION pg_temp.del_client(n int, p_reason text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.val(pg_temp.u(1), format('SELECT public.delete_client(%L, %L::uuid[], %L)::text', pg_temp.c(n),
    ARRAY(SELECT engagement_id FROM public.engagements WHERE client_id = pg_temp.c(n)), p_reason)) $$;

CREATE FUNCTION pg_temp.alive(n int) RETURNS text LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.engagements WHERE engagement_id = pg_temp.e(n))::text $$;

SELECT pg_temp.client(1);

-- ═════ E. Edición ═══════════════════════════════════════════════════════════════════════════
DO $$
DECLARE
  r record; v_n int; v_u int; v_want text; v_got text; v_state smallint;
BEGIN
  -- Derivados (101..108) y forzados (111..118), un encargo por estado.
  PERFORM pg_temp.mk(101, NULL);
  PERFORM pg_temp.mk(102, NULL, 'Pending_Approval', 'Pending', true);
  PERFORM pg_temp.mk(103, NULL, 'Pending_Approval', 'Approved');
  PERFORM pg_temp.mk(104, NULL, 'Approved', 'Approved', true);
  PERFORM pg_temp.mk(105, NULL, 'Approved', 'Emergency_Approved', true);
  PERFORM pg_temp.mk(106, 6);
  PERFORM pg_temp.mk(107, 7);
  PERFORM pg_temp.mk(108, NULL, 'Rejected');
  FOR v_n IN 1..8 LOOP PERFORM pg_temp.mk(110 + v_n, v_n); END LOOP;

  FOR r IN
    SELECT e.engagement_id, (right(e.engagement_code, 3)::int % 10) AS st,
           public.effective_engagement_state(e.engagement_state_override, e.work_order_required, w.wo_id,
             w.approval_status::text, w.risk_status, w.approved_at, e.funcion, e.partner_approval_status) AS eff
      FROM public.engagements e LEFT JOIN public.work_orders w ON w.engagement_id = e.engagement_id
     WHERE e.client_id = pg_temp.c(1)
  LOOP
    PERFORM pg_temp.expect('E1 estado efectivo ' || r.engagement_id, r.eff::text, r.st::text);
    FOREACH v_u IN ARRAY ARRAY[3, 5, 6] LOOP
      v_got := pg_temp.try(pg_temp.u(v_u), format('UPDATE public.engagements SET engagement_name = engagement_name || %L WHERE engagement_id = %L', '.', r.engagement_id));
      IF r.st IN (1, 8) THEN
        PERFORM pg_temp.expect(format('E1 estado %s, usuario %s edita', r.st, v_u), v_got, NULL);
      ELSE
        v_want := CASE WHEN r.st = 7 THEN 'ENGAGEMENT_FINALIZED_LOCKED%' ELSE 'ENGAGEMENT_STATE_LOCKED%' END;
        PERFORM pg_temp.expect_like(format('E3 estado %s, usuario %s bloqueado', r.st, v_u), v_got, v_want);
      END IF;
    END LOOP;
    PERFORM pg_temp.expect('E1 admin edita estado ' || r.st,
      pg_temp.try(pg_temp.u(1), format('UPDATE public.engagements SET engagement_name = engagement_name || %L WHERE engagement_id = %L', '.', r.engagement_id)), NULL);
  END LOOP;

  -- UPDATE real como authenticated (RLS + trigger).
  PERFORM pg_temp.expect('E3 UPDATE directo en Pendiente',
    pg_temp.rows(pg_temp.u(3), format('UPDATE public.engagements SET engagement_name = %L WHERE engagement_id = %L', 'x', pg_temp.e(101)))::text, '1');
  PERFORM pg_temp.expect_like('E3 UPDATE directo en Aprobado',
    pg_temp.val(pg_temp.u(3), format('UPDATE public.engagements SET engagement_name = %L WHERE engagement_id = %L RETURNING 1', 'x', pg_temp.e(104))),
    'ERR: ENGAGEMENT_STATE_LOCKED%');

  -- E2: vuelve a 1 o a 8 y se recupera la edición; también un no-Cliente firmado forzado a Pendiente.
  PERFORM pg_temp.try(pg_temp.u(1), format('UPDATE public.engagements SET engagement_state_override = 1 WHERE engagement_id = %L', pg_temp.e(114)));
  PERFORM pg_temp.expect('E2 recupera en 1', pg_temp.try(pg_temp.u(3), format('UPDATE public.engagements SET engagement_name = %L WHERE engagement_id = %L', 'r1', pg_temp.e(114))), NULL);
  PERFORM pg_temp.try(pg_temp.u(1), format('UPDATE public.engagements SET engagement_state_override = 8 WHERE engagement_id = %L', pg_temp.e(113)));
  PERFORM pg_temp.expect('E2 recupera en 8', pg_temp.try(pg_temp.u(3), format('UPDATE public.engagements SET engagement_name = %L WHERE engagement_id = %L', 'r8', pg_temp.e(113))), NULL);
  PERFORM pg_temp.mk(120, 1, NULL, 'Pending', false, 2, false, 1, 'approved');
  PERFORM pg_temp.expect('E2 no-Cliente firmado y forzado a Pendiente',
    pg_temp.try(pg_temp.u(3), format('UPDATE public.engagements SET engagement_name = %L WHERE engagement_id = %L', 'nc', pg_temp.e(120))), NULL);

  -- E4: firma del Socio por su RPC; aprobado, el gerente queda en solo lectura.
  PERFORM pg_temp.mk(121, NULL, NULL, 'Pending', false, 2, false, 1, 'pending');
  PERFORM pg_temp.val(pg_temp.u(8), format('SELECT public.decide_engagement_partner_approval(%L, true, NULL)::text', pg_temp.e(121)));
  PERFORM pg_temp.expect('E4 quedó firmado',
    (SELECT partner_approval_status::text FROM public.engagements WHERE engagement_id = pg_temp.e(121)), 'approved');
  PERFORM pg_temp.expect_like('E4 gerente bloqueado tras la firma',
    pg_temp.try(pg_temp.u(3), format('UPDATE public.engagements SET engagement_name = %L WHERE engagement_id = %L', 'f', pg_temp.e(121))),
    'ENGAGEMENT_STATE_LOCKED%');

  -- E5: Cliente sin OT = Aprobado.
  PERFORM pg_temp.mk(122, NULL, NULL, 'Pending', false, 1, false);
  PERFORM pg_temp.expect_like('E5 Cliente sin OT bloqueado',
    pg_temp.try(pg_temp.u(3), format('UPDATE public.engagements SET engagement_name = %L WHERE engagement_id = %L', 's', pg_temp.e(122))),
    'ENGAGEMENT_STATE_LOCKED%');
  PERFORM pg_temp.expect('E5 nadie lo elimina', pg_temp.preview(pg_temp.u(1), 122) ->> 'reason', 'ENG_DELETE_STATE');

  -- E6: el cron (sin sesión) sigue finalizando.
  PERFORM pg_temp.mk(123, NULL, 'Approved', 'Approved', true);
  PERFORM pg_temp.replica(true);
  UPDATE public.engagements SET end_date = current_date - 40 WHERE engagement_id = pg_temp.e(123);
  PERFORM pg_temp.replica(false);
  PERFORM public.finalize_due_engagements();
  PERFORM pg_temp.expect('E6 cron finaliza',
    (SELECT engagement_state_override::text FROM public.engagements WHERE engagement_id = pg_temp.e(123)), '7');
  RAISE NOTICE 'PASS — E: edición por estado y rol, recuperación, firma, Cliente sin OT y cron';
END $$;

-- ═════ A. Asignaciones ══════════════════════════════════════════════════════════════════════
DO $$
DECLARE v_n int; v_id uuid; v_row text;
BEGIN
  FOR v_n IN 101..108 LOOP
    v_id := gen_random_uuid();
    v_row := jsonb_build_array(jsonb_build_object('assignment_id', v_id, 'staff_id', pg_temp.s(4),
      'category_id', 'c0de0f00-ca70-4000-8000-000000000001', 'start_date', '2026-02-01', 'end_date', '2026-03-01',
      'hours_per_week', 10, 'allocation_percent', 25))::text;
    PERFORM pg_temp.expect_like('A1 alta ' || v_n, pg_temp.val(pg_temp.u(3),
      format('SELECT public.save_engagement_assignments(%L, %L::jsonb, ARRAY[]::uuid[])::text', pg_temp.e(v_n), v_row)), '[%');
    PERFORM pg_temp.expect_like('A1 cambio ' || v_n, pg_temp.val(pg_temp.u(3),
      format('SELECT public.save_engagement_assignments(%L, %L::jsonb, ARRAY[]::uuid[])::text', pg_temp.e(v_n),
             replace(v_row, '"hours_per_week": 10', '"hours_per_week": 12'))), '[%');
    PERFORM pg_temp.val(pg_temp.u(3),
      format('SELECT public.save_engagement_assignments(%L, ''[]''::jsonb, ARRAY[%L]::uuid[])::text', pg_temp.e(v_n), v_id));
    PERFORM pg_temp.expect('A1 baja ' || v_n,
      (SELECT (deleted_at IS NOT NULL)::text || '|' || hours_per_week FROM public.engagement_assignments WHERE assignment_id = v_id), 'true|12');
    PERFORM pg_temp.expect_like('A2 sin permiso ' || v_n, pg_temp.val(pg_temp.u(7),
      format('SELECT public.save_engagement_assignments(%L, %L::jsonb, ARRAY[]::uuid[])::text', pg_temp.e(v_n), v_row)), 'ERR: EAS_DENIED%');
  END LOOP;
  RAISE NOTICE 'PASS — A: asignaciones en los 8 estados; sin permiso, rechazo';
END $$;

-- ═════ D. Eliminación ═══════════════════════════════════════════════════════════════════════
DO $$
DECLARE v_n int; v jsonb; v_k text;
BEGIN
  PERFORM pg_temp.mk(201); PERFORM pg_temp.mk(202); PERFORM pg_temp.mk(203); PERFORM pg_temp.mk(204);
  PERFORM pg_temp.expect('D1 creador', pg_temp.del(pg_temp.u(3), 201), pg_temp.e(201)::text);
  PERFORM pg_temp.expect('D2 admin con ficha', pg_temp.del(pg_temp.u(1), 202), pg_temp.e(202)::text);
  PERFORM pg_temp.expect('D2 admin sin ficha', pg_temp.del(pg_temp.u(2), 203), pg_temp.e(203)::text);
  v := pg_temp.preview(pg_temp.u(8), 204);
  PERFORM pg_temp.expect('D3 tercero visible', concat_ws('|', v ->> 'can_delete', v ->> 'reason', COALESCE(v ->> 'summary', '-'), COALESCE(v ->> 'revision', '-')),
    'false|ENG_DELETE_FORBIDDEN|-|-');
  PERFORM pg_temp.expect_like('D3 tercero visible no borra', pg_temp.del(pg_temp.u(8), 204), 'ERR: ENG_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect('D3 no visible', pg_temp.preview(pg_temp.u(7), 204) ->> 'reason', 'ENG_NOT_FOUND');
  PERFORM pg_temp.expect_like('D3 no visible no borra', pg_temp.del(pg_temp.u(7), 204), 'ERR: ENG_NOT_FOUND%');
  PERFORM pg_temp.expect('D3 sigue', pg_temp.alive(204), 'true');

  FOR v_n IN 2..7 LOOP
    PERFORM pg_temp.mk(203 + v_n, v_n);
    PERFORM pg_temp.expect_like('D4 admin, estado ' || v_n, pg_temp.del(pg_temp.u(1), 203 + v_n), 'ERR: ENG_DELETE_STATE%');
  END LOOP;

  v_n := 211;
  FOREACH v_k IN ARRAY ARRAY['pending', 'approved', 'rejected'] LOOP
    PERFORM pg_temp.mk(v_n); PERFORM pg_temp.hour(v_n, v_k);
    PERFORM pg_temp.expect_like('D5 horas ' || v_k, pg_temp.del(pg_temp.u(1), v_n), 'ERR: ENG_HAS_HOURS%');
    v_n := v_n + 1;
  END LOOP;

  PERFORM pg_temp.mk(214);
  FOREACH v_k IN ARRAY ARRAY['saved', 'withdrawn', 'no_line', 'forecast'] LOOP PERFORM pg_temp.hour(214, v_k); END LOOP;
  v := pg_temp.preview(pg_temp.u(3), 214);
  PERFORM pg_temp.expect('D6 resumen', concat_ws('|', v ->> 'can_delete', (v -> 'summary' ->> 'hours')::numeric::int,
    v -> 'summary' ->> 'people', (v -> 'summary' ->> 'forecast_hours')::numeric::int), 'true|6|1|2');
  PERFORM pg_temp.expect('D6 elimina', pg_temp.del(pg_temp.u(3), 214), pg_temp.e(214)::text);

  PERFORM pg_temp.mk(215, NULL, 'Draft'); PERFORM pg_temp.fund(215);
  PERFORM pg_temp.expect_like('D7 solicitud de fondos', pg_temp.del(pg_temp.u(1), 215), 'ERR: ENG_HAS_FUNDS%');
  PERFORM pg_temp.mk(216, NULL, 'Draft');
  PERFORM pg_temp.replica(true);
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency)
  VALUES (gen_random_uuid(), pg_temp.w(216), '2026-01-05', 10, 'BOB');
  PERFORM pg_temp.replica(false);
  PERFORM pg_temp.expect_like('D7 gasto de fondos', pg_temp.del(pg_temp.u(1), 216), 'ERR: ENG_HAS_FUNDS%');

  PERFORM pg_temp.mk(217, NULL, 'Draft'); PERFORM pg_temp.installment(217, 'Invoiced');
  PERFORM pg_temp.mk(218, NULL, 'Draft'); PERFORM pg_temp.installment(218, 'Completed');
  PERFORM pg_temp.mk(219, NULL, 'Draft'); PERFORM pg_temp.installment(219, 'Pending', 'expense_reimbursement');
  FOR v_n IN 217..219 LOOP
    PERFORM pg_temp.expect_like('D8 cobranza ' || v_n, pg_temp.del(pg_temp.u(1), v_n), 'ERR: ENG_HAS_COLLECTIONS%');
  END LOOP;

  PERFORM pg_temp.mk(220); PERFORM pg_temp.reversal(220);
  PERFORM pg_temp.expect_like('D9 reversión', pg_temp.del(pg_temp.u(1), 220), 'ERR: ENG_HAS_REVERSALS%');

  -- D9 semana: la solicitud no guarda el encargo y, ejecutada, sus horas vuelven a quedar como guardadas.
  PERFORM pg_temp.mk(221); PERFORM pg_temp.hour(221, 'approved');
  PERFORM pg_temp.val(pg_temp.u(1), format('SELECT public.execute_timesheet_reversal(%L, ''week'', NULL, ''prueba'')::text',
    (SELECT period_id FROM public.time_entries WHERE engagement_id = pg_temp.e(221))));
  PERFORM pg_temp.expect('D9 semana ejecutada deja la hora guardada',
    (SELECT bucket FROM dashboard_internal.v_execution_hours WHERE engagement_id = pg_temp.e(221)), 'saved');
  PERFORM pg_temp.expect_like('D9 reversión de semana', pg_temp.del(pg_temp.u(1), 221), 'ERR: ENG_HAS_REVERSALS%');
  RAISE NOTICE 'PASS — D: identidad, estado, horas, fondos, cobranza y reversiones';
END $$;

-- ═════ V y R. Datos vinculados y registro ═══════════════════════════════════════════════════
DO $$
DECLARE v_time uuid; v_per uuid;
BEGIN
  PERFORM pg_temp.mk(230, NULL, 'Draft');
  PERFORM pg_temp.hour(230, 'saved');
  PERFORM pg_temp.mk(232);
  SELECT time_id, period_id INTO v_time, v_per FROM public.time_entries WHERE engagement_id = pg_temp.e(230);
  PERFORM pg_temp.replica(true);
  INSERT INTO public.wo_budget_lines (wo_id, category_id, budgeted_hours, standard_rate)
  VALUES (pg_temp.w(230), 'c0de0f00-ca70-4000-8000-000000000001', 10, 100);
  INSERT INTO public.activity_worksheets (id, engagement_id, wo_id, version) VALUES (pg_temp.e(230), pg_temp.e(230), pg_temp.w(230), 1);
  INSERT INTO public.activity_worksheet_cells (worksheet_id, category_id, activity_id, budget_hours)
  VALUES (pg_temp.e(230), 'c0de0f00-ca70-4000-8000-000000000001', gen_random_uuid(), 5);
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, start_date, end_date, category_id)
  VALUES (pg_temp.e(230), pg_temp.s(4), '2026-02-01', '2026-03-01', 'c0de0f00-ca70-4000-8000-000000000001');
  INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at, ended_at, is_imported, imported_to_time_id)
  VALUES (pg_temp.s(4), pg_temp.e(230), gen_random_uuid(), now(), now(), true, v_time),
         (pg_temp.s(4), pg_temp.e(230), gen_random_uuid(), now(), now(), false, NULL);
  -- V4: línea aprobada sin horas. V5: otro encargo de la misma boleta.
  INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status)
  VALUES (v_per, pg_temp.e(230), gen_random_uuid(), 'approved');
  INSERT INTO public.time_entries (date_worked, hours_logged, staff_id, engagement_id, activity_id, period_id)
  VALUES ('2026-01-06', 3, pg_temp.s(4), pg_temp.e(232), gen_random_uuid(), v_per);
  -- R4: avisos pendientes del encargo y de su OT.
  INSERT INTO public.notifications (notification_id, recipient_staff_id, type_key, entity_id)
  VALUES (gen_random_uuid(), pg_temp.s(3), 'client.activated', pg_temp.w(230)::text);
  INSERT INTO public.notification_emails (dedupe_key, recipient_staff_id, to_email, type_key, entity_id, status)
  VALUES ('enc14-230', pg_temp.s(3), 'enc14-3@ruizmier.com', 'client.activated', pg_temp.e(230)::text, 'pending');
  PERFORM pg_temp.replica(false);
  PERFORM pg_temp.installment(230, 'Pending');

  PERFORM pg_temp.expect_like('V2 temporizador importado protegido fuera',
    pg_temp.try(NULL, format('DELETE FROM public.timer_entries WHERE engagement_id = %L AND is_imported', pg_temp.e(230))),
    'Cannot delete imported timer entry%');
  PERFORM pg_temp.expect('V1 elimina', pg_temp.del(pg_temp.u(3), 230, '  motivo 230  '), pg_temp.e(230)::text);
  PERFORM pg_temp.expect('V2 la marca queda limpia', COALESCE(current_setting('app.engagement_deletion', true), ''), '');
  PERFORM pg_temp.expect('V1 no queda nada', concat_ws('|',
    (SELECT count(*) FROM public.engagements WHERE engagement_id = pg_temp.e(230)),
    (SELECT count(*) FROM public.work_orders WHERE wo_id = pg_temp.w(230)),
    (SELECT count(*) FROM public.wo_budget_lines WHERE wo_id = pg_temp.w(230)),
    (SELECT count(*) FROM public.wo_payment_plan WHERE wo_id = pg_temp.w(230)),
    (SELECT count(*) FROM public.wo_payment_installments WHERE wo_id = pg_temp.w(230)),
    (SELECT count(*) FROM public.activity_worksheets WHERE engagement_id = pg_temp.e(230)),
    (SELECT count(*) FROM public.activity_worksheet_cells WHERE worksheet_id = pg_temp.e(230)),
    (SELECT count(*) FROM public.engagement_assignments WHERE engagement_id = pg_temp.e(230)),
    (SELECT count(*) FROM public.time_entries WHERE engagement_id = pg_temp.e(230)),
    (SELECT count(*) FROM public.timesheet_line_approvals WHERE engagement_id = pg_temp.e(230)),
    (SELECT count(*) FROM public.timer_entries WHERE engagement_id = pg_temp.e(230))), '0|0|0|0|0|0|0|0|0|0|0');
  PERFORM pg_temp.expect('V5 el otro encargo de la boleta queda', (SELECT count(*)::text FROM public.time_entries WHERE period_id = v_per), '1');

  PERFORM pg_temp.expect('R2 copia, motivo, usuario y origen', (SELECT concat_ws('|', reason, origin, deleted_by_email,
      deleted_by_name, wo_id, effective_state, jsonb_array_length(snapshot -> 'time_entries'),
      jsonb_array_length(snapshot -> 'line_approvals'), jsonb_array_length(snapshot -> 'timers'),
      jsonb_array_length(snapshot -> 'worksheet_cells'), (deleted_at IS NOT NULL)::text)
      FROM public.engagement_deletions WHERE engagement_id = pg_temp.e(230)),
    concat_ws('|', 'motivo 230', 'engagement', 'enc14-3@ruizmier.com', 'ENC14 Staff3', pg_temp.w(230), 1, 1, 1, 2, 1, 'true'));
  PERFORM pg_temp.expect('R3 lo lee el admin', pg_temp.val(pg_temp.u(1), format('SELECT count(*) FROM public.engagement_deletions WHERE engagement_id = %L', pg_temp.e(230))), '1');
  PERFORM pg_temp.expect('R3 no lo lee el gerente', pg_temp.val(pg_temp.u(3), 'SELECT count(*) FROM public.engagement_deletions'), '0');
  PERFORM pg_temp.expect_like('R3 nadie escribe', pg_temp.val(pg_temp.u(1),
    'DELETE FROM public.engagement_deletions RETURNING 1'), 'ERR: permission denied%');
  PERFORM pg_temp.expect('R4 pendientes limpiados',
    (SELECT count(*)::text FROM public.notification_emails WHERE dedupe_key = 'enc14-230')
    || '|' || (SELECT count(*) FROM public.notifications WHERE type_key = 'client.activated' AND entity_id = pg_temp.w(230)::text), '0|0');
  PERFORM pg_temp.expect('R4 aviso engagement.deleted', (SELECT (count(*) > 0)::text FROM public.notifications
     WHERE type_key = 'engagement.deleted' AND entity_id = pg_temp.e(230)::text), 'true');

  -- V3: OT en aprobación con plan de pagos (el guard del TC no frena la cascada).
  PERFORM pg_temp.mk(231, NULL, 'Pending_Approval'); PERFORM pg_temp.installment(231, 'Pending');
  PERFORM pg_temp.expect('V3 OT enviada con plan', pg_temp.del(pg_temp.u(3), 231), pg_temp.e(231)::text);

  PERFORM pg_temp.mk(240);
  PERFORM pg_temp.expect_like('R1 sin motivo', pg_temp.del(pg_temp.u(3), 240, NULL), 'ERR: ENG_REASON_INVALID%');
  PERFORM pg_temp.expect_like('R1 vacío', pg_temp.del(pg_temp.u(3), 240, ''), 'ERR: ENG_REASON_INVALID%');
  PERFORM pg_temp.expect_like('R1 espacios', pg_temp.del(pg_temp.u(3), 240, '    '), 'ERR: ENG_REASON_INVALID%');
  PERFORM pg_temp.expect_like('R1 501', pg_temp.del(pg_temp.u(3), 240, repeat('x', 501)), 'ERR: ENG_REASON_INVALID%');
  PERFORM pg_temp.expect_like('R1 tabulaciones y saltos', pg_temp.del(pg_temp.u(3), 240, E'\t\n\r \t'), 'ERR: ENG_REASON_INVALID%');
  PERFORM pg_temp.expect_like('R1 la tabla rechaza un motivo en blanco', pg_temp.try(NULL, format(
    'INSERT INTO public.engagement_deletions (engagement_id, engagement_name, client_id, effective_state, snapshot, reason,
       origin, deleted_by_auth_user_id, deleted_by_email) VALUES (%L, %L, %L, 1, %L, E''\t\n'', %L, %L, %L)',
    pg_temp.e(240), 'x', pg_temp.c(1), '{}', 'engagement', pg_temp.u(1), 'x@ruizmier.com')), '%engagement_deletions_reason_check%');
  PERFORM pg_temp.mk(242);
  PERFORM pg_temp.expect('R1 recorta los blancos', pg_temp.del(pg_temp.u(3), 242, E'\t motivo 242 \n'), pg_temp.e(242)::text);
  PERFORM pg_temp.expect('R1 guarda el motivo recortado',
    (SELECT reason FROM public.engagement_deletions WHERE engagement_id = pg_temp.e(242)), 'motivo 242');
  PERFORM pg_temp.expect('R1 500', pg_temp.del(pg_temp.u(3), 240, repeat('x', 500)), pg_temp.e(240)::text);
  PERFORM pg_temp.mk(241);
  PERFORM pg_temp.expect('R1 1 carácter', pg_temp.del(pg_temp.u(3), 241, 'x'), pg_temp.e(241)::text);
  RAISE NOTICE 'PASS — V y R: cascada completa, temporizadores, registro, avisos y motivo';
END $$;

-- ═════ T. Transacción ═══════════════════════════════════════════════════════════════════════
CREATE FUNCTION pg_temp.reject_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'FIXTURE_REJECT'; END $f$;

DO $$
DECLARE v_rev text; v_n int;
BEGIN
  FOR v_n IN 250..254 LOOP PERFORM pg_temp.mk(v_n, NULL, 'Draft'); END LOOP;
  v_rev := pg_temp.preview(pg_temp.u(3), 250) ->> 'revision';
  PERFORM pg_temp.try(pg_temp.u(1), format('UPDATE public.engagements SET engagement_state_override = 4 WHERE engagement_id = %L', pg_temp.e(250)));
  PERFORM pg_temp.expect_like('T1 cambió el estado', pg_temp.del(pg_temp.u(3), 250, 'm', v_rev), 'ERR: ENG_DELETE_STATE%');
  v_rev := pg_temp.preview(pg_temp.u(3), 251) ->> 'revision';
  PERFORM pg_temp.hour(251, 'approved');
  PERFORM pg_temp.expect_like('T1 aparece una hora', pg_temp.del(pg_temp.u(3), 251, 'm', v_rev), 'ERR: ENG_HAS_HOURS%');
  v_rev := pg_temp.preview(pg_temp.u(3), 252) ->> 'revision';
  PERFORM pg_temp.fund(252);
  PERFORM pg_temp.expect_like('T1 aparece un fondo', pg_temp.del(pg_temp.u(3), 252, 'm', v_rev), 'ERR: ENG_HAS_FUNDS%');
  v_rev := pg_temp.preview(pg_temp.u(3), 253) ->> 'revision';
  PERFORM pg_temp.installment(253, 'Invoiced');
  PERFORM pg_temp.expect_like('T1 aparece una cuota facturada', pg_temp.del(pg_temp.u(3), 253, 'm', v_rev), 'ERR: ENG_HAS_COLLECTIONS%');

  PERFORM pg_temp.hour(254, 'saved');
  v_rev := pg_temp.preview(pg_temp.u(3), 254) ->> 'revision';
  PERFORM pg_temp.replica(true);
  UPDATE public.time_entries SET hours_logged = 5 WHERE engagement_id = pg_temp.e(254);
  PERFORM pg_temp.replica(false);
  PERFORM pg_temp.expect_like('T2 cambió una hora guardada', pg_temp.del(pg_temp.u(3), 254, 'm', v_rev), 'ERR: ENG_DELETION_CHANGED%');

  EXECUTE 'CREATE TRIGGER zz_enc14_reject BEFORE DELETE ON public.engagements FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_delete()';
  PERFORM pg_temp.expect_like('T4 fallo al final', pg_temp.del(pg_temp.u(3), 254), 'ERR: FIXTURE_REJECT%');
  EXECUTE 'DROP TRIGGER zz_enc14_reject ON public.engagements';
  PERFORM pg_temp.expect('T4 nada cambió', concat_ws('|', pg_temp.alive(254),
    (SELECT count(*) FROM public.time_entries WHERE engagement_id = pg_temp.e(254)),
    (SELECT count(*) FROM public.work_orders WHERE engagement_id = pg_temp.e(254)),
    (SELECT count(*) FROM public.engagement_deletions WHERE engagement_id = pg_temp.e(254))), 'true|1|1|0');

  PERFORM pg_temp.expect('T5 DELETE directo del admin: 0 filas',
    pg_temp.rows(pg_temp.u(1), format('DELETE FROM public.engagements WHERE engagement_id = %L', pg_temp.e(254)))::text, '0');
  PERFORM pg_temp.expect('T5 DELETE directo del creador: 0 filas',
    pg_temp.rows(pg_temp.u(3), format('DELETE FROM public.engagements WHERE engagement_id = %L', pg_temp.e(254)))::text, '0');

  PERFORM pg_temp.expect('T3 primera llamada', pg_temp.del(pg_temp.u(3), 254), pg_temp.e(254)::text);
  PERFORM pg_temp.expect_like('T3 segunda llamada', pg_temp.del(pg_temp.u(3), 254), 'ERR: ENG_NOT_FOUND%');
  RAISE NOTICE 'PASS — T: revalidación, huella, atomicidad, DELETE directo y reintento';
END $$;

-- ═════ C. Cliente ═══════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v_n int; v jsonb;
BEGIN
  FOR v_n IN 2..17 LOOP PERFORM pg_temp.client(v_n); END LOOP;

  PERFORM pg_temp.mk(301, 1, NULL, 'Pending', false, 1, true, 2);
  PERFORM pg_temp.mk(302, 8, NULL, 'Pending', false, 1, true, 2);
  PERFORM pg_temp.expect('C1 Pendiente y Rechazado', pg_temp.del_client(2, 'baja del cliente'), pg_temp.c(2)::text);
  PERFORM pg_temp.expect('C1 registro por encargo', (SELECT concat_ws('|', count(*), min(origin), min(reason))
     FROM public.engagement_deletions WHERE client_id = pg_temp.c(2)), '2|client|baja del cliente');

  -- C2: estados 2..7 en los clientes 3..8.
  FOR v_n IN 2..7 LOOP
    PERFORM pg_temp.mk(301 + v_n, v_n, NULL, 'Pending', false, 1, true, v_n + 1);
    PERFORM pg_temp.expect_like('C2 estado ' || v_n, pg_temp.del_client(v_n + 1, 'm'), 'ERR: CLIENT_HAS_BLOCKING_ENGAGEMENTS%(state)%');
  END LOOP;

  PERFORM pg_temp.mk(309, 1, NULL, 'Pending', false, 1, true, 9);   PERFORM pg_temp.hour(309, 'pending');
  PERFORM pg_temp.mk(310, 1, NULL, 'Pending', false, 1, true, 10);  PERFORM pg_temp.reversal(310);
  PERFORM pg_temp.mk(311, 1, 'Draft', 'Pending', false, 1, true, 11); PERFORM pg_temp.fund(311);
  PERFORM pg_temp.mk(312, 1, 'Draft', 'Pending', false, 1, true, 12); PERFORM pg_temp.installment(312, 'Invoiced');
  PERFORM pg_temp.expect_like('C3 horas', pg_temp.del_client(9, 'm'), 'ERR: CLIENT_HAS_BLOCKING_ENGAGEMENTS%(hours)%');
  PERFORM pg_temp.expect_like('C3 reversiones', pg_temp.del_client(10, 'm'), 'ERR: CLIENT_HAS_BLOCKING_ENGAGEMENTS%(reversals)%');
  PERFORM pg_temp.expect_like('C3 fondos', pg_temp.del_client(11, 'm'), 'ERR: CLIENT_HAS_BLOCKING_ENGAGEMENTS%(funds)%');
  PERFORM pg_temp.expect_like('C3 cobranza', pg_temp.del_client(12, 'm'), 'ERR: CLIENT_HAS_BLOCKING_ENGAGEMENTS%(collections)%');
  PERFORM pg_temp.mk(317, 1, NULL, 'Pending', false, 1, true, 17); PERFORM pg_temp.hour(317, 'approved');
  PERFORM pg_temp.val(pg_temp.u(1), format('SELECT public.execute_timesheet_reversal(%L, ''week'', NULL, ''prueba'')::text',
    (SELECT period_id FROM public.time_entries WHERE engagement_id = pg_temp.e(317))));
  PERFORM pg_temp.expect_like('C3 reversión de semana', pg_temp.del_client(17, 'm'), 'ERR: CLIENT_HAS_BLOCKING_ENGAGEMENTS%(reversals)%');

  PERFORM pg_temp.mk(313, 1, NULL, 'Pending', false, 1, true, 13); PERFORM pg_temp.hour(313, 'saved');
  PERFORM pg_temp.replica(true);
  INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at, ended_at, is_imported)
  VALUES (pg_temp.s(4), pg_temp.e(313), gen_random_uuid(), now(), now(), true);
  PERFORM pg_temp.replica(false);
  v := pg_temp.val(pg_temp.u(1), format('SELECT public.client_deletion_preview(%L)::text', pg_temp.c(13)))::jsonb;
  PERFORM pg_temp.expect('C4 vista previa con horas y personas', concat_ws('|', v ->> 'can_delete',
    (v -> 'engagements' -> 0 ->> 'hours')::numeric::int, v -> 'engagements' -> 0 ->> 'people'), 'true|2|1');
  PERFORM pg_temp.expect('C4 horas guardadas y temporizador no bloquean', pg_temp.del_client(13, 'm'), pg_temp.c(13)::text);

  PERFORM pg_temp.mk(314, 1, NULL, 'Pending', false, 1, true, 14);
  PERFORM pg_temp.expect_like('C5 sin motivo', pg_temp.del_client(14, NULL), 'ERR: CLIENT_REASON_REQUIRED%');
  PERFORM pg_temp.expect_like('C5 en blanco', pg_temp.del_client(14, '   '), 'ERR: CLIENT_REASON_REQUIRED%');
  PERFORM pg_temp.expect_like('C5 501', pg_temp.del_client(14, repeat('x', 501)), 'ERR: CLIENT_REASON_REQUIRED%');
  PERFORM pg_temp.expect_like('C5 tabulaciones y saltos', pg_temp.del_client(14, E'\t\n\r'), 'ERR: CLIENT_REASON_REQUIRED%');
  PERFORM pg_temp.expect('C5 sigue', pg_temp.alive(314), 'true');
  PERFORM pg_temp.expect('C5 sin encargos no exige motivo', pg_temp.del_client(15, NULL), pg_temp.c(15)::text);

  PERFORM pg_temp.mk(315, 1, NULL, 'Pending', false, 1, true, 16);
  PERFORM pg_temp.mk(316, 6, NULL, 'Pending', false, 1, true, 16);
  PERFORM pg_temp.expect_like('C6 uno bloquea', pg_temp.del_client(16, 'm'), 'ERR: CLIENT_HAS_BLOCKING_ENGAGEMENTS%ENC14-316%');
  PERFORM pg_temp.expect('C6 no se borró nada', pg_temp.alive(315) || pg_temp.alive(316), 'truetrue');
  RAISE NOTICE 'PASS — C: eliminación mediante cliente';
END $$;

-- ═════ P. Privilegios ═══════════════════════════════════════════════════════════════════════
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['engagement_deletion_block_reason(uuid)', 'engagement_deletion_check(uuid)',
    'engagement_deletion_content(uuid)', 'engagement_deletion_summary(uuid)', 'engagement_deletion_revision(uuid)',
    'engagement_deletion_lock(uuid)', 'engagement_deletion_execute(uuid, text, text)'] LOOP
    IF has_function_privilege('anon', 'public.' || f, 'EXECUTE') OR has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') THEN
      RAISE EXCEPTION 'ENC14 FAIL — P: % está expuesta', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['engagement_deletion_preview(uuid)', 'delete_engagement(uuid, text, text)',
    'delete_client(uuid, uuid[], text)'] LOOP
    IF has_function_privilege('anon', 'public.' || f, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') THEN
      RAISE EXCEPTION 'ENC14 FAIL — P: privilegios de %', f;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS — P: privilegios';
END $$;

DO $$ BEGIN RAISE NOTICE 'ENGAGEMENT EDIT AND DELETION: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
