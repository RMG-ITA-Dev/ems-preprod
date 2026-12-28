import { describe, it, expect } from "vitest";
import { oldestPendingWeek, parseRequestedWeek, pendingSearchRange, timesheetWeekPath } from "../timesheetEntryWeek";
import { toISODateString } from "../timesheetUtils";

const today = new Date(2026, 11, 28); // lunes
const week = (week_start: string, status: string, expected_hours = 40) => ({ week_start, status, expected_hours });

describe("parseRequestedWeek", () => {
  it("lleva la fecha pedida a su lunes", () => {
    expect(toISODateString(parseRequestedWeek("2026-12-02")!)).toBe("2026-11-30");
  });

  it("ignora fechas inválidas o fuera del ingreso y la salida", () => {
    expect(parseRequestedWeek(null)).toBeNull();
    expect(parseRequestedWeek("abc")).toBeNull();
    expect(parseRequestedWeek("2026-13-40")).toBeNull();
    expect(parseRequestedWeek("2026-11-02", "2026-12-01")).toBeNull();
    expect(parseRequestedWeek("2026-12-21", null, "2026-12-01")).toBeNull();
  });
});

describe("pendingSearchRange", () => {
  it("no empieza antes del arranque de la carga (primera semana completa)", () => {
    expect(pendingSearchRange(today, 90, "2026-11-01")).toEqual({ start: "2026-11-02", end: "2026-12-27" });
  });

  it("no incluye semanas que ya no se pueden editar", () => {
    // Con 24 días, la semana del 30/11 (viernes 04/12) es la más antigua editable.
    expect(pendingSearchRange(today, 24, "2026-11-01")?.start).toBe("2026-11-30");
    expect(pendingSearchRange(today, 23, "2026-11-01")?.start).toBe("2026-12-07");
  });

  it("devuelve null si el arranque es posterior a la última semana pasada", () => {
    expect(pendingSearchRange(today, 47, "2027-01-04")).toBeNull();
  });
});

describe("oldestPendingWeek", () => {
  it("toma la más antigua entre rechazadas y sin enviar", () => {
    expect(
      oldestPendingWeek([
        week("2026-12-14", "DRAFT"),
        week("2026-11-30", "REJECTED"),
        week("2026-11-23", "APPROVED"),
        week("2026-11-16", "PENDING_APPROVAL"),
        week("2026-12-28", "CURRENT"),
      ]),
    ).toBe("2026-11-30");
  });

  it("salta las semanas sin horas esperadas y devuelve null sin pendientes", () => {
    expect(oldestPendingWeek([week("2026-11-02", "NOT_LOGGED", 0), week("2026-11-09", "APPROVED")])).toBeNull();
  });
});

describe("timesheetWeekPath", () => {
  it("añade la semana solo cuando hay una", () => {
    expect(timesheetWeekPath("2026-11-30")).toBe("/timesheet?week=2026-11-30");
    expect(timesheetWeekPath(undefined)).toBe("/timesheet");
  });
});
