-- Horas — Senior Partner: el rol `senior_partner` no es obligado a registrar horas y no puede ENVIARLAS.
-- Fuente: bugs/EMS/horas/senior_partner/decisiones.md y plan_v2.md (DS-1, DS-2 y Enmienda 1 del 21/12/2026).
--
-- Enmienda 1: el Senior Partner muestra el sistema desde su cuenta, asi que entra a Hoja de Tiempo y Cronometro y puede cargar
-- BORRADORES como el admin (el admin tiene los mismos permisos y solo le falta timesheet.create). Lo que no puede es ENVIAR, retirar el
-- envio, pedir reversiones de sus semanas ni autoaprobarse: por eso nada de lo propio llega a quedar aprobado ni cuenta como ejecutado.
--
-- Que hace (todo por `role_key = senior_partner`, nunca por el rol heredado `partner`; D-01, INV-02):
--   A. Tres auxiliares: rol_exento_horas_propias(), staff_exento_horas_propias() y notif_tiene_responsabilidad_aprobacion().
--   B. Revoca UN permiso: timesheet.create, el que define la poblacion obligada (seguimiento, Excel, Dashboard personal). Se conservan los
--      demas permisos de horas (como el admin), timesheet.export, timesheet.self_approve (DS-1: sin el, is_auto_approved_category() = false
--      y los gerentes verian y editarian los periodos historicos del Senior Partner), timesheet_approval.read (firm) y
--      dashboard.hours_tracking.read.
--   C. Politica "Staff can create own line approvals": suma "no es senior_partner" (nadie inserta lineas aprobadas a su nombre).
--      Las politicas de periodos NO cambian: la hoja crea el periodo y actualiza total_hours al guardar borradores.
--   D. Guard OWN_HOURS_NOT_ALLOWED (SQLSTATE 42501) en submit_timesheet_safe, unsubmit_timesheet_safe y request_timesheet_reversal
--      (alcances week/line), mas un trigger sobre timesheet_periods que impide marcar un periodo propio como enviado por API directa
--      (submitted_at es actualizable por el rol authenticated) y cambiar la titularidad (staff_id) de un periodo existente (Addendum 1,
--      MF-03: un Senior Partner Aprobador de un periodo ajeno ya enviado podia pasarlo a su nombre). start_timer_entry NO tiene guard.
--   E. can_approve_timesheet_line: el Senior Partner no aprueba la linea de su propio periodo historico.
--   F. Retira 6 concesiones de avisos de horas propias (+ timesheet.reminder.daily, ya inexistente: no-op).
--   G. Agregador de horas por aprobar sin la boleta propia.
--   H. Resumen diario: senior_partner en c_sin_horas, returns sin veredictos de horas propias, felicitacion solo con
--      responsabilidad efectiva de aprobar (DS-2).
--   I. check_pending_hours_before_termination devuelve [] para el Senior Partner.
--
-- Sin DML sobre tablas de negocio (time_entries, timer_entries, timesheet_*, notifications, notification_emails): D-15, INV-05.
-- El unico DML son dos DELETE sobre catalogos (authorization_role_permissions y notification_role_types).
-- Idempotente: CREATE OR REPLACE, DROP POLICY/TRIGGER IF EXISTS + CREATE, DELETE acotado. Cada funcion es la ultima definicion vigente
-- copiada literal; el unico cambio es el bloque marcado "senior_partner". CREATE OR REPLACE conserva la ACL vigente.
-- Nota de politica (docs/operations.md, "Migration policy"): es un archivo nuevo porque las migraciones afectadas (cero_02/05/13,
-- 20260911100100, 20261009120000, 20261209090000, 0923-209) ya estan en ledgers reales; este punto no tiene una migracion propia sin aplicar.

BEGIN;

-- =====================================================================================
-- A. Auxiliares
-- =====================================================================================

-- Fuente unica de "que roles no registran horas propias". Espejo en TS: supabase/functions/_shared/horasPropias.ts.
CREATE OR REPLACE FUNCTION public.rol_exento_horas_propias(p_role_key text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(p_role_key = 'senior_partner', false)
$$;

REVOKE ALL ON FUNCTION public.rol_exento_horas_propias(text) FROM PUBLIC, anon;
-- authenticated: lo evaluan las politicas RLS de escritura propia (seccion C).
GRANT EXECUTE ON FUNCTION public.rol_exento_horas_propias(text) TO authenticated, service_role;

-- ¿La persona p_staff_id tiene hoy un rol exento? Solo lo llaman funciones SECURITY DEFINER: no se expone a authenticated.
CREATE OR REPLACE FUNCTION public.staff_exento_horas_propias(p_staff_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.staff s
      JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
     WHERE s.staff_id = p_staff_id
       AND public.rol_exento_horas_propias(ur.role_key)
  )
$$;

REVOKE ALL ON FUNCTION public.staff_exento_horas_propias(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.staff_exento_horas_propias(uuid) TO service_role;

-- Responsabilidad efectiva de aprobacion (D-10): aprobador de horas en un encargo habilitado que exige aprobacion, o gerente
-- de una solicitud de fondos no terminada y sin borrador (DS-2). Solo la usa la felicitacion del resumen diario.
CREATE OR REPLACE FUNCTION public.notif_tiene_responsabilidad_aprobacion(p_staff_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.engagements e
                  WHERE p_staff_id IN (e.manager_id, e.partner_id)
                    AND (COALESCE(e.funcion, 1) = 1 OR e.approval_required)
                    AND public.is_hours_approver_of(p_staff_id, e.engagement_id)
                    AND public.engagement_allows_hours_or_requests(e.engagement_id))
      OR EXISTS (SELECT 1 FROM public.fund_request_work_orders frw
                   JOIN public.fund_requests fr ON fr.fund_request_id = frw.fund_request_id
                  WHERE frw.manager_staff_id = p_staff_id
                    AND fr.status IN ('pendiente_aprobacion', 'aprobado_gerente', 'observado',
                                      'fondos_entregados', 'en_liquidacion'))
$$;

REVOKE ALL ON FUNCTION public.notif_tiene_responsabilidad_aprobacion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notif_tiene_responsabilidad_aprobacion(uuid) TO service_role;

-- =====================================================================================
-- B. Permiso que define a la poblacion obligada
-- =====================================================================================
-- Es el unico permiso que revoca esta migracion: hours_tracking_overview, el Dashboard personal y el Excel deciden quien debe
-- registrar horas por timesheet.create. Igual que el admin (cero_13), el Senior Partner conserva el resto de los permisos de horas.
DELETE FROM public.authorization_role_permissions
 WHERE role_key = 'senior_partner'
   AND permission_key = 'timesheet.create';

-- =====================================================================================
-- C. Politica de lineas propias (mismo predicado de cero_05 + "no es senior_partner")
-- =====================================================================================
DROP POLICY IF EXISTS "Staff can create own line approvals" ON public.timesheet_line_approvals;
CREATE POLICY "Staff can create own line approvals" ON public.timesheet_line_approvals FOR INSERT
  WITH CHECK ((period_id IN ( SELECT tp.period_id
   FROM (public.timesheet_periods tp
     JOIN public.staff s ON ((tp.staff_id = s.staff_id)))
  WHERE (s.auth_user_id = auth.uid())))
  AND NOT public.rol_exento_horas_propias((SELECT public.current_role_key())));

-- =====================================================================================
-- D. Envio propio: funciones SECURITY DEFINER (cuerpo vigente + guard) y trigger de periodos
-- =====================================================================================

-- submit_timesheet_safe: ultima definicion en 20261009120000_rls_carril_b.sql (B1).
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
  -- senior_partner: el rol no registra horas propias (decisiones.md D-02). Por rol, no por permiso: los demas
  -- roles (incl. los que no cargan horas) conservan su comportamiento (D-16). Sin sesion current_role_key() es NULL.
  IF public.rol_exento_horas_propias(public.current_role_key()) THEN
    RAISE EXCEPTION 'OWN_HOURS_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;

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

-- unsubmit_timesheet_safe: ultima definicion en cero_02.
CREATE OR REPLACE FUNCTION public.unsubmit_timesheet_safe(p_period_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id     uuid;
  v_period       record;
  v_all_approved boolean;
BEGIN
  -- 1. Resolve caller's staff_id via auth.uid()
  SELECT s.staff_id
    INTO v_staff_id
    FROM staff s
   WHERE s.auth_user_id = auth.uid();

  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'UNSUBMIT_NOT_OWNER';
  END IF;

  -- senior_partner: no tiene hojas propias que retirar (decisiones.md D-02).
  IF public.rol_exento_horas_propias(public.current_role_key()) THEN
    RAISE EXCEPTION 'OWN_HOURS_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;

  -- 2. Load and row-lock the period
  SELECT tp.*
    INTO v_period
    FROM timesheet_periods tp
   WHERE tp.period_id = p_period_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNSUBMIT_NOT_OWNER';
  END IF;

  -- 3. Caller must own the period
  IF v_period.staff_id IS DISTINCT FROM v_staff_id THEN
    RAISE EXCEPTION 'UNSUBMIT_NOT_OWNER';
  END IF;

  -- 4. Reject hard-locked periods
  IF v_period.is_period_locked THEN
    RAISE EXCEPTION 'UNSUBMIT_PERIOD_LOCKED';
  END IF;

  -- 5. Reject periods that were never submitted
  IF v_period.submitted_at IS NULL THEN
    RAISE EXCEPTION 'UNSUBMIT_NOT_SUBMITTED';
  END IF;

  -- 6. Detect fully-approved status (COALESCE: bool_and on empty set returns NULL, not false)
  SELECT COALESCE(bool_and(tla.status = 'approved'), false)
    INTO v_all_approved
    FROM timesheet_line_approvals tla
   WHERE tla.period_id = p_period_id;

  -- 6b. Only admin or partner roles can recall a fully-approved period
  IF v_all_approved THEN
    IF NOT EXISTS (
      SELECT 1 FROM user_roles
       WHERE user_id = auth.uid()
         AND role IN ('partner', 'admin')
    ) THEN
      RAISE EXCEPTION 'UNSUBMIT_NOT_PARTNER';
    END IF;
  END IF;

  -- 7. Week-window guard (only for fully-approved periods)
  --    current_date is UTC; frontend provides the first enforcement layer.
  --    Decision OQ1: UTC-only (safe over-restriction near week boundaries).
  --    Decision OQ5: Mon–Sun inclusive (+6 days from week_start_date).
  IF v_all_approved THEN
    IF current_date NOT BETWEEN v_period.week_start_date
                             AND v_period.week_start_date + 6 THEN
      RAISE EXCEPTION 'APPROVED_WEEK_RECALL_WINDOW_CLOSED';
    END IF;
  END IF;

  -- 8. Clear submitted_at
  UPDATE timesheet_periods
     SET submitted_at = NULL
   WHERE period_id = p_period_id;

  -- 9. Delete approved line approval rows so the APPROVED_LINE_LOCKED trigger
  --    no longer blocks edits, and so re-submit's INSERT path re-fires auto-approval.
  IF v_all_approved THEN
    DELETE FROM timesheet_line_approvals
     WHERE period_id = p_period_id
       AND status    = 'approved';
  END IF;
END;
$$;

-- request_timesheet_reversal: ultima definicion en 20260929160000_0923-209.
CREATE OR REPLACE FUNCTION public.request_timesheet_reversal(
  p_period_id     uuid,
  p_scope         text,
  p_engagement_id uuid,
  p_reason        text,
  p_activity_id   uuid DEFAULT NULL
) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id     uuid;
  v_period       record;
  v_reason       text;
  v_all_approved boolean;
  v_has_approved boolean;
  v_request_id   uuid;
  v_admin        uuid;
BEGIN
  v_staff_id := public.get_my_staff_id();
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'REVERSAL_NOT_AUTHORIZED';
  END IF;

  -- Coherencia completa de IDs por alcance: un activity_id sobrante no se ignora.
  IF p_scope IS NULL OR p_scope NOT IN ('engagement', 'week', 'line') THEN
    RAISE EXCEPTION 'REVERSAL_BAD_SCOPE';
  END IF;
  IF p_scope = 'engagement' AND (p_engagement_id IS NULL OR p_activity_id IS NOT NULL) THEN
    RAISE EXCEPTION 'REVERSAL_BAD_SCOPE';
  END IF;
  IF p_scope = 'week' AND (p_engagement_id IS NOT NULL OR p_activity_id IS NOT NULL) THEN
    RAISE EXCEPTION 'REVERSAL_BAD_SCOPE';
  END IF;
  IF p_scope = 'line' AND (p_engagement_id IS NULL OR p_activity_id IS NULL) THEN
    RAISE EXCEPTION 'REVERSAL_BAD_SCOPE';
  END IF;

  -- senior_partner: no corrige semanas ni filas propias (decisiones.md D-02). El alcance 'engagement' sigue
  -- pasando por can_approve_timesheet_line.
  IF p_scope IN ('week', 'line') AND public.rol_exento_horas_propias(public.current_role_key()) THEN
    RAISE EXCEPTION 'OWN_HOURS_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;

  v_reason := btrim(COALESCE(p_reason, ''));
  IF v_reason = '' THEN
    RAISE EXCEPTION 'REVERSAL_REASON_REQUIRED';
  END IF;

  SELECT tp.* INTO v_period
    FROM public.timesheet_periods tp
   WHERE tp.period_id = p_period_id
     FOR UPDATE;

  -- Alcance FILA no exige el envío (docs/plan-reversion-fila-en-borrador.md, opción A): tras un
  -- "Retirar envío" parcial la semana queda en borrador con filas aprobadas y bloqueadas; si el
  -- dueño necesita cambiar una, no puede reenviar sin editarla ni pedirla sin reenviar.
  -- Semana y encargo siguen exigiendo `submitted_at`.
  IF NOT FOUND OR (v_period.submitted_at IS NULL AND p_scope <> 'line') THEN
    RAISE EXCEPTION 'REVERSAL_NOT_SUBMITTED';
  END IF;

  IF v_period.is_period_locked THEN
    RAISE EXCEPTION 'REVERSAL_PERIOD_LOCKED';
  END IF;

  IF p_scope = 'week' THEN
    -- El colaborador siempre solicita alcance SEMANA sobre su propia boleta (decisión del
    -- operador, §i.1): la pantalla /timesheet no ofrece selector de alcance.
    IF v_period.staff_id IS DISTINCT FROM v_staff_id THEN
      RAISE EXCEPTION 'REVERSAL_NOT_AUTHORIZED';
    END IF;

    -- Mismo umbral que la UI ("boleta aprobada" = isFullyApproved).
    SELECT COALESCE(bool_and(tla.status = 'approved'), false)
      INTO v_all_approved
      FROM public.timesheet_line_approvals tla
     WHERE tla.period_id = p_period_id;

    IF NOT v_all_approved THEN
      RAISE EXCEPTION 'REVERSAL_NOT_FULLY_APPROVED';
    END IF;

    -- D3: una fila pendiente del período bloquea la semana hasta que el admin la resuelva.
    IF EXISTS (SELECT 1 FROM public.timesheet_reversal_requests
                WHERE period_id = p_period_id AND scope = 'line' AND status = 'pending') THEN
      RAISE EXCEPTION 'REVERSAL_LINE_PENDING';
    END IF;
  ELSIF p_scope = 'engagement' THEN
    -- Alcance ENCARGO: sólo quien puede aprobar esas líneas puede solicitar su reversión.
    IF NOT public.can_approve_timesheet_line(auth.uid(), p_period_id, p_engagement_id) THEN
      RAISE EXCEPTION 'REVERSAL_NOT_AUTHORIZED';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.timesheet_line_approvals
       WHERE period_id = p_period_id AND engagement_id = p_engagement_id AND status = 'approved'
    ) INTO v_has_approved;

    IF NOT v_has_approved THEN
      RAISE EXCEPTION 'REVERSAL_NOTHING_APPROVED';
    END IF;

    -- D3: una fila pendiente de este encargo en este período bloquea el encargo.
    IF EXISTS (SELECT 1 FROM public.timesheet_reversal_requests
                WHERE period_id = p_period_id AND engagement_id = p_engagement_id
                  AND scope = 'line' AND status = 'pending') THEN
      RAISE EXCEPTION 'REVERSAL_LINE_PENDING';
    END IF;
  ELSE
    -- Alcance FILA: sólo el dueño del período (D8); ser aprobador o miembro del encargo no basta.
    IF v_period.staff_id IS DISTINCT FROM v_staff_id THEN
      RAISE EXCEPTION 'REVERSAL_NOT_AUTHORIZED';
    END IF;

    PERFORM 1 FROM public.timesheet_line_approvals
     WHERE period_id = p_period_id AND engagement_id = p_engagement_id
       AND activity_id = p_activity_id AND status = 'approved';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'REVERSAL_NOTHING_APPROVED';
    END IF;

    -- D3: cada bloqueo con su código, para que el mensaje diga qué proceso falta terminar.
    IF EXISTS (SELECT 1 FROM public.timesheet_reversal_requests
                WHERE period_id = p_period_id AND scope = 'week' AND status = 'pending') THEN
      RAISE EXCEPTION 'REVERSAL_WEEK_PENDING';
    END IF;
    IF EXISTS (SELECT 1 FROM public.timesheet_reversal_requests
                WHERE period_id = p_period_id AND engagement_id = p_engagement_id
                  AND scope = 'engagement' AND status = 'pending') THEN
      RAISE EXCEPTION 'REVERSAL_ENGAGEMENT_PENDING';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.timesheet_reversal_requests
      (period_id, scope, engagement_id, activity_id, requested_by, reason)
    VALUES (p_period_id, p_scope, p_engagement_id, p_activity_id, v_staff_id, v_reason)
    RETURNING request_id INTO v_request_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'REVERSAL_ALREADY_REQUESTED';
  END;

  FOR v_admin IN SELECT staff_id FROM public.notif_staff_by_roles(ARRAY['admin'])
  LOOP
    PERFORM public.notify_staff('approval.reversal_requested', v_admin, v_request_id::text,
      jsonb_build_object('reason', v_reason, 'scope', p_scope, 'period_id', p_period_id,
                         'week_start_date', v_period.week_start_date,
                         'engagement_id', p_engagement_id, 'activity_id', p_activity_id));
  END LOOP;

  RETURN v_request_id;
END;
$$;

-- Un trigger cierra la via directa: el rol authenticated puede UPDATE/INSERT timesheet_periods (la hoja crea el periodo y guarda
-- total_hours), y submitted_at es una columna mas. Sin esto, el Senior Partner podria marcar su semana como enviada sin pasar por
-- submit_timesheet_safe. Sin sesion (ETL, service_role) current_role_key() es NULL y el trigger no actua.
-- Tampoco deja cambiar la TITULARIDAD (staff_id) de un periodo existente: como aprobador de un periodo ajeno ya enviado, el rol exento
-- podria pasarlo a su nombre y quedar con un periodo "enviado" propio sin pasar por submit_timesheet_safe (Addendum 1 del plan, MF-03).
-- Solo aplica al rol exento; los demas roles no cambian (D-16).
CREATE OR REPLACE FUNCTION public.tg_exento_no_envia_periodo() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF public.rol_exento_horas_propias(public.current_role_key())
     AND ((TG_OP = 'INSERT' AND NEW.submitted_at IS NOT NULL)
          OR (TG_OP = 'UPDATE' AND (NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
                                    OR NEW.staff_id IS DISTINCT FROM OLD.staff_id))) THEN
    RAISE EXCEPTION 'OWN_HOURS_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_exento_no_envia_periodo() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tg_exento_no_envia_periodo() TO service_role;

DROP TRIGGER IF EXISTS trg_exento_no_envia_periodo ON public.timesheet_periods;
CREATE TRIGGER trg_exento_no_envia_periodo
  BEFORE INSERT OR UPDATE ON public.timesheet_periods
  FOR EACH ROW EXECUTE FUNCTION public.tg_exento_no_envia_periodo();

-- =====================================================================================
-- E. Linea propia: el Senior Partner no aprueba su propio periodo historico
-- =====================================================================================

-- can_approve_timesheet_line: ultima definicion en cero_02.
CREATE OR REPLACE FUNCTION public.can_approve_timesheet_line(p_approver_auth_id uuid, p_period_id uuid, p_engagement_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_approver_staff uuid;
begin
  select staff_id into v_approver_staff from staff where auth_user_id = p_approver_auth_id;
  if v_approver_staff is null then
    return false;
  end if;

  -- admin aprueba todo
  if exists (select 1 from user_roles where user_id = p_approver_auth_id and role_key = 'admin') then
    return true;
  end if;

  -- senior_partner: aprueba horas de terceros, nunca la linea de su propio periodo historico (decisiones.md D-02, INV-04).
  if public.staff_exento_horas_propias(v_approver_staff)
     and exists (select 1 from timesheet_periods tp where tp.period_id = p_period_id and tp.staff_id = v_approver_staff) then
    return false;
  end if;

  -- 1110-220 plan_v5: Cliente = permiso de aprobar + Gerente o Socio asignado (como siempre); no-Cliente = el
  -- Aprobador de horas vigente, sin permiso global. Aprueba cualquier línea, incl. la propia (política vigente).
  return public.is_hours_approver_of(v_approver_staff, p_engagement_id);
end;
$$;

-- =====================================================================================
-- F. Concesiones de avisos de horas propias
-- =====================================================================================

DELETE FROM public.notification_role_types
 WHERE role_key = 'senior_partner'
   AND type_key IN ('timesheet.overdue', 'timesheet.reverted', 'timesheet.pending_approval',
                    'approval.line_approved', 'approval.line_rejected', 'approval.revision_requested',
                    'timesheet.reminder.daily');

-- =====================================================================================
-- G. Agregador de horas por aprobar sin la boleta propia
-- =====================================================================================

-- notif_agg_timesheet_lines_to_approve_by_wo: ultima definicion en 20261209090000_notif_reestructuracion_avisos.sql.
CREATE OR REPLACE FUNCTION public.notif_agg_timesheet_lines_to_approve_by_wo(
    p_staff_id     uuid,
    p_from         date,
    p_today        date    DEFAULT NULL,
    p_only_urgent  boolean DEFAULT false)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  WITH hoy AS (
    SELECT COALESCE(p_today, (now() AT TIME ZONE 'America/La_Paz')::date) AS d
  ), boletas AS (
    SELECT e.engagement_id,
           COALESCE(e.engagement_code, '—') AS engagement_code,
           tp.period_id,
           tp.staff_id AS owner_id,
           tp.week_start_date,
           tp.week_number,
           (tp.submitted_at AT TIME ZONE 'America/La_Paz')::date AS sent_date,
           COUNT(*) AS lineas
      FROM public.timesheet_line_approvals tla
      JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
      JOIN public.engagements e ON e.engagement_id = tla.engagement_id
     WHERE tla.status = 'pending'
       AND tp.submitted_at IS NOT NULL
       AND tp.week_start_date >= p_from
       AND public.is_hours_approver_of(p_staff_id, tla.engagement_id)
       -- senior_partner: su propia boleta historica no es una tarea de aprobacion (decisiones.md D-08, CA-44).
       AND NOT (tp.staff_id = p_staff_id AND public.staff_exento_horas_propias(p_staff_id))
     GROUP BY e.engagement_id, e.engagement_code, tp.period_id, tp.staff_id,
              tp.week_start_date, tp.week_number, tp.submitted_at
  ), marcadas AS (
    SELECT b.*,
           (SELECT h.d FROM hoy h) >= (date_trunc('week', b.sent_date)::date + 9) AS urgent,
           COALESCE(NULLIF(btrim(s.short_name), ''),
                    NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), '') AS owner_name
      FROM boletas b
      LEFT JOIN public.staff s ON s.staff_id = b.owner_id
  ), filtradas AS (
    SELECT m.* FROM marcadas m WHERE NOT p_only_urgent OR m.urgent
  ), por_encargo AS (
    SELECT f.engagement_id, f.engagement_code,
           COUNT(*) AS boletas,
           bool_or(f.urgent) AS urgent,
           jsonb_agg(jsonb_build_object(
             'name',        f.owner_name,
             'week_number', f.week_number,
             'week_start',  f.week_start_date,
             'sent_date',   f.sent_date,
             'lines',       f.lineas,
             'urgent',      f.urgent) ORDER BY f.week_start_date, f.owner_name) AS people
      FROM filtradas f
     GROUP BY f.engagement_id, f.engagement_code
  )
  SELECT jsonb_build_object(
           'count',  COALESCE(SUM(boletas), 0)::integer,
           'urgent', COALESCE(bool_or(urgent), false),
           'items',  COALESCE(jsonb_agg(jsonb_build_object(
                       'engagement_id',   engagement_id,
                       'engagement_code', engagement_code,
                       'count',           boletas,
                       'urgent',          urgent,
                       'people',          people) ORDER BY engagement_code), '[]'::jsonb))
    FROM por_encargo;
$BODY$;

-- =====================================================================================
-- H. Resumen diario
-- =====================================================================================

-- notif_emit_daily_digest: ultima definicion en 20261209090000_notif_reestructuracion_avisos.sql.
CREATE OR REPLACE FUNCTION public.notif_emit_daily_digest(
    p_today   date    DEFAULT NULL,
    p_dry_run boolean DEFAULT false)
    RETURNS TABLE (staff_id uuid, email text, is_monday boolean, urgent boolean, blocks jsonb)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_today       date := COALESCE(p_today, (now() AT TIME ZONE 'America/La_Paz')::date);
  v_dow         integer := extract(isodow FROM COALESCE(p_today, (now() AT TIME ZONE 'America/La_Paz')::date))::integer;
  v_monday      boolean;
  v_prev        date;
  v_until       timestamptz;
  v_since_day   timestamptz;
  v_since_week  timestamptz;
  v_from        date := public.notif_timesheet_window_start();

  -- Cadencia por bloque (P-1): true = solo el lunes. Cambiarla es cambiar una constante.
  c_asignaciones_solo_lunes   constant boolean := true;
  c_gastos_por_aprobar_lunes  constant boolean := true;
  c_gastos_aprobados_lunes    constant boolean := true;
  c_colas_fondos_lunes        constant boolean := true;

  -- D-17: roles que no cargan horas propias (senior_partner se suma: decisiones.md D-11).
  c_sin_horas constant text[] := ARRAY['accounting_manager', 'accounting_analyst', 'collections_analyst',
    'hr_manager', 'hr_analyst', 'admin', 'it_security_manager', 'risk_supervisor', 'secretariat_head',
    'senior_partner'];

  v_r        record;
  v_blocks   jsonb;
  v_urgent   boolean;
  v_items    jsonb;
  v_u        boolean;
  v_h        jsonb;
  v_exp      jsonb;
  v_weeks    jsonb;
  v_overdue  jsonb;
  v_reverted jsonb;
  v_since    timestamptz;
  v_payload  jsonb;
  v_soc      uuid;
  v_hay_fondos_pend boolean;
BEGIN
  v_monday     := v_dow = 1;
  v_prev       := v_today - CASE v_dow WHEN 1 THEN 3 WHEN 7 THEN 2 ELSE 1 END;
  v_until      := (v_today::timestamp + time '09:00') AT TIME ZONE 'America/La_Paz';
  v_since_day  := (v_prev::timestamp  + time '09:00') AT TIME ZONE 'America/La_Paz';
  v_since_week := ((v_today - 7)::timestamp + time '09:00') AT TIME ZONE 'America/La_Paz';

  FOR v_r IN
    SELECT s.staff_id AS sid, lower(btrim(s.email)) AS mail, ur.role_key, s.society_id
      FROM public.staff s
      JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
      JOIN public.notification_role_types nrt
        ON nrt.role_key = ur.role_key AND nrt.type_key = 'digest.daily'
     WHERE s.is_active
       AND s.deleted_at IS NULL
       AND s.email IS NOT NULL
       AND btrim(s.email) <> ''
     ORDER BY s.staff_id
  LOOP
    v_blocks := '{}'::jsonb;
    v_urgent := false;

    -- ── Horas que te toca aprobar (D-21, D-23): urgentes a diario; el resto, el lunes ──
    v_h := public.notif_agg_timesheet_lines_to_approve_by_wo(v_r.sid, v_from, v_today, NOT v_monday);
    IF COALESCE((v_h->>'count')::integer, 0) > 0 THEN
      v_u := COALESCE((v_h->>'urgent')::boolean, false);
      v_blocks := v_blocks || jsonb_build_object('hours_to_approve',
                    jsonb_build_object('urgent', v_u, 'items', v_h->'items'));
      v_urgent := v_urgent OR v_u;
    END IF;

    -- Para la felicitación: horas por aprobar sin recortar por urgencia.
    v_exp := public.notif_agg_fund_expense_approval_pending(v_r.sid);

    -- ── Horas propias atrasadas y semanas devueltas (lunes; D-17 no las recibe) ──
    IF v_monday AND NOT (v_r.role_key = ANY (c_sin_horas)) THEN
      v_weeks    := public.get_week_statuses(v_r.sid, v_from, v_today);
      v_overdue  := public.notif_agg_timesheet_overdue(v_weeks);
      v_reverted := public.notif_agg_timesheet_reverted(v_weeks);
      IF COALESCE((v_overdue->>'count')::integer, 0) + COALESCE((v_reverted->>'count')::integer, 0) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('own_hours', jsonb_build_object(
                      'urgent', false,
                      'overdue',  v_overdue,
                      'reverted', v_reverted));
      END IF;
    END IF;

    -- ── Devoluciones y rechazos (D-18, D-42): a diario, agrupados por solicitud en la plantilla ──
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'type',            n.type_key,
             'engagement_code', n.payload->>'engagement_code',
             'week_start',      n.payload->>'week_start',
             'request_number',  n.payload->>'request_number',
             'fund_request_id', n.payload->>'fund_request_id',
             'reason',          COALESCE(NULLIF(n.payload->>'reason', ''), NULLIF(n.payload->>'notes', '')),
             'description',     n.payload->>'description',
             'amount',          n.payload->'amount',
             'currency',        n.payload->>'currency',
             'penalty',         n.payload->'penalty') ORDER BY n.created_at), '[]'::jsonb)
      INTO v_items
      FROM public.notifications n
     WHERE n.recipient_staff_id = v_r.sid
       AND n.type_key IN ('approval.line_rejected', 'approval.revision_requested',
                          'fund.expense.returned_no_support', 'fund.expense.rejected_by_accounting',
                          'fund.expense.iva_penalty')
       AND NOT (n.type_key IN ('approval.line_rejected', 'approval.revision_requested')
                AND public.rol_exento_horas_propias(v_r.role_key))  -- senior_partner: sin veredictos de horas propias (D-11)
       AND n.created_at >= v_since_day AND n.created_at < v_until;
    IF jsonb_array_length(v_items) > 0 THEN
      v_blocks := v_blocks || jsonb_build_object('returns', jsonb_build_object('urgent', false, 'items', v_items));
    END IF;

    -- ── Plazos de fondos (D-54): solo los días que corresponden; el último día es urgente ──
    v_items := '[]'::jsonb;
    v_u := false;

    -- Solicitante: 7 días antes del día 3 y el último día (fecha límite = día 3 del mes siguiente).
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind',            'requester',
             'fund_request_id', q.fund_request_id,
             'request_number',  q.request_number,
             'deadline',        q.deadline,
             'last_day',        public.notif_hito_habil(q.deadline) = v_today,
             'expense_count',   q.n,
             -- Todavía no registró ningún gasto (2026-12-29).
             'no_expenses',     q.total = 0) ORDER BY q.request_number), '[]'::jsonb)
      INTO v_exp
      FROM (
        SELECT fr.fund_request_id, COALESCE(fr.request_number, '') AS request_number,
               public.fund_request_deadline(fr.expense_period_month) AS deadline,
               (SELECT COUNT(*) FROM public.fund_request_expenses e
                 WHERE e.fund_request_id = fr.fund_request_id
                   AND e.status IN ('borrador', 'observado', 'rechazado')) AS n,
               (SELECT COUNT(*) FROM public.fund_request_expenses e
                 WHERE e.fund_request_id = fr.fund_request_id) AS total
          FROM public.fund_requests fr
         WHERE fr.requester_staff_id = v_r.sid
           AND fr.status = 'fondos_entregados'
           AND v_today IN (public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month) - 7),
                           public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month)))
      ) q
     WHERE q.n > 0 OR q.total = 0;
    v_items := v_items || v_exp;

    -- Gerente: sus gastos por aprobar, los mismos días.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind',            'manager',
             'fund_request_id', q.fund_request_id,
             'request_number',  q.request_number,
             'deadline',        q.deadline,
             'last_day',        public.notif_hito_habil(q.deadline) = v_today,
             'expense_count',   q.n) ORDER BY q.request_number), '[]'::jsonb)
      INTO v_exp
      FROM (
        SELECT fr.fund_request_id, COALESCE(fr.request_number, '') AS request_number,
               public.fund_request_deadline(fr.expense_period_month) AS deadline,
               COUNT(*) AS n
          FROM public.fund_request_expenses e
          JOIN public.fund_request_work_orders frw
            ON frw.fund_request_id = e.fund_request_id AND frw.wo_id = e.wo_id
          JOIN public.fund_requests fr ON fr.fund_request_id = e.fund_request_id
         WHERE e.status = 'pendiente_aprobacion'
           AND frw.manager_staff_id = v_r.sid
           AND fr.status = 'fondos_entregados'
           AND v_today IN (public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month) - 7),
                           public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month)))
         GROUP BY fr.fund_request_id, fr.request_number, fr.expense_period_month
      ) q;
    v_items := v_items || v_exp;

    -- Contabilidad: primer día de revisión (día 3) y último (día 5).
    IF v_r.role_key IN ('accounting_analyst', 'accounting_manager') THEN
      v_soc := public.staff_society_scope(v_r.sid);
      SELECT jsonb_build_array(jsonb_build_object(
               'kind',          'review',
               'expense_count', q.n,
               'request_count', q.reqs,
               'deadline',      q.review,
               'last_day',      public.notif_hito_habil(q.review) = v_today))
        INTO v_exp
        FROM (
          SELECT COUNT(*) AS n, COUNT(DISTINCT e.fund_request_id) AS reqs,
                 MIN(public.fund_request_review_deadline(fr.expense_period_month)) AS review
            FROM public.fund_request_expenses e
            JOIN public.fund_requests fr ON fr.fund_request_id = e.fund_request_id
           WHERE fr.status = 'fondos_entregados'
             AND e.status = 'aprobado_gerente'
             AND v_today IN (public.notif_hito_habil(public.fund_request_deadline(fr.expense_period_month)),
                             public.notif_hito_habil(public.fund_request_review_deadline(fr.expense_period_month)))
             AND (v_soc IS NULL OR public.fund_request_society_id(fr.fund_request_id) = v_soc)
        ) q
       WHERE q.n > 0;
      IF v_exp IS NOT NULL THEN
        v_items := v_items || v_exp;
      END IF;
    END IF;

    IF jsonb_array_length(v_items) > 0 THEN
      SELECT COALESCE(bool_or((i->>'last_day')::boolean), false)
        INTO v_u FROM jsonb_array_elements(v_items) i;
      v_blocks := v_blocks || jsonb_build_object('fund_deadlines', jsonb_build_object('urgent', v_u, 'items', v_items));
      v_urgent := v_urgent OR v_u;
    END IF;

    -- ── Gastos por aprobar (lunes): el gerente registrado ──
    v_exp := public.notif_agg_fund_expense_approval_pending(v_r.sid);
    IF COALESCE((v_exp->>'count')::integer, 0) > 0 AND (v_monday OR NOT c_gastos_por_aprobar_lunes) THEN
      v_blocks := v_blocks || jsonb_build_object('expenses_to_approve',
                    jsonb_build_object('urgent', false, 'items', v_exp->'items'));
    END IF;

    -- ── Gastos aprobados por el gerente (D-56b): Contabilidad ──
    IF v_monday OR NOT c_gastos_aprobados_lunes THEN
      v_since := CASE WHEN c_gastos_aprobados_lunes THEN v_since_week ELSE v_since_day END;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('engagement_code', q.code, 'request_number', q.req, 'n', q.n,
                                                   'deadline', q.review)
                                ORDER BY q.code, q.req), '[]'::jsonb)
        INTO v_items
        FROM (
          SELECT n.payload->>'engagement_code' AS code, n.payload->>'request_number' AS req,
                 SUM(COALESCE((n.payload->>'n')::integer, 0)) AS n,
                 -- CA-34: el correo sobre fondos sin cerrar dice cuándo vence la revisión (día 5 del mes siguiente).
                 MIN(public.fund_request_review_deadline(fr.expense_period_month)) AS review
            FROM public.notifications n
            LEFT JOIN public.fund_requests fr ON fr.fund_request_id = (n.payload->>'fund_request_id')::uuid
           WHERE n.recipient_staff_id = v_r.sid
             AND n.type_key = 'fund.expense.batch_sent_to_review'
             AND n.created_at >= v_since AND n.created_at < v_until
           GROUP BY 1, 2
        ) q;
      IF jsonb_array_length(v_items) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('expenses_approved_by_manager',
                      jsonb_build_object('urgent', false, 'items', v_items));
      END IF;
    END IF;

    -- ── Colas de fondos de Contabilidad (R15, D-15): lo que cubría el semanal `fund.reminder.weekly` ──
    -- Estado vivo de SU sociedad (staff_society_scope; NULL = toda la firma): solicitudes con gastos por revisar, aprobadas
    -- por desembolsar, listas para liquidar y liquidadas por cerrar. Mismos contadores y mismo alcance que la campana. Solo el
    -- lunes (la cadencia del semanal, D-16) y solo con lo que tenga algo: una cola en 0 no aparece y, si ninguna tiene nada ni
    -- hay otro bloque, no se manda correo (CONTINUE WHEN v_blocks = '{}'). Cada cola respeta la concesión del rol, como el semanal.
    IF (v_monday OR NOT c_colas_fondos_lunes) AND v_r.role_key IN ('accounting_manager', 'accounting_analyst') THEN
      v_soc := public.staff_society_scope(v_r.sid);
      SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', k.kind, 'count', (k.agg->>'count')::integer) ORDER BY k.ord),
                      '[]'::jsonb)
        INTO v_items
        FROM (VALUES
                (1, 'review',       'fund.expense.review_pending',  public.notif_agg_fund_expense_review_pending(v_soc)),
                (2, 'disbursement', 'fund.disbursement.pending',    public.notif_agg_fund_disbursement_pending(v_soc)),
                (3, 'settlement',   'fund.settlement.pending',      public.notif_agg_fund_settlement_pending(v_soc)),
                (4, 'closure',      'fund.request.closure_pending', public.notif_agg_fund_closure_pending(v_soc))
             ) AS k(ord, kind, type_key, agg)
       WHERE public.notif_role_tiene(v_r.role_key, k.type_key)
         AND COALESCE((k.agg->>'count')::integer, 0) > 0;
      IF jsonb_array_length(v_items) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('fund_queues', jsonb_build_object('urgent', false, 'items', v_items));
      END IF;
    END IF;

    -- ── Cuotas (D-39): cada cuota UNA vez, en su bloque más grave ──
    --   overdue (URGENTE, a diario) > upcoming (<= 7 días) > confirmed (confirmada sin facturar); estos dos, el lunes.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'bucket',             k.bucket,
             'engagement_code',    k.code,
             'installment_number', k.installment_number,
             'amount',             k.amount,
             'currency',           k.currency,
             'invoice_date',       k.invoice_date,
             'confirmed',          k.confirmed,
             'days_late',          CASE WHEN k.bucket = 'overdue' THEN GREATEST(v_today - k.due_ref, 0) END,
             -- Qué venció: la facturación (pestaña "Por facturar" de Cobranzas) o el pago ("En mora").
             'late',               CASE k.st WHEN 'billing_late' THEN 'billing' WHEN 'overdue' THEN 'payment' END)
             ORDER BY CASE k.bucket WHEN 'overdue' THEN 1 WHEN 'upcoming' THEN 2 ELSE 3 END,
                      k.code, k.installment_number), '[]'::jsonb)
      INTO v_items
      FROM (
        SELECT c.*,
               CASE WHEN c.st IN ('billing_late', 'overdue') THEN 'overdue'
                    WHEN c.st = 'billing_due_soon'           THEN 'upcoming'
                    WHEN c.st = 'on_track' AND c.status = 'Pending' AND c.confirmed THEN 'confirmed'
               END AS bucket
          FROM (
            SELECT i.installment_number, i.amount, w.currency, i.status,
                   COALESCE(e.engagement_code, '—') AS code,
                   e.manager_id, e.society_id,
                   COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS invoice_date,
                   -- Fecha contra la que se mide el atraso (review R7/M7): una cuota Pending está tarde contra su fecha de
                   -- FACTURACIÓN (billing_late); una Invoiced/Overdue, contra su vencimiento de PAGO. Misma regla que
                   -- installment_calendar_state, para que "días de atraso" y el bloque URGENTE hablen de la misma fecha.
                   CASE WHEN i.status = 'Pending'
                        THEN COALESCE(i.current_invoice_date, i.agreed_invoice_date)
                        ELSE COALESCE(i.collection_payment_date, i.agreed_payment_date,
                                      COALESCE(i.current_invoice_date, i.agreed_invoice_date))
                   END AS due_ref,
                   (i.confirmation_status = 'confirmada') AS confirmed,
                   public.wo_installment_calendar_state(
                     i.status, i.agreed_invoice_date, i.current_invoice_date,
                     i.agreed_payment_date, i.collection_payment_date, v_today) AS st
              FROM public.wo_payment_installments i
              JOIN public.work_orders w ON w.wo_id = i.wo_id
              JOIN public.engagements e ON e.engagement_id = w.engagement_id
             WHERE w.approval_status = 'Approved'
               AND i.status IN ('Pending', 'Invoiced', 'Overdue')
          ) c
      ) k
     WHERE k.bucket IS NOT NULL
       AND (v_monday OR k.bucket = 'overdue')
       AND (
            (v_r.role_key = 'collections_analyst' AND k.society_id IS NOT DISTINCT FROM v_r.society_id)
         OR (v_r.role_key = 'accounting_manager' AND k.bucket = 'overdue'
             AND k.society_id IS NOT DISTINCT FROM v_r.society_id)
         OR k.manager_id = v_r.sid
       );
    IF jsonb_array_length(v_items) > 0 THEN
      v_u := EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) i WHERE i->>'bucket' = 'overdue');
      -- `screen`: Contabilidad y Cobranzas (mismos roles que is_collections_role()) van a la pantalla de Cobranzas; el
      -- gerente, a sus órdenes de trabajo.
      v_blocks := v_blocks || jsonb_build_object('installments', jsonb_build_object('urgent', v_u, 'items', v_items)
                    || CASE WHEN v_r.role_key IN ('accounting_manager', 'collections_analyst')
                            THEN jsonb_build_object('screen', 'collections') ELSE '{}'::jsonb END);
      v_urgent := v_urgent OR v_u;
    END IF;

    -- ── Asignaciones (D-27): a la persona asignada ──
    IF v_monday OR NOT c_asignaciones_solo_lunes THEN
      v_since := CASE WHEN c_asignaciones_solo_lunes THEN v_since_week ELSE v_since_day END;
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'type',            n.type_key,
               'context',         n.payload->>'context',
               'engagement_code', n.payload->>'engagement_code',
               'engagement_name', n.payload->>'engagement_name') ORDER BY n.created_at), '[]'::jsonb)
        INTO v_items
        FROM public.notifications n
       WHERE n.recipient_staff_id = v_r.sid
         AND (n.type_key IN ('engagement.sqr_assigned', 'engagement.encargado_assigned', 'engagement.specialist_assigned')
              -- Una linea por encargo (10/12/2026): si la persona ya tiene su designacion de cargo (SQR, encargado o
              -- especialista) en este encargo dentro de la ventana, no se repite como "al equipo de trabajo".
              OR (n.type_key = 'engagement.staffing.changed' AND n.payload->>'context' = 'assigned'
                  AND NOT EXISTS (SELECT 1 FROM public.notifications d
                                   WHERE d.recipient_staff_id = n.recipient_staff_id
                                     AND d.type_key IN ('engagement.sqr_assigned', 'engagement.encargado_assigned', 'engagement.specialist_assigned')
                                     AND d.payload->>'engagement_id' IS NOT DISTINCT FROM n.payload->>'engagement_id'
                                     AND d.created_at >= v_since AND d.created_at < v_until)))
         AND n.created_at >= v_since AND n.created_at < v_until;
      IF jsonb_array_length(v_items) > 0 THEN
        v_blocks := v_blocks || jsonb_build_object('assignments', jsonb_build_object('urgent', false, 'items', v_items));
      END IF;
    END IF;

    -- ── Encargos por finalizar (D-55): a 1 día (urgente, a diario); a 7 días, el lunes. Gerente general y Socio ──
    -- El aviso solo decide QUÉ encargos entran (ventana por `created_at` y el `days_left` con que se emitió). Los días que
    -- faltan, la fecha de fin y el nombre se toman del encargo VIVO (review R10): un aviso de 7 días emitido el martes
    -- sale el lunes con 1 día, el de 1 día emitido el fin de semana sale con 0 o ya no sale si el encargo terminó, y una
    -- prórroga o una finalización posterior se respetan. Un encargo con dos avisos en la ventana (7 d y 1 d) sale una vez.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'engagement_code', q.code,
             'engagement_name', q.name,
             'end_date',        q.end_date,
             'days_left',       q.days_left) ORDER BY q.days_left, q.code), '[]'::jsonb)
      INTO v_items
      FROM (
        SELECT DISTINCT ON (e.engagement_id)
               e.engagement_id,
               COALESCE(e.engagement_code, '') AS code,
               COALESCE(e.engagement_name, '') AS name,
               e.end_date,
               (e.end_date - v_today) AS days_left
          FROM public.notifications n
          JOIN public.engagements e ON e.engagement_id = (n.payload->>'engagement_id')::uuid
         WHERE n.recipient_staff_id = v_r.sid
           AND n.type_key = 'engagement.ending_soon'
           AND v_r.sid IN (e.manager_id, e.partner_id)
           AND e.end_date IS NOT NULL
           AND (e.end_date - v_today) BETWEEN 0 AND 7
           AND (e.engagement_state_override IS NULL OR e.engagement_state_override NOT IN (6, 7, 8))
           AND (
                ((n.payload->>'days_left')::integer = 1 AND n.created_at >= v_since_day AND n.created_at < v_until)
             OR ((n.payload->>'days_left')::integer <> 1 AND v_monday AND n.created_at >= v_since_week AND n.created_at < v_until)
           )
         ORDER BY e.engagement_id
      ) q;
    IF jsonb_array_length(v_items) > 0 THEN
      v_u := EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) i WHERE (i->>'days_left')::integer <= 1);
      v_blocks := v_blocks || jsonb_build_object('ending_soon', jsonb_build_object('urgent', v_u, 'items', v_items));
      v_urgent := v_urgent OR v_u;
    END IF;

    -- ── OT aprobadas (D-57): el gerente general, los días en que hubo aprobaciones nuevas ──
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'engagement_code',  q.code,
             'wo_id',            q.wo_id,
             'partner_approved', q.partner_at IS NOT NULL,
             'partner_by',       q.partner_by,
             'partner_date',     (q.partner_at AT TIME ZONE 'America/La_Paz')::date,
             'risk_applies',     q.risk_applies,
             'risk_approved',    q.risk_approved,
             'risk_by',          q.risk_by,
             'risk_date',        (q.risk_at AT TIME ZONE 'America/La_Paz')::date) ORDER BY q.code), '[]'::jsonb)
      INTO v_items
      FROM (
        SELECT w.wo_id, COALESCE(e.engagement_code, '') AS code,
               w.approved_at AS partner_at,
               COALESCE(NULLIF(btrim(sp.short_name), ''), NULLIF(btrim(concat_ws(' ', sp.first_name, sp.last_name)), '')) AS partner_by,
               (COALESCE(e.funcion, 1) = 1) AS risk_applies,
               (w.risk_status IN ('Approved', 'Emergency_Approved')) AS risk_approved,
               COALESCE(w.risk_approved_at, w.emergency_partner_at) AS risk_at,
               COALESCE(NULLIF(btrim(sr.short_name), ''), NULLIF(btrim(concat_ws(' ', sr.first_name, sr.last_name)), '')) AS risk_by
          FROM (SELECT DISTINCT n.entity_id::uuid AS wo_id
                  FROM public.notifications n
                 WHERE n.recipient_staff_id = v_r.sid
                   AND n.type_key IN ('wo.approved_partner', 'wo.approved_risk')
                   AND n.created_at >= v_since_day AND n.created_at < v_until) x
          JOIN public.work_orders w ON w.wo_id = x.wo_id
          JOIN public.engagements e ON e.engagement_id = w.engagement_id
          LEFT JOIN public.staff sp ON sp.staff_id = w.approved_by
          LEFT JOIN public.staff sr ON sr.staff_id = COALESCE(w.risk_approved_by, w.emergency_partner_by)
      ) q;
    IF jsonb_array_length(v_items) > 0 THEN
      v_blocks := v_blocks || jsonb_build_object('approved_wo', jsonb_build_object('urgent', false, 'items', v_items));
    END IF;

    -- ── Felicitación del lunes (D-65): quien no tiene horas ni gastos por aprobar ──
    IF v_monday
       AND public.notif_role_tiene(v_r.role_key, 'approval.lines_to_approve')
       AND COALESCE((v_h->>'count')::integer, 0) = 0
       AND COALESCE((v_exp->>'count')::integer, 0) = 0
       -- senior_partner (D-10): sin horas ni gastos por aprobar solo cuenta si tiene una responsabilidad efectiva de aprobar.
       AND (NOT public.rol_exento_horas_propias(v_r.role_key) OR public.notif_tiene_responsabilidad_aprobacion(v_r.sid)) THEN
      v_blocks := v_blocks || jsonb_build_object('congrats', jsonb_build_object('urgent', false, 'items', '[]'::jsonb));
    END IF;

    CONTINUE WHEN v_blocks = '{}'::jsonb;

    -- Enlaces por bloque (R6/M6): el bloque lleva `sin_ruta` si el rol no puede abrir SU pantalla. La plantilla omite
    -- solo ese enlace y no mira el `sin_ruta` global que notify_staff calcula con el permiso del módulo del tipo.
    SELECT COALESCE(jsonb_object_agg(x.k,
             CASE WHEN x.perm IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM public.authorization_role_permissions arp
                                        WHERE arp.role_key = v_r.role_key AND arp.permission_key = x.perm)
                  THEN x.b || jsonb_build_object('sin_ruta', true)
                  ELSE x.b END), '{}'::jsonb)
      INTO v_blocks
      FROM (SELECT e.key AS k, e.value AS b,
                   -- La pantalla de Cobranzas se abre por rol y no por permiso: quien recibe `screen` ya entra.
                   CASE WHEN e.value->>'screen' = 'collections' THEN NULL
                        ELSE public.notif_digest_block_permission(e.key, e.value->'items') END AS perm
              FROM jsonb_each(v_blocks) e) x;

    staff_id  := v_r.sid;
    email     := v_r.mail;
    is_monday := v_monday;
    urgent    := v_urgent;
    blocks    := v_blocks;
    RETURN NEXT;

    IF NOT p_dry_run THEN
      v_payload := jsonb_build_object(
        'dedupe',    v_today::text,
        'date',      v_today,
        'is_monday', v_monday,
        'urgent',    v_urgent,
        'blocks',    v_blocks)
        || CASE WHEN v_urgent THEN jsonb_build_object('importance', 'high') ELSE '{}'::jsonb END;
      PERFORM public.notify_staff('digest.daily', v_r.sid, NULL, v_payload);
    END IF;
  END LOOP;

  RETURN;
END;
$BODY$;

-- =====================================================================================
-- I. Validacion previa a la baja de personal
-- =====================================================================================

-- check_pending_hours_before_termination: ultima definicion en cero_02.
CREATE OR REPLACE FUNCTION public.check_pending_hours_before_termination(p_staff_id uuid, p_termination_date date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_hire_date date;
  v_capacity numeric;
  v_staff_city text;
  v_daily numeric;
  v_cursor date;
  v_week_end date;
  v_eff_start date;
  v_eff_end date;
  v_working_days integer;
  v_holiday_count integer;
  v_expected numeric;
  v_actual numeric;
  v_gap numeric;
  v_result jsonb := '[]'::jsonb;
  v_tracking_raw text;
BEGIN
  -- senior_partner: no registra horas propias, asi que no tiene horas faltantes (decisiones.md D-02, CA-56).
  IF public.staff_exento_horas_propias(p_staff_id) THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT hire_date, weekly_capacity_hours, city
  INTO v_hire_date, v_capacity, v_staff_city
  FROM staff WHERE staff_id = p_staff_id;

  IF v_hire_date IS NULL THEN
    v_hire_date := p_termination_date;
  END IF;

  -- Inicio de carga de horas (Configuración Global, TS_TRACKING_START_DATE): las semanas anteriores son
  -- del sistema anterior o de la migración y no se reclaman. Vacío = sin recorte, como dice el ajuste.
  -- hours_tracking_start_date() valida el valor y lo adelanta al lunes, igual que el dashboard de
  -- seguimiento. Si el corte cae después de la salida, el bucle no corre y no hay semanas pendientes.
  SELECT setting_value INTO v_tracking_raw
    FROM global_settings WHERE setting_key = 'TS_TRACKING_START_DATE';
  IF btrim(COALESCE(v_tracking_raw, '')) <> '' THEN
    v_hire_date := GREATEST(v_hire_date, public.hours_tracking_start_date());
  END IF;

  v_daily := COALESCE(v_capacity, 40) / 5.0;

  v_cursor := v_hire_date - (EXTRACT(ISODOW FROM v_hire_date)::int - 1);

  WHILE v_cursor <= p_termination_date LOOP
    v_week_end := v_cursor + 4;

    v_eff_start := GREATEST(v_cursor, v_hire_date);
    v_eff_end := LEAST(v_week_end, p_termination_date);

    SELECT COUNT(*) INTO v_working_days
    FROM generate_series(v_eff_start, v_eff_end, '1 day'::interval) d
    WHERE EXTRACT(ISODOW FROM d) <= 5;

    SELECT COUNT(DISTINCT h.holiday_date) INTO v_holiday_count
    FROM holidays h
    WHERE h.holiday_date BETWEEN v_eff_start AND v_eff_end
      AND EXTRACT(ISODOW FROM h.holiday_date) <= 5
      AND (
        h.oficina = 0
        OR (h.oficina = 1 AND v_staff_city = 'La Paz')
        OR (h.oficina = 2 AND v_staff_city = 'Santa Cruz')
      );

    v_working_days := v_working_days - v_holiday_count;

    IF v_working_days > 0 THEN
      v_expected := v_working_days * v_daily;

      SELECT COALESCE(SUM(te.hours_logged), 0) INTO v_actual
      FROM time_entries te
      WHERE te.staff_id = p_staff_id
        AND te.date_worked BETWEEN v_eff_start AND v_eff_end
        AND te.is_forecast = false;

      v_gap := v_expected - v_actual;

      IF v_gap > 0 THEN
        v_result := v_result || jsonb_build_object(
          'week_start', v_cursor,
          'effective_start', v_eff_start,
          'effective_end', v_eff_end,
          'expected_hours', v_expected,
          'actual_hours', v_actual,
          'gap', v_gap
        );
      END IF;
    END IF;

    v_cursor := v_cursor + 7;
  END LOOP;

  RETURN v_result;
END;
$$;

COMMIT;
