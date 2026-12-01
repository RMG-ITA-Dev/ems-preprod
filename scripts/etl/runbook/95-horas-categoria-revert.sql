-- Paso 95, reversa exacta (--mode revert): devuelve líneas y celdas de las 71 OT a la preimagen guardada en el preflight (pre.sql), UNA transacción.
-- Entradas: -v mode=rehearse|apply · h95_scope · h95_cur_md5 (inventario del estado corregido que se aprobó revertir) · h95_orig_md5 (inventario de la preimagen)
-- · h95_pre_sql (preimagen generada por horas-categoria.mjs report). Termina con una aserción: el inventario recalculado debe tener el MISMO md5 que la preimagen.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '5min';
SET LOCAL search_path = pg_catalog, pg_temp, public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle TO 'ISO, YMD';

SELECT set_config('ems.h95_cur_md5', :'h95_cur_md5', true) AS current_inventory,
       set_config('ems.h95_orig_md5', :'h95_orig_md5', true) AS original_inventory,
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

LOCK TABLE public.wo_budget_lines, public.activity_worksheet_cells, public.activity_worksheets, public.work_orders,
  public.engagements, public.time_entries, public.staff, public.wo_payment_installments, public.categories
  IN SHARE ROW EXCLUSIVE MODE;

\set h95_in_transaction true
\set h95_slot before
\ir 95-horas-categoria-preflight.sql

DO $$
DECLARE
  before_state jsonb := current_setting('ems.h95_before')::jsonb;
  c jsonb := before_state -> 'checks';
BEGIN
  IF before_state ->> 'inventory_md5' IS DISTINCT FROM current_setting('ems.h95_cur_md5') THEN
    RAISE EXCEPTION 'HORAS95 revert: el estado cambió desde que se aprobó revertir (md5 % frente a %)', before_state ->> 'inventory_md5', current_setting('ems.h95_cur_md5');
  END IF;
  IF jsonb_array_length(c -> 'missing_cots') > 0 OR jsonb_array_length(c -> 'duplicate_cots') > 0 OR jsonb_array_length(c -> 'wo_not_one') > 0
     OR jsonb_array_length(c -> 'worksheet_not_one') > 0 OR (c ->> 'override_finalized')::int <> 0 OR (c ->> 'duplicate_lines')::int <> 0 THEN
    RAISE EXCEPTION 'HORAS95 revert: precondición incumplida: %', c;
  END IF;
END $$;

\i :h95_pre_sql

CREATE TEMP TABLE t_scope ON COMMIT DROP AS
  SELECT s.cot, w.wo_id, h.id AS worksheet_id
  FROM jsonb_array_elements_text(current_setting('ems.h95_scope')::jsonb) AS s(cot)
  JOIN public.engagements e ON e.practica = 1 AND regexp_replace(e.engagement_name, '^.* - ', '') = s.cot
  JOIN public.work_orders w ON w.engagement_id = e.engagement_id
  JOIN public.activity_worksheets h ON h.engagement_id = e.engagement_id;

-- Líneas: se borran las que la preimagen no tiene (SQR), el resto vuelve a sus horas y tarifa; las que faltaran se reinsertan con su id.
WITH d AS (
  DELETE FROM public.wo_budget_lines b USING t_scope s
  WHERE b.wo_id = s.wo_id AND NOT EXISTS (SELECT 1 FROM t_pre_lines p WHERE p.wo_line_id = b.wo_line_id)
  RETURNING 1
) SELECT count(*) AS n_line_deletes FROM d \gset
WITH u AS (
  UPDATE public.wo_budget_lines b SET budgeted_hours = p.hours, standard_rate = p.rate
  FROM t_pre_lines p WHERE b.wo_line_id = p.wo_line_id AND (b.budgeted_hours, b.standard_rate) IS DISTINCT FROM (p.hours, p.rate)
  RETURNING 1
) SELECT count(*) AS n_line_updates FROM u \gset
WITH i AS (
  INSERT INTO public.wo_budget_lines (wo_line_id, wo_id, category_id, budgeted_hours, standard_rate)
  SELECT p.wo_line_id, p.wo_id, p.category_id, p.hours, p.rate FROM t_pre_lines p
  WHERE NOT EXISTS (SELECT 1 FROM public.wo_budget_lines b WHERE b.wo_line_id = p.wo_line_id)
  RETURNING 1
) SELECT count(*) AS n_line_inserts FROM i \gset

-- Celdas: se borran todas las de las 71 hojas y se reinsertan las de la preimagen con su id y sus marcas de tiempo (el trigger de updated_at solo actúa en UPDATE).
WITH d AS (
  DELETE FROM public.activity_worksheet_cells k USING t_scope s WHERE k.worksheet_id = s.worksheet_id RETURNING 1
) SELECT count(*) AS n_cell_deletes FROM d \gset
WITH i AS (
  INSERT INTO public.activity_worksheet_cells (id, worksheet_id, category_id, activity_id, budget_hours, created_at, updated_at)
  SELECT p.id, p.worksheet_id, p.category_id, p.activity_id, p.hours, p.created_at, p.updated_at FROM t_pre_cells p
  RETURNING 1
) SELECT count(*) AS n_cell_inserts FROM i \gset

\set h95_slot after
\ir 95-horas-categoria-preflight.sql

DO $$
DECLARE
  b jsonb := current_setting('ems.h95_before')::jsonb;
  a jsonb := current_setting('ems.h95_after')::jsonb;
BEGIN
  IF a ->> 'inventory_md5' IS DISTINCT FROM current_setting('ems.h95_orig_md5') THEN
    RAISE EXCEPTION 'HORAS95 revert: el inventario restaurado (%) no coincide con la preimagen (%)', a ->> 'inventory_md5', current_setting('ems.h95_orig_md5');
  END IF;
  IF a -> 'checks' -> 'hashes' IS DISTINCT FROM b -> 'checks' -> 'hashes' OR a -> 'checks' -> 'triggers' IS DISTINCT FROM b -> 'checks' -> 'triggers' THEN
    RAISE EXCEPTION 'HORAS95 revert: cambiaron datos que la reversa no debe tocar';
  END IF;
  RAISE NOTICE 'HORAS95 revert: preimagen restaurada (líneas % → %, celdas % → %)',
    jsonb_array_length(b -> 'inventory' -> 'lines'), jsonb_array_length(a -> 'inventory' -> 'lines'),
    jsonb_array_length(b -> 'inventory' -> 'cells'), jsonb_array_length(a -> 'inventory' -> 'cells');
END $$;

\if :commit_it
  COMMIT;
\else
  ROLLBACK;
\endif
\else
  DO $$ BEGIN RAISE EXCEPTION 'HORAS95: modo de transacción no admitido'; END $$;
  ROLLBACK;
\endif
