-- Carril B, etapa B3c-3 del barrido de seguridad RLS: hr_manager y hr_analyst ven y administran TODOS los encargos
-- Administrativa, Capacitación y Calidad (funcion <> 1). Requisito del operador (12/10/2026), surgido de la revisión del PR.
-- Resumen y decisiones: docs/seguridad/registro-seguridad-rls.md. Idempotente (DROP POLICY IF EXISTS + CREATE; DROP + CREATE
-- de la función); va DESPUÉS de B3c.
--
-- Por qué hace falta: hr_manager y hr_analyst tienen engagement.create/read/update con alcance `assigned_engagements`
-- (20260826221706, 0817-180) y ninguno es gerente ni socio de estos encargos. Con la RLS de B3c solo leen y editan los que
-- ellos mismos crearon (políticas "creator read/update"), y la pantalla de detalle (EngagementEdit, por
-- list_portfolio_engagements, regla «solo lo que creé», 0828-185) tampoco los abre. Medido en Dev 2.0 con un HR simulado
-- dentro de un ROLLBACK, sobre 3 encargos administrativos: la lista (list_administrative_engagements) devuelve los 3, pero
-- hr_manager lee y edita 1 (el suyo) y hr_analyst 0.
--
-- Qué hace (alcance mínimo, solo funcion <> 1; los encargos de cliente (funcion = 1) NO cambian):
--   1. Política de lectura "engagements hr administrative read" (engagement.read) para hr_manager y hr_analyst.
--   2. Política de edición "engagements hr administrative update" (engagement.update). No hay borrado (engagement.delete
--      sigue siendo de admin) y la creación ya existía (política "engagements write insert" + create_engagement_with_code).
--   3. list_portfolio_engagements gana el bucket «hr_administrative» con la misma condición, para que Encargos y
--      EngagementEdit los abran. Es la ÚNICA modificación de la función: se copia VERBATIM de 20260902163000.
--   4. risk_supervisor (Supervisor de Riesgos) entra al bucket firm de list_portfolio_engagements: ve TODOS los encargos,
--      igual que risk_partner. Decisión del operador (26/10/2026): el área de Riesgos consulta los encargos pero no los
--      edita. Ya tenía engagement.read con alcance department (Carril B, 20261009120000), así que la RLS de engagements
--      ya le dejaba leerlos todos; solo la RPC lo dejaba en «solo lo que creé». Solo lectura porque NO tiene
--      engagement.update: ni "engagements write update" ni "creator update" lo dejan escribir, y EngagementForm queda
--      en readOnly (`!can("engagement.update")`).
--   5. hr_analyst (Analista de Talento Humano) deja de ver en list_portfolio_engagements los encargos de Cliente
--      (funcion 1/NULL) por cualquier bucket, incluido el de creador. Decisión del operador (27/10/2026): no crea ni ve
--      encargos de Cliente; la creación la cierra enforce_engagement_profile_scope() (20260826162100). La RLS de
--      engagements no cambia: "engagements read" (alcance assigned_engagements) sigue sirviendo a la hoja de horas.
--
-- El rol se resuelve con current_role_key() (SECURITY DEFINER), igual que la RPC de portafolio; los role_key van
-- hardcodeados por el mismo motivo que allí (sin nuevo permission_key/scope_key). Se evalúa una vez por consulta
-- ((SELECT ...)), no por fila. Las políticas son permisivas: se suman a las existentes, no las reemplazan.
-- Fuera de alcance: las OT de estos encargos (work_orders) y su equipo de asignaciones siguen con sus reglas.
--
-- 1116-239 (decisiones del operador 2026-11-20, bugs/1116-239/plan_v2.md): el Director deja de ver por sociedad los
-- encargos de Cliente y solo ve aquellos donde figura como Socio, Gerente o SQR (bucket 2b), de cualquier sociedad; el
-- bucket creator ya no se los abre. Sus no-Cliente siguen por sociedad. El Socio conserva su sociedad y suma, por el
-- mismo bucket 2b, los de Cliente de OTRA sociedad donde está asignado. La pantalla de Encargos separa las vistas
-- ("Mis encargos" / "Como SQR" / "Encargos de mi sociedad"). Ningún flujo de aprobación lee esta función.

DROP POLICY IF EXISTS "engagements hr administrative read" ON public.engagements;
CREATE POLICY "engagements hr administrative read" ON public.engagements
  FOR SELECT TO authenticated
  USING (
    -- 1110-220 (plan_v3, N19): Administrativa y Capacitación. Control de Calidad (3) no: TH lo ve solo si es su
    -- Gerente ("engagements read" por manager_id).
    funcion IN (0, 2)
    AND public.has_permission('engagement.read')
    AND (SELECT public.current_role_key()) IN ('hr_manager', 'hr_analyst')
  );

-- 1110-220 (plan_v3, N6): secretariat_head no entra en la de lectura: ve solo los encargos que gerencia
-- (bucket own_management de list_portfolio_engagements y "engagements read" por manager_id) y no edita.
--
-- 1110-220 (plan_v3, N10, decisión del operador 2026-11-11): "cada uno lo suyo". Gerente y Analista de TH VEN
-- todos los administrativos (política de lectura de arriba y bucket hr_administrative), pero EDITAN solo lo que
-- crearon o gerencian ("engagements creator update" / "engagements write update"). La política de edición
-- "engagements hr administrative update" que les abría TODOS los administrativos se retira; el DROP queda para
-- limpiar las bases que la tenían.
DROP POLICY IF EXISTS "engagements hr administrative update" ON public.engagements;

DROP FUNCTION IF EXISTS public.list_portfolio_engagements();

CREATE FUNCTION public.list_portfolio_engagements() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH caller AS (
    SELECT public.get_my_staff_id() AS staff_id,
           public.current_role_key() AS role_key
  ),
  caller_staff AS (
    SELECT s.society_id
      FROM public.staff s, caller c
     WHERE s.staff_id = c.staff_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'engagement_id',              e.engagement_id,
        'client_id',                  e.client_id,
        'engagement_name',            e.engagement_name,
        'engagement_code',            e.engagement_code,
        'partner_id',                 e.partner_id,
        'manager_id',                 e.manager_id,
        'status',                     e.status,
        'start_date',                 e.start_date,
        'end_date',                   e.end_date,
        'created_at',                 e.created_at,
        'work_order_required',        e.work_order_required,
        'activity_required',          e.activity_required,
        'is_internal',                e.is_internal,
        'approval_required',          e.approval_required,
        'oficina',                    e.oficina,
        'practica',                   e.practica,
        'anio_fiscal',                e.anio_fiscal,
        'funcion',                    e.funcion,
        'partner_approval_status',    e.partner_approval_status,  -- 1110-220 plan_v5: estado de un no-Cliente sin OT
        'partner_approval_reason',    e.partner_approval_reason,
        'partner_approval_legacy_source', e.partner_approval_legacy_source,
        'fecha_cierre',               e.fecha_cierre,
        'anio_fiscal_override',       e.anio_fiscal_override,
        'sqr_id',                     e.sqr_id,
        'encargado_id',               e.encargado_id,
        'specialist_it_id',           e.specialist_it_id,
        'specialist_tax_id',          e.specialist_tax_id,
        'contract_file_path',         e.contract_file_path,
        'contract_date',              e.contract_date,            -- 2026-12-22: fecha del contrato (Cobranzas)
        'created_by_staff_id',        e.created_by_staff_id,
        'engagement_state_override',  e.engagement_state_override,
        'taxonomy_id',                e.taxonomy_id,
        'society_id',                 e.society_id,
        'client', jsonb_build_object(
          'client_id',          c.client_id,
          'client_legal_name',  c.client_legal_name
        ),
        'partner',        CASE WHEN sp.staff_id   IS NULL THEN NULL ELSE to_jsonb(sp)   END,
        'manager',        CASE WHEN sm.staff_id   IS NULL THEN NULL ELSE to_jsonb(sm)   END,
        'sqr',            CASE WHEN sq.staff_id   IS NULL THEN NULL ELSE to_jsonb(sq)   END,
        'encargado',      CASE WHEN se.staff_id   IS NULL THEN NULL ELSE to_jsonb(se)   END,
        'specialist_it',  CASE WHEN sit.staff_id  IS NULL THEN NULL ELSE to_jsonb(sit)  END,
        'specialist_tax', CASE WHEN stax.staff_id IS NULL THEN NULL ELSE to_jsonb(stax) END,
        'society',        CASE WHEN soc.society_id IS NULL THEN NULL ELSE jsonb_build_object(
          'society_id',  soc.society_id,
          'name',        soc.name,
          'is_active',   soc.is_active,
          'created_at',  soc.created_at
        ) END,
        'work_order',     CASE WHEN wo.engagement_id IS NULL THEN NULL ELSE jsonb_build_object(
          'approval_status', wo.approval_status,
          'approved_at',     wo.approved_at,
          'risk_status',     wo.risk_status
        ) END
      )
      ORDER BY e.created_at DESC NULLS LAST, e.engagement_id
    ),
    '[]'::jsonb
  )
    FROM public.engagements e
    CROSS JOIN caller
    LEFT JOIN caller_staff cs ON true
    JOIN public.clients c ON c.client_id = e.client_id
    LEFT JOIN (SELECT staff_id, first_name, last_name, short_name, initials, category_id, city, is_active FROM public.staff) sp   ON sp.staff_id   = e.partner_id
    LEFT JOIN (SELECT staff_id, first_name, last_name, short_name, initials, category_id, city, is_active FROM public.staff) sm   ON sm.staff_id   = e.manager_id
    LEFT JOIN (SELECT staff_id, first_name, last_name, short_name, initials, category_id, city, is_active FROM public.staff) sq   ON sq.staff_id   = e.sqr_id
    LEFT JOIN (SELECT staff_id, first_name, last_name, short_name, initials, category_id, city, is_active FROM public.staff) se   ON se.staff_id   = e.encargado_id
    LEFT JOIN (SELECT staff_id, first_name, last_name, short_name, initials, category_id, city, is_active FROM public.staff) sit  ON sit.staff_id  = e.specialist_it_id
    LEFT JOIN (SELECT staff_id, first_name, last_name, short_name, initials, category_id, city, is_active FROM public.staff) stax ON stax.staff_id = e.specialist_tax_id
    LEFT JOIN public.society soc ON soc.society_id = e.society_id
    LEFT JOIN public.work_orders wo ON wo.engagement_id = e.engagement_id
   WHERE ((public.has_permission('engagement.read')
     AND (
       -- 1. firm: ve todos los encargos. risk_supervisor lee todos y no edita (1110-220 plan_v3: sin engagement.update).
       caller.role_key IN ('admin', 'it_security_manager', 'senior_partner', 'risk_partner', 'risk_supervisor')
       -- 2. own_society: mismos encargos de SU sociedad, incluidos los creados por otros.
       --    1116-239: el Director ya no entra por sociedad a los encargos de Cliente (funcion 1/NULL);
       --    conserva la sociedad solo para los no-Cliente (sin cambio de alcance).
       OR (e.society_id IS NOT NULL
           AND e.society_id = cs.society_id
           AND (caller.role_key IN ('partner', 'sqr')
                OR (caller.role_key = 'director' AND COALESCE(e.funcion, 1) <> 1)))
       -- 2b. own_assignment (1116-239): Socio y Director ven los encargos de Cliente donde figuran
       --     como Socio, Gerente o SQR, de cualquier sociedad. La pantalla de Encargos separa los de
       --     SQR en su propia pestaña ("Como SQR"); ser SQR no da edición (canEditEngagement).
       OR (caller.role_key IN ('partner', 'director')
           AND COALESCE(e.funcion, 1) = 1
           AND caller.staff_id IS NOT NULL
           AND caller.staff_id IN (e.partner_id, e.manager_id, e.sqr_id))
       -- 3. own_management: donde figura como manager_id, incluidos los creados por otros.
       OR (caller.role_key IN ('manager', 'ita_manager', 'tax_manager', 'hr_manager', 'secretariat_head')
           AND caller.staff_id IS NOT NULL
           AND e.manager_id = caller.staff_id)
       -- 3b. hr_administrative (B3c-3): hr_manager y hr_analyst administran TODOS los encargos Administrativa,
       --     Capacitación y Calidad (funcion <> 1), incluidos los creados por otros. Espejo exacto de las políticas
       --     "engagements hr administrative read/update": esta lista nunca debe mostrar lo que la RLS no deja leer.
       --     1110-220 (plan_v3, N6): secretariat_head NO está; ve solo lo que gerencia (bucket 3).
       --     1110-220 (plan_v3, N19): sin Control de Calidad (3): ese lo ve solo quien figura en él (buckets 3 y 4).
       OR (caller.role_key IN ('hr_manager', 'hr_analyst') AND e.funcion IN (0, 2))
       -- 3c. accounting_administrative (1110-220): el Gerente de Contabilidad VE los encargos no-Cliente de SU
       --     sociedad, igual que ya los lee por RLS (engagement.read department + "society scope" restrictiva), para
       --     que la ficha abra lo que lista Encargos Administrativos. Solo lectura: no está en "hr administrative
       --     update" y desde plan_v3 no edita encargos no-Cliente (can_write_administrative_work). La sociedad la recorta el filtro is_society_scoped_role() de abajo.
       OR (caller.role_key = 'accounting_manager' AND e.funcion IN (0, 2))  -- N19: sin Control de Calidad
       -- 3e. accounting_client (2026-12-16): el Gerente de Contabilidad y Cobranzas ven los encargos de Cliente de SU
       --     sociedad ("Encargos del Cliente" les salía vacía). Ya los leían por RLS; la sociedad la recorta el filtro
       --     is_society_scoped_role() de abajo. Solo lectura: no tienen engagement.update.
       OR (caller.role_key IN ('accounting_manager', 'collections_analyst') AND COALESCE(e.funcion, 1) = 1)
       -- 4. creator: cualquier rol ve lo que creó (paridad con la policy "engagements creator read").
       --    1116-239: salvo el Director en encargos de Cliente, que solo ve donde está asignado.
       OR (caller.staff_id IS NOT NULL AND e.created_by_staff_id = caller.staff_id
           AND NOT (caller.role_key = 'director' AND COALESCE(e.funcion, 1) = 1))
     ))
       -- 3d. hours_approver (1110-220 plan_v5): el Aprobador de horas ve su no-Cliente aunque su rol no tenga
       --     engagement.read (senior, ita_senior, tax_senior), sin lista de roles. Paridad con la política "engagements
       --     hours approver read" (cero_05). Solo lectura: ser Aprobador no da edición.
       --     Y el Socio del no-Cliente aunque sea de OTRA sociedad (lo crea TH de su sociedad y el Socio puede ser de la
       --     otra): el bucket own_society solo le mostraba los de su sociedad y no podía abrir el encargo que tiene que
       --     aprobar. La RLS ("engagements read", asignado) ya se lo dejaba leer.
       OR (COALESCE(e.funcion, 1) <> 1 AND caller.staff_id IS NOT NULL
           AND caller.staff_id IN (e.manager_id, e.partner_id)))
     -- 5. hr_analyst no ve encargos de Cliente (funcion 1, o NULL legacy que se lee como Cliente) por
     --    NINGÚN bucket, tampoco los que haya creado antes de que enforce_engagement_profile_scope() se lo
     --    impidiera. Decisión del operador (27/10/2026): solo crea y gestiona Administrativa/Capacitación/Calidad.
     --    1110-220 (plan_v3, N9): hr_manager igual.
     AND (COALESCE(caller.role_key, '') NOT IN ('hr_analyst', 'hr_manager') OR COALESCE(e.funcion, 1) <> 1)
     -- 6. Alcance por sociedad (2026-10-28): Contabilidad y Cobranzas solo ven encargos de su sociedad, por cualquier bucket
     --    (hoy solo les aplica el de creador). Espejo de la RESTRICTIVE "society scope" de engagements (d1).
     AND (NOT public.is_society_scoped_role() OR e.society_id = cs.society_id)
$$;

COMMENT ON FUNCTION public.list_portfolio_engagements() IS 'BUG 0828-185 + B3c-3: encargos visibles en Encargos.tsx/EngagementEdit.tsx/ClientEngagementsTable.tsx bajo la regla "por ahora, solo lo que creé", salvo los roles firm-wide (todos; risk_supervisor incluido, solo lectura), own_society/own_management (partner/sqr/director por sociedad; manager/ita_manager/tax_manager/hr_manager/secretariat_head por manager_id) y hr_administrative (hr_manager/hr_analyst: todos los encargos con funcion <> 1, espejo de la politica "engagements hr administrative read"; solo lectura: cada uno edita lo que creo o gerencia; secretariat_head ve solo lo que gerencia, 1110-220 plan_v3), accounting_administrative (accounting_manager: encargos con funcion <> 1 de su sociedad, solo lectura; 1110-220), accounting_client (accounting_manager/collections_analyst: encargos de Cliente de su sociedad, solo lectura; 2026-12-16). hr_analyst y hr_manager nunca ven encargos de Cliente (funcion 1/NULL), ni los que crearon. 1116-239: partner y director ven además los encargos de Cliente donde figuran como partner_id, manager_id o sqr_id, de cualquier sociedad; el director ya no ve por sociedad los de Cliente ni los que solo creó; sus no-Cliente siguen por sociedad. Buckets HARDCODEADOS por role_key, sin nuevo permission_key/scope_key. NO reemplaza is_assigned_to_engagement()/is_assigned_to_client() ni la policy "engagements read": nunca debe ampliarse a firm-wide sin pasar por la RLS real.';

-- anon: el DROP + CREATE devuelve los privilegios por defecto de Supabase (EXECUTE a anon); la función no tiene uso
-- sin sesión (sin auth.uid() no devuelve filas), así que se retira aquí en vez de esperar a B5.
REVOKE ALL ON FUNCTION public.list_portfolio_engagements() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_portfolio_engagements() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_portfolio_engagements() TO service_role;
