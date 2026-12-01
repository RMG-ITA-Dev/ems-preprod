import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
});
