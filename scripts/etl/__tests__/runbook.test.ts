import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWN_REFS, localIsoDate } from "../fase1-db.mjs";

const dir = path.resolve(__dirname, "../runbook");
const scripts = readdirSync(dir).filter((name) => name.endsWith(".sh")).sort();
const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
const hasBash = (() => { try { execFileSync("bash", ["-c", "true"], { stdio: "ignore" }); return true; } catch { return false; } })();

describe("runbook ETL F1→F3: guardas estáticas", () => {
  it("existen los pasos 00–55, la biblioteca y el orquestador", () => {
    expect(scripts).toEqual(["00-preflight.sh", "10-reset.sh", "11-recover-reset.sh", "15-crones.sh", "20-f1.sh", "30-f2.sh", "35-bajas.sh", "40-f3.sh", "50-reconcile.sh", "55-asignaciones.sh", "lib.sh", "run.sh"]);
  });
  it.skipIf(!hasBash)("todos los scripts pasan bash -n", () => {
    for (const name of scripts) expect(() => execFileSync("bash", ["-n", path.join(dir, name)], { stdio: "pipe" }), name).not.toThrow();
  });
  it("el ref de Test del runbook es el de la consola y producción/Lovable están vetados", () => {
    const lib = read("lib.sh");
    expect(lib).toContain(`TEST_REF="${KNOWN_REFS.test}"`);
    expect(lib).toContain(`"${KNOWN_REFS.production}"`);
    expect(lib).toContain("ugqxfnrxvksiltwxzist");
    expect(lib).toMatch(/--env debe ser local, test o production/);
    expect(lib).toContain(`PROD_REF="${KNOWN_REFS.production}"`);
    for (const name of scripts.filter((s) => s !== "lib.sh")) expect(read(name), name).not.toContain(KNOWN_REFS.production);
  });
  // 18/11/2026: producción comparte los pasos de Test; la diferencia es la frase de habilitación. Una guarda que pregunte por «test» a secas
  // fallaría ABIERTA en producción (se saltaría la ventana y las pausas): lo que no es local debe pedirla siempre.
  it("ninguna guarda pregunta por «test» a secas: lo que no es local pide siempre la ventana, la pausa SIGUE y el baseline L9", () => {
    for (const name of scripts) {
      const risky = read(name).split("\n").filter((line) => /\[\[ "\$ENV_NAME" == "test" \]\] (&&|\|\|)/.test(line) && !line.includes("export ETL_TEST_ENV_FILE"));
      expect(risky, name).toEqual([]);
    }
    const lib = read("lib.sh");
    expect(lib).toMatch(/rb_confirm_window\(\) \{\r?\n {2}\[\[ "\$ENV_NAME" == "local" \]\] && return 0/);
    expect(lib).toContain('rb_confirm "PRODUCCION ${PROJECT_REF} ${today} ${RUN_ID}"');
    expect(lib).toContain('export ETL_PRODUCTION_ENABLE="${PROJECT_REF}|${RUN_ID}|${today}"');
    expect(read("10-reset.sh")).toContain('rb_confirm "RESET PRODUCCION ${PROJECT_REF}"');
    expect(read("11-recover-reset.sh")).toContain('drop_phrase="DROP fund_request_number_seq ${PROJECT_REF}"');
    expect(read("11-recover-reset.sh")).toContain('rb_confirm "BORRAR CUENTAS AUTH ${PROJECT_REF}"');
    // Contrato: todo paso que se conecta al destino pide la frase de la ventana (la que exporta ETL_PRODUCTION_ENABLE) antes de tocar nada; solo el preflight es de solo lectura.
    for (const step of ["10-reset.sh", "11-recover-reset.sh", "15-crones.sh", "20-f1.sh", "30-f2.sh", "35-bajas.sh", "40-f3.sh", "50-reconcile.sh", "55-asignaciones.sh"]) {
      expect(read(step), step).toMatch(/^rb_confirm_window\s*$/m);
    }
    expect(read("run.sh")).toMatch(/\[\[ "\$ENV_NAME" != "local" && "\$n" != "00" \]\]/);
    expect(read("50-reconcile.sh")).toMatch(/\[\[ "\$ENV_NAME" != "local" \]\] && rb_die "L9 es requisito/);
    expect(read("00-preflight.sh")).toContain("git diff --quiet origin/${PROD_BASE} -- supabase/migrations");
  });
  // Reviews de Codex y Greptile (PR #428): producción debe poder correr desde la rama de referencia; por política (docs/operations.md) esa rama es main, y development
  // solo vale como EXCEPCIÓN declarada de forma explícita (ETL_PRODUCTION_BASE_BRANCH=development) mientras main esté protegido. Local y Test siguen exigiendo feat/ETL.
  it("el pre-vuelo acepta feat/ETL en todos los destinos y la rama de referencia solo en producción (main por defecto)", () => {
    const pre = read("00-preflight.sh");
    expect(pre).toContain('PROD_BASE="${ETL_PRODUCTION_BASE_BRANCH:-main}"');
    expect(pre).toContain('if [[ "$branch" == "feat/ETL" || ( "$ENV_NAME" == "production" && "$branch" == "$PROD_BASE" ) ]]');
    expect(pre).toContain('[[ "$PROD_BASE" == "main" || "$PROD_BASE" == "development" ]]');
    expect(pre).toContain("EXCEPCIÓN DECLARADA");
  });
  it.skipIf(!hasBash)("la regla de rama del pre-vuelo: main por defecto; development solo con la excepción declarada; nunca en Test ni en local", () => {
    const line = read("00-preflight.sh").split(/\r?\n/).find((l) => l.startsWith('if [[ "$branch" == "feat/ETL"')) ?? "";
    const cond = line.replace(/^if /, "").replace(/; then[\s\S]*$/, "");
    expect(cond).toMatch(/^\[\[ .* \]\]$/);
    const accepts = (env: string, branch: string, base = "main") => {
      try { execFileSync("bash", ["-c", `ENV_NAME=${env}; branch=${branch}; PROD_BASE=${base}; ${cond}`], { stdio: "pipe" }); return true; } catch { return false; }
    };
    for (const env of ["local", "test", "production"]) expect(accepts(env, "feat/ETL"), `${env} feat/ETL`).toBe(true);
    expect(accepts("production", "main")).toBe(true);                              // por defecto la referencia es main (docs/operations.md: «main is production»)
    expect(accepts("production", "development")).toBe(false);                      // sin excepción declarada, development NO vale
    expect(accepts("production", "development", "development")).toBe(true);        // excepción declarada
    expect(accepts("production", "main", "development")).toBe(false);
    for (const env of ["test", "local"]) for (const other of ["main", "development"]) expect(accepts(env, other, other), `${env} ${other}`).toBe(false);
    expect(accepts("production", "test/k6-prod")).toBe(false);
  });
  const bashLib = (script: string, input = "", env: Record<string, string> = {}) => {
    try { return { code: 0, out: execFileSync("bash", ["-c", `source ./lib.sh; ${script}`], { cwd: dir, input, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] }).toString() }; }
    catch (error) { const e = error as { status?: number; stdout?: Buffer; stderr?: Buffer }; return { code: e.status ?? 1, out: String(e.stdout ?? "") + String(e.stderr ?? "") }; }
  };
  // Review de Codex (PR #428): una clave heredada de otra terminal (la anon key de Test) no puede tapar la del archivo de producción.
  it.skipIf(!hasBash)("la anon key sale del archivo del destino aunque la terminal tenga exportada la de otro proyecto", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "etl-env-")), ".env.production.local");
    writeFileSync(file, "VITE_SUPABASE_URL=https://xcdcxtduotwgwmhxvsiz.supabase.co\nVITE_SUPABASE_PUBLISHABLE_KEY=clave-de-produccion\n");
    const stale = { SUPABASE_ANON_KEY: "clave-vieja-de-test", ANON_KEY: "otra-vieja", SUPABASE_PUBLISHABLE_KEY: "otra-mas", VITE_SUPABASE_PUBLISHABLE_KEY: "y-otra" };
    const read = bashLib(`printf 'KEY=[%s]' "$(rb_read_public_key '${file.replace(/\\/g, "/")}')"`, "", stale);
    expect(read.code).toBe(0);
    expect(read.out).toContain("KEY=[clave-de-produccion]");
    expect(read.out).not.toContain("vieja");
    // Si el archivo no define ninguna clave, NO se cae a la heredada: queda vacía y el runbook aborta.
    const empty = path.join(mkdtempSync(path.join(os.tmpdir(), "etl-env-")), ".env.vacio");
    writeFileSync(empty, "VITE_SUPABASE_URL=https://xcdcxtduotwgwmhxvsiz.supabase.co\n");
    expect(bashLib(`printf 'KEY=[%s]' "$(rb_read_public_key '${empty.replace(/\\/g, "/")}')"`, "", stale).out).toContain("KEY=[]");
  });
  it.skipIf(!hasBash)("una anon key JWT de otro proyecto (claim ref) se rechaza antes de escribir; las que no son JWT o coinciden pasan", () => {
    const jwt = (ref?: string) => ["eyJhbGciOiJIUzI1NiJ9", Buffer.from(JSON.stringify(ref ? { ref, role: "anon" } : { role: "anon" })).toString("base64url"), "firma"].join(".");
    const check = (key: string, ref: string) => bashLib(`PROJECT_REF=${ref}; SUPABASE_ANON_KEY='${key}'; rb_check_anon_key_ref; echo LISTO`);
    const prod = KNOWN_REFS.production;
    expect(check(jwt(prod), prod).out).toContain("LISTO");
    const crossed = check(jwt(KNOWN_REFS.test), prod);
    expect(crossed.code).not.toBe(0);
    expect(crossed.out).not.toContain("LISTO");
    expect(crossed.out).toMatch(/no pertenece al proyecto/);
    expect(check(jwt(), prod).out).toContain("LISTO");                       // JWT sin claim ref: no se puede comprobar
    expect(check("sb_publishable_abc123", prod).out).toContain("LISTO");    // formato nuevo, no es JWT
  });
  // Review de Codex (PR #428), segunda: la service_role heredada de una corrida de Test no puede reutilizarse en producción.
  it.skipIf(!hasBash)("rb_scope_service_key: producción solo reutiliza una service_role etiquetada para su ref; Test conserva su comportamiento", () => {
    const prod = KNOWN_REFS.production, test = KNOWN_REFS.test;
    const scope = (envName: string, ref: string, tag?: string) => bashLib(`ENV_NAME=${envName}; PROJECT_REF=${ref}; rb_scope_service_key; echo "KEY=[\${SUPABASE_SERVICE_ROLE_KEY:-}]"`, "",
      { SUPABASE_SERVICE_ROLE_KEY: "clave-heredada", ...(tag === undefined ? {} : { ETL_SERVICE_KEY_TARGET: tag }) });
    expect(scope("production", prod, test).out).toContain("KEY=[]");                 // cargada para Test: se descarta (el caso del review)
    expect(scope("production", prod).out).toContain("KEY=[]");                       // sin etiqueta: producción falla cerrado
    expect(scope("production", prod, prod).out).toContain("KEY=[clave-heredada]");   // etiquetada para producción: se reutiliza entre pasos
    expect(scope("test", test).out).toContain("KEY=[clave-heredada]");               // Test sin etiqueta: igual que antes
    expect(scope("test", test, test).out).toContain("KEY=[clave-heredada]");
    expect(scope("test", test, prod).out).toContain("KEY=[]");                       // etiquetada para producción: no se usa en Test
    expect(bashLib(`ENV_NAME=production; PROJECT_REF=${prod}; unset SUPABASE_SERVICE_ROLE_KEY; rb_scope_service_key; echo OK`).out).toContain("OK");
  });
  it.skipIf(!hasBash)("una service_role JWT de otro proyecto (claim ref) se rechaza; las del formato nuevo pasan", () => {
    const jwt = (ref: string) => ["eyJhbGciOiJIUzI1NiJ9", Buffer.from(JSON.stringify({ ref, role: "service_role" })).toString("base64url"), "firma"].join(".");
    const check = (key: string) => bashLib(`PROJECT_REF=${KNOWN_REFS.production}; rb_check_key_ref "service_role key" '${key}'; echo LISTO`);
    expect(check(jwt(KNOWN_REFS.production)).out).toContain("LISTO");
    const crossed = check(jwt(KNOWN_REFS.test));
    expect(crossed.code).not.toBe(0);
    expect(crossed.out).toMatch(/service_role key no pertenece al proyecto/);
    expect(check("sb_secret_abc123").out).toContain("LISTO");
  });
  it("la service_role se etiqueta para el destino al aceptarla y se descarta si la etiqueta es de otro proyecto", () => {
    const lib = read("lib.sh");
    expect(lib).toMatch(/rb_scope_service_key\r?\n\s+rb_prompt_secret SUPABASE_SERVICE_ROLE_KEY/);
    expect(lib).toContain('export ETL_SERVICE_KEY_TARGET="$PROJECT_REF"');
  });
  // Hallazgo del primer pre-vuelo en producción (18/11): antes del reset el esquema es el de octubre y falta public.client_contacts;
  // la consulta única de conteos abortaba el pre-vuelo. Ahora cae a conteos tabla por tabla (solo lectura).
  it("el pre-vuelo no aborta por tablas ausentes antes del reset: cae a conteos tabla por tabla con to_regclass", () => {
    const pre = read("00-preflight.sh");
    expect(pre).toContain('if counts_out="$(rb_counts 2>&1)"; then printf \'%s\\n\' "$counts_out" >&2; else');
    expect(pre).toContain("rb_counts_each");
    const lib = read("lib.sh");
    expect(lib).toContain("to_regclass('${tbl}') is not null");
    expect(lib).not.toMatch(/rb_counts_each\(\)[\s\S]*?(INSERT|UPDATE|DELETE|DROP|TRUNCATE)/i);
  });
  // Review de Codex (PR #428): `HEAD == origin/<rama>` comparaba contra una referencia local vieja; ahora se hace `git fetch` antes de comparar.
  it.skipIf(!hasBash)("el pre-vuelo actualiza origin antes de comparar HEAD: un origin local viejo no hace pasar código desactualizado", () => {
    const pre = read("00-preflight.sh");
    const section = pre.slice(pre.indexOf('branch="$(git rev-parse --abbrev-ref HEAD)"'), pre.indexOf('migs="$(ls supabase/migrations'));
    expect(section).toContain('git fetch -q origin "$branch"');
    expect(section.indexOf("git fetch -q origin")).toBeLessThan(section.indexOf('git rev-parse --verify -q "origin/${branch}"'));
    const tmp = mkdtempSync(path.join(os.tmpdir(), "etl-git-"));
    const sh = (cmd: string, cwd = tmp) => execFileSync("bash", ["-c", cmd], { cwd, stdio: "pipe" }).toString();
    const g = "git -c user.name=t -c user.email=t@t";
    sh(`git init -q --bare remote.git && git clone -q remote.git a 2>/dev/null && cd a && git checkout -q -b feat/ETL && echo 1 > f && git add f && ${g} commit -qm 1 && git push -q origin feat/ETL && git push -q origin HEAD:main && git push -q origin HEAD:development`);
    sh(`git clone -q remote.git b 2>/dev/null && cd b && git checkout -q feat/ETL && echo 2 >> f && ${g} commit -qam 2 && git push -q origin feat/ETL`);
    const run = (env: string, extra = "") => sh(`rb_pass() { echo "PASS $*"; }; rb_warn() { echo "WARN $*"; }; rb_info() { :; }; ${extra ? `${extra}; ` : ""}ENV_NAME=${env}; fail=0; ${section}\necho "FAIL=$fail"`, path.join(tmp, "a"));
    // El remoto avanzó (commit 2) y el origin/feat/ETL de «a» sigue en el commit 1: sin fetch, HEAD == origin/feat/ETL pasaría.
    const stale = run("production");
    expect(stale).toContain("FAIL=1");
    expect(stale).toMatch(/WARN HEAD [0-9a-f]{8} no coincide con origin\/feat\/ETL/);
    expect(run("test")).toContain("FAIL=1");
    sh("git pull -q origin feat/ETL", path.join(tmp, "a"));
    const fresh = run("production");
    expect(fresh).toContain("FAIL=0");
    expect(fresh).toContain("PASS origin/feat/ETL actualizado (git fetch)");
    expect(fresh).not.toContain("EXCEPCIÓN DECLARADA");                          // por defecto la referencia es main: sin excepción
    expect(run("local")).toContain("FAIL=0");
    // La excepción (development en lugar de main) solo existe si se declara, se avisa siempre y solo vale en producción; un valor distinto se rechaza.
    const exception = run("production", "ETL_PRODUCTION_BASE_BRANCH=development");
    expect(exception).toContain("FAIL=0");
    expect(exception).toMatch(/WARN EXCEPCIÓN DECLARADA: producción se compara con development y no con main/);
    const invalid = run("production", "ETL_PRODUCTION_BASE_BRANCH=staging");
    expect(invalid).toContain("FAIL=1");
    expect(invalid).toMatch(/WARN ETL_PRODUCTION_BASE_BRANCH debe ser main o development/);
    expect(run("test", "ETL_PRODUCTION_BASE_BRANCH=development")).not.toContain("EXCEPCIÓN DECLARADA");
  });
  it.skipIf(!hasBash)("producción compara supabase/migrations con la rama de referencia: main por defecto, development solo como excepción declarada", () => {
    const pre = read("00-preflight.sh");
    const block = /if \[\[ "\$ENV_NAME" == "production" \]\]; then\r?\n\s+# Producción[\s\S]*?\r?\nfi(?=\r?\n\r?\nrb_info "2\. Coherencia)/.exec(pre)?.[0] ?? "";
    expect(block).toContain('git fetch -q origin "$PROD_BASE"');
    expect(block).toContain("git diff --quiet origin/${PROD_BASE} -- supabase/migrations");
    const tmp = mkdtempSync(path.join(os.tmpdir(), "etl-mig-"));
    const sh = (cmd: string, cwd = tmp) => execFileSync("bash", ["-c", cmd], { cwd, stdio: "pipe" }).toString();
    const g = "git -c user.name=t -c user.email=t@t";
    // main trae la migración 1; development trae las migraciones 1 y 2 (es lo que pasa con una rama integrada pero aún no promovida). El árbol de trabajo = development.
    sh(`git init -q --bare remote.git && git clone -q remote.git a 2>/dev/null && cd a && git checkout -q -b feat/ETL && mkdir -p supabase/migrations && echo 1 > supabase/migrations/1.sql && git add . && ${g} commit -qm 1 && git push -q origin HEAD:main && echo 2 > supabase/migrations/2.sql && git add . && ${g} commit -qm 2 && git push -q origin HEAD:development`);
    const run = (base: string) => sh(`rb_pass() { echo "PASS $*"; }; rb_warn() { echo "WARN $*"; }; ENV_NAME=production; fail=0; PROD_BASE=${base}; ${block}\necho "FAIL=$fail"`, path.join(tmp, "a"));
    const vsMain = run("main");
    expect(vsMain).toContain("FAIL=1");
    expect(vsMain).toMatch(/WARN supabase\/migrations difiere de origin\/main/);
    const vsDev = run("development");
    expect(vsDev).toContain("FAIL=0");
    expect(vsDev).toContain("PASS supabase/migrations idéntico a origin/development");
    expect(vsDev).toContain("PASS scripts/etl idéntico a origin/development");
    // Review de Codex: el código que ejecuta la corrida también debe ser el de la referencia: scripts/etl y todo supabase/ (reset-desde-cero.sh, verify-seed.sql…), no solo las migraciones.
    expect(block).toContain("for dep in scripts/etl supabase package.json package-lock.json; do");
    // (c) La referencia trae un cambio en un helper del reset que esta rama no tiene; las migraciones y scripts/etl siguen idénticos, y aun así debe bloquear.
    sh(`git clone -q remote.git c 2>/dev/null && cd c && git checkout -q development && mkdir -p supabase/tests/local && echo 1 > supabase/tests/local/reset-desde-cero.sh && git add . && ${g} commit -qm 2b && git push -q origin HEAD:development`);
    const helper = run("development");
    expect(helper).toContain("FAIL=1");
    expect(helper).toMatch(/WARN supabase difiere de origin\/development/);
    expect(helper).toContain("PASS supabase/migrations idéntico a origin/development");
    expect(helper).toContain("PASS scripts/etl idéntico a origin/development");
    // (a) La referencia trae un script que esta rama no tiene.
    sh(`git clone -q remote.git b 2>/dev/null && cd b && git checkout -q development && mkdir -p scripts/etl && echo 1 > scripts/etl/nuevo.mjs && git add . && ${g} commit -qm 3 && git push -q origin HEAD:development`);
    const behind = run("development");
    expect(behind).toContain("FAIL=1");
    expect(behind).toMatch(/WARN scripts\/etl difiere de origin\/development/);
    // (b) Esta rama trae un cambio en scripts/etl que la referencia no tiene (feat/ETL sin promover).
    sh(`cd a && git pull -q origin development 2>/dev/null; mkdir -p scripts/etl && echo 2 > scripts/etl/extra.mjs && git add . && ${g} commit -qm 4`);
    const ahead = run("development");
    expect(ahead).toContain("FAIL=1");
    expect(ahead).toMatch(/WARN scripts\/etl difiere de origin\/development/);
  });
  it.skipIf(!hasBash)("--record-baseline solo graba en local: en test y production falla y no sobrescribe el baseline (review de Codex)", () => {
    const pre = read("00-preflight.sh");
    const block = /current="\$\(mktemp\)"[\s\S]*?\r?\nrm -f "\$current"/.exec(pre)?.[0] ?? "";
    expect(block).toContain("--record-baseline");
    const tmp = mkdtempSync(path.join(os.tmpdir(), "etl-bl-"));
    const csvFile = path.join(tmp, "a.csv").replace(/\\/g, "/");
    const baseline = path.join(tmp, "baseline.sha256").replace(/\\/g, "/");
    const run = (env: string) => {
      writeFileSync(path.join(tmp, "a.csv"), "x\n");
      writeFileSync(path.join(tmp, "baseline.sha256"), "CONFIABLE  a.csv\n");
      const out = execFileSync("bash", ["-c", `rb_pass() { echo "PASS $*"; }; rb_warn() { echo "WARN $*"; }; fail=0; ENV_NAME=${env}; BASELINE=${baseline}; files=(${csvFile}); RB_EXTRA_ARGS=(--record-baseline)\n${block}\necho "FAIL=$fail"`], { stdio: "pipe" }).toString();
      return { out, baseline: readFileSync(path.join(tmp, "baseline.sha256"), "utf8") };
    };
    for (const env of ["production", "test"]) {
      const r = run(env);
      expect(r.out).toContain("FAIL=1");
      expect(r.out).toMatch(/WARN --record-baseline solo se admite en local/);
      expect(r.baseline).toBe("CONFIABLE  a.csv\n");
    }
    const local = run("local");
    expect(local.out).toContain("FAIL=0");
    expect(local.out).toContain("PASS baseline de 1 huellas guardado");
    expect(local.baseline).not.toContain("CONFIABLE");
  });
  it("el runbook borra las claves heredadas antes de cargar el .env del destino y comprueba su claim ref", () => {
    const lib = read("lib.sh");
    expect(lib).toContain("unset SUPABASE_ANON_KEY ANON_KEY SUPABASE_PUBLISHABLE_KEY VITE_SUPABASE_PUBLISHABLE_KEY");
    expect(lib).toContain('SUPABASE_ANON_KEY="$(rb_read_public_key "$envfile")"');
    expect(lib).toMatch(/rb_read_public_key "\$envfile"\)"\r?\n.*\r?\n {4}rb_check_anon_key_ref/);
  });
  it.skipIf(!hasBash)("--env admite local, test y production; cualquier otro destino se rechaza", () => {
    for (const env of ["local", "test", "production"]) expect(bashLib(`rb_parse_args --env ${env} --run-id p001; echo "ENV=$ENV_NAME"`).out).toContain(`ENV=${env}`);
    expect(bashLib("rb_parse_args --env staging --run-id p001").code).not.toBe(0);
    expect(bashLib("rb_parse_args --env production --yes-local --run-id p001").code).not.toBe(0);
  });
  it.skipIf(!hasBash)("rb_confirm_window: producción solo se habilita con la frase exacta (ref, fecha de hoy y run-id) y no retorna sin pedirla", () => {
    const ref = KNOWN_REFS.production;
    const ask = (answer: string, env = "production") => bashLib(`rb_production_code_gate() { :; }; ENV_NAME=${env}; PROJECT_REF=${ref}; RUN_ID=p001; rb_confirm_window; echo "ENABLE=$ETL_PRODUCTION_ENABLE"`, `${answer}\n`);
    const ok = ask(`PRODUCCION ${ref} ${localIsoDate()} p001`);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain(`ENABLE=${ref}|p001|${localIsoDate()}`);
    for (const wrong of [`VENTANA ${ref}`, `PRODUCCION ${ref} 2020-01-01 p001`, `PRODUCCION ${ref} ${localIsoDate()} p002`, `PRODUCCION slkqdcwwvmjtcbakajib ${localIsoDate()} p001`, "", "SIGUE"]) {
      const bad = ask(wrong);
      expect(bad.code, wrong).not.toBe(0);
      expect(bad.out, wrong).not.toContain("ENABLE=xcdc");
    }
    // Test sigue pidiendo solo «VENTANA <ref>» y NO exporta la habilitación de producción; local no pregunta.
    const test = bashLib(`ENV_NAME=test; PROJECT_REF=slkqdcwwvmjtcbakajib; RUN_ID=0004; rb_confirm_window; echo "ENABLE=[\${ETL_PRODUCTION_ENABLE:-}] W=$ETL_F3_WINDOW_CONFIRMED"`, "VENTANA slkqdcwwvmjtcbakajib\n");
    expect(test.code).toBe(0);
    expect(test.out).toContain("ENABLE=[] W=slkqdcwwvmjtcbakajib");
    expect(bashLib(`ENV_NAME=local; PROJECT_REF=local; rb_confirm_window; echo "ENABLE=[\${ETL_PRODUCTION_ENABLE:-}]"`).out).toContain("ENABLE=[]");
  });
  it("ninguna credencial se imprime ni se pasa por argv; no hay trazas ni bypass", () => {
    for (const name of scripts) {
      const text = read(name);
      expect(text, name).not.toMatch(/set -[a-z]*x/);
      expect(text, name).not.toMatch(/(echo|printf)[^\n]*\$\{?(PGPASSWORD|SUPABASE_DB_URL|SUPABASE_SERVICE_ROLE_KEY|ADMIN_TEMP_PASSWORD)/);
      expect(text, name).not.toMatch(/--force|--no-verify/);
      expect(text, name).not.toMatch(/(-p|--password)[ =]\$/);
    }
  });
  it("en Test las confirmaciones humanas no se pueden saltar y las bajas/reset exigen frase", () => {
    const lib = read("lib.sh");
    expect(lib).toMatch(/--yes-local solo existe para el ensayo local/);
    expect(lib).toMatch(/\[\[ "\$ENV_NAME" == "local" && "\$ASSUME_LOCAL_YES" == "1" \]\]/);
    expect(read("35-bajas.sh")).toContain('rb_confirm "APLICAR ${N_INACTIVE} BAJAS"');
    expect(read("15-crones.sh")).toContain('rb_confirm "PAUSAR CRONES"');
    expect(read("11-recover-reset.sh")).toContain('drop_phrase="DROP fund_request_number_seq"');
    expect(read("11-recover-reset.sh")).toContain('rb_confirm "$drop_phrase"');
    expect(read("40-f3.sh")).toContain('rb_confirm "ACEPTO ${block}"');
    expect(read("lib.sh")).toContain('rb_confirm "VENTANA ${PROJECT_REF}"');
  });
  it("F3 corre después de las bajas y los bloques respetan el orden de dependencias", () => {
    const f3 = read("40-f3.sh");
    expect(f3).toContain('"$inactive" == "$N_INACTIVE"');
    const order = ["engagement_block client-engagements", "engagement_block administrative-engagements", "engagement_block matrices", "load --block work-orders", "--operation sync-work-orders", "--operation expenses", "--operation payments", "--operation risks", "--operation invoices", "--operation contain-emails", "--operation hours"].map((token) => f3.indexOf(token));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order]).toEqual([...order].sort((a, b) => a - b));
  });
  // Hallazgo de E1 (31/10): repetir la creación de OT, matrices o pagos con la carga avanzada falla cerrado («OT ambigua»,
  // «falta o cambió evidencia», «precondición de ajuste») porque la consola exige el estado Draft. El runbook debe
  // reanudar por marcas del journal y la segunda pasada solo repetir lo medido como no-op.
  it("la reanudación omite lo ya completado por marcas del journal, y la segunda pasada no repite matrices, OT ni pagos", () => {
    const f3 = read("40-f3.sh");
    for (const mark of ["wo.state === 'CONFIRMADA'", "wo.syncCompletedAt", "wo.expensesCompletedAt", "wo.paymentsCompletedAt", "wo.risksCompletedAt", "wo.emailsContainedAt"]) expect(f3, mark).toContain(mark);
    expect(f3).toContain("acceptedAt");
    const second = read("50-reconcile.sh").split('rb_info "2. Segunda pasada de F3')[1] ?? "";
    for (const op of ["sync-work-orders expenses risks invoices contain-emails", "--operation hours", "client-engagements", "administrative-engagements"]) expect(second, op).toContain(op);
    expect(second).not.toMatch(/--block matrices/);
    expect(second).not.toMatch(/--operation payments/);
    expect(second).not.toMatch(/load --block work-orders\s*$/m);
    expect(second).toContain('[[ "$before" == "$after" ]]');
  });
  // Hallazgo de E3 (01/11): por el Session pooler `current_user` es `postgres` (no `postgres.<ref>`); el ref se comprueba en PGUSER.
  it("el pre-vuelo valida PGUSER con el ref y acepta postgres como rol efectivo del pooler", () => {
    const pre = read("00-preflight.sh");
    expect(pre).toContain('"${PGUSER:-}" == "postgres.${PROJECT_REF}" && "$who" == "postgres"');
    expect(pre).not.toContain('"$who" == "postgres.${PROJECT_REF}"');
    expect(pre).not.toContain('"$who" == "postgres.${TEST_REF}"');
  });
  // Hallazgo de E4 (01/11): `text || "char"` es ambiguo en Postgres; relkind debe convertirse a text en el diagnóstico del §6.1.
  it("el diagnóstico de la recuperación §6.1 convierte relkind a text antes de concatenar", () => {
    const recover = read("11-recover-reset.sh");
    expect(recover).toContain("c.relname || ':' || c.relkind::text");
    expect(recover).not.toMatch(/c\.relkind(?!::text|\s+in)/);
  });
  // Observación de revisión (01/11): el baseline L9 es la referencia del ensayo local; Test no puede reemplazarlo ni compararse contra uno que no lo sea.
  it("el baseline L9 solo se registra con --env local y solo se compara contra uno de un ensayo local", () => {
    const reconcile = read("50-reconcile.sh");
    expect(reconcile).toContain('[[ "$RECORD_FP" != "1" || "$ENV_NAME" == "local" ]] || rb_die');
    expect(reconcile.indexOf('"$RECORD_FP" != "1" || "$ENV_NAME" == "local"')).toBeLessThan(reconcile.indexOf("rb_etl 3 fingerprint"));
    expect(reconcile).toContain('[[ "$base_env" == "local" ]] || rb_die');
  });
  // Las cifras del runbook salen del manifiesto del snapshot, no de constantes (8 bajas, 145 activas, 124 OT, 15/11…).
  it("el runbook toma corte, bajas, conteos y fecha límite del manifiesto del snapshot", () => {
    const lib = read("lib.sh");
    expect(lib).toContain("rb_manifest()"); expect(lib).toContain("rb_manifest_required()"); expect(lib).toContain("scripts/etl/snapshots/");
    const bajas = read("35-bajas.sh");
    for (const key of ["dates.staffCut", "f2.inactiveStaff", "f2.activeStaff", "f2.schedulableStaff"]) expect(bajas, key).toContain(key);
    expect(bajas).not.toMatch(/145\|8\|8\|145|CUT="2026-10-23"|== "8"/);
    const f3 = read("40-f3.sh");
    for (const key of ["f2.inactiveStaff", "f3.clientEngagements", "f3.workOrders", "f3.payments.billable", "invoicedInstallments"]) expect(f3, key).toContain(key);
    expect(f3).not.toMatch(/124 OT|75 presupuestos|277 cuotas|horas \(25\.226/);
    const pre = read("00-preflight.sh");
    expect(pre).toContain("preflight.executionDeadline"); expect(pre).not.toContain("<= 15/11/2026");
    expect(read("30-f2.sh")).not.toMatch(/268 clientes|153 fichas|las 8 bajas/);
  });
  // D24 (10/11/2026): los crones de notificaciones quedan pausados (y verificados) antes de cargar; los correos salen por Railway después de la migración.
  it("el paso 15 pausa y verifica los crones notif-% sin reactivarlos, y F3 puede fijar TS_TRACKING_START_DATE al lunes de arranque", () => {
    const crones = read("15-crones.sh");
    expect(crones).toContain("jobname like 'notif-%'"); expect(crones).toContain("cron.alter_job(jobid, active := false)"); expect(crones).not.toMatch(/active := true/);
    expect(crones).toContain("quedan ${still} crones notif-% activos");
    const f3 = read("40-f3.sh");
    expect(f3).toContain("--tracking-start"); expect(f3).toContain("TS_TRACKING_START_DATE"); expect(f3).toMatch(/PENDIENTE \(D24\)/); expect(f3).toMatch(/debe ser un lunes/);
    expect(read("00-preflight.sh")).toContain("Crones de notificaciones pausados (paso 15)");
  });
  // A-03 (12/11/2026): `run.sh` no encadenaba la pausa de crones; tras el reset (10) los `notif-%` vuelven a nacer activos.
  it("run.sh encadena la pausa de crones (15) después del reset (10) y antes de F1 (20)", () => {
    const steps = /steps=\(([^)]*)\)/.exec(read("run.sh"))?.[1].trim().split(/\s+/) ?? [];
    expect(steps).toEqual(["00-preflight", "10-reset", "15-crones", "20-f1", "30-f2", "35-bajas", "40-f3", "50-reconcile", "55-asignaciones"]);
    for (const step of steps) expect(scripts, step).toContain(`${step}.sh`);
  });
  // R403-02: F2 y F3 verifican (solo lectura) que los crones notif-% estén pausados aunque el paso se reanude o se ejecute suelto, sin pausarlos ni reactivarlos ellos.
  it("30-f2 y 40-f3 exigen los crones notif-% pausados antes de escribir, con una verificación que no modifica nada", () => {
    const lib = read("lib.sh"); const fn = lib.slice(lib.indexOf("rb_require_crons_paused() {"), lib.indexOf("\n}\n", lib.indexOf("rb_require_crons_paused() {")));
    expect(fn).toContain("jobname like 'notif-%' and active"); expect(fn).toContain("ejecute el paso 15");
    expect(fn).not.toMatch(/alter_job|active := |cron\.unschedule|update cron/i);
    for (const name of ["30-f2.sh", "40-f3.sh"]) { const script = read(name); expect(script, name).toContain("rb_require_crons_paused"); expect(script.indexOf("rb_require_crons_paused"), name).toBeGreaterThan(script.indexOf("rb_confirm_window")); }
    const f2 = read("30-f2.sh"); expect(f2.indexOf("rb_require_crons_paused")).toBeLessThan(f2.indexOf("rb_etl 2 validate"));
    const f3 = read("40-f3.sh"); expect(f3.indexOf("rb_require_crons_paused")).toBeLessThan(f3.indexOf("rb_etl 3 "));
  });
  // R403-07: el resumen «horas por práctica» debe cubrir las entradas con período importado (D41), no solo las de período NULL del contrato anterior.
  it("el resumen de horas por práctica incluye las entradas de períodos importados y las de período NULL", () => {
    const line = read("50-reconcile.sh").split("\n").find((l) => l.includes("sum(te.hours_logged)")) ?? "";
    expect(line).toContain("te.period_id is null or te.period_id in (select tp.period_id from public.timesheet_periods tp where tp.import_batch is not null)");
    expect(line).toContain("te.is_forecast=false");
  });
  // Paso 4 con CSV v3: las huellas se calculan sobre las configuraciones base y el baseline que se indiquen (por defecto, los de v2).
  it("el pre-vuelo toma configuraciones base y baseline de huellas por variable de entorno, con los valores v2 por defecto", () => {
    const pre = read("00-preflight.sh");
    expect(pre).toContain('BASELINE="${INPUTS_BASELINE:-$REPO_ROOT/bugs/ETL/carga/fase4/inputs.sha256}"');
    expect(pre).toContain('PF_F2="${BASE_F2_CONFIG:-scripts/etl/fase2.local.config.json}"');
    expect(pre).toContain('PF_F3="${BASE_F3_CONFIG:-scripts/etl/fase3.local.config.json}"');
    expect(pre).toContain("[process.env.PF_F2, process.env.PF_F3]");
    expect(pre).not.toContain('for (const f of ["scripts/etl/fase2.local.config.json"');
  });
  // Revisión independiente (12/11/2026): L9 no puede sobrescribir el baseline por defecto (v2) ni compararse contra una huella incompatible, ni omitirse en silencio.
  it("50-reconcile protege L9: registrar exige ruta explícita y nueva, un baseline incompatible detiene el paso y la ausencia se avisa", () => {
    const rec = read("50-reconcile.sh");
    // la protección de registro corre antes de cualquier trabajo (antes de la conciliación y de la huella)
    const guard = rec.search(/if \[\[ "\$RECORD_FP" == "1" \]\]; then\s+\[\[ -n "\$\{ETL_BASELINE_FINGERPRINT:-\}" \]\]/);
    expect(guard).toBeGreaterThan(0); expect(guard).toBeLessThan(rec.indexOf("rb_etl 3 reconcile-legacy"));
    expect(rec).toContain('exige una ruta explícita en ETL_BASELINE_FINGERPRINT');
    expect(rec).toContain('[[ "$ETL_BASELINE_FINGERPRINT" != "$FP_DEFAULT" ]]');
    expect(rec).toContain('[[ ! -e "$ETL_BASELINE_FINGERPRINT" ]] || rb_die "el baseline L9 destino ya existe');
    expect(rec).toContain('cp -n "$FP_NOW" "$FP_BASE"');
    expect(rec).not.toMatch(/cp "\$FP_NOW" "\$FP_BASE"/); // nunca un cp que pise
    // el código de salida 4 de compare-fingerprints es «baseline incompatible» y detiene el paso con un mensaje distinto del de «difiere»
    expect(rec).toMatch(/4\) rb_die "L9: baseline INCOMPATIBLE/);
    expect(rec).toMatch(/\*\) rb_die "L9: la huella de \$\{ENV_NAME\} difiere/);
    // sin baseline: Test bloquea y local avisa que L9 NO se comparó (pendiente, no aprobada)
    expect(rec).toContain("L9 NO SE COMPARÓ");
    expect(rec).toContain('rb_die "L9 es requisito de E7');
    expect(rec).toContain("environment=${base_env}");
  });
  // Contención anticipada (12/11/2026): corre SIEMPRE antes de matrices (también al reanudar desde ese bloque), sin depender de ninguna marca del journal.
  it("40-f3 contiene los correos de los encargos antes de matrices, también al reanudar, sin depender de marcas del journal", () => {
    const f3 = read("40-f3.sh");
    const command = "rb_etl_mut 3 load --block administrative-engagements --operation contain-engagement-emails";
    const at = f3.indexOf(command);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeGreaterThan(f3.indexOf("if run_block administrative-engagements;"));
    expect(at).toBeLessThan(f3.indexOf("if run_block matrices;"));
    // se ejecuta cuando se parte de client-engagements, administrative-engagements o matrices; nunca queda detrás de step/done_mark
    const line = f3.slice(f3.lastIndexOf("\n", at) + 1, f3.indexOf("\n", at));
    expect(line).not.toMatch(/step |done_mark/);
    expect(f3.slice(f3.lastIndexOf("case ", at), at)).toContain("client-engagements|administrative-engagements|matrices)");
    expect(f3.slice(f3.lastIndexOf("case ", at), at)).toContain('"$FROM"');
    // la contención de work-orders sigue donde estaba
    expect(f3.indexOf("--operation contain-emails")).toBeGreaterThan(f3.indexOf("if run_block work-orders;"));
  });
  it("el pre-vuelo exige 61 migraciones y no crea archivos de migración", () => {
    expect(read("lib.sh")).toContain("EXPECTED_MIGRATIONS=61");
    for (const name of scripts) expect(read(name), name).not.toMatch(/supabase\/migrations\/[^\s"']*\.sql["']?\s*>/);
  });
});

// Paso 55 (23/11/2026): las asignaciones iniciales entran al runbook, con la ventana y la guarda de código de producción que la consola exige (ETL_PRODUCTION_ENABLE).
describe("paso 55: asignaciones iniciales", () => {
  const code = () => read("55-asignaciones.sh").split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");
  it("pide la frase de ventana antes de usar el destino y exporta la ventana de la consola solo después", () => {
    const c = code();
    const confirm = c.search(/^rb_confirm_window\s*$/m);
    expect(confirm).toBeGreaterThan(-1);
    expect(c.indexOf('export ETL_ASIG_WINDOW_CONFIRMED="$PROJECT_REF"')).toBeGreaterThan(confirm);
    expect(c.search(/\brb_require_crons_paused\b/)).toBeGreaterThan(confirm);
    expect(c.search(/\basig_mut (plan|preflight|apply|verify)\b/)).toBeGreaterThan(confirm);
  });
  it("solo escribe con --apply: el --write va después de la frase APRUEBO con el SHA del plan, y la rama --apply no re-planea", () => {
    const c = code();
    expect(c.match(/--write/g)).toHaveLength(1);
    const phrase = c.indexOf('rb_confirm "APRUEBO asignaciones ${SHA:0:12}"');
    expect(phrase).toBeGreaterThan(-1);
    expect(c.indexOf('--approve "$SHA" --write')).toBeGreaterThan(phrase);
    const applyBranch = c.slice(c.indexOf("PREFLIGHT_VALIDADO|RESPALDADO|RECONCILIACION_REQUERIDA) ;;"));
    expect(applyBranch.length).toBeGreaterThan(0);
    expect(applyBranch).not.toMatch(/asig_mut plan\b/);
    expect(c).toMatch(/--resoluciones se usa al planear/);
  });
  it("retoma un apply a medias sin re-planear, repite verify si ya está aplicado y no incluye restore ni el ref de producción", () => {
    const c = code();
    expect(c).toMatch(/"\$STATE" == "APLICADO" \|\| "\$STATE" == "VERIFICADO"/);
    expect(c).toMatch(/RESPALDADO\|RECONCILIACION_REQUERIDA\) rb_die/);
    expect(c).not.toMatch(/asig(_mut)? restore/);
    expect(c).not.toContain(KNOWN_REFS.production);
  });
  it("run.sh lo encadena después del 50 y solo admite --apply desde el 55", () => {
    const run = read("run.sh");
    expect(run).toContain('[[ "$TO_GIVEN" == "1" || ! "$FROM" > "50" ]] || TO="55"');
    expect(run).toMatch(/"\$a" != "--apply" && "\$a" != "--resoluciones"/);
    expect(run).toMatch(/\$a solo se admite con --from 55/);
  });
  it.skipIf(!hasBash)("run.sh rechaza --apply si la corrida parte de un paso anterior al 55, antes de ejecutar ningún paso", () => {
    let stderr = ""; let status = 0;
    try { execFileSync("bash", [path.join(dir, "run.sh"), "--env", "local", "--from", "50", "--apply"], { stdio: "pipe", encoding: "utf8" }); } catch (error) { const e = error as { stderr?: string; status?: number }; stderr = String(e.stderr ?? ""); status = e.status ?? 1; }
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/--apply solo se admite con --from 55/);
    expect(stderr).not.toMatch(/PASO 50/);
  });
  // R-25 (review del PR #439): --dry-run omite lo que cambia estado (plan, apply y el verify posterior) pero preflight y el verify del atajo siguen leyendo el destino real.
  it("solo plan, apply y el verify posterior a un apply se omiten en --dry-run; preflight y el verify del atajo APLICADO no usan asig_mut", () => {
    const c = code();
    expect(c).not.toMatch(/asig_mut preflight\b/);
    expect(c.match(/\basig preflight --intent/g)).toHaveLength(2);
    const shortcut = c.slice(c.indexOf('"$STATE" == "APLICADO"'), c.indexOf('if [[ "$APPLY" == "0" ]]'));
    expect(shortcut).toMatch(/\basig verify\b/);
    expect(shortcut).not.toMatch(/asig_mut/);
    expect(c).toMatch(/asig_mut plan\b/);
    expect(c).toMatch(/asig_mut apply\b/);
  });
  describe.skipIf(!hasBash)("--dry-run ejecutado con una consola simulada", () => {
    const posix = (p: string) => p.replace(/\\/g, "/");
    const SHA = "a".repeat(64);
    const run = (journal: Record<string, unknown> | null, plan: Record<string, unknown> | null, args: string[]) => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), "etl-asig-dry-"));
      const runbook = path.join(tmp, "runbook"); const bin = path.join(tmp, "bin"); const state = posix(path.join(tmp, "state"));
      mkdirSync(runbook); mkdirSync(bin); mkdirSync(path.join(tmp, "state", "f3"), { recursive: true });
      copyFileSync(path.join(dir, "55-asignaciones.sh"), path.join(runbook, "55-asignaciones.sh"));
      writeFileSync(path.join(runbook, "lib.sh"), [
        'rb_info() { echo "INFO $*" >&2; }; rb_pass() { echo "PASS $*" >&2; }; rb_warn() { echo "WARN $*" >&2; }; rb_die() { echo "DIE $*" >&2; exit 1; }',
        'rb_win_path() { printf "%s" "$1"; }; rb_confirm_window() { :; }; rb_require_crons_paused() { :; }; rb_confirm() { :; }',
        'rb_config_path() { echo "$FAKE_STATE/cfg.json"; }',
        'rb_init() { RB_EXTRA_ARGS=(); DRY_RUN=0; ENV_NAME=local; RUN_ID=t; PROJECT_REF=local',
        '  while [[ $# -gt 0 ]]; do case "$1" in --dry-run) DRY_RUN=1; shift ;; --env|--run-id) shift 2 ;; *) RB_EXTRA_ARGS+=("$1"); shift ;; esac; done',
        '  STATE_BASE_POSIX="$FAKE_STATE"; LOG_DIR="$FAKE_STATE/logs"; mkdir -p "$LOG_DIR"; }',
      ].join("\n") + "\n");
      writeFileSync(path.join(bin, "node"), '#!/usr/bin/env bash\nif [[ "$1" == "-e" ]]; then exec "$REAL_NODE" "$@"; fi\necho "$2" >> "$CALLS"\nexit 0\n');
      chmodSync(path.join(bin, "node"), 0o755);
      writeFileSync(path.join(tmp, "state", "cfg.json"), JSON.stringify({ installationId: "f3-test" }));
      if (journal) writeFileSync(path.join(tmp, "state", "f3", "asignaciones-f3-test.journal.json"), JSON.stringify(journal));
      if (plan) writeFileSync(path.join(tmp, "state", "f3", "asignaciones-f3-test.plan.json"), JSON.stringify(plan));
      const calls = path.join(tmp, "calls.txt"); writeFileSync(calls, "");
      const r = spawnSync("bash", [posix(path.join(runbook, "55-asignaciones.sh")), "--dry-run", ...args], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${posix(bin)}:${process.env.PATH}`, FAKE_STATE: state, CALLS: posix(calls), REAL_NODE: posix(process.execPath) },
      });
      const stderr = String(r.stderr ?? ""); const status = r.status ?? 1;
      return { calls: readFileSync(calls, "utf8").split(/\r?\n/).filter(Boolean), stderr, status };
    };
    const plan = { sha256: SHA, summary: { people: 130, inserts: 875, updates: 0, deletes: 0, existingRows: 0 }, universe: { count: 155 }, targets: [] };

    it("con el journal en APLICADO consulta el destino (verify) y no re-planea ni aplica", () => {
      const r = run({ state: "APLICADO", planSha256: SHA }, plan, []);
      expect(r.status).toBe(0);
      expect(r.calls).toEqual(["verify"]);
    });
    it("sin --apply ejecuta preflight sobre el plan existente pero no re-planea (plan re-congelaría el SHA)", () => {
      const r = run({ state: "PREFLIGHT_VALIDADO", planSha256: SHA }, plan, []);
      expect(r.status).toBe(0);
      expect(r.calls).toEqual(["preflight"]);
    });
    it("sin plan previo no ejecuta preflight y lo informa en vez de morir por archivo ausente", () => {
      const r = run(null, null, []);
      expect(r.status).toBe(0);
      expect(r.calls).toEqual([]);
      expect(r.stderr).toMatch(/no hay plan que validar/);
    });
    it("con --apply revalida con preflight pero no aplica ni verifica un apply omitido", () => {
      const r = run({ state: "PREFLIGHT_VALIDADO", planSha256: SHA }, plan, ["--apply"]);
      expect(r.status).toBe(0);
      expect(r.calls).toEqual(["preflight"]);
      expect(r.stderr).toMatch(/DRY-RUN: aprobación y apply del plan aaaaaaaaaaaa/);
    });
  });
  // R-24 (review del PR #439): --resoluciones es del paso 55; 30 y 40 lo rechazan y 10/20 lo ignoran, así que una corrida desde un paso anterior ya habría reseteado antes de fallar.
  it.skipIf(!hasBash)("run.sh rechaza --resoluciones si la corrida parte de un paso anterior al 55, antes de ejecutar ningún paso", () => {
    let stderr = ""; let status = 0;
    try { execFileSync("bash", [path.join(dir, "run.sh"), "--env", "local", "--from", "10", "--to", "55", "--resoluciones", "x.json"], { stdio: "pipe", encoding: "utf8" }); } catch (error) { const e = error as { stderr?: string; status?: number }; stderr = String(e.stderr ?? ""); status = e.status ?? 1; }
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/--resoluciones solo se admite con --from 55/);
    expect(stderr).not.toMatch(/PASO /);
  });
});
