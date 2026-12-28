-- dash_personal (bugs/EMS/dashboard/personal/decisiones.md y plan_v2.md): horas registradas,
-- encargos activos, fondos, histórico propio y contadores de aprobación de la pestaña Personal.
--
-- Objetos nuevos:
--   1. dashboard_internal.staff_engagement_reference(uuid, uuid[])  (interna, sin EXECUTE para la app)
--   2. public.personal_overview_v2(date, date)
--   3. public.personal_history(date, date)
--   4. public.personal_approval_summary()
--
-- public.personal_overview(date, date) NO se toca: queda sin consumidor en el frontend nuevo y
-- permite revertir solo el frontend. No se crea ni modifica ninguna policy de RLS, tabla,
-- columna, índice, trigger ni dato. Las tres RPC derivan la ficha de get_my_staff_id(); ninguna
-- acepta un identificador de persona. Al ser SECURITY DEFINER no pasan por la policy
-- RESTRICTIVE "society scope": todo dato de fondos aplica ese alcance de forma explícita.

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 1. Presupuesto de referencia y horas ejecutadas propias, por conjunto de encargos
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Misma fórmula que los CTE cur_ws / budget_cat / part / part_rank / part_ref y los cortes
-- [inicio, corte] de engagement_overview() (20261215120000). Si allí cambia el reparto, debe
-- cambiar aquí: la suite rpc-dash-personal-overview-v2.sql (V2-05) compara ambas salidas.
CREATE OR REPLACE FUNCTION dashboard_internal.staff_engagement_reference(
  p_staff_id       uuid,
  p_engagement_ids uuid[]
) RETURNS TABLE (engagement_id uuid, reference_hours numeric, executed_hours numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH
  ctx AS (
    SELECT (now() AT TIME ZONE 'America/La_Paz')::date AS today,
           date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date + 6 AS week_fin
  ),
  ex AS (
    SELECT h.engagement_id, h.staff_id, h.date_worked, h.hours_logged, h.exec_category_id
    FROM dashboard_internal.v_execution_hours h
    WHERE h.engagement_id = ANY (p_engagement_ids) AND h.bucket IN ('approved', 'pending')
  ),
  cur_ws AS (
    SELECT DISTINCT ON (aw.engagement_id) aw.engagement_id, aw.wo_id
    FROM public.activity_worksheets aw
    JOIN public.work_orders wo ON wo.wo_id = aw.wo_id AND wo.engagement_id = aw.engagement_id
    WHERE aw.engagement_id = ANY (p_engagement_ids)
      AND wo.approval_status = 'Approved' AND aw.status = 'approved'
    ORDER BY aw.engagement_id, aw.version DESC, aw.updated_at DESC, aw.id DESC
  ),
  budget_cat AS (
    SELECT c.engagement_id, bl.category_id, SUM(bl.budgeted_hours) AS budget_hours
    FROM cur_ws c
    JOIN public.wo_budget_lines bl ON bl.wo_id = c.wo_id
    GROUP BY c.engagement_id, bl.category_id
  ),
  part AS (
    SELECT ex.engagement_id, ex.staff_id,
           MIN(ex.exec_category_id::text)::uuid AS exec_category_id
    FROM ex
    JOIN cur_ws c ON c.engagement_id = ex.engagement_id
    GROUP BY ex.engagement_id, ex.staff_id
    HAVING SUM(ex.hours_logged) > 0
  ),
  part_rank AS (
    SELECT p.engagement_id, p.staff_id, p.exec_category_id,
           row_number() OVER w_order AS rn,
           count(*)     OVER w_all   AS n
    FROM part p
    WINDOW w_all   AS (PARTITION BY p.engagement_id,
                                    COALESCE(p.exec_category_id, '00000000-0000-0000-0000-000000000000'::uuid)),
           w_order AS (PARTITION BY p.engagement_id,
                                    COALESCE(p.exec_category_id, '00000000-0000-0000-0000-000000000000'::uuid)
                       ORDER BY p.staff_id)
  ),
  -- La persona se filtra DESPUÉS del reparto.
  mine_ref AS (
    SELECT pr.engagement_id,
           CASE WHEN COALESCE(bc.budget_hours, 0) > 0 THEN
             ((round(bc.budget_hours * 100)::bigint / pr.n)
               + CASE WHEN pr.rn <= (round(bc.budget_hours * 100)::bigint % pr.n) THEN 1 ELSE 0 END) / 100.0
           END AS reference_hours
    FROM part_rank pr
    LEFT JOIN budget_cat bc
      ON bc.engagement_id = pr.engagement_id AND bc.category_id = pr.exec_category_id
    WHERE pr.staff_id = p_staff_id
  ),
  -- Una sola pasada por las horas para los cortes y las ejecutadas (nada de subconsultas por encargo).
  first_exec AS (
    SELECT ex.engagement_id, MIN(ex.date_worked) AS first_date FROM ex GROUP BY ex.engagement_id
  ),
  bounds AS (
    SELECT e.engagement_id,
           COALESCE(e.start_date, fe.first_date, ctx.today) AS inicio,
           LEAST(ctx.week_fin, COALESCE(e.end_date, ctx.week_fin)) AS corte
    FROM public.engagements e
    CROSS JOIN ctx
    LEFT JOIN first_exec fe ON fe.engagement_id = e.engagement_id
    WHERE e.engagement_id = ANY (p_engagement_ids)
  ),
  mine_exec AS (
    SELECT b.engagement_id, SUM(ex.hours_logged) AS hours
    FROM bounds b
    JOIN ex ON ex.engagement_id = b.engagement_id AND ex.staff_id = p_staff_id
           AND ex.date_worked BETWEEN b.inicio AND GREATEST(b.inicio, b.corte)
    GROUP BY b.engagement_id
  )
  SELECT b.engagement_id,
         mr.reference_hours,
         COALESCE(me.hours, 0) AS executed_hours
  FROM bounds b
  LEFT JOIN mine_ref mr ON mr.engagement_id = b.engagement_id
  LEFT JOIN mine_exec me ON me.engagement_id = b.engagement_id
$$;

REVOKE ALL ON FUNCTION dashboard_internal.staff_engagement_reference(uuid, uuid[]) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION dashboard_internal.staff_engagement_reference(uuid, uuid[]) IS 'dash_personal: presupuesto de referencia personal y horas ejecutadas propias (approved + pending) por encargo, con la misma fórmula de reparto y los mismos cortes de "Encargo completo" que engagement_overview(). reference_hours NULL = sin presupuesto vigente, sin participación o categoría con 0 h. Solo la llaman RPC SECURITY DEFINER.';

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 2. personal_overview_v2
-- ═══════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.personal_overview_v2(
  p_history_start date,
  p_history_end   date
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id        uuid;
  v_today           date;
  v_week_start      date;
  v_operational_end date;
  v_meta            jsonb;
  v_eligible        uuid[];
  v_result          jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.personal.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.personal.read';
  END IF;
  IF p_history_start IS NULL OR p_history_end IS NULL OR p_history_start > p_history_end THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;

  v_today           := ((now() AT TIME ZONE 'America/La_Paz')::date);
  v_week_start      := date_trunc('week', v_today)::date;
  v_operational_end := v_week_start + 27;
  v_staff_id        := public.get_my_staff_id();

  v_meta := jsonb_build_object(
    'has_staff_record', v_staff_id IS NOT NULL,
    'today', v_today,
    'current_week_start', v_week_start,
    'operational_end', v_operational_end,
    'history_start', p_history_start,
    'history_end', p_history_end,
    'generated_at', now()
  );

  IF v_staff_id IS NULL THEN
    RETURN jsonb_build_object(
      'meta', v_meta,
      'hours_chart_weeks', '[]'::jsonb,
      'assigned_engagements', '[]'::jsonb,
      'assignments', '[]'::jsonb,
      'compliance_weeks', '[]'::jsonb,
      'period_compliance_weeks', '[]'::jsonb,
      'fund_requests', '[]'::jsonb
    );
  END IF;

  -- Encargos elegibles: activos, aprobados (estado efectivo 4/5) y con al menos una
  -- asignación propia vigente o futura. Una fila por engagement_id.
  SELECT COALESCE(array_agg(e.engagement_id), '{}'::uuid[])
    INTO v_eligible
  FROM public.engagements e
  LEFT JOIN public.work_orders wo ON wo.engagement_id = e.engagement_id
  WHERE e.status = 'active'
    AND public.effective_engagement_state(
          e.engagement_state_override, e.work_order_required, wo.wo_id,
          wo.approval_status, wo.risk_status, wo.approved_at,
          e.funcion, e.partner_approval_status) IN (4, 5)
    AND EXISTS (
      SELECT 1 FROM public.engagement_assignments ea
      WHERE ea.engagement_id = e.engagement_id
        AND ea.staff_id = v_staff_id
        AND ea.deleted_at IS NULL
        AND ea.status <> 'CANCELLED'
        AND ea.end_date >= v_today);

  v_result := (
  WITH
  -- ── Gráfica: semana actual y las tres anteriores, por encargo y estado ──────────────────
  chart_base AS (
    SELECT v_week_start + (gs * 7) AS week_start FROM generate_series(-3, 0) gs
  ),
  chart_hours AS (
    SELECT date_trunc('week', h.date_worked)::date AS week_start, h.engagement_id, h.bucket,
           SUM(h.hours_logged) AS hours
    FROM dashboard_internal.v_execution_hours h
    WHERE h.staff_id = v_staff_id
      AND h.date_worked BETWEEN v_week_start - 21 AND v_week_start + 6
    GROUP BY 1, 2, 3
    HAVING SUM(h.hours_logged) > 0
  ),
  chart_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'week_start', cb.week_start,
      'week_end', cb.week_start + 6,
      'items', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'engagement_id', ch.engagement_id,
          'engagement_code', e.engagement_code,
          'engagement_name', e.engagement_name,
          'client_short_name', cl.short_name,
          'client_legal_name', cl.client_legal_name,
          'function_code', e.funcion,
          'bucket', ch.bucket,
          'hours', ch.hours
        ) ORDER BY e.engagement_code NULLS LAST, ch.engagement_id, ch.bucket)
        FROM chart_hours ch
        JOIN public.engagements e ON e.engagement_id = ch.engagement_id
        LEFT JOIN public.clients cl ON cl.client_id = e.client_id
        WHERE ch.week_start = cb.week_start
      ), '[]'::jsonb)
    ) ORDER BY cb.week_start), '[]'::jsonb) AS items
    FROM chart_base cb
  ),

  -- ── Encargos asignados (Próximos al cierre y Carga) ─────────────────────────────────────
  assigned_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'engagement_id', e.engagement_id,
      'engagement_code', e.engagement_code,
      'engagement_name', e.engagement_name,
      'client_short_name', cl.short_name,
      'client_legal_name', cl.client_legal_name,
      'function_code', e.funcion,
      'end_date', e.end_date,
      'reference_hours', r.reference_hours,
      'executed_hours', r.executed_hours
    ) ORDER BY e.end_date NULLS LAST, e.engagement_code NULLS LAST, e.engagement_id), '[]'::jsonb) AS items
    FROM dashboard_internal.staff_engagement_reference(v_staff_id, v_eligible) r
    JOIN public.engagements e ON e.engagement_id = r.engagement_id
    LEFT JOIN public.clients cl ON cl.client_id = e.client_id
  ),

  -- ── Asignaciones de la ventana operativa (Próximos vencimientos), igual que antes ───────
  assignments_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'assignment_id', ea.assignment_id, 'engagement_id', ea.engagement_id,
      'engagement_code', e.engagement_code, 'engagement_name', e.engagement_name,
      'function_code', e.funcion, 'start_date', ea.start_date, 'end_date', ea.end_date,
      'hours_per_week', ea.hours_per_week, 'status', ea.status
    ) ORDER BY ea.start_date, e.engagement_code NULLS LAST, ea.assignment_id), '[]'::jsonb) AS items
    FROM public.engagement_assignments ea
    JOIN public.engagements e ON e.engagement_id = ea.engagement_id
    WHERE ea.staff_id = v_staff_id
      AND ea.deleted_at IS NULL
      AND ea.status <> 'CANCELLED'
      AND ea.start_date <= v_operational_end
      AND ea.end_date >= v_week_start
  ),

  -- ── Cumplimiento: una base por semana; operativa (-9..+2) y del período elegido ────────
  retro_days_ctx AS (
    SELECT COALESCE(
      (SELECT setting_value::int FROM public.global_settings WHERE setting_key = 'TS_EMPLOYEE_RETRO_DAYS'),
      30
    ) AS retro_days
  ),
  week_base AS (
    SELECT w.week_start, bool_or(w.in_operational) AS in_operational, bool_or(w.in_period) AS in_period
    FROM (
      SELECT v_week_start + (gs * 7) AS week_start, true AS in_operational, false AS in_period
      FROM generate_series(-9, 2) gs
      UNION ALL
      SELECT date_trunc('week', p_history_start)::date + (gs * 7), false, true
      FROM generate_series(0, (p_history_end - date_trunc('week', p_history_start)::date) / 7) gs
    ) w
    GROUP BY w.week_start
  ),
  compliance_period AS (
    SELECT wb.week_start, tp.period_id, tp.submitted_at,
           wb.week_start + 6 + (SELECT retro_days FROM retro_days_ctx) AS deadline
    FROM week_base wb
    LEFT JOIN public.timesheet_periods tp
      ON tp.staff_id = v_staff_id AND tp.week_start_date = wb.week_start
  ),
  compliance_saved AS (
    SELECT wb.week_start, COALESCE(SUM(te.hours_logged), 0) AS saved_hours
    FROM week_base wb
    LEFT JOIN public.time_entries te
      ON te.staff_id = v_staff_id AND te.is_forecast = false
     AND te.date_worked BETWEEN wb.week_start AND wb.week_start + 6
    GROUP BY wb.week_start
  ),
  compliance_approved AS (
    SELECT cp.week_start, COALESCE(SUM(te.hours_logged), 0) AS approved_hours
    FROM compliance_period cp
    LEFT JOIN public.time_entries te
      ON te.period_id = cp.period_id AND te.is_forecast = false
     AND EXISTS (
        SELECT 1 FROM public.timesheet_line_approvals tla
        WHERE tla.period_id = te.period_id AND tla.engagement_id = te.engagement_id
          AND tla.activity_id = te.activity_id AND tla.status = 'approved'
      )
    WHERE cp.period_id IS NOT NULL
    GROUP BY cp.week_start
  ),
  compliance_approval_flags AS (
    SELECT cp.week_start,
      bool_or(tla.status = 'rejected') AS has_rejected,
      COUNT(tla.approval_id) AS approval_count,
      bool_and(tla.status = 'approved') AS all_approved
    FROM compliance_period cp
    LEFT JOIN public.timesheet_line_approvals tla ON tla.period_id = cp.period_id
    WHERE cp.period_id IS NOT NULL
    GROUP BY cp.week_start
  ),
  compliance_review_notes AS (
    SELECT cp.week_start,
      COALESCE(jsonb_agg(jsonb_build_object(
        'approval_id', tla.approval_id,
        'approval_status', tla.status,
        'engagement_id', tla.engagement_id,
        'engagement_code', e.engagement_code,
        'engagement_name', e.engagement_name,
        'activity_id', tla.activity_id,
        'activity_code', ac.activity_code,
        'notes', tla.review_notes
      ) ORDER BY tla.updated_at DESC NULLS LAST, tla.approval_id)
        FILTER (WHERE tla.review_notes IS NOT NULL AND tla.review_notes <> ''), '[]'::jsonb) AS items
    FROM compliance_period cp
    LEFT JOIN public.timesheet_line_approvals tla ON tla.period_id = cp.period_id
    LEFT JOIN public.engagements e ON e.engagement_id = tla.engagement_id
    LEFT JOIN public.activity_codes ac ON ac.activity_id = tla.activity_id
    WHERE cp.period_id IS NOT NULL
    GROUP BY cp.week_start
  ),
  compliance_rows AS (
    SELECT
      wb.week_start, wb.in_operational, wb.in_period,
      jsonb_build_object(
        'week_start', wb.week_start,
        'week_end', wb.week_start + 6,
        'status', CASE
          WHEN wb.week_start > v_week_start THEN 'FUTURE'
          WHEN cp.period_id IS NULL AND COALESCE(cs.saved_hours, 0) = 0 THEN 'NOT_LOGGED'
          WHEN cp.period_id IS NULL AND COALESCE(cs.saved_hours, 0) > 0 THEN 'NOT_SUBMITTED'
          WHEN cp.period_id IS NOT NULL AND cp.submitted_at IS NULL THEN 'DRAFT'
          WHEN cp.period_id IS NOT NULL AND cp.submitted_at IS NOT NULL
               AND COALESCE(caf.has_rejected, false) THEN 'REJECTED'
          WHEN cp.period_id IS NOT NULL AND cp.submitted_at IS NOT NULL
               AND COALESCE(caf.approval_count, 0) > 0 AND COALESCE(caf.all_approved, false) THEN 'APPROVED'
          ELSE 'PENDING'
        END,
        'saved_hours', COALESCE(cs.saved_hours, 0),
        'approved_hours', COALESCE(ca.approved_hours, 0),
        'period_id', cp.period_id,
        'deadline', cp.deadline,
        'submitted_at', cp.submitted_at,
        'review_notes', COALESCE(crn.items, '[]'::jsonb)
      ) AS item
    FROM week_base wb
    LEFT JOIN compliance_period cp ON cp.week_start = wb.week_start
    LEFT JOIN compliance_saved cs ON cs.week_start = wb.week_start
    LEFT JOIN compliance_approved ca ON ca.week_start = wb.week_start
    LEFT JOIN compliance_approval_flags caf ON caf.week_start = wb.week_start
    LEFT JOIN compliance_review_notes crn ON crn.week_start = wb.week_start
  ),
  compliance_json AS (
    SELECT
      COALESCE(jsonb_agg(item ORDER BY week_start) FILTER (WHERE in_operational), '[]'::jsonb) AS operational,
      COALESCE(jsonb_agg(item ORDER BY week_start) FILTER (WHERE in_period), '[]'::jsonb) AS period
    FROM compliance_rows
  ),

  -- ── Fondos: solicitudes propias abiertas, con alcance por sociedad ──────────────────────
  fund_requests_scope AS (
    SELECT fr.*
    FROM public.fund_requests fr
    WHERE fr.requester_staff_id = v_staff_id
      AND fr.status NOT IN ('cerrado', 'cancelado')
      AND (NOT public.is_society_scoped_role()
           OR fr.fund_request_id NOT IN (SELECT public.my_foreign_fund_request_ids()))
  ),
  fr_expenses AS (
    SELECT fre.*
    FROM public.fund_request_expenses fre
    JOIN fund_requests_scope frs ON frs.fund_request_id = fre.fund_request_id
    WHERE NOT public.is_society_scoped_role()
       OR fre.wo_id IN (SELECT public.my_society_wo_ids())
  ),
  fr_currencies AS (
    SELECT frs.fund_request_id, frs.currency AS c FROM fund_requests_scope frs
    UNION
    SELECT fre.fund_request_id, fre.currency FROM fr_expenses fre
  ),
  fr_amounts AS (
    SELECT
      fc.fund_request_id, fc.c AS currency,
      CASE WHEN frs.currency = fc.c THEN frs.total_requested_amount ELSE 0 END AS requested_amount,
      CASE WHEN frs.currency = fc.c THEN frs.total_disbursed_amount ELSE 0 END AS disbursed_amount,
      COALESCE((SELECT SUM(fre.amount) FROM fr_expenses fre
         WHERE fre.fund_request_id = fc.fund_request_id AND fre.currency = fc.c), 0) AS expenses_loaded_amount,
      COALESCE((SELECT SUM(fre.amount) FROM fr_expenses fre
         WHERE fre.fund_request_id = fc.fund_request_id AND fre.currency = fc.c
           AND fre.status IN ('aprobado_gerente', 'revisado_asistente')), 0) AS manager_approved_amount,
      COALESCE((SELECT SUM(fre.amount) FROM fr_expenses fre
         WHERE fre.fund_request_id = fc.fund_request_id AND fre.currency = fc.c
           AND fre.status = 'revisado_asistente'), 0) AS accounting_reviewed_amount
    FROM fr_currencies fc
    JOIN fund_requests_scope frs ON frs.fund_request_id = fc.fund_request_id
  ),
  fr_amounts_json AS (
    SELECT fund_request_id,
      jsonb_agg(jsonb_build_object(
        'currency', currency, 'requested_amount', requested_amount, 'disbursed_amount', disbursed_amount,
        'expenses_loaded_amount', expenses_loaded_amount, 'manager_approved_amount', manager_approved_amount,
        'accounting_reviewed_amount', accounting_reviewed_amount
      ) ORDER BY currency) AS items
    FROM fr_amounts
    GROUP BY fund_request_id
  ),
  fr_expenses_json AS (
    SELECT fund_request_id,
      jsonb_agg(jsonb_build_object(
        'expense_id', fre_id, 'expense_date', expense_date, 'description', description,
        'status', status, 'currency', currency, 'amount', amount,
        'has_attachment', (NULLIF(btrim(attachment_url), '') IS NOT NULL),
        'has_invoice_observation', has_invoice_observation,
        'invoice_observation_notes', invoice_observation_notes,
        'returned_by_assistant', returned_by_assistant,
        'manager_notes', manager_notes,
        'rejection_reason', rejection_reason
      ) ORDER BY expense_date DESC, fre_id) AS items
    FROM fr_expenses
    GROUP BY fund_request_id
  ),
  fund_requests_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'fund_request_id', frs.fund_request_id,
      'request_number', frs.request_number,
      'purpose', frs.purpose,
      'status', frs.status,
      'request_currency', frs.currency,
      'due_back_date', public.fund_request_deadline(frs.expense_period_month),
      'amounts_by_currency', COALESCE(faj.items, '[]'::jsonb),
      'expenses', COALESCE(fej.items, '[]'::jsonb),
      -- Mismas condiciones que la pantalla de gastos (canAddExpenses) y fre_enforce_window.
      'can_add_expenses', COALESCE(
        frs.status = 'fondos_entregados'
        AND frs.disbursed_at IS NOT NULL
        AND v_today <= public.fund_request_deadline(frs.expense_period_month)
        AND NOT EXISTS (SELECT 1 FROM public.fund_request_expenses p
                         WHERE p.fund_request_id = frs.fund_request_id AND p.status = 'pendiente_aprobacion'),
        false)
    ) ORDER BY COALESCE(frs.submitted_at, frs.created_at) DESC, frs.fund_request_id), '[]'::jsonb) AS items
    FROM fund_requests_scope frs
    LEFT JOIN fr_amounts_json faj ON faj.fund_request_id = frs.fund_request_id
    LEFT JOIN fr_expenses_json fej ON fej.fund_request_id = frs.fund_request_id
  )

  SELECT jsonb_build_object(
    'meta', v_meta,
    'hours_chart_weeks', chj.items,
    'assigned_engagements', asj.items,
    'assignments', aj.items,
    'compliance_weeks', cj.operational,
    'period_compliance_weeks', cj.period,
    'fund_requests', frj.items
  )
  FROM chart_json chj
  CROSS JOIN assigned_json asj
  CROSS JOIN assignments_json aj
  CROSS JOIN compliance_json cj
  CROSS JOIN fund_requests_json frj
  );

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.personal_overview_v2(date, date) IS 'dash_personal (plan_v2.md §3, §7): panel operativo propio de la pestaña Personal. staff_id SIEMPRE de get_my_staff_id(). hours_chart_weeks: 4 semanas (actual y 3 anteriores) de dashboard_internal.v_execution_hours por encargo y estado. assigned_engagements: activos, estado efectivo 4/5 y con asignación propia no eliminada, no cancelada y con fin >= hoy; referencia y ejecutadas como Encargo -> Staffing. compliance_weeks: 12 semanas operativas (-9..+2), independientes del período; period_compliance_weeks: las semanas del período. fund_requests: igual que personal_overview() más can_add_expenses, con alcance por sociedad. p_history_* solo afecta a period_compliance_weeks.';

REVOKE ALL ON FUNCTION public.personal_overview_v2(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.personal_overview_v2(date, date) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 3. personal_history
-- ═══════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.personal_history(
  p_start date,
  p_end   date
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id uuid;
  v_through  date;
  v_meta     jsonb;
  v_result   jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.personal.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.personal.read';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;

  -- Domingo de la semana actual de La Paz: tope del historial.
  v_through  := date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date + 6;
  v_staff_id := public.get_my_staff_id();
  v_meta := jsonb_build_object(
    'has_staff_record', v_staff_id IS NOT NULL,
    'history_start', p_start,
    'history_end', p_end,
    'through', v_through
  );

  IF v_staff_id IS NULL THEN
    RETURN jsonb_build_object('meta', v_meta, 'engagements', '[]'::jsonb, 'hours', '[]'::jsonb, 'expenses', '[]'::jsonb);
  END IF;

  v_result := (
  WITH
  own_hours AS (
    SELECT h.engagement_id, h.date_worked, h.hours_logged
    FROM dashboard_internal.v_execution_hours h
    WHERE h.staff_id = v_staff_id AND h.date_worked <= v_through AND h.hours_logged > 0
  ),
  -- El período elige los encargos; para ellos se devuelve todo el historial propio.
  hour_engagements AS (
    SELECT DISTINCT oh.engagement_id FROM own_hours oh WHERE oh.date_worked BETWEEN p_start AND p_end
  ),
  hours_rows AS (
    SELECT oh.engagement_id,
           date_trunc('week', oh.date_worked)::date AS week_start,
           date_trunc('month', oh.date_worked)::date AS month_start,
           SUM(oh.hours_logged) AS hours
    FROM own_hours oh
    JOIN hour_engagements he ON he.engagement_id = oh.engagement_id
    GROUP BY 1, 2, 3
  ),
  -- Gasto enviado alguna vez: nunca borrador; un vencido solo con evidencia de envío.
  own_expenses AS (
    SELECT fre.fre_id, wo.engagement_id, fr.request_number, fre.expense_date, fre.status,
           fre.currency, fre.amount, fre.description
    FROM public.fund_request_expenses fre
    JOIN public.fund_requests fr ON fr.fund_request_id = fre.fund_request_id
    JOIN public.work_orders wo ON wo.wo_id = fre.wo_id
    WHERE fr.requester_staff_id = v_staff_id
      AND fre.expense_date <= v_through
      AND fre.status <> 'borrador'
      AND (fre.status <> 'vencido'
           OR fre.submitted_at IS NOT NULL
           OR EXISTS (SELECT 1 FROM public.fund_request_events ev
                       WHERE ev.fre_id = fre.fre_id
                         AND (ev.action = 'expense_submitted'
                              OR (ev.from_status IS NOT NULL AND ev.from_status <> 'borrador'))))
      AND (NOT public.is_society_scoped_role()
           OR (fr.fund_request_id NOT IN (SELECT public.my_foreign_fund_request_ids())
               AND fre.wo_id IN (SELECT public.my_society_wo_ids())))
  ),
  expense_engagements AS (
    SELECT DISTINCT oe.engagement_id FROM own_expenses oe WHERE oe.expense_date BETWEEN p_start AND p_end
  ),
  expense_rows AS (
    SELECT oe.* FROM own_expenses oe
    JOIN expense_engagements ee ON ee.engagement_id = oe.engagement_id
  ),
  engagement_ids AS (
    SELECT engagement_id FROM hour_engagements
    UNION
    SELECT engagement_id FROM expense_engagements
  )
  SELECT jsonb_build_object(
    'meta', v_meta,
    'engagements', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'engagement_id', e.engagement_id,
        'engagement_code', e.engagement_code,
        'engagement_name', e.engagement_name,
        'client_short_name', cl.short_name,
        'client_legal_name', cl.client_legal_name,
        'function_code', e.funcion
      ) ORDER BY e.engagement_code NULLS LAST, e.engagement_id)
      FROM engagement_ids i
      JOIN public.engagements e ON e.engagement_id = i.engagement_id
      LEFT JOIN public.clients cl ON cl.client_id = e.client_id
    ), '[]'::jsonb),
    'hours', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'engagement_id', engagement_id, 'week_start', week_start, 'month_start', month_start, 'hours', hours
      ) ORDER BY week_start DESC, month_start DESC, engagement_id)
      FROM hours_rows
    ), '[]'::jsonb),
    'expenses', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'fre_id', fre_id, 'engagement_id', engagement_id, 'request_number', request_number,
        'expense_date', expense_date, 'status', status, 'currency', currency, 'amount', amount,
        'description', description
      ) ORDER BY expense_date DESC, fre_id)
      FROM expense_rows
    ), '[]'::jsonb)
  )
  );

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.personal_history(date, date) IS 'dash_personal (plan_v2.md §3, §6.4): historial propio de horas y gastos. p_start/p_end eligen los encargos (con horas propias, o con gastos propios elegibles por expense_date); para ellos devuelve todo el historial propio hasta el domingo de la semana actual. Gastos: todo lo enviado alguna vez (un vencido solo con evidencia de envío), con alcance por sociedad. staff_id SIEMPRE de get_my_staff_id().';

REVOKE ALL ON FUNCTION public.personal_history(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.personal_history(date, date) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 4. personal_approval_summary
-- ═══════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.personal_approval_summary()
RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id uuid;
  v_today    date;
  v_is_admin boolean;
  v_result   jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.personal.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.personal.read';
  END IF;

  v_today    := ((now() AT TIME ZONE 'America/La_Paz')::date);
  v_staff_id := public.get_my_staff_id();
  IF v_staff_id IS NULL THEN
    RETURN jsonb_build_object(
      'has_staff_record', false,
      'timesheets', jsonb_build_object('work_orders', 0, 'people', 0),
      'funds', jsonb_build_object('requests', 0, 'expenses', 0, 'requesters', 0)
    );
  END IF;
  v_is_admin := EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = auth.uid() AND ur.role_key = 'admin');

  v_result := (
  WITH
  -- Horas: pares (boleta, encargo) con línea pendiente de una boleta enviada. El conjunto
  -- aprobable prefiltra; can_approve_timesheet_line() decide, igual que la cola.
  pending_pairs AS (
    SELECT DISTINCT tla.period_id, tla.engagement_id, tp.staff_id
    FROM public.timesheet_line_approvals tla
    JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
    WHERE tla.status = 'pending'
      AND tp.submitted_at IS NOT NULL
      AND (v_is_admin OR tla.engagement_id IN (SELECT public.my_approvable_engagement_ids()))
  ),
  my_pairs AS (
    SELECT p.* FROM pending_pairs p
    WHERE public.can_approve_timesheet_line(auth.uid(), p.period_id, p.engagement_id)
  ),
  hours_count AS (
    SELECT COUNT(DISTINCT wo.wo_id) AS work_orders, COUNT(DISTINCT p.staff_id) AS people
    FROM my_pairs p
    LEFT JOIN public.work_orders wo ON wo.engagement_id = p.engagement_id
  ),
  -- Solicitudes: solo decide el gerente de la OT (OtApprovalList), también si es admin.
  my_requests AS (
    SELECT fr.fund_request_id, fr.requester_staff_id
    FROM public.fund_requests fr
    WHERE fr.status = 'pendiente_aprobacion'
      AND EXISTS (SELECT 1 FROM public.fund_request_work_orders o
                   WHERE o.fund_request_id = fr.fund_request_id
                     AND o.manager_staff_id = v_staff_id
                     AND o.approval_status = 'pendiente')
      AND (NOT public.is_society_scoped_role()
           OR fr.fund_request_id NOT IN (SELECT public.my_foreign_fund_request_ids()))
  ),
  -- Gastos: el admin decide todos; el gerente, los de su OT con la ventana abierta.
  my_expenses AS (
    SELECT fre.fre_id, fr.requester_staff_id
    FROM public.fund_request_expenses fre
    JOIN public.fund_requests fr ON fr.fund_request_id = fre.fund_request_id
    WHERE fre.status = 'pendiente_aprobacion'
      AND (v_is_admin
           OR (fr.status = 'fondos_entregados'
               AND fr.disbursed_at IS NOT NULL
               AND v_today <= public.fund_request_deadline(fr.expense_period_month)
               AND EXISTS (SELECT 1 FROM public.fund_request_work_orders o
                            WHERE o.fund_request_id = fre.fund_request_id
                              AND o.wo_id = fre.wo_id
                              AND o.manager_staff_id = v_staff_id)))
      AND (NOT public.is_society_scoped_role()
           OR (fr.fund_request_id NOT IN (SELECT public.my_foreign_fund_request_ids())
               AND fre.wo_id IN (SELECT public.my_society_wo_ids())))
  )
  SELECT jsonb_build_object(
    'has_staff_record', true,
    'timesheets', jsonb_build_object('work_orders', hc.work_orders, 'people', hc.people),
    'funds', jsonb_build_object(
      'requests', (SELECT COUNT(*) FROM my_requests),
      'expenses', (SELECT COUNT(*) FROM my_expenses),
      'requesters', (SELECT COUNT(*) FROM (
                       SELECT requester_staff_id FROM my_requests
                       UNION
                       SELECT requester_staff_id FROM my_expenses) u)
    )
  )
  FROM hours_count hc
  );

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.personal_approval_summary() IS 'dash_personal (plan_v2.md §6.5): contadores de lo que el usuario actual puede decidir (OT y personas con horas pendientes; solicitudes, gastos y solicitantes de fondos). Solo números: no expone nombres ni identificadores de terceros.';

REVOKE ALL ON FUNCTION public.personal_approval_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.personal_approval_summary() TO authenticated, service_role;
