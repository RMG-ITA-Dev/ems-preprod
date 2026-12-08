import { describe, it, expect } from "vitest";
import { adjustmentForContractTotal, percentageForAmount, grossTotalCents } from "../contractTotal";
import { allocateInstallmentAmounts } from "../workOrderPaymentPlan";
import type { PaymentInstallmentInput } from "@/types/workOrderPaymentPlan";

// Las cinco OT nuevas del reporte de Contabilidad (07/12/2026): estándar, gastos, ajuste actual y total del contrato.
const CASES = [
  { ot: "2027.111.030", standard: 398160, expenses: 24500, currentAdjustment: -120275, contract: 359982, expected: -120275.12 },
  { ot: "2027.211.031", standard: 282960, expenses: 100, currentAdjustment: -185060, contract: 116667, expected: -185059.72 },
  { ot: "2027.111.032", standard: 227088, expenses: 1200, currentAdjustment: -136039, contract: 109820, expected: -136039.2 },
  { ot: "2027.111.033", standard: 323016, expenses: 1000, currentAdjustment: -193116, contract: 155833, expected: -193116.28 },
  { ot: "2027.211.035", standard: 121200, expenses: 22830, currentAdjustment: -93349, contract: 60335, expected: -93348.6 },
];

describe("adjustmentForContractTotal", () => {
  it.each(CASES)("OT $ot: el ajuste reproduce el total del contrato al centavo", ({ standard, expenses, contract, expected }) => {
    const result = adjustmentForContractTotal({ contractTotal: contract, standardFee: standard, expenses, taxRate: 0.16 })!;
    expect(result.exact).toBe(true);
    expect(result.adjustment).toBeCloseTo(expected, 2);
    expect(result.total).toBe(contract);
    expect(grossTotalCents(standard + result.adjustment + expenses, 0.16)).toBe(BigInt(contract) * 100n);
  });

  it("con el ajuste entero actual el total sale con centavos (el problema original)", () => {
    expect(grossTotalCents(398160 - 120275 + 24500, 0.16)).toBe(35998215n);
    expect(grossTotalCents(282960 - 185060 + 100, 0.16)).toBe(11666667n);
  });

  it("avisa cuando un total con centavos no se puede alcanzar con un ajuste de 2 decimales", () => {
    // Migrada 2026.111.016: 8.620,69 no existe como total de ningún neto de 2 decimales.
    const result = adjustmentForContractTotal({ contractTotal: 8620.69, standardFee: 10000, expenses: 0, taxRate: 0.16 })!;
    expect(result.exact).toBe(false);
    expect(result.total).toBeGreaterThanOrEqual(8620.69);
  });

  it("rechaza entradas inválidas", () => {
    expect(adjustmentForContractTotal({ contractTotal: NaN, standardFee: 1, expenses: 0, taxRate: 0.16 })).toBeNull();
    expect(adjustmentForContractTotal({ contractTotal: 100, standardFee: 1, expenses: 0, taxRate: 1 })).toBeNull();
  });
});

describe("percentageForAmount", () => {
  it("devuelve un porcentaje que reproduce el monto exacto", () => {
    for (const [amount, total] of [[71996.4, 359982], [35000.1, 116667], [24134, 60335], [31166.6, 155833], [0.01, 116667]] as const) {
      const pct = percentageForAmount(amount, total)!;
      const rows = [{ percentage: pct, status: "Pending" }] as unknown as PaymentInstallmentInput[];
      expect(allocateInstallmentAmounts([{ ...rows[0], percentage: pct }, { ...rows[0], percentage: 100 - pct }], total, "BOB", null)![0].amount).toBe(amount);
    }
  });

  it("el plan de las 5 OT corregidas suma exactamente el total del contrato", () => {
    const plans: Array<[number, number[]]> = [
      [359982, [20, 70, 10]], [109820, [60, 30, 10]], [155833, [80, 20]], [116667, [70, 30]], [60335, [40, 60]],
    ];
    for (const [total, percentages] of plans) {
      const rows = percentages.map((percentage, i) => ({ installment_number: i + 1, percentage, status: "Pending", amount: null })) as unknown as PaymentInstallmentInput[];
      const allocated = allocateInstallmentAmounts(rows, total, "BOB", null)!;
      expect(Math.round(allocated.reduce((s, r) => s + (r.amount ?? 0), 0) * 100)).toBe(total * 100);
    }
  });

  it("rechaza montos fuera de rango", () => {
    expect(percentageForAmount(200, 100)).toBeNull();
    expect(percentageForAmount(10, 0)).toBeNull();
    expect(percentageForAmount(-1, 100)).toBeNull();
  });
});

// ── Ampliación (plan_v2 §9) ─────────────────────────────────────────────────────────────────────

/** Fuerza bruta: el menor ajuste (en centavos) cuyo total c/IVA alcanza el objetivo. Independiente de la función probada. */
function bruteForceAdjustment(target: number, standard: number, expenses: number, taxRate: number) {
  const targetCents = BigInt(Math.round(target * 100));
  let k = Math.round((target * (1 - taxRate) - standard - expenses) * 100) - 10;
  // Punto de partida seguro: por debajo del objetivo (si no, la búsqueda no sería "el menor").
  expect(grossTotalCents(standard + k / 100 + expenses, taxRate) < targetCents).toBe(true);
  for (;;) {
    k += 1;
    const cents = grossTotalCents(standard + k / 100 + expenses, taxRate);
    if (cents >= targetCents) return { adjustment: k / 100, cents, exact: cents === targetCents };
  }
}

describe("adjustmentForContractTotal — casos adicionales", () => {
  it("8.620,69 con base entera y tasa 0,16 → 8.620,70 inexacto (D7)", () => {
    const r = adjustmentForContractTotal({ contractTotal: 8620.69, standardFee: 10000, expenses: 0, taxRate: 0.16 })!;
    expect(r.exact).toBe(false);
    expect(r.total).toBe(8620.7);
  });

  it("tasa 0: el ajuste es contrato − base y es exacto", () => {
    const r = adjustmentForContractTotal({ contractTotal: 1234.56, standardFee: 1000, expenses: 100, taxRate: 0 })!;
    expect(r).toEqual({ adjustment: 134.56, total: 1234.56, exact: true });
  });

  it("estándar con 4 decimales (10 h × 123,4567)", () => {
    const standard = 10 * 123.4567;
    const r = adjustmentForContractTotal({ contractTotal: 5000, standardFee: standard, expenses: 0, taxRate: 0.16 })!;
    const b = bruteForceAdjustment(5000, standard, 0, 0.16);
    expect(r.adjustment).toBe(b.adjustment);
    expect(r.exact).toBe(b.exact);
  });

  it("USD: mismo cálculo (la moneda no interviene)", () => {
    const r = adjustmentForContractTotal({ contractTotal: 25000, standardFee: 30000, expenses: 500, taxRate: 0.16 })!;
    expect(r.exact).toBe(true);
    expect(r.total).toBe(25000);
  });

  it("barrido: coincide con la fuerza bruta (menor ajuste) y exact ⇔ igualdad", () => {
    for (const taxRate of [0, 0.13, 0.16]) {
      for (const standard of [0, 100, 282960, 282960.1234]) {
        const check = (contract: number) => {
          const r = adjustmentForContractTotal({ contractTotal: contract, standardFee: standard, expenses: 0, taxRate })!;
          const b = bruteForceAdjustment(contract, standard, 0, taxRate);
          if (r.adjustment !== b.adjustment || r.exact !== b.exact) {
            throw new Error(`tasa ${taxRate} base ${standard} contrato ${contract}: obtuvo ${JSON.stringify(r)}, esperado ${JSON.stringify(b)}`);
          }
        };
        for (let cents = 100; cents <= 200000; cents++) check(cents / 100);
        for (let i = 0; i < 1000; i++) check(50000 + Math.floor(((1000000 - 50000) * i) / 1000));
      }
    }
  }, 600_000);
});

describe("percentageForAmount — barrido y límite", () => {
  const rowsFor = (pct: number) =>
    [{ installment_number: 1, percentage: pct, status: "Pending", amount: null }, { installment_number: 2, percentage: 100 - pct, status: "Pending", amount: null }] as unknown as PaymentInstallmentInput[];

  it("exacto para todos los montos 0,00…1.000,00 sobre totales 116.667 y 999.999,99", () => {
    for (const total of [116667, 999999.99]) {
      for (let cents = 0; cents <= 100000; cents++) {
        const amount = cents / 100;
        const pct = percentageForAmount(amount, total)!;
        const first = allocateInstallmentAmounts(rowsFor(pct), total, "BOB", null)![0].amount;
        if (first !== amount) throw new Error(`total ${total} monto ${amount}: % ${pct} da ${first}`);
      }
    }
  }, 300_000);

  it("total 2.000.000,00 y monto 0,01: el % devuelto NO reproduce 0,01 (documenta P-01)", () => {
    const pct = percentageForAmount(0.01, 2000000)!;
    expect(pct).not.toBeNull();
    const first = allocateInstallmentAmounts(rowsFor(pct), 2000000, "BOB", null)![0].amount;
    expect(first).not.toBe(0.01);
  });
});
