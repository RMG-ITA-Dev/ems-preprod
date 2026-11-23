// Adaptador SQL de la consola de asignaciones (plan_v2.md §3–§5). Lecturas por psql; `applyPlan` y `restoreBackup`
// son UNA transacción (psql -1) con un bloque DO que bloquea, relee, escribe y afirma. Solo local y Test/producción
// por las guardas de `connectionGuardProblems`; nunca toca `time_entries` ni `work_orders`, y de `engagements` solo hace SELECT … FOR UPDATE.
import { Fase1Error, connectionGuardProblems, runPsql } from "./fase1-db.mjs";
import { HOURS_FROM, HOURS_TO, ROLE_COLUMNS } from "./asignaciones-rules.mjs";

/** Mismo candado de instalación que F3: excluye una carga F3 en paralelo. */
export const ADVISORY_KEY = "ems:etl:fase3";
export const NOTIFY_TRIGGER = "tr_notify_engagement_staffing";
export const STAFFING_TYPE_KEY = "engagement.staffing.changed";
const NL = "E'\\n'";
const payload64 = (value) => Buffer.from(JSON.stringify(value), "utf8").toString("base64");
const sqlWithPayload = (sql, payload) => sql.replaceAll(":'payload_b64'", `'${payload64(payload)}'`);
const lastJson = (stdout) => { const line = String(stdout).trim().split("\n").filter(Boolean).at(-1); try { return JSON.parse(line); } catch { throw new Fase1Error("SQL", "la consola de asignaciones no recibió JSON SQL interpretable"); } };
const firstError = (stderr) => String(stderr ?? "").split("\n").map((line) => line.trim()).find((line) => /ERROR:|ETL_ASIG_/.test(line)) ?? "";

// ---------------------------------------------------------------------------------------------
// Fragmentos SQL compartidos: la misma huella se calcula al planear (lectura) y dentro de la transacción (relectura).
const nz = (expr) => `COALESCE((${expr})::text,'~')`;
// Para texto libre (notes): '~' sería una nota válida y se confundiría con NULL; con prefijo, NULL → 'N' y cualquier texto → 'V…'.
const textNz = (expr) => `COALESCE('V' || (${expr}), 'N')`;
// Incluye cuántas OT tiene el encargo: buildUniverse exige exactamente una, y debe seguir así entre el plan y la transacción.
const engagementImage = (e) => `concat_ws('|', ${e}.engagement_id, (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = ${e}.engagement_id),${nz(`${e}.funcion`)}, ${nz(`${e}.practica`)}, ${nz(`${e}.start_date`)}, ${nz(`${e}.end_date`)}, ${nz(`${e}.engagement_state_override`)}, ${ROLE_COLUMNS.map(([, column]) => nz(`${e}.${column}`)).join(", ")})`;
/** Imagen de una fila de asignaciones. `updatedAt:false` la deja comparable tras un `restore` (el trigger de updated_at reescribe esa columna). */
export const assignmentImage = (a, { updatedAt = true } = {}) => `concat_ws('|', ${a}.assignment_id, ${a}.engagement_id, ${a}.staff_id, ${a}.category_id, ${a}.start_date, ${a}.end_date, ${a}.hours_per_week, ${a}.allocation_percent, ${a}.status, ${textNz(`${a}.notes`)},${nz(`${a}.requirement_id`)}, ${nz(`extract(epoch from ${a}.deleted_at)`)}, extract(epoch from ${a}.created_at), ${nz(`${a}.created_by`)}${updatedAt ? `, extract(epoch from ${a}.updated_at)` : ""})`;
const assignmentsHash = (U, { inside = true, updatedAt = true } = {}) => `md5(COALESCE((SELECT string_agg(${assignmentImage("a", { updatedAt })}, ${NL} ORDER BY a.assignment_id) FROM public.engagement_assignments a WHERE ${inside ? "" : "NOT "}(a.engagement_id = ANY(${U}))), ''))`;
const engagementsHash = (U) => `md5(COALESCE((SELECT string_agg(${engagementImage("e")}, ${NL} ORDER BY e.engagement_id) FROM public.engagements e WHERE e.engagement_id = ANY(${U})), ''))`;
const octoberHoursHash = (U) => `md5(COALESCE((SELECT string_agg(concat_ws('|', q.engagement_id, q.staff_id, q.hours), ${NL} ORDER BY q.engagement_id, q.staff_id) FROM (SELECT t.engagement_id, t.staff_id, sum(t.hours_logged) AS hours FROM public.time_entries t WHERE t.engagement_id = ANY(${U}) AND t.date_worked BETWEEN '${HOURS_FROM}' AND '${HOURS_TO}' AND t.hours_logged > 0 AND COALESCE(t.is_forecast, false) = false GROUP BY 1, 2) q), ''))`;
const staffHash = (S) => `md5(COALESCE((SELECT string_agg(concat_ws('|', s.staff_id, ${nz("s.is_active")}, ${nz("s.is_schedulable")}, ${nz("s.category_id")}), ${NL} ORDER BY s.staff_id) FROM public.staff s WHERE s.staff_id = ANY(${S})), ''))`;
const timeEntriesHash = (U) => `md5(COALESCE((SELECT string_agg(concat_ws('|', t.time_id, t.engagement_id, t.staff_id, t.date_worked, t.hours_logged, ${nz("t.is_forecast")}, ${nz("t.period_id")}), ${NL} ORDER BY t.time_id) FROM public.time_entries t WHERE t.engagement_id = ANY(${U})), ''))`;
/** Todo lo que el plan lee del destino: equipo/fechas/estado de los encargos, asignaciones del universo, horas de octubre y fichas. */
export const stateHashExpr = (U, S) => `md5(concat_ws(${NL}, ${engagementsHash(U)}, ${assignmentsHash(U)}, ${octoberHoursHash(U)}, ${staffHash(S)}))`;
/** Lo ajeno que no debe cambiar: asignaciones fuera del universo, horas y columnas de los encargos. */
export const foreignExpr = (U) => `concat_ws('|', ${assignmentsHash(U, { inside: false })}, ${timeEntriesHash(U)}, ${engagementsHash(U)})`;
/** Imagen del universo sin updated_at: la que se compara contra el respaldo. */
export const universeImageExpr = (U) => assignmentsHash(U, { updatedAt: false });
const notificationsExpr = `(SELECT count(*) FROM public.notifications WHERE type_key = '${STAFFING_TYPE_KEY}')::text || '/' || (SELECT count(*) FROM public.notification_emails WHERE type_key = '${STAFFING_TYPE_KEY}')::text`;
const triggerExpr = `(SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.engagement_assignments'::regclass AND tgname = '${NOTIFY_TRIGGER}' AND NOT tgisinternal)`;
const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.US"+00"'`;
export const rowJson = (a) => `json_build_object('assignment_id', ${a}.assignment_id, 'engagement_id', ${a}.engagement_id, 'staff_id', ${a}.staff_id, 'category_id', ${a}.category_id, 'start_date', ${a}.start_date::text, 'end_date', ${a}.end_date::text, 'hours_per_week', ${a}.hours_per_week::text, 'allocation_percent', ${a}.allocation_percent::text, 'status', ${a}.status, 'notes', ${a}.notes, 'requirement_id', ${a}.requirement_id, 'deleted_at', to_char(${a}.deleted_at AT TIME ZONE 'UTC', ${ISO_UTC}), 'created_at', to_char(${a}.created_at AT TIME ZONE 'UTC', ${ISO_UTC}), 'updated_at', to_char(${a}.updated_at AT TIME ZONE 'UTC', ${ISO_UTC}), 'created_by', ${a}.created_by)`;

// Lecturas: el CTE `p` trae el payload; U y S son los arreglos de encargos y personas.
const P = `WITH p AS (SELECT convert_from(decode(:'payload_b64','base64'),'UTF8')::jsonb x)`;
// ARRAY(subconsulta) y no (SELECT array_agg(…)): `= ANY((SELECT …))` se lee como ANY de una subconsulta y compara uuid contra uuid[].
const arrayOf = (key) => `ARRAY(SELECT v::uuid FROM p, jsonb_array_elements_text(p.x->'${key}') v)`;
const readUniverse = arrayOf("universe"); const readStaff = arrayOf("staffIds");

export const SQL = Object.freeze({
  universeFacts: `${P}
    SELECT COALESCE(json_agg(json_build_object('engagement_id', e.engagement_id, 'engagement_code', e.engagement_code, 'funcion', e.funcion, 'practica', e.practica, 'start_date', e.start_date::text, 'end_date', e.end_date::text, 'engagement_state_override', e.engagement_state_override, 'work_orders', (SELECT count(*) FROM public.work_orders w WHERE w.engagement_id = e.engagement_id), ${ROLE_COLUMNS.map(([, column]) => `'${column}', e.${column}`).join(", ")}) ORDER BY e.engagement_code, e.engagement_id), '[]'::json)::text
    FROM public.engagements e WHERE e.engagement_id = ANY(${readUniverse});`,
  octoberHours: `${P}
    SELECT COALESCE(json_agg(json_build_object('engagement_id', t.engagement_id, 'staff_id', t.staff_id, 'date_worked', t.date_worked::text, 'hours_logged', t.hours_logged::text, 'is_forecast', t.is_forecast) ORDER BY t.engagement_id, t.staff_id, t.date_worked, t.time_id), '[]'::json)::text
    FROM public.time_entries t WHERE t.engagement_id = ANY(${readUniverse}) AND t.date_worked BETWEEN '${HOURS_FROM}' AND '${HOURS_TO}' AND t.hours_logged > 0 AND COALESCE(t.is_forecast, false) = false;`,
  staff: `${P}
    SELECT COALESCE(json_agg(json_build_object('staff_id', s.staff_id, 'is_active', s.is_active, 'is_schedulable', s.is_schedulable, 'category_id', s.category_id) ORDER BY s.staff_id), '[]'::json)::text
    FROM public.staff s WHERE s.staff_id = ANY(${readStaff});`,
  categoriesByPractice: `SELECT COALESCE(json_agg(json_build_object('category_id', c.category_id, 'practica', p.code)), '[]'::json)::text FROM public.categories c JOIN public.practicas p ON p.practica_id = c.practica_id;`,
  existingAssignments: `${P}
    SELECT COALESCE(json_agg(${rowJson("a")} ORDER BY a.assignment_id), '[]'::json)::text FROM public.engagement_assignments a WHERE a.engagement_id = ANY(${readUniverse});`,
  targetFacts: `SELECT json_build_object(
      'current_user', current_user,
      'owner', COALESCE((SELECT pg_has_role(current_user, c.relowner, 'MEMBER') FROM pg_class c WHERE c.oid = 'public.engagement_assignments'::regclass), false) OR COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false),
      'trigger', ${triggerExpr},
      'hoursScale', (SELECT numeric_scale FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'engagement_assignments' AND column_name = 'hours_per_week'),
      'allocationScale', (SELECT numeric_scale FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'engagement_assignments' AND column_name = 'allocation_percent'),
      'hoursCheck', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.engagement_assignments'::regclass AND conname = 'chk_assignment_hours'),
      'allocationCheck', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.engagement_assignments'::regclass AND conname = 'chk_assignment_allocation'),
      'technicalAdminOk', EXISTS (SELECT 1 FROM public.staff s JOIN public.user_roles ur ON ur.user_id = s.auth_user_id WHERE s.auth_user_id = :'tech_admin'::uuid AND ur.role = 'admin' AND ur.role_key = 'admin')
    )::text;`,
  notificationCounts: `SELECT json_build_object('notifications', (SELECT count(*) FROM public.notifications WHERE type_key = '${STAFFING_TYPE_KEY}'), 'emails', (SELECT count(*) FROM public.notification_emails WHERE type_key = '${STAFFING_TYPE_KEY}'))::text;`,
  snapshot: `${P}
    SELECT json_build_object('stateHash', ${stateHashExpr(readUniverse, readStaff)}, 'universeImage', ${universeImageExpr(readUniverse)}, 'foreign', ${foreignExpr(readUniverse)}, 'notifications', ${notificationsExpr}, 'trigger', ${triggerExpr})::text;`,
  // Conformidad con el plan: una fila viva por objetivo con sus valores, ninguna otra en el universo, sumas, rangos y elegibilidad.
  conformance: `${P}
    SELECT json_build_object(
      'rows', (SELECT count(*) FROM public.engagement_assignments a WHERE a.engagement_id = ANY(${readUniverse})),
      'targets', (SELECT jsonb_array_length(p.x->'targets') FROM p),
      'targetsMatched', (SELECT count(DISTINCT concat_ws('|', t->>'engagementId', t->>'staffId')) FROM p, jsonb_array_elements(p.x->'targets') t JOIN public.engagement_assignments a ON a.engagement_id = (t->>'engagementId')::uuid AND a.staff_id = (t->>'staffId')::uuid AND a.deleted_at IS NULL AND a.status = 'PROPOSED' AND a.category_id = (t->>'categoryId')::uuid AND a.start_date = (t->>'startDate')::date AND a.end_date = (t->>'endDate')::date AND a.hours_per_week = (t->>'hours')::numeric AND a.allocation_percent = (t->>'allocation')::numeric),
      'sumViolations', (SELECT count(*) FROM (SELECT a.staff_id FROM public.engagement_assignments a WHERE a.engagement_id = ANY(${readUniverse}) GROUP BY a.staff_id HAVING sum(a.hours_per_week) <> 40 OR sum(a.allocation_percent) <> 100) q),
      'rangeViolations', (SELECT count(*) FROM public.engagement_assignments a JOIN public.engagements e ON e.engagement_id = a.engagement_id WHERE a.engagement_id = ANY(${readUniverse}) AND (a.start_date < e.start_date OR a.end_date > e.end_date)),
      'ineligibleRows', (SELECT count(*) FROM public.engagement_assignments a LEFT JOIN public.staff s ON s.staff_id = a.staff_id WHERE a.engagement_id = ANY(${readUniverse}) AND s.is_active IS NOT TRUE),
      'universeImage', ${universeImageExpr(readUniverse)},
      'trigger', ${triggerExpr}
    )::text;`,
});

// ---------------------------------------------------------------------------------------------
// Escrituras: un DO transaccional. El orden es encargos (FOR UPDATE) → tabla (SHARE ROW EXCLUSIVE) → relectura → DML,
// el mismo orden encargo→tabla que usa la RPC save_engagement_assignments, así que no hay riesgo de deadlock.
const HEADER = (extra = "") => `
DECLARE
  v_p jsonb := current_setting('etl.asig_payload')::jsonb;
  v_universe uuid[] := ARRAY(SELECT jsonb_array_elements_text(v_p->'universe')::uuid);
  v_staff uuid[] := ARRAY(SELECT jsonb_array_elements_text(v_p->'staffIds')::uuid);
  v_n bigint; v_text text; v_deleted bigint := 0; v_updated bigint := 0; v_inserted bigint := 0;
  v_foreign_before text; v_notif_before text; v_rows bigint; v_trigger text; v_image text;${extra}
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('${ADVISORY_KEY}', 0));
  PERFORM set_config('lock_timeout', '10s', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_p->>'technicalAdminId', 'role', 'authenticated')::text, true);
  IF cardinality(v_universe) = 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: universo vacío'; END IF;
  SELECT count(*) INTO v_n FROM (SELECT 1 FROM public.engagements WHERE engagement_id = ANY(v_universe) ORDER BY engagement_id FOR UPDATE) q;
  IF v_n <> cardinality(v_universe) THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % de % encargos del universo existen', v_n, cardinality(v_universe); END IF;
  LOCK TABLE public.engagement_assignments IN SHARE ROW EXCLUSIVE MODE;
  -- Línea base de lo ajeno ANTES de validar la huella/imagen (READ COMMITTED: time_entries no está bloqueada): una fila confirmada después de esta
  -- captura rompe la aserción final; una confirmada antes ya está en la huella que se compara con el plan.
  v_foreign_before := ${foreignExpr("v_universe")};`;
const GUARDS = `
  IF EXISTS (SELECT 1 FROM public.engagements WHERE engagement_id = ANY(v_universe) AND engagement_state_override IN (6, 7, 9)) THEN
    RAISE EXCEPTION 'ETL_ASIG_BLOCKED: hay encargos Cancelados, Finalizados o en override 9; sus asignaciones no se escriben';
  END IF;
  v_trigger := ${triggerExpr};
  IF v_trigger IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el trigger % no está habilitado (tgenabled=%) antes del lote', '${NOTIFY_TRIGGER}', v_trigger; END IF;
  v_notif_before := ${notificationsExpr};`;
const TAIL_ASSERTS = `
  v_trigger := ${triggerExpr};
  IF v_trigger IS DISTINCT FROM 'O' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el trigger de avisos no quedó habilitado (tgenabled=%)', v_trigger; END IF;
  IF ${foreignExpr("v_universe")} IS DISTINCT FROM v_foreign_before THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: cambió algo ajeno al universo (asignaciones fuera de él, horas o encargos)'; END IF;
  IF ${notificationsExpr} IS DISTINCT FROM v_notif_before THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: aparecieron avisos engagement.staffing.changed durante el lote'; END IF;`;

/** `apply`: respaldo ya tomado fuera; aquí se bloquea, se relee contra el plan, se escribe y se afirma, todo o nada. */
export const buildApplySql = () => `SELECT set_config('etl.asig_payload', convert_from(decode(:'payload_b64','base64'),'UTF8'), true);
DO $asig$${HEADER()}
  v_text := ${stateHashExpr("v_universe", "v_staff")};
  IF v_text IS DISTINCT FROM v_p->>'expectedStateHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el estado del destino cambió desde el plan (relectura bajo bloqueo); regenere el plan'; END IF;
  v_image := ${universeImageExpr("v_universe")};
  IF v_image IS DISTINCT FROM v_p->>'backupImageHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: las asignaciones del universo ya no coinciden con el respaldo'; END IF;${GUARDS}
  ALTER TABLE public.engagement_assignments DISABLE TRIGGER ${NOTIFY_TRIGGER};
  DELETE FROM public.engagement_assignments a WHERE a.assignment_id IN (SELECT jsonb_array_elements_text(v_p->'deletes')::uuid) AND a.engagement_id = ANY(v_universe);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted <> jsonb_array_length(v_p->'deletes') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: se borraron % filas y el plan declara %', v_deleted, jsonb_array_length(v_p->'deletes'); END IF;
  UPDATE public.engagement_assignments a
     SET category_id = u.category_id, start_date = u.start_date, end_date = u.end_date, hours_per_week = u.hours, allocation_percent = u.allocation, status = 'PROPOSED'
    FROM (SELECT (x->>'id')::uuid AS id, (x->>'categoryId')::uuid AS category_id, (x->>'startDate')::date AS start_date, (x->>'endDate')::date AS end_date, (x->>'hours')::numeric AS hours, (x->>'allocation')::numeric AS allocation FROM jsonb_array_elements(v_p->'updates') x) u
   WHERE a.assignment_id = u.id AND a.engagement_id = ANY(v_universe);
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> jsonb_array_length(v_p->'updates') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: se actualizaron % filas y el plan declara %', v_updated, jsonb_array_length(v_p->'updates'); END IF;
  INSERT INTO public.engagement_assignments (assignment_id, engagement_id, staff_id, category_id, start_date, end_date, hours_per_week, allocation_percent, status)
  SELECT (x->>'id')::uuid, (x->>'engagementId')::uuid, (x->>'staffId')::uuid, (x->>'categoryId')::uuid, (x->>'startDate')::date, (x->>'endDate')::date, (x->>'hours')::numeric, (x->>'allocation')::numeric, 'PROPOSED'
    FROM jsonb_array_elements(v_p->'inserts') x WHERE (x->>'engagementId')::uuid = ANY(v_universe);
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> jsonb_array_length(v_p->'inserts') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: se insertaron % filas y el plan declara %', v_inserted, jsonb_array_length(v_p->'inserts'); END IF;
  ALTER TABLE public.engagement_assignments ENABLE TRIGGER ${NOTIFY_TRIGGER};
  SELECT count(*) INTO v_rows FROM public.engagement_assignments WHERE engagement_id = ANY(v_universe);
  IF v_rows <> jsonb_array_length(v_p->'targets') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: quedan % filas en el universo y el plan declara % objetivos', v_rows, jsonb_array_length(v_p->'targets'); END IF;
  SELECT count(DISTINCT concat_ws('|', t->>'engagementId', t->>'staffId')) INTO v_n FROM jsonb_array_elements(v_p->'targets') t JOIN public.engagement_assignments a ON a.engagement_id = (t->>'engagementId')::uuid AND a.staff_id = (t->>'staffId')::uuid AND a.deleted_at IS NULL AND a.status = 'PROPOSED' AND a.category_id = (t->>'categoryId')::uuid AND a.start_date = (t->>'startDate')::date AND a.end_date = (t->>'endDate')::date AND a.hours_per_week = (t->>'hours')::numeric AND a.allocation_percent = (t->>'allocation')::numeric;
  IF v_n <> jsonb_array_length(v_p->'targets') THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: solo % de % objetivos quedaron con sus valores exactos', v_n, jsonb_array_length(v_p->'targets'); END IF;
  SELECT count(*) INTO v_n FROM (SELECT a.staff_id FROM public.engagement_assignments a WHERE a.engagement_id = ANY(v_universe) GROUP BY a.staff_id HAVING sum(a.hours_per_week) <> 40 OR sum(a.allocation_percent) <> 100) q;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % personas no suman 40 h y 100 %%', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments a JOIN public.engagements e ON e.engagement_id = a.engagement_id WHERE a.engagement_id = ANY(v_universe) AND (a.start_date < e.start_date OR a.end_date > e.end_date);
  IF v_n <> 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % filas fuera del rango de fechas de su encargo', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.engagement_assignments a LEFT JOIN public.staff s ON s.staff_id = a.staff_id WHERE a.engagement_id = ANY(v_universe) AND s.is_active IS NOT TRUE;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: % filas de personas inactivas', v_n; END IF;${TAIL_ASSERTS}
  PERFORM set_config('etl.asig_result', json_build_object('deleted', v_deleted, 'updated', v_updated, 'inserted', v_inserted, 'rowsAfter', v_rows, 'imageAfter', ${universeImageExpr("v_universe")}, 'trigger', v_trigger, 'notificationsBefore', v_notif_before, 'notificationsAfter', ${notificationsExpr})::text, true);
END
$asig$;
SELECT current_setting('etl.asig_result');`;

/** `restore`: deja el universo exactamente como el respaldo (salvo updated_at), con los avisos suprimidos igual que en `apply`. */
export const buildRestoreSql = () => `SELECT set_config('etl.asig_payload', convert_from(decode(:'payload_b64','base64'),'UTF8'), true);
DO $asig$${HEADER()}
  v_image := ${universeImageExpr("v_universe")};
  IF v_image IS DISTINCT FROM v_p->>'expectedImageHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: el universo ya no coincide con la imagen registrada tras el lote; revisión manual'; END IF;${GUARDS}
  ALTER TABLE public.engagement_assignments DISABLE TRIGGER ${NOTIFY_TRIGGER};
  DELETE FROM public.engagement_assignments a WHERE a.engagement_id = ANY(v_universe) AND a.assignment_id NOT IN (SELECT (r->>'assignment_id')::uuid FROM jsonb_array_elements(v_p->'rows') r);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  UPDATE public.engagement_assignments a
     SET staff_id = r.staff_id, category_id = r.category_id, start_date = r.start_date, end_date = r.end_date, hours_per_week = r.hours, allocation_percent = r.allocation, status = r.status, notes = r.notes, requirement_id = r.requirement_id, deleted_at = r.deleted_at, created_at = r.created_at, created_by = r.created_by
    FROM (SELECT (x->>'assignment_id')::uuid AS id, (x->>'staff_id')::uuid AS staff_id, (x->>'category_id')::uuid AS category_id, (x->>'start_date')::date AS start_date, (x->>'end_date')::date AS end_date, (x->>'hours_per_week')::numeric AS hours, (x->>'allocation_percent')::numeric AS allocation, x->>'status' AS status, x->>'notes' AS notes, (x->>'requirement_id')::uuid AS requirement_id, (x->>'deleted_at')::timestamptz AS deleted_at, (x->>'created_at')::timestamptz AS created_at, (x->>'created_by')::uuid AS created_by FROM jsonb_array_elements(v_p->'rows') x) r
   WHERE a.assignment_id = r.id AND a.engagement_id = ANY(v_universe);
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  INSERT INTO public.engagement_assignments (assignment_id, engagement_id, staff_id, category_id, start_date, end_date, hours_per_week, allocation_percent, status, notes, requirement_id, deleted_at, created_at, updated_at, created_by)
  SELECT (x->>'assignment_id')::uuid, (x->>'engagement_id')::uuid, (x->>'staff_id')::uuid, (x->>'category_id')::uuid, (x->>'start_date')::date, (x->>'end_date')::date, (x->>'hours_per_week')::numeric, (x->>'allocation_percent')::numeric, x->>'status', x->>'notes', (x->>'requirement_id')::uuid, (x->>'deleted_at')::timestamptz, (x->>'created_at')::timestamptz, (x->>'updated_at')::timestamptz, (x->>'created_by')::uuid
    FROM jsonb_array_elements(v_p->'rows') x
   WHERE (x->>'engagement_id')::uuid = ANY(v_universe) AND NOT EXISTS (SELECT 1 FROM public.engagement_assignments a WHERE a.assignment_id = (x->>'assignment_id')::uuid);
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  ALTER TABLE public.engagement_assignments ENABLE TRIGGER ${NOTIFY_TRIGGER};
  v_image := ${universeImageExpr("v_universe")};
  IF v_image IS DISTINCT FROM v_p->>'backupImageHash' THEN RAISE EXCEPTION 'ETL_ASIG_BLOCKED: tras restaurar, el universo no coincide con el respaldo'; END IF;${TAIL_ASSERTS}
  SELECT count(*) INTO v_rows FROM public.engagement_assignments WHERE engagement_id = ANY(v_universe);
  PERFORM set_config('etl.asig_result', json_build_object('deleted', v_deleted, 'updated', v_updated, 'inserted', v_inserted, 'rowsAfter', v_rows, 'imageAfter', v_image, 'trigger', v_trigger, 'notificationsBefore', v_notif_before, 'notificationsAfter', ${notificationsExpr})::text, true);
END
$asig$;
SELECT current_setting('etl.asig_result');`;

// ---------------------------------------------------------------------------------------------
export function createAsignacionesDbAdapter({ env = process.env, execFileImpl } = {}) {
  const query = async (sql, payload = null, vars = {}) => {
    const result = await runPsql(payload === null ? sql : sqlWithPayload(sql, payload), vars, { env, execFileImpl });
    if (!result.ok) throw new Fase1Error("SQL", `lectura de asignaciones fallida: ${firstError(result.stderr) || result.stderr?.trim().split("\n")[0] || `psql terminó con código ${result.code ?? result.signal}`}`);
    return lastJson(result.stdout);
  };
  const write = async (sql, payload) => {
    const result = await runPsql(sqlWithPayload(sql, payload), {}, { env, execFileImpl, singleTransaction: true, timeoutMs: 180_000 });
    if (result.ok) return lastJson(result.stdout);
    const reason = firstError(result.stderr);
    if (result.spawnError) throw new Fase1Error("SQL", "no se encontró el ejecutable psql (instale el cliente o defina ETL_F1_PSQL)");
    if (/ETL_ASIG_BLOCKED/.test(result.stderr ?? "")) throw new Fase1Error("BLOQUEADO", reason.replace(/^.*ETL_ASIG_BLOCKED:\s*/, ""));
    // Código 3 de psql = error de SQL con ON_ERROR_STOP: el servidor rechazó una sentencia y la transacción se revirtió (nada se escribió).
    if (result.code === 3) throw new Fase1Error("BLOQUEADO", `el destino rechazó la transacción y no se escribió nada: ${reason || "error SQL"}`);
    throw new Fase1Error("RECONCILIACION_REQUERIDA", reason || `psql terminó con código ${result.code ?? result.signal ?? "desconocido"}: el resultado se desconoce, se reconcilia leyendo`);
  };
  const ids = (list) => { if (!Array.isArray(list) || !list.length) throw new Fase1Error("BLOQUEADO", "se esperaba una lista de encargos del universo"); return list; };
  return {
    guard(config) { const issues = connectionGuardProblems(config, env); if (issues.length) throw new Fase1Error("BLOQUEADO", issues.join("; ")); },
    readUniverseFacts: async (universe) => query(SQL.universeFacts, { universe: ids(universe), staffIds: [] }),
    readOctoberHours: async (universe) => query(SQL.octoberHours, { universe: ids(universe), staffIds: [] }),
    readStaff: async (staffIds) => query(SQL.staff, { universe: [], staffIds }),
    readCategoriesByPractice: () => query(SQL.categoriesByPractice),
    readExistingAssignments: async (universe) => query(SQL.existingAssignments, { universe: ids(universe), staffIds: [] }),
    readTargetFacts: async (technicalAdminId) => { if (!/^[0-9a-f-]{36}$/i.test(technicalAdminId ?? "")) throw new Fase1Error("CONFIG", "technicalAdminId debe ser UUID"); return query(SQL.targetFacts, null, { tech_admin: technicalAdminId }); },
    readNotificationCounts: () => query(SQL.notificationCounts),
    readSnapshot: async ({ universe, staffIds }) => query(SQL.snapshot, { universe: ids(universe), staffIds }),
    readConformance: async ({ universe, targets }) => query(SQL.conformance, { universe: ids(universe), staffIds: [], targets }),
    applyPlan: (payload) => write(buildApplySql(), payload),
    restoreBackup: (payload) => write(buildRestoreSql(), payload),
  };
}
