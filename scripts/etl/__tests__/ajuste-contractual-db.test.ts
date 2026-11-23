// T7/T8 (plan_v2.md §9): dos aplicadores CONCURRENTES contra la fixture desechable. Los dobles de shell no prueban los locks de PostgreSQL;
// esta prueba abre dos conexiones reales: la primera retiene el candado mientras duerme, la segunda espera y, al entrar, encuentra el lote ya aplicado
// y no cambia nada (cero DML). Solo corre si ETL_AJUSTE_TEST_DB nombra una base DESECHABLE (ems_rls_test*) en un servidor LOOPBACK con la
// estructura de las migraciones; sin ella se omite (CI la ejecuta tras `npm run test:rls`, que arma esa base).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runPsql } from "../fase1-db.mjs";
import { GOLDEN_DIR } from "./fixtures/write-ajuste-golden.mjs";

const DB = process.env.ETL_AJUSTE_TEST_DB ?? "";
const env = { ...process.env, PGDATABASE: DB } as NodeJS.ProcessEnv;
const safe = /^ems_rls_test[a-z0-9_]*$/.test(DB) && ["127.0.0.1", "localhost", "::1", ""].includes(process.env.PGHOST ?? "");
const golden = (name: string) => readFileSync(path.join(GOLDEN_DIR, name), "utf8");
const report = (stdout: string) => { const line = stdout.split("\n").find((l) => l.startsWith("AJUSTE_REPORT ")); return line ? JSON.parse(line.slice("AJUSTE_REPORT ".length)) : null; };
const run = (sql: string) => runPsql(sql, {}, { env, timeoutMs: 120_000 });
const hash = async () => (await run(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.wo_payment_installments x;`)).stdout.trim();

describe.skipIf(!safe)("T8 · dos aplicadores concurrentes contra la fixture (dos conexiones reales)", { timeout: 180_000 }, () => {
  it("el segundo espera el candado, entra con el lote ya aplicado y no cambia nada; la base queda como tras una sola aplicación", async () => {
    expect((await run(golden("fixture.sql"))).ok).toBe(true);
    try {
      const body = golden("65-B4.sql");
      const first = run(`BEGIN;\n${body}\nSELECT pg_sleep(4);\nCOMMIT;\n`);          // retiene el candado asesor y las tablas ~4 s
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const startedAt = Date.now();
      const second = run(`BEGIN;\n${body}\nCOMMIT;\n`);
      const [a, b] = await Promise.all([first, second]);
      expect(a.ok, a.stderr).toBe(true); expect(b.ok, b.stderr).toBe(true);
      expect(Date.now() - startedAt).toBeGreaterThan(1500); // el segundo no corrió en paralelo: esperó al primero
      const ra = report(a.stdout); const rb = report(b.stdout);
      expect(Object.keys(ra.counts).filter((k) => !k.endsWith("_noop") && k !== "ot_verificada").length).toBeGreaterThan(0);
      expect(Object.keys(rb.counts).filter((k) => !k.endsWith("_noop") && k !== "ot_verificada")).toEqual([]); // cero DML del segundo aplicador
      const settled = await hash();
      const third = await run(`BEGIN;\n${body}\nCOMMIT;\n`);
      expect(third.ok, third.stderr).toBe(true);
      expect(await hash()).toBe(settled);
    } finally {
      await run(golden("cleanup.sql"));
    }
  });
});
