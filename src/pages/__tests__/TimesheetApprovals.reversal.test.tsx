import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@/test/utils";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter } from "react-router-dom";

function renderWithRouter(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

// Identity translation: every t("some.key") renders literally as "some.key", so assertions
// read the raw i18n keys (same convention as TimesheetApprovalDetail.lock-navigation.test.tsx).
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }),
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div data-testid="app-layout">{children}</div>,
}));

const refs = vi.hoisted(() => {
  const onePendingReversal = [
    {
      request_id: "req-1",
      period_id: "per-3",
      scope: "week",
      engagement_id: null,
      requested_by: "s3",
      requested_at: "2026-05-01T10:00:00Z",
      reason: "motivo de la solicitud",
      status: "pending",
      is_direct: false,
      resolved_by: null,
      resolved_at: null,
      resolution_notes: null,
      period: {
        period_id: "per-3",
        week_start_date: "2026-03-02",
        week_number: 10,
        year: 2026,
        staff_id: "s3",
        staff: { staff_id: "s3", first_name: "Cara", last_name: "Diaz", short_name: null },
      },
    },
  ];
  return {
    roleKey: "manager" as string | null,
    staffId: "me" as string,
    engagementManagerId: "me" as string | null,
    engagementPartnerId: null as string | null,
    // 1110-220 plan_v5: función del encargo de la fila (1 Cliente; 0/2/3 no-Cliente).
    engagementFuncion: 1 as number | null,
    pendingEngagementKeys: new Set<string>(),
    // Reversión por fila (D12): `period_id:engagement_id` -> solicitudes de fila pendientes.
    pendingLineCounts: new Map<string, number>(),
    pendingEngagementLoading: false,
    // Ventana de edición (días): enorme por defecto para que la semana fija de los fixtures
    // (2026-04-06) siga "dentro"; TA1i la reduce para ejercitar el corte.
    retroDays: 100000,
    policiesLoading: false,
    canApprove: true,
    requestReversalMutate: vi.fn(),
    executeReversalMutate: vi.fn(),
    rejectReversalMutate: vi.fn(),
    onePendingReversal,
    pendingReversals: onePendingReversal as unknown[],
    myRequests: [] as unknown[],
  };
});

vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({
    can: (p: string) => (p === "timesheet_approval.approve" ? refs.canApprove : true),
    roleKey: refs.roleKey,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/useTimesheetPolicies", () => ({
  useTimesheetPolicies: () => ({
    data: refs.policiesLoading ? undefined : { workDays: 5, employeeRetroDays: refs.retroDays },
  }),
}));

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: refs.staffId } }),
}));

vi.mock("@/hooks/useTimesheetApprovals", () => ({
  usePendingApprovalSummaries: () => ({
    data: [
      {
        period_id: "per-1",
        staff_id: "s1",
        week_start_date: "2026-05-04",
        week_number: 19,
        year: 2026,
        staff: { staff_id: "s1", first_name: "Ana", last_name: "Lopez", short_name: null },
        totalPendingHours: 8,
        pendingLineCount: 1,
      },
    ],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/useTimesheetReversals", () => ({
  useApprovedApprovalGroups: () => ({
    data: [
      {
        period_id: "per-2",
        engagement_id: "eng-2",
        staff_id: "s2",
        week_start_date: "2026-04-06",
        week_number: 15,
        year: 2026,
        staff: { staff_id: "s2", first_name: "Beto", last_name: "Vera", short_name: null },
        engagement: {
          engagement_id: "eng-2",
          engagement_code: "E-2",
          engagement_name: "Eng Two",
          manager_id: refs.engagementManagerId,
          partner_id: refs.engagementPartnerId,
          funcion: refs.engagementFuncion,
        },
        approvedLineCount: 3,
      },
    ],
    isLoading: false,
  }),
  usePendingEngagementReversals: () => ({
    data: { engagement: refs.pendingEngagementKeys, lines: refs.pendingLineCounts },
    isLoading: refs.pendingEngagementLoading,
  }),
  useReversalRequests: () => ({ data: refs.pendingReversals, isLoading: false }),
  useMyReversalRequests: () => ({ data: refs.myRequests, isLoading: false }),
  useRequestTimesheetReversal: () => ({ mutate: refs.requestReversalMutate, isPending: false }),
  useExecuteTimesheetReversal: () => ({ mutate: refs.executeReversalMutate, isPending: false }),
  useRejectTimesheetReversal: () => ({ mutate: refs.rejectReversalMutate, isPending: false }),
}));

import TimesheetApprovals from "../TimesheetApprovals";

async function goToApprovedTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText("approval.tabs.approved"));
}

describe("TimesheetApprovals reversal tabs (BUG 0923-209)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refs.roleKey = "manager";
    refs.canApprove = true;
    refs.staffId = "me";
    refs.engagementManagerId = "me";
    refs.engagementPartnerId = null;
    refs.engagementFuncion = 1;
    refs.pendingEngagementKeys = new Set<string>();
    refs.pendingLineCounts = new Map<string, number>();
    refs.pendingEngagementLoading = false;
    refs.retroDays = 100000;
    refs.policiesLoading = false;
    refs.pendingReversals = refs.onePendingReversal;
    refs.myRequests = [];
  });

  // TA1: manager -- "Solicitar reversión" en Aprobadas, sin "Revertir", y ve "Mis solicitudes".
  it("TA1: approver sees requestReversal (not revert) in Approved, and the myRequests tab", async () => {
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    // getAllByText: la fila se renderiza dos veces (tabla >= md y tarjeta < md); jsdom no
    // aplica el CSS que las oculta según el viewport, así que ambas quedan en el DOM (mismo
    // patrón que BenchTable.tsx / gapsComponents.test.tsx).
    expect(screen.getAllByText("approval.requestReversal")[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.revert")).not.toBeInTheDocument();
    expect(screen.getByText("approval.tabs.myRequests")).toBeInTheDocument();
    expect(screen.queryByText("approval.tabs.reversalQueue")).not.toBeInTheDocument();
  });

  // Review iteración 10, hallazgo #2: un aprobador asignado al encargo sólo como sqr/encargado ve
  // la fila (policy assigned_engagements) pero no es gerente/socio, así que la RPC lo rechazaría.
  it("TA1e: an approver who is neither manager nor partner of the engagement gets no requestReversal button", async () => {
    refs.engagementManagerId = "someone-else";
    refs.engagementPartnerId = "another-one";
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.getAllByText("Eng Two", { exact: false })[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
  });

  // 1110-220 plan_v5: el Aprobador de horas de un no-Cliente (p. ej. un senior, sin .approve) solicita la reversión de
  // su encargo y ve "Mis solicitudes"; en Cliente, sin el permiso, no.
  it("TA1k: a senior hours approver of a non-client engagement gets requestReversal and myRequests", async () => {
    refs.roleKey = "senior";
    refs.canApprove = false;
    refs.engagementFuncion = 0;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);
    expect(screen.getAllByText("approval.requestReversal")[0]).toBeInTheDocument();
    expect(screen.getByText("approval.tabs.myRequests")).toBeInTheDocument();
  });

  it("TA1l: being an hours approver elsewhere does not open client engagements without .approve", async () => {
    refs.roleKey = "senior";
    refs.canApprove = false;
    refs.engagementFuncion = 1;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);
    expect(screen.getAllByText("Eng Two", { exact: false })[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
  });

  it("TA1m: in a non-client engagement the partner alone does not request reversals", async () => {
    refs.engagementFuncion = 0;
    refs.engagementManagerId = "someone-else";
    refs.engagementPartnerId = "me";
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);
    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
  });

  it("TA1f: the engagement's partner also gets requestReversal", async () => {
    refs.engagementManagerId = "someone-else";
    refs.engagementPartnerId = "me";
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.getAllByText("approval.requestReversal")[0]).toBeInTheDocument();
  });

  // Review iteración 15, hallazgo #2 (decisión del operador): una semana fuera de la ventana de
  // edición del colaborador no se puede revertir -- devuelta a borrador no podría corregirla ni
  // reenviarla --, ni por solicitud ni de forma directa.
  it("TA1i: a week outside the editable window offers neither requestReversal nor revert", async () => {
    refs.retroDays = 1;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);
    expect(screen.getAllByText("Eng Two", { exact: false })[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
  });

  // Review iteración 16, hallazgo #2: mientras las políticas cargan no se ofrece ninguna acción
  // (los valores por defecto 30/5 podrían no ser los configurados).
  it("TA1j: no reversal action is offered while the editing-window policies are still loading", async () => {
    refs.policiesLoading = true;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);
    expect(screen.getAllByText("Eng Two", { exact: false })[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
  });

  it("TA2d: the admin's revert is also hidden for a week outside the editable window", async () => {
    refs.retroDays = 1;
    refs.roleKey = "admin";
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);
    expect(screen.getAllByText("Eng Two", { exact: false })[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.revert")).not.toBeInTheDocument();
  });

  // Review iteración 14, hallazgo #1: con una solicitud ENCARGO abierta sobre el mismo
  // (período, encargo) el botón se sustituye por un aviso deshabilitado.
  it("TA1g: an open engagement request replaces requestReversal with a disabled pending notice", async () => {
    refs.pendingEngagementKeys = new Set(["per-2:eng-2"]);
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
    expect(screen.getAllByText("timesheet.reversalPending")[0].closest("button")).toBeDisabled();
  });

  it("TA1h: requestReversal stays disabled while the pending-request check loads", async () => {
    refs.pendingEngagementLoading = true;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.getAllByText("approval.requestReversal")[0].closest("button")).toBeDisabled();
  });

  it("TA2c: the admin's revert button ignores open engagement requests", async () => {
    refs.roleKey = "admin";
    refs.pendingEngagementKeys = new Set(["per-2:eng-2"]);
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.getAllByText("approval.revert")[0].closest("button")).toBeEnabled();
    expect(screen.queryByText("timesheet.reversalPending")).not.toBeInTheDocument();
  });

  // Review iteración 2, hallazgo #4: "Mis solicitudes" vacío usaba el copy genérico de
  // "sin pendientes", impreciso porque esa tab también lista ejecutadas/rechazadas.
  it("TA1b: the empty myRequests tab uses its own copy, not the generic pending one", async () => {
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.myRequests"));

    expect(screen.getByText("approval.noReversalRequests")).toBeInTheDocument();
  });

  // TA1c: una solicitud rechazada debe mostrar la nota del admin (resolution_notes) ADEMÁS del
  // motivo original del solicitante (reason), no una en vez de la otra. La corrección de la
  // iteración 3 (hallazgo #6) hacía que la nota del admin reemplazara al motivo; la de la
  // iteración 4 (hallazgo #4) corrigió que eso le escondía al solicitante su propio motivo una
  // vez resuelta la solicitud.
  it("TA1c: a rejected request in myRequests shows both the original reason and the admin's resolution note", async () => {
    refs.myRequests = [
      {
        request_id: "req-9",
        period_id: "per-9",
        scope: "week",
        engagement_id: null,
        requested_by: "me",
        requested_at: "2026-05-01T10:00:00Z",
        reason: "motivo original del solicitante",
        status: "rejected",
        is_direct: false,
        resolved_by: "admin-1",
        resolved_at: "2026-05-02T10:00:00Z",
        resolution_notes: "nota real del administrador",
        period: {
          period_id: "per-9",
          week_start_date: "2026-03-02",
          week_number: 10,
          year: 2026,
          staff_id: "me",
          staff: { staff_id: "me", first_name: "Yo", last_name: "Mismo", short_name: null },
        },
      },
    ];
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.myRequests"));

    expect(screen.getAllByText("nota real del administrador")[0]).toBeInTheDocument();
    expect(screen.getAllByText("motivo original del solicitante")[0]).toBeInTheDocument();
  });

  // TA1d (review iteración 5, hallazgo #1): una solicitud EJECUTADA (no rechazada) debe
  // mostrar "Nota de ejecución", no "Nota de rechazo" -- ambos estados guardan su explicación
  // en la misma columna `resolution_notes`, y el label previo era fijo.
  it("TA1d: an executed request in myRequests shows an execution note label, not a rejection one", async () => {
    refs.myRequests = [
      {
        request_id: "req-10",
        period_id: "per-10",
        scope: "engagement",
        engagement_id: "eng-1",
        requested_by: "me",
        requested_at: "2026-05-01T10:00:00Z",
        reason: "motivo original del solicitante",
        status: "executed",
        is_direct: false,
        resolved_by: "admin-1",
        resolved_at: "2026-05-02T10:00:00Z",
        resolution_notes: "revertido por el administrador",
        period: {
          period_id: "per-10",
          week_start_date: "2026-03-02",
          week_number: 10,
          year: 2026,
          staff_id: "me",
          staff: { staff_id: "me", first_name: "Yo", last_name: "Mismo", short_name: null },
        },
      },
    ];
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.myRequests"));

    // La columna se sigue llamando "Nota de rechazo" para toda la tabla (eso no cambia); lo que
    // sí cambia es el label puntual de ESTA fila ejecutada.
    expect(screen.getAllByText("approval.executionNote")[0]).toBeInTheDocument();
    expect(screen.getAllByText("revertido por el administrador")[0]).toBeInTheDocument();
  });

  // TA2: admin -- "Revertir" directo en Aprobadas y la cola "Solicitudes de reversión".
  it("TA2: admin sees revert (not requestReversal) in Approved, and the reversal queue tab", async () => {
    refs.roleKey = "admin";
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.getAllByText("approval.revert")[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
    // (1): la fixture de useReversalRequests trae una solicitud pending -- el badge "(N)"
    // sólo se agrega cuando N > 0.
    expect(screen.getByText("approval.tabs.reversalQueue (1)")).toBeInTheDocument();
    expect(screen.queryByText("approval.tabs.myRequests")).not.toBeInTheDocument();
  });

  // El "(N)" del badge sólo aparece cuando hay solicitudes pending -- una cola vacía no
  // necesita mostrar "(0)".
  it("TA2b: admin sees no count badge when the reversal queue is empty", async () => {
    refs.roleKey = "admin";
    refs.pendingReversals = [];
    renderWithRouter(<TimesheetApprovals />);

    expect(screen.getByText("approval.tabs.reversalQueue")).toBeInTheDocument();
    expect(screen.queryByText(/approval\.tabs\.reversalQueue \(/)).not.toBeInTheDocument();
  });

  // TA3: sólo .read -- Aprobadas sin ningún botón de acción, sin tercera tab. 1110-220 plan_v5: con un rol que no puede
  // ser Aprobador de horas (sqr); director está en la lista de 14 y puede pedir reversiones de su no-Cliente.
  it("TA3: read-only role sees Approved with no action buttons and no third tab", async () => {
    refs.roleKey = "sqr";
    refs.canApprove = false;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.queryByText("approval.revert")).not.toBeInTheDocument();
    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
    expect(screen.queryByText("approval.tabs.myRequests")).not.toBeInTheDocument();
    expect(screen.queryByText("approval.tabs.reversalQueue")).not.toBeInTheDocument();
    // La fila sigue siendo visible -- sólo falta la acción, no el dato.
    expect(screen.getAllByText("Eng Two", { exact: false })[0]).toBeInTheDocument();
  });

  // TA4: los filtros acotan las filas, también para el perfil de sólo lectura.
  it("TA4: the staff filter narrows the Approved rows (read-only profile included)", async () => {
    refs.roleKey = "director";
    refs.canApprove = false;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.getAllByText("Beto", { exact: false })[0]).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("approval.searchPlaceholder");
    await user.type(searchInput, "Nobody Matches This Name");

    expect(screen.queryByText("Beto", { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText("approval.noPending")).toBeInTheDocument();
  });

  // TA5: admin, cola de reversiones -- rechazar sin notas deja confirmar deshabilitado.
  it("TA5: rejecting a queued request disables confirm until a reason is typed", async () => {
    refs.roleKey = "admin";
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.reversalQueue (1)"));

    await user.click(screen.getAllByText("approval.rejectRequest")[0]);

    const dialog = screen.getByRole("dialog");
    const confirmButton = within(dialog).getByRole("button", { name: "approval.rejectRequest" });
    expect(confirmButton).toBeDisabled();

    const textarea = within(dialog).getByPlaceholderText("approval.notesPlaceholder");
    await user.type(textarea, "no corresponde");
    expect(confirmButton).not.toBeDisabled();
  });

  // Review iteración 17, hallazgo #2 (decisión del operador): si la semana de la solicitud ya salió
  // de la ventana de edición del dueño, el admin SÓLO puede rechazarla.
  it("TA5b: inside the editing window the queue offers both execute and reject", async () => {
    refs.roleKey = "admin";
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.reversalQueue (1)"));

    expect(screen.getAllByText("approval.executeRequest")[0]).toBeInTheDocument();
    expect(screen.getAllByText("approval.rejectRequest")[0]).toBeInTheDocument();
    expect(screen.queryByText("approval.reversalOutOfWindow")).not.toBeInTheDocument();
  });

  it("TA5c: past the editing window the queue offers only reject, with an explanatory note", async () => {
    refs.roleKey = "admin";
    refs.retroDays = 1;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.reversalQueue (1)"));

    expect(screen.queryByText("approval.executeRequest")).not.toBeInTheDocument();
    expect(screen.getAllByText("approval.reversalOutOfWindow")[0]).toBeInTheDocument();
    expect(screen.getAllByText("approval.rejectRequest")[0]).toBeInTheDocument();
  });

  it("TA5d: while the policies load the queue decides nothing: no execute, no note, reject stays", async () => {
    refs.roleKey = "admin";
    refs.policiesLoading = true;
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.reversalQueue (1)"));

    expect(screen.queryByText("approval.executeRequest")).not.toBeInTheDocument();
    expect(screen.queryByText("approval.reversalOutOfWindow")).not.toBeInTheDocument();
    expect(screen.getAllByText("approval.rejectRequest")[0]).toBeInTheDocument();
  });

  // TA6: la tab "pending" sigue renderizando la tabla de hoy, sin cambios.
  it("TA6: the pending tab still renders today's table unchanged by default", () => {
    renderWithRouter(<TimesheetApprovals />);
    expect(screen.getByText("staff.name")).toBeInTheDocument();
    expect(screen.getByText("Ana Lopez", { exact: false })).toBeInTheDocument();
    expect(screen.queryByText("Beto", { exact: false })).not.toBeInTheDocument();
  });

  // TA7 (review iteración 3, hallazgo #7): un Link de React Router (lo que renderiza una
  // notificación) cambia el `?tab=` sin desmontar la pantalla -- con `defaultValue` (no
  // controlado), Radix ignoraba el cambio y la tab visible no seguía a la URL.
  it("TA7: an in-app Link navigation changes the visible tab without remounting the page", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/timesheet/approvals?tab=pending"]}>
        <Link to="/timesheet/approvals?tab=approved">go-to-approved</Link>
        <TimesheetApprovals />
      </MemoryRouter>
    );

    expect(screen.getByText("Ana Lopez", { exact: false })).toBeInTheDocument();
    expect(screen.queryByText("Beto", { exact: false })).not.toBeInTheDocument();

    await user.click(screen.getByText("go-to-approved"));

    expect(screen.getAllByText("Beto", { exact: false })[0]).toBeInTheDocument();
  });
  // ---------------------------------------------------------------------------------------------
  // Reversión por fila (docs/plan-reversion-por-fila-consolidado.md)
  // ---------------------------------------------------------------------------------------------

  // D3: con una solicitud de FILA pendiente en el grupo, el gerente no puede pedir la del encargo;
  // en lugar del botón sale la etiqueta "N filas en revisión" con su causa (distinta de "ya pidió
  // este encargo").
  it("TL1: a pending line request replaces the manager's requestReversal with a 'rows under review' tag", async () => {
    refs.pendingLineCounts = new Map([["per-2:eng-2", 1]]);
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.queryByText("approval.requestReversal")).not.toBeInTheDocument();
    const chips = screen.getAllByTestId("line-block-chip");
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip).toHaveTextContent("approval.lineReversalBlock.chip");
      const reason = document.getElementById(chip.getAttribute("aria-describedby")!);
      expect(reason).toHaveTextContent("approval.lineReversalBlock.manager");
    }
    expect(screen.queryByText("timesheet.reversalPending")).not.toBeInTheDocument();
  });

  // D12: el "Revertir" directo del admin también se bloquea; la etiqueta lo lleva a la cola.
  it("TL2: a pending line request replaces the admin's revert with a tag linking to the queue", async () => {
    refs.roleKey = "admin";
    refs.pendingLineCounts = new Map([["per-2:eng-2", 2]]);
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await goToApprovedTab(user);

    expect(screen.queryByText("approval.revert")).not.toBeInTheDocument();
    const chips = screen.getAllByTestId("line-block-chip");
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip.tagName).toBe("A");
      expect(chip).toHaveAttribute("href", "/timesheet/approvals?tab=reversals");
      const reason = document.getElementById(chip.getAttribute("aria-describedby")!);
      expect(reason).toHaveTextContent("approval.lineReversalBlock.admin");
    }
  });

  // La cola etiqueta una solicitud de fila como fila (nunca como semana) y ejecutar pasa la actividad.
  it("TL3: the queue labels a line request as a row and executes it with its activityId", async () => {
    refs.roleKey = "admin";
    refs.pendingReversals = [
      {
        ...refs.onePendingReversal[0],
        request_id: "req-line",
        scope: "line",
        engagement_id: "eng-2",
        activity_id: "act-9",
        engagement: { engagement_id: "eng-2", engagement_code: "E-2", engagement_name: "Eng Two" },
        activity: { activity_id: "act-9", activity_code: "A1-01", description: "Planeación" },
      },
    ];
    const user = userEvent.setup();
    renderWithRouter(<TimesheetApprovals />);
    await user.click(screen.getByText("approval.tabs.reversalQueue (1)"));

    expect(screen.getAllByText("approval.reversalScope.lineLabel", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.queryByText("approval.reversalScope.week", { exact: false })).not.toBeInTheDocument();

    await user.click(screen.getAllByText("approval.executeRequest")[0]);
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByPlaceholderText("approval.notesPlaceholder"), "procede");
    await user.click(within(dialog).getByRole("button", { name: "approval.executeRequest" }));

    expect(refs.executeReversalMutate).toHaveBeenCalledWith(
      expect.objectContaining({ periodId: "per-3", scope: "line", requestId: "req-line", activityId: "act-9" }),
      expect.anything(),
    );
  });
});
