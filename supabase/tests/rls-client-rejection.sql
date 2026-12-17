-- Rechazo de clientes pendientes (docs/plan-rechazo-cliente-consolidado.md). Corre desde
-- supabase/tests/local/run-rls-tests.sh. Transacción única, SIEMPRE hace ROLLBACK.
-- Salida de éxito: "CLIENT REJECTION: ALL CHECKS PASSED (rolled back)".
--
-- Bajo prueba (cada llamada con el JWT del usuario y SET LOCAL ROLE authenticated, salvo donde se dice otro rol):
--   1. Quién rechaza: client.activate, sobre clientes de cualquier sociedad (2026-12-16); sin sesión, sin permiso o anon, no.
--   2. Payload y estado: motivo obligatorio (1..1000 tras btrim); solo un Pendiente se rechaza.
--   3. Rechazo: columnas, bandera apagada, aviso client.rejected solo al creador (también admin creador), retiro de
--      client.pending_activation y de sus correos pending (sending y sent se conservan; otro cliente no se toca).
--   4. Protección: un INSERT/UPDATE directo no escribe rejected_*; borrar el staff que rechazó deja el autor NULL.
--   5. Reenvío del creador: solo su cliente Rechazado, con expected_rejected_at vigente; ignora is_active; contactos
--      inválidos revierten; vuelve a Pendiente y avisa a quienes activan con el motivo anterior; también sin cambios.
--   6. Admin: edita un Rechazado sin reenviar; activarlo borra el rechazo y emite solo client.activated.
--   7. Eliminar: el creador elimina su Rechazado; se borran sus avisos client.rejected.
--   8. Grants de reject_client.
--
-- Mundo (prefijo ec0d): Sociedad A = Ruizmier Pelaez, B = Ruizmier Jauregui (seed).
--   U1 admin A · U2 collections_analyst A · U3 manager A (crea) · U4 manager A (otro) · U5 collections_analyst B
--   U6 accounting_manager A · U7 accounting_manager A (se borra su staff)
-- Clientes (creador U3 salvo el 9, de U1): P pendiente, A activo, I inactivo, N is_active NULL.
--   1 P flujo principal · 2 P negativos · 3 A · 4 I · 5 N · 6 P admin · 7 P eliminar · 8 P payload · 9 P de admin
--   10 P protección · 11 P baja del staff que rechazó

BEGIN;

SELECT set_config('request.jwt.claims', '', true);

DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    SELECT ('a0ec0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'rechazo-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      FROM generate_series(1, 7) n
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0ec0d00-0000-4000-8000-000000000001', 'admin',   'admin'),
  ('a0ec0d00-0000-4000-8000-000000000002', 'staff',   'collections_analyst'),
  ('a0ec0d00-0000-4000-8000-000000000003', 'manager', 'manager'),
  ('a0ec0d00-0000-4000-8000-000000000004', 'manager', 'manager'),
  ('a0ec0d00-0000-4000-8000-000000000005', 'staff',   'collections_analyst'),
  ('a0ec0d00-0000-4000-8000-000000000006', 'staff',   'accounting_manager'),
  ('a0ec0d00-0000-4000-8000-000000000007', 'staff',   'accounting_manager')
ON CONFLICT DO NOTHING;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
SELECT ('50ec0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       ('a0ec0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       'RECH', 'Staff' || n, 'rechazo-' || n || '@ruizmier.com', true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society
         WHERE name = CASE WHEN n = 5 THEN 'Ruizmier Jauregui S.R.L.' ELSE 'Ruizmier Pelaez S.R.L.' END),
       40, '2020-01-01', 'La Paz'
  FROM generate_series(1, 7) n;

SET LOCAL session_replication_role = replica;

INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active, deactivated_at, created_by_staff_id)
SELECT ('c0ec0d00-0000-4000-8000-' || lpad(v.n::text, 12, '0'))::uuid, 'RECH Cliente ' || v.n, '8800' || v.n,
       CASE v.st WHEN 'A' THEN true WHEN 'N' THEN NULL ELSE false END,
       CASE WHEN v.st = 'I' THEN now() END,
       ('50ec0d00-0000-4000-8000-' || lpad(v.cr::text, 12, '0'))::uuid
  FROM (VALUES (1, 'P', 3), (2, 'P', 3), (3, 'A', 3), (4, 'I', 3), (5, 'N', 3), (6, 'P', 3), (7, 'P', 3),
               (8, 'P', 3), (9, 'P', 1), (10, 'P', 3), (11, 'P', 3)) v(n, st, cr);

-- Contactos válidos del cliente 1 (el reenvío los reemplaza).
INSERT INTO public.client_contacts (client_id, contact_type, full_name, email)
VALUES ('c0ec0d00-0000-4000-8000-000000000001', 'general',  'Gen Uno', 'gen1@cliente.com'),
       ('c0ec0d00-0000-4000-8000-000000000001', 'cobranza', 'Cob Uno', 'cob1@cliente.com');

-- Avisos de activación del cliente 1 (sin leer y leído) y del 2 (otro cliente, no se toca). Correos del 1: pending,
-- sent y sending (este último sin campana); del 2: pending.
INSERT INTO public.notifications (notification_id, recipient_staff_id, type_key, entity_id, read_at)
VALUES ('d0ec0d00-0000-4000-8000-000000000101', '50ec0d00-0000-4000-8000-000000000001', 'client.pending_activation',
        'c0ec0d00-0000-4000-8000-000000000001', NULL),
       ('d0ec0d00-0000-4000-8000-000000000102', '50ec0d00-0000-4000-8000-000000000002', 'client.pending_activation',
        'c0ec0d00-0000-4000-8000-000000000001', now()),
       ('d0ec0d00-0000-4000-8000-000000000103', '50ec0d00-0000-4000-8000-000000000001', 'client.pending_activation',
        'c0ec0d00-0000-4000-8000-000000000002', NULL);
INSERT INTO public.notification_emails (dedupe_key, notification_id, recipient_staff_id, to_email, type_key, entity_id, status, claimed_at)
VALUES ('rech-1-pending', 'd0ec0d00-0000-4000-8000-000000000101', '50ec0d00-0000-4000-8000-000000000001',
        'rechazo-1@ruizmier.com', 'client.pending_activation', 'c0ec0d00-0000-4000-8000-000000000001', 'pending', NULL),
       ('rech-1-sent', 'd0ec0d00-0000-4000-8000-000000000102', '50ec0d00-0000-4000-8000-000000000002',
        'rechazo-2@ruizmier.com', 'client.pending_activation', 'c0ec0d00-0000-4000-8000-000000000001', 'sent', NULL),
       ('rech-1-sending', NULL, '50ec0d00-0000-4000-8000-000000000006',
        'rechazo-6@ruizmier.com', 'client.pending_activation', 'c0ec0d00-0000-4000-8000-000000000001', 'sending', now()),
       ('rech-2-pending', 'd0ec0d00-0000-4000-8000-000000000103', '50ec0d00-0000-4000-8000-000000000001',
        'rechazo-1@ruizmier.com', 'client.pending_activation', 'c0ec0d00-0000-4000-8000-000000000002', 'pending', NULL);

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
    RAISE EXCEPTION 'CLIENT REJECTION FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_want, p_got;
  END IF;
END $$;

CREATE FUNCTION pg_temp.expect_like(p_label text, p_got text, p_pattern text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_pattern THEN
    RAISE EXCEPTION 'CLIENT REJECTION FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_pattern, p_got;
  END IF;
END $$;

CREATE FUNCTION pg_temp.u(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'a0ec0d00-0000-4000-8000-' || lpad(n::text, 12, '0') $$;
CREATE FUNCTION pg_temp.s(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('50ec0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.c(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('c0ec0d00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

CREATE FUNCTION pg_temp.reject(n int, p_reason text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('SELECT public.reject_client(%L::uuid, %L)', pg_temp.c(n), p_reason) $$;

-- Guardado de la ficha (edición) del cliente n. p_expected: 'current' manda el rejected_at vigente, NULL no manda nada,
-- otro valor se manda tal cual. p_valid_contacts false omite el contacto de cobranza.
CREATE FUNCTION pg_temp.save(n int, p_name text, p_expected text, p_valid_contacts boolean, p_active boolean DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_client jsonb := jsonb_build_object('client_legal_name', p_name, 'tax_id', '8800' || n);
  v_contacts jsonb := jsonb_build_array(
    jsonb_build_object('contact_type', 'general', 'full_name', 'Gen Nuevo', 'email', 'gen@cliente.com'));
BEGIN
  IF p_expected = 'current' THEN
    v_client := v_client || jsonb_build_object('expected_rejected_at',
      (SELECT rejected_at::text FROM public.clients WHERE client_id = pg_temp.c(n)));
  ELSIF p_expected IS NOT NULL THEN
    v_client := v_client || jsonb_build_object('expected_rejected_at', p_expected);
  END IF;
  IF p_active IS NOT NULL THEN
    v_client := v_client || jsonb_build_object('is_active', p_active);
  END IF;
  IF p_valid_contacts THEN
    v_contacts := v_contacts || jsonb_build_array(
      jsonb_build_object('contact_type', 'cobranza', 'full_name', 'Cob Nuevo', 'email', 'cob@cliente.com'));
  END IF;
  RETURN format('SELECT public.save_client_with_contacts(%L::uuid, false, %L::jsonb, %L::jsonb)',
                pg_temp.c(n), v_client, v_contacts);
END $$;

-- Estado de un cliente: is_active|rechazado|motivo.
CREATE FUNCTION pg_temp.st(n int) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|', COALESCE(is_active::text, 'null'), (rejected_at IS NOT NULL)::text, COALESCE(rejection_reason, '-'))
    FROM public.clients WHERE client_id = pg_temp.c(n) $$;

-- Avisos de un tipo para el cliente n (opcional: solo de un destinatario).
CREATE FUNCTION pg_temp.notifs(n int, p_type text, p_staff uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text FROM public.notifications
   WHERE entity_id = pg_temp.c(n)::text AND type_key = p_type
     AND (p_staff IS NULL OR recipient_staff_id = p_staff) $$;

-- ── 1. Quién rechaza ──────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.expect_like('manager sin client.activate',
    pg_temp.err_rls(pg_temp.u(4), pg_temp.reject(2, 'x')), 'CLIENT_ACTIVATION_FORBIDDEN:%');
  PERFORM pg_temp.expect_like('sin sesión',
    pg_temp.err_role(NULL, 'authenticated', pg_temp.reject(2, 'x')), 'CLIENT_ACTIVATION_FORBIDDEN:%');
  PERFORM pg_temp.expect_like('anon no ejecuta',
    pg_temp.err_role(pg_temp.u(1), 'anon', pg_temp.reject(2, 'x')), 'permission denied for function reject_client%');
  PERFORM pg_temp.expect_like('Cobranzas de otra sociedad encuentra el cliente (el 3 está activo: llega a la regla de estado)',
    pg_temp.err_rls(pg_temp.u(5), pg_temp.reject(3, 'x')), 'CLIENT_NOT_PENDING:%');
  PERFORM pg_temp.expect_like('cliente inexistente',
    pg_temp.err_rls(pg_temp.u(1), format('SELECT public.reject_client(%L::uuid, %L)', gen_random_uuid(), 'x')),
    'CLIENT_NOT_FOUND:%');
  PERFORM pg_temp.expect('el 2 sigue Pendiente', pg_temp.st(2), 'false|false|-');
  RAISE NOTICE 'PASS 1 — quién rechaza';
END $$;

-- ── 2. Payload y estado ───────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.expect_like('uuid nulo',
    pg_temp.err_rls(pg_temp.u(2), 'SELECT public.reject_client(NULL, ''x'')'), 'CLIENT_PAYLOAD_INVALID:%');
  PERFORM pg_temp.expect_like('motivo nulo',
    pg_temp.err_rls(pg_temp.u(2), pg_temp.reject(8, NULL)), 'CLIENT_REJECTION_REASON_REQUIRED:%');
  PERFORM pg_temp.expect_like('motivo solo espacios',
    pg_temp.err_rls(pg_temp.u(2), pg_temp.reject(8, '   ')), 'CLIENT_REJECTION_REASON_REQUIRED:%');
  PERFORM pg_temp.expect_like('motivo de 1001',
    pg_temp.err_rls(pg_temp.u(2), pg_temp.reject(8, '  ' || repeat('m', 1001) || '  ')), 'CLIENT_REJECTION_REASON_TOO_LONG:%');
  PERFORM pg_temp.expect('el 8 sigue Pendiente', pg_temp.st(8), 'false|false|-');
  PERFORM pg_temp.expect('motivo de 1000 (con espacios en los extremos) pasa',
    pg_temp.err_rls(pg_temp.u(2), pg_temp.reject(8, '  ' || repeat('m', 1000) || '  ')), NULL);
  PERFORM pg_temp.expect('largo guardado', (SELECT length(rejection_reason)::text FROM public.clients WHERE client_id = pg_temp.c(8)), '1000');

  PERFORM pg_temp.expect_like('Activo', pg_temp.err_rls(pg_temp.u(1), pg_temp.reject(3, 'x')), 'CLIENT_NOT_PENDING:%');
  PERFORM pg_temp.expect_like('Inactivo', pg_temp.err_rls(pg_temp.u(1), pg_temp.reject(4, 'x')), 'CLIENT_NOT_PENDING:%');
  PERFORM pg_temp.expect_like('is_active NULL', pg_temp.err_rls(pg_temp.u(1), pg_temp.reject(5, 'x')), 'CLIENT_NOT_PENDING:%');
  PERFORM pg_temp.expect_like('ya Rechazado', pg_temp.err_rls(pg_temp.u(1), pg_temp.reject(8, 'otro')), 'CLIENT_NOT_PENDING:%');
  PERFORM pg_temp.expect('el rechazo previo no se pisa',
    (SELECT left(rejection_reason, 1) FROM public.clients WHERE client_id = pg_temp.c(8)), 'm');
  RAISE NOTICE 'PASS 2 — payload y estado';
END $$;

-- ── 3. Rechazo: columnas, avisos y correos ────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.expect('Cobranzas de la sociedad rechaza',
    pg_temp.err_rls(pg_temp.u(2), pg_temp.reject(1, '  Falta el NIT correcto  ')), NULL);
  PERFORM pg_temp.expect('estado', pg_temp.st(1), 'false|true|Falta el NIT correcto');
  PERFORM pg_temp.expect('autor y sin desactivación',
    (SELECT concat_ws('|', rejected_by_staff_id::text, (deactivated_at IS NULL)::text) FROM public.clients
      WHERE client_id = pg_temp.c(1)),
    pg_temp.s(2)::text || '|true');
  PERFORM pg_temp.expect('bandera apagada', COALESCE(current_setting('app.client_rejection', true), ''), 'off');

  PERFORM pg_temp.expect('aviso al creador', pg_temp.notifs(1, 'client.rejected', pg_temp.s(3)), '1');
  PERFORM pg_temp.expect('solo al creador', pg_temp.notifs(1, 'client.rejected'), '1');
  PERFORM pg_temp.expect('payload con motivo y autor',
    (SELECT concat_ws('|', payload->>'rejection_reason', payload->>'rejected_by_name') FROM public.notifications
      WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.rejected'),
    'Falta el NIT correcto|RECH Staff2');
  PERFORM pg_temp.expect('correo al creador encolado',
    (SELECT count(*)::text FROM public.notification_emails
      WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.rejected' AND recipient_staff_id = pg_temp.s(3)
        AND status = 'pending'), '1');

  PERFORM pg_temp.expect('avisos pendientes del 1 retirados', pg_temp.notifs(1, 'client.pending_activation'), '0');
  PERFORM pg_temp.expect('correos del 1: pending fuera, sent y sending quedan',
    (SELECT string_agg(dedupe_key, ',' ORDER BY dedupe_key) FROM public.notification_emails
      WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.pending_activation'),
    'rech-1-sending,rech-1-sent');
  PERFORM pg_temp.expect('otro cliente intacto',
    pg_temp.notifs(2, 'client.pending_activation') || '|' ||
    (SELECT count(*)::text FROM public.notification_emails WHERE dedupe_key = 'rech-2-pending'), '1|1');

  -- Admin creador (cliente 9): el aviso le llega.
  PERFORM pg_temp.expect('Contabilidad rechaza el cliente de un admin',
    pg_temp.err_rls(pg_temp.u(6), pg_temp.reject(9, 'Duplicado')), NULL);
  PERFORM pg_temp.expect('aviso al admin creador', pg_temp.notifs(9, 'client.rejected', pg_temp.s(1)), '1');
  RAISE NOTICE 'PASS 3 — rechazo, avisos y correos';
END $$;

-- ── 4. Protección de las columnas ─────────────────────────────────────────────────────────────
DO $$
DECLARE v_at timestamptz;
BEGIN
  SELECT rejected_at INTO v_at FROM public.clients WHERE client_id = pg_temp.c(1);
  PERFORM pg_temp.expect('admin: UPDATE directo alcanza la fila',
    pg_temp.rows_rls(pg_temp.u(1), format(
      'UPDATE public.clients SET rejected_at = NULL, rejected_by_staff_id = NULL, rejection_reason = %L WHERE client_id = %L',
      'trucho', pg_temp.c(1)))::text, '1');
  PERFORM pg_temp.expect('pero no cambia el rechazo', pg_temp.st(1), 'false|true|Falta el NIT correcto');
  PERFORM pg_temp.expect('ni la fecha', ((SELECT rejected_at FROM public.clients WHERE client_id = pg_temp.c(1)) = v_at)::text, 'true');

  PERFORM pg_temp.expect('admin: UPDATE directo sobre un Pendiente',
    pg_temp.rows_rls(pg_temp.u(1), format(
      'UPDATE public.clients SET rejected_at = now(), rejection_reason = %L WHERE client_id = %L', 'trucho', pg_temp.c(10)))::text, '1');
  PERFORM pg_temp.expect('no lo rechaza', pg_temp.st(10), 'false|false|-');

  PERFORM pg_temp.expect('admin: INSERT directo con rechazo',
    pg_temp.err_rls(pg_temp.u(1), format(
      'INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active, rejected_at, rejection_reason) VALUES (%L, %L, %L, false, now(), %L)',
      'c0ec0d00-0000-4000-8000-000000000099', 'RECH Directo', '880099', 'trucho')), NULL);
  PERFORM pg_temp.expect('nace sin rechazo',
    (SELECT (rejected_at IS NULL AND rejection_reason IS NULL)::text FROM public.clients
      WHERE client_id = 'c0ec0d00-0000-4000-8000-000000000099'), 'true');

  -- Baja del staff que rechazó: el autor queda NULL, el rechazo y el motivo siguen.
  PERFORM pg_temp.expect('U7 rechaza el 11', pg_temp.err_rls(pg_temp.u(7), pg_temp.reject(11, 'Sin RUC')), NULL);
  DELETE FROM public.staff WHERE staff_id = pg_temp.s(7);
  PERFORM pg_temp.expect('autor NULL, rechazo intacto',
    (SELECT concat_ws('|', COALESCE(rejected_by_staff_id::text, 'null'), (rejected_at IS NOT NULL)::text, rejection_reason)
       FROM public.clients WHERE client_id = pg_temp.c(11)), 'null|true|Sin RUC');
  RAISE NOTICE 'PASS 4 — protección';
END $$;

-- ── 5. Reenvío del creador ────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_err text;
BEGIN
  PERFORM pg_temp.expect_like('otro manager no edita',
    pg_temp.err_rls(pg_temp.u(4), pg_temp.save(1, 'RECH Cliente 1', 'current', true)), 'CLIENT_FORBIDDEN:%');
  PERFORM pg_temp.expect_like('creador con su Pendiente',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(2, 'RECH Cliente 2', NULL, true)), 'CLIENT_FORBIDDEN:%');
  PERFORM pg_temp.expect_like('creador con su Inactivo',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(4, 'RECH Cliente 4', NULL, true)), 'CLIENT_FORBIDDEN:%');
  PERFORM pg_temp.expect_like('sin expected_rejected_at',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Cliente 1', NULL, true)), 'CLIENT_REJECTION_CHANGED:%');
  PERFORM pg_temp.expect_like('expected_rejected_at viejo',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Cliente 1', '2020-01-01T00:00:00Z', true)), 'CLIENT_REJECTION_CHANGED:%');
  PERFORM pg_temp.expect_like('expected_rejected_at basura',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Cliente 1', 'no-es-fecha', true)), 'CLIENT_REJECTION_CHANGED:%');
  PERFORM pg_temp.expect_like('contactos inválidos revierten',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Cambiado', 'current', false)), 'CONTACT_COBRANZA_REQUIRED:%');
  PERFORM pg_temp.expect('sigue Rechazado y sin cambios', pg_temp.st(1) || '|' ||
    (SELECT client_legal_name FROM public.clients WHERE client_id = pg_temp.c(1)),
    'false|true|Falta el NIT correcto|RECH Cliente 1');

  -- Reenvío válido: el creador además intenta activarlo.
  v_err := pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Corregido', 'current', true, true));
  PERFORM pg_temp.expect('el creador reenvía', v_err, NULL);
  PERFORM pg_temp.expect('vuelve a Pendiente (sin activarse) con los datos nuevos', pg_temp.st(1) || '|' ||
    (SELECT client_legal_name FROM public.clients WHERE client_id = pg_temp.c(1)), 'false|false|-|RECH Corregido');
  PERFORM pg_temp.expect('contactos nuevos',
    (SELECT string_agg(full_name, ',' ORDER BY full_name) FROM public.client_contacts
      WHERE client_id = pg_temp.c(1) AND is_active), 'Cob Nuevo,Gen Nuevo');
  PERFORM pg_temp.expect('bandera apagada', COALESCE(current_setting('app.client_rejection', true), ''), 'off');
  -- notif (D-28): sin admin (el creador tiene sociedad); el creador va en copia del correo.
  PERFORM pg_temp.expect('aviso a quienes activan (Cobranzas y Contabilidad de A, sin admin)',
    (SELECT count(DISTINCT recipient_staff_id)::text FROM public.notifications
      WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.pending_activation'
        AND recipient_staff_id IN (pg_temp.s(1), pg_temp.s(2), pg_temp.s(6))), '2');
  PERFORM pg_temp.expect('el admin no recibe el reenvío del creador con sociedad',
    (SELECT count(*)::text FROM public.notifications
      WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.pending_activation'
        AND recipient_staff_id = pg_temp.s(1)), '0');
  PERFORM pg_temp.expect('no a Cobranzas de B ni a los managers',
    (SELECT count(*)::text FROM public.notifications
      WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.pending_activation'
        AND recipient_staff_id IN (pg_temp.s(3), pg_temp.s(4), pg_temp.s(5))), '0');
  PERFORM pg_temp.expect('payload de reenvío',
    (SELECT DISTINCT concat_ws('|', payload->>'context', payload->>'previous_rejection_reason', payload->>'creator_name')
       FROM public.notifications WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.pending_activation'),
    'resubmitted|Falta el NIT correcto|RECH Staff3');
  PERFORM pg_temp.expect('el reenvío no cuenta como edición', pg_temp.notifs(1, 'client.updated'), '0');

  PERFORM pg_temp.expect_like('ya Pendiente: el creador no edita',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Otra vez', NULL, true)), 'CLIENT_FORBIDDEN:%');
  PERFORM pg_temp.expect_like('ya Pendiente: reenvío desde otra pestaña da CHANGED',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Otra vez', '2020-01-01T00:00:00Z', true)), 'CLIENT_REJECTION_CHANGED:%');
  PERFORM pg_temp.expect_like('otro manager con expected sigue FORBIDDEN',
    pg_temp.err_rls(pg_temp.u(4), pg_temp.save(1, 'RECH Otra vez', '2020-01-01T00:00:00Z', true)), 'CLIENT_FORBIDDEN:%');

  -- Segundo ciclo: rechazar de nuevo y reenviar sin cambios.
  PERFORM pg_temp.expect('se rechaza de nuevo', pg_temp.err_rls(pg_temp.u(6), pg_temp.reject(1, 'Falta la dirección')), NULL);
  PERFORM pg_temp.expect('reenviar sin cambios',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(1, 'RECH Corregido', 'current', true)), NULL);
  PERFORM pg_temp.expect('Pendiente otra vez', pg_temp.st(1), 'false|false|-');
  PERFORM pg_temp.expect('el segundo reenvío trae el segundo motivo',
    (SELECT count(*)::text FROM public.notifications
      WHERE entity_id = pg_temp.c(1)::text AND type_key = 'client.pending_activation' AND recipient_staff_id = pg_temp.s(2)
        AND payload->>'previous_rejection_reason' = 'Falta la dirección'), '1');
  RAISE NOTICE 'PASS 5 — reenvío del creador';
END $$;

-- ── 6. Admin: edita sin reenviar; activar borra el rechazo ────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.expect('Cobranzas rechaza el 6', pg_temp.err_rls(pg_temp.u(2), pg_temp.reject(6, 'Revisar razón social')), NULL);
  PERFORM pg_temp.expect('admin edita sin expected',
    pg_temp.err_rls(pg_temp.u(1), pg_temp.save(6, 'RECH Seis Admin', NULL, true)), NULL);
  PERFORM pg_temp.expect('sigue Rechazado', pg_temp.st(6), 'false|true|Revisar razón social');
  PERFORM pg_temp.expect('sin aviso de reenvío', pg_temp.notifs(6, 'client.pending_activation'), '0');

  PERFORM pg_temp.expect('admin activa el Rechazado',
    pg_temp.err_rls(pg_temp.u(1), format('SELECT public.set_client_active(%L::uuid, true)', pg_temp.c(6))), NULL);
  PERFORM pg_temp.expect('Activo y sin rechazo',
    (SELECT concat_ws('|', is_active::text, COALESCE(rejected_at::text, 'null'), COALESCE(rejected_by_staff_id::text, 'null'),
                      COALESCE(rejection_reason, 'null'))
       FROM public.clients WHERE client_id = pg_temp.c(6)), 'true|null|null|null');
  PERFORM pg_temp.expect('activar emite client.activated', (pg_temp.notifs(6, 'client.activated')::int > 0)::text, 'true');
  PERFORM pg_temp.expect('y no un reenvío', pg_temp.notifs(6, 'client.pending_activation'), '0');
  PERFORM pg_temp.expect_like('el creador reenvía el ya activado: CHANGED',
    pg_temp.err_rls(pg_temp.u(3), pg_temp.save(6, 'RECH Seis Creador', '2020-01-01T00:00:00Z', true)), 'CLIENT_REJECTION_CHANGED:%');
  PERFORM pg_temp.expect('y no cambió nada',
    (SELECT client_legal_name FROM public.clients WHERE client_id = pg_temp.c(6)), 'RECH Seis Admin');
  RAISE NOTICE 'PASS 6 — admin';
END $$;

-- ── 7. Eliminar un Rechazado ──────────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.expect('Cobranzas rechaza el 7', pg_temp.err_rls(pg_temp.u(2), pg_temp.reject(7, 'No corresponde')), NULL);
  PERFORM pg_temp.expect('vista previa: el creador puede eliminar su Rechazado',
    pg_temp.val_rls(pg_temp.u(3), format('SELECT public.client_deletion_preview(%L::uuid)->>%L', pg_temp.c(7), 'can_delete')),
    'true');
  PERFORM pg_temp.expect('elimina',
    pg_temp.err_rls(pg_temp.u(3), format('SELECT public.delete_client(%L::uuid, %L::uuid[])', pg_temp.c(7), '{}')), NULL);
  PERFORM pg_temp.expect('sin cliente ni avisos client.rejected',
    (SELECT count(*)::text FROM public.clients WHERE client_id = pg_temp.c(7)) || '|' || pg_temp.notifs(7, 'client.rejected') || '|' ||
    (SELECT count(*)::text FROM public.notification_emails WHERE entity_id = pg_temp.c(7)::text AND type_key = 'client.rejected'),
    '0|0|0');
  -- Otro manager no elimina un Rechazado ajeno.
  PERFORM pg_temp.expect_like('otro manager no elimina',
    pg_temp.err_rls(pg_temp.u(4), format('SELECT public.delete_client(%L::uuid, %L::uuid[])', pg_temp.c(8), '{}')),
    'CLIENT_DELETE_FORBIDDEN:%');
  RAISE NOTICE 'PASS 7 — eliminar un Rechazado';
END $$;

-- ── 8. Grants ─────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.expect('grants de reject_client',
    concat_ws('|', has_function_privilege('anon', 'public.reject_client(uuid, text)', 'EXECUTE')::text,
                   has_function_privilege('authenticated', 'public.reject_client(uuid, text)', 'EXECUTE')::text),
    'false|true');
  RAISE NOTICE 'PASS 8 — grants';
END $$;

DO $$ BEGIN RAISE NOTICE 'CLIENT REJECTION: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
