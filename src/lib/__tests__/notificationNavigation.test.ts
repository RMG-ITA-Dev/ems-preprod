import { describe, it, expect } from "vitest";
import {
  isNotificationRefresh,
  isSameScreen,
  notificationRefreshNonce,
  notificationRefreshState,
} from "../notificationNavigation";

describe("isSameScreen (O6)", () => {
  it("compara solo el pathname del destino", () => {
    expect(isSameScreen("/timesheet", "/timesheet")).toBe(true);
    expect(isSameScreen("/timesheet/approvals", "/timesheet/approvals?tab=pending")).toBe(true);
    expect(isSameScreen("/fund-requests/approvals", "/fund-requests/approvals?tab=expenses")).toBe(true);
    expect(isSameScreen("/timesheet/", "/timesheet")).toBe(true);
  });

  it("otra ruta no es la misma pantalla", () => {
    expect(isSameScreen("/timesheet", "/timesheet/approvals?tab=pending")).toBe(false);
    expect(isSameScreen("/engagements/e-1", "/engagements")).toBe(false);
    expect(isSameScreen("/", "/risks")).toBe(false);
  });
});

describe("nonce de refresco (O6)", () => {
  it("cada estado generado lleva un nonce distinto", () => {
    const a = notificationRefreshState();
    const b = notificationRefreshState();
    expect(a.notifRefresh).toBeTruthy();
    expect(a.notifRefresh).not.toBe(b.notifRefresh);
  });

  it("isNotificationRefresh reconoce el estado generado y rechaza el resto", () => {
    expect(isNotificationRefresh(notificationRefreshState())).toBe(true);
    expect(isNotificationRefresh(null)).toBe(false);
    expect(isNotificationRefresh(undefined)).toBe(false);
    expect(isNotificationRefresh("x")).toBe(false);
    expect(isNotificationRefresh({})).toBe(false);
    expect(isNotificationRefresh({ notifRefresh: "" })).toBe(false);
    expect(isNotificationRefresh({ notifRefresh: 3 })).toBe(false);
  });

  it("notificationRefreshNonce devuelve el nonce o null", () => {
    expect(notificationRefreshNonce({ notifRefresh: "abc" })).toBe("abc");
    expect(notificationRefreshNonce({ other: 1 })).toBeNull();
  });
});
