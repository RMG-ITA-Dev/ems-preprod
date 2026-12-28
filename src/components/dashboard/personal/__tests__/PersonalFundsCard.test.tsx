import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PersonalFundsCard from "../PersonalFundsCard";
import type { PersonalFundRequest } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §9.2, CA-07).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));
let allowed: string[] = [];
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (k: string) => allowed.includes(k) }),
}));

const request = (can_add_expenses: boolean): PersonalFundRequest => ({
  fund_request_id: "fr-1",
  request_number: "SF-1",
  purpose: null,
  status: "fondos_entregados",
  request_currency: "BOB",
  due_back_date: null,
  amounts_by_currency: [],
  expenses: [],
  can_add_expenses,
});
const renderCard = (requests: PersonalFundRequest[]) =>
  render(
    <MemoryRouter>
      <PersonalFundsCard requests={requests} today="2026-09-21" />
    </MemoryRouter>,
  );
const addLink = () => screen.queryByRole("link", { name: "dashboard.personal.funds.addExpenses" });

describe("PersonalFundsCard", () => {
  beforeEach(() => {
    allowed = ["fund_request.create", "fund_expense.read", "fund_expense.create"];
  });

  it("Crear solicitud aparece también con la lista vacía", () => {
    renderCard([]);
    expect(screen.getByText("dashboard.personal.funds.createRequest").closest("a")).toHaveAttribute(
      "href",
      "/fund-requests/new",
    );
  });

  it("Subir gastos: ícono con nombre accesible y título que abre el formulario de esa solicitud", () => {
    renderCard([request(true)]);
    const link = addLink()!;
    expect(link).toHaveAttribute("href", "/fund-requests/fr-1/expenses?new=1");
    expect(link).toHaveAttribute("title", "dashboard.personal.funds.addExpenses");
  });

  it("oculto si la solicitud no admite gastos", () => {
    renderCard([request(false)]);
    expect(addLink()).toBeNull();
  });

  it.each([["fund_expense.read"], ["fund_expense.create"]])("oculto sin %s", (missing) => {
    allowed = allowed.filter((k) => k !== missing);
    renderCard([request(true)]);
    expect(addLink()).toBeNull();
  });

  it("sin fund_request.create no ofrece crear", () => {
    allowed = [];
    renderCard([]);
    expect(screen.queryByText("dashboard.personal.funds.createRequest")).toBeNull();
  });
});
