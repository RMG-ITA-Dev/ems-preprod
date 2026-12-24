-- Reporte 14: edición y eliminación de encargos (bugs/EMS/encargo/no_edicion/decisiones.md y plan_v2.md).
--   1. Fuera de Pendiente (1) y Rechazado (8), solo el admin modifica los campos de un encargo.
--   2. Las asignaciones se gestionan en cualquier estado, con los permisos de siempre.
--   3. El creador o el admin elimina un encargo sin horas, reversiones, fondos ni cobranza, con motivo y registro.
--   4. delete_client() usa la misma regla y el mismo motor para sus encargos en cascada.
-- Archivo nuevo (no se editan cero_*): las funciones ya están en ledgers reales y este punto no tiene migración propia sin
-- aplicar. Sin backfill. Idempotente (el harness lo aplica dos veces).

BEGIN;

-- =====================================================================================
-- 1. Campos congelados
-- =====================================================================================

-- BEFORE UPDATE OR DELETE (trg_engagements_finalized_lock, ya existente): se evalúa la fila VIEJA con el estado efectivo.
-- Admin (role_key) y sin sesión (cron, service_role, seeds) pasan. 1 y 8 pasan. 7 conserva su error de siempre; 2..6 dan
-- ENGAGEMENT_STATE_LOCKED, salvo las RPC de firma del Socio (flag app.partner_approval).
CREATE OR REPLACE FUNCTION public.block_finalized_engagement_edit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_wo    public.work_orders%ROWTYPE;
  v_state smallint;
BEGIN
  IF auth.uid() IS NULL OR public.current_role_key() IS NOT DISTINCT FROM 'admin' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  -- Un UPDATE sin cambios (salvo updated_at) pasa.
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'updated_at') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_wo FROM public.work_orders w WHERE w.engagement_id = OLD.engagement_id;
  v_state := public.effective_engagement_state(OLD.engagement_state_override, OLD.work_order_required, v_wo.wo_id,
                                               v_wo.approval_status::text, v_wo.risk_status, v_wo.approved_at,
                                               OLD.funcion, OLD.partner_approval_status);

  IF v_state IN (1, 8) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF v_state = 7 THEN
    RAISE EXCEPTION 'ENGAGEMENT_FINALIZED_LOCKED: el encargo está Finalizado y es de solo lectura'
      USING ERRCODE = 'insufficient_privilege',
            DETAIL  = jsonb_build_object('engagement_id', OLD.engagement_id, 'table', TG_TABLE_NAME)::text;
  END IF;

  IF TG_OP = 'UPDATE' AND COALESCE(current_setting('app.partner_approval', true) = 'on', false) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'ENGAGEMENT_STATE_LOCKED: el estado del encargo no permite modificarlo (solo Sistemas)'
    USING ERRCODE = 'insufficient_privilege',
          DETAIL  = jsonb_build_object('engagement_id', OLD.engagement_id, 'table', TG_TABLE_NAME)::text;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_engagement_partner_approval() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_needs   boolean := COALESCE(NEW.funcion, 1) <> 1 AND NOT NEW.work_order_required;
  v_via_rpc boolean := COALESCE(current_setting('app.partner_approval', true) = 'on', false);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_needs THEN
      NEW.partner_approval_status := 'pending';
    ELSE
      NEW.partner_approval_status := NULL;
    END IF;
    NEW.partner_approval_decided_by := NULL;
    NEW.partner_approval_decided_at := NULL;
    NEW.partner_approval_reason     := NULL;
    NEW.partner_approval_legacy_source := NULL;
    RETURN NEW;
  END IF;

  IF NOT v_via_rpc
     AND auth.uid() IS NOT NULL
     AND (NEW.partner_approval_status     IS DISTINCT FROM OLD.partner_approval_status
       OR NEW.partner_approval_decided_by IS DISTINCT FROM OLD.partner_approval_decided_by
       OR NEW.partner_approval_decided_at IS DISTINCT FROM OLD.partner_approval_decided_at
       OR NEW.partner_approval_reason     IS DISTINCT FROM OLD.partner_approval_reason
       OR NEW.partner_approval_legacy_source IS DISTINCT FROM OLD.partner_approval_legacy_source) THEN
    RAISE EXCEPTION 'FORBIDDEN: la aprobación del Socio solo cambia por sus acciones de aprobar, rechazar o reenviar'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Review de Codex (2026-11-12): un no-Cliente que ya tiene OT no apaga "Requiere OT". Si no, la OT, su presupuesto y
  -- sus gastos quedaban vivos y editables mientras el encargo pasaba a pedir la firma del Socio sin OT (dos firmas para
  -- el mismo encargo). Una OT no se borra desde la app, así que la regla es simple: con OT, el switch queda encendido.
  -- Sin sesión (seeds, SQL Editor) no aplica.
  IF auth.uid() IS NOT NULL
     AND COALESCE(NEW.funcion, 1) <> 1
     AND OLD.work_order_required
     AND NOT NEW.work_order_required
     AND EXISTS (SELECT 1 FROM public.work_orders wo WHERE wo.engagement_id = NEW.engagement_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: el encargo ya tiene OT; no se puede apagar "Requiere OT"'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Review de Codex (2026-11-12): con horas ya enviadas y pendientes, no se apaga "Requiere aprobación de horas". Apagado,
  -- my_approvable_period_ids deja el encargo fuera de la cola del Aprobador y esas líneas quedaban pendientes para
  -- siempre. No se autoaprueban: nadie las decidió. Primero se aprueban o rechazan. Pasa con admin sobre un encargo
  -- firmado, o con el TH creador después de que el Socio revirtió la firma de la OT. Sin sesión no aplica.
  IF auth.uid() IS NOT NULL
     AND COALESCE(NEW.funcion, 1) <> 1
     AND OLD.approval_required
     AND NOT NEW.approval_required
     AND EXISTS (SELECT 1 FROM public.timesheet_line_approvals tla
                  WHERE tla.engagement_id = NEW.engagement_id AND tla.status = 'pending') THEN
    RAISE EXCEPTION 'FORBIDDEN: el encargo tiene horas pendientes de aprobación; apruébelas o recházelas antes de apagar la aprobación de horas'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Recalcular si deja o pasa a necesitar la firma del encargo (cambio del switch de OT o de función).
  IF NOT v_needs THEN
    NEW.partner_approval_status     := NULL;
    NEW.partner_approval_decided_by := NULL;
    NEW.partner_approval_decided_at := NULL;
    NEW.partner_approval_reason     := NULL;
    NEW.partner_approval_legacy_source := NULL;
  ELSIF NEW.partner_approval_status IS NULL THEN
    NEW.partner_approval_status := 'pending';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.enforce_engagement_partner_approval() IS '1110-220: firma del Socio de un no-Cliente sin OT (pending al crear; columnas partner_approval_* solo por RPC); un no-Cliente con OT no apaga work_order_required; y uno con horas pendientes de aprobacion no apaga approval_required. El solo lectura por estado lo aplica block_finalized_engagement_edit(). Sin sesion no aplica.';

-- =====================================================================================
-- 2. Asignaciones en cualquier estado
-- =====================================================================================

DROP TRIGGER IF EXISTS trg_engagement_assignments_terminal_lock ON public.engagement_assignments;
DROP FUNCTION IF EXISTS public.block_assignment_writes_on_terminal_engagement();

CREATE OR REPLACE FUNCTION public.save_engagement_assignments(p_engagement_id uuid, p_upserts jsonb, p_deleted_ids uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_practica        smallint;
  v_eng_start       date;
  v_eng_end         date;
  v_practica_id      uuid;
  v_cat_practica     uuid;
  v_row             jsonb;
  v_assignment_id   uuid;
  v_staff_id        uuid;
  v_category_id     uuid;
  v_start_date      date;
  v_end_date        date;
  v_hours           numeric;
  v_allocation      numeric;
  v_exists          boolean;
  v_persisted_staff_id uuid;
  v_staff_active    boolean;
  v_staff_schedulable boolean;
  v_result          jsonb;
BEGIN
  p_upserts     := COALESCE(p_upserts, '[]'::jsonb);
  p_deleted_ids := COALESCE(p_deleted_ids, ARRAY[]::uuid[]);

  -- 1-3. Resolver + bloquear el engagement (serializa escrituras concurrentes, hace correcto el
  --      chequeo de overlaps del paso 6), y autorizar (en cualquier estado).
  SELECT practica, start_date, end_date
    INTO v_practica, v_eng_start, v_eng_end
    FROM public.engagements
   WHERE engagement_id = p_engagement_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EAS_ENGAGEMENT_NOT_FOUND'
      USING DETAIL = jsonb_build_object('engagement_id', p_engagement_id)::text;
  END IF;

  -- 1110-220 (plan_v3): el Analista de TH carga el equipo del encargo no-Cliente que creó
  -- (is_engagement_team_member lo cuenta como equipo) y, en no-Cliente, solo escriben TH, admin y el
  -- Socio (can_write_administrative_work): el Gerente que no es TH solo aprueba y mira.
  IF NOT (public.is_admin()
          OR public.is_engagement_responsible(p_engagement_id)
          OR public.is_engagement_team_member(p_engagement_id))
     OR NOT public.can_write_administrative_work(p_engagement_id)
     -- Review de Codex (2026-11-13): un no-Cliente sin OT no carga horas; su asignación la edita solo admin.
     OR NOT public.engagement_assignment_staffing_allowed(p_engagement_id) THEN
    RAISE EXCEPTION 'EAS_DENIED' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_practica IS NOT NULL THEN
    SELECT practica_id INTO v_practica_id FROM public.practicas WHERE code = v_practica;
  END IF;

  -- 4. Validar TODO el payload antes de escribir nada.
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_upserts)
  LOOP
    v_assignment_id := (v_row->>'assignment_id')::uuid;
    v_staff_id    := (v_row->>'staff_id')::uuid;
    v_category_id := (v_row->>'category_id')::uuid;
    v_start_date  := (v_row->>'start_date')::date;
    v_end_date    := (v_row->>'end_date')::date;
    v_hours       := (v_row->>'hours_per_week')::numeric;
    v_allocation  := (v_row->>'allocation_percent')::numeric;

    -- Fase 5 O1: assignment_id ahora es SIEMPRE requerido — lo genera el cliente una sola vez
    -- (insert idempotente) y lo conserva para updates.
    IF v_assignment_id IS NULL OR v_staff_id IS NULL OR v_category_id IS NULL
       OR v_start_date IS NULL OR v_end_date IS NULL OR v_hours IS NULL OR v_allocation IS NULL THEN
      RAISE EXCEPTION 'EAS_MISSING_FIELD'
        USING DETAIL = jsonb_build_object('row', v_row)::text;
    END IF;

    -- Mismo día es válido (intersección inclusiva, mismo criterio que el overlap del paso 6).
    IF v_end_date < v_start_date THEN
      RAISE EXCEPTION 'EAS_DATE_RANGE'
        USING DETAIL = jsonb_build_object('start_date', v_start_date, 'end_date', v_end_date)::text;
    END IF;

    -- Fase 5 O4: el segmento debe caer dentro del rango inclusivo del engagement (si el
    -- engagement tiene fechas — un legado sin fechas queda sin cota).
    IF (v_eng_start IS NOT NULL AND v_start_date < v_eng_start)
       OR (v_eng_end IS NOT NULL AND v_end_date > v_eng_end) THEN
      RAISE EXCEPTION 'EAS_ENGAGEMENT_RANGE'
        USING DETAIL = jsonb_build_object(
                'start_date', v_start_date, 'end_date', v_end_date,
                'engagement_start_date', v_eng_start, 'engagement_end_date', v_eng_end)::text;
    END IF;

    IF v_hours <= 0 OR v_hours > 80 THEN
      RAISE EXCEPTION 'EAS_HOURS_RANGE'
        USING DETAIL = jsonb_build_object('hours_per_week', v_hours)::text;
    END IF;

    IF v_allocation <= 0 OR v_allocation > 100 THEN
      RAISE EXCEPTION 'EAS_ALLOCATION_RANGE'
        USING DETAIL = jsonb_build_object('allocation_percent', v_allocation)::text;
    END IF;

    IF v_practica_id IS NOT NULL THEN
      SELECT practica_id INTO v_cat_practica FROM public.categories WHERE category_id = v_category_id;
      IF v_cat_practica IS DISTINCT FROM v_practica_id THEN
        RAISE EXCEPTION 'EAS_CATEGORY_FOREIGN_PRACTICE'
          USING DETAIL = jsonb_build_object('category_id', v_category_id)::text;
      END IF;
    END IF;

    -- Fase 5 O7 (enmienda del review #4): elegibilidad de staff para inserts nuevos Y para
    -- updates que CAMBIAN el staff_id de una fila existente — una fila que conserva su staff_id
    -- histórico está exenta (permite staff inactivo/no-schedulable ya asignado sin re-validar en
    -- cada guardado no relacionado), pero reasignar la fila a un staff DISTINTO exige la misma
    -- elegibilidad que un insert nuevo.
    SELECT EXISTS (
      SELECT 1 FROM public.engagement_assignments
       WHERE assignment_id = v_assignment_id AND engagement_id = p_engagement_id
    ) INTO v_exists;

    v_persisted_staff_id := NULL;
    IF v_exists THEN
      SELECT staff_id INTO v_persisted_staff_id
        FROM public.engagement_assignments
       WHERE assignment_id = v_assignment_id AND engagement_id = p_engagement_id;
    END IF;

    IF NOT v_exists OR v_persisted_staff_id IS DISTINCT FROM v_staff_id THEN
      SELECT is_active, is_schedulable INTO v_staff_active, v_staff_schedulable
        FROM public.staff
       WHERE staff_id = v_staff_id;
      IF v_staff_active IS NOT TRUE OR v_staff_schedulable IS NOT TRUE THEN
        RAISE EXCEPTION 'EAS_STAFF_INELIGIBLE'
          USING DETAIL = jsonb_build_object('staff_id', v_staff_id)::text;
      END IF;
    END IF;
  END LOOP;

  -- 5. Aplicar el diff explícito: soft-delete -> update -> insert (en ese orden). status nunca se
  --    escribe (el DEFAULT de la BD gobierna — decisión de negocio Q1, F2 solo verifica PROPOSED
  --    en C2); created_by tampoco (paridad con el cliente, que igual lo omite hoy).
  IF cardinality(p_deleted_ids) > 0 THEN
    UPDATE public.engagement_assignments
       SET deleted_at = now()
     WHERE assignment_id = ANY(p_deleted_ids)
       AND engagement_id = p_engagement_id
       AND deleted_at IS NULL;
  END IF;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_upserts)
  LOOP
    v_assignment_id := (v_row->>'assignment_id')::uuid;

    -- Fase 5 O1: idempotencia por UUID cliente — la fila YA existe en este engagement -> UPDATE;
    -- si no -> INSERT con ese mismo id (un reintento tras un commit no-acusado encuentra la fila
    -- en la segunda llamada y actualiza en vez de duplicar).
    SELECT EXISTS (
      SELECT 1 FROM public.engagement_assignments
       WHERE assignment_id = v_assignment_id AND engagement_id = p_engagement_id
    ) INTO v_exists;

    IF v_exists THEN
      UPDATE public.engagement_assignments
         SET staff_id           = (v_row->>'staff_id')::uuid,
             category_id        = (v_row->>'category_id')::uuid,
             start_date         = (v_row->>'start_date')::date,
             end_date           = (v_row->>'end_date')::date,
             hours_per_week     = (v_row->>'hours_per_week')::numeric,
             allocation_percent = (v_row->>'allocation_percent')::numeric,
             notes              = v_row->>'notes'
       WHERE assignment_id = v_assignment_id
         AND engagement_id = p_engagement_id;
    ELSE
      INSERT INTO public.engagement_assignments (
        assignment_id, engagement_id, staff_id, category_id,
        start_date, end_date, hours_per_week, allocation_percent, notes
      ) VALUES (
        v_assignment_id,
        p_engagement_id,
        (v_row->>'staff_id')::uuid,
        (v_row->>'category_id')::uuid,
        (v_row->>'start_date')::date,
        (v_row->>'end_date')::date,
        (v_row->>'hours_per_week')::numeric,
        (v_row->>'allocation_percent')::numeric,
        v_row->>'notes'
      );
    END IF;
  END LOOP;

  -- 6. Overlap detection: contra el estado YA persistido (preexistentes intocados + actualizados +
  --    nuevos), tras aplicar el diff completo del paso 5 — verifica tanto contra preexistentes como
  --    dentro del propio payload de una sola pasada. '[]' reproduce la intersección inclusiva del
  --    cliente. El RAISE revierte TODA la transacción (incluido el paso 5) si dispara.
  IF EXISTS (
    SELECT 1 FROM public.engagement_assignments a
    JOIN public.engagement_assignments b
      ON b.engagement_id = a.engagement_id
     AND b.staff_id = a.staff_id
     AND b.assignment_id <> a.assignment_id
     AND daterange(a.start_date, a.end_date, '[]') && daterange(b.start_date, b.end_date, '[]')
    WHERE a.engagement_id = p_engagement_id
      AND a.deleted_at IS NULL
      AND b.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'EAS_OVERLAP';
  END IF;

  -- 7. Devolver el estado final persistido, con la forma que lee useEngagementAssignments.
  --    No renombrar engagement_assignments_staff_id_fkey.
  SELECT jsonb_agg(
           jsonb_build_object(
             'assignment_id', a.assignment_id,
             'staff_id', a.staff_id,
             'category_id', a.category_id,
             'start_date', a.start_date,
             'end_date', a.end_date,
             'hours_per_week', a.hours_per_week,
             'allocation_percent', a.allocation_percent,
             'status', a.status,
             'notes', a.notes
           )
         )
    INTO v_result
    FROM public.engagement_assignments a
   WHERE a.engagement_id = p_engagement_id
     AND a.deleted_at IS NULL;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;

DROP FUNCTION IF EXISTS public.engagement_accepts_assignment_writes(uuid);

-- =====================================================================================
-- 3. Registro de eliminaciones de encargos
-- =====================================================================================

-- Una fila por encargo eliminado. Historial sin claves foráneas; solo la escribe engagement_deletion_execute() y solo la
-- lee el admin. snapshot: copia completa de lo que se borró (engagement_deletion_content).
CREATE TABLE IF NOT EXISTS public.engagement_deletions (
    deletion_id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    engagement_id uuid NOT NULL,
    engagement_code text,
    engagement_name text NOT NULL,
    client_id uuid NOT NULL,
    client_name text,
    wo_id uuid,
    effective_state smallint NOT NULL,
    engagement_created_at timestamp with time zone,
    created_by_staff_id uuid,
    snapshot jsonb NOT NULL,
    reason text NOT NULL,
    origin text NOT NULL,
    deleted_by_auth_user_id uuid NOT NULL,
    deleted_by_email text NOT NULL,
    deleted_by_staff_id uuid,
    deleted_by_name text,
    deleted_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT engagement_deletions_reason_check CHECK ((char_length(regexp_replace(reason, '^\s+|\s+$', '', 'g')) BETWEEN 1 AND 500)),
    CONSTRAINT engagement_deletions_origin_check CHECK ((origin IN ('engagement', 'client')))
);

ALTER TABLE public.engagement_deletions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS engagement_deletions_admin_read ON public.engagement_deletions;
CREATE POLICY engagement_deletions_admin_read ON public.engagement_deletions FOR SELECT TO authenticated
  USING (public.current_role_key() = 'admin');
REVOKE ALL ON TABLE public.engagement_deletions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.engagement_deletions TO authenticated, service_role;

-- =====================================================================================
-- 4. Eliminación del encargo
-- =====================================================================================

-- Los temporizadores importados siguen protegidos; solo engagement_deletion_execute() los borra, con una marca de
-- transacción que lleva el id del encargo.
CREATE OR REPLACE FUNCTION public.prevent_imported_timer_delete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF OLD.is_imported = true
     AND current_setting('app.engagement_deletion', true) IS DISTINCT FROM OLD.engagement_id::text THEN
    RAISE EXCEPTION 'Cannot delete imported timer entry (timer_id: %)', OLD.timer_id;
  END IF;
  RETURN OLD;
END;
$$;

-- La regla única de elegibilidad (encargo y cliente). NULL = se puede; si no, el primer motivo que lo impide.
CREATE OR REPLACE FUNCTION public.engagement_deletion_block_reason(p_engagement_id uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_state smallint;
  v_wo_id uuid;
BEGIN
  SELECT w.wo_id,
         public.effective_engagement_state(e.engagement_state_override, e.work_order_required, w.wo_id,
                                           w.approval_status::text, w.risk_status, w.approved_at,
                                           e.funcion, e.partner_approval_status)
    INTO v_wo_id, v_state
    FROM public.engagements e
    LEFT JOIN public.work_orders w ON w.engagement_id = e.engagement_id
   WHERE e.engagement_id = p_engagement_id;

  IF NOT COALESCE(v_state IN (1, 8), false) THEN
    RETURN 'state';
  END IF;
  IF EXISTS (SELECT 1 FROM dashboard_internal.v_execution_hours h
              WHERE h.engagement_id = p_engagement_id AND h.bucket IN ('pending', 'approved', 'rejected')) THEN
    RETURN 'hours';
  END IF;
  -- Las solicitudes de semana no guardan el encargo (engagement_id nulo) y al ejecutarse sus horas vuelven a 'saved':
  -- cuentan las de cualquier período con horas reales del encargo.
  IF EXISTS (SELECT 1 FROM public.timesheet_reversal_requests r WHERE r.engagement_id = p_engagement_id)
     OR EXISTS (SELECT 1 FROM public.timesheet_reversal_requests r
                  JOIN public.time_entries t ON t.period_id = r.period_id
                 WHERE r.scope = 'week' AND t.engagement_id = p_engagement_id AND t.is_forecast IS NOT TRUE) THEN
    RETURN 'reversals';
  END IF;
  IF EXISTS (SELECT 1 FROM public.fund_request_work_orders f WHERE f.wo_id = v_wo_id)
     OR EXISTS (SELECT 1 FROM public.fund_request_expenses x WHERE x.wo_id = v_wo_id) THEN
    RETURN 'funds';
  END IF;
  IF EXISTS (SELECT 1 FROM public.wo_payment_installments i
              WHERE i.wo_id = v_wo_id
                AND (i.status IS DISTINCT FROM 'Pending' OR i.installment_type IS DISTINCT FROM 'fee')) THEN
    RETURN 'collections';
  END IF;
  RETURN NULL;
END;
$$;

-- Identidad, visibilidad y elegibilidad: NULL si el usuario de la sesión puede eliminar el encargo, o el código.
CREATE OR REPLACE FUNCTION public.engagement_deletion_check(p_engagement_id uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_role    text := public.current_role_key();
  v_me      uuid := public.get_my_staff_id();
  v_email   text;
  v_creator uuid;
BEGIN
  IF p_engagement_id IS NULL THEN
    RETURN 'ENG_PAYLOAD_INVALID';
  END IF;
  IF auth.uid() IS NULL OR v_role IS NULL THEN
    RETURN 'ENG_DELETE_FORBIDDEN';
  END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  IF v_email IS NULL OR btrim(v_email) = '' THEN
    RETURN 'ENG_DELETE_FORBIDDEN';
  END IF;

  SELECT e.created_by_staff_id INTO v_creator FROM public.engagements e WHERE e.engagement_id = p_engagement_id;
  IF NOT FOUND THEN
    RETURN 'ENG_NOT_FOUND';
  END IF;
  IF v_role <> 'admin' THEN
    IF NOT EXISTS (SELECT 1 FROM public.my_visible_engagement_ids() v WHERE v = p_engagement_id) THEN
      RETURN 'ENG_NOT_FOUND';
    END IF;
    IF NOT COALESCE(v_me IS NOT NULL AND v_creator = v_me, false) THEN
      RETURN 'ENG_DELETE_FORBIDDEN';
    END IF;
  END IF;

  RETURN CASE public.engagement_deletion_block_reason(p_engagement_id)
           WHEN 'state'       THEN 'ENG_DELETE_STATE'
           WHEN 'hours'       THEN 'ENG_HAS_HOURS'
           WHEN 'reversals'   THEN 'ENG_HAS_REVERSALS'
           WHEN 'funds'       THEN 'ENG_HAS_FUNDS'
           WHEN 'collections' THEN 'ENG_HAS_COLLECTIONS'
         END;
END;
$$;

-- Copia completa (filas enteras) de lo que se borra con el encargo. Sin autorización propia.
CREATE OR REPLACE FUNCTION public.engagement_deletion_content(p_engagement_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_wo uuid;
BEGIN
  SELECT w.wo_id INTO v_wo FROM public.work_orders w WHERE w.engagement_id = p_engagement_id;

  RETURN jsonb_build_object(
    'v', 1,
    'engagement', (SELECT to_jsonb(e) FROM public.engagements e WHERE e.engagement_id = p_engagement_id),
    'assignments', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.assignment_id), '[]'::jsonb)
                      FROM public.engagement_assignments a WHERE a.engagement_id = p_engagement_id),
    'worksheets', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.id), '[]'::jsonb)
                     FROM public.activity_worksheets a WHERE a.engagement_id = p_engagement_id),
    'worksheet_cells', (SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY to_jsonb(c)::text), '[]'::jsonb)
                          FROM public.activity_worksheet_cells c
                          JOIN public.activity_worksheets a ON a.id = c.worksheet_id
                         WHERE a.engagement_id = p_engagement_id),
    'work_order', (SELECT to_jsonb(w) FROM public.work_orders w WHERE w.wo_id = v_wo),
    'budget_lines', (SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.wo_line_id), '[]'::jsonb)
                       FROM public.wo_budget_lines b WHERE b.wo_id = v_wo),
    'expense_budget', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.wo_exp_id), '[]'::jsonb)
                         FROM public.wo_expense_budget x WHERE x.wo_id = v_wo),
    'staffing', (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id), '[]'::jsonb)
                   FROM public.wo_staffing_requirements r WHERE r.wo_id = v_wo),
    'staffing_skills', (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.id), '[]'::jsonb)
                          FROM public.wo_staffing_requirement_skills s
                          JOIN public.wo_staffing_requirements r ON r.id = s.requirement_id
                         WHERE r.wo_id = v_wo),
    'plan', (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.plan_id), '[]'::jsonb)
               FROM public.wo_payment_plan p WHERE p.wo_id = v_wo),
    'installments', (SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.installment_id), '[]'::jsonb)
                       FROM public.wo_payment_installments i WHERE i.wo_id = v_wo),
    'installment_expenses', (SELECT COALESCE(jsonb_agg(to_jsonb(ie) ORDER BY ie.installment_id, ie.fre_id), '[]'::jsonb)
                               FROM public.wo_installment_expenses ie
                               JOIN public.wo_payment_installments i ON i.installment_id = ie.installment_id
                              WHERE i.wo_id = v_wo),
    'adjustments', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.adjustment_id), '[]'::jsonb)
                      FROM public.wo_installment_adjustments a WHERE a.wo_id = v_wo),
    'events', (SELECT COALESCE(jsonb_agg(to_jsonb(ev) ORDER BY ev.event_id), '[]'::jsonb)
                 FROM public.wo_installment_events ev WHERE ev.wo_id = v_wo),
    'notes', (SELECT COALESCE(jsonb_agg(to_jsonb(n) ORDER BY n.note_id), '[]'::jsonb)
                FROM public.wo_installment_notes n WHERE n.wo_id = v_wo),
    'note_versions', (SELECT COALESCE(jsonb_agg(to_jsonb(nv) ORDER BY nv.version_id), '[]'::jsonb)
                        FROM public.wo_installment_note_versions nv
                        JOIN public.wo_installment_notes n ON n.note_id = nv.note_id
                       WHERE n.wo_id = v_wo),
    'time_entries', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.time_id), '[]'::jsonb)
                       FROM public.time_entries t
                      WHERE t.engagement_id = p_engagement_id AND COALESCE(t.is_forecast, false) = false),
    'forecasts', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.time_id), '[]'::jsonb)
                    FROM public.time_entries t WHERE t.engagement_id = p_engagement_id AND t.is_forecast),
    'line_approvals', (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.approval_id), '[]'::jsonb)
                         FROM public.timesheet_line_approvals l WHERE l.engagement_id = p_engagement_id),
    'timers', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.timer_id), '[]'::jsonb)
                 FROM public.timer_entries t WHERE t.engagement_id = p_engagement_id));
END;
$$;

-- Lo que la confirmación muestra. Horas: solo guardadas o sin línea (las demás bloquean); pronósticos aparte.
CREATE OR REPLACE FUNCTION public.engagement_deletion_summary(p_engagement_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'engagement_code', e.engagement_code,
    'engagement_name', e.engagement_name,
    'wo_id', (SELECT w.wo_id FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),
    'worksheets', (SELECT count(*) FROM public.activity_worksheets a WHERE a.engagement_id = e.engagement_id),
    'assignments', (SELECT count(*) FROM public.engagement_assignments a
                     WHERE a.engagement_id = e.engagement_id AND a.deleted_at IS NULL),
    'timers', (SELECT count(*) FROM public.timer_entries t WHERE t.engagement_id = e.engagement_id),
    'hours', h.hours,
    'people', h.people,
    'forecast_hours', f.hours,
    'forecast_people', f.people)
    FROM public.engagements e
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(v.hours_logged), 0) AS hours, count(DISTINCT v.staff_id) AS people
        FROM dashboard_internal.v_execution_hours v
       WHERE v.engagement_id = e.engagement_id AND v.bucket IN ('saved', 'no_line')) h
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(t.hours_logged), 0) AS hours, count(DISTINCT t.staff_id) AS people
        FROM public.time_entries t WHERE t.engagement_id = e.engagement_id AND t.is_forecast) f
   WHERE e.engagement_id = p_engagement_id;
$$;

-- Huella de lo que se borraría: la copia completa más el envío de las boletas tocadas.
CREATE OR REPLACE FUNCTION public.engagement_deletion_revision(p_engagement_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT md5(public.engagement_deletion_content(p_engagement_id)::text || (
    SELECT COALESCE(jsonb_agg(jsonb_build_array(p.period_id, p.submitted_at) ORDER BY p.period_id), '[]'::jsonb)::text
      FROM public.timesheet_periods p
     WHERE p.period_id IN (
             SELECT t.period_id FROM public.time_entries t WHERE t.engagement_id = p_engagement_id
             UNION
             SELECT l.period_id FROM public.timesheet_line_approvals l WHERE l.engagement_id = p_engagement_id)));
$$;

-- Bloquea en orden fijo (mismo sentido que delete_work_order). El FOR UPDATE del encargo frena las altas de horas,
-- temporizadores y reversiones (sus FK toman KEY SHARE); el de la OT, las de fondos.
CREATE OR REPLACE FUNCTION public.engagement_deletion_lock(p_engagement_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_wo uuid;
BEGIN
  PERFORM 1 FROM public.engagements e WHERE e.engagement_id = p_engagement_id FOR UPDATE;
  SELECT w.wo_id INTO v_wo FROM public.work_orders w WHERE w.engagement_id = p_engagement_id FOR UPDATE;
  PERFORM 1 FROM public.wo_budget_lines b WHERE b.wo_id = v_wo ORDER BY b.wo_line_id FOR UPDATE;
  PERFORM 1 FROM public.wo_expense_budget x WHERE x.wo_id = v_wo ORDER BY x.wo_exp_id FOR UPDATE;
  PERFORM 1 FROM public.wo_staffing_requirements r WHERE r.wo_id = v_wo ORDER BY r.id FOR UPDATE;
  PERFORM 1 FROM public.wo_staffing_requirement_skills s
    JOIN public.wo_staffing_requirements r ON r.id = s.requirement_id
   WHERE r.wo_id = v_wo ORDER BY s.id FOR UPDATE OF s;
  PERFORM 1 FROM public.wo_payment_plan p WHERE p.wo_id = v_wo ORDER BY p.plan_id FOR UPDATE;
  PERFORM 1 FROM public.wo_payment_installments i WHERE i.wo_id = v_wo ORDER BY i.installment_id FOR UPDATE;
  PERFORM 1 FROM public.wo_installment_expenses ie
    JOIN public.wo_payment_installments i ON i.installment_id = ie.installment_id
   WHERE i.wo_id = v_wo ORDER BY ie.installment_id, ie.fre_id FOR UPDATE OF ie;
  PERFORM 1 FROM public.wo_installment_adjustments a WHERE a.wo_id = v_wo ORDER BY a.adjustment_id FOR UPDATE;
  PERFORM 1 FROM public.wo_installment_events ev WHERE ev.wo_id = v_wo ORDER BY ev.event_id FOR UPDATE;
  PERFORM 1 FROM public.wo_installment_notes n WHERE n.wo_id = v_wo ORDER BY n.note_id FOR UPDATE;
  PERFORM 1 FROM public.wo_installment_note_versions nv
    JOIN public.wo_installment_notes n ON n.note_id = nv.note_id
   WHERE n.wo_id = v_wo ORDER BY nv.version_id FOR UPDATE OF nv;
  PERFORM 1 FROM public.activity_worksheets a WHERE a.engagement_id = p_engagement_id ORDER BY a.id FOR UPDATE;
  PERFORM 1 FROM public.activity_worksheet_cells c
    JOIN public.activity_worksheets a ON a.id = c.worksheet_id
   WHERE a.engagement_id = p_engagement_id ORDER BY c.worksheet_id, c.category_id, c.activity_id FOR UPDATE OF c;
  PERFORM 1 FROM public.engagement_assignments a WHERE a.engagement_id = p_engagement_id
   ORDER BY a.assignment_id FOR UPDATE;
  PERFORM 1 FROM public.timesheet_periods p
   WHERE p.period_id IN (
           SELECT t.period_id FROM public.time_entries t WHERE t.engagement_id = p_engagement_id
           UNION
           SELECT l.period_id FROM public.timesheet_line_approvals l WHERE l.engagement_id = p_engagement_id)
   ORDER BY p.period_id FOR UPDATE;
  PERFORM 1 FROM public.timesheet_line_approvals l WHERE l.engagement_id = p_engagement_id
   ORDER BY l.approval_id FOR UPDATE;
  PERFORM 1 FROM public.time_entries t WHERE t.engagement_id = p_engagement_id ORDER BY t.time_id FOR UPDATE;
  PERFORM 1 FROM public.timer_entries t WHERE t.engagement_id = p_engagement_id ORDER BY t.timer_id FOR UPDATE;
END;
$$;

-- El motor único de borrado (encargo y cliente). Sin autorización propia: el llamador ya validó con las filas bloqueadas.
CREATE OR REPLACE FUNCTION public.engagement_deletion_execute(p_engagement_id uuid, p_reason text, p_origin text)
    RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_eng     public.engagements%ROWTYPE;
  v_wo      public.work_orders%ROWTYPE;
  v_me      uuid := public.get_my_staff_id();
  v_email   text;
  v_deleted uuid;
BEGIN
  SELECT * INTO v_eng FROM public.engagements e WHERE e.engagement_id = p_engagement_id;
  SELECT * INTO v_wo FROM public.work_orders w WHERE w.engagement_id = p_engagement_id;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();

  INSERT INTO public.engagement_deletions (engagement_id, engagement_code, engagement_name, client_id, client_name,
                                           wo_id, effective_state, engagement_created_at, created_by_staff_id,
                                           snapshot, reason, origin, deleted_by_auth_user_id, deleted_by_email,
                                           deleted_by_staff_id, deleted_by_name)
  VALUES (v_eng.engagement_id, v_eng.engagement_code, v_eng.engagement_name, v_eng.client_id,
          (SELECT c.client_legal_name FROM public.clients c WHERE c.client_id = v_eng.client_id),
          v_wo.wo_id,
          public.effective_engagement_state(v_eng.engagement_state_override, v_eng.work_order_required, v_wo.wo_id,
                                            v_wo.approval_status::text, v_wo.risk_status, v_wo.approved_at,
                                            v_eng.funcion, v_eng.partner_approval_status),
          v_eng.created_at, v_eng.created_by_staff_id,
          public.engagement_deletion_content(p_engagement_id), p_reason, p_origin, auth.uid(), v_email, v_me,
          (SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
             FROM public.staff s WHERE s.staff_id = v_me));

  -- Avisos y correos pending del encargo y de su OT. Antes del DELETE, para conservar el aviso engagement.deleted.
  DELETE FROM public.notification_emails
   WHERE entity_id IN (p_engagement_id::text, v_wo.wo_id::text) AND status = 'pending';
  DELETE FROM public.notifications
   WHERE entity_id IN (p_engagement_id::text, v_wo.wo_id::text);

  -- Temporizadores, líneas y horas, en ese orden: así no disparan reset_timer_import_on_unlink ni
  -- tla_mark_corrected_on_entry_delete.
  PERFORM set_config('app.engagement_deletion', p_engagement_id::text, true);
  DELETE FROM public.timer_entries t WHERE t.engagement_id = p_engagement_id;
  PERFORM set_config('app.engagement_deletion', '', true);
  DELETE FROM public.timesheet_line_approvals l WHERE l.engagement_id = p_engagement_id;
  DELETE FROM public.time_entries t WHERE t.engagement_id = p_engagement_id;

  -- OT, matriz y asignaciones caen por CASCADE.
  DELETE FROM public.engagements e WHERE e.engagement_id = p_engagement_id RETURNING e.engagement_id INTO v_deleted;
  IF v_deleted IS DISTINCT FROM p_engagement_id THEN
    RAISE EXCEPTION 'ENG_NOT_FOUND: el encargo no existe';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.engagement_deletion_preview(p_engagement_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_code text := public.engagement_deletion_check(p_engagement_id);
BEGIN
  IF v_code IN ('ENG_PAYLOAD_INVALID', 'ENG_DELETE_FORBIDDEN', 'ENG_NOT_FOUND') THEN
    RETURN jsonb_build_object('can_delete', false, 'reason', v_code, 'summary', NULL, 'revision', NULL);
  END IF;

  RETURN jsonb_build_object(
    'can_delete', v_code IS NULL,
    'reason', v_code,
    'summary', public.engagement_deletion_summary(p_engagement_id),
    'revision', CASE WHEN v_code IS NULL THEN public.engagement_deletion_revision(p_engagement_id) END);
END;
$$;

-- El único camino para borrar un encargo desde la API. Todo en la transacción de la llamada. Una segunda llamada responde
-- ENG_NOT_FOUND.
CREATE OR REPLACE FUNCTION public.delete_engagement(p_engagement_id uuid, p_reason text, p_expected_revision text)
    RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  -- Recorta todo espacio en blanco (btrim solo quita espacios: un motivo de tabulaciones o saltos pasaria).
  v_reason text := regexp_replace(p_reason, '^\s+|\s+$', '', 'g');
  v_code   text;
BEGIN
  IF p_engagement_id IS NULL OR p_expected_revision IS NULL THEN
    v_code := 'ENG_PAYLOAD_INVALID';
  ELSE
    v_code := public.engagement_deletion_check(p_engagement_id);
  END IF;

  IF v_code IS NULL AND (v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 500) THEN
    v_code := 'ENG_REASON_INVALID';
  END IF;

  IF v_code IS NULL THEN
    PERFORM public.engagement_deletion_lock(p_engagement_id);
    v_code := public.engagement_deletion_check(p_engagement_id);
  END IF;

  IF v_code IS NOT NULL THEN
    RAISE EXCEPTION '%', v_code || ': ' || CASE v_code
        WHEN 'ENG_PAYLOAD_INVALID'  THEN 'faltan el encargo o la huella de la confirmacion'
        WHEN 'ENG_REASON_INVALID'   THEN 'el motivo es obligatorio (1 a 500 caracteres)'
        WHEN 'ENG_DELETE_FORBIDDEN' THEN 'no tiene permiso para eliminar este encargo'
        WHEN 'ENG_NOT_FOUND'        THEN 'el encargo no existe'
        WHEN 'ENG_DELETE_STATE'     THEN 'solo se elimina un encargo Pendiente o Rechazado'
        WHEN 'ENG_HAS_HOURS'        THEN 'el encargo tiene horas pendientes, aprobadas o rechazadas'
        WHEN 'ENG_HAS_REVERSALS'    THEN 'el encargo tiene solicitudes de reversion de horas'
        WHEN 'ENG_HAS_FUNDS'        THEN 'la OT tiene solicitudes o gastos de fondos'
        WHEN 'ENG_HAS_COLLECTIONS'  THEN 'la OT tiene cuotas facturadas o gastos facturados'
        ELSE 'no se puede eliminar el encargo' END
      USING ERRCODE = CASE WHEN v_code = 'ENG_DELETE_FORBIDDEN' THEN '42501' ELSE 'P0001' END;
  END IF;

  IF public.engagement_deletion_revision(p_engagement_id) IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'ENG_DELETION_CHANGED: el encargo cambio desde la confirmacion; revise el resumen y confirme de nuevo';
  END IF;

  PERFORM public.engagement_deletion_execute(p_engagement_id, v_reason, 'engagement');
  RETURN p_engagement_id;
END;
$$;

-- =====================================================================================
-- 5. Eliminación indirecta mediante el cliente
-- =====================================================================================

-- Cambia el tipo de retorno (hours, people, forecast_hours): DROP + CREATE.
DROP FUNCTION IF EXISTS public.client_deletion_engagements(uuid);
CREATE FUNCTION public.client_deletion_engagements(p_client_id uuid)
    RETURNS TABLE(engagement_id uuid, engagement_code text, engagement_name text, class text, reason text,
                  hours numeric, people integer, forecast_hours numeric)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH e AS (
    SELECT en.engagement_id AS eid, en.engagement_code::text AS code, en.engagement_name::text AS name,
           public.effective_engagement_state(en.engagement_state_override, en.work_order_required, w.wo_id,
                                             w.approval_status::text, w.risk_status, w.approved_at,
                                             en.funcion, en.partner_approval_status) AS st,
           public.engagement_deletion_block_reason(en.engagement_id) AS why,
           public.engagement_deletion_summary(en.engagement_id) AS sm
      FROM public.engagements en
      LEFT JOIN public.work_orders w ON w.engagement_id = en.engagement_id
     WHERE en.client_id = p_client_id
  )
  SELECT e.eid, e.code, e.name,
         CASE WHEN e.why IS NOT NULL THEN 'blocked' WHEN e.st = 8 THEN 'rejected' ELSE 'draft' END,
         e.why,
         (e.sm ->> 'hours')::numeric, (e.sm ->> 'people')::integer, (e.sm ->> 'forecast_hours')::numeric
    FROM e
   ORDER BY e.code NULLS LAST, e.name;
END;
$$;
REVOKE ALL ON FUNCTION public.client_deletion_engagements(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.client_deletion_engagements(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.client_deletion_preview(p_client_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_code text := public.client_deletion_check(p_client_id);
  v_list jsonb := '[]'::jsonb;
BEGIN
  IF public.current_role_key() = 'admin'
     AND (v_code IS NULL OR v_code IN ('CLIENT_HAS_CHILDREN', 'CLIENT_HAS_BLOCKING_ENGAGEMENTS')) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'engagement_id', d.engagement_id, 'engagement_code', d.engagement_code,
             'engagement_name', d.engagement_name, 'class', d.class, 'reason', d.reason,
             'hours', d.hours, 'people', d.people, 'forecast_hours', d.forecast_hours)), '[]'::jsonb)
      INTO v_list
      FROM public.client_deletion_engagements(p_client_id) d;
  END IF;

  RETURN jsonb_build_object('can_delete', v_code IS NULL, 'reason', v_code, 'engagements', v_list);
END;
$$;

-- delete_client gana p_reason: se elimina la firma de dos argumentos.
DROP FUNCTION IF EXISTS public.delete_client(uuid, uuid[]);
CREATE OR REPLACE FUNCTION public.delete_client(p_client_id uuid, p_expected_engagement_ids uuid[],
                                               p_reason text DEFAULT NULL) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_code    text := public.client_deletion_check(p_client_id);
  v_client  public.clients%ROWTYPE;
  v_me      uuid := public.get_my_staff_id();
  v_email   text;
  v_list    jsonb;
  v_detail  text;
  v_deleted uuid;
  v_reason  text := regexp_replace(p_reason, '^\s+|\s+$', '', 'g');  -- igual que delete_engagement
  v_eng     uuid;
BEGIN
  IF v_code IS NULL AND p_expected_engagement_ids IS NULL THEN
    v_code := 'CLIENT_PAYLOAD_INVALID';
  END IF;
  IF v_code IS NULL THEN
    SELECT * INTO v_client FROM public.clients c WHERE c.client_id = p_client_id FOR UPDATE;
    FOR v_eng IN SELECT e.engagement_id FROM public.engagements e WHERE e.client_id = p_client_id ORDER BY 1 LOOP
      PERFORM public.engagement_deletion_lock(v_eng);
    END LOOP;
    v_code := public.client_deletion_check(p_client_id);
  END IF;

  IF v_code IS NOT NULL THEN
    IF v_code = 'CLIENT_HAS_BLOCKING_ENGAGEMENTS' THEN
      SELECT string_agg(COALESCE(d.engagement_code, d.engagement_name) || ' (' || d.reason || ')', ', '),
             jsonb_agg(jsonb_build_object('engagement_id', d.engagement_id, 'engagement_code', d.engagement_code,
                                          'reason', d.reason))
        INTO v_detail, v_list
        FROM public.client_deletion_engagements(p_client_id) d
       WHERE d.class = 'blocked';
      RAISE EXCEPTION 'CLIENT_HAS_BLOCKING_ENGAGEMENTS: el cliente tiene encargos que no se pueden eliminar: %', v_detail
        USING DETAIL = v_list::text;
    END IF;
    RAISE EXCEPTION '%', v_code || ': ' || CASE v_code
        WHEN 'CLIENT_PAYLOAD_INVALID'  THEN 'faltan el cliente o la lista de encargos confirmada'
        WHEN 'CLIENT_DELETE_FORBIDDEN' THEN 'no tiene permiso para eliminar este cliente'
        WHEN 'CLIENT_NOT_FOUND'        THEN 'el cliente no existe'
        WHEN 'CLIENT_HAS_ENGAGEMENTS'  THEN 'el cliente tiene encargos; solo un administrador puede eliminarlo'
        WHEN 'CLIENT_HAS_CHILDREN'     THEN 'otro cliente lo tiene como padre'
        ELSE 'no se puede eliminar el cliente' END
      USING ERRCODE = CASE WHEN v_code = 'CLIENT_DELETE_FORBIDDEN' THEN '42501' ELSE 'P0001' END;
  END IF;

  -- Lo que se va a borrar debe ser exactamente lo que se confirmo. Sin bloqueados (paso anterior), son todos los encargos.
  IF ARRAY(SELECT e.engagement_id FROM public.engagements e WHERE e.client_id = p_client_id ORDER BY 1)
     IS DISTINCT FROM
     ARRAY(SELECT DISTINCT x FROM unnest(p_expected_engagement_ids) x ORDER BY 1) THEN
    RAISE EXCEPTION 'CLIENT_DELETION_CHANGED: los encargos del cliente cambiaron desde la confirmacion; revise la lista y confirme de nuevo';
  END IF;

  -- Con encargos en cascada, el motivo es obligatorio: queda en el registro de cada uno.
  IF EXISTS (SELECT 1 FROM public.engagements e WHERE e.client_id = p_client_id)
     AND (v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 500) THEN
    RAISE EXCEPTION 'CLIENT_REASON_REQUIRED: el motivo es obligatorio (1 a 500 caracteres)';
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'engagement_id', d.engagement_id, 'engagement_code', d.engagement_code,
           'engagement_name', d.engagement_name, 'class', d.class)), '[]'::jsonb)
    INTO v_list
    FROM public.client_deletion_engagements(p_client_id) d;

  INSERT INTO public.client_deletions (client_id, client_legal_name, tax_id, client_created_at,
                                       created_by_staff_id, created_by_name,
                                       deleted_by_email, deleted_by_staff_id, deleted_by_name, deleted_engagements)
  VALUES (v_client.client_id, v_client.client_legal_name, v_client.tax_id, v_client.created_at,
          v_client.created_by_staff_id,
          (SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
             FROM public.staff s WHERE s.staff_id = v_client.created_by_staff_id),
          v_email, v_me,
          (SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
             FROM public.staff s WHERE s.staff_id = v_me),
          v_list);

  DELETE FROM public.notification_emails
   WHERE type_key IN ('client.pending_activation', 'client.rejected')
     AND entity_id = p_client_id::text
     AND status = 'pending';
  DELETE FROM public.notifications
   WHERE type_key IN ('client.pending_activation', 'client.rejected')
     AND entity_id = p_client_id::text;

  FOR v_eng IN SELECT e.engagement_id FROM public.engagements e WHERE e.client_id = p_client_id ORDER BY 1 LOOP
    PERFORM public.engagement_deletion_execute(v_eng, v_reason, 'client');
  END LOOP;

  DELETE FROM public.clients c WHERE c.client_id = p_client_id RETURNING c.client_id INTO v_deleted;
  IF v_deleted IS DISTINCT FROM p_client_id THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;

  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_client(uuid, uuid[], text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_client(uuid, uuid[], text) TO authenticated, service_role;

-- =====================================================================================
-- 6. DELETE directo cerrado y privilegios
-- =====================================================================================

DROP POLICY IF EXISTS "engagements write delete" ON public.engagements;
CREATE POLICY "engagements write delete" ON public.engagements FOR DELETE TO authenticated USING (false);

REVOKE ALL ON FUNCTION public.engagement_deletion_block_reason(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_deletion_check(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_deletion_content(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_deletion_summary(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_deletion_revision(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_deletion_lock(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_deletion_execute(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_deletion_preview(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_engagement(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.engagement_deletion_preview(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_engagement(uuid, text, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
