-- AJUSTE CONTRACTUAL · fase 70 · lote B4 · generador ajuste-sql-v1
-- esperado.csv SHA-256 470d0f98ff898ef0e4b5ce2f3f541b5382a4f946902eef537e7e43a0ed0a1f23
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
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (('wo_payment_plan','trg_wo_payment_plan_guard_exchange_rate'),('wo_payment_installments','trg_wo_payment_installments_guard_exchange_rate'),('wo_payment_installments','tr_notify_wo_installment'));
CREATE TEMP TABLE aj_required ON COMMIT DROP AS
  SELECT c.relname::text AS tbl, t.tgname::text AS name, t.tgenabled::text AS initial
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (('wo_payment_installments','trg_wo_payment_installments_guard_delete'),('wo_payment_installments','update_wo_payment_installments_updated_at'));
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
  IF (SELECT count(*) FROM aj_triggers) <> 3 THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers de 70 en esta instalación'); END IF;
  IF (SELECT count(*) FROM aj_required) <> 2 THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers requeridos de 70'); END IF;
  IF EXISTS (SELECT 1 FROM aj_triggers WHERE initial <> 'O') OR EXISTS (SELECT 1 FROM aj_required WHERE initial <> 'O') THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO', 'un trigger nombrado ya está desactivado antes de empezar'); END IF;
  IF to_regclass('public.notifications') IS NULL OR to_regclass('public.notification_emails') IS NULL THEN PERFORM pg_temp.aj_fail('AVISOS', 'faltan las tablas de avisos'); END IF;
END $aj$;
-- Actor técnico: el administrador bootstrap (ficha enlazada con rol admin/admin), como en F3.
INSERT INTO aj_actor SELECT s.auth_user_id FROM public.staff s JOIN public.user_roles ur ON ur.user_id = s.auth_user_id WHERE lower(s.email) = 'admin@ruizmier.com' AND ur.role = 'admin' AND ur.role_key = 'admin';
DO $aj$ BEGIN IF (SELECT count(*) FROM aj_actor) <> 1 THEN PERFORM pg_temp.aj_fail('ACTOR', 'no se resolvió un único administrador técnico'); END IF; END $aj$;
ALTER TABLE public.wo_payment_plan DISABLE TRIGGER trg_wo_payment_plan_guard_exchange_rate;
ALTER TABLE public.wo_payment_installments DISABLE TRIGGER trg_wo_payment_installments_guard_exchange_rate;
ALTER TABLE public.wo_payment_installments DISABLE TRIGGER tr_notify_wo_installment;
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
  v jsonb := $aj_payload${"ots":[{"cot":"2026.11.154","plan":{"days":{"from":"30","to":"7"},"mode":{"from":"fijo","to":"variable"},"rate":{"from":"10.99","to":"10"}},"installments":[{"number":1,"insert":false,"pct":{"from":"50","to":"50"},"amount":{"from":"4557.15","to":"595.24"},"currency":{"from":"BOB","to":"USD"},"agreedInvoice":{"from":"2026-06-30","to":"2026-06-30"},"agreedPayment":{"from":"2026-08-11","to":"2026-08-11"},"invoiceRate":{"from":"10.99","to":""},"paymentRate":{"from":"10.99","to":""}},{"number":2,"insert":false,"pct":{"from":"30","to":"30"},"amount":{"from":"2734.29","to":"357.14"},"currency":{"from":"BOB","to":"USD"},"agreedInvoice":{"from":"2026-08-31","to":"2026-08-31"},"agreedPayment":{"from":"2026-10-12","to":"2026-10-12"},"invoiceRate":{"from":"10.99","to":""},"paymentRate":{"from":"10.99","to":""}},{"number":3,"insert":false,"pct":{"from":"20","to":"20"},"amount":{"from":"1822.85","to":"238.10"},"currency":{"from":"BOB","to":"USD"},"agreedInvoice":{"from":"2026-12-01","to":"2027-01-08"},"agreedPayment":{"from":"2027-01-12","to":"2027-01-15"},"invoiceRate":{"from":"10.99","to":""},"paymentRate":{"from":"10.99","to":""}}],"deletes":[],"expectedFeeCount":3},{"cot":"2026.11.162","plan":{"days":{"from":"30","to":"30"},"mode":{"from":"fijo","to":"fijo"},"rate":{"from":"10.99","to":"10.99"}},"installments":[{"number":1,"insert":false,"pct":{"from":"50","to":"50"},"amount":{"from":"36540.00","to":"36540.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2026-07-01","to":"2026-07-01"},"agreedPayment":{"from":"2026-08-12","to":"2026-08-12"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}},{"number":2,"insert":false,"pct":{"from":"40","to":"40"},"amount":{"from":"29232.00","to":"29232.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2026-12-01","to":"2026-12-21"},"agreedPayment":{"from":"2027-01-12","to":"2027-01-20"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}},{"number":3,"insert":false,"pct":{"from":"10","to":"10"},"amount":{"from":"7308.00","to":"7308.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2027-02-01","to":"2027-02-19"},"agreedPayment":{"from":"2027-03-12","to":"2027-03-21"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}}],"deletes":[],"expectedFeeCount":3},{"cot":"2026.21.089","plan":{"days":{"from":"30","to":"30"},"mode":{"from":"fijo","to":"fijo"},"rate":{"from":"10.99","to":"10.99"}},"installments":[{"number":1,"insert":false,"pct":{"from":"50","to":"60"},"amount":{"from":"9523.81","to":"12000.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2026-04-01","to":"2026-04-01"},"agreedPayment":{"from":"2026-05-13","to":"2026-05-13"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}},{"number":2,"insert":false,"pct":{"from":"30","to":"40"},"amount":{"from":"5714.29","to":"8000.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2026-05-01","to":"2026-05-01"},"agreedPayment":{"from":"2026-06-12","to":"2026-06-12"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}}],"deletes":[3],"expectedFeeCount":2},{"cot":"2026.21.098","plan":{"days":{"from":"30","to":"30"},"mode":{"from":"fijo","to":"fijo"},"rate":{"from":"10.99","to":"10.99"}},"installments":[{"number":1,"insert":false,"pct":{"from":"60","to":"60"},"amount":{"from":"40000.00","to":"36000.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2026-03-01","to":"2026-03-01"},"agreedPayment":{"from":"2026-04-12","to":"2026-04-12"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}},{"number":2,"insert":false,"pct":{"from":"20","to":"20"},"amount":{"from":"13333.33","to":"12000.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2026-06-01","to":"2026-06-01"},"agreedPayment":{"from":"2026-07-13","to":"2026-07-13"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}},{"number":3,"insert":false,"pct":{"from":"20","to":"20"},"amount":{"from":"13333.33","to":"12000.00"},"currency":{"from":"BOB","to":"BOB"},"agreedInvoice":{"from":"2026-09-01","to":"2026-11-15"},"agreedPayment":{"from":"2026-10-13","to":"2026-12-15"},"invoiceRate":{"from":"10.99","to":"10.99"},"paymentRate":{"from":"10.99","to":"10.99"}}],"deletes":[],"expectedFeeCount":3},{"cot":"2026.21.103","plan":{"days":{"from":"30","to":"30"},"mode":{"from":"fijo","to":"fijo"},"rate":{"from":"6.96","to":"6.96"}},"installments":[{"number":1,"insert":false,"pct":{"from":"50","to":"36.589707"},"amount":{"from":"10000.00","to":"44627.43"},"currency":{"from":"USD","to":"BOB"},"agreedInvoice":{"from":"2026-07-01","to":"2026-07-01"},"agreedPayment":{"from":"2026-08-12","to":"2026-08-12"},"invoiceRate":{"from":"6.96","to":"6.96"},"paymentRate":{"from":"6.96","to":"6.96"}},{"number":2,"insert":false,"pct":{"from":"50","to":"63.410293"},"amount":{"from":"10000.00","to":"77339.74"},"currency":{"from":"USD","to":"BOB"},"agreedInvoice":{"from":"2026-10-01","to":"2026-10-01"},"agreedPayment":{"from":"2026-11-12","to":"2026-11-12"},"invoiceRate":{"from":"6.96","to":"6.96"},"paymentRate":{"from":"6.96","to":"6.96"}}],"deletes":[],"expectedFeeCount":2}]}$aj_payload$::jsonb;
  o jsonb; x jsonb; s aj_scope%ROWTYPE; n integer; v_plan uuid; v_mode text; v_rate numeric; v_status text; v_pct numeric; v_sum numeric; v_count integer;
BEGIN
  FOR o IN SELECT value FROM jsonb_array_elements(v->'ots') LOOP
    SELECT * INTO s FROM aj_scope WHERE cot = o->>'cot';
    SELECT plan_id INTO v_plan FROM public.wo_payment_plan WHERE wo_id = s.wo_id;
    IF v_plan IS NULL THEN PERFORM pg_temp.aj_fail('PLAN', s.cot || ' no tiene plan de pagos'); END IF;
    -- Encabezado del plan: plazo, modo y TC de referencia (el guard del TC está desactivado SOLO en este lote).
    UPDATE public.wo_payment_plan z SET payment_days = (o->'plan'->'days'->>'to')::integer, exchange_rate_mode = o->'plan'->'mode'->>'to', exchange_rate = (o->'plan'->'rate'->>'to')::numeric
     WHERE z.plan_id = v_plan AND z.payment_days = (o->'plan'->'days'->>'from')::integer AND z.exchange_rate_mode = o->'plan'->'mode'->>'from' AND z.exchange_rate = (o->'plan'->'rate'->>'from')::numeric
       AND (z.payment_days <> (o->'plan'->'days'->>'to')::integer OR z.exchange_rate_mode <> o->'plan'->'mode'->>'to' OR z.exchange_rate <> (o->'plan'->'rate'->>'to')::numeric);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN
      IF NOT EXISTS (SELECT 1 FROM public.wo_payment_plan z WHERE z.plan_id = v_plan AND z.payment_days = (o->'plan'->'days'->>'to')::integer AND z.exchange_rate_mode = o->'plan'->'mode'->>'to' AND z.exchange_rate = (o->'plan'->'rate'->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el encabezado del plan no es ni el anterior ni el esperado'); END IF;
      PERFORM pg_temp.aj_count('plan_noop', 1);
    ELSE PERFORM pg_temp.aj_count('plan', n); END IF;
    -- Bajas: solo cuotas fee pendientes sin historial ni vínculos (el guard de borrado sigue activo).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'deletes') LOOP
      IF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x#>>'{}')::integer AND i.installment_type = 'fee' AND (i.status <> 'Pending' OR EXISTS (SELECT 1 FROM public.wo_installment_events ev WHERE ev.installment_id = i.installment_id) OR EXISTS (SELECT 1 FROM public.wo_installment_notes nn WHERE nn.installment_id = i.installment_id) OR EXISTS (SELECT 1 FROM public.wo_installment_adjustments a WHERE a.installment_id = i.installment_id))) THEN
        PERFORM pg_temp.aj_fail('BAJA', s.cot || ' cuota ' || (x#>>'{}') || ': no está pendiente o tiene historial, notas o ajustes');
      END IF;
      DELETE FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x#>>'{}')::integer AND i.installment_type = 'fee';
      GET DIAGNOSTICS n = ROW_COUNT;
      PERFORM pg_temp.aj_count(CASE WHEN n = 0 THEN 'baja_noop' ELSE 'baja' END, 1);
    END LOOP;
    -- Cuotas: actualizar las existentes (misma identidad) e insertar las nuevas (solo las marcadas en el CSV).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'installments') LOOP
      IF (x->>'insert')::boolean THEN
        IF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer) THEN
          -- Ya existe: debe estar exactamente en el resultado esperado (no-op); si no, el lote se detiene.
          IF NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee'
                AND i.percentage = (x->'pct'->>'to')::numeric AND i.amount = (x->'amount'->>'to')::numeric AND i.currency = x->'currency'->>'to'
                AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'to', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'to', '')::date
                AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'to', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'to', '')::numeric) THEN
            PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': ya existe y no coincide con la cuota esperada');
          END IF;
          PERFORM pg_temp.aj_count('cuota_insert_noop', 1);
        ELSE
          INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, agreed_invoice_date, agreed_payment_date, percentage, amount, status, installment_type, currency, invoice_exchange_rate, payment_exchange_rate)
          VALUES (v_plan, s.wo_id, (x->>'number')::integer, NULLIF(x->'agreedInvoice'->>'to', '')::date, NULLIF(x->'agreedPayment'->>'to', '')::date, (x->'pct'->>'to')::numeric, (x->'amount'->>'to')::numeric, 'Pending', 'fee', x->'currency'->>'to', NULLIF(x->'invoiceRate'->>'to', '')::numeric, NULLIF(x->'paymentRate'->>'to', '')::numeric);
          PERFORM pg_temp.aj_count('cuota_insert', 1);
        END IF;
      ELSE
        UPDATE public.wo_payment_installments i SET percentage = (x->'pct'->>'to')::numeric, amount = (x->'amount'->>'to')::numeric, currency = x->'currency'->>'to',
               agreed_invoice_date = NULLIF(x->'agreedInvoice'->>'to', '')::date, agreed_payment_date = NULLIF(x->'agreedPayment'->>'to', '')::date,
               invoice_exchange_rate = NULLIF(x->'invoiceRate'->>'to', '')::numeric, payment_exchange_rate = NULLIF(x->'paymentRate'->>'to', '')::numeric
         WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee' AND i.status = 'Pending'
           AND i.percentage = (x->'pct'->>'from')::numeric AND i.amount = (x->'amount'->>'from')::numeric AND i.currency = x->'currency'->>'from'
           AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'from', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'from', '')::date
           AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'from', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'from', '')::numeric
           AND NOT (i.percentage = (x->'pct'->>'to')::numeric AND i.amount = (x->'amount'->>'to')::numeric AND i.currency = x->'currency'->>'to'
                AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'to', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'to', '')::date
                AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'to', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'to', '')::numeric);
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n = 0 THEN
          IF NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee'
                AND i.percentage = (x->'pct'->>'to')::numeric AND i.amount = (x->'amount'->>'to')::numeric AND i.currency = x->'currency'->>'to'
                AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'to', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'to', '')::date
                AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'to', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'to', '')::numeric) THEN
            PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': no está ni en el estado anterior ni en el esperado');
          END IF;
          PERFORM pg_temp.aj_count('cuota_noop', 1);
        ELSE PERFORM pg_temp.aj_count('cuota', n); END IF;
      END IF;
    END LOOP;
    -- Conciliación previa al cierre: cantidad, suma de porcentajes (99,99 a 100,01) y de importes de las cuotas fee.
    SELECT count(*), coalesce(sum(i.percentage), 0) INTO v_count, v_pct FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_type = 'fee';
    IF v_count <> (o->>'expectedFeeCount')::integer THEN PERFORM pg_temp.aj_fail('CUOTAS', s.cot || ': hay ' || v_count || ' cuotas fee y se esperaban ' || (o->>'expectedFeeCount')); END IF;
    IF v_pct < 99.99 OR v_pct > 100.01 THEN PERFORM pg_temp.aj_fail('PORCENTAJES', s.cot || ': los porcentajes suman ' || v_pct); END IF;
    -- Invariante del guard del TC (desactivado en este lote): fijo = TC de cada cuota igual al del plan; variable = pendientes sin TC capturado.
    IF (o->'plan'->'mode'->>'to') = 'fijo' THEN
      IF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_type = 'fee' AND (i.invoice_exchange_rate IS DISTINCT FROM (o->'plan'->'rate'->>'to')::numeric OR i.payment_exchange_rate IS DISTINCT FROM (o->'plan'->'rate'->>'to')::numeric)) THEN PERFORM pg_temp.aj_fail('TC_FIJO', s.cot || ': en modo fijo todas las cuotas deben llevar el TC del plan'); END IF;
    ELSIF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_type = 'fee' AND i.status = 'Pending' AND (i.invoice_exchange_rate IS NOT NULL OR i.payment_exchange_rate IS NOT NULL)) THEN
      PERFORM pg_temp.aj_fail('TC_VARIABLE', s.cot || ': en modo variable las cuotas pendientes no llevan TC capturado');
    END IF;
    PERFORM pg_temp.aj_count('ot_verificada', 1);
  END LOOP;
END $aj$;

-- Eventos creados por ESTA transacción: actor vacío (el cambio lo hace la importación, no una persona).
UPDATE public.wo_installment_events ev SET actor_staff_id = NULL
 WHERE ev.wo_id IN (SELECT wo_id FROM aj_scope) AND ev.event_id NOT IN (SELECT event_id FROM aj_events_before) AND ev.actor_staff_id IS NOT NULL;
SELECT set_config('request.jwt.claims', '{}', true);
-- Restauración nominal de los triggers desactivados y comparación del estado de TODOS los triggers de public.
ALTER TABLE public.wo_payment_plan ENABLE TRIGGER trg_wo_payment_plan_guard_exchange_rate;
ALTER TABLE public.wo_payment_installments ENABLE TRIGGER trg_wo_payment_installments_guard_exchange_rate;
ALTER TABLE public.wo_payment_installments ENABLE TRIGGER tr_notify_wo_installment;
DO $aj$
BEGIN
  IF EXISTS (SELECT 1 FROM aj_triggers a JOIN pg_class c ON c.relname::text = a.tbl AND c.relnamespace = 'public'::regnamespace JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname::text = a.name WHERE t.tgenabled::text <> a.initial) THEN PERFORM pg_temp.aj_fail('TRIGGER_RESTAURACION', 'un trigger no volvió a su estado inicial'); END IF;
  IF (SELECT md5(coalesce(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname), '')) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal) <> (SELECT triggers FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO_GLOBAL', 'el estado de los triggers de public cambió'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x) <> (SELECT notifications FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió la tabla notifications: el ajuste no debe generar avisos'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x) <> (SELECT emails FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió notification_emails: el ajuste no debe generar correos'); END IF;
END $aj$;
SELECT 'AJUSTE_REPORT ' || json_build_object('phase', '70', 'counts', coalesce((SELECT json_object_agg(kind, total) FROM (SELECT kind, sum(n) AS total FROM aj_counts GROUP BY kind) s), '{}'::json), 'scope', (SELECT count(*) FROM aj_scope))::text;
