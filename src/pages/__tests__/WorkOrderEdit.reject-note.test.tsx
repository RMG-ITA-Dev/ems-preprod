import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// ── Stable spy ────────────────────────────────────────────────────────────────
const mockRejectAsync = vi.hoisted(() => vi.fn().mockResolvedValue({}));

// ── Routing ───────────────────────────────────────────────────────────────────
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useParams: () => ({ id: "wo-1" }),
    // dash_socio: WorkOrderEdit.tsx ahora lee ?tab=payment vía useSearchParams (deep-link
    // desde el tablero de Socio, Bloque C) -- sin este mock, useSearchParams revienta con
    // "useLocation() may be used only in the context of a <Router>" porque este archivo
    // no envuelve WorkOrderEdit en un MemoryRouter.
    useSearchParams: () => [new URLSearchParams()],
    // Cancelar vuelve a donde se entro (navigate(-1)) salvo que la OT se haya abierto
    // directamente, que es lo que dice location.key === 'default'.
    useLocation: () => ({ key: "default", pathname: "/work-orders/wo-1", search: "" }),
  };
});

// ── Page-leave lock ───────────────────────────────────────────────────────────
vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: () => ({
    blocker: { state: "unblocked" as const, reset: vi.fn(), proceed: vi.fn() },
    allowNextNavigation: vi.fn(),
  }),
}));

// ── Language hook (used by WorkOrderForm) ─────────────────────────────────────
vi.mock("@/hooks/useLanguage", () => ({
  useLanguage: () => ({ currentLanguage: "es", isLoading: false, changeLanguage: vi.fn() }),
}));

// ── Data ──────────────────────────────────────────────────────────────────────
const pendingWorkOrder = {
  wo_id: "wo-1",
  engagement_id: "eng-1",
  currency: "BOB",
  season_mode: "High",
  tax_rate: 0.13,
  adjustment_amount: 0,
  approval_status: "Pending_Approval",
  approved_by: null,
  approved_at: null,
  notes: null,
  budget_lines: [],
  expense_budget: [],
  engagement: {
    engagement_code: "E-001",
    engagement_name: "Auditoria",
    client: { client_legal_name: "Cliente Demo" },
  },
};

const draftWithNote = { ...pendingWorkOrder, approval_status: "Draft", notes: "Falta CEAC" };
const draftNoNote   = { ...pendingWorkOrder, approval_status: "Draft", notes: null };

let mockWorkOrderData: typeof pendingWorkOrder = pendingWorkOrder;

vi.mock("@/hooks/useEmsData", () => {
  // Stable (not a fresh [] per call) so the WorkOrderEdit staffing-hydration
  // useEffect (dep: staffingRows) doesn't see a new reference on every render
  // and loop forever re-hydrating an "empty" array.
  // 0923-196: non-empty — Staffing is now required to submit for approval, and
  // this suite's focus (reject note) is orthogonal to Staffing state.
  const staffingRows = [{ id: "req-1", category_id: "cat-1", staff_count: 1, requirement_skills: [] }];
  return {
    useWorkOrderById: () => ({ data: mockWorkOrderData, isLoading: false }),
    useSetting: () => "0.13",
    useCategories: () => ({ data: [] }),
    useExpenseTypes: () => ({ data: [] }),
    useServices: () => ({ data: [] }),
    useActiveSkills: () => ({ data: [] }),
    useWorkOrderStaffingRequirements: () => ({ data: staffingRows, isLoading: false, isError: false }),
  };
});

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({
    staffRecord: { staff_id: "staff-1", category: { can_approve_wo: true } },
  }),
}));

vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => true, scope: () => "firm", roleKey: "admin" }),
}));

vi.mock("@/hooks/useWorksheetData", () => ({
  useWorksheetByEngagementId: () => ({ data: undefined }),
}));

vi.mock("@/hooks/useUserRole", () => ({
  useUserRole: () => ({ isAdmin: true }),
}));

vi.mock("@/hooks/useWorksheetMutations", () => ({
  useResyncWorksheetToWorkOrder: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/mutations", () => ({
  useUpdateWorkOrder:     () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateBudgetLine:    () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateBudgetLine:    () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteBudgetLine:    () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateExpenseBudget: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateExpenseBudget: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteExpenseBudget: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSubmitWorkOrder:     () => ({ mutateAsync: vi.fn(), isPending: false }),
  useApproveWorkOrder:    () => ({ mutateAsync: vi.fn(), isPending: false }),
  useApproveRisk:             () => ({ mutateAsync: vi.fn(), isPending: false }),
  useApproveEmergencyReview:  () => ({ mutateAsync: vi.fn(), isPending: false }),
  useApproveEmergencyPartner: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRejectRisk:              () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRevertSocioApproval:     () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRevertRiskApproval:      () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCompleteRiskAssessment:  () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRejectWorkOrder:     () => ({ mutateAsync: mockRejectAsync, isPending: false }),
  useUnsubmitWorkOrder:   () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpsertPaymentPlan:       () => ({ mutateAsync: vi.fn(), isPending: false }),
  useBatchUpsertInstallments: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeletePaymentPlan:       () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateInstallmentStatus: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCollectionDate:    () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateInstallmentExchangeRate: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false }),
  // Cobranzas Fase 3: la sección del plan de pagos ahora también usa estos dos. Sin ellos en
  // el mock del barrel, el componente revienta al montar.
  useRescheduleInstallment: () => ({ mutate: vi.fn(), isPending: false }),
  useRecordInstallmentConfirmation: () => ({ mutate: vi.fn(), isPending: false }),
  useWithdrawBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useSubmitBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  useReturnBillingRequest: () => ({ mutate: vi.fn(), isPending: false }),
  // Cobranzas Fase 4: el hilo de notas de la sección del plan de pagos.
  useAddInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useEditInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteInstallmentNote: () => ({ mutate: vi.fn(), isPending: false }),
  useSaveWorkOrderStaffing:   () => ({ mutateAsync: vi.fn(), isPending: false }),
  // Cobranzas Fase 7: las dos RPC con las que Contabilidad le factura al cliente los gastos
  // ya ejecutados.
  useCreateExpenseReimbursementRow: () => ({ mutate: vi.fn(), isPending: false }),
  useSetExpenseReimbursementAmount: () => ({ mutate: vi.fn(), isPending: false }),
  // Cobranzas Fase 9: ajustes sobre una cuota, y la moneda de la fila de gastos.
  useAddInstallmentAdjustment: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteInstallmentAdjustment: () => ({ mutate: vi.fn(), isPending: false }),
  useSetInstallmentCurrency: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: any) => <div>{children}</div>,
}));

vi.mock("@/components/ui/leave-page-dialog", () => ({
  LeavePageDialog: () => null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: "es", changeLanguage: vi.fn() },
  }),
}));

vi.mock("sonner", async () => {
  const actual = await vi.importActual("sonner");
  return { ...actual, toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } };
});

// ── Import under test ─────────────────────────────────────────────────────────
import WorkOrderEdit from "../WorkOrderEdit";

// ── Helpers ───────────────────────────────────────────────────────────────────
function makeQC() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderPage() {
  return render(
    <QueryClientProvider client={makeQC()}>
      <WorkOrderEdit />
    </QueryClientProvider>
  );
}

// ── Tests ─────────────────────────────────────────────────────────────────────
describe("WorkOrderEdit — Rejection Note (feat/0527-126)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWorkOrderData = pendingWorkOrder;
  });

  it("RN1: dialog opens on Rechazar button click", async () => {
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByText("workOrders.reject"));
    });

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("workOrders.rejectDialogTitle")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("workOrders.rejectNotePlaceholder")).toBeInTheDocument();
    expect(screen.getByText("workOrders.rejectDialogConfirm")).toBeInTheDocument();
  });

  it("RN2: cancel closes dialog without calling mutateAsync", async () => {
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByText("workOrders.reject"));
    });

    // Use within(alertdialog) to avoid ambiguity with the form's own Cancel button
    const dialog = screen.getByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByText("common.cancel"));
    });

    expect(mockRejectAsync).not.toHaveBeenCalled();
  });

  it("RN3: confirm with note calls mutateAsync with { woId, notes }", async () => {
    renderPage();

    await act(async () => {
      fireEvent.click(screen.getByText("workOrders.reject"));
    });

    fireEvent.change(
      screen.getByPlaceholderText("workOrders.rejectNotePlaceholder"),
      { target: { value: "Falta CEAC" } }
    );

    await act(async () => {
      fireEvent.click(screen.getByText("workOrders.rejectDialogConfirm"));
    });

    await waitFor(() => {
      expect(mockRejectAsync).toHaveBeenCalledWith({ woId: "wo-1", notes: "Falta CEAC" });
    });
  });

  it("RN4: Draft WO with existing note shows rejection banner", () => {
    mockWorkOrderData = draftWithNote;
    renderPage();

    const label = screen.getByText("workOrders.rejectionNoteLabel");
    expect(label).toBeInTheDocument();
    expect(label.parentElement?.textContent).toContain("Falta CEAC");
  });

  it("RN5: Draft WO with null note shows no banner", () => {
    mockWorkOrderData = draftNoNote;
    renderPage();

    expect(screen.queryByText("workOrders.rejectionNoteLabel")).not.toBeInTheDocument();
  });
});
