-- AJUSTE CONTRACTUAL · fase 65 · lote B4 · generador ajuste-sql-v1
-- esperado.csv SHA-256 210ceb03e59d1ee6b139cb0877fff547383d564c35e9923d70c0603a3c639fc3
-- Cuerpo sin BEGIN ni cierre: el aplicador lo ejecuta entre BEGIN y ROLLBACK (ensayo) o COMMIT (aplicación), con el mismo SHA.
SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '300s';
SELECT pg_advisory_xact_lock(hashtextextended('ems:etl:ajuste-contractual', 0));
LOCK TABLE public.engagements, public.work_orders, public.wo_budget_lines, public.wo_expense_budget, public.wo_payment_plan, public.wo_payment_installments, public.wo_installment_events, public.wo_installment_notes IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE aj_counts (kind text NOT NULL, n integer NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE aj_scope (cot text PRIMARY KEY, engagement_id uuid NOT NULL, wo_id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE aj_events_before (event_id uuid PRIMARY KEY) ON COMMIT DROP;
CREATE TEMP TABLE aj_actor (staff_auth_user_id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE aj_triggers ON COMMIT DROP AS
  SELECT c.relname::text AS tbl, t.tgname::text AS name, t.tgenabled::text AS initial
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (('engagements','tr_notify_engagement'),('engagements','trg_engagements_partner_approval_notify'),('work_orders','tr_notify_work_order'));
CREATE TEMP TABLE aj_required ON COMMIT DROP AS
  SELECT c.relname::text AS tbl, t.tgname::text AS name, t.tgenabled::text AS initial
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (('engagements','trg_engagements_log_assignment'));
CREATE TEMP TABLE aj_guard_before ON COMMIT DROP AS SELECT
  (SELECT md5(coalesce(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname), '')) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal) AS triggers,
  (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x) AS notifications,
  (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x) AS emails;

CREATE OR REPLACE FUNCTION pg_temp.aj_fail(p_code text, p_detail text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'AJUSTE_%: %', p_code, p_detail; END $f$;
CREATE OR REPLACE FUNCTION pg_temp.aj_count(p_kind text, p_n integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN INSERT INTO aj_counts (kind, n) VALUES (p_kind, p_n); END $f$;

-- Precondiciones de instalación: triggers presentes y en su estado inicial 'O' (un trigger requerido desactivado de antemano bloquea).
DO $aj$
BEGIN
  IF (SELECT count(*) FROM aj_triggers) <> 3 THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers de 65 en esta instalación'); END IF;
  IF (SELECT count(*) FROM aj_required) <> 1 THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers requeridos de 65'); END IF;
  IF EXISTS (SELECT 1 FROM aj_triggers WHERE initial <> 'O') OR EXISTS (SELECT 1 FROM aj_required WHERE initial <> 'O') THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO', 'un trigger nombrado ya está desactivado antes de empezar'); END IF;
  IF to_regclass('public.notifications') IS NULL OR to_regclass('public.notification_emails') IS NULL THEN PERFORM pg_temp.aj_fail('AVISOS', 'faltan las tablas de avisos'); END IF;
END $aj$;
-- Actor técnico: el administrador bootstrap (ficha enlazada con rol admin/admin), como en F3.
INSERT INTO aj_actor SELECT s.auth_user_id FROM public.staff s JOIN public.user_roles ur ON ur.user_id = s.auth_user_id WHERE lower(s.email) = 'admin@ruizmier.com' AND ur.role = 'admin' AND ur.role_key = 'admin';
DO $aj$ BEGIN IF (SELECT count(*) FROM aj_actor) <> 1 THEN PERFORM pg_temp.aj_fail('ACTOR', 'no se resolvió un único administrador técnico'); END IF; END $aj$;
ALTER TABLE public.engagements DISABLE TRIGGER tr_notify_engagement;
ALTER TABLE public.engagements DISABLE TRIGGER trg_engagements_partner_approval_notify;
ALTER TABLE public.work_orders DISABLE TRIGGER tr_notify_work_order;
DO $aj$
DECLARE c text; n integer; v_eng uuid; v_wo uuid; v_status text; v_approval text;
BEGIN
  FOREACH c IN ARRAY ARRAY['2026.11.154','2026.11.162','2026.21.089','2026.21.098','2026.21.103']::text[] LOOP
    SELECT count(*) INTO n FROM public.engagements e WHERE e.engagement_name LIKE '% - ' || c;
    IF n <> 1 THEN PERFORM pg_temp.aj_fail('COT', c || ' coincide con ' || n || ' encargos (debe ser 1)'); END IF;
    SELECT e.engagement_id, e.status INTO v_eng, v_status FROM public.engagements e WHERE e.engagement_name LIKE '% - ' || c;
    SELECT w.wo_id, w.approval_status INTO v_wo, v_approval FROM public.work_orders w WHERE w.engagement_id = v_eng;
    IF v_wo IS NULL THEN PERFORM pg_temp.aj_fail('OT', c || ' no tiene OT'); END IF;
    IF v_status <> 'active' OR v_approval <> 'Approved' THEN PERFORM pg_temp.aj_fail('ESTADO', c || ' no está activa y aprobada (' || v_status || '/' || v_approval || ')'); END IF;
    INSERT INTO aj_scope VALUES (c, v_eng, v_wo);
  END LOOP;
  INSERT INTO aj_events_before SELECT ev.event_id FROM public.wo_installment_events ev WHERE ev.wo_id IN (SELECT wo_id FROM aj_scope);
END $aj$;
DO $aj$ BEGIN PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT staff_auth_user_id FROM aj_actor), 'role', 'authenticated')::text, true); END $aj$;

DO $aj$
DECLARE
  v jsonb := $aj_payload${"ots":[{"cot":"2026.11.154","currency":{"from":"BOB","to":"USD"},"adjustment":{"from":"0.00","to":"-100.00"},"honorario":{"achieved":"1190.48"},"lines":[{"practice":9,"category":"FIX AJUSTE Senior","from":"69.60","to":"10.00"}],"expenses":[{"type":"FIX AJUSTE Viaje","from":"696.00","to":"100.00"}]},{"cot":"2026.11.162","currency":{"from":"BOB","to":"BOB"},"adjustment":{"from":"30000.00","to":"31387.20"},"honorario":{"achieved":"73080.00"},"lines":[],"expenses":[]},{"cot":"2026.21.089","currency":{"from":"BOB","to":"BOB"},"adjustment":{"from":"5000.00","to":"5800.00"},"honorario":{"achieved":"20000.00"},"lines":[],"expenses":[]},{"cot":"2026.21.098","currency":{"from":"BOB","to":"BOB"},"adjustment":{"from":"18000.00","to":"18400.00"},"honorario":{"achieved":"60000.00"},"lines":[],"expenses":[],"manager":{"from":"ajfix_m1","to":"cmunoz"}},{"cot":"2026.21.103","currency":{"from":"USD","to":"BOB"},"adjustment":{"from":"-17927.00","to":"96536.42"},"honorario":{"achieved":"121967.17"},"lines":[{"practice":9,"category":"FIX AJUSTE Senior","from":"8.00","to":"55.68"}],"expenses":[{"type":"FIX AJUSTE Viaje","from":"50.00","to":"348.00"}]}]}$aj_payload$::jsonb;
  o jsonb; x jsonb; s aj_scope%ROWTYPE; n integer; v_cat uuid; v_type uuid; v_std numeric; v_exp numeric; v_adj numeric; v_got numeric; v_have text;
BEGIN
  FOR o IN SELECT value FROM jsonb_array_elements(v->'ots') LOOP
    SELECT * INTO s FROM aj_scope WHERE cot = o->>'cot';
    -- Gerente del encargo (solo 098): alias único de personal activo.
    IF o ? 'manager' AND (o->'manager'->>'from') <> (o->'manager'->>'to') THEN
      IF (SELECT count(*) FROM public.staff WHERE short_name = o->'manager'->>'to' AND deleted_at IS NULL AND is_active) <> 1 THEN PERFORM pg_temp.aj_fail('GERENTE', 'el alias ' || (o->'manager'->>'to') || ' no identifica a una sola ficha activa'); END IF;
      UPDATE public.engagements e SET manager_id = (SELECT staff_id FROM public.staff WHERE short_name = o->'manager'->>'to' AND deleted_at IS NULL AND is_active)
       WHERE e.engagement_id = s.engagement_id AND e.manager_id = (SELECT staff_id FROM public.staff WHERE short_name = o->'manager'->>'from' AND deleted_at IS NULL);
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.engagements e JOIN public.staff st ON st.staff_id = e.manager_id WHERE e.engagement_id = s.engagement_id AND st.short_name = o->'manager'->>'to') THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el gerente no es ni el anterior ni el esperado'); END IF;
        PERFORM pg_temp.aj_count('gerente_noop', 1);
      ELSE PERFORM pg_temp.aj_count('gerente', n); END IF;
    END IF;
    -- Moneda de la OT.
    IF (o->'currency'->>'from') <> (o->'currency'->>'to') THEN
      UPDATE public.work_orders w SET currency = o->'currency'->>'to' WHERE w.wo_id = s.wo_id AND w.currency = o->'currency'->>'from';
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.wo_id = s.wo_id AND w.currency = o->'currency'->>'to') THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': la moneda de la OT no es ni la anterior ni la esperada'); END IF;
        PERFORM pg_temp.aj_count('moneda_noop', 1);
      ELSE PERFORM pg_temp.aj_count('moneda', n); END IF;
    END IF;
    -- Tarifas del presupuesto (una línea por categoría).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'lines') LOOP
      IF (x->>'from')::numeric = (x->>'to')::numeric THEN CONTINUE; END IF;
      SELECT c.category_id INTO v_cat FROM public.categories c JOIN public.practicas p ON p.practica_id = c.practica_id WHERE p.code = (x->>'practice')::smallint AND c.category_name = x->>'category';
      IF v_cat IS NULL THEN PERFORM pg_temp.aj_fail('CATEGORIA', s.cot || ': categoría ' || (x->>'category') || ' no existe'); END IF;
      UPDATE public.wo_budget_lines l SET standard_rate = (x->>'to')::numeric WHERE l.wo_id = s.wo_id AND l.category_id = v_cat AND l.standard_rate = (x->>'from')::numeric;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.wo_budget_lines l WHERE l.wo_id = s.wo_id AND l.category_id = v_cat AND l.standard_rate = (x->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': la tarifa de ' || (x->>'category') || ' no es ni la anterior ni la esperada'); END IF;
        PERFORM pg_temp.aj_count('tarifa_noop', 1);
      ELSE PERFORM pg_temp.aj_count('tarifa', n); END IF;
    END LOOP;
    -- Gastos presupuestados (una fila por tipo).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'expenses') LOOP
      IF (x->>'from')::numeric = (x->>'to')::numeric THEN CONTINUE; END IF;
      SELECT t.expense_type_id INTO v_type FROM public.expense_types t WHERE t.expense_name = x->>'type';
      IF v_type IS NULL THEN PERFORM pg_temp.aj_fail('TIPO_GASTO', s.cot || ': tipo de gasto ' || (x->>'type') || ' no existe'); END IF;
      UPDATE public.wo_expense_budget b SET budgeted_amount = (x->>'to')::numeric WHERE b.wo_id = s.wo_id AND b.expense_type_id = v_type AND b.budgeted_amount = (x->>'from')::numeric;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.wo_expense_budget b WHERE b.wo_id = s.wo_id AND b.expense_type_id = v_type AND b.budgeted_amount = (x->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el gasto ' || (x->>'type') || ' no es ni el anterior ni el esperado'); END IF;
        PERFORM pg_temp.aj_count('gasto_noop', 1);
      ELSE PERFORM pg_temp.aj_count('gasto', n); END IF;
    END LOOP;
    -- Ajuste de honorario: lo único que se mueve para llegar al total de la BASE.
    IF (o->'adjustment'->>'from')::numeric <> (o->'adjustment'->>'to')::numeric THEN
      UPDATE public.work_orders w SET adjustment_amount = (o->'adjustment'->>'to')::numeric WHERE w.wo_id = s.wo_id AND w.adjustment_amount = (o->'adjustment'->>'from')::numeric;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.wo_id = s.wo_id AND w.adjustment_amount = (o->'adjustment'->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el ajuste no es ni el anterior ni el esperado'); END IF;
        PERFORM pg_temp.aj_count('ajuste_noop', 1);
      ELSE PERFORM pg_temp.aj_count('ajuste', n); END IF;
    END IF;
    -- Conciliación previa al cierre: honorario con IVA derivado = ceil((estándar + ajuste + gastos) ÷ 0,84).
    SELECT round(coalesce(sum(l.budgeted_hours * l.standard_rate), 0), 2) INTO v_std FROM public.wo_budget_lines l WHERE l.wo_id = s.wo_id;
    SELECT coalesce(sum(b.budgeted_amount), 0) INTO v_exp FROM public.wo_expense_budget b WHERE b.wo_id = s.wo_id;
    SELECT w.adjustment_amount INTO v_adj FROM public.work_orders w WHERE w.wo_id = s.wo_id;
    v_got := ceil(((v_std + v_adj + v_exp) * 100) / 0.84) / 100;
    IF v_got <> (o->'honorario'->>'achieved')::numeric THEN PERFORM pg_temp.aj_fail('HONORARIO', s.cot || ': honorario derivado ' || v_got || ' distinto del esperado ' || (o->'honorario'->>'achieved')); END IF;
    PERFORM pg_temp.aj_count('ot_verificada', 1);
  END LOOP;
END $aj$;

-- Eventos creados por ESTA transacción: actor vacío (el cambio lo hace la importación, no una persona).
UPDATE public.wo_installment_events ev SET actor_staff_id = NULL
 WHERE ev.wo_id IN (SELECT wo_id FROM aj_scope) AND ev.event_id NOT IN (SELECT event_id FROM aj_events_before) AND ev.actor_staff_id IS NOT NULL;
SELECT set_config('request.jwt.claims', '{}', true);
-- Restauración nominal de los triggers desactivados y comparación del estado de TODOS los triggers de public.
ALTER TABLE public.engagements ENABLE TRIGGER tr_notify_engagement;
ALTER TABLE public.engagements ENABLE TRIGGER trg_engagements_partner_approval_notify;
ALTER TABLE public.work_orders ENABLE TRIGGER tr_notify_work_order;
DO $aj$
BEGIN
  IF EXISTS (SELECT 1 FROM aj_triggers a JOIN pg_class c ON c.relname::text = a.tbl AND c.relnamespace = 'public'::regnamespace JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname::text = a.name WHERE t.tgenabled::text <> a.initial) THEN PERFORM pg_temp.aj_fail('TRIGGER_RESTAURACION', 'un trigger no volvió a su estado inicial'); END IF;
  IF (SELECT md5(coalesce(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname), '')) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal) <> (SELECT triggers FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO_GLOBAL', 'el estado de los triggers de public cambió'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x) <> (SELECT notifications FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió la tabla notifications: el ajuste no debe generar avisos'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x) <> (SELECT emails FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió notification_emails: el ajuste no debe generar correos'); END IF;
END $aj$;
SELECT 'AJUSTE_REPORT ' || json_build_object('phase', '65', 'counts', coalesce((SELECT json_object_agg(kind, total) FROM (SELECT kind, sum(n) AS total FROM aj_counts GROUP BY kind) s), '{}'::json), 'scope', (SELECT count(*) FROM aj_scope))::text;
