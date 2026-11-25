import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";

// 1125-242 (plan_v2.md, Tests): 'seguimiento' solo se permite con dashboard.hours_tracking.read y,
// al ir al FINAL de TAB_ORDER, el tab por defecto de ningún rol existente cambia.

let granted: Set<string> = new Set();
let loading = false;
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({
    can: (key: string) => granted.has(key),
    scope: () => null,
    isLoading: loading,
  }),
}));

import { useDashboardAccess } from "../useDashboardAccess";

describe("useDashboardAccess: pestaña seguimiento", () => {
  beforeEach(() => {
    granted = new Set();
    loading = false;
  });

  it("con el permiso, 'seguimiento' está permitida; sin él, no", () => {
    granted = new Set(["dashboard.personal.read", "dashboard.hours_tracking.read"]);
    const withPerm = renderHook(() => useDashboardAccess()).result.current;
    expect(withPerm.allowedTabs).toContain("seguimiento");
    expect(withPerm.canAccessTab("seguimiento")).toBe(true);

    granted = new Set(["dashboard.personal.read"]);
    const without = renderHook(() => useDashboardAccess()).result.current;
    expect(without.allowedTabs).not.toContain("seguimiento");
    expect(without.canAccessTab("seguimiento")).toBe(false);
  });

  it("hr_analyst: el tab por defecto sigue siendo 'personal' y 'seguimiento' va al final", () => {
    granted = new Set(["dashboard.personal.read", "dashboard.hours_tracking.read"]);
    const r = renderHook(() => useDashboardAccess()).result.current;
    expect(r.defaultTab).toBe("personal");
    expect(r.allowedTabs).toEqual(["personal", "seguimiento"]);
  });

  it("partner: el tab por defecto sigue siendo 'cartera' y 'seguimiento' es el último", () => {
    granted = new Set([
      "dashboard.portfolio.read",
      "dashboard.engagement.read",
      "dashboard.personal.read",
      "dashboard.partner.read",
      "dashboard.hours_tracking.read",
    ]);
    const r = renderHook(() => useDashboardAccess()).result.current;
    expect(r.defaultTab).toBe("cartera");
    expect(r.allowedTabs[r.allowedTabs.length - 1]).toBe("seguimiento");
    expect(r.allowedTabs).toEqual(["cartera", "encargo", "personal", "socio", "seguimiento"]);
  });

  it("solo con el permiso de seguimiento, ese es el tab por defecto (no queda vacío)", () => {
    granted = new Set(["dashboard.hours_tracking.read"]);
    const r = renderHook(() => useDashboardAccess()).result.current;
    expect(r.allowedTabs).toEqual(["seguimiento"]);
    expect(r.defaultTab).toBe("seguimiento");
  });

  it("mientras carga la autorización, acceso mínimo: solo 'personal' (fail-closed)", () => {
    loading = true;
    granted = new Set(["dashboard.hours_tracking.read"]);
    const r = renderHook(() => useDashboardAccess()).result.current;
    expect(r.allowedTabs).toEqual(["personal"]);
    expect(r.canAccessTab("seguimiento")).toBe(false);
  });
});
