// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §3): presupuesto REEXPRESADO a la moneda destino.
//
// Cuando una OT cambia de moneda hay que recuperar tarifas y gastos presupuestados en la moneda nueva. NO se divide por el TC: se parte de los
// importes originales del legacy (CSV v3 de F3) y se reutilizan las funciones reales del ETL (`budgetRatesByWorkOrder`, `expensePayload`), que
// redondean hacia arriba al centavo (D29). Solo lectura de los CSV privados; nunca abre una base. Los CSV salen de la configuración privada de F3
// de la instalación (scripts/etl/fase3.<env>-<run-id>.config.json), la misma con la que se cargó el destino.
import { readFileSync } from "node:fs";
import { readInput, validateInputs } from "./fase3-input.mjs";
import { buildMatrixArtifacts } from "./fase3-matrix.mjs";
import { budgetRatesByWorkOrder, expensePayload } from "./fase3-transform.mjs";
import { parseConfig } from "./fase3.mjs";
import { reexpressEngagementRow } from "./ajuste-contractual-rules.mjs";

export const MATRIX_PRACTICE = Object.freeze({ AUD: 1, COM: 2, TAX: 3 });
export const nameKey = (value) => String(value ?? "").trim().toLocaleLowerCase("es");
const INPUT_NAMES = ["clientEngagements", "planHours", "expenses", "payments", "administrativeEngagements", "executions"];

// Lee y valida los CSV de F3 como lo hace `validate` de fase3.mjs, SIN tocar su journal (no es una carga).
export function loadBudgetSource(configPath) {
  const config = parseConfig(JSON.parse(readFileSync(configPath, "utf8")));
  const names = [...INPUT_NAMES, ...(config.inputs.executionApprovals ? ["executionApprovals"] : [])];
  const raw = Object.fromEntries(names.map((name) => [name, readInput(config.inputs[name], name, { manifest: config.manifest })]));
  const inputs = validateInputs(raw, { enforceExpected: true, manifest: config.manifest, environment: config.environment });
  const matrix = buildMatrixArtifacts({ engagements: inputs.clientEngagements, planRows: inputs.planHours });
  return { config, inputs, matrix };
}

// Objetivos de presupuesto por COT. `changes` = Map<cot, { target: 'USD' | 'BOB', rate?, rateSource? }> solo para las OT que cambian de moneda.
// Devuelve Map<cot, { currency, rates: Map<'<código de práctica>|<categoría en minúsculas>', 'tarifa'>, expenses: Map<'<tipo en minúsculas>', 'importe'> }>.
export function budgetTargetsFor({ source, changes }) {
  const { inputs, matrix } = source;
  const engagements = inputs.clientEngagements.map((row) => {
    const change = changes.get(row.legacy_cot);
    return change ? reexpressEngagementRow(row, change.target, { rate: change.rate, rateSource: change.rateSource }) : row;
  });
  const ratesByCot = budgetRatesByWorkOrder({ contributions: matrix.contributions, planRows: inputs.planHours, engagements });
  const result = new Map();
  for (const [cot, change] of changes) {
    const rates = new Map();
    for (const item of ratesByCot.get(cot) ?? []) {
      const code = MATRIX_PRACTICE[item.practice];
      if (!code) throw new Error(`${cot}: práctica desconocida ${item.practice}`);
      const key = `${code}|${nameKey(item.categoryName)}`;
      if (rates.has(key)) throw new Error(`${cot}: categoría repetida ${key}`);
      rates.set(key, item.rate);
    }
    const expenses = new Map();
    for (const row of inputs.expenses.filter((r) => r.legacy_cot === cot && r.disposition === "migrable")) {
      const reexpressed = reexpressEngagementRow(row, change.target, { rate: change.rate, rateSource: change.rateSource });
      const payload = expensePayload(reexpressed);
      const key = nameKey(payload.expense_type);
      const previous = expenses.get(key);
      expenses.set(key, previous === undefined ? payload.amount : addDecimal(previous, payload.amount));
    }
    result.set(cot, { currency: change.target, rates, expenses });
  }
  return result;
}
const addDecimal = (a, b) => { const [ai, af = ""] = String(a).split("."); const [bi, bf = ""] = String(b).split("."); const sa = (BigInt(ai) * 100n) + BigInt((af + "00").slice(0, 2)); const sb = (BigInt(bi) * 100n) + BigInt((bf + "00").slice(0, 2)); const t = sa + sb; return `${t / 100n}.${String(t % 100n).padStart(2, "0")}`; };
