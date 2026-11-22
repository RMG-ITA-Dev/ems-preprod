// Asignaciones iniciales de los encargos de cliente migrados (bugs/ETL/asignaciones/plan_v2.md).
// Funciones puras: sin base de datos, sin red, sin reloj. La consola (asignaciones.mjs) les pasa lo que leyó del destino.
import { createHash, randomUUID } from "node:crypto";
import { Fase1Error } from "./fase1-db.mjs";
import { assertEndDateCounts } from "./snapshot-manifest.mjs";

/** Inicio mínimo de toda asignación (decisiones.md: «la fecha posterior entre el 01/11/2026 y el inicio de la OT»). */
export const WINDOW_START = "2026-11-01";
/** Ventana de horas reales que suma personas al encargo (decisiones.md, ambos extremos inclusive). */
export const HOURS_FROM = "2026-10-01";
export const HOURS_TO = "2026-10-31";
/** 40 h y 100 % por persona, en décimas (la interfaz de asignaciones usa un decimal en ambas columnas). */
export const WEEKLY_TENTHS = 400;
export const ALLOCATION_TENTHS = 1000;
/** Los seis campos del equipo principal del encargo, en el orden en que se informan. */
export const ROLE_COLUMNS = Object.freeze([
  ["partner", "partner_id"], ["manager", "manager_id"], ["sqr", "sqr_id"],
  ["encargado", "encargado_id"], ["specialist_it", "specialist_it_id"], ["specialist_tax", "specialist_tax_id"],
]);
export const TERMINAL_OVERRIDES = Object.freeze([6, 7, 9]);
export const DECISIONS = Object.freeze(["excluir", "incluir"]);

const blocked = (message) => { throw new Fase1Error("BLOQUEADO", message); };
const iso = (value) => String(value ?? "").trim().slice(0, 10);
export const pairKey = (engagementId, staffId) => `${engagementId}|${staffId}`;
export const stable = (value) => Array.isArray(value) ? `[${value.map(stable).join(",")}]` : value && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}` : JSON.stringify(value);
export const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const sameNumber = (a, b) => Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) < 1e-9;
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Bloques de F3 que deben estar confirmados y con acta antes de asignar nada. */
export const F3_BLOCKS = Object.freeze(["client-engagements", "administrative-engagements", "matrices", "work-orders", "hours"]);
/**
 * ¿La carga F3 terminó? El estado global `ACEPTADO` figura en STATES de fase3.mjs pero ningún código lo asigna: el estado final real de
 * un journal es HORAS_VERIFICADAS, con los cinco bloques CONFIRMADA y su acta (`acceptedAt`). Es lo que se exige (verificado contra los
 * journals de local, Test y producción). Devuelve el problema o null.
 */
export function f3JournalProblem(journal, binding = null) {
  if (!journal) return "falta el journal F3";
  // Mismo vínculo que exige F3 (fase3.mjs): el journal es de esta instalación y proyecto, y del mismo manifiesto del snapshot.
  if (binding) {
    if (journal.installationId !== binding.installationId || journal.projectRef !== binding.projectRef) return "journal F3 de otra instalación o proyecto";
    if (journal.snapshotManifestSha256 !== undefined && binding.snapshotManifestSha256 !== undefined && journal.snapshotManifestSha256 !== binding.snapshotManifestSha256) return "el manifiesto del snapshot no es el del journal F3";
  }
  if (!["HORAS_VERIFICADAS", "ACEPTADO"].includes(journal.state)) return `el journal F3 está en ${journal.state}, no en HORAS_VERIFICADAS (carga terminada)`;
  const open = F3_BLOCKS.filter((block) => journal.units?.[block]?.state !== "CONFIRMADA" || !journal.blocks?.[block]?.acceptedAt);
  return open.length ? `bloques F3 sin confirmar o sin acta: ${open.join(", ")}` : null;
}

/**
 * Universo cerrado: los encargos de cliente que cargó F3, tomados del journal y cruzados con el CSV y con la base.
 * Sin respaldo heurístico: si algo no cuadra, BLOQUEADO.
 * `dbFacts`: filas de `engagements` con `work_orders` (conteo) tal como las lee el adaptador.
 */
export function buildUniverse({ journal, clientRows, clientFingerprint, expectedCount = null, adminCots = [], dbFacts = [], binding = null }) {
  if (!journal) blocked("falta el journal F3 de la instalación: sin él no hay universo de encargos (no se infiere por la base)");
  const problems = [];
  const closed = f3JournalProblem(journal, binding); if (closed) problems.push(closed);
  const entries = journal.units?.["client-engagements"]?.result?.engagements;
  if (!Array.isArray(entries) || entries.length === 0) blocked("el journal F3 no trae units[\"client-engagements\"].result.engagements");
  if (expectedCount !== null && entries.length !== expectedCount) problems.push(`el journal F3 trae ${entries.length} encargos de cliente y se esperan ${expectedCount}`);
  const cots = entries.map((entry) => entry.sourceKey); const ids = entries.map((entry) => entry.engagementId);
  if (new Set(cots).size !== cots.length) problems.push("COT repetido en el journal F3");
  if (new Set(ids).size !== ids.length) problems.push("engagementId repetido en el journal F3");
  if (journal.inputs?.clientEngagements !== clientFingerprint) problems.push("la huella del CSV de encargos de cliente no es la registrada en el journal F3");
  const csvCots = new Set((clientRows ?? []).map((row) => row.legacy_cot));
  if (csvCots.size !== cots.length || cots.some((cot) => !csvCots.has(cot))) problems.push("el conjunto de COT del CSV no coincide con el del journal F3");
  const admin = new Set(adminCots); const crossed = cots.filter((cot) => admin.has(cot));
  if (crossed.length) problems.push(`COT presentes también en el mapa de administrativos: ${crossed.slice(0, 5).join(", ")}`);
  const facts = new Map(dbFacts.map((row) => [row.engagement_id, row]));
  const merged = [];
  for (const entry of entries) {
    const fact = facts.get(entry.engagementId);
    if (!fact) { problems.push(`${entry.sourceKey}: el encargo ${entry.engagementId} no existe en la base`); continue; }
    if (Number(fact.funcion) !== 1) problems.push(`${entry.sourceKey}: funcion=${fact.funcion}, no es un encargo de cliente (1)`);
    if (Number(fact.work_orders) !== 1) problems.push(`${entry.sourceKey}: ${fact.work_orders} filas de work_orders (se espera 1)`);
    merged.push({ cot: entry.sourceKey, engagementId: entry.engagementId, engagementCode: fact.engagement_code ?? entry.engagementCode ?? null, facts: fact });
  }
  if (problems.length) blocked(`universo de asignaciones no válido: ${problems.join("; ")}`);
  merged.sort((a, b) => compareText(a.cot, b.cot));
  return Object.freeze({ engagements: merged, ids: merged.map((row) => row.engagementId).sort(), byId: new Map(merged.map((row) => [row.engagementId, row])), byCot: new Map(merged.map((row) => [row.cot, row])) });
}

/**
 * Personas candidatas por encargo: los seis campos del equipo ∪ quien cargó horas reales (no pronóstico) del 01/10 al 31/10.
 * Cada par guarda su procedencia. `team`: filas de engagements con las seis columnas; `hours`: filas crudas de time_entries.
 */
export function collectCandidates({ team, hours }) {
  const pairs = new Map();
  const touch = (engagementId, staffId) => {
    const key = pairKey(engagementId, staffId);
    if (!pairs.has(key)) pairs.set(key, { engagementId, staffId, roles: [], octoberHours: 0 });
    return pairs.get(key);
  };
  for (const row of team ?? []) for (const [role, column] of ROLE_COLUMNS) {
    const staffId = row[column]; if (!staffId) continue;
    const pair = touch(row.engagement_id, staffId); if (!pair.roles.includes(role)) pair.roles.push(role);
  }
  for (const row of hours ?? []) {
    const day = iso(row.date_worked); const logged = Number(row.hours_logged);
    if (!row.staff_id || day < HOURS_FROM || day > HOURS_TO || !(logged > 0) || row.is_forecast === true) continue;
    const pair = touch(row.engagement_id, row.staff_id); pair.octoberHours = Math.round((pair.octoberHours + logged) * 100) / 100;
  }
  return [...pairs.values()].sort((a, b) => compareText(pairKey(a.engagementId, a.staffId), pairKey(b.engagementId, b.staffId)));
}

/**
 * INCLUIDA: activa, asignable y con categoría de la práctica del encargo. INACTIVA: se omite y se informa (no admite resolución).
 * EXCEPCION: activa pero con is_schedulable falso, sin categoría o con categoría de otra práctica (bloquea hasta resolverse).
 * `staffById`: Map staff_id → {is_active, is_schedulable, category_id}; `categoryPractice`: Map category_id → código de práctica;
 * `engagementPractice`: Map engagement_id → código de práctica (null = sin cota, como el trigger de práctica).
 */
export function classifyPairs({ pairs, staffById, categoryPractice, engagementPractice }) {
  return pairs.map((pair) => {
    const staff = staffById.get(pair.staffId);
    if (!staff || staff.is_active !== true) return { ...pair, class: "INACTIVA", reason: staff ? "ficha inactiva" : "ficha ausente" };
    if (staff.is_schedulable !== true) return { ...pair, class: "EXCEPCION", reason: "no_asignable" };
    if (!staff.category_id) return { ...pair, class: "EXCEPCION", reason: "sin_categoria" };
    const practice = engagementPractice.get(pair.engagementId);
    if (practice !== null && practice !== undefined && categoryPractice.get(staff.category_id) !== practice) return { ...pair, class: "EXCEPCION", reason: "categoria_otra_practica", categoryId: staff.category_id };
    return { ...pair, class: "INCLUIDA", categoryId: staff.category_id };
  });
}

/**
 * Aplica las resoluciones individuales de excepciones (`{cot, staffId, decision, categoryId?, motivo, evidencia}`).
 * `excluir` siempre es válida. `incluir` solo con persona activa y asignable y una categoría de la práctica del encargo;
 * nunca fuerza a una persona no asignable ni reabre una inactiva. Devuelve los pares resultantes y las excepciones sin resolver.
 */
export function applyResolutions({ classified, resolutions = [], staffById, categoryPractice, engagementPractice, engagementByCot }) {
  const byKey = new Map(classified.map((pair) => [pairKey(pair.engagementId, pair.staffId), { ...pair }]));
  const seen = new Set();
  for (const resolution of resolutions) {
    const label = `resolución ${resolution?.cot ?? "?"}/${resolution?.staffId ?? "?"}`;
    if (!resolution || typeof resolution !== "object") blocked("resolución inválida");
    if (!DECISIONS.includes(resolution.decision)) blocked(`${label}: decision debe ser excluir o incluir`);
    if (!String(resolution.motivo ?? "").trim() || !String(resolution.evidencia ?? "").trim()) blocked(`${label}: exige motivo y evidencia`);
    const engagementId = engagementByCot.get(resolution.cot);
    if (!engagementId) blocked(`${label}: el COT no pertenece al universo`);
    if (!resolution.staffId) blocked(`${label}: falta staffId`);
    const key = pairKey(engagementId, resolution.staffId);
    if (seen.has(key)) blocked(`${label}: resolución duplicada`);
    seen.add(key);
    const current = byKey.get(key);
    if (resolution.decision === "excluir") {
      if (current) byKey.set(key, { ...current, class: current.class === "INACTIVA" ? "INACTIVA" : "EXCLUIDA", resolution: resolution.motivo });
      continue;
    }
    if (current?.class === "INCLUIDA") blocked(`${label}: ya está incluida; no hay nada que forzar`);
    if (current?.class === "INACTIVA") blocked(`${label}: una persona inactiva nunca se asigna`);
    const staff = staffById.get(resolution.staffId);
    if (!staff || staff.is_active !== true || staff.is_schedulable !== true) blocked(`${label}: solo se incluye a una persona activa y asignable`);
    const practice = engagementPractice.get(engagementId);
    if (!resolution.categoryId) blocked(`${label}: incluir exige categoryId`);
    if (practice !== null && practice !== undefined && categoryPractice.get(resolution.categoryId) !== practice) blocked(`${label}: la categoría no pertenece a la práctica del encargo`);
    byKey.set(key, { ...(current ?? { engagementId, staffId: resolution.staffId, roles: [], octoberHours: 0 }), class: "INCLUIDA", categoryId: resolution.categoryId, resolution: resolution.motivo });
  }
  const pairs = [...byKey.values()].sort((a, b) => compareText(pairKey(a.engagementId, a.staffId), pairKey(b.engagementId, b.staffId)));
  return { pairs, unresolved: pairs.filter((pair) => pair.class === "EXCEPCION") };
}

/** Fechas de un encargo: inicio = max(01/11/2026, start_date del ENCARGO); fin = end_date vigente. Nunca se cambian. */
export function computeDates(facts, csvRow = null, cot = "") {
  const startDate = iso(facts?.start_date); const endDate = iso(facts?.end_date); const problems = [];
  if (!startDate || !endDate) problems.push(`${cot}: start_date o end_date nulas`);
  const start = startDate && startDate > WINDOW_START ? startDate : WINDOW_START;
  if (startDate && endDate && endDate < start) problems.push(`${cot}: el fin ${endDate} es anterior al inicio calculado ${start}`);
  if (csvRow && startDate && iso(csvRow.ems_start_date) !== startDate) problems.push(`${cot}: start_date ${startDate} distinto de ems_start_date del CSV (${iso(csvRow.ems_start_date) || "vacío"})`);
  return { start, end: endDate, startDate, problems };
}

/** Fechas de todo el universo y su precondición con el manifiesto (45/110 al 06/11). Cualquier divergencia detiene el plan. */
export function planDates({ universe, clientRows, manifest, environment }) {
  const csv = new Map((clientRows ?? []).map((row) => [row.legacy_cot, row]));
  const byEngagement = new Map(); const problems = []; let startsAfterWindow = 0;
  for (const entry of universe.engagements) {
    const result = computeDates(entry.facts, csv.get(entry.cot), entry.cot);
    problems.push(...result.problems);
    if (result.startDate && result.startDate > WINDOW_START) startsAfterWindow += 1;
    byEngagement.set(entry.engagementId, result);
  }
  try { assertEndDateCounts(universe.engagements.map((entry) => iso(entry.facts.end_date)), manifest?.f3?.endDates, environment); } catch (error) { problems.push(error.message); }
  if (problems.length) blocked(`fechas de los encargos fuera de lo esperado (el ambiente no está en estado post-ETL; se comprueba antes de seguir): ${problems.join("; ")}`);
  return { byEngagement, startsAfterWindow };
}

/** Reparte `total` décimas entre `n` filas: las primeras `total mod n` reciben una décima más. */
export function splitTenths(total, n) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError("n debe ser un entero positivo");
  const quotient = Math.floor(total / n); const remainder = total % n;
  return Array.from({ length: n }, (_, index) => (index < remainder ? quotient + 1 : quotient));
}
export const formatTenths = (tenths) => `${Math.floor(tenths / 10)}.${tenths % 10}`;

/** 40 h y 100 % por persona entre sus encargos incluidos (orden: fin DESC, COT ASC). Suma exacta; diferencia máxima de 0,1 entre dos filas. */
export function distribute({ included, datesByEngagement, universe }) {
  const byStaff = new Map();
  for (const pair of included) { if (!byStaff.has(pair.staffId)) byStaff.set(pair.staffId, []); byStaff.get(pair.staffId).push(pair); }
  const targets = [];
  for (const [staffId, rows] of byStaff) {
    const ordered = rows.map((pair) => ({ pair, dates: datesByEngagement.get(pair.engagementId), cot: universe.byId.get(pair.engagementId).cot }))
      .sort((a, b) => compareText(b.dates.end, a.dates.end) || compareText(a.cot, b.cot));
    const hours = splitTenths(WEEKLY_TENTHS, ordered.length); const allocation = splitTenths(ALLOCATION_TENTHS, ordered.length);
    ordered.forEach(({ pair, dates, cot }, index) => targets.push({
      cot, engagementId: pair.engagementId, staffId, categoryId: pair.categoryId, startDate: dates.start, endDate: dates.end,
      hoursTenths: hours[index], allocationTenths: allocation[index], hoursPerWeek: formatTenths(hours[index]), allocationPercent: formatTenths(allocation[index]),
      roles: pair.roles, octoberHours: pair.octoberHours,
    }));
  }
  return targets.sort((a, b) => compareText(a.cot, b.cot) || compareText(a.staffId, b.staffId));
}

const desiredMatches = (row, target) => iso(row.start_date) === target.startDate && iso(row.end_date) === target.endDate
  && sameNumber(row.hours_per_week, target.hoursPerWeek) && sameNumber(row.allocation_percent, target.allocationPercent)
  && row.category_id === target.categoryId && row.status === "PROPOSED";

/**
 * Reconciliación por par (encargo, persona), solo dentro del universo. Una fila viva por par objetivo (la de menor created_at);
 * las demás vivas, las `deleted_at` y las de pares no objetivo se borran físicamente. Sin fila viva se inserta con un UUID reservado.
 * `existing`: TODAS las filas del universo (vivas o no), con las columnas de la tabla.
 */
export function reconcileExisting({ targets, existing, universeIds, newId = randomUUID }) {
  const scope = new Set(universeIds); const rows = (existing ?? []).filter((row) => scope.has(row.engagement_id));
  const targetByKey = new Map(targets.map((target) => [pairKey(target.engagementId, target.staffId), target]));
  const live = new Map(); const deletes = new Map();
  const drop = (row) => deletes.set(row.assignment_id, { assignmentId: row.assignment_id, before: row });
  for (const row of rows) {
    const key = pairKey(row.engagement_id, row.staff_id);
    if (row.deleted_at || !targetByKey.has(key)) { drop(row); continue; }
    if (!live.has(key)) live.set(key, []); live.get(key).push(row);
  }
  const updates = []; const inserts = []; const unchanged = [];
  for (const target of targets) {
    const key = pairKey(target.engagementId, target.staffId);
    const candidates = (live.get(key) ?? []).sort((a, b) => compareText(String(a.created_at), String(b.created_at)) || compareText(a.assignment_id, b.assignment_id));
    if (!candidates.length) {
      inserts.push({ assignmentId: newId(), engagementId: target.engagementId, staffId: target.staffId, categoryId: target.categoryId, startDate: target.startDate, endDate: target.endDate, hoursPerWeek: target.hoursPerWeek, allocationPercent: target.allocationPercent });
      continue;
    }
    const [keeper, ...extra] = candidates; extra.forEach(drop);
    if (desiredMatches(keeper, target)) { unchanged.push(keeper.assignment_id); continue; }
    updates.push({ assignmentId: keeper.assignment_id, engagementId: target.engagementId, staffId: target.staffId, before: keeper, after: { categoryId: target.categoryId, startDate: target.startDate, endDate: target.endDate, hoursPerWeek: target.hoursPerWeek, allocationPercent: target.allocationPercent, status: "PROPOSED" } });
  }
  const byId = (a, b) => compareText(a.assignmentId, b.assignmentId);
  return { unchanged: unchanged.sort(), updates: updates.sort(byId), inserts: inserts.sort(byId), deletes: [...deletes.values()].sort(byId) };
}

/**
 * Puertas del destino para el `preflight` (plan_v2 §6): conexión propietaria de la tabla (ALTER TABLE … TRIGGER), trigger de avisos
 * habilitado (`tgenabled = 'O'`), columnas numeric sin escala (décimas admitidas), los CHECK de rango y el administrador técnico.
 */
export function targetProblems(facts) {
  const problems = [];
  if (!facts?.owner) problems.push("la conexión no es propietaria de public.engagement_assignments (hace falta para ALTER TABLE … TRIGGER)");
  if (facts?.trigger !== "O") problems.push(`tr_notify_engagement_staffing con tgenabled=${facts?.trigger ?? "ausente"} (se espera O)`);
  if (facts?.hoursScale != null || facts?.allocationScale != null) problems.push(`hours_per_week/allocation_percent con escala fija (${facts?.hoursScale}/${facts?.allocationScale}): el reparto en décimas exige numeric sin escala`);
  if (!/> \(0\)::numeric/.test(facts?.hoursCheck ?? "") || !/<= \(80\)::numeric/.test(facts?.hoursCheck ?? "")) problems.push("falta el CHECK chk_assignment_hours (> 0 y <= 80)");
  if (!/> \(0\)::numeric/.test(facts?.allocationCheck ?? "") || !/<= \(100\)::numeric/.test(facts?.allocationCheck ?? "")) problems.push("falta el CHECK chk_assignment_allocation (> 0 y <= 100)");
  if (!facts?.technicalAdminOk) problems.push("technicalAdminId no es el administrador bootstrap (ficha enlazada con rol admin/admin)");
  return problems;
}

/** Invariantes del plan antes de congelarlo; el SQL de `apply` repite las mismas dentro de la transacción. */
export function validatePlan(plan) {
  const problems = []; const universe = new Set(plan.universe.engagementIds);
  const keys = new Set(); const sums = new Map();
  for (const target of plan.targets) {
    if (!universe.has(target.engagementId)) problems.push(`${target.cot}: fuera del universo`);
    const key = pairKey(target.engagementId, target.staffId);
    if (keys.has(key)) problems.push(`${target.cot}: par repetido`); keys.add(key);
    if (!(target.hoursTenths > 0) || !(target.allocationTenths > 0)) problems.push(`${target.cot}: horas o porcentaje no positivos`);
    if (target.endDate < target.startDate) problems.push(`${target.cot}: fin anterior al inicio`);
    const sum = sums.get(target.staffId) ?? { hours: 0, allocation: 0 }; sum.hours += target.hoursTenths; sum.allocation += target.allocationTenths; sums.set(target.staffId, sum);
  }
  for (const [staffId, sum] of sums) if (sum.hours !== WEEKLY_TENTHS || sum.allocation !== ALLOCATION_TENTHS) problems.push(`${staffId}: suma ${sum.hours / 10} h / ${sum.allocation / 10} %`);
  const ops = plan.operations; const ids = [...ops.updates.map((op) => op.assignmentId), ...ops.inserts.map((op) => op.assignmentId), ...ops.deletes.map((op) => op.assignmentId), ...ops.unchanged];
  if (new Set(ids).size !== ids.length) problems.push("un assignment_id aparece en más de una operación");
  if (ops.updates.length + ops.inserts.length + ops.unchanged.length !== plan.targets.length) problems.push("operaciones y objetivos no cuadran");
  for (const op of [...ops.updates, ...ops.inserts]) if (!universe.has(op.engagementId)) problems.push(`${op.assignmentId}: operación fuera del universo`);
  for (const op of ops.deletes) if (!universe.has(op.before.engagement_id)) problems.push(`${op.assignmentId}: borrado fuera del universo`);
  if (problems.length) blocked(`plan de asignaciones inválido: ${problems.join("; ")}`);
  return true;
}

/**
 * Columnas que el lote no toca: una fila que ya estaba en el respaldo debe conservarlas tal cual; una fila nueva debe tener notes,
 * requirement_id y deleted_at nulos. Si no, alguien editó el destino después del lote y su imagen no puede adoptarse como línea base.
 * Devuelve null si todo coincide o el motivo para el mensaje de BLOQUEADO.
 */
export function preservedColumnsProblem(currentRows, backupRows, operations = null) {
  const before = new Map(backupRows.map((row) => [row.assignment_id, row]));
  if (operations) {
    // Identidades: los ids actuales son exactamente los del respaldo menos los borrados del plan, más los insertados del plan.
    const expected = new Set(backupRows.map((row) => row.assignment_id));
    for (const op of operations.deletes ?? []) expected.delete(op.assignmentId);
    for (const op of operations.inserts ?? []) expected.add(op.assignmentId);
    const current = new Set(currentRows.map((row) => row.assignment_id));
    const extra = [...current].filter((id) => !expected.has(id)); const missing = [...expected].filter((id) => !current.has(id));
    if (extra.length || missing.length) return `filas que no son las del plan: ${extra.length} de más (p. ej. ${extra.slice(0, 2).join(", ") || "-"}) y ${missing.length} faltantes (p. ej. ${missing.slice(0, 2).join(", ") || "-"})`;
  }
  const differences = [];
  for (const row of currentRows) {
    const old = before.get(row.assignment_id);
    for (const column of ["notes", "requirement_id", "created_at", "created_by", "deleted_at"]) {
      if (!old && (column === "created_at" || column === "created_by")) continue;
      const expected = old ? (old[column] ?? null) : null;
      if ((row[column] ?? null) !== expected) differences.push(`${row.assignment_id}.${column}`);
    }
  }
  return differences.length ? `${differences.length} columnas ajenas al plan difieren de lo esperado (p. ej. ${differences.slice(0, 3).join(", ")})` : null;
}

/** SHA-256 canónico del plan sin su propio campo `sha256`: es lo que el operador aprueba. */
export const planHash = (plan) => { const { sha256: _omit, ...rest } = plan; return sha256Hex(stable(rest)); };
export const freezePlan = (plan) => ({ ...plan, sha256: planHash(plan) });
