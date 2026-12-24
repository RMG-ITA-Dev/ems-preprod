-- Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md). Corre desde supabase/tests/local/run-rls-tests.sh.
-- Transacción única, SIEMPRE hace ROLLBACK. Salida de éxito: "CLIENT DELETION: ALL CHECKS PASSED (rolled back)".
--
-- Bajo prueba (cada llamada con el JWT del usuario y SET LOCAL ROLE authenticated, salvo donde se dice otro rol):
--   1. Matriz: admin elimina en cualquier estado; el creador solo su cliente Inactivo (no Pendiente ni Activo) y sin
--      encargos; nadie más. Un admin sin fila en staff elimina y queda su correo. Ver un cliente ajeno no da permiso de eliminarlo.
--   2. Encargos (solo admin, Reporte 14): Pendiente y Rechazado sin historial caen en cascada con todo lo que cuelga; cualquier
--      otro estado (Cancelado incluido), horas pendientes/aprobadas/rechazadas, reversiones, fondos o cobranza bloquean y nombran
--      el encargo. Con encargos, delete_client exige un motivo.
--   3. Vista previa: mismo veredicto que delete_client, sin borrar; la lista de encargos solo para el admin.
--   4. Registro en client_deletions, limpieza de avisos client.pending_activation, atomicidad y segunda llamada.
--   5. RLS y ACL: DELETE directo da 0 filas (también admin); registro solo lo lee admin; anon y las funciones internas.
--
-- Mundo (prefijo de0d): Sociedad A = Ruizmier Pelaez, B = Ruizmier Jauregui (seed).
--   U1 admin (con staff) · U2 admin SIN staff · U3 manager A (crea) · U4 manager A (otro) · U5 collections_analyst B
-- Los fixtures se cargan con session_replication_role = replica: sin triggers ni FK de alta, para armar estados e
-- historial sin recorrer cada flujo. Se vuelve a origin antes de cualquier llamada bajo prueba.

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
    SELECT ('a0de0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'eliminar-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      FROM generate_series(1, 5) n
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0de0d00-0000-4000-8000-000000000001', 'admin',   'admin'),
  ('a0de0d00-0000-4000-8000-000000000002', 'admin',   'admin'),
  ('a0de0d00-0000-4000-8000-000000000003', 'manager', 'manager'),
  ('a0de0d00-0000-4000-8000-000000000004', 'manager', 'manager'),
  ('a0de0d00-0000-4000-8000-000000000005', 'staff',   'collections_analyst')
ON CONFLICT DO NOTHING;

-- U2 no tiene fila en staff.
INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
SELECT ('50de0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       ('a0de0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       'ELIM', 'Staff' || n, 'eliminar-' || n || '@ruizmier.com', true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society
         WHERE name = CASE WHEN n = 5 THEN 'Ruizmier Jauregui S.R.L.' ELSE 'Ruizmier Pelaez S.R.L.' END),
       40, '2020-01-01', 'La Paz'
  FROM generate_series(1, 5) n
 WHERE n <> 2;

SET LOCAL session_replication_role = replica;

-- Clientes. creador: 3 = U3, 4 = U4, NULL = ETL. Estado: A activo, P pendiente, I inactivo (desactivado por admin).
INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active, deactivated_at, created_by_staff_id, parent_client_id)
SELECT ('c0de0d00-0000-4000-8000-' || lpad(v.n::text, 12, '0'))::uuid, 'ELIM Cliente ' || v.n, '7700' || v.n,
       v.st = 'A', CASE WHEN v.st = 'I' THEN now() END,
       CASE v.cr WHEN 3 THEN '50de0d00-0000-4000-8000-000000000003'::uuid
                 WHEN 4 THEN '50de0d00-0000-4000-8000-000000000004'::uuid END,
       NULL
  FROM (VALUES (1, 'A', 3), (2, 'P', 3), (3, 'I', 3), (4, 'I', 3), (5, 'I', 4), (6, 'I', NULL),
               (7, 'A', 3), (8, 'A', 3), (9, 'A', 3), (10, 'A', 3), (11, 'A', 3), (12, 'A', 3), (13, 'A', 3), (14, 'A', 3),
               (15, 'A', 3), (16, 'A', 3), (17, 'A', 3), (18, 'A', 3), (19, 'A', 3), (20, 'A', 3)) v(n, st, cr);
-- 8 es hijo de 7.
UPDATE public.clients SET parent_client_id = 'c0de0d00-0000-4000-8000-000000000007', parent_relationship = 'proyecto_de'
 WHERE client_id = 'c0de0d00-0000-4000-8000-000000000008';

-- Encargos: e<cliente><letra>. wo: NULL sin OT, o el approval_status de su OT. risk: risk_status de la OT.
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, fecha_cierre, society_id,
                                work_order_required, funcion, engagement_state_override, partner_approval_status)
SELECT v.eid::uuid, ('c0de0d00-0000-4000-8000-' || lpad(v.cn::text, 12, '0'))::uuid, 'ELIM Encargo ' || v.code, v.code,
       '2027-12-31', (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
       v.wo_req, v.funcion, v.ovr::smallint, v.pas
  FROM (VALUES
    ('e0de0d00-0000-4000-8000-000000000040', 4,  'ELIM-04',  true,  1, NULL, NULL),  -- borrador del cliente inactivo de U3
    ('e0de0d00-0000-4000-8000-0000000010a0', 10, 'ELIM-10A', true,  1, NULL, NULL),  -- borrador sin OT
    ('e0de0d00-0000-4000-8000-0000000010b0', 10, 'ELIM-10B', true,  1, NULL, NULL),  -- borrador con OT Draft y cuota Pending
    ('e0de0d00-0000-4000-8000-000000000090', 9,  'ELIM-09',  true,  1, 6,    NULL),  -- cancelado con asignación: bloquea
    ('e0de0d00-0000-4000-8000-0000000010d0', 10, 'ELIM-10D', true,  1, 8,    NULL),  -- rechazado por override
    ('e0de0d00-0000-4000-8000-0000000010e0', 10, 'ELIM-10E', true,  1, NULL, NULL),  -- OT Rejected
    ('e0de0d00-0000-4000-8000-0000000010f0', 10, 'ELIM-10F', true,  1, NULL, NULL),  -- OT Draft con Riesgos Rejected
    ('e0de0d00-0000-4000-8000-000000001090', 10, 'ELIM-10G', false, 2, NULL, 'rejected'), -- administrativo, firma rechazada
    ('e0de0d00-0000-4000-8000-000000000110', 11, 'ELIM-11',  true,  1, NULL, NULL),  -- OT enviada (Pending_Approval)
    ('e0de0d00-0000-4000-8000-000000000120', 12, 'ELIM-12',  true,  1, 8,    NULL),  -- rechazado con horas aprobadas
    ('e0de0d00-0000-4000-8000-000000000130', 13, 'ELIM-13',  true,  1, 8,    NULL),  -- rechazado con cronómetro (no bloquea)
    ('e0de0d00-0000-4000-8000-000000000140', 14, 'ELIM-14',  true,  1, 8,    NULL),  -- rechazado con fondos
    ('e0de0d00-0000-4000-8000-000000000150', 15, 'ELIM-15',  true,  1, 8,    NULL),  -- rechazado con cuota Invoiced
    ('e0de0d00-0000-4000-8000-000000000160', 16, 'ELIM-16',  true,  1, 8,    NULL),  -- rechazado con fila de reembolso
    ('e0de0d00-0000-4000-8000-000000000170', 17, 'ELIM-17',  true,  1, 7,    NULL),  -- finalizado
    ('e0de0d00-0000-4000-8000-000000000180', 18, 'ELIM-18',  true,  1, NULL, NULL),  -- OT aprobada
    ('e0de0d00-0000-4000-8000-000000000190', 19, 'ELIM-19',  false, 2, NULL, 'pending') -- administrativo sin firma
  ) v(eid, cn, code, wo_req, funcion, ovr, pas);

INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, risk_status, approved_at)
SELECT v.wo::uuid, v.eid::uuid, 'BOB', 'High', v.appr, v.risk, CASE WHEN v.appr = 'Approved' THEN now() END
  FROM (VALUES
    ('70de0d00-0000-4000-8000-0000000010b0', 'e0de0d00-0000-4000-8000-0000000010b0', 'Draft',            'Pending'),
    ('70de0d00-0000-4000-8000-0000000010e0', 'e0de0d00-0000-4000-8000-0000000010e0', 'Rejected',         'Pending'),
    ('70de0d00-0000-4000-8000-0000000010f0', 'e0de0d00-0000-4000-8000-0000000010f0', 'Draft',            'Rejected'),
    ('70de0d00-0000-4000-8000-000000000110', 'e0de0d00-0000-4000-8000-000000000110', 'Pending_Approval', 'Pending'),
    ('70de0d00-0000-4000-8000-000000000140', 'e0de0d00-0000-4000-8000-000000000140', 'Approved',         'Approved'),
    ('70de0d00-0000-4000-8000-000000000150', 'e0de0d00-0000-4000-8000-000000000150', 'Approved',         'Approved'),
    ('70de0d00-0000-4000-8000-000000000160', 'e0de0d00-0000-4000-8000-000000000160', 'Approved',         'Approved'),
    ('70de0d00-0000-4000-8000-000000000180', 'e0de0d00-0000-4000-8000-000000000180', 'Approved',         'Approved')
  ) v(wo, eid, appr, risk);

-- Plan de pagos y cuotas: 10B una cuota Pending (se borra), 15 Invoiced y 16 reembolso (bloquean).
INSERT INTO public.wo_payment_plan (plan_id, wo_id)
SELECT ('90de0d00-0000-4000-8000-' || right(w, 12))::uuid, w::uuid
  FROM unnest(ARRAY['70de0d00-0000-4000-8000-0000000010b0', '70de0d00-0000-4000-8000-000000000150',
                    '70de0d00-0000-4000-8000-000000000160']) w;
INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, status, installment_type)
VALUES ('90de0d00-0000-4000-8000-0000000010b0', '70de0d00-0000-4000-8000-0000000010b0', 1, 'Pending',  'fee'),
       ('90de0d00-0000-4000-8000-000000000150', '70de0d00-0000-4000-8000-000000000150', 1, 'Invoiced', 'fee'),
       ('90de0d00-0000-4000-8000-000000000160', '70de0d00-0000-4000-8000-000000000160', 1, 'Pending',  'expense_reimbursement');

-- Asignaciones (10B y el cancelado 09) y hoja de actividades (10B).
INSERT INTO public.engagement_assignments (engagement_id, staff_id, start_date, end_date, category_id)
VALUES ('e0de0d00-0000-4000-8000-0000000010b0', '50de0d00-0000-4000-8000-000000000004', '2027-01-01', '2027-06-30', gen_random_uuid()),
       ('e0de0d00-0000-4000-8000-000000000090', '50de0d00-0000-4000-8000-000000000004', '2027-01-01', '2027-06-30', gen_random_uuid());
INSERT INTO public.activity_worksheets (engagement_id) VALUES ('e0de0d00-0000-4000-8000-0000000010b0');

-- Historial que bloquea.
INSERT INTO public.time_entries (date_worked, hours_logged, staff_id, engagement_id, activity_id)
VALUES ('2027-01-05', 2, '50de0d00-0000-4000-8000-000000000004', 'e0de0d00-0000-4000-8000-000000000120', 'ac0de0d0-0000-4000-8000-000000000012');
-- La hora del 12 bloquea porque su línea está aprobada (una hora solo guardada no bloquea).
UPDATE public.time_entries SET period_id = 'be0de0d0-0000-4000-8000-000000000012'
 WHERE engagement_id = 'e0de0d00-0000-4000-8000-000000000120';
INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status)
VALUES ('be0de0d0-0000-4000-8000-000000000012', 'e0de0d00-0000-4000-8000-000000000120', 'ac0de0d0-0000-4000-8000-000000000012', 'approved');
INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at)
VALUES ('50de0d00-0000-4000-8000-000000000004', 'e0de0d00-0000-4000-8000-000000000130', gen_random_uuid(), now());
INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
VALUES (gen_random_uuid(), '70de0d00-0000-4000-8000-000000000140', 100);

-- Avisos de activación: del cliente 10 (campana leída y sin leer, correo pending, correo sent), del 5 (otro cliente, que
-- nunca se elimina) y un client.activated del 10 (otro tipo: no se toca).
INSERT INTO public.notifications (notification_id, recipient_staff_id, type_key, entity_id, read_at)
VALUES ('d0de0d00-0000-4000-8000-000000000101', '50de0d00-0000-4000-8000-000000000001', 'client.pending_activation',
        'c0de0d00-0000-4000-8000-000000000010', NULL),
       ('d0de0d00-0000-4000-8000-000000000102', '50de0d00-0000-4000-8000-000000000005', 'client.pending_activation',
        'c0de0d00-0000-4000-8000-000000000010', now()),
       ('d0de0d00-0000-4000-8000-000000000103', '50de0d00-0000-4000-8000-000000000001', 'client.pending_activation',
        'c0de0d00-0000-4000-8000-000000000005', NULL),
       ('d0de0d00-0000-4000-8000-000000000104', '50de0d00-0000-4000-8000-000000000003', 'client.activated',
        'c0de0d00-0000-4000-8000-000000000010', NULL);
INSERT INTO public.notification_emails (dedupe_key, notification_id, recipient_staff_id, to_email, type_key, entity_id, status)
VALUES ('elim-10-pending', 'd0de0d00-0000-4000-8000-000000000101', '50de0d00-0000-4000-8000-000000000001',
        'eliminar-1@ruizmier.com', 'client.pending_activation', 'c0de0d00-0000-4000-8000-000000000010', 'pending'),
       ('elim-10-sent', 'd0de0d00-0000-4000-8000-000000000102', '50de0d00-0000-4000-8000-000000000005',
        'eliminar-5@ruizmier.com', 'client.pending_activation', 'c0de0d00-0000-4000-8000-000000000010', 'sent'),
       ('elim-05-pending', 'd0de0d00-0000-4000-8000-000000000103', '50de0d00-0000-4000-8000-000000000001',
        'eliminar-1@ruizmier.com', 'client.pending_activation', 'c0de0d00-0000-4000-8000-000000000005', 'pending');

SET LOCAL session_replication_role = origin;

-- ── Helpers (temp) ────────────────────────────────────────────────────────────────────────────

-- Mensaje de error de una sentencia con el JWT de p_sub y el rol p_role (NULL si no falló).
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

-- Valor (texto) de una consulta escalar con el JWT de p_sub y el rol authenticated.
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

-- Filas que alcanza una sentencia con el JWT de p_sub y el rol authenticated (-1 si falló).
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
    RAISE EXCEPTION 'CLIENT DELETION FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_want, p_got;
  END IF;
  RAISE NOTICE 'PASS — %', p_label;
END $$;

CREATE FUNCTION pg_temp.expect_like(p_label text, p_got text, p_pattern text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_pattern THEN
    RAISE EXCEPTION 'CLIENT DELETION FAIL — %: se esperaba un error como [%] y se obtuvo [%]', p_label, p_pattern, p_got;
  END IF;
  RAISE NOTICE 'PASS — %', p_label;
END $$;

CREATE FUNCTION pg_temp.c(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'c0de0d00-0000-4000-8000-' || lpad(n::text, 12, '0') $$;

-- Llamada como la hace la ficha: con la lista de encargos de una vista previa recién pedida (los actuales).
CREATE FUNCTION pg_temp.del(n int) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT public.delete_client(%L::uuid, %L::uuid[], ''motivo de prueba'')', pg_temp.c(n),
                ARRAY(SELECT engagement_id FROM public.engagements WHERE client_id = pg_temp.c(n)::uuid)) $$;

-- Llamada con una lista explícita (vista previa vieja o manipulada).
CREATE FUNCTION pg_temp.del_with(n int, p_ids text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('SELECT public.delete_client(%L::uuid, %s, ''motivo de prueba'')', pg_temp.c(n), p_ids) $$;

CREATE FUNCTION pg_temp.preview(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('SELECT public.client_deletion_preview(%L::uuid)::text', pg_temp.c(n)) $$;

CREATE FUNCTION pg_temp.exists_client(n int) RETURNS text LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.clients WHERE client_id = pg_temp.c(n)::uuid)::text $$;

-- Atomicidad (§4): trigger del fixture que rechaza el DELETE final del cliente.
CREATE FUNCTION pg_temp.reject_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'FIXTURE_REJECT'; END $f$;

DO $$
DECLARE
  u1 constant text := 'a0de0d00-0000-4000-8000-000000000001';  -- admin con staff
  u2 constant text := 'a0de0d00-0000-4000-8000-000000000002';  -- admin sin staff
  u3 constant text := 'a0de0d00-0000-4000-8000-000000000003';  -- manager, creador
  u4 constant text := 'a0de0d00-0000-4000-8000-000000000004';  -- manager, otro
  u5 constant text := 'a0de0d00-0000-4000-8000-000000000005';  -- collections_analyst, sociedad B
  v_err  text;
  v_prev jsonb;
  v_n    bigint;
BEGIN
  -- ═════ 1. Matriz ═══════════════════════════════════════════════════════════════════════════════
  PERFORM pg_temp.expect_like('creador no elimina su cliente activo',
    pg_temp.err_rls(u3, pg_temp.del(1)), 'CLIENT_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('creador no elimina su cliente pendiente (ya en revisión)',
    pg_temp.err_rls(u3, pg_temp.del(2)), 'CLIENT_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('creador no elimina su cliente inactivo con un encargo en borrador',
    pg_temp.err_rls(u3, pg_temp.del(4)), 'CLIENT_HAS_ENGAGEMENTS%');
  PERFORM pg_temp.expect_like('otro gerente no elimina un cliente inactivo ajeno',
    pg_temp.err_rls(u3, pg_temp.del(5)), 'CLIENT_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('nadie más que admin elimina un cliente ETL sin creador',
    pg_temp.err_rls(u4, pg_temp.del(6)), 'CLIENT_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('Cobranzas de otra sociedad lo ve (2026-12-16) pero no lo elimina: no lo creó',
    pg_temp.err_rls(u5, pg_temp.del(3)), 'CLIENT_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect_like('UUID nulo', pg_temp.err_rls(u1, 'SELECT public.delete_client(NULL, ''{}''::uuid[])'),
    'CLIENT_PAYLOAD_INVALID%');
  PERFORM pg_temp.expect_like('lista de encargos nula', pg_temp.err_rls(u1, pg_temp.del_with(1, 'NULL::uuid[]')),
    'CLIENT_PAYLOAD_INVALID%');
  PERFORM pg_temp.expect_like('UUID inexistente',
    pg_temp.err_rls(u1, 'SELECT public.delete_client(gen_random_uuid(), ''{}''::uuid[])'), 'CLIENT_NOT_FOUND%');
  PERFORM pg_temp.expect('nada de lo rechazado se borró',
    pg_temp.exists_client(1) || pg_temp.exists_client(2) || pg_temp.exists_client(4) || pg_temp.exists_client(5)
      || pg_temp.exists_client(6) || pg_temp.exists_client(3),
    'truetruetruetruetruetrue');
  PERFORM pg_temp.expect('el encargo del cliente 4 sigue',
    (SELECT count(*)::text FROM public.engagements WHERE client_id = pg_temp.c(4)::uuid), '1');

  PERFORM pg_temp.expect('creador elimina su cliente inactivo sin encargos',
    pg_temp.err_rls(u3, pg_temp.del(3)), NULL);
  PERFORM pg_temp.expect('cliente 3 eliminado', pg_temp.exists_client(3), 'false');
  PERFORM pg_temp.expect('registro del cliente 3: creador, eliminador y correo',
    (SELECT concat_ws('|', client_legal_name, tax_id, created_by_name, deleted_by_name, deleted_by_email,
                      deleted_by_staff_id, deleted_engagements::text)
       FROM public.client_deletions WHERE client_id = pg_temp.c(3)::uuid),
    'ELIM Cliente 3|77003|ELIM Staff3|ELIM Staff3|eliminar-3@ruizmier.com|50de0d00-0000-4000-8000-000000000003|[]');
  PERFORM pg_temp.expect_like('segunda llamada: el cliente ya no existe',
    pg_temp.err_rls(u3, pg_temp.del(3)), 'CLIENT_NOT_FOUND%');
  PERFORM pg_temp.expect('sin segundo registro',
    (SELECT count(*)::text FROM public.client_deletions WHERE client_id = pg_temp.c(3)::uuid), '1');

  PERFORM pg_temp.expect('admin elimina un cliente activo', pg_temp.err_rls(u1, pg_temp.del(1)), NULL);
  PERFORM pg_temp.expect('admin elimina un cliente ETL sin creador', pg_temp.err_rls(u1, pg_temp.del(6)), NULL);
  PERFORM pg_temp.expect('admin sin fila en staff elimina un cliente pendiente', pg_temp.err_rls(u2, pg_temp.del(2)), NULL);
  PERFORM pg_temp.expect('registro del admin sin staff: correo, sin staff ni nombre',
    (SELECT concat_ws('|', deleted_by_email, coalesce(deleted_by_staff_id::text, '-'), coalesce(deleted_by_name, '-'))
       FROM public.client_deletions WHERE client_id = pg_temp.c(2)::uuid),
    'eliminar-2@ruizmier.com|-|-');
  PERFORM pg_temp.expect('admin elimina el cliente inactivo de U3 y su encargo en borrador',
    pg_temp.err_rls(u1, pg_temp.del(4)), NULL);
  PERFORM pg_temp.expect('el borrador del cliente 4 cayó en cascada',
    (SELECT count(*)::text FROM public.engagements WHERE client_id = pg_temp.c(4)::uuid), '0');

  -- ═════ 2. Hijos y encargos que bloquean ═════════════════════════════════════════════════════════
  PERFORM pg_temp.expect_like('cliente padre de otro', pg_temp.err_rls(u1, pg_temp.del(7)), 'CLIENT_HAS_CHILDREN%');
  PERFORM pg_temp.expect_like('cancelado sin historial bloquea',
    pg_temp.err_rls(u1, pg_temp.del(9)), 'CLIENT_HAS_BLOCKING_ENGAGEMENTS%ELIM-09 (state)%');
  PERFORM pg_temp.expect_like('rechazado con horas aprobadas bloquea',
    pg_temp.err_rls(u1, pg_temp.del(12)), 'CLIENT_HAS_BLOCKING_ENGAGEMENTS%ELIM-12 (hours)%');
  PERFORM pg_temp.expect_like('rechazado con fondos bloquea',
    pg_temp.err_rls(u1, pg_temp.del(14)), 'CLIENT_HAS_BLOCKING_ENGAGEMENTS%ELIM-14 (funds)%');
  PERFORM pg_temp.expect_like('rechazado con cuota facturada bloquea',
    pg_temp.err_rls(u1, pg_temp.del(15)), 'CLIENT_HAS_BLOCKING_ENGAGEMENTS%ELIM-15 (collections)%');
  PERFORM pg_temp.expect_like('rechazado con fila de reembolso bloquea',
    pg_temp.err_rls(u1, pg_temp.del(16)), 'CLIENT_HAS_BLOCKING_ENGAGEMENTS%ELIM-16 (collections)%');
  PERFORM pg_temp.expect_like('finalizado bloquea',
    pg_temp.err_rls(u1, pg_temp.del(17)), 'CLIENT_HAS_BLOCKING_ENGAGEMENTS%ELIM-17 (state)%');
  PERFORM pg_temp.expect_like('OT aprobada bloquea',
    pg_temp.err_rls(u1, pg_temp.del(18)), 'CLIENT_HAS_BLOCKING_ENGAGEMENTS%ELIM-18 (state)%');
  PERFORM pg_temp.expect('nada bloqueado se borró',
    (SELECT count(*)::text FROM public.clients WHERE client_id IN
       (SELECT pg_temp.c(n)::uuid FROM unnest(ARRAY[9, 12, 14, 15, 16, 17, 18]) n)), '7');

  -- ═════ 3. Vista previa ══════════════════════════════════════════════════════════════════════════
  v_prev := pg_temp.val_rls(u1, pg_temp.preview(10))::jsonb;
  PERFORM pg_temp.expect('vista previa del admin: se puede eliminar el 10',
    (v_prev ->> 'can_delete') || '|' || coalesce(v_prev ->> 'reason', '-'), 'true|-');
  PERFORM pg_temp.expect('vista previa del admin: clases de los 6 encargos del 10',
    (SELECT string_agg((x ->> 'engagement_code') || ':' || (x ->> 'class'), ',' ORDER BY x ->> 'engagement_code')
       FROM jsonb_array_elements(v_prev -> 'engagements') x),
    'ELIM-10A:draft,ELIM-10B:draft,ELIM-10D:rejected,ELIM-10E:rejected,ELIM-10F:rejected,ELIM-10G:rejected');
  v_prev := pg_temp.val_rls(u1, pg_temp.preview(12))::jsonb;
  PERFORM pg_temp.expect('vista previa del admin: el 12 bloquea por horas',
    (v_prev ->> 'can_delete') || '|' || (v_prev ->> 'reason') || '|' || (v_prev -> 'engagements' -> 0 ->> 'reason'),
    'false|CLIENT_HAS_BLOCKING_ENGAGEMENTS|hours');
  v_prev := pg_temp.val_rls(u3, pg_temp.preview(5))::jsonb;
  PERFORM pg_temp.expect('vista previa del creador sobre un ajeno: prohibido, sin lista',
    (v_prev ->> 'can_delete') || '|' || (v_prev ->> 'reason') || '|' || (v_prev -> 'engagements')::text,
    'false|CLIENT_DELETE_FORBIDDEN|[]');
  v_prev := pg_temp.val_rls(u4, pg_temp.preview(10))::jsonb;
  PERFORM pg_temp.expect('vista previa de un no admin sobre el 10: sin lista de encargos',
    (v_prev ->> 'can_delete') || '|' || (v_prev -> 'engagements')::text, 'false|[]');
  PERFORM pg_temp.expect('la vista previa no borró nada', pg_temp.exists_client(10), 'true');

  -- ═════ 4. Cascada, avisos y atomicidad ══════════════════════════════════════════════════════════
  -- Atomicidad: un trigger del fixture rechaza el DELETE final; no debe quedar registro ni avisos borrados.
  EXECUTE 'CREATE TRIGGER zz_fixture_reject BEFORE DELETE ON public.clients FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_delete()';
  PERFORM pg_temp.expect_like('atomicidad: el DELETE final falla', pg_temp.err_rls(u1, pg_temp.del(10)), 'FIXTURE_REJECT%');
  EXECUTE 'DROP TRIGGER zz_fixture_reject ON public.clients';
  PERFORM pg_temp.expect('atomicidad: sin registro, avisos y encargos intactos',
    concat_ws('|',
      (SELECT count(*) FROM public.client_deletions WHERE client_id = pg_temp.c(10)::uuid),
      (SELECT count(*) FROM public.notifications WHERE entity_id = pg_temp.c(10)),
      (SELECT count(*) FROM public.notification_emails WHERE entity_id = pg_temp.c(10)),
      (SELECT count(*) FROM public.engagements WHERE client_id = pg_temp.c(10)::uuid)),
    '0|3|2|6');

  -- Review de Greptile: la confirmación se armó con una vista previa vieja. Si falta un encargo (uno nuevo que el admin
  -- no vio) o sobra uno, no se borra nada.
  PERFORM pg_temp.expect_like('lista vieja: falta un encargo que no se vio',
    pg_temp.err_rls(u1, pg_temp.del_with(10, format('%L::uuid[]',
      ARRAY(SELECT engagement_id FROM public.engagements
             WHERE client_id = pg_temp.c(10)::uuid AND engagement_code <> 'ELIM-10A')))),
    'CLIENT_DELETION_CHANGED%');
  PERFORM pg_temp.expect_like('lista vieja: sobra un encargo que ya no está',
    pg_temp.err_rls(u1, pg_temp.del_with(10, format('%L::uuid[]',
      ARRAY(SELECT engagement_id FROM public.engagements WHERE client_id = pg_temp.c(10)::uuid)
        || gen_random_uuid()))),
    'CLIENT_DELETION_CHANGED%');
  PERFORM pg_temp.expect('lista vieja: nada se borró ni se registró',
    concat_ws('|', pg_temp.exists_client(10),
      (SELECT count(*) FROM public.engagements WHERE client_id = pg_temp.c(10)::uuid),
      (SELECT count(*) FROM public.client_deletions WHERE client_id = pg_temp.c(10)::uuid)),
    'true|6|0');

  PERFORM pg_temp.expect('admin elimina el 10 con sus 6 encargos', pg_temp.err_rls(u1, pg_temp.del(10)), NULL);
  PERFORM pg_temp.expect('cascada: no quedan encargos, OT, cuotas, plan, asignaciones ni hoja',
    concat_ws('|',
      (SELECT count(*) FROM public.engagements WHERE client_id = pg_temp.c(10)::uuid),
      (SELECT count(*) FROM public.work_orders WHERE wo_id::text LIKE '70de0d00-0000-4000-8000-0000000010_0'),
      (SELECT count(*) FROM public.wo_payment_installments WHERE wo_id = '70de0d00-0000-4000-8000-0000000010b0'),
      (SELECT count(*) FROM public.wo_payment_plan WHERE wo_id = '70de0d00-0000-4000-8000-0000000010b0'),
      (SELECT count(*) FROM public.engagement_assignments WHERE engagement_id::text LIKE 'e0de0d00-0000-4000-8000-0000000010_0'),
      (SELECT count(*) FROM public.activity_worksheets WHERE engagement_id = 'e0de0d00-0000-4000-8000-0000000010b0')),
    '0|0|0|0|0|0');
  PERFORM pg_temp.expect('registro del 10 con los 6 encargos y el admin',
    (SELECT jsonb_array_length(deleted_engagements) || '|' || deleted_by_email
       FROM public.client_deletions WHERE client_id = pg_temp.c(10)::uuid),
    '6|eliminar-1@ruizmier.com');
  PERFORM pg_temp.expect('Pendiente con OT enviada a aprobación: ya se puede eliminar', pg_temp.err_rls(u1, pg_temp.del(11)), NULL);
  PERFORM pg_temp.expect('administrativo Pendiente sin firma: ya se puede eliminar', pg_temp.err_rls(u1, pg_temp.del(19)), NULL);
  PERFORM pg_temp.expect('un cronómetro ya no bloquea', pg_temp.err_rls(u1, pg_temp.del(13)), NULL);
  PERFORM pg_temp.expect('avisos del 10: activación borrada (queda el de otro tipo); correo pending borrado; sent sin notification_id',
    concat_ws('|',
      (SELECT string_agg(type_key, ',') FROM public.notifications WHERE entity_id = pg_temp.c(10)),
      (SELECT string_agg(status || ':' || coalesce(notification_id::text, 'null'), ',')
         FROM public.notification_emails WHERE entity_id = pg_temp.c(10))),
    'client.activated|sent:null');
  PERFORM pg_temp.expect('los avisos de otro cliente no se tocaron',
    (SELECT count(*) FROM public.notification_emails WHERE dedupe_key = 'elim-05-pending')
      || '|' || (SELECT count(*) FROM public.notifications WHERE notification_id = 'd0de0d00-0000-4000-8000-000000000103'),
    '1|1');

  -- ═════ 5. RLS y ACL ═════════════════════════════════════════════════════════════════════════════
  PERFORM pg_temp.expect('DELETE directo del admin: 0 filas',
    pg_temp.rows_rls(u1, format('DELETE FROM public.clients WHERE client_id = %L', pg_temp.c(20)))::text, '0');
  PERFORM pg_temp.expect('DELETE directo del creador: 0 filas',
    pg_temp.rows_rls(u3, format('DELETE FROM public.clients WHERE client_id = %L', pg_temp.c(20)))::text, '0');
  PERFORM pg_temp.expect('el registro lo lee el admin',
    pg_temp.val_rls(u1, 'SELECT count(*) FROM public.client_deletions WHERE client_legal_name LIKE ''ELIM %'''), '9');
  PERFORM pg_temp.expect('el registro no lo lee el gerente que eliminó',
    pg_temp.val_rls(u3, 'SELECT count(*) FROM public.client_deletions WHERE client_legal_name LIKE ''ELIM %'''), '0');
  PERFORM pg_temp.expect_like('nadie escribe el registro desde la API',
    pg_temp.err_rls(u1, $q$INSERT INTO public.client_deletions (client_id, client_legal_name, deleted_by_email)
                            VALUES (gen_random_uuid(), 'x', 'x')$q$), 'permission denied%');
  PERFORM pg_temp.expect_like('authenticated no ejecuta client_deletion_engagements',
    pg_temp.err_rls(u1, format('SELECT * FROM public.client_deletion_engagements(%L)', pg_temp.c(11))), 'permission denied%');
  PERFORM pg_temp.expect_like('authenticated no ejecuta client_deletion_check',
    pg_temp.err_rls(u1, format('SELECT public.client_deletion_check(%L)', pg_temp.c(11))), 'permission denied%');
  PERFORM pg_temp.expect_like('anon no ejecuta delete_client',
    pg_temp.err_role(NULL, 'anon', pg_temp.del(20)), 'permission denied%');
  PERFORM pg_temp.expect_like('anon no ejecuta la vista previa',
    pg_temp.err_role(NULL, 'anon', pg_temp.preview(20)), 'permission denied%');
  PERFORM pg_temp.expect_like('anon no lee el registro',
    pg_temp.err_role(NULL, 'anon', 'SELECT count(*) FROM public.client_deletions'), 'permission denied%');
  PERFORM pg_temp.expect_like('service_role sin usuario no elimina',
    pg_temp.err_role(NULL, 'service_role', pg_temp.del(20)), 'CLIENT_DELETE_FORBIDDEN%');
  PERFORM pg_temp.expect('el 20 sigue', pg_temp.exists_client(20), 'true');
END $$;

DO $$ BEGIN RAISE NOTICE 'CLIENT DELETION: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
