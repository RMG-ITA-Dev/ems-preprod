import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

// 1125-242: el tab activo y los tabs permitidos varían por caso (pestaña Seguimiento de horas).
let mockActiveTab = "cartera";
let mockAllowedTabs = ["cartera", "encargo", "personal", "socio", "seguimiento"];

vi.mock("@/contexts/DashboardContext", () => ({
  DashboardProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useDashboard: () => ({
    activeTab: mockActiveTab,
    setActiveTab: vi.fn(),
    period: { startDate: new Date(), endDate: new Date() },
    periodType: "tax_bolivia",
    selectedYear: 2026,
    selectedQuarter: "ytd",
    setYear: vi.fn(),
    setQuarter: vi.fn(),
    setCustomRange: vi.fn(),
    startDateStr: "2025-10-01",
    endDateStr: "2026-09-30",
    selectedEngagementId: null,
    setSelectedEngagementId: vi.fn(),
    // dash_socio: filtros exclusivos de la pestaña Socio (Cliente/Sector). El filtro de
    // Gerente se retiró de la UI (review.md iteración 1, NH-01).
    selectedClientId: null,
    setSelectedClientId: vi.fn(),
    selectedIndustryId: null,
    setSelectedIndustryId: vi.fn(),
    selectedSocietyId: null,
    setSelectedSocietyId: vi.fn(),
    // dash_cartera: filtro Cliente exclusivo de Cartera, estado propio (no el de Socio).
    selectedCarteraClientId: null,
    setSelectedCarteraClientId: vi.fn(),
    // dash_cartera (2026-09-19): filtro de Práctica, solo admin/senior_partner.
    selectedCarteraPracticaId: null,
    setSelectedCarteraPracticaId: vi.fn(),
    // 1125-242: filtro de Sociedad de Seguimiento de horas (undefined = la del usuario).
    selectedTrackingSocietyId: undefined,
    setSelectedTrackingSocietyId: vi.fn(),
  }),
}));

// dash_socio: 'practica' se oculta (2026-09-16, decisión del operador) -- ya no aparece en
// allowedTabs; 'socio' toma su lugar visualmente (re-etiquetada "Práctica" en Index.tsx).
vi.mock("@/hooks/useDashboardAccess", () => ({
  useDashboardAccess: () => ({
    allowedTabs: mockAllowedTabs,
    defaultTab: "cartera",
    isPartner: true,
    isManager: false,
    isLoading: false,
  }),
}));

vi.mock("@/components/dashboard/PeriodSelector", () => ({
  PeriodSelector: () => <div data-testid="period-selector" />,
}));
vi.mock("@/components/dashboard/tabs/PracticaTab", () => ({
  PracticaTab: () => <div data-testid="practica-tab" />,
}));
vi.mock("@/components/dashboard/tabs/CarteraTab", () => ({
  CarteraTab: () => <div data-testid="cartera-tab" />,
  CarteraFilters: () => null,
}));
vi.mock("@/components/dashboard/tabs/EncargoTab", () => ({
  EncargoTab: () => <div data-testid="encargo-tab" />,
}));
vi.mock("@/components/dashboard/tabs/PersonalTab", () => ({
  PersonalTab: () => <div data-testid="personal-tab" />,
}));
vi.mock("@/components/dashboard/tabs/PartnerTab", () => ({
  PartnerTab: () => <div data-testid="partner-tab" />,
  PartnerFilters: () => null,
}));
vi.mock("@/components/dashboard/tabs/HoursTrackingTab", () => ({
  HoursTrackingTab: () => <div data-testid="hours-tracking-tab" />,
  HoursTrackingFilters: () => <div data-testid="hours-tracking-filters" />,
}));
vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import Index from "../Index";

function createWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("Dashboard tab active-state readability", () => {
  beforeEach(() => {
    mockActiveTab = "cartera";
    mockAllowedTabs = ["cartera", "encargo", "personal", "socio", "seguimiento"];
  });

  it("active tab element contains bg-primary class token", async () => {
    // review.md iteración 1, NH-02: Index.tsx carga cada tab con React.lazy/Suspense --
    // sin envolver el render en act(), la resolución de la promesa del lazy import cae
    // fuera de act y React lo reporta como warning (no afectaba el resultado del test,
    // solo ensuciaba la consola).
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    const activeTrigger = document.querySelector('[data-state="active"]');
    expect(activeTrigger).toBeTruthy();
    expect(activeTrigger!.className).toContain("data-[state=active]:bg-primary");
  });

  it("active tab element contains text-primary-foreground class token", async () => {
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    const activeTrigger = document.querySelector('[data-state="active"]');
    expect(activeTrigger).toBeTruthy();
    expect(activeTrigger!.className).toContain("data-[state=active]:text-primary-foreground");
  });

  it("active tab does NOT contain low-contrast bg-card override", async () => {
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    const activeTrigger = document.querySelector('[data-state="active"]');
    expect(activeTrigger).toBeTruthy();
    expect(activeTrigger!.className).not.toContain("data-[state=active]:bg-card");
  });

  // dash_socio: 'practica' oculto (2026-09-16). 1125-242: para un usuario con
  // dashboard.hours_tracking.read allowedTabs trae 5 pestañas
  // (cartera/encargo/personal/socio/seguimiento, mock de useDashboardAccess arriba).
  it("renders all five tab triggers for a user with the hours-tracking permission", async () => {
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    const triggers = document.querySelectorAll('[role="tab"]');
    expect(triggers.length).toBe(5);
    expect(screen.getByText("dashboard.tabs.seguimiento")).toBeTruthy();
  });

  it("hides the seguimiento trigger without the permission (four tabs)", async () => {
    mockAllowedTabs = ["cartera", "encargo", "personal", "socio"];
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    expect(document.querySelectorAll('[role="tab"]').length).toBe(4);
    expect(screen.queryByText("dashboard.tabs.seguimiento")).toBeNull();
  });

  it("keeps the period selector and mounts the sociedad filter on the seguimiento tab", async () => {
    mockActiveTab = "seguimiento";
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    expect(screen.getByTestId("period-selector")).toBeTruthy();
    // Los dos componentes se cargan con React.lazy: se espera a que resuelvan.
    // El filtro se carga con React.lazy: se espera a que resuelva.
    expect(await screen.findByTestId("hours-tracking-filters")).toBeTruthy();
    // El panel de la pestaña seguimiento es el activo (el contenido lazy de las pestañas no
    // resuelve bajo este arnés, igual que el de las demás pestañas: no se afirma su render aquí;
    // HoursTrackingTab.test.tsx cubre su contenido).
    const panel = document.querySelector('[role="tabpanel"][id$="-content-seguimiento"]');
    expect(panel?.getAttribute("data-state")).toBe("active");
  });

  it("does not mount the sociedad filter on other tabs", async () => {
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    expect(screen.queryByTestId("hours-tracking-filters")).toBeNull();
  });

  it("inactive tabs do not have data-state=active", async () => {
    await act(async () => {
      render(<Index />, { wrapper: createWrapper() });
    });
    const triggers = document.querySelectorAll('[role="tab"]');
    const inactiveTriggers = Array.from(triggers).filter(
      (el) => el.getAttribute("data-state") !== "active"
    );
    expect(inactiveTriggers.length).toBe(4);
  });
});

// 261215-horas_usadas (D30, CA-04..06): el Dashboard abre en el FY vigente de La Paz, con el
// acumulado hasta el domingo de la semana actual. El contexto de arriba está mockeado, así que
// el proveedor REAL se carga con importActual.
describe("Dashboard initial period (FY vigente)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function openAt(iso: string) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
    const actual = await vi.importActual<typeof import("@/contexts/DashboardContext")>("@/contexts/DashboardContext");
    let ctx!: ReturnType<typeof actual.useDashboard>;
    function Probe() {
      ctx = actual.useDashboard();
      return null;
    }
    render(
      <actual.DashboardProvider>
        <Probe />
      </actual.DashboardProvider>,
    );
    return () => ctx;
  }

  it("15/12/2026: FY 2027, 01/10/2026 -> domingo 20/12/2026 (no el año calendario ni la fecha de hoy)", async () => {
    const ctx = (await openAt("2026-12-15T16:00:00Z"))();
    expect(ctx.selectedYear).toBe(2027);
    expect(ctx.selectedQuarter).toBe("ytd");
    expect(ctx.startDateStr).toBe("2026-10-01");
    expect(ctx.endDateStr).toBe("2026-12-20");
  });

  it("el FY 2026 sigue terminando el 30/09/2026 al elegirlo", async () => {
    const get = await openAt("2026-12-15T16:00:00Z");
    act(() => get().setYear(2026));
    expect(get().endDateStr).toBe("2026-09-30");
  });

  it("usa la fecha de La Paz: lunes 21/12 a las 02:00Z todavía es domingo 20/12 allá (FY 2027, cierre 20/12)", async () => {
    const ctx = (await openAt("2026-12-21T02:00:00Z"))();
    expect(ctx.endDateStr).toBe("2026-12-20");
  });
});
