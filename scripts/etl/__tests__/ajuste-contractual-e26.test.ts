// Bloque 2c · E-26 (paquete v4): las 20 cuotas pendientes sin mes de proyección conservan la FACTURACIÓN acordada del Legacy y su PAGO acordado se recalcula
// como facturación + plazo de la OT (el de la BASE), en días calendario, con la regla del sistema (computePaymentDate). Nada más debe cambiar respecto de v3.
//   1. Unidad: `paymentFromInvoice` = `computePaymentDate` de src/lib/workOrderPaymentPlan.ts.
//   2. Fixture (siempre): una OT con cuotas sin mes → facturación intacta, pago = facturación + plazo de la BASE (no el del plan), fuente «E-26» y hallazgo si falta la facturación.
//   3. Clasificador de diferencias v3 → v4 con controles negativos (una celda ajena a E-26 hace fallar la comparación).
//   4. Historia: v1, v2 y v3 siguen con sus SHA; v4 los reemplaza sin tocarlos.
//   5. Datos reales (solo si están en disco): el esperado v3 (reconstruido con el código anterior y guardado en bugs/) frente al v4 sobre la misma preimagen: solo cambian las
//      20 fechas de pago (y la fuente de las 40 fechas acordadas de esas cuotas, y el conteo de campos del «resultado» de la fase 70 de sus OT).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computePaymentDate } from "../../../src/lib/workOrderPaymentPlan";
import { buildPackage, DEFAULTS } from "../ajuste-contractual.mjs";
import { buildExpected, expectedToCsv, parseExpectedCsv } from "../ajuste-contractual-expected.mjs";
import { loadBudgetSource } from "../ajuste-contractual-budget.mjs";
import { buildExpectedPackage } from "../ajuste-contractual-ops.mjs";
import { generateLotSql } from "../ajuste-contractual-sql.mjs";
import { buildOtRules, otRuleToCsvRow, paymentFromInvoice, pendingDates, RULES_CSV_COLUMNS } from "../ajuste-contractual-rules.mjs";
import { BUDGET_TARGETS, EXTRACTION_ROWS, FIXTURE_REFERENCE_DATE, SNAPSHOT, buildFixture } from "./fixtures/ajuste-contractual-fixture.mjs";

const ROOT = path.resolve(__dirname, "../../..");
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
// Los manifiestos versionados se guardan con LF en el repositorio, pero un checkout de Windows con core.autocrlf=true los deja con CRLF: su SHA registrado es el del contenido LF.
const shaLf = (file: string) => createHash("sha256").update(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex");
type Row = Record<string, string>;

// ---------------------------------------------------------------------------------------------
// Las 20 cuotas de E-26: [COT, cuota, facturación del Legacy (no cambia), pago acordado NUEVO]
// ---------------------------------------------------------------------------------------------
export const E26_CELLS: Array<[string, number, string, string]> = [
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

const cellKey = (r: Row) => [r.fase, r.cot, r.entidad, r.clave, r.campo].join("|");

/** Compara dos esperados completos (v3 → v4) y devuelve todo lo que cambió fuera de lo que E-26 autoriza. `allowed` = «COT|cuota:N» de las cuotas de E-26. */
export function diffOutsideE26(before: Row[], after: Row[], allowed: Set<string>): { problems: string[]; changedPayments: number; changedSources: number; changedResults: number } {
  const problems: string[] = []; let changedPayments = 0; let changedSources = 0; let changedResults = 0;
  const byKey = new Map(after.map((r) => [cellKey(r), r]));
  if (before.length !== after.length) problems.push(`cambió la cantidad de filas: ${before.length} → ${after.length}`);
  const otsOfE26 = new Set([...allowed].map((k) => k.split("|")[0]));
  for (const a of before) {
    const b = byKey.get(cellKey(a));
    if (!b) { problems.push(`falta en v4: ${cellKey(a)}`); continue; }
    const changed = (Object.keys(a) as string[]).filter((c) => a[c] !== b[c]);
    if (!changed.length) continue;
    const inE26 = a.fase === "70" && a.entidad === "installment" && allowed.has(`${a.cot}|${a.clave}`);
    if (inE26 && a.campo === "fecha_acordada_pago") {
      const extra = changed.filter((c) => !["despues", "accion", "fuente"].includes(c));
      if (extra.length) problems.push(`${cellKey(a)}: cambió ${extra.join(", ")}`);
      else if (!/E-26/.test(b.fuente)) problems.push(`${cellKey(a)}: la fuente no dice E-26`);
      else changedPayments += 1;
    } else if (inE26 && a.campo === "fecha_acordada_facturacion") {
      const extra = changed.filter((c) => c !== "fuente");
      if (extra.length) problems.push(`${cellKey(a)}: la facturación del Legacy cambió (${extra.join(", ")})`);
      else if (!/E-26/.test(b.fuente)) problems.push(`${cellKey(a)}: la fuente no dice E-26`);
      else changedSources += 1;
    } else if (a.fase === "70" && a.entidad === "ot" && a.campo === "resultado" && otsOfE26.has(a.cot)) {
      const extra = changed.filter((c) => c !== "despues");
      if (extra.length) problems.push(`${cellKey(a)}: cambió ${extra.join(", ")} (el nivel o el lote de la OT no debe cambiar)`);
      else changedResults += 1;
    } else problems.push(`${cellKey(a)}: cambió ${changed.map((c) => `${c} «${a[c]}» → «${b[c]}»`).join("; ")}`);
  }
  return { problems, changedPayments, changedSources, changedResults };
}

// ---------------------------------------------------------------------------------------------
describe("E-26 · paymentFromInvoice es la misma regla que computePaymentDate de EMS", () => {
  const invoices = ["2026-02-27", "2026-02-28", "2026-12-30", "2027-02-28", "2028-02-28", "2026-10-16", "2027-03-31", "2026-01-01"];
  it("suma días CALENDARIO en UTC igual que el sistema, incluidos fin de mes, fin de año y bisiestos", () => {
    for (const invoice of invoices) for (const days of [1, 7, 15, 30, 45, 240]) expect(paymentFromInvoice(invoice, days), `${invoice} + ${days}`).toBe(computePaymentDate(invoice, days));
  });
  it("ejemplos de la decisión: 27/02/2026 + 7 = 06/03/2026 y 16/10/2026 + 30 = 15/11/2026; acepta una fecha con hora", () => {
    expect(paymentFromInvoice("2026-02-27", 7)).toBe("2026-03-06");
    expect(paymentFromInvoice("2026-10-16", 30)).toBe("2026-11-15");
    expect(paymentFromInvoice("2026-10-16T00:00:00+00:00", 30)).toBe("2026-11-15");
  });
  it("sin facturación no hay pago (null) y un plazo inválido lanza error", () => {
    expect(paymentFromInvoice("", 7)).toBeNull(); expect(paymentFromInvoice(null, 7)).toBeNull();
    for (const bad of [0, -3, 7.5, Number.NaN]) expect(() => paymentFromInvoice("2026-02-27", bad)).toThrow(/plazo inválido/);
  });
  it("pendingDates sin mes marca la facturación del Legacy y el plazo con el que se recalcula el pago; con mes o con override no", () => {
    expect(pendingDates({ cot: "2026.21.043", number: 2, projectionMonth: "", paymentDays: 7 })).toMatchObject({ legacyInvoiceDate: true, paymentFromInvoiceDays: 7, agreedInvoiceDate: null, agreedPaymentDate: null });
    expect(pendingDates({ cot: "2026.21.043", number: 2, projectionMonth: "2026-12", paymentDays: 7 })).toMatchObject({ legacyInvoiceDate: false, paymentFromInvoiceDays: null, agreedPaymentDate: "2026-12-15", agreedInvoiceDate: "2026-12-08" });
    expect(pendingDates({ cot: "2027.21.018", number: 2, projectionMonth: "", paymentDays: 30 })).toMatchObject({ legacyInvoiceDate: false, agreedPaymentDate: "2027-04-15" });
  });
});

// ---------------------------------------------------------------------------------------------
describe("E-26 · el esperado sobre una OT sin mes de proyección (fixture 2027.11.007, cuotas 2 y 3 sin mes)", () => {
  const noMonthRows = EXTRACTION_ROWS.map((r: { cot: string; installment_destination: number }) => (r.cot === "2027.11.007" && [2, 3].includes(r.installment_destination) ? { ...r, projection_month: "" } : r));
  const build = (snapshot: unknown) => {
    const rules = buildOtRules(noMonthRows, { schedules: new Map(), referenceDate: FIXTURE_REFERENCE_DATE });
    return { rules, expected: buildExpected({ rules, extractionRows: noMonthRows, snapshot, budgetTargets: BUDGET_TARGETS, referenceDate: FIXTURE_REFERENCE_DATE }) };
  };
  const baseline = buildFixture();
  const { rules, expected } = build(SNAPSHOT);
  const cell = (cot: string, n: number, campo: string) => expected.rows.find((r: Row & { phase: string; key: string; field: string }) => r.phase === "70" && r.cot === cot && r.key === `cuota:${n}` && r.field === campo);

  it("la facturación acordada queda como está en EMS y el pago = facturación + plazo de la BASE (15), no el plazo que traía el plan (30) ni el pago del ETL", () => {
    expect(cell("2027.11.007", 2, "fecha_acordada_facturacion")).toMatchObject({ before: "2027-01-01", after: "2027-01-01", action: "igual" });
    expect(cell("2027.11.007", 2, "fecha_acordada_pago")).toMatchObject({ before: "2027-02-12", after: "2027-01-16", action: "update" });
    expect(cell("2027.11.007", 3, "fecha_acordada_facturacion")).toMatchObject({ before: "2027-02-01", after: "2027-02-01", action: "igual" });
    expect(cell("2027.11.007", 3, "fecha_acordada_pago")).toMatchObject({ before: "2027-03-12", after: "2027-02-16", action: "update" });
  });
  it("la columna de fuente deja claro que el pago se recalculó (E-26) y por qué", () => {
    for (const n of [2, 3]) for (const campo of ["fecha_acordada_facturacion", "fecha_acordada_pago"]) expect(cell("2027.11.007", n, campo)?.source).toMatch(/E-26.*facturación del Legacy.*15 días calendario.*30 días hábiles/);
  });
  it("las cuotas con mes de proyección de la misma OT usan la regla de siempre (día 15 menos plazo)", () => {
    expect(cell("2027.11.007", 1, "fecha_acordada_pago")).toMatchObject({ after: "2027-02-15" });
    expect(cell("2027.11.007", 1, "fecha_acordada_facturacion")).toMatchObject({ after: "2027-01-31" });
    expect(cell("2027.11.007", 4, "fecha_acordada_pago")).toMatchObject({ after: "2027-05-15", action: "insert" });
  });
  it("ninguna otra celda del esperado cambia respecto de la fixture original: solo las fechas acordadas de las cuotas 2 y 3 y el conteo de la OT 007", () => {
    const original = parseExpectedCsv(baseline.csvFull) as Row[]; const variant = parseExpectedCsv(expectedToCsv(expected.rows)) as Row[];
    const byKey = new Map(variant.map((r) => [cellKey(r), r])); const unexpected: string[] = [];
    for (const a of original) {
      const b = byKey.get(cellKey(a)); if (!b) { unexpected.push(`falta ${cellKey(a)}`); continue; }
      const same = Object.keys(a).every((c) => a[c] === b[c]); if (same) continue;
      const allowed = a.cot === "2027.11.007" && a.fase === "70" && ((a.entidad === "installment" && ["cuota:2", "cuota:3"].includes(a.clave) && a.campo.startsWith("fecha_acordada_")) || (a.entidad === "ot" && a.campo === "resultado"));
      if (!allowed) unexpected.push(cellKey(a));
    }
    expect(unexpected).toEqual([]);
    // y las demás OT (las otras cinco) son idénticas fila a fila
    const others = (rows: Row[]) => rows.filter((r) => r.cot !== "2027.11.007").map((r) => Object.values(r).join(";"));
    expect(others(variant)).toEqual(others(original));
  });
  it("si EMS no tiene la facturación del Legacy en la preimagen, no inventa el pago: queda vacío y el esperado lo informa como hallazgo", () => {
    const snapshot = structuredClone(SNAPSHOT) as { ots: Array<{ cot: string; installments: Array<{ number: number; agreedInvoice: string | null }> }> };
    snapshot.ots.find((o) => o.cot === "2027.11.007")!.installments.find((i) => i.number === 2)!.agreedInvoice = null;
    const result = build(snapshot).expected;
    expect(result.findings.join("\n")).toMatch(/2027\.11\.007: cuota 2: sin mes de proyección y sin fecha de facturación del Legacy .* E-26 no puede calcular el pago acordado/);
    expect(result.rows.find((r: Row & { phase: string; key: string; field: string }) => r.phase === "70" && r.cot === "2027.11.007" && r.key === "cuota:2" && r.field === "fecha_acordada_pago")).toMatchObject({ after: "" });
  });
  it("las reglas de la OT cuentan 2 cuotas sin mes y el CSV de reglas lo dice con el plazo (columna pending_without_month_dates, que entra en el SHA)", () => {
    const rule = rules.find((r: { cot: string }) => r.cot === "2027.11.007")!;
    expect(rule.counts.pendingWithoutMonth).toBe(2);
    expect(RULES_CSV_COLUMNS).toContain("pending_without_month_dates");
    expect(otRuleToCsvRow(rule).pending_without_month_dates).toBe("cuotas 2, 3: facturación = la del Legacy; pago acordado = facturación + 15 días calendario (E-26)");
    expect(otRuleToCsvRow(rules.find((r: { cot: string }) => r.cot === "2026.11.154")!).pending_without_month_dates).toBe("");
    // cambiar el plazo o el conjunto de cuotas cambia el CSV y, por tanto, el SHA
    expect(otRuleToCsvRow({ ...rule, days: { ...rule.days, days: 30 } }).pending_without_month_dates).not.toBe(otRuleToCsvRow(rule).pending_without_month_dates);
  });
  it("el SQL del lote lleva la fecha de pago recalculada de esas cuotas (una cuota pendiente con facturación igual y pago nuevo se actualiza con su valor de partida como guarda)", () => {
    const lot = expected.ots.find((o: { cot: string }) => o.cot === "2027.11.007")!.lot as string;
    const csv = expectedToCsv(expected.rows.filter((r: { phase: string; lot: string }) => r.phase === "70" && r.lot === lot));
    const generated = generateLotSql({ phase: "70", lot, rows: parseExpectedCsv(csv), csvSha256: createHash("sha256").update(csv).digest("hex") });
    expect(generated.empty).toBe(false);
    expect(generated.body).toContain("2027-01-16"); expect(generated.body).toContain("2027-02-16");    // pago nuevo de las cuotas 2 y 3
    expect(generated.body).toContain("2027-02-12"); expect(generated.body).toContain("2027-03-12");    // el pago que cargó el ETL, como condición de partida (si cambió, el lote bloquea)
  });
  it("sin ninguna cuota sin mes (la fixture original) el esperado es el mismo de siempre: la fixture dorada no cambia", () => {
    expect(baseline.rules.reduce((sum: number, r: { counts: { pendingWithoutMonth: number } }) => sum + r.counts.pendingWithoutMonth, 0)).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("E-26 · el clasificador de diferencias v3 → v4 (controles negativos)", () => {
  const original = parseExpectedCsv(buildFixture().csvFull) as Row[];
  const allowed = new Set(["2027.11.007|cuota:2", "2027.11.007|cuota:3"]);
  const e26 = (rows: Row[]) => rows.map((r) => {
    if (r.cot !== "2027.11.007" || r.fase !== "70" || !["cuota:2", "cuota:3"].includes(r.clave)) return r;
    if (r.campo === "fecha_acordada_pago") return { ...r, despues: "2030-01-01", accion: "update", fuente: "E-26: pago recalculado" };
    if (r.campo === "fecha_acordada_facturacion") return { ...r, fuente: "E-26: facturación del Legacy" };
    return r;
  });
  it("acepta exactamente lo que E-26 autoriza: el pago, la fuente de la facturación y el conteo del resultado", () => {
    const after = e26(original).map((r) => (r.cot === "2027.11.007" && r.fase === "70" && r.campo === "resultado" ? { ...r, despues: "cambia (99 campos)" } : r));
    const result = diffOutsideE26(original, after, allowed);
    expect(result.problems).toEqual([]);
    expect(result).toMatchObject({ changedPayments: 2, changedSources: 2, changedResults: 1 });
  });
  it("FALLA si cambia el importe, el porcentaje, el TC o cualquier otra cuota; si cambia la facturación del Legacy; si cambia el nivel; o si falta una fila", () => {
    const rogue = (mutate: (r: Row) => Row) => e26(original).map((r) => mutate(r));
    const cases: Array<[string, Row[], RegExp]> = [
      ["importe de otra cuota", rogue((r) => (r.cot === "2026.11.154" && r.fase === "70" && r.clave === "cuota:1" && r.campo === "importe" ? { ...r, despues: "1.00" } : r)), /2026\.11\.154\|installment\|cuota:1\|importe/],
      ["importe de una cuota de E-26", rogue((r) => (r.cot === "2027.11.007" && r.fase === "70" && r.clave === "cuota:2" && r.campo === "importe" ? { ...r, despues: "1.00" } : r)), /2027\.11\.007\|installment\|cuota:2\|importe/],
      ["facturación del Legacy", rogue((r) => (r.cot === "2027.11.007" && r.fase === "70" && r.clave === "cuota:2" && r.campo === "fecha_acordada_facturacion" ? { ...r, despues: "2030-02-02" } : r)), /la facturación del Legacy cambió/],
      ["el pago de una cuota que no es de E-26", rogue((r) => (r.cot === "2027.11.007" && r.fase === "70" && r.clave === "cuota:1" && r.campo === "fecha_acordada_pago" ? { ...r, despues: "2030-03-03" } : r)), /2027\.11\.007\|installment\|cuota:1\|fecha_acordada_pago/],
      ["el nivel de la OT", rogue((r) => (r.cot === "2027.11.007" && r.fase === "70" && r.campo === "resultado" ? { ...r, nivel: "1", lote: "A" } : r)), /el nivel o el lote de la OT no debe cambiar/],
      ["la fuente no menciona E-26", e26(original).map((r) => (r.cot === "2027.11.007" && r.fase === "70" && r.clave === "cuota:2" && r.campo === "fecha_acordada_pago" ? { ...r, fuente: "recalculado" } : r)), /la fuente no dice E-26/],
      ["una fila de menos", e26(original).slice(1), /cambió la cantidad de filas|falta en v4/],
    ];
    for (const [name, after, expected] of cases) expect(diffOutsideE26(original, after, allowed).problems.join("\n"), name).toMatch(expected);
  });
});

// ---------------------------------------------------------------------------------------------
describe("E-26 · el paquete v4 reemplaza al v3 sin tocar v1, v2 ni v3", () => {
  const snapshots = path.join(ROOT, "scripts/etl/snapshots"); const extracto = path.join(ROOT, "bugs/plan_pagos/extracto");
  const MANIFEST_SHA = { v1: "358acb573e13e8de92091554518f1d4f6387eb6357fb1c76cafd8146d1d698f2", v2: "a5ff1249ae45d469311478c38917c5d760e8f23570b8657d29fae57d38b2603d", v3: "b34905275bb3b525b23a16aeee0ac0e42b30c1e01fbd05d71806e5be75e4d5f9" };
  it("los manifiestos v1, v2 y v3 (versionados) conservan el SHA que tenían", () => {
    for (const [version, expected] of Object.entries(MANIFEST_SHA)) expect(shaLf(path.join(snapshots, `ajuste_contractual_pelaez_${version}.json`)), version).toBe(expected);
  });
  it("el manifiesto v4 apunta a reglas_por_ot_v4.csv, conserva el extracto de siempre (sin uno nuevo) y reemplaza al v3 con su SHA", () => {
    const v4 = JSON.parse(readFileSync(path.join(snapshots, "ajuste_contractual_pelaez_v4.json"), "utf8"));
    expect(v4.version).toBe("v4"); expect(v4.outputs.reglas.file).toBe("bugs/plan_pagos/extracto/reglas_por_ot_v4.csv");
    expect(v4.outputs.extracto.file).toBe("bugs/plan_pagos/extracto/extracto_contractual_v1.csv"); expect(v4.outputs.extracto.sha256).toBe("da4f080dc29bf2fd18f54b282b1bb2798ada172fd02f006d4d202266b385cf24");
    expect(v4.supersedes).toMatchObject({ manifest: "scripts/etl/snapshots/ajuste_contractual_pelaez_v3.json", sha256: MANIFEST_SHA.v3 });
    expect(v4.outputs.reglas.sha256).not.toBe(JSON.parse(readFileSync(path.join(snapshots, "ajuste_contractual_pelaez_v3.json"), "utf8")).outputs.reglas.sha256);
    expect(v4.counts).toMatchObject({ installments: 214, ots: 71, completed: 76, retention: 4, invoiced: 11, pending: 123, pendingWithoutMonth: 20, usdOts: 28, bobOts: 43 });
  });
  it.skipIf(!existsSync(path.join(extracto, "reglas_por_ot_v3.csv")))("los CSV de reglas v1, v2 y v3 siguen en disco con su SHA; v4 coincide con su manifiesto (datos privados)", () => {
    const sha3 = (v: string) => JSON.parse(readFileSync(path.join(snapshots, `ajuste_contractual_pelaez_${v}.json`), "utf8")).outputs.reglas.sha256;
    for (const v of ["v1", "v2", "v3", "v4"]) expect(sha(path.join(extracto, `reglas_por_ot_${v}.csv`)), v).toBe(sha3(v));
    expect(sha(path.join(extracto, "extracto_contractual_v1.csv"))).toBe("da4f080dc29bf2fd18f54b282b1bb2798ada172fd02f006d4d202266b385cf24");
  });
});

// ---------------------------------------------------------------------------------------------
// Datos reales: el esperado v3 (reconstruido con el código anterior a E-26) frente al v4
// ---------------------------------------------------------------------------------------------
const SNAPSHOT_FILE = process.env.ETL_AJUSTE_REAL_SNAPSHOT ?? path.join(ROOT, "bugs/plan_pagos/revision_20261123/07_snapshot.json");
const F3_CONFIG = process.env.ETL_AJUSTE_REAL_F3_CONFIG ?? path.join(ROOT, "scripts/etl/fase3.local-ajc1.config.json");
const GOLDEN_V3 = path.join(ROOT, "bugs/plan_pagos/extracto/esperado_completo_v3_ajc1.csv");
// SHA del esperado completo v3 reconstruido con el código previo a E-26 sobre la preimagen 07_snapshot.json (SHA 867038d7…) del local ajc1.
const GOLDEN_V3_SHA = "f26ec659d8934c125bb92cda690a33b6aae5738e428092c1b97828a5a6913a3d";
const haveReal = existsSync(DEFAULTS.xlsx) && existsSync(DEFAULTS.schedule) && existsSync(SNAPSHOT_FILE) && existsSync(F3_CONFIG) && existsSync(GOLDEN_V3);

describe.skipIf(!haveReal)("E-26 · datos reales: el esperado v4 difiere del v3 SOLO en las 20 fechas de pago acordadas", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "scripts/etl/snapshots/ajuste_contractual_pelaez_v4.json"), "utf8"));
  const load = (() => {
    let cache: Promise<{ v4: Row[]; v3: Row[]; findings: string[]; ots: Array<{ cot: string; level: number; lot: string }> }> | null = null;
    return () => (cache ??= (async () => {
      const pkg = await buildPackage({ xlsxSha256: manifest.sources.base.sha256, rowAnchors: manifest.rowAnchors, rowsPerOt: manifest.rowsPerOt });
      const raw = readFileSync(SNAPSHOT_FILE, "utf8").split(/\r?\n/).find((l) => l.trim().startsWith("{")) as string;
      const expected = buildExpectedPackage({ pkg, snapshot: JSON.parse(raw), budgetSource: loadBudgetSource(F3_CONFIG), referenceDate: DEFAULTS.referenceDate });
      return { v4: parseExpectedCsv(expectedToCsv(expected.rows)) as Row[], v3: parseExpectedCsv(readFileSync(GOLDEN_V3, "utf8")) as Row[], findings: expected.findings, ots: expected.ots };
    })());
  })();

  it("el esperado v3 de referencia es el archivo con el SHA registrado", () => { expect(sha(GOLDEN_V3)).toBe(GOLDEN_V3_SHA); });
  it("sin hallazgos y con las mismas 3.144 filas; cambian 53 celdas-fila: 20 pagos, 20 fuentes de facturación y 13 conteos de resultado, y nada más", async () => {
    const { v4, v3, findings } = await load();
    expect(findings).toEqual([]);
    const result = diffOutsideE26(v3, v4, new Set(E26_CELLS.map(([cot, n]) => `${cot}|cuota:${n}`)));
    expect(result.problems).toEqual([]);
    expect(result).toMatchObject({ changedPayments: 20, changedSources: 20, changedResults: 13 });
    expect(v4).toHaveLength(3144);
  }, 120_000);
  it("las 20 cuotas: facturación del Legacy intacta y pago acordado nuevo = lo decidido (E-26)", async () => {
    const { v4 } = await load();
    const get = (cot: string, n: number, campo: string) => v4.find((r) => r.fase === "70" && r.cot === cot && r.clave === `cuota:${n}` && r.campo === campo)!;
    for (const [cot, n, invoice, payment] of E26_CELLS) {
      expect(get(cot, n, "fecha_acordada_facturacion"), `${cot} c${n}`).toMatchObject({ antes: invoice, despues: invoice, accion: "igual" });
      expect(get(cot, n, "fecha_acordada_pago"), `${cot} c${n}`).toMatchObject({ despues: payment, accion: "update" });
      const days = cot === "2026.21.144" || cot === "2026.21.153" ? 30 : 7;   // payment_days de la BASE de cada OT
      expect(get(cot, n, "fecha_acordada_pago").despues).toBe(computePaymentDate(invoice, days));
    }
  }, 120_000);
  it("los niveles y lotes no cambian: 11 OT en B2, 6 en B3 y 54 en B4 (el lote A sigue sin filas)", async () => {
    const { ots } = await load();
    const byLot: Record<string, number> = {}; for (const o of ots) byLot[o.lot] = (byLot[o.lot] ?? 0) + 1;
    expect(byLot).toEqual({ B2: 11, B3: 6, B4: 54 });
  }, 120_000);
});
