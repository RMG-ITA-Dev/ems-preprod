-- Catalog-level convergence assertions for C1-C4 (Fase 2 del Scheduler,
-- bugs/scheduler/fase_2/plan_v2.md). Structural checks the RLS/RPC suites
-- don't already cover directly — grants, ACLs, triggers, defaults — plus a
-- couple of behavioral checks for the two new helper functions that don't
-- warrant a full RLS/RPC suite of their own.
--
-- Run via supabase/tests/local/run-rls-tests.sh against the disposable scratch
-- database, AFTER the 8 historical scheduler migrations and C1-C4 have been
-- applied. Single transaction, ALWAYS rolls back (the behavioral checks in
-- part 2 insert throwaway fixtures). Success output: one NOTICE per passing
-- check ending with "SCHEMA CONVERGENCE: ALL CHECKS PASSED (rolled back)".
--
-- Acceptance-criteria mapping (plan_v2.md, "Mapeo a criterios de aceptación"):
--   is_schedulable en esquema             -> part 1, check 1
--   status con default válido             -> part 1, check 2
--   Sin lectura global para autenticados  -> part 1, check 3
--   Grants de mínimo privilegio           -> part 1, checks 4-5
--   Vistas no evaden RLS                  -> part 1, check 6 (skipped if the
--                                            view doesn't exist in this shim)
--   Estructura + categorías del servicio  -> part 1, check 7 (triggers) +
--                                            part 2 (is_engagement_responsible
--                                            / engagement_accepts_assignment_writes
--                                            behavior)
--   copy_categories_between_practices      -> part 1, check 8 (structural: the
--   extendida a 6 referrers                 6 referrer tables appear in the
--                                            function body; the shim carries
--                                            no wo_budget_lines/activity_*
--                                            fixtures to invoke it end to end
--                                            — that path is exercised for real
--                                            in Rutas A/B/C against Docker).
--
-- Incidente RLS 2026-09-28 (bugs/seguridad/barrido_plan.md §5, Carril A):
--   Sin escritura de roles por la Data API -> part 1, check 11
--   Compuerta relrowsecurity (A.3)         -> part 1, check 12 (lista de
--                                            excepciones = pendiente del Carril B)
--   Sin escritura anónima (A.4)            -> part 1, check 13 (16 tablas + 5 vistas)
--
-- Plan de contabilidad de gastos (objetos nuevos posteriores al Carril A):
--   anon fuera de la bitácora y de las funciones nuevas -> part 1, check 17

BEGIN;

-- =====================================================================
-- Part 1 — pure catalog assertions (no fixtures required).
-- =====================================================================
DO $$
DECLARE
  n       int;
  v_def   text;
  v_default text;
BEGIN
  -- 1. staff.is_schedulable (G6)
  SELECT count(*) INTO n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'staff'
     AND column_name = 'is_schedulable' AND data_type = 'boolean' AND is_nullable = 'NO';
  IF n <> 1 THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — staff.is_schedulable missing or not NOT NULL boolean';
  END IF;
  SELECT column_default INTO v_default FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'staff' AND column_name = 'is_schedulable';
  IF v_default IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — staff.is_schedulable default drifted from true (found %)', v_default;
  END IF;
  RAISE NOTICE 'PASS — staff.is_schedulable is boolean NOT NULL DEFAULT true';

  -- 2. engagement_assignments.status default (G5) — same sonda C2 itself
  --    runs at apply time; re-asserted here as a standing regression guard.
  --    Compares only the literal (before "::"), not the type suffix — the live
  --    column can be character varying instead of text depending on how it was
  --    originally created (Lovable vs. this repo's migrations), same value either way.
  SELECT column_default INTO v_default FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'engagement_assignments' AND column_name = 'status';
  IF split_part(v_default, '::', 1) IS DISTINCT FROM '''PROPOSED''' THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_assignments.status default drifted from PROPOSED (found %)', v_default;
  END IF;
  RAISE NOTICE 'PASS — engagement_assignments.status default is PROPOSED';

  -- 3. Zero USING(true)-shaped SELECT/ALL policies on the 2 staffing tables (G2)
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('wo_staffing_requirements', 'wo_staffing_requirement_skills')
     AND qual = 'true';
  IF n <> 0 THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — % USING(true)-shaped polic(y/ies) survive on the staffing tables (G2 regression)', n;
  END IF;
  RAISE NOTICE 'PASS — G2 closed: zero USING(true) policies on wo_staffing_requirements/_skills';

  -- 4. Table grants: authenticated has exactly SELECT/INSERT/UPDATE/DELETE,
  --    anon has none, on all 3 scheduler-owned tables.
  DECLARE
    tbl text;
  BEGIN
    FOREACH tbl IN ARRAY ARRAY['wo_staffing_requirements', 'wo_staffing_requirement_skills', 'engagement_assignments'] LOOP
      IF NOT (has_table_privilege('authenticated', 'public.' || tbl, 'SELECT')
              AND has_table_privilege('authenticated', 'public.' || tbl, 'INSERT')
              AND has_table_privilege('authenticated', 'public.' || tbl, 'UPDATE')
              AND has_table_privilege('authenticated', 'public.' || tbl, 'DELETE')) THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated is missing a DML grant on %', tbl;
      END IF;
      IF to_regrole('anon') IS NOT NULL AND (
           has_table_privilege('anon', 'public.' || tbl, 'SELECT')
           OR has_table_privilege('anon', 'public.' || tbl, 'INSERT')
           OR has_table_privilege('anon', 'public.' || tbl, 'UPDATE')
           OR has_table_privilege('anon', 'public.' || tbl, 'DELETE')
         ) THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — anon retains a grant on % (least privilege violated)', tbl;
      END IF;
    END LOOP;
  END;
  RAISE NOTICE 'PASS — table grants: authenticated has SELECT/INSERT/UPDATE/DELETE, anon has none, on all 3 scheduler tables';

  -- 5. Helper/RPC function ACLs: anon=false, authenticated=true, service_role=false.
  DECLARE
    fn text;
  BEGIN
    FOREACH fn IN ARRAY ARRAY[
      'is_engagement_responsible(uuid)',
      'engagement_accepts_assignment_writes(uuid)',
      'save_wo_staffing(uuid, jsonb)',
      'save_engagement_assignments(uuid, jsonb, uuid[])'
    ] LOOP
      IF to_regrole('anon') IS NOT NULL AND has_function_privilege('anon', 'public.' || fn, 'EXECUTE') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — anon retains EXECUTE on public.%', fn;
      END IF;
      IF NOT has_function_privilege('authenticated', 'public.' || fn, 'EXECUTE') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated lost EXECUTE on public.%', fn;
      END IF;
      IF to_regrole('service_role') IS NOT NULL AND has_function_privilege('service_role', 'public.' || fn, 'EXECUTE') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — service_role retains EXECUTE on public.% (least privilege violated)', fn;
      END IF;
    END LOOP;
  END;
  RAISE NOTICE 'PASS — C1-C4 function ACLs: anon=false authenticated=true service_role=false on all 4 new functions';

  -- 6. vw_staffing_alerts does not evade RLS (skip if absent — this shim does
  --    not replay development's view-creation migration; the real 3-route
  --    convergence is verified against Docker, see scheduler-fase-2-verificacion.md).
  IF to_regclass('public.vw_staffing_alerts') IS NULL THEN
    RAISE NOTICE 'SKIP — vw_staffing_alerts not present in this environment';
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      WHERE c.oid = 'public.vw_staffing_alerts'::regclass
        AND (c.reloptions IS NOT NULL AND 'security_invoker=true' = ANY(c.reloptions))
    ) THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — vw_staffing_alerts is missing security_invoker=true';
    END IF;
    IF NOT has_table_privilege('authenticated', 'public.vw_staffing_alerts', 'SELECT') THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — vw_staffing_alerts GRANT to authenticated not restored';
    END IF;
    IF to_regrole('anon') IS NOT NULL AND has_table_privilege('anon', 'public.vw_staffing_alerts', 'SELECT') THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — vw_staffing_alerts still readable by anon';
    END IF;
    RAISE NOTICE 'PASS — vw_staffing_alerts: security_invoker=true, authenticated restored, anon revoked';
  END IF;

  -- 7. Practice-scope backstop triggers exist on both scheduler tables (G3)
  SELECT count(*) INTO n FROM pg_trigger
   WHERE tgrelid = 'public.wo_staffing_requirements'::regclass
     AND tgname = 'trg_enforce_wo_staffing_practice_scope' AND NOT tgisinternal;
  IF n <> 1 THEN RAISE EXCEPTION 'CONVERGENCE FAIL — trg_enforce_wo_staffing_practice_scope missing on wo_staffing_requirements'; END IF;

  SELECT count(*) INTO n FROM pg_trigger
   WHERE tgrelid = 'public.engagement_assignments'::regclass
     AND tgname = 'trg_enforce_assignment_practice_scope' AND NOT tgisinternal;
  IF n <> 1 THEN RAISE EXCEPTION 'CONVERGENCE FAIL — trg_enforce_assignment_practice_scope missing on engagement_assignments'; END IF;
  RAISE NOTICE 'PASS — practice-scope backstop triggers present on both tables (G3)';

  -- 8. copy_categories_between_practices extended to the 2 new referrers
  --    (structural: the function body mentions both new tables; the full
  --    behavioral path — target_referenced block — needs wo_budget_lines/
  --    activity_worksheet_cells/activity_codes fixtures this shim doesn't
  --    carry, and is already exercised for real in Rutas A/B/C).
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p
    JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'copy_categories_between_practices';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — copy_categories_between_practices not found';
  END IF;
  IF v_def NOT LIKE '%wo_staffing_requirements%' OR v_def NOT LIKE '%engagement_assignments%' THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — copy_categories_between_practices guard does not reference both new referrers';
  END IF;
  RAISE NOTICE 'PASS — copy_categories_between_practices references both new referrer tables (structural check)';

  -- 9. Fase 5 O6: la normalización de práctica legada corrió — cero engagements
  --    con practica IS NULL sobreviven a la migración de convergencia.
  SELECT count(*) INTO n FROM public.engagements WHERE practica IS NULL;
  IF n <> 0 THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — % engagement(s) still have practica IS NULL after the Auditoría backfill (Fase 5 O6)', n;
  END IF;
  RAISE NOTICE 'PASS — no engagements remain with practica IS NULL (Fase 5 O6 backfill to Auditoría applied)';

  -- 10. BUG 0828-185: society_id NOT NULL (own_society del RPC list_portfolio_engagements
  --     necesita comparar sociedades reales) y el CHECK manager_id <> especialista, validado
  --     (no NOT VALID) tras la remediación de la propia migración.
  SELECT count(*) INTO n FROM pg_attribute
   WHERE attrelid = 'public.engagements'::regclass
     AND attname = 'society_id' AND attnotnull AND NOT attisdropped;
  IF n <> 1 THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — engagements.society_id debe ser NOT NULL (BUG 0828-185)';
  END IF;

  SELECT count(*) INTO n FROM pg_constraint
   WHERE conrelid = 'public.engagements'::regclass
     AND conname = 'chk_engagements_manager_not_specialist'
     AND contype = 'c' AND convalidated;
  IF n <> 1 THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — falta (o no está validado) chk_engagements_manager_not_specialist en engagements (BUG 0828-185)';
  END IF;
  RAISE NOTICE 'PASS — engagements.society_id es NOT NULL y chk_engagements_manager_not_specialist está presente y validado (BUG 0828-185)';

  -- 11. Carril A del incidente RLS 2026-09-28 (bugs/seguridad/barrido_plan.md §5, BAR-001/004/007):
  --     ningún rol de API escribe user_roles, ni toca su respaldo, ni ejecuta assign_user_role_atomic;
  --     service_role conserva todo. El SELECT de user_roles se mantiene a propósito (lo usa el frontend).
  DECLARE
    r    text;
    priv text;
  BEGIN
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF to_regrole(r) IS NULL THEN CONTINUE; END IF;
      FOREACH priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
        IF has_table_privilege(r, 'public.user_roles', priv) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — % retains % on public.user_roles (escalada de rol por la Data API, BAR-001)', r, priv;
        END IF;
      END LOOP;
      IF has_any_column_privilege(r, 'public.user_roles', 'INSERT, UPDATE') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — % retains a column-level INSERT/UPDATE on public.user_roles (BAR-001)', r;
      END IF;
      -- A.5a acotó esto a authenticated: useAuth/useUserRole/StaffForm leen user_roles, pero todos
      -- después del login. No existe consumidor anónimo (useUserRole tiene `enabled: !!user?.id` y la
      -- lectura de useAuth ocurre tras setSession), así que anon pierde SELECT y el check 14 lo exige.
      IF r = 'authenticated' AND NOT has_table_privilege(r, 'public.user_roles', 'SELECT') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — % lost SELECT on public.user_roles (useAuth/useUserRole/StaffForm lo leen)', r;
      END IF;
      IF has_table_privilege(r, 'public.user_roles_backup_0220_56_20260224',
                             'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
         OR has_any_column_privilege(r, 'public.user_roles_backup_0220_56_20260224', 'SELECT, INSERT, UPDATE, REFERENCES') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — % retains a privilege on public.user_roles_backup_0220_56_20260224 (BAR-004)', r;
      END IF;
      IF has_function_privilege(r, 'public.assign_user_role_atomic(uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — % retains EXECUTE on public.assign_user_role_atomic(uuid) (BAR-007)', r;
      END IF;
    END LOOP;
    IF EXISTS (
      SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.oid = 'public.assign_user_role_atomic(uuid)'::regprocedure
         AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — PUBLIC retains EXECUTE on public.assign_user_role_atomic(uuid) (BAR-007)';
    END IF;
    IF to_regrole('service_role') IS NOT NULL AND NOT (
         has_table_privilege('service_role', 'public.user_roles', 'SELECT')
         AND has_table_privilege('service_role', 'public.user_roles', 'INSERT')
         AND has_table_privilege('service_role', 'public.user_roles', 'UPDATE')
         AND has_table_privilege('service_role', 'public.user_roles', 'DELETE')
         AND has_table_privilege('service_role', 'public.user_roles_backup_0220_56_20260224', 'SELECT')
         AND has_function_privilege('service_role', 'public.assign_user_role_atomic(uuid)', 'EXECUTE')) THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — service_role lost a privilege on user_roles / its backup / assign_user_role_atomic (Edge Functions dependen de él)';
    END IF;
  END;
  RAISE NOTICE 'PASS — Carril A: anon/authenticated sin escritura en user_roles (SELECT intacto), sin acceso al respaldo ni EXECUTE en assign_user_role_atomic; service_role intacto';

  -- 12. Compuerta de RLS (barrido_plan.md §5 A.3): toda tabla de `public` (el esquema que publica la
  --     Data API) tiene relrowsecurity, salvo las de esta lista. La causa raíz del incidente es que
  --     nada verificaba pg_class.relrowsecurity: 177 políticas escritas, 16 tablas con política y RLS
  --     apagado. La lista es el pendiente vivo del Carril B y solo puede encoger: falla también si
  --     una excepción ya tiene RLS (hay que retirarla de acá) o si la tabla dejó de existir.
  --     Responsable de cada entrada: por asignar (barrido_report.md §10).
  DECLARE
    v_exceptions text[] := ARRAY[
      -- LISTA VACÍA desde B4b (13/10/2026): toda tabla de public tiene RLS. Una tabla nueva sin RLS falla aquí; si de verdad
      -- debe quedar así, se registra con justificación y responsable (barrido_report.md §10).
      --
      -- Historial de las salidas (para quien busque por qué una tabla ya no figura):
      -- Grupo A — identidad y logs (P0)
      -- user_roles salió de esta lista con B2 (Carril B): ya tiene RLS (cada uno ve su fila; admin y
      -- user_role.read ven todas) y la escritura sigue cerrada por el Carril A (check 11).
      -- user_roles_backup_0220_56_20260224 (BAR-004) y migration_run_log salieron con B4b: RLS activa sin políticas
      -- (inaccesibles para la API a propósito) y sin privilegios para anon ni authenticated.
      -- Grupo B — núcleo de negocio (P0). staff salió con B3e (Carril B): RLS activo; la lectura sigue abierta
      -- (USING true, el SELECT por columna protege la PII) y la escritura rige por staff.create/update/delete.
      -- clients y engagements salieron con B3c (RLS con las 12 políticas de cero_05, directorio de solo
      -- nombre y fin de la escritura por vistas; ver el check 17). time_entries, timer_entries,
      -- timesheet_periods y timesheet_line_approvals salieron con B3d (lectura por dueño, responsable del
      -- encargo, aprobador asignado y firma; escritura sin cambios; ver rls-carril-b-b3d-horas.sql).
      -- Grupo C — presupuestos y gastos: vacío. activity_worksheet_cells, wo_budget_lines y
      -- wo_expense_budget salieron con B3b (lectura por permiso y por encargo, escritura solo admin y
      -- gerente/socio del encargo).
      -- Grupo D — configuración y catálogos: vacío. global_settings salió con A.5b (su política de
      -- `anon` acota la lectura sin sesión a las tres claves del login, check 15); activity_codes,
      -- categories, expense_types e industries salieron con B3a (lectura intacta, escritura por permiso).
    ]::text[];
    v_list text;
  BEGIN
    SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO v_list
      FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
       AND c.relname <> ALL (v_exceptions);
    IF v_list IS NOT NULL THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — public tables without RLS and not in the exception list: % (habilitar RLS con sus políticas, o registrar la excepción con justificación)', v_list;
    END IF;

    SELECT string_agg(e, ', ' ORDER BY e) INTO v_list
      FROM unnest(v_exceptions) e
     WHERE NOT EXISTS (
       SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = 'public' AND c.relname = e AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity);
    IF v_list IS NOT NULL THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — stale RLS exception(s), the table now has RLS or no longer exists: % (retirarla de la lista)', v_list;
    END IF;
    RAISE NOTICE 'PASS — RLS gate: every public table has relrowsecurity (lista de excepciones vacía desde B4b)';
  END;

  -- 13. A.4 (BAR-002/BAR-010): anon no escribe las tablas sin RLS ni las vistas con grant a anon.
  --     Las vistas importan aparte: son simples, de postgres y sin security_invoker, así que la
  --     escritura a través de ellas se autoriza contra el dueño y rodea el REVOKE de la tabla base.
  --     SELECT de global_settings se conserva (la pantalla de login lo lee sin sesión).
  IF to_regrole('anon') IS NOT NULL THEN
    DECLARE
      obj  text;
      priv text;
    BEGIN
      FOREACH obj IN ARRAY ARRAY[
        'activity_codes', 'activity_worksheet_cells', 'categories', 'clients', 'engagements',
        'expense_types', 'global_settings', 'industries', 'migration_run_log', 'staff',
        'time_entries', 'timer_entries', 'timesheet_line_approvals', 'timesheet_periods',
        'wo_budget_lines', 'wo_expense_budget',
        'clients_directory', 'engagement_wo_state', 'fund_request_selectable_work_orders',
        'staff_directory', 'work_order_summary'
      ] LOOP
        IF to_regclass('public.' || obj) IS NULL THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — public.% not found (A.4 lista desactualizada)', obj;
        END IF;
        FOREACH priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
          IF has_table_privilege('anon', 'public.' || obj, priv) THEN
            RAISE EXCEPTION 'CONVERGENCE FAIL — anon retains % on public.% (escritura anónima, BAR-002/010)', priv, obj;
          END IF;
        END LOOP;
        IF has_any_column_privilege('anon', 'public.' || obj, 'INSERT, UPDATE') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon retains a column-level INSERT/UPDATE on public.% (BAR-002/010)', obj;
        END IF;
      END LOOP;
      IF NOT has_table_privilege('anon', 'public.global_settings', 'SELECT') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — anon lost SELECT on public.global_settings (la pantalla de login lo lee sin sesión)';
      END IF;
    END;
    RAISE NOTICE 'PASS — A.4: anon sin escritura en las 16 tablas sin RLS ni en las 5 vistas; SELECT de global_settings intacto';
  END IF;

  -- 14. A.5a (lectura de BAR-001/002/003/010; escritura por RPC de BAR-008/009 y las dos halladas en
  --     el triage de definidoras): anon no lee las 16 tablas sin RLS ni las 5 vistas, y no ejecuta las
  --     cuatro SECURITY DEFINER que escriben sin validar al llamador. global_settings queda FUERA de
  --     esta lista a propósito: la pantalla de login la lee sin sesión, así que su lectura anónima se
  --     acota con RLS + política en cero_05 y el check 13 exige que el grant siga en pie.
  IF to_regrole('anon') IS NOT NULL THEN
    DECLARE
      obj text;
    BEGIN
      FOREACH obj IN ARRAY ARRAY[
        'activity_codes', 'activity_worksheet_cells', 'categories', 'clients', 'engagements',
        'expense_types', 'industries', 'migration_run_log', 'staff', 'time_entries',
        'timer_entries', 'timesheet_line_approvals', 'timesheet_periods', 'user_roles',
        'wo_budget_lines', 'wo_expense_budget',
        'clients_directory', 'engagement_wo_state', 'fund_request_selectable_work_orders',
        'staff_directory', 'work_order_summary'
      ] LOOP
        IF to_regclass('public.' || obj) IS NULL THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — public.% not found (A.5a lista desactualizada)', obj;
        END IF;
        IF has_table_privilege('anon', 'public.' || obj, 'SELECT') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon recupera SELECT en public.% (lectura anónima, A.5a)', obj;
        END IF;
        -- has_table_privilege NO ve un GRANT SELECT(columna): es la vía por la que el hardening de
        -- staff sobrevive, y sería también la de una regresión silenciosa de este check.
        IF has_any_column_privilege('anon', 'public.' || obj, 'SELECT') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon recupera un SELECT por columna en public.% (A.5a)', obj;
        END IF;
      END LOOP;
    END;

    DECLARE
      fn text;
    BEGIN
      FOREACH fn IN ARRAY ARRAY[
        'public.update_timesheet_minmax_settings(numeric, numeric, numeric, numeric, integer)',
        'public.submit_timesheet_safe(uuid, uuid, uuid[], uuid[], boolean)',
        'public.sync_worksheet_to_wo_budget(uuid, uuid)',
        'public.finalize_due_engagements()'
      ] LOOP
        IF has_function_privilege('anon', fn, 'EXECUTE') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon recupera EXECUTE en % (escritura anónima por RPC, A.5a)', fn;
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.oid = fn::regprocedure AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        ) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — PUBLIC recupera EXECUTE en % (A.5a)', fn;
        END IF;
      END LOOP;

      -- Las tres con consumidor con sesión conservan authenticated (Settings.tsx,
      -- useTimesheetMutations, useWorksheetMutations); que no validen al llamador es BAR-009/BAR-013 y
      -- se corrige con validación interna en el Carril B, no retirándoles el grant acá.
      IF to_regrole('authenticated') IS NOT NULL THEN
        FOREACH fn IN ARRAY ARRAY[
          'public.update_timesheet_minmax_settings(numeric, numeric, numeric, numeric, integer)',
          'public.submit_timesheet_safe(uuid, uuid, uuid[], uuid[], boolean)',
          'public.sync_worksheet_to_wo_budget(uuid, uuid)'
        ] LOOP
          IF NOT has_function_privilege('authenticated', fn, 'EXECUTE') THEN
            RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated perdió EXECUTE en % (tiene consumidor con sesión)', fn;
          END IF;
        END LOOP;
        -- finalize_due_engagements no tiene consumidor alguno: el job diario corre como postgres, su
        -- dueño. Perder EXECUTE acá es lo que cierra BAR-008.
        IF has_function_privilege('authenticated', 'public.finalize_due_engagements()', 'EXECUTE') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated retiene EXECUTE en public.finalize_due_engagements() (BAR-008)';
        END IF;
      END IF;
    END;
    RAISE NOTICE 'PASS — A.5a: anon sin SELECT en las 16 tablas y 5 vistas, y sin EXECUTE en las 4 RPC que escriben sin validar al llamador';
  END IF;

  -- 15. A.5b: global_settings es la excepción de A.5a — la pantalla de login la lee sin sesión, así
  --     que en vez de revocar se enciende RLS y se acota por política a las tres claves del login.
  --     El check 12 ya cubre que la RLS esté encendida (la tabla salió de su lista de excepciones).
  DECLARE
    v_tenia_language boolean;
    v_anon_ve        integer;
    v_anon_no_ve     integer;
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
                WHERE ns.nspname = 'public' AND c.relname = 'global_settings'
                  AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — global_settings con FORCE RLS: el dueño dejaría de estar exento y rompería las 14 funciones SECURITY DEFINER que la leen, el trigger guard_auth_lockout_settings y los jobs de pg_cron (A.5b)';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policy
                    WHERE polrelid = 'public.global_settings'::regclass
                      AND polname = 'Authenticated users can read settings') THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — falta la política de lectura de authenticated en global_settings: con RLS encendida la app entera se queda sin ajustes';
    END IF;

    -- Comprobación de COMPORTAMIENTO, no de texto: comparar el USING de la política sería frágil
    -- (reordenar el IN o castear distinto no cambia el efecto). Se siembran las dos clases de fila,
    -- se lee como anon y se limpia lo sembrado antes de cualquier RAISE.
    IF to_regrole('anon') IS NOT NULL THEN
      SELECT EXISTS (SELECT 1 FROM public.global_settings WHERE setting_key = 'LANGUAGE')
        INTO v_tenia_language;
      IF NOT v_tenia_language THEN
        INSERT INTO public.global_settings (setting_key, setting_value, description)
             VALUES ('LANGUAGE', 'es', 'sonda del check 15');
      END IF;
      INSERT INTO public.global_settings (setting_key, setting_value, description)
           VALUES ('A5B_PROBE_NO_LOGIN', 'x', 'sonda del check 15');

      PERFORM set_config('role', 'anon', true);
      SELECT count(*) INTO v_anon_ve
        FROM public.global_settings WHERE setting_key = 'LANGUAGE';
      SELECT count(*) INTO v_anon_no_ve
        FROM public.global_settings WHERE setting_key = 'A5B_PROBE_NO_LOGIN';
      PERFORM set_config('role', 'none', true);

      DELETE FROM public.global_settings WHERE setting_key = 'A5B_PROBE_NO_LOGIN';
      IF NOT v_tenia_language THEN
        DELETE FROM public.global_settings WHERE setting_key = 'LANGUAGE';
      END IF;

      IF v_anon_ve <> 1 THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — anon NO ve LANGUAGE en global_settings: la pantalla de login se quedaría sin idioma y sin validación de dominio de correo (A.5b)';
      END IF;
      IF v_anon_no_ve <> 0 THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — anon ve claves de global_settings fuera de las tres del login (A.5b)';
      END IF;
    END IF;
  END;
  RAISE NOTICE 'PASS — A.5b: global_settings con RLS sin FORCE; anon ve LANGUAGE y no ve el resto; authenticated conserva su política de lectura';

  -- 16. BAR-016: una política sin cláusula TO rige para PUBLIC, que incluye a anon. Si además su
  --     USING es `true`, la RLS de esa tabla no sirve de nada para un visitante sin cuenta. Es lo que
  --     pasaba con "Authenticated users can read holidays", cuyo propio nombre decía la intención.
  --     Las demás políticas sin TO del esquema filtran por auth.uid(), que es NULL sin sesión.
  --     La política de anon de A.5b no cae acá: su USING filtra por setting_key.
  DECLARE
    v_list text;
  BEGIN
    IF to_regrole('anon') IS NOT NULL THEN
      SELECT string_agg(c.relname || '.' || quote_ident(p.polname), ', ' ORDER BY c.relname, p.polname)
        INTO v_list
        FROM pg_policy p
        JOIN pg_class c      ON c.oid = p.polrelid
        JOIN pg_namespace ns ON ns.oid = c.relnamespace
       WHERE ns.nspname = 'public'
         AND p.polpermissive
         AND p.polcmd IN ('r', '*')
         AND (0 = ANY (p.polroles) OR to_regrole('anon')::oid = ANY (p.polroles))
         AND pg_get_expr(p.polqual, p.polrelid) = 'true';
      IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — política(s) permisivas de lectura que alcanzan a anon con USING (true): % (agregarles TO authenticated, o justificar la lectura anónima)', v_list;
      END IF;
    END IF;
  END;
  RAISE NOTICE 'PASS — BAR-016: ninguna política de lectura abierta (USING true) alcanza a anon';

  -- 17. Plan de contabilidad de gastos: los objetos nuevos de las Fases 1-5 no quedan al alcance de
  --     anon (la plataforma se los concede al crearlos; los cierra el bloque final de cero_06). La
  --     bitácora no se escribe por la API, y el job de plazos —SECURITY DEFINER que aprueba y vence
  --     en lote— no lo ejecuta ningún rol de API.
  IF to_regrole('anon') IS NOT NULL THEN
    DECLARE
      fn text;
      priv text;
    BEGIN
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
        IF has_table_privilege('anon', 'public.fund_request_events', priv) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon tiene % en public.fund_request_events', priv;
        END IF;
      END LOOP;
      IF to_regrole('authenticated') IS NOT NULL THEN
        FOREACH priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
          IF has_table_privilege('authenticated', 'public.fund_request_events', priv) THEN
            RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated tiene % en public.fund_request_events (la bitácora solo la escriben triggers)', priv;
          END IF;
        END LOOP;
        IF has_function_privilege('authenticated', 'public.fund_request_run_deadlines(date)', 'EXECUTE') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated ejecuta public.fund_request_run_deadlines(date)';
        END IF;
      END IF;

      FOREACH fn IN ARRAY ARRAY[
        'public.fund_request_cancel(uuid, text)',
        'public.fund_request_confirm_settlement(uuid, text, text)',
        'public.fund_request_disburse(uuid, numeric, text, date)',
        'public.fund_request_expense_review(uuid, text, text)',
        'public.fund_request_settle(uuid, text, numeric, text)',
        'public.fund_work_order_expense_summary()',
        'public.fund_work_order_expense_detail(uuid)',
        'public.fund_request_run_deadlines(date)',
        'public.fr_accounting_sees(public.fund_request_status, public.fund_request_status)',
        'public.fund_today()',
        'public.fund_request_deadline(date)',
        'public.fund_request_review_deadline(date)',
        'public.fund_request_month_is_selectable(date)',
        'public.fr_log_event()',
        'public.fr_wo_log_event()',
        'public.fre_log_event()',
        'public.fre_enforce_window()',
        'public.fr_validate_period_month()',
        'public.validate_expense_type_active()'
      ] LOOP
        IF has_function_privilege('anon', fn, 'EXECUTE') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon ejecuta % (plan de contabilidad de gastos)', fn;
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.oid = fn::regprocedure AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        ) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — PUBLIC ejecuta % (plan de contabilidad de gastos)', fn;
        END IF;
      END LOOP;
    END;
    RAISE NOTICE 'PASS — contabilidad de gastos: anon fuera de la bitácora y de las funciones nuevas; el job de plazos sin roles de API';
  END IF;

  -- 17b. BUG 0817-178: el candado de solo lectura de un encargo Finalizado no se expone. Ni anon ni authenticated
  --      ejecutan el predicado ni las funciones de trigger (corren con el dueño); PUBLIC tampoco.
  IF to_regrole('anon') IS NOT NULL AND to_regrole('authenticated') IS NOT NULL THEN
    DECLARE
      fn text;
      r  text;
    BEGIN
      FOREACH fn IN ARRAY ARRAY[
        'public.engagement_is_finalized(uuid)',
        'public.block_writes_on_finalized_engagement()',
        'public.block_finalized_engagement_edit()',
        'public.block_finalized_payment_plan_structure()',
        'public.block_assignment_writes_on_terminal_engagement()'
      ] LOOP
        FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
          IF has_function_privilege(r, fn, 'EXECUTE') THEN
            RAISE EXCEPTION 'CONVERGENCE FAIL — % ejecuta % (0817-178)', r, fn;
          END IF;
        END LOOP;
        IF EXISTS (
          SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.oid = fn::regprocedure AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        ) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — PUBLIC ejecuta % (0817-178)', fn;
        END IF;
      END LOOP;
    END;
    RAISE NOTICE 'PASS — 0817-178: el candado de Finalizado no es ejecutable por PUBLIC, anon ni authenticated';
  END IF;

  -- 17c. Solicitud de Facturacion (docs/plan-solicitud-facturacion.md): la tabla no la toca anon y authenticated
  --      solo la lee; las 3 RPC no las ejecutan PUBLIC ni anon; la guarda interna, la funcion de trigger y los
  --      avisos no los ejecuta ningun rol de API.
  IF to_regrole('anon') IS NOT NULL AND to_regrole('authenticated') IS NOT NULL THEN
    DECLARE
      fn   text;
      r    text;
      priv text;
    BEGIN
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
        IF has_table_privilege('anon', 'public.wo_installment_billing_requests', priv) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon tiene % en public.wo_installment_billing_requests', priv;
        END IF;
      END LOOP;
      FOREACH priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
        IF has_table_privilege('authenticated', 'public.wo_installment_billing_requests', priv) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated tiene % en public.wo_installment_billing_requests (solo la escriben las RPC)', priv;
        END IF;
      END LOOP;
      FOREACH fn IN ARRAY ARRAY[
        'public.submit_billing_request(uuid, date, text, date, date, date)',
        'public.withdraw_billing_request(uuid, text)',
        'public.return_billing_request(uuid, text)',
        'public.preview_billing_request(uuid, date)',
        'public.wo_installment_billing_request_assert(uuid, boolean)',
        'public.billing_request_snapshot(public.wo_payment_installments, date)',
        'public.wo_installment_close_billing_request()',
        'public.notif_billing_request_sent(public.wo_installment_billing_requests)',
        'public.notif_billing_request_closed(text, public.wo_installment_billing_requests)'
      ] LOOP
        IF has_function_privilege('anon', fn, 'EXECUTE') THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — anon ejecuta % (solicitud de facturacion)', fn;
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.oid = fn::regprocedure AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        ) THEN
          RAISE EXCEPTION 'CONVERGENCE FAIL — PUBLIC ejecuta % (solicitud de facturacion)', fn;
        END IF;
      END LOOP;
      FOREACH fn IN ARRAY ARRAY[
        'public.wo_installment_billing_request_assert(uuid, boolean)',
        'public.billing_request_snapshot(public.wo_payment_installments, date)',
        'public.wo_installment_close_billing_request()',
        'public.notif_billing_request_sent(public.wo_installment_billing_requests)',
        'public.notif_billing_request_closed(text, public.wo_installment_billing_requests)'
      ] LOOP
        FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
          IF has_function_privilege(r, fn, 'EXECUTE') THEN
            RAISE EXCEPTION 'CONVERGENCE FAIL — % ejecuta % (solicitud de facturacion, uso interno)', r, fn;
          END IF;
        END LOOP;
      END LOOP;
    END;
    RAISE NOTICE 'PASS — solicitud de facturacion: anon fuera, authenticated solo lee, internas cerradas';
  END IF;
END $$;

-- =====================================================================
-- Part 2 — behavioral checks for is_engagement_responsible() and
-- engagement_accepts_assignment_writes(), as postgres (SECURITY DEFINER
-- callers bypass RLS internally either way; these are STABLE SQL functions
-- with no auth.uid() dependency for the override-state check, and
-- is_engagement_responsible reads get_my_staff_id() which returns NULL for
-- postgres — so these are probed via direct staff_id/override values, not
-- impersonation).
-- =====================================================================
DO $$
DECLARE
  v_client uuid := 'c1000000-0000-4000-8000-0000000000d1';
  v_cat    uuid := 'c0000000-0000-4000-8000-0000000000d1';
  v_e_open uuid := 'e0000000-0000-4000-8000-0000000000d1';
  v_e_term uuid := 'e0000000-0000-4000-8000-0000000000d2';
  v_e_null uuid := 'e0000000-0000-4000-8000-0000000000d3';
  v_state  smallint;
  v_ok     boolean;
BEGIN
  INSERT INTO public.categories (category_id, category_name, practica_id) VALUES
    (v_cat, 'Convergence Behavior Category', (SELECT practica_id FROM public.practicas WHERE code = 1));
  INSERT INTO public.clients (client_id, client_legal_name, tax_id) VALUES
    (v_client, 'Convergence Behavior Client', 'CONV-TAX-001');
  -- fecha_cierre is NOT NULL with no DEFAULT on a live Supabase (20260702000000) — the local shim
  -- has no such column at all, so this must be supplied explicitly to work in both environments.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_state_override, fecha_cierre, society_id) VALUES
    (v_e_open, v_client, 'Convergence E-open', 1, '2026-09-30', (SELECT society_id FROM public.society ORDER BY name LIMIT 1)),   -- derived state 1..5/8 -> writable
    (v_e_term, v_client, 'Convergence E-terminal', 7, '2026-09-30', (SELECT society_id FROM public.society ORDER BY name LIMIT 1)), -- Finalizado -> locked
    (v_e_null, v_client, 'Convergence E-null', NULL, '2026-09-30', (SELECT society_id FROM public.society ORDER BY name LIMIT 1));  -- no override -> writable

  -- engagement_accepts_assignment_writes: true for 1..5/8/NULL, false for 6/7 (0817-179 retiró el 9).
  IF NOT public.engagement_accepts_assignment_writes(v_e_open) THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_accepts_assignment_writes(override=1) should be true';
  END IF;
  IF public.engagement_accepts_assignment_writes(v_e_term) THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_accepts_assignment_writes(override=7) should be false';
  END IF;
  IF NOT public.engagement_accepts_assignment_writes(v_e_null) THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_accepts_assignment_writes(override=NULL) should be true';
  END IF;
  FOR v_state IN SELECT unnest(ARRAY[6]) LOOP
    UPDATE public.engagements SET engagement_state_override = v_state WHERE engagement_id = v_e_term;
    IF public.engagement_accepts_assignment_writes(v_e_term) THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_accepts_assignment_writes(override=%) should be false', v_state;
    END IF;
  END LOOP;
  -- Non-existent engagement: COALESCE(..., true) — fails open on a missing row
  -- (mirrors C2's own comment: "sin fila ⇒ escribible").
  IF NOT public.engagement_accepts_assignment_writes('99999999-0000-4000-8000-000000000000'::uuid) THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_accepts_assignment_writes on a missing engagement should default true';
  END IF;
  RAISE NOTICE 'PASS — engagement_accepts_assignment_writes: true for {1,5,8,NULL,missing}, false for {6,7} (G4)';

  -- BUG 0817-179: el estado 9 Congelado se retiró. El CHECK de la columna es lo que lo hace
  -- inalcanzable (borrarlo solo del enum de TypeScript lo esconde, no lo elimina).
  BEGIN
    UPDATE public.engagements SET engagement_state_override = 9 WHERE engagement_id = v_e_term;
    RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_state_override = 9 debe ser rechazado por engagements_state_override_check (0817-179)';
  EXCEPTION WHEN check_violation THEN
    NULL;  -- esperado
  END;
  RAISE NOTICE 'PASS — engagement_state_override = 9 rechazado por CHECK 1..8 (0817-179)';

  -- is_engagement_responsible: true for each of the 6 columns individually
  -- (via the real function, impersonated), false for someone linked to none.
  DECLARE
    v_staff      uuid := 'd0000000-0000-4000-8000-0000000000d1';
    v_auth       uuid := 'a0000000-0000-4000-8000-0000000000d1';
    v_bystander  uuid := 'd0000000-0000-4000-8000-0000000000d2';
    v_bystander_auth uuid := 'a0000000-0000-4000-8000-0000000000d2';
    col          text;
  BEGIN
    -- staff.auth_user_id carries a real FK to auth.users on a live Supabase (the local shim has
    -- no such table/constraint — this block is a no-op there). Guarded so this works in both.
    IF to_regclass('auth.users') IS NOT NULL THEN
      INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                               email_confirmed_at, created_at, updated_at,
                               raw_app_meta_data, raw_user_meta_data) VALUES
        (v_auth, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'conv-test-d1@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
        (v_bystander_auth, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'conv-test-d2@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb)
      ON CONFLICT (id) DO NOTHING;
    END IF;

    INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, category_id, practica_id, society_id) VALUES
      (v_staff, v_auth, 'Resp', 'Probe', v_cat, (SELECT practica_id FROM public.practicas WHERE code = 1), (SELECT society_id FROM public.society LIMIT 1)),
      (v_bystander, v_bystander_auth, 'NotResp', 'Probe', v_cat, (SELECT practica_id FROM public.practicas WHERE code = 1), (SELECT society_id FROM public.society LIMIT 1));
    -- 1110-220 plan_v5: con sesión, manager_id de un encargo de Cliente exige un Gerente real (manager, ita_manager o
    -- tax_manager) activo y con rol activo; la sonda recorre los 6 campos, así que necesita ese rol.
    INSERT INTO public.user_roles (user_id, role_key) VALUES (v_auth, 'manager')
    ON CONFLICT (user_id) DO UPDATE SET role_key = EXCLUDED.role_key;

    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_auth, 'role', 'authenticated')::text, true);

    FOREACH col IN ARRAY ARRAY['manager_id', 'partner_id', 'sqr_id', 'encargado_id', 'specialist_it_id', 'specialist_tax_id'] LOOP
      UPDATE public.engagements
         SET manager_id = NULL, partner_id = NULL, sqr_id = NULL,
             encargado_id = NULL, specialist_it_id = NULL, specialist_tax_id = NULL
       WHERE engagement_id = v_e_open;
      EXECUTE format('UPDATE public.engagements SET %I = $1 WHERE engagement_id = $2', col)
        USING v_staff, v_e_open;

      EXECUTE 'SET LOCAL ROLE authenticated';
      SELECT public.is_engagement_responsible(v_e_open) INTO v_ok;
      EXECUTE 'RESET ROLE';
      IF NOT v_ok THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — is_engagement_responsible() false for % (should be true)', col;
      END IF;
    END LOOP;

    -- Bystander: linked to none of the 6 columns -> false.
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bystander_auth, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT public.is_engagement_responsible(v_e_open) INTO v_ok;
    EXECUTE 'RESET ROLE';
    IF v_ok THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — is_engagement_responsible() true for a bystander linked to none of the 6 columns';
    END IF;
  END;
  RAISE NOTICE 'PASS — is_engagement_responsible() covers all 6 responsible-personnel columns (manager_id/partner_id/sqr_id/encargado_id/specialist_it_id/specialist_tax_id, G7) and denies a bystander';

  -- 17. B3c (BAR-010, escritura por vistas del dueño; clients_directory): las cinco vistas del barrido son de
  --     `postgres` (BYPASSRLS) y una vista simple autoriza la escritura contra su dueño, así que un GRANT de
  --     escritura a `authenticated` rodea la RLS de la tabla base (verificado el 12/10/2026: un UPDATE a
  --     engagement_wo_state alcanzaba las 10 OT con los 11 roles y uno a clients_directory, los 9 clientes).
  --     Ninguna de las cinco admite escritura a authenticated ni a anon, y clients_directory se queda con
  --     EXACTAMENTE client_id, client_legal_name e is_active (sin contacto, NIT ni industria) y como vista del
  --     dueño: si pasara a security_invoker mostraría solo los clientes visibles y rompería el nombre de
  --     cliente de quien no tiene client.read.
  DECLARE
    v_view text;
    v_cols text;
    v_opts text;
  BEGIN
    FOREACH v_view IN ARRAY ARRAY['clients_directory', 'engagement_wo_state', 'staff_directory',
                                  'fund_request_selectable_work_orders', 'work_order_summary'] LOOP
      IF has_table_privilege('authenticated', format('public.%I', v_view), 'INSERT')
         OR has_table_privilege('authenticated', format('public.%I', v_view), 'UPDATE')
         OR has_table_privilege('authenticated', format('public.%I', v_view), 'DELETE')
         OR has_table_privilege('authenticated', format('public.%I', v_view), 'TRUNCATE') THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated conserva escritura sobre la vista % (rodea la RLS de la tabla base, BAR-010)', v_view;
      END IF;
    END LOOP;
    IF has_table_privilege('anon', 'public.clients_directory', 'SELECT') THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — anon puede leer clients_directory';
    END IF;
    SELECT string_agg(column_name, ',' ORDER BY ordinal_position) INTO v_cols
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'clients_directory';
    -- 1028-211 suma homonym_seq (número entre homónimos) y el nombre corto suma short_name
    -- (docs/plan-nombre-corto-cliente.md): ninguno es NIT, contacto ni industria.
    IF v_cols IS DISTINCT FROM 'client_id,client_legal_name,is_active,homonym_seq,short_name' THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — clients_directory debe exponer solo client_id, client_legal_name, is_active, homonym_seq y short_name y expone: %', v_cols;
    END IF;
    SELECT coalesce(reloptions::text, '') INTO v_opts FROM pg_class WHERE oid = 'public.clients_directory'::regclass;
    IF v_opts ~ 'security_invoker=(true|on)' THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — clients_directory no debe ser security_invoker (mostraría solo los clientes visibles al usuario)';
    END IF;
  END;
  RAISE NOTICE 'PASS — B3c: 5 vistas del dueño sin escritura para authenticated; clients_directory con solo nombre y estado, sin lectura anónima';

  -- 18. B4 (BAR-010, lectura por vistas del dueño; B4b): tres reglas que impiden que el problema reaparezca.
  --     a) Toda vista de public: authenticated solo SELECT y anon ni PUBLIC nada (PostgreSQL 17 concede MAINTAIN por defecto
  --        a toda relación nueva, y las vw_* de horas llegaron a tener TRUNCATE). Se lee de relacl con aclexplode: no depende
  --        de la versión de PostgreSQL y ve también los privilegios por columna que has_table_privilege no ve.
  --     b) Las vistas que corren con permisos del dueño (anulan la RLS de las tablas base) son EXACTAMENTE tres, a propósito y
  --        documentadas: clients_directory (nombre y estado de todo cliente; decisión del 12/10), engagement_wo_state (filtrada
  --        por los encargos visibles, con security_barrier) y fund_request_selectable_work_orders (cualquier empleado pide fondos
  --        contra cualquier OT aprobada). Una vista nueva sin security_invoker falla aquí: o se hace security_invoker o se
  --        agrega a esta lista con su justificación. La lista solo puede encoger o crecer con una decisión escrita.
  --     c) engagement_wo_state debe tener security_barrier (su filtro ES el mecanismo de seguridad).
  DECLARE
    v_acl     text;
    v_def     text;
    v_allowed text[] := ARRAY['clients_directory', 'engagement_wo_state', 'fund_request_selectable_work_orders'];
    v_one     text;
  BEGIN
    SELECT string_agg(c.relname || ':' || a.privilege_type || '->' || coalesce((SELECT rolname FROM pg_roles WHERE oid = a.grantee), 'PUBLIC'), ', ' ORDER BY c.relname)
      INTO v_acl
      FROM pg_class c, LATERAL aclexplode(c.relacl) a
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
       AND ((to_regrole('authenticated') IS NOT NULL AND a.grantee = to_regrole('authenticated')::oid AND a.privilege_type <> 'SELECT')
            OR (to_regrole('anon') IS NOT NULL AND a.grantee = to_regrole('anon')::oid)
            OR a.grantee = 0);
    IF v_acl IS NOT NULL THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — vistas de public con privilegios de más (authenticated solo SELECT; anon y PUBLIC nada): %', v_acl;
    END IF;

    SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO v_def
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
       AND coalesce(c.reloptions::text, '') !~ 'security_invoker=(true|on)'
       AND c.relname <> ALL (v_allowed);
    IF v_def IS NOT NULL THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — vistas del dueño (sin security_invoker) que no están en la lista de B4: % (hacerlas security_invoker o justificarlas en la lista)', v_def;
    END IF;
    FOREACH v_one IN ARRAY v_allowed LOOP
      IF to_regclass('public.' || v_one) IS NULL THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — la vista % de la lista de B4 ya no existe (retirarla de la lista)', v_one;
      END IF;
      IF coalesce((SELECT reloptions::text FROM pg_class WHERE oid = ('public.' || v_one)::regclass), '') ~ 'security_invoker=(true|on)' THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — la vista % ya es security_invoker (retirarla de la lista de B4)', v_one;
      END IF;
    END LOOP;

    IF coalesce((SELECT reloptions::text FROM pg_class WHERE oid = 'public.engagement_wo_state'::regclass), '') !~ 'security_barrier=(true|on)' THEN
      RAISE EXCEPTION 'CONVERGENCE FAIL — engagement_wo_state debe tener security_barrier (su filtro de visibilidad es el mecanismo de seguridad)';
    END IF;
  END;
  RAISE NOTICE 'PASS — B4: vistas de public con authenticated solo SELECT y anon sin nada; solo 3 vistas del dueño (lista cerrada); engagement_wo_state con security_barrier';

  -- 19. B5 (BAR-017, BAR-018 y lo que queda de BAR-008): privilegios de tablas y funciones de public. Cuatro reglas que impiden que reaparezca:
  --     a) anon no tiene ningún privilegio (de tabla, de columna ni vía PUBLIC) sobre relaciones de public, salvo SELECT de global_settings (la
  --        pantalla de login lee tres claves sin sesión). Antes de B5 conservaba INSERT/UPDATE/DELETE/TRUNCATE en 22 tablas con RLS: TRUNCATE
  --        no consulta la RLS (verificado: anon vació holidays en una transacción revertida).
  --     b) ninguna función de public es ejecutable por anon ni por PUBLIC: 37 respondían a una llamada anónima y doce eran del dueño sin guardia.
  --     c) authenticated no tiene TRUNCATE, REFERENCES, TRIGGER ni MAINTAIN en tablas (ningún flujo los usa y la RLS no los frena).
  --     d) toda función de public fija search_path.
  --     Se lee de relacl/proacl con aclexplode: no depende de la versión de PostgreSQL ni oculta los privilegios por columna.
  IF to_regrole('anon') IS NOT NULL AND to_regrole('authenticated') IS NOT NULL THEN
    DECLARE
      v_list text;
      v_anon oid := to_regrole('anon')::oid;
      v_auth oid := to_regrole('authenticated')::oid;
    BEGIN
      SELECT string_agg(c.relname || ':' || a.privilege_type, ', ' ORDER BY c.relname) INTO v_list
        FROM pg_class c, LATERAL aclexplode(c.relacl) a
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
         AND (a.grantee = 0 OR a.grantee = v_anon)
         AND NOT (c.relname = 'global_settings' AND a.privilege_type = 'SELECT' AND a.grantee = v_anon);
      IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — anon o PUBLIC con privilegios sobre relaciones de public (solo SELECT de global_settings): %', left(v_list, 400);
      END IF;
      SELECT string_agg(c.relname || '.' || at.attname, ', ') INTO v_list
        FROM pg_attribute at JOIN pg_class c ON c.oid = at.attrelid, LATERAL aclexplode(at.attacl) a
       WHERE c.relnamespace = 'public'::regnamespace AND at.attacl IS NOT NULL AND (a.grantee = 0 OR a.grantee = v_anon);
      IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — anon o PUBLIC con privilegios por columna en public: %', left(v_list, 400);
      END IF;
      SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.proname) INTO v_list
        FROM pg_proc p, LATERAL aclexplode(p.proacl) a
       WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p') AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR a.grantee = v_anon);
      IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — funciones de public ejecutables por anon o PUBLIC (REVOKE ALL ... FROM PUBLIC, anon): %', left(v_list, 400);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p') AND p.proacl IS NULL) THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — hay funciones de public con ACL implícita (EXECUTE para PUBLIC)';
      END IF;
      SELECT string_agg(c.relname || ':' || a.privilege_type, ', ' ORDER BY c.relname) INTO v_list
        FROM pg_class c, LATERAL aclexplode(c.relacl) a
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND a.grantee = v_auth
         AND a.privilege_type IN ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN');
      IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — authenticated con TRUNCATE/REFERENCES/TRIGGER/MAINTAIN en tablas de public: %', left(v_list, 400);
      END IF;
      SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_list FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
         AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%');
      IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'CONVERGENCE FAIL — funciones de public sin search_path fijo (BAR-018): %', left(v_list, 400);
      END IF;
    END;
    RAISE NOTICE 'PASS — B5: anon sin privilegios en public salvo SELECT de global_settings; ninguna función ejecutable por anon ni PUBLIC; authenticated sin TRUNCATE/REFERENCES/TRIGGER/MAINTAIN; search_path fijo en toda función';
  END IF;

  -- 20. B6: un auth_user_id no puede estar en dos fichas de staff (borradas o no) y la baja suelta el usuario. Indice UNIQUE sobre auth_user_id
  --     (auth_user_id IS NOT NULL) SIN excluir borradas, mas el trigger BEFORE UPDATE que suelta el usuario al dar de baja. Sin el trigger, el
  --     reingreso dejaba dos fichas con el mismo usuario y get_my_staff_id() (y otras 20 piezas, que no miran deleted_at) devolvia la BORRADA;
  --     un indice que excluyera a las borradas habria dado ese estado por bueno (revision del PR, Codex P1).
  IF NOT EXISTS (
       SELECT 1 FROM pg_index i
        WHERE i.indexrelid = to_regclass('public.idx_staff_auth_user_id_unique') AND i.indisunique
          AND pg_get_indexdef(i.indexrelid) LIKE '%(auth_user_id)%'
          AND pg_get_indexdef(i.indexrelid) LIKE '%auth_user_id IS NOT NULL%'
          AND pg_get_indexdef(i.indexrelid) NOT LIKE '%deleted_at%') THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — falta idx_staff_auth_user_id_unique (UNIQUE sobre staff.auth_user_id sin excluir borradas) o cambio de forma (B6)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.staff'::regclass AND tgname = 'trg_staff_release_auth_user_on_delete'
                    AND tgenabled = 'O' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'CONVERGENCE FAIL — falta el trigger trg_staff_release_auth_user_on_delete (la baja de staff debe soltar auth_user_id) o esta deshabilitado (B6)';
  END IF;
  RAISE NOTICE 'PASS — B6: idx_staff_auth_user_id_unique es UNIQUE sobre auth_user_id (borradas incluidas) y la baja suelta el usuario (trigger habilitado)';

  RAISE NOTICE 'SCHEMA CONVERGENCE: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
