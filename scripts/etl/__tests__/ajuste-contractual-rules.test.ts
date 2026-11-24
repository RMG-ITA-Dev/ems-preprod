// T4 (plan_v2.md §9): reglas del ajuste contractual de las OT de Pelaez.
// Honorario exacto, alcanzable con `ceil` y excepciones; moneda (13 BOB→USD, 103→BOB, 158/163 BOB);
// estructura 125/023/015 y cada cuota de 135–141; TC (6,96, calculados, 135 y 019); E-01 (019 ±0,01).
// Todo en centavos enteros. Al final, las mismas reglas contra el libro REAL si está en disco.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { grossCents } from "../../../src/lib/paymentMath.mjs";
import { budgetInOtCurrency, expensePayload } from "../fase3-transform.mjs";
import { extractBase, loadWorkbook, parseUsdSchedule } from "../ajuste-contractual-extract.mjs";
import {
  BOB_TO_USD, PAYMENT_DAYS_EXCEPTIONS, STAY_BOB, USD_TO_BOB, addCalendarDays, buildOtRule, buildOtRules, centsFromText, checkInvoicedAmount,
  classifyCriticality, collectionDates, contractFee, currencyChange, fitAdjustment, formatCents, groupByOt, inheritCollectionDates, isPastDue,
  paymentDaysFor, pendingDates, percentageText, planInstallments, reexpressEngagementRow, resolveInvoiceRate, targetCurrency, transitionsTo,
  validateCurrencyDecisions, AMOUNT_TOLERANCE_CENTS, BUDGET_REEXPRESSION_RATES, CONTRACT_CURRENCY_NOTES, MANAGER_CHANGES, NOTE_TEXTS, REPROGRAMMING_CANDIDATES,
  ROUNDING_EXCEPTION_COTS, RETENTION_COTS, RULES_CSV_COLUMNS, buildInstallmentNotes, formatBs, otRuleToCsvRow,
} from "../ajuste-contractual-rules.mjs";

// Fila con la forma del extractor (solo lo que usan las reglas).
type Row = Record<string, string | number>;
let sourceRow = 1;
const row = (cot: string, number: number, extra: Row = {}): Row => ({
  cot, installment_origin: number, installment_destination: number, source_row: ++sourceRow, status: "Pending", retention: 0, contract_currency: "BOB",
  payment_days_raw: "", fee_cell: "", fee_formula: "", fee_value: "", installment_amount: "", invoice_date: "", invoice_amount: "", invoice_tc: "", payment_date: "",
  projection_month: "", ...extra,
});
const usd = (n: string) => centsFromText(n);

describe("T4 · honorario: exacto, alcanzable con ceil y excepciones", () => {
  const gross = (baseCents: bigint) => grossCents(`${baseCents / 100n}.${String(baseCents % 100n).padStart(2, "0")}00`, "0.1600");

  it("exacto: 84·T mod 100 = 0 deja la base exacta y el total sin diferencia", () => {
    const fit = fitAdjustment({ standardCents: 5000n, expensesCents: 1000n, targetCents: 10000n }); // Bs 100,00
    expect(fit).toMatchObject({ method: "exact", baseCents: 8400n, achievedCents: 10000n, diffCents: 0n, reachable: true });
    expect(fit.adjustmentCents).toBe(8400n - 5000n - 1000n); // solo se mueve adjustment_amount
  });

  it("alcanzable solo con ceil: Bs 301.691,15 sale de una base de Bs 253.420,56", () => {
    const fit = fitAdjustment({ standardCents: 0n, expensesCents: 0n, targetCents: 30169115n });
    expect(fit).toMatchObject({ method: "ceil", baseCents: 25342056n, achievedCents: 30169115n, diffCents: 0n });
    expect(gross(fit.baseCents)).toBe(30169115n); // es lo que EMS calculará
  });

  it("el ajuste puede ser negativo cuando el estándar y los gastos ya superan la base", () => {
    expect(fitAdjustment({ standardCents: 9000n, expensesCents: 500n, targetCents: 10000n }).adjustmentCents).toBe(-1100n);
  });

  it("las cuatro excepciones de redondeo de CA-2 (139, 140, 141 y 2027.21.006) quedan a ±0,01 y se anotan", () => {
    for (const [cot, total] of [["2026.11.139", "8620.69"], ["2026.11.140", "8620.69"], ["2026.11.141", "8620.69"], ["2027.21.006", "26635.88"]]) {
      const fit = fitAdjustment({ standardCents: 0n, expensesCents: 0n, targetCents: usd(total) });
      expect(fit.method, cot).toBe("tolerance");
      expect(fit.reachable, cot).toBe(false);
      expect(fit.diffCents === -1n || fit.diffCents === 1n, cot).toBe(true);
      expect(gross(fit.baseCents), cot).toBe(fit.achievedCents);
    }
    // Con el empate se elige el total MENOR: nunca se factura más que el contrato.
    expect(fitAdjustment({ standardCents: 0n, expensesCents: 0n, targetCents: usd("8620.69") }).achievedCents).toBe(usd("8620.68"));
  });

  it("HALLAZGO: 2027.21.014 (Bs 453.311,76) es una QUINTA excepción de redondeo que CA-2 y el plan no listan", () => {
    // 84 × 45.331.176 mod 100 = 84 → no existe una base en centavos que dé exactamente ese total.
    const fit = fitAdjustment({ standardCents: 0n, expensesCents: 0n, targetCents: usd("453311.76") });
    expect(fit).toMatchObject({ method: "tolerance", diffCents: -1n });
    expect((usd("453311.76") * 84n) % 100n).toBe(84n);
  });

  it("propiedad: para todo total de 1 a 3.000 centavos, la base cumple ceil(base ÷ 0,84) = logrado y reachable ⇔ 84·T mod 100 < 84", { timeout: 60_000 }, () => {
    for (let t = 1n; t <= 3000n; t++) {
      const fit = fitAdjustment({ standardCents: 0n, expensesCents: 0n, targetCents: t });
      expect(gross(fit.baseCents)).toBe(fit.achievedCents);
      expect(fit.reachable).toBe((t * 84n) % 100n < 84n);
      expect(fit.diffCents === 0n ? fit.reachable : fit.diffCents === -1n).toBe(true);
      expect(fit.method).toBe((t * 84n) % 100n === 0n ? "exact" : fit.reachable ? "ceil" : "tolerance");
    }
  });
});

describe("T4 · moneda de la OT", () => {
  it("las listas decididas son 13 BOB→USD, 103 USD→BOB y 158/163 en BOB", () => {
    expect(BOB_TO_USD).toHaveLength(13);
    expect(USD_TO_BOB).toEqual(["2026.21.103"]);
    expect(STAY_BOB).toEqual(["2026.11.158", "2026.21.163"]);
    expect(new Set([...BOB_TO_USD, ...USD_TO_BOB, ...STAY_BOB]).size).toBe(16);
  });

  it("13 conversiones a USD: la BASE dice USD y el cambio respecto del ETL es BOB→USD", () => {
    for (const cot of BOB_TO_USD) {
      expect(targetCurrency(cot, "USD"), cot).toBe("USD");
      expect(currencyChange("BOB", targetCurrency(cot, "USD")), cot).toBe("BOB->USD");
    }
  });

  it("103 pasa a BOB aunque la BASE traiga «USD» (contrato en euros facturado en bolivianos)", () => {
    expect(targetCurrency("2026.21.103", "USD")).toBe("BOB");
    expect(currencyChange("USD", targetCurrency("2026.21.103", "USD"))).toBe("USD->BOB");
  });

  it("158 y 163 conservan BOB y no cambian", () => {
    for (const cot of STAY_BOB) { expect(targetCurrency(cot, "BOB")).toBe("BOB"); expect(currencyChange("BOB", "BOB")).toBeNull(); }
  });

  it("detecta una BASE que contradice las listas decididas", () => {
    const ok = new Map<string, string>([...BOB_TO_USD.map((c) => [c, "USD"] as [string, string]), ...STAY_BOB.map((c) => [c, "BOB"] as [string, string]), ["2026.21.103", "USD"]]);
    expect(validateCurrencyDecisions(ok)).toEqual([]);
    ok.set("2026.11.139", "BOB"); ok.set("2026.11.158", "USD"); ok.delete("2026.11.145");
    const problems = validateCurrencyDecisions(ok);
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(/2026\.11\.139.*USD/);
    expect(problems.join("\n")).toMatch(/2026\.11\.158.*BOB/);
    expect(problems.join("\n")).toMatch(/2026\.11\.145.*ausente/);
  });

  describe("reexpresión del presupuesto (tarifas y gastos) con las funciones del ETL", () => {
    const engagement = { legacy_cot: "2026.11.139", legacy_fee_with_tax: "1000.00", legacy_currency_raw: "0", legacy_exchange_rate: "6.96" };
    const expense = { legacy_expense_budget_id: "1", legacy_amount_usd: "250.00", legacy_currency_raw: "0", legacy_exchange_rate: "6.96", legacy_expense_type_id: "2" };

    it("BOB→USD parte de los USD originales del legacy: no divide los bolivianos por el TC", () => {
      expect(budgetInOtCurrency(engagement)).toBe("6960"); // lo que cargó el ETL (en BOB)
      const reexpressed = reexpressEngagementRow(engagement, "USD");
      expect(reexpressed.legacy_currency_raw).toBe("1");
      expect(budgetInOtCurrency(reexpressed)).toBe("1000"); // el USD original, sin ida y vuelta por el TC
      const payload = expensePayload(reexpressEngagementRow(expense, "USD"));
      expect(payload).toMatchObject({ currency: "USD", amount: "250" });
    });

    it("USD→BOB exige un TC documentado: sin TC o sin fuente la fila se detiene", () => {
      const usdRow = { ...engagement, legacy_cot: "2026.21.103", legacy_currency_raw: "1", legacy_exchange_rate: "" };
      expect(() => reexpressEngagementRow(usdRow, "BOB")).toThrow(/sin TC documentado/);
      expect(() => reexpressEngagementRow(usdRow, "BOB", { rate: "7.89866", rateSource: "InforEuro" })).toThrow(/decimal inválido/); // TC de 2 decimales (escala del ETL)
      const bob = reexpressEngagementRow(usdRow, "BOB", { rate: "9.30", rateSource: "documento de Contabilidad" });
      expect(bob).toMatchObject({ legacy_currency_raw: "0", legacy_exchange_rate: "9.30" });
      expect(budgetInOtCurrency(bob)).toBe("9300"); // 1000 USD × 9,30
    });

    it("una moneda destino inválida se rechaza", () => {
      expect(() => reexpressEngagementRow(engagement, "EUR")).toThrow(/moneda destino inválida/);
    });
  });
});

describe("T4 · estructura de cuotas: 125, 023 y 015", () => {
  it("125 queda en CUATRO cuotas (2,99 / 27,01 / 50 / 20 %) que reproducen la BASE al centavo", () => {
    const cot = "2026.11.125";
    const rows = [
      row(cot, 1, { fee_cell: "N28", fee_value: "702955", installment_amount: "21000" }), row(cot, 2, { installment_amount: "189886.5" }),
      row(cot, 3, { installment_amount: "351477.5" }), row(cot, 4, { installment_amount: "140591" }),
    ];
    const plan = planInstallments({ cot, otRows: rows as never, feeCents: usd("702955"), bobCents: usd("702955"), currency: "BOB" });
    expect(plan.issues).toEqual([]);
    expect(plan.installments.map((i: { percentage: string }) => i.percentage)).toEqual(["2.987389", "27.012611", "50", "20"]);
    expect(plan.installments.map((i: { amountCents: bigint }) => formatCents(i.amountCents))).toEqual(["21000.00", "189886.50", "351477.50", "140591.00"]);
    expect(plan.amountSum).toBe(usd("702955"));
  });

  it("023 queda 10/35/25/30 (los textos de la BASE decían 10 % pero los montos son 25 % y 30 %)", () => {
    const cot = "2027.11.023";
    const rows = [row(cot, 1, { fee_cell: "N35", fee_value: "70000", installment_amount: "7000" }), row(cot, 2, { installment_amount: "24500" }), row(cot, 3, { installment_amount: "17500" }), row(cot, 4, { installment_amount: "21000" })];
    const plan = planInstallments({ cot, otRows: rows as never, feeCents: usd("70000"), bobCents: usd("70000"), currency: "BOB" });
    expect(plan.installments.map((i: { percentage: string }) => i.percentage)).toEqual(["10", "35", "25", "30"]);
    expect(plan.issues).toEqual([]);
  });

  it("015 queda 50/50 en USD (honorario USD 39.995,40 × TC 10,01) con plazo 240", () => {
    const cot = "2027.21.015";
    const rows = [
      row(cot, 1, { contract_currency: "USD", payment_days_raw: "7", fee_cell: "N191", fee_formula: "39995.4*10.01", fee_value: "400353.954", installment_amount: "200176.977" }),
      row(cot, 2, { contract_currency: "USD", payment_days_raw: "240", installment_amount: "200176.977" }),
    ];
    const fee = contractFee(rows as never, { target: "USD" });
    expect(fee).toMatchObject({ currency: "USD", feeCents: usd("39995.40"), planRate: "10.01", source: "formula_usd_por_tc" });
    const plan = planInstallments({ cot, otRows: rows as never, feeCents: fee.feeCents, bobCents: fee.bobCents, planRate: fee.planRate, currency: "USD" });
    expect(plan.installments.map((i: { percentage: string }) => i.percentage)).toEqual(["50", "50"]);
    expect(plan.installments.map((i: { amountCents: bigint }) => formatCents(i.amountCents))).toEqual(["19997.70", "19997.70"]);
    expect(paymentDaysFor(cot, rows as never)).toEqual({ days: 240, rule: "excepcion_decidida" });
  });

  it("la última cuota absorbe el residuo de redondeo y la suma da el honorario al centavo", () => {
    const cot = "2026.11.900";
    const rows = [1, 2, 3].map((n) => row(cot, n, n === 1 ? { fee_cell: "N2", fee_value: "100", installment_amount: "33.33" } : { installment_amount: n === 2 ? "33.33" : "33.34" }));
    const plan = planInstallments({ cot, otRows: rows as never, feeCents: 10000n, bobCents: 10000n, currency: "BOB" });
    expect(plan.installments.map((i: { amountCents: bigint }) => i.amountCents)).toEqual([3333n, 3333n, 3334n]);
    expect(plan.amountSum).toBe(10000n);
  });

  it("CA-1: porcentajes fuera de 99,99–100,01 o cuotas que no suman el honorario son hallazgos", () => {
    const cot = "2026.11.901";
    const rows = [row(cot, 1, { fee_cell: "N2", fee_value: "1000", installment_amount: "500" }), row(cot, 2, { installment_amount: "400" })];
    const plan = planInstallments({ cot, otRows: rows as never, feeCents: usd("1000"), bobCents: usd("1000"), currency: "BOB" });
    expect(plan.issues.join("\n")).toMatch(/porcentajes suman 90/);
  });
});

describe("T4 · cronograma USD de 135 a 141: cada cuota", () => {
  // Cronograma USD de Contabilidad (20/11/2026) para 135 a 141: [COT, honorario USD con IVA, mes, cuota USD]. Sin nombres de clientes.
  const SCHEDULE_ROWS = [
  ["2026.11.136", "176666.67", "SEP", "27179.48"],
  ["2026.11.136", "176666.67", "OCT", "13589.74"],
  ["2026.11.136", "176666.67", "NOV", "13589.74"],
  ["2026.11.136", "176666.67", "DIC", "40769.22"],
  ["2026.11.136", "176666.67", "ENE", "13589.74"],
  ["2026.11.136", "176666.67", "FEB", "13589.74"],
  ["2026.11.136", "176666.67", "MAR", "13589.74"],
  ["2026.11.136", "176666.67", "ABR", "13589.74"],
  ["2026.11.136", "176666.67", "MAY", "13589.74"],
  ["2026.11.136", "176666.67", "JUN", "13589.79"],
  ["2026.11.135", "171379.31", "SEP", "24048.63"],
  ["2026.11.135", "171379.31", "OCT", "15500.43"],
  ["2026.11.135", "171379.31", "NOV", "13183.02"],
  ["2026.11.135", "171379.31", "DIC", "39549.06"],
  ["2026.11.135", "171379.31", "ENE", "13183.02"],
  ["2026.11.135", "171379.31", "FEB", "13183.02"],
  ["2026.11.135", "171379.31", "MAR", "13183.02"],
  ["2026.11.135", "171379.31", "ABR", "13183.02"],
  ["2026.11.135", "171379.31", "MAY", "13183.02"],
  ["2026.11.135", "171379.31", "JUN", "13183.07"],
  ["2026.11.137", "90264.37", "SEP", "13886.82"],
  ["2026.11.137", "90264.37", "OCT", "6943.41"],
  ["2026.11.137", "90264.37", "NOV", "6943.41"],
  ["2026.11.137", "90264.37", "DIC", "20830.23"],
  ["2026.11.137", "90264.37", "ENE", "6943.41"],
  ["2026.11.137", "90264.37", "FEB", "6943.41"],
  ["2026.11.137", "90264.37", "MAR", "6943.41"],
  ["2026.11.137", "90264.37", "ABR", "6943.41"],
  ["2026.11.137", "90264.37", "MAY", "6943.41"],
  ["2026.11.137", "90264.37", "JUN", "6943.45"],
  ["2026.11.138", "87551.72", "SEP", "13469.50"],
  ["2026.11.138", "87551.72", "OCT", "6734.75"],
  ["2026.11.138", "87551.72", "NOV", "6734.75"],
  ["2026.11.138", "87551.72", "DIC", "20204.25"],
  ["2026.11.138", "87551.72", "ENE", "6734.75"],
  ["2026.11.138", "87551.72", "FEB", "6734.75"],
  ["2026.11.138", "87551.72", "MAR", "6734.75"],
  ["2026.11.138", "87551.72", "ABR", "6734.75"],
  ["2026.11.138", "87551.72", "MAY", "6734.75"],
  ["2026.11.138", "87551.72", "JUN", "6734.72"],
  ["2026.11.139", "8620.69", "OCT", "4310.35"],
  ["2026.11.139", "8620.69", "ENE", "4310.34"],
  ["2026.11.140", "8620.69", "NOV", "4310.35"],
  ["2026.11.140", "8620.69", "FEB", "4310.34"],
  ["2026.11.141", "8620.69", "DIC", "4310.35"],
  ["2026.11.141", "8620.69", "MAR", "4310.34"],
  ];
  const CSV = ["cot;cliente;honorario_usd_con_iva;mes;cuota_usd", ...SCHEDULE_ROWS.map(([cot, fee, month, amount]) => `${cot};Cliente;${fee};${month};${amount}`)].join("\n") + "\n";
  const schedules = parseUsdSchedule(CSV);

  it("el cronograma trae 10 cuotas en 135 a 138 y 2 en 139 a 141", () => {
    for (const cot of ["2026.11.135", "2026.11.136", "2026.11.137", "2026.11.138"]) expect(schedules.get(cot)!.installments).toHaveLength(10);
    for (const cot of ["2026.11.139", "2026.11.140", "2026.11.141"]) expect(schedules.get(cot)!.installments).toHaveLength(2);
  });

  it("cada cuota de cada OT sale al centavo del cronograma y la suma da el honorario", () => {
    for (const [cot, schedule] of schedules) {
      const rows = schedule.installments.map((item: { number: number }, index: number) => row(cot, item.number, index === 0 ? { contract_currency: "USD", fee_cell: "N2" } : { contract_currency: "USD" }));
      const fee = centsFromText(schedule.feeUsd);
      const plan = planInstallments({ cot, otRows: rows as never, feeCents: fee, bobCents: fee, planRate: "11", currency: "USD", schedule });
      expect(plan.issues, cot).toEqual([]);
      plan.installments.forEach((item: { amountCents: bigint; contractCents: bigint; diffCents: bigint }, index: number) => {
        expect(item.amountCents, `${cot} cuota ${index + 1}`).toBe(centsFromText(schedule.installments[index].amountUsd));
        expect(item.diffCents).toBe(0n);
      });
      expect(plan.amountSum).toBe(fee);
    }
  });

  it("135: porcentajes del plan aprobado (cuota 1 14,0324 %, cuota 2 9,0445 %, cuotas 3 y 5 a 9 7,6923 %, cuota 4 23,0769 %)", () => {
    const schedule = schedules.get("2026.11.135")!; const fee = centsFromText(schedule.feeUsd);
    const rows = schedule.installments.map((item: { number: number }) => row("2026.11.135", item.number, { contract_currency: "USD" }));
    const percentages = planInstallments({ cot: "2026.11.135", otRows: rows as never, feeCents: fee, bobCents: fee, currency: "USD", schedule }).installments.map((i: { percentage: string }) => i.percentage);
    expect(percentages[0]).toBe("14.0324");
    expect(percentages[1].slice(0, 6)).toBe("9.0445");
    expect(percentages[2].slice(0, 6)).toBe("7.6923");
    expect(percentages[3].slice(0, 7)).toBe("23.0769");
    expect(percentages[8].slice(0, 6)).toBe("7.6923");
  });

  it("139, 140 y 141: dos cuotas de USD 4.310,35 y 4.310,34 cada una", () => {
    for (const cot of ["2026.11.139", "2026.11.140", "2026.11.141"]) {
      const schedule = schedules.get(cot)!; const fee = centsFromText(schedule.feeUsd);
      const rows = schedule.installments.map((item: { number: number }) => row(cot, item.number, { contract_currency: "USD" }));
      const plan = planInstallments({ cot, otRows: rows as never, feeCents: fee, bobCents: fee, currency: "USD", schedule });
      expect(plan.installments.map((i: { amountCents: bigint }) => formatCents(i.amountCents))).toEqual(["4310.35", "4310.34"]);
    }
  });

  it("un cronograma que no cuadra con la BASE (otro honorario o distinta cantidad de cuotas) se reporta", () => {
    const schedule = schedules.get("2026.11.139")!;
    const rows = [row("2026.11.139", 1, { contract_currency: "USD" })];
    const plan = planInstallments({ cot: "2026.11.139", otRows: rows as never, feeCents: usd("8620.70"), bobCents: usd("8620.70"), currency: "USD", schedule });
    expect(plan.issues.join("\n")).toMatch(/trae 2 cuotas y la BASE 1/);
    expect(plan.issues.join("\n")).toMatch(/honorario del cronograma 8620.69 distinto/);
  });
});

describe("T4 · TC de las cuotas facturadas", () => {
  it("las 7 facturas anteriores al 29/06/2026 sin TC van a 6,96 (043, 044, 045, 046, 047, 145 y 010)", () => {
    for (const cot of ["2026.21.043", "2026.21.044", "2026.21.045", "2026.21.046", "2026.21.047", "2026.11.145", "2027.11.010"]) {
      expect(resolveInvoiceRate({ cot, number: 1, baseRate: "", invoiceDate: "2026-06-23", invoicedBobCents: null, installmentUsdCents: null }), cot).toMatchObject({ rate: "6.96", rule: "oficial_hasta_29_06_2026" });
    }
    // El corte es el 29/06: ese mismo día ya no es oficial y exige el cálculo.
    expect(resolveInvoiceRate({ cot: "x", number: 1, baseRate: "", invoiceDate: "2026-06-28", invoicedBobCents: null, installmentUsdCents: null }).rate).toBe("6.96");
    expect(() => resolveInvoiceRate({ cot: "x", number: 1, baseRate: "", invoiceDate: "2026-06-29", invoicedBobCents: null, installmentUsdCents: null })).toThrow(/faltan importes/);
  });

  it("015 (×2) sale a 10,01, 020 a 9,83 y 024 a 12,06: facturado en Bs ÷ USD de la cuota", () => {
    const cases: Array<[string, number, string, string, string]> = [
      ["2027.21.015", 1, "200176.977", "19997.70", "10.01"], ["2027.21.015", 2, "200176.977", "19997.70", "10.01"],
      ["2027.21.020", 1, "46426.11", "4722.90", "9.83"], ["2027.21.024", 1, "210712.32", "17472.00", "12.06"],
    ];
    for (const [cot, number, bob, usdAmount, expected] of cases) {
      const result = resolveInvoiceRate({ cot, number, baseRate: "", invoiceDate: "2026-09-18", invoicedBobCents: centsFromText(bob), installmentUsdCents: usd(usdAmount) });
      expect(result, `${cot} cuota ${number}`).toMatchObject({ rate: expected, rule: "calculado_facturado_div_usd" });
    }
  });

  it("135 cuota 1 sale a 12,06 (no el 11 de la BASE) y 019 a 9,80 (no el 11,68 que Marcelo recordaba)", () => {
    expect(resolveInvoiceRate({ cot: "2026.11.135", number: 1, baseRate: "11", invoiceDate: "2026-09-21", invoicedBobCents: usd("290026.44"), installmentUsdCents: usd("24048.63") })).toMatchObject({ rate: "12.06", rule: "override_decidido" });
    expect(resolveInvoiceRate({ cot: "2027.21.019", number: 1, baseRate: "", invoiceDate: "2026-10-15", invoicedBobCents: usd("126788"), installmentUsdCents: usd("12937.55") })).toMatchObject({ rate: "9.80", rule: "override_decidido" });
    // El mismo cálculo, sin override, también daría 9,80: la decisión y el dato coinciden.
    expect(resolveInvoiceRate({ cot: "otra", number: 1, baseRate: "", invoiceDate: "2026-10-15", invoicedBobCents: usd("126788"), installmentUsdCents: usd("12937.55") }).rate).toBe("9.80");
  });

  it("el TC numérico de la BASE manda cuando no hay override (136 a 138: 11 y 12; 135 cuotas 2 y 3: 12 y 12,09)", () => {
    expect(resolveInvoiceRate({ cot: "2026.11.136", number: 1, baseRate: "11", invoiceDate: "2026-09-21", invoicedBobCents: null, installmentUsdCents: null })).toMatchObject({ rate: "11", rule: "base" });
    expect(resolveInvoiceRate({ cot: "2026.11.135", number: 3, baseRate: "12.09", invoiceDate: "2026-11-02", invoicedBobCents: null, installmentUsdCents: null }).rate).toBe("12.09");
    expect(resolveInvoiceRate({ cot: "2026.11.154", number: 1, baseRate: "11.130000", invoiceDate: "2026-07-23", invoicedBobCents: null, installmentUsdCents: null }).rate).toBe("11.13");
  });

  it("sin fecha de factura no hay TC que decidir", () => {
    expect(() => resolveInvoiceRate({ cot: "x", number: 1, baseRate: "", invoiceDate: "", invoicedBobCents: null, installmentUsdCents: null })).toThrow(/sin fecha/);
  });
});

describe("T4 · CA-6 y la tolerancia E-01 de la 019", () => {
  it("019 cuota 1: USD 12.937,55 × 9,80 = Bs 126.787,99 frente a los 126.788 de la BASE se ACEPTA (±0,01)", () => {
    const check = checkInvoicedAmount({ cot: "2027.21.019", number: 1, installmentUsdCents: usd("12937.55"), rate: "9.80", invoicedBobCents: usd("126788") });
    expect(check).toMatchObject({ ok: true, productCents: usd("126787.99"), diffCents: -1n, toleranceCents: 1n });
  });

  it("el mismo desvío de un centavo en CUALQUIER otra cuota falla", () => {
    expect(checkInvoicedAmount({ cot: "2027.21.019", number: 2, installmentUsdCents: usd("12937.55"), rate: "9.80", invoicedBobCents: usd("126788") }).ok).toBe(false);
    expect(checkInvoicedAmount({ cot: "2026.11.136", number: 1, installmentUsdCents: usd("12937.55"), rate: "9.80", invoicedBobCents: usd("126788") }).ok).toBe(false);
  });

  it("en la 019 cuota 1, cualquier desviación mayor de un centavo falla", () => {
    expect(checkInvoicedAmount({ cot: "2027.21.019", number: 1, installmentUsdCents: usd("12937.55"), rate: "9.80", invoicedBobCents: usd("126788.02") }).ok).toBe(false);
    expect(checkInvoicedAmount({ cot: "2027.21.019", number: 1, installmentUsdCents: usd("12937.55"), rate: "9.80", invoicedBobCents: usd("126787.97") }).ok).toBe(false);
  });

  it("una cuota que reproduce el facturado exacto pasa sin tolerancia", () => {
    expect(checkInvoicedAmount({ cot: "2027.21.024", number: 1, installmentUsdCents: usd("17472"), rate: "12.06", invoicedBobCents: usd("210712.32") })).toMatchObject({ ok: true, diffCents: 0n });
  });

  it("E-10: 135 cuota 1 (USD 24.048,63 × 12,06 = Bs 290.026,48 vs Bs 290.026,44 facturados) difiere 0,04 y se acepta SOLO en esa cuota (amplía E-01)", () => {
    const check = checkInvoicedAmount({ cot: "2026.11.135", number: 1, installmentUsdCents: usd("24048.63"), rate: "12.06", invoicedBobCents: usd("290026.44") });
    expect(check).toMatchObject({ ok: true, diffCents: 4n, toleranceCents: 4n });
  });
});

describe("T4 · plazo, fechas y estados", () => {
  const plain = (cot: string, days: string[]) => days.map((d, i) => row(cot, i + 1, { payment_days_raw: d }));

  it("plazo: dato único, sin dato = 30 y excepciones decididas (128→15, 163→7, 025→7, 015→240)", () => {
    expect(paymentDaysFor("2026.11.900", plain("2026.11.900", ["7", "7", ""]) as never)).toEqual({ days: 7, rule: "base_calendario" });
    expect(paymentDaysFor("2026.11.901", plain("2026.11.901", ["", ""]) as never)).toEqual({ days: 30, rule: "sin_dato_30" });
    expect(PAYMENT_DAYS_EXCEPTIONS).toEqual({ "2026.11.128": 15, "2026.21.163": 7, "2027.11.025": 7, "2027.21.015": 240 });
    for (const [cot, days] of Object.entries(PAYMENT_DAYS_EXCEPTIONS)) expect(paymentDaysFor(cot, plain(cot, ["30", "7", "15"]) as never)).toEqual({ days, rule: "excepcion_decidida" });
  });

  it("plazos distintos sin excepción decidida detienen la OT; un plazo no entero también", () => {
    expect(() => paymentDaysFor("2026.11.900", plain("2026.11.900", ["7", "15"]) as never)).toThrow(/plazos distintos/);
    expect(() => paymentDaysFor("2026.11.900", plain("2026.11.900", ["7.5"]) as never)).toThrow(/plazo inválido/);
  });

  it("pendiente con mes: pago = día 15 del mes proyectado y factura = pago − plazo en días calendario", () => {
    expect(pendingDates({ cot: "2026.11.900", number: 1, projectionMonth: "2026-12", paymentDays: 30 })).toMatchObject({ agreedPaymentDate: "2026-12-15", agreedInvoiceDate: "2026-11-15", legacyInvoiceDate: false });
    expect(pendingDates({ cot: "2026.11.900", number: 1, projectionMonth: "2027-03", paymentDays: 7 })).toMatchObject({ agreedPaymentDate: "2027-03-15", agreedInvoiceDate: "2027-03-08" });
    expect(pendingDates({ cot: "2026.11.900", number: 1, projectionMonth: "2027-01", paymentDays: 45 }).agreedInvoiceDate).toBe("2026-12-01");
  });

  it("sin mes (E-26): la facturación es la del Legacy (las reglas no la conocen) y el pago se recalcula como facturación + plazo; salvo las decididas: 020 cuota 3 en abril de 2027 y 018 cuota 2 con factura 16/03/2027 y pago 15/04/2027", () => {
    expect(pendingDates({ cot: "2026.11.900", number: 1, projectionMonth: "", paymentDays: 30 })).toMatchObject({ legacyInvoiceDate: true, paymentFromInvoiceDays: 30, agreedInvoiceDate: null, agreedPaymentDate: null, rule: expect.stringMatching(/E-26/) });
    expect(pendingDates({ cot: "2026.11.900", number: 1, projectionMonth: "", paymentDays: 7 })).toMatchObject({ legacyInvoiceDate: true, paymentFromInvoiceDays: 7 });
    expect(pendingDates({ cot: "2027.21.020", number: 3, projectionMonth: "", paymentDays: 7 })).toMatchObject({ agreedPaymentDate: "2027-04-15", agreedInvoiceDate: "2027-04-08", legacyInvoiceDate: false });
    expect(pendingDates({ cot: "2027.21.018", number: 2, projectionMonth: "", paymentDays: 30 })).toMatchObject({ agreedPaymentDate: "2027-04-15", agreedInvoiceDate: "2027-03-16" });
  });

  it("025 y 014 proyectadas para noviembre: el día 15 ya pasó, se mantiene la fecha calculada y la cuota queda vencida", () => {
    const dates = pendingDates({ cot: "2027.11.025", number: 1, projectionMonth: "2026-11", paymentDays: 7 });
    expect(dates).toMatchObject({ agreedPaymentDate: "2026-11-15", agreedInvoiceDate: "2026-11-08" });
    expect(isPastDue(dates.agreedPaymentDate, "2026-11-20")).toBe(true);
    expect(isPastDue("2026-12-15", "2026-11-20")).toBe(false);
    expect(isPastDue(null, "2026-11-20")).toBe(false);
  });

  it("cobrada: collection_invoice_date = emisión, vencimiento = emisión + plazo calendario y pago real aparte", () => {
    expect(collectionDates({ status: "Completed", invoiceDate: "2026-09-18", paymentDate: "2026-09-22", paymentDays: 240 })).toEqual({ collectionInvoiceDate: "2026-09-18", collectionPaymentDate: "2027-05-16", paymentDateActual: "2026-09-22" });
    expect(collectionDates({ status: "Invoiced", invoiceDate: "2026-09-18", paymentDate: "", paymentDays: 240 })).toEqual({ collectionInvoiceDate: "2026-09-18", collectionPaymentDate: "2027-05-16", paymentDateActual: null });
    expect(collectionDates({ status: "Pending", invoiceDate: "", paymentDate: "", paymentDays: 30 })).toEqual({ collectionInvoiceDate: null, collectionPaymentDate: null, paymentDateActual: null });
    expect(() => collectionDates({ status: "Completed", invoiceDate: "2026-09-18", paymentDate: "", paymentDays: 7 })).toThrow(/sin fecha de pago/);
    expect(() => collectionDates({ status: "Invoiced", invoiceDate: "", paymentDate: "", paymentDays: 7 })).toThrow(/sin fecha de emisión/);
  });

  it("R-21: en 089 y 010 las cuotas 2 y 3 toman las fechas de la primera fila; en otras OT no se hereda nada", () => {
    const mk = (cot: string) => [
      row(cot, 1, { status: "Completed", invoice_date: "2026-04-08", payment_date: "2026-02-26" }),
      row(cot, 2, { status: "Completed", invoice_date: "2026-04-08" }), row(cot, 3, { status: "Completed" }),
    ];
    const inherited = inheritCollectionDates(mk("2026.21.089") as never) as Array<{ invoice_date: string; payment_date: string; inherited: boolean }>;
    expect(inherited.map((r) => [r.invoice_date, r.payment_date, r.inherited])).toEqual([["2026-04-08", "2026-02-26", false], ["2026-04-08", "2026-02-26", true], ["2026-04-08", "2026-02-26", true]]);
    const other = inheritCollectionDates(mk("2026.11.900") as never) as Array<{ invoice_date: string; inherited: boolean }>;
    expect(other.map((r) => [r.invoice_date, r.inherited])).toEqual([["2026-04-08", false], ["2026-04-08", false], ["", false]]);
  });

  it("transiciones: cada una en su UPDATE (Pending → Invoiced → Completed); no existe Pending → Completed", () => {
    expect(transitionsTo("Pending")).toEqual([]);
    expect(transitionsTo("Invoiced")).toEqual(["Invoiced"]);
    expect(transitionsTo("Completed")).toEqual(["Invoiced", "Completed"]);
    expect(() => transitionsTo("Overdue")).toThrow(/estado desconocido/);
  });

  it("addCalendarDays y percentageText son exactos", () => {
    expect(addCalendarDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addCalendarDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(percentageText(1n, 3n)).toBe("33.333333");
    expect(percentageText(2n, 3n)).toBe("66.666667");
    expect(percentageText(1n, 1n)).toBe("100");
    expect(() => percentageText(1n, 0n)).toThrow(/total no positivo/);
  });
});

describe("T4 · honorario USD de las OT sin fórmula «USD × TC»", () => {
  it("019: honorario USD 14.375,06 y TC 9,80 por decisión R-24", () => {
    const rows = [row("2027.21.019", 1, { contract_currency: "USD", fee_cell: "N133", fee_formula: "126788*100/90", fee_value: "140875.555556", installment_amount: "126788" }), row("2027.21.019", 2, { contract_currency: "USD", installment_amount: "14087.555556" })];
    expect(contractFee(rows as never, { target: "USD" })).toMatchObject({ feeCents: usd("14375.06"), planRate: "9.80" });
  });

  it("010: se deriva de los bolivianos con el TC oficial (Bs 158.548,80 ÷ 6,96 = USD 22.780)", () => {
    const rows = [row("2027.11.010", 1, { contract_currency: "USD", fee_cell: "N207", fee_value: "158548.8" })];
    expect(contractFee(rows as never, { target: "USD", derivedRate: "6.96" })).toMatchObject({ feeCents: usd("22780"), source: "derivado_bob_div_tc" });
    expect(() => contractFee(rows as never, { target: "USD" })).toThrow(/sin fórmula y sin TC/);
  });

  it("018: honorario = (12.848 + 2.100) × 11,57 → USD 14.948", () => {
    const rows = [row("2027.21.018", 1, { contract_currency: "USD", fee_cell: "N93", fee_formula: "(12848+2100)*11.57", fee_value: "172948.36" })];
    expect(contractFee(rows as never, { target: "USD" })).toMatchObject({ feeCents: usd("14948"), planRate: "11.57" });
  });

  it("103: el contrato es en euros y se carga en BOB con la suma de las celdas", () => {
    const rows = [row("2026.21.103", 1, { contract_currency: "USD", fee_cell: "N193", fee_formula: "(5650*7.89866)+(5650*13.68845)", fee_value: "121967.1715" })];
    expect(contractFee(rows as never)).toMatchObject({ currency: "BOB", feeCents: usd("121967.17"), planRate: null });
  });

  it("128 suma sus dos celdas de honorario (dos servicios en una OT)", () => {
    const rows = [row("2026.11.128", 1, { fee_cell: "N19", fee_value: "859000" }), row("2026.11.128", 2, { fee_cell: "N23", fee_value: "12500" })];
    expect(contractFee(rows as never).feeCents).toBe(usd("871500"));
  });

  it("si USD × TC no coincide con la celda, la OT se detiene", () => {
    const rows = [row("2026.11.900", 1, { contract_currency: "USD", fee_cell: "N2", fee_formula: "1000*7", fee_value: "7100" })];
    expect(() => contractFee(rows as never, { target: "USD" })).toThrow(/no coincide con la celda/);
  });

  it("OT sin celda de honorario se detiene", () => {
    expect(() => contractFee([row("2026.11.900", 1)] as never)).toThrow(/sin celda de honorario/);
  });
});

describe("T4 · criticidad: el máximo nivel por OT", () => {
  const none = { fee: false, structure: false, currency: false, rate: false, manager: false, payment_days: false, dates: false };
  it("sin cambios = nivel 0 (solo se verifica); solo plazo o fechas = 1; solo cobranza real = 2", () => {
    expect(classifyCriticality({ cot: "2026.11.900", changes: none, billedCount: 0 })).toMatchObject({ level: 0 });
    expect(classifyCriticality({ cot: "2026.11.900", changes: { ...none, payment_days: true }, billedCount: 0 })).toMatchObject({ level: 1 });
    expect(classifyCriticality({ cot: "2026.11.900", changes: { ...none, dates: true }, billedCount: 0 })).toMatchObject({ level: 1 });
    expect(classifyCriticality({ cot: "2026.11.900", changes: { ...none, payment_days: true }, billedCount: 3 })).toMatchObject({ level: 2 });
  });
  it("cambio de monto, estructura o moneda: 3 sin nada facturado y 4 con cuotas facturadas o cobradas", () => {
    for (const key of ["fee", "structure", "currency"] as const) {
      expect(classifyCriticality({ cot: "2026.21.153", changes: { ...none, [key]: true }, billedCount: 0 }).level).toBe(3);
      expect(classifyCriticality({ cot: "2026.21.153", changes: { ...none, [key]: true }, billedCount: 1 }).level).toBe(4);
    }
  });
  it("los casos especiales (135 a 141, 125, 013, 098, 103, 019, 089, 010) son siempre nivel 4", () => {
    for (const cot of ["2026.11.135", "2026.11.141", "2026.11.125", "2027.11.013", "2026.21.098", "2026.21.103", "2027.21.019", "2026.21.089", "2027.11.010"]) {
      expect(classifyCriticality({ cot, changes: none, billedCount: 0 }).level, cot).toBe(4);
    }
  });
  it("153, 025 y 014 (cambio de monto sin nada facturado) son nivel 3", () => {
    for (const cot of ["2026.21.153", "2027.11.025", "2027.21.014"]) expect(classifyCriticality({ cot, changes: { ...none, fee: true }, billedCount: 0 }).level, cot).toBe(3);
  });
});

describe("T4 · una OT completa de punta a punta (019)", () => {
  const cot = "2027.21.019";
  const rows = [
    row(cot, 1, { status: "Completed", contract_currency: "USD", fee_cell: "N133", fee_formula: "126788*100/90", fee_value: "140875.555556", installment_amount: "126788", invoice_date: "2026-10-15", invoice_amount: "126788", payment_date: "2026-10-21", projection_month: "2026-10" }),
    row(cot, 2, { status: "Pending", contract_currency: "USD", installment_amount: "14087.555556", projection_month: "2027-03" }),
  ];
  it("USD 14.375,06 · 90/10 · TC 9,80 · sin hallazgos (la diferencia de Bs 0,01 está aceptada por E-01)", () => {
    const rule = buildOtRule(cot, rows as never, { referenceDate: "2026-11-20" });
    expect(rule.issues).toEqual([]);
    expect(rule.targetCurrency).toBe("USD");
    expect(rule.fee).toMatchObject({ feeCents: usd("14375.06"), planRate: "9.80" });
    expect(rule.plan.installments.map((i: { percentage: string }) => i.percentage)).toEqual(["90", "10"]);
    expect(rule.plan.installments.map((i: { amountCents: bigint }) => formatCents(i.amountCents))).toEqual(["12937.55", "1437.51"]);
    expect(rule.rows[0]).toMatchObject({ transitions: ["Invoiced", "Completed"], rate: { rate: "9.80" }, rateCheck: { ok: true, diffCents: -1n } });
    expect(rule.rows[0].collection).toEqual({ collectionInvoiceDate: "2026-10-15", collectionPaymentDate: "2026-11-14", paymentDateActual: "2026-10-21" });
    expect(rule.rows[1].dates).toMatchObject({ agreedPaymentDate: "2027-03-15", agreedInvoiceDate: "2027-02-13" });
    expect(rule.counts).toMatchObject({ total: 2, pending: 1, completed: 1, invoiced: 0, retention: 0 });
  });
});

// Las mismas reglas contra el libro REAL. bugs/ está en .gitignore: sin el archivo, se omite.
const REAL = join(process.cwd(), "bugs/plan_pagos/evidencia/Consulta_Contabilidad_Pelaez_JCA_1_respondida_20261119.xlsx");
const SCHEDULE = join(process.cwd(), "bugs/plan_pagos/extracto/cronograma_usd_contabilidad_20261120.csv");
// El libro se carga UNA vez para todo el bloque y el timeout es holgado: con la suite completa en
// paralelo, abrir el .xlsx puede tardar muchos segundos y un timeout de 5 s lo volvía intermitente.
describe.skipIf(!existsSync(REAL) || !existsSync(SCHEDULE))("T4 · reglas aplicadas al libro real de Contabilidad", { timeout: 120_000 }, () => {
  let cached: Promise<{ extraction: ReturnType<typeof extractBase>; schedules: ReturnType<typeof parseUsdSchedule>; rules: Array<ReturnType<typeof buildOtRule>> }> | null = null;
  const load = () => {
    cached ??= (async () => {
      const { workbook } = await loadWorkbook(REAL);
      const extraction = extractBase(workbook, { expectedRowCount: 214, expectedOtCount: 71 });
      const schedules = parseUsdSchedule(readFileSync(SCHEDULE, "utf8"));
      return { extraction, schedules, rules: buildOtRules(extraction.rows, { schedules, referenceDate: "2026-11-20" }) as Array<ReturnType<typeof buildOtRule>> };
    })();
    return cached;
  };

  it("las 71 OT se procesan, las monedas coinciden con las listas decididas y el plazo sale de la BASE", async () => {
    const { extraction, rules } = await load();
    expect(rules).toHaveLength(71);
    expect(validateCurrencyDecisions(new Map(extraction.rows.map((r: { cot: string; contract_currency: string }) => [r.cot, r.contract_currency])))).toEqual([]);
    expect(rules.filter((r) => r.targetCurrency === "USD")).toHaveLength(28);
    expect(rules.find((r) => r.cot === "2026.21.103")!.targetCurrency).toBe("BOB");
    const byRule = (rule: string) => rules.filter((r) => r.days.rule === rule).length;
    expect(byRule("sin_dato_30")).toBe(6);
    expect(byRule("excepcion_decidida")).toBe(4);
  });

  it("honorario: 54 exactas, 12 alcanzables con ceil y 5 a ±0,01 (139, 140, 141, 2027.21.006 y 2027.21.014)", async () => {
    const { rules } = await load();
    const count = (method: string) => rules.filter((r) => r.fit.method === method).length;
    expect([count("exact"), count("ceil"), count("tolerance")]).toEqual([54, 12, 5]);
    expect(rules.filter((r) => r.fit.method === "tolerance").map((r) => r.cot).sort()).toEqual(["2026.11.139", "2026.11.140", "2026.11.141", "2027.21.006", "2027.21.014"]);
  });

  it("cuotas: 214 en total (123 pendientes, 11 facturadas, 80 cobradas de las que 4 son retenciones) y 20 pendientes sin mes", async () => {
    const { rules } = await load();
    const sum = (key: "total" | "pending" | "invoiced" | "completed" | "retention" | "pendingWithoutMonth") => rules.reduce((total, r) => total + r.counts[key], 0);
    expect([sum("total"), sum("pending"), sum("invoiced"), sum("completed"), sum("retention")]).toEqual([214, 123, 11, 80, 4]);
    expect(sum("pendingWithoutMonth")).toBe(20); // 21 sin mes − 1 (018 cuota 2, E-08); la 3.ª de la 020 también tiene mes decidido
  });

  it("TC: 6,96 en las 7 OT antiguas, 10,01 en 015 ×2, 9,83 en 020, 12,06 en 024 y 135 cuota 1, 9,80 en 019", async () => {
    const { rules } = await load();
    const rateOf = (cot: string, number: number) => rules.find((r) => r.cot === cot)!.rows.find((r: { number: number }) => r.number === number)!.rate!.rate;
    for (const cot of ["2026.21.043", "2026.21.044", "2026.21.045", "2026.21.046", "2026.21.047", "2026.11.145", "2027.11.010"]) expect(rateOf(cot, 1), cot).toBe("6.96");
    expect([rateOf("2027.21.015", 1), rateOf("2027.21.015", 2), rateOf("2027.21.020", 1), rateOf("2027.21.024", 1), rateOf("2026.11.135", 1), rateOf("2027.21.019", 1)]).toEqual(["10.01", "10.01", "9.83", "12.06", "12.06", "9.80"]);
  });

  it("E-10: sin hallazgos en las 71 OT: la 135 cuota 1 acepta Bs 0,04 y la 014 es la quinta excepción de redondeo (019 ±0,01 y 010 con control agregado)", async () => {
    const { rules } = await load();
    expect(rules.filter((r) => r.issues.length).map((r) => `${r.cot}: ${r.issues[0]}`)).toEqual([]);
    const r135 = rules.find((r) => r.cot === "2026.11.135")!.rows.find((x: { number: number }) => x.number === 1)!;
    expect(r135.rateCheck).toMatchObject({ ok: true, diffCents: 4n, toleranceCents: 4n });
    expect(rules.find((r) => r.cot === "2027.21.014")).toMatchObject({ roundingException: true });
    expect(rules.filter((r) => r.roundingException).map((r) => r.cot).sort()).toEqual([...ROUNDING_EXCEPTION_COTS].sort());
  });

  it("E-11: la 103 queda en BOB con los Bs de la BASE (suma 121.967,17), sin TC por cuota y con una nota por cuota (contrato EUR 11.300 y TC del euro)", async () => {
    const { rules } = await load();
    const r103 = rules.find((r) => r.cot === "2026.21.103")!;
    expect(r103.targetCurrency).toBe("BOB");
    expect(formatCents(r103.fee.feeCents)).toBe("121967.17");
    expect(r103.notes.map((n: { number: number; text: string }) => n.text)).toEqual([
      "Contrato en EUR 11.300; factura en bolivianos con el T/C InforEuro del euro de 20/07/2026: 7,89866.",
      "Contrato en EUR 11.300; factura en bolivianos con el T/C InforEuro del euro de 12/10/2026: 13,68845.",
    ]);
    expect(r103.rows.every((x: { rate?: unknown }) => x.rate === undefined)).toBe(true);
  });

  it("notas CA-9: 4 de retención (125 ×3 y 013), 1 de la 098, las de 135 a 138 y las 2 de la 103", async () => {
    const { rules } = await load();
    const notes = rules.flatMap((r) => r.notes.map((n: { kind: string }) => `${r.cot}:${n.kind}`));
    const kinds = (kind: string) => notes.filter((n) => n.endsWith(`:${kind}`)).length;
    expect([kinds("retencion"), kinds("servicio_no_terminara"), kinds("contrato_eur"), kinds("cronograma_usd")]).toEqual([4, 1, 2, 2]);
    expect(kinds("cronograma")).toBe(6);
    expect(rules.find((r) => r.cot === "2026.21.098")!.notes[0].text).toBe("El servicio no se terminará según Contabilidad (19/11/2026).");
    expect(rules.find((r) => r.cot === "2027.11.013")!.notes[0].text).toBe("retenido Bs 3.879,75 como garantía. Se paga al terminar el servicio.");
  });

  it("E-20: las notas de retención dicen SOLO el importe retenido (sin porcentaje) en todas las OT con retención: 013 y 125; nada más en el libro real tiene retención", async () => {
    const { rules } = await load();
    const withRetention = rules.filter((r) => r.counts.retention > 0).map((r) => r.cot).sort();
    expect(withRetention).toEqual([...RETENTION_COTS].sort());                                   // la lista documentada cubre TODAS las OT con retención del libro
    const retention = rules.flatMap((r) => r.notes.filter((n: { kind: string }) => n.kind === "retencion").map((n: { number: number; text: string }) => ({ cot: r.cot, number: n.number, text: n.text })));
    expect(retention).toEqual([
      { cot: "2026.11.125", number: 1, text: "retenido Bs 2.625,00 como garantía. Se paga al terminar el servicio." },
      { cot: "2026.11.125", number: 2, text: "retenido Bs 25.743,50 como garantía. Se paga al terminar el servicio." },
      { cot: "2026.11.125", number: 3, text: "retenido Bs 41.927,00 como garantía. Se paga al terminar el servicio." },
      { cot: "2027.11.013", number: 1, text: "retenido Bs 3.879,75 como garantía. Se paga al terminar el servicio." },
    ]);
    for (const n of retention) expect(n.text, `${n.cot}#${n.number}`).not.toMatch(/%|por ciento|porcentaje/i);
  });

  it("R-22: de los 5 candidatos solo 162 cuotas 2 y 3 se reprograman (acordada = contrato, vigente = proyección); 017 queda excluida por estado", async () => {
    const { rules } = await load();
    const candidate = (cot: string, n: number) => rules.find((r) => r.cot === cot)!.rows.find((x: { number: number }) => x.number === n)!;
    expect(candidate("2026.11.162", 2)).toMatchObject({ candidate: { disposition: "reprogramar" }, dates: { agreedInvoiceDate: "2026-12-21", agreedPaymentDate: "2027-01-20" }, reschedule: { currentInvoiceDate: "2027-02-13", currentPaymentDate: "2027-03-15", reason: "Según proyección de Contabilidad (BASE 18/11/2026)." } });
    expect(candidate("2026.11.162", 3)).toMatchObject({ dates: { agreedInvoiceDate: "2027-02-19" }, reschedule: { currentPaymentDate: "2027-04-15" } });
    expect(candidate("2027.11.017", 1)).toMatchObject({ candidate: { disposition: "excluida" } });
    for (const [cot, n] of [["2026.11.128", 6], ["2027.11.025", 3]] as const) expect(candidate(cot, n).reschedule, `${cot}#${n}`).toBeUndefined();
    expect(Object.keys(REPROGRAMMING_CANDIDATES)).toHaveLength(5);
  });

  it("fechas: 025 cuota 1 y 014 cuota 1 quedan vencidas el 20/11/2026; la 020 cuota 3 va a abril de 2027", async () => {
    const { rules } = await load();
    const pastDue = rules.flatMap((r) => r.rows.filter((x: { pastDue?: boolean | null }) => x.pastDue).map((x: { number: number }) => `${r.cot}#${x.number}`));
    expect(pastDue).toEqual(expect.arrayContaining(["2027.11.025#1", "2027.21.014#1"]));
    const row020 = rules.find((r) => r.cot === "2027.21.020")!.rows.find((x: { number: number }) => x.number === 3)!;
    expect(row020.dates).toMatchObject({ agreedPaymentDate: "2027-04-15", legacyInvoiceDate: false });
  });

  it("agrupa por OT en orden de cuota", async () => {
    const { extraction } = await load();
    const grouped = groupByOt(extraction.rows);
    expect(grouped.size).toBe(71);
    expect(grouped.get("2027.21.020")!.map((r: { installment_destination: number }) => r.installment_destination)).toEqual([1, 2, 3]);
  });
});

describe("T4 · E-10 y E-11 (decididas tras el Bloque 1)", () => {
  it("E-10: la 135 cuota 1 acepta Bs 0,04 y ninguna otra cuota hereda esa tolerancia (la 019 conserva ±0,01)", () => {
    expect(AMOUNT_TOLERANCE_CENTS).toEqual({ "2027.21.019|1": 1n, "2026.11.135|1": 4n });
    const ok = checkInvoicedAmount({ cot: "2026.11.135", number: 1, installmentUsdCents: usd("24048.63"), rate: "12.06", invoicedBobCents: usd("290026.44") });
    expect(ok).toMatchObject({ ok: true, diffCents: 4n });
    expect(checkInvoicedAmount({ cot: "2026.11.135", number: 2, installmentUsdCents: usd("24048.63"), rate: "12.06", invoicedBobCents: usd("290026.44") }).ok).toBe(false);
    expect(checkInvoicedAmount({ cot: "2026.11.135", number: 1, installmentUsdCents: usd("24048.63"), rate: "12.06", invoicedBobCents: usd("290026.43") }).ok).toBe(false);
  });

  it("E-10: una excepción de redondeo fuera de las cinco detiene la aprobación y el empate elige el centavo MENOR", () => {
    expect(ROUNDING_EXCEPTION_COTS).toHaveLength(5);
    // 453.311,76: 84 × T mod 100 = 84 → no existe ajuste exacto; el alcanzable es T−1 (453.311,75), a un centavo.
    const fit = fitAdjustment({ standardCents: 0n, expensesCents: 0n, targetCents: usd("453311.76") });
    expect(fit).toMatchObject({ method: "tolerance", diffCents: -1n, reachable: false });
    expect(formatCents(fit.achievedCents)).toBe("453311.75");
    const rows = [row("2026.11.901", 1, { status: "Pending", fee_cell: "N2", fee_value: "453311.76", installment_amount: "453311.76", projection_month: "2027-03" })];
    const rule = buildOtRule("2026.11.901", rows as never, { referenceDate: "2026-11-20" });
    expect(rule.roundingException).toBe(true);
    expect(rule.issues.join("\n")).toMatch(/no figura entre las cinco excepciones de redondeo de CA-2/);
    expect(buildOtRule("2027.21.014", rows.map((r) => ({ ...r, cot: "2027.21.014" })) as never, { referenceDate: "2026-11-20" }).issues).toEqual([]);
  });

  it("E-11: el presupuesto USD de la 103 se reexpresa a BOB con TC 6,96 con las funciones reales del ETL (sin ida y vuelta por el TC)", () => {
    expect(BUDGET_REEXPRESSION_RATES["2026.21.103"].rate).toBe("6.96");
    const engagement = { legacy_cot: "2026.21.103", legacy_currency_raw: "1", legacy_exchange_rate: "", legacy_fee_with_tax: "1000" };
    const bob = reexpressEngagementRow(engagement, "BOB", { rate: BUDGET_REEXPRESSION_RATES["2026.21.103"].rate, rateSource: BUDGET_REEXPRESSION_RATES["2026.21.103"].source });
    expect(bob).toMatchObject({ legacy_currency_raw: "0", legacy_exchange_rate: "6.96" });
    expect(budgetInOtCurrency(bob)).toBe("6960");
    expect(expensePayload(reexpressEngagementRow({ legacy_expense_budget_id: "1", legacy_cot: "2026.21.103", legacy_currency_raw: "1", legacy_exchange_rate: "", legacy_amount_usd: "100", legacy_expense_type_id: "2" }, "BOB", { rate: "6.96", rateSource: "E-11" })).amount).toBe("696");
  });

  it("R-20: solo el gerente de la 098 cambia (Candelaria Muñoz, alias cmunoz)", () => {
    expect(Object.keys(MANAGER_CHANGES)).toEqual(["2026.21.098"]);
    expect(MANAGER_CHANGES["2026.21.098"].shortName).toBe("cmunoz");
  });
});

describe("T4 · textos de las notas (plan_v2.md §8) y su formato en bolivianos", () => {
  it("formatBs usa punto de miles y coma decimal", () => {
    expect(formatBs(262500n)).toBe("2.625,00");
    expect(formatBs(12345678n)).toBe("123.456,78");
    expect(formatBs(5n)).toBe("0,05");
    expect(formatBs(-100n)).toBe("-1,00");
  });
  it("retención (E-20): solo el importe retenido = facturado − recibido de la fila, sin porcentaje, y solo en las OT con retención documentada", () => {
    expect(RETENTION_COTS).toEqual(["2026.11.125", "2027.11.013"]);
    const rows = [row("2026.11.125", 1, { status: "Completed", retention: 1, invoice_amount: "21000", received_amount: "18375" })];
    expect(buildInstallmentNotes("2026.11.125", rows as never)).toEqual([{ cot: "2026.11.125", number: 1, kind: "retencion", text: "retenido Bs 2.625,00 como garantía. Se paga al terminar el servicio.", source: "R-18; retenido = facturado − recibido de la fila " + rows[0].source_row }]);
    // el mismo importe en la 125 es 12,5 % de 21.000, pero la nota no lo dice: en las otras dos cuotas sería 10,38 % y 14,04 %
    expect(NOTE_TEXTS.retention(262500n)).not.toMatch(/%/);
    expect(() => buildInstallmentNotes("2026.11.999", rows.map((r) => ({ ...r, cot: "2026.11.999" })) as never)).toThrow(/sin retención documentada/);
    expect(() => buildInstallmentNotes("2026.11.125", [row("2026.11.125", 1, { status: "Completed", retention: 1 })] as never)).toThrow(/sin importe facturado o recibido/);
  });
  it("textos fijos", () => {
    expect(NOTE_TEXTS.scheduleShare("2/13")).toBe("Equivale a 2/13 del honorario según el cronograma del contrato.");
    expect(NOTE_TEXTS.scheduleUsd).toBe("Importe según el cronograma en USD de Contabilidad (20/11/2026).");
    expect(NOTE_TEXTS.reschedule).toBe("Según proyección de Contabilidad (BASE 18/11/2026).");
    expect(CONTRACT_CURRENCY_NOTES["2026.21.103"].contract).toBe("EUR 11.300");
  });
  it("v3 (E-20): el CSV de reglas lleva la columna «notes» con los textos ya expandidos, para que un cambio de redacción cambie el SHA del paquete", () => {
    expect(RULES_CSV_COLUMNS.at(-1)).toBe("notes");
    const rows = [row("2026.11.125", 1, { status: "Completed", retention: 1, invoice_amount: "21000", received_amount: "18375", payment_days_raw: "30", fee_cell: "N2", fee_value: "21000", installment_amount: "21000", invoice_date: "2026-07-10", payment_date: "2026-08-09" })];
    const rule = buildOtRule("2026.11.125", rows as never, { referenceDate: "2026-11-20" });
    expect(otRuleToCsvRow(rule).notes).toBe("cuota 1 · retencion: retenido Bs 2.625,00 como garantía. Se paga al terminar el servicio.");
    const other = { ...rule, notes: rule.notes.map((n: { text: string }) => ({ ...n, text: n.text.replace("2.625,00", "2.625,01") })) };
    expect(otRuleToCsvRow(other).notes).not.toBe(otRuleToCsvRow(rule).notes);
  });
  it("el CSV de reglas v2 declara las excepciones de redondeo y la reexpresión del presupuesto", () => {
    const rule = buildOtRule("2027.21.014", [row("2027.21.014", 1, { fee_cell: "N2", fee_value: "453311.76", installment_amount: "453311.76", projection_month: "2027-03" })] as never, { referenceDate: "2026-11-20" });
    expect(otRuleToCsvRow(rule)).toMatchObject({ fee_rounding_exception: "1", budget_reexpression: "", fee_method: "tolerance", fee_diff_cents: "-1" });
  });
});
