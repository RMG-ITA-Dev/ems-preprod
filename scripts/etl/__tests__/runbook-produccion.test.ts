// Revisión adversarial de Fable (18/11/2026) sobre el PR #428: guardas de producción que debían repetirse en cada paso, evidencia del respaldo,
// vínculo de la CLI, variables heredadas de la terminal y comprobaciones de contrato. Todo con bash real y repositorios git de juguete; nada toca Supabase.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWN_REFS } from "../fase1-db.mjs";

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
    expect(gate(repo, { ETL_PRODUCTION_BASE_BRANCH: "staging" })).toMatchObject({ code: expect.not.stringMatching(/^0$/) });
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
    const steps = ["10-reset.sh", "11-recover-reset.sh", "15-crones.sh", "20-f1.sh", "30-f2.sh", "35-bajas.sh", "40-f3.sh", "50-reconcile.sh"];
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
  const big = (withHeader: boolean) => Buffer.concat([withHeader ? header : Buffer.from("no es un dump\n"), Buffer.alloc(1_300_000, 97)]);
  const check = (dump: string | null) => withLib(`rb_require_prod_dump; echo DUMP_OK`, dump === null ? {} : { ETL_PROD_DUMP: dump });

  it.skipIf(!hasBash)("exige un respaldo que exista, pese más de 1 MB, sea de las últimas 48 h y sea legible; registra tamaño y SHA-256", () => {
    expect(check(null).code).not.toBe(0);                                                       // sin ruta y sin respuesta
    expect(check(posix(path.join(tmp, "no-existe.dump"))).out).toMatch(/no existe el respaldo/);
    expect(check(file("chico.dump", Buffer.from("x".repeat(100)))).out).toMatch(/menos de 1 MB/);
    expect(check(file("viejo.dump", big(true), 72)).out).toMatch(/más de 48 horas/);
    expect(check(file("basura.dump", big(false))).out).toMatch(/no es legible/);
    const ok = check(file("bueno.sql", big(true)));
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/respaldo de producción: bueno\.sql · \d+ bytes · .* · sha256 [0-9a-f]{16}…/);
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
    const run = (prev: string, env: Record<string, string> = {}) => withLib(`B="$(cygpath -u "${posix(bin)}")"; export PATH="$B:$PATH"; [ "$(command -v supabase)" = "$B/supabase" ] || { echo "FALTA_SUPABASE_FALSO"; exit 9; }; cd "${posix(proj)}"; rb_restore_link "${prev}"; echo "RC=$?"; if [ -e supabase/.temp/project-ref ]; then echo "VINCULO=$(cat supabase/.temp/project-ref)"; else echo "VINCULO=ninguno"; fi`, env);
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
    expect(f3.indexOf("ARRAY[0, 2, 3]")).toBeLessThan(f3.indexOf("rb_write_config 3"));
    // El texto que compara es el que normaliza Postgres a partir de la migración (funcion IN → = ANY (ARRAY[...])).
    const migration = readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20251204000002_cero_02_functions_tables_views.sql"), "utf8");
    expect(migration).toContain("COALESCE(funcion, -1) = ANY (ARRAY[0, 2, 3])");
  });

  it("el pre-vuelo no depende del código de salida de mapfile (siempre 0): captura la salida de node y falla si node falla", () => {
    const pre = read("00-preflight.sh");
    expect(pre).toContain('pf_list="$(PF_F2=');
    expect(pre).toMatch(/\)" \|\| rb_die "no se pudieron leer las configuraciones base locales/);
    expect(pre).toContain('mapfile -t files <<< "$pf_list"');
    expect(pre).not.toMatch(/mapfile -t files < <\(/);
  });
});
