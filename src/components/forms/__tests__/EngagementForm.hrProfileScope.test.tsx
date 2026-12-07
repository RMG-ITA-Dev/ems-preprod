import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@/test/utils";
import userEvent from "@testing-library/user-event";

/**
 * 1116-238 — en el ALTA administrativa (Administrativa/Capacitación), Talento Humano (hr_manager y
 * hr_analyst, igual) elige sociedad (vía cliente interno), práctica y oficina, como admin pero solo en
 * lo administrativo. Práctica y oficina se precargan de la ficha y son editables; la sociedad la
 * deriva el cliente interno; una recarga de la ficha no pisa lo elegido; la ficha completa se sigue
 * exigiendo. Espejo del trigger enforce_engagement_profile_scope (exención hr_* AND funcion IN (0, 2)).
 */

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }),
}));

const stableEmpty: never[] = [];
const societies = [
  { society_id: "soc-pel", name: "Ruizmier Pelaez S.R.L.", is_active: true, created_at: "" },
  { society_id: "soc-jau", name: "Ruizmier Jauregui S.R.L.", is_active: true, created_at: "" },
];
const services = [
  { practica_id: "svc-audit", name: "Auditoría", code: 1, allows_rates_activities: true, is_active: true, created_at: "" },
  { practica_id: "svc-tax", name: "Tax", code: 3, allows_rates_activities: true, is_active: true, created_at: "" },
];
vi.mock("@/hooks/useEmsData", () => ({
  useClientDirectory: () => ({ data: stableEmpty }),
  useServices: () => ({ data: services, isLoading: false, isFetching: false }),
  useTaxonomies: () => ({ data: stableEmpty }),
  useSocieties: () => ({ data: societies, isLoading: false, isFetching: false }),
  useEngagementAssignments: () => ({ data: stableEmpty, isLoading: false, isError: false }),
  useEngagementAggregatedRequirements: () => ({ data: stableEmpty }),
  useActiveStaffWithSkills: () => ({ data: stableEmpty }),
  useCategories: () => ({ data: stableEmpty }),
}));

const internalClients = [
  { client_id: "client-pel", client_legal_name: "Ruizmier Pelaez S.R.L.", unique_tax_id: "1006979026", is_active: true },
  { client_id: "client-jau", client_legal_name: "Ruizmier Jauregui S.R.L.", unique_tax_id: "184046021", is_active: true },
];
vi.mock("@/hooks/useAdministrativeEngagements", () => ({
  useAdministrativeInternalClients: () => ({ data: internalClients }),
}));

vi.mock("@/hooks/useCategoryStaff", () => ({
  useCategoryStaff: () => ({ partnerOptions: [], managerOptions: [], partners: [], managers: [] }),
}));

vi.mock("@/hooks/mutations", () => ({
  useCreateEngagement: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateEngagement: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteEngagement: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSaveEngagementAssignments: () => ({ saveAssignments: vi.fn(), isSaving: false }),
}));

vi.mock("@/components/engagements/StaffAssignmentsCard", () => ({
  StaffAssignmentsCard: () => null,
}));

// ── Rol (mutable) ─────────────────────────────────────────────────────────────────────────────
let mockRoleKey = "hr_manager";
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({
    scope: () => "firm",
    can: () => true,
    roleKey: mockRoleKey,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

// ── Ficha (mutable; `mockStaffFetching` simula la recarga en segundo plano) ───────────────────
type MockStaff = { staff_id: string; society_id: string | null; practica_id: string | null; city: string | null };
const hrStaff: MockStaff = { staff_id: "staff-hr", society_id: "soc-pel", practica_id: "svc-tax", city: "Santa Cruz" };
let mockStaff: MockStaff | null = hrStaff;
let mockStaffFetching = false;
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: mockStaff, isLoading: false, isFetching: mockStaffFetching, isError: false }),
}));

vi.mock("@/lib/fiscalCalculations", () => ({
  getUpcomingClosingDates: () => [
    { value: "2027-09-30", key: "September 30", year: 2027, date: new Date(2027, 8, 30) },
  ],
  getFiscalYearForDate: () => 2027,
}));

vi.mock("@/hooks/useEngagementTeamCandidates", () => ({
  useEngagementTeamCandidates: () => ({
    partnerDirectorOptions: [],
    managerRoleOptions: [],
    encargadoOptions: [],
    specialistItOptions: [],
    specialistTaxOptions: [],
    hasPartnerDirectorCandidates: true,
    hasManagerCandidates: true,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/useHoursApproverCandidates", () => ({
  useHoursApproverCandidates: () => ({ candidates: [], isLoading: false, isFetching: false, isError: false }),
}));

import { EngagementForm } from "@/components/forms/EngagementForm";

if (typeof (globalThis as any).ResizeObserver === "undefined") {
  (globalThis as any).ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof (globalThis as any).PointerEvent === "undefined") {
  (globalThis as any).PointerEvent = MouseEvent;
}
if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const clientTrigger = () =>
  screen.getByText("engagement.client").closest("div")!.querySelector('button[role="combobox"]') as HTMLElement;
const society = () => screen.getByLabelText(/engagement\.society/);
const practica = () => screen.getByLabelText(/engagement\.practica/);
const oficina = () => screen.getByLabelText(/engagement\.oficina/);

describe.each(["hr_manager", "hr_analyst"])("1116-238 — %s en el alta administrativa", (roleKey) => {
  beforeEach(() => {
    mockRoleKey = roleKey;
    mockStaff = hrStaff;
    mockStaffFetching = false;
  });

  it("práctica y oficina se precargan de la ficha, quedan editables y sin la pista de 'según tu ficha'", async () => {
    render(<EngagementForm administrativeMode />);

    await waitFor(() => expect(practica()).toHaveTextContent("Tax"));
    expect(oficina()).toHaveTextContent("engagement.oficina_santaCruz");
    expect(practica()).not.toBeDisabled();
    expect(oficina()).not.toBeDisabled();
    expect(screen.queryByText("engagement.profileScopeHint")).toBeNull();
    // La sociedad no se elige directo: la deriva el cliente interno (igual que para admin).
    expect(society()).toBeDisabled();
    expect(screen.getByText("engagement.societyFromInternalClientHint")).toBeInTheDocument();
  });

  // Ajuste administrativas (2026-12-07): el alta ofrece solo Ruizmier Pelaez (solo front), preseleccionado
  // y bloqueado, aunque TH pueda elegir sociedad en la base (1116-238).
  it("ofrece solo Ruizmier Pelaez, preseleccionado y bloqueado, y deriva esa sociedad", async () => {
    render(<EngagementForm administrativeMode />);

    await waitFor(() => expect(clientTrigger()).toHaveTextContent(/^Ruizmier Pelaez S\.R\.L\./));
    expect(clientTrigger()).toBeDisabled();
    await waitFor(() => expect(society()).toHaveTextContent("Ruizmier Pelaez S.R.L."));
  });

  it("una recarga de la ficha no pisa práctica, oficina ni la sociedad derivada del cliente", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<EngagementForm administrativeMode />);
    await waitFor(() => expect(practica()).toHaveTextContent("Tax"));

    await waitFor(() => expect(society()).toHaveTextContent("Ruizmier Pelaez S.R.L."));

    await user.click(practica());
    await user.click(await screen.findByRole("option", { name: "Auditoría" }));
    await user.click(oficina());
    await user.click(await screen.findByRole("option", { name: "engagement.oficina_ambos" }));
    expect(practica()).toHaveTextContent("Auditoría");
    expect(oficina()).toHaveTextContent("engagement.oficina_ambos");

    // Recarga en segundo plano de la ficha (p. ej. tras invalidar current_staff): true -> false.
    mockStaffFetching = true;
    rerender(<EngagementForm administrativeMode />);
    mockStaffFetching = false;
    rerender(<EngagementForm administrativeMode />);

    await waitFor(() => expect(practica()).toHaveTextContent("Auditoría"));
    expect(oficina()).toHaveTextContent("engagement.oficina_ambos");
    expect(society()).toHaveTextContent("Ruizmier Pelaez S.R.L.");
  });

  // Ajuste administrativas (2026-12-07): sin Servicio, el archivo se llama "Adjunto" y Talento Humano no ve
  // "Requiere OT" (sí la aprobación de horas).
  it("sin Servicio, 'Adjunto' en lugar de contrato y sin el switch de Requiere OT", async () => {
    render(<EngagementForm administrativeMode />);

    await waitFor(() => expect(screen.getByText("engagement.attachment")).toBeInTheDocument());
    expect(screen.queryByTestId("taxonomy-combobox-trigger")).not.toBeInTheDocument();
    expect(screen.getByText("engagement.uploadAttachment")).toBeInTheDocument();
    expect(screen.queryByText("engagement.contractScanned")).toBeNull();
    expect(screen.queryByText("engagement.workOrderRequired")).toBeNull();
    expect(screen.getByText("engagement.approvalRequired")).toBeInTheDocument();
  });

  it("la ficha completa se sigue exigiendo: sin ciudad, aviso y Crear deshabilitado", async () => {
    mockStaff = { ...hrStaff, city: null };
    render(<EngagementForm administrativeMode />);

    await waitFor(() => {
      expect(screen.getByText(/messages\.profileIncompleteForEngagement/)).toBeInTheDocument();
    });
    expect(screen.getByText("engagement.createEngagement").closest("button")).toBeDisabled();
  });
});
