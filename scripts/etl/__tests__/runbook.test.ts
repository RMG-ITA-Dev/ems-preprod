import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWN_REFS, localIsoDate } from "../fase1-db.mjs";
import { LOT_IDS, LOT_LETTERS, PHASES, REFS, STEP_NAMES, hasBash as hasGitBash, lotPhrases, makeInstall, posix } from "./ajuste-runbook-harness";

const dir = path.resolve(__dirname, "../runbook");
const scripts = readdirSync(dir).filter((name) => name.endsWith(".sh")).sort();
const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
// Texto de una función de lib.sh (desde «nombre() {» hasta su «}» en la columna 0): sirve para probar lo que ahora vive en la biblioteca y no en el paso.
const fnText = (fn: string) => { const lib = read("lib.sh").replace(/\r\n/g, "\n"); const start = lib.indexOf(`${fn}() {`); return start < 0 ? "" : lib.slice(start, lib.indexOf("\n}\n", start) + 3); };
const hasBash = (() => { try { execFileSync("bash", ["-c", "true"], { stdio: "ignore" }); return true; } catch { return false; } })();

describe("runbook ETL F1→F3: guardas estáticas", () => {
  it("existen los pasos 00–85, la baja manual 90, la biblioteca y el orquestador", () => {
    expect(scripts).toEqual(["00-preflight.sh", "10-reset.sh", "11-recover-reset.sh", "15-crones.sh", "20-f1.sh", "30-f2.sh", "35-bajas.sh", "40-f3.sh", "50-reconcile.sh", "55-asignaciones.sh",
      "60-ajuste-preflight.sh", "65-ajuste-honorarios.sh", "70-ajuste-plan.sh", "75-ajuste-cobranza.sh", "80-ajuste-reprogramacion.sh", "85-ajuste-cierre.sh",
      "90-baja-jauregui.sh", "95-horas-categoria.sh", "lib.sh", "run.sh"]);
    expect(read("run.sh")).not.toMatch(/\b90\b|baja-jauregui|\b95\b|horas-categoria/);
  });
  it("el paso 95 (presupuesto de horas por categoría) es manual, de cuatro modos, con frases propias, sin desactivar triggers y sin tocar honorarios", () => {
    const step = read("95-horas-categoria.sh"); const sql = read("95-horas-categoria.sql"); const revert = read("95-horas-categoria-revert.sql"); const pre = read("95-horas-categoria-preflight.sql");
    expect(step).toMatch(/preflight\|rehearse\|apply\|revert/);
    expect(step).toContain('rb_confirm "APRUEBO horas95');
    expect(step).toContain('rb_confirm "COMMIT horas95');
    expect(step).toContain('rb_confirm "REVIERTO horas95');
    expect(step).toContain("rb_confirm_window");
    expect(step).toContain("rb_require_prod_dump");
    expect(step).toContain("l9-antes.json");
    // COMMIT con respuesta incierta: la preimagen y el registro «pendiente» se guardan ANTES de la transacción y el preflight lo resuelve
    const beforeTransaction = step.slice(step.indexOf("# La preimagen y un registro"), step.indexOf('result="$(rb_psql'));
    expect(beforeTransaction.length).toBeGreaterThan(0);
    expect(beforeTransaction).toContain('"$applied/pre.sql"');
    expect(beforeTransaction).toContain('"$applied/pending"');
    expect(step).toContain("Se CONFIRMÓ una aplicación cuyo resultado se perdió");
    // el token de aprobación cubre los archivos generados (objetivo, preimagen y conteos) y la reversa verifica el SHA de la preimagen guardada
    expect(step).toContain('out_sha() { cat "$state/out/target.sql" "$state/out/pre.sql" "$state/out/report.json"');
    expect(step.split('review_token "$inv_md5" "$(out_sha)"').length - 1).toBe(2);
    expect(step).toContain("pre.sha256");
    // el token cubre todo el código ejecutable del paso y los hashes no dependen de los saltos de línea
    expect(step).toContain("code_sha=");
    // lib.sh hace cd a la raíz del repositorio: el hash del propio envoltorio se lee con la ruta absoluta, no con BASH_SOURCE relativo (fallaba al lanzarlo desde su carpeta)
    expect(step).toContain('code_sha="$(cat "$RB_DIR/95-horas-categoria.sh"');
    expect(step).not.toMatch(/code_sha="\$\(cat "\$\{BASH_SOURCE/);
    // reversa con COMMIT incierto: el registro se escribe antes del psql y el preflight lo resuelve en los dos sentidos
    expect(step.indexOf('> "$applied/pending-revert"')).toBeLessThan(step.indexOf('rb_psql -v mode=apply "${revert_args[@]}"'));
    expect(step).toContain("Se CONFIRMÓ una reversa cuyo resultado se perdió");
    expect(step).toContain("Una reversa anterior quedó pendiente y NO llegó a confirmarse");
    expect(step).toContain('"$REPO_ROOT/scripts/etl/legacy-casillas-v1.mjs"');
    expect(step).toContain('"$RB_DIR/lib.sh"');
    expect(step).toContain('"$PROJECT_REF:$manifest_sha:$sql_sha:$code_sha:$1:$2"');
    expect(step.split("tr -d '\\r' | sha256sum").length - 1).toBe(2);
    // el registro pendiente se conserva si el informe no está en verde (solo se descarta con el informe en verde) y un apply pendiente bloquea otro apply
    expect(step.indexOf('[[ "$rc" == "0" ]] || rb_die')).toBeLessThan(step.indexOf('rm -f -- "$applied/pending"; rb_info "Un apply anterior quedó pendiente y NO llegó'));
    expect(step).toContain('[[ ! -f "$applied/pending" ]] || rb_die "hay un apply anterior pendiente sin resolver');
    expect(step).toContain('cp -f -- "$state/out/pre.sql" "$applied/pre.sql"');
    expect(step).not.toContain('cp -n -- "$state/out/pre.sql"');
    for (const text of [step, sql, revert, pre]) expect(text).not.toMatch(/DISABLE TRIGGER|session_replication_role|ALTER TABLE .* DISABLE/i);
    // opción D: sin DELETE de líneas en la aplicación, ninguna escritura sobre OT, hojas ni tarifas existentes
    expect(sql).not.toMatch(/DELETE FROM public\.wo_budget_lines/);
    expect(sql).not.toMatch(/UPDATE public\.(work_orders|activity_worksheets|wo_payment)/);
    expect(sql).not.toMatch(/\bSET\s+(?:\w+\s*=[^,;]*,\s*)*standard_rate\s*=/i);
    expect(sql).toContain("pg_try_advisory_xact_lock");
    expect(sql).toContain("IN SHARE ROW EXCLUSIVE MODE");
    expect(pre).toContain("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(read("95-horas-categoria.sh")).not.toContain(KNOWN_REFS.production);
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
    for (const step of ["10-reset.sh", "11-recover-reset.sh", "15-crones.sh", "20-f1.sh", "30-f2.sh", "35-bajas.sh", "40-f3.sh", "50-reconcile.sh", "55-asignaciones.sh", "65-ajuste-honorarios.sh", "70-ajuste-plan.sh", "75-ajuste-cobranza.sh", "80-ajuste-reprogramacion.sh"]) {
      expect(read(step), step).toMatch(/^rb_confirm_window\s*$/m);
    }
    expect(read("run.sh")).toMatch(/\[\[ "\$ENV_NAME" != "local" && "\$n" != "00" \]\]/);
    expect(read("50-reconcile.sh")).toMatch(/\[\[ "\$ENV_NAME" != "local" \]\] && rb_die "L9 es requisito/);
    expect(read("00-preflight.sh")).toContain("git diff --quiet origin/${PROD_BASE} -- supabase/migrations");
  });
  // Reviews de Codex y Greptile (PR #428): producción debe poder correr desde la rama de referencia; por política (docs/operations.md) esa rama es main, y development
  // solo vale como EXCEPCIÓN declarada de forma explícita (ETL_PRODUCTION_BASE_BRANCH=development) mientras main esté protegido. Local y Test siguen exigiendo feat/ETL.
  it("el pre-vuelo acepta feat/ETL en todos los destinos y la rama de referencia solo en producción (main por defecto)", () => {
    const pre = read("00-preflight.sh"); const guards = fnText("rb_repo_guards");
    expect(pre).toContain('PROD_BASE="${ETL_PRODUCTION_BASE_BRANCH:-main}"');
    expect(pre).toContain("rb_repo_guards;");                                       // el 00 usa la función compartida, no su propia copia
    expect(pre).not.toContain('git rev-parse --abbrev-ref HEAD');
    expect(guards).toContain('if [[ "$branch" == "feat/ETL" || ( "$ENV_NAME" == "production" && "$branch" == "$PROD_BASE" ) ]]');
    expect(guards).toContain('[[ "$PROD_BASE" == "main" || "$PROD_BASE" == "development" ]]');
    expect(guards).toContain("EXCEPCIÓN DECLARADA");
  });
  it.skipIf(!hasBash)("la regla de rama del pre-vuelo: main por defecto; development solo con la excepción declarada; nunca en Test ni en local", () => {
    const line = fnText("rb_repo_guards").split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('if [[ "$branch" == "feat/ETL"')) ?? "";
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
    const section = fnText("rb_repo_guards");                                    // la misma función que usan el 00 y los pasos 60–85 fuera de local
    expect(section).toContain('git fetch -q origin "$branch"');
    expect(section.indexOf("git fetch -q origin")).toBeLessThan(section.indexOf('git rev-parse --verify -q "origin/${branch}"'));
    const tmp = mkdtempSync(path.join(os.tmpdir(), "etl-git-"));
    const sh = (cmd: string, cwd = tmp) => execFileSync("bash", ["-c", cmd], { cwd, stdio: "pipe" }).toString();
    const g = "git -c user.name=t -c user.email=t@t";
    sh(`git init -q --bare remote.git && git clone -q remote.git a 2>/dev/null && cd a && git checkout -q -b feat/ETL && echo 1 > f && git add f && ${g} commit -qm 1 && git push -q origin feat/ETL && git push -q origin HEAD:main && git push -q origin HEAD:development`);
    sh(`git clone -q remote.git b 2>/dev/null && cd b && git checkout -q feat/ETL && echo 2 >> f && ${g} commit -qam 2 && git push -q origin feat/ETL`);
    const run = (env: string, extra = "") => sh(`rb_pass() { echo "PASS $*"; }; rb_warn() { echo "WARN $*"; }; rb_info() { :; }; ${section}\n${extra ? `${extra}; ` : ""}ENV_NAME=${env}; rb_repo_guards; echo "FAIL=$RB_GUARD_FAIL"`, path.join(tmp, "a"));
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
    expect(steps).toEqual(STEP_NAMES);
    expect(steps.slice(0, 8)).toEqual(["00-preflight", "10-reset", "15-crones", "20-f1", "30-f2", "35-bajas", "40-f3", "50-reconcile"]);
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

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Ajuste contractual de las 71 OT de Pelaez (pasos 60–85; bugs/plan_pagos/plan_v2.md §4 y T8 de §9). Las guardas estáticas leen los scripts; las dinámicas ejecutan los
// scripts REALES (lib.sh incluido) con dobles de las consolas, de psql y de supabase (ajuste-runbook-harness.ts): nada toca una base ni la red.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
const writerSteps = [["65", "65-ajuste-honorarios.sh"], ["70", "70-ajuste-plan.sh"], ["75", "75-ajuste-cobranza.sh"], ["80", "80-ajuste-reprogramacion.sh"]] as const;
const stepCode = (name: string) => read(name).split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");

describe("ajuste contractual: guardas estáticas de los pasos 60–85", () => {
  it("run.sh registra 60–85 después del 50 y conserva TO=\"50\" como fin predeterminado", () => {
    const run = read("run.sh");
    expect(run).toContain('TO="50"');
    expect(run).toMatch(/steps=\(00-preflight 10-reset 15-crones 20-f1 30-f2 35-bajas 40-f3 50-reconcile 55-asignaciones 60-ajuste-preflight 65-ajuste-honorarios 70-ajuste-plan 75-ajuste-cobranza 80-ajuste-reprogramacion 85-ajuste-cierre\)/);
    // sin --to la corrida termina en 50; solo un --from posterior al 50 la extiende hasta 85
    expect(run).toContain('if [[ "$TO_GIVEN" == "0" && ! "$FROM" < "60" ]]; then TO="85"; fi');
    expect(run).toMatch(/\[--to 50\|85\]/);
  });

  it("lib.sh crea el estado privado del ajuste, exporta su entorno y nunca exporta la ventana del ajuste", () => {
    const lib = read("lib.sh");
    expect(lib).toContain('mkdir -p "$STATE_BASE_POSIX"/{f1,f2,f3,logs,ajuste}');
    expect(lib).toContain('export ETL_AJUSTE_STATE_DIR="$(rb_win_path "$STATE_BASE_POSIX/ajuste")" ETL_AJUSTE_ENV="$ENV_NAME" ETL_AJUSTE_RUN_ID="$RUN_ID"');
    // lo heredado de otra terminal no cuenta: la ventana y los refs de la consola se borran al preparar el destino
    expect(lib).toContain("unset ETL_AJUSTE_WINDOW_CONFIRMED ETL_AJUSTE_REF_TEST ETL_AJUSTE_REF_PRODUCTION");
    expect(lib).not.toMatch(/export [^\n]*ETL_AJUSTE_WINDOW_CONFIRMED/);
    // helpers: mismo mapeo de códigos que rb_etl y --dry-run como rb_etl_mut
    expect(lib).toContain('node scripts/etl/ajuste-contractual.mjs "$cmd" "$@"');
    expect(lib).toContain("BLOQUEADO (exit 2)"); expect(lib).toContain("RECONCILIACION_REQUERIDA (exit 3)");
    expect(lib).toMatch(/rb_ajuste_mut\(\) \{ if \[\[ "\$DRY_RUN" == "1" \]\]; then rb_info "DRY-RUN ajuste \$\*"; else rb_ajuste "\$@"; fi; \}/);
    // la consola escribe sus artefactos fuera del repositorio: el estado del ajuste cuelga del mismo directorio protegido de F1–F3
    expect(lib).toMatch(/case "\$resolved" in "\$REPO_ROOT"\*\) rb_die "el directorio de estado no puede estar dentro del repositorio"/);
  });

  it("65, 70, 75 y 80 (escriben): argumentos, ventana, ref exportado solo después de la frase, crones pausados y la fase del lote; sin reintentos del COMMIT", () => {
    for (const [phase, name] of writerSteps) {
      const code = stepCode(name);
      const at = (needle: string) => code.indexOf(needle);
      const confirm = code.search(/^rb_confirm_window\s*$/m);
      expect(confirm, name).toBeGreaterThan(-1);
      expect(at("rb_ajuste_phase_args"), name).toBeGreaterThan(-1);
      expect(at("rb_ajuste_phase_args"), `${name}: valida los argumentos antes de pedir la frase`).toBeLessThan(confirm);
      expect(at('export ETL_AJUSTE_WINDOW_CONFIRMED="$PROJECT_REF"'), name).toBeGreaterThan(confirm);
      expect(at("rb_require_crons_paused"), name).toBeGreaterThan(at('export ETL_AJUSTE_WINDOW_CONFIRMED="$PROJECT_REF"'));
      expect(at(`rb_ajuste_phase ${phase}`), name).toBeGreaterThan(at("rb_require_crons_paused"));
      expect(code, name).toContain("RB_NEED_AUTH=0");
      expect(code, name).not.toMatch(/--force|retry|reintent/i);
    }
    const lib = read("lib.sh");
    // las frases de aprobación y de COMMIT ligan la orden al SHA exacto del archivo revisado
    expect(lib).toContain('rb_confirm "APRUEBO ${lot} ${sha:0:12}"');
    expect(lib).toContain('rb_confirm "COMMIT ${lot} ${sqlsha:0:12}"');
    // la consola concilia la relectura al terminar el COMMIT; un exit 3 no se reintenta y manda a --resolve
    const commit = lib.slice(lib.indexOf('rb_ajuste_run apply --lot "$lot" --mode commit'), lib.indexOf("# 4. Relectura conciliada"));
    expect(commit.match(/--mode commit/g)).toHaveLength(1);
    expect(commit).toMatch(/3\) rb_die [^\n]*NO se reintenta[^\n]*--resolve/);
    expect(lib.indexOf('rb_confirm "COMMIT ${lot}')).toBeLessThan(lib.indexOf('rb_ajuste_run apply --lot "$lot" --mode commit'));
    expect(lib.indexOf('rb_ajuste apply --lot "$lot" --mode rollback')).toBeLessThan(lib.indexOf('rb_confirm "COMMIT ${lot}'));
  });

  it("60 y 85 son de solo lectura: no aceptan, no generan SQL ni aplican, no exportan la ventana del ajuste y solo producción pide la frase (la consola la exige para conectar)", () => {
    for (const name of ["60-ajuste-preflight.sh", "85-ajuste-cierre.sh"]) {
      const code = stepCode(name);
      expect(code, name).not.toMatch(/\b(accept|sql|apply)\b/);
      expect(code, name).not.toContain("ETL_AJUSTE_WINDOW_CONFIRMED");
      expect(code, name).toContain('if [[ "$ENV_NAME" == "production" ]]; then rb_confirm_window; fi');
      expect(code, name).not.toMatch(/^rb_confirm_window\s*$/m);
      const confirm = code.indexOf("then rb_confirm_window; fi");
      const firstUse = code.search(/\brb_(ajuste_mut|etl_mut|require_crons_paused|psql|scalar)\b/);
      expect(confirm, `${name}: usa el destino antes de la frase de producción`).toBeLessThan(firstUse);
    }
    const sixty = stepCode("60-ajuste-preflight.sh");
    expect(sixty).toContain("rb_require_crons_paused");
    expect(sixty).toContain('[[ -f "$F3_CONFIG" ]] || rb_die');
    expect(sixty).toContain('rb_ajuste_mut expected --f3-config "$(rb_win_path "$F3_CONFIG")"');
    expect(sixty.indexOf("rb_ajuste_mut snapshot")).toBeLessThan(sixty.indexOf("rb_ajuste_mut preflight"));
    expect(sixty.indexOf("rb_ajuste_mut preflight")).toBeLessThan(sixty.indexOf("rb_ajuste_mut expected"));
    expect(sixty).toContain('[[ -f "$AJUSTE_DIR/antes.json" ]]');   // la preimagen es única: si existe no se pide otra
  });

  it("85 nunca escribe sobre la línea base legacy: referencia obligatoria fuera de local, registro solo en local, ruta explícita, nueva y copia con cp -n", () => {
    const code = stepCode("85-ajuste-cierre.sh");
    expect(code).toContain('[[ -n "${ETL_BASELINE_FINGERPRINT:-}" ]] || rb_die "ETL_BASELINE_FINGERPRINT es obligatoria fuera de local');
    expect(code).toContain('[[ "$RECORD" != "1" || "$ENV_NAME" == "local" ]] || rb_die');
    expect(code).toContain('cp -n "$FP_NOW" "$OUT"');
    expect(code).not.toMatch(/\bcp (?!-n)/);
    expect(code).not.toMatch(/\b(mv|rm|ln|tee)\b[^\n]*(FP_LEGACY|ETL_BASELINE_FINGERPRINT|FP_DEFAULT)/);
    expect(code).not.toMatch(/ETL_BASELINE_FINGERPRINT=/);       // el paso lee la referencia; nunca la asigna
    expect(code).not.toMatch(/>\s*"?\$\{?(FP_LEGACY|FP_DEFAULT|ETL_BASELINE_FINGERPRINT)/);
    expect(code).toContain("ETL_AJUSTE_BASELINE_OUT");
    // las protecciones corren antes de cualquier orden de la consola
    expect(code.indexOf('[[ ! -e "$OUT" ]]')).toBeLessThan(code.indexOf("rb_ajuste_mut close"));
    expect(code.indexOf("--record-contractual-baseline solo se admite con --env local")).toBeLessThan(code.indexOf("rb_ajuste_mut close"));
    expect(code.indexOf("rb_ajuste_mut close")).toBeLessThan(code.indexOf("rb_etl_mut 3 fingerprint"));
    expect(code.indexOf("rb_etl_mut 3 fingerprint")).toBeLessThan(code.indexOf("fingerprint-diff"));
    expect(read("lib.sh")).toMatch(/4[)] rb_die "L9: línea base legacy INCOMPATIBLE/); expect(code).toContain("rb_ajuste_l9_diff \"$FP_LEGACY\" \"$FP_NOW\" declared");
  });

  it("50 se niega a repetirse sobre una instalación ajustada o con un COMMIT sin resolver, antes de toda conciliación, leyendo el journal con node", () => {
    const code = stepCode("50-reconcile.sh");
    const guard = code.indexOf('AJUSTE_JOURNAL="$STATE_BASE_POSIX/ajuste/journal.json"');
    expect(guard).toBeGreaterThan(code.indexOf("rb_confirm_window"));
    expect(guard).toBeLessThan(code.indexOf("rb_etl 3 reconcile-legacy"));
    expect(guard).toBeLessThan(code.indexOf("2. Segunda pasada de F3"));
    expect(guard).toBeLessThan(code.indexOf("rb_etl 3 fingerprint"));
    const block = code.slice(guard, code.indexOf('rb_info "1. Conciliación'));
    expect(block).toContain("steps?.commit"); expect(block).toContain("commitIntent");
    expect(block).toContain("reiniciar desde el paso 00 con un run-id nuevo"); expect(block).toContain("línea base legacy");
    expect(block).not.toMatch(/\bgrep\b|\bsed\b|\bawk\b/);
  });
});

describe.skipIf(!hasGitBash)("ajuste contractual: orquestación de los pasos 60–85 con dobles (sin base de datos)", () => {
  // Cada lote cerrado emite estas cinco órdenes, en este orden; los lotes de una fase van A → B2 → B3 → B4 (E-19).
  const lotSteps = (lot: string) => [`accept:${lot}`, `sql:${lot}`, `apply:rollback:${lot}`, `apply:commit:${lot}`, `apply:repeat:${lot}`];
  const lotsOf = (phase: string, letters: readonly string[] = LOT_LETTERS) => letters.map((letter) => `${phase}-${letter}`);
  const withConfig = (inst: ReturnType<typeof makeInstall>, env = "local", run = "e1") => { inst.writeF3Config(env, run); };
  const bashExe = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";

  it("run.sh: sin --to termina en 50; 60–85 solo corren con --to 85 o --from 60", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "ajuste-run-"));
    const log = path.join(tmp, "pasos.log").replace(/\\/g, "/");
    writeFileSync(path.join(tmp, "run.sh"), read("run.sh"));
    for (const step of STEP_NAMES) writeFileSync(path.join(tmp, `${step}.sh`), `#!/usr/bin/env bash\necho "${step}" >> "${log}"\n`);
    const ran = (...args: string[]) => {
      writeFileSync(log, "");
      execFileSync(bashExe, [path.join(tmp, "run.sh"), "--env", "local", ...args], { stdio: "pipe" });
      return readFileSync(log, "utf8").split("\n").filter(Boolean);
    };
    const firstEight = STEP_NAMES.slice(0, 8); const ajuste = STEP_NAMES.slice(9);   // 8 = el 55 (asignaciones), que no es del ajuste
    expect(ran()).toEqual(firstEight);                                                  // fin predeterminado: 50
    expect(ran("--from", "40")).toEqual(["40-f3", "50-reconcile"]);                     // desde un paso ≤ 50 sigue terminando en 50
    expect(ran("--to", "50")).toEqual(firstEight);
    expect(ran("--to", "85")).toEqual(STEP_NAMES);
    expect(ran("--from", "60", "--to", "85")).toEqual(ajuste);
    expect(ran("--from", "60")).toEqual(ajuste);                                        // desde 60, sin --to, llega hasta 85
    expect(ran("--from", "65", "--to", "70")).toEqual(["65-ajuste-honorarios", "70-ajuste-plan"]);
    expect(ran("--from", "50", "--to", "60")).toEqual(["50-reconcile", "55-asignaciones", "60-ajuste-preflight"]);
    expect(ran("--from", "55")).toEqual(["55-asignaciones"]);                             // desde 55, sin --to, solo el 55
    for (const step of ajuste) expect(ran("--from", step.slice(0, 2), "--to", step.slice(0, 2))).toEqual([step]);
  }, 120_000);

  // E-24 (23/11/2026): asignaciones (55) se aplica DESPUÉS del 85; --apply y --resoluciones no se admiten en un rango que llegue al ajuste.
  it.skipIf(!hasBash)("run.sh rechaza --apply y --resoluciones en un rango que llega al ajuste 60–85 (E-24), antes de ejecutar ningún paso", () => {
    for (const range of [["--from", "55", "--to", "85"], ["--from", "60"], ["--to", "85"]]) {
      let stderr = ""; let status = 0;
      try { execFileSync("bash", [path.join(dir, "run.sh"), "--env", "local", ...range, "--apply"], { stdio: "pipe", encoding: "utf8" }); } catch (error) { const e = error as { stderr?: string; status?: number }; stderr = String(e.stderr ?? ""); status = e.status ?? 1; }
      expect(status, range.join(" ")).not.toBe(0);
      expect(stderr, range.join(" ")).toMatch(/--apply solo se admite con/);
      expect(stderr, range.join(" ")).not.toMatch(/PASO /);
    }
  });

  it("60 lista entre las confirmaciones humanas de Test y producción la referencia contractual para el 85 (E-37)", () => {
    expect(read("60-ajuste-preflight.sh")).toContain("Referencia contractual aprobada por Marcelo disponible para el paso 85");
  });

  it("60: snapshot, preflight y expected --f3-config en ese orden; si antes.json ya existe lo conserva y sigue", () => {
    const inst = makeInstall(); withConfig(inst);
    const first = inst.run("60-ajuste-preflight.sh");
    expect(first.code, first.out).toBe(0);
    expect(inst.keys()).toEqual(["snapshot", "preflight", "expected"]);
    const expected = inst.calls()[2];
    expect(expected.args[0]).toBe("--f3-config"); expect(path.basename(expected.args[1])).toBe("fase3.local-e1.config.json");
    for (const lot of LOT_IDS) expect(first.out).toMatch(new RegExp(`${lot}: 1 OT, 1 filas, 1 escrituras · sha256 [0-9a-f]{12}`));
    expect(first.out).toContain("APRUEBO <lote> <12 primeros hex del SHA>");
    expect(first.out).toContain("no escribe sin esa frase");
    // segunda vez: la preimagen es única (la consola la rechazaría): no se vuelve a pedir
    inst.resetCalls();
    const second = inst.run("60-ajuste-preflight.sh");
    expect(second.code, second.out).toBe(0);
    expect(second.out).toContain("antes.json ya existe");
    expect(inst.keys()).toEqual(["preflight", "expected"]);
  }, 120_000);

  it("60 falla (exit ≠ 0) si falta la configuración F3, si el preflight o el esperado fallan, o si hay crones notif-% activos; y no acepta argumentos ajenos", () => {
    const missing = makeInstall();
    const noConfig = missing.run("60-ajuste-preflight.sh");
    expect(noConfig.code).not.toBe(0); expect(noConfig.out).toMatch(/falta la configuración F3/); expect(missing.keys()).toEqual([]);

    const pre = makeInstall(); withConfig(pre);
    const badPre = pre.run("60-ajuste-preflight.sh", { behavior: { preflightOk: false } });
    expect(badPre.code).not.toBe(0); expect(badPre.out).toMatch(/BLOQUEADO \(exit 2\)/);
    expect(pre.keys()).toEqual(["snapshot", "preflight"]);                               // expected no corre sobre un preflight en rojo

    const exp = makeInstall(); withConfig(exp);
    const badExp = exp.run("60-ajuste-preflight.sh", { behavior: { findings: 2 } });
    expect(badExp.code).not.toBe(0); expect(badExp.out).toMatch(/BLOQUEADO \(exit 2\)/);
    expect(exp.keys()).toEqual(["snapshot", "preflight", "expected"]);

    const crons = makeInstall(); withConfig(crons);
    const active = crons.run("60-ajuste-preflight.sh", { vars: { FAKE_CRON_ACTIVE: "3" } });
    expect(active.code).not.toBe(0); expect(active.out).toMatch(/quedan 3 crones notif-% activos/); expect(crons.keys()).toEqual([]);

    const extra = makeInstall(); withConfig(extra);
    const unknown = extra.run("60-ajuste-preflight.sh", { args: ["--lot", "A"] });
    expect(unknown.code).not.toBe(0); expect(unknown.out).toMatch(/argumento desconocido/); expect(extra.keys()).toEqual([]);
  }, 180_000);

  it("60 con --dry-run solo muestra las órdenes de la consola", () => {
    const inst = makeInstall(); withConfig(inst);
    const r = inst.run("60-ajuste-preflight.sh", { args: ["--dry-run"] });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("DRY-RUN ajuste snapshot"); expect(r.out).toContain("DRY-RUN ajuste preflight"); expect(r.out).toContain("DRY-RUN ajuste expected --f3-config");
    expect(inst.keys()).toEqual([]);
  }, 60_000);

  it("65 (local, --yes-local): lotes A, B2, B3 y B4 en ese orden, cada uno con aprobación, SQL, ROLLBACK, COMMIT y repetición; un segundo intento no repite nada", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(r.code, r.out).toBe(0);
    expect(inst.keys()).toEqual(lotsOf("65").flatMap(lotSteps));
    const accept = inst.calls()[0];
    expect(accept.args[accept.args.indexOf("--by") + 1]).toMatch(/\S/);                // quién aprueba, tomado del usuario del SO
    for (const call of inst.calls()) { expect(call.env).toBe("local"); expect(call.run).toBe("e1"); expect(call.window).toBe("local"); expect(call.state).toMatch(/local-e1[\\/]ajuste$/); }
    const journal = inst.journal("local", "e1");
    for (const lot of lotsOf("65")) expect(journal.lots[lot].steps.repeticion_sin_cambios).toBeTruthy();
    expect(r.out).toContain("lote 65-B4 cerrado");
    inst.resetCalls();
    const again = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(again.code, again.out).toBe(0);
    expect(inst.keys()).toEqual([]);                                                    // reanudable: lo ya cerrado se omite
    expect(again.out).toContain("lote 65-A ya cerrado, se omite");
  }, 180_000);

  it("70, 75 y 80 usan sus propios lotes y exigen los anteriores cerrados (la consola bloquea y el script se detiene)", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const blocked = inst.run("70-ajuste-plan.sh", { args: ["--yes-local"] });          // 65 sigue sin cerrarse
    expect(blocked.code).not.toBe(0); expect(blocked.out).toMatch(/BLOQUEADO \(exit 2\)/);
    expect(inst.keys()).toEqual(["accept:70-A", "sql:70-A", "apply:rollback:70-A"]);
    // con los lotes de 65 cerrados, 70 → 75 → 80 recorren sus propios lotes
    const all = makeInstall(); all.seed("local", "e1");
    for (const [phase, name] of writerSteps) {
      const r = all.run(name, { args: ["--yes-local"] });
      expect(r.code, `${phase}: ${r.out}`).toBe(0);
    }
    expect(all.keys().filter((k) => k.startsWith("apply:commit:"))).toEqual(LOT_IDS.map((lot) => `apply:commit:${lot}`));
  }, 360_000);

  it("--stop-after rollback detiene la fase tras el primer ensayo: no se aplica nada; --lot B2 no se salta al A", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--stop-after", "rollback"] });
    expect(r.code, r.out).toBe(0);
    expect(inst.keys()).toEqual(["accept:65-A", "sql:65-A", "apply:rollback:65-A"]);
    expect(r.out).toContain("terminado en ROLLBACK");
    expect(inst.keys().some((k) => k.startsWith("apply:commit"))).toBe(false);
    const b = makeInstall(); b.seed("local", "e1");
    const only = b.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "B2"] });
    expect(only.code).not.toBe(0);                                                      // 65-A no está cerrado: la consola lo rechaza
    expect(b.keys().some((k) => k.startsWith("apply:commit"))).toBe(false);
  }, 120_000);

  it("rechaza argumentos inválidos antes de tocar nada y --dry-run solo muestra las órdenes", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    for (const args of [["--lot", "C"], ["--lot", "B"], ["--lot", "B5"], ["--lot", "b2"], ["--stop-after", "commit"], ["--bogus"], ["--resolve"], ["--lot", "A", "--resolve", "--stop-after", "rollback"], ["--lot"]]) {
      const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", ...args] });
      expect(r.code, args.join(" ")).not.toBe(0);
    }
    expect(inst.keys()).toEqual([]);
    const dry = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--dry-run"] });
    expect(dry.code, dry.out).toBe(0); expect(dry.out).toContain("DRY-RUN ajuste accept --lot 65-A"); expect(dry.out).toContain("DRY-RUN ajuste apply --lot 65-B2 --mode commit"); expect(dry.out).toContain("DRY-RUN ajuste apply --lot 65-B4 --mode commit");
    expect(inst.keys()).toEqual([]);
  }, 180_000);

  it("aprobación ausente: sin la frase APRUEBO <lote> <12 hex del SHA del esperado.csv> el paso no acepta, no genera SQL y no aplica; sin COMMIT <lote> <12 hex del SHA del SQL> tampoco aplica", () => {
    const inst = makeInstall(); inst.seed("test", "t1");
    const win = `VENTANA ${REFS.test}`; const [approve, commit] = lotPhrases(inst, "test", "t1", "65-A");
    const run = (input: string) => inst.run("65-ajuste-honorarios.sh", { env: "test", run: "t1", input });
    const sha65A = inst.csvSha12("test", "t1", "65-A");
    for (const wrong of ["", "APRUEBO 65-A 000000000000", `APRUEBO 65-B ${sha65A}`, `APRUEBO 65-A ${sha65A.slice(0, 8)}`, approve.toLowerCase(), approve.replace(" ", "  "), "SIGUE", "SI"]) {
      const r = run(`${win}\n${wrong}\n`);
      expect(r.code, JSON.stringify(wrong)).not.toBe(0);
      expect(r.out).toContain(`Escriba exactamente: ${approve}`);
    }
    expect(inst.keys()).toEqual([]);                                                    // ni accept, ni sql, ni apply
    // aprobado pero sin frase de COMMIT (o con una equivocada): llega al ensayo y se detiene antes del COMMIT
    for (const wrong of ["", "COMMIT 65-A 000000000000", commit.toLowerCase(), "COMMIT 65-A"]) {
      inst.resetCalls();
      const r = run(`${win}\n${approve}\n${wrong}\n`);
      expect(r.code, JSON.stringify(wrong)).not.toBe(0);
      expect(r.out).toContain(`Escriba exactamente: ${commit}`);
      expect(inst.keys().some((k) => k.startsWith("apply:commit"))).toBe(false);
    }
    // la aprobación quedó ligada al SHA y el segundo intento no la pide otra vez (reanuda sin repetir accept, sql ni ensayo); con las frases correctas termina
    inst.resetCalls();
    const others = lotsOf("65", LOT_LETTERS.slice(1)).flatMap((lot) => lotPhrases(inst, "test", "t1", lot));          // B2, B3 y B4: aprobación y COMMIT de cada uno
    const ok = run(`${win}\n${commit}\n${others.join("\n")}\n`);
    expect(ok.code, ok.out).toBe(0);
    expect(inst.keys()).toEqual(["apply:commit:65-A", "apply:repeat:65-A", ...lotsOf("65", LOT_LETTERS.slice(1)).flatMap(lotSteps)]);
    expect(inst.journal("test", "t1").lots["65-A"].approval?.csvSha256.startsWith(sha65A)).toBe(true);
  }, 360_000);

  it("fallo de fase: cualquier orden de la consola que falle detiene la corrida (ni el siguiente paso del lote ni el lote siguiente)", () => {
    for (const [key, code, message] of [["accept:65-A", 2, /BLOQUEADO \(exit 2\)/], ["sql:65-A", 1, /error \(exit 1\)/], ["apply:rollback:65-A", 2, /BLOQUEADO \(exit 2\)/], ["apply:commit:65-A", 2, /BLOQUEADO \(exit 2\)/], ["apply:repeat:65-A", 3, /RECONCILIACION_REQUERIDA \(exit 3\)/]] as const) {
      const inst = makeInstall(); inst.seed("local", "e1");
      const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"], behavior: { fail: { [key]: code } } });
      expect(r.code, key).not.toBe(0);
      expect(r.out, key).toMatch(message);
      const keys = inst.keys();
      expect(keys.at(-1), key).toBe(key);                                              // la última orden es la que falló: nada corrió después
      expect(keys.some((k) => k.endsWith("65-B2")), key).toBe(false);
    }
  }, 360_000);

  it("fallo y reanudación: tras un fallo en la repetición, el siguiente intento no repite aprobación, SQL, ensayo ni COMMIT del lote A", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const failed = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"], behavior: { fail: { "apply:repeat:65-A": 1 } } });
    expect(failed.code).not.toBe(0);
    inst.resetCalls();
    const resumed = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(resumed.code, resumed.out).toBe(0);
    expect(inst.keys()).toEqual(["apply:repeat:65-A", ...lotsOf("65", LOT_LETTERS.slice(1)).flatMap(lotSteps)]);
  }, 300_000);

  it("pérdida de respuesta tras el COMMIT (exit 3): no se reintenta, pide «reconcile --lot <lote> --resolve» y bloquea hasta resolverlo", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const lost = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"], behavior: { commitLost: ["65-A"] } });
    expect(lost.code).not.toBe(0);
    expect(inst.keys()).toEqual(["accept:65-A", "sql:65-A", "apply:rollback:65-A", "apply:commit:65-A"]);   // un solo COMMIT, sin reintento ni repetición
    expect(lost.out).toMatch(/NO se reintenta/); expect(lost.out).toContain("--lot A --resolve"); expect(lost.out).toContain("reconcile --lot 65-A --resolve");
    expect(inst.journal("local", "e1").lots["65-A"].commitIntent).toBeTruthy();
    // el siguiente intento ni siquiera toca la consola mientras el COMMIT siga sin resolver
    inst.resetCalls();
    const blocked = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(blocked.code).not.toBe(0); expect(blocked.out).toMatch(/COMMIT sin resolver/); expect(inst.keys()).toEqual([]);
    // --resolve decide el lote indicado (reconcile --resolve) y después el paso continúa con la repetición sin volver a hacer COMMIT
    const resolve = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "A", "--resolve"] });
    expect(resolve.code, resolve.out).toBe(0);
    expect(inst.keys()).toEqual(["reconcile:65-A"]); expect(inst.calls()[0].args).toContain("--resolve");
    inst.resetCalls();
    const resumed = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(resumed.code, resumed.out).toBe(0);
    expect(inst.keys()).toEqual(["apply:repeat:65-A", ...lotsOf("65", LOT_LETTERS.slice(1)).flatMap(lotSteps)]);
  }, 420_000);

  it("dos aplicadores: mientras uno tiene el candado de la consola (journal.lock) el segundo es rechazado, no lo retira y no emite ninguna orden", async () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const hold = path.join(inst.root, "liberar"); const lock = path.join(inst.ajusteOf("local", "e1"), "journal.lock");
    const first = inst.runAsync("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "A", "--stop-after", "rollback"], behavior: { holdFile: posix(hold) } });
    const deadline = Date.now() + 60_000;
    while (!(existsSync(lock) && inst.keys().includes("apply:rollback:65-A")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(lock)).toBe(true);
    const before = inst.keys().length;
    const second = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "A"] });
    expect(second.code).not.toBe(0);
    expect(second.out).toMatch(/otro aplicador del ajuste en curso/);
    expect(inst.keys().length).toBe(before);                                            // el segundo no llegó a la consola
    expect(existsSync(lock)).toBe(true);                                                // y no retiró el candado del primero
    writeFileSync(hold, "ok");
    const done = await first;
    expect(done.code, done.out).toBe(0);
    expect(inst.keys().filter((k) => k.startsWith("apply:"))).toEqual(["apply:rollback:65-A"]);
    expect(existsSync(lock)).toBe(false);                                               // el candado lo libera quien lo tomó
  }, 240_000);

  it("un candado huérfano (journal.lock de un proceso caído) detiene el paso sin retirarlo y sin emitir órdenes", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const lock = path.join(inst.ajusteOf("local", "e1"), "journal.lock"); writeFileSync(lock, "apply pid 1 2026-11-21T00:00:00.000Z");
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/otro aplicador del ajuste en curso o uno terminó mal/); expect(r.out).toContain("apply pid 1");
    expect(inst.keys()).toEqual([]); expect(readFileSync(lock, "utf8")).toBe("apply pid 1 2026-11-21T00:00:00.000Z");
  }, 60_000);

  it("un lote vacío queda verificado (se aprueba su esperado.csv) y el paso sigue sin SQL ni aplicación", () => {
    const inst = makeInstall(); inst.seed("local", "e1", { emptyLots: ["65-B2"] });
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(r.code, r.out).toBe(0);
    expect(inst.keys()).toEqual([...lotSteps("65-A"), "accept:65-B2", ...lotSteps("65-B3"), ...lotSteps("65-B4")]);
    expect(r.out).toContain("lote 65-B2 vacío: verificado");
    expect(inst.journal("local", "e1").lots["65-B2"].empty).toBe(true);
    inst.resetCalls();
    const again = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(again.code, again.out).toBe(0);
    expect(inst.keys()).toEqual([]);                                                    // el lote vacío ya aprobado no vuelve a tocar la consola
  }, 420_000);

  it("una marca «vacío» que contradice al esperado vigente (que trae escrituras) no omite el lote: falla cerrado sin SQL ni aplicación", () => {
    const inst = makeInstall(); inst.seed("local", "e1");
    const file = path.join(inst.ajusteOf("local", "e1"), "journal.json");
    const journal = JSON.parse(readFileSync(file, "utf8")); journal.lots = { "65-A": { steps: {}, empty: true } }; writeFileSync(file, JSON.stringify(journal));
    const r = inst.run("65-ajuste-honorarios.sh", { args: ["--yes-local", "--lot", "A"] });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/inconsistencia del journal/);
    expect(inst.keys()).toEqual(["accept:65-A"]);
  }, 60_000);

  it("65 sin el paso 60 (sin journal) se detiene antes de la consola; con crones activos tampoco avanza", () => {
    const none = makeInstall(); none.writeF3Config("local", "e1");
    const noJournal = none.run("65-ajuste-honorarios.sh", { args: ["--yes-local"] });
    expect(noJournal.code).not.toBe(0); expect(noJournal.out).toMatch(/no existe el journal del ajuste/); expect(none.keys()).toEqual([]);
    const crons = makeInstall(); crons.seed("local", "e1");
    const active = crons.run("65-ajuste-honorarios.sh", { args: ["--yes-local"], vars: { FAKE_CRON_ACTIVE: "2" } });
    expect(active.code).not.toBe(0); expect(active.out).toMatch(/quedan 2 crones notif-% activos/); expect(crons.keys()).toEqual([]);
  }, 120_000);
});
