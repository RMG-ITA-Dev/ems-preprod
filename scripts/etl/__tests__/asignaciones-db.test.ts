import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ADVISORY_KEY, NOTIFY_TRIGGER, SQL, buildApplySql, buildRestoreSql, createAsignacionesDbAdapter, foreignExpr, rowJson, stateHashExpr, universeImageExpr } from "../asignaciones-db.mjs";

type Done = (error: Error | null, stdout?: string, stderr?: string) => void;
/** psql falso: guarda el SQL recibido por stdin y responde lo que se le indique. */
function fakePsql(respond: (sql: string, args: string[]) => { stdout?: string; error?: object; stderr?: string }) {
  const calls: { sql: string; args: string[] }[] = [];
  const execFileImpl = (_bin: string, args: string[], _options: object, done: Done) => {
    const call = { sql: "", args }; calls.push(call);
    return { stdin: { end: (sql: string) => { call.sql = sql; const reply = respond(sql, args); setImmediate(() => (reply.error ? done(Object.assign(new Error("psql"), reply.error), reply.stdout ?? "", reply.stderr ?? "") : done(null, reply.stdout ?? "", ""))); } } };
  };
  return { calls, execFileImpl: execFileImpl as never };
}
const b64 = (sql: string) => { const match = /decode\('([A-Za-z0-9+/=]+)','base64'\)/.exec(sql); return match ? JSON.parse(Buffer.from(match[1], "base64").toString("utf8")) : null; };

describe("asignaciones: SQL de apply", () => {
  const sql = buildApplySql();
  const at = (needle: string | RegExp) => (typeof needle === "string" ? sql.indexOf(needle) : sql.search(needle));
  it("DISABLE y ENABLE del trigger de avisos van dentro del mismo bloque transaccional, una sola vez cada uno", () => {
    const start = at("DO $asig$"); const end = sql.lastIndexOf("$asig$;");
    expect(sql.match(/DO \$asig\$/g)).toHaveLength(1);
    const disable = at(`DISABLE TRIGGER ${NOTIFY_TRIGGER}`); const enable = at(`ENABLE TRIGGER ${NOTIFY_TRIGGER}`);
    expect(sql.match(/DISABLE TRIGGER/g)).toHaveLength(1);
    expect(sql.match(/ENABLE TRIGGER/g)).toHaveLength(1);
    expect(start).toBeGreaterThan(-1); expect(disable).toBeGreaterThan(start); expect(enable).toBeGreaterThan(disable); expect(end).toBeGreaterThan(enable);
  });
  it("fija la identidad del administrador técnico como F3 (request.jwt.claims con is_local = true)", () => {
    expect(sql).toMatch(/set_config\('request\.jwt\.claims', json_build_object\('sub', v_p->>'technicalAdminId', 'role', 'authenticated'\)::text, true\)/);
  });
  it("orden de bloqueo: candado, lock_timeout, FOR UPDATE de encargos, LOCK TABLE, relectura y recién entonces el ALTER TABLE y el DML", () => {
    const order = [at("pg_advisory_xact_lock"), at("'lock_timeout', '10s', true"), at("FOR UPDATE"), at("LOCK TABLE public.engagement_assignments IN SHARE ROW EXCLUSIVE MODE"), at("expectedStateHash"), at("backupImageHash"), at("DISABLE TRIGGER"), at("DELETE FROM public.engagement_assignments"), at("UPDATE public.engagement_assignments"), at("INSERT INTO public.engagement_assignments"), at("ENABLE TRIGGER")];
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("usa la clave de advisory de F3", () => { expect(ADVISORY_KEY).toBe("ems:etl:fase3"); expect(sql).toContain("hashtextextended('ems:etl:fase3', 0)"); });
  it("la relectura hashea también las filas existentes de asignaciones (no solo las entradas)", () => {
    expect(stateHashExpr("v_universe", "v_staff")).toContain("public.engagement_assignments");
    expect(stateHashExpr("v_universe", "v_staff")).toContain("public.time_entries");
    expect(stateHashExpr("v_universe", "v_staff")).toContain("public.staff");
  });
  it("R-6: la huella incluye cuántas OT tiene cada encargo (buildUniverse exige exactamente una) y también la de lo ajeno", () => {
    expect(stateHashExpr("v_universe", "v_staff")).toMatch(/SELECT count\(\*\) FROM public\.work_orders w WHERE w\.engagement_id = e\.engagement_id/);
    expect(foreignExpr("v_universe")).toContain("public.work_orders");
  });
  it("todo DELETE y UPDATE de asignaciones lleva assignment_id y engagement_id = ANY(universo)", () => {
    for (const statement of [sql.slice(at("DELETE FROM public.engagement_assignments"), at("GET DIAGNOSTICS v_deleted")), sql.slice(at("UPDATE public.engagement_assignments"), at("GET DIAGNOSTICS v_updated"))]) {
      expect(statement).toMatch(/assignment_id/); expect(statement).toMatch(/engagement_id = ANY\(v_universe\)/);
    }
    expect(buildRestoreSql().match(/DELETE FROM public\.engagement_assignments[^;]*engagement_id = ANY\(v_universe\)/)).not.toBeNull();
  });
  it.each([["apply", buildApplySql()], ["restore", buildRestoreSql()]])("%s: ninguna sentencia de escritura sobre time_entries, engagements ni work_orders", (_name, text) => {
    expect(text).not.toMatch(/(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE|ALTER TABLE)\s+public\.(time_entries|engagements|work_orders)\b/);
    expect(text).toMatch(/SELECT 1 FROM public\.engagements WHERE engagement_id = ANY\(v_universe\) ORDER BY engagement_id FOR UPDATE/);
  });
  it("aborta con override 6, 7 o 9 y exige el trigger de avisos habilitado antes y después", () => {
    expect(sql).toContain("engagement_state_override IN (6, 7, 9)");
    expect(sql).toContain("IF v_trigger IS DISTINCT FROM 'O'");
    expect(sql).toContain("el trigger de avisos no quedó habilitado");
    expect(sql).toContain("aparecieron avisos engagement.staffing.changed durante el lote");
  });
  it("afirma suma 40 h / 100 %, rango de fechas, personas inactivas y lo ajeno antes y después", () => {
    expect(sql).toContain("sum(a.hours_per_week) <> 40 OR sum(a.allocation_percent) <> 100");
    expect(sql).toContain("a.start_date < e.start_date OR a.end_date > e.end_date");
    expect(sql).toContain("s.is_active IS NOT TRUE");
    expect(sql).toContain("cambió algo ajeno al universo");
  });
  it("el restore compara contra la imagen registrada y contra el respaldo, y suprime los avisos igual que apply", () => {
    const restore = buildRestoreSql();
    expect(restore).toContain("expectedImageHash"); expect(restore).toContain("backupImageHash");
    expect(restore.indexOf("DISABLE TRIGGER")).toBeGreaterThan(restore.indexOf("LOCK TABLE")); expect(restore.indexOf("ENABLE TRIGGER")).toBeGreaterThan(restore.indexOf("INSERT INTO"));
  });
  it("las lecturas filtran las horas con la misma ventana y regla de pronóstico que las reglas", () => {
    expect(SQL.octoberHours).toContain("BETWEEN '2026-10-01' AND '2026-10-31'");
    expect(SQL.octoberHours).toContain("t.hours_logged > 0");
    expect(SQL.octoberHours).toContain("COALESCE(t.is_forecast, false) = false");
  });
  it("R-17: la línea base de lo ajeno se captura tras los bloqueos y ANTES de validar huella/imagen, una sola vez, en apply y en restore", () => {
    const at = (sql: string, needle: string) => { const i = sql.indexOf(needle); expect(i, needle).toBeGreaterThan(-1); return i; };
    const apply = buildApplySql(); const restore = buildRestoreSql();
    for (const sql of [apply, restore]) {
      expect(sql.split("v_foreign_before :=").length - 1).toBe(1);
      expect(at(sql, "v_foreign_before :=")).toBeGreaterThan(at(sql, "LOCK TABLE public.engagement_assignments"));
      expect(at(sql, "v_foreign_before :=")).toBeLessThan(at(sql, "DISABLE TRIGGER"));
    }
    expect(at(apply, "v_foreign_before :=")).toBeLessThan(at(apply, "v_p->>'expectedStateHash'"));
    expect(at(apply, "v_foreign_before :=")).toBeLessThan(at(apply, "v_p->>'backupImageHash'"));
    expect(at(restore, "v_foreign_before :=")).toBeLessThan(at(restore, "v_p->>'expectedImageHash'"));
    expect(at(apply, "IS DISTINCT FROM v_foreign_before")).toBeGreaterThan(at(apply, "INSERT INTO public.engagement_assignments")); // la comparación final sigue al final
  });
  it("R-10: los objetivos cumplidos se cuentan por (encargo, persona) distintos, no por filas del JOIN, en el lector y en la aserción de apply", () => {
    const distinct = "count(DISTINCT concat_ws('|', t->>'engagementId', t->>'staffId'))";
    expect(SQL.conformance).toContain(`'targetsMatched', (SELECT ${distinct}`);
    expect(buildApplySql()).toContain(`SELECT ${distinct} INTO v_n FROM jsonb_array_elements(v_p->'targets') t JOIN`);
    expect(buildRestoreSql()).not.toContain("targetsMatched");
  });
  it("R-9: notes (texto libre) no usa el centinela '~' de nz(): NULL y el texto '~' no pueden dar la misma imagen", () => {
    const image = stateHashExpr("v_universe", "v_staff");
    expect(image).toContain("COALESCE('V' || (a.notes), 'N')");
    expect(image).not.toContain("COALESCE((a.notes)::text,'~')");
    expect(universeImageExpr("v_universe")).toContain("COALESCE('V' || (a.notes), 'N')");
    expect(foreignExpr("v_universe")).toContain("COALESCE('V' || (a.notes), 'N')");
  });
  it("R-8: las lecturas que gatherPlan compara dos veces devuelven sus filas en un orden total estable", () => {
    expect(SQL.octoberHours).toContain("ORDER BY t.engagement_id, t.staff_id, t.date_worked, t.time_id");
    expect(SQL.staff).toContain("ORDER BY s.staff_id");
    expect(SQL.universeFacts).toContain("ORDER BY e.engagement_code, e.engagement_id");
    expect(SQL.existingAssignments).toContain("ORDER BY a.assignment_id");
  });
});

describe("asignaciones: adaptador", () => {
  it("las lecturas envían el payload en base64 por stdin y devuelven el JSON de la última línea", async () => {
    const psql = fakePsql(() => ({ stdout: "[]\n" }));
    const db = createAsignacionesDbAdapter({ env: {}, execFileImpl: psql.execFileImpl });
    await expect(db.readUniverseFacts(["e1", "e2"])).resolves.toEqual([]);
    expect(b64(psql.calls[0].sql)).toEqual({ universe: ["e1", "e2"], staffIds: [] });
    expect(psql.calls[0].sql).not.toContain(":'payload_b64'");
    expect(psql.calls[0].args).not.toContain("-1");
  });
  it("rechaza leer o escribir sin encargos del universo y un technicalAdminId que no sea UUID", async () => {
    const db = createAsignacionesDbAdapter({ env: {} });
    await expect(db.readUniverseFacts([])).rejects.toThrow(/lista de encargos/);
    await expect(db.readTargetFacts("no-uuid")).rejects.toThrow(/UUID/);
  });
  it("apply corre en una sola transacción (psql -1) y devuelve el resultado", async () => {
    const psql = fakePsql(() => ({ stdout: `${JSON.stringify({ deleted: 1, updated: 2, inserted: 3 })}\n` }));
    const db = createAsignacionesDbAdapter({ env: {}, execFileImpl: psql.execFileImpl });
    await expect(db.applyPlan({ universe: ["e1"] })).resolves.toMatchObject({ inserted: 3 });
    expect(psql.calls[0].args).toContain("-1");
    expect(b64(psql.calls[0].sql)).toEqual({ universe: ["e1"] });
  });
  const failing = (reply: object) => createAsignacionesDbAdapter({ env: {}, execFileImpl: fakePsql(() => reply).execFileImpl });
  it("clasifica los fallos de escritura: marcador propio y código 3 = BLOQUEADO; el resto, RECONCILIACION_REQUERIDA", async () => {
    await expect(failing({ error: { code: 3 }, stderr: "ERROR:  ETL_ASIG_BLOCKED: el estado del destino cambió" }).applyPlan({})).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("el estado del destino cambió") });
    await expect(failing({ error: { code: 3 }, stderr: "ERROR:  new row violates check constraint" }).applyPlan({})).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringContaining("no se escribió nada") });
    await expect(failing({ error: { code: 2 }, stderr: "connection to server was lost" }).restoreBackup({})).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    await expect(failing({ error: { code: null, killed: true } }).applyPlan({})).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    await expect(failing({ error: { code: "ENOENT" } }).applyPlan({})).rejects.toMatchObject({ code: "SQL" });
  });
  it("una lectura fallida es un error SQL con la causa", async () => {
    await expect(failing({ error: { code: 3 }, stderr: "ERROR:  permission denied for table staff" }).readStaff(["s1"])).rejects.toThrow(/permission denied/);
  });
});

// La suite SQL (supabase/tests/etl-asignaciones-contracts.sql) ejecuta COPIAS de estos bloques: deben ser idénticas al SQL que corre la consola.
describe("asignaciones: la suite SQL prueba el SQL real", () => {
  const suite = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "supabase", "tests", "etl-asignaciones-contracts.sql"), "utf8").replace(/\r\n/g, "\n"); // un checkout de Windows con autocrlf trae CRLF: los marcadores se buscan con \n
  const block = (name: string) => { const match = new RegExp(String.raw`-- BEGIN-ASIG-${name}\n([\s\S]*?)\n-- END-ASIG-${name}`).exec(suite); if (!match) throw new Error(`falta el bloque ${name} en la suite SQL`); return match[1]; };
  const doBlock = (sql: string) => sql.slice(sql.indexOf("DO $asig$"), sql.lastIndexOf("$asig$;") + "$asig$;".length);
  it.each([
    ["APPLY", () => doBlock(buildApplySql())],
    ["RESTORE", () => doBlock(buildRestoreSql())],
    ["STATE-HASH", () => stateHashExpr("v_universe", "v_staff")],
    ["IMAGE", () => universeImageExpr("v_universe")],
    ["FOREIGN", () => foreignExpr("v_universe")],
    ["ROWJSON", () => rowJson("a")],
  ])("el bloque %s de la suite coincide con el de asignaciones-db.mjs (si falla, vuelva a pegarlo desde el módulo)", (name, expected) => {
    expect(block(name as string)).toBe((expected as () => string)());
  });
  it("la suite cubre los contratos del plan §9 y termina con su marcador", () => {
    for (const marker of ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "C10"]) expect(suite).toContain(`ASIG ${marker}`);
    expect(suite).toMatch(/ROLLBACK;\s*SELECT 'ETL ASIGNACIONES CONTRACTS: ALL CHECKS PASSED'/);
    expect(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "supabase", "tests", "local", "run-rls-tests.sh"), "utf8")).toContain("assert_suite supabase/tests/etl-asignaciones-contracts.sql 'ETL ASIGNACIONES CONTRACTS: ALL CHECKS PASSED'");
  });
});

describe("asignaciones: lecturas con arreglos de uuid", () => {
  it("el universo y las personas se arman con ARRAY(subconsulta); `= ANY((SELECT array_agg …))` compara uuid contra uuid[] (hallado en el ensayo local)", () => {
    for (const sql of [SQL.universeFacts, SQL.octoberHours, SQL.staff, SQL.existingAssignments, SQL.snapshot, SQL.conformance]) {
      expect(sql).not.toMatch(/ANY\(\(SELECT/);
      expect(sql).not.toContain("array_agg(v::uuid)");
    }
    expect(SQL.universeFacts).toContain("ARRAY(SELECT v::uuid FROM p, jsonb_array_elements_text(p.x->'universe') v)");
  });
});
