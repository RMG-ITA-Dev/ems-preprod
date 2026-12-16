-- 1116-237 — Ficha de cliente: cliente relacionado y contactos. Corre desde supabase/tests/local/run-rls-tests.sh.
-- Transacción única, SIEMPRE hace ROLLBACK. Salida de éxito: "CLIENT RELATIONS 1116-237: ALL CHECKS PASSED (rolled back)".
--
-- Bajo prueba:
--   1. save_client_with_contacts persiste el par parent_client_id/parent_relationship: lo asigna, lo quita con null y
--      lo conserva cuando las claves no vienen (alta y edición).
--   2. trg_clients_parent_graph: autorreferencia, par incompleto, fideicomiso + sucursal_de y ciclos de 2 y 3 niveles
--      se rechazan con su código, por la RPC y por el UPDATE directo; las cadenas de varios niveles sí se aceptan.
--   3. Permisos: editar la ficha sigue exigiendo client.update (solo admin).
--   4. Contactos: retirar uno de dos de cobranza lo deja inactivo; retirar el último falla y revierte también la
--      relación; reactivar por contact_id lo vuelve a activar con el mismo id.
--   5. Nadie ejecuta la función del trigger directo.
--
-- Mundo (prefijo 0237): U1 admin · U2 manager (client.create, sin client.update).

BEGIN;

SELECT set_config('request.jwt.claims', '', true);

DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    SELECT ('a0237000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'relaciones-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      FROM generate_series(1, 2) n
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0237000-0000-4000-8000-000000000001', 'admin',   'admin'),
  ('a0237000-0000-4000-8000-000000000002', 'manager', 'manager')
ON CONFLICT DO NOTHING;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
SELECT ('50237000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       ('a0237000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       'REL0237', 'Staff' || n, 'relaciones-' || n || '@ruizmier.com', true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
       40, '2020-01-01', 'La Paz'
  FROM generate_series(1, 2) n;

-- Clientes cargados por el sistema (sin sesión). P = padre; A, B, C = cadena; F = fideicomiso; K = contactos.
INSERT INTO public.clients (client_id, client_legal_name, tax_id, client_type) VALUES
  ('c0237000-0000-4000-8000-0000000000a0', 'REL0237 Padre',       '2370000', 'entidad'),
  ('c0237000-0000-4000-8000-0000000000a1', 'REL0237 A',           '2370001', NULL),
  ('c0237000-0000-4000-8000-0000000000a2', 'REL0237 B',           '2370002', NULL),
  ('c0237000-0000-4000-8000-0000000000a3', 'REL0237 C',           '2370003', NULL),
  ('c0237000-0000-4000-8000-0000000000f0', 'REL0237 Fideicomiso', '2370004', 'fideicomiso'),
  ('c0237000-0000-4000-8000-0000000000b0', 'REL0237 Contactos',   '2370005', NULL);

INSERT INTO public.client_contacts (contact_id, client_id, contact_type, full_name, email) VALUES
  ('cc237000-0000-4000-8000-000000000001', 'c0237000-0000-4000-8000-0000000000b0', 'general',  'General Uno',  'g1@example.test'),
  ('cc237000-0000-4000-8000-000000000002', 'c0237000-0000-4000-8000-0000000000b0', 'cobranza', 'Cobranza Uno', 'c1@example.test'),
  ('cc237000-0000-4000-8000-000000000003', 'c0237000-0000-4000-8000-0000000000b0', 'cobranza', 'Cobranza Dos', 'c2@example.test');

-- ── Helpers (temp) ────────────────────────────────────────────────────────────────────────────

-- Mensaje de error de una sentencia con el JWT de p_sub (NULL si no falló; '' = sin sesión). Corre como dueño.
CREATE FUNCTION pg_temp.err_as(p_sub text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  IF p_sub <> '' THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
  END IF;
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', '', true);
    RETURN SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN NULL;
END $$;

-- Llama save_client_with_contacts con un juego mínimo de contactos nuevos y devuelve el error (NULL si pasó).
CREATE FUNCTION pg_temp.save(p_sub text, p_client_id text, p_is_new boolean, p_client jsonb) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  RETURN pg_temp.err_as(p_sub, format(
    'SELECT public.save_client_with_contacts(%L::uuid, %L::boolean, %L::jsonb, %L::jsonb)',
    p_client_id, p_is_new, p_client,
    '[{"contact_type":"general","full_name":"Ana","email":"ana@example.test"},
      {"contact_type":"cobranza","full_name":"Luis","email":"luis@example.test"}]'));
END $$;

CREATE FUNCTION pg_temp.parent_of(p_client_id text) RETURNS text
LANGUAGE sql AS $$
  SELECT COALESCE(parent_client_id::text, '-') || '|' || COALESCE(parent_relationship, '-')
    FROM public.clients WHERE client_id = p_client_id::uuid;
$$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_want text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'CLIENT RELATIONS FAIL — %: se esperaba [%] y se obtuvo [%]', p_label, p_want, p_got;
  END IF;
  RAISE NOTICE 'PASS — %', p_label;
END $$;

CREATE FUNCTION pg_temp.expect_like(p_label text, p_got text, p_pattern text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_pattern THEN
    RAISE EXCEPTION 'CLIENT RELATIONS FAIL — %: se esperaba un error como [%] y se obtuvo [%]', p_label, p_pattern, p_got;
  END IF;
  RAISE NOTICE 'PASS — %', p_label;
END $$;

DO $$
DECLARE
  adm constant text := 'a0237000-0000-4000-8000-000000000001';
  mgr constant text := 'a0237000-0000-4000-8000-000000000002';
  cp  constant text := 'c0237000-0000-4000-8000-0000000000a0';
  ca  constant text := 'c0237000-0000-4000-8000-0000000000a1';
  cb  constant text := 'c0237000-0000-4000-8000-0000000000a2';
  cc  constant text := 'c0237000-0000-4000-8000-0000000000a3';
  cf  constant text := 'c0237000-0000-4000-8000-0000000000f0';
  ck  constant text := 'c0237000-0000-4000-8000-0000000000b0';
  cn  constant text := 'c0237000-0000-4000-8000-0000000000c9';  -- alta nueva
  base constant jsonb := '{"address":"REL0237 Editado"}';  -- sin nombre ni NIT: se conservan y no se repiten entre clientes
BEGIN
  -- ═════════ 1. Persistencia del par ═════════
  PERFORM pg_temp.expect('admin asigna la relación por la RPC',
    pg_temp.save(adm, ca, false, base || jsonb_build_object('parent_client_id', cp, 'parent_relationship', 'proyecto_de')), NULL);
  PERFORM pg_temp.expect('la relación quedó guardada', pg_temp.parent_of(ca), cp || '|proyecto_de');

  PERFORM pg_temp.expect('guardar sin las claves no falla', pg_temp.save(adm, ca, false, base), NULL);
  PERFORM pg_temp.expect('claves ausentes conservan la relación', pg_temp.parent_of(ca), cp || '|proyecto_de');

  PERFORM pg_temp.expect('quitar la relación con null',
    pg_temp.save(adm, ca, false, base || '{"parent_client_id":null,"parent_relationship":null}'::jsonb), NULL);
  PERFORM pg_temp.expect('la relación quedó vacía', pg_temp.parent_of(ca), '-|-');

  PERFORM pg_temp.expect('alta con relación',
    pg_temp.save(adm, cn, true, '{"client_legal_name":"REL0237 Nuevo","tax_id":"2370098"}'::jsonb
      || jsonb_build_object('parent_client_id', cp, 'parent_relationship', 'sucursal_de')), NULL);
  PERFORM pg_temp.expect('el alta guardó la relación', pg_temp.parent_of(cn), cp || '|sucursal_de');

  -- ═════════ 2. Grafo ═════════
  PERFORM pg_temp.expect_like('autorreferencia',
    pg_temp.save(adm, ca, false, base || jsonb_build_object('parent_client_id', ca, 'parent_relationship', 'proyecto_de')),
    '%CLIENT_RELATION_SELF%');

  PERFORM pg_temp.expect_like('par incompleto (padre sin tipo)',
    pg_temp.save(adm, ca, false, base || jsonb_build_object('parent_client_id', cp)), '%CLIENT_RELATION_INVALID%');
  PERFORM pg_temp.expect_like('par incompleto (tipo sin padre)',
    pg_temp.save(adm, ca, false, base || '{"parent_relationship":"proyecto_de"}'::jsonb), '%CLIENT_RELATION_INVALID%');
  PERFORM pg_temp.expect('el par incompleto no cambió nada', pg_temp.parent_of(ca), '-|-');

  PERFORM pg_temp.expect_like('fideicomiso no puede ser sucursal_de',
    pg_temp.save(adm, cf, false, base || jsonb_build_object('parent_client_id', cp, 'parent_relationship', 'sucursal_de')),
    '%CLIENT_RELATION_INVALID%');
  PERFORM pg_temp.expect('fideicomiso puede ser administrado_por',
    pg_temp.save(adm, cf, false, base || jsonb_build_object('parent_client_id', cp, 'parent_relationship', 'administrado_por')), NULL);

  -- Cadena de varios niveles: A -> B -> C (permitida).
  PERFORM pg_temp.expect('A proyecto de B',
    pg_temp.save(adm, ca, false, base || jsonb_build_object('parent_client_id', cb, 'parent_relationship', 'proyecto_de')), NULL);
  PERFORM pg_temp.expect('B sucursal de C (cadena de 3 niveles)',
    pg_temp.save(adm, cb, false, base || jsonb_build_object('parent_client_id', cc, 'parent_relationship', 'sucursal_de')), NULL);

  PERFORM pg_temp.expect_like('ciclo de 2 (B -> A)',
    pg_temp.save(adm, cb, false, base || jsonb_build_object('parent_client_id', ca, 'parent_relationship', 'proyecto_de')),
    '%CLIENT_RELATION_CYCLE%');
  PERFORM pg_temp.expect('el ciclo rechazado no cambió B', pg_temp.parent_of(cb), cc || '|sucursal_de');

  PERFORM pg_temp.expect_like('ciclo de 3 (C -> A)',
    pg_temp.save(adm, cc, false, base || jsonb_build_object('parent_client_id', ca, 'parent_relationship', 'administrado_por')),
    '%CLIENT_RELATION_CYCLE%');

  PERFORM pg_temp.expect_like('UPDATE directo con ciclo (sin sesión)',
    pg_temp.err_as('', format('UPDATE public.clients SET parent_client_id = %L, parent_relationship = %L WHERE client_id = %L',
      ca, 'proyecto_de', cc)),
    '%CLIENT_RELATION_CYCLE%');
  PERFORM pg_temp.expect('C sigue sin padre', pg_temp.parent_of(cc), '-|-');

  -- ═════════ 3. Permisos ═════════
  PERFORM pg_temp.expect_like('el gerente no edita la ficha',
    pg_temp.save(mgr, cp, false, base || jsonb_build_object('parent_client_id', cc, 'parent_relationship', 'proyecto_de')),
    '%CLIENT_FORBIDDEN%');
  PERFORM pg_temp.expect('el padre no cambió', pg_temp.parent_of(cp), '-|-');

  -- ═════════ 4. Contactos ═════════
  PERFORM pg_temp.expect('retirar uno de dos de cobranza',
    pg_temp.err_as(adm, format('SELECT public.save_client_with_contacts(%L::uuid, false, %L::jsonb, %L::jsonb)', ck,
      '{"client_legal_name":"REL0237 Contactos","tax_id":"2370005"}',
      '[{"contact_id":"cc237000-0000-4000-8000-000000000001","contact_type":"general","full_name":"General Uno","email":"g1@example.test"},
        {"contact_id":"cc237000-0000-4000-8000-000000000003","contact_type":"cobranza","full_name":"Cobranza Dos","email":"c2@example.test"}]')),
    NULL);
  PERFORM pg_temp.expect('el retirado quedó inactivo (no borrado)',
    (SELECT is_active::text FROM public.client_contacts WHERE contact_id = 'cc237000-0000-4000-8000-000000000002'), 'false');
  PERFORM pg_temp.expect('el cliente sigue con los contactos obligatorios',
    public.client_has_required_contacts(ck::uuid)::text, 'true');

  PERFORM pg_temp.expect('reactivar por contact_id',
    pg_temp.err_as(adm, format('SELECT public.save_client_with_contacts(%L::uuid, false, %L::jsonb, %L::jsonb)', ck,
      '{"client_legal_name":"REL0237 Contactos","tax_id":"2370005"}',
      '[{"contact_id":"cc237000-0000-4000-8000-000000000001","contact_type":"general","full_name":"General Uno","email":"g1@example.test"},
        {"contact_id":"cc237000-0000-4000-8000-000000000002","contact_type":"cobranza","full_name":"Cobranza Uno","email":"c1@example.test","is_active":true},
        {"contact_id":"cc237000-0000-4000-8000-000000000003","contact_type":"cobranza","full_name":"Cobranza Dos","email":"c2@example.test"}]')),
    NULL);
  PERFORM pg_temp.expect('el reactivado volvió con el mismo id',
    (SELECT count(*)::text FROM public.client_contacts
      WHERE contact_id = 'cc237000-0000-4000-8000-000000000002' AND is_active), '1');
  PERFORM pg_temp.expect('reactivar no duplicó filas',
    (SELECT count(*)::text FROM public.client_contacts WHERE client_id = ck::uuid), '3');

  PERFORM pg_temp.expect_like('retirar todos los de cobranza falla',
    pg_temp.err_as(adm, format('SELECT public.save_client_with_contacts(%L::uuid, false, %L::jsonb, %L::jsonb)', ck,
      jsonb_build_object('client_legal_name', 'REL0237 Contactos', 'tax_id', '2370005',
                         'parent_client_id', cp, 'parent_relationship', 'proyecto_de'),
      '[{"contact_id":"cc237000-0000-4000-8000-000000000001","contact_type":"general","full_name":"General Uno","email":"g1@example.test"}]')),
    '%CONTACT_COBRANZA_REQUIRED%');
  PERFORM pg_temp.expect('la relación del guardado fallido se revirtió', pg_temp.parent_of(ck), '-|-');
  PERFORM pg_temp.expect('los contactos del guardado fallido se revirtieron',
    (SELECT count(*)::text FROM public.client_contacts WHERE client_id = ck::uuid AND is_active), '3');

  -- ═════════ 5. Privilegios ═════════
  PERFORM pg_temp.expect('anon no ejecuta la función del trigger',
    has_function_privilege('anon', 'public.enforce_client_parent_graph()', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.expect('authenticated no ejecuta la función del trigger',
    has_function_privilege('authenticated', 'public.enforce_client_parent_graph()', 'EXECUTE')::text, 'false');
END $$;

DO $$ BEGIN RAISE NOTICE 'CLIENT RELATIONS 1116-237: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
