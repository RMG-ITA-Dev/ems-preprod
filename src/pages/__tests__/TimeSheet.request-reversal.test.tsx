import React from "react";
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { render as baseRender } from "@/test/utils";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { getWeekMonday } from "@/lib/timesheetUtils";

function renderWithRouter(ui: React.ReactElement) {
  return baseRender(<MemoryRouter>{ui}</MemoryRouter>);
}

// Polyfill matchMedia for jsdom
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// vi.hoisted runs before vi.mock factories, so refs is accessible inside the factory.
const refs = vi.hoisted(() => ({
  realGetWeekMonday: undefined as ((date: Date) => Date) | undefined,
  requestReversalMutate: vi.fn(),
  unsubmitMutate: vi.fn(),
  roleKey: "partner" as string | null,
  // UA1-style default: both lines approved. RR6 overrides to a partial approval.
  lineApprovals: [
    { approval_id: "a1", status: "approved", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1" },
    { approval_id: "a2", status: "approved", engagement_id: "eng-2", activity_id: "act-2", period_id: "p1" },
  ] as Array<{ approval_id: string; status: string; engagement_id: string; activity_id?: string; period_id: string; review_notes?: string; is_reverted?: boolean }>,
  isPeriodLocked: false,
  // Solicitudes pendientes del período (usePendingPeriodReversals), de los tres alcances.
  pendingReversals: [] as Array<{
    request_id: string;
    scope: "week" | "engagement" | "line";
    period_id: string;
    engagement_id: string | null;
    activity_id: string | null;
  }>,
  pendingWeekLoading: false,
  pendingError: false,
  retroDays: undefined as number | undefined,
  // NULL = semana en borrador (tras un "Retirar envío" parcial que conserva las aprobaciones).
  submittedAt: "2026-05-14T10:00:00Z" as string | null,
}));

vi.mock("@/lib/timesheetUtils", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  refs.realGetWeekMonday = actual.getWeekMonday as (date: Date) => Date;
  return {
    ...actual,
    getWeekMonday: vi.fn(),
  };
});

vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => true, scope: () => null, isLoading: false, status: "ready", roleKey: refs.roleKey }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ session: { user: { id: "user-1" } }, user: { id: "user-1" } }),
}));

vi.mock("@/hooks/useUserRole", () => ({
  useUserRole: () => ({
    role: "partner",
    isPartner: true,
    isAdmin: false, isDirector: false, isManager: false, isSenior: false,
    isSemisenior: false, isStaff: false, isViewer: false, isSQR: false,
    isSpecialistIT: false, isSpecialistTAX: false,
    isLoading: false, hasError: false, error: null, isRoleMissing: false,
  }),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return { ...actual, useNavigate: () => vi.fn(), useLocation: () => ({ pathname: "/timesheet" }) };
});

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({
    staffRecord: { staff_id: "staff-1", hire_date: "2020-01-01" },
    isLoading: false,
  }),
}));

vi.mock("@/hooks/useTimesheetWeek", () => ({
  useTimesheetWeek: () => ({
    period: {
      period_id: "p1",
      submitted_at: refs.submittedAt,
      is_period_locked: refs.isPeriodLocked,
      week_start_date: "2026-05-11",
    },
    entries: [{ hours_logged: 8, engagement_id: "eng-1", activity_id: "act-1" }],
    engagements: [{ engagement_id: "eng-1", activity_required: false }],
    activities: [],
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

vi.mock("@/hooks/useTimesheetApprovals", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    usePeriodLineApprovals: () => ({ data: refs.lineApprovals }),
  };
});

vi.mock("@/hooks/useEmsData", () => ({
  useGlobalSettings: () => ({
    data: [
      { setting_key: "DAILY_MIN", setting_value: "8" },
      { setting_key: "DAILY_MAX", setting_value: "8" },
      { setting_key: "WEEKLY_MIN", setting_value: "40" },
      { setting_key: "WEEKLY_MAX", setting_value: "40" },
    ],
  }),
}));

vi.mock("@/hooks/useTimesheetPolicies", () => ({
  useTimesheetPolicies: () => ({
    canEdit: true,
    canSubmit: true,
    canUnsubmit: true,
    isLocked: false,
    // Sólo cuando un test fija la ventana de edición; si no, `policies` queda indefinido y la
    // página usa sus valores por defecto (30 días).
    data: refs.retroDays ? { employeeRetroDays: refs.retroDays } : undefined,
  }),
}));

vi.mock("@/hooks/useWeekStatuses", () => ({
  useWeekStatuses: () => ({ data: [] }),
}));

vi.mock("@/hooks/useHolidays", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    useHolidaysForWeek: () => new Map(),
    useHolidayEngagementId: () => null,
  };
});

vi.mock("@/hooks/useAdminActivity", () => ({
  useAdminActivityId: () => null,
}));

vi.mock("@/hooks/useInactivityTimeout", () => ({
  useInactivityTimeout: () => {},
}));

vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: () => ({ blocker: { state: "unblocked" }, allowNextNavigation: () => {}, isDirty: false }),
}));

vi.mock("@/components/theme/ThemeProvider", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));

vi.mock("@/hooks/useTimesheetMutations", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    useSubmitTimesheet: () => ({ mutate: vi.fn(), isPending: false }),
    useUnsubmitTimesheet: () => ({ mutate: refs.unsubmitMutate, isPending: false }),
    useCopyPreviousWeek: () => ({ mutate: vi.fn(), isPending: false }),
    useCopyToCurrentWeek: () => ({ mutate: vi.fn(), isPending: false }),
    useUpsertTimeEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useDeleteTimeEntry: () => ({ mutateAsync: vi.fn() }),
    useDeleteRowEntries: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useUpdatePeriodTotalHours: () => ({ mutateAsync: vi.fn() }),
  };
});

vi.mock("@/hooks/useTimesheetReversals", () => ({
  useRequestTimesheetReversal: () => ({ mutate: refs.requestReversalMutate, isPending: false }),
  usePendingPeriodReversals: () => ({
    data: refs.pendingWeekLoading || refs.pendingError ? undefined : refs.pendingReversals,
    isLoading: refs.pendingWeekLoading,
    isError: refs.pendingError,
    refetch: vi.fn(),
  }),
}));

// Lazy import after all mocks are hoisted
import TimeSheet from "../TimeSheet";

// Freeze time at 2026-05-14 (Wednesday) so getWeekMonday(new Date()) = 2026-05-11 (Monday).
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-05-14T12:00:00"));
});

afterAll(() => {
  vi.useRealTimers();
});

function setPastWeek() {
  vi.mocked(getWeekMonday)
    .mockReturnValueOnce(new Date("2026-05-04T00:00:00")) // useState init -> past week
    .mockReturnValue(new Date("2026-05-11T00:00:00")); // subsequent calls -> current week
}

describe("TimeSheet request-reversal (BUG 0923-209)", () => {
  beforeEach(() => {
    refs.requestReversalMutate = vi.fn();
    refs.unsubmitMutate = vi.fn();
    refs.roleKey = "partner";
    refs.isPeriodLocked = false;
    refs.pendingReversals = [];
    refs.pendingWeekLoading = false;
    refs.pendingError = false;
    refs.retroDays = undefined;
    refs.submittedAt = "2026-05-14T10:00:00Z";
    refs.lineApprovals = [
      { approval_id: "a1", status: "approved", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1" },
      { approval_id: "a2", status: "approved", engagement_id: "eng-2", activity_id: "act-2", period_id: "p1" },
    ];
    vi.clearAllMocks();
    vi.mocked(getWeekMonday).mockImplementation(
      (date: Date) => refs.realGetWeekMonday!(date),
    );
  });

  // RR1: partner, aprobada, semana pasada -> Solicitar reversión presente, Unsubmit ausente.
  it("RR1: shows requestReversal (and hides unsubmit) for partner, fully approved, past week", () => {
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.requestReversal")).toBeInTheDocument();
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
  });

  // RR2: director, aprobada, semana actual -> Solicitar reversión presente (director nunca
  // puede "Retirar Envío" a sí mismo, iteración 6 de review.md).
  it("RR2: shows requestReversal for director, fully approved, current week", () => {
    refs.roleKey = "director";
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.requestReversal")).toBeInTheDocument();
  });

  // RR3: partner, aprobada, semana actual -> exclusión mutua: sólo "Retirar Envío".
  it("RR3: hides requestReversal for partner, fully approved, current week", () => {
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.unsubmit")).toBeInTheDocument();
    expect(screen.queryByText("timesheet.requestReversal")).not.toBeInTheDocument();
  });

  // RR4/RR5: diálogo -- razón vacía deshabilita confirmar; razón escrita llama mutate.
  it("RR4: disables confirm with an empty or whitespace-only reason", async () => {
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    await user.click(screen.getByText("timesheet.requestReversal"));

    const dialog = screen.getByRole("dialog");
    const confirmButton = within(dialog).getByRole("button", { name: "timesheet.requestReversal" });
    expect(confirmButton).toBeDisabled();

    const textarea = within(dialog).getByPlaceholderText("approval.notesPlaceholder");
    await user.type(textarea, "   ");
    expect(confirmButton).toBeDisabled();
  });

  it("RR5: confirms with the trimmed reason and calls mutate with scope week", async () => {
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    await user.click(screen.getByText("timesheet.requestReversal"));

    const dialog = screen.getByRole("dialog");
    const textarea = within(dialog).getByPlaceholderText("approval.notesPlaceholder");
    await user.type(textarea, "  necesito corregir horas  ");

    const confirmButton = within(dialog).getByRole("button", { name: "timesheet.requestReversal" });
    expect(confirmButton).not.toBeDisabled();
    await user.click(confirmButton);

    expect(refs.requestReversalMutate).toHaveBeenCalledWith(
      { periodId: "p1", scope: "week", engagementId: null, reason: "necesito corregir horas" },
      expect.anything(),
    );
  });

  // RR8 (review iteración 12, hallazgo #1): con una solicitud SEMANA abierta el botón se sustituye
  // por un aviso deshabilitado; la RPC sólo respondería REVERSAL_ALREADY_REQUESTED.
  it("RR8: replaces requestReversal with a disabled pending notice while a week request is open", () => {
    refs.pendingReversals = [
      { request_id: "r1", scope: "week", period_id: "p1", engagement_id: null, activity_id: null },
    ];
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.requestReversal")).not.toBeInTheDocument();
    expect(screen.getByText("timesheet.reversalPending").closest("button")).toBeDisabled();
  });

  // RR10 (review iteración 15, hallazgo #2; decisión del operador): una semana fuera de la ventana
  // de edición no ofrece la reversión -- devuelta a borrador, su dueño no podría corregirla ni
  // reenviarla. Fecha fija 2026-05-14; la semana pasada termina el 08/05 (6 días antes).
  it("RR10: hides requestReversal when the week is outside the editable window", () => {
    refs.retroDays = 3;
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.requestReversal")).not.toBeInTheDocument();
    expect(screen.queryByText("timesheet.reversalPending")).not.toBeInTheDocument();
  });

  // RR9 (review iteración 13, hallazgo #1): mientras se averigua si ya hay una solicitud abierta el
  // botón de solicitar existe pero queda deshabilitado (no se ofrece una acción que puede fallar).
  it("RR9: keeps requestReversal disabled while the pending-request check is loading", () => {
    refs.pendingWeekLoading = true;
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.requestReversal").closest("button")).toBeDisabled();
  });

  // RR6: período parcialmente aprobado, semana pasada -> ningún botón de reversión.
  it("RR6: hides requestReversal when the period is only partially approved", () => {
    setPastWeek();
    refs.lineApprovals = [
      { approval_id: "a1", status: "approved", engagement_id: "eng-1", period_id: "p1" },
      { approval_id: "a2", status: "pending", engagement_id: "eng-2", period_id: "p1" },
    ];
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.requestReversal")).not.toBeInTheDocument();
  });

  // RR7: is_period_locked = true -> ningún botón, ni Unsubmit ni Solicitar reversión.
  it("RR7: hides both buttons when the period is locked", () => {
    refs.isPeriodLocked = true;
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
    expect(screen.queryByText("timesheet.requestReversal")).not.toBeInTheDocument();
  });
  // ---------------------------------------------------------------------------------------------
  // Reversión por fila (docs/plan-reversion-por-fila-consolidado.md)
  // ---------------------------------------------------------------------------------------------

  // RL1 (D3): con una solicitud de FILA pendiente el botón de semana se sigue viendo, deshabilitado,
  // con la causa accesible; el aviso sobre la grilla lista la fila.
  it("RL1: keeps the week button visible but disabled while a line request is pending", () => {
    refs.pendingReversals = [
      { request_id: "r1", scope: "line", period_id: "p1", engagement_id: "eng-1", activity_id: "act-1" },
    ];
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    const weekButton = screen.getByText("timesheet.requestReversal").closest("button");
    expect(weekButton).toBeDisabled();
    expect(weekButton).toHaveAttribute("aria-describedby", "week-reversal-blocked-reason");
    expect(document.getElementById("week-reversal-blocked-reason")).toHaveTextContent(
      "timesheet.lineReversal.weekBlocked",
    );
    expect(screen.getByText("timesheet.lineReversal.pendingBanner")).toBeInTheDocument();
  });

  // RL2: el menú ⋮ de una fila aprobada abre el diálogo y pide la reversión con alcance `line` y el
  // destino capturado al abrir.
  it("RL2: requests a line reversal from the row menu with scope line and the row's activity", async () => {
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const [menu] = screen.getAllByTestId("line-reversal-menu");
    await user.click(menu);
    await user.click(await screen.findByRole("menuitem", { name: /timesheet\.lineReversal\.request/ }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("timesheet.lineReversal.dialogTitle")).toBeInTheDocument();
    await user.type(within(dialog).getByPlaceholderText("approval.notesPlaceholder"), "horas mal cargadas");
    await user.click(within(dialog).getByRole("button", { name: "timesheet.requestReversal" }));

    expect(refs.requestReversalMutate).toHaveBeenCalledWith(
      { periodId: "p1", scope: "line", engagementId: "eng-1", activityId: "act-1", reason: "horas mal cargadas" },
      expect.anything(),
    );
  });

  // RL3 (D13): con una solicitud de SEMANA pendiente la opción de fila queda deshabilitada y la
  // causa se lee dentro del menú.
  it("RL3: disables the row option with its reason while a week request is pending", async () => {
    refs.pendingReversals = [
      { request_id: "r1", scope: "week", period_id: "p1", engagement_id: null, activity_id: null },
    ];
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const [menu] = screen.getAllByTestId("line-reversal-menu");
    await user.click(menu);
    const item = await screen.findByRole("menuitem", { name: /timesheet\.lineReversal\.request/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("timesheet.lineReversal.weekPending")).toBeInTheDocument();
  });

  // RL4: una fila con su propia solicitud pendiente muestra el badge "Reversión solicitada".
  it("RL4: shows the requested badge on a row with a pending line request", () => {
    refs.pendingReversals = [
      { request_id: "r1", scope: "line", period_id: "p1", engagement_id: "eng-1", activity_id: "act-1" },
    ];
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.lineReversal.badge")).toBeInTheDocument();
  });

  // RL5: fuera de la ventana de edición no hay menú ⋮, sólo el candado.
  it("RL5: shows only the lock (no row menu) outside the editable window", () => {
    refs.retroDays = 3;
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByTestId("line-reversal-menu")).not.toBeInTheDocument();
  });

  // RL7: una fila rechazada por una reversión aprobada (is_reverted) se muestra como "Reversión
  // aprobada" con el motivo del admin, no como "Rechazado"; un rechazo normal sigue igual.
  it("RL7: shows reversal approved (not rejected) on a row reverted at the owner's request", () => {
    refs.submittedAt = null;
    refs.lineApprovals = [
      { approval_id: "a1", status: "rejected", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1",
        review_notes: "corrige el viernes", is_reverted: true },
    ];
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.getByTestId("line-reverted-badge")).toHaveTextContent("timesheet.lineReversal.approvedBadge");
    expect(screen.getByText("timesheet.lineReversal.approvedNote")).toBeInTheDocument();
    expect(screen.queryByText("approval.status.rejected")).not.toBeInTheDocument();
    expect(screen.queryByText(/approval\.rejectionNote/)).not.toBeInTheDocument();
  });

  it("RL8: keeps the rejected badge for a normal rejection", () => {
    refs.submittedAt = null;
    refs.lineApprovals = [
      { approval_id: "a1", status: "rejected", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1",
        review_notes: "faltan horas", is_reverted: false },
    ];
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByTestId("line-reverted-badge")).not.toBeInTheDocument();
    expect(screen.getByText("approval.status.rejected")).toBeInTheDocument();
  });

  // RL6 (plan-reversion-fila-en-borrador, opción A): con la semana en borrador y una fila aprobada
  // (tras un "Retirar envío" parcial), la opción de fila está habilitada y pide la reversión.
  it("RL6: requests a line reversal with the week in draft", async () => {
    refs.submittedAt = null;
    refs.lineApprovals = [
      { approval_id: "a1", status: "approved", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1" },
      { approval_id: "a2", status: "rejected", engagement_id: "eng-2", activity_id: "act-2", period_id: "p1" },
    ];
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const [menu] = screen.getAllByTestId("line-reversal-menu");
    await user.click(menu);
    const item = await screen.findByRole("menuitem", { name: /timesheet\.lineReversal\.request/ });
    expect(item).not.toHaveAttribute("aria-disabled", "true");
    await user.click(item);

    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByPlaceholderText("approval.notesPlaceholder"), "subo horas");
    await user.click(within(dialog).getByRole("button", { name: "timesheet.requestReversal" }));

    expect(refs.requestReversalMutate).toHaveBeenCalledWith(
      { periodId: "p1", scope: "line", engagementId: "eng-1", activityId: "act-1", reason: "subo horas" },
      expect.anything(),
    );
  });

  // ---------------------------------------------------------------------------------------------
  // Senior Partner (bugs/EMS/horas/senior_partner, Enmienda 1 + Addendum 1): ve la hoja como el admin pero no envia, no retira
  // envios ni pide reversiones propias (semana o fila). El backend ya lo rechaza con OWN_HOURS_NOT_ALLOWED; la pantalla no lo ofrece.
  // ---------------------------------------------------------------------------------------------

  it("SP1: hides unsubmit, week reversal and the row reversal menu on a fully approved past week", () => {
    refs.roleKey = "senior_partner";
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
    expect(screen.queryByText("timesheet.requestReversal")).not.toBeInTheDocument();
    expect(screen.queryByTestId("line-reversal-menu")).not.toBeInTheDocument();
    // Sigue pudiendo consultar la hoja: la fila aprobada conserva su candado.
    expect(screen.getAllByLabelText("timesheet.lineApproved").length).toBeGreaterThan(0);
  });

  it("SP2: hides unsubmit and week reversal on a fully approved CURRENT week", () => {
    refs.roleKey = "senior_partner";
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
    expect(screen.queryByText("timesheet.requestReversal")).not.toBeInTheDocument();
  });

  // La rama que se escapaba: hoja enviada con lineas pendientes en la semana actual.
  it("SP3: hides unsubmit on a submitted current week with pending lines (partner control sees it)", () => {
    refs.lineApprovals = [
      { approval_id: "a1", status: "approved", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1" },
      { approval_id: "a2", status: "pending", engagement_id: "eng-2", activity_id: "act-2", period_id: "p1" },
    ];
    refs.roleKey = "senior_partner";
    const { unmount } = renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
    unmount();

    refs.roleKey = "partner";
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.unsubmit")).toBeInTheDocument();
  });

  // La otra rama: lineas rechazadas en una semana pasada.
  it("SP4: hides unsubmit on a past week with rejected lines (partner control sees it)", () => {
    refs.lineApprovals = [
      { approval_id: "a1", status: "approved", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1" },
      { approval_id: "a2", status: "rejected", engagement_id: "eng-2", activity_id: "act-2", period_id: "p1" },
    ];
    refs.roleKey = "senior_partner";
    setPastWeek();
    const { unmount } = renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
    unmount();

    refs.roleKey = "partner";
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.unsubmit")).toBeInTheDocument();
  });

  it("SP5: hides the row reversal menu on a draft week with an approved row (partner control sees it)", () => {
    refs.submittedAt = null;
    refs.lineApprovals = [
      { approval_id: "a1", status: "approved", engagement_id: "eng-1", activity_id: "act-1", period_id: "p1" },
      { approval_id: "a2", status: "rejected", engagement_id: "eng-2", activity_id: "act-2", period_id: "p1" },
    ];
    refs.roleKey = "senior_partner";
    setPastWeek();
    const { unmount } = renderWithRouter(<TimeSheet />);
    expect(screen.queryByTestId("line-reversal-menu")).not.toBeInTheDocument();
    unmount();

    refs.roleKey = "partner";
    setPastWeek();
    renderWithRouter(<TimeSheet />);
    expect(screen.getAllByTestId("line-reversal-menu").length).toBeGreaterThan(0);
  });
});
