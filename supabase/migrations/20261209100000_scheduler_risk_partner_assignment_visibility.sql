-- FIX scheduler / risk_partner: el Socio de Riesgos entra al Scheduler (PR #468).
--
-- La pantalla L2 lee `engagement_assignments` y `wo_staffing_requirements*` con el cliente del
-- navegador (no por la Edge Function con service key), así que la RLS decide qué filas llegan al
-- Gantt. Esas tres políticas de lectura delegan en `has_firmwide_assignment_visibility()`, cuya
-- lista de roles no incluía `risk_partner`: la página abría (gate de la Edge Function) pero el
-- cronograma salía vacío en los encargos donde no figura como Socio, Gerente ni miembro.
--
-- Solo se agrega `risk_partner` a la lista: mismo alcance firmwide que `partner`/`senior_partner`
-- y que su `engagement.read` firm-wide. Las políticas de escritura (`ea_team_*`, `ea_admin_manage`)
-- no usan esta función y no cambian. CREATE OR REPLACE conserva dueño y grants (EXECUTE solo para
-- authenticated, ver rls-engagement-assignments-d5.sql).

CREATE OR REPLACE FUNCTION public.has_firmwide_assignment_visibility() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_roles
    WHERE user_id = auth.uid()
      AND role_key IN ('admin', 'senior_partner', 'partner', 'risk_partner', 'director')
  )
$$;
