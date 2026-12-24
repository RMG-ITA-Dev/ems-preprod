import React, { useState } from "react";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// DateField (calendario en un Popover) se prueba aparte en DateField.test.tsx. Acá es un
// <input type="date"> para no reescribir cada interacción de estas suites.
vi.mock("@/components/forms/DateField", () => ({
  DateField: ({
    value,
    onChange,
    disabled,
    id,
    testId,
  }: {
    value: string;
    onChange: (v: string) => void;
    disabled?: boolean;
    id?: string;
    testId?: string;
  }) => (
    <input
      type="date"
      id={id}
      data-testid={testId}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Honorarios con centavos (rama fix/honorarios_cent): el gerente escribe el MONTO de la cuota y el
// porcentaje se calcula. Esta suite usa el NumericInput REAL (a diferencia de WorkOrderPaymentPlanSection.test.tsx).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o?.amount !== undefined ? `${k}|${o.amount}` : k),
    i18n: { language: "es" },
  }),
}));

const toastMock = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

// Solicitud de Facturacion: sin solicitudes (las cubre WorkOrderPaymentPlanSection.billingRequest.test.tsx).
vi.mock("@/hooks/useBillingRequests", () => ({
  useBillingRequests: () => ({ data: [] }),
  useBillingRequestPreview: () => ({ data: undefined, error: null, isFetching: false }),
}));
vi.mock("@/hooks/mutations", () => ({
  useSubmitBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useWithdrawBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useReturnBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateInstallmentStatus: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateCollectionDate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateInstallmentExchangeRate: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false }),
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
vi.mock("@/hooks/useInstallmentEvents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentEvents")>();
  return { ...real, useInstallmentEvents: () => ({ data: [] }) };
});
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useInstallmentAdjustments", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useInstallmentAdjustments")>();
  return { ...real, useInstallmentAdjustments: () => ({ data: [] }) };
});
vi.mock("@/hooks/useExchangeRate", () => ({ useLatestExchangeRate: () => ({ data: null }) }));

vi.mock("@/components/ui/select", () => ({
  Select: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: () => null,
  SelectGroup: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectLabel: () => null,
  SelectScrollUpButton: () => null,
  SelectScrollDownButton: () => null,
  SelectSeparator: () => null,
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children, open }: { children?: React.ReactNode; open?: boolean }) => (open ? <div role="dialog">{children}</div> : null),
  DialogContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DialogHeader: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DialogTitle: ({ children }: { children?: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children?: React.ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/ui/textarea", () => ({
  Textarea: (props: Record<string, unknown>) => <textarea {...(props as object)} />,
}));

beforeAll(() => {
  class MockResizeObserver { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); }
  (globalThis as any).ResizeObserver = MockResizeObserver;
  (Element.prototype as any).scrollIntoView = vi.fn();
});

import { WorkOrderPaymentPlanSection } from "../WorkOrderPaymentPlanSection";
import type { PaymentInstallmentInput, PaymentInstallmentStatus } from "@/types/workOrderPaymentPlan";
import { allocateInstallmentAmounts } from "@/lib/workOrderPaymentPlan";

let idSeq = 0;
function inst(n: number, percentage: number, overrides: Partial<PaymentInstallmentInput> = {}): PaymentInstallmentInput {
  return {
    installment_id: `inst-${++idSeq}`,
    plan_id: "plan-1",
    wo_id: "wo-1",
    installment_number: n,
    agreed_invoice_date: null,
    agreed_payment_date: null,
    collection_invoice_date: null,
    collection_payment_date: null,
    payment_date_actual: null,
    percentage,
    amount: null,
    status: "Pending" as PaymentInstallmentStatus,
    invoice_exchange_rate: null,
    payment_exchange_rate: null,
    ...overrides,
  } as PaymentInstallmentInput;
}

/** Contenedor con estado: onInstallmentsChange alimenta de vuelta a la sección, como el padre real. */
function Harness({ total, currency = "BOB", initial, onChange, rate = null }: {
  total: number;
  currency?: "BOB" | "USD";
  initial: PaymentInstallmentInput[];
  onChange: (rows: PaymentInstallmentInput[]) => void;
  rate?: number | null;
}) {
  const [rows, setRows] = useState(initial);
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkOrderPaymentPlanSection
        {...({
          woId: "wo-1", currency, feeWithTax: total, plan: rate ? { wo_id: "wo-1", exchange_rate: rate, payment_days: 30 } : null, installments: rows,
          isEditable: true, isStatusEditable: false, isAdminDateEditable: false, canEditPaymentPlan: true,
          onPlanChange: vi.fn(),
          onInstallmentsChange: (next: PaymentInstallmentInput[]) => { setRows(next); onChange(next); },
        } as any)}
      />
    </QueryClientProvider>
  );
}

const dataRows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("tbody tr")).filter((tr) => tr.querySelectorAll("input").length >= 2) as HTMLElement[];
/** Entradas de una fila: las dos últimas son porcentaje y monto (antes puede haber un input de fecha). */
const rowInputs = (container: HTMLElement, i: number) => {
  const inputs = dataRows(container)[i].querySelectorAll("input");
  return { pct: inputs[inputs.length - 2] as HTMLInputElement, amount: inputs[inputs.length - 1] as HTMLInputElement };
};
const typeAmount = (input: HTMLInputElement, text: string) => {
  fireEvent.change(input, { target: { value: text } });
  fireEvent.blur(input);
};
const sumCents = (rows: PaymentInstallmentInput[]) => rows.reduce((s, r) => s + Math.round((r.amount ?? 0) * 100), 0);

function setup(total: number, percentages: number[], opts: { currency?: "BOB" | "USD"; rate?: number; override?: (i: number) => Partial<PaymentInstallmentInput> } = {}) {
  const onChange = vi.fn();
  // Las cuotas congeladas (no Pending) llegan con su monto ya fijado, como en la base.
  const base = percentages.map((p, i) => {
    const o = opts.override?.(i) ?? {};
    return inst(i + 1, p, o.status && o.status !== "Pending" ? { amount: Math.round(total * p) / 100, ...o } : o);
  });
  const initial = allocateInstallmentAmounts(base, total, opts.currency ?? "BOB", opts.rate ?? null)!;
  const { container } = render(<Harness total={total} currency={opts.currency} initial={initial} onChange={onChange} rate={opts.rate ?? null} />);
  return { container, onChange };
}
const lastRows = (onChange: ReturnType<typeof vi.fn>) => onChange.mock.calls.at(-1)![0] as PaymentInstallmentInput[];

beforeEach(() => { vi.clearAllMocks(); });

describe("WorkOrderPaymentPlanSection — monto de cuota editable (honorarios con centavos)", () => {
  it("CA-08: el monto de una cuota no editable se muestra con 2 decimales", () => {
    const onChange = vi.fn();
    const rows = allocateInstallmentAmounts([inst(1, 70, { status: "Invoiced" as PaymentInstallmentStatus, amount: 81666.9 }), inst(2, 30)], 116667, "BOB", null)!;
    render(<Harness total={116667} initial={rows} onChange={onChange} />);
    // La cuota facturada (congelada) se muestra como texto: 81.666,90 (antes salía "81.666,9").
    expect(screen.getAllByText(/^81\.666,90$/).length).toBeGreaterThan(0);
  });

  it("CA-09: escribir 81666,90 en la cuota 1 deja el monto exacto y el porcentaje 70", () => {
    const { container, onChange } = setup(116667, [50, 50]);
    typeAmount(rowInputs(container, 0).amount, "81666,90");
    const rows = lastRows(onChange);
    expect(rows[0].amount).toBe(81666.9);
    expect(rows[0].percentage).toBe(70);
  });

  it("CA-09/CA-10: 50.000 en la cuota 1 y 66.667 en la 2 dan montos exactos que suman el total", () => {
    const { container, onChange } = setup(116667, [70, 30]);
    typeAmount(rowInputs(container, 0).amount, "50000");
    expect(lastRows(onChange)[0].amount).toBe(50000);
    typeAmount(rowInputs(container, 1).amount, "66667");
    const rows = lastRows(onChange);
    expect(rows[0].amount).toBe(50000);
    expect(rows[1].amount).toBe(66667);
    expect(sumCents(rows)).toBe(11666700);
  });

  it("CA-10 y CA-11: con los montos escritos sumando el total, Σ montos = total y Σ % = 100 ± 0,01", () => {
    const { container, onChange } = setup(359982, [20, 60, 20]);
    typeAmount(rowInputs(container, 1).amount, "251987,40");
    typeAmount(rowInputs(container, 2).amount, "35998,20");
    const rows = lastRows(onChange);
    expect(rows.map((r) => r.amount)).toEqual([71996.4, 251987.4, 35998.2]);
    expect(sumCents(rows)).toBe(35998200);
    expect(Math.abs(rows.reduce((s, r) => s + r.percentage, 0) - 100)).toBeLessThanOrEqual(0.01);
  });

  it("CA-12: una cuota Invoiced no tiene campo de monto y conserva su monto al editar otra", () => {
    const { container, onChange } = setup(116667, [70, 30], { override: (i) => (i === 0 ? { status: "Invoiced" as PaymentInstallmentStatus } : {}) });
    const counts = dataRows(container).map((tr) => tr.querySelectorAll("input").length);
    expect(counts[0]).toBeLessThan(counts[1]); // la facturada no tiene el input de monto
    typeAmount(rowInputs(container, 1).amount, "30000");
    const rows = lastRows(onChange);
    expect(rows[0].amount).toBe(81666.9);
    expect(rows[0].status).toBe("Invoiced");
    expect(rows[1].amount).toBe(30000);
  });

  it("N3: una cuota en otra moneda que la OT no tiene campo de monto", () => {
    const { container } = setup(116667, [70, 30], { rate: 6.96, override: (i) => (i === 0 ? { currency: "USD" } : {}) });
    const counts = dataRows(container).map((tr) => tr.querySelectorAll("input").length);
    expect(counts[0]).toBeLessThan(counts[1]);
  });

  it("monto mayor que el total: toast validationAmountRange y sin cambios", () => {
    const { container, onChange } = setup(116667, [70, 30]);
    typeAmount(rowInputs(container, 0).amount, "200000");
    expect(toastMock.error).toHaveBeenCalledWith("workOrders.paymentPlan.validationAmountRange");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("C3: el porcentaje acepta 6 decimales (42,857143) sin trabarse", () => {
    const { container, onChange } = setup(116667, [70, 30]);
    fireEvent.change(rowInputs(container, 0).pct, { target: { value: "42,857143" } });
    expect(lastRows(onChange)[0].percentage).toBe(42.857143);
  });

  it("C4: vaciar el monto y salir no cambia nada", () => {
    const { container, onChange } = setup(116667, [70, 30]);
    typeAmount(rowInputs(container, 0).amount, "");
    expect(onChange).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("C5: total 2.000.000 y monto 0,01 → se aplica el más cercano y se avisa con amountInexact", () => {
    const { container, onChange } = setup(2000000, [50, 50]);
    typeAmount(rowInputs(container, 0).amount, "0,01");
    expect(onChange).toHaveBeenCalled();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    expect(String(toastMock.warning.mock.calls[0][0])).toContain("workOrders.paymentPlan.amountInexact");
  });

  it("un monto alcanzable no genera aviso de inexacto", () => {
    const { container } = setup(116667, [50, 50]);
    typeAmount(rowInputs(container, 0).amount, "81666,90");
    expect(toastMock.warning).not.toHaveBeenCalled();
  });

  it("OT en USD: la cuota pendiente en la moneda de la OT sigue siendo editable", () => {
    const { container } = setup(10000, [50, 50], { currency: "USD" });
    expect(rowInputs(container, 0).amount).toBeDefined();
  });
});
