// Ajuste contractual de las 71 OT de Pelaez (plan_v2.md §4, §5 y §13): CONCILIADOR.
//
// Compara lo que hay en el destino (relectura de las 71 OT) con el esperado.csv aprobado y con la preimagen, y distingue tres cosas:
//   1. cumplido    lo esperado está en la base (columnas propias del lote y de los lotes ya aplicados),
//   2. sin explicar cualquier diferencia entre la preimagen y la base que NINGUNA fila del esperado explique (cambio no permitido dentro de una OT
//                  válida, cambio de timestamp sin DML autorizado, evento o nota de más, nota previa modificada),
//   3. fuera       cualquier cambio fuera de las 71 OT o en las tablas protegidas (huellas por tabla de la preimagen contra la relectura).
// Es función PURA sobre JSON (no abre la base); el aplicador y la consola le pasan las imágenes. Procesa TODAS las claves del diff: nunca una muestra.
import { createHash } from "node:crypto";
import { scaled } from "../../src/lib/paymentMath.mjs";
import { dateOnly } from "./ajuste-contractual-expected.mjs";

const blank = (v) => v === null || v === undefined || v === "";
const D6 = (v) => scaled(String(v), 6);
// Valor canónico para comparar (números por valor, fechas ISO, vacío = NULL).
export function canon(value, kind = "text") {
  if (blank(value)) return "";
  if (kind === "num") { const v = D6(value); const negative = v < 0n; const abs = negative ? -v : v; const fraction = String(abs % 1000000n).padStart(6, "0").replace(/0+$/, ""); return `${negative ? "-" : ""}${abs / 1000000n}${fraction ? `.${fraction}` : ""}`; }
  if (kind === "date") return dateOnly(value);
  return String(value);
}

// Campo del esperado.csv → ruta y tipo dentro de la imagen de la OT.
const INSTALLMENT_FIELDS = Object.freeze({
  porcentaje: ["percentage", "num"], importe: ["amount", "num"], moneda: ["currency", "text"],
  fecha_acordada_facturacion: ["agreedInvoice", "date"], fecha_acordada_pago: ["agreedPayment", "date"], tc_facturacion: ["invoiceRate", "num"], tc_pago: ["paymentRate", "num"],
  estado: ["status", "text"], fecha_facturacion: ["collectionInvoice", "date"], fecha_vencimiento_pago: ["collectionPayment", "date"], fecha_pago_real: ["paymentActual", "date"],
  fecha_vigente_facturacion: ["currentInvoice", "date"], fecha_vigente_pago: ["currentPayment", "date"],
});
// Todo lo que la imagen captura de una cuota y puede cambiar sin que el esperado lo diga (se compara contra la preimagen).
const INSTALLMENT_KEYS = Object.freeze(["id", "number", "type", "status", "currency", "percentage", "amount", "agreedInvoice", "agreedPayment", "currentInvoice", "currentPayment", "collectionInvoice", "collectionPayment", "paymentActual", "invoiceRate", "paymentRate", "invoiceRateDate", "paymentRateDate", "confirmation", "confirmedFor", "updatedAt"]);
// Cuota nueva (review codex 23/11): identidad y marcas que fija el disparador al insertar (no se pueden comparar con una preimagen que no existe).
const NEW_INSTALLMENT_EXEMPT = Object.freeze(new Set(["id", "number", "type", "updatedAt", "invoiceRateDate", "paymentRateDate"]));
// Valor que el INSERT deja en una columna que el esperado NO fija (leído en el ensayo local `ajc2`, 44 cuotas nuevas: confirmación «sin_gestionar», sin fecha confirmada, estado Pending, 0 eventos; el resto vacío).
const NEW_INSTALLMENT_DEFAULTS = Object.freeze({ confirmation: "sin_gestionar", status: "Pending", events: "0" });
const KIND = Object.freeze({ percentage: "num", amount: "num", invoiceRate: "num", paymentRate: "num", agreedInvoice: "date", agreedPayment: "date", currentInvoice: "date", currentPayment: "date", collectionInvoice: "date", collectionPayment: "date", paymentActual: "date", invoiceRateDate: "date", paymentRateDate: "date", confirmedFor: "date" });

// Aplana una imagen de OT a un Map<ruta, valor canónico>. Las rutas usan las claves naturales (cuota:N, categoría, tipo de gasto), nunca UUID de fila.
export function flattenOt(ot) {
  const map = new Map(); const set = (key, value, kind = "text") => map.set(key, canon(value, kind));
  const e = ot.engagement; set("engagement|id", e.id); set("engagement|code", e.code); set("engagement|managerId", e.managerId); set("engagement|managerShortName", e.managerShortName); set("engagement|partnerId", e.partnerId); set("engagement|status", e.status);
  const w = ot.workOrder; set("work_order|id", w.id); set("work_order|currency", w.currency); set("work_order|adjustment", w.adjustment, "num"); set("work_order|approval", w.approval); set("work_order|taxRate", w.taxRate, "num"); set("work_order|riskStatus", w.riskStatus); set("work_order|updatedAt", w.updatedAt);
  for (const l of ot.budgetLines) { const k = `budget_line|${l.practice}|${l.category}`; set(`${k}|id`, l.id); set(`${k}|hours`, l.hours, "num"); set(`${k}|rate`, l.rate, "num"); }
  for (const x of ot.expenses) { const k = `expense_budget|${x.type}`; set(`${k}|id`, x.id); set(`${k}|amount`, x.amount, "num"); }
  if (ot.plan) { set("plan|id", ot.plan.id); set("plan|days", ot.plan.days, "num"); set("plan|mode", ot.plan.mode); set("plan|rate", ot.plan.rate, "num"); }
  for (const i of ot.installments) {
    const k = `installment|${i.type}:${i.number}`;
    for (const key of INSTALLMENT_KEYS) set(`${k}|${key}`, i[key], KIND[key] ?? "text");
    set(`${k}|events`, String(i.events ?? 0));
  }
  // Eventos de cartera (P-14): identidad = tipo + alias del sujeto + alias del anterior (sin UUID ni fechas); se cuentan por clave.
  const events = new Map();
  for (const ev of ot.portfolioEvents ?? []) { const k = `portfolio_event|${ev.type}|${ev.subject ?? ""}|${ev.previous ?? ""}|count`; events.set(k, (events.get(k) ?? 0) + 1); }
  for (const [k, n] of events) set(k, String(n));
  // Notas: la identidad es cuota + texto (sin UUID); las antiguas no se pueden modificar ni borrar.
  const count = new Map();
  for (const n of ot.notes.filter((x) => !x.deletedAt)) { const cuota = ot.installments.find((i) => i.id === n.installmentId); const k = `note|${cuota ? `${cuota.type}:${cuota.number}` : "ot"}|${n.body}`; count.set(k, (count.get(k) ?? 0) + 1); set(`${k}|author`, `${n.authorStaffId ?? ""}/${n.authorRole ?? ""}`); }
  for (const [k, n] of count) set(`${k}|count`, String(n));
  return map;
}

// Expectativas ACUMULADAS de los lotes aplicados: Map<ruta, { value, row }> y rutas de baja.
export function expectationsFrom(expectedRows, appliedLots) {
  const applied = new Set(appliedLots.map(({ phase, lot }) => `${phase}-${lot}`));
  const byCot = new Map(); const ensure = (cot) => { if (!byCot.has(cot)) byCot.set(cot, { values: new Map(), deletes: new Set(), notes: new Map(), touched: new Set(), rescheduled: new Set(), transitions: new Map(), managerChanged: false, inserted: new Set(), portfolioEvents: new Set() }); return byCot.get(cot); };
  const phaseOrder = ["65", "70", "75", "80"];
  const rows = expectedRows.filter((r) => applied.has(`${r.fase}-${r.lote}`) && ["update", "insert", "delete", "igual"].includes(r.accion)).sort((a, b) => phaseOrder.indexOf(a.fase) - phaseOrder.indexOf(b.fase));
  for (const r of rows) {
    const x = ensure(r.cot); const cuota = r.clave.startsWith("cuota:") ? r.clave.split("|")[0].slice("cuota:".length) : null;
    const write = ["update", "insert", "delete"].includes(r.accion);
    if (r.entidad === "work_order") { const key = r.campo === "moneda" ? "work_order|currency" : r.campo === "ajuste" ? "work_order|adjustment" : null; if (key) { x.values.set(key, canon(r.despues, r.campo === "ajuste" ? "num" : "text")); if (write) x.touched.add("work_order"); } }
    else if (r.entidad === "engagement" && r.campo === "gerente") { x.values.set("engagement|managerShortName", canon(r.despues)); if (write) { x.managerChanged = true; x.touched.add("engagement"); x.portfolioEvents.add(`portfolio_event|manager_assigned|${canon(r.despues)}|${canon(r.antes)}|count`); } }
    else if (r.entidad === "budget_line") { const [p, ...c] = r.clave.slice("categoria:".length).split("|"); x.values.set(`budget_line|${p}|${c.join("|")}|rate`, canon(r.despues, "num")); if (write) x.touched.add(`budget_line|${p}|${c.join("|")}`); }
    else if (r.entidad === "expense_budget") { x.values.set(`expense_budget|${r.clave.slice("gasto:".length)}|amount`, canon(r.despues, "num")); if (write) x.touched.add(`expense_budget|${r.clave.slice("gasto:".length)}`); }
    else if (r.entidad === "plan") { const f = { dias_de_pago: ["days", "num"], modo_tc: ["mode", "text"], tc_referencia: ["rate", "num"] }[r.campo]; if (f) { x.values.set(`plan|${f[0]}`, canon(r.despues, f[1])); if (write) x.touched.add("plan"); } }
    else if (r.entidad === "installment" && cuota) {
      if (r.accion === "delete") { x.deletes.add(cuota); x.touched.add(`installment|fee:${cuota}`); continue; }
      const mapped = INSTALLMENT_FIELDS[r.campo]; if (!mapped) continue;
      x.values.set(`installment|fee:${cuota}|${mapped[0]}`, canon(r.despues, mapped[1]));
      if (write) x.touched.add(`installment|fee:${cuota}`);
      if (r.accion === "insert") x.inserted.add(cuota);
      if (r.campo === "estado" && write) x.transitions.set(cuota, r.despues);
    } else if (r.entidad === "reschedule" && cuota) {
      const mapped = INSTALLMENT_FIELDS[r.campo]; if (mapped) { x.values.set(`installment|fee:${cuota}|${mapped[0]}`, canon(r.despues, mapped[1])); x.touched.add(`installment|fee:${cuota}`); x.rescheduled.add(cuota); }
    } else if (r.entidad === "note" && r.accion === "insert") {
      const [c, kind] = r.clave.slice("cuota:".length).split("|"); x.notes.set(`${c}|${r.despues}`, { cuota: c, kind, text: r.despues });
    }
  }
  return byCot;
}

// Conciliación de una OT: devuelve { unmet: [...], unexplained: [...], ok }.
export function reconcileOt({ cot, before, after, expectations }) {
  const unmet = []; const unexplained = [];
  const b = flattenOt(before); const a = after ? flattenOt(after) : null;
  if (!a) return { cot, ok: false, unmet: [`${cot}: la OT no está en la relectura`], unexplained: [] };
  const x = expectations ?? { values: new Map(), deletes: new Set(), notes: new Map(), touched: new Set(), rescheduled: new Set(), transitions: new Map(), managerChanged: false, inserted: new Set(), portfolioEvents: new Set() };
  // 1. Lo esperado debe estar.
  for (const [key, value] of x.values) {
    const actual = a.get(key);
    if (actual === undefined) { unmet.push(`${cot}: falta ${key} (se esperaba «${value}»)`); continue; }
    if (actual !== value) unmet.push(`${cot}: ${key} = «${actual}» y se esperaba «${value}»`);
  }
  for (const cuota of x.deletes) if ([...a.keys()].some((k) => k.startsWith(`installment|fee:${cuota}|`))) unmet.push(`${cot}: la cuota ${cuota} debía darse de baja y sigue`);
  for (const [, note] of x.notes) {
    const k = `note|fee:${note.cuota}|${note.text}|count`; const n = Number(a.get(k) ?? 0);
    if (n !== 1) unmet.push(`${cot}: la nota «${note.text.slice(0, 40)}…» de la cuota ${note.cuota} aparece ${n} veces (debe ser 1)`);
  }
  // 1b. Evento de cartera del cambio de gerente (P-14): EXACTAMENTE una fila más de ese tipo, sujeto y anterior; ninguna otra.
  for (const key of x.portfolioEvents) { const delta = Number(a.get(key) ?? 0) - Number(b.get(key) ?? 0); if (delta !== 1) unmet.push(`${cot}: el cambio de gerente generó ${delta} evento(s) de cartera «${key.split("|").slice(1, 4).join(" · ")}» y se esperaba 1`); }
  // 2. Eventos esperados por cuota: +1 por Invoiced, +2 por Completed, +1 por reprogramación (cero duplicados).
  for (const cuota of new Set([...x.transitions.keys(), ...x.rescheduled])) {
    const beforeEvents = Number(b.get(`installment|fee:${cuota}|events`) ?? 0); const afterEvents = Number(a.get(`installment|fee:${cuota}|events`) ?? 0);
    const expected = (x.transitions.get(cuota) === "Completed" ? 2 : x.transitions.get(cuota) === "Invoiced" ? 1 : 0) + (x.rescheduled.has(cuota) ? 1 : 0);
    if (afterEvents - beforeEvents !== expected) unmet.push(`${cot}: la cuota ${cuota} sumó ${afterEvents - beforeEvents} eventos y se esperaban ${expected}`);
  }
  // 3. Nada más cambió: cada ruta que difiere entre la preimagen y la relectura debe estar explicada.
  const keys = new Set([...b.keys(), ...a.keys()]);
  const touchedRow = (key) => { const parts = key.split("|"); return x.touched.has(parts.slice(0, parts[0] === "budget_line" ? 3 : parts[0] === "installment" || parts[0] === "expense_budget" ? 2 : 1).join("|")); };
  for (const key of keys) {
    const before1 = b.get(key); const after1 = a.get(key);
    if (before1 === after1) continue;
    if (key.startsWith("portfolio_event|") && x.portfolioEvents.has(key) && Number(after1 ?? 0) - Number(before1 ?? 0) === 1) continue;   // el evento único de cartera del cambio de gerente
    if (x.values.has(key)) continue;                                    // explicada por una fila del esperado (ya verificada arriba)
    if (key.endsWith("|updatedAt") && touchedRow(key)) continue;       // el trigger de updated_at de una fila que el lote sí modificó
    if (key.endsWith("|events")) { const cuota = key.split("|")[1].split(":")[1]; if (x.transitions.has(cuota) || x.rescheduled.has(cuota)) continue; }
    if (key.startsWith("engagement|managerId") && x.managerChanged) continue;
    // Cuota nueva (INSERT del lote 70): no tiene preimagen, así que no hay con qué comparar. Review codex 23/11 (iteración 3): ya NO se exime toda la cuota. Solo se exime su identidad y lo que
    // fija el disparador (NEW_INSTALLMENT_EXEMPT); lo que el esperado modela se verificó arriba (x.values) y cualquier otra columna debe valer lo que el INSERT deja por defecto (NEW_INSTALLMENT_DEFAULTS).
    if (before1 === undefined && key.startsWith("installment|fee:") && x.inserted.has(key.split(":")[1].split("|")[0])) {
      const field = key.split("|")[2];
      if (NEW_INSTALLMENT_EXEMPT.has(field)) continue;
      const wanted = field in NEW_INSTALLMENT_DEFAULTS ? NEW_INSTALLMENT_DEFAULTS[field] : "";
      if (after1 === wanted) continue;
      unexplained.push(`${cot}: ${key}: la cuota nueva trae «${after1 ?? "(ausente)"}» y el INSERT debía dejar «${wanted === "" ? "(vacío)" : wanted}» sin una fila del esperado que lo explique`);
      continue;
    }
    if (key.startsWith("note|") && after1 !== undefined && before1 === undefined) { const [, c, text] = key.split("|"); if (key.endsWith("|count") || key.endsWith("|author")) { const cuota = c.split(":")[1]; if (x.notes.has(`${cuota}|${text}`)) { if (key.endsWith("|author") && after1 !== "/") unexplained.push(`${cot}: nota nueva con autor ${after1} (debe ser vacío)`); continue; } } }
    if (key.startsWith("installment|fee:") && after1 === undefined && x.deletes.has(key.split(":")[1].split("|")[0])) continue; // baja esperada
    unexplained.push(`${cot}: ${key}: antes «${before1 ?? "(ausente)"}» y ahora «${after1 ?? "(ausente)"}» sin una fila del esperado que lo explique`);
  }
  return { cot, ok: !unmet.length && !unexplained.length, unmet, unexplained };
}

// Tablas fuera de alcance: la huella de la preimagen debe ser idéntica a la de la relectura (todas las claves, ninguna muestra).
export function reconcileOutside(beforeFingerprints, afterFingerprints) {
  const problems = [];
  for (const key of new Set([...Object.keys(beforeFingerprints ?? {}), ...Object.keys(afterFingerprints ?? {})])) {
    if ((beforeFingerprints ?? {})[key] !== (afterFingerprints ?? {})[key]) problems.push(`fuera de alcance: ${key} cambió (antes ${(beforeFingerprints ?? {})[key] ?? "(ausente)"}, ahora ${(afterFingerprints ?? {})[key] ?? "(ausente)"})`);
  }
  return problems;
}

// Conciliación completa de un conjunto de lotes aplicados sobre las 71 OT.
export function reconcileAll({ beforeSnapshot, afterSnapshot, expectedRows, appliedLots }) {
  const expectations = expectationsFrom(expectedRows, appliedLots);
  const beforeByCot = new Map(beforeSnapshot.ots.map((o) => [o.cot, o])); const afterByCot = new Map(afterSnapshot.ots.map((o) => [o.cot, o]));
  const results = []; const problems = [];
  for (const [cot, before] of [...beforeByCot].sort(([a], [b]) => a.localeCompare(b))) {
    const result = reconcileOt({ cot, before, after: afterByCot.get(cot), expectations: expectations.get(cot) });
    results.push(result); problems.push(...result.unmet, ...result.unexplained);
  }
  for (const cot of afterByCot.keys()) if (!beforeByCot.has(cot)) problems.push(`${cot}: aparece en la relectura y no estaba en la preimagen`);
  const outside = reconcileOutside(beforeSnapshot.fingerprints, afterSnapshot.fingerprints);
  problems.push(...outside);
  const sha = createHash("sha256").update(JSON.stringify({ problems, count: results.length })).digest("hex");
  return { ok: problems.length === 0, problems, results, outside, sha256: sha, ots: results.length, appliedLots };
}

// ¿Quedó TODO exactamente como antes? (comprobación posterior a un ROLLBACK: nada pudo persistir).
export function sameAsBefore(beforeSnapshot, afterSnapshot) {
  return reconcileAll({ beforeSnapshot, afterSnapshot, expectedRows: [], appliedLots: [] });
}
