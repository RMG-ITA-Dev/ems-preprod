// Mapeo «casillas del legacy» (legacy_casillas_v1) del presupuesto de horas por categoría. Solo Auditoría.
// Lógica pura: no abre conexiones ni escribe archivos. D35 (fase3-matrix.mjs) NO se modifica: se importa solo para saber,
// por fila de planificación, de qué categoría D35 sale cada hora (clave de la comprobación de tarifas F2 por fila).
//
// El legacy captura 10 casillas por OT (Socio, SQR, Gerente, Senior, Semi-Senior, Junior, TI1, TI2, TAX1, TAX2) y reparte esas cifras
// en 32 filas de PlanificacionHoras. Aquí se reconstruyen las casillas con las mismas listas categoría × especialidad de las
// funciones getPlanHoras*Auditoria:
//   Partner (todas las especialidades) − horasSQR → Socio · horasSQR → SQR (dentro de las horas del Partner)
//   Director + Manager + Senior Manager (todas las especialidades) → Gerente
//   Supervisor + Senior, especialidad Auditoría → Senior · con IRM → Gerente - Especialista ITA · con Impuestos → Gerente - Especialista Tax
//   Semi Senior + Assistant, especialidad Auditoría → Semi-Senior / Asistente · con IRM / Impuestos → Asistente - Especialista ITA / Tax
import { buildMatrixArtifacts as buildD35 } from "./fase3-matrix.mjs";

export const MAPPING_VERSION = "legacy_casillas_v1";

// Categorías legacy: 1 Partner · 2 Director · 3 Manager · 4 Senior Manager · 5 Senior · 9 Assistant · 13 Supervisor · 16 Semi Senior.
const TOP_LEVEL = new Set([1, 2, 3, 4]);
const LOW_LEVEL = new Set([5, 9, 13, 16]);
// Especialidades legacy: 1 IRM (ITA) · 2 Auditoría · 3 Impuestos · 4 Administrativo · 5 y 6 (el legacy las valora como 2).
const TOP_SPECIALTIES = new Set([1, 2, 3, 5, 6]);
const LOW_SPECIALTIES = new Set([1, 2, 3]);
const KIND = Object.freeze({ 1: { label: "ITA", activity: "AUD-A5" }, 3: { label: "Tax", activity: "AUD-A6" } });
const BASE = Object.freeze({ 1: "Socio", 2: "Gerente", 3: "Gerente", 4: "Gerente", 5: "Senior", 13: "Senior", 9: "Asistente", 16: "Semi-Senior" });
const SPREAD = Object.freeze({
  Socio: [["AUD-A2", 50], ["AUD-A4", 50]],
  SQR: [["AUD-A2", 50], ["AUD-A4", 50]],
  Gerente: [["AUD-A2", 25], ["AUD-A3", 50], ["AUD-A4", 25]],
});
const SINGLE_ACTIVITY = "AUD-A3";

export const SCALE = 4;
export const unitsOf = (value, label, scale = SCALE) => {
  const source = String(value ?? "").trim(); const match = source.match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) throw new Error(`${label}: «${source}» no es un decimal no negativo`);
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > scale) throw new Error(`${label}: «${source}» tiene más de ${scale} decimales`);
  return BigInt(match[1]) * (10n ** BigInt(scale)) + BigInt(fraction.padEnd(scale, "0") || "0");
};
export const textOf = (units, scale = SCALE) => {
  const base = 10n ** BigInt(scale); const decimals = String(units % base).padStart(scale, "0").replace(/0+$/, "");
  return `${units / base}${decimals ? `.${decimals}` : ""}`;
};

// Destino de UNA fila de planificación: lista [categoría, actividad, porcentaje]. Cualquier combinación fuera de las casillas es error (D2b, C4).
export function bucketOf({ planId, categoryId, specialtyId, practice }) {
  const where = `idPlanHoras ${planId}`;
  if (practice !== "AUD") throw new Error(`${where}: la corrección solo cubre Auditoría (práctica «${practice ?? "?"}»)`);
  const category = Number(categoryId); const specialty = Number(specialtyId);
  if (!TOP_LEVEL.has(category) && !LOW_LEVEL.has(category)) throw new Error(`${where}: categoría legacy ${categoryId} fuera de las casillas`);
  const allowed = TOP_LEVEL.has(category) ? TOP_SPECIALTIES : LOW_SPECIALTIES;
  if (!allowed.has(specialty)) throw new Error(`${where}: especialidad legacy ${specialtyId} no se cuenta en ninguna casilla para la categoría ${categoryId}`);
  const kind = KIND[specialty];
  if (kind && (category === 5 || category === 13)) return [[`Gerente - Especialista ${kind.label}`, kind.activity, 100]];
  if (kind && (category === 9 || category === 16)) return [[`Asistente - Especialista ${kind.label}`, kind.activity, 100]];
  const name = BASE[category];
  return (SPREAD[name] ?? [[SINGLE_ACTIVITY, 100]]).map(([activity, percent]) => [name, activity, percent]);
}

// Reparto de una porción de horas (unidades escala 4) entre las actividades de su categoría. Sin redondear: si no cuadra, error.
function spread(units, targets, where) {
  return targets.map(([category, activity, percent]) => {
    const numerator = units * BigInt(percent);
    if (numerator % 100n !== 0n) throw new Error(`${where}: fracción presupuestaria incompatible (${textOf(units)} h al ${percent} %)`);
    return { category, activity, units: numerator / 100n };
  });
}

// Entrada: engagements y planRows con los encabezados de fase3-matrix.mjs (ENGAGEMENT_HEADERS, PLAN_HEADERS) y SOLO los COT del alcance.
// Salida: Map COT → { cot, rows, cells: Map("categoría|actividad" → unidades), lines: Map(categoría → unidades), total }.
export function buildCasillas({ engagements, planRows }) {
  const byCot = new Map();
  for (const engagement of engagements) {
    const cot = String(engagement.legacy_cot ?? "").trim();
    if (!cot || byCot.has(cot)) throw new Error(`COT duplicado o vacío (${cot || "(vacío)"})`);
    if (Number(engagement.legacy_department_id) !== 1) throw new Error(`${cot}: departamento ${engagement.legacy_department_id} no es Auditoría`);
    byCot.set(cot, engagement);
  }
  // D6: horasSQR en una OT que no es de Auditoría es error (aquí toda OT del alcance se exige de Auditoría; se deja la comprobación explícita).
  for (const [cot, engagement] of byCot) {
    const sqr = String(engagement.legacy_sqr_hours ?? "").trim();
    if (sqr && Number(sqr) > 0 && Number(engagement.legacy_department_id) !== 1) throw new Error(`${cot}: horasSQR ${sqr} en una OT que no es de Auditoría`);
  }
  const rowsByCot = new Map([...byCot.keys()].map((cot) => [cot, []]));
  const seen = new Set();
  for (const row of planRows) {
    const id = String(row.legacy_plan_hours_id ?? "").trim();
    if (!id || seen.has(id)) throw new Error(`idPlanHoras duplicado o vacío (${id || "(vacío)"})`);
    seen.add(id);
    const cot = String(row.legacy_cot ?? "").trim();
    if (!rowsByCot.has(cot)) throw new Error(`idPlanHoras ${id}: COT «${cot}» sin encargo en el alcance`);
    rowsByCot.get(cot).push(row);
  }
  // Origen D35 por fila (solo después de validar ids y COT, para que los errores sean los de este módulo)
  const d35 = buildD35({ engagements, planRows });
  const originByRow = new Map(d35.contributions.map((c) => [String(c.legacy_plan_hours_id), c.target_category_name]));
  const result = new Map();
  for (const [cot, engagement] of byCot) {
    // D2: las horas SQR se descuentan de las filas del Partner en orden explícito de idPlanHoras (no en el orden del archivo).
    const rows = rowsByCot.get(cot).slice().sort((a, b) => Number(a.legacy_plan_hours_id) - Number(b.legacy_plan_hours_id));
    let sqrLeft = unitsOf(engagement.legacy_sqr_hours || "0", `${cot} horasSQR`);
    const sqrTotal = sqrLeft; let partnerTotal = 0n;
    const cells = new Map(); const detail = [];
    for (const row of rows) {
      const planId = String(row.legacy_plan_hours_id).trim(); const where = `${cot} idPlanHoras ${planId}`;
      const hours = unitsOf(row.legacy_budget_hours, `${where} horas`);
      if (hours === 0n) continue; // C3: las filas de 0 h no generan celdas ni líneas
      const targets = bucketOf({ planId, categoryId: row.legacy_category_id, specialtyId: row.legacy_specialty_id, practice: "AUD" });
      let portions = [{ units: hours, sqr: false }];
      if (Number(row.legacy_category_id) === 1) {
        partnerTotal += hours;
        const take = sqrLeft < hours ? sqrLeft : hours; sqrLeft -= take;
        portions = [{ units: hours - take, sqr: false }, { units: take, sqr: true }].filter((p) => p.units > 0n);
      }
      const produced = [];
      for (const portion of portions) {
        const list = portion.sqr ? SPREAD.SQR.map(([activity, percent]) => ["SQR", activity, percent]) : targets;
        for (const piece of spread(portion.units, list, where)) produced.push(piece);
      }
      for (const piece of produced) {
        const key = `${piece.category}|${piece.activity}`; cells.set(key, (cells.get(key) ?? 0n) + piece.units);
      }
      detail.push({ planId, hours, origin: originByRow.get(planId), categories: [...new Set(produced.map((p) => p.category))] });
    }
    if (sqrLeft !== 0n) {
      throw new Error(`${cot}: horasSQR ${textOf(sqrTotal)} ${partnerTotal === 0n ? "sin filas de Partner con horas" : `mayores que las horas del Partner (${textOf(partnerTotal)})`}`);
    }
    const lines = new Map(); let total = 0n;
    for (const [key, units] of cells) {
      if (units % 100n !== 0n) throw new Error(`${cot}: celda ${key} con más de 2 decimales (${textOf(units)}); la matriz guarda 2`);
      const category = key.split("|")[0]; lines.set(category, (lines.get(category) ?? 0n) + units); total += units;
    }
    const sourceTotal = rows.reduce((sum, row) => sum + unitsOf(row.legacy_budget_hours, `${cot} horas`), 0n);
    if (sourceTotal !== total) throw new Error(`${cot}: las celdas suman ${textOf(total)} y el origen ${textOf(sourceTotal)}`);
    result.set(cot, { cot, rows: detail, cells, lines, total });
  }
  return result;
}

// Proyección D35 (estado esperado ANTES de la corrección): categoría → unidades, y "categoría|actividad" → unidades. Sirve para clasificar (clase a).
export function d35Projection({ engagements, planRows }) {
  const { cells } = buildD35({ engagements, planRows });
  const projection = new Map();
  for (const cell of cells) {
    const cot = String(cell.legacy_cot).trim(); const entry = projection.get(cot) ?? { cells: new Map(), lines: new Map() };
    const units = unitsOf(cell.budget_hours, `${cot} celda D35`);
    entry.cells.set(`${cell.target_category_name}|${cell.target_activity_code}`, units);
    entry.lines.set(cell.target_category_name, (entry.lines.get(cell.target_category_name) ?? 0n) + units);
    projection.set(cot, entry);
  }
  return projection;
}
