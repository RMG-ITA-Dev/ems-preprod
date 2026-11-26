import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { RESULT, buildRiskRows, compareConcept, parseEmsRiskExport, summarizeRisk, writeWorkbookRiesgos } from "../reportes/reporte-riesgos.mjs";

const ot = [
  { cot: "2026.11.001", cliente: "Cliente A", sociedad: "Ruizmier Pelaez", socio: "S1", gerente: "G1", gestion: 2026, nivelRiesgo: "Moderado", ceacNumero: "4229", ceacFecha: "2026-05-29", sanNumero: "1391", sanFecha: "2026-05-08" },
  { cot: "2026.22.002", cliente: "Cliente B", sociedad: "Ruizmier Jauregui", socio: "S2", gerente: "G2", gestion: 2026, nivelRiesgo: "Bajo", ceacNumero: "", ceacFecha: "", sanNumero: "1500", sanFecha: "2026-06-01" },
  { cot: "2026.22.003", cliente: "Cliente C", sociedad: "Ruizmier Jauregui", socio: "S2", gerente: "G2", gestion: 2026, nivelRiesgo: "Alto", ceacNumero: "9", ceacFecha: "2026-01-01", sanNumero: "", sanFecha: "" },
];
const emsOk = { cot: "2026.11.001", engagement_code: "2026.11.001-X", risk_level: "Moderado", risk_status: "Approved", ceac_number: "4229", ceac_completed_at: "2026-05-29", san_approval_id: "1391", san_completed_at: "2026-05-08" };

describe("informe de Riesgos: comparación Legacy ↔ EMS", () => {
  it("clasifica cada concepto: coincide, distinto, falta, solo en EMS y sin dato", () => {
    const f = (label: string, value: string) => ({ label, value });
    expect(compareConcept([f("número", "1"), f("fecha", "2026-01-01")], [f("número", "1"), f("fecha", "2026-01-01")])).toBe(RESULT.ok);
    expect(compareConcept([f("número", "1"), f("fecha", "2026-01-01")], [f("número", "2"), f("fecha", "2026-01-01")])).toBe("Distinto (número)");
    expect(compareConcept([f("número", "1"), f("fecha", "2026-01-01")], [f("número", "2"), f("fecha", "2026-02-02")])).toBe("Distinto (número y fecha)");
    expect(compareConcept([f("nivel", "Alto")], [f("nivel", "")])).toBe(RESULT.missing);
    expect(compareConcept([f("nivel", "")], [f("nivel", "Bajo")])).toBe(RESULT.onlyEms);
    expect(compareConcept([f("nivel", "")], [f("nivel", " ")])).toBe(RESULT.empty);
  });

  it("cruza por COT y distingue OT sin EMS, EMS pendiente y varias OT de trabajo", () => {
    const rows = buildRiskRows(ot, [emsOk, { ...emsOk, cot: "2026.22.002", engagement_code: "B", risk_level: "Alto", ceac_number: "", ceac_completed_at: null, san_approval_id: "1500", san_completed_at: "2026-06-01T00:00:00Z" }]);
    expect(rows[0]).toMatchObject({ emsCodigo: "2026.11.001-X", nivelResultado: RESULT.ok, ceacResultado: RESULT.ok, sanResultado: RESULT.ok, resultado: RESULT.ok });
    expect(rows[1]).toMatchObject({ nivelResultado: "Distinto (nivel)", ceacResultado: RESULT.empty, sanResultado: RESULT.ok, resultado: RESULT.differences });
    expect(rows[2]).toMatchObject({ resultado: RESULT.noOt, nivelResultado: RESULT.noOt, emsCodigo: "" });
    expect(buildRiskRows(ot, null).every((row) => row.resultado === RESULT.pending)).toBe(true);
    const twice = buildRiskRows([ot[0]], [emsOk, { ...emsOk, wo_id: "otro" }]);
    expect(twice[0]).toMatchObject({ variasEnEms: true, resultado: RESULT.differences });
  });

  it("lee el JSON de la consulta en sus tres formas y rechaza lo que no trae filas", () => {
    const payload = { generado: "2026-11-25T16:40:00", filas: [emsOk] };
    expect(parseEmsRiskExport(JSON.stringify(payload))).toEqual({ generatedAt: "2026-11-25T16:40:00", rows: [emsOk] });
    expect(parseEmsRiskExport(JSON.stringify({ datos: JSON.stringify(payload) })).rows).toHaveLength(1);
    expect(parseEmsRiskExport(JSON.stringify([emsOk]))).toEqual({ generatedAt: null, rows: [emsOk] });
    expect(() => parseEmsRiskExport(JSON.stringify({ otra: 1 }))).toThrow(/filas/);
  });

  it("resume por resultado, concepto y sociedad", () => {
    const summary = summarizeRisk(buildRiskRows(ot, [emsOk]));
    expect(summary).toMatchObject({ total: 3, resultado: { [RESULT.ok]: 1, [RESULT.noOt]: 2 }, bySociety: { "Ruizmier Pelaez": { [RESULT.ok]: 1 }, "Ruizmier Jauregui": { [RESULT.noOt]: 2 } } });
  });

  it("escribe el libro con Léame, Resumen y Riesgos, y pinta el resultado", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reporte-riesgos-"));
    try {
      const rows = buildRiskRows(ot, [emsOk, { ...emsOk, cot: "2026.22.002", risk_level: "Alto", ceac_number: "", ceac_completed_at: null, san_approval_id: "1500", san_completed_at: "2026-06-01" }]);
      const path = join(dir, "riesgos.xlsx");
      await writeWorkbookRiesgos(rows, { generatedAt: "2026-11-25", sociedad: null, emsGeneratedAt: "2026-11-25T16:40:00" }, path);
      const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(path);
      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["Léame", "Resumen", "Riesgos"]);
      expect(String(workbook.getWorksheet("Léame")!.getCell(2, 1).value)).toContain("25/11/2026 16:40");
      const sheet = workbook.getWorksheet("Riesgos")!; const headers = sheet.getRow(2).values as unknown[];
      expect(sheet.rowCount).toBe(2 + 3);
      const nivel = headers.indexOf("Resultado nivel"); const general = headers.indexOf("Resultado general");
      expect(sheet.getCell(3, nivel).value).toBe(RESULT.ok);
      expect(sheet.getCell(4, nivel).value).toBe("Distinto (nivel)");
      expect((sheet.getCell(4, general).fill as { fgColor?: { argb?: string } }).fgColor?.argb).toBe("FFFDE9E7");
      expect(sheet.getCell(5, general).value).toBe(RESULT.noOt);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
