-- Carril B del barrido de seguridad RLS: que un empleado con sesión solo lea y escriba lo que
-- su rol y su alcance permiten (el Carril A, en cero_05/cero_06, cerró al visitante sin cuenta).
-- Resumen y decisiones: docs/seguridad/registro-seguridad-rls.md. Idempotente: se puede volver a
-- correr sin efectos (CREATE OR REPLACE, ON CONFLICT, DELETE acotado), por eso se aplica primero a
-- mano en Dev 2.0 para probar y después con db push, que la registra en el ledger.
--
-- Las funciones se reemplazan completas: el cuerpo es el de cero_02 sin cambios salvo los bloques
-- marcados "Carril B". CREATE OR REPLACE conserva los GRANT/REVOKE de cero_06, así que el EXECUTE
-- de authenticated (consumidores legítimos) y el REVOKE de anon (A.5) siguen como están.

-- =====================================================================================
-- B1 — Validación del llamador en tres RPC SECURITY DEFINER + permisos (BAR-009/014/015)
-- =====================================================================================

-- ── B1.1 Funciones ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_period                    RECORD;
  v_existing                  RECORD;
  v_max_te_updated            timestamptz;
  v_affected                  integer;
  v_pair_count                integer;
  i                           integer;
  v_eng_id                    uuid;
  v_act_id                    uuid;

  -- Per-engagement approval policy (BUG 0220-61)
  v_skip_approval             boolean;
  v_effective_auto            boolean;
  v_upgraded_to_approved      integer := 0;

  v_preserved_approved        integer := 0;
  v_reset_to_pending          integer := 0;
  v_kept_rejected             integer := 0;
  v_new_pending                integer := 0;
  v_new_auto_approved         integer := 0;
  v_guarded_update_skips      integer := 0;

  -- Min/max validation (BUG 0213-36)
  v_weekly_min                numeric;
  v_weekly_max                numeric;
  v_actual_hours              numeric;

  -- BUG 0306-74: Partial week proration
  v_hire_date                 date;
  v_term_date                 date;
  v_week_start                date;
  v_week_end                  date;
  v_eff_start                 date;
  v_eff_end                   date;
  v_total_workdays            integer;
  v_workable_days             integer;
  v_work_days_setting         integer;

  -- BUG 0526-122: Holiday engagement dynamic approval
  v_holiday_engagement_id     uuid;
  v_staff_city                text;

  -- Carril B (BAR-015): la autoaprobación la decide el servidor, no el llamador.
  v_auto_requested            boolean;
BEGIN
  -- Carril B (BAR-015). Con sesión: solo la hoja propia, y la autoaprobación sale del permiso
  -- timesheet.self_approve (is_auto_approved_category), no de p_is_auto_approved, que se acepta
  -- por compatibilidad de firma y se ignora. Sin sesión (migraciones, service_role, SQL Editor)
  -- se respeta el parámetro. anon, nunca, aunque algún día recupere EXECUTE.
  IF auth.uid() IS NOT NULL THEN
    IF public.get_my_staff_id() IS DISTINCT FROM p_staff_id THEN
      RAISE EXCEPTION 'NOT_OWNER: solo se puede enviar la hoja propia';
    END IF;
    v_auto_requested := public.is_auto_approved_category(p_staff_id);
  ELSIF COALESCE(auth.jwt() ->> 'role', '') = 'anon' THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  ELSE
    v_auto_requested := COALESCE(p_is_auto_approved, false);
  END IF;

  -- 1. VALIDATE: Arrays must be same length and non-empty
  v_pair_count := array_length(p_engagement_ids, 1);
  IF v_pair_count IS NULL OR v_pair_count = 0 THEN
    RAISE EXCEPTION 'EMPTY_ENGAGEMENTS: No valid engagement/activity pairs after sanitization';
  END IF;
  IF COALESCE(array_length(p_activity_ids, 1), 0) <> v_pair_count THEN
    RAISE EXCEPTION 'ARRAY_LENGTH_MISMATCH: p_engagement_ids and p_activity_ids must be the same length';
  END IF;

  -- 2. LOCK: Acquire row-level lock on period
  SELECT period_id, staff_id, submitted_at
  INTO v_period
  FROM timesheet_periods
  WHERE period_id = p_period_id AND staff_id = p_staff_id
  FOR UPDATE;

  IF v_period IS NULL THEN
    RAISE EXCEPTION 'PERIOD_NOT_FOUND: Period % does not exist or does not belong to staff %', p_period_id, p_staff_id;
  END IF;

  -- BUG 0526-122: Resolve the holiday engagement and this staff's office once,
  -- used by the per-pair loop below to override its approval policy.
  SELECT NULLIF(TRIM(setting_value), '')::uuid INTO v_holiday_engagement_id
  FROM global_settings WHERE setting_key = 'HOLIDAY_ENGAGEMENT_ID';

  SELECT city INTO v_staff_city FROM staff WHERE staff_id = p_staff_id;

  -- BUG 0213-36: Enforce weekly min/max (period-scoped)
  SELECT COALESCE(
    (SELECT setting_value::numeric FROM global_settings WHERE setting_key = 'WEEKLY_MIN'), 40
  ) INTO v_weekly_min;

  SELECT COALESCE(
    (SELECT setting_value::numeric FROM global_settings WHERE setting_key = 'WEEKLY_MAX'), 40
  ) INTO v_weekly_max;

  -- BUG 0306-74: Prorate weekly limits for partial weeks (hire/termination only)
  -- BUG 0402-XX: Holidays are NOT subtracted — staff must log 8h on holiday engagement
  SELECT s.hire_date, s.termination_date INTO v_hire_date, v_term_date FROM staff s WHERE s.staff_id = p_staff_id;
  SELECT tp.week_start_date INTO v_week_start FROM timesheet_periods tp WHERE tp.period_id = p_period_id;
  SELECT COALESCE((SELECT setting_value::int FROM global_settings WHERE setting_key = 'TS_WORK_DAYS'), 5) INTO v_work_days_setting;
  v_week_end := v_week_start + (v_work_days_setting - 1);

  SELECT COUNT(*) INTO v_total_workdays
  FROM generate_series(v_week_start, v_week_end, '1 day'::interval) d
  WHERE EXTRACT(ISODOW FROM d) <= v_work_days_setting;

  v_eff_start := v_week_start;
  v_eff_end   := v_week_end;
  IF v_hire_date IS NOT NULL AND v_eff_start < v_hire_date THEN v_eff_start := v_hire_date; END IF;
  IF v_term_date IS NOT NULL AND v_eff_end   > v_term_date THEN v_eff_end   := v_term_date; END IF;

  SELECT COUNT(*) INTO v_workable_days
  FROM generate_series(v_eff_start, v_eff_end, '1 day'::interval) d
  WHERE EXTRACT(ISODOW FROM d) <= v_work_days_setting;

  IF v_total_workdays > 0 AND v_workable_days < v_total_workdays THEN
    v_weekly_min := ROUND(v_weekly_min * v_workable_days::numeric / v_total_workdays::numeric, 1);
    v_weekly_max := ROUND(v_weekly_max * v_workable_days::numeric / v_total_workdays::numeric, 1);
  END IF;

  SELECT COALESCE(SUM(te.hours_logged), 0) INTO v_actual_hours
  FROM time_entries te
  WHERE te.period_id   = p_period_id
    AND te.staff_id    = p_staff_id
    AND te.is_forecast = false;

  IF v_actual_hours < v_weekly_min THEN
    RAISE EXCEPTION 'WEEKLY_MIN_NOT_MET:actual=%,min=%', v_actual_hours, v_weekly_min;
  END IF;

  IF v_actual_hours > v_weekly_max THEN
    RAISE EXCEPTION 'WEEKLY_MAX_EXCEEDED:actual=%,max=%', v_actual_hours, v_weekly_max;
  END IF;

  -- BUG 0220-63: Reject submission if any entry violates engagement date window
  IF EXISTS (
    SELECT 1
    FROM time_entries te
    JOIN engagements e ON te.engagement_id = e.engagement_id
    WHERE te.period_id   = p_period_id
      AND te.staff_id    = p_staff_id
      AND te.is_forecast = false
      AND (
        (e.start_date IS NOT NULL AND te.date_worked < e.start_date)
        OR (e.end_date IS NOT NULL AND te.date_worked > e.end_date)
      )
  ) THEN
    RAISE EXCEPTION 'ENGAGEMENT_DATE_RANGE_VIOLATION: Period contains entries outside engagement date range';
  END IF;

  -- 3. UPDATE PERIOD: Set submitted_at
  UPDATE timesheet_periods
  SET submitted_at = now()
  WHERE period_id = p_period_id;

  -- 3b. DELETE orphaned pending/rejected rows for pairs that no longer have entries.
  -- This prevents stale rejected rows (from a changed activity) from keeping
  -- hasRejectedLines=true or blocking isFullyApproved in the frontend.
  -- Approved rows are intentionally excluded: the protect_approved_time_entries trigger
  -- prevents deleting entries on approved lines, so approved rows always have entries.
  DELETE FROM timesheet_line_approvals tla
  WHERE tla.period_id = p_period_id
    AND tla.status IN ('pending', 'rejected')
    AND NOT EXISTS (
      SELECT 1 FROM time_entries te
      WHERE te.period_id     = p_period_id
        AND te.engagement_id = tla.engagement_id
        AND te.activity_id   = tla.activity_id
        AND te.is_forecast   = false
    );

  -- 4-7. Process each (engagement, activity) pair
  FOR i IN 1 .. v_pair_count LOOP
    v_eng_id := p_engagement_ids[i];
    v_act_id := p_activity_ids[i];

    -- Skip NULLs
    IF v_eng_id IS NULL OR v_act_id IS NULL THEN CONTINUE; END IF;

    IF v_holiday_engagement_id IS NOT NULL AND v_eng_id = v_holiday_engagement_id THEN
      -- BUG 0526-122: dynamic per-date validation replaces both approval_required
      -- and p_is_auto_approved for this line — all-or-nothing per line, no bypass.
      SELECT NOT EXISTS (
        SELECT 1
        FROM time_entries te
        WHERE te.period_id     = p_period_id
          AND te.engagement_id = v_eng_id
          AND te.activity_id   = v_act_id
          AND te.is_forecast   = false
          AND NOT EXISTS (
            SELECT 1 FROM holidays h
            WHERE h.holiday_date = te.date_worked
              AND (
                h.oficina = 0
                OR (h.oficina = 1 AND v_staff_city = 'La Paz')
                OR (h.oficina = 2 AND v_staff_city = 'Santa Cruz')
              )
          )
      )
      INTO v_effective_auto;
    ELSE
      -- BUG 0220-61: Fetch per-engagement approval policy (fail-safe default true)
      SELECT NOT COALESCE(e.approval_required, true)
      INTO v_skip_approval
      FROM engagements e WHERE e.engagement_id = v_eng_id;

      v_effective_auto := v_auto_requested OR COALESCE(v_skip_approval, false);
    END IF;

    -- 4. Fetch existing line approval for this (period, engagement, activity)
    SELECT approval_id, status, updated_at, corrected_at
    INTO v_existing
    FROM timesheet_line_approvals
    WHERE period_id     = p_period_id
      AND engagement_id = v_eng_id
      AND activity_id   = v_act_id;

    IF FOUND THEN
      -- b. Approved: SKIP
      IF v_existing.status = 'approved' THEN
        v_preserved_approved := v_preserved_approved + 1;
        CONTINUE;
      END IF;

      -- c. Pending: upgrade if effective auto-approve, otherwise skip
      IF v_existing.status = 'pending' THEN
        IF v_effective_auto THEN
          UPDATE timesheet_line_approvals
          SET status      = 'approved',
              approved_by = p_staff_id,
              approved_at = now()
          WHERE period_id     = p_period_id
            AND engagement_id = v_eng_id
            AND activity_id   = v_act_id
            AND status        = 'pending';
          GET DIAGNOSTICS v_affected = ROW_COUNT;
          IF v_affected > 0 THEN
            v_upgraded_to_approved := v_upgraded_to_approved + 1;
          ELSE
            v_guarded_update_skips := v_guarded_update_skips + 1;
          END IF;
        END IF;
        CONTINUE;
      END IF;

      -- d. Rejected: auto-upgrade if effective auto, else check modified-since-rejection
      IF v_existing.status = 'rejected' THEN
        IF v_effective_auto THEN
          UPDATE timesheet_line_approvals
          SET status       = 'approved',
              approved_by  = p_staff_id,
              approved_at  = now(),
              review_notes = NULL
          WHERE period_id     = p_period_id
            AND engagement_id = v_eng_id
            AND activity_id   = v_act_id
            AND status        = 'rejected';
          GET DIAGNOSTICS v_affected = ROW_COUNT;
          IF v_affected > 0 THEN
            v_upgraded_to_approved := v_upgraded_to_approved + 1;
          ELSE
            v_guarded_update_skips := v_guarded_update_skips + 1;
          END IF;
        ELSE
          SELECT MAX(te.updated_at)
          INTO v_max_te_updated
          FROM time_entries te
          WHERE te.period_id     = p_period_id
            AND te.engagement_id = v_eng_id
            AND te.activity_id   = v_act_id
            AND te.is_forecast   = false;

          -- Corregida = alguna celda cambió después del rechazo, o se borró una celda mientras
          -- estaba rechazada (corrected_at, tla_mark_corrected_on_entry_delete): la celda
          -- borrada ya no aporta su updated_at.
          IF v_existing.corrected_at IS NOT NULL
             OR (v_max_te_updated IS NOT NULL AND v_max_te_updated > v_existing.updated_at) THEN
            v_affected := 0;
            UPDATE timesheet_line_approvals
            SET status       = 'pending',
                approved_by  = NULL,
                approved_at  = NULL,
                review_notes = NULL
            WHERE period_id     = p_period_id
              AND engagement_id = v_eng_id
              AND activity_id   = v_act_id
              AND status        = 'rejected';

            GET DIAGNOSTICS v_affected = ROW_COUNT;

            IF v_affected = 0 THEN
              v_guarded_update_skips := v_guarded_update_skips + 1;
              v_preserved_approved   := v_preserved_approved + 1;
            ELSE
              v_reset_to_pending := v_reset_to_pending + 1;
            END IF;
          ELSE
            v_kept_rejected := v_kept_rejected + 1;
          END IF;
        END IF;

        CONTINUE;
      END IF;
    ELSE
      -- e. No existing row: INSERT
      IF v_effective_auto THEN
        INSERT INTO timesheet_line_approvals
          (period_id, engagement_id, activity_id, status, approved_by, approved_at)
        VALUES
          (p_period_id, v_eng_id, v_act_id, 'approved', p_staff_id, now());
        v_new_auto_approved := v_new_auto_approved + 1;
      ELSE
        INSERT INTO timesheet_line_approvals
          (period_id, engagement_id, activity_id, status)
        VALUES
          (p_period_id, v_eng_id, v_act_id, 'pending');
        v_new_pending := v_new_pending + 1;
      END IF;
    END IF;
  END LOOP;

  -- 7. Return summary
  RETURN jsonb_build_object(
    'period_id',              p_period_id,
    'preserved_approved',     v_preserved_approved,
    'reset_to_pending',       v_reset_to_pending,
    'kept_rejected',          v_kept_rejected,
    'new_pending',            v_new_pending,
    'new_auto_approved',      v_new_auto_approved,
    'guarded_update_skips',   v_guarded_update_skips,
    'upgraded_to_approved',   v_upgraded_to_approved
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_worksheet_to_wo_budget(p_worksheet_id uuid, p_wo_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_wo RECORD;
    v_ws_engagement uuid;
BEGIN
    -- Get work order details for rate calculation.
    -- 1113-233: FOR UPDATE serializa contra un envío/aprobación concurrente, así el guard de
    -- estado de más abajo lee el estado confirmado y no uno que cambia antes del DELETE.
    SELECT wo_id, engagement_id, currency, season_mode, approval_status INTO v_wo
    FROM work_orders
    WHERE wo_id = p_wo_id
    FOR UPDATE;

    IF v_wo IS NULL THEN
        RAISE EXCEPTION 'Work order not found: %', p_wo_id;
    END IF;

    -- Carril B (BAR-009). La hoja y la OT tienen que ser del mismo encargo, para todo llamador:
    -- sin esto, una hoja de otro encargo reescribía el presupuesto de cualquier OT.
    SELECT engagement_id INTO v_ws_engagement
    FROM activity_worksheets
    WHERE id = p_worksheet_id;

    IF v_ws_engagement IS NULL THEN
        RAISE EXCEPTION 'Worksheet not found: %', p_worksheet_id;
    END IF;

    IF v_ws_engagement IS DISTINCT FROM v_wo.engagement_id THEN
        RAISE EXCEPTION 'WORKSHEET_WO_ENGAGEMENT_MISMATCH';
    END IF;

    -- Con sesión: admin, o work_order.create / work_order.update con su alcance (con
    -- assigned_engagements, gerente del encargo; mismo criterio que wo_create_by_permission).
    -- 1028-213 (D-42, H-2): antes bastaba is_assigned_to_engagement (socio, gerente, SQR o
    -- encargado); ahora solo el gerente del encargo (o admin).
    -- Sin sesión (migraciones como 0825-183, service_role): permitido. anon, nunca.
    -- 1110-220 (plan_v3): en no-Cliente solo escriben TH, admin y el Socio (can_write_administrative_work).
    -- Hoy la matriz es solo de Cliente, así que es defensa en profundidad.
    IF auth.uid() IS NOT NULL THEN
        IF NOT public.can_write_administrative_work(v_wo.engagement_id) THEN
            RAISE EXCEPTION 'NOT_AUTHORIZED';
        END IF;
        IF NOT (
            public.is_admin()
            OR (public.has_permission('work_order.update')
                AND (public.permission_scope('work_order.update') IS DISTINCT FROM 'assigned_engagements'
                     OR EXISTS (SELECT 1 FROM public.engagements e
                          WHERE e.engagement_id = v_wo.engagement_id
                            AND e.manager_id = public.get_my_staff_id())))
            OR (public.has_permission('work_order.create')
                AND (public.permission_scope('work_order.create') IS DISTINCT FROM 'assigned_engagements'
                     OR EXISTS (SELECT 1 FROM public.engagements e
                          WHERE e.engagement_id = v_wo.engagement_id
                            AND e.manager_id = public.get_my_staff_id())))
        ) THEN
            RAISE EXCEPTION 'NOT_AUTHORIZED';
        END IF;
    ELSIF COALESCE(auth.jwt() ->> 'role', '') = 'anon' THEN
        RAISE EXCEPTION 'NOT_AUTHORIZED';
    END IF;

    -- 1113-233: el presupuesto solo se reemplaza con la OT en Draft, para todo llamador (admin,
    -- gerente, sin sesión). Espejo de isLocked en WorkOrderEdit, que deshabilita Resincronizar en
    -- Pending_Approval/Approved/Rejected; sin esto una llamada directa a la RPC lo rodeaba. La
    -- sincronización inicial no cambia: useCreateWorkOrderFromWorksheet inserta la OT en Draft.
    -- Va después de la autorización para no revelarle el estado a quien no puede sincronizar.
    IF v_wo.approval_status IS DISTINCT FROM 'Draft' THEN
        RAISE EXCEPTION 'WORK_ORDER_NOT_DRAFT'
          USING DETAIL = format('wo_id=%s status=%s', p_wo_id, v_wo.approval_status);
    END IF;

    -- Link worksheet to work order
    UPDATE activity_worksheets
    SET wo_id = p_wo_id, updated_at = now()
    WHERE id = p_worksheet_id;

    -- Delete existing budget lines for this work order
    DELETE FROM wo_budget_lines WHERE wo_id = p_wo_id;

    -- Insert aggregated budget lines from worksheet cells
    INSERT INTO wo_budget_lines (wo_id, category_id, budgeted_hours, standard_rate)
    SELECT
        p_wo_id,
        awc.category_id,
        SUM(awc.budget_hours),
        -- Calculate rate based on currency and season
        CASE
            WHEN v_wo.currency = 'USD' AND v_wo.season_mode = 'High' THEN c.rate_high_usd
            WHEN v_wo.currency = 'USD' AND v_wo.season_mode = 'Low' THEN c.rate_low_usd
            WHEN v_wo.currency = 'BOB' AND v_wo.season_mode = 'High' THEN c.rate_high_bob
            ELSE c.rate_low_bob
        END
    FROM activity_worksheet_cells awc
    JOIN categories c ON c.category_id = awc.category_id
    WHERE awc.worksheet_id = p_worksheet_id
      AND awc.budget_hours > 0
    GROUP BY awc.category_id, c.rate_high_usd, c.rate_low_usd, c.rate_high_bob, c.rate_low_bob;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_timesheet_minmax_settings(p_daily_min numeric, p_daily_max numeric, p_weekly_min numeric, p_weekly_max numeric, p_work_days integer DEFAULT 5) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Carril B (BAR-014): solo quien tiene global_settings.update (hoy, admin), la misma regla que la
  -- política de escritura de global_settings; sin esto la función la rodeaba como dueño. Sin sesión
  -- (migraciones, service_role): permitido. anon, nunca.
  IF auth.uid() IS NOT NULL THEN
    IF NOT public.has_permission('global_settings.update') THEN
      RAISE EXCEPTION 'NOT_AUTHORIZED';
    END IF;
  ELSIF COALESCE(auth.jwt() ->> 'role', '') = 'anon' THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;

  IF p_daily_min > p_daily_max THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'DAILY_MIN_EXCEEDS_MAX');
  END IF;

  IF p_weekly_min > p_weekly_max THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'WEEKLY_MIN_EXCEEDS_MAX');
  END IF;

  IF p_weekly_min > p_daily_max * p_work_days THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'WEEKLY_MIN_EXCEEDS_DAILY_MAX');
  END IF;

  IF p_weekly_max < p_daily_min * p_work_days THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'WEEKLY_MAX_BELOW_DAILY_MIN');
  END IF;

  UPDATE global_settings SET setting_value = p_daily_min::text, updated_at = now()
  WHERE setting_key = 'DAILY_MIN';
  UPDATE global_settings SET setting_value = p_daily_max::text, updated_at = now()
  WHERE setting_key = 'DAILY_MAX';
  UPDATE global_settings SET setting_value = p_weekly_min::text, updated_at = now()
  WHERE setting_key = 'WEEKLY_MIN';
  UPDATE global_settings SET setting_value = p_weekly_max::text, updated_at = now()
  WHERE setting_key = 'WEEKLY_MAX';

  RETURN jsonb_build_object('success', true);
END;
$$;

-- ── B1.2 Permisos ─────────────────────────────────────────────────────────────────────────
-- En la matriz solo cambian risk_partner y risk_supervisor (decisión del operador, 09/10/2026),
-- más el permiso nuevo timesheet.self_approve. Ningún otro rol gana ni pierde permisos.
-- 1028-213: además los permisos nuevos work_order.risk.read y work_order.risk.emergency_sign
-- (módulo /risks), y risk_supervisor deja de leer OT.

-- timesheet.self_approve: lo consulta is_auto_approved_category() pero no existía en el catálogo,
-- así que tras un reset nadie se autoaprobaba por la app.
INSERT INTO public.authorization_permissions (permission_key, module_key, action_key, label_key, display_order)
VALUES ('timesheet.self_approve', 'timesheet', 'self_approve', 'authz.perm.timesheet.self_approve', 90)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.authorization_role_permissions (role_key, permission_key, scope_key) VALUES
  -- Se autoaprueban al enviar su hoja; el resto pasa por Aprobaciones, gerentes incluidos.
  ('admin',          'timesheet.self_approve', 'own'),
  ('senior_partner', 'timesheet.self_approve', 'own'),
  ('director',       'timesheet.self_approve', 'own'),
  ('partner',        'timesheet.self_approve', 'own'),
  ('risk_partner',   'timesheet.self_approve', 'own'),
  -- risk_partner: los permisos de partner que le faltaban. 1028-213 (D-25): lee las OT solo de los
  -- encargos donde es socio (assigned_engagements); revisa Riesgos de todas las OT desde /risks
  -- (work_order.risk.read). Envía OT, aprueba plan de pagos y crea clientes solo donde es socio
  -- del encargo.
  ('risk_partner',   'activity_code.read',              'none'),
  ('risk_partner',   'work_order.read',                 'assigned_engagements'),
  ('risk_partner',   'work_order.submit',               'assigned_engagements'),
  ('risk_partner',   'work_order.payment_plan.approve', 'assigned_engagements'),
  ('risk_partner',   'client.create',                   'assigned_clients'),
  -- risk_supervisor: 1028-213 (D-24) pierde work_order.read: ve solo /risks (work_order.risk.read).
  -- engagement.read para que otras pantallas sigan mostrando el encargo cuando engagements tenga RLS (B3).
  ('risk_supervisor', 'engagement.read',                'department')
ON CONFLICT (role_key, permission_key) DO UPDATE SET scope_key = EXCLUDED.scope_key;

-- 1028-213 (D-07, D-38, H-6): permisos del módulo /risks. Los lee has_permission() dentro de las
-- funciones list_risk_work_orders / get_risk_work_order (lectura) y approve_wo_emergency_partner
-- (firma del paso 2 de emergencia: risk_partner y admin, no risk_supervisor).
INSERT INTO public.authorization_permissions (permission_key, module_key, action_key, label_key, display_order)
VALUES
  ('work_order.risk.read',           'work_order', 'risk.read',           'authz.perm.work_order.risk.read',           91),
  ('work_order.risk.emergency_sign', 'work_order', 'risk.emergency_sign', 'authz.perm.work_order.risk.emergency_sign', 92)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.authorization_role_permissions (role_key, permission_key, scope_key) VALUES
  ('admin',           'work_order.risk.read',           'firm'),
  ('risk_partner',    'work_order.risk.read',           'department'),
  ('risk_supervisor', 'work_order.risk.read',           'department'),
  ('admin',           'work_order.risk.emergency_sign', 'firm'),
  ('risk_partner',    'work_order.risk.emergency_sign', 'department')
ON CONFLICT (role_key, permission_key) DO UPDATE SET scope_key = EXCLUDED.scope_key;

-- risk_partner deja de crear y editar hojas, igual que partner.
DELETE FROM public.authorization_role_permissions
WHERE role_key = 'risk_partner'
  AND permission_key IN ('worksheet.create', 'worksheet.update');
