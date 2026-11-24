// T5 (plan_v2.md §9): generador de SQL del ajuste contractual y orquestación del aplicador.
// SQL determinista desde el CSV aprobado, rechazo de un SHA distinto, claves naturales, DML condicional, restauración nominal de triggers,
// fallo ante preimagen divergente, tratamiento de una cuota ya aplicada y el MISMO cuerpo para el ensayo y la aplicación.
// La ejecución real del SQL (ROLLBACK, COMMIT, repetición, fallos) la prueba T7 sobre una base desechable.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAjusteDb, connectionConfig, cotList, sha256Hex } from "../ajuste-contractual-db.mjs";
import { BATCHES, expectedToCsv, lotOf, parseExpectedCsv } from "../ajuste-contractual-expected.mjs";
import { LOT_ORDER, loadJournal, lotDone, opAccept, opApply, opClose, opExpected, opSql, parseLot, saveJournal, writeAtomic } from "../ajuste-contractual-ops.mjs";
import { GENERATOR_VERSION, PHASE_TRIGGERS, generateLotSql, lotsOf } from "../ajuste-contractual-sql.mjs";
import { EXTRACTION_ROWS, SNAPSHOT, buildFixture } from "./fixtures/ajuste-contractual-fixture.mjs";
import { GOLDEN_DIR, goldenFiles } from "./fixtures/write-ajuste-golden.mjs";

const fixture = buildFixture();
const rowsOf = (lot: string) => parseExpectedCsv(fixture.csvByLot[lot]);
const body = (lot: string) => fixture.bodies[lot] as string;

describe("T5 · SQL determinista desde el CSV aprobado", () => {
  it("el mismo CSV y el mismo SHA generan el mismo cuerpo, byte a byte, con un SHA estable", () => {
    for (const lot of Object.keys(fixture.bodies)) {
      const [phase, letter] = lot.split("-");
      const a = generateLotSql({ phase, lot: letter, rows: rowsOf(lot), csvSha256: fixture.shas[lot] });
      const b = generateLotSql({ phase, lot: letter, rows: rowsOf(lot), csvSha256: fixture.shas[lot] });
      expect(a.body).toBe(b.body);
      expect(a.sha256).toBe(b.sha256);
      expect(a.sha256).toBe(sha256Hex(a.body));
      expect(a.body).toContain(`esperado.csv SHA-256 ${fixture.shas[lot]}`);
      expect(a.body).toContain(`generador ${GENERATOR_VERSION}`);
    }
  });

  it("no hay fechas, UUID ni marcas de tiempo aleatorias en el cuerpo (nada que cambie entre dos generaciones)", () => {
    for (const lot of Object.keys(fixture.bodies)) {
      expect(body(lot), lot).not.toMatch(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/);
      expect(body(lot), lot).not.toMatch(/\bnow\(\)|\bclock_timestamp\(\)|\brandom\(\)|gen_random_uuid/i);
    }
  });

  it("un SHA de CSV distinto genera un cuerpo distinto y un SHA ausente o mal formado se rechaza", () => {
    const base = generateLotSql({ phase: "65", lot: "B4", rows: rowsOf("65-B4"), csvSha256: fixture.shas["65-B4"] });
    const other = generateLotSql({ phase: "65", lot: "B4", rows: rowsOf("65-B4"), csvSha256: "0".repeat(64) });
    expect(other.sha256).not.toBe(base.sha256);
    expect(() => generateLotSql({ phase: "65", lot: "B4", rows: rowsOf("65-B4"), csvSha256: "abc" })).toThrow(/SHA-256/);
    expect(() => generateLotSql({ phase: "65", lot: "B4", rows: rowsOf("65-B4"), csvSha256: undefined as never })).toThrow(/SHA-256/);
    expect(() => generateLotSql({ phase: "99", lot: "B4", rows: [], csvSha256: "0".repeat(64) })).toThrow(/fase inválida/);
    expect(() => generateLotSql({ phase: "65", lot: "C", rows: [], csvSha256: "0".repeat(64) })).toThrow(/lote inválido/);
  });

  it("un lote sin escrituras es VACÍO (se registra como verificado, sin SQL)", () => {
    const empty = generateLotSql({ phase: "65", lot: "A", rows: rowsOf("65-B4"), csvSha256: fixture.shas["65-B4"] });
    expect(empty).toMatchObject({ empty: true, body: null, sha256: null });
  });
});

describe("T5 · claves naturales y DML condicional", () => {
  it("las OT se resuelven por el sufijo « - <COT>» del nombre del encargo y cada COT debe coincidir con exactamente un encargo", () => {
    for (const lot of Object.keys(fixture.bodies)) {
      expect(body(lot)).toContain("LIKE '% - ' || c");
      expect(body(lot)).toContain("debe ser 1");
      expect(body(lot)).toMatch(/ARRAY\['\d{4}\.\d{2}\.\d{3}'/);
    }
  });

  it("ningún UUID de fila entra en el SQL: ni los de la fixture ni identificadores de OT, cuota o plan", () => {
    const ids = SNAPSHOT.ots.flatMap((o) => [o.engagement.id, o.workOrder.id, o.plan.id, ...o.installments.map((i) => i.id), ...o.budgetLines.map((l) => l.id)]);
    for (const lot of Object.keys(fixture.bodies)) for (const id of ids) expect(body(lot).includes(id), `${lot} ${id}`).toBe(false);
  });

  it("todo UPDATE y DELETE sobre tablas de negocio lleva WHERE (preimagen); ningún DDL destructivo ni suspensión general de triggers o RLS", () => {
    for (const lot of Object.keys(fixture.bodies)) {
      const sql = body(lot);
      const statements = sql.split(/;\s*\n/);
      for (const statement of statements.filter((s) => /^\s*(UPDATE|DELETE FROM)\s+public\./m.test(s))) expect(statement, `${lot}: ${statement.slice(0, 60)}`).toMatch(/\bWHERE\b/);
      expect(sql, lot).not.toMatch(/DISABLE TRIGGER ALL|ENABLE TRIGGER ALL|DISABLE TRIGGER USER/i);
      expect(sql, lot).not.toMatch(/session_replication_role|ROW LEVEL SECURITY|\bTRUNCATE\b|\bDROP (TABLE|SCHEMA|FUNCTION|TRIGGER)\b|\bALTER (ROLE|SYSTEM)\b/i);
      expect(sql, lot).not.toMatch(/\bBEGIN;|\bCOMMIT;|\bROLLBACK;/); // el cuerpo NO trae su propio cierre: lo pone el aplicador
    }
  });

  it("cada escritura es condicional: exige el «antes» del CSV y, si no cambia filas, la fila debe estar ya en el «después» o el lote se detiene con AJUSTE_PREIMAGEN", () => {
    const sql65 = body("65-B4");
    expect(sql65).toContain("l.standard_rate = (x->>'from')::numeric");
    expect(sql65).toContain("w.adjustment_amount = (o->'adjustment'->>'from')::numeric");
    expect(sql65).toContain("AJUSTE_%: %'"); // aj_fail
    expect(sql65.match(/GET DIAGNOSTICS n = ROW_COUNT/g)?.length).toBeGreaterThanOrEqual(5);
    expect(sql65).toContain("PERFORM pg_temp.aj_fail('PREIMAGEN'");
    const sql75 = body("75-B4");
    expect(sql75).toContain("AND i.status = 'Pending'");
    expect(sql75).toContain("transicion_noop");
    expect(sql75).toContain("nota_noop");
    const sql70 = body("70-B4");
    expect(sql70).toContain("cuota_noop");
    expect(sql70).toContain("cuota_insert_noop");
    expect(sql70).toContain("baja_noop");
    expect(sql70).toContain("AND i.status = 'Pending'");
    expect(body("80-B4")).toContain("reprogramada_noop");
  });

  it("las transiciones de cuota van en UPDATE separados (Pending → Invoiced y después Invoiced → Completed), nunca Pending → Completed", () => {
    const sql = body("75-B4");
    expect(sql).toMatch(/SET status = 'Invoiced'[\s\S]*WHERE i\.installment_id = v_inst AND i\.status = 'Pending'/);
    expect(sql).toMatch(/SET status = 'Completed'[\s\S]*WHERE i\.installment_id = v_inst AND i\.status = 'Invoiced'/);
    expect(sql).not.toMatch(/SET status = 'Completed'[^;]*AND i\.status = 'Pending'/);
  });

  it("las bajas de la fase 70 solo alcanzan cuotas fee pendientes sin eventos, notas ni ajustes", () => {
    const sql = body("70-B4");
    expect(sql).toMatch(/i\.status <> 'Pending' OR EXISTS \(SELECT 1 FROM public\.wo_installment_events/);
    expect(sql).toContain("wo_installment_adjustments");
    expect(sql).toContain("pg_temp.aj_fail('BAJA'");
  });

  it("cada cuota nueva se inserta solo si el CSV la marca (insert) y el esquema la rechaza si no coincide con lo esperado cuando ya existe", () => {
    const payload = generateLotSql({ phase: "70", lot: "B3", rows: rowsOf("70-B3"), csvSha256: fixture.shas["70-B3"] }).payload as { ots: Array<{ cot: string; installments: Array<{ number: number; insert: boolean }> }> };
    const inserts = payload.ots.flatMap((o) => o.installments.filter((i) => i.insert).map((i) => `${o.cot}#${i.number}`));
    expect(inserts).toEqual(["2027.11.007#4"]);
  });
});

describe("T5 · restauración nominal de los triggers", () => {
  it("cada fase desactiva solo los triggers nombrados y los restaura con ENABLE TRIGGER del mismo nombre antes del cierre", () => {
    for (const [phase, spec] of Object.entries(PHASE_TRIGGERS)) {
      const lot = `${phase}-B4`; const sql = body(lot);
      const disabled = [...sql.matchAll(/^ALTER TABLE public\.(\w+) DISABLE TRIGGER (\w+);/gm)].map((m) => `${m[1]}.${m[2]}`).sort();
      const enabled = [...sql.matchAll(/^ALTER TABLE public\.(\w+) ENABLE TRIGGER (\w+);/gm)].map((m) => `${m[1]}.${m[2]}`).sort();
      expect(disabled, lot).toEqual(spec.disable.map(([t, n]) => `${t}.${n}`).sort());
      expect(enabled, lot).toEqual(disabled);
      // la restauración va DESPUÉS de todo el DML del lote y antes del reporte final
      expect(sql.indexOf("ENABLE TRIGGER"), lot).toBeGreaterThan(sql.indexOf("DISABLE TRIGGER"));
      expect(sql.indexOf("ENABLE TRIGGER"), lot).toBeGreaterThan(sql.indexOf("-- Eventos creados por ESTA transacción"));
      expect(sql, lot).toContain("TRIGGER_RESTAURACION");
      expect(sql, lot).toContain("TRIGGER_ESTADO_GLOBAL");
      expect(sql, lot).toContain("TRIGGER_ESTADO"); // un trigger nombrado desactivado de antemano bloquea el lote
    }
  });

  it("los triggers de historial y de borrado siguen activos: el cuerpo exige que estén en 'O' y nunca los desactiva", () => {
    expect(body("75-B4")).toContain("'tr_wo_installment_log_event'");
    expect(body("80-B4")).toContain("'tr_wo_installment_log_event'");
    expect(body("70-B4")).toContain("'trg_wo_payment_installments_guard_delete'");
    expect(body("65-B4")).toContain("'trg_engagements_log_assignment'");
    for (const sql of Object.values(fixture.bodies)) {
      expect(sql).not.toMatch(/DISABLE TRIGGER (tr_wo_installment_log_event|trg_wo_payment_installments_guard_delete|trg_engagements_log_assignment)/);
    }
  });

  it("la fase 70 desactiva el guard del TC por cuota y lo compensa con la verificación de su invariante (fijo = TC del plan; variable = pendientes sin TC)", () => {
    expect(PHASE_TRIGGERS["70"].disable.map(([, n]) => n)).toContain("trg_wo_payment_installments_guard_exchange_rate");
    expect(body("70-B4")).toContain("TC_FIJO");
    expect(body("70-B4")).toContain("TC_VARIABLE");
    for (const phase of ["65", "75", "80"]) expect(PHASE_TRIGGERS[phase as "65"].disable.map(([, n]) => n)).not.toContain("trg_wo_payment_installments_guard_exchange_rate");
  });
});

describe("T5 · avisos, actor vacío y sesión técnica", () => {
  it("compara la huella fila a fila de notifications y notification_emails antes y después (un aviso sustituido con igual conteo se detecta)", () => {
    for (const sql of Object.values(fixture.bodies)) {
      expect(sql).toContain("string_agg(x::text, '|' ORDER BY x::text)");
      expect(sql).toContain("FROM public.notifications x");
      expect(sql).toContain("FROM public.notification_emails x");
      expect(sql).toContain("cambió la tabla notifications");
    }
  });
  it("los eventos creados por la transacción quedan con actor vacío y la sesión técnica se limpia al final", () => {
    for (const sql of Object.values(fixture.bodies)) {
      expect(sql).toMatch(/UPDATE public\.wo_installment_events ev SET actor_staff_id = NULL[\s\S]*ev\.event_id NOT IN \(SELECT event_id FROM aj_events_before\)/);
      expect(sql).toContain("set_config('request.jwt.claims', '{}', true)");
      expect(sql).toContain("lower(s.email) = 'admin@ruizmier.com' AND ur.role = 'admin' AND ur.role_key = 'admin'");
      expect(sql).not.toMatch(/SET (LOCAL )?ROLE /);
    }
  });
  it("candado asesor, bloqueo de tablas contra escritores y lock_timeout finito", () => {
    for (const sql of Object.values(fixture.bodies)) {
      expect(sql).toContain("pg_advisory_xact_lock(hashtextextended('ems:etl:ajuste-contractual', 0))");
      expect(sql).toMatch(/LOCK TABLE public\.engagements, public\.work_orders[^;]*IN SHARE ROW EXCLUSIVE MODE;/);
      expect(sql).toContain("SET LOCAL lock_timeout = '15s'");
    }
  });
  it("las notas se insertan sin autor ni rol y sin duplicados por OT + cuota + texto", () => {
    expect(body("75-B4")).toContain("INSERT INTO public.wo_installment_notes (wo_id, installment_id, author_staff_id, author_role, body)");
    expect(body("75-B4")).toContain("SELECT s.wo_id, v_inst, NULL, NULL, x->>'text'");
    expect(body("75-B4")).toContain("WHERE NOT EXISTS (SELECT 1 FROM public.wo_installment_notes nn");
  });
});

describe("T5 · CSV esperado: ida y vuelta y archivos dorados de la suite T7", () => {
  it("el CSV con comillas, punto y coma y saltos de línea viaja sin pérdidas", () => {
    const rows = [{ phase: "75", lot: "B4", cot: "2026.21.103", level: 4, entity: "note", key: "cuota:1|x", field: "texto", before: "", after: 'a;"b"\nc', action: "insert", source: "s; \"t\"" }];
    const parsed = parseExpectedCsv(expectedToCsv(rows as never));
    expect(parsed[0]).toMatchObject({ fase: "75", lote: "B4", despues: 'a;"b"\nc', fuente: 's; "t"', accion: "insert" });
  });
  it("una cabecera o una fila mal formada se rechazan", () => {
    expect(() => parseExpectedCsv("a;b\n1;2\n")).toThrow(/cabecera/);
    const good = expectedToCsv([{ phase: "65", lot: "B4", cot: "2026.11.154", level: 4, entity: "ot", key: "", field: "resultado", before: "", after: "x", action: "info", source: "" }] as never);
    expect(() => parseExpectedCsv(`${good}65;B;2026.11.154\n`)).toThrow(/columnas/);
  });
  it("los archivos dorados versionados coinciden con lo que genera el código actual (si el generador cambia, regenerar con write-ajuste-golden.mjs y revisar el diff)", () => {
    const { files } = goldenFiles();
    for (const [name, text] of Object.entries(files)) expect(readFileSync(path.join(GOLDEN_DIR, name), "utf8").replaceAll("\r\n", "\n"), name).toBe(text);
  });
  it("los lotes de la fixture, por nivel de criticidad: la 007 (nivel 3) va en B3 y las otras cinco (nivel 4) en B4; A y B2 quedan sin OT", () => {
    const lots = lotsOf(parseExpectedCsv(fixture.csvFull));
    expect(lots.map((l) => l.id)).toEqual(LOT_ORDER);
    expect(lots.filter((l) => l.writes > 0).map((l) => l.id)).toEqual(["65-B3", "65-B4", "70-B3", "70-B4", "75-B4", "80-B4"]);
    expect(lots.filter((l) => l.ots === 0).map((l) => l.id)).toEqual(["65-A", "65-B2", "70-A", "70-B2", "75-A", "75-B2", "80-A", "80-B2"]);
    expect(lots.find((l) => l.id === "65-B3")).toMatchObject({ ots: 1, writeOts: 1 });
    expect(lots.find((l) => l.id === "65-B4")).toMatchObject({ ots: 5 });
    expect(cotList(["2026.11.154"])).toBe("ARRAY['2026.11.154']::text[]");
    expect(() => cotList(["2026.11.154'; DROP TABLE x; --"])).toThrow(/COT inválido/);
  });
});

// ---------------------------------------------------------------------------------------------
// Orquestación del aplicador con un doble de la base
// ---------------------------------------------------------------------------------------------
describe("T5 · aplicador: mismo cuerpo para ensayo y aplicación, aprobación ligada al SHA y orden de lotes", () => {
  let dir: string; let journal: ReturnType<typeof loadJournal>;
  const cots = SNAPSHOT.ots.map((o) => o.cot);
  const calls: Array<{ body: string; mode: string }> = [];
  const snapshot = () => ({ ...JSON.parse(JSON.stringify(SNAPSHOT)), fingerprints: {} });
  const fakeDb = (over: Record<string, unknown> = {}) => ({
    readSnapshot: async () => snapshot(),
    runBatch: async ({ body, mode }: { body: string; mode: string }) => { calls.push({ body, mode }); return { ok: true, report: { phase: "65", counts: { ajuste: 1 }, scope: cots.length } }; },
    ...over,
  });
  const prepare = (lot = "65-B4") => {
    const record = (journal.lots[lot] ??= { steps: {} });
    mkdirSync(path.join(dir, lot), { recursive: true });
    writeAtomic(path.join(dir, lot, "esperado.csv"), fixture.csvByLot[lot]);
    writeFileSync(path.join(dir, "antes.json"), JSON.stringify(snapshot()));
    writeFileSync(path.join(dir, "esperado_completo.csv"), fixture.csvFull);
    journal.antes = { sha256: "x", ots: 6 }; journal.preflight = { ok: true };
    journal.expected = { findings: 0, lots: { [lot]: { sha256: fixture.shas[lot] } } };
    for (const earlier of LOT_ORDER.slice(0, LOT_ORDER.indexOf(lot))) journal.lots[earlier] = { empty: true, steps: {} };
    saveJournal(dir, journal);
    return record;
  };
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ajuste-t5-")); calls.length = 0;
    journal = loadJournal(dir, { create: { environment: "local", installationId: "ajuste-local-t5", projectRef: "local", codeRevision: "t5", manifestSha256: "m" } });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("aceptar exige el SHA vigente del CSV; sql rechaza un CSV modificado después de la aprobación", () => {
    prepare();
    expect(opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" })).toMatchObject({ lot: "65-B4", csvSha256: fixture.shas["65-B4"], empty: false });
    expect(() => opAccept({ stateDir: dir, journal, lot: "65-B4", by: "" })).toThrow(/quién aprueba/);
    writeFileSync(path.join(dir, "65-B4", "esperado.csv"), `${fixture.csvByLot["65-B4"]}65;B;x;4;ot;;r;;;info;\n`);
    expect(() => opSql({ stateDir: dir, journal, lot: "65-B4" })).toThrow(/cambió después de su aprobación.*SHA distinto/);
    expect(() => opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" })).toThrow(/fue modificado después de generarse/);
  });

  it("no se aprueba mientras haya hallazgos", () => {
    prepare(); journal.expected.findings = 2; saveJournal(dir, journal);
    expect(() => opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" })).toThrow(/2 hallazgos/);
  });

  it("el ensayo con ROLLBACK y la aplicación con COMMIT reciben EXACTAMENTE el mismo cuerpo (mismo SHA)", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    await opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "rollback", pkg: null });
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "commit", pkg: null })).rejects.toThrow(); // la relectura de un doble sin cambios no concilia: lo que importa es lo enviado
    expect(calls.map((c) => c.mode)).toEqual(["rollback", "commit"]);
    expect(calls[0].body).toBe(calls[1].body);
    expect(sha256Hex(calls[0].body)).toBe(journal.lots["65-B4"].sql.sha256);
  });

  it("no se aplica con COMMIT sin el ensayo con ROLLBACK del mismo SQL", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "commit", pkg: null })).rejects.toThrow(/falta el ensayo con ROLLBACK/);
    expect(calls).toHaveLength(0);
  });

  it("si el SQL cambia después del ensayo, el COMMIT se rechaza (el ensayo es de otro SQL)", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    await opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "rollback", pkg: null });
    writeFileSync(path.join(dir, "65-B4", "ajuste.sql"), `${readFileSync(path.join(dir, "65-B4", "ajuste.sql"), "utf8")}-- manipulado\n`);
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "commit", pkg: null })).rejects.toThrow(/fue modificado después de generarse/);
    expect(calls.filter((c) => c.mode === "commit")).toHaveLength(0);
  });

  it("un lote no se aplica si los anteriores no están cerrados, ni sin el preflight 60 en verde", async () => {
    prepare("70-B4"); opAccept({ stateDir: dir, journal, lot: "70-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "70-B4" });
    journal.lots["65-B4"] = { steps: { commit: { at: "x" } } }; saveJournal(dir, journal);
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "70-B4", mode: "rollback", pkg: null })).rejects.toThrow(/anteriores a 70-B4 no están cerrados/);
    journal.lots["65-B4"] = { steps: { repeticion_sin_cambios: { at: "x" } } }; journal.preflight = { ok: false }; saveJournal(dir, journal);
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "70-B4", mode: "rollback", pkg: null })).rejects.toThrow(/preflight/);
  });

  it("un ROLLBACK que deja diferencias en la base bloquea la corrida (RECONCILIACION_REQUERIDA)", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    let n = 0;
    const db = fakeDb({ readSnapshot: async () => { const s = snapshot(); if (++n > 1) s.ots[0].workOrder.adjustment = "1.00"; return s; } });
    await expect(opApply({ db: db as never, stateDir: dir, journal, lot: "65-B4", mode: "rollback", pkg: null })).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    expect(journal.lots["65-B4"].steps.rollback_conciliado).toBeUndefined();
  });

  it("un lote vacío se registra como verificado y no llama a la base", async () => {
    prepare("65-A"); // 65-A no tiene escrituras
    const result = opAccept({ stateDir: dir, journal, lot: "65-A", by: "Marcelo" });
    expect(result.empty).toBe(true);
    expect(lotDone(journal.lots["65-A"])).toBe(true);
    const applied = await opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-A", mode: "rollback", pkg: null });
    expect(applied).toMatchObject({ empty: true });
    expect(calls).toHaveLength(0);
  });

  it("la repetición exige la relectura conciliada y es un no-op solo si todos los contadores son *_noop", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "repeat", pkg: null })).rejects.toThrow(/relectura conciliada/);
    journal.lots["65-B4"].steps.relectura_conciliada = { at: "x" }; saveJournal(dir, journal);
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "repeat", pkg: null })).rejects.toThrow(/NO fue un no-op/);
    const noop = fakeDb({ runBatch: async () => ({ ok: true, report: { counts: { ajuste_noop: 3, ot_verificada: 6 } } }) });
    await opApply({ db: noop as never, stateDir: dir, journal, lot: "65-B4", mode: "repeat", pkg: null });
    expect(lotDone(journal.lots["65-B4"])).toBe(true);
  });

  it("un COMMIT con respuesta perdida deja la intención en el journal y bloquea cualquier otro apply hasta reconciliar", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    await opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "rollback", pkg: null });
    const lost = fakeDb({ runBatch: async () => { const error = new Error("conexión perdida") as Error & { code: string }; error.code = "SQL_INCIERTO"; throw error; } });
    await expect(opApply({ db: lost as never, stateDir: dir, journal, lot: "65-B4", mode: "commit", pkg: null })).rejects.toMatchObject({ code: "SQL_INCIERTO" });
    expect(journal.lots["65-B4"].commitIntent).toMatchObject({ sqlSha256: journal.lots["65-B4"].sql.sha256 });
    expect(journal.lots["65-B4"].commitUncertain).toBeTruthy();
    await expect(opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "rollback", pkg: null })).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
    expect(calls.filter((c) => c.mode === "commit")).toHaveLength(0);
  });

  it("P-07: antes de escribir con COMMIT se relee el estado y se compara con la preimagen; si derivó, se detiene SIN enviar el SQL y la causa queda en el journal", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    await opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "rollback", pkg: null });
    let reads = 0;
    const drifted = fakeDb({ readSnapshot: async () => { const s = snapshot(); if (++reads >= 2) s.ots[0].workOrder.adjustment = "123.00"; return s; } });   // la 1.ª lectura es la de la preimagen del lote; la 2.ª, la comparación
    await expect(opApply({ db: drifted as never, stateDir: dir, journal, lot: "65-B4", mode: "commit", pkg: null })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringMatching(/cambió desde la preimagen.*No se escribió nada/) });
    expect(calls.filter((c) => c.mode === "commit")).toHaveLength(0);
    expect(journal.lots["65-B4"].commitIntent).toBeUndefined();
    expect(journal.lots["65-B4"].driftCheck).toMatchObject({ ok: false, total: 1 });
    expect(journal.lots["65-B4"].driftCheck.problems[0]).toMatch(/work_order\|adjustment/);
    const saved = JSON.parse(readFileSync(path.join(dir, "65-B4", "deriva.json"), "utf8")); expect(saved.ok).toBe(false);
    expect(JSON.parse(readFileSync(path.join(dir, "journal.json"), "utf8")).lots["65-B4"].driftCheck.ok).toBe(false);          // quedó escrito en el journal, no solo en memoria
  });

  it("P-07: sin deriva la comparación pasa y el COMMIT se envía; un lote ya aplicado antes se explica con su esperado (no es deriva)", async () => {
    prepare("70-B4"); opAccept({ stateDir: dir, journal, lot: "70-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "70-B4" });
    // 65-B4 ya está aplicado: la base «actual» lleva su esperado; el «antes» (antes.json) es la preimagen
    journal.lots["65-B4"] = { steps: { commit: { at: "x" }, relectura_conciliada: { at: "x" }, repeticion_sin_cambios: { at: "x" } } }; saveJournal(dir, journal);
    const applied = JSON.parse(JSON.stringify(SNAPSHOT)) as typeof SNAPSHOT & { ots: Array<Record<string, any>> };
    for (const r of rowsOf("65-B4").filter((x) => x.entidad === "work_order" && x.campo === "ajuste" && x.accion === "update")) applied.ots.find((o) => o.cot === r.cot)!.workOrder.adjustment = r.despues;
    for (const r of rowsOf("65-B4").filter((x) => x.entidad === "work_order" && x.campo === "moneda" && x.accion === "update")) applied.ots.find((o) => o.cot === r.cot)!.workOrder.currency = r.despues;
    for (const r of rowsOf("65-B4").filter((x) => x.entidad === "budget_line" && x.accion === "update")) applied.ots.find((o) => o.cot === r.cot)!.budgetLines[0].rate = r.despues;
    for (const r of rowsOf("65-B4").filter((x) => x.entidad === "expense_budget" && x.accion === "update")) applied.ots.find((o) => o.cot === r.cot)!.expenses[0].amount = r.despues;
    const manager = rowsOf("65-B4").find((x) => x.entidad === "engagement")!; const eng = applied.ots.find((o) => o.cot === manager.cot)!;
    eng.engagement.managerShortName = manager.despues; (eng as any).portfolioEvents = [{ type: "manager_assigned", subject: manager.despues, previous: manager.antes }];
    for (const r of rowsOf("65-B4").filter((x) => x.entidad === "work_order" && ["moneda", "ajuste"].includes(x.campo) && x.accion === "update")) applied.ots.find((o) => o.cot === r.cot)!.workOrder.updatedAt = "2026-11-21T00:00:00+00:00";   // el trigger de updated_at de lo que el lote sí tocó
    await opApply({ db: fakeDb({ readSnapshot: async () => JSON.parse(JSON.stringify({ ...applied, fingerprints: {} })) }) as never, stateDir: dir, journal, lot: "70-B4", mode: "rollback", pkg: null });
    const db = fakeDb({ readSnapshot: async () => JSON.parse(JSON.stringify({ ...applied, fingerprints: {} })) });
    await expect(opApply({ db: db as never, stateDir: dir, journal, lot: "70-B4", mode: "commit", pkg: null })).rejects.toThrow();   // el doble no refleja la fase 70 y la relectura posterior no concilia: lo que importa es que SÍ se envió
    expect(journal.lots["70-B4"].driftCheck.problems).toEqual([]);
    expect(journal.lots["70-B4"].driftCheck).toMatchObject({ ok: true, total: 0 });
    expect(calls.filter((c) => c.mode === "commit")).toHaveLength(1);
  });

  it("un fallo claro (el SQL rechazó el estado) NO deja intención de COMMIT", async () => {
    prepare(); opAccept({ stateDir: dir, journal, lot: "65-B4", by: "Marcelo" }); opSql({ stateDir: dir, journal, lot: "65-B4" });
    await opApply({ db: fakeDb() as never, stateDir: dir, journal, lot: "65-B4", mode: "rollback", pkg: null });
    const blocked = fakeDb({ runBatch: async () => { const error = new Error("AJUSTE_PREIMAGEN: …") as Error & { code: string }; error.code = "BLOQUEADO"; throw error; } });
    await expect(opApply({ db: blocked as never, stateDir: dir, journal, lot: "65-B4", mode: "commit", pkg: null })).rejects.toMatchObject({ code: "BLOQUEADO" });
    expect(journal.lots["65-B4"].commitIntent).toBeUndefined();
  });
});

describe("T5 · adaptador de base: BEGIN + cuerpo + cierre y guardas de conexión", () => {
  const capture = () => {
    const scripts: string[] = [];
    const execFileImpl = ((_bin: string, _args: string[], _opts: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
      const child = { stdin: { end: (sql: string) => { scripts.push(sql); } } };
      setTimeout(() => cb(null, 'AJUSTE_REPORT {"phase":"65","counts":{"x":1},"scope":1}\n', ""), 0);
      return child;
    }) as never;
    return { scripts, execFileImpl };
  };
  const env = { PGHOST: "127.0.0.1", PGUSER: "postgres", PGPORT: "54322", PGPASSWORD: "x", SUPABASE_URL: "http://127.0.0.1:18000" };
  it("el cierre es lo único que cambia entre ROLLBACK y COMMIT", async () => {
    const { scripts, execFileImpl } = capture();
    const db = createAjusteDb({ config: connectionConfig({ environment: "local", runId: "t5", env }), env, execFileImpl });
    const sqlBody = body("65-B4");
    const a = await db.runBatch({ body: sqlBody, mode: "rollback" }); const b = await db.runBatch({ body: sqlBody, mode: "commit" });
    expect(scripts).toHaveLength(2);
    expect(scripts[0].replace(/ROLLBACK;\n$/, "")).toBe(scripts[1].replace(/COMMIT;\n$/, ""));
    expect(scripts[0].startsWith("BEGIN;\n")).toBe(true);
    expect(a.report).toMatchObject({ phase: "65" }); expect(b.report).toMatchObject({ scope: 1 });
    await expect(db.runBatch({ body: sqlBody, mode: "otro" as never })).rejects.toThrow(/modo inválido/);
  });
  it("las guardas de conexión bloquean un host remoto en local, producción sin habilitación y el ref de Lovable", async () => {
    const { execFileImpl } = capture();
    const remote = createAjusteDb({ config: connectionConfig({ environment: "local", runId: "t5", env: { ...env, PGHOST: "db.ejemplo.com" } }), env: { ...env, PGHOST: "db.ejemplo.com" }, execFileImpl });
    await expect(remote.readFacts()).rejects.toThrow(/loopback/);
    const prod = createAjusteDb({ config: connectionConfig({ environment: "production", runId: "p001", env }), env: { ...env, PGHOST: "aws-0-x.pooler.supabase.com", PGUSER: "postgres.xcdcxtduotwgwmhxvsiz" }, execFileImpl });
    await expect(prod.readFacts()).rejects.toThrow(/habilitación explícita/);
    const lovable = createAjusteDb({ config: { environment: "test", expectedProjectRef: "ugqxfnrxvksiltwxzist", supabaseUrl: "https://ugqxfnrxvksiltwxzist.supabase.co", installationId: "f3-test-t5" }, env, execFileImpl });
    await expect(lovable.readFacts()).rejects.toThrow(/fuera de uso/);
  });
});

describe("E-19 · lotes por nivel de criticidad: A (0 y 1), B2, B3 y B4, en orden creciente", () => {
  it("lotOf parte por nivel y rechaza lo que no es un nivel", () => {
    expect([0, 1, 2, 3, 4].map(lotOf)).toEqual(["A", "A", "B2", "B3", "B4"]);
    for (const bad of [-1, 5, 2.5, NaN, undefined as never]) expect(() => lotOf(bad)).toThrow(/nivel de criticidad/);
    expect(BATCHES).toEqual(["A", "B2", "B3", "B4"]);
  });
  it("el orden de aplicación es por fase y, dentro de cada fase, A → B2 → B3 → B4 (16 lotes)", () => {
    expect(LOT_ORDER).toHaveLength(16);
    expect(LOT_ORDER.slice(0, 5)).toEqual(["65-A", "65-B2", "65-B3", "65-B4", "70-A"]);
    expect(LOT_ORDER.at(-1)).toBe("80-B4");
    expect(parseLot("75-B3")).toEqual({ phase: "75", lot: "B3" });
    for (const bad of ["65-B", "65-C", "60-A", "65-B5", "65-b2", "65-A "]) expect(() => parseLot(bad), bad).toThrow(/lote inválido/);
  });
  it("cada nivel cae en un solo lote y la fixture reparte sus OT por nivel: la de nivel 3 en B3 y las de nivel 4 en B4", () => {
    const byLot = new Map<string, string[]>();
    for (const o of fixture.expected.ots) byLot.set(o.lot, [...(byLot.get(o.lot) ?? []), `${o.cot}:${o.level}`]);
    expect(Object.fromEntries(byLot)).toEqual({ B3: ["2027.11.007:3"], B4: ["2026.11.154:4", "2026.11.162:4", "2026.21.089:4", "2026.21.098:4", "2026.21.103:4"] });
    for (const row of parseExpectedCsv(fixture.csvFull)) expect(row.lote, `${row.cot} nivel ${row.nivel}`).toBe(lotOf(Number(row.nivel)));
  });
  it("cada lote tiene su esperado.csv, su SQL con SHA y frases propias; el SQL solo contiene las OT de su nivel", () => {
    const sqlB3 = generateLotSql({ phase: "65", lot: "B3", rows: rowsOf("65-B3"), csvSha256: fixture.shas["65-B3"] });
    const sqlB4 = generateLotSql({ phase: "65", lot: "B4", rows: rowsOf("65-B4"), csvSha256: fixture.shas["65-B4"] });
    expect(sqlB3.cots).toEqual(["2027.11.007"]); expect(sqlB4.cots).toHaveLength(5); expect(sqlB4.cots).not.toContain("2027.11.007");
    expect(sqlB3.sha256).not.toBe(sqlB4.sha256);
    expect(sqlB3.body).toContain(`esperado.csv SHA-256 ${fixture.shas["65-B3"]}`);
    expect(sqlB3.body).toContain("fase 65 · lote B3"); expect(sqlB4.body).toContain("fase 65 · lote B4");
    // el CSV de un lote no mezcla niveles
    for (const lot of ["65-B3", "65-B4"]) for (const row of rowsOf(lot)) expect(row.lote).toBe(lot.split("-")[1]);
  });
  it("un lote sin OT (A y B2 con esta fixture) no genera SQL: queda sin filas y se registra como verificado", () => {
    for (const lot of ["A", "B2"]) {
      expect(parseExpectedCsv(fixture.csvByLot[`65-${lot}`])).toHaveLength(0);
      expect(generateLotSql({ phase: "65", lot, rows: [], csvSha256: "0".repeat(64) })).toMatchObject({ empty: true, body: null, cots: [] });
    }
  });

  describe("opExpected marca de oficio los lotes sin filas y el cierre exige los demás aplicados y conciliados", () => {
    let dir: string; let journal: ReturnType<typeof loadJournal>;
    beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "ajuste-e19-")); journal = loadJournal(dir, { create: { environment: "local", installationId: "ajuste-local-e19", projectRef: "local", codeRevision: "t", manifestSha256: "m" } }); });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    const generate = () => {
      journal.antes = { sha256: "x", ots: 6 }; writeFileSync(path.join(dir, "antes.json"), JSON.stringify({ ...JSON.parse(JSON.stringify(SNAPSHOT)), fingerprints: {} }));
      return opExpected({ pkg: { rules: fixture.rules, extraction: { rows: EXTRACTION_ROWS } } as never, snapshot: JSON.parse(JSON.stringify(SNAPSHOT)), budgetSource: null, referenceDate: "2026-11-20", stateDir: dir, journal });
    };
    it("los lotes sin OT quedan «vacíos» y «sin filas» (sin aprobación ni SQL) y los que tienen OT quedan por aprobar; el esperado de cada lote trae su propio SHA", () => {
      const result = generate();
      for (const id of LOT_ORDER.filter((l) => /-(A|B2)$/.test(l))) {
        expect(journal.lots[id], id).toMatchObject({ empty: true, noRows: true }); expect(lotDone(journal.lots[id]), id).toBe(true);
        expect(result.lots[id], id).toMatchObject({ rows: 0, writes: 0, ots: 0 });
      }
      for (const id of ["65-B3", "65-B4", "70-B3", "70-B4"]) { expect(journal.lots[id]?.empty, id).toBeUndefined(); expect(lotDone(journal.lots[id]), id).toBe(false); expect(result.lots[id].rows, id).toBeGreaterThan(0); }
      expect(new Set(["65-B3", "65-B4", "70-B3", "70-B4"].map((id) => result.lots[id].sha256)).size).toBe(4);
      expect(result.levels).toEqual({ 3: 1, 4: 5 });
      expect(readFileSync(path.join(dir, "65-B3", "esperado.csv"), "utf8")).toBe(fixture.csvByLot["65-B3"]);
    });
    it("el cierre exige TODOS los lotes con escrituras aprobados con el esperado vigente, aplicados, conciliados y repetidos; lo vacío solo cuenta como verificado", async () => {
      generate();
      const db = { readSnapshot: async () => ({ ...JSON.parse(JSON.stringify(SNAPSHOT)), fingerprints: {} }) };
      const withWrites = LOT_ORDER.filter((id) => (journal.expected.lots[id].writes as number) > 0);
      expect(withWrites).toEqual(["65-B3", "65-B4", "70-B3", "70-B4", "75-B4", "80-B4"]);
      const lotCheck = async () => (await opClose({ db: db as never, pkg: { manifestCounts: {} } as never, stateDir: dir, journal, repoRoot: dir })).checks.find((c: { id: string }) => c.id === "lotes_no_vacios_aplicados_y_conciliados");
      let check = await lotCheck();
      expect(check.ok).toBe(false); for (const id of withWrites) expect(check.detail).toContain(id);
      // 75-B3 y 80-B3 traen la OT 007 pero ninguna escritura: son lotes «vacíos» que también hay que verificar (aprobar su esperado)
      for (const id of withWrites) journal.lots[id] = { approval: { csvSha256: journal.expected.lots[id].sha256 }, steps: { aprobado: {}, commit: {}, relectura_conciliada: {}, repeticion_sin_cambios: {} } };
      check = await lotCheck();
      expect(check.ok).toBe(false);                                                                  // 75-B3 y 80-B3 traen OT pero ninguna escritura: aún no se verificaron (aprobar)
      expect(check.detail).toContain("75-B3"); expect(check.detail).toContain("80-B3"); expect(check.detail).not.toContain("65-B4");
      for (const id of ["65-B3", "65-B4"]) journal.lots[id].steps.relectura_conciliada = undefined;
      check = await lotCheck(); expect(check.detail).toContain("65-B3 (relectura_conciliada)");
      for (const id of ["65-B3", "65-B4"]) journal.lots[id].steps.relectura_conciliada = {};
      journal.lots["70-B4"].approval = { csvSha256: "otro-esperado" };
      check = await lotCheck(); expect(check.detail).toContain("70-B4 (aprobacion)");              // aprobado con otro esperado que el vigente
      journal.lots["70-B4"].approval = { csvSha256: journal.expected.lots["70-B4"].sha256 };
      for (const id of LOT_ORDER.filter((l) => !withWrites.includes(l) && !journal.lots[l]?.noRows)) journal.lots[id] = { empty: true, approval: { csvSha256: journal.expected.lots[id].sha256 }, steps: {} };
      check = await lotCheck(); expect(check.detail).toBe("6 lotes aplicados y conciliados, 2 vacíos verificados y 8 sin filas");
      expect(check.ok).toBe(true);
    });
  });
});

describe("E-13 y E-14 · desactivación explícita de triggers (P-10 b): 65 suspende los avisos de OT y del socio; 70 suspende el guard de TC por cuota", () => {
  const disables = (sql: string) => [...sql.matchAll(/^ALTER TABLE public\.(\w+) DISABLE TRIGGER (\w+);/gm)].map((m) => `${m[1]}.${m[2]}`);
  const enables = (sql: string) => [...sql.matchAll(/^ALTER TABLE public\.(\w+) ENABLE TRIGGER (\w+);/gm)].map((m) => `${m[1]}.${m[2]}`);

  it("E-14 · el paso 65 declara y ejecuta DISABLE de tr_notify_work_order y trg_engagements_partner_approval_notify (además de tr_notify_engagement), y los restaura", () => {
    expect(PHASE_TRIGGERS["65"].disable).toEqual(expect.arrayContaining([["work_orders", "tr_notify_work_order"], ["engagements", "trg_engagements_partner_approval_notify"], ["engagements", "tr_notify_engagement"]]));
    for (const lot of ["65-B3", "65-B4"]) {
      expect(disables(body(lot)), lot).toEqual(expect.arrayContaining(["work_orders.tr_notify_work_order", "engagements.trg_engagements_partner_approval_notify", "engagements.tr_notify_engagement"]));
      expect(enables(body(lot)).sort(), lot).toEqual(disables(body(lot)).sort());                 // todo lo suspendido vuelve a su estado dentro del mismo cuerpo (misma transacción)
    }
  });
  it("E-14 · el resto de las fases NO suspende los avisos de OT ni del socio (solo el de cuota donde hay transiciones)", () => {
    for (const lot of ["70-B3", "70-B4", "75-B4", "80-B4"]) for (const name of ["tr_notify_work_order", "trg_engagements_partner_approval_notify", "tr_notify_engagement"]) expect(disables(body(lot)).join(","), `${lot} ${name}`).not.toContain(name);
  });
  it("E-13 · el paso 70 declara y ejecuta DISABLE de trg_wo_payment_installments_guard_exchange_rate (guard del TC por cuota) y del guard del plan, y los restaura; ninguna otra fase lo suspende", () => {
    expect(PHASE_TRIGGERS["70"].disable).toEqual(expect.arrayContaining([["wo_payment_installments", "trg_wo_payment_installments_guard_exchange_rate"], ["wo_payment_plan", "trg_wo_payment_plan_guard_exchange_rate"]]));
    for (const lot of ["70-B3", "70-B4"]) {
      expect(disables(body(lot)), lot).toEqual(expect.arrayContaining(["wo_payment_installments.trg_wo_payment_installments_guard_exchange_rate", "wo_payment_plan.trg_wo_payment_plan_guard_exchange_rate"]));
      expect(enables(body(lot)).sort(), lot).toEqual(disables(body(lot)).sort());
    }
    for (const lot of ["65-B3", "65-B4", "75-B4", "80-B4"]) expect(disables(body(lot)).join(","), lot).not.toContain("guard_exchange_rate");
    // y la compensación de lectura dentro del mismo lote (el guard desactivado no deja un TC inconsistente)
    expect(body("70-B4")).toContain("TC_FIJO"); expect(body("70-B4")).toContain("TC_VARIABLE");
  });
  it("E-13/E-14 · el guard de TC por cuota sigue ACTIVO (exigido en 'O') durante la cobranza, donde sí protege", () => {
    expect(PHASE_TRIGGERS["75"].keep).toEqual(expect.arrayContaining([["wo_payment_installments", "trg_wo_payment_installments_guard_exchange_rate"]]));
    expect(body("75-B4")).toContain("'trg_wo_payment_installments_guard_exchange_rate'");
  });
});

// ---------------------------------------------------------------------------------------------
// Review codex (iteración 4): el rename del journal se vuelve durable (fsync del directorio) antes de devolver
// ---------------------------------------------------------------------------------------------
describe("writeAtomic es durable: fsync del archivo, rename y fsync del directorio, en ese orden", () => {
  const fakeIo = (opts: { dirOpenCode?: string; dirFsyncCode?: string; renameFailures?: string[] } = {}) => {
    const calls: string[] = []; let fdCounter = 10; const fds = new Map<number, string>(); const renames = [...(opts.renameFailures ?? [])];
    const err = (code: string) => Object.assign(new Error(code), { code });
    const io = {
      mkdirSync: () => { calls.push("mkdir"); },
      openSync: (p: string, flag: string) => { const fd = fdCounter++; fds.set(fd, flag === "r" ? "dir" : "tmp"); calls.push(flag === "r" ? "open-dir" : "open-tmp"); if (flag === "r" && opts.dirOpenCode) throw err(opts.dirOpenCode); return fd; },
      writeSync: () => { calls.push("write"); return 0; },
      fsyncSync: (fd: number) => { calls.push(`fsync-${fds.get(fd)}`); if (fds.get(fd) === "dir" && opts.dirFsyncCode) throw err(opts.dirFsyncCode); },
      closeSync: (fd: number) => { calls.push(`close-${fds.get(fd)}`); },
      renameSync: () => { const code = renames.shift(); if (code) { calls.push(`rename-fallo-${code}`); throw err(code); } calls.push("rename"); },
      unlinkSync: () => { calls.push("unlink"); },
    };
    return { io, calls };
  };
  const file = path.join(tmpdir(), "ajuste-durable", "journal.json");

  it("orden: fsync del temporal → rename → fsync del directorio, y solo entonces devuelve", () => {
    const { io, calls } = fakeIo(); writeAtomic(file, "x", io as never);
    expect(calls.indexOf("fsync-tmp")).toBeLessThan(calls.indexOf("rename"));
    expect(calls.indexOf("rename")).toBeLessThan(calls.indexOf("open-dir"));
    expect(calls.indexOf("open-dir")).toBeLessThan(calls.indexOf("fsync-dir"));
    expect(calls.at(-1)).toBe("close-dir");
  });
  it("tras reintentos del rename (EPERM/EBUSY, p. ej. antivirus en Windows) también sincroniza el directorio, una sola vez", () => {
    const { io, calls } = fakeIo({ renameFailures: ["EPERM", "EBUSY"] }); writeAtomic(file, "x", io as never);
    expect(calls.filter((c) => c === "rename")).toHaveLength(1); expect(calls.filter((c) => c === "fsync-dir")).toHaveLength(1);
  });
  it("Windows/NTFS: si el sistema no deja abrir o sincronizar el directorio (EISDIR, EPERM, EACCES, EINVAL, ENOTSUP, EBADF) se ignora y el archivo ya quedó escrito", () => {
    for (const code of ["EISDIR", "EPERM", "EACCES", "EINVAL", "ENOTSUP", "EBADF"]) {
      expect(() => writeAtomic(file, "x", fakeIo({ dirOpenCode: code }).io as never), `abrir ${code}`).not.toThrow();
      expect(() => writeAtomic(file, "x", fakeIo({ dirFsyncCode: code }).io as never), `fsync ${code}`).not.toThrow();
    }
  });
  it("un fallo real al sincronizar el directorio (EIO, ENOSPC…) se PROPAGA: no se informa un journal durable que no lo es, y el descriptor se cierra", () => {
    const failing = fakeIo({ dirFsyncCode: "EIO" });
    expect(() => writeAtomic(file, "x", failing.io as never)).toThrow(/EIO/); expect(failing.calls.at(-1)).toBe("close-dir");
    expect(() => writeAtomic(file, "x", fakeIo({ dirOpenCode: "ENOSPC" }).io as never)).toThrow(/ENOSPC/);
  });
  it("un rename que falla con un error no transitorio borra el temporal y NO llega a sincronizar el directorio", () => {
    const { io, calls } = fakeIo({ renameFailures: ["EIO"] });
    expect(() => writeAtomic(file, "x", io as never)).toThrow(/EIO/); expect(calls).toContain("unlink"); expect(calls).not.toContain("open-dir");
  });
  it("con el sistema de archivos real escribe el contenido completo y no deja temporales", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ajuste-wa-")); try {
      const f = path.join(dir, "sub", "journal.json"); writeAtomic(f, "uno"); writeAtomic(f, "dos");
      expect(readFileSync(f, "utf8")).toBe("dos"); expect(readdirSync(path.dirname(f))).toEqual(["journal.json"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
