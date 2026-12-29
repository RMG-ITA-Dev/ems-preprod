import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children, open }: { children?: React.ReactNode; open?: boolean }) =>
    open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DialogHeader: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DialogTitle: ({ children }: { children?: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children?: React.ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

// El calendario se prueba en RateFromDatePicker.test.tsx: acá es un boton que elige una fecha fija.
vi.mock("@/components/forms/RateFromDatePicker", () => ({
  RateFromDatePicker: ({ onPick, testId, value }: { onPick: (d: string) => void; testId: string; value: string | null }) => (
    <button type="button" data-testid={testId} data-value={value ?? ""} onClick={() => onPick("2026-12-01")}>
      pick
    </button>
  ),
}));

const h = vi.hoisted(() => ({
  submit: vi.fn(),
  returnRequest: vi.fn(),
  previewCalls: [] as Array<[string | null, string | null]>,
  previews: {} as Record<string, unknown>,
  previewError: null as null | { message: string },
}));

vi.mock("@/hooks/useBillingRequests", () => ({
  useBillingRequestPreview: (installmentId: string | null, rateDate: string | null) => {
    h.previewCalls.push([installmentId, rateDate]);
    if (h.previewError) return { data: undefined, error: h.previewError, isFetching: false };
    const data = installmentId ? (h.previews[rateDate ?? ""] ?? h.previews.default) : undefined;
    return { data, error: null, isFetching: false };
  },
}));

vi.mock("@/hooks/mutations", () => ({
  useSubmitBillingRequest: () => ({ mutate: h.submit, isPending: false }),
  useReturnBillingRequest: () => ({ mutate: h.returnRequest, isPending: false }),
}));

import {
  BillingRequestReturnDialog,
  BillingRequestSubmitDialog,
  BillingRequestViewDialog,
} from "../BillingRequestDialog";
import { suggestedGlosa, type BillingRequest, type BillingRequestPreview } from "@/lib/billingRequest";
import { todayInLaPaz } from "@/lib/workOrderPaymentPlan";

// ── Datos ─────────────────────────────────────────────────────────────────────

const preview = (over: Partial<BillingRequestPreview> = {}): BillingRequestPreview => ({
  installment_id: "inst-1",
  wo_id: "wo-1",
  version: 1,
  contacts: [{ name: "Romy Rodriguez", email: "romy@cliente.test" }],
  cc_contacts: [{ name: "Ariel Pinto", email: "ariel@cliente.test" }],
  business_name: "Cliente S.A.",
  nit: "480265027",
  engagement_code: "2026.211.045",
  service_name: "Auditoría Externa",
  manager_name: "Ana Gerente",
  fiscal_close_date: "2026-12-31",
  installment_number: 1,
  installment_count: 3,
  percentage: 33.333333,
  currency: "USD",
  amount: 333.33,
  wo_total: 1000,
  exchange_rate: 6.97,
  rate_date: "2026-12-20",
  amount_bob: 2323.31,
  payment_days: 60,
  last_glosa: null,
  last_glosa_source: null,
  ...over,
});

const target = { installmentId: "inst-1", number: 1, expectedInvoiceDate: "2026-12-21" };

function renderSubmit(lastRequest: BillingRequest | null = null) {
  const onClose = vi.fn();
  render(<BillingRequestSubmitDialog target={target} woId="wo-1" lastRequest={lastRequest} onClose={onClose} />);
  return { onClose };
}

beforeEach(() => {
  h.submit.mockReset();
  h.previewCalls.length = 0;
  h.previews = { default: preview() };
  h.previewError = null;
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("BillingRequestSubmitDialog", () => {
  it("muestra la foto del servidor y precarga la sugerencia de glosa", () => {
    renderSubmit();
    expect(screen.getByText("Cliente S.A.")).toBeInTheDocument();
    expect(screen.getByText("480265027")).toBeInTheDocument();
    expect(screen.getByText("romy@cliente.test")).toBeInTheDocument();
    expect(screen.getByText("Ariel Pinto <ariel@cliente.test>")).toBeInTheDocument();
    expect(screen.getByTestId("billing-request-amount")).toHaveTextContent("USD 333,33");
    expect(screen.getByTestId("billing-request-amount-bob")).toHaveTextContent("BOB 2.323,31");
    expect(screen.getByTestId("billing-request-glosa")).toHaveValue(suggestedGlosa(preview()));
    // El TC arranca con la fecha de hoy (D1).
    expect(h.previewCalls.at(-1)).toEqual(["inst-1", todayInLaPaz()]);
  });

  it("precarga la glosa del envío anterior cuando la hay", () => {
    h.previews = { default: preview({ last_glosa: "Glosa de la cuota 1", last_glosa_source: "work_order" }) };
    renderSubmit();
    expect(screen.getByTestId("billing-request-glosa")).toHaveValue("Glosa de la cuota 1");
    expect(screen.getByText("workOrders.billingRequest.glosaFromWorkOrder")).toBeInTheDocument();
  });

  it("el gerente escribe la glosa y se envía con la fecha del TC elegida", async () => {
    const user = userEvent.setup();
    renderSubmit();
    const glosa = screen.getByTestId("billing-request-glosa");
    await user.clear(glosa);
    await user.type(glosa, "Honorarios por auditoría.{Enter}Cuota 1.");
    await user.click(screen.getByTestId("billing-request-rate-date"));
    expect(h.previewCalls.at(-1)).toEqual(["inst-1", "2026-12-01"]);
    // Cambiar la fecha del TC trae otra foto, pero no pisa lo que el gerente escribió.
    expect(glosa).toHaveValue("Honorarios por auditoría.\nCuota 1.");

    await user.click(screen.getByTestId("billing-request-send"));
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.submit.mock.calls[0][0]).toEqual({
      installmentId: "inst-1",
      expectedInvoiceDate: "2026-12-21",
      glosa: "Honorarios por auditoría.\nCuota 1.",
      rateDate: "2026-12-01",
      woId: "wo-1",
    });
  });

  it("con la fecha vencida avisa la fecha real y la manda con los días de pago (2026-12-22)", async () => {
    const user = userEvent.setup();
    render(
      <BillingRequestSubmitDialog
        target={{ ...target, newInvoiceDate: "2026-12-23", paymentDays: 60 }}
        woId="wo-1"
        lastRequest={null}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("billing-request-new-date")).toHaveTextContent("workOrders.billingRequest.newDateNote");
    await user.click(screen.getByTestId("billing-request-send"));
    expect(h.submit.mock.calls[0][0]).toEqual(
      expect.objectContaining({ expectedInvoiceDate: "2026-12-21", newInvoiceDate: "2026-12-23", paymentDays: 60 }),
    );
  });

  it("sin fecha nueva no muestra el aviso", () => {
    renderSubmit();
    expect(screen.queryByTestId("billing-request-new-date")).not.toBeInTheDocument();
  });

  it("sin glosa no se puede enviar, y Restablecer sugerencia la recupera", async () => {
    const user = userEvent.setup();
    renderSubmit();
    const glosa = screen.getByTestId("billing-request-glosa");
    await user.clear(glosa);
    expect(screen.getByTestId("billing-request-send")).toBeDisabled();
    expect(screen.getByText("workOrders.billingRequest.errorGlosaRequired")).toBeInTheDocument();
    await user.type(glosa, "   ");
    expect(screen.getByTestId("billing-request-send")).toBeDisabled();

    await user.click(screen.getByTestId("billing-request-glosa-reset"));
    expect(glosa).toHaveValue(suggestedGlosa(preview()));
    expect(screen.getByTestId("billing-request-send")).toBeEnabled();
  });

  it("una cuota en BOB no muestra TC ni manda fecha de TC", async () => {
    const user = userEvent.setup();
    h.previews = { default: preview({ currency: "BOB", exchange_rate: null, rate_date: null, amount_bob: null }) };
    renderSubmit();
    expect(screen.queryByTestId("billing-request-rate-date")).not.toBeInTheDocument();
    expect(screen.queryByTestId("billing-request-amount-bob")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("billing-request-send"));
    expect(h.submit.mock.calls[0][0].rateDate).toBeNull();
  });

  it("avisa cuando la cotización usada es de otro día que el elegido", () => {
    h.previews = { default: preview({ rate_date: "2026-11-19" }) };
    renderSubmit();
    const note = screen.getByTestId("billing-request-rate-note");
    expect(note).toHaveTextContent("workOrders.paymentPlan.rateFromEarlierDate");
    expect(note).toHaveClass("text-info", "whitespace-pre-line");
    expect(note).not.toHaveClass("text-warning");
  });

  it("no avisa cuando la cotización es del día elegido", () => {
    h.previews = { default: preview({ rate_date: todayInLaPaz() }) };
    renderSubmit();
    expect(screen.queryByTestId("billing-request-rate-note")).not.toBeInTheDocument();
  });

  it("avisa el motivo de la devolución anterior", () => {
    renderSubmit({
      status: "devuelta",
      close_reason: "El importe no es el del contrato",
      closer: { first_name: "Carla", last_name: "Cobranzas" },
    } as BillingRequest);
    expect(screen.getByText("workOrders.billingRequest.returnedBanner")).toBeInTheDocument();
  });

  it("si la vista previa falla, muestra el motivo y no deja enviar", () => {
    h.previewError = { message: "EXCHANGE_RATE_REQUIRED: no hay tipo de cambio registrado para el 2026-12-01" };
    renderSubmit();
    expect(screen.getByTestId("billing-request-preview-error")).toHaveTextContent("workOrders.billingRequest.errorNoRate");
    expect(screen.getByTestId("billing-request-send")).toBeDisabled();
  });

  it("sin TC para la fecha elegida, el selector de fecha sigue visible junto al error", () => {
    h.previewError = { message: "EXCHANGE_RATE_REQUIRED: no hay tipo de cambio registrado para el 2020-01-01" };
    renderSubmit();
    expect(screen.getByTestId("billing-request-preview-error")).toBeInTheDocument();
    expect(screen.getByTestId("billing-request-rate-date")).toBeInTheDocument();
  });

  it("con otro error no muestra el selector de fecha", () => {
    h.previewError = { message: "INSTALLMENT_LOCKED" };
    renderSubmit();
    expect(screen.getByTestId("billing-request-preview-error")).toBeInTheDocument();
    expect(screen.queryByTestId("billing-request-rate-date")).not.toBeInTheDocument();
  });
});

describe("BillingRequestViewDialog", () => {
  it("muestra la glosa enviada con sus saltos de línea y el motivo de la devolución", () => {
    const req = {
      ...preview(),
      request_id: "r1",
      status: "devuelta",
      glosa: "Línea 1\nLínea 2",
      sent_by: "s1",
      sent_at: "2026-12-21T14:00:00Z",
      closed_by: "s2",
      closed_at: "2026-12-21T15:00:00Z",
      close_reason: "Falta el NIT",
    } as BillingRequest;
    render(<BillingRequestViewDialog request={req} onClose={vi.fn()} />);
    expect(screen.getByTestId("billing-request-view-glosa").textContent).toBe("Línea 1\nLínea 2");
    expect(screen.getByText("workOrders.billingRequest.returnedReason")).toBeInTheDocument();
    expect(screen.queryByTestId("billing-request-glosa")).not.toBeInTheDocument();
    expect(screen.getByTestId("billing-request-view-status")).toHaveTextContent("workOrders.billingRequest.status_devuelta");
  });

  it("Copiar deja la glosa enviada en el portapapeles", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const req = {
      ...preview(),
      request_id: "r1",
      status: "enviada",
      glosa: "Línea 1\nLínea 2",
      sent_at: "2026-12-21T14:00:00Z",
    } as unknown as BillingRequest;
    render(<BillingRequestViewDialog request={req} onClose={vi.fn()} />);
    await user.click(screen.getByTestId("billing-request-copy-glosa"));
    expect(writeText).toHaveBeenCalledWith("Línea 1\nLínea 2");
  });
});

describe("BillingRequestReturnDialog", () => {
  it("devolver exige el motivo y lo manda tecleado y sin espacios de sobra", async () => {
    const user = userEvent.setup();
    h.returnRequest.mockReset();
    const req = { ...preview(), request_id: "r1", status: "enviada" } as unknown as BillingRequest;
    render(<BillingRequestReturnDialog request={req} onClose={vi.fn()} />);
    const confirm = screen.getByTestId("billing-return-confirm");
    expect(confirm).toBeDisabled();
    await user.type(screen.getByTestId("billing-return-reason"), "   ");
    expect(confirm).toBeDisabled();
    await user.type(screen.getByTestId("billing-return-reason"), "Falta el NIT del cliente ");
    await user.click(confirm);
    expect(h.returnRequest).toHaveBeenCalledWith(
      { requestId: "r1", reason: "Falta el NIT del cliente", woId: "wo-1" },
      expect.anything(),
    );
  });
});
