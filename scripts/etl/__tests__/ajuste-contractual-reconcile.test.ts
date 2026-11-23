// T6 (plan_v2.md §9): conciliador del ajuste contractual.
// Detecta un cambio fuera de las 71 OT, un cambio no permitido dentro de una OT válida, un evento duplicado, una nota previa modificada, un aviso
// sustituido con el mismo conteo y una diferencia oculta fuera de la muestra de L9; y distingue ANTES, DESPUÉS y estado INCIERTO.
// «Después» se simula aplicando el esperado de la fixture sintética sobre su preimagen; los casos negativos lo alteran.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseExpectedCsv } from "../ajuste-contractual-expected.mjs";
import { SET_NAMES } from "../fase3-fingerprint.mjs";
import { explainFingerprintDiff } from "../ajuste-contractual.mjs";
import { loadJournal, opReconcile, saveJournal } from "../ajuste-contractual-ops.mjs";
import { canon, expectationsFrom, flattenOt, reconcileAll, reconcileOt, reconcileOutside, sameAsBefore } from "../ajuste-contractual-reconcile.mjs";
import { SNAPSHOT, buildFixture } from "./fixtures/ajuste-contractual-fixture.mjs";

type Snap = { ots: Array<Record<string, any>>; fingerprints: Record<string, string> };
const fixture = buildFixture();
const expectedRows = parseExpectedCsv(fixture.csvFull);
const FP = { notifications: "n1", notification_emails: "e1", time_entries: "t1", engagements_fuera: "x1" };
const before = (): Snap => ({ ...JSON.parse(JSON.stringify(SNAPSHOT)), fingerprints: { ...FP } });
// Lotes por nivel (E-19): la fixture trae una OT de nivel 3 (B3: la 007) y cinco de nivel 4 (B4). ALL = todas las fases con B3 y B4; FIRST65 = solo la fase 65; B4_65 = el lote 65-B4.
const ALL = ["65", "70", "75", "80"].flatMap((phase) => ["B3", "B4"].map((lot) => ({ phase, lot })));
const FIRST65 = ALL.filter((l) => l.phase === "65");
const B4_65 = [{ phase: "65", lot: "B4" }];
const number = (clave: string) => Number(clave.split(":")[1].split("|")[0]);

// Aplica a una copia de la preimagen lo que dice el esperado de los lotes indicados (lo que haría la base).
function simulate(snapshot: Snap, lots = ALL, onlyCots: string[] | null = null): Snap {
  const out = JSON.parse(JSON.stringify(snapshot)) as Snap; let counter = 0;
  const wanted = new Set(lots.map((l) => `${l.phase}-${l.lot}`));
  for (const r of expectedRows.filter((x) => wanted.has(`${x.fase}-${x.lote}`) && ["update", "insert", "delete"].includes(x.accion))) {
    if (onlyCots && !onlyCots.includes(r.cot)) continue;
    const ot = out.ots.find((o) => o.cot === r.cot)!; const key = r.clave;
    const inst = (n: number) => ot.installments.find((i: any) => i.number === n && i.type === "fee");
    const touch = (row: any) => { row.updatedAt = "2026-11-21T00:00:00+00:00"; };
    if (r.entidad === "engagement") { ot.engagement.managerShortName = r.despues; ot.engagement.managerId = `new-${r.despues}`; ot.portfolioEvents = [...(ot.portfolioEvents ?? []), { type: "manager_assigned", subject: r.despues, previous: r.antes }]; }
    else if (r.entidad === "work_order") { if (r.campo === "moneda") ot.workOrder.currency = r.despues; if (r.campo === "ajuste") ot.workOrder.adjustment = r.despues; touch(ot.workOrder); }
    else if (r.entidad === "budget_line") ot.budgetLines.find((l: any) => `categoria:${l.practice}|${l.category}` === key).rate = r.despues;
    else if (r.entidad === "expense_budget") ot.expenses.find((x: any) => `gasto:${x.type}` === key).amount = r.despues;
    else if (r.entidad === "plan") { const f = { dias_de_pago: "days", modo_tc: "mode", tc_referencia: "rate" }[r.campo as string]!; ot.plan[f] = f === "days" ? Number(r.despues) : r.despues; }
    else if (r.entidad === "installment") {
      const n = number(key);
      if (r.accion === "delete") { ot.installments = ot.installments.filter((i: any) => i.number !== n); continue; }
      if (r.accion === "insert" && !inst(n)) ot.installments.push({ id: `new-${r.cot}-${n}`, number: n, type: "fee", status: "Pending", events: 0, currentInvoice: null, currentPayment: null, collectionInvoice: null, collectionPayment: null, paymentActual: null, invoiceRateDate: null, paymentRateDate: null, confirmation: "sin_gestionar", confirmedFor: null, updatedAt: "2026-11-21T00:00:00+00:00" });
      const row = inst(n); touch(row);
      const map: Record<string, string> = { porcentaje: "percentage", importe: "amount", moneda: "currency", fecha_acordada_facturacion: "agreedInvoice", fecha_acordada_pago: "agreedPayment", tc_facturacion: "invoiceRate", tc_pago: "paymentRate", estado: "status", fecha_facturacion: "collectionInvoice", fecha_vencimiento_pago: "collectionPayment", fecha_pago_real: "paymentActual" };
      if (map[r.campo]) row[map[r.campo]] = r.despues === "" ? null : r.despues;
      if (r.campo === "estado") row.events += r.despues === "Completed" ? 2 : 1;
    } else if (r.entidad === "reschedule") {
      const row = inst(number(key)); touch(row);
      if (r.campo === "fecha_vigente_facturacion") { row.currentInvoice = r.despues; row.events += 1; }
      if (r.campo === "fecha_vigente_pago") row.currentPayment = r.despues;
    } else if (r.entidad === "note") ot.notes.push({ id: `note-${counter++}`, installmentId: inst(number(key))?.id ?? null, body: r.despues, authorStaffId: null, authorRole: null, deletedAt: null });
  }
  return out;
}

describe("T6 · el estado esperado concilia y distingue lotes aplicados", () => {
  it("con los cuatro lotes aplicados, las seis OT concilian sin diferencias sin explicar", () => {
    const result = reconcileAll({ beforeSnapshot: before(), afterSnapshot: simulate(before()), expectedRows, appliedLots: ALL });
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.ots).toBe(6);
  });
  it("con solo la fase 65 aplicada, concilia ese lote; si se exigen también los demás, lo que falta aparece como no cumplido (ANTES vs DESPUÉS)", () => {
    const onlyFirst = simulate(before(), FIRST65);
    expect(reconcileAll({ beforeSnapshot: before(), afterSnapshot: onlyFirst, expectedRows, appliedLots: FIRST65 }).ok).toBe(true);
    const demanding = reconcileAll({ beforeSnapshot: before(), afterSnapshot: onlyFirst, expectedRows, appliedLots: ALL });
    expect(demanding.ok).toBe(false);
    expect(demanding.problems.some((p: string) => /se esperaba/.test(p))).toBe(true);
  });
  it("sin lotes aplicados, la base debe ser idéntica a la preimagen (comprobación posterior a un ROLLBACK)", () => {
    expect(sameAsBefore(before(), before()).ok).toBe(true);
    const changed = before(); changed.ots[2].workOrder.adjustment = "1.00";
    expect(sameAsBefore(before(), changed)).toMatchObject({ ok: false });
  });
  it("las expectativas se acumulan por fase y la última fase manda sobre una columna que dos fases tocan (TC de la cuota)", () => {
    const x = expectationsFrom(expectedRows, ALL).get("2026.11.154")!;
    expect(x.values.get("installment|fee:1|status")).toBe("Completed");
    expect(x.values.get("installment|fee:1|invoiceRate")).toBe(canon("10", "num"));
    expect(x.transitions.get("1")).toBe("Completed");
  });
});

describe("T6 · cambios que NO están permitidos", () => {
  const result = (mutate: (after: Snap) => void, lots = ALL) => { const after = simulate(before(), lots); mutate(after); return reconcileAll({ beforeSnapshot: before(), afterSnapshot: after, expectedRows, appliedLots: lots }); };

  it("cambio FUERA de las 71 OT: una tabla protegida cambió de huella", () => {
    const r = result((a) => { a.fingerprints.time_entries = "t2"; });
    expect(r.ok).toBe(false);
    expect(r.problems).toContain("fuera de alcance: time_entries cambió (antes t1, ahora t2)");
  });
  it("cambio fuera de alcance en una huella que no existía antes también se detecta", () => {
    expect(reconcileOutside({ a: "1" }, { a: "1", b: "2" })).toEqual(["fuera de alcance: b cambió (antes (ausente), ahora 2)"]);
  });
  it("cambio NO permitido DENTRO de una OT válida: socio del encargo, estado de riesgo, horas del presupuesto, impuesto", () => {
    expect(result((a) => { a.ots[0].engagement.partnerId = "otro-socio"; }).problems.join("\n")).toMatch(/engagement\|partnerId.*sin una fila del esperado/);
    expect(result((a) => { a.ots[1].workOrder.riskStatus = "Pending"; }).problems.join("\n")).toMatch(/work_order\|riskStatus/);
    expect(result((a) => { a.ots[3].budgetLines[0].hours = "999.00"; }).problems.join("\n")).toMatch(/budget_line\|9\|FIX AJUSTE Senior\|hours/);
    expect(result((a) => { a.ots[0].workOrder.taxRate = "0.13"; }).problems.join("\n")).toMatch(/work_order\|taxRate/);
  });
  it("un campo que el esperado marca «igual» tampoco puede cambiar, y una columna del lote no puede quedar distinta de lo esperado", () => {
    const r = result((a) => { a.ots.find((o) => o.cot === "2026.21.098")!.workOrder.adjustment = "18401.00"; });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/work_order\|adjustment = «18401» y se esperaba «18400»/);
  });
  it("cambio de timestamp SIN DML autorizado (fila no tocada por el lote) se señala; en una fila que el lote sí tocó es lo esperado", () => {
    const untouched = result((a) => { a.ots.find((o) => o.cot === "2027.11.007")!.engagement.status = "active"; a.ots.find((o) => o.cot === "2026.21.098")!.engagement.code = "X"; });
    expect(untouched.problems.join("\n")).toMatch(/engagement\|code/);
    const stamp = result((a) => { a.ots.find((o) => o.cot === "2026.11.162")!.budgetLines[0].id = "otro"; });
    expect(stamp.problems.join("\n")).toMatch(/budget_line\|.*\|id/);
    const reschedule = simulate(before()); // updatedAt de las filas tocadas cambia y NO es un problema
    expect(reconcileAll({ beforeSnapshot: before(), afterSnapshot: reschedule, expectedRows, appliedLots: ALL }).problems).toEqual([]);
    const forged = result((a) => { a.ots.find((o) => o.cot === "2026.11.162")!.plan.id = "fake"; });
    expect(forged.problems.join("\n")).toMatch(/plan\|id/);
  });
  it("EVENTO duplicado: una cuota con un evento de más que los de sus transiciones", () => {
    const r = result((a) => { const inst = a.ots.find((o) => o.cot === "2026.11.154")!.installments.find((i: any) => i.number === 1); inst.events += 1; });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/la cuota 1 sumó 3 eventos y se esperaban 2/);
  });
  it("un evento de más en una cuota sin transición ni reprogramación también es una diferencia sin explicar", () => {
    const r = result((a) => { a.ots.find((o) => o.cot === "2027.11.007")!.installments[0].events += 1; });
    expect(r.problems.join("\n")).toMatch(/installment\|fee:1\|events/);
  });
  it("NOTA previa modificada: el texto cambia y la identidad antigua desaparece", () => {
    const withNote = before(); withNote.ots.find((o) => o.cot === "2027.11.007")!.notes.push({ id: "n-old", installmentId: null, body: "texto histórico del legacy", authorStaffId: null, authorRole: null, deletedAt: null });
    const after = simulate(withNote); after.ots.find((o) => o.cot === "2027.11.007")!.notes[0].body = "texto histórico MODIFICADO";
    const r = reconcileAll({ beforeSnapshot: withNote, afterSnapshot: after, expectedRows, appliedLots: ALL });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/texto histórico del legacy/);
  });
  it("NOTA borrada (soft delete) o duplicada: se exige exactamente una", () => {
    const duplicated = result((a) => { const ot = a.ots.find((o) => o.cot === "2026.21.098")!; ot.notes.push({ ...ot.notes[0], id: "dup" }); });
    expect(duplicated.problems.join("\n")).toMatch(/aparece 2 veces \(debe ser 1\)/);
    const deleted = result((a) => { const ot = a.ots.find((o) => o.cot === "2026.21.098")!; ot.notes[0].deletedAt = "2026-11-21"; });
    expect(deleted.problems.join("\n")).toMatch(/aparece 0 veces/);
    const author = result((a) => { const ot = a.ots.find((o) => o.cot === "2026.21.098")!; ot.notes[0].authorStaffId = "alguien"; });
    expect(author.problems.join("\n")).toMatch(/nota nueva con autor/);
  });
  it("una cuota que debía darse de baja y sigue, o una cuota nueva que no debía existir", () => {
    const stays = result((a) => { const ot = a.ots.find((o) => o.cot === "2026.21.089")!; ot.installments.push({ ...before().ots.find((o) => o.cot === "2026.21.089")!.installments[2] }); });
    expect(stays.problems.join("\n")).toMatch(/la cuota 3 debía darse de baja y sigue/);
    const extra = result((a) => { const ot = a.ots.find((o) => o.cot === "2027.11.007")!; ot.installments.push({ ...ot.installments[0], id: "x", number: 9 }); });
    expect(extra.ok).toBe(false);
  });
  it("review codex (iteración 3): en una cuota NUEVA solo se exime la identidad y lo que fija el disparador; una columna no modelada alterada se señala", () => {
    const base = simulate(before());
    const withNew = base.ots.map((o) => ({ cot: o.cot, n: o.installments.filter((i: any) => String(i.id).startsWith("new-")).map((i: any) => i.number) })).find((x) => x.n.length > 0)!;
    expect(withNew, "la fixture debe traer al menos una cuota insertada").toBeTruthy();
    const check = (mutate: (row: any) => void) => {
      const after = JSON.parse(JSON.stringify(base)) as Snap; const row = after.ots.find((o) => o.cot === withNew.cot)!.installments.find((i: any) => i.number === withNew.n[0]); mutate(row);
      return reconcileAll({ beforeSnapshot: before(), afterSnapshot: after, expectedRows, appliedLots: ALL });
    };
    expect(check(() => {}).problems).toEqual([]);                                                                                            // lo que deja el INSERT pasa
    expect(check((r) => { r.updatedAt = "2026-11-22T10:00:00+00:00"; r.invoiceRateDate = "2026-11-20"; r.paymentRateDate = "2026-11-20"; }).problems).toEqual([]);   // marcas del disparador
    for (const [field, value] of [["confirmation", "confirmada"], ["confirmedFor", "2026-12-01"], ["currentPayment", "2026-12-31"], ["paymentActual", "2026-12-31"], ["collectionPayment", "2026-12-31"]] as const) {
      const r = check((row) => { row[field] = value; });
      expect(r.ok, field).toBe(false);
      expect(r.problems.join("\n"), field).toMatch(new RegExp(`installment\\|fee:${withNew.n[0]}\\|${field}.*la cuota nueva trae «${value}»`));
    }
    expect(check((row) => { row.events += 1; }).ok).toBe(false);                                                                             // un evento de más en la cuota nueva
  });
  it("una OT ausente en la relectura o una OT nueva en ella", () => {
    const missing = simulate(before()); missing.ots.pop();
    expect(reconcileAll({ beforeSnapshot: before(), afterSnapshot: missing, expectedRows, appliedLots: ALL }).problems.join("\n")).toMatch(/no está en la relectura/);
    const added = simulate(before()); added.ots.push({ ...before().ots[0], cot: "2099.99.999" });
    expect(reconcileAll({ beforeSnapshot: before(), afterSnapshot: added, expectedRows, appliedLots: ALL }).problems.join("\n")).toMatch(/2099\.99\.999: aparece en la relectura/);
  });
  it("aplanar una OT no usa UUID de fila para las claves de negocio (cuotas por número, notas por texto)", () => {
    const keys = [...flattenOt(before().ots[0]).keys()];
    expect(keys).toContain("installment|fee:1|status");
    expect(keys.some((k) => k.startsWith("budget_line|9|FIX AJUSTE Senior"))).toBe(true);
  });
  it("reconcileOt informa una OT sin relectura", () => {
    expect(reconcileOt({ cot: "x", before: before().ots[0], after: null, expectations: undefined })).toMatchObject({ ok: false });
  });
});

describe("T6 · AVISO sustituido con el mismo conteo y diferencia OCULTA fuera de la muestra de L9", () => {
  it("la huella de avisos se compara por contenido: mismo número de filas, otro contenido = diferencia", () => {
    const r = reconcileAll({ beforeSnapshot: before(), afterSnapshot: { ...simulate(before()), fingerprints: { ...FP, notifications: "n1-con-un-aviso-sustituido" } }, expectedRows, appliedLots: ALL });
    expect(r.problems).toEqual(["fuera de alcance: notifications cambió (antes n1, ahora n1-con-un-aviso-sustituido)"]);
  });

  const cots = ["2026.11.154", "2027.11.007"];
  const fingerprint = (changes: Record<string, string> = {}, extraKeys = 0) => {
    const sets: Record<string, { count: number; sha256: string; keys: Record<string, string> }> = {};
    for (const name of SET_NAMES) { const keys: Record<string, string> = {}; for (let i = 0; i < 30 + extraKeys; i += 1) keys[`k${String(i).padStart(3, "0")}`] = "h"; if (name === "engagements") for (const c of cots) keys[c] = changes[c] ?? "h"; sets[name] = { count: Object.keys(keys).length, sha256: JSON.stringify(Object.entries(keys)), keys }; }
    return { version: 2, environment: "local", projectRef: "local", installationId: "x", source: { snapshot: "s", origin: "o", contract: "D41", financialContract: "c", manifestSha256: "m" }, sets };
  };
  it("L9: solo pueden cambiar las claves de las 71 OT en «engagements»; el resto debe ser idéntico", () => {
    const ok = explainFingerprintDiff(fingerprint(), fingerprint({ "2026.11.154": "cambia" }), cots);
    expect(ok).toMatchObject({ ok: true, problems: [] });
  });
  it("una diferencia fuera de las OT declaradas se detecta aunque el reporte de muestra la trunque (se procesan TODAS las claves)", () => {
    const a = fingerprint(); const b = fingerprint();
    for (let i = 0; i < 40; i += 1) b.sets.engagements.keys[`k${String(i).padStart(3, "0")}`] = i === 39 ? "oculta" : "h"; // cambian 40 claves; la 40.ª es una OT ajena
    b.sets.engagements.sha256 = "otro";
    const r = explainFingerprintDiff(a as never, b as never, cots);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => p.includes("k039"))).toBe(true);
  });
  it("un conjunto distinto de «engagements» (por ejemplo, horas o clientes) no está declarado", () => {
    const b = fingerprint(); b.sets.clients.sha256 = "otro"; b.sets.clients.keys.k000 = "x";
    expect(explainFingerprintDiff(fingerprint() as never, b as never, cots)).toMatchObject({ ok: false, problems: ["el conjunto clients cambió y no está declarado"] });
  });
  it("huellas de otro snapshot son incompatibles (no se comparan ni se omiten)", () => {
    const b = fingerprint(); b.source.snapshot = "otro";
    expect(() => explainFingerprintDiff(fingerprint() as never, b as never, cots)).toThrow(/snapshots distintos/);
  });
});

describe("T6 · estado INCIERTO tras un COMMIT con respuesta perdida: ANTES, DESPUÉS o MEZCLA", () => {
  let dir: string; let journal: ReturnType<typeof loadJournal>;
  const lotCots = SNAPSHOT.ots.map((o) => o.cot);
  const setup = () => {
    mkdirSync(path.join(dir, "65-B4"), { recursive: true });
    writeFileSync(path.join(dir, "antes.json"), JSON.stringify(before()));
    writeFileSync(path.join(dir, "esperado_completo.csv"), fixture.csvFull);
    writeFileSync(path.join(dir, "65-B4", "pre.json"), JSON.stringify(before()));
    journal.lots["65-B4"] = { steps: { aprobado: { at: "x" }, sql_generado: { at: "x" }, rollback_conciliado: { at: "x" } }, sql: { sha256: "s" }, commitIntent: { at: "x", sqlSha256: "s" }, commitUncertain: { at: "x", reason: "conexión perdida" } };
    for (const earlier of ["65-A"]) journal.lots[earlier] = { empty: true, steps: {} };
    saveJournal(dir, journal);
  };
  const dbReturning = (snapshot: Snap) => ({ readSnapshot: async () => snapshot });
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "ajuste-t6-")); journal = loadJournal(dir, { create: { environment: "local", installationId: "ajuste-local-t6", projectRef: "local", codeRevision: "t6", manifestSha256: "m" } }); setup(); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("sin --resolve, un COMMIT sin resolver detiene la conciliación", async () => {
    await expect(opReconcile({ db: dbReturning(simulate(before(), B4_65)) as never, stateDir: dir, journal, lot: "65-B4", pkg: null })).rejects.toMatchObject({ code: "RECONCILIACION_REQUERIDA" });
  });
  it("DESPUÉS: todo lo esperado está → se reconstruye el commit (instalación, SHA, postimagen y efectos coinciden)", async () => {
    const result = await opReconcile({ db: dbReturning(simulate(before(), B4_65)) as never, stateDir: dir, journal, lot: "65-B4", pkg: null, resolve: true });
    expect(result.ok).toBe(true);
    expect(journal.lots["65-B4"].steps.commit).toMatchObject({ reconstructed: true });
    expect(journal.lots["65-B4"].commitIntent).toBeUndefined();
    expect(JSON.parse(readFileSync(path.join(dir, "65-B4", "commit.json"), "utf8"))).toMatchObject({ reconstructed: true });
  });
  it("ANTES: la preimagen sigue íntegra → no se aplicó nada; se repite el ensayo", async () => {
    const result = await opReconcile({ db: dbReturning(before()) as never, stateDir: dir, journal, lot: "65-B4", pkg: null, resolve: true });
    expect(result).toMatchObject({ ok: false, resolved: "nada_aplicado" });
    expect(journal.lots["65-B4"].commitIntent).toBeUndefined();
    expect(journal.lots["65-B4"].steps.rollback_conciliado).toBeUndefined();
  });
  it("MEZCLA: solo algunas OT quedaron aplicadas → bloquea la corrida (reset)", async () => {
    const mixed = simulate(before(), B4_65, [lotCots[0], lotCots[1]]);
    await expect(opReconcile({ db: dbReturning(mixed) as never, stateDir: dir, journal, lot: "65-B4", pkg: null, resolve: true })).rejects.toThrow(/MEZCLADO/);
    expect(journal.lots["65-B4"].commitMixed).toBe(true);
    expect(journal.lots["65-B4"].steps.commit).toBeUndefined();
  });
});

describe("T6 · P-14: el evento de cartera del cambio de gerente de la 098 se espera, y solo ese", () => {
  const ots098 = (after: Snap) => after.ots.find((o) => o.cot === "2026.21.098")!;
  const apply65 = () => simulate(before(), B4_65);
  const run = (after: Snap) => reconcileAll({ beforeSnapshot: before(), afterSnapshot: after, expectedRows, appliedLots: B4_65 });
  it("con el lote 65-B4 aplicado, la 098 tiene EXACTAMENTE un evento manager_assigned (del gerente anterior al nuevo) y concilia", () => {
    const after = apply65();
    expect(ots098(after).portfolioEvents).toHaveLength(1);
    expect(run(after).problems).toEqual([]);
    const keys = [...flattenOt(after.ots.find((o) => o.cot === "2026.21.098")!).keys()].filter((k) => k.startsWith("portfolio_event|"));
    expect(keys).toEqual(["portfolio_event|manager_assigned|cmunoz|ajfix_m1|count"]);   // sin UUID ni fechas: tipo, alias del sujeto y alias del anterior
  });
  it("si el evento falta, el cambio de gerente no concilia", () => {
    const after = apply65(); ots098(after).portfolioEvents = [];
    expect(run(after).problems.join("\n")).toMatch(/el cambio de gerente generó 0 evento\(s\) de cartera «manager_assigned · cmunoz · ajfix_m1» y se esperaba 1/);
  });
  it("un segundo evento igual, o uno distinto en la misma OT, es una diferencia: ni el esperado ni uno inesperado pasan inadvertidos", () => {
    const twice = apply65(); ots098(twice).portfolioEvents.push({ ...ots098(twice).portfolioEvents[0] });
    expect(run(twice).problems.join("\n")).toMatch(/generó 2 evento\(s\)/);
    const other = apply65(); ots098(other).portfolioEvents.push({ type: "partner_assigned", subject: "x", previous: null });
    expect(run(other).problems.join("\n")).toMatch(/portfolio_event\|partner_assigned\|x\|\|count: antes «\(ausente\)» y ahora «1» sin una fila del esperado/);
  });
  it("un evento de cartera en una OT cuyo gerente NO cambia es una diferencia sin explicar", () => {
    const after = apply65(); after.ots.find((o) => o.cot === "2026.11.154")!.portfolioEvents = [{ type: "manager_assigned", subject: "a", previous: "b" }];
    expect(run(after).problems.join("\n")).toMatch(/2026\.11\.154: portfolio_event\|manager_assigned\|a\|b\|count/);
  });
  it("sin el lote aplicado, un evento de cartera nuevo tampoco se acepta (ensayo con ROLLBACK)", () => {
    const after = before(); ots098(after).portfolioEvents = [{ type: "manager_assigned", subject: "cmunoz", previous: "ajfix_m1" }];
    expect(sameAsBefore(before(), after).ok).toBe(false);
  });
  it("el evento de cartera de OTRO encargo (fuera de las 71) cambia la huella portfolio_events_fuera y se detecta", () => {
    expect(reconcileOutside({ portfolio_events_fuera: "p1" }, { portfolio_events_fuera: "p2" })).toEqual(["fuera de alcance: portfolio_events_fuera cambió (antes p1, ahora p2)"]);
  });
});

describe("E-21 · L9 estricto del paso 60: ningún cambio permitido (ni siquiera en las 71 OT)", () => {
  const cots = ["2026.11.154", "2027.11.007"];
  const fingerprint = (changes: Record<string, string> = {}) => {
    const sets: Record<string, { count: number; sha256: string; keys: Record<string, string> }> = {};
    for (const name of SET_NAMES) { const keys: Record<string, string> = {}; for (let i = 0; i < 5; i += 1) keys[`k${i}`] = "h"; if (name === "engagements") for (const c of cots) keys[c] = changes[c] ?? "h"; sets[name] = { count: Object.keys(keys).length, sha256: JSON.stringify(Object.entries(keys)), keys }; }
    return { version: 2, environment: "local", projectRef: "local", installationId: "x", source: { snapshot: "s", origin: "o", contract: "D41", financialContract: "c", manifestSha256: "m" }, sets };
  };
  it("con las huellas idénticas pasa; si cambia una de las 71 OT, el modo declarado la acepta y el estricto NO", () => {
    expect(explainFingerprintDiff(fingerprint() as never, fingerprint() as never, [])).toMatchObject({ ok: true, problems: [] });
    const changed = fingerprint({ "2026.11.154": "cambia" });
    expect(explainFingerprintDiff(fingerprint() as never, changed as never, cots)).toMatchObject({ ok: true });                       // paso 85: declaradas
    const strict = explainFingerprintDiff(fingerprint() as never, changed as never, []);                                                // paso 60: ninguna
    expect(strict.ok).toBe(false);
    expect(strict.problems).toEqual(["engagements: cambió 2026.11.154 (la comparación estricta del paso 60 no admite ningún cambio)"]);
  });
  it("E-51 · con tolerateDrift (Test y producción) se admiten períodos NUEVOS y el correo pending de asignaciones; sin la opción (local) nada de eso pasa", () => {
    const withDrift = fingerprint();
    for (const k of ["nuevo1|2026-11-16", "nuevo2|2026-11-23"]) withDrift.sets.periods.keys[k] = "h";
    withDrift.sets.periods.count += 2; withDrift.sets.periods.sha256 = "otro";
    withDrift.sets.emailQueue.keys["engagement.staffing.changed|pending|-"] = "h"; withDrift.sets.emailQueue.count += 1; withDrift.sets.emailQueue.sha256 = "otro";
    expect(explainFingerprintDiff(fingerprint() as never, withDrift as never, [])).toMatchObject({ ok: false });                       // local: estricto
    expect(explainFingerprintDiff(fingerprint() as never, withDrift as never, [], { tolerateDrift: true })).toMatchObject({ ok: true, problems: [], drift: { periods: 2, emailQueue: 1 } });
    // también si el correo ya existía con otra cantidad (producción con asignaciones previas)
    const a = fingerprint(); a.sets.emailQueue.keys["engagement.staffing.changed|pending|-"] = "h1";
    const b = fingerprint(); b.sets.emailQueue.keys["engagement.staffing.changed|pending|-"] = "h2"; b.sets.emailQueue.sha256 = "otro";
    expect(explainFingerprintDiff(a as never, b as never, [], { tolerateDrift: true })).toMatchObject({ ok: true, drift: { emailQueue: 1 } });
  });
  it("E-51 · la deriva tolerada es ESTRECHA: un período de la carga que cambia o desaparece, otro tipo de correo, otro estado o un conjunto distinto siguen bloqueando", () => {
    const tol = { tolerateDrift: true };
    const changedPeriod = fingerprint(); changedPeriod.sets.periods.keys.k0 = "x"; changedPeriod.sets.periods.sha256 = "otro";
    expect(explainFingerprintDiff(fingerprint() as never, changedPeriod as never, [], tol)).toMatchObject({ ok: false, problems: ["el conjunto periods cambió y no está declarado"] });
    const lostPeriod = fingerprint(); delete lostPeriod.sets.periods.keys.k0; lostPeriod.sets.periods.count -= 1; lostPeriod.sets.periods.sha256 = "otro";
    expect(explainFingerprintDiff(fingerprint() as never, lostPeriod as never, [], tol).ok).toBe(false);
    for (const key of ["engagement.created|pending|-", "engagement.staffing.changed|sent|-", "otro.tipo|pending|-"]) {
      const mail = fingerprint(); mail.sets.emailQueue.keys[key] = "h"; mail.sets.emailQueue.count += 1; mail.sets.emailQueue.sha256 = "otro";
      expect(explainFingerprintDiff(fingerprint() as never, mail as never, [], tol), key).toMatchObject({ ok: false, problems: ["el conjunto emailQueue cambió y no está declarado"] });
    }
    const lostMail = fingerprint(); delete lostMail.sets.emailQueue.keys.k0; lostMail.sets.emailQueue.count -= 1; lostMail.sets.emailQueue.sha256 = "otro";
    expect(explainFingerprintDiff(fingerprint() as never, lostMail as never, [], tol).ok).toBe(false);
    const clients = fingerprint(); clients.sets.clients.keys.k9 = "h"; clients.sets.clients.sha256 = "otro";
    expect(explainFingerprintDiff(fingerprint() as never, clients as never, [], tol).ok).toBe(false);
  });
  it("un cambio en otro conjunto (horas, clientes…) también bloquea el modo estricto, y una línea base de otro snapshot sigue siendo incompatible", () => {
    const other = fingerprint(); other.sets.clients.sha256 = "otro"; other.sets.clients.keys.k0 = "x";
    expect(explainFingerprintDiff(fingerprint() as never, other as never, [])).toMatchObject({ ok: false, problems: ["el conjunto clients cambió y no está declarado"] });
    const foreign = fingerprint(); foreign.source.snapshot = "otro";
    expect(() => explainFingerprintDiff(fingerprint() as never, foreign as never, [])).toThrow(/snapshots distintos/);
  });
});
