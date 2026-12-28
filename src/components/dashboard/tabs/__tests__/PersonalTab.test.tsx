import React from "react";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TabErrorBoundary } from "@/components/dashboard/TabErrorBoundary";
import {
  emptyPersonalOverviewPayload,
  type PersonalFundRequest,
  type PersonalOverviewPayload,
  type ComplianceWeekStatus,
} from "../personalOverviewTypes";

// dash_personal (bugs/dashboard/personal/plan_v2.md §9.4): reemplaza las 6 queryFns directas
// (+ PendingHoursAlert) por un mock de los tres hooks de la pestaña, mismo patrón que
// EncargoTab.test.tsx/CarteraTab.test.tsx.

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
vi.mock("@/contexts/DashboardContext", () => ({
  useDashboard: () => dashboardState,
}));

const mockUsePersonalOverview = vi.fn();
vi.mock("@/hooks/usePersonalOverview", () => ({
  usePersonalOverview: (...args: unknown[]) => mockUsePersonalOverview(...args),
}));
const mockUsePersonalHistory = vi.fn();
vi.mock("@/hooks/usePersonalHistory", () => ({
  usePersonalHistory: (...args: unknown[]) => mockUsePersonalHistory(...args),
}));
const mockUsePersonalApprovals = vi.fn();
vi.mock("@/hooks/usePersonalApprovalSummary", () => ({
  usePersonalApprovalSummary: () => mockUsePersonalApprovals(),
}));

let mockCan = (_key: string) => false;
let mockAuthzStatus: "loading" | "error" | "no-role" | "ready" = "ready";
// Contexto resuelto por defecto; {} simula que get_my_authorization_context() nunca respondió.
let mockPermissions: Record<string, string> = { "dashboard.personal.read": "own" };
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({
    status: mockAuthzStatus,
    permissions: mockPermissions,
    can: (key: string) => mockCan(key),
    scope: () => null,
    isLoading: false,
  }),
}));

import { PersonalTab } from "../PersonalTab";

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
    startDateStr: "2026-01-01",
    endDateStr: "2026-12-31",
    ...overrides,
  };
}

function payloadWith(overrides: Partial<PersonalOverviewPayload> = {}): PersonalOverviewPayload {
  const base = emptyPersonalOverviewPayload();
  return {
    ...base,
    ...overrides,
    meta: {
      ...base.meta,
      has_staff_record: true,
      today: "2026-09-21",
      current_week_start: "2026-09-21",
      operational_end: "2026-10-18",
      history_start: "2026-01-01",
      history_end: "2026-12-31",
      ...(overrides.meta ?? {}),
    },
    hours_chart_weeks: overrides.hours_chart_weeks ?? [
      chartWeek("2026-08-31", "2026-09-06", 0),
      chartWeek("2026-09-07", "2026-09-13", 0),
      chartWeek("2026-09-14", "2026-09-20", 0),
      chartWeek("2026-09-21", "2026-09-27", 40),
    ],
  };
}

function chartWeek(week_start: string, week_end: string, hours: number) {
  return {
    week_start,
    week_end,
    items:
      hours > 0
        ? [
            {
              engagement_id: "e1",
              engagement_code: "AUD-1",
              engagement_name: null, client_short_name: "Corto",
              client_legal_name: "Legal",
              function_code: 1 as const,
              bucket: "pending" as const,
              hours,
            },
          ]
        : [],
  };
}

function fund(overrides: Partial<PersonalFundRequest>): PersonalFundRequest {
  return {
    fund_request_id: "fr1",
    request_number: "SF-001",
    purpose: null,
    status: "fondos_entregados",
    request_currency: "BOB",
    due_back_date: null,
    amounts_by_currency: [],
    expenses: [],
    can_add_expenses: false,
    ...overrides,
  };
}

const query = (data: unknown, over: Record<string, unknown> = {}) => ({
  data,
  isLoading: false,
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
  ...over,
});

const EMPTY_APPROVALS = {
  has_staff_record: true,
  timesheets: { work_orders: 0, people: 0 },
  funds: { requests: 0, expenses: 0, requesters: 0 },
};

/** Las tarjetas pesadas son lazy: se espera a que terminen de cargar antes de comprobar ausencias. */
async function renderTab() {
  const utils = render(<PersonalTab />, { wrapper: createWrapper() });
  await screen.findByText("dashboard.personal.funds.title");
  await screen.findByText("dashboard.personal.chart.title");
  await screen.findByText("dashboard.personal.assignments.title");
  await screen.findByText("dashboard.personal.historical.title");
  return utils;
}

function mockOverview(data: PersonalOverviewPayload) {
  mockUsePersonalOverview.mockReturnValue({ isLoading: false, isError: false, data });
}

describe("PersonalTab", () => {
  // La primera importación de cada tarjeta lazy tarda más que la espera de findBy: se precargan.
  beforeAll(async () => {
    await Promise.all([
      import("@/components/dashboard/personal/PersonalHoursChart"),
      import("@/components/dashboard/personal/PersonalWorkloadCard"),
      import("@/components/dashboard/personal/PersonalComplianceCard"),
      import("@/components/dashboard/personal/PersonalFundsCard"),
      import("@/components/dashboard/personal/PersonalHistoryCard"),
      import("@/components/dashboard/personal/PersonalApprovalsCard"),
    ]);
  }, 30_000);

  beforeEach(() => {
    vi.clearAllMocks();
    dashboardState = baseDashboardState();
    // 1113-232: los avisos de horas solo aplican con `timesheet.create`; el caso por defecto
    // es alguien que registra horas. PT17 cubre al que no.
    mockCan = (key) => key === "timesheet.create";
    mockAuthzStatus = "ready";
    mockPermissions = { "dashboard.personal.read": "own" };
    mockUsePersonalHistory.mockReturnValue(query({ meta: {}, engagements: [], hours: [], expenses: [] }));
    mockUsePersonalApprovals.mockReturnValue(query(EMPTY_APPROVALS));
  });

  it("PT1: sin ficha de personal -> estado vacío explícito", () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({ meta: { ...emptyPersonalOverviewPayload().meta, has_staff_record: false } }),
    });
    render(<PersonalTab />, { wrapper: createWrapper() });
    expect(screen.getByText("dashboard.personal.empty.noStaffRecord")).toBeInTheDocument();
    expect(screen.queryByText("dashboard.personal.kpi.thisWeek")).not.toBeInTheDocument();
  });

  it("PT2: tarjetas superiores: Esta semana, Próximos al cierre y Fondos", async () => {
    mockOverview(payloadWith());
    await renderTab();
    expect(screen.getByText("dashboard.personal.kpi.thisWeek")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.closing.title")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.funds.title")).toBeInTheDocument();
  });

  it("PT3: la sección de atención aparece antes de las tarjetas en el DOM", async () => {
    mockOverview(payloadWith({ fund_requests: [fund({ due_back_date: "2026-09-21" })] }));
    const { container } = await renderTab();
    const attentionIdx = container.innerHTML.indexOf("dashboard.personal.attention.title");
    const kpiIdx = container.innerHTML.indexOf("dashboard.personal.kpi.thisWeek");
    expect(attentionIdx).toBeGreaterThan(-1);
    expect(attentionIdx).toBeLessThan(kpiIdx);
  });

  it("PT3b: sin acciones no hay tarjeta de atención", async () => {
    mockOverview(payloadWith());
    await renderTab();
    expect(screen.queryByText("dashboard.personal.attention.title")).not.toBeInTheDocument();
  });

  it("PT4: la gráfica muestra las 4 semanas entregadas, con dos barras cada una", async () => {
    mockOverview(payloadWith());
    await renderTab();
    expect(screen.getAllByTestId("personal-chart-week")).toHaveLength(4);
    expect(screen.getAllByTestId("bar-engagement")).toHaveLength(4);
    expect(screen.getAllByTestId("bar-function")).toHaveLength(4);
  });

  it("PT5: un encargo asignado sin horas aparece en Carga y en Próximos al cierre", async () => {
    mockOverview(
      payloadWith({
        assigned_engagements: [
          {
            engagement_id: "e9",
            engagement_code: "AUD-9",
            engagement_name: null, client_short_name: null,
            client_legal_name: "Cliente Legal",
            function_code: 1,
            end_date: "2026-10-01",
            reference_hours: null,
            executed_hours: 0,
          },
        ],
      }),
    );
    await renderTab();
    expect(screen.getAllByText("AUD-9 – Cliente Legal").length).toBeGreaterThan(0);
    expect(screen.getByTestId("closing-engagement")).toHaveTextContent("01/10/2026");
  });

  it("PT6: REJECTED se traduce como Rechazado (i18n), nunca 'Observado' en cumplimiento", async () => {
    const weeks = Array.from({ length: 12 }, (_, i) => ({
      week_start: `2026-${String(i + 1).padStart(2, "0")}-01`,
      week_end: `2026-${String(i + 1).padStart(2, "0")}-07`,
      status: (i === 5 ? "REJECTED" : "NOT_LOGGED") as ComplianceWeekStatus,
      saved_hours: 0,
      approved_hours: 0,
      period_id: i === 5 ? "p1" : null,
      deadline: null,
      submitted_at: i === 5 ? "2026-09-01T00:00:00Z" : null,
      review_notes:
        i === 5
          ? [
              {
                approval_id: "a1",
                approval_status: "rejected" as const,
                engagement_id: "e1",
                engagement_code: "AUD-1",
                engagement_name: "n",
                activity_id: "act1",
                activity_code: "A1",
                notes: "Falta detalle de horas",
              },
            ]
          : [],
    }));
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({ compliance_weeks: weeks, period_compliance_weeks: weeks }),
    });
    const { container } = await renderTab();
    await screen.findByText("dashboard.personal.compliance.title");
    expect(container.innerHTML).not.toMatch(/dashboard\.personal\.compliance\.status\.observ/i);
    expect(container.innerHTML).not.toContain(">Observado<");
  });

  it("PT7: fondos -- flujo horizontal BOB siempre visible, USD ausente sin datos", async () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({
        fund_requests: [
          {
            fund_request_id: "fr1",
            request_number: "SF-024",
            purpose: null,
            status: "aprobado_gerente",
            request_currency: "BOB",
            due_back_date: "2026-09-21",
            amounts_by_currency: [
              { currency: "BOB", requested_amount: 4500, disbursed_amount: 4500, expenses_loaded_amount: 3860, manager_approved_amount: 3860, accounting_reviewed_amount: 0 },
            ],
            expenses: [],
            can_add_expenses: false,
          },
        ],
      }),
    });
    await renderTab();
    expect(screen.getByText("dashboard.personal.funds.currency.bob")).toBeInTheDocument();
    expect(screen.queryByText("dashboard.personal.funds.currency.usd")).not.toBeInTheDocument();
    // aprobado_gerente -> Pendiente de contabilidad (decisiones.md §3), tanto en la solicitud...
    expect(screen.getAllByText("dashboard.personal.funds.status.pendingAccounting").length).toBeGreaterThan(0);
    // ...como en la etiqueta de la barra de progreso.
    expect(screen.getByText("dashboard.personal.funds.pendingAccounting")).toBeInTheDocument();
    // "Rendición vence hoy" exacto (due_back_date === meta.today) -- aparece tanto en el
    // bloque de fondos como en la línea de "Próximos vencimientos" correspondiente.
    expect(screen.getAllByText("dashboard.personal.deadlines.fundDueToday").length).toBeGreaterThan(0);
  });

  it("PT7b: USD visible cuando hay importes USD", async () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({
        fund_requests: [
          {
            fund_request_id: "fr1",
            request_number: "SF-030",
            purpose: null,
            status: "pendiente_aprobacion",
            request_currency: "BOB",
            due_back_date: null,
            amounts_by_currency: [
              { currency: "BOB", requested_amount: 100, disbursed_amount: 0, expenses_loaded_amount: 0, manager_approved_amount: 0, accounting_reviewed_amount: 0 },
              { currency: "USD", requested_amount: 0, disbursed_amount: 0, expenses_loaded_amount: 40, manager_approved_amount: 0, accounting_reviewed_amount: 0 },
            ],
            expenses: [],
            can_add_expenses: false,
          },
        ],
      }),
    });
    await renderTab();
    expect(screen.getByText("dashboard.personal.funds.currency.usd")).toBeInTheDocument();
  });

  it("PT8: 40 h registradas con la referencia fija, sin diferencia por registrar", async () => {
    mockOverview(payloadWith());
    const { container } = await renderTab();
    expect(screen.getByText("dashboard.personal.kpi.loggedHours(hours=40)")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.kpi.weeklyReference(hours=40)")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("dashboard.personal.kpi.remaining");
    expect(container.innerHTML).not.toContain("dashboard.personal.kpi.savedOfPlanned");
  });

  it("PT9: la gestión de aprobaciones aparece con timesheet_approval.approve y enlaza a la cola", async () => {
    mockOverview(payloadWith());
    mockCan = (key) => ["timesheet_approval.approve", "timesheet_approval.read", "timesheet.create"].includes(key);
    await renderTab();
    const link = (await screen.findByText("dashboard.personal.management.approvals")).closest("a");
    expect(link).toHaveAttribute("href", "/timesheet/approvals");
  });

  it("PT10: la acción de fondos enlaza a /fund-requests/:id/expenses", async () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({
        fund_requests: [
          {
            fund_request_id: "fr-abc",
            request_number: "SF-050",
            purpose: null,
            status: "pendiente_aprobacion",
            request_currency: "BOB",
            due_back_date: null,
            amounts_by_currency: [],
            expenses: [],
            can_add_expenses: false,
          },
        ],
      }),
    });
    await renderTab();
    const link = screen.getByText("dashboard.personal.funds.resolve").closest("a");
    expect(link).toHaveAttribute("href", "/fund-requests/fr-abc/expenses");
  });

  it("PT11: un fallo del histórico o de las aprobaciones no oculta el panel", async () => {
    mockOverview(payloadWith());
    mockCan = (key) => key === "timesheet_approval.approve" || key === "timesheet.create";
    mockUsePersonalHistory.mockReturnValue(query(undefined, { isError: true }));
    mockUsePersonalApprovals.mockReturnValue(query(undefined, { isError: true }));
    await renderTab();
    await screen.findByText("dashboard.personal.management.title");
    expect(screen.getAllByText("dashboard.personal.error.load")).toHaveLength(2);
    expect(screen.getByText("dashboard.personal.kpi.thisWeek")).toBeInTheDocument();
  });

  it("PT12: el error del hook llega al TabErrorBoundary", () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: true,
      error: new Error("personal_overview boom"),
      data: undefined,
    });
    render(
      <TabErrorBoundary tabLabel="Personal">
        <PersonalTab />
      </TabErrorBoundary>,
      { wrapper: createWrapper() },
    );
    expect(screen.getByText("dashboard.tabError.title(tab=Personal)")).toBeInTheDocument();
  });

  it("PT13: gasto observado/rechazado/sin respaldo se muestran con su badge", async () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({
        fund_requests: [
          {
            fund_request_id: "fr1",
            request_number: "SF-060",
            purpose: null,
            status: "aprobado_gerente",
            request_currency: "BOB",
            due_back_date: null,
            amounts_by_currency: [],
            expenses: [
              { expense_id: "x1", expense_date: "2026-09-10", description: "Hospedaje", status: "observado", currency: "BOB", amount: 100, has_attachment: true, has_invoice_observation: true, invoice_observation_notes: "falta factura", returned_by_assistant: false, manager_notes: null, rejection_reason: null },
              { expense_id: "x2", expense_date: "2026-09-11", description: "Transporte", status: "rechazado", currency: "BOB", amount: 50, has_attachment: false, has_invoice_observation: false, invoice_observation_notes: null, returned_by_assistant: false, manager_notes: null, rejection_reason: "sin justificar" },
            ],
            can_add_expenses: false,
          },
        ],
      }),
    });
    await renderTab();
    expect(screen.getByText("Hospedaje")).toBeInTheDocument();
    expect(screen.getByText("Transporte")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.funds.status.observed")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.funds.status.rejected")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.funds.withoutReceipt")).toBeInTheDocument();
  });

  // review.md Iteración 1, MUST FIX R1.1: el "Resolver" de la alerta de atención debe
  // navegar por fund_request_id (UUID), nunca por request_number (etiqueta visible).
  it("PT14: el 'Resolver' de la alerta de atención enlaza por fund_request_id, no por request_number", async () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({
        fund_requests: [
          {
            fund_request_id: "fr-abc",
            request_number: "SF-050",
            purpose: null,
            status: "pendiente_aprobacion",
            request_currency: "BOB",
            due_back_date: "2026-09-21",
            amounts_by_currency: [],
            expenses: [],
            can_add_expenses: false,
          },
        ],
      }),
    });
    await renderTab();
    const links = screen.getAllByText("dashboard.personal.attention.resolve").map((el) => el.closest("a"));
    expect(links.some((a) => a?.getAttribute("href") === "/fund-requests/fr-abc/expenses")).toBe(true);
    expect(links.some((a) => a?.getAttribute("href") === "/fund-requests/SF-050/expenses")).toBe(false);
  });

  // review.md Iteración 1, MUST FIX R1.2: DRAFT (período creado, sin enviar) con horas
  // guardadas también debe mostrarse como "falta enviar", igual que NOT_SUBMITTED.
  it("PT15: timesheet DRAFT con horas guardadas aparece en Acciones que requieren atención", async () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({
        compliance_weeks: [
          {
            week_start: "2026-09-14",
            week_end: "2026-09-20",
            status: "DRAFT",
            saved_hours: 16,
            approved_hours: 0,
            period_id: "p1",
            deadline: null,
            submitted_at: null,
            review_notes: [],
          },
        ],
      }),
    });
    await renderTab();
    expect(
      screen.getByText("dashboard.personal.attention.timesheetNotSubmitted(week=14/09/2026,hours=16)"),
    ).toBeInTheDocument();
  });

  // review.md Iteración 1, SHOULD FIX R1.3: el bloque USD debe mostrarse si el RPC ya
  // entregó el bucket USD, aunque todos sus acumulados estén en cero.
  it("PT16: USD visible cuando existe el bucket USD aunque todos los importes sean cero", async () => {
    mockUsePersonalOverview.mockReturnValue({
      isLoading: false,
      isError: false,
      data: payloadWith({
        fund_requests: [
          {
            fund_request_id: "fr1",
            request_number: "SF-070",
            purpose: null,
            status: "borrador",
            request_currency: "USD",
            due_back_date: null,
            amounts_by_currency: [
              { currency: "USD", requested_amount: 0, disbursed_amount: 0, expenses_loaded_amount: 0, manager_approved_amount: 0, accounting_reviewed_amount: 0 },
            ],
            expenses: [],
            can_add_expenses: false,
          },
        ],
      }),
    });
    await renderTab();
    // BOB sigue presente (siempre se sintetiza) aunque el RPC no haya mandado su bucket.
    expect(screen.getByText("dashboard.personal.funds.currency.bob")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.funds.currency.usd")).toBeInTheDocument();
  });

  // 1113-232: quien no registra horas (su rol no tiene `timesheet.create`) no ve ningún aviso
  // de horas, aunque el RPC entregue semanas pendientes; el resto de la pestaña no cambia.
  function pendingHoursPayload() {
    const week = (week_start: string, week_end: string, status: ComplianceWeekStatus, saved_hours: number, deadline: string | null) => ({
      week_start,
      week_end,
      status,
      saved_hours,
      approved_hours: 0,
      period_id: status === "NOT_LOGGED" || status === "NOT_SUBMITTED" ? null : `p-${week_start}`,
      deadline,
      submitted_at: status === "REJECTED" ? "2026-09-15T00:00:00Z" : null,
      review_notes: [],
    });
    const payload = payloadWith({
      compliance_weeks: [
        week("2026-09-07", "2026-09-13", "NOT_SUBMITTED", 16, null),
        week("2026-09-14", "2026-09-20", "REJECTED", 8, null),
        week("2026-09-21", "2026-09-27", "NOT_LOGGED", 0, "2026-09-30"),
      ],
      fund_requests: [
        {
          fund_request_id: "fr-old",
          request_number: "SF-090",
          purpose: null,
          status: "fondos_entregados",
          request_currency: "BOB",
          due_back_date: "2026-09-10",
          amounts_by_currency: [],
          expenses: [],
          can_add_expenses: false,
        },
      ],
    });
    return { ...payload, period_compliance_weeks: payload.compliance_weeks };
  }

  it("PT17: sin timesheet.create no aparece ningún aviso de horas; fondos y asignaciones siguen", async () => {
    mockCan = () => false;
    mockUsePersonalOverview.mockReturnValue({ isLoading: false, isError: false, data: pendingHoursPayload() });
    const { container } = await renderTab();
    const html = container.innerHTML;

    expect(screen.queryByText("dashboard.personal.compliance.title")).not.toBeInTheDocument();
    expect(html).not.toContain("dashboard.personal.compliance.openTimesheet");
    expect(html).not.toContain("dashboard.personal.deadlines.timesheetDue");
    expect(html).not.toContain("dashboard.personal.attention.timesheetRejected");
    expect(html).not.toContain("dashboard.personal.attention.timesheetNotSubmitted");

    expect(screen.getByText("dashboard.personal.kpi.thisWeek")).toBeInTheDocument();
    expect(screen.getByText("dashboard.personal.closing.title")).toBeInTheDocument();
    expect(html).toContain("dashboard.personal.attention.fundOverdue");
  });

  it("PT18: con timesheet.create los avisos de horas se mantienen", async () => {
    mockUsePersonalOverview.mockReturnValue({ isLoading: false, isError: false, data: pendingHoursPayload() });
    const { container } = await renderTab();
    await screen.findByText("dashboard.personal.compliance.title");
    const html = container.innerHTML;

    expect(screen.getByText("dashboard.personal.compliance.title")).toBeInTheDocument();
    expect(html).toContain("dashboard.personal.deadlines.timesheetDue(date=30/09/2026)");
    expect(html).toContain("dashboard.personal.attention.timesheetRejected(week=14/09/2026)");
    expect(html).toContain("dashboard.personal.attention.timesheetNotSubmitted(week=07/09/2026,hours=16)");
    expect(html).toContain("dashboard.personal.attention.fundOverdue");
  });

  // Review de Codex en el PR: `can()` es fail-closed, así que un fallo de
  // get_my_authorization_context() se leía como "no registra horas" y escondía los avisos de
  // quien sí los necesita. Solo una denegación resuelta los oculta.
  it("PT19: si la autorización falla sin haberse resuelto nunca, los avisos de horas se conservan", async () => {
    mockAuthzStatus = "error";
    mockPermissions = {};
    mockCan = () => false;
    mockUsePersonalOverview.mockReturnValue({ isLoading: false, isError: false, data: pendingHoursPayload() });
    const { container } = await renderTab();
    await screen.findByText("dashboard.personal.compliance.title");
    const html = container.innerHTML;

    expect(screen.getByText("dashboard.personal.compliance.title")).toBeInTheDocument();
    expect(html).toContain("dashboard.personal.deadlines.timesheetDue(date=30/09/2026)");
    expect(html).toContain("dashboard.personal.attention.timesheetRejected(week=14/09/2026)");
    expect(html).toContain("dashboard.personal.attention.timesheetNotSubmitted(week=07/09/2026,hours=16)");
  });

  // Review de Codex en el PR: en TanStack v5 un refetch en background fallido deja status "error"
  // pero conserva los permisos en caché. La denegación cacheada sigue valiendo.
  it("PT21: un refetch fallido con permisos en caché mantiene ocultos los avisos de horas", async () => {
    mockAuthzStatus = "error";
    mockPermissions = { "dashboard.personal.read": "own" };
    mockCan = () => false;
    mockUsePersonalOverview.mockReturnValue({ isLoading: false, isError: false, data: pendingHoursPayload() });
    const { container } = await renderTab();
    const html = container.innerHTML;

    expect(screen.queryByText("dashboard.personal.compliance.title")).not.toBeInTheDocument();
    expect(html).not.toContain("dashboard.personal.deadlines.timesheetDue");
    expect(html).not.toContain("dashboard.personal.attention.timesheetRejected");
  });

  it("PT20: una denegación resuelta sin rol (no-role) oculta los avisos de horas", async () => {
    mockAuthzStatus = "no-role";
    mockCan = () => false;
    mockUsePersonalOverview.mockReturnValue({ isLoading: false, isError: false, data: pendingHoursPayload() });
    const { container } = await renderTab();

    expect(screen.queryByText("dashboard.personal.compliance.title")).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain("dashboard.personal.deadlines.timesheetDue");
  });
});
