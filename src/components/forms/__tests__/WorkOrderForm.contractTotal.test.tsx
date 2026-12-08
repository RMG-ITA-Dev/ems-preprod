import React, { useState } from "react";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Honorarios con centavos (rama fix/honorarios_cent): totales con 2 decimales, ajuste con centavos y campo
// «Total del contrato (c/IVA)» que calcula el ajuste. Usa el NumericInput REAL.

const lang = vi.hoisted(() => ({ current: "es" as "es" | "en" }));

vi.mock("@/hooks/useEmsData", () => ({
  useCategories: () => ({ data: [] }),
  useExpenseTypes: () => ({ data: [{ expense_type_id: "exp-1", expense_name: "Viáticos", default_unit_cost: 0 }] }),
  useSetting: () => null,
}));
vi.mock("@/hooks/useLanguage", () => ({ useLanguage: () => ({ currentLanguage: lang.current }) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o?.total !== undefined ? `${k}|${o.total}` : k),
    i18n: { language: lang.current },
  }),
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value, onValueChange, disabled }: { children?: React.ReactNode; value?: string; onValueChange?: (v: string) => void; disabled?: boolean }) => (
    <select value={value} onChange={(e) => onValueChange?.(e.target.value)} disabled={disabled}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) => <option value={value}>{children}</option>,
  SelectGroup: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectLabel: () => null,
  SelectScrollUpButton: () => null,
  SelectScrollDownButton: () => null,
  SelectSeparator: () => null,
}));

beforeAll(() => {
  class MockResizeObserver { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); }
  (globalThis as any).ResizeObserver = MockResizeObserver;
  (Element.prototype as any).scrollIntoView = vi.fn();
});

import { WorkOrderForm } from "../WorkOrderForm";
import { adjustmentForContractTotal } from "@/lib/contractTotal";
import es from "@/locales/es.json";
import en from "@/locales/en.json";

const baseProps = {
  currency: "BOB" as const,
  seasonMode: "High" as const,
  approvalStatus: "Draft" as const,
  adjustmentAmount: 0,
  taxRate: 0.16,
  budgetLines: [] as Array<{ id: string; category_id: string; budgeted_hours: number; standard_rate: number }>,
  expenseBudget: [] as Array<{ id: string; expense_type_id: string; budgeted_amount: number }>,
  isNew: false,
  isDirty: false,
  onCurrencyChange: vi.fn(),
  onSeasonChange: vi.fn(),
  onAdjustmentChange: vi.fn(),
  onBudgetLinesChange: vi.fn(),
  onExpenseBudgetChange: vi.fn(),
  onSubmit: vi.fn(),
  isLocked: false,
  canApprove: false,
  isSubmitting: false,
};

/** OT con el estándar y los gastos dados (una sola línea de horas × tarifa, un gasto). */
const withBase = (standard: number, expenses: number) => ({
  budgetLines: [{ id: "l1", category_id: "c1", budgeted_hours: 1, standard_rate: standard }],
  expenseBudget: expenses ? [{ id: "e1", expense_type_id: "exp-1", budgeted_amount: expenses }] : [],
});

/** Contenedor con estado: el ajuste que emite el formulario vuelve a entrar, como en la página real. */
function Harness({ overrides, onAdjustmentChange, children }: { overrides: Record<string, unknown>; onAdjustmentChange: (v: number) => void; children?: React.ReactNode }) {
  const [adjustment, setAdjustment] = useState<number>((overrides.adjustmentAmount as number) ?? 0);
  const props = {
    ...baseProps,
    ...overrides,
    adjustmentAmount: adjustment,
    onAdjustmentChange: (v: number) => { setAdjustment(v); onAdjustmentChange(v); },
  } as Parameters<typeof WorkOrderForm>[0];
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkOrderForm {...props} />
      {children}
    </QueryClientProvider>
  );
}

function renderForm(overrides: Record<string, unknown> = {}, children?: React.ReactNode) {
  const onAdjustmentChange = vi.fn();
  render(<Harness overrides={overrides} onAdjustmentChange={onAdjustmentChange}>{children}</Harness>);
  return onAdjustmentChange;
}

const rowInput = (label: string) => {
  const el = screen.getAllByText(label).map((n) => n.closest("div.flex")?.querySelector("input")).find(Boolean);
  return (el ?? null) as HTMLInputElement | null;
};
const contractInput = () => rowInput("workOrders.contractTotal")!;
const adjustmentInput = () => rowInput("workOrders.adjustment")!;
const grossText = () => screen.getByText("workOrders.feeWithTax").parentElement!;
const typeIn = (input: HTMLInputElement, text: string, commit: "blur" | "enter" = "blur") => {
  fireEvent.change(input, { target: { value: text } });
  if (commit === "blur") fireEvent.blur(input);
  else fireEvent.keyDown(input, { key: "Enter" });
};

// Las cinco OT del reporte de Contabilidad (estándar, gastos, contrato, ajuste esperado).
const OTS = [
  { ot: "2027.111.030", standard: 398160, expenses: 24500, contract: 359982, adjustment: -120275.12 },
  { ot: "2027.211.031", standard: 282960, expenses: 100, contract: 116667, adjustment: -185059.72 },
  { ot: "2027.111.032", standard: 227088, expenses: 1200, contract: 109820, adjustment: -136039.2 },
  { ot: "2027.111.033", standard: 323016, expenses: 1000, contract: 155833, adjustment: -193116.28 },
  { ot: "2027.211.035", standard: 121200, expenses: 22830, contract: 60335, adjustment: -93348.6 },
];

beforeEach(() => { vi.clearAllMocks(); lang.current = "es"; });

describe("WorkOrderForm — honorarios con centavos", () => {
  it("CA-01: honorario ajustado, total sin IVA, IVA y total c/IVA con exactamente 2 decimales (BOB)", () => {
    renderForm({ ...withBase(282960, 100), adjustmentAmount: -185059.72 });
    expect(grossText()).toHaveTextContent("116.667,00");
    expect(screen.getByText("workOrders.totalWithoutVAT").parentElement).toHaveTextContent("98.000,28");
    // Honorario ajustado (282.960 − 185.059,72) e IVA (116.667 − 98.000,28), ambos con 2 decimales.
    expect(document.body).toHaveTextContent("97.900,28");
    expect(document.body).toHaveTextContent("18.666,72");
  });

  it("CA-01: ídem en USD (separador en-US)", () => {
    lang.current = "en";
    renderForm({ ...withBase(282960, 100), currency: "USD", adjustmentAmount: -185059.72 });
    expect(grossText()).toHaveTextContent("116,667.00");
  });

  it("CA-02: el ajuste acepta 2 decimales y los emite sin redondear", () => {
    const onAdj = renderForm(withBase(282960, 100));
    typeIn(adjustmentInput(), "-185059,72");
    expect(onAdj).toHaveBeenLastCalledWith(-185059.72);
  });

  it.each(OTS)("CA-03/CA-04 OT $ot: escribir $contract en el contrato calcula el ajuste y deja el total exacto", ({ standard, expenses, contract, adjustment }) => {
    const onAdj = renderForm(withBase(standard, expenses));
    typeIn(contractInput(), String(contract));
    expect(onAdj).toHaveBeenCalledTimes(1);
    expect(onAdj.mock.calls[0][0]).toBeCloseTo(adjustment, 2);
    expect(grossText()).toHaveTextContent(contract.toLocaleString("es-BO", { minimumFractionDigits: 2 }));
  });

  it("CA-03: Enter confirma igual que el blur", () => {
    const onAdj = renderForm(withBase(282960, 100));
    typeIn(contractInput(), "116667", "enter");
    expect(onAdj).toHaveBeenLastCalledWith(-185059.72);
  });

  it("CA-05: el aviso se muestra y existe, con la regla y el ejemplo, en es y en en", () => {
    renderForm(withBase(282960, 100));
    expect(screen.getByText("workOrders.contractTotalHint")).toBeInTheDocument();
    for (const [dict, example] of [[es, "116667"], [en, "116667"]] as const) {
      const hint = (dict as any).workOrders.contractTotalHint as string;
      expect(hint).toContain(example);
      expect(hint.toLowerCase()).toMatch(/separador de miles|thousands separator/);
      expect((dict as any).workOrders.contractTotal).toBeTruthy();
      expect((dict as any).workOrders.contractTotalInexact).toContain("{{total}}");
    }
  });

  it.each([["116.667"], ["116,667"], ["116,67"]])("CA-05b: escribir %s y confirmar equivale a 116,67", (text) => {
    const onAdj = renderForm(withBase(282960, 100));
    typeIn(contractInput(), text);
    const expected = adjustmentForContractTotal({ contractTotal: 116.67, standardFee: 282960, expenses: 100, taxRate: 0.16 })!.adjustment;
    expect(onAdj).toHaveBeenLastCalledWith(expected);
  });

  it.each([["116667"], ["116667,50"]])("CA-05b: %s se acepta tal cual", (text) => {
    const onAdj = renderForm(withBase(282960, 100));
    typeIn(contractInput(), text);
    const target = Number(text.replace(",", "."));
    const expected = adjustmentForContractTotal({ contractTotal: target, standardFee: 282960, expenses: 100, taxRate: 0.16 })!.adjustment;
    expect(onAdj).toHaveBeenLastCalledWith(expected);
  });

  describe("CA-06: editabilidad", () => {
    it("con el socio aprobado no hay campo de contrato y el ajuste está deshabilitado", () => {
      renderForm({ ...withBase(282960, 100), approvedAt: "2026-12-05T10:00:00Z", approvalStatus: "Approved" });
      expect(screen.queryByText("workOrders.contractTotal")).not.toBeInTheDocument();
      expect(adjustmentInput()).toBeDisabled();
    });

    it("con la OT bloqueada no hay campo de contrato", () => {
      renderForm({ ...withBase(282960, 100), isLocked: true });
      expect(screen.queryByText("workOrders.contractTotal")).not.toBeInTheDocument();
    });

    it("rechazada con el encargo finalizado: no editable", () => {
      renderForm({ ...withBase(282960, 100), approvalStatus: "Rejected", engagementFinalizedLock: true });
      expect(screen.queryByText("workOrders.contractTotal")).not.toBeInTheDocument();
      expect(adjustmentInput()).toBeDisabled();
    });

    it("rechazada sin finalizar (corrección): sí editable", () => {
      renderForm({ ...withBase(282960, 100), approvalStatus: "Rejected" });
      expect(contractInput()).toBeInTheDocument();
      expect(adjustmentInput()).not.toBeDisabled();
    });
  });

  it("CA-07: una OT con ajuste entero guardado se abre sin cambios de valor (solo 2 decimales de presentación)", () => {
    const onAdj = renderForm({ ...withBase(282960, 100), adjustmentAmount: -185060 });
    expect(adjustmentInput().value).toBe("-185060");
    expect(grossText()).toHaveTextContent("116.666,67");
    expect(onAdj).not.toHaveBeenCalled();
  });

  it("C1: vaciar el contrato y salir no cambia nada; un 0 escrito sí se aplica", () => {
    const onAdj = renderForm(withBase(282960, 100));
    typeIn(contractInput(), "");
    expect(onAdj).not.toHaveBeenCalled();
    typeIn(contractInput(), "0");
    expect(onAdj).toHaveBeenCalledTimes(1);
    expect(onAdj.mock.calls[0][0]).toBeCloseTo(-(282960 + 100), 2);
  });

  it("C2: el aviso de total inexacto aparece y se va al editar el ajuste a mano", () => {
    renderForm(withBase(10000, 0));
    typeIn(contractInput(), "8620,69"); // inalcanzable con 2 decimales → 8.620,70
    expect(screen.getByText(/workOrders\.contractTotalInexact/)).toBeInTheDocument();
    typeIn(adjustmentInput(), "-1500");
    expect(screen.queryByText(/workOrders\.contractTotalInexact/)).not.toBeInTheDocument();
  });

  it("guardar con el foco en el campo: el ajuste se aplica (blur) antes del clic en el botón", async () => {
    const order: string[] = [];
    const onAdj = vi.fn((v: number) => order.push(`adj:${v}`));
    render(
      <Harness overrides={withBase(282960, 100)} onAdjustmentChange={onAdj}>
        <button data-testid="probe" onClick={() => order.push("click")}>probe</button>
      </Harness>,
    );
    const input = contractInput();
    await userEvent.click(input);
    fireEvent.change(input, { target: { value: "116667" } });
    await userEvent.click(screen.getByTestId("probe"));
    expect(order).toEqual(["adj:-185059.72", "click"]);
  });
});
