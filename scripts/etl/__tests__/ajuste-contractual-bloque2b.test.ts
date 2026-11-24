// Bloque 2b del ajuste contractual (decisiones.md E-19 a E-25; revisión independiente P-02, P-03, P-04, P-07, P-10, P-12, P-14):
//   · E-22 / P-03  guardas de código en los pasos 60 a 85 fuera de local (las mismas funciones del paso 00, con repositorios git reales) y «+sin-commit» que bloquea;
//   · E-21 / P-02  paso 60: L9 estricto (sin cambios permitidos) ANTES de tomar la preimagen;
//   · E-19 / P-01  orquestación con lotes por nivel y lotes sin filas;
//   · P-12         el preflight exige work_orders.tax_rate = 0,16 en las 71 OT;
//   · E-24 / P-04  documentación: los pasos 60 a 85 son del ajuste y asignaciones va después del 85.
// Todo con bash real, repositorios git de juguete y los dobles del arnés del ajuste: nada toca una base ni la red.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS, main } from "../ajuste-contractual.mjs";
import { LOT_ORDER, assertCodeRevision, codeRevision, opPreflight } from "../ajuste-contractual-ops.mjs";
import { PHASE_TRIGGERS } from "../ajuste-contractual-sql.mjs";
import { KNOWN_REFS } from "../fase1-db.mjs";
import { LOT_LETTERS, PHASES, REFS, hasBash, makeInstall, posix } from "./ajuste-runbook-harness";
import { SNAPSHOT, buildFixture } from "./fixtures/ajuste-contractual-fixture.mjs";

const RB = path.resolve(__dirname, "../runbook");
const read = (name: string) => readFileSync(path.join(RB, name), "utf8").replace(/\r\n/g, "\n");
const code = (name: string) => read(name).split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
const g = "git -c user.name=t -c user.email=t@t";
const sh = (cmd: string, cwd: string) => execFileSync("bash", ["-c", cmd], { cwd, stdio: "pipe" }).toString();
const bash = (script: string, env: Record<string, string> = {}) => {
  try { return { code: 0, out: execFileSync("bash", ["-c", `exec 2>&1; ${script}`], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] }).toString() }; }
  catch (error) { const e = error as { status?: number; stdout?: Buffer }; return { code: e.status ?? 1, out: String(e.stdout ?? "") }; }
};
const lib = posix(path.join(RB, "lib.sh"));
const STEPS = ["60-ajuste-preflight.sh", "65-ajuste-honorarios.sh", "70-ajuste-plan.sh", "75-ajuste-cobranza.sh", "80-ajuste-reprogramacion.sh", "85-ajuste-cierre.sh"];

// ---------------------------------------------------------------------------------------------
// E-22 · guardas de código (funciones reales de lib.sh con repositorios git de juguete)
// ---------------------------------------------------------------------------------------------
describe.skipIf(!hasBash)("E-22 · rb_ajuste_code_gate: fuera de local los pasos 60–85 exigen lo mismo que el paso 00", () => {
  // Remoto con main, development y feat/ETL iguales; el clon `a` está en feat/ETL y trae scripts/etl y supabase versionados.
  const makeRepo = () => {
    const t = mkdtempSync(path.join(os.tmpdir(), "ajuste-gate-"));
    sh(`git init -q --bare remote.git && git clone -q remote.git a 2>/dev/null && cd a && git checkout -q -b feat/ETL && mkdir -p scripts/etl supabase/migrations docs && echo 1 > scripts/etl/x.mjs && echo 1 > supabase/migrations/1.sql && echo 1 > docs/a.md && printf 'ignorado.json\\n' > .gitignore && git add . && ${g} commit -qm 1 && git push -q origin HEAD:main && git push -q origin HEAD:development && git push -q origin HEAD:feat/ETL`, t);
    return posix(path.join(t, "a"));
  };
  const gate = (repo: string, env = "test", extra = "") => bash(`source "${lib}"; cd "${repo}"; ENV_NAME=${env}; ${extra ? `${extra}; ` : ""}rb_ajuste_code_gate; echo GATE_OK`);

  it("pasa con la rama integrada, árbol limpio y HEAD == origin (Test y producción)", () => {
    const repo = makeRepo();
    for (const env of ["test", "production"]) { const r = gate(repo, env); expect(r.out, env).toContain("GATE_OK"); expect(r.out).toContain("código verificado para operar"); expect(r.out).toContain("Guardas de código del ajuste"); }
  });
  it("un archivo versionado modificado bloquea (árbol sin cambios)", () => {
    const repo = makeRepo(); sh("echo 2 >> scripts/etl/x.mjs", repo);
    const r = gate(repo); expect(r.code).not.toBe(0); expect(r.out).toMatch(/1 archivos versionados con cambios sin commit/); expect(r.out).toMatch(/guardas de código del ajuste con hallazgos/); expect(r.out).not.toContain("GATE_OK");
  });
  it("un commit sin subir bloquea (HEAD == origin tras un fetch real)", () => {
    const repo = makeRepo(); sh(`echo 2 >> scripts/etl/x.mjs && git add . && ${g} commit -qm 2`, repo);
    const r = gate(repo); expect(r.code).not.toBe(0); expect(r.out).toMatch(/HEAD [0-9a-f]{8} no coincide con origin\/feat\/ETL/);
  });
  it("un origin local viejo no hace pasar código desactualizado: el remoto avanzó y el gate hace fetch antes de comparar", () => {
    const repo = makeRepo(); const t = path.dirname(repo);
    sh(`git clone -q remote.git b 2>/dev/null && cd b && git checkout -q feat/ETL && echo 9 >> scripts/etl/x.mjs && ${g} commit -qam 2 && git push -q origin feat/ETL`, t);
    const r = gate(repo); expect(r.code).not.toBe(0); expect(r.out).toContain("origin/feat/ETL actualizado (git fetch)"); expect(r.out).toMatch(/no coincide con origin\/feat\/ETL/);
  });
  it("un archivo NUEVO sin versionar en scripts/etl o supabase bloquea (una migración o un helper que ninguna rama tiene); fuera de esas carpetas o ignorado, no", () => {
    const repo = makeRepo();
    sh("echo 1 > supabase/migrations/2.sql", repo); let r = gate(repo); expect(r.code).not.toBe(0); expect(r.out).toMatch(/1 archivos sin versionar en scripts\/etl o supabase\//);
    sh("rm supabase/migrations/2.sql && echo 1 > scripts/etl/nuevo.mjs", repo); r = gate(repo); expect(r.code).not.toBe(0); expect(r.out).toMatch(/archivos sin versionar/);
    sh("rm scripts/etl/nuevo.mjs && echo 1 > docs/nuevo.md && echo 1 > ignorado.json", repo); r = gate(repo); expect(r.out).toContain("GATE_OK");
  });
  it("la regla de rama es la del 00: feat/ETL en Test; en producción además la de referencia (main); cualquier otra, como feat/plan_pagos, se rechaza", () => {
    const repo = makeRepo();
    sh("git checkout -q -b feat/plan_pagos && git push -q origin HEAD:feat/plan_pagos", repo);
    for (const env of ["test", "production"]) { const r = gate(repo, env); expect(r.code, env).not.toBe(0); expect(r.out).toMatch(/rama actual: feat\/plan_pagos \(se esperaba feat\/ETL/); }
    sh("git fetch -q origin && git checkout -q -B main origin/main", repo);
    expect(gate(repo, "production").out).toContain("GATE_OK");           // en producción main es la referencia
    const test = gate(repo, "test"); expect(test.code).not.toBe(0); expect(test.out).toMatch(/se esperaba feat\/ETL\)/);   // en Test nunca
  });
  it("la excepción declarada (development) y un valor inválido se tratan como en el 00", () => {
    const repo = makeRepo();
    expect(gate(repo, "production", "export ETL_PRODUCTION_BASE_BRANCH=development").out).toMatch(/EXCEPCIÓN DECLARADA/);
    const bad = gate(repo, "production", "export ETL_PRODUCTION_BASE_BRANCH=staging"); expect(bad.code).not.toBe(0); expect(bad.out).toMatch(/debe ser main o development/);
  });
  it("en LOCAL no hace nada (el ensayo local sigue igual): ni en otra rama, ni con el árbol sucio, ni sin remoto", () => {
    const repo = makeRepo(); sh("git checkout -q -b feat/otra && echo 2 >> scripts/etl/x.mjs && echo 1 > scripts/etl/nuevo.mjs", repo);
    const r = gate(repo, "local"); expect(r.out).toBe("GATE_OK\n");
    const noGit = mkdtempSync(path.join(os.tmpdir(), "ajuste-nogit-")); expect(gate(noGit, "local").out).toBe("GATE_OK\n");
    const outside = gate(noGit, "test"); expect(outside.code).not.toBe(0); expect(outside.out).toMatch(/no es un repositorio git/);
  });
  it("el paso 00 usa LAS MISMAS funciones: rb_repo_guards para rama, árbol y origin, y rb_untracked_code_guard en producción (no hay una segunda copia)", () => {
    const pre = code("00-preflight.sh");
    expect(pre).toContain("rb_repo_guards;"); expect(pre).toContain("rb_untracked_code_guard;");
    expect(pre).not.toMatch(/git status --porcelain|git fetch -q origin "\$branch"|git ls-files --others --exclude-standard -- scripts.etl/);
    const gateFn = read("lib.sh").slice(read("lib.sh").indexOf("rb_ajuste_code_gate() {"));
    expect(gateFn.slice(0, gateFn.indexOf("\n}\n"))).toMatch(/rb_repo_guards[\s\S]*rb_untracked_code_guard/);
  });
});

describe("E-22 · cada paso 60–85 corre la guarda ANTES de preparar el destino y de pedir credenciales", () => {
  it("lib.sh: rb_init_ajuste = argumentos → guarda de código → destino (rb_setup_env) → banner; rb_init no cambia", () => {
    const l = read("lib.sh"); const line = l.split("\n").find((x) => x.startsWith("rb_init_ajuste() {")) ?? "";
    expect(line.indexOf("rb_parse_args")).toBeGreaterThan(-1);
    expect(line.indexOf("rb_parse_args")).toBeLessThan(line.indexOf("rb_ajuste_code_gate")); expect(line.indexOf("rb_ajuste_code_gate")).toBeLessThan(line.indexOf("rb_setup_env"));
    expect(l).toContain('rb_init() { rb_parse_args "$@"; rb_setup_env; rb_init_banner; }');
    expect(l).toContain('[[ "$ENV_NAME" == "local" ]] && return 0');
  });
  it("los seis pasos arrancan con rb_init_ajuste y ninguno con rb_init", () => {
    for (const step of STEPS) { expect(code(step), step).toContain('rb_init_ajuste "$@"'); expect(code(step), step).not.toMatch(/^rb_init "\$@"/m); }
  });
});

describe.skipIf(!hasBash)("E-22 · los seis pasos con los dobles: la guarda corre primero, un hallazgo detiene el paso sin tocar la consola, y en local se omite", () => {
  const withConfig = (inst: ReturnType<typeof makeInstall>, env: string, run: string) => inst.writeF3Config(env, run);
  it.each(STEPS)("%s: un hallazgo de la guarda (fuera de local) lo detiene ANTES de la consola, de las credenciales y de la ventana", (step) => {
    const inst = makeInstall(); inst.seed("test", "t1"); withConfig(inst, "test", "t1");
    const r = inst.run(step, { env: "test", run: "t1", vars: { FAKE_AJGATE_FAIL: "1" }, input: "" });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/guardas de código del ajuste con hallazgos/);
    expect(inst.keys()).toEqual([]);                                                              // ni snapshot, ni apply, ni fingerprint
    expect(r.out).not.toMatch(/Credenciales de Test|Escriba exactamente/);                           // no llegó a pedir credenciales ni la frase de ventana
    expect(inst.readLog("ajgate.log")).toContain("AJGATE test");
  }, 60_000);
  it("en local la guarda se omite (el comportamiento local no cambia) y el paso 60 sigue su camino", () => {
    const inst = makeInstall(); withConfig(inst, "local", "e1");
    const r = inst.run("60-ajuste-preflight.sh", { env: "local", run: "e1", vars: { FAKE_AJGATE_FAIL: "1" } });                    // FAKE_AJGATE_FAIL no importa en local
    expect(r.code, r.out).toBe(0); expect(inst.readLog("ajgate.log")).toContain("GATE_LOCAL_OMITIDA"); expect(inst.readLog("ajgate.log")).not.toContain("AJGATE test");
  }, 60_000);
  it("Test: la guarda corre y, si pasa, el 65 continúa hasta pedir la frase de ventana (la aprobación y el COMMIT siguen siendo de Marcelo)", () => {
    const inst = makeInstall(); inst.seed("test", "t1");
    const r = inst.run("65-ajuste-honorarios.sh", { env: "test", run: "t1", input: "" });
    expect(inst.readLog("ajgate.log")).toContain("AJGATE test"); expect(r.out).toContain(`VENTANA ${KNOWN_REFS.test}`); expect(r.code).not.toBe(0); expect(inst.keys()).toEqual([]);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
// E-22 · «+sin-commit» bloquea fuera de local
// ---------------------------------------------------------------------------------------------
describe("E-22 · codeRevision y assertCodeRevision: «+sin-commit» falla fuera de local y en local solo avisa", () => {
  const makeRepo = () => {
    const t = mkdtempSync(path.join(os.tmpdir(), "ajuste-rev-")); const repo = path.join(t, "a");
    sh(`git init -q . && mkdir -p scripts/etl supabase docs && echo 1 > scripts/etl/x.mjs && echo 1 > supabase/s.sql && echo 1 > docs/a.md && printf 'ignorado.json\\n' > .gitignore && git add . && ${g} commit -qm 1`, (mkdirSync(repo, { recursive: true }), repo));
    return repo;
  };
  it.skipIf(!hasBash)("limpio = solo HEAD; cambios en versionados o archivos nuevos en scripts/etl o supabase = «+sin-commit»; docs nuevos o ignorados no cuentan", () => {
    const repo = makeRepo(); const head = sh("git rev-parse HEAD", repo).trim();
    expect(codeRevision(repo)).toBe(head);
    sh("echo 1 > docs/nuevo.md && echo 1 > ignorado.json", repo); expect(codeRevision(repo)).toBe(head);
    sh("echo 2 >> scripts/etl/x.mjs", repo); expect(codeRevision(repo)).toBe(`${head}+sin-commit`);
    sh("git checkout -q -- scripts/etl/x.mjs && echo 1 > scripts/etl/nuevo.mjs", repo); expect(codeRevision(repo)).toBe(`${head}+sin-commit`);        // antes un archivo nuevo NO se marcaba
    sh("rm scripts/etl/nuevo.mjs && echo 1 > supabase/nueva.sql", repo); expect(codeRevision(repo)).toBe(`${head}+sin-commit`);
  });
  it("un directorio que no es un repositorio da «desconocida» sin ensuciar la salida con el error de git", () => {
    expect(codeRevision(mkdtempSync(path.join(os.tmpdir(), "ajuste-nogit-")))).toBe("desconocida");
  });
  it("fuera de local, «+sin-commit» y «desconocida» lanzan BLOQUEADO; limpio pasa; en local solo avisa y devuelve la revisión", () => {
    const clean = "a".repeat(40);
    for (const environment of ["test", "production"]) {
      expect(() => assertCodeRevision({ revision: `${clean}+sin-commit`, environment })).toThrow(/cambios sin commit.*solo se opera desde un commit subido/);
      expect(() => assertCodeRevision({ revision: `${clean}+sin-commit`, environment })).toThrowError(expect.objectContaining({ code: "BLOQUEADO" }));
      expect(() => assertCodeRevision({ revision: "desconocida", environment })).toThrow(/no se pudo leer la revisión/);
      expect(assertCodeRevision({ revision: clean, environment })).toBe(clean);
    }
    const warn = vi.fn();
    expect(assertCodeRevision({ revision: `${clean}+sin-commit`, environment: "local", warn })).toBe(`${clean}+sin-commit`);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/en local solo se avisa/));
    expect(assertCodeRevision({ revision: "desconocida", environment: "local", warn })).toBe("desconocida"); expect(warn).toHaveBeenCalledTimes(2);
    const quiet = vi.fn(); assertCodeRevision({ revision: clean, environment: "local", warn: quiet }); expect(quiet).not.toHaveBeenCalled();
  });

  describe("la consola lo aplica ANTES de crear el journal o de tocar la base", () => {
    let state: string; let errors: string[]; let spy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { state = mkdtempSync(path.join(os.tmpdir(), "ajuste-main-")); errors = []; spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.join(" ")); }); });
    afterEach(() => { spy.mockRestore(); rmSync(state, { recursive: true, force: true }); });
    const args = (env: string) => ["sql", "--lot", "65-B4", "--env", env, "--run-id", "t1", "--state-dir", state];
    for (const env of ["test", "production"]) {
      it(`${env}: «+sin-commit» → BLOQUEADO, sin journal ni candado`, async () => {
        await expect(main(args(env), { codeRevision: () => `${"b".repeat(40)}+sin-commit` })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringMatching(/cambios sin commit/) });
        expect(existsSync(path.join(state, "journal.json"))).toBe(false); expect(existsSync(path.join(state, "journal.lock"))).toBe(false);
      });
    }
    it("local: «+sin-commit» solo avisa (AVISO) y la consola sigue; el fallo que aparece es el de siempre (el lote no está aprobado), no el del código", async () => {
      await expect(main(args("local"), { codeRevision: () => `${"b".repeat(40)}+sin-commit` })).rejects.toMatchObject({ message: expect.stringMatching(/no tiene aprobación/) });
      expect(errors.join("\n")).toMatch(/AVISO — el código tiene cambios sin commit/);
    });
    // Review de bot (23/11): preflight y close guardaban el journal completo sin candado y el journal se leía ANTES del candado.
    it("el candado se toma ANTES de leer o crear el journal: con journal.lock presente se rechaza sin crear journal.json ni retirar el candado", async () => {
      writeFileSync(path.join(state, "journal.lock"), "apply pid 7 2026-11-23T00:00:00.000Z");
      await expect(main(args("local"), { codeRevision: () => "a".repeat(40) })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringMatching(/otro aplicador del ajuste está en curso/) });
      expect(existsSync(path.join(state, "journal.json"))).toBe(false);
      expect(readFileSync(path.join(state, "journal.lock"), "utf8")).toBe("apply pid 7 2026-11-23T00:00:00.000Z");
    });
    it("si la carga del journal falla (journal de otra instalación) el candado se libera, no queda un journal.lock colgado", async () => {
      await expect(main(args("local"), { codeRevision: () => "a".repeat(40) })).rejects.toBeTruthy();   // crea el journal de t1 (el lote no está aprobado) y libera
      expect(existsSync(path.join(state, "journal.json"))).toBe(true);
      const other = ["sql", "--lot", "65-B4", "--env", "local", "--run-id", "t2", "--state-dir", state];
      await expect(main(other, { codeRevision: () => "a".repeat(40) })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringMatching(/otra instalación/) });
      expect(existsSync(path.join(state, "journal.lock"))).toBe(false);
    });
    // preflight y close necesitan el paquete congelado (BASE de Contabilidad en bugs/, fuera de git): solo corren donde esos datos están en disco.
    it.skipIf(!existsSync(DEFAULTS.xlsx) || !existsSync(DEFAULTS.schedule))("preflight y close también respetan el candado: BLOQUEADO y el journal queda intacto", async () => {
      mkdirSync(state, { recursive: true });
      const journalFile = path.join(state, "journal.json");
      const seed = { version: 1, environment: "local", installationId: "ajuste-local-t1", projectRef: null, codeRevision: "a".repeat(40), manifestSha256: null, antes: null, expected: null, lots: {}, preflight: null, close: null };
      writeFileSync(journalFile, JSON.stringify(seed, null, 2)); const before = readFileSync(journalFile, "utf8");
      writeFileSync(path.join(state, "journal.lock"), "apply pid 7 2026-11-23T00:00:00.000Z");
      for (const command of ["preflight", "close"]) {   // cada una carga la BASE real (xlsx): lento
        await expect(main([command, "--env", "local", "--run-id", "t1", "--state-dir", state], { codeRevision: () => "a".repeat(40) })).rejects.toMatchObject({ code: "BLOQUEADO", message: expect.stringMatching(/otro aplicador del ajuste está en curso/) });
        expect(readFileSync(journalFile, "utf8")).toBe(before);
      }
    }, 180_000);
    it("el journal que se crea en local registra la revisión con «+sin-commit» (trazabilidad)", async () => {
      await expect(main(args("local"), { codeRevision: () => `${"c".repeat(40)}+sin-commit` })).rejects.toBeTruthy();
      expect(JSON.parse(readFileSync(path.join(state, "journal.json"), "utf8")).codeRevision).toBe(`${"c".repeat(40)}+sin-commit`);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// P-12 · el preflight verifica work_orders.tax_rate = 0,16 y el código versionado
// ---------------------------------------------------------------------------------------------
describe("P-12 · el preflight verifica work_orders.tax_rate = 0,16 en las 71 OT y que el código esté versionado", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), "ajuste-pf-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = buildFixture();
  const needed = [...new Set(Object.values(PHASE_TRIGGERS).flatMap((p) => [...p.disable, ...p.keep]).map(([t, n]) => `${t}|${n}`))].map((k) => ({ table: k.split("|")[0], name: k.split("|")[1], enabled: "O" }));
  const facts = { ownsTables: true, currentUser: "postgres", triggers: needed, technicalAdmins: 1, crons: { active: 0, total: 8 }, pendingEmails: 0, manager: { matches: 1, active: 1, withRole: 1 }, multiWorkOrderEngagements: 0, feeInstallmentsOtherTypes: 0 };
  const manifest = { sources: { base: { sha256: "a".repeat(64) }, usdSchedule: {} }, outputs: { extracto: { sha256: "b".repeat(64) } }, f3Snapshot: { name: "snap", executionDeadline: "2026-11-30" } };
  const run = async (mutate: (snap: Record<string, any>) => void = () => {}, environment = "local", factsExtra: Record<string, unknown> = {}) => {
    const snapshot = JSON.parse(JSON.stringify({ ...SNAPSHOT, fingerprints: {} })); mutate(snapshot);
    const journal = { lots: {}, preflight: null, manifestSha256: "m" } as any;
    const out = await opPreflight({ db: { readFacts: async () => ({ ...facts, ...factsExtra }) } as never, pkg: { rules: fixture.rules } as never, stateDir: dir, journal, manifest, repoRoot: dir, environment, snapshot, managerAlias: "cmunoz" });
    return { out, check: (id: string) => out.checks.find((c: { id: string }) => c.id === id) };
  };
  it("las 6 OT al 16 % pasan; una con otra tasa bloquea el preflight y nombra cuántas fallan", async () => {
    const ok = await run(); expect(ok.check("tasa_iva_16")).toMatchObject({ ok: true }); expect(ok.check("tasa_iva_16").detail).toContain("6 de 6 OT");
    const bad = await run((s) => { s.ots[2].workOrder.taxRate = "0.13"; s.ots[4].workOrder.taxRate = "0"; });
    expect(bad.check("tasa_iva_16")).toMatchObject({ ok: false }); expect(bad.check("tasa_iva_16").detail).toContain("4 de 6 OT"); expect(bad.out.ok).toBe(false);
    expect((await run((s) => { s.ots[0].workOrder.taxRate = "0.1600"; })).check("tasa_iva_16").ok).toBe(true);     // 0,1600 y 0,16 son el mismo número
  });
  it("E-51 (review greptile): fuera de local el correo pending de asignaciones NO bloquea el preflight; en local, otro tipo de correo o un «sending» sí", async () => {
    const mail = (pending: number, staffing: number) => ({ pendingEmails: pending, staffingPendingEmails: staffing });
    expect((await run(() => {}, "test", mail(0, 0))).check("sin_correos_en_curso")).toMatchObject({ ok: true });
    const tolerated = await run(() => {}, "test", mail(1, 1)); expect(tolerated.check("sin_correos_en_curso")).toMatchObject({ ok: true }); expect(tolerated.check("sin_correos_en_curso").detail).toContain("tolerado");
    expect((await run(() => {}, "production", mail(3, 3))).check("sin_correos_en_curso").ok).toBe(true);                       // varios avisos de asignaciones
    expect((await run(() => {}, "local", mail(1, 1))).check("sin_correos_en_curso")).toMatchObject({ ok: false });             // local: nada se tolera
    expect((await run(() => {}, "test", mail(2, 1))).check("sin_correos_en_curso")).toMatchObject({ ok: false });              // además hay otro correo (otro tipo o «sending»)
    expect((await run(() => {}, "test", mail(1, 0))).check("sin_correos_en_curso")).toMatchObject({ ok: false });              // uno pendiente que NO es de asignaciones
  });
  it("código versionado: en local no bloquea; fuera de local, una carpeta sin git (revisión desconocida) sí", async () => {
    expect((await run(() => {}, "local")).check("codigo_versionado").ok).toBe(true);
    const test = await run(() => {}, "test"); expect(test.check("codigo_versionado")).toMatchObject({ ok: false }); expect(test.out.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// E-21 · paso 60: L9 estricto antes de la preimagen
// ---------------------------------------------------------------------------------------------
describe.skipIf(!hasBash)("E-21 · el paso 60 compara L9 contra la línea base SIN cambios permitidos antes de tomar la preimagen", () => {
  const baseline = (inst: ReturnType<typeof makeInstall>) => { const file = path.join(inst.root, "baseline.json"); writeFileSync(file, JSON.stringify({ environment: "local", marker: "legacy" })); return posix(file); };
  const prepare = (env = "local", run = "e1") => { const inst = makeInstall(); inst.writeF3Config(env, run); return inst; };

  it("local con línea base: fingerprint y fingerprint-diff --strict ANTES de snapshot, preflight y expected; la huella del destino es la de F3", () => {
    const inst = prepare(); const base = baseline(inst);
    const r = inst.run("60-ajuste-preflight.sh", { vars: { ETL_BASELINE_FINGERPRINT: base } });
    expect(r.code, r.out).toBe(0);
    expect(inst.keys()).toEqual(["fase3 fingerprint", "fingerprint-diff", "snapshot", "preflight", "expected"]);
    const diff = inst.calls()[1];
    expect(diff.args).toContain("--strict"); expect(diff.args).not.toContain("--allow-drift"); expect(diff.args[diff.args.indexOf("--a") + 1]).toMatch(/baseline\.json$/);   // E-51: en local, sin deriva tolerada expect(diff.args[diff.args.indexOf("--b") + 1]).toMatch(/fase3-f3-local-e1\.fingerprint\.json$/);
    expect(r.out).toContain("el destino es idéntico a la línea base legacy (no cambió desde la carga)");
  }, 120_000);
  it("si el destino cambió desde la carga (exit 2) el paso se DETIENE con un mensaje claro y NO toma la preimagen ni nada más", () => {
    const inst = prepare(); const base = baseline(inst);
    const r = inst.run("60-ajuste-preflight.sh", { vars: { ETL_BASELINE_FINGERPRINT: base }, behavior: { strictDiffCode: 2 } });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/el destino CAMBIÓ desde la carga/); expect(r.out).toMatch(/no se toma la preimagen/);
    expect(inst.keys()).toEqual(["fase3 fingerprint", "fingerprint-diff"]);
    expect(existsSync(path.join(inst.ajusteOf("local", "e1"), "antes.json"))).toBe(false);
  }, 60_000);
  it("una línea base incompatible (exit 4) también detiene el paso: no se compara ni se omite", () => {
    const inst = prepare(); const base = baseline(inst);
    const r = inst.run("60-ajuste-preflight.sh", { vars: { ETL_BASELINE_FINGERPRINT: base }, behavior: { strictDiffCode: 4 } });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/línea base legacy INCOMPATIBLE/); expect(inst.keys()).toEqual(["fase3 fingerprint", "fingerprint-diff"]);
  }, 60_000);
  it("fuera de local la línea base es OBLIGATORIA: sin ETL_BASELINE_FINGERPRINT o con un archivo inexistente el paso no avanza", () => {
    const none = prepare("test", "t1");
    const a = none.run("60-ajuste-preflight.sh", { env: "test", run: "t1" });
    expect(a.code).not.toBe(0); expect(a.out).toMatch(/ETL_BASELINE_FINGERPRINT es obligatoria fuera de local/); expect(none.keys()).toEqual([]);
    const missing = prepare("test", "t1");
    const b = missing.run("60-ajuste-preflight.sh", { env: "test", run: "t1", vars: { ETL_BASELINE_FINGERPRINT: posix(path.join(missing.root, "no-existe.json")) } });
    expect(b.code).not.toBe(0); expect(b.out).toMatch(/falta la línea base legacy/); expect(missing.keys()).toEqual([]);
  }, 120_000);
  it("Test con línea base: la misma comparación estricta con la huella del destino y después la preimagen", () => {
    const inst = prepare("test", "t1"); const base = baseline(inst);
    const r = inst.run("60-ajuste-preflight.sh", { env: "test", run: "t1", vars: { ETL_BASELINE_FINGERPRINT: base } });
    expect(r.code, r.out).toBe(0); expect(inst.keys()).toEqual(["fase3 fingerprint", "fingerprint-diff", "snapshot", "preflight", "expected"]);
    expect(inst.calls().find((c) => c.cmd === "fingerprint-diff")!.args).toEqual(expect.arrayContaining(["--strict", "--allow-drift"]));   // E-51: Test y producción toleran la deriva posterior a la carga
    expect(r.out).toMatch(/Confirmaciones humanas del ajuste[\s\S]*Frontend con plazo en días calendario \(Bloque 1\) desplegado en test/);
  }, 120_000);
  it("fuera de local la huella (solo lectura) lleva ETL_F3_WINDOW_CONFIRMED=<ref> solo para esa orden: sin ella la consola de F3 rechazaría el paso 60 y el 85 en Test", () => {
    const inst = prepare("test", "t1"); const base = baseline(inst);
    const r = inst.run("60-ajuste-preflight.sh", { env: "test", run: "t1", vars: { ETL_BASELINE_FINGERPRINT: base } });
    expect(r.code, r.out).toBe(0);
    expect(inst.calls().find((c) => c.cmd === "fase3 fingerprint")!.window).toBe(REFS.test);
    expect(inst.calls().filter((c) => !c.cmd.startsWith("fase3")).every((c) => c.window === null)).toBe(true);        // la consola del ajuste NO recibe la ventana de escritura
    const closing = prepare("test", "t2"); closing.seed("test", "t2");
    const contractualRef = path.join(closing.root, "contractual-aprobada.json"); writeFileSync(contractualRef, JSON.stringify({ environment: "local", marker: "contractual-fixture" }));   // E-33: referencia DE PRUEBA (fixture), obligatoria en Test
    const c = closing.run("85-ajuste-cierre.sh", { env: "test", run: "t2", vars: { ETL_BASELINE_FINGERPRINT: baseline(closing), ETL_AJUSTE_CONTRACTUAL_BASELINE: posix(contractualRef) } });
    expect(c.code, c.out).toBe(0); expect(closing.calls().find((x) => x.cmd === "fase3 fingerprint")!.window).toBe(REFS.test);
  }, 120_000);
  it("si la preimagen ya existe, L9 no se repite (después de los lotes la huella cambia por diseño): solo preflight y expected", () => {
    const inst = prepare(); const base = baseline(inst); inst.seed("local", "e1");
    const r = inst.run("60-ajuste-preflight.sh", { vars: { ETL_BASELINE_FINGERPRINT: base } });
    expect(r.code, r.out).toBe(0); expect(inst.keys()).toEqual(["preflight", "expected"]); expect(r.out).toContain("L9 se comprobó al tomar la preimagen");
  }, 60_000);
  it("local sin línea base: avisa que L9 no se comparó y sigue (fuera de local sería un bloqueo)", () => {
    const inst = prepare(); const r = inst.run("60-ajuste-preflight.sh");
    expect(r.code, r.out).toBe(0); expect(r.out).toMatch(/L9 NO SE COMPARÓ/); expect(inst.keys()).toEqual(["snapshot", "preflight", "expected"]);
  }, 60_000);
  it("--dry-run muestra la comparación y no llama a ninguna consola", () => {
    const inst = prepare(); const base = baseline(inst);
    const r = inst.run("60-ajuste-preflight.sh", { args: ["--dry-run"], vars: { ETL_BASELINE_FINGERPRINT: base } });
    expect(r.code, r.out).toBe(0); expect(r.out).toContain("DRY-RUN fase3 fingerprint + ajuste fingerprint-diff --strict"); expect(inst.keys()).toEqual([]);
  }, 60_000);
  it("el paso 85 sigue comparando con las 71 OT declaradas (sin --strict), con la misma función", () => {
    const inst = prepare(); const base = baseline(inst); inst.seed("local", "e1");
    const r = inst.run("85-ajuste-cierre.sh", { vars: { ETL_BASELINE_FINGERPRINT: base } });
    expect(r.code, r.out).toBe(0);
    const diff = inst.calls().find((c) => c.cmd === "fingerprint-diff")!; expect(diff.args).not.toContain("--strict");
    expect(r.out).toContain("solo difiere de la legacy en las 71 OT declaradas");
  }, 60_000);
  it("estático: 60 usa fingerprint-diff --strict a través de rb_ajuste_l9_diff y 85 la misma función en modo declared; la lógica de códigos de salida vive en lib.sh", () => {
    const l = read("lib.sh");
    expect(code("60-ajuste-preflight.sh")).toContain('rb_ajuste_l9_diff "$FP_LEGACY" "$FP_NOW" strict');
    expect(code("85-ajuste-cierre.sh")).toContain('rb_ajuste_l9_diff "$FP_LEGACY" "$FP_NOW" declared');
    expect(l).toMatch(/\[\[ "\$mode" == "strict" \]\] && flag="--strict"/); expect(l).toMatch(/4\) rb_die "L9: línea base legacy INCOMPATIBLE/);
    const sixty = code("60-ajuste-preflight.sh");
    expect(sixty.indexOf("rb_ajuste_l9_diff")).toBeLessThan(sixty.indexOf("rb_ajuste_mut snapshot"));        // L9 antes de la preimagen
    expect(sixty.indexOf("rb_etl 3 fingerprint")).toBeLessThan(sixty.indexOf("rb_ajuste_l9_diff"));
  });
});

// ---------------------------------------------------------------------------------------------
// E-19 · orquestación con lotes por nivel y lotes sin filas
// ---------------------------------------------------------------------------------------------
describe.skipIf(!hasBash)("E-19 · lotes por nivel en el runbook: A (vacío con la base real) no se aplica y B2, B3 y B4 se aplican en orden creciente", () => {
  const lotSteps = (lot: string) => [`accept:${lot}`, `sql:${lot}`, `apply:rollback:${lot}`, `apply:commit:${lot}`, `apply:repeat:${lot}`];
  const noRowsA = PHASES.map((p) => `${p}-A`);
  it("el 60 resume los 16 lotes y dice «sin filas» donde no hay OT de ese nivel", () => {
    const inst = makeInstall(); inst.writeF3Config("local", "e1");
    const r = inst.run("60-ajuste-preflight.sh", { behavior: { noRowsLots: noRowsA } });
    expect(r.code, r.out).toBe(0);
    for (const lot of noRowsA) expect(r.out).toMatch(new RegExp(`${lot}: sin filas \\(ninguna OT de ese nivel: no se aplica\\) · sha256 [0-9a-f]{12}`));
    for (const phase of PHASES) for (const letter of LOT_LETTERS.slice(1)) expect(r.out).toMatch(new RegExp(`${phase}-${letter}: 1 OT, 1 filas, 1 escrituras`));
    expect(inst.journal("local", "e1").lots["65-A"]).toMatchObject({ empty: true, noRows: true });
  }, 60_000);
  it("el 65 con el lote A sin filas: lo omite sin pedir aprobación ni llamar a la consola y aplica B2, B3 y B4 en orden", () => {
    const inst = makeInstall(); inst.seed("local", "e1", { noRowsLots: noRowsA });
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("lote 65-A sin filas (ninguna OT de ese nivel): no se aplica");
    expect(inst.keys()).toEqual(["B2", "B3", "B4"].flatMap((l) => lotSteps(`65-${l}`)));
    expect(inst.keys().some((k) => k.endsWith("65-A"))).toBe(false);
    const again = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] }); expect(again.code, again.out).toBe(0);
  }, 240_000);
  it("el orden es estrictamente creciente: B3 no se ensaya hasta cerrar B2, ni B4 hasta cerrar B3", () => {
    const inst = makeInstall(); inst.seed("local", "e1", { noRowsLots: noRowsA });
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "B3"] });
    expect(r.code).not.toBe(0); expect(inst.keys().some((k) => k.startsWith("apply:commit"))).toBe(false);          // 65-B2 sin cerrar: la consola rechaza
    const b4 = makeInstall(); b4.seed("local", "e1", { noRowsLots: noRowsA });
    expect(b4.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "B4"] }).code).not.toBe(0);
  }, 120_000);
  it("un lote con OT pero sin escrituras (p. ej. 75-B3) es «vacío»: se aprueba su esperado y queda verificado, sin SQL", () => {
    const inst = makeInstall(); inst.seed("local", "e1", { noRowsLots: noRowsA, emptyLots: ["65-B3"] });
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(r.code, r.out).toBe(0);
    expect(inst.keys()).toEqual([...lotSteps("65-B2"), "accept:65-B3", ...lotSteps("65-B4")]); expect(r.out).toContain("lote 65-B3 vacío: verificado");
  }, 240_000);
  it("--lot A sobre un lote sin filas no emite ninguna orden; --lot B (el nombre anterior) se rechaza", () => {
    const inst = makeInstall(); inst.seed("local", "e1", { noRowsLots: noRowsA });
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "A"] });
    expect(r.code, r.out).toBe(0); expect(inst.keys()).toEqual([]);
    const old = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "B"] }); expect(old.code).not.toBe(0); expect(old.out).toMatch(/--lot debe ser A, B2, B3, B4 o all/);
  }, 60_000);
  it("las cuatro fases completas con A sin filas: 12 COMMIT, en orden por fase y por nivel", () => {
    const inst = makeInstall(); inst.seed("local", "e1", { noRowsLots: noRowsA });
    for (const name of ["65-ajuste-honorarios.sh", "70-ajuste-plan.sh", "75-ajuste-cobranza.sh", "80-ajuste-reprogramacion.sh"]) { const r = inst.run(name, { args: ["--yes-local"] }); expect(r.code, `${name}: ${r.out}`).toBe(0); }
    expect(inst.keys().filter((k) => k.startsWith("apply:commit:"))).toEqual(PHASES.flatMap((p) => ["B2", "B3", "B4"].map((l) => `apply:commit:${p}-${l}`)));
    expect(LOT_ORDER).toHaveLength(16);
  }, 600_000);
  it("el cierre 85 pide TODOS los lotes con escrituras aplicados y conciliados (lo declara su cabecera y la consola lo verifica en T5)", () => {
    expect(read("85-ajuste-cierre.sh")).toMatch(/TODOS los lotes no vacíos aplicados y conciliados/);
  });
});

// ---------------------------------------------------------------------------------------------
// E-24 / P-04 · documentación del orden y la numeración
// ---------------------------------------------------------------------------------------------
describe("E-24 · el README reserva los pasos 60 a 85 al ajuste y manda la consola de asignaciones DESPUÉS del 85", () => {
  const readme = readFileSync(path.join(RB, "README.md"), "utf8").replace(/\r\n/g, "\n");
  it("dice que 60 a 85 son del ajuste contractual y que asignaciones usa otro número y corre después del 85 (el 65 cambia el gerente de la 098)", () => {
    expect(readme).toMatch(/60 a 85 est.n reservados al ajuste contractual/);
    expect(readme).toMatch(/asignaciones iniciales[\s\S]{0,400}otro número[\s\S]{0,300}DESPUÉS del 85/);
    expect(readme).toMatch(/gerente de la 098/); expect(readme).toMatch(/stateHash|congela el gerente/);
  });
  it("documenta los lotes por nivel (A, B2, B3, B4), el L9 estricto del paso 60 y las guardas de código fuera de local", () => {
    expect(readme).toMatch(/65-A[\s\S]*65-B2[\s\S]*65-B3[\s\S]*65-B4/); expect(readme).toMatch(/niveles? 0 y 1/);
    expect(readme).toMatch(/fingerprint-diff --strict/); expect(readme).toMatch(/E-21/); expect(readme).toMatch(/E-22/); expect(readme).toMatch(/\+sin-commit/);
  });
});

// ---------------------------------------------------------------------------------------------
// P-10 (c) · run-rls-tests.sh: que falte node FALLA, no se salta en silencio
// ---------------------------------------------------------------------------------------------
describe("P-10 (c) · supabase/tests/local/run-rls-tests.sh falla si no hay node, npx o dependencias, y no acepta que la prueba de concurrencia se omita", () => {
  const script = readFileSync(path.resolve(__dirname, "../../../supabase/tests/local/run-rls-tests.sh"), "utf8").replace(/\r\n/g, "\n");
  const lines = script.split("\n");
  const guards = lines.filter((l) => /^(command -v (node|npx) |\[\[ -d "\$\{REPO_ROOT\}\/node_modules" \]\])/.test(l));
  it("las tres comprobaciones existen, terminan en exit 1 y ya no hay un «if … fi» que las salte", () => {
    expect(guards).toHaveLength(3);
    for (const line of guards) { expect(line).toMatch(/echo "FAIL: /); expect(line).toMatch(/exit 1; \}$/); expect(line).toContain("ya no se omiten en silencio"); }
    expect(script).not.toMatch(/if command -v npx[^\n]*node_modules[^\n]*; then/);                       // la forma anterior: sin node se saltaba todo
    expect(script).toContain("ajuste-contractual-db.test.ts");
    expect(script).toMatch(/grep -Eq 'Tests \+\[0-9\]\+ passed'/); expect(script).toMatch(/Tests \.\*skipped/);   // vitest «omitida» tampoco cuenta
  });
  it.skipIf(!hasBash)("sin node en el PATH la comprobación termina con exit 1 y el mensaje FAIL; con un node real y sin node_modules, también", () => {
    const nodeGuard = guards.find((l) => l.startsWith("command -v node"))!;
    const noNode = bash(`PATH=/nonexistent; REPO_ROOT=/tmp; ${nodeGuard}; echo SIGUE`);
    expect(noNode.code).toBe(1); expect(noNode.out).toMatch(/FAIL: falta node en el PATH/); expect(noNode.out).not.toContain("SIGUE");
    const modGuard = guards.find((l) => l.startsWith("[[ -d"))!;
    const noModules = bash(`REPO_ROOT=/directorio-que-no-existe; ${modGuard}; echo SIGUE`);
    expect(noModules.code).toBe(1); expect(noModules.out).toMatch(/FAIL: falta .*node_modules/); expect(noModules.out).not.toContain("SIGUE");
  });
});
