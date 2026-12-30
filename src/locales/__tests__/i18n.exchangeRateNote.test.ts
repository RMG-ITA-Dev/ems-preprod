import { describe, it, expect } from "vitest";
import en from "@/locales/en.json";
import es from "@/locales/es.json";

// conta/decimal (D15): textos aprobados del aviso de cotización anterior y de los equivalentes
// en Bs, que ya no llevan el indicador de aproximación.
describe("textos del tipo de cambio en el plan de pagos", () => {
  it.each([
    [
      "es",
      es.workOrders.paymentPlan,
      "TC aplicable al {{requested}}\nÚltima cotización disponible del {{used}}.",
    ],
    [
      "en",
      en.workOrders.paymentPlan,
      "Exchange rate applicable on {{requested}}\nLatest available exchange rate from {{used}}.",
    ],
  ])("%s", (_lang, paymentPlan, note) => {
    expect(paymentPlan.rateFromEarlierDate).toBe(note);
    expect(paymentPlan.invoiceAmountBob).toBe("{{value}}");
    expect(paymentPlan.paymentAmountBob).toBe("{{value}}");
  });
});
