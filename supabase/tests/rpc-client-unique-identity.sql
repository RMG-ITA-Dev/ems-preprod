-- NIT y razón social de clientes sin repetir (2026-12-16). Corre desde supabase/tests/local/run-rls-tests.sh.
-- Transacción única, SIEMPRE hace ROLLBACK. Salida de éxito: "CLIENT UNIQUE IDENTITY: ALL CHECKS PASSED (rolled back)".

BEGIN;

SELECT set_config('request.jwt.claims', '', true);

DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    VALUES ('a0d1c000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', 'nit-unico-1@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a0d1c000-0000-4000-8000-000000000001', 'admin', 'admin')
ON CONFLICT DO NOTHING;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
VALUES ('50d1c000-0000-4000-8000-000000000001', 'a0d1c000-0000-4000-8000-000000000001',
        'UNIQ0D1', 'Admin', 'nit-unico-1@ruizmier.com', true,
        (SELECT practica_id FROM public.practicas WHERE code = 1),
        (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'),
        40, '2020-01-01', 'La Paz');

-- Cargados por el sistema (sin sesión): pueden compartir NIT.
INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
  ('c0d1c000-0000-4000-8000-0000000000e1', 'UNIQ0D1 INVERSION S.A.', '7100001'),
  ('c0d1c000-0000-4000-8000-0000000000e2', 'UNIQ0D1 Sucursal', '7100001');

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

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF (p_like IS NULL AND p_got IS NOT NULL) OR (p_like IS NOT NULL AND (p_got IS NULL OR p_got NOT LIKE p_like)) THEN
    RAISE EXCEPTION 'CLIENT UNIQUE IDENTITY FAIL - %: se esperaba [%] y se obtuvo [%]', p_label, p_like, p_got;
  END IF;
  RAISE NOTICE 'PASS - %', p_label;
END $$;

DO $$
DECLARE
  adm constant text := 'a0d1c000-0000-4000-8000-000000000001';
  e2  constant text := 'c0d1c000-0000-4000-8000-0000000000e2';
  n1  constant text := 'c0d1c000-0000-4000-8000-0000000000a1';
  n2  constant text := 'c0d1c000-0000-4000-8000-0000000000a2';
  v_detail text;
BEGIN
  PERFORM pg_temp.expect('alta con NIT existente se rechaza',
    pg_temp.save(adm, n1, true, '{"client_legal_name":"UNIQ0D1 Otro","tax_id":" 7100001 "}'), 'CLIENT_NIT_DUPLICATE%');
  PERFORM pg_temp.expect('alta con la razón social existente (sin tilde, mayúsculas ni puntos) se rechaza',
    pg_temp.save(adm, n1, true, '{"client_legal_name":"Uniq0d1  Inversión SA","tax_id":"7100002"}'), 'CLIENT_NAME_DUPLICATE%');
  PERFORM pg_temp.expect('alta sin NIT (99001)',
    pg_temp.save(adm, n1, true, '{"client_legal_name":"UNIQ0D1 Sin Nit Uno","tax_id":"99001"}'), NULL);
  PERFORM pg_temp.expect('99001 se puede repetir',
    pg_temp.save(adm, n2, true, '{"client_legal_name":"UNIQ0D1 Sin Nit Dos","tax_id":"99001"}'), NULL);
  PERFORM pg_temp.expect('99001 no exime de la razón social única',
    pg_temp.save(adm, gen_random_uuid()::text, true, '{"client_legal_name":"uniq0d1 sin nit dos","tax_id":"99001"}'), 'CLIENT_NAME_DUPLICATE%');
  PERFORM pg_temp.expect('editar una ficha migrada que ya comparte NIT, sin cambiarlo',
    pg_temp.save(adm, e2, false, '{"client_legal_name":"UNIQ0D1 Sucursal Norte","tax_id":"7100001"}'), NULL);
  PERFORM pg_temp.expect('editar hacia un NIT existente se rechaza',
    pg_temp.save(adm, n2, false, '{"client_legal_name":"UNIQ0D1 Sin Nit Dos","tax_id":"7100001"}'), 'CLIENT_NIT_DUPLICATE%');
  PERFORM pg_temp.expect('editar hacia una razón social existente se rechaza',
    pg_temp.save(adm, n2, false, '{"client_legal_name":"UNIQ0D1 Sin Nit Uno","tax_id":"99001"}'), 'CLIENT_NAME_DUPLICATE%');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  BEGIN
    INSERT INTO public.clients (client_legal_name, tax_id) VALUES ('UNIQ0D1 Directo', '7100001');
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.expect('el INSERT directo también se rechaza y el DETAIL trae un cliente existente', v_detail, 'UNIQ0D1%');

  PERFORM pg_temp.expect('anon y authenticated no ejecutan las funciones',
    (has_function_privilege('anon', 'public.client_name_key(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.client_name_key(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.enforce_client_unique_identity()', 'EXECUTE'))::text, 'false');

  RAISE NOTICE 'CLIENT UNIQUE IDENTITY: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
