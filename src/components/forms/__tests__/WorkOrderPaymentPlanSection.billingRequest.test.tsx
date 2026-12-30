import React from "react";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Solicitud de Facturacion (plan §6.1): la fila de la cuota en el plan de pagos del gerente.
// El modal se prueba aparte (BillingRequestDialog.test.tsx); aca es un doble que expone a que
// cuota se abrio.

vi.mock("@/components/forms/DateField", () => ({
  DateField: ({
    value,
    onChange,
    testId,
    minDate,
  }: {
    value: string;
    onChange: (v: string) => void;
    testId?: string;
    minDate?: string;
  }) => (
    <input type="date" data-testid={testId} min={minDate} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
}));

const h = vi.hoisted(() => ({
  requests: [] as unknown[],
  events: [] as unknown[],
  withdraw: vi.fn(),
  recordConfirmation: vi.fn(),
  updateStatus: vi.fn(),
}));

vi.mock("@/hooks/useBillingRequests", () => ({
  useBillingRequests: () => ({ data: h.requests }),
  useBillingRequestPreview: () => ({ data: undefined, error: null, isFetching: false }),
}));

vi.mock("@/components/forms/BillingRequestDialog", () => ({
  BillingRequestSubmitDialog: ({
    target,
    lastRequest,
  }: {
    target: {
      installmentId: string;
      number: number;
      expectedInvoiceDate: string | null;
      newInvoiceDate?: string;
      paymentDays?: number;
    } | null;
    lastRequest: { status: string } | null;
  }) =>
    target ? (
      <div
        data-testid="submit-dialog"
        data-installment={target.installmentId}
        data-expected={target.expectedInvoiceDate ?? ""}
        data-new-date={target.newInvoiceDate ?? ""}
        data-payment-days={target.paymentDays ?? ""}
        data-last-status={lastRequest?.status ?? ""}
      />
    ) : null,
  BillingRequestViewDialog: ({ request, actions }: { request: { request_id: string } | null; actions?: React.ReactNode }) =>
    request ? <div data-testid="view-dialog" data-request={request.request_id}>{actions}</div> : null,
  BillingRequestViewHeading: ({ request }: { request: { request_id: string } }) => <h2>{request.request_id}</h2>,
  BillingRequestViewBody: ({ request }: { request: { request_id: string } }) => (
    <div data-testid="history-request-body" data-request={request.request_id} />
  ),
  BillingRequestReturnDialog: ({ request }: { request: { request_id: string } | null }) =>
    request ? <div data-testid="return-dialog" data-request={request.request_id} /> : null,
}));

vi.mock("@/hooks/mutations", () => ({
  useUpdateInstallmentStatus: () => ({ mutate: h.updateStatus, isPending: false }),
  useUpdateCollectionDate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateInstallmentExchangeRate: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useRescheduleInstallment: () => ({ mutate: vi.fn(), isPending: false }),
  useRecordInstallmentConfirmation: () => ({ mutate: h.recordConfirmation, isPending: false }),
  useAddInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useEditInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateExpenseReimbursementRow: () => ({ mutate: vi.fn(), isPending: false }),
  useSetExpenseReimbursementAmount: () => ({ mutate: vi.fn(), isPending: false }),
  useAddInstallmentAdjustment: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteInstallmentAdjustment: () => ({ mutate: vi.fn(), isPending: false }),
  useSetInstallmentCurrency: () => ({ mutate: vi.fn(), isPending: false }),
  useSubmitBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useWithdrawBillingRequest: () => ({ mutate: h.withdraw, isPending: false }),
}));

vi.mock("@/hooks/useClientContacts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useClientContacts")>();
  return { ...real, useWorkOrderClientContacts: () => ({ data: [] }) };
});
vi.mock("@/hooks/useInstallmentNotes", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentNotes")>();
  return { ...real, useInstallmentNotes: () => ({ data: [] }) };
});
vi.mock("@/hooks/useInstallmentEvents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentEvents")>();
  return { ...real, useInstallmentEvents: () => ({ data: h.events }) };
});
vi.mock("@/hooks/useInstallmentAdjustments", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentAdjustments")>();
  return { ...real, useInstallmentAdjustments: () => ({ data: [] }) };
});
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useExchangeRate", () => ({ useLatestExchangeRate: () => ({ data: null }) }));

vi.mock("@/components/ui/select", () => ({
  Select: ({ children, onValueChange }: { children?: React.ReactNode; onValueChange?: (v: string) => void }) => (
    <select data-testid="select" onChange={(e) => onValueChange?.(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children, disabled }: { value?: string; children?: React.ReactNode; disabled?: boolean }) => (
    <option value={value} disabled={disabled}>{children}</option>
  ),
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

vi.mock("@/components/ui/numeric-input", () => ({
  NumericInput: ({ value, "data-testid": testId }: { value?: number | string; "data-testid"?: string }) => (
    <input type="number" data-testid={testId} value={value} readOnly />
  ),
}));

beforeAll(() => {
  class MockResizeObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = MockResizeObserver;
  (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = vi.fn();
});

import { WorkOrderPaymentPlanSection } from "../WorkOrderPaymentPlanSection";
import type { PaymentInstallmentInput } from "@/types/workOrderPaymentPlan";

function dayOffset(n: number): string {
  const todayStr = new Intl.DateTimeFormat("en-CA", { timeZone: "America/La_Paz" }).format(new Date());
  const d = new Date(`${todayStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function installment(over: Partial<PaymentInstallmentInput> = {}): PaymentInstallmentInput {
  return {
    installment_id: "inst-1",
    plan_id: "plan-1",
    wo_id: "wo-1",
    installment_number: 1,
    agreed_invoice_date: dayOffset(3),
    agreed_payment_date: dayOffset(63),
    collection_invoice_date: null,
    collection_payment_date: null,
    payment_date_actual: null,
    percentage: 100,
    amount: 1000,
    status: "Pending",
    invoice_exchange_rate: null,
    payment_exchange_rate: null,
    ...over,
  };
}

function request(status: string, over: Record<string, unknown> = {}) {
  return {
    request_id: `req-${status}`,
    installment_id: "inst-1",
    wo_id: "wo-1",
    version: 1,
    status,
    glosa: "Glosa",
    sent_at: "2026-12-21T14:00:00Z",
    close_reason: status === "devuelta" ? "Falta el NIT" : null,
    closer: null,
    ...over,
  };
}

function renderSection(over: Record<string, unknown> = {}) {
  const props = {
    woId: "wo-1",
    currency: "BOB" as const,
    feeWithTax: 1000,
    plan: { wo_id: "wo-1", exchange_rate: null, payment_days: 60, exchange_rate_mode: "fijo" },
    installments: [installment()],
    isEditable: false,
    isStatusEditable: false,
    isAdminDateEditable: false,
    canEditPaymentPlan: true,
    woApproved: true,
    onPlanChange: vi.fn(),
    onInstallmentsChange: vi.fn(),
    ...over,
  };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <WorkOrderPaymentPlanSection {...(props as React.ComponentProps<typeof WorkOrderPaymentPlanSection>)} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.requests = [];
  h.events = [];
  h.withdraw.mockReset();
  h.recordConfirmation.mockReset();
  h.updateStatus.mockReset();
});

describe("Solicitud de Facturacion en la fila de la cuota", () => {
  it("con la OT aprobada, confirmar abre el modal con la fecha vigente y no confirma por su cuenta", () => {
    renderSection();
    expect(screen.queryByText("workOrders.paymentPlan.confirmYes")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("billing-request-confirm-0"));
    const dialog = screen.getByTestId("submit-dialog");
    expect(dialog).toHaveAttribute("data-installment", "inst-1");
    expect(dialog).toHaveAttribute("data-expected", dayOffset(3));
    expect(h.recordConfirmation).not.toHaveBeenCalled();
  });

  it("con la OT sin aprobar se confirma como antes, sin solicitud", () => {
    renderSection({ woApproved: false });
    expect(screen.queryByTestId("billing-request-confirm-0")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("workOrders.paymentPlan.confirmYes"));
    expect(h.recordConfirmation).toHaveBeenCalledWith(expect.objectContaining({ confirmed: true }));
  });

  it("una cuota exenta (P9) no ofrece la solicitud", () => {
    renderSection({
      installments: [installment({ billing_request_exempt: true, confirmation_status: "confirmada" })],
    });
    expect(screen.queryByTestId("billing-request-send-0")).not.toBeInTheDocument();
    expect(screen.queryByTestId("billing-request-confirm-0")).not.toBeInTheDocument();
  });

  it("confirmada sin solicitud (confirmada antes de aprobar la OT) ofrece solicitar facturación", () => {
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    expect(screen.getByTestId("billing-request-send-0")).toHaveTextContent("workOrders.billingRequest.request");
  });

  it("enviada: chip, retirar, y reprogramar / no confirma apagados con tooltip (D12)", () => {
    h.requests = [request("enviada")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    expect(screen.getByTestId("billing-request-chip-0")).toHaveTextContent("workOrders.billingRequest.chip_enviada");
    expect(screen.queryByTestId("billing-request-send-0")).not.toBeInTheDocument();
    const locked = screen.getByTestId("billing-request-reschedule-locked-0");
    expect(locked).toHaveAttribute("title", "workOrders.billingRequest.lockedTooltip");
    expect(within(locked).getByRole("button")).toBeDisabled();
    expect(screen.getByText("workOrders.paymentPlan.confirmNo").closest("button")).toBeDisabled();

    fireEvent.click(screen.getByTestId("billing-request-chip-0"));
    expect(screen.getByTestId("view-dialog")).toHaveAttribute("data-request", "req-enviada");
  });

  it("retirar: el motivo es opcional y viaja tecleado", async () => {
    const user = userEvent.setup();
    h.requests = [request("enviada")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    await user.click(screen.getByTestId("billing-request-withdraw-0"));
    await user.type(screen.getByTestId("billing-withdraw-reason"), "Cambia la fecha");
    await user.click(screen.getByTestId("billing-withdraw-confirm"));
    expect(h.withdraw).toHaveBeenCalledWith(
      { requestId: "req-enviada", reason: "Cambia la fecha", woId: "wo-1" },
      expect.anything(),
    );
  });

  it("devuelta: chip con el motivo y 'Corregir y reenviar' abre el modal con el envío anterior", () => {
    h.requests = [request("devuelta")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    expect(screen.getByTestId("billing-request-chip-0")).toHaveTextContent("workOrders.billingRequest.chip_devuelta");
    const resend = screen.getByTestId("billing-request-send-0");
    expect(resend).toHaveTextContent("workOrders.billingRequest.fixAndResend");
    fireEvent.click(resend);
    expect(screen.getByTestId("submit-dialog")).toHaveAttribute("data-last-status", "devuelta");
    // Sin solicitud enviada, reprogramar vuelve a estar disponible.
    expect(screen.queryByTestId("billing-request-reschedule-locked-0")).not.toBeInTheDocument();
  });

  it("retirada: ofrece reenviar", () => {
    h.requests = [request("retirada")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    expect(screen.getByTestId("billing-request-send-0")).toHaveTextContent("workOrders.billingRequest.resend");
  });

  it("quien no es gerente ve el chip pero no las acciones", () => {
    h.requests = [request("enviada")];
    renderSection({ canEditPaymentPlan: false, installments: [installment({ confirmation_status: "confirmada" })] });
    expect(screen.getByTestId("billing-request-chip-0")).toBeInTheDocument();
    expect(screen.queryByTestId("billing-request-withdraw-0")).not.toBeInTheDocument();
  });

  it("el historial es una línea de tiempo: cada envío con su número, su estado y su solicitud", () => {
    h.requests = [request("devuelta"), request("enviada", { request_id: "req-2", version: 2 })];
    const ev = (event_id: string, seq: number, action: string, reason: string | null = null) => ({
      event_id, seq, installment_id: "inst-1", wo_id: "wo-1", action,
      from_status: null, to_status: null, old_date: null, new_date: null, amount: null, currency: null,
      reason, actor_staff_id: null, created_at: `2026-12-21T1${seq}:00:00Z`,
    });
    // La bitácora llega de la más vieja a la más nueva; el diálogo la muestra al revés.
    h.events = [
      ev("e1", 1, "billing_request_sent"),
      ev("e2", 2, "billing_request_returned", "Falta el NIT"),
      ev("e3", 3, "billing_request_sent"),
    ];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    fireEvent.click(screen.getByText(/workOrders.paymentPlan.historyCount/));
    const timeline = screen.getByTestId("installment-history");
    expect(within(timeline).getAllByText("workOrders.billingRequest.historySent")).toHaveLength(2);
    // Envío 2 (enviada), la devolución del envío 1 y el envío 1 (devuelta).
    expect(within(timeline).getAllByText("workOrders.billingRequest.historyVersion")).toHaveLength(3);
    expect(within(timeline).getByText("Falta el NIT")).toBeInTheDocument();
    const views = within(timeline).getAllByText("workOrders.billingRequest.viewAction");
    expect(views).toHaveLength(2);
    fireEvent.click(views[1]);
    // Un solo modal: el historial cambia su contenido por la solicitud, sin abrir otro.
    expect(screen.getByTestId("history-request-body")).toHaveAttribute("data-request", "req-devuelta");
    expect(screen.queryByTestId("view-dialog")).not.toBeInTheDocument();
    expect(screen.queryByTestId("installment-history")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("billing-request-back"));
    expect(screen.getByTestId("installment-history")).toBeInTheDocument();
  });

  it("Cobranzas puede devolver desde la solicitud abierta en el historial", () => {
    h.requests = [request("enviada")];
    h.events = [{
      event_id: "e1", seq: 1, installment_id: "inst-1", wo_id: "wo-1", action: "billing_request_sent",
      from_status: null, to_status: null, old_date: null, new_date: null, amount: null, currency: null,
      reason: null, actor_staff_id: null, created_at: "2026-12-21T14:00:00Z",
    }];
    renderSection({ canEditPaymentPlan: false, isStatusEditable: true, installments: [installment({ confirmation_status: "confirmada" })] });
    fireEvent.click(screen.getByText(/workOrders.paymentPlan.historyCount/));
    fireEvent.click(within(screen.getByTestId("installment-history")).getByText("workOrders.billingRequest.viewAction"));
    fireEvent.click(screen.getByTestId("billing-request-return"));
    expect(screen.getByTestId("return-dialog")).toHaveAttribute("data-request", "req-enviada");
    expect(screen.queryByTestId("history-request-body")).not.toBeInTheDocument();
  });

  it("Ver solicitud desde la fila abre su propio modal, sin volver", () => {
    h.requests = [request("enviada")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    fireEvent.click(screen.getByTestId("billing-request-chip-0"));
    expect(screen.getByTestId("view-dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("billing-request-back")).not.toBeInTheDocument();
  });
});

describe("Solicitud de Facturacion: Cobranzas en la OT (Fase 3)", () => {
  // Cobranzas: puede cambiar el estado (isStatusEditable) pero no gestiona el plan.
  const cobranzas = { canEditPaymentPlan: false, isStatusEditable: true };

  const invoicedOption = () =>
    Array.from(screen.getByTestId("select").querySelectorAll("option")).find((o) => o.value === "Invoiced")!;

  it("sin solicitud enviada, 'Facturado' está apagado y dice por qué (D17)", () => {
    renderSection({ ...cobranzas, installments: [installment({ confirmation_status: "confirmada" })] });
    expect(invoicedOption()).toBeDisabled();
    expect(invoicedOption().textContent).toContain("workOrders.billingRequest.invoiceNeedsRequestShort");
  });

  it("el admin factura sin solicitud", () => {
    renderSection({ ...cobranzas, isAdminViewer: true });
    expect(invoicedOption()).toBeEnabled();
  });

  it("con la cuota exenta 'Facturado' queda habilitado", () => {
    renderSection({ ...cobranzas, installments: [installment({ billing_request_exempt: true })] });
    expect(invoicedOption()).toBeEnabled();
  });

  it("sin el permiso nuevo, elegir 'Facturado' con la solicitud enviada también abre la solicitud", () => {
    h.requests = [request("enviada")];
    renderSection({ ...cobranzas, installments: [installment({ confirmation_status: "confirmada" })] });
    fireEvent.change(screen.getByTestId("select"), { target: { value: "Invoiced" } });
    expect(screen.getByTestId("view-dialog")).toHaveAttribute("data-request", "req-enviada");
    expect(screen.getByTestId("billing-request-return")).toBeInTheDocument();
  });

  it("con la solicitud enviada: Devolver abre el motivo", () => {
    h.requests = [request("enviada")];
    renderSection({ ...cobranzas, installments: [installment({ confirmation_status: "confirmada" })] });
    expect(invoicedOption()).toBeEnabled();
    fireEvent.click(screen.getByTestId("billing-request-chip-0"));
    fireEvent.click(screen.getByTestId("billing-request-return"));
    expect(screen.getByTestId("return-dialog")).toHaveAttribute("data-request", "req-enviada");
  });

  it("Registrar facturada abre el diálogo de siempre con el TC de la solicitud (modo variable)", () => {
    h.requests = [request("enviada", { currency: "USD", exchange_rate: 6.96, rate_date: "2026-12-19" })];
    renderSection({
      ...cobranzas,
      currency: "USD",
      plan: { wo_id: "wo-1", exchange_rate: 6.97, payment_days: 60, exchange_rate_mode: "variable" },
      installments: [installment({ confirmation_status: "confirmada" })],
    });
    fireEvent.click(screen.getByTestId("billing-request-chip-0"));
    fireEvent.click(screen.getByTestId("billing-request-invoice"));
    expect(screen.getByText("workOrders.paymentPlan.confirmInvoicedTitle")).toBeInTheDocument();
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(6.96);
  });

  // Facturar sin solicitud (docs/plan-facturar-sin-solicitud.md): con el permiso, 'Facturado' se
  // ofrece aunque falte la solicitud, y el diálogo pide el motivo.
  describe("con el permiso de facturar sin solicitud", () => {
    const conPermiso = {
      ...cobranzas,
      canInvoiceWithoutRequest: true,
      billingContext: { clientName: "ACME SRL", engagementCode: "2027.111.001" },
    };

    it("'Facturado' queda habilitado y dice que es sin solicitud", () => {
      renderSection({ ...conPermiso, installments: [installment({ confirmation_status: "confirmada" })] });
      expect(invoicedOption()).toBeEnabled();
      expect(invoicedOption().textContent).toContain("workOrders.billingRequest.invoiceWithoutRequestShort");
    });

    it("el diálogo muestra el aviso y los datos, y exige el motivo tecleado", async () => {
      const user = userEvent.setup();
      renderSection({ ...conPermiso, installments: [installment({ confirmation_status: "confirmada" })] });
      fireEvent.change(screen.getByTestId("select"), { target: { value: "Invoiced" } });
      expect(screen.getByText("workOrders.billingRequest.withoutRequestTitle")).toBeInTheDocument();
      const block = screen.getByTestId("without-request-block");
      expect(within(block).getByText("ACME SRL")).toBeInTheDocument();
      expect(within(block).getByText("2027.111.001")).toBeInTheDocument();
      const confirm = screen.getByTestId("confirm-status-change");
      expect(confirm).toBeDisabled();
      await user.type(screen.getByTestId("without-request-reason"), "   ");
      expect(confirm).toBeDisabled();
      await user.clear(screen.getByTestId("without-request-reason"));
      await user.type(screen.getByTestId("without-request-reason"), " Gerente de viaje ");
      expect(confirm).toBeEnabled();
      await user.click(confirm);
      expect(h.updateStatus).toHaveBeenCalledWith(
        expect.objectContaining({ newStatus: "Invoiced", withoutRequestReason: "Gerente de viaje" }),
      );
    });

    it("DEC-B1: en USD muestra el equivalente al centavo y conserva el aviso y el motivo", () => {
      renderSection({
        ...conPermiso,
        currency: "USD",
        plan: { wo_id: "wo-1", exchange_rate: 11.74, payment_days: 60, exchange_rate_mode: "fijo" },
        installments: [installment({ amount: 11.25, confirmation_status: "confirmada", invoice_exchange_rate: 11.74 })],
      });
      fireEvent.change(screen.getByTestId("select"), { target: { value: "Invoiced" } });
      expect(screen.getByTestId("status-change-amount-bob")).toHaveTextContent("BOB 132,08");
      expect(screen.getByTestId("without-request-block")).toHaveClass("border-warning/50");
      expect(screen.getByTestId("confirm-status-change")).toBeDisabled();
    });

    it("con la solicitud enviada, elegir 'Facturado' abre primero la solicitud y factura sin motivo", () => {
      h.requests = [request("enviada")];
      renderSection({ ...conPermiso, installments: [installment({ confirmation_status: "confirmada" })] });
      expect(invoicedOption().textContent).not.toContain("workOrders.billingRequest.invoiceWithoutRequestShort");
      fireEvent.change(screen.getByTestId("select"), { target: { value: "Invoiced" } });
      // No salta directo al diálogo de facturar: primero la solicitud que mandó el gerente.
      expect(screen.getByTestId("view-dialog")).toHaveAttribute("data-request", "req-enviada");
      expect(screen.queryByText("workOrders.paymentPlan.confirmInvoicedTitle")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("billing-request-invoice"));
      expect(screen.queryByTestId("view-dialog")).not.toBeInTheDocument();
      expect(screen.getByText("workOrders.paymentPlan.confirmInvoicedTitle")).toBeInTheDocument();
      expect(screen.queryByTestId("without-request-block")).not.toBeInTheDocument();
    });

    it("con la solicitud devuelta también se puede facturar sin ella", () => {
      h.requests = [request("devuelta")];
      renderSection({ ...conPermiso, installments: [installment({ confirmation_status: "confirmada" })] });
      fireEvent.change(screen.getByTestId("select"), { target: { value: "Invoiced" } });
      expect(screen.getByTestId("without-request-block")).toBeInTheDocument();
    });
  });

  it("el historial marca la facturación sin solicitud con su motivo", () => {
    h.events = [{
      event_id: "e1", seq: 1, installment_id: "inst-1", wo_id: "wo-1", action: "status_change",
      from_status: "Pending", to_status: "Invoiced", old_date: null, new_date: null, amount: null, currency: null,
      reason: "Gerente de viaje", actor_staff_id: null, created_at: "2026-12-21T14:00:00Z",
    }];
    renderSection({ ...cobranzas, installments: [installment({ status: "Invoiced", confirmation_status: "confirmada" })] });
    fireEvent.click(screen.getByText(/workOrders.paymentPlan.historyCount/));
    const timeline = screen.getByTestId("installment-history");
    expect(within(timeline).getByText("workOrders.paymentPlan.historyInvoicedWithoutRequest")).toBeInTheDocument();
    expect(within(timeline).getByText("Gerente de viaje")).toBeInTheDocument();
  });

  it("el diálogo muestra el monto de la cuota y, en USD, su equivalente en Bs con el TC del diálogo", () => {
    h.requests = [request("enviada", { currency: "USD", exchange_rate: 6.96, rate_date: "2026-12-19" })];
    renderSection({
      ...cobranzas,
      currency: "USD",
      plan: { wo_id: "wo-1", exchange_rate: 6.97, payment_days: 60, exchange_rate_mode: "variable" },
      installments: [installment({ confirmation_status: "confirmada" })],
    });
    fireEvent.click(screen.getByTestId("billing-request-chip-0"));
    fireEvent.click(screen.getByTestId("billing-request-invoice"));
    expect(screen.getByTestId("status-change-summary")).toHaveTextContent("workOrders.paymentPlan.dialogInstallmentOf");
    expect(screen.getByTestId("status-change-amount")).toHaveTextContent("USD 1,000.00");
    expect(screen.getByTestId("status-change-amount-bob")).toHaveTextContent("BOB 6.960,00");
    expect(screen.getByText("workOrders.paymentPlan.dialogAmountBobInvoice")).toBeInTheDocument();
    expect(screen.queryByTestId("status-change-amount-adjusted")).not.toBeInTheDocument();
  });

  it("en Bs el diálogo muestra el monto sin equivalente", () => {
    renderSection({ ...cobranzas, isAdminViewer: true });
    fireEvent.change(screen.getByTestId("select"), { target: { value: "Invoiced" } });
    expect(screen.getByTestId("status-change-amount")).toHaveTextContent("BOB 1.000,00");
    expect(screen.queryByTestId("status-change-amount-bob")).not.toBeInTheDocument();
  });

  it("el gerente no ve Devolver ni Registrar facturada", () => {
    h.requests = [request("enviada")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    fireEvent.click(screen.getByTestId("billing-request-chip-0"));
    expect(screen.queryByTestId("billing-request-return")).not.toBeInTheDocument();
    expect(screen.queryByTestId("billing-request-invoice")).not.toBeInTheDocument();
  });
});

describe("Seguimiento de cuotas: franja y resumen", () => {
  const cobranzas = { canEditPaymentPlan: false, isStatusEditable: true };
  const next = () => screen.getByTestId("installment-flow-next-0").textContent;
  const tile = (key: string) => screen.getByTestId(`installment-flow-tile-${key}`).textContent;

  it("gerente con la fecha encima: le toca confirmar, y el botón vive en la franja", () => {
    renderSection();
    const strip = screen.getByTestId("installment-flow-0");
    expect(strip).toContainElement(screen.getByTestId("billing-request-confirm-0"));
    expect(next()).toContain("workOrders.paymentPlan.flow.ownerYou");
    expect(next()).toContain("workOrders.paymentPlan.flow.next_confirm");
    expect(screen.getByTestId("installment-flow-mine")).toHaveTextContent("workOrders.paymentPlan.flow.mineCount");
    expect(tile("toConfirm")).toContain("1");
  });

  it("devuelta: el gerente ve el motivo en la franja y la cuenta en Devueltas", () => {
    h.requests = [request("devuelta")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    expect(next()).toContain("workOrders.paymentPlan.flow.next_fix_request");
    expect(next()).toContain("workOrders.paymentPlan.flow.returnReason");
    expect(tile("returned")).toContain("1");
  });

  it("enviada vista por el gerente: le toca a Cobranzas, nada pendiente de su parte", () => {
    h.requests = [request("enviada")];
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    expect(next()).toContain("workOrders.paymentPlan.flow.owner_collections");
    expect(screen.getByTestId("installment-flow-mine")).toHaveTextContent("workOrders.paymentPlan.flow.mineNone");
  });

  it("enviada vista por Cobranzas: le toca facturar", () => {
    h.requests = [request("enviada")];
    renderSection({ ...cobranzas, installments: [installment({ confirmation_status: "confirmada" })] });
    expect(next()).toContain("workOrders.paymentPlan.flow.ownerYou");
    expect(next()).toContain("workOrders.paymentPlan.flow.next_invoice");
    expect(tile("toInvoice")).toContain("1");
  });

  it("exenta: la etapa de solicitud no aplica", () => {
    renderSection({ installments: [installment({ billing_request_exempt: true, confirmation_status: "confirmada" })] });
    const step = screen.getByTestId("installment-flow-0").querySelector('[data-step="request"]');
    expect(step).toHaveAttribute("data-state", "skip");
  });

  it("con la OT sin aprobar no hay resumen ni etapas", () => {
    renderSection({ woApproved: false });
    expect(screen.queryByTestId("installment-flow-summary")).not.toBeInTheDocument();
    expect(screen.queryByTestId("installment-flow-next-0")).not.toBeInTheDocument();
  });
});

// 2026-12-22 (reporte de Cobranzas): el SIAT no emite facturas con fecha anterior. Confirmar una cuota
// con la fecha de facturación vencida pide antes la fecha real, de hoy en adelante.
describe("Fecha de facturación vencida", () => {
  const vencida = () => installment({ agreed_invoice_date: dayOffset(-8), agreed_payment_date: dayOffset(52) });

  it("el gerente no confirma la fecha pasada: primero indica la fecha real y sigue a la solicitud con ella", () => {
    renderSection({ installments: [vencida()] });
    fireEvent.click(screen.getByTestId("billing-request-confirm-0"));
    expect(screen.queryByTestId("submit-dialog")).not.toBeInTheDocument();
    expect(screen.getByText("workOrders.paymentPlan.pastDateTitle")).toBeInTheDocument();

    const field = screen.getByTestId("past-date-value");
    expect(field).toHaveAttribute("min", dayOffset(0));
    const continuar = screen.getByTestId("past-date-continue");
    expect(continuar).toBeDisabled();
    fireEvent.change(field, { target: { value: dayOffset(-1) } });
    expect(continuar).toBeDisabled();
    fireEvent.change(field, { target: { value: dayOffset(2) } });
    fireEvent.click(continuar);

    const dialog = screen.getByTestId("submit-dialog");
    expect(dialog).toHaveAttribute("data-expected", dayOffset(-8));
    expect(dialog).toHaveAttribute("data-new-date", dayOffset(2));
    expect(dialog).toHaveAttribute("data-payment-days", "60");
    expect(h.recordConfirmation).not.toHaveBeenCalled();
  });

  it("sin solicitud (OT sin aprobar) confirma con la fecha real", () => {
    renderSection({ installments: [vencida()], woApproved: false });
    fireEvent.click(screen.getByTestId("installment-confirm-0"));
    expect(h.recordConfirmation).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("past-date-value"), { target: { value: dayOffset(0) } });
    fireEvent.click(screen.getByTestId("past-date-continue"));
    expect(h.recordConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ confirmed: true, expectedInvoiceDate: dayOffset(-8), newInvoiceDate: dayOffset(0) }),
    );
  });

  it("con la fecha vigente de hoy en adelante no pregunta nada", () => {
    renderSection();
    fireEvent.click(screen.getByTestId("billing-request-confirm-0"));
    expect(screen.queryByText("workOrders.paymentPlan.pastDateTitle")).not.toBeInTheDocument();
    expect(screen.getByTestId("submit-dialog")).toHaveAttribute("data-new-date", "");
  });

  it("el admin queda libre: confirma la fecha vigente aunque haya pasado", () => {
    renderSection({ installments: [vencida()], isAdminViewer: true });
    fireEvent.click(screen.getByTestId("billing-request-confirm-0"));
    expect(screen.queryByText("workOrders.paymentPlan.pastDateTitle")).not.toBeInTheDocument();
    expect(screen.getByTestId("submit-dialog")).toHaveAttribute("data-new-date", "");
  });

  it("reprogramar solo acepta fechas de hoy en adelante", () => {
    renderSection({ installments: [installment({ confirmation_status: "confirmada" })] });
    fireEvent.click(screen.getByText("workOrders.paymentPlan.rescheduleAction"));
    const field = screen.getByTestId("reschedule-date");
    expect(field).toHaveAttribute("min", dayOffset(0));
    expect(screen.getByText("workOrders.paymentPlan.rescheduleMinHint")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("workOrders.paymentPlan.rescheduleReason"), {
      target: { value: "el cliente pidió otra fecha" },
    });
    fireEvent.change(field, { target: { value: dayOffset(-1) } });
    const dialog = screen.getAllByRole("dialog").find((d) => within(d).queryByTestId("reschedule-date"))!;
    const submit = within(dialog).getByRole("button", { name: "workOrders.paymentPlan.rescheduleAction" });
    expect(submit).toBeDisabled();
    fireEvent.change(field, { target: { value: dayOffset(1) } });
    expect(submit).toBeEnabled();
  });
});
