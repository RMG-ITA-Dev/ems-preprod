-- Paso 95: presupuesto de horas por categoría (legacy_casillas_v1, opción D), UNA transacción. Se ejecuta con el envoltorio revisado 95-horas-categoria.sh.
-- Entradas: -v mode=rehearse|apply · h95_scope (JSON con los 71 COT) · h95_inv_md5 (inventario aprobado) · h95_target_sql (objetivo generado por
-- horas-categoria.mjs report) · h95_exp (conteos esperados, JSON). Con ON_ERROR_STOP cualquier error termina la sesión y la base revierte todo.
-- Opción D: las líneas que se quedan sin horas se CONSERVAN con 0 h y su tarifa; la única línea nueva es SQR (tarifa de la línea Socio). No toca
-- work_orders ni activity_worksheets, no desactiva triggers y corre como postgres sin claims (igual que el paso 90).
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '5min';
SET LOCAL search_path = pg_catalog, pg_temp, public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle TO 'ISO, YMD';

SELECT set_config('ems.h95_inv_md5', :'h95_inv_md5', true) AS approved_inventory,
       set_config('ems.h95_exp', :'h95_exp', true) AS expected_counts,
       set_config('ems.h95_req_p90', :'h95_req_p90', true) AS require_paso90,
       :'mode' IN ('apply', 'rehearse') AS valid_mode,
       :'mode' = 'apply' AS commit_it
\gset

\if :valid_mode
DO $$
BEGIN
  IF current_user <> 'postgres' OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'HORAS95: se requiere una sesión postgres sin claims';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ems:runbook:95-horas-categoria', 0)) THEN
    RAISE EXCEPTION 'HORAS95: otra sesión tiene el candado del paso 95';
  END IF;
END $$;

-- Candados sobre todo lo que la corrección escribe y sobre lo que las huellas leen: nadie cambia nada entre la medición «antes» y la «después».
LOCK TABLE public.wo_budget_lines, public.activity_worksheet_cells, public.activity_worksheets, public.work_orders,
  public.engagements, public.time_entries, public.staff, public.wo_payment_installments, public.categories
  IN SHARE ROW EXCLUSIVE MODE;

\set h95_in_transaction true
\set h95_slot before
\ir 95-horas-categoria-preflight.sql

-- Precondiciones medidas bajo candado y estado aprobado.
DO $$
DECLARE
  before_state jsonb := current_setting('ems.h95_before')::jsonb;
  c jsonb := before_state -> 'checks';
  p90 jsonb := c -> 'paso90';
BEGIN
  IF before_state ->> 'inventory_md5' IS DISTINCT FROM current_setting('ems.h95_inv_md5') THEN
    RAISE EXCEPTION 'HORAS95: el estado cambió desde el preflight aprobado (md5 % frente a %)', before_state ->> 'inventory_md5', current_setting('ems.h95_inv_md5');
  END IF;
  IF jsonb_array_length(c -> 'missing_cots') > 0 OR jsonb_array_length(c -> 'duplicate_cots') > 0 OR jsonb_array_length(c -> 'wo_not_one') > 0
     OR jsonb_array_length(c -> 'worksheet_not_one') > 0 THEN
    RAISE EXCEPTION 'HORAS95: COT del manifiesto sin encargo, con más de uno, o sin exactamente una OT y una hoja: %', c;
  END IF;
  IF (c ->> 'wo_not_approved')::int <> 0 OR (c ->> 'worksheet_not_approved')::int <> 0 OR (c ->> 'override_finalized')::int <> 0
     OR (c ->> 'non_audit_categories')::int <> 0 OR (c ->> 'duplicate_lines')::int <> 0 OR (c ->> 'sqr_category_with_hours')::int <> 0 THEN
    RAISE EXCEPTION 'HORAS95: precondición incumplida (OT no aprobada, hoja no aprobada, encargo finalizado, categoría ajena a Auditoría, línea duplicada o categoría SQR con horas): %', c;
  END IF;
  -- h95_req_p90 = 1 en Test y producción; 0 solo en local (la base local no es un clon de producción: no admite el paso 90 y conserva Jauregui, que esta corrección no toca).
  IF current_setting('ems.h95_req_p90') = '1' AND ((p90 ->> 'practicas_2_7_inactive')::int <> 6 OR (p90 ->> 'practicas_0_1_active')::int <> 2 OR NOT (p90 ->> 'jauregui_inactive')::boolean
     OR NOT (p90 ->> 'pelaez_active')::boolean OR (p90 ->> 'engagements_jauregui')::int <> 0 OR (p90 ->> 'engagements_practica_2_7')::int <> 0) THEN
    RAISE EXCEPTION 'HORAS95: el paso 90 (baja de Jauregui) no está aplicado en esta base: %', p90;
  END IF;
END $$;

-- Ruta sin espacios ni comillas (la valida el envoltorio): psql no quita las comillas de :'var' en \i.
\i :h95_target_sql

CREATE TEMP TABLE t_scope ON COMMIT DROP AS
  SELECT s.cot, w.wo_id, h.id AS worksheet_id
  FROM jsonb_array_elements_text(current_setting('ems.h95_scope')::jsonb) AS s(cot)
  JOIN public.engagements e ON e.practica = 1 AND regexp_replace(e.engagement_name, '^.* - ', '') = s.cot
  JOIN public.work_orders w ON w.engagement_id = e.engagement_id
  JOIN public.activity_worksheets h ON h.engagement_id = e.engagement_id;
CREATE TEMP TABLE t_cat ON COMMIT DROP AS
  SELECT category_id, category_name FROM public.categories WHERE practica_id = (SELECT practica_id FROM public.practicas WHERE code = 1);
CREATE TEMP TABLE t_act ON COMMIT DROP AS
  SELECT activity_id, activity_code FROM public.activity_codes WHERE practica_id = (SELECT practica_id FROM public.practicas WHERE code = 1);
CREATE TEMP TABLE t_before ON COMMIT DROP AS
  SELECT s.cot, coalesce(sum(b.budgeted_hours), 0) AS hours, coalesce(sum(b.budgeted_hours * b.standard_rate), 0) AS fee
  FROM t_scope s LEFT JOIN public.wo_budget_lines b ON b.wo_id = s.wo_id GROUP BY s.cot;

DO $$
DECLARE
  n_scope int; n_distinct int; n_bad int;
BEGIN
  SELECT count(*), count(DISTINCT cot) INTO n_scope, n_distinct FROM t_scope;
  IF n_scope <> (current_setting('ems.h95_exp')::jsonb ->> 'ot')::int OR n_distinct <> n_scope THEN
    RAISE EXCEPTION 'HORAS95: el alcance tiene % filas y % COT distintos; se esperaban %', n_scope, n_distinct, current_setting('ems.h95_exp')::jsonb ->> 'ot';
  END IF;
  -- Toda categoría y actividad del objetivo existe en Auditoría, y el objetivo cubre exactamente los COT del alcance.
  SELECT count(*) INTO n_bad FROM t_lines t WHERE NOT EXISTS (SELECT 1 FROM t_cat c WHERE c.category_name = t.category) OR NOT EXISTS (SELECT 1 FROM t_scope s WHERE s.cot = t.cot);
  IF n_bad > 0 THEN RAISE EXCEPTION 'HORAS95: % líneas del objetivo con categoría o COT desconocidos', n_bad; END IF;
  SELECT count(*) INTO n_bad FROM t_cells t WHERE NOT EXISTS (SELECT 1 FROM t_cat c WHERE c.category_name = t.category)
    OR NOT EXISTS (SELECT 1 FROM t_act a WHERE a.activity_code = t.activity) OR NOT EXISTS (SELECT 1 FROM t_scope s WHERE s.cot = t.cot);
  IF n_bad > 0 THEN RAISE EXCEPTION 'HORAS95: % celdas del objetivo con categoría, actividad o COT desconocidos', n_bad; END IF;
  -- Solo SQR puede ser una línea nueva (la tarifa de cualquier otra categoría nueva no se puede heredar con seguridad en SQL).
  SELECT count(*) INTO n_bad FROM t_lines t JOIN t_scope s USING (cot) JOIN t_cat c ON c.category_name = t.category
    WHERE t.category <> 'SQR' AND NOT EXISTS (SELECT 1 FROM public.wo_budget_lines b WHERE b.wo_id = s.wo_id AND b.category_id = c.category_id);
  IF n_bad > 0 THEN RAISE EXCEPTION 'HORAS95: % líneas nuevas distintas de SQR; este paso solo crea SQR', n_bad; END IF;
  -- D7: cada OT con SQR tiene una línea Socio con tarifa > 0 de la que heredar.
  SELECT count(*) INTO n_bad FROM t_lines t JOIN t_scope s USING (cot)
    WHERE t.category = 'SQR' AND NOT EXISTS (SELECT 1 FROM public.wo_budget_lines b JOIN t_cat c USING (category_id)
                                              WHERE b.wo_id = s.wo_id AND c.category_name = 'Socio' AND b.standard_rate > 0);
  IF n_bad > 0 THEN RAISE EXCEPTION 'HORAS95: % OT con SQR sin línea Socio de tarifa > 0 (D7)', n_bad; END IF;
END $$;

-- 1) Líneas: se actualizan en sitio (conservan wo_line_id, tarifa y created_at). Lo que el objetivo no nombra queda en 0 h (opción D).
WITH u AS (
  UPDATE public.wo_budget_lines b
  SET budgeted_hours = coalesce((SELECT t.hours FROM t_lines t WHERE t.cot = s.cot AND t.category = c.category_name), 0)
  FROM t_scope s, t_cat c
  WHERE b.wo_id = s.wo_id AND b.category_id = c.category_id
    AND b.budgeted_hours IS DISTINCT FROM coalesce((SELECT t.hours FROM t_lines t WHERE t.cot = s.cot AND t.category = c.category_name), 0)
  RETURNING 1
) SELECT count(*) AS n_line_updates FROM u \gset

-- 2) Línea SQR nueva, con la tarifa de la línea Socio de la OT (D7). NOT EXISTS: no hay UNIQUE (wo_id, category_id).
WITH i AS (
  INSERT INTO public.wo_budget_lines (wo_line_id, wo_id, category_id, budgeted_hours, standard_rate)
  SELECT gen_random_uuid(), s.wo_id, c.category_id, t.hours, soc.standard_rate
  FROM t_lines t JOIN t_scope s USING (cot) JOIN t_cat c ON c.category_name = t.category
  JOIN public.wo_budget_lines soc ON soc.wo_id = s.wo_id AND soc.category_id = (SELECT category_id FROM t_cat WHERE category_name = 'Socio')
  WHERE t.category = 'SQR' AND NOT EXISTS (SELECT 1 FROM public.wo_budget_lines x WHERE x.wo_id = s.wo_id AND x.category_id = c.category_id)
  RETURNING 1
) SELECT count(*) AS n_line_inserts FROM i \gset

-- 3) Celdas por diferencia (UNIQUE (worksheet_id, category_id, activity_id)): se actualizan, se borran las que el objetivo no tiene y se insertan las que faltan.
WITH u AS (
  UPDATE public.activity_worksheet_cells k SET budget_hours = t.hours
  FROM t_scope s, t_cells t, t_cat c, t_act a
  WHERE k.worksheet_id = s.worksheet_id AND t.cot = s.cot AND c.category_name = t.category AND a.activity_code = t.activity
    AND k.category_id = c.category_id AND k.activity_id = a.activity_id AND k.budget_hours IS DISTINCT FROM t.hours
  RETURNING 1
) SELECT count(*) AS n_cell_updates FROM u \gset

WITH d AS (
  DELETE FROM public.activity_worksheet_cells k USING t_scope s
  WHERE k.worksheet_id = s.worksheet_id
    AND NOT EXISTS (SELECT 1 FROM t_cells t JOIN t_cat c ON c.category_name = t.category JOIN t_act a ON a.activity_code = t.activity
                    WHERE t.cot = s.cot AND c.category_id = k.category_id AND a.activity_id = k.activity_id)
  RETURNING 1
) SELECT count(*) AS n_cell_deletes FROM d \gset

WITH i AS (
  INSERT INTO public.activity_worksheet_cells (worksheet_id, category_id, activity_id, budget_hours)
  SELECT s.worksheet_id, c.category_id, a.activity_id, t.hours
  FROM t_cells t JOIN t_scope s USING (cot) JOIN t_cat c ON c.category_name = t.category JOIN t_act a ON a.activity_code = t.activity
  WHERE NOT EXISTS (SELECT 1 FROM public.activity_worksheet_cells k WHERE k.worksheet_id = s.worksheet_id AND k.category_id = c.category_id AND k.activity_id = a.activity_id)
  RETURNING 1
) SELECT count(*) AS n_cell_inserts FROM i \gset

\set h95_slot after
\ir 95-horas-categoria-preflight.sql

SELECT set_config('ems.h95_n', jsonb_build_object('lineUpdates', :n_line_updates, 'lineInserts', :n_line_inserts, 'cellUpdates', :n_cell_updates,
       'cellDeletes', :n_cell_deletes, 'cellInserts', :n_cell_inserts)::text, true) AS counted \gset

-- Aserciones G1–G14: lo que debe haber cambiado, y solo eso.
DO $$
DECLARE
  e jsonb := current_setting('ems.h95_exp')::jsonb;
  b jsonb := current_setting('ems.h95_before')::jsonb;
  a jsonb := current_setting('ems.h95_after')::jsonb;
  done jsonb := current_setting('ems.h95_n')::jsonb;
  n bigint; hours_total numeric;
BEGIN
  IF done -> 'lineUpdates' IS DISTINCT FROM e -> 'lineUpdates' OR done -> 'lineInserts' IS DISTINCT FROM e -> 'lineInserts' OR done -> 'cellUpdates' IS DISTINCT FROM e -> 'cellUpdates'
     OR done -> 'cellDeletes' IS DISTINCT FROM e -> 'cellDeletes' OR done -> 'cellInserts' IS DISTINCT FROM e -> 'cellInserts' THEN
    RAISE EXCEPTION 'HORAS95: filas afectadas inesperadas %, se esperaban %', done, e;
  END IF;
  -- G11: conteos finales.
  SELECT count(*) INTO n FROM public.wo_budget_lines WHERE wo_id IN (SELECT wo_id FROM t_scope);
  IF n <> (e ->> 'lines')::int THEN RAISE EXCEPTION 'HORAS95: % líneas después; se esperaban %', n, e ->> 'lines'; END IF;
  SELECT count(*) INTO n FROM public.wo_budget_lines WHERE wo_id IN (SELECT wo_id FROM t_scope) AND budgeted_hours > 0;
  IF n <> (e ->> 'linesWithHours')::int THEN RAISE EXCEPTION 'HORAS95: % líneas con horas; se esperaban %', n, e ->> 'linesWithHours'; END IF;
  SELECT count(*) INTO n FROM public.wo_budget_lines WHERE wo_id IN (SELECT wo_id FROM t_scope) AND budgeted_hours = 0;
  IF n <> (e ->> 'zeroLines')::int THEN RAISE EXCEPTION 'HORAS95: % líneas de 0 h; se esperaban %', n, e ->> 'zeroLines'; END IF;
  SELECT count(*) INTO n FROM public.activity_worksheet_cells WHERE worksheet_id IN (SELECT worksheet_id FROM t_scope);
  IF n <> (e ->> 'cells')::int THEN RAISE EXCEPTION 'HORAS95: % celdas después; se esperaban %', n, e ->> 'cells'; END IF;
  -- G10: toda línea de 0 h conserva su tarifa (> 0) y no tiene celdas con horas; G9: sin duplicados.
  IF EXISTS (SELECT 1 FROM public.wo_budget_lines WHERE wo_id IN (SELECT wo_id FROM t_scope) AND standard_rate <= 0) THEN
    RAISE EXCEPTION 'HORAS95: hay líneas con tarifa <= 0';
  END IF;
  IF (a -> 'checks' ->> 'duplicate_lines')::int <> 0 THEN RAISE EXCEPTION 'HORAS95: líneas duplicadas por (OT, categoría)'; END IF;
  -- G1: por OT, Σ líneas = Σ celdas = horas previas; por OT y categoría, línea = Σ celdas.
  IF EXISTS (
    SELECT 1 FROM t_scope s JOIN t_before tb USING (cot)
    WHERE (SELECT coalesce(sum(b2.budgeted_hours), 0) FROM public.wo_budget_lines b2 WHERE b2.wo_id = s.wo_id) <> tb.hours
       OR (SELECT coalesce(sum(k.budget_hours), 0) FROM public.activity_worksheet_cells k WHERE k.worksheet_id = s.worksheet_id) <> tb.hours
  ) THEN RAISE EXCEPTION 'HORAS95: las horas de alguna OT cambiaron o líneas y celdas no coinciden'; END IF;
  IF EXISTS (
    SELECT 1 FROM t_scope s JOIN public.wo_budget_lines b2 ON b2.wo_id = s.wo_id
    WHERE b2.budgeted_hours <> (SELECT coalesce(sum(k.budget_hours), 0) FROM public.activity_worksheet_cells k WHERE k.worksheet_id = s.worksheet_id AND k.category_id = b2.category_id)
  ) THEN RAISE EXCEPTION 'HORAS95: alguna línea no coincide con la suma de sus celdas'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.activity_worksheet_cells k JOIN t_scope s ON s.worksheet_id = k.worksheet_id
    WHERE NOT EXISTS (SELECT 1 FROM public.wo_budget_lines b2 WHERE b2.wo_id = s.wo_id AND b2.category_id = k.category_id)
  ) THEN RAISE EXCEPTION 'HORAS95: hay celdas de una categoría sin línea de presupuesto'; END IF;
  SELECT coalesce(sum(budgeted_hours), 0) INTO hours_total FROM public.wo_budget_lines WHERE wo_id IN (SELECT wo_id FROM t_scope);
  IF hours_total <> (e ->> 'hours')::numeric THEN RAISE EXCEPTION 'HORAS95: % horas en total; se esperaban %', hours_total, e ->> 'hours'; END IF;
  -- G5: honorario estándar por OT idéntico (numeric exacto, sin redondeo).
  IF EXISTS (
    SELECT 1 FROM t_scope s JOIN t_before tb USING (cot)
    WHERE (SELECT coalesce(sum(b2.budgeted_hours * b2.standard_rate), 0) FROM public.wo_budget_lines b2 WHERE b2.wo_id = s.wo_id) <> tb.fee
  ) THEN RAISE EXCEPTION 'HORAS95: el honorario estándar de alguna OT cambió'; END IF;
  -- G6/G12/G13: lo que NO debe cambiar (OT, hojas, horas ejecutadas, cuotas), la valoración de lo ejecutado y los triggers.
  IF a -> 'checks' -> 'hashes' IS DISTINCT FROM b -> 'checks' -> 'hashes' THEN
    RAISE EXCEPTION 'HORAS95: cambiaron work_orders, hojas, horas ejecutadas, cuotas o la valoración de lo ejecutado: antes % después %', b -> 'checks' -> 'hashes', a -> 'checks' -> 'hashes';
  END IF;
  IF a -> 'checks' -> 'triggers' IS DISTINCT FROM b -> 'checks' -> 'triggers' THEN RAISE EXCEPTION 'HORAS95: cambió el estado de los triggers'; END IF;
  IF a -> 'inventory' -> 'wo' IS DISTINCT FROM b -> 'inventory' -> 'wo' OR a -> 'inventory' -> 'worksheets' IS DISTINCT FROM b -> 'inventory' -> 'worksheets' THEN
    RAISE EXCEPTION 'HORAS95: cambió una OT o una hoja de actividades (moneda, ajuste, estado)';
  END IF;
  RAISE NOTICE 'HORAS95: aserciones G1–G14 en verde (líneas % → %, celdas % → %)',
    jsonb_array_length(b -> 'inventory' -> 'lines'), jsonb_array_length(a -> 'inventory' -> 'lines'),
    jsonb_array_length(b -> 'inventory' -> 'cells'), jsonb_array_length(a -> 'inventory' -> 'cells');
END $$;

SELECT current_setting('ems.h95_after')::jsonb ->> 'inventory_md5' AS h95_after_md5 \gset
\echo HORAS95_AFTER_MD5=:h95_after_md5

\if :commit_it
  COMMIT;
\else
  ROLLBACK;
\endif
\else
  DO $$ BEGIN RAISE EXCEPTION 'HORAS95: modo de transacción no admitido'; END $$;
  ROLLBACK;
\endif
