import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

// El solicitante elimina un borrador o un gasto observado/rechazado por el gerente, con confirmación.
// Misma regla que la policy fre_delete_requester.

const deleteMock = vi.fn().mockResolvedValue({});
let staffId = "staff-1";
let today = "2026-12-29";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("@/hooks/useCurrentStaff", () => ({ useCurrentStaff: () => ({ staffRecord: { staff_id: staffId } }) }));
vi.mock("@/hooks/useAuthorization", () => ({ useAuthorization: () => ({ can: () => false }) }));
vi.mock("@/hooks/useFundRequestEvents", () => ({ useFundRequestEvents: () => ({ data: [] }) }));
vi.mock("@/components/fund-requests/FundRequestExpenseForm", () => ({ FundRequestExpenseForm: () => null }));
vi.mock("@/lib/fundRequestCalendar", async () => ({
  ...(await vi.importActual<object>("@/lib/fundRequestCalendar")),
  laPazToday: () => today,
}));
vi.mock("@/hooks/mutations/useFundRequestExpenseMutations", () => {
  const m = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useCreateFundRequestExpense: m,
    useUpdateFundRequestExpense: m,
    useReviewFundRequestExpense: m,
    useReturnFundRequestExpense: m,
    useAccountingRejectFundRequestExpense: m,
    useResendReturnedExpense: m,
    useDeleteFundRequestExpense: () => ({ mutateAsync: deleteMock, isPending: false }),
  };
});

import { FundRequestExpenseDialog } from "../FundRequestExpenseDialog";
import type { FundRequest } from "@/hooks/useFundRequests";
import type { FundRequestExpense } from "@/hooks/useFundRequestExpenses";

const fr = {
  fund_request_id: "fr-1",
  requester_staff_id: "staff-1",
  status: "fondos_entregados",
  currency: "BOB",
  disbursed_at: "2026-12-10T12:00:00Z",
  expense_period_month: "2026-12-01",
  expense_start_month: null,
  fund_request_work_orders: [],
} as unknown as FundRequest;

const onOpenChange = vi.fn();
const abrir = (over: Record<string, unknown>) =>
  render(
    <FundRequestExpenseDialog
      open
      onOpenChange={onOpenChange}
      fundRequest={fr}
      expense={
        { fre_id: "fre-1", wo_id: "wo-1", amount: 10, expense_date: "2026-12-11", ...over } as unknown as FundRequestExpense
      }
    />,
  );

describe("FundRequestExpenseDialog - eliminar gasto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    staffId = "staff-1";
    today = "2026-12-29";
  });

  it.each(["borrador", "observado", "rechazado"])("%s: pide confirmar y recién ahí elimina", async (status) => {
    abrir({ status });
    fireEvent.click(screen.getByRole("button", { name: "common.delete" }));
    expect(deleteMock).not.toHaveBeenCalled();
    expect(await screen.findByText("fundRequestExpense.confirmDelete.title")).toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: "common.delete" });
    // Regla de colores: la acción que elimina va en rojo, también en la confirmación.
    expect(confirm).toHaveClass("bg-destructive/70");
    fireEvent.click(confirm);
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith("fre-1"));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it.each([
    ["aprobado por el gerente", { status: "aprobado_gerente" }],
    ["pendiente", { status: "pendiente_aprobacion" }],
    ["devuelto por Contabilidad", { status: "observado", returned_by_assistant: true }],
  ])("%s: no ofrece eliminar", (_n, over) => {
    abrir(over);
    expect(screen.queryByRole("button", { name: "common.delete" })).toBeNull();
  });

  it("no lo ofrece a otra persona ni después de la fecha fin", () => {
    staffId = "staff-2";
    const { unmount } = abrir({ status: "rechazado" });
    expect(screen.queryByRole("button", { name: "common.delete" })).toBeNull();
    unmount();
    staffId = "staff-1";
    today = "2027-01-04";
    abrir({ status: "rechazado" });
    expect(screen.queryByRole("button", { name: "common.delete" })).toBeNull();
  });
});
