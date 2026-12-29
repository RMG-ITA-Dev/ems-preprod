SET check_function_bodies = false;
SET row_security = off;

-- Migración cero — set consolidado (bugs/migracion_cero/plan_v2.md Fase 2).
-- 02: funciones, tablas y vistas. pg_dump las interfoliza por dependencia real (una función puede referenciar una tabla creada 40 líneas antes o crear un tipo usado 200 líneas después) — separar 'funciones' de 'tablas' en archivos distintos habría roto ese orden topológico, así que viajan juntas en un solo archivo (ajuste de corte explícitamente permitido por el plan §2.1).
-- Fuente de autoría: bugs/migracion_cero/autoria/dump_full_baseline.sql (pg_dump --schema-only,
-- baseline de 184 migraciones + preseed). Extraído por bloque -- Name:/Type:/Schema: de pg_dump,
-- preservando el orden relativo original (orden topológico real de pg_dump, no reordenado a mano).
-- Ver docs/migraciones/DIFF-INTENCIONAL-consolidacion.md para los cambios deliberados vs baseline.

--
-- Name: admin_set_user_role(uuid, public.app_role, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_user_role(p_target_user_id uuid, p_new_role public.app_role, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_old_role app_role; v_admin_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(67890);
  IF NOT has_role(v_caller_id, 'admin') THEN
    RETURN jsonb_build_object('success',false,'code','NOT_ADMIN','message','Only admins can change roles');
  END IF;
  IF v_caller_id = p_target_user_id THEN
    RETURN jsonb_build_object('success',false,'code','SELF_CHANGE','message','Cannot change own role');
  END IF;
  SELECT role INTO v_old_role FROM user_roles WHERE user_id = p_target_user_id FOR UPDATE;
  IF v_old_role IS NULL THEN
    RETURN jsonb_build_object('success',false,'code','USER_NOT_FOUND','message','User role not found');
  END IF;
  IF v_old_role = p_new_role THEN
    RETURN jsonb_build_object('success',true,'code','ALREADY_SET','message','Role already set',
      'old_role',v_old_role::text,'new_role',p_new_role::text);
  END IF;
  IF v_old_role = 'admin' AND p_new_role != 'admin' THEN
    SELECT count(*) INTO v_admin_count FROM user_roles WHERE role = 'admin';
    IF v_admin_count <= 1 THEN
      RETURN jsonb_build_object('success',false,'code','LAST_ADMIN','message','Cannot remove the last admin');
    END IF;
  END IF;
  UPDATE user_roles SET role = p_new_role WHERE user_id = p_target_user_id;
  INSERT INTO user_lifecycle_audit_log (actor_user_id, target_user_id, action, old_role, new_role, reason)
  VALUES (v_caller_id, p_target_user_id, 'role_change', v_old_role, p_new_role, p_reason);
  RETURN jsonb_build_object('success',true,'code','UPDATED','message','Role updated',
    'old_role',v_old_role::text,'new_role',p_new_role::text);
END; $$;


--
--
-- Name: admin_set_user_role_key(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_user_role_key(p_target_user_id uuid, p_new_role_key text, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_caller_id      uuid := auth.uid();
  v_is_admin       boolean;
  v_old_role       app_role;
  v_old_role_key   text;
  v_new_legacy     app_role;
  v_admin_count    integer;
begin
  -- Serializa con admin_set_user_role (mismo lock) para que el guard de
  -- "último admin" no pueda ser sorteado por dos cambios concurrentes.
  perform pg_advisory_xact_lock(67890);

  -- Admin por role_key (autoridad actual) o por el enum legacy, para no
  -- quedar bloqueados si algún admin aún no tiene role_key.
  select exists (
    select 1 from user_roles
    where user_id = v_caller_id
      and (role_key = 'admin' or role = 'admin')
  ) into v_is_admin;

  if not v_is_admin then
    return jsonb_build_object('success', false, 'code', 'NOT_ADMIN',
      'message', 'Only admins can change roles');
  end if;

  if v_caller_id = p_target_user_id then
    return jsonb_build_object('success', false, 'code', 'SELF_CHANGE',
      'message', 'Cannot change own role');
  end if;

  -- El rol destino debe existir en el catálogo, estar activo y declarar su
  -- espejo legacy (si no, no sabríamos qué poner en user_roles.role).
  select legacy_app_role into v_new_legacy
  from authorization_roles
  where role_key = p_new_role_key and is_active;

  if not found then
    return jsonb_build_object('success', false, 'code', 'INVALID_ROLE',
      'message', format('Unknown or inactive role_key: %s', p_new_role_key));
  end if;

  if v_new_legacy is null then
    return jsonb_build_object('success', false, 'code', 'ROLE_NOT_MAPPED',
      'message', format('role_key %s has no legacy_app_role mapping', p_new_role_key));
  end if;

  select role, role_key into v_old_role, v_old_role_key
  from user_roles
  where user_id = p_target_user_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'code', 'USER_NOT_FOUND',
      'message', 'User role not found');
  end if;

  if v_old_role_key = p_new_role_key then
    return jsonb_build_object('success', true, 'code', 'ALREADY_SET',
      'message', 'Role already set',
      'old_role_key', v_old_role_key, 'new_role_key', p_new_role_key);
  end if;

  -- Guard de último admin, ahora sobre role_key (la autoridad del motor).
  if v_old_role_key = 'admin' and p_new_role_key <> 'admin' then
    select count(*) into v_admin_count from user_roles where role_key = 'admin';
    if v_admin_count <= 1 then
      return jsonb_build_object('success', false, 'code', 'LAST_ADMIN',
        'message', 'Cannot remove the last admin');
    end if;
  end if;

  update user_roles
  set role_key = p_new_role_key,
      role     = v_new_legacy
  where user_id = p_target_user_id;

  insert into user_lifecycle_audit_log
    (actor_user_id, target_user_id, action, old_role, new_role,
     old_role_key, new_role_key, reason)
  values
    (v_caller_id, p_target_user_id, 'role_key_change', v_old_role, v_new_legacy,
     v_old_role_key, p_new_role_key, p_reason);

  return jsonb_build_object('success', true, 'code', 'UPDATED',
    'message', 'Role updated',
    'old_role_key', v_old_role_key, 'new_role_key', p_new_role_key,
    'legacy_role', v_new_legacy::text);
end;
$$;


--
--
-- Name: FUNCTION admin_set_user_role_key(p_target_user_id uuid, p_new_role_key text, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_set_user_role_key(p_target_user_id uuid, p_new_role_key text, p_reason text) IS 'Asigna un role_key del catálogo (23 roles) y espeja el enum legacy. Reemplaza a admin_set_user_role, que solo escribía el enum.';


--
--
-- Name: admin_unblock_account(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_unblock_account(p_staff_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_email text;
BEGIN
  -- Resolve email from staff record.
  SELECT lower(trim(email)) INTO v_email
  FROM public.staff
  WHERE staff_id = p_staff_id
    AND deleted_at IS NULL;

  IF v_email IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'STAFF_NOT_FOUND');
  END IF;

  -- Clear the persistent blocked flag. Authorize the write past
  -- prevent_self_blocked_change() (this RPC is service_role-only, so auth.uid()
  -- is already NULL, but the flag keeps the trusted-writer contract uniform).
  PERFORM set_config('app.allow_blocked_change', 'on', true);
  UPDATE public.staff
  SET is_blocked = false
  WHERE staff_id = p_staff_id;

  -- Clear the lockout row so the user is not stuck behind locked_until.
  DELETE FROM public.auth_login_attempts
  WHERE email_normalized = v_email;

  RETURN jsonb_build_object('ok', true, 'email', v_email);
END;
$$;


--
--
-- Name: assign_user_role_atomic(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assign_user_role_atomic(p_user_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_role_count integer;
  v_assigned_role text;
  v_assigned_role_key text;
  v_existing_role text;
begin
  -- Lock para evitar carrera en el chequeo de primer-usuario.
  perform pg_advisory_xact_lock(12345);

  select role::text into v_existing_role
  from user_roles
  where user_id = p_user_id;

  if v_existing_role is not null then
    return jsonb_build_object(
      'role', v_existing_role,
      'isFirstUser', false,
      'message', 'Role already assigned'
    );
  end if;

  select count(*) into v_role_count from user_roles;

  -- Primer usuario = admin (bootstrap); el resto = staff/assistant.
  if v_role_count = 0 then
    v_assigned_role     := 'admin';
    v_assigned_role_key := 'admin';
  else
    v_assigned_role     := 'staff';
    v_assigned_role_key := 'assistant';   -- role_key equivalente (Fase 1 backfill)
  end if;

  -- Ahora setea AMBOS: role (enum legacy) y role_key (motor de autorización).
  insert into user_roles (user_id, role, role_key)
  values (p_user_id, v_assigned_role::app_role, v_assigned_role_key);

  return jsonb_build_object(
    'role', v_assigned_role,
    'role_key', v_assigned_role_key,
    'isFirstUser', v_role_count = 0
  );
end;
$$;


--
--
-- Name: authorize_engagement_state_override(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.authorize_engagement_state_override() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  -- Sistema (cron/service_role/definer sin sesión): sin auth.uid() → permitir.
  if auth.uid() is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.engagement_state_override is not null and not public.is_admin() then
      raise exception 'No autorizado a fijar el estado del encargo';
    end if;
    return new;
  end if;

  -- Decisión A: bloqueo server-side de edición de fechas por no-admin cuando el
  -- estado actual es terminal (override 6/7/9). Se evalúa aunque el override no
  -- cambie.
  if not public.is_admin()
     and old.engagement_state_override in (6, 7, 9)
     and (
       new.start_date    is distinct from old.start_date
       or new.end_date   is distinct from old.end_date
       or new.fecha_cierre is distinct from old.fecha_cierre
     )
  then
    raise exception 'No autorizado a editar fechas de un encargo Cancelado/Finalizado/Congelado';
  end if;

  -- UPDATE: validación del override solo si cambia.
  if new.engagement_state_override is not distinct from old.engagement_state_override then
    return new;
  end if;

  if public.is_admin() then
    return new;
  end if;

  -- Gerente DEL ENCARGO: congelar (null→9) o descongelar (9→null), solo con
  -- estado derivado Aprobado. Antes: has_role(..., 'manager') sin asignación.
  if public.has_permission('engagement.update')
     and new.manager_id = public.get_my_staff_id()
     and public.engagement_is_approved_state(new.engagement_id, null, new.work_order_required)
     and (
       (old.engagement_state_override is null and new.engagement_state_override = 9)
       or (old.engagement_state_override = 9 and new.engagement_state_override is null)
     )
  then
    return new;
  end if;

  raise exception 'No autorizado a cambiar el estado del encargo (override)';
end;
$$;


--
--
-- Name: FUNCTION authorize_engagement_state_override(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.authorize_engagement_state_override() IS 'Guard del estado del encargo. Admin: control total. Gerente DEL encargo (has_permission(''engagement.update'') + manager_id = get_my_staff_id()): solo congelar/descongelar (null<->9) y solo si el estado derivado es Aprobado.';


--
--
-- Name: batch_upsert_worksheet_cells(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.batch_upsert_worksheet_cells(p_worksheet_id uuid, p_cells jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_engagement_id uuid;
begin
  select engagement_id into v_engagement_id
    from public.activity_worksheets
   where id = p_worksheet_id;

  if v_engagement_id is null then
    raise exception 'Worksheet not found: %', p_worksheet_id;
  end if;

  if not (public.is_admin() or public.is_engagement_team_member(v_engagement_id)) then
    raise exception 'Permission denied: not a team member of this engagement'
      using errcode = 'insufficient_privilege';
  end if;

  delete from public.activity_worksheet_cells where worksheet_id = p_worksheet_id;

  insert into public.activity_worksheet_cells (worksheet_id, category_id, activity_id, budget_hours)
  select
    p_worksheet_id,
    (elem->>'category_id')::uuid,
    (elem->>'activity_id')::uuid,
    (elem->>'budget_hours')::numeric
  from jsonb_array_elements(p_cells) as elem
  where (elem->>'budget_hours')::numeric > 0;
end;
$$;


--
--
-- Name: block_assignment_writes_on_terminal_engagement(); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0817-178: espejo, a nivel tabla, de engagement_accepts_assignment_writes() (0817-179). La RPC
-- save_engagement_assignments ya rechaza un encargo 6 Cancelado / 7 Finalizado con EAS_ENGAGEMENT_LOCKED, también
-- para el admin; la RLS de engagement_assignments no mira el estado, así que un INSERT/UPDATE directo por API la
-- evadía. Misma regla, sin bypass de admin. Excepciones: sin sesión (cron, service_role, seeds) y el DELETE del
-- admin (borrado en cascada de un encargo o limpieza explícita).
CREATE FUNCTION public.block_assignment_writes_on_terminal_engagement() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_ids uuid[];
  v_id  uuid;
BEGIN
  IF auth.uid() IS NULL
     OR (TG_OP = 'DELETE' AND public.current_role_key() IS NOT DISTINCT FROM 'admin') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_ids := v_ids || OLD.engagement_id; END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_ids := v_ids || NEW.engagement_id; END IF;

  FOREACH v_id IN ARRAY v_ids LOOP
    IF EXISTS (SELECT 1 FROM public.engagements e
                WHERE e.engagement_id = v_id AND e.engagement_state_override IN (6, 7)
                  FOR SHARE) THEN
      RAISE EXCEPTION 'EAS_ENGAGEMENT_LOCKED: el encargo está Cancelado o Finalizado; sus asignaciones son de solo lectura'
        USING ERRCODE = 'insufficient_privilege',
              DETAIL  = jsonb_build_object('engagement_id', v_id, 'table', TG_TABLE_NAME)::text;
    END IF;
  END LOOP;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
--
-- Name: block_finalized_engagement_edit(); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0817-178: un encargo 7 Finalizado es de solo lectura. BEFORE UPDATE OR DELETE de engagements, evaluado
-- sobre la fila VIEJA: entrar a 7 (NULL/4 -> 7, a mano o por recompute_engagement_finalization) sigue siendo
-- legal; una vez en 7, un no-admin no cambia ninguna columna (mismo diff que enforce_engagement_partner_approval,
-- sin updated_at) ni lo borra. Admin (role_key, no is_admin(): enum legacy) pasa, para editar y para reabrir
-- extendiendo end_date. Sin sesión (cron finalize-engagements, service_role, seeds) pasa.
-- El trigger se llama trg_engagements_finalized_lock para correr DESPUÉS de trg_authorize_engagement_state_override
-- (que conserva su mensaje para fechas y override) y ANTES de los que recalculan NEW (firma, recompute).
CREATE FUNCTION public.block_finalized_engagement_edit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NULL
     OR public.current_role_key() IS NOT DISTINCT FROM 'admin'
     OR OLD.engagement_state_override IS DISTINCT FROM 7 THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'DELETE'
     OR (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RAISE EXCEPTION 'ENGAGEMENT_FINALIZED_LOCKED: el encargo está Finalizado y es de solo lectura'
      USING ERRCODE = 'insufficient_privilege',
            DETAIL  = jsonb_build_object('engagement_id', OLD.engagement_id, 'table', TG_TABLE_NAME)::text;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: block_finalized_payment_plan_structure(); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0817-178: en un encargo 7 Finalizado se congela la ESTRUCTURA del plan de pagos, no la cobranza.
--   * wo_payment_plan: UPDATE y DELETE (TC, días, modo; borrarlo se llevaría las cuotas). El INSERT pasa: un plan
--     vacío no cambia nada y create_expense_reimbursement_row() lo crea para colgar los gastos facturados.
--   * wo_payment_installments, filas installment_type = 'fee': INSERT, DELETE y UPDATE de las columnas de
--     ESTRUCTURA: installment_number, percentage, amount, agreed_invoice_date, agreed_payment_date, plan_id,
--     wo_id, installment_type. Si se agrega una columna de estructura a la cuota, sumarla a esta lista.
--   * Libre: filas 'expense_reimbursement' (las crea y ajusta Contabilidad, Cobranzas Fase 7) y, en las 'fee', las
--     columnas de cobranza (status, current_*, collection_*, payment_date_actual, confirmation_*/confirmed_*,
--     currency, *_exchange_rate*): invoice_installment, collect_installment, set_installment_overdue,
--     reschedule_installment y record_installment_confirmation siguen funcionando.
-- Admin (role_key) y sin sesión pasan. Resuelve el encargo por wo_id (resolve_wo_engagement_id).
CREATE FUNCTION public.block_finalized_payment_plan_structure() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_wo_id   uuid;
  v_blocked boolean := false;
BEGIN
  IF auth.uid() IS NULL OR public.current_role_key() IS NOT DISTINCT FROM 'admin' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  v_wo_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.wo_id ELSE OLD.wo_id END;

  IF TG_TABLE_NAME = 'wo_payment_plan' THEN
    v_blocked := TG_OP = 'DELETE'
              OR (TG_OP = 'UPDATE'
                  AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at'));
  ELSIF TG_OP = 'INSERT' THEN
    v_blocked := NEW.installment_type = 'fee';
  ELSIF TG_OP = 'DELETE' THEN
    v_blocked := OLD.installment_type = 'fee';
  ELSE
    -- Una fila es de honorarios si lo es antes o después del cambio (cambiar el tipo también es estructura).
    v_blocked := (NEW.installment_type = 'fee' OR OLD.installment_type = 'fee')
             AND (   NEW.installment_number  IS DISTINCT FROM OLD.installment_number
                  OR NEW.percentage          IS DISTINCT FROM OLD.percentage
                  OR NEW.amount              IS DISTINCT FROM OLD.amount
                  OR NEW.agreed_invoice_date IS DISTINCT FROM OLD.agreed_invoice_date
                  OR NEW.agreed_payment_date IS DISTINCT FROM OLD.agreed_payment_date
                  OR NEW.plan_id             IS DISTINCT FROM OLD.plan_id
                  OR NEW.wo_id               IS DISTINCT FROM OLD.wo_id
                  OR NEW.installment_type    IS DISTINCT FROM OLD.installment_type);
  END IF;

  IF v_blocked AND (
       public.engagement_is_finalized(public.resolve_wo_engagement_id(v_wo_id))
       OR (TG_OP = 'UPDATE' AND NEW.wo_id IS DISTINCT FROM OLD.wo_id
           AND public.engagement_is_finalized(public.resolve_wo_engagement_id(NEW.wo_id)))) THEN
    RAISE EXCEPTION 'ENGAGEMENT_FINALIZED_LOCKED: el encargo está Finalizado; la estructura del plan de pagos es de solo lectura'
      USING ERRCODE = 'insufficient_privilege',
            DETAIL  = jsonb_build_object('wo_id', v_wo_id, 'table', TG_TABLE_NAME)::text;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
--
-- Name: block_writes_on_finalized_engagement(); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0817-178: trigger genérico de solo lectura para lo que cuelga de un encargo 7 Finalizado (OT, presupuesto,
-- staffing de la OT, matriz y celdas, aprobación de OT en fondos). TG_ARGV[0] dice cómo llegar al encargo, con los
-- mismos resolvers de las RESTRICTIVE administrativas (cero_05):
--   direct          -> columna engagement_id
--   by_wo           -> resolve_wo_engagement_id(wo_id)
--   by_worksheet    -> resolve_worksheet_engagement_id(worksheet_id)
--   by_wo_req_skill -> resolve_wo_req_skill_engagement_id(requirement_id)
-- En UPDATE evalúa la fila vieja Y la nueva (mover la FK no permite escapar). Cubre también las RPC SECURITY DEFINER
-- (save_wo_staffing, batch_upsert_worksheet_cells, approve_wo_risk, ...), que una política no alcanza. Admin
-- (role_key) y sin sesión pasan. Las horas (time_entries/timer_entries) NO llevan este trigger: rige 1028-217.
CREATE FUNCTION public.block_writes_on_finalized_engagement() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_rows jsonb[];
  v_row  jsonb;
  v_eng  uuid;
BEGIN
  IF auth.uid() IS NULL OR public.current_role_key() IS NOT DISTINCT FROM 'admin' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_ARGV[0] IS NULL OR TG_ARGV[0] NOT IN ('direct', 'by_wo', 'by_worksheet', 'by_wo_req_skill') THEN
    RAISE EXCEPTION 'block_writes_on_finalized_engagement: camino desconocido %', TG_ARGV[0];
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_rows := v_rows || to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_rows := v_rows || to_jsonb(NEW); END IF;

  FOREACH v_row IN ARRAY v_rows LOOP
    v_eng := CASE TG_ARGV[0]
               WHEN 'direct'          THEN (v_row ->> 'engagement_id')::uuid
               WHEN 'by_wo'           THEN public.resolve_wo_engagement_id((v_row ->> 'wo_id')::uuid)
               WHEN 'by_worksheet'    THEN public.resolve_worksheet_engagement_id((v_row ->> 'worksheet_id')::uuid)
               WHEN 'by_wo_req_skill' THEN public.resolve_wo_req_skill_engagement_id((v_row ->> 'requirement_id')::uuid)
             END;
    IF public.engagement_is_finalized(v_eng) THEN
      RAISE EXCEPTION 'ENGAGEMENT_FINALIZED_LOCKED: el encargo está Finalizado y es de solo lectura'
        USING ERRCODE = 'insufficient_privilege',
              DETAIL  = jsonb_build_object('engagement_id', v_eng, 'table', TG_TABLE_NAME)::text;
    END IF;
  END LOOP;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
--
-- Name: hours_approver_role_keys(); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §3): los 15 role_key que pueden ser "Aprobador de horas" (manager_id) de un encargo no-Cliente
-- (risk_partner se suma el 2026-11-16, decision del operador).
-- Única fuente en la base: la usan el guard de enforce_engagement_profile_scope, get_hours_approver_candidates() y la
-- regla de aprobación (is_eligible_hours_approver). Espejo de HOURS_APPROVER_ROLE_KEYS (src/lib/hoursApproverCandidates.ts).
CREATE FUNCTION public.hours_approver_role_keys() RETURNS text[]
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT ARRAY['partner', 'senior_partner', 'director', 'manager', 'senior', 'hr_manager', 'hr_analyst',
               'accounting_manager', 'risk_supervisor', 'risk_partner', 'secretariat_head', 'ita_manager', 'tax_manager',
               'ita_senior', 'tax_senior']::text[]
$$;


--
-- Name: is_eligible_hours_approver(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §6.3): ¿esta persona puede ejercer HOY de Aprobador de horas? Staff activo, no borrado, con cuenta
-- vinculada y un rol activo de la lista. Se evalúa al decidir, no solo al asignar: una asignación que dejó de ser válida
-- (baja, cambio de rol) no conserva el privilegio.
CREATE FUNCTION public.is_eligible_hours_approver(p_staff_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.staff s
      JOIN public.user_roles ur          ON ur.user_id  = s.auth_user_id
      JOIN public.authorization_roles ar ON ar.role_key = ur.role_key AND ar.is_active
     WHERE s.staff_id = p_staff_id
       AND s.is_active
       AND s.deleted_at IS NULL
       AND ur.role_key = ANY (public.hours_approver_role_keys())
  )
$$;


--
-- Name: is_hours_approver_of(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §6.3): regla única de quién decide las líneas de horas de un encargo (sin la excepción de admin, que
-- cada llamador resuelve antes):
--   · No-Cliente (funcion 0/2/3): SOLO el Aprobador de horas vigente (manager_id) y elegible. No exige el permiso global
--     timesheet_approval.approve. El Socio no decide horas por ser Socio (aprueba el encargo, no las horas).
--   · Cliente (1 o NULL): la regla de siempre, el permiso timesheet_approval.approve y ser Gerente o Socio asignado.
-- Ser Aprobador de un no-Cliente no abre nada de Cliente: la rama de Cliente sigue exigiendo el permiso.
-- Review de Codex (2026-11-12): en no-Cliente también se revalida al decidir que el Aprobador siga siendo de la sociedad
-- del encargo (el trigger de engagements lo exige solo al asignar; un cambio posterior de staff.society_id no lo dispara).
CREATE FUNCTION public.is_hours_approver_of(p_staff_id uuid, p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT p_staff_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.engagements e
     WHERE e.engagement_id = p_engagement_id
       AND CASE
             WHEN COALESCE(e.funcion, 1) <> 1 THEN
               e.manager_id = p_staff_id AND public.is_eligible_hours_approver(p_staff_id)
               -- 2026-11-16 (operador): el Aprobador puede ser de otra sociedad (Talento Humano y Riesgos aprueban encargos de
               -- ambas). Solo los roles con alcance por sociedad (Contabilidad) se limitan a la del encargo.
               AND NOT EXISTS (SELECT 1 FROM public.staff s JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
                                WHERE s.staff_id = p_staff_id AND public.is_society_scoped_role_key(ur.role_key)
                                  AND s.society_id IS DISTINCT FROM e.society_id)
             ELSE
               p_staff_id IN (e.manager_id, e.partner_id)
               AND EXISTS (SELECT 1
                             FROM public.staff s
                             JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
                             JOIN public.authorization_role_permissions rp ON rp.role_key = ur.role_key
                            WHERE s.staff_id = p_staff_id
                              AND rp.permission_key = 'timesheet_approval.approve')
           END
  )
$$;


--
-- Name: can_approve_timesheet(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_approve_timesheet(p_approver_auth_id uuid, p_period_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_approver_staff uuid;
  v_period record;
begin
  select staff_id into v_approver_staff from staff where auth_user_id = p_approver_auth_id;
  if v_approver_staff is null then
    return false;
  end if;

  -- admin aprueba cualquier periodo
  if exists (select 1 from user_roles where user_id = p_approver_auth_id and role_key = 'admin') then
    return true;
  end if;

  select tp.staff_id, tp.week_start_date into v_period
  from timesheet_periods tp where tp.period_id = p_period_id;
  if v_period is null then
    return false;
  end if;

  return exists (
    select 1 from get_timesheet_approvers(v_period.staff_id, v_period.week_start_date) g
    where g.approver_staff_id = v_approver_staff
  );
end;
$$;


--
--
-- Name: can_approve_timesheet_line(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_approve_timesheet_line(p_approver_auth_id uuid, p_period_id uuid, p_engagement_id uuid) RETURNS boolean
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

  -- 1110-220 plan_v5: Cliente = permiso de aprobar + Gerente o Socio asignado (como siempre); no-Cliente = el
  -- Aprobador de horas vigente, sin permiso global. Aprueba cualquier línea, incl. la propia (política vigente).
  return public.is_hours_approver_of(v_approver_staff, p_engagement_id);
end;
$$;


--
--
-- Name: can_approve_wo_risk(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_approve_wo_risk(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select
    public.is_admin()
    or (
      public.has_permission('work_order.risk.approve')
      and (
        -- department / firm -> cualquier encargo (igual que las olas de lectura).
        public.permission_scope('work_order.risk.approve') is distinct from 'assigned_engagements'
        -- assigned_engagements -> SOLO el SQR asignado del encargo.
        or public.get_my_staff_id() = (
          select e.sqr_id from public.engagements e
          where e.engagement_id = p_engagement_id
        )
      )
    );
$$;


--
--
-- Name: can_read_engagement_assignments(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_read_engagement_assignments(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT has_firmwide_assignment_visibility()
    OR (has_role(auth.uid(),'manager'::app_role) AND is_engagement_team_member(p_engagement_id))
    OR (has_role(auth.uid(),'senior'::app_role)  AND has_assignment_on_engagement(p_engagement_id))
$$;


--
--
-- Name: cascade_practice_abbreviation_rename(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cascade_practice_abbreviation_rename() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Only act when abbreviation actually changes between two non-null values.
  IF OLD.abbreviation IS DISTINCT FROM NEW.abbreviation
     AND OLD.abbreviation IS NOT NULL
     AND NEW.abbreviation IS NOT NULL THEN

    UPDATE public.activity_codes
       SET activity_code = NEW.abbreviation
                        || substring(activity_code FROM length(OLD.abbreviation) + 1)
     WHERE practica_id    = OLD.practica_id
       AND activity_code LIKE OLD.abbreviation || '-%';

  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: check_login_allowed(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_login_allowed(p_email text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_email   text := lower(trim(p_email));
  v_locked  timestamptz;
  v_remaining integer;
BEGIN
  SELECT locked_until INTO v_locked
  FROM public.auth_login_attempts
  WHERE email_normalized = v_email;

  IF v_locked IS NOT NULL AND v_locked > now() THEN
    v_remaining := GREATEST(0, EXTRACT(EPOCH FROM (v_locked - now()))::integer);
    RETURN jsonb_build_object(
      'allowed', false,
      'remaining_seconds', v_remaining
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'remaining_seconds', 0
  );
END;
$$;


--
--
-- Name: check_pending_hours_before_termination(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_pending_hours_before_termination(p_staff_id uuid, p_termination_date date) RETURNS jsonb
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


--
--
-- Name: can_log_administrative_engagement(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Administrativos por sociedad (2026-11-20): en un encargo no-Cliente (funcion 0/2/3) solo carga horas quien es de
-- su sociedad, lo creó, es su Gerente o Socio, o tiene una asignación no cancelada en él (cualquier fecha). admin,
-- hr_manager y hr_analyst (quienes crean administrativos) cargan en cualquiera. Los encargos de Cliente (funcion 1)
-- y el encargo de feriados (HOLIDAY_ENGAGEMENT_ID) quedan abiertos, como antes. La usan
-- list_loggable_engagements() (qué aparece en la Hoja, el Tracker y la Carga Manual) y el trigger
-- enforce_administrative_engagement_society() (el guardado). p_role_key es el rol del llamador: el INSERT de horas
-- solo admite staff_id propio salvo para admin, que no pasa por aquí.
CREATE FUNCTION public.can_log_administrative_engagement(p_engagement_id uuid, p_staff_id uuid, p_role_key text) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_funcion smallint;
  v_society uuid;
  v_created uuid;
  v_manager uuid;
  v_partner uuid;
BEGIN
  SELECT e.funcion, e.society_id, e.created_by_staff_id, e.manager_id, e.partner_id
    INTO v_funcion, v_society, v_created, v_manager, v_partner
    FROM public.engagements e
   WHERE e.engagement_id = p_engagement_id;
  IF NOT FOUND OR COALESCE(v_funcion, 1) = 1 OR v_society IS NULL THEN
    RETURN true;
  END IF;
  -- El encargo de feriados (HOLIDAY_ENGAGEMENT_ID) es uno solo para toda la firma: enforce_holiday_blocking() obliga a
  -- cargar ahí los feriados, así que lo usan las dos sociedades.
  IF EXISTS (SELECT 1 FROM public.global_settings g
              WHERE g.setting_key = 'HOLIDAY_ENGAGEMENT_ID' AND TRIM(g.setting_value) = p_engagement_id::text) THEN
    RETURN true;
  END IF;
  IF p_role_key IN ('admin', 'hr_manager', 'hr_analyst') THEN
    RETURN true;
  END IF;
  IF p_staff_id IS NULL THEN
    RETURN false;
  END IF;
  IF p_staff_id = v_created OR p_staff_id = v_manager OR p_staff_id = v_partner THEN
    RETURN true;
  END IF;
  IF EXISTS (SELECT 1 FROM public.staff s WHERE s.staff_id = p_staff_id AND s.society_id = v_society) THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.engagement_assignments a
     WHERE a.engagement_id = p_engagement_id
       AND a.staff_id = p_staff_id
       AND a.deleted_at IS NULL
       AND a.status <> 'CANCELLED'
  );
END;
$$;


--
-- Name: check_time_entry_engagement_dates(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_time_entry_engagement_dates() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_start date;
  v_end   date;
BEGIN
  SELECT e.start_date, e.end_date
  INTO v_start, v_end
  FROM engagements e
  WHERE e.engagement_id = NEW.engagement_id;

  IF v_start IS NOT NULL AND NEW.date_worked < v_start THEN
    RAISE EXCEPTION 'ENGAGEMENT_DATE_RANGE: date_worked % is before engagement start_date %',
      NEW.date_worked, v_start
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_end IS NOT NULL AND NEW.date_worked > v_end THEN
    RAISE EXCEPTION 'ENGAGEMENT_DATE_RANGE: date_worked % is after engagement end_date %',
      NEW.date_worked, v_end
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: check_wo_approved(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_wo_approved() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_wo_required boolean;
  v_override    smallint;
  v_end         date;
  v_funcion     smallint;
  v_partner_approval text;
  v_status text;
  v_start date;
  v_timer_date date;
BEGIN
  SELECT work_order_required, engagement_state_override, end_date, funcion, partner_approval_status, status, start_date
    INTO v_wo_required, v_override, v_end, v_funcion, v_partner_approval, v_status, v_start
  FROM engagements WHERE engagement_id = NEW.engagement_id;

  -- El nuevo control de timers se limita a no-Cliente sin OT; los demás conservan su flujo.
  IF TG_TABLE_NAME = 'timer_entries' AND (COALESCE(v_funcion, 1) = 1 OR v_wo_required) THEN
    RETURN NEW;
  END IF;
  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Cannot log time: engagement status does not allow logging';
  END IF;
  -- Tracker/manual timer: misma elegibilidad al crear o cambiar de encargo/fecha.
  -- Parar un timer existente sigue permitido; su exportación vuelve a validar time_entries.
  IF TG_TABLE_NAME = 'timer_entries' THEN
    v_timer_date := (NEW.started_at AT TIME ZONE 'America/La_Paz')::date;
    IF v_timer_date < v_start OR v_timer_date > v_end THEN
      RAISE EXCEPTION 'ENGAGEMENT_DATE_RANGE: timer outside engagement dates';
    END IF;
  END IF;
  -- Sin OT, el no-Cliente necesita la aprobación real del Socio sobre el encargo.
  -- Se evalúa ANTES de los overrides: 4/5 y Finalizado no sustituyen esa decisión.
  IF COALESCE(v_funcion, 1) <> 1 AND v_wo_required IS DISTINCT FROM true
     AND v_partner_approval IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Cannot log time: engagement partner approval does not allow logging';
  END IF;

  -- FEAT 0602-135: el override manual manda. Solo 4/5 permiten cargar; el resto bloquea.
  IF v_override IS NOT NULL THEN
    IF v_override IN (4, 5) THEN
      RETURN NEW;  -- override 4/5: aprobado manualmente, salta el chequeo de OT
    END IF;
    -- BUG 1028-217: Finalizado (7) admite horas dentro de su rango; check_time_entry_engagement_dates
    -- valida las fechas y el chequeo de OT de abajo exige que haya estado aprobado.
    IF v_override <> 7 OR v_end IS NULL THEN
      RAISE EXCEPTION 'Cannot log time: engagement state (override %) does not allow logging', v_override;
    END IF;
  END IF;

  -- Sin override (o Finalizado 7) → estado derivado de la OT.
  -- Non-WO-required engagements bypass the WO approval check
  IF v_wo_required IS DISTINCT FROM true THEN
    RETURN NEW;
  END IF;

  -- WO approval check. FEAT 0602-135: excluye OT con Riesgos rechazado — useRejectRisk deja
  -- approval_status='Approved' pero risk_status='Rejected', que la máquina trata como estado 8
  -- Rechazado (no cargable). Sin este filtro el gate permitiría horas en un encargo rechazado.
  IF NOT EXISTS (
    SELECT 1 FROM work_orders wo
    WHERE wo.engagement_id = NEW.engagement_id
    AND wo.approval_status = 'Approved'
    AND wo.risk_status IS DISTINCT FROM 'Rejected'
  ) THEN
    RAISE EXCEPTION 'Cannot log time: Work Order is not approved';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: copy_categories_between_practices(uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.copy_categories_between_practices(p_source_practice_id uuid, p_target_practice_id uuid, p_replace boolean DEFAULT false) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_src_active   boolean;
  v_src_allows   boolean;
  v_tgt_active   boolean;
  v_tgt_allows   boolean;
  v_target_count integer;
  v_referenced   integer;
  v_inserted     integer;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  IF p_source_practice_id = p_target_practice_id THEN
    RAISE EXCEPTION 'same_practice';
  END IF;

  SELECT is_active, allows_rates_activities
    INTO v_src_active, v_src_allows
    FROM public.practicas
   WHERE practica_id = p_source_practice_id;

  IF v_src_active IS NULL THEN
    RAISE EXCEPTION 'source_not_found';
  END IF;
  IF NOT v_src_active OR NOT v_src_allows THEN
    RAISE EXCEPTION 'source_invalid';
  END IF;

  SELECT is_active, allows_rates_activities
    INTO v_tgt_active, v_tgt_allows
    FROM public.practicas
   WHERE practica_id = p_target_practice_id
   FOR UPDATE;

  IF v_tgt_active IS NULL THEN
    RAISE EXCEPTION 'target_not_found';
  END IF;
  IF NOT v_tgt_active OR NOT v_tgt_allows THEN
    RAISE EXCEPTION 'target_invalid';
  END IF;

  SELECT COUNT(*) INTO v_target_count
    FROM public.categories
   WHERE practica_id = p_target_practice_id;

  IF v_target_count > 0 THEN
    IF NOT p_replace THEN
      RAISE EXCEPTION 'target_not_empty';
    END IF;

    SELECT COUNT(*) INTO v_referenced
      FROM public.categories c
     WHERE c.practica_id = p_target_practice_id
       AND (
         EXISTS (SELECT 1 FROM public.staff s WHERE s.category_id = c.category_id)
         OR EXISTS (SELECT 1 FROM public.wo_budget_lines b WHERE b.category_id = c.category_id)
         OR EXISTS (SELECT 1 FROM public.activity_worksheet_cells w WHERE w.category_id = c.category_id)
         OR EXISTS (SELECT 1 FROM public.activity_codes a WHERE a.default_category_id = c.category_id)
         OR EXISTS (SELECT 1 FROM public.wo_staffing_requirements r WHERE r.category_id = c.category_id)
         OR EXISTS (SELECT 1 FROM public.engagement_assignments ea WHERE ea.category_id = c.category_id)
       );

    IF v_referenced > 0 THEN
      RAISE EXCEPTION 'target_referenced';
    END IF;

    DELETE FROM public.categories WHERE practica_id = p_target_practice_id;
  END IF;

  INSERT INTO public.categories (
    practica_id, category_name, display_order,
    rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd,
    can_approve_wo, can_approve_timesheets, default_app_role
  )
  SELECT p_target_practice_id,
         src.category_name,
         row_number() OVER (ORDER BY src.display_order, src.category_name),
         src.rate_high_bob, src.rate_low_bob, src.rate_high_usd, src.rate_low_usd,
         src.can_approve_wo, src.can_approve_timesheets, src.default_app_role
    FROM public.categories src
   WHERE src.practica_id = p_source_practice_id;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    category_id uuid DEFAULT gen_random_uuid() NOT NULL,
    category_name character varying(50) NOT NULL,
    rate_high_bob numeric(10,2) DEFAULT 0 NOT NULL,
    rate_low_bob numeric(10,2) DEFAULT 0 NOT NULL,
    rate_high_usd numeric(10,2) DEFAULT 0 NOT NULL,
    rate_low_usd numeric(10,2) DEFAULT 0 NOT NULL,
    display_order integer,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    can_approve_wo boolean DEFAULT false,
    can_approve_timesheets boolean DEFAULT false,
    default_app_role public.app_role,
    practica_id uuid NOT NULL,
    -- BUG 0820-182 (ETL fase 1, plan_v2.md §3): rol del catálogo authorization_roles que la
    -- categoría SUGIERE al vincular un usuario. Nace aquí para que forme parte de la estructura
    -- inicial; el check "no admin" va en cero_03 y la FK en cero_04. cero_11 no asigna valores
    -- (authorization_roles todavía está vacía): las 61 sugerencias se completan al final de cero_13.
    default_role_key text,
    CONSTRAINT categories_display_order_positive CHECK ((display_order >= 1))
);


--
--
-- Name: create_category_for_practice(uuid, text, integer, numeric, numeric, numeric, numeric, boolean, boolean, public.app_role); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_category_for_practice(p_practice_id uuid, p_category_name text, p_display_order integer DEFAULT NULL::integer, p_rate_high_bob numeric DEFAULT 0, p_rate_low_bob numeric DEFAULT 0, p_rate_high_usd numeric DEFAULT 0, p_rate_low_usd numeric DEFAULT 0, p_can_approve_wo boolean DEFAULT false, p_can_approve_timesheets boolean DEFAULT false, p_default_app_role public.app_role DEFAULT NULL::public.app_role) RETURNS public.categories
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_active     boolean;
  v_allows     boolean;
  v_max        integer;
  v_position   integer;
  v_row        public.categories;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  -- Lock the practice row to serialize concurrent inserts for the same practice.
  SELECT is_active, allows_rates_activities
    INTO v_active, v_allows
    FROM public.practicas
   WHERE practica_id = p_practice_id
   FOR UPDATE;

  IF v_active IS NULL THEN
    RAISE EXCEPTION 'Practice not found';
  END IF;
  IF NOT v_active THEN
    RAISE EXCEPTION 'Practice is inactive';
  END IF;
  IF NOT v_allows THEN
    RAISE EXCEPTION 'Practice does not allow rates/categories';
  END IF;

  SELECT COALESCE(MAX(display_order), 0) INTO v_max
    FROM public.categories
   WHERE practica_id = p_practice_id;

  -- Null / out-of-range → append; otherwise clamp to [1, max+1] (gap-free).
  IF p_display_order IS NULL OR p_display_order > v_max + 1 THEN
    v_position := v_max + 1;
  ELSIF p_display_order < 1 THEN
    v_position := 1;
  ELSE
    v_position := p_display_order;
  END IF;

  -- Shift existing siblings from the target position onward.
  UPDATE public.categories
     SET display_order = display_order + 1
   WHERE practica_id = p_practice_id
     AND display_order >= v_position;

  INSERT INTO public.categories (
    practica_id, category_name, display_order,
    rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd,
    can_approve_wo, can_approve_timesheets, default_app_role
  ) VALUES (
    p_practice_id, p_category_name, v_position,
    p_rate_high_bob, p_rate_low_bob, p_rate_high_usd, p_rate_low_usd,
    p_can_approve_wo, p_can_approve_timesheets, p_default_app_role
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;


--
--
-- Name: engagements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.engagements (
    engagement_id uuid DEFAULT gen_random_uuid() NOT NULL,
    client_id uuid NOT NULL,
    engagement_name character varying(255) NOT NULL,
    engagement_code character varying(50),
    partner_id uuid,
    manager_id uuid,
    start_date date,
    end_date date,
    status character varying(20) DEFAULT 'active'::character varying,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    work_order_required boolean DEFAULT true NOT NULL,
    activity_required boolean DEFAULT true NOT NULL,
    is_internal boolean DEFAULT false NOT NULL,
    approval_required boolean DEFAULT true NOT NULL,
    oficina smallint,
    practica smallint,
    anio_fiscal integer,
    funcion smallint,
    sqr_id uuid,
    encargado_id uuid,
    specialist_it_id uuid,
    specialist_tax_id uuid,
    fecha_cierre date NOT NULL,
    anio_fiscal_override boolean DEFAULT false NOT NULL,
    contract_file_path text,
    taxonomy_id uuid,
    engagement_state_override smallint,
    -- 2026-12-22 (Cobranzas): fecha del contrato con el cliente. Solo encargos Cliente (funcion 1);
    -- obligatoria al crear si se sube el contrato. NULL en los encargos anteriores y en los administrativos.
    contract_date date,
    created_by_staff_id uuid,
    society_id uuid,
    partner_approval_status text,
    partner_approval_decided_by uuid,
    partner_approval_decided_at timestamp with time zone,
    partner_approval_reason text,
    -- Aprobación ya existente en legacy, importada por el propietario del ETL. No es una firma en EMS.
    -- 18/11/2026: vale para toda función NO Cliente (0 Administrativa, 2 Capacitación, 3 Calidad), no solo la 0: las
    -- administrativas de Training (función 2) también llegan aprobadas del legacy. La 1 (Cliente) nunca la importa.
    partner_approval_legacy_source text,
    CONSTRAINT chk_engagements_legacy_approval CHECK (partner_approval_legacy_source IS NULL OR
      (partner_approval_status IS NOT DISTINCT FROM 'approved' AND COALESCE(funcion, -1) = ANY (ARRAY[0, 2, 3]) AND work_order_required IS FALSE
       AND partner_approval_decided_by IS NULL AND partner_approval_decided_at IS NULL
       AND partner_approval_reason IS NULL AND partner_approval_legacy_source ~ '^legacy:[A-Za-z0-9_]+:[0-9]{4}\.[0-9]+\.[0-9]+$')),
    CONSTRAINT chk_engagements_partner_approval_status CHECK (((partner_approval_status IS NULL) OR (partner_approval_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))),
    CONSTRAINT chk_engagements_funcion CHECK ((funcion = ANY (ARRAY[0, 1, 2, 3]))),
    CONSTRAINT chk_engagements_oficina CHECK ((oficina = ANY (ARRAY[0, 1, 2]))),
    CONSTRAINT chk_engagements_practica CHECK (((practica >= 0) AND (practica <= 9))),
    CONSTRAINT engagements_state_override_check CHECK (((engagement_state_override IS NULL) OR ((engagement_state_override >= 1) AND (engagement_state_override <= 9)))),
    CONSTRAINT engagements_status_check CHECK (status IN ('active', 'pending', 'completed', 'cancelled'))
);


--
--
-- Name: COLUMN engagements.engagement_state_override; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.engagements.partner_approval_status IS '1110-220 (plan_v5): aprobación del Socio de un encargo no-Cliente SIN OT (pending/approved/rejected); NULL en Cliente o con OT (ahí firma la OT). La escriben solo decide_/resubmit_engagement_partner_approval (trigger trg_engagements_partner_approval). Sin OT un no-Cliente no carga horas; la firma decide su estado y el candado de edición.';


COMMENT ON COLUMN public.engagements.engagement_state_override IS 'FEAT 0602-135: override manual del estado del encargo (1..9). NULL = derivado de la OT. 6 Cancelado / 7 Finalizado / 9 Congelado son terminales; 7 lo escribe el cron finalize-engagements.';


--
--
-- Name: COLUMN engagements.created_by_staff_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.engagements.created_by_staff_id IS 'Staff que creó el encargo. La puebla un trigger desde get_my_staff_id(); no la envía el cliente HTTP. Da a su autor lectura y edición aunque no figure entre los 4 campos de asignación. NULL en las filas previas a esta migración.';


--
--
-- Name: create_engagement_with_code(text, uuid, uuid, uuid, date, date, text, smallint, smallint, smallint, integer, boolean, boolean, boolean, boolean, date, boolean, uuid, uuid, uuid, uuid, uuid, text, uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_engagement_with_code(p_engagement_name text, p_client_id uuid, p_partner_id uuid, p_manager_id uuid, p_start_date date, p_end_date date, p_status text, p_oficina smallint, p_practica smallint, p_funcion smallint, p_anio_fiscal integer, p_work_order_required boolean, p_activity_required boolean, p_is_internal boolean, p_approval_required boolean, p_fecha_cierre date, p_anio_fiscal_override boolean, p_society_id uuid, p_sqr_id uuid DEFAULT NULL::uuid, p_encargado_id uuid DEFAULT NULL::uuid, p_specialist_it_id uuid DEFAULT NULL::uuid, p_specialist_tax_id uuid DEFAULT NULL::uuid, p_contract_file_path text DEFAULT NULL::text, p_taxonomy_id uuid DEFAULT NULL::uuid, p_contract_date date DEFAULT NULL::date) RETURNS public.engagements
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_correlativo integer;
  v_code        text;
  v_engagement  public.engagements;
  v_date_begin  date;
  v_date_end    date;
  v_tipo        text;
  v_derived_fy  integer;
BEGIN
  IF p_oficina IS NULL OR p_oficina NOT IN (0, 1, 2) THEN
    RAISE EXCEPTION 'Oficina inválida: %', p_oficina;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.practicas WHERE code = p_practica AND is_active) THEN
    RAISE EXCEPTION 'Práctica inválida: %', p_practica;
  END IF;

  IF p_funcion IS NULL OR p_funcion NOT IN (0, 1, 2, 3) THEN
    RAISE EXCEPTION 'Función inválida: %', p_funcion;
  END IF;

  IF p_anio_fiscal IS NULL OR p_anio_fiscal < 2020 OR p_anio_fiscal > 2100 THEN
    RAISE EXCEPTION 'Año fiscal inválido: %', p_anio_fiscal;
  END IF;

  IF p_fecha_cierre IS NULL THEN
    RAISE EXCEPTION 'Fecha de cierre requerida';
  END IF;

  -- FEAT 0714-155: sociedad interna del encargo — obligatoria y debe estar activa.
  IF p_society_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.society WHERE society_id = p_society_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Sociedad inválida o inactiva: %', p_society_id;
  END IF;

  -- 2026-12-22 (Cobranzas): un encargo Cliente con contrato lleva su fecha. Los administrativos (funcion
  -- 0/2/3) siguen igual y no la guardan. El admin queda exento: la ETL crea encargos con contrato y sin fecha.
  IF p_funcion = 1 AND NOT COALESCE(p_is_internal, false) AND p_contract_file_path IS NOT NULL
     AND p_contract_date IS NULL AND public.current_role_key() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'CONTRACT_DATE_REQUIRED: indique la fecha del contrato';
  END IF;

  -- Servicio is optional, but if provided it must reference an active row.
  IF p_taxonomy_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.servicios WHERE taxonomy_id = p_taxonomy_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Servicio inválido o inactivo: %', p_taxonomy_id;
  END IF;

  -- Mirrors getFiscalYearForDate (src/lib/fiscalCalculations.ts): fiscal year runs Oct 1 -> Sep 30,
  -- named by the ending year.
  v_derived_fy := CASE
    WHEN EXTRACT(MONTH FROM p_fecha_cierre) >= 10 THEN EXTRACT(YEAR FROM p_fecha_cierre)::integer + 1
    ELSE EXTRACT(YEAR FROM p_fecha_cierre)::integer
  END;

  IF p_anio_fiscal_override THEN
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'FORBIDDEN: el override manual del año fiscal requiere rol administrador'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF p_anio_fiscal IS DISTINCT FROM v_derived_fy THEN
    RAISE EXCEPTION 'Año fiscal % no coincide con el derivado de la fecha de cierre % (esperado %)',
      p_anio_fiscal, p_fecha_cierre, v_derived_fy;
  END IF;

  v_date_begin := ((p_anio_fiscal - 1)::text || '-10-01')::date;
  v_date_end   := (p_anio_fiscal::text        || '-09-30')::date;

  v_tipo := CASE p_funcion
    WHEN 0 THEN 'administrativa'
    WHEN 1 THEN 'cliente'
    WHEN 2 THEN 'capacitacion'
    WHEN 3 THEN 'calidad'
  END;

  INSERT INTO public.parametro (nombre, periodo, date_begin, date_end, valor, descripcion, tipo)
  VALUES (
    'Correlativo OT',
    p_anio_fiscal,
    v_date_begin,
    v_date_end,
    1,
    'Correlativo encargos FY ' || p_anio_fiscal::text || ' - ' || v_tipo,
    v_tipo
  )
  ON CONFLICT (nombre, periodo, tipo) DO NOTHING;

  UPDATE public.parametro
    SET valor = valor + 1
  WHERE nombre  = 'Correlativo OT'
    AND periodo = p_anio_fiscal
    AND tipo    = v_tipo
  RETURNING valor - 1 INTO v_correlativo;

  IF v_correlativo IS NULL THEN
    RAISE EXCEPTION 'No se pudo obtener el correlativo para FY % tipo %', p_anio_fiscal, v_tipo;
  END IF;

  v_code := p_anio_fiscal::text
    || '.' || p_oficina::text || p_practica::text || p_funcion::text
    || '.' || LPAD(v_correlativo::text, 3, '0');

  INSERT INTO public.engagements (
    engagement_name, engagement_code, client_id, partner_id, manager_id,
    start_date, end_date, status, oficina, practica, funcion, anio_fiscal,
    work_order_required, activity_required, is_internal, approval_required,
    sqr_id, encargado_id, specialist_it_id, specialist_tax_id,
    fecha_cierre, anio_fiscal_override, contract_file_path, taxonomy_id, society_id, contract_date
  ) VALUES (
    p_engagement_name, v_code, p_client_id, p_partner_id, p_manager_id,
    p_start_date, p_end_date, p_status, p_oficina, p_practica, p_funcion, p_anio_fiscal,
    p_work_order_required, p_activity_required, p_is_internal, p_approval_required,
    p_sqr_id, p_encargado_id, p_specialist_it_id, p_specialist_tax_id,
    p_fecha_cierre, p_anio_fiscal_override, p_contract_file_path, p_taxonomy_id, p_society_id,
    CASE WHEN p_funcion = 1 THEN p_contract_date END
  ) RETURNING * INTO v_engagement;

  RETURN v_engagement;
END;
$$;


--
--
-- Name: activity_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activity_codes (
    activity_id uuid DEFAULT gen_random_uuid() NOT NULL,
    activity_code character varying(10) NOT NULL,
    description character varying(100) NOT NULL,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    default_category_id uuid,
    practica_id uuid,
    entity_type text DEFAULT 'A'::text NOT NULL,
    is_system boolean DEFAULT false NOT NULL,
    -- BUG 1113-235: especialidad de la actividad en encargos de Auditoría. 'ita' = solo especialistas
    -- ITA (ita_*), 'tax' = solo especialistas Tax (tax_*), NULL = general (el resto de los roles).
    -- Marca estable por activity_id: los códigos {ABREV}-A{n} se renumeran al reordenar/desactivar.
    specialty text,
    CONSTRAINT activity_codes_entity_type_check CHECK ((entity_type = 'A'::text)),
    CONSTRAINT activity_codes_specialty_check CHECK (((specialty IS NULL) OR (specialty = ANY (ARRAY['ita'::text, 'tax'::text])))),
    -- Cambio deliberado de consolidación (informe §5, plan §2.2.1): reemplaza el
    -- `practica_id NOT NULL` del baseline. `is_system` identifica actividades de
    -- sistema (p.ej. ADM) que no cuelgan de ninguna práctica; todo lo demás debe
    -- seguir teniendo practica_id. Ver docs/migraciones/DIFF-INTENCIONAL-consolidacion.md.
    CONSTRAINT activity_codes_practica_id_or_system CHECK ((is_system OR (practica_id IS NOT NULL)))
);


--
--
-- Name: create_practice_activity(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_practice_activity(p_practice_id uuid, p_description text, p_entity_type text DEFAULT 'A'::text) RETURNS public.activity_codes
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
  v_abbrev       text;
  v_max_ordinal  integer;
  v_code         text;
  v_row          public.activity_codes;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  IF p_entity_type NOT IN ('A') THEN
    RAISE EXCEPTION 'Invalid entity_type: %', p_entity_type;
  END IF;

  -- Lock practice row to prevent concurrent inserts for the same practice.
  SELECT abbreviation INTO v_abbrev
    FROM public.practicas
   WHERE practica_id = p_practice_id AND is_active = true
   FOR UPDATE;

  IF v_abbrev IS NULL THEN
    RAISE EXCEPTION 'Practice not found, inactive, or has no abbreviation';
  END IF;

  -- Highest existing ordinal among active, ordinal-scheme activities for
  -- this (practice, entity_type) pair. System activities (is_system=true,
  -- e.g. ADM) never have a practica_id, so they can never match p_practice_id
  -- here regardless of code shape. Using MAX (not COUNT) also survives any
  -- gap left by an environment where a real activity was already created
  -- under an unfiltered count before this guard existed — the next code
  -- always beats the highest one on record, so it can never collide.
  SELECT COALESCE(MAX(substring(activity_code FROM '[0-9]+$')::int), 0) INTO v_max_ordinal
    FROM public.activity_codes
   WHERE practica_id  = p_practice_id
     AND entity_type = p_entity_type
     AND is_active   = true
     AND is_system   = false
     AND activity_code ~ ('^' || v_abbrev || '-' || p_entity_type || '[0-9]+$');

  -- No hard cap: 1–9 is a UI recommendation only.
  v_code := v_abbrev || '-' || p_entity_type || (v_max_ordinal + 1)::text;

  INSERT INTO public.activity_codes (activity_code, description, is_active, practica_id, entity_type)
  VALUES (v_code, p_description, true, p_practice_id, p_entity_type)
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$_$;


--
--
-- Name: current_role_key(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.current_role_key() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select role_key from public.user_roles where user_id = auth.uid() limit 1;
$$;


--
--
-- Name: is_collections_role(); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 1 (decision del operador 2026-10-15, Q14/Q58): "Contabilidad" en el
-- modulo de cobranzas son DOS roles con exactamente los mismos permisos sobre el plan de
-- pagos -- accounting_manager (Gerente de Contabilidad) y collections_analyst (Analista de
-- Cobranzas). accounting_analyst (Analista de Contabilidad) queda FUERA: solo trabaja
-- solicitudes de fondos. Antes de esta fase el unico rol contemplado era
-- collections_analyst, repetido como literal en 3 chequeos del trigger de cuotas y en la
-- policy de UPDATE (20260910090000_0722-156b_fixed_mode_rate_guard.sql) -- este helper
-- centraliza la lista para que agregar o quitar un rol sea un solo cambio.
CREATE FUNCTION public.is_collections_role() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select coalesce(public.current_role_key() in ('accounting_manager', 'collections_analyst'), false);
$$;


--
-- Name: is_society_scoped_role(); Type: FUNCTION; Schema: public; Owner: -
--

-- Alcance por sociedad (decision del operador 2026-10-28, plan en
-- docs/plan-alcance-sociedad-contabilidad-cobranzas-v1.md): Gerente de Contabilidad, Analista de
-- Contabilidad y Analista de Cobranzas solo ven y operan encargos/OT de SU sociedad. Su
-- engagement.read/work_order.read/client.read tiene alcance 'department', que las politicas leen como
-- firma completa; el corte se aplica encima con politicas AS RESTRICTIVE (d1) y en las RPC DEFINER.
-- Lista unica de roles, mismo patron que is_collections_role() (que NO cambia: accounting_analyst sigue
-- fuera de Cobranzas). Admin, socios y el resto de roles no estan sujetos a este limite.
CREATE FUNCTION public.is_society_scoped_role() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select public.is_society_scoped_role_key(public.current_role_key());
$$;


--
-- Name: is_society_scoped_role_key(text); Type: FUNCTION; Schema: public; Owner: -
--

-- La lista unica de roles con alcance por sociedad, por role_key. La usan is_society_scoped_role() (el
-- llamador) y las notificaciones, que deciden por el rol de OTRO (el destinatario, a veces desde un cron sin sesion).
CREATE FUNCTION public.is_society_scoped_role_key(p_role_key text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  select coalesce(p_role_key in ('accounting_manager', 'accounting_analyst', 'collections_analyst'), false);
$$;


--
-- Name: staff_society_scope(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Sociedad que limita a un staff dado: la suya si su rol tiene alcance por sociedad, NULL si no tiene limite.
-- Para notificaciones y contadores calculados por destinatario (no por el llamador).
CREATE FUNCTION public.staff_society_scope(p_staff_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT s.society_id
    FROM public.staff s
    JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
   WHERE s.staff_id = p_staff_id
     AND public.is_society_scoped_role_key(ur.role_key)
   LIMIT 1
$$;


--
-- Name: wo_society_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.wo_society_id(p_wo_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT e.society_id
    FROM public.work_orders wo
    JOIN public.engagements e ON e.engagement_id = wo.engagement_id
   WHERE wo.wo_id = p_wo_id
$$;


--
-- Name: fund_request_society_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Sociedad de una solicitud de fondos: la de sus OT si todas son de UNA misma sociedad; NULL si es mixta o no
-- tiene OT (entonces ningun rol con alcance por sociedad la recibe, igual que en la RLS).
CREATE FUNCTION public.fund_request_society_id(p_fund_request_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT CASE WHEN count(DISTINCT e.society_id) = 1 AND bool_and(e.society_id IS NOT NULL)
              THEN (array_agg(e.society_id))[1] END
    FROM public.fund_request_work_orders frwo
    JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
    JOIN public.engagements e ON e.engagement_id = wo.engagement_id
   WHERE frwo.fund_request_id = p_fund_request_id
$$;


--
-- Name: my_society_id(); Type: FUNCTION; Schema: public; Owner: -
--

-- Sociedad del llamador (staff.society_id, NOT NULL). Sin ficha devuelve NULL, y NULL nunca iguala a
-- ninguna sociedad: un rol con alcance por sociedad sin ficha no ve nada por estas vias.
CREATE FUNCTION public.my_society_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT s.society_id FROM public.staff s WHERE s.staff_id = public.get_my_staff_id()
$$;


--
-- Alcance por sociedad: conjuntos de lo que pertenece a MI sociedad (2026-10-28).
--

-- Solo devuelven filas a los roles con alcance por sociedad (is_society_scoped_role()); para el resto salen
-- vacios, asi no enumeran ids de una sociedad a quien no los veia. Las politicas RESTRICTIVE "society scope"
-- (d1, seccion 3), clients_directory (B3c) y my_visible_engagement_ids (B4) los usan detras de
-- `NOT is_society_scoped_role() OR ...`, de modo que para los demas roles nunca se consultan.

--
-- Name: my_society_engagement_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_society_engagement_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT e.engagement_id FROM public.engagements e
   WHERE (SELECT public.is_society_scoped_role()) AND e.society_id = (SELECT public.my_society_id())
$$;

--
-- Name: my_society_wo_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_society_wo_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT wo.wo_id FROM public.work_orders wo WHERE wo.engagement_id IN (SELECT public.my_society_engagement_ids())
$$;

--
-- Name: my_society_client_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_society_client_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- 2026-12-16 (decisión del operador): los clientes son de toda la firma. Contabilidad y Cobranzas los ven y activan
  -- todos; la sociedad sigue limitando sus encargos, OT, cuotas y fondos (my_society_engagement_ids y derivados).
  -- Se conserva la función porque es el único punto que consultan las políticas, la vista y las RPC de clientes.
  -- Sin ficha (my_society_id() NULL) no se ve nada.
  SELECT c.client_id FROM public.clients c
   WHERE (SELECT public.is_society_scoped_role()) AND (SELECT public.my_society_id()) IS NOT NULL
$$;

--
-- Name: my_society_installment_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_society_installment_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT i.installment_id FROM public.wo_payment_installments i WHERE i.wo_id IN (SELECT public.my_society_wo_ids())
$$;

--
-- Name: my_society_note_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_society_note_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT n.note_id FROM public.wo_installment_notes n WHERE n.wo_id IN (SELECT public.my_society_wo_ids())
$$;

--
-- Name: my_foreign_fund_request_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_foreign_fund_request_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- Solicitudes con AL MENOS UNA OT de otra sociedad. Se expresa por exclusion (NOT IN) y no como "solicitudes de mi sociedad" por
  -- dos motivos: una solicitud mixta nunca se muestra a medias (basta una OT ajena para excluirla entera) y el WITH CHECK de un INSERT
  -- nuevo (borrador aun sin OT, que no existe en la foto de esta funcion) pasa sin tener que estar en un conjunto.
  SELECT DISTINCT frwo.fund_request_id
    FROM public.fund_request_work_orders frwo
    JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
    JOIN public.engagements e ON e.engagement_id = wo.engagement_id
   WHERE (SELECT public.is_society_scoped_role())
     AND e.society_id IS DISTINCT FROM (SELECT public.my_society_id())
$$;


--
-- Name: wo_in_my_society_scope(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Guarda por OT para las RPC SECURITY DEFINER, que no pasan por las politicas RESTRICTIVE.
-- true para quien no tiene alcance por sociedad (no cambia nada para el resto de roles); para los
-- roles con alcance, true solo si la OT existe y su encargo es de mi sociedad.
CREATE FUNCTION public.wo_in_my_society_scope(p_wo_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT NOT public.is_society_scoped_role()
      OR EXISTS (SELECT 1
                   FROM public.work_orders wo
                   JOIN public.engagements e ON e.engagement_id = wo.engagement_id
                  WHERE wo.wo_id = p_wo_id
                    AND e.society_id = public.my_society_id());
$$;


--
-- Name: assert_wo_society_scope(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- La version que corta: SQLSTATE 42501 con un prefijo estable que la pantalla reconoce.
CREATE FUNCTION public.assert_wo_society_scope(p_wo_id uuid) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.wo_in_my_society_scope(p_wo_id) THEN
    RAISE EXCEPTION 'SOCIETY_SCOPE_FORBIDDEN: la orden de trabajo no pertenece a su sociedad'
      USING ERRCODE = '42501';
  END IF;
END;
$$;


--
-- Name: assert_fund_request_society_scope(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Guarda por solicitud de fondos para las RPC contables. Para Contabilidad la solicitud se juzga ENTERA:
-- tiene que tener al menos una OT y todas de su sociedad. Una mixta no se opera (nunca un desembolso global
-- porque una sola OT coincide). No-op para quien no tiene alcance por sociedad.
CREATE FUNCTION public.assert_fund_request_society_scope(p_fund_request_id uuid) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.is_society_scoped_role() THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.fund_request_work_orders frwo WHERE frwo.fund_request_id = p_fund_request_id)
     OR EXISTS (SELECT 1
                  FROM public.fund_request_work_orders frwo
                  JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
                  JOIN public.engagements e ON e.engagement_id = wo.engagement_id
                 WHERE frwo.fund_request_id = p_fund_request_id
                   AND e.society_id IS DISTINCT FROM public.my_society_id()) THEN
    RAISE EXCEPTION 'SOCIETY_SCOPE_FORBIDDEN: la solicitud de fondos no pertenece a su sociedad'
      USING ERRCODE = '42501';
  END IF;
END;
$$;


--
-- Name: fund_request_assert_requester_society(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Regla de armado de solicitudes (decision del operador 2026-10-28, aplica a TODOS los empleados): una
-- solicitud solo lleva OT de la sociedad de su SOLICITANTE (si soy de Pelaez, solo pido fondos contra OT de
-- encargos de Pelaez). p_wo_id NULL revisa todas las OT de la solicitud; con valor, solo esa (la fila que se
-- esta insertando todavia no existe). Sin excepcion para admin ni para las RPC DEFINER.
CREATE FUNCTION public.fund_request_assert_requester_society(p_fund_request_id uuid, p_wo_id uuid) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_society uuid;
BEGIN
  SELECT s.society_id INTO v_society
    FROM public.fund_requests fr
    JOIN public.staff s ON s.staff_id = fr.requester_staff_id
   WHERE fr.fund_request_id = p_fund_request_id;

  IF EXISTS (SELECT 1
               FROM public.work_orders wo
               JOIN public.engagements e ON e.engagement_id = wo.engagement_id
              WHERE (p_wo_id IS NOT NULL AND wo.wo_id = p_wo_id
                     OR p_wo_id IS NULL AND wo.wo_id IN (SELECT frwo.wo_id FROM public.fund_request_work_orders frwo
                                                          WHERE frwo.fund_request_id = p_fund_request_id))
                AND e.society_id IS DISTINCT FROM v_society) THEN
    RAISE EXCEPTION 'FUND_REQUEST_SOCIETY_MISMATCH: solo se pueden pedir fondos contra ordenes de trabajo de la sociedad del solicitante'
      USING ERRCODE = '42501';
  END IF;
END;
$$;


--
-- Name: fr_wo_enforce_requester_society(); Type: FUNCTION; Schema: public; Owner: -
--

-- Trigger de fund_request_work_orders: cubre el alta, el cambio de OT y el cambio de solicitud padre.
CREATE FUNCTION public.fr_wo_enforce_requester_society() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  PERFORM public.fund_request_assert_requester_society(NEW.fund_request_id, NEW.wo_id);
  RETURN NEW;
END;
$$;


--
-- Name: can_request_funds_for_engagement(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0923-202 (decisiones del operador 2026-10-30): quien puede pedir fondos contra las OT de un encargo.
-- Encargo de CLIENTE (funcion 1 o NULL): solo el equipo (las 6 posiciones) o quien tenga una asignacion en
-- engagement_assignments no borrada y no CANCELLED, sin importar fechas (PROPOSED cuenta: la tarjeta de
-- Asignaciones del encargo las crea asi y es por donde se asigna a los asistentes). Encargo ADMINISTRATIVO
-- (funcion 0/2/3): cualquiera, como antes. El admin, siempre. Juzga a un staff arbitrario (el SOLICITANTE, no el
-- llamador), por eso su EXECUTE esta revocado: solo la usan objetos SECURITY DEFINER. La regla de sociedad va
-- aparte (fund_request_assert_requester_society) y se suma a esta.
CREATE FUNCTION public.can_request_funds_for_engagement(p_staff_id uuid, p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT p_staff_id IS NOT NULL AND p_engagement_id IS NOT NULL AND (
    EXISTS (SELECT 1
              FROM public.staff s
              JOIN public.user_roles ur ON ur.user_id = s.auth_user_id AND ur.role = 'admin'
             WHERE s.staff_id = p_staff_id)
    OR EXISTS (SELECT 1
                 FROM public.engagements e
                WHERE e.engagement_id = p_engagement_id
                  AND (COALESCE(e.funcion, 1) <> 1
                       OR p_staff_id IN (e.manager_id, e.partner_id, e.sqr_id,
                                         e.encargado_id, e.specialist_it_id, e.specialist_tax_id)))
    OR EXISTS (SELECT 1
                 FROM public.engagement_assignments ea
                WHERE ea.engagement_id = p_engagement_id
                  AND ea.staff_id = p_staff_id
                  AND ea.deleted_at IS NULL
                  AND ea.status <> 'CANCELLED')
  )
$$;


--
-- Name: can_request_funds_for_current_staff(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0923-202: can_request_funds_for_engagement() para el usuario actual, que es lo que filtra
-- fund_request_selectable_work_orders. Una vista con security_invoker=false verifica el EXECUTE de sus funciones
-- contra quien consulta, no contra el dueno: la vista no puede llamar al helper de dos argumentos (revocado para
-- que nadie sondee la elegibilidad de terceros). Este envoltorio no acepta un staff ajeno, asi que si se concede.
CREATE FUNCTION public.can_request_funds_for_current_staff(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT public.can_request_funds_for_engagement(public.get_my_staff_id(), p_engagement_id)
$$;


--
-- Name: can_write_administrative_work(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v3, N1/N5): en un encargo no-Cliente (funcion 0/2/3) solo escriben el encargo, sus OTs, su matriz,
-- su presupuesto y su equipo Sistemas (role_key admin), Talento Humano (hr_manager, hr_analyst) y el Socio del encargo
-- (firma la OT). Un Gerente que no es TH -gerente normal, ITA/Tax, Contabilidad, Riesgos o Secretaría- solo aprueba
-- horas y mira. Esto NO concede nada: lo usan las políticas RESTRICTIVE de escritura (cero_05) y las RPC definer que
-- escriben esas tablas, siempre junto a su regla propia. Encargos de Cliente (funcion 1 o NULL): true, sin cambios.
-- Sin sesión (seeds, cron, service_role): true. Encargo inexistente: true, la FK o la regla propia deciden.
-- Admin por role_key y no por is_admin() (enum legacy).
CREATE FUNCTION public.can_write_administrative_work(p_engagement_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_funcion smallint;
  v_partner uuid;
  v_creator uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN true;
  END IF;

  SELECT e.funcion, e.partner_id, e.created_by_staff_id INTO v_funcion, v_partner, v_creator
    FROM public.engagements e
   WHERE e.engagement_id = p_engagement_id;

  IF NOT FOUND OR COALESCE(v_funcion, 1) = 1 THEN
    RETURN true;
  END IF;

  -- N19: Control de Calidad (3) lo crea y lo escribe solo admin; el Socio sigue firmando su OT. Talento Humano no,
  -- aunque sea su Gerente.
  IF v_funcion = 3 THEN
    RETURN public.current_role_key() = 'admin'
        OR (v_partner IS NOT NULL AND v_partner = public.get_my_staff_id());
  END IF;

  IF public.current_role_key() = 'admin' THEN
    RETURN true;
  END IF;

  -- 1110-220 plan_v5 (N10): Talento Humano escribe lo que creó. Ya no se autoasigna como manager_id, y quien está
  -- en manager_id es el Aprobador de horas, que no escribe aunque sea de TH.
  IF public.current_role_key() IN ('hr_manager', 'hr_analyst') AND v_creator = public.get_my_staff_id() THEN
    RETURN true;
  END IF;

  RETURN v_partner IS NOT NULL AND v_partner = public.get_my_staff_id();
END;
$$;

COMMENT ON FUNCTION public.can_write_administrative_work(uuid) IS '1110-220: en encargos no-Cliente (funcion <> 1) solo admin, hr_manager/hr_analyst creador (plan_v5) y el Socio del encargo escriben encargo, OT, matriz, presupuesto y equipo. Cliente, sin sesión o encargo inexistente: true. No concede: se combina con la regla propia de cada política/RPC.';


--
-- Name: get_hours_approver_candidates(); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §6.1): candidatos a "Aprobador de horas" (manager_id) de un encargo no-Cliente. El formulario
-- elige primero el rol y después la persona, así que devuelve el role_key (es el requisito: elegir por rol). Solo los
-- 14 roles de la lista cerrada, con staff activo, no borrado, cuenta vinculada y rol activo; society_id para que el
-- formulario filtre por sociedad solo a los roles con alcance por sociedad (Contabilidad); el resto aprueba encargos de cualquier
-- sociedad (operador 2026-11-16). Espejo del guard de enforce_engagement_profile_scope.
-- Solo para quien elige: admin, hr_manager y hr_analyst con engagement.create o engagement.update. Sin email ni auth_user_id.
CREATE FUNCTION public.get_hours_approver_candidates() RETURNS TABLE(staff_id uuid, display_name text, role_key text, society_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT s.staff_id,
         (s.first_name || ' ' || s.last_name)::text AS display_name,
         ur.role_key::text,
         s.society_id
    FROM public.staff s
    JOIN public.user_roles ur          ON ur.user_id  = s.auth_user_id
    JOIN public.authorization_roles ar ON ar.role_key = ur.role_key
   WHERE public.current_role_key() IN ('admin', 'hr_manager', 'hr_analyst')
     AND (public.has_permission('engagement.create') OR public.has_permission('engagement.update'))
     AND ur.role_key = ANY (public.hours_approver_role_keys())
     AND s.is_active
     AND s.deleted_at IS NULL
     AND ar.is_active
   ORDER BY s.last_name, s.first_name;
$$;

--
-- Name: engagement_has_pending_line_approvals(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (review de Codex, 2026-11-12): ¿el encargo tiene líneas de horas pendientes de aprobación? Lo usa el formulario
-- para deshabilitar el switch "Requiere aprobación de horas" con su motivo (enforce_engagement_partner_approval rechaza
-- apagarlo en ese caso). Quien edita el encargo puede no ver esas líneas por RLS, por eso es DEFINER. Devuelve solo un
-- booleano y solo para un encargo que el llamador ya ve; para el resto, false. plpgsql: my_visible_engagement_ids() se
-- crea más adelante en el set de migraciones.
CREATE FUNCTION public.engagement_has_pending_line_approvals(p_engagement_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR p_engagement_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.my_visible_engagement_ids() v WHERE v = p_engagement_id) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.timesheet_line_approvals tla
                  WHERE tla.engagement_id = p_engagement_id AND tla.status = 'pending');
END;
$$;


--
-- Name: engagement_partner_signed(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §4/§6.5/§6.6): ¿el Socio ya aprobó este encargo no-Cliente? Con OT: la OT está aprobada (en un
-- no-Cliente la aprobación del Socio la cierra, sin Riesgos; 0722-160). Sin OT: la firma del encargo
-- (partner_approval_status = 'approved'). Cliente: siempre false (no aplica el candado).
CREATE FUNCTION public.engagement_partner_signed(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.engagements e
     WHERE e.engagement_id = p_engagement_id
       AND COALESCE(e.funcion, 1) <> 1
       AND CASE
             WHEN e.work_order_required THEN EXISTS (
               SELECT 1 FROM public.work_orders wo
                WHERE wo.engagement_id = e.engagement_id
                  AND wo.approval_status = 'Approved'
                  AND wo.risk_status IS DISTINCT FROM 'Rejected')
             ELSE e.partner_approval_status = 'approved'
           END
  )
$$;


--
-- Name: enforce_engagement_partner_approval(); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §4, §6.5, §6.6). BEFORE INSERT OR UPDATE de engagements.
--   1. Firma del Socio de un no-Cliente SIN OT: nace 'pending' al crear; si cambian la función o el switch de OT, se
--      recalcula (con OT la firma es la de la OT y las columnas quedan en NULL). Las columnas partner_approval_* solo las
--      escriben las RPC decide/resubmit (flag transaccional app.partner_approval); un UPDATE directo por API no puede
--      fabricar ni borrar una firma.
--   2. Candado: un no-Cliente ya aprobado por el Socio (OT aprobada, o firma del encargo sin OT) no se modifica. Solo
--      admin (role_key, no is_admin()) puede editarlo; la pantalla le advierte. Sin sesión (cron Finalizado, seeds,
--      service_role) no aplica. Las RPC de firma tampoco (el flag).
CREATE FUNCTION public.enforce_engagement_partner_approval() RETURNS trigger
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

  -- Candado (§6.6): evaluado sobre la fila VIEJA, antes de cualquier recálculo.
  IF auth.uid() IS NOT NULL
     AND NOT v_via_rpc
     AND public.current_role_key() IS DISTINCT FROM 'admin'
     AND COALESCE(OLD.funcion, 1) <> 1
     AND public.engagement_partner_signed(OLD.engagement_id)
     AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RAISE EXCEPTION 'FORBIDDEN: el encargo ya fue aprobado por el Socio y no se puede modificar (solo Sistemas)'
      USING ERRCODE = 'insufficient_privilege';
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

COMMENT ON FUNCTION public.enforce_engagement_partner_approval() IS '1110-220 (plan_v5): firma del Socio de un no-Cliente sin OT (pending al crear; columnas partner_approval_* solo por RPC); candado: un no-Cliente aprobado por el Socio (OT aprobada o firma sin OT) solo lo modifica admin; un no-Cliente con OT no apaga work_order_required; y uno con horas pendientes de aprobación no apaga approval_required. Sin sesión no aplica.';


--
-- Name: decide_engagement_partner_approval(uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §6.5): el Socio asignado aprueba o rechaza un no-Cliente SIN OT. Solo él (admin no firma por el
-- Socio). Para Control de Calidad no hace falta engagement.update: la acción es esta, no un UPDATE del encargo.
-- Rechazar exige motivo. Solo desde 'pending'.
CREATE FUNCTION public.decide_engagement_partner_approval(p_engagement_id uuid, p_approve boolean, p_reason text DEFAULT NULL) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_me  uuid := public.get_my_staff_id();
  v_eng record;
BEGIN
  IF auth.uid() IS NULL OR v_me IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: sesión requerida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Review de Codex (2026-11-12): con p_approve NULL, `NOT p_approve` es NULL, el chequeo del motivo no se dispara y el
  -- CASE de abajo grababa un rechazo sin motivo. La decisión es obligatoria.
  IF p_approve IS NULL THEN
    RAISE EXCEPTION 'PARTNER_APPROVAL_DECISION_REQUIRED: falta la decisión (aprobar o rechazar)' USING ERRCODE = 'check_violation';
  END IF;

  SELECT engagement_id, funcion, work_order_required, partner_id, partner_approval_status,
         created_by_staff_id, engagement_name, engagement_code
    INTO v_eng
    FROM public.engagements
   WHERE engagement_id = p_engagement_id
   FOR UPDATE;

  IF NOT FOUND OR COALESCE(v_eng.funcion, 1) = 1 OR v_eng.work_order_required THEN
    RAISE EXCEPTION 'PARTNER_APPROVAL_NOT_APPLICABLE: solo los encargos Administrativa, Capacitacion o Calidad sin OT se aprueban aqui'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_eng.partner_id IS NULL OR v_eng.partner_id <> v_me THEN
    RAISE EXCEPTION 'FORBIDDEN: solo el Socio del encargo lo aprueba' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_eng.partner_approval_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'PARTNER_APPROVAL_NOT_PENDING: el encargo no está pendiente de aprobación' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT p_approve AND NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'PARTNER_APPROVAL_REASON_REQUIRED: el rechazo requiere un motivo' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM set_config('app.partner_approval', 'on', true);
  UPDATE public.engagements
     SET partner_approval_status     = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
         partner_approval_decided_by = v_me,
         partner_approval_decided_at = now(),
         partner_approval_reason     = CASE WHEN p_approve THEN NULL ELSE btrim(p_reason) END,
         updated_at                  = now()
   WHERE engagement_id = p_engagement_id;
  PERFORM set_config('app.partner_approval', 'off', true);

  -- Aviso al creador (Talento Humano o admin): igual que wo.approved_partner/wo.rejected_partner con la OT. Un fallo del
  -- aviso no deshace la decisión.
  IF v_eng.created_by_staff_id IS NOT NULL AND v_eng.created_by_staff_id <> v_me THEN
    BEGIN
      PERFORM public.notify_staff('engagement.partner_approval_decided', v_eng.created_by_staff_id, p_engagement_id::text,
                jsonb_build_object('context', CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
                                   'engagement_name', v_eng.engagement_name,
                                   'engagement_code', v_eng.engagement_code));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'decide_engagement_partner_approval: aviso al creador fallo para % : %', p_engagement_id, SQLERRM;
    END;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.decide_engagement_partner_approval(uuid, boolean, text) IS '1110-220 (plan_v5): el Socio asignado aprueba o rechaza (con motivo) un no-Cliente sin OT pendiente. Admin no firma por el Socio.';


--
-- Name: resubmit_engagement_partner_approval(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §6.5): tras un rechazo, admin o el Talento Humano que creó el encargo lo vuelve a enviar al Socio.
CREATE FUNCTION public.resubmit_engagement_partner_approval(p_engagement_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_me   uuid := public.get_my_staff_id();
  v_role text := public.current_role_key();
  v_eng  record;
BEGIN
  IF auth.uid() IS NULL OR v_me IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: sesión requerida' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT engagement_id, funcion, work_order_required, created_by_staff_id, partner_approval_status
    INTO v_eng
    FROM public.engagements
   WHERE engagement_id = p_engagement_id
   FOR UPDATE;

  IF NOT FOUND OR COALESCE(v_eng.funcion, 1) = 1 OR v_eng.work_order_required THEN
    RAISE EXCEPTION 'PARTNER_APPROVAL_NOT_APPLICABLE: solo los encargos Administrativa, Capacitacion o Calidad sin OT se reenvían aqui'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (v_role = 'admin'
          OR (v_role IN ('hr_manager', 'hr_analyst') AND v_eng.created_by_staff_id = v_me AND v_eng.funcion <> 3)) THEN
    RAISE EXCEPTION 'FORBIDDEN: solo Sistemas o el Talento Humano que creó el encargo lo reenvía' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_eng.partner_approval_status IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'PARTNER_APPROVAL_NOT_REJECTED: solo se reenvía un encargo rechazado' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM set_config('app.partner_approval', 'on', true);
  UPDATE public.engagements
     SET partner_approval_status     = 'pending',
         partner_approval_decided_by = NULL,
         partner_approval_decided_at = NULL,
         partner_approval_reason     = NULL,
         updated_at                  = now()
   WHERE engagement_id = p_engagement_id;
  PERFORM set_config('app.partner_approval', 'off', true);
END;
$$;

COMMENT ON FUNCTION public.resubmit_engagement_partner_approval(uuid) IS '1110-220 (plan_v5): admin o el Talento Humano creador reenvía al Socio un no-Cliente sin OT rechazado.';

--
-- Name: notify_engagement_partner_approval_requested(); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v5 §6.5): avisa al Socio que un no-Cliente SIN OT espera su aprobación: al crearlo, al reenviarlo tras un
-- rechazo y si cambia el Socio mientras sigue pendiente. AFTER INSERT OR UPDATE de engagements. Un fallo del aviso no
-- rompe la escritura (mismo criterio que el resto de disparadores de notificación).
CREATE FUNCTION public.notify_engagement_partner_approval_requested() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.partner_approval_status IS DISTINCT FROM 'pending' OR NEW.partner_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.partner_approval_status IS NOT DISTINCT FROM 'pending'
     AND OLD.partner_id IS NOT DISTINCT FROM NEW.partner_id THEN
    RETURN NULL;
  END IF;

  PERFORM public.notify_staff('engagement.partner_approval_requested', NEW.partner_id, NEW.engagement_id::text,
            jsonb_build_object('engagement_name', NEW.engagement_name,
                               'engagement_code', NEW.engagement_code,
                               'dedupe', COALESCE(NEW.updated_at, now())::text));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_engagement_partner_approval_requested fallo para % : %', NEW.engagement_id, SQLERRM;
  RETURN NULL;
END;
$$;



COMMENT ON FUNCTION public.get_hours_approver_candidates() IS '1110-220 (plan_v5): candidatos a Aprobador de horas (manager_id) de un encargo no-Cliente: 14 roles, staff activo con cuenta y rol activo. Devuelve role_key porque el formulario elige Rol -> Persona, y society_id para ofrecer solo personas de la sociedad del encargo. Solo admin/hr_manager/hr_analyst con engagement.create o .update. Sin email ni auth_user_id. Espejo del guard de enforce_engagement_profile_scope.';


--
-- Name: fund_request_assert_requester_engagement(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0923-202: toda OT de la solicitud debe ser de un encargo contra el que el SOLICITANTE puede pedir fondos
-- (can_request_funds_for_engagement). Mismo contrato que fund_request_assert_requester_society: p_wo_id NULL
-- revisa todas las OT de la solicitud; con valor, solo esa.
CREATE FUNCTION public.fund_request_assert_requester_engagement(p_fund_request_id uuid, p_wo_id uuid) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_requester uuid;
BEGIN
  SELECT fr.requester_staff_id INTO v_requester
    FROM public.fund_requests fr
   WHERE fr.fund_request_id = p_fund_request_id;

  IF EXISTS (SELECT 1
               FROM public.work_orders wo
              WHERE (p_wo_id IS NOT NULL AND wo.wo_id = p_wo_id
                     OR p_wo_id IS NULL AND wo.wo_id IN (SELECT frwo.wo_id FROM public.fund_request_work_orders frwo
                                                          WHERE frwo.fund_request_id = p_fund_request_id))
                AND NOT public.can_request_funds_for_engagement(v_requester, wo.engagement_id)) THEN
    RAISE EXCEPTION 'FUND_REQUEST_ENGAGEMENT_FORBIDDEN: solo se pueden pedir fondos contra ordenes de trabajo de encargos donde el solicitante es parte del equipo o esta asignado'
      USING ERRCODE = '42501';
  END IF;
END;
$$;


--
-- Name: fr_wo_enforce_requester_engagement(); Type: FUNCTION; Schema: public; Owner: -
--

-- Trigger de fund_request_work_orders (BUG 0923-202): cubre el alta, el cambio de OT y el cambio de solicitud padre.
CREATE FUNCTION public.fr_wo_enforce_requester_engagement() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  PERFORM public.fund_request_assert_requester_engagement(NEW.fund_request_id, NEW.wo_id);
  RETURN NEW;
END;
$$;


--
-- Name: fr_enforce_requester_society(); Type: FUNCTION; Schema: public; Owner: -
--

-- Trigger de fund_requests: si cambia el solicitante, todas las OT ya asignadas tienen que ser de su sociedad.
CREATE FUNCTION public.fr_enforce_requester_society() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.requester_staff_id IS DISTINCT FROM OLD.requester_staff_id THEN
    -- La funcion lee el solicitante de la tabla (todavia el viejo en un BEFORE): se valida contra el nuevo.
    IF EXISTS (SELECT 1
                 FROM public.fund_request_work_orders frwo
                 JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
                 JOIN public.engagements e ON e.engagement_id = wo.engagement_id
                WHERE frwo.fund_request_id = NEW.fund_request_id
                  AND e.society_id IS DISTINCT FROM (SELECT s.society_id FROM public.staff s
                                                      WHERE s.staff_id = NEW.requester_staff_id)) THEN
      RAISE EXCEPTION 'FUND_REQUEST_SOCIETY_MISMATCH: el nuevo solicitante es de otra sociedad que las ordenes de trabajo de la solicitud'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: engagements_guard_society_change(); Type: FUNCTION; Schema: public; Owner: -
--

-- Cambiar la sociedad de un encargo (solo admin, 0722-157) con solicitudes de fondos ENVIADAS y abiertas sobre sus
-- OT las dejaria de otra sociedad que su solicitante y fuera del alcance de la Contabilidad que las opera. Se
-- bloquea hasta que esas solicitudes se cierren o cancelen. Los borradores no bloquean: fund_request_submit los
-- revalida al enviar.
CREATE FUNCTION public.engagements_guard_society_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.society_id IS DISTINCT FROM OLD.society_id
     AND EXISTS (SELECT 1
                   FROM public.work_orders wo
                   JOIN public.fund_request_work_orders frwo ON frwo.wo_id = wo.wo_id
                   JOIN public.fund_requests fr ON fr.fund_request_id = frwo.fund_request_id
                  WHERE wo.engagement_id = NEW.engagement_id
                    AND fr.status NOT IN ('borrador', 'cerrado', 'cancelado')) THEN
    RAISE EXCEPTION 'ENGAGEMENT_SOCIETY_LOCKED: el encargo tiene solicitudes de fondos abiertas; cierrelas o cancelelas antes de cambiar su sociedad';
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: engagements_guard_start_date_floor(); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0923-198: piso de la fecha de inicio de un encargo de cliente, el mismo que aplica el formulario. Un
-- editor que no es admin no puede dar de alta un encargo con inicio anterior a hoy, ni CAMBIAR el inicio a un
-- dia anterior a la creacion del encargo. Una fecha historica que ya fijo un admin y que no cambia no bloquea:
-- el editor guarda el resto del encargo. Admin, internos (los administrativos ya llegan forzados a internos por
-- trg_enforce_administrative_engagement_rules, que dispara antes por orden alfabetico) y el sistema sin sesion
-- quedan fuera. Fechas en hora de Bolivia, como el formulario. Admin = espejo del `isAdmin` del formulario
-- (`role_key = 'admin'` vía current_role_key()), no public.is_admin(), que lee el enum legacy user_roles.role.
CREATE FUNCTION public.engagements_guard_start_date_floor() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.current_role_key() IS NOT DISTINCT FROM 'admin' THEN
    RETURN NEW;
  END IF;

  -- Review fix (Codex): el piso de la edicion se mide desde OLD.created_at, asi que la fecha de creacion no la
  -- elige quien no es admin: en el alta se fija a now() y despues no se puede cambiar.
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
  ELSIF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ENGAGEMENT_CREATED_AT_IMMUTABLE: solo un administrador puede cambiar la fecha de creacion del encargo';
  END IF;

  -- Review fix (Codex): la exencion de internos se apoya en NEW.is_internal, asi que clasificar un encargo de
  -- Cliente como interno (o dejar de hacerlo) queda solo para el admin, igual que el switch del formulario. Los
  -- administrativos (funcion <> 1) los fuerza a internos trg_enforce_administrative_engagement_rules y su funcion
  -- no cambia despues del alta, asi que no entran aca.
  IF COALESCE(NEW.funcion, 1) = 1
     AND ((TG_OP = 'INSERT' AND NEW.is_internal)
          OR (TG_OP = 'UPDATE' AND NEW.is_internal IS DISTINCT FROM OLD.is_internal)) THEN
    RAISE EXCEPTION 'ENGAGEMENT_INTERNAL_ADMIN_ONLY: solo un administrador puede clasificar un encargo de cliente como interno';
  END IF;

  IF NEW.is_internal OR NEW.start_date IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.start_date < (now() AT TIME ZONE 'America/La_Paz')::date THEN
      RAISE EXCEPTION 'ENGAGEMENT_START_DATE_FLOOR: la fecha de inicio % no puede ser anterior a hoy', NEW.start_date;
    END IF;
  ELSIF NEW.start_date IS DISTINCT FROM OLD.start_date
        AND NEW.start_date < (OLD.created_at AT TIME ZONE 'America/La_Paz')::date THEN
    RAISE EXCEPTION 'ENGAGEMENT_START_DATE_FLOOR: la fecha de inicio % no puede ser anterior a la creacion del encargo (%)',
      NEW.start_date, (OLD.created_at AT TIME ZONE 'America/La_Paz')::date;
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: deactivate_practice_activity(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.deactivate_practice_activity(p_activity_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
  v_practica_id  uuid;
  v_entity_type text;
  v_abbrev      text;
  v_old_code    text;
  v_old_ordinal integer;
  rec           RECORD;
  v_ordinal     integer;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  -- Lock and fetch the target activity (and its practice row) atomically.
  SELECT ac.practica_id, ac.entity_type, ac.activity_code, s.abbreviation
    INTO v_practica_id, v_entity_type, v_old_code, v_abbrev
    FROM public.activity_codes ac
    JOIN public.practicas s USING (practica_id)
   WHERE ac.activity_id = p_activity_id AND ac.is_active = true AND ac.is_system = false
   FOR UPDATE OF ac, s;

  IF v_practica_id IS NULL THEN
    RAISE EXCEPTION 'Activity not found, already inactive, or not practice-linked';
  END IF;

  IF v_abbrev IS NULL THEN
    RAISE EXCEPTION 'Practice has no abbreviation';
  END IF;

  -- Extract current ordinal from code (e.g. AUD-A3 → 3, AUD-A10 → 10).
  v_old_ordinal := (regexp_replace(v_old_code, '^.*[A-Z](\d+)$', '\1'))::integer;

  -- Mark target as inactive with AX code.
  UPDATE public.activity_codes
     SET is_active = false,
         activity_code = v_abbrev || '-' || v_entity_type || 'X'
   WHERE activity_id = p_activity_id;

  -- Renumber actives with ordinal > old_ordinal (shift back by 1). Legacy
  -- siblings have no trailing digits, so the substring/cast is NULL and the
  -- NULL > v_old_ordinal comparison excludes them from this set already.
  v_ordinal := v_old_ordinal;
  FOR rec IN
    SELECT activity_id
      FROM public.activity_codes
     WHERE practica_id  = v_practica_id
       AND entity_type = v_entity_type
       AND is_active   = true
       AND substring(activity_code FROM '[0-9]+$')::int > v_old_ordinal
     ORDER BY substring(activity_code FROM '[0-9]+$')::int
     FOR UPDATE
  LOOP
    UPDATE public.activity_codes
       SET activity_code = v_abbrev || '-' || v_entity_type || v_ordinal::text
     WHERE activity_id = rec.activity_id;
    v_ordinal := v_ordinal + 1;
  END LOOP;
END;
$_$;


--
--
-- Name: delete_category_for_practice(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_category_for_practice(p_category_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_practica_id uuid;
  v_pos        integer;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  -- Lock the target row; capture its practice + position for the compaction.
  SELECT practica_id, display_order
    INTO v_practica_id, v_pos
    FROM public.categories
   WHERE category_id = p_category_id
   FOR UPDATE;

  IF v_practica_id IS NULL THEN
    RAISE EXCEPTION 'Category not found';
  END IF;

  DELETE FROM public.categories WHERE category_id = p_category_id;

  -- Close the gap: everything after the removed position shifts up by one.
  -- The (practica_id, display_order) unique is DEFERRABLE, so the bulk shift is
  -- safe within this transaction.
  UPDATE public.categories
     SET display_order = display_order - 1
   WHERE practica_id = v_practica_id
     AND display_order > v_pos;
END;
$$;


--
--
-- Name: enforce_administrative_engagement_society(); Type: FUNCTION; Schema: public; Owner: -
--

-- Guard del guardado para can_log_administrative_engagement(): sin él, sacar el administrativo del selector sería
-- solo visual. Corre en time_entries y timer_entries al crear una fila o cambiarla de encargo, persona o fecha
-- (date_worked / started_at: mover una fila vieja a otro día equivale a cargar ese día); editar solo las horas de
-- una fila existente no lo dispara. Sin sesión (ETL, cron, service_role) y con rol admin (carga por otra
-- persona) no bloquea. Las horas ya cargadas no se tocan.
CREATE FUNCTION public.enforce_administrative_engagement_society() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_role text;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  -- La fecha se llama distinto en cada tabla; IFs separados porque NEW.date_worked no existe en timer_entries.
  IF TG_OP = 'UPDATE'
     AND NEW.engagement_id IS NOT DISTINCT FROM OLD.engagement_id
     AND NEW.staff_id IS NOT DISTINCT FROM OLD.staff_id THEN
    IF TG_TABLE_NAME = 'time_entries' THEN
      IF NEW.date_worked IS NOT DISTINCT FROM OLD.date_worked THEN
        RETURN NEW;
      END IF;
    ELSIF NEW.started_at IS NOT DISTINCT FROM OLD.started_at THEN
      RETURN NEW;
    END IF;
  END IF;
  v_role := public.current_role_key();
  IF v_role = 'admin' THEN
    RETURN NEW;
  END IF;
  IF NOT public.can_log_administrative_engagement(NEW.engagement_id, NEW.staff_id, v_role) THEN
    RAISE EXCEPTION 'ADMIN_ENGAGEMENT_SOCIETY: el encargo administrativo es de otra sociedad'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: enforce_activity_default(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_activity_default() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_activity_required boolean;
  v_raw text;
  v_adm_id uuid;
BEGIN
  -- Check if engagement requires activity selection
  SELECT activity_required INTO v_activity_required
  FROM engagements WHERE engagement_id = NEW.engagement_id;

  -- If activity is required (default), no auto-assignment
  IF v_activity_required IS DISTINCT FROM false THEN
    RETURN NEW;
  END IF;

  -- Read ADM activity ID from global_settings
  SELECT setting_value INTO v_raw
  FROM global_settings
  WHERE setting_key = 'ADM_ACTIVITY_ID';

  IF v_raw IS NULL OR TRIM(v_raw) = '' THEN
    RAISE EXCEPTION 'ADM_ACTIVITY_NOT_CONFIGURED';
  END IF;

  v_adm_id := TRIM(v_raw)::uuid;

  -- Force activity to ADM regardless of what was sent
  NEW.activity_id := v_adm_id;
  RETURN NEW;
END;
$$;


--
--
-- Name: enforce_assignment_practice_scope(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_assignment_practice_scope() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_practica    smallint;
  v_practica_id  uuid;
  v_cat_practica uuid;
BEGIN
  SELECT e.practica INTO v_practica
    FROM public.engagements e
   WHERE e.engagement_id = NEW.engagement_id;

  IF v_practica IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT practica_id INTO v_practica_id
    FROM public.practicas
   WHERE code = v_practica;

  SELECT practica_id INTO v_cat_practica
    FROM public.categories
   WHERE category_id = NEW.category_id;

  IF v_cat_practica IS DISTINCT FROM v_practica_id THEN
    RAISE EXCEPTION 'Category % does not belong to the engagement''s practice', NEW.category_id;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: audit_activity_allowed_for_role(text, text); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 1113-235: regla de actividades de Auditoría por rol. Espejo exacto de
-- isAuditActivityAllowedForRole (src/lib/activityFilters.ts). admin ve todas; ita_* solo
-- specialty 'ita'; tax_* solo 'tax'; cualquier otro rol (o sin rol) solo las generales (NULL).
CREATE FUNCTION public.audit_activity_allowed_for_role(p_specialty text, p_role_key text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(p_role_key = 'admin', false)
      OR p_specialty IS NOT DISTINCT FROM
         CASE WHEN p_role_key LIKE 'ita\_%' THEN 'ita'
              WHEN p_role_key LIKE 'tax\_%' THEN 'tax'
         END
$$;


--
--
-- Name: enforce_audit_activity_role(); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 1113-235: en encargos de cliente de Auditoría (funcion = 1, practica = 1) la actividad debe
-- corresponder al rol del DUEÑO de la hora (staff_id -> auth_user_id -> user_roles.role_key), no al de
-- quien edita. Corre en INSERT y solo cuando cambia actividad/encargo/staff: los registros históricos
-- conservan su actividad y se pueden seguir editando (horas, descripción, estado).
CREATE FUNCTION public.enforce_audit_activity_role() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_funcion   smallint;
  v_practica  smallint;
  v_role_key  text;
  v_specialty text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.activity_id   IS NOT DISTINCT FROM OLD.activity_id
     AND NEW.engagement_id IS NOT DISTINCT FROM OLD.engagement_id
     AND NEW.staff_id      IS NOT DISTINCT FROM OLD.staff_id THEN
    RETURN NEW;
  END IF;

  -- Carga histórica del ETL F3: misma exención que enforce_holiday_blocking (solo INSERT, solo la
  -- sesión propietaria y solo con la marca de la transacción de carga).
  IF TG_OP = 'INSERT' AND session_user = 'postgres' AND current_setting('etl.f3_historical_hours', true) = 'on' THEN
    RETURN NEW;
  END IF;

  SELECT e.funcion, e.practica INTO v_funcion, v_practica
    FROM public.engagements e
   WHERE e.engagement_id = NEW.engagement_id;

  IF v_funcion IS DISTINCT FROM 1 OR v_practica IS DISTINCT FROM 1 THEN
    RETURN NEW;
  END IF;

  SELECT ur.role_key INTO v_role_key
    FROM public.staff s
    LEFT JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
   WHERE s.staff_id = NEW.staff_id
   LIMIT 1;

  SELECT ac.specialty INTO v_specialty
    FROM public.activity_codes ac
   WHERE ac.activity_id = NEW.activity_id;

  IF NOT public.audit_activity_allowed_for_role(v_specialty, v_role_key) THEN
    RAISE EXCEPTION 'AUDIT_ACTIVITY_ROLE_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: enforce_engagement_creator_team(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_engagement_creator_team() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_role  text;
  v_staff uuid;
BEGIN
  -- Sin identidad autenticada no hay a quién asignar: seeds, imports, migraciones de backfill y
  -- cualquier operación con service_role pasan intactas.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  -- Espejo EXACTO del `isAdmin` del formulario (`roleKey === "admin"` vía
  -- get_my_authorization_context). A PROPÓSITO no se usa public.is_admin(): esa helper lee el enum
  -- LEGACY `user_roles.role` (20260107032620, nunca redefinida), no `role_key`. Un usuario con
  -- role_key = 'admin' cuyo espejo legacy no diga 'admin' vería su elección reescrita pese a que la
  -- UI se la ofrece editable.
  v_role := public.current_role_key();
  IF v_role IS NULL OR v_role = 'admin' THEN
    RETURN NEW;
  END IF;

  -- Sin staff vinculado no hay `staff_id` que canonizar. Se deja el payload intacto: escribir NULL
  -- en un campo que el negocio considera obligatorio sería peor, y rechazar dejaría al usuario sin
  -- forma de crear nada. Es el mismo criterio fail-open que aplica la UI, que en ese caso tampoco
  -- bloquea el campo.
  v_staff := public.get_my_staff_id();
  IF v_staff IS NULL THEN
    RETURN NEW;
  END IF;

  -- ESPEJO de src/lib/engagementSelfAssignment.ts (SELF_ASSIGN_PARTNER_ROLE_KEYS /
  -- SELF_ASSIGN_MANAGER_ROLE_KEYS). Si se toca uno, tocar el otro.
  --
  -- Solo los roles BASE, igual que el mapa de candidatos de 0722-162. Quedan deliberadamente FUERA
  -- (sin restricción alguna): ita_manager y tax_manager — que sí tienen engagement.create pero
  -- pertenecen a los grupos specialist_it/specialist_tax y por lo tanto no son candidatos elegibles
  -- para el campo Gerente — más senior_partner, risk_partner, risk_supervisor,
  -- it_security_manager, accounting_*, hr_*, sqr, senior, semisenior y assistant.
  IF v_role IN ('partner', 'director') THEN
    NEW.partner_id := v_staff;
  ELSIF v_role = 'manager' THEN
    NEW.manager_id := v_staff;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: FUNCTION enforce_engagement_creator_team(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.enforce_engagement_creator_team() IS 'BUG 0810-172: en la CREACIÓN de un encargo canoniza partner_id/manager_id al staff del llamante según su role_key (partner/director -> partner_id; manager -> manager_id). Exentos: role_key admin, inserts sin auth.uid() (seeds/service_role) y llamantes sin staff vinculado. Espejo de src/lib/engagementSelfAssignment.ts. Solo INSERT: el UPDATE no aplica esta regla.';


--
--
-- Name: enforce_engagement_fiscal_year_invariant(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_engagement_fiscal_year_invariant() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_derived_fy integer;
BEGIN
  -- Only re-validate when a field this invariant governs actually changes; unrelated updates
  -- (status, name, personnel, dates, etc.) pass through untouched.
  IF NEW.fecha_cierre IS NOT DISTINCT FROM OLD.fecha_cierre
     AND NEW.anio_fiscal IS NOT DISTINCT FROM OLD.anio_fiscal
     AND NEW.anio_fiscal_override IS NOT DISTINCT FROM OLD.anio_fiscal_override THEN
    RETURN NEW;
  END IF;

  IF NEW.fecha_cierre IS NULL THEN
    RAISE EXCEPTION 'Fecha de cierre requerida';
  END IF;

  -- Mirrors getFiscalYearForDate (src/lib/fiscalCalculations.ts) and the check added to
  -- create_engagement_with_code: fiscal year runs Oct 1 -> Sep 30, named by the ending year.
  v_derived_fy := CASE
    WHEN EXTRACT(MONTH FROM NEW.fecha_cierre) >= 10 THEN EXTRACT(YEAR FROM NEW.fecha_cierre)::integer + 1
    ELSE EXTRACT(YEAR FROM NEW.fecha_cierre)::integer
  END;

  -- Admin required to: (a) change the override flag in either direction, or
  -- (b) change anio_fiscal while override is already active.
  -- Non-admins (Manager/Partner/Director) may update fecha_cierre while both the flag and
  -- anio_fiscal stay unchanged (their UI payload carries the same admin-set value).
  IF NEW.anio_fiscal_override IS DISTINCT FROM OLD.anio_fiscal_override
     OR (NEW.anio_fiscal_override AND NEW.anio_fiscal IS DISTINCT FROM OLD.anio_fiscal) THEN
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'FORBIDDEN: el override manual del año fiscal requiere rol administrador'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF NOT NEW.anio_fiscal_override AND NEW.anio_fiscal IS DISTINCT FROM v_derived_fy THEN
    RAISE EXCEPTION 'Año fiscal % no coincide con el derivado de la fecha de cierre % (esperado %)',
      NEW.anio_fiscal, NEW.fecha_cierre, v_derived_fy;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: enforce_holiday_blocking(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_holiday_blocking() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_holiday_name text;
  v_raw text;
  v_setting text;
  v_holiday_engagement_id uuid;
  v_staff_city text;
BEGIN
  SELECT city INTO v_staff_city FROM staff WHERE staff_id = NEW.staff_id;

  -- Check if date_worked is a holiday applicable to this staff's office
  SELECT holiday_name INTO v_holiday_name
  FROM holidays
  WHERE holiday_date = NEW.date_worked
    AND (
      oficina = 0
      OR (oficina = 1 AND v_staff_city = 'La Paz')
      OR (oficina = 2 AND v_staff_city = 'Santa Cruz')
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NEW;  -- Not a holiday applicable to this staff's office, allow
  END IF;

  -- Carga histórica del ETL F3 (decisión del operador, 03/11/2026): el legacy permitía trabajar en feriado.
  -- Solo INSERT, solo desde la sesión propietaria (un cliente de la API entra como `authenticator`) y solo con la
  -- marca que fija la transacción de carga. Los UPDATE y la carga manual siguen bloqueados.
  IF TG_OP = 'INSERT' AND session_user = 'postgres' AND current_setting('etl.f3_historical_hours', true) = 'on' THEN
    RETURN NEW;
  END IF;

  -- Read the holiday engagement setting
  SELECT setting_value INTO v_raw
  FROM global_settings
  WHERE setting_key = 'HOLIDAY_ENGAGEMENT_ID';

  v_setting := NULLIF(TRIM(v_raw), '');

  IF v_setting IS NULL THEN
    RAISE EXCEPTION 'HOLIDAY_NOT_CONFIGURED';
  END IF;

  v_holiday_engagement_id := v_setting::uuid;

  IF NEW.engagement_id != v_holiday_engagement_id THEN
    RAISE EXCEPTION 'HOLIDAY_BLOCKED:%', v_holiday_name;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: enforce_termination_date(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_termination_date() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_term date;
BEGIN
  SELECT termination_date INTO v_term
  FROM staff WHERE staff_id = NEW.staff_id;
  IF v_term IS NOT NULL AND NEW.date_worked > v_term THEN
    RAISE EXCEPTION 'TERMINATION_DATE_BLOCKED: Cannot log time after termination date %', v_term;
  END IF;
  RETURN NEW;
END; $$;


--
--
-- Name: enforce_wo_staffing_practice_scope(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_wo_staffing_practice_scope() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_practica    smallint;
  v_practica_id  uuid;
  v_cat_practica uuid;
BEGIN
  SELECT e.practica INTO v_practica
    FROM public.work_orders wo
    JOIN public.engagements e ON e.engagement_id = wo.engagement_id
   WHERE wo.wo_id = NEW.wo_id;

  -- Engagement sin servicio asignado: sin scope, igual que el precedente.
  IF v_practica IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT practica_id INTO v_practica_id
    FROM public.practicas
   WHERE code = v_practica;

  SELECT practica_id INTO v_cat_practica
    FROM public.categories
   WHERE category_id = NEW.category_id;

  IF v_cat_practica IS DISTINCT FROM v_practica_id THEN
    RAISE EXCEPTION 'Category % does not belong to the work order''s engagement practice', NEW.category_id;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: enforce_worksheet_cell_practice_scope(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_worksheet_cell_practice_scope() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_practica    smallint;
  v_practica_id  uuid;
  v_cat_practica uuid;
  v_act_practica uuid;
BEGIN
  SELECT e.practica INTO v_practica
    FROM public.activity_worksheets aw
    JOIN public.engagements e ON e.engagement_id = aw.engagement_id
   WHERE aw.id = NEW.worksheet_id;

  -- Legacy engagements with no assigned practice are not scoped by this rule;
  -- the UI already limits them to no categories (categories.practica_id is NOT NULL).
  IF v_practica IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT practica_id INTO v_practica_id
    FROM public.practicas
   WHERE code = v_practica;

  SELECT practica_id INTO v_cat_practica
    FROM public.categories
   WHERE category_id = NEW.category_id;

  IF v_cat_practica IS DISTINCT FROM v_practica_id THEN
    RAISE EXCEPTION 'Category % does not belong to the engagement''s practice', NEW.category_id;
  END IF;

  SELECT practica_id INTO v_act_practica
    FROM public.activity_codes
   WHERE activity_id = NEW.activity_id;

  -- NULL activity practica_id = global activity (e.g. 100-PLA, ADM), valid for every practice.
  IF v_act_practica IS NOT NULL AND v_act_practica <> v_practica_id THEN
    RAISE EXCEPTION 'Activity % does not belong to the engagement''s practice', NEW.activity_id;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: engagement_accepts_assignment_writes(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.engagement_accepts_assignment_writes(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(
    (SELECT engagement_state_override NOT IN (6, 7, 9)
       FROM public.engagements
      WHERE engagement_id = p_engagement_id),
    true)  -- override NULL (estado derivado 1..5/8) o engagement inexistente ⇒ escribible
$$;


--
--
-- Name: engagement_assignment_staffing_allowed(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (review de Codex, 2026-11-13): ¿se puede escribir la asignación de personal de este encargo? Un no-Cliente
-- (funcion 0/2/3) sin "Requiere OT" no carga horas, así que su asignación la edita solo admin (plan_v5; espejo de
-- EngagementForm, que deshabilita StaffAssignmentsCard). Cliente (1 o NULL) siempre: también sin OT, que sí carga horas.
-- No reemplaza can_write_administrative_work (quién escribe), solo agrega el corte por OT; lo usan
-- save_engagement_assignments y las RESTRICTIVE "administrative write *" de engagement_assignments. Admin =
-- current_role_key(), no is_admin() (enum legacy). Encargo inexistente: true (lo resuelve el resto de la regla).
CREATE FUNCTION public.engagement_assignment_staffing_allowed(p_engagement_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF public.current_role_key() = 'admin' THEN
    RETURN true;
  END IF;
  RETURN COALESCE(
    (SELECT COALESCE(e.funcion, 1) = 1 OR e.work_order_required
       FROM public.engagements e
      WHERE e.engagement_id = p_engagement_id),
    true);
END;
$$;


--
-- Name: engagement_allows_hours_or_requests(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.engagement_allows_hours_or_requests(p_engagement_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_override    smallint;
  v_wo_required boolean;
  v_approval    text;
  v_risk        text;
  v_funcion     smallint;
  v_partner_approval text;
  v_status text;
BEGIN
  SELECT e.engagement_state_override, e.work_order_required, e.funcion, e.partner_approval_status, e.status
    INTO v_override, v_wo_required, v_funcion, v_partner_approval, v_status
  FROM public.engagements e WHERE e.engagement_id = p_engagement_id;

  IF v_status IS DISTINCT FROM 'active' THEN
    RETURN false;
  END IF;
  -- Horas sin OT: firma del Socio obligatoria, incluso con override 4/5.
  -- Fondos además exige una OT real aprobada en fr_wo_validate_approved/submit_fund_request.
  IF COALESCE(v_funcion, 1) <> 1 AND v_wo_required IS DISTINCT FROM true
     AND v_partner_approval IS DISTINCT FROM 'approved' THEN
    RETURN false;
  END IF;

  -- Override manual manda: solo 4/5 permiten.
  IF v_override IS NOT NULL THEN
    RETURN v_override IN (4, 5);
  END IF;
  -- Sin OT: Cliente conserva su regla; no-Cliente ya pasó el control de firma.
  IF v_wo_required = false THEN
    RETURN true;
  END IF;
  -- Derivado: OT aprobada y NO risk-rejected (=8 Rechazado).
  SELECT approval_status, risk_status INTO v_approval, v_risk
  FROM public.work_orders WHERE engagement_id = p_engagement_id;
  RETURN v_approval = 'Approved' AND v_risk IS DISTINCT FROM 'Rejected';
END;
$$;


--
--
-- Name: engagement_in_my_fund_request(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.engagement_in_my_fund_request(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.fund_request_work_orders frwo
    join public.fund_requests fr on fr.fund_request_id = frwo.fund_request_id
    join public.work_orders  wo on wo.wo_id = frwo.wo_id
    where wo.engagement_id = p_engagement_id
      and fr.status <> 'borrador'
      and (
        fr.requester_staff_id = get_my_staff_id()
        or frwo.manager_staff_id = get_my_staff_id()
        -- Contabilidad: el MISMO corte que fr_select_accounting (helper único).
        or public.fr_accounting_sees(fr.status, fr.cancelled_from_status)
      )
  );
$$;


--
--
-- Name: FUNCTION engagement_in_my_fund_request(p_engagement_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.engagement_in_my_fund_request(p_engagement_id uuid) IS 'True si el encargo pertenece a una OT incluida en una solicitud de fondos ENVIADA donde el usuario es solicitante o gerente de esa OT. Espejo de wo_in_my_fund_request para el nivel encargo (embed anidado del select de fondos).';


--
--
-- Name: engagement_is_approved_state(uuid, smallint, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.engagement_is_approved_state(p_engagement_id uuid, p_override smallint, p_wo_required boolean) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Un override Aprobado no fabrica la firma de un no-Cliente sin OT.
  IF p_wo_required = false AND EXISTS (
    SELECT 1 FROM public.engagements e WHERE e.engagement_id = p_engagement_id
      AND COALESCE(e.funcion, 1) <> 1 AND e.partner_approval_status IS DISTINCT FROM 'approved'
  ) THEN
    RETURN false;
  END IF;
  -- Override manual gana: solo el 4 (Aprobado) cuenta como aprobado.
  IF p_override IS NOT NULL THEN
    RETURN p_override = 4;
  END IF;
  -- Derivado: sin OT. Cliente = Aprobado; no-Cliente (1110-220 plan_v5) = solo si el Socio aprobó el encargo.
  IF p_wo_required = false THEN
    RETURN NOT EXISTS (SELECT 1 FROM public.engagements e
                        WHERE e.engagement_id = p_engagement_id
                          AND COALESCE(e.funcion, 1) <> 1
                          AND e.partner_approval_status IS DISTINCT FROM 'approved');
  END IF;
  -- Derivado: estado 4 Aprobado = OT aprobada, NO en emergencia (sería 5) y NO risk-rejected
  -- (sería 8 Rechazado). Ambos se excluyen del auto-cierre.
  RETURN EXISTS (
    SELECT 1 FROM public.work_orders wo
    WHERE wo.engagement_id = p_engagement_id
      AND wo.approval_status = 'Approved'
      AND wo.risk_status IS DISTINCT FROM 'Emergency_Approved'
      AND wo.risk_status IS DISTINCT FROM 'Rejected'
  );
END;
$$;


--
--
-- Name: engagement_is_finalized(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- BUG 0817-178: ¿el encargo está 7 Finalizado? Solo cuenta el override: el 7 nunca se deriva de la OT. FOR SHARE
-- serializa contra una finalización concurrente sin chocar con otras escrituras de hijos ni con el FOR KEY SHARE
-- de las FK. Por el bloqueo es VOLATILE. NULL o inexistente => false. La usan los triggers de solo lectura.
CREATE FUNCTION public.engagement_is_finalized(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(
    (SELECT e.engagement_state_override = 7
       FROM public.engagements e
      WHERE e.engagement_id = p_engagement_id
        FOR SHARE),
    false)
$$;


--
--
-- Name: finalize_all_stale_timers(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finalize_all_stale_timers() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE timer_entries
  SET ended_at = started_at + interval '8 hours',
      duration_minutes = 480
  WHERE ended_at IS NULL
    AND started_at < now() - interval '8 hours';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Trabajo programado (recuperado — no aparecía en ningún cero_*, hallazgo de review de
-- PR #310): en el historial original (20260217035038) corría cada 15 minutos. Es dato de
-- cron.job, no esquema, por eso el fingerprint del plan (pg_dump schema-only + catálogos de
-- policies/grants) nunca lo capturó y la omisión pasó todos los gates en silencio. Guardado
-- igual que la instalación de la extensión en cero_01: si pg_cron no quedó instalado en esta
-- base (p.ej. el harness de CI sin la extensión), se omite en vez de romper el replay.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'finalize-stale-timers') THEN
      PERFORM cron.unschedule('finalize-stale-timers');
    END IF;
    PERFORM cron.schedule(
      'finalize-stale-timers',
      '*/15 * * * *',
      'SELECT finalize_all_stale_timers()'
    );
  END IF;
END $$;


--
--
-- Name: finalize_due_engagements(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finalize_due_engagements() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.engagements e
     SET engagement_state_override = 7,   -- 7 Finalizado
         updated_at = now()
   WHERE e.end_date IS NOT NULL
     AND e.end_date < (now() AT TIME ZONE 'America/La_Paz')::date
     -- Solo estado efectivo Aprobado (4). Un override 7 ya fijado devuelve false → idempotente.
     AND public.engagement_is_approved_state(e.engagement_id, e.engagement_state_override, e.work_order_required);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Trabajo programado (recuperado — no aparecía en ningún cero_*, hallazgo de review de
-- PR #310): en el historial original (20260714000000_estado_encargo_0602-135.sql) corría
-- diario, '30 4 * * *' UTC ≈ 00:30 America/La_Paz. Misma razón y mismo guard defensivo que
-- el de finalize-stale-timers más arriba (dato de cron.job, invisible al fingerprint).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'finalize-engagements') THEN
      PERFORM cron.unschedule('finalize-engagements');
    END IF;
    PERFORM cron.schedule(
      'finalize-engagements',
      '30 4 * * *',
      $cron$SELECT public.finalize_due_engagements();$cron$
    );
  END IF;
END $$;


--
--
-- Name: finalize_my_stale_timers(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finalize_my_stale_timers() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id uuid;
  v_count integer;
BEGIN
  SELECT staff_id INTO v_staff_id
  FROM staff WHERE auth_user_id = auth.uid();

  IF v_staff_id IS NULL THEN RETURN 0; END IF;

  UPDATE timer_entries
  SET ended_at = started_at + interval '8 hours',
      duration_minutes = 480
  WHERE ended_at IS NULL
    AND staff_id = v_staff_id
    AND started_at < now() - interval '8 hours';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;


--
--
-- Name: fr_accounting_sees(public.fund_request_status, public.fund_request_status); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_accounting_sees(p_status public.fund_request_status, p_cancelled_from public.fund_request_status) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  -- Corte ÚNICO de visibilidad de Contabilidad (docs/plan-contabilidad-gastos.md, Fase 1.4).
  -- Gerente y Analista de Contabilidad tienen los mismos permisos (Q2), así que ya no hay un
  -- corte por permiso: cualquiera de los dos permisos contables ve toda la fase contable.
  -- Lo usan fr_select_accounting, fre_select_accounting, frwo_select_accounting,
  -- wo_in_my_fund_request y engagement_in_my_fund_request: un solo lugar para cambiarlo.
  -- Una solicitud cancelada se ve solo si se canceló desde la fase contable.
  select (public.has_permission('fund_disbursement.read')
          or public.has_permission('expense_settlement.read'))
     and (p_status = any (array['aprobado_gerente','fondos_entregados',
                                'en_liquidacion','cerrado']::public.fund_request_status[])
          or (p_status = 'cancelado'
              and p_cancelled_from = any (array['aprobado_gerente','fondos_entregados',
                                                'en_liquidacion']::public.fund_request_status[])));
$$;


--
--
-- Name: fr_guard_accounting_cols(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_guard_accounting_cols() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if is_admin() then
    return new;
  end if;

  -- Columnas de DESEMBOLSO / cierre: requieren fund_disbursement.update.
  if (
    new.total_disbursed_amount is distinct from old.total_disbursed_amount or
    new.disbursed_at is distinct from old.disbursed_at or
    new.disbursed_by_staff_id is distinct from old.disbursed_by_staff_id or
    new.expense_start_month is distinct from old.expense_start_month or
    new.accounting_notes is distinct from old.accounting_notes or
    new.closed_at is distinct from old.closed_at or
    new.closed_by_staff_id is distinct from old.closed_by_staff_id or
    new.settlement_confirmed_at is distinct from old.settlement_confirmed_at or
    new.settlement_confirmed_by_staff_id is distinct from old.settlement_confirmed_by_staff_id or
    new.settlement_reference is distinct from old.settlement_reference or
    new.settlement_confirmation_notes is distinct from old.settlement_confirmation_notes or
    new.cancelled_at is distinct from old.cancelled_at or
    new.cancelled_by_staff_id is distinct from old.cancelled_by_staff_id or
    new.cancelled_from_status is distinct from old.cancelled_from_status
  ) and not public.has_permission('fund_disbursement.update') then
    raise exception 'Solo contabilidad (desembolso) puede modificar estos campos';
  end if;

  -- Columnas de LIQUIDACIÓN: requieren expense_settlement.update.
  if (
    new.settlement_total_spent is distinct from old.settlement_total_spent or
    new.settlement_balance is distinct from old.settlement_balance or
    new.settlement_iva_total is distinct from old.settlement_iva_total or
    new.settlement_resolution is distinct from old.settlement_resolution or
    new.settlement_amount is distinct from old.settlement_amount or
    new.settlement_notes is distinct from old.settlement_notes or
    new.settled_at is distinct from old.settled_at or
    new.settled_by_staff_id is distinct from old.settled_by_staff_id
  ) and not public.has_permission('expense_settlement.update') then
    raise exception 'Solo contabilidad (liquidacion) puede modificar estos campos';
  end if;

  return new;
end;
$$;


--
--
-- Name: fr_is_ot_manager(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_is_ot_manager(p_fr_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.fund_request_work_orders frwo
    WHERE frwo.fund_request_id = p_fr_id
      AND frwo.manager_staff_id = get_my_staff_id()
  );
$$;


--
--
-- Name: fr_is_requester(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_is_requester(p_fr_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.fund_requests fr
    WHERE fr.fund_request_id = p_fr_id
      AND fr.requester_staff_id = get_my_staff_id()
  );
$$;


--
--
-- Name: fr_is_submitted(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_is_submitted(p_fr_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.fund_requests fr
    WHERE fr.fund_request_id = p_fr_id
      AND fr.status <> 'borrador'
  );
$$;


--
--
-- Name: fr_wo_guard_approval_cols(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_wo_guard_approval_cols() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_me UUID := get_my_staff_id();
  v_parent_status public.fund_request_status;
  v_decision_changed BOOLEAN;
  v_alloc_changed BOOLEAN;
  v_submit_reset BOOLEAN;
  v_manager_decision BOOLEAN;
BEGIN
  IF is_admin() THEN
    RETURN NEW;
  END IF;

  -- ¿Cambian las columnas de asignación / identidad de la OT?
  v_alloc_changed :=
       NEW.allocated_amount IS DISTINCT FROM OLD.allocated_amount
    OR NEW.wo_id            IS DISTINCT FROM OLD.wo_id
    OR NEW.fund_request_id  IS DISTINCT FROM OLD.fund_request_id
    OR NEW.manager_staff_id IS DISTINCT FROM OLD.manager_staff_id;

  -- NINGÚN no-admin puede cambiar la asignación/identidad por UPDATE: las
  -- allocations se editan vía RPC (delete+insert) y manager_staff_id lo fija el
  -- setter. Esto cierra que el solicitante se ponga como gerente de su OT
  -- (manager_staff_id) para luego auto-aprobarse.
  IF v_alloc_changed THEN
    RAISE EXCEPTION 'No se puede modificar la asignación de la OT (monto/OT/gerente) por esta vía';
  END IF;

  v_decision_changed :=
       NEW.approval_status   IS DISTINCT FROM OLD.approval_status
    OR NEW.manager_notes     IS DISTINCT FROM OLD.manager_notes
    OR NEW.rejection_reason  IS DISTINCT FROM OLD.rejection_reason
    OR NEW.manager_decided_at IS DISTINCT FROM OLD.manager_decided_at;

  IF v_decision_changed THEN
    -- Reset del reenvío: SOLO desde el RPC fund_request_submit (lleva el flag
    -- transaccional). Un UPDATE directo por API no puede resetear las OTs y
    -- brincarse las validaciones del submit (suma de OTs, submitted_at,
    -- limpieza de notas).
    v_submit_reset :=
      NEW.approval_status = 'pendiente'
      AND NEW.manager_notes IS NULL
      AND NEW.rejection_reason IS NULL
      AND NEW.manager_decided_at IS NULL
      AND COALESCE(current_setting('app.fr_submitting', true) = 'on', false);

    IF v_submit_reset THEN
      RETURN NEW;
    END IF;

    SELECT status INTO v_parent_status
    FROM public.fund_requests
    WHERE fund_request_id = OLD.fund_request_id;

    -- Decisión legítima del gerente: solo durante la fase pendiente_aprobacion,
    -- desde una OT pendiente hacia uno de los estados finales de decisión.
    v_manager_decision :=
      OLD.manager_staff_id IS NOT DISTINCT FROM v_me
      AND v_parent_status = 'pendiente_aprobacion'
      AND OLD.approval_status = 'pendiente'
      AND NEW.approval_status IN ('aprobado', 'observado', 'rechazado');

    IF v_manager_decision THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Las columnas de decisión de la OT solo pueden cambiarse por el gerente durante la aprobación pendiente o mediante la acción de enviar la solicitud';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: fr_log_event(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_log_event() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Bitácora de la solicitud (docs/plan-contabilidad-gastos.md, Fase 2). Registra cada cambio de
-- estado con su actor, tomado de la sesión. Sin sesión (seed, cron) el actor queda NULL y la UI
-- lo muestra como "Sistema". Es un trigger y no una escritura en cada RPC para que ningún camino
-- (RPC, UPDATE directo permitido por RLS, rollup de OTs, cron) quede sin registrar.
DECLARE
  v_action TEXT;
  v_notes TEXT;
  v_amount NUMERIC;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'created';
  ELSE
    IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NULL;
    END IF;
    v_action := CASE
      WHEN NEW.status = 'cerrado' AND OLD.status = 'fondos_entregados' THEN 'settled_closed'
      WHEN NEW.status = 'cerrado' AND NEW.settlement_confirmed_at IS NOT NULL
           AND OLD.settlement_confirmed_at IS NULL THEN 'settlement_confirmed'
      ELSE NULL
    END;
    v_action := COALESCE(v_action, CASE NEW.status
      WHEN 'pendiente_aprobacion' THEN 'submitted'
      WHEN 'aprobado_gerente'     THEN 'approved'
      WHEN 'observado'            THEN 'observed'
      WHEN 'rechazado'            THEN 'rejected'
      WHEN 'fondos_entregados'    THEN 'disbursed'
      WHEN 'en_liquidacion'       THEN 'settled'
      WHEN 'cerrado'              THEN 'closed'
      WHEN 'cancelado'            THEN 'cancelled'
      ELSE 'status_changed'
    END);
    v_notes := CASE
      WHEN v_action = 'settled_closed' THEN NEW.settlement_notes
      WHEN v_action = 'settlement_confirmed'
        THEN NULLIF(concat_ws(' · ', NEW.settlement_reference, NEW.settlement_confirmation_notes), '')
      ELSE CASE NEW.status
      WHEN 'fondos_entregados' THEN NEW.accounting_notes
      WHEN 'en_liquidacion'    THEN NEW.settlement_notes
      -- Al cerrar solo cuenta una nota NUEVA: la RPC conserva la del desembolso si no hay otra.
      WHEN 'cerrado' THEN CASE WHEN NEW.accounting_notes IS DISTINCT FROM OLD.accounting_notes
                               THEN NEW.accounting_notes END
      WHEN 'cancelado' THEN NEW.rejection_reason
      ELSE NULL
    END END;
    v_amount := CASE
      WHEN v_action = 'settlement_confirmed' THEN NEW.settlement_amount
      ELSE CASE NEW.status
      WHEN 'fondos_entregados' THEN NEW.total_disbursed_amount
      WHEN 'en_liquidacion'    THEN NEW.settlement_amount
      ELSE NULL
    END END;
  END IF;

  INSERT INTO public.fund_request_events
    (fund_request_id, entity, action, from_status, to_status, actor_staff_id, notes, amount)
  VALUES
    (NEW.fund_request_id, 'request', v_action,
     CASE WHEN TG_OP = 'UPDATE' THEN OLD.status::text END, NEW.status::text,
     get_my_staff_id(), v_notes, v_amount);
  RETURN NULL;
END;
$$;


--
--
-- Name: fr_wo_log_event(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_wo_log_event() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Bitácora: decisión del gerente sobre UNA OT de la solicitud. El reset a 'pendiente' del
-- reenvío no se registra (es ruido: el evento 'submitted' de la solicitud ya lo cuenta).
BEGIN
  IF NEW.approval_status IS NOT DISTINCT FROM OLD.approval_status
     OR NEW.approval_status = 'pendiente' THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.fund_request_events
    (fund_request_id, entity, fr_wo_id, wo_id, action, from_status, to_status,
     actor_staff_id, notes)
  VALUES
    (NEW.fund_request_id, 'work_order', NEW.fr_wo_id, NEW.wo_id,
     CASE NEW.approval_status
       WHEN 'aprobado'  THEN 'wo_approved'
       WHEN 'observado' THEN 'wo_observed'
       WHEN 'rechazado' THEN 'wo_rejected'
       ELSE 'wo_status_changed'
     END,
     OLD.approval_status::text, NEW.approval_status::text,
     get_my_staff_id(), COALESCE(NEW.rejection_reason, NEW.manager_notes));
  RETURN NULL;
END;
$$;


--
--
-- Name: fr_wo_rollup_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_wo_rollup_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_fr_id uuid;
  v_total int; v_aprobado int; v_observado int; v_rechazado int;
  v_new public.fund_request_status;
  v_current public.fund_request_status;
BEGIN
  v_fr_id := COALESCE(NEW.fund_request_id, OLD.fund_request_id);

  SELECT status INTO v_current FROM public.fund_requests WHERE fund_request_id = v_fr_id;

  -- Solo recalcular durante la fase de aprobación del gerente.
  IF v_current IS NULL OR v_current NOT IN
     ('pendiente_aprobacion','observado','rechazado','aprobado_gerente') THEN
    RETURN NULL;
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE approval_status = 'aprobado'),
    count(*) FILTER (WHERE approval_status = 'observado'),
    count(*) FILTER (WHERE approval_status = 'rechazado')
  INTO v_total, v_aprobado, v_observado, v_rechazado
  FROM public.fund_request_work_orders
  WHERE fund_request_id = v_fr_id;

  IF v_rechazado > 0 THEN
    v_new := 'rechazado';
  ELSIF v_observado > 0 THEN
    v_new := 'observado';
  ELSIF v_total > 0 AND v_aprobado = v_total THEN
    v_new := 'aprobado_gerente';
  ELSE
    v_new := 'pendiente_aprobacion';
  END IF;

  IF v_new <> v_current THEN
    UPDATE public.fund_requests
    SET status = v_new,
        manager_decided_at = CASE WHEN v_new = 'aprobado_gerente' THEN now() ELSE manager_decided_at END
    WHERE fund_request_id = v_fr_id;
  END IF;

  RETURN NULL;
END;
$$;


--
--
-- Name: fr_wo_set_manager(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_wo_set_manager() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_mgr uuid;
BEGIN
  SELECT e.manager_id INTO v_mgr
  FROM public.work_orders wo
  JOIN public.engagements e ON e.engagement_id = wo.engagement_id
  WHERE wo.wo_id = NEW.wo_id;

  IF v_mgr IS NULL THEN
    RAISE EXCEPTION 'La OT % no tiene gerente asignado en su engagement; no puede usarse en una solicitud de fondos', NEW.wo_id;
  END IF;

  NEW.manager_staff_id := v_mgr;
  RETURN NEW;
END;
$$;


--
--
-- Name: fr_wo_validate_approved(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_wo_validate_approved() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_status text;
  v_wo_currency text;
  v_fr_currency text;
  v_engagement_id uuid;
BEGIN
  SELECT approval_status, currency, engagement_id
    INTO v_status, v_wo_currency, v_engagement_id
  FROM public.work_orders WHERE wo_id = NEW.wo_id;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Work order % does not exist', NEW.wo_id;
  END IF;
  IF v_status <> 'Approved' THEN
    RAISE EXCEPTION 'Work order % must be Approved to be allocated (current: %)', NEW.wo_id, v_status;
  END IF;

  -- FEAT 0602-135: el estado efectivo del encargo debe admitir solicitudes (4/5). Bloquea
  -- Congelado(9)/Finalizado(7)/Cancelado(6)/Rechazado(8) y overrides no-cargables.
  IF NOT public.engagement_allows_hours_or_requests(v_engagement_id)
     OR NOT EXISTS (SELECT 1 FROM public.engagements e WHERE e.engagement_id=v_engagement_id
                     AND (COALESCE(e.funcion,1)=1 OR e.work_order_required)) THEN
    RAISE EXCEPTION 'El encargo no admite solicitudes de fondos en su estado actual';
  END IF;

  -- BUG 0722-164 (1): la moneda de la OT ya no tiene que coincidir con la de la
  -- solicitud (el monto asignado va en la moneda de la solicitud), pero sí debe
  -- ser una que el módulo de fondos modela.
  IF v_wo_currency NOT IN ('BOB', 'USD') THEN
    RAISE EXCEPTION 'La moneda de la OT (%) no está habilitada para solicitudes de fondos', v_wo_currency;
  END IF;

  -- BUG 0722-164 (2): la solicitud es el EFECTIVO entregado y se rinde con
  -- facturas bolivianas + IVA 13 %, así que debe estar en BOB. Reemplaza el freno
  -- accidental que daba la igualdad de monedas (ver cabecera).
  SELECT currency INTO v_fr_currency
  FROM public.fund_requests WHERE fund_request_id = NEW.fund_request_id;
  -- IS DISTINCT FROM y no <>: con NULL, `<>` devuelve NULL y el IF no dispararía.
  IF v_fr_currency IS DISTINCT FROM 'BOB' THEN
    RAISE EXCEPTION 'La solicitud debe estar en BOB para asignarle OTs (actual: %)', v_fr_currency;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: fre_enforce_window(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fre_enforce_window() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Calendario de gastos (docs/plan-contabilidad-gastos.md, Fase 3). Ventana del SOLICITANTE: desde
-- el desembolso hasta la fecha fin (día 3 del mes siguiente al mes elegido). Fuera de ella no
-- registra, no edita, no envía ni reenvía. La fecha del gasto ("Del") va desde el menor entre el
-- 1.º del mes ORIGINAL de la solicitud (expense_start_month si el desembolso la pasó de mes; si no,
-- el mes elegido) y el día del desembolso: se aceptan gastos hechos antes del desembolso con
-- dinero propio (reembolso), y con un mes elegido futuro siguen valiendo los del anticipo.
-- La fecha "Al" de un gasto de varios días va desde "Del" en adelante.
-- Un lote a la vez: mientras el gerente no decida el lote enviado, el solicitante no registra ni
-- envía otro. El GERENTE decide hasta la fecha fin.
-- Contabilidad tiene sus propias reglas en fund_request_expense_review. Exentos: admin, el job
-- de plazos y los procesos sin sesión (seed).
DECLARE
  v_me UUID := get_my_staff_id();
  v_requester UUID;
  v_disbursed TIMESTAMPTZ;
  v_month DATE;
  v_start DATE;
  v_today DATE := public.fund_today();
  v_deadline DATE;
  v_min DATE;
  v_new_batch BOOLEAN := false;
BEGIN
  IF COALESCE(current_setting('app.fund_deadlines', true), '') = 'on' OR v_me IS NULL OR is_admin() THEN
    RETURN NEW;
  END IF;

  SELECT requester_staff_id, disbursed_at, expense_period_month, expense_start_month
    INTO v_requester, v_disbursed, v_month, v_start
  FROM public.fund_requests
  WHERE fund_request_id = NEW.fund_request_id;

  v_deadline := public.fund_request_deadline(v_month);

  IF v_requester = v_me THEN
    IF v_today > v_deadline THEN
      RAISE EXCEPTION 'El plazo para registrar y enviar gastos de esta solicitud venció el %', v_deadline;
    END IF;
    IF v_disbursed IS NULL THEN
      RAISE EXCEPTION 'La solicitud todavía no tiene fondos desembolsados';
    END IF;
    v_min := LEAST(COALESCE(v_start, v_month), (v_disbursed AT TIME ZONE 'America/La_Paz')::date);
    IF NEW.expense_date < v_min THEN
      RAISE EXCEPTION 'La fecha del gasto no puede ser anterior al %', v_min;
    END IF;
    IF NEW.expense_date_end IS NOT NULL AND NEW.expense_date_end < NEW.expense_date THEN
      RAISE EXCEPTION 'La fecha "Al" (%) no puede ser anterior a la fecha "Del" (%)',
        NEW.expense_date_end, NEW.expense_date;
    END IF;
    -- Un lote a la vez: registrar un gasto o enviar uno al gerente solo si no hay otro lote
    -- esperando su decisión. Los gastos de un mismo envío salen con submitted_at = now() (la hora
    -- de la transacción, la fija este trigger), así que no se bloquean entre sí.
    IF TG_OP = 'INSERT' THEN
      v_new_batch := true;
    ELSIF NEW.status = 'pendiente_aprobacion' AND OLD.status IS DISTINCT FROM 'pendiente_aprobacion' THEN
      v_new_batch := true;
      NEW.submitted_at := now();
    END IF;
    IF v_new_batch AND EXISTS (
      SELECT 1 FROM public.fund_request_expenses x
       WHERE x.fund_request_id = NEW.fund_request_id
         AND x.fre_id <> NEW.fre_id
         AND x.status = 'pendiente_aprobacion'
         AND x.submitted_at IS DISTINCT FROM now()
    ) THEN
      RAISE EXCEPTION 'Hay un lote de gastos esperando la decisión del gerente; podrás registrar o enviar más cuando lo decida';
    END IF;
  ELSIF TG_OP = 'UPDATE'
        AND OLD.status = 'pendiente_aprobacion'
        AND NEW.status IS DISTINCT FROM OLD.status
        AND v_today > v_deadline THEN
    RAISE EXCEPTION 'Venció el plazo para aprobar (%); el sistema aprueba automáticamente', v_deadline;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: fr_validate_period_month(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fr_validate_period_month() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
-- El mes de la solicitud: el actual o hasta 5 más adelante. Se valida solo cuando alguien con
-- sesión lo elige o lo cambia (el seed y las pruebas cargan meses pasados sin sesión).
-- expense_start_month (mes original) lo fija solo el desembolso: nadie crea la solicitud con él
-- (la policy de INSERT no mira la columna; en UPDATE la cuida fr_guard_accounting_cols).
BEGIN
  IF get_my_staff_id() IS NULL OR is_admin() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.expense_start_month IS NOT NULL THEN
    RAISE EXCEPTION 'El mes original de la solicitud lo fija el desembolso';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.expense_period_month IS DISTINCT FROM OLD.expense_period_month)
     AND NOT public.fund_request_month_is_selectable(NEW.expense_period_month) THEN
    RAISE EXCEPTION 'El mes de la solicitud (%) debe ser el actual o hasta 5 meses adelante',
      NEW.expense_period_month;
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: fre_log_event(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fre_log_event() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Bitácora de un gasto: cada cambio de estado con su actor (NULL = Sistema).
DECLARE
  v_action TEXT;
  v_notes TEXT;
  v_amount NUMERIC;
BEGIN
  -- Gasto eliminado (2026-12-29): el solicitante puede eliminar uno observado o rechazado por el
  -- gerente. Queda el rastro con su monto y descripción, sin fre_id porque la fila ya no existe.
  -- Un borrador nunca enviado no se registra, y si se borra la solicitud entera no hay dónde anotarlo.
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'borrador'
       AND EXISTS (SELECT 1 FROM public.fund_requests fr WHERE fr.fund_request_id = OLD.fund_request_id) THEN
      INSERT INTO public.fund_request_events
        (fund_request_id, entity, wo_id, action, from_status, actor_staff_id, notes, amount)
      VALUES
        (OLD.fund_request_id, 'expense', OLD.wo_id, 'expense_deleted', OLD.status::text,
         get_my_staff_id(), NULLIF(concat_ws(' · ', OLD.description, OLD.document_number), ''), OLD.amount);
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;

  IF NEW.status = 'pendiente_aprobacion' THEN
    v_action := 'expense_submitted';
  ELSIF NEW.status = 'vencido' THEN
    v_action := 'expense_expired';
  ELSIF NEW.status = 'aprobado_gerente' AND NEW.manager_auto_approved AND NOT OLD.manager_auto_approved THEN
    v_action := 'expense_manager_auto_approved';
  ELSIF NEW.status = 'revisado_asistente' AND NEW.review_auto_approved THEN
    v_action := 'expense_review_auto_approved';
  ELSIF NEW.status = 'rechazado' AND OLD.status = 'aprobado_gerente' THEN
    v_action := 'expense_rejected_by_accounting';
    v_notes := NEW.rejection_reason;
  ELSIF NEW.status = 'aprobado_gerente' AND OLD.status = 'observado' AND OLD.returned_by_assistant THEN
    v_action := 'expense_resubmitted_to_accounting';
  ELSIF NEW.status = 'aprobado_gerente' THEN
    v_action := 'expense_manager_approved';
    v_notes := NEW.manager_notes;
  ELSIF NEW.status = 'observado' AND NEW.returned_by_assistant AND NOT OLD.returned_by_assistant THEN
    v_action := 'expense_returned_by_accounting';
    v_notes := NEW.invoice_observation_notes;
  ELSIF NEW.status = 'observado' THEN
    v_action := 'expense_manager_observed';
    v_notes := NEW.manager_notes;
  ELSIF NEW.status = 'rechazado' THEN
    v_action := 'expense_manager_rejected';
    v_notes := NEW.rejection_reason;
  ELSIF NEW.status = 'revisado_asistente' THEN
    v_action := 'expense_reviewed';
    v_notes := NEW.invoice_observation_notes;
    v_amount := NULLIF(NEW.iva_penalty_amount, 0);
  ELSE
    v_action := 'expense_status_changed';
  END IF;

  INSERT INTO public.fund_request_events
    (fund_request_id, entity, wo_id, fre_id, action, from_status, to_status,
     actor_staff_id, notes, amount)
  VALUES
    (NEW.fund_request_id, 'expense', NEW.wo_id, NEW.fre_id, v_action,
     OLD.status::text, NEW.status::text,
     -- Lo que hace el job de plazos es del sistema aunque la transacción tenga sesión.
     CASE WHEN COALESCE(current_setting('app.fund_deadlines', true), '') = 'on' THEN NULL
          ELSE get_my_staff_id() END,
     v_notes, v_amount);
  RETURN NULL;
END;
$$;


--
--
-- Name: fre_validate_transition(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fre_validate_transition() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_me UUID := get_my_staff_id();
  v_is_requester BOOLEAN;
BEGIN
  IF is_admin() THEN
    RETURN NEW;
  END IF;

  -- Job de plazos (fund_request_run_deadlines): aprobaciones automáticas y vencimientos. La
  -- marca la pone solo esa función, dentro de su propia transacción (set_config local).
  IF COALESCE(current_setting('app.fund_deadlines', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  -- (P1a) Solo Contabilidad puede ENCENDER el flag de devolución.
  -- 2026-07-31: antes bastaba con "no-admin" para bloquear, porque el asistente
  -- contable se modelaba como admin y salía por el RETURN de arriba. Con los roles
  -- reales, devolver un gasto por falta de respaldo lanzaba esta excepción.
  IF NEW.returned_by_assistant AND NOT OLD.returned_by_assistant
     AND NOT public.has_permission('expense_settlement.update') THEN
    RAISE EXCEPTION 'No autorizado a marcar el gasto como devuelto por contabilidad';
  END IF;

  -- Campos de revisión contable: SOLO Contabilidad los toca. Ni gerente ni
  -- solicitante pueden cambiarlos (un iva_penalty_amount forjado se colaría en el
  -- total de la liquidación).
  --
  -- 2026-07-31: antes exigía is_admin(), que se escribió cuando "asistente
  -- contable" se modelaba como admin. Con los roles reales del catálogo, el
  -- Gerente y el Analista de Contabilidad quedaban bloqueados: revisar una factura
  -- lanzaba esta excepción. Ahora se gatea por el permiso de la matriz
  -- (expense_settlement.update = admin, accounting_manager, accounting_analyst).
  IF NOT public.has_permission('expense_settlement.update')
     AND (NEW.reviewed_at          IS DISTINCT FROM OLD.reviewed_at
     OR NEW.reviewed_by_staff_id      IS DISTINCT FROM OLD.reviewed_by_staff_id
     OR NEW.has_invoice_observation   IS DISTINCT FROM OLD.has_invoice_observation
     OR NEW.invoice_observation_notes IS DISTINCT FROM OLD.invoice_observation_notes
     OR NEW.iva_penalty_amount        IS DISTINCT FROM OLD.iva_penalty_amount) THEN
    RAISE EXCEPTION 'Solo contabilidad puede modificar los campos de revisión del gasto';
  END IF;

  -- El gasto NO se puede mover a otra solicitud por UPDATE (ni el solicitante ni
  -- el gerente): cambiaría conteos/liquidación de ambas. El solicitante sí puede
  -- reasignar el `wo_id` dentro de la MISMA solicitud (se valida aparte).
  IF NEW.fund_request_id IS DISTINCT FROM OLD.fund_request_id THEN
    RAISE EXCEPTION 'No se puede mover el gasto a otra solicitud de fondos';
  END IF;

  -- ¿El que actúa es el solicitante (dueño) de la solicitud?
  SELECT (fr.requester_staff_id = v_me) INTO v_is_requester
  FROM public.fund_requests fr
  WHERE fr.fund_request_id = NEW.fund_request_id;

  -- (P1b) Si NO es el solicitante (=> gerente), solo puede tocar columnas de
  -- decisión; los DATOS del gasto quedan inmutables para él.
  IF NOT COALESCE(v_is_requester, false) THEN
    IF NEW.amount           IS DISTINCT FROM OLD.amount
       OR NEW.wo_id            IS DISTINCT FROM OLD.wo_id
       OR NEW.expense_type_id  IS DISTINCT FROM OLD.expense_type_id
       OR NEW.expense_date     IS DISTINCT FROM OLD.expense_date
       OR NEW.expense_date_end IS DISTINCT FROM OLD.expense_date_end
       OR NEW.days             IS DISTINCT FROM OLD.days
       OR NEW.description      IS DISTINCT FROM OLD.description
       OR NEW.document_number  IS DISTINCT FROM OLD.document_number
       OR NEW.supplier_name    IS DISTINCT FROM OLD.supplier_name
       OR NEW.supplier_tax_id  IS DISTINCT FROM OLD.supplier_tax_id
       OR NEW.attachment_url   IS DISTINCT FROM OLD.attachment_url
       OR NEW.currency         IS DISTINCT FROM OLD.currency THEN
      RAISE EXCEPTION 'El gerente no puede modificar los datos del gasto, solo aprobar/observar/rechazar';
    END IF;
  END IF;

  -- Gasto devuelto por Contabilidad (returned_by_assistant): el solicitante puede corregir
  -- TODOS los campos y lo reenvía directo a Contabilidad (decisión S3, 2026-10-08). Antes solo
  -- podía cambiar el respaldo.

  -- ── Validación de transiciones de estado ──
  -- En una edición SIN cambio de estado, un no-admin no puede tocar la metadata
  -- de decisión/envío: esos campos solo cambian en transiciones legítimas (la
  -- decisión del gerente o el reenvío, que SÍ cambian el status). Evita que el
  -- solicitante forje o borre el rastro de aprobación por un UPDATE directo.
  IF NEW.status = OLD.status THEN
    IF NEW.manager_notes      IS DISTINCT FROM OLD.manager_notes
       OR NEW.rejection_reason   IS DISTINCT FROM OLD.rejection_reason
       OR NEW.manager_decided_at IS DISTINCT FROM OLD.manager_decided_at
       OR NEW.submitted_at       IS DISTINCT FROM OLD.submitted_at THEN
      RAISE EXCEPTION 'No autorizado a modificar la metadata de aprobación/envío del gasto';
    END IF;
    RETURN NEW;
  END IF;

  -- Reenvío del solicitante hacia el gerente
  IF NEW.status = 'pendiente_aprobacion'
     AND OLD.status IN ('borrador', 'observado', 'rechazado') THEN
    RETURN NEW;
  END IF;

  -- Reenvío del solicitante DIRECTO al asistente (solo si fue devuelto por él).
  -- La inmutabilidad de datos ya se validó arriba (guard de returned_by_assistant),
  -- así que aquí solo se permite la transición.
  IF NEW.status = 'aprobado_gerente'
     AND OLD.status = 'observado'
     AND OLD.returned_by_assistant THEN
    RETURN NEW;
  END IF;

  -- Decisión del gerente sobre un gasto pendiente
  IF OLD.status = 'pendiente_aprobacion'
     AND NEW.status IN ('aprobado_gerente', 'observado', 'rechazado') THEN
    RETURN NEW;
  END IF;

  -- Decisión de CONTABILIDAD sobre un gasto ya aprobado por el gerente.
  -- 2026-07-31: estas dos transiciones nunca estuvieron en la lista porque solo
  -- las hacía el admin, y el `IF is_admin() THEN RETURN NEW` del inicio se saltaba
  -- toda la validación. Con los roles reales del catálogo hay que declararlas:
  --   revisado_asistente -> factura correcta (useReviewFundRequestExpense)
  --   observado          -> devuelta por falta de respaldo, con returned_by_assistant
  --                         (useReturnFundRequestExpense; el flag lo autoriza P1a)
  --   rechazado          -> rechazado por Contabilidad en los días 4 y 5 (fund_request_expense_review
  --                         'reject'; ya no hay plazo para devolverlo al solicitante).
  IF OLD.status = 'aprobado_gerente'
     AND NEW.status IN ('revisado_asistente', 'observado', 'rechazado')
     AND public.has_permission('expense_settlement.update') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Transición de estado no permitida para el gasto: % -> %', OLD.status, NEW.status;
END;
$$;


--
--
-- Name: fre_validate_wo_in_request(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fre_validate_wo_in_request() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_fr_currency text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.fund_request_work_orders frwo
    WHERE frwo.fund_request_id = NEW.fund_request_id
      AND frwo.wo_id = NEW.wo_id
  ) THEN
    RAISE EXCEPTION 'Work order % is not associated with fund request %', NEW.wo_id, NEW.fund_request_id;
  END IF;

  -- La moneda del gasto debe coincidir con la de la solicitud (la liquidación
  -- suma montos como números planos bajo fr.currency; mezclar monedas corrompe
  -- el saldo). El form siempre manda la moneda de la solicitud, pero por API no.
  SELECT currency INTO v_fr_currency
  FROM public.fund_requests WHERE fund_request_id = NEW.fund_request_id;
  IF NEW.currency IS DISTINCT FROM v_fr_currency THEN
    RAISE EXCEPTION 'La moneda del gasto (%) no coincide con la de la solicitud (%)', NEW.currency, v_fr_currency;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: fund_request_expenses_touch_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_expenses_touch_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;


--
--
-- Name: fund_work_order_expense_summary(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_work_order_expense_summary() RETURNS TABLE(wo_id uuid, engagement_code text, engagement_name text, client_name text, request_count integer, expense_count integer, assigned numeric, spent numeric, in_process numeric, budget numeric)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Detalle de gastos por OT (docs/plan-contabilidad-gastos.md, Fase 5): una fila por OT que tiene
-- solicitudes de fondos en la fase contable. Lo ven el Gerente y el Analista de Contabilidad
-- (V1), que NO tienen work_order.read: por eso es SECURITY DEFINER con su propio portón de
-- permiso, y devuelve solo lo que la pantalla necesita (nada de presupuesto de honorarios ni
-- datos del cliente más allá del nombre).
--   assigned   = lo asignado a la OT en esas solicitudes (fund_request_work_orders).
--   spent      = gastos validados por Contabilidad (revisado_asistente): lo que cuenta en la
--                liquidación.
--   in_process = gastos enviados que todavía no son finales (fund_expense_in_process: pendiente /
--                aprobado por el gerente / observado, y rechazado mientras se pueda corregir).
--   budget     = presupuesto de gastos de la OT (wo_expense_budget), para comparar.
-- Solicitudes consideradas: aprobado_gerente, fondos_entregados, en_liquidacion, cerrado
-- (canceladas fuera).
-- Alcance por sociedad (2026-10-28): para Contabilidad, solo OT de su sociedad y solo solicitudes
-- sin OT de otra sociedad (una mixta no suma en ninguna fila, igual que en la RLS).
BEGIN
  IF NOT public.has_permission('expense_settlement.read') THEN
    RAISE EXCEPTION 'No autorizado a ver los gastos por OT' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH frs AS (
    SELECT fr.fund_request_id, fr.expense_period_month
      FROM public.fund_requests fr
     WHERE fr.status IN ('aprobado_gerente', 'fondos_entregados', 'en_liquidacion', 'cerrado')
       AND fr.fund_request_id NOT IN (SELECT public.my_foreign_fund_request_ids())
  ),
  alloc AS (
    SELECT frw.wo_id,
           count(DISTINCT frw.fund_request_id)::int AS request_count,
           sum(frw.allocated_amount) AS assigned
      FROM public.fund_request_work_orders frw
      JOIN frs ON frs.fund_request_id = frw.fund_request_id
     GROUP BY frw.wo_id
  ),
  exp AS (
    SELECT e.wo_id,
           count(*) FILTER (WHERE e.status NOT IN ('borrador', 'vencido'))::int AS expense_count,
           COALESCE(sum(e.amount) FILTER (WHERE e.status = 'revisado_asistente'), 0) AS spent,
           COALESCE(sum(e.amount) FILTER (WHERE public.fund_expense_in_process(e.status::text, frs.expense_period_month)), 0) AS in_process
      FROM public.fund_request_expenses e
      JOIN frs ON frs.fund_request_id = e.fund_request_id
     GROUP BY e.wo_id
  ),
  bud AS (
    SELECT b.wo_id, sum(b.budgeted_amount) AS budget
      FROM public.wo_expense_budget b
     GROUP BY b.wo_id
  )
  SELECT a.wo_id,
         eng.engagement_code::text,
         eng.engagement_name::text,
         cl.client_legal_name::text,
         a.request_count,
         COALESCE(x.expense_count, 0),
         a.assigned,
         COALESCE(x.spent, 0),
         COALESCE(x.in_process, 0),
         COALESCE(bu.budget, 0)
    FROM alloc a
    JOIN public.work_orders wo ON wo.wo_id = a.wo_id
    JOIN public.engagements eng ON eng.engagement_id = wo.engagement_id
    LEFT JOIN public.clients cl ON cl.client_id = eng.client_id
    LEFT JOIN exp x ON x.wo_id = a.wo_id
    LEFT JOIN bud bu ON bu.wo_id = a.wo_id
   WHERE public.wo_in_my_society_scope(a.wo_id)
   ORDER BY eng.engagement_code;
END;
$$;


--
--
-- Name: fund_work_order_expense_detail(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_work_order_expense_detail(p_wo_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Detalle de UNA OT (Fase 5): totales, sus solicitudes, la lista plana de gastos enviados (con
-- la solicitud de origen, para agrupar en la pantalla) y el presupuesto vs gastado por tipo.
-- Mismo portón y mismo corte de solicitudes que fund_work_order_expense_summary. Los borradores
-- y vencidos no se envían nunca, así que no aparecen.
DECLARE
  v_out jsonb;
BEGIN
  IF NOT public.has_permission('expense_settlement.read') THEN
    RAISE EXCEPTION 'No autorizado a ver los gastos por OT' USING ERRCODE = '42501';
  END IF;
  -- Alcance por sociedad (2026-10-28): corta ANTES de armar el JSON (ni metadatos de una OT ajena).
  PERFORM public.assert_wo_society_scope(p_wo_id);

  WITH frs AS (
    SELECT fr.fund_request_id, fr.request_number, fr.status, fr.requester_staff_id, fr.expense_period_month
      FROM public.fund_requests fr
     WHERE fr.status IN ('aprobado_gerente', 'fondos_entregados', 'en_liquidacion', 'cerrado')
       AND fr.fund_request_id NOT IN (SELECT public.my_foreign_fund_request_ids())
       AND EXISTS (SELECT 1 FROM public.fund_request_work_orders frw
                    WHERE frw.fund_request_id = fr.fund_request_id AND frw.wo_id = p_wo_id)
  ),
  exps AS (
    SELECT e.*, frs.request_number, frs.requester_staff_id, et.expense_name,
           public.fund_expense_in_process(e.status::text, frs.expense_period_month) AS in_process
      FROM public.fund_request_expenses e
      JOIN frs ON frs.fund_request_id = e.fund_request_id
      LEFT JOIN public.expense_types et ON et.expense_type_id = e.expense_type_id
     WHERE e.wo_id = p_wo_id
       AND e.status NOT IN ('borrador', 'vencido')
  ),
  types AS (
    SELECT b.expense_type_id FROM public.wo_expense_budget b WHERE b.wo_id = p_wo_id
    UNION
    SELECT x.expense_type_id FROM exps x
  )
  SELECT jsonb_build_object(
    'work_order', (
      SELECT jsonb_build_object(
        'wo_id', wo.wo_id,
        'engagement_code', eng.engagement_code,
        'engagement_name', eng.engagement_name,
        'client_name', cl.client_legal_name)
        FROM public.work_orders wo
        JOIN public.engagements eng ON eng.engagement_id = wo.engagement_id
        LEFT JOIN public.clients cl ON cl.client_id = eng.client_id
       WHERE wo.wo_id = p_wo_id),
    'totals', jsonb_build_object(
      'assigned', (SELECT COALESCE(sum(frw.allocated_amount), 0)
                     FROM public.fund_request_work_orders frw
                     JOIN frs ON frs.fund_request_id = frw.fund_request_id
                    WHERE frw.wo_id = p_wo_id),
      'spent', (SELECT COALESCE(sum(amount), 0) FROM exps WHERE status = 'revisado_asistente'),
      'in_process', (SELECT COALESCE(sum(amount), 0) FROM exps WHERE in_process),
      'budget', (SELECT COALESCE(sum(budgeted_amount), 0) FROM public.wo_expense_budget
                  WHERE wo_id = p_wo_id)),
    'requests', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'fund_request_id', frs.fund_request_id,
               'request_number', frs.request_number,
               'status', frs.status,
               'requester_name', btrim(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')),
               'allocated_amount', frw.allocated_amount)
             ORDER BY frs.request_number)
        FROM frs
        JOIN public.fund_request_work_orders frw
          ON frw.fund_request_id = frs.fund_request_id AND frw.wo_id = p_wo_id
        LEFT JOIN public.staff s ON s.staff_id = frs.requester_staff_id), '[]'::jsonb),
    'expenses', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'fre_id', x.fre_id,
               'fund_request_id', x.fund_request_id,
               'request_number', x.request_number,
               'requester_staff_id', x.requester_staff_id,
               'requester_name', btrim(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')),
               'expense_date', x.expense_date,
               'expense_date_end', x.expense_date_end,
               'amount', x.amount,
               'currency', x.currency,
               'status', x.status,
               'expense_type_id', x.expense_type_id,
               'expense_type_name', x.expense_name,
               'description', x.description,
               'document_number', x.document_number,
               'supplier_name', x.supplier_name,
               'iva_penalty_amount', x.iva_penalty_amount,
               'manager_auto_approved', x.manager_auto_approved,
               'review_auto_approved', x.review_auto_approved,
               -- Lo decide el servidor (fund_expense_in_process): un rechazado cuenta como "en
               -- proceso" solo hasta la fecha fin, y esa fecha es de la solicitud.
               'in_process', x.in_process)
             ORDER BY x.expense_date DESC, x.fre_id)
        FROM exps x
        LEFT JOIN public.staff s ON s.staff_id = x.requester_staff_id), '[]'::jsonb),
    'budget_by_type', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'expense_type_id', t.expense_type_id,
               'expense_type_name', et.expense_name,
               'budgeted', COALESCE((SELECT sum(b.budgeted_amount) FROM public.wo_expense_budget b
                                      WHERE b.wo_id = p_wo_id
                                        AND b.expense_type_id IS NOT DISTINCT FROM t.expense_type_id), 0),
               'spent', COALESCE((SELECT sum(x.amount) FROM exps x
                                   WHERE x.expense_type_id IS NOT DISTINCT FROM t.expense_type_id
                                     AND x.status = 'revisado_asistente'), 0),
               'in_process', COALESCE((SELECT sum(x.amount) FROM exps x
                                        WHERE x.expense_type_id IS NOT DISTINCT FROM t.expense_type_id
                                          AND x.in_process), 0))
             ORDER BY et.expense_name NULLS LAST)
        FROM types t
        LEFT JOIN public.expense_types et ON et.expense_type_id = t.expense_type_id), '[]'::jsonb)
  ) INTO v_out;

  RETURN v_out;
END;
$$;


--
--
-- Name: fund_today(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_today() RETURNS date
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  -- "Hoy" del calendario de gastos (docs/plan-contabilidad-gastos.md, Fase 3): la fecha de
  -- La Paz, no CURRENT_DATE (la base vive en UTC; de 20:00 a medianoche ya sería mañana).
  -- Las pruebas fijan el día con el GUC app.fund_today, que SOLO se respeta en una sesión de
  -- superusuario (el harness, el SQL Editor). Por la API la sesión es `authenticator`, así que
  -- ningún cliente puede mover la fecha.
  SELECT CASE
           WHEN COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = session_user), false)
                AND NULLIF(current_setting('app.fund_today', true), '') IS NOT NULL
             THEN current_setting('app.fund_today', true)::date
           ELSE (now() AT TIME ZONE 'America/La_Paz')::date
         END;
$$;


--
--
-- Name: fund_request_confirm_settlement(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_confirm_settlement(p_fund_request_id uuid, p_reference text DEFAULT NULL::text, p_notes text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Fase 4 (plan-contabilidad-gastos): Contabilidad confirma que el dinero se movió —el reembolso
-- al empleado se pagó, la devolución se recibió o el descuento se aplicó en planilla— y eso
-- CIERRA la solicitud. Fecha y hora las pone el servidor; el actor sale de la sesión. No se
-- revierte (N6). Reemplaza al "Cerrar" manual: una solicitud con saldo ya no se cierra sin
-- confirmar que el dinero se movió.
DECLARE
  v_status public.fund_request_status;
  v_resolution TEXT;
BEGIN
  IF NOT public.has_permission('fund_disbursement.update') THEN
    RAISE EXCEPTION 'No autorizado a confirmar el movimiento de dinero' USING ERRCODE = '42501';
  END IF;

  SELECT status, settlement_resolution INTO v_status, v_resolution
  FROM public.fund_requests
  WHERE fund_request_id = p_fund_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Solicitud de fondos % no encontrada', p_fund_request_id;
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_fund_request_society_scope(p_fund_request_id);

  IF v_status <> 'en_liquidacion' THEN
    RAISE EXCEPTION 'La solicitud no tiene un movimiento de dinero pendiente (estado %)', v_status;
  END IF;

  IF v_resolution NOT IN ('pago_solicitante', 'devolucion', 'descuento_planilla') THEN
    RAISE EXCEPTION 'La liquidación (%) no tiene movimiento de dinero que confirmar', v_resolution;
  END IF;

  UPDATE public.fund_requests
  SET status = 'cerrado',
      settlement_confirmed_at = now(),
      settlement_confirmed_by_staff_id = get_my_staff_id(),
      settlement_reference = NULLIF(btrim(p_reference), ''),
      settlement_confirmation_notes = NULLIF(btrim(p_notes), ''),
      closed_at = now(),
      closed_by_staff_id = get_my_staff_id()
  WHERE fund_request_id = p_fund_request_id;
END;
$$;


--
--
-- Name: fund_request_deadline(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_deadline(p_month date) RETURNS date
    LANGUAGE sql IMMUTABLE
    AS $$
  -- Fecha fin de la solicitud: día 3 (calendario) del mes siguiente al mes elegido. Último día
  -- para registrar/enviar gastos y para que el gerente los apruebe.
  SELECT (date_trunc('month', p_month) + interval '1 month' + interval '2 days')::date;
$$;


--
--
-- Name: fund_expense_in_process(text, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Un gasto "en proceso": enviado y todavia no final. Incluye el RECHAZADO mientras no vence la
-- fecha fin de su solicitud, porque hasta entonces el solicitante lo corrige y lo reenvia --
-- el mismo criterio con el que fund_request_settle no deja liquidar. Sin el rechazado, el
-- resumen y el detalle por OT mostraban menos plata en camino de la que habia.
CREATE FUNCTION public.fund_expense_in_process(p_status text, p_period_month date) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT p_status IN ('pendiente_aprobacion', 'aprobado_gerente', 'observado')
      OR (p_status = 'rechazado'
          AND public.fund_today() <= public.fund_request_deadline(p_period_month));
$$;


--
--
-- Name: fund_request_review_deadline(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_review_deadline(p_month date) RETURNS date
    LANGUAGE sql IMMUTABLE
    AS $$
  -- Último día para que Contabilidad revise: día 5 del mes siguiente (fecha fin + 2).
  SELECT (date_trunc('month', p_month) + interval '1 month' + interval '4 days')::date;
$$;


--
--
-- Name: fund_request_month_is_selectable(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_month_is_selectable(p_month date) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  -- Meses que se pueden elegir: el actual y hasta 5 más adelante (6 opciones, ronda 5 / T1).
  SELECT p_month IS NOT NULL
     AND p_month = date_trunc('month', p_month)::date
     AND p_month >= date_trunc('month', public.fund_today())::date
     AND p_month <= (date_trunc('month', public.fund_today()) + interval '5 months')::date;
$$;


--
--
-- Name: fund_request_cancel(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_cancel(p_fund_request_id uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_status public.fund_request_status;
BEGIN
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'El motivo de la cancelación es obligatorio';
  END IF;

  SELECT status INTO v_status
  FROM public.fund_requests
  WHERE fund_request_id = p_fund_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Solicitud de fondos % no encontrada', p_fund_request_id;
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_fund_request_society_scope(p_fund_request_id);

  -- Admin: cualquier estado no terminal. Contabilidad (los dos roles): solo la fase contable,
  -- que es lo que ve (fr_accounting_sees).
  IF is_admin() THEN
    IF v_status IN ('borrador', 'cerrado', 'cancelado') THEN
      RAISE EXCEPTION 'La solicitud no se puede cancelar en su estado actual (%)', v_status;
    END IF;
  ELSIF public.has_permission('fund_disbursement.update') THEN
    IF v_status NOT IN ('aprobado_gerente', 'fondos_entregados', 'en_liquidacion') THEN
      RAISE EXCEPTION 'La solicitud no se puede cancelar en su estado actual (%)', v_status;
    END IF;
  ELSE
    RAISE EXCEPTION 'No autorizado a cancelar esta solicitud' USING ERRCODE = '42501';
  END IF;

  UPDATE public.fund_requests
  SET status = 'cancelado',
      rejection_reason = btrim(p_reason),
      cancelled_at = now(),
      cancelled_by_staff_id = get_my_staff_id(),
      cancelled_from_status = v_status
  WHERE fund_request_id = p_fund_request_id;
END;
$$;


--
--
-- Name: fund_request_disburse(uuid, numeric, text, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_disburse(p_fund_request_id uuid, p_amount numeric, p_notes text DEFAULT NULL::text, p_new_month date DEFAULT NULL::date) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_status public.fund_request_status;
  v_total NUMERIC;
  v_month DATE;
  v_start DATE;
BEGIN
  IF NOT public.has_permission('fund_disbursement.update') THEN
    RAISE EXCEPTION 'No autorizado a desembolsar' USING ERRCODE = '42501';
  END IF;

  SELECT status, total_requested_amount, expense_period_month,
         COALESCE(expense_start_month, expense_period_month)
    INTO v_status, v_total, v_month, v_start
  FROM public.fund_requests
  WHERE fund_request_id = p_fund_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Solicitud de fondos % no encontrada', p_fund_request_id;
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_fund_request_society_scope(p_fund_request_id);

  IF v_status <> 'aprobado_gerente' THEN
    RAISE EXCEPTION 'La solicitud no se puede desembolsar en su estado actual (%)', v_status;
  END IF;

  -- Calendario (U1): con la fecha fin vencida el solicitante no tendría plazo para rendir, así
  -- que no se desembolsa sin elegir un mes nuevo. El mes nuevo también se acepta sin vencer.
  IF p_new_month IS NOT NULL THEN
    IF NOT public.fund_request_month_is_selectable(p_new_month) THEN
      RAISE EXCEPTION 'El mes elegido (%) no es válido: debe ser el actual o hasta 5 meses adelante', p_new_month;
    END IF;
    v_month := p_new_month;
  ELSIF public.fund_today() > public.fund_request_deadline(v_month) THEN
    RAISE EXCEPTION 'La fecha fin de la solicitud (%) ya venció; elija un mes nuevo para desembolsar',
      public.fund_request_deadline(v_month);
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 OR round(p_amount, 2) > round(v_total, 2) THEN
    RAISE EXCEPTION 'El monto a desembolsar debe ser mayor a 0 y no superar lo solicitado (%)', v_total;
  END IF;

  -- Mes original: si el desembolso cambia el mes, el solicitante conserva la fecha "Del" desde el
  -- 1.º del mes que eligió (gastos hechos antes, con dinero propio). NULL = igual al mes elegido.
  v_start := LEAST(v_start, v_month);

  -- El actor sale de la sesión, nunca del cliente.
  UPDATE public.fund_requests
  SET status = 'fondos_entregados',
      expense_period_month = v_month,
      expense_start_month = NULLIF(v_start, v_month),
      total_disbursed_amount = round(p_amount, 2),
      disbursed_at = now(),
      disbursed_by_staff_id = get_my_staff_id(),
      accounting_notes = NULLIF(btrim(p_notes), '')
  WHERE fund_request_id = p_fund_request_id;
END;
$$;


--
--
-- Name: fund_request_expense_review(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_expense_review(p_fre_id uuid, p_decision text, p_notes text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_status public.fund_request_expense_status;
  v_amount NUMERIC;
  v_fr_status public.fund_request_status;
  v_month DATE;
  v_today DATE := public.fund_today();
  v_notes TEXT := NULLIF(btrim(p_notes), '');
BEGIN
  IF NOT public.has_permission('expense_settlement.update') THEN
    RAISE EXCEPTION 'No autorizado a revisar gastos' USING ERRCODE = '42501';
  END IF;

  SELECT fre.status, fre.amount, fr.status, fr.expense_period_month
    INTO v_status, v_amount, v_fr_status, v_month
  FROM public.fund_request_expenses fre
  JOIN public.fund_requests fr ON fr.fund_request_id = fre.fund_request_id
  WHERE fre.fre_id = p_fre_id
  FOR UPDATE OF fre;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gasto % no encontrado', p_fre_id;
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_fund_request_society_scope(
    (SELECT fre.fund_request_id FROM public.fund_request_expenses fre WHERE fre.fre_id = p_fre_id));

  IF v_fr_status <> 'fondos_entregados' THEN
    RAISE EXCEPTION 'La solicitud no admite revisión de gastos en su estado actual (%)', v_fr_status;
  END IF;

  IF v_status <> 'aprobado_gerente' THEN
    RAISE EXCEPTION 'El gasto no está esperando revisión de contabilidad (estado %)', v_status;
  END IF;

  IF p_decision IN ('incorrect', 'return', 'reject') AND v_notes IS NULL THEN
    RAISE EXCEPTION 'La observación es obligatoria';
  END IF;

  -- Calendario (Fase 3): Contabilidad revisa hasta el día 5. Hasta la fecha fin (día 3) puede
  -- devolver para que el solicitante corrija; en los días 4 y 5 ya nadie podría corregirlo, así
  -- que en lugar de devolver, rechaza.
  IF v_today > public.fund_request_review_deadline(v_month) THEN
    RAISE EXCEPTION 'Venció el plazo de revisión (%); el sistema ya aprobó los gastos pendientes',
      public.fund_request_review_deadline(v_month);
  END IF;
  IF p_decision = 'return' AND v_today > public.fund_request_deadline(v_month) THEN
    RAISE EXCEPTION 'Pasada la fecha fin (%) ya no se puede devolver el gasto; corresponde aprobarlo o rechazarlo',
      public.fund_request_deadline(v_month);
  END IF;
  IF p_decision = 'reject' AND v_today <= public.fund_request_deadline(v_month) THEN
    RAISE EXCEPTION 'Hasta la fecha fin (%) el gasto se devuelve al solicitante para que lo corrija',
      public.fund_request_deadline(v_month);
  END IF;

  IF p_decision = 'correct' THEN
    UPDATE public.fund_request_expenses
    SET status = 'revisado_asistente',
        reviewed_at = now(),
        reviewed_by_staff_id = get_my_staff_id(),
        has_invoice_observation = false,
        invoice_observation_notes = NULL,
        iva_penalty_amount = 0
    WHERE fre_id = p_fre_id;
  ELSIF p_decision = 'incorrect' THEN
    -- Factura incorrecta: se valida igual, con penalidad del 13% (IVA) sobre el monto.
    UPDATE public.fund_request_expenses
    SET status = 'revisado_asistente',
        reviewed_at = now(),
        reviewed_by_staff_id = get_my_staff_id(),
        has_invoice_observation = true,
        invoice_observation_notes = v_notes,
        iva_penalty_amount = round(v_amount * 0.13, 2)
    WHERE fre_id = p_fre_id;
  ELSIF p_decision = 'return' THEN
    -- Sin respaldo: vuelve al solicitante, que lo reenvía directo a contabilidad.
    UPDATE public.fund_request_expenses
    SET status = 'observado',
        returned_by_assistant = true,
        has_invoice_observation = false,
        invoice_observation_notes = v_notes,
        iva_penalty_amount = 0
    WHERE fre_id = p_fre_id;
  ELSIF p_decision = 'reject' THEN
    -- Días 4 y 5: el gasto no se acepta y no cuenta como gastado.
    UPDATE public.fund_request_expenses
    SET status = 'rechazado',
        reviewed_at = now(),
        reviewed_by_staff_id = get_my_staff_id(),
        rejection_reason = v_notes,
        has_invoice_observation = false,
        iva_penalty_amount = 0
    WHERE fre_id = p_fre_id;
  ELSE
    RAISE EXCEPTION 'Decisión de revisión no válida: %', p_decision;
  END IF;
END;
$$;


--
--
-- Name: fund_request_run_deadlines(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_run_deadlines(p_today date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Job diario de plazos (Fase 3.8). Corre a las 00:05 de La Paz, o sea cuando el día anterior
-- ya terminó. Sobre solicitudes con fondos entregados:
--   · fecha fin (día 3) pasada: lo que el gerente no aprobó se aprueba solo; borradores y
--     gastos observados/devueltos sin reenviar quedan vencidos.
--   · fecha fin pasada sin NINGÚN gasto registrado: se avisa al solicitante, una vez por fecha fin.
--   · fin de revisión (día 5) pasado: lo que Contabilidad no revisó se aprueba solo, como
--     factura correcta y sin penalidad (U4). La solicitud queda lista para liquidar.
-- Es idempotente: cada UPDATE filtra por el estado de origen. La bitácora registra todo con
-- actor NULL (= Sistema). `p_today` solo existe para las pruebas.
DECLARE
  v_today DATE := COALESCE(p_today, public.fund_today());
  v_mgr INT := 0;
  v_exp INT := 0;
  v_rev INT := 0;
  v_none INT := 0;
  v_rows JSONB;
  v_item JSONB;
  v_fr UUID;
BEGIN
  -- p_today mueve el calendario: aprobaría y vencería todo con una fecha futura. Solo se acepta en
  -- una sesión de superusuario (el harness de pruebas), la misma regla que fund_today(). El job
  -- diario la llama sin argumento. Además, ningún rol de API la ejecuta (cero_06).
  IF p_today IS NOT NULL
     AND NOT COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = session_user), false) THEN
    RAISE EXCEPTION 'p_today solo se admite en pruebas' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.fund_deadlines', 'on', true);

  -- Cada paso junta lo que cambió por solicitud (y los gerentes de las OT afectadas) para
  -- mandar UN aviso por solicitud y audiencia (notificaciones_03, Fase 3.9).
  WITH upd AS (
    UPDATE public.fund_request_expenses fre
       SET status = 'aprobado_gerente',
           manager_decided_at = now(),
           manager_auto_approved = true
      FROM public.fund_requests fr
     WHERE fr.fund_request_id = fre.fund_request_id
       AND fr.status = 'fondos_entregados'
       AND fre.status = 'pendiente_aprobacion'
       AND v_today > public.fund_request_deadline(fr.expense_period_month)
    RETURNING fre.fund_request_id, fre.wo_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('fr', g.fund_request_id, 'n', g.n, 'mgrs', g.mgrs)), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT u.fund_request_id, count(*) AS n,
                 array_remove(array_agg(DISTINCT frw.manager_staff_id), NULL) AS mgrs
            FROM upd u
            LEFT JOIN public.fund_request_work_orders frw
              ON frw.fund_request_id = u.fund_request_id AND frw.wo_id = u.wo_id
           GROUP BY u.fund_request_id) g;
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_rows) LOOP
    v_mgr := v_mgr + (v_item->>'n')::int;
    PERFORM public.notif_emit_fund_auto_approval('fund.expense.manager_auto_approved',
              (v_item->>'fr')::uuid, (v_item->>'n')::int,
              ARRAY(SELECT jsonb_array_elements_text(v_item->'mgrs'))::uuid[]);
  END LOOP;

  WITH upd AS (
    UPDATE public.fund_request_expenses fre
       SET status = 'vencido'
      FROM public.fund_requests fr
     WHERE fr.fund_request_id = fre.fund_request_id
       AND fr.status = 'fondos_entregados'
       AND fre.status IN ('borrador', 'observado')
       AND v_today > public.fund_request_deadline(fr.expense_period_month)
    RETURNING fre.fund_request_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('fr', g.fund_request_id, 'n', g.n)), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT fund_request_id, count(*) AS n FROM upd GROUP BY fund_request_id) g;
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_rows) LOOP
    v_exp := v_exp + (v_item->>'n')::int;
    PERFORM public.notif_emit_fund_expired((v_item->>'fr')::uuid, (v_item->>'n')::int);
  END LOOP;

  -- Sin ningún gasto no hay filas que vencer, pero el solicitante también se queda sin plazo. Se
  -- busca hasta el fin de revisión por si el job no corrió el primer día; el aviso previo se
  -- compara por fecha fin, para avisar de nuevo si la solicitud se pasó a otro mes.
  FOR v_fr IN
    SELECT fr.fund_request_id
      FROM public.fund_requests fr
     WHERE fr.status = 'fondos_entregados'
       AND v_today > public.fund_request_deadline(fr.expense_period_month)
       AND v_today <= public.fund_request_review_deadline(fr.expense_period_month)
       AND NOT EXISTS (SELECT 1 FROM public.fund_request_expenses e
                        WHERE e.fund_request_id = fr.fund_request_id)
       AND NOT EXISTS (SELECT 1 FROM public.notifications n
                        WHERE n.type_key = 'fund.expense.expired'
                          AND n.recipient_staff_id = fr.requester_staff_id
                          AND n.entity_id = fr.fund_request_id::text
                          AND n.payload->>'deadline' = public.fund_request_deadline(fr.expense_period_month)::text)
  LOOP
    v_none := v_none + 1;
    PERFORM public.notif_emit_fund_expired(v_fr, 0);
  END LOOP;

  WITH upd AS (
    UPDATE public.fund_request_expenses fre
       SET status = 'revisado_asistente',
           reviewed_at = now(),
           reviewed_by_staff_id = NULL,
           has_invoice_observation = false,
           invoice_observation_notes = NULL,
           iva_penalty_amount = 0,
           review_auto_approved = true
      FROM public.fund_requests fr
     WHERE fr.fund_request_id = fre.fund_request_id
       AND fr.status = 'fondos_entregados'
       AND fre.status = 'aprobado_gerente'
       AND v_today > public.fund_request_review_deadline(fr.expense_period_month)
    RETURNING fre.fund_request_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('fr', g.fund_request_id, 'n', g.n)), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT fund_request_id, count(*) AS n FROM upd GROUP BY fund_request_id) g;
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_rows) LOOP
    v_rev := v_rev + (v_item->>'n')::int;
    PERFORM public.notif_emit_fund_auto_approval('fund.expense.review_auto_approved',
              (v_item->>'fr')::uuid, (v_item->>'n')::int,
              ARRAY(SELECT staff_id FROM public.notif_fund_request_managers((v_item->>'fr')::uuid)));
  END LOOP;

  PERFORM set_config('app.fund_deadlines', '', true);

  RETURN jsonb_build_object('manager_auto_approved', v_mgr, 'expired', v_exp,
                            'review_auto_approved', v_rev, 'no_expenses', v_none);
END;
$$;

-- Trabajo programado: diario 04:05 UTC = 00:05 America/La_Paz. Mismo guard defensivo que
-- finalize-engagements (sin pg_cron, como en el harness, no se agenda).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'fund-request-deadlines') THEN
      PERFORM cron.unschedule('fund-request-deadlines');
    END IF;
    PERFORM cron.schedule(
      'fund-request-deadlines',
      '5 4 * * *',
      $cron$SELECT public.fund_request_run_deadlines();$cron$
    );
  END IF;
END $$;


--
--
-- Name: fund_request_save_edit(uuid, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_save_edit(p_fund_request_id uuid, p_fields jsonb, p_allocations jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Header: solo las columnas presentes en el jsonb (las demás se conservan).
  IF p_fields IS NOT NULL AND p_fields <> '{}'::jsonb THEN
    UPDATE public.fund_requests SET
      total_requested_amount =
        CASE WHEN p_fields ? 'total_requested_amount'
             THEN (p_fields->>'total_requested_amount')::NUMERIC
             ELSE total_requested_amount END,
      currency =
        CASE WHEN p_fields ? 'currency'
             THEN p_fields->>'currency'
             ELSE currency END,
      purpose =
        CASE WHEN p_fields ? 'purpose'
             THEN p_fields->>'purpose'
             ELSE purpose END,
      expense_period_month =
        CASE WHEN p_fields ? 'expense_period_month'
             THEN (p_fields->>'expense_period_month')::DATE
             ELSE expense_period_month END
    WHERE fund_request_id = p_fund_request_id;
  END IF;

  -- OTs: reemplazo completo (delete + insert) solo si se proveen.
  IF p_allocations IS NOT NULL THEN
    DELETE FROM public.fund_request_work_orders
    WHERE fund_request_id = p_fund_request_id;

    IF jsonb_array_length(p_allocations) > 0 THEN
      INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
      SELECT
        p_fund_request_id,
        (a->>'wo_id')::UUID,
        (a->>'allocated_amount')::NUMERIC
      FROM jsonb_array_elements(p_allocations) AS a;
    END IF;
  END IF;
END;
$$;


--
--
-- Name: fund_request_settle(uuid, text, numeric, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_settle(p_fund_request_id uuid, p_resolution text, p_amount numeric, p_notes text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_status public.fund_request_status;
  v_disbursed NUMERIC;
  v_spent NUMERIC;
  v_iva NUMERIC;
  v_balance NUMERIC;
  v_amount NUMERIC;
BEGIN
  IF NOT public.has_permission('expense_settlement.update') THEN
    RAISE EXCEPTION 'No autorizado a liquidar' USING ERRCODE = '42501';
  END IF;

  SELECT status, total_disbursed_amount INTO v_status, v_disbursed
  FROM public.fund_requests
  WHERE fund_request_id = p_fund_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Solicitud de fondos % no encontrada', p_fund_request_id;
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_fund_request_society_scope(p_fund_request_id);

  IF v_status <> 'fondos_entregados' THEN
    RAISE EXCEPTION 'La solicitud no se puede liquidar en su estado actual (%)', v_status;
  END IF;

  -- Gastos a medio camino impiden liquidar (mismo criterio que unfinishedExpenses en la UI).
  -- `vencido` es final. `rechazado` solo bloquea hasta la fecha fin: después ya nadie lo corrige.
  IF EXISTS (
    SELECT 1 FROM public.fund_request_expenses fre
    JOIN public.fund_requests fr ON fr.fund_request_id = fre.fund_request_id
    WHERE fre.fund_request_id = p_fund_request_id
      AND (fre.status IN ('borrador', 'pendiente_aprobacion', 'aprobado_gerente', 'observado')
           OR (fre.status = 'rechazado'
               AND public.fund_today() <= public.fund_request_deadline(fr.expense_period_month)))
  ) THEN
    RAISE EXCEPTION 'Hay gastos sin finalizar; no se puede liquidar';
  END IF;

  -- Sin gastos todavía no se liquida: hasta la fecha fin el solicitante puede registrarlos. Al
  -- vencer, se liquida igual (devolución total). Mismo criterio que expensePhase en la UI.
  IF NOT EXISTS (SELECT 1 FROM public.fund_request_expenses WHERE fund_request_id = p_fund_request_id)
     AND public.fund_today() <= (SELECT public.fund_request_deadline(expense_period_month)
                                   FROM public.fund_requests
                                  WHERE fund_request_id = p_fund_request_id) THEN
    RAISE EXCEPTION 'La solicitud todavía no tiene gastos; se liquida cuando estén revisados o al vencer la fecha fin';
  END IF;

  -- El snapshot se calcula AQUÍ, no lo manda el cliente: solo lo validado cuenta como gastado.
  SELECT COALESCE(SUM(amount), 0), COALESCE(SUM(iva_penalty_amount), 0)
  INTO v_spent, v_iva
  FROM public.fund_request_expenses
  WHERE fund_request_id = p_fund_request_id
    AND status = 'revisado_asistente';

  v_balance := round(v_disbursed - v_spent, 2);

  -- La resolución debe corresponder al signo del saldo (> 0 sobró, < 0 gastó de más).
  IF v_balance = 0 THEN
    IF p_resolution <> 'sin_saldo' THEN
      RAISE EXCEPTION 'Sin saldo, la resolución debe ser sin_saldo (recibido %)', p_resolution;
    END IF;
    v_amount := 0;
  ELSE
    IF v_balance < 0 AND p_resolution <> 'pago_solicitante' THEN
      RAISE EXCEPTION 'Saldo a favor del solicitante, la resolución debe ser pago_solicitante (recibido %)', p_resolution;
    END IF;
    IF v_balance > 0 AND p_resolution NOT IN ('devolucion', 'descuento_planilla') THEN
      RAISE EXCEPTION 'Saldo a favor de la firma, la resolución debe ser devolucion o descuento_planilla (recibido %)', p_resolution;
    END IF;
    -- El monto ES el saldo: lo que hay que devolver o reembolsar sale de lo desembolsado menos
    -- lo gastado validado, que se calcula aca. Antes se aceptaba cualquier monto (hasta 0), y
    -- la solicitud podia cerrarse con un movimiento que no saldaba lo registrado. El cliente
    -- lo sigue mandando, pero solo como confirmacion de lo que vio.
    v_amount := abs(v_balance);
    IF p_amount IS NULL OR round(p_amount, 2) <> v_amount THEN
      RAISE EXCEPTION 'El monto de la resolución debe ser igual al saldo (%)', v_amount;
    END IF;
  END IF;

  -- Fase 4: sin saldo no hay dinero que mover, así que la liquidación cierra la solicitud. Con
  -- saldo queda en `en_liquidacion` = "esperando el movimiento de dinero" hasta que Contabilidad
  -- lo confirme (fund_request_confirm_settlement).
  UPDATE public.fund_requests
  SET status = CASE WHEN p_resolution = 'sin_saldo' THEN 'cerrado'::public.fund_request_status
                    ELSE 'en_liquidacion'::public.fund_request_status END,
      closed_at = CASE WHEN p_resolution = 'sin_saldo' THEN now() ELSE closed_at END,
      closed_by_staff_id = CASE WHEN p_resolution = 'sin_saldo' THEN get_my_staff_id()
                                ELSE closed_by_staff_id END,
      settlement_total_spent = v_spent,
      settlement_balance = v_balance,
      settlement_iva_total = v_iva,
      settlement_resolution = p_resolution,
      settlement_amount = v_amount,
      settlement_notes = NULLIF(btrim(p_notes), ''),
      settled_at = now(),
      settled_by_staff_id = get_my_staff_id()
  WHERE fund_request_id = p_fund_request_id;
END;
$$;


--
--
-- Name: fund_request_submit(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_request_submit(p_fund_request_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_requester UUID;
  v_status public.fund_request_status;
  v_total NUMERIC;
  v_alloc NUMERIC;
BEGIN
  SELECT requester_staff_id, status, total_requested_amount
  INTO v_requester, v_status, v_total
  FROM public.fund_requests
  WHERE fund_request_id = p_fund_request_id;

  IF v_requester IS NULL THEN
    RAISE EXCEPTION 'Solicitud de fondos % no encontrada', p_fund_request_id;
  END IF;

  -- Solo el solicitante (o admin) puede enviar.
  IF NOT (is_admin() OR v_requester = get_my_staff_id()) THEN
    RAISE EXCEPTION 'No autorizado a enviar esta solicitud';
  END IF;

  -- Solo desde un estado editable (borrador / observado / rechazado).
  IF v_status NOT IN ('borrador', 'observado', 'rechazado') THEN
    RAISE EXCEPTION 'La solicitud no se puede enviar en su estado actual (%)', v_status;
  END IF;

  -- Alcance por sociedad (2026-10-28): todas las OT de la solicitud deben ser de la sociedad del
  -- SOLICITANTE (no del que envia: un admin puede actuar por el). El trigger de la relacion OT-solicitud
  -- lo exige al armarla; aqui se revalida por si algo cambio despues del alta.
  --
  -- Carrera con un cambio de sociedad del encargo (review del PR, 2026-10-28): antes de revisar se
  -- bloquean en modo compartido los encargos de sus OT. El UPDATE de society_id toma el bloqueo de fila
  -- del encargo, que choca con FOR SHARE. Si el admin cambio primero, este envio espera y revisa la
  -- sociedad NUEVA; si el envio va primero, el cambio espera y engagements_guard_society_change ya ve la
  -- solicitud enviada y lo rechaza. Orden fijo por engagement_id para no cruzar bloqueos.
  PERFORM 1
    FROM public.engagements e
    JOIN public.work_orders wo ON wo.engagement_id = e.engagement_id
    JOIN public.fund_request_work_orders frwo ON frwo.wo_id = wo.wo_id
   WHERE frwo.fund_request_id = p_fund_request_id
   ORDER BY e.engagement_id
     FOR SHARE OF e;
  PERFORM public.fund_request_assert_requester_society(p_fund_request_id, NULL);
  -- BUG 0923-202: el solicitante debe seguir pudiendo pedir fondos contra cada encargo de la solicitud (un
  -- borrador armado antes de perder el lugar en el equipo o la asignacion no llega a aprobacion).
  PERFORM public.fund_request_assert_requester_engagement(p_fund_request_id, NULL);

  -- Debe tener al menos una OT; si no, nadie podría aprobarla.
  SELECT COALESCE(SUM(allocated_amount), 0)
  INTO v_alloc
  FROM public.fund_request_work_orders
  WHERE fund_request_id = p_fund_request_id;

  IF v_alloc = 0 AND NOT EXISTS (
    SELECT 1 FROM public.fund_request_work_orders
    WHERE fund_request_id = p_fund_request_id
  ) THEN
    RAISE EXCEPTION 'La solicitud no tiene OTs asignadas; no se puede enviar a aprobación';
  END IF;

  -- La suma de las asignaciones por OT debe cuadrar con el monto solicitado.
  -- (El form ya lo valida, pero por API directa podría enviarse descuadrada.)
  IF round(v_alloc, 2) <> round(COALESCE(v_total, 0), 2) THEN
    RAISE EXCEPTION 'La suma de las OTs (%) no coincide con el monto solicitado (%)', v_alloc, v_total;
  END IF;

  -- Todas las OTs asignadas deben estar en estado 'Approved'; si alguna fue
  -- des-aprobada o rechazada después de haber sido asignada, se rechaza el envío.
  IF EXISTS (
    SELECT 1
    FROM public.fund_request_work_orders frwo
    JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
    WHERE frwo.fund_request_id = p_fund_request_id
      AND wo.approval_status IS DISTINCT FROM 'Approved'
  ) THEN
    RAISE EXCEPTION 'Una o más OTs asignadas ya no estan en estado Approved; no se puede enviar a aprobacion';
  END IF;

  -- FEAT 0602-135: el estado efectivo del encargo debe seguir admitiendo solicitudes
  -- (4 Aprobado / 5 Emergencia) al momento de ENVIAR. El trigger de INSERT ya bloquea
  -- asignaciones nuevas, pero una asignación creada mientras el encargo estaba activo y
  -- luego Congelado(9)/Finalizado(7)/Cancelado(6)/Rechazado(8) llegaría hasta aquí.
  IF EXISTS (
    SELECT 1
    FROM public.fund_request_work_orders frwo
    JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
    WHERE frwo.fund_request_id = p_fund_request_id
      AND (NOT public.engagement_allows_hours_or_requests(wo.engagement_id)
           OR NOT EXISTS (SELECT 1 FROM public.engagements e WHERE e.engagement_id=wo.engagement_id
                           AND (COALESCE(e.funcion,1)=1 OR e.work_order_required)))
  ) THEN
    RAISE EXCEPTION 'Una o más OTs pertenecen a un encargo que ya no admite solicitudes (congelado/finalizado/cancelado)';
  END IF;

  -- Reset de las OTs a 'pendiente' (en reenvío todas vuelven a requerir
  -- aprobación). Dispara el rollup, que puede mover la solicitud a
  -- 'pendiente_aprobacion'; el update siguiente fija submitted_at y limpia.
  -- Marca transaccional para que el guard `fr_wo_guard_approval_cols` permita
  -- el reset SOLO desde este RPC (un UPDATE directo por API no lleva el flag).
  PERFORM set_config('app.fr_submitting', 'on', true);

  UPDATE public.fund_request_work_orders
  SET approval_status = 'pendiente',
      manager_notes = NULL,
      rejection_reason = NULL,
      manager_decided_at = NULL
  WHERE fund_request_id = p_fund_request_id;

  UPDATE public.fund_requests
  SET status = 'pendiente_aprobacion',
      submitted_at = now(),
      rejection_reason = NULL,
      manager_notes = NULL
  WHERE fund_request_id = p_fund_request_id;
END;
$$;


--
--
-- Name: fund_requests_enforce_bob(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_requests_enforce_bob() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.currency IS DISTINCT FROM 'BOB' THEN
      RAISE EXCEPTION 'Las solicitudes de fondos se registran en BOB (recibido: %)', NEW.currency;
    END IF;
  -- En UPDATE solo se valida cuando la moneda CAMBIA: así una fila legacy en USD
  -- puede seguir aprobándose, desembolsándose, liquidándose y cerrándose.
  ELSIF NEW.currency IS DISTINCT FROM OLD.currency
        AND NEW.currency IS DISTINCT FROM 'BOB' THEN
    RAISE EXCEPTION 'No se puede cambiar la moneda de la solicitud a % (solo BOB)', NEW.currency;
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: fund_requests_touch_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fund_requests_touch_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;


--
--
-- Name: get_all_user_roles(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_all_user_roles() RETURNS TABLE(role_id uuid, user_id uuid, email text, role public.app_role, role_key text, staff_name text, created_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT
    ur.id AS role_id,
    ur.user_id,
    au.email::text,
    ur.role,
    ur.role_key,
    COALESCE(s.first_name || ' ' || s.last_name, NULL) AS staff_name,
    ur.created_at
  FROM user_roles ur
  JOIN auth.users au ON ur.user_id = au.id
  LEFT JOIN staff s ON s.auth_user_id = au.id
  WHERE public.has_permission('user_role.read')
  ORDER BY ur.created_at DESC;
$$;


--
--
-- Name: get_approvable_pairs(uuid[], uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_approvable_pairs(p_period_ids uuid[], p_engagement_ids uuid[]) RETURNS TABLE(period_id uuid, engagement_id uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_count integer;
  i integer;
begin
  v_count := array_length(p_period_ids, 1);
  if v_count is null or v_count <> coalesce(array_length(p_engagement_ids, 1), 0) then
    return;
  end if;

  for i in 1..v_count loop
    if public.can_approve_timesheet_line(auth.uid(), p_period_ids[i], p_engagement_ids[i]) then
      period_id := p_period_ids[i];
      engagement_id := p_engagement_ids[i];
      return next;
    end if;
  end loop;
end;
$$;


--
--
-- Name: get_engagement_team_candidates(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_engagement_team_candidates() RETURNS TABLE(staff_id uuid, display_name text, candidate_group text, practica_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT s.staff_id,
         (s.first_name || ' ' || s.last_name)::text AS display_name,
         -- Solo el ROL BASE de cada nivel (decisión de negocio 2026-08-17). Fuera:
         -- senior_partner, risk_partner, risk_supervisor, it_security_manager,
         -- accounting_*, hr_*, collections_analyst, sqr, assistant, viewer y admin.
         -- Este CASE está espejado en src/lib/engagementTeamCandidates.ts
         -- (ROLE_KEY_TO_GROUP); si se toca uno, tocar el otro.
         CASE ur.role_key
           WHEN 'partner'       THEN 'partner_director'
           WHEN 'director'      THEN 'partner_director'
           WHEN 'manager'       THEN 'manager'
           WHEN 'senior'        THEN 'encargado'
           WHEN 'semisenior'    THEN 'encargado'
           WHEN 'ita_manager'   THEN 'specialist_it'
           WHEN 'ita_senior'    THEN 'specialist_it'
           WHEN 'ita_assistant' THEN 'specialist_it'
           WHEN 'tax_manager'   THEN 'specialist_tax'
           WHEN 'tax_senior'    THEN 'specialist_tax'
           WHEN 'tax_assistant' THEN 'specialist_tax'
         END AS candidate_group,
         -- El cliente refina por el servicio del encargo sin volver a pedir datos.
         s.practica_id
    FROM public.staff s
    -- INNER JOIN: excluye al personal sin cuenta vinculada (staff.auth_user_id es nullable
    -- por diseño — se vincula por email vía trigger) y, con el IN de abajo, a quien tenga
    -- role_key NULL. Es el comportamiento decidido: sin rol asignado no hay elegibilidad.
    JOIN public.user_roles ur          ON ur.user_id  = s.auth_user_id
    JOIN public.authorization_roles ar ON ar.role_key = ur.role_key
   WHERE (public.has_permission('engagement.create')
          OR public.has_permission('engagement.update'))
     AND s.is_active
     AND s.deleted_at IS NULL
     AND ar.is_active
     AND ur.role_key IN ('partner','director','manager','senior','semisenior',
                         'ita_manager','ita_senior','ita_assistant',
                         'tax_manager','tax_senior','tax_assistant')
   ORDER BY s.last_name, s.first_name;
$$;


--
--
-- Name: FUNCTION get_engagement_team_candidates(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_engagement_team_candidates() IS 'BUG 0722-162: candidatos elegibles por campo del bloque Equipo del encargo. Agrupa role_key en 5 grupos de candidatura (partner_director, manager, encargado, specialist_it, specialist_tax) y NO expone email, auth_user_id ni el role_key crudo. Gateada por engagement.create OR engagement.update, así que cubre creación y edición con un solo RPC.';


--
--
-- Name: get_line_approver(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_line_approver(p_staff_id uuid, p_engagement_id uuid) RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_engagement record;
begin
  if public.is_auto_approved_category(p_staff_id) then
    return null;
  end if;

  select manager_id, partner_id into v_engagement
  from engagements
  where engagement_id = p_engagement_id;

  return coalesce(v_engagement.manager_id, v_engagement.partner_id);
end;
$$;


--
--
-- Name: get_my_authorization_context(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_authorization_context() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select jsonb_build_object(
    'role_key', (select role_key from public.user_roles where user_id = auth.uid() limit 1),
    'permissions', coalesce((
      select jsonb_object_agg(rp.permission_key, rp.scope_key)
      from public.user_roles ur
      join public.authorization_role_permissions rp on rp.role_key = ur.role_key
      where ur.user_id = auth.uid()
    ), '{}'::jsonb)
  );
$$;


--
--
-- Name: get_my_pending_hours(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_pending_hours(p_staff_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_hire_date date;
  v_end_date date;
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
BEGIN
  SELECT s.hire_date, s.weekly_capacity_hours, s.termination_date, s.city
  INTO v_hire_date, v_capacity, v_end_date, v_staff_city
  FROM public.staff s WHERE s.staff_id = p_staff_id;

  IF v_hire_date IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  v_end_date := LEAST(COALESCE(v_end_date, CURRENT_DATE), CURRENT_DATE);
  v_daily := COALESCE(v_capacity, 40) / 5.0;

  -- Start from Monday of hire_date's week
  v_cursor := v_hire_date - (EXTRACT(ISODOW FROM v_hire_date)::int - 1);

  WHILE v_cursor <= v_end_date LOOP
    v_week_end := v_cursor + 4;  -- Friday

    -- Skip current/incomplete week (ascending order, so EXIT is safe)
    IF v_week_end >= CURRENT_DATE THEN
      EXIT;
    END IF;

    v_eff_start := GREATEST(v_cursor, v_hire_date);
    v_eff_end := LEAST(v_week_end, v_end_date);

    SELECT COUNT(*) INTO v_working_days
    FROM generate_series(v_eff_start, v_eff_end, '1 day'::interval) d
    WHERE EXTRACT(ISODOW FROM d) <= 5;

    SELECT COUNT(DISTINCT h.holiday_date) INTO v_holiday_count
    FROM public.holidays h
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
      FROM public.time_entries te
      WHERE te.staff_id = p_staff_id
        AND te.date_worked BETWEEN v_eff_start AND v_eff_end
        AND te.is_forecast = false;

      v_gap := v_expected - v_actual;

      IF v_gap > 0 THEN
        v_result := v_result || jsonb_build_object(
          'week_start', v_cursor,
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


--
--
-- Name: get_my_staff_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_staff_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT staff_id FROM staff WHERE auth_user_id = auth.uid()
$$;


--
--
-- Name: get_staff_assignment_segments(uuid, date, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date) RETURNS TABLE(engagement_id uuid, start_date date, end_date date)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_caller_staff_id uuid := public.get_my_staff_id();
  v_is_self      boolean;
  v_is_firmwide  boolean;
  v_is_approver  boolean;
  v_authorized   boolean;
BEGIN
  IF p_staff_id IS NULL OR p_week_start IS NULL OR p_week_end IS NULL
     OR p_week_end < p_week_start
     OR (p_week_end - p_week_start) > 6              -- one timesheet week max
     OR EXTRACT(ISODOW FROM p_week_start) <> 1 THEN  -- canonical Monday only (D5-2 halo gate)
    RAISE EXCEPTION 'EA_SEGMENTS_INVALID_RANGE';
  END IF;

  v_is_self     := (v_caller_staff_id IS NOT NULL AND p_staff_id = v_caller_staff_id);   -- (1)
  v_is_firmwide := public.has_firmwide_assignment_visibility();                          -- (2)
  v_is_approver := EXISTS (                                                              -- (3)
    SELECT 1
    FROM public.get_timesheet_approvers(p_staff_id, p_week_start) g
    WHERE g.approver_staff_id = v_caller_staff_id
  );
  v_authorized := v_is_self OR v_is_firmwide OR v_is_approver;

  -- NULL-safe deny (Greptile r3607763303): anything that is not TRUE is denied.
  IF v_authorized IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EA_SEGMENTS_DENIED';
  END IF;

  RETURN QUERY
  SELECT
    ea.engagement_id,
    GREATEST(ea.start_date, p_week_start)::date AS start_date,  -- clamp to the requested week:
    LEAST(ea.end_date,   p_week_end)::date      AS end_date     -- never disclose out-of-week endpoints
  FROM public.engagement_assignments ea
  WHERE ea.staff_id = p_staff_id
    AND ea.deleted_at IS NULL
    AND ea.start_date <= p_week_end       -- overlap probe; uses
    AND ea.end_date   >= p_week_start     -- idx_eng_assign_staff_dates_active
    AND (
          v_is_self
          OR v_is_firmwide
          -- Approver arm (minimum-necessary): return an engagement's window ONLY
          -- when the caller leads it AND the target logged POSITIVE hours on it
          -- inside the REQUESTED [p_week_start, p_week_end] interval — i.e. a cell
          -- the approver actually renders. Three guards, each closing a distinct
          -- escape:
          --   * is_engagement_team_member (== the time_entries team SELECT policy,
          --     migration 20260107032620:54-70) — bounds disclosure to engagements
          --     whose hours the approver already reads; excludes UNLED engagements.
          --   * date_worked <= p_week_end (the REQUESTED end, NOT +7 days) — with a
          --     Friday p_week_end a Sat/Sun entry must NOT authorize a Mon-Fri
          --     window; the evidence window equals the rendered interval
          --     (PR #223 rev.3 P1-01). Adapts automatically to 5- or 6-day config.
          --   * hours_logged > 0 — matches the UI's hours>0 flag, so a zero-hour
          --     row (schema allows CHECK hours_logged >= 0) can neither authorize
          --     nor return a window (PR #223 rev.3 P2-03).
          --   * is_forecast = false — the evidence must be ACTUAL logged time, the
          --     same set the whole authorization domain uses: submit_timesheet_safe
          --     (schema :1133/:1147/:1205), the self grid (useTimesheetWeek :126),
          --     and every dashboard read all filter is_forecast = false. A forecast
          --     PLAN is not logged work and must never disclose a segment boundary
          --     (PR #224 P1-01).
          --   * period_id IN (the timesheet_period for this staff+week) — binds the
          --     evidence to EXACTLY the rendered approval dataset, which the approval
          --     detail fetches with `.eq("period_id", periodId)`
          --     (useTimesheetApprovals :299). date_worked-in-week alone let an
          --     actual entry ORPHANED from the viewed period (in-week date, wrong/NULL
          --     period_id) disclose a segment for an engagement absent from the grid.
          --     The client passes the viewed period's week_start_date as p_week_start,
          --     so the canonical period here == the rendered period; a missing period
          --     yields no match (fail-closed) (PR #224 P1-01).
          -- get_timesheet_approvers stays the TOP-LEVEL staff-week eligibility gate
          -- (it may admit via a Sat/Sun, zero-hour, forecast, or wrong-period entry —
          -- that only decides whether the caller may ASK; the RETURN above discloses
          -- nothing beyond the rendered, positive-hours, actual, in-period cells).
          -- Excludes entry-less led engagements (rev.2 P1-01), out-of-interval / zero-
          -- hour rows (rev.3), and forecast / orphan-period rows (PR #224).
          OR (
               public.is_engagement_team_member(ea.engagement_id)
               AND EXISTS (
                 SELECT 1
                 FROM public.time_entries te
                 WHERE te.staff_id      = p_staff_id
                   AND te.engagement_id = ea.engagement_id
                   AND te.date_worked  >= p_week_start
                   AND te.date_worked  <= p_week_end     -- requested interval, not +7d (P1-01)
                   AND te.hours_logged  > 0              -- match UI hours>0 flag (P2-03)
                   AND te.is_forecast   = false          -- actuals only (PR #224 P1-01)
                   AND te.period_id IN (                 -- belongs to the rendered approval period
                     SELECT tp.period_id
                     FROM public.timesheet_periods tp
                     WHERE tp.staff_id = p_staff_id
                       AND tp.week_start_date = p_week_start
                   )
               )
             )
        )
  ORDER BY ea.engagement_id, ea.start_date;
END;
$$;


--
--
-- Name: FUNCTION get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date) IS 'Phase 5 advisory: active assignment segments for one staff member across one timesheet week. Admit: self OR firmwide (admin/partner/director) OR eligible timesheet approver for (staff, week) per get_timesheet_approvers; deny raises EA_SEGMENTS_DENIED (never a silent empty result). RETURN scoped per-engagement for the approver arm to engagements the caller leads (is_engagement_team_member) AND on which the target logged POSITIVE, NON-FORECAST hours inside the REQUESTED [p_week_start, p_week_end] interval AND in the timesheet_period for (staff, p_week_start) — exactly the rendered approval-grid cells (which the detail fetches by period_id), nothing more — with endpoints clamped to the probed week for all arms; success + zero rows = authoritatively unassigned. Returns only (engagement_id, start_date, end_date). Span capped at 6 days; p_week_start must be the canonical Monday (ISODOW = 1).';


--
--
-- Name: get_staff_full(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_staff_full() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select coalesce(jsonb_agg(fila order by fila->>'last_name'), '[]'::jsonb)
  from (
    select to_jsonb(s) || jsonb_build_object(
      'category',
        (select to_jsonb(c) from categories c where c.category_id = s.category_id),
      'staff_skills',
        (select coalesce(jsonb_agg(jsonb_build_object(
            'staff_skill_id',       ss.staff_skill_id,
            'skill_id',             ss.skill_id,
            'proficiency_level',    ss.proficiency_level,
            'last_evaluated_date',  ss.last_evaluated_date,
            'skill', (select jsonb_build_object(
                        'skill_id',  sk.skill_id,
                        'name',      sk.name,
                        'category',  sk.category,
                        'is_active', sk.is_active)
                      from skills sk where sk.skill_id = ss.skill_id)
          )), '[]'::jsonb)
         from staff_skills ss where ss.staff_id = s.staff_id)
    ) as fila
    from staff s
    -- El gate: sin staff.read no devuelve nada. Antes de esta migración,
    -- CUALQUIER usuario con ficha obtenía PII del personal activo por `select *`.
    where public.has_permission('staff.read')
  ) t;
$$;


--
--
-- Name: FUNCTION get_staff_full(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_staff_full() IS 'Personal con PII (documento, registro de auditor) para la pantalla de Personal y StaffForm. Gated por has_permission(''staff.read''). Reemplaza el select * directo, que exponía PII a cualquier usuario con ficha.';


--
--
-- Name: get_timesheet_approvers(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_timesheet_approvers(p_staff_id uuid, p_week_start date) RETURNS TABLE(approver_staff_id uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if public.is_auto_approved_category(p_staff_id) then
    return;
  end if;

  -- 1110-220 plan_v5: misma regla que can_approve_timesheet_line (is_hours_approver_of). En un no-Cliente el candidato es
  -- solo el Aprobador de horas, y si el encargo no requiere aprobación (approval_required = false) sus líneas se
  -- autoaprueban al enviar: no hay a quién avisar por ellas.
  return query
  select distinct app.staff_id
  from (
    select e.manager_id as staff_id, e.engagement_id
    from time_entries te
    join engagements e on te.engagement_id = e.engagement_id
    where te.staff_id = p_staff_id
      and te.date_worked >= p_week_start
      and te.date_worked < p_week_start + interval '7 days'
      and e.manager_id is not null
      and (coalesce(e.funcion, 1) = 1 or e.approval_required)
    union
    select e.partner_id, e.engagement_id
    from time_entries te
    join engagements e on te.engagement_id = e.engagement_id
    where te.staff_id = p_staff_id
      and te.date_worked >= p_week_start
      and te.date_worked < p_week_start + interval '7 days'
      and e.partner_id is not null
      and coalesce(e.funcion, 1) = 1
  ) app
  where public.is_hours_approver_of(app.staff_id, app.engagement_id);
end;
$$;


--
--
-- Name: get_week_statuses(uuid, date, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_week_statuses(p_staff_id uuid, p_start_date date, p_end_date date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_hire_date date;
  v_term_date date;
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
  v_missing numeric;
  v_period_id uuid;
  v_submitted_at timestamptz;
  v_status text;
  v_is_current boolean;
  v_approval_total integer;
  v_approval_approved integer;
  v_approval_rejected integer;
  v_result jsonb := '[]'::jsonb;
  v_today date := CURRENT_DATE;
BEGIN
  -- Get staff info
  SELECT s.hire_date, s.termination_date, s.weekly_capacity_hours, s.city
  INTO v_hire_date, v_term_date, v_capacity, v_staff_city
  FROM public.staff s WHERE s.staff_id = p_staff_id;

  v_daily := COALESCE(v_capacity, 40) / 5.0;

  -- Start from Monday of p_start_date's week
  v_cursor := p_start_date - (EXTRACT(ISODOW FROM p_start_date)::int - 1);

  WHILE v_cursor <= p_end_date LOOP
    v_week_end := v_cursor + 4;  -- Friday

    -- Clamp to hire/termination boundaries
    v_eff_start := v_cursor;
    v_eff_end := v_week_end;

    IF v_hire_date IS NOT NULL AND v_eff_start < v_hire_date THEN
      v_eff_start := v_hire_date;
    END IF;
    IF v_term_date IS NOT NULL AND v_eff_end > v_term_date THEN
      v_eff_end := v_term_date;
    END IF;

    -- Skip weeks entirely outside employment
    IF v_hire_date IS NOT NULL AND v_week_end < v_hire_date THEN
      v_cursor := v_cursor + 7;
      CONTINUE;
    END IF;
    IF v_term_date IS NOT NULL AND v_cursor > v_term_date THEN
      v_cursor := v_cursor + 7;
      CONTINUE;
    END IF;

    -- Determine if current week
    v_is_current := (v_cursor <= v_today AND v_week_end >= v_today);

    -- CURRENT week (Amendment A2: return it, don't exit)
    IF v_is_current THEN
      -- Still compute hours for informational purposes
      SELECT COUNT(*) INTO v_working_days
      FROM generate_series(v_eff_start, LEAST(v_eff_end, v_today), '1 day'::interval) d
      WHERE EXTRACT(ISODOW FROM d) <= 5;

      SELECT COUNT(DISTINCT h.holiday_date) INTO v_holiday_count
      FROM public.holidays h
      WHERE h.holiday_date BETWEEN v_eff_start AND LEAST(v_eff_end, v_today)
        AND EXTRACT(ISODOW FROM h.holiday_date) <= 5
        AND (
          h.oficina = 0
          OR (h.oficina = 1 AND v_staff_city = 'La Paz')
          OR (h.oficina = 2 AND v_staff_city = 'Santa Cruz')
        );

      v_working_days := v_working_days - v_holiday_count;
      v_expected := GREATEST(v_working_days, 0) * v_daily;

      SELECT COALESCE(SUM(te.hours_logged), 0) INTO v_actual
      FROM public.time_entries te
      WHERE te.staff_id = p_staff_id
        AND te.date_worked BETWEEN v_eff_start AND v_eff_end
        AND te.is_forecast = false;

      v_result := v_result || jsonb_build_object(
        'week_start', v_cursor,
        'week_end', v_week_end,
        'status', 'CURRENT',
        'total_logged_hours', v_actual,
        'expected_hours', v_expected,
        'missing_hours', GREATEST(v_expected - v_actual, 0),
        'is_submitted', false,
        'is_current_week', true
      );
      v_cursor := v_cursor + 7;
      CONTINUE;
    END IF;

    -- FUTURE weeks
    IF v_cursor > v_today THEN
      v_result := v_result || jsonb_build_object(
        'week_start', v_cursor,
        'week_end', v_week_end,
        'status', 'FUTURE',
        'total_logged_hours', 0,
        'expected_hours', 0,
        'missing_hours', 0,
        'is_submitted', false,
        'is_current_week', false
      );
      v_cursor := v_cursor + 7;
      CONTINUE;
    END IF;

    -- Past weeks: compute expected hours (holiday-aware)
    SELECT COUNT(*) INTO v_working_days
    FROM generate_series(v_eff_start, v_eff_end, '1 day'::interval) d
    WHERE EXTRACT(ISODOW FROM d) <= 5;

    SELECT COUNT(DISTINCT h.holiday_date) INTO v_holiday_count
    FROM public.holidays h
    WHERE h.holiday_date BETWEEN v_eff_start AND v_eff_end
      AND EXTRACT(ISODOW FROM h.holiday_date) <= 5
      AND (
        h.oficina = 0
        OR (h.oficina = 1 AND v_staff_city = 'La Paz')
        OR (h.oficina = 2 AND v_staff_city = 'Santa Cruz')
      );

    v_working_days := v_working_days - v_holiday_count;
    v_expected := GREATEST(v_working_days, 0) * v_daily;

    -- Sum actual logged hours
    SELECT COALESCE(SUM(te.hours_logged), 0) INTO v_actual
    FROM public.time_entries te
    WHERE te.staff_id = p_staff_id
      AND te.date_worked BETWEEN v_eff_start AND v_eff_end
      AND te.is_forecast = false;

    v_missing := GREATEST(v_expected - v_actual, 0);

    -- Look up timesheet_period
    SELECT tp.period_id, tp.submitted_at
    INTO v_period_id, v_submitted_at
    FROM public.timesheet_periods tp
    WHERE tp.staff_id = p_staff_id
      AND tp.week_start_date = v_cursor;

    -- Determine status
    IF v_period_id IS NULL THEN
      -- No period row
      IF v_actual > 0 THEN
        v_status := 'NOT_SUBMITTED';  -- Amendment A3
      ELSE
        v_status := 'NOT_LOGGED';
      END IF;
    ELSIF v_submitted_at IS NULL THEN
      v_status := 'DRAFT';
    ELSE
      -- Period submitted: check line approvals
      SELECT COUNT(*),
             COUNT(*) FILTER (WHERE tla.status = 'approved'),
             COUNT(*) FILTER (WHERE tla.status = 'rejected')
      INTO v_approval_total, v_approval_approved, v_approval_rejected
      FROM public.timesheet_line_approvals tla
      WHERE tla.period_id = v_period_id;

      IF v_approval_total = 0 THEN
        v_status := 'PENDING_APPROVAL';  -- Amendment A6
      ELSIF v_approval_approved = v_approval_total THEN
        v_status := 'APPROVED';
      ELSIF v_approval_rejected > 0 THEN
        v_status := 'REJECTED';
      ELSE
        v_status := 'PENDING_APPROVAL';
      END IF;
    END IF;

    v_result := v_result || jsonb_build_object(
      'week_start', v_cursor,
      'week_end', v_week_end,
      'status', v_status,
      'total_logged_hours', v_actual,
      'expected_hours', v_expected,
      'missing_hours', v_missing,
      'is_submitted', (v_submitted_at IS NOT NULL),
      'is_current_week', false
    );

    v_cursor := v_cursor + 7;
  END LOOP;

  RETURN v_result;
END;
$$;


--
--
-- Name: guard_auth_lockout_settings(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_auth_lockout_settings() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.setting_key IN ('AUTH_MAX_FAILED_ATTEMPTS', 'AUTH_LOCKOUT_MINUTES', 'AUTH_MODE')
     AND auth.uid() IS NOT NULL          -- not service_role / postgres
     AND NOT public.is_admin() THEN      -- not an administrator
    RAISE EXCEPTION 'FORBIDDEN: % can only be changed by an administrator', NEW.setting_key
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- AUTH_MODE decide qué pantalla de ingreso ve todo el personal: un valor fuera de la lista
  -- deja /auth en "configuración inválida" (src/lib/authMode.ts), así que no se acepta.
  IF NEW.setting_key = 'AUTH_MODE' AND NEW.setting_value NOT IN ('password', 'entra') THEN
    RAISE EXCEPTION 'INVALID_AUTH_MODE: % (expected password or entra)', NEW.setting_value
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: handle_new_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_role_count integer;
  v_role_key   text;
  v_role       public.app_role;
begin
  -- Guard de reentrada: si otra vía ya asignó el rol, no se toca.
  if exists (select 1 from public.user_roles where user_id = new.id) then
    return new;
  end if;

  select count(*) into v_role_count from public.user_roles;

  if v_role_count = 0 then
    -- Primer usuario = admin (bootstrap)
    insert into public.user_roles (user_id, role, role_key)
    values (new.id, 'admin', 'admin');
  else
    -- Si el admin ya creó la ficha, la cuenta nace con el rol que sugiere su categoría
    -- (categories.default_role_key). Misma ficha que va a vincular link_auth_user_to_staff,
    -- que corre después (on_auth_user_created_link_staff). Nunca `admin` (el CHECK de
    -- categories ya lo impide; se repite porque acá el rol se aplica sin confirmación).
    -- Sin ficha, sin sugerencia o sin mapeo legacy: `assistant`, como siempre.
    select c.default_role_key, ar.legacy_app_role
      into v_role_key, v_role
      from public.staff s
      join public.categories c on c.category_id = s.category_id
      join public.authorization_roles ar on ar.role_key = c.default_role_key
     where lower(trim(s.email)) = lower(trim(new.email))
       and s.auth_user_id is null
       and s.deleted_at is null
       and c.default_role_key <> 'admin'
       and ar.legacy_app_role is not null
     order by s.created_at desc
     limit 1;

    insert into public.user_roles (user_id, role, role_key)
    values (new.id, coalesce(v_role, 'staff'), coalesce(v_role_key, 'assistant'));
  end if;

  return new;
end;
$$;


--
--
-- Name: has_assignment_on_engagement(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_assignment_on_engagement(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (SELECT 1 FROM engagement_assignments ea WHERE ea.engagement_id = p_engagement_id AND ea.staff_id = get_my_staff_id() AND ea.deleted_at IS NULL)
$$;


--
--
-- Name: has_firmwide_assignment_visibility(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_firmwide_assignment_visibility() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_roles
    WHERE user_id = auth.uid()
      AND role_key IN ('admin', 'senior_partner', 'partner', 'risk_partner', 'director')
  )
$$;


--
--
-- Name: has_permission(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_permission(p_permission_key text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.user_roles ur
    join public.authorization_role_permissions rp on rp.role_key = ur.role_key
    where ur.user_id = auth.uid()
      and rp.permission_key = p_permission_key
  );
$$;


--
--
-- Name: has_role(uuid, public.app_role); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
  )
$$;


--
--
-- Name: is_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_roles
    WHERE user_id = auth.uid() AND role = 'admin'
  )
$$;


--
--
-- Name: is_assigned_to_client(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_assigned_to_client(p_client_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- Cliente asignado = tengo >=1 encargo (en cualquier estado) donde soy
  -- partner/manager/sqr/encargado. Simétrico con is_assigned_to_engagement.
  select exists (
    select 1 from engagements e
    where e.client_id = p_client_id
      and get_my_staff_id() in (e.partner_id, e.manager_id, e.sqr_id, e.encargado_id)
  )
$$;


--
--
-- Name: FUNCTION is_assigned_to_client(p_client_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_assigned_to_client(p_client_id uuid) IS 'True si el usuario actual está asignado (partner/manager/sqr/encargado) a algún encargo de este cliente, sin importar el estado del encargo. Simétrica con is_assigned_to_engagement: si ves el encargo, ves su cliente.';


--
--
-- Name: is_assigned_to_engagement(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_assigned_to_engagement(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1 from engagements e
    where e.engagement_id = p_engagement_id
      and get_my_staff_id() in (e.partner_id, e.manager_id, e.sqr_id, e.encargado_id)
  )
$$;


--
--
-- Name: is_auto_approved_category(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_auto_approved_category(p_staff_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from staff s
    join user_roles ur on ur.user_id = s.auth_user_id
    join authorization_role_permissions rp on rp.role_key = ur.role_key
    where s.staff_id = p_staff_id
      and rp.permission_key = 'timesheet.self_approve'
  )
$$;


--
--
-- Name: is_engagement_responsible(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_engagement_responsible(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.engagements e
    WHERE e.engagement_id = p_engagement_id
      AND public.get_my_staff_id() IN (e.manager_id, e.partner_id,
                                        e.sqr_id, e.encargado_id,
                                        e.specialist_it_id, e.specialist_tax_id)
  )
$$;


--
--
-- Name: is_engagement_team_member(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220 (plan_v3 N3, plan_v5 §6.4): Talento Humano (hr_manager y hr_analyst) crea encargos no-Cliente y elige
-- al Aprobador de horas, así que no queda en manager_id/partner_id. Como CREADOR de un encargo no-Cliente cuenta
-- como equipo: crea y edita sus OTs, su matriz y su presupuesto (las políticas "team" de
-- work_orders/activity_worksheets/wo_* y las RPC que llaman a esta función). No aprueba horas por esto: eso lo
-- decide can_approve_timesheet_line(). El Aprobador (manager_id) cuenta como equipo para leer, pero en no-Cliente
-- no escribe: lo cortan las RESTRICTIVE de can_write_administrative_work().
CREATE FUNCTION public.is_engagement_team_member(p_engagement_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM engagements e
    WHERE e.engagement_id = p_engagement_id
    AND (
      e.manager_id = get_my_staff_id()
      OR e.partner_id = get_my_staff_id()
      OR (COALESCE(e.funcion, 1) <> 1
          AND e.created_by_staff_id = get_my_staff_id()
          AND public.current_role_key() IN ('hr_manager', 'hr_analyst'))
    )
  )
$$;


--
--
-- Name: link_auth_user_to_staff(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.link_auth_user_to_staff() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE public.staff
  SET auth_user_id = NEW.id,
      is_active = true,
      updated_at = now()
  WHERE lower(trim(email)) = lower(trim(NEW.email))
    AND auth_user_id IS NULL
    AND deleted_at IS NULL;

  RETURN NEW;
END;
$$;


--
--
-- Name: link_staff_to_auth_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.link_staff_to_auth_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_auth_user_id UUID;
BEGIN
  -- Guard: skip soft-deleted staff records
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.email IS NOT NULL AND NEW.auth_user_id IS NULL THEN
    SELECT id INTO v_auth_user_id
    FROM auth.users
    WHERE lower(trim(email)) = lower(trim(NEW.email))
    LIMIT 1;

    IF v_auth_user_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.staff
        WHERE auth_user_id = v_auth_user_id
          AND staff_id != NEW.staff_id
          AND deleted_at IS NULL
      ) THEN
        NEW.auth_user_id := v_auth_user_id;
        NEW.is_active := true;  -- Auto-activate on link
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: move_category(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.move_category(p_category_id uuid, p_new_position integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_practica_id uuid;
  v_old_pos    integer;
  v_total      integer;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  SELECT practica_id, display_order
    INTO v_practica_id, v_old_pos
    FROM public.categories
   WHERE category_id = p_category_id
   FOR UPDATE;

  IF v_practica_id IS NULL THEN
    RAISE EXCEPTION 'Category not found';
  END IF;

  SELECT COUNT(*) INTO v_total
    FROM public.categories
   WHERE practica_id = v_practica_id;

  IF p_new_position < 1 OR p_new_position > v_total THEN
    RAISE EXCEPTION 'Position % out of range (1-%)', p_new_position, v_total;
  END IF;

  IF p_new_position = v_old_pos THEN
    RETURN;
  END IF;

  IF p_new_position < v_old_pos THEN
    UPDATE public.categories
       SET display_order = display_order + 1
     WHERE practica_id = v_practica_id
       AND display_order >= p_new_position
       AND display_order <  v_old_pos;
  ELSE
    UPDATE public.categories
       SET display_order = display_order - 1
     WHERE practica_id = v_practica_id
       AND display_order >  v_old_pos
       AND display_order <= p_new_position;
  END IF;

  UPDATE public.categories
     SET display_order = p_new_position
   WHERE category_id = p_category_id;
END;
$$;


--
--
-- Name: permission_scope(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.permission_scope(p_permission_key text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select rp.scope_key
  from public.user_roles ur
  join public.authorization_role_permissions rp on rp.role_key = ur.role_key
  where ur.user_id = auth.uid()
    and rp.permission_key = p_permission_key
  limit 1;
$$;


--
--
-- Name: prevent_imported_timer_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prevent_imported_timer_delete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF OLD.is_imported = true THEN
    RAISE EXCEPTION 'Cannot delete imported timer entry (timer_id: %)', OLD.timer_id;
  END IF;
  RETURN OLD;
END;
$$;


--
--
-- Name: prevent_self_blocked_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prevent_self_blocked_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Reject only a genuine change to the flag that did NOT come from a trusted
  -- lockout function. Those functions (record_failed_login /
  -- reset_login_attempts / admin_unblock_account) set this transaction-local
  -- flag before touching the row. This indirection is required because
  -- reset_login_attempts runs with the *user's own JWT* (so secure-signin can
  -- enforce its jwt-email guard on a successful login), which auth.uid() alone
  -- cannot tell apart from a self-service UPDATE. A direct PostgREST UPDATE on
  -- the staff table cannot set the flag, so self-service tampering is rejected
  -- while the auto-unlock-on-login path keeps working.
  IF NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
     AND current_setting('app.allow_blocked_change', true) IS DISTINCT FROM 'on'
     AND auth.uid() IS NOT NULL          -- not service_role / postgres (edge fns, Studio)
     AND NOT public.is_admin() THEN      -- not an administrator
    RAISE EXCEPTION 'FORBIDDEN: is_blocked can only be changed by an administrator'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: prevent_staff_reactivation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prevent_staff_reactivation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Reactivation block intentionally removed for BUG 0526-123.
  -- (Previously raised REACTIVATION_BLOCKED on the OLD.is_active=false ->
  --  NEW.is_active=true transition when termination_date or deleted_at
  --  was set. Admins must now be able to reactivate to regularize
  --  prior-period timesheets.)

  -- termination_date immutability — protects audit evidence on inactive
  -- rows (0511-109/110) AND prevents clearing the date as part of the
  -- reactivation flow (0526-123 criterion 2: reactivation must preserve
  -- the date so trg_enforce_termination_date on time_entries keeps
  -- blocking post-exit hour entries).
  --
  -- The only case where clearing termination_date is allowed is on a
  -- row that was already active and stays active (TD-4 cleanup path):
  -- an admin may fix a stray/erroneous date on a still-active employee.
  IF OLD.termination_date IS NOT NULL
     AND NEW.termination_date IS NULL
     AND NOT (OLD.is_active = true AND NEW.is_active = true) THEN
    RAISE EXCEPTION 'TERMINATION_DATE_IMMUTABLE: Cannot clear termination_date except on an already-active staff row.';
  END IF;

  -- Soft-deleted rows cannot be reactivated. The 0526-123 policy change
  -- only lifted the block for rows that were terminated but NOT deleted.
  IF OLD.deleted_at IS NOT NULL
     AND OLD.is_active = false
     AND NEW.is_active = true THEN
    RAISE EXCEPTION 'REACTIVATION_BLOCKED: Cannot reactivate a soft-deleted staff row. Create a new record instead.';
  END IF;

  -- deleted_at is never reversible. Soft-deletes are one-way regardless
  -- of is_active state (aligned with the errors.deletedAtImmutable toast:
  -- "create a new record instead").
  IF OLD.deleted_at IS NOT NULL
     AND NEW.deleted_at IS NULL THEN
    RAISE EXCEPTION 'DELETED_AT_IMMUTABLE: Cannot clear deleted_at on a staff row. Soft-deleted records cannot be restored; create a new record instead.';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: protect_approved_time_entries(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.protect_approved_time_entries() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  old_period     uuid;
  old_engagement uuid;
  old_activity   uuid;
  new_period     uuid;
  new_engagement uuid;
  new_activity   uuid;
BEGIN
  -- ── DELETE ──────────────────────────────────────────────────────────
  IF TG_OP = 'DELETE' THEN
    old_period     := OLD.period_id;
    old_engagement := OLD.engagement_id;
    old_activity   := OLD.activity_id;

    IF old_period IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.timesheet_line_approvals tla
      WHERE tla.period_id    = old_period
        AND tla.engagement_id = old_engagement
        AND tla.activity_id   = old_activity
        AND tla.status        = 'approved'
    ) THEN
      RAISE EXCEPTION 'APPROVED_LINE_LOCKED: Cannot delete time entries on an approved line';
    END IF;
    RETURN OLD;
  END IF;

  -- ── INSERT ──────────────────────────────────────────────────────────
  IF TG_OP = 'INSERT' THEN
    new_period     := NEW.period_id;
    new_engagement := NEW.engagement_id;
    new_activity   := NEW.activity_id;

    IF new_period IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.timesheet_line_approvals tla
      WHERE tla.period_id    = new_period
        AND tla.engagement_id = new_engagement
        AND tla.activity_id   = new_activity
        AND tla.status        = 'approved'
    ) THEN
      RAISE EXCEPTION 'APPROVED_LINE_LOCKED: Cannot insert time entries into an approved line';
    END IF;
    RETURN NEW;
  END IF;

  -- ── UPDATE ──────────────────────────────────────────────────────────
  old_period     := OLD.period_id;
  old_engagement := OLD.engagement_id;
  old_activity   := OLD.activity_id;
  new_period     := COALESCE(NEW.period_id,    OLD.period_id);
  new_engagement := COALESCE(NEW.engagement_id, OLD.engagement_id);
  new_activity   := COALESCE(NEW.activity_id,  OLD.activity_id);

  IF old_period IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.timesheet_line_approvals tla
    WHERE tla.period_id    = old_period
      AND tla.engagement_id = old_engagement
      AND tla.activity_id   = old_activity
      AND tla.status        = 'approved'
  ) THEN
    RAISE EXCEPTION 'APPROVED_LINE_LOCKED: Cannot modify time entries on an approved line';
  END IF;

  IF new_period IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.timesheet_line_approvals tla
    WHERE tla.period_id    = new_period
      AND tla.engagement_id = new_engagement
      AND tla.activity_id   = new_activity
      AND tla.status        = 'approved'
  ) THEN
    RAISE EXCEPTION 'APPROVED_LINE_LOCKED: Cannot move time entries into an approved line';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: reactivate_practice_activity(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reactivate_practice_activity(p_activity_id uuid) RETURNS public.activity_codes
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
  v_practica_id   uuid;
  v_entity_type  text;
  v_abbrev       text;
  v_old_code     text;
  v_max_ordinal  integer;
  v_code         text;
  v_row          public.activity_codes;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  -- Lock and fetch the target (and its practice row) atomically.
  SELECT ac.practica_id, ac.entity_type, ac.activity_code, s.abbreviation
    INTO v_practica_id, v_entity_type, v_old_code, v_abbrev
    FROM public.activity_codes ac
    JOIN public.practicas s USING (practica_id)
   WHERE ac.activity_id = p_activity_id AND ac.is_active = false AND ac.is_system = false
   FOR UPDATE OF ac, s;

  IF v_practica_id IS NULL THEN
    RAISE EXCEPTION 'Activity not found, already active, or not practice-linked';
  END IF;

  IF v_abbrev IS NULL THEN
    RAISE EXCEPTION 'Practice has no abbreviation';
  END IF;

  -- Highest existing ordinal among active, ordinal-scheme activities for
  -- this (practice, entity_type) pair — same MAX-based derivation as
  -- create_practice_activity, so a code assigned before this guard existed
  -- can never collide with the one generated here.
  SELECT COALESCE(MAX(substring(activity_code FROM '[0-9]+$')::int), 0) INTO v_max_ordinal
    FROM public.activity_codes
   WHERE practica_id  = v_practica_id
     AND entity_type = v_entity_type
     AND is_active   = true
     AND activity_code ~ ('^' || v_abbrev || '-' || v_entity_type || '[0-9]+$');

  -- No hard cap: 1–9 is a UI recommendation only.
  v_code := v_abbrev || '-' || v_entity_type || (v_max_ordinal + 1)::text;

  UPDATE public.activity_codes
     SET is_active = true,
         activity_code = v_code
   WHERE activity_id = p_activity_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$_$;


--
--
-- Name: recompute_engagement_finalization(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.recompute_engagement_finalization() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Recalcular si cambia end_date O el override. (Codex P2: limpiar/cambiar el override de un
  -- encargo cuya fecha fin ya pasó debía re-evaluar la finalización, no esperar al cron.)
  IF TG_OP = 'UPDATE'
     AND NEW.end_date IS NOT DISTINCT FROM OLD.end_date
     AND NEW.engagement_state_override IS NOT DISTINCT FROM OLD.engagement_state_override THEN
    RETURN NEW;
  END IF;

  -- (a) Forward → Finalizado
  IF NEW.end_date IS NOT NULL
     AND NEW.end_date < (now() AT TIME ZONE 'America/La_Paz')::date
     AND public.engagement_is_approved_state(NEW.engagement_id, NEW.engagement_state_override, NEW.work_order_required)
  THEN
    NEW.engagement_state_override := 7;  -- Finalizado
    RETURN NEW;
  END IF;

  -- (b) Reapertura → Aprobado (solo Admin, y solo si el estado sigue marcado Finalizado)
  IF TG_OP = 'UPDATE'
     AND OLD.engagement_state_override = 7
     AND NEW.engagement_state_override = 7
     AND (NEW.end_date IS NULL OR NEW.end_date >= (now() AT TIME ZONE 'America/La_Paz')::date)
     AND public.is_admin()
  THEN
    IF public.engagement_is_approved_state(NEW.engagement_id, NULL, NEW.work_order_required) THEN
      NEW.engagement_state_override := NULL;  -- vínculo con la OT (derivado = Aprobado)
    ELSE
      NEW.engagement_state_override := 4;     -- fijar Aprobado
    END IF;
  END IF;

  -- (c) Reactivar el `status` legacy al SALIR de un estado terminal legacy-mapeado (override 6/7).
  -- El backfill dejó status='cancelled'/'completed' en las filas que mapeó a override 6/7. Al reabrir
  -- (override final → NULL o 1..5, sea por extensión de fecha (b) o por cambio manual del Admin), esos
  -- encargos seguirían excluidos por el gate `status='active'` de los selectores operativos
  -- (timesheet/manual-entry/dashboard), quedando invisibles/inusables. Se evalúa con el override FINAL
  -- porque este trigger corre último; si (a) forward-finalize ya hizo RETURN, no llega aquí (correcto).
  IF TG_OP = 'UPDATE'
     AND OLD.engagement_state_override IN (6, 7)
     AND (NEW.engagement_state_override IS NULL OR NEW.engagement_state_override BETWEEN 1 AND 5)
     AND NEW.status IS DISTINCT FROM 'active'
  THEN
    NEW.status := 'active';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: record_failed_login(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_failed_login(p_email text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
  v_email        text        := lower(trim(p_email));
  v_max          integer;
  v_lockout      interval;
  v_reset        interval    := interval '15 minutes';
  v_now          timestamptz := now();
  v_existing     public.auth_login_attempts%ROWTYPE;
  v_new_count    integer;
  v_locked_until timestamptz;
  v_remaining    integer;
  v_raw          text;
BEGIN
  -- Read configurable thresholds with defensive parsing.
  -- Regex guard (^[1-9][0-9]*$) ensures the value is a positive integer, and
  -- the numeric upper-bound guard rejects values that would overflow the
  -- ::integer cast (and, for the interval, blow past a sane maximum). Any
  -- non-numeric, zero, or out-of-range value falls back to the original
  -- hardcoded default so a bad setting can never disable lockout.

  SELECT setting_value INTO v_raw
  FROM public.global_settings
  WHERE setting_key = 'AUTH_MAX_FAILED_ATTEMPTS'
  LIMIT 1;
  IF v_raw ~ '^[1-9][0-9]*$' AND v_raw::numeric <= 1000 THEN
    v_max := v_raw::integer;
  ELSE
    v_max := 5;
  END IF;

  SELECT setting_value INTO v_raw
  FROM public.global_settings
  WHERE setting_key = 'AUTH_LOCKOUT_MINUTES'
  LIMIT 1;
  -- 525600 minutes = 1 year; a generous ceiling that stays well within int range.
  IF v_raw ~ '^[1-9][0-9]*$' AND v_raw::numeric <= 525600 THEN
    v_lockout := make_interval(mins => v_raw::integer);
  ELSE
    v_lockout := interval '15 minutes';
  END IF;

  -- Atomic upsert so two parallel first-failures don't race on the PK.
  INSERT INTO public.auth_login_attempts (email_normalized, attempts_count, last_attempt_at)
  VALUES (v_email, 0, v_now)
  ON CONFLICT (email_normalized) DO NOTHING;

  SELECT * INTO v_existing
  FROM public.auth_login_attempts
  WHERE email_normalized = v_email
  FOR UPDATE;

  -- Already locked and still in force: report remaining time, don't bump.
  IF v_existing.locked_until IS NOT NULL AND v_existing.locked_until > v_now THEN
    v_remaining := GREATEST(0, EXTRACT(EPOCH FROM (v_existing.locked_until - v_now))::integer);
    RETURN jsonb_build_object('locked', true, 'remaining_seconds', v_remaining);
  END IF;

  -- Inactivity reset: if last failure is older than v_reset, start over at 1.
  IF v_existing.last_attempt_at < (v_now - v_reset) THEN
    v_new_count := 1;
  ELSE
    v_new_count := v_existing.attempts_count + 1;
  END IF;

  IF v_new_count >= v_max THEN
    v_locked_until := v_now + v_lockout;
  ELSE
    v_locked_until := NULL;
  END IF;

  UPDATE public.auth_login_attempts
  SET attempts_count  = v_new_count,
      last_attempt_at = v_now,
      locked_until    = v_locked_until
  WHERE email_normalized = v_email;

  -- BUG 0601-132: propagate is_blocked to the staff row.
  IF v_locked_until IS NOT NULL THEN
    BEGIN
      PERFORM set_config('app.allow_blocked_change', 'on', true);
      UPDATE public.staff
      SET is_blocked = true
      WHERE lower(trim(email)) = v_email
        AND is_blocked = false;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[0601-132] record_failed_login: could not set staff.is_blocked: %', SQLERRM;
    END;

    v_remaining := GREATEST(0, EXTRACT(EPOCH FROM (v_locked_until - v_now))::integer);
    RETURN jsonb_build_object('locked', true, 'remaining_seconds', v_remaining);
  END IF;

  -- BUG 0625-146: include attempts_remaining so the caller can surface the
  -- countdown to the user without a separate query.
  RETURN jsonb_build_object(
    'locked', false,
    'remaining_seconds', 0,
    'attempts_remaining', GREATEST(0, v_max - v_new_count)
  );
END;
$_$;


--
--
-- Name: reorder_practice_activity(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reorder_practice_activity(p_activity_id uuid, p_new_position integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
  v_practica_id  uuid;
  v_entity_type text;
  v_abbrev      text;
  v_code        text;
  v_total       integer;
  v_ids         uuid[];
  i             integer;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  -- Fetch and lock the target activity (and its practice row) atomically.
  SELECT ac.practica_id, ac.entity_type, ac.activity_code, s.abbreviation
    INTO v_practica_id, v_entity_type, v_code, v_abbrev
    FROM public.activity_codes ac
    JOIN public.practicas s USING (practica_id)
   WHERE ac.activity_id = p_activity_id AND ac.is_active = true AND ac.is_system = false
   FOR UPDATE OF ac, s;

  IF v_practica_id IS NULL THEN
    RAISE EXCEPTION 'Activity not found or not an active practice-linked activity';
  END IF;

  IF v_abbrev IS NULL THEN
    RAISE EXCEPTION 'Practice has no abbreviation';
  END IF;

  -- Lock every active, ordinal-scheme sibling of this (practice, entity_type)
  -- before reading the ordered set (FOR UPDATE cannot be combined with
  -- array_agg). Legacy siblings are excluded so they're never renumbered.
  PERFORM 1
    FROM public.activity_codes
   WHERE practica_id  = v_practica_id
     AND entity_type = v_entity_type
     AND is_active   = true
     AND activity_code ~ ('^' || v_abbrev || '-' || v_entity_type || '[0-9]+$')
   FOR UPDATE;

  SELECT array_agg(activity_id ORDER BY substring(activity_code FROM '[0-9]+$')::int)
    INTO v_ids
    FROM public.activity_codes
   WHERE practica_id  = v_practica_id
     AND entity_type = v_entity_type
     AND is_active   = true
     AND activity_code ~ ('^' || v_abbrev || '-' || v_entity_type || '[0-9]+$');

  v_total := array_length(v_ids, 1);

  IF p_new_position < 1 OR p_new_position > v_total THEN
    RAISE EXCEPTION 'Position % out of range (1-%)', p_new_position, v_total;
  END IF;

  -- Remove the target, then reinsert it at the requested 1-based position.
  v_ids := array_remove(v_ids, p_activity_id);
  v_ids := v_ids[1:p_new_position - 1]
           || ARRAY[p_activity_id]
           || v_ids[p_new_position:array_length(v_ids, 1)];

  -- PHASE 1: temporary codes A{v_total+1}..A{2*v_total}. Always greater than any
  -- current final code (A1..A{v_total}), so they never collide — for any count.
  FOR i IN 1..v_total LOOP
    UPDATE public.activity_codes
       SET activity_code = v_abbrev || '-' || v_entity_type || (v_total + i)::text
     WHERE activity_id = v_ids[i];
  END LOOP;

  -- PHASE 2: final codes A1..A{v_total} in the desired order.
  FOR i IN 1..v_total LOOP
    UPDATE public.activity_codes
       SET activity_code = v_abbrev || '-' || v_entity_type || i::text
     WHERE activity_id = v_ids[i];
  END LOOP;
END;
$_$;


--
--
-- Name: reset_login_attempts(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reset_login_attempts(p_email text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_email     text := lower(trim(p_email));
  v_jwt_email text := lower(trim(coalesce((auth.jwt() ->> 'email'), '')));
BEGIN
  -- When a JWT is present (authenticated user), the email must match.
  -- When no JWT is present (postgres / service_role from Studio), allow.
  IF auth.jwt() IS NOT NULL AND v_jwt_email IS DISTINCT FROM v_email THEN
    RAISE EXCEPTION 'RESET_FORBIDDEN: caller email mismatch';
  END IF;

  DELETE FROM public.auth_login_attempts
  WHERE email_normalized = v_email;

  -- BUG 0601-132: clear the admin-visible blocked flag at the same time.
  -- This covers the auto-unlock path: 15 min pass → user logs in
  -- successfully → secure-signin calls this RPC (with the user's own JWT) →
  -- admin switch goes to OFF. The transaction-local flag authorizes the write
  -- past prevent_self_blocked_change(), which otherwise can't distinguish this
  -- trusted reset from a self-service UPDATE (both carry the user's JWT).
  BEGIN
    PERFORM set_config('app.allow_blocked_change', 'on', true);
    UPDATE public.staff
    SET is_blocked = false
    WHERE lower(trim(email)) = v_email
      AND is_blocked = true;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[0601-132] reset_login_attempts: could not clear staff.is_blocked: %', SQLERRM;
  END;
END;
$$;


--
--
-- Name: reset_timer_import_on_unlink(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reset_timer_import_on_unlink() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.imported_to_time_id IS NULL AND OLD.imported_to_time_id IS NOT NULL THEN
    NEW.is_imported := false;
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: resolve_wo_engagement_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.resolve_wo_engagement_id(p_wo_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT wo.engagement_id FROM public.work_orders wo WHERE wo.wo_id = p_wo_id
$$;


--
--
-- Name: resolve_wo_req_skill_engagement_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.resolve_wo_req_skill_engagement_id(p_requirement_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT wo.engagement_id
    FROM public.wo_staffing_requirements r
    JOIN public.work_orders wo ON wo.wo_id = r.wo_id
   WHERE r.id = p_requirement_id
$$;


--
-- Name: resolve_worksheet_engagement_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- 1110-220: encargo de una matriz, para la RESTRICTIVE de escritura de activity_worksheet_cells (cero_05). Definer,
-- igual que resolve_wo_engagement_id, para que la política no dependa de la RLS de lectura de activity_worksheets.
CREATE FUNCTION public.resolve_worksheet_engagement_id(p_worksheet_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT aw.engagement_id FROM public.activity_worksheets aw WHERE aw.id = p_worksheet_id
$$;


--
--
-- Name: save_engagement_assignments(uuid, jsonb, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_engagement_assignments(p_engagement_id uuid, p_upserts jsonb, p_deleted_ids uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_state_override smallint;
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
  --      chequeo de overlaps del paso 6), autorizar, y confirmar que acepta escrituras.
  SELECT engagement_state_override, practica, start_date, end_date
    INTO v_state_override, v_practica, v_eng_start, v_eng_end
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

  IF NOT public.engagement_accepts_assignment_writes(p_engagement_id) THEN
    RAISE EXCEPTION 'EAS_ENGAGEMENT_LOCKED'
      USING DETAIL = jsonb_build_object(
              'engagement_id', p_engagement_id,
              'engagement_state_override', v_state_override)::text;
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


--
--
-- Name: save_wo_staffing(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_wo_staffing(p_wo_id uuid, p_requirements jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_engagement_id uuid;
  v_status        text;
  v_practica      smallint;
  v_practica_id    uuid;
  v_cat_practica   uuid;
  v_category_id   uuid;
  v_staff_count   int;
  v_req           jsonb;
  v_skill         jsonb;
  v_result        jsonb;
BEGIN
  p_requirements := COALESCE(p_requirements, '[]'::jsonb);

  -- 1-2. Resolver + bloquear el work order (serializa transacciones concurrentes), autorizar,
  --      y exigir Draft (solo Draft editable — WorkOrderEdit.tsx:296-297 trata Approved/
  --      Pending_Approval/Rejected como bloqueados; cierra el bloqueo de G8).
  SELECT wo.engagement_id, wo.approval_status
    INTO v_engagement_id, v_status
    FROM public.work_orders wo
   WHERE wo.wo_id = p_wo_id
   FOR UPDATE;

  IF v_engagement_id IS NULL THEN
    RAISE EXCEPTION 'WOS_WO_NOT_FOUND'
      USING DETAIL = jsonb_build_object('wo_id', p_wo_id)::text;
  END IF;

  -- 1110-220 (plan_v3): en no-Cliente solo escriben TH, admin y el Socio.
  IF NOT (
    public.is_admin()
    OR public.is_engagement_team_member(v_engagement_id)
    OR public.is_engagement_responsible(v_engagement_id)
  ) OR NOT public.can_write_administrative_work(v_engagement_id) THEN
    RAISE EXCEPTION 'WOS_DENIED' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_status <> 'Draft' THEN
    RAISE EXCEPTION 'WOS_WO_LOCKED'
      USING DETAIL = jsonb_build_object('wo_id', p_wo_id, 'status', v_status)::text;
  END IF;

  -- 3. practica del engagement, para el chequeo de categoría cruzada (omitido si NULL — engagement
  --    legado sin servicio asignado, mismo precedente que los triggers de C2).
  SELECT e.practica INTO v_practica FROM public.engagements e WHERE e.engagement_id = v_engagement_id;
  IF v_practica IS NOT NULL THEN
    SELECT practica_id INTO v_practica_id FROM public.practicas WHERE code = v_practica;
  END IF;

  -- 4. Validar TODO el payload antes de tocar ninguna fila (todo-o-nada).
  IF EXISTS (
    SELECT 1 FROM (
      SELECT (elem->>'category_id')::uuid AS category_id
        FROM jsonb_array_elements(p_requirements) elem
    ) dup
    GROUP BY category_id
   HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'WOS_REQUIREMENT_DUPLICATE';
  END IF;

  FOR v_req IN SELECT * FROM jsonb_array_elements(p_requirements)
  LOOP
    v_category_id := (v_req->>'category_id')::uuid;
    v_staff_count := (v_req->>'staff_count')::int;

    IF v_staff_count IS NULL OR v_staff_count < 1 OR v_staff_count > 999 THEN
      RAISE EXCEPTION 'WOS_STAFF_COUNT_RANGE'
        USING DETAIL = jsonb_build_object('category_id', v_category_id, 'staff_count', v_staff_count)::text;
    END IF;

    IF v_practica_id IS NOT NULL THEN
      SELECT practica_id INTO v_cat_practica FROM public.categories WHERE category_id = v_category_id;
      IF v_cat_practica IS DISTINCT FROM v_practica_id THEN
        RAISE EXCEPTION 'WOS_CATEGORY_FOREIGN_PRACTICE'
          USING DETAIL = jsonb_build_object('category_id', v_category_id)::text;
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM (
        SELECT (s->>'skill_id')::uuid AS skill_id
          FROM jsonb_array_elements(COALESCE(v_req->'skills', '[]'::jsonb)) s
      ) dup
      GROUP BY skill_id
     HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'WOS_SKILL_DUPLICATE'
        USING DETAIL = jsonb_build_object('category_id', v_category_id)::text;
    END IF;

    FOR v_skill IN SELECT * FROM jsonb_array_elements(COALESCE(v_req->'skills', '[]'::jsonb))
    LOOP
      IF (v_skill->>'min_proficiency_level') NOT IN ('Beginner', 'Intermediate', 'Advanced') THEN
        RAISE EXCEPTION 'WOS_PROFICIENCY_INVALID'
          USING DETAIL = jsonb_build_object(
                  'category_id', v_category_id,
                  'skill_id', v_skill->>'skill_id',
                  'min_proficiency_level', v_skill->>'min_proficiency_level')::text;
      END IF;
    END LOOP;
  END LOOP;

  -- 5. Aplicar en el orden del cliente: borrar skills ausentes -> borrar requisitos ausentes
  --    (CASCADE, redundante con lo anterior pero explícito) -> upsert requisitos -> upsert skills.

  DELETE FROM public.wo_staffing_requirement_skills rs
   USING public.wo_staffing_requirements r
   WHERE rs.requirement_id = r.id
     AND r.wo_id = p_wo_id
     AND NOT EXISTS (
       SELECT 1
         FROM jsonb_array_elements(p_requirements) req
         JOIN jsonb_array_elements(COALESCE(req->'skills', '[]'::jsonb)) sk ON true
        WHERE (req->>'category_id')::uuid = r.category_id
          AND (sk->>'skill_id')::uuid = rs.skill_id
     );

  DELETE FROM public.wo_staffing_requirements r
   WHERE r.wo_id = p_wo_id
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_requirements) req
        WHERE (req->>'category_id')::uuid = r.category_id
     );

  INSERT INTO public.wo_staffing_requirements (wo_id, category_id, staff_count)
  SELECT p_wo_id, (req->>'category_id')::uuid, (req->>'staff_count')::int
    FROM jsonb_array_elements(p_requirements) req
  ON CONFLICT (wo_id, category_id) DO UPDATE
    SET staff_count = EXCLUDED.staff_count,
        updated_at  = now();

  INSERT INTO public.wo_staffing_requirement_skills (requirement_id, skill_id, min_proficiency_level)
  SELECT r.id, (sk->>'skill_id')::uuid, sk->>'min_proficiency_level'
    FROM jsonb_array_elements(p_requirements) req
    JOIN public.wo_staffing_requirements r
      ON r.wo_id = p_wo_id AND r.category_id = (req->>'category_id')::uuid
    JOIN jsonb_array_elements(COALESCE(req->'skills', '[]'::jsonb)) sk ON true
  ON CONFLICT (requirement_id, skill_id) DO UPDATE
    SET min_proficiency_level = EXCLUDED.min_proficiency_level;

  -- 6. Devolver el estado final persistido.
  SELECT jsonb_agg(
           jsonb_build_object(
             'id', r.id,
             'category_id', r.category_id,
             'staff_count', r.staff_count,
             'skills', COALESCE(sk.skills, '[]'::jsonb)
           )
         )
    INTO v_result
    FROM public.wo_staffing_requirements r
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(
               jsonb_build_object('skill_id', rs.skill_id, 'min_proficiency_level', rs.min_proficiency_level)
             ) AS skills
        FROM public.wo_staffing_requirement_skills rs
       WHERE rs.requirement_id = r.id
    ) sk ON true
   WHERE r.wo_id = p_wo_id;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;


--
--
-- Name: set_authz_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_authz_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  new.updated_at := now();
  return new;
end;
$$;


--
--
-- Name: set_client_created_by(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_client_created_by() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if tg_op = 'INSERT' then
    new.created_by_staff_id := get_my_staff_id();
  else
    new.created_by_staff_id := old.created_by_staff_id;
  end if;
  return new;
end;
$$;


--
--
-- Name: set_engagement_created_by(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_engagement_created_by() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if tg_op = 'INSERT' then
    new.created_by_staff_id := get_my_staff_id();
  else
    new.created_by_staff_id := old.created_by_staff_id;
  end if;
  return new;
end;
$$;


--
--
-- Name: set_fund_request_number(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_fund_request_number() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.request_number IS NULL THEN
    NEW.request_number := 'FR-' || to_char(now(), 'YYYY') || '-' ||
      lpad(nextval('public.fund_request_number_seq')::text, 4, '0');
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: import_historic_timesheets(text, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

-- D41 Parte I (ETL F3, 13/11/2026): importación de horas históricas YA APROBADAS dentro de EMS. Es la vía acotada para crear, en UNA transacción, los períodos
-- cerrados (is_period_locked = true), las entradas vinculadas a ellos y las líneas nativas `approved`, con procedencia en timesheet_periods (import_batch / imported_at).
-- Contrato:
--   * SECURITY INVOKER; ejecutable SOLO por el propietario (se revoca de PUBLIC, anon, authenticated y service_role en cero_06) y solo desde una sesión `postgres`
--     (la misma regla que la excepción de feriados históricos de enforce_holiday_blocking). No concede ningún bypass al usuario admin de la aplicación.
--   * Orden compatible con los triggers vigentes: períodos → entradas con period_id → líneas aprobadas (protect_approved_time_entries bloquea insertar entradas
--     en una línea que ya está aprobada). No se desactiva ningún trigger.
--   * Marca transaccional `app.etl_import = on` (solo durante la llamada; se restaura al salir): notify_timesheet_line_approval_events no emite avisos de aprobación por la importación. El período se inserta ya
--     cerrado (submitted_at técnico = instante de importación): tr_notify_timesheet_period solo actúa en UPDATE, así que no hay envío ni correo.
--   * No inventa aprobador ni fecha: approved_by y approved_at salen del payload y pueden ser NULL (evidencia del legacy conservada tal cual).
--   * Atómica y estricta: un lote ya importado, una entrada sin línea, una línea sin entradas, un total de período distinto de la suma de sus entradas o una entrada
--     fuera de la semana de su período abortan toda la llamada sin dejar nada.
CREATE FUNCTION public.import_historic_timesheets(p_batch text, p_periods jsonb, p_entries jsonb, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO public
AS $$
DECLARE
  v_now     constant timestamptz := now();
  v_periods integer;
  v_entries integer;
  v_lines   integer;
  v_bad     integer;
  v_prev_import text := current_setting('app.etl_import', true);
  v_prev_hours  text := current_setting('etl.f3_historical_hours', true);
BEGIN
  -- Sesión propietaria: `postgres` (la conexión del operador en Supabase) o un superusuario de la base (la base scratch de las pruebas). Un rol de la API nunca llega aquí (sin EXECUTE).
  IF NOT (session_user = 'postgres' OR COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = session_user), false)) THEN
    RAISE EXCEPTION 'IMPORT_NOT_ALLOWED: solo la sesión propietaria puede importar horas históricas' USING ERRCODE = '42501';
  END IF;
  IF p_batch IS NULL OR p_batch !~ '^legacy:[A-Za-z0-9_]+:d41$' THEN
    RAISE EXCEPTION 'IMPORT_BATCH_INVALID: %', COALESCE(p_batch, '(nulo)') USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_periods) IS DISTINCT FROM 'array' OR jsonb_typeof(p_entries) IS DISTINCT FROM 'array' OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_periods) = 0 OR jsonb_array_length(p_entries) = 0 OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'IMPORT_PAYLOAD_INVALID: períodos, entradas y líneas deben ser arreglos no vacíos' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.timesheet_periods WHERE import_batch = p_batch) THEN
    RAISE EXCEPTION 'IMPORT_BATCH_EXISTS: el lote % ya tiene períodos importados', p_batch USING ERRCODE = '23505';
  END IF;

  -- Las marcas valen solo dentro de esta llamada: al terminar se restauran (el resto de la transacción del llamador vuelve a emitir avisos normalmente).
  PERFORM set_config('app.etl_import', 'on', true);
  PERFORM set_config('etl.f3_historical_hours', 'on', true);

  -- 1) períodos cerrados
  INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year, total_hours, submitted_at, is_period_locked, import_batch, imported_at)
  SELECT (x->>'periodId')::uuid, (x->>'staffId')::uuid, (x->>'weekStart')::date, (x->>'weekNumber')::integer, (x->>'year')::integer,
         (x->>'totalHours')::numeric, v_now, true, p_batch, v_now
    FROM jsonb_array_elements(p_periods) x;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  -- 2) entradas ya vinculadas a su período
  INSERT INTO public.time_entries (time_id, date_worked, hours_logged, staff_id, engagement_id, activity_id, description, period_id, is_forecast, etl_split_index)
  SELECT (x->>'timeId')::uuid, (x->>'dateWorked')::date, (x->>'hours')::numeric, (x->>'staffId')::uuid, (x->>'engagementId')::uuid, (x->>'activityId')::uuid,
         NULL, (x->>'periodId')::uuid, false, COALESCE((x->>'etlSplitIndex')::smallint, 1)
    FROM jsonb_array_elements(p_entries) x;
  GET DIAGNOSTICS v_entries = ROW_COUNT;

  -- 3) líneas nativas aprobadas (después de las entradas: protect_approved_time_entries)
  INSERT INTO public.timesheet_line_approvals (approval_id, period_id, engagement_id, activity_id, status, approved_by, approved_at)
  SELECT (x->>'approvalId')::uuid, (x->>'periodId')::uuid, (x->>'engagementId')::uuid, (x->>'activityId')::uuid, 'approved',
         NULLIF(x->>'approvedBy', '')::uuid, NULLIF(x->>'approvedAt', '')::timestamptz
    FROM jsonb_array_elements(p_lines) x;
  GET DIAGNOSTICS v_lines = ROW_COUNT;

  IF v_periods <> jsonb_array_length(p_periods) OR v_entries <> jsonb_array_length(p_entries) OR v_lines <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'IMPORT_COUNT_MISMATCH: períodos %/%, entradas %/%, líneas %/%', v_periods, jsonb_array_length(p_periods), v_entries, jsonb_array_length(p_entries), v_lines, jsonb_array_length(p_lines);
  END IF;

  -- coherencia: el total de cada período es la suma de sus entradas
  SELECT count(*) INTO v_bad FROM public.timesheet_periods p
   WHERE p.import_batch = p_batch AND p.total_hours IS DISTINCT FROM COALESCE((SELECT sum(te.hours_logged) FROM public.time_entries te WHERE te.period_id = p.period_id), 0);
  IF v_bad > 0 THEN RAISE EXCEPTION 'IMPORT_PERIOD_TOTAL_MISMATCH: % períodos con total distinto de la suma de sus entradas', v_bad; END IF;

  -- coherencia: toda entrada es de la persona del período y cae en su semana (lunes a domingo)
  SELECT count(*) INTO v_bad FROM public.time_entries te JOIN public.timesheet_periods p ON p.period_id = te.period_id
   WHERE p.import_batch = p_batch AND (te.staff_id <> p.staff_id OR te.date_worked < p.week_start_date OR te.date_worked > p.week_start_date + 6);
  IF v_bad > 0 THEN RAISE EXCEPTION 'IMPORT_ENTRY_OUTSIDE_PERIOD: % entradas fuera de la persona o la semana de su período', v_bad; END IF;

  -- coherencia: cada (período, encargo, actividad) con entradas tiene su línea y cada línea tiene entradas
  SELECT count(*) INTO v_bad FROM (
    (SELECT te.period_id, te.engagement_id, te.activity_id FROM public.time_entries te JOIN public.timesheet_periods p ON p.period_id = te.period_id WHERE p.import_batch = p_batch
     EXCEPT SELECT tla.period_id, tla.engagement_id, tla.activity_id FROM public.timesheet_line_approvals tla JOIN public.timesheet_periods p ON p.period_id = tla.period_id WHERE p.import_batch = p_batch)
    UNION ALL
    (SELECT tla.period_id, tla.engagement_id, tla.activity_id FROM public.timesheet_line_approvals tla JOIN public.timesheet_periods p ON p.period_id = tla.period_id WHERE p.import_batch = p_batch
     EXCEPT SELECT te.period_id, te.engagement_id, te.activity_id FROM public.time_entries te JOIN public.timesheet_periods p ON p.period_id = te.period_id WHERE p.import_batch = p_batch)
  ) q;
  IF v_bad > 0 THEN RAISE EXCEPTION 'IMPORT_LINE_MISMATCH: % combinaciones período/encargo/actividad sin su par entrada/línea', v_bad; END IF;

  PERFORM set_config('app.etl_import', COALESCE(v_prev_import, ''), true);
  PERFORM set_config('etl.f3_historical_hours', COALESCE(v_prev_hours, ''), true);
  RETURN jsonb_build_object('periods', v_periods, 'entries', v_entries, 'lines', v_lines, 'batch', p_batch);
END;
$$;

COMMENT ON FUNCTION public.import_historic_timesheets(text, jsonb, jsonb, jsonb) IS
  'D41 Parte I (ETL F3): importa horas históricas aprobadas (períodos cerrados + entradas + líneas approved) en una transacción, con procedencia en timesheet_periods. Solo el propietario; sin avisos de aprobación.';


--
-- Name: seed_initial_holidays(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- ETL fase 1 (bugs/ETL/carga/fase1/plan_v2.md F1-M07): el INSERT con CROSS JOIN a la ficha fija de
-- cero_14 se sustituye por la función public.seed_initial_holidays(uuid). Una instalación nueva
-- NO tiene ningún feriado hasta que la consola de fase 1 la ejecuta con el administrador ya
-- confirmado; el CROSS JOIN contra un staff inexistente habría omitido las 28 filas en silencio.
--
-- Contrato:
--   * LANGUAGE plpgsql, SECURITY INVOKER, search_path = public. Ejecutable SOLO por el propietario
--     de las migraciones (conexión SQL del operador): se revoca de PUBLIC, anon, authenticated y
--     service_role. Una función que escribe feriados a nombre de otra persona no se expone por API.
--   * Valida que p_created_by sea un staff activo, no borrado, enlazado a Auth y con rol efectivo admin.
--   * Compara las filas existentes con el catálogo y el autor esperado ANTES de aceptar una
--     reanudación: un feriado con la misma (fecha, oficina) pero nombre o autor distinto aborta toda
--     la llamada, sin sobrescribir nada.
--   * Inserta solo los faltantes; una repetición correcta no modifica ninguna fila.
--   * Comprueba el conjunto esperado completo y devuelve 28.
CREATE FUNCTION public.seed_initial_holidays(p_created_by uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO public
AS $$
DECLARE
  v_expected constant integer := 28;
  v_inserted integer;
  v_present  integer;
  v_conflicts text;
BEGIN
  IF p_created_by IS NULL THEN
    RAISE EXCEPTION 'HOLIDAYS_ACTOR_INVALID: falta el staff autor';
  END IF;

  -- El rol se consulta con el helper SECURITY DEFINER has_role(), no con una lectura directa de la
  -- tabla de roles: la suite B2 exige que toda función de public que lea esa tabla sea SECURITY
  -- DEFINER del dueño. El helper comprueba el espejo app_role = admin, que handle_new_user() y
  -- admin_set_user_role_key() mantienen sincronizado con role_key = admin.
  IF NOT EXISTS (
    SELECT 1
      FROM public.staff s
     WHERE s.staff_id = p_created_by
       AND s.is_active IS TRUE
       AND s.deleted_at IS NULL
       AND s.auth_user_id IS NOT NULL
       AND public.has_role(s.auth_user_id, 'admin'::public.app_role)
  ) THEN
    RAISE EXCEPTION 'HOLIDAYS_ACTOR_INVALID: % no es un staff activo, enlazado a Auth y con rol admin', p_created_by;
  END IF;

  -- Repetible dentro de una misma transacción: se descarta cualquier copia previa.
  DROP TABLE IF EXISTS pg_temp._seed_holidays_catalog;
  CREATE TEMP TABLE _seed_holidays_catalog (
    holiday_date date NOT NULL,
    holiday_name text NOT NULL,
    oficina smallint NOT NULL,
    PRIMARY KEY (holiday_date, oficina)
  ) ON COMMIT DROP;

  INSERT INTO _seed_holidays_catalog (holiday_date, holiday_name, oficina)
  SELECT v.holiday_date::date, v.holiday_name, v.oficina
  FROM (VALUES
  -- 2026 — getBoliviaNationalHolidays(2026), con traslado dominical
  ('2026-01-01', 'Año Nuevo',                                     0),
  ('2026-01-22', 'Día del Estado Plurinacional',                  0),
  ('2026-02-16', 'Lunes de Carnaval',                              0),
  ('2026-02-17', 'Martes de Carnaval',                             0),
  ('2026-04-03', 'Viernes Santo',                                  0),
  ('2026-05-01', 'Día del Trabajo',                                0),
  ('2026-06-04', 'Corpus Christi',                                 0),
  ('2026-06-22', 'Año Nuevo Andino Amazónico',                     0),
  ('2026-07-16', 'Aniversario del Departamento de La Paz',         1),
  ('2026-08-06', 'Día de la Independencia',                        0),
  ('2026-09-24', 'Aniversario del Departamento de Santa Cruz',     2),
  ('2026-11-02', 'Día de los Difuntos',                            0),
  ('2026-12-25', 'Navidad',                                        0),
  -- 2026 — extras del catálogo maestro, nombre con sufijo protegido (decisión 2026-08-23)
  ('2026-06-05', 'Puente (Adicional)',                             0),
  ('2026-08-07', 'Puente (Adicional)',                             0),
  -- 2027 — getBoliviaNationalHolidays(2027), con traslado dominical
  ('2027-01-01', 'Año Nuevo',                                     0),
  ('2027-01-22', 'Día del Estado Plurinacional',                  0),
  ('2027-02-08', 'Lunes de Carnaval',                              0),
  ('2027-02-09', 'Martes de Carnaval',                             0),
  ('2027-03-26', 'Viernes Santo',                                  0),
  ('2027-05-01', 'Día del Trabajo',                                0),
  ('2027-05-27', 'Corpus Christi',                                 0),
  ('2027-06-21', 'Año Nuevo Andino Amazónico',                     0),
  ('2027-07-16', 'Aniversario del Departamento de La Paz',         1),
  ('2027-08-06', 'Día de la Independencia',                        0),
  ('2027-09-24', 'Aniversario del Departamento de Santa Cruz',     2),
  ('2027-11-02', 'Día de los Difuntos',                            0),
  ('2027-12-25', 'Navidad',                                        0)
  ) AS v(holiday_date, holiday_name, oficina);

  IF (SELECT count(*) FROM _seed_holidays_catalog) <> v_expected THEN
    RAISE EXCEPTION 'HOLIDAYS_CATALOG_INVALID: el catálogo literal no tiene % filas', v_expected;
  END IF;

  SELECT string_agg(format('%s/oficina %s', h.holiday_date, h.oficina), ', ' ORDER BY h.holiday_date, h.oficina)
    INTO v_conflicts
    FROM public.holidays h
    JOIN _seed_holidays_catalog c ON c.holiday_date = h.holiday_date AND c.oficina = h.oficina
   WHERE h.holiday_name IS DISTINCT FROM c.holiday_name
      OR h.created_by IS DISTINCT FROM p_created_by;
  IF v_conflicts IS NOT NULL THEN
    RAISE EXCEPTION 'HOLIDAYS_CONFLICT: feriados existentes contradicen el catálogo o el autor esperado: %', v_conflicts;
  END IF;

  INSERT INTO public.holidays (holiday_date, holiday_name, oficina, created_by)
  SELECT c.holiday_date, c.holiday_name, c.oficina, p_created_by
    FROM _seed_holidays_catalog c
   WHERE NOT EXISTS (
     SELECT 1 FROM public.holidays h
      WHERE h.holiday_date = c.holiday_date AND h.oficina = c.oficina
   );
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT count(*) INTO v_present
    FROM _seed_holidays_catalog c
    JOIN public.holidays h
      ON h.holiday_date = c.holiday_date AND h.oficina = c.oficina
     AND h.holiday_name = c.holiday_name AND h.created_by = p_created_by;
  IF v_present <> v_expected THEN
    RAISE EXCEPTION 'HOLIDAYS_INCOMPLETE: el calendario tiene % de % filas esperadas (insertadas en esta llamada: %)', v_present, v_expected, v_inserted;
  END IF;

  RETURN v_present;
END;
$$;

COMMENT ON FUNCTION public.seed_initial_holidays(uuid) IS
  'ETL fase 1: siembra el calendario inicial (28 feriados) a nombre de un administrador confirmado. Solo propietario; repetible sin modificar filas; aborta ante contradicciones.';


--
--
-- Name: staff_id_number_conflict(text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.staff_id_number_conflict(p_id_number text, p_exclude_staff_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_first text;
  v_last  text;
begin
  if not (public.has_permission('staff.create') or public.has_permission('staff.update')) then
    raise exception 'Permission denied: staff.create or staff.update required'
      using errcode = 'insufficient_privilege';
  end if;

  if p_id_number is null or btrim(p_id_number) = '' then
    return jsonb_build_object('conflict', false);
  end if;

  select first_name, last_name into v_first, v_last
  from staff
  where id_number = btrim(p_id_number)
    and deleted_at is null
    and (p_exclude_staff_id is null or staff_id <> p_exclude_staff_id)
  limit 1;

  if v_first is null then
    return jsonb_build_object('conflict', false);
  end if;

  return jsonb_build_object('conflict', true, 'first_name', v_first, 'last_name', v_last);
end;
$$;


--
--
-- Name: start_timer_entry(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.start_timer_entry(p_engagement_id uuid, p_activity_id uuid, p_description text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id uuid;
  v_existing_id uuid;
  v_new_id uuid;
BEGIN
  SELECT staff_id INTO v_staff_id
  FROM staff WHERE auth_user_id = auth.uid();

  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'No staff record linked to current user';
  END IF;

  SELECT timer_id INTO v_existing_id
  FROM timer_entries
  WHERE staff_id = v_staff_id AND ended_at IS NULL;

  IF v_existing_id IS NOT NULL THEN
    RAISE EXCEPTION 'RUNNING_TIMER_EXISTS:%', v_existing_id;
  END IF;

  INSERT INTO timer_entries (staff_id, engagement_id, activity_id, description, started_at)
  VALUES (v_staff_id, p_engagement_id, p_activity_id, p_description, now())
  RETURNING timer_id INTO v_new_id;

  RETURN v_new_id;
END;
$$;


--
--
-- Name: stop_timer_entry(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.stop_timer_entry(p_timer_id uuid, p_ended_at timestamp with time zone DEFAULT now()) RETURNS TABLE(timer_id uuid, duration_minutes integer)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff_id uuid;
  v_started_at timestamptz;
  v_clamped_end timestamptz;
  v_raw_minutes numeric;
  v_duration integer;
BEGIN
  SELECT s.staff_id INTO v_staff_id
  FROM staff s WHERE s.auth_user_id = auth.uid();

  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'No staff record linked to current user';
  END IF;

  SELECT te.started_at INTO v_started_at
  FROM timer_entries te
  WHERE te.timer_id = p_timer_id
    AND te.staff_id = v_staff_id
    AND te.ended_at IS NULL;

  IF v_started_at IS NULL THEN
    RAISE EXCEPTION 'Timer not found, not yours, or already stopped';
  END IF;

  v_clamped_end := LEAST(p_ended_at, v_started_at + interval '8 hours');
  v_raw_minutes := EXTRACT(EPOCH FROM (v_clamped_end - v_started_at)) / 60;
  v_duration := LEAST(480, GREATEST(5, ROUND(v_raw_minutes / 5.0) * 5));

  UPDATE timer_entries te
  SET ended_at = v_clamped_end,
      duration_minutes = v_duration
  WHERE te.timer_id = p_timer_id;

  RETURN QUERY SELECT p_timer_id, v_duration;
END;
$$;


--
--
-- Name: submit_timesheet_safe(uuid, uuid, uuid[], uuid[], boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean) RETURNS jsonb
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
BEGIN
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

      v_effective_auto := p_is_auto_approved OR COALESCE(v_skip_approval, false);
    END IF;

    -- 4. Fetch existing line approval for this (period, engagement, activity)
    SELECT approval_id, status, updated_at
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

          IF v_max_te_updated IS NOT NULL AND v_max_te_updated > v_existing.updated_at THEN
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


--
--
-- Name: sync_worksheet_status_from_work_order(); Type: FUNCTION; Schema: public; Owner: -
--
-- BUG 1028-216 — el estado de la Matriz de Trabajo (activity_worksheets.status) sigue a las
-- aprobaciones de su Orden de Trabajo (bugs/1028-216/plan_v2.md). El trigger está en cero_04
-- (tr_sync_worksheet_status_from_wo) y el REVOKE en cero_06.
--
-- Hasta acá nadie movía `status`: la matriz nacía en `draft` y ahí quedaba, aunque su OT estuviera
-- aprobada por el Socio y por Riesgos. Las aprobaciones las escribe el navegador directo sobre
-- work_orders (useWorkOrderMutations, dos sentencias por acción), así que la sincronización va en la
-- base: corre en la misma transacción que cada escritura de la OT y cubre a todos los llamadores.
--
-- REGLA (decisión de negocio, Neil 2026-10-30). Aprobada <=> OT cerrada (approval_status='Approved')
-- + firma del Socio (approved_at) + pista de Riesgos vigente, que es una de:
--   · risk_status = 'Approved'            (flujo normal);
--   · risk_status = 'Emergency_Approved'  (emergencia: Riesgo + Socio de Riesgos);
--   · risk_status = 'Pending' con emergency_partner_at conservado: el Gerente completó los datos de
--     una OT aprobada por emergencia (useCompleteRiskAssessment) y Riesgos todavía no hizo la
--     revisión posterior. La aprobación de emergencia sigue en pie y la OT sigue cargable, así que la
--     matriz no baja. emergency_partner_at es lo que distingue este Pending de un retiro:
--     useRejectRisk y useRevertRiskApproval lo limpian, la compleción no.
--     INVARIANTE: toda vía que retire o rechace la pista de Riesgos debe limpiar
--     emergency_partner_at, o la matriz quedaría Aprobada.
-- Cualquier otro caso es Borrador (falta una pista, se deshace, Riesgos rechaza, OT en
-- Draft/Rejected/Pending_Approval). approval_status solo no alcanza: useRejectRisk lo deja en
-- 'Approved' con Riesgos 'Rejected' (pistas independientes, ver wo_guard_partner_signature).
--
-- No toca las matrices `archived` ni las que no tienen wo_id. Solo escribe si el estado cambia.
--
-- SECURITY DEFINER: quien aprueba Riesgos (risk_partner, SQR) no pasa worksheet_team_update, y la
-- sincronización no puede depender de esa política. No atrapa excepciones: si falla, la escritura de
-- la OT se revierte con ella y las dos nunca divergen.
--
-- AFTER UPDATE sin `OF`: los BEFORE (enforce_administrative_work_order_rules, guardas) cambian
-- columnas que no están en el SET de la sentencia; la guarda de abajo mira la fila ya normalizada.
--
-- Notificación: notify_worksheet_events() (20260911100200) avisa `worksheet.sent_to_quality` en
-- draft -> approved. Esta sincronización no es un envío a revisión de calidad (D-38): marca la
-- transacción con `ems.worksheet_status_sync` y aquella función la respeta. La marca se restaura
-- apenas termina el UPDATE (los AFTER ROW de activity_worksheets corren al cerrar la sentencia).


CREATE FUNCTION public.sync_worksheet_status_from_work_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_target text;
BEGIN
  IF NEW.approval_status IS NOT DISTINCT FROM OLD.approval_status
     AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at
     AND NEW.risk_status IS NOT DISTINCT FROM OLD.risk_status
     AND NEW.emergency_partner_at IS NOT DISTINCT FROM OLD.emergency_partner_at THEN
    RETURN NULL;
  END IF;

  v_target := CASE
    WHEN NEW.approval_status = 'Approved'
     AND NEW.approved_at IS NOT NULL
     AND (COALESCE(NEW.risk_status, '') IN ('Approved', 'Emergency_Approved')
          OR (NEW.risk_status = 'Pending' AND NEW.emergency_partner_at IS NOT NULL))
    THEN 'approved' ELSE 'draft' END;

  PERFORM set_config('ems.worksheet_status_sync', 'on', true);

  UPDATE public.activity_worksheets
     SET status = v_target, updated_at = now()
   WHERE wo_id = NEW.wo_id
     AND status <> 'archived'
     AND status IS DISTINCT FROM v_target;

  PERFORM set_config('ems.worksheet_status_sync', '', true);
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.sync_worksheet_status_from_work_order() IS
  '1028-216: deriva activity_worksheets.status (approved/draft) de las dos pistas de aprobación de la OT (Riesgos vigente = Approved | Emergency_Approved | Pending tras completar datos de emergencia, con emergency_partner_at). No toca archived ni matrices sin wo_id. No dispara worksheet.sent_to_quality.';


--
--
-- Name: sync_worksheet_to_wo_budget(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_worksheet_to_wo_budget(p_worksheet_id uuid, p_wo_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_wo RECORD;
BEGIN
    -- Get work order details for rate calculation
    SELECT wo_id, currency, season_mode INTO v_wo
    FROM work_orders
    WHERE wo_id = p_wo_id;

    IF v_wo IS NULL THEN
        RAISE EXCEPTION 'Work order not found: %', p_wo_id;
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


--
--
-- Name: unsubmit_timesheet_safe(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.unsubmit_timesheet_safe(p_period_id uuid) RETURNS void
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


--
--
-- Name: update_category_for_practice(uuid, text, integer, numeric, numeric, numeric, numeric, boolean, boolean, public.app_role); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_category_for_practice(p_category_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) RETURNS public.categories
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_practica_id uuid;
  v_old_pos    integer;
  v_total      integer;
  v_new_pos    integer;
  v_row        public.categories;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Permission denied: admin only';
  END IF;

  -- Lock the target category.
  SELECT practica_id, display_order
    INTO v_practica_id, v_old_pos
    FROM public.categories
   WHERE category_id = p_category_id
   FOR UPDATE;

  IF v_practica_id IS NULL THEN
    RAISE EXCEPTION 'Category not found';
  END IF;

  SELECT COUNT(*) INTO v_total
    FROM public.categories
   WHERE practica_id = v_practica_id;

  -- Clamp requested order to the valid range.
  v_new_pos := GREATEST(1, LEAST(COALESCE(p_display_order, v_old_pos), v_total));

  IF v_new_pos <> v_old_pos THEN
    IF v_new_pos < v_old_pos THEN
      -- Moving up: push the block [new, old-1] down by one.
      UPDATE public.categories
         SET display_order = display_order + 1
       WHERE practica_id = v_practica_id
         AND display_order >= v_new_pos
         AND display_order <  v_old_pos;
    ELSE
      -- Moving down: pull the block [old+1, new] up by one.
      UPDATE public.categories
         SET display_order = display_order - 1
       WHERE practica_id = v_practica_id
         AND display_order >  v_old_pos
         AND display_order <= v_new_pos;
    END IF;
  END IF;

  UPDATE public.categories
     SET category_name          = p_category_name,
         display_order          = v_new_pos,
         rate_high_bob          = p_rate_high_bob,
         rate_low_bob           = p_rate_low_bob,
         rate_high_usd          = p_rate_high_usd,
         rate_low_usd           = p_rate_low_usd,
         can_approve_wo         = p_can_approve_wo,
         can_approve_timesheets = p_can_approve_timesheets,
         default_app_role       = p_default_app_role,
         updated_at             = now()
   WHERE category_id = p_category_id
   RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;


--
--
-- Name: update_timesheet_minmax_settings(numeric, numeric, numeric, numeric, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_timesheet_minmax_settings(p_daily_min numeric, p_daily_max numeric, p_weekly_min numeric, p_weekly_max numeric, p_work_days integer DEFAULT 5) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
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


--
--
-- Name: update_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


--
--
-- Name: tla_mark_corrected_on_entry_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tla_mark_corrected_on_entry_delete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Borrar una celda de una fila RECHAZADA es corregirla, pero la celda borrada ya no aporta su
  -- updated_at a la comparación de submit_timesheet_safe. Se deja constancia en la aprobación
  -- (corrected_at) y submit la trata como corregida. No se tocan las demás celdas de la fila:
  -- actualizarlas pasaría otra vez por las validaciones de carga (OT aprobada, fechas del
  -- encargo...) y dos borrados en paralelo de la misma fila se bloquearían entre sí. Aquí cada
  -- borrado solo toma la fila de la aprobación, siempre la misma, así que se encolan sin ciclo.
  IF OLD.period_id IS NULL OR COALESCE(OLD.is_forecast, false) THEN
    RETURN NULL;
  END IF;

  UPDATE public.timesheet_line_approvals
     SET corrected_at = now()
   WHERE period_id = OLD.period_id
     AND engagement_id = OLD.engagement_id
     AND activity_id = OLD.activity_id
     AND status = 'rejected';

  RETURN NULL;
END;
$$;


--
--
-- Name: tla_clear_is_reverted(); Type: FUNCTION; Schema: public; Owner: -
--

-- Las marcas del rechazo en curso se apagan solas, así ningún camino que cambie el estado tiene
-- que acordarse de limpiarlas:
--   * is_reverted ("Reversión aprobada") solo vale mientras la fila sigue rechazada;
--   * corrected_at (celda borrada) vale para ESTE rechazo; al cambiar de estado se descarta.
CREATE FUNCTION public.tla_clear_is_reverted() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'rejected' THEN
    NEW.is_reverted := false;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.corrected_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: validate_email_domain(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_email_domain() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  allowed_domain TEXT;
  user_domain TEXT;
BEGIN
  -- Get allowed domain from global_settings
  SELECT setting_value INTO allowed_domain
  FROM public.global_settings
  WHERE setting_key = 'ALLOWED_EMAIL_DOMAIN';

  -- If no setting found or empty, allow all domains
  IF allowed_domain IS NULL OR allowed_domain = '' THEN
    RETURN NEW;
  END IF;

  -- Extract domain from email
  user_domain := split_part(NEW.email, '@', 2);

  -- Check if domain matches (case-insensitive)
  IF lower(user_domain) != lower(allowed_domain) THEN
    RAISE EXCEPTION 'Registration restricted to @% emails only', allowed_domain;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: validate_submission_has_entries(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_submission_has_entries() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_entry_count integer;
BEGIN
  -- Only fires when submitted_at transitions NULL -> NOT NULL (via WHEN clause)
  SELECT COUNT(*) INTO v_entry_count
  FROM time_entries te
  WHERE te.staff_id = NEW.staff_id
    AND te.date_worked >= NEW.week_start_date
    AND te.date_worked <= NEW.week_start_date + 4  -- Monday through Friday inclusive
    AND te.is_forecast = false;

  IF v_entry_count = 0 THEN
    RAISE EXCEPTION 'SUBMIT_NO_ENTRIES: Cannot submit a timesheet with no time entries for week starting %', NEW.week_start_date;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: validate_timer_entry_duration(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_timer_entry_duration() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.ended_at IS NOT NULL THEN
    IF NEW.ended_at > NEW.started_at + interval '8 hours' THEN
      RAISE EXCEPTION 'Timer entry cannot exceed 8 hours';
    END IF;
  END IF;
  IF NEW.duration_minutes IS NOT NULL AND NEW.duration_minutes > 480 THEN
    RAISE EXCEPTION 'Duration cannot exceed 480 minutes (8 hours)';
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: FUNCTION validate_timer_entry_duration(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_timer_entry_duration() IS 'Validates 8h max on timer_entries. Legacy data cleaned by migration (Bug 0213-31).';


--
--
-- Name: wo_guard_risk_approval(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.wo_guard_risk_approval() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if public.is_admin() then
    return new;
  end if;

  -- Acto de aprobación / rechazo de Riesgos:
  --   * registrar aprobador (risk_approved_by no nulo)
  --   * transición de risk_status a un veredicto (Approved / Rejected / Emergency_Approved).
  --     'Pending' queda fuera: lo escriben submit/complete/revert (no es aprobación).
  --   * pasos de emergencia (review / partner sign-off).
  if (
    (new.risk_approved_by is distinct from old.risk_approved_by and new.risk_approved_by is not null)
    or (new.risk_status is distinct from old.risk_status
        and new.risk_status in ('Approved', 'Rejected', 'Emergency_Approved'))
    or (new.emergency_review_by is distinct from old.emergency_review_by and new.emergency_review_by is not null)
    or (new.emergency_partner_by is distinct from old.emergency_partner_by and new.emergency_partner_by is not null)
  ) and not public.can_approve_wo_risk(new.engagement_id) then
    raise exception 'Solo un aprobador de Riesgos autorizado puede aprobar o rechazar la seccion de Riesgos de esta OT';
  end if;

  return new;
end;
$$;


--
--
-- Name: validate_expense_type_active(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_expense_type_active() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
-- Tipo de gasto desactivado (docs/plan-contabilidad-gastos.md, Fase 1.7 / V4): no se puede
-- usar en un gasto ni en un presupuesto de OT NUEVOS, ni al cambiar el tipo de uno existente.
-- Lo ya registrado conserva su tipo: editar otro campo de un gasto viejo sigue funcionando.
-- Se desactiva en vez de borrar porque borrar un tipo en uso rompería los datos anteriores.
BEGIN
  IF NEW.expense_type_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.expense_type_id IS DISTINCT FROM OLD.expense_type_id)
     AND EXISTS (SELECT 1 FROM public.expense_types et
                  WHERE et.expense_type_id = NEW.expense_type_id AND NOT et.is_active) THEN
    RAISE EXCEPTION 'El tipo de gasto está desactivado; elija otro';
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: wo_in_my_fund_request(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.wo_in_my_fund_request(p_wo_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.fund_request_work_orders frwo
    join public.fund_requests fr on fr.fund_request_id = frwo.fund_request_id
    where frwo.wo_id = p_wo_id
      -- Solo solicitudes YA ENVIADAS: un borrador no debe conceder lectura de la
      -- OT base (en borrador la info viene de la vista segura
      -- fund_request_selectable_work_orders).
      and fr.status <> 'borrador'
      and (
        fr.requester_staff_id = get_my_staff_id()
        or frwo.manager_staff_id = get_my_staff_id()
        -- Contabilidad: el MISMO corte que fr_select_accounting (helper único).
        or public.fr_accounting_sees(fr.status, fr.cancelled_from_status)
      )
  );
$$;


--
--
-- Name: FUNCTION wo_in_my_fund_request(p_wo_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.wo_in_my_fund_request(p_wo_id uuid) IS 'True si la OT está incluida en una solicitud de fondos ENVIADA donde el usuario es solicitante, gerente de esa OT, o Contabilidad (expense_settlement.read) con la solicitud en fase contable. Habilita el embed work_order de los selects de fondos sin abrir la tabla base work_orders.';


--
--
-- Name: activity_worksheet_cells; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activity_worksheet_cells (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    worksheet_id uuid NOT NULL,
    category_id uuid NOT NULL,
    activity_id uuid NOT NULL,
    budget_hours numeric(10,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT activity_worksheet_cells_budget_hours_check CHECK ((budget_hours >= (0)::numeric))
);


--
--
-- Name: activity_worksheets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activity_worksheets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    engagement_id uuid NOT NULL,
    wo_id uuid,
    version integer DEFAULT 1 NOT NULL,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    notes text,
    created_by_staff_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT activity_worksheets_status_check CHECK (status IN ('draft', 'approved', 'archived'))
);


--
--
-- Name: auth_login_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_login_attempts (
    email_normalized text NOT NULL,
    attempts_count integer DEFAULT 0 NOT NULL,
    last_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    locked_until timestamp with time zone
);


--
--
-- Name: authorization_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.authorization_permissions (
    permission_key text NOT NULL,
    module_key text NOT NULL,
    action_key text NOT NULL,
    label_key text NOT NULL,
    description text,
    is_sensitive boolean DEFAULT false NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
--
-- Name: TABLE authorization_permissions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.authorization_permissions IS 'Catálogo de permisos atómicos. permission_key = "<modulo>.<accion>" (p.ej. client.read).';


--
--
-- Name: authorization_role_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.authorization_role_permissions (
    role_key text NOT NULL,
    permission_key text NOT NULL,
    scope_key text DEFAULT 'none'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT authz_rp_scope_chk CHECK ((scope_key = ANY (ARRAY['firm'::text, 'assigned_clients'::text, 'assigned_engagements'::text, 'own'::text, 'department'::text, 'none'::text])))
);


--
--
-- Name: TABLE authorization_role_permissions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.authorization_role_permissions IS 'Matriz rol x permiso con scope_key (ABAC). Una fila = una concesión. Objetivo: 737 filas.';


--
--
-- Name: COLUMN authorization_role_permissions.scope_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.authorization_role_permissions.scope_key IS 'Alcance del dato: firm | assigned_clients | assigned_engagements | own | department | none.';


--
--
-- Name: authorization_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.authorization_roles (
    role_key text NOT NULL,
    label_key text NOT NULL,
    description text,
    is_active boolean DEFAULT true NOT NULL,
    is_system boolean DEFAULT false NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    legacy_app_role public.app_role
);


--
--
-- Name: TABLE authorization_roles; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.authorization_roles IS 'Catálogo de roles de negocio (reemplaza el enum app_role). role_key = identificador técnico.';


--
--
-- Name: COLUMN authorization_roles.legacy_app_role; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.authorization_roles.legacy_app_role IS 'Valor del enum app_role con el que se espeja este rol para las políticas RLS legacy que aún usan has_role(). Es el NIVEL jerárquico equivalente, no el rol de negocio: varios role_key comparten el mismo legacy_app_role.';


--
--
-- Name: clients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clients (
    client_id uuid DEFAULT gen_random_uuid() NOT NULL,
    client_legal_name character varying(255) NOT NULL,
    tax_id character varying(50) NOT NULL,
    industry_id uuid,
    -- Cobranzas Fase 5 (issue #352, decisiones del operador Q20/Q52): los tres contact_* que
    -- vivian aca se retiran. Un solo contacto por cliente no alcanzaba: Cobranzas necesita el
    -- contacto de FINANZAS, que casi nunca es el mismo que el contacto general del encargo.
    -- Ahora van en public.client_contacts, con tipo y varios por tipo.
    address text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    created_by_staff_id uuid,
    -- ETL fase 1 (bugs/ETL/carga/fase1/plan_v2.md §3, modelo de clientes de ETL 02): todos
    -- nullable y SIN default; dominios, par padre/relación y FK en cero_03 / cero_04. El
    -- guardado operativo (save_client_with_contacts) no los envía: INSERT deja NULL, UPDATE los conserva.
    -- 1116-237: la excepción es el par parent_client_id/parent_relationship, que la ficha ya edita
    -- (clave ausente = se conserva; null = se quita). El grafo lo valida trg_clients_parent_graph.
    operating_name character varying(255),
    client_type text,
    parent_client_id uuid,
    parent_relationship text,
    client_origin text,
    billing_tax_treatment text,
    -- 1028-211: quién activó o desactivó el cliente por última vez, y cuándo. Los llena el trigger
    -- trg_clients_enforce_activation con la sesión; no se escriben desde la app.
    activated_at timestamp with time zone,
    activated_by_staff_id uuid,
    deactivated_at timestamp with time zone,
    deactivated_by_staff_id uuid,
    -- Rechazo de un cliente Pendiente (docs/plan-rechazo-cliente-consolidado.md): solo el último. Los escriben
    -- reject_client y el reenvío de save_client_with_contacts; trg_clients_enforce_activation los protege.
    rejected_at timestamp with time zone,
    rejected_by_staff_id uuid,
    rejection_reason text,
    -- Nombre corto (docs/plan-nombre-corto-cliente.md): opcional, lo escribe la ficha por
    -- save_client_with_contacts. Arma el nombre del encargo en lugar de la razón social. No es
    -- operating_name (nombre operativo de la carga ETL), que no se toca.
    short_name character varying(150)
);


--
--
-- Name: COLUMN clients.tax_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clients.tax_id IS 'NIT del cliente. NO es único: proyectos, sucursales y fideicomisos comparten NIT (p. ej. 99001, NIT genérico). La identidad técnica es client_id.';


--
--
-- Name: COLUMN clients.created_by_staff_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clients.created_by_staff_id IS 'Staff que creó el cliente. La puebla un trigger desde get_my_staff_id(); no la envía el cliente HTTP. Habilita que el creador vea el cliente antes de tener un encargo que lo haga "asignado". NULL en las filas previas a esta migración.';

COMMENT ON COLUMN public.clients.activated_at IS '1028-211: última activación (alta activa incluida). La fija trg_clients_enforce_activation; NULL si nunca se activó con esta trazabilidad.';
COMMENT ON COLUMN public.clients.activated_by_staff_id IS '1028-211: quién hizo la última activación (get_my_staff_id() de la sesión; NULL si fue el sistema, p. ej. la carga ETL).';
COMMENT ON COLUMN public.clients.deactivated_at IS '1028-211: última desactivación. La fija trg_clients_enforce_activation.';
COMMENT ON COLUMN public.clients.deactivated_by_staff_id IS '1028-211: quién hizo la última desactivación (NULL si fue el sistema).';
COMMENT ON COLUMN public.clients.rejected_at IS 'Rechazo vigente de un cliente Pendiente (reject_client). NULL si no está Rechazado. Activar o reenviar lo borra.';
COMMENT ON COLUMN public.clients.rejected_by_staff_id IS 'Quién rechazó (get_my_staff_id() de la sesión). NULL si se borró su ficha de staff.';
COMMENT ON COLUMN public.clients.rejection_reason IS 'Motivo del rechazo vigente, sin espacios en los extremos, 1 a 1000 caracteres.';
COMMENT ON COLUMN public.clients.short_name IS 'Nombre corto del cliente (opcional, hasta 150). Arma el nombre automático del encargo; si es NULL se usa la razón social. Distinto de operating_name (ETL).';


--
--
-- Name: client_contacts; Type: TABLE; Schema: public; Owner: -
--

-- Cobranzas Fase 5 (issue #352). El cliente tenia UN contacto (contact_name/email/phone en
-- public.clients) y Cobranzas necesita otro distinto: el de FINANZAS, que es a quien se le
-- reclama una factura. Decisiones del operador:
--   Q20: dos tipos -- 'general' (el del encargo) y 'cobranza' (finanzas, el seguimiento de
--        Cobranzas y del Gerente de Contabilidad).
--   Q52: puede haber VARIOS de cada tipo, pero al menos uno de cada uno. El minimo lo valida
--        save_client_contacts(), no un CHECK: una restriccion por fila no puede expresar
--        "al menos uno en el conjunto", y al reemplazar el unico contacto la tabla queda un
--        instante sin ninguno.
--   Q22: los contactos viven en el CLIENTE, no en el encargo ni en el plan de pagos. El plan
--        los MUESTRA (y deja completarlos si faltan), pero el dato es uno solo y no se duplica.
--
-- is_active permite retirar un contacto sin borrarlo: una nota o una gestion pudo haberlo
-- nombrado.
CREATE TABLE public.client_contacts (
    contact_id uuid DEFAULT gen_random_uuid() NOT NULL,
    client_id uuid NOT NULL,
    contact_type text NOT NULL,
    full_name character varying(200) NOT NULL,
    email character varying(255),
    phone character varying(50),
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT client_contacts_type_check CHECK ((contact_type = ANY (ARRAY['general'::text, 'cobranza'::text]))),
    CONSTRAINT client_contacts_name_check CHECK ((btrim((full_name)::text) <> ''::text))
);


--
--
-- Name: client_deletions; Type: TABLE; Schema: public; Owner: -
--

-- Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md §4.1): una fila por cliente eliminado. Solo la escribe
-- delete_client() (SECURITY DEFINER); solo la lee un admin (RLS). Es historial: sin FK a clients ni a staff, para que
-- ni el borrado del cliente ni una baja de personal la cambien. Los nombres y el correo se congelan al eliminar.
-- deleted_by_email es la identidad de quien elimino: un admin sin fila en staff tambien puede eliminar.
-- deleted_engagements: los encargos que cayeron en cascada, [{engagement_id, engagement_code, engagement_name, class}].
CREATE TABLE public.client_deletions (
    deletion_id uuid DEFAULT gen_random_uuid() NOT NULL,
    client_id uuid NOT NULL,
    client_legal_name text NOT NULL,
    tax_id text,
    client_created_at timestamp with time zone,
    created_by_staff_id uuid,
    created_by_name text,
    deleted_by_email text NOT NULL,
    deleted_by_staff_id uuid,
    deleted_by_name text,
    deleted_engagements jsonb DEFAULT '[]'::jsonb NOT NULL,
    deleted_at timestamp with time zone DEFAULT now() NOT NULL
);


--
--
-- Name: clients_directory; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.clients_directory AS
 SELECT client_id,
    client_legal_name,
    industry_id,
    address,
    is_active,
    created_at,
    updated_at
   FROM public.clients;


--
--
-- Name: engagement_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.engagement_assignments (
    assignment_id uuid DEFAULT gen_random_uuid() NOT NULL,
    engagement_id uuid NOT NULL,
    staff_id uuid NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    hours_per_week numeric DEFAULT 40 NOT NULL,
    allocation_percent numeric DEFAULT 100 NOT NULL,
    status text DEFAULT 'PROPOSED'::text NOT NULL,
    notes text,
    requirement_id uuid,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    category_id uuid NOT NULL,
    CONSTRAINT chk_assignment_allocation CHECK (((allocation_percent > (0)::numeric) AND (allocation_percent <= (100)::numeric))),
    CONSTRAINT chk_assignment_hours CHECK (((hours_per_week > (0)::numeric) AND (hours_per_week <= (80)::numeric))),
    CONSTRAINT chk_assignment_status CHECK ((status = ANY (ARRAY['PROPOSED'::text, 'PROVISIONAL'::text, 'CONFIRMED'::text, 'COMPLETED'::text, 'CANCELLED'::text]))),
    CONSTRAINT engagement_assignments_dates_chk CHECK ((end_date >= start_date))
);


--
--
-- Name: work_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.work_orders (
    wo_id uuid DEFAULT gen_random_uuid() NOT NULL,
    engagement_id uuid NOT NULL,
    currency text NOT NULL,
    season_mode character varying(4) NOT NULL,
    tax_rate numeric(5,4) DEFAULT 0.16,
    adjustment_amount numeric(15,2) DEFAULT 0,
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    approval_status character varying(20) DEFAULT 'Draft'::character varying,
    approved_by uuid,
    approved_at timestamp with time zone,
    ceac_completed_at date,
    ceac_notes text,
    san_completed_at date,
    san_notes text,
    ceac_number text,
    san_approval_id text,
    risk_level text,
    risk_status text DEFAULT 'Pending'::text,
    risk_approved_by uuid,
    risk_approved_at timestamp with time zone,
    risk_notes text,
    emergency_deadline_at date,
    emergency_justification text,
    emergency_review_by uuid,
    emergency_review_at timestamp with time zone,
    emergency_partner_by uuid,
    emergency_partner_at timestamp with time zone,
    CONSTRAINT work_orders_approval_status_check CHECK (approval_status IN ('Draft', 'Pending_Approval', 'Approved', 'Rejected')),
    CONSTRAINT work_orders_currency_check CHECK ((currency = ANY (ARRAY['USD'::text, 'BOB'::text, 'USDT'::text]))),
    CONSTRAINT work_orders_risk_level_check CHECK (((risk_level IS NULL) OR (risk_level = ANY (ARRAY['Bajo'::text, 'Moderado'::text, 'Alto'::text])))),
    CONSTRAINT work_orders_risk_status_check CHECK ((risk_status = ANY (ARRAY['Pending'::text, 'Approved'::text, 'Emergency_Approved'::text, 'Rejected'::text]))),
    CONSTRAINT work_orders_season_mode_check CHECK (season_mode IN ('High', 'Low'))
);


--
--
-- Name: work_order_deletions; Type: TABLE; Schema: public; Owner: -
--

-- Eliminar OT (docs/plan-eliminar-ot-consolidado.md §4.1): una fila por OT eliminada. Solo la escribe
-- delete_work_order() (SECURITY DEFINER); solo la lee un admin (RLS). Es historial: sin FK a work_orders, engagements ni
-- staff. snapshot (version 1, §4.2) es para auditoria y no permite restaurar la OT. deleted_by_auth_user_id y
-- deleted_by_email identifican a quien elimino aunque no tenga fila en staff.
CREATE TABLE public.work_order_deletions (
    deletion_id uuid DEFAULT gen_random_uuid() NOT NULL,
    wo_id uuid NOT NULL,
    engagement_id uuid NOT NULL,
    engagement_code text,
    engagement_name text,
    approval_status text NOT NULL,
    risk_status text,
    currency text NOT NULL,
    wo_created_at timestamp with time zone,
    snapshot jsonb NOT NULL,
    reason text NOT NULL,
    deleted_by_auth_user_id uuid NOT NULL,
    deleted_by_email text NOT NULL,
    deleted_by_staff_id uuid,
    deleted_by_name text,
    deleted_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT work_order_deletions_reason_check CHECK ((char_length(btrim(reason)) BETWEEN 1 AND 500))
);


--
--
-- Name: engagement_wo_state; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.engagement_wo_state WITH (security_invoker='false') AS
 SELECT engagement_id,
    approval_status,
    approved_at,
    risk_status
   FROM public.work_orders;


--
--
-- Name: expense_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.expense_types (
    expense_type_id uuid DEFAULT gen_random_uuid() NOT NULL,
    expense_name character varying(100) NOT NULL,
    default_unit_cost numeric(10,2) DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    -- Fase 1.7 (V4): desactivar en vez de borrar. Inactivo = no se ofrece para gastos ni
    -- presupuestos nuevos; lo registrado lo conserva (trigger validate_expense_type_active).
    is_active boolean DEFAULT true NOT NULL
);


--
--
-- Name: fund_request_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fund_request_events (
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    -- Orden real de inserción: created_at es now() y empata dentro de una transacción
    -- (p. ej. el envío y el rollup de OTs).
    seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    fund_request_id uuid NOT NULL,
    entity text NOT NULL,
    fr_wo_id uuid,
    wo_id uuid,
    fre_id uuid,
    action text NOT NULL,
    from_status text,
    to_status text,
    actor_staff_id uuid,
    notes text,
    amount numeric,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT fund_request_events_entity_check CHECK ((entity = ANY (ARRAY['request'::text, 'work_order'::text, 'expense'::text])))
);


--
--
-- Name: TABLE fund_request_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.fund_request_events IS 'Bitácora append-only de Solicitud de Fondos: cada cambio de estado de la solicitud, de sus OTs y de sus gastos, con el actor de la sesión (NULL = Sistema). La escriben solo los triggers fr_log_event / fr_wo_log_event / fre_log_event; no hay policy de escritura.';


--
--
-- Name: fund_request_expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fund_request_expenses (
    fre_id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_request_id uuid NOT NULL,
    wo_id uuid NOT NULL,
    expense_type_id uuid,
    expense_date date NOT NULL,
    amount numeric NOT NULL,
    currency character varying NOT NULL,
    description text,
    document_number character varying,
    supplier_name character varying,
    supplier_tax_id character varying,
    attachment_url text,
    status public.fund_request_expense_status DEFAULT 'borrador'::public.fund_request_expense_status NOT NULL,
    submitted_at timestamp with time zone,
    manager_decided_at timestamp with time zone,
    manager_notes text,
    rejection_reason text,
    reviewed_at timestamp with time zone,
    reviewed_by_staff_id uuid,
    has_invoice_observation boolean DEFAULT false NOT NULL,
    invoice_observation_notes text,
    iva_penalty_amount numeric DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    expense_date_end date,
    days integer,
    returned_by_assistant boolean DEFAULT false NOT NULL,
    manager_auto_approved boolean DEFAULT false NOT NULL,
    review_auto_approved boolean DEFAULT false NOT NULL,
    CONSTRAINT fund_request_expenses_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT fund_request_expenses_currency_check CHECK (currency IN ('BOB', 'USD'))
);


--
--
-- Name: staff; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff (
    staff_id uuid DEFAULT gen_random_uuid() NOT NULL,
    auth_user_id uuid,
    first_name character varying(100) NOT NULL,
    last_name character varying(100) NOT NULL,
    email character varying(255),
    category_id uuid,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    city character varying,
    id_number character varying,
    aud_reg_number character varying,
    short_name character varying(50),
    initials character varying(4),
    deleted_at timestamp with time zone,
    hire_date date,
    weekly_capacity_hours numeric DEFAULT 40 NOT NULL,
    termination_date date,
    is_blocked boolean DEFAULT false NOT NULL,
    is_schedulable boolean DEFAULT true NOT NULL,
    society_id uuid NOT NULL,
    practica_id uuid NOT NULL,
    -- Drift positivo de consolidación (plan §0.5.6/§2.2.5): existe en Dev 2.0 real y en
    -- types.ts, pero ninguna de las 184 migraciones originales la crea, así que el replay
    -- local nunca la capturó. Ver docs/migraciones/DIFF-INTENCIONAL-consolidacion.md.
    target_utilization_percent numeric DEFAULT 85 NOT NULL,
    CONSTRAINT chk_termination_after_hire CHECK (((termination_date IS NULL) OR (hire_date IS NULL) OR (termination_date >= hire_date))),
    CONSTRAINT staff_city_check CHECK (city IN ('La Paz', 'Santa Cruz'))
);


--
--
-- Name: COLUMN staff.id_number; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.staff.id_number IS 'Documento de identidad. SELECT revocado a `authenticated`: se lee solo por get_staff_full() / staff_id_number_conflict() (SECURITY DEFINER, gated por permiso).';


--
--
-- Name: COLUMN staff.aud_reg_number; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.staff.aud_reg_number IS 'Registro de auditor. SELECT revocado a `authenticated` — ver id_number.';


--
--
-- Name: fund_request_selectable_work_orders; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.fund_request_selectable_work_orders WITH (security_invoker='false') AS
 SELECT wo.wo_id,
    wo.currency,
    wo.approval_status,
    e.engagement_id,
    e.engagement_code,
    e.engagement_name,
    e.manager_id,
    s.staff_id AS manager_staff_id,
    s.short_name AS manager_short_name,
    s.first_name AS manager_first_name,
    s.last_name AS manager_last_name
   FROM ((public.work_orders wo
     JOIN public.engagements e ON ((e.engagement_id = wo.engagement_id)))
     LEFT JOIN public.staff s ON ((s.staff_id = e.manager_id)))
  WHERE (((wo.approval_status)::text = 'Approved'::text) AND (public.get_my_staff_id() IS NOT NULL) AND public.engagement_allows_hours_or_requests(e.engagement_id)
         AND (COALESCE(e.funcion,1)=1 OR e.work_order_required)
         -- Alcance por sociedad (2026-10-28): solo OT de la sociedad de quien pide (regla de armado de solicitudes).
         AND (e.society_id = public.my_society_id())
         -- BUG 0923-202: OT de cliente solo para su equipo o sus asignados; las administrativas y el admin, como antes.
         AND public.can_request_funds_for_current_staff(e.engagement_id));


--
--
-- Name: fund_request_work_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fund_request_work_orders (
    fr_wo_id uuid DEFAULT gen_random_uuid() NOT NULL,
    fund_request_id uuid NOT NULL,
    wo_id uuid NOT NULL,
    allocated_amount numeric NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    manager_staff_id uuid,
    approval_status public.fr_wo_approval_status DEFAULT 'pendiente'::public.fr_wo_approval_status NOT NULL,
    manager_notes text,
    rejection_reason text,
    manager_decided_at timestamp with time zone,
    CONSTRAINT fund_request_work_orders_allocated_amount_check CHECK ((allocated_amount > (0)::numeric))
);


--
--
-- Name: fund_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fund_requests (
    fund_request_id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_number character varying,
    requester_staff_id uuid NOT NULL,
    total_requested_amount numeric NOT NULL,
    currency character varying NOT NULL,
    status public.fund_request_status DEFAULT 'borrador'::public.fund_request_status NOT NULL,
    purpose text,
    expense_period_month date DEFAULT (date_trunc('month'::text, (now() AT TIME ZONE 'America/La_Paz'::text)))::date NOT NULL,
    submitted_at timestamp with time zone,
    manager_decided_at timestamp with time zone,
    manager_notes text,
    rejection_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    total_disbursed_amount numeric DEFAULT 0 NOT NULL,
    disbursed_at timestamp with time zone,
    disbursed_by_staff_id uuid,
    accounting_notes text,
    closed_at timestamp with time zone,
    settlement_total_spent numeric,
    settlement_balance numeric,
    settlement_iva_total numeric,
    settlement_resolution text,
    settlement_amount numeric,
    settlement_notes text,
    settled_at timestamp with time zone,
    settled_by_staff_id uuid,
    closed_by_staff_id uuid,
    settlement_confirmed_at timestamp with time zone,
    settlement_confirmed_by_staff_id uuid,
    settlement_reference text,
    settlement_confirmation_notes text,
    cancelled_at timestamp with time zone,
    cancelled_by_staff_id uuid,
    cancelled_from_status public.fund_request_status,
    expense_start_month date,
    CONSTRAINT fund_requests_currency_check CHECK (currency IN ('BOB', 'USD')),
    CONSTRAINT fund_requests_expense_start_month_check CHECK (((expense_start_month IS NULL) OR ((expense_start_month = (date_trunc('month'::text, (expense_start_month)::timestamp without time zone))::date) AND (expense_start_month < expense_period_month)))),
    CONSTRAINT fund_requests_expense_period_month_check CHECK ((expense_period_month = (date_trunc('month'::text, (expense_period_month)::timestamp without time zone))::date)),
    CONSTRAINT fund_requests_disbursed_nonneg CHECK ((total_disbursed_amount >= (0)::numeric)),
    CONSTRAINT fund_requests_settlement_resolution_check CHECK (((settlement_resolution IS NULL) OR (settlement_resolution = ANY (ARRAY['sin_saldo'::text, 'devolucion'::text, 'descuento_planilla'::text, 'pago_solicitante'::text])))),
    CONSTRAINT fund_requests_total_requested_amount_check CHECK ((total_requested_amount > (0)::numeric))
);


--
--
-- Name: global_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.global_settings (
    setting_key character varying(100) NOT NULL,
    setting_value character varying(255) NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
--
-- Name: holidays; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.holidays (
    holiday_id uuid DEFAULT gen_random_uuid() NOT NULL,
    holiday_date date NOT NULL,
    holiday_name text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    oficina smallint DEFAULT 0 NOT NULL,
    CONSTRAINT chk_holidays_oficina CHECK ((oficina = ANY (ARRAY[0, 1, 2])))
);


--
--
-- Name: industries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.industries (
    industry_id uuid DEFAULT gen_random_uuid() NOT NULL,
    industry_name character varying(100) NOT NULL,
    fiscal_year_end character varying(50) NOT NULL,
    -- ETL fase 1 (ETL 01): una industria retirada se conserva para las referencias históricas
    -- pero no se ofrece para asignaciones nuevas. Dominio en cero_03 (industries_status_check).
    status text DEFAULT 'active' NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
--
-- Name: migration_run_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.migration_run_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    migration_key text NOT NULL,
    backup_table_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    executed_by text DEFAULT CURRENT_USER
);


--
--
-- Name: parametro; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.parametro (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    nombre text NOT NULL,
    periodo integer NOT NULL,
    date_begin date NOT NULL,
    date_end date NOT NULL,
    valor integer DEFAULT 1 NOT NULL,
    descripcion text,
    created_at timestamp with time zone DEFAULT now(),
    tipo text
);


--
--
-- Name: practicas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.practicas (
    practica_id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    code smallint NOT NULL,
    allows_rates_activities boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    abbreviation text,
    CONSTRAINT practicas_abbreviation_check CHECK ((abbreviation ~ '^[A-Z]{2,5}$'::text)),
    CONSTRAINT practicas_code_check CHECK (((code >= 0) AND (code <= 9)))
);


--
--
-- Name: skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skills (
    skill_id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying NOT NULL,
    category character varying NOT NULL,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT chk_skills_category_code CHECK (category IN ('framework', 'industry', 'tool', 'language', 'certification', 'other')),
    CONSTRAINT chk_skills_category_not_empty CHECK ((TRIM(BOTH FROM category) <> ''::text)),
    CONSTRAINT chk_skills_name_not_empty CHECK ((TRIM(BOTH FROM name) <> ''::text))
);


--
--
-- Name: society; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.society (
    society_id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
--
-- Name: staff_alert_seen; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_alert_seen (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    staff_id uuid NOT NULL,
    entity_id text NOT NULL,
    alert_type text NOT NULL,
    seen_at timestamp with time zone DEFAULT now() NOT NULL
);


--
--
-- Name: staff_directory; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.staff_directory AS
 SELECT staff_id,
    first_name,
    last_name,
    short_name,
    initials,
    category_id,
    city,
    is_active,
    created_at,
    updated_at
   FROM public.staff
  WHERE (deleted_at IS NULL);


--
--
-- Name: staff_skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_skills (
    staff_skill_id uuid DEFAULT gen_random_uuid() NOT NULL,
    staff_id uuid NOT NULL,
    skill_id uuid NOT NULL,
    proficiency_level character varying NOT NULL,
    last_evaluated_date date,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT staff_skills_proficiency_level_check CHECK (proficiency_level IN ('Beginner', 'Intermediate', 'Advanced'))
);


--
--
-- Name: servicios; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.servicios (
    taxonomy_id uuid DEFAULT gen_random_uuid() NOT NULL,
    code character varying(10) NOT NULL,
    name text NOT NULL,
    practica_id uuid,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT servicios_code_check CHECK (((char_length(TRIM(BOTH FROM code)) >= 1) AND (char_length(TRIM(BOTH FROM code)) <= 10))),
    CONSTRAINT servicios_name_check CHECK ((TRIM(BOTH FROM name) <> ''::text))
);


--
--
-- Name: time_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.time_entries (
    time_id uuid DEFAULT gen_random_uuid() NOT NULL,
    date_worked date NOT NULL,
    hours_logged numeric(4,2) NOT NULL,
    staff_id uuid NOT NULL,
    engagement_id uuid NOT NULL,
    activity_id uuid NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    period_id uuid,
    is_forecast boolean DEFAULT false,
    etl_split_index smallint DEFAULT 1 NOT NULL,
    CONSTRAINT time_entries_etl_split_index_check CHECK ((etl_split_index > 0)),
    CONSTRAINT time_entries_hours_logged_check CHECK ((hours_logged >= (0)::numeric))
);


--
--
-- Name: timer_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.timer_entries (
    timer_id uuid DEFAULT gen_random_uuid() NOT NULL,
    staff_id uuid NOT NULL,
    engagement_id uuid NOT NULL,
    activity_id uuid NOT NULL,
    description text,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    duration_minutes integer,
    is_imported boolean DEFAULT false NOT NULL,
    imported_to_time_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    has_explicit_times boolean DEFAULT true NOT NULL
);


--
--
-- Name: timesheet_line_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.timesheet_line_approvals (
    approval_id uuid DEFAULT gen_random_uuid() NOT NULL,
    period_id uuid NOT NULL,
    engagement_id uuid NOT NULL,
    status character varying DEFAULT 'pending'::character varying NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    review_notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    activity_id uuid NOT NULL,
    -- true = rechazada porque el admin aprobó una solicitud de reversión de la fila
    -- (execute_timesheet_reversal, alcance line), no porque un Aprobador rechazó horas. La Hoja
    -- muestra "Reversión aprobada". tla_clear_is_reverted la apaga cuando la fila deja de
    -- estar rechazada.
    is_reverted boolean DEFAULT false NOT NULL,
    -- Momento en que el dueño borró una celda de esta fila mientras estaba rechazada
    -- (tla_mark_corrected_on_entry_delete). submit_timesheet_safe lo cuenta como corrección.
    -- tla_clear_is_reverted lo limpia cuando cambia el estado.
    corrected_at timestamp with time zone,
    CONSTRAINT timesheet_line_approvals_status_check CHECK (status IN ('pending', 'approved', 'rejected'))
);


--
--
-- Name: timesheet_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.timesheet_periods (
    period_id uuid DEFAULT gen_random_uuid() NOT NULL,
    staff_id uuid NOT NULL,
    week_start_date date NOT NULL,
    week_number integer NOT NULL,
    year integer NOT NULL,
    deadline date,
    is_period_locked boolean DEFAULT false,
    total_hours numeric(6,2) DEFAULT 0,
    submitted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    -- D41 Parte I (ETL F3, 13/11/2026): procedencia de las horas históricas importadas. Solo public.import_historic_timesheets() las escribe.
    -- import_batch identifica el lote (p. ej. legacy:TimeControlDB_20261106_1600:d41) e imported_at es el instante TÉCNICO de la importación (no un envío legacy).
    -- Las entradas (time_entries.period_id) y las aprobaciones (timesheet_line_approvals.period_id) se identifican como importadas a través de este período.
    import_batch text,
    imported_at timestamp with time zone
);


--
--
-- Name: user_lifecycle_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_lifecycle_audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_user_id uuid NOT NULL,
    target_user_id uuid NOT NULL,
    action text NOT NULL,
    old_role public.app_role,
    new_role public.app_role,
    reason text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    old_role_key text,
    new_role_key text
);


--
--
-- Name: COLUMN user_lifecycle_audit_log.old_role_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.user_lifecycle_audit_log.old_role_key IS 'role_key previo. Las columnas old_role/new_role (enum) quedan como espejo legacy.';


--
--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    role public.app_role DEFAULT 'staff'::public.app_role NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    role_key text
);


--
--
-- Name: user_roles_backup_0220_56_20260224; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles_backup_0220_56_20260224 (
    id uuid,
    user_id uuid,
    role public.app_role,
    created_at timestamp with time zone
);


--
--
-- Name: vw_actual_hours_by_category_activity; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vw_actual_hours_by_category_activity WITH (security_invoker='on') AS
 SELECT te.engagement_id,
    s.category_id,
    c.category_name,
    c.display_order AS category_display_order,
    te.activity_id,
    ac.activity_code,
    ac.description AS activity_description,
    sum(te.hours_logged) AS actual_hours
   FROM (((public.time_entries te
     JOIN public.staff s ON ((s.staff_id = te.staff_id)))
     JOIN public.categories c ON ((c.category_id = s.category_id)))
     JOIN public.activity_codes ac ON ((ac.activity_id = te.activity_id)))
  WHERE (te.is_forecast = false)
  GROUP BY te.engagement_id, s.category_id, c.category_name, c.display_order, te.activity_id, ac.activity_code, ac.description;


--
--
-- Name: vw_wo_budget_hours_by_category_activity; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vw_wo_budget_hours_by_category_activity WITH (security_invoker='on') AS
 SELECT wo.wo_id,
    wo.engagement_id,
    aw.id AS worksheet_id,
    awc.category_id,
    c.category_name,
    c.display_order AS category_display_order,
    awc.activity_id,
    ac.activity_code,
    ac.description AS activity_description,
    awc.budget_hours
   FROM ((((public.work_orders wo
     JOIN public.activity_worksheets aw ON ((aw.wo_id = wo.wo_id)))
     JOIN public.activity_worksheet_cells awc ON ((awc.worksheet_id = aw.id)))
     JOIN public.categories c ON ((c.category_id = awc.category_id)))
     JOIN public.activity_codes ac ON ((ac.activity_id = awc.activity_id)))
  WHERE (awc.budget_hours > (0)::numeric);


--
--
-- Name: vw_budget_vs_actual_hours_by_category_activity; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vw_budget_vs_actual_hours_by_category_activity WITH (security_invoker='on') AS
 SELECT COALESCE(b.wo_id, wo.wo_id) AS wo_id,
    COALESCE(b.engagement_id, a.engagement_id) AS engagement_id,
    COALESCE(b.category_id, a.category_id) AS category_id,
    COALESCE(b.category_name, a.category_name) AS category_name,
    COALESCE(b.category_display_order, a.category_display_order) AS category_display_order,
    COALESCE(b.activity_id, a.activity_id) AS activity_id,
    COALESCE(b.activity_code, a.activity_code) AS activity_code,
    COALESCE(b.activity_description, a.activity_description) AS activity_description,
    COALESCE(b.budget_hours, (0)::numeric) AS budget_hours,
    COALESCE(a.actual_hours, (0)::numeric) AS actual_hours,
    (COALESCE(b.budget_hours, (0)::numeric) - COALESCE(a.actual_hours, (0)::numeric)) AS variance_hours
   FROM ((public.vw_wo_budget_hours_by_category_activity b
     FULL JOIN public.vw_actual_hours_by_category_activity a ON (((b.engagement_id = a.engagement_id) AND (b.category_id = a.category_id) AND (b.activity_id = a.activity_id))))
     LEFT JOIN public.work_orders wo ON ((wo.engagement_id = a.engagement_id)));


--
--
-- Name: vw_staffing_alerts; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vw_staffing_alerts WITH (security_invoker='true') AS
 SELECT 'timesheet_pending_approval'::text AS alert_type,
    c.category_name,
    (((((s_sub.first_name)::text || ' '::text) || (s_sub.last_name)::text) || ' — '::text) || (e.engagement_name)::text) AS description,
    tla.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (tla.approval_id)::text AS entity_id,
        CASE
            WHEN (tla.created_at < (now() - '3 days'::interval)) THEN 'high'::text
            ELSE 'medium'::text
        END AS priority_level,
    tla.approved_by AS staff_id,
    (((s_apr.first_name)::text || ' '::text) || (s_apr.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    tp.week_start_date AS start_date,
    (tp.week_start_date + 6) AS end_date
   FROM (((((public.timesheet_line_approvals tla
     JOIN public.timesheet_periods tp ON ((tp.period_id = tla.period_id)))
     JOIN public.engagements e ON ((e.engagement_id = tla.engagement_id)))
     JOIN public.staff s_sub ON ((s_sub.staff_id = tp.staff_id)))
     JOIN public.categories c ON ((c.category_id = s_sub.category_id)))
     JOIN public.staff s_apr ON ((s_apr.staff_id = tla.approved_by)))
  WHERE (((tla.status)::text = 'pending'::text) AND (tla.approved_by IS NOT NULL))
UNION ALL
 SELECT 'work_order_pending_approval'::text AS alert_type,
    NULL::character varying AS category_name,
    ('WO pendiente de aprobación — '::text || (e.engagement_name)::text) AS description,
    wo.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (wo.wo_id)::text AS entity_id,
    'medium'::text AS priority_level,
    e.partner_id AS staff_id,
    (((s_partner.first_name)::text || ' '::text) || (s_partner.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    e.start_date,
    e.end_date
   FROM ((public.work_orders wo
     JOIN public.engagements e ON ((e.engagement_id = wo.engagement_id)))
     JOIN public.staff s_partner ON ((s_partner.staff_id = e.partner_id)))
  WHERE (((wo.approval_status)::text = 'Pending_Approval'::text) AND (e.partner_id IS NOT NULL))
UNION ALL
 SELECT 'engagement_created'::text AS alert_type,
    NULL::character varying AS category_name,
    cl.client_legal_name AS description,
    e.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (e.engagement_id)::text AS entity_id,
    'medium'::text AS priority_level,
    e.partner_id AS staff_id,
    (((s.first_name)::text || ' '::text) || (s.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    e.start_date,
    e.end_date
   FROM ((public.engagements e
     JOIN public.clients cl ON ((cl.client_id = e.client_id)))
     JOIN public.staff s ON ((s.staff_id = e.partner_id)))
  WHERE ((e.partner_id IS NOT NULL) AND (e.created_at >= (now() - '7 days'::interval)))
UNION ALL
 SELECT 'engagement_created'::text AS alert_type,
    NULL::character varying AS category_name,
    cl.client_legal_name AS description,
    e.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (e.engagement_id)::text AS entity_id,
    'medium'::text AS priority_level,
    e.manager_id AS staff_id,
    (((s.first_name)::text || ' '::text) || (s.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    e.start_date,
    e.end_date
   FROM ((public.engagements e
     JOIN public.clients cl ON ((cl.client_id = e.client_id)))
     JOIN public.staff s ON ((s.staff_id = e.manager_id)))
  WHERE ((e.manager_id IS NOT NULL) AND (e.manager_id IS DISTINCT FROM e.partner_id) AND (e.created_at >= (now() - '7 days'::interval)))
UNION ALL
 SELECT 'new_user_registered'::text AS alert_type,
    c.category_name,
    (((s_new.first_name)::text || ' '::text) || (s_new.last_name)::text) AS description,
    s_new.created_at AS detected_at,
    NULL::uuid AS engagement_id,
    NULL::character varying AS engagement_name,
    NULL::character varying AS engagement_code,
    (s_new.staff_id)::text AS entity_id,
    'medium'::text AS priority_level,
    s_admin.staff_id,
    (((s_admin.first_name)::text || ' '::text) || (s_admin.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    NULL::date AS start_date,
    NULL::date AS end_date
   FROM ((public.staff s_new
     JOIN public.categories c ON ((c.category_id = s_new.category_id)))
     CROSS JOIN ( SELECT s.staff_id,
            s.first_name,
            s.last_name
           FROM (public.staff s
             JOIN public.user_roles ur ON ((ur.user_id = s.auth_user_id)))
          WHERE ((ur.role = 'admin'::public.app_role) AND (s.is_active = true) AND (s.auth_user_id IS NOT NULL))) s_admin)
  WHERE ((s_new.is_active = true) AND (s_new.created_at >= (now() - '30 days'::interval)) AND (s_new.staff_id <> s_admin.staff_id));


--
--
-- Name: vw_wo_budget_hours_by_category; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vw_wo_budget_hours_by_category WITH (security_invoker='on') AS
 SELECT wo.wo_id,
    wo.engagement_id,
    awc.category_id,
    c.category_name,
    c.display_order AS category_display_order,
    sum(awc.budget_hours) AS total_budget_hours
   FROM (((public.work_orders wo
     JOIN public.activity_worksheets aw ON ((aw.wo_id = wo.wo_id)))
     JOIN public.activity_worksheet_cells awc ON ((awc.worksheet_id = aw.id)))
     JOIN public.categories c ON ((c.category_id = awc.category_id)))
  WHERE (awc.budget_hours > (0)::numeric)
  GROUP BY wo.wo_id, wo.engagement_id, awc.category_id, c.category_name, c.display_order;


--
--
-- Name: wo_budget_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wo_budget_lines (
    wo_line_id uuid DEFAULT gen_random_uuid() NOT NULL,
    wo_id uuid NOT NULL,
    category_id uuid NOT NULL,
    budgeted_hours numeric(10,2) DEFAULT 0 NOT NULL,
    standard_rate numeric(10,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
--
-- Name: wo_expense_budget; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wo_expense_budget (
    wo_exp_id uuid DEFAULT gen_random_uuid() NOT NULL,
    wo_id uuid NOT NULL,
    expense_type_id uuid NOT NULL,
    budgeted_amount numeric(15,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
--
-- Name: wo_payment_installments; Type: TABLE; Schema: public; Owner: -
--

-- Cobranzas Fase 1: current_invoice_date/current_payment_date son la fecha VIGENTE de
-- facturacion y de pago previsto tras una reprogramacion (issue #352 / 0923-206). NULL =
-- nunca se reprogramo, vale la fecha acordada -- por eso todo consumidor lee
-- COALESCE(current_*, agreed_*). Las dos columnas agreed_* quedan intactas como el
-- CONTRATO original: #352 exige no perder la fecha pactada al reprogramar. Quien las
-- escribe es reschedule_installment() (Fase 3); en Fase 1 solo existen para que el estado
-- de calendario ya se calcule sobre la fecha vigente y ningun consumidor tenga que
-- cambiar de criterio despues.
CREATE TABLE public.wo_payment_installments (
    installment_id uuid DEFAULT gen_random_uuid() NOT NULL,
    plan_id uuid NOT NULL,
    wo_id uuid NOT NULL,
    installment_number integer NOT NULL,
    agreed_invoice_date date,
    agreed_payment_date date,
    current_invoice_date date,
    current_payment_date date,
    collection_invoice_date date,
    collection_payment_date date,
    payment_date_actual date,
    percentage numeric DEFAULT 0 NOT NULL,
    amount numeric,
    status text DEFAULT 'Pending'::text NOT NULL,
    -- Cobranzas Fase 3 (issue #352 / 0923-206) — gestion de la confirmacion con el cliente.
    -- Es una dimension APARTE del estado: una cuota puede estar Pendiente y confirmada, o
    -- Pendiente y sin gestionar. Mezclarlas fue el problema original del issue.
    --   * confirmation_status  -> el gerente pregunto y el cliente dijo que si / que no, o
    --                             todavia nadie pregunto.
    --   * confirmed_for_date   -> PARA QUE FECHA se comprometio, que puede no ser la vigente
    --                             si despues se reprograma; por eso se guarda aparte.
    --   * confirmed_by/_at     -> quien gestiono y cuando, para el historial.
    -- Al cambiar la fecha vigente la confirmacion vuelve a 'sin_gestionar' (lo hace
    -- reschedule_installment): lo que el cliente confirmo era la fecha anterior.
    -- Cobranzas Fase 6 (issue #352, decision del operador Q29): "tipo de cambio MIX" resulto
    -- ser esto -- cuotas de un mismo plan en MONEDAS DISTINTAS. Una OT en USD puede tener una
    -- cuota que se factura y se cobra en Bs, y al reves. NULL = la moneda de la OT, que es el
    -- caso normal; la columna solo se llena cuando la cuota se aparta.
    -- Sin pagos partidos: una cuota tiene UNA moneda (Q30 quedo sin objeto).
    -- Cobranzas Fase 7 (issue #352, decision del operador Q24/Q38/Q41): una fila del plan es
    -- de HONORARIOS o de GASTOS EJECUTADOS. Son cosas distintas: las de honorarios reparten un
    -- porcentaje del fee y suman 100%; la de gastos lleva un monto fijo, el de los gastos que
    -- Contabilidad ya aprobo, y queda fuera de ese 100%.
    installment_type text DEFAULT 'fee'::text NOT NULL,
    -- Solo en las filas de gastos: net_amount es la suma de los gastos; amount es lo que se le
    -- factura al cliente. Hoy son iguales. Quedan separados porque la formula del total
    -- (si lleva gross-up de IVA o no) la decide el Analista de Cobranzas -- pregunta abierta
    -- del Anexo A. Teniendo los dos, fijar esa regla no obliga a recalcular nada hacia atras.
    net_amount numeric,
    currency text,
    -- De que fecha salio el TC de facturacion: el usuario puede escribirlo a mano o elegir una
    -- fecha en el calendario y traer el TC de ese dia (decision Q49).
    -- 1028-214: es la fecha DE LA COTIZACION (exchange_rate_history.fecha_vigencia), no la que
    -- se eligio en el calendario: un domingo trae el TC del viernes y guarda el viernes.
    -- NULL = el TC no salio de una cotizacion (escrito a mano, o el TC del plan en modo fijo).
    invoice_exchange_rate_date date,
    -- 1028-214: lo mismo para el TC de PAGO. Antes el dialogo de cobro dejaba elegir la fecha
    -- pero la descartaba: la trazabilidad que pidio Q49 quedaba solo para la facturacion.
    payment_exchange_rate_date date,
    confirmation_status text DEFAULT 'sin_gestionar'::text NOT NULL,
    confirmed_for_date date,
    confirmed_by uuid,
    confirmed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    -- Solicitud de Facturacion (P9): true = la cuota se facturo/pidio por Excel antes de que
    -- existiera la solicitud en el EMS, y Cobranzas la puede facturar sin solicitud enviada.
    -- La pone el script de despliegue (sin sesion) en las cuotas Pending ya confirmadas; nadie
    -- con sesion la puede cambiar (wo_payment_installments_guard_exchange_rate).
    billing_request_exempt boolean DEFAULT false NOT NULL,
    CONSTRAINT wo_payment_installments_status_check CHECK ((status = ANY (ARRAY['Pending'::text, 'Invoiced'::text, 'Completed'::text, 'Overdue'::text]))),
    CONSTRAINT wo_payment_installments_confirmation_status_check CHECK ((confirmation_status = ANY (ARRAY['sin_gestionar'::text, 'confirmada'::text, 'no_confirmada'::text]))),
    CONSTRAINT wo_payment_installments_currency_check CHECK ((currency IS NULL OR currency = ANY (ARRAY['BOB'::text, 'USD'::text, 'USDT'::text]))),
    CONSTRAINT wo_payment_installments_type_check CHECK ((installment_type = ANY (ARRAY['fee'::text, 'expense_reimbursement'::text])))
);


--
--
-- Name: wo_installment_expenses; Type: TABLE; Schema: public; Owner: -
--

-- Cobranzas Fase 7 (issue #352). Que gastos ya se le facturaron al cliente en que fila.
-- El UNIQUE sobre fre_id es la pieza central: un gasto entra en UNA sola fila de reembolso,
-- para siempre. Sin el, dos personas creando la fila a la vez (o un segundo clic) le cobrarian
-- el mismo gasto dos veces al cliente, y nadie lo notaria hasta la conciliacion.
CREATE TABLE public.wo_installment_expenses (
    installment_id uuid NOT NULL,
    fre_id uuid NOT NULL,
    -- El monto con el que ese gasto entro en la fila. Se guarda congelado: si despues cambia
    -- el gasto, lo que ya se facturo no cambia.
    amount numeric NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
--
-- Name: wo_installment_adjustments; Type: TABLE; Schema: public; Owner: -
--

-- Cobranzas Fase 9 (issue #352) — ajustes sobre una cuota.
--
-- Un ajuste NO pisa el monto de la cuota: es una linea aparte. El monto de la cuota es el
-- contrato con el cliente, y sobreescribirlo borraria la diferencia entre lo pactado y lo
-- efectivamente cobrado, que es justo lo que despues hay que explicar. Lo que se cobra es
-- `amount` mas la suma de los ajustes vigentes.
--
-- Dos tipos (Anexo A, pregunta 5, respondida por el operador el 2026-10-20):
--   * `descuento`         -- se le rebaja al cliente parte de la cuota, por acuerdo comercial.
--                            Siempre negativo. Va en la moneda de la CUOTA.
--   * `diferencia_cambio` -- la brecha entre el TC con el que se facturo y el TC con el que se
--                            cobro. Puede sumar o restar, y va SIEMPRE en Bs: es una
--                            diferencia en bolivianos, no en la moneda de la cuota.
-- No hay recargo por pago tardio ni condonacion: el operador confirmo que no se usan.
--
-- Nada se borra de verdad: `deleted_at` lo saca de las sumas pero deja la fila. Un descuento
-- que estuvo vigente y despues se quito es parte de la historia de lo que se le dijo al
-- cliente.
CREATE TABLE public.wo_installment_adjustments (
    adjustment_id uuid DEFAULT gen_random_uuid() NOT NULL,
    installment_id uuid NOT NULL,
    -- Denormalizado igual que en las notas: la policy de lectura y los listados por OT lo
    -- necesitan sin tener que pasar por la cuota.
    wo_id uuid NOT NULL,
    adjustment_type text NOT NULL,
    amount numeric NOT NULL,
    currency text NOT NULL,
    -- Obligatorio: un descuento sin motivo no se puede defender despues, ni ante el cliente ni
    -- ante el socio del encargo.
    reason text NOT NULL,
    created_by_staff_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by_staff_id uuid,
    CONSTRAINT wo_installment_adjustments_type_check
      CHECK ((adjustment_type = ANY (ARRAY['descuento'::text, 'diferencia_cambio'::text]))),
    -- El signo lo fija el tipo, no quien carga: un "descuento" positivo seria un recargo
    -- disfrazado, y el operador confirmo que los recargos no existen.
    CONSTRAINT wo_installment_adjustments_amount_check
      CHECK (((adjustment_type = 'descuento' AND amount < (0)::numeric)
           OR (adjustment_type = 'diferencia_cambio' AND amount <> (0)::numeric))),
    CONSTRAINT wo_installment_adjustments_currency_check
      CHECK ((currency = ANY (ARRAY['BOB'::text, 'USD'::text, 'USDT'::text]))),
    CONSTRAINT wo_installment_adjustments_reason_check
      CHECK ((btrim(reason) <> ''::text))
);



--
--
-- Name: wo_installment_billing_requests; Type: TABLE; Schema: public; Owner: -
--

-- Solicitud de Facturacion (docs/plan-solicitud-facturacion.md). Reemplaza el Excel que el
-- gerente mandaba por correo a Cobranzas. Una fila por ENVIO: reenviar despues de una
-- devolucion o un retiro crea otra fila (version + 1) y la anterior queda como historial.
--
-- Los datos son una FOTO tomada al enviar: razon social, NIT, contactos, importes y TC. Si
-- despues cambia el cliente o el plan, la solicitud sigue diciendo lo que se pidio. Ese es el
-- respaldo que pidio Contabilidad (errores pasados de moneda, IVA y centavos).
--
-- Estado (dimension aparte del de la cuota):
--   enviada   -> le toca a Cobranzas. Como mucho UNA por cuota (indice unico parcial).
--   devuelta  -> Cobranzas la devolvio con motivo; le toca al gerente.
--   retirada  -> el gerente la retiro antes de que Cobranzas actuara.
--   facturada -> la cuota paso a Facturada (la cierra el trigger
--                wo_installment_close_billing_request, venga el UPDATE de donde venga).
--
-- Sin politica de escritura para nadie: solo escriben las RPC y el trigger (SECURITY DEFINER).
CREATE TABLE public.wo_installment_billing_requests (
    request_id uuid DEFAULT gen_random_uuid() NOT NULL,
    installment_id uuid NOT NULL,
    wo_id uuid NOT NULL,
    version integer NOT NULL,
    status text DEFAULT 'enviada'::text NOT NULL,
    -- Datos del contacto: los contactos activos del cliente. Principal = tipo 'cobranza';
    -- "Con copia a" = tipo 'general'. Arrays de {name, email}. No se mandan correos a ellos:
    -- van como datos en el cuerpo para que Cobranzas sepa a quien enviar la factura.
    contacts jsonb DEFAULT '[]'::jsonb NOT NULL,
    cc_contacts jsonb DEFAULT '[]'::jsonb NOT NULL,
    -- Datos de la factura.
    business_name text NOT NULL,
    nit text,
    -- Texto libre del gerente. Es lo unico que escribe.
    glosa text NOT NULL,
    -- Datos informativos (los copia Cobranzas al facturador si hace falta).
    engagement_code text,
    service_name text,
    manager_name text,
    fiscal_close_date date,
    installment_number integer NOT NULL,
    installment_count integer NOT NULL,
    percentage numeric NOT NULL,
    -- Importe de la cuota en su moneda (incluye impuestos: la cuota reparte fee / (1 - tax)).
    currency text NOT NULL,
    amount numeric(15,2) NOT NULL,
    -- Honorario total de la OT (suma de las cuotas de honorarios). NULL si el plan mezcla
    -- monedas: sumarlas no tendria sentido.
    wo_total numeric(15,2),
    -- TC de la fecha que eligio el gerente (D1). Solo en cuotas USD: el TC de
    -- exchange_rate_history es USD/BOB. rate_date es la fecha DE LA COTIZACION (un domingo
    -- trae la del viernes), igual que invoice_exchange_rate_date.
    exchange_rate numeric,
    rate_date date,
    amount_bob numeric(15,2),
    payment_days integer NOT NULL,
    sent_by uuid,
    sent_at timestamp with time zone DEFAULT now() NOT NULL,
    -- Quien y cuando la cerro (devolvio, retiro o facturo) y el motivo (devolucion: obligatorio;
    -- retiro: opcional; facturada: NULL).
    closed_by uuid,
    closed_at timestamp with time zone,
    close_reason text,
    CONSTRAINT wo_installment_billing_requests_status_check CHECK ((status = ANY (ARRAY['enviada'::text, 'devuelta'::text, 'retirada'::text, 'facturada'::text]))),
    CONSTRAINT wo_installment_billing_requests_glosa_check CHECK (((btrim(glosa) <> ''::text) AND (char_length(glosa) <= 4000))),
    CONSTRAINT wo_installment_billing_requests_currency_check CHECK ((currency = ANY (ARRAY['BOB'::text, 'USD'::text, 'USDT'::text]))),
    CONSTRAINT wo_installment_billing_requests_closed_check CHECK (((status = 'enviada'::text) = (closed_at IS NULL))),
    CONSTRAINT wo_installment_billing_requests_return_reason_check CHECK (((status <> 'devuelta'::text) OR (btrim(COALESCE(close_reason, ''::text)) <> ''::text)))
);


--
--
-- Name: wo_installment_events; Type: TABLE; Schema: public; Owner: -
--

-- Cobranzas Fase 1 (issue #352 / 0923-206): bitacora append-only de cada cambio de una
-- cuota. Hasta ahora el plan de pagos no tenia NINGUN historial -- el unico rastro era
-- updated_at, y sync_wo_payment_installments borra/reinserta filas, asi que una edicion
-- sobreescribia el valor anterior sin dejar huella. #352 exige poder distinguir una
-- reprogramacion autorizada de una cuota vencida "sin perder el historial de cambios".
-- Modelada sobre fund_request_events (misma convencion: seq IDENTITY para ordenar dentro
-- de una misma transaccion, from/to_status, actor_staff_id, solo SELECT para
-- authenticated). Se escribe SOLO desde triggers y RPC SECURITY DEFINER: no hay policy de
-- INSERT/UPDATE/DELETE para nadie, ni para admin -- una bitacora que el propio actor puede
-- editar no sirve como evidencia.
--
--
-- Name: wo_installment_notes; Type: TABLE; Schema: public; Owner: -
--

-- Cobranzas Fase 4 (issue #352, decision del operador Q6). La "excepcion para revisar gerente
-- y socio" que pedia el requisito C2 resulto NO ser un flujo de aprobacion sino NOTAS: el
-- gerente o el socio dejan por escrito algo que Contabilidad tiene que leer al facturar o al
-- cobrar, y Contabilidad responde por el mismo canal. Por eso C2 y C4 ("comentarios de
-- contabilidad") son una sola funcionalidad y viven en esta tabla.
--
-- installment_id NULL = nota del PLAN entero (decision Q33: hacen falta las dos). Una nota de
-- plan habla del encargo ("este cliente paga siempre a 60 dias"), una de cuota habla de esa
-- cuota ("pidieron factura separada").
--
-- Borrado LOGICO (deleted_at) y no fisico: una nota que alguien leyo y uso para decidir no
-- puede desaparecer sin rastro. La edicion guarda la version anterior en
-- wo_installment_note_versions (decision Q15: se pueden editar y borrar).
CREATE TABLE public.wo_installment_notes (
    note_id uuid DEFAULT gen_random_uuid() NOT NULL,
    wo_id uuid NOT NULL,
    -- NULL = la nota es del plan de pagos, no de una cuota concreta.
    installment_id uuid,
    author_staff_id uuid,
    -- Rol del autor AL ESCRIBIR. Se guarda congelado porque decide a quien se avisa ("la otra
    -- parte") y porque la nota se lee meses despues, cuando esa persona puede tener otro rol.
    author_role text,
    body text NOT NULL,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT wo_installment_notes_body_check CHECK ((btrim(body) <> ''::text))
);


--
--
-- Name: wo_installment_note_versions; Type: TABLE; Schema: public; Owner: -
--

-- Cobranzas Fase 4: el texto ANTERIOR de una nota editada (decision Q15). Sin esto, editar
-- una nota reescribiria la historia: quien facturo leyendo la version vieja no podria
-- demostrar que decia. Solo INSERT, igual que wo_installment_events.
CREATE TABLE public.wo_installment_note_versions (
    version_id uuid DEFAULT gen_random_uuid() NOT NULL,
    seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    note_id uuid NOT NULL,
    -- El cuerpo que la nota tenia ANTES de esta edicion.
    body text NOT NULL,
    edited_by_staff_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
--
-- Name: wo_note_wo_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- La OT de una nota, SIN la RLS de wo_installment_notes. La usa la policy del historial de
-- versiones: leer la nota desde esa policy evaluaba la RLS de notas, que esconde las borradas,
-- asi que el historial de una nota borrada quedaba ilegible justo cuando es evidencia. El
-- permiso lo sigue decidiendo wo_notes_participant(): esta funcion solo dice de que OT es.
CREATE FUNCTION public.wo_note_wo_id(p_note_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT n.wo_id FROM public.wo_installment_notes n WHERE n.note_id = p_note_id;
$$;


--
--
-- Name: wo_installment_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wo_installment_events (
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    -- Orden real de insercion: created_at es now() y empata dentro de una transaccion
    -- (p. ej. "no confirma" que ademas reprograma, Fase 3).
    seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    installment_id uuid NOT NULL,
    wo_id uuid NOT NULL,
    action text NOT NULL,
    from_status text,
    to_status text,
    old_date date,
    new_date date,
    amount numeric,
    currency text,
    reason text,
    actor_staff_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    -- 1028-214 (decision Q49: "registrar el cambio en wo_installment_events"): el TC con el
    -- que se facturo o se cobro, y de que cotizacion salio (NULL = a mano o TC del plan).
    -- Solo en los status_change a Facturado y a Completado.
    exchange_rate numeric,
    exchange_rate_date date,
    CONSTRAINT wo_installment_events_action_check CHECK ((action = ANY (ARRAY['status_change'::text, 'rescheduled'::text, 'confirmation'::text, 'adjustment'::text, 'adjustment_removed'::text, 'payment_date_corrected'::text, 'reimbursement_amount_changed'::text, 'billing_request_sent'::text, 'billing_request_returned'::text, 'billing_request_withdrawn'::text])))
);


--
--
-- Name: installment_calendar_state(text, date, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 1 (issue #352 / 0923-206) — REGLA UNICA de la dimension "calendario" de
-- una cuota. Antes de esta funcion el proyecto tenia CINCO criterios distintos de mora, y
-- ninguno miraba la fecha de vencimiento real:
--   1. pantalla      -> getEffectiveInstallmentStatus: Pending + agreed_invoice_date pasada
--                       se mostraba como "Mora" (en realidad era "no se facturo a tiempo").
--   2. mora manual   -> Invoiced -> Overdue a mano, sin mirar fechas.
--   3. indicador tab -> isPaymentDueSoonOrOverdue sobre agreed_payment_date, incluso con la
--                       cuota todavia Pending.
--   4. aviso/cron    -> notif_agg_wo_installment_overdue sobre agreed_payment_date.
--   5. dashboards    -> agreed_payment_date.
-- Decision del operador (Q4, 2026-10-14): la mora se cuenta desde la fecha de facturacion
-- REAL mas los dias habiles pactados -- es decir collection_payment_date, que hasta ahora
-- no usaba ningun consumidor. Antes de facturar NO hay mora: como mucho "facturacion
-- atrasada". Esta funcion es pura (IMMUTABLE, recibe "hoy") para poder probarse con fechas
-- fijas; su espejo en TypeScript es getInstallmentCalendarState (src/lib/workOrderPaymentPlan.ts),
-- con los mismos casos de prueba.
--
-- Valores: 'on_track' | 'billing_due_soon' | 'billing_late' | 'payment_due_soon' | 'overdue' | 'closed'.
CREATE FUNCTION public.installment_calendar_state(p_status text, p_invoice_date date, p_payment_due_date date, p_today date, p_window_days integer DEFAULT 7) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    WHEN p_status = 'Completed' THEN 'closed'
    -- La mora MANUAL (Invoiced -> Overdue, decision del operador Q3: se mantiene) es mora
    -- aunque la fecha de vencimiento no haya pasado. La pantalla muestra un unico chip
    -- "En mora" para los dos casos y distingue manual/por fecha en el tooltip.
    WHEN p_status = 'Overdue' THEN 'overdue'
    WHEN p_status = 'Invoiced' THEN CASE
      WHEN p_payment_due_date IS NULL THEN 'on_track'
      WHEN p_today > p_payment_due_date THEN 'overdue'
      WHEN p_payment_due_date - p_today <= p_window_days THEN 'payment_due_soon'
      ELSE 'on_track'
    END
    ELSE CASE  -- Pending
      WHEN p_invoice_date IS NULL THEN 'on_track'
      WHEN p_today > p_invoice_date THEN 'billing_late'
      WHEN p_invoice_date - p_today <= p_window_days THEN 'billing_due_soon'
      ELSE 'on_track'
    END
  END;
$$;


--
--
-- Name: wo_installment_calendar_state(text, date, date, date, date, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

-- Envoltorio de installment_calendar_state() que resuelve las dos fechas VIGENTES, para
-- que ningun consumidor (dashboards, avisos, cron) repita el criterio:
--   * facturacion vigente = COALESCE(current_invoice_date, agreed_invoice_date)
--     -- la reprogramada si la hubo (Fase 3), si no la del contrato.
--   * vencimiento vigente = COALESCE(collection_payment_date, agreed_payment_date)
--     -- la fecha de facturacion REAL + dias habiles (Q4). El fallback a la acordada es
--     defensivo: una cuota Invoiced sin collection_payment_date es una anomalia de datos
--     (invoice_installment() siempre la exige), y dejarla sin fecha la volveria
--     permanentemente "en plazo", escondiendo mora real.
-- p_today NULL usa fund_today() (la fecha de La Paz; el harness la fija con app.fund_today).
CREATE FUNCTION public.wo_installment_calendar_state(p_status text, p_agreed_invoice_date date, p_current_invoice_date date, p_agreed_payment_date date, p_collection_payment_date date, p_today date DEFAULT NULL, p_window_days integer DEFAULT 7) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT public.installment_calendar_state(
    p_status,
    COALESCE(p_current_invoice_date, p_agreed_invoice_date),
    COALESCE(p_collection_payment_date, p_agreed_payment_date),
    COALESCE(p_today, public.fund_today()),
    p_window_days
  );
$$;


--
--
-- Name: wo_installment_log_event(); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 1: escribe la bitacora wo_installment_events. AFTER UPDATE, asi que
-- registra el cambio venga de donde venga (RPC, UPDATE directo de un admin, backfill):
-- la bitacora no se puede evitar eligiendo otro camino de escritura. Solo registra lo que
-- de verdad cambio -- un UPDATE que no toca status ni la fecha vigente no deja fila.
CREATE FUNCTION public.wo_installment_log_event() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_converts boolean;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- 1028-214 (review de Codex): una cuota en Bs no convierte nada. Si es de una OT en otra
    -- moneda, sus columnas de TC pueden seguir con el TC del plan, y registrarlo hacia que el
    -- historial lo mostrara como el TC "con que se facturo". Misma regla de moneda efectiva
    -- que invoice_installment usa para exigir TC.
    SELECT COALESCE(NEW.currency, w.currency) <> 'BOB' INTO v_converts
      FROM public.work_orders w WHERE w.wo_id = NEW.wo_id;
    INSERT INTO public.wo_installment_events (
      installment_id, wo_id, action, from_status, to_status, new_date, amount, actor_staff_id,
      exchange_rate, exchange_rate_date, reason
    ) VALUES (
      NEW.installment_id, NEW.wo_id, 'status_change', OLD.status, NEW.status,
      -- La fecha que estampa esa transicion: facturacion real al facturar, pago real al cobrar.
      CASE NEW.status
        WHEN 'Invoiced'  THEN NEW.collection_invoice_date
        WHEN 'Completed' THEN NEW.payment_date_actual
        ELSE NULL
      END,
      NEW.amount, public.get_my_staff_id(),
      -- 1028-214: el TC que queda congelado en esa transicion, y su cotizacion.
      CASE WHEN v_converts THEN
        CASE NEW.status
          WHEN 'Invoiced'  THEN NEW.invoice_exchange_rate
          WHEN 'Completed' THEN NEW.payment_exchange_rate
        END
      END,
      CASE WHEN v_converts THEN
        CASE NEW.status
          WHEN 'Invoiced'  THEN NEW.invoice_exchange_rate_date
          WHEN 'Completed' THEN NEW.payment_exchange_rate_date
        END
      END,
      -- Facturar sin solicitud: el motivo que dejo invoice_installment_without_request(). Solo esa
      -- transicion lo lleva; un status_change con motivo es, por eso, una factura sin solicitud.
      CASE WHEN OLD.status = 'Pending' AND NEW.status = 'Invoiced' THEN NULLIF(current_setting('app.billing_without_request', true), '') END
    );
  END IF;

  -- Reprogramacion (Fase 3). El trigger ya la registra aqui para que la bitacora quede
  -- completa desde el primer dia y Fase 3 solo tenga que aportar el motivo via la RPC.
  IF NEW.current_invoice_date IS DISTINCT FROM OLD.current_invoice_date THEN
    INSERT INTO public.wo_installment_events (
      installment_id, wo_id, action, old_date, new_date, actor_staff_id
    ) VALUES (
      NEW.installment_id, NEW.wo_id, 'rescheduled',
      COALESCE(OLD.current_invoice_date, OLD.agreed_invoice_date),
      NEW.current_invoice_date,
      public.get_my_staff_id()
    );
  END IF;

  RETURN NULL;  -- AFTER trigger: el valor de retorno se ignora.
END;
$$;


--
--
-- Name: wo_installment_assert_actionable(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Guarda comun de las 3 RPC de cobranza (facturar, cobrar, mora manual). Bloquea la fila
-- (FOR UPDATE) y verifica, en este orden: rol, existencia, OT aprobada y estado esperado.
--   * Rol: las acciones de cobranza son de Contabilidad -- accounting_manager o
--     collections_analyst (is_collections_role(), Q58) -- o de un admin.
--   * Estado esperado: control de concurrencia. Dos personas con la pantalla abierta no
--     pueden aplicar dos veces la misma transicion; la segunda recibe INSTALLMENT_STALE y
--     la UI recarga. Sin esto, el segundo UPDATE pisaba en silencio al primero.
CREATE FUNCTION public.wo_installment_assert_actionable(p_installment_id uuid, p_expected_status text) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_approval_status text;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'INSTALLMENT_FORBIDDEN: solo contabilidad (o un administrador) puede registrar la cobranza de una cuota';
  END IF;

  SELECT i.* INTO v_row
  FROM public.wo_payment_installments i
  WHERE i.installment_id = p_installment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_wo_society_scope(v_row.wo_id);

  IF NOT public.is_admin() THEN
    SELECT wo.approval_status INTO v_approval_status
    FROM public.wo_payment_plan p
    JOIN public.work_orders wo ON wo.wo_id = p.wo_id
    WHERE p.plan_id = v_row.plan_id;

    IF v_approval_status IS DISTINCT FROM 'Approved' THEN
      RAISE EXCEPTION 'INSTALLMENT_LOCKED: la cobranza de una cuota solo puede registrarse con la orden de trabajo aprobada';
    END IF;
  END IF;

  IF v_row.status IS DISTINCT FROM p_expected_status THEN
    RAISE EXCEPTION 'INSTALLMENT_STALE: la cuota ya no esta en estado % (ahora esta en %); recargue la pagina', p_expected_status, v_row.status;
  END IF;

  RETURN v_row;
END;
$$;


--
--
-- Name: invoice_installment(uuid, text, date, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 1: Pending -> Invoiced. Reemplaza el UPDATE directo de
-- useUpdateInstallmentStatus, que escribia status y fechas desde el cliente sin control de
-- concurrencia ni verificacion de rol en el servidor (la policy RLS dejaba a
-- collections_analyst hacer UPDATE de la fila entera).
--
-- p_invoice_date (fecha de facturacion REAL) acepta hoy o una fecha pasada, nunca futura.
-- Hoy la UI siempre manda hoy (decision Q13), pero el parametro ya existe por si
-- Cobranzas pide elegir la fecha: ese cambio seria solo de UI, sin tocar la base.
--
-- p_payment_due_date (vencimiento = fecha de facturacion real + los dias habiles del plan)
-- lo CALCULA EL CLIENTE y esta funcion lo valida, no lo recalcula. Motivo: el calendario de
-- dias habiles vive en TypeScript (src/lib/boliviaHolidays.ts, que genera los feriados de
-- cualquier anio); la tabla public.holidays solo esta sembrada 2026-2027 y ademas tiene 2
-- feriados "puente" que el generador no produce. Recalcularlo en SQL crearia un SEGUNDO
-- calendario divergente -- justo lo que esta fase viene a eliminar. La validacion acota el
-- rango a un maximo generoso (dias habiles <= dias calendario * 2 + 14) para que una
-- llamada directa no pueda inventar un vencimiento arbitrario.
CREATE FUNCTION public.invoice_installment(p_installment_id uuid, p_expected_status text, p_payment_due_date date, p_invoice_date date DEFAULT NULL, p_invoice_exchange_rate numeric DEFAULT NULL, p_invoice_exchange_rate_date date DEFAULT NULL) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_today date := public.fund_today();
  v_invoice_date date := COALESCE(p_invoice_date, public.fund_today());
  v_payment_days integer;
BEGIN
  v_row := public.wo_installment_assert_actionable(p_installment_id, p_expected_status);

  IF p_expected_status IS DISTINCT FROM 'Pending' THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION: solo una cuota Pendiente de facturacion puede facturarse';
  END IF;

  IF v_invoice_date > v_today THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_FUTURE: la fecha de facturacion no puede ser futura';
  END IF;

  IF p_payment_due_date IS NULL THEN
    RAISE EXCEPTION 'INSTALLMENT_DUE_DATE_REQUIRED: falta la fecha de vencimiento de pago';
  END IF;

  SELECT p.payment_days INTO v_payment_days
  FROM public.wo_payment_plan p WHERE p.plan_id = v_row.plan_id;

  IF p_payment_due_date < v_invoice_date
     OR p_payment_due_date > v_invoice_date + (COALESCE(v_payment_days, 30) * 2 + 14) THEN
    RAISE EXCEPTION 'INSTALLMENT_DUE_DATE_INVALID: el vencimiento no corresponde a la fecha de facturacion mas los dias de pago del plan';
  END IF;

  -- Una cuota en moneda extranjera no se factura SIN TC: el que se congela aca no se puede
  -- completar despues (EXCHANGE_RATE_LOCKED), y sin el la sugerencia de diferencia de cambio
  -- da NULL y los dashboards caen en silencio a otro TC.
  IF (SELECT COALESCE(v_row.currency, w.currency) FROM public.work_orders w WHERE w.wo_id = v_row.wo_id) <> 'BOB'
     AND COALESCE(p_invoice_exchange_rate, v_row.invoice_exchange_rate, 0) <= 0 THEN
    RAISE EXCEPTION 'EXCHANGE_RATE_REQUIRED: una cuota en moneda extranjera necesita el tipo de cambio de facturacion';
  END IF;

  -- El TC de facturacion se congela en el MISMO UPDATE que la transicion, no en uno
  -- posterior: wo_payment_installments_guard_exchange_rate evalua OLD.status, asi que una
  -- vez que la cuota queda 'Invoiced' cualquier cambio de invoice_exchange_rate se rechaza
  -- con EXCHANGE_RATE_LOCKED. NULL deja el valor que ya tenia (modo fijo lo sincroniza
  -- solo desde el plan).
  -- Cobranzas Fase 6: tambien se guarda DE QUE FECHA salio el TC. NULL = se escribio a mano
  -- (decision Q49), y eso es informacion, no un hueco: distingue un TC elegido del calendario
  -- de uno tecleado.
  -- 1028-214 (review de Codex): la fecha acompana al TC. Si no vino TC, se conserva el que ya
  -- tenia la cuota (COALESCE) y tambien su fecha: borrarla dejaba ese mismo TC registrado como
  -- "a mano". Misma regla que collect_installment.
  UPDATE public.wo_payment_installments
     SET status = 'Invoiced',
         collection_invoice_date = v_invoice_date,
         collection_payment_date = p_payment_due_date,
         invoice_exchange_rate = COALESCE(p_invoice_exchange_rate, invoice_exchange_rate),
         invoice_exchange_rate_date = CASE WHEN p_invoice_exchange_rate IS NOT NULL
                                           THEN p_invoice_exchange_rate_date
                                           ELSE invoice_exchange_rate_date END
   WHERE installment_id = p_installment_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

--
-- Name: invoice_installment_without_request; Type: FUNCTION; Schema: public; Owner: -
-- Facturar sin solicitud del gerente (docs/plan-facturar-sin-solicitud.md).
--

CREATE FUNCTION public.invoice_installment_without_request(
    p_installment_id uuid,
    p_expected_status text,
    p_payment_due_date date,
    p_reason text,
    p_invoice_date date DEFAULT NULL,
    p_invoice_exchange_rate numeric DEFAULT NULL,
    p_invoice_exchange_rate_date date DEFAULT NULL)
    RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row    public.wo_payment_installments;
  v_reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  -- El admin no lo tiene: sigue facturando por invoice_installment(), sin motivo (D6).
  IF NOT public.has_permission('work_order.installment.invoice_without_request') THEN
    RAISE EXCEPTION 'BILLING_WITHOUT_REQUEST_FORBIDDEN: no tiene permiso para facturar sin la solicitud del gerente'
      USING ERRCODE = '42501';
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION 'BILLING_WITHOUT_REQUEST_REASON_REQUIRED: el motivo es obligatorio';
  END IF;
  IF char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'BILLING_WITHOUT_REQUEST_REASON_TOO_LONG: el motivo admite hasta 1000 caracteres';
  END IF;

  -- Con candado, igual que submit_billing_request(): si el gerente esta enviando la solicitud en este
  -- momento, se espera a que termine y el control de abajo ya la ve.
  SELECT i.* INTO v_row FROM public.wo_payment_installments i
   WHERE i.installment_id = p_installment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
  END IF;
  -- Antes de decir nada de la cuota: que sea de su sociedad.
  PERFORM public.assert_wo_society_scope(v_row.wo_id);

  -- Gastos ejecutados y cuotas exentas ya se facturan sin solicitud por el camino normal.
  IF v_row.installment_type <> 'fee' OR v_row.billing_request_exempt THEN
    RAISE EXCEPTION 'BILLING_WITHOUT_REQUEST_NOT_APPLICABLE: esta cuota no necesita la solicitud del gerente; facturela por el camino normal';
  END IF;
  -- Con la solicitud enviada, se factura con ella (D7: devuelta o retirada si pasan por aca).
  IF EXISTS (SELECT 1 FROM public.wo_installment_billing_requests r
              WHERE r.installment_id = p_installment_id AND r.status = 'enviada') THEN
    RAISE EXCEPTION 'BILLING_REQUEST_OPEN: la cuota tiene una solicitud de facturacion enviada; facturela con la solicitud';
  END IF;

  -- La marca vive solo en esta transaccion (is_local = true). La leen el control de la cuota, la
  -- bitacora y el aviso, que corren dentro del UPDATE de invoice_installment(). Esa funcion hace el
  -- resto: rol, sociedad, OT aprobada, estado esperado, fecha, vencimiento y TC.
  PERFORM set_config('app.billing_without_request', v_reason, true);
  v_row := public.invoice_installment(p_installment_id, p_expected_status, p_payment_due_date,
                                      p_invoice_date, p_invoice_exchange_rate, p_invoice_exchange_rate_date);
  PERFORM set_config('app.billing_without_request', '', true);

  RETURN v_row;
END;
$$;

COMMENT ON FUNCTION public.invoice_installment_without_request(uuid, text, date, text, date, numeric, date) IS
  'Facturar sin solicitud del gerente (docs/plan-facturar-sin-solicitud.md): Pending -> Invoiced de una cuota de honorarios sin solicitud enviada, con motivo obligatorio. Exige work_order.installment.invoice_without_request (Analista de Cobranzas y Gerente de Contabilidad). El motivo queda en la bitacora y va en el aviso al gerente, con copia al socio, Cobranzas y Gerente de Contabilidad.';


--
--
-- Name: collect_installment(uuid, text, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 1: Invoiced -> Completed (cobrada). Una cuota en mora se cobra igual --
-- #352 pide que registrar el cobro no dependa de la condicion de calendario.
-- p_payment_date es la fecha REAL del pago; igual que al facturar, hoy la UI manda hoy
-- (Q13) y el parametro queda listo por si piden elegirla.
CREATE FUNCTION public.collect_installment(p_installment_id uuid, p_expected_status text, p_payment_date date DEFAULT NULL, p_payment_exchange_rate numeric DEFAULT NULL, p_payment_exchange_rate_date date DEFAULT NULL) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_today date := public.fund_today();
  v_payment_date date := COALESCE(p_payment_date, public.fund_today());
BEGIN
  v_row := public.wo_installment_assert_actionable(p_installment_id, p_expected_status);

  IF p_expected_status IS DISTINCT FROM 'Invoiced' THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION: solo una cuota facturada puede marcarse como cobrada';
  END IF;

  IF v_payment_date > v_today THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_FUTURE: la fecha de pago no puede ser futura';
  END IF;

  IF v_row.collection_invoice_date IS NOT NULL AND v_payment_date < v_row.collection_invoice_date THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_BEFORE_INVOICE: la fecha de pago no puede ser anterior a la de facturacion';
  END IF;

  -- Mismo motivo que en invoice_installment: sin TC de pago no se cobra una cuota en moneda
  -- extranjera, porque al quedar 'Completed' ya no se puede completar.
  IF (SELECT COALESCE(v_row.currency, w.currency) FROM public.work_orders w WHERE w.wo_id = v_row.wo_id) <> 'BOB'
     AND COALESCE(p_payment_exchange_rate, v_row.payment_exchange_rate, 0) <= 0 THEN
    RAISE EXCEPTION 'EXCHANGE_RATE_REQUIRED: una cuota en moneda extranjera necesita el tipo de cambio de pago';
  END IF;

  -- Mismo motivo que en invoice_installment: el TC de pago se congela al llegar a
  -- 'Completed', asi que se escribe en esta misma sentencia.
  UPDATE public.wo_payment_installments
     SET status = 'Completed',
         payment_date_actual = v_payment_date,
         payment_exchange_rate = COALESCE(p_payment_exchange_rate, payment_exchange_rate),
         -- 1028-214: la fecha de la cotizacion del TC que se confirmo al cobrar (NULL = a mano).
         -- Si no vino TC, se conserva lo que ya tenia la cuota, igual que el TC.
         payment_exchange_rate_date = CASE WHEN p_payment_exchange_rate IS NOT NULL
                                           THEN p_payment_exchange_rate_date
                                           ELSE payment_exchange_rate_date END
   WHERE installment_id = p_installment_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;


--
--
-- Name: set_installment_overdue(uuid, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 1: mora MANUAL, que el operador decidio mantener (Q3) ademas de la mora
-- automatica por fecha de installment_calendar_state(). p_overdue true marca
-- Invoiced -> Overdue; false revierte Overdue -> Invoiced (la unica transicion reversible
-- del plan de pagos). Al revertir se conservan las fechas de cobranza ya registradas --
-- la cuota siguio facturada todo el tiempo, solo se corrige la marca de mora.
CREATE FUNCTION public.set_installment_overdue(p_installment_id uuid, p_expected_status text, p_overdue boolean) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
BEGIN
  v_row := public.wo_installment_assert_actionable(p_installment_id, p_expected_status);

  IF p_overdue AND p_expected_status IS DISTINCT FROM 'Invoiced' THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION: solo una cuota facturada puede marcarse en mora';
  END IF;
  IF NOT p_overdue AND p_expected_status IS DISTINCT FROM 'Overdue' THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION: solo una cuota en mora puede volver a facturada';
  END IF;

  UPDATE public.wo_payment_installments
     SET status = CASE WHEN p_overdue THEN 'Overdue' ELSE 'Invoiced' END
   WHERE installment_id = p_installment_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;


--
--
-- Name: wo_installment_assert_manager(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 3 (issue #352 / 0923-206). Guarda comun de las dos acciones que NO son de
-- cobranza sino del contrato: gestionar la confirmacion con el cliente y reprogramar.
-- Decision del operador (Q11, Q42): las hace el GERENTE del encargo, o un admin. No el socio
-- (sigue vigente "el socio no escribe el plan", 20260908150000:305-312) y no Contabilidad
-- (ellos facturan y cobran; mover la fecha pactada es del gerente).
--
-- A diferencia de wo_installment_assert_actionable, esta NO exige la OT aprobada: confirmar y
-- reprogramar son justamente lo que se hace ANTES de facturar, y una cuota de una OT recien
-- aprobada ya puede necesitar su gestion. Lo que si exige es que la cuota siga sin facturar:
-- despues de emitida la factura la fecha de facturacion ya es un hecho, no una promesa.
CREATE FUNCTION public.wo_installment_assert_manager(p_installment_id uuid) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_manager uuid;
BEGIN
  SELECT i.* INTO v_row
  FROM public.wo_payment_installments i
  WHERE i.installment_id = p_installment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_wo_society_scope(v_row.wo_id);

  IF NOT public.is_admin() THEN
    SELECT e.manager_id INTO v_manager
    FROM public.wo_payment_plan p
    JOIN public.work_orders wo ON wo.wo_id = p.wo_id
    JOIN public.engagements e  ON e.engagement_id = wo.engagement_id
    WHERE p.plan_id = v_row.plan_id;

    IF v_manager IS NULL OR v_manager IS DISTINCT FROM public.get_my_staff_id() THEN
      RAISE EXCEPTION 'INSTALLMENT_FORBIDDEN: solo el gerente del encargo (o un administrador) puede gestionar la confirmacion y la reprogramacion de una cuota';
    END IF;
  END IF;

  IF v_row.status <> 'Pending' THEN
    RAISE EXCEPTION 'INSTALLMENT_LOCKED: la cuota ya fue facturada; su fecha de facturacion ya no es una promesa que se pueda reprogramar';
  END IF;

  RETURN v_row;
END;
$$;


--
--
-- Name: reschedule_installment(uuid, date, date, text, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 3 — el escenario central del issue #352: "clientes que no pueden pagar en el
-- mes previsto, pagos reprogramados para el siguiente mes". Mueve la fecha de facturacion
-- VIGENTE sin tocar la acordada: el contrato queda intacto y la bitacora guarda las dos
-- fechas, que es justo lo que el issue pide para no confundir una reprogramacion autorizada
-- con una cuota vencida.
--
-- Sin aprobacion de nadie y sin limite de veces (decisiones del operador Q6 y Q9): basta la
-- nota, que es obligatoria.
--
-- p_new_payment_due_date (la fecha de pago prevista sobre la nueva fecha de facturacion) la
-- calcula el cliente, igual que en invoice_installment y por el mismo motivo: el calendario de
-- dias habiles vive en TypeScript (src/lib/boliviaHolidays.ts, que genera los feriados de
-- cualquier anio) mientras que public.holidays solo esta sembrada 2026-2027 y trae 2 feriados
-- "puente" que el generador no produce. Recalcularlo en SQL crearia un segundo calendario
-- divergente. Aca se valida el rango, no se recalcula.
CREATE FUNCTION public.reschedule_installment(p_installment_id uuid, p_new_invoice_date date, p_new_payment_due_date date, p_reason text, p_expected_invoice_date date DEFAULT NULL) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_current date;
  v_payment_days integer;
BEGIN
  v_row := public.wo_installment_assert_manager(p_installment_id);
  v_current := COALESCE(v_row.current_invoice_date, v_row.agreed_invoice_date);

  -- Control de concurrencia, igual que el expected_status de las RPC de cobranza: si otra
  -- persona ya reprogramo mientras esta pantalla estaba abierta, la segunda llamada falla en
  -- vez de pisar la fecha nueva con una vieja.
  IF p_expected_invoice_date IS DISTINCT FROM v_current THEN
    RAISE EXCEPTION 'INSTALLMENT_STALE: la cuota ya no vence el % (ahora es %); recargue la pagina', p_expected_invoice_date, v_current;
  END IF;

  IF p_new_invoice_date IS NULL THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_REQUIRED: falta la nueva fecha de facturacion';
  END IF;

  -- La nota es obligatoria: sin motivo, la bitacora no sirve para distinguir una
  -- reprogramacion acordada con el cliente de una fecha movida por error.
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'INSTALLMENT_REASON_REQUIRED: reprogramar exige registrar el motivo';
  END IF;

  IF p_new_invoice_date IS NOT DISTINCT FROM v_current THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_UNCHANGED: la fecha nueva es la que ya tenia la cuota';
  END IF;

  -- 2026-12-22 (reporte de Cobranzas): el SIAT no emite facturas con fecha anterior, asi que una fecha de
  -- facturacion en el pasado nunca se cumple. La fecha nueva va de hoy en adelante, en hora de La Paz
  -- (CURRENT_DATE es UTC). Cubre tambien "el cliente no confirma", que reprograma por aca. El admin queda
  -- libre para corregir datos.
  IF p_new_invoice_date < (now() AT TIME ZONE 'America/La_Paz')::date
     AND public.current_role_key() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_PAST: la fecha de facturacion no puede ser anterior a hoy';
  END IF;

  SELECT p.payment_days INTO v_payment_days
  FROM public.wo_payment_plan p WHERE p.plan_id = v_row.plan_id;

  IF p_new_payment_due_date IS NULL
     OR p_new_payment_due_date < p_new_invoice_date
     OR p_new_payment_due_date > p_new_invoice_date + (COALESCE(v_payment_days, 30) * 2 + 14) THEN
    RAISE EXCEPTION 'INSTALLMENT_DUE_DATE_INVALID: la fecha de pago prevista no corresponde a la nueva fecha de facturacion mas los dias de pago del plan';
  END IF;

  -- Solicitud de Facturacion (D12): con la solicitud enviada, Cobranzas esta trabajando con
  -- esta fecha. Primero se retira la solicitud; despues se reprograma. El guard de cuotas
  -- tambien lo frena (UPDATE directo); aca se avisa con el mensaje claro.
  IF EXISTS (SELECT 1 FROM public.wo_installment_billing_requests r
              WHERE r.installment_id = p_installment_id AND r.status = 'enviada') THEN
    RAISE EXCEPTION 'BILLING_REQUEST_OPEN: la cuota tiene una solicitud de facturacion enviada a Cobranzas; retirela para cambiar la fecha';
  END IF;

  -- La confirmacion anterior deja de valer: el cliente se comprometio con la fecha vieja.
  -- Queda en la bitacora (el evento 'confirmation' no se borra), pero la cuota vuelve a
  -- necesitar gestion.
  UPDATE public.wo_payment_installments
     SET current_invoice_date = p_new_invoice_date,
         current_payment_date = p_new_payment_due_date,
         confirmation_status  = 'sin_gestionar',
         confirmed_for_date   = NULL,
         confirmed_by         = NULL,
         confirmed_at         = NULL
   WHERE installment_id = p_installment_id
  RETURNING * INTO v_row;

  -- El trigger de bitacora ya registro el evento 'rescheduled' con las dos fechas; aca solo
  -- se le agrega el motivo, que el trigger no puede conocer.
  UPDATE public.wo_installment_events
     SET reason = p_reason
   WHERE event_id = (
     SELECT event_id FROM public.wo_installment_events
      WHERE installment_id = p_installment_id AND action = 'rescheduled'
      ORDER BY seq DESC LIMIT 1
   );

  -- Aviso de campana al socio del encargo y a Contabilidad (decision Q45). Se emite ACA y no
  -- en un trigger porque hay que excluir a quien reprogramo: el avisa, no se avisa. Va dentro
  -- de un bloque propio para que una falla del modulo de notificaciones no revierta la
  -- reprogramacion, que es el hecho que importa.
  BEGIN
    PERFORM public.notif_installment_rescheduled(v_row, v_current, p_reason);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'reschedule_installment: fallo el aviso de reprogramacion para % : %', p_installment_id, SQLERRM;
  END;

  RETURN v_row;
END;
$$;


--
--
-- Name: wo_installment_billing_request_assert(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

-- Solicitud de Facturacion: bloquea la cuota y valida quien actua.
--   p_manager = true  -> gerente del encargo (engagements.manager_id) o admin (D13). El socio no.
--   p_manager = false -> Cobranzas (is_collections_role(): Analista de Cobranzas y Gerente de
--                        Contabilidad) o admin.
-- Admin por role_key, no is_admin() (enum legacy). Respeta el alcance por sociedad.
CREATE FUNCTION public.wo_installment_billing_request_assert(p_installment_id uuid, p_manager boolean) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_manager uuid;
BEGIN
  SELECT i.* INTO v_row
    FROM public.wo_payment_installments i
   WHERE i.installment_id = p_installment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
  END IF;
  PERFORM public.assert_wo_society_scope(v_row.wo_id);

  IF public.current_role_key() IS NOT DISTINCT FROM 'admin' THEN
    RETURN v_row;
  END IF;

  IF p_manager THEN
    SELECT e.manager_id INTO v_manager
      FROM public.work_orders w
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
     WHERE w.wo_id = v_row.wo_id;
    IF v_manager IS NULL OR v_manager IS DISTINCT FROM public.get_my_staff_id() THEN
      RAISE EXCEPTION 'BILLING_REQUEST_FORBIDDEN: solo el gerente del encargo (o un administrador) puede enviar o retirar la solicitud de facturacion';
    END IF;
  ELSIF NOT public.is_collections_role() THEN
    RAISE EXCEPTION 'BILLING_REQUEST_FORBIDDEN: solo Cobranzas (o un administrador) puede devolver una solicitud de facturacion';
  END IF;

  RETURN v_row;
END;
$$;


--
--
-- Name: billing_request_snapshot(public.wo_payment_installments, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Solicitud de Facturacion: la FOTO de una solicitud, sin guardarla. La usan submit_billing_request
-- (que la inserta) y preview_billing_request (que la muestra en el modal): asi la pantalla ve
-- exactamente lo que se va a enviar. Interna: no se concede a authenticated.
--
-- Valida lo que comparten las dos: cuota de honorarios (D18), Pendiente, OT aprobada, sin otra
-- solicitud enviada y TC disponible para la fecha elegida (solo USD). La glosa, sent_by y
-- request_id quedan vacios: los pone quien inserta.
CREATE FUNCTION public.billing_request_snapshot(p_row public.wo_payment_installments, p_rate_date date) RETURNS public.wo_installment_billing_requests
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_req       public.wo_installment_billing_requests;
  v_client    uuid;
  v_approval  text;
  v_wo_curr   text;
  v_currency  text;
  v_rate      numeric;
  v_rate_date date;
  v_count     integer;
  v_ordinal   integer;
  v_currs     integer;
  v_total     numeric;
BEGIN
  IF p_row.installment_type <> 'fee' THEN
    RAISE EXCEPTION 'BILLING_REQUEST_NOT_APPLICABLE: la fila de gastos ejecutados no pasa por la solicitud de facturacion';
  END IF;
  IF p_row.status <> 'Pending' THEN
    RAISE EXCEPTION 'INSTALLMENT_LOCKED: la cuota ya fue facturada';
  END IF;
  IF EXISTS (SELECT 1 FROM public.wo_installment_billing_requests r
              WHERE r.installment_id = p_row.installment_id AND r.status = 'enviada') THEN
    RAISE EXCEPTION 'BILLING_REQUEST_OPEN: la cuota ya tiene una solicitud de facturacion enviada';
  END IF;

  SELECT w.approval_status, w.currency, e.client_id
    INTO v_approval, v_wo_curr, v_client
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
   WHERE w.wo_id = p_row.wo_id;
  IF v_approval IS DISTINCT FROM 'Approved' THEN
    RAISE EXCEPTION 'INSTALLMENT_LOCKED: la solicitud de facturacion exige la orden de trabajo aprobada';
  END IF;

  v_currency := COALESCE(p_row.currency, v_wo_curr);

  -- TC: solo USD convierte (exchange_rate_history es USD/BOB; USDT no se convierte en ningun
  -- lado del proyecto). Sin fecha elegida, la de hoy.
  IF v_currency = 'USD' THEN
    SELECT x.compra, x.fecha_vigencia INTO v_rate, v_rate_date
      FROM public.exchange_rate_on_detail(COALESCE(p_rate_date, public.fund_today())) x;
    IF COALESCE(v_rate, 0) <= 0 THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_REQUIRED: no hay tipo de cambio registrado para el %', COALESCE(p_rate_date, public.fund_today());
    END IF;
  END IF;

  -- Cuotas de honorarios del plan: cuantas son y cuanto suman (solo si son de una moneda).
  SELECT COUNT(*), COUNT(DISTINCT COALESCE(i.currency, v_wo_curr)), SUM(i.amount)
    INTO v_count, v_currs, v_total
    FROM public.wo_payment_installments i
   WHERE i.plan_id = p_row.plan_id AND i.installment_type = 'fee';

  -- Numero de cuota = posicion entre las cuotas de honorarios del plan, como la columna N.o del plan de
  -- pagos. installment_number es estable y queda con huecos si se borra una cuota antes de aprobar la OT
  -- (borrar la 2 de 3 deja 1 y 3): copiarlo daba "3 de 2" y "tercera cuota" en la glosa (review de Codex).
  SELECT COUNT(*) INTO v_ordinal
    FROM public.wo_payment_installments i
   WHERE i.plan_id = p_row.plan_id AND i.installment_type = 'fee'
     AND i.installment_number <= p_row.installment_number;

  SELECT
    p_row.installment_id, p_row.wo_id,
    COALESCE((SELECT MAX(r.version) FROM public.wo_installment_billing_requests r
               WHERE r.installment_id = p_row.installment_id), 0) + 1,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('name', c.full_name, 'email', c.email) ORDER BY c.created_at, c.contact_id)
                FROM public.client_contacts c
               WHERE c.client_id = v_client AND c.is_active AND c.contact_type = 'cobranza'), '[]'::jsonb),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('name', c.full_name, 'email', c.email) ORDER BY c.created_at, c.contact_id)
                FROM public.client_contacts c
               WHERE c.client_id = v_client AND c.is_active AND c.contact_type = 'general'), '[]'::jsonb),
    cl.client_legal_name, cl.tax_id,
    e.engagement_code, sv.name,
    NULLIF(btrim(concat_ws(' ', mg.first_name, mg.last_name)), ''),
    e.fecha_cierre,
    v_ordinal, v_count, p_row.percentage,
    v_currency, round(p_row.amount, 2),
    CASE WHEN v_currs = 1 THEN round(v_total, 2) END,
    v_rate, v_rate_date,
    CASE WHEN v_rate IS NOT NULL THEN round(p_row.amount * v_rate, 2) END,
    p.payment_days
  INTO
    v_req.installment_id, v_req.wo_id, v_req.version,
    v_req.contacts, v_req.cc_contacts,
    v_req.business_name, v_req.nit,
    v_req.engagement_code, v_req.service_name, v_req.manager_name, v_req.fiscal_close_date,
    v_req.installment_number, v_req.installment_count, v_req.percentage,
    v_req.currency, v_req.amount, v_req.wo_total,
    v_req.exchange_rate, v_req.rate_date, v_req.amount_bob,
    v_req.payment_days
  FROM public.work_orders w
  JOIN public.engagements e  ON e.engagement_id = w.engagement_id
  JOIN public.clients cl     ON cl.client_id = e.client_id
  JOIN public.wo_payment_plan p ON p.plan_id = p_row.plan_id
  LEFT JOIN public.servicios sv ON sv.taxonomy_id = e.taxonomy_id
  LEFT JOIN public.staff mg  ON mg.staff_id = e.manager_id
  WHERE w.wo_id = p_row.wo_id;

  v_req.status := 'enviada';
  RETURN v_req;
END;
$$;


--
--
-- Name: preview_billing_request(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Solicitud de Facturacion: vista previa del modal "Confirmar y solicitar facturacion". Devuelve la
-- foto que guardaria submit_billing_request con esa fecha de TC, mas la glosa a precargar (§4.4):
--   * last_glosa: la del ultimo envio de ESTA cuota (corregir y reenviar) y, si no hay, la del
--     ultimo envio de otra cuota de la misma OT. NULL si la OT nunca envio una solicitud.
--   * last_glosa_source: 'installment', 'work_order' o NULL.
-- Mismos permisos que enviar (gerente del encargo o admin). No escribe nada.
CREATE FUNCTION public.preview_billing_request(p_installment_id uuid, p_rate_date date DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row  public.wo_payment_installments;
  v_req  public.wo_installment_billing_requests;
  v_own  text;
  v_wo   text;
BEGIN
  v_row := public.wo_installment_billing_request_assert(p_installment_id, true);
  v_req := public.billing_request_snapshot(v_row, p_rate_date);

  SELECT r.glosa INTO v_own
    FROM public.wo_installment_billing_requests r
   WHERE r.installment_id = v_row.installment_id
   ORDER BY r.version DESC LIMIT 1;
  IF v_own IS NULL THEN
    SELECT r.glosa INTO v_wo
      FROM public.wo_installment_billing_requests r
     WHERE r.wo_id = v_row.wo_id
     ORDER BY r.sent_at DESC, r.version DESC LIMIT 1;
  END IF;

  RETURN to_jsonb(v_req) - 'request_id' - 'glosa' - 'sent_by' - 'sent_at'
         - 'closed_by' - 'closed_at' - 'close_reason'
       || jsonb_build_object(
            'last_glosa', COALESCE(v_own, v_wo),
            'last_glosa_source', CASE WHEN v_own IS NOT NULL THEN 'installment'
                                      WHEN v_wo IS NOT NULL THEN 'work_order' END);
END;
$$;


--
--
-- Name: submit_billing_request(uuid, date, text, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Solicitud de Facturacion: "Confirmar y solicitar facturacion". Confirma la cuota con el
-- cliente (misma marca que record_installment_confirmation(true)) y deja la solicitud
-- 'enviada' en un solo paso. Arma la foto EN EL SERVIDOR: el cliente solo manda la glosa y la
-- fecha del TC; razon social, NIT, contactos, importes y TC salen de la base. No se confia en
-- importes que mande la pantalla.
--
-- Exige:
--   * cuota de honorarios (D18: las de gastos ejecutados no pasan por la solicitud),
--   * cuota Pendiente y fecha vigente igual a la que vio el gerente (concurrencia),
--   * OT aprobada (no tiene sentido pedir la factura de una OT que todavia puede cambiar),
--   * sin otra solicitud enviada.
--
-- El aviso wo.billing_request.sent REEMPLAZA a wo.installment.confirmed: un solo correo.
-- La foto la arma billing_request_snapshot(), la misma que muestra preview_billing_request().
CREATE FUNCTION public.submit_billing_request(p_installment_id uuid, p_expected_invoice_date date, p_glosa text, p_rate_date date DEFAULT NULL, p_new_invoice_date date DEFAULT NULL, p_new_payment_due_date date DEFAULT NULL) RETURNS public.wo_installment_billing_requests
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row       public.wo_payment_installments;
  v_req       public.wo_installment_billing_requests;
  v_current   date;
  v_actor     uuid := public.get_my_staff_id();
BEGIN
  v_row := public.wo_installment_billing_request_assert(p_installment_id, true);
  v_current := COALESCE(v_row.current_invoice_date, v_row.agreed_invoice_date);

  IF p_expected_invoice_date IS DISTINCT FROM v_current THEN
    RAISE EXCEPTION 'INSTALLMENT_STALE: la cuota ya no vence el % (ahora es %); recargue la pagina', p_expected_invoice_date, v_current;
  END IF;
  IF v_current IS NULL THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_REQUIRED: la cuota no tiene fecha de facturacion que confirmar';
  END IF;
  IF p_glosa IS NULL OR btrim(p_glosa) = '' THEN
    RAISE EXCEPTION 'BILLING_REQUEST_GLOSA_REQUIRED: la glosa es obligatoria';
  END IF;
  IF char_length(p_glosa) > 4000 THEN
    RAISE EXCEPTION 'BILLING_REQUEST_GLOSA_TOO_LONG: la glosa admite hasta 4000 caracteres';
  END IF;
  -- 2026-12-22 (reporte de Cobranzas): no se confirma una fecha que ya paso (el SIAT no emite facturas con
  -- fecha anterior). El gerente indica la fecha real, de hoy en adelante: la cuota se reprograma con motivo
  -- automatico y la solicitud sale con la fecha nueva, en la misma transaccion. El admin queda libre.
  IF v_current < (now() AT TIME ZONE 'America/La_Paz')::date
     AND public.current_role_key() IS DISTINCT FROM 'admin' THEN
    IF p_new_invoice_date IS NULL THEN
      RAISE EXCEPTION 'INSTALLMENT_DATE_PAST: la fecha de facturacion % ya paso; indique la fecha real de facturacion', v_current;
    END IF;
    v_row := public.reschedule_installment(p_installment_id, p_new_invoice_date, p_new_payment_due_date,
                                           'Fecha de facturación vencida al confirmar', v_current);
    v_current := p_new_invoice_date;
  END IF;
  -- Valida tipo, estado, OT aprobada y solicitud abierta; arma la foto (y el TC).
  v_req := public.billing_request_snapshot(v_row, p_rate_date);

  -- Confirmacion con el cliente (la misma marca que deja record_installment_confirmation).
  UPDATE public.wo_payment_installments
     SET confirmation_status = 'confirmada',
         confirmed_for_date  = v_current,
         confirmed_by        = v_actor,
         confirmed_at        = now()
   WHERE installment_id = p_installment_id;

  INSERT INTO public.wo_installment_events
    (installment_id, wo_id, action, new_date, actor_staff_id)
  VALUES (v_row.installment_id, v_row.wo_id, 'confirmation', v_current, v_actor);

  INSERT INTO public.wo_installment_billing_requests (
    installment_id, wo_id, version, status,
    contacts, cc_contacts, business_name, nit, glosa,
    engagement_code, service_name, manager_name, fiscal_close_date,
    installment_number, installment_count, percentage,
    currency, amount, wo_total, exchange_rate, rate_date, amount_bob,
    payment_days, sent_by)
  VALUES (
    v_req.installment_id, v_req.wo_id, v_req.version, 'enviada',
    v_req.contacts, v_req.cc_contacts, v_req.business_name, v_req.nit, p_glosa,
    v_req.engagement_code, v_req.service_name, v_req.manager_name, v_req.fiscal_close_date,
    v_req.installment_number, v_req.installment_count, v_req.percentage,
    v_req.currency, v_req.amount, v_req.wo_total, v_req.exchange_rate, v_req.rate_date, v_req.amount_bob,
    v_req.payment_days, v_actor)
  RETURNING * INTO v_req;

  INSERT INTO public.wo_installment_events
    (installment_id, wo_id, action, new_date, amount, currency, exchange_rate, exchange_rate_date, actor_staff_id)
  VALUES (v_row.installment_id, v_row.wo_id, 'billing_request_sent', v_current,
          v_req.amount, v_req.currency, v_req.exchange_rate, v_req.rate_date, v_actor);

  -- Una falla del modulo de notificaciones no revierte la solicitud.
  BEGIN
    PERFORM public.notif_billing_request_sent(v_req);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'submit_billing_request: fallo el aviso para % : %', p_installment_id, SQLERRM;
  END;

  RETURN v_req;
END;
$$;


--
--
-- Name: withdraw_billing_request(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Solicitud de Facturacion: el gerente retira la solicitud enviada antes de que Cobranzas
-- actue (D11), para corregirla, reenviarla o reprogramar. Motivo opcional.
CREATE FUNCTION public.withdraw_billing_request(p_request_id uuid, p_reason text DEFAULT NULL) RETURNS public.wo_installment_billing_requests
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_req public.wo_installment_billing_requests;
  v_installment uuid;
BEGIN
  SELECT r.installment_id INTO v_installment
    FROM public.wo_installment_billing_requests r WHERE r.request_id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BILLING_REQUEST_NOT_FOUND: la solicitud de facturacion no existe';
  END IF;
  PERFORM public.wo_installment_billing_request_assert(v_installment, true);

  UPDATE public.wo_installment_billing_requests
     SET status = 'retirada',
         closed_by = public.get_my_staff_id(),
         closed_at = now(),
         close_reason = NULLIF(btrim(COALESCE(p_reason, '')), '')
   WHERE request_id = p_request_id AND status = 'enviada'
  RETURNING * INTO v_req;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BILLING_REQUEST_NOT_OPEN: la solicitud ya no esta enviada; recargue la pagina';
  END IF;

  INSERT INTO public.wo_installment_events (installment_id, wo_id, action, reason, actor_staff_id)
  VALUES (v_req.installment_id, v_req.wo_id, 'billing_request_withdrawn', v_req.close_reason, public.get_my_staff_id());

  BEGIN
    PERFORM public.notif_billing_request_closed('wo.billing_request.withdrawn', v_req);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'withdraw_billing_request: fallo el aviso para % : %', p_request_id, SQLERRM;
  END;

  RETURN v_req;
END;
$$;


--
--
-- Name: return_billing_request(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Solicitud de Facturacion: Cobranzas devuelve la solicitud al gerente con un motivo
-- obligatorio (D6). La devolucion queda en el historial; el gerente corrige y reenvia.
CREATE FUNCTION public.return_billing_request(p_request_id uuid, p_reason text) RETURNS public.wo_installment_billing_requests
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_req public.wo_installment_billing_requests;
  v_installment uuid;
BEGIN
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'BILLING_REQUEST_REASON_REQUIRED: devolver la solicitud exige registrar el motivo';
  END IF;
  SELECT r.installment_id INTO v_installment
    FROM public.wo_installment_billing_requests r WHERE r.request_id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BILLING_REQUEST_NOT_FOUND: la solicitud de facturacion no existe';
  END IF;
  PERFORM public.wo_installment_billing_request_assert(v_installment, false);

  UPDATE public.wo_installment_billing_requests
     SET status = 'devuelta',
         closed_by = public.get_my_staff_id(),
         closed_at = now(),
         close_reason = btrim(p_reason)
   WHERE request_id = p_request_id AND status = 'enviada'
  RETURNING * INTO v_req;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BILLING_REQUEST_NOT_OPEN: la solicitud ya no esta enviada; recargue la pagina';
  END IF;

  INSERT INTO public.wo_installment_events (installment_id, wo_id, action, reason, actor_staff_id)
  VALUES (v_req.installment_id, v_req.wo_id, 'billing_request_returned', v_req.close_reason, public.get_my_staff_id());

  BEGIN
    PERFORM public.notif_billing_request_closed('wo.billing_request.returned', v_req);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'return_billing_request: fallo el aviso para % : %', p_request_id, SQLERRM;
  END;

  RETURN v_req;
END;
$$;


--
--
-- Name: wo_installment_close_billing_request(); Type: FUNCTION; Schema: public; Owner: -
--

-- Solicitud de Facturacion: al pasar la cuota a Facturada, la solicitud enviada queda
-- 'facturada'. Es un trigger (AFTER UPDATE) y no un paso de invoice_installment porque
-- Cobranzas tambien puede facturar con un UPDATE directo (su politica de escritura sobre
-- wo_payment_installments): asi la solicitud se cierra venga de donde venga.
CREATE FUNCTION public.wo_installment_close_billing_request() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF OLD.status = 'Pending' AND NEW.status = 'Invoiced' THEN
    UPDATE public.wo_installment_billing_requests
       SET status = 'facturada',
           closed_by = public.get_my_staff_id(),
           closed_at = now()
     WHERE installment_id = NEW.installment_id AND status = 'enviada';
  END IF;
  RETURN NULL;
END;
$$;


--
--
-- Name: record_installment_confirmation(uuid, boolean, date, text, date, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 3 — el check que pidio el operador: cuando se acerca la fecha de facturacion,
-- el gerente confirma que el cliente va a pagar en esa fecha (decision Q10). Si no confirma,
-- en el MISMO paso deja una nota y la fecha nueva, y la cuota se reprograma (Q11): no hay un
-- aviso intermedio ni una segunda persona que tenga que actuar.
--
-- p_confirmed true  -> queda 'confirmada' para la fecha vigente; no hace falta nada mas.
-- p_confirmed false -> exige nota y fecha nueva, y reprograma en la misma transaccion.
CREATE FUNCTION public.record_installment_confirmation(p_installment_id uuid, p_confirmed boolean, p_expected_invoice_date date DEFAULT NULL, p_note text DEFAULT NULL, p_new_invoice_date date DEFAULT NULL, p_new_payment_due_date date DEFAULT NULL) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_current date;
BEGIN
  v_row := public.wo_installment_assert_manager(p_installment_id);
  v_current := COALESCE(v_row.current_invoice_date, v_row.agreed_invoice_date);

  IF p_expected_invoice_date IS DISTINCT FROM v_current THEN
    RAISE EXCEPTION 'INSTALLMENT_STALE: la cuota ya no vence el % (ahora es %); recargue la pagina', p_expected_invoice_date, v_current;
  END IF;

  IF p_confirmed THEN
    IF v_current IS NULL THEN
      RAISE EXCEPTION 'INSTALLMENT_DATE_REQUIRED: la cuota no tiene fecha de facturacion que confirmar';
    END IF;

    UPDATE public.wo_payment_installments
       SET confirmation_status = 'confirmada',
           confirmed_for_date  = v_current,
           confirmed_by        = public.get_my_staff_id(),
           confirmed_at        = now()
     WHERE installment_id = p_installment_id
    RETURNING * INTO v_row;

    INSERT INTO public.wo_installment_events
      (installment_id, wo_id, action, new_date, reason, actor_staff_id)
    -- Sin nota, el motivo queda NULL: la bitacora ya dice "Confirmada" con el texto
    -- traducido de la accion, y un literal guardado aca se mostraba tal cual en ingles.
    VALUES (v_row.installment_id, v_row.wo_id, 'confirmation', v_current,
            NULLIF(btrim(COALESCE(p_note, '')), ''), public.get_my_staff_id());

    RETURN v_row;
  END IF;

  -- "El cliente no confirma": la nota y la fecha nueva son obligatorias. Sin ellas, la cuota
  -- quedaria marcada como problematica sin decir que pasa ni para cuando -- que es el vacio
  -- que el issue #352 describe.
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION 'INSTALLMENT_REASON_REQUIRED: si el cliente no confirma, hay que registrar el motivo';
  END IF;
  IF p_new_invoice_date IS NULL THEN
    RAISE EXCEPTION 'INSTALLMENT_DATE_REQUIRED: si el cliente no confirma, hay que registrar la nueva fecha de facturacion';
  END IF;

  INSERT INTO public.wo_installment_events
    (installment_id, wo_id, action, old_date, reason, actor_staff_id)
  VALUES (v_row.installment_id, v_row.wo_id, 'confirmation', v_current, p_note, public.get_my_staff_id());

  -- Reprograma en la MISMA transaccion. reschedule_installment deja confirmation_status en
  -- 'sin_gestionar' (la fecha cambio), asi que despues se marca 'no_confirmada': lo que el
  -- gerente registro es que para la fecha ANTERIOR el cliente dijo que no.
  v_row := public.reschedule_installment(p_installment_id, p_new_invoice_date, p_new_payment_due_date, p_note, v_current);

  UPDATE public.wo_payment_installments
     SET confirmation_status = 'no_confirmada',
         confirmed_for_date  = NULL,
         confirmed_by        = public.get_my_staff_id(),
         confirmed_at        = now()
   WHERE installment_id = p_installment_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;


--
--
-- Name: wo_notes_participant(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 4 (decision del operador Q16): quien participa del hilo de notas de una OT.
-- Son exactamente los cinco: gerente y socio del encargo (is_engagement_team_member cubre
-- manager_id y partner_id), el Gerente de Contabilidad, el Analista de Cobranzas y un admin.
-- Leer y escribir son el MISMO conjunto: una nota es una conversacion entre esas dos partes,
-- no un aviso de una a la otra.
--
-- Importa que el SOCIO escriba notas: sigue sin poder tocar el plan de pagos
-- (20260908150000:305-312), y esta es justamente la via que la Fase 4 le da para dejar
-- constancia sin escribir el plan.
CREATE FUNCTION public.wo_notes_participant(p_wo_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- Alcance por sociedad (2026-10-28): para Contabilidad/Cobranzas, ademas, la OT tiene que ser de su
  -- sociedad (cubre add_installment_note, get_wo_client_contacts y la lectura de notas).
  SELECT (public.is_admin()
          OR public.is_collections_role()
          OR EXISTS (
               SELECT 1 FROM public.work_orders w
                WHERE w.wo_id = p_wo_id
                  AND public.is_engagement_team_member(w.engagement_id)
             ))
     AND public.wo_in_my_society_scope(p_wo_id);
$$;


--
--
-- Name: add_installment_note(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 4. p_installment_id NULL = nota del plan entero (Q33).
-- No exige que la OT este aprobada ni que la cuota siga Pendiente: una nota se puede dejar en
-- cualquier momento, que es justo lo que pidio el operador ("pueden poner notas en cualquier
-- momento para que lo lea contabilidad"). Tampoco bloquea nada: es informacion, no un gate.
CREATE FUNCTION public.add_installment_note(p_wo_id uuid, p_installment_id uuid, p_body text) RETURNS public.wo_installment_notes
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_note public.wo_installment_notes;
  v_inst_wo uuid;
BEGIN
  IF NOT public.wo_notes_participant(p_wo_id) THEN
    RAISE EXCEPTION 'NOTE_FORBIDDEN: no participa del hilo de notas de esta orden de trabajo';
  END IF;

  IF p_body IS NULL OR btrim(p_body) = '' THEN
    RAISE EXCEPTION 'NOTE_BODY_REQUIRED: la nota no puede estar vacia';
  END IF;

  -- Una cuota de OTRA orden de trabajo dejaria la nota colgada de un hilo que su autor no
  -- necesariamente puede leer.
  IF p_installment_id IS NOT NULL THEN
    SELECT i.wo_id INTO v_inst_wo
    FROM public.wo_payment_installments i WHERE i.installment_id = p_installment_id;
    IF v_inst_wo IS NULL THEN
      RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
    END IF;
    IF v_inst_wo IS DISTINCT FROM p_wo_id THEN
      RAISE EXCEPTION 'NOTE_WO_MISMATCH: la cuota no pertenece a esa orden de trabajo';
    END IF;
  END IF;

  INSERT INTO public.wo_installment_notes (wo_id, installment_id, author_staff_id, author_role, body)
  VALUES (p_wo_id, p_installment_id, public.get_my_staff_id(), public.current_role_key(), btrim(p_body))
  RETURNING * INTO v_note;

  -- Aviso de campana a la otra parte (decision Q35). En su propio bloque: que falle el modulo
  -- de notificaciones no puede hacer perder la nota, que es el hecho que importa.
  BEGIN
    PERFORM public.notif_installment_note_added(v_note);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'add_installment_note: fallo el aviso para la nota % : %', v_note.note_id, SQLERRM;
  END;

  RETURN v_note;
END;
$$;


--
--
-- Name: edit_installment_note(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 4 (decision Q15 y Q51): editar una nota puede SOLO su autor, o un admin.
-- Ni siquiera la otra parte del hilo: una nota es de quien la escribio.
-- El texto anterior se guarda antes de pisarlo -- quien factur0 leyendo la version vieja tiene
-- que poder demostrar que decia.
CREATE FUNCTION public.edit_installment_note(p_note_id uuid, p_body text) RETURNS public.wo_installment_notes
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_note public.wo_installment_notes;
BEGIN
  SELECT n.* INTO v_note FROM public.wo_installment_notes n
   WHERE n.note_id = p_note_id FOR UPDATE;

  IF NOT FOUND OR v_note.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'NOTE_NOT_FOUND: la nota no existe o fue borrada';
  END IF;
  -- Alcance por sociedad (2026-10-28): ademas de ser el autor, la OT tiene que ser de su sociedad (un
  -- autor trasladado de sociedad ya no edita las notas que dejo en la anterior).
  PERFORM public.assert_wo_society_scope(v_note.wo_id);

  IF NOT (public.is_admin()
          OR (v_note.author_staff_id IS NOT NULL
              AND v_note.author_staff_id = public.get_my_staff_id())) THEN
    RAISE EXCEPTION 'NOTE_FORBIDDEN: solo el autor (o un administrador) puede editar una nota';
  END IF;

  IF p_body IS NULL OR btrim(p_body) = '' THEN
    RAISE EXCEPTION 'NOTE_BODY_REQUIRED: la nota no puede quedar vacia';
  END IF;

  IF btrim(p_body) IS NOT DISTINCT FROM v_note.body THEN
    RETURN v_note;  -- no-op: no ensucia el historial con una version identica
  END IF;

  INSERT INTO public.wo_installment_note_versions (note_id, body, edited_by_staff_id)
  VALUES (v_note.note_id, v_note.body, public.get_my_staff_id());

  UPDATE public.wo_installment_notes
     SET body = btrim(p_body), updated_at = now()
   WHERE note_id = p_note_id
  RETURNING * INTO v_note;

  RETURN v_note;
END;
$$;


--
--
-- Name: delete_installment_note(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 4: borrado LOGICO. La nota deja de mostrarse, pero la fila y sus versiones
-- quedan: alguien pudo haber facturado o cobrado leyendola.
CREATE FUNCTION public.delete_installment_note(p_note_id uuid) RETURNS public.wo_installment_notes
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_note public.wo_installment_notes;
BEGIN
  SELECT n.* INTO v_note FROM public.wo_installment_notes n
   WHERE n.note_id = p_note_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOTE_NOT_FOUND: la nota no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28): ver edit_installment_note.
  PERFORM public.assert_wo_society_scope(v_note.wo_id);

  IF NOT (public.is_admin()
          OR (v_note.author_staff_id IS NOT NULL
              AND v_note.author_staff_id = public.get_my_staff_id())) THEN
    RAISE EXCEPTION 'NOTE_FORBIDDEN: solo el autor (o un administrador) puede borrar una nota';
  END IF;

  IF v_note.deleted_at IS NOT NULL THEN
    RETURN v_note;
  END IF;

  UPDATE public.wo_installment_notes
     SET deleted_at = now(), updated_at = now()
   WHERE note_id = p_note_id
  RETURNING * INTO v_note;

  RETURN v_note;
END;
$$;


--
--
-- Name: exchange_rate_on_detail(date); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 6 (decision del operador Q49): al facturar, quien cobra puede escribir el TC a
-- mano o elegir una FECHA en el calendario y traer el TC de ese dia. Esta funcion resuelve lo
-- segundo.
--
-- Usa el valor de COMPRA, igual que latest_exchange_rate(), para que el TC del calendario y el
-- que se autocompleta solo sean la misma magnitud. Si la fecha pedida no tiene registro (fin de
-- semana, feriado, o un dia que el sincronizador no alcanzo) cae al ultimo anterior: un viernes
-- es la cotizacion vigente el sabado. Si no hay ninguno anterior no devuelve filas y la pantalla
-- deja cargar el TC a mano.
--
-- 1028-214: devuelve tambien fecha_vigencia, la fecha de la cotizacion que se uso. Sin ella la
-- pantalla no podia avisar que el TC salio de un dia anterior al elegido, y hacerlo con una
-- segunda consulta duplicaba la peticion. Es la UNICA definicion de la regla: exchange_rate_on
-- delega en ella.
CREATE FUNCTION public.exchange_rate_on_detail(p_date date) RETURNS TABLE(compra numeric, fecha_vigencia date)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT h.compra, h.fecha_vigencia
    FROM public.exchange_rate_history h
   WHERE h.fecha_vigencia <= p_date
   ORDER BY h.fecha_vigencia DESC
   LIMIT 1;
$$;


--
--
-- Name: exchange_rate_on(date); Type: FUNCTION; Schema: public; Owner: -
--

-- Solo el TC de exchange_rate_on_detail, sin la fecha. Devuelve NULL si no hay cotizacion.
CREATE FUNCTION public.exchange_rate_on(p_date date) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT d.compra FROM public.exchange_rate_on_detail(p_date) d;
$$;


--
--
-- Name: client_contacts_visible(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 5: quien puede ver los contactos de un cliente. Es el MISMO corte que las dos
-- policies de SELECT de public.clients ("clients read" y "clients creator read"), dicho de
-- forma explicita en vez de con un EXISTS sobre clients dentro de la policy.
--
-- Por que no el EXISTS, que seria automatico: el Carril B / etapa B3c prohibe que una policy
-- nueva nombre clients o engagements inline, y su suite lo verifica. El motivo es que esa
-- subconsulta se evalua con la RLS del usuario, lo que encadena una policy dentro de otra y
-- vuelve dificil razonar (y costoso) el resultado. La contrapartida es que este corte es una
-- COPIA: si cambian las policies de clients, hay que cambiar esta funcion. Queda dicho aca
-- para que el proximo que las toque lo vea.
--
-- SECURITY DEFINER a proposito: lee created_by_staff_id por encima de la RLS de clients, que
-- es justamente lo que la hace util.
CREATE FUNCTION public.client_contacts_visible(p_client_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT public.has_permission('client.read')
     AND (
       public.permission_scope('client.read') <> 'assigned_clients'
       OR public.is_assigned_to_client(p_client_id)
       OR EXISTS (SELECT 1 FROM public.clients c
                   WHERE c.client_id = p_client_id
                     AND c.created_by_staff_id IS NOT NULL
                     AND c.created_by_staff_id = public.get_my_staff_id())
     )
     -- Contabilidad y Cobranza: contactos de todos los clientes, si tienen ficha (2026-12-16).
     AND (NOT public.is_society_scoped_role() OR p_client_id IN (SELECT public.my_society_client_ids()));
$$;


--
--
-- Name: save_client_contacts(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 5 (issue #352). Reemplaza el juego completo de contactos de un cliente y
-- valida el minimo: al menos un contacto activo de cada tipo (decision del operador Q52).
--
-- El minimo NO puede ser un CHECK de tabla: una restriccion por fila no sabe nada del
-- conjunto, y aunque se pudiera, reemplazar el unico contacto 'cobranza' deja la tabla un
-- instante sin ninguno. Validar sobre el payload, antes de escribir, resuelve las dos cosas.
--
-- Quien puede (decision Q21): el mismo que mantiene al cliente (`client.update`), y ademas el
-- gerente del encargo o un admin cuando lo completa desde el plan de pagos -- ahi es donde se
-- descubre que falta el contacto de finanzas, y mandar a la persona a otra pantalla para
-- volver es la forma mas segura de que no lo cargue nunca.
--
-- Y quien CREO el cliente. El formulario da de alta la ficha y recien despues guarda los
-- contactos (necesita el client_id), pero `client.update` lo tiene solo admin y un cliente
-- recien creado todavia no tiene encargo: sin esta via, un gerente que crea un cliente se
-- encontraba con CONTACT_FORBIDDEN y un cliente a medias cuyo NIT ya no le dejaba reintentar.
-- Es el mismo criterio de client_contacts_visible y de la policy "clients creator read".
--
-- p_contacts: [{contact_id?, contact_type, full_name, email, phone, is_active}]. Un
-- contact_id que ya existe se actualiza; los que no vienen en el payload se DESACTIVAN, no se
-- borran: una nota o una gestion pudo haberlos nombrado.
CREATE FUNCTION public.save_client_contacts(p_client_id uuid, p_contacts jsonb) RETURNS SETOF public.client_contacts
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_rows jsonb;
  v_engagement_manager boolean;
  v_creator boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.client_id = p_client_id) THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.engagements e
     WHERE e.client_id = p_client_id
       AND e.manager_id = public.get_my_staff_id()
  ) INTO v_engagement_manager;

  SELECT public.has_permission('client.create') AND EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.client_id = p_client_id
       AND c.created_by_staff_id IS NOT NULL
       AND c.created_by_staff_id = public.get_my_staff_id()
  ) INTO v_creator;

  IF NOT (public.is_admin() OR public.has_permission('client.update') OR v_engagement_manager OR v_creator) THEN
    RAISE EXCEPTION 'CONTACT_FORBIDDEN: no tiene permiso para editar los contactos de este cliente';
  END IF;

  v_rows := COALESCE(p_contacts, '[]'::jsonb);
  IF jsonb_typeof(v_rows) <> 'array' THEN
    RAISE EXCEPTION 'CONTACT_PAYLOAD_INVALID: se esperaba una lista de contactos';
  END IF;

  -- Minimo uno ACTIVO de cada tipo, con nombre Y CORREO. Se mira el payload, no la tabla: es
  -- el estado al que se quiere llegar.
  --
  -- El correo se exige desde el 2026-10-20 (decision del operador): el cobro se reclama por
  -- correo, asi que un contacto sin correo no sirve para lo unico que tiene que servir. Se
  -- valida aca ademas de en el formulario porque el formulario no es el unico que puede
  -- llamar a esta RPC.
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rows) c
     WHERE c->>'contact_type' = 'general'
       AND COALESCE((c->>'is_active')::boolean, true)
       AND btrim(COALESCE(c->>'full_name', '')) <> ''
       AND btrim(COALESCE(c->>'email', '')) <> ''
  ) THEN
    RAISE EXCEPTION 'CONTACT_GENERAL_REQUIRED: hace falta al menos un contacto del cliente, con nombre y correo';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rows) c
     WHERE c->>'contact_type' = 'cobranza'
       AND COALESCE((c->>'is_active')::boolean, true)
       AND btrim(COALESCE(c->>'full_name', '')) <> ''
       AND btrim(COALESCE(c->>'email', '')) <> ''
  ) THEN
    RAISE EXCEPTION 'CONTACT_COBRANZA_REQUIRED: hace falta al menos un contacto de cobranza (finanzas), con nombre y correo';
  END IF;

  -- Un contact_id que pertenece a OTRO cliente se rechaza ANTES de escribir nada. El
  -- ON CONFLICT ... WHERE de abajo no alcanza: con el predicado en falso Postgres SALTA la fila
  -- sin error, y para entonces el minimo ya se conto con esa fila y el UPDATE ya desactivo los
  -- contactos que no venian -- la RPC terminaba bien dejando al cliente sin contacto general o
  -- de cobranza.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rows) c
      JOIN public.client_contacts t ON t.contact_id = (c->>'contact_id')::uuid
     WHERE c->>'contact_id' IS NOT NULL
       AND t.client_id <> p_client_id
  ) THEN
    RAISE EXCEPTION 'CONTACT_PAYLOAD_INVALID: un contacto de la lista pertenece a otro cliente';
  END IF;

  -- Lo que no viene en el payload se desactiva.
  UPDATE public.client_contacts
     SET is_active = false, updated_at = now()
   WHERE client_id = p_client_id
     AND is_active
     AND contact_id NOT IN (
       SELECT (c->>'contact_id')::uuid FROM jsonb_array_elements(v_rows) c
        WHERE c->>'contact_id' IS NOT NULL
     );

  INSERT INTO public.client_contacts AS t
    (contact_id, client_id, contact_type, full_name, email, phone, is_active)
  SELECT COALESCE((c->>'contact_id')::uuid, gen_random_uuid()),
         p_client_id,
         c->>'contact_type',
         btrim(c->>'full_name'),
         NULLIF(btrim(COALESCE(c->>'email', '')), ''),
         NULLIF(btrim(COALESCE(c->>'phone', '')), ''),
         COALESCE((c->>'is_active')::boolean, true)
    FROM jsonb_array_elements(v_rows) c
   WHERE btrim(COALESCE(c->>'full_name', '')) <> ''
  ON CONFLICT (contact_id) DO UPDATE
     SET contact_type = excluded.contact_type,
         full_name    = excluded.full_name,
         email        = excluded.email,
         phone        = excluded.phone,
         is_active    = excluded.is_active,
         updated_at   = now()
   -- Segunda cerradura: un contact_id de OTRO cliente nunca se adopta (el chequeo de arriba
   -- ya lo rechazo con error).
   WHERE t.client_id = p_client_id;

  RETURN QUERY
  SELECT * FROM public.client_contacts
   WHERE client_id = p_client_id AND is_active
   ORDER BY contact_type, full_name;
END;
$$;



--
--
-- Name: save_client_with_contacts(uuid, boolean, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

-- La ficha del cliente y sus contactos, en UNA transaccion. Antes el formulario hacia dos
-- escrituras: si la de contactos fallaba (un corte, un payload rechazado) quedaba grabada la
-- ficha sin los contactos que ahora son obligatorios, y en un alta el NIT ya tomado impedia
-- reintentar limpio. Aca, si los contactos fallan, la ficha se deshace con ellos.
--
-- SECURITY DEFINER, como toda funcion que nombra clients (Carril B / B3c: una INVOKER quedaria
-- filtrada por la RLS del llamador, y su suite lo prohibe). Por eso repite, explicito, el mismo
-- chequeo que las policies de escritura de clients: client.create para el alta y client.update
-- para editar. Los triggers de clients (created_by_staff_id desde el JWT, normalizacion del
-- nombre) corren igual. Los contactos van por save_client_contacts, que hace su propio
-- chequeo -- el alta deja al que llama como creador, que es lo que ese chequeo acepta.
--
-- El id lo genera el formulario (mismo motivo que useCreateClient: el alta desde el cliente no
-- puede leer la fila que acaba de crear).
--
-- p_client: {client_legal_name, tax_id, industry_id?, address?, is_active?, parent_client_id?,
-- parent_relationship?}. En la edicion, una clave ausente deja el valor como esta (igual que el
-- UPDATE parcial de antes); null lo limpia.
--
-- 1116-237: el cliente relacionado (parent_client_id + parent_relationship) se edita desde la
-- ficha. La RPC solo lo persiste: el par incompleto, la autorreferencia, fideicomiso+sucursal_de
-- y los ciclos los rechaza trg_clients_parent_graph, que cubre tambien el UPDATE directo.
--
-- Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §6): sin client.update, la edicion se permite al
-- creador de un cliente Rechazado, que corrige y reenvia. p_client trae expected_rejected_at (dato de control, no
-- columna): si no coincide con el rechazo vigente, CLIENT_REJECTION_CHANGED. En esa rama se ignora is_active; al
-- final se borra el rechazo y el cliente vuelve a Pendiente (notify_client_events avisa de nuevo a quienes activan).
-- Con client.update (admin) todo sigue como antes y no se reenvia.
-- short_name (docs/plan-nombre-corto-cliente.md): sin espacios en los bordes; vacío = NULL; clave ausente = se conserva.
CREATE FUNCTION public.save_client_with_contacts(
  p_client_id uuid,
  p_is_new boolean,
  p_client jsonb,
  p_contacts jsonb
) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_count    integer;
  v_client   record;
  v_resubmit boolean := false;
  v_expected timestamptz;
BEGIN
  -- p_is_new NULL se rechaza ANTES de todo: con NULL, `p_is_new AND ...` y `NOT p_is_new AND
  -- ...` dan NULL los dos, ningun chequeo de permiso corria y se caia en la rama de edicion.
  IF p_client_id IS NULL OR p_is_new IS NULL OR p_client IS NULL OR jsonb_typeof(p_client) <> 'object' THEN
    RAISE EXCEPTION 'CLIENT_PAYLOAD_INVALID: faltan los datos del cliente';
  END IF;

  -- Las mismas reglas que "clients write insert" / "clients write update". IS TRUE / IS FALSE
  -- y no el booleano a secas: un chequeo de permiso no puede depender de que nadie mande NULL.
  IF p_is_new IS TRUE AND NOT public.has_permission('client.create') THEN
    RAISE EXCEPTION 'CLIENT_FORBIDDEN: no tiene permiso para crear clientes';
  END IF;
  IF p_is_new IS FALSE AND NOT COALESCE(public.has_permission('client.update'), false) THEN
    -- Corrección del creador de un cliente Rechazado, con la fila bloqueada.
    SELECT c.is_active, c.created_by_staff_id, c.rejected_at INTO v_client
      FROM public.clients c WHERE c.client_id = p_client_id FOR UPDATE;
    -- El creador que reenvía (manda expected_rejected_at) un cliente que ya no está Rechazado (lo activaron
    -- o lo reenvió en otra pestaña) recibe CHANGED y no FORBIDDEN: así la ficha se refresca.
    IF COALESCE(FOUND AND v_client.created_by_staff_id IS NOT NULL
                AND v_client.created_by_staff_id = public.get_my_staff_id()
                AND p_client ? 'expected_rejected_at'
                AND NOT (v_client.is_active IS FALSE AND v_client.rejected_at IS NOT NULL), false) THEN
      RAISE EXCEPTION 'CLIENT_REJECTION_CHANGED: el rechazo del cliente cambio; recargue la ficha';
    END IF;
    IF NOT COALESCE(FOUND AND v_client.is_active IS FALSE AND v_client.rejected_at IS NOT NULL
                    AND v_client.created_by_staff_id IS NOT NULL
                    AND v_client.created_by_staff_id = public.get_my_staff_id(), false) THEN
      RAISE EXCEPTION 'CLIENT_FORBIDDEN: no tiene permiso para editar este cliente';
    END IF;
    BEGIN
      v_expected := NULLIF(p_client->>'expected_rejected_at', '')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_expected := NULL;
    END;
    IF v_expected IS NULL OR v_expected IS DISTINCT FROM v_client.rejected_at THEN
      RAISE EXCEPTION 'CLIENT_REJECTION_CHANGED: el rechazo del cliente cambio; recargue la ficha';
    END IF;
    v_resubmit := true;
  END IF;

  IF p_is_new THEN
    INSERT INTO public.clients (client_id, client_legal_name, tax_id, industry_id, address, is_active,
                                parent_client_id, parent_relationship, short_name)
    VALUES (
      p_client_id,
      p_client->>'client_legal_name',
      p_client->>'tax_id',
      NULLIF(p_client->>'industry_id', '')::uuid,
      NULLIF(p_client->>'address', ''),
      COALESCE((p_client->>'is_active')::boolean, true),
      NULLIF(p_client->>'parent_client_id', '')::uuid,
      NULLIF(p_client->>'parent_relationship', ''),
      NULLIF(btrim(p_client->>'short_name'), '')
    );
  ELSE
    UPDATE public.clients c
       SET client_legal_name = CASE WHEN p_client ? 'client_legal_name' THEN p_client->>'client_legal_name' ELSE c.client_legal_name END,
           tax_id            = CASE WHEN p_client ? 'tax_id' THEN p_client->>'tax_id' ELSE c.tax_id END,
           industry_id       = CASE WHEN p_client ? 'industry_id' THEN NULLIF(p_client->>'industry_id', '')::uuid ELSE c.industry_id END,
           address           = CASE WHEN p_client ? 'address' THEN NULLIF(p_client->>'address', '') ELSE c.address END,
           -- En el reenvío del creador is_active no se toca (activar es de quien revisa).
           is_active         = CASE WHEN p_client ? 'is_active' AND NOT v_resubmit THEN (p_client->>'is_active')::boolean ELSE c.is_active END,
           -- 1116-237: el par viaja junto; cada clave ausente conserva su valor (los datos de ETL no se pisan).
           parent_client_id    = CASE WHEN p_client ? 'parent_client_id' THEN NULLIF(p_client->>'parent_client_id', '')::uuid ELSE c.parent_client_id END,
           parent_relationship = CASE WHEN p_client ? 'parent_relationship' THEN NULLIF(p_client->>'parent_relationship', '') ELSE c.parent_relationship END,
           short_name          = CASE WHEN p_client ? 'short_name' THEN NULLIF(btrim(p_client->>'short_name'), '') ELSE c.short_name END
     WHERE c.client_id = p_client_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
      RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
    END IF;
  END IF;

  PERFORM public.save_client_contacts(p_client_id, p_contacts);

  -- Reenvío: con la ficha y los contactos ya guardados, el cliente vuelve a Pendiente.
  IF v_resubmit THEN
    PERFORM set_config('app.client_rejection', 'on', true);
    UPDATE public.clients
       SET rejected_at = NULL, rejected_by_staff_id = NULL, rejection_reason = NULL
     WHERE client_id = p_client_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    PERFORM set_config('app.client_rejection', 'off', true);
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
    END IF;
  END IF;
END;
$$;


--
--
-- Name: enforce_client_activation(); Type: FUNCTION; Schema: public; Owner: -
--

-- 1028-211: solo Cobranzas, el Gerente de Contabilidad y admin (client.activate) deciden si un cliente esta activo,
-- y queda registrado quien y cuando lo activo o desactivo por ultima vez (activated_*/deactivated_*).
-- Un alta de quien no tiene el permiso nace INACTIVA (sin error: la ficha se guarda, pendiente de activacion), y
-- cambiar is_active sin el permiso se rechaza. Cubre las dos vias de escritura: save_client_with_contacts y el
-- INSERT directo de useCreateClient. El sistema sin sesion (carga ETL, scripts del dueno) queda fuera: carga el
-- estado historico tal cual.
CREATE FUNCTION public.enforce_client_activation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- 1. Permiso: solo con una petición de la API y sin client.activate.
  IF auth.uid() IS NOT NULL AND NOT public.has_permission('client.activate') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.is_active := false;
    ELSIF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'CLIENT_ACTIVATION_FORBIDDEN: solo Cobranzas, Contabilidad o un administrador pueden activar o desactivar un cliente'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- 1b. Desactivar es solo de admin (decisión del operador, 2026-11-06): Cobranzas y el Gerente de Contabilidad
  -- activan, no desactivan. Admin por role_key (current_role_key), no por el enum legacy de is_admin().
  IF TG_OP = 'UPDATE' AND auth.uid() IS NOT NULL
     AND OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE
     AND public.current_role_key() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'CLIENT_DEACTIVATION_FORBIDDEN: solo un administrador puede desactivar un cliente'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Trazabilidad: quién y cuándo, siempre desde la sesión (NULL si es el sistema). Las cuatro columnas no se
  -- escriben a mano: en un UPDATE sin cambio de estado se conservan; en un alta solo cuenta si nace activa.
  IF TG_OP = 'INSERT' THEN
    NEW.activated_at            := CASE WHEN NEW.is_active IS TRUE THEN now() END;
    NEW.activated_by_staff_id   := CASE WHEN NEW.is_active IS TRUE THEN public.get_my_staff_id() END;
    NEW.deactivated_at          := NULL;
    NEW.deactivated_by_staff_id := NULL;
  ELSE
    NEW.activated_at            := OLD.activated_at;
    NEW.activated_by_staff_id   := OLD.activated_by_staff_id;
    NEW.deactivated_at          := OLD.deactivated_at;
    NEW.deactivated_by_staff_id := OLD.deactivated_by_staff_id;
    IF NEW.is_active IS TRUE AND OLD.is_active IS NOT TRUE THEN
      NEW.activated_at          := now();
      NEW.activated_by_staff_id := public.get_my_staff_id();
    ELSIF NEW.is_active IS NOT TRUE AND OLD.is_active IS TRUE THEN
      NEW.deactivated_at          := now();
      NEW.deactivated_by_staff_id := public.get_my_staff_id();
    END IF;
  END IF;

  -- 3. Rechazo (docs/plan-rechazo-cliente-consolidado.md §4.4). Las tres columnas solo las escriben reject_client y el
  -- reenvío de save_client_with_contacts, con la bandera local app.client_rejection (que no autoriza: esas RPC validan
  -- antes). Un alta nace sin rechazo; activar lo borra siempre. Cualquier otro UPDATE conserva los valores, salvo el
  -- ON DELETE SET NULL de la FK de quien rechazó: si su fila de staff ya no existe, el autor queda NULL.
  IF TG_OP = 'INSERT' THEN
    NEW.rejected_at          := NULL;
    NEW.rejected_by_staff_id := NULL;
    NEW.rejection_reason     := NULL;
  ELSIF NEW.is_active IS TRUE AND OLD.is_active IS NOT TRUE THEN
    NEW.rejected_at          := NULL;
    NEW.rejected_by_staff_id := NULL;
    NEW.rejection_reason     := NULL;
  ELSIF COALESCE(current_setting('app.client_rejection', true) = 'on', false) IS FALSE THEN
    NEW.rejected_at      := OLD.rejected_at;
    NEW.rejection_reason := OLD.rejection_reason;
    IF NOT (NEW.rejected_by_staff_id IS NULL AND OLD.rejected_by_staff_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public.staff s WHERE s.staff_id = OLD.rejected_by_staff_id)) THEN
      NEW.rejected_by_staff_id := OLD.rejected_by_staff_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: client_name_key(text); Type: FUNCTION; Schema: public; Owner: -
--

-- Clientes sin repetir (decisión del operador, 2026-12-16; revierte "NIT y razón social repetibles" de 1028-211 solo
-- para lo que se guarda desde la app). Clave de comparación de la razón social: sin mayúsculas, tildes, espacios ni
-- puntuación, así "CREDIFONDO ... INVERSION S.A." y "Credifondo ... Inversión SA" son la misma.
CREATE FUNCTION public.client_name_key(p_name text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT regexp_replace(
           translate(lower(p_name), 'áéíóúàèìòùäëïöüâêîôûñçÁÉÍÓÚÀÈÌÒÙÄËÏÖÜÂÊÎÔÛÑÇ',
                                    'aeiouaeiouaeiouaeiouncaeiouaeiouaeiouaeiounc'),
           '[^[:alnum:]]', '', 'g')
$$;


--
--
-- Name: enforce_client_unique_identity(); Type: FUNCTION; Schema: public; Owner: -
--

-- NIT y razón social únicos en toda la firma, con códigos estables que la app traduce:
--   CLIENT_NIT_DUPLICATE   otro cliente ya tiene ese NIT (99001 = "sin NIT", se puede repetir)
--   CLIENT_NAME_DUPLICATE  otro cliente ya tiene esa razón social
-- El DETAIL lleva la razón social del cliente existente: ese nombre ya lo ve todo el personal en clients_directory.
--
-- Es trigger y no índice único: la carga ETL trajo NIT compartidos a propósito (proyectos, sucursales) y el índice no
-- se podría crear. Solo actúa al dar de alta o cuando el dato CAMBIA, así una ficha migrada que ya comparte NIT se
-- sigue pudiendo editar. El sistema sin sesión (ETL, scripts del dueño) queda fuera. El advisory lock serializa las
-- altas: sin él, dos simultáneas con el mismo NIT pasarían sin verse.
--
-- SECURITY DEFINER: compara contra todos los clientes, también los que la RLS le oculta a quien guarda.
CREATE FUNCTION public.enforce_client_unique_identity() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tax_id   text := btrim(NEW.tax_id);
  v_name_key text := public.client_name_key(NEW.client_legal_name);
  v_existing text;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('clients.unique_identity'));

  IF v_tax_id <> '99001' AND (TG_OP = 'INSERT' OR v_tax_id IS DISTINCT FROM btrim(OLD.tax_id)) THEN
    SELECT c.client_legal_name INTO v_existing
      FROM public.clients c
     WHERE btrim(c.tax_id) = v_tax_id AND c.client_id <> NEW.client_id
     ORDER BY c.created_at, c.client_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'CLIENT_NIT_DUPLICATE: ya existe un cliente con ese NIT'
        USING ERRCODE = '23505', DETAIL = v_existing;
    END IF;
  END IF;

  IF v_name_key <> '' AND (TG_OP = 'INSERT' OR v_name_key IS DISTINCT FROM public.client_name_key(OLD.client_legal_name)) THEN
    SELECT c.client_legal_name INTO v_existing
      FROM public.clients c
     WHERE public.client_name_key(c.client_legal_name) = v_name_key AND c.client_id <> NEW.client_id
     ORDER BY c.created_at, c.client_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'CLIENT_NAME_DUPLICATE: ya existe un cliente con esa razon social'
        USING ERRCODE = '23505', DETAIL = v_existing;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: enforce_client_parent_graph(); Type: FUNCTION; Schema: public; Owner: -
--

-- 1116-237: el cliente relacionado se edita desde la ficha, y los CHECK de cero_03 solo cubren
-- dominio, par y autorreferencia directa: un ciclo A -> B -> A pasaba. Este trigger rechaza, con
-- codigos estables que la app traduce:
--   CLIENT_RELATION_INVALID  par incompleto, tipo fuera de dominio o fideicomiso + sucursal_de
--   CLIENT_RELATION_SELF     el cliente apunta a si mismo
--   CLIENT_RELATION_CYCLE    el padre propuesto desciende del propio cliente (cualquier largo)
-- Decisiones del operador (2026-11-24): un solo padre, cadenas de varios niveles permitidas,
-- solo se bloquean ciclos; no se exige coherencia entre client_type y la relacion.
--
-- Es trigger y no validacion de la RPC porque la policy "clients write update" deja hacer
-- UPDATE directo a quien tiene client.update. Solo actua cuando el par cambia: no revalida
-- datos ya cargados. El advisory lock serializa los cambios de grafo, para que dos UPDATE
-- cruzados concurrentes (A->B y B->A) no pasen cada uno sin ver al otro. El UNION (no UNION ALL)
-- del recorrido termina aunque ya existiera un ciclo en otra parte del grafo.
--
-- SECURITY DEFINER: recorre los ancestros por encima de la RLS de clients (Carril B / B3c).
CREATE FUNCTION public.enforce_client_parent_graph() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_cycle boolean;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.parent_client_id IS NOT DISTINCT FROM OLD.parent_client_id
     AND NEW.parent_relationship IS NOT DISTINCT FROM OLD.parent_relationship THEN
    RETURN NEW;
  END IF;
  IF NEW.parent_client_id IS NULL AND NEW.parent_relationship IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_client_id IS NULL OR NEW.parent_relationship IS NULL
     OR NEW.parent_relationship NOT IN ('proyecto_de', 'sucursal_de', 'administrado_por') THEN
    RAISE EXCEPTION 'CLIENT_RELATION_INVALID: el cliente relacionado y el tipo de relacion van juntos'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.parent_client_id = NEW.client_id THEN
    RAISE EXCEPTION 'CLIENT_RELATION_SELF: un cliente no puede relacionarse consigo mismo'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.client_type = 'fideicomiso' AND NEW.parent_relationship = 'sucursal_de' THEN
    RAISE EXCEPTION 'CLIENT_RELATION_INVALID: un fideicomiso no puede ser sucursal de otro cliente'
      USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('clients.parent_graph'));

  WITH RECURSIVE ancestors(id) AS (
    SELECT NEW.parent_client_id
    UNION
    SELECT c.parent_client_id
      FROM public.clients c
      JOIN ancestors a ON c.client_id = a.id
     WHERE c.parent_client_id IS NOT NULL
  )
  SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = NEW.client_id) INTO v_cycle;

  IF v_cycle THEN
    RAISE EXCEPTION 'CLIENT_RELATION_CYCLE: la relacion formaria un ciclo entre clientes'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;


--
--
-- Name: enforce_engagement_client_active(); Type: FUNCTION; Schema: public; Owner: -
--

-- 1028-211: un encargo solo se crea sobre un cliente ACTIVO, y un encargo existente solo puede pasar a un cliente
-- activo. Editar otro campo de un encargo cuyo cliente se inactivo despues sigue permitido. Aplica tambien a admin
-- (activa primero y despues crea). El sistema sin sesion (carga ETL de encargos historicos) queda fuera.
CREATE FUNCTION public.enforce_engagement_client_active() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.client_id IS NOT DISTINCT FROM OLD.client_id THEN
    RETURN NEW;
  END IF;

  IF NEW.client_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.client_id = NEW.client_id AND c.is_active IS TRUE) THEN
    RAISE EXCEPTION 'ENGAGEMENT_CLIENT_INACTIVE: el cliente esta pendiente de activacion o inactivo; Cobranzas o Contabilidad deben activarlo antes de crear el encargo';
  END IF;
  RETURN NEW;
END;
$$;


--
--
-- Name: set_client_active(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

-- 1028-211: activar o desactivar un cliente sin abrir client.update (que daria edicion de toda la ficha). Exige
-- client.activate; desactivar, ademas, ser admin (Cobranzas y Contabilidad solo activan). Cobranzas y Contabilidad sobre cualquier cliente de la
-- firma (2026-12-16); sin ficha de personal responde como si el cliente no existiera.
CREATE FUNCTION public.set_client_active(p_client_id uuid, p_active boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF p_client_id IS NULL OR p_active IS NULL THEN
    RAISE EXCEPTION 'CLIENT_PAYLOAD_INVALID: faltan el cliente o el estado';
  END IF;
  IF NOT public.has_permission('client.activate') THEN
    RAISE EXCEPTION 'CLIENT_ACTIVATION_FORBIDDEN: solo Cobranzas, Contabilidad o un administrador pueden activar o desactivar un cliente'
      USING ERRCODE = '42501';
  END IF;
  IF p_active IS FALSE AND public.current_role_key() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'CLIENT_DEACTIVATION_FORBIDDEN: solo un administrador puede desactivar un cliente'
      USING ERRCODE = '42501';
  END IF;
  IF public.is_society_scoped_role()
     AND p_client_id NOT IN (SELECT public.my_society_client_ids()) THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;

  UPDATE public.clients SET is_active = p_active WHERE client_id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;
END;
$$;


--
--
-- Name: reject_client(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Rechazar un cliente Pendiente con motivo (docs/plan-rechazo-cliente-consolidado.md §5). Lo hacen quienes activan
-- (client.activate: admin en toda la firma, Gerente de Contabilidad y Analista de Cobranzas, sobre cualquier cliente), y solo
-- sobre un Pendiente: is_active false, sin desactivacion y sin rechazo vigente. No toca is_active: no es desactivar.
-- Retira los avisos client.pending_activation del cliente y sus correos aun pending (un correo ya en sending puede
-- llegar, misma regla que delete_client). El aviso client.rejected al creador lo emite notify_client_events.
CREATE FUNCTION public.reject_client(p_client_id uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_reason text := btrim(p_reason);
  v_client record;
  v_count  integer;
BEGIN
  IF p_client_id IS NULL THEN
    RAISE EXCEPTION 'CLIENT_PAYLOAD_INVALID: falta el cliente';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'CLIENT_REJECTION_REASON_REQUIRED: el motivo del rechazo es obligatorio';
  END IF;
  IF length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'CLIENT_REJECTION_REASON_TOO_LONG: el motivo no puede pasar de 1000 caracteres';
  END IF;
  IF auth.uid() IS NULL OR NOT COALESCE(public.has_permission('client.activate'), false) THEN
    RAISE EXCEPTION 'CLIENT_ACTIVATION_FORBIDDEN: solo Cobranzas, Contabilidad o un administrador pueden activar o desactivar un cliente'
      USING ERRCODE = '42501';
  END IF;

  SELECT c.is_active, c.deactivated_at, c.rejected_at INTO v_client
    FROM public.clients c WHERE c.client_id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;
  IF public.is_society_scoped_role()
     AND p_client_id NOT IN (SELECT public.my_society_client_ids()) THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;
  IF NOT COALESCE(v_client.is_active IS FALSE AND v_client.deactivated_at IS NULL AND v_client.rejected_at IS NULL, false) THEN
    RAISE EXCEPTION 'CLIENT_NOT_PENDING: solo se puede rechazar un cliente pendiente de activacion';
  END IF;

  PERFORM set_config('app.client_rejection', 'on', true);
  UPDATE public.clients
     SET rejected_at = now(), rejected_by_staff_id = public.get_my_staff_id(), rejection_reason = v_reason
   WHERE client_id = p_client_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('app.client_rejection', 'off', true);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;

  DELETE FROM public.notification_emails
   WHERE type_key = 'client.pending_activation'
     AND entity_id = p_client_id::text
     AND status = 'pending';
  DELETE FROM public.notifications
   WHERE type_key = 'client.pending_activation'
     AND entity_id = p_client_id::text;
END;
$$;


--
--
-- Name: client_deletion_engagements(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md §3.2): clasifica cada encargo del cliente para la
-- eliminacion en cascada, que solo hace un admin. Se borran con el cliente los encargos en borrador (sin OT o con la OT
-- en Draft, sin override), cancelados (6) y rechazados (8), siempre que no tengan historial: horas (time_entries,
-- timer_entries, timesheet_line_approvals, timesheet_reversal_requests), fondos (fund_request_work_orders,
-- fund_request_expenses) o cobranza (cuota fuera de Pending o fila de reembolso de gastos, las mismas que
-- wo_payment_installments_guard_delete no deja borrar). Cualquier otro encargo bloquea ('blocked', motivo 'state').
-- El estado sale de effective_engagement_state(), el espejo SQL de src/lib/engagementStatus.ts.
-- Ve TODOS los encargos (SECURITY DEFINER): uno oculto por RLS tambien cuenta. Sin autorizacion propia: solo la llaman
-- client_deletion_check() y client_deletion_preview(); no se expone a authenticated.
CREATE FUNCTION public.client_deletion_engagements(p_client_id uuid)
    RETURNS TABLE(engagement_id uuid, engagement_code text, engagement_name text, class text, reason text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH e AS (
    SELECT en.engagement_id AS eid, en.engagement_code::text AS code, en.engagement_name::text AS name,
           en.engagement_state_override AS ovr, en.work_order_required AS wo_req,
           w.wo_id, w.approval_status::text AS appr,
           public.effective_engagement_state(en.engagement_state_override, en.work_order_required, w.wo_id,
                                             w.approval_status::text, w.risk_status, w.approved_at,
                                             en.funcion, en.partner_approval_status) AS st
      FROM public.engagements en
      LEFT JOIN public.work_orders w ON w.engagement_id = en.engagement_id
     WHERE en.client_id = p_client_id
  ), c AS (
    SELECT e.*,
           CASE
             WHEN e.st = 6 THEN 'cancelled'
             WHEN e.st = 8 THEN 'rejected'
             WHEN e.st = 1 AND e.ovr IS NULL AND e.wo_req AND (e.wo_id IS NULL OR e.appr = 'Draft') THEN 'draft'
           END AS cls,
           CASE
             WHEN EXISTS (SELECT 1 FROM public.time_entries t WHERE t.engagement_id = e.eid)
               OR EXISTS (SELECT 1 FROM public.timer_entries t WHERE t.engagement_id = e.eid)
               OR EXISTS (SELECT 1 FROM public.timesheet_line_approvals t WHERE t.engagement_id = e.eid)
               OR EXISTS (SELECT 1 FROM public.timesheet_reversal_requests t WHERE t.engagement_id = e.eid) THEN 'hours'
             WHEN e.wo_id IS NOT NULL
              AND (EXISTS (SELECT 1 FROM public.fund_request_work_orders f WHERE f.wo_id = e.wo_id)
                   OR EXISTS (SELECT 1 FROM public.fund_request_expenses f WHERE f.wo_id = e.wo_id)) THEN 'funds'
             WHEN e.wo_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM public.wo_payment_installments i
                           WHERE i.wo_id = e.wo_id
                             AND (i.status <> 'Pending' OR i.installment_type = 'expense_reimbursement')) THEN 'collections'
           END AS history
      FROM e
  )
  SELECT c.eid, c.code, c.name,
         CASE WHEN c.cls IS NULL OR c.history IS NOT NULL THEN 'blocked' ELSE c.cls END,
         CASE WHEN c.cls IS NULL THEN 'state' ELSE c.history END
    FROM c
   ORDER BY c.code NULLS LAST, c.name;
END;
$$;


--
--
-- Name: client_deletion_check(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar clientes (plan §3.1 y §4.4): el veredicto unico que comparten client_deletion_preview() y delete_client().
-- Devuelve NULL si el usuario de la sesion puede eliminar el cliente, o el codigo que lo impide:
--   CLIENT_DELETE_FORBIDDEN          sin sesion, sin rol, sin correo, o fuera de la matriz (admin siempre; el creador
--                                    solo con el cliente Inactivo, es decir desactivado por un admin, no Pendiente)
--   CLIENT_NOT_FOUND                 no existe, o un rol con alcance por sociedad no lo tiene en su sociedad
--   CLIENT_HAS_ENGAGEMENTS           el creador no elimina un cliente con encargos, de ningun tipo
--   CLIENT_HAS_CHILDREN              otro cliente lo tiene como padre
--   CLIENT_HAS_BLOCKING_ENGAGEMENTS  el admin tiene encargos que no puede borrar en cascada
-- La identidad sale de la sesion (auth.uid(), current_role_key(), get_my_staff_id()); cada condicion niega tambien
-- cuando algo es NULL. No bloquea filas: delete_client() las bloquea y vuelve a llamarla.
CREATE FUNCTION public.client_deletion_check(p_client_id uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_role   text := public.current_role_key();
  v_me     uuid := public.get_my_staff_id();
  v_email  text;
  v_client public.clients%ROWTYPE;
  v_admin  boolean;
BEGIN
  IF p_client_id IS NULL THEN
    RETURN 'CLIENT_PAYLOAD_INVALID';
  END IF;
  IF auth.uid() IS NULL OR v_role IS NULL THEN
    RETURN 'CLIENT_DELETE_FORBIDDEN';
  END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  IF v_email IS NULL OR btrim(v_email) = '' THEN
    RETURN 'CLIENT_DELETE_FORBIDDEN';
  END IF;

  SELECT * INTO v_client FROM public.clients c WHERE c.client_id = p_client_id;
  IF NOT FOUND THEN
    RETURN 'CLIENT_NOT_FOUND';
  END IF;
  IF public.is_society_scoped_role()
     AND p_client_id NOT IN (SELECT public.my_society_client_ids()) THEN
    RETURN 'CLIENT_NOT_FOUND';
  END IF;

  v_admin := v_role = 'admin';
  IF NOT v_admin THEN
    IF NOT COALESCE(v_me IS NOT NULL
                    AND v_client.created_by_staff_id = v_me
                    AND v_client.is_active IS FALSE
                    AND (v_client.deactivated_at IS NOT NULL OR v_client.rejected_at IS NOT NULL), false) THEN
      RETURN 'CLIENT_DELETE_FORBIDDEN';
    END IF;
    IF EXISTS (SELECT 1 FROM public.engagements e WHERE e.client_id = p_client_id) THEN
      RETURN 'CLIENT_HAS_ENGAGEMENTS';
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM public.clients c WHERE c.parent_client_id = p_client_id) THEN
    RETURN 'CLIENT_HAS_CHILDREN';
  END IF;

  IF v_admin AND EXISTS (SELECT 1 FROM public.client_deletion_engagements(p_client_id) d WHERE d.class = 'blocked') THEN
    RETURN 'CLIENT_HAS_BLOCKING_ENGAGEMENTS';
  END IF;

  RETURN NULL;
END;
$$;


--
--
-- Name: client_deletion_preview(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar clientes (plan §4.3): lo que la ficha necesita antes de ofrecer el boton. Solo informa; delete_client()
-- vuelve a validar todo con las filas bloqueadas. La lista de encargos solo se devuelve a quien paso la matriz de
-- permisos (el admin): al resto no se le revelan encargos que quiza no puede ver.
--   { "can_delete": bool, "reason": codigo de client_deletion_check() o null,
--     "engagements": [{ engagement_id, engagement_code, engagement_name, class, reason }] }
CREATE FUNCTION public.client_deletion_preview(p_client_id uuid) RETURNS jsonb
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
             'engagement_name', d.engagement_name, 'class', d.class, 'reason', d.reason)), '[]'::jsonb)
      INTO v_list
      FROM public.client_deletion_engagements(p_client_id) d;
  END IF;

  RETURN jsonb_build_object('can_delete', v_code IS NULL, 'reason', v_code, 'engagements', v_list);
END;
$$;


--
--
-- Name: delete_client(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar clientes (plan §4.4): el unico camino para borrar un cliente (la politica "clients write delete" es
-- USING (false)). Todo en la transaccion de la llamada: si algo falla no se borra nada y no queda registro.
--   1. Veredicto sin bloquear (rechazo rapido); luego bloquea el cliente, sus encargos y sus OT y lo repite: asi una
--      activacion, una aprobacion de OT o un alta de encargo, hijo, horas o fondos concurrentes quedan serializados
--      (sus FK toman KEY SHARE sobre la fila bloqueada).
--   2. Registro en client_deletions con el correo de quien elimina (un admin sin fila en staff tambien puede).
--   3. Borra los avisos client.pending_activation del cliente y sus correos aun pending; un correo ya en sending puede
--      llegar (decision A del plan §8).
--   4. DELETE del cliente: contactos y encargos caen por CASCADE. Las FK NO ACTION (horas, fondos) y el guard de cuotas
--      siguen como ultima defensa.
-- p_expected_engagement_ids: los encargos que la confirmacion le mostro a quien elimina (de client_deletion_preview).
-- Con las filas ya bloqueadas se compara con los que de verdad caerian en cascada; si alguien agrego o quito un encargo
-- desde que se abrio la confirmacion, CLIENT_DELETION_CHANGED y no se borra nada (review de Greptile: sin esto un
-- borrador creado despues de la vista previa se borraba sin que el admin lo viera). Vacio = "no vi ninguno".
-- Devuelve el client_id borrado. Una segunda llamada responde CLIENT_NOT_FOUND.
CREATE FUNCTION public.delete_client(p_client_id uuid, p_expected_engagement_ids uuid[]) RETURNS uuid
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
BEGIN
  IF v_code IS NULL AND p_expected_engagement_ids IS NULL THEN
    v_code := 'CLIENT_PAYLOAD_INVALID';
  END IF;
  IF v_code IS NULL THEN
    SELECT * INTO v_client FROM public.clients c WHERE c.client_id = p_client_id FOR UPDATE;
    PERFORM 1 FROM public.engagements e WHERE e.client_id = p_client_id FOR UPDATE;
    PERFORM 1 FROM public.work_orders w
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
     WHERE e.client_id = p_client_id
       FOR UPDATE OF w;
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

  DELETE FROM public.clients c WHERE c.client_id = p_client_id RETURNING c.client_id INTO v_deleted;
  IF v_deleted IS DISTINCT FROM p_client_id THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND: el cliente no existe';
  END IF;

  RETURN v_deleted;
END;
$$;


--
--
-- Name: work_order_deletion_check(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar OT (plan §3.1, §3.2 y §4.3): el veredicto unico que comparten work_order_deletion_preview() y
-- delete_work_order(). Devuelve NULL si el usuario de la sesion puede eliminar la OT, o el codigo que lo impide:
--   WO_PAYLOAD_INVALID    sin OT
--   WO_DELETE_FORBIDDEN   sin sesion, sin rol, sin correo, o fuera de la matriz: admin siempre; si no, solo encargo de
--                         Cliente (funcion 1) y work_order.update con alcance firm/department, o assigned_engagements
--                         siendo el gerente del encargo. El Socio, Riesgos, el equipo y TH no eliminan.
--   WO_NOT_FOUND          la OT (o su encargo) no existe
--   WO_DELETE_STATE       no esta en Draft ni Rejected, o tiene una firma vigente (Socio, Riesgos o emergencia, aunque
--                         sea solo la primera). Retirar de Aprobacion vuelve a Draft sin limpiar firmas: por eso las
--                         firmas bloquean tambien en Draft.
--   WO_ENGAGEMENT_CLOSED  encargo Cancelado (6) o Finalizado (7), tambien para el admin
--   WO_HAS_FUNDS          la OT esta en una solicitud de fondos (OT o gasto), en cualquier estado
--   WO_HAS_COLLECTIONS    una cuota no esta en Pending o es la fila de gastos facturados
-- Cada condicion niega tambien cuando algo es NULL. No bloquea filas: delete_work_order() las bloquea y la repite.
CREATE FUNCTION public.work_order_deletion_check(p_wo_id uuid) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_role  text := public.current_role_key();
  v_me    uuid := public.get_my_staff_id();
  v_email text;
  v_scope text;
  v_wo    public.work_orders%ROWTYPE;
  v_eng   public.engagements%ROWTYPE;
BEGIN
  IF p_wo_id IS NULL THEN
    RETURN 'WO_PAYLOAD_INVALID';
  END IF;
  IF auth.uid() IS NULL OR v_role IS NULL THEN
    RETURN 'WO_DELETE_FORBIDDEN';
  END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  IF v_email IS NULL OR btrim(v_email) = '' THEN
    RETURN 'WO_DELETE_FORBIDDEN';
  END IF;

  SELECT * INTO v_wo FROM public.work_orders w WHERE w.wo_id = p_wo_id;
  IF NOT FOUND THEN
    RETURN 'WO_NOT_FOUND';
  END IF;
  SELECT * INTO v_eng FROM public.engagements e WHERE e.engagement_id = v_wo.engagement_id;
  IF NOT FOUND THEN
    RETURN 'WO_NOT_FOUND';
  END IF;

  IF v_role <> 'admin' THEN
    IF COALESCE(v_eng.funcion, 1) <> 1 THEN
      RETURN 'WO_DELETE_FORBIDDEN';
    END IF;
    v_scope := public.permission_scope('work_order.update');
    IF NOT COALESCE(public.has_permission('work_order.update')
                    AND (v_scope IN ('firm', 'department')
                         OR (v_scope = 'assigned_engagements' AND v_me IS NOT NULL AND v_eng.manager_id = v_me)),
                    false) THEN
      RETURN 'WO_DELETE_FORBIDDEN';
    END IF;
  END IF;

  IF NOT COALESCE(v_wo.approval_status IN ('Draft', 'Rejected')
                  AND v_wo.approved_at IS NULL
                  AND v_wo.risk_status IN ('Pending', 'Rejected')
                  AND v_wo.risk_approved_at IS NULL
                  AND v_wo.emergency_review_at IS NULL
                  AND v_wo.emergency_partner_at IS NULL, false) THEN
    RETURN 'WO_DELETE_STATE';
  END IF;

  IF v_eng.engagement_state_override IN (6, 7) THEN
    RETURN 'WO_ENGAGEMENT_CLOSED';
  END IF;

  IF EXISTS (SELECT 1 FROM public.fund_request_work_orders f WHERE f.wo_id = p_wo_id)
     OR EXISTS (SELECT 1 FROM public.fund_request_expenses x WHERE x.wo_id = p_wo_id) THEN
    RETURN 'WO_HAS_FUNDS';
  END IF;

  IF EXISTS (SELECT 1 FROM public.wo_payment_installments i
              WHERE i.wo_id = p_wo_id
                AND (i.status IS DISTINCT FROM 'Pending' OR i.installment_type IS DISTINCT FROM 'fee')) THEN
    RETURN 'WO_HAS_COLLECTIONS';
  END IF;

  RETURN NULL;
END;
$$;


--
--
-- Name: work_order_deletion_content(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar OT (plan §4.2): resumen versionado de lo que se borra con la OT. Es el snapshot de work_order_deletions y el
-- summary de la vista previa. Horas = horas presupuestadas (las registradas cuelgan del encargo y se conservan); importes
-- en la moneda de la OT. approval guarda firmas y notas para no perder la razon de un rechazo. Sin autorizacion propia.
CREATE FUNCTION public.work_order_deletion_content(p_wo_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'v', 1,
    'engagement_id', e.engagement_id,
    'engagement_code', e.engagement_code,
    'engagement_name', e.engagement_name,
    'currency', w.currency,
    'approval_status', w.approval_status,
    'risk_status', w.risk_status,
    'budget_lines', (SELECT jsonb_build_object('count', count(*), 'budgeted_hours', COALESCE(sum(b.budgeted_hours), 0))
                       FROM public.wo_budget_lines b WHERE b.wo_id = w.wo_id),
    'expense_budget', (SELECT jsonb_build_object('count', count(*), 'amount', COALESCE(sum(x.budgeted_amount), 0))
                         FROM public.wo_expense_budget x WHERE x.wo_id = w.wo_id),
    'staffing_requirements', (SELECT count(*) FROM public.wo_staffing_requirements r WHERE r.wo_id = w.wo_id),
    'payment_plan', jsonb_build_object(
        'exists', EXISTS (SELECT 1 FROM public.wo_payment_plan p WHERE p.wo_id = w.wo_id),
        'exchange_rate', (SELECT p.exchange_rate FROM public.wo_payment_plan p WHERE p.wo_id = w.wo_id
                           ORDER BY p.created_at LIMIT 1),
        'installments', (SELECT count(*) FROM public.wo_payment_installments i WHERE i.wo_id = w.wo_id),
        'amount', (SELECT COALESCE(sum(i.amount), 0) FROM public.wo_payment_installments i WHERE i.wo_id = w.wo_id)),
    'installment_notes', (SELECT count(*) FROM public.wo_installment_notes n
                           WHERE n.wo_id = w.wo_id AND n.deleted_at IS NULL),
    'worksheets_unlinked', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'version', a.version,
                                                                         'status', a.status)
                                                      ORDER BY a.version DESC), '[]'::jsonb)
                              FROM public.activity_worksheets a WHERE a.wo_id = w.wo_id),
    'approval', jsonb_build_object(
        'approved_at', w.approved_at,
        'risk_approved_at', w.risk_approved_at,
        'emergency_review_at', w.emergency_review_at,
        'emergency_partner_at', w.emergency_partner_at,
        'notes', w.notes,
        'risk_notes', w.risk_notes))
    FROM public.work_orders w
    JOIN public.engagements e ON e.engagement_id = w.engagement_id
   WHERE w.wo_id = p_wo_id;
$$;


--
--
-- Name: work_order_deletion_revision(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar OT (plan §4.3 y §4.5): huella del contenido que se borraria. La vista previa la entrega y delete_work_order()
-- la exige: si la OT o algo que cuelga de ella cambio desde la confirmacion (una linea, un importe, una cuota, una nota,
-- una matriz enlazada), la huella difiere y no se borra nada. Usa el contenido completo de cada fila en orden fijo, no
-- conteos ni updated_at. Sin autorizacion propia.
CREATE FUNCTION public.work_order_deletion_revision(p_wo_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT md5(jsonb_build_object(
    'wo', (SELECT to_jsonb(w) FROM public.work_orders w WHERE w.wo_id = p_wo_id),
    'budget_lines', (SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.wo_line_id), '[]'::jsonb)
                       FROM public.wo_budget_lines b WHERE b.wo_id = p_wo_id),
    'expense_budget', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.wo_exp_id), '[]'::jsonb)
                         FROM public.wo_expense_budget x WHERE x.wo_id = p_wo_id),
    'staffing', (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id), '[]'::jsonb)
                   FROM public.wo_staffing_requirements r WHERE r.wo_id = p_wo_id),
    'staffing_skills', (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.id), '[]'::jsonb)
                          FROM public.wo_staffing_requirement_skills s
                          JOIN public.wo_staffing_requirements r ON r.id = s.requirement_id
                         WHERE r.wo_id = p_wo_id),
    'plan', (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.plan_id), '[]'::jsonb)
               FROM public.wo_payment_plan p WHERE p.wo_id = p_wo_id),
    'installments', (SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.installment_id), '[]'::jsonb)
                       FROM public.wo_payment_installments i WHERE i.wo_id = p_wo_id),
    'installment_expenses', (SELECT COALESCE(jsonb_agg(to_jsonb(ie) ORDER BY ie.installment_id, ie.fre_id), '[]'::jsonb)
                               FROM public.wo_installment_expenses ie
                               JOIN public.wo_payment_installments i ON i.installment_id = ie.installment_id
                              WHERE i.wo_id = p_wo_id),
    'adjustments', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.adjustment_id), '[]'::jsonb)
                      FROM public.wo_installment_adjustments a WHERE a.wo_id = p_wo_id),
    'events', (SELECT COALESCE(jsonb_agg(to_jsonb(ev) ORDER BY ev.event_id), '[]'::jsonb)
                 FROM public.wo_installment_events ev WHERE ev.wo_id = p_wo_id),
    'notes', (SELECT COALESCE(jsonb_agg(to_jsonb(n) ORDER BY n.note_id), '[]'::jsonb)
                FROM public.wo_installment_notes n WHERE n.wo_id = p_wo_id),
    'note_versions', (SELECT COALESCE(jsonb_agg(to_jsonb(nv) ORDER BY nv.version_id), '[]'::jsonb)
                        FROM public.wo_installment_note_versions nv
                        JOIN public.wo_installment_notes n ON n.note_id = nv.note_id
                       WHERE n.wo_id = p_wo_id),
    'worksheets', (SELECT COALESCE(jsonb_agg(a.id ORDER BY a.id), '[]'::jsonb)
                     FROM public.activity_worksheets a WHERE a.wo_id = p_wo_id)
  )::text);
$$;


--
--
-- Name: work_order_deletion_preview(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar OT (plan §4.4): lo que la ficha necesita antes de ofrecer el boton. Solo informa; delete_work_order() vuelve a
-- validar todo con las filas bloqueadas. A quien no puede eliminar por identidad o alcance (FORBIDDEN, NOT_FOUND) no se
-- le devuelve ni el resumen ni la huella. En los demas bloqueos devuelve el resumen para explicar el motivo.
--   { "can_delete": bool, "reason": codigo de work_order_deletion_check() o null,
--     "summary": work_order_deletion_content() o null, "revision": huella o null }
CREATE FUNCTION public.work_order_deletion_preview(p_wo_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_code text := public.work_order_deletion_check(p_wo_id);
BEGIN
  IF v_code IN ('WO_PAYLOAD_INVALID', 'WO_DELETE_FORBIDDEN', 'WO_NOT_FOUND') THEN
    RETURN jsonb_build_object('can_delete', false, 'reason', v_code, 'summary', NULL, 'revision', NULL);
  END IF;

  RETURN jsonb_build_object(
    'can_delete', v_code IS NULL,
    'reason', v_code,
    'summary', public.work_order_deletion_content(p_wo_id),
    'revision', CASE WHEN v_code IS NULL THEN public.work_order_deletion_revision(p_wo_id) END);
END;
$$;


--
--
-- Name: delete_work_order(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar OT (plan §4.5): el unico camino para borrar una OT desde la API (la politica RESTRICTIVE
-- "work_orders no direct delete" cierra el DELETE directo). Todo en la transaccion de la llamada: si algo falla no se
-- borra nada, no se limpian avisos y no queda registro.
--   1. Veredicto sin bloquear (rechazo rapido) y motivo (1 a 500 caracteres tras btrim).
--   2. Bloqueos en orden fijo: encargo (FOR NO KEY UPDATE: serializa cambios de override sin frenar altas de horas),
--      OT (FOR UPDATE: serializa envio, aprobaciones y altas de fondos, cuyas FK toman KEY SHARE), cada fila hija que
--      entra en la huella (presupuesto, gastos, staffing, plan, cuotas y lo que cuelga de ellas) y matrices enlazadas. Mismo sentido que delete_client (encargo -> OT) y sync_worksheet_to_wo_budget (OT -> matriz).
--   3. Repite el veredicto y compara la huella con p_expected_revision (WO_DELETION_CHANGED si difiere).
--   4. Registro en work_order_deletions, limpieza de avisos y correos pending de la OT, y DELETE: lo que cuelga de la OT
--      cae por CASCADE; las matrices quedan con wo_id NULL (SET NULL). Las FK de fondos y el guard de cuotas siguen como
--      ultima defensa.
-- Devuelve el wo_id borrado. Una segunda llamada responde WO_NOT_FOUND.
CREATE FUNCTION public.delete_work_order(p_wo_id uuid, p_reason text, p_expected_revision text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_reason  text := btrim(p_reason);
  v_code    text;
  v_wo      public.work_orders%ROWTYPE;
  v_eng     public.engagements%ROWTYPE;
  v_me      uuid := public.get_my_staff_id();
  v_email   text;
  v_deleted uuid;
BEGIN
  IF p_wo_id IS NULL OR p_expected_revision IS NULL THEN
    v_code := 'WO_PAYLOAD_INVALID';
  ELSE
    v_code := public.work_order_deletion_check(p_wo_id);
  END IF;

  IF v_code IS NULL AND (v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 500) THEN
    v_code := 'WO_REASON_INVALID';
  END IF;

  IF v_code IS NULL THEN
    PERFORM 1 FROM public.engagements e
      JOIN public.work_orders w ON w.engagement_id = e.engagement_id
     WHERE w.wo_id = p_wo_id
       FOR NO KEY UPDATE OF e;
    PERFORM 1 FROM public.work_orders w WHERE w.wo_id = p_wo_id FOR UPDATE;
    -- Todo lo que entra en la huella: el bloqueo de la OT frena altas (sus FK toman KEY SHARE), pero no los UPDATE o
    -- DELETE de filas hijas que no tocan la FK. Sin estos bloqueos, un cambio confirmado despues de leer la huella
    -- caeria por CASCADE sin WO_DELETION_CHANGED. Bloquear la fila padre de cada nivel frena tambien las altas del nivel
    -- siguiente (habilidades, gastos de cuota, versiones de nota).
    PERFORM 1 FROM public.wo_budget_lines b WHERE b.wo_id = p_wo_id ORDER BY b.wo_line_id FOR UPDATE;
    PERFORM 1 FROM public.wo_expense_budget x WHERE x.wo_id = p_wo_id ORDER BY x.wo_exp_id FOR UPDATE;
    PERFORM 1 FROM public.wo_staffing_requirements r WHERE r.wo_id = p_wo_id ORDER BY r.id FOR UPDATE;
    PERFORM 1 FROM public.wo_staffing_requirement_skills s
      JOIN public.wo_staffing_requirements r ON r.id = s.requirement_id
     WHERE r.wo_id = p_wo_id ORDER BY s.id FOR UPDATE OF s;
    PERFORM 1 FROM public.wo_payment_plan p WHERE p.wo_id = p_wo_id ORDER BY p.plan_id FOR UPDATE;
    PERFORM 1 FROM public.wo_payment_installments i WHERE i.wo_id = p_wo_id ORDER BY i.installment_id FOR UPDATE;
    PERFORM 1 FROM public.wo_installment_expenses ie
      JOIN public.wo_payment_installments i ON i.installment_id = ie.installment_id
     WHERE i.wo_id = p_wo_id ORDER BY ie.installment_id, ie.fre_id FOR UPDATE OF ie;
    PERFORM 1 FROM public.wo_installment_adjustments a WHERE a.wo_id = p_wo_id ORDER BY a.adjustment_id FOR UPDATE;
    PERFORM 1 FROM public.wo_installment_events ev WHERE ev.wo_id = p_wo_id ORDER BY ev.event_id FOR UPDATE;
    PERFORM 1 FROM public.wo_installment_notes n WHERE n.wo_id = p_wo_id ORDER BY n.note_id FOR UPDATE;
    PERFORM 1 FROM public.wo_installment_note_versions nv
      JOIN public.wo_installment_notes n ON n.note_id = nv.note_id
     WHERE n.wo_id = p_wo_id ORDER BY nv.version_id FOR UPDATE OF nv;
    PERFORM 1 FROM public.activity_worksheets a WHERE a.wo_id = p_wo_id ORDER BY a.id FOR UPDATE;
    v_code := public.work_order_deletion_check(p_wo_id);
  END IF;

  IF v_code IS NOT NULL THEN
    RAISE EXCEPTION '%', v_code || ': ' || CASE v_code
        WHEN 'WO_PAYLOAD_INVALID'   THEN 'faltan la OT o la huella de la confirmacion'
        WHEN 'WO_REASON_INVALID'    THEN 'el motivo es obligatorio (1 a 500 caracteres)'
        WHEN 'WO_DELETE_FORBIDDEN'  THEN 'no tiene permiso para eliminar esta OT'
        WHEN 'WO_NOT_FOUND'         THEN 'la OT no existe'
        WHEN 'WO_DELETE_STATE'      THEN 'solo se elimina una OT en borrador o rechazada sin aprobaciones ni firmas vigentes'
        WHEN 'WO_ENGAGEMENT_CLOSED' THEN 'el encargo esta cancelado o finalizado'
        WHEN 'WO_HAS_FUNDS'         THEN 'la OT esta en una solicitud de fondos'
        WHEN 'WO_HAS_COLLECTIONS'   THEN 'la OT tiene cuotas facturadas o gastos facturados'
        ELSE 'no se puede eliminar la OT' END
      USING ERRCODE = CASE WHEN v_code = 'WO_DELETE_FORBIDDEN' THEN '42501' ELSE 'P0001' END;
  END IF;

  IF public.work_order_deletion_revision(p_wo_id) IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'WO_DELETION_CHANGED: la OT cambio desde la confirmacion; revise el resumen y confirme de nuevo';
  END IF;

  SELECT * INTO v_wo FROM public.work_orders w WHERE w.wo_id = p_wo_id;
  SELECT * INTO v_eng FROM public.engagements e WHERE e.engagement_id = v_wo.engagement_id;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();

  INSERT INTO public.work_order_deletions (wo_id, engagement_id, engagement_code, engagement_name, approval_status,
                                           risk_status, currency, wo_created_at, snapshot, reason,
                                           deleted_by_auth_user_id, deleted_by_email, deleted_by_staff_id,
                                           deleted_by_name)
  VALUES (v_wo.wo_id, v_wo.engagement_id, v_eng.engagement_code, v_eng.engagement_name, v_wo.approval_status,
          v_wo.risk_status, v_wo.currency, v_wo.created_at, public.work_order_deletion_content(p_wo_id), v_reason,
          auth.uid(), v_email, v_me,
          (SELECT NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), '')
             FROM public.staff s WHERE s.staff_id = v_me));

  -- Avisos de la OT (aprobacion, reenvio, emergencia y cuotas usan entity_id = wo_id). Los correos pending se borran por
  -- entity_id porque pueden no tener notification_id (ON DELETE SET NULL). Un correo ya en sending puede llegar.
  DELETE FROM public.notification_emails
   WHERE entity_id = p_wo_id::text
     AND status = 'pending';
  DELETE FROM public.notifications
   WHERE entity_id = p_wo_id::text;

  DELETE FROM public.work_orders w WHERE w.wo_id = p_wo_id RETURNING w.wo_id INTO v_deleted;
  IF v_deleted IS DISTINCT FROM p_wo_id THEN
    RAISE EXCEPTION 'WO_NOT_FOUND: la OT no existe';
  END IF;

  RETURN v_deleted;
END;
$$;


--
--
-- Name: create_work_order_from_worksheet(uuid, text, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

-- Eliminar OT, entrega 2 (docs/plan-eliminar-ot-consolidado.md §8): crear la OT desde la matriz en una sola
-- transaccion. Antes el navegador hacia el INSERT y luego sync_worksheet_to_wo_budget en dos llamadas; si la segunda
-- fallaba, quedaba una OT vacia y sin enlace que bloqueaba crear otra (work_orders_engagement_id_key).
-- SECURITY INVOKER a proposito: el INSERT pasa por las mismas politicas de alta de siempre (wo_create_by_permission,
-- administrativas) y la sincronizacion por su propia autorizacion; si cualquiera falla, no queda nada.
-- El encargo sale de la matriz (el navegador no lo envia). La matriz no puede estar archivada ni enlazada a otra OT.
CREATE FUNCTION public.create_work_order_from_worksheet(p_worksheet_id uuid, p_currency text, p_season_mode text,
                                                        p_tax_rate numeric) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_ws public.activity_worksheets%ROWTYPE;
  v_wo uuid;
BEGIN
  -- Sin rol de sesion (sin usuario) no se crea: sync_worksheet_to_wo_budget dejaria pasar una llamada sin sesion.
  IF public.current_role_key() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF p_worksheet_id IS NULL
     OR p_currency IS NULL OR p_currency NOT IN ('USD', 'BOB')
     OR p_season_mode IS NULL OR p_season_mode NOT IN ('High', 'Low')
     OR p_tax_rate IS NULL OR p_tax_rate < 0 OR p_tax_rate >= 1 THEN
    RAISE EXCEPTION 'WO_CREATE_PAYLOAD_INVALID: faltan o no son validos la matriz, la moneda, la temporada o el impuesto';
  END IF;

  SELECT * INTO v_ws FROM public.activity_worksheets a WHERE a.id = p_worksheet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORKSHEET_NOT_FOUND: la matriz no existe o no esta disponible';
  END IF;
  IF v_ws.status = 'archived' THEN
    RAISE EXCEPTION 'WORKSHEET_ARCHIVED: la matriz esta archivada';
  END IF;
  IF v_ws.wo_id IS NOT NULL THEN
    RAISE EXCEPTION 'WORKSHEET_ALREADY_LINKED: la matriz ya esta enlazada a una OT';
  END IF;

  INSERT INTO public.work_orders (engagement_id, currency, season_mode, tax_rate, adjustment_amount, approval_status)
  VALUES (v_ws.engagement_id, p_currency, p_season_mode, p_tax_rate, 0, 'Draft')
  RETURNING wo_id INTO v_wo;

  PERFORM public.sync_worksheet_to_wo_budget(p_worksheet_id, v_wo);

  -- El UPDATE de la sincronizacion deja la matriz bloqueada hasta el COMMIT; se vuelve a leer para que un archivado o
  -- un enlace confirmado despues de la primera lectura no pasen. Sin bloquear antes: con SECURITY INVOKER, FOR UPDATE
  -- exige la politica de UPDATE de la matriz, que no tiene todo el que puede crear la OT.
  SELECT * INTO v_ws FROM public.activity_worksheets a WHERE a.id = p_worksheet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORKSHEET_NOT_FOUND: la matriz no existe o no esta disponible';
  END IF;
  IF v_ws.status = 'archived' THEN
    RAISE EXCEPTION 'WORKSHEET_ARCHIVED: la matriz esta archivada';
  END IF;
  IF v_ws.wo_id IS DISTINCT FROM v_wo THEN
    RAISE EXCEPTION 'WORKSHEET_ALREADY_LINKED: la matriz ya esta enlazada a una OT';
  END IF;

  RETURN v_wo;
END;
$$;


--
--
-- Name: client_has_required_contacts(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 5: true cuando el cliente tiene los dos contactos que el plan de pagos
-- necesita. Lo usa la pantalla para avisar antes de enviar el plan, y queda disponible para
-- cualquier otro flujo que los exija.
CREATE FUNCTION public.client_has_required_contacts(p_client_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.client_contacts
                  WHERE client_id = p_client_id AND is_active AND contact_type = 'general')
     AND EXISTS (SELECT 1 FROM public.client_contacts
                  WHERE client_id = p_client_id AND is_active AND contact_type = 'cobranza');
$$;


--
--
-- Name: get_wo_client_contacts(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 5 (decision del operador Q57): Contabilidad ve los contactos DENTRO del plan
-- de pagos, sin abrir la ficha del cliente. Hace falta esta RPC y no basta con la RLS de
-- client_contacts porque `accounting_manager` NO tiene `client.read` (asi quedo en el Carril B
-- / etapa B3p: "Contabilidad solo necesita el nombre del cliente"), y darselo le abriria la
-- ficha entera, que es justo lo que la decision descarta.
--
-- El corte de quien puede verlos es el mismo conjunto que participa del hilo de notas de esa
-- OT (wo_notes_participant): gerente y socio del encargo, los dos roles de cobranza y admin.
-- Es deliberado que sea la misma funcion -- son las mismas personas que trabajan ese plan.
CREATE FUNCTION public.get_wo_client_contacts(p_wo_id uuid) RETURNS SETOF public.client_contacts
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.wo_notes_participant(p_wo_id) THEN
    RAISE EXCEPTION 'CONTACT_FORBIDDEN: no tiene acceso al plan de pagos de esta orden de trabajo';
  END IF;

  RETURN QUERY
  SELECT cc.*
    FROM public.client_contacts cc
    JOIN public.engagements e ON e.client_id = cc.client_id
    JOIN public.work_orders w ON w.engagement_id = e.engagement_id
   WHERE w.wo_id = p_wo_id AND cc.is_active
   ORDER BY cc.contact_type, cc.full_name;
END;
$$;


--
--
-- Name: wo_billable_expenses(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 7 (decision del operador Q37): que gastos de una OT se le pueden facturar
-- todavia al cliente. Son los que CONCLUYERON todo el proceso -- `revisado_asistente`, el
-- mismo corte que `spent` en fund_work_order_expense_summary -- y que no entraron ya en otra
-- fila de reembolso.
--
-- La penalidad IVA del 13% no se descuenta: es un castigo al empleado por una factura mal
-- emitida, no un menor costo para el cliente (Q43).
--
-- Es SECURITY DEFINER porque lee fund_request_expenses, cuya RLS no le da acceso a Cobranzas.
-- Por eso mismo verifica el rol adentro: sin ese chequeo, cualquier usuario con sesion le
-- pasaba el id de cualquier OT y se llevaba los gastos aprobados, saltando la RLS. Es la
-- regla de todo el modulo -- una funcion definer no confia en sus parametros.
CREATE FUNCTION public.wo_billable_expenses(p_wo_id uuid) RETURNS TABLE (fre_id uuid, amount numeric)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'EXPENSE_ROW_FORBIDDEN: solo contabilidad (o un administrador) puede ver los gastos por facturar';
  END IF;
  -- Alcance por sociedad (2026-10-28): el id de una OT de otra sociedad no devuelve sus gastos.
  PERFORM public.assert_wo_society_scope(p_wo_id);

  RETURN QUERY
  SELECT e.fre_id, e.amount
    FROM public.fund_request_expenses e
   WHERE e.wo_id = p_wo_id
     AND e.status = 'revisado_asistente'
     AND NOT EXISTS (SELECT 1 FROM public.wo_installment_expenses x WHERE x.fre_id = e.fre_id)
   ORDER BY e.fre_id;
END;
$$;


--
--
-- Name: create_expense_reimbursement_row(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 7 — el boton "Facturar gastos ejecutados" de Contabilidad (decision Q39).
-- Crea UNA fila nueva con los gastos aprobados que todavia no se facturaron. Puede llamarse
-- varias veces en el tiempo: cada una toma solo los gastos nuevos, y el UNIQUE de
-- wo_installment_expenses garantiza que ninguno entre dos veces aunque dos personas pulsen el
-- boton a la vez.
--
-- Crea el encabezado del plan si no existe, y funciona con la OT ya APROBADA: ahi esta el
-- punto. El guard del plan (20260908150000) bloquea crear un plan con la OT aprobada, y el de
-- cuotas bloquea insertar cuotas nuevas -- las dos reglas son correctas para el plan de
-- honorarios, que es un contrato cerrado antes de aprobar. Los gastos ejecutados aparecen
-- DESPUES, por definicion, asi que esta RPC es la excepcion explicita: corre como SECURITY
-- DEFINER y marca la fila como 'expense_reimbursement' para que los guards la distingan.
--
-- p_payment_due_date: el vencimiento acordado, que calcula la pantalla. Los dias de pago del
-- plan son HABILES (computePaymentDate salta fines de semana y feriados nacionales), y el
-- calendario de feriados vive en el cliente, igual que para invoice_installment: sumar los dias
-- aca como corridos dejaba la fila de gastos venciendo un domingo mientras las cuotas de
-- honorarios del mismo plan vencian el martes. Se valida con la misma ventana que
-- invoice_installment. NULL (otro llamador que no lo sabe) cae a dias corridos.
CREATE FUNCTION public.create_expense_reimbursement_row(p_wo_id uuid, p_payment_due_date date DEFAULT NULL) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_plan_id uuid;
  v_payment_days integer;
  v_number integer;
  v_total numeric;
  v_tax_rate numeric;
  v_billed numeric;
  v_row public.wo_payment_installments;
  v_today date := public.fund_today();
  v_approval text;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'EXPENSE_ROW_FORBIDDEN: solo contabilidad (o un administrador) puede facturar los gastos ejecutados';
  END IF;

  -- Se bloquea la OT para que dos llamadas simultaneas no creen dos filas con los mismos
  -- gastos. El UNIQUE de wo_installment_expenses es la red final; esto evita llegar a ella.
  SELECT tax_rate, approval_status INTO v_tax_rate, v_approval
    FROM public.work_orders WHERE wo_id = p_wo_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORK_ORDER_NOT_FOUND: la orden de trabajo no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_wo_society_scope(p_wo_id);
  -- Solo una OT APROBADA factura gastos ejecutados. La pantalla ya lo exige, pero una pestana
  -- vieja (la OT se devolvio a borrador despues) o una llamada directa a la RPC se lo saltaban.
  -- Se mira con la fila bloqueada, para que nadie la cambie entre el chequeo y el alta.
  IF v_approval IS DISTINCT FROM 'Approved' THEN
    RAISE EXCEPTION 'EXPENSE_ROW_INVALID: solo una orden de trabajo aprobada puede facturar gastos ejecutados';
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_total FROM public.wo_billable_expenses(p_wo_id);
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'EXPENSE_ROW_EMPTY: no hay gastos aprobados pendientes de facturar en esta orden de trabajo';
  END IF;

  SELECT plan_id, payment_days INTO v_plan_id, v_payment_days
  FROM public.wo_payment_plan WHERE wo_id = p_wo_id;

  IF v_plan_id IS NULL THEN
    -- La marca que deja pasar el guard de wo_payment_plan (20260908150000). Es local a esta
    -- transaccion, lleva el wo_id y el guard ademas exige el rol, asi que no abre la creacion
    -- del plan a nadie mas ni a otra OT. Se apaga enseguida.
    PERFORM set_config('app.expense_billing_wo', p_wo_id::text, true);
    INSERT INTO public.wo_payment_plan (wo_id, payment_days)
    VALUES (p_wo_id, 30)
    RETURNING plan_id, payment_days INTO v_plan_id, v_payment_days;
    PERFORM set_config('app.expense_billing_wo', '', true);
  END IF;

  IF p_payment_due_date IS NOT NULL
     AND (p_payment_due_date < v_today
          OR p_payment_due_date > v_today + (COALESCE(v_payment_days, 30) * 2 + 14)) THEN
    RAISE EXCEPTION 'INSTALLMENT_DUE_DATE_INVALID: el vencimiento no corresponde a la fecha de facturacion mas los dias de pago del plan';
  END IF;

  SELECT COALESCE(MAX(installment_number), 0) + 1 INTO v_number
  FROM public.wo_payment_installments WHERE plan_id = v_plan_id;

  -- Anexo A, respuesta del operador (2026-10-20): se factura SUBIENDO el monto para cubrir el
  -- IVA. Con el monto a secas, la firma se quedaba con el 87% de lo que gasto -- una perdida
  -- del 13% en cada rendicion, escondida dentro de la factura. Subiendolo, la firma recupera
  -- exactamente lo gastado y el cliente, inscrito en el padron, recupera ese IVA como credito
  -- fiscal: su costo real sigue siendo el neto.
  --
  -- Es la misma formula que ya usan los honorarios (feeWithTax), y `tax_rate` sale de la OT, no
  -- de un 0.13 escrito aca: si alguna vez cambia la alicuota, cambia en un solo lugar.
  --
  -- net_amount guarda lo REALMENTE gastado y amount lo que se factura. Los dos se guardan
  -- porque la diferencia entre ambos es justamente lo que hay que poder explicar.
  v_billed := round(v_total / NULLIF(1 - COALESCE(v_tax_rate, 0.16), 0), 2);

  -- percentage = 0 a proposito: esta fila NO participa del reparto del 100% de honorarios.
  -- Nace en BOB, que es la moneda en la que los gastos se rinden
  -- (fund_requests_enforce_bob). Contabilidad puede cambiarsela mientras siga Pendiente, con
  -- la regla de siempre: USDT no se mezcla.
  INSERT INTO public.wo_payment_installments
    (plan_id, wo_id, installment_number, percentage, net_amount, amount,
     installment_type, currency, status, agreed_invoice_date, agreed_payment_date)
  VALUES (v_plan_id, p_wo_id, v_number, 0, v_total, v_billed,
          'expense_reimbursement', 'BOB', 'Pending', v_today,
          COALESCE(p_payment_due_date, v_today + COALESCE(v_payment_days, 30)))
  RETURNING * INTO v_row;

  INSERT INTO public.wo_installment_expenses (installment_id, fre_id, amount)
  SELECT v_row.installment_id, b.fre_id, b.amount FROM public.wo_billable_expenses(p_wo_id) b;

  BEGIN
    PERFORM public.notif_installment_expense_row(v_row, 'created');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'create_expense_reimbursement_row: fallo el aviso para % : %', v_row.installment_id, SQLERRM;
  END;

  RETURN v_row;
END;
$$;


--
--
-- Name: set_expense_reimbursement_amount(uuid, numeric); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 7 (decision Q24): el monto de la fila de gastos lo corrige SOLO Contabilidad
-- -- ni el gerente ni el socio, aunque sean del encargo. Y avisa (Q40), porque cambiar lo que
-- se le va a cobrar al cliente no puede pasar inadvertido para quien lo acordo.
--
-- Solo toca `amount` (lo que se factura). `net_amount` queda como esta: es la suma real de los
-- gastos vinculados y sirve para ver cuanto se aparto el monto facturado de lo gastado.
CREATE FUNCTION public.set_expense_reimbursement_amount(p_installment_id uuid, p_amount numeric) RETURNS public.wo_payment_installments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'EXPENSE_ROW_FORBIDDEN: solo contabilidad (o un administrador) puede corregir el monto de los gastos facturados';
  END IF;

  SELECT i.* INTO v_row FROM public.wo_payment_installments i
   WHERE i.installment_id = p_installment_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_wo_society_scope(v_row.wo_id);
  IF v_row.installment_type <> 'expense_reimbursement' THEN
    RAISE EXCEPTION 'EXPENSE_ROW_INVALID: esta cuota no es una fila de gastos ejecutados';
  END IF;
  IF v_row.status <> 'Pending' THEN
    RAISE EXCEPTION 'INSTALLMENT_LOCKED: la fila ya fue facturada y su monto no se puede corregir';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'EXPENSE_ROW_AMOUNT_INVALID: el monto tiene que ser mayor que cero';
  END IF;

  UPDATE public.wo_payment_installments
     SET amount = p_amount
   WHERE installment_id = p_installment_id
  RETURNING * INTO v_row;

  -- A la bitacora de la cuota, en la misma transaccion: es una correccion de plata y el
  -- historial es el unico rastro ordenado de lo que le paso a la fila.
  INSERT INTO public.wo_installment_events
    (installment_id, wo_id, action, amount, currency, actor_staff_id)
  VALUES (v_row.installment_id, v_row.wo_id, 'reimbursement_amount_changed', v_row.amount,
          v_row.currency, public.get_my_staff_id());

  BEGIN
    PERFORM public.notif_installment_expense_row(v_row, 'amount_changed');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'set_expense_reimbursement_amount: fallo el aviso para % : %', p_installment_id, SQLERRM;
  END;

  RETURN v_row;
END;
$$;


--
--
-- Name: list_collections_installments(text, uuid, integer, uuid, uuid, date, date, text, text, boolean, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 8 (issue #352) — la pantalla de Cobranzas del dia a dia.
--
-- Devuelve TRES cosas en una sola llamada, porque la pantalla las muestra juntas y pedirlas por
-- separado abriria la puerta a que los totales de arriba no cuadren con la lista de abajo:
--   * `rows`        -- la pagina pedida de la pestana pedida;
--   * `total_count` -- cuantas filas tiene esa pestana con esos filtros (paginador);
--   * `totals`      -- los tres totales de la cabecera, POR MONEDA, sobre el universo filtrado
--                      SIN la pestana: la cabecera describe la cartera, no la pestana abierta.
--
-- Las cuatro pestanas salen de la REGLA UNICA de mora (wo_installment_calendar_state), nunca de
-- un criterio propio, y son disjuntas: una cuota facturada y vencida esta en "en_mora" y no en
-- "por_cobrar", asi que nada se cuenta dos veces.
--
-- Nunca se suman montos de monedas distintas: cada total es un objeto {moneda: importe}. Es la
-- misma regla de la Fase 6, y el motivo es el mismo -- un numero que mezcla Bs y USD no
-- significa nada.
--
-- Encargos ADMINISTRATIVOS fuera (decision del operador 2026-10-20). En rigor ya no pueden
-- llegar: enforce_administrative_no_payment_plan (0722-160) le prohibe el plan de pagos a una
-- OT administrativa, asi que no tiene cuotas. El filtro por `funcion` es la segunda cerradura,
-- por una linea, por si una fila heredada de antes de ese trigger se saltó la primera.
CREATE FUNCTION public.list_collections_installments(
  p_tab text DEFAULT 'por_facturar',
  p_society_id uuid DEFAULT NULL,
  p_practica integer DEFAULT NULL,
  p_manager_id uuid DEFAULT NULL,
  p_client_id uuid DEFAULT NULL,
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_currency text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_include_expense_rows boolean DEFAULT true,
  -- 'fecha' (lo que vence primero) o 'ot' (las cuotas de una misma orden juntas). El orden es
  -- del SERVIDOR y no de la pantalla porque la lista viene paginada: agrupar en el cliente
  -- sobre un orden por fecha parte una orden de 12 cuotas entre dos paginas.
  p_order text DEFAULT 'fecha',
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  -- Solicitud de Facturacion (Fase 3): 'enviada' deja solo las cuotas cuya ultima solicitud esta
  -- en manos de Cobranzas, la bandeja de "confirmadas sin facturar". Filtra la pestana, no los
  -- totales de la cabecera (describen la cartera, igual que con la pestana).
  p_billing_request text DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_today date := public.fund_today();
  v_month_start date := date_trunc('month', v_today)::date;
  v_month_end date := (date_trunc('month', v_today) + interval '1 month - 1 day')::date;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_search text := NULLIF(btrim(COALESCE(p_search, '')), '');
  -- Alcance por sociedad (2026-10-28): Gerente de Contabilidad y Analista de Cobranzas solo ven
  -- cuotas de encargos de SU sociedad. p_society_id solo puede restringir mas, nunca ampliar.
  v_soc_scoped boolean := public.is_society_scoped_role();
  v_society uuid := public.my_society_id();
  v_result jsonb;
BEGIN
  -- Misma puerta que el resto de cobranzas (decision Q58): Gerente de Contabilidad y Analista
  -- de Cobranzas, mas admin. El Analista de Contabilidad queda fuera: solo trabaja fondos.
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'COLLECTIONS_FORBIDDEN: esta vista es de contabilidad (o de un administrador)';
  END IF;

  IF p_tab IS NULL OR p_tab NOT IN ('por_facturar', 'por_cobrar', 'en_mora', 'cobradas') THEN
    RAISE EXCEPTION 'COLLECTIONS_TAB_INVALID: pestana desconocida (%)', p_tab;
  END IF;

  IF p_order IS NULL OR p_order NOT IN ('fecha', 'ot') THEN
    RAISE EXCEPTION 'COLLECTIONS_ORDER_INVALID: orden desconocido (%)', p_order;
  END IF;

  IF p_billing_request IS NOT NULL AND p_billing_request <> 'enviada' THEN
    RAISE EXCEPTION 'COLLECTIONS_FILTER_INVALID: filtro de solicitud desconocido (%)', p_billing_request;
  END IF;

  WITH base AS (
    SELECT
      i.installment_id,
      i.installment_number,
      i.installment_type,
      i.amount,
      i.status,
      i.confirmation_status,
      i.agreed_invoice_date,
      i.agreed_payment_date,
      i.current_invoice_date,
      i.collection_invoice_date,
      i.collection_payment_date,
      i.payment_date_actual,
      wo.wo_id,
      e.engagement_id,
      e.engagement_code,
      e.engagement_name,
      e.society_id,
      e.practica,
      e.manager_id,
      c.client_id,
      c.client_legal_name,
      -- ETL fase 1: la columna se llama tax_id; el alias conserva la clave JSON histórica unique_tax_id.
      c.tax_id AS unique_tax_id,
      COALESCE(i.currency, wo.currency) AS row_currency,
      -- La fecha que la pantalla llama "vigente": la reprogramada si la hubo.
      COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS invoice_date_vigente,
      COALESCE(i.collection_payment_date, i.agreed_payment_date) AS due_date_vigente,
      public.wo_installment_calendar_state(
        i.status, i.agreed_invoice_date, i.current_invoice_date,
        i.agreed_payment_date, i.collection_payment_date, v_today
      ) AS calendar_state,
      (i.current_invoice_date IS NOT NULL) AS was_rescheduled,
      -- Cobranzas Fase 9: los descuentos vigentes, en la moneda de la cuota. Lo que el cliente
      -- debe es el monto MAS los ajustes; mostrar el monto a secas seria decir que debe mas de
      -- lo que se le va a cobrar, justo en la pantalla que existe para saber cuanto falta.
      public.installment_adjustments_total(i.installment_id, COALESCE(i.currency, wo.currency)) AS adjustments_total,
      -- La diferencia de cambio va en Bs, asi que en una cuota en otra moneda no se puede
      -- sumar al monto: viaja aparte. Solo existe en cuotas ya cobradas.
      CASE WHEN COALESCE(i.currency, wo.currency) <> 'BOB'
           THEN public.installment_adjustments_total(i.installment_id, 'BOB')
           ELSE 0 END AS exchange_difference_bob,
      m.first_name AS manager_first_name,
      m.last_name AS manager_last_name,
      -- Solicitud de Facturacion: la ULTIMA de la cuota decide el chip de la fila y el filtro.
      i.billing_request_exempt,
      br.request_id AS billing_request_id,
      br.status AS billing_request_status
    FROM public.wo_payment_installments i
    JOIN public.work_orders wo ON wo.wo_id = i.wo_id
    JOIN public.engagements e ON e.engagement_id = wo.engagement_id
    JOIN public.clients c ON c.client_id = e.client_id
    LEFT JOIN public.staff m ON m.staff_id = e.manager_id
    LEFT JOIN LATERAL (
      SELECT r.request_id, r.status
        FROM public.wo_installment_billing_requests r
       WHERE r.installment_id = i.installment_id
       ORDER BY r.version DESC
       LIMIT 1
    ) br ON true
    WHERE wo.approval_status = 'Approved'
      -- Encargos administrativos fuera (ver la nota de arriba).
      AND (e.funcion IS NULL OR e.funcion = 1)
      AND (p_include_expense_rows OR i.installment_type = 'fee')
      AND (p_society_id IS NULL OR e.society_id = p_society_id)
      AND (NOT v_soc_scoped OR e.society_id = v_society)
      AND (p_practica IS NULL OR e.practica = p_practica)
      AND (p_manager_id IS NULL OR e.manager_id = p_manager_id)
      AND (p_client_id IS NULL OR c.client_id = p_client_id)
      AND (p_currency IS NULL OR COALESCE(i.currency, wo.currency) = p_currency)
      AND (v_search IS NULL
           OR c.client_legal_name ILIKE '%' || v_search || '%'
           OR e.engagement_code ILIKE '%' || v_search || '%'
           OR e.engagement_name ILIKE '%' || v_search || '%')
  ),
  dated AS (
    SELECT b.*,
      -- La fecha por la que se filtra y se ordena cambia con la etapa, porque cambia la
      -- pregunta: antes de facturar importa CUANDO hay que facturar; despues, cuando vence.
      CASE WHEN b.status = 'Pending' THEN b.invoice_date_vigente ELSE b.due_date_vigente END AS fecha_relevante,
      CASE WHEN b.calendar_state = 'overdue' AND b.due_date_vigente IS NOT NULL
           THEN GREATEST(v_today - b.due_date_vigente, 0) ELSE 0 END AS days_overdue,
      -- Lo que realmente queda por cobrar. Todos los totales de abajo usan ESTE numero.
      COALESCE(b.amount, 0) + b.adjustments_total AS amount_effective
    FROM base b
  ),
  filtered AS (
    SELECT d.* FROM dated d
    WHERE (p_date_from IS NULL OR d.fecha_relevante >= p_date_from)
      AND (p_date_to IS NULL OR d.fecha_relevante <= p_date_to)
  ),
  -- Las cuatro pestanas, disjuntas por construccion.
  tabbed AS (
    SELECT f.* FROM filtered f
    WHERE CASE p_tab
      WHEN 'por_facturar' THEN f.status = 'Pending'
      WHEN 'por_cobrar'   THEN f.status = 'Invoiced' AND f.calendar_state <> 'overdue'
      WHEN 'en_mora'      THEN f.calendar_state = 'overdue'
      WHEN 'cobradas'     THEN f.status = 'Completed'
    END
      AND (p_billing_request IS NULL OR f.billing_request_status = p_billing_request)
  ),
  -- Por 'ot', las cuotas de una misma orden quedan contiguas y en su orden natural. Por
  -- 'fecha', lo que vence primero va primero, que es como se trabaja el dia a dia.
  ranked AS (
    SELECT t.*,
      (row_number() OVER (ORDER BY
        CASE WHEN p_order = 'ot' THEN t.client_legal_name END,
        CASE WHEN p_order = 'ot' THEN t.engagement_code END,
        CASE WHEN p_order = 'ot' THEN t.wo_id::text END,
        CASE WHEN p_order = 'ot' THEN t.installment_number END,
        t.fecha_relevante NULLS LAST, t.client_legal_name, t.installment_number) - 1) AS rn
    FROM tabbed t
  ),
  -- Que las cuotas de una orden sean contiguas no alcanza: un LIMIT/OFFSET a secas igual corta
  -- la orden que cae en el borde de la pagina, y la pantalla la mostraria como dos grupos
  -- incompletos en dos paginas seguidas. Por 'ot' la pagina se arma por ORDENES: entra entera
  -- cada orden cuya primera cuota cae en la ventana [offset, offset + limit), y la siguiente
  -- pagina salta las cuotas que ya viajaron con ella. Asi una pagina puede traer algunas filas
  -- de mas o de menos que `limit`, pero `total_count` y el paginador siguen contando filas y no
  -- hay fila que aparezca dos veces ni ninguna que se pierda. Mientras ninguna orden tenga mas
  -- cuotas que `limit` (un plan tiene una docena como mucho) ninguna pagina queda vacia.
  grouped_rank AS (
    SELECT r.*,
      CASE WHEN p_order = 'ot' THEN min(r.rn) OVER (PARTITION BY r.wo_id) ELSE r.rn END AS page_anchor
    FROM ranked r
  ),
  page AS (
    SELECT g.* FROM grouped_rank g
    WHERE g.page_anchor >= v_offset AND g.page_anchor < v_offset + v_limit
  ),
  -- Los tres totales de la cabecera, por moneda. Se calculan sobre `filtered`: describen la
  -- cartera que los filtros dejaron a la vista, no la pestana abierta.
  tot_por_facturar AS (
    SELECT f.row_currency, SUM(f.amount_effective) AS total FROM filtered f
     WHERE f.status = 'Pending'
       AND f.invoice_date_vigente BETWEEN v_month_start AND v_month_end
     GROUP BY f.row_currency
  ),
  tot_sin_cobrar AS (
    SELECT f.row_currency, SUM(f.amount_effective) AS total FROM filtered f
     WHERE f.status IN ('Invoiced', 'Overdue')
     GROUP BY f.row_currency
  ),
  tot_en_mora AS (
    SELECT f.row_currency, SUM(f.amount_effective) AS total FROM filtered f
     WHERE f.calendar_state = 'overdue'
     GROUP BY f.row_currency
  )
  SELECT jsonb_build_object(
    'today', v_today,
    'tab', p_tab,
    'order', p_order,
    'limit', v_limit,
    'offset', v_offset,
    'total_count', (SELECT COUNT(*) FROM tabbed),
    -- Lo que el paginador tiene que contar. Por 'fecha' son las filas. Por 'ot' la pagina se
    -- arma por ordenes (ver `page`), asi que la ultima pagina es la de la ultima orden que
    -- EMPIEZA: si esa orden se corre a la pagina anterior, contar filas anunciaba una pagina
    -- final vacia. Con el ancla de la ultima orden + 1, toda pagina anunciada trae filas.
    'page_rows', CASE WHEN p_order = 'ot'
                      THEN COALESCE((SELECT MAX(page_anchor) + 1 FROM grouped_rank), 0)
                      ELSE (SELECT COUNT(*) FROM tabbed) END,
    'totals', jsonb_build_object(
      'por_facturar_mes',     COALESCE((SELECT jsonb_object_agg(row_currency, total) FROM tot_por_facturar), '{}'::jsonb),
      'facturado_sin_cobrar', COALESCE((SELECT jsonb_object_agg(row_currency, total) FROM tot_sin_cobrar), '{}'::jsonb),
      'en_mora',              COALESCE((SELECT jsonb_object_agg(row_currency, total) FROM tot_en_mora), '{}'::jsonb)
    ),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'installment_id',     p.installment_id,
        'installment_number', p.installment_number,
        'installment_type',   p.installment_type,
        'wo_id',              p.wo_id,
        'engagement_id',      p.engagement_id,
        'engagement_code',    p.engagement_code,
        'engagement_name',    p.engagement_name,
        'client_id',          p.client_id,
        'client_legal_name',  p.client_legal_name,
        'unique_tax_id',      p.unique_tax_id,
        'society_id',         p.society_id,
        'practica',           p.practica,
        'manager_id',         p.manager_id,
        'manager_name',       NULLIF(btrim(COALESCE(p.manager_first_name, '') || ' ' || COALESCE(p.manager_last_name, '')), ''),
        'amount',             p.amount,
        -- El contrato y lo que queda por cobrar, por separado: la diferencia entre los dos es
        -- el descuento, y es lo que hay que poder explicar.
        'adjustments_total',  p.adjustments_total,
        'amount_effective',   p.amount_effective,
        'exchange_difference_bob', p.exchange_difference_bob,
        'currency',           p.row_currency,
        'status',             p.status,
        'calendar_state',     p.calendar_state,
        'confirmation_status', p.confirmation_status,
        'agreed_invoice_date', p.agreed_invoice_date,
        'agreed_payment_date', p.agreed_payment_date,
        'invoice_date_vigente', p.invoice_date_vigente,
        'due_date_vigente',   p.due_date_vigente,
        'collection_invoice_date', p.collection_invoice_date,
        'payment_date_actual', p.payment_date_actual,
        'fecha_relevante',    p.fecha_relevante,
        'days_overdue',       p.days_overdue,
        'was_rescheduled',    p.was_rescheduled,
        'billing_request_id',     p.billing_request_id,
        'billing_request_status', p.billing_request_status,
        'billing_request_exempt', p.billing_request_exempt,
        -- Facturar sin solicitud (D9): motivo y quien facturo, para el chip de la fila. Sale de la bitacora:
        -- el paso a Facturada con motivo solo lo escribe invoice_installment_without_request().
        'invoiced_without_request', (
          SELECT jsonb_build_object(
            'reason', ev.reason,
            'by_name', NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
            'at', ev.created_at)
            FROM public.wo_installment_events ev
            LEFT JOIN public.staff s ON s.staff_id = ev.actor_staff_id
           WHERE ev.installment_id = p.installment_id
             AND ev.action = 'status_change' AND ev.from_status = 'Pending' AND ev.to_status = 'Invoiced'
             AND ev.reason IS NOT NULL
           ORDER BY ev.seq DESC
           LIMIT 1
        ),
        -- Si la cuota tiene notas, para el icono de la fila. Las notas en si se leen al abrir
        -- la OT: traerlas todas aca hincharia la respuesta sin que la lista las muestre.
        'has_notes', EXISTS (
          SELECT 1 FROM public.wo_installment_notes n
           WHERE n.installment_id = p.installment_id AND n.deleted_at IS NULL
        ),
        -- El contacto con el que hay que cobrar, a mano en la fila (decision 2026-10-20): el de
        -- cobranza, y si el cliente no tiene, el general. Sin esto habria que abrir la ficha
        -- del cliente para cada llamada.
        'contact', (
          SELECT jsonb_build_object(
            'full_name', cc.full_name, 'email', cc.email, 'phone', cc.phone, 'contact_type', cc.contact_type
          )
          FROM public.client_contacts cc
          WHERE cc.client_id = p.client_id AND cc.is_active
          ORDER BY (cc.contact_type = 'cobranza') DESC, cc.created_at
          LIMIT 1
        )
      ) ORDER BY p.rn)
      FROM page p
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;


--

--
-- Name: collections_report_rows; Type: FUNCTION; Schema: public; Owner: -
--

-- Reporte Excel de Cobranzas (docs/plan-reporte-excel-cobranzas.md). La planilla de Cobranzas
-- junta las cuatro pestanas en un solo archivo, una fila por cuota, con datos del encargo y de la
-- OT que la pantalla no trae (oficina, servicio, corte, gestion, socio, honorarios, TC).
--
-- Mismo universo que list_collections_installments: misma puerta, mismo alcance por sociedad y
-- mismos filtros, sin pestana ni paginacion. Si cambia el WHERE de alla, cambia aca tambien: el
-- reporte tiene que traer exactamente las cuotas que la pantalla muestra con esos filtros.
--
-- Devuelve los datos crudos: montos en la moneda de la cuota y los TC por separado. La conversion
-- a BOB y el armado de columnas se hacen en src/lib/collectionsReport.ts, donde estan probados.
CREATE FUNCTION public.collections_report_rows(
  p_society_id uuid DEFAULT NULL,
  p_practica integer DEFAULT NULL,
  p_manager_id uuid DEFAULT NULL,
  p_client_id uuid DEFAULT NULL,
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_currency text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_include_expense_rows boolean DEFAULT true
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_today date := public.fund_today();
  v_search text := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_soc_scoped boolean := public.is_society_scoped_role();
  v_society uuid := public.my_society_id();
  v_result jsonb;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'COLLECTIONS_FORBIDDEN: esta vista es de contabilidad (o de un administrador)';
  END IF;

  WITH base AS (
    SELECT
      i.installment_id,
      i.installment_number,
      i.installment_type,
      i.percentage,
      i.amount,
      i.status,
      i.collection_invoice_date,
      i.payment_date_actual,
      i.invoice_exchange_rate,
      i.payment_exchange_rate,
      wo.wo_id,
      wo.currency AS wo_currency,
      pl.exchange_rate AS plan_exchange_rate,
      pl.payment_days,
      ws.fee_with_tax_gross_up,
      e.engagement_code,
      e.oficina,
      e.fecha_cierre,
      e.contract_date,
      e.anio_fiscal,
      public.effective_engagement_state(e.engagement_state_override, e.work_order_required, wo.wo_id,
                                        wo.approval_status::text, wo.risk_status, wo.approved_at,
                                        e.funcion, e.partner_approval_status) AS engagement_state,
      sv.name AS service_name,
      c.client_legal_name,
      COALESCE(i.currency, wo.currency) AS row_currency,
      COALESCE(i.current_invoice_date, i.agreed_invoice_date) AS invoice_date_vigente,
      COALESCE(i.collection_payment_date, i.agreed_payment_date) AS due_date_vigente,
      public.wo_installment_calendar_state(
        i.status, i.agreed_invoice_date, i.current_invoice_date,
        i.agreed_payment_date, i.collection_payment_date, v_today
      ) AS calendar_state,
      public.installment_adjustments_total(i.installment_id, COALESCE(i.currency, wo.currency)) AS adjustments_total,
      NULLIF(btrim(COALESCE(m.first_name, '') || ' ' || COALESCE(m.last_name, '')), '') AS manager_name,
      NULLIF(btrim(COALESCE(pt.first_name, '') || ' ' || COALESCE(pt.last_name, '')), '') AS partner_name
    FROM public.wo_payment_installments i
    JOIN public.wo_payment_plan pl ON pl.plan_id = i.plan_id
    JOIN public.work_orders wo ON wo.wo_id = i.wo_id
    JOIN public.engagements e ON e.engagement_id = wo.engagement_id
    JOIN public.clients c ON c.client_id = e.client_id
    LEFT JOIN public.work_order_summary ws ON ws.wo_id = wo.wo_id
    LEFT JOIN public.servicios sv ON sv.taxonomy_id = e.taxonomy_id
    LEFT JOIN public.staff m ON m.staff_id = e.manager_id
    LEFT JOIN public.staff pt ON pt.staff_id = e.partner_id
    WHERE wo.approval_status = 'Approved'
      AND (e.funcion IS NULL OR e.funcion = 1)
      AND (p_include_expense_rows OR i.installment_type = 'fee')
      AND (p_society_id IS NULL OR e.society_id = p_society_id)
      AND (NOT v_soc_scoped OR e.society_id = v_society)
      AND (p_practica IS NULL OR e.practica = p_practica)
      AND (p_manager_id IS NULL OR e.manager_id = p_manager_id)
      AND (p_client_id IS NULL OR c.client_id = p_client_id)
      AND (p_currency IS NULL OR COALESCE(i.currency, wo.currency) = p_currency)
      AND (v_search IS NULL
           OR c.client_legal_name ILIKE '%' || v_search || '%'
           OR e.engagement_code ILIKE '%' || v_search || '%'
           OR e.engagement_name ILIKE '%' || v_search || '%')
  ),
  dated AS (
    SELECT b.*,
      CASE WHEN b.status = 'Pending' THEN b.invoice_date_vigente ELSE b.due_date_vigente END AS fecha_relevante,
      -- La pestana en la que la pantalla muestra la cuota. Mismo orden que las cuatro pestanas
      -- de list_collections_installments, que son disjuntas.
      CASE
        WHEN b.status = 'Pending' THEN 'por_facturar'
        WHEN b.status = 'Completed' THEN 'cobradas'
        WHEN b.calendar_state = 'overdue' THEN 'en_mora'
        ELSE 'por_cobrar'
      END AS tab
    FROM base b
  ),
  filtered AS (
    SELECT d.* FROM dated d
    WHERE (p_date_from IS NULL OR d.fecha_relevante >= p_date_from)
      AND (p_date_to IS NULL OR d.fecha_relevante <= p_date_to)
  )
  SELECT jsonb_build_object(
    'today', v_today,
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'installment_id',          f.installment_id,
        'installment_number',      f.installment_number,
        'installment_type',        f.installment_type,
        'wo_id',                   f.wo_id,
        'engagement_code',         f.engagement_code,
        'engagement_state',        f.engagement_state,
        'oficina',                 f.oficina,
        'service_name',            f.service_name,
        'fecha_cierre',            f.fecha_cierre,
        'contract_date',           f.contract_date,
        'anio_fiscal',             f.anio_fiscal,
        'client_legal_name',       f.client_legal_name,
        'partner_name',            f.partner_name,
        'manager_name',            f.manager_name,
        'wo_currency',             f.wo_currency,
        'payment_days',            f.payment_days,
        'plan_exchange_rate',      f.plan_exchange_rate,
        'fee_with_tax',            f.fee_with_tax_gross_up,
        'percentage',              f.percentage,
        'amount',                  f.amount,
        'adjustments_total',       f.adjustments_total,
        'currency',                f.row_currency,
        'status',                  f.status,
        'tab',                     f.tab,
        'collection_invoice_date', f.collection_invoice_date,
        'invoice_exchange_rate',   f.invoice_exchange_rate,
        'payment_date_actual',     f.payment_date_actual,
        'payment_exchange_rate',   f.payment_exchange_rate
      ) ORDER BY f.client_legal_name, f.engagement_code, f.wo_id::text, f.installment_number)
      FROM filtered f
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

--
-- Name: collections_filter_options(); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 8 — las opciones de los selectores de la pantalla de Cobranzas.
--
-- Va por RPC propia, y no leyendo society/practicas/staff desde el cliente, por dos motivos:
--   * los roles de contabilidad no tienen `client.read` ni `staff.read` (por eso la Fase 5 ya
--     tuvo que traer los contactos por RPC), asi que esas tablas no les responden;
--   * las listas salen de lo que REALMENTE hay para cobrar. Un selector con las 20 sociedades
--     de la firma cuando solo 3 tienen cuotas pendientes hace perder tiempo: se elige una y la
--     tabla queda vacia.
CREATE FUNCTION public.collections_filter_options() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  -- Alcance por sociedad (2026-10-28): mismo universo que list_collections_installments, en
  -- cobrables Y en monedas (que tiene su propia consulta).
  v_soc_scoped boolean := public.is_society_scoped_role();
  v_society uuid := public.my_society_id();
  v_result jsonb;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'COLLECTIONS_FORBIDDEN: esta vista es de contabilidad (o de un administrador)';
  END IF;

  WITH cobrables AS (
    SELECT DISTINCT e.society_id, e.practica, e.manager_id
      FROM public.wo_payment_installments i
      JOIN public.work_orders wo ON wo.wo_id = i.wo_id
      JOIN public.engagements e ON e.engagement_id = wo.engagement_id
     WHERE wo.approval_status = 'Approved'
       AND (e.funcion IS NULL OR e.funcion = 1)
       AND (NOT v_soc_scoped OR e.society_id = v_society)
  )
  SELECT jsonb_build_object(
    'societies', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('society_id', s.society_id, 'name', s.name) ORDER BY s.name)
        FROM public.society s
       WHERE s.society_id IN (SELECT society_id FROM cobrables WHERE society_id IS NOT NULL)
    ), '[]'::jsonb),
    'practicas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('code', p.code, 'name', p.name, 'abbreviation', p.abbreviation) ORDER BY p.code)
        FROM public.practicas p
       WHERE p.code IN (SELECT practica FROM cobrables WHERE practica IS NOT NULL)
    ), '[]'::jsonb),
    'managers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'staff_id', st.staff_id,
               'name', NULLIF(btrim(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')), '')
             ) ORDER BY st.first_name, st.last_name)
        FROM public.staff st
       WHERE st.staff_id IN (SELECT manager_id FROM cobrables WHERE manager_id IS NOT NULL)
    ), '[]'::jsonb),
    'currencies', COALESCE((
      SELECT jsonb_agg(DISTINCT COALESCE(i.currency, wo.currency))
        FROM public.wo_payment_installments i
        JOIN public.work_orders wo ON wo.wo_id = i.wo_id
        JOIN public.engagements e ON e.engagement_id = wo.engagement_id
       WHERE wo.approval_status = 'Approved'
         AND (e.funcion IS NULL OR e.funcion = 1)
         AND (NOT v_soc_scoped OR e.society_id = v_society)
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;


--
--
-- Name: installment_adjustments_total(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 9 — lo que los ajustes vigentes suman o restan a una cuota, EN UNA MONEDA.
--
-- La moneda es un parametro y no un detalle: un descuento va en la moneda de la cuota y una
-- diferencia de cambio va en Bs, asi que sumarlos a ciegas daria un numero que no significa
-- nada. Todo consumidor pide el total de la moneda que va a mostrar.
CREATE FUNCTION public.installment_adjustments_total(p_installment_id uuid, p_currency text) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(SUM(a.amount), 0)
    FROM public.wo_installment_adjustments a
   WHERE a.installment_id = p_installment_id
     AND a.currency = p_currency
     AND a.deleted_at IS NULL;
$$;


--
--
-- Name: suggest_exchange_difference(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 9 — cuanto daria la diferencia de cambio de una cuota ya cobrada.
--
-- Es una SUGERENCIA, no un asiento: el sistema ya guarda los dos TC, asi que puede hacer la
-- cuenta, pero que esa diferencia se le cobre al cliente (o se le devuelva) lo decide
-- Contabilidad. Por eso el numero se propone en el dialogo y recien se guarda cuando alguien
-- lo confirma, en vez de aparecer solo en los totales.
--
-- NULL cuando no hay cuenta que hacer: la cuota no esta cobrada, va en Bs (no hay conversion),
-- o le falta alguno de los dos TC.
CREATE FUNCTION public.suggest_exchange_difference(p_installment_id uuid) RETURNS numeric
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_payment_installments;
  v_wo_currency text;
  v_currency text;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'ADJUSTMENT_FORBIDDEN: los ajustes son de contabilidad (o de un administrador)';
  END IF;

  SELECT i.* INTO v_row FROM public.wo_payment_installments i
   WHERE i.installment_id = p_installment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_wo_society_scope(v_row.wo_id);

  SELECT w.currency INTO v_wo_currency FROM public.work_orders w WHERE w.wo_id = v_row.wo_id;
  v_currency := COALESCE(v_row.currency, v_wo_currency);

  IF v_row.status <> 'Completed'
     OR v_currency = 'BOB'
     OR v_row.invoice_exchange_rate IS NULL
     OR v_row.payment_exchange_rate IS NULL
     OR v_row.amount IS NULL THEN
    RETURN NULL;
  END IF;

  -- Positiva: se cobro mas Bs de los que se facturo (el TC subio). Negativa: menos.
  --
  -- Sobre lo que el cliente REALMENTE pago: el monto mas los descuentos vigentes en la moneda
  -- de la cuota. Con el monto del contrato, una cuota de USD 500 con USD 100 de descuento
  -- sugeria la diferencia de USD 500 y se registraba de mas.
  RETURN round(
    (v_row.amount + public.installment_adjustments_total(p_installment_id, v_currency))
    * (v_row.payment_exchange_rate - v_row.invoice_exchange_rate), 2);
END;
$$;


--
--
-- Name: add_installment_adjustment(uuid, text, numeric, text); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 9 — registra un ajuste sobre una cuota.
--
-- Lo hace Contabilidad (decision del operador 2026-10-20): los mismos que facturan y cobran.
-- El gerente y el socio del encargo se enteran por el aviso y responden por el hilo de notas,
-- que es la via que la Fase 4 les dio para dejar constancia.
--
-- Cada tipo tiene su momento, y no es una formalidad:
--   * un `descuento` se acuerda ANTES de cobrar -- una vez cobrada, lo que el cliente pago ya
--     esta, y rebajarle el monto despues solo descuadraria lo cobrado contra lo facturado;
--   * una `diferencia_cambio` solo existe DESPUES de cobrar, porque hasta entonces no hay un
--     segundo TC con el cual compararla.
CREATE FUNCTION public.add_installment_adjustment(
  p_installment_id uuid,
  p_type text,
  p_amount numeric,
  p_reason text
) RETURNS public.wo_installment_adjustments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_inst public.wo_payment_installments;
  v_wo_currency text;
  v_currency text;
  v_adj_currency text;
  v_vigente numeric;
  v_row public.wo_installment_adjustments;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'ADJUSTMENT_FORBIDDEN: los ajustes son de contabilidad (o de un administrador)';
  END IF;

  IF p_type IS NULL OR p_type NOT IN ('descuento', 'diferencia_cambio') THEN
    RAISE EXCEPTION 'ADJUSTMENT_TYPE_INVALID: tipo de ajuste desconocido (%)', p_type;
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'ADJUSTMENT_REASON_REQUIRED: el ajuste necesita un motivo';
  END IF;

  -- Se bloquea la cuota: dos personas cargando descuentos a la vez no pueden pasarse del
  -- monto entre las dos, porque el chequeo de abajo las ve en orden.
  SELECT i.* INTO v_inst FROM public.wo_payment_installments i
   WHERE i.installment_id = p_installment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: la cuota no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_wo_society_scope(v_inst.wo_id);

  SELECT w.currency INTO v_wo_currency FROM public.work_orders w WHERE w.wo_id = v_inst.wo_id;
  v_currency := COALESCE(v_inst.currency, v_wo_currency);

  IF p_type = 'descuento' THEN
    IF p_amount IS NULL OR p_amount >= 0 THEN
      RAISE EXCEPTION 'ADJUSTMENT_AMOUNT_INVALID: un descuento tiene que ser negativo';
    END IF;
    IF v_inst.status = 'Completed' THEN
      RAISE EXCEPTION 'ADJUSTMENT_LOCKED: la cuota ya fue cobrada; un descuento se acuerda antes de cobrar';
    END IF;
    -- Un descuento va en la moneda de la cuota: es una rebaja de ESE monto.
    v_adj_currency := v_currency;
    -- Nunca por debajo de cero: una cuota con descuentos por mas de su monto dejaria al
    -- cliente debiendo un numero negativo, que no quiere decir nada.
    v_vigente := COALESCE(v_inst.amount, 0)
               + public.installment_adjustments_total(p_installment_id, v_adj_currency);
    IF abs(p_amount) > v_vigente THEN
      RAISE EXCEPTION 'ADJUSTMENT_EXCEEDS_AMOUNT: el descuento (%) supera lo que queda por cobrar de la cuota (%)',
        abs(p_amount), v_vigente;
    END IF;
  ELSE
    IF p_amount IS NULL OR p_amount = 0 THEN
      RAISE EXCEPTION 'ADJUSTMENT_AMOUNT_INVALID: la diferencia de cambio no puede ser cero';
    END IF;
    IF v_inst.status <> 'Completed' THEN
      RAISE EXCEPTION 'ADJUSTMENT_LOCKED: la diferencia de cambio recien existe cuando la cuota esta cobrada';
    END IF;
    IF v_currency = 'BOB' THEN
      RAISE EXCEPTION 'ADJUSTMENT_TYPE_INVALID: una cuota en Bs no tiene diferencia de cambio';
    END IF;
    -- Una sola vigente por cuota: la diferencia entre dos TC es UN numero. Dos envios del
    -- dialogo (o dos sesiones) la sumaban dos veces en exchange_difference_bob. Se mira con la
    -- cuota bloqueada (FOR UPDATE de arriba), asi que dos llamadas a la vez no pasan las dos.
    -- Para corregirla, se retira la vigente y se registra la nueva.
    IF EXISTS (
      SELECT 1 FROM public.wo_installment_adjustments a
       WHERE a.installment_id = p_installment_id
         AND a.adjustment_type = 'diferencia_cambio'
         AND a.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'ADJUSTMENT_DUPLICATE: la cuota ya tiene una diferencia de cambio vigente; retirela antes de registrar otra';
    END IF;
    -- La diferencia entre dos TC es un monto en bolivianos, no en la moneda de la cuota.
    v_adj_currency := 'BOB';
  END IF;

  INSERT INTO public.wo_installment_adjustments
    (installment_id, wo_id, adjustment_type, amount, currency, reason, created_by_staff_id)
  VALUES (p_installment_id, v_inst.wo_id, p_type, p_amount, v_adj_currency,
          btrim(p_reason), public.get_my_staff_id())
  RETURNING * INTO v_row;

  -- A la bitacora de la cuota, en la MISMA transaccion: es un cambio de plata sobre la cuota y
  -- el historial es el unico lugar donde queda el rastro ordenado de lo que le paso.
  INSERT INTO public.wo_installment_events
    (installment_id, wo_id, action, amount, currency, reason, actor_staff_id)
  VALUES (v_row.installment_id, v_row.wo_id, 'adjustment', v_row.amount, v_row.currency,
          v_row.reason, public.get_my_staff_id());

  BEGIN
    PERFORM public.notif_installment_adjustment(v_row, 'added');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'add_installment_adjustment: fallo el aviso para % : %', v_row.adjustment_id, SQLERRM;
  END;

  RETURN v_row;
END;
$$;


--
--
-- Name: delete_installment_adjustment(uuid); Type: FUNCTION; Schema: public; Owner: -
--

-- Cobranzas Fase 9 — retira un ajuste.
--
-- No borra la fila: la marca. Un descuento que estuvo vigente y despues se quito es parte de
-- lo que se le dijo al cliente, y hace falta para entender por que la cuota cambio de monto a
-- cobrar entre dos momentos. Tambien avisa: retirar un descuento le sube la deuda al cliente,
-- y quien acordo ese descuento tiene que enterarse.
CREATE FUNCTION public.delete_installment_adjustment(p_adjustment_id uuid) RETURNS public.wo_installment_adjustments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.wo_installment_adjustments;
BEGIN
  IF NOT (public.is_admin() OR public.is_collections_role()) THEN
    RAISE EXCEPTION 'ADJUSTMENT_FORBIDDEN: los ajustes son de contabilidad (o de un administrador)';
  END IF;

  SELECT a.* INTO v_row FROM public.wo_installment_adjustments a
   WHERE a.adjustment_id = p_adjustment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ADJUSTMENT_NOT_FOUND: el ajuste no existe';
  END IF;
  -- Alcance por sociedad (2026-10-28).
  PERFORM public.assert_wo_society_scope(v_row.wo_id);
  IF v_row.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'ADJUSTMENT_ALREADY_DELETED: el ajuste ya estaba retirado';
  END IF;

  -- La regla de add_installment_adjustment, del otro lado: un descuento se acuerda antes de
  -- cobrar, y una vez cobrada la cuota lo pagado ya esta. Retirarlo despues subiria lo
  -- "cobrado" de una cuota cerrada y cambiaria los totales historicos.
  IF v_row.adjustment_type = 'descuento' AND EXISTS (
    SELECT 1 FROM public.wo_payment_installments i
     WHERE i.installment_id = v_row.installment_id AND i.status = 'Completed'
  ) THEN
    RAISE EXCEPTION 'ADJUSTMENT_LOCKED: la cuota ya fue cobrada; su descuento no se puede retirar';
  END IF;

  UPDATE public.wo_installment_adjustments
     SET deleted_at = now(), deleted_by_staff_id = public.get_my_staff_id()
   WHERE adjustment_id = p_adjustment_id
  RETURNING * INTO v_row;

  INSERT INTO public.wo_installment_events
    (installment_id, wo_id, action, amount, currency, reason, actor_staff_id)
  VALUES (v_row.installment_id, v_row.wo_id, 'adjustment_removed', v_row.amount, v_row.currency,
          v_row.reason, public.get_my_staff_id());

  BEGIN
    PERFORM public.notif_installment_adjustment(v_row, 'removed');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'delete_installment_adjustment: fallo el aviso para % : %', p_adjustment_id, SQLERRM;
  END;

  RETURN v_row;
END;
$$;





--
--
-- Name: wo_payment_plan; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wo_payment_plan (
    plan_id uuid DEFAULT gen_random_uuid() NOT NULL,
    wo_id uuid NOT NULL,
    exchange_rate numeric,
    payment_days integer DEFAULT 30 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
--
-- Name: wo_staffing_requirement_skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wo_staffing_requirement_skills (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    requirement_id uuid NOT NULL,
    skill_id uuid NOT NULL,
    min_proficiency_level text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT wo_staffing_requirement_skills_min_proficiency_level_check CHECK ((min_proficiency_level = ANY (ARRAY['Beginner'::text, 'Intermediate'::text, 'Advanced'::text])))
);


--
--
-- Name: wo_staffing_requirements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wo_staffing_requirements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    wo_id uuid NOT NULL,
    category_id uuid NOT NULL,
    staff_count integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT wo_staffing_requirements_staff_count_check CHECK (((staff_count >= 1) AND (staff_count <= 999)))
);


--
--
-- Name: work_order_summary; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.work_order_summary AS
SELECT
    NULL::uuid AS wo_id,
    NULL::uuid AS engagement_id,
    NULL::text AS currency,
    NULL::character varying(4) AS season_mode,
    NULL::numeric(5,4) AS tax_rate,
    NULL::numeric(15,2) AS adjustment_amount,
    NULL::text AS notes,
    NULL::timestamp with time zone AS created_at,
    NULL::timestamp with time zone AS updated_at,
    NULL::character varying(20) AS approval_status,
    NULL::uuid AS approved_by,
    NULL::timestamp with time zone AS approved_at,
    NULL::numeric AS total_standard_fee,
    NULL::numeric AS realization_percent,
    NULL::numeric AS fee_with_tax_gross_up;


--
