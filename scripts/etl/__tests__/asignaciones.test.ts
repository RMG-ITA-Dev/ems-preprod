import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";

// Interruptor para simular un respaldo que queda truncado en disco (el rename entrega un archivo cortado). Por defecto no hace nada.
const fsHooks = vi.hoisted(() => ({ truncateBackup: false, directoryFsyncEio: false }));
vi.mock("node:fs", async (importOriginal) => {
  const actual: any = await importOriginal();
  const DIR_FD = 987654;
  const renameSync = (from: string, to: string) => {
    if (fsHooks.truncateBackup && String(to).endsWith(".respaldo.json")) actual.writeFileSync(from, actual.readFileSync(from, "utf8").slice(0, 40));
    return actual.renameSync(from, to);
  };
  // Con el interruptor, abrir un directorio devuelve un descriptor falso cuyo fsync falla con EIO (un fallo real de disco, no el de Windows).
  const openSync = (target: any, ...rest: any[]) => (fsHooks.directoryFsyncEio && actual.existsSync(target) && actual.statSync(target).isDirectory() ? DIR_FD : actual.openSync(target, ...rest));
  const fsyncSync = (fd: number) => { if (fd === DIR_FD) throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" }); return actual.fsyncSync(fd); };
  const closeSync = (fd: number) => (fd === DIR_FD ? undefined : actual.closeSync(fd));
  return { ...actual, default: { ...actual, renameSync, openSync, fsyncSync, closeSync }, renameSync, openSync, fsyncSync, closeSync };
});
import os from "node:os";
import path from "node:path";
import { Fase1Error } from "../fase1-db.mjs";
import { exitCodeFor, journalPathFor } from "../fase3.mjs";
import { fingerprint, readInput } from "../fase3-input.mjs";
import { ENGAGEMENT_HEADERS } from "../fase3-matrix.mjs";
import { readJournal, writeJournal } from "../fase1.mjs";
import { STATES, artifactPaths, createContext, loadPlan, main, parseArgs, runApply, runPlan, runPreflight, runRestore, runVerify, writeJsonAtomic } from "../asignaciones.mjs";
import { preservedColumnsProblem, sha256Hex, stable } from "../asignaciones-rules.mjs";

const E = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CAT = `c0000000-0000-4000-8000-000000000001`;
const ADMIN = "11111111-1111-4111-8111-111111111111";
const ID = "f3-ensayo-local-0001";

const FACTS = [
  { engagement_id: E(1), engagement_code: "EC-1", funcion: 1, practica: 1, start_date: "2026-01-05", end_date: "2026-11-30", engagement_state_override: null, work_orders: 1, partner_id: S(1), manager_id: S(2), sqr_id: null, encargado_id: null, specialist_it_id: null, specialist_tax_id: null },
  { engagement_id: E(2), engagement_code: "EC-2", funcion: 1, practica: 1, start_date: "2026-01-05", end_date: "2027-09-30", engagement_state_override: null, work_orders: 1, partner_id: S(1), manager_id: S(2), sqr_id: null, encargado_id: null, specialist_it_id: null, specialist_tax_id: null },
  { engagement_id: E(3), engagement_code: "EC-3", funcion: 1, practica: 1, start_date: "2026-11-10", end_date: "2027-09-30", engagement_state_override: null, work_orders: 1, partner_id: S(1), manager_id: null, sqr_id: null, encargado_id: null, specialist_it_id: null, specialist_tax_id: S(4) },
];
const HOURS = [
  { engagement_id: E(3), staff_id: S(3), date_worked: "2026-10-05", hours_logged: "8.00", is_forecast: false },
  { engagement_id: E(3), staff_id: S(5), date_worked: "2026-10-06", hours_logged: "4.00", is_forecast: true },
];
const STAFF = [S(1), S(2), S(3)].map((staff_id) => ({ staff_id, is_active: true, is_schedulable: true, category_id: CAT })).concat([{ staff_id: S(4), is_active: false, is_schedulable: true, category_id: CAT }, { staff_id: S(5), is_active: true, is_schedulable: true, category_id: CAT }]);
const row = (id: number, engagement: number, staff: number, over: Record<string, unknown> = {}) => ({ assignment_id: `d0000000-0000-4000-8000-${String(id).padStart(12, "0")}`, engagement_id: E(engagement), staff_id: S(staff), category_id: CAT, start_date: "2026-01-05", end_date: "2026-11-30", hours_per_week: "40", allocation_percent: "100", status: "CONFIRMED", notes: "a mano", requirement_id: null, deleted_at: null, created_at: `2026-09-0${id}T00:00:00.000000+00`, updated_at: `2026-09-0${id}T00:00:00.000000+00`, created_by: null, ...over });
const INITIAL = () => [row(1, 1, 1), row(2, 1, 9), row(3, 2, 1, { deleted_at: "2026-10-30T00:00:00.000000+00" })];

/** Destino en memoria: misma interfaz que el adaptador SQL, con la relectura bajo huella y las aserciones de la transacción. */
function fakeDb(initial: any[] = INITIAL(), over: { staff?: any[]; facts?: any[] } = {}) {
  const state: any = { rows: initial.map((r) => ({ ...r })), applies: 0, restores: 0, failure: null as null | "lose" | "before" };
  const facts = over.facts ?? FACTS; const staff = over.staff ?? STAFF;
  const image = () => sha256Hex(stable(state.rows.map(({ updated_at: _u, ...rest }: any) => rest)));
  const stateHash = () => sha256Hex(stable({ facts, HOURS, staff, rows: state.rows }));
  const conformance = (payload: any) => {
    const live = state.rows.filter((r: any) => r.deleted_at === null);
    const matched = payload.targets.filter((t: any) => live.some((r: any) => r.engagement_id === t.engagementId && r.staff_id === t.staffId && r.status === "PROPOSED" && r.category_id === t.categoryId && r.start_date === t.startDate && r.end_date === t.endDate && Number(r.hours_per_week) === Number(t.hours) && Number(r.allocation_percent) === Number(t.allocation))).length;
    const sums = new Map<string, number[]>(); for (const r of state.rows) { const s = sums.get(r.staff_id) ?? [0, 0]; s[0] += Number(r.hours_per_week); s[1] += Number(r.allocation_percent); sums.set(r.staff_id, s); }
    return { rows: state.rows.length, targets: payload.targets.length, targetsMatched: matched, sumViolations: [...sums.values()].filter(([h, a]) => Math.abs(h - 40) > 1e-9 || Math.abs(a - 100) > 1e-9).length, rangeViolations: 0, ineligibleRows: state.rows.filter((r: any) => staff.find((s: any) => s.staff_id === r.staff_id)?.is_active !== true).length, universeImage: image(), trigger: "O" };
  };
  const db: any = {
    state, guard() {},
    readUniverseFacts: async (ids: string[]) => facts.filter((f: any) => ids.includes(f.engagement_id)),
    readOctoberHours: async () => HOURS.filter((h) => h.hours_logged !== "0" && h.is_forecast !== true),
    readStaff: async (ids: string[]) => staff.filter((s: any) => ids.includes(s.staff_id)),
    readCategoriesByPractice: async () => [{ category_id: CAT, practica: 1 }],
    readExistingAssignments: async () => state.rows.map((r: any) => ({ ...r })),
    readTargetFacts: async () => ({ current_user: "postgres", owner: true, trigger: "O", hoursScale: null, allocationScale: null, hoursCheck: "CHECK (((hours_per_week > (0)::numeric) AND (hours_per_week <= (80)::numeric)))", allocationCheck: "CHECK (((allocation_percent > (0)::numeric) AND (allocation_percent <= (100)::numeric)))", technicalAdminOk: true }),
    readSnapshot: async () => ({ stateHash: stateHash(), universeImage: image(), foreign: "f", notifications: "0/0", trigger: "O" }),
    readConformance: async ({ targets }: any) => conformance({ targets }),
    applyPlan: async (payload: any) => {
      if (state.failure === "before") throw new Fase1Error("RECONCILIACION_REQUERIDA", "conexión perdida antes de escribir");
      if (payload.expectedStateHash !== stateHash()) throw new Fase1Error("BLOQUEADO", "el estado del destino cambió desde el plan");
      if (payload.backupImageHash !== image()) throw new Fase1Error("BLOQUEADO", "las asignaciones del universo ya no coinciden con el respaldo");
      state.applies += 1;
      state.rows = state.rows.filter((r: any) => !payload.deletes.includes(r.assignment_id));
      for (const u of payload.updates) Object.assign(state.rows.find((r: any) => r.assignment_id === u.id), { category_id: u.categoryId, start_date: u.startDate, end_date: u.endDate, hours_per_week: u.hours, allocation_percent: u.allocation, status: "PROPOSED" });
      for (const i of payload.inserts) state.rows.push({ assignment_id: i.id, engagement_id: i.engagementId, staff_id: i.staffId, category_id: i.categoryId, start_date: i.startDate, end_date: i.endDate, hours_per_week: i.hours, allocation_percent: i.allocation, status: "PROPOSED", notes: null, requirement_id: null, deleted_at: null, created_at: "2026-11-22T00:00:00.000000+00", updated_at: "2026-11-22T00:00:00.000000+00", created_by: null });
      const result = { deleted: payload.deletes.length, updated: payload.updates.length, inserted: payload.inserts.length, rowsAfter: state.rows.length, imageAfter: image(), trigger: "O", notificationsBefore: "0/0", notificationsAfter: "0/0" };
      if (state.failure === "lose") throw new Fase1Error("RECONCILIACION_REQUERIDA", "se perdió la respuesta tras el COMMIT");
      return result;
    },
    restoreBackup: async (payload: any) => {
      if (payload.expectedImageHash !== image()) throw new Fase1Error("BLOQUEADO", "el universo ya no coincide con la imagen registrada tras el lote");
      state.restores += 1; state.rows = payload.rows.map((r: any) => ({ ...r }));
      if (image() !== payload.backupImageHash) throw new Fase1Error("BLOQUEADO", "tras restaurar, el universo no coincide con el respaldo");
      return { deleted: 0, updated: 0, inserted: 0, rowsAfter: state.rows.length, imageAfter: image(), trigger: "O" };
    },
  };
  return db;
}

let dir: string; let csvFile: string; let logs: string[]; let config: any;
function setup(over: { start3?: string } = {}) {
  dir = mkdtempSync(path.join(os.tmpdir(), "asig-")); logs = [];
  csvFile = path.join(dir, "clientEngagements.csv");
  const csvRow = (fact: any) => ENGAGEMENT_HEADERS.map((header: string) => (header === "legacy_cot" ? `2027.10.${fact.engagement_code.slice(-1)}` : header === "ems_start_date" ? fact.start_date : header === "ems_end_date" ? fact.end_date : "")).join(",");
  writeFileSync(csvFile, [ENGAGEMENT_HEADERS.join(","), ...FACTS.map(csvRow)].join("\n") + "\n");
  const fp = fingerprint(readInput(csvFile, "clientEngagements"));
  config = {
    installationId: ID, expectedProjectRef: "local", environment: "local", technicalAdminId: ADMIN, inputs: { clientEngagements: csvFile },
    manifest: { sha256: "manifiesto", f3: { clientEngagements: 3, endDates: { allowed: ["2026-11-30", "2027-09-30"], counts: { "2026-11-30": 1, "2027-09-30": 2 } } } },
  };
  void over;
  // Journal F3 como los reales: HORAS_VERIFICADAS, cinco unidades CONFIRMADA y acta de cada bloque (el estado global ACEPTADO no lo asigna ningún código).
  const blockNames = ["client-engagements", "administrative-engagements", "matrices", "work-orders", "hours"];
  const units: Record<string, unknown> = Object.fromEntries(blockNames.map((block) => [block, { state: "CONFIRMADA" }]));
  units["client-engagements"] = { state: "CONFIRMADA", result: { engagements: FACTS.map((f) => ({ sourceKey: `2027.10.${f.engagement_code.slice(-1)}`, engagementId: f.engagement_id, engagementCode: f.engagement_code })) } };
  units["administrative-engagements"] = { state: "CONFIRMADA", result: { engagements: [{ sourceKey: "2027.10.900", engagementId: E(900) }] } };
  writeFileSync(journalPathFor(dir, ID), JSON.stringify({ installationId: ID, projectRef: "local", snapshotManifestSha256: "manifiesto", state: "HORAS_VERIFICADAS", inputs: { clientEngagements: fp }, units, blocks: Object.fromEntries(blockNames.map((block) => [block, { acceptedAt: "2026-11-19T00:00:00Z" }])) }));
}
const ctxFor = (db: any, env: Record<string, string> = {}) => createContext({ config, env, stateDir: dir, db, log: (line: string) => logs.push(line) });
const WRITE_ENV = { ETL_ASIG_WINDOW_CONFIRMED: "local" };
const planFile = () => artifactPaths(dir, ID).plan;
const journalState = () => JSON.parse(readFileSync(artifactPaths(dir, ID).journal, "utf8")).state;

beforeEach(() => setup());

describe("asignaciones: ciclo completo contra un destino en memoria", () => {
  it("plan → preflight → apply → verify, segunda pasada sin escrituras y restore", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx);
    expect(plan.summary).toMatchObject({ people: 3, updates: 1, inserts: 5, deletes: 2, unchanged: 0, startsAfterWindow: 1, inactive: 1 });
    expect(plan.targets.filter((t: any) => t.staffId === S(1)).map((t: any) => [t.cot, t.hoursPerWeek, t.allocationPercent])).toEqual([["2027.10.1", "13.3", "33.3"], ["2027.10.2", "13.4", "33.4"], ["2027.10.3", "13.3", "33.3"]]);
    expect(plan.targets.find((t: any) => t.cot === "2027.10.3" && t.staffId === S(3))).toMatchObject({ hoursPerWeek: "40.0", startDate: "2026-11-10" });
    expect(plan.omitted.map((o: any) => o.staffId)).toEqual([S(4)]);
    expect(journalState()).toBe("PLAN_CONGELADO");
    expect(db.state.applies).toBe(0);

    await runPreflight(ctx, { intent: planFile() });
    expect(journalState()).toBe("PREFLIGHT_VALIDADO");
    const applied = await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });
    expect(applied.writes).toBe(8); expect(journalState()).toBe("APLICADO");
    expect(db.state.rows.every((r: any) => r.status === "PROPOSED" && r.deleted_at === null)).toBe(true);
    expect(db.state.rows).toHaveLength(6);
    const report = await runVerify(ctx, { intent: planFile() }); expect(report.conforming).toBe(true); expect(journalState()).toBe("VERIFICADO");

    // Segunda pasada: apply sobre un estado conciliado = 0 escrituras; un plan nuevo sobre el resultado da 0 operaciones.
    expect((await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).writes).toBe(0);
    expect(db.state.applies).toBe(1);
    const again = await runPlan(ctx, { out: path.join(dir, "segunda.plan.json") });
    expect([again.summary.updates, again.summary.inserts, again.summary.deletes]).toEqual([0, 0, 0]);
    await expect(runPlan(ctx)).rejects.toThrow(/no se reescribe el plan aplicado/);

    const backup = JSON.parse(readFileSync(artifactPaths(dir, ID).respaldo, "utf8"));
    await runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true });
    expect(journalState()).toBe("REVERTIDO"); expect(db.state.restores).toBe(1);
    expect(db.state.rows.map((r: any) => r.assignment_id).sort()).toEqual(INITIAL().map((r) => r.assignment_id).sort());
    expect(db.state.rows.find((r: any) => r.assignment_id === INITIAL()[0].assignment_id)).toMatchObject({ hours_per_week: "40", status: "CONFIRMED", notes: "a mano" });
  });

  it("deja el SHA del plan en el journal y rechaza preflight de un plan distinto del congelado", async () => {
    const db = fakeDb(); const ctx = ctxFor(db);
    const plan = await runPlan(ctx);
    await runPlan(ctx, { out: path.join(dir, "otro.plan.json") });
    const other = JSON.parse(readFileSync(path.join(dir, "otro.plan.json"), "utf8"));
    expect(other.sha256).not.toBe(plan.sha256); // generatedAt distinto
    await expect(runPreflight(ctx, { intent: path.join(dir, "otro.plan.json") })).rejects.toThrow(/no es el congelado/);
  });
});

describe("asignaciones: excepciones y resoluciones", () => {
  const withException = () => fakeDb(INITIAL(), { staff: STAFF.map((s) => (s.staff_id === S(2) ? { ...s, is_schedulable: false } : s)) });
  it("una excepción de elegibilidad sin resolver bloquea el congelado y deja su informe, sin plan.json", async () => {
    const ctx = ctxFor(withException());
    await expect(runPlan(ctx)).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("excepciones de elegibilidad") });
    expect(existsSync(artifactPaths(dir, ID).excepciones)).toBe(true); expect(existsSync(planFile())).toBe(false);
  });
  it("resuelta con evidencia (excluir) el plan se congela sin esa persona", async () => {
    const ctx = ctxFor(withException());
    writeFileSync(artifactPaths(dir, ID).resoluciones, JSON.stringify([{ cot: "2027.10.1", staffId: S(2), decision: "excluir", motivo: "no asignable", evidencia: "correo" }, { cot: "2027.10.2", staffId: S(2), decision: "excluir", motivo: "no asignable", evidencia: "correo" }]));
    const plan = await runPlan(ctx);
    expect(plan.targets.some((t: any) => t.staffId === S(2))).toBe(false);
    expect(plan.inputs.resolucionesSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("asignaciones: guardas de apply y restore", () => {
  it("rechaza apply sin --write, sin ventana, con otra ventana y con un SHA distinto del plan", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    await expect(runApply(ctx, { intent: planFile(), approve: plan.sha256 })).rejects.toMatchObject({ code: "CONFIG", message: expect.stringContaining("--write") });
    await expect(runApply(ctxFor(db, {}), { intent: planFile(), approve: plan.sha256, write: true })).rejects.toThrow(/ETL_ASIG_WINDOW_CONFIRMED=local/);
    await expect(runApply(ctxFor(db, { ETL_ASIG_WINDOW_CONFIRMED: "xcdcxtduotwgwmhxvsiz" }), { intent: planFile(), approve: plan.sha256, write: true })).rejects.toThrow(/ETL_ASIG_WINDOW_CONFIRMED=local/);
    await expect(runApply(ctx, { intent: planFile(), approve: "0".repeat(64), write: true })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("--approve") });
    expect(db.state.applies).toBe(0);
  });
  it("rechaza un plan.json alterado y uno de otra instalación", async () => {
    const ctx = ctxFor(fakeDb(), WRITE_ENV); const plan = await runPlan(ctx);
    const tampered = JSON.parse(readFileSync(planFile(), "utf8")); tampered.targets[0].hoursPerWeek = "39.9";
    writeFileSync(planFile(), JSON.stringify(tampered));
    expect(() => loadPlan(ctx, planFile())).toThrow(/alterado/);
    await expect(runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).rejects.toThrow(/alterado/);
    const foreign = { ...plan, installationId: "f3-otra" }; delete (foreign as any).sha256;
    writeFileSync(planFile(), JSON.stringify({ ...foreign, sha256: sha256Hex(stable(foreign)) }));
    expect(() => loadPlan(ctx, planFile())).toThrow(/otra instalación/);
  });
  it("apply exige preflight validado y bloquea si el destino cambió entre el plan y la transacción", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV); const plan = await runPlan(ctx);
    await expect(runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).rejects.toThrow(/preflight validado/);
    await runPreflight(ctx, { intent: planFile() });
    db.state.rows.push(row(7, 3, 3)); // alguien escribió una asignación después del preflight
    await expect(runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("cambió") });
  });
  it("preflight se detiene si el destino cambió desde el plan, si hay encargos terminales o si falta una puerta", async () => {
    const db = fakeDb(); const ctx = ctxFor(db); await runPlan(ctx);
    db.state.rows.push(row(7, 3, 3));
    await expect(runPreflight(ctx, { intent: planFile() })).rejects.toThrow(/huella distinta/);
    const terminal = fakeDb(); const ctx2 = ctxFor(terminal); await runPlan(ctx2);
    const original = terminal.readUniverseFacts; terminal.readUniverseFacts = async (ids: string[]) => (await original(ids)).map((f: any) => (f.engagement_id === E(1) ? { ...f, engagement_state_override: 7 } : f));
    await expect(runPreflight(ctx2, { intent: planFile() })).rejects.toThrow(/Cancelados, Finalizados/);
    const noOwner = fakeDb(); const ctx3 = ctxFor(noOwner); await runPlan(ctx3);
    noOwner.readTargetFacts = async () => ({ owner: false, trigger: "D", hoursScale: 2, allocationScale: null, hoursCheck: "", allocationCheck: "", technicalAdminOk: false });
    await expect(runPreflight(ctx3, { intent: planFile() })).rejects.toThrow(/propietaria.*tgenabled=D.*escala fija.*chk_assignment_hours.*chk_assignment_allocation.*administrador bootstrap/);
  });
  it("en producción informa cuántas asignaciones existentes hay dentro del universo", async () => {
    config.environment = "production"; const ctx = ctxFor(fakeDb()); await runPlan(ctx); logs.length = 0;
    await runPreflight(ctx, { intent: planFile() });
    expect(logs.join("\n")).toMatch(/ATENCIÓN producción: hay 3 asignaciones existentes/);
  });
  it("restore exige el SHA del respaldo, un lote aplicado y la imagen registrada", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV); const plan = await runPlan(ctx);
    await runPreflight(ctx, { intent: planFile() });
    await expect(runRestore(ctx, { intent: planFile(), approve: "x", write: true })).rejects.toThrow(/respaldo/);
    await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });
    const backup = JSON.parse(readFileSync(artifactPaths(dir, ID).respaldo, "utf8"));
    await expect(runRestore(ctx, { intent: planFile(), approve: "0".repeat(64), write: true })).rejects.toThrow(/--approve/);
    db.state.rows.push(row(8, 1, 1)); // alguien cambió el universo después del lote
    await expect(runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true })).rejects.toMatchObject({ code: "BLOQUEADO" });
  });
});

describe("asignaciones: respuesta perdida tras el COMMIT", () => {
  const prepared = async (failure: "lose" | "before") => {
    const db = fakeDb(); db.state.failure = failure; const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    await expect(runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    expect(journalState()).toBe("RECONCILIACION_REQUERIDA"); db.state.failure = null;
    return { db, ctx, plan };
  };
  it("si el destino ya está en el estado esperado, marca APLICADO sin escribir de nuevo", async () => {
    const { db, ctx, plan } = await prepared("lose");
    expect((await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).writes).toBe(0);
    expect(journalState()).toBe("APLICADO"); expect(db.state.applies).toBe(1);
  });
  it("si el destino sigue como el respaldo, repite la misma intención", async () => {
    const { db, ctx, plan } = await prepared("before");
    expect((await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).writes).toBe(8);
    expect(journalState()).toBe("APLICADO"); expect(db.state.applies).toBe(1);
  });
  it("cualquier otro resultado es BLOQUEADO", async () => {
    const { db, ctx, plan } = await prepared("before");
    db.state.rows.push(row(9, 2, 2));
    await expect(runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("revisión manual") });
  });
});

describe("asignaciones: reanudación sin perder el respaldo original (review R-1, R-4)", () => {
  const setState = (state: string) => { const file = artifactPaths(dir, ID).journal; writeJournal(file, { ...readJournal(file, { states: STATES }), state }); };
  const backupText = () => readFileSync(artifactPaths(dir, ID).respaldo, "utf8");
  const applied = async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });
    return { db, ctx, plan, original: backupText() };
  };
  const go = (ctx: any, plan: any) => runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });

  it("R-1: apply confirmado pero journal en RESPALDADO → APLICADO sin escribir y con el respaldo original intacto", async () => {
    const { db, ctx, plan, original } = await applied();
    setState("RESPALDADO"); // el proceso murió después del COMMIT y antes de guardar APLICADO
    expect((await go(ctx, plan)).writes).toBe(0);
    expect(journalState()).toBe("APLICADO"); expect(db.state.applies).toBe(1);
    expect(backupText()).toBe(original);
    // y el restore sigue devolviendo las filas originales
    const backup = JSON.parse(original);
    await runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true });
    expect(db.state.rows.map((r: any) => r.assignment_id).sort()).toEqual(INITIAL().map((r) => r.assignment_id).sort());
  });
  it("R-1: journal en RESPALDADO y destino aún sin cambios → repite la intención con el mismo respaldo", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    db.state.failure = "before"; await expect(go(ctx, plan)).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    db.state.failure = null; setState("RESPALDADO");
    const original = backupText();
    expect((await go(ctx, plan)).writes).toBe(8);
    expect(backupText()).toBe(original); expect(journalState()).toBe("APLICADO");
  });
  it("R-1: journal en RESPALDADO y destino distinto del respaldo y del plan → BLOQUEADO sin tocar el respaldo", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    db.state.failure = "before"; await expect(go(ctx, plan)).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    db.state.failure = null; setState("RESPALDADO"); const original = backupText();
    db.state.rows.push(row(9, 2, 2));
    await expect(go(ctx, plan)).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("revisión manual") });
    expect(backupText()).toBe(original); expect(db.state.applies).toBe(0);
  });
  it("R-5: plan sin --out en RESPALDADO con el apply ya confirmado → BLOQUEADO; plan, journal y respaldo quedan intactos", async () => {
    const { ctx, plan, original } = await applied();
    setState("RESPALDADO"); const planBefore = readFileSync(planFile(), "utf8");
    await expect(runPlan(ctx)).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("RESPALDADO") });
    expect(readFileSync(planFile(), "utf8")).toBe(planBefore); expect(backupText()).toBe(original); expect(journalState()).toBe("RESPALDADO");
    // un plan de comprobación con --out sigue permitido y tampoco toca nada
    await runPlan(ctx, { out: path.join(dir, "comprobacion.plan.json") });
    expect(readFileSync(planFile(), "utf8")).toBe(planBefore); expect(backupText()).toBe(original);
    // y apply sigue conciliando con el respaldo original
    expect((await go(ctx, plan)).writes).toBe(0); expect(backupText()).toBe(original);
  });
  it("R-5: plan sin --out en RESPALDADO con el destino idéntico al respaldo (no hubo escrituras) → se permite", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    db.state.failure = "before"; await expect(go(ctx, plan)).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    db.state.failure = null; setState("RESPALDADO");
    const again = await runPlan(ctx);
    expect(again.sha256).toBeTruthy(); expect(journalState()).toBe("PLAN_CONGELADO"); expect(db.state.applies).toBe(0);
  });
  it("R-4: restore confirmado cuya respuesta se perdió → el reintento marca REVERTIDO sin escribir", async () => {
    const { db, ctx, plan, original } = await applied();
    const backup = JSON.parse(original); const real = db.restoreBackup;
    db.restoreBackup = async (payload: any) => { await real(payload); throw new Fase1Error("RECONCILIACION_REQUERIDA", "se perdió la respuesta tras el COMMIT"); };
    await expect(runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true })).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    expect(journalState()).toBe("APLICADO"); expect(db.state.restores).toBe(1);
    db.restoreBackup = real;
    const retry = await runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true });
    expect(retry.result).toMatchObject({ reconciled: true });
    expect(journalState()).toBe("REVERTIDO"); expect(db.state.restores).toBe(1);
  });
  it("R-4: restore con el destino distinto de la imagen tras el lote y del respaldo → BLOQUEADO sin escribir", async () => {
    const { db, ctx, original } = await applied(); const backup = JSON.parse(original);
    db.state.rows.push(row(9, 2, 2));
    await expect(runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("revisión manual") });
    expect(db.state.restores).toBe(0); expect(journalState()).toBe("APLICADO");
  });
});

describe("asignaciones: respaldo durable, salidas protegidas y reconciliación sin ediciones ajenas (reviews R-12, R-13, R-14)", () => {
  const go = (ctx: any, plan: any) => runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });
  const setState = (state: string) => { const file = artifactPaths(dir, ID).journal; writeJournal(file, { ...readJournal(file, { states: STATES }), state }); };
  const lost = async () => {
    const db = fakeDb(); db.state.failure = "lose"; const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    await expect(go(ctx, plan)).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" }); db.state.failure = null;
    return { db, ctx, plan };
  };

  it("R-12: el archivo se sincroniza (fsync) antes del rename y el directorio después; si el fsync falla, no se reemplaza nada", () => {
    const calls: string[] = [];
    const io: any = { mkdirSync: () => calls.push("mkdir"), openSync: (p: string) => { calls.push(`open:${p.endsWith(".tmp") ? "tmp" : "dir"}`); return calls.length; }, writeSync: (_fd: number, _buffer: Buffer, _offset: number, length: number) => { calls.push("write"); return length; }, fsyncSync: () => calls.push("fsync"), closeSync: () => calls.push("close"), renameSync: () => calls.push("rename") };
    writeJsonAtomic(path.join(dir, "x.json"), { a: 1 }, io);
    expect(calls).toEqual(["mkdir", "open:tmp", "write", "fsync", "close", "rename", "open:dir", "fsync", "close"]);
    const failing: any = { ...io, fsyncSync: () => { throw new Error("disco lleno"); }, renameSync: () => calls.push("rename-no-debe-ocurrir") };
    calls.length = 0;
    expect(() => writeJsonAtomic(path.join(dir, "x.json"), { a: 1 }, failing)).toThrow(/disco lleno/);
    expect(calls).not.toContain("rename-no-debe-ocurrir"); expect(calls).toContain("close");
  });
  it("R-15: las escrituras parciales se completan en bucle: el contenido final es el documento entero", () => {
    const chunks: Buffer[] = []; const calls: string[] = [];
    const io: any = { mkdirSync: () => undefined, openSync: () => 7, fsyncSync: () => calls.push("fsync"), closeSync: () => calls.push("close"), renameSync: () => calls.push("rename"),
      writeSync: (_fd: number, buffer: Buffer, offset: number, length: number) => { const n = Math.min(length, 5); chunks.push(Buffer.from(buffer.subarray(offset, offset + n))); return n; } };
    writeJsonAtomic(path.join(dir, "y.json"), { clave: "valor largo para forzar varias escrituras", n: [1, 2, 3] }, io);
    expect(chunks.length).toBeGreaterThan(3);
    expect(JSON.parse(Buffer.concat(chunks).toString("utf8"))).toEqual({ clave: "valor largo para forzar varias escrituras", n: [1, 2, 3] });
    expect(calls.slice(0, 3)).toEqual(["fsync", "close", "rename"]);
  });
  it("R-15: si una escritura no avanza (0 bytes) se aborta sin sincronizar ni renombrar un archivo incompleto", () => {
    const calls: string[] = [];
    const io: any = { mkdirSync: () => undefined, openSync: () => 7, fsyncSync: () => calls.push("fsync"), closeSync: () => calls.push("close"), renameSync: () => calls.push("rename"), writeSync: () => 0 };
    expect(() => writeJsonAtomic(path.join(dir, "z.json"), { a: 1 }, io)).toThrow(/escritura incompleta/);
    expect(calls).toEqual(["close"]);
  });
  it("R-15: un respaldo que queda truncado en disco detiene el apply antes de escribir en la BD", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    fsHooks.truncateBackup = true;
    try { await expect(go(ctx, plan)).rejects.toThrow(); } finally { fsHooks.truncateBackup = false; }
    expect(db.state.applies).toBe(0); expect(journalState()).toBe("PREFLIGHT_VALIDADO");
  });
  it("R-20: un fallo real al sincronizar el directorio (EIO) se propaga; lo propio de Windows (EISDIR, EPERM…) se ignora", () => {
    const make = (dirError?: string) => {
      const calls: string[] = [];
      const io: any = { mkdirSync: () => undefined, writeSync: (_f: number, _b: Buffer, _o: number, length: number) => length, renameSync: () => calls.push("rename"), closeSync: () => calls.push("close"),
        openSync: (p: string) => { if (!p.endsWith(".tmp") && dirError === "open-EISDIR") throw Object.assign(new Error("EISDIR"), { code: "EISDIR" }); return p.endsWith(".tmp") ? 1 : 2; },
        fsyncSync: (fd: number) => { if (fd === 2 && dirError && dirError !== "open-EISDIR") throw Object.assign(new Error(dirError), { code: dirError }); } };
      return { io, calls };
    };
    const target = path.join(dir, "d.json");
    const eio = make("EIO"); expect(() => writeJsonAtomic(target, { a: 1 }, eio.io)).toThrow(/EIO/); expect(eio.calls.filter((c) => c === "close")).toHaveLength(2); // el descriptor del directorio se cierra aun así
    for (const ignorable of ["open-EISDIR", "EPERM", "EINVAL", "ENOTSUP"]) { const ok = make(ignorable); expect(() => writeJsonAtomic(target, { a: 1 }, ok.io), ignorable).not.toThrow(); }
  });
  it("R-20: si el fsync del directorio falla de verdad, apply se detiene antes de tocar la BD", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    fsHooks.directoryFsyncEio = true;
    try { await expect(go(ctx, plan)).rejects.toThrow(/EIO/); } finally { fsHooks.directoryFsyncEio = false; }
    expect(db.state.applies).toBe(0); expect(journalState()).toBe("PREFLIGHT_VALIDADO");
  });
  it("R-12: el respaldo real se escribe completo y legible (contenido y SHA íntegros)", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() }); await go(ctx, plan);
    const backup = JSON.parse(readFileSync(artifactPaths(dir, ID).respaldo, "utf8")); const { sha256, ...rest } = backup;
    expect(sha256).toBe(sha256Hex(stable(rest))); expect(backup.rows).toHaveLength(INITIAL().length);
  });

  it("R-13: --out hacia el plan, respaldo, journal, resoluciones, verify, excepciones, journal de F3 o una entrada → BLOQUEADO y el archivo no cambia", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() }); await go(ctx, plan);
    const paths = artifactPaths(dir, ID);
    for (const file of [paths.plan, paths.respaldo, paths.journal, paths.resoluciones, paths.verify, paths.excepciones, journalPathFor(dir, ID), csvFile]) {
      const existed = existsSync(file); const before = existed ? readFileSync(file, "utf8") : null;
      await expect(runPlan(ctx, { out: file })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("archivo protegido") });
      expect(existsSync(file)).toBe(existed); if (existed) expect(readFileSync(file, "utf8")).toBe(before);
    }
    // una ruta relativa que resuelve al mismo archivo también se rechaza
    await expect(runPlan(ctx, { out: path.join(dir, "sub", "..", path.basename(paths.respaldo)) })).rejects.toMatchObject({ code: "BLOQUEADO" });
    // un archivo ajeno sigue funcionando
    await runPlan(ctx, { out: path.join(dir, "comprobacion.plan.json") }); expect(existsSync(path.join(dir, "comprobacion.plan.json"))).toBe(true);
  });
  it.runIf(process.platform === "win32")("R-13: en Windows la comparación ignora mayúsculas", async () => {
    const ctx = ctxFor(fakeDb(), WRITE_ENV); await runPlan(ctx);
    await expect(runPlan(ctx, { out: planFile().toUpperCase() })).rejects.toMatchObject({ code: "BLOQUEADO" });
  });

  it("R-14: respuesta perdida y una nota editada en una fila actualizada antes del reintento → BLOQUEADO, sin adoptar la imagen", async () => {
    const { db, ctx, plan } = await lost();
    db.state.rows.find((r: any) => r.staff_id === S(1) && r.engagement_id === E(1)).notes = "editada a mano tras el corte";
    await expect(go(ctx, plan)).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("revisión manual") });
    expect(journalState()).toBe("RECONCILIACION_REQUERIDA");
    expect(JSON.parse(readFileSync(artifactPaths(dir, ID).journal, "utf8")).applied ?? null).toBeNull();
  });
  it("R-14: una fila nueva con notes o requirement_id tras el corte → BLOQUEADO; sin edición se concilia como antes", async () => {
    const { db, ctx, plan } = await lost();
    const inserted = db.state.rows.find((r: any) => r.staff_id === S(3) && r.engagement_id === E(3)); inserted.notes = "comentario de alguien";
    await expect(go(ctx, plan)).rejects.toMatchObject({ code: "BLOQUEADO" });
    inserted.notes = null; inserted.requirement_id = "r0000000-0000-4000-8000-000000000001";
    await expect(go(ctx, plan)).rejects.toMatchObject({ code: "BLOQUEADO" });
    inserted.requirement_id = null;
    expect((await go(ctx, plan)).writes).toBe(0); expect(journalState()).toBe("APLICADO");
  });
  it("R-16: un objetivo borrado y recreado con otro assignment_id (mismos valores) antes del reintento → BLOQUEADO", async () => {
    const { db, ctx, plan } = await lost();
    const target = db.state.rows.find((r: any) => r.staff_id === S(3) && r.engagement_id === E(3));
    target.assignment_id = "d0000000-0000-4000-8000-0000000000ff"; // misma pareja y valores, otra identidad
    await expect(go(ctx, plan)).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("no son las del plan") });
    expect(journalState()).toBe("RECONCILIACION_REQUERIDA");
  });
  it("R-16: preservedColumnsProblem con operaciones: ids de más o de menos respecto de respaldo − borrados + insertados", () => {
    const backup = [row(1, 1, 1), row(2, 1, 9)];
    const operations = { deletes: [{ assignmentId: row(2, 1, 9).assignment_id }], inserts: [{ assignmentId: row(5, 2, 1).assignment_id }] };
    const good = [row(1, 1, 1), row(5, 2, 1, { notes: null })];
    expect(preservedColumnsProblem(good, backup, operations)).toBeNull();
    expect(preservedColumnsProblem([...good, row(6, 3, 3, { notes: null })], backup, operations)).toMatch(/1 de más/);
    expect(preservedColumnsProblem([good[0]], backup, operations)).toMatch(/1 faltantes/);
    expect(preservedColumnsProblem([good[0], row(7, 2, 1, { notes: null })], backup, operations)).toMatch(/1 de más.*1 faltantes/);
    expect(preservedColumnsProblem([...good, row(2, 1, 9)], backup, operations)).toMatch(/1 de más/); // la borrada que reaparece
  });
  it("R-14: lo mismo vale desde RESPALDADO (apply confirmado y journal sin avanzar)", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() }); await go(ctx, plan);
    setState("RESPALDADO"); db.state.rows.find((r: any) => r.staff_id === S(1) && r.engagement_id === E(1)).notes = "editada";
    await expect(go(ctx, plan)).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("revisión manual") });
    expect(journalState()).toBe("RESPALDADO");
  });
  it("preservedColumnsProblem: detecta notes/requirement_id/created_*/deleted_at distintos y acepta lo idéntico", () => {
    const before = [row(1, 1, 1)]; const same = before.map((r) => ({ ...r, hours_per_week: "20.0", updated_at: "otra" }));
    expect(preservedColumnsProblem(same, before)).toBeNull(); // las columnas del plan y updated_at pueden cambiar
    expect(preservedColumnsProblem([{ ...same[0], notes: "x" }], before)).toMatch(/1 columnas ajenas/);
    expect(preservedColumnsProblem([{ ...same[0], created_by: "otro" }], before)).toMatch(/created_by/);
    expect(preservedColumnsProblem([{ ...same[0], deleted_at: "2026-11-22T00:00:00+00" }], before)).toMatch(/deleted_at/);
    expect(preservedColumnsProblem([row(9, 1, 2, { notes: null })], before)).toBeNull(); // fila nueva limpia
    expect(preservedColumnsProblem([row(9, 1, 2, { notes: "x" })], before)).toMatch(/notes/);
  });
});

describe("asignaciones: journal de F3 ligado al proyecto y verify solo del plan congelado (reviews R-18, R-21)", () => {
  const editF3 = (patch: Record<string, unknown>) => { const file = journalPathFor(dir, ID); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...patch })); };
  it.each([
    ["otra instalación", { installationId: "f3-otra" }, /otra instalación o proyecto/],
    ["otro proyecto", { projectRef: "otro-ref" }, /otra instalación o proyecto/],
    ["otro manifiesto del snapshot", { snapshotManifestSha256: "otro-manifiesto" }, /manifiesto/],
  ])("R-18: plan y preflight rechazan un journal F3 de %s", async (_name, patch, message) => {
    editF3(patch as Record<string, unknown>);
    await expect(runPlan(ctxFor(fakeDb()))).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringMatching(message as RegExp) });
    expect(existsSync(planFile())).toBe(false);
    // y el preflight de un plan ya congelado también vuelve a comprobarlo
    setup(); const db = fakeDb(); const ctx = ctxFor(db); await runPlan(ctx);
    editF3(patch as Record<string, unknown>);
    await expect(runPreflight(ctx, { intent: planFile() })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringMatching(message as RegExp) });
  });
  it("R-18: un journal sin snapshotManifestSha256 (F3 antiguo) no se rechaza por ese campo; el coherente planea", async () => {
    const file = journalPathFor(dir, ID); const journal = JSON.parse(readFileSync(file, "utf8")); delete journal.snapshotManifestSha256; writeFileSync(file, JSON.stringify(journal));
    expect((await runPlan(ctxFor(fakeDb()))).targets.length).toBeGreaterThan(0);
  });
  it("R-21: verify con un plan distinto del congelado → BLOQUEADO sin tocar verify.json ni el journal; con el congelado sigue funcionando", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });
    await runVerify(ctx, { intent: planFile() });
    const alternate = path.join(dir, "comprobacion.plan.json"); await runPlan(ctx, { out: alternate });
    const verifyBefore = readFileSync(artifactPaths(dir, ID).verify, "utf8"); const journalBefore = readFileSync(artifactPaths(dir, ID).journal, "utf8");
    await expect(runVerify(ctx, { intent: alternate })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("no es el congelado") });
    expect(readFileSync(artifactPaths(dir, ID).verify, "utf8")).toBe(verifyBefore); expect(readFileSync(artifactPaths(dir, ID).journal, "utf8")).toBe(journalBefore);
    expect((await runVerify(ctx, { intent: planFile() })).conforming).toBe(true);
  });
});

describe("asignaciones: línea base de restore y orden de las lecturas (reviews R-7, R-8)", () => {
  it("R-7: una edición fuera del plan tras el apply no se vuelve línea base por otro verify: restore queda BLOQUEADO y sin escribir", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });
    const backup = JSON.parse(readFileSync(artifactPaths(dir, ID).respaldo, "utf8"));
    await runVerify(ctx, { intent: planFile() });
    db.state.rows.find((r: any) => r.staff_id === S(3)).notes = "editada a mano después del lote"; // columna que verify no mira
    expect((await runVerify(ctx, { intent: planFile() })).conforming).toBe(true);
    await expect(runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("revisión manual") });
    expect(db.state.restores).toBe(0); expect(journalState()).toBe("VERIFICADO");
  });
  it("R-7: sin ediciones, apply → verify → verify → restore sigue funcionando", async () => {
    const db = fakeDb(); const ctx = ctxFor(db, WRITE_ENV);
    const plan = await runPlan(ctx); await runPreflight(ctx, { intent: planFile() });
    await runApply(ctx, { intent: planFile(), approve: plan.sha256, write: true });
    const backup = JSON.parse(readFileSync(artifactPaths(dir, ID).respaldo, "utf8"));
    await runVerify(ctx, { intent: planFile() }); await runVerify(ctx, { intent: planFile() });
    await runRestore(ctx, { intent: planFile(), approve: backup.sha256, write: true });
    expect(journalState()).toBe("REVERTIDO"); expect(db.state.restores).toBe(1);
  });
  it("R-8: filas idénticas devueltas en otro orden en la segunda lectura no son un cambio del destino", async () => {
    const db = fakeDb(); const hours = db.readOctoberHours; const staff = db.readStaff; const facts = db.readUniverseFacts;
    let calls = 0; const flip = async (read: any, ...args: any[]) => { const rows = await read(...args); calls += 1; return calls > 3 ? [...rows].reverse() : rows; };
    db.readOctoberHours = (...args: any[]) => flip(hours, ...args);
    db.readStaff = (...args: any[]) => flip(staff, ...args);
    db.readUniverseFacts = (...args: any[]) => flip(facts, ...args);
    const plan = await runPlan(ctxFor(db));
    expect(plan.targets.length).toBeGreaterThan(0);
  });
  it("R-8: un cambio real en una fila sigue bloqueando aunque cambie el orden", async () => {
    const db = fakeDb(); const staff = db.readStaff; let calls = 0;
    db.readStaff = async (ids: string[]) => { const rows = await staff(ids); calls += 1; return calls > 1 ? [...rows].reverse().map((r: any, i: number) => (i === 0 ? { ...r, is_schedulable: !r.is_schedulable } : r)) : rows; };
    await expect(runPlan(ctxFor(db))).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("cambió mientras se calculaba") });
  });
});

describe("asignaciones: el plan descarta un destino que cambió mientras se calculaba (review R-3)", () => {
  it("cambio de gerente entre la lectura del equipo y la huella → BLOQUEADO y sin plan", async () => {
    const db = fakeDb(); let reads = 0; const original = db.readUniverseFacts;
    db.readUniverseFacts = async (ids: string[]) => { reads += 1; const rows = await original(ids); return reads <= 1 ? rows : rows.map((f: any) => (f.engagement_id === E(1) ? { ...f, manager_id: S(3) } : f)); };
    const ctx = ctxFor(db);
    await expect(runPlan(ctx)).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("cambió mientras se calculaba") });
    expect(existsSync(planFile())).toBe(false);
  });
});

describe("asignaciones: consola y códigos de salida", () => {
  const localConfig = () => ({ schemaVersion: 1, environment: "local", expectedProjectRef: "local", supabaseUrl: "http://127.0.0.1:54321", installationId: ID, snapshot: "TimeControlDB_20261023_1200", technicalAdminId: ADMIN, inputs: Object.fromEntries(["clientEngagements", "planHours", "expenses", "payments", "administrativeEngagements", "executions"].map((name) => [name, path.resolve(path.sep, "private", `${name}.csv`)])), f2StateDir: path.resolve(path.sep, "private", "f2"), f2ServicesFile: path.resolve(path.sep, "private", "s.json"), f2ClientsFile: path.resolve(path.sep, "private", "c.json") });
  const configFile = (over: object = {}) => { const file = path.join(dir, "cfg.json"); writeFileSync(file, JSON.stringify({ ...localConfig(), ...over })); return file; };
  const env = () => ({ ETL_F3_STATE_DIR: dir, PGHOST: "127.0.0.1" });
  const quiet = async (fn: () => Promise<number>) => { const original = console.error; console.error = () => undefined; try { return await fn(); } finally { console.error = original; } };
  it("mapea los códigos de salida de F1–F3: BLOQUEADO 2, RECONCILIACION_REQUERIDA 3 y el resto 1", () => {
    expect(exitCodeFor(new Fase1Error("BLOQUEADO", "x"))).toBe(2);
    expect(exitCodeFor(new Fase1Error("RECONCILIACION_REQUERIDA", "x"))).toBe(3);
    expect(exitCodeFor(new Fase1Error("CONFIG", "x"))).toBe(1);
  });
  it("rechaza órdenes y argumentos desconocidos (código 1)", async () => {
    expect(await quiet(() => main(["borrar", "--config", configFile()], env()))).toBe(1);
    expect(await quiet(() => main(["plan"], env()))).toBe(1);
    expect(await quiet(() => main(["plan", "--config", configFile(), "--force"], env()))).toBe(1);
    expect(() => parseArgs(["plan", "--config"])).toThrow(/falta el valor/);
    expect(parseArgs(["apply", "--config", "c", "--intent", "p", "--approve", "s", "--write"])).toMatchObject({ command: "apply", write: true, approve: "s", intent: "p" });
  });
  it("rechaza el ref de Lovable y un ref de otro ambiente en la configuración (código 1), y una conexión no coherente (código 2)", async () => {
    const lovable = { environment: "test", expectedProjectRef: "ugqxfnrxvksiltwxzist", supabaseUrl: "https://ugqxfnrxvksiltwxzist.supabase.co" };
    expect(await quiet(() => main(["plan", "--config", configFile(lovable)], env()))).toBe(1);
    expect(await quiet(() => main(["plan", "--config", configFile()], { ETL_F3_STATE_DIR: dir, PGHOST: "db.ejemplo.com" }))).toBe(2);
  });
  it("rechaza --write sin ETL_ASIG_WINDOW_CONFIRMED o con un ref distinto (código 1)", async () => {
    const argv = ["apply", "--config", configFile(), "--intent", "x", "--approve", "y", "--write"];
    expect(await quiet(() => main(argv, env()))).toBe(1);
    expect(await quiet(() => main(argv, { ...env(), ETL_ASIG_WINDOW_CONFIRMED: "slkqdcwwvmjtcbakajib" }))).toBe(1);
  });
  it("rechaza una segunda ejecución con el .lock ocupado (código 2)", async () => {
    writeFileSync(path.join(dir, `asignaciones-${ID}.lock`), "{}");
    expect(await quiet(() => main(["verify", "--config", configFile(), "--intent", "x"], env()))).toBe(2);
  });
});
