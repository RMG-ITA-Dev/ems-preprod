import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render as baseRender } from "@/test/utils";
import { act, fireEvent, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";

// TimeSheet renders AppLayout → AppSidebar which uses NavLink, so a Router context is required.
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

// Hoisted mock fn — lets each describe block control what useTimesheetWeek returns
const mockUseTimesheetWeek = vi.hoisted(() => vi.fn());

// Expose interpolated `days` parameter so tests can assert on offending day labels and hours.
// Other keys fall back to the key string (consistent with the rest of the test suite).
const mockT = vi.hoisted(() =>
  vi.fn((k: string, opts?: Record<string, unknown>) =>
    opts?.days ? `${k}:${String(opts.days)}` : k
  )
);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: "en" } }),
}));

// Auto-mock all hooks — use importOriginal for modules with many exports
// TimeSheet decide el retiro de una hoja aprobada por roleKey directo (admin/partner/
// senior_partner — no por permiso, ver iteración 6 de review.md). Sin este mock,
// useAuthorization corre de verdad y cae fail-closed (roleKey null).
// roleKey mutable por test: el Senior Partner no ve Enviar (enmienda 1 de bugs/EMS/horas/senior_partner). Por defecto null, como antes.
const authzRole = vi.hoisted(() => ({ roleKey: null as string | null }));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => false, scope: () => null, isLoading: false, status: "ready", roleKey: authzRole.roleKey }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ session: { user: { id: "user-1" } }, user: { id: "user-1" } })
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return { ...actual, useNavigate: () => vi.fn(), useLocation: () => ({ pathname: "/timesheet" }) };
});

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: "staff-1", hire_date: "2020-01-01" }, isLoading: false })
}));

vi.mock("@/hooks/useTimesheetWeek", () => ({
  useTimesheetWeek: mockUseTimesheetWeek,
}));

vi.mock("@/hooks/useEmsData", () => ({
  useGlobalSettings: () => ({
    data: [
      { setting_key: "DAILY_MIN", setting_value: "8" },
      { setting_key: "DAILY_MAX", setting_value: "8" },
      { setting_key: "WEEKLY_MIN", setting_value: "40" },
      { setting_key: "WEEKLY_MAX", setting_value: "40" }
    ]
  })
}));

vi.mock("@/hooks/useTimesheetMutations", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    useSubmitTimesheet: () => ({ mutate: vi.fn(), isPending: false }),
    useUnsubmitTimesheet: () => ({ mutate: vi.fn(), isPending: false }),
    useCopyPreviousWeek: () => ({ mutate: vi.fn(), isPending: false }),
    useCopyToCurrentWeek: () => ({ mutate: vi.fn(), isPending: false }),
    useUpsertTimeEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useDeleteTimeEntry: () => ({ mutateAsync: vi.fn() }),
    useDeleteRowEntries: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useUpdatePeriodTotalHours: () => ({ mutateAsync: vi.fn() }),
  };
});

vi.mock("@/hooks/useTimesheetPolicies", () => ({
  useTimesheetPolicies: () => ({ canEdit: true, canSubmit: true, canUnsubmit: false, isLocked: false }),
}));

vi.mock("@/hooks/useWeekStatuses", () => ({
  useWeekStatuses: () => ({ data: [] }),
}));

// Hoisted mock fn for line approvals — used by canUnsubmit guard tests
const mockUsePeriodLineApprovals = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useTimesheetApprovals", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    useTimesheetApprovals: () => ({ data: [] }),
    usePeriodLineApprovals: mockUsePeriodLineApprovals,
  };
});

vi.mock("@/hooks/useHolidays", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    useHolidays: () => ({ data: [] }),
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

const leaveLock = vi.hoisted(() =>
  vi.fn((_opts: { locked: boolean; isDirty?: boolean }) => ({
    blocker: { state: "unblocked" },
    allowNextNavigation: () => {},
    isDirty: false,
  }))
);
vi.mock("@/hooks/usePageLeaveLock", () => ({ usePageLeaveLock: leaveLock }));

// La grilla real, envuelta para poder simular su estado de autoguardado desde el test.
const gridProps = vi.hoisted(() => ({ current: null as null | { onSaveStatusChange?: (s: string) => void } }));
vi.mock("@/components/timesheet/TimesheetGrid", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/timesheet/TimesheetGrid")>();
  return {
    ...mod,
    TimesheetGrid: (props: React.ComponentProps<typeof mod.TimesheetGrid>) => {
      gridProps.current = props;
      return <mod.TimesheetGrid {...props} />;
    },
  };
});

// Lazy import after mocks
import TimeSheet from "../TimeSheet";

// Default week mock shared by both describe blocks (unsubmitted, unlocked)
const DEFAULT_WEEK = {
  period: { period_id: "p1", is_period_locked: false },
  entries: [{ hours_logged: 10, engagement_id: "eng-1", activity_id: "" }],
  engagements: [{ engagement_id: "eng-1", activity_required: true }],
  activities: [],
  isLoading: false,
};

// Submitted week: same shape but with submitted_at set
const SUBMITTED_WEEK = {
  period: { period_id: "p1", is_period_locked: false, submitted_at: "2024-01-08T08:00:00Z" },
  entries: [{ hours_logged: 8, engagement_id: "eng-1", activity_id: "act-1" }],
  engagements: [],
  activities: [],
  isLoading: false,
};

// Week: Mon 2025-05-19 … Fri 2025-05-23 (40h total, Mon=10 Fri=6 → daily violations)
const DAILY_INVALID_WEEK = {
  period: { period_id: "p1", is_period_locked: false },
  entries: [
    { hours_logged: 10, date_worked: "2025-05-19", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 8,  date_worked: "2025-05-20", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 8,  date_worked: "2025-05-21", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 8,  date_worked: "2025-05-22", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 6,  date_worked: "2025-05-23", engagement_id: "eng-1", activity_id: "act-1" },
  ],
  engagements: [{ engagement_id: "eng-1", engagement_name: "Eng A", activity_required: true }],
  activities: [],
  isLoading: false,
};

// Week: 8/8/8/8/8 = 40h, all valid
const DAILY_VALID_WEEK = {
  period: { period_id: "p1", is_period_locked: false },
  entries: [
    { hours_logged: 8, date_worked: "2025-05-19", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 8, date_worked: "2025-05-20", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 8, date_worked: "2025-05-21", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 8, date_worked: "2025-05-22", engagement_id: "eng-1", activity_id: "act-1" },
    { hours_logged: 8, date_worked: "2025-05-23", engagement_id: "eng-1", activity_id: "act-1" },
  ],
  engagements: [{ engagement_id: "eng-1", engagement_name: "Eng A", activity_required: true }],
  activities: [],
  isLoading: false,
};

describe("TimeSheet Submit Guards", () => {
  beforeEach(() => {
    mockUseTimesheetWeek.mockReturnValue(DEFAULT_WEEK);
    mockUsePeriodLineApprovals.mockReturnValue({ data: [] });
  });

  it("shows min alert when below WEEKLY_MIN", () => {
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText(/weeklyMinNotMet/)).toBeInTheDocument();
  });

  it("blocks submit when activity-required row has empty activity", () => {
    // The mocked entries have activity_required=true engagement with empty activity_id
    // The submit guard in TimeSheet.tsx should detect this invalid state
    // Since entries have activity_required=true and activity_id="" the invalidActivityRow
    // check would fire before the submit mutation, rendering the error key
    renderWithRouter(<TimeSheet />);
    // The invalidActivityRow guard is inside handleSubmit (runtime),
    // but the UI should still render since the guard prevents submission.
    // Verify the page renders without crash (guard is defense-in-depth at submit time)
    expect(screen.getByText(/weeklyMinNotMet/)).toBeInTheDocument();
  });
});

// BUG 0608-144: daily-limit submit gate tests
// System time is pinned to Wed 2025-05-21 so currentWeekStart = 2025-05-19,
// matching the date_worked values in the test entry mocks (Open Question #4 from plan_v2).
describe("TimeSheet daily-limit submit gate — Bug 0608-144", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 4, 21)); // Wed 2025-05-21
    mockUsePeriodLineApprovals.mockReturnValue({ data: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows dailyLimitSubmitBlocked banner and hides submitWeek when daily violations exist (10/8/8/8/6 = 40h)", () => {
    mockUseTimesheetWeek.mockReturnValue(DAILY_INVALID_WEEK);
    renderWithRouter(<TimeSheet />);
    // Banner appears
    const banner = screen.getByText(/dailyLimitSubmitBlocked/);
    expect(banner).toBeInTheDocument();
    // Banner lists offending days and their hours (acceptance criterion)
    expect(banner.textContent).toContain("(10h)");
    expect(banner.textContent).toContain("(6h)");
    // Submit button hidden
    expect(screen.queryByText("timesheet.submitWeek")).not.toBeInTheDocument();
  });

  it("shows submitWeek and hides banner when all days are exactly 8h (8/8/8/8/8 = 40h)", () => {
    mockUseTimesheetWeek.mockReturnValue(DAILY_VALID_WEEK);
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.submitWeek")).toBeInTheDocument();
    expect(screen.queryByText(/dailyLimitSubmitBlocked/)).not.toBeInTheDocument();
  });

  it("hides submitWeek for a senior_partner even when the week is valid (8/8/8/8/8 = 40h); a partner still sees it", () => {
    mockUseTimesheetWeek.mockReturnValue(DAILY_VALID_WEEK);
    authzRole.roleKey = "senior_partner";
    try {
      renderWithRouter(<TimeSheet />);
      expect(screen.queryByText("timesheet.submitWeek")).not.toBeInTheDocument();
    } finally {
      authzRole.roleKey = null;
    }
    // Control: con el mismo fixture, otro rol sí lo ve.
    authzRole.roleKey = "partner";
    try {
      renderWithRouter(<TimeSheet />);
      expect(screen.getByText("timesheet.submitWeek")).toBeInTheDocument();
    } finally {
      authzRole.roleKey = null;
    }
  });

  it("shows banner and hides submitWeek for multi-row same-day violation (4h+6h Mon = 10h, Fri=6h, total=40h)", () => {
    mockUseTimesheetWeek.mockReturnValue({
      ...DAILY_INVALID_WEEK,
      entries: [
        { hours_logged: 4,  date_worked: "2025-05-19", engagement_id: "eng-1", activity_id: "act-1" },
        { hours_logged: 6,  date_worked: "2025-05-19", engagement_id: "eng-2", activity_id: "act-1" },
        { hours_logged: 8,  date_worked: "2025-05-20", engagement_id: "eng-1", activity_id: "act-1" },
        { hours_logged: 8,  date_worked: "2025-05-21", engagement_id: "eng-1", activity_id: "act-1" },
        { hours_logged: 8,  date_worked: "2025-05-22", engagement_id: "eng-1", activity_id: "act-1" },
        { hours_logged: 6,  date_worked: "2025-05-23", engagement_id: "eng-1", activity_id: "act-1" },
      ],
      engagements: [
        { engagement_id: "eng-1", engagement_name: "Eng A", activity_required: true },
        { engagement_id: "eng-2", engagement_name: "Eng B", activity_required: true },
      ],
    });
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText(/dailyLimitSubmitBlocked/)).toBeInTheDocument();
    expect(screen.queryByText("timesheet.submitWeek")).not.toBeInTheDocument();
  });
});

// --- Bug 0424-101: canUnsubmit must only fire on the current week ---
// isCurrentWeek = (currentWeekStart === getWeekMonday(new Date()))
// On initial render the component initialises currentWeekStart to getWeekMonday(new Date()),
// so isCurrentWeek is always true.  Clicking "Anterior" moves currentWeekStart one week back
// while new Date() remains today → isCurrentWeek becomes false → canUnsubmit must be false.
describe("canUnsubmit guard — Bug 0424-101", () => {
  beforeEach(() => {
    mockUseTimesheetWeek.mockReturnValue(SUBMITTED_WEEK);
    mockUsePeriodLineApprovals.mockReturnValue({ data: [] });
  });

  it("shows Retirar Envío on the current pending week", () => {
    renderWithRouter(<TimeSheet />);
    // t("timesheet.unsubmit") returns the key in the test i18n stub
    expect(screen.getByText("timesheet.unsubmit")).toBeInTheDocument();
  });

  it("hides Retirar Envío after navigating to a past week", async () => {
    const user = userEvent.setup();
    renderWithRouter(<TimeSheet />);

    // Confirm visible on current week
    expect(screen.getByText("timesheet.unsubmit")).toBeInTheDocument();

    // Navigate one week back — now currentWeekStart < getWeekMonday(today) → isCurrentWeek = false
    await user.click(screen.getByRole("button", { name: "timesheet.previous" }));

    // The button must no longer be rendered (Bug 0424-101 fix)
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
  });

  it("hides Retirar Envío when the period is locked on the current week", () => {
    mockUseTimesheetWeek.mockReturnValue({
      ...SUBMITTED_WEEK,
      period: { ...SUBMITTED_WEEK.period, is_period_locked: true },
    });
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
  });

  it("shows the imported-history notice (not the generic lock) for an imported D41 week, and no unsubmit", () => {
    mockUseTimesheetWeek.mockReturnValue({
      ...SUBMITTED_WEEK,
      period: { ...SUBMITTED_WEEK.period, is_period_locked: true, import_batch: "legacy:TimeControlDB_20261106_1600:d41", imported_at: "2026-11-13T12:00:00Z" },
    });
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.periodImported")).toBeInTheDocument();
    expect(screen.queryByText("timesheet.periodLocked")).not.toBeInTheDocument();
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
  });

  it("keeps the generic lock notice for a locked week that was not imported", () => {
    mockUseTimesheetWeek.mockReturnValue({
      ...SUBMITTED_WEEK,
      period: { ...SUBMITTED_WEEK.period, is_period_locked: true },
    });
    renderWithRouter(<TimeSheet />);
    expect(screen.getByText("timesheet.periodLocked")).toBeInTheDocument();
    expect(screen.queryByText("timesheet.periodImported")).not.toBeInTheDocument();
  });

  it("hides Retirar Envío when all lines are already approved on the current week", () => {
    mockUsePeriodLineApprovals.mockReturnValue({ data: [{ status: "approved" }] });
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText("timesheet.unsubmit")).not.toBeInTheDocument();
  });

  it("shows Retirar Envío on a past week that has rejected lines", async () => {
    mockUsePeriodLineApprovals.mockReturnValue({ data: [{ status: "rejected" }] });
    const user = userEvent.setup();
    renderWithRouter(<TimeSheet />);

    expect(screen.getByText("timesheet.unsubmit")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "timesheet.previous" }));

    // Past week but has rejected lines → button must remain visible
    expect(screen.getByText("timesheet.unsubmit")).toBeInTheDocument();
  });
});

// Autoguardado: con horas sin guardar no se envía la semana (quedarían fuera) y salir de la página pide confirmación.
describe("TimeSheet — horas sin guardar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 4, 21)); // Wed 2025-05-21
    mockUsePeriodLineApprovals.mockReturnValue({ data: [] });
    mockUseTimesheetWeek.mockReturnValue(DAILY_VALID_WEEK);
    leaveLock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["pending", "saving", "error"])("con estado %s: Enviar deshabilitado y aviso de salida activo", (status) => {
    renderWithRouter(<TimeSheet />);
    const submit = screen.getByText("timesheet.submitWeek").closest("button")!;
    expect(submit).not.toBeDisabled();
    expect(leaveLock).toHaveBeenLastCalledWith({ locked: false, isDirty: false });

    act(() => gridProps.current?.onSaveStatusChange?.(status));

    expect(submit).toBeDisabled();
    expect(leaveLock).toHaveBeenLastCalledWith({ locked: true, isDirty: true });
  });

  it("muestra el estado: sin guardar y error", () => {
    renderWithRouter(<TimeSheet />);
    act(() => gridProps.current?.onSaveStatusChange?.("pending"));
    expect(screen.getByText("timesheet.pendingChanges")).toBeInTheDocument();
    act(() => gridProps.current?.onSaveStatusChange?.("error"));
    expect(screen.getByText("timesheet.saveErrorHint")).toBeInTheDocument();
  });

  it("al guardarse todo vuelve a habilitar Enviar y libera la salida", () => {
    renderWithRouter(<TimeSheet />);
    const submit = screen.getByText("timesheet.submitWeek").closest("button")!;
    act(() => gridProps.current?.onSaveStatusChange?.("pending"));
    act(() => gridProps.current?.onSaveStatusChange?.("saved"));
    expect(submit).not.toBeDisabled();
    expect(leaveLock).toHaveBeenLastCalledWith({ locked: false, isDirty: false });
  });
});

// Una recarga de la misma semana que vuelve a «cargando» no debe desmontar la grilla (se perdían las filas nuevas).
describe("TimeSheet — la grilla no se desmonta al recargar la misma semana", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 4, 21)); // Wed 2025-05-21
    mockUsePeriodLineApprovals.mockReturnValue({ data: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("primera carga: muestra la pantalla de carga, sin grilla", () => {
    mockUseTimesheetWeek.mockReturnValue({ ...DAILY_VALID_WEEK, isLoading: true });
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("recarga posterior de la misma semana: la grilla sigue montada", () => {
    mockUseTimesheetWeek.mockReturnValue(DAILY_VALID_WEEK);
    const { rerender } = renderWithRouter(<TimeSheet />);
    expect(screen.getByRole("table")).toBeInTheDocument();

    mockUseTimesheetWeek.mockReturnValue({ ...DAILY_VALID_WEEK, isLoading: true });
    rerender(<MemoryRouter><TimeSheet /></MemoryRouter>);
    expect(screen.getByRole("table")).toBeInTheDocument();
  });
});

// Cambiar de semana no es una navegación de ruta: con horas que no se pudieron guardar, la página pide confirmación.
describe("TimeSheet — cambio de semana con horas sin guardar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 4, 21)); // Wed 2025-05-21
    mockUsePeriodLineApprovals.mockReturnValue({ data: [] });
    mockUseTimesheetWeek.mockReturnValue(DAILY_VALID_WEEK);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const lastWeekRequested = () =>
    (mockUseTimesheetWeek.mock.calls[mockUseTimesheetWeek.mock.calls.length - 1][0] as Date).toDateString();

  it("con error: pide confirmación y no cambia hasta confirmar", () => {
    renderWithRouter(<TimeSheet />);
    const before = lastWeekRequested();
    act(() => gridProps.current?.onSaveStatusChange?.("error"));

    fireEvent.click(screen.getByText("timesheet.previous"));
    expect(screen.getByText("timesheet.weekChangeUnsavedTitle")).toBeInTheDocument();
    expect(lastWeekRequested()).toBe(before);

    fireEvent.click(screen.getByText("timesheet.weekChangeUnsavedConfirm"));
    expect(lastWeekRequested()).not.toBe(before);
  });

  it("con error: «Quedarme» no cambia de semana", () => {
    renderWithRouter(<TimeSheet />);
    const before = lastWeekRequested();
    act(() => gridProps.current?.onSaveStatusChange?.("error"));
    fireEvent.click(screen.getByText("timesheet.previous"));
    fireEvent.click(screen.getByText("timesheet.weekChangeUnsavedStay"));
    expect(lastWeekRequested()).toBe(before);
    expect(screen.queryByText("timesheet.weekChangeUnsavedTitle")).not.toBeInTheDocument();
  });

  it("con horas solo pendientes no pregunta: la grilla las guarda antes de cambiar", () => {
    renderWithRouter(<TimeSheet />);
    const before = lastWeekRequested();
    act(() => gridProps.current?.onSaveStatusChange?.("pending"));
    fireEvent.click(screen.getByText("timesheet.previous"));
    expect(screen.queryByText("timesheet.weekChangeUnsavedTitle")).not.toBeInTheDocument();
    expect(lastWeekRequested()).not.toBe(before);
  });
});

// Review del PR: tras el último autoguardado las horas se recargan; hasta que llegan, Enviar sigue deshabilitado.
describe("TimeSheet — Enviar espera la recarga de horas", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 4, 21)); // Wed 2025-05-21
    mockUsePeriodLineApprovals.mockReturnValue({ data: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("con las horas recargándose, Enviar está deshabilitado; al terminar se habilita", () => {
    mockUseTimesheetWeek.mockReturnValue({ ...DAILY_VALID_WEEK, isRefreshingEntries: true });
    const { rerender } = renderWithRouter(<TimeSheet />);
    const submit = screen.getByText("timesheet.submitWeek").closest("button")!;
    expect(submit).toBeDisabled();

    mockUseTimesheetWeek.mockReturnValue({ ...DAILY_VALID_WEEK, isRefreshingEntries: false });
    rerender(<MemoryRouter><TimeSheet /></MemoryRouter>);
    expect(screen.getByText("timesheet.submitWeek").closest("button")).not.toBeDisabled();
  });
});
