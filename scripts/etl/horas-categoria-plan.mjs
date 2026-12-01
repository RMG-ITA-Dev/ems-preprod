// Planificador del paso 95 (opción D). Lógica pura: recibe el estado actual de una OT (líneas y celdas leídas de la base) y el objetivo
// legacy_casillas_v1 (legacy-casillas-v1.mjs) y devuelve las acciones, las comprobaciones y la clase de la OT:
//   a = estado esperado antes de la corrección (proyección D35 + ajuste) → se aplica
//   b = ya corregida (idéntica al objetivo)                              → no-op
//   c = deriva (alguien cambió algo, o falta algo)                       → se detiene
// Opción D: toda línea actual que se queda sin horas se CONSERVA con 0 h y su misma tarifa; no se crean líneas para categorías que solo
// tienen horas ejecutadas; la única línea nueva es SQR, con la tarifa de la línea Socio de la OT. Las celdas de 0 h no se crean.
import { SCALE, textOf, unitsOf } from "./legacy-casillas-v1.mjs";

const RATE_SCALE = 4;
const sameMap = (left, right) => left.size === right.size && [...left].every(([key, value]) => right.get(key) === value);
const diffKeys = (left, right) => [...new Set([...left.keys(), ...right.keys()])].filter((key) => left.get(key) !== right.get(key));
const money = (hours, rate) => hours * rate; // escala 8 (4 + 4); se compara exacto, sin redondear

// current: { lines: [{ wo_line_id, category, hours, rate }], cells: [{ id, category, activity, hours }] } (decimales como texto)
// target: salida de buildCasillas para la OT; d35: salida de d35Projection para la OT.
export function planWorkOrder({ cot, current, target, d35 }) {
  const reasons = []; const errors = [];
  const fail = (message) => errors.push(message);

  // --- estado actual, con unicidad por categoría y por celda (no hay UNIQUE (wo_id, category_id) en wo_budget_lines)
  const lines = new Map(); const rates = new Map(); const lineId = new Map();
  for (const line of current.lines) {
    if (lines.has(line.category)) { reasons.push(`línea duplicada para ${line.category}`); continue; }
    lines.set(line.category, unitsOf(line.hours, `${cot} línea ${line.category}`));
    const rate = unitsOf(line.rate, `${cot} tarifa ${line.category}`, RATE_SCALE);
    if (rate <= 0n) fail(`tarifa ≤ 0 en la línea ${line.category}`);
    rates.set(line.category, rate); lineId.set(line.category, line.wo_line_id);
  }
  const cells = new Map(); const cellId = new Map();
  for (const cell of current.cells) {
    const key = `${cell.category}|${cell.activity}`;
    if (cells.has(key)) { reasons.push(`celda duplicada ${key}`); continue; }
    cells.set(key, unitsOf(cell.hours, `${cot} celda ${key}`)); cellId.set(key, cell.id);
  }

  // --- objetivo
  const targetCells = target.cells; const targetLinesWithHours = target.lines;
  const targetLines = new Map(targetLinesWithHours);
  // Opción D: las líneas que se quedan sin horas se conservan con 0 h. El conjunto de líneas esperado sale de la línea base CONGELADA (las categorías de la proyección D35) y no
  // del estado actual: si se tomara de las líneas vivas, una línea de 0 h borrada después de la corrección, o una línea de 0 h ajena añadida, pasarían por «ya aplicada».
  for (const category of d35 ? d35.lines.keys() : lines.keys()) if (!targetLines.has(category)) targetLines.set(category, 0n);

  // --- clase
  const isB = reasons.length === 0 && sameMap(lines, targetLines) && sameMap(cells, targetCells);
  const isA = reasons.length === 0 && d35 && sameMap(lines, d35.lines) && sameMap(cells, d35.cells);
  let klass = isB ? "b" : isA ? "a" : "c";
  if (klass === "c") {
    if (!d35) reasons.push("sin proyección D35 para comparar");
    else if (sameMap(cells, targetCells)) {
      // Las celdas ya son las corregidas: es un estado corregido con deriva en las líneas (p. ej. una línea de 0 h borrada); se explica contra el objetivo.
      for (const key of diffKeys(lines, targetLines)) reasons.push(`línea ${key}: ${lines.has(key) ? textOf(lines.get(key)) : "ausente"} h frente a ${targetLines.has(key) ? textOf(targetLines.get(key)) : "ausente"} h esperadas tras la corrección`);
    } else {
      for (const key of diffKeys(lines, d35.lines)) reasons.push(`línea ${key}: ${lines.has(key) ? textOf(lines.get(key)) : "ausente"} h frente a ${d35.lines.has(key) ? textOf(d35.lines.get(key)) : "ausente"} h esperadas`);
      for (const key of diffKeys(cells, d35.cells)) reasons.push(`celda ${key}: ${cells.has(key) ? textOf(cells.get(key)) : "ausente"} h frente a ${d35.cells.has(key) ? textOf(d35.cells.get(key)) : "ausente"} h esperadas`);
    }
  }

  // --- tarifas de destino (F1/F2/D7): salen siempre de las líneas actuales, sin promediar
  const destinationRate = new Map();
  const socioRate = rates.get("Socio");
  // D7: la línea SQR hereda SIEMPRE la tarifa de Socio. Si ya existe (estado corregido o con deriva) y su tarifa difiere, es deriva: sin esta comprobación una OT con la
  // SQR alterada a mano seguiría pasando por «ya aplicada» (clase b), porque el honorario antes y después usaría la misma tarifa equivocada.
  if (rates.has("SQR") && socioRate !== undefined && rates.get("SQR") !== socioRate) {
    fail(`la línea SQR existente tiene tarifa ${textOf(rates.get("SQR"), RATE_SCALE)} y debería heredar la de Socio (${textOf(socioRate, RATE_SCALE)}) (D7)`);
  }
  const originRates = new Map(); // categoría destino sin línea → tarifas de origen
  for (const row of target.rows) {
    const origin = row.origin;
    const originRate = rates.get(origin);
    if (originRate === undefined) { fail(`idPlanHoras ${row.planId}: sin línea de origen ${origin}`); continue; }
    for (const category of row.categories) {
      if (category === "SQR") {
        if (socioRate === undefined || socioRate <= 0n) { fail("SQR sin línea Socio con tarifa > 0 de la que heredar (D7)"); continue; }
        destinationRate.set("SQR", socioRate);
        if (originRate !== socioRate) fail(`idPlanHoras ${row.planId}: la horas SQR salen de ${origin} y su tarifa difiere de Socio`);
      } else if (rates.has(category)) {
        destinationRate.set(category, rates.get(category));
        if (originRate !== rates.get(category)) fail(`idPlanHoras ${row.planId}: ${origin} (${textOf(originRate, RATE_SCALE)}) → ${category} (${textOf(rates.get(category), RATE_SCALE)}) mezcla tarifas distintas (F2)`);
      } else {
        const set = originRates.get(category) ?? new Set(); set.add(originRate); originRates.set(category, set);
      }
    }
  }
  for (const [category, set] of originRates) {
    if (set.size > 1) fail(`${category} sin línea actual y sus orígenes tienen tarifas distintas (F2)`);
    else destinationRate.set(category, [...set][0]);
  }

  // --- acciones sobre las líneas
  const lineActions = [];
  for (const [category, hours] of targetLines) {
    const before = lines.get(category); const rate = lines.has(category) ? rates.get(category) : destinationRate.get(category);
    if (rate === undefined) { fail(`${category}: sin tarifa de destino`); continue; }
    if (before === undefined) lineActions.push({ action: "insert", category, from: null, to: hours, rate, rateFrom: category === "SQR" ? "Socio" : "origen" });
    else if (before === hours) lineActions.push({ action: "keep", category, wo_line_id: lineId.get(category), from: before, to: hours, rate });
    else lineActions.push({ action: hours === 0n ? "zero" : "update", category, wo_line_id: lineId.get(category), from: before, to: hours, rate });
  }

  // --- acciones sobre las celdas (por diferencia)
  const cellActions = [];
  for (const key of new Set([...cells.keys(), ...targetCells.keys()])) {
    const [category, activity] = key.split("|"); const before = cells.get(key); const after = targetCells.get(key);
    if (before === undefined) cellActions.push({ action: "insert", category, activity, from: null, to: after });
    else if (after === undefined) cellActions.push({ action: "delete", category, activity, id: cellId.get(key), from: before, to: null });
    else if (before !== after) cellActions.push({ action: "update", category, activity, id: cellId.get(key), from: before, to: after });
    else cellActions.push({ action: "keep", category, activity, id: cellId.get(key), from: before, to: after });
  }

  // --- honorario estándar (F3) e invariantes (G1)
  let feeBefore = 0n; let feeAfter = 0n; let hoursBefore = 0n; let hoursAfter = 0n; let cellsAfter = 0n;
  for (const [category, hours] of lines) { feeBefore += money(hours, rates.get(category) ?? 0n); hoursBefore += hours; }
  for (const action of lineActions) { feeAfter += money(action.to, action.rate); hoursAfter += action.to; }
  for (const units of targetCells.values()) cellsAfter += units;
  if (klass !== "c") {
    if (feeBefore !== feeAfter) fail(`el honorario estándar cambia: ${textOf(feeBefore, 2 * RATE_SCALE)} → ${textOf(feeAfter, 2 * RATE_SCALE)}`);
    if (hoursBefore !== hoursAfter) fail(`las horas cambian: ${textOf(hoursBefore)} → ${textOf(hoursAfter)}`);
    if (cellsAfter !== hoursAfter) fail(`Σ celdas ${textOf(cellsAfter)} ≠ Σ líneas ${textOf(hoursAfter)}`);
  }

  const counts = {
    linesWithHours: lineActions.filter((a) => a.to > 0n).length,
    zeroLines: lineActions.filter((a) => a.to === 0n).length,
    lines: lineActions.length,
    cells: targetCells.size,
    lineUpdates: lineActions.filter((a) => a.action === "update" || a.action === "zero").length,
    lineInserts: lineActions.filter((a) => a.action === "insert").length,
    cellUpdates: cellActions.filter((a) => a.action === "update").length,
    cellDeletes: cellActions.filter((a) => a.action === "delete").length,
    cellInserts: cellActions.filter((a) => a.action === "insert").length,
  };
  return { cot, class: errors.length ? "c" : klass, reasons: [...reasons, ...errors], lineActions, cellActions, fee: { before: feeBefore, after: feeAfter }, hours: { before: hoursBefore, after: hoursAfter }, counts };
}

// Regla «todas a o todas b» (una sola transacción global): una mezcla solo puede venir de una intervención externa y se detiene.
export function planAll({ manifestCots, currentByCot, targetByCot, d35ByCot }) {
  const plans = [];
  for (const cot of manifestCots) {
    const target = targetByCot.get(cot); const current = currentByCot.get(cot);
    if (!target) { plans.push({ cot, class: "c", reasons: ["COT del manifiesto sin objetivo"], lineActions: [], cellActions: [], counts: {} }); continue; }
    if (!current) { plans.push({ cot, class: "c", reasons: ["COT del manifiesto sin OT en la base"], lineActions: [], cellActions: [], counts: {} }); continue; }
    plans.push(planWorkOrder({ cot, current, target, d35: d35ByCot.get(cot) }));
  }
  const tally = { a: 0, b: 0, c: 0 };
  for (const plan of plans) tally[plan.class] += 1;
  let verdict;
  if (tally.c > 0) verdict = "deriva";
  else if (tally.a === plans.length) verdict = "aplicar";
  else if (tally.b === plans.length) verdict = "ya-aplicado";
  else verdict = "mezcla";
  return { verdict, tally, plans };
}

export { SCALE };
