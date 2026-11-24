// P-10(a) · Las CIFRAS REALES del ajuste contractual como prueba (antes solo las verificaba la revisión independiente con un script suelto):
//   214 cuotas · 80 / 11 / 123 · 28 OT en USD y 43 en BOB · Σ cuotas = honorario (±0,01 solo en 014, 139, 140, 141 y 006) · Σ % entre 99,99 y 100,01 ·
//   TC de la BASE en las facturadas en USD · 20 pendientes sin mes · 10 cuotas facturadas o cobradas con fecha acordada vacía (E-03) · lotes por nivel (E-19).
// Las mismas comprobaciones corren en tres niveles:
//   1. MANIFIESTO versionado (scripts/etl/snapshots/ajuste_contractual_pelaez_v4.json): siempre. Son las cifras congeladas del paquete.
//   2. FIXTURE sintética (versionada): siempre. Las invariantes por OT (Σ cuotas, Σ %, TC, plazo, estados) sobre el esperado que genera el código.
//   3. DATOS REALES: solo si están en disco (la BASE de Contabilidad, la preimagen de la base reconstruida y la configuración privada de F3 viven en bugs/ y
//      scripts/etl/*.config.json, ignorados por Git; en CI se omite como la prueba del libro real de T4). La preimagen se toma de ETL_AJUSTE_REAL_SNAPSHOT o, por
//      defecto, de la lectura de solo lectura del local reconstruido (bugs/plan_pagos/revision_20261123/07_snapshot.json).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPackage, DEFAULTS } from "../ajuste-contractual.mjs";
import { BATCHES, expectedToCsv, parseExpectedCsv } from "../ajuste-contractual-expected.mjs";
import { loadBudgetSource } from "../ajuste-contractual-budget.mjs";
import { buildExpectedPackage } from "../ajuste-contractual-ops.mjs";
import { ROUNDING_EXCEPTION_COTS } from "../ajuste-contractual-rules.mjs";
import { EXTRACTION_ROWS, buildFixture } from "./fixtures/ajuste-contractual-fixture.mjs";

const ROOT = path.resolve(__dirname, "../../..");
const cents = (value: unknown) => Math.round(Number(value) * 100);
type Row = Record<string, string>;
type Rule = { cot: string; targetCurrency: string; fee: { feeCents: bigint }; counts: { total: number; pendingWithoutMonth: number }; days: { days: number }; rows: Array<{ number: number; dates?: { legacyInvoiceDate?: boolean } }> };
type Extracted = { cot: string; installment_destination: number; status: string; invoice_tc: string };

/** Comprobaciones por OT sobre las filas del esperado (parseadas del CSV) frente a las reglas y a la BASE. Devuelve problemas y estadísticas. */
export function verifyExpected({ rows, rules, extraction }: { rows: Row[]; rules: Rule[]; extraction: Extracted[] }) {
  const problems: string[] = [];
  const stats = { cuotas: 0, estados: { Pending: 0, Invoiced: 0, Completed: 0 } as Record<string, number>, usd: 0, bob: 0, sinMes: 0, facturadasSinFechaAcordada: 0, sumTolerancia: [] as string[] };
  for (const rule of rules) {
    const cot = rule.cot; const own = rows.filter((x) => x.cot === cot);
    const g = (fase: string, entidad: string, clave: string, campo: string) => own.find((x) => x.fase === fase && x.entidad === entidad && x.clave === clave && x.campo === campo);
    const achieved = g("65", "work_order", "", "honorario_con_iva_derivado")?.despues ?? ""; const moneda = g("65", "work_order", "", "moneda")?.despues ?? "";
    if (moneda === "USD") stats.usd += 1; else stats.bob += 1;
    if (moneda !== rule.targetCurrency) problems.push(`${cot}: moneda ${moneda} ≠ regla ${rule.targetCurrency}`);
    const exception = ROUNDING_EXCEPTION_COTS.includes(cot);
    if (Math.abs(cents(achieved) - Number(rule.fee.feeCents)) > (exception ? 1 : 0)) problems.push(`${cot}: honorario alcanzado ${achieved} vs BASE ${Number(rule.fee.feeCents) / 100}`);
    const keys = [...new Set(own.filter((x) => x.fase === "70" && x.entidad === "installment" && x.accion !== "delete").map((x) => x.clave))];
    stats.cuotas += keys.length;
    if (keys.length !== rule.counts.total) problems.push(`${cot}: ${keys.length} cuotas y la regla trae ${rule.counts.total}`);
    let sum = 0; let pct = 0;
    for (const k of keys) { sum += cents(g("70", "installment", k, "importe")?.despues); pct += Number(g("70", "installment", k, "porcentaje")?.despues); }
    const diff = Math.abs(sum - cents(achieved));
    if (diff > (exception ? 1 : 0)) problems.push(`${cot}: Σ cuotas ${sum / 100} vs honorario ${achieved}`);
    if (diff > 0) stats.sumTolerancia.push(cot);
    if (pct < 99.99 || pct > 100.01) problems.push(`${cot}: Σ % ${pct}`);
    if (g("70", "plan", "", "dias_de_pago")?.despues !== String(rule.days.days)) problems.push(`${cot}: plazo ${g("70", "plan", "", "dias_de_pago")?.despues} vs ${rule.days.days}`);
    for (const x of extraction.filter((e) => e.cot === cot)) {
      const key = `cuota:${x.installment_destination}`; const state = g("75", "installment", key, "estado")?.despues ?? "Pending";
      stats.estados[state] = (stats.estados[state] ?? 0) + 1;
      if (state !== x.status) problems.push(`${cot} ${key}: estado ${state} vs BASE ${x.status}`);
      if (state !== "Pending") {
        if (!g("70", "installment", key, "fecha_acordada_facturacion")?.despues && !g("70", "installment", key, "fecha_acordada_pago")?.despues) stats.facturadasSinFechaAcordada += 1;
        if (moneda === "USD") {
          const inv = g("75", "installment", key, "tc_facturacion")?.despues; const pay = g("75", "installment", key, "tc_pago")?.despues;
          if (!inv) problems.push(`${cot} ${key}: facturada en USD sin TC`);
          if (state === "Completed" && pay !== inv) problems.push(`${cot} ${key}: TC de cobro ${pay} ≠ TC de facturación ${inv}`);
          // El TC es el de la BASE; única excepción: la 135 cuota 1 (E-10: Bs 290.026,44 y TC 12,06, con Bs 0,04 de diferencia aceptada).
          if (x.invoice_tc && Number(x.invoice_tc) !== Number(inv) && !(cot === "2026.11.135" && x.installment_destination === 1)) problems.push(`${cot} ${key}: TC ${inv} ≠ TC de la BASE ${x.invoice_tc}`);
        }
      }
    }
    stats.sinMes += rule.rows.filter((r) => r.dates?.legacyInvoiceDate).length;
  }
  return { problems, stats };
}

describe("P-10(a) · cifras del paquete congelado (manifiesto v4, versionado)", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "scripts/etl/snapshots/ajuste_contractual_pelaez_v4.json"), "utf8"));
  it("214 cuotas en 71 OT: 80 cobradas (76 + 4 retenciones), 11 facturadas y 123 pendientes, 20 de ellas sin mes", () => {
    expect(manifest.counts).toMatchObject({ installments: 214, ots: 71, completed: 76, retention: 4, invoiced: 11, pending: 123, pendingWithoutMonth: 20 });
    expect(manifest.counts.completed + manifest.counts.retention).toBe(80);
    expect(manifest.counts.completed + manifest.counts.retention + manifest.counts.invoiced + manifest.counts.pending).toBe(manifest.counts.installments);
  });
  it("28 OT en USD y 43 en BOB; las cinco excepciones de redondeo de CA-2 (E-10)", () => {
    expect(manifest.counts).toMatchObject({ usdOts: 28, bobOts: 43 });
    expect(manifest.counts.usdOts + manifest.counts.bobOts).toBe(71);
    expect(manifest.exceptions.feeRoundingTolerance.map((e: { cot: string }) => e.cot).sort()).toEqual(["2026.11.139", "2026.11.140", "2026.11.141", "2027.21.006", "2027.21.014"]);
    expect([...ROUNDING_EXCEPTION_COTS].sort()).toEqual(manifest.exceptions.feeRoundingTolerance.map((e: { cot: string }) => e.cot).sort());
  });
  it("el manifiesto v4 declara E-20 y E-26 y reemplaza al v3 sin tocarlo", () => {
    expect(manifest.version).toBe("v4"); expect(manifest.amendments).toEqual(expect.arrayContaining(["E-20", "E-26"]));
    expect(manifest.supersedes.manifest).toBe("scripts/etl/snapshots/ajuste_contractual_pelaez_v3.json");
    expect(manifest.outputs.reglas.file).toMatch(/reglas_por_ot_v4\.csv$/);
    expect(manifest.outputs.extracto.file).toMatch(/extracto_contractual_v1\.csv$/);            // el extracto no cambió: no se escribió uno nuevo
  });
});

describe("P-10(a) · las mismas invariantes sobre la fixture sintética (versionada)", () => {
  const fixture = buildFixture();
  const result = verifyExpected({ rows: parseExpectedCsv(fixture.csvFull) as Row[], rules: fixture.rules as unknown as Rule[], extraction: EXTRACTION_ROWS as unknown as Extracted[] });
  it("sin diferencias: honorario = BASE, Σ cuotas = honorario, Σ % en rango, plazo, estados y TC de la BASE en las facturadas en USD", () => {
    expect(result.problems).toEqual([]);
    expect(result.stats.cuotas).toBe(fixture.rules.reduce((sum: number, r: { counts: { total: number } }) => sum + r.counts.total, 0));
    expect(result.stats.estados).toEqual({ Pending: 8, Invoiced: 1, Completed: 8 });
    expect(result.stats.usd + result.stats.bob).toBe(6);
  });
  it("el verificador SÍ detecta una Σ de cuotas distinta, un TC distinto del de la BASE y una cuota facturada en USD sin TC (no es una prueba vacía)", () => {
    const rows = (parseExpectedCsv(fixture.csvFull) as Row[]).map((r) => ({ ...r }));
    const bad1 = rows.map((r) => (r.cot === "2027.11.007" && r.fase === "70" && r.clave === "cuota:1" && r.campo === "importe" ? { ...r, despues: "2500.10" } : r));
    expect(verifyExpected({ rows: bad1, rules: fixture.rules as unknown as Rule[], extraction: EXTRACTION_ROWS as unknown as Extracted[] }).problems.join("\n")).toMatch(/2027\.11\.007: Σ cuotas/);
    const bad2 = rows.map((r) => (r.cot === "2026.11.154" && r.fase === "75" && r.clave === "cuota:1" && r.campo === "tc_facturacion" ? { ...r, despues: "9.99" } : r));
    expect(verifyExpected({ rows: bad2, rules: fixture.rules as unknown as Rule[], extraction: EXTRACTION_ROWS as unknown as Extracted[] }).problems.join("\n")).toMatch(/TC 9\.99 ≠ TC de la BASE 10/);
    const bad3 = rows.map((r) => (r.cot === "2026.11.154" && r.fase === "75" && r.clave === "cuota:2" && r.campo === "tc_facturacion" ? { ...r, despues: "" } : r));
    expect(verifyExpected({ rows: bad3, rules: fixture.rules as unknown as Rule[], extraction: EXTRACTION_ROWS as unknown as Extracted[] }).problems.join("\n")).toMatch(/facturada en USD sin TC/);
  });
  it("E-19 sobre la fixture: la OT de nivel 3 va en B3 y las de nivel 4 en B4; ninguna en A ni en B2", () => {
    const lots = new Set(fixture.expected.ots.map((o: { lot: string }) => o.lot));
    expect([...lots].sort()).toEqual(["B3", "B4"]);
    for (const lot of BATCHES) expect(lot === "B3" || lot === "B4" ? lots.has(lot) : !lots.has(lot)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Datos reales (si están en disco)
// ---------------------------------------------------------------------------------------------
const SNAPSHOT_FILE = process.env.ETL_AJUSTE_REAL_SNAPSHOT ?? path.join(ROOT, "bugs/plan_pagos/revision_20261123/07_snapshot.json");
const F3_CONFIG = process.env.ETL_AJUSTE_REAL_F3_CONFIG ?? path.join(ROOT, "scripts/etl/fase3.local-ajc1.config.json");
const haveReal = existsSync(DEFAULTS.xlsx) && existsSync(DEFAULTS.schedule) && existsSync(SNAPSHOT_FILE) && existsSync(F3_CONFIG);

describe.skipIf(!haveReal)("P-10(a) · cifras REALES: la BASE de Contabilidad frente a la preimagen de la base reconstruida", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "scripts/etl/snapshots/ajuste_contractual_pelaez_v4.json"), "utf8"));
  const load = (() => {
    let cache: Promise<{ expected: any; result: ReturnType<typeof verifyExpected>; rules: Rule[]; rows: Row[] }> | null = null;
    return () => (cache ??= (async () => {
      const pkg = await buildPackage({ xlsxSha256: manifest.sources.base.sha256, rowAnchors: manifest.rowAnchors, rowsPerOt: manifest.rowsPerOt });
      const raw = readFileSync(SNAPSHOT_FILE, "utf8").split(/\r?\n/).find((l) => l.trim().startsWith("{")) as string;
      const expected = buildExpectedPackage({ pkg, snapshot: JSON.parse(raw), budgetSource: loadBudgetSource(F3_CONFIG), referenceDate: DEFAULTS.referenceDate });
      const rows = parseExpectedCsv(expectedToCsv(expected.rows)) as Row[];
      return { expected, rows, rules: pkg.rules as unknown as Rule[], result: verifyExpected({ rows, rules: pkg.rules as unknown as Rule[], extraction: pkg.extraction.rows as unknown as Extracted[] }) };
    })());
  })();

  it("el esperado no trae hallazgos y la BASE coincide en las 71 OT (honorario, moneda, plazo y estados)", async () => {
    const { expected, result } = await load();
    expect(expected.findings).toEqual([]);
    expect(result.problems).toEqual([]);
  }, 120_000);
  it("214 cuotas: 80 cobradas, 11 facturadas y 123 pendientes; 28 OT en USD y 43 en BOB", async () => {
    const { result } = await load();
    expect(result.stats.cuotas).toBe(214);
    expect(result.stats.estados).toEqual({ Completed: 80, Invoiced: 11, Pending: 123 });
    expect([result.stats.usd, result.stats.bob]).toEqual([28, 43]);
  }, 120_000);
  it("Σ cuotas = honorario: exacta en las 66 OT y con ±0,01 solo en 014, 139, 140, 141 y 006", async () => {
    const { result } = await load();
    expect(result.stats.sumTolerancia.sort()).toEqual(["2026.11.139", "2026.11.140", "2026.11.141", "2027.21.006", "2027.21.014"]);
  }, 120_000);
  it("20 pendientes sin mes: conservan la facturación del Legacy y su pago acordado se recalcula como facturación + plazo en calendario (E-26)", async () => {
    const { result, rows } = await load();
    expect(result.stats.sinMes).toBe(20);
    // Pago acordado nuevo de las 20 (decisión E-26, 23/11) y facturación del Legacy sin tocar.
    const E26: Array<[string, number, string, string]> = [
      ["2026.21.043", 2, "2026-02-27", "2026-03-06"], ["2026.21.043", 3, "2026-02-28", "2026-03-07"],
      ["2026.21.044", 2, "2026-02-26", "2026-03-05"], ["2026.21.044", 3, "2026-02-28", "2026-03-07"],
      ["2026.21.045", 2, "2026-02-26", "2026-03-05"], ["2026.21.045", 3, "2026-02-28", "2026-03-07"],
      ["2026.21.046", 2, "2026-02-26", "2026-03-05"], ["2026.21.046", 3, "2026-02-28", "2026-03-07"],
      ["2026.21.047", 2, "2026-02-26", "2026-03-05"], ["2026.21.047", 3, "2026-02-28", "2026-03-07"],
      ["2026.21.144", 1, "2026-09-14", "2026-10-14"], ["2026.21.144", 2, "2026-09-30", "2026-10-30"], ["2026.21.144", 3, "2026-10-16", "2026-11-15"],
      ["2026.21.153", 1, "2026-06-22", "2026-07-22"],
      ["2027.21.002", 2, "2027-03-30", "2027-04-06"], ["2027.21.003", 2, "2027-03-31", "2027-04-07"], ["2027.21.004", 2, "2027-03-31", "2027-04-07"],
      ["2027.21.006", 2, "2027-03-31", "2027-04-07"], ["2027.21.021", 2, "2027-03-31", "2027-04-07"], ["2027.21.024", 2, "2027-02-28", "2027-03-07"],
    ];
    const cell = (cot: string, n: number, campo: string) => rows.find((r) => r.fase === "70" && r.cot === cot && r.clave === `cuota:${n}` && r.campo === campo);
    for (const [cot, n, invoice, payment] of E26) {
      expect(cell(cot, n, "fecha_acordada_facturacion"), `${cot} c${n} facturación`).toMatchObject({ antes: invoice, despues: invoice, accion: "igual" });
      expect(cell(cot, n, "fecha_acordada_pago"), `${cot} c${n} pago`).toMatchObject({ despues: payment, accion: "update" });
      expect(cell(cot, n, "fecha_acordada_pago")?.fuente, `${cot} c${n} fuente`).toMatch(/E-26/);
    }
    // 144 cuota 3 pasa a vencida: su pago acordado (15/11/2026) es anterior a la fecha de referencia del plan (20/11/2026).
    expect(cell("2026.21.144", 3, "fecha_acordada_pago")!.despues < DEFAULTS.referenceDate).toBe(true);
  }, 120_000);
  it("10 cuotas facturadas o cobradas quedan con la fecha acordada vacía (E-03)", async () => {
    const { result } = await load();
    expect(result.stats.facturadasSinFechaAcordada).toBe(10);
  }, 120_000);
  it("E-19: con la base real ninguna OT es de nivel 0 o 1 (el lote A queda sin filas) y los niveles 2, 3 y 4 son 11, 6 y 54 OT", async () => {
    const { expected } = await load();
    const byLevel: Record<number, number> = {}; const byLot: Record<string, number> = {};
    for (const o of expected.ots as Array<{ level: number; lot: string }>) { byLevel[o.level] = (byLevel[o.level] ?? 0) + 1; byLot[o.lot] = (byLot[o.lot] ?? 0) + 1; }
    expect(byLevel).toEqual({ 2: 11, 3: 6, 4: 54 });
    expect(byLot).toEqual({ B2: 11, B3: 6, B4: 54 });
    expect(byLot.A).toBeUndefined();
  }, 120_000);
});
