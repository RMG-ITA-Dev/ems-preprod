// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §5, §6): ADAPTADOR DE BASE DE DATOS.
//
// Solo este módulo habla con PostgreSQL (psql por stdin, nunca por argv). Reutiliza las guardas de conexión de fase1-db.mjs
// (`connectionGuardProblems`): local exige loopback; Test y producción, el pooler con el usuario postgres.<ref>; producción además exige
// la habilitación del runbook. Las OT se identifican SIEMPRE por COT (el sufijo « - <COT>» del nombre del encargo), nunca por UUID.
//
//   readSnapshot  solo lectura: imagen de las 71 OT (preimagen `antes.json`).
//   runBatch      ejecuta el cuerpo SQL de un lote entre BEGIN y ROLLBACK | COMMIT (mismo cuerpo, mismo SHA).
//   readState     relectura posterior (la misma consulta que la preimagen) para conciliar.
import { createHash } from "node:crypto";
import { Fase1Error, classifySqlFailure, connectionGuardProblems, runPsql } from "./fase1-db.mjs";

export const LOCK_KEY = "ems:etl:ajuste-contractual";
export const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");

// Configuración mínima para las guardas de conexión. `installationId` usa el prefijo f3- porque `productionEnableProblems` extrae de él el run-id.
export function connectionConfig({ environment, runId, env = process.env }) {
  const refs = { local: "local", test: env.ETL_AJUSTE_REF_TEST ?? "slkqdcwwvmjtcbakajib", production: env.ETL_AJUSTE_REF_PRODUCTION ?? "xcdcxtduotwgwmhxvsiz" };
  return { environment, expectedProjectRef: refs[environment], supabaseUrl: environment === "local" ? (env.SUPABASE_URL || "http://127.0.0.1:18000") : `https://${refs[environment]}.supabase.co`, installationId: `f3-${environment}-${runId}` };
}

// Texto SQL con la lista de COT como literal seguro (los COT salen de un patrón estricto).
export function cotList(cots) {
  for (const cot of cots) if (!/^\d{4}\.\d{2}\.\d{3}$/.test(cot)) throw new Fase1Error("BLOQUEADO", `COT inválido: ${cot}`);
  return `ARRAY[${cots.map((cot) => `'${cot}'`).join(",")}]::text[]`;
}

// ---------------------------------------------------------------------------------------------
// Imagen de las OT (preimagen y relectura). Una sola consulta que devuelve un JSON: lo que no existe se informa, no se omite.
// ---------------------------------------------------------------------------------------------
export function snapshotSql(cots) {
  return `WITH cots AS (SELECT unnest(${cotList(cots)}) AS cot),
eng AS (
  SELECT c.cot, e.engagement_id, e.engagement_code, e.engagement_name, e.manager_id, e.partner_id, e.status
  FROM cots c LEFT JOIN public.engagements e ON e.engagement_name LIKE '% - ' || c.cot
),
dups AS (SELECT cot, count(engagement_id) AS n FROM eng GROUP BY cot)
SELECT json_build_object(
  'takenAt', now(),
  'serverVersion', current_setting('server_version'),
  'matches', (SELECT COALESCE(json_object_agg(cot, n), '{}'::json) FROM dups),
  'fingerprints', json_build_object(
    'engagements_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.engagements x WHERE x.engagement_id NOT IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL)),
    'work_orders_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.work_orders x WHERE x.engagement_id NOT IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL)),
    'wo_budget_lines_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_budget_lines x WHERE x.wo_id NOT IN (SELECT w.wo_id FROM public.work_orders w WHERE w.engagement_id IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL))),
    'wo_expense_budget_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_expense_budget x WHERE x.wo_id NOT IN (SELECT w.wo_id FROM public.work_orders w WHERE w.engagement_id IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL))),
    'wo_payment_plan_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_payment_plan x WHERE x.wo_id NOT IN (SELECT w.wo_id FROM public.work_orders w WHERE w.engagement_id IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL))),
    'wo_payment_installments_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_payment_installments x WHERE x.wo_id NOT IN (SELECT w.wo_id FROM public.work_orders w WHERE w.engagement_id IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL))),
    'wo_installment_events_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_installment_events x WHERE x.wo_id NOT IN (SELECT w.wo_id FROM public.work_orders w WHERE w.engagement_id IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL))),
    'wo_installment_notes_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_installment_notes x WHERE x.wo_id NOT IN (SELECT w.wo_id FROM public.work_orders w WHERE w.engagement_id IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL))),
    'portfolio_events_fuera', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.portfolio_events x WHERE x.engagement_id NOT IN (SELECT engagement_id FROM eng WHERE engagement_id IS NOT NULL)),
    'wo_installment_adjustments', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_installment_adjustments x),
    'time_entries', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.time_entries x),
    'timesheet_periods', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.timesheet_periods x),
    'timesheet_line_approvals', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.timesheet_line_approvals x),
    'fund_request_expenses', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.fund_request_expenses x),
    'wo_installment_expenses', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_installment_expenses x),
    'auth_users', (SELECT md5(coalesce(string_agg(x.id::text, '|' ORDER BY x.id::text), '')) FROM auth.users x),
    'staff', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.staff x),
    'user_roles', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.user_roles x),
    'clients', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.clients x),
    'activity_worksheets', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.activity_worksheets x),
    'notifications', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notifications x),
    'notification_emails', (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.notification_emails x)
  ),
  'ots', COALESCE((
    SELECT json_agg(ot ORDER BY (ot->>'cot'))
    FROM (
      SELECT json_build_object(
        'cot', e.cot,
        'engagement', json_build_object('id', e.engagement_id, 'code', e.engagement_code, 'managerId', e.manager_id, 'partnerId', e.partner_id, 'status', e.status,
          'managerName', (SELECT btrim(concat(s.first_name, ' ', s.last_name)) FROM public.staff s WHERE s.staff_id = e.manager_id),
          'managerShortName', (SELECT s.short_name FROM public.staff s WHERE s.staff_id = e.manager_id)),
        'workOrder', (SELECT json_build_object('id', w.wo_id, 'currency', w.currency, 'adjustment', w.adjustment_amount::text, 'approval', w.approval_status, 'taxRate', w.tax_rate::text, 'riskStatus', w.risk_status, 'updatedAt', w.updated_at)
                      FROM public.work_orders w WHERE w.engagement_id = e.engagement_id),
        'budgetLines', COALESCE((SELECT json_agg(json_build_object('id', l.wo_line_id, 'categoryId', l.category_id, 'category', cat.category_name, 'practice', p.code, 'hours', l.budgeted_hours::text, 'rate', l.standard_rate::text) ORDER BY p.code, cat.category_name)
                                 FROM public.wo_budget_lines l JOIN public.work_orders w ON w.wo_id = l.wo_id JOIN public.categories cat ON cat.category_id = l.category_id JOIN public.practicas p ON p.practica_id = cat.practica_id
                                 WHERE w.engagement_id = e.engagement_id), '[]'::json),
        'expenses', COALESCE((SELECT json_agg(json_build_object('id', x.wo_exp_id, 'typeId', x.expense_type_id, 'type', t.expense_name, 'amount', x.budgeted_amount::text) ORDER BY t.expense_name, x.wo_exp_id)
                              FROM public.wo_expense_budget x JOIN public.work_orders w ON w.wo_id = x.wo_id JOIN public.expense_types t ON t.expense_type_id = x.expense_type_id
                              WHERE w.engagement_id = e.engagement_id), '[]'::json),
        'plan', (SELECT json_build_object('id', z.plan_id, 'days', z.payment_days, 'mode', z.exchange_rate_mode, 'rate', z.exchange_rate::text)
                 FROM public.wo_payment_plan z JOIN public.work_orders w ON w.wo_id = z.wo_id WHERE w.engagement_id = e.engagement_id),
        'installments', COALESCE((SELECT json_agg(json_build_object(
              'id', i.installment_id, 'number', i.installment_number, 'type', i.installment_type, 'status', i.status, 'currency', i.currency,
              'percentage', i.percentage::text, 'amount', i.amount::text,
              'agreedInvoice', i.agreed_invoice_date, 'agreedPayment', i.agreed_payment_date, 'currentInvoice', i.current_invoice_date, 'currentPayment', i.current_payment_date,
              'collectionInvoice', i.collection_invoice_date, 'collectionPayment', i.collection_payment_date, 'paymentActual', i.payment_date_actual,
              'invoiceRate', i.invoice_exchange_rate::text, 'paymentRate', i.payment_exchange_rate::text, 'invoiceRateDate', i.invoice_exchange_rate_date, 'paymentRateDate', i.payment_exchange_rate_date,
              'confirmation', i.confirmation_status, 'confirmedFor', i.confirmed_for_date, 'updatedAt', i.updated_at,
              'events', (SELECT count(*) FROM public.wo_installment_events ev WHERE ev.installment_id = i.installment_id)) ORDER BY i.installment_type, i.installment_number)
              FROM public.wo_payment_installments i JOIN public.work_orders w ON w.wo_id = i.wo_id WHERE w.engagement_id = e.engagement_id), '[]'::json),
        'portfolioEvents', COALESCE((SELECT json_agg(json_build_object('type', pe.event_type, 'subject', (SELECT s.short_name FROM public.staff s WHERE s.staff_id = pe.subject_staff_id), 'previous', (SELECT s.short_name FROM public.staff s WHERE s.staff_id = pe.previous_staff_id)) ORDER BY pe.occurred_at, pe.event_id)
                                     FROM public.portfolio_events pe WHERE pe.engagement_id = e.engagement_id), '[]'::json),
        'notes', COALESCE((SELECT json_agg(json_build_object('id', n.note_id, 'installmentId', n.installment_id, 'body', n.body, 'authorStaffId', n.author_staff_id, 'authorRole', n.author_role, 'deletedAt', n.deleted_at) ORDER BY n.created_at, n.note_id)
                           FROM public.wo_installment_notes n JOIN public.work_orders w ON w.wo_id = n.wo_id WHERE w.engagement_id = e.engagement_id), '[]'::json)
      ) AS ot
      FROM eng e WHERE e.engagement_id IS NOT NULL
    ) q
  ), '[]'::json)
)::text;`;
}

// Catálogo de personal activo (solo nombre y alias) para resolver al gerente por nombre.
export const STAFF_CATALOG_SQL = `SELECT COALESCE(json_agg(json_build_object('id', s.staff_id, 'name', btrim(concat(s.first_name, ' ', s.last_name)), 'shortName', s.short_name, 'active', s.is_active) ORDER BY s.short_name, s.staff_id), '[]'::json)::text FROM public.staff s WHERE s.deleted_at IS NULL;`;

export const factsSql = (managerAlias, { hasCron = true } = {}) => `SELECT json_build_object(
  'currentUser', current_user,
  'ownsTables', (SELECT bool_and(pg_get_userbyid(c.relowner) = current_user OR pg_has_role(current_user, c.relowner, 'USAGE')) FROM pg_class c WHERE c.oid IN ('public.engagements'::regclass, 'public.work_orders'::regclass, 'public.wo_payment_plan'::regclass, 'public.wo_payment_installments'::regclass)),
  'triggers', (SELECT COALESCE(json_agg(json_build_object('table', c.relname, 'name', t.tgname, 'enabled', t.tgenabled) ORDER BY c.relname, t.tgname), '[]'::json) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal AND c.relname IN ('engagements','work_orders','wo_payment_plan','wo_payment_installments')),
  'technicalAdmins', (SELECT count(*) FROM public.staff s JOIN public.user_roles ur ON ur.user_id = s.auth_user_id WHERE lower(s.email) = 'admin@ruizmier.com' AND ur.role = 'admin' AND ur.role_key = 'admin'),
  'crons', ${hasCron ? "(SELECT json_build_object('total', count(*), 'active', count(*) FILTER (WHERE active)) FROM cron.job WHERE jobname LIKE 'notif-%')" : "json_build_object('total', 0, 'active', 0, 'sinPgCron', true)"},
  'pendingEmails', (SELECT count(*) FROM public.notification_emails WHERE status IN ('pending', 'sending')),
  'staffingPendingEmails', (SELECT count(*) FROM public.notification_emails WHERE status = 'pending' AND type_key = 'engagement.staffing.changed'),
  'manager', (SELECT json_build_object('matches', count(*), 'active', count(*) FILTER (WHERE s.is_active AND s.deleted_at IS NULL), 'withRole', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = s.auth_user_id)), 'societyId', max(s.society_id::text)) FROM public.staff s WHERE s.short_name = ${managerAlias ? `'${String(managerAlias).replace(/[^a-z0-9_]/g, "")}'` : "NULL"}),
  'multiWorkOrderEngagements', (SELECT count(*) FROM (SELECT engagement_id FROM public.work_orders GROUP BY engagement_id HAVING count(*) > 1) q),
  'feeInstallmentsOtherTypes', (SELECT count(*) FROM public.wo_payment_installments WHERE installment_type <> 'fee')
)::text;`;


const lastJson = (stdout) => { const line = String(stdout).trim().split("\n").filter(Boolean).at(-1); try { return JSON.parse(line); } catch { throw new Fase1Error("SQL", "el ajuste no recibió JSON SQL interpretable"); } };

export function createAjusteDb({ config, env = process.env, execFileImpl } = {}) {
  const guard = () => { const issues = connectionGuardProblems(config, env); if (issues.length) throw new Fase1Error("BLOQUEADO", issues.join("; ")); };
  const read = async (sql, vars = {}) => {
    guard();
    const result = await runPsql(sql, vars, { env, execFileImpl });
    if (!result.ok) throw new Fase1Error("SQL", `lectura del ajuste fallida: ${classifySqlFailure(result).reason}`);
    return lastJson(result.stdout);
  };
  return {
    config,
    async readSnapshot(cots) {
      const snapshot = await read(snapshotSql(cots));
      const missing = cots.filter((cot) => (snapshot.matches?.[cot] ?? 0) !== 1);
      if (missing.length) throw new Fase1Error("BLOQUEADO", `COT sin coincidencia única en el destino: ${missing.map((cot) => `${cot}=${snapshot.matches?.[cot] ?? 0}`).join(", ")}`);
      return snapshot;
    },
    async readStaffCatalog() { return read(STAFF_CATALOG_SQL); },
    async readFacts(managerAlias = null) { const hasCron = (await read("SELECT to_json(to_regclass('cron.job') IS NOT NULL)::text")) === true; return read(factsSql(managerAlias, { hasCron })); },
    async scalar(sql) { guard(); const r = await runPsql(sql, {}, { env, execFileImpl }); if (!r.ok) throw new Fase1Error("SQL", `consulta fallida: ${classifySqlFailure(r).reason}`); return String(r.stdout).trim().split("\n").filter(Boolean).at(-1) ?? ""; },
    // Ejecuta el CUERPO de un lote (sin BEGIN ni cierre) y lo cierra con ROLLBACK o COMMIT. Devuelve el JSON final del cuerpo (el reporte de
    // conciliación previa al cierre). Un fallo ANTES del cierre es seguro (nada se escribió). Un fallo tras enviar COMMIT es resultado INCIERTO.
    async runBatch({ body, mode }) {
      if (!["rollback", "commit"].includes(mode)) throw new Fase1Error("BLOQUEADO", `modo inválido: ${mode}`);
      guard();
      const closing = mode === "commit" ? "COMMIT;" : "ROLLBACK;";
      const script = `BEGIN;\n${body}\n${closing}\n`;
      const result = await runPsql(script, { lock_key: LOCK_KEY }, { env, execFileImpl, timeoutMs: 300_000 });
      if (result.ok) return { ok: true, report: lastReport(result.stdout), stdout: result.stdout };
      const failure = classifySqlFailure(result);
      const marker = (result.stderr ?? "").match(/AJUSTE_[A-Z_]+[^\n]*/);
      if (marker) throw new Fase1Error("BLOQUEADO", marker[0].trim(), { stderr: result.stderr });
      throw new Fase1Error(mode === "commit" && failure.kind !== "tool" ? "SQL_INCIERTO" : "SQL", failure.reason, { stderr: result.stderr });
    },
  };
}

// El cuerpo termina con una línea `AJUSTE_REPORT <json>` (el resultado de su propia conciliación previa al cierre).
function lastReport(stdout) {
  const line = String(stdout).split("\n").map((l) => l.trim()).filter((l) => l.startsWith("AJUSTE_REPORT ")).at(-1);
  if (!line) return null;
  try { return JSON.parse(line.slice("AJUSTE_REPORT ".length)); } catch { return null; }
}
