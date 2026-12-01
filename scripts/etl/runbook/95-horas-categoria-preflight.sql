-- Paso 95 (presupuesto de horas por categoría, opción D): inventario de SOLO LECTURA. También lo incluye la transacción de escritura
-- (\ir) después de tomar sus candados, para medir el mismo estado antes y después. Entrada: -v h95_scope='["2026.11.128",...]' (los 71 COT).
-- Salida estándar con psql -qAt: una línea JSON {inventory, inventory_md5, checks}. Los errores van a stderr.
\if :{?h95_in_transaction}
\else
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
  \set h95_slot last
\endif
SET LOCAL search_path = pg_catalog, pg_temp, public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle TO 'ISO, YMD';

SELECT set_config('ems.h95_scope', :'h95_scope', true) AS input_scope \gset

DO $$
BEGIN
  IF current_user <> 'postgres' OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'HORAS95: se requiere una sesión postgres sin claims';
  END IF;
END $$;

-- inventory = estado que la corrección modifica (lo que se aprueba y se compara bajo candado); checks = precondiciones y huellas de lo que NO debe cambiar.
SELECT set_config('ems.h95_' || :'h95_slot', (
WITH
  audit AS (SELECT practica_id FROM public.practicas WHERE code = 1),
  scope AS (SELECT t.cot FROM jsonb_array_elements_text(current_setting('ems.h95_scope')::jsonb) AS t(cot)),
  eng AS (
    SELECT s.cot, e.engagement_id, e.sqr_id, e.engagement_state_override AS override_state
    FROM scope s JOIN public.engagements e ON e.practica = 1 AND regexp_replace(e.engagement_name, '^.* - ', '') = s.cot
  ),
  wo AS (
    SELECT eng.cot, eng.engagement_id, eng.sqr_id, eng.override_state, w.wo_id, w.approval_status, w.currency, w.adjustment_amount
    FROM eng JOIN public.work_orders w USING (engagement_id)
  ),
  ws AS (
    SELECT wo.cot, h.id AS worksheet_id, h.status AS worksheet_status
    FROM wo JOIN public.activity_worksheets h ON h.engagement_id = wo.engagement_id
  ),
  lines AS (
    SELECT wo.cot, b.wo_line_id, b.wo_id, b.category_id, c.category_name, b.budgeted_hours, b.standard_rate, c.practica_id
    FROM wo JOIN public.wo_budget_lines b USING (wo_id) JOIN public.categories c USING (category_id)
  ),
  cells AS (
    SELECT ws.cot, k.id, k.worksheet_id, k.category_id, c.category_name, k.activity_id, a.activity_code, k.budget_hours, k.created_at, k.updated_at, c.practica_id
    FROM ws JOIN public.activity_worksheet_cells k ON k.worksheet_id = ws.worksheet_id
    JOIN public.categories c ON c.category_id = k.category_id JOIN public.activity_codes a ON a.activity_id = k.activity_id
  ),
  executed AS (
    SELECT wo.cot, c.category_name AS person_category, sum(t.hours_logged) AS hours,
           (SELECT l.standard_rate::text FROM lines l WHERE l.wo_id = wo.wo_id AND l.category_id = s.category_id LIMIT 1) AS line_rate
    FROM wo JOIN public.time_entries t ON t.engagement_id = wo.engagement_id
    JOIN public.staff s ON s.staff_id = t.staff_id JOIN public.categories c ON c.category_id = s.category_id
    GROUP BY wo.cot, wo.wo_id, c.category_name, s.category_id
  ),
  inv AS (
    SELECT jsonb_build_object(
      'scope', (SELECT jsonb_agg(cot ORDER BY cot) FROM scope),
      'catalog', jsonb_build_object(
        'audit_practice', (SELECT practica_id FROM audit),
        'categories', (SELECT jsonb_object_agg(category_name, category_id) FROM public.categories WHERE practica_id = (SELECT practica_id FROM audit)),
        'activities', (SELECT jsonb_object_agg(activity_code, activity_id) FROM public.activity_codes WHERE practica_id = (SELECT practica_id FROM audit))
      ),
      'wo', (SELECT coalesce(jsonb_agg(jsonb_build_object('cot', cot, 'engagement_id', engagement_id, 'wo_id', wo_id, 'approval_status', approval_status,
               'currency', currency, 'adjustment_amount', adjustment_amount::text, 'override', CASE WHEN override_state IN (4, 7) THEN NULL ELSE override_state END, 'has_sqr_id', sqr_id IS NOT NULL) ORDER BY cot, wo_id), '[]') FROM wo),
      'worksheets', (SELECT coalesce(jsonb_agg(jsonb_build_object('cot', cot, 'worksheet_id', worksheet_id, 'status', worksheet_status) ORDER BY cot, worksheet_id), '[]') FROM ws),
      'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('cot', cot, 'wo_line_id', wo_line_id, 'wo_id', wo_id, 'category_id', category_id, 'category', category_name,
               'hours', budgeted_hours::text, 'rate', standard_rate::text) ORDER BY cot, category_name, wo_line_id), '[]') FROM lines),
      'cells', (SELECT coalesce(jsonb_agg(jsonb_build_object('cot', cot, 'id', id, 'worksheet_id', worksheet_id, 'category_id', category_id, 'category', category_name,
               'activity_id', activity_id, 'activity', activity_code, 'hours', budget_hours::text, 'created_at', created_at::text, 'updated_at', updated_at::text)
               ORDER BY cot, category_name, activity_code, id), '[]') FROM cells)
    ) AS body
  ),
  chk AS (
    SELECT jsonb_build_object(
      'database', current_database(),
      'missing_cots', (SELECT coalesce(jsonb_agg(s.cot ORDER BY s.cot), '[]') FROM scope s WHERE NOT EXISTS (SELECT 1 FROM eng WHERE eng.cot = s.cot)),
      'duplicate_cots', (SELECT coalesce(jsonb_agg(cot ORDER BY cot), '[]') FROM (SELECT cot FROM eng GROUP BY cot HAVING count(*) > 1) d),
      'wo_not_one', (SELECT coalesce(jsonb_agg(s.cot ORDER BY s.cot), '[]') FROM scope s WHERE (SELECT count(*) FROM wo WHERE wo.cot = s.cot) <> 1),
      'worksheet_not_one', (SELECT coalesce(jsonb_agg(s.cot ORDER BY s.cot), '[]') FROM scope s WHERE (SELECT count(*) FROM ws WHERE ws.cot = s.cot) <> 1),
      'wo_not_approved', (SELECT count(*) FROM wo WHERE approval_status <> 'Approved'),
      'worksheet_not_approved', (SELECT count(*) FROM ws WHERE worksheet_status <> 'approved'),
      'override_finalized', (SELECT count(*) FROM wo WHERE override_state = 7),
      'finalized_cots', (SELECT coalesce(jsonb_agg(cot ORDER BY cot), '[]') FROM wo WHERE override_state = 7),
      'non_audit_categories', (SELECT (SELECT count(*) FROM lines WHERE practica_id IS DISTINCT FROM (SELECT practica_id FROM audit))
                                    + (SELECT count(*) FROM cells WHERE practica_id IS DISTINCT FROM (SELECT practica_id FROM audit))),
      'duplicate_lines', (SELECT count(*) FROM (SELECT wo_id, category_id FROM lines GROUP BY 1, 2 HAVING count(*) > 1) d),
      'paso90', jsonb_build_object(
        'practicas_2_7_inactive', (SELECT count(*) FROM public.practicas WHERE code BETWEEN 2 AND 7 AND NOT is_active),
        'practicas_0_1_active', (SELECT count(*) FROM public.practicas WHERE code IN (0, 1) AND is_active),
        'jauregui_inactive', EXISTS (SELECT 1 FROM public.society WHERE name = 'Ruizmier Jauregui S.R.L.' AND NOT is_active),
        'pelaez_active', EXISTS (SELECT 1 FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.' AND is_active),
        'engagements_jauregui', (SELECT count(*) FROM public.engagements e JOIN public.society s USING (society_id) WHERE s.name = 'Ruizmier Jauregui S.R.L.'),
        'engagements_practica_2_7', (SELECT count(*) FROM public.engagements WHERE practica BETWEEN 2 AND 7)
      ),
      'audit_ots_outside_scope', (SELECT coalesce(jsonb_agg(regexp_replace(e.engagement_name, '^.* - ', '') || ' [' || w.approval_status || ']' ORDER BY e.engagement_name), '[]')
                                  FROM public.engagements e JOIN public.work_orders w USING (engagement_id)
                                  WHERE e.practica = 1 AND NOT EXISTS (SELECT 1 FROM eng WHERE eng.engagement_id = e.engagement_id)),
      'sqr_category_with_hours', (SELECT count(*) FROM public.time_entries t JOIN public.staff s ON s.staff_id = t.staff_id
                                  JOIN public.categories c ON c.category_id = s.category_id
                                  WHERE c.category_name = 'SQR' AND c.practica_id = (SELECT practica_id FROM audit) AND t.engagement_id IN (SELECT engagement_id FROM eng)),
      'triggers', (SELECT md5(coalesce(string_agg(tgrelid::regclass::text || ':' || tgname || ':' || tgenabled::text, '|' ORDER BY tgrelid::regclass::text, tgname), ''))
                   FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text IN ('wo_budget_lines', 'activity_worksheet_cells', 'activity_worksheets', 'work_orders', 'time_entries')),
      'hashes', jsonb_build_object(
        'work_orders', (SELECT md5(coalesce(string_agg(to_jsonb(w)::text, '' ORDER BY w.wo_id), '')) FROM public.work_orders w WHERE w.wo_id IN (SELECT wo_id FROM wo)),
        'worksheets', (SELECT md5(coalesce(string_agg(to_jsonb(h)::text, '' ORDER BY h.id), '')) FROM public.activity_worksheets h WHERE h.id IN (SELECT worksheet_id FROM ws)),
        'time_entries', (SELECT md5(coalesce(string_agg(to_jsonb(t)::text, '' ORDER BY t.time_id), '')) FROM public.time_entries t WHERE t.engagement_id IN (SELECT engagement_id FROM eng)),
        'installments', (SELECT md5(coalesce(string_agg(to_jsonb(i)::text, '' ORDER BY i.installment_id), '')) FROM public.wo_payment_installments i WHERE i.wo_id IN (SELECT wo_id FROM wo)),
        'valuation', (SELECT md5(coalesce(string_agg(cot || ':' || person_category || ':' || hours || ':' || coalesce(line_rate, '-'), '|' ORDER BY cot, person_category), '')) FROM executed)
      ),
      'executed_hours', (SELECT coalesce(sum(hours), 0)::text FROM executed)
    ) AS body
  )
SELECT jsonb_build_object('inventory', inv.body, 'inventory_md5', md5(inv.body::text), 'checks', chk.body)::text FROM inv, chk
), true) AS stored \gset

\if :{?h95_in_transaction}
\else
  SELECT current_setting('ems.h95_last');
  ROLLBACK;
\endif
