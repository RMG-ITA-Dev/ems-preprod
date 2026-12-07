import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@/test/utils";
import userEvent from "@testing-library/user-event";

/**
 * 1110-220 (review de Codex) — en el ALTA de un administrativo, el cliente interno (desde 2026-12-07 siempre Ruizmier
 * Pelaez) deriva la sociedad, y admin elige al Aprobador de horas. Si después cambia al cliente interno de la otra sociedad, un Aprobador con alcance por sociedad
 * (Contabilidad) deja de valer y el trigger lo rechazaría al guardar: se limpian rol y persona. Desde 2026-11-16 el resto de
 * roles (Gerente, Director, Talento Humano, Riesgos…) aprueba encargos de cualquier sociedad y se conserva.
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
vi.mock("@/hooks/useEmsData", () => ({
  useClientDirectory: () => ({ data: stableEmpty }),
  useServices: () => ({ data: stableEmpty }),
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

vi.mock("@/hooks/useUserRole", () => ({
  useUserRole: () => ({ isAdmin: true, isLoading: false }),
}));

vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({
    scope: () => "firm",
    can: () => true,
    roleKey: "admin",
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: "staff-admin" }, isLoading: false }),
}));

vi.mock("@/lib/fiscalCalculations", () => ({
  getUpcomingClosingDates: () => [
    { value: "2027-09-30", key: "September 30", year: 2027, date: new Date(2027, 8, 30) },
  ],
  getFiscalYearForDate: () => 2027,
}));

// Equipo (0722-162): sin este mock el hook real golpea Supabase y bloquea los selectores con "no se pudieron cargar".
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
  useHoursApproverCandidates: () => ({
    candidates: [
      { staff_id: "m-pel", display_name: "Ana Pelaez", role_key: "accounting_manager", society_id: "soc-pel" },
      { staff_id: "m-jau", display_name: "Juan Jauregui", role_key: "accounting_manager", society_id: "soc-jau" },
      { staff_id: "d-pel", display_name: "Diego Director", role_key: "director", society_id: "soc-pel" },
    ],
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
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
const roleTrigger = () => document.getElementById("hours-approver-role") as HTMLElement;

// Ajuste administrativas (2026-12-07): el alta administrativa ofrece solo Ruizmier Pelaez, así que la sociedad ya no
// cambia por cliente (los casos "cambia al cliente de Jauregui" dejaron de ser alcanzables). Queda cubierto qué
// Aprobadores se ofrecen con la sociedad fija en Pelaez.
describe("Alta administrativa: cliente fijo en Pelaez y el Aprobador", () => {
  it("Contabilidad solo ofrece la persona de Pelaez", async () => {
    const user = userEvent.setup();
    render(<EngagementForm administrativeMode />);

    await waitFor(() => expect(clientTrigger()).toHaveTextContent(/^Ruizmier Pelaez S\.R\.L\./));
    expect(clientTrigger()).toBeDisabled();

    await waitFor(() => expect(roleTrigger()).not.toBeDisabled());
    await user.click(roleTrigger());
    await user.click(await screen.findByRole("option", { name: "authz.role.accounting_manager" }));
    await user.click(screen.getByText("engagement.selectHoursApprover"));
    expect(await screen.findByText("Ana Pelaez")).toBeInTheDocument();
    expect(screen.queryByText("Juan Jauregui")).not.toBeInTheDocument();
  });

  it("admin ve el switch de Requiere OT con la ayuda de administrativos", () => {
    render(<EngagementForm administrativeMode />);
    expect(screen.getByText("engagement.workOrderRequired")).toBeInTheDocument();
    expect(screen.getByText("engagement.workOrderRequiredAdministrativeHelp")).toBeInTheDocument();
  });

  it("un Director de Pelaez se puede elegir como Aprobador", async () => {
    const user = userEvent.setup();
    render(<EngagementForm administrativeMode />);

    await waitFor(() => expect(roleTrigger()).not.toBeDisabled());
    await user.click(roleTrigger());
    await user.click(await screen.findByRole("option", { name: "authz.role.director" }));
    await user.click(screen.getByText("engagement.selectHoursApprover"));
    await user.click(await screen.findByText("Diego Director"));
    expect(screen.getByText("Diego Director")).toBeInTheDocument();
  });
});
