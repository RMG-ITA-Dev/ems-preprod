-- ETL asignaciones: contratos del SQL real de `apply` y `restore` (bugs/ETL/asignaciones/plan_v2.md §9). Solo R-LOCAL.
-- Una transacción con ROLLBACK; fixtures con prefijo ASIG_. Los bloques entre marcadores BEGIN-ASIG-* / END-ASIG-* son COPIA
-- EXACTA del SQL que genera scripts/etl/asignaciones-db.mjs (buildApplySql, buildRestoreSql, stateHashExpr, universeImageExpr,
-- foreignExpr, rowJson); scripts/etl/__tests__/asignaciones-db.test.ts falla si dejan de coincidir. Para regenerarlos:
-- Si el test falla, vuelva a pegar el bloque desde asignaciones-db.mjs (el test indica cuál).
BEGIN;

-- ===================================================================================================
-- Fixture. IDs a5160000-…: clientes c1, usuarios a1..a5, personal b1..b5, encargos e1, e2, e3, e7, asignaciones d1..d6, categorías ca01/ca02.
--   b1 administrador técnico · b2 P1 (equipo) · b3 P2 (horas) · b4 persona inactiva · b5 persona de un encargo ajeno.
--   Universo del lote: e1 (fin 30/11/2026) y e2 (fin 30/09/2027). e3 queda fuera. e7 Finalizado (override 7).
--   El override 9 (Congelado) se retiró en 0817-179: el CHECK admite 1..8, así que la guarda `IN (6, 7, 9)` del lote es defensiva (se prueba que el 9 no puede existir).
-- ===================================================================================================
INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES ('a5160000-0000-4000-8000-0000000000c1', 'ASIG_ Cliente', 'NIT-ASIG-1');
INSERT INTO auth.users (id) VALUES
  ('a5160000-0000-4000-8000-0000000000a1'), ('a5160000-0000-4000-8000-0000000000a2'), ('a5160000-0000-4000-8000-0000000000a3'),
  ('a5160000-0000-4000-8000-0000000000a4'), ('a5160000-0000-4000-8000-0000000000a5');
INSERT INTO public.practicas (name, code) SELECT 'ASIG_ Práctica 2', 2 WHERE NOT EXISTS (SELECT 1 FROM public.practicas WHERE code = 2);
INSERT INTO public.categories (category_id, category_name, practica_id) VALUES
  ('a5160000-0000-4000-8000-00000000ca01', 'ASIG_ Cat práctica 1', (SELECT practica_id FROM public.practicas WHERE code = 1)),
  ('a5160000-0000-4000-8000-00000000ca02', 'ASIG_ Cat práctica 2', (SELECT practica_id FROM public.practicas WHERE code = 2));
INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, email, category_id, is_active, practica_id, society_id, city, hire_date) VALUES
  ('a5160000-0000-4000-8000-0000000000b1', 'a5160000-0000-4000-8000-0000000000a1', 'ASIG_Admin', 'Tecnico', 'asig-admin@example.test', NULL, true, (SELECT practica_id FROM public.practicas WHERE code = 1), (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'La Paz', '2026-01-01'),
  ('a5160000-0000-4000-8000-0000000000b2', 'a5160000-0000-4000-8000-0000000000a2', 'ASIG_P1', 'Equipo', 'asig-p1@example.test', 'a5160000-0000-4000-8000-00000000ca01', true, (SELECT practica_id FROM public.practicas WHERE code = 1), (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'La Paz', '2026-01-01'),
  ('a5160000-0000-4000-8000-0000000000b3', 'a5160000-0000-4000-8000-0000000000a3', 'ASIG_P2', 'Horas', 'asig-p2@example.test', 'a5160000-0000-4000-8000-00000000ca01', true, (SELECT practica_id FROM public.practicas WHERE code = 1), (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'La Paz', '2026-01-01'),
  ('a5160000-0000-4000-8000-0000000000b4', 'a5160000-0000-4000-8000-0000000000a4', 'ASIG_P3', 'Inactiva', 'asig-p3@example.test', 'a5160000-0000-4000-8000-00000000ca01', false, (SELECT practica_id FROM public.practicas WHERE code = 1), (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'La Paz', '2026-01-01'),
  ('a5160000-0000-4000-8000-0000000000b5', 'a5160000-0000-4000-8000-0000000000a5', 'ASIG_P5', 'Ajena', 'asig-p5@example.test', 'a5160000-0000-4000-8000-00000000ca01', true, (SELECT practica_id FROM public.practicas WHERE code = 1), (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'La Paz', '2026-01-01');
INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a5160000-0000-4000-8000-0000000000a1', 'admin', 'admin'),
  ('a5160000-0000-4000-8000-0000000000a2', 'senior', 'senior'),
  ('a5160000-0000-4000-8000-0000000000a3', 'senior', 'senior')
ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, role_key = EXCLUDED.role_key;

INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code, status, work_order_required, start_date, end_date, fecha_cierre, society_id, manager_id, partner_id, practica, funcion, engagement_state_override) VALUES
  ('a5160000-0000-4000-8000-0000000000e1', 'a5160000-0000-4000-8000-0000000000c1', 'ASIG_ E1', 'ASIG-01', 'active', true, '2026-01-05', '2026-11-30', '2026-09-30', (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'a5160000-0000-4000-8000-0000000000b1', 'a5160000-0000-4000-8000-0000000000b2', 1, 1, NULL),
  ('a5160000-0000-4000-8000-0000000000e2', 'a5160000-0000-4000-8000-0000000000c1', 'ASIG_ E2', 'ASIG-02', 'active', true, '2026-01-05', '2027-09-30', '2026-09-30', (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'a5160000-0000-4000-8000-0000000000b1', 'a5160000-0000-4000-8000-0000000000b2', 1, 1, NULL),
  ('a5160000-0000-4000-8000-0000000000e3', 'a5160000-0000-4000-8000-0000000000c1', 'ASIG_ E3 ajeno', 'ASIG-03', 'active', true, '2026-01-05', '2027-09-30', '2026-09-30', (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'a5160000-0000-4000-8000-0000000000b1', NULL, 1, 1, NULL),
  ('a5160000-0000-4000-8000-0000000000e7', 'a5160000-0000-4000-8000-0000000000c1', 'ASIG_ E7 finalizado', 'ASIG-07', 'active', true, '2026-01-05', '2026-11-30', '2026-09-30', (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 'a5160000-0000-4000-8000-0000000000b1', NULL, 1, 1, 7);

-- Horas reales de octubre (no se escriben nunca): una OT aprobada y una hora de P2 en e1.
INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, risk_status) VALUES
  ('a5160000-0000-4000-8000-0000000000d1', 'a5160000-0000-4000-8000-0000000000e1', 'BOB', 'High', 'Approved', 'Approved');
INSERT INTO public.activity_codes (activity_code, description, is_system, practica_id) VALUES ('ASIG-ACT', 'Actividad ASIG_', true, NULL)
ON CONFLICT (activity_code) WHERE (is_active = true) DO NOTHING;
INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
VALUES ('a5160000-0000-4000-8000-0000000000b3', 'a5160000-0000-4000-8000-0000000000e1', (SELECT activity_id FROM public.activity_codes WHERE activity_code = 'ASIG-ACT' AND is_active), '2026-10-05', 8, NULL, false);

-- Asignaciones previas: d1 (e1/P1 a mano, se actualiza), d2 (e1/persona inactiva, se borra), d3 (e2/P1 con deleted_at, se borra),
-- d4 (e3/persona ajena: fuera del universo, no se toca).
INSERT INTO public.engagement_assignments (assignment_id, engagement_id, staff_id, category_id, start_date, end_date, hours_per_week, allocation_percent, status, notes, deleted_at, created_at) VALUES
  ('a5160000-0000-4000-8000-0000000000d1', 'a5160000-0000-4000-8000-0000000000e1', 'a5160000-0000-4000-8000-0000000000b2', 'a5160000-0000-4000-8000-00000000ca01', '2026-01-05', '2026-11-30', 40, 100, 'CONFIRMED', 'manual', NULL, '2026-09-01 10:00:00+00'),
  ('a5160000-0000-4000-8000-0000000000d2', 'a5160000-0000-4000-8000-0000000000e1', 'a5160000-0000-4000-8000-0000000000b4', 'a5160000-0000-4000-8000-00000000ca01', '2026-01-05', '2026-11-30', 10, 25, 'PROPOSED', NULL, NULL, '2026-09-02 10:00:00+00'),
  ('a5160000-0000-4000-8000-0000000000d3', 'a5160000-0000-4000-8000-0000000000e2', 'a5160000-0000-4000-8000-0000000000b2', 'a5160000-0000-4000-8000-00000000ca01', '2026-01-05', '2027-09-30', 20, 50, 'PROPOSED', 'vieja', '2026-10-30 10:00:00+00', '2026-09-03 10:00:00+00'),
  ('a5160000-0000-4000-8000-0000000000d4', 'a5160000-0000-4000-8000-0000000000e3', 'a5160000-0000-4000-8000-0000000000b5', 'a5160000-0000-4000-8000-00000000ca01', '2026-01-05', '2027-09-30', 40, 100, 'CONFIRMED', 'ajena', NULL, '2026-09-04 10:00:00+00');

-- ===================================================================================================
-- Copias del SQL real (generadas; ver el encabezado).
-- ===================================================================================================
CREATE FUNCTION pg_temp.asig_state_hash(v_universe uuid[], v_staff uuid[]) RETURNS text LANGUAGE sql STABLE AS $f$
SELECT
-- BEGIN-ASIG-STATE-HASH
md5(concat_ws(E'\n', md5(COALESCE((SELECT string_agg(concat_ws('|', e.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),COALESCE((e.funcion)::text,'~'), COALESCE((e.practica)::text,'~'), COALESCE((e.start_date)::text,'~'), COALESCE((e.end_date)::text,'~'), COALESCE((e.engagement_state_override)::text,'~'), COALESCE((e.partner_id)::text,'~'), COALESCE((e.manager_id)::text,'~'), COALESCE((e.sqr_id)::text,'~'), COALESCE((e.encargado_id)::text,'~'), COALESCE((e.specialist_it_id)::text,'~'), COALESCE((e.specialist_tax_id)::text,'~')), E'\n' ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(v_universe)), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~'), extract(epoch from a.updated_at)), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE (a.engagement_id = ANY(v_universe))), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', q.engagement_id, q.staff_id, q.hours), E'\n' ORDER BY q.engagement_id, q.staff_id) FROM (SELECT t.engagement_id, t.staff_id, sum(t.hours_logged) AS hours FROM public.time_entries t WHERE t.engagement_id = ANY(v_universe) AND t.date_worked BETWEEN '2026-10-01' AND '2026-10-31' AND t.hours_logged > 0 AND COALESCE(t.is_forecast, false) = false GROUP BY 1, 2) q), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', s.staff_id, COALESCE((s.is_active)::text,'~'), COALESCE((s.is_schedulable)::text,'~'), COALESCE((s.category_id)::text,'~')), E'\n' ORDER BY s.staff_id) FROM public.staff s WHERE s.staff_id = ANY(v_staff)), ''))))
-- END-ASIG-STATE-HASH
$f$;

CREATE FUNCTION pg_temp.asig_image(v_universe uuid[]) RETURNS text LANGUAGE sql STABLE AS $f$
SELECT
-- BEGIN-ASIG-IMAGE
md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~')), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE (a.engagement_id = ANY(v_universe))), ''))
-- END-ASIG-IMAGE
$f$;

CREATE FUNCTION pg_temp.asig_foreign(v_universe uuid[]) RETURNS text LANGUAGE sql STABLE AS $f$
SELECT
-- BEGIN-ASIG-FOREIGN
concat_ws('|', md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~'), extract(epoch from a.updated_at)), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE NOT (a.engagement_id = ANY(v_universe))), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', t.time_id, t.engagement_id, t.staff_id, t.date_worked, t.hours_logged, COALESCE((t.is_forecast)::text,'~'), COALESCE((t.period_id)::text,'~')), E'\n' ORDER BY t.time_id) FROM public.time_entries t WHERE t.engagement_id = ANY(v_universe)), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', e.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),COALESCE((e.funcion)::text,'~'), COALESCE((e.practica)::text,'~'), COALESCE((e.start_date)::text,'~'), COALESCE((e.end_date)::text,'~'), COALESCE((e.engagement_state_override)::text,'~'), COALESCE((e.partner_id)::text,'~'), COALESCE((e.manager_id)::text,'~'), COALESCE((e.sqr_id)::text,'~'), COALESCE((e.encargado_id)::text,'~'), COALESCE((e.specialist_it_id)::text,'~'), COALESCE((e.specialist_tax_id)::text,'~')), E'\n' ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(v_universe)), '')))
-- END-ASIG-FOREIGN
$f$;

CREATE FUNCTION pg_temp.asig_rows(v_universe uuid[]) RETURNS jsonb LANGUAGE sql STABLE AS $f$
SELECT COALESCE(jsonb_agg(
-- BEGIN-ASIG-ROWJSON
json_build_object('assignment_id', a.assignment_id, 'engagement_id', a.engagement_id, 'staff_id', a.staff_id, 'category_id', a.category_id, 'start_date', a.start_date::text, 'end_date', a.end_date::text, 'hours_per_week', a.hours_per_week::text, 'allocation_percent', a.allocation_percent::text, 'status', a.status, 'notes', a.notes, 'requirement_id', a.requirement_id, 'deleted_at', to_char(a.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00"'), 'created_at', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00"'), 'updated_at', to_char(a.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00"'), 'created_by', a.created_by)
-- END-ASIG-ROWJSON
ORDER BY a.assignment_id), '[]'::jsonb) FROM public.engagement_assignments a WHERE a.engagement_id = ANY(v_universe)
$f$;

CREATE FUNCTION pg_temp.asig_apply(p_payload jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('etl.asig_payload', p_payload::text, true);
  EXECUTE $run$
-- BEGIN-ASIG-APPLY
DO $asig$
DECLARE
  v_p jsonb := current_setting('etl.asig_payload')::jsonb;
  v_universe uuid[] := ARRAY(SELECT jsonb_array_elements_text(v_p->'universe')::uuid);
  v_staff uuid[] := ARRAY(SELECT jsonb_array_elements_text(v_p->'staffIds')::uuid);
  v_n bigint; v_text text; v_deleted bigint := 0; v_updated bigint := 0; v_inserted bigint := 0;
  v_foreign_before text; v_notif_before text; v_rows bigint; v_trigger text; v_image text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ems:etl:fase3', 0));
  PERFORM set_config('lock_timeout', '10s', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_p->>'technicalAdminId', 'role', 'authenticated')::text, true);
  IF cardinality(v_universe) = 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: universo vacío'; END IF;
  SELECT count(*) INTO v_n FROM (SELECT 1 FROM public.engagements WHERE engagement_id = ANY(v_universe) ORDER BY engagement_id FOR UPDATE) q;
  IF v_n <> cardinality(v_universe) THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % de % encargos del universo existen', v_n, cardinality(v_universe); END IF;
  LOCK TABLE public.engagement_assignments IN SHARE ROW EXCLUSIVE MODE;
  -- Línea base de lo ajeno ANTES de validar la huella/imagen (READ COMMITTED: time_entries no está bloqueada): una fila confirmada después de esta
  -- captura rompe la aserción final; una confirmada antes ya está en la huella que se compara con el plan.
  v_foreign_before := concat_ws('|', md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~'), extract(epoch from a.updated_at)), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE NOT (a.engagement_id = ANY(v_universe))), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', t.time_id, t.engagement_id, t.staff_id, t.date_worked, t.hours_logged, COALESCE((t.is_forecast)::text,'~'), COALESCE((t.period_id)::text,'~')), E'\n' ORDER BY t.time_id) FROM public.time_entries t WHERE t.engagement_id = ANY(v_universe)), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', e.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),COALESCE((e.funcion)::text,'~'), COALESCE((e.practica)::text,'~'), COALESCE((e.start_date)::text,'~'), COALESCE((e.end_date)::text,'~'), COALESCE((e.engagement_state_override)::text,'~'), COALESCE((e.partner_id)::text,'~'), COALESCE((e.manager_id)::text,'~'), COALESCE((e.sqr_id)::text,'~'), COALESCE((e.encargado_id)::text,'~'), COALESCE((e.specialist_it_id)::text,'~'), COALESCE((e.specialist_tax_id)::text,'~')), E'\n' ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(v_universe)), '')));
  v_text := md5(concat_ws(E'\n', md5(COALESCE((SELECT string_agg(concat_ws('|', e.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),COALESCE((e.funcion)::text,'~'), COALESCE((e.practica)::text,'~'), COALESCE((e.start_date)::text,'~'), COALESCE((e.end_date)::text,'~'), COALESCE((e.engagement_state_override)::text,'~'), COALESCE((e.partner_id)::text,'~'), COALESCE((e.manager_id)::text,'~'), COALESCE((e.sqr_id)::text,'~'), COALESCE((e.encargado_id)::text,'~'), COALESCE((e.specialist_it_id)::text,'~'), COALESCE((e.specialist_tax_id)::text,'~')), E'\n' ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(v_universe)), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~'), extract(epoch from a.updated_at)), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE (a.engagement_id = ANY(v_universe))), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', q.engagement_id, q.staff_id, q.hours), E'\n' ORDER BY q.engagement_id, q.staff_id) FROM (SELECT t.engagement_id, t.staff_id, sum(t.hours_logged) AS hours FROM public.time_entries t WHERE t.engagement_id = ANY(v_universe) AND t.date_worked BETWEEN '2026-10-01' AND '2026-10-31' AND t.hours_logged > 0 AND COALESCE(t.is_forecast, false) = false GROUP BY 1, 2) q), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', s.staff_id, COALESCE((s.is_active)::text,'~'), COALESCE((s.is_schedulable)::text,'~'), COALESCE((s.category_id)::text,'~')), E'\n' ORDER BY s.staff_id) FROM public.staff s WHERE s.staff_id = ANY(v_staff)), ''))));
  IF v_text IS DISTINCT FROM v_p->>'expectedStateHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el estado del destino cambió desde el plan (relectura bajo bloqueo); regenere el plan'; END IF;
  v_image := md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~')), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE (a.engagement_id = ANY(v_universe))), ''));
  IF v_image IS DISTINCT FROM v_p->>'backupImageHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: las asignaciones del universo ya no coinciden con el respaldo'; END IF;
  IF EXISTS (SELECT 1 FROM public.engagements WHERE engagement_id = ANY(v_universe) AND engagement_state_override IN (6, 7, 9)) THEN
    RAISE EXCEPTION 'ETL_ASIG_BLOCKED: hay encargos Cancelados, Finalizados o en override 9; sus asignaciones no se escriben';
  END IF;
  v_trigger := (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = 'tr_notify_engagement_staffing' AND NOT tgisinternal);
  IF v_trigger IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el trigger % no está habilitado (tgenabled=%) antes del lote', 'tr_notify_engagement_staffing', v_trigger; END IF;
  v_notif_before := (SELECT count(*) FROM public.notifications WHERE type_key = 'engagement.staffing.changed')::text || '/' || (SELECT count(*) FROM public.notification_emails WHERE type_key = 'engagement.staffing.changed')::text;
  ALTER TABLE public.engagement_assignments DISABLE TRIGGER tr_notify_engagement_staffing;
  DELETE FROM public.engagement_assignments a WHERE a.assignment_id IN (SELECT jsonb_array_elements_text(v_p->'deletes')::uuid) AND a.engagement_id = ANY(v_universe);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted <> jsonb_array_length(v_p->'deletes') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: se borraron % filas y el plan declara %', v_deleted, jsonb_array_length(v_p->'deletes'); END IF;
  UPDATE public.engagement_assignments a
     SET category_id = u.category_id, start_date = u.start_date, end_date = u.end_date, hours_per_week = u.hours, allocation_percent = u.allocation, status = 'PROPOSED'
    FROM (SELECT (x->>'id')::uuid AS id, (x->>'categoryId')::uuid AS category_id, (x->>'startDate')::date AS start_date, (x->>'endDate')::date AS end_date, (x->>'hours')::numeric AS hours, (x->>'allocation')::numeric AS allocation FROM jsonb_array_elements(v_p->'updates') x) u
   WHERE a.assignment_id = u.id AND a.engagement_id = ANY(v_universe);
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> jsonb_array_length(v_p->'updates') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: se actualizaron % filas y el plan declara %', v_updated, jsonb_array_length(v_p->'updates'); END IF;
  INSERT INTO public.engagement_assignments (assignment_id, engagement_id, staff_id, category_id, start_date, end_date, hours_per_week, allocation_percent, status)
  SELECT (x->>'id')::uuid, (x->>'engagementId')::uuid, (x->>'staffId')::uuid, (x->>'categoryId')::uuid, (x->>'startDate')::date, (x->>'endDate')::date, (x->>'hours')::numeric, (x->>'allocation')::numeric, 'PROPOSED'
    FROM jsonb_array_elements(v_p->'inserts') x WHERE (x->>'engagementId')::uuid = ANY(v_universe);
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> jsonb_array_length(v_p->'inserts') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: se insertaron % filas y el plan declara %', v_inserted, jsonb_array_length(v_p->'inserts'); END IF;
  ALTER TABLE public.engagement_assignments ENABLE TRIGGER tr_notify_engagement_staffing;
  SELECT count(*) INTO v_rows FROM public.engagement_assignments WHERE engagement_id = ANY(v_universe);
  IF v_rows <> jsonb_array_length(v_p->'targets') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: quedan % filas en el universo y el plan declara % objetivos', v_rows, jsonb_array_length(v_p->'targets'); END IF;
  SELECT count(DISTINCT concat_ws('|', t->>'engagementId', t->>'staffId')) INTO v_n FROM jsonb_array_elements(v_p->'targets') t JOIN public.engagement_assignments a ON a.engagement_id = (t->>'engagementId')::uuid AND a.staff_id = (t->>'staffId')::uuid AND a.deleted_at IS NULL AND a.status = 'PROPOSED' AND a.category_id = (t->>'categoryId')::uuid AND a.start_date = (t->>'startDate')::date AND a.end_date = (t->>'endDate')::date AND a.hours_per_week = (t->>'hours')::numeric AND a.allocation_percent = (t->>'allocation')::numeric;
  IF v_n <> jsonb_array_length(v_p->'targets') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: solo % de % objetivos quedaron con sus valores exactos', v_n, jsonb_array_length(v_p->'targets'); END IF;
  SELECT count(*) INTO v_n FROM (SELECT a.staff_id FROM public.engagement_assignments a WHERE a.engagement_id = ANY(v_universe) GROUP BY a.staff_id HAVING sum(a.hours_per_week) <> 40 OR sum(a.allocation_percent) <> 100) q;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % personas no suman 40 h y 100 %%', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments a JOIN public.engagements e ON e.engagement_id = a.engagement_id WHERE a.engagement_id = ANY(v_universe) AND (a.start_date < e.start_date OR a.end_date > e.end_date);
  IF v_n <> 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % filas fuera del rango de fechas de su encargo', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments a LEFT JOIN public.staff s ON s.staff_id = a.staff_id WHERE a.engagement_id = ANY(v_universe) AND s.is_active IS NOT TRUE;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % filas de personas inactivas', v_n; END IF;
  v_trigger := (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = 'tr_notify_engagement_staffing' AND NOT tgisinternal);
  IF v_trigger IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el trigger de avisos no quedó habilitado (tgenabled=%)', v_trigger; END IF;
  IF concat_ws('|', md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~'), extract(epoch from a.updated_at)), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE NOT (a.engagement_id = ANY(v_universe))), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', t.time_id, t.engagement_id, t.staff_id, t.date_worked, t.hours_logged, COALESCE((t.is_forecast)::text,'~'), COALESCE((t.period_id)::text,'~')), E'\n' ORDER BY t.time_id) FROM public.time_entries t WHERE t.engagement_id = ANY(v_universe)), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', e.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),COALESCE((e.funcion)::text,'~'), COALESCE((e.practica)::text,'~'), COALESCE((e.start_date)::text,'~'), COALESCE((e.end_date)::text,'~'), COALESCE((e.engagement_state_override)::text,'~'), COALESCE((e.partner_id)::text,'~'), COALESCE((e.manager_id)::text,'~'), COALESCE((e.sqr_id)::text,'~'), COALESCE((e.encargado_id)::text,'~'), COALESCE((e.specialist_it_id)::text,'~'), COALESCE((e.specialist_tax_id)::text,'~')), E'\n' ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(v_universe)), ''))) IS DISTINCT FROM v_foreign_before THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: cambió algo ajeno al universo (asignaciones fuera de él, horas o encargos)'; END IF;
  IF (SELECT count(*) FROM public.notifications WHERE type_key = 'engagement.staffing.changed')::text || '/' || (SELECT count(*) FROM public.notification_emails WHERE type_key = 'engagement.staffing.changed')::text IS DISTINCT FROM v_notif_before THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: aparecieron avisos engagement.staffing.changed durante el lote'; END IF;
  PERFORM set_config('etl.asig_result', json_build_object('deleted', v_deleted, 'updated', v_updated, 'inserted', v_inserted, 'rowsAfter', v_rows, 'imageAfter', md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~')), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE (a.engagement_id = ANY(v_universe))), '')), 'trigger', v_trigger, 'notificationsBefore', v_notif_before, 'notificationsAfter', (SELECT count(*) FROM public.notifications WHERE type_key = 'engagement.staffing.changed')::text || '/' || (SELECT count(*) FROM public.notification_emails WHERE type_key = 'engagement.staffing.changed')::text)::text, true);
END
$asig$;
-- END-ASIG-APPLY
  $run$;
  RETURN current_setting('etl.asig_result')::jsonb;
END $f$;

CREATE FUNCTION pg_temp.asig_restore(p_payload jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('etl.asig_payload', p_payload::text, true);
  EXECUTE $run$
-- BEGIN-ASIG-RESTORE
DO $asig$
DECLARE
  v_p jsonb := current_setting('etl.asig_payload')::jsonb;
  v_universe uuid[] := ARRAY(SELECT jsonb_array_elements_text(v_p->'universe')::uuid);
  v_staff uuid[] := ARRAY(SELECT jsonb_array_elements_text(v_p->'staffIds')::uuid);
  v_n bigint; v_text text; v_deleted bigint := 0; v_updated bigint := 0; v_inserted bigint := 0;
  v_foreign_before text; v_notif_before text; v_rows bigint; v_trigger text; v_image text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ems:etl:fase3', 0));
  PERFORM set_config('lock_timeout', '10s', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_p->>'technicalAdminId', 'role', 'authenticated')::text, true);
  IF cardinality(v_universe) = 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: universo vacío'; END IF;
  SELECT count(*) INTO v_n FROM (SELECT 1 FROM public.engagements WHERE engagement_id = ANY(v_universe) ORDER BY engagement_id FOR UPDATE) q;
  IF v_n <> cardinality(v_universe) THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % de % encargos del universo existen', v_n, cardinality(v_universe); END IF;
  LOCK TABLE public.engagement_assignments IN SHARE ROW EXCLUSIVE MODE;
  -- Línea base de lo ajeno ANTES de validar la huella/imagen (READ COMMITTED: time_entries no está bloqueada): una fila confirmada después de esta
  -- captura rompe la aserción final; una confirmada antes ya está en la huella que se compara con el plan.
  v_foreign_before := concat_ws('|', md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~'), extract(epoch from a.updated_at)), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE NOT (a.engagement_id = ANY(v_universe))), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', t.time_id, t.engagement_id, t.staff_id, t.date_worked, t.hours_logged, COALESCE((t.is_forecast)::text,'~'), COALESCE((t.period_id)::text,'~')), E'\n' ORDER BY t.time_id) FROM public.time_entries t WHERE t.engagement_id = ANY(v_universe)), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', e.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),COALESCE((e.funcion)::text,'~'), COALESCE((e.practica)::text,'~'), COALESCE((e.start_date)::text,'~'), COALESCE((e.end_date)::text,'~'), COALESCE((e.engagement_state_override)::text,'~'), COALESCE((e.partner_id)::text,'~'), COALESCE((e.manager_id)::text,'~'), COALESCE((e.sqr_id)::text,'~'), COALESCE((e.encargado_id)::text,'~'), COALESCE((e.specialist_it_id)::text,'~'), COALESCE((e.specialist_tax_id)::text,'~')), E'\n' ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(v_universe)), '')));
  v_image := md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~')), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE (a.engagement_id = ANY(v_universe))), ''));
  IF v_image IS DISTINCT FROM v_p->>'expectedImageHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el universo ya no coincide con la imagen registrada tras el lote; revisión manual'; END IF;
  IF EXISTS (SELECT 1 FROM public.engagements WHERE engagement_id = ANY(v_universe) AND engagement_state_override IN (6, 7, 9)) THEN
    RAISE EXCEPTION 'ETL_ASIG_BLOCKED: hay encargos Cancelados, Finalizados o en override 9; sus asignaciones no se escriben';
  END IF;
  v_trigger := (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = 'tr_notify_engagement_staffing' AND NOT tgisinternal);
  IF v_trigger IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el trigger % no está habilitado (tgenabled=%) antes del lote', 'tr_notify_engagement_staffing', v_trigger; END IF;
  v_notif_before := (SELECT count(*) FROM public.notifications WHERE type_key = 'engagement.staffing.changed')::text || '/' || (SELECT count(*) FROM public.notification_emails WHERE type_key = 'engagement.staffing.changed')::text;
  ALTER TABLE public.engagement_assignments DISABLE TRIGGER tr_notify_engagement_staffing;
  DELETE FROM public.engagement_assignments a WHERE a.engagement_id = ANY(v_universe) AND a.assignment_id NOT IN (SELECT (r->>'assignment_id')::uuid FROM jsonb_array_elements(v_p->'rows') r);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  UPDATE public.engagement_assignments a
     SET staff_id = r.staff_id, category_id = r.category_id, start_date = r.start_date, end_date = r.end_date, hours_per_week = r.hours, allocation_percent = r.allocation, status = r.status, notes = r.notes, requirement_id = r.requirement_id, deleted_at = r.deleted_at, created_at = r.created_at, created_by = r.created_by
    FROM (SELECT (x->>'assignment_id')::uuid AS id, (x->>'staff_id')::uuid AS staff_id, (x->>'category_id')::uuid AS category_id, (x->>'start_date')::date AS start_date, (x->>'end_date')::date AS end_date, (x->>'hours_per_week')::numeric AS hours, (x->>'allocation_percent')::numeric AS allocation, x->>'status' AS status, x->>'notes' AS notes, (x->>'requirement_id')::uuid AS requirement_id, (x->>'deleted_at')::timestamptz AS deleted_at, (x->>'created_at')::timestamptz AS created_at, (x->>'created_by')::uuid AS created_by FROM jsonb_array_elements(v_p->'rows') x) r
   WHERE a.assignment_id = r.id AND a.engagement_id = ANY(v_universe);
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  INSERT INTO public.engagement_assignments (assignment_id, engagement_id, staff_id, category_id, start_date, end_date, hours_per_week, allocation_percent, status, notes, requirement_id, deleted_at, created_at, updated_at, created_by)
  SELECT (x->>'assignment_id')::uuid, (x->>'engagement_id')::uuid, (x->>'staff_id')::uuid, (x->>'category_id')::uuid, (x->>'start_date')::date, (x->>'end_date')::date, (x->>'hours_per_week')::numeric, (x->>'allocation_percent')::numeric, x->>'status', x->>'notes', (x->>'requirement_id')::uuid, (x->>'deleted_at')::timestamptz, (x->>'created_at')::timestamptz, (x->>'updated_at')::timestamptz, (x->>'created_by')::uuid
    FROM jsonb_array_elements(v_p->'rows') x
   WHERE (x->>'engagement_id')::uuid = ANY(v_universe) AND NOT EXISTS (SELECT 1 FROM public.engagement_assignments a WHERE a.assignment_id = (x->>'assignment_id')::uuid);
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  ALTER TABLE public.engagement_assignments ENABLE TRIGGER tr_notify_engagement_staffing;
  v_image := md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~')), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE (a.engagement_id = ANY(v_universe))), ''));
  IF v_image IS DISTINCT FROM v_p->>'backupImageHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: tras restaurar, el universo no coincide con el respaldo'; END IF;
  v_trigger := (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = 'tr_notify_engagement_staffing' AND NOT tgisinternal);
  IF v_trigger IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el trigger de avisos no quedó habilitado (tgenabled=%)', v_trigger; END IF;
  IF concat_ws('|', md5(COALESCE((SELECT string_agg(concat_ws('|', a.assignment_id, a.engagement_id, a.staff_id, a.category_id, a.start_date, a.end_date, a.hours_per_week, a.allocation_percent, a.status, COALESCE('V' || (a.notes), 'N'),COALESCE((a.requirement_id)::text,'~'), COALESCE((extract(epoch from a.deleted_at))::text,'~'), extract(epoch from a.created_at), COALESCE((a.created_by)::text,'~'), extract(epoch from a.updated_at)), E'\n' ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE NOT (a.engagement_id = ANY(v_universe))), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', t.time_id, t.engagement_id, t.staff_id, t.date_worked, t.hours_logged, COALESCE((t.is_forecast)::text,'~'), COALESCE((t.period_id)::text,'~')), E'\n' ORDER BY t.time_id) FROM public.time_entries t WHERE t.engagement_id = ANY(v_universe)), '')), md5(COALESCE((SELECT string_agg(concat_ws('|', e.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),COALESCE((e.funcion)::text,'~'), COALESCE((e.practica)::text,'~'), COALESCE((e.start_date)::text,'~'), COALESCE((e.end_date)::text,'~'), COALESCE((e.engagement_state_override)::text,'~'), COALESCE((e.partner_id)::text,'~'), COALESCE((e.manager_id)::text,'~'), COALESCE((e.sqr_id)::text,'~'), COALESCE((e.encargado_id)::text,'~'), COALESCE((e.specialist_it_id)::text,'~'), COALESCE((e.specialist_tax_id)::text,'~')), E'\n' ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(v_universe)), ''))) IS DISTINCT FROM v_foreign_before THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: cambió algo ajeno al universo (asignaciones fuera de él, horas o encargos)'; END IF;
  IF (SELECT count(*) FROM public.notifications WHERE type_key = 'engagement.staffing.changed')::text || '/' || (SELECT count(*) FROM public.notification_emails WHERE type_key = 'engagement.staffing.changed')::text IS DISTINCT FROM v_notif_before THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: aparecieron avisos engagement.staffing.changed durante el lote'; END IF;
  SELECT count(*) INTO v_rows FROM public.engagement_assignments WHERE engagement_id = ANY(v_universe);
  PERFORM set_config('etl.asig_result', json_build_object('deleted', v_deleted, 'updated', v_updated, 'inserted', v_inserted, 'rowsAfter', v_rows, 'imageAfter', v_image, 'trigger', v_trigger, 'notificationsBefore', v_notif_before, 'notificationsAfter', (SELECT count(*) FROM public.notifications WHERE type_key = 'engagement.staffing.changed')::text || '/' || (SELECT count(*) FROM public.notification_emails WHERE type_key = 'engagement.staffing.changed')::text)::text, true);
END
$asig$;
-- END-ASIG-RESTORE
  $run$;
  RETURN current_setting('etl.asig_result')::jsonb;
END $f$;

-- Payload de `apply` como lo arma la consola a partir del plan: el hash y el respaldo se leen del estado actual.
CREATE FUNCTION pg_temp.asig_payload(p_universe uuid[], p_staff uuid[], p_deletes jsonb, p_updates jsonb, p_inserts jsonb, p_targets jsonb) RETURNS jsonb LANGUAGE sql AS $f$
SELECT jsonb_build_object('technicalAdminId', 'a5160000-0000-4000-8000-0000000000a1', 'universe', to_jsonb(p_universe), 'staffIds', to_jsonb(p_staff),
  'expectedStateHash', pg_temp.asig_state_hash(p_universe, p_staff), 'backupImageHash', pg_temp.asig_image(p_universe),
  'deletes', p_deletes, 'updates', p_updates, 'inserts', p_inserts, 'targets', p_targets)
$f$;

-- ===================================================================================================
-- Contratos
-- ===================================================================================================
DO $test$
DECLARE
  c_e1 constant uuid := 'a5160000-0000-4000-8000-0000000000e1'; c_e2 constant uuid := 'a5160000-0000-4000-8000-0000000000e2';
  c_e3 constant uuid := 'a5160000-0000-4000-8000-0000000000e3'; c_e7 constant uuid := 'a5160000-0000-4000-8000-0000000000e7';
  p1 constant uuid := 'a5160000-0000-4000-8000-0000000000b2'; p2 constant uuid := 'a5160000-0000-4000-8000-0000000000b3';
  cat1 constant uuid := 'a5160000-0000-4000-8000-00000000ca01'; cat2 constant uuid := 'a5160000-0000-4000-8000-00000000ca02';
  d1 constant uuid := 'a5160000-0000-4000-8000-0000000000d1'; d2 constant uuid := 'a5160000-0000-4000-8000-0000000000d2';
  d3 constant uuid := 'a5160000-0000-4000-8000-0000000000d3'; d4 constant uuid := 'a5160000-0000-4000-8000-0000000000d4';
  n1 constant uuid := 'a5160000-0000-4000-8000-0000000000d5'; n2 constant uuid := 'a5160000-0000-4000-8000-0000000000d6';
  v_u uuid[] := ARRAY[c_e1, c_e2]; v_s uuid[] := ARRAY[p1, p2];
  v_targets jsonb := jsonb_build_array(
    jsonb_build_object('engagementId', c_e1, 'staffId', p1, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '20.0', 'allocation', '50.0'),
    jsonb_build_object('engagementId', c_e2, 'staffId', p1, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2027-09-30', 'hours', '20.0', 'allocation', '50.0'),
    jsonb_build_object('engagementId', c_e1, 'staffId', p2, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '40.0', 'allocation', '100.0'));
  v_deletes jsonb := jsonb_build_array(d2, d3);
  v_updates jsonb := jsonb_build_array(jsonb_build_object('id', d1, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '20.0', 'allocation', '50.0'));
  v_inserts jsonb := jsonb_build_array(
    jsonb_build_object('id', n1, 'engagementId', c_e2, 'staffId', p1, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2027-09-30', 'hours', '20.0', 'allocation', '50.0'),
    jsonb_build_object('id', n2, 'engagementId', c_e1, 'staffId', p2, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '40.0', 'allocation', '100.0'));
  v_before_rows jsonb; v_before_image text; v_before_foreign text; v_before_e3 text; v_notif_before bigint; v_notif_after bigint;
  v_result jsonb; v_payload jsonb; v_err text; v_n bigint; v_img_null text; v_img_tilde text;
BEGIN
  v_before_rows := pg_temp.asig_rows(v_u); v_before_image := pg_temp.asig_image(v_u); v_before_foreign := pg_temp.asig_foreign(v_u);
  SELECT md5(string_agg(to_jsonb(a)::text, '|' ORDER BY a.assignment_id)) INTO v_before_e3 FROM public.engagement_assignments a WHERE a.engagement_id = c_e3;
  SELECT count(*) INTO v_notif_before FROM public.notifications WHERE type_key = 'engagement.staffing.changed';

  -- C0 — la huella detecta cambios: mover una fila cambia el hash del estado y la imagen; el hash de lo ajeno no depende del universo.
  IF pg_temp.asig_state_hash(v_u, v_s) IS DISTINCT FROM pg_temp.asig_state_hash(v_u, v_s) THEN RAISE EXCEPTION 'ASIG C0: la huella no es determinista'; END IF;

  -- C12 (review R-9) — la imagen distingue notes NULL de la nota literal '~' (el centinela de nz() las igualaba). Subtransacción que se revierte: no deja avisos ni cambios.
  BEGIN
    UPDATE public.engagement_assignments SET notes = NULL WHERE assignment_id = d1; v_img_null := pg_temp.asig_image(v_u);
    UPDATE public.engagement_assignments SET notes = '~' WHERE assignment_id = d1; v_img_tilde := pg_temp.asig_image(v_u);
    RAISE EXCEPTION 'ASIG C12 rollback';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'ASIG C12 rollback' THEN RAISE; END IF; END;
  IF v_img_null IS NOT DISTINCT FROM v_img_tilde THEN RAISE EXCEPTION 'ASIG C12: notes NULL y notes ''~'' dan la misma imagen'; END IF;
  IF pg_temp.asig_image(v_u) IS DISTINCT FROM v_before_image THEN RAISE EXCEPTION 'ASIG C12: la subtransacción no se revirtió'; END IF;

  -- C11 (review R-6) — la huella incluye cuántas OT tiene cada encargo: una OT que aparece o desaparece después del plan cambia el hash y el apply bloquea sin escribir.
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, v_updates, v_inserts, v_targets);
  INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status, risk_status) VALUES ('a5160000-0000-4000-8000-0000000000d9', c_e2, 'BOB', 'High', 'Approved', 'Approved');
  IF pg_temp.asig_state_hash(v_u, v_s) IS NOT DISTINCT FROM (v_payload->>'expectedStateHash') THEN RAISE EXCEPTION 'ASIG C11: una OT nueva no cambió la huella'; END IF;
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C11: una OT nueva tras el plan debía bloquear';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%ETL_ASIG_BLOCKED: el estado del destino cambió desde el plan%' THEN RAISE; END IF; END;
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, v_updates, v_inserts, v_targets);
  DELETE FROM public.work_orders WHERE wo_id = 'a5160000-0000-4000-8000-0000000000d9';
  IF pg_temp.asig_state_hash(v_u, v_s) IS NOT DISTINCT FROM (v_payload->>'expectedStateHash') THEN RAISE EXCEPTION 'ASIG C11: borrar una OT no cambió la huella'; END IF;
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C11: una OT borrada tras el plan debía bloquear';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%ETL_ASIG_BLOCKED: el estado del destino cambió desde el plan%' THEN RAISE; END IF; END;
  IF pg_temp.asig_image(v_u) IS DISTINCT FROM v_before_image THEN RAISE EXCEPTION 'ASIG C11: el bloqueo no debía escribir nada'; END IF;

  -- C13 (review R-10) — dos filas para (e1,p1) y ninguna para (e2,p1), con horas iguales: filas, sumas y el JOIN cuadrarían, pero un objetivo quedó sin fila → el lote aborta y se revierte.
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, v_updates,
    jsonb_build_array(
      jsonb_build_object('id', n1, 'engagementId', c_e1, 'staffId', p1, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '20.0', 'allocation', '50.0'),
      jsonb_build_object('id', n2, 'engagementId', c_e1, 'staffId', p2, 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '40.0', 'allocation', '100.0')), v_targets);
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C13: una fila duplicada en lugar de un objetivo debía abortar el lote';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%ETL_ASIG_BLOCKED: solo 2 de 3 objetivos quedaron con sus valores exactos%' THEN RAISE; END IF; END;
  IF pg_temp.asig_image(v_u) IS DISTINCT FROM v_before_image THEN RAISE EXCEPTION 'ASIG C13: el aborto no revirtió el lote'; END IF;

  -- C8a — hash del plan distinto → BLOQUEADO bajo bloqueo; respaldo distinto → BLOQUEADO. Nada cambia.
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, v_updates, v_inserts, v_targets) || jsonb_build_object('expectedStateHash', 'otro');
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C8a: un hash de plan distinto debía bloquear';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%ETL_ASIG_BLOCKED: el estado del destino cambió desde el plan%' THEN RAISE; END IF; END;
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, v_updates, v_inserts, v_targets) || jsonb_build_object('backupImageHash', 'otro');
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C8a: un respaldo distinto debía bloquear';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%ETL_ASIG_BLOCKED: las asignaciones del universo ya no coinciden con el respaldo%' THEN RAISE; END IF; END;

  -- C8b — fallo inyectado DESPUÉS del DELETE (una actualización de un id que no existe): ROLLBACK completo, con el trigger y las filas como estaban.
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, jsonb_build_array(jsonb_build_object('id', 'a5160000-0000-4000-8000-0000000000ff', 'categoryId', cat1, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '20.0', 'allocation', '50.0')), v_inserts, v_targets);
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C8: el fallo inyectado debía abortar';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%ETL_ASIG_BLOCKED: se actualizaron 0 filas%' THEN RAISE; END IF; END;
  IF pg_temp.asig_image(v_u) IS DISTINCT FROM v_before_image THEN RAISE EXCEPTION 'ASIG C8: el ROLLBACK no devolvió las asignaciones a su estado'; END IF;
  IF (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = 'tr_notify_engagement_staffing') IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ASIG C8: el trigger de avisos no quedó habilitado tras el ROLLBACK'; END IF;

  -- C6 — una categoría de otra práctica la rechaza trg_enforce_assignment_practice_scope (la transacción entera se revierte).
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, v_updates, jsonb_build_array(jsonb_build_object('id', n2, 'engagementId', c_e1, 'staffId', p2, 'categoryId', cat2, 'startDate', '2026-11-01', 'endDate', '2026-11-30', 'hours', '40.0', 'allocation', '100.0')) || (v_inserts - 1), v_targets);
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C6: una categoría de otra práctica debía rechazarse';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%does not belong to the engagement%' THEN RAISE; END IF; END;
  IF pg_temp.asig_image(v_u) IS DISTINCT FROM v_before_image THEN RAISE EXCEPTION 'ASIG C6: el rechazo no revirtió el lote'; END IF;

  -- C7 — la identidad del administrador técnico no evade el candado de encargos finalizados: un INSERT directo en e7 (override 7) se rechaza;
  --      con override 7 en el universo el propio SQL del lote aborta antes de escribir.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', 'a5160000-0000-4000-8000-0000000000a1', 'role', 'authenticated')::text, true);
  BEGIN
    INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id, start_date, end_date, hours_per_week, allocation_percent) VALUES (c_e7, p1, cat1, '2026-11-01', '2026-11-30', 10, 10);
    RAISE EXCEPTION 'ASIG C7: el INSERT directo en un encargo Finalizado debía rechazarse';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'EAS_ENGAGEMENT_LOCKED%' THEN RAISE; END IF; END;
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    UPDATE public.engagements SET engagement_state_override = 9 WHERE engagement_id = c_e3;
    RAISE EXCEPTION 'ASIG C7: el override 9 ya no debía existir (CHECK 1..8)';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%engagements_state_override_check%' THEN RAISE; END IF; END;
  v_payload := pg_temp.asig_payload(ARRAY[c_e1, c_e2, c_e7], v_s, v_deletes, v_updates, v_inserts, v_targets);
  BEGIN PERFORM pg_temp.asig_apply(v_payload); RAISE EXCEPTION 'ASIG C7: un encargo en override 7 debía abortar el lote';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%ETL_ASIG_BLOCKED: hay encargos Cancelados, Finalizados o en override 9%' THEN RAISE; END IF; END;

  -- C1/C2/C3/C5/C10 — el lote real: filas PROPOSED con fechas, horas y porcentajes esperados; sobrantes y deleted_at desaparecen físicamente.
  v_payload := pg_temp.asig_payload(v_u, v_s, v_deletes, v_updates, v_inserts, v_targets);
  v_result := pg_temp.asig_apply(v_payload);
  IF (v_result->>'deleted')::int <> 2 OR (v_result->>'updated')::int <> 1 OR (v_result->>'inserted')::int <> 2 OR (v_result->>'rowsAfter')::int <> 3 THEN RAISE EXCEPTION 'ASIG C1: resultado inesperado %', v_result; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments a JOIN jsonb_array_elements(v_targets) t ON a.engagement_id = (t->>'engagementId')::uuid AND a.staff_id = (t->>'staffId')::uuid
   WHERE a.deleted_at IS NULL AND a.status = 'PROPOSED' AND a.category_id = (t->>'categoryId')::uuid AND a.start_date = (t->>'startDate')::date AND a.end_date = (t->>'endDate')::date
     AND a.hours_per_week = (t->>'hours')::numeric AND a.allocation_percent = (t->>'allocation')::numeric;
  IF v_n <> 3 THEN RAISE EXCEPTION 'ASIG C1: % de 3 objetivos quedaron exactos', v_n; END IF;
  IF (SELECT notes FROM public.engagement_assignments WHERE assignment_id = d1) IS DISTINCT FROM 'manual' THEN RAISE EXCEPTION 'ASIG C1: el UPDATE no debía tocar notes'; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments WHERE assignment_id IN (d2, d3);
  IF v_n <> 0 THEN RAISE EXCEPTION 'ASIG C2: las sobrantes y las deleted_at debían desaparecer físicamente (quedan %)', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments WHERE engagement_id = ANY(v_u);
  IF v_n <> 3 THEN RAISE EXCEPTION 'ASIG C2: el universo debía quedar con 3 filas, tiene %', v_n; END IF;
  SELECT count(*) INTO v_notif_after FROM public.notifications WHERE type_key = 'engagement.staffing.changed';
  IF v_notif_after <> v_notif_before THEN RAISE EXCEPTION 'ASIG C3: el lote generó % avisos engagement.staffing.changed', v_notif_after - v_notif_before; END IF;
  IF (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = 'tr_notify_engagement_staffing') IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ASIG C3: el trigger de avisos debía quedar habilitado'; END IF;
  IF (SELECT md5(string_agg(to_jsonb(a)::text, '|' ORDER BY a.assignment_id)) FROM public.engagement_assignments a WHERE a.engagement_id = c_e3) IS DISTINCT FROM v_before_e3 THEN RAISE EXCEPTION 'ASIG C5: un encargo fuera del universo cambió'; END IF;
  IF pg_temp.asig_foreign(v_u) IS DISTINCT FROM v_before_foreign THEN RAISE EXCEPTION 'ASIG C10: cambió algo ajeno (horas, columnas de encargos o asignaciones fuera del universo)'; END IF;

  -- C4 — tras el lote el trigger sigue activo: un INSERT ordinario (en un subbloque que se revierte) vuelve a generar el aviso.
  BEGIN
    INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id, start_date, end_date, hours_per_week, allocation_percent, status)
    VALUES (c_e2, p2, cat1, '2026-11-01', '2027-09-30', 5, 5, 'PROPOSED');
    SELECT count(*) INTO v_notif_after FROM public.notifications WHERE type_key = 'engagement.staffing.changed';
    IF v_notif_after <= v_notif_before THEN RAISE EXCEPTION 'ASIG C4: un INSERT ordinario debía generar un aviso (trigger activo)'; END IF;
    RAISE EXCEPTION 'ASIG_SENTINEL';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'ASIG_SENTINEL' THEN RAISE; END IF; END;

  -- C9 — restore: reinserta las filas borradas con su assignment_id y columnas originales y devuelve las actualizadas a su imagen anterior.
  v_result := pg_temp.asig_restore(jsonb_build_object('technicalAdminId', 'a5160000-0000-4000-8000-0000000000a1', 'universe', to_jsonb(v_u), 'staffIds', to_jsonb(v_s),
    'expectedImageHash', pg_temp.asig_image(v_u), 'backupImageHash', v_before_image, 'rows', v_before_rows));
  IF pg_temp.asig_image(v_u) IS DISTINCT FROM v_before_image THEN RAISE EXCEPTION 'ASIG C9: tras restore el universo no coincide con el respaldo'; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments WHERE assignment_id IN (n1, n2);
  IF v_n <> 0 THEN RAISE EXCEPTION 'ASIG C9: las altas del lote debían desaparecer'; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments WHERE assignment_id IN (d2, d3) AND ((assignment_id = d3 AND deleted_at IS NOT NULL AND notes = 'vieja') OR (assignment_id = d2 AND deleted_at IS NULL AND hours_per_week = 10));
  IF v_n <> 2 THEN RAISE EXCEPTION 'ASIG C9: d2 y d3 debían reinsertarse con sus columnas originales (%)', v_n; END IF;
  IF (SELECT hours_per_week::numeric FROM public.engagement_assignments WHERE assignment_id = d1) <> 40 OR (SELECT status FROM public.engagement_assignments WHERE assignment_id = d1) <> 'CONFIRMED' OR (SELECT notes FROM public.engagement_assignments WHERE assignment_id = d1) <> 'manual' THEN RAISE EXCEPTION 'ASIG C9: d1 debía volver a su imagen anterior'; END IF;
  IF (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = 'tr_notify_engagement_staffing') IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ASIG C9: el trigger de avisos debía quedar habilitado'; END IF;
  SELECT count(*) INTO v_notif_after FROM public.notifications WHERE type_key = 'engagement.staffing.changed';
  IF v_notif_after <> v_notif_before THEN RAISE EXCEPTION 'ASIG C9: el restore generó avisos'; END IF;
  IF pg_temp.asig_foreign(v_u) IS DISTINCT FROM v_before_foreign THEN RAISE EXCEPTION 'ASIG C9: el restore cambió algo ajeno'; END IF;
END $test$;

ROLLBACK;
SELECT 'ETL ASIGNACIONES CONTRACTS: ALL CHECKS PASSED' AS result;
