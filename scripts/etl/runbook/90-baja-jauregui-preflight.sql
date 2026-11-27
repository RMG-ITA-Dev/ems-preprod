-- Standalone preflight, also included by the write transaction after taking its locks.
-- Its sole stdout result under psql -qAt is the JSON manifest. Errors go to stderr.
\if :{?jau_in_transaction}
\else
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\endif
SET LOCAL search_path = pg_catalog, pg_temp, public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle TO 'ISO, YMD';

\if :{?jau_expected}
\else
  \set jau_expected '{"engagements":148,"client_engagements":84,"other_engagements":64,"pelaez_engagements":114,"pelaez_managed_by_keep":28,"drop_staff":33,"keep_staff":8,"staff_hours":15901,"cross_rows":12,"cross_in":10,"cross_out":2,"cross_in_approved":63,"cross_in_pending":8,"cross_out_approved":8,"cross_out_pending":0,"clients":269,"services":29,"pending_installments":216,"invoiced_installments":27}'
\endif
-- Las horas de Pelaez (pelaez_approved, pelaez_pending) no son precondición fija: se miden y quedan en el manifiesto, y la
-- transacción de la baja las compara contra el estado vivo. Un destino con otra fotografía de datos (p. ej. Test) pasa las
-- diferencias medidas de Jauregui en jau_expected_override (vacío por defecto).
\if :{?jau_expected_override}
\else
  \set jau_expected_override '{}'
\endif

SELECT set_config('ems.jau_del', :'jau_del', true) AS input_drop,
       set_config('ems.jau_keep', :'jau_keep', true) AS input_keep,
       set_config('ems.jau_cat', :'jau_cat', true) AS input_categories,
       set_config('ems.jau_actor', :'jau_actor', true) AS input_actor,
       set_config('ems.jau_no_hours', :'jau_no_hours', true) AS input_exception,
       set_config('ems.jau_cross', :'jau_cross', true) AS input_cross,
       set_config('ems.jau_expected', ((:'jau_expected')::jsonb || (:'jau_expected_override')::jsonb)::text, true) AS input_expected
\gset

DO $$
BEGIN
  IF current_user <> 'postgres' OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'JAUREGUI: se requiere una sesión postgres sin claims';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.'
  ) THEN
    RAISE EXCEPTION 'JAUREGUI: falta la sociedad canónica';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.engagements e JOIN public.society s USING (society_id)
    WHERE s.name = 'Ruizmier Jauregui S.R.L.'
  ) THEN
    IF EXISTS (
      SELECT FROM public.society s WHERE s.name = 'Ruizmier Jauregui S.R.L.'
      AND NOT s.is_active AND NOT EXISTS (SELECT FROM public.staff st WHERE st.society_id = s.society_id)
    ) AND (SELECT count(*) FROM public.practicas WHERE code BETWEEN 2 AND 7 AND NOT is_active) = 6 THEN
      RAISE EXCEPTION 'JAUREGUI: ya aplicado';
    END IF;
    RAISE EXCEPTION 'JAUREGUI: cero encargos con estado mixto, revisar antes de continuar';
  END IF;
END $$;

\if :ERROR
  \set jau_preflight_ok false
\else
WITH
soc AS (
  SELECT (SELECT society_id FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.' AND is_active) AS jau,
         (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.' AND is_active) AS pelaez,
         (SELECT practica_id FROM public.practicas WHERE code = 1 AND abbreviation = 'AUD' AND is_active) AS audit
),
j_eng AS (
  SELECT e.* FROM public.engagements e, soc WHERE e.society_id = soc.jau
),
p_eng AS (
  SELECT e.* FROM public.engagements e, soc WHERE e.society_id = soc.pelaez
),
j_staff AS (
  SELECT s.* FROM public.staff s, soc WHERE s.society_id = soc.jau
),
d AS (
  SELECT s.* FROM j_staff s
  WHERE lower(s.short_name) IN (SELECT jsonb_array_elements_text(current_setting('ems.jau_del')::jsonb))
),
k AS (
  SELECT s.*, c.category_id AS target_category
  FROM j_staff s CROSS JOIN soc
  LEFT JOIN public.categories c ON c.practica_id = soc.audit
    AND c.category_name = current_setting('ems.jau_cat')::jsonb ->> lower(s.short_name)
  WHERE lower(s.short_name) IN (SELECT jsonb_array_elements_text(current_setting('ems.jau_keep')::jsonb))
),
j_wo AS (
  SELECT w.* FROM public.work_orders w JOIN j_eng e USING (engagement_id)
),
j_plan AS (
  SELECT p.* FROM public.wo_payment_plan p JOIN j_wo w USING (wo_id)
),
drop_periods AS (
  SELECT p.period_id FROM public.timesheet_periods p JOIN d USING (staff_id)
),
quota AS (
  SELECT i.*, (w.wo_id IS NOT NULL) AS targeted
  FROM public.wo_payment_installments i LEFT JOIN j_wo w USING (wo_id)
),
hours AS (
  SELECT h.*,
    EXISTS (SELECT FROM public.timesheet_line_approvals a
      WHERE (a.period_id, a.engagement_id, a.activity_id) = (h.period_id, h.engagement_id, h.activity_id)
        AND a.status = 'approved') AS approved,
    h.engagement_id IN (SELECT engagement_id FROM j_eng) AS on_jauregui,
    h.engagement_id IN (SELECT engagement_id FROM p_eng) AS on_pelaez,
    h.staff_id IN (SELECT staff_id FROM j_staff) AS by_jauregui
  FROM public.time_entries h
),
cross_hours AS (
  SELECT * FROM hours WHERE on_jauregui <> by_jauregui
),
recalc AS (
  SELECT DISTINCT p.period_id FROM public.timesheet_periods p JOIN hours h USING (period_id)
  WHERE p.staff_id NOT IN (SELECT staff_id FROM d)
    AND (h.on_jauregui OR h.staff_id IN (SELECT staff_id FROM d))
),
mismatches AS (
  SELECT p.period_id, p.total_hours AS stored, coalesce(sum(h.hours_logged), 0) AS actual
  FROM public.timesheet_periods p LEFT JOIN public.time_entries h USING (period_id)
  WHERE p.staff_id NOT IN (SELECT staff_id FROM d)
  GROUP BY p.period_id HAVING p.total_hours IS DISTINCT FROM coalesce(sum(h.hours_logged), 0)
),
notified_entities AS (
  SELECT id::text FROM (
    SELECT engagement_id AS id FROM j_eng UNION ALL SELECT wo_id FROM j_wo
  ) e
),
accounting_roles AS (
  SELECT * FROM public.user_roles
  WHERE role_key IN ('accounting_manager', 'accounting_analyst', 'collections_analyst')
),
metrics AS (
  SELECT
    (SELECT count(*) FROM j_eng) AS engagements,
    (SELECT count(*) FROM j_eng WHERE funcion = 1) AS client_engagements,
    (SELECT count(*) FROM j_eng WHERE funcion <> 1) AS other_engagements,
    (SELECT count(*) FROM p_eng) AS pelaez_engagements,
    (SELECT count(*) FROM p_eng WHERE manager_id IN (SELECT staff_id FROM k)) AS pelaez_managed_by_keep,
    (SELECT count(*) FROM d) AS drop_staff,
    (SELECT count(*) FROM k) AS keep_staff,
    (SELECT count(DISTINCT lower(short_name)) FROM d) AS unique_drop_names,
    (SELECT count(DISTINCT lower(short_name)) FROM k) AS unique_keep_names,
    (SELECT count(*) FROM hours WHERE by_jauregui) AS staff_hours,
    (SELECT count(*) FROM cross_hours) AS cross_rows,
    (SELECT count(*) FROM cross_hours WHERE on_jauregui) AS cross_in,
    (SELECT count(*) FROM cross_hours WHERE on_pelaez) AS cross_out,
    (SELECT coalesce(sum(hours_logged), 0) FROM cross_hours WHERE on_jauregui AND approved) AS cross_in_approved,
    (SELECT coalesce(sum(hours_logged), 0) FROM cross_hours WHERE on_jauregui AND NOT approved) AS cross_in_pending,
    (SELECT coalesce(sum(hours_logged), 0) FROM cross_hours WHERE on_pelaez AND approved) AS cross_out_approved,
    (SELECT coalesce(sum(hours_logged), 0) FROM cross_hours WHERE on_pelaez AND NOT approved) AS cross_out_pending,
    (SELECT coalesce(sum(hours_logged), 0) FROM hours WHERE on_pelaez AND approved) AS pelaez_approved,
    (SELECT coalesce(sum(hours_logged), 0) FROM hours WHERE on_pelaez AND NOT approved) AS pelaez_pending,
    (SELECT count(*) FROM public.clients) AS clients,
    (SELECT count(*) FROM public.servicios WHERE is_active) AS services,
    (SELECT count(*) FROM quota WHERE targeted AND status = 'Pending') AS pending_installments,
    (SELECT count(*) FROM quota WHERE targeted AND status = 'Invoiced') AS invoiced_installments,
    (SELECT count(*) FROM quota WHERE targeted AND
      (status NOT IN ('Pending', 'Invoiced') OR installment_type IS DISTINCT FROM 'fee')) AS other_installments,
    (SELECT count(*) FROM quota WHERE targeted <> (plan_id IN (SELECT plan_id FROM j_plan))) AS inconsistent_installments,
    (SELECT count(*) FROM public.fund_request_expenses WHERE wo_id IN (SELECT wo_id FROM j_wo)) AS expenses,
    (SELECT count(*) FROM public.fund_request_work_orders WHERE wo_id IN (SELECT wo_id FROM j_wo)) AS funds,
    (SELECT count(*) FROM public.clients c JOIN d ON
      d.staff_id IN (c.activated_by_staff_id, c.deactivated_by_staff_id, c.created_by_staff_id)) AS client_staff_refs,
    (SELECT count(*) FROM public.timesheet_line_approvals a JOIN d ON a.approved_by = d.staff_id
      WHERE a.engagement_id NOT IN (SELECT engagement_id FROM j_eng)) AS approvals_outside,
    (SELECT count(*) FROM public.timer_entries t WHERE t.engagement_id IN (SELECT engagement_id FROM j_eng)
      AND (t.duration_minutes > 480 OR t.ended_at - t.started_at > interval '8 hours')) AS long_timers,
    (SELECT count(*) FROM public.notification_emails m WHERE m.status = 'pending'
      AND m.recipient_staff_id NOT IN (SELECT staff_id FROM d)
      AND EXISTS (SELECT FROM notified_entities e WHERE m.entity_id = e.id
        OR m.payload ->> 'engagement_id' = e.id OR m.payload ->> 'wo_id' = e.id
        OR m.payload ->> 'work_order_id' = e.id)) AS pending_mail,
    (SELECT count(*) FROM j_eng WHERE contract_file_path IS NOT NULL) AS contracts,
    (SELECT count(*) FROM public.portfolio_events p JOIN j_eng e USING (engagement_id)) AS portfolio_events,
    (SELECT count(*) FROM public.timer_entries t WHERE t.is_imported
      AND (t.engagement_id IN (SELECT engagement_id FROM j_eng) OR t.staff_id IN (SELECT staff_id FROM d))) AS imported_timers,
    (SELECT count(*) FROM public.notifications n WHERE n.recipient_staff_id NOT IN (SELECT staff_id FROM d)
      AND EXISTS (SELECT FROM notified_entities e WHERE n.entity_id = e.id
        OR n.payload ->> 'engagement_id' = e.id OR n.payload ->> 'wo_id' = e.id
        OR n.payload ->> 'work_order_id' = e.id)) AS app_notifications
)
SELECT jsonb_build_object(
  'scope', to_jsonb(soc), 'metrics', to_jsonb(metrics),
  'engagement_ids', coalesce((SELECT jsonb_agg(engagement_id ORDER BY engagement_id) FROM j_eng), '[]'),
  'wo_ids', coalesce((SELECT jsonb_agg(wo_id ORDER BY wo_id) FROM j_wo), '[]'),
  'plan_ids', coalesce((SELECT jsonb_agg(plan_id ORDER BY plan_id) FROM j_plan), '[]'),
  'installment_ids', coalesce((SELECT jsonb_agg(installment_id ORDER BY installment_id) FROM quota WHERE targeted), '[]'),
  'drop', coalesce((SELECT jsonb_agg(jsonb_build_object('staff_id', staff_id, 'auth_id', auth_user_id)
    ORDER BY staff_id) FROM d), '[]'),
  'keep', coalesce((SELECT jsonb_agg(jsonb_build_object('staff_id', k.staff_id, 'auth_id', k.auth_user_id,
    'category_id', k.target_category, 'roles', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id)
      FROM public.user_roles r WHERE r.user_id = k.auth_user_id))
    ORDER BY k.staff_id) FROM k), '[]'),
  'actor', (SELECT auth_user_id FROM k WHERE lower(short_name) = current_setting('ems.jau_actor')),
  'cross_hours', coalesce((SELECT jsonb_agg(to_jsonb(h) - 'description' ORDER BY h.time_id) FROM cross_hours h), '[]'),
  'recalc_ids', coalesce((SELECT jsonb_agg(period_id ORDER BY period_id) FROM recalc), '[]'),
  'mismatches', coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY period_id) FROM mismatches m), '[]'),
  'hashes', jsonb_build_object(
    'clients', (SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY client_id), '')) FROM public.clients c),
    'services', (SELECT md5(coalesce(string_agg(to_jsonb(s)::text, '' ORDER BY taxonomy_id), '')) FROM public.servicios s),
    'audit_categories', (SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY category_id), ''))
      FROM public.categories c WHERE c.practica_id = soc.audit),
    'accounting_roles', (SELECT md5(coalesce(string_agg(to_jsonb(r)::text, '' ORDER BY id), '')) FROM accounting_roles r),
    'pelaez_engagements', (SELECT md5(coalesce(string_agg(to_jsonb(e)::text, '' ORDER BY engagement_id), '')) FROM p_eng e),
    'outside_installments', (SELECT md5(coalesce(string_agg((to_jsonb(i) - 'targeted')::text, '' ORDER BY installment_id), ''))
      FROM quota i WHERE NOT targeted),
    'outside_plans', (SELECT md5(coalesce(string_agg(to_jsonb(p)::text, '' ORDER BY plan_id), ''))
      FROM public.wo_payment_plan p WHERE wo_id NOT IN (SELECT wo_id FROM j_wo)),
    'target_engagements', (SELECT md5(coalesce(string_agg(to_jsonb(e)::text, '' ORDER BY engagement_id), '')) FROM j_eng e),
    'target_staff', (SELECT md5(coalesce(string_agg(to_jsonb(s)::text, '' ORDER BY staff_id), '')) FROM j_staff s),
    'target_hours', (SELECT md5(coalesce(string_agg(to_jsonb(h)::text, '' ORDER BY time_id), '')) FROM hours h
      WHERE on_jauregui OR by_jauregui),
    'target_timers', (SELECT md5(coalesce(string_agg(to_jsonb(t)::text, '' ORDER BY timer_id), ''))
      FROM public.timer_entries t
      WHERE t.engagement_id IN (SELECT engagement_id FROM j_eng) OR t.staff_id IN (SELECT staff_id FROM d)),
    'target_approvals', (SELECT md5(coalesce(string_agg(to_jsonb(a)::text, '' ORDER BY approval_id), ''))
      FROM public.timesheet_line_approvals a
      WHERE a.engagement_id IN (SELECT engagement_id FROM j_eng) OR a.period_id IN (SELECT period_id FROM drop_periods)),
    'target_orders', (SELECT md5(coalesce(string_agg(to_jsonb(w)::text, '' ORDER BY wo_id), '')) FROM j_wo w),
    'target_plans', (SELECT md5(coalesce(string_agg(to_jsonb(p)::text, '' ORDER BY plan_id), '')) FROM j_plan p),
    'target_installments', (SELECT md5(coalesce(string_agg(to_jsonb(i)::text, '' ORDER BY installment_id), ''))
      FROM quota i WHERE targeted)
  )
) AS jau_manifest
FROM soc, metrics
\gset

SELECT set_config('ems.jau_manifest', :'jau_manifest', true) AS manifest
\gset

DO $$
DECLARE
  m jsonb := current_setting('ems.jau_manifest')::jsonb;
  expected jsonb := current_setting('ems.jau_expected')::jsonb;
  approved_cross jsonb := current_setting('ems.jau_cross')::jsonb;
  bad jsonb;
  drop_ids uuid[] := ARRAY(SELECT (item ->> 'staff_id')::uuid FROM jsonb_array_elements(m -> 'drop') item);
  eng_ids uuid[] := ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(m -> 'engagement_ids'));
  wo_ids uuid[] := ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(m -> 'wo_ids'));
  fk record;
  predicate text;
  found_reference boolean;
BEGIN
  SELECT jsonb_object_agg(k, jsonb_build_object('esperado', v, 'actual', m -> 'metrics' -> k)) INTO bad
  FROM jsonb_each(expected) AS e(k, v) WHERE m -> 'metrics' -> k IS DISTINCT FROM v;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'JAUREGUI: cifras esperadas no coinciden: %', bad;
  END IF;

  IF NOT (m -> 'metrics' @> '{"other_installments":0,"inconsistent_installments":0,"expenses":0,"funds":0,"client_staff_refs":0,"approvals_outside":0,"long_timers":0,"pending_mail":0}') THEN
    RAISE EXCEPTION 'JAUREGUI: preflight bloqueado por cuotas fuera de alcance, fondos, gastos, referencias, timers o correos: %', m -> 'metrics';
  END IF;
  IF EXISTS (SELECT FROM jsonb_each(m -> 'scope') WHERE value = 'null')
     OR m ->> 'actor' IS NULL
     OR (SELECT count(*) FROM public.practicas WHERE code BETWEEN 0 AND 7 AND is_active) <> 8 THEN
    RAISE EXCEPTION 'JAUREGUI: sociedad, prácticas o cuenta del operador no coinciden con el estado previo';
  END IF;
  IF jsonb_array_length(m -> 'drop') <> jsonb_array_length(current_setting('ems.jau_del')::jsonb)
     OR (m -> 'metrics' ->> 'unique_drop_names')::integer <> jsonb_array_length(m -> 'drop')
     OR jsonb_array_length(m -> 'keep') <> jsonb_array_length(current_setting('ems.jau_keep')::jsonb)
     OR (m -> 'metrics' ->> 'unique_keep_names')::integer <> jsonb_array_length(m -> 'keep')
     OR (SELECT count(*) FROM public.staff WHERE society_id = (m -> 'scope' ->> 'jau')::uuid)
          <> jsonb_array_length(m -> 'drop') + jsonb_array_length(m -> 'keep')
     OR EXISTS (SELECT FROM jsonb_array_elements(m -> 'keep') k WHERE (k ->> 'staff_id')::uuid = ANY(drop_ids))
     OR EXISTS (SELECT FROM jsonb_array_elements(m -> 'keep') k WHERE k ->> 'category_id' IS NULL)
     OR (SELECT count(DISTINCT u.id) FROM jsonb_array_elements((m -> 'drop') || (m -> 'keep')) s
         JOIN auth.users u ON u.id = (s ->> 'auth_id')::uuid)
          <> jsonb_array_length(m -> 'drop') + jsonb_array_length(m -> 'keep')
     OR EXISTS (
       SELECT FROM public.staff s WHERE s.staff_id = ANY(drop_ids)
       AND NOT EXISTS (SELECT FROM public.user_roles r WHERE r.user_id = s.auth_user_id)
     )
     OR EXISTS (
       SELECT FROM public.staff s
       WHERE s.staff_id = ANY(drop_ids) AND
         ((lower(s.short_name) IS DISTINCT FROM current_setting('ems.jau_no_hours')) <>
           EXISTS (SELECT FROM public.time_entries h WHERE h.staff_id = s.staff_id))
     )
     OR EXISTS (
       SELECT FROM public.time_entries h JOIN jsonb_array_elements(m -> 'keep') k
       ON h.staff_id = (k ->> 'staff_id')::uuid
     ) THEN
    RAISE EXCEPTION 'JAUREGUI: lista, cuentas, roles, categorías o clasificación D-6/D-7 no coinciden';
  END IF;

  IF EXISTS (
    SELECT FROM jsonb_array_elements(m -> 'cross_hours') h
    JOIN public.staff s ON s.staff_id = (h ->> 'staff_id')::uuid
    JOIN public.engagements e ON e.engagement_id = (h ->> 'engagement_id')::uuid
    WHERE CASE WHEN (h ->> 'on_jauregui')::boolean
      THEN NOT ((approved_cross -> 'in_staff') ? lower(s.short_name))
      ELSE lower(s.short_name) IS DISTINCT FROM approved_cross ->> 'out_staff'
        OR e.engagement_code IS DISTINCT FROM approved_cross ->> 'out_engagement'
    END
  ) THEN
    RAISE EXCEPTION 'JAUREGUI: personal u OT de horas cruzadas fuera de D-5/D-13';
  END IF;

  -- Check NO ACTION/RESTRICT FKs against the rows that would survive steps 2–7.
  FOR fk IN
    SELECT c.conrelid, c.conrelid::regclass AS rel, c.conname, a.attname,
           c.confkey = ARRAY[pk.attnum] AS single_staff_id
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute pk ON pk.attrelid = c.confrelid AND pk.attname = 'staff_id'
    WHERE c.contype = 'f' AND c.confrelid = 'public.staff'::regclass AND c.confdeltype IN ('a', 'r')
  LOOP
    IF NOT fk.single_staff_id THEN
      RAISE EXCEPTION 'JAUREGUI: FK a staff sin clasificación: %', fk.conname;
    END IF;
    predicate := CASE fk.conrelid
      WHEN 'public.engagements'::regclass THEN 'engagement_id = ANY($2)'
      WHEN 'public.engagement_assignments'::regclass THEN 'engagement_id = ANY($2)'
      WHEN 'public.activity_worksheets'::regclass THEN 'engagement_id = ANY($2)'
      WHEN 'public.work_orders'::regclass THEN 'wo_id = ANY($3)'
      WHEN 'public.time_entries'::regclass THEN 'engagement_id = ANY($2) OR staff_id = ANY($1)'
      WHEN 'public.timer_entries'::regclass THEN 'engagement_id = ANY($2) OR staff_id = ANY($1)'
      WHEN 'public.timesheet_line_approvals'::regclass THEN 'engagement_id = ANY($2) OR period_id IN (SELECT period_id FROM public.timesheet_periods WHERE staff_id = ANY($1))'
      WHEN 'public.timesheet_reversal_requests'::regclass THEN 'engagement_id = ANY($2) OR requested_by = ANY($1) OR resolved_by = ANY($1) OR period_id IN (SELECT period_id FROM public.timesheet_periods WHERE staff_id = ANY($1))'
      ELSE 'false'
    END;
    EXECUTE format('SELECT EXISTS (SELECT FROM %s WHERE %I = ANY($1) AND (%s) IS NOT TRUE)',
      fk.rel, fk.attname, predicate) INTO found_reference USING drop_ids, eng_ids, wo_ids;
    IF found_reference THEN
      RAISE EXCEPTION 'JAUREGUI: referencia a staff fuera de la baja: %.% (%)', fk.rel, fk.attname, fk.conname;
    END IF;
  END LOOP;
END $$;

\if :ERROR
  \set jau_preflight_ok false
\else
  \set jau_preflight_ok true
\endif
\endif

\if :{?jau_in_transaction}
\else
  \if :jau_preflight_ok
    \echo :jau_manifest
  \endif
  ROLLBACK;
\endif
