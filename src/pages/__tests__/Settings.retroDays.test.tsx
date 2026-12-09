import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@/test/utils";
import userEvent from "@testing-library/user-event";
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock, Toaster: () => null }));

// Campo "Días para editar semanas pasadas" (TS_EMPLOYEE_RETRO_DAYS) en Configuración global.
// Mirrors Settings.holidayEngagement.test.tsx's mocking convention.

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as any).ResizeObserver = MockResizeObserver;

if (typeof Element !== "undefined" && !Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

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

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, opts?: Record<string, unknown>) => (opts ? `${k}::${JSON.stringify(opts)}` : k), i18n: { language: "en" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

const settingsRef = vi.hoisted(() => ({
  current: [] as { setting_key: string; setting_value: string }[],
}));

const capturedLock = vi.hoisted(() => ({ current: {} as any }));

vi.mock("@/hooks/useEmsData", () => ({
  useCategories: () => ({ data: [], isLoading: false }),
  useIndustries: () => ({ data: [], isLoading: false }),
  useGlobalSettings: () => ({ data: settingsRef.current, isLoading: false }),
  useActivityCodes: () => ({ data: [], isLoading: false }),
  useAllActivityCodes: () => ({ data: [], isLoading: false }),
  useExpenseTypes: () => ({ data: [], isLoading: false }),
  useSkills: () => ({ data: [], isLoading: false }),
  useTaxonomies: () => ({ data: [], isLoading: false }),
  useEngagements: () => ({ data: [] }),
  useServices: () => ({ data: [], isLoading: false }),
}));

const updateSettingMutateAsync = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock("@/hooks/mutations", () => ({
  useUpdateGlobalSetting: () => ({ mutateAsync: updateSettingMutateAsync, isPending: false }),
  useReorderServiceActivity: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useMoveCategory: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useCopyCategories: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/useUserRole", () => ({ useUserRole: () => ({ isAdmin: true }) }));
vi.mock("@/hooks/useAuthorization", () => ({ useAuthorization: () => ({ can: () => true, roleKey: "admin" }) }));
vi.mock("@/hooks/useLanguage", () => ({ useLanguage: () => ({ currentLanguage: "en" }) }));
vi.mock("@/hooks/useHolidays", () => ({ useHolidayEngagementId: () => "" }));

vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: (args: any) => {
    capturedLock.current = args;
    return { blocker: { state: "unblocked", reset: vi.fn(), proceed: vi.fn() } };
  },
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/components/settings/UserRolesManager", () => ({ UserRolesManager: () => <div /> }));
vi.mock("@/components/settings/ChangePasswordCard", () => ({ ChangePasswordCard: () => <div /> }));
vi.mock("@/components/settings/HolidaysManager", () => ({ HolidaysManager: () => <div /> }));
vi.mock("@/components/ui/leave-page-dialog", () => ({ LeavePageDialog: () => null }));
vi.mock("@/lib/fiscalYearDisplay", () => ({ formatFiscalYearEnd: () => "", getFiscalYearOptions: () => [] }));

const functionsInvoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: functionsInvoke },
    rpc: vi.fn(),
  },
}));

const queryClientInvalidate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-query", async () => {
  const actual = await vi.importActual<any>("@tanstack/react-query");
  return {
    ...actual,
    useQueryClient: () => {
      const qc = actual.useQueryClient();
      return new Proxy(qc, {
        get(target, prop) {
          if (prop === "invalidateQueries") {
            return (...args: any[]) => {
              queryClientInvalidate(...args);
              return target.invalidateQueries(...args);
            };
          }
          const v = (target as any)[prop];
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
    },
  };
});

import Settings from "@/pages/Settings";

async function openGlobalSettingsTab() {
  const user = userEvent.setup();
  render(<Settings />);
  await user.click(screen.getByRole("tab", { name: "settings.globalSettings" }));
  return user;
}

function getRetroInput(): HTMLInputElement {
  return document.getElementById("retroDays") as HTMLInputElement;
}

function retroDaysWrites() {
  return updateSettingMutateAsync.mock.calls.filter(([arg]) => arg?.key === "TS_EMPLOYEE_RETRO_DAYS");
}

describe("Settings — TS_EMPLOYEE_RETRO_DAYS field", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsRef.current = [{ setting_key: "TS_EMPLOYEE_RETRO_DAYS", setting_value: "30" }];
    capturedLock.current = {};
  });

  it("hydrates the persisted value", async () => {
    await openGlobalSettingsTab();
    expect(getRetroInput().value).toBe("30");
  });

  it("falls back to 30 when the setting is missing", async () => {
    settingsRef.current = [];
    await openGlobalSettingsTab();
    expect(getRetroInput().value).toBe("30");
  });

  it("saves a new value, marks dirty and refreshes the timesheet policies", async () => {
    const user = await openGlobalSettingsTab();
    await user.clear(getRetroInput());
    await user.type(getRetroInput(), "40");
    await waitFor(() => expect(capturedLock.current.isDirty).toBe(true));
    await user.click(screen.getByText("common.saveChanges"));
    await waitFor(() => expect(retroDaysWrites()).toEqual([[{ key: "TS_EMPLOYEE_RETRO_DAYS", value: "40" }]]));
    expect(queryClientInvalidate).toHaveBeenCalledWith({ queryKey: ["timesheet-policies"] });
  });

  it("does not write when the value is unchanged", async () => {
    await openGlobalSettingsTab();
    await userEvent.click(screen.getByText("common.saveChanges"));
    await waitFor(() => expect(updateSettingMutateAsync).toHaveBeenCalled());
    expect(retroDaysWrites()).toEqual([]);
  });

  it("rejects values outside 1–120 without saving anything", async () => {
    const user = await openGlobalSettingsTab();
    await user.clear(getRetroInput());
    await user.type(getRetroInput(), "121");
    await user.click(screen.getByText("common.saveChanges"));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('settings.retroDaysRangeError::{"max":120}'),
    );
    expect(updateSettingMutateAsync).not.toHaveBeenCalled();
  });
});
