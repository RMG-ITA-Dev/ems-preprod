import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import React from "react";
import { render as baseRender } from "@/test/utils";
import { screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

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

// Freeze system time so hire_date "2026-03-27" (Friday) falls within the current week
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-27T12:00:00"));
});

afterAll(() => {
  vi.useRealTimers();
});

// Auto-mock all hooks
// TimeSheet decide el retiro de una hoja aprobada por roleKey directo (admin/partner/
// senior_partner — no por permiso, ver iteración 6 de review.md). Sin este mock,
// useAuthorization corre de verdad y cae fail-closed (roleKey null).
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => false, scope: () => null, isLoading: false, status: "ready", roleKey: null }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ session: { user: { id: "user-1" } }, user: { id: "user-1" } })
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return { ...actual, useNavigate: () => vi.fn(), useLocation: () => ({ pathname: "/timesheet" }) };
});

// BUG 0306-74: hire_date is Friday of the current week (2026-03-27) — only 1 workable day
// This means effectiveWeeklyMin = 40 * (1/5) = 8, so 8h logged should NOT trigger alert
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: "staff-1", hire_date: "2026-03-27" }, isLoading: false })
}));

// 8h logged on that single workable day — meets the prorated minimum (8h)
vi.mock("@/hooks/useTimesheetWeek", () => ({
  useTimesheetWeek: () => ({
    period: { period_id: "p1", is_period_locked: false },
    entries: [{ hours_logged: 8, engagement_id: "eng-1", activity_id: "act-1" }],
    engagements: [{ engagement_id: "eng-1", activity_required: true }],
    activities: [],
    isLoading: false
  })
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
    useUnsubmitTimesheet: () => ({ mutate: vi.fn() }),
    useCopyPreviousWeek: () => ({ mutate: vi.fn() }),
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

vi.mock("@/hooks/useTimesheetApprovals", async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    useTimesheetApprovals: () => ({ data: [] }),
    usePeriodLineApprovals: () => ({ data: [] }),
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

vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: () => ({ blocker: { state: "unblocked" }, allowNextNavigation: () => {}, isDirty: false }),
}));

// Lazy import after mocks
import TimeSheet from "../TimeSheet";

describe("TimeSheet partial week hire date (BUG 0306-74)", () => {
  it("does NOT show min alert when partial week hours meet effective minimum", () => {
    renderWithRouter(<TimeSheet />);
    expect(screen.queryByText(/weeklyMinNotMet/)).not.toBeInTheDocument();
  });
});
