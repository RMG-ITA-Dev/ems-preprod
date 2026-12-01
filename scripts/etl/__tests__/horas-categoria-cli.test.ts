import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { buildReport, checkProblems, exitCodeOf, printReport, textSha, writeSqlInputs } from "../horas-categoria.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const etl = path.resolve(here, "..");
const cli = path.join(etl, "horas-categoria.mjs");
const manifest = path.join(etl, "manifests", "horas_categoria_v1.json");

describe("horas-categoria.mjs (CLI)", () => {
  it("se ejecuta cuando se lanza como script (la guarda de entrada funciona con la ruta del sistema, sea Windows o POSIX)", () => {
    const out = execFileSync(process.execPath, [cli, "verify-manifest", "--manifest", manifest], { encoding: "utf8" });
    expect(out).toMatch(/^manifiesto sha256 [0-9a-f]{64}/);
  });

  it("sin subcomando termina con código 64 y el uso, no en silencio", () => {
    const r = spawnSync(process.execPath, [cli], { encoding: "utf8" });
    expect(r.status).toBe(64);
    expect(r.stderr).toContain("uso: horas-categoria.mjs");
  });

  it("la guarda de entrada usa pathToFileURL (no concatena «file:///», que rompe las rutas POSIX)", () => {
    const source = readFileSync(cli, "utf8");
    expect(source).toContain("pathToFileURL(path.resolve(process.argv[1])).href");
    expect(source).not.toMatch(/file:\/\/\/\$\{process\.argv/);
  });

  it("el manifiesto declara los totales esperados de las 71 OT", () => {
    const m = JSON.parse(readFileSync(manifest, "utf8"));
    expect(m.expected).toEqual({ ot: 71, linesWithHours: 600, cells: 869, hours: "75034", sqrLines: 66 });
    expect(m.cots).toHaveLength(71);
  });

  it("el código de salida: 0 aplicar, 10 ya aplicado, y 2 siempre que haya problemas o una mezcla, también con la forma ya corregida", () => {
    expect(exitCodeOf({ verdict: "aplicar", problems: [] })).toBe(0);
    expect(exitCodeOf({ verdict: "ya-aplicado", problems: [] })).toBe(10);
    expect(exitCodeOf({ verdict: "ya-aplicado", problems: ["wo_not_approved = 1 (debe ser 0)"] })).toBe(2);
    expect(exitCodeOf({ verdict: "aplicar", problems: ["D10 2026.11.128: horasSQR > 0 pero sqr_id vacío"] })).toBe(2);
    expect(exitCodeOf({ verdict: "mezcla", problems: [] })).toBe(2);
    expect(exitCodeOf({ verdict: "deriva", problems: [] })).toBe(2);
  });

  it("un encargo Finalizado (override 7) es un aviso, no un problema: el cron finalize-engagements los finaliza a diario", () => {
    const checks = { missing_cots: [], duplicate_cots: [], wo_not_one: [], worksheet_not_one: [], wo_not_approved: 0, worksheet_not_approved: 0, override_finalized: 3, non_audit_categories: 0, duplicate_lines: 0, sqr_category_with_hours: 0, paso90: {} };
    const inventory = { wo: [{ cot: "2026.21.043", has_sqr_id: false }, { cot: "2026.11.128", has_sqr_id: false }] };
    expect(checkProblems({ checks, inventory, targetByCot: new Map(), requirePaso90: false })).toEqual([]);
    // el resto de las precondiciones sigue bloqueando
    expect(checkProblems({ checks: { ...checks, wo_not_approved: 1 }, inventory, targetByCot: new Map(), requirePaso90: false })).toEqual(["wo_not_approved = 1 (debe ser 0)"]);
  });

  it("el aviso de Finalizados llega al informe: report.finalized ordenado, línea AVISO impresa y report.json", () => {
    const checks = { missing_cots: [], duplicate_cots: [], wo_not_one: [], worksheet_not_one: [], wo_not_approved: 0, worksheet_not_approved: 0, override_finalized: 2, finalized_cots: ["2026.21.098", "2026.21.043"], non_audit_categories: 0, duplicate_lines: 0, sqr_category_with_hours: 0, paso90: {}, audit_ots_outside_scope: [] };
    const inventory = { scope: [], lines: [], cells: [], wo: [{ cot: "2026.21.098" }, { cot: "2026.11.128" }, { cot: "2026.21.043" }, { cot: "2026.11.130" }] };
    const manifestEmpty = { cots: [], expected: { ot: 0, linesWithHours: 0, cells: 0, hours: "0", sqrLines: 0 } };
    const report = buildReport({ manifest: manifestEmpty, targetByCot: new Map(), d35ByCot: new Map(), inventory, checks, requirePaso90: false });
    expect(report.finalized).toEqual(["2026.21.043", "2026.21.098"]);
    expect(report.problems.filter((p: string) => p.includes("override"))).toEqual([]);

    const lines: string[] = [];
    const log = console.log; const table = console.table;
    console.log = (...args: unknown[]) => { lines.push(args.join(" ")); }; console.table = () => {};
    try { printReport(report); } finally { console.log = log; console.table = table; }
    expect(lines.some((l) => l.includes("AVISO: 2 OT con el encargo Finalizado") && l.includes("2026.21.043, 2026.21.098"))).toBe(true);

    const dir = mkdtempSync(path.join(tmpdir(), "h95-"));
    writeSqlInputs({ manifest: manifestEmpty, targetByCot: new Map(), report, inventory, outDir: dir });
    expect(JSON.parse(readFileSync(path.join(dir, "report.json"), "utf8")).finalized).toEqual(["2026.21.043", "2026.21.098"]);

    // sin finalizados no hay línea de aviso
    const clean = buildReport({ manifest: manifestEmpty, targetByCot: new Map(), d35ByCot: new Map(), inventory, checks: { ...checks, override_finalized: 0, finalized_cots: [] }, requirePaso90: false });
    expect(clean.finalized).toEqual([]);
    const quiet: string[] = [];
    console.log = (...args: unknown[]) => { quiet.push(args.join(" ")); }; console.table = () => {};
    try { printReport(clean); } finally { console.log = log; console.table = table; }
    expect(quiet.some((l) => l.includes("AVISO"))).toBe(false);
  });

  it("los SQL de apply y de revert ya no abortan por override_finalized (sigue en el inventario de checks, como dato)", () => {
    for (const file of ["95-horas-categoria.sql", "95-horas-categoria-revert.sql"]) expect(readFileSync(path.join(etl, "runbook", file), "utf8")).not.toContain("override_finalized");
    const preflight = readFileSync(path.join(etl, "runbook", "95-horas-categoria-preflight.sql"), "utf8");
    expect(preflight).toContain("override_finalized");
    expect(preflight).toContain("finalized_cots");
    // el inventario trata NULL, 4 (Aprobado explícito) y 7 (Finalizado) como lo mismo: el cron pasa a 7 los encargos con override NULL o 4, también después del apply, sin impedir la reversa; el resto de overrides sigue dentro del md5
    expect(preflight).toMatch(/'override', CASE WHEN override_state IN \(4, 7\) THEN NULL ELSE override_state END/);
  });

  it("textSha da el mismo hash con CRLF y con LF (el manifiesto verifica igual en Windows con autocrlf y en Linux/macOS)", () => {
    const lf = Buffer.from("línea uno\nlínea dos\n", "utf8");
    const crlf = Buffer.from("línea uno\r\nlínea dos\r\n", "utf8");
    expect(textSha(crlf)).toBe(textSha(lf));
    expect(textSha(Buffer.from("otra\n"))).not.toBe(textSha(lf));
    const source = readFileSync(path.join(etl, "fase3-matrix.mjs"));
    const asLf = Buffer.from(source.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
    const asCrlf = Buffer.from(asLf.toString("latin1").replaceAll("\n", "\r\n"), "latin1");
    expect(textSha(asCrlf)).toBe(textSha(asLf));
  });
});
