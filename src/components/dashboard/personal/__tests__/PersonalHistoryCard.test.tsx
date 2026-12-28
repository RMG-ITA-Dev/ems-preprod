import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PersonalHistoryCard from "../PersonalHistoryCard";
import type { PersonalHistoryPayload } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §9.2, CA-09 y CA-10).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));
const mockExport = vi.fn();
vi.mock("@/lib/personalHistoryExport", () => ({
  exportPersonalHistory: (...args: unknown[]) => mockExport(...args),
}));

const data: PersonalHistoryPayload = {
  meta: { has_staff_record: true, history_start: "2026-09-01", history_end: "2026-09-30", through: "2026-10-04" },
  engagements: [
    { engagement_id: "e1", engagement_code: "002", engagement_name: null, client_short_name: "Andina", client_legal_name: "L", function_code: 1 },
    { engagement_id: "e2", engagement_code: "ADM", engagement_name: null, client_short_name: null, client_legal_name: "Interno", function_code: 0 },
  ],
  hours: [
    { engagement_id: "e1", week_start: "2026-09-07", month_start: "2026-09-01", hours: 30 },
    { engagement_id: "e2", week_start: "2026-09-07", month_start: "2026-09-01", hours: 5 },
  ],
  expenses: [
    {
      fre_id: "x1",
      engagement_id: "e1",
      request_number: "SF-1",
      expense_date: "2026-09-10",
      status: "observado",
      currency: "BOB",
      amount: 100,
      description: "Taxi",
    },
  ],
};
const onRetry = vi.fn();
const renderCard = (over: Partial<Parameters<typeof PersonalHistoryCard>[0]> = {}) =>
  render(
    <PersonalHistoryCard
      data={data}
      isLoading={false}
      isError={false}
      isFetching={false}
      onRetry={onRetry}
      periodStart="2026-09-01"
      periodEnd="2026-09-30"
      {...over}
    />,
  );
const exportButton = () => screen.getByRole("button", { name: "dashboard.personal.historical.export" });

describe("PersonalHistoryCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExport.mockResolvedValue(undefined);
  });

  it("el total responde a los mismos filtros que el detalle y el Excel usa esas filas", async () => {
    renderCard();
    expect(screen.getByTestId("history-hours-total")).toHaveTextContent("35");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "andina" } });
    expect(screen.getByTestId("history-hours-total")).toHaveTextContent("30");

    fireEvent.click(exportButton());
    await waitFor(() => expect(mockExport).toHaveBeenCalledTimes(1));
    const [hours, expenses, , filename] = mockExport.mock.calls[0];
    expect(hours).toEqual([expect.objectContaining({ code: "002", hours: 30, period: "09/2026" })]);
    expect(expenses).toEqual([expect.objectContaining({ request: "SF-1", amount: 100, date: "10/09/2026" })]);
    expect(filename).toBe("dashboard.personal.historical.filename.xlsx");
  });

  it("el filtro de función cambia total y detalle; sin resultados se deshabilita exportar", () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "dashboard.personal.group.administrative" }));
    expect(screen.getByTestId("history-hours-total")).toHaveTextContent("5");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no existe" } });
    expect(screen.getByText("dashboard.personal.historical.noResults")).toBeInTheDocument();
    expect(exportButton()).toBeDisabled();
  });

  it("la pestaña Gastos muestra estado e importe por moneda", async () => {
    renderCard();
    await userEvent.click(screen.getByRole("tab", { name: "dashboard.personal.historical.tabs.expenses" }));
    expect(screen.getByTestId("history-expenses-total")).toHaveTextContent("100");
    expect(screen.getAllByText("dashboard.personal.funds.status.observed").length).toBeGreaterThan(0);
  });

  it("un error de lectura ofrece reintentar y no permite exportar", () => {
    renderCard({ data: undefined, isError: true });
    fireEvent.click(screen.getByRole("button", { name: "dashboard.personal.error.retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(exportButton()).toBeDisabled();
  });

  it("un error de exportación queda visible y se puede volver a intentar", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockExport.mockRejectedValueOnce(new Error("boom"));
    renderCard();
    fireEvent.click(exportButton());
    expect(await screen.findByText("dashboard.personal.historical.exportError")).toBeInTheDocument();
    fireEvent.click(exportButton());
    await waitFor(() =>
      expect(screen.queryByText("dashboard.personal.historical.exportError")).not.toBeInTheDocument(),
    );
    expect(mockExport).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });

  it("un doble clic exporta una sola vez", async () => {
    let done!: () => void;
    mockExport.mockReturnValue(new Promise<void>((resolve) => (done = resolve)));
    renderCard();
    const button = exportButton();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mockExport).toHaveBeenCalledTimes(1);
    done();
    await waitFor(() => expect(exportButton()).not.toBeDisabled());
  });
});
