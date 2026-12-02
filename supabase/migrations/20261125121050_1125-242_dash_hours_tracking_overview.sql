-- FEAT 1125-242: pestaña «Seguimiento de horas» del Panel de Control (bugs/1125-242/plan_v2.md).
--
-- Un único RPC SECURITY DEFINER, `hours_tracking_overview(date, date, uuid)`, alimenta toda la pestaña en un
-- round-trip, con un permiso propio (`dashboard.hours_tracking.read`) y dos auxiliares internos. No modifica
-- `personal_overview`, `get_week_statuses`, `is_hours_approver_of` ni ninguna policy de RLS.
--
-- Audiencia (diez roles, alcance `firm`): admin; Socios (senior_partner, partner, risk_partner, director);
-- Contabilidad/Cobranzas (accounting_manager, accounting_analyst, collections_analyst); Talento Humano
-- (hr_manager, hr_analyst). Cualquiera de ellos puede elegir una sociedad o «Toda la firma».
--
-- Nada de esto se aplica aquí a ningún Supabase real: solo se crea el archivo.

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 1. Permiso dashboard.hours_tracking.read + 10 concesiones
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- display_order 93 sigue al 92, el último usado (20261009120000_rls_carril_b.sql, work_order.risk.emergency_sign).
INSERT INTO public.authorization_permissions (permission_key, module_key, action_key, label_key, display_order)
VALUES ('dashboard.hours_tracking.read', 'dashboard', 'hours_tracking.read', 'authz.perm.dashboard.hours_tracking.read', 93)
ON CONFLICT (permission_key) DO UPDATE
  SET module_key = EXCLUDED.module_key,
      action_key = EXCLUDED.action_key,
      label_key  = EXCLUDED.label_key;

INSERT INTO public.authorization_role_permissions (role_key, permission_key, scope_key) VALUES
  ('admin',               'dashboard.hours_tracking.read', 'firm'),
  ('senior_partner',      'dashboard.hours_tracking.read', 'firm'),
  ('partner',             'dashboard.hours_tracking.read', 'firm'),
  ('risk_partner',        'dashboard.hours_tracking.read', 'firm'),
  ('director',            'dashboard.hours_tracking.read', 'firm'),
  ('accounting_manager',  'dashboard.hours_tracking.read', 'firm'),
  ('accounting_analyst',  'dashboard.hours_tracking.read', 'firm'),
  ('collections_analyst', 'dashboard.hours_tracking.read', 'firm'),
  ('hr_manager',          'dashboard.hours_tracking.read', 'firm'),
  ('hr_analyst',          'dashboard.hours_tracking.read', 'firm')
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 2. Auxiliares internos (solo los usa el RPC: ni anon ni authenticated pueden llamarlos)
-- ═══════════════════════════════════════════════════════════════════════════════════════

-- Estado de vencimiento de una semana (lunes) vista desde `p_today`: la semana actual se debe desde el viernes
-- (`pending`); toda semana anterior está vencida (`overdue`); en otro caso NULL (aún no se debe). Recibe el día
-- por parámetro para poder probarlo sin falsear now().
CREATE OR REPLACE FUNCTION public.hours_tracking_due_state(p_week_start date, p_today date)
RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    WHEN p_week_start < date_trunc('week', p_today::timestamp)::date THEN 'overdue'
    WHEN p_week_start = date_trunc('week', p_today::timestamp)::date
         AND EXTRACT(ISODOW FROM p_today)::integer >= 5 THEN 'pending'
    ELSE NULL
  END
$$;

-- Fecha desde la que el seguimiento reclama boletas: ajuste TS_TRACKING_START_DATE (mismo regex y mismo cast
-- protegido que notif_timesheet_window_start()), 2026-11-01 si está vacío o es inválido, y adelantada al lunes
-- siguiente cuando no cae lunes (la primera semana COMPLETA): 2026-11-01 -> 2026-11-02.
CREATE OR REPLACE FUNCTION public.hours_tracking_start_date()
RETURNS date
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_raw   text;
  v_start date;
BEGIN
  SELECT setting_value INTO v_raw
    FROM public.global_settings WHERE setting_key = 'TS_TRACKING_START_DATE';

  IF btrim(COALESCE(v_raw, '')) ~ '^\d{4}-\d{2}-\d{2}$' THEN
    BEGIN
      v_start := btrim(v_raw)::date;
    EXCEPTION WHEN OTHERS THEN
      -- '2026-02-31' pasa el regex y revienta al castear: cae al valor por defecto.
      v_start := NULL;
    END;
  END IF;

  v_start := COALESCE(v_start, DATE '2026-11-01');

  IF EXTRACT(ISODOW FROM v_start)::integer <> 1 THEN
    v_start := v_start + (8 - EXTRACT(ISODOW FROM v_start)::integer);
  END IF;

  RETURN v_start;
END;
$$;

REVOKE ALL ON FUNCTION public.hours_tracking_due_state(date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hours_tracking_start_date() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.hours_tracking_due_state(date, date) IS '1125-242: estado de vencimiento de una semana (lunes) vista desde p_today. overdue = semana anterior a la de p_today; pending = semana de p_today desde el viernes (ISODOW >= 5); NULL = aún no se debe. Interna de hours_tracking_overview().';
COMMENT ON FUNCTION public.hours_tracking_start_date() IS '1125-242: inicio del seguimiento = global_settings.TS_TRACKING_START_DATE (regex + cast protegido, igual que notif_timesheet_window_start()), 2026-11-01 si vacío o inválido, adelantado al lunes siguiente si no cae lunes. Interna de hours_tracking_overview().';

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 3. hours_tracking_overview() -- RPC principal
-- ═══════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.hours_tracking_overview(
  p_start      date,
  p_end        date,
  p_society_id uuid DEFAULT NULL  -- NULL = toda la firma
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_today           date;
  v_tracking_start  date;
  v_from            date;  -- inicio efectivo del seguimiento de envío: max(p_start, inicio del seguimiento)
  v_to              date;  -- fin efectivo del seguimiento de envío: min(p_end, hoy)
  v_w0              date;  -- lunes de la primera semana evaluada
  v_wn              date;  -- lunes de la última semana evaluada
  v_default_society uuid;
  v_result          jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.hours_tracking.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.hours_tracking.read';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;

  v_today          := (now() AT TIME ZONE 'America/La_Paz')::date;
  v_tracking_start := public.hours_tracking_start_date();
  v_from           := GREATEST(p_start, v_tracking_start);
  v_to             := LEAST(p_end, v_today);
  v_w0             := date_trunc('week', v_from::timestamp)::date;
  v_wn             := date_trunc('week', v_to::timestamp)::date;
  v_default_society := (SELECT s.society_id FROM public.staff s WHERE s.staff_id = public.get_my_staff_id());

  v_result := (
  WITH
  -- ── Bloque 1: horas ejecutadas APROBADAS por práctica del encargo, Cliente vs Administrativas ──
  -- Aprobada = existe una línea 'approved' para (período, encargo, actividad), igual que personal_overview.
  -- Incluye aprobaciones importadas y las aprobadas que conserva una semana reabierta. funcion NULL se excluye.
  hours_rows AS (
    SELECT pr.code AS practica_code, pr.name AS practica_name,
           COALESCE(SUM(te.hours_logged) FILTER (WHERE e.funcion = 1), 0) AS client_hours,
           COALESCE(SUM(te.hours_logged) FILTER (WHERE e.funcion IN (0, 2, 3)), 0) AS admin_hours
    FROM public.time_entries te
    JOIN public.engagements e ON e.engagement_id = te.engagement_id
    LEFT JOIN public.practicas pr ON pr.code = e.practica
    WHERE te.is_forecast = false
      AND te.date_worked BETWEEN p_start AND p_end
      AND e.funcion IN (0, 1, 2, 3)
      AND (p_society_id IS NULL OR e.society_id = p_society_id)
      AND EXISTS (
        SELECT 1 FROM public.timesheet_line_approvals tla
        WHERE tla.period_id = te.period_id AND tla.engagement_id = te.engagement_id
          AND tla.activity_id = te.activity_id AND tla.status = 'approved'
      )
    GROUP BY pr.code, pr.name
  ),
  hours_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'practica_code', practica_code, 'practica_name', practica_name,
      'client_hours', client_hours, 'admin_hours', admin_hours
    ) ORDER BY practica_code NULLS LAST), '[]'::jsonb) AS items
    FROM hours_rows
  ),

  -- ── Bloque 2: envío de boletas (todo por conjuntos, sin bucle por persona) ─────────────────────
  -- Población: personal ACTIVO con cuenta, no eliminado, de la sociedad pedida, cuyo rol carga horas (espejo de
  -- #434: el rol tiene timesheet.create). Inactivo = dado de baja: ya no puede iniciar sesión ni ponerse al día,
  -- así que no se lo reclama (bajas de la ventana de migración, 2026-12-01). Las líneas pendientes que dejó
  -- siguen contando en el bloque 3: el aprobador todavía las tiene que resolver. is_active es nullable: NULL
  -- (filas heredadas) cuenta como activo, igual que notify_staff_events(); solo false explícito queda fuera.
  people AS (
    SELECT s.staff_id, s.first_name, s.last_name, s.society_id, s.practica_id, s.hire_date, s.termination_date
    FROM public.staff s
    WHERE s.deleted_at IS NULL
      AND s.is_active IS NOT FALSE
      AND s.auth_user_id IS NOT NULL
      AND (p_society_id IS NULL OR s.society_id = p_society_id)
      AND EXISTS (
        SELECT 1
        FROM public.user_roles ur
        JOIN public.authorization_role_permissions rp ON rp.role_key = ur.role_key
        WHERE ur.user_id = s.auth_user_id AND rp.permission_key = 'timesheet.create'
      )
  ),
  -- Lunes de las semanas evaluadas (aritmética entera: sin husos ni DST).
  weeks AS (
    SELECT (v_w0 + (g * 7)) AS w
    FROM generate_series(0, (v_wn - v_w0) / 7) g
    WHERE v_w0 <= v_wn
  ),
  -- Semanas con empleo: existe al menos un día hábil (lunes a viernes) común a [v_from, p_end] y al vínculo
  -- (hire/termination), es decir, la INTERSECCIÓN de las tres ventanas no está vacía (review 1125-242 it.1, R8).
  -- Fecha NULL = sin límite. Aquí aún no se aplica el vencimiento: define a quién se «sigue».
  emp_weeks AS (
    SELECT p.staff_id, wk.w
    FROM people p
    CROSS JOIN weeks wk
    WHERE GREATEST(wk.w, v_from, COALESCE(p.hire_date, '-infinity'::date))
       <= LEAST(wk.w + 4, p_end, COALESCE(p.termination_date, 'infinity'::date))
  ),
  due_weeks AS (
    SELECT ew.staff_id, ew.w, public.hours_tracking_due_state(ew.w, v_today) AS deadline_state
    FROM emp_weeks ew
    WHERE public.hours_tracking_due_state(ew.w, v_today) IS NOT NULL
  ),
  due_periods AS (
    SELECT dw.staff_id, dw.w, dw.deadline_state, tp.period_id, tp.submitted_at
    FROM due_weeks dw
    LEFT JOIN public.timesheet_periods tp
      ON tp.staff_id = dw.staff_id AND tp.week_start_date = dw.w
  ),
  period_flags AS (
    SELECT tla.period_id, bool_or(tla.status = 'rejected') AS has_rejected
    FROM public.timesheet_line_approvals tla
    WHERE tla.period_id IN (SELECT dp.period_id FROM due_periods dp WHERE dp.period_id IS NOT NULL)
    GROUP BY tla.period_id
  ),
  week_saved AS (
    SELECT te.staff_id, date_trunc('week', te.date_worked::timestamp)::date AS w,
           SUM(te.hours_logged) AS saved_hours
    FROM public.time_entries te
    WHERE te.is_forecast = false
      AND te.date_worked BETWEEN v_w0 AND (v_wn + 6)
      AND te.staff_id IN (SELECT p.staff_id FROM people p)
    GROUP BY te.staff_id, date_trunc('week', te.date_worked::timestamp)::date
  ),
  -- Estado de la semana con el orden del CASE de personal_overview: sin período, o período sin submitted_at
  -- (borrador o semana reabierta) -> no enviada; enviada con alguna línea rechazada -> rechazada; el resto
  -- (pendiente, aprobada, importada) se considera enviado y NO se debe.
  week_status AS (
    SELECT dp.staff_id, dp.w, dp.deadline_state, COALESCE(ws.saved_hours, 0) AS saved_hours,
      CASE
        WHEN dp.period_id IS NULL OR dp.submitted_at IS NULL THEN 'not_submitted'
        WHEN COALESCE(pf.has_rejected, false) THEN 'rejected'
        ELSE NULL
      END AS kind
    FROM due_periods dp
    LEFT JOIN period_flags pf ON pf.period_id = dp.period_id
    LEFT JOIN week_saved ws ON ws.staff_id = dp.staff_id AND ws.w = dp.w
  ),
  owed_weeks AS (
    SELECT * FROM week_status WHERE kind IS NOT NULL
  ),
  owed_person AS (
    SELECT ow.staff_id,
           COUNT(*) AS owed_count,
           COUNT(*) FILTER (WHERE ow.deadline_state = 'overdue') AS overdue_count,
           jsonb_agg(jsonb_build_object(
             'week_start', ow.w, 'kind', ow.kind,
             'deadline_state', ow.deadline_state, 'saved_hours', ow.saved_hours
           ) ORDER BY ow.w) AS weeks
    FROM owed_weeks ow
    GROUP BY ow.staff_id
  ),
  people_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'staff_id', p.staff_id,
      'full_name', btrim(p.first_name || ' ' || p.last_name),
      'society_name', so.name,
      'practica_name', pr.name,
      'owed_count', op.owed_count,
      'overdue_count', op.overdue_count,
      'weeks', op.weeks
    ) ORDER BY op.overdue_count DESC, op.owed_count DESC, btrim(p.first_name || ' ' || p.last_name), p.staff_id), '[]'::jsonb) AS items
    FROM owed_person op
    JOIN people p ON p.staff_id = op.staff_id
    LEFT JOIN public.society so ON so.society_id = p.society_id
    LEFT JOIN public.practicas pr ON pr.practica_id = p.practica_id
  ),
  submission_summary AS (
    SELECT
      (SELECT COUNT(DISTINCT ew.staff_id) FROM emp_weeks ew) AS tracked_people,
      (SELECT COUNT(*) FROM owed_person) AS with_owed_weeks
  ),

  -- ── Bloque 3: líneas de aprobación ─────────────────────────────────────────────────────────────
  -- Una fila por línea (nunca se une con las entradas diarias). Base: líneas de boletas enviadas, más las
  -- aprobadas que conserva una semana reabierta (sus hermanas pendientes/rechazadas no cuentan).
  approval_lines AS (
    SELECT tla.approval_id, tla.status, tla.engagement_id, tp.period_id, tp.staff_id, tp.submitted_at
    FROM public.timesheet_line_approvals tla
    JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
    JOIN public.engagements e ON e.engagement_id = tla.engagement_id
    WHERE tp.week_start_date BETWEEN date_trunc('week', p_start::timestamp)::date AND p_end
      AND (p_society_id IS NULL OR e.society_id = p_society_id)
      AND (tp.submitted_at IS NOT NULL OR tla.status = 'approved')
  ),
  line_counts AS (
    SELECT COUNT(*) FILTER (WHERE status = 'approved') AS approved,
           COUNT(*) FILTER (WHERE status = 'rejected') AS rejected,
           COUNT(*) FILTER (WHERE status = 'pending')  AS pending
    FROM approval_lines
  ),
  pending_lines AS (
    SELECT al.* FROM approval_lines al WHERE al.status = 'pending' AND al.submitted_at IS NOT NULL
  ),
  -- Aprobador responsable, calculado por ENCARGO distinto (no por línea). Cliente: Gerente si es elegible, si
  -- no Socio elegible. No-Cliente: solo el Gerente (Aprobador de horas) elegible. NULL = «Sin responsable».
  responsible AS (
    SELECT e.engagement_id,
      CASE
        WHEN COALESCE(e.funcion, 1) = 1 THEN
          CASE WHEN public.is_hours_approver_of(e.manager_id, e.engagement_id) THEN e.manager_id
               WHEN public.is_hours_approver_of(e.partner_id, e.engagement_id) THEN e.partner_id
          END
        ELSE
          CASE WHEN public.is_hours_approver_of(e.manager_id, e.engagement_id) THEN e.manager_id END
      END AS approver_staff_id
    FROM public.engagements e
    WHERE e.engagement_id IN (SELECT pl.engagement_id FROM pending_lines pl)
  ),
  approver_rows AS (
    SELECT r.approver_staff_id,
           COUNT(DISTINCT pl.staff_id)  AS distinct_users,
           COUNT(DISTINCT pl.period_id) AS weekly_timesheets,
           COUNT(*)                     AS pending_lines,
           (MIN(pl.submitted_at) AT TIME ZONE 'America/La_Paz')::date AS oldest_pending_since
    FROM pending_lines pl
    JOIN responsible r ON r.engagement_id = pl.engagement_id
    GROUP BY r.approver_staff_id
  ),
  approver_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'approver_staff_id', ar.approver_staff_id,
      'approver_name', CASE WHEN s.staff_id IS NULL THEN NULL ELSE btrim(s.first_name || ' ' || s.last_name) END,
      'distinct_users', ar.distinct_users,
      'weekly_timesheets', ar.weekly_timesheets,
      'pending_lines', ar.pending_lines,
      'oldest_pending_since', ar.oldest_pending_since
    ) ORDER BY ar.pending_lines DESC, ar.approver_staff_id NULLS LAST), '[]'::jsonb) AS items
    FROM approver_rows ar
    LEFT JOIN public.staff s ON s.staff_id = ar.approver_staff_id
  ),

  societies_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('society_id', so.society_id, 'name', so.name)
                              ORDER BY so.name, so.society_id), '[]'::jsonb) AS items
    FROM public.society so
    WHERE so.is_active
  )

  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'today', v_today,
      'range_start', p_start,
      'range_end', p_end,
      'tracking_start', v_tracking_start,
      'society_id', p_society_id,
      'default_society_id', v_default_society,
      'societies', sj.items
    ),
    'hours_by_practice', hj.items,
    'submission', jsonb_build_object(
      'summary', jsonb_build_object(
        'tracked_people', ss.tracked_people,
        'up_to_date', ss.tracked_people - ss.with_owed_weeks,
        'with_owed_weeks', ss.with_owed_weeks
      ),
      'people', pj.items
    ),
    'approvals', jsonb_build_object(
      'lines', jsonb_build_object('approved', lc.approved, 'rejected', lc.rejected, 'pending', lc.pending),
      'by_approver', aj.items
    )
  )
  FROM societies_json sj
  CROSS JOIN hours_json hj
  CROSS JOIN submission_summary ss
  CROSS JOIN people_json pj
  CROSS JOIN line_counts lc
  CROSS JOIN approver_json aj
  );

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.hours_tracking_overview(date, date, uuid) IS '1125-242 (plan_v2.md): pestaña «Seguimiento de horas» del Panel de Control, un payload por round-trip. Gate: dashboard.hours_tracking.read (diez roles, alcance firm; SECURITY DEFINER, solo agregados y nombres, sin importes). p_society_id NULL = toda la firma. Horas: solo APROBADAS (línea approved del mismo período/encargo/actividad, incluidas importadas y las que conserva una semana reabierta), no pronóstico, date_worked en [p_start, p_end]; Cliente = engagements.funcion 1, Administrativas = 0/2/3, funcion NULL excluida; la práctica y la sociedad son las del ENCARGO (practica_code NULL = «Sin práctica»). Envío: personal activo (is_active distinto de false; NULL heredado = activo) con cuenta, no eliminado, de la sociedad de su ficha, con rol que tenga timesheet.create (#434); semanas lunes-domingo desde max(p_start, TS_TRACKING_START_DATE -> lunes, por defecto 2026-11-01) hasta min(p_end, hoy La Paz) con al menos un día hábil dentro del vínculo (hire_date/termination_date NULL = sin límite); la semana actual se debe desde el viernes (pending) y las anteriores están vencidas (overdue). Estado de semana como personal_overview: sin período o sin submitted_at (borrador, reabierta) = not_submitted; enviada con una línea rechazada = rejected; el resto cuenta como enviada. Cada persona se cuenta una vez. Aprobaciones: una fila por línea de boletas enviadas más las aprobadas de semanas reabiertas, atribuidas a la sociedad del encargo; aprobador responsable por encargo distinto con is_hours_approver_of (Cliente: Gerente elegible, si no Socio elegible; no-Cliente: Gerente elegible; si no, NULL = sin responsable); oldest_pending_since = fecha (La Paz) del envío vigente más antiguo con líneas pendientes. Atribuye con el estado ACTUAL (aprobador, sociedad del empleado): no reconstruye historia.';

REVOKE ALL ON FUNCTION public.hours_tracking_overview(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hours_tracking_overview(date, date, uuid) TO authenticated, service_role;
