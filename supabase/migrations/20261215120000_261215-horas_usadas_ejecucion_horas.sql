-- 261215-horas_usadas: una sola definición de «horas ejecutadas» para el Dashboard
-- (bugs/EMS_implementado/dashboard/261215-horas_usadas/plan_v2.md §3, §6 y §7; decisiones
-- D1–D58 en decisiones.md y plan_v2.md §2).
--
--   Ejecutadas = aprobadas + pendientes de boletas enviadas, contadas una vez.
--
-- Contenido, en orden (repetible: CREATE OR REPLACE / REVOKE / GRANT en todo el archivo):
--   1. Esquema dashboard_internal (sin USAGE para PUBLIC/anon/authenticated).
--   2. Vistas v_exec_category_map, v_partner_budget_category y v_execution_hours
--      (security_invoker; solo las leen las RPC SECURITY DEFINER; REVOKE ALL).
--   3. can_read_engagement_dashboard(uuid): los roles ita/tax manager y ita/tax senior entran
--      por manager_id o encargado_id (D43/D52); designados solo como especialista pierden acceso.
--   4. list_dashboard_engagements(p_include_finalized boolean DEFAULT false) (D44).
--   5. engagement_overview(uuid, date, date): misma firma, cuerpo nuevo. Ambas fechas NULL =
--      encargo completo (§3.2).
--   6. engagement_hours_detail(uuid, date, date): el detalle y el Excel leen de la misma vista.
--   6b. engagement_hours_export(uuid, date, date): datos del Excel del detalle (encabezado,
--      presupuesto por categoría y una fila por carga con estado, revisor y fecha de revisión).
--   7. portfolio_overview, partner_overview y partner_overview_engagements: misma firma, los
--      CTE de horas pasan a leer la vista (plan §7.4). Bloque entregado por separado.
--      portfolio_overview además trae tax_id y short_name en filters.clients (selector de
--      cliente buscable) y display_order en cada fila de staffing (orden por categoría).
--   8. COMMENT / REVOKE ALL FROM PUBLIC, anon / GRANT EXECUTE a authenticated, service_role.
--
-- DEPENDENCIAS: public.latest_exchange_rate() (20260915130000_dash_socio_partner_overview),
-- public.is_firm_hours_reader() / my_responsible_engagement_ids() (20261012190000_rls_carril_b3d_
-- horas, solo las usa la suite) y las tres migraciones dash_* que esta redefine. Va después de
-- todas ellas.
--
-- Política de migraciones del repo (docs/operations.md, «Migration policy»): se edita en su sitio
-- lo ya existente, pero este archivo es la excepción D53 (plan_v2.md): una migración propia para
-- todo el issue, porque el cuerpo de las cuatro RPC y las vistas nuevas se prueban juntos.
-- RLS: ninguna política cambia. No hay tablas, columnas, índices ni datos modificados.
--
-- Nada de esto se aplica aquí a ningún Supabase real (ni Lovable, ni Dev 2.0, ni Test): solo se
-- crea el archivo. La prueba se hace aparte (harness local y ../EMS_Dev_Supabase/).

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 1. Esquema interno
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Sin USAGE para los roles de la API: PostgREST no expone el esquema (no está en db-schemas) y
-- aunque lo estuviera, authenticated/anon no podrían resolver ningún objeto dentro. Las RPC
-- SECURITY DEFINER corren como el dueño, que sí lo ve.

CREATE SCHEMA IF NOT EXISTS dashboard_internal;
REVOKE ALL ON SCHEMA dashboard_internal FROM PUBLIC, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 2. Vistas internas (plan_v2.md §3.1)
-- ═══════════════════════════════════════════════════════════════════════════════════════

-- 2a. Mapa práctica del encargo × categoría de la persona -> categoría de ejecución.
-- Mismo criterio que CAR (20260917160000, CTE `hours`): `staff.category_id` está atado a la
-- práctica DE LA PERSONA y `wo_budget_lines.category_id` a la del ENCARGO; la hora se re-mapea
-- a la categoría homónima de la práctica del encargo. La comparación ignora mayúsculas y
-- separadores ('Semi-Senior' de AUD == 'Semi Senior' del resto del catálogo). Orden: nombre
-- exacto, display_order, category_id (determinista). Una fila por (práctica, categoría); se
-- calcula una vez por consulta y no una vez por hora.
CREATE OR REPLACE VIEW dashboard_internal.v_exec_category_map
WITH (security_invoker = true) AS
SELECT DISTINCT ON (pr.code, sc.category_id)
       pr.code            AS practica_code,
       sc.category_id     AS staff_category_id,
       ec.category_id     AS exec_category_id
FROM public.practicas pr
JOIN public.categories ec ON ec.practica_id = pr.practica_id
JOIN public.categories sc
  ON regexp_replace(lower(ec.category_name), '[^a-z0-9]', '', 'g')
   = regexp_replace(lower(sc.category_name), '[^a-z0-9]', '', 'g')
ORDER BY pr.code, sc.category_id,
         (ec.category_name = sc.category_name) DESC, ec.display_order, ec.category_id;

-- 2b. Encargos con presupuesto en Socio (D54–D57): una fila por encargo cuya OT, en cualquier
-- estado de aprobación (D56), tiene más de 0 h en una categoría «Socio» (se reconoce por nombre,
-- como CAR:504-505 y SOC:636, porque default_role_key queda NULL para Socio en los fixtures y
-- en parte del catálogo) y en cualquier práctica (D57). Solo decide la categoría de ejecución
-- del socio del encargo: saldo, porcentaje y sobregiro siguen usando el presupuesto vigente.
CREATE OR REPLACE VIEW dashboard_internal.v_partner_budget_category
WITH (security_invoker = true) AS
SELECT wo.engagement_id,
       (array_agg(c.category_id ORDER BY bl.budgeted_hours DESC, c.category_id))[1] AS partner_category_id
FROM public.wo_budget_lines bl
JOIN public.work_orders wo ON wo.wo_id = bl.wo_id
JOIN public.categories c ON c.category_id = bl.category_id
WHERE regexp_replace(lower(c.category_name), '[^a-z0-9]', '', 'g') = 'socio'
GROUP BY wo.engagement_id
HAVING SUM(bl.budgeted_hours) > 0;

-- 2c. Una fila por carga de horas real (time_id), con su estado, su función en el encargo y su
-- categoría de ejecución. Toda RPC de horas del Dashboard lee de aquí.
--
-- bucket:
--   approved -> línea de aprobación `approved` (vale aunque la boleta se haya retirado)
--   rejected -> línea `rejected`
--   pending  -> línea `pending` Y boleta con submitted_at (envío vigente)
--   no_line  -> sin línea Y boleta con submitted_at (inconsistencia D37; no consume)
--   saved    -> el resto (borrador, pendiente de boleta retirada, sin período)
-- Las proyecciones (is_forecast = true) no entran. is_forecast NULL cuenta como real.
--
-- exec_category_id, en este orden (D4/D54/D58): SQR designado (solo en Auditoría, D48) -> la
-- categoría SQR de Auditoría; socio del encargo con >0 h presupuestadas en Socio -> la categoría
-- Socio de la OT; si no, la categoría de la persona re-mapeada a la práctica del encargo, y si no
-- hay homónima, la categoría propia. NULL = «Sin clasificar»: la hora nunca se descarta.
CREATE OR REPLACE VIEW dashboard_internal.v_execution_hours
WITH (security_invoker = true) AS
SELECT b.time_id, b.engagement_id, b.staff_id, b.activity_id, b.period_id,
       b.date_worked, b.hours_logged,
       b.bucket, b.is_sqr, b.is_partner_exec, b.staff_category_id,
       CASE WHEN b.is_sqr          THEN b.sqr_category_id
            WHEN b.is_partner_exec THEN b.partner_category_id
            ELSE COALESCE(b.mapped_category_id, b.staff_category_id)
       END AS exec_category_id
FROM (
  SELECT te.time_id, te.engagement_id, te.staff_id, te.activity_id, te.period_id,
         te.date_worked, te.hours_logged,
         CASE WHEN tla.status = 'approved' THEN 'approved'
              WHEN tla.status = 'rejected' THEN 'rejected'
              WHEN tla.status = 'pending' AND tp.submitted_at IS NOT NULL THEN 'pending'
              WHEN tla.approval_id IS NULL AND tp.submitted_at IS NOT NULL THEN 'no_line'
              ELSE 'saved'
         END AS bucket,
         COALESCE(te.staff_id = e.sqr_id AND e.practica = 1, false) AS is_sqr,
         (COALESCE(te.staff_id = e.partner_id, false)
            AND NOT COALESCE(te.staff_id = e.sqr_id AND e.practica = 1, false)
            AND pb.engagement_id IS NOT NULL) AS is_partner_exec,
         st.category_id AS staff_category_id,
         m.exec_category_id AS mapped_category_id,
         pb.partner_category_id,
         sq.category_id AS sqr_category_id
  FROM public.time_entries te
  JOIN public.engagements e ON e.engagement_id = te.engagement_id
  LEFT JOIN public.timesheet_periods tp ON tp.period_id = te.period_id
  LEFT JOIN public.timesheet_line_approvals tla
    ON tla.period_id = te.period_id
   AND tla.engagement_id = te.engagement_id
   AND tla.activity_id = te.activity_id
  LEFT JOIN public.staff st ON st.staff_id = te.staff_id
  LEFT JOIN dashboard_internal.v_exec_category_map m
    ON m.practica_code = e.practica AND m.staff_category_id = st.category_id
  LEFT JOIN dashboard_internal.v_partner_budget_category pb ON pb.engagement_id = te.engagement_id
  LEFT JOIN (
    SELECT c.category_id
    FROM public.categories c
    JOIN public.practicas p ON p.practica_id = c.practica_id
    WHERE p.code = 1 AND c.default_role_key = 'sqr'
    ORDER BY c.display_order, c.category_id
    LIMIT 1
  ) sq ON true
  WHERE COALESCE(te.is_forecast, false) = false
) b;

REVOKE ALL ON dashboard_internal.v_exec_category_map     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON dashboard_internal.v_partner_budget_category FROM PUBLIC, anon, authenticated;
REVOKE ALL ON dashboard_internal.v_execution_hours        FROM PUBLIC, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 3. can_read_engagement_dashboard() -- D43/D52
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Igual que antes salvo ita_manager, tax_manager, ita_senior y tax_senior: entran por ser el
-- Gerente (manager_id) o el Encargado (encargado_id) del encargo. Ser solo el especialista
-- designado (specialist_it_id / specialist_tax_id) ya no da acceso (PA-06, D52). Con esto el
-- resumen y el detalle muestran el mismo conjunto: todo lo que se lee está en
-- is_firm_hours_reader() o my_responsible_engagement_ids() (manager/partner/encargado).

CREATE OR REPLACE FUNCTION public.can_read_engagement_dashboard(p_engagement_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND public.has_permission('dashboard.engagement.read')
    AND EXISTS (
      SELECT 1
      FROM public.engagements e
      WHERE e.engagement_id = p_engagement_id
        AND (
          public.current_role_key() IN ('admin', 'senior_partner')
          OR (
            public.get_my_staff_id() IS NOT NULL
            AND CASE public.current_role_key()
                  WHEN 'partner'      THEN e.partner_id = public.get_my_staff_id()
                  WHEN 'director'     THEN e.partner_id = public.get_my_staff_id()
                  WHEN 'risk_partner' THEN e.partner_id = public.get_my_staff_id()
                  WHEN 'sqr'          THEN e.partner_id = public.get_my_staff_id()
                  WHEN 'manager'      THEN e.manager_id = public.get_my_staff_id()
                  WHEN 'ita_manager'  THEN (e.manager_id = public.get_my_staff_id() OR e.encargado_id = public.get_my_staff_id())
                  WHEN 'tax_manager'  THEN (e.manager_id = public.get_my_staff_id() OR e.encargado_id = public.get_my_staff_id())
                  WHEN 'senior'       THEN e.encargado_id = public.get_my_staff_id()
                  WHEN 'semisenior'   THEN e.encargado_id = public.get_my_staff_id()
                  WHEN 'ita_senior'   THEN (e.manager_id = public.get_my_staff_id() OR e.encargado_id = public.get_my_staff_id())
                  WHEN 'tax_senior'   THEN (e.manager_id = public.get_my_staff_id() OR e.encargado_id = public.get_my_staff_id())
                  ELSE false
                END
          )
        )
    );
$$;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 4. list_dashboard_engagements(p_include_finalized) -- D44, D47
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- La versión sin parámetros se elimina (no queda una RPC viva con el filtro viejo); la llamada
-- sin argumentos sigue funcionando por el valor por defecto. Conserva status='active' y
-- funcion=1. Cancelados (override 6) nunca; finalizados (override 7) solo con el parámetro.

DROP FUNCTION IF EXISTS public.list_dashboard_engagements();

CREATE OR REPLACE FUNCTION public.list_dashboard_engagements(p_include_finalized boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role   text;
  v_staff  uuid;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.engagement.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.engagement.read';
  END IF;

  v_role := public.current_role_key();
  v_staff := public.get_my_staff_id();

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'engagement_id', e.engagement_id,
    'engagement_code', e.engagement_code,
    'engagement_name', e.engagement_name,
    'client_legal_name', cl.client_legal_name,
    'end_date', e.end_date,
    'is_finalized', (COALESCE(e.engagement_state_override, 0) = 7)
  ) ORDER BY e.engagement_code NULLS LAST, e.engagement_id), '[]'::jsonb)
  INTO v_result
  FROM public.engagements e
  JOIN public.clients cl ON cl.client_id = e.client_id
  WHERE e.status = 'active'
    AND COALESCE(e.engagement_state_override, 0) <> 6
    AND (COALESCE(p_include_finalized, false) OR COALESCE(e.engagement_state_override, 0) <> 7)
    AND e.funcion = 1
    AND (
      v_role IN ('admin', 'senior_partner')
      OR (
        v_staff IS NOT NULL
        AND CASE v_role
              WHEN 'partner'      THEN e.partner_id = v_staff
              WHEN 'director'     THEN e.partner_id = v_staff
              WHEN 'risk_partner' THEN e.partner_id = v_staff
              WHEN 'sqr'          THEN e.partner_id = v_staff
              WHEN 'manager'      THEN e.manager_id = v_staff
              WHEN 'ita_manager'  THEN (e.manager_id = v_staff OR e.encargado_id = v_staff)
              WHEN 'tax_manager'  THEN (e.manager_id = v_staff OR e.encargado_id = v_staff)
              WHEN 'senior'       THEN e.encargado_id = v_staff
              WHEN 'semisenior'   THEN e.encargado_id = v_staff
              WHEN 'ita_senior'   THEN (e.manager_id = v_staff OR e.encargado_id = v_staff)
              WHEN 'tax_senior'   THEN (e.manager_id = v_staff OR e.encargado_id = v_staff)
              ELSE false
            END
      )
    );

  RETURN v_result;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 5. engagement_overview() -- plan_v2.md §3.2–3.4, §7.2
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Misma firma. p_start y p_end NULL = encargo completo; una sola NULL o rango invertido =
-- INVALID_RANGE. Guardas de sesión/permiso/rango ANTES de cualquier CTE. Un encargo fuera de
-- alcance (o inexistente) devuelve selected_accessible=false + detail=null sin lanzar.
-- Toda la ejecución sale de dashboard_internal.v_execution_hours filtrada por engagement_id
-- (la vista es security_invoker pero corre como el dueño dentro del SECURITY DEFINER: el
-- filtro por encargo es lo que acota el alcance, tras can_read_engagement_dashboard()).

CREATE OR REPLACE FUNCTION public.engagement_overview(
  p_engagement_id uuid,
  p_start         date,
  p_end           date
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_zero            constant uuid := '00000000-0000-0000-0000-000000000000';
  v_today           date;
  v_week_start      date;
  v_week_fin        date;
  v_prev_week_start date;
  v_alert_weeks     int;
  v_role            text;
  v_result          jsonb;
  v_eng_start       date;
  v_eng_end         date;
  v_override        smallint;
  v_is_finalized    boolean;
  v_first_exec      date;
  v_inicio          date;
  v_corte           date;
  v_range_mode      text;
  v_eff_start       date;
  v_eff_end         date;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.engagement.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.engagement.read';
  END IF;
  IF (p_start IS NULL) <> (p_end IS NULL)
     OR (p_start IS NOT NULL AND p_start > p_end) THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;

  v_today := ((now() AT TIME ZONE 'America/La_Paz')::date);
  v_week_start := date_trunc('week', v_today)::date;
  v_week_fin := v_week_start + 6;
  v_prev_week_start := v_week_start - 7;
  v_role := public.current_role_key();

  -- Lectura tolerante del setting: vacío/no numérico/fuera de [1,52] -> 3. Nunca lanza.
  v_alert_weeks := COALESCE(
    NULLIF(regexp_replace(
      COALESCE((SELECT setting_value FROM public.global_settings
                 WHERE setting_key = 'DASH_ENGAGEMENT_PENDING_ALERT_WEEKS'), ''),
      '[^0-9]', '', 'g'), '')::int, 3);
  IF v_alert_weeks < 1 OR v_alert_weeks > 52 THEN
    v_alert_weeks := 3;
  END IF;

  IF NOT public.can_read_engagement_dashboard(p_engagement_id) THEN
    RETURN jsonb_build_object(
      'meta', jsonb_build_object(
        'engagement_id', p_engagement_id,
        'selected_accessible', false,
        'today', v_today,
        'alert_weeks', v_alert_weeks
      ),
      'detail', null
    );
  END IF;

  -- ── Cortes (§3.2), hora de La Paz ───────────────────────────────────────────────────────
  --   inicio   = COALESCE(start_date, primera fecha ejecutada, hoy)
  --   corte    = finalizado (override 7): COALESCE(end_date, semana_fin)
  --              en curso:                LEAST(semana_fin, COALESCE(end_date, semana_fin))
  --   completo = [inicio, GREATEST(inicio, corte)]
  SELECT e.start_date, e.end_date, e.engagement_state_override
    INTO v_eng_start, v_eng_end, v_override
  FROM public.engagements e WHERE e.engagement_id = p_engagement_id;

  v_is_finalized := (COALESCE(v_override, 0) = 7);

  SELECT MIN(h.date_worked) INTO v_first_exec
  FROM dashboard_internal.v_execution_hours h
  WHERE h.engagement_id = p_engagement_id AND h.bucket IN ('approved', 'pending');

  v_inicio := COALESCE(v_eng_start, v_first_exec, v_today);
  v_corte := CASE WHEN v_is_finalized THEN COALESCE(v_eng_end, v_week_fin)
                  ELSE LEAST(v_week_fin, COALESCE(v_eng_end, v_week_fin)) END;

  IF p_start IS NULL THEN
    v_range_mode := 'full';
    v_eff_start := v_inicio;
    v_eff_end := GREATEST(v_inicio, v_corte);
  ELSE
    v_range_mode := 'period';
    v_eff_start := p_start;
    v_eff_end := p_end;
  END IF;

  v_result := (
  WITH
  -- ── Encargo + cliente ─────────────────────────────────────────────────────────────────
  eng AS (
    SELECT e.*, cl.client_legal_name
    FROM public.engagements e
    JOIN public.clients cl ON cl.client_id = e.client_id
    WHERE e.engagement_id = p_engagement_id
  ),

  -- ── Ejecución del encargo: aprobadas + pendientes de boletas enviadas, de TODA la vida de
  -- la OT (los recortes por período o por corte se aplican abajo, sobre este conjunto). ─────
  ex AS (
    SELECT h.time_id, h.staff_id, h.activity_id, h.date_worked, h.hours_logged, h.bucket,
           h.is_sqr, h.is_partner_exec, h.exec_category_id, h.staff_category_id
    FROM dashboard_internal.v_execution_hours h
    WHERE h.engagement_id = p_engagement_id AND h.bucket IN ('approved', 'pending')
  ),
  period_hours AS (
    SELECT
      COALESCE(SUM(hours_logged) FILTER (WHERE bucket = 'approved'), 0) AS approved_hours,
      COALESCE(SUM(hours_logged) FILTER (WHERE bucket = 'pending'), 0)  AS pending_hours
    FROM ex WHERE date_worked BETWEEN v_eff_start AND v_eff_end
  ),
  cumulative_hours_cte AS (
    SELECT COALESCE(SUM(hours_logged), 0) AS hours
    FROM ex WHERE date_worked BETWEEN v_inicio AND v_corte
  ),
  later_cte AS (
    SELECT COALESCE(SUM(hours_logged), 0) AS hours,
           MIN(date_worked) AS first_date, MAX(date_worked) AS last_date
    FROM ex WHERE date_worked > v_corte
  ),
  partial_cte AS (
    SELECT EXISTS (
      SELECT 1 FROM ex
      WHERE date_worked BETWEEN v_inicio AND v_corte
        AND NOT (date_worked BETWEEN v_eff_start AND v_eff_end)
        AND hours_logged > 0
    ) AS is_partial
  ),

  -- ── Presupuesto vigente (§3.3): OT Approved Y matriz approved del mismo wo_id/encargo; la
  -- última por version, updated_at, id. Total y categoría salen de wo_budget_lines (D40);
  -- la actividad, de las celdas de esa matriz. Sin vigente -> budget_status = 'none'. ───────
  cur_ws AS (
    SELECT aw.id AS worksheet_id, aw.wo_id
    FROM public.activity_worksheets aw
    JOIN public.work_orders wo ON wo.wo_id = aw.wo_id AND wo.engagement_id = aw.engagement_id
    WHERE aw.engagement_id = p_engagement_id
      AND wo.approval_status = 'Approved'
      AND aw.status = 'approved'
    ORDER BY aw.version DESC, aw.updated_at DESC, aw.id DESC
    LIMIT 1
  ),
  budget_cat AS (
    SELECT bl.category_id, SUM(bl.budgeted_hours) AS budget_hours
    FROM public.wo_budget_lines bl
    JOIN cur_ws ON cur_ws.wo_id = bl.wo_id
    GROUP BY bl.category_id
  ),
  budget_cell AS (
    SELECT c.category_id, c.activity_id, c.budget_hours
    FROM public.activity_worksheet_cells c
    JOIN cur_ws ON cur_ws.worksheet_id = c.worksheet_id
  ),
  budget_state AS (
    SELECT (SELECT COUNT(*) FROM cur_ws) > 0 AS has_budget,
           COALESCE((SELECT SUM(budget_hours) FROM budget_cat), 0) AS total_hours
  ),

  -- ── KPI Staffing: fracción de asignados con carga, semana actual y pasada (sin cambios) ──
  assigned_current AS (
    SELECT DISTINCT ea.staff_id
    FROM public.engagement_assignments ea
    WHERE ea.engagement_id = p_engagement_id
      AND ea.deleted_at IS NULL AND ea.status <> 'CANCELLED'
      AND ea.start_date <= (v_week_start + 6) AND ea.end_date >= v_week_start
  ),
  assigned_previous AS (
    SELECT DISTINCT ea.staff_id
    FROM public.engagement_assignments ea
    WHERE ea.engagement_id = p_engagement_id
      AND ea.deleted_at IS NULL AND ea.status <> 'CANCELLED'
      AND ea.start_date <= (v_prev_week_start + 6) AND ea.end_date >= v_prev_week_start
  ),
  logged_current AS (
    SELECT te.staff_id, SUM(te.hours_logged) AS hours
    FROM public.time_entries te
    WHERE te.engagement_id = p_engagement_id AND COALESCE(te.is_forecast, false) = false
      AND date_trunc('week', te.date_worked) = v_week_start
    GROUP BY te.staff_id
  ),
  logged_previous AS (
    SELECT te.staff_id, SUM(te.hours_logged) AS hours
    FROM public.time_entries te
    WHERE te.engagement_id = p_engagement_id AND COALESCE(te.is_forecast, false) = false
      AND date_trunc('week', te.date_worked) = v_prev_week_start
    GROUP BY te.staff_id
  ),
  kpi_staffing AS (
    SELECT
      (SELECT COUNT(*) FROM assigned_current) AS current_assigned,
      (SELECT COUNT(*) FROM assigned_current ac JOIN logged_current lc ON lc.staff_id = ac.staff_id WHERE lc.hours > 0) AS current_logged,
      (SELECT COUNT(*) FROM assigned_previous) AS previous_assigned,
      (SELECT COUNT(*) FROM assigned_previous ap JOIN logged_previous lp ON lp.staff_id = ap.staff_id WHERE lp.hours > 0) AS previous_logged
  ),

  -- ── KPI Horas pendientes de aprobación y Cola de Aprobación: línea pending Y boleta con
  -- envío vigente (submitted_at), sin proyecciones (§7.2). staff_id viaja para la cola. ────
  pending_lines AS (
    SELECT tla.approval_id, tp.week_start_date, tp.staff_id, tesum.hours
    FROM public.timesheet_line_approvals tla
    JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
    LEFT JOIN LATERAL (
      SELECT SUM(te.hours_logged) AS hours
      FROM public.time_entries te
      WHERE te.period_id = tla.period_id AND te.engagement_id = tla.engagement_id
        AND te.activity_id = tla.activity_id AND COALESCE(te.is_forecast, false) = false
    ) tesum ON true
    WHERE tla.engagement_id = p_engagement_id AND tla.status = 'pending'
      AND tp.submitted_at IS NOT NULL
  ),
  kpi_pending AS (
    SELECT
      COALESCE(SUM(hours) FILTER (WHERE week_start_date = v_prev_week_start), 0) AS last_week_hours,
      COALESCE(SUM(hours) FILTER (WHERE FLOOR((v_today - week_start_date) / 7.0) >= v_alert_weeks), 0) AS aged_hours
    FROM pending_lines
  ),
  approval_queue_staff AS (
    SELECT pl.staff_id, COALESCE(SUM(pl.hours), 0) AS hours,
      MAX(FLOOR((v_today - pl.week_start_date) / 7.0))::int AS weeks_old
    FROM pending_lines pl
    WHERE pl.staff_id IS NOT NULL
    GROUP BY pl.staff_id
  ),
  approval_queue_rows AS (
    SELECT
      aqs.staff_id,
      COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))) AS staff_name,
      aqs.hours, aqs.weeks_old,
      (aqs.weeks_old >= v_alert_weeks) AS alert
    FROM approval_queue_staff aqs
    LEFT JOIN public.staff s ON s.staff_id = aqs.staff_id
  ),
  approval_queue_json AS (
    SELECT
      COALESCE(SUM(hours), 0) AS total_hours,
      COUNT(*) AS distinct_people,
      COALESCE(jsonb_agg(jsonb_build_object(
        'staff_id', staff_id, 'staff_name', staff_name, 'hours', hours,
        'weeks_old', weeks_old, 'alert', alert
      ) ORDER BY weeks_old DESC, hours DESC, staff_name), '[]'::jsonb) AS items
    FROM approval_queue_rows
  ),

  -- ── KPI Última carga / Última aprobación (sin cambios) ─────────────────────────────────
  kpi_last_entry AS (
    SELECT MAX(te.date_worked) AS last_date
    FROM public.time_entries te
    WHERE te.engagement_id = p_engagement_id AND COALESCE(te.is_forecast, false) = false
  ),
  kpi_last_approval AS (
    SELECT MAX(tla.approved_at) AS last_at
    FROM public.timesheet_line_approvals tla
    WHERE tla.engagement_id = p_engagement_id AND tla.status = 'approved'
  ),

  -- ── Desglose Categoría -> Actividad: presupuesto de la matriz vigente contra la ejecución
  -- del PERÍODO. FULL JOIN con clave sin NULL (la categoría NULL = «Sin clasificar» usa el
  -- uuid cero como llave de unión y sale como NULL). Se ocultan las filas 0/0. ──────────────
  exec_cat_act AS (
    SELECT COALESCE(exec_category_id, v_zero) AS category_key, activity_id,
           SUM(hours_logged) AS hours
    FROM ex
    WHERE date_worked BETWEEN v_eff_start AND v_eff_end
    GROUP BY COALESCE(exec_category_id, v_zero), activity_id
  ),
  breakdown_rows AS (
    SELECT
      COALESCE(bc.category_id, xa.category_key) AS category_key,
      COALESCE(bc.activity_id, xa.activity_id)  AS activity_id,
      COALESCE(bc.budget_hours, 0) AS budget_hours,
      COALESCE(xa.hours, 0)        AS actual_hours
    FROM budget_cell bc
    FULL JOIN exec_cat_act xa
      ON bc.category_id = xa.category_key AND bc.activity_id = xa.activity_id
  ),
  breakdown_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'category_id', NULLIF(br.category_key, v_zero), 'category_name', cat.category_name,
      'category_display_order', cat.display_order,
      'activity_id', br.activity_id, 'activity_code', ac.activity_code,
      'activity_description', ac.description,
      'budget_hours', br.budget_hours, 'actual_hours', br.actual_hours,
      'variance_hours', br.budget_hours - br.actual_hours
    ) ORDER BY cat.display_order NULLS LAST, cat.category_name NULLS LAST, ac.activity_code, br.activity_id), '[]'::jsonb) AS items
    FROM breakdown_rows br
    LEFT JOIN public.categories cat ON cat.category_id = br.category_key
    LEFT JOIN public.activity_codes ac ON ac.activity_id = br.activity_id
    WHERE NOT (br.budget_hours = 0 AND br.actual_hours = 0)
  ),

  -- ── Totales por categoría (D40): presupuesto = wo_budget_lines; ejecución = acumulada
  -- [inicio, corte]; sobregiro solo con presupuesto vigente y >0 h en la categoría. ─────────
  cat_cum AS (
    SELECT COALESCE(exec_category_id, v_zero) AS category_key, SUM(hours_logged) AS hours
    FROM ex
    WHERE date_worked BETWEEN v_inicio AND v_corte
    GROUP BY COALESCE(exec_category_id, v_zero)
  ),
  category_totals_rows AS (
    SELECT
      COALESCE(bc.category_id, cc.category_key) AS category_key,
      COALESCE(bc.budget_hours, 0) AS budget_hours,
      COALESCE(cc.hours, 0)        AS cumulative_hours
    FROM budget_cat bc
    FULL JOIN cat_cum cc ON bc.category_id = cc.category_key
  ),
  category_totals_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'category_id', NULLIF(ct.category_key, v_zero), 'category_name', cat.category_name,
      'display_order', cat.display_order,
      'budget_hours', ct.budget_hours, 'cumulative_hours', ct.cumulative_hours,
      'over_budget', ((SELECT has_budget FROM budget_state) AND ct.budget_hours > 0
                      AND ct.cumulative_hours > ct.budget_hours)
    ) ORDER BY cat.display_order NULLS LAST, cat.category_name NULLS LAST, ct.category_key), '[]'::jsonb) AS items
    FROM category_totals_rows ct
    LEFT JOIN public.categories cat ON cat.category_id = ct.category_key
  ),

  -- ── Equipo responsable (sin cambios): 6 roles formales, NULL -> «-» en el frontend. ───────
  team_raw AS (
    SELECT
      (SELECT jsonb_build_object('staff_id', s.staff_id, 'display_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))))
         FROM public.staff s WHERE s.staff_id = eng.partner_id) AS partner,
      (SELECT jsonb_build_object('staff_id', s.staff_id, 'display_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))))
         FROM public.staff s WHERE s.staff_id = eng.manager_id) AS manager,
      (SELECT jsonb_build_object('staff_id', s.staff_id, 'display_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))))
         FROM public.staff s WHERE s.staff_id = eng.encargado_id) AS encargado,
      (SELECT jsonb_build_object('staff_id', s.staff_id, 'display_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))))
         FROM public.staff s WHERE s.staff_id = eng.specialist_it_id) AS specialist_it,
      (SELECT jsonb_build_object('staff_id', s.staff_id, 'display_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))))
         FROM public.staff s WHERE s.staff_id = eng.specialist_tax_id) AS specialist_tax,
      (SELECT jsonb_build_object('staff_id', s.staff_id, 'display_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))))
         FROM public.staff s WHERE s.staff_id = eng.sqr_id) AS sqr
    FROM eng
  ),

  -- ── Staffing (§3.4): participantes = quien tiene alguna ejecutada en la vida de la OT. El
  -- presupuesto de cada categoría (wo_budget_lines) se reparte en centésimas entre ellos: P/N
  -- cada uno y las primeras P%N personas, por staff_id ASC, reciben una centésima más. Una
  -- categoría con presupuesto y sin participantes pasa a «sin distribuir». ──────────────────
  part AS (
    SELECT ex.staff_id,
           MIN(ex.exec_category_id::text)::uuid AS exec_category_id,
           MIN(ex.staff_category_id::text)::uuid AS own_category_id,
           bool_or(ex.is_sqr)          AS is_sqr,
           bool_or(ex.is_partner_exec) AS is_partner_exec,
           COALESCE(SUM(ex.hours_logged) FILTER (WHERE ex.bucket = 'approved'
             AND ex.date_worked BETWEEN v_eff_start AND v_eff_end), 0) AS approved,
           COALESCE(SUM(ex.hours_logged) FILTER (WHERE ex.bucket = 'pending'
             AND ex.date_worked BETWEEN v_eff_start AND v_eff_end), 0) AS pending
    FROM ex
    GROUP BY ex.staff_id
    HAVING SUM(ex.hours_logged) > 0   -- una carga de 0 h no es participación ni lleva presupuesto
  ),
  part_rank AS (
    SELECT p.*,
           COALESCE(p.exec_category_id, v_zero) AS category_key,
           row_number() OVER (PARTITION BY COALESCE(p.exec_category_id, v_zero) ORDER BY p.staff_id) AS rn,
           count(*)     OVER (PARTITION BY COALESCE(p.exec_category_id, v_zero)) AS n
    FROM part p
  ),
  part_ref AS (
    SELECT pr.*,
           bc.budget_hours AS category_budget,
           CASE WHEN bc.budget_hours IS NULL THEN 0::bigint
                ELSE (round(bc.budget_hours * 100)::bigint / pr.n)
                     + CASE WHEN pr.rn <= (round(bc.budget_hours * 100)::bigint % pr.n) THEN 1 ELSE 0 END
           END AS ref_cents
    FROM part_rank pr
    LEFT JOIN budget_cat bc ON bc.category_id = pr.category_key
  ),
  undistributed AS (
    SELECT COALESCE(SUM(bc.budget_hours), 0) AS hours
    FROM budget_cat bc
    WHERE NOT EXISTS (SELECT 1 FROM part_rank pr WHERE pr.category_key = bc.category_id)
  ),
  assigned_staff AS (
    SELECT DISTINCT ea.staff_id
    FROM public.engagement_assignments ea
    WHERE ea.engagement_id = p_engagement_id
      AND ea.deleted_at IS NULL AND ea.status <> 'CANCELLED'
  ),
  people_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'staff_id', pr.staff_id,
      'display_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))),
      'category_id', pr.exec_category_id,
      'category_name', xc.category_name,
      'own_category_name', oc.category_name,
      'is_sqr', pr.is_sqr,
      'is_partner_exec', pr.is_partner_exec,
      'reference_hours', (pr.ref_cents / 100.0),
      'has_assignment', (asg.staff_id IS NOT NULL),
      'has_budget', COALESCE(pr.category_budget, 0) > 0,
      'approved', pr.approved,
      'pending', pr.pending
    ) ORDER BY COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))), pr.staff_id), '[]'::jsonb) AS items
    FROM part_ref pr
    LEFT JOIN public.staff s ON s.staff_id = pr.staff_id
    LEFT JOIN public.categories xc ON xc.category_id = pr.exec_category_id
    LEFT JOIN public.categories oc ON oc.category_id = pr.own_category_id
    LEFT JOIN assigned_staff asg ON asg.staff_id = pr.staff_id
  ),
  -- Semanas: la actual y cada semana (lunes) con ejecución en la vida de la OT.
  weeks_all AS (
    SELECT date_trunc('week', ex.date_worked)::date AS week_start, ex.staff_id,
           COALESCE(SUM(ex.hours_logged) FILTER (WHERE ex.bucket = 'approved'), 0) AS approved,
           COALESCE(SUM(ex.hours_logged) FILTER (WHERE ex.bucket = 'pending'), 0)  AS pending
    FROM ex
    GROUP BY date_trunc('week', ex.date_worked)::date, ex.staff_id
    HAVING SUM(ex.hours_logged) > 0
  ),
  week_list AS (
    SELECT week_start FROM weeks_all
    UNION
    SELECT v_week_start
  ),
  weeks_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'week_start', wl.week_start, 'week_end', wl.week_start + 6,
      'is_current', (wl.week_start = v_week_start),
      'rows', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('staff_id', wa.staff_id, 'approved', wa.approved, 'pending', wa.pending) ORDER BY wa.staff_id)
        FROM weeks_all wa WHERE wa.week_start = wl.week_start
      ), '[]'::jsonb)
    ) ORDER BY wl.week_start), '[]'::jsonb) AS items
    FROM week_list wl
  ),

  -- ── Gastos (§7.2, D45): normalizado a BOB. Ejecutado, lista de aprobados y solicitudes
  -- cerradas/rechazadas siguen el PERÍODO; las obligaciones (gastos por aprobar y solicitudes
  -- abiertas o desembolsadas sin cerrar) se ven SIEMPRE y sin LIMIT. El presupuesto de gastos
  -- (OT Approved) no cambia. ───────────────────────────────────────────────────────────────
  wo_scope AS (
    SELECT wo.wo_id, wo.currency, wo.approval_status, p.exchange_rate AS plan_exchange_rate
    FROM public.work_orders wo
    LEFT JOIN public.wo_payment_plan p ON p.wo_id = wo.wo_id
    WHERE wo.engagement_id = p_engagement_id
  ),
  wo_rate AS (
    SELECT wo_id, approval_status,
      CASE WHEN currency = 'BOB' THEN 1
           WHEN plan_exchange_rate IS NOT NULL THEN plan_exchange_rate
           WHEN currency = 'USD' THEN public.latest_exchange_rate()
           ELSE NULL END AS rate_to_bob
    FROM wo_scope
  ),
  expense_budget_bob AS (
    SELECT COALESCE(SUM(web.budgeted_amount * wr.rate_to_bob), 0) AS budget_bob
    FROM wo_rate wr
    JOIN public.wo_expense_budget web ON web.wo_id = wr.wo_id
    WHERE wr.approval_status = 'Approved'
  ),
  expense_amount_bob AS (
    SELECT fre.fre_id, fre.expense_date, fre.description, fre.amount, fre.currency, fre.status,
      (fre.amount * CASE fre.currency WHEN 'BOB' THEN 1 ELSE COALESCE(wr.rate_to_bob, public.latest_exchange_rate()) END) AS amount_bob
    FROM public.fund_request_expenses fre
    JOIN wo_rate wr ON wr.wo_id = fre.wo_id
  ),
  executed_bob_cte AS (
    SELECT COALESCE(SUM(amount_bob) FILTER (WHERE status = 'revisado_asistente'
      AND expense_date BETWEEN v_eff_start AND v_eff_end), 0) AS executed_bob
    FROM expense_amount_bob
  ),
  approved_expenses_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'fre_id', fre_id, 'expense_date', expense_date, 'description', description,
      'amount', amount, 'currency', currency, 'amount_bob', amount_bob, 'status', status
    ) ORDER BY expense_date DESC, fre_id DESC), '[]'::jsonb) AS items
    FROM (
      SELECT * FROM expense_amount_bob
      WHERE status = 'revisado_asistente' AND expense_date BETWEEN v_eff_start AND v_eff_end
      ORDER BY expense_date DESC, fre_id DESC LIMIT 5
    ) t
  ),
  pending_expenses_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'fre_id', fre_id, 'expense_date', expense_date, 'description', description,
      'amount', amount, 'currency', currency, 'amount_bob', amount_bob, 'status', status
    ) ORDER BY expense_date DESC, fre_id DESC), '[]'::jsonb) AS items
    FROM expense_amount_bob
    WHERE status IN ('pendiente_aprobacion', 'aprobado_gerente')
  ),
  -- display_status: pendiente_gerente / aprobado_pendiente_desembolso / desembolsado /
  -- observado / rechazado. Excluye solicitudes padre en borrador (D-4).
  requests_raw AS (
    SELECT frwo.fr_wo_id, frwo.fund_request_id, fr.request_number, frwo.allocated_amount,
      fr.currency, fr.status AS fr_status,
      CASE fr.currency WHEN 'BOB' THEN 1 ELSE COALESCE(wr.rate_to_bob, public.latest_exchange_rate()) END AS rate_to_bob,
      CASE
        WHEN frwo.approval_status = 'pendiente' THEN 'pendiente_gerente'
        WHEN frwo.approval_status = 'aprobado' AND fr.status NOT IN ('fondos_entregados', 'en_liquidacion', 'cerrado') THEN 'aprobado_pendiente_desembolso'
        WHEN frwo.approval_status = 'aprobado' AND fr.status IN ('fondos_entregados', 'en_liquidacion', 'cerrado') THEN 'desembolsado'
        WHEN frwo.approval_status = 'observado' THEN 'observado'
        WHEN frwo.approval_status = 'rechazado' THEN 'rechazado'
      END AS display_status,
      frwo.manager_decided_at,
      COALESCE(fr.submitted_at, fr.created_at) AS submitted_at
    FROM public.fund_request_work_orders frwo
    JOIN wo_rate wr ON wr.wo_id = frwo.wo_id
    JOIN public.fund_requests fr ON fr.fund_request_id = frwo.fund_request_id
    WHERE fr.status <> 'borrador'
  ),
  requests_sel AS (
    SELECT rr.*
    FROM requests_raw rr
    WHERE (rr.display_status IN ('pendiente_gerente', 'aprobado_pendiente_desembolso', 'observado', 'desembolsado')
           AND rr.fr_status NOT IN ('cerrado', 'cancelado', 'rechazado'))
       OR ((rr.fr_status IN ('cerrado', 'cancelado', 'rechazado') OR rr.display_status = 'rechazado')
           AND ((rr.submitted_at AT TIME ZONE 'America/La_Paz')::date) BETWEEN v_eff_start AND v_eff_end)
  ),
  requests_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'fr_wo_id', fr_wo_id, 'fund_request_id', fund_request_id, 'request_number', request_number,
      'allocated_amount', allocated_amount, 'currency', currency,
      'allocated_amount_bob', allocated_amount * rate_to_bob,
      'display_status', display_status, 'decided_at', manager_decided_at, 'submitted_at', submitted_at
    ) ORDER BY submitted_at DESC, fr_wo_id DESC), '[]'::jsonb) AS items
    FROM requests_sel
  )

  -- ── Ensamblado final ────────────────────────────────────────────────────────────────────
  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'engagement_id', eng.engagement_id,
      'engagement_code', eng.engagement_code,
      'engagement_name', eng.engagement_name,
      'client_legal_name', eng.client_legal_name,
      'role_key', v_role,
      'today', v_today,
      'week_start', v_week_start,
      'prev_week_start', v_prev_week_start,
      'period_start', v_eff_start,
      'period_end', v_eff_end,
      'range_mode', v_range_mode,
      'cumulative_through', v_corte,
      'is_partial', pc.is_partial,
      'is_finalized', v_is_finalized,
      'budget_status', CASE WHEN bs.has_budget THEN 'approved' ELSE 'none' END,
      'later_hours', CASE WHEN lc.hours > 0
                          THEN jsonb_build_object('hours', lc.hours, 'first_date', lc.first_date, 'last_date', lc.last_date)
                          ELSE NULL::jsonb END,
      'alert_weeks', v_alert_weeks,
      'selected_accessible', true
    ),
    'detail', jsonb_build_object(
      'kpis', jsonb_build_object(
        'staffing', jsonb_build_object(
          'current', jsonb_build_object('logged', ks.current_logged, 'assigned', ks.current_assigned),
          'previous', jsonb_build_object('logged', ks.previous_logged, 'assigned', ks.previous_assigned)
        ),
        'pending_approval', jsonb_build_object('last_week_hours', kp.last_week_hours, 'aged_hours', kp.aged_hours),
        'last_time_entry', jsonb_build_object(
          'date', kle.last_date,
          'days', CASE WHEN kle.last_date IS NULL THEN NULL ELSE (v_today - kle.last_date) END
        ),
        'last_approval', jsonb_build_object(
          'date', kla.last_at::date,
          'days', CASE WHEN kla.last_at IS NULL THEN NULL ELSE (v_today - kla.last_at::date) END
        )
      ),
      'budget', jsonb_build_object(
        'budget_hours', CASE WHEN bs.has_budget THEN bs.total_hours ELSE NULL END,
        'approved_hours', ph.approved_hours,
        'pending_hours', ph.pending_hours,
        'actual_hours', ph.approved_hours + ph.pending_hours,
        'cumulative_hours', ch.hours,
        'remaining_hours', CASE WHEN bs.has_budget THEN bs.total_hours - ch.hours ELSE NULL END,
        'consumed_percent', CASE WHEN bs.has_budget AND bs.total_hours > 0 THEN (ch.hours / bs.total_hours) * 100 ELSE NULL END,
        'over_budget', (bs.has_budget AND ch.hours > bs.total_hours)
      ),
      'breakdown', bj.items,
      'category_totals', ctj.items,
      'team', jsonb_build_object(
        'partner', tr.partner, 'manager', tr.manager, 'encargado', tr.encargado,
        'specialist_it', tr.specialist_it, 'specialist_tax', tr.specialist_tax, 'sqr', tr.sqr
      ),
      'staffing', jsonb_build_object(
        'undistributed_hours', ud.hours, 'people', pj.items, 'weeks', wj.items
      ),
      'expenses', jsonb_build_object(
        'budget_bob', ebb.budget_bob, 'executed_bob', ebc.executed_bob,
        'executed_percent', CASE WHEN ebb.budget_bob > 0 THEN (ebc.executed_bob / ebb.budget_bob) * 100 ELSE 0 END,
        'approved', aej.items, 'pending', pej.items, 'requests', rj.items
      ),
      'approval_queue', jsonb_build_object(
        'total_hours', aqj.total_hours, 'distinct_people', aqj.distinct_people, 'items', aqj.items
      )
    )
  )
  FROM eng
  CROSS JOIN kpi_staffing ks
  CROSS JOIN kpi_pending kp
  CROSS JOIN kpi_last_entry kle
  CROSS JOIN kpi_last_approval kla
  CROSS JOIN budget_state bs
  CROSS JOIN period_hours ph
  CROSS JOIN cumulative_hours_cte ch
  CROSS JOIN later_cte lc
  CROSS JOIN partial_cte pc
  CROSS JOIN breakdown_json bj
  CROSS JOIN category_totals_json ctj
  CROSS JOIN team_raw tr
  CROSS JOIN undistributed ud
  CROSS JOIN people_json pj
  CROSS JOIN weeks_json wj
  CROSS JOIN expense_budget_bob ebb
  CROSS JOIN executed_bob_cte ebc
  CROSS JOIN approved_expenses_json aej
  CROSS JOIN pending_expenses_json pej
  CROSS JOIN requests_json rj
  CROSS JOIN approval_queue_json aqj
  );

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 6. engagement_hours_detail() -- plan_v2.md §7.3
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Fuente del detalle en pantalla y del Excel: la MISMA vista que el resumen. Mismas guardas.
-- Ambas fechas son obligatorias. Sin acceso (o encargo inexistente):
--   {meta:{selected_accessible:false}, rows:[], inconsistencies:[]}
-- rows: persona × categoría de ejecución × actividad × semana (lunes), solo con alguna cifra
-- > 0. Las rechazadas viajan aparte (no suman). Los borradores y las proyecciones no viajan.
-- inconsistencies: horas de boletas enviadas sin línea de aprobación (D37, D42).
-- No devuelve número de semana: la numeración fiscal sale siempre de getWeekDisplayInfo.

CREATE OR REPLACE FUNCTION public.engagement_hours_detail(
  p_engagement_id uuid,
  p_start         date,
  p_end           date
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.engagement.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.engagement.read';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;

  IF NOT public.can_read_engagement_dashboard(p_engagement_id) THEN
    RETURN jsonb_build_object(
      'meta', jsonb_build_object('selected_accessible', false),
      'rows', '[]'::jsonb,
      'inconsistencies', '[]'::jsonb
    );
  END IF;

  v_result := (
  WITH
  eng AS (
    SELECT e.engagement_id, e.engagement_code, e.engagement_name
    FROM public.engagements e
    WHERE e.engagement_id = p_engagement_id
  ),
  hrs AS (
    SELECT h.time_id, h.staff_id, h.activity_id, h.date_worked, h.hours_logged, h.bucket,
           h.is_sqr, h.is_partner_exec, h.exec_category_id, h.staff_category_id,
           date_trunc('week', h.date_worked)::date AS week_start
    FROM dashboard_internal.v_execution_hours h
    WHERE h.engagement_id = p_engagement_id
      AND h.date_worked BETWEEN p_start AND p_end
      AND h.bucket IN ('approved', 'pending', 'rejected', 'no_line')
  ),
  grouped AS (
    SELECT hrs.staff_id, hrs.exec_category_id, hrs.activity_id, hrs.week_start,
           bool_or(hrs.is_sqr) AS is_sqr, bool_or(hrs.is_partner_exec) AS is_partner_exec,
           MIN(hrs.staff_category_id::text)::uuid AS own_category_id,
           COALESCE(SUM(hrs.hours_logged) FILTER (WHERE hrs.bucket = 'approved'), 0) AS approved,
           COALESCE(SUM(hrs.hours_logged) FILTER (WHERE hrs.bucket = 'pending'), 0)  AS pending,
           COALESCE(SUM(hrs.hours_logged) FILTER (WHERE hrs.bucket = 'rejected'), 0) AS rejected
    FROM hrs
    WHERE hrs.bucket IN ('approved', 'pending', 'rejected')
    GROUP BY hrs.staff_id, hrs.exec_category_id, hrs.activity_id, hrs.week_start
  ),
  rows_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'staff_id', g.staff_id,
      'staff_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))),
      'category_id', g.exec_category_id,
      'category_name', xc.category_name,
      'category_display_order', xc.display_order,
      'own_category_name', oc.category_name,
      'is_sqr', g.is_sqr,
      'is_partner_exec', g.is_partner_exec,
      'activity_id', g.activity_id,
      'activity_code', ac.activity_code,
      'activity_description', ac.description,
      'week_start', g.week_start,
      'approved', g.approved,
      'pending', g.pending,
      'rejected', g.rejected
    ) ORDER BY g.week_start, COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))),
               g.staff_id, ac.activity_code, g.activity_id), '[]'::jsonb) AS items
    FROM grouped g
    LEFT JOIN public.staff s ON s.staff_id = g.staff_id
    LEFT JOIN public.categories xc ON xc.category_id = g.exec_category_id
    LEFT JOIN public.categories oc ON oc.category_id = g.own_category_id
    LEFT JOIN public.activity_codes ac ON ac.activity_id = g.activity_id
    WHERE g.approved > 0 OR g.pending > 0 OR g.rejected > 0
  ),
  inconsistencies_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'staff_name', COALESCE(s.short_name, TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')))),
      'activity_code', ac.activity_code,
      'date_worked', h.date_worked,
      'hours', h.hours_logged
    ) ORDER BY h.date_worked, ac.activity_code, h.time_id), '[]'::jsonb) AS items
    FROM hrs h
    LEFT JOIN public.staff s ON s.staff_id = h.staff_id
    LEFT JOIN public.activity_codes ac ON ac.activity_id = h.activity_id
    WHERE h.bucket = 'no_line' AND h.hours_logged > 0
  )
  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'selected_accessible', true,
      'engagement_id', eng.engagement_id,
      'engagement_code', eng.engagement_code,
      'engagement_name', eng.engagement_name,
      'wo_id', (SELECT wo.wo_id FROM public.work_orders wo WHERE wo.engagement_id = p_engagement_id LIMIT 1),
      'period_start', p_start,
      'period_end', p_end
    ),
    'rows', rj.items,
    'inconsistencies', ij.items
  )
  FROM eng
  CROSS JOIN rows_json rj
  CROSS JOIN inconsistencies_json ij
  );

  RETURN COALESCE(v_result, jsonb_build_object(
    'meta', jsonb_build_object('selected_accessible', false),
    'rows', '[]'::jsonb,
    'inconsistencies', '[]'::jsonb
  ));
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 6b. engagement_hours_export() -- Excel del detalle de horas
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Datos del reporte Excel del diálogo «Detalle de horas por personal»: encabezado del encargo,
-- presupuesto vigente por categoría y UNA fila por carga real (time_id) con su estado y quién y
-- cuándo la revisó. Misma vista de ejecución y mismas guardas que engagement_hours_detail, de
-- modo que las sumas coinciden con la pantalla. Se llama solo al pulsar «Exportar Excel».
-- Ambas fechas son obligatorias. Sin acceso (o encargo inexistente):
--   {meta:{selected_accessible:false}, categories:[], entries:[]}
-- entries: solo approved / pending / rejected (ni borradores ni D37). La categoría es la de
-- EJECUCIÓN (SQR, socio del encargo imputado a Socio, o la profesional). reviewed_by_name y
-- reviewed_at salen de la línea de aprobación y solo viajan en aprobadas y rechazadas.
-- categories: presupuesto vigente (OT Approved + matriz approved más reciente, wo_budget_lines,
-- igual que category_totals de engagement_overview) más las categorías de las horas.

CREATE OR REPLACE FUNCTION public.engagement_hours_export(
  p_engagement_id uuid,
  p_start         date,
  p_end           date
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_zero         constant uuid := '00000000-0000-0000-0000-000000000000';
  v_result       jsonb;
  v_week_fin     date;
  v_eng_start    date;
  v_eng_end      date;
  v_override     smallint;
  v_first_exec   date;
  v_inicio       date;
  v_corte        date;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.engagement.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.engagement.read';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;

  IF NOT public.can_read_engagement_dashboard(p_engagement_id) THEN
    RETURN jsonb_build_object(
      'meta', jsonb_build_object('selected_accessible', false),
      'categories', '[]'::jsonb,
      'entries', '[]'::jsonb
    );
  END IF;

  -- review.md it.1 MF-05: el saldo y el consumo del Excel son contra lo ACUMULADO del encargo
  -- [inicio, corte], las mismas fechas de corte que engagement_overview (§3.2), no contra lo
  -- exportado: una exportación de un solo mes no debe decir que sobra casi todo el presupuesto.
  v_week_fin := date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date + 6;
  SELECT e.start_date, e.end_date, e.engagement_state_override
    INTO v_eng_start, v_eng_end, v_override
  FROM public.engagements e WHERE e.engagement_id = p_engagement_id;
  SELECT MIN(h.date_worked) INTO v_first_exec
  FROM dashboard_internal.v_execution_hours h
  WHERE h.engagement_id = p_engagement_id AND h.bucket IN ('approved', 'pending');
  v_inicio := COALESCE(v_eng_start, v_first_exec, (now() AT TIME ZONE 'America/La_Paz')::date);
  v_corte := CASE WHEN COALESCE(v_override, 0) = 7 THEN COALESCE(v_eng_end, v_week_fin)
                  ELSE LEAST(v_week_fin, COALESCE(v_eng_end, v_week_fin)) END;
  -- Sin GREATEST(inicio, corte): igual que engagement_overview, un encargo que empieza después de
  -- este domingo tiene acumulado vacío (BETWEEN inicio AND corte no devuelve filas); sus horas
  -- futuras no consumen presupuesto (review.md it.2 R2-02).

  v_result := (
  WITH
  eng AS (
    SELECT e.engagement_id, e.engagement_code, e.engagement_name, e.start_date, e.end_date,
           e.partner_id, e.manager_id, cl.client_legal_name, cl.short_name AS client_short_name
    FROM public.engagements e
    JOIN public.clients cl ON cl.client_id = e.client_id
    WHERE e.engagement_id = p_engagement_id
  ),
  -- Presupuesto vigente: la misma selección que engagement_overview (cur_ws / budget_cat).
  cur_ws AS (
    SELECT aw.id AS worksheet_id, aw.wo_id
    FROM public.activity_worksheets aw
    JOIN public.work_orders wo ON wo.wo_id = aw.wo_id AND wo.engagement_id = aw.engagement_id
    WHERE aw.engagement_id = p_engagement_id
      AND wo.approval_status = 'Approved'
      AND aw.status = 'approved'
    ORDER BY aw.version DESC, aw.updated_at DESC, aw.id DESC
    LIMIT 1
  ),
  budget_cat AS (
    SELECT bl.category_id, SUM(bl.budgeted_hours) AS budget_hours
    FROM public.wo_budget_lines bl
    JOIN cur_ws ON cur_ws.wo_id = bl.wo_id
    GROUP BY bl.category_id
  ),
  hrs AS (
    SELECT h.time_id, h.staff_id, h.activity_id, h.period_id, h.date_worked, h.hours_logged,
           h.bucket, h.is_sqr, h.is_partner_exec, h.exec_category_id, h.staff_category_id
    FROM dashboard_internal.v_execution_hours h
    WHERE h.engagement_id = p_engagement_id
      AND h.date_worked BETWEEN p_start AND p_end
      AND h.bucket IN ('approved', 'pending', 'rejected')
  ),
  entry_rows AS (
    SELECT
      h.time_id, h.date_worked, date_trunc('week', h.date_worked)::date AS week_start,
      h.staff_id,
      COALESCE(NULLIF(TRIM(BOTH FROM (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, ''))), ''), s.short_name) AS staff_name,
      s.short_name AS staff_short_name,
      xc.category_name, xc.display_order AS category_display_order,
      oc.category_name AS own_category_name,
      h.is_partner_exec, h.is_sqr,
      h.activity_id, ac.activity_code, ac.description AS activity_description,
      h.hours_logged AS hours, h.bucket AS state,
      CASE WHEN h.bucket IN ('approved', 'rejected')
           THEN COALESCE(NULLIF(TRIM(BOTH FROM (COALESCE(rv.first_name, '') || ' ' || COALESCE(rv.last_name, ''))), ''), rv.short_name)
      END AS reviewed_by_name,
      CASE WHEN h.bucket IN ('approved', 'rejected')
           THEN (tla.approved_at AT TIME ZONE 'America/La_Paz')::date
      END AS reviewed_at
    FROM hrs h
    LEFT JOIN public.staff s ON s.staff_id = h.staff_id
    LEFT JOIN public.categories xc ON xc.category_id = h.exec_category_id
    LEFT JOIN public.categories oc ON oc.category_id = h.staff_category_id
    LEFT JOIN public.activity_codes ac ON ac.activity_id = h.activity_id
    LEFT JOIN public.timesheet_line_approvals tla
      ON tla.period_id = h.period_id
     AND tla.engagement_id = p_engagement_id
     AND tla.activity_id = h.activity_id
    LEFT JOIN public.staff rv ON rv.staff_id = tla.approved_by
  ),
  entries_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'time_id', er.time_id,
      'date_worked', er.date_worked,
      'week_start', er.week_start,
      'staff_id', er.staff_id,
      'staff_name', er.staff_name,
      'staff_short_name', er.staff_short_name,
      'category_name', er.category_name,
      'category_display_order', er.category_display_order,
      'own_category_name', er.own_category_name,
      'is_partner_exec', er.is_partner_exec,
      'is_sqr', er.is_sqr,
      'activity_id', er.activity_id,
      'activity_code', er.activity_code,
      'activity_description', er.activity_description,
      'hours', er.hours,
      'state', er.state,
      'reviewed_by_name', er.reviewed_by_name,
      'reviewed_at', er.reviewed_at
    ) ORDER BY er.date_worked, er.staff_name, er.activity_code, er.time_id), '[]'::jsonb) AS items
    FROM entry_rows er
  ),
  -- Ejecutadas acumuladas (aprobadas + pendientes) por categoría de ejecución, [inicio, corte].
  cat_cum AS (
    SELECT COALESCE(h.exec_category_id, v_zero) AS category_key, SUM(h.hours_logged) AS hours
    FROM dashboard_internal.v_execution_hours h
    WHERE h.engagement_id = p_engagement_id
      AND h.bucket IN ('approved', 'pending')
      AND h.date_worked BETWEEN v_inicio AND v_corte
    GROUP BY COALESCE(h.exec_category_id, v_zero)
    HAVING SUM(h.hours_logged) > 0
  ),
  cat_keys AS (
    SELECT bc.category_id AS category_key FROM budget_cat bc
    UNION
    SELECT COALESCE(h.exec_category_id, v_zero) FROM hrs h
    UNION
    SELECT cc.category_key FROM cat_cum cc
  ),
  categories_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'category_id', NULLIF(k.category_key, v_zero),
      'category_name', cat.category_name,
      'display_order', cat.display_order,
      'budget_hours', COALESCE(bc.budget_hours, 0),
      'cumulative_hours', COALESCE(cc.hours, 0)
    ) ORDER BY cat.display_order NULLS LAST, cat.category_name NULLS LAST, k.category_key), '[]'::jsonb) AS items
    FROM cat_keys k
    LEFT JOIN public.categories cat ON cat.category_id = k.category_key
    LEFT JOIN budget_cat bc ON bc.category_id = k.category_key
    LEFT JOIN cat_cum cc ON cc.category_key = k.category_key
  )
  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'selected_accessible', true,
      'engagement_id', eng.engagement_id,
      'engagement_code', eng.engagement_code,
      'engagement_name', eng.engagement_name,
      'client_legal_name', eng.client_legal_name,
      'client_short_name', eng.client_short_name,
      'partner_name', (SELECT COALESCE(NULLIF(TRIM(BOTH FROM (COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, ''))), ''), p.short_name)
                       FROM public.staff p WHERE p.staff_id = eng.partner_id),
      'manager_name', (SELECT COALESCE(NULLIF(TRIM(BOTH FROM (COALESCE(m.first_name, '') || ' ' || COALESCE(m.last_name, ''))), ''), m.short_name)
                       FROM public.staff m WHERE m.staff_id = eng.manager_id),
      'start_date', eng.start_date,
      'end_date', eng.end_date,
      'generated_at', to_char(now() AT TIME ZONE 'America/La_Paz', 'YYYY-MM-DD HH24:MI'),
      'period_start', p_start,
      'period_end', p_end,
      'cumulative_from', v_inicio,
      'cumulative_through', v_corte,
      'budget_status', CASE WHEN EXISTS (SELECT 1 FROM cur_ws) THEN 'approved' ELSE 'none' END
    ),
    'categories', cj.items,
    'entries', ej.items
  )
  FROM eng
  CROSS JOIN categories_json cj
  CROSS JOIN entries_json ej
  );

  RETURN COALESCE(v_result, jsonb_build_object(
    'meta', jsonb_build_object('selected_accessible', false),
    'categories', '[]'::jsonb,
    'entries', '[]'::jsonb
  ));
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 7. Cartera y Práctica (plan_v2.md §7.4)
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 261215-horas_usadas §7.4 -- portfolio_overview / partner_overview / partner_overview_engagements
-- ═══════════════════════════════════════════════════════════════════════════════════════
-- FRAGMENTO (sin BEGIN/COMMIT): va dentro de la transaccion de la migracion, DESPUES de crear
-- dashboard_internal.v_exec_category_map, v_partner_budget_category y v_execution_hours.
-- Cuerpos completos, misma firma y mismas opciones (SECURITY DEFINER, STABLE, search_path public)
-- que las definiciones vigentes (CAR:150-1153 y SOC:184-1295 en e92f3a55). Solo cambian los CTE
-- de horas descritos en plan_v2.md §7.4; el resto de cada cuerpo se copia sin cambios.
-- Las firmas no cambian: CREATE OR REPLACE sustituye las funciones sin dejar sobrecargas.


-- ── portfolio_overview ───────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.portfolio_overview(
  p_start        date,
  p_end          date,
  p_fiscal_year  integer,
  p_fy_start     date,
  p_fy_end       date,
  p_client_id    uuid DEFAULT NULL,
  -- 2026-09-19: filtro de Práctica, pedido del operador para admin/senior_partner -- ver
  -- comentario de `scope` más abajo. Puramente de presentación (post-alcance), igual que
  -- p_client_id -- NO es un cambio de autorización, role_scope queda intacto.
  p_practica_id  uuid DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: no session';
  END IF;
  IF NOT public.has_permission('dashboard.portfolio.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.portfolio.read';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;
  IF p_fy_start IS NULL OR p_fy_end IS NULL OR p_fy_start > p_fy_end THEN
    RAISE EXCEPTION 'INVALID_FISCAL_RANGE';
  END IF;
  IF p_fiscal_year IS NULL OR p_fiscal_year < 2000 OR p_fiscal_year > 2100 THEN
    RAISE EXCEPTION 'INVALID_FISCAL_YEAR';
  END IF;

  v_result := (
  WITH
  -- ── 1. Llamante ──────────────────────────────────────────────────────────────────────
  caller AS (
    SELECT public.get_my_staff_id() AS staff_id,
           public.current_role_key() AS role_key
  ),
  -- ── 1b. Práctica del llamante (subtítulo de la Cascada, §5.4 de decisiones) ─────────
  caller_staff AS (
    SELECT s.staff_id AS resolved_staff_id, s.practica_id, pr.name AS practica_name
    FROM caller c
    LEFT JOIN public.staff s ON s.staff_id = c.staff_id
    LEFT JOIN public.practicas pr ON pr.practica_id = s.practica_id
  ),
  -- ── 1c. Categoría del llamante -- KPI 3 (decisión del operador 2026-09-20) ──────────
  -- Antes el KPI 3 era "Horas como Gerente" fijo: presupuesto de las categorías con
  -- default_role_key='manager' sobre los encargos donde el llamante es manager_id. Para un
  -- socio daba 0/0 SIEMPRE, por construcción (nunca es manager_id) -- reportado en vivo por
  -- el operador. Ahora el KPI se adapta a la categoría de la ficha de quien mira: el título
  -- lo pone role_label y el cálculo lo dirige role_key.
  -- LEFT JOIN en toda la cadena: este CTE DEBE devolver exactamente 1 fila (va en un CROSS
  -- JOIN del ensamblado final; 0 filas anularían el payload entero).
  caller_category AS (
    SELECT cat.category_name AS role_label, cat.default_role_key AS role_key
    FROM caller c
    LEFT JOIN public.staff s ON s.staff_id = c.staff_id
    LEFT JOIN public.categories cat ON cat.category_id = s.category_id
  ),
  now_ctx AS (
    SELECT ((now() AT TIME ZONE 'America/La_Paz')::date) AS today,
           -- 261215-horas_usadas §3.2: domingo de la semana actual en La Paz (corte operativo del
           -- acumulado: D35/D41). `date_trunc('week', ...)` devuelve el lunes.
           (date_trunc('week', now() AT TIME ZONE 'America/La_Paz')::date + 6) AS week_end
  ),
  retro_days_ctx AS (
    SELECT COALESCE(
      (SELECT setting_value::int FROM public.global_settings WHERE setting_key = 'TS_EMPLOYEE_RETRO_DAYS'),
      30
    ) AS retro_days
  ),
  default_rate AS (
    SELECT public.latest_exchange_rate() AS rate
  ),
  milestone_window AS (
    SELECT
      (date_trunc('month', (SELECT today FROM now_ctx)) - interval '1 month')::date AS win_start,
      (date_trunc('month', (SELECT today FROM now_ctx)) + interval '2 months' - interval '1 day')::date AS win_end
  ),

  -- ── 2. Estado efectivo por encargo (★ dash_socio :199-214, + columnas de Cartera) ──────
  eng_state AS (
    SELECT
      e.engagement_id, e.client_id, e.engagement_name, e.engagement_code::text AS engagement_code,
      e.partner_id, e.manager_id, e.sqr_id, e.society_id, e.start_date, e.end_date, e.anio_fiscal,
      e.fecha_cierre, e.funcion, e.taxonomy_id, e.created_at, e.work_order_required,
      e.engagement_state_override, e.practica,
      cl.client_legal_name,
      wo.wo_id, wo.currency, wo.season_mode, wo.tax_rate, wo.adjustment_amount,
      wo.approval_status, wo.risk_status, wo.approved_at, wo.risk_approved_at,
      public.effective_engagement_state(
        e.engagement_state_override, e.work_order_required, wo.wo_id,
        wo.approval_status, wo.risk_status, wo.approved_at,
        e.funcion, e.partner_approval_status
      ) AS state
    FROM public.engagements e
    JOIN public.clients cl ON cl.client_id = e.client_id
    LEFT JOIN public.work_orders wo ON wo.engagement_id = e.engagement_id
  ),

  -- ── 3. Alcance por rol (decisiones.md §2): admin/senior_partner=firma; el resto SOLO
  -- donde es partner_id o manager_id del encargo -- sin excepción por rol (a diferencia de
  -- dash_socio, acá los 8 role_key comparten el mismo predicado). El scope_key
  -- ('department' de risk_partner) NUNCA se lee -- decisiones.md §2 nota + §3.
  role_scope AS (
    SELECT es.*
    FROM eng_state es
    CROSS JOIN caller c
    WHERE
      c.role_key IN ('admin', 'senior_partner')
      OR (c.staff_id IS NOT NULL AND (es.partner_id = c.staff_id OR es.manager_id = c.staff_id))
  ),

  -- ── 4. scope_all: + estado 4/5 + funcion=1 (Cliente). SIN filtro de fecha a nivel
  -- encargo (plan_v2.md §3.2): los bloques por periodo filtran horas/cuotas/gastos, no
  -- encargos.
  scope_all AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.state IN (4, 5)
      AND rs.funcion = 1
  ),

  -- ── 5. Opciones del filtro de Cliente (desde scope_all, antes de aplicar p_client_id) ──
  filters_clients AS (
    SELECT DISTINCT sa.client_id, sa.client_legal_name, cl.tax_id, cl.short_name
    FROM scope_all sa
    JOIN public.clients cl ON cl.client_id = sa.client_id
  ),
  -- Selector de Práctica (solo tiene sentido visualmente para admin/senior_partner, cuyo
  -- alcance abarca varias prácticas a la vez -- decisiones.md §5.2 -- pero se arma para
  -- cualquier rol, es barato: catálogo fijo). Lista TODAS las prácticas activas de la
  -- firma, no derivada de scope_all -- mismo criterio "selector cerrado" que
  -- filters_societies en partner_overview() (una práctica sin encargos en cartera hoy no
  -- debe desaparecer del selector).
  filters_practicas AS (
    SELECT pr.practica_id, pr.name
    FROM public.practicas pr
    WHERE pr.is_active
  ),
  filters_agg AS (
    SELECT
      COALESCE(
        (SELECT jsonb_agg(jsonb_build_object('client_id', client_id, 'client_legal_name', client_legal_name,
                                             'tax_id', tax_id, 'short_name', short_name)
                           ORDER BY client_legal_name, client_id) FROM filters_clients),
        '[]'::jsonb
      ) AS clients,
      COALESCE(
        (SELECT jsonb_agg(jsonb_build_object('practica_id', practica_id, 'name', name)
                           ORDER BY name) FROM filters_practicas),
        '[]'::jsonb
      ) AS practicas
  ),

  -- ── 6. scope: + filtro de Cliente y Práctica del encabezado (aplicados DESPUÉS del
  -- alcance -- p_practica_id traduce el uuid del selector al code smallint que guarda
  -- engagements.practica; un encargo sin práctica asignada (NULL) queda afuera de
  -- cualquier filtro específico, nunca de "Todas") ────────────────────────────────────
  scope AS (
    SELECT sa.*
    FROM scope_all sa
    WHERE (p_client_id IS NULL OR sa.client_id = p_client_id)
      AND (p_practica_id IS NULL OR sa.practica = (SELECT code FROM public.practicas WHERE practica_id = p_practica_id))
  ),

  -- ── 7. scope_fy / scope_fy_prev / manager_scope_fy ──────────────────────────────────
  scope_fy AS (
    SELECT s.* FROM scope s WHERE s.anio_fiscal = p_fiscal_year
  ),
  scope_fy_prev AS (
    SELECT s.* FROM scope s WHERE s.anio_fiscal = p_fiscal_year - 1
  ),
  -- Solo KPI 3 (personal, "como <mi categoría>"). KPI 4 usa scope_fy completo (D-2).
  -- 2026-09-20: el conjunto ya no es fijo "donde soy manager_id" -- depende del rol que mi
  -- categoría implica. engagements solo tiene columna estructural para partner/manager/sqr;
  -- cualquier otra categoría (Director, Senior, Asistente, especialistas...) o una sin
  -- default_role_key poblado cae al ELSE: los encargos donde soy socio o gerente (1028-213, D-41: ser SQR ya no cuenta).
  -- No se cae a "toda la cartera" a propósito -- para un admin firm-wide eso compararía sus
  -- horas personales contra el presupuesto de toda la firma.
  my_role_scope_fy AS (
    SELECT sf.*
    FROM scope_fy sf
    CROSS JOIN caller c
    CROSS JOIN caller_category cc
    WHERE c.staff_id IS NOT NULL
      AND CASE cc.role_key
            WHEN 'partner' THEN sf.partner_id = c.staff_id
            WHEN 'manager' THEN sf.manager_id = c.staff_id
            WHEN 'sqr'     THEN sf.sqr_id = c.staff_id
            ELSE (sf.partner_id = c.staff_id OR sf.manager_id = c.staff_id) -- 1028-213 (D-41): ya no se cuenta ser SQR
          END
  ),

  -- ── 7b. pending_wo_scope: KPI 5 -- TODOS los estados (una OT pendiente no puede estar
  -- en cartera 4/5), pero SÍ funcion=1 y filtro de Cliente.
  pending_wo_scope AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.funcion = 1
      AND (p_client_id IS NULL OR rs.client_id = p_client_id)
      AND (p_practica_id IS NULL OR rs.practica = (SELECT code FROM public.practicas WHERE practica_id = p_practica_id))
  ),

  -- ── 8. wo: OT Approved por encargo de scope -- honorario, gastos, TC, base con IVA ────
  wo_raw AS (
    SELECT
      s.engagement_id, s.wo_id, s.currency, s.season_mode,
      COALESCE(s.tax_rate, 0.16) AS tax_rate,
      COALESCE(s.adjustment_amount, 0) AS adjustment_amount,
      s.approval_status,
      COALESCE(bl.fee, 0) AS total_standard_fee,
      COALESCE(eb.amt, 0) AS expense_budget,
      p.plan_id, p.exchange_rate AS plan_exchange_rate
    FROM scope s
    LEFT JOIN LATERAL (
      SELECT SUM(bl.budgeted_hours * bl.standard_rate) AS fee
      FROM public.wo_budget_lines bl
      WHERE bl.wo_id = s.wo_id AND s.approval_status = 'Approved'
    ) bl ON true
    LEFT JOIN LATERAL (
      SELECT SUM(eb.budgeted_amount) AS amt
      FROM public.wo_expense_budget eb
      WHERE eb.wo_id = s.wo_id AND s.approval_status = 'Approved'
    ) eb ON true
    LEFT JOIN public.wo_payment_plan p ON p.wo_id = s.wo_id
  ),
  wo_rate AS (
    SELECT
      w.*,
      (w.total_standard_fee + w.adjustment_amount) AS fee_net,
      CASE
        WHEN w.currency = 'BOB' THEN 1
        WHEN w.plan_exchange_rate IS NOT NULL THEN w.plan_exchange_rate
        WHEN w.currency = 'USD' THEN (SELECT rate FROM default_rate)
        ELSE NULL
      END AS rate_to_bob
    FROM wo_raw w
  ),
  wo AS (
    SELECT
      w.*,
      -- Cobranzas Fase 7 (Q41): base de cuotas = solo honorarios. Ver dash_socio.
      w.fee_net / NULLIF(1 - w.tax_rate, 0) AS installment_base
    FROM wo_rate w
  ),

  -- ── 9. budget_lines: horas presupuestadas por encargo y categoría (OT Approved) ───────
  budget_lines AS (
    SELECT
      s.engagement_id, cat.category_id, cat.category_name, cat.default_role_key, cat.display_order,
      SUM(bl.budgeted_hours) AS hours
    FROM scope s
    JOIN public.wo_budget_lines bl ON bl.wo_id = s.wo_id AND s.approval_status = 'Approved'
    JOIN public.categories cat ON cat.category_id = bl.category_id
    GROUP BY s.engagement_id, cat.category_id, cat.category_name, cat.default_role_key, cat.display_order
  ),

  -- ── 10. hours: UN solo scan de time_entries para scope (obs. de rendimiento) ─────────
  -- Conserva activity_id en el join con timesheet_line_approvals -- no repite horas de un
  -- mismo (period_id, engagement_id) en varias actividades (plan_v2.md §3.3).
  --
  -- BUG 2026-09-20 (categorías duplicadas -- confirmado con datos reales del operador):
  -- `staff.category_id` está atado por FK compuesto a la práctica DE LA PERSONA
  -- (staff_practica_category_fk, cero_04:841), mientras que `wo_budget_lines.category_id`
  -- trae la categoría de la práctica DEL ENCARGO. Cada práctica siembra su propia fila
  -- 'Socio'/'Gerente'/... (cero_11: 7 'Socio' distintos; UNIQUE (practica_id, category_name)
  -- garantiza que no haya dos dentro de una misma práctica), así que un socio de Compliance
  -- que carga horas en un encargo de Auditoría producía DOS barras 'Socio': una
  -- solo-presupuesto (la de AUD) y otra solo-ejecutado (la de COM). Medido en Test: 40h de
  -- un socio COM sobre encargos AUD y 40h de un socio AUD sobre un encargo COM -- trabajo
  -- cruzado entre prácticas, normal en la firma, no un dato mal cargado (las líneas de
  -- presupuesto sí respetan la práctica del encargo en los 2 casos reales).
  --
  -- exec_category_id re-mapea la hora a la categoría homónima de la práctica DEL ENCARGO,
  -- que es contra cuyo presupuesto se la está comparando. Si esa práctica no tiene homónima
  -- (o el encargo no tiene práctica, o la persona no tiene categoría) cae a la categoría
  -- propia y la fila aparece igual: NUNCA se descarta una hora. La comparación de nombres
  -- ignora mayúsculas y separadores ('Semi-Senior' de AUD == 'Semi Senior' del resto del
  -- catálogo, cero_11), con el match exacto primero para que sea determinista.
  -- 261215-horas_usadas (§3.1, §7.4): la hora ya NO se clasifica aqui. La lee de la fuente unica
  -- dashboard_internal.v_execution_hours, que decide estado (bucket), SQR (is_sqr, solo
  -- Auditoria, D48), socio del encargo (D54) y categoria de ejecucion (exec_category_id, con el
  -- mapa de categorias de la practica del encargo que antes vivia en este CTE). Solo viajan las
  -- ejecutadas (aprobadas + pendientes de boletas enviadas): ningun consumidor de este payload
  -- usa rechazadas, borradores ni envios sin linea. El rango de fechas y el corte semanal los
  -- aplica cada consumidor.
  hours AS (
    SELECT
      s.engagement_id, v.activity_id, v.staff_id,
      v.exec_category_id, v.bucket, v.is_sqr,
      v.hours_logged, v.date_worked, v.period_id
    FROM scope s
    JOIN dashboard_internal.v_execution_hours v ON v.engagement_id = s.engagement_id
    WHERE v.bucket IN ('approved', 'pending')
  ),
  engagement_budget_total AS (
    SELECT engagement_id, SUM(hours) AS budget_hours FROM budget_lines GROUP BY engagement_id
  ),
  engagement_lifetime_hours AS (
    -- 261215-horas_usadas §3.2/§7.4: el sobregiro usa las ejecutadas hasta el domingo de la semana actual.
    -- La tabla «Horas por encargo» usa estas mismas cifras (aprobadas y pendientes por separado):
    -- muestra las horas ACUMULADAS del encargo, las mismas que ve Encargo, y no las del período.
    SELECT engagement_id,
           SUM(hours_logged) FILTER (WHERE bucket IN ('approved', 'pending')
                                       AND date_worked <= (SELECT week_end FROM now_ctx)) AS lifetime_hours,
           SUM(hours_logged) FILTER (WHERE bucket = 'approved'
                                       AND date_worked <= (SELECT week_end FROM now_ctx)) AS lifetime_approved,
           SUM(hours_logged) FILTER (WHERE bucket = 'pending'
                                       AND date_worked <= (SELECT week_end FROM now_ctx)) AS lifetime_pending
    FROM hours GROUP BY engagement_id
  ),

  -- ── 11. KPI 1: Encargos (scope_fy) ───────────────────────────────────────────────────
  kpi_engagements AS (
    SELECT
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE state = 4) AS approved,
      COUNT(*) FILTER (WHERE state = 5) AS emergency
    FROM scope_fy
  ),

  -- ── 12. KPI 2: Clientes/Servicios (scope_fy vs scope_fy_prev) ────────────────────────
  kpi_clients_services AS (
    SELECT
      (SELECT COUNT(DISTINCT sf.client_id) FROM scope_fy sf) AS clients,
      (SELECT COUNT(DISTINCT sf.taxonomy_id) FROM scope_fy sf
         JOIN public.servicios sv ON sv.taxonomy_id = sf.taxonomy_id) AS services,
      (SELECT COUNT(DISTINCT sfp.client_id) FROM scope_fy_prev sfp) AS previous_clients,
      (SELECT COUNT(DISTINCT sfp.taxonomy_id) FROM scope_fy_prev sfp
         JOIN public.servicios sv ON sv.taxonomy_id = sfp.taxonomy_id) AS previous_services
  ),

  -- ── 13. KPI 3: Horas como <mi categoría> (solo mis horas, FY completo, sin scheduler) ─
  -- D-1 se conserva como mecanismo, pero generalizado: el presupuesto son las líneas cuya
  -- categoría comparte MI default_role_key -- para un gerente eso sigue cubriendo 'Gerente'
  -- y 'Gerente/Asociado Senior' (LEG) y excluyendo los especialistas, exactamente como
  -- antes; para un socio son todas las variantes 'Socio' del catálogo. El match por role_key
  -- también cruza prácticas gratis (el 'Socio' de cada práctica comparte role_key).
  -- Respaldo por NOMBRE cuando mi categoría no tiene default_role_key: el backfill de
  -- 20260825000100 deja la columna NULL si el default_app_role mapea a más de un role_key,
  -- y sin este respaldo el KPI volvería a 0/0 justo para las categorías no mapeadas.
  -- 261215-horas_usadas (D54, §7.4): en los encargos donde soy el socio Y la OT tiene presupuesto en
  -- Socio (fila en v_partner_budget_category), el presupuesto con el que se comparan mis horas es el
  -- de esa categoria (a ella se imputan mis horas). En los demas encargos rige la regla de siempre.
  -- (Si ademas soy el SQR de un encargo de Auditoria mis horas de ese encargo van a SQR y kpi_role_exec
  -- las excluye; el plan §7.4 no distingue ese caso en el presupuesto y se sigue al pie de la letra.)
  kpi_role_budget AS (
    SELECT COALESCE(SUM(bl.hours), 0) AS budget
    FROM my_role_scope_fy msf
    JOIN budget_lines bl ON bl.engagement_id = msf.engagement_id
    CROSS JOIN caller c
    CROSS JOIN caller_category cc
    LEFT JOIN dashboard_internal.v_partner_budget_category pb
      ON pb.engagement_id = msf.engagement_id
     AND msf.partner_id = c.staff_id
    WHERE CASE
            WHEN pb.engagement_id IS NOT NULL THEN bl.category_id = pb.partner_category_id
            WHEN cc.role_key IS NOT NULL THEN bl.default_role_key = cc.role_key
            ELSE regexp_replace(lower(bl.category_name), '[^a-z0-9]', '', 'g')
               = regexp_replace(lower(cc.role_label), '[^a-z0-9]', '', 'g')
          END
  ),
  -- 261215-horas_usadas §7.4: tope LEAST(p_fy_end, domingo de la semana actual) y sin las horas de
  -- SQR, salvo que mi propia categoria sea SQR (sus horas de SQR SON su rol).
  kpi_role_exec AS (
    SELECT
      COALESCE(SUM(h.hours_logged) FILTER (WHERE h.bucket = 'approved'), 0) AS approved,
      COALESCE(SUM(h.hours_logged) FILTER (WHERE h.bucket = 'pending'), 0) AS pending
    FROM hours h
    CROSS JOIN caller c
    CROSS JOIN caller_category cc
    WHERE h.staff_id = c.staff_id
      AND h.date_worked BETWEEN p_fy_start AND LEAST(p_fy_end, (SELECT week_end FROM now_ctx))
      AND (NOT h.is_sqr OR cc.role_key = 'sqr')
      AND h.engagement_id IN (SELECT engagement_id FROM my_role_scope_fy)
  ),

  -- ── 14. KPI 4: Avance de cartera (D-2: scope_fy completo -- socio O gerente; todo el
  -- equipo, FY completo). Coincide con activities.total_budget_hours cuando el periodo
  -- visible cubre el FY completo (§5.3 de decisiones).
  kpi_portfolio_budget AS (
    SELECT COALESCE(SUM(bl.hours), 0) AS budget
    FROM scope_fy sf
    JOIN budget_lines bl ON bl.engagement_id = sf.engagement_id
  ),
  kpi_portfolio_exec AS (
    SELECT
      COALESCE(SUM(h.hours_logged) FILTER (WHERE h.bucket = 'approved'), 0) AS approved,
      COALESCE(SUM(h.hours_logged) FILTER (WHERE h.bucket = 'pending'), 0) AS pending
    FROM hours h
    WHERE h.date_worked BETWEEN p_fy_start AND LEAST(p_fy_end, (SELECT week_end FROM now_ctx))  -- 261215 §7.4
      AND h.engagement_id IN (SELECT engagement_id FROM scope_fy)
  ),

  -- ── 15. KPI 5: Revisión -- sobregirados (vida completa) · OT por aprobar · Riesgo
  -- pendiente (risk_status='Pending' AND approval_status='Pending_Approval', decisiones.md
  -- §4.2 -- un borrador Draft+Pending NO cuenta) ──────────────────────────────────────
  kpi_review AS (
    SELECT
      (SELECT COUNT(*) FROM scope s
         WHERE COALESCE((SELECT lifetime_hours FROM engagement_lifetime_hours elh WHERE elh.engagement_id = s.engagement_id), 0)
             > COALESCE((SELECT budget_hours FROM engagement_budget_total ebt WHERE ebt.engagement_id = s.engagement_id), 0)
      ) AS over_budget_count,
      (SELECT COUNT(*) FROM pending_wo_scope WHERE approval_status = 'Pending_Approval') AS pending_wo_count,
      (SELECT COUNT(*) FROM pending_wo_scope
         WHERE risk_status = 'Pending' AND approval_status = 'Pending_Approval') AS pending_risk_count
  ),

  -- ── 16. Cascada de Actividades: última worksheet approved por encargo (sin doble
  -- conteo, R2) ─────────────────────────────────────────────────────────────────────────
  worksheet_latest AS (
    SELECT DISTINCT ON (aw.engagement_id) aw.id AS worksheet_id, aw.engagement_id
    FROM public.activity_worksheets aw
    WHERE aw.engagement_id IN (SELECT engagement_id FROM scope) AND aw.status = 'approved'
    ORDER BY aw.engagement_id, aw.version DESC, aw.updated_at DESC, aw.id DESC
  ),
  activity_budget AS (
    SELECT c.activity_id, SUM(c.budget_hours) AS budget_hours
    FROM worksheet_latest wl
    JOIN public.activity_worksheet_cells c ON c.worksheet_id = wl.worksheet_id
    GROUP BY c.activity_id
  ),
  activity_exec AS (
    SELECT
      h.activity_id,
      SUM(h.hours_logged) FILTER (WHERE h.bucket = 'approved') AS approved_hours,
      SUM(h.hours_logged) FILTER (WHERE h.bucket = 'pending') AS pending_hours
    FROM hours h
    WHERE h.activity_id IS NOT NULL AND h.date_worked BETWEEN p_start AND p_end
    GROUP BY h.activity_id
  ),
  -- 1214-act-cascada (D1-D6): la lista sale del CATÁLOGO de la(s) práctica(s) en pantalla
  -- (D1/D2: la elegida en el selector, o las de los encargos en `scope` con «Todas») + toda
  -- actividad con presupuesto u horas aprobadas/pendientes > 0 (inactivas, ADM, otra práctica:
  -- D3/D4 -- NUNCA se descarta una hora). Una fila con las tres magnitudes en 0 (celda vaciada,
  -- horas solo rechazadas) no cuenta como dato. Sin filtro de `specialty` ni de rol (D5): la
  -- visibilidad la decide el alcance de los encargos, no esta lista. `activity_budget` y
  -- `activity_exec` ya vienen agrupados por activity_id, así que el LEFT JOIN no duplica filas.
  activity_practicas AS (
    SELECT pr.practica_id FROM public.practicas pr
     WHERE p_practica_id IS NOT NULL AND pr.practica_id = p_practica_id
    UNION
    SELECT pr.practica_id FROM scope s JOIN public.practicas pr ON pr.code = s.practica
     WHERE p_practica_id IS NULL
  ),
  activities_rows AS (
    SELECT ac.activity_id, ac.activity_code, ac.description,
           COALESCE(ab.budget_hours, 0)   AS budget_hours,
           COALESCE(ae.approved_hours, 0) AS approved_hours,
           COALESCE(ae.pending_hours, 0)  AS pending_hours,
           -- Clave de orden natural (D6): prefijo textual + sufijo numérico comparado como número
           -- (AUD-A10 después de AUD-A9). `numeric` no se desborda con sufijos largos; un código
           -- sin sufijo (NULL) va antes que los numerados («X» antes que «X1»).
           regexp_replace(ac.activity_code, '[0-9]+$', '')         AS code_prefix,
           (substring(ac.activity_code FROM '([0-9]+)$'))::numeric AS code_num
    FROM public.activity_codes ac
    LEFT JOIN activity_budget ab ON ab.activity_id = ac.activity_id
    LEFT JOIN activity_exec   ae ON ae.activity_id = ac.activity_id
    WHERE (ac.is_active IS NOT FALSE
           AND ac.practica_id IN (SELECT practica_id FROM activity_practicas))
       OR COALESCE(ab.budget_hours, 0)   > 0
       OR COALESCE(ae.approved_hours, 0) > 0
       OR COALESCE(ae.pending_hours, 0)  > 0
  ),
  activities_total AS (
    SELECT COALESCE(SUM(budget_hours), 0) AS total_budget_hours FROM activities_rows
  ),
  -- El orden lo produce la consulta (D6); el frontend no reordena. COLLATE "C" + desempate por
  -- activity_id lo hacen determinista e independiente de la collation del servidor.
  activities_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'activity_id', activity_id, 'activity_code', activity_code, 'description', description,
      'budget_hours', budget_hours, 'approved_hours', approved_hours, 'pending_hours', pending_hours
    ) ORDER BY code_prefix COLLATE "C", code_num NULLS FIRST,
               activity_code COLLATE "C", activity_id), '[]'::jsonb) AS items
    FROM activities_rows
  ),

  -- ── 17-18. Horas por categoría (sin acumulado, sin matriz -- directo de wo_budget_lines) ──
  category_budget AS (
    SELECT category_id, category_name, display_order, SUM(hours) AS budget_hours
    FROM budget_lines
    GROUP BY category_id, category_name, display_order
  ),
  -- Agrupa por hours.exec_category_id (categoría de la práctica DEL ENCARGO, ver el
  -- comentario largo del CTE `hours`), NO por staff.category_id -- si no, una misma
  -- categoría aparece dos veces cuando alguien de otra práctica trabaja el encargo.
  -- Tampoco se filtra por p_practica_id acá: ese filtro descartaba las horas cruzadas en
  -- silencio (el total ejecutado dejaba de cuadrar con Horas por encargo).
  category_exec AS (
    SELECT
      h.exec_category_id AS category_id,
      SUM(h.hours_logged) FILTER (WHERE h.bucket = 'approved' AND h.date_worked BETWEEN p_start AND p_end) AS approved_hours,
      SUM(h.hours_logged) FILTER (WHERE h.bucket = 'pending' AND h.date_worked BETWEEN p_start AND p_end) AS pending_hours
    FROM hours h
    GROUP BY h.exec_category_id
  ),
  categories_joined AS (
    SELECT
      COALESCE(cb.category_id, ce.category_id) AS category_id,
      cb.category_name AS cb_category_name,
      cb.display_order AS cb_display_order,
      COALESCE(cb.budget_hours, 0) AS budget_hours,
      COALESCE(ce.approved_hours, 0) AS approved_hours,
      COALESCE(ce.pending_hours, 0) AS pending_hours
    FROM category_budget cb
    FULL OUTER JOIN category_exec ce ON ce.category_id = cb.category_id
  ),
  -- practica_abbr (2026-09-20): con el re-mapeo de arriba ya no hay filas repetidas dentro
  -- de una práctica, pero en la vista "Todas" siguen conviviendo legítimamente el 'Socio' de
  -- cada práctica. La UI usa esta abreviatura para desambiguar SOLO cuando un mismo nombre
  -- aparece más de una vez -- con una práctica elegida, la etiqueta queda limpia.
  categories_rows AS (
    SELECT
      cj.category_id,
      COALESCE(cj.cb_category_name, cat.category_name) AS category_name,
      COALESCE(cj.cb_display_order, cat.display_order) AS display_order,
      pr.abbreviation AS practica_abbr,
      cj.budget_hours, cj.approved_hours, cj.pending_hours
    FROM categories_joined cj
    LEFT JOIN public.categories cat ON cat.category_id = cj.category_id
    LEFT JOIN public.practicas pr ON pr.practica_id = cat.practica_id
  ),
  categories_total AS (
    SELECT COALESCE(SUM(budget_hours), 0) AS total_budget_hours FROM categories_rows
  ),
  categories_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'category_id', category_id, 'category_name', category_name, 'display_order', display_order,
      'practica_abbr', practica_abbr,
      'budget_hours', budget_hours, 'approved_hours', approved_hours, 'pending_hours', pending_hours
    ) ORDER BY budget_hours DESC NULLS LAST), '[]'::jsonb) AS items
    FROM categories_rows
  ),

  -- ── 19. Presupuesto de personal: wo_staffing_requirements vs distintos que cargaron
  -- horas, sin filtrar por aprobación (§6.3 de decisiones) ────────────────────────────
  staffing_budget AS (
    SELECT wsr.category_id, SUM(wsr.staff_count) AS staff_count
    FROM scope s
    JOIN public.wo_staffing_requirements wsr ON wsr.wo_id = s.wo_id AND s.approval_status = 'Approved'
    GROUP BY wsr.category_id
  ),
  -- Mismo re-mapeo que category_exec (ver el comentario del CTE `hours`): la persona cuenta
  -- en la categoría homónima de la práctica del encargo que trabajó, no en la de su ficha.
  staffing_exec AS (
    SELECT h.exec_category_id AS category_id, COUNT(DISTINCT h.staff_id) AS executed
    FROM hours h
    WHERE h.date_worked BETWEEN p_start AND p_end
    GROUP BY h.exec_category_id
  ),
  staffing_joined AS (
    SELECT
      COALESCE(sb.category_id, se.category_id) AS category_id,
      sb.staff_count AS budgeted,
      COALESCE(se.executed, 0) AS executed
    FROM staffing_budget sb
    FULL OUTER JOIN staffing_exec se ON se.category_id = sb.category_id
  ),
  staffing_rows AS (
    SELECT sj.category_id, cat.category_name, cat.display_order, pr.abbreviation AS practica_abbr, sj.budgeted, sj.executed
    FROM staffing_joined sj
    LEFT JOIN public.categories cat ON cat.category_id = sj.category_id
    LEFT JOIN public.practicas pr ON pr.practica_id = cat.practica_id
  ),
  staffing_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'category_id', category_id, 'category_name', category_name, 'display_order', display_order,
      'practica_abbr', practica_abbr, 'budgeted', budgeted, 'executed', executed
    ) ORDER BY budgeted DESC NULLS LAST), '[]'::jsonb) AS items
    FROM staffing_rows
  ),

  -- ── 20. Facturación: installments_full (★ dash_socio), by_status acotado al periodo
  -- por agreed_invoice_date (a diferencia de dash_socio, que no lo acota) ────────────────
  installments_full AS (
    SELECT
      i.installment_id, i.installment_number, w.wo_id, w.engagement_id, w.plan_id,
      i.status, i.agreed_invoice_date, i.agreed_payment_date,
      i.collection_invoice_date, i.collection_payment_date, i.payment_date_actual,
      -- Cobranzas Fase 1 (issue #352): fechas VIGENTES y estado de calendario, calculados
      -- una sola vez aqui para que ningun bloque de abajo repita el criterio.
      --   * current_invoice_date = la reprogramada si la hubo, si no la del contrato.
      --   * current_due_date     = el vencimiento REAL (facturacion real + dias habiles);
      --                            cae a la pactada solo si falta (anomalia de datos).
      --   * calendar_state       = la regla unica de mora (decision del operador Q4), la
      --                            misma que usan la pantalla, los avisos y el cron.
      COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS current_invoice_date,
      COALESCE(i.collection_payment_date, i.agreed_payment_date) AS current_due_date,
      public.wo_installment_calendar_state(
        i.status, i.agreed_invoice_date, i.current_invoice_date,
        i.agreed_payment_date, i.collection_payment_date,
        (SELECT today FROM now_ctx)) AS calendar_state,
      -- Cobranzas Fase 9: lo que el cliente DEBE (o pago), no el monto del contrato: el monto
      -- mas los descuentos vigentes en la moneda de la cuota, igual que amount_effective en la
      -- pantalla de Cobranzas. Sin esto todo KPI de una cuota con descuento la contaba entera.
      COALESCE(i.amount, i.percentage * w.installment_base / 100)
        + public.installment_adjustments_total(i.installment_id, COALESCE(i.currency, w.currency)) AS amount_native,
      -- La moneda que cuenta es la de la CUOTA, no la de la OT (Cobranzas Fase 6/7). Una cuota
      -- puede ir en Bs aunque la OT sea en USD, y la fila de gastos ejecutados nace siempre en
      -- Bs: valuarla con el TC de la OT la multiplicaba por ~7 en todos los KPI. Para una
      -- cuota en Bs los tres TC son 1; para el resto, lo de siempre.
      CASE WHEN COALESCE(i.currency, w.currency) = 'BOB' THEN 1
           ELSE w.rate_to_bob END AS rate_to_bob,
      CASE WHEN COALESCE(i.currency, w.currency) = 'BOB' THEN 1
           ELSE COALESCE(i.invoice_exchange_rate, w.rate_to_bob) END AS invoice_rate,
      CASE WHEN COALESCE(i.currency, w.currency) = 'BOB' THEN 1
           ELSE COALESCE(i.payment_exchange_rate, i.invoice_exchange_rate, w.rate_to_bob) END AS payment_rate
    FROM wo w
    JOIN public.wo_payment_installments i ON i.wo_id = w.wo_id
  ),
  collections_by_status AS (
    SELECT jsonb_build_object(
      'collected', jsonb_build_object(
        'count', COUNT(*) FILTER (WHERE inst.status = 'Completed' AND inst.agreed_invoice_date BETWEEN p_start AND p_end),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.payment_rate) FILTER (
          WHERE inst.status = 'Completed' AND inst.agreed_invoice_date BETWEEN p_start AND p_end), 0)),
      'invoiced', jsonb_build_object(
        'count', COUNT(*) FILTER (WHERE inst.status IN ('Invoiced', 'Overdue') AND inst.agreed_invoice_date BETWEEN p_start AND p_end),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.invoice_rate) FILTER (
          WHERE inst.status IN ('Invoiced', 'Overdue') AND inst.agreed_invoice_date BETWEEN p_start AND p_end), 0)),
      'in_arrears', jsonb_build_object(
        'count', COUNT(*) FILTER (
          WHERE inst.calendar_state = 'billing_late'
            AND inst.agreed_invoice_date BETWEEN p_start AND p_end),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.rate_to_bob) FILTER (
          WHERE inst.calendar_state = 'billing_late'
            AND inst.agreed_invoice_date BETWEEN p_start AND p_end), 0)),
      'upcoming', jsonb_build_object(
        'count', COUNT(*) FILTER (
          WHERE inst.status = 'Pending' AND inst.calendar_state <> 'billing_late'
            AND inst.agreed_invoice_date BETWEEN p_start AND p_end),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.rate_to_bob) FILTER (
          WHERE inst.status = 'Pending' AND inst.calendar_state <> 'billing_late'
            AND inst.agreed_invoice_date BETWEEN p_start AND p_end), 0))
    ) AS by_status
    FROM installments_full inst
  ),
  collections_next7 AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'installment_id', inst.installment_id, 'wo_id', inst.wo_id, 'engagement_id', inst.engagement_id,
        'engagement_code', e.engagement_code, 'installment_number', inst.installment_number,
        'client_legal_name', cl.client_legal_name,
        'kind', CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN 'collect' ELSE 'invoice' END,
        'date', CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN inst.current_due_date ELSE inst.current_invoice_date END,
        -- review.md dash_cartera iteración 4, G-01 (2026-09-22): igual que dash_socio --
        -- una cuota ya facturada (Invoiced/Overdue) se valora al TC congelado de su factura
        -- (invoice_rate), NO al TC del plan (rate_to_bob).
        'amount_bob', CASE WHEN inst.status IN ('Invoiced', 'Overdue')
                        THEN inst.amount_native * inst.invoice_rate
                        ELSE inst.amount_native * inst.rate_to_bob END
      ) ORDER BY CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN inst.current_due_date ELSE inst.current_invoice_date END
    ), '[]'::jsonb) AS items
    FROM installments_full inst
    JOIN public.engagements e ON e.engagement_id = inst.engagement_id
    JOIN public.clients cl ON cl.client_id = e.client_id
    WHERE
      -- Cobranzas Fase 1 (issue #352): la ventana de 7 dias mira las fechas VIGENTES
      -- (current_due_date / current_invoice_date del CTE), no las pactadas: una cuota
      -- reprogramada o facturada tarde aparecia en la semana equivocada.
      (inst.status IN ('Invoiced', 'Overdue')
        AND inst.current_due_date BETWEEN (SELECT today FROM now_ctx) AND (SELECT today FROM now_ctx) + 7)
      OR
      (inst.status = 'Pending'
        AND inst.current_invoice_date BETWEEN (SELECT today FROM now_ctx) AND (SELECT today FROM now_ctx) + 7)
  ),
  -- Pendientes de facturación y cobro (hoy, sin depender del período): lo que está atrasado y lo que
  -- vence en los próximos 7 días, con el código del encargo y el número de cuota. Mismo estado de
  -- calendario que la pantalla de Cobranzas (installment_calendar_state): billing_late = por facturar con
  -- la fecha vigente ya pasada; overdue = en mora (vencida, o mora manual); billing_due_soon /
  -- payment_due_soon = por facturar / por cobrar dentro de la ventana de 7 días. Un atraso NO caduca: dura
  -- hasta que se factura / cobra o se reprograma. Los de más de 90 días no se listan uno por uno: se agrupan
  -- (facturación y cobro por separado) y cada grupo trae SU MÁS ANTIGUO a la vista. El monto se valora igual
  -- que Próximos 7 días (facturadas al TC de su factura). can_reschedule = quien puede editar el plan de
  -- pagos (admin o gerente del encargo, el mismo criterio de la pantalla y de la RLS).
  collections_pending_base AS (
    SELECT
      inst.installment_id, inst.wo_id, inst.engagement_id, e.engagement_code, inst.installment_number,
      cl.client_legal_name, inst.calendar_state AS state,
      CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN inst.current_due_date ELSE inst.current_invoice_date END AS ref_date,
      CASE WHEN inst.status IN ('Invoiced', 'Overdue')
           THEN inst.amount_native * inst.invoice_rate
           ELSE inst.amount_native * inst.rate_to_bob END AS amount_bob,
      CASE WHEN inst.calendar_state IN ('billing_late', 'overdue')
           THEN GREATEST((SELECT today FROM now_ctx) -
                         CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN inst.current_due_date ELSE inst.current_invoice_date END, 0)
           ELSE GREATEST(CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN inst.current_due_date ELSE inst.current_invoice_date END
                         - (SELECT today FROM now_ctx), 0) END AS days,
      CASE inst.calendar_state WHEN 'overdue' THEN 0 WHEN 'billing_late' THEN 1
                               WHEN 'payment_due_soon' THEN 2 ELSE 3 END AS state_rank,
      ((SELECT role_key FROM caller) = 'admin' OR e.manager_id = (SELECT staff_id FROM caller)) AS can_reschedule
    FROM installments_full inst
    JOIN public.engagements e ON e.engagement_id = inst.engagement_id
    JOIN public.clients cl ON cl.client_id = e.client_id
    WHERE inst.calendar_state IN ('billing_late', 'overdue', 'billing_due_soon', 'payment_due_soon')
  ),
  collections_pending_flagged AS (
    SELECT b.*,
           (b.state IN ('billing_late', 'overdue') AND b.days > 90) AS aged
    FROM collections_pending_base b
  ),
  collections_pending_listed AS (
    -- Orden de la lista: mora (más días arriba), facturación atrasada (más días arriba) y los próximos por fecha.
    -- Cupo por tipo (rn_cat <= 4): sin él, la mora (16 cuotas) llenaba la lista y la facturación atrasada
    -- quedaba escondida detrás de «+N más».
    SELECT f.*,
           ROW_NUMBER() OVER (
             ORDER BY f.state_rank,
                      CASE WHEN f.state_rank <= 1 THEN f.days END DESC NULLS LAST,
                      CASE WHEN f.state_rank >= 2 THEN f.ref_date END ASC NULLS LAST,
                      f.engagement_code, f.installment_number) AS rn,
           ROW_NUMBER() OVER (
             PARTITION BY LEAST(f.state_rank, 2)
             ORDER BY CASE WHEN f.state_rank <= 1 THEN f.days END DESC NULLS LAST,
                      CASE WHEN f.state_rank >= 2 THEN f.ref_date END ASC NULLS LAST,
                      f.state_rank, f.engagement_code, f.installment_number) AS rn_cat
    FROM collections_pending_flagged f
    WHERE NOT f.aged
  ),
  collections_pending AS (
    SELECT
      (SELECT COUNT(*) FROM collections_pending_flagged) AS total,
      (SELECT COUNT(*) FROM collections_pending_listed WHERE rn_cat > 4) AS more,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'installment_id', l.installment_id, 'wo_id', l.wo_id, 'engagement_id', l.engagement_id,
          'engagement_code', l.engagement_code, 'installment_number', l.installment_number,
          'client_legal_name', l.client_legal_name, 'state', l.state, 'date', l.ref_date,
          'days', l.days, 'amount_bob', l.amount_bob, 'can_reschedule', l.can_reschedule
        ) ORDER BY l.rn) FROM collections_pending_listed l WHERE l.rn_cat <= 4), '[]'::jsonb) AS items,
      (SELECT jsonb_build_object(
          'count', COUNT(*),
          'amount_bob', COALESCE(SUM(a.amount_bob), 0),
          'oldest', (SELECT jsonb_build_object(
              'installment_id', o.installment_id, 'wo_id', o.wo_id, 'engagement_code', o.engagement_code,
              'installment_number', o.installment_number, 'client_legal_name', o.client_legal_name,
              'state', o.state, 'date', o.ref_date, 'days', o.days, 'amount_bob', o.amount_bob,
              'can_reschedule', o.can_reschedule)
            FROM collections_pending_flagged o
            WHERE o.aged AND o.state = 'billing_late'
            ORDER BY o.days DESC, o.engagement_code, o.installment_number LIMIT 1))
         FROM collections_pending_flagged a WHERE a.aged AND a.state = 'billing_late') AS aged_billing,
      (SELECT jsonb_build_object(
          'count', COUNT(*),
          'amount_bob', COALESCE(SUM(a.amount_bob), 0),
          'oldest', (SELECT jsonb_build_object(
              'installment_id', o.installment_id, 'wo_id', o.wo_id, 'engagement_code', o.engagement_code,
              'installment_number', o.installment_number, 'client_legal_name', o.client_legal_name,
              'state', o.state, 'date', o.ref_date, 'days', o.days, 'amount_bob', o.amount_bob,
              'can_reschedule', o.can_reschedule)
            FROM collections_pending_flagged o
            WHERE o.aged AND o.state = 'overdue'
            ORDER BY o.days DESC, o.engagement_code, o.installment_number LIMIT 1))
         FROM collections_pending_flagged a WHERE a.aged AND a.state = 'overdue') AS aged_payment,
      -- Facturadas que aún no se cobran (hoy): para que facturar no borre el rastro de lo que falta cobrar.
      (SELECT jsonb_build_object(
          'count', COUNT(*),
          'amount_bob', COALESCE(SUM(inst.amount_native * inst.invoice_rate), 0))
         FROM installments_full inst WHERE inst.status IN ('Invoiced', 'Overdue')) AS invoiced_open
  ),
  avg_collection_days_agg AS (
    SELECT AVG(COALESCE(inst.payment_date_actual, inst.collection_payment_date) - inst.collection_invoice_date)
             FILTER (WHERE inst.status = 'Completed'
                       AND COALESCE(inst.payment_date_actual, inst.collection_payment_date) BETWEEN p_start AND p_end
             ) AS avg_days
    FROM installments_full inst
  ),

  -- ── 21. Gastos de la cartera: solo revisado_asistente = ejecutado -- decisión del
  -- operador 2026-09-18, corrige inconsistencia con partner_overview() (★ dash_socio
  -- :450-461, donde ya distinguía reviewed_bob=revisado_asistente de
  -- manager_approved_bob=aprobado_gerente "solo tooltip"): un gasto se considera "ejecutado"
  -- únicamente cuando concluye el flujo completo (Contabilidad revisa, revisado_asistente),
  -- NO cuando el gerente lo aprueba (aprobado_gerente es un paso intermedio, todavía puede
  -- ser observado/rechazado por Contabilidad). pending_count ahora incluye aprobado_gerente
  -- (sigue "pendiente" desde la óptica de Contabilidad, aunque el gerente ya lo aprobó) para
  -- que ningún gasto no rechazado/no observado desaparezca del resumen. top3 por encargo,
  -- sobregirados primero (decisiones.md §7) ──────────────────────────────────
  expenses_by_engagement AS (
    SELECT
      w.engagement_id,
      COALESCE(w.expense_budget * w.rate_to_bob, 0) AS budget_bob,
      COALESCE(SUM(fre.amount * CASE fre.currency WHEN 'BOB' THEN 1 ELSE COALESCE(w.rate_to_bob, (SELECT rate FROM default_rate)) END)
        FILTER (WHERE fre.status = 'revisado_asistente' AND fre.expense_date BETWEEN p_start AND p_end), 0) AS executed_bob,
      COUNT(*) FILTER (WHERE fre.status IN ('pendiente_aprobacion', 'aprobado_gerente')) AS pending_count,
      COUNT(*) FILTER (WHERE fre.status = 'revisado_asistente' AND fre.expense_date BETWEEN p_start AND p_end) AS approved_count
    FROM wo w
    LEFT JOIN public.fund_request_expenses fre ON fre.wo_id = w.wo_id
    GROUP BY w.engagement_id, w.expense_budget, w.rate_to_bob
  ),
  expenses_totals AS (
    SELECT
      COALESCE(SUM(budget_bob), 0) AS budget_bob,
      COALESCE(SUM(executed_bob), 0) AS executed_bob,
      COALESCE(SUM(pending_count), 0) AS pending_count,
      COALESCE(SUM(approved_count), 0) AS approved_count
    FROM expenses_by_engagement
  ),
  expenses_top3_base AS (
    SELECT
      ebe.engagement_id, s.engagement_code, s.client_legal_name,
      ebe.budget_bob, ebe.executed_bob,
      (ebe.executed_bob / NULLIF(ebe.budget_bob, 0)) * 100 AS pct
    FROM expenses_by_engagement ebe
    JOIN scope s ON s.engagement_id = ebe.engagement_id
    WHERE ebe.budget_bob > 0
  ),
  expenses_top3 AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'engagement_id', engagement_id, 'engagement_code', engagement_code, 'client_legal_name', client_legal_name,
      'budget_bob', budget_bob, 'executed_bob', executed_bob, 'pct', pct
    ) ORDER BY (pct > 100) DESC, pct DESC, executed_bob DESC), '[]'::jsonb) AS items
    FROM (
      SELECT * FROM expenses_top3_base
      ORDER BY (pct > 100) DESC, pct DESC, executed_bob DESC
      LIMIT 3
    ) t3
  ),

  -- ── 22. Cola de aprobación (enriquecida, §7.1 de decisiones): horas totales, personas
  -- distintas, antigüedad en semanas, alerta a partir de retro_days ────────────────────
  approval_queue_rows AS (
    SELECT
      tla.approval_id, tla.engagement_id, s.engagement_code, tp.week_start_date, tp.staff_id,
      COALESCE(st.short_name, TRIM(BOTH FROM (COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')))) AS staff_name,
      COALESCE(h.hours, 0) AS hours,
      ((SELECT today FROM now_ctx) - tp.week_start_date) AS days_old
    FROM public.timesheet_line_approvals tla
    JOIN scope s ON s.engagement_id = tla.engagement_id
    JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
    LEFT JOIN public.staff st ON st.staff_id = tp.staff_id
    LEFT JOIN LATERAL (
      SELECT SUM(te.hours_logged) AS hours FROM public.time_entries te
      WHERE te.period_id = tla.period_id AND te.engagement_id = tla.engagement_id AND te.activity_id = tla.activity_id
        AND COALESCE(te.is_forecast, false) = false  -- 261215 §7.4: sin proyecciones
    ) h ON true
    WHERE tla.status = 'pending'
      AND tp.submitted_at IS NOT NULL                -- 261215 §7.4: solo boletas con envio vigente
  ),
  approval_queue_derived AS (
    SELECT aqr.*,
      FLOOR(aqr.days_old / 7.0)::int AS weeks_old,
      (aqr.days_old >= (SELECT retro_days FROM retro_days_ctx)) AS alert
    FROM approval_queue_rows aqr
  ),
  approval_queue_agg AS (
    SELECT
      COALESCE(SUM(hours), 0) AS total_hours,
      COUNT(DISTINCT staff_id) AS distinct_people,
      COUNT(*) AS total_count
    FROM approval_queue_derived
  ),
  -- MF-03 (review.md iteración 1): la consolidación por persona va ANTES del LIMIT. Cuando
  -- el recorte se hacía sobre líneas crudas, una sola persona con 20 líneas pendientes
  -- agotaba el cupo y TODAS las demás desaparecían del payload -- el frontend, que agrupa
  -- después, no tenía forma de saberlo y el "+N más" tampoco las contaba. Se conserva la
  -- línea MÁS ANTIGUA de cada persona (mayor days_old), que es la que decide la alerta.
  approval_queue_per_person AS (
    SELECT DISTINCT ON (aqd.staff_id) aqd.*
    FROM approval_queue_derived aqd
    ORDER BY aqd.staff_id, aqd.days_old DESC, aqd.week_start_date ASC, aqd.approval_id
  ),
  approval_queue_items AS (
    -- staff_id viaja para que el cliente deduplique por identidad y no por nombre visible.
    -- No es PII: la aserción #22 de la suite prohíbe email / id_number / auth_user_id.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'approval_id', approval_id, 'staff_id', staff_id, 'staff_name', staff_name,
      'engagement_id', engagement_id,
      'engagement_code', engagement_code, 'week_start_date', week_start_date, 'hours', hours,
      'weeks_old', weeks_old, 'alert', alert
    ) ORDER BY week_start_date ASC), '[]'::jsonb) AS items
    FROM (SELECT * FROM approval_queue_per_person ORDER BY week_start_date ASC LIMIT 20) t
  ),

  -- ── 23. Hitos: ventana fija ±1 mes (decisiones.md §7.2); ignoran Periodo, respetan
  -- Cliente ───────────────────────────────────────────────────────────────────────────
  milestones_closing AS (
    SELECT 'closing'::text AS kind, s.fecha_cierre AS date, s.engagement_id,
           s.engagement_code, s.engagement_name, NULL::int AS weeks
    FROM scope s CROSS JOIN milestone_window mw
    WHERE s.fecha_cierre BETWEEN mw.win_start AND mw.win_end
  ),
  milestones_new_engagement AS (
    SELECT 'new_engagement'::text, (s.created_at AT TIME ZONE 'America/La_Paz')::date, s.engagement_id, s.engagement_code, s.engagement_name, NULL::int
    FROM scope s CROSS JOIN now_ctx nc
    WHERE (s.created_at AT TIME ZONE 'America/La_Paz')::date BETWEEN (nc.today - interval '1 month')::date AND nc.today
  ),
  milestones_wo_approved AS (
    SELECT 'wo_approved'::text, (s.approved_at AT TIME ZONE 'America/La_Paz')::date, s.engagement_id, s.engagement_code, s.engagement_name, NULL::int
    FROM scope s CROSS JOIN now_ctx nc
    WHERE s.approved_at IS NOT NULL AND (s.approved_at AT TIME ZONE 'America/La_Paz')::date BETWEEN (nc.today - interval '1 month')::date AND nc.today
  ),
  milestones_risk_approved AS (
    SELECT 'risk_approved'::text, (s.risk_approved_at AT TIME ZONE 'America/La_Paz')::date, s.engagement_id, s.engagement_code, s.engagement_name, NULL::int
    FROM scope s CROSS JOIN now_ctx nc
    WHERE s.risk_approved_at IS NOT NULL AND (s.risk_approved_at AT TIME ZONE 'America/La_Paz')::date BETWEEN (nc.today - interval '1 month')::date AND nc.today
  ),
  milestones_assignment AS (
    SELECT 'assignment'::text, (pe.occurred_at AT TIME ZONE 'America/La_Paz')::date, pe.engagement_id, s.engagement_code, s.engagement_name, NULL::int
    FROM public.portfolio_events pe
    JOIN scope s ON s.engagement_id = pe.engagement_id
    CROSS JOIN caller c
    CROSS JOIN now_ctx nc
    WHERE pe.subject_staff_id = c.staff_id
      AND (pe.occurred_at AT TIME ZONE 'America/La_Paz')::date BETWEEN (nc.today - interval '1 month')::date AND nc.today
  ),
  -- Un hito por FECHA: la cola de aprobación trae una fila por persona y semana, y varias comparten el
  -- mismo cierre; sin agrupar, la lista repetía «Plazo de carga» con la misma fecha y ocupaba el tope de 40.
  milestones_lock_deadline AS (
    SELECT 'lock_deadline'::text,
           (aqd.week_start_date + 6 + (SELECT retro_days FROM retro_days_ctx)),
           NULL::uuid, NULL::text, NULL::text, MAX(aqd.weeks_old)
    FROM approval_queue_derived aqd
    CROSS JOIN milestone_window mw
    CROSS JOIN now_ctx nc
    WHERE (aqd.week_start_date + 6 + (SELECT retro_days FROM retro_days_ctx)) BETWEEN nc.today AND mw.win_end
    GROUP BY (aqd.week_start_date + 6 + (SELECT retro_days FROM retro_days_ctx))
  ),
  -- Trazabilidad de cuotas: cuándo se FACTURÓ y cuándo se COBRÓ (último mes). Una cuota facturada y ya cobrada
  -- muestra solo el hito de cobrada (el de facturada es solo de las que siguen por cobrar). Fecha real:
  -- collection_invoice_date (facturación) y payment_date_actual (cobro; si falta, la de cobranza).
  milestones_installments AS (
    SELECT x.kind, x.date, x.engagement_id, x.engagement_code, x.engagement_name, NULL::int AS weeks, x.installment_number
    FROM (
      SELECT CASE WHEN inst.status = 'Completed' THEN 'installment_completed' ELSE 'installment_invoiced' END AS kind,
             CASE WHEN inst.status = 'Completed'
                  THEN COALESCE(inst.payment_date_actual, inst.collection_payment_date)
                  ELSE inst.collection_invoice_date END AS date,
             s.engagement_id, s.engagement_code, s.engagement_name, inst.installment_number
      FROM installments_full inst
      JOIN scope s ON s.engagement_id = inst.engagement_id
      WHERE inst.status IN ('Invoiced', 'Overdue', 'Completed')
    ) x
    CROSS JOIN now_ctx nc
    WHERE x.date BETWEEN (nc.today - interval '1 month')::date AND nc.today
  ),
  milestones_all AS (
    SELECT m.*, NULL::int AS installment_number FROM (
      SELECT * FROM milestones_closing
      UNION ALL SELECT * FROM milestones_new_engagement
      UNION ALL SELECT * FROM milestones_wo_approved
      UNION ALL SELECT * FROM milestones_risk_approved
      UNION ALL SELECT * FROM milestones_assignment
      UNION ALL SELECT * FROM milestones_lock_deadline
    ) m
    UNION ALL SELECT * FROM milestones_installments
  ),
  milestones_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'kind', kind, 'date', date, 'engagement_id', engagement_id, 'engagement_code', engagement_code,
      'engagement_name', engagement_name, 'weeks', weeks, 'installment_number', installment_number
    ) ORDER BY date, kind, engagement_code, installment_number NULLS FIRST, engagement_id), '[]'::jsonb) AS items
    -- Tope repartido: los 20 pasados más recientes y los 20 próximos más cercanos. Con un solo tope de 40
    -- por fecha ascendente, una carga masiva (decenas de «Nuevo» el mismo día) dejaba sin lugar a lo que viene.
    -- Con desempate fijo (kind, código, cuota, id): con más de 20 hitos el mismo día, los mismos 20 siempre.
    FROM (
      (SELECT * FROM milestones_all WHERE date < (SELECT today FROM now_ctx)
         ORDER BY date DESC, kind DESC, engagement_code DESC, installment_number DESC NULLS LAST, engagement_id DESC LIMIT 20)
      UNION ALL
      (SELECT * FROM milestones_all WHERE date >= (SELECT today FROM now_ctx)
         ORDER BY date, kind, engagement_code, installment_number NULLS FIRST, engagement_id LIMIT 20)
    ) m
  ),

  -- ── 24. Horas por encargo: tabla simple, reacciona a Cliente; horas ACUMULADAS del encargo ──
  -- (las mismas que Encargo: aprobadas + pendientes hasta el domingo de la semana actual), no las del
  -- período: contra el presupuesto TOTAL, las del período daban un % de consumo engañoso.
  engagement_rows_agg AS (
    SELECT
      s.engagement_id, s.engagement_code, s.engagement_name, s.client_legal_name,
      COALESCE(ebt.budget_hours, 0) AS budget_hours,
      COALESCE(elh.lifetime_approved, 0) AS approved_hours,
      COALESCE(elh.lifetime_pending, 0) AS pending_hours,
      (COALESCE(elh.lifetime_hours, 0) > COALESCE(ebt.budget_hours, 0)) AS over_budget,
      CASE WHEN COALESCE(ebt.budget_hours, 0) > 0
           THEN (COALESCE(elh.lifetime_approved, 0) + COALESCE(elh.lifetime_pending, 0)) / ebt.budget_hours
           ELSE 0 END AS consumption_ratio
    FROM scope s
    LEFT JOIN engagement_budget_total ebt ON ebt.engagement_id = s.engagement_id
    LEFT JOIN engagement_lifetime_hours elh ON elh.engagement_id = s.engagement_id
  ),
  engagement_rows_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'engagement_id', engagement_id, 'engagement_code', engagement_code, 'engagement_name', engagement_name,
      'client_legal_name', client_legal_name, 'budget_hours', budget_hours, 'approved_hours', approved_hours,
      'pending_hours', pending_hours, 'over_budget', over_budget
    ) ORDER BY consumption_ratio DESC), '[]'::jsonb) AS items
    FROM (SELECT * FROM engagement_rows_agg ORDER BY consumption_ratio DESC LIMIT 200) t
  ),

  -- ── 25. Conteos de alcance (meta) ────────────────────────────────────────────────────
  scope_counts AS (
    SELECT
      (SELECT COUNT(*) FROM scope_all) AS unfiltered_scope_count,
      (SELECT COUNT(*) FROM scope) AS scope_count
  ),

  -- ── 26. Fila resumen "Encargos finalizados" (pedido del operador 2026-09-19): encargos
  -- que cerraron (estado efectivo 7) DENTRO del periodo visible ([p_start, p_end], por
  -- end_date -- mismo criterio que ya usa finalized_scope en partner_overview() para
  -- "finalizados en el periodo"), acotados a role_scope + funcion=1 + filtro de Cliente
  -- (NO por año fiscal: un encargo se cierra en una fecha real, no en un ejercicio
  -- seleccionable). budget_hours/executed_hours son de VIDA COMPLETA del encargo (para
  -- reflejar el desempeño final, no solo lo cargado durante la ventana de cierre);
  -- executed_expenses_bob usa la misma regla recién corregida en el bloque de Gastos
  -- (solo revisado_asistente = ejecutado, aprobado_gerente no cuenta).
  finalized_scope AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.state = 7
      AND rs.funcion = 1
      AND rs.end_date BETWEEN p_start AND p_end
      AND (p_client_id IS NULL OR rs.client_id = p_client_id)
      AND (p_practica_id IS NULL OR rs.practica = (SELECT code FROM public.practicas WHERE practica_id = p_practica_id))
  ),
  finalized_wo AS (
    SELECT
      fs.engagement_id, wo.wo_id, wo.currency,
      CASE
        WHEN wo.currency = 'BOB' THEN 1
        WHEN p.exchange_rate IS NOT NULL THEN p.exchange_rate
        WHEN wo.currency = 'USD' THEN (SELECT rate FROM default_rate)
        ELSE NULL
      END AS rate_to_bob
    FROM finalized_scope fs
    JOIN public.work_orders wo ON wo.engagement_id = fs.engagement_id AND wo.approval_status = 'Approved'
    LEFT JOIN public.wo_payment_plan p ON p.wo_id = wo.wo_id
  ),
  finalized_count AS (
    SELECT COUNT(*) AS cnt FROM finalized_scope
  ),
  finalized_budget AS (
    SELECT COALESCE(SUM(bl.budgeted_hours), 0) AS budget_hours
    FROM finalized_wo fw
    JOIN public.wo_budget_lines bl ON bl.wo_id = fw.wo_id
  ),
  -- 261215-horas_usadas §7.4: solo las ejecutadas (aprobadas + pendientes de boletas enviadas), de
  -- vida completa; antes entraban tambien borradores, retiradas y proyecciones sin linea.
  finalized_hours AS (
    SELECT COALESCE(SUM(v.hours_logged), 0) AS executed_hours
    FROM finalized_scope fs
    JOIN dashboard_internal.v_execution_hours v ON v.engagement_id = fs.engagement_id
    WHERE v.bucket IN ('approved', 'pending')
  ),
  finalized_expenses AS (
    SELECT COALESCE(SUM(
      fre.amount * CASE fre.currency WHEN 'BOB' THEN 1 ELSE COALESCE(fw.rate_to_bob, (SELECT rate FROM default_rate)) END
    ) FILTER (WHERE fre.status = 'revisado_asistente'), 0) AS executed_bob
    FROM finalized_wo fw
    JOIN public.fund_request_expenses fre ON fre.wo_id = fw.wo_id
  )

  -- ── 27. Ensamblado final (§7.3 del plan: forma exacta del payload) ───────────────────
  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'role_key', c.role_key,
      'scope_kind', CASE WHEN c.role_key IN ('admin', 'senior_partner') THEN 'firm' ELSE 'own' END,
      'practica_name', cs.practica_name,
      'scope_count', sc.scope_count,
      'unfiltered_scope_count', sc.unfiltered_scope_count,
      'fiscal_year', p_fiscal_year,
      'retro_days', rd.retro_days,
      'today', nc.today
    ),
    'filters', jsonb_build_object('clients', fa.clients, 'practicas', fa.practicas),
    'kpis', jsonb_build_object(
      'engagements', jsonb_build_object('total', ke.total, 'approved', ke.approved, 'emergency', ke.emergency),
      'clients_services', jsonb_build_object(
        'clients', kcs.clients, 'services', kcs.services,
        'previous_clients', kcs.previous_clients, 'previous_services', kcs.previous_services
      ),
      'my_role_hours', jsonb_build_object(
        'role_key', cc.role_key, 'role_label', cc.role_label,
        'budget', krb.budget, 'approved', kre.approved, 'pending', kre.pending
      ),
      'portfolio_progress', jsonb_build_object('budget', kpb.budget, 'approved', kpe.approved, 'pending', kpe.pending),
      'review', jsonb_build_object(
        'over_budget_count', kr.over_budget_count, 'pending_wo_count', kr.pending_wo_count,
        'pending_risk_count', kr.pending_risk_count
      )
    ),
    'activities', jsonb_build_object('total_budget_hours', atot.total_budget_hours, 'items', aj.items),
    'categories', jsonb_build_object('total_budget_hours', ctot.total_budget_hours, 'items', cj.items),
    'staffing', stf.items,
    'collections', jsonb_build_object(
      'by_status', cbs.by_status, 'next_7_days', n7.items, 'avg_collection_days', acd.avg_days,
      'pending', cp.items, 'pending_total', cp.total, 'pending_more', cp.more,
      'pending_aged', jsonb_build_object('billing', cp.aged_billing, 'payment', cp.aged_payment),
      'invoiced_open', cp.invoiced_open
    ),
    'expenses', jsonb_build_object(
      'budget_bob', et.budget_bob, 'executed_bob', et.executed_bob,
      'pending_count', et.pending_count, 'approved_count', et.approved_count, 'top3', et3.items
    ),
    'approval_queue', jsonb_build_object(
      'total_hours', aqa.total_hours, 'distinct_people', aqa.distinct_people,
      'total_count', aqa.total_count, 'items', aqi.items
    ),
    'milestones', mj.items,
    'engagement_rows', erj.items,
    'finalized_summary', jsonb_build_object(
      'count', fzc.cnt, 'budget_hours', fzb.budget_hours,
      'executed_hours', fzh.executed_hours, 'executed_expenses_bob', fze.executed_bob
    )
  )
  FROM caller c
  CROSS JOIN caller_staff cs
  CROSS JOIN caller_category cc
  CROSS JOIN now_ctx nc
  CROSS JOIN retro_days_ctx rd
  CROSS JOIN scope_counts sc
  CROSS JOIN filters_agg fa
  CROSS JOIN kpi_engagements ke
  CROSS JOIN kpi_clients_services kcs
  CROSS JOIN kpi_role_budget krb
  CROSS JOIN kpi_role_exec kre
  CROSS JOIN kpi_portfolio_budget kpb
  CROSS JOIN kpi_portfolio_exec kpe
  CROSS JOIN kpi_review kr
  CROSS JOIN activities_total atot
  CROSS JOIN activities_json aj
  CROSS JOIN categories_total ctot
  CROSS JOIN categories_json cj
  CROSS JOIN staffing_json stf
  CROSS JOIN collections_by_status cbs
  CROSS JOIN collections_next7 n7
  CROSS JOIN collections_pending cp
  CROSS JOIN avg_collection_days_agg acd
  CROSS JOIN expenses_totals et
  CROSS JOIN expenses_top3 et3
  CROSS JOIN approval_queue_agg aqa
  CROSS JOIN approval_queue_items aqi
  CROSS JOIN milestones_json mj
  CROSS JOIN engagement_rows_json erj
  CROSS JOIN finalized_count fzc
  CROSS JOIN finalized_budget fzb
  CROSS JOIN finalized_hours fzh
  CROSS JOIN finalized_expenses fze
  );

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.portfolio_overview(date, date, integer, date, date, uuid, uuid) IS 'dash_cartera (decisiones.md §4-§8, plan_v2.md §7.1-§7.3): payload único de la pestaña Cartera (5 KPI + 5 filas de bloques) en un round-trip. Gateado por dashboard.portfolio.read (ya concedido a admin/senior_partner/partner/director/manager/ita_manager/tax_manager/risk_partner, cero_13:323-330 -- esta migración no toca esa tabla). Alcance: admin/senior_partner ven toda la firma; el resto SOLO donde es partner_id o manager_id del encargo (role_scope), sin distinción de rol y SIN leer authorization_role_permissions.scope_key -- risk_partner nunca recibe alcance departamental. Base = estado efectivo 4/5 + funcion=1 (Cliente), SIN filtro de fecha a nivel encargo -- los bloques por periodo filtran horas/cuotas/gastos, no encargos. KPI 3 (2026-09-20, decisión del operador) dejó de ser "Horas como Gerente" fijo -- que para un socio daba 0/0 por construcción -- y se adapta a la categoría de la ficha del llamante: my_role_hours.role_label da el título y role_key dirige el cálculo (encargos donde ocupo ese rol estructural + líneas de presupuesto que comparten mi default_role_key, con respaldo por nombre si la categoría no lo tiene poblado). D-1 sobrevive como mecanismo: un gerente sigue sumando ''Gerente'' + ''Gerente/Asociado Senior'' y excluyendo los especialistas. KPI 4 (Avance de cartera) opera sobre scope_fy completo, contando el encargo si el llamante es su socio O su gerente (D-2). p_practica_id (2026-09-19): filtro de Práctica post-alcance, pedido del operador para admin/senior_partner -- NO es un cambio de autorización, role_scope no lo usa. "Horas por categoría"/"Presupuesto de personal" atribuyen cada hora a la categoría homónima de la práctica DEL ENCARGO (hours.exec_category_id), no a la de la ficha de quien la cargó: sin eso, alguien de otra práctica trabajando el encargo abría una segunda fila con el mismo nombre (BUG 2026-09-20, ver el comentario del CTE `hours`). Cada fila viaja con practica_abbr para que la UI desambigüe los homónimos legítimos de la vista "Todas". La Cola de aprobación se consolida por persona (una fila por staff_id, la línea más antigua) ANTES de su LIMIT 20 y emite staff_id: cortando líneas crudas, una sola persona con 20 pendientes escondía a todas las demás del payload (review.md iteración 1, MF-03). Depende de public.effective_engagement_state() y public.latest_exchange_rate(), creadas por 20260915130000_dash_socio_partner_overview.sql -- debe aplicarse después de esa migración. Ver bugs/dashboard/cartera/plan_v2.md §7.3 para el contrato exacto del payload. 261215-horas_usadas: las horas salen de dashboard_internal.v_execution_hours (ejecutadas = aprobadas + pendientes de boletas enviadas, una vez cada una; SQR solo en Auditoria; el socio del encargo se imputa a Socio si la OT tiene presupuesto en Socio, D54); el sobregiro y los KPI 3/4 de FY topan en el domingo de la semana actual de La Paz; la cola de aprobacion exige submitted_at y excluye proyecciones; kpi_role_budget compara con el presupuesto de Socio en los encargos donde soy el socio y la OT presupuesta Socio.';

REVOKE ALL ON FUNCTION public.portfolio_overview(date, date, integer, date, date, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.portfolio_overview(date, date, integer, date, date, uuid, uuid) TO authenticated, service_role;


-- ── partner_overview ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.partner_overview(
  p_start date,
  p_end date,
  p_fiscal_year integer DEFAULT NULL,
  p_client_id uuid DEFAULT NULL,
  p_manager_id uuid DEFAULT NULL,
  p_industry_id uuid DEFAULT NULL,
  p_society_id uuid DEFAULT NULL  -- 2026-09-17: filtro de Sociedad, solo admin/senior_partner
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT public.has_permission('dashboard.partner.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.partner.read';
  END IF;

  v_result := (
  WITH
  -- ── 1. Llamante ──────────────────────────────────────────────────────────────────────
  caller AS (
    SELECT public.get_my_staff_id() AS staff_id,
           public.current_role_key() AS role_key
  ),
  caller_staff AS (
    SELECT s.staff_id AS resolved_staff_id, s.society_id, soc.name AS society_name
    FROM caller c
    LEFT JOIN public.staff s ON s.staff_id = c.staff_id
    LEFT JOIN public.society soc ON soc.society_id = s.society_id
  ),
  -- 261215-horas_usadas §7.4: categoria de la ficha del llamante, para resolver "mi categoria
  -- equivalente en la practica del encargo" en my_partner_budget. LEFT JOIN: siempre 1 fila.
  caller_category AS (
    SELECT s.category_id
    FROM caller c
    LEFT JOIN public.staff s ON s.staff_id = c.staff_id
  ),
  now_ctx AS (
    SELECT ((now() AT TIME ZONE 'America/La_Paz')::date) AS today,
           -- 261215-horas_usadas §3.2: domingo de la semana actual en La Paz (corte operativo del
           -- acumulado: D35/D41). `date_trunc('week', ...)` devuelve el lunes.
           (date_trunc('week', now() AT TIME ZONE 'America/La_Paz')::date + 6) AS week_end
  ),
  default_rate AS (
    SELECT public.latest_exchange_rate() AS rate
  ),

  -- ── 2. Estado efectivo por encargo ───────────────────────────────────────────────────
  eng_state AS (
    SELECT
      e.engagement_id, e.client_id, e.engagement_name, e.partner_id, e.manager_id, e.sqr_id,
      e.society_id, e.start_date, e.end_date, e.anio_fiscal, e.fecha_cierre, e.funcion,
      e.work_order_required, e.engagement_state_override, e.practica,
      cl.industry_id,
      wo.wo_id, wo.currency, wo.season_mode, wo.tax_rate, wo.adjustment_amount,
      wo.approval_status, wo.risk_status, wo.approved_at,
      public.effective_engagement_state(
        e.engagement_state_override, e.work_order_required, wo.wo_id,
        wo.approval_status, wo.risk_status, wo.approved_at,
        e.funcion, e.partner_approval_status
      ) AS state
    FROM public.engagements e
    JOIN public.clients cl ON cl.client_id = e.client_id
    LEFT JOIN public.work_orders wo ON wo.engagement_id = e.engagement_id
  ),

  -- ── 3. Alcance por rol (decisiones.md §2), SIN filtrar por estado todavia ───────────
  -- Correccion del operador (2026-09-16): director/sqr/risk_partner solo entran a la
  -- cartera principal (este CTE, y todo lo que se arma sobre scope_all/scope: KPI1, Bloques
  -- A-H, KPI5) por ser SOCIO del encargo (partner_id = yo). Ser SQR de un encargo (sqr_id =
  -- yo) YA NO alcanza aqui -- ese encargo no cuenta como "de tu cartera", sos parte del
  -- equipo. Las horas de SQR siguen visibles, pero SOLO via kpis.my_sqr_hours (CTEs
  -- my_sqr_engagements/my_sqr_budget/my_sqr_hours mas abajo, seccion 12), que ya eran
  -- siempre personales y NUNCA dependieron de este CTE -- no requieren cambio.
  role_scope AS (
    SELECT es.*
    FROM eng_state es
    CROSS JOIN caller c
    LEFT JOIN caller_staff cs ON true
    WHERE
      c.role_key IN ('senior_partner', 'admin')
      OR (c.role_key = 'partner' AND es.society_id IS NOT NULL AND cs.society_id IS NOT NULL
          AND es.society_id = cs.society_id)
      OR (c.role_key IN ('director', 'sqr', 'risk_partner') AND c.staff_id IS NOT NULL
          AND es.partner_id = c.staff_id)
  ),

  -- ── 4. scope_all: + estado 4/5 + funcion Cliente + filtro de periodo ────────────────
  -- 2026-09-17: revertido el intento de usar fecha_cierre para el filtro de periodo --
  -- vuelve al solapamiento start_date/end_date original (con anio_fiscal cuando el
  -- selector es FY completo). Motivo: start_date/end_date son la vida real del encargo
  -- (overlap con el rango elegido, no exige que empiece o termine adentro); fecha_cierre
  -- sola excluiria encargos activos cuyo cierre cae fuera del rango aunque hayan tenido
  -- horas/facturacion durante el periodo. fecha_cierre sigue usandose para KPI 1
  -- "finalizados en el periodo" y para el pp de cumplimiento del Bloque F (client-side).
  -- 2026-09-17: se agrega `funcion = 1` (Cliente) a la regla base de cartera -- los
  -- encargos con funcion Administrativo(0)/Capacitacion(2)/Calidad(3) NO entran a NINGUN
  -- bloque de este tablero (decision del operador: "toda esta grafica de Practica" es
  -- solo cartera de clientes). `funcion = 1` ya excluye NULL (dato legacy sin clasificar)
  -- sin necesidad de una clausula aparte -- la columna no es NOT NULL hoy (queda para
  -- otro issue), asi que un encargo sin clasificar queda afuera, igual que decidio el
  -- operador para las otras funciones.
  scope_all AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.state IN (4, 5)
      AND rs.funcion = 1
      AND (
        CASE WHEN p_fiscal_year IS NOT NULL THEN rs.anio_fiscal = p_fiscal_year
             ELSE COALESCE(rs.start_date, p_start) <= p_end AND COALESCE(rs.end_date, p_end) >= p_start
        END
      )
  ),

  -- ── 5. Opciones de filtro (desde scope_all, antes de aplicar Cliente/Gerente/Sector) ─
  filters_clients AS (
    SELECT DISTINCT cl.client_id, cl.client_legal_name
    FROM scope_all sa JOIN public.clients cl ON cl.client_id = sa.client_id
  ),
  filters_managers AS (
    SELECT DISTINCT s.staff_id, s.short_name
    FROM scope_all sa JOIN public.staff s ON s.staff_id = sa.manager_id
    WHERE sa.manager_id IS NOT NULL
  ),
  filters_industries AS (
    SELECT DISTINCT i.industry_id, i.industry_name
    FROM scope_all sa JOIN public.industries i ON i.industry_id = sa.industry_id
    WHERE sa.industry_id IS NOT NULL
  ),
  -- 2026-09-17: opciones del filtro de Sociedad. Solo lo consume la UI para
  -- admin/senior_partner, pero se arma igual para cualquier rol (barato: 2 filas fijas).
  -- FIX 2026-09-17 (consolidado en review.md iteracion 2, MF-02): filters_societies NO se
  -- deriva de scope_all. Es un selector cerrado de las sociedades reales de la firma
  -- (decisiones.md §2) -- debe listar siempre las mismas opciones, tenga o no encargos
  -- calificados en el periodo/alcance actual (antes: `SELECT DISTINCT ... FROM scope_all sa
  -- JOIN public.society soc ...` -- una sociedad sin encargos en cartera desaparecia del
  -- selector, hallazgo real de revision visual del operador). Este fix vivia en una
  -- migracion incremental separada (20260917150000) que quedo retirada: como ninguna
  -- migracion de este feature esta aplicada a un ambiente real todavia (confirmado por el
  -- operador, review.md iteracion 2, MF-01), se consolido de vuelta aca en vez de mantener
  -- dos copias completas de partner_overview() (memoria del proyecto: minimizar archivos de
  -- migracion).
  filters_societies AS (
    SELECT soc.society_id, soc.name
    FROM public.society soc
    WHERE soc.is_active
  ),
  filters_agg AS (
    SELECT
      COALESCE((SELECT jsonb_agg(jsonb_build_object('client_id', client_id, 'client_legal_name', client_legal_name)
                                 ORDER BY client_legal_name) FROM filters_clients), '[]'::jsonb) AS clients,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('staff_id', staff_id, 'short_name', short_name)
                                 ORDER BY short_name) FROM filters_managers), '[]'::jsonb) AS managers,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('industry_id', industry_id, 'industry_name', industry_name)
                                 ORDER BY industry_name) FROM filters_industries), '[]'::jsonb) AS industries,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('society_id', society_id, 'name', name)
                                 ORDER BY name) FROM filters_societies), '[]'::jsonb) AS societies
  ),

  -- ── 6. scope: + filtros Cliente/Gerente/Sector/Sociedad del encabezado ──────────────
  scope AS (
    SELECT sa.*
    FROM scope_all sa
    WHERE (p_client_id IS NULL OR sa.client_id = p_client_id)
      AND (p_manager_id IS NULL OR sa.manager_id = p_manager_id)
      AND (p_industry_id IS NULL OR sa.industry_id = p_industry_id)
      AND (p_society_id IS NULL OR sa.society_id = p_society_id)
  ),

  -- ── 6b. scope_previous_year: MISMO alcance/filtros que `scope`, pero para el periodo
  -- desplazado un anio (review.md iteracion 1, MF-02). Antes, `previous_total_bob` sumaba
  -- sobre el `scope` ACTUAL filtrando approved_at al anio pasado -- un encargo que solo
  -- estuvo en cartera el anio pasado (y ya no esta en `scope` hoy) quedaba afuera de la
  -- comparacion. Mismo criterio de "periodo anterior" que ya usa hours_totals.prior_period_*
  -- mas abajo: siempre por solapamiento de fechas desplazado, sin distinguir FY completo
  -- (ninguna otra comparacion "vs anterior" del tablero lo distingue tampoco).
  scope_previous_year AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.state IN (4, 5)
      AND rs.funcion = 1
      -- mismo default "sin fechas = siempre activo" que scope_all, pero contra la
      -- ventana desplazada (NO contra p_start/p_end actuales -- ese era el bug: con
      -- COALESCE(..., p_end) cualquier encargo con start_date/end_date NULL quedaba
      -- excluido siempre, porque p_end > p_end-1y nunca es <= p_end-1y).
      AND COALESCE(rs.start_date, (p_start - interval '1 year')::date) <= (p_end - interval '1 year')::date
      AND COALESCE(rs.end_date, (p_end - interval '1 year')::date) >= (p_start - interval '1 year')::date
      AND (p_client_id IS NULL OR rs.client_id = p_client_id)
      AND (p_manager_id IS NULL OR rs.manager_id = p_manager_id)
      AND (p_industry_id IS NULL OR rs.industry_id = p_industry_id)
      AND (p_society_id IS NULL OR rs.society_id = p_society_id)
  ),

  -- ── 7. wo: OT aprobada por encargo -- honorario, gastos, TC, bases neta/con IVA ─────
  -- Condicion 4.1/4.2: solo cuenta el fee/gastos/horas presupuestadas de una OT con
  -- approval_status = 'Approved' (un override manual puede forzar estado 4/5 aunque la
  -- OT real siga en Draft/Pending_Approval; esa OT no debe aportar dinero al tablero).
  wo_raw AS (
    SELECT
      s.engagement_id, s.wo_id, s.currency, s.season_mode,
      COALESCE(s.tax_rate, 0.16) AS tax_rate,
      COALESCE(s.adjustment_amount, 0) AS adjustment_amount,
      s.approval_status, s.approved_at,
      COALESCE(bl.fee, 0) AS total_standard_fee,
      COALESCE(eb.amt, 0) AS expense_budget,
      p.plan_id, p.exchange_rate AS plan_exchange_rate, p.exchange_rate_mode AS plan_exchange_rate_mode
    FROM scope s
    LEFT JOIN LATERAL (
      SELECT SUM(bl.budgeted_hours * bl.standard_rate) AS fee
      FROM public.wo_budget_lines bl
      WHERE bl.wo_id = s.wo_id AND s.approval_status = 'Approved'
    ) bl ON true
    LEFT JOIN LATERAL (
      SELECT SUM(eb.budgeted_amount) AS amt
      FROM public.wo_expense_budget eb
      WHERE eb.wo_id = s.wo_id AND s.approval_status = 'Approved'
    ) eb ON true
    LEFT JOIN public.wo_payment_plan p ON p.wo_id = s.wo_id
  ),
  wo_rate AS (
    SELECT
      w.*,
      (w.total_standard_fee + w.adjustment_amount) AS fee_net,
      CASE
        WHEN w.currency = 'BOB' THEN 1
        WHEN w.plan_exchange_rate IS NOT NULL THEN w.plan_exchange_rate
        WHEN w.currency = 'USD' THEN (SELECT rate FROM default_rate)
        ELSE NULL
      END AS rate_to_bob
    FROM wo_raw w
  ),
  wo AS (
    SELECT
      w.*,
      -- Cobranzas Fase 7 (decision del operador Q41): la base de las cuotas son SOLO los
      -- honorarios. El presupuesto de gastos salio de aca porque ahora los gastos se cobran
      -- por su propia fila, con lo EJECUTADO; sumarlo a la base los cobraria dos veces.
      w.fee_net / NULLIF(1 - w.tax_rate, 0) AS installment_base
    FROM wo_rate w
  ),

  -- ── 8. budget_hours: horas presupuestadas por encargo y por categoria (4.2, KPI 3/4) ─
  budget_hours AS (
    SELECT s.engagement_id, cat.category_name, SUM(bl.budgeted_hours) AS hours
    FROM scope s
    JOIN public.wo_budget_lines bl ON bl.wo_id = s.wo_id AND s.approval_status = 'Approved'
    JOIN public.categories cat ON cat.category_id = bl.category_id
    GROUP BY s.engagement_id, cat.category_name
  ),
  budget_hours_total AS (
    SELECT engagement_id, SUM(hours) AS total_budget_hours
    FROM budget_hours GROUP BY engagement_id
  ),

  -- ── 9. hours: UN solo scan de time_entries (obs.9), 3 FILTER (periodo/anterior/vida) ─
  -- 261215-horas_usadas (§3.1, §3.5, §7.4): la hora sale de dashboard_internal.v_execution_hours
  -- (estado, SQR solo en Auditoria, socio del encargo D54 y categoria de ejecucion ya resueltos).
  -- Viajan ejecutadas + rechazadas (estas ultimas solo para el tooltip y la fila de rechazadas).
  --
  -- Tarifa (§3.5, D58: la tarifa sigue a la categoria de EJECUCION): 1) la linea de la OT
  -- Approved para exec_category_id -- promedio ponderado por horas presupuestadas si la categoria
  -- tiene varias lineas --; 2) si no hay linea, o la linea suma 0 horas presupuestadas (DH-03,
  -- D46/CA-88: «SQR sin presupuesto -> catalogo»), el catalogo de exec_category_id segun moneda y
  -- temporada. Valor en Bs (D50): horas x tarifa x rate_to_bob de
  -- la OT, una sola vez: antes se sumaba en la moneda de la OT y se restaba de honorarios en Bs
  -- (una OT en USD restaba dolares a bolivianos). Sin tipo de cambio el valor queda NULL (no
  -- suma) y el encargo ya figura en nonconvertible. Sin OT, valor 0.
  wo_cat_rate AS (
    SELECT bl.wo_id, bl.category_id,
           CASE WHEN SUM(bl.budgeted_hours) > 0
                THEN SUM(bl.budgeted_hours * bl.standard_rate) / SUM(bl.budgeted_hours)
                ELSE NULL END AS rate   -- review.md it.1 MF-07 (DH-03): línea con 0 h -> catálogo (D46, CA-88)
    FROM public.wo_budget_lines bl
    WHERE bl.wo_id IN (SELECT sc.wo_id FROM scope sc WHERE sc.approval_status = 'Approved')
    GROUP BY bl.wo_id, bl.category_id
  ),
  hours AS (
    SELECT
      s.engagement_id, v.bucket, v.is_sqr, v.hours_logged, v.date_worked,
      CASE WHEN s.wo_id IS NULL THEN 0
        ELSE v.hours_logged * COALESCE(
               CASE WHEN s.approval_status = 'Approved' THEN wcr.rate END,
               CASE WHEN s.currency = 'BOB' THEN
                      CASE s.season_mode WHEN 'High' THEN cat.rate_high_bob ELSE cat.rate_low_bob END
                    ELSE
                      CASE s.season_mode WHEN 'High' THEN cat.rate_high_usd ELSE cat.rate_low_usd END
               END, 0) * w.rate_to_bob
      END AS value_bob
    FROM scope s
    JOIN dashboard_internal.v_execution_hours v ON v.engagement_id = s.engagement_id
    LEFT JOIN wo w ON w.engagement_id = s.engagement_id
    LEFT JOIN wo_cat_rate wcr ON wcr.wo_id = s.wo_id AND wcr.category_id = v.exec_category_id
    LEFT JOIN public.categories cat ON cat.category_id = v.exec_category_id
    WHERE v.bucket IN ('approved', 'pending', 'rejected')
  ),
  -- 261215-horas_usadas §7.4: "periodo anterior" y su valor, solo ejecutadas (antes sumaban todos los
  -- estados); lifetime_consumed (sobregiro) topa en el domingo de la semana actual.
  hours_totals AS (
    SELECT
      engagement_id,
      SUM(hours_logged) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket IN ('approved', 'pending')) AS period_total,
      SUM(hours_logged) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'approved') AS period_approved,
      SUM(hours_logged) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'pending') AS period_pending,
      SUM(hours_logged) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'rejected') AS period_rejected,
      SUM(hours_logged) FILTER (
        WHERE date_worked BETWEEN (p_start - interval '1 year')::date AND (p_end - interval '1 year')::date
          AND bucket IN ('approved', 'pending')
      ) AS prior_period_total,
      -- review.md iteracion 1, MF-03: excluye 'rejected' del total de vida usado para
      -- sobregiro (decisiones.md §4.3: rechazadas solo van al tooltip, nunca cuentan como
      -- "cargado"). Antes este total sumaba TODOS los buckets.
      SUM(hours_logged) FILTER (WHERE bucket IN ('approved', 'pending')
                                  AND date_worked <= (SELECT week_end FROM now_ctx)) AS lifetime_consumed,
      SUM(value_bob) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'approved') AS period_value_approved,
      SUM(value_bob) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'pending') AS period_value_pending,
      SUM(value_bob) FILTER (
        WHERE date_worked BETWEEN (p_start - interval '1 year')::date AND (p_end - interval '1 year')::date
          AND bucket IN ('approved', 'pending')
      ) AS prior_period_value
    FROM hours
    GROUP BY engagement_id
  ),

  -- ── 10. expenses: 4.6, revisado_asistente (gastado) + aprobado_gerente (tooltip) ────
  expenses_by_engagement AS (
    SELECT
      w.engagement_id,
      COALESCE(SUM(fre.amount * CASE fre.currency WHEN 'BOB' THEN 1 ELSE COALESCE(w.rate_to_bob, (SELECT rate FROM default_rate)) END)
        FILTER (WHERE fre.status = 'revisado_asistente' AND fre.expense_date BETWEEN p_start AND p_end), 0) AS reviewed_bob,
      COALESCE(SUM(fre.amount * CASE fre.currency WHEN 'BOB' THEN 1 ELSE COALESCE(w.rate_to_bob, (SELECT rate FROM default_rate)) END)
        FILTER (WHERE fre.status = 'aprobado_gerente' AND fre.expense_date BETWEEN p_start AND p_end), 0) AS manager_approved_bob
    FROM wo w
    LEFT JOIN public.fund_request_expenses fre ON fre.wo_id = w.wo_id
    GROUP BY w.engagement_id
  ),

  -- ── 11. installments: Bloque B (fechas reales) + Bloque C (fechas pactadas) ─────────
  installments_full AS (
    SELECT
      i.installment_id, w.wo_id, w.engagement_id, w.plan_id,
      i.status, i.agreed_invoice_date, i.agreed_payment_date,
      i.collection_invoice_date, i.collection_payment_date, i.payment_date_actual,
      -- Cobranzas Fase 1 (issue #352): fechas VIGENTES y estado de calendario, calculados
      -- una sola vez aqui para que ningun bloque de abajo repita el criterio.
      --   * current_invoice_date = la reprogramada si la hubo, si no la del contrato.
      --   * current_due_date     = el vencimiento REAL (facturacion real + dias habiles);
      --                            cae a la pactada solo si falta (anomalia de datos).
      --   * calendar_state       = la regla unica de mora (decision del operador Q4), la
      --                            misma que usan la pantalla, los avisos y el cron.
      COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS current_invoice_date,
      COALESCE(i.collection_payment_date, i.agreed_payment_date) AS current_due_date,
      public.wo_installment_calendar_state(
        i.status, i.agreed_invoice_date, i.current_invoice_date,
        i.agreed_payment_date, i.collection_payment_date,
        (SELECT today FROM now_ctx)) AS calendar_state,
      -- Cobranzas Fase 9: lo que el cliente DEBE (o pago), no el monto del contrato: el monto
      -- mas los descuentos vigentes en la moneda de la cuota, igual que amount_effective en la
      -- pantalla de Cobranzas. Sin esto todo KPI de una cuota con descuento la contaba entera.
      COALESCE(i.amount, i.percentage * w.installment_base / 100)
        + public.installment_adjustments_total(i.installment_id, COALESCE(i.currency, w.currency)) AS amount_native,
      -- La moneda que cuenta es la de la CUOTA, no la de la OT (Cobranzas Fase 6/7). Una cuota
      -- puede ir en Bs aunque la OT sea en USD, y la fila de gastos ejecutados nace siempre en
      -- Bs: valuarla con el TC de la OT la multiplicaba por ~7 en todos los KPI. Para una
      -- cuota en Bs los tres TC son 1; para el resto, lo de siempre.
      CASE WHEN COALESCE(i.currency, w.currency) = 'BOB' THEN 1
           ELSE w.rate_to_bob END AS rate_to_bob,
      CASE WHEN COALESCE(i.currency, w.currency) = 'BOB' THEN 1
           ELSE COALESCE(i.invoice_exchange_rate, w.rate_to_bob) END AS invoice_rate,
      CASE WHEN COALESCE(i.currency, w.currency) = 'BOB' THEN 1
           ELSE COALESCE(i.payment_exchange_rate, i.invoice_exchange_rate, w.rate_to_bob) END AS payment_rate
    FROM wo w
    JOIN public.wo_payment_installments i ON i.wo_id = w.wo_id
  ),
  economic_cycle AS (
    SELECT
      COALESCE(SUM(inst.amount_native * inst.rate_to_bob), 0) AS to_invoice_bob,
      COALESCE(SUM(inst.amount_native * inst.invoice_rate) FILTER (
        WHERE inst.status IN ('Invoiced', 'Completed', 'Overdue')
          AND inst.collection_invoice_date BETWEEN p_start AND p_end
      ), 0) AS invoiced_bob,
      COALESCE(SUM(inst.amount_native * inst.payment_rate) FILTER (
        WHERE inst.status = 'Completed'
          AND COALESCE(inst.payment_date_actual, inst.collection_payment_date) BETWEEN p_start AND p_end
      ), 0) AS collected_bob,
      COALESCE(SUM(inst.amount_native * inst.invoice_rate) FILTER (
        WHERE inst.status IN ('Invoiced', 'Overdue')
          AND inst.collection_invoice_date < (SELECT today FROM now_ctx) - 90
      ), 0) AS overdue_90_bob,
      COUNT(*) FILTER (
        WHERE inst.status IN ('Invoiced', 'Overdue')
          AND inst.collection_invoice_date < (SELECT today FROM now_ctx) - 90
      ) AS overdue_90_count,
      AVG(COALESCE(inst.payment_date_actual, inst.collection_payment_date) - inst.collection_invoice_date) FILTER (
        WHERE inst.status = 'Completed'
          AND COALESCE(inst.payment_date_actual, inst.collection_payment_date) BETWEEN p_start AND p_end
      ) AS avg_collection_days
    FROM installments_full inst
  ),
  collections_by_status AS (
    SELECT jsonb_build_object(
      'collected', jsonb_build_object(
        'count', COUNT(*) FILTER (WHERE inst.status = 'Completed'),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.payment_rate) FILTER (WHERE inst.status = 'Completed'), 0)),
      'invoiced', jsonb_build_object(
        'count', COUNT(*) FILTER (WHERE inst.status IN ('Invoiced', 'Overdue')),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.invoice_rate) FILTER (WHERE inst.status IN ('Invoiced', 'Overdue')), 0)),
      'in_arrears', jsonb_build_object(
        'count', COUNT(*) FILTER (WHERE inst.calendar_state = 'billing_late'),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.rate_to_bob) FILTER (
          WHERE inst.calendar_state = 'billing_late'), 0)),
      'upcoming', jsonb_build_object(
        'count', COUNT(*) FILTER (WHERE inst.status = 'Pending' AND inst.calendar_state <> 'billing_late'),
        'amount_bob', COALESCE(SUM(inst.amount_native * inst.rate_to_bob) FILTER (
          WHERE inst.status = 'Pending' AND inst.calendar_state <> 'billing_late'), 0))
    ) AS by_status
    FROM installments_full inst
  ),
  next7 AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'installment_id', inst.installment_id, 'wo_id', inst.wo_id, 'engagement_id', inst.engagement_id,
        'client_legal_name', cl.client_legal_name,
        'kind', CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN 'collect' ELSE 'invoice' END,
        'date', CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN inst.current_due_date ELSE inst.current_invoice_date END,
        -- review.md dash_socio iteración 9, G-01 (2026-09-22): una cuota ya facturada
        -- (Invoiced/Overdue) se valora al TC congelado de su factura (invoice_rate), NO al
        -- TC del plan (rate_to_bob) -- consistente con collections_by_status.invoiced, unas
        -- lineas mas arriba. Solo las Pending (aun sin facturar, kind='invoice') usan
        -- rate_to_bob, porque todavia no hay TC congelado.
        'amount_bob', CASE WHEN inst.status IN ('Invoiced', 'Overdue')
                        THEN inst.amount_native * inst.invoice_rate
                        ELSE inst.amount_native * inst.rate_to_bob END
      ) ORDER BY CASE WHEN inst.status IN ('Invoiced', 'Overdue') THEN inst.current_due_date ELSE inst.current_invoice_date END
    ), '[]'::jsonb) AS items
    FROM installments_full inst
    JOIN public.engagements e ON e.engagement_id = inst.engagement_id
    JOIN public.clients cl ON cl.client_id = e.client_id
    WHERE
      -- Cobranzas Fase 1 (issue #352): la ventana de 7 dias mira las fechas VIGENTES
      -- (current_due_date / current_invoice_date del CTE), no las pactadas: una cuota
      -- reprogramada o facturada tarde aparecia en la semana equivocada.
      (inst.status IN ('Invoiced', 'Overdue')
        AND inst.current_due_date BETWEEN (SELECT today FROM now_ctx) AND (SELECT today FROM now_ctx) + 7)
      OR
      (inst.status = 'Pending'
        AND inst.current_invoice_date BETWEEN (SELECT today FROM now_ctx) AND (SELECT today FROM now_ctx) + 7)
  ),
  overdue_list AS (
    SELECT
      COUNT(*) AS cnt,
      COALESCE(SUM(inst.amount_native * inst.rate_to_bob), 0) AS amt,
      COALESCE(jsonb_agg(jsonb_build_object(
        'installment_id', inst.installment_id, 'wo_id', inst.wo_id,
        'client_legal_name', cl.client_legal_name,
        'agreed_payment_date', inst.current_due_date,
        'amount_bob', inst.amount_native * inst.rate_to_bob
      ) ORDER BY inst.current_due_date), '[]'::jsonb) AS items
    FROM installments_full inst
    JOIN public.engagements e ON e.engagement_id = inst.engagement_id
    JOIN public.clients cl ON cl.client_id = e.client_id
    -- Cobranzas Fase 1 (Q4): la mora la decide wo_installment_calendar_state (ver el CTE
    -- installments_full), no una comparacion propia contra la fecha PACTADA.
    WHERE inst.calendar_state = 'overdue'
  ),

  -- ── 12. my_engagements/my_budget/my_hours: KPI 3/4, SIEMPRE personales ──────────────
  -- 2026-09-17: KPI 3/4 son personales y no pasan por scope_all, pero tambien se
  -- acotan a funcion=1 (Cliente) -- decision del operador ("si a las horas tambien,
  -- solo si es para cliente").
  my_partner_engagements AS (
    SELECT es.* FROM eng_state es CROSS JOIN caller c
    WHERE es.state IN (4, 5) AND es.funcion = 1 AND c.staff_id IS NOT NULL AND es.partner_id = c.staff_id
  ),
  my_sqr_engagements AS (
    SELECT es.* FROM eng_state es CROSS JOIN caller c
    WHERE es.state IN (4, 5) AND es.funcion = 1 AND c.staff_id IS NOT NULL AND es.sqr_id = c.staff_id
      -- review.md it.1 SF-02: SQR solo existe en Auditoría (D48; v_execution_hours.is_sqr exige
      -- practica = 1), así que el denominador (presupuesto SQR, conteo, lista) usa el mismo criterio
      -- que el numerador (my_sqr_hours).
      AND es.practica = 1
  ),
  -- 261215-horas_usadas §7.4 (D54): presupuesto con el que se comparan MIS horas de socio, POR
  -- ENCARGO: si la OT presupuesta Socio (fila en v_partner_budget_category) son las lineas de
  -- partner_category_id, que es a donde se imputan mis horas; si no, las de mi categoria
  -- equivalente en la practica del encargo (v_exec_category_map; sin equivalencia, la propia).
  -- Antes eran siempre las lineas llamadas 'Socio', aunque mis horas cayeran en Director.
  my_partner_budget AS (
    SELECT COALESCE(SUM(bl.budgeted_hours), 0) AS hours
    FROM my_partner_engagements mpe
    CROSS JOIN caller_category cc
    LEFT JOIN dashboard_internal.v_partner_budget_category pb ON pb.engagement_id = mpe.engagement_id
    LEFT JOIN dashboard_internal.v_exec_category_map m
      ON m.practica_code = mpe.practica AND m.staff_category_id = cc.category_id
    JOIN public.wo_budget_lines bl
      ON bl.wo_id = mpe.wo_id AND mpe.approval_status = 'Approved'
     AND bl.category_id = CASE WHEN pb.engagement_id IS NOT NULL THEN pb.partner_category_id
                               ELSE COALESCE(m.exec_category_id, cc.category_id) END
  ),
  my_sqr_budget AS (
    SELECT COALESCE(SUM(bl.budgeted_hours), 0) AS hours
    FROM my_sqr_engagements mse
    JOIN public.wo_budget_lines bl ON bl.wo_id = mse.wo_id AND mse.approval_status = 'Approved'
    JOIN public.categories cat ON cat.category_id = bl.category_id AND cat.category_name = 'SQR'
  ),
  -- 261215-horas_usadas §7.4: mis horas de socio = las MIAS en mis encargos, sin las que caen en
  -- SQR (is_sqr: solo Auditoria, D48); las de SQR van a my_sqr_hours. Salen de la fuente unica:
  -- pendientes = linea pendiente con envio vigente (antes tambien borradores sin linea).
  my_partner_hours AS (
    SELECT
      COALESCE(SUM(v.hours_logged) FILTER (WHERE v.date_worked BETWEEN p_start AND p_end AND v.bucket = 'approved'), 0) AS approved,
      COALESCE(SUM(v.hours_logged) FILTER (WHERE v.date_worked BETWEEN p_start AND p_end AND v.bucket = 'pending'), 0) AS pending,
      COALESCE(SUM(v.hours_logged) FILTER (WHERE v.date_worked BETWEEN p_start AND p_end AND v.bucket = 'rejected'), 0) AS rejected
    FROM my_partner_engagements mpe
    CROSS JOIN caller c
    JOIN dashboard_internal.v_execution_hours v
      ON v.engagement_id = mpe.engagement_id AND v.staff_id = c.staff_id
    WHERE NOT v.is_sqr
  ),
  my_sqr_hours AS (
    SELECT
      COALESCE(SUM(v.hours_logged) FILTER (WHERE v.date_worked BETWEEN p_start AND p_end AND v.bucket = 'approved'), 0) AS approved,
      COALESCE(SUM(v.hours_logged) FILTER (WHERE v.date_worked BETWEEN p_start AND p_end AND v.bucket = 'pending'), 0) AS pending,
      COALESCE(SUM(v.hours_logged) FILTER (WHERE v.date_worked BETWEEN p_start AND p_end AND v.bucket = 'rejected'), 0) AS rejected
    FROM my_sqr_engagements mse
    CROSS JOIN caller c
    JOIN dashboard_internal.v_execution_hours v
      ON v.engagement_id = mse.engagement_id AND v.staff_id = c.staff_id
    WHERE v.is_sqr
  ),
  my_sqr_engagement_list AS (
    SELECT
      COUNT(*) AS cnt,
      COALESCE(jsonb_agg(jsonb_build_object('engagement_id', engagement_id, 'engagement_name', engagement_name)), '[]'::jsonb) AS items
    FROM my_sqr_engagements
  ),

  -- ── 13. wo_pending: OT pendientes/riesgo pendiente, TODOS los estados (KPI 5) ───────
  wo_pending_scope AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.funcion = 1  -- 2026-09-17: solo cartera de clientes, igual que scope_all
      AND (p_client_id IS NULL OR rs.client_id = p_client_id)
      AND (p_manager_id IS NULL OR rs.manager_id = p_manager_id)
      AND (p_industry_id IS NULL OR rs.industry_id = p_industry_id)
      AND (p_society_id IS NULL OR rs.society_id = p_society_id)
  ),
  wo_pending AS (
    SELECT
      COUNT(*) FILTER (WHERE approval_status = 'Pending_Approval') AS pending_wo_count,
      COUNT(*) FILTER (WHERE risk_status = 'Pending' AND approval_status = 'Approved') AS pending_risk_count
    FROM wo_pending_scope
  ),

  -- ── 14. finalizados en el periodo (KPI 1, obs.8: end_date como proxy) ───────────────
  finalized_scope AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.state = 7
      AND rs.funcion = 1  -- 2026-09-17: solo cartera de clientes, igual que scope_all
      AND rs.end_date BETWEEN p_start AND p_end
      AND (p_client_id IS NULL OR rs.client_id = p_client_id)
      AND (p_manager_id IS NULL OR rs.manager_id = p_manager_id)
      AND (p_industry_id IS NULL OR rs.industry_id = p_industry_id)
      AND (p_society_id IS NULL OR rs.society_id = p_society_id)
  ),

  -- ── 15. alertas adicionales (Bloque H) ──────────────────────────────────────────────
  alerts_extra AS (
    SELECT
      COUNT(*) FILTER (WHERE s.fecha_cierre BETWEEN (SELECT today FROM now_ctx) AND (SELECT today FROM now_ctx) + 30) AS closing_soon,
      COUNT(*) FILTER (WHERE s.risk_status = 'Pending' AND s.approval_status = 'Approved') AS risk_pending
    FROM scope s
  ),
  draft_worksheets_agg AS (
    SELECT COUNT(*) AS cnt
    FROM public.activity_worksheets aw
    JOIN scope s ON s.engagement_id = aw.engagement_id
    WHERE aw.status = 'draft' AND aw.wo_id IS NULL
  ),

  -- ── 16. filas por encargo (Bloque F, sobregiro de KPI 5, Bloque E) ──────────────────
  engagement_rows AS (
    SELECT
      s.engagement_id, s.engagement_name, s.client_id, s.manager_id, s.industry_id,
      s.approval_status, s.risk_status, s.state,
      cl.client_legal_name,
      mgr.short_name AS manager_short_name,
      COALESCE(bt.total_budget_hours, 0) AS budget_hours,
      COALESCE(ht.period_approved, 0) AS approved_hours,
      COALESCE(ht.period_pending, 0) AS pending_hours,
      COALESCE(ht.period_rejected, 0) AS rejected_hours,
      COALESCE(ht.lifetime_consumed, 0) AS lifetime_hours,
      (COALESCE(ht.lifetime_consumed, 0) > COALESCE(bt.total_budget_hours, 0)) AS over_budget,
      CASE WHEN COALESCE(bt.total_budget_hours, 0) > 0
           THEN COALESCE(ht.lifetime_consumed, 0) / bt.total_budget_hours
           ELSE 0 END AS consumption_ratio
    FROM scope s
    JOIN public.clients cl ON cl.client_id = s.client_id
    LEFT JOIN public.staff mgr ON mgr.staff_id = s.manager_id
    LEFT JOIN budget_hours_total bt ON bt.engagement_id = s.engagement_id
    LEFT JOIN hours_totals ht ON ht.engagement_id = s.engagement_id
  ),
  -- 2026-09-17: se retira engagement_hours_agg (preview fijo de 20, ordenado siempre
  -- igual). El Bloque F ya no lee un preview de este payload -- consulta siempre
  -- partner_overview_engagements() (mismos filtros + p_sort_key + p_over_budget_only),
  -- que ahora también sirve la vista "top 10" además de "Ver todos". engagement_rows se
  -- mantiene solo para over_budget_agg (KPI 5 / Bloque H).
  over_budget_agg AS (
    SELECT COUNT(*) FILTER (WHERE over_budget) AS cnt FROM engagement_rows
  ),

  -- ── 17. sectores, gerentes, top clientes ────────────────────────────────────────────
  sectors AS (
    SELECT s.industry_id, ind.industry_name,
      COUNT(*) AS engagement_count,
      COALESCE(SUM(w.fee_net * w.rate_to_bob), 0) AS fee_bob
    FROM scope s
    LEFT JOIN public.industries ind ON ind.industry_id = s.industry_id
    LEFT JOIN wo w ON w.engagement_id = s.engagement_id
    GROUP BY s.industry_id, ind.industry_name
  ),
  sectors_agg AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'industry_id', industry_id, 'industry_name', industry_name,
        'engagement_count', engagement_count, 'fee_bob', fee_bob
      ) ORDER BY fee_bob DESC), '[]'::jsonb) AS items
    FROM sectors
  ),
  managers AS (
    SELECT s.manager_id AS staff_id, st.short_name,
      COUNT(*) AS engagement_count,
      COALESCE(SUM(bt.total_budget_hours), 0) AS budget_hours,
      COALESCE(SUM(ht.period_approved), 0) AS approved_hours,
      COALESCE(SUM(ht.period_pending), 0) AS pending_hours,
      COUNT(*) FILTER (WHERE s.approval_status = 'Pending_Approval') AS pending_wo_count,
      -- 2026-09-17 (Bloque E rediseñado a tabla): fecha de inicio más próxima y fecha fin
      -- más lejana entre los encargos 4/5 del gerente (mismo alcance de siempre).
      MIN(s.start_date) AS start_date,
      MAX(s.end_date) AS end_date
    FROM scope s
    LEFT JOIN public.staff st ON st.staff_id = s.manager_id
    LEFT JOIN budget_hours_total bt ON bt.engagement_id = s.engagement_id
    LEFT JOIN hours_totals ht ON ht.engagement_id = s.engagement_id
    WHERE s.manager_id IS NOT NULL
    GROUP BY s.manager_id, st.short_name
  ),
  managers_agg AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'staff_id', staff_id, 'short_name', short_name, 'engagement_count', engagement_count,
        'budget_hours', budget_hours, 'approved_hours', approved_hours, 'pending_hours', pending_hours,
        'pending_wo_count', pending_wo_count, 'start_date', start_date, 'end_date', end_date
      ) ORDER BY (CASE WHEN budget_hours > 0 THEN (approved_hours + pending_hours) / budget_hours ELSE 0 END) DESC),
      '[]'::jsonb) AS items
    FROM managers
  ),
  top_clients_base AS (
    SELECT
      s.client_id, cl.client_legal_name, cl.short_name,
      COUNT(*) AS engagement_count,
      COALESCE(SUM(w.fee_net * w.rate_to_bob), 0) AS fee_bob,
      COALESCE(SUM(w.fee_net * w.rate_to_bob), 0)
        - (COALESCE(SUM(ht.period_value_approved), 0) + COALESCE(SUM(ht.period_value_pending), 0) + COALESCE(SUM(eb.reviewed_bob), 0)) AS margin_abs,
      COALESCE(SUM(ifull.to_invoice_bob), 0) AS to_invoice_bob,
      COALESCE(SUM(ifull.collected_bob), 0) AS collected_bob
    FROM scope s
    JOIN public.clients cl ON cl.client_id = s.client_id
    LEFT JOIN wo w ON w.engagement_id = s.engagement_id
    LEFT JOIN hours_totals ht ON ht.engagement_id = s.engagement_id
    LEFT JOIN expenses_by_engagement eb ON eb.engagement_id = s.engagement_id
    LEFT JOIN (
      SELECT engagement_id,
        SUM(amount_native * rate_to_bob) AS to_invoice_bob,
        SUM(amount_native * payment_rate) FILTER (WHERE status = 'Completed') AS collected_bob
      FROM installments_full GROUP BY engagement_id
    ) ifull ON ifull.engagement_id = s.engagement_id
    GROUP BY s.client_id, cl.client_legal_name, cl.short_name
  ),
  top_clients_agg AS (
    SELECT COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
          'client_id', client_id, 'client_legal_name', client_legal_name, 'short_name', short_name, 'fee_bob', fee_bob,
          'engagement_count', engagement_count,
          'margin_pct', CASE WHEN fee_bob > 0 THEN round((margin_abs / fee_bob) * 100, 2) ELSE NULL END,
          'collected_pct', CASE WHEN to_invoice_bob > 0 THEN round((collected_bob / to_invoice_bob) * 100, 2) ELSE NULL END
        ) ORDER BY fee_bob DESC)
       FROM (SELECT * FROM top_clients_base ORDER BY fee_bob DESC LIMIT 5) t5),  -- 2026-09-17: 3 -> 5
      '[]'::jsonb
    ) AS items
  ),

  -- ── 18. rentabilidad (Bloque A) + honorarios/sparkline (KPI 2) ──────────────────────
  profitability_agg AS (
    SELECT
      COALESCE(SUM(bt.total_budget_hours), 0) AS hours_budget,
      COALESCE(SUM(ht.period_approved), 0) AS hours_approved,
      COALESCE(SUM(ht.period_pending), 0) AS hours_pending,
      COALESCE(SUM(ht.period_rejected), 0) AS hours_rejected,
      COALESCE(SUM(ht.prior_period_total), 0) AS hours_previous_logged,
      COALESCE(SUM(w.fee_net * w.rate_to_bob), 0) AS money_fee_net,
      COALESCE(SUM(w.expense_budget * w.rate_to_bob), 0) AS money_expense_budget,
      COALESCE(SUM(ht.period_value_approved), 0) AS money_hours_valued_approved,
      COALESCE(SUM(ht.period_value_pending), 0) AS money_hours_valued_pending,
      COALESCE(SUM(eb.reviewed_bob), 0) AS money_expenses_reviewed,
      COALESCE(SUM(eb.manager_approved_bob), 0) AS money_expenses_manager_approved,
      COALESCE(SUM(ht.prior_period_value), 0) AS money_previous_executed,
      COUNT(*) FILTER (WHERE w.wo_id IS NOT NULL AND w.plan_exchange_rate_mode = 'variable') AS variable_rate_count,
      COUNT(*) FILTER (WHERE w.wo_id IS NOT NULL AND w.rate_to_bob IS NULL) AS nonconvertible_count
    FROM scope s
    LEFT JOIN budget_hours_total bt ON bt.engagement_id = s.engagement_id
    LEFT JOIN hours_totals ht ON ht.engagement_id = s.engagement_id
    LEFT JOIN wo w ON w.engagement_id = s.engagement_id
    LEFT JOIN expenses_by_engagement eb ON eb.engagement_id = s.engagement_id
  ),
  nonconvertible_agg AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'engagement_id', w.engagement_id, 'currency', w.currency, 'fee_native', w.fee_net
      )), '[]'::jsonb) AS items
    FROM wo w
    WHERE w.wo_id IS NOT NULL AND w.rate_to_bob IS NULL
  ),
  -- prev_wo_fee (MF-02): honorario neto en Bs de los encargos que estaban en cartera
  -- HACE UN ANIO (scope_previous_year), no de los de hoy. Reimplementa solo lo que
  -- fees_agg necesita de wo_raw/wo_rate (fee_net + TC) porque `wo` esta atado a `scope`.
  prev_wo_fee AS (
    SELECT
      spy.engagement_id,
      (COALESCE(bl.fee, 0) + COALESCE(spy.adjustment_amount, 0)) AS fee_net,
      CASE
        WHEN spy.currency = 'BOB' THEN 1
        WHEN p.exchange_rate IS NOT NULL THEN p.exchange_rate
        WHEN spy.currency = 'USD' THEN (SELECT rate FROM default_rate)
        ELSE NULL
      END AS rate_to_bob
    FROM scope_previous_year spy
    LEFT JOIN LATERAL (
      SELECT SUM(bl.budgeted_hours * bl.standard_rate) AS fee
      FROM public.wo_budget_lines bl
      WHERE bl.wo_id = spy.wo_id AND spy.approval_status = 'Approved'
    ) bl ON true
    LEFT JOIN public.wo_payment_plan p ON p.wo_id = spy.wo_id
  ),
  fees_agg AS (
    SELECT
      COALESCE(SUM(w.fee_net * w.rate_to_bob), 0) AS total_bob,
      (SELECT COALESCE(SUM(pf.fee_net * pf.rate_to_bob), 0) FROM prev_wo_fee pf) AS previous_total_bob
    FROM scope s
    LEFT JOIN wo w ON w.engagement_id = s.engagement_id
  ),
  fees_monthly AS (
    SELECT date_trunc('month', w.approved_at)::date AS month, SUM(w.fee_net * w.rate_to_bob) AS value_bob
    FROM scope s
    LEFT JOIN wo w ON w.engagement_id = s.engagement_id
    WHERE w.approved_at BETWEEN p_start AND p_end
    GROUP BY date_trunc('month', w.approved_at)
  ),
  fees_monthly_agg AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('month', to_char(month, 'YYYY-MM'), 'value_bob', value_bob)
      ORDER BY month), '[]'::jsonb) AS items
    FROM fees_monthly
  ),

  -- ── 19. conteos de alcance (meta) ────────────────────────────────────────────────────
  scope_counts AS (
    SELECT
      (SELECT COUNT(*) FROM scope_all) AS unfiltered_scope_count,
      (SELECT COUNT(*) FROM scope) AS scope_count,
      (SELECT COUNT(*) FILTER (WHERE state = 4) FROM scope) AS approved_count,
      (SELECT COUNT(*) FILTER (WHERE state = 5) FROM scope) AS emergency_count
  ),
  finalized_count AS (
    SELECT COUNT(*) AS cnt FROM finalized_scope
  ),

  -- ── 19b. Fila resumen "Encargos finalizados" (pedido del operador 2026-09-19): extiende
  -- finalized_scope/finalized_count (arriba, ya usado por kpis.engagements.finalized_in_period)
  -- con presupuesto/ejecutado/honorarios pagados. budget_hours/executed_hours son de VIDA
  -- COMPLETA del encargo (desempeño final, no solo lo cargado durante la ventana de
  -- cierre); collected_bob usa el mismo criterio "Completed" que collections_by_status.
  finalized_wo_raw AS (
    SELECT
      fs.engagement_id, wo.wo_id, wo.currency, wo.season_mode,
      COALESCE(wo.tax_rate, 0.16) AS tax_rate,
      COALESCE(wo.adjustment_amount, 0) AS adjustment_amount,
      COALESCE(bl.fee, 0) AS total_standard_fee,
      COALESCE(eb.amt, 0) AS expense_budget,
      p.exchange_rate AS plan_exchange_rate
    FROM finalized_scope fs
    JOIN public.work_orders wo ON wo.engagement_id = fs.engagement_id AND wo.approval_status = 'Approved'
    LEFT JOIN LATERAL (
      SELECT SUM(bl.budgeted_hours * bl.standard_rate) AS fee
      FROM public.wo_budget_lines bl WHERE bl.wo_id = wo.wo_id
    ) bl ON true
    LEFT JOIN LATERAL (
      SELECT SUM(eb.budgeted_amount) AS amt
      FROM public.wo_expense_budget eb WHERE eb.wo_id = wo.wo_id
    ) eb ON true
    LEFT JOIN public.wo_payment_plan p ON p.wo_id = wo.wo_id
  ),
  finalized_wo AS (
    SELECT
      fwr.*,
      (fwr.total_standard_fee + fwr.adjustment_amount) AS fee_net,
      CASE
        WHEN fwr.currency = 'BOB' THEN 1
        WHEN fwr.plan_exchange_rate IS NOT NULL THEN fwr.plan_exchange_rate
        WHEN fwr.currency = 'USD' THEN (SELECT rate FROM default_rate)
        ELSE NULL
      END AS rate_to_bob
    FROM finalized_wo_raw fwr
  ),
  finalized_budget AS (
    SELECT COALESCE(SUM(bl.budgeted_hours), 0) AS budget_hours
    FROM finalized_wo fw
    JOIN public.wo_budget_lines bl ON bl.wo_id = fw.wo_id
  ),
  -- 261215-horas_usadas §7.4: solo ejecutadas (aprobadas + pendientes de boletas enviadas), vida completa.
  finalized_hours AS (
    SELECT COALESCE(SUM(v.hours_logged), 0) AS executed_hours
    FROM finalized_scope fs
    JOIN dashboard_internal.v_execution_hours v ON v.engagement_id = fs.engagement_id
    WHERE v.bucket IN ('approved', 'pending')
  ),
  finalized_collected AS (
    SELECT COALESCE(SUM(
      (COALESCE(i.amount, i.percentage * (fw.fee_net / NULLIF(1 - fw.tax_rate, 0)) / 100)
       -- Lo cobrado de verdad: con sus descuentos, como en installments_full.
       + public.installment_adjustments_total(i.installment_id, COALESCE(i.currency, fw.currency)))
      -- La cuota se valua en SU moneda, como en installments_full: una fila en Bs (la de
      -- gastos nace asi) de una OT en USD no tiene TC propio y caia al de la OT, inflando lo
      -- cobrado unas siete veces.
      * CASE WHEN COALESCE(i.currency, fw.currency) = 'BOB' THEN 1
             ELSE COALESCE(i.payment_exchange_rate, i.invoice_exchange_rate, fw.rate_to_bob) END
    ) FILTER (WHERE i.status = 'Completed'), 0) AS collected_bob
    FROM finalized_wo fw
    JOIN public.wo_payment_installments i ON i.wo_id = fw.wo_id
  )

  -- ── 20. Ensamblado final ─────────────────────────────────────────────────────────────
  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'role_key', c.role_key,
      'scope_kind', CASE c.role_key
                      WHEN 'senior_partner' THEN 'firm'
                      WHEN 'admin' THEN 'firm'
                      WHEN 'partner' THEN 'society'
                      WHEN 'director' THEN 'own'
                      WHEN 'sqr' THEN 'own'
                      WHEN 'risk_partner' THEN 'own'
                      ELSE 'none' END,
      'society_name', cs.society_name,
      'scope_count', sc.scope_count,
      'unfiltered_scope_count', sc.unfiltered_scope_count,
      'variable_rate_count', pa.variable_rate_count,
      'nonconvertible_count', pa.nonconvertible_count,
      'today', nc.today
    ),
    'filters', jsonb_build_object(
      'clients', fa.clients, 'managers', fa.managers, 'industries', fa.industries, 'societies', fa.societies
    ),
    'kpis', jsonb_build_object(
      'engagements', jsonb_build_object(
        'total', sc.scope_count, 'approved', sc.approved_count, 'emergency', sc.emergency_count,
        'finalized_in_period', fc.cnt
      ),
      'fees', jsonb_build_object(
        'total_bob', fe.total_bob, 'previous_total_bob', fe.previous_total_bob, 'sparkline', fma.items
      ),
      'my_partner_hours', jsonb_build_object(
        'budget', mpb.hours, 'approved', mph.approved, 'pending', mph.pending, 'rejected', mph.rejected
      ),
      'my_sqr_hours', jsonb_build_object(
        'budget', msb.hours, 'approved', msh.approved, 'pending', msh.pending, 'rejected', msh.rejected,
        'engagement_count', msel.cnt, 'engagements', msel.items
      ),
      'alerts', jsonb_build_object(
        'over_budget_count', oba.cnt, 'portfolio_count', sc.scope_count,
        'pending_wo_count', wp.pending_wo_count, 'pending_risk_count', wp.pending_risk_count
      )
    ),
    'profitability', jsonb_build_object(
      'hours', jsonb_build_object(
        'budget', pa.hours_budget, 'approved', pa.hours_approved, 'pending', pa.hours_pending,
        'rejected', pa.hours_rejected, 'previous_logged', pa.hours_previous_logged
      ),
      'money_bob', jsonb_build_object(
        'fee_net', pa.money_fee_net, 'expense_budget', pa.money_expense_budget,
        'hours_valued_approved', pa.money_hours_valued_approved, 'hours_valued_pending', pa.money_hours_valued_pending,
        'expenses_reviewed', pa.money_expenses_reviewed, 'expenses_manager_approved', pa.money_expenses_manager_approved,
        'previous_executed', pa.money_previous_executed
      ),
      'nonconvertible', nca.items
    ),
    'economic_cycle', jsonb_build_object(
      'to_invoice_bob', ec.to_invoice_bob, 'invoiced_bob', ec.invoiced_bob, 'collected_bob', ec.collected_bob,
      'overdue_90_bob', ec.overdue_90_bob, 'avg_collection_days', ec.avg_collection_days
    ),
    'collections', jsonb_build_object(
      'by_status', cbs.by_status,
      'next_7_days', n7.items,
      'overdue', jsonb_build_object('count', ol.cnt, 'amount_bob', ol.amt, 'items', ol.items)
    ),
    'sectors', sa.items,
    'managers', ma.items,
    'top_clients', tca.items,
    'alerts', jsonb_build_object(
      'pending_wo', wp.pending_wo_count, 'over_budget', oba.cnt, 'in_arrears', (cbs.by_status->'in_arrears'->>'count')::int,
      'overdue_90', ec.overdue_90_count, 'closing_soon', ae.closing_soon, 'risk_pending', ae.risk_pending,
      'draft_worksheets', dwa.cnt
    ),
    'finalized_summary', jsonb_build_object(
      'count', fc.cnt, 'budget_hours', fzb.budget_hours,
      'executed_hours', fzh.executed_hours, 'collected_bob', fzcol.collected_bob
    )
  )
  FROM caller c
  CROSS JOIN caller_staff cs
  CROSS JOIN now_ctx nc
  CROSS JOIN scope_counts sc
  CROSS JOIN finalized_count fc
  CROSS JOIN filters_agg fa
  CROSS JOIN fees_agg fe
  CROSS JOIN fees_monthly_agg fma
  CROSS JOIN my_partner_budget mpb
  CROSS JOIN my_partner_hours mph
  CROSS JOIN my_sqr_budget msb
  CROSS JOIN my_sqr_hours msh
  CROSS JOIN my_sqr_engagement_list msel
  CROSS JOIN wo_pending wp
  CROSS JOIN over_budget_agg oba
  CROSS JOIN profitability_agg pa
  CROSS JOIN nonconvertible_agg nca
  CROSS JOIN economic_cycle ec
  CROSS JOIN collections_by_status cbs
  CROSS JOIN next7 n7
  CROSS JOIN overdue_list ol
  CROSS JOIN sectors_agg sa
  CROSS JOIN managers_agg ma
  CROSS JOIN top_clients_agg tca
  CROSS JOIN alerts_extra ae
  CROSS JOIN draft_worksheets_agg dwa
  CROSS JOIN finalized_budget fzb
  CROSS JOIN finalized_hours fzh
  CROSS JOIN finalized_collected fzcol
  );

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.partner_overview(date, date, integer, uuid, uuid, uuid, uuid) IS 'dash_socio (decisiones.md, plan_v2.md §7.1): payload unico del tablero "Practica" (re-etiquetado 2026-09-16, reemplaza visualmente al viejo tab practica/dashboard.practice_financials.read -- ver Index.tsx) con 5 KPI + bloques A-H en un round-trip. Gateado por dashboard.partner.read; alcance por role_key (senior_partner/admin=firma, partner=sociedad, director/sqr/risk_partner=SOLO partner_id = yo -- ser sqr_id ya no basta, ver comentario en role_scope), conjunto base = estado efectivo 4/5 + funcion=1/Cliente (2026-09-17: excluye Administrativo/Capacitacion/Calidad de TODO el tablero, incl. KPI 3/4), filtrado por periodo via solapamiento start_date/end_date u anio_fiscal si el selector es FY completo (revertido 2026-09-17, ver comentario en scope_all). p_society_id (2026-09-17) angosta por sociedad, solo lo setea la UI para admin/senior_partner. El Bloque F ya no viaja en este payload -- ver partner_overview_engagements(). Ver bugs/dashboard/socio/plan_v2.md §7.3 para el contrato exacto del payload. 261215-horas_usadas: las horas salen de dashboard_internal.v_execution_hours (ejecutadas = aprobadas + pendientes de boletas enviadas; SQR solo en Auditoria, D48; socio del encargo imputado a Socio si la OT presupuesta Socio, D54); la tarifa sigue a la categoria de ejecucion y el valor se convierte a Bs con el TC de la OT (D50, D58); el sobregiro topa en el domingo de la semana actual; my_partner_budget usa el presupuesto de la categoria a la que se imputan las horas propias.';

REVOKE ALL ON FUNCTION public.partner_overview(date, date, integer, uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.partner_overview(date, date, integer, uuid, uuid, uuid, uuid) TO authenticated, service_role;


-- ── partner_overview_engagements ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.partner_overview_engagements(
  p_start date,
  p_end date,
  p_fiscal_year integer DEFAULT NULL,
  p_client_id uuid DEFAULT NULL,
  p_manager_id uuid DEFAULT NULL,
  p_industry_id uuid DEFAULT NULL,
  p_society_id uuid DEFAULT NULL,
  p_sort_key text DEFAULT 'end_date',
  p_over_budget_only boolean DEFAULT false,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_result jsonb;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 0), 200);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_sort_key text := CASE WHEN p_sort_key IN ('start_date', 'end_date', 'progress', 'pending_pct')
                          THEN p_sort_key ELSE 'end_date' END;
BEGIN
  IF NOT public.has_permission('dashboard.partner.read') THEN
    RAISE EXCEPTION 'FORBIDDEN: dashboard.partner.read';
  END IF;

  v_result := (
  WITH
  caller AS (
    SELECT public.get_my_staff_id() AS staff_id,
           public.current_role_key() AS role_key
  ),
  caller_staff AS (
    SELECT s.staff_id AS resolved_staff_id, s.society_id
    FROM caller c
    LEFT JOIN public.staff s ON s.staff_id = c.staff_id
  ),
  -- 261215-horas_usadas §3.2: domingo de la semana actual en La Paz (corte del sobregiro).
  now_ctx AS (
    SELECT (date_trunc('week', now() AT TIME ZONE 'America/La_Paz')::date + 6) AS week_end
  ),
  eng_state AS (
    SELECT
      e.engagement_id, e.client_id, e.engagement_name, e.partner_id, e.manager_id, e.sqr_id,
      e.society_id, e.start_date, e.end_date, e.anio_fiscal, e.fecha_cierre, e.funcion,
      e.work_order_required, e.engagement_state_override,
      cl.industry_id,
      wo.wo_id, wo.currency, wo.season_mode, wo.approval_status, wo.risk_status, wo.approved_at,
      public.effective_engagement_state(
        e.engagement_state_override, e.work_order_required, wo.wo_id,
        wo.approval_status, wo.risk_status, wo.approved_at,
        e.funcion, e.partner_approval_status
      ) AS state
    FROM public.engagements e
    JOIN public.clients cl ON cl.client_id = e.client_id
    LEFT JOIN public.work_orders wo ON wo.engagement_id = e.engagement_id
  ),
  role_scope AS (
    SELECT es.*
    FROM eng_state es
    CROSS JOIN caller c
    LEFT JOIN caller_staff cs ON true
    WHERE
      c.role_key IN ('senior_partner', 'admin')
      OR (c.role_key = 'partner' AND es.society_id IS NOT NULL AND cs.society_id IS NOT NULL
          AND es.society_id = cs.society_id)
      OR (c.role_key IN ('director', 'sqr', 'risk_partner') AND c.staff_id IS NOT NULL
          AND es.partner_id = c.staff_id)
  ),
  -- 2026-09-17: revertido el intento de usar fecha_cierre (mismo motivo que
  -- partner_overview() -- ver comentario ahi). Vuelve al solapamiento start_date/end_date
  -- original, con anio_fiscal si el selector es FY completo. Se agrega funcion=1
  -- (Cliente): decision del operador, excluye Administrativo/Capacitacion/Calidad de
  -- TODO el tablero, tambien de este bloque.
  scope_all AS (
    SELECT rs.*
    FROM role_scope rs
    WHERE rs.state IN (4, 5)
      AND rs.funcion = 1
      AND (
        CASE WHEN p_fiscal_year IS NOT NULL THEN rs.anio_fiscal = p_fiscal_year
             ELSE COALESCE(rs.start_date, p_start) <= p_end AND COALESCE(rs.end_date, p_end) >= p_start
        END
      )
  ),
  scope AS (
    SELECT sa.*
    FROM scope_all sa
    WHERE (p_client_id IS NULL OR sa.client_id = p_client_id)
      AND (p_manager_id IS NULL OR sa.manager_id = p_manager_id)
      AND (p_industry_id IS NULL OR sa.industry_id = p_industry_id)
      AND (p_society_id IS NULL OR sa.society_id = p_society_id)
  ),
  budget_hours AS (
    SELECT s.engagement_id, SUM(bl.budgeted_hours) AS hours
    FROM scope s
    JOIN public.wo_budget_lines bl ON bl.wo_id = s.wo_id AND s.approval_status = 'Approved'
    GROUP BY s.engagement_id
  ),
  -- 261215-horas_usadas §7.4: misma fuente unica que partner_overview(): ejecutadas + rechazadas.
  hours AS (
    SELECT
      s.engagement_id, v.bucket, v.hours_logged, v.date_worked
    FROM scope s
    JOIN dashboard_internal.v_execution_hours v ON v.engagement_id = s.engagement_id
    WHERE v.bucket IN ('approved', 'pending', 'rejected')
  ),
  hours_totals AS (
    SELECT
      engagement_id,
      SUM(hours_logged) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'approved') AS period_approved,
      SUM(hours_logged) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'pending') AS period_pending,
      SUM(hours_logged) FILTER (WHERE date_worked BETWEEN p_start AND p_end AND bucket = 'rejected') AS period_rejected,
      -- review.md iteracion 1, MF-03: excluye 'rejected' -- decisiones.md §4.3 dice que las
      -- rechazadas solo van al tooltip, nunca cuentan como "cargado" (ni para sobregiro ni
      -- para el % de avance que se muestra en la tabla).
      SUM(hours_logged) FILTER (WHERE bucket IN ('approved', 'pending')
                                  AND date_worked <= (SELECT week_end FROM now_ctx)) AS lifetime_consumed  -- 261215 §3.2
    FROM hours
    GROUP BY engagement_id
  ),
  engagement_rows AS (
    SELECT
      s.engagement_id, s.engagement_name, s.state, s.start_date, s.end_date,
      cl.client_legal_name,
      mgr.short_name AS manager_short_name,
      COALESCE(bh.hours, 0) AS budget_hours,
      COALESCE(ht.period_approved, 0) AS approved_hours,
      COALESCE(ht.period_pending, 0) AS pending_hours,
      COALESCE(ht.period_rejected, 0) AS rejected_hours,
      (COALESCE(ht.lifetime_consumed, 0) > COALESCE(bh.hours, 0)) AS over_budget,
      CASE WHEN COALESCE(bh.hours, 0) > 0
           THEN COALESCE(ht.lifetime_consumed, 0) / bh.hours
           ELSE 0 END AS consumption_ratio,
      CASE WHEN COALESCE(bh.hours, 0) > 0
           THEN COALESCE(ht.period_pending, 0) / bh.hours
           ELSE 0 END AS pending_ratio
    FROM scope s
    JOIN public.clients cl ON cl.client_id = s.client_id
    LEFT JOIN public.staff mgr ON mgr.staff_id = s.manager_id
    LEFT JOIN budget_hours bh ON bh.engagement_id = s.engagement_id
    LEFT JOIN hours_totals ht ON ht.engagement_id = s.engagement_id
  ),
  -- p_over_budget_only filtra ANTES de contar/paginar, para que 'total' refleje el filtro
  -- activo (el botón "Ver todos" decide si mostrarse comparando total vs. items.length).
  filtered_rows AS (
    SELECT * FROM engagement_rows
    WHERE (NOT p_over_budget_only OR over_budget)
  )
  SELECT jsonb_build_object(
    'total', (SELECT COUNT(*) FROM filtered_rows),
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'engagement_id', engagement_id, 'engagement_name', engagement_name,
        'client_legal_name', client_legal_name, 'manager_short_name', manager_short_name,
        'state', state, 'budget_hours', budget_hours, 'approved_hours', approved_hours,
        'pending_hours', pending_hours, 'rejected_hours', rejected_hours, 'over_budget', over_budget,
        'start_date', start_date, 'end_date', end_date
      ) ORDER BY
          CASE WHEN v_sort_key = 'start_date' THEN start_date END ASC,
          CASE WHEN v_sort_key = 'end_date' THEN end_date END ASC,
          CASE WHEN v_sort_key = 'progress' THEN consumption_ratio END DESC,
          CASE WHEN v_sort_key = 'pending_pct' THEN pending_ratio END DESC,
          engagement_id)
      FROM (
        SELECT * FROM filtered_rows
        ORDER BY
          CASE WHEN v_sort_key = 'start_date' THEN start_date END ASC,
          CASE WHEN v_sort_key = 'end_date' THEN end_date END ASC,
          CASE WHEN v_sort_key = 'progress' THEN consumption_ratio END DESC,
          CASE WHEN v_sort_key = 'pending_pct' THEN pending_ratio END DESC,
          engagement_id
        LIMIT v_limit OFFSET v_offset
      ) paged
    ), '[]'::jsonb)
  )
  );

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.partner_overview_engagements(date, date, integer, uuid, uuid, uuid, uuid, text, boolean, integer, integer) IS 'dash_socio (plan_v2.md §7.2, reescrito 2026-09-17): fuente única del Bloque F -- misma llamada sirve la vista compacta (p_limit=10) y "Ver todos" (p_limit mayor); p_sort_key (start_date|end_date|progress|pending_pct) y p_over_budget_only controlan orden/filtro del lado del servidor para que el top-N sea real sobre toda la cartera, no solo sobre un preview recortado. Mismo alcance que partner_overview(): estado 4/5 + funcion=1/Cliente, periodo por solapamiento start_date/end_date o anio_fiscal. 261215-horas_usadas: horas desde dashboard_internal.v_execution_hours (misma definicion de ejecutada que partner_overview) y sobregiro topado en el domingo de la semana actual de La Paz.';

REVOKE ALL ON FUNCTION public.partner_overview_engagements(date, date, integer, uuid, uuid, uuid, uuid, text, boolean, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.partner_overview_engagements(date, date, integer, uuid, uuid, uuid, uuid, text, boolean, integer, integer) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════════════════
-- 8. Cierre de lo de Encargo: COMMENT ON + REVOKE ALL FROM PUBLIC, anon + GRANT EXECUTE
-- ═══════════════════════════════════════════════════════════════════════════════════════

COMMENT ON FUNCTION public.can_read_engagement_dashboard(uuid) IS 'dash_encargo (decisiones.md §2, plan_v2.md §7.1; 261215-horas_usadas D43/D52): única materialización del alcance por rol de la pestaña Encargo. Fail-closed (ELSE false); NUNCA lee authorization_role_permissions.scope_key -- risk_partner se trata igual que partner/director. sqr entra SOLO por partner_id. ita_manager/tax_manager/ita_senior/tax_senior entran por ser Gerente (manager_id) o Encargado (encargado_id); designados solo en specialist_it_id/specialist_tax_id pierden el acceso, de modo que el resumen y el detalle de horas muestran el mismo conjunto.';

COMMENT ON FUNCTION public.list_dashboard_engagements(boolean) IS '261215-horas_usadas (plan_v2.md §7.1, D44/D47): alimenta EngagementSelector con el alcance de can_read_engagement_dashboard() inline. status=active, funcion=1 (Cliente), nunca cancelados (override 6); los finalizados (override 7) solo con p_include_finalized=true. Cada fila trae is_finalized y end_date. La llamada sin argumentos sigue funcionando (DEFAULT false).';

COMMENT ON FUNCTION public.engagement_overview(uuid, date, date) IS '261215-horas_usadas (plan_v2.md §3, §7.2): payload completo de la pestaña Encargo en un round-trip. Ejecutadas = aprobadas + pendientes de boletas enviadas, de dashboard_internal.v_execution_hours. p_start/p_end NULL = encargo completo ([inicio, corte]); una sola NULL o rango invertido = INVALID_RANGE. meta trae range_mode, period_start/period_end efectivos, cumulative_through, is_partial, is_finalized, budget_status (approved/none) y later_hours. Presupuesto vigente = OT Approved + matriz approved más reciente; total y categoría salen de wo_budget_lines, actividad de las celdas. Staffing: reparto del presupuesto de cada categoría en centésimas entre quienes tienen ejecutada en la vida de la OT. Gastos: por período; las obligaciones, siempre y sin LIMIT. Un encargo fuera de alcance o inexistente devuelve selected_accessible=false + detail=null, sin excepción.';

COMMENT ON FUNCTION public.engagement_hours_detail(uuid, date, date) IS '261215-horas_usadas (plan_v2.md §7.3): detalle de horas del encargo para el diálogo y el Excel. Misma vista y mismas guardas que engagement_overview. rows = persona × categoría de ejecución × actividad × semana con approved/pending/rejected; inconsistencies = horas de boletas enviadas sin línea de aprobación (D37). Sin acceso: {meta:{selected_accessible:false}, rows:[], inconsistencies:[]}.';

REVOKE ALL ON FUNCTION public.can_read_engagement_dashboard(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_engagement_dashboard(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_dashboard_engagements(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_dashboard_engagements(boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.engagement_overview(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.engagement_overview(uuid, date, date) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.engagement_hours_detail(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.engagement_hours_detail(uuid, date, date) TO authenticated, service_role;

COMMENT ON FUNCTION public.engagement_hours_export(uuid, date, date) IS '261215-horas_usadas: datos del Excel del detalle de horas. Misma vista de ejecución (dashboard_internal.v_execution_hours) y mismas guardas que engagement_hours_detail; ambas fechas obligatorias (INVALID_RANGE). Devuelve meta (encargo, cliente, socio, gerente, vigencia, generated_at en La Paz, budget_status), categories (presupuesto vigente por categoría de wo_budget_lines, ejecutadas acumuladas [inicio, corte] como engagement_overview —cumulative_hours; meta.cumulative_from/through— y las categorías de las horas) y entries (una fila por carga real approved/pending/rejected con la categoría de ejecución, la actividad, quién revisó y cuándo; reviewed_* solo en aprobadas y rechazadas). Los borradores y las enviadas sin línea (D37) no viajan. Sin acceso al encargo: selected_accessible=false con listas vacías.';

REVOKE ALL ON FUNCTION public.engagement_hours_export(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.engagement_hours_export(uuid, date, date) TO authenticated, service_role;

COMMIT;
