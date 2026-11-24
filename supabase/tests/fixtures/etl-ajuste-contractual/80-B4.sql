-- AJUSTE CONTRACTUAL · fase 80 · lote B4 · generador ajuste-sql-v1
-- esperado.csv SHA-256 78dfa595752551528df22b3f75ba5c0d10219fb6efaeee94fa21d6049a068216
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
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (('wo_payment_installments','tr_notify_wo_installment'));
CREATE TEMP TABLE aj_required ON COMMIT DROP AS
  SELECT c.relname::text AS tbl, t.tgname::text AS name, t.tgenabled::text AS initial
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (('wo_payment_installments','tr_wo_installment_log_event'));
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
  IF (SELECT count(*) FROM aj_triggers) <> 1 THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers de 80 en esta instalación'); END IF;
  IF (SELECT count(*) FROM aj_required) <> 1 THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers requeridos de 80'); END IF;
  IF EXISTS (SELECT 1 FROM aj_triggers WHERE initial <> 'O') OR EXISTS (SELECT 1 FROM aj_required WHERE initial <> 'O') THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO', 'un trigger nombrado ya está desactivado antes de empezar'); END IF;
  IF to_regclass('public.notifications') IS NULL OR to_regclass('public.notification_emails') IS NULL THEN PERFORM pg_temp.aj_fail('AVISOS', 'faltan las tablas de avisos'); END IF;
END $aj$;
-- Actor técnico: el administrador bootstrap (ficha enlazada con rol admin/admin), como en F3.
INSERT INTO aj_actor SELECT s.auth_user_id FROM public.staff s JOIN public.user_roles ur ON ur.user_id = s.auth_user_id WHERE lower(s.email) = 'admin@ruizmier.com' AND ur.role = 'admin' AND ur.role_key = 'admin';
DO $aj$ BEGIN IF (SELECT count(*) FROM aj_actor) <> 1 THEN PERFORM pg_temp.aj_fail('ACTOR', 'no se resolvió un único administrador técnico'); END IF; END $aj$;
ALTER TABLE public.wo_payment_installments DISABLE TRIGGER tr_notify_wo_installment;
DO $aj$
DECLARE c text; n integer; v_eng uuid; v_wo uuid; v_status text; v_approval text;
BEGIN
  FOREACH c IN ARRAY ARRAY['2026.11.162']::text[] LOOP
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
  v jsonb := $aj_payload${"ots":[{"cot":"2026.11.162","items":[{"number":2,"currentInvoice":"2027-02-13","currentPayment":"2027-03-15","reason":"Según proyección de Contabilidad (BASE 18/11/2026)."},{"number":3,"currentInvoice":"2027-03-16","currentPayment":"2027-04-15","reason":"Según proyección de Contabilidad (BASE 18/11/2026)."}]}]}$aj_payload$::jsonb;
  o jsonb; x jsonb; s aj_scope%ROWTYPE; n integer; v_inst uuid; v_plan uuid; v_days integer; v_event uuid;
BEGIN
  FOR o IN SELECT value FROM jsonb_array_elements(v->'ots') LOOP
    SELECT * INTO s FROM aj_scope WHERE cot = o->>'cot';
    SELECT plan_id, payment_days INTO v_plan, v_days FROM public.wo_payment_plan WHERE wo_id = s.wo_id;
    FOR x IN SELECT value FROM jsonb_array_elements(o->'items') LOOP
      SELECT i.installment_id INTO v_inst FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee';
      IF v_inst IS NULL THEN PERFORM pg_temp.aj_fail('CUOTA', s.cot || ' cuota ' || (x->>'number') || ' no existe'); END IF;
      -- Misma validación que reschedule_installment: pago ≥ facturación y ≤ facturación + 2 × plazo + 14.
      IF (x->>'currentPayment')::date < (x->>'currentInvoice')::date OR (x->>'currentPayment')::date > (x->>'currentInvoice')::date + (v_days * 2 + 14) THEN
        PERFORM pg_temp.aj_fail('VENCIMIENTO', s.cot || ' cuota ' || (x->>'number') || ': el vencimiento no corresponde a la facturación más los días de pago');
      END IF;
      UPDATE public.wo_payment_installments i SET current_invoice_date = (x->>'currentInvoice')::date, current_payment_date = (x->>'currentPayment')::date,
             confirmation_status = 'sin_gestionar', confirmed_for_date = NULL, confirmed_by = NULL, confirmed_at = NULL
       WHERE i.installment_id = v_inst AND i.status = 'Pending' AND i.current_invoice_date IS NULL AND i.current_payment_date IS NULL AND i.agreed_invoice_date <> (x->>'currentInvoice')::date;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 1 THEN
        SELECT ev.event_id INTO v_event FROM public.wo_installment_events ev WHERE ev.installment_id = v_inst AND ev.action = 'rescheduled' AND ev.event_id NOT IN (SELECT event_id FROM aj_events_before) ORDER BY ev.seq DESC LIMIT 1;
        IF v_event IS NULL THEN PERFORM pg_temp.aj_fail('EVENTO', s.cot || ' cuota ' || (x->>'number') || ': no se creó el evento de reprogramación'); END IF;
        UPDATE public.wo_installment_events SET reason = x->>'reason' WHERE event_id = v_event;
        PERFORM pg_temp.aj_count('reprogramada', 1);
      ELSE
        IF NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.installment_id = v_inst AND i.current_invoice_date = (x->>'currentInvoice')::date AND i.current_payment_date = (x->>'currentPayment')::date)
           OR NOT EXISTS (SELECT 1 FROM public.wo_installment_events ev WHERE ev.installment_id = v_inst AND ev.action = 'rescheduled' AND ev.reason = x->>'reason') THEN
          PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': no está pendiente sin reprogramar ni ya reprogramada con este motivo');
        END IF;
        PERFORM pg_temp.aj_count('reprogramada_noop', 1);
      END IF;
    END LOOP;
    PERFORM pg_temp.aj_count('ot_verificada', 1);
  END LOOP;
END $aj$;

-- Eventos creados por ESTA transacción: actor vacío (el cambio lo hace la importación, no una persona).
UPDATE public.wo_installment_events ev SET actor_staff_id = NULL
 WHERE ev.wo_id IN (SELECT wo_id FROM aj_scope) AND ev.event_id NOT IN (SELECT event_id FROM aj_events_before) AND ev.actor_staff_id IS NOT NULL;
SELECT set_config('request.jwt.claims', '{}', true);
-- Restauración nominal de los triggers desactivados y comparación del estado de TODOS los triggers de public.
ALTER TABLE public.wo_payment_installments ENABLE TRIGGER tr_notify_wo_installment;
DO $aj$
BEGIN
  IF EXISTS (SELECT 1 FROM aj_triggers a JOIN pg_class c ON c.relname::text = a.tbl AND c.relnamespace = 'public'::regnamespace JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname::text = a.name WHERE t.tgenabled::text <> a.initial) THEN PERFORM pg_temp.aj_fail('TRIGGER_RESTAURACION', 'un trigger no volvió a su estado inicial'); END IF;
  IF (SELECT md5(coalesce(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname), '')) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal) <> (SELECT triggers FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO_GLOBAL', 'el estado de los triggers de public cambió'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x) <> (SELECT notifications FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió la tabla notifications: el ajuste no debe generar avisos'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x) <> (SELECT emails FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió notification_emails: el ajuste no debe generar correos'); END IF;
END $aj$;
SELECT 'AJUSTE_REPORT ' || json_build_object('phase', '80', 'counts', coalesce((SELECT json_object_agg(kind, total) FROM (SELECT kind, sum(n) AS total FROM aj_counts GROUP BY kind) s), '{}'::json), 'scope', (SELECT count(*) FROM aj_scope))::text;
