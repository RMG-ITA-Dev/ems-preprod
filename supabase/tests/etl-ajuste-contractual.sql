-- ETL AJUSTE CONTRACTUAL (T7, plan_v2.md §9): el SQL generado por el aplicador, sobre una base DESECHABLE y con una fixture sintética de seis OT
-- (supabase/tests/fixtures/etl-ajuste-contractual/, generada por scripts/etl/__tests__/fixtures/write-ajuste-golden.mjs; T5 vigila que no se desfase).
-- Cada lote se ejecuta como lo hace el aplicador: BEGIN + el mismo cuerpo + ROLLBACK (ensayo) o COMMIT (aplicación), y los lotes de cada fase en orden creciente
-- de nivel de criticidad (E-19): la fixture trae una OT de nivel 3 (lote B3: la 007) y cinco de nivel 4 (lote B4). La suite comprueba:
--   · el ensayo con ROLLBACK no deja ninguna diferencia (filas, eventos, notas, avisos, estado de TODOS los triggers);
--   · el COMMIT deja lo esperado (OT aprobada, cambio de moneda y de modo, numeración, IDs de cuota conservados, fechas heredadas de la 089,
--     dos transiciones por cuota, actor vacío en los eventos, reprogramación con motivo, notas sin autor);
--   · repetir cada lote no cambia NADA (cero DML, sin cambios de timestamps ni de eventos);
--   · una preimagen divergente, un trigger ya desactivado o un fallo antes del cierre revierten todo y dejan los triggers como estaban;
--   · cero avisos y cero correos nuevos en cada fase.
-- La fixture se aplica con COMMIT (los cuerpos crean tablas temporales ON COMMIT DROP y no se pueden anidar) y se limpia al final.
\set ON_ERROR_STOP on
\ir fixtures/etl-ajuste-contractual/fixture.sql

CREATE FUNCTION pg_temp.t7_assert(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'ETL AJUSTE T7 FAIL — %', p_msg; END IF; END $f$;

-- Huella de TODO lo que el ajuste puede tocar (solo la fixture) + avisos + estado de todos los triggers de public.
CREATE FUNCTION pg_temp.t7_hash() RETURNS text LANGUAGE sql AS $f$
  WITH wos AS (SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %')
  SELECT md5(concat_ws('|',
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.engagements x WHERE x.engagement_name LIKE 'FIX AJUSTE CLIENTE - %'),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.work_orders x WHERE x.wo_id IN (SELECT wo_id FROM wos)),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_budget_lines x WHERE x.wo_id IN (SELECT wo_id FROM wos)),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_expense_budget x WHERE x.wo_id IN (SELECT wo_id FROM wos)),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_payment_plan x WHERE x.wo_id IN (SELECT wo_id FROM wos)),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_payment_installments x WHERE x.wo_id IN (SELECT wo_id FROM wos)),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_installment_events x WHERE x.wo_id IN (SELECT wo_id FROM wos)),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_installment_notes x WHERE x.wo_id IN (SELECT wo_id FROM wos)),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x),
    (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x),
    (SELECT md5(coalesce(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname), '')) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal)
  ))
$f$;

-- Derivado de EMS: honorario con IVA = ceil((round(sum(horas × tarifa), 2) + ajuste + gastos) ÷ 0,84), como la vista y el front.
CREATE FUNCTION pg_temp.t7_fee(p_cot text) RETURNS numeric LANGUAGE sql AS $f$
  SELECT ceil(((round(coalesce((SELECT sum(l.budgeted_hours * l.standard_rate) FROM public.wo_budget_lines l WHERE l.wo_id = w.wo_id), 0), 2) + w.adjustment_amount
              + coalesce((SELECT sum(b.budgeted_amount) FROM public.wo_expense_budget b WHERE b.wo_id = w.wo_id), 0)) * 100) / 0.84) / 100
    FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE '% - ' || p_cot
$f$;
CREATE FUNCTION pg_temp.t7_wo(p_cot text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT w.wo_id FROM public.work_orders w JOIN public.engagements e ON e.engagement_id = w.engagement_id WHERE e.engagement_name LIKE '% - ' || p_cot
$f$;
CREATE FUNCTION pg_temp.t7_inst(p_cot text, p_n integer) RETURNS public.wo_payment_installments LANGUAGE sql AS $f$
  SELECT i FROM public.wo_payment_installments i WHERE i.wo_id = pg_temp.t7_wo(p_cot) AND i.installment_number = p_n AND i.installment_type = 'fee'
$f$;

SELECT pg_temp.t7_hash() AS h \gset base_

-- =====================================================================================================================
-- 0. Cuerpos defectuosos: se detienen y NO dejan nada (preimagen divergente, trigger ya desactivado, COT ausente)
-- =====================================================================================================================
\echo '── 0a. preimagen divergente en medio del lote → todo revierte'
UPDATE public.wo_budget_lines l SET standard_rate = 70.00 WHERE l.wo_id = pg_temp.t7_wo('2026.11.154');   -- la tarifa «antes» del CSV es 69.60
SELECT pg_temp.t7_hash() AS h \gset diverged_
\set ON_ERROR_STOP off
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B4.sql
COMMIT;
\set ON_ERROR_STOP on
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'diverged_h', '0a: un lote con preimagen divergente dejó cambios (el COMMIT debió ser un ROLLBACK)');
UPDATE public.wo_budget_lines l SET standard_rate = 69.60 WHERE l.wo_id = pg_temp.t7_wo('2026.11.154');
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'base_h', '0a: no se pudo restaurar la fixture');

\echo '── 0b. un trigger nombrado ya desactivado bloquea el lote'
ALTER TABLE public.engagements DISABLE TRIGGER tr_notify_engagement;
SELECT pg_temp.t7_hash() AS h \gset off_
\set ON_ERROR_STOP off
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B4.sql
COMMIT;
\set ON_ERROR_STOP on
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'off_h', '0b: con un trigger desactivado de antemano el lote modificó datos o su estado');
SELECT pg_temp.t7_assert((SELECT tgenabled::text FROM pg_trigger WHERE tgname = 'tr_notify_engagement' AND tgrelid = 'public.engagements'::regclass) = 'D', '0b: el lote cambió el estado del trigger');
ALTER TABLE public.engagements ENABLE TRIGGER tr_notify_engagement;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'base_h', '0b: no se pudo restaurar el trigger');

-- =====================================================================================================================
-- 1. Fase 65 · honorarios
-- =====================================================================================================================
\echo '── 65: ensayo con ROLLBACK'
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B3.sql
ROLLBACK;
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B4.sql
SELECT pg_temp.t7_assert((SELECT currency FROM public.work_orders WHERE wo_id = pg_temp.t7_wo('2026.11.154')) = 'USD', '65: la 154 debía quedar en USD dentro del ensayo');
ROLLBACK;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'base_h', '65: el ROLLBACK dejó diferencias (filas, avisos o estado de triggers)');

\echo '── 65: COMMIT (lotes B3 y B4, en orden creciente)'
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B3.sql
COMMIT;
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B4.sql
COMMIT;
SELECT pg_temp.t7_assert((SELECT currency FROM public.work_orders WHERE wo_id = pg_temp.t7_wo('2026.11.154')) = 'USD', '65: 154 en USD');
SELECT pg_temp.t7_assert((SELECT currency FROM public.work_orders WHERE wo_id = pg_temp.t7_wo('2026.21.103')) = 'BOB', '65: 103 en BOB (E-11)');
SELECT pg_temp.t7_assert((SELECT standard_rate FROM public.wo_budget_lines WHERE wo_id = pg_temp.t7_wo('2026.11.154')) = 10.00 AND (SELECT budgeted_amount FROM public.wo_expense_budget WHERE wo_id = pg_temp.t7_wo('2026.11.154')) = 100.00, '65: presupuesto de la 154 reexpresado a USD (tarifa 10,00 y gasto 100,00)');
SELECT pg_temp.t7_assert((SELECT standard_rate FROM public.wo_budget_lines WHERE wo_id = pg_temp.t7_wo('2026.21.103')) = 55.68 AND (SELECT budgeted_amount FROM public.wo_expense_budget WHERE wo_id = pg_temp.t7_wo('2026.21.103')) = 348.00, '65: presupuesto de la 103 reexpresado a BOB con TC 6,96 (tarifa 55,68 y gasto 348,00)');
SELECT pg_temp.t7_assert(pg_temp.t7_fee('2026.11.154') = 1190.48 AND pg_temp.t7_fee('2027.11.007') = 10000.00 AND pg_temp.t7_fee('2026.21.089') = 20000.00 AND pg_temp.t7_fee('2026.21.098') = 60000.00 AND pg_temp.t7_fee('2026.11.162') = 73080.00 AND pg_temp.t7_fee('2026.21.103') = 121967.17, '65: honorario con IVA derivado = BASE en las seis OT (solo se movió adjustment_amount)');
SELECT pg_temp.t7_assert((SELECT s.short_name FROM public.engagements e JOIN public.staff s ON s.staff_id = e.manager_id WHERE e.engagement_name LIKE '% - 2026.21.098') = 'cmunoz', '65: gerente de la 098 = cmunoz');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.engagements e JOIN public.staff s ON s.staff_id = e.manager_id WHERE e.engagement_name LIKE 'FIX AJUSTE CLIENTE - %' AND s.short_name = 'ajfix_m1') = 5, '65: las otras cinco OT conservan su gerente');
SELECT pg_temp.t7_assert((SELECT approval_status FROM public.work_orders WHERE wo_id = pg_temp.t7_wo('2026.21.098')) = 'Approved', '65: la OT sigue aprobada');
-- P-14: el cambio de gerente de la 098 deja EXACTAMENTE un evento de cartera (manager_assigned, de ajfix_m1 a cmunoz) y ningún otro evento en la fixture.
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.portfolio_events pe WHERE pe.engagement_id IN (SELECT engagement_id FROM public.engagements WHERE engagement_name LIKE 'FIX AJUSTE CLIENTE - %')) = 1
  AND EXISTS (SELECT 1 FROM public.portfolio_events pe JOIN public.engagements e ON e.engagement_id = pe.engagement_id JOIN public.staff sn ON sn.staff_id = pe.subject_staff_id JOIN public.staff sp ON sp.staff_id = pe.previous_staff_id WHERE e.engagement_name LIKE '% - 2026.21.098' AND pe.event_type = 'manager_assigned' AND sn.short_name = 'cmunoz' AND sp.short_name = 'ajfix_m1'), '65: el cambio de gerente de la 098 debía dejar un solo evento manager_assigned');
SELECT pg_temp.t7_hash() AS h \gset after65_

\echo '── 65: repetir no cambia nada'
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B3.sql
COMMIT;
BEGIN;
\ir fixtures/etl-ajuste-contractual/65-B4.sql
COMMIT;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'after65_h', '65: repetir el lote modificó filas, timestamps, eventos o avisos');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.portfolio_events pe WHERE pe.engagement_id IN (SELECT engagement_id FROM public.engagements WHERE engagement_name LIKE 'FIX AJUSTE CLIENTE - %')) = 1, '65: repetir no debe sumar otro evento de cartera');

-- =====================================================================================================================
-- 2. Fase 70 · plan y cuotas
-- =====================================================================================================================
CREATE TEMP TABLE t7_ids AS SELECT i.installment_id, i.wo_id, i.installment_number FROM public.wo_payment_installments i WHERE i.wo_id IN (SELECT pg_temp.t7_wo(c) FROM unnest(ARRAY['2026.11.154','2027.11.007','2026.21.089','2026.21.098','2026.11.162','2026.21.103']) c);

\echo '── 70: ensayo con ROLLBACK'
BEGIN;
\ir fixtures/etl-ajuste-contractual/70-B3.sql
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2027.11.007') AND installment_type = 'fee') = 4, '70: la 007 debía tener 4 cuotas dentro del ensayo');
ROLLBACK;
BEGIN;
\ir fixtures/etl-ajuste-contractual/70-B4.sql
ROLLBACK;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'after65_h', '70: el ROLLBACK dejó diferencias');

\echo '── 70: COMMIT (lotes B3 y B4)'
BEGIN;
\ir fixtures/etl-ajuste-contractual/70-B3.sql
COMMIT;
BEGIN;
\ir fixtures/etl-ajuste-contractual/70-B4.sql
COMMIT;
SELECT pg_temp.t7_assert((SELECT exchange_rate_mode = 'variable' AND exchange_rate = 10 AND payment_days = 7 FROM public.wo_payment_plan WHERE wo_id = pg_temp.t7_wo('2026.11.154')), '70: la 154 pasó a TC variable con referencia 10 y plazo de 7 días');
SELECT pg_temp.t7_assert((SELECT bool_and(i.currency = 'USD' AND i.invoice_exchange_rate IS NULL AND i.payment_exchange_rate IS NULL) FROM public.wo_payment_installments i WHERE i.wo_id = pg_temp.t7_wo('2026.11.154')), '70: las cuotas de la 154 en USD y sin TC capturado (variable)');
SELECT pg_temp.t7_assert((SELECT array_agg(i.amount ORDER BY i.installment_number) FROM public.wo_payment_installments i WHERE i.wo_id = pg_temp.t7_wo('2026.11.154') AND i.installment_type = 'fee') = ARRAY[595.24, 357.14, 238.10]::numeric[], '70: importes USD de la 154 (la última absorbe el residuo)');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2027.11.007') AND installment_type = 'fee') = 4 AND (SELECT payment_days FROM public.wo_payment_plan WHERE wo_id = pg_temp.t7_wo('2027.11.007')) = 15, '70: la 007 quedó con 4 cuotas y plazo 15');
SELECT pg_temp.t7_assert((SELECT bool_and(i.invoice_exchange_rate = 10.99 AND i.payment_exchange_rate = 10.99) FROM public.wo_payment_installments i WHERE i.wo_id = pg_temp.t7_wo('2027.11.007')), '70: en modo fijo todas las cuotas de la 007 (también la nueva) llevan el TC del plan');
SELECT pg_temp.t7_assert((SELECT agreed_invoice_date || '/' || agreed_payment_date FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2027.11.007') AND installment_number = 1) = '2027-01-31/2027-02-15', '70: fechas acordadas de la 007 cuota 1 = día 15 menos el plazo');
SELECT pg_temp.t7_assert((SELECT count(*) FROM t7_ids a WHERE a.wo_id = pg_temp.t7_wo('2027.11.007') AND a.installment_number <= 3 AND EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.installment_id = a.installment_id AND i.installment_number = a.installment_number)) = 3, '70: las cuotas 1 a 3 de la 007 conservaron su installment_id');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.21.089') AND installment_type = 'fee') = 2 AND NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i JOIN t7_ids a ON a.installment_id = i.installment_id WHERE a.wo_id = pg_temp.t7_wo('2026.21.089') AND a.installment_number = 3), '70: la 089 dio de baja solo la cuota 3 pendiente');
SELECT pg_temp.t7_assert((SELECT agreed_invoice_date || '/' || agreed_payment_date FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.162') AND installment_number = 2) = '2026-12-21/2027-01-20', '70: la 162 cuota 2 lleva la fecha acordada del contrato (R-22)');
SELECT pg_temp.t7_assert((SELECT bool_and(i.currency = 'BOB') FROM public.wo_payment_installments i WHERE i.wo_id = pg_temp.t7_wo('2026.21.103')) AND (SELECT exchange_rate_mode FROM public.wo_payment_plan WHERE wo_id = pg_temp.t7_wo('2026.21.103')) = 'fijo', '70: la 103 quedó en BOB y su plan no cambió de modo');
SELECT pg_temp.t7_assert((SELECT bool_and(i.status = 'Pending') FROM public.wo_payment_installments i WHERE i.wo_id IN (SELECT wo_id FROM t7_ids)) AND NOT EXISTS (SELECT 1 FROM public.wo_installment_events WHERE wo_id IN (SELECT wo_id FROM t7_ids)), '70: ninguna transición ni evento en esta fase');
SELECT pg_temp.t7_hash() AS h \gset after70_

\echo '── 70: repetir no cambia nada'
BEGIN;
\ir fixtures/etl-ajuste-contractual/70-B3.sql
COMMIT;
BEGIN;
\ir fixtures/etl-ajuste-contractual/70-B4.sql
COMMIT;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'after70_h', '70: repetir el lote modificó algo');

-- =====================================================================================================================
-- 3. Fase 75 · cobranza (dos transiciones por cuota, actor vacío, notas, cero avisos)
-- =====================================================================================================================
\echo '── 75: ensayo con ROLLBACK'
BEGIN;
\ir fixtures/etl-ajuste-contractual/75-B4.sql
SELECT pg_temp.t7_assert((SELECT status FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 1) = 'Completed', '75: la 154 cuota 1 debía quedar cobrada dentro del ensayo');
ROLLBACK;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'after70_h', '75: el ROLLBACK dejó diferencias');

\echo '── 75: COMMIT'
BEGIN;
\ir fixtures/etl-ajuste-contractual/75-B4.sql
COMMIT;
SELECT pg_temp.t7_assert((SELECT status FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 1) = 'Completed' AND (SELECT status FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 2) = 'Invoiced' AND (SELECT status FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 3) = 'Pending', '75: 154 = cobrada, facturada, pendiente');
SELECT pg_temp.t7_assert((SELECT invoice_exchange_rate = 10 AND payment_exchange_rate = 10 AND collection_invoice_date = DATE '2026-07-10' AND collection_payment_date = DATE '2026-07-17' AND payment_date_actual = DATE '2026-07-20' FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 1), '75: 154 cuota 1: TC de cobro = TC de factura; vencimiento = emisión + 7 días calendario');
SELECT pg_temp.t7_assert((SELECT payment_exchange_rate IS NULL AND invoice_exchange_rate IS NOT NULL FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 2), '75: 154 cuota 2 (solo facturada) sin TC de cobro');
SELECT pg_temp.t7_assert((SELECT payment_date_actual FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.21.089') AND installment_number = 1) = DATE '2026-02-26' AND (SELECT collection_invoice_date FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.21.089') AND installment_number = 1) = DATE '2026-04-08', '75: 089: pago anterior a la emisión representado (excepción de importación R-21)');
SELECT pg_temp.t7_assert((SELECT payment_date_actual || '/' || collection_invoice_date FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.21.089') AND installment_number = 2) = '2026-02-26/2026-04-08', '75: 089 cuota 2 heredó las fechas de la primera');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.wo_installment_events WHERE installment_id = (pg_temp.t7_inst('2026.11.154', 1)).installment_id AND action = 'status_change') = 2 AND (SELECT count(*) FROM public.wo_installment_events WHERE installment_id = (pg_temp.t7_inst('2026.11.154', 2)).installment_id AND action = 'status_change') = 1, '75: dos eventos para la cuota cobrada y uno para la facturada');
SELECT pg_temp.t7_assert(NOT EXISTS (SELECT 1 FROM public.wo_installment_events WHERE wo_id IN (SELECT wo_id FROM t7_ids) AND actor_staff_id IS NOT NULL), '75: todos los eventos creados quedan con actor vacío');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.wo_installment_events e WHERE e.wo_id IN (SELECT wo_id FROM t7_ids)) = 17, '75: 17 eventos en total (154: 2+1, 089: 2+2, 098: 2+2, 162: 2, 103: 2+2; la 007 ninguno), sin duplicados');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.wo_installment_notes n WHERE n.wo_id IN (SELECT wo_id FROM t7_ids) AND n.author_staff_id IS NULL AND n.author_role IS NULL AND n.installment_id IS NOT NULL) = 3, '75: tres notas de cuota sin autor ni rol (098 y las dos del contrato en EUR de la 103)');
SELECT pg_temp.t7_assert(EXISTS (SELECT 1 FROM public.wo_installment_notes WHERE body = 'El servicio no se terminará según Contabilidad (19/11/2026).' AND installment_id = (pg_temp.t7_inst('2026.21.098', 3)).installment_id), '75: nota de la 098 cuota 3');
SELECT pg_temp.t7_hash() AS h \gset after75_

\echo '── 75: repetir no cambia nada (ni avisos ni eventos ni notas duplicadas)'
BEGIN;
\ir fixtures/etl-ajuste-contractual/75-B4.sql
COMMIT;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'after75_h', '75: repetir el lote modificó algo');

-- =====================================================================================================================
-- 4. Fase 80 · reprogramación
-- =====================================================================================================================
\echo '── 80: ensayo con ROLLBACK'
BEGIN;
\ir fixtures/etl-ajuste-contractual/80-B4.sql
ROLLBACK;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'after75_h', '80: el ROLLBACK dejó diferencias');

\echo '── 80: COMMIT'
BEGIN;
\ir fixtures/etl-ajuste-contractual/80-B4.sql
COMMIT;
SELECT pg_temp.t7_assert((SELECT current_invoice_date || '/' || current_payment_date FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.162') AND installment_number = 2) = '2027-02-13/2027-03-15', '80: 162 cuota 2 con fechas vigentes de la proyección');
SELECT pg_temp.t7_assert((SELECT agreed_invoice_date FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.162') AND installment_number = 2) = DATE '2026-12-21', '80: la fecha acordada (contrato) quedó intacta');
SELECT pg_temp.t7_assert((SELECT count(*) FROM public.wo_installment_events WHERE wo_id = pg_temp.t7_wo('2026.11.162') AND action = 'rescheduled' AND reason = 'Según proyección de Contabilidad (BASE 18/11/2026).' AND actor_staff_id IS NULL AND old_date IN (DATE '2026-12-21', DATE '2027-02-19')) = 2, '80: una fila rescheduled por reprogramación con motivo, fecha anterior = la acordada y actor vacío');
SELECT pg_temp.t7_assert((SELECT bool_and(confirmation_status = 'sin_gestionar') FROM public.wo_payment_installments WHERE wo_id = pg_temp.t7_wo('2026.11.162')), '80: la confirmación vuelve a sin_gestionar');
SELECT pg_temp.t7_hash() AS h \gset after80_

\echo '── 80: repetir no cambia nada'
BEGIN;
\ir fixtures/etl-ajuste-contractual/80-B4.sql
COMMIT;
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'after80_h', '80: repetir el lote modificó algo');

-- =====================================================================================================================
-- 5. Una cuota facturada que ya no coincide bloquea el lote de cobranza (cuota ya aplicada con otra postimagen)
-- =====================================================================================================================
\echo '── 5. cuota ya cobrada con otra fecha → AJUSTE_PREIMAGEN'
UPDATE public.wo_payment_installments SET payment_date_actual = DATE '2026-07-21' WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 1;
SELECT pg_temp.t7_hash() AS h \gset tampered_
\set ON_ERROR_STOP off
BEGIN;
\ir fixtures/etl-ajuste-contractual/75-B4.sql
COMMIT;
\set ON_ERROR_STOP on
SELECT pg_temp.t7_assert(pg_temp.t7_hash() = :'tampered_h', '5: un lote sobre una cuota ya cobrada con otra postimagen debía bloquearse sin dejar cambios');
UPDATE public.wo_payment_installments SET payment_date_actual = DATE '2026-07-20' WHERE wo_id = pg_temp.t7_wo('2026.11.154') AND installment_number = 1;

-- =====================================================================================================================
-- 6. Limpieza
-- =====================================================================================================================
\ir fixtures/etl-ajuste-contractual/cleanup.sql
SELECT pg_temp.t7_assert(NOT EXISTS (SELECT 1 FROM public.engagements WHERE engagement_name LIKE 'FIX AJUSTE CLIENTE - %') AND NOT EXISTS (SELECT 1 FROM public.practicas WHERE code = 9), 'limpieza: quedaron restos de la fixture');

\echo 'ETL AJUSTE CONTRACTUAL: ALL CHECKS PASSED'
