-- Transactional tests for public.portfolio_overview() -- FEAT dash_cartera
-- (bugs/dashboard/cartera/plan_v2.md §9.3 / decisiones.md).
--
-- DONDE CORRE: via supabase/tests/local/run-rls-tests.sh, contra la base scratch local con
-- el set consolidado + las migraciones incrementales + 20260915130000_dash_socio_partner_
-- overview.sql + 20260917160000_dash_cartera_portfolio_overview.sql aplicados. Misma
-- convención que rpc-dash-socio-partner-overview.sql: una sola transacción que SIEMPRE
-- termina en ROLLBACK, un NOTICE por chequeo que pasa, marcador final
-- 'CARTERA OVERVIEW RPC: ALL CHECKS PASSED'.
--
-- Fixture: todos los ids llevan el prefijo ca27e0 reconocible. Reutiliza la sociedad/
-- práctica sembradas UNA VEZ por run-rls-tests.sh fuera de esta transacción
-- ('Harness Test Society' / 'Harness Test Practice', code=1) -- no las vuelve a crear.
--
-- Fechas relativas a "hoy" ((now() AT TIME ZONE 'America/La_Paz')::date, vía pg_temp.today()):
-- las horas y los periodos del fixture viven alrededor de hoy (hasta today-36 y today-182), y
-- las RPC usan por dentro el mismo reloj real, así que "hoy" NO se congela. El ejercicio fiscal
-- (FY: 1 oct..30 sep, se nombra por el año en que termina) tampoco se fija: sale de hoy con
-- pg_temp.fy(), pg_temp.fy_start() y pg_temp.fy_end(). La RPC no exige que (p_fy_start,
-- p_fy_end) sea un FY calendario -- solo p_fy_start <= p_fy_end e año en 2000..2100 --, así
-- que la ventana que el fixture necesita se arma así:
--   * fy_end()   = fin real del FY de hoy (30 sep). Ninguna hora del fixture es futura.
--   * fy_start() = LEAST(inicio real del FY, today-60). Pasados los primeros ~60 días del FY
--     es el FY real; antes, se extiende hacia el FY anterior para que sigan adentro las horas
--     de today-36 (te9) y una hora "dentro de la ventana pero fuera del periodo visible" (te3,
--     que SIEMPRE queda antes de today-15). Con un FY estricto eso es imposible los primeros
--     ~15 días de octubre. p_fiscal_year (fy()) solo se compara con engagements.anio_fiscal,
--     que el fixture siembra con la misma función: las dos mitades siempre coinciden.
-- Para probar el borde sin esperar fechas (solo local; sin estas variables, como en CI, rige
-- el calendario real) el FY real se puede sustituir con variables de sesión (fechas ISO):
--   inicio de FY:  PGOPTIONS="-c ems.test_fy_start=<hoy-3> -c ems.test_fy_end=<hoy+362>"
--   mitad de FY:   PGOPTIONS="-c ems.test_fy_start=<hoy-150> -c ems.test_fy_end=<hoy+215>"
--   fin de FY:     PGOPTIONS="-c ems.test_fy_start=<hoy-363> -c ems.test_fy_end=<hoy+2>"
-- Solo mueven el borde del FY; "hoy" y el reloj de las RPC siguen siendo los reales.
--
-- Los triggers de freeze de TC (0722-156b) y de protección de líneas aprobadas (protect_
-- approved_time_entries) se respetan cargando primero los datos (entries/cuotas) y recién
-- después las aprobaciones/estados que los "congelan" -- mismo orden que exige
-- rpc-dash-socio-partner-overview.sql.

BEGIN;

CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'America/La_Paz')::date
$$;

-- Inicio/fin del FY real que contiene hoy; ems.test_fy_start / ems.test_fy_end (opcionales,
-- solo para simular los bordes en local, ver cabecera) lo sustituyen. Sin ellas, es el
-- calendario real -- mismo corte (octubre) y misma zona horaria que getCurrentFiscalPeriod().
CREATE FUNCTION pg_temp.real_fy_start() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('ems.test_fy_start', true), '')::date,
    make_date(EXTRACT(YEAR FROM pg_temp.today())::int
              - CASE WHEN EXTRACT(MONTH FROM pg_temp.today()) >= 10 THEN 0 ELSE 1 END, 10, 1))
$$;

CREATE FUNCTION pg_temp.real_fy_end() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('ems.test_fy_end', true), '')::date,
    make_date(EXTRACT(YEAR FROM pg_temp.today())::int
              + CASE WHEN EXTRACT(MONTH FROM pg_temp.today()) >= 10 THEN 1 ELSE 0 END, 9, 30))
$$;

-- Año fiscal de hoy (nombrado por el año en que termina: 1 oct 2025..30 sep 2026 = 2026).
CREATE FUNCTION pg_temp.fy() RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT EXTRACT(YEAR FROM pg_temp.real_fy_end())::int
$$;

CREATE FUNCTION pg_temp.fy_start() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT LEAST(pg_temp.real_fy_start(), pg_temp.today() - 60)
$$;

CREATE FUNCTION pg_temp.fy_end() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT pg_temp.real_fy_end()
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.practicas WHERE code = 1) THEN
    RAISE EXCEPTION 'FIXTURE: falta el servicio code = 1 (AUD) -- staff.practica_id es NOT NULL.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.society WHERE name = 'Harness Test Society') THEN
    RAISE EXCEPTION 'FIXTURE: falta la sociedad sembrada por run-rls-tests.sh.';
  END IF;
END $$;

-- ── Clientes ────────────────────────────────────────────────────────────────────────────
INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
  ('60ca27e0-0000-4000-8000-000000000001', 'Cliente C1 ca27e0', 'NIT-CA27E0-1'),
  ('60ca27e0-0000-4000-8000-000000000002', 'Cliente C2 ca27e0', 'NIT-CA27E0-2'),
  ('60ca27e0-0000-4000-8000-000000000003', 'Cliente C3 ca27e0', 'NIT-CA27E0-3')
ON CONFLICT (client_id) DO NOTHING;

-- El snapshot de authorization_roles que siembra el harness (40-fixture-rbac-catalog.sql,
-- 23 roles históricos) no incluye specialist_it/specialist_tax -- sí existen en el catálogo
-- real de producción (cero_11:88, citado por decisiones.md D-1). categories.default_role_key
-- tiene FK a authorization_roles.role_key, así que se agregan acá para poder ejercitar D-1
-- (aserción 11b) sin depender de otra migración.
INSERT INTO public.authorization_roles (role_key, label_key, display_order, is_system, legacy_app_role) VALUES
  ('specialist_it', 'authz.role.specialist_it', 90, false, 'specialist_it'),
  ('specialist_tax', 'authz.role.specialist_tax', 91, false, 'specialist_tax')
ON CONFLICT (role_key) DO NOTHING;

-- ── Categorías (D-1: Gerente / Gerente-LEG suman al KPI 3; los 2 especialistas no) ────────
INSERT INTO public.categories (category_id, category_name, practica_id, display_order,
                                rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd, default_role_key) VALUES
  ('c0ca27e0-0000-4000-8000-000000000001', 'Socio',                          (SELECT practica_id FROM public.practicas WHERE code = 1), 1, 1530, 1400, 153, 140, NULL),
  ('c0ca27e0-0000-4000-8000-000000000002', 'Gerente',                        (SELECT practica_id FROM public.practicas WHERE code = 1), 2, 900,  800,  90,  80,  'manager'),
  ('c0ca27e0-0000-4000-8000-000000000003', 'Senior',                         (SELECT practica_id FROM public.practicas WHERE code = 1), 3, 350,  280,  35,  28,  NULL),
  ('c0ca27e0-0000-4000-8000-000000000004', 'Gerente/Asociado Senior',        (SELECT practica_id FROM public.practicas WHERE code = 1), 4, 850,  750,  85,  75,  'manager'),
  ('c0ca27e0-0000-4000-8000-000000000005', 'Gerente - Especialista IT',      (SELECT practica_id FROM public.practicas WHERE code = 1), 5, 800,  700,  80,  70,  'specialist_it'),
  ('c0ca27e0-0000-4000-8000-000000000006', 'Gerente - Especialista Tax',     (SELECT practica_id FROM public.practicas WHERE code = 1), 6, 800,  700,  80,  70,  'specialist_tax'),
  ('c0ca27e0-0000-4000-8000-000000000007', 'Sin Categoria Presupuestada',    (SELECT practica_id FROM public.practicas WHERE code = 1), 7, 300,  250,  30,  25,  NULL)
ON CONFLICT (category_id) DO NOTHING;

-- ── Segunda práctica + su propio 'Socio' (BUG 2026-09-20, aserción 29) ───────────────────
-- El catálogo real siembra una fila 'Socio' por práctica (cero_11: 7 en total), y
-- UNIQUE (practica_id, category_name) impide que haya dos dentro de la misma. Para
-- reproducir el duplicado que vio el operador hace falta justamente eso: DOS categorías
-- homónimas de prácticas distintas, una con el presupuesto (la del encargo) y otra con las
-- horas (la de la ficha de quien las cargó). Todo se referencia por lookup (code=2 /
-- category_name) y no por el literal, para que la suite siga andando si el ambiente ya
-- trae el catálogo completo sembrado y el ON CONFLICT no inserta nada.
INSERT INTO public.practicas (practica_id, name, code, abbreviation, allows_rates_activities, is_active) VALUES
  ('5e000000-0000-4000-8000-000000000002', 'Harness Test Practice 2 ca27e0', 2, 'COM', true, true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.categories (category_id, category_name, practica_id, display_order,
                                rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd, default_role_key)
SELECT 'c0ca27e0-0000-4000-8000-000000000008', 'Socio', p.practica_id, 1, 280, 280, 28, 28, NULL
  FROM public.practicas p WHERE p.code = 2
ON CONFLICT (practica_id, category_name) DO NOTHING;

-- ── Actividades + tipo de gasto + servicio (taxonomy) ─────────────────────────────────────
INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id) VALUES
  ('acca27e0-0000-4000-8000-000000000001', 'CA1', 'Actividad Uno ca27e0', (SELECT practica_id FROM public.practicas WHERE code = 1)),
  ('acca27e0-0000-4000-8000-000000000002', 'CA2', 'Actividad Dos ca27e0', (SELECT practica_id FROM public.practicas WHERE code = 1)),
  -- CA3 existe solo para colgarle la hora cruzada de u10 (aserción 29) sin tocar los
  -- números exactos de CA1/CA2 que verifica la aserción 14 (Cascada).
  ('acca27e0-0000-4000-8000-000000000003', 'CA3', 'Actividad Tres ca27e0', (SELECT practica_id FROM public.practicas WHERE code = 1))
ON CONFLICT (activity_id) DO NOTHING;

INSERT INTO public.expense_types (expense_type_id, expense_name) VALUES
  ('9eca27e0-0000-4000-8000-000000000001', 'Viaticos ca27e0')
ON CONFLICT (expense_type_id) DO NOTHING;

INSERT INTO public.servicios (taxonomy_id, code, name, practica_id) VALUES
  ('9aca27e0-0000-4000-8000-000000000001', 'SV1', 'Servicio Uno ca27e0', (SELECT practica_id FROM public.practicas WHERE code = 1))
ON CONFLICT (taxonomy_id) DO NOTHING;

-- ── Personal: 7 con rol (u1-u7) + 1 worker puro (u8, sin user_roles) ──────────────────────
-- u1 admin (firm) · u2 senior_partner (firm) · u3 partner (socio de E1/E2/E5/E6/E9/E10, categoría
-- Socio) · u4 manager (gerente de E1/E3, categoría Gerente) · u5 ita_manager (gerente de E4,
-- funcion=0 -> scope_count=0) · u6 senior SIN el permiso nuevo (categoría "Sin Categoria
-- Presupuestada", worker que carga horas igual) · u7 risk_partner (socio de E7, categoría
-- Socio -- confirma que NO recibe alcance departamental) · u8 worker puro, categoría Senior.
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    SELECT ('a0ca27e0-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'dash-cartera-test-' || n || '@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      FROM generate_series(1, 9) n
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, short_name, is_active,
                          practica_id, society_id, category_id)
SELECT ('50ca27e0-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       ('a0ca27e0-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       'CA27E0', 'Sujeto' || lpad(n::text, 2, '0'), 'CA27E0-' || lpad(n::text, 2, '0'),
       true,
       (SELECT practica_id FROM public.practicas WHERE code = 1),
       (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
       CASE n
         WHEN 3 THEN 'c0ca27e0-0000-4000-8000-000000000001'::uuid  -- u3 partner: Socio
         WHEN 4 THEN 'c0ca27e0-0000-4000-8000-000000000002'::uuid  -- u4 manager: Gerente
         WHEN 5 THEN 'c0ca27e0-0000-4000-8000-000000000002'::uuid  -- u5 ita_manager: Gerente
         WHEN 6 THEN 'c0ca27e0-0000-4000-8000-000000000007'::uuid  -- u6 senior: Sin Categoria
         WHEN 7 THEN 'c0ca27e0-0000-4000-8000-000000000001'::uuid  -- u7 risk_partner: Socio
         WHEN 8 THEN 'c0ca27e0-0000-4000-8000-000000000003'::uuid  -- u8 worker: Senior
         ELSE NULL
       END
  FROM generate_series(1, 9) n;
-- u10: socio de la SEGUNDA práctica (code=2), staff puro sin auth.users -- nadie lo
-- impersona. Carga horas en E1, que es de la práctica 1: es el caso real que reportó el
-- operador (un socio de Compliance trabajando un encargo de Auditoría). Su category_id es
-- el 'Socio' de SU práctica, distinto del 'Socio' que presupuesta E1.
INSERT INTO public.staff (staff_id, first_name, last_name, short_name, is_active,
                          practica_id, society_id, category_id)
SELECT '50ca27e0-0000-4000-8000-000000000010', 'CA27E0', 'Sujeto10', 'CA27E0-10', true,
       p.practica_id,
       (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
       (SELECT c.category_id FROM public.categories c
         WHERE c.practica_id = p.practica_id AND c.category_name = 'Socio')
  FROM public.practicas p WHERE p.code = 2;

-- u9: staff puro (sin auth.users/user_roles) usado SOLO como manager_id "de utilería" de E8
-- (Gastos sobregirado) y de E10 -- fund_request_work_orders exige que el encargo de la OT
-- tenga gerente asignado; ningún llamante impersona a u9, así que no altera ningún alcance
-- probado.

-- u11 (MF-03, review.md iteración 1): staff puro con MUCHAS líneas pendientes, para
-- reproducir el caso en que una sola persona agota el LIMIT 20 de la Cola y esconde a todas
-- las demás. Nadie lo impersona y no carga NINGUNA hora (sus aprobaciones no tienen
-- time_entries detrás, así que aportan 0 h): así el escenario no mueve ningún total ya
-- fijado por las otras aserciones.
INSERT INTO public.staff (staff_id, first_name, last_name, short_name, is_active,
                          practica_id, society_id, category_id)
VALUES ('50ca27e0-0000-4000-8000-000000000011', 'CA27E0', 'Sujeto11', 'CA27E0-11', true,
        (SELECT practica_id FROM public.practicas WHERE code = 1),
        (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
        'c0ca27e0-0000-4000-8000-000000000003')
ON CONFLICT (staff_id) DO NOTHING;

INSERT INTO public.user_roles (user_id, role_key) VALUES
  ('a0ca27e0-0000-4000-8000-000000000001', 'admin'),
  ('a0ca27e0-0000-4000-8000-000000000002', 'senior_partner'),
  ('a0ca27e0-0000-4000-8000-000000000003', 'partner'),
  ('a0ca27e0-0000-4000-8000-000000000004', 'manager'),
  ('a0ca27e0-0000-4000-8000-000000000005', 'ita_manager'),
  ('a0ca27e0-0000-4000-8000-000000000006', 'senior'),
  ('a0ca27e0-0000-4000-8000-000000000007', 'risk_partner')
ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

-- ── Encargos ───────────────────────────────────────────────────────────────────────────────
-- E1 Norte: OT Approved BOB, partner=u3, manager=u4, anio_fiscal=fy(), funcion=1, cierra en
--           "el mes que viene" (hito closing). E2: OT Approved BOB, partner=u3,
--           anio_fiscal=fy()-1 (KPI2 previous_*), fecha_cierre hace 3 meses (NO debe aparecer en
--           Hitos). E3: OT Pending_Approval, manager=u4, risk_status='Approved' (para no
--           duplicar pending_risk con E6). E4: funcion=0 (Administrativo), manager=u5, sin OT
--           -> excluido de TODO el tablero pese a estado derivado 4. E5: override=7
--           (Finalizado), partner=u3 -> excluido de scope pese a compartir partner_id con E1.
--           E6: override=4 (fuerza estado 4 pese a OT real Pending_Approval/riesgo Pending) --
--           partner=u3, mismo patrón que R11 del plan (encargo 4/5 sin OT aprobada). E7: OT
--           Approved BOB, partner=u7 (risk_partner) -- ajeno a u3/u4, visible solo para
--           firm-wide y para u7 mismo. E9: OT Draft + risk_status='Pending', partner=u3 --
--           el "borrador" que NO debe cargar a KPI5.
-- 0722-160 (merge de development): trg_enforce_administrative_engagement_rules exige que un
-- encargo con funcion <> 1 use el cliente interno de la sociedad del encargo. Este fixture es
-- sintetico y lo que prueba es la EXCLUSION por funcion del tablero, no el mapeo de cliente
-- interno -- ese mapeo tiene su propio test en rpc-0722-160-administrative-engagements.sql.
-- Se apaga el trigger solo para sembrar la fila; is_internal/activity_required quedan en su
-- default porque ninguna de las RPC del tablero los lee.
ALTER TABLE public.engagements DISABLE TRIGGER trg_enforce_administrative_engagement_rules;
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                status, fecha_cierre, society_id, partner_id, manager_id,
                                work_order_required, anio_fiscal, engagement_state_override,
                                funcion, taxonomy_id, practica) VALUES
  ('70ca27e0-0000-4000-8000-000000000001', '60ca27e0-0000-4000-8000-000000000001',
   'CA27E0 E1', 'CA27E0-E1', 'active', pg_temp.today() + 15,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000003', '50ca27e0-0000-4000-8000-000000000004',
   -- practica=1 (código de la práctica sembrada por el harness): E1 es el único encargo con
   -- matriz de trabajo (activity_worksheets), y enforce_worksheet_cell_practice_scope()
   -- (0825-183) exige engagements.practica resuelto para aceptar cualquier celda.
   true, pg_temp.fy(), NULL, 1, '9aca27e0-0000-4000-8000-000000000001', 1),
  ('70ca27e0-0000-4000-8000-000000000002', '60ca27e0-0000-4000-8000-000000000002',
   'CA27E0 E2', 'CA27E0-E2', 'active', pg_temp.today() - 90,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000003', NULL,
   true, pg_temp.fy() - 1, NULL, 1, '9aca27e0-0000-4000-8000-000000000001', NULL),
  ('70ca27e0-0000-4000-8000-000000000003', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E3', 'CA27E0-E3', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   NULL, '50ca27e0-0000-4000-8000-000000000004',
   true, pg_temp.fy(), NULL, 1, NULL, NULL),
  ('70ca27e0-0000-4000-8000-000000000004', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E4 no-cliente', 'CA27E0-E4', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   NULL, '50ca27e0-0000-4000-8000-000000000005',
   false, NULL, NULL, 0, NULL, NULL),
  ('70ca27e0-0000-4000-8000-000000000005', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E5 finalizado', 'CA27E0-E5', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000003', NULL,
   true, NULL, 7, 1, NULL, NULL),
  ('70ca27e0-0000-4000-8000-000000000006', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E6 override', 'CA27E0-E6', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000003', NULL,
   true, pg_temp.fy(), 4, 1, NULL, NULL),
  ('70ca27e0-0000-4000-8000-000000000007', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E7 ajeno', 'CA27E0-E7', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000007', NULL,
   true, pg_temp.fy(), NULL, 1, NULL, NULL),
  ('70ca27e0-0000-4000-8000-000000000009', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E9 borrador', 'CA27E0-E9', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000003', NULL,
   true, pg_temp.fy(), NULL, 1, NULL, NULL),
  -- E8: solo para el Top 3 de Gastos sobregirado -- partner=u6 (senior, sin el permiso del
  -- RPC y sin protagonismo en ningún otro alcance probado) para no alterar los conteos ya
  -- fijados de u3/u4/u5/u7; SÍ suma al unfiltered_scope_count firm-wide de admin/
  -- senior_partner (aserción 3, ajustado a 5).
  ('70ca27e0-0000-4000-8000-000000000008', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E8 gastos', 'CA27E0-E8', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000006', '50ca27e0-0000-4000-8000-000000000009',
   true, pg_temp.fy(), NULL, 1, NULL, NULL),
  -- E10 (SF-02, review.md iteración 1): finalizado CON datos reales -- partner=u3, OT
  -- Approved, presupuesto, horas en los tres estados y gastos en dos estados. Complementa a
  -- E5 (finalizado SIN OT, que cubre el camino de los ceros). manager=u9 de utilería:
  -- fund_request_work_orders exige gerente en el encargo.
  -- override arranca en NULL (no 7): check_wo_approved() bloquea CUALQUIER INSERT en
  -- time_entries cuando el override ya está en un estado no cargable -- solo 4/5 o NULL+OT-
  -- Approved permiten cargar horas. El override a 7 se aplica DESPUÉS de que las horas y
  -- aprobaciones de E10 ya existen (ver el UPDATE tras el bloque de aprobaciones, más abajo).
  -- Estado efectivo 7 -> queda fuera de scope/scope_all, así que NO mueve ningún conteo
  -- de las aserciones 3-21 (KPIs, cascada, categorías, cola, Horas por encargo).
  ('70ca27e0-0000-4000-8000-000000000010', '60ca27e0-0000-4000-8000-000000000003',
   'CA27E0 E10 finalizado con OT', 'CA27E0-E10', 'active', pg_temp.today() + 300,
   (SELECT society_id FROM public.society WHERE name = 'Harness Test Society'),
   '50ca27e0-0000-4000-8000-000000000003', '50ca27e0-0000-4000-8000-000000000009',
   true, pg_temp.fy(), NULL, 1, NULL, NULL)
ON CONFLICT (engagement_id) DO NOTHING;
ALTER TABLE public.engagements ENABLE TRIGGER trg_enforce_administrative_engagement_rules;

-- E5 finalizado: end_date dentro de la ventana de las aserciones de "hoy" (finalized_summary,
-- aserción 27) -- sin OT (a propósito, ver comentario de arriba), así que budget/executed/
-- gastos deben quedar en 0 pese a contar en finalized_summary.count. UUID literal (no
-- pg_temp.e()) porque ese helper todavía no está definido en este punto del archivo.
-- E10 (SF-02) cierra el mismo día: las dos filas caen dentro de la ventana de la aserción 27.
UPDATE public.engagements SET end_date = pg_temp.today()
WHERE engagement_id IN ('70ca27e0-0000-4000-8000-000000000005'::uuid,
                        '70ca27e0-0000-4000-8000-000000000010'::uuid);

-- ── Aserción 26: la tabla de bitácora arranca vacía (sin backfill) ───────────────────────
DO $$
DECLARE v_count int;
BEGIN
  SELECT COUNT(*) INTO v_count FROM public.portfolio_events;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: portfolio_events debería estar vacía antes de cualquier UPDATE de partner_id/manager_id, tiene % filas', v_count;
  END IF;
  RAISE NOTICE 'OK 26: la migración no inserta filas de backfill en portfolio_events -- arranca vacía';
END $$;

-- ── Órdenes de Trabajo ────────────────────────────────────────────────────────────────────
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, tax_rate,
                                adjustment_amount, approval_status, approved_at, risk_status, risk_approved_at) VALUES
  ('d0ca27e0-0000-4000-8000-000000000001', '70ca27e0-0000-4000-8000-000000000001',
   'BOB', 'High', 0.13, 0, 'Approved', (pg_temp.today() - 10)::timestamptz, 'Approved', (pg_temp.today() - 10)::timestamptz),
  ('d0ca27e0-0000-4000-8000-000000000002', '70ca27e0-0000-4000-8000-000000000002',
   'BOB', 'High', 0.13, 0, 'Approved', '2025-03-01T00:00:00Z', 'Approved', '2025-03-01T00:00:00Z'),
  ('d0ca27e0-0000-4000-8000-000000000003', '70ca27e0-0000-4000-8000-000000000003',
   'BOB', 'High', 0.13, 0, 'Pending_Approval', NULL, 'Approved', (pg_temp.today() - 2)::timestamptz),
  ('d0ca27e0-0000-4000-8000-000000000006', '70ca27e0-0000-4000-8000-000000000006',
   'BOB', 'High', 0.13, 0, 'Pending_Approval', NULL, 'Pending', NULL),
  ('d0ca27e0-0000-4000-8000-000000000007', '70ca27e0-0000-4000-8000-000000000007',
   'BOB', 'High', 0.13, 0, 'Approved', (pg_temp.today() - 200)::timestamptz, 'Approved', (pg_temp.today() - 200)::timestamptz),
  ('d0ca27e0-0000-4000-8000-000000000009', '70ca27e0-0000-4000-8000-000000000009',
   'BOB', 'High', 0.13, 0, 'Draft', NULL, 'Pending', NULL),
  ('d0ca27e0-0000-4000-8000-000000000008', '70ca27e0-0000-4000-8000-000000000008',
   'BOB', 'High', 0.13, 0, 'Approved', (pg_temp.today() - 50)::timestamptz, 'Approved', (pg_temp.today() - 50)::timestamptz),
  -- E10 (SF-02): OT Approved BOB -> rate_to_bob = 1, gastos y presupuesto directos en Bs.
  ('d0ca27e0-0000-4000-8000-000000000010', '70ca27e0-0000-4000-8000-000000000010',
   'BOB', 'High', 0.13, 0, 'Approved', (pg_temp.today() - 60)::timestamptz, 'Approved', (pg_temp.today() - 60)::timestamptz)
ON CONFLICT (wo_id) DO NOTHING;
-- E4/E5: sin OT (work_order_required=false en E4; override manda en E5 independientemente del wo_id).

-- ── wo_budget_lines: E1 con las 6 categorías (D-1/D-2), E2 con Senior ────────────────────
INSERT INTO public.wo_budget_lines (wo_line_id, wo_id, category_id, budgeted_hours, standard_rate) VALUES
  ('b1ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000001', 10, 100),  -- Socio
  ('b1ca27e0-0000-4000-8000-000000000002', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000002', 8, 80),    -- Gerente (D-1: manager)
  ('b1ca27e0-0000-4000-8000-000000000003', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000004', 4, 90),    -- Gerente/Asociado Senior (D-1: manager, LEG)
  ('b1ca27e0-0000-4000-8000-000000000004', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000005', 6, 70),    -- Especialista IT (NO manager)
  ('b1ca27e0-0000-4000-8000-000000000005', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000006', 5, 70),    -- Especialista Tax (NO manager)
  ('b1ca27e0-0000-4000-8000-000000000006', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000003', 20, 50),   -- Senior
  ('b1ca27e0-0000-4000-8000-000000000007', 'd0ca27e0-0000-4000-8000-000000000002', 'c0ca27e0-0000-4000-8000-000000000003', 5, 50),    -- E2 Senior
  ('b1ca27e0-0000-4000-8000-000000000010', 'd0ca27e0-0000-4000-8000-000000000010', 'c0ca27e0-0000-4000-8000-000000000003', 12, 50)    -- E10 Senior (SF-02: finalized_summary.budget_hours = 12)
ON CONFLICT (wo_line_id) DO NOTHING;
-- E1 total budget = 10+8+4+6+5+20 = 53h; KPI3 (solo Gerente+LEG) = 8+4 = 12h.

-- ── wo_expense_budget: E1 1000 BOB, E8 100 BOB (para el Top 3 sobregirado) ────────────────
INSERT INTO public.wo_expense_budget (wo_exp_id, wo_id, expense_type_id, budgeted_amount) VALUES
  ('b2ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', '9eca27e0-0000-4000-8000-000000000001', 1000),
  ('b2ca27e0-0000-4000-8000-000000000002', 'd0ca27e0-0000-4000-8000-000000000008', '9eca27e0-0000-4000-8000-000000000001', 100)
ON CONFLICT (wo_exp_id) DO NOTHING;

-- ── wo_staffing_requirements: E1 Gerente=1 / Senior=2 ─────────────────────────────────────
INSERT INTO public.wo_staffing_requirements (id, wo_id, category_id, staff_count) VALUES
  ('f1ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000002', 1),
  ('f1ca27e0-0000-4000-8000-000000000002', 'd0ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000003', 2)
ON CONFLICT (id) DO NOTHING;

-- ── Plan de pagos + cuotas de E1 (BOB, TC fijo=1 -> sin dependencia de exchange_rate_history) ─
ALTER TABLE public.wo_payment_plan DISABLE TRIGGER trg_wo_payment_plan_guard_exchange_rate;
ALTER TABLE public.wo_payment_plan DISABLE TRIGGER trg_wo_payment_plan_sync_fixed_installments;
ALTER TABLE public.wo_payment_installments DISABLE TRIGGER trg_wo_payment_installments_guard_exchange_rate;
ALTER TABLE public.wo_payment_installments DISABLE TRIGGER trg_wo_payment_installments_guard_delete;

INSERT INTO public.wo_payment_plan (plan_id, wo_id, exchange_rate, exchange_rate_mode, payment_days) VALUES
  ('e0ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 1, 'fijo', 30)
ON CONFLICT (plan_id) DO NOTHING;

-- i1 Completed (cobrada hace 3 días, facturada hace 10 -> avg_collection_days = 7)
-- i2 Invoiced (a cobrar en today+3 -> next_7_days "collect")
-- i3 Pending (agreed_invoice_date=today-1 -> en mora)
-- i4 Pending (agreed_invoice_date=today+3 -> next_7_days "invoice")
INSERT INTO public.wo_payment_installments (installment_id, plan_id, wo_id, installment_number,
    amount, status,
    agreed_invoice_date, agreed_payment_date, collection_invoice_date, collection_payment_date, payment_date_actual,
    invoice_exchange_rate, payment_exchange_rate) VALUES
  ('f0ca27e0-0000-4000-8000-000000000001', 'e0ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 1,
   300, 'Completed',
   pg_temp.today() - 10, pg_temp.today() - 5, pg_temp.today() - 10, pg_temp.today() - 4, pg_temp.today() - 3,
   1, 1),
  ('f0ca27e0-0000-4000-8000-000000000002', 'e0ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 2,
   300, 'Invoiced',
   pg_temp.today() - 5, pg_temp.today() + 3, pg_temp.today() - 5, NULL, NULL,
   1, NULL),
  ('f0ca27e0-0000-4000-8000-000000000003', 'e0ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 3,
   200, 'Pending',
   pg_temp.today() - 1, pg_temp.today() + 29, NULL, NULL, NULL,
   NULL, NULL),
  ('f0ca27e0-0000-4000-8000-000000000004', 'e0ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 4,
   200, 'Pending',
   pg_temp.today() + 3, pg_temp.today() + 33, NULL, NULL, NULL,
   NULL, NULL)
ON CONFLICT (installment_id) DO NOTHING;

ALTER TABLE public.wo_payment_installments ENABLE TRIGGER trg_wo_payment_installments_guard_delete;
ALTER TABLE public.wo_payment_installments ENABLE TRIGGER trg_wo_payment_installments_guard_exchange_rate;
ALTER TABLE public.wo_payment_plan ENABLE TRIGGER trg_wo_payment_plan_sync_fixed_installments;
ALTER TABLE public.wo_payment_plan ENABLE TRIGGER trg_wo_payment_plan_guard_exchange_rate;

-- ── Gastos: E1 70% ejecutado (partner=u3), E8 150% (sobregirado, va primero en el Top 3;
-- E8 es ajeno a u3, así que esta pieza se verifica con admin -- firm-wide, aserción 18) ──
INSERT INTO public.fund_requests (fund_request_id, request_number, requester_staff_id, total_requested_amount, currency, status) VALUES
  ('f3ca27e0-0000-4000-8000-000000000001', 'FR-CA27E0-1', '50ca27e0-0000-4000-8000-000000000004', 800, 'BOB', 'borrador'),
  ('f3ca27e0-0000-4000-8000-000000000002', 'FR-CA27E0-2', '50ca27e0-0000-4000-8000-000000000009', 150, 'BOB', 'borrador'),
  -- SF-02: gastos de E10 (finalizado con datos reales)
  ('f3ca27e0-0000-4000-8000-000000000003', 'FR-CA27E0-3', '50ca27e0-0000-4000-8000-000000000009', 370, 'BOB', 'borrador')
ON CONFLICT (fund_request_id) DO NOTHING;

-- fre_validate_wo_in_request() exige que el wo_id de cada gasto esté enlazado a su fund
-- request via fund_request_work_orders antes de poder insertar el gasto.
INSERT INTO public.fund_request_work_orders (fr_wo_id, fund_request_id, wo_id, allocated_amount) VALUES
  ('f4ca27e0-0000-4000-8000-000000000001', 'f3ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 800),
  ('f4ca27e0-0000-4000-8000-000000000002', 'f3ca27e0-0000-4000-8000-000000000002', 'd0ca27e0-0000-4000-8000-000000000008', 150),
  ('f4ca27e0-0000-4000-8000-000000000003', 'f3ca27e0-0000-4000-8000-000000000003', 'd0ca27e0-0000-4000-8000-000000000010', 370)
ON CONFLICT (fr_wo_id) DO NOTHING;

INSERT INTO public.fund_request_expenses (fre_id, fund_request_id, wo_id, expense_type_id, expense_date, amount, currency, status) VALUES
  ('f2ca27e0-0000-4000-8000-000000000001', 'f3ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', '9eca27e0-0000-4000-8000-000000000001', pg_temp.today(), 400, 'BOB', 'revisado_asistente'),
  ('f2ca27e0-0000-4000-8000-000000000002', 'f3ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', '9eca27e0-0000-4000-8000-000000000001', pg_temp.today(), 300, 'BOB', 'aprobado_gerente'),
  ('f2ca27e0-0000-4000-8000-000000000003', 'f3ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', '9eca27e0-0000-4000-8000-000000000001', pg_temp.today(), 100, 'BOB', 'pendiente_aprobacion'),
  ('f2ca27e0-0000-4000-8000-000000000004', 'f3ca27e0-0000-4000-8000-000000000002', 'd0ca27e0-0000-4000-8000-000000000008', '9eca27e0-0000-4000-8000-000000000001', pg_temp.today(), 150, 'BOB', 'revisado_asistente'),
  -- E10 (SF-02): 250 revisado_asistente SÍ cuenta como ejecutado; 120 aprobado_gerente NO
  -- (§18.6). finalized_summary.executed_expenses_bob debe dar exactamente 250.
  ('f2ca27e0-0000-4000-8000-000000000005', 'f3ca27e0-0000-4000-8000-000000000003', 'd0ca27e0-0000-4000-8000-000000000010', '9eca27e0-0000-4000-8000-000000000001', pg_temp.today(), 250, 'BOB', 'revisado_asistente'),
  ('f2ca27e0-0000-4000-8000-000000000006', 'f3ca27e0-0000-4000-8000-000000000003', 'd0ca27e0-0000-4000-8000-000000000010', '9eca27e0-0000-4000-8000-000000000001', pg_temp.today(), 120, 'BOB', 'aprobado_gerente')
ON CONFLICT (fre_id) DO NOTHING;
-- E1: executed=700/budget=1000 -> 70%. E8: executed=150/budget=100 -> 150% (sobregirado, primero en top3).
-- E10 no entra al bloque de Gastos (estado 7, fuera de `scope`): sus gastos solo se ven en
-- finalized_summary.executed_expenses_bob.

-- ── Matriz de trabajo de E1: v1 (10h) y v2 (53h, la que cuenta -- sin doble conteo) ───────
INSERT INTO public.activity_worksheets (id, engagement_id, wo_id, version, status, updated_at) VALUES
  ('a1ca27e0-0000-4000-8000-000000000001', '70ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 1, 'approved', pg_temp.today() - 30),
  ('a1ca27e0-0000-4000-8000-000000000002', '70ca27e0-0000-4000-8000-000000000001', 'd0ca27e0-0000-4000-8000-000000000001', 2, 'approved', pg_temp.today() - 5)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.activity_worksheet_cells (id, worksheet_id, category_id, activity_id, budget_hours) VALUES
  ('a2ca27e0-0000-4000-8000-000000000001', 'a1ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000002', 'acca27e0-0000-4000-8000-000000000001', 6),
  ('a2ca27e0-0000-4000-8000-000000000002', 'a1ca27e0-0000-4000-8000-000000000001', 'c0ca27e0-0000-4000-8000-000000000002', 'acca27e0-0000-4000-8000-000000000002', 4),
  ('a2ca27e0-0000-4000-8000-000000000003', 'a1ca27e0-0000-4000-8000-000000000002', 'c0ca27e0-0000-4000-8000-000000000002', 'acca27e0-0000-4000-8000-000000000001', 30),
  ('a2ca27e0-0000-4000-8000-000000000004', 'a1ca27e0-0000-4000-8000-000000000002', 'c0ca27e0-0000-4000-8000-000000000002', 'acca27e0-0000-4000-8000-000000000002', 23)
ON CONFLICT (id) DO NOTHING;
-- v1 total = 10h (vieja); v2 total = 53h (la vigente -- coincide a propósito con el
-- presupuesto total de E1 para probar la coherencia KPI4 = activities.total_budget_hours,
-- aserción 12b, con un llamante cuyo `scope` es exactamente {E1} (u4, manager único de E1)).

-- ── Periodos semanales (staff, week_start_date) ───────────────────────────────────────────
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year) VALUES
  ('15ca27e0-0000-4000-8000-000000000001', '50ca27e0-0000-4000-8000-000000000004', pg_temp.today() - 7, 1, 2026),   -- P1 u4
  ('15ca27e0-0000-4000-8000-000000000002', '50ca27e0-0000-4000-8000-000000000004', pg_temp.fy_start() + 1, 2, 2025),   -- P2 u4 (dentro de la ventana FY, fuera del periodo visible; label `year` inerte)
  ('15ca27e0-0000-4000-8000-000000000003', '50ca27e0-0000-4000-8000-000000000008', pg_temp.today() - 7, 1, 2026),   -- P3 u8
  ('15ca27e0-0000-4000-8000-000000000004', '50ca27e0-0000-4000-8000-000000000008', pg_temp.today() - 14, 2, 2026),  -- P4 u8 (rechazada)
  ('15ca27e0-0000-4000-8000-000000000006', '50ca27e0-0000-4000-8000-000000000008', pg_temp.today() - 35, 3, 2026),  -- P6 u8 (Cola: antigua, alert)
  -- P7/P8 u8 (SF-02): horas de E10, el finalizado con datos reales
  ('15ca27e0-0000-4000-8000-000000000007', '50ca27e0-0000-4000-8000-000000000008', pg_temp.today() - 21, 4, 2026),
  ('15ca27e0-0000-4000-8000-000000000008', '50ca27e0-0000-4000-8000-000000000008', pg_temp.today() - 28, 5, 2026)
ON CONFLICT (period_id) DO NOTHING;

-- MF-03: 21 periodos de u11, todos MÁS ANTIGUOS que los de u4 (today-7) y u8 (today-35) --
-- con el LIMIT 20 aplicado sobre líneas crudas y ORDER BY week_start_date ASC, estas 21
-- barrían el cupo entero y u4/u8 desaparecían del payload. Los week_start van de today-42
-- hacia atrás, así que su plazo de carga (week_start + 6 + 30) cae SIEMPRE antes de hoy y
-- no agrega hitos "lock_deadline" a la ventana de la aserción 20.
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year)
SELECT ('15ca27e0-0000-4000-8000-' || lpad((100 + i)::text, 12, '0'))::uuid,
       '50ca27e0-0000-4000-8000-000000000011',
       pg_temp.today() - 42 - (7 * i), 10 + i, 2026
  FROM generate_series(0, 20) i
ON CONFLICT (period_id) DO NOTHING;

-- ── Horas cargadas sobre E1 (orden real: primero las horas, después las aprobaciones -- ver
-- protect_approved_time_entries()) ───────────────────────────────────────────────────────
INSERT INTO public.time_entries (time_id, date_worked, hours_logged, staff_id, engagement_id,
                                 activity_id, period_id, is_forecast) VALUES
  -- te1: u4, ACT1, P1 (aprobada más abajo), dentro del periodo y del FY -> 3h aprobadas
  ('16ca27e0-0000-4000-8000-000000000001', pg_temp.today() - 5, 3, '50ca27e0-0000-4000-8000-000000000004',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001',
   '15ca27e0-0000-4000-8000-000000000001', false),
  -- te2: u4, ACT2, SIN periodo -> pendiente, 2h, dentro del periodo visible
  ('16ca27e0-0000-4000-8000-000000000002', pg_temp.today() - 5, 2, '50ca27e0-0000-4000-8000-000000000004',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000002',
   NULL, false),
  -- te3: u4, ACT1, P2, dentro del FY pero FUERA del periodo visible -> 4h aprobadas
  -- (aserción 11: "la hora fuera del periodo pero dentro del FY sí cuenta" para KPI 3)
  ('16ca27e0-0000-4000-8000-000000000003', pg_temp.fy_start(), 4, '50ca27e0-0000-4000-8000-000000000004',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001',
   '15ca27e0-0000-4000-8000-000000000002', false),
  -- te4: u8, ACT1, P3 (aprobada) -> 5h aprobadas, dentro del periodo
  ('16ca27e0-0000-4000-8000-000000000004', pg_temp.today() - 5, 5, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001',
   '15ca27e0-0000-4000-8000-000000000003', false),
  -- te5: u8, ACT2, SIN periodo -> pendiente, 4h
  ('16ca27e0-0000-4000-8000-000000000005', pg_temp.today() - 5, 4, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000002',
   NULL, false),
  -- te6: u8, ACT1, P4 (rechazada más abajo) -> 1.5h rechazadas, NO cuentan en ningún lado
  -- (fecha distinta de te4: mismo staff/engagement/activity con date_worked=today-5 ya lo usa
  -- te4, y hay un índice único (staff_id,engagement_id,activity_id,date_worked,is_forecast))
  ('16ca27e0-0000-4000-8000-000000000006', pg_temp.today() - 4, 1.5, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001',
   '15ca27e0-0000-4000-8000-000000000004', false),
  -- te7: u8, ACT1, is_forecast=true -> excluida siempre, sea cual sea su bucket
  ('16ca27e0-0000-4000-8000-000000000007', pg_temp.today() - 5, 2, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001',
   NULL, true),
  -- te8: u4, ACT2, P1 (pendiente explícita más abajo) -> 2.5h pendientes, dentro del periodo
  ('16ca27e0-0000-4000-8000-000000000008', pg_temp.today() - 6, 2.5, '50ca27e0-0000-4000-8000-000000000004',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000002',
   '15ca27e0-0000-4000-8000-000000000001', false),
  -- te9: u8, ACT1, P6 (pendiente explícita, antigua) -> 6h, Cola con alerta (semana 5)
  ('16ca27e0-0000-4000-8000-000000000009', pg_temp.today() - 36, 6, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001',
   '15ca27e0-0000-4000-8000-000000000006', false),
  -- te10: u6, ACT1, SIN periodo -> pendiente, categoría "Sin Categoria Presupuestada"
  -- (presupuesto 0 en esa categoría, aserción 15: sigue apareciendo)
  ('16ca27e0-0000-4000-8000-000000000010', pg_temp.today() - 5, 3, '50ca27e0-0000-4000-8000-000000000006',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001',
   NULL, false),
  -- te_e6: u3, ACT1, sobre E6 (override=4, sin presupuesto real) -> sobregiro garantizado
  ('16ca27e0-0000-4000-8000-000000000011', pg_temp.today() - 5, 5, '50ca27e0-0000-4000-8000-000000000003',
   '70ca27e0-0000-4000-8000-000000000006', 'acca27e0-0000-4000-8000-000000000001',
   NULL, false),
  -- te12: u10 (Socio de la práctica 2) carga 7h en E1, que es de la práctica 1 -> pendiente,
  -- dentro del periodo visible, en CA3 para no mover los números de la Cascada. Aserción 29:
  -- estas horas deben caer en el MISMO 'Socio' que presupuesta E1 (el de la práctica 1), no
  -- abrir una segunda fila homónima.
  ('16ca27e0-0000-4000-8000-000000000012', pg_temp.today() - 5, 7, '50ca27e0-0000-4000-8000-000000000010',
   '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000003',
   NULL, false),
  -- SF-02, horas de E10 (finalizado): 7 aprobadas + 2 pendientes = 9 ejecutadas de vida
  -- completa; las 3 rechazadas NO cuentan. E10 está fuera de `scope` (estado 7), así que
  -- estas horas solo se ven en finalized_summary.executed_hours.
  ('16ca27e0-0000-4000-8000-000000000013', pg_temp.today() - 20, 7, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000010', 'acca27e0-0000-4000-8000-000000000001',
   '15ca27e0-0000-4000-8000-000000000007', false),
  ('16ca27e0-0000-4000-8000-000000000014', pg_temp.today() - 19, 2, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000010', 'acca27e0-0000-4000-8000-000000000002',
   NULL, false),
  ('16ca27e0-0000-4000-8000-000000000015', pg_temp.today() - 27, 3, '50ca27e0-0000-4000-8000-000000000008',
   '70ca27e0-0000-4000-8000-000000000010', 'acca27e0-0000-4000-8000-000000000001',
   '15ca27e0-0000-4000-8000-000000000008', false)
ON CONFLICT (time_id) DO NOTHING;

INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status) VALUES
  ('17ca27e0-0000-4000-8000-000000000001', '15ca27e0-0000-4000-8000-000000000001', '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001', 'approved'),  -- te1
  ('17ca27e0-0000-4000-8000-000000000002', '15ca27e0-0000-4000-8000-000000000002', '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001', 'approved'),  -- te3
  ('17ca27e0-0000-4000-8000-000000000003', '15ca27e0-0000-4000-8000-000000000003', '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001', 'approved'),  -- te4
  ('17ca27e0-0000-4000-8000-000000000004', '15ca27e0-0000-4000-8000-000000000004', '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001', 'rejected'),  -- te6
  ('17ca27e0-0000-4000-8000-000000000005', '15ca27e0-0000-4000-8000-000000000001', '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000002', 'pending'),   -- te8 (Cola: reciente, weeks_old=1)
  ('17ca27e0-0000-4000-8000-000000000006', '15ca27e0-0000-4000-8000-000000000006', '70ca27e0-0000-4000-8000-000000000001', 'acca27e0-0000-4000-8000-000000000001', 'pending'),   -- te9 (Cola: antigua, weeks_old=5, alert)
  -- SF-02, E10: te13 aprobada / te15 rechazada (te14 va sin periodo -> pendiente por defecto)
  ('17ca27e0-0000-4000-8000-000000000007', '15ca27e0-0000-4000-8000-000000000007', '70ca27e0-0000-4000-8000-000000000010', 'acca27e0-0000-4000-8000-000000000001', 'approved'),
  ('17ca27e0-0000-4000-8000-000000000008', '15ca27e0-0000-4000-8000-000000000008', '70ca27e0-0000-4000-8000-000000000010', 'acca27e0-0000-4000-8000-000000000001', 'rejected')
ON CONFLICT (approval_id) DO NOTHING;

-- MF-03: las 21 líneas pendientes de u11 sobre E1. A propósito SIN time_entries detrás --
-- la Cola las cuenta igual (hours = COALESCE(SUM(...), 0) = 0), así que reproducen el
-- escenario del LIMIT sin tocar ni una sola suma de horas del resto del tablero.
INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status)
SELECT ('17ca27e0-0000-4000-8000-' || lpad((100 + i)::text, 12, '0'))::uuid,
       ('15ca27e0-0000-4000-8000-' || lpad((100 + i)::text, 12, '0'))::uuid,
       '70ca27e0-0000-4000-8000-000000000001',
       'acca27e0-0000-4000-8000-000000000001',
       'pending'
  FROM generate_series(0, 20) i
ON CONFLICT (approval_id) DO NOTHING;

-- E10 (SF-02): AHORA que sus horas y aprobaciones ya existen, se fuerza el override a 7
-- (Finalizado) -- igual que en la vida real, un encargo se finaliza DESPUÉS de haber
-- registrado su trabajo, nunca antes. check_wo_approved() habría rechazado cualquier
-- time_entries insertado con override=7 desde el inicio.
UPDATE public.engagements SET engagement_state_override = 7
WHERE engagement_id = '70ca27e0-0000-4000-8000-000000000010'::uuid;

-- ── Helpers (patrón de rpc-dash-socio-partner-overview.sql) ──────────────────────────────
CREATE FUNCTION pg_temp.impersonate(p_sub text) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true)
$$;
CREATE FUNCTION pg_temp.u(n integer) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT 'a0ca27e0-0000-4000-8000-' || lpad(n::text, 12, '0')
$$;
CREATE FUNCTION pg_temp.s(n integer) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT ('50ca27e0-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.e(n integer) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT ('70ca27e0-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.c(n integer) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT ('60ca27e0-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.has_eng(p_items jsonb, p_id uuid) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e WHERE (e->>'engagement_id')::uuid = p_id)
$$;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- Aserciones 23-24: bitácora de asignaciones -- corren como dueño de la tabla, ANTES del
-- SET LOCAL ROLE authenticated (el trigger no depende del rol del llamante; se prueba
-- directo contra la tabla real, igual que cualquier otra migración de esquema).
-- ══════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE v_before int; v_after int;
BEGIN
  SELECT COUNT(*) INTO v_before FROM public.portfolio_events;

  -- E2: manager_id NULL -> u3 (cambio real) -> exactamente 1 evento nuevo
  UPDATE public.engagements SET manager_id = pg_temp.s(3) WHERE engagement_id = pg_temp.e(2);
  SELECT COUNT(*) INTO v_after FROM public.portfolio_events;
  IF v_after - v_before <> 1 THEN
    RAISE EXCEPTION 'FAIL: cambiar manager_id de NULL a un valor debía generar exactamente 1 evento, generó %', v_after - v_before;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.portfolio_events
    WHERE engagement_id = pg_temp.e(2) AND event_type = 'manager_assigned'
      AND subject_staff_id = pg_temp.s(3) AND previous_staff_id IS NULL
  ) THEN
    RAISE EXCEPTION 'FAIL: el evento manager_assigned de E2 no tiene los valores esperados';
  END IF;

  -- Repetir el mismo valor -> sin evento nuevo
  UPDATE public.engagements SET manager_id = pg_temp.s(3) WHERE engagement_id = pg_temp.e(2);
  SELECT COUNT(*) INTO v_after FROM public.portfolio_events;
  IF v_after - v_before <> 1 THEN
    RAISE EXCEPTION 'FAIL: repetir el mismo manager_id no debía generar un evento nuevo';
  END IF;

  -- Cambiar otra columna cualquiera -> sin evento nuevo
  UPDATE public.engagements SET engagement_name = engagement_name || ' (editado)' WHERE engagement_id = pg_temp.e(2);
  SELECT COUNT(*) INTO v_after FROM public.portfolio_events;
  IF v_after - v_before <> 1 THEN
    RAISE EXCEPTION 'FAIL: cambiar engagement_name no debía generar un evento';
  END IF;

  RAISE NOTICE 'OK 23: la bitácora genera exactamente 1 evento manager_assigned por cambio real; no-op y otras columnas no generan eventos';
END $$;

DO $$
BEGIN
  BEGIN
    UPDATE public.portfolio_events SET event_type = 'partner_assigned' WHERE engagement_id = pg_temp.e(2);
    RAISE EXCEPTION 'FAIL: UPDATE sobre portfolio_events debía fallar (append-only)';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%append-only%' THEN
      RAISE EXCEPTION 'FAIL: UPDATE sobre portfolio_events falló con un error inesperado: %', SQLERRM;
    END IF;
  END;

  BEGIN
    DELETE FROM public.portfolio_events WHERE engagement_id = pg_temp.e(2);
    RAISE EXCEPTION 'FAIL: DELETE sobre portfolio_events debía fallar (append-only)';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%append-only%' THEN
      RAISE EXCEPTION 'FAIL: DELETE sobre portfolio_events falló con un error inesperado: %', SQLERRM;
    END IF;
  END;

  RAISE NOTICE 'OK 24: UPDATE y DELETE directos sobre portfolio_events fallan (append-only)';
END $$;

SET LOCAL ROLE authenticated;

-- ══════════════════════════════════════════════════════════════════════════════════════
-- Aserciones 1-22, 25: RPC portfolio_overview()
-- ══════════════════════════════════════════════════════════════════════════════════════

-- ── 1. Sin sesión -> FORBIDDEN: no session ────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    PERFORM public.portfolio_overview(
      pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
    RAISE EXCEPTION 'FAIL: sin sesión debía lanzar FORBIDDEN: no session';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'FORBIDDEN: no session%' THEN
      RAISE EXCEPTION 'FAIL: excepción inesperada sin sesión: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'OK 1: sin sesión (auth.uid() NULL), portfolio_overview() lanza FORBIDDEN: no session';
END $$;

-- ── 2. senior (u6, sin el permiso) -> FORBIDDEN: dashboard.portfolio.read ─────────────────
DO $$
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(6));
  BEGIN
    PERFORM public.portfolio_overview(
      pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
    RAISE EXCEPTION 'FAIL: senior (sin dashboard.portfolio.read) debía lanzar FORBIDDEN';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'FORBIDDEN: dashboard.portfolio.read%' THEN
      RAISE EXCEPTION 'FAIL: excepción inesperada para senior: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'OK 2: senior (u6), sin dashboard.portfolio.read -> FORBIDDEN: dashboard.portfolio.read';
END $$;

-- ── 3. admin / senior_partner: scope_kind=firm, mismo unfiltered_scope_count (5), incluye E7 ─
DO $$
DECLARE v_admin jsonb; v_sp jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(1));
  v_admin := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  PERFORM pg_temp.impersonate(pg_temp.u(2));
  v_sp := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());

  IF v_admin->'meta'->>'scope_kind' <> 'firm' OR v_sp->'meta'->>'scope_kind' <> 'firm' THEN
    RAISE EXCEPTION 'FAIL: admin/senior_partner deben ver scope_kind=firm';
  END IF;
  IF (v_admin->'meta'->>'unfiltered_scope_count')::int <> 5 OR (v_sp->'meta'->>'unfiltered_scope_count')::int <> 5 THEN
    RAISE EXCEPTION 'FAIL: unfiltered_scope_count esperado 5 (E1,E2,E6,E7,E8), admin=%, senior_partner=%',
      v_admin->'meta'->>'unfiltered_scope_count', v_sp->'meta'->>'unfiltered_scope_count';
  END IF;
  IF NOT pg_temp.has_eng(v_admin->'engagement_rows', pg_temp.e(7)) THEN
    RAISE EXCEPTION 'FAIL: admin (firm-wide) debía ver E7 en engagement_rows';
  END IF;
  RAISE NOTICE 'OK 3: admin y senior_partner ven scope_kind=firm, unfiltered_scope_count=5, incluye E7';
END $$;

-- ── 4. partner (u3): scope_kind=own, ve E1/E2/E6; no ve E7/E4/E5/E3/E9. risk_partner (u7):
-- mismo predicado, ve SOLO E7 (sin alcance departamental) ────────────────────────────────
DO $$
DECLARE v_partner jsonb; v_risk jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v_partner := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF v_partner->'meta'->>'scope_kind' <> 'own' THEN
    RAISE EXCEPTION 'FAIL: partner scope_kind esperado own, obtuvo %', v_partner->'meta'->>'scope_kind';
  END IF;
  IF (v_partner->'meta'->>'unfiltered_scope_count')::int <> 3 THEN
    RAISE EXCEPTION 'FAIL: partner unfiltered_scope_count esperado 3 (E1,E2,E6), obtuvo %', v_partner->'meta'->>'unfiltered_scope_count';
  END IF;
  IF NOT (pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(1))
          AND pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(2))
          AND pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(6))) THEN
    RAISE EXCEPTION 'FAIL: partner debía ver E1, E2 y E6';
  END IF;
  IF pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(7))
     OR pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(4))
     OR pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(5))
     OR pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(3))
     OR pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(9))
     OR pg_temp.has_eng(v_partner->'engagement_rows', pg_temp.e(10)) THEN
    RAISE EXCEPTION 'FAIL: partner NO debía ver E7 (ajeno), E4 (funcion 0), E5/E10 (finalizados), E3 (pendiente) ni E9 (borrador)';
  END IF;

  PERFORM pg_temp.impersonate(pg_temp.u(7));
  v_risk := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF v_risk->'meta'->>'scope_kind' <> 'own' THEN
    RAISE EXCEPTION 'FAIL: risk_partner scope_kind esperado own, obtuvo %', v_risk->'meta'->>'scope_kind';
  END IF;
  IF (v_risk->'meta'->>'unfiltered_scope_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: risk_partner unfiltered_scope_count esperado 1 (solo E7), obtuvo %', v_risk->'meta'->>'unfiltered_scope_count';
  END IF;
  IF NOT pg_temp.has_eng(v_risk->'engagement_rows', pg_temp.e(7)) THEN
    RAISE EXCEPTION 'FAIL: risk_partner debía ver E7 (su propio partner_id)';
  END IF;
  IF pg_temp.has_eng(v_risk->'engagement_rows', pg_temp.e(1)) THEN
    RAISE EXCEPTION 'FAIL: risk_partner NO debía ver E1 -- sin alcance departamental (mismo predicado que partner)';
  END IF;
  RAISE NOTICE 'OK 4: partner ve E1/E2/E6 (own), no ve E7/E4/E5/E3/E9; risk_partner ve SOLO E7 -- sin alcance departamental';
END $$;

-- ── 5. manager (u4) ve E1, no E3 (pendiente); ita_manager (u5), manager solo de E4
-- (funcion 0) -> scope_count = 0 ─────────────────────────────────────────────────────────
DO $$
DECLARE v_mgr jsonb; v_ita jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v_mgr := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v_mgr->'meta'->>'unfiltered_scope_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: manager unfiltered_scope_count esperado 1 (solo E1), obtuvo %', v_mgr->'meta'->>'unfiltered_scope_count';
  END IF;
  IF NOT pg_temp.has_eng(v_mgr->'engagement_rows', pg_temp.e(1)) OR pg_temp.has_eng(v_mgr->'engagement_rows', pg_temp.e(3)) THEN
    RAISE EXCEPTION 'FAIL: manager debía ver E1 y no E3 (estado 1, pendiente)';
  END IF;

  PERFORM pg_temp.impersonate(pg_temp.u(5));
  v_ita := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v_ita->'meta'->>'scope_count')::int <> 0 OR (v_ita->'meta'->>'unfiltered_scope_count')::int <> 0 THEN
    RAISE EXCEPTION 'FAIL: ita_manager (manager solo de E4, funcion 0) debía tener scope_count=0, obtuvo %', v_ita->'meta'->>'scope_count';
  END IF;
  RAISE NOTICE 'OK 5: manager ve E1 (no E3); ita_manager (solo E4, funcion 0) -> scope_count=0';
END $$;

-- ── 6. p_client_id del cliente de E1 reduce scope_count sin afectar unfiltered_scope_count
-- ni filters.clients ─────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_unfiltered jsonb; v_filtered jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v_unfiltered := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end(), NULL);
  v_filtered := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end(), pg_temp.c(1));

  IF (v_filtered->'meta'->>'scope_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: filtrando por el cliente de E1, scope_count esperado 1, obtuvo %', v_filtered->'meta'->>'scope_count';
  END IF;
  IF (v_filtered->'meta'->>'unfiltered_scope_count')::int <> (v_unfiltered->'meta'->>'unfiltered_scope_count')::int THEN
    RAISE EXCEPTION 'FAIL: p_client_id no debía cambiar unfiltered_scope_count';
  END IF;
  IF jsonb_array_length(v_filtered->'filters'->'clients') <> jsonb_array_length(v_unfiltered->'filters'->'clients') THEN
    RAISE EXCEPTION 'FAIL: p_client_id no debía cambiar filters.clients';
  END IF;
  IF jsonb_array_length(v_unfiltered->'filters'->'clients') <> 3 THEN
    RAISE EXCEPTION 'FAIL: filters.clients de partner debía listar 3 clientes (C1,C2,C3), listó %', jsonb_array_length(v_unfiltered->'filters'->'clients');
  END IF;
  RAISE NOTICE 'OK 6: p_client_id reduce scope_count (3->1) sin afectar unfiltered_scope_count ni filters.clients';
END $$;

-- ── 7. p_client_id inexistente/fuera de alcance -> scope_count=0, unfiltered_scope_count>0 ─
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end(), '00000000-0000-4000-8000-000000000000'::uuid);
  IF (v->'meta'->>'scope_count')::int <> 0 THEN
    RAISE EXCEPTION 'FAIL: cliente inexistente debía dar scope_count=0, obtuvo %', v->'meta'->>'scope_count';
  END IF;
  IF (v->'meta'->>'unfiltered_scope_count')::int <= 0 THEN
    RAISE EXCEPTION 'FAIL: unfiltered_scope_count debía seguir > 0 con un cliente inexistente';
  END IF;
  RAISE NOTICE 'OK 7: p_client_id inexistente -> scope_count=0, unfiltered_scope_count sin cambios';
END $$;

-- ── 8. Validaciones de rango ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(1));
  BEGIN
    PERFORM public.portfolio_overview(pg_temp.today() + 1, pg_temp.today(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
    RAISE EXCEPTION 'FAIL: p_start > p_end debía lanzar INVALID_RANGE';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INVALID_RANGE%' THEN RAISE EXCEPTION 'FAIL: excepción inesperada: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.portfolio_overview(pg_temp.today() - 1, pg_temp.today(), pg_temp.fy(), pg_temp.fy_end(), pg_temp.fy_start());
    RAISE EXCEPTION 'FAIL: p_fy_start > p_fy_end debía lanzar INVALID_FISCAL_RANGE';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INVALID_FISCAL_RANGE%' THEN RAISE EXCEPTION 'FAIL: excepción inesperada: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.portfolio_overview(pg_temp.today() - 1, pg_temp.today(), 1900, pg_temp.fy_start(), pg_temp.fy_end());
    RAISE EXCEPTION 'FAIL: p_fiscal_year fuera de rango debía lanzar INVALID_FISCAL_YEAR';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INVALID_FISCAL_YEAR%' THEN RAISE EXCEPTION 'FAIL: excepción inesperada: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'OK 8: p_start>p_end -> INVALID_RANGE; p_fy_start>p_fy_end -> INVALID_FISCAL_RANGE; p_fiscal_year fuera de rango -> INVALID_FISCAL_YEAR';
END $$;

-- ── 9. KPI 1 (u3, FY actual): cuenta E1 y E6, no E2 (anio_fiscal fy()-1) ───────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v->'kpis'->'engagements'->>'total')::int <> 2 THEN
    RAISE EXCEPTION 'FAIL: KPI1 total esperado 2 (E1,E6), obtuvo %', v->'kpis'->'engagements'->>'total';
  END IF;
  IF (v->'kpis'->'engagements'->>'approved')::int <> 2 OR (v->'kpis'->'engagements'->>'emergency')::int <> 0 THEN
    RAISE EXCEPTION 'FAIL: KPI1 approved/emergency inesperados: %', v->'kpis'->'engagements';
  END IF;
  RAISE NOTICE 'OK 9: KPI1 con p_fiscal_year=fy() cuenta E1 y E6 (total=2, approved=2), no E2 (anio_fiscal fy()-1)';
END $$;

-- ── 10. KPI 2: clientes/servicios del FY actual vs el anterior ────────────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v->'kpis'->'clients_services'->>'clients')::int <> 2 THEN
    RAISE EXCEPTION 'FAIL: KPI2 clients esperado 2 (C1,C3 via E1/E6), obtuvo %', v->'kpis'->'clients_services'->>'clients';
  END IF;
  IF (v->'kpis'->'clients_services'->>'services')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: KPI2 services esperado 1 (solo E1 tiene taxonomy_id), obtuvo %', v->'kpis'->'clients_services'->>'services';
  END IF;
  IF (v->'kpis'->'clients_services'->>'previous_clients')::int <> 1 OR (v->'kpis'->'clients_services'->>'previous_services')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: KPI2 previous_* esperado 1/1 (E2, FY anterior), obtuvo %', v->'kpis'->'clients_services';
  END IF;
  RAISE NOTICE 'OK 10: KPI2 clients=2/services=1 (FY actual); previous_clients=1/previous_services=1 (FY anterior, E2)';
END $$;

-- ── 11. KPI 3 (u4, categoría 'Gerente' con default_role_key='manager'): budget=12
-- (Gerente+LEG), approved incluye la hora fuera del periodo pero dentro del FY (D-1, D-2).
-- 2026-09-20: el KPI se adapta a la categoría del llamante, pero para un gerente el
-- resultado no cambia -- esta aserción es la que garantiza que la generalización no movió
-- el caso original (role_key='manager' agrupa igual que el literal de antes) ─────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF v->'kpis'->'my_role_hours'->>'role_label' <> 'Gerente'
     OR v->'kpis'->'my_role_hours'->>'role_key' <> 'manager' THEN
    RAISE EXCEPTION 'FAIL: KPI3(u4) debía identificarse como Gerente/manager, obtuvo %', v->'kpis'->'my_role_hours';
  END IF;
  IF (v->'kpis'->'my_role_hours'->>'budget')::numeric <> 12 THEN
    RAISE EXCEPTION 'FAIL: KPI3 budget esperado 12 (Gerente 8 + LEG 4), obtuvo %', v->'kpis'->'my_role_hours'->>'budget';
  END IF;
  IF (v->'kpis'->'my_role_hours'->>'approved')::numeric <> 7 THEN
    RAISE EXCEPTION 'FAIL: KPI3 approved esperado 7 (te1=3 en periodo + te3=4 fuera del periodo pero dentro del FY), obtuvo %', v->'kpis'->'my_role_hours'->>'approved';
  END IF;
  IF (v->'kpis'->'my_role_hours'->>'pending')::numeric <> 4.5 THEN
    RAISE EXCEPTION 'FAIL: KPI3 pending esperado 4.5 (te2=2 + te8=2.5), obtuvo %', v->'kpis'->'my_role_hours'->>'pending';
  END IF;
  RAISE NOTICE 'OK 11: KPI3 (u4, Gerente/manager) budget=12, approved=7 (incluye horas fuera del periodo pero dentro del FY), pending=4.5 -- solo mis horas';
END $$;

-- ── 11c. KPI 3 adaptativo (decisión del operador 2026-09-20): u3 es SOCIO, nunca manager_id.
-- Con el KPI clavado en 'manager' le daba 0/0 por construcción -- el bug que reportó en vivo.
-- Ahora el conjunto son los encargos donde ocupa SU rol estructural (partner_id=u3 -> E1, E6)
-- y el presupuesto, las líneas de su categoría. La 'Socio' del fixture tiene
-- default_role_key NULL a propósito (cero_11 lo deja sin poblar cuando el default_app_role
-- mapea a más de un role_key), así que esto ejercita el RESPALDO POR NOMBRE ────────────────
DO $$
DECLARE v jsonb; v_k jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  v_k := v->'kpis'->'my_role_hours';

  IF v_k->>'role_label' <> 'Socio' OR v_k->'role_key' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'FAIL: KPI3(u3) debía identificarse como Socio con role_key NULL (respaldo por nombre), obtuvo %', v_k;
  END IF;
  IF (v_k->>'budget')::numeric <> 10 THEN
    RAISE EXCEPTION 'FAIL: KPI3(u3) budget esperado 10 (línea Socio de E1; E6 no tiene OT aprobada), obtuvo %', v_k->>'budget';
  END IF;
  IF (v_k->>'approved')::numeric <> 0 OR (v_k->>'pending')::numeric <> 5 THEN
    RAISE EXCEPTION 'FAIL: KPI3(u3) esperado approved=0/pending=5 (te_e6, sus únicas horas en el FY), obtuvo %', v_k;
  END IF;
  RAISE NOTICE 'OK 11c: KPI3 se adapta a la categoría del llamante -- u3 (Socio) ve 5/10 h sobre sus encargos como socio, ya no 0/0';
END $$;

-- ── 11b. KPI 3 · catálogo D-1: Gerente/Asociado Senior suma; especialistas IT/Tax no ──────
-- (verificado indirectamente: budget=12 = 8 (Gerente) + 4 (LEG); si sumara los 6h/5h de los
-- especialistas, budget sería 23 -- la aserción 11 ya lo cubre numéricamente)
DO $$
BEGIN
  RAISE NOTICE 'OK 11b: catálogo D-1 confirmado por la aserción 11 (budget=12 excluye 6h Especialista IT y 5h Especialista Tax de E1)';
END $$;

-- ── 12. KPI 4 (D-2): scope_fy completo (socio o gerente); u3 (nunca manager) tiene KPI4 > 0;
-- rechazadas/forecast no cuentan ─────────────────────────────────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v->'kpis'->'portfolio_progress'->>'budget')::numeric <> 53 THEN
    RAISE EXCEPTION 'FAIL: KPI4(u3) budget esperado 53 (E1 completo; E6 sin OT aprobada aporta 0), obtuvo %', v->'kpis'->'portfolio_progress'->>'budget';
  END IF;
  IF (v->'kpis'->'portfolio_progress'->>'approved')::numeric <> 12 THEN
    RAISE EXCEPTION 'FAIL: KPI4(u3) approved esperado 12 (te1+te3+te4, todo el equipo), obtuvo %', v->'kpis'->'portfolio_progress'->>'approved';
  END IF;
  IF (v->'kpis'->'portfolio_progress'->>'pending')::numeric <> 29.5 THEN
    RAISE EXCEPTION 'FAIL: KPI4(u3) pending esperado 29.5 (te2+te8+te9+te5+te10+te12 de E1 + 5h de E6), obtuvo %', v->'kpis'->'portfolio_progress'->>'pending';
  END IF;
  IF (v->'kpis'->'portfolio_progress'->>'budget')::numeric <= 0 THEN
    RAISE EXCEPTION 'FAIL: KPI4(u3, nunca manager) debía ser > 0 (D-2: cuenta si es socio o gerente)';
  END IF;
  RAISE NOTICE 'OK 12: KPI4 (D-2) opera sobre scope_fy completo -- u3 (socio, nunca gerente) tiene budget=53>0, approved=12, pending=29.5 (rechazadas/forecast excluidas; incluye te12, la hora cruzada de otra práctica)';
END $$;

-- ── 12b. KPI 4 · coherencia con §5.3: budget = activities.total_budget_hours cuando el
-- periodo cubre el FY completo y el llamante tiene un único encargo en ambos conjuntos ────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v := public.portfolio_overview(pg_temp.fy_start(), pg_temp.fy_end(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v->'kpis'->'portfolio_progress'->>'budget')::numeric <> (v->'activities'->>'total_budget_hours')::numeric THEN
    RAISE EXCEPTION 'FAIL: portfolio_progress.budget (%) debía igualar activities.total_budget_hours (%) para u4 con periodo=FY completo',
      v->'kpis'->'portfolio_progress'->>'budget', v->'activities'->>'total_budget_hours';
  END IF;
  IF (v->'activities'->>'total_budget_hours')::numeric <> 53 THEN
    RAISE EXCEPTION 'FAIL: activities.total_budget_hours esperado 53 (worksheet v2 de E1), obtuvo %', v->'activities'->>'total_budget_hours';
  END IF;
  RAISE NOTICE 'OK 12b: KPI4.budget = activities.total_budget_hours = 53 (u4, único encargo, periodo=FY completo)';
END $$;

-- ── 13. KPI 5: over_budget_count (vida completa); pending_wo_count / pending_risk_count
-- separados por llamante; el borrador (E9, Draft+Pending) no cuenta ──────────────────────
DO $$
DECLARE v_u3 jsonb; v_u4 jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v_u3 := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v_u3->'kpis'->'review'->>'over_budget_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: over_budget_count(u3) esperado 1 (E6: 5h sobre 0h de presupuesto), obtuvo %', v_u3->'kpis'->'review'->>'over_budget_count';
  END IF;
  IF (v_u3->'kpis'->'review'->>'pending_wo_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: pending_wo_count(u3) esperado 1 (E6), obtuvo %', v_u3->'kpis'->'review'->>'pending_wo_count';
  END IF;
  IF (v_u3->'kpis'->'review'->>'pending_risk_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: pending_risk_count(u3) esperado 1 (E6); el borrador E9 (Draft+Pending) NO debía contar. Obtuvo %', v_u3->'kpis'->'review'->>'pending_risk_count';
  END IF;

  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v_u4 := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v_u4->'kpis'->'review'->>'pending_wo_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: pending_wo_count(u4) esperado 1 (E3), obtuvo %', v_u4->'kpis'->'review'->>'pending_wo_count';
  END IF;
  IF (v_u4->'kpis'->'review'->>'pending_risk_count')::int <> 0 THEN
    RAISE EXCEPTION 'FAIL: pending_risk_count(u4) esperado 0 (E3 tiene risk_status=Approved), obtuvo %', v_u4->'kpis'->'review'->>'pending_risk_count';
  END IF;
  RAISE NOTICE 'OK 13: KPI5 -- over_budget_count(u3)=1 (E6, vida completa); pending_wo_count(u4)=1 (E3); pending_risk_count(u3)=1 (E6), el borrador E9 no cuenta';
END $$;

-- ── 14. Cascada: total_budget_hours = worksheet v2 de E1 (v1 no se duplica); ejecutado por
-- activity_id con split aprobado/pendiente en [p_start,p_end] ───────────────────────────
DO $$
DECLARE v jsonb; v_act1 jsonb; v_act2 jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v->'activities'->>'total_budget_hours')::numeric <> 53 THEN
    RAISE EXCEPTION 'FAIL: total_budget_hours esperado 53 (v2, sin duplicar v1=10), obtuvo %', v->'activities'->>'total_budget_hours';
  END IF;
  SELECT e INTO v_act1 FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = 'CA1';
  SELECT e INTO v_act2 FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = 'CA2';
  IF (v_act1->>'budget_hours')::numeric <> 30 OR (v_act1->>'approved_hours')::numeric <> 8 OR (v_act1->>'pending_hours')::numeric <> 3 THEN
    RAISE EXCEPTION 'FAIL: CA1 esperado budget=30/approved=8/pending=3, obtuvo %', v_act1;
  END IF;
  IF (v_act2->>'budget_hours')::numeric <> 23 OR (v_act2->>'approved_hours')::numeric <> 0 OR (v_act2->>'pending_hours')::numeric <> 8.5 THEN
    RAISE EXCEPTION 'FAIL: CA2 esperado budget=23/approved=0/pending=8.5, obtuvo %', v_act2;
  END IF;
  RAISE NOTICE 'OK 14: Cascada usa la worksheet v2 (53h, sin duplicar v1); split aprobado/pendiente por actividad en el periodo visible';
END $$;

-- ── 15. Horas por categoría: presupuesto desde wo_budget_lines; ejecutado por la categoría
-- homónima de la práctica del encargo (hours.exec_category_id -- para u4/u6/u8, de la misma
-- práctica, coincide con su propia categoría); categoría con horas y sin presupuesto sigue
-- apareciendo. El caso cruzado entre prácticas lo cubre la aserción 29 ───────────────────
DO $$
DECLARE v jsonb; v_ger jsonb; v_sen jsonb; v_sin jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  SELECT e INTO v_ger FROM jsonb_array_elements(v->'categories'->'items') e WHERE e->>'category_name' = 'Gerente';
  SELECT e INTO v_sen FROM jsonb_array_elements(v->'categories'->'items') e WHERE e->>'category_name' = 'Senior';
  SELECT e INTO v_sin FROM jsonb_array_elements(v->'categories'->'items') e WHERE e->>'category_name' = 'Sin Categoria Presupuestada';

  IF (v_ger->>'budget_hours')::numeric <> 8 OR (v_ger->>'approved_hours')::numeric <> 3 OR (v_ger->>'pending_hours')::numeric <> 4.5 THEN
    RAISE EXCEPTION 'FAIL: categoría Gerente esperada budget=8/approved=3/pending=4.5 (te2=2 + te8=2.5), obtuvo %', v_ger;
  END IF;
  IF (v_sen->>'budget_hours')::numeric <> 20 OR (v_sen->>'approved_hours')::numeric <> 5 OR (v_sen->>'pending_hours')::numeric <> 4 THEN
    RAISE EXCEPTION 'FAIL: categoría Senior esperada budget=20/approved=5/pending=4 (te5), obtuvo %', v_sen;
  END IF;
  IF v_sin IS NULL THEN
    RAISE EXCEPTION 'FAIL: la categoría "Sin Categoria Presupuestada" (sin línea en wo_budget_lines, con 3h pendientes de u6) debía aparecer igual';
  END IF;
  IF (v_sin->>'budget_hours')::numeric <> 0 OR (v_sin->>'pending_hours')::numeric <> 3 THEN
    RAISE EXCEPTION 'FAIL: "Sin Categoria Presupuestada" esperada budget=0/pending=3, obtuvo %', v_sin;
  END IF;
  RAISE NOTICE 'OK 15: Horas por categoría -- presupuesto de wo_budget_lines, ejecutado por la categoría de la práctica del encargo; categoría sin presupuesto (con ejecución) sigue apareciendo';
END $$;

-- ── 16. Presupuesto de personal: Gerente=1/Senior=2 (wo_staffing_requirements); ejecutado
-- cuenta personas distintas SIN filtrar por aprobación; categoría sin requisito -> NULL ───
DO $$
DECLARE v jsonb; v_ger jsonb; v_sen jsonb; v_sin jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  SELECT e INTO v_ger FROM jsonb_array_elements(v->'staffing') e WHERE e->>'category_name' = 'Gerente';
  SELECT e INTO v_sen FROM jsonb_array_elements(v->'staffing') e WHERE e->>'category_name' = 'Senior';
  SELECT e INTO v_sin FROM jsonb_array_elements(v->'staffing') e WHERE e->>'category_name' = 'Sin Categoria Presupuestada';

  IF (v_ger->>'budgeted')::int <> 1 OR (v_ger->>'executed')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: staffing Gerente esperado budgeted=1/executed=1 (u4), obtuvo %', v_ger;
  END IF;
  IF (v_sen->>'budgeted')::int <> 2 OR (v_sen->>'executed')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: staffing Senior esperado budgeted=2/executed=1 (u8, aunque tenga horas rechazadas también), obtuvo %', v_sen;
  END IF;
  IF v_sin IS NULL OR v_sin->'budgeted' <> 'null'::jsonb OR (v_sin->>'executed')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: staffing "Sin Categoria Presupuestada" esperado budgeted=NULL/executed=1 (u6), obtuvo %', v_sin;
  END IF;
  RAISE NOTICE 'OK 16: Presupuesto de personal -- Gerente=1/Senior=2 (staffing requirements); ejecutado sin filtrar por aprobación; categoría sin requisito -> budgeted NULL';
END $$;

-- ── 17. Facturación: by_status acotado al periodo por agreed_invoice_date; next_7_days
-- incluye la cuota a today+3 y excluye la vencida; conversión a BOB correcta (TC=1) ──────
DO $$
DECLARE v jsonb; v_next7 jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());

  IF (v->'collections'->'by_status'->'collected'->>'count')::int <> 1
     OR (v->'collections'->'by_status'->'collected'->>'amount_bob')::numeric <> 300 THEN
    RAISE EXCEPTION 'FAIL: collections.by_status.collected esperado count=1/amount_bob=300, obtuvo %', v->'collections'->'by_status'->'collected';
  END IF;
  IF (v->'collections'->'by_status'->'in_arrears'->>'count')::int <> 1
     OR (v->'collections'->'by_status'->'in_arrears'->>'amount_bob')::numeric <> 200 THEN
    RAISE EXCEPTION 'FAIL: collections.by_status.in_arrears esperado count=1/amount_bob=200 (i3, vencida), obtuvo %', v->'collections'->'by_status'->'in_arrears';
  END IF;
  IF (v->'collections'->>'avg_collection_days')::numeric <> 7 THEN
    RAISE EXCEPTION 'FAIL: avg_collection_days esperado 7, obtuvo %', v->'collections'->>'avg_collection_days';
  END IF;

  v_next7 := v->'collections'->'next_7_days';
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_next7) e WHERE e->>'installment_id' = 'f0ca27e0-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'FAIL: next_7_days debía incluir i2 (agreed_payment_date=today+3)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_next7) e WHERE e->>'installment_id' = 'f0ca27e0-0000-4000-8000-000000000004') THEN
    RAISE EXCEPTION 'FAIL: next_7_days debía incluir i4 (agreed_invoice_date=today+3)';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_next7) e WHERE e->>'installment_id' = 'f0ca27e0-0000-4000-8000-000000000003') THEN
    RAISE EXCEPTION 'FAIL: next_7_days NO debía incluir i3 (vencida, agreed_invoice_date=today-1)';
  END IF;
  RAISE NOTICE 'OK 17: Facturación -- by_status acotado al periodo, avg_collection_days=7, next_7_days incluye i2/i4 y excluye la vencida i3';
END $$;

-- ── 18. Gastos: executed_bob suma SOLO revisado_asistente en el periodo -- decisión del
-- operador 2026-09-18, corrige inconsistencia con partner_overview() (que ya distinguía
-- reviewed_bob de manager_approved_bob): un gasto cuenta como "ejecutado" solo cuando
-- concluye el flujo completo (Contabilidad revisa), no cuando el gerente lo aprueba.
-- pending_count cuenta pendiente_aprobacion + aprobado_gerente (sin periodo, son las de
-- hoy) -- aprobado_gerente sigue "pendiente" desde la óptica de Contabilidad; top3 ordena
-- sobregirados primero, luego pct desc, desempate por executed_bob desc; excluye
-- budget_bob=0. Se verifica con admin (firm-wide) porque E8 (el sobregirado) es ajeno a
-- u3/u4 a propósito (para no alterar los conteos de scope ya fijados en las aserciones
-- 3-21) ───────────────
DO $$
DECLARE v jsonb; v_top3 jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(1));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());

  IF (v->'expenses'->>'executed_bob')::numeric <> 550 THEN
    RAISE EXCEPTION 'FAIL: expenses.executed_bob esperado 550 (E1: 400 revisado_asistente + E8: 150 revisado_asistente -- aprobado_gerente de E1 NO cuenta), obtuvo %', v->'expenses'->>'executed_bob';
  END IF;
  IF (v->'expenses'->>'pending_count')::int <> 2 THEN
    RAISE EXCEPTION 'FAIL: expenses.pending_count esperado 2 (E1: 1 pendiente_aprobacion + 1 aprobado_gerente), obtuvo %', v->'expenses'->>'pending_count';
  END IF;

  v_top3 := v->'expenses'->'top3';
  IF jsonb_array_length(v_top3) <> 2 THEN
    RAISE EXCEPTION 'FAIL: top3 esperado 2 encargos con presupuesto de gastos (E1,E8), obtuvo %', jsonb_array_length(v_top3);
  END IF;
  IF (v_top3->0->>'engagement_id')::uuid <> pg_temp.e(8) THEN
    RAISE EXCEPTION 'FAIL: top3[0] debía ser E8 (150%%, sobregirado), obtuvo %', v_top3->0;
  END IF;
  IF (v_top3->1->>'engagement_id')::uuid <> pg_temp.e(1) THEN
    RAISE EXCEPTION 'FAIL: top3[1] debía ser E1 (40%%, solo revisado_asistente), obtuvo %', v_top3->1;
  END IF;
  IF ROUND((v_top3->1->>'pct')::numeric) <> 40 THEN
    RAISE EXCEPTION 'FAIL: top3[1].pct esperado ~40 (400/1000, sin contar aprobado_gerente), obtuvo %', v_top3->1->>'pct';
  END IF;
  RAISE NOTICE 'OK 18: Gastos (admin, firm-wide) -- executed_bob=550 (solo revisado_asistente), pending_count=2; top3 ordena E8 (150%%, sobregirado) antes que E1 (40%%)';
END $$;

-- ── 19. Cola: agrupa sin duplicar horas; total_hours/distinct_people; antigüedad y alerta.
-- MF-03 (review.md iteración 1): además, la consolidación por persona ocurre ANTES del
-- LIMIT 20 -- u11 tiene 21 líneas pendientes más antiguas que las de u4/u8 y, sin el fix,
-- se llevaba el cupo entero dejando a las otras dos personas fuera del payload ──────────
DO $$
DECLARE v jsonb; v_old jsonb; v_recent jsonb; v_bulk jsonb; v_items jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  v_items := v->'approval_queue'->'items';

  IF (v->'approval_queue'->>'total_hours')::numeric <> 8.5 THEN
    RAISE EXCEPTION 'FAIL: approval_queue.total_hours esperado 8.5 (2.5+6; las 21 líneas de u11 aportan 0 h), obtuvo %', v->'approval_queue'->>'total_hours';
  END IF;
  IF (v->'approval_queue'->>'distinct_people')::int <> 3 THEN
    RAISE EXCEPTION 'FAIL: approval_queue.distinct_people esperado 3 (u4,u8,u11), obtuvo %', v->'approval_queue'->>'distinct_people';
  END IF;
  IF (v->'approval_queue'->>'total_count')::int <> 23 THEN
    RAISE EXCEPTION 'FAIL: approval_queue.total_count esperado 23 (2 + 21 de u11), obtuvo %', v->'approval_queue'->>'total_count';
  END IF;

  -- El corazón de MF-03: 3 personas, 3 filas -- ni una fila por línea, ni personas perdidas.
  IF jsonb_array_length(v_items) <> 3 THEN
    RAISE EXCEPTION 'FAIL: la Cola debía traer exactamente 3 ítems (uno por persona), obtuvo %', jsonb_array_length(v_items);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e WHERE (e->>'staff_id')::uuid = pg_temp.s(4))
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e WHERE (e->>'staff_id')::uuid = pg_temp.s(8))
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e WHERE (e->>'staff_id')::uuid = pg_temp.s(11)) THEN
    RAISE EXCEPTION 'FAIL: la Cola debía incluir a u4, u8 y u11 -- con el LIMIT antes de consolidar, las 21 líneas de u11 escondían a u4/u8. Obtuvo %', v_items;
  END IF;
  -- De las 21 líneas de u11 se conserva la MÁS ANTIGUA (today-42-140 = today-182 -> 26 semanas).
  SELECT e INTO v_bulk FROM jsonb_array_elements(v_items) e WHERE (e->>'staff_id')::uuid = pg_temp.s(11);
  IF (v_bulk->>'weeks_old')::int <> 26 OR (v_bulk->>'alert')::boolean <> true THEN
    RAISE EXCEPTION 'FAIL: la fila de u11 debía quedarse con su línea más antigua (weeks_old=26, alert), obtuvo %', v_bulk;
  END IF;

  SELECT e INTO v_old FROM jsonb_array_elements(v->'approval_queue'->'items') e WHERE e->>'hours' = '6';
  SELECT e INTO v_recent FROM jsonb_array_elements(v->'approval_queue'->'items') e WHERE e->>'hours' = '2.5';
  IF (v_old->>'weeks_old')::int <> 5 OR (v_old->>'alert')::boolean <> true THEN
    RAISE EXCEPTION 'FAIL: la línea antigua (semana -35) esperaba weeks_old=5/alert=true, obtuvo %', v_old;
  END IF;
  IF (v_recent->>'weeks_old')::int <> 1 OR (v_recent->>'alert')::boolean <> false THEN
    RAISE EXCEPTION 'FAIL: la línea reciente (semana -7) esperaba weeks_old=1/alert=false, obtuvo %', v_recent;
  END IF;
  IF (v->'meta'->>'retro_days')::int <> 30 THEN
    RAISE EXCEPTION 'FAIL: meta.retro_days esperado 30 (default), obtuvo %', v->'meta'->>'retro_days';
  END IF;
  RAISE NOTICE 'OK 19: Cola -- total_hours=8.5, distinct_people=3, 3 ítems (uno por persona, consolidados ANTES del LIMIT: u11 con 21 líneas no esconde a u4/u8); línea antigua weeks_old=5/alert; reciente weeks_old=1/sin alerta; retro_days=30';
END $$;

-- ── 20. Hitos: closing del mes siguiente (E1); wo_approved del último mes (E1); un
-- fecha_cierre de hace 3 meses (E2) NO aparece; lock_deadline derivado de la línea antigua;
-- ignoran el selector de periodo, respetan el filtro de Cliente ─────────────────────────
DO $$
DECLARE v jsonb; v_filtered jsonb; v_milestones jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  -- Periodo deliberadamente angosto (no cubre ninguna de las fechas de hitos) para probar
  -- que Hitos IGNORA el selector de periodo (decisiones.md §7.2/§7.4).
  v := public.portfolio_overview(pg_temp.today(), pg_temp.today(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  v_milestones := v->'milestones';

  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_milestones) e
                 WHERE e->>'kind' = 'closing' AND (e->>'engagement_id')::uuid = pg_temp.e(1)) THEN
    RAISE EXCEPTION 'FAIL: Hitos debía incluir el cierre de E1 (today+15, mes que viene)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_milestones) e
                 WHERE e->>'kind' = 'wo_approved' AND (e->>'engagement_id')::uuid = pg_temp.e(1)) THEN
    RAISE EXCEPTION 'FAIL: Hitos debía incluir la OT aprobada de E1 (today-10, último mes)';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_milestones) e
             WHERE e->>'kind' = 'closing' AND (e->>'engagement_id')::uuid = pg_temp.e(2)) THEN
    RAISE EXCEPTION 'FAIL: Hitos NO debía incluir el cierre de E2 (hace 3 meses, fuera de la ventana)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_milestones) e
                 WHERE e->>'kind' = 'lock_deadline' AND (e->>'weeks')::int = 5) THEN
    RAISE EXCEPTION 'FAIL: Hitos debía incluir un lock_deadline derivado de la línea antigua (weeks=5)';
  END IF;

  -- Filtro de Cliente: el cliente de E2/E3/... (C2) no debe traer el cierre de E1 (cliente C1)
  v_filtered := (public.portfolio_overview(pg_temp.today(), pg_temp.today(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end(), pg_temp.c(2)))->'milestones';
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_filtered) e
             WHERE e->>'kind' = 'closing' AND (e->>'engagement_id')::uuid = pg_temp.e(1)) THEN
    RAISE EXCEPTION 'FAIL: Hitos con p_client_id=C2 NO debía traer el cierre de E1 (cliente C1) -- Hitos respeta el filtro de Cliente';
  END IF;
  RAISE NOTICE 'OK 20: Hitos -- closing (E1) y wo_approved (E1) presentes, cierre de E2 (3 meses) ausente, lock_deadline (semana 5) presente; ignora Periodo, respeta Cliente';
END $$;

-- ── 21. engagement_rows: E1 con budget/horas del periodo y over_budget de vida; excluye
-- E4/E5/E7/E9 para u3 ─────────────────────────────────────────────────────────────────────
DO $$
DECLARE v jsonb; v_e1 jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  SELECT e INTO v_e1 FROM jsonb_array_elements(v->'engagement_rows') e WHERE (e->>'engagement_id')::uuid = pg_temp.e(1);
  IF v_e1 IS NULL THEN RAISE EXCEPTION 'FAIL: engagement_rows debía incluir E1'; END IF;
  IF (v_e1->>'budget_hours')::numeric <> 53 THEN
    RAISE EXCEPTION 'FAIL: engagement_rows[E1].budget_hours esperado 53, obtuvo %', v_e1->>'budget_hours';
  END IF;
  IF (v_e1->>'approved_hours')::numeric <> 8 OR (v_e1->>'pending_hours')::numeric <> 18.5 THEN
    RAISE EXCEPTION 'FAIL: engagement_rows[E1] horas del periodo esperadas approved=8/pending=18.5 (todo el equipo, periodo visible, incluye las 7h cruzadas de te12), obtuvo %', v_e1;
  END IF;
  IF (v_e1->>'over_budget')::boolean <> false THEN
    RAISE EXCEPTION 'FAIL: E1 no debía estar sobregirado (36.5h de vida vs 53h de presupuesto)';
  END IF;
  IF pg_temp.has_eng(v->'engagement_rows', pg_temp.e(4))
     OR pg_temp.has_eng(v->'engagement_rows', pg_temp.e(5))
     OR pg_temp.has_eng(v->'engagement_rows', pg_temp.e(7))
     OR pg_temp.has_eng(v->'engagement_rows', pg_temp.e(9)) THEN
    RAISE EXCEPTION 'FAIL: engagement_rows NO debía incluir E4/E5/E7/E9 para u3';
  END IF;
  RAISE NOTICE 'OK 21: engagement_rows -- E1 con budget=53/approved=8/pending=18.5 (periodo), sin sobregiro; excluye E4/E5/E7/E9';
END $$;

-- ── 22. Sin PII; role_key solo en meta ────────────────────────────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(1));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF v::text ILIKE '%"email"%' OR v::text ILIKE '%"id_number"%'
     OR v::text ILIKE '%"aud_reg_number"%' OR v::text ILIKE '%"auth_user_id"%' THEN
    RAISE EXCEPTION 'FAIL: el payload expone una clave PII cruda: %', v;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v->'engagement_rows') e WHERE e ? 'role_key')
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v->'approval_queue'->'items') e WHERE e ? 'role_key') THEN
    RAISE EXCEPTION 'FAIL: un objeto anidado expone role_key (solo meta.role_key es aceptable)';
  END IF;
  RAISE NOTICE 'OK 22: sin email/id_number/aud_reg_number/auth_user_id en ningún nivel; role_key solo en meta';
END $$;

-- ── 25. Bitácora: authenticated no puede SELECT directo; el hito "assignment" llega por el
-- RPC cuando el evento corresponde al llamante y a su alcance ────────────────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  BEGIN
    PERFORM COUNT(*) FROM public.portfolio_events;
    RAISE EXCEPTION 'FAIL: authenticated no debía poder hacer SELECT directo sobre portfolio_events';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL; -- esperado
  END;

  v := public.portfolio_overview(pg_temp.today(), pg_temp.today(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v->'milestones') e
    WHERE e->>'kind' = 'assignment' AND (e->>'engagement_id')::uuid = pg_temp.e(2)
  ) THEN
    RAISE EXCEPTION 'FAIL: el hito "assignment" de E2 (manager_id NULL -> u3) debía llegar por el RPC a u3';
  END IF;
  RAISE NOTICE 'OK 25: authenticated no puede leer portfolio_events directo (insufficient_privilege); el hito "assignment" llega por el RPC al llamante correspondiente';
END $$;

-- ── 27. finalized_summary (fila resumen "Encargos finalizados", pedido del operador
-- 2026-09-19): dos encargos finalizados hoy, ambos de u3. E5 sin OT cubre el camino de los
-- ceros (LEFT/JOIN correctos con NULL de por medio, no crashea). E10 (SF-02, review.md
-- iteración 1) cubre el camino CON datos reales: presupuesto de OT, horas de vida completa
-- en los tres estados y gastos en dos estados -- antes solo se probaba que todo diera 0, así
-- que un error de cálculo en los tres agregados habría pasado inadvertido ─────────────────
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(3));
  v := public.portfolio_overview(pg_temp.today(), pg_temp.today(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v->'finalized_summary'->>'count')::int <> 2 THEN
    RAISE EXCEPTION 'FAIL: finalized_summary.count esperado 2 (E5 sin OT + E10 con OT, ambos end_date=hoy), obtuvo %', v->'finalized_summary'->>'count';
  END IF;
  -- Solo E10 aporta: E5 no tiene OT ni horas ni gastos.
  IF (v->'finalized_summary'->>'budget_hours')::numeric <> 12 THEN
    RAISE EXCEPTION 'FAIL: finalized_summary.budget_hours esperado 12 (línea Senior de E10; E5 aporta 0), obtuvo %', v->'finalized_summary'->>'budget_hours';
  END IF;
  IF (v->'finalized_summary'->>'executed_hours')::numeric <> 9 THEN
    RAISE EXCEPTION 'FAIL: finalized_summary.executed_hours esperado 9 (7 aprobadas + 2 pendientes de E10; las 3 rechazadas NO cuentan), obtuvo %', v->'finalized_summary'->>'executed_hours';
  END IF;
  IF (v->'finalized_summary'->>'executed_expenses_bob')::numeric <> 250 THEN
    RAISE EXCEPTION 'FAIL: finalized_summary.executed_expenses_bob esperado 250 (solo revisado_asistente; los 120 de aprobado_gerente NO cuentan, §18.6), obtuvo %', v->'finalized_summary'->>'executed_expenses_bob';
  END IF;
  -- E10 está finalizado: no debe filtrarse al cuerpo del tablero por ninguna vía.
  IF pg_temp.has_eng(v->'engagement_rows', pg_temp.e(10)) THEN
    RAISE EXCEPTION 'FAIL: E10 (estado 7) no debía aparecer en engagement_rows';
  END IF;
  RAISE NOTICE 'OK 27: finalized_summary -- count=2; E5 (sin OT) aporta 0 sin crashear y E10 aporta budget=12/executed=9 (rechazadas fuera)/gastos=250 (solo revisado_asistente)';
END $$;

-- ── 28. p_practica_id (pedido del operador 2026-09-19, admin/senior_partner): filtra por el
-- código de práctica traducido desde el uuid del selector -- solución al problema de
-- categoría/actividad duplicada al mezclar varias prácticas. E1 (practica=1, código
-- sembrado por el harness) sigue visible; E6 (practica IS NULL) queda excluido de un
-- filtro específico. filters.practicas lista el catálogo activo (no derivado de scope) ──
DO $$
DECLARE v jsonb; v_practica_id uuid;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(1));
  SELECT practica_id INTO v_practica_id FROM public.practicas WHERE code = 1;

  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end(), NULL, v_practica_id);
  IF NOT pg_temp.has_eng(v->'engagement_rows', pg_temp.e(1)) THEN
    RAISE EXCEPTION 'FAIL: con p_practica_id=code1, E1 (practica=1) debía seguir visible';
  END IF;
  IF pg_temp.has_eng(v->'engagement_rows', pg_temp.e(6)) THEN
    RAISE EXCEPTION 'FAIL: con p_practica_id=code1, E6 (practica NULL) debía quedar excluido';
  END IF;
  IF jsonb_array_length(v->'filters'->'practicas') < 1 THEN
    RAISE EXCEPTION 'FAIL: filters.practicas debía listar al menos la práctica sembrada por el harness';
  END IF;
  RAISE NOTICE 'OK 28: p_practica_id filtra por código (E1 visible, E6 sin práctica excluido); filters.practicas lista el catálogo activo';
END $$;

-- ── 29. BUG 2026-09-20 (categorías duplicadas): una persona de OTRA práctica trabajando el
-- encargo no abre una segunda fila homónima. u10 es 'Socio' de la práctica 2 y cargó 7h en
-- E1, que es de la práctica 1 y presupuesta 10h de su propio 'Socio'. Antes del fix, el
-- payload traía dos items 'Socio': uno con budget=10/exec=0 (el de la práctica 1) y otro con
-- budget=0/exec=7 (el de la práctica 2) -- la barra punteada y la barra naranja sueltas de la
-- captura del operador. Además: las horas cruzadas NUNCA se descartan (el filtro por práctica
-- que se probó antes las hacía desaparecer), y cada fila viaja con practica_abbr ─────────
DO $$
DECLARE v jsonb; v_socio jsonb; v_stf jsonb; v_cnt int; v_aud uuid; v_p2 uuid;
BEGIN
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  SELECT practica_id INTO v_aud FROM public.practicas WHERE code = 1;
  SELECT practica_id INTO v_p2  FROM public.practicas WHERE code = 2;
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());

  SELECT count(*) INTO v_cnt
    FROM jsonb_array_elements(v->'categories'->'items') e WHERE e->>'category_name' = 'Socio';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: se esperaba UNA sola fila "Socio" en categories.items (las 7h de u10, socio de otra práctica, van a la categoría de la práctica del encargo), obtuvo % filas: %',
      v_cnt, (SELECT jsonb_agg(e) FROM jsonb_array_elements(v->'categories'->'items') e WHERE e->>'category_name' = 'Socio');
  END IF;

  SELECT e INTO v_socio FROM jsonb_array_elements(v->'categories'->'items') e WHERE e->>'category_name' = 'Socio';
  IF (v_socio->>'category_id')::uuid <> (SELECT category_id FROM public.categories WHERE practica_id = v_aud AND category_name = 'Socio') THEN
    RAISE EXCEPTION 'FAIL: la fila "Socio" debía ser la de la práctica del encargo (code=1), obtuvo %', v_socio;
  END IF;
  IF (v_socio->>'budget_hours')::numeric <> 10 OR (v_socio->>'pending_hours')::numeric <> 7
     OR (v_socio->>'approved_hours')::numeric <> 0 THEN
    RAISE EXCEPTION 'FAIL: "Socio" esperado budget=10 (wo_budget_lines de E1) / pending=7 (te12, cruzada) / approved=0, obtuvo %', v_socio;
  END IF;
  IF v_socio->>'practica_abbr' <> 'AUD' THEN
    RAISE EXCEPTION 'FAIL: "Socio" debía traer practica_abbr=AUD (desambiguación de la vista "Todas"), obtuvo %', v_socio->>'practica_abbr';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v->'categories'->'items') e
              WHERE (e->>'category_id')::uuid = (SELECT category_id FROM public.categories WHERE practica_id = v_p2 AND category_name = 'Socio')) THEN
    RAISE EXCEPTION 'FAIL: la categoría "Socio" de la práctica 2 (la de la ficha de u10) no debía aparecer como fila propia';
  END IF;

  -- Presupuesto de personal: u10 cuenta como 1 persona en el 'Socio' de la práctica del
  -- encargo, sin requisito presupuestado (E1 solo pide Gerente=1/Senior=2).
  SELECT count(*) INTO v_cnt FROM jsonb_array_elements(v->'staffing') e WHERE e->>'category_name' = 'Socio';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: staffing debía traer UNA sola fila "Socio", obtuvo %', v_cnt;
  END IF;
  SELECT e INTO v_stf FROM jsonb_array_elements(v->'staffing') e WHERE e->>'category_name' = 'Socio';
  IF v_stf->'budgeted' <> 'null'::jsonb OR (v_stf->>'executed')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: staffing "Socio" esperado budgeted=NULL/executed=1 (u10), obtuvo %', v_stf;
  END IF;

  RAISE NOTICE 'OK 29: horas de otra práctica se atribuyen al "Socio" de la práctica DEL ENCARGO -- una sola fila (budget=10/pending=7), sin descartar las horas cruzadas, con practica_abbr para desambiguar';
END $$;

-- ── 30. Hitos fechados en La Paz, no en la zona de la sesión (20260917160000_dash_cartera_
-- portfolio_overview.sql, hitos new_engagement/wo_approved/risk_approved/assignment). Supabase corre en UTC y entre las 20:00 y las 24:00 de Bolivia la fecha UTC ya es
-- mañana: con `col::date` el hito caía fuera de `BETWEEN hoy-1 mes AND hoy` (o salía con la fecha del
-- día equivocado). El resto de la suite usa now() y solo falla en esa franja horaria; este chequeo
-- fabrica las horas (23:30 de La Paz) y fija timezone = UTC, así que falla con el bug a CUALQUIER
-- hora. Los cuatro hitos con fecha de timestamptz sobre E1 (en alcance de u3, ver OK 20) ──────────
DO $$
DECLARE
  v        jsonb;
  v_prev   text := current_setting('timezone');
  v_ayer   timestamptz := ((pg_temp.today() - 1) + time '23:30') AT TIME ZONE 'America/La_Paz';
  v_hoy    timestamptz := (pg_temp.today() + time '23:30')       AT TIME ZONE 'America/La_Paz';
  k        text;
BEGIN
  -- La suite quedó como `authenticated` (SET LOCAL ROLE más arriba): las fixtures se escriben como
  -- owner. session_replication_role = replica salta wo_guard_risk_approval, que frena reescribir
  -- risk_approved_at de una OT ya aprobada; solo afecta a este UPDATE de fixture.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE public.engagements SET created_at = v_ayer WHERE engagement_id = pg_temp.e(1);
  UPDATE public.work_orders SET approved_at = v_ayer, risk_approved_at = v_ayer WHERE engagement_id = pg_temp.e(1);
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO public.portfolio_events (engagement_id, event_type, subject_staff_id, occurred_at) VALUES
    (pg_temp.e(1), 'manager_assigned', pg_temp.s(3), v_ayer),
    (pg_temp.e(1), 'manager_assigned', pg_temp.s(3), v_hoy);
  EXECUTE 'SET LOCAL ROLE authenticated';

  PERFORM pg_temp.impersonate(pg_temp.u(3));
  PERFORM set_config('timezone', 'UTC', true);
  v := public.portfolio_overview(pg_temp.today(), pg_temp.today(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  PERFORM set_config('timezone', v_prev, true);

  -- 23:30 de ayer en La Paz es 03:30 de HOY en UTC: el hito debe llevar la fecha de ayer.
  FOREACH k IN ARRAY ARRAY['new_engagement', 'wo_approved', 'risk_approved', 'assignment'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v->'milestones') e
       WHERE e->>'kind' = k AND (e->>'engagement_id')::uuid = pg_temp.e(1)
         AND e->>'date' = (pg_temp.today() - 1)::text
    ) THEN
      RAISE EXCEPTION 'FAIL: el hito "%" de E1 a las 23:30 de ayer (La Paz) debía fecharse ayer con la sesión en UTC (¿usa col::date en vez de AT TIME ZONE?)', k;
    END IF;
  END LOOP;

  -- 23:30 de hoy en La Paz es 03:30 de MAÑANA en UTC: tiene que seguir dentro de `... AND hoy`.
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v->'milestones') e
     WHERE e->>'kind' = 'assignment' AND (e->>'engagement_id')::uuid = pg_temp.e(1)
       AND e->>'date' = pg_temp.today()::text
  ) THEN
    RAISE EXCEPTION 'FAIL: el hito "assignment" de E1 a las 23:30 de hoy (La Paz) desapareció con la sesión en UTC (cae "mañana" y queda fuera de la ventana)';
  END IF;
  RAISE NOTICE 'OK 30: los 4 hitos de timestamptz (new_engagement/wo_approved/risk_approved/assignment) se fechan en La Paz con la sesión en UTC, y el de las 23:30 de hoy no se cae de la ventana';
END $$;

-- ── 31. 1214-act-cascada: la lista de actividades sale del CATÁLOGO de la(s) práctica(s) en
-- pantalla (con ceros), en orden natural por código, más toda actividad con presupuesto u horas
-- aprobadas/pendientes > 0. Bloque aislado al final: las aserciones 1-30 ya corrieron, así que
-- ninguna de sus cifras exactas se mueve (bugs/EMS_implementado/dashboard/1214-act-cascada/
-- plan_v2.md §9.1). Fixture: CA4/CA10/CA8 activas sin datos (CA8 con specialty), CA5 inactiva sin
-- datos, CA6 inactiva con 1h pendiente, CA7 inactiva con 1h RECHAZADA (no es dato), CX1 de la
-- práctica 2 con 1h pendiente en E1 (trabajo cruzado), CX2 de la práctica 2 sin datos. Las horas
-- se cargan ANTES de la aprobación rechazada (protect_approved_time_entries) ───────────────────
DO $$
DECLARE
  v         jsonb;
  v_p1      uuid;
  v_p2      uuid;
  v_it      jsonb;
  v_expect  text[] := ARRAY['CA1', 'CA2', 'CA3', 'CA4', 'CA6', 'CA8', 'CA10', 'CX1'];
  k         text;
  v_pos     int;
  v_prev    int := 0;
  v_cnt     int;
  v_dist    int;
  v_sum     numeric;
BEGIN
  -- La suite quedó como `authenticated`: las fixtures se escriben como owner (igual que 30).
  EXECUTE 'RESET ROLE';
  SELECT practica_id INTO v_p1 FROM public.practicas WHERE code = 1;
  SELECT practica_id INTO v_p2 FROM public.practicas WHERE code = 2;

  INSERT INTO public.activity_codes (activity_id, activity_code, description, practica_id, is_active, specialty) VALUES
    ('acca27e0-0000-4000-8000-000000000004', 'CA4',  'Actividad Cuatro ca27e0', v_p1, true,  NULL),
    ('acca27e0-0000-4000-8000-000000000010', 'CA10', 'Actividad Diez ca27e0',   v_p1, true,  NULL),
    ('acca27e0-0000-4000-8000-000000000008', 'CA8',  'Actividad Ocho ca27e0',   v_p1, true,  'ita'),
    ('acca27e0-0000-4000-8000-000000000005', 'CA5',  'Actividad Cinco ca27e0',  v_p1, false, NULL),
    ('acca27e0-0000-4000-8000-000000000006', 'CA6',  'Actividad Seis ca27e0',   v_p1, false, NULL),
    ('acca27e0-0000-4000-8000-000000000007', 'CA7',  'Actividad Siete ca27e0',  v_p1, false, NULL),
    ('acca27e0-0000-4000-8000-0000000000c1', 'CX1',  'Cruzada Uno ca27e0',      v_p2, true,  NULL),
    ('acca27e0-0000-4000-8000-0000000000c2', 'CX2',  'Cruzada Dos ca27e0',      v_p2, true,  NULL);

  -- Periodo de u6 (sin periodos en el fixture) solo para poder RECHAZAR la hora de CA7.
  INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year) VALUES
    ('15ca27e0-0000-4000-8000-000000000201', pg_temp.s(6), pg_temp.today() - 7, 1, 2026);

  INSERT INTO public.time_entries (time_id, date_worked, hours_logged, staff_id, engagement_id,
                                   activity_id, period_id, is_forecast) VALUES
    -- CA6 (inactiva, sin periodo -> pendiente): 1h
    ('16ca27e0-0000-4000-8000-000000000201', pg_temp.today() - 5, 1, pg_temp.s(4), pg_temp.e(1),
     'acca27e0-0000-4000-8000-000000000006', NULL, false),
    -- CX1 (práctica 2, sin periodo -> pendiente): 1h cruzada en E1
    ('16ca27e0-0000-4000-8000-000000000202', pg_temp.today() - 5, 1, pg_temp.s(4), pg_temp.e(1),
     'acca27e0-0000-4000-8000-0000000000c1', NULL, false),
    -- CA7 (inactiva, periodo con línea rechazada más abajo): 1h que NO cuenta
    ('16ca27e0-0000-4000-8000-000000000203', pg_temp.today() - 5, 1, pg_temp.s(6), pg_temp.e(1),
     'acca27e0-0000-4000-8000-000000000007', '15ca27e0-0000-4000-8000-000000000201', false);

  INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status) VALUES
    ('17ca27e0-0000-4000-8000-000000000201', '15ca27e0-0000-4000-8000-000000000201', pg_temp.e(1),
     'acca27e0-0000-4000-8000-000000000007', 'rejected');

  EXECUTE 'SET LOCAL ROLE authenticated';

  -- 31a (CA-3, CA-4, D5/CA-13): el catálogo activo de la práctica sale con ceros, para u4 y u1.
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  FOREACH k IN ARRAY ARRAY['CA4', 'CA10', 'CA8'] LOOP
    SELECT e INTO v_it FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = k;
    IF v_it IS NULL THEN
      RAISE EXCEPTION 'FAIL 31a: % (activa, sin datos, práctica del alcance de u4) debía salir en la lista con ceros', k;
    END IF;
    IF (v_it->>'budget_hours')::numeric IS DISTINCT FROM 0 OR (v_it->>'approved_hours')::numeric IS DISTINCT FROM 0 OR (v_it->>'pending_hours')::numeric IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'FAIL 31a: % debía venir con budget=approved=pending=0, obtuvo %', k, v_it;
    END IF;
  END LOOP;
  PERFORM pg_temp.impersonate(pg_temp.u(1));
  v_it := NULL;
  SELECT e INTO v_it
    FROM jsonb_array_elements(public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end())->'activities'->'items') e
   WHERE e->>'activity_code' = 'CA8';
  IF v_it IS NULL THEN
    RAISE EXCEPTION 'FAIL 31a: CA8 (specialty ita) debía salir también para u1 admin: la lista no filtra por specialty ni por rol';
  END IF;

  -- 31b (CA-9, D3): inactiva sin datos NO sale; inactiva con datos > 0 sí; la hora rechazada no es dato.
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' IN ('CA5', 'CA7')) THEN
    RAISE EXCEPTION 'FAIL 31b: CA5 (inactiva sin datos) y CA7 (inactiva, solo horas rechazadas) NO debían aparecer';
  END IF;
  SELECT e INTO v_it FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = 'CA6';
  IF v_it IS NULL OR (v_it->>'pending_hours')::numeric IS DISTINCT FROM 1 OR (v_it->>'budget_hours')::numeric IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FAIL 31b: CA6 (inactiva con 1h pendiente) debía aparecer con pending=1/budget=0, obtuvo %', v_it;
  END IF;

  -- 31c (CA-10, D4): la hora de otra práctica sigue contándose; el catálogo de la práctica 2 no
  -- entra a una lista cuyo alcance solo tiene encargos de la práctica 1.
  SELECT e INTO v_it FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = 'CX1';
  IF v_it IS NULL OR (v_it->>'pending_hours')::numeric IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'FAIL 31c: CX1 (otra práctica, 1h pendiente en E1) debía aparecer con pending=1, obtuvo %', v_it;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = 'CX2') THEN
    RAISE EXCEPTION 'FAIL 31c: CX2 (práctica 2 sin datos) no debía aparecer: la práctica 2 no está en el alcance de u4';
  END IF;

  -- 31d (CA-8, D6): orden natural por código (CA10 después de CA8, no después de CA1), sin
  -- importar el presupuesto. No se exige el conteo total.
  FOREACH k IN ARRAY v_expect LOOP
    SELECT o::int INTO v_pos
      FROM jsonb_array_elements(v->'activities'->'items') WITH ORDINALITY t(e, o)
     WHERE e->>'activity_code' = k;
    IF v_pos IS NULL THEN
      RAISE EXCEPTION 'FAIL 31d: % falta en la lista, no se puede verificar el orden', k;
    END IF;
    IF v_pos <= v_prev THEN
      RAISE EXCEPTION 'FAIL 31d: % (posición %) debía ir después de la actividad anterior de CA1<CA2<CA3<CA4<CA6<CA8<CA10<CX1 (posición %)', k, v_pos, v_prev;
    END IF;
    v_prev := v_pos;
  END LOOP;

  -- 31e: una fila por actividad (el catálogo y las actividades con datos no se duplican al unirse).
  SELECT count(*), count(DISTINCT e->>'activity_id') INTO v_cnt, v_dist
    FROM jsonb_array_elements(v->'activities'->'items') e;
  IF v_cnt <> v_dist THEN
    RAISE EXCEPTION 'FAIL 31e: items trae actividades repetidas (% filas, % distintas)', v_cnt, v_dist;
  END IF;

  -- 31f (CA-6): los ceros del catálogo no mueven el presupuesto total.
  SELECT COALESCE(sum((e->>'budget_hours')::numeric), 0) INTO v_sum FROM jsonb_array_elements(v->'activities'->'items') e;
  IF (v->'activities'->>'total_budget_hours')::numeric IS DISTINCT FROM v_sum OR v_sum IS DISTINCT FROM 53 THEN
    RAISE EXCEPTION 'FAIL 31f: total_budget_hours (%) debía igualar SUM(items.budget_hours) (%) = 53', v->'activities'->>'total_budget_hours', v_sum;
  END IF;

  -- 31g (CA-7): con el periodo = FY completo, KPI4.budget sigue igualando el total de actividades.
  v := public.portfolio_overview(pg_temp.fy_start(), pg_temp.fy_end(), pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  IF (v->'kpis'->'portfolio_progress'->>'budget')::numeric IS DISTINCT FROM (v->'activities'->>'total_budget_hours')::numeric
     OR (v->'activities'->>'total_budget_hours')::numeric IS DISTINCT FROM 53 THEN
    RAISE EXCEPTION 'FAIL 31g: portfolio_progress.budget (%) y activities.total_budget_hours (%) debían ser 53 con el FY completo',
      v->'kpis'->'portfolio_progress'->>'budget', v->'activities'->>'total_budget_hours';
  END IF;

  -- 31h (D2 con práctica elegida, D13/CA-11 base): con la práctica 2 elegida, el catálogo es el de la
  -- práctica 2 (con ceros) y no el de la 1; sin encargos de esa práctica el presupuesto total es 0.
  PERFORM pg_temp.impersonate(pg_temp.u(1));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end(), NULL, v_p2);
  SELECT e INTO v_it FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = 'CX2';
  IF v_it IS NULL OR (v_it->>'budget_hours')::numeric IS DISTINCT FROM 0 OR (v_it->>'approved_hours')::numeric IS DISTINCT FROM 0 OR (v_it->>'pending_hours')::numeric IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FAIL 31h: con la práctica 2 elegida, CX2 debía salir en 0/0/0, obtuvo %', v_it;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v->'activities'->'items') e WHERE e->>'activity_code' = 'CA4') THEN
    RAISE EXCEPTION 'FAIL 31h: con la práctica 2 elegida, CA4 (práctica 1) no debía aparecer';
  END IF;
  IF (v->'activities'->>'total_budget_hours')::numeric IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FAIL 31h: la práctica 2 no tiene encargos con matriz: total_budget_hours esperado 0, obtuvo %', v->'activities'->>'total_budget_hours';
  END IF;

  -- 31i (CA-8, D6): el orden NO depende del presupuesto. Con el fixture original CA1 (30) ya iba antes
  -- que CA2 (23), así que «presupuesto DESC y luego código» también pasaba 31d. Se invierten los
  -- presupuestos de la versión vigente (CA1=23, CA2=30; el total sigue en 53) y CA1 debe seguir
  -- primero. Va al final: ninguna aserción anterior ve el cambio (todo se revierte con el ROLLBACK).
  EXECUTE 'RESET ROLE';
  UPDATE public.activity_worksheet_cells SET budget_hours = 23 WHERE id = 'a2ca27e0-0000-4000-8000-000000000003';
  UPDATE public.activity_worksheet_cells SET budget_hours = 30 WHERE id = 'a2ca27e0-0000-4000-8000-000000000004';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM pg_temp.impersonate(pg_temp.u(4));
  v := public.portfolio_overview(pg_temp.today() - 15, pg_temp.today() + 10, pg_temp.fy(), pg_temp.fy_start(), pg_temp.fy_end());
  SELECT o::int INTO v_prev FROM jsonb_array_elements(v->'activities'->'items') WITH ORDINALITY t(e, o) WHERE e->>'activity_code' = 'CA1';
  SELECT o::int INTO v_pos  FROM jsonb_array_elements(v->'activities'->'items') WITH ORDINALITY t(e, o) WHERE e->>'activity_code' = 'CA2';
  IF v_prev IS NULL OR v_pos IS NULL OR v_prev >= v_pos THEN
    RAISE EXCEPTION 'FAIL 31i: con CA1=23h y CA2=30h, CA1 (posición %) debía seguir antes que CA2 (posición %): el orden no puede depender del presupuesto', v_prev, v_pos;
  END IF;
  SELECT COALESCE(sum((e->>'budget_hours')::numeric), 0) INTO v_sum FROM jsonb_array_elements(v->'activities'->'items') e;
  IF (v->'activities'->>'total_budget_hours')::numeric IS DISTINCT FROM v_sum OR v_sum IS DISTINCT FROM 53 THEN
    RAISE EXCEPTION 'FAIL 31i: invertir CA1/CA2 no debía cambiar el total (esperado 53), obtuvo % (suma de items %)', v->'activities'->>'total_budget_hours', v_sum;
  END IF;

  RAISE NOTICE 'OK 31: la lista de actividades sale del catálogo (ceros, activas, specialty sin filtro), conserva inactivas/otra práctica solo con datos > 0, va en orden natural por código aunque el presupuesto lo contradiga, sin duplicados, y el total de presupuesto (53) no cambia';
END $$;

DO $$
BEGIN
  RAISE NOTICE 'CARTERA OVERVIEW RPC: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
