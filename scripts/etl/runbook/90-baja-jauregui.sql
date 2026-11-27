-- Baja Jauregui, one transaction. Execute via the reviewed runbook wrapper.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10min';
SET LOCAL search_path = pg_catalog, pg_temp, public;
SET LOCAL TIME ZONE 'UTC';

DO $$
BEGIN
  IF current_user <> 'postgres' OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'JAUREGUI: se requiere una sesión postgres sin claims';
  END IF;
END $$;

-- D-15: same notifications gate used for account rollback, here for a deliberate baja.
SELECT set_config('ems.account_rollback', '1', true) AS silence_account_notifications,
       set_config('ems.jau_manifest_sha', :'jau_manifest_sha', true) AS approved_manifest_sha,
       set_config('ems.jau_csv_sha12', :'jau_csv_sha12', true) AS allowlist_sha,
       set_config('ems.jau_mode', :'mode', true) IN ('apply', 'rehearse') AS valid_mode,
       :'mode' = 'apply' AS commit_baja
\gset

-- Lock the mutation scope and the tables used for the before/after invariants.
LOCK TABLE public.engagements, public.staff, public.time_entries, public.timesheet_line_approvals,
  public.timesheet_periods, public.timesheet_reversal_requests, public.timer_entries,
  public.activity_worksheets, public.engagement_assignments, public.work_orders,
  public.wo_payment_plan, public.wo_payment_installments, public.fund_request_work_orders,
  public.fund_request_expenses, public.clients, public.servicios, public.categories,
  public.practicas, public.society, public.staff_skills, public.user_roles, auth.users,
  public.notifications, public.notification_emails, public.portfolio_events
  IN SHARE ROW EXCLUSIVE MODE;

\set jau_in_transaction true
\ir 90-baja-jauregui-preflight.sql
\unset jau_in_transaction

\if :jau_preflight_ok
\if :valid_mode
DO $$
DECLARE
  m jsonb := current_setting('ems.jau_manifest')::jsonb;
  metric jsonb := m -> 'metrics';
  hashes jsonb := m -> 'hashes';
  scope jsonb := m -> 'scope';
  jauregui uuid := (scope ->> 'jau')::uuid;
  pelaez uuid := (scope ->> 'pelaez')::uuid;
  audit_practice uuid := (scope ->> 'audit')::uuid;
  actor uuid := (m ->> 'actor')::uuid;
  cross_count bigint;
  n bigint;
  approved_hours numeric;
  pending_hours numeric;
  fk record;
  found_reference boolean;
  target_triggers constant jsonb := '{
    "public.engagements":"tr_notify_engagement",
    "public.staff_skills":"tr_notify_staff_competency",
    "public.timer_entries":"trg_prevent_imported_timer_delete",
    "public.wo_payment_installments":"trg_wo_payment_installments_guard_delete"
  }';
  expected_sha text := current_setting('ems.jau_manifest_sha');
  csv_sha12 text := current_setting('ems.jau_csv_sha12');
BEGIN
  IF expected_sha !~ '^[0-9a-f]{64}$'
     OR encode(sha256(convert_to(m::text, 'UTF8')), 'hex') IS DISTINCT FROM expected_sha
     OR csv_sha12 !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'JAUREGUI: el manifiesto aprobado difiere del inventario bajo bloqueo';
  END IF;

  CREATE TEMP TABLE t_eng ON COMMIT DROP AS
    SELECT value::uuid AS engagement_id FROM jsonb_array_elements_text(m -> 'engagement_ids');
  CREATE TEMP TABLE t_drop ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(m -> 'drop') AS x(staff_id uuid, auth_id uuid);
  CREATE TEMP TABLE t_keep ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(m -> 'keep') AS x(staff_id uuid, auth_id uuid, category_id uuid, roles jsonb);
  CREATE TEMP TABLE t_auth ON COMMIT DROP AS SELECT auth_id FROM t_drop;
  CREATE TEMP TABLE t_wo ON COMMIT DROP AS
    SELECT value::uuid AS wo_id FROM jsonb_array_elements_text(m -> 'wo_ids');
  CREATE TEMP TABLE t_recalc ON COMMIT DROP AS
    SELECT value::uuid AS period_id FROM jsonb_array_elements_text(m -> 'recalc_ids');
  CREATE TEMP TABLE t_quota ON COMMIT DROP AS
    SELECT value::uuid AS installment_id FROM jsonb_array_elements_text(m -> 'installment_ids');
  CREATE TEMP TABLE t_drop_period ON COMMIT DROP AS
    SELECT p.period_id FROM public.timesheet_periods p JOIN t_drop d USING (staff_id);

  IF (SELECT count(*) FROM jsonb_each_text(target_triggers) t
      JOIN pg_trigger g ON g.tgrelid = t.key::regclass AND g.tgname = t.value AND g.tgenabled = 'O') <> 4 THEN
    RAISE EXCEPTION 'JAUREGUI: los cuatro triggers autorizados deben comenzar habilitados (O)';
  END IF;

  -- 1. Only these four triggers may be disabled (D-15, D-25 and imported timers).
  ALTER TABLE public.engagements DISABLE TRIGGER tr_notify_engagement;
  ALTER TABLE public.staff_skills DISABLE TRIGGER tr_notify_staff_competency;
  ALTER TABLE public.timer_entries DISABLE TRIGGER trg_prevent_imported_timer_delete;
  ALTER TABLE public.wo_payment_installments DISABLE TRIGGER trg_wo_payment_installments_guard_delete;

  -- 2. Remove reversal requests before the engagements and referenced staff.
  DELETE FROM public.timesheet_reversal_requests
  WHERE engagement_id IN (SELECT engagement_id FROM t_eng)
     OR requested_by IN (SELECT staff_id FROM t_drop) OR resolved_by IN (SELECT staff_id FROM t_drop);

  -- 3 → 4. Deleting hours first raises APPROVED_LINE_LOCKED even without claims.
  DELETE FROM public.timesheet_line_approvals
  WHERE engagement_id IN (SELECT engagement_id FROM t_eng)
     OR period_id IN (SELECT period_id FROM t_drop_period);

  WITH deleted AS (
    DELETE FROM public.time_entries
    WHERE engagement_id IN (SELECT engagement_id FROM t_eng) OR staff_id IN (SELECT staff_id FROM t_drop)
    RETURNING time_id
  )
  SELECT count(*) INTO cross_count FROM deleted h
  JOIN jsonb_array_elements(m -> 'cross_hours') c ON h.time_id = (c ->> 'time_id')::uuid;
  IF cross_count <> (metric ->> 'cross_rows')::bigint THEN
    RAISE EXCEPTION 'JAUREGUI: no se borraron todas las horas cruzadas del manifiesto';
  END IF;

  -- 5–7. Once explicit dependents are gone, let the FK cascades take orders and quotas.
  DELETE FROM public.timer_entries
  WHERE engagement_id IN (SELECT engagement_id FROM t_eng) OR staff_id IN (SELECT staff_id FROM t_drop);

  DELETE FROM public.activity_worksheets WHERE engagement_id IN (SELECT engagement_id FROM t_eng);

  DELETE FROM public.engagements WHERE engagement_id IN (SELECT engagement_id FROM t_eng);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> (metric ->> 'engagements')::bigint THEN
    RAISE EXCEPTION 'JAUREGUI: cantidad de encargos borrados inesperada: %', n;
  END IF;

  IF (SELECT count(*) FROM t_quota) <> (metric ->> 'pending_installments')::bigint + (metric ->> 'invoiced_installments')::bigint
     OR EXISTS (SELECT FROM public.wo_payment_installments i JOIN t_quota USING (installment_id))
     OR EXISTS (SELECT FROM public.wo_payment_installments i JOIN t_wo USING (wo_id))
     OR EXISTS (SELECT FROM public.wo_payment_plan p JOIN t_wo USING (wo_id))
     OR EXISTS (SELECT FROM public.work_orders w JOIN t_wo USING (wo_id))
     OR (SELECT md5(coalesce(string_agg(to_jsonb(i)::text, '' ORDER BY installment_id), ''))
         FROM public.wo_payment_installments i) IS DISTINCT FROM hashes ->> 'outside_installments'
     OR (SELECT md5(coalesce(string_agg(to_jsonb(p)::text, '' ORDER BY plan_id), ''))
         FROM public.wo_payment_plan p) IS DISTINCT FROM hashes ->> 'outside_plans' THEN
    RAISE EXCEPTION 'JAUREGUI: cascada de OT, planes o cuotas fuera de lo aprobado en D-25';
  END IF;

  -- 8. Check residual staff references with the actual post-cascade data.
  FOR fk IN
    SELECT c.conrelid::regclass AS rel, c.conname, a.attname
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'public.staff'::regclass AND c.confdeltype IN ('a', 'r')
  LOOP
    -- A request on a period owned by t_drop is covered by that period's cascade.
    EXECUTE format('SELECT EXISTS (SELECT FROM %s WHERE %I IN (SELECT staff_id FROM t_drop)%s)',
      fk.rel, fk.attname,
      CASE WHEN fk.rel = 'public.timesheet_reversal_requests'::regclass
           THEN ' AND period_id NOT IN (SELECT period_id FROM t_drop_period)' ELSE '' END)
      INTO found_reference;
    IF found_reference THEN
      RAISE EXCEPTION 'JAUREGUI: referencia restante a staff: %.% (%)', fk.rel, fk.attname, fk.conname;
    END IF;
  END LOOP;

  -- 9–10. Move the retained staff in one step so the practice/category FK stays valid.
  UPDATE public.staff s SET society_id = pelaez, practica_id = audit_practice, category_id = k.category_id
  FROM t_keep k WHERE s.staff_id = k.staff_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> (metric ->> 'keep_staff')::bigint THEN
    RAISE EXCEPTION 'JAUREGUI: cantidad de fichas movidas inesperada: %', n;
  END IF;

  DELETE FROM public.staff WHERE staff_id IN (SELECT staff_id FROM t_drop);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> (metric ->> 'drop_staff')::bigint THEN
    RAISE EXCEPTION 'JAUREGUI: cantidad de fichas borradas inesperada: %', n;
  END IF;

  -- 11–12. Record one audit row per account and remove roles before Auth.
  INSERT INTO public.user_lifecycle_audit_log (actor_user_id, target_user_id, action, reason, metadata)
  SELECT actor, auth_id, 'account_deleted_jauregui', 'baja Jauregui 26/11/2026',
         jsonb_build_object('sha12', csv_sha12) FROM t_auth;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> (metric ->> 'drop_staff')::bigint THEN
    RAISE EXCEPTION 'JAUREGUI: auditoría de cuentas incompleta: %', n;
  END IF;
  WITH deleted AS (
    DELETE FROM public.user_roles WHERE user_id IN (SELECT auth_id FROM t_auth) RETURNING user_id
  )
  SELECT count(DISTINCT user_id) INTO n FROM deleted;
  IF n <> (metric ->> 'drop_staff')::bigint THEN
    RAISE EXCEPTION 'JAUREGUI: no se retiraron los roles de todas las cuentas: %', n;
  END IF;
  DELETE FROM auth.users WHERE id IN (SELECT auth_id FROM t_auth);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> (metric ->> 'drop_staff')::bigint THEN
    RAISE EXCEPTION 'JAUREGUI: cantidad de cuentas borradas inesperada: %', n;
  END IF;

  -- 13–14. Recalculate affected retained periods, including those left empty.
  UPDATE public.timesheet_periods p
  SET total_hours = coalesce((SELECT sum(h.hours_logged) FROM public.time_entries h WHERE h.period_id = p.period_id), 0)
  WHERE p.period_id IN (SELECT period_id FROM t_recalc);

  UPDATE public.practicas SET is_active = false WHERE code BETWEEN 2 AND 7 AND is_active;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 6 THEN RAISE EXCEPTION 'JAUREGUI: se esperaban seis prácticas para inactivar, se encontraron %', n; END IF;
  UPDATE public.society SET is_active = false WHERE society_id = jauregui AND is_active;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'JAUREGUI: no se inactivó la sociedad'; END IF;

  -- 15–16. Rearm the triggers and fail if any notification was created.
  ALTER TABLE public.engagements ENABLE TRIGGER tr_notify_engagement;
  ALTER TABLE public.staff_skills ENABLE TRIGGER tr_notify_staff_competency;
  ALTER TABLE public.timer_entries ENABLE TRIGGER trg_prevent_imported_timer_delete;
  ALTER TABLE public.wo_payment_installments ENABLE TRIGGER trg_wo_payment_installments_guard_delete;

  IF (SELECT count(*) FROM jsonb_each_text(target_triggers) t
      JOIN pg_trigger g ON g.tgrelid = t.key::regclass AND g.tgname = t.value AND g.tgenabled = 'O') <> 4 THEN
    RAISE EXCEPTION 'JAUREGUI: triggers no rearmados';
  END IF;
  IF EXISTS (SELECT FROM public.notifications WHERE created_at >= transaction_timestamp())
     OR EXISTS (SELECT FROM public.notification_emails WHERE created_at >= transaction_timestamp()) THEN
    RAISE EXCEPTION 'JAUREGUI: se emitieron avisos durante la baja';
  END IF;

  -- 17. Assert the deletion sets, protected rows and unaffected timesheet baseline.
  IF EXISTS (SELECT FROM public.engagements WHERE society_id = jauregui)
     OR EXISTS (SELECT FROM public.staff WHERE society_id = jauregui OR staff_id IN (SELECT staff_id FROM t_drop))
     OR EXISTS (SELECT FROM auth.users WHERE id IN (SELECT auth_id FROM t_auth))
     OR EXISTS (SELECT FROM public.user_roles WHERE user_id IN (SELECT auth_id FROM t_auth))
     OR EXISTS (SELECT FROM public.timesheet_periods WHERE period_id IN (SELECT period_id FROM t_drop_period))
     OR EXISTS (SELECT FROM public.time_entries
       WHERE engagement_id IN (SELECT engagement_id FROM t_eng) OR staff_id IN (SELECT staff_id FROM t_drop))
     OR EXISTS (SELECT FROM public.timer_entries
       WHERE engagement_id IN (SELECT engagement_id FROM t_eng) OR staff_id IN (SELECT staff_id FROM t_drop))
     OR EXISTS (SELECT FROM public.timesheet_line_approvals
       WHERE engagement_id IN (SELECT engagement_id FROM t_eng) OR period_id IN (SELECT period_id FROM t_drop_period))
     OR EXISTS (SELECT FROM public.activity_worksheets WHERE engagement_id IN (SELECT engagement_id FROM t_eng))
     OR EXISTS (SELECT FROM public.engagement_assignments WHERE engagement_id IN (SELECT engagement_id FROM t_eng))
     OR EXISTS (SELECT FROM public.timesheet_reversal_requests WHERE engagement_id IN (SELECT engagement_id FROM t_eng)
       OR requested_by IN (SELECT staff_id FROM t_drop) OR resolved_by IN (SELECT staff_id FROM t_drop)) THEN
    RAISE EXCEPTION 'JAUREGUI: aún quedan datos de la baja';
  END IF;

  IF EXISTS (
    SELECT FROM t_keep k LEFT JOIN public.staff s USING (staff_id)
    LEFT JOIN auth.users u ON u.id = k.auth_id
    WHERE (s.society_id, s.practica_id, s.category_id, s.auth_user_id)
       IS DISTINCT FROM (pelaez, audit_practice, k.category_id, k.auth_id) OR u.id IS NULL
       OR (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.user_roles r WHERE r.user_id = k.auth_id)
          IS DISTINCT FROM k.roles
  ) THEN
    RAISE EXCEPTION 'JAUREGUI: personal conservado, cuenta o roles no coinciden';
  END IF;

  SELECT coalesce(sum(h.hours_logged) FILTER (WHERE a.approved), 0),
         coalesce(sum(h.hours_logged) FILTER (WHERE NOT a.approved), 0)
  INTO approved_hours, pending_hours
  FROM public.time_entries h JOIN public.engagements e USING (engagement_id)
  CROSS JOIN LATERAL (
    SELECT EXISTS (SELECT FROM public.timesheet_line_approvals a
      WHERE (a.period_id, a.engagement_id, a.activity_id) = (h.period_id, h.engagement_id, h.activity_id)
        AND a.status = 'approved') AS approved
  ) a
  WHERE e.society_id = pelaez;
  IF approved_hours <> (metric ->> 'pelaez_approved')::numeric - (metric ->> 'cross_out_approved')::numeric
     OR pending_hours <> (metric ->> 'pelaez_pending')::numeric - (metric ->> 'cross_out_pending')::numeric THEN
    RAISE EXCEPTION 'JAUREGUI: horas de Pelaez inesperadas (aprobadas %, pendientes %)', approved_hours, pending_hours;
  END IF;

  IF (SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY client_id), '')) FROM public.clients c)
        IS DISTINCT FROM hashes ->> 'clients'
     OR (SELECT md5(coalesce(string_agg(to_jsonb(s)::text, '' ORDER BY taxonomy_id), '')) FROM public.servicios s)
        IS DISTINCT FROM hashes ->> 'services'
     OR (SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY category_id), ''))
         FROM public.categories c WHERE c.practica_id = audit_practice) IS DISTINCT FROM hashes ->> 'audit_categories'
     OR (SELECT md5(coalesce(string_agg(to_jsonb(r)::text, '' ORDER BY id), '')) FROM public.user_roles r
         WHERE role_key IN ('accounting_manager', 'accounting_analyst', 'collections_analyst'))
        IS DISTINCT FROM hashes ->> 'accounting_roles'
     OR (SELECT md5(coalesce(string_agg(to_jsonb(e)::text, '' ORDER BY engagement_id), ''))
         FROM public.engagements e WHERE society_id = pelaez) IS DISTINCT FROM hashes ->> 'pelaez_engagements'
     OR (SELECT md5(coalesce(string_agg(to_jsonb(i)::text, '' ORDER BY installment_id), ''))
         FROM public.wo_payment_installments i) IS DISTINCT FROM hashes ->> 'outside_installments'
     OR (SELECT count(*) FROM public.practicas WHERE code BETWEEN 2 AND 7 AND NOT is_active) <> 6
     OR (SELECT count(*) FROM public.practicas WHERE code IN (0, 1) AND is_active) <> 2
     OR NOT EXISTS (SELECT FROM public.society WHERE society_id = jauregui AND NOT is_active)
     OR NOT EXISTS (SELECT FROM public.society WHERE society_id = pelaez AND is_active) THEN
    RAISE EXCEPTION 'JAUREGUI: datos protegidos o catálogos difieren de lo aprobado';
  END IF;

  -- D-23: accept only identical pre-existing discrepancies outside the recalculated set.
  IF EXISTS (
    SELECT FROM (
      SELECT p.period_id, p.total_hours AS stored, coalesce(sum(h.hours_logged), 0) AS actual
      FROM public.timesheet_periods p LEFT JOIN public.time_entries h USING (period_id)
      GROUP BY p.period_id HAVING p.total_hours IS DISTINCT FROM coalesce(sum(h.hours_logged), 0)
    ) cur  -- no llamarlo "actual": chocaría con la columna del mismo nombre y to_jsonb(actual) devolvería un número, no la fila
    WHERE cur.period_id IN (SELECT period_id FROM t_recalc)
       OR NOT (m -> 'mismatches' @> jsonb_build_array(to_jsonb(cur)))
  ) THEN
    RAISE EXCEPTION 'JAUREGUI: descuadre nuevo o modificado de total_hours';
  END IF;
END $$;

\if :ERROR
  ROLLBACK;
\else
  SET CONSTRAINTS ALL IMMEDIATE;
  \if :ERROR
    ROLLBACK;
  \else
    \if :commit_baja
      COMMIT;
    \else
      ROLLBACK;
    \endif
  \endif
\endif
\else
  DO $$ BEGIN RAISE EXCEPTION 'JAUREGUI: modo de transacción no admitido'; END $$;
  ROLLBACK;
\endif
\else
  ROLLBACK;
\endif
