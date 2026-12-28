import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PersonalApprovalsCard from "../PersonalApprovalsCard";
import type { PersonalApprovalSummary } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §9.2, CA-11).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));
let allowed: string[] = [];
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (k: string) => allowed.includes(k) }),
}));

const summary = (over: Partial<PersonalApprovalSummary["funds"]> = {}, hours = 0): PersonalApprovalSummary => ({
  has_staff_record: true,
  timesheets: { work_orders: hours, people: hours * 2 },
  funds: { requests: 0, expenses: 0, requesters: 0, ...over },
});
const renderCard = (data: PersonalApprovalSummary | undefined, isError = false, onRetry = vi.fn()) =>
  render(
    <MemoryRouter>
      <PersonalApprovalsCard data={data} isError={isError} onRetry={onRetry} />
    </MemoryRouter>,
  );
const hrefs = () => screen.queryAllByRole("link").map((a) => a.getAttribute("href"));

describe("PersonalApprovalsCard", () => {
  beforeEach(() => {
    allowed = [];
  });

  it("oculta sin pendientes ni permiso", () => {
    const { container } = renderCard(summary());
    expect(container).toBeEmptyDOMElement();
  });

  it("visible con el permiso aunque no haya pendientes", () => {
    allowed = ["timesheet_approval.approve", "timesheet_approval.read"];
    renderCard(summary());
    expect(screen.getByText("dashboard.personal.management.title")).toBeInTheDocument();
    expect(hrefs()).toEqual(["/timesheet/approvals"]);
  });

  it("muestra los cinco contadores y los enlaces con pendientes", () => {
    allowed = ["timesheet_approval.read"];
    renderCard(summary({ requests: 1, expenses: 3, requesters: 2 }, 4));
    expect(screen.getByTestId("approvals-workOrders")).toHaveTextContent("4");
    expect(screen.getByTestId("approvals-people")).toHaveTextContent("8");
    expect(screen.getByTestId("approvals-expenses")).toHaveTextContent("3");
    expect(screen.getByTestId("approvals-requesters")).toHaveTextContent("2");
    expect(hrefs()).toEqual([
      "/timesheet/approvals",
      "/fund-requests/approvals",
      "/fund-requests/approvals?tab=expenses",
    ]);
  });

  it("sin timesheet_approval.read no enlaza la cola de horas", () => {
    renderCard(summary({ requests: 1 }, 2));
    expect(hrefs()).toEqual(["/fund-requests/approvals"]);
  });

  it("con error: reintentar solo si tiene el permiso de aprobar", () => {
    const { container, unmount } = renderCard(undefined, true);
    expect(container).toBeEmptyDOMElement();
    unmount();
    allowed = ["timesheet_approval.approve"];
    const onRetry = vi.fn();
    renderCard(undefined, true, onRetry);
    fireEvent.click(screen.getByRole("button", { name: "dashboard.personal.error.retry" }));
    expect(onRetry).toHaveBeenCalled();
  });
});
