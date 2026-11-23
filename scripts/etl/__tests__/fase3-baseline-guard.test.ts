import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compareFingerprintFiles } from "../fase3.mjs";
import { buildFingerprint } from "../fase3-fingerprint.mjs";
import { hasBash as hasGitBash, makeInstall, posix } from "./ajuste-runbook-harness";

// Revisión independiente (12/11/2026): `compare-fingerprints` (la comparación L9 del paso 50) termina con 0 si son idénticas, 2 si difieren y 4 si el baseline es
// incompatible (otro snapshot o sin snapshot declarado). Nunca se compara contra el baseline equivocado ni se omite en silencio.
const rows = (extra: unknown[] = []) => ({
  clients: [["c1", "h1"]], contacts: [["c1:general", "h2"]], staff: [["s1", "h3"]], engagements: [["2026.11.001", "h4"], ...extra], administrative: [["2027.10.001", "h5"]], periods: [], lines: [],
  hoursByStaff: [["s1", "h6"]], emailQueue: [["engagement.created|failed|ETL_F3_NO_DELIVERY", "h7"]],
});

// Ejecuta el script real con una biblioteca de ensayo: las lecturas SQL y la generación de la
// huella se sustituyen por fixtures. La comparación usa la CLI real y nunca conecta a una base.
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const hasBash = spawnSync(bash, ["-c", "true"], { stdio: "ignore" }).status === 0;

describe.skipIf(!hasBash)("L9: guardas del script Bash en un entorno aislado", () => {
  let dir: string;
  const source = { snapshot: "TimeControlDB_20261106_1600", manifestSha256: "m" };
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "l9-script-"));
    mkdirSync(path.join(dir, "scripts/etl/runbook"), { recursive: true });
    mkdirSync(path.join(dir, "state/f3"), { recursive: true });
    writeFileSync(path.join(dir, "scripts/etl/runbook/50-reconcile.sh"), readFileSync(path.resolve(__dirname, "../runbook/50-reconcile.sh")));
    writeFileSync(path.join(dir, "scripts/etl/fase3.mjs"), `import { main } from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, "../fase3.mjs")).href)}; process.exitCode = await main();\n`);
    writeFileSync(path.join(dir, "config.json"), "{}");
    writeFileSync(path.join(dir, "current.json"), JSON.stringify(fingerprint(source)));
    writeFileSync(path.join(dir, "scripts/etl/runbook/lib.sh"), `set -euo pipefail
REPO_ROOT="$(pwd)"
STATE_BASE_POSIX="$REPO_ROOT/state"
ENV_NAME=local
RUN_ID=smoke
RB_EXTRA_ARGS=("$@")
rb_init() { :; }
rb_confirm_window() { :; }
rb_config_path() { printf '%s/config.json' "$REPO_ROOT"; }
rb_die() { echo "FATAL: $*" >&2; exit 1; }
rb_info() { echo "$*" >&2; }
rb_pass() { echo "PASS: $*" >&2; }
rb_warn() { echo "AVISO: $*" >&2; }
rb_win_path() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else printf '%s' "$1"; fi; }
rb_etl() { echo "$*" >> calls.txt; if [[ "$2" == fingerprint ]]; then cp current.json "$STATE_BASE_POSIX/f3/fase3-f3-local-smoke.fingerprint.json"; fi; }
rb_counts() { :; }
rb_psql() { :; }
`);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const run = (args: string[] = [], baseline?: string) => {
    const env = { ...process.env };
    delete env.ETL_BASELINE_FINGERPRINT;
    if (baseline !== undefined) env.ETL_BASELINE_FINGERPRINT = baseline;
    return spawnSync(bash, ["scripts/etl/runbook/50-reconcile.sh", "--skip-second-pass", ...args], { cwd: dir, env, encoding: "utf8", timeout: 20000 });
  };
  it("rechaza registrar sin ruta explícita antes de conciliar", () => {
    const result = run(["--record-fingerprint-baseline"]);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("exige una ruta explícita");
    expect(existsSync(path.join(dir, "calls.txt"))).toBe(false);
  });
  it("rechaza un destino existente sin alterar su contenido ni conciliar", () => {
    writeFileSync(path.join(dir, "baseline.json"), "conservar exactamente");
    const result = run(["--record-fingerprint-baseline"], "baseline.json");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("destino ya existe");
    expect(readFileSync(path.join(dir, "baseline.json"), "utf8")).toBe("conservar exactamente");
    expect(existsSync(path.join(dir, "calls.txt"))).toBe(false);
  });
  it.each([null, { snapshot: "TimeControlDB_20261023_1200", manifestSha256: "m" }])("detiene el script ante un baseline incompatible: %j", (oldSource) => {
    const previous = JSON.stringify(fingerprint(oldSource));
    writeFileSync(path.join(dir, "baseline.json"), previous);
    const result = run([], "baseline.json");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("baseline INCOMPATIBLE");
    expect(readFileSync(path.join(dir, "baseline.json"), "utf8")).toBe(previous);
    expect(readFileSync(path.join(dir, "calls.txt"), "utf8")).toContain("3 reconcile-legacy");
  });
  it("informa que L9 queda pendiente cuando falta el baseline local", () => {
    const result = run([], "nuevo.json");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("L9 NO SE COMPARÓ");
    expect(existsSync(path.join(dir, "nuevo.json"))).toBe(false);
  });
  it("compara normalmente un baseline compatible e idéntico", () => {
    writeFileSync(path.join(dir, "baseline.json"), JSON.stringify(fingerprint(source)));
    const result = run([], "baseline.json");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("L9: huella idéntica al baseline");
  });
});
const fingerprint = (source: { snapshot: string; manifestSha256: string } | null, extra: unknown[] = []) => buildFingerprint({ environment: "local", projectRef: "local", installationId: "f3-x", snapshot: rows(extra), source, generatedAt: "2026-11-12T00:00:00.000Z" });

describe("L9: compare-fingerprints protege contra un baseline incompatible", () => {
  let dir: string;
  const write = (name: string, value: unknown) => { const file = path.join(dir, name); writeFileSync(file, JSON.stringify(value), "utf8"); return file; };
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), "l9-")); vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

  const v3 = { snapshot: "TimeControlDB_20261106_1600", manifestSha256: "m" };
  it("0 si las huellas son del mismo snapshot e idénticas", () => {
    expect(compareFingerprintFiles({ a: write("a.json", fingerprint(v3)), b: write("b.json", fingerprint(v3)) })).toBe(0);
  });
  it("2 si son del mismo snapshot y difieren", () => {
    expect(compareFingerprintFiles({ a: write("a.json", fingerprint(v3)), b: write("b.json", fingerprint(v3, [["2026.11.002", "h8"]])) })).toBe(2);
  });
  it("4 y un mensaje claro si el baseline no declara su snapshot (huella del ensayo v2)", () => {
    const code = compareFingerprintFiles({ a: write("a.json", fingerprint(null)), b: write("b.json", fingerprint(v3)) });
    expect(code).toBe(4);
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).toMatch(/BASELINE_INCOMPATIBLE.*no declara el snapshot/);
  });
  it("4 si el baseline es de otro snapshot, aunque el contenido sea idéntico", () => {
    const code = compareFingerprintFiles({ a: write("a.json", fingerprint({ snapshot: "TimeControlDB_20261023_1200", manifestSha256: "m" })), b: write("b.json", fingerprint(v3)) });
    expect(code).toBe(4);
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).toMatch(/snapshots distintos/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Ajuste contractual (plan_v2.md §9 T8): el paso 50 no se repite sobre una instalación ajustada y la línea base LEGACY nunca se sobrescribe.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
describe.skipIf(!hasBash)("ajuste contractual: guarda del paso 50 (mismo entorno aislado que L9)", () => {
  let dir: string;
  const source = { snapshot: "TimeControlDB_20261106_1600", manifestSha256: "m" };
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "l9-ajuste-"));
    mkdirSync(path.join(dir, "scripts/etl/runbook"), { recursive: true });
    mkdirSync(path.join(dir, "state/f3"), { recursive: true });
    writeFileSync(path.join(dir, "scripts/etl/runbook/50-reconcile.sh"), readFileSync(path.resolve(__dirname, "../runbook/50-reconcile.sh")));
    writeFileSync(path.join(dir, "scripts/etl/fase3.mjs"), `import { main } from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, "../fase3.mjs")).href)}; process.exitCode = await main();\n`);
    writeFileSync(path.join(dir, "config.json"), "{}");
    writeFileSync(path.join(dir, "current.json"), JSON.stringify(fingerprint(source)));
    writeFileSync(path.join(dir, "scripts/etl/runbook/lib.sh"), `set -euo pipefail
REPO_ROOT="$(pwd)"
STATE_BASE_POSIX="$REPO_ROOT/state"
ENV_NAME=local
RUN_ID=smoke
RB_EXTRA_ARGS=("$@")
rb_init() { :; }
rb_confirm_window() { :; }
rb_config_path() { printf '%s/config.json' "$REPO_ROOT"; }
rb_die() { echo "FATAL: $*" >&2; exit 1; }
rb_info() { echo "$*" >&2; }
rb_pass() { echo "PASS: $*" >&2; }
rb_warn() { echo "AVISO: $*" >&2; }
rb_win_path() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else printf '%s' "$1"; fi; }
rb_etl() { echo "$*" >> calls.txt; if [[ "$2" == fingerprint ]]; then cp current.json "$STATE_BASE_POSIX/f3/fase3-f3-local-smoke.fingerprint.json"; fi; }
rb_counts() { :; }
rb_psql() { :; }
`);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const writeJournal = (journal: unknown) => {
    mkdirSync(path.join(dir, "state/ajuste"), { recursive: true });
    writeFileSync(path.join(dir, "state/ajuste/journal.json"), typeof journal === "string" ? journal : JSON.stringify(journal));
  };
  const run = (args: string[] = [], baseline?: string) => {
    const env = { ...process.env };
    delete env.ETL_BASELINE_FINGERPRINT;
    if (baseline !== undefined) env.ETL_BASELINE_FINGERPRINT = baseline;
    return spawnSync(bash, ["scripts/etl/runbook/50-reconcile.sh", ...args], { cwd: dir, env, encoding: "utf8", timeout: 30000 });
  };
  const calls = () => (existsSync(path.join(dir, "calls.txt")) ? readFileSync(path.join(dir, "calls.txt"), "utf8") : "");
  const committed = { lots: { "65-A": { steps: { aprobado: {}, commit: { at: "2026-11-21" } } } } };
  const unresolved = { lots: { "65-A": { steps: { aprobado: {}, rollback_conciliado: {} }, commitIntent: { at: "2026-11-21" } } } };

  it.each([["con la segunda pasada", []], ["con --skip-second-pass (L9)", ["--skip-second-pass"]]])("una instalación ya ajustada (algún lote con COMMIT) detiene el paso 50 antes de conciliar: %s", (_label, args) => {
    writeJournal(committed);
    const result = run(args);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("ya fue ajustada");
    expect(result.stderr).toContain("65-A");
    expect(result.stderr).toContain("reiniciar desde el paso 00 con un run-id nuevo");
    expect(result.stderr).toContain("línea base legacy");
    expect(calls()).toBe("");                                                      // ni reconcile-legacy, ni segunda pasada, ni huella
    expect(existsSync(path.join(dir, "state/f3/fase3-f3-local-smoke.fingerprint.json"))).toBe(false);
  });
  it.each([["con la segunda pasada", []], ["con --skip-second-pass (L9)", ["--skip-second-pass"]]])("un COMMIT sin resolver (commitIntent sin commit) también lo detiene: %s", (_label, args) => {
    writeJournal(unresolved);
    const result = run(args);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("COMMIT sin resolver");
    expect(result.stderr).toContain("65-A");
    expect(calls()).toBe("");
  });
  it("un COMMIT sin resolver en un lote tiene prioridad sobre otro lote ya aplicado", () => {
    writeJournal({ lots: { ...committed.lots, "65-B": unresolved.lots["65-A"] } });
    const result = run(["--skip-second-pass"]);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("COMMIT sin resolver (lote 65-B)");
  });
  it("un journal ilegible falla cerrado: sin saber si la instalación está ajustada no se concilia", () => {
    writeJournal("{ esto no es json");
    const result = run(["--skip-second-pass"]);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("no se pudo leer el journal del ajuste");
    expect(calls()).toBe("");
  });
  it("sin lotes aplicados (o sin journal del ajuste) el paso 50 sigue como siempre", () => {
    const none = run(["--skip-second-pass"], "nuevo.json");
    expect(none.status, none.stderr).toBe(0);
    expect(calls()).toContain("3 reconcile-legacy");
    rmSync(path.join(dir, "calls.txt"));
    writeJournal({ lots: { "65-A": { steps: { aprobado: {}, sql_generado: {}, rollback_conciliado: {} } }, "65-B": { steps: {} } }, expected: {} });
    const prepared = run(["--skip-second-pass"], "nuevo.json");
    expect(prepared.status, prepared.stderr).toBe(0);                              // aprobar o ensayar con ROLLBACK no ajusta nada
    expect(calls()).toContain("3 reconcile-legacy");
    rmSync(path.join(dir, "calls.txt"));
    writeJournal({ lots: {} });
    expect(run(["--skip-second-pass"], "nuevo.json").status).toBe(0);
  });
  it("sobre una instalación ajustada el paso 50 conserva la línea base legacy: no la modifica ni crea el destino de un registro", () => {
    writeJournal(committed);
    writeFileSync(path.join(dir, "legacy.json"), "conservar exactamente");
    const blocked = run(["--skip-second-pass"], "legacy.json");
    expect(blocked.status).toBe(1);
    expect(readFileSync(path.join(dir, "legacy.json"), "utf8")).toBe("conservar exactamente");
    const record = run(["--skip-second-pass", "--record-fingerprint-baseline"], "nueva-referencia.json");
    expect(record.status).toBe(1);
    expect(existsSync(path.join(dir, "nueva-referencia.json"))).toBe(false);
    expect(readFileSync(path.join(dir, "legacy.json"), "utf8")).toBe("conservar exactamente");
    expect(calls()).toBe("");
  });
});

describe.skipIf(!hasGitBash)("ajuste contractual: el paso 85 conserva la línea base legacy", () => {
  const legacyText = '{"environment":"local","marker":"legacy"}';
  const setup = (env = "local", run = "e1") => {
    const inst = makeInstall(); inst.writeF3Config(env, run);
    const legacy = posix(path.join(inst.root, "base", "legacy.json")); mkdirSync(path.dirname(legacy), { recursive: true }); writeFileSync(legacy, legacyText);
    const out = posix(path.join(inst.root, "nuevo", "contractual.json"));
    const step = (args: string[] = [], vars: Record<string, string> = {}, behavior: Record<string, unknown> = {}, e = env) => inst.run("85-ajuste-cierre.sh", { env: e, run, args, vars, behavior });
    return { inst, legacy, out, step };
  };

  it("fuera de local la referencia legacy es obligatoria y debe existir; sin ella el paso se detiene antes de la consola", () => {
    const { inst, step } = setup("test", "t1");
    const none = step();
    expect(none.code).not.toBe(0); expect(none.out).toMatch(/ETL_BASELINE_FINGERPRINT es obligatoria fuera de local/); expect(inst.keys()).toEqual([]);
    const missing = step([], { ETL_BASELINE_FINGERPRINT: posix(path.join(inst.root, "no-existe.json")) });
    expect(missing.code).not.toBe(0); expect(missing.out).toMatch(/falta la línea base legacy/); expect(inst.keys()).toEqual([]);
  }, 120_000);

  it("--record-contractual-baseline solo existe en local: en Test y producción el paso se niega y no escribe nada", () => {
    for (const [env, run] of [["test", "t1"], ["production", "p001"]] as const) {
      const { inst, legacy, out, step } = setup(env, run);
      const r = step(["--record-contractual-baseline"], { ETL_BASELINE_FINGERPRINT: legacy, ETL_AJUSTE_BASELINE_OUT: out });
      expect(r.code, env).not.toBe(0); expect(r.out, env).toMatch(/solo se admite con --env local/);
      expect(inst.keys(), env).toEqual([]); expect(existsSync(out), env).toBe(false); expect(readFileSync(legacy, "utf8"), env).toBe(legacyText);
    }
  }, 180_000);

  it("local: registrar exige una ruta explícita y NUEVA; nunca la legacy (escrita de otra forma incluida), ni el baseline por defecto, ni un archivo existente", () => {
    const { inst, legacy, out, step } = setup();
    const withOut = (value: string | undefined, extra: Record<string, string> = {}) => step(["--record-contractual-baseline"], { ETL_BASELINE_FINGERPRINT: legacy, ...(value === undefined ? {} : { ETL_AJUSTE_BASELINE_OUT: value }), ...extra });
    const cases: Array<[string, string | undefined, RegExp]> = [
      ["sin ruta", undefined, /exige una ruta explícita y nueva/],
      ["la propia legacy", legacy, /LEGACY|ya existe/],
      // Solo en Windows: allí «\» separa carpetas y el sistema de archivos no distingue mayúsculas, así que es el MISMO archivo. En Linux (CI) `\TMP\…\LEGACY.JSON` es otro nombre: no hay nada que proteger.
      ...(process.platform === "win32" ? [["la legacy con barras de Windows y otras mayúsculas", legacy.replace(/\//g, "\\").toUpperCase(), /LEGACY|ya existe/] as [string, string, RegExp]] : []),
      ["la legacy por una ruta con ..", `${path.dirname(legacy)}/../base/legacy.json`, /LEGACY|ya existe/],
      ["un archivo existente", posix(path.join(inst.root, ".env.test.local")), /ya existe/],
    ];
    for (const [label, value, message] of cases) {
      const r = withOut(value);
      expect(r.code, label).not.toBe(0); expect(r.out, label).toMatch(message);
      expect(readFileSync(legacy, "utf8"), label).toBe(legacyText);
    }
    // el baseline por defecto del repositorio (bugs/ETL/carga/fase4/fingerprint-baseline.json) tampoco se admite como destino, exista o no
    const byDefault = posix(path.join(inst.repo, "bugs/ETL/carga/fase4/fingerprint-baseline.json"));
    const d = withOut(byDefault);
    expect(d.code).not.toBe(0); expect(d.out).toMatch(/baseline por defecto/); expect(existsSync(byDefault)).toBe(false);
    expect(inst.keys()).toEqual([]);                                                // todas las protecciones corren antes de la consola
    expect(existsSync(out)).toBe(false);
  }, 240_000);

  it("local: con el cierre y la comparación en verde, registra la huella contractual en la ruta nueva con cp -n y deja la legacy byte a byte igual", () => {
    const { inst, legacy, out, step } = setup();
    const r = step(["--record-contractual-baseline"], { ETL_BASELINE_FINGERPRINT: legacy, ETL_AJUSTE_BASELINE_OUT: out });
    expect(r.code, r.out).toBe(0);
    expect(inst.keys()).toEqual(["close", "fase3 fingerprint", "fingerprint-diff"]);
    const diff = inst.calls()[2]; expect(path.basename(diff.args[diff.args.indexOf("--a") + 1])).toBe("legacy.json"); expect(diff.args[diff.args.indexOf("--b") + 1]).toMatch(/fase3-f3-local-e1\.fingerprint\.json$/);
    expect(existsSync(out)).toBe(true);
    expect(readFileSync(legacy, "utf8")).toBe(legacyText);
    expect(readFileSync(out, "utf8")).toBe(readFileSync(path.join(inst.stateOf("local", "e1"), "f3", "fase3-f3-local-e1.fingerprint.json"), "utf8"));
    // una segunda corrida no sobrescribe lo ya registrado
    inst.resetCalls();
    const second = step(["--record-contractual-baseline"], { ETL_BASELINE_FINGERPRINT: legacy, ETL_AJUSTE_BASELINE_OUT: out }, { closeOk: true });
    expect(second.code).not.toBe(0); expect(second.out).toMatch(/ya existe/); expect(inst.keys()).toEqual([]);
  }, 180_000);

  it("la comparación L9 que falla (huella incompatible o diferencias fuera de las 71 OT) o el cierre en rojo detienen el paso: no se registra nada y la legacy no se toca", () => {
    for (const [behavior, message, last] of [[{ diffCode: 4 }, /línea base legacy INCOMPATIBLE/, "fingerprint-diff"], [{ diffCode: 2 }, /fuera de las 71 OT declaradas/, "fingerprint-diff"], [{ closeOk: false }, /BLOQUEADO \(exit 2\)/, "close"]] as const) {
      const { inst, legacy, out, step } = setup();
      const r = step(["--record-contractual-baseline"], { ETL_BASELINE_FINGERPRINT: legacy, ETL_AJUSTE_BASELINE_OUT: out }, behavior);
      expect(r.code, JSON.stringify(behavior)).not.toBe(0); expect(r.out).toMatch(message);
      expect(inst.keys().at(-1)).toBe(last);                                        // con el cierre en rojo ni siquiera se saca la huella
      expect(existsSync(out)).toBe(false); expect(readFileSync(legacy, "utf8")).toBe(legacyText);
    }
  }, 240_000);

  it("local sin línea base legacy: avisa que L9 NO SE COMPARÓ (pendiente, no aprobada) y no registra nada; registrar sin compararla se rechaza", () => {
    const { inst, out, step } = setup();
    const noBase = step([], { ETL_BASELINE_FINGERPRINT: posix(path.join(inst.root, "base", "otra.json")) });
    expect(noBase.code, noBase.out).toBe(0); expect(noBase.out).toMatch(/L9 legacy↔contractual NO SE COMPARÓ/);
    expect(inst.keys()).toEqual(["close", "fase3 fingerprint"]);                   // sin fingerprint-diff
    inst.resetCalls();
    const record = step(["--record-contractual-baseline"], { ETL_BASELINE_FINGERPRINT: posix(path.join(inst.root, "base", "otra.json")), ETL_AJUSTE_BASELINE_OUT: out });
    expect(record.code).not.toBe(0); expect(record.out).toMatch(/sin compararla antes contra la línea base legacy/); expect(inst.keys()).toEqual([]); expect(existsSync(out)).toBe(false);
  }, 180_000);

  it("85 sin registrar solo lee: ni escribe la referencia legacy ni crea archivos fuera del estado privado; --dry-run solo muestra las órdenes", () => {
    const { inst, legacy, step } = setup();
    const r = step([], { ETL_BASELINE_FINGERPRINT: legacy });
    expect(r.code, r.out).toBe(0); expect(r.out).toMatch(/solo difiere de la legacy en las 71 OT/);
    expect(readFileSync(legacy, "utf8")).toBe(legacyText);
    expect(readdirSync(path.join(inst.root, "base"))).toEqual(["legacy.json"]);
    inst.resetCalls();
    const dry = step(["--dry-run"], { ETL_BASELINE_FINGERPRINT: legacy });
    expect(dry.code, dry.out).toBe(0); expect(dry.out).toContain("DRY-RUN ajuste close"); expect(dry.out).toContain("DRY-RUN fase3 fingerprint");
    expect(inst.keys()).toEqual([]);
  }, 180_000);
});
