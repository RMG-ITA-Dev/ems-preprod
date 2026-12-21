import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MobileBottomNav } from "../MobileBottomNav";
import { MobileMoreDrawer } from "../MobileMoreDrawer";

// bugs/EMS/horas/senior_partner (plan_v2, Enmienda 1, CA-04, CA-07): la navegacion movil sigue el mismo contrato que la de escritorio. La barra inferior
// decide por permiso: el Senior Partner conserva time_entry.read y timesheet.read, asi que ve Hoja de Tiempo y Cronometro como el admin (no puede enviar:
// eso lo bloquea el servidor). Aprobaciones se abre desde el cajon "Mas" y exige timesheet_approval.read, que conserva (alcance firm).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u-1", email: "sp@ruizmier.com", user_metadata: {} }, signOut: vi.fn() }),
}));

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ data: null }),
}));

vi.mock("@/hooks/useFundRequests", () => ({
  useManagesAnyOt: () => ({ data: false }),
}));

vi.mock("@/hooks/useProfilePhoto", () => ({
  useProfilePhoto: () => null,
}));

vi.mock("@/components/theme/ThemeToggle", () => ({
  ThemeToggle: () => null,
}));

const SENIOR_PARTNER_PERMISSIONS = new Set(["time_entry.read", "timesheet.read", "timer.use", "timesheet_approval.read", "timesheet.self_approve", "timesheet.export", "dashboard.hours_tracking.read"]);
const APPROVALS_ONLY_PERMISSIONS = new Set(["timesheet_approval.read"]);
const PARTNER_PERMISSIONS = new Set(["time_entry.read", "timesheet.read", "timesheet_approval.read", "timesheet.create", "timer.use"]);

const authState: { can: (key: string) => boolean; roleKey: string } = {
  can: () => false,
  roleKey: "senior_partner",
};
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => authState,
}));

function renderNav() {
  return render(
    <MemoryRouter>
      <MobileBottomNav onMoreClick={() => {}} />
    </MemoryRouter>,
  );
}

function renderDrawer() {
  return render(
    <MemoryRouter>
      <MobileMoreDrawer open onOpenChange={() => {}} />
    </MemoryRouter>,
  );
}

describe("MobileBottomNav — Senior Partner con acceso a Hoja y Cronómetro (CA-04)", () => {
  it("la barra inferior del Senior Partner ofrece Hoja de Tiempo y Cronómetro", () => {
    Object.assign(authState, { can: (k: string) => SENIOR_PARTNER_PERMISSIONS.has(k), roleKey: "senior_partner" });
    renderNav();
    expect(screen.getByText("nav.timeSheet")).toBeInTheDocument();
    expect(screen.getByText("nav.tracker")).toBeInTheDocument();
    expect(screen.getByText("nav.dashboard")).toBeInTheDocument();
  });

  it("control: sin permisos de lectura de horas la barra no ofrece Hoja ni Cronómetro (el acceso sigue siendo por permiso)", () => {
    Object.assign(authState, { can: (k: string) => APPROVALS_ONLY_PERMISSIONS.has(k), roleKey: "hr_analyst" });
    renderNav();
    expect(screen.queryByText("nav.timeSheet")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.tracker")).not.toBeInTheDocument();
  });

  it("control: la barra inferior del partner conserva Hoja de Tiempo y Cronómetro", () => {
    Object.assign(authState, { can: (k: string) => PARTNER_PERMISSIONS.has(k), roleKey: "partner" });
    renderNav();
    expect(screen.getByText("nav.timeSheet")).toBeInTheDocument();
    expect(screen.getByText("nav.tracker")).toBeInTheDocument();
  });
});

describe("MobileMoreDrawer — Aprobaciones se conserva (CA-07)", () => {
  it("el cajón «Más» del Senior Partner ofrece Aprobaciones y Mis asignaciones", () => {
    Object.assign(authState, { can: (k: string) => SENIOR_PARTNER_PERMISSIONS.has(k), roleKey: "senior_partner" });
    renderDrawer();
    expect(screen.getByText("nav.timesheetApprovals")).toBeInTheDocument();
    expect(screen.getByText("nav.myAssignments")).toBeInTheDocument();
  });
});
