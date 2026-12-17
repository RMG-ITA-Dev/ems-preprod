import { describe, it, expect } from "vitest";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";
import { getWeekDisplayInfo } from "@/lib/timesheetWeekDisplay";

// 261215-horas_usadas CA-02/CA-03: el rótulo de semana de la tarjeta, el diálogo y el Excel sale de
// un solo helper con la numeración FISCAL de getWeekDisplayInfo.
describe("fiscalWeekParts", () => {
  it("07/12/2026 = semana 11 y 14/12/2026 = semana 12, FY 2027, con inicio y fin (domingo)", () => {
    expect(fiscalWeekParts("2026-12-07")).toEqual({ week: 11, fiscalYear: 2027, start: "07/12/2026", end: "13/12/2026" });
    expect(fiscalWeekParts("2026-12-14")).toEqual({ week: 12, fiscalYear: 2027, start: "14/12/2026", end: "20/12/2026" });
  });

  it("usa el fin que recibe (week_end del RPC) cuando existe", () => {
    expect(fiscalWeekParts("2026-12-07", "2026-12-13")?.end).toBe("13/12/2026");
  });

  it("coincide con getWeekDisplayInfo en las semanas que cruzan de año fiscal y de calendario", () => {
    for (const monday of ["2026-09-21", "2026-09-28", "2026-10-05", "2026-12-28", "2027-01-04"]) {
      const info = getWeekDisplayInfo(monday);
      const parts = fiscalWeekParts(monday);
      expect(parts).toMatchObject({ week: info.weekNumber, fiscalYear: info.fiscalYear });
    }
  });

  it("fecha vacía o inválida devuelve null", () => {
    expect(fiscalWeekParts(null)).toBeNull();
    expect(fiscalWeekParts("")).toBeNull();
    expect(fiscalWeekParts("no-fecha")).toBeNull();
  });
});
