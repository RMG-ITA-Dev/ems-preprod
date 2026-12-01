import { describe, expect, it } from "vitest";
import { buildCasillas, d35Projection } from "../legacy-casillas-v1.mjs";
import { planAll, planWorkOrder } from "../horas-categoria-plan.mjs";

const eng = (cot: string, sqr = "0") => ({ legacy_cot: cot, legacy_department_id: "1", legacy_sqr_hours: sqr });
const row = (id: string, cot: string, category: number, specialty: number, hours: string) => ({ legacy_plan_hours_id: id, legacy_cot: cot, legacy_category_id: String(category), legacy_specialty_id: String(specialty), legacy_budget_hours: hours });

// OT de ejemplo: Partner 40 (SQR 10), Director 40, Manager con IRM 20 y sin especialidad 10, Supervisor 10, Senior 10 y Senior con IRM 20.
// Estado D35: Socio, Director, Gerente, Gerente - Especialista ITA, Supervisor, Senior, Senior - Especialista ITA.
// Objetivo: Socio 30, SQR 10, Gerente 70, Senior 20, Gerente - Especialista ITA 20; Director, Supervisor y Senior - Especialista ITA pasan a 0 h.
const planRows = [row("1", "A", 1, 2, "40"), row("2", "A", 2, 2, "40"), row("3", "A", 3, 1, "20"), row("4", "A", 3, 2, "10"), row("5", "A", 13, 2, "10"), row("6", "A", 5, 2, "10"), row("7", "A", 5, 1, "20")];
const engagements = [eng("A", "10")];
const target = () => buildCasillas({ engagements, planRows }).get("A")!;
const d35 = () => d35Projection({ engagements, planRows }).get("A")!;

const rates: Record<string, string> = { Socio: "200.00", Director: "100.00", Gerente: "100.00", "Gerente - Especialista ITA": "100.00", "Senior - Especialista ITA": "100.00", Supervisor: "50.00", Senior: "50.00" };
// estado actual = proyección D35 (clase a)
function currentD35(overrides: { rates?: Record<string, string>; hours?: Record<string, string> } = {}) {
  const projection = d35();
  const lines = [...projection.lines].map(([category, units], index) => ({ wo_line_id: `L${index}`, category, hours: overrides.hours?.[category] ?? String(Number(units) / 10000), rate: (overrides.rates ?? rates)[category] }));
  const cells = [...projection.cells].map(([key, units], index) => { const [category, activity] = key.split("|"); return { id: `C${index}`, category, activity, hours: String(Number(units) / 10000) }; });
  return { lines, cells };
}
const plan = (current = currentD35()) => planWorkOrder({ cot: "A", current, target: target(), d35: d35() });

describe("horas-categoria-plan: opción D", () => {
  it("clase a: conserva las líneas sin horas con 0 h y su tarifa, y solo inserta SQR con la tarifa de Socio", () => {
    const result = plan();
    expect(result.class).toBe("a");
    expect(result.reasons).toEqual([]);
    const byCategory = Object.fromEntries(result.lineActions.map((a: { category: string }) => [a.category, a]));
    expect(byCategory.Director).toMatchObject({ action: "zero", wo_line_id: expect.any(String) });
    expect(byCategory.Supervisor).toMatchObject({ action: "zero" });
    expect(byCategory.SQR).toMatchObject({ action: "insert", rateFrom: "Socio" });
    expect(Number(byCategory.SQR.rate)).toBe(Number(byCategory.Socio.rate));
    expect(byCategory["Senior - Especialista ITA"]).toMatchObject({ action: "zero" });
    expect(result.counts).toMatchObject({ zeroLines: 3, lineInserts: 1 });
    expect(result.lineActions.filter((a: { action: string }) => a.action === "insert")).toHaveLength(1);
  });

  it("el honorario estándar y las horas quedan idénticos", () => {
    const result = plan();
    expect(result.fee.before).toBe(result.fee.after);
    expect(result.hours.before).toBe(result.hours.after);
  });

  it("una línea Gerente - Especialista que solo recibía horas de Manager pasa a 0 h (no se borra)", () => {
    const only = [row("1", "A", 3, 1, "26"), row("2", "A", 5, 2, "10")];
    const e = [eng("A")];
    const projection = d35Projection({ engagements: e, planRows: only }).get("A")!;
    const current = {
      lines: [...projection.lines].map(([category, units], i) => ({ wo_line_id: `L${i}`, category, hours: String(Number(units) / 10000), rate: "100.00" })),
      cells: [...projection.cells].map(([key, units], i) => { const [category, activity] = key.split("|"); return { id: `C${i}`, category, activity, hours: String(Number(units) / 10000) }; }),
    };
    const result = planWorkOrder({ cot: "A", current, target: buildCasillas({ engagements: e, planRows: only }).get("A")!, d35: projection });
    expect(result.class).toBe("a");
    expect(result.lineActions.find((a: { category: string }) => a.category === "Gerente - Especialista ITA")).toMatchObject({ action: "zero" });
  });

  it("no crea líneas para categorías que no tenían línea", () => {
    const result = plan();
    const target = new Set(result.lineActions.map((a: { category: string }) => a.category));
    expect(target).toEqual(new Set(["Socio", "Director", "Gerente", "Gerente - Especialista ITA", "Senior - Especialista ITA", "Supervisor", "Senior", "SQR"]));
  });

  it("las celdas se aplican por diferencia: las de categorías que desaparecen se borran, no se crean celdas de 0 h", () => {
    const result = plan();
    expect(result.cellActions.some((a: { action: string; to: bigint }) => a.action === "insert" && a.to === 0n)).toBe(false);
    expect(result.cellActions.filter((a: { action: string }) => a.action === "delete").length).toBeGreaterThan(0);
  });

  it("segunda corrida: sobre el estado corregido la OT es clase b y no hay acciones de escritura", () => {
    const first = plan();
    const after = {
      lines: first.lineActions.map((a: { category: string; to: bigint; rate: bigint; wo_line_id?: string }, i: number) => ({ wo_line_id: a.wo_line_id ?? `N${i}`, category: a.category, hours: String(Number(a.to) / 10000), rate: String(Number(a.rate) / 10000) })),
      cells: first.cellActions.filter((a: { action: string }) => a.action !== "delete").map((a: { category: string; activity: string; to: bigint }, i: number) => ({ id: `K${i}`, category: a.category, activity: a.activity, hours: String(Number(a.to) / 10000) })),
    };
    const second = plan(after);
    expect(second.class).toBe("b");
    expect(second.lineActions.every((a: { action: string }) => a.action === "keep")).toBe(true);
    expect(second.cellActions.every((a: { action: string }) => a.action === "keep")).toBe(true);
  });

  it("D7 sobre el estado ya corregido: una línea SQR con tarifa distinta de Socio es deriva (clase c), no «ya aplicada»", () => {
    const first = plan();
    const corrected = () => ({
      lines: first.lineActions.map((a: { category: string; to: bigint; rate: bigint; wo_line_id?: string }, i: number) => ({ wo_line_id: a.wo_line_id ?? `N${i}`, category: a.category, hours: String(Number(a.to) / 10000), rate: String(Number(a.rate) / 10000) })),
      cells: first.cellActions.filter((a: { action: string }) => a.action !== "delete").map((a: { category: string; activity: string; to: bigint }, i: number) => ({ id: `K${i}`, category: a.category, activity: a.activity, hours: String(Number(a.to) / 10000) })),
    });
    expect(plan(corrected()).class).toBe("b");
    const drifted = corrected();
    drifted.lines = drifted.lines.map((l: { category: string; rate: string }) => (l.category === "SQR" ? { ...l, rate: "180.00" } : l));
    const result = plan(drifted);
    expect(result.class).toBe("c");
    expect(result.reasons.join(" ")).toMatch(/SQR existente.*Socio/);
  });

  it("deriva en un estado corregido: una línea de 0 h borrada, o una línea de 0 h ajena añadida, ya no pasan por «ya aplicada»", () => {
    const first = plan();
    const corrected = () => ({
      lines: first.lineActions.map((a: { category: string; to: bigint; rate: bigint; wo_line_id?: string }, i: number) => ({ wo_line_id: a.wo_line_id ?? `N${i}`, category: a.category, hours: String(Number(a.to) / 10000), rate: String(Number(a.rate) / 10000) })),
      cells: first.cellActions.filter((a: { action: string }) => a.action !== "delete").map((a: { category: string; activity: string; to: bigint }, i: number) => ({ id: `K${i}`, category: a.category, activity: a.activity, hours: String(Number(a.to) / 10000) })),
    });
    expect(plan(corrected()).class).toBe("b");
    const missing = corrected(); missing.lines = missing.lines.filter((l: { category: string }) => l.category !== "Director");
    const missingResult = plan(missing);
    expect(missingResult.class).toBe("c");
    expect(missingResult.reasons.join(" ")).toMatch(/línea Director: ausente/);
    const extra = corrected(); extra.lines.push({ wo_line_id: "X", category: "Pasante", hours: "0", rate: "10.00" });
    const extraResult = plan(extra);
    expect(extraResult.class).toBe("c");
    expect(extraResult.reasons.join(" ")).toMatch(/línea Pasante/);
  });
});

describe("horas-categoria-plan: errores y deriva", () => {
  it("F2: fusión con tarifas distintas (Director ≠ Gerente) → error, sin promediar", () => {
    const result = plan(currentD35({ rates: { ...rates, Director: "120.00" } }));
    expect(result.class).toBe("c");
    expect(result.reasons.join(" ")).toMatch(/mezcla tarifas distintas/);
  });

  it("F2 por fila: Manager con IRM (hoy en Gerente - Especialista) con tarifa distinta de Gerente → error", () => {
    const result = plan(currentD35({ rates: { ...rates, "Gerente - Especialista ITA": "90.00" } }));
    expect(result.class).toBe("c");
  });

  it("D7: línea Socio con tarifa 0 → error", () => {
    const result = plan(currentD35({ rates: { ...rates, Socio: "0.00" } }));
    expect(result.class).toBe("c");
    expect(result.reasons.join(" ")).toMatch(/tarifa ≤ 0|D7/);
  });

  it("D7: sin línea Socio no hay de dónde heredar la tarifa de SQR → error", () => {
    const current = currentD35(); current.lines = current.lines.filter((l: { category: string }) => l.category !== "Socio");
    expect(plan(current).class).toBe("c");
  });

  it("deriva: horas de una línea editadas a mano → clase c con el motivo", () => {
    const result = plan(currentD35({ hours: { Senior: "999" } }));
    expect(result.class).toBe("c");
    expect(result.reasons.join(" ")).toMatch(/línea Senior/);
  });

  it("deriva: línea duplicada por (OT, categoría) → clase c", () => {
    const current = currentD35(); current.lines.push({ ...current.lines[0], wo_line_id: "DUP" });
    const result = plan(current);
    expect(result.class).toBe("c");
    expect(result.reasons.join(" ")).toMatch(/duplicada/);
  });

  it("deriva: una celda borrada a mano → clase c", () => {
    const current = currentD35(); current.cells.pop();
    expect(plan(current).class).toBe("c");
  });

  it("planAll: todas a → aplicar; todas b → ya-aplicado; mezcla → mezcla; una c → deriva; COT sin OT → deriva", () => {
    const t = new Map([["A", target()]]); const d = new Map([["A", d35()]]);
    const a = planAll({ manifestCots: ["A"], currentByCot: new Map([["A", currentD35()]]), targetByCot: t, d35ByCot: d });
    expect(a.verdict).toBe("aplicar");
    expect(planAll({ manifestCots: ["A"], currentByCot: new Map(), targetByCot: t, d35ByCot: d }).verdict).toBe("deriva");
    expect(planAll({ manifestCots: ["A"], currentByCot: new Map([["A", currentD35({ hours: { Senior: "1" } })]]), targetByCot: t, d35ByCot: d }).verdict).toBe("deriva");
  });
});
