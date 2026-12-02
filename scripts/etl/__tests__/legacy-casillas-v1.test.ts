import { describe, expect, it } from "vitest";
import { MAPPING_VERSION, bucketOf, buildCasillas, d35Projection, textOf, unitsOf } from "../legacy-casillas-v1.mjs";

const eng = (cot: string, extra: Record<string, string> = {}) => ({ legacy_cot: cot, legacy_department_id: "1", legacy_sqr_hours: "0", ...extra });
const row = (id: string, cot: string, category: number, specialty: number, hours: string) => ({ legacy_plan_hours_id: id, legacy_cot: cot, legacy_category_id: String(category), legacy_specialty_id: String(specialty), legacy_budget_hours: hours });
const cellsOf = (map: Map<string, bigint>) => Object.fromEntries([...map].map(([key, units]) => [key, textOf(units)]));

describe("legacy_casillas_v1: tabla de casillas", () => {
  it("identifica la versión del mapeo", () => expect(MAPPING_VERSION).toBe("legacy_casillas_v1"));

  it.each([
    [1, 2, "Socio", "AUD-A2", 50], [2, 2, "Gerente", "AUD-A3", 50], [3, 2, "Gerente", "AUD-A2", 25], [4, 3, "Gerente", "AUD-A4", 25],
    [5, 2, "Senior", "AUD-A3", 100], [13, 2, "Senior", "AUD-A3", 100], [16, 2, "Semi-Senior", "AUD-A3", 100], [9, 2, "Asistente", "AUD-A3", 100],
    [5, 1, "Gerente - Especialista ITA", "AUD-A5", 100], [13, 3, "Gerente - Especialista Tax", "AUD-A6", 100],
    [16, 1, "Asistente - Especialista ITA", "AUD-A5", 100], [9, 3, "Asistente - Especialista Tax", "AUD-A6", 100],
  ])("categoría %i × especialidad %i → %s (%s %i %%)", (categoryId, specialtyId, category, activity, percent) => {
    const targets = bucketOf({ planId: "1", categoryId, specialtyId, practice: "AUD" });
    expect(targets).toContainEqual([category, activity, percent]);
  });

  it("Manager y Senior Manager con IRM o Impuestos van a Gerente, no a un especialista", () => {
    for (const category of [3, 4]) for (const specialty of [1, 3]) {
      expect([...new Set(bucketOf({ planId: "1", categoryId: category, specialtyId: specialty, practice: "AUD" }).map((t) => t[0]))]).toEqual(["Gerente"]);
    }
  });

  it.each([
    ["práctica distinta de Auditoría", { categoryId: 5, specialtyId: 2, practice: "COM" }],
    ["categoría legacy desconocida", { categoryId: 7, specialtyId: 2, practice: "AUD" }],
    ["Partner con especialidad Administrativo", { categoryId: 1, specialtyId: 4, practice: "AUD" }],
    ["Senior con especialidad 5", { categoryId: 5, specialtyId: 5, practice: "AUD" }],
  ])("error: %s", (_label, args) => {
    expect(() => bucketOf({ planId: "9", ...args })).toThrow(/idPlanHoras 9/);
  });
});

describe("legacy_casillas_v1: buildCasillas", () => {
  it("reparte Socio con SQR dentro de las horas del Partner, en orden de idPlanHoras", () => {
    // ids desordenados en el archivo: el 2 va primero pero se consume el 1 antes
    const target = buildCasillas({
      engagements: [eng("A", { legacy_sqr_hours: "30" })],
      planRows: [row("2", "A", 1, 2, "20"), row("1", "A", 1, 1, "40")],
    }).get("A")!;
    expect(cellsOf(target.lines)).toEqual({ Socio: "30", SQR: "30" });
    expect(cellsOf(target.cells)).toEqual({ "Socio|AUD-A2": "15", "Socio|AUD-A4": "15", "SQR|AUD-A2": "15", "SQR|AUD-A4": "15" });
    expect(textOf(target.total)).toBe("60");
  });

  it("consolida Director, Manager y Senior Manager en Gerente (25/50/25) y omite filas de 0 h", () => {
    const target = buildCasillas({
      engagements: [eng("A")],
      planRows: [row("1", "A", 2, 2, "40"), row("2", "A", 3, 1, "20"), row("3", "A", 4, 3, "0"), row("4", "A", 9, 2, "0")],
    }).get("A")!;
    expect(cellsOf(target.lines)).toEqual({ Gerente: "60" });
    expect(cellsOf(target.cells)).toEqual({ "Gerente|AUD-A2": "15", "Gerente|AUD-A3": "30", "Gerente|AUD-A4": "15" });
  });

  it("Supervisor y Senior con IRM o Impuestos → Gerente - Especialista; Semi Senior y Assistant → Asistente - Especialista", () => {
    const target = buildCasillas({
      engagements: [eng("A")],
      planRows: [row("1", "A", 13, 1, "20"), row("2", "A", 5, 3, "10"), row("3", "A", 16, 1, "100"), row("4", "A", 9, 3, "60")],
    }).get("A")!;
    expect(cellsOf(target.lines)).toEqual({
      "Gerente - Especialista ITA": "20", "Gerente - Especialista Tax": "10", "Asistente - Especialista ITA": "100", "Asistente - Especialista Tax": "60",
    });
  });

  it("guarda el origen D35 de cada fila (clave de la comprobación de tarifas por fila)", () => {
    const target = buildCasillas({ engagements: [eng("A")], planRows: [row("1", "A", 3, 1, "26"), row("2", "A", 13, 2, "10")] }).get("A")!;
    expect(target.rows.find((r: { planId: string }) => r.planId === "1")).toMatchObject({ origin: "Gerente - Especialista ITA", categories: ["Gerente"] });
    expect(target.rows.find((r: { planId: string }) => r.planId === "2")).toMatchObject({ origin: "Supervisor", categories: ["Senior"] });
  });

  it("acepta decimales exactos y rechaza una celda con más de 2 decimales", () => {
    expect(textOf(buildCasillas({ engagements: [eng("A")], planRows: [row("1", "A", 5, 2, "12.5")] }).get("A")!.total)).toBe("12.5");
    expect(() => buildCasillas({ engagements: [eng("A")], planRows: [row("1", "A", 2, 2, "0.5")] })).toThrow(/más de 2 decimales/);
  });

  it.each([
    ["horasSQR mayores que las horas del Partner", { legacy_sqr_hours: "50" }, [row("1", "A", 1, 2, "40")], /mayores que las horas del Partner/],
    ["horasSQR sin filas de Partner", { legacy_sqr_hours: "5" }, [row("1", "A", 5, 2, "10")], /sin filas de Partner/],
    ["OT que no es de Auditoría", { legacy_department_id: "2" }, [row("1", "A", 5, 2, "10")], /no es Auditoría/],
    ["idPlanHoras duplicado", {}, [row("1", "A", 5, 2, "10"), row("1", "A", 9, 2, "10")], /duplicado/],
    ["COT sin encargo en el alcance", {}, [row("1", "Z", 5, 2, "10")], /sin encargo en el alcance/],
    ["Partner con especialidad Administrativo", {}, [row("1", "A", 1, 4, "10")], /especialidad legacy 4/],
  ])("error: %s", (_label, engagementExtra, planRows, message) => {
    expect(() => buildCasillas({ engagements: [eng("A", engagementExtra as Record<string, string>)], planRows })).toThrow(message);
  });

  it("la proyección D35 conserva Director, Supervisor y Senior-Especialista como categorías aparte", () => {
    const projection = d35Projection({ engagements: [eng("A")], planRows: [row("1", "A", 2, 2, "40"), row("2", "A", 13, 2, "10"), row("3", "A", 5, 1, "20")] }).get("A")!;
    expect([...projection.lines.keys()].sort()).toEqual(["Director", "Senior - Especialista ITA", "Supervisor"].sort());
  });

  it("unitsOf rechaza texto no decimal y más de 4 decimales; textOf recorta ceros", () => {
    expect(() => unitsOf("1e3", "x")).toThrow();
    expect(() => unitsOf("1.23456", "x")).toThrow();
    expect(textOf(unitsOf("12.5000", "x"))).toBe("12.5");
  });
});
