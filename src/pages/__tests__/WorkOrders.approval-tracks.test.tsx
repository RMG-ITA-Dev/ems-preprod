import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import React from "react";

// BUG 1112-229: la lista /work-orders muestra el estado real de las dos revisiones. El chip
// «Estado» usa la aprobación derivada (Socio + Riesgos) y debajo va el desglose visible
// «Socio · X  Riesgos · Y», igual que el detalle de la OT. Antes una OT con Socio aprobado y
// Riesgos rechazado se veía «Pendiente Aprobación».

const setViewport = (mobile: boolean) => {
  Object.defineProperty(window, "innerWidth", {
    writable: true,
    configurable: true,
    value: mobile ? 500 : 1280,
  });
  matchMediaMock(mobile);
};

const matchMediaMock = (matches: boolean) =>
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });

beforeAll(() => {
  class MockResizeObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = MockResizeObserver;

  if (typeof Element !== "undefined" && !Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
  }
  if (typeof Element !== "undefined") {
    Element.prototype.scrollIntoView = vi.fn();
  }

  matchMediaMock(false);
});

afterEach(() => setViewport(false));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "es" },
  }),
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => true, scope: () => null, isLoading: false }),
}));

const { workOrders } = vi.hoisted(() => {
  const APPROVED_AT = "2026-11-01T12:00:00Z";
  const make = (
    id: string,
    name: string,
    wo: {
      approval_status: "Draft" | "Pending_Approval" | "Approved" | "Rejected";
      approved_at?: string | null;
      risk_status?: string;
      override?: number | null;
      funcion?: number;
    },
  ) => ({
    wo_id: id,
    engagement_id: `eng-${id}`,
    currency: "BOB" as const,
    season_mode: "High" as const,
    tax_rate: 0.13,
    adjustment_amount: 0,
    approval_status: wo.approval_status,
    approved_by: null,
    approved_at: wo.approved_at ?? null,
    risk_status: wo.risk_status ?? "Pending",
    notes: null,
    budget_lines: [],
    expense_budget: [],
    engagement: {
      engagement_id: `eng-${id}`,
      engagement_code: `C-${id}`,
      engagement_name: name,
      partner_id: "p1",
      manager_id: "m1",
      funcion: wo.funcion ?? 1,
      engagement_state_override: wo.override ?? null,
      client: { client_id: "cl1", client_legal_name: "Cliente S.A." },
      partner: { staff_id: "p1", short_name: "Socio", first_name: "S", last_name: "S" },
      manager: { staff_id: "m1", short_name: "Gerente", first_name: "G", last_name: "G" },
    },
  });

  return {
    workOrders: [
      make("draft", "OT Borrador", { approval_status: "Draft" }),
      make("both", "OT Pendiente Ambos", { approval_status: "Pending_Approval" }),
      make("risk", "OT Pendiente Riesgos", { approval_status: "Pending_Approval", approved_at: APPROVED_AT }),
      make("partner", "OT Pendiente Socio", { approval_status: "Pending_Approval", risk_status: "Approved" }),
      make("admin", "OT Administrativa Pendiente", { approval_status: "Pending_Approval", funcion: 2 }),
      make("rejected", "OT Rechazada", { approval_status: "Rejected" }),
      // Caso de las capturas: Socio aprobado, Riesgos rechazado, approval_status sigue pendiente.
      make("riskRejected", "OT Rechazada por Riesgos", {
        approval_status: "Pending_Approval",
        approved_at: APPROVED_AT,
        risk_status: "Rejected",
      }),
      make("bothRejected", "OT Rechazo Doble", { approval_status: "Rejected", risk_status: "Rejected" }),
      make("emergency", "OT Emergencia", {
        approval_status: "Approved",
        approved_at: APPROVED_AT,
        risk_status: "Emergency_Approved",
      }),
      make("approved", "OT Aprobada", { approval_status: "Approved", approved_at: APPROVED_AT, risk_status: "Approved" }),
      make("cancelled", "OT Cancelada", {
        approval_status: "Approved",
        approved_at: APPROVED_AT,
        risk_status: "Approved",
        override: 6,
      }),
    ],
  };
});

vi.mock("@/hooks/useEmsData", () => ({
  useWorkOrders: () => ({ data: workOrders, isLoading: false }),
}));

vi.mock("@/hooks/useCategoryStaff", () => ({
  useCategoryStaff: () => ({ partnerOptions: [], managerOptions: [] }),
}));

import WorkOrders from "@/pages/WorkOrders";

function renderPage(url = "/work-orders") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <WorkOrders />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ALL_NAMES = workOrders.map((w) => w.engagement.engagement_name);
const visibleNames = () => ALL_NAMES.filter((n) => screen.queryByText(n) !== null);

const rowOf = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
const cardOf = (name: string) => screen.getByText(name).closest(".cursor-pointer") as HTMLElement;

/** Etiqueta del chip «Estado» (aprobación derivada) dentro de una fila o card. */
const chipLabel = (scope: HTMLElement) => within(scope).getByTestId("wo-approval-chip");
const partnerTrack = (scope: HTMLElement) => within(scope).queryByTestId("wo-track-partner");
const riskTrack = (scope: HTMLElement) => within(scope).queryByTestId("wo-track-risk");

const statusSelect = () => screen.getByRole("combobox", { name: "workOrders.statusColumn" });

async function pickStatus(user: ReturnType<typeof userEvent.setup>, optionKey: string) {
  await user.click(statusSelect());
  await user.click(await screen.findByRole("option", { name: optionKey }));
}

describe("WorkOrders — estado real de las dos revisiones en escritorio (BUG 1112-229)", () => {
  it("Socio aprobado + Riesgos rechazado se ve Rechazado, con el desglose de ambas revisiones", () => {
    renderPage();
    const row = rowOf("OT Rechazada por Riesgos");

    expect(chipLabel(row)).toHaveTextContent("workOrders.listStatus.rejected");
    expect(chipLabel(row)).not.toHaveTextContent("workOrders.status.pending");
    expect(row.querySelector(".rounded-full.bg-destructive")).toBeTruthy();

    expect(partnerTrack(row)).toHaveTextContent("workOrders.partnerActionsLabel");
    expect(partnerTrack(row)).toHaveTextContent("workOrders.trackApproved");
    expect(riskTrack(row)).toHaveTextContent("workOrders.riskActionsLabel");
    expect(riskTrack(row)).toHaveTextContent("workOrders.trackRejected");
  });

  it("el doble rechazo muestra ambas revisiones rechazadas", () => {
    renderPage();
    const row = rowOf("OT Rechazo Doble");
    expect(chipLabel(row)).toHaveTextContent("workOrders.listStatus.rejected");
    expect(partnerTrack(row)).toHaveTextContent("workOrders.trackRejected");
    expect(riskTrack(row)).toHaveTextContent("workOrders.trackRejected");
  });

  it.each([
    ["OT Pendiente Ambos", "pendingBoth", "trackPending", "trackPending"],
    ["OT Pendiente Riesgos", "pendingRisk", "trackApproved", "trackPending"],
    ["OT Pendiente Socio", "pendingPartner", "trackPending", "trackApproved"],
    ["OT Emergencia", "approved", "trackApproved", "trackEmergency"],
    ["OT Aprobada", "approved", "trackApproved", "trackApproved"],
  ])("%s → Estado %s, Socio %s, Riesgos %s", (name, listKey, partnerKey, riskKey) => {
    renderPage();
    const row = rowOf(name);
    expect(chipLabel(row)).toHaveTextContent(`workOrders.listStatus.${listKey}`);
    expect(partnerTrack(row)).toHaveTextContent(`workOrders.${partnerKey}`);
    expect(riskTrack(row)).toHaveTextContent(`workOrders.${riskKey}`);
  });

  it("la OT administrativa no muestra la revisión de Riesgos", () => {
    renderPage();
    const row = rowOf("OT Administrativa Pendiente");
    expect(chipLabel(row)).toHaveTextContent("workOrders.listStatus.pendingPartner");
    expect(partnerTrack(row)).toHaveTextContent("workOrders.trackPending");
    expect(riskTrack(row)).toBeNull();
  });

  it("un borrador sin decisiones solo muestra el chip, sin desglose", () => {
    renderPage();
    const row = rowOf("OT Borrador");
    expect(chipLabel(row)).toHaveTextContent("workOrders.listStatus.draft");
    expect(partnerTrack(row)).toBeNull();
    expect(riskTrack(row)).toBeNull();
  });

  it("la OT de encargo cancelado conserva la aprobación en el chip y el chip del encargo aparte", () => {
    renderPage();
    const row = rowOf("OT Cancelada");
    expect(chipLabel(row)).toHaveTextContent("workOrders.listStatus.approved");
    expect(within(row).getByText("workOrders.engagementChip")).toBeInTheDocument();
  });

  it("el chip ya no usa el tooltip genérico de approval_status", () => {
    renderPage();
    expect(screen.queryByText(/workOrders\.statusTooltip\./)).toBeNull();
    expect(chipLabel(rowOf("OT Aprobada")).className).not.toContain("cursor-help");
  });
});

describe("WorkOrders — filtros coherentes con el chip (BUG 1112-229)", () => {
  it("«Rechazado» lista el rechazo del Socio, el de Riesgos y el doble, y su chip dice Rechazado", async () => {
    const user = userEvent.setup();
    renderPage();
    await pickStatus(user, "workOrders.listStatus.rejected");
    expect(visibleNames()).toEqual(["OT Rechazada", "OT Rechazada por Riesgos", "OT Rechazo Doble"]);
    for (const name of visibleNames()) {
      expect(chipLabel(rowOf(name))).toHaveTextContent("workOrders.listStatus.rejected");
    }
  });

  it.each([
    ["workOrders.listStatus.pendingPartner", ["OT Pendiente Socio", "OT Administrativa Pendiente"]],
    ["workOrders.listStatus.pendingRisk", ["OT Pendiente Riesgos"]],
    ["workOrders.listStatus.pendingBoth", ["OT Pendiente Ambos"]],
    ["workOrders.listStatus.approved", ["OT Emergencia", "OT Aprobada"]],
  ])("%s no incluye rechazos", async (optionKey, expected) => {
    const user = userEvent.setup();
    renderPage();
    await pickStatus(user, optionKey);
    expect(visibleNames()).toEqual(expected);
  });

  it("el alias del tablero ?status=Pending_Approval conserva su conjunto crudo, pero la rechazada por Riesgos se ve Rechazado", () => {
    renderPage("/work-orders?status=Pending_Approval");
    expect(visibleNames()).toEqual([
      "OT Pendiente Ambos",
      "OT Pendiente Riesgos",
      "OT Pendiente Socio",
      "OT Administrativa Pendiente",
      "OT Rechazada por Riesgos",
    ]);
    expect(chipLabel(rowOf("OT Rechazada por Riesgos"))).toHaveTextContent("workOrders.listStatus.rejected");
  });
});

describe("WorkOrders — estado real en las cards móviles (BUG 1112-229)", () => {
  it("la card muestra el estado y el desglose sin expandir «Mostrar más»", () => {
    setViewport(true);
    renderPage();
    expect(screen.queryByRole("table")).toBeNull();

    const card = cardOf("OT Rechazada por Riesgos");
    expect(chipLabel(card)).toHaveTextContent("workOrders.listStatus.rejected");
    expect(partnerTrack(card)).toHaveTextContent("workOrders.trackApproved");
    expect(riskTrack(card)).toHaveTextContent("workOrders.trackRejected");
    // El punto junto al nombre también usa la aprobación derivada.
    expect(card.querySelector(".h-2\\.5.rounded-full.bg-destructive")).toBeTruthy();
    // No hizo falta abrir el colapsable.
    expect(within(card).getByText("common.showMore")).toBeInTheDocument();
  });

  it("la card administrativa no muestra Riesgos", () => {
    setViewport(true);
    renderPage();
    expect(riskTrack(cardOf("OT Administrativa Pendiente"))).toBeNull();
  });
});
