import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "../AppSidebar";

// bugs/EMS/horas/senior_partner (plan_v2, Enmienda 1): el Senior Partner muestra el sistema desde su cuenta, asi que entra a Hoja de Tiempo
// y Cronometro como el admin. La migracion 20261221120000 le revoca UN solo permiso, timesheet.create (el que lo haria obligado), y conserva
// time_entry.read y timesheet.read; la barra lateral decide por permiso, no por nombre de rol. Lo que no puede es ENVIAR (lo bloquea el servidor
// y el boton se oculta en TimeSheet.tsx). Control: sin esos permisos de lectura (otro rol), no aparecen.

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

// Permisos de horas tal como los deja la migración para cada rol (las demás claves no intervienen en estos ítems).
const SENIOR_PARTNER_PERMISSIONS = new Set([
  "time_entry.read",
  "timesheet.read",
  "timer.use",
  "timesheet_approval.read",
  "timesheet.self_approve",
  "timesheet.export",
  "dashboard.hours_tracking.read",
]);
// Un rol sin lectura de horas (p. ej. Contabilidad): solo Aprobaciones, para probar que el acceso sigue siendo por permiso.
const APPROVALS_ONLY_PERMISSIONS = new Set(["timesheet_approval.read"]);
const PARTNER_PERMISSIONS = new Set([
  "time_entry.read",
  "timesheet.read",
  "timesheet_approval.read",
  "timesheet.create",
  "timer.use",
]);

const authState: { can: (key: string) => boolean; roleKey: string } = {
  can: () => false,
  roleKey: "senior_partner",
};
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

describe("AppSidebar — Senior Partner con acceso a Hoja y Cronómetro (Enmienda 1)", () => {
  it("el Senior Partner ve Hoja de Tiempo, Cronómetro, Aprobaciones y Mis asignaciones", () => {
    Object.assign(authState, { can: (k: string) => SENIOR_PARTNER_PERMISSIONS.has(k), roleKey: "senior_partner" });
    renderSidebar();
    expect(screen.getByText("nav.timeSheet")).toBeInTheDocument();
    expect(screen.getByText("nav.tracker")).toBeInTheDocument();
    expect(screen.getByText("nav.timesheetApprovals")).toBeInTheDocument();
    expect(screen.getByText("nav.myAssignments")).toBeInTheDocument();
  });

  it("control: el partner ve los mismos cuatro", () => {
    Object.assign(authState, { can: (k: string) => PARTNER_PERMISSIONS.has(k), roleKey: "partner" });
    renderSidebar();
    expect(screen.getByText("nav.timeSheet")).toBeInTheDocument();
    expect(screen.getByText("nav.tracker")).toBeInTheDocument();
    expect(screen.getByText("nav.timesheetApprovals")).toBeInTheDocument();
    expect(screen.getByText("nav.myAssignments")).toBeInTheDocument();
  });

  it("control: sin permisos de lectura de horas la Hoja y el Cronómetro no aparecen (el acceso sigue siendo por permiso)", () => {
    Object.assign(authState, { can: (k: string) => APPROVALS_ONLY_PERMISSIONS.has(k), roleKey: "hr_analyst" });
    renderSidebar();
    expect(screen.queryByText("nav.timeSheet")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.tracker")).not.toBeInTheDocument();
    expect(screen.getByText("nav.timesheetApprovals")).toBeInTheDocument();
  });
});
