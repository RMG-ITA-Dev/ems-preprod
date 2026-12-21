import React from "react";
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TabErrorBoundary } from "@/components/dashboard/TabErrorBoundary";
import { EncargoTab } from "../tabs/EncargoTab";
import { emptyEngagementOverviewPayload, type EngagementOverviewPayload } from "../tabs/encargoOverviewTypes";

// dash_encargo (bugs/dashboard/encargo/plan_v2.md §9.3): reemplaza el mock legacy de
// supabase.from(...).select()... por mocks de los hooks propios de la pestaña
// (useDashboardEngagements/useEncargoOverview), mismo patrón que CarteraTab.test.tsx
// (mockUseCarteraOverview). Solo se mantiene un mock mínimo de supabase.from() para
// StaffHoursDetailDialog, que queda intacto (decisiones.md §4.7 / plan_v2.md §5.6).

// Polyfills for Radix UI primitives not implemented in jsdom
if (typeof window !== "undefined") {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => undefined;
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => undefined;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts && Object.keys(opts).length > 0) {
        const pairs = Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",");
        return `${key}(${pairs})`;
      }
      return key;
    },
    i18n: { language: "en" },
  }),
}));

let dashboardState: Record<string, unknown> = {};
const mockSetSelectedEngagementId = vi.fn((id: string | null) => {
  dashboardState = { ...dashboardState, selectedEngagementId: id };
});
// «Incluir finalizados» vive en el contexto (review.md it.1 SF-01): el setter actualiza el estado
// y fuerza el re-render del componente que llamó useDashboard, como lo haría el contexto real.
let forceRender: () => void = () => undefined;
const mockSetIncludeFinalized = vi.fn((include: boolean) => {
  dashboardState = { ...dashboardState, includeFinalizedEngagements: include };
  forceRender();
});
vi.mock("@/contexts/DashboardContext", () => ({
  useDashboard: () => {
    const [, force] = React.useReducer((n: number) => n + 1, 0);
    forceRender = force as () => void;
    return dashboardState;
  },
}));

let mobile = false;
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => mobile }));

const mockUseDashboardEngagements = vi.fn();
vi.mock("@/hooks/useDashboardEngagements", () => ({
  useDashboardEngagements: (...args: unknown[]) => mockUseDashboardEngagements(...args),
}));

const mockUseEncargoOverview = vi.fn();
vi.mock("@/hooks/useEncargoOverview", () => ({
  useEncargoOverview: (...args: unknown[]) => mockUseEncargoOverview(...args),
}));

// 261215-horas_usadas: el detalle de horas lee un RPC propio (useEngagementHoursDetail); la
// pestaña lo carga con React.lazy al abrirlo. Se mockea el hook para no tocar Supabase.
const mockUseEngagementHoursDetail = vi.fn();
vi.mock("@/hooks/useEngagementHoursDetail", () => ({
  useEngagementHoursDetail: (...args: unknown[]) => mockUseEngagementHoursDetail(...args),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {},
}));

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

function baseDashboardState(overrides: Record<string, unknown> = {}) {
  return {
    selectedEngagementId: "eng-001",
    setSelectedEngagementId: mockSetSelectedEngagementId,
    includeFinalizedEngagements: false,
    setIncludeFinalizedEngagements: mockSetIncludeFinalized,
    startDateStr: "2026-10-01",
    endDateStr: "2026-12-20",
    ...overrides,
  };
}

function payloadWith(detail: EngagementOverviewPayload["detail"], metaOverrides: Partial<EngagementOverviewPayload["meta"]> = {}): EngagementOverviewPayload {
  const base = emptyEngagementOverviewPayload();
  return {
    meta: {
      ...base.meta,
      engagement_id: "eng-001",
      engagement_code: "E-001",
      selected_accessible: true,
      range_mode: "full",
      period_start: "2026-01-05",
      period_end: "2026-12-20",
      cumulative_through: "2026-12-20",
      budget_status: "approved",
      ...metaOverrides,
    },
    detail,
  };
}

const FULL_DETAIL: EngagementOverviewPayload["detail"] = {
  kpis: {
    staffing: { current: { logged: 3, assigned: 5 }, previous: { logged: 4, assigned: 5 } },
    pending_approval: { last_week_hours: 7, aged_hours: 4 },
    last_time_entry: { date: "2026-09-21", days: 0 },
    last_approval: { date: "2026-09-20", days: 1 },
  },
  budget: {
    budget_hours: 53,
    approved_hours: 30,
    pending_hours: 10,
    actual_hours: 40,
    cumulative_hours: 40,
    remaining_hours: 13,
    consumed_percent: 75.5,
    over_budget: false,
  },
  category_totals: [
    { category_id: "cat-1", category_name: "Senior", display_order: 1, budget_hours: 8, cumulative_hours: 6, over_budget: false },
  ],
  breakdown: [
    {
      category_id: "cat-1",
      category_name: "Senior",
      category_display_order: 1,
      activity_id: "act-1",
      activity_code: "ACT1",
      activity_description: "Planificacion",
      budget_hours: 8,
      actual_hours: 6,
      variance_hours: 2,
    },
  ],
  team: {
    partner: { staff_id: "s1", display_name: "Juan Socio" },
    manager: { staff_id: "s2", display_name: "Ana Gerente" },
    encargado: { staff_id: "s3", display_name: "Luis Encargado" },
    specialist_it: { staff_id: "s4", display_name: "Eva IT" },
    specialist_tax: null,
    sqr: { staff_id: "s5", display_name: "Pedro SQR" },
  },
  staffing: {
    undistributed_hours: 0,
    people: [
      {
        staff_id: "s6",
        display_name: "Worker A",
        category_id: "cat-1",
        category_name: "Senior",
        own_category_name: "Senior",
        is_sqr: false,
        is_partner_exec: false,
        reference_hours: 120,
        has_assignment: true,
        has_budget: true,
        approved: 30,
        pending: 8,
      },
    ],
    weeks: [
      { week_start: "2026-12-14", week_end: "2026-12-20", is_current: true, rows: [{ staff_id: "s6", approved: 3, pending: 1 }] },
    ],
  },
  expenses: {
    budget_bob: 6960,
    executed_bob: 300,
    executed_percent: 4.3,
    approved: [{ fre_id: "fre-1", expense_date: "2026-09-16", description: "Viaticos", amount: 300, currency: "BOB", amount_bob: 300, status: "revisado_asistente" }],
    pending: [{ fre_id: "fre-2", expense_date: "2026-09-17", description: "Combustible", amount: 100, currency: "BOB", amount_bob: 100, status: "aprobado_gerente" }],
    requests: [
      { fr_wo_id: "frwo-1", fund_request_id: "fr-1", request_number: "FR-1", allocated_amount: 500, currency: "BOB", allocated_amount_bob: 500, display_status: "desembolsado", decided_at: "2026-09-01", submitted_at: "2026-08-30" },
    ],
  },
  approval_queue: {
    total_hours: 18,
    distinct_people: 2,
    items: [
      { staff_id: "s7", staff_name: "Worker Alert1", hours: 7, weeks_old: 3, alert: true },
      { staff_id: "s8", staff_name: "Worker Alert2", hours: 11, weeks_old: 6, alert: true },
    ],
  },
};

const EMPTY_DETAIL: EngagementOverviewPayload["detail"] = {
  kpis: {
    staffing: { current: { logged: 0, assigned: 0 }, previous: { logged: 0, assigned: 0 } },
    pending_approval: { last_week_hours: 0, aged_hours: 0 },
    last_time_entry: { date: null, days: null },
    last_approval: { date: null, days: null },
  },
  budget: {
    budget_hours: 0,
    approved_hours: 0,
    pending_hours: 0,
    actual_hours: 0,
    cumulative_hours: 0,
    remaining_hours: 0,
    consumed_percent: null,
    over_budget: false,
  },
  category_totals: [],
  breakdown: [],
  team: { partner: null, manager: null, encargado: null, specialist_it: null, specialist_tax: null, sqr: null },
  staffing: { undistributed_hours: 0, people: [], weeks: [] },
  expenses: { budget_bob: 0, executed_bob: 0, executed_percent: 0, approved: [], pending: [], requests: [] },
  approval_queue: { total_hours: 0, distinct_people: 0, items: [] },
};

const ENGAGEMENTS = [{ engagement_id: "eng-001", engagement_code: "E-001", engagement_name: "Encargo Uno", client_legal_name: "Cliente Uno", end_date: null }];

const originalConsoleError = console.error.bind(console);
beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation((msg: unknown, ...rest: unknown[]) => {
    const s = typeof msg === "string" ? msg : "";
    if (s.includes("not wrapped in act") || s.includes("aria-describedby") || s.includes("boom")) return;
    originalConsoleError(msg, ...rest);
  });
});
afterAll(() => {
  vi.mocked(console.error).mockRestore();
});

describe("EncargoTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mobile = false;
    dashboardState = baseDashboardState();
    mockUseDashboardEngagements.mockReturnValue({ data: ENGAGEMENTS, isLoading: false });
    mockUseEncargoOverview.mockReturnValue({ data: payloadWith(FULL_DETAIL), isLoading: false, isError: false, error: null });
    mockUseEngagementHoursDetail.mockReturnValue({
      data: { meta: { selected_accessible: true }, rows: [], inconsistencies: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
  });

  it("(a) sin selectedEngagementId -> placeholder noSelection", async () => {
    dashboardState = baseDashboardState({ selectedEngagementId: null });
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.noSelection");
  });

  it("(b) payload accesible pero vacío (sin desglose/staffing/gastos) -> renderiza sin romper", async () => {
    mockUseEncargoOverview.mockReturnValue({ data: payloadWith(EMPTY_DETAIL), isLoading: false, isError: false, error: null });
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(screen.getByText("dashboard.encargo.noData")).toBeInTheDocument();
    expect(screen.getAllByText("dashboard.encargo.kpis.never").length).toBe(2);
    expect(screen.getByText("dashboard.encargo.approvalQueue.empty")).toBeInTheDocument();
  });

  it("(c) payload completo -> 4 KPI, consumo, desglose, equipo, staffing, gastos, cola de aprobación", async () => {
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(screen.getByText("dashboard.encargo.kpis.pendingApproval")).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.kpis.lastTimeEntry")).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.kpis.lastApproval")).toBeInTheDocument();
    expect(screen.getByText("76%")).toBeInTheDocument(); // Math.round(75.5)
    expect(screen.getByText("Planificacion")).toBeInTheDocument();
    expect(screen.getByText("Juan Socio")).toBeInTheDocument();
    expect(screen.getByText("Worker A")).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.expenses.approvedRecent")).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.expenses.requests")).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.expenses.pendingExpenses")).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.approvalQueue.title")).toBeInTheDocument();
    expect(screen.getByText(/Worker Alert1/)).toBeInTheDocument();
    expect(screen.getByText(/Worker Alert2/)).toBeInTheDocument();
  });

  it("(j) Cola de Aprobación: severidad critical = item.alert del backend (review.md iteración 1, MF-05, sin escalón 2x) y '+N más' por persona", async () => {
    // Orden descendente por weeks_old, igual que ya lo entrega el backend (ORDER BY
    // weeks_old DESC) -- el frontend no reordena, solo corta a 5.
    const manyItems = [
      { staff_id: "p1", staff_name: "Persona 1 Critica", hours: 5, weeks_old: 6, alert: true },
      { staff_id: "p2", staff_name: "Persona 2 Critica", hours: 5, weeks_old: 5, alert: true },
      { staff_id: "p3", staff_name: "Persona 3 Critica", hours: 5, weeks_old: 4, alert: true },
      { staff_id: "p4", staff_name: "Persona 4 Critica", hours: 5, weeks_old: 3, alert: true },
      { staff_id: "p5", staff_name: "Persona 5", hours: 5, weeks_old: 2, alert: false },
      { staff_id: "p6", staff_name: "Persona 6 Oculta", hours: 5, weeks_old: 1, alert: false },
    ];
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith({
        ...FULL_DETAIL,
        approval_queue: { total_hours: 30, distinct_people: manyItems.length, items: manyItems },
      }),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.approvalQueue.title");

    // Sin escalón intermedio (MF-05): TODAS las filas con alert=true llevan el badge rojo
    // con aria-label "critical", sin importar cuántas semanas de antigüedad tengan -- p1..p4
    // son las 4 primeras (orden por weeks_old DESC, ya lo entrega así el backend).
    expect(screen.getAllByLabelText("dashboard.encargo.approvalQueue.critical")).toHaveLength(4);
    expect(screen.getByText(/Persona 1 Critica/)).toBeInTheDocument();
    expect(screen.getByText(/Persona 4 Critica/)).toBeInTheDocument();
    // Persona 5 (alert=false) no lleva badge crítico.
    expect(screen.getByText(/Persona 5/)).toBeInTheDocument();

    // Se muestran las primeras 5 -- "Persona 6 Oculta" queda en la 6ta posición y no se
    // renderiza, pero sí se cuenta en el "+1 más".
    expect(screen.queryByText(/Persona 6 Oculta/)).not.toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.approvalQueue.more(count=1)")).toBeInTheDocument();
  });

  it("(d) no aparece ningún rótulo de honorario ni de realización", async () => {
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(screen.queryByText(/honorario/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/realiz/i)).not.toBeInTheDocument();
    expect(screen.queryByText("dashboard.encargo.agreedFee")).not.toBeInTheDocument();
    expect(screen.queryByText("dashboard.encargo.realization")).not.toBeInTheDocument();
  });

  it("(e) 'Ver detalle de horas' sigue abriendo StaffHoursDetailDialog", async () => {
    const user = userEvent.setup();
    render(<EncargoTab />, { wrapper: createWrapper() });
    const button = await screen.findByRole("button", { name: /dashboard\.encargo\.viewHoursDetail/i });
    await user.click(button);
    await screen.findByText("dashboard.encargo.hoursDetail.title");
  });

  it("(f) selected_accessible:false -> limpia la selección y muestra accessChanged, sin romper la lista", async () => {
    mockUseEncargoOverview.mockReturnValue({
      data: { meta: { ...emptyEngagementOverviewPayload().meta, engagement_id: "eng-001", selected_accessible: false }, detail: null },
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.accessChanged");
    expect(mockSetSelectedEngagementId).toHaveBeenCalledWith(null);
  });

  it("(h) autoselección: sin selección y engagements cargados -> elige el de end_date mínimo no nulo (incluye vencidos, NULL al final)", async () => {
    dashboardState = baseDashboardState({ selectedEngagementId: null });
    mockUseDashboardEngagements.mockReturnValue({
      data: [
        { engagement_id: "eng-future", engagement_code: "E-FUT", engagement_name: "Futuro", client_legal_name: "Cliente", end_date: "2026-12-01" },
        { engagement_id: "eng-overdue", engagement_code: "E-OVD", engagement_name: "Vencido", client_legal_name: "Cliente", end_date: "2026-08-01" },
        { engagement_id: "eng-null", engagement_code: "E-NUL", engagement_name: "SinFecha", client_legal_name: "Cliente", end_date: null },
      ],
      isLoading: false,
    });

    render(<EncargoTab />, { wrapper: createWrapper() });

    // eng-overdue (2026-08-01, vencido respecto a hoy) es el mínimo no nulo -- gana sobre
    // eng-future (más lejano) y se ignora eng-null (sin fecha, nunca se autoselecciona).
    await waitFor(() => expect(mockSetSelectedEngagementId).toHaveBeenCalledWith("eng-overdue"));
    expect(mockSetSelectedEngagementId).toHaveBeenCalledTimes(1);
  });

  it("(i) autoselección corre una sola vez por montaje: no pelea con una deselección manual posterior", async () => {
    dashboardState = baseDashboardState({ selectedEngagementId: null });
    mockUseDashboardEngagements.mockReturnValue({
      data: [
        { engagement_id: "eng-future", engagement_code: "E-FUT", engagement_name: "Futuro", client_legal_name: "Cliente", end_date: "2026-12-01" },
        { engagement_id: "eng-overdue", engagement_code: "E-OVD", engagement_name: "Vencido", client_legal_name: "Cliente", end_date: "2026-08-01" },
      ],
      isLoading: false,
    });

    const { rerender } = render(<EncargoTab />, { wrapper: createWrapper() });
    await waitFor(() => expect(mockSetSelectedEngagementId).toHaveBeenCalledWith("eng-overdue"));
    expect(mockSetSelectedEngagementId).toHaveBeenCalledTimes(1);

    // mockSetSelectedEngagementId ya reflejó "eng-overdue" en dashboardState (mismo efecto
    // que el context real) -- re-renderizar con ese valor cambia la dependencia del efecto,
    // pero el guard (autoSelectedRef) ya está en true: no debe volver a llamar.
    rerender(<EncargoTab />);
    expect(mockSetSelectedEngagementId).toHaveBeenCalledTimes(1);

    // El usuario deselecciona a mano -- mismo cambio de estado que produce
    // handleSelectEngagement(null) desde la UI. Otro cambio de dependencia (eng-overdue ->
    // null); el guard sigue en true y no debe disparar una segunda autoselección.
    dashboardState = baseDashboardState({ selectedEngagementId: null });
    rerender(<EncargoTab />);
    expect(mockSetSelectedEngagementId).toHaveBeenCalledTimes(1);
  });

  it("(g) isError -> lanza (lo captura TabErrorBoundary); no pinta KPIs en cero", () => {
    mockUseEncargoOverview.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("engagement_overview boom"),
    });
    render(
      <TabErrorBoundary tabLabel="Encargo">
        <EncargoTab />
      </TabErrorBoundary>,
      { wrapper: createWrapper() },
    );
    expect(screen.getByText("dashboard.tabError.retry")).toBeInTheDocument();
    expect(screen.queryByText("dashboard.encargo.kpis.staffing")).not.toBeInTheDocument();
  });

  it("(i) el texto de horas envejecidas usa meta.alert_weeks, no un 3 hardcodeado (review.md iteración 1, MF-02)", async () => {
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith(FULL_DETAIL, { alert_weeks: 5 }),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(screen.getByText("dashboard.encargo.kpis.agedPending(hours=4,weeks=5)")).toBeInTheDocument();
    expect(screen.queryByText("dashboard.encargo.kpis.agedPending(hours=4,weeks=3)")).not.toBeInTheDocument();
  });

  it("(h) error de list_dashboard_engagements también lanza -- no se degrada a 'sin encargos' (review.md iteración 1, MF-03)", () => {
    mockUseDashboardEngagements.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("list_dashboard_engagements boom"),
    });
    render(
      <TabErrorBoundary tabLabel="Encargo">
        <EncargoTab />
      </TabErrorBoundary>,
      { wrapper: createWrapper() },
    );
    expect(screen.getByText("dashboard.tabError.retry")).toBeInTheDocument();
    expect(screen.queryByText("dashboard.encargo.noEngagements")).not.toBeInTheDocument();
  });

  // ───────────────────────── 261215-horas_usadas (plan_v2 §9) ─────────────────────────

  it("(CA-09) abre con el encargo COMPLETO: fechas NULL al RPC, sin tocar el contexto", async () => {
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-001", null, null);
    expect(screen.getByRole("button", { name: "dashboard.encargo.range.full" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("05/01/2026–20/12/2026")).toBeInTheDocument();
  });

  it("(CA-12) vista parcial: aviso con fechas, saldo real y «Ver encargo completo»; al volver NO toca el contexto", async () => {
    const user = userEvent.setup();
    mockUseEncargoOverview.mockImplementation((_id: string, start: string | null) =>
      start === null
        ? { data: payloadWith(FULL_DETAIL), isLoading: false, isError: false, error: null }
        : {
            data: payloadWith(FULL_DETAIL, {
              range_mode: "period",
              is_partial: true,
              period_start: "2026-10-01",
              period_end: "2026-12-20",
            }),
            isLoading: false,
            isError: false,
            error: null,
          },
    );
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(screen.queryByText("dashboard.encargo.range.partialTitle")).not.toBeInTheDocument();

    // Pasar a «Período seleccionado»: el RPC recibe las fechas del selector general.
    await user.click(screen.getByRole("button", { name: "dashboard.encargo.range.selected" }));
    expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-001", "2026-10-01", "2026-12-20");
    expect(screen.getByText("dashboard.encargo.range.partialTitle")).toBeInTheDocument();
    expect(screen.getByText(/partialBody\(start=01\/10\/2026,end=20\/12\/2026\)/)).toBeInTheDocument();
    expect(screen.getByText(/remainingBody\(hours=13\)/)).toBeInTheDocument();
    expect(screen.getByText("dashboard.encargo.varianceHint")).toBeInTheDocument();

    // Volver: encargo completo, sin tocar el contexto (las demás pestañas conservan su período).
    await user.click(screen.getByRole("button", { name: "dashboard.encargo.range.viewFull" }));
    expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-001", null, null);
    expect(screen.queryByText("dashboard.encargo.range.partialTitle")).not.toBeInTheDocument();
    expect(mockSetSelectedEngagementId).not.toHaveBeenCalled();
  });

  it("cambiar el selector general con la pestaña abierta pasa a «período»", async () => {
    const { rerender } = render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-001", null, null);

    dashboardState = baseDashboardState({ startDateStr: "2026-01-01", endDateStr: "2026-03-31" });
    rerender(<EncargoTab />);
    await waitFor(() => expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-001", "2026-01-01", "2026-03-31"));
  });

  it("cambiar de encargo conserva el modo", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<EncargoTab />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole("button", { name: "dashboard.encargo.range.selected" }));
    expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-001", "2026-10-01", "2026-12-20");
    dashboardState = baseDashboardState({ selectedEngagementId: "eng-002" });
    rerender(<EncargoTab />);
    expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-002", "2026-10-01", "2026-12-20");
  });

  it("(CA-90, D41) horas posteriores al corte: aviso y «Ver» abre el detalle con esas fechas, sin cambiar de modo", async () => {
    const user = userEvent.setup();
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith(FULL_DETAIL, { later_hours: { hours: 80, first_date: "2026-12-28", last_date: "2027-01-10" } }),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    expect(await screen.findByText("dashboard.encargo.range.laterHours(hours=80,date=20/12/2026)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "dashboard.encargo.range.view" }));
    await screen.findByText("dashboard.encargo.hoursDetail.title");
    expect(mockUseEngagementHoursDetail).toHaveBeenLastCalledWith("eng-001", "2026-12-28", "2027-01-10", true);
    expect(mockUseEncargoOverview).toHaveBeenLastCalledWith("eng-001", null, null);
  });

  it("«Ver detalle de horas» abre el detalle con el rango efectivo de la vista", async () => {
    const user = userEvent.setup();
    render(<EncargoTab />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole("button", { name: /viewHoursDetail/ }));
    await screen.findByText("dashboard.encargo.hoursDetail.title");
    expect(mockUseEngagementHoursDetail).toHaveBeenLastCalledWith("eng-001", "2026-01-05", "2026-12-20", true);
  });

  it("(D51) sin presupuesto aprobado vigente: aviso, ejecución visible, sin saldo ni porcentaje ni alerta", async () => {
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith(
        {
          ...FULL_DETAIL,
          budget: {
            budget_hours: null,
            approved_hours: 30,
            pending_hours: 10,
            actual_hours: 40,
            cumulative_hours: 40,
            remaining_hours: null,
            consumed_percent: null,
            over_budget: false,
          },
        },
        { budget_status: "none" },
      ),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    expect(await screen.findByText("dashboard.encargo.noApprovedBudget")).toBeInTheDocument();
    expect(screen.queryByText(/dashboard\.encargo\.remaining/)).not.toBeInTheDocument();
    expect(screen.queryByText("76%")).not.toBeInTheDocument();
    expect(screen.getByText(/dashboard\.encargo\.cumulativeExecuted/)).toHaveTextContent("40");
    expect(screen.queryByText("dashboard.encargo.overBudget")).not.toBeInTheDocument();
  });

  it("(CA-41) consumo: acumulado 950 de 1.000, saldo real 50, 95 %, y el período con Aprobadas/Pendientes/Ejecutadas", async () => {
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith({
        ...FULL_DETAIL,
        budget: {
          budget_hours: 1000,
          approved_hours: 100,
          pending_hours: 50,
          actual_hours: 150,
          cumulative_hours: 950,
          remaining_hours: 50,
          consumed_percent: 95,
          over_budget: false,
        },
      }),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    expect(await screen.findByText("95%")).toBeInTheDocument();
    expect(screen.getByText(/dashboard\.encargo\.remaining/)).toHaveTextContent("50");
    expect(screen.getByText(/cumulativeExecuted/)).toHaveTextContent("950");
    expect(screen.getByText(/1,000.*dashboard\.encargo\.budgeted/)).toBeInTheDocument();
    expect(screen.getByText(/dashboard\.encargo\.executed:/)).toHaveTextContent("150");
  });

  it("sobregiro: marca «Presupuesto excedido» sobre la ejecución acumulada; la barra se limita a 100 % y el número no", async () => {
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith({
        ...FULL_DETAIL,
        budget: { ...FULL_DETAIL!.budget, budget_hours: 10, cumulative_hours: 13, remaining_hours: -3, consumed_percent: 130, over_budget: true },
        category_totals: [
          { category_id: "cat-1", category_name: "Senior", display_order: 1, budget_hours: 8, cumulative_hours: 13, over_budget: true },
        ],
      }),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    expect(await screen.findByText("130%")).toBeInTheDocument();
    expect(screen.getByText(/dashboard\.encargo\.overBudget · /)).toBeInTheDocument();
    expect(screen.getAllByLabelText("dashboard.encargo.overBudget").length).toBeGreaterThan(0); // la categoría
  });

  it("categoría con horas y sin presupuesto: misma alerta del sobregiro pero en amarillo (text-warning)", async () => {
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith({
        ...FULL_DETAIL,
        category_totals: [
          { category_id: "cat-1", category_name: "Senior", display_order: 1, budget_hours: 0, cumulative_hours: 6, over_budget: false },
        ],
      }),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.categoryActivity.title");
    const icons = screen.getAllByLabelText("dashboard.encargo.noBudget");
    expect(icons.length).toBeGreaterThan(0);
    expect(icons[0].getAttribute("class")).toContain("text-warning");
    expect(icons[0].getAttribute("class")).not.toContain("text-destructive");
    expect(screen.queryByLabelText("dashboard.encargo.overBudget")).not.toBeInTheDocument();
  });

  it("(CA-36) el desglose lleva fila TOTAL que suma cada categoría una vez", async () => {
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith({
        ...FULL_DETAIL,
        category_totals: [
          { category_id: "cat-1", category_name: "Senior", display_order: 1, budget_hours: 100, cumulative_hours: 0, over_budget: false },
          { category_id: "cat-2", category_name: "Gerente", display_order: 2, budget_hours: 100, cumulative_hours: 0, over_budget: false },
          { category_id: "cat-3", category_name: "Socio", display_order: 3, budget_hours: 26, cumulative_hours: 0, over_budget: false },
        ],
      }),
      isLoading: false,
      isError: false,
      error: null,
    });
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.categoryActivity.title");
    const totalRow = screen.getAllByText("dashboard.encargo.total")[0].closest("tr")!;
    expect(totalRow).toHaveTextContent("226"); // 100 + 100 + 26 (no suma las actividades)
    expect(totalRow).toHaveTextContent("6"); // ejecutadas: 6 h de la actividad de Senior
  });

  it("Staffing: pestañas «Período» y «Semana actual»; la referencia no cambia, la ejecución sí", async () => {
    const user = userEvent.setup();
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.staffing.titleFull");
    const rowPeriod = screen.getByText("Worker A").closest("tr")!;
    expect(rowPeriod).toHaveTextContent("120"); // referencia
    expect(rowPeriod).toHaveTextContent("30"); // aprobadas del rango
    expect(rowPeriod).toHaveTextContent("38"); // ejecutadas

    await user.click(screen.getByRole("tab", { name: "dashboard.encargo.staffing.tabWeek" }));
    // CA-02: la tarjeta de la semana actual lleva el rótulo fiscal (semana, FY y rango), no solo «Semana actual».
    expect(
      screen.getByText("dashboard.encargo.staffing.titleWeekFiscal(week=12,fiscalYear=2027,start=14/12/2026,end=20/12/2026)"),
    ).toBeInTheDocument();
    const rowWeek = screen.getByText("Worker A").closest("tr")!;
    expect(rowWeek).toHaveTextContent("120");
    expect(rowWeek).toHaveTextContent("4"); // 3 + 1 de la semana actual
  });

  it("«Ver otras semanas» abre el diálogo de Staffing con la semana actual", async () => {
    const user = userEvent.setup();
    render(<EncargoTab />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole("button", { name: "dashboard.encargo.staffing.otherWeeks" }));
    expect(
      await screen.findByText("dashboard.encargo.staffing.weekLabel(week=12,fiscalYear=2027,start=14/12/2026,end=20/12/2026)"),
    ).toBeInTheDocument();
  });

  it("(R5-02) móvil: el desglose categoría/actividad pasa a tarjetas con los mismos números", async () => {
    mobile = true;
    render(<EncargoTab />, { wrapper: createWrapper() });
    const cards = await screen.findByTestId("category-activity-cards");
    expect(cards).toHaveTextContent("Senior");
    expect(cards).toHaveTextContent("Planificacion");
    expect(cards).toHaveTextContent("+2");
    expect(cards).toHaveTextContent("dashboard.encargo.total");
  });

  it("(SF-01) el filtro «Incluir finalizados» sobrevive al desmontaje de la pestaña, junto a la selección", async () => {
    dashboardState = baseDashboardState({ includeFinalizedEngagements: true });
    mockUseDashboardEngagements.mockImplementation((include: boolean) => ({
      data: include ? [{ ...ENGAGEMENTS[0], is_finalized: true }] : [],
      isLoading: false,
    }));
    mockUseEncargoOverview.mockReturnValue({
      data: payloadWith(FULL_DETAIL, { is_finalized: true }),
      isLoading: false,
      isError: false,
      error: null,
    });
    const { unmount } = render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(mockUseDashboardEngagements).toHaveBeenLastCalledWith(true);
    unmount();
    // «Volver» a la pestaña: nace del contexto, no vuelve a false; el selector sigue mostrando el finalizado.
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(mockUseDashboardEngagements).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("checkbox", { name: "dashboard.encargo.selector.includeFinalized" })).toBeChecked();
  });

  it("(D44) «Incluir finalizados» pide los finalizados; al desmarcar con uno elegido, limpia la selección", async () => {
    const user = userEvent.setup();
    mockUseDashboardEngagements.mockImplementation((include: boolean) => ({
      data: include ? [{ ...ENGAGEMENTS[0], is_finalized: true }] : [],
      isLoading: false,
    }));
    render(<EncargoTab />, { wrapper: createWrapper() });
    await screen.findByText("dashboard.encargo.kpis.staffing");
    expect(mockUseDashboardEngagements).toHaveBeenLastCalledWith(false);

    const box = screen.getByRole("checkbox", { name: "dashboard.encargo.selector.includeFinalized" });
    await user.click(box);
    expect(mockUseDashboardEngagements).toHaveBeenLastCalledWith(true);
    expect(mockSetSelectedEngagementId).not.toHaveBeenCalled();

    await user.click(box);
    expect(mockSetSelectedEngagementId).toHaveBeenCalledWith(null);
  });
});
