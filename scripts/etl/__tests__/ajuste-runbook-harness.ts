// Arnés compartido por las pruebas T8 del ajuste contractual (plan_v2.md §9): ejecuta los scripts REALES del runbook (lib.sh y los pasos 60–85, el paso 50 y run.sh)
// dentro de un árbol temporal con DOBLES de todo lo que toca una base o la red: la consola del ajuste y la de F3 (solo registran órdenes y mantienen un journal mínimo
// con el mismo contrato de estados), `psql` (solo responde el estado de los crones) y `supabase` (solo `status -o env`). Nada se conecta a Postgres ni a Supabase.
// Dos funciones de lib.sh se sustituyen en una biblioteca envoltorio, porque sin ellas el ensayo tocaría git o la red: `rb_production_code_gate` (que solo registra que
// se ejecutó) y `rb_verify_public_key` (GET real a Auth de producción). Ambas tienen sus propias pruebas en runbook-produccion.test.ts.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { KNOWN_REFS } from "../fase1-db.mjs";

export const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
export const hasBash = spawnSync(bash, ["-c", "true"], { stdio: "ignore" }).status === 0;
export const posix = (p: string) => p.replace(/\\/g, "/");
export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export const RUNBOOK_DIR = path.resolve(__dirname, "../runbook");
// Lotes por nivel de criticidad (E-19): por fase A, B2, B3 y B4, en ese orden.
export const LOT_LETTERS = ["A", "B2", "B3", "B4"] as const;
export const PHASES = ["65", "70", "75", "80"] as const;
export const LOT_IDS = PHASES.flatMap((phase) => LOT_LETTERS.map((letter) => `${phase}-${letter}`)) as string[];
export const STEP_NAMES = ["00-preflight", "10-reset", "15-crones", "20-f1", "30-f2", "35-bajas", "40-f3", "50-reconcile", "55-asignaciones", "60-ajuste-preflight", "65-ajuste-honorarios", "70-ajuste-plan", "75-ajuste-cobranza", "80-ajuste-reprogramacion", "85-ajuste-cierre"];
export const REFS: Record<string, string> = { local: "local", test: KNOWN_REFS.test, production: KNOWN_REFS.production };
export const dbUrl = (ref: string) => `postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres`;
/** Contenido determinista del ajuste.sql que genera el doble de la consola (para calcular la frase COMMIT). */
export const doubleSql = (lot: string) => `-- ajuste ${lot}\n`;
export const doubleCsv = (lot: string, empty: boolean) => `lote,accion\n${empty ? "" : `${lot},update\n`}`;

export type Call = { cmd: string; args: string[]; env: string | null; run: string | null; window: string | null; enable: string | null; state: string; lockHeld: boolean; at: number };
export type RunResult = { code: number; out: string };

// Consola del ajuste (doble): mismo contrato de comandos, estados y códigos de salida que scripts/etl/ajuste-contractual.mjs, sin base de datos.
// Comportamiento por AJ_DOUBLE (JSON): fail {"<cmd>[:<modo>][:<lote>]": código}, emptyLots (sin escrituras), noRowsLots (sin OT: el esperado trae 0 filas y el lote queda verificado de oficio),
// commitLost [lotes], preflightOk, findings, diffCode (L9 declarado), strictDiffCode (L9 estricto del paso 60), closeOk, holdFile, resolveAs.
const AJUSTE_DOUBLE = String.raw`import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf("--" + name); return i >= 0 ? rest[i + 1] : undefined; };
const behavior = JSON.parse(process.env.AJ_DOUBLE || "{}");
const env = process.env;
const state = env.ETL_AJUSTE_STATE_DIR;
const REFS = JSON.parse(env.AJ_REFS);
const LOTS = ["65", "70", "75", "80"].flatMap((p) => ["A", "B2", "B3", "B4"].map((l) => p + "-" + l));
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const lockFile = path.join(state, "journal.lock");
fs.appendFileSync(path.join(env.DOUBLES, "calls.jsonl"), JSON.stringify({ cmd, args: rest, env: env.ETL_AJUSTE_ENV ?? null, run: env.ETL_AJUSTE_RUN_ID ?? null, window: env.ETL_AJUSTE_WINDOW_CONFIRMED ?? null, enable: env.ETL_PRODUCTION_ENABLE ?? null, state, lockHeld: fs.existsSync(lockFile), at: Date.now() }) + "\n");
const fail = (code, message) => { console.error(message); process.exit(code); };
const jf = path.join(state, "journal.json");
const load = () => (fs.existsSync(jf) ? JSON.parse(fs.readFileSync(jf, "utf8")) : { lots: {}, expected: null, preflight: null });
const save = (j) => fs.writeFileSync(jf, JSON.stringify(j, null, 2));
const rec = (j, lot) => (j.lots[lot] ??= { steps: {} });
const key = [cmd, opt("mode"), opt("lot")].filter(Boolean).join(":");
if (behavior.fail && behavior.fail[key] !== undefined) fail(behavior.fail[key], "fallo simulado en " + key);
// Un solo aplicador por instalación (mismo contrato que acquireLock de la consola real: archivo con O_EXCL).
if (["apply", "snapshot", "preflight", "expected", "reconcile", "accept", "sql", "close"].includes(cmd)) {
  let fd; try { fd = fs.openSync(lockFile, "wx"); } catch (error) { if (error.code === "EEXIST") fail(2, "ERROR [BLOQUEADO]: otro aplicador del ajuste está en curso o terminó mal (journal.lock)"); throw error; }
  fs.writeSync(fd, cmd + " pid " + process.pid); fs.closeSync(fd);
  process.on("exit", () => { try { fs.unlinkSync(lockFile); } catch {} });
}
const j = load();
if (cmd === "snapshot") {
  if (fs.existsSync(path.join(state, "antes.json")) && !rest.includes("--replace")) fail(2, "ERROR [BLOQUEADO]: ya existe antes.json");
  fs.writeFileSync(path.join(state, "antes.json"), JSON.stringify({ ots: [] })); j.antes = { ots: 71 }; save(j); console.log("preimagen de 71 OT");
} else if (cmd === "preflight") {
  const ok = behavior.preflightOk !== false; j.preflight = { ok }; save(j); console.log(ok ? "PREFLIGHT 60: en verde" : "PREFLIGHT 60: BLOQUEADO"); process.exitCode = ok ? 0 : 2;
} else if (cmd === "expected") {
  if (!opt("f3-config")) fail(2, "falta --f3-config");
  const lots = {};
  for (const lot of LOTS) {
    const noRows = (behavior.noRowsLots ?? []).includes(lot); const empty = noRows || (behavior.emptyLots ?? []).includes(lot); const csv = "lote,accion\n" + (empty ? "" : lot + ",update\n");
    fs.mkdirSync(path.join(state, lot), { recursive: true }); fs.writeFileSync(path.join(state, lot, "esperado.csv"), csv);
    lots[lot] = { sha256: sha(csv), rows: noRows ? 0 : 1, writes: empty ? 0 : 1, ots: noRows ? 0 : 1 };
    if (noRows) { const r = rec(j, lot); r.empty = true; r.noRows = true; r.steps = { sql_generado: { empty: true, noRows: true } }; }
  }
  j.expected = { findings: behavior.findings ?? 0, lots }; save(j); console.log("esperado generado"); process.exitCode = j.expected.findings ? 2 : 0;
} else if (cmd === "accept") {
  if (!j.expected) fail(2, "falta el esperado");
  const lot = opt("lot"); const file = path.join(state, lot, "esperado.csv"); const csvSha = sha(fs.readFileSync(file));
  const r = rec(j, lot); r.approval = { csvSha256: csvSha, approvedBy: opt("by") }; r.steps.aprobado = { csvSha256: csvSha };
  if (j.expected.lots[lot].writes === 0) { r.empty = true; r.steps.sql_generado = { empty: true }; }
  save(j); console.log("lote " + lot + " aprobado por " + opt("by") + (r.empty ? " (lote vacío: verificado, sin SQL)" : ""));
} else if (cmd === "sql") {
  const lot = opt("lot"); const r = rec(j, lot); if (!r.approval) fail(2, "sin aprobación");
  const body = "-- ajuste " + lot + "\n"; fs.writeFileSync(path.join(state, lot, "ajuste.sql"), body); r.sql = { sha256: sha(body) }; r.steps.sql_generado = { sha256: r.sql.sha256 }; save(j); console.log("lote " + lot + ": ajuste.sql");
} else if (cmd === "apply") {
  const lot = opt("lot"); const mode = opt("mode"); const r = rec(j, lot);
  if (r.empty) { console.log(JSON.stringify({ lot, empty: true })); }
  else {
    const done = (x) => x && (x.steps?.repeticion_sin_cambios || x.empty === true);
    if (!LOTS.slice(0, LOTS.indexOf(lot)).every((id) => done(j.lots[id]))) fail(2, "ERROR [BLOQUEADO]: los lotes anteriores a " + lot + " no están cerrados");
    if (!j.preflight?.ok) fail(2, "ERROR [BLOQUEADO]: el paso 60 no está en verde");
    if (r.commitIntent && !r.steps.commit) fail(3, "ERROR [RECONCILIACION_REQUERIDA]: COMMIT sin resolver");
    // holdFile: retiene el candado hasta que exista ese archivo (dos aplicadores simultáneos sin depender de tiempos).
    if (behavior.holdFile) { for (let i = 0; i < 1200 && !fs.existsSync(behavior.holdFile); i += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
    if (mode === "rollback") { r.steps.rollback_conciliado = { sqlSha256: r.sql.sha256 }; fs.writeFileSync(path.join(state, lot, "rollback.json"), "{}"); save(j); console.log(JSON.stringify({ mode, report: { counts: { fila_actualizada: 1 } } })); }
    else if (mode === "commit") {
      if (env.ETL_AJUSTE_ENV !== "local" && env.ETL_AJUSTE_WINDOW_CONFIRMED !== REFS[env.ETL_AJUSTE_ENV]) fail(2, "ERROR [CONFIG]: fuera de local, aplicar exige ETL_AJUSTE_WINDOW_CONFIRMED");
      if (!r.steps.rollback_conciliado) fail(2, "ERROR [BLOQUEADO]: falta el ensayo con ROLLBACK");
      r.commitIntent = { sqlSha256: r.sql.sha256 }; save(j);
      if ((behavior.commitLost ?? []).includes(lot)) fail(3, "ERROR [SQL_INCIERTO]: se perdió la respuesta del COMMIT");
      r.steps.commit = { sqlSha256: r.sql.sha256 }; r.steps.relectura_conciliada = { ok: true }; delete r.commitIntent; save(j); console.log(JSON.stringify({ mode, report: { counts: { fila_actualizada: 1 } }, reconcile: { ok: true } }));
    } else if (mode === "repeat") {
      if (!r.steps.relectura_conciliada) fail(2, "ERROR [BLOQUEADO]: sin relectura conciliada");
      r.steps.repeticion_sin_cambios = { ok: true }; save(j); console.log(JSON.stringify({ mode, report: { counts: { fila_actualizada_noop: 1 } } }));
    }
  }
} else if (cmd === "reconcile") {
  const lot = opt("lot"); const r = rec(j, lot);
  if (r.commitIntent && !r.steps.commit) {
    if (!rest.includes("--resolve")) fail(3, "ERROR [RECONCILIACION_REQUERIDA]: COMMIT sin resolver: relance con --resolve");
    if (behavior.resolveAs === "none") { delete r.commitIntent; delete r.steps.rollback_conciliado; save(j); console.log("la preimagen sigue íntegra: no se aplicó nada"); process.exit(3); }
    r.steps.commit = { reconstructed: true }; delete r.commitIntent;
  }
  if (r.steps.commit) r.steps.relectura_conciliada = { ok: true };
  save(j); console.log("lote " + lot + ": conciliado");
} else if (cmd === "close") {
  const ok = behavior.closeOk !== false; fs.writeFileSync(path.join(state, "cierre.json"), JSON.stringify({ ok })); console.log(ok ? "CIERRE 85: en verde" : "CIERRE 85: BLOQUEADO"); process.exitCode = ok ? 0 : 2;
} else if (cmd === "fingerprint-diff") {
  const strict = rest.includes("--strict"); const code = strict ? (behavior.strictDiffCode ?? 0) : (behavior.diffCode ?? 0); console.log(code === 0 ? (strict ? "PASS — destino idéntico a la línea base" : "PASS — solo difieren las 71 OT") : "ERROR — diferencias"); process.exitCode = code;
} else { fail(2, "subcomando desconocido: " + cmd); }
`;

// Consola de F3 (doble): solo `fingerprint` (lo único que usan 50 y 85 además de reconcile-legacy). Escribe la huella en el estado de F3 como la consola real.
const FASE3_DOUBLE = String.raw`import fs from "node:fs";
import path from "node:path";
const [cmd, ...rest] = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.DOUBLES, "calls.jsonl"), JSON.stringify({ cmd: "fase3 " + cmd, args: rest, env: process.env.ETL_AJUSTE_ENV ?? null, run: process.env.ETL_AJUSTE_RUN_ID ?? null, window: process.env.ETL_F3_WINDOW_CONFIRMED ?? null, enable: process.env.ETL_PRODUCTION_ENABLE ?? null, state: process.env.ETL_F3_STATE_DIR ?? "", lockHeld: false, at: Date.now() }) + "\n");
if (cmd === "fingerprint") {
  const file = path.join(process.env.ETL_F3_STATE_DIR, "fase3-f3-" + process.env.ETL_AJUSTE_ENV + "-" + process.env.ETL_AJUSTE_RUN_ID + ".fingerprint.json");
  fs.writeFileSync(file, process.env.FP_CONTENT || '{"environment":"local","marker":"contractual"}');
  console.log("huella escrita");
} else { console.log("fase3 " + cmd + ": ok"); }
`;

const PSQL_DOUBLE = `#!/usr/bin/env bash
q="$*"
printf '%s\\n' "$q" >> "$DOUBLES/psql.log"
case "$q" in
  *pg_extension*) echo "\${FAKE_PG_CRON:-1}" ;;
  *"and active"*) echo "\${FAKE_CRON_ACTIVE:-0}" ;;
  *"from cron.job"*) echo 8 ;;
  *) echo 0 ;;
esac
`;
const SUPABASE_DOUBLE = `#!/usr/bin/env bash
if [[ "$1" == "status" ]]; then
  printf 'ANON_KEY=anon-local\\nSERVICE_ROLE_KEY=service-local\\nDB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres\\n'
  exit 0
fi
echo "supabase no debe ejecutarse en estas pruebas: $*" >&2
exit 97
`;
const LIB_WRAPPER = `# Envoltorio de ensayo: la biblioteca real (lib-real.sh) más tres sustituciones que evitan git y la red.
source "$(dirname "\${BASH_SOURCE[0]}")/lib-real.sh"
rb_production_code_gate() { echo GATE >> "$DOUBLES/gate.log"; }
rb_verify_public_key() { echo VERIFY_PUBLIC_KEY >> "$DOUBLES/gate.log"; }
# Guarda de código de los pasos 60–85 (E-22): aquí solo registra que se ejecutó, ANTES de preparar el destino (rb_setup_env) y de pedir credenciales; FAKE_AJGATE_FAIL=1 simula un hallazgo.
# La función real (rb_repo_guards, rb_untracked_code_guard, rb_ajuste_code_gate) se prueba con repositorios git reales en runbook.test.ts.
rb_ajuste_code_gate() { [[ "$ENV_NAME" == "local" ]] && { echo "GATE_LOCAL_OMITIDA" >> "$DOUBLES/ajgate.log"; return 0; }; echo "AJGATE $ENV_NAME" >> "$DOUBLES/ajgate.log"; [[ "\${FAKE_AJGATE_FAIL:-0}" != "1" ]] || rb_die "guardas de código del ajuste con hallazgos (simulado)"; }
`;

export type Install = ReturnType<typeof makeInstall>;
export type RunOptions = { env?: string; run?: string; args?: string[]; input?: string; vars?: Record<string, string>; behavior?: Record<string, unknown>; dbRef?: string };

export function makeInstall() {
  const root = mkdtempSync(path.join(os.tmpdir(), "ajuste-rb-"));
  const repo = path.join(root, "repo"); const state = path.join(root, "state"); const bin = path.join(root, "bin"); const doubles = path.join(root, "doubles");
  const rbDir = path.join(repo, "scripts/etl/runbook");
  for (const d of [rbDir, state, bin, doubles]) mkdirSync(d, { recursive: true });
  for (const name of readdirSync(RUNBOOK_DIR).filter((n) => n.endsWith(".sh"))) copyFileSync(path.join(RUNBOOK_DIR, name), path.join(rbDir, name === "lib.sh" ? "lib-real.sh" : name));
  writeFileSync(path.join(rbDir, "lib.sh"), LIB_WRAPPER);
  writeFileSync(path.join(repo, "scripts/etl/ajuste-contractual.mjs"), AJUSTE_DOUBLE);
  writeFileSync(path.join(repo, "scripts/etl/fase3.mjs"), FASE3_DOUBLE);
  writeFileSync(path.join(bin, "psql"), PSQL_DOUBLE); chmodSync(path.join(bin, "psql"), 0o755);
  writeFileSync(path.join(bin, "supabase"), SUPABASE_DOUBLE); chmodSync(path.join(bin, "supabase"), 0o755);
  const testEnvFile = path.join(root, ".env.test.local"); writeFileSync(testEnvFile, "VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_prueba\n");
  const prodEnvFile = path.join(root, ".env.production.local"); writeFileSync(prodEnvFile, "VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_prueba\n");

  const stateOf = (env: string, run: string) => path.join(state, `${env}-${run}`);
  const ajusteOf = (env: string, run: string) => path.join(stateOf(env, run), "ajuste");
  const callsFile = path.join(doubles, "calls.jsonl");
  const calls = (): Call[] => (existsSync(callsFile) ? readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call) : []);
  /** «cmd[:modo][:lote]» de cada orden que recibió la consola, en orden (p. ej. apply:rollback:65-A). */
  const keys = () => calls().map((c) => { const opt = (n: string) => { const i = c.args.indexOf(`--${n}`); return i >= 0 ? c.args[i + 1] : undefined; }; return [c.cmd, opt("mode"), opt("lot")].filter(Boolean).join(":"); });
  const resetCalls = () => writeFileSync(callsFile, "");
  const readLog = (name: string) => (existsSync(path.join(doubles, name)) ? readFileSync(path.join(doubles, name), "utf8") : "");
  const journal = (env: string, run: string) => JSON.parse(readFileSync(path.join(ajusteOf(env, run), "journal.json"), "utf8")) as { lots: Record<string, { steps: Record<string, unknown>; approval?: { csvSha256: string }; empty?: boolean; commitIntent?: unknown }>; expected?: unknown };
  const writeF3Config = (env: string, run: string) => writeFileSync(path.join(repo, "scripts/etl", `fase3.${env}-${run}.config.json`), "{}");

  const baseEnv = (o: RunOptions): Record<string, string> => {
    const env = o.env ?? "local"; const ref = REFS[env] ?? "local";
    const vars: Record<string, string> = {
      DOUBLES: posix(doubles), FAKE_BIN: bin, ETL_STATE_BASE: posix(state), AJ_REFS: JSON.stringify(REFS), AJ_DOUBLE: JSON.stringify(o.behavior ?? {}),
      ETL_TEST_ENV_FILE: testEnvFile, ETL_PROD_ENV_FILE: prodEnvFile, SUPABASE_DB_URL: dbUrl(o.dbRef ?? ref), ETL_PRODUCTION_BASE_BRANCH: "main",
    };
    if (env === "local") delete vars.SUPABASE_DB_URL;
    return { ...vars, ...(o.vars ?? {}) };
  };
  // Nada heredado de la terminal de quien corre las pruebas (habilitaciones, claves, líneas base, refs) entra en el script.
  const cleanEnv = (extra: Record<string, string>) => {
    const out: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(out)) if (/^(ETL_|SUPABASE_|PG|ADMIN_TEMP|BASE_F|INPUTS_BASELINE|FAKE_|AJ_|DOUBLES|FP_CONTENT)/i.test(k)) delete out[k];
    return { ...out, ...extra } as NodeJS.ProcessEnv;
  };
  const argv = (script: string, o: RunOptions) => {
    const env = o.env ?? "local"; const run = o.run ?? "e1";
    const common = script.endsWith("run.sh") ? [] : ["--env", env, "--run-id", run];
    return ["-c", 'export PATH="$(command -v cygpath >/dev/null 2>&1 && cygpath -u "$FAKE_BIN" || printf %s "$FAKE_BIN"):$PATH"; exec bash "$0" "$@"', posix(script), ...common, ...(o.args ?? [])];
  };
  /** Ejecuta un script del árbol temporal (síncrono: el stdin se entrega completo). */
  const run = (name: string, o: RunOptions = {}): RunResult => {
    const script = path.join(rbDir, name);
    const r = spawnSync(bash, argv(script, o), { cwd: repo, env: cleanEnv(baseEnv(o)), input: o.input ?? "", encoding: "utf8", timeout: 170_000 });
    return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  /** Igual, pero asíncrono (para dos aplicadores simultáneos). */
  const runAsync = (name: string, o: RunOptions = {}) => new Promise<RunResult>((resolve) => {
    const script = path.join(rbDir, name);
    const child = spawn(bash, argv(script, o), { cwd: repo, env: cleanEnv(baseEnv(o)) });
    let out = ""; child.stdout.on("data", (d) => { out += String(d); }); child.stderr.on("data", (d) => { out += String(d); });
    child.on("close", (code) => resolve({ code: code ?? -1, out }));
    child.stdin.end(o.input ?? "");
  });
  /** Estado que deja el paso 60 con el doble (journal, preimagen y esperado de los 8 lotes), sin ejecutar el paso. */
  const seed = (env: string, run: string, opts: { emptyLots?: string[]; noRowsLots?: string[]; preflightOk?: boolean } = {}) => {
    const dir = ajusteOf(env, run); mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "antes.json"), JSON.stringify({ ots: [] }));
    const lots: Record<string, unknown> = {}; const records: Record<string, unknown> = {};
    for (const lot of LOT_IDS) {
      const noRows = (opts.noRowsLots ?? []).includes(lot); const empty = noRows || (opts.emptyLots ?? []).includes(lot); const csv = doubleCsv(lot, empty);
      mkdirSync(path.join(dir, lot), { recursive: true }); writeFileSync(path.join(dir, lot, "esperado.csv"), csv);
      lots[lot] = { sha256: sha256(csv), rows: noRows ? 0 : 1, writes: empty ? 0 : 1, ots: noRows ? 0 : 1 };
      if (noRows) records[lot] = { empty: true, noRows: true, steps: { sql_generado: { empty: true, noRows: true } } };
    }
    writeFileSync(path.join(dir, "journal.json"), JSON.stringify({ lots: records, expected: { findings: 0, lots }, preflight: { ok: opts.preflightOk !== false }, antes: { ots: 71 } }, null, 2));
    writeF3Config(env, run);
  };
  const csvSha12 = (env: string, run: string, lot: string) => sha256(readFileSync(path.join(ajusteOf(env, run), lot, "esperado.csv"))).slice(0, 12);
  const sqlSha12 = (lot: string) => sha256(doubleSql(lot)).slice(0, 12);
  return { root, repo, state, bin, doubles, rbDir, stateOf, ajusteOf, calls, keys, resetCalls, readLog, journal, writeF3Config, run, runAsync, seed, csvSha12, sqlSha12, testEnvFile, prodEnvFile };
}

/** Frases de las compuertas de un lote, en el orden en que se piden. */
export function lotPhrases(inst: Install, env: string, run: string, lot: string) {
  return [`APRUEBO ${lot} ${inst.csvSha12(env, run, lot)}`, `COMMIT ${lot} ${inst.sqlSha12(lot)}`];
}
