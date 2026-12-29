import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";

// dash_personal (plan_v2.md §8.3): `?new=1` abre el formulario de gasto una vez y solo si las reglas
// del flujo lo permiten con datos recién leídos.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ id: "fr-1" }) };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let frQuery: Record<string, unknown>;
let expQuery: Record<string, unknown>;
let mockEvents: Record<string, unknown>[] = [];
/** Sustituye la consulta simulada por una real, para probar la caché. */
let expHook: (() => unknown) | null = null;
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: "staff-1" }, isPending: false, isFetching: false, isError: false }),
}));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => false, scope: () => null, isLoading: false }),
}));
vi.mock("@/hooks/useFundRequests", () => ({ useFundRequestById: () => frQuery }));
vi.mock("@/hooks/useFundRequestExpenses", () => ({ useFundRequestExpenses: () => (expHook ? expHook() : expQuery) }));
vi.mock("@/hooks/useFundRequestEvents", () => ({ useFundRequestEvents: () => ({ data: mockEvents }) }));
vi.mock("@/hooks/mutations/useFundRequestExpenseMutations", () => ({
  useSubmitAllFundRequestExpenses: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDecideAllFundRequestExpenses: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/data-table/DataTable", () => ({ DataTable: () => null }));
vi.mock("@/components/fund-requests/FundRequestExpenseDialog", () => ({
  FundRequestExpenseDialog: () => <div data-testid="expense-dialog" />,
}));
vi.mock("@/components/fund-requests/ApprovalDecisionDialog", () => ({ ApprovalDecisionDialog: () => null }));

import FundRequestExpenses from "../FundRequestExpenses";
import { toast } from "sonner";

function currentMonth(offset = 0): string {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)).toISOString().slice(0, 10);
}
function makeFr(over: Record<string, unknown> = {}) {
  return {
    fund_request_id: "fr-1",
    requester_staff_id: "staff-1",
    currency: "BOB",
    status: "fondos_entregados",
    disbursed_at: "2026-01-01T00:00:00Z",
    expense_period_month: currentMonth(),
    total_disbursed_amount: 40,
    fund_request_work_orders: [],
    ...over,
  };
}
const ready = (data: unknown, over: Record<string, unknown> = {}) => ({
  data,
  isLoading: false,
  isFetching: false,
  isError: false,
  isFetchedAfterMount: true,
  refetch: vi.fn(),
  ...over,
});

function Location() {
  return <div data-testid="search">{useLocation().search}</div>;
}
const tree = (client = new QueryClient()) => (
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={["/fund-requests/fr-1/expenses?new=1&x=1"]}>
      <FundRequestExpenses />
      <Location />
    </MemoryRouter>
  </QueryClientProvider>
);
const dialog = () => screen.queryByTestId("expense-dialog");

describe("FundRequestExpenses ?new=1", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    frQuery = ready(makeFr());
    expQuery = ready([]);
    expHook = null;
  });

  it("abre el formulario y consume solo el parámetro new", () => {
    render(tree());
    expect(dialog()).toBeInTheDocument();
    expect(screen.getByTestId("search").textContent).toBe("?x=1");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ["con lote pendiente", () => (expQuery = ready([{ fre_id: "e", status: "pendiente_aprobacion", amount: 1 }]))],
    ["con el plazo vencido", () => (frQuery = ready(makeFr({ expense_period_month: currentMonth(-4) })))],
    ["sin desembolso", () => (frQuery = ready(makeFr({ disbursed_at: null })))],
  ])("no abre %s y avisa", (_name, arrange) => {
    arrange();
    render(tree());
    expect(dialog()).toBeNull();
    expect(toast.error).toHaveBeenCalledWith("fundRequestExpense.cannotAddNow", expect.anything());
    expect(screen.getByTestId("search").textContent).toBe("?x=1");
  });

  it("no abre si la lectura falló", () => {
    expQuery = ready([], { isError: true });
    render(tree());
    expect(dialog()).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  const pendingBatch = [{ fre_id: "e", status: "pendiente_aprobacion", amount: 1 }];

  /** Caché reciente (dentro del staleTime) y una respuesta distinta en el servidor. */
  function withCache(cached: unknown[], server: () => Promise<unknown[]>) {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
    client.setQueryData(["expenses"], cached);
    const queryFn = vi.fn(server);
    expHook = function useCachedExpenses() {
      return useQuery({ queryKey: ["expenses"], queryFn });
    };
    render(tree(client));
    return queryFn;
  }

  it("relee aunque la caché sea reciente y no abre si ya hay un lote pendiente", async () => {
    const queryFn = withCache([], async () => pendingBatch);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it("abre si el lote que estaba en caché ya fue decidido", async () => {
    withCache(pendingBatch, async () => []);
    await waitFor(() => expect(dialog()).toBeInTheDocument());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("no abre si la relectura falla aunque haya datos en caché", async () => {
    withCache([], async () => {
      throw new Error("sin conexión");
    });
    await waitFor(() => expect(screen.getByTestId("search").textContent).toBe("?x=1"));
    expect(dialog()).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("espera mientras los datos se están actualizando y decide con los nuevos", () => {
    expQuery = ready([], { isFetching: true });
    const view = render(tree());
    expect(dialog()).toBeNull();
    expect(screen.getByTestId("search").textContent).toBe("?new=1&x=1");
    expQuery = ready([{ fre_id: "e", status: "pendiente_aprobacion", amount: 1 }]);
    view.rerender(tree());
    expect(dialog()).toBeNull();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe("FundRequestExpenses: historial", () => {
  const event = (over: Record<string, unknown>) => ({
    event_id: String(over.action),
    entity: "expense",
    wo_id: "wo-1",
    fre_id: null,
    notes: null,
    amount: null,
    actor: null,
    created_at: "2026-12-29T12:00:00Z",
    ...over,
  });

  beforeEach(() => {
    frQuery = ready(makeFr({ fund_request_work_orders: [{ wo_id: "wo-1" }] }));
    expQuery = ready([{ fre_id: "e1", status: "observado", amount: 1, description: "Taxi" }]);
    expHook = null;
    mockEvents = [];
  });

  it("muestra los eventos de la solicitud y de sus gastos, incluido el eliminado", () => {
    mockEvents = [
      event({ action: "disbursed", entity: "request", amount: 200 }),
      event({ action: "wo_approved", entity: "work_order" }),
      event({ action: "expense_manager_observed", fre_id: "e1" }),
      event({ action: "expense_deleted", notes: "Almuerzo · 123", amount: 70 }),
    ];
    render(tree());
    expect(screen.getByText("fundRequestEvent.title")).toBeInTheDocument();
    const rows = screen.getAllByTestId("fund-request-event");
    // La aprobación de la única OT no se repite.
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent("Taxi");
    expect(rows[2]).toHaveTextContent("fundRequestEvent.actions.expense_deleted");
    expect(rows[2]).toHaveTextContent("Almuerzo · 123");
  });

  it("sin eventos no muestra la tarjeta", () => {
    render(tree());
    expect(screen.queryByText("fundRequestEvent.title")).toBeNull();
  });
});
