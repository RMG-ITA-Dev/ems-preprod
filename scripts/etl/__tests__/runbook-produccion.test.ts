// Revisión adversarial de Fable (18/11/2026) sobre el PR #428: guardas de producción que debían repetirse en cada paso, evidencia del respaldo,
// vínculo de la CLI, variables heredadas de la terminal y comprobaciones de contrato. Todo con bash real y repositorios git de juguete; nada toca Supabase.
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { describe, expect, it } from "vitest";
import { KNOWN_REFS, localIsoDate } from "../fase1-db.mjs";
import { REFS, hasBash as hasGitBash, lotPhrases, makeInstall } from "./ajuste-runbook-harness";

const dir = path.resolve(__dirname, "../runbook");
const posix = (p: string) => p.replace(/\\/g, "/");
const lib = posix(path.join(dir, "lib.sh"));
const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
const hasBash = (() => { try { execFileSync("bash", ["-c", "true"], { stdio: "ignore" }); return true; } catch { return false; } })();
const bash = (script: string, env: Record<string, string> = {}, input = "") => {
  try { return { code: 0, out: execFileSync("bash", ["-c", `exec 2>&1; ${script}`], { env: { ...process.env, ...env }, input, stdio: ["pipe", "pipe", "pipe"] }).toString() }; }
  catch (error) { const e = error as { status?: number; stdout?: Buffer }; return { code: e.status ?? 1, out: String(e.stdout ?? "") }; }
};
const withLib = (script: string, env: Record<string, string> = {}, input = "") => bash(`source "${lib}"; ${script}`, env, input);
const PROD = KNOWN_REFS.production;
const TEST = KNOWN_REFS.test;

describe("producción: la guarda de código se repite en cada paso (rb_production_code_gate)", () => {
  const g = "git -c user.name=t -c user.email=t@t";
  const sh = (cmd: string, cwd: string) => execFileSync("bash", ["-c", cmd], { cwd, stdio: "pipe" }).toString();
  // Remoto con main, development y feat/ETL iguales; el clon `a` está en feat/ETL con scripts/etl, un helper del reset y una migración.
  const makeRepo = () => {
    const t = mkdtempSync(path.join(os.tmpdir(), "etl-gate-"));
    sh(`git init -q --bare remote.git && git clone -q remote.git a 2>/dev/null && cd a && git checkout -q -b feat/ETL && mkdir -p scripts/etl supabase/tests/local supabase/migrations && echo 1 > scripts/etl/x.mjs && echo 1 > supabase/tests/local/reset-desde-cero.sh && echo 1 > supabase/migrations/1.sql && git add . && ${g} commit -qm 1 && git push -q origin HEAD:main && git push -q origin HEAD:development && git push -q origin HEAD:feat/ETL`, t);
    return posix(path.join(t, "a"));
  };
  const gate = (repo: string, env: Record<string, string> = {}) => withLib(`cd "${repo}"; rb_production_code_gate; echo GATE_OK`, env);
  const inRepo = (repo: string, cmd: string) => sh(cmd, repo);

  it.skipIf(!hasBash)("pasa solo con rama feat/ETL o la referencia, árbol limpio, HEAD == origin y scripts/etl + supabase idénticos a la referencia", () => {
    const repo = makeRepo();
    expect(gate(repo).out).toContain("GATE_OK");
    expect(gate(repo, { ETL_PRODUCTION_BASE_BRANCH: "development" }).out).toContain("GATE_OK");
    expect(gate(repo, { ETL_PRODUCTION_BASE_BRANCH: "staging" }).code).not.toBe(0);
    expect(gate(repo, { ETL_PRODUCTION_BASE_BRANCH: "staging" }).out).toMatch(/debe ser main o development/);

    inRepo(repo, "echo 2 >> scripts/etl/x.mjs");
    const dirty = gate(repo);
    expect(dirty.code).not.toBe(0);
    expect(dirty.out).toMatch(/cambios sin commit/);

    inRepo(repo, `git add . && ${g} commit -qm 2`);
    const unpushed = gate(repo);
    expect(unpushed.code).not.toBe(0);
    expect(unpushed.out).toMatch(/no coincide con origin\/feat\/ETL/);

    inRepo(repo, "git push -q origin HEAD:feat/ETL");
    const code = gate(repo);
    expect(code.code).not.toBe(0);
    expect(code.out).toMatch(/scripts\/etl difiere de origin\/main/);
  });

  it.skipIf(!hasBash)("también bloquea un cambio en los helpers del reset (supabase/tests/local) aunque scripts/etl y las migraciones sigan idénticos", () => {
    const repo = makeRepo();
    inRepo(repo, `echo 2 >> supabase/tests/local/reset-desde-cero.sh && git add . && ${g} commit -qm 2 && git push -q origin HEAD:feat/ETL`);
    const helper = gate(repo);
    expect(helper.code).not.toBe(0);
    expect(helper.out).toMatch(/supabase difiere de origin\/main/);
  });

  it.skipIf(!hasBash)("rechaza cualquier otra rama (p. ej. la de k6) antes de tocar nada", () => {
    const repo = makeRepo();
    inRepo(repo, "git checkout -q -b test/k6-prod");
    const other = gate(repo);
    expect(other.code).not.toBe(0);
    expect(other.out).toMatch(/solo se ejecuta desde feat\/ETL o main \(rama actual: test\/k6-prod\)/);
  });

  it("rb_confirm_window la ejecuta en producción ANTES de pedir la frase, y solo ahí", () => {
    const fn = /rb_confirm_window\(\) \{[\s\S]*?\r?\n\}/.exec(read("lib.sh"))?.[0] ?? "";
    expect(fn).toMatch(/if \[\[ "\$ENV_NAME" == "production" \]\]; then\r?\n\s+rb_production_code_gate\r?\n\s+local today/);
    expect(fn.indexOf("rb_production_code_gate")).toBeLessThan(fn.indexOf("rb_confirm "));
    expect(fn.match(/rb_production_code_gate/g)).toHaveLength(1);
  });

  it("contrato: todo paso que se conecta pide la frase de ventana (y con ella la guarda) antes de la primera orden que toca el destino", () => {
    const steps = ["10-reset.sh", "11-recover-reset.sh", "15-crones.sh", "20-f1.sh", "30-f2.sh", "35-bajas.sh", "40-f3.sh", "50-reconcile.sh", "55-asignaciones.sh", "65-ajuste-honorarios.sh", "70-ajuste-plan.sh", "75-ajuste-cobranza.sh", "80-ajuste-reprogramacion.sh"];
    for (const step of steps) {
      let code = read(step).split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");
      if (step === "10-reset.sh") code = code.replace(/if \[\[ "\$ENV_NAME" == "local" \]\]; then[\s\S]*?\nfi\n/, ""); // la rama local no es de producción
      const confirm = code.search(/^rb_confirm_window\s*$/m);
      const firstUse = code.search(/\brb_(psql|scalar|mut|etl|etl_mut|counts|manifest_required|write_config|require_crons_paused)\b/);
      expect(confirm, `${step}: falta rb_confirm_window`).toBeGreaterThan(-1);
      expect(confirm, `${step}: usa el destino antes de pedir la frase`).toBeLessThan(firstUse);
    }
  });
});

describe("producción: evidencia técnica del pg_dump antes del reset (rb_require_prod_dump)", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "etl-dump-"));
  const file = (name: string, content: Buffer, ageHours = 0) => {
    const f = path.join(tmp, name); writeFileSync(f, content);
    if (ageHours) { const t = new Date(Date.now() - ageHours * 3600_000); utimesSync(f, t, t); }
    return posix(f);
  };
  const header = Buffer.from("--\n-- PostgreSQL database dump\n--\n");
  const footer = Buffer.from("\n--\n-- PostgreSQL database dump complete\n--\n");
  const big = (withHeader: boolean, withFooter = withHeader) => Buffer.concat([withHeader ? header : Buffer.from("no es un dump\n"), Buffer.alloc(1_300_000, 97), withFooter ? footer : Buffer.alloc(0)]);
  const check = (dump: string | null) => withLib(`rb_require_prod_dump; echo DUMP_OK`, dump === null ? {} : { ETL_PROD_DUMP: dump });

  it.skipIf(!hasBash)("exige un respaldo que exista, pese más de 1 MB, sea de las últimas 48 h y sea legible; registra tamaño y SHA-256", () => {
    expect(check(null).code).not.toBe(0);                                                       // sin ruta y sin respuesta
    expect(check(posix(path.join(tmp, "no-existe.dump"))).out).toMatch(/no existe el respaldo/);
    expect(check(file("chico.dump", Buffer.from("x".repeat(100)))).out).toMatch(/menos de 1 MB/);
    expect(check(file("viejo.dump", big(true), 72)).out).toMatch(/más de 48 horas/);
    expect(check(file("basura.dump", big(false))).out).toMatch(/no es legible/);
    // Review de Codex: un SQL plano con la cabecera de pg_dump pero SIN su marca final es un volcado cortado y no se acepta.
    expect(check(file("truncado.sql", big(true, false))).out).toMatch(/parece truncado/);
    const ok = check(file("bueno.sql", big(true)));
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/respaldo de producción: bueno\.sql · \d+ bytes · SQL plano completo \(cabecera y marca final\) · sha256 [0-9a-f]{16}…/);
    expect(ok.out).toContain("DUMP_OK");
  });

  it("10-reset lo exige en producción antes de la frase del reset, y rechaza un .env que defina la connection string", () => {
    const reset = read("10-reset.sh");
    expect(reset.indexOf("rb_require_prod_dump")).toBeGreaterThan(reset.indexOf('if [[ "$ENV_NAME" == "production" ]]'));
    expect(reset.indexOf("rb_require_prod_dump")).toBeLessThan(reset.indexOf('rb_confirm "RESET PRODUCCION'));
    expect(reset).toContain("(SUPABASE_DB_URL|DB_URL)=");
    expect(reset.indexOf("(SUPABASE_DB_URL|DB_URL)=")).toBeLessThan(reset.indexOf('bash "$REPO_ROOT/supabase/tests/local/reset-desde-cero.sh"'));
  });
});

describe("producción: el vínculo de la CLI vuelve a su valor anterior (rb_restore_link)", () => {
  // `supabase` de juguete: registra los argumentos y mantiene supabase/.temp/project-ref como lo haría la CLI.
  const setup = (linked: string | null, fail = false) => {
    const t = mkdtempSync(path.join(os.tmpdir(), "etl-link-"));
    const bin = path.join(t, "bin"); mkdirSync(bin);
    writeFileSync(path.join(bin, "supabase"), `#!/usr/bin/env bash\necho "$@" >> "${posix(t)}/llamadas.log"\n${fail ? "exit 1\n" : ""}case "$1" in\n  link) mkdir -p supabase/.temp; printf '%s' "$3" > supabase/.temp/project-ref ;;\n  unlink) rm -f supabase/.temp/project-ref ;;\nesac\n`);
    chmodSync(path.join(bin, "supabase"), 0o755);
    const proj = path.join(t, "proj"); mkdirSync(path.join(proj, "supabase", ".temp"), { recursive: true });
    if (linked) writeFileSync(path.join(proj, "supabase", ".temp", "project-ref"), linked);
    const run = (prev: string, env: Record<string, string> = {}) => withLib(`B="$(command -v cygpath >/dev/null 2>&1 && cygpath -u "${posix(bin)}" || echo "${posix(bin)}")"; export PATH="$B:$PATH"; [ "$(command -v supabase)" = "$B/supabase" ] || { echo "FALTA_SUPABASE_FALSO"; exit 9; }; cd "${posix(proj)}"; rb_restore_link "${prev}"; echo "RC=$?"; if [ -e supabase/.temp/project-ref ]; then echo "VINCULO=$(cat supabase/.temp/project-ref)"; else echo "VINCULO=ninguno"; fi`, env);
    const calls = () => { const f = path.join(t, "llamadas.log"); return existsSync(f) ? readFileSync(f, "utf8").trim() : ""; };
    return { run, calls };
  };

  it.skipIf(!hasBash)("restaura el ref anterior, retira el vínculo si no había uno, no hace nada si ya coincide y respeta --dry-run", () => {
    const a = setup(PROD); const r1 = a.run(TEST);
    expect(r1.out).toContain(`VINCULO=${TEST}`); expect(a.calls()).toBe(`link --project-ref ${TEST}`);
    const b = setup(PROD); const r2 = b.run("");
    expect(r2.out).toContain("VINCULO=ninguno"); expect(b.calls()).toBe("unlink");
    const c = setup(TEST); c.run(TEST); expect(c.calls()).toBe("");
    const d = setup(PROD); d.run(TEST, { DRY_RUN: "1" }); expect(d.calls()).toBe("");
  });

  it.skipIf(!hasBash)("si la CLI falla avisa con la orden manual y NO cambia el código de salida (se usa en un trap EXIT)", () => {
    const e = setup(PROD, true); const r = e.run(TEST);
    expect(r.out).toContain("RC=0");
    expect(r.out).toMatch(/no se pudo restaurar el vínculo de la CLI/);
  });

  it("10-reset y 11-recover la instalan con trap EXIT solo en producción", () => {
    expect(read("10-reset.sh")).toMatch(/prev_link="\$\(rb_linked_ref \|\| true\)"\r?\n\s+trap 'rb_restore_link "\$prev_link"' EXIT/);
    expect(read("11-recover-reset.sh")).toMatch(/if \[\[ "\$ENV_NAME" == "production" \]\]; then prev_link="\$linked"; trap 'rb_restore_link "\$prev_link"' EXIT; fi/);
  });
});

describe("producción: nada se hereda de la terminal que cambie el destino ni el snapshot", () => {
  it.skipIf(!hasBash)("--env=production y --run-id=… (con signo igual) se rechazan, y ENV_NAME/RUN_ID exportados no se leen", () => {
    expect(withLib("rb_parse_args --env=production --run-id p001").code).not.toBe(0);
    expect(withLib("rb_parse_args --env=production --run-id p001").out).toMatch(/con espacio, no con signo igual/);
    expect(withLib("rb_parse_args --env production --run-id=p001").code).not.toBe(0);
    expect(withLib(`echo "$ENV_NAME|$RUN_ID"`, { ENV_NAME: "production", RUN_ID: "zzzz" }).out.trim()).toBe("test|0001");
  });

  it.skipIf(!hasBash)("la contraseña temporal del admin heredada se descarta en producción si no está etiquetada para el destino", () => {
    const keep = (env: string, ref: string, tag: string | null) => withLib(`ENV_NAME=${env}; PROJECT_REF=${ref}; ADMIN_TEMP_PASSWORD=una-clave-larga-1; ${tag === null ? "unset ETL_ADMIN_PASSWORD_TARGET" : `ETL_ADMIN_PASSWORD_TARGET=${tag}`}; rb_scope_admin_password; echo "[\${ADMIN_TEMP_PASSWORD:-}]"`).out.trim().split("\n").pop();
    expect(keep("production", PROD, null)).toBe("[]");        // sin etiqueta: producción la descarta
    expect(keep("production", PROD, TEST)).toBe("[]");        // etiquetada para Test
    expect(keep("production", PROD, PROD)).toBe("[una-clave-larga-1]");
    expect(keep("test", TEST, null)).toBe("[una-clave-larga-1]");   // Test conserva su comportamiento de siempre
    expect(keep("test", TEST, PROD)).toBe("[]");              // pero tampoco reutiliza la de otro proyecto
  });

  it.skipIf(!hasBash)("libpq: PGSERVICE, PGSERVICEFILE y PGHOSTADDR heredados se borran al preparar el destino (y en el psql de las consolas)", () => {
    expect(read("lib.sh")).toContain("unset PGSERVICE PGSERVICEFILE PGHOSTADDR");
    expect(readFileSync(path.resolve(__dirname, "../fase1-db.mjs"), "utf8")).toContain('for (const name of ["PGSERVICE", "PGSERVICEFILE", "PGHOSTADDR"]) delete out[name];');
  });

  it("producción solo se carga con los snapshots aprobados (existen en el repo) y rb_write_config lo comprueba antes de escribir", () => {
    const lb = read("lib.sh");
    for (const name of ["PROD_SNAPSHOT_F2", "PROD_SNAPSHOT_F3"]) {
      const snap = new RegExp(`${name}="([A-Za-z0-9_]+)"`).exec(lb)?.[1] ?? "";
      expect(existsSync(path.resolve(__dirname, `../snapshots/${snap}.json`)), `${name}=${snap}`).toBe(true);
    }
    expect(lb).toMatch(/PROD_SNAPSHOT_F3="[A-Za-z0-9_]*_d41_legacy_total_v2"/);
  });

  it.skipIf(!hasBash)("rb_write_config en producción rechaza una configuración base de otro snapshot, sin escribir nada", () => {
    const t = mkdtempSync(path.join(os.tmpdir(), "etl-snap-"));
    const base = path.join(t, "base.json"); writeFileSync(base, JSON.stringify({ snapshot: "TimeControlDB_20261106_1600_d41_legacy_total_v1" }));
    const run = (phase: 2 | 3) => withLib(`ENV_NAME=production; RUN_ID=zz${phase}; PROJECT_REF=${PROD}; export BASE_F${phase}_CONFIG="${posix(base)}"; rb_write_config ${phase}`);
    for (const phase of [2, 3] as const) {
      const r = run(phase);
      expect(r.code, `F${phase}`).not.toBe(0);
      expect(r.out).toMatch(/producción solo se carga con el snapshot TimeControlDB_20261106_1600_d41/);
      expect(existsSync(path.resolve(__dirname, `../fase${phase}.production-zz${phase}.config.json`))).toBe(false);
    }
  });
});

describe("producción: comprobaciones de contrato antes de cargar", () => {
  it("40-f3 verifica que chk_engagements_legacy_approval admita las funciones 0, 2 y 3 antes de escribir cualquier configuración o bloque", () => {
    const f3 = read("40-f3.sh");
    expect(f3).toContain("ARRAY[0, 2, 3]");
    expect(f3).toContain("rb_manifest_f3 f3.administrativeByPracticeFunction");   // del manifiesto de F3, no del de F2
    expect(f3).not.toContain("rb_manifest f3.administrativeByPracticeFunction");
    expect(f3.indexOf("ARRAY[0, 2, 3]")).toBeLessThan(f3.indexOf("rb_write_config 3"));
    // El texto que compara es el que normaliza Postgres a partir de la migración (funcion IN → = ANY (ARRAY[...])).
    const migration = readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20251204000002_cero_02_functions_tables_views.sql"), "utf8");
    expect(migration).toContain("COALESCE(funcion, -1) = ANY (ARRAY[0, 2, 3])");
  });

  it.skipIf(!hasBash)("rb_manifest_f3 lee el manifiesto de la configuración base de F3 y no el de F2 (en producción son distintos y solo el de F3 declara la clasificación)", () => {
    const t = mkdtempSync(path.join(os.tmpdir(), "etl-man-"));
    const cfg = (name: string, snapshot: string) => { const f = path.join(t, name); writeFileSync(f, JSON.stringify({ snapshot })); return posix(f); };
    const f2 = cfg("f2.json", "TimeControlDB_20261106_1600_d41");
    const f3v2 = cfg("f3v2.json", "TimeControlDB_20261106_1600_d41_legacy_total_v2");
    const f3v1 = cfg("f3v1.json", "TimeControlDB_20261106_1600_d41_legacy_total_v1");
    const read = (fn: string, f3: string) => withLib(`export BASE_F2_CONFIG="${f2}" BASE_F3_CONFIG="${f3}"; echo "[$(${fn} f3.administrativeByPracticeFunction)]"`).out.trim().split("\n").pop();
    expect(read("rb_manifest", f3v2)).toBe("[]");                          // el defecto: leer el manifiesto de F2 devuelve vacío y la comprobación se salta
    expect(read("rb_manifest_f3", f3v2)).toMatch(/^\[\{.*\}\]$/);          // el de F3 sí declara los 9 grupos
    expect(read("rb_manifest_f3", f3v1)).toBe("[]");                       // un manifiesto anterior no la declara: no se exige la constraint nueva
  });

  it("el pre-vuelo no depende del código de salida de mapfile (siempre 0): captura la salida de node y falla si node falla", () => {
    const pre = read("00-preflight.sh");
    expect(pre).toContain('pf_list="$(PF_F2=');
    expect(pre).toMatch(/\)" \|\| rb_die "no se pudieron leer las configuraciones base locales/);
    expect(pre).toContain('mapfile -t files <<< "$pf_list"');
    expect(pre).not.toMatch(/mapfile -t files < <\(/);
  });
});

// Reviews de Codex (PR #428, 18/11/2026): la guarda de código debe rechazar también lo que no está versionado, y una anon key opaca (sb_publishable_…) no se puede validar por claim.
describe("producción: archivos sin versionar que el reset aplicaría", () => {
  const g = "git -c user.name=t -c user.email=t@t";
  const sh = (cmd: string, cwd: string) => execFileSync("bash", ["-c", cmd], { cwd, stdio: "pipe" }).toString();
  const makeRepo = () => {
    const t = mkdtempSync(path.join(os.tmpdir(), "etl-untracked-"));
    sh(`git init -q --bare remote.git && git clone -q remote.git a 2>/dev/null && cd a && git checkout -q -b feat/ETL && mkdir -p scripts/etl supabase/tests/local supabase/migrations && echo 1 > scripts/etl/x.mjs && echo 1 > supabase/migrations/1.sql && git add . && ${g} commit -qm 1 && git push -q origin HEAD:main && git push -q origin HEAD:development && git push -q origin HEAD:feat/ETL`, t);
    return posix(path.join(t, "a"));
  };
  const gate = (repo: string) => withLib(`cd "${repo}"; rb_production_code_gate; echo GATE_OK`);

  it.skipIf(!hasBash)("una migración o un helper nuevos sin versionar bloquean (db reset --linked los aplicaría); un archivo ignorado por git, como las configuraciones privadas, no", () => {
    const repo = makeRepo();
    expect(gate(repo).out).toContain("GATE_OK");
    sh("echo 2 > supabase/migrations/2.sql", repo);
    const migration = gate(repo);
    expect(migration.code).not.toBe(0);
    expect(migration.out).toMatch(/archivos sin versionar en scripts\/etl o supabase\//);
    sh("rm supabase/migrations/2.sql && echo 1 > supabase/tests/local/seed-extra.sql", repo);
    expect(gate(repo).code).not.toBe(0);
    sh("rm supabase/tests/local/seed-extra.sql && echo 1 > scripts/etl/nuevo.mjs", repo);
    expect(gate(repo).code).not.toBe(0);
    sh("rm scripts/etl/nuevo.mjs", repo);
    // Las configuraciones privadas que genera el runbook (scripts/etl/*.config.json) están en .gitignore: no cuentan.
    sh(`echo 'scripts/etl/*.config.json' > .gitignore && git add .gitignore && ${g} commit -qm ignore && git push -q origin HEAD:feat/ETL && echo '{}' > scripts/etl/fase2.production-p001.config.json`, repo);
    expect(gate(repo).out).toContain("GATE_OK");
  });

  it("el pre-vuelo de producción avisa de lo mismo antes del paso 10", () => {
    const pre = read("00-preflight.sh");
    expect(pre).toContain("rb_untracked_code_guard");                                                    // el 00 usa la función compartida (E-22), que contiene la misma comprobación
    expect(read("lib.sh")).toContain('git ls-files --others --exclude-standard -- scripts/etl supabase');
    expect(read("lib.sh").match(/git ls-files --others --exclude-standard -- scripts\/etl supabase/g)).toHaveLength(2);   // la guarda de código de producción y la compartida
  });
});

describe("producción: la anon key opaca se verifica contra el endpoint de Auth del proyecto (rb_verify_public_key)", () => {
  // execFileSync bloquearía el bucle de eventos y el servidor de la prueba no podría responder: aquí bash corre en un proceso asíncrono.
  const runAsync = (script: string) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile("bash", ["-c", `exec 2>&1; source "${lib}"; PROJECT_REF=${PROD}; ${script}`], { env: process.env }, (error, stdout) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1) : 0;
      resolve({ code, out: String(stdout) });
    });
  });
  const serve = (status: number) => new Promise<{ url: string; seen: string[]; close: () => Promise<void> }>((resolve) => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => { seen.push(`${req.url}|${String(req.headers.apikey ?? "")}`); res.statusCode = status; res.end("{}"); });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => { server.close(() => r()); }) });
    });
  });
  const probe = async (status: number) => {
    const srv = await serve(status);
    try { const r = await runAsync(`rb_verify_public_key "${srv.url}" "sb_publishable_clave-de-prueba"`); return { ...r, seen: srv.seen }; } finally { await srv.close(); }
  };

  it.skipIf(!hasBash)("200 la acepta (y se consulta /auth/v1/settings con la cabecera apikey); 401/403 la rechazan como de otro proyecto; 5xx o sin respuesta no se dan por buenas; la clave nunca se imprime", async () => {
    const ok = await probe(200);
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/anon key pública aceptada/);
    expect(ok.seen).toEqual(["/auth/v1/settings|sb_publishable_clave-de-prueba"]);
    for (const status of [401, 403]) {
      const bad = await probe(status);
      expect(bad.code, String(status)).not.toBe(0);
      expect(bad.out).toMatch(/NO es válida para xcdcxtduotwgwmhxvsiz/);
    }
    const down = await probe(503);
    expect(down.code).not.toBe(0);
    expect(down.out).toMatch(/no se pudo verificar la anon key/);
    const srv = await serve(200); const url = srv.url; await srv.close();   // puerto cerrado: conexión rechazada
    const refused = await runAsync(`rb_verify_public_key "${url}" "sb_publishable_clave-de-prueba"`);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toMatch(/no se pudo verificar la anon key/);
    for (const r of [ok, down, refused]) expect(r.out).not.toContain("sb_publishable_clave-de-prueba");
  }, 60_000);

  it("rb_setup_env la ejecuta en producción justo después de comprobar el claim, y la clave viaja por el entorno, no por argv", () => {
    const lb = read("lib.sh");
    const call = 'if [[ "$ENV_NAME" == "production" ]]; then rb_verify_public_key "$SUPABASE_URL" "$SUPABASE_ANON_KEY"; fi';
    expect(lb).toContain(call);
    expect(lb.indexOf(call)).toBeGreaterThan(lb.indexOf("    rb_check_anon_key_ref\n") === -1 ? lb.indexOf("    rb_check_anon_key_ref\r\n") : lb.indexOf("    rb_check_anon_key_ref\n"));
    const fn = /rb_verify_public_key\(\) \{[\s\S]*?\r?\n\}/.exec(lb)?.[0] ?? "";
    expect(fn).toContain('BASE_URL="$1" KEY="$2" node -e');
    // Windows + Node 24: process.exit() dentro del then revienta con UV_HANDLE_CLOSING contra la red real (no se reproduce con un servidor local, por eso se vigila aquí).
    expect(fn).not.toContain("process.exit(");
    expect(fn).toContain("process.exitCode");
    expect(fn).not.toMatch(/node -e '[\s\S]*\$2[\s\S]*' (\$|")/);
  });
});

// Reviews de Codex (PR #428, 18/11/2026, tanda 3): service_role opaca, respaldo completo y dependencias dentro de la guarda de código.
describe("producción: la service_role opaca se verifica contra la Admin API del proyecto (rb_verify_service_key)", () => {
  const runAsync = (script: string) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile("bash", ["-c", `exec 2>&1; source "${lib}"; PROJECT_REF=${PROD}; ${script}`], { env: process.env }, (error, stdout) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1) : 0;
      resolve({ code, out: String(stdout) });
    });
  });
  const serve = (status: number) => new Promise<{ url: string; seen: string[]; close: () => Promise<void> }>((resolve) => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => { seen.push(`${req.method} ${req.url}|${String(req.headers.apikey ?? "")}|${String(req.headers.authorization ?? "")}`); res.statusCode = status; res.end("{}"); });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => { server.close(() => r()); }) });
    });
  });
  const KEY = "sb_secret_clave-de-prueba";
  const probe = async (status: number) => {
    const srv = await serve(status);
    try { const r = await runAsync(`rb_verify_service_key "${srv.url}" "${KEY}"`); return { ...r, seen: srv.seen }; } finally { await srv.close(); }
  };

  it.skipIf(!hasBash)("404 (usuario inexistente) y 200 la aceptan; 401/403 la rechazan; 5xx o sin respuesta no se dan por buenas; pide un uuid inexistente (sin datos de nadie) y no imprime la clave", async () => {
    const ok = await probe(404);
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/service_role key aceptada/);
    expect(ok.seen).toEqual([`GET /auth/v1/admin/users/00000000-0000-0000-0000-000000000000|${KEY}|Bearer ${KEY}`]);
    expect((await probe(200)).code).toBe(0);
    for (const status of [401, 403]) {
      const bad = await probe(status);
      expect(bad.code, String(status)).not.toBe(0);
      expect(bad.out).toMatch(/service_role key NO es válida para xcdcxtduotwgwmhxvsiz/);
    }
    const down = await probe(502);
    expect(down.code).not.toBe(0);
    expect(down.out).toMatch(/no se pudo verificar la service_role key/);
    const srv = await serve(404); const url = srv.url; await srv.close();
    const refused = await runAsync(`rb_verify_service_key "${url}" "${KEY}"`);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toMatch(/no se pudo verificar la service_role key/);
    for (const r of [ok, down, refused]) expect(r.out).not.toContain(KEY);
  }, 60_000);

  it("rb_setup_env la ejecuta en producción ANTES de etiquetar la clave para el proyecto, y solo para la service_role que se acaba de pedir", () => {
    const lb = read("lib.sh");
    const call = 'if [[ "$ENV_NAME" == "production" ]]; then rb_verify_service_key "$SUPABASE_URL" "$SUPABASE_SERVICE_ROLE_KEY"; fi';
    expect(lb).toContain(call);
    expect(lb.indexOf(call)).toBeGreaterThan(lb.indexOf('rb_check_key_ref "service_role key" "$SUPABASE_SERVICE_ROLE_KEY"'));
    expect(lb.indexOf(call)).toBeLessThan(lb.indexOf('export ETL_SERVICE_KEY_TARGET="$PROJECT_REF"'));
    const fn = /rb_verify_service_key\(\) \{[\s\S]*?\r?\n\}/.exec(lb)?.[0] ?? "";
    expect(fn).toContain('BASE_URL="$1" KEY="$2" node -e');
    // Windows + Node 24: process.exit() dentro del then revienta con UV_HANDLE_CLOSING contra la red real (no se reproduce con un servidor local, por eso se vigila aquí).
    expect(fn).not.toContain("process.exit(");
    expect(fn).toContain("process.exitCode");
  });
});

describe("producción: el respaldo se lee entero y las dependencias entran en la guarda de código", () => {
  it("un respaldo custom/directory se lee completo con pg_restore (no solo el índice) y un SQL plano exige la marca final de pg_dump", () => {
    const lb = read("lib.sh");
    expect(lb).toContain('pg_restore --list "$dump"');
    expect(lb).toContain('pg_restore -f - "$dump" >/dev/null 2>&1 || rb_die "pg_restore no pudo leer el respaldo completo');
    expect(lb.indexOf('pg_restore -f - "$dump"')).toBeGreaterThan(lb.indexOf('pg_restore --list "$dump"'));
    expect(lb).toContain('tail -c 8192 "$dump" | grep -q "PostgreSQL database dump complete"');
  });

  const g = "git -c user.name=t -c user.email=t@t";
  const sh = (cmd: string, cwd: string) => execFileSync("bash", ["-c", cmd], { cwd, stdio: "pipe" }).toString();
  it.skipIf(!hasBash)("un cambio en package.json o package-lock.json en la rama que corre (aunque scripts/etl y supabase coincidan con la referencia) bloquea la guarda", () => {
    const t = mkdtempSync(path.join(os.tmpdir(), "etl-deps-"));
    sh(`git init -q --bare remote.git && git clone -q remote.git a 2>/dev/null && cd a && git checkout -q -b feat/ETL && mkdir -p scripts/etl supabase && echo 1 > scripts/etl/x.mjs && echo 1 > supabase/s.sql && echo '{"dependencies":{"@supabase/supabase-js":"2.90.1"}}' > package.json && echo '{"lockfileVersion":3}' > package-lock.json && git add . && ${g} commit -qm 1 && git push -q origin HEAD:main && git push -q origin HEAD:feat/ETL`, t);
    const repo = posix(path.join(t, "a"));
    const gate = () => withLib(`cd "${repo}"; rb_production_code_gate; echo GATE_OK`);
    expect(gate().out).toContain("GATE_OK");
    sh(`echo '{"dependencies":{"@supabase/supabase-js":"9.9.9"}}' > package.json && git add . && ${g} commit -qm 2 && git push -q origin HEAD:feat/ETL`, repo);
    const manifest = gate();
    expect(manifest.code).not.toBe(0);
    expect(manifest.out).toMatch(/package\.json difiere de origin\/main/);
    sh(`git checkout -q HEAD~1 -- package.json && echo '{"lockfileVersion":4}' > package-lock.json && git add . && ${g} commit -qm 3 && git push -q origin HEAD:feat/ETL`, repo);
    const lock = gate();
    expect(lock.code).not.toBe(0);
    expect(lock.out).toMatch(/package-lock\.json difiere de origin\/main/);
  });
});

// Review de Codex (PR #428, 18/11/2026, tanda 4): ningún paso que borra en producción puede ejecutarse sin la evidencia del respaldo.
describe("producción: los pasos que borran exigen la evidencia del respaldo", () => {
  const code = (step: string) => read(step).split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");

  it("la recuperación §6.1 exige el respaldo en producción, después de la frase de ventana y antes de cualquier escritura", () => {
    const recover = code("11-recover-reset.sh");
    const call = 'if [[ "$ENV_NAME" == "production" ]]; then rb_require_prod_dump; fi';
    expect(recover).toContain(call);
    expect(recover.indexOf(call)).toBeGreaterThan(recover.search(/^rb_confirm_window\s*$/m));
    for (const write of ["DROP SEQUENCE", "supabase db push", "DELETE FROM auth.users", "supabase link"]) {
      expect(recover.indexOf(call), write).toBeLessThan(recover.indexOf(write));
    }
  });

  it("contrato: todo paso del runbook que borra datos o cuentas en producción llama a rb_require_prod_dump", () => {
    const destructive = readdirSync(dir).filter((name) => /^\d\d-.*\.sh$/.test(name)).filter((name) => /DROP SEQUENCE|DELETE FROM auth\.users|db reset|reset-desde-cero\.sh/.test(code(name)));
    expect(destructive.sort()).toEqual(["10-reset.sh", "11-recover-reset.sh"]);
    for (const step of destructive) expect(code(step), step).toContain("rb_require_prod_dump");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Ajuste contractual (pasos 60–85, plan_v2.md §9 T8): ventana y ref de los tres ambientes. Se ejecutan los scripts REALES con dobles de las consolas (ajuste-runbook-harness.ts):
// la consola doble registra qué ventana, qué ref y qué habilitación de producción recibió cada orden. La guarda de código y la verificación de la anon key de producción se
// sustituyen en el arnés (tienen sus propias pruebas arriba); la frase de ventana y el resto de rb_setup_env son los reales.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
describe.skipIf(!hasGitBash)("ajuste contractual: la ventana y el ref de local, Test y producción en los pasos que escriben", () => {
  const today = () => localIsoDate();
  const apply = (inst: ReturnType<typeof makeInstall>) => inst.calls().filter((c) => c.cmd === "apply" && c.args.includes("commit"));

  it("Test: sin «VENTANA <ref de Test>» ningún paso que escribe toca la consola; con ella, la consola recibe el ref de Test y no la habilitación de producción", () => {
    const inst = makeInstall(); inst.seed("test", "t1");
    const [approve, commit] = lotPhrases(inst, "test", "t1", "65-A");
    const run = (input: string, extra: { args?: string[]; vars?: Record<string, string> } = {}) => inst.run("65-ajuste-honorarios.sh", { env: "test", run: "t1", args: ["--lot", "A", ...(extra.args ?? [])], input, vars: extra.vars });
    for (const wrong of ["", `VENTANA ${REFS.production}`, `PRODUCCION ${REFS.production} ${today()} t1`, "VENTANA", `VENTANA  ${REFS.test}`, `ventana ${REFS.test}`, "SIGUE"]) {
      const r = run(`${wrong}\n${approve}\n${commit}\n`);
      expect(r.code, JSON.stringify(wrong)).not.toBe(0);
      expect(r.out).toContain(`Escriba exactamente: VENTANA ${REFS.test}`);
    }
    expect(inst.keys()).toEqual([]);
    // una ventana de otra terminal (variable heredada) no sustituye a la frase
    const inherited = run("\n", { vars: { ETL_AJUSTE_WINDOW_CONFIRMED: REFS.test, ETL_F3_WINDOW_CONFIRMED: REFS.test } });
    expect(inherited.code).not.toBe(0); expect(inst.keys()).toEqual([]);
    const ok = run(`VENTANA ${REFS.test}\n${approve}\n${commit}\n`);
    expect(ok.code, ok.out).toBe(0);
    expect(inst.keys()).toEqual(["accept:65-A", "sql:65-A", "apply:rollback:65-A", "apply:commit:65-A", "apply:repeat:65-A"]);
    for (const call of inst.calls()) { expect(call.env).toBe("test"); expect(call.run).toBe("t1"); expect(call.enable).toBeNull(); expect(call.state).toMatch(/test-t1[\\/]ajuste$/); }
    expect(apply(inst)[0].window).toBe(REFS.test);
    expect(inst.readLog("gate.log")).not.toContain("GATE");                           // la guarda de código es solo de producción
  }, 300_000);

  it("producción: «PRODUCCION <ref> <AAAA-MM-DD> <run-id>» exacta y, antes de pedirla, la guarda de código; la consola recibe el ref de producción y la habilitación", () => {
    const inst = makeInstall(); inst.seed("production", "p001");
    const [approve, commit] = lotPhrases(inst, "production", "p001", "65-A");
    const phrase = `PRODUCCION ${REFS.production} ${today()} p001`;
    const run = (input: string, extra: { vars?: Record<string, string> } = {}) => inst.run("65-ajuste-honorarios.sh", { env: "production", run: "p001", args: ["--lot", "A"], input, vars: extra.vars });
    for (const wrong of ["", `VENTANA ${REFS.production}`, `PRODUCCION ${REFS.production} 2020-01-01 p001`, `PRODUCCION ${REFS.production} ${today()} p002`, `PRODUCCION ${REFS.test} ${today()} p001`, `PRODUCCION ${REFS.production} ${today()}`, phrase.toLowerCase(), "SIGUE"]) {
      const r = run(`${wrong}\n${approve}\n${commit}\n`);
      expect(r.code, JSON.stringify(wrong)).not.toBe(0);
      expect(r.out).toContain(`Escriba exactamente: ${phrase}`);
    }
    expect(inst.keys()).toEqual([]);
    expect(inst.readLog("gate.log")).toContain("GATE");                              // la guarda de código corre antes de la frase, aunque la frase sea equivocada
    // ni la habilitación ni la ventana heredadas de otra terminal habilitan nada sin la frase
    const inherited = run("\n", { vars: { ETL_PRODUCTION_ENABLE: `${REFS.production}|p001|${today()}`, ETL_AJUSTE_WINDOW_CONFIRMED: REFS.production } });
    expect(inherited.code).not.toBe(0); expect(inst.keys()).toEqual([]);
    const ok = run(`${phrase}\n${approve}\n${commit}\n`);
    expect(ok.code, ok.out).toBe(0);
    expect(inst.keys()).toEqual(["accept:65-A", "sql:65-A", "apply:rollback:65-A", "apply:commit:65-A", "apply:repeat:65-A"]);
    for (const call of inst.calls()) { expect(call.env).toBe("production"); expect(call.run).toBe("p001"); expect(call.enable).toBe(`${REFS.production}|p001|${today()}`); expect(call.state).toMatch(/production-p001[\\/]ajuste$/); }
    expect(apply(inst)[0].window).toBe(REFS.production);
  }, 300_000);

  it("local: no pide frase, no ejecuta la guarda de código y la consola recibe el ref «local» sin habilitación de producción", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const r = inst.run("65-ajuste-honorarios.sh", { env: "local", run: "e1", args: ["--yes-local", "--lot", "A"] });
    expect(r.code, r.out).toBe(0);
    for (const call of inst.calls()) { expect(call.env).toBe("local"); expect(call.enable).toBeNull(); }
    expect(apply(inst)[0].window).toBe("local");
    expect(inst.readLog("gate.log")).toBe("");
  }, 120_000);

  it("ref vetado o cruzado: la connection string o el archivo de claves de otro ambiente detienen el paso antes de la guarda y de cualquier orden", () => {
    // Test con la connection string de producción (y al revés): el ref de la cadena debe ser el del destino
    for (const [env, run, dbRef, expected] of [["test", "t1", REFS.production, /no contiene el ref de test/], ["production", "p001", REFS.test, /no contiene el ref de production/]] as const) {
      const inst = makeInstall(); inst.seed(env, run);
      const r = inst.run("65-ajuste-honorarios.sh", { env, run, dbRef, input: "x\n" });
      expect(r.code, env).not.toBe(0); expect(r.out, env).toMatch(expected);
      expect(inst.keys(), env).toEqual([]); expect(inst.readLog("gate.log"), env).not.toContain("GATE");
    }
    // El archivo de claves de producción que nombra el ref de Test apunta a otro proyecto
    const inst = makeInstall(); inst.seed("production", "p001");
    const crossed = path.join(inst.root, ".env.production.cruzado"); writeFileSync(crossed, `VITE_SUPABASE_URL=https://${REFS.test}.supabase.co\nVITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_prueba\n`);
    const r = inst.run("60-ajuste-preflight.sh", { env: "production", run: "p001", vars: { ETL_PROD_ENV_FILE: crossed }, input: "x\n" });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/contiene el ref de Test/); expect(inst.keys()).toEqual([]);
    // Un ref de Lovable o de producción en --env test queda vetado por rb_setup_env (el ref del destino es fijo en lib.sh)
    const lib = readFileSync(path.join(dir, "lib.sh"), "utf8");
    expect(lib).toContain('VETOED_REFS=("$PROD_REF" "$LOVABLE_REF")'); expect(lib).toContain('PROD_VETOED_REFS=("$TEST_REF" "$LOVABLE_REF")');
  }, 240_000);

  it("60 y 85: Test y local no piden frase; producción pide la de ventana (y su guarda) porque la consola exige la habilitación hasta para leer", () => {
    const inst = makeInstall(); inst.writeF3Config("test", "t1");
    const legacyTest = path.join(inst.root, "legacy-test.json"); writeFileSync(legacyTest, '{"environment":"local"}');           // E-21: fuera de local la línea base legacy es obligatoria en el 60
    const testRun = inst.run("60-ajuste-preflight.sh", { env: "test", run: "t1", input: "", vars: { ETL_BASELINE_FINGERPRINT: posix(legacyTest) } });
    expect(testRun.code, testRun.out).toBe(0);
    expect(inst.keys()).toEqual(["fase3 fingerprint", "fingerprint-diff", "snapshot", "preflight", "expected"]);
    for (const call of inst.calls()) { expect(call.enable).toBeNull(); expect(call.window).toBe(call.cmd.startsWith("fase3") ? REFS.test : null); }   // lectura: no se exporta la ventana del ajuste (la huella de F3 declara la suya solo para esa orden)
    expect(inst.readLog("gate.log")).not.toContain("GATE");
    // producción sin frase: la consola no se toca
    const prod = makeInstall(); prod.writeF3Config("production", "p001");
    const legacyProd = path.join(prod.root, "legacy-prod.json"); writeFileSync(legacyProd, '{"environment":"local"}');
    const denied = prod.run("60-ajuste-preflight.sh", { env: "production", run: "p001", input: "\n", vars: { ETL_BASELINE_FINGERPRINT: posix(legacyProd) } });
    expect(denied.code).not.toBe(0); expect(prod.keys()).toEqual([]); expect(prod.readLog("gate.log")).toContain("GATE");
    // producción con la frase: la consola recibe la habilitación y NO la ventana del ajuste (60 no escribe)
    const ok = prod.run("60-ajuste-preflight.sh", { env: "production", run: "p001", input: `PRODUCCION ${REFS.production} ${today()} p001\n`, vars: { ETL_AJUSTE_WINDOW_CONFIRMED: REFS.production, ETL_BASELINE_FINGERPRINT: posix(legacyProd) } });
    expect(ok.code, ok.out).toBe(0);
    for (const call of prod.calls()) { expect(call.enable).toBe(`${REFS.production}|p001|${today()}`); expect(call.window).toBe(call.cmd.startsWith("fase3") ? REFS.production : null); }
    // 85 en producción: misma regla, con la línea base legacy y (E-33) la referencia contractual aprobada, ambas obligatorias
    const close = makeInstall(); close.writeF3Config("production", "p001");
    const legacy = path.join(close.root, "legacy.json"); writeFileSync(legacy, '{"environment":"local"}');
    const contractual = path.join(close.root, "contractual-aprobada.json"); writeFileSync(contractual, '{"environment":"local","marker":"contractual-fixture"}');   // referencia DE PRUEBA: no es ninguna línea base real
    const vars = { ETL_BASELINE_FINGERPRINT: posix(legacy), ETL_AJUSTE_CONTRACTUAL_BASELINE: posix(contractual) };
    const noPhrase = close.run("85-ajuste-cierre.sh", { env: "production", run: "p001", input: "\n", vars });
    expect(noPhrase.code).not.toBe(0); expect(close.keys()).toEqual([]);
    const closed = close.run("85-ajuste-cierre.sh", { env: "production", run: "p001", input: `PRODUCCION ${REFS.production} ${today()} p001\n`, vars });
    expect(closed.code, closed.out).toBe(0);
    expect(close.keys()).toEqual(["close", "fase3 fingerprint", "fingerprint-diff", "fingerprint-diff"]);                  // legacy (declarado) y contractual (estricto)
    const strict = close.calls().filter((c) => c.cmd === "fingerprint-diff").map((c) => c.args.includes("--strict"));
    expect(strict).toEqual([false, true]);
    for (const call of close.calls()) expect(call.enable).toBe(`${REFS.production}|p001|${today()}`);
    expect(readFileSync(legacy, "utf8")).toBe('{"environment":"local"}'); expect(readFileSync(contractual, "utf8")).toBe('{"environment":"local","marker":"contractual-fixture"}');
    // E-33: sin la referencia contractual, en producción el 85 no pasa de la validación inicial (antes de pedir la frase y de tocar la consola)
    const noRef = makeInstall(); noRef.writeF3Config("production", "p001");
    const legacy2 = path.join(noRef.root, "legacy.json"); writeFileSync(legacy2, '{"environment":"local"}');
    const missing = noRef.run("85-ajuste-cierre.sh", { env: "production", run: "p001", input: `PRODUCCION ${REFS.production} ${today()} p001\n`, vars: { ETL_BASELINE_FINGERPRINT: posix(legacy2) } });
    expect(missing.code).not.toBe(0); expect(missing.out).toMatch(/ETL_AJUSTE_CONTRACTUAL_BASELINE es obligatoria fuera de local/); expect(noRef.keys()).toEqual([]);
    // y si no coincide, el 85 falla aunque el cierre y la comparación con la legacy hayan pasado
    const mismatch = makeInstall(); mismatch.writeF3Config("production", "p001");
    const legacy3 = path.join(mismatch.root, "legacy.json"); writeFileSync(legacy3, '{"environment":"local"}'); const ref3 = path.join(mismatch.root, "contractual-aprobada.json"); writeFileSync(ref3, '{"environment":"local","marker":"otra"}');
    const bad = mismatch.run("85-ajuste-cierre.sh", { env: "production", run: "p001", input: `PRODUCCION ${REFS.production} ${today()} p001\n`, vars: { ETL_BASELINE_FINGERPRINT: posix(legacy3), ETL_AJUSTE_CONTRACTUAL_BASELINE: posix(ref3) }, behavior: { strictDiffCode: 2 } });
    expect(bad.code).not.toBe(0); expect(bad.out).toMatch(/NO coincide con la referencia contractual aprobada/); expect(readFileSync(ref3, "utf8")).toBe('{"environment":"local","marker":"otra"}');
  }, 360_000);

  it("producción: el candado de la consola (journal.lock) tampoco se ignora ni se retira", () => {
    const inst = makeInstall(); inst.seed("production", "p001");
    const lock = path.join(inst.ajusteOf("production", "p001"), "journal.lock"); writeFileSync(lock, "apply pid 7 2026-11-21T00:00:00.000Z");
    const r = inst.run("65-ajuste-honorarios.sh", { env: "production", run: "p001", args: ["--lot", "A"], input: `PRODUCCION ${REFS.production} ${today()} p001\n` });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/otro aplicador del ajuste en curso o uno terminó mal/);
    expect(inst.keys()).toEqual([]); expect(readFileSync(lock, "utf8")).toBe("apply pid 7 2026-11-21T00:00:00.000Z");
  }, 120_000);
});
