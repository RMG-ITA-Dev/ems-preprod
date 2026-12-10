-- Nombre corto del cliente (docs/plan-nombre-corto-cliente.md, 2026-12-10). Corre desde supabase/tests/local/run-rls-tests.sh.
-- Transacción única, SIEMPRE hace ROLLBACK. Salida de éxito: "CLIENT SHORT NAME: ALL CHECKS PASSED (rolled back)".
--
-- Bajo prueba:
--   1. clients.short_name existe: varchar(150), nullable, sin default; operating_name (ETL) sigue aparte.
--   2. save_client_with_contacts: el alta lo guarda sin espacios en los bordes; vacío o en blanco = NULL; en la
--      edición la clave ausente lo conserva, un valor lo cambia y null o "" lo limpia; no toca operating_name.
--   3. clients_directory lo expone (última columna) a quien tiene sesión.
--   4. Privilegios: anon sin SELECT sobre clients ni sobre la vista; authenticated lee la vista.
--
-- Mundo (prefijo 0b5n): U1 admin.

BEGIN;

SELECT set_config('request.jwt.claims', '', true);

DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    VALUES ('a0b5a000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', 'nombre-corto-1@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0b5a000-0000-4000-8000-000000000001', 'admin', 'admin')
ON CONFLICT DO NOTHING;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
VALUES ('50b5a000-0000-4000-8000-000000000001', 'a0b5a000-0000-4000-8000-000000000001',
        'SHORT0B5', 'Admin', 'nombre-corto-1@ruizmier.com', true,
        (SELECT practica_id FROM public.practicas WHERE code = 1),
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        40, '2020-01-01', 'La Paz');

-- Cliente cargado por el sistema (sin sesión), con nombre operativo de ETL.
INSERT INTO public.clients (client_id, client_legal_name, tax_id, operating_name) VALUES
  ('c0b5a000-0000-4000-8000-0000000000e1', 'SHORT0B5 Cámara de Ejemplo', '5000001', 'Proyecto ETL');

-- ── Helpers (temp) ────────────────────────────────────────────────────────────────────────────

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

CREATE FUNCTION pg_temp.save(p_sub text, p_client_id text, p_is_new boolean, p_client jsonb) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  RETURN pg_temp.err_as(p_sub, format(
    'SELECT public.save_client_with_contacts(%L::uuid, %L::boolean, %L::jsonb, %L::jsonb)',
    p_client_id, p_is_new, p_client,
    '[{"contact_type":"general","full_name":"Ana","email":"ana@example.test"},
      {"contact_type":"cobranza","full_name":"Luis","email":"luis@example.test"}]'));
END $$;

CREATE FUNCTION pg_temp.short_of(p_client_id text) RETURNS text
LANGUAGE sql AS $$
  SELECT COALESCE(short_name, '<null>') FROM public.clients WHERE client_id = p_client_id::uuid;
$$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_want text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'CLIENT SHORT NAME FAIL - %: se esperaba [%] y se obtuvo [%]', p_label, p_want, p_got;
  END IF;
  RAISE NOTICE 'PASS - %', p_label;
END $$;

DO $$
DECLARE
  adm  constant text := 'a0b5a000-0000-4000-8000-000000000001';
  ce   constant text := 'c0b5a000-0000-4000-8000-0000000000e1';  -- existente, con operating_name
  cn1  constant text := 'c0b5a000-0000-4000-8000-0000000000a1';  -- alta con nombre corto
  cn2  constant text := 'c0b5a000-0000-4000-8000-0000000000a2';  -- alta en blanco
  cn3  constant text := 'c0b5a000-0000-4000-8000-0000000000a3';  -- alta sin la clave
  base constant jsonb := '{"client_legal_name":"SHORT0B5 Cámara de Ejemplo","tax_id":"5000001"}';
  v_seen text;
BEGIN
  -- ═════════ 1. Columna ═════════
  PERFORM pg_temp.expect('short_name es varchar(150) nullable sin default',
    (SELECT data_type || '|' || character_maximum_length || '|' || is_nullable || '|' || COALESCE(column_default, '-')
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'clients' AND column_name = 'short_name'),
    'character varying|150|YES|-');

  -- ═════════ 2. RPC: alta ═════════
  PERFORM pg_temp.expect('alta con nombre corto',
    pg_temp.save(adm, cn1, true, '{"client_legal_name":"SHORT0B5 Alta Uno","tax_id":"5000002","short_name":"  Alta Uno  "}'), NULL);
  PERFORM pg_temp.expect('el alta lo guarda sin espacios en los bordes', pg_temp.short_of(cn1), 'Alta Uno');

  PERFORM pg_temp.expect('alta con nombre corto en blanco',
    pg_temp.save(adm, cn2, true, '{"client_legal_name":"SHORT0B5 Alta Dos","tax_id":"5000003","short_name":"   "}'), NULL);
  PERFORM pg_temp.expect('en blanco queda NULL', pg_temp.short_of(cn2), '<null>');

  PERFORM pg_temp.expect('alta sin la clave',
    pg_temp.save(adm, cn3, true, '{"client_legal_name":"SHORT0B5 Alta Tres","tax_id":"5000004"}'), NULL);
  PERFORM pg_temp.expect('sin la clave queda NULL', pg_temp.short_of(cn3), '<null>');

  -- ═════════ 2. RPC: edición ═════════
  PERFORM pg_temp.expect('edición asigna el nombre corto',
    pg_temp.save(adm, ce, false, base || '{"short_name":"Cámara"}'), NULL);
  PERFORM pg_temp.expect('quedó guardado', pg_temp.short_of(ce), 'Cámara');
  PERFORM pg_temp.expect('no toca operating_name (ETL)',
    (SELECT operating_name FROM public.clients WHERE client_id = ce::uuid), 'Proyecto ETL');

  PERFORM pg_temp.expect('edición sin la clave', pg_temp.save(adm, ce, false, base), NULL);
  PERFORM pg_temp.expect('clave ausente lo conserva', pg_temp.short_of(ce), 'Cámara');

  PERFORM pg_temp.expect('edición con ""', pg_temp.save(adm, ce, false, base || '{"short_name":""}'), NULL);
  PERFORM pg_temp.expect('"" lo limpia', pg_temp.short_of(ce), '<null>');

  PERFORM pg_temp.save(adm, ce, false, base || '{"short_name":"Otra vez"}');
  PERFORM pg_temp.expect('edición con null', pg_temp.save(adm, ce, false, base || '{"short_name":null}'), NULL);
  PERFORM pg_temp.expect('null lo limpia', pg_temp.short_of(ce), '<null>');

  -- ═════════ 3. Vista ═════════
  PERFORM pg_temp.expect('short_name es la última columna de clients_directory',
    (SELECT column_name::text FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'clients_directory'
      ORDER BY ordinal_position DESC LIMIT 1),
    'short_name');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  SELECT short_name INTO v_seen FROM public.clients_directory WHERE client_id = cn1::uuid;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.expect('la vista expone el nombre corto', v_seen, 'Alta Uno');

  -- ═════════ 4. Privilegios ═════════
  PERFORM pg_temp.expect('anon no lee clients.short_name',
    has_column_privilege('anon', 'public.clients', 'short_name', 'SELECT')::text, 'false');
  PERFORM pg_temp.expect('anon no lee clients_directory',
    has_table_privilege('anon', 'public.clients_directory', 'SELECT')::text, 'false');
  PERFORM pg_temp.expect('authenticated lee clients_directory',
    has_table_privilege('authenticated', 'public.clients_directory', 'SELECT')::text, 'true');
END $$;

DO $$ BEGIN RAISE NOTICE 'CLIENT SHORT NAME: ALL CHECKS PASSED (rolled back)'; END $$;

ROLLBACK;
