// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §3, §4 y §6): GENERADOR DE SQL desde el esperado.csv aprobado.
//
// Cada lote (fase + A|B) genera UN cuerpo SQL determinista (sin fechas ni identificadores aleatorios): el mismo texto y el mismo SHA-256 sirven
// para el ensayo (cerrado con ROLLBACK) y para la aplicación (cerrada con COMMIT); el aplicador solo agrega BEGIN y el cierre.
//
// Garantías del cuerpo (todas verificables en T5/T7):
//   · Identidad por COT (sufijo « - <COT>» del nombre del encargo), nunca por UUID; cada COT debe coincidir con EXACTAMENTE un encargo.
//   · Candado asesor (`pg_advisory_xact_lock`) y `LOCK TABLE … IN SHARE ROW EXCLUSIVE MODE` contra escritores concurrentes, con `lock_timeout`.
//   · DML CONDICIONAL: cada UPDATE exige la preimagen del CSV; si no cambia filas, la fila ya debe estar en el resultado esperado (no-op, cero DML)
//     o el lote se detiene con AJUSTE_PREIMAGEN (la fila discrepa del antes y del después).
//   · Triggers: solo los nombrados de aviso o de congelamiento del TC se desactivan, desde su estado inicial comprobado ('O'), y se restauran
//     antes del cierre; el estado de TODOS los triggers de public se compara antes y después.
//   · Cero avisos: la huella de `notifications` y `notification_emails` (fila a fila) debe ser idéntica al cierre.
//   · Actor vacío: los eventos creados por ESTA transacción en wo_installment_events quedan con actor_staff_id NULL.
//   · La sesión se identifica como el administrador técnico de F3 solo a través de `request.jwt.claims` (las guardas leen auth.uid()); no se
//     cambia de rol ni se suspende RLS.
import { createHash } from "node:crypto";
import { BATCHES, PHASES, parseExpectedCsv } from "./ajuste-contractual-expected.mjs";

export const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");
export const GENERATOR_VERSION = "ajuste-sql-v1";
const TAG = "aj_payload";

// Triggers que cada fase desactiva (nombrados) y triggers que DEBEN seguir activos.
export const PHASE_TRIGGERS = Object.freeze({
  "65": { disable: [["engagements", "tr_notify_engagement"], ["engagements", "trg_engagements_partner_approval_notify"], ["work_orders", "tr_notify_work_order"]], keep: [["engagements", "trg_engagements_log_assignment"]] },
  // 70 desactiva también el guard del TC por cuota: en modo variable (y en fijo) el TC de PAGO de una cuota pendiente no puede pasar de un valor a NULL
  // por UPDATE (EXCHANGE_RATE_LOCKED), y los 28 planes en USD pasan a variable con las cuotas sin TC capturado. Compensación: el cuerpo exige estado Pending en
  // cada UPDATE y verifica al final la invariante del guard (fijo: TC de cuota = TC del plan; variable: pendientes sin TC). Propuesta de enmienda E-13.
  "70": { disable: [["wo_payment_plan", "trg_wo_payment_plan_guard_exchange_rate"], ["wo_payment_installments", "trg_wo_payment_installments_guard_exchange_rate"], ["wo_payment_installments", "tr_notify_wo_installment"]], keep: [["wo_payment_installments", "trg_wo_payment_installments_guard_delete"], ["wo_payment_installments", "update_wo_payment_installments_updated_at"]] },
  "75": { disable: [["wo_payment_installments", "tr_notify_wo_installment"]], keep: [["wo_payment_installments", "tr_wo_installment_log_event"], ["wo_payment_installments", "trg_wo_payment_installments_guard_exchange_rate"]] },
  "80": { disable: [["wo_payment_installments", "tr_notify_wo_installment"]], keep: [["wo_payment_installments", "tr_wo_installment_log_event"]] },
});
const LOCKED_TABLES = ["public.engagements", "public.work_orders", "public.wo_budget_lines", "public.wo_expense_budget", "public.wo_payment_plan", "public.wo_payment_installments", "public.wo_installment_events", "public.wo_installment_notes"];

const q = (text) => `'${String(text).replaceAll("'", "''")}'`;
const pairsSql = (pairs) => pairs.map(([t, n]) => `(${q(t)},${q(n)})`).join(",");
const jsonLiteral = (value) => {
  const text = JSON.stringify(value);
  if (text.includes(`$${TAG}$`)) throw new Error("el payload contiene el delimitador del literal SQL");
  return `$${TAG}$${text}$${TAG}$`;
};

// ---------------------------------------------------------------------------------------------
// Agrupación del CSV en payloads por fase
// ---------------------------------------------------------------------------------------------
const byCot = (rows) => { const map = new Map(); for (const row of rows) { const list = map.get(row.cot) ?? []; list.push(row); map.set(row.cot, list); } return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)); };
const field = (rows, entity, key, name) => rows.find((r) => r.entidad === entity && r.clave === key && r.campo === name);
const pair = (row) => ({ from: row?.antes ?? "", to: row?.despues ?? "" });
const num = (key) => Number(key.split(":")[1].split("|")[0]);

export function payload65(rows) {
  return { ots: byCot(rows).map(([cot, list]) => {
    const o = { cot, currency: pair(field(list, "work_order", "", "moneda")), adjustment: pair(field(list, "work_order", "", "ajuste")), honorario: { achieved: field(list, "work_order", "", "honorario_con_iva_derivado")?.despues ?? "" }, lines: [], expenses: [] };
    const manager = field(list, "engagement", "", "gerente"); if (manager) o.manager = pair(manager);
    for (const r of list.filter((x) => x.entidad === "budget_line")) { const [practice, ...category] = r.clave.slice("categoria:".length).split("|"); o.lines.push({ practice: Number(practice), category: category.join("|"), ...pair(r) }); }
    for (const r of list.filter((x) => x.entidad === "expense_budget")) o.expenses.push({ type: r.clave.slice("gasto:".length), ...pair(r) });
    return o;
  }) };
}
const INSTALLMENT_FIELDS_70 = [["porcentaje", "pct"], ["importe", "amount"], ["moneda", "currency"], ["fecha_acordada_facturacion", "agreedInvoice"], ["fecha_acordada_pago", "agreedPayment"], ["tc_facturacion", "invoiceRate"], ["tc_pago", "paymentRate"]];
export function payload70(rows) {
  return { ots: byCot(rows).map(([cot, list]) => {
    const o = { cot, plan: { days: pair(field(list, "plan", "", "dias_de_pago")), mode: pair(field(list, "plan", "", "modo_tc")), rate: pair(field(list, "plan", "", "tc_referencia")) }, installments: [], deletes: [] };
    const numbers = [...new Set(list.filter((r) => r.entidad === "installment" && r.accion !== "delete").map((r) => num(r.clave)))].sort((a, b) => a - b);
    for (const n of numbers) {
      const key = `cuota:${n}`; const item = { number: n, insert: list.some((r) => r.entidad === "installment" && r.clave === key && r.accion === "insert") };
      for (const [csvName, name] of INSTALLMENT_FIELDS_70) item[name] = pair(field(list, "installment", key, csvName));
      o.installments.push(item);
    }
    for (const r of list.filter((x) => x.entidad === "installment" && x.accion === "delete")) o.deletes.push(num(r.clave));
    o.expectedFeeCount = o.installments.length;
    return o;
  }) };
}
export function payload75(rows) {
  return { ots: byCot(rows).map(([cot, list]) => {
    const o = { cot, transitions: [], notes: [] };
    const numbers = [...new Set(list.filter((r) => r.entidad === "installment").map((r) => num(r.clave)))].sort((a, b) => a - b);
    for (const n of numbers) {
      const key = `cuota:${n}`; const f = (name) => field(list, "installment", key, name);
      o.transitions.push({ number: n, to: f("estado").despues, invoiceDate: f("fecha_facturacion").despues, dueDate: f("fecha_vencimiento_pago").despues, paymentDate: f("fecha_pago_real").despues, invoiceRate: pair(f("tc_facturacion")), paymentRate: pair(f("tc_pago")) });
    }
    for (const r of list.filter((x) => x.entidad === "note")) o.notes.push({ number: num(r.clave), kind: r.clave.split("|")[1] ?? "", text: r.despues });
    return o;
  }).filter((o) => o.transitions.length || o.notes.length) };
}
export function payload80(rows) {
  return { ots: byCot(rows.filter((r) => r.entidad === "reschedule" && r.accion !== "sin_cambio")).map(([cot, list]) => ({
    cot, items: [...new Set(list.map((r) => num(r.clave)))].sort((a, b) => a - b).map((n) => {
      const key = `cuota:${n}`; const f = (name) => field(list, "reschedule", key, name);
      return { number: n, currentInvoice: f("fecha_vigente_facturacion").despues, currentPayment: f("fecha_vigente_pago").despues, reason: f("motivo").despues };
    }),
  })).filter((o) => o.items.length) };
}
export const PAYLOADS = Object.freeze({ "65": payload65, "70": payload70, "75": payload75, "80": payload80 });

// ---------------------------------------------------------------------------------------------
// Piezas comunes del cuerpo
// ---------------------------------------------------------------------------------------------
function prologue({ phase, lot, csvSha256 }) {
  const { disable, keep } = PHASE_TRIGGERS[phase];
  return `-- AJUSTE CONTRACTUAL · fase ${phase} · lote ${lot} · generador ${GENERATOR_VERSION}
-- esperado.csv SHA-256 ${csvSha256}
-- Cuerpo sin BEGIN ni cierre: el aplicador lo ejecuta entre BEGIN y ROLLBACK (ensayo) o COMMIT (aplicación), con el mismo SHA.
SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '300s';
SELECT pg_advisory_xact_lock(hashtextextended('ems:etl:ajuste-contractual', 0));
LOCK TABLE ${LOCKED_TABLES.join(", ")} IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE aj_counts (kind text NOT NULL, n integer NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE aj_scope (cot text PRIMARY KEY, engagement_id uuid NOT NULL, wo_id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE aj_events_before (event_id uuid PRIMARY KEY) ON COMMIT DROP;
CREATE TEMP TABLE aj_actor (staff_auth_user_id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE aj_triggers ON COMMIT DROP AS
  SELECT c.relname::text AS tbl, t.tgname::text AS name, t.tgenabled::text AS initial
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (${pairsSql(disable)});
CREATE TEMP TABLE aj_required ON COMMIT DROP AS
  SELECT c.relname::text AS tbl, t.tgname::text AS name, t.tgenabled::text AS initial
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (c.relname::text, t.tgname::text) IN (${pairsSql(keep)});
CREATE TEMP TABLE aj_guard_before ON COMMIT DROP AS SELECT
  (SELECT md5(coalesce(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname), '')) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal) AS triggers,
  (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x) AS notifications,
  (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x) AS emails;

CREATE OR REPLACE FUNCTION pg_temp.aj_fail(p_code text, p_detail text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'AJUSTE_%: %', p_code, p_detail; END $f$;
CREATE OR REPLACE FUNCTION pg_temp.aj_count(p_kind text, p_n integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN INSERT INTO aj_counts (kind, n) VALUES (p_kind, p_n); END $f$;

-- Precondiciones de instalación: triggers presentes y en su estado inicial 'O' (un trigger requerido desactivado de antemano bloquea).
DO $aj$
BEGIN
  IF (SELECT count(*) FROM aj_triggers) <> ${disable.length} THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers de ${phase} en esta instalación'); END IF;
  IF (SELECT count(*) FROM aj_required) <> ${keep.length} THEN PERFORM pg_temp.aj_fail('TRIGGER_AUSENTE', 'faltan triggers requeridos de ${phase}'); END IF;
  IF EXISTS (SELECT 1 FROM aj_triggers WHERE initial <> 'O') OR EXISTS (SELECT 1 FROM aj_required WHERE initial <> 'O') THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO', 'un trigger nombrado ya está desactivado antes de empezar'); END IF;
  IF to_regclass('public.notifications') IS NULL OR to_regclass('public.notification_emails') IS NULL THEN PERFORM pg_temp.aj_fail('AVISOS', 'faltan las tablas de avisos'); END IF;
END $aj$;
-- Actor técnico: el administrador bootstrap (ficha enlazada con rol admin/admin), como en F3.
INSERT INTO aj_actor SELECT s.auth_user_id FROM public.staff s JOIN public.user_roles ur ON ur.user_id = s.auth_user_id WHERE lower(s.email) = 'admin@ruizmier.com' AND ur.role = 'admin' AND ur.role_key = 'admin';
DO $aj$ BEGIN IF (SELECT count(*) FROM aj_actor) <> 1 THEN PERFORM pg_temp.aj_fail('ACTOR', 'no se resolvió un único administrador técnico'); END IF; END $aj$;
${disable.map(([t, n]) => `ALTER TABLE public.${t} DISABLE TRIGGER ${n};`).join("\n")}
`;
}

// Resuelve el alcance (COT → encargo y OT) exigiendo una coincidencia única y la OT aprobada.
function scopeSql(cots) {
  return `DO $aj$
DECLARE c text; n integer; v_eng uuid; v_wo uuid; v_status text; v_approval text;
BEGIN
  FOREACH c IN ARRAY ARRAY[${cots.map(q).join(",")}]::text[] LOOP
    SELECT count(*) INTO n FROM public.engagements e WHERE e.engagement_name LIKE '% - ' || c;
    IF n <> 1 THEN PERFORM pg_temp.aj_fail('COT', c || ' coincide con ' || n || ' encargos (debe ser 1)'); END IF;
    SELECT e.engagement_id, e.status INTO v_eng, v_status FROM public.engagements e WHERE e.engagement_name LIKE '% - ' || c;
    SELECT w.wo_id, w.approval_status INTO v_wo, v_approval FROM public.work_orders w WHERE w.engagement_id = v_eng;
    IF v_wo IS NULL THEN PERFORM pg_temp.aj_fail('OT', c || ' no tiene OT'); END IF;
    IF v_status <> 'active' OR v_approval <> 'Approved' THEN PERFORM pg_temp.aj_fail('ESTADO', c || ' no está activa y aprobada (' || v_status || '/' || v_approval || ')'); END IF;
    INSERT INTO aj_scope VALUES (c, v_eng, v_wo);
  END LOOP;
  INSERT INTO aj_events_before SELECT ev.event_id FROM public.wo_installment_events ev WHERE ev.wo_id IN (SELECT wo_id FROM aj_scope);
END $aj$;
DO $aj$ BEGIN PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT staff_auth_user_id FROM aj_actor), 'role', 'authenticated')::text, true); END $aj$;
`;
}

function epilogue({ phase, extra = "" }) {
  const { disable } = PHASE_TRIGGERS[phase];
  return `${extra}
-- Eventos creados por ESTA transacción: actor vacío (el cambio lo hace la importación, no una persona).
UPDATE public.wo_installment_events ev SET actor_staff_id = NULL
 WHERE ev.wo_id IN (SELECT wo_id FROM aj_scope) AND ev.event_id NOT IN (SELECT event_id FROM aj_events_before) AND ev.actor_staff_id IS NOT NULL;
SELECT set_config('request.jwt.claims', '{}', true);
-- Restauración nominal de los triggers desactivados y comparación del estado de TODOS los triggers de public.
${disable.map(([t, n]) => `ALTER TABLE public.${t} ENABLE TRIGGER ${n};`).join("\n")}
DO $aj$
BEGIN
  IF EXISTS (SELECT 1 FROM aj_triggers a JOIN pg_class c ON c.relname::text = a.tbl AND c.relnamespace = 'public'::regnamespace JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname::text = a.name WHERE t.tgenabled::text <> a.initial) THEN PERFORM pg_temp.aj_fail('TRIGGER_RESTAURACION', 'un trigger no volvió a su estado inicial'); END IF;
  IF (SELECT md5(coalesce(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname), '')) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal) <> (SELECT triggers FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('TRIGGER_ESTADO_GLOBAL', 'el estado de los triggers de public cambió'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x) <> (SELECT notifications FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió la tabla notifications: el ajuste no debe generar avisos'); END IF;
  IF (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x) <> (SELECT emails FROM aj_guard_before) THEN PERFORM pg_temp.aj_fail('AVISOS', 'cambió notification_emails: el ajuste no debe generar correos'); END IF;
END $aj$;
SELECT 'AJUSTE_REPORT ' || json_build_object('phase', '${phase}', 'counts', coalesce((SELECT json_object_agg(kind, total) FROM (SELECT kind, sum(n) AS total FROM aj_counts GROUP BY kind) s), '{}'::json), 'scope', (SELECT count(*) FROM aj_scope))::text;
`;
}

// ---------------------------------------------------------------------------------------------
// Fase 65 · honorarios
// ---------------------------------------------------------------------------------------------
function body65(payload) {
  return `${scopeSql(payload.ots.map((o) => o.cot))}
DO $aj$
DECLARE
  v jsonb := ${jsonLiteral(payload)}::jsonb;
  o jsonb; x jsonb; s aj_scope%ROWTYPE; n integer; v_cat uuid; v_type uuid; v_std numeric; v_exp numeric; v_adj numeric; v_got numeric; v_have text;
BEGIN
  FOR o IN SELECT value FROM jsonb_array_elements(v->'ots') LOOP
    SELECT * INTO s FROM aj_scope WHERE cot = o->>'cot';
    -- Gerente del encargo (solo 098): alias único de personal activo.
    IF o ? 'manager' AND (o->'manager'->>'from') <> (o->'manager'->>'to') THEN
      IF (SELECT count(*) FROM public.staff WHERE short_name = o->'manager'->>'to' AND deleted_at IS NULL AND is_active) <> 1 THEN PERFORM pg_temp.aj_fail('GERENTE', 'el alias ' || (o->'manager'->>'to') || ' no identifica a una sola ficha activa'); END IF;
      UPDATE public.engagements e SET manager_id = (SELECT staff_id FROM public.staff WHERE short_name = o->'manager'->>'to' AND deleted_at IS NULL AND is_active)
       WHERE e.engagement_id = s.engagement_id AND e.manager_id = (SELECT staff_id FROM public.staff WHERE short_name = o->'manager'->>'from' AND deleted_at IS NULL);
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.engagements e JOIN public.staff st ON st.staff_id = e.manager_id WHERE e.engagement_id = s.engagement_id AND st.short_name = o->'manager'->>'to') THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el gerente no es ni el anterior ni el esperado'); END IF;
        PERFORM pg_temp.aj_count('gerente_noop', 1);
      ELSE PERFORM pg_temp.aj_count('gerente', n); END IF;
    END IF;
    -- Moneda de la OT.
    IF (o->'currency'->>'from') <> (o->'currency'->>'to') THEN
      UPDATE public.work_orders w SET currency = o->'currency'->>'to' WHERE w.wo_id = s.wo_id AND w.currency = o->'currency'->>'from';
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.wo_id = s.wo_id AND w.currency = o->'currency'->>'to') THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': la moneda de la OT no es ni la anterior ni la esperada'); END IF;
        PERFORM pg_temp.aj_count('moneda_noop', 1);
      ELSE PERFORM pg_temp.aj_count('moneda', n); END IF;
    END IF;
    -- Tarifas del presupuesto (una línea por categoría).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'lines') LOOP
      IF (x->>'from')::numeric = (x->>'to')::numeric THEN CONTINUE; END IF;
      SELECT c.category_id INTO v_cat FROM public.categories c JOIN public.practicas p ON p.practica_id = c.practica_id WHERE p.code = (x->>'practice')::smallint AND c.category_name = x->>'category';
      IF v_cat IS NULL THEN PERFORM pg_temp.aj_fail('CATEGORIA', s.cot || ': categoría ' || (x->>'category') || ' no existe'); END IF;
      UPDATE public.wo_budget_lines l SET standard_rate = (x->>'to')::numeric WHERE l.wo_id = s.wo_id AND l.category_id = v_cat AND l.standard_rate = (x->>'from')::numeric;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.wo_budget_lines l WHERE l.wo_id = s.wo_id AND l.category_id = v_cat AND l.standard_rate = (x->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': la tarifa de ' || (x->>'category') || ' no es ni la anterior ni la esperada'); END IF;
        PERFORM pg_temp.aj_count('tarifa_noop', 1);
      ELSE PERFORM pg_temp.aj_count('tarifa', n); END IF;
    END LOOP;
    -- Gastos presupuestados (una fila por tipo).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'expenses') LOOP
      IF (x->>'from')::numeric = (x->>'to')::numeric THEN CONTINUE; END IF;
      SELECT t.expense_type_id INTO v_type FROM public.expense_types t WHERE t.expense_name = x->>'type';
      IF v_type IS NULL THEN PERFORM pg_temp.aj_fail('TIPO_GASTO', s.cot || ': tipo de gasto ' || (x->>'type') || ' no existe'); END IF;
      UPDATE public.wo_expense_budget b SET budgeted_amount = (x->>'to')::numeric WHERE b.wo_id = s.wo_id AND b.expense_type_id = v_type AND b.budgeted_amount = (x->>'from')::numeric;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.wo_expense_budget b WHERE b.wo_id = s.wo_id AND b.expense_type_id = v_type AND b.budgeted_amount = (x->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el gasto ' || (x->>'type') || ' no es ni el anterior ni el esperado'); END IF;
        PERFORM pg_temp.aj_count('gasto_noop', 1);
      ELSE PERFORM pg_temp.aj_count('gasto', n); END IF;
    END LOOP;
    -- Ajuste de honorario: lo único que se mueve para llegar al total de la BASE.
    IF (o->'adjustment'->>'from')::numeric <> (o->'adjustment'->>'to')::numeric THEN
      UPDATE public.work_orders w SET adjustment_amount = (o->'adjustment'->>'to')::numeric WHERE w.wo_id = s.wo_id AND w.adjustment_amount = (o->'adjustment'->>'from')::numeric;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN
        IF NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.wo_id = s.wo_id AND w.adjustment_amount = (o->'adjustment'->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el ajuste no es ni el anterior ni el esperado'); END IF;
        PERFORM pg_temp.aj_count('ajuste_noop', 1);
      ELSE PERFORM pg_temp.aj_count('ajuste', n); END IF;
    END IF;
    -- Conciliación previa al cierre: honorario con IVA derivado = ceil((estándar + ajuste + gastos) ÷ 0,84).
    SELECT round(coalesce(sum(l.budgeted_hours * l.standard_rate), 0), 2) INTO v_std FROM public.wo_budget_lines l WHERE l.wo_id = s.wo_id;
    SELECT coalesce(sum(b.budgeted_amount), 0) INTO v_exp FROM public.wo_expense_budget b WHERE b.wo_id = s.wo_id;
    SELECT w.adjustment_amount INTO v_adj FROM public.work_orders w WHERE w.wo_id = s.wo_id;
    v_got := ceil(((v_std + v_adj + v_exp) * 100) / 0.84) / 100;
    IF v_got <> (o->'honorario'->>'achieved')::numeric THEN PERFORM pg_temp.aj_fail('HONORARIO', s.cot || ': honorario derivado ' || v_got || ' distinto del esperado ' || (o->'honorario'->>'achieved')); END IF;
    PERFORM pg_temp.aj_count('ot_verificada', 1);
  END LOOP;
END $aj$;
`;
}

// ---------------------------------------------------------------------------------------------
// Fase 70 · plan y cuotas
// ---------------------------------------------------------------------------------------------
function body70(payload) {
  return `${scopeSql(payload.ots.map((o) => o.cot))}
DO $aj$
DECLARE
  v jsonb := ${jsonLiteral(payload)}::jsonb;
  o jsonb; x jsonb; s aj_scope%ROWTYPE; n integer; v_plan uuid; v_mode text; v_rate numeric; v_status text; v_pct numeric; v_sum numeric; v_count integer;
BEGIN
  FOR o IN SELECT value FROM jsonb_array_elements(v->'ots') LOOP
    SELECT * INTO s FROM aj_scope WHERE cot = o->>'cot';
    SELECT plan_id INTO v_plan FROM public.wo_payment_plan WHERE wo_id = s.wo_id;
    IF v_plan IS NULL THEN PERFORM pg_temp.aj_fail('PLAN', s.cot || ' no tiene plan de pagos'); END IF;
    -- Encabezado del plan: plazo, modo y TC de referencia (el guard del TC está desactivado SOLO en este lote).
    UPDATE public.wo_payment_plan z SET payment_days = (o->'plan'->'days'->>'to')::integer, exchange_rate_mode = o->'plan'->'mode'->>'to', exchange_rate = (o->'plan'->'rate'->>'to')::numeric
     WHERE z.plan_id = v_plan AND z.payment_days = (o->'plan'->'days'->>'from')::integer AND z.exchange_rate_mode = o->'plan'->'mode'->>'from' AND z.exchange_rate = (o->'plan'->'rate'->>'from')::numeric
       AND (z.payment_days <> (o->'plan'->'days'->>'to')::integer OR z.exchange_rate_mode <> o->'plan'->'mode'->>'to' OR z.exchange_rate <> (o->'plan'->'rate'->>'to')::numeric);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN
      IF NOT EXISTS (SELECT 1 FROM public.wo_payment_plan z WHERE z.plan_id = v_plan AND z.payment_days = (o->'plan'->'days'->>'to')::integer AND z.exchange_rate_mode = o->'plan'->'mode'->>'to' AND z.exchange_rate = (o->'plan'->'rate'->>'to')::numeric) THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ': el encabezado del plan no es ni el anterior ni el esperado'); END IF;
      PERFORM pg_temp.aj_count('plan_noop', 1);
    ELSE PERFORM pg_temp.aj_count('plan', n); END IF;
    -- Bajas: solo cuotas fee pendientes sin historial ni vínculos (el guard de borrado sigue activo).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'deletes') LOOP
      IF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x#>>'{}')::integer AND i.installment_type = 'fee' AND (i.status <> 'Pending' OR EXISTS (SELECT 1 FROM public.wo_installment_events ev WHERE ev.installment_id = i.installment_id) OR EXISTS (SELECT 1 FROM public.wo_installment_notes nn WHERE nn.installment_id = i.installment_id) OR EXISTS (SELECT 1 FROM public.wo_installment_adjustments a WHERE a.installment_id = i.installment_id))) THEN
        PERFORM pg_temp.aj_fail('BAJA', s.cot || ' cuota ' || (x#>>'{}') || ': no está pendiente o tiene historial, notas o ajustes');
      END IF;
      DELETE FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x#>>'{}')::integer AND i.installment_type = 'fee';
      GET DIAGNOSTICS n = ROW_COUNT;
      PERFORM pg_temp.aj_count(CASE WHEN n = 0 THEN 'baja_noop' ELSE 'baja' END, 1);
    END LOOP;
    -- Cuotas: actualizar las existentes (misma identidad) e insertar las nuevas (solo las marcadas en el CSV).
    FOR x IN SELECT value FROM jsonb_array_elements(o->'installments') LOOP
      IF (x->>'insert')::boolean THEN
        IF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer) THEN
          -- Ya existe: debe estar exactamente en el resultado esperado (no-op); si no, el lote se detiene.
          IF NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee'
                AND i.percentage = (x->'pct'->>'to')::numeric AND i.amount = (x->'amount'->>'to')::numeric AND i.currency = x->'currency'->>'to'
                AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'to', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'to', '')::date
                AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'to', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'to', '')::numeric) THEN
            PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': ya existe y no coincide con la cuota esperada');
          END IF;
          PERFORM pg_temp.aj_count('cuota_insert_noop', 1);
        ELSE
          INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, agreed_invoice_date, agreed_payment_date, percentage, amount, status, installment_type, currency, invoice_exchange_rate, payment_exchange_rate)
          VALUES (v_plan, s.wo_id, (x->>'number')::integer, NULLIF(x->'agreedInvoice'->>'to', '')::date, NULLIF(x->'agreedPayment'->>'to', '')::date, (x->'pct'->>'to')::numeric, (x->'amount'->>'to')::numeric, 'Pending', 'fee', x->'currency'->>'to', NULLIF(x->'invoiceRate'->>'to', '')::numeric, NULLIF(x->'paymentRate'->>'to', '')::numeric);
          PERFORM pg_temp.aj_count('cuota_insert', 1);
        END IF;
      ELSE
        UPDATE public.wo_payment_installments i SET percentage = (x->'pct'->>'to')::numeric, amount = (x->'amount'->>'to')::numeric, currency = x->'currency'->>'to',
               agreed_invoice_date = NULLIF(x->'agreedInvoice'->>'to', '')::date, agreed_payment_date = NULLIF(x->'agreedPayment'->>'to', '')::date,
               invoice_exchange_rate = NULLIF(x->'invoiceRate'->>'to', '')::numeric, payment_exchange_rate = NULLIF(x->'paymentRate'->>'to', '')::numeric
         WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee' AND i.status = 'Pending'
           AND i.percentage = (x->'pct'->>'from')::numeric AND i.amount = (x->'amount'->>'from')::numeric AND i.currency = x->'currency'->>'from'
           AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'from', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'from', '')::date
           AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'from', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'from', '')::numeric
           AND NOT (i.percentage = (x->'pct'->>'to')::numeric AND i.amount = (x->'amount'->>'to')::numeric AND i.currency = x->'currency'->>'to'
                AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'to', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'to', '')::date
                AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'to', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'to', '')::numeric);
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n = 0 THEN
          IF NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee'
                AND i.percentage = (x->'pct'->>'to')::numeric AND i.amount = (x->'amount'->>'to')::numeric AND i.currency = x->'currency'->>'to'
                AND i.agreed_invoice_date IS NOT DISTINCT FROM NULLIF(x->'agreedInvoice'->>'to', '')::date AND i.agreed_payment_date IS NOT DISTINCT FROM NULLIF(x->'agreedPayment'->>'to', '')::date
                AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'to', '')::numeric AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'to', '')::numeric) THEN
            PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': no está ni en el estado anterior ni en el esperado');
          END IF;
          PERFORM pg_temp.aj_count('cuota_noop', 1);
        ELSE PERFORM pg_temp.aj_count('cuota', n); END IF;
      END IF;
    END LOOP;
    -- Conciliación previa al cierre: cantidad, suma de porcentajes (99,99 a 100,01) y de importes de las cuotas fee.
    SELECT count(*), coalesce(sum(i.percentage), 0) INTO v_count, v_pct FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_type = 'fee';
    IF v_count <> (o->>'expectedFeeCount')::integer THEN PERFORM pg_temp.aj_fail('CUOTAS', s.cot || ': hay ' || v_count || ' cuotas fee y se esperaban ' || (o->>'expectedFeeCount')); END IF;
    IF v_pct < 99.99 OR v_pct > 100.01 THEN PERFORM pg_temp.aj_fail('PORCENTAJES', s.cot || ': los porcentajes suman ' || v_pct); END IF;
    -- Invariante del guard del TC (desactivado en este lote): fijo = TC de cada cuota igual al del plan; variable = pendientes sin TC capturado.
    IF (o->'plan'->'mode'->>'to') = 'fijo' THEN
      IF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_type = 'fee' AND (i.invoice_exchange_rate IS DISTINCT FROM (o->'plan'->'rate'->>'to')::numeric OR i.payment_exchange_rate IS DISTINCT FROM (o->'plan'->'rate'->>'to')::numeric)) THEN PERFORM pg_temp.aj_fail('TC_FIJO', s.cot || ': en modo fijo todas las cuotas deben llevar el TC del plan'); END IF;
    ELSIF EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_type = 'fee' AND i.status = 'Pending' AND (i.invoice_exchange_rate IS NOT NULL OR i.payment_exchange_rate IS NOT NULL)) THEN
      PERFORM pg_temp.aj_fail('TC_VARIABLE', s.cot || ': en modo variable las cuotas pendientes no llevan TC capturado');
    END IF;
    PERFORM pg_temp.aj_count('ot_verificada', 1);
  END LOOP;
END $aj$;
`;
}

// ---------------------------------------------------------------------------------------------
// Fase 75 · cobranza (transiciones, cada una en su propio UPDATE) y notas
// ---------------------------------------------------------------------------------------------
function body75(payload) {
  return `${scopeSql(payload.ots.map((o) => o.cot))}
DO $aj$
DECLARE
  v jsonb := ${jsonLiteral(payload)}::jsonb;
  o jsonb; x jsonb; s aj_scope%ROWTYPE; n integer; v_inst uuid; v_status text; v_plan uuid;
BEGIN
  FOR o IN SELECT value FROM jsonb_array_elements(v->'ots') LOOP
    SELECT * INTO s FROM aj_scope WHERE cot = o->>'cot';
    SELECT plan_id INTO v_plan FROM public.wo_payment_plan WHERE wo_id = s.wo_id;
    FOR x IN SELECT value FROM jsonb_array_elements(o->'transitions') LOOP
      SELECT i.installment_id, i.status INTO v_inst, v_status FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee';
      IF v_inst IS NULL THEN PERFORM pg_temp.aj_fail('CUOTA', s.cot || ' cuota ' || (x->>'number') || ' no existe: ejecute antes la fase 70'); END IF;
      IF v_status = 'Pending' THEN
        UPDATE public.wo_payment_installments i SET status = 'Invoiced', collection_invoice_date = (x->>'invoiceDate')::date, collection_payment_date = (x->>'dueDate')::date,
               invoice_exchange_rate = NULLIF(x->'invoiceRate'->>'to', '')::numeric
         WHERE i.installment_id = v_inst AND i.status = 'Pending' AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'from', '')::numeric;
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n <> 1 THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': el TC previo no es el esperado'); END IF;
        PERFORM pg_temp.aj_count('facturada', 1);
        v_status := 'Invoiced';
        IF x->>'to' = 'Completed' THEN
          UPDATE public.wo_payment_installments i SET status = 'Completed', payment_date_actual = (x->>'paymentDate')::date, payment_exchange_rate = NULLIF(x->'paymentRate'->>'to', '')::numeric
           WHERE i.installment_id = v_inst AND i.status = 'Invoiced';
          GET DIAGNOSTICS n = ROW_COUNT;
          IF n <> 1 THEN PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': no pasó a cobrada'); END IF;
          PERFORM pg_temp.aj_count('cobrada', 1);
        END IF;
      ELSE
        -- Ya transicionada: debe estar exactamente en el resultado esperado (no-op); cualquier otra combinación bloquea el lote.
        IF NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.installment_id = v_inst AND i.status = x->>'to'
              AND i.collection_invoice_date = (x->>'invoiceDate')::date AND i.collection_payment_date = (x->>'dueDate')::date
              AND i.payment_date_actual IS NOT DISTINCT FROM NULLIF(x->>'paymentDate', '')::date
              AND i.invoice_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'invoiceRate'->>'to', '')::numeric
              AND i.payment_exchange_rate IS NOT DISTINCT FROM NULLIF(x->'paymentRate'->>'to', '')::numeric) THEN
          PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': ya no está pendiente y no coincide con el resultado esperado (' || v_status || ')');
        END IF;
        PERFORM pg_temp.aj_count('transicion_noop', 1);
      END IF;
    END LOOP;
    -- Notas aprobadas (CA-9): sin autor ni rol (las escribe la importación) y sin duplicados por OT + cuota + texto.
    FOR x IN SELECT value FROM jsonb_array_elements(o->'notes') LOOP
      SELECT i.installment_id INTO v_inst FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee';
      IF v_inst IS NULL THEN PERFORM pg_temp.aj_fail('CUOTA', s.cot || ' cuota ' || (x->>'number') || ' no existe para la nota'); END IF;
      INSERT INTO public.wo_installment_notes (wo_id, installment_id, author_staff_id, author_role, body)
      SELECT s.wo_id, v_inst, NULL, NULL, x->>'text'
       WHERE NOT EXISTS (SELECT 1 FROM public.wo_installment_notes nn WHERE nn.wo_id = s.wo_id AND nn.installment_id = v_inst AND nn.body = x->>'text' AND nn.deleted_at IS NULL);
      GET DIAGNOSTICS n = ROW_COUNT;
      PERFORM pg_temp.aj_count(CASE WHEN n = 0 THEN 'nota_noop' ELSE 'nota' END, 1);
    END LOOP;
    PERFORM pg_temp.aj_count('ot_verificada', 1);
  END LOOP;
END $aj$;
`;
}

// ---------------------------------------------------------------------------------------------
// Fase 80 · reprogramación (solo fechas vigentes; el motivo va en el evento nuevo)
// ---------------------------------------------------------------------------------------------
function body80(payload) {
  return `${scopeSql(payload.ots.map((o) => o.cot))}
DO $aj$
DECLARE
  v jsonb := ${jsonLiteral(payload)}::jsonb;
  o jsonb; x jsonb; s aj_scope%ROWTYPE; n integer; v_inst uuid; v_plan uuid; v_days integer; v_event uuid;
BEGIN
  FOR o IN SELECT value FROM jsonb_array_elements(v->'ots') LOOP
    SELECT * INTO s FROM aj_scope WHERE cot = o->>'cot';
    SELECT plan_id, payment_days INTO v_plan, v_days FROM public.wo_payment_plan WHERE wo_id = s.wo_id;
    FOR x IN SELECT value FROM jsonb_array_elements(o->'items') LOOP
      SELECT i.installment_id INTO v_inst FROM public.wo_payment_installments i WHERE i.plan_id = v_plan AND i.installment_number = (x->>'number')::integer AND i.installment_type = 'fee';
      IF v_inst IS NULL THEN PERFORM pg_temp.aj_fail('CUOTA', s.cot || ' cuota ' || (x->>'number') || ' no existe'); END IF;
      -- Misma validación que reschedule_installment: pago ≥ facturación y ≤ facturación + 2 × plazo + 14.
      IF (x->>'currentPayment')::date < (x->>'currentInvoice')::date OR (x->>'currentPayment')::date > (x->>'currentInvoice')::date + (v_days * 2 + 14) THEN
        PERFORM pg_temp.aj_fail('VENCIMIENTO', s.cot || ' cuota ' || (x->>'number') || ': el vencimiento no corresponde a la facturación más los días de pago');
      END IF;
      UPDATE public.wo_payment_installments i SET current_invoice_date = (x->>'currentInvoice')::date, current_payment_date = (x->>'currentPayment')::date,
             confirmation_status = 'sin_gestionar', confirmed_for_date = NULL, confirmed_by = NULL, confirmed_at = NULL
       WHERE i.installment_id = v_inst AND i.status = 'Pending' AND i.current_invoice_date IS NULL AND i.current_payment_date IS NULL AND i.agreed_invoice_date <> (x->>'currentInvoice')::date;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 1 THEN
        SELECT ev.event_id INTO v_event FROM public.wo_installment_events ev WHERE ev.installment_id = v_inst AND ev.action = 'rescheduled' AND ev.event_id NOT IN (SELECT event_id FROM aj_events_before) ORDER BY ev.seq DESC LIMIT 1;
        IF v_event IS NULL THEN PERFORM pg_temp.aj_fail('EVENTO', s.cot || ' cuota ' || (x->>'number') || ': no se creó el evento de reprogramación'); END IF;
        UPDATE public.wo_installment_events SET reason = x->>'reason' WHERE event_id = v_event;
        PERFORM pg_temp.aj_count('reprogramada', 1);
      ELSE
        IF NOT EXISTS (SELECT 1 FROM public.wo_payment_installments i WHERE i.installment_id = v_inst AND i.current_invoice_date = (x->>'currentInvoice')::date AND i.current_payment_date = (x->>'currentPayment')::date)
           OR NOT EXISTS (SELECT 1 FROM public.wo_installment_events ev WHERE ev.installment_id = v_inst AND ev.action = 'rescheduled' AND ev.reason = x->>'reason') THEN
          PERFORM pg_temp.aj_fail('PREIMAGEN', s.cot || ' cuota ' || (x->>'number') || ': no está pendiente sin reprogramar ni ya reprogramada con este motivo');
        END IF;
        PERFORM pg_temp.aj_count('reprogramada_noop', 1);
      END IF;
    END LOOP;
    PERFORM pg_temp.aj_count('ot_verificada', 1);
  END LOOP;
END $aj$;
`;
}

const BODIES = Object.freeze({ "65": body65, "70": body70, "75": body75, "80": body80 });

// Genera el cuerpo SQL de un lote desde las filas YA PARSEADAS del esperado.csv. `csvSha256` es el SHA-256 del archivo completo aprobado.
export function generateLotSql({ phase, lot, rows, csvSha256 }) {
  if (!PHASES.includes(phase)) throw new Error(`fase inválida: ${phase}`);
  if (!/^[0-9a-f]{64}$/.test(csvSha256 ?? "")) throw new Error("falta el SHA-256 del esperado.csv aprobado");
  if (!BATCHES.includes(lot)) throw new Error(`lote inválido: ${lot}`);
  const lotRows = rows.filter((r) => r.fase === phase && r.lote === lot);
  const payload = PAYLOADS[phase](lotRows);
  // Un lote vacío es válido y se registra como verificado: no genera SQL.
  if (!payload.ots.length) return { empty: true, phase, lot, payload, body: null, sha256: null, cots: [] };
  const cots = payload.ots.map((o) => o.cot);
  const touches = (() => { return lotRows.some((r) => ["update", "insert", "delete"].includes(r.accion)); })();
  const body = `${prologue({ phase, lot, csvSha256 })}${BODIES[phase](payload)}${epilogue({ phase })}`;
  return { empty: false, phase, lot, payload, body, sha256: sha256Hex(body), cots, touches };
}

// Lotes con filas de la fase y su detalle de cambios (insert/update/delete) para el reporte.
export function lotsOf(rows) {
  const lots = []; for (const phase of PHASES) for (const lot of BATCHES) {
    const part = rows.filter((r) => r.fase === phase && r.lote === lot);
    const writes = part.filter((r) => ["update", "insert", "delete"].includes(r.accion));
    lots.push({ phase, lot, id: `${phase}-${lot}`, ots: new Set(part.map((r) => r.cot)).size, writes: writes.length, writeOts: new Set(writes.map((r) => r.cot)).size });
  }
  return lots;
}
export { parseExpectedCsv };
