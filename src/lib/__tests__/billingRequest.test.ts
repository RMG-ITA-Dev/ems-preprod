import { describe, it, expect } from "vitest";
import {
  billingRequestErrorKey,
  fechaLarga,
  initialGlosa,
  latestRequestForInstallment,
  ordinalCuota,
  porcentajeCorto,
  requestsForInstallment,
  suggestedGlosa,
  type BillingRequest,
  type BillingRequestPreview,
} from "../billingRequest";

const base = {
  service_name: "Auditoría Externa",
  fiscal_close_date: "2026-12-31",
  installment_number: 2,
  percentage: 33.333333,
};

describe("suggestedGlosa (plan §4.4)", () => {
  it("arma servicio, cierre del ejercicio y la cuota, sin importes", () => {
    expect(suggestedGlosa(base)).toBe(
      "Honorarios profesionales por el servicio de Auditoría Externa al 31 de diciembre de 2026.\n\n" +
        "Corresponde a: segunda cuota (33,33%).",
    );
  });

  it("sin cierre del ejercicio no agrega la fecha", () => {
    expect(suggestedGlosa({ ...base, fiscal_close_date: null, installment_number: 1, percentage: 50 })).toBe(
      "Honorarios profesionales por el servicio de Auditoría Externa.\n\nCorresponde a: primera cuota (50%).",
    );
  });

  it("sin servicio deja un hueco visible para completar", () => {
    expect(suggestedGlosa({ ...base, service_name: null })).toContain("servicio de … al 31 de diciembre de 2026.");
  });
});

describe("helpers de la glosa", () => {
  it("ordinal en femenino hasta la décima y numérico después", () => {
    expect(ordinalCuota(1)).toBe("primera");
    expect(ordinalCuota(10)).toBe("décima");
    expect(ordinalCuota(12)).toBe("12.ª");
  });

  it("fecha larga en español", () => {
    expect(fechaLarga("2027-03-05")).toBe("5 de marzo de 2027");
  });

  it("porcentaje con coma y hasta 2 decimales", () => {
    expect(porcentajeCorto(33.333334)).toBe("33,33");
    expect(porcentajeCorto(100)).toBe("100");
  });

  it("initialGlosa: la del envío anterior manda sobre la sugerencia", () => {
    const p = { ...base, last_glosa: "Glosa anterior", last_glosa_source: "installment" } as BillingRequestPreview;
    expect(initialGlosa(p)).toBe("Glosa anterior");
    expect(initialGlosa({ ...p, last_glosa: null, last_glosa_source: null })).toBe(suggestedGlosa(base));
  });

  it("initialGlosa: la de otra cuota de la OT cambia solo la línea de la cuota", () => {
    const p = {
      ...base,
      installment_number: 2,
      percentage: 50,
      last_glosa: "Honorarios por la auditoría, texto propio.\n\nCorresponde a: primera cuota (50%).",
      last_glosa_source: "work_order",
    } as BillingRequestPreview;
    expect(initialGlosa(p)).toBe("Honorarios por la auditoría, texto propio.\n\nCorresponde a: segunda cuota (50%).");
    // Sin esa línea (el gerente la borró) se respeta tal cual; y la de la misma cuota no se toca.
    expect(initialGlosa({ ...p, last_glosa: "Texto libre" })).toBe("Texto libre");
    expect(initialGlosa({ ...p, last_glosa_source: "installment" })).toBe(p.last_glosa);
  });
});

describe("billingRequestErrorKey", () => {
  it("distingue tokens que comparten prefijo", () => {
    expect(billingRequestErrorKey("BILLING_REQUEST_REQUIRED: la cuota no tiene")).toBe(
      "workOrders.billingRequest.errorRequired",
    );
    expect(billingRequestErrorKey("BILLING_REQUEST_REASON_REQUIRED: motivo")).toBe(
      "workOrders.billingRequest.errorReasonRequired",
    );
    expect(billingRequestErrorKey("BILLING_REQUEST_GLOSA_REQUIRED: la glosa")).toBe(
      "workOrders.billingRequest.errorGlosaRequired",
    );
    expect(billingRequestErrorKey("BILLING_REQUEST_NOT_OPEN: ya no")).toBe("workOrders.billingRequest.errorNotOpen");
    expect(billingRequestErrorKey("BILLING_REQUEST_OPEN: ya tiene")).toBe("workOrders.billingRequest.errorOpen");
  });

  it("los errores de facturar sin solicitud tienen su texto", () => {
    expect(billingRequestErrorKey("BILLING_WITHOUT_REQUEST_FORBIDDEN: sin permiso")).toBe(
      "workOrders.billingRequest.errorWithoutRequestForbidden",
    );
    expect(billingRequestErrorKey("BILLING_WITHOUT_REQUEST_REASON_REQUIRED: motivo")).toBe(
      "workOrders.billingRequest.errorWithoutRequestReasonRequired",
    );
    expect(billingRequestErrorKey("BILLING_WITHOUT_REQUEST_REASON_TOO_LONG: largo")).toBe(
      "workOrders.billingRequest.errorWithoutRequestReasonTooLong",
    );
    expect(billingRequestErrorKey("BILLING_WITHOUT_REQUEST_NOT_APPLICABLE: no aplica")).toBe(
      "workOrders.billingRequest.errorWithoutRequestNotApplicable",
    );
  });

  it("los errores ajenos a la solicitud no se mapean", () => {
    expect(billingRequestErrorKey("INSTALLMENT_STALE: recargue")).toBeNull();
  });
});

describe("solicitudes por cuota", () => {
  const r = (installment_id: string, version: number, status: BillingRequest["status"]) =>
    ({ installment_id, version, status, request_id: `${installment_id}-${version}` }) as BillingRequest;
  const all = [r("a", 1, "devuelta"), r("b", 1, "enviada"), r("a", 2, "retirada")];

  it("la última versión de la cuota decide el estado", () => {
    expect(latestRequestForInstallment(all, "a")?.version).toBe(2);
    expect(latestRequestForInstallment(all, "c")).toBeNull();
    expect(latestRequestForInstallment(undefined, "a")).toBeNull();
  });

  it("el historial va de la más reciente a la más vieja", () => {
    expect(requestsForInstallment(all, "a").map((x) => x.version)).toEqual([2, 1]);
  });
});
