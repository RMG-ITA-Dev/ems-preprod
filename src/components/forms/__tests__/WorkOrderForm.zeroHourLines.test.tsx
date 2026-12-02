import React from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Corrección del presupuesto de horas por categoría (paso 95 del ETL, opción D): las líneas de 0 h se conservan en la base
// (para valorar las horas ejecutadas a su tarifa) pero la tabla «Líneas de presupuesto» no las muestra.

vi.mock("@/hooks/useEmsData", () => ({
  useCategories: () => ({
    data: [
      { category_id: "c-socio", category_name: "Socio" },
      { category_id: "c-director", category_name: "Director" },
      { category_id: "c-gerente", category_name: "Gerente" },
      { category_id: "c-sup", category_name: "Supervisor" },
    ],
  }),
  useExpenseTypes: () => ({ data: [] }),
  useSetting: () => null,
}));

vi.mock("@/hooks/useLanguage", () => ({
  useLanguage: () => ({ currentLanguage: "es" }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: "es" },
  }),
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
  SelectGroup: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectLabel: () => null,
  SelectScrollUpButton: () => null,
  SelectScrollDownButton: () => null,
  SelectSeparator: () => null,
}));

beforeAll(() => {
  class MockResizeObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  (globalThis as any).ResizeObserver = MockResizeObserver;
  if (!Element.prototype.hasPointerCapture) (Element.prototype as any).hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) (Element.prototype as any).setPointerCapture = () => undefined;
  if (!Element.prototype.releasePointerCapture) (Element.prototype as any).releasePointerCapture = () => undefined;
  (Element.prototype as any).scrollIntoView = vi.fn();
});

import { WorkOrderForm } from "../WorkOrderForm";

const baseProps = {
  currency: "BOB" as const,
  seasonMode: "High" as const,
  approvalStatus: "Approved" as const,
  adjustmentAmount: 0,
  taxRate: 0.13,
  budgetLines: [],
  expenseBudget: [],
  isNew: false,
  isDirty: false,
  onCurrencyChange: vi.fn(),
  onSeasonChange: vi.fn(),
  onAdjustmentChange: vi.fn(),
  onBudgetLinesChange: vi.fn(),
  onExpenseBudgetChange: vi.fn(),
  onSubmit: vi.fn(),
  isLocked: true,
  canApprove: false,
  isSubmitting: false,
};

function renderForm(budgetLines: Array<{ id: string; category_id: string; budgeted_hours: number; standard_rate: number }>) {
  const props = { ...baseProps, budgetLines } as Parameters<typeof WorkOrderForm>[0];
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkOrderForm {...props} />
    </QueryClientProvider>,
  );
}

const lines = [
  { id: "l1", category_id: "c-socio", budgeted_hours: 160, standard_rate: 1392 },
  { id: "l2", category_id: "c-gerente", budgeted_hours: 400, standard_rate: 557 },
  { id: "l3", category_id: "c-director", budgeted_hours: 0, standard_rate: 557 },
  { id: "l4", category_id: "c-sup", budgeted_hours: 0, standard_rate: 209 },
];

describe("WorkOrderForm: líneas de presupuesto con 0 h", () => {
  it("no muestra las categorías de 0 h pero sí las que tienen horas", () => {
    renderForm(lines);
    const table = screen.getAllByRole("table")[0];
    expect(within(table).getByText("Socio")).toBeInTheDocument();
    expect(within(table).getByText("Gerente")).toBeInTheDocument();
    expect(within(table).queryByText("Director")).not.toBeInTheDocument();
    expect(within(table).queryByText("Supervisor")).not.toBeInTheDocument();
  });

  it("el subtotal de horas no cambia por ocultar las líneas de 0 h (560 h en total)", () => {
    const withZero = renderForm(lines);
    const subtotalWith = within(withZero.container).getAllByRole("table")[0].querySelector("tfoot")?.textContent;
    withZero.unmount();
    const withoutZero = renderForm(lines.filter((l) => l.budgeted_hours > 0));
    const subtotalWithout = within(withoutZero.container).getAllByRole("table")[0].querySelector("tfoot")?.textContent;
    expect(subtotalWith).toBe(subtotalWithout);
    expect(subtotalWith).toContain("560");
  });

  it("si todas las líneas tienen horas, muestra todas", () => {
    renderForm([
      { id: "a", category_id: "c-socio", budgeted_hours: 10, standard_rate: 100 },
      { id: "b", category_id: "c-director", budgeted_hours: 5, standard_rate: 100 },
    ]);
    const table = screen.getAllByRole("table")[0];
    expect(within(table).getByText("Socio")).toBeInTheDocument();
    expect(within(table).getByText("Director")).toBeInTheDocument();
  });
});
