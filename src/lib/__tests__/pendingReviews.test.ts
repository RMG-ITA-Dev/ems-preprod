import { describe, it, expect } from "vitest";
import { isAllClear, PENDING_REVIEW_COUNTERS } from "../pendingReviews";
import type { AggregateBucket } from "../notifications";

const agg = (o: Record<string, number>): Record<string, AggregateBucket> =>
  Object.fromEntries(Object.entries(o).map(([k, count]) => [k, { count }]));

describe("isAllClear — perfil aprobador (D-51)", () => {
  it("felicita cuando boletas y gastos por aprobar están en 0", () => {
    expect(isAllClear(agg({ "approval.lines_to_approve": 0, "fund.expense.approval_pending": 0 }), "approver")).toBe(true);
  });

  it("no felicita si queda alguna boleta o algún gasto", () => {
    expect(isAllClear(agg({ "approval.lines_to_approve": 1, "fund.expense.approval_pending": 0 }), "approver")).toBe(false);
    expect(isAllClear(agg({ "approval.lines_to_approve": 0, "fund.expense.approval_pending": 2 }), "approver")).toBe(false);
  });

  it("un contador ausente no es suyo (no cuenta), pero con uno presente en 0 sí felicita", () => {
    expect(isAllClear(agg({ "approval.lines_to_approve": 0 }), "approver")).toBe(true);
    expect(isAllClear(agg({ "fund.expense.approval_pending": 0 }), "approver")).toBe(true);
  });

  it("los contadores de otros perfiles no influyen", () => {
    expect(isAllClear(agg({ "approval.lines_to_approve": 0, "wo.risk.review_pending": 5, "fund.disbursement.pending": 9 }), "approver")).toBe(true);
  });
});

describe("isAllClear — perfil Riesgos (D-66)", () => {
  it("felicita con OT por revisar = 0 y no con pendientes", () => {
    expect(isAllClear(agg({ "wo.risk.review_pending": 0 }), "risk")).toBe(true);
    expect(isAllClear(agg({ "wo.risk.review_pending": 1 }), "risk")).toBe(false);
  });

  it("un contador de aprobador pendiente no impide felicitar a Riesgos", () => {
    expect(isAllClear(agg({ "wo.risk.review_pending": 0, "approval.lines_to_approve": 3 }), "risk")).toBe(true);
  });
});

describe("isAllClear — perfil Contabilidad (D-66)", () => {
  const zero = Object.fromEntries(PENDING_REVIEW_COUNTERS.accounting.map((k) => [k, 0]));

  it("felicita con los cuatro contadores de Fondos en 0", () => {
    expect(isAllClear(agg(zero), "accounting")).toBe(true);
  });

  it.each(PENDING_REVIEW_COUNTERS.accounting)("no felicita si %s tiene pendientes", (key) => {
    expect(isAllClear(agg({ ...zero, [key]: 1 }), "accounting")).toBe(false);
  });
});

describe("isAllClear — sin base para felicitar", () => {
  it.each(["approver", "risk", "accounting"] as const)(
    "%s: sin ningún contador relevante (rol sin esos tipos, RPC sin aplicar) no hay felicitación",
    (profile) => {
      expect(isAllClear({}, profile)).toBe(false);
      expect(isAllClear(agg({ "timesheet.overdue": 0 }), profile)).toBe(false);
      expect(isAllClear(null, profile)).toBe(false);
      expect(isAllClear(undefined, profile)).toBe(false);
    },
  );
});
