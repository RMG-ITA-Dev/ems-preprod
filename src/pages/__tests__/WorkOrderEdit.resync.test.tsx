import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * BUG 1113-233 — Resincronizar reemplaza las líneas de presupuesto desde la matriz. Solo con la OT en
 * Draft: el botón se deshabilita en Pending_Approval/Approved/Rejected (también para el admin), el
 * modal de confirmación avisa del reemplazo irreversible antes de llamar a la RPC, y un modal abierto
 * en Draft no confirma si la OT se bloquea con la pantalla abierta. El backend (WORK_ORDER_NOT_DRAFT
 * en sync_worksheet_to_wo_budget) es la fuente de verdad; esto cubre el lado de la UI.
 */

const refs = vi.hoisted(() => ({
  roleKey: "manager" as string,
  staffId: "manager-of-this-engagement" as string,
  approvalStatus: "Draft" as string,
  currency: "BOB" as string,
  isPending: false,
  mutateAsync: null as any,
  // Referencia estable entre renders (un objeto nuevo por render dispara los efectos en loop).
  workOrder: null as any,
}));

vi.mock("@/components/forms/WorkOrderForm", () => ({
  WorkOrderForm: () => <div data-testid="work-order-form" />,
  WorkOrderStatusBadge: () => null,
  WorkOrderTrackStatus: () => null,
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useParams: () => ({ id: "wo-1" }),
    useSearchParams: () => [new URLSearchParams()],
    useLocation: () => ({ key: "default", pathname: "/work-orders/wo-1", search: "" }),
  };
});

vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: () => ({
    blocker: { state: "unblocked" as const, reset: vi.fn(), proceed: vi.fn() },
    allowNextNavigation: vi.fn(),
  }),
}));

vi.mock("@/hooks/useLanguage", () => ({
  useLanguage: () => ({ currentLanguage: "es", isLoading: false, changeLanguage: vi.fn() }),
}));

function makeWorkOrder() {
  const approved = refs.approvalStatus === "Approved";
  return {
    wo_id: "wo-1",
    engagement_id: "eng-1",
    currency: refs.currency,
    season_mode: "High",
    tax_rate: 0.13,
    adjustment_amount: 0,
    approval_status: refs.approvalStatus,
    approved_by: null,
    approved_at: approved ? "2026-06-10T00:00:00Z" : null,
    notes: null,
    risk_status: approved ? "Approved" : "Pending",
    budget_lines: [],
    expense_budget: [],
    engagement: {
      engagement_id: "eng-1",
      engagement_code: "E-001",
      engagement_name: "Auditoria",
      client: { client_legal_name: "Cliente Demo" },
      partner_id: "partner-of-this-engagement",
      manager_id: "manager-of-this-engagement",
      sqr_id: null,
      funcion: 1,
      work_order_required: true,
      engagement_state_override: null,
    },
  };
}

vi.mock("@/hooks/useEmsData", () => {
  const staffingRows = [{ id: "req-1", category_id: "cat-1", staff_count: 1, requirement_skills: [] }];
  const stableStaffing = { data: staffingRows, isLoading: false, isError: false };
  const empty = { data: [] };
  return {
    useWorkOrderById: () => {
      if (!refs.workOrder) refs.workOrder = makeWorkOrder();
      return { data: refs.workOrder, isLoading: false };
    },
    useSetting: () => "0.13",
    useCategories: () => empty,
    useExpenseTypes: () => empty,
    useServices: () => empty,
    useActiveSkills: () => empty,
    useWorkOrderStaffingRequirements: () => stableStaffing,
  };
});

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: refs.staffId, category: { can_approve_wo: true } } }),
}));

vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => true, scope: () => "firm", roleKey: refs.roleKey }),
}));

// Matriz vinculada a esta OT: sin esto el botón Resincronizar no se muestra.
const linkedWorksheet = { id: "ws-1", wo_id: "wo-1" };
vi.mock("@/hooks/useWorksheetData", () => ({
  useWorksheetByEngagementId: () => ({ data: linkedWorksheet }),
}));

vi.mock("@/hooks/useUserRole", () => ({
  useUserRole: () => ({ isAdmin: refs.roleKey === "admin" }),
}));

vi.mock("@/hooks/useWorksheetMutations", () => ({
  useResyncWorksheetToWorkOrder: () => ({ mutateAsync: refs.mutateAsync, isPending: refs.isPending }),
}));

vi.mock("@/hooks/mutations", () => {
  const m = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return {
    useUpdateWorkOrder: m,
    useCreateBudgetLine: m,
    useUpdateBudgetLine: m,
    useDeleteBudgetLine: m,
    useCreateExpenseBudget: m,
    useUpdateExpenseBudget: m,
    useDeleteExpenseBudget: m,
    useSubmitWorkOrder: m,
    useApproveWorkOrder: m,
    useApproveRisk: m,
    useApproveEmergencyReview: m,
    useApproveEmergencyPartner: m,
    useRejectRisk: m,
    useRevertSocioApproval: m,
    useRevertRiskApproval: m,
    useCompleteRiskAssessment: m,
    useRejectWorkOrder: m,
    useUnsubmitWorkOrder: m,
    useUpsertPaymentPlan: m,
    useBatchUpsertInstallments: m,
    useDeletePaymentPlan: m,
    useUpdateInstallmentStatus: m,
    useUpdateCollectionDate: m,
    useUpdateInstallmentExchangeRate: m,
    useRescheduleInstallment: m,
    useRecordInstallmentConfirmation: m,
    useWithdrawBillingRequest: m,
    useSubmitBillingRequest: m,
    useReturnBillingRequest: m,
    useAddInstallmentNote: m,
    useEditInstallmentNote: m,
    useDeleteInstallmentNote: m,
    useSaveWorkOrderStaffing: m,
    useCreateExpenseReimbursementRow: m,
    useSetExpenseReimbursementAmount: m,
    useAddInstallmentAdjustment: m,
    useDeleteInstallmentAdjustment: m,
    useSetInstallmentCurrency: m,
  };
});

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: any) => <div>{children}</div>,
}));

vi.mock("@/components/ui/leave-page-dialog", () => ({
  LeavePageDialog: () => null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es", changeLanguage: vi.fn() } }),
}));

vi.mock("sonner", async () => {
  const actual = await vi.importActual("sonner");
  return { ...actual, toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } };
});

import WorkOrderEdit from "../WorkOrderEdit";

const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

function renderPage() {
  const client = qc();
  const utils = render(
    <QueryClientProvider client={client}>
      <WorkOrderEdit />
    </QueryClientProvider>,
  );
  const rerender = () =>
    utils.rerender(
      <QueryClientProvider client={client}>
        <WorkOrderEdit />
      </QueryClientProvider>,
    );
  return { ...utils, rerender };
}

// El botón de la cabecera; el de confirmar del modal tiene el mismo texto y vive dentro del alertdialog.
const resyncButton = () => screen.getByRole("button", { name: "workMatrix.resyncToWorkOrder" });

describe("WorkOrderEdit — Resincronizar solo en Draft (BUG 1113-233)", () => {
  beforeEach(() => {
    refs.workOrder = null;
    refs.roleKey = "manager";
    refs.staffId = "manager-of-this-engagement";
    refs.approvalStatus = "Draft";
    refs.currency = "BOB";
    refs.isPending = false;
    refs.mutateAsync = vi.fn().mockResolvedValue(undefined);
  });

  it.each([
    ["admin", "someone-else"],
    ["manager", "manager-of-this-engagement"],
  ])("Draft + %s: el click abre el modal de reemplazo irreversible sin llamar a la RPC", (role, staff) => {
    refs.roleKey = role;
    refs.staffId = staff;
    renderPage();

    expect(resyncButton()).toBeEnabled();
    fireEvent.click(resyncButton());

    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("workMatrix.resyncConfirmTitle")).toBeInTheDocument();
    expect(within(dialog).getByText("workMatrix.resyncConfirmDescription")).toBeInTheDocument();
    expect(refs.mutateAsync).not.toHaveBeenCalled();
  });

  it("Draft: Cancelar cierra el modal sin llamar a la RPC", () => {
    renderPage();
    fireEvent.click(resyncButton());
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "common.cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(refs.mutateAsync).not.toHaveBeenCalled();
  });

  it("Draft: Confirmar llama a la RPC una vez con la matriz y la OT", () => {
    renderPage();
    fireEvent.click(resyncButton());
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "workMatrix.resyncToWorkOrder" }),
    );

    expect(refs.mutateAsync).toHaveBeenCalledTimes(1);
    expect(refs.mutateAsync).toHaveBeenCalledWith({ worksheetId: "ws-1", woId: "wo-1" });
  });

  it.each(["Pending_Approval", "Approved", "Rejected"])(
    "%s: el botón está deshabilitado, también para el admin",
    (status) => {
      refs.approvalStatus = status;
      refs.roleKey = "admin";
      refs.staffId = "someone-else";
      renderPage();

      expect(resyncButton()).toBeDisabled();
    },
  );

  it("modal abierto en Draft: si la OT pasa a Approved, Confirmar queda deshabilitado y no llama a la RPC", () => {
    const { rerender } = renderPage();
    fireEvent.click(resyncButton());
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    refs.approvalStatus = "Approved";
    refs.workOrder = makeWorkOrder();
    rerender();

    const confirm = within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "workMatrix.resyncToWorkOrder",
    });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(refs.mutateAsync).not.toHaveBeenCalled();
  });

  it("con la mutación en curso, Confirmar queda deshabilitado", () => {
    const { rerender } = renderPage();
    fireEvent.click(resyncButton());
    refs.isPending = true;
    rerender();

    expect(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "common.loading" }),
    ).toBeDisabled();
  });

  it("Draft en USDT: el botón está deshabilitado (comportamiento previo)", () => {
    refs.currency = "USDT";
    renderPage();
    expect(resyncButton()).toBeDisabled();
  });
});
