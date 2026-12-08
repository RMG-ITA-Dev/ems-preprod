import { grossCents, percentageCents, scaled } from "./paymentMath.mjs";

/**
 * Honorarios con centavos (rama fix/honorarios_cent).
 *
 * El contrato fija un TOTAL c/IVA (p. ej. Bs 116.667) pero el EMS lo deriva del neto
 * (estándar + ajuste + gastos) con `grossCents` = ceil(neto × 100 / (1 − tasa)). Con un ajuste
 * entero el total sale con centavos (98.000 → 116.666,67). Estas funciones dejan que el gerente
 * escriba el total del contrato y se calcule el ajuste (a centavos) que lo reproduce exacto.
 */

export interface ContractAdjustmentInput {
  /** Total del contrato con impuestos, en la moneda de la OT. */
  contractTotal: number;
  /** Σ horas × tarifa estándar de la matriz. */
  standardFee: number;
  /** Σ gastos presupuestados. */
  expenses: number;
  /** Tasa de impuestos en [0, 1). */
  taxRate: number;
}

export interface ContractAdjustmentResult {
  /** Ajuste en la moneda de la OT, a centavos. */
  adjustment: number;
  /** Total c/IVA que resulta con ese ajuste. */
  total: number;
  /** true si `total` es exactamente el total del contrato. */
  exact: boolean;
}

/** Total c/IVA (centavos) para un neto dado: la misma fórmula del formulario y del ETL. */
export function grossTotalCents(net: number, taxRate: number): bigint {
  return grossCents(net.toFixed(4), taxRate.toFixed(4)) as bigint;
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Ajuste (a centavos) que hace que el total c/IVA sea el del contrato. Un ajuste de 2 decimales
 * no alcanza cualquier total: 1/(1 − tasa) es mayor que 1, así que algunos totales con centavos
 * se saltan. Si no hay un ajuste exacto devuelve el más cercano POR ENCIMA, con `exact: false`,
 * para que la pantalla avise en vez de dejar un valor distinto en silencio.
 * Devuelve null si el total del contrato no es un número válido.
 */
export function adjustmentForContractTotal(input: ContractAdjustmentInput): ContractAdjustmentResult | null {
  const { contractTotal, standardFee, expenses, taxRate } = input;
  if (!Number.isFinite(contractTotal) || contractTotal < 0) return null;
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate >= 1) return null;
  const targetCents = scaled(contractTotal.toFixed(2), 2) as bigint;
  const base = round2(contractTotal * (1 - taxRate) - standardFee - expenses);

  let nearestAbove: ContractAdjustmentResult | null = null;
  // El neto exacto cae en ±1 centavo del ajuste redondeado; se prueban unos pasos de más por seguridad.
  for (const step of [0, -1, 1, -2, 2, -3, 3]) {
    const adjustment = round2(base + step / 100);
    const cents = grossTotalCents(standardFee + adjustment + expenses, taxRate);
    if (cents === targetCents) return { adjustment, total: Number(cents) / 100, exact: true };
    if (cents > targetCents && (nearestAbove === null || cents < scaled(nearestAbove.total.toFixed(2), 2))) {
      nearestAbove = { adjustment, total: Number(cents) / 100, exact: false };
    }
  }
  return nearestAbove ?? { adjustment: base, total: Number(grossTotalCents(standardFee + base + expenses, taxRate)) / 100, exact: false };
}

const toPercentageString = (scaled6: bigint): string =>
  `${scaled6 / 1000000n}.${(scaled6 % 1000000n).toString().padStart(6, "0")}`;

/**
 * Porcentaje (hasta 6 decimales, el máximo del plan) cuyo monto sobre `total` es EXACTAMENTE
 * `amount` según `percentageCents`. Sirve para que el gerente escriba el monto de la cuota y el
 * porcentaje se calcule y se vea. Devuelve null si el total no es positivo o el monto no cabe
 * en el rango 0–100 %; si ningún porcentaje de 6 decimales reproduce el monto exacto (totales
 * del orden de millones) devuelve el más cercano.
 */
export function percentageForAmount(amount: number, total: number): number | null {
  if (!Number.isFinite(amount) || !Number.isFinite(total) || total <= 0 || amount < 0) return null;
  const totalCents = scaled(total.toFixed(2), 2) as bigint;
  const amountCents = scaled(amount.toFixed(2), 2) as bigint;
  if (totalCents <= 0n || amountCents > totalCents) return null;
  const guess = (amountCents * 100000000n * 2n + totalCents) / (2n * totalCents);
  const best = guess;
  for (let d = 0n; d <= 60n; d++) {
    for (const candidate of d === 0n ? [guess] : [guess - d, guess + d]) {
      if (candidate < 0n || candidate > 100000000n) continue;
      if (percentageCents(totalCents, toPercentageString(candidate)) === amountCents) return Number(toPercentageString(candidate));
    }
  }
  return Number(toPercentageString(best));
}
