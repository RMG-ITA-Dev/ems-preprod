import { describe, it, expect } from "vitest";
import {
  laPazToday,
  addMonths,
  fundRequestDeadline,
  fundRequestReviewDeadline,
  selectableMonths,
  isDeadlinePassed,
  isReviewDeadlinePassed,
  expenseDateRange,
  formatDateDMY,
  daysUntilDeadline,
  shortWindowNextMonth,
} from "@/lib/fundRequestCalendar";

// Mismos casos que supabase/tests/rpc-fund-expense-calendar.sql: el cliente y el servidor
// tienen que calcular las mismas fechas.

describe("fundRequestCalendar", () => {
  it("uses La Paz time for 'today' (UTC-4): 02:00 UTC is still the previous day", () => {
    expect(laPazToday(new Date("2026-12-04T02:00:00Z"))).toBe("2026-12-03");
    expect(laPazToday(new Date("2026-12-04T04:05:00Z"))).toBe("2026-12-04");
  });

  it("computes the end date (day 3) and the review deadline (day 5) of the next month", () => {
    expect(fundRequestDeadline("2026-11-01")).toBe("2026-12-03");
    expect(fundRequestReviewDeadline("2026-11-01")).toBe("2026-12-05");
  });

  it("crosses the year boundary", () => {
    expect(fundRequestDeadline("2026-12-01")).toBe("2027-01-03");
    expect(fundRequestReviewDeadline("2026-12-01")).toBe("2027-01-05");
    expect(addMonths("2026-10-01", 5)).toBe("2027-03-01");
  });

  it("offers the current month and the next 5", () => {
    expect(selectableMonths("2026-10-08")).toEqual([
      "2026-10-01",
      "2026-11-01",
      "2026-12-01",
      "2027-01-01",
      "2027-02-01",
      "2027-03-01",
    ]);
  });

  it("day 3 and day 5 still count", () => {
    expect(isDeadlinePassed("2026-11-01", "2026-12-03")).toBe(false);
    expect(isDeadlinePassed("2026-11-01", "2026-12-04")).toBe(true);
    expect(isReviewDeadlinePassed("2026-11-01", "2026-12-05")).toBe(false);
    expect(isReviewDeadlinePassed("2026-11-01", "2026-12-06")).toBe(true);
  });

  it("expense dates start on the 1st of the request's month, not on the disbursement day", () => {
    // 10/11 15:20 en La Paz = 10/11 19:20 UTC. Gastos de antes del desembolso (dinero propio) valen.
    const disbursed = "2026-11-10T19:20:00Z";
    expect(expenseDateRange(disbursed, "2026-11-01", "2026-11-15")).toEqual({ min: "2026-11-01" });
    expect(expenseDateRange(disbursed, "2026-11-01", "2026-12-03")).toEqual({ min: "2026-11-01" });
    expect(expenseDateRange(disbursed, "2026-11-01", "2026-11-15", null)).toEqual({ min: "2026-11-01" });
  });

  it("with a future month, expenses still start on the disbursement day", () => {
    // Creada el 08/10 con noviembre, desembolsada el 10/10: el anticipo se gasta desde el 10/10.
    expect(expenseDateRange("2026-10-10T19:20:00Z", "2026-11-01", "2026-10-15")).toEqual({
      min: "2026-10-10",
    });
  });

  it("keeps the original month when the disbursement moved the request to a later month", () => {
    // Creada con noviembre, desembolsada el 03/12 y pasada a diciembre: "Del" sigue desde el 01/11.
    const disbursed = "2026-12-03T15:00:00Z";
    expect(expenseDateRange(disbursed, "2026-12-01", "2026-12-03", "2026-11-01")).toEqual({
      min: "2026-11-01",
    });
    // La ventana la sigue cerrando la fecha fin del mes NUEVO (03/01).
    expect(expenseDateRange(disbursed, "2026-12-01", "2027-01-03", "2026-11-01")).toEqual({
      min: "2026-11-01",
    });
    expect(expenseDateRange(disbursed, "2026-12-01", "2027-01-04", "2026-11-01")).toBeNull();
  });

  it("has no range before disbursement or after the end date", () => {
    expect(expenseDateRange(null, "2026-11-01", "2026-11-15")).toBeNull();
    expect(expenseDateRange("2026-11-10T19:20:00Z", "2026-11-01", "2026-12-04")).toBeNull();
  });

  it("counts days to the end date and offers the next month with fewer than 5 left", () => {
    expect(daysUntilDeadline("2026-11-01", "2026-11-28")).toBe(5);
    expect(daysUntilDeadline("2026-11-01", "2026-12-03")).toBe(0);
    expect(daysUntilDeadline("2026-11-01", "2026-12-04")).toBe(-1);
    expect(shortWindowNextMonth("2026-11-01", "2026-11-28")).toBeNull();
    expect(shortWindowNextMonth("2026-11-01", "2026-11-29")).toBe("2026-12-01");
    expect(shortWindowNextMonth("2026-11-01", "2026-12-03")).toBe("2026-12-01");
    // Vencida: eso es U1 (mes nuevo obligatorio), no poco plazo.
    expect(shortWindowNextMonth("2026-11-01", "2026-12-04")).toBeNull();
    // Cambio de año.
    expect(shortWindowNextMonth("2026-12-01", "2027-01-02")).toBe("2027-01-01");
  });

  it("formats dates as DD/MM/YYYY", () => {
    expect(formatDateDMY("2026-12-03")).toBe("03/12/2026");
  });
});
