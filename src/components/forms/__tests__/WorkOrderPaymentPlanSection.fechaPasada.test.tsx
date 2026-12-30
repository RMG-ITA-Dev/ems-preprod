import React from "react";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, act, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// conta/fecha_pasada: elegir la fecha real de facturación y de pago en el diálogo de cambio de
// estado, re-sugerir el TC con esa fecha, y mostrar la fecha real encima de la prevista en la
// columna Fecha Pago. Archivo aparte (los de 1028-214 ya pasan de 1000 líneas); los mocks salen
// de WorkOrderPaymentPlanSection.rateFromDate.test.tsx.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}|${JSON.stringify(o)}` : k),
    i18n: { language: "es" },
  }),
}));

const mockUpdateStatus = vi.hoisted(() => vi.fn());
const mockUpdateExchangeRate = vi.hoisted(() => vi.fn());
const saveGate = vi.hoisted(() => ({ next: undefined as ((v: unknown) => Promise<void>) | undefined }));
// Solicitud de Facturacion: sin solicitudes (las cubre WorkOrderPaymentPlanSection.billingRequest.test.tsx).
vi.mock("@/hooks/useBillingRequests", () => ({
  useBillingRequests: () => ({ data: [] }),
  useBillingRequestPreview: () => ({ data: undefined, error: null, isFetching: false }),
}));
vi.mock("@/hooks/mutations", () => ({
  useSubmitBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useWithdrawBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useReturnBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateInstallmentStatus: () => ({ mutate: mockUpdateStatus, isPending: false }),
  useUpdateCollectionDate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  // Los guardados de TC por celda salen por mutateAsync, encolados por celda. `saveGate` deja
  // que un test controle cuándo termina cada guardado.
  useUpdateInstallmentExchangeRate: () => ({
    mutate: mockUpdateExchangeRate,
    mutateAsync: (v: unknown) => {
      mockUpdateExchangeRate(v);
      return saveGate.next ? saveGate.next(v) : Promise.resolve();
    },
    isPending: false,
  }),
  useRescheduleInstallment: () => ({ mutate: vi.fn(), isPending: false }),
  useRecordInstallmentConfirmation: () => ({ mutate: vi.fn(), isPending: false }),
  useAddInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useEditInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateExpenseReimbursementRow: () => ({ mutate: vi.fn(), isPending: false }),
  useSetExpenseReimbursementAmount: () => ({ mutate: vi.fn(), isPending: false }),
  useAddInstallmentAdjustment: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteInstallmentAdjustment: () => ({ mutate: vi.fn(), isPending: false }),
  useSetInstallmentCurrency: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/useClientContacts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useClientContacts")>();
  return { ...real, useWorkOrderClientContacts: () => ({ data: [] }) };
});
vi.mock("@/hooks/useInstallmentNotes", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentNotes")>();
  return { ...real, useInstallmentNotes: () => ({ data: [] }) };
});
// La bitácora: vacía salvo en los tests del historial (Parte B).
const events = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("@/hooks/useInstallmentEvents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentEvents")>();
  return { ...real, useInstallmentEvents: () => ({ data: events.list }) };
});
const adjustments = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("@/hooks/useInstallmentAdjustments", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentAdjustments")>();
  return { ...real, useInstallmentAdjustments: () => ({ data: adjustments.list }) };
});
const mobile = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => mobile.on }));
vi.mock("@/hooks/useExchangeRate", () => ({
  useLatestExchangeRate: () => ({ data: { compra: 11.57, fecha_vigencia: "2026-11-03" } }),
}));

// La RPC exchange_rate_on_detail: cada test decide qué devuelve.
const mockRpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rpcUntyped", () => ({ rpcUntyped: mockRpc }));

const mockToastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: mockToastError, success: vi.fn() } }));

// El calendario real (react-day-picker dentro de un Popover) se prueba aparte en
// RateFromDatePicker.test.tsx. Acá es un botón que "elige" la fecha que el test deje en `pick`.
const pick = vi.hoisted(() => ({ date: "2026-10-11" }));
vi.mock("@/components/forms/RateFromDatePicker", () => ({
  // `loading` se expone como atributo y NO deshabilita el mock: los tests de carrera necesitan
  // poder elegir dos fechas seguidas. Que el componente real se deshabilite lo prueba
  // RateFromDatePicker.test.tsx.
  RateFromDatePicker: ({
    onPick,
    disabled,
    loading,
    testId,
    value,
    minDate,
    maxDate,
    ariaLabel,
  }: {
    onPick: (d: string) => void;
    disabled?: boolean;
    loading?: boolean;
    testId: string;
    value?: string | null;
    minDate?: string;
    maxDate?: string;
    ariaLabel?: string;
  }) => (
    <button
      type="button"
      data-testid={testId}
      data-value={value ?? undefined}
      data-min={minDate}
      data-max={maxDate}
      aria-label={ariaLabel}
      data-loading={loading ? "true" : undefined}
      disabled={disabled}
      onClick={() => onPick(pick.date)}
    >
      pick
    </button>
  ),
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({
    children,
    value,
    disabled,
    onValueChange,
  }: {
    children?: React.ReactNode;
    value?: string;
    disabled?: boolean;
    onValueChange?: (v: string) => void;
  }) => (
    <select
      data-testid="select"
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children, disabled }: { value?: string; children?: React.ReactNode; disabled?: boolean }) => (
    <option value={value} disabled={disabled}>{children}</option>
  ),
  SelectGroup: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectLabel: () => null,
  SelectScrollUpButton: () => null,
  SelectScrollDownButton: () => null,
  SelectSeparator: () => null,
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
  NumericInput: ({
    value,
    onChange,
    onBlur,
    disabled,
    "data-testid": testId,
  }: {
    value?: number | string;
    onChange?: (val: number) => void;
    onBlur?: () => void;
    disabled?: boolean;
    "data-testid"?: string;
  }) => (
    <input
      data-testid={testId ?? "numeric-input"}
      type="number"
      value={value}
      onChange={(e) => onChange?.(Number(e.target.value))}
      onBlur={onBlur}
      disabled={disabled}
    />
  ),
}));

beforeAll(() => {
  class MockResizeObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  (globalThis as any).ResizeObserver = MockResizeObserver;
  (Element.prototype as any).scrollIntoView = vi.fn();
});

import { WorkOrderPaymentPlanSection } from "../WorkOrderPaymentPlanSection";
import type { PaymentInstallmentInput, PaymentInstallmentStatus, PaymentPlanInput } from "@/types/workOrderPaymentPlan";

const makeQC = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

let idSeq = 0;
function makeInstallment(overrides: Partial<PaymentInstallmentInput> = {}): PaymentInstallmentInput {
  return {
    installment_id: `inst-${++idSeq}`,
    plan_id: "plan-1",
    wo_id: "wo-1",
    installment_number: 1,
    agreed_invoice_date: null,
    agreed_payment_date: null,
    collection_invoice_date: null,
    collection_payment_date: null,
    payment_date_actual: null,
    percentage: 100,
    amount: 1000,
    status: "Pending" as PaymentInstallmentStatus,
    // Ya sincronizados con el TC del plan: así los efectos de autocompletado no disparan al
    // montar y no ensucian los espías.
    invoice_exchange_rate: 6.96,
    payment_exchange_rate: 6.96,
    ...overrides,
  };
}

function makePlan(overrides: Partial<PaymentPlanInput> = {}): PaymentPlanInput {
  return { plan_id: "plan-1", wo_id: "wo-1", exchange_rate: 6.96, payment_days: 30, exchange_rate_mode: "fijo", ...overrides };
}

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    woId: "wo-1",
    currency: "USD" as const,
    feeWithTax: 1000,
    plan: makePlan(),
    installments: [makeInstallment()],
    isEditable: true,
    isStatusEditable: true,
    isAdminDateEditable: false,
    canEditPaymentPlan: true,
    onPlanChange: vi.fn(),
    onInstallmentsChange: vi.fn(),
    ...overrides,
  };
}

function renderSection(overrides: Record<string, unknown> = {}) {
  const props = baseProps(overrides);
  const utils = render(
    <QueryClientProvider client={makeQC()}>
      <WorkOrderPaymentPlanSection {...(props as any)} />
    </QueryClientProvider>,
  );
  return { ...utils, props };
}

// Una página real guarda las cuotas en estado y las devuelve como prop. Sin esto, lo que
// cambia onInstallmentsChange no llega a la pantalla.
function renderStateful(overrides: Record<string, unknown> = {}) {
  const qc = makeQC();
  const onInstallmentsChange = vi.fn();
  function Harness() {
    const initial = baseProps(overrides);
    const [installments, setInstallments] = React.useState(initial.installments as PaymentInstallmentInput[]);
    return (
      <WorkOrderPaymentPlanSection
        {...(initial as any)}
        installments={installments}
        onInstallmentsChange={(next: PaymentInstallmentInput[]) => {
          onInstallmentsChange(next);
          setInstallments(next);
        }}
      />
    );
  }
  render(
    <QueryClientProvider client={qc}>
      <Harness />
    </QueryClientProvider>,
  );
  return { onInstallmentsChange };
}

const rateRow = (compra: number, fecha_vigencia: string) => ({ data: [{ compra, fecha_vigencia }], error: null });
const noRate = { data: [], error: null };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}


beforeEach(() => {
  mockRpc.mockReset();
  mockToastError.mockReset();
  mockUpdateStatus.mockReset();
  mockUpdateExchangeRate.mockReset();
  pick.date = "2026-10-11";
  events.list = [];
  adjustments.list = [];
  saveGate.next = undefined;
  mobile.on = false;
  // Solo se falsea Date (waitFor necesita temporizadores reales). 11:00 en La Paz del 09/12/2026.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-09T15:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

const variable = makePlan({ exchange_rate_mode: "variable" });
const DESC_INVOICED = (date: string) => `workOrders.paymentPlan.confirmInvoicedDesc|${JSON.stringify({ date })}`;
const DESC_COMPLETED = (date: string) => `workOrders.paymentPlan.confirmCompletedDesc|${JSON.stringify({ date })}`;

// Abre el diálogo de cambio de estado de la fila `rowIdx` hacia `status`.
const openStatusDialog = (status: PaymentInstallmentStatus, rowIdx = 0) => {
  const selects = screen
    .getAllByTestId("select")
    .filter((el) => Array.from((el as HTMLSelectElement).options).some((o) => o.value === status));
  fireEvent.change(selects[rowIdx], { target: { value: status } });
};
const confirm = () => fireEvent.click(screen.getByTestId("confirm-status-change"));
const pickTransition = (date: string) => {
  pick.date = date;
  fireEvent.click(screen.getByTestId("transition-date"));
};
const facturada = (over: Partial<PaymentInstallmentInput> = {}) =>
  makeInstallment({
    status: "Invoiced",
    collection_invoice_date: "2026-11-13",
    collection_payment_date: "2026-12-13",
    ...over,
  });
const filaGastos = (over: Record<string, unknown> = {}) =>
  makeInstallment({
    installment_id: "g-1",
    installment_number: 3,
    percentage: 0,
    amount: 574.71,
    installment_type: "expense_reimbursement",
    currency: "BOB",
    net_amount: 500,
    ...over,
  } as Partial<PaymentInstallmentInput>);

describe("conta/fecha_pasada — selector de la fecha real en el diálogo", () => {
  it("FP1: facturar muestra el selector con hoy (La Paz) por defecto, tope hoy y sin mínimo", () => {
    renderSection();
    openStatusDialog("Invoiced");
    const picker = screen.getByTestId("transition-date");
    expect(picker).toHaveAttribute("data-value", "2026-12-09");
    expect(picker).toHaveAttribute("data-max", "2026-12-09");
    expect(picker).not.toHaveAttribute("data-min");
    expect(picker).toHaveAttribute("aria-label", "workOrders.paymentPlan.transitionInvoiceDateLabel");
    expect(screen.getByText(DESC_INVOICED("09/12/2026"))).toBeInTheDocument();
  });

  it("FP2: elegir una fecha pasada y confirmar manda esa fecha de factura (no la de hoy)", () => {
    const { props } = renderSection();
    openStatusDialog("Invoiced");
    pickTransition("2026-11-13");
    expect(screen.getByText(DESC_INVOICED("13/11/2026"))).toBeInTheDocument();

    confirm();

    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ newStatus: "Invoiced", prevStatus: "Pending", invoiceDate: "2026-11-13" }),
    );
    // El estado local de la página también lleva la fecha elegida y el vencimiento desde ella.
    expect(props.onInstallmentsChange).toHaveBeenCalledWith([
      expect.objectContaining({ collection_invoice_date: "2026-11-13", collection_payment_date: "2026-12-13" }),
    ]);
  });

  it("FP3: cobrar usa como mínimo la fecha de factura, y manda la fecha de pago elegida", () => {
    renderSection({ installments: [facturada()] });
    openStatusDialog("Completed");
    const picker = screen.getByTestId("transition-date");
    expect(picker).toHaveAttribute("data-min", "2026-11-13");
    expect(picker).toHaveAttribute("data-max", "2026-12-09");
    expect(picker).toHaveAttribute("aria-label", "workOrders.paymentPlan.transitionPaymentDateLabel");

    pickTransition("2026-12-02");
    expect(screen.getByText(DESC_COMPLETED("02/12/2026"))).toBeInTheDocument();
    confirm();

    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ newStatus: "Completed", prevStatus: "Invoiced", paymentDate: "2026-12-02" }),
    );
    expect(mockUpdateStatus.mock.calls[0][0].invoiceDate).toBeUndefined();
  });

  it("FP3b: sin tocar el selector, confirmar manda hoy de La Paz (comportamiento anterior)", () => {
    renderSection();
    openStatusDialog("Invoiced");
    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(expect.objectContaining({ invoiceDate: "2026-12-09" }));
  });

  it("FP3c: Confirmar se deshabilita si la fecha queda fuera de rango (anterior a la factura)", () => {
    renderSection({ installments: [facturada({ collection_invoice_date: "2026-12-20" })] });
    openStatusDialog("Completed");
    // Dato importado con factura 'futura': ninguna fecha válida, la RPC también la rechazaría.
    expect(screen.getByTestId("confirm-status-change")).toBeDisabled();
  });

  it("FP4: mora y vuelta de mora no muestran selector, usan su texto y no mandan fechas", () => {
    const { unmount } = renderSection({ installments: [facturada()] });
    openStatusDialog("Overdue");
    expect(screen.queryByTestId("transition-date")).not.toBeInTheDocument();
    expect(screen.getByText("workOrders.paymentPlan.confirmOverdueDesc")).toBeInTheDocument();
    confirm();
    expect(mockUpdateStatus.mock.calls[0][0].invoiceDate).toBeUndefined();
    expect(mockUpdateStatus.mock.calls[0][0].paymentDate).toBeUndefined();
    unmount();

    mockUpdateStatus.mockReset();
    renderSection({ installments: [facturada({ status: "Overdue" })] });
    openStatusDialog("Invoiced");
    expect(screen.queryByTestId("transition-date")).not.toBeInTheDocument();
    expect(screen.getByText("workOrders.paymentPlan.confirmRestoreInvoicedDesc")).toBeInTheDocument();
    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ newStatus: "Invoiced", prevStatus: "Overdue" }),
    );
    expect(mockUpdateStatus.mock.calls[0][0].invoiceDate).toBeUndefined();
  });
});

describe("conta/fecha_pasada — respeta la Fecha Fact. ya puesta en la columna", () => {
  it("FP16: facturar una cuota Pendiente con Fecha Fact. ya puesta arranca en esa fecha y la manda sin pedirla de nuevo", () => {
    renderSection({ installments: [makeInstallment({ collection_invoice_date: "2026-11-13", collection_payment_date: "2026-12-13" })] });
    openStatusDialog("Invoiced");
    expect(screen.getByTestId("transition-date")).toHaveAttribute("data-value", "2026-11-13");
    expect(screen.getByText(DESC_INVOICED("13/11/2026"))).toBeInTheDocument();

    confirm();

    expect(mockUpdateStatus).toHaveBeenCalledWith(expect.objectContaining({ invoiceDate: "2026-11-13" }));
  });

  it("FP16b: en modo variable, el TC que se propone es el de esa fecha (no el de hoy)", async () => {
    mockRpc.mockResolvedValueOnce(rateRow(11.4, "2026-11-13"));
    renderSection({
      plan: variable,
      installments: [makeInstallment({ collection_invoice_date: "2026-11-13", collection_payment_date: "2026-12-13" })],
    });
    openStatusDialog("Invoiced");

    await waitFor(() => expect(screen.getByTestId("invoice-rate-input")).toHaveValue(11.4));
    expect(mockRpc).toHaveBeenCalledWith("exchange_rate_on_detail", { p_date: "2026-11-13" });
  });

  it("FP16c: una Fecha Fact. futura (dato raro) no se usa: arranca en hoy; cobrar tampoco la toma", () => {
    const { unmount } = renderSection({
      installments: [makeInstallment({ collection_invoice_date: "2026-12-20", collection_payment_date: "2027-01-19" })],
    });
    openStatusDialog("Invoiced");
    expect(screen.getByTestId("transition-date")).toHaveAttribute("data-value", "2026-12-09");
    unmount();

    renderSection({ installments: [facturada()] });
    openStatusDialog("Completed");
    expect(screen.getByTestId("transition-date")).toHaveAttribute("data-value", "2026-12-09");
  });

  it("FP16d: la fila de reembolso de gastos también arranca en su Fecha Fact. si ya la tiene", () => {
    renderSection({
      installments: [],
      expenseRows: [filaGastos({ collection_invoice_date: "2026-11-13", collection_payment_date: "2026-12-13" })],
    });
    openStatusDialog("Invoiced");
    expect(screen.getByTestId("transition-date")).toHaveAttribute("data-value", "2026-11-13");
  });
});

describe("conta/fecha_pasada — TC según la fecha elegida", () => {
  it("FP5: en modo variable, elegir la fecha trae el TC de ese día y lo muestra con su origen", async () => {
    mockRpc.mockResolvedValueOnce(rateRow(11.4, "2026-11-13"));
    renderSection({ plan: variable });
    openStatusDialog("Invoiced");
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(11.57);

    pickTransition("2026-11-13");

    await waitFor(() => expect(screen.getByTestId("invoice-rate-input")).toHaveValue(11.4));
    expect(mockRpc).toHaveBeenCalledWith("exchange_rate_on_detail", { p_date: "2026-11-13" });
    expect(screen.getByTestId("invoice-rate-origin")).toHaveTextContent("workOrders.paymentPlan.rateOriginDate");

    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceDate: "2026-11-13", invoiceExchangeRate: 11.4, invoiceExchangeRateDate: "2026-11-13" }),
    );
  });

  it("FP5b: si la cotización es de un día anterior al elegido, avisa", async () => {
    mockRpc.mockResolvedValueOnce(rateRow(11.4, "2026-11-12"));
    renderSection({ plan: variable });
    openStatusDialog("Invoiced");
    pickTransition("2026-11-14");
    expect(await screen.findByTestId("rate-note-dialog")).toBeInTheDocument();
  });

  it("FP6: modo fijo o cuota en BOB no consultan el TC; en BOB el selector de fecha sí aparece", () => {
    const { unmount } = renderSection(); // fijo
    openStatusDialog("Invoiced");
    pickTransition("2026-11-13");
    expect(mockRpc).not.toHaveBeenCalled();
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(6.96);
    unmount();

    renderSection({ plan: variable, currency: "BOB" });
    openStatusDialog("Invoiced");
    expect(screen.queryByTestId("invoice-rate-input")).not.toBeInTheDocument();
    pickTransition("2026-11-13");
    expect(mockRpc).not.toHaveBeenCalled();
    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(expect.objectContaining({ invoiceDate: "2026-11-13" }));
  });

  it("FP7: un TC tecleado a mano no se pisa al cambiar la fecha", () => {
    renderSection({ plan: variable });
    openStatusDialog("Invoiced");
    fireEvent.change(screen.getByTestId("invoice-rate-input"), { target: { value: "7.3" } });

    pickTransition("2026-11-13");

    expect(mockRpc).not.toHaveBeenCalled();
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(7.3);
  });

  it("FP8: un TC ya capturado en la cuota (factura con fecha de cotización, o TC de pago) no se pisa", () => {
    const { unmount } = renderSection({
      plan: variable,
      installments: [makeInstallment({ invoice_exchange_rate: 6.9, invoice_exchange_rate_date: "2026-10-09" })],
    });
    openStatusDialog("Invoiced");
    pickTransition("2026-11-13");
    expect(mockRpc).not.toHaveBeenCalled();
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(6.9);
    unmount();

    renderSection({ plan: variable, installments: [facturada({ payment_exchange_rate: 7.01 })] });
    openStatusDialog("Completed");
    pickTransition("2026-12-02");
    expect(mockRpc).not.toHaveBeenCalled();
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(7.01);
  });

  it("FP8b: al cobrar sin TC de pago capturado, sí se re-sugiere con la fecha elegida", async () => {
    mockRpc.mockResolvedValueOnce(rateRow(11.5, "2026-12-02"));
    renderSection({ plan: variable, installments: [facturada({ payment_exchange_rate: null })] });
    openStatusDialog("Completed");
    pickTransition("2026-12-02");
    await waitFor(() => expect(screen.getByTestId("invoice-rate-input")).toHaveValue(11.5));
    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ paymentDate: "2026-12-02", paymentExchangeRate: 11.5, paymentExchangeRateDate: "2026-12-02" }),
    );
  });

  it("FP9: un TC elegido en el calendario de TC del diálogo no se pisa al cambiar la fecha", async () => {
    mockRpc.mockResolvedValueOnce(rateRow(6.9, "2026-10-09"));
    renderSection({ plan: variable });
    openStatusDialog("Invoiced");
    pick.date = "2026-10-09";
    fireEvent.click(screen.getByTestId("invoice-rate-date"));
    await waitFor(() => expect(screen.getByTestId("invoice-rate-input")).toHaveValue(6.9));
    expect(mockRpc).toHaveBeenCalledTimes(1);

    pickTransition("2026-11-13");

    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(6.9);
  });

  it("FP10: sin cotización para esa fecha ni anterior, avisa y conserva el TC", async () => {
    mockRpc.mockResolvedValueOnce(noRate);
    renderSection({ plan: variable });
    openStatusDialog("Invoiced");
    pickTransition("2026-01-05");
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("workOrders.paymentPlan.invoiceRateNotFound"),
    );
    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(11.57);
  });

  it("FP11: Confirmar espera mientras se trae el TC de la fecha elegida", async () => {
    const pending = deferred<ReturnType<typeof rateRow>>();
    mockRpc.mockReturnValueOnce(pending.promise);
    renderSection({ plan: variable });
    openStatusDialog("Invoiced");
    pickTransition("2026-11-13");

    await waitFor(() => expect(screen.getByTestId("confirm-status-change")).toBeDisabled());
    await act(async () => { pending.resolve(rateRow(11.4, "2026-11-13")); });
    expect(screen.getByTestId("confirm-status-change")).toBeEnabled();
  });

  it("FP15: si dos consultas vuelven en desorden, vale la última fecha elegida", async () => {
    const first = deferred<ReturnType<typeof rateRow>>();
    const second = deferred<ReturnType<typeof rateRow>>();
    mockRpc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderSection({ plan: variable });
    openStatusDialog("Invoiced");

    pickTransition("2026-11-13");
    pickTransition("2026-11-20");
    await act(async () => { second.resolve(rateRow(11.2, "2026-11-20")); });
    await act(async () => { first.resolve(rateRow(11.4, "2026-11-13")); });

    expect(screen.getByTestId("invoice-rate-input")).toHaveValue(11.2);
    expect(screen.getByTestId("transition-date")).toHaveAttribute("data-value", "2026-11-20");
  });
});

describe("conta/fecha_pasada — columna Fecha Pago", () => {
  it("FP12: una cuota completada muestra la fecha real (verde) encima de la prevista (plomo), también si coinciden", () => {
    const { unmount } = renderSection({
      installments: [
        facturada({ status: "Completed", payment_date_actual: "2026-12-02", collection_payment_date: "2026-12-13" }),
      ],
    });
    const actual = screen.getByTestId("payment-date-actual");
    const expected = screen.getByTestId("payment-date-expected");
    expect(actual).toHaveTextContent("02/12/2026");
    expect(actual).toHaveClass("text-success");
    expect(actual).toHaveAttribute("title", "workOrders.paymentPlan.paymentDateActualTitle");
    expect(expected).toHaveTextContent("13/12/2026");
    expect(expected).toHaveClass("text-muted-foreground");
    expect(expected).toHaveAttribute("title", "workOrders.paymentPlan.paymentDateExpectedTitle");
    // La real va primero (arriba).
    expect(actual.compareDocumentPosition(expected) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();

    renderSection({
      installments: [
        facturada({ status: "Completed", payment_date_actual: "2026-12-13", collection_payment_date: "2026-12-13" }),
      ],
    });
    expect(screen.getByTestId("payment-date-actual")).toHaveTextContent("13/12/2026");
    expect(screen.getByTestId("payment-date-expected")).toHaveTextContent("13/12/2026");
  });

  it("FP13: sin fecha real (facturada, o completada importada sin ella) solo se ve la prevista", () => {
    const { unmount } = renderSection({ installments: [facturada()] });
    expect(screen.queryByTestId("payment-date-actual")).not.toBeInTheDocument();
    expect(screen.getByTestId("payment-date-expected")).toHaveTextContent("13/12/2026");
    unmount();

    renderSection({ installments: [facturada({ status: "Completed", payment_date_actual: null })] });
    expect(screen.queryByTestId("payment-date-actual")).not.toBeInTheDocument();
    expect(screen.getByTestId("payment-date-expected")).toHaveTextContent("13/12/2026");
  });
});

describe.each([
  ["escritorio", false],
  ["móvil", true],
])("conta/fecha_pasada — filas de reembolso de gastos (%s)", (_label, isMobile) => {
  it("FP14a: facturar elige la fecha y la manda", () => {
    mobile.on = isMobile;
    renderSection({ installments: [], expenseRows: [filaGastos()] });
    openStatusDialog("Invoiced");
    expect(screen.getByTestId("transition-date")).toHaveAttribute("data-value", "2026-12-09");
    pickTransition("2026-11-13");
    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ installmentId: "g-1", newStatus: "Invoiced", invoiceDate: "2026-11-13" }),
    );
  });

  it("FP14b: cobrar usa la fecha de factura como mínimo y manda la de pago", () => {
    mobile.on = isMobile;
    renderSection({
      installments: [],
      expenseRows: [
        filaGastos({ status: "Invoiced", collection_invoice_date: "2026-11-13", collection_payment_date: "2026-12-13" }),
      ],
    });
    openStatusDialog("Completed");
    expect(screen.getByTestId("transition-date")).toHaveAttribute("data-min", "2026-11-13");
    pickTransition("2026-12-02");
    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ installmentId: "g-1", newStatus: "Completed", paymentDate: "2026-12-02" }),
    );
  });

  it("FP14c: la fila completada muestra la doble línea en Fecha Pago", () => {
    mobile.on = isMobile;
    renderSection({
      installments: [],
      expenseRows: [
        filaGastos({
          status: "Completed",
          collection_invoice_date: "2026-11-13",
          collection_payment_date: "2026-12-13",
          payment_date_actual: "2026-12-02",
        }),
      ],
    });
    expect(screen.getByTestId("payment-date-actual")).toHaveTextContent("02/12/2026");
    expect(screen.getByTestId("payment-date-expected")).toHaveTextContent("13/12/2026");
  });
});

// conta/decimal: el resumen del diálogo da el importe al centavo que se va a facturar o cobrar.
describe("conta/decimal — equivalente en Bs del diálogo", () => {
  const rate = 11.74;
  const fijo = makePlan({ exchange_rate: rate });
  const cuota = (over: Partial<PaymentInstallmentInput> = {}) =>
    makeInstallment({ amount: 531.75, invoice_exchange_rate: rate, payment_exchange_rate: rate, ...over });
  const cuotaFacturada = () =>
    facturada({ amount: 531.75, invoice_exchange_rate: rate, payment_exchange_rate: rate });
  const bob = () => screen.getByTestId("status-change-amount-bob");
  const noBob = () => expect(screen.queryByTestId("status-change-amount-bob")).not.toBeInTheDocument();
  const typeRate = (value: string) =>
    fireEvent.change(screen.getByTestId("invoice-rate-input"), { target: { value } });

  it("DEC-D1: facturar 11,25 a 11,74 muestra BOB 132,08 en un único resumen", () => {
    renderSection({ plan: fijo, installments: [cuota({ amount: 11.25 })] });
    openStatusDialog("Invoiced");
    expect(screen.getAllByTestId("status-change-summary")).toHaveLength(1);
    expect(screen.getByTestId("status-change-amount")).toHaveTextContent("USD 11.25");
    expect(bob()).toHaveTextContent("BOB 132,08");
  });

  it("DEC-D2: coincide con la celda de la tabla y se recalcula al escribir otro TC", () => {
    renderSection({ plan: variable, installments: [cuota({ invoice_exchange_rate_date: "2026-12-09" })] });
    openStatusDialog("Invoiced");
    expect(bob()).toHaveTextContent("BOB 6.242,75");
    expect(screen.getByTestId("installment-invoice-amount-bob")).toHaveTextContent('{"value":"6.242,75"}');
    typeRate("11.8");
    expect(bob()).toHaveTextContent("BOB 6.274,65");
  });

  it.each([
    ["Pending", 2],
    ["Invoiced", 1],
    ["Overdue", 1],
    ["Completed", 0],
  ] as const)("DEC-R1: cuota %s muestra la referencia del TC actual %i vez/veces", (status, veces) => {
    renderSection({ plan: fijo, installments: [cuota({ status })] });
    expect(screen.queryAllByText(/workOrders\.paymentPlan\.currentBuyRateShort/)).toHaveLength(veces);
  });

  it("DEC-R2: sin TC propio, la cuota Pendiente se estima al TC actual y la facturada no", () => {
    const sinTc = { invoice_exchange_rate: null, payment_exchange_rate: null };
    renderSection({ plan: variable, installments: [cuota(sinTc)] });
    expect(screen.getByTestId("installment-invoice-amount-bob")).toHaveTextContent('{"value":"6.152,35"}');
    cleanup();
    renderSection({ plan: variable, installments: [cuota({ ...sinTc, status: "Invoiced" })] });
    expect(screen.queryByTestId("installment-invoice-amount-bob")).not.toBeInTheDocument();
  });

  it("DEC-D3: al cobrar muestra el monto a cobrar al centavo", () => {
    renderSection({ plan: fijo, installments: [cuotaFacturada()] });
    openStatusDialog("Completed");
    expect(screen.getByText("workOrders.paymentPlan.dialogAmountBobPayment")).toBeInTheDocument();
    expect(bob()).toHaveTextContent("BOB 6.242,75");
  });

  it("DEC-D4: convierte el importe con ajustes sin ruido binario (0,35 − 0,10 a 11,74 = 2,94)", () => {
    const ajuste = (over: Record<string, unknown>) => ({
      adjustment_id: Math.random().toString(36).slice(2),
      installment_id: "adj-1",
      wo_id: "wo-1",
      adjustment_type: "descuento",
      amount: -0.1,
      currency: "USD",
      reason: "acuerdo",
      created_by_staff_id: "s1",
      created_at: "2026-12-01T00:00:00Z",
      deleted_at: null,
      ...over,
    });
    adjustments.list = [
      ajuste({}),
      ajuste({ adjustment_type: "diferencia_cambio", amount: 45, currency: "BOB" }),
      ajuste({ amount: -0.05, deleted_at: "2026-12-02T00:00:00Z" }),
    ];
    renderSection({ plan: fijo, installments: [cuota({ installment_id: "adj-1", amount: 0.35 })] });
    openStatusDialog("Invoiced");
    expect(screen.getByTestId("status-change-amount")).toHaveTextContent("USD 0.35");
    expect(screen.getByTestId("status-change-amount-adjusted")).toHaveTextContent("USD 0.25");
    expect(bob()).toHaveTextContent("BOB 2,94");
  });

  const gasto = (over: Record<string, unknown> = {}) =>
    filaGastos({ currency: "USD", amount: 531.75, ...over });

  it.each([
    ["Invoiced", {}],
    ["Completed", { status: "Invoiced", collection_invoice_date: "2026-11-13", collection_payment_date: "2026-12-13" }],
  ] as const)("DEC-D5: gasto en USD hacia %s muestra centavos", (target, over) => {
    renderSection({ plan: fijo, installments: [], expenseRows: [gasto(over)] });
    openStatusDialog(target);
    // La fila de gastos propone el TC del día (11,57 aquí); se escribe el acordado.
    expect(bob()).toHaveTextContent("BOB 6.152,35");
    typeRate("11.74");
    expect(bob()).toHaveTextContent("BOB 6.242,75");
  });

  it("DEC-D5: gasto en Bs, sin equivalente", () => {
    renderSection({ plan: fijo, installments: [], expenseRows: [gasto({ currency: "BOB" })] });
    openStatusDialog("Invoiced");
    noBob();
  });

  it.each([
    ["Invoiced", cuota],
    ["Completed", cuotaFacturada],
  ] as const)("DEC-D6: cancelar el paso a %s no registra nada", (target, make) => {
    const { props } = renderSection({ plan: fijo, installments: [make()] });
    openStatusDialog(target);
    (props.onInstallmentsChange as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.click(screen.getByText("common.cancel"));
    expect(mockUpdateStatus).not.toHaveBeenCalled();
    expect(props.onInstallmentsChange).not.toHaveBeenCalled();
  });

  it("DEC-D7: con TC 0 en el diálogo no hay equivalente", () => {
    renderSection({ plan: fijo, installments: [cuota()] });
    openStatusDialog("Invoiced");
    typeRate("0");
    noBob();
  });

  it("DEC-D8: con la cotización de un día anterior convierte, informa ambas fechas y guarda el origen", async () => {
    vi.setSystemTime(new Date("2026-12-22T15:00:00Z"));
    mockRpc.mockResolvedValueOnce(rateRow(11.74, "2026-12-19"));
    renderSection({ plan: variable, installments: [cuota({ invoice_exchange_rate: null, payment_exchange_rate: null })] });
    openStatusDialog("Invoiced");
    pickTransition("2026-12-21");

    const note = await screen.findByTestId("rate-note-dialog");
    expect(note).toHaveTextContent(
      `workOrders.paymentPlan.rateFromEarlierDate|${JSON.stringify({ requested: "21/12/2026", used: "19/12/2026" })}`,
    );
    expect(note).toHaveClass("text-info", "whitespace-pre-line");
    expect(bob()).toHaveTextContent("BOB 6.242,75");

    confirm();
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceExchangeRate: 11.74, invoiceExchangeRateDate: "2026-12-19" }),
    );
  });
});
