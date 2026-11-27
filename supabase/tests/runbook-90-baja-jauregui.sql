-- Synthetic Jauregui/Pelaez fixture for the disposable RLS database.
-- Run last: this suite exercises COMMIT and a second apply against its own rows.
\set ON_ERROR_STOP on
\set QUIET on
DO $$
BEGIN
  IF current_database() !~ '^ems_rls_test(_[a-z0-9_]*)?$'
     OR current_user <> 'postgres' OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'JAUREGUI SUITE: se requiere la base scratch del arnés RLS';
  END IF;
END $$;

BEGIN;
SELECT society_id AS jau FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.' \gset
SELECT society_id AS pelaez FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.' \gset
SELECT count(*) + 1 AS expected_pelaez_engagements FROM public.engagements WHERE society_id = :'pelaez' \gset
UPDATE public.society SET is_active = true WHERE society_id = :'jau';
INSERT INTO public.practicas (code, name, abbreviation, is_active)
SELECT code, 'J90 prueba ' || code, 'J' || chr(65 + code), true FROM generate_series(0, 7) AS code
ON CONFLICT (code) DO NOTHING;
SELECT practica_id AS aud FROM public.practicas WHERE code = 1 \gset
SELECT practica_id AS com FROM public.practicas WHERE code = 2 \gset
INSERT INTO public.categories (category_name, practica_id, display_order)
VALUES ('J90 Auditoría', :'aud', 10) RETURNING category_id AS cat_aud \gset
INSERT INTO public.categories (category_name, practica_id, display_order)
VALUES ('J90 Compliance', :'com', 10) RETURNING category_id AS cat_com \gset

SELECT gen_random_uuid() AS drop_auth, gen_random_uuid() AS keep_auth, gen_random_uuid() AS other_auth,
       gen_random_uuid() AS drop_id, gen_random_uuid() AS keep_id, gen_random_uuid() AS other_id,
       gen_random_uuid() AS j1, gen_random_uuid() AS j2, gen_random_uuid() AS p1,
       gen_random_uuid() AS jwo, gen_random_uuid() AS pwo,
       gen_random_uuid() AS hours_drop, gen_random_uuid() AS recalc, gen_random_uuid() AS untouched,
       gen_random_uuid() AS stale
\gset
INSERT INTO auth.users (id, email) VALUES
  (:'drop_auth', 'j90-drop@example.test'), (:'keep_auth', 'j90-keep@example.test'), (:'other_auth', 'j90-other@example.test');
INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  (:'drop_auth', 'staff', 'assistant'), (:'keep_auth', 'staff', 'assistant'), (:'other_auth', 'admin', 'admin');
INSERT INTO public.staff (staff_id, auth_user_id, short_name, first_name, last_name, email, category_id, practica_id, society_id)
VALUES
  (:'drop_id', :'drop_auth', 'j90drop', 'J90', 'Drop', 'j90-drop@example.test', :'cat_com', :'com', :'jau'),
  (:'keep_id', :'keep_auth', 'j90keep', 'J90', 'Keep', 'j90-keep@example.test', :'cat_com', :'com', :'jau'),
  (:'other_id', :'other_auth', 'j90other', 'J90', 'Other', 'j90-other@example.test', :'cat_aud', :'aud', :'pelaez');

INSERT INTO public.clients (client_legal_name, tax_id, is_active)
VALUES ('J90 client', 'J90-001', true) RETURNING client_id AS client \gset
INSERT INTO public.engagements
  (engagement_id, engagement_name, engagement_code, client_id, society_id, practica, manager_id, fecha_cierre, status, funcion)
VALUES
  (:'j1', 'J90 delete with WO', 'J90-1', :'client', :'jau', 2, :'drop_id', '2026-12-31', 'active', 1),
  (:'j2', 'J90 delete too', 'J90-2', :'client', :'jau', 2, NULL, '2026-12-31', 'active', 1),
  (:'p1', 'J90 retain', 'J90-3', :'client', :'pelaez', 1, :'keep_id', '2026-12-31', 'active', 1);

INSERT INTO public.work_orders (wo_id, engagement_id, currency, season_mode, approval_status)
VALUES (:'jwo', :'j1', 'USD', 'High', 'Draft'), (:'pwo', :'p1', 'USD', 'High', 'Draft');

SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'other_auth', 'role', 'authenticated')::text, true)
       AS claims \gset
INSERT INTO public.wo_payment_plan (wo_id, exchange_rate)
VALUES (:'jwo', 6.96) RETURNING plan_id AS jplan \gset
INSERT INTO public.wo_payment_plan (wo_id, exchange_rate)
VALUES (:'pwo', 6.96) RETURNING plan_id AS pplan \gset
INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage, amount, status,
  invoice_exchange_rate, payment_exchange_rate)
VALUES
  (:'jplan', :'jwo', 1, 50, 500, 'Pending', 6.96, 6.96),
  (:'jplan', :'jwo', 2, 50, 500, 'Pending', 6.96, 6.96),
  (:'pplan', :'pwo', 1, 100, 1000, 'Pending', 6.96, 6.96);
UPDATE public.work_orders SET approval_status = 'Approved', approved_by = :'other_id', approved_at = now(),
  risk_status = 'Approved'
WHERE wo_id IN (:'jwo', :'pwo');
UPDATE public.wo_payment_installments SET status = 'Invoiced',
  collection_invoice_date = '2026-07-31', collection_payment_date = '2026-08-30'
WHERE (plan_id = :'jplan' AND installment_number = 2) OR plan_id = :'pplan';
SELECT installment_id AS invoice_jau FROM public.wo_payment_installments
WHERE plan_id = :'jplan' AND status = 'Invoiced' \gset
SELECT installment_id AS invoice_pelaez FROM public.wo_payment_installments
WHERE plan_id = :'pplan' AND status = 'Invoiced' \gset
SELECT set_config('request.jwt.claims', '', true) AS claims \gset

INSERT INTO public.activity_codes (activity_code, description, practica_id) VALUES
  ('J90-COM', 'J90 Compliance', :'com') RETURNING activity_id AS activity_j \gset
INSERT INTO public.activity_codes (activity_code, description, practica_id) VALUES
  ('J90-AUD', 'J90 Audit', :'aud') RETURNING activity_id AS activity_p \gset
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, total_hours)
VALUES (:'hours_drop', :'drop_id', '2026-07-06', 28, 2026, 10),
       (:'recalc', :'other_id', '2026-07-06', 28, 2026, 4),
       (:'untouched', :'other_id', '2026-07-13', 29, 2026, 3),
       -- Descuadre PREVIO de total_hours, fuera de la baja (D-23): sin horas pero con 99 almacenadas. Producción tiene 10 así;
       -- sin este caso la aserción final pasaba por casualidad (0 descuadres) y ocultó un choque de alias (bug del 27/11).
       (:'stale', :'other_id', '2026-07-20', 30, 2026, 99);
INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, period_id, date_worked, hours_logged)
VALUES (:'drop_id', :'j1', :'activity_j', :'hours_drop', '2026-07-06', 2),
       (:'drop_id', :'p1', :'activity_p', :'hours_drop', '2026-07-07', 8),
       (:'other_id', :'j1', :'activity_j', :'recalc', '2026-07-06', 4);
INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, period_id, date_worked, hours_logged)
VALUES (:'other_id', :'p1', :'activity_p', :'untouched', '2026-07-13', 3)
RETURNING time_id AS retained_hour \gset
INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status, approved_by, approved_at)
VALUES (:'hours_drop', :'j1', :'activity_j', 'approved', :'drop_id', now()),
       (:'hours_drop', :'p1', :'activity_p', 'approved', :'other_id', now());
-- Keep a valid time FK outside the deletion set so the FK's unlink trigger does not clear is_imported.
INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at, ended_at, duration_minutes, is_imported, imported_to_time_id)
VALUES (:'other_id', :'j1', :'activity_j', '2026-07-06 09:00-04', '2026-07-06 13:00-04', 240, true, :'retained_hour')
RETURNING timer_id AS timer \gset
INSERT INTO public.activity_worksheets (engagement_id, wo_id, created_by_staff_id)
VALUES (:'j1', :'jwo', :'drop_id');
INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id, start_date, end_date)
VALUES (:'j1', :'drop_id', :'cat_com', '2026-07-01', '2026-07-31');
COMMIT;

CREATE FUNCTION pg_temp.assert_error(actual text, expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF position(expected IN coalesce(actual, '')) = 0 THEN
    RAISE EXCEPTION 'JAUREGUI SUITE: se esperaba %, se recibió %', expected, actual;
  END IF;
END $$;

-- Prove each guard actually rejects the underlying operation before rehearsing the baja.
DO $$
BEGIN
  BEGIN
    DELETE FROM public.time_entries WHERE staff_id IN (SELECT staff_id FROM public.staff WHERE short_name = 'j90drop');
    RAISE EXCEPTION 'el orden invertido dejó borrar horas aprobadas';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.assert_error(SQLERRM, 'APPROVED_LINE_LOCKED');
  END;
  BEGIN
    DELETE FROM public.timer_entries WHERE is_imported;
    RAISE EXCEPTION 'el guard del timer importado dejó borrarlo';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.assert_error(SQLERRM, 'Cannot delete imported timer entry');
  END;
  BEGIN
    DELETE FROM public.wo_payment_installments WHERE status = 'Invoiced';
    RAISE EXCEPTION 'el guard de la cuota facturada dejó borrarla';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.assert_error(SQLERRM, 'INSTALLMENT_LOCKED');
  END;
END $$;

\set jau_del '["j90drop"]'
\set jau_keep '["j90keep"]'
\set jau_cat '{"j90keep":"J90 Auditoría"}'
\set jau_actor j90keep
\set jau_no_hours none
\set jau_cross '{"in_staff":["j90other"],"out_staff":"j90drop","out_engagement":"J90-3"}'
\set jau_csv_sha12 a1b2c3d4e5f6
SELECT '{"engagements":2,"client_engagements":2,"other_engagements":0,"pelaez_managed_by_keep":1,"drop_staff":1,"keep_staff":1,"staff_hours":2,"cross_rows":2,"cross_in":1,"cross_out":1,"cross_in_approved":0,"cross_in_pending":4,"cross_out_approved":8,"cross_out_pending":0,"pending_installments":1,"invoiced_installments":1}'::jsonb
  || jsonb_build_object('pelaez_engagements', :expected_pelaez_engagements) AS jau_expected
\gset

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\set jau_in_transaction true
\ir ../../scripts/etl/runbook/90-baja-jauregui-preflight.sql
\unset jau_in_transaction
SELECT encode(sha256(convert_to(:'jau_manifest', 'UTF8')), 'hex') AS jau_manifest_sha \gset
ROLLBACK;
\set good_sha :jau_manifest_sha

-- jau_expected_override (Test): corrige una cifra fija y solo esa; una cifra que no coincide sigue deteniendo el paso.
\set saved_expected :jau_expected
\set jau_expected '{"cross_in":99,"engagements":2}'
\set jau_expected_override '{"cross_in":1}'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\set jau_in_transaction true
\ir ../../scripts/etl/runbook/90-baja-jauregui-preflight.sql
\unset jau_in_transaction
SELECT CASE WHEN encode(sha256(convert_to(:'jau_manifest', 'UTF8')), 'hex') = :'good_sha'
  THEN 'ok' ELSE 'el override alteró el manifiesto' END AS override_assertion \gset
SELECT pg_temp.assert_error(:'override_assertion', 'ok');
ROLLBACK;
\set jau_expected_override '{"cross_in":2}'
\set ON_ERROR_STOP off
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\set jau_in_transaction true
\ir ../../scripts/etl/runbook/90-baja-jauregui-preflight.sql
\unset jau_in_transaction
ROLLBACK;
\set ON_ERROR_STOP on
SELECT pg_temp.assert_error(:'LAST_ERROR_MESSAGE', 'cifras esperadas no coinciden');
\set jau_expected :saved_expected
\set jau_expected_override '{}'

-- A successful rehearse must leave exactly the same manifest and roll back audit rows.
\set mode rehearse
\ir ../../scripts/etl/runbook/90-baja-jauregui.sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\set jau_in_transaction true
\ir ../../scripts/etl/runbook/90-baja-jauregui-preflight.sql
\unset jau_in_transaction
SELECT CASE WHEN encode(sha256(convert_to(:'jau_manifest', 'UTF8')), 'hex') = :'good_sha'
  AND NOT EXISTS (SELECT FROM public.user_lifecycle_audit_log WHERE target_user_id = :'drop_auth')
  THEN 'ok' ELSE 'ROLLBACK alteró el fixture' END AS rehearsal_assertion \gset
SELECT pg_temp.assert_error(:'rehearsal_assertion', 'ok');
ROLLBACK;

-- Missing engagement (the fixture equivalent of 148→147) and stale manifest with valid counts.
INSERT INTO public.holidays (holiday_date, holiday_name, created_by)
VALUES ('2026-12-30', 'J90 foreign reference', :'drop_id');
\set ON_ERROR_STOP off
\ir ../../scripts/etl/runbook/90-baja-jauregui.sql
\set ON_ERROR_STOP on
SELECT pg_temp.assert_error(:'LAST_ERROR_MESSAGE', 'holidays.created_by');
DELETE FROM public.holidays WHERE holiday_name = 'J90 foreign reference';

\set real_expected :jau_expected
\set jau_expected '{"engagements":1}'
\set ON_ERROR_STOP off
\ir ../../scripts/etl/runbook/90-baja-jauregui.sql
\set ON_ERROR_STOP on
SELECT pg_temp.assert_error(:'LAST_ERROR_MESSAGE', 'cifras esperadas no coinciden');
\set jau_expected :real_expected
\set jau_manifest_sha 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
\set ON_ERROR_STOP off
\ir ../../scripts/etl/runbook/90-baja-jauregui.sql
\set ON_ERROR_STOP on
SELECT pg_temp.assert_error(:'LAST_ERROR_MESSAGE', 'manifiesto aprobado difiere');
\set jau_manifest_sha :good_sha

-- Deferred fixture failure after the runbook's assertions and before COMMIT.
CREATE FUNCTION pg_temp.j90_fail_before_commit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action = 'account_deleted_jauregui' THEN RAISE EXCEPTION 'J90 FALLA ANTES DEL COMMIT'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER j90_fail_before_commit AFTER INSERT ON public.user_lifecycle_audit_log
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pg_temp.j90_fail_before_commit();
\set mode apply
\set ON_ERROR_STOP off
\ir ../../scripts/etl/runbook/90-baja-jauregui.sql
\set ON_ERROR_STOP on
SELECT pg_temp.assert_error(:'LAST_ERROR_MESSAGE', 'J90 FALLA ANTES DEL COMMIT');
DROP TRIGGER j90_fail_before_commit ON public.user_lifecycle_audit_log;

-- An apply using the original hash can now succeed only if the aborted apply left the fixture intact.
\ir ../../scripts/etl/runbook/90-baja-jauregui.sql
SELECT CASE WHEN
  NOT EXISTS (SELECT FROM public.wo_payment_installments WHERE installment_id = :'invoice_jau')
  AND EXISTS (SELECT FROM public.wo_payment_installments WHERE installment_id = :'invoice_pelaez' AND status = 'Invoiced')
  AND NOT EXISTS (SELECT FROM public.timer_entries WHERE timer_id = :'timer')
  AND EXISTS (SELECT FROM public.timesheet_periods WHERE period_id = :'recalc' AND total_hours = 0)
  AND EXISTS (SELECT FROM public.timesheet_periods WHERE period_id = :'stale' AND total_hours = 99)
  AND EXISTS (SELECT FROM public.engagements WHERE engagement_id = :'p1' AND manager_id = :'keep_id')
  AND EXISTS (SELECT FROM public.staff s JOIN auth.users u ON u.id = s.auth_user_id
    WHERE s.staff_id = :'keep_id' AND (s.society_id, s.practica_id, s.category_id) = (:'pelaez'::uuid, :'aud'::uuid, :'cat_aud'::uuid))
  AND NOT EXISTS (SELECT FROM auth.users WHERE id = :'drop_auth')
  AND NOT EXISTS (SELECT FROM public.user_roles WHERE user_id = :'drop_auth')
  AND (SELECT count(*) FROM public.user_lifecycle_audit_log WHERE target_user_id = :'drop_auth'
       AND actor_user_id = :'keep_auth' AND action = 'account_deleted_jauregui' AND metadata ->> 'sha12' = :'jau_csv_sha12') = 1
  AND (SELECT count(*) FROM pg_trigger WHERE tgenabled = 'O' AND
      (tgrelid, tgname) IN (('public.engagements'::regclass, 'tr_notify_engagement'),
      ('public.staff_skills'::regclass, 'tr_notify_staff_competency'),
      ('public.timer_entries'::regclass, 'trg_prevent_imported_timer_delete'),
      ('public.wo_payment_installments'::regclass, 'trg_wo_payment_installments_guard_delete'))) = 4
  THEN 'ok' ELSE 'verificación posterior a COMMIT falló' END AS commit_assertion \gset
SELECT pg_temp.assert_error(:'commit_assertion', 'ok');

DO $$
BEGIN
  BEGIN
    DELETE FROM public.wo_payment_installments WHERE status = 'Invoiced';
    RAISE EXCEPTION 'el guard rearmado permitió borrar la cuota de Pelaez';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.assert_error(SQLERRM, 'INSTALLMENT_LOCKED');
  END;
END $$;

\set ON_ERROR_STOP off
\ir ../../scripts/etl/runbook/90-baja-jauregui.sql
\set ON_ERROR_STOP on
SELECT pg_temp.assert_error(:'LAST_ERROR_MESSAGE', 'ya aplicado');
\echo 'RUNBOOK 90 JAUREGUI: ALL CHECKS PASSED'
