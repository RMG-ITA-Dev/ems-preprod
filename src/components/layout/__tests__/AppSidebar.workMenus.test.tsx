import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "../AppSidebar";

// Supervisor de Riesgos: sin "Matriz de Trabajo" ni "Órdenes de Trabajo" en el menú (siempre vacías).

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
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ signOut: vi.fn() }),
}));

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ data: { staff_id: "staff-1" } }),
}));

vi.mock("@/hooks/useFundRequests", () => ({
  useManagesAnyOt: () => ({ data: false }),
}));

// Rol mutable por test — mismo patrón que AppSidebar.schedulerFlag.test.tsx: `can` en
// false para probar que "Mis asignaciones" no depende de NINGÚN permiso.
const authState: { can: () => boolean; roleKey: string } = { can: () => false, roleKey: "assistant" };
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => authState,
}));

function renderSidebar() {
  return render(
    <MemoryRouter>
      <SidebarProvider>
        <AppSidebar />
      </SidebarProvider>
    </MemoryRouter>,
  );
}

describe("AppSidebar — Matriz y Órdenes de Trabajo", () => {
  it("se ocultan al Supervisor de Riesgos aunque tenga los permisos de lectura", () => {
    Object.assign(authState, { can: () => true, roleKey: "risk_supervisor" });
    renderSidebar();
    expect(screen.queryByText("nav.workMatrix")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.workOrders")).not.toBeInTheDocument();
    // Riesgos sí queda: es su pantalla.
    expect(screen.getByText("nav.risks")).toBeInTheDocument();
  });

  it("siguen apareciendo para el admin y para el Socio de Riesgos", () => {
    for (const roleKey of ["admin", "risk_partner"]) {
      Object.assign(authState, { can: () => true, roleKey });
      const { unmount } = renderSidebar();
      expect(screen.getByText("nav.workMatrix")).toBeInTheDocument();
      expect(screen.getByText("nav.workOrders")).toBeInTheDocument();
      unmount();
    }
  });
});
