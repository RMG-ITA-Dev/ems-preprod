import { describe, expect, it } from "vitest";
import {
  applyResolutions, buildUniverse, classifyPairs, collectCandidates, computeDates, distribute, f3JournalProblem, freezePlan, planDates, planHash,
  reconcileExisting, splitTenths, validatePlan,
} from "../asignaciones-rules.mjs";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const E = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CAT = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("asignaciones: reparto en décimas", () => {
  it.each([1, 2, 3, 4, 7, 30, 155])("n = %i: suma exacta, todo positivo, diferencia máxima de una décima y primeras filas con el resto", (n) => {
    for (const total of [400, 1000]) {
      const parts = splitTenths(total, n);
      expect(parts).toHaveLength(n);
      expect(parts.reduce((sum, value) => sum + value, 0)).toBe(total);
      expect(parts.every((value) => value > 0)).toBe(true);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      expect([...parts].sort((a, b) => b - a)).toEqual(parts);
    }
  });
  it("reproduce los ejemplos del plan (n = 3, 4, 7, 30)", () => {
    expect(splitTenths(400, 3)).toEqual([134, 133, 133]);
    expect(splitTenths(1000, 3)).toEqual([334, 333, 333]);
    expect(splitTenths(400, 4)).toEqual([100, 100, 100, 100]);
    expect(splitTenths(400, 7)).toEqual([58, 57, 57, 57, 57, 57, 57]);
    expect(splitTenths(1000, 7)).toEqual([143, 143, 143, 143, 143, 143, 142].sort((a, b) => b - a));
    const thirty = splitTenths(400, 30);
    expect(thirty.filter((value) => value === 14)).toHaveLength(10);
    expect(thirty.filter((value) => value === 13)).toHaveLength(20);
  });
  it("ordena por fin DESC y luego COT ASC: las décimas sobrantes caen en los encargos vigentes", () => {
    const universe = { byId: new Map([[E(1), { cot: "2027.10.1" }], [E(2), { cot: "2027.10.2" }], [E(3), { cot: "2027.10.3" }]]) };
    const dates = new Map([[E(1), { start: "2026-11-01", end: "2026-11-30" }], [E(2), { start: "2026-11-01", end: "2027-09-30" }], [E(3), { start: "2026-11-01", end: "2027-09-30" }]]);
    const included = [E(1), E(2), E(3)].map((engagementId) => ({ engagementId, staffId: S(1), categoryId: CAT(1), roles: [], octoberHours: 0 }));
    const targets = distribute({ included, datesByEngagement: dates, universe });
    const byCot = Object.fromEntries(targets.map((target) => [target.cot, target.hoursPerWeek]));
    expect(byCot).toEqual({ "2027.10.1": "13.3", "2027.10.2": "13.4", "2027.10.3": "13.3" });
    expect(targets.reduce((sum, target) => sum + target.hoursTenths, 0)).toBe(400);
  });
});

describe("asignaciones: candidatos", () => {
  const team = [{ engagement_id: E(1), partner_id: S(1), manager_id: S(2), sqr_id: null, encargado_id: S(2), specialist_it_id: null, specialist_tax_id: S(3) }];
  it("cada uno de los seis cargos entra por separado", () => {
    for (const [column, role] of [["partner_id", "partner"], ["manager_id", "manager"], ["sqr_id", "sqr"], ["encargado_id", "encargado"], ["specialist_it_id", "specialist_it"], ["specialist_tax_id", "specialist_tax"]]) {
      const pairs = collectCandidates({ team: [{ engagement_id: E(1), [column]: S(9) }], hours: [] });
      expect(pairs).toEqual([{ engagementId: E(1), staffId: S(9), roles: [role], octoberHours: 0 }]);
    }
  });
  it("equipo sin horas, horas sin cargo y varios cargos más horas dan un solo par por persona", () => {
    const hours = [{ engagement_id: E(1), staff_id: S(4), date_worked: "2026-10-05", hours_logged: "8", is_forecast: false }, { engagement_id: E(1), staff_id: S(2), date_worked: "2026-10-06", hours_logged: "2.5", is_forecast: null }];
    const pairs = collectCandidates({ team, hours });
    expect(pairs.map((pair) => pair.staffId).sort()).toEqual([S(1), S(2), S(3), S(4)]);
    expect(pairs.find((pair) => pair.staffId === S(2))).toMatchObject({ roles: ["manager", "encargado"], octoberHours: 2.5 });
    expect(pairs.find((pair) => pair.staffId === S(4))).toMatchObject({ roles: [], octoberHours: 8 });
    expect(pairs.find((pair) => pair.staffId === S(1))?.octoberHours).toBe(0);
  });
  it("ventana de horas: incluye 01/10 y 31/10 y excluye 30/09, 01/11, cero horas y pronóstico; is_forecast nulo cuenta", () => {
    const row = (date_worked: string, hours_logged: string, is_forecast: boolean | null, staff = S(5)) => ({ engagement_id: E(1), staff_id: staff, date_worked, hours_logged, is_forecast });
    const staffIds = (hours: object[]) => collectCandidates({ team: [], hours }).map((pair) => pair.staffId);
    expect(staffIds([row("2026-10-01", "1", false)])).toEqual([S(5)]);
    expect(staffIds([row("2026-10-31", "1", false)])).toEqual([S(5)]);
    expect(staffIds([row("2026-09-30", "1", false)])).toEqual([]);
    expect(staffIds([row("2026-11-01", "1", false)])).toEqual([]);
    expect(staffIds([row("2026-10-10", "0", false)])).toEqual([]);
    expect(staffIds([row("2026-10-10", "1", true)])).toEqual([]);
    expect(staffIds([row("2026-10-10", "1", null)])).toEqual([S(5)]);
  });
});

describe("asignaciones: elegibilidad y resoluciones", () => {
  const practice = new Map([[E(1), 1], [E(2), 1]]);
  const categoryPractice = new Map([[CAT(1), 1], [CAT(2), 2]]);
  const staffById = new Map<string, object>([
    [S(1), { is_active: true, is_schedulable: true, category_id: CAT(1) }],
    [S(2), { is_active: false, is_schedulable: true, category_id: CAT(1) }],
    [S(3), { is_active: true, is_schedulable: false, category_id: CAT(1) }],
    [S(4), { is_active: true, is_schedulable: true, category_id: null }],
    [S(5), { is_active: true, is_schedulable: true, category_id: CAT(2) }],
  ]);
  const pair = (staffId: string, engagementId = E(1)) => ({ engagementId, staffId, roles: ["partner"], octoberHours: 0 });
  const classify = (ids: string[]) => classifyPairs({ pairs: ids.map((id) => pair(id)), staffById, categoryPractice, engagementPractice: practice } as never);
  it("clasifica inactiva (equipo o con horas), ficha ausente, no asignable, sin categoría y categoría de otra práctica", () => {
    const rows = classify([S(1), S(2), S(3), S(4), S(5), S(9)]);
    expect(Object.fromEntries(rows.map((row) => [row.staffId, row.class + (row.reason ? `:${row.reason}` : "")]))).toEqual({
      [S(1)]: "INCLUIDA", [S(2)]: "INACTIVA:ficha inactiva", [S(3)]: "EXCEPCION:no_asignable", [S(4)]: "EXCEPCION:sin_categoria", [S(5)]: "EXCEPCION:categoria_otra_practica", [S(9)]: "INACTIVA:ficha ausente",
    });
  });
  const run = (resolutions: object[], ids = [S(3), S(4), S(5)]) => applyResolutions({ classified: classify(ids), resolutions, staffById, categoryPractice, engagementPractice: practice, engagementByCot: new Map([["2027.10.1", E(1)], ["2027.10.2", E(2)]]) } as never);
  it("sin resoluciones deja todas las excepciones abiertas", () => { expect(run([]).unresolved).toHaveLength(3); });
  it("excluir siempre es válida y cierra la excepción", () => {
    const result = run([{ cot: "2027.10.1", staffId: S(3), decision: "excluir", motivo: "no asignable", evidencia: "correo RR.HH." }]);
    expect(result.unresolved).toHaveLength(2);
    expect(result.pairs.find((row) => row.staffId === S(3))?.class).toBe("EXCLUIDA");
  });
  it("incluir exige persona activa y asignable y categoría de la práctica; nunca fuerza", () => {
    const ok = run([{ cot: "2027.10.1", staffId: S(4), decision: "incluir", categoryId: CAT(1), motivo: "categoría pendiente", evidencia: "ficha corregida" }]);
    expect(ok.pairs.find((row) => row.staffId === S(4))).toMatchObject({ class: "INCLUIDA", categoryId: CAT(1) });
    const base = { cot: "2027.10.1", decision: "incluir", motivo: "m", evidencia: "e" };
    expect(() => run([{ ...base, staffId: S(3), categoryId: CAT(1) }])).toThrow(/activa y asignable/);
    expect(() => run([{ ...base, staffId: S(4), categoryId: CAT(2) }])).toThrow(/práctica/);
    expect(() => run([{ ...base, staffId: S(4) }])).toThrow(/categoryId/);
    expect(() => run([{ ...base, staffId: S(2), categoryId: CAT(1) }], [S(2)])).toThrow(/inactiva/);
    expect(() => run([{ ...base, staffId: S(1), categoryId: CAT(1) }], [S(1)])).toThrow(/ya está incluida/);
  });
  it("rechaza resoluciones sin motivo o evidencia, con COT ajeno, duplicadas o con decisión desconocida", () => {
    const base = { cot: "2027.10.1", staffId: S(3), decision: "excluir", motivo: "m", evidencia: "e" };
    expect(() => run([{ ...base, motivo: "" }])).toThrow(/motivo y evidencia/);
    expect(() => run([{ ...base, cot: "2027.10.99" }])).toThrow(/universo/);
    expect(() => run([base, base])).toThrow(/duplicada/);
    expect(() => run([{ ...base, decision: "forzar" }])).toThrow(/excluir o incluir/);
  });
  it("una resolución que agrega un encargo recalcula el reparto completo de la persona", () => {
    const universe = { byId: new Map([[E(1), { cot: "2027.10.1" }], [E(2), { cot: "2027.10.2" }]]) };
    const dates = new Map([[E(1), { start: "2026-11-01", end: "2027-09-30" }], [E(2), { start: "2026-11-01", end: "2027-09-30" }]]);
    const result = applyResolutions({ classified: classify([S(1)]), resolutions: [{ cot: "2027.10.2", staffId: S(1), decision: "incluir", categoryId: CAT(1), motivo: "m", evidencia: "e" }], staffById, categoryPractice, engagementPractice: practice, engagementByCot: new Map([["2027.10.2", E(2)]]) } as never);
    const targets = distribute({ included: result.pairs.filter((row) => row.class === "INCLUIDA"), datesByEngagement: dates, universe } as never);
    expect(targets.map((target) => target.hoursPerWeek)).toEqual(["20.0", "20.0"]);
  });
});

describe("asignaciones: fechas", () => {
  const facts = (start_date: string | null, end_date: string | null) => ({ start_date, end_date });
  it("inicio = max(01/11/2026, inicio del encargo); anterior, igual y posterior", () => {
    expect(computeDates(facts("2026-01-05", "2027-09-30"), null, "X").start).toBe("2026-11-01");
    expect(computeDates(facts("2026-11-01", "2027-09-30"), null, "X").start).toBe("2026-11-01");
    expect(computeDates(facts("2026-11-15", "2027-09-30"), null, "X").start).toBe("2026-11-15");
  });
  it("informa fechas nulas, fin anterior al inicio y divergencia con ems_start_date", () => {
    expect(computeDates(facts(null, "2027-09-30"), null, "X").problems[0]).toMatch(/nulas/);
    expect(computeDates(facts("2026-12-15", "2026-11-30"), null, "X").problems[0]).toMatch(/anterior al inicio/);
    expect(computeDates(facts("2026-01-05", "2027-09-30"), { ems_start_date: "2026-01-06" }, "X").problems[0]).toMatch(/distinto de ems_start_date/);
    expect(computeDates(facts("2026-01-05", "2027-09-30"), { ems_start_date: "2026-01-05" }, "X").problems).toEqual([]);
  });
  const manifest = { f3: { endDates: { allowed: ["2026-11-30", "2027-09-30"], counts: { "2026-11-30": 1, "2027-09-30": 1 } } } };
  const universe = (ends: string[]) => ({ engagements: ends.map((end, index) => ({ cot: `2027.10.${index + 1}`, engagementId: E(index + 1), facts: facts("2026-01-05", end) })) });
  const csv = (n: number) => Array.from({ length: n }, (_, index) => ({ legacy_cot: `2027.10.${index + 1}`, ems_start_date: "2026-01-05" }));
  it("el conteo de fines del manifiesto es una precondición: si no cuadra, BLOQUEADO", () => {
    expect(planDates({ universe: universe(["2026-11-30", "2027-09-30"]), clientRows: csv(2), manifest, environment: "test" } as never).startsAfterWindow).toBe(0);
    expect(() => planDates({ universe: universe(["2026-11-30", "2026-11-30"]), clientRows: csv(2), manifest, environment: "test" } as never)).toThrow(/fines de vigencia fuera del manifiesto/);
  });
  it("cuenta las OT con inicio posterior al 01/11/2026", () => {
    const late = universe(["2026-11-30", "2027-09-30"]); late.engagements[1].facts.start_date = "2026-11-10";
    expect(planDates({ universe: late, clientRows: [{ legacy_cot: "2027.10.1", ems_start_date: "2026-01-05" }, { legacy_cot: "2027.10.2", ems_start_date: "2026-11-10" }], manifest, environment: "test" } as never).startsAfterWindow).toBe(1);
  });
});

describe("asignaciones: reconciliación con lo existente", () => {
  const target = (n: number, staff = S(1)) => ({ cot: `2027.10.${n}`, engagementId: E(n), staffId: staff, categoryId: CAT(1), startDate: "2026-11-01", endDate: "2027-09-30", hoursPerWeek: "20.0", allocationPercent: "50.0", hoursTenths: 200, allocationTenths: 500, roles: [], octoberHours: 0 });
  const row = (id: number, engagement: number, over: Record<string, unknown> = {}) => ({ assignment_id: U(id), engagement_id: E(engagement), staff_id: S(1), category_id: CAT(1), start_date: "2026-11-01", end_date: "2027-09-30", hours_per_week: "20.0", allocation_percent: "50.0", status: "PROPOSED", notes: null, requirement_id: null, deleted_at: null, created_at: `2026-10-0${id}T00:00:00Z`, ...over });
  const run = (targets: object[], existing: object[]) => reconcileExisting({ targets, existing, universeIds: [E(1), E(2)], newId: (() => { let n = 100; return () => U(n++); })() } as never);
  it("fila correcta = 0 operaciones; 20 y 20,00 se consideran iguales", () => {
    const result = run([target(1)], [row(1, 1, { hours_per_week: "20.00" })]);
    expect(result).toMatchObject({ unchanged: [U(1)], updates: [], inserts: [], deletes: [] });
  });
  it("actualiza una fila viva distinta, incluso CANCELLED → PROPOSED, sin tocar notes ni created_by", () => {
    const result = run([target(1)], [row(1, 1, { status: "CANCELLED", hours_per_week: "40", notes: "x" })]);
    expect(result.updates).toHaveLength(1);
    expect(result.updates[0].after).toMatchObject({ status: "PROPOSED", hoursPerWeek: "20.0" });
    expect(Object.keys(result.updates[0].after)).not.toContain("notes");
  });
  it("con varias vivas por par conserva la más antigua y borra el resto; borra las deleted_at y las de personas no objetivo", () => {
    const result = run([target(1)], [row(2, 1), row(1, 1), row(3, 1, { deleted_at: "2026-10-30T00:00:00Z" }), row(4, 2, { staff_id: S(7) })]);
    expect(result.unchanged).toEqual([U(1)]);
    expect(result.deletes.map((op) => op.assignmentId)).toEqual([U(2), U(3), U(4)]);
  });
  it("inserta con UUID reservado cuando no hay fila viva y nunca aparece una fila de otro encargo", () => {
    const result = run([target(1)], [row(9, 50)]);
    expect(result.inserts).toEqual([{ assignmentId: U(100), engagementId: E(1), staffId: S(1), categoryId: CAT(1), startDate: "2026-11-01", endDate: "2027-09-30", hoursPerWeek: "20.0", allocationPercent: "50.0" }]);
    expect(result.deletes).toEqual([]);
  });
  it("idempotencia: aplicar el plan sobre sí mismo deja 0 operaciones", () => {
    const first = run([target(1), target(2)], [row(1, 1, { hours_per_week: "40" }), row(2, 2, { deleted_at: "2026-10-30T00:00:00Z" })]);
    const after = [row(1, 1, { hours_per_week: "20.0" }), row(100, 2)];
    expect(first.updates.length + first.inserts.length + first.deletes.length).toBeGreaterThan(0);
    const second = run([target(1), target(2)], after);
    expect([second.updates.length, second.inserts.length, second.deletes.length]).toEqual([0, 0, 0]);
  });
});

describe("asignaciones: universo y plan", () => {
  const entries = [1, 2, 3].map((n) => ({ sourceKey: `2027.10.${n}`, engagementId: E(n), engagementCode: `EC-${n}` }));
  // Journal F3 como los reales (local, Test y producción): estado final HORAS_VERIFICADAS, cinco unidades CONFIRMADA y su acta.
  const BLOCKS = ["client-engagements", "administrative-engagements", "matrices", "work-orders", "hours"];
  const closedUnits = (engagements: unknown[] = entries) => Object.fromEntries(BLOCKS.map((block) => [block, { state: "CONFIRMADA", ...(block === "client-engagements" ? { result: { engagements } } : {}) }]));
  const accepted = Object.fromEntries(BLOCKS.map((block) => [block, { acceptedAt: "2026-11-19T00:00:00Z" }]));
  const journal = (over: Record<string, unknown> = {}) => ({ state: "HORAS_VERIFICADAS", inputs: { clientEngagements: "fp" }, units: closedUnits(), blocks: accepted, ...over });
  const csv = entries.map((entry) => ({ legacy_cot: entry.sourceKey }));
  const facts = entries.map((entry) => ({ engagement_id: entry.engagementId, engagement_code: entry.engagementCode, funcion: 1, work_orders: 1 }));
  const build = (over: Record<string, unknown> = {}) => buildUniverse({ journal: journal(), clientRows: csv, clientFingerprint: "fp", expectedCount: 3, adminCots: ["2027.10.900"], dbFacts: facts, ...over } as never);
  it("acepta un universo coherente y lo ordena por COT", () => { expect(build().engagements.map((row) => row.cot)).toEqual(["2027.10.1", "2027.10.2", "2027.10.3"]); });
  it.each([
    ["154 entradas", { expectedCount: 4 }],
    ["journal en otro estado", { journal: journal({ state: "ENCARGOS_CLIENTE_ACEPTADOS" }) }],
    ["un bloque sin acta", { journal: journal({ blocks: { ...accepted, hours: {} } }) }],
    ["una unidad sin confirmar", { journal: journal({ units: { ...closedUnits(), matrices: { state: "INTENCION_DURABLE" } } }) }],
    ["huella del CSV distinta", { clientFingerprint: "otra" }],
    ["COT del mapa de administrativos", { adminCots: ["2027.10.2"] }],
    ["COT repetido", { journal: journal({ units: { "client-engagements": { result: { engagements: [...entries, entries[0]] } } } }), expectedCount: 4 }],
    ["engagementId repetido", { journal: journal({ units: { "client-engagements": { result: { engagements: [...entries.slice(0, 2), { ...entries[2], engagementId: E(1) }] } } } }) }],
    ["encargo ausente en la base", { dbFacts: facts.slice(1) }],
    ["encargo administrativo en la base", { dbFacts: facts.map((fact, index) => (index === 0 ? { ...fact, funcion: 0 } : fact)) }],
    ["sin OT o con dos", { dbFacts: facts.map((fact, index) => (index === 1 ? { ...fact, work_orders: 2 } : fact)) }],
    ["sin journal", { journal: null }],
  ])("bloquea: %s", (_name, over) => { expect(() => build(over)).toThrow(/universo|journal F3/); });
  it("el estado global ACEPTADO no lo asigna ningún código de F3: el cierre real es HORAS_VERIFICADAS con los cinco bloques confirmados y con acta", () => {
    expect(f3JournalProblem(journal())).toBeNull();
    expect(f3JournalProblem(journal({ state: "ACEPTADO" }))).toBeNull();
    expect(f3JournalProblem(journal({ state: "OTS_ACEPTADAS" }))).toMatch(/HORAS_VERIFICADAS/);
    expect(f3JournalProblem(null)).toMatch(/falta el journal/);
  });
  it("R-18: con vínculo, el journal debe ser de la instalación, el proyecto y el manifiesto configurados (el manifiesto solo si ambos lo traen)", () => {
    const binding = { installationId: "f3-a", projectRef: "ref-a", snapshotManifestSha256: "m1" };
    const bound = (over: object = {}) => journal({ installationId: "f3-a", projectRef: "ref-a", snapshotManifestSha256: "m1", ...over });
    expect(f3JournalProblem(bound(), binding)).toBeNull();
    expect(f3JournalProblem(bound({ installationId: "f3-b" }), binding)).toMatch(/otra instalación o proyecto/);
    expect(f3JournalProblem(bound({ projectRef: "ref-b" }), binding)).toMatch(/otra instalación o proyecto/);
    expect(f3JournalProblem(bound({ snapshotManifestSha256: "m2" }), binding)).toMatch(/manifiesto/);
    expect(f3JournalProblem(bound({ snapshotManifestSha256: undefined }), binding)).toBeNull();
    expect(f3JournalProblem(bound(), { ...binding, snapshotManifestSha256: undefined })).toBeNull();
    expect(() => build({ journal: bound({ projectRef: "ref-b" }), binding })).toThrow(/otra instalación o proyecto/);
    expect(f3JournalProblem(journal())).toBeNull(); // sin vínculo (uso interno/fixtures) no cambia el comportamiento previo
  });
  it("bloquea si el CSV y el journal no traen los mismos COT", () => { expect(() => build({ clientRows: csv.slice(1) })).toThrow(/conjunto de COT/); });

  const basePlan = () => ({
    universe: { engagementIds: [E(1), E(2)] },
    targets: [
      { cot: "2027.10.1", engagementId: E(1), staffId: S(1), startDate: "2026-11-01", endDate: "2027-09-30", hoursTenths: 200, allocationTenths: 500 },
      { cot: "2027.10.2", engagementId: E(2), staffId: S(1), startDate: "2026-11-01", endDate: "2027-09-30", hoursTenths: 200, allocationTenths: 500 },
    ],
    operations: { unchanged: [], updates: [], inserts: [{ assignmentId: U(1), engagementId: E(1) }, { assignmentId: U(2), engagementId: E(2) }], deletes: [] },
  });
  it("validatePlan acepta un plan consistente y rechaza sumas distintas de 40 h / 100 %", () => {
    expect(validatePlan(basePlan() as never)).toBe(true);
    const bad = basePlan(); bad.targets[0].hoursTenths = 210;
    expect(() => validatePlan(bad as never)).toThrow(/suma 41 h/);
  });
  it("validatePlan rechaza operaciones fuera del universo, ids repetidos y pares repetidos", () => {
    const outside = basePlan(); outside.operations.inserts[0].engagementId = E(9);
    expect(() => validatePlan(outside as never)).toThrow(/fuera del universo/);
    const dup = basePlan(); dup.operations.inserts[1].assignmentId = U(1);
    expect(() => validatePlan(dup as never)).toThrow(/más de una operación/);
    const pair = basePlan(); pair.targets[1] = { ...pair.targets[0] };
    expect(() => validatePlan(pair as never)).toThrow(/par repetido/);
  });
  it("el SHA del plan cambia con cualquier campo y no depende de su propio campo sha256", () => {
    const plan = basePlan(); const frozen = freezePlan(plan as never);
    expect(frozen.sha256).toBe(planHash(plan as never));
    expect(planHash(frozen as never)).toBe(frozen.sha256);
    const changed = basePlan(); changed.targets[0].hoursTenths = 199;
    expect(planHash(changed as never)).not.toBe(frozen.sha256);
  });
});
