// Bloque 2c · E-33 (E-25): el paso 85 en Test y producción compara también contra la huella contractual APROBADA por Marcelo, con una variable de entorno
// obligatoria (ETL_AJUSTE_CONTRACTUAL_BASELINE) y `fingerprint-diff --strict`; si falta, no existe o no coincide, el 85 falla.
// Las referencias de estas pruebas son archivos de FIXTURE creados en un directorio temporal: ninguna prueba registra una línea base real ni toca las del repositorio.
// (La parte de producción —frase de ventana y llamadas con la habilitación— está en runbook-produccion.test.ts; aquí, Test y local con los dobles del arnés.)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasBash, makeInstall, posix, RUNBOOK_DIR } from "./ajuste-runbook-harness";

const LEGACY_TEXT = '{"environment":"local","marker":"legacy"}';
const CONTRACTUAL_TEXT = '{"environment":"local","marker":"contractual-aprobada-fixture"}';
const stepCode = (name: string) => readFileSync(path.join(RUNBOOK_DIR, name), "utf8").split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");

describe("E-33 · guardas estáticas del paso 85", () => {
  const code = stepCode("85-ajuste-cierre.sh"); const lib = readFileSync(path.join(RUNBOOK_DIR, "lib.sh"), "utf8");
  it("la referencia contractual es obligatoria fuera de local, se valida ANTES de cualquier orden de la consola y se compara con --strict", () => {
    expect(code).toContain('FP_CONTRACTUAL="${ETL_AJUSTE_CONTRACTUAL_BASELINE:-}"');
    expect(code).toContain('rb_die "ETL_AJUSTE_CONTRACTUAL_BASELINE es obligatoria fuera de local');
    expect(code).toContain('rb_ajuste_l9_diff "$FP_CONTRACTUAL" "$FP_NOW" contractual');
    expect(lib).toMatch(/\[\[ "\$mode" == "contractual" \]\] && flag="--strict"/);
    expect(lib).toContain("NO coincide con la referencia contractual aprobada"); expect(lib).toContain("referencia contractual INCOMPATIBLE");
    expect(code.indexOf("ETL_AJUSTE_CONTRACTUAL_BASELINE es obligatoria")).toBeLessThan(code.indexOf("rb_ajuste_mut close"));
    expect(code.indexOf("falta la referencia contractual")).toBeLessThan(code.indexOf("rb_ajuste_mut close"));
    expect(code.indexOf('rb_ajuste_l9_diff "$FP_LEGACY" "$FP_NOW" declared')).toBeLessThan(code.indexOf('rb_ajuste_l9_diff "$FP_CONTRACTUAL" "$FP_NOW" contractual'));
    expect(code.indexOf('rb_ajuste_l9_diff "$FP_CONTRACTUAL" "$FP_NOW" contractual')).toBeLessThan(code.indexOf('cp -n "$FP_NOW" "$OUT"'));
  });
  it("el paso lee la referencia contractual y nunca la asigna, mueve, borra ni escribe; el 60 no la usa (todavía no existe al tomar la preimagen)", () => {
    expect(code).not.toMatch(/ETL_AJUSTE_CONTRACTUAL_BASELINE=/);
    expect(code).not.toMatch(/\b(mv|rm|ln|tee|cp)\b[^\n]*(FP_CONTRACTUAL|ETL_AJUSTE_CONTRACTUAL_BASELINE)/);
    expect(code).not.toMatch(/>\s*"?\$\{?(FP_CONTRACTUAL|ETL_AJUSTE_CONTRACTUAL_BASELINE)/);
    expect(stepCode("60-ajuste-preflight.sh")).not.toContain("ETL_AJUSTE_CONTRACTUAL_BASELINE");
  });
  it("la referencia solo se REGISTRA en local, con --record-contractual-baseline (E-25): ningún otro camino del paso escribe una línea base", () => {
    expect(code).toContain('[[ "$RECORD" != "1" || "$ENV_NAME" == "local" ]] || rb_die');
    expect(code.match(/cp -n /g)).toHaveLength(1);
  });
});

describe.skipIf(!hasBash)("E-33 · el paso 85 con los dobles del arnés (Test y local)", () => {
  const setup = (env = "test", run = "t1") => {
    const inst = makeInstall(); inst.writeF3Config(env, run);
    const legacy = posix(path.join(inst.root, "base", "legacy.json")); mkdirSync(path.dirname(legacy), { recursive: true }); writeFileSync(legacy, LEGACY_TEXT);
    const ref = posix(path.join(inst.root, "base", "contractual-aprobada.json")); writeFileSync(ref, CONTRACTUAL_TEXT);
    const step = (args: string[] = [], vars: Record<string, string> = {}, behavior: Record<string, unknown> = {}) => inst.run("85-ajuste-cierre.sh", { env, run, args, vars: { ETL_BASELINE_FINGERPRINT: legacy, ...vars }, behavior });
    return { inst, legacy, ref, step };
  };
  const untouched = (legacy: string, ref: string) => { expect(readFileSync(legacy, "utf8")).toBe(LEGACY_TEXT); expect(readFileSync(ref, "utf8")).toBe(CONTRACTUAL_TEXT); };

  it("Test: la variable es OBLIGATORIA; sin ella, vacía o con un archivo que no existe, el paso se detiene antes de la consola", () => {
    const { inst, legacy, ref, step } = setup();
    const none = step();
    expect(none.code).not.toBe(0); expect(none.out).toMatch(/ETL_AJUSTE_CONTRACTUAL_BASELINE es obligatoria fuera de local/); expect(inst.keys()).toEqual([]);
    const empty = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: "" });
    expect(empty.code).not.toBe(0); expect(empty.out).toMatch(/es obligatoria fuera de local/); expect(inst.keys()).toEqual([]);
    const missing = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: posix(path.join(inst.root, "no-existe.json")) });
    expect(missing.code).not.toBe(0); expect(missing.out).toMatch(/falta la referencia contractual/); expect(inst.keys()).toEqual([]);
    untouched(legacy, ref);
  }, 180_000);

  it("Test: la referencia no puede ser la legacy (por otra ruta o con el mismo contenido); se rechaza antes de la consola", () => {
    const { inst, legacy, ref, step } = setup();
    const same = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: legacy });
    expect(same.code).not.toBe(0); expect(same.out).toMatch(/apunta a la línea base LEGACY/);
    const other = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: `${path.dirname(legacy)}/../base/legacy.json` });
    expect(other.code).not.toBe(0); expect(other.out).toMatch(/apunta a la línea base LEGACY/);
    const copy = posix(path.join(inst.root, "base", "copia-de-la-legacy.json")); writeFileSync(copy, LEGACY_TEXT);
    const identical = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: copy });
    expect(identical.code).not.toBe(0); expect(identical.out).toMatch(/idéntica a la línea base legacy/);
    expect(inst.keys()).toEqual([]); untouched(legacy, ref);
  }, 240_000);

  it("Test: con la referencia y la huella idéntica, compara con la legacy (71 OT declaradas) y después contra la referencia con --strict, sin escribir ni tocar ninguna", () => {
    const { inst, legacy, ref, step } = setup();
    const before = readdirSync(inst.root).sort();
    const r = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref });
    expect(r.code, r.out).toBe(0);
    expect(inst.keys()).toEqual(["close", "fase3 fingerprint", "fingerprint-diff", "fingerprint-diff"]);
    const [declared, strict] = inst.calls().filter((c) => c.cmd === "fingerprint-diff");
    expect(declared.args).not.toContain("--strict"); expect(path.basename(declared.args[declared.args.indexOf("--a") + 1])).toBe("legacy.json");
    expect(strict.args).toContain("--strict"); expect(path.basename(strict.args[strict.args.indexOf("--a") + 1])).toBe("contractual-aprobada.json");
    expect(strict.args[strict.args.indexOf("--b") + 1]).toMatch(/fase3-f3-test-t1\.fingerprint\.json$/);
    expect(r.out).toMatch(/idéntica a la referencia contractual aprobada/);
    untouched(legacy, ref); expect(readdirSync(path.join(inst.root, "base")).sort()).toEqual(["contractual-aprobada.json", "legacy.json"]); expect(readdirSync(inst.root).sort()).toEqual(before);
  }, 180_000);

  it("Test: si la huella NO coincide (exit 2), la referencia es incompatible (exit 4) o la consola falla, el 85 FALLA y la referencia queda intacta", () => {
    for (const [code, message] of [[2, /NO coincide con la referencia contractual aprobada/], [4, /referencia contractual INCOMPATIBLE/], [1, /fingerprint-diff/]] as const) {
      const { inst, legacy, ref, step } = setup();
      const r = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref }, { strictDiffCode: code });
      expect(r.code, String(code)).not.toBe(0); expect(r.out, String(code)).toMatch(message);
      expect(inst.keys().at(-1)).toBe("fingerprint-diff"); untouched(legacy, ref);
    }
  }, 300_000);

  it("Test: la comparación contractual no sustituye a la legacy: si la comparación declarada contra la legacy falla, el 85 falla sin llegar a la contractual", () => {
    const { inst, legacy, ref, step } = setup();
    const r = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref }, { diffCode: 2 });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/fuera de las 71 OT declaradas/);
    expect(inst.keys()).toEqual(["close", "fase3 fingerprint", "fingerprint-diff"]); untouched(legacy, ref);
  }, 180_000);

  it("Test: --dry-run muestra la comparación contractual estricta y no llama a ninguna consola; la variable se exige igual", () => {
    const { inst, ref, step } = setup();
    const dry = step(["--dry-run"], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref });
    expect(dry.code, dry.out).toBe(0); expect(dry.out).toContain("DRY-RUN ajuste fingerprint-diff --strict --a <referencia contractual aprobada>"); expect(inst.keys()).toEqual([]);
    const dryNone = step(["--dry-run"]);
    expect(dryNone.code).not.toBe(0); expect(dryNone.out).toMatch(/ETL_AJUSTE_CONTRACTUAL_BASELINE es obligatoria/);
  }, 120_000);

  it("Test: --record-contractual-baseline sigue prohibido (E-25: solo Marcelo, solo en local); no se crea ninguna referencia", () => {
    const { inst, legacy, ref, step } = setup();
    const out = posix(path.join(inst.root, "nuevo", "contractual.json"));
    const r = step(["--record-contractual-baseline"], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref, ETL_AJUSTE_BASELINE_OUT: out });
    expect(r.code).not.toBe(0); expect(r.out).toMatch(/solo se admite con --env local/); expect(inst.keys()).toEqual([]); expect(existsSync(out)).toBe(false); untouched(legacy, ref);
  }, 120_000);

  it("local: la variable es opcional (sin ella avisa «NO SE COMPARÓ»); si se indica, compara con --strict y falla si no coincide; no se combina con el registro", () => {
    const { inst, ref, step } = setup("local", "e1");
    const out = posix(path.join(inst.root, "nuevo", "contractual.json"));
    const without = step();
    expect(without.code, without.out).toBe(0); expect(without.out).toMatch(/L9 contra la referencia contractual NO SE COMPARÓ/); expect(inst.keys()).toEqual(["close", "fase3 fingerprint", "fingerprint-diff"]);
    inst.resetCalls();
    const withRef = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref });
    expect(withRef.code, withRef.out).toBe(0); expect(inst.keys()).toEqual(["close", "fase3 fingerprint", "fingerprint-diff", "fingerprint-diff"]);
    inst.resetCalls();
    const bad = step([], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref }, { strictDiffCode: 2 });
    expect(bad.code).not.toBe(0); expect(bad.out).toMatch(/NO coincide con la referencia contractual aprobada/);
    inst.resetCalls();
    const both = step(["--record-contractual-baseline"], { ETL_AJUSTE_CONTRACTUAL_BASELINE: ref, ETL_AJUSTE_BASELINE_OUT: out });
    expect(both.code).not.toBe(0); expect(both.out).toMatch(/no se combina con --record-contractual-baseline/); expect(inst.keys()).toEqual([]); expect(existsSync(out)).toBe(false);
  }, 300_000);

  it("local: registrar la referencia (acto de Marcelo) sigue como antes y NO exige la variable: solo cierre y comparación con la legacy, sin comparación contractual", () => {
    const { inst, step } = setup("local", "e1");
    const out = posix(path.join(inst.root, "nuevo", "contractual.json"));
    const r = step(["--record-contractual-baseline"], { ETL_AJUSTE_BASELINE_OUT: out });
    expect(r.code, r.out).toBe(0); expect(inst.keys()).toEqual(["close", "fase3 fingerprint", "fingerprint-diff"]); expect(existsSync(out)).toBe(true);
    expect(r.out).toMatch(/se registrará la referencia contractual en esta corrida/);
  }, 180_000);
});
