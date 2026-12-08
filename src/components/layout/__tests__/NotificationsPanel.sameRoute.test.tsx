import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { NotificationsPanel } from "../NotificationsPanel";
import { EMPTY_PAYLOAD, type NotificationsPayload } from "@/lib/notifications";

// O6 (notif): clic en un aviso cuyo destino es la pantalla actual.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0 && !("defaultValue" in opts)
        ? `${key}(${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",")})`
        : key,
    i18n: { language: "es" },
  }),
}));

const mockUseNotifications = vi.fn();
vi.mock("@/hooks/useNotifications", () => ({
  useNotifications: () => mockUseNotifications(),
  useMarkNotificationsRead: () => ({ mutate: vi.fn() }),
  useDismissNotifications: () => ({ mutate: vi.fn() }),
  useDismissAllNotifications: () => ({ mutate: vi.fn(), isPending: false }),
}));
const mockUseStaffingAlerts = vi.fn();
vi.mock("@/hooks/useStaffingAlerts", () => ({ useStaffingAlerts: () => mockUseStaffingAlerts() }));
vi.mock("@/hooks/useMarkAlertsSeen", () => ({ useMarkAlertsSeen: () => ({ mutate: vi.fn() }) }));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => true, scope: () => "firm" }),
}));

const setup = (
  currentPath: string,
  payload: Partial<NotificationsPayload>,
  legacy: Record<string, unknown>[] = [],
) => {
  mockUseNotifications.mockReturnValue({ data: { ...EMPTY_PAYLOAD, ...payload } });
  mockUseStaffingAlerts.mockReturnValue({ data: legacy, isPending: false, isError: false });
  const router = createMemoryRouter(
    [{ path: "*", element: <NotificationsPanel /> }],
    { initialEntries: [currentPath] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

const openPanel = async () => {
  await userEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(screen.getByText("notifications.title")).toBeInTheDocument());
};
const panelClosed = () => expect(screen.queryByText("notifications.title")).not.toBeInTheDocument();

const ALARM = { aggregates: { "timesheet.reverted": { count: 1 } } }; // -> /timesheet
const alarmLabel = "notifications.alarms.timesheet.reverted";
const EVENT = {
  events: [
    {
      notification_id: "n1",
      type_key: "fund.request.decided",
      module_key: "fund_request" as const,
      label_key: "notifications.types.fund.request.decided",
      entity_id: "fr-1",
      payload: { decision: "rechazado", request_number: "FR-1" },
      created_at: "2026-09-09T10:00:00Z",
      read_at: null,
    },
  ],
  unread_count: 1,
};
const LEGACY = [
  {
    alert_type: "timesheet_pending_approval",
    entity_id: "tla-1",
    staff_id: "me",
    priority_level: "high",
    detected_at: "2026-09-08T10:00:00Z",
    description: "Fulano — Encargo",
  },
];

beforeEach(() => vi.clearAllMocks());

describe("NotificationsPanel — clic hacia la pantalla actual (O6)", () => {
  it("destino distinto: navega y cierra el popover (CA-O6-01)", async () => {
    const router = setup("/risks", ALARM);
    await openPanel();
    await userEvent.click(screen.getByText(alarmLabel));
    await waitFor(() => expect(router.state.location.pathname).toBe("/timesheet"));
    expect(router.state.location.state).toBeNull();
    panelClosed();
  });

  it("contador, misma ruta: navega con el nonce de refresco y cierra (CA-O6-02)", async () => {
    const router = setup("/timesheet", ALARM);
    await openPanel();
    await userEvent.click(screen.getByText(alarmLabel));
    await waitFor(() =>
      expect(router.state.location.state).toEqual({ notifRefresh: expect.any(String) }),
    );
    expect(router.state.location.pathname).toBe("/timesheet");
    panelClosed();
  });

  it("novedad, misma ruta: navega con el nonce de refresco y cierra (CA-O6-06)", async () => {
    const router = setup("/fund-requests/fr-1", EVENT);
    await openPanel();
    await userEvent.click(screen.getByText(/notifications\.types\.fund\.request\.decided/));
    await waitFor(() =>
      expect(router.state.location.state).toEqual({ notifRefresh: expect.any(String) }),
    );
    panelClosed();
  });

  it("alerta legacy, misma ruta (con otro query): navega con el nonce y cierra (CA-O6-06)", async () => {
    const router = setup("/timesheet/approvals", {}, LEGACY);
    await openPanel();
    await userEvent.click(screen.getByText(/notifications\.types\.timesheet_pending_approval/));
    await waitFor(() =>
      expect(router.state.location.state).toEqual({ notifRefresh: expect.any(String) }),
    );
    expect(router.state.location.search).toBe("?tab=pending");
    panelClosed();
  });

  it("con ctrl o meta no cancela la navegacion del enlace (abrir aparte)", async () => {
    const router = setup("/timesheet", ALARM);
    await openPanel();
    const link = screen.getByText(alarmLabel).closest("a") as HTMLElement;
    let notPrevented = true;
    await act(async () => {
      notPrevented = fireEvent.click(link, { ctrlKey: true });
    });
    expect(notPrevented).toBe(true);
    expect(router.state.location.state).toBeNull();
    await act(async () => {
      notPrevented = fireEvent.click(link, { metaKey: true });
    });
    expect(notPrevented).toBe(true);
    expect(router.state.location.state).toBeNull();
  });
});
