import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@/test/utils";

/**
 * BUG 0828-185 (plan_v2 §c.3) — modo de solo lectura híbrido.
 *
 * `/engagements/:id` se gatea por `engagement.read`, no por `engagement.update` — un caller que
 * ve el encargo (p.ej. por own_society/own_management del nuevo `usePortfolioEngagements()`) pero
 * no puede editarlo veía, antes de este fix, todos los campos igual de interactivos, con la única
 * pista de que algo era distinto siendo la ausencia del botón Guardar. `readOnly` (derivado de
 * `isEdit && !can("engagement.update")`, EngagementForm.tsx) agrega un aviso explícito y
 * deshabilita los campos del encargo y del bloque Equipo — sin tocar Cancelar, la descarga
 * autorizada del contrato ni StaffAssignmentsCard (autorización propia del Scheduler).
 */

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }),
}));

const stableClients = [{ client_id: "client-1", client_legal_name: "Test Client", is_active: true }];
const stableEmpty: never[] = [];
vi.mock("@/hooks/useEmsData", () => ({
  useClientDirectory: () => ({ data: stableClients }),
  useServices: () => ({ data: stableEmpty }),
  useTaxonomies: () => ({ data: stableEmpty }),
  useSocieties: () => ({ data: stableEmpty }),
  useEngagementAssignments: () => ({ data: stableEmpty, isLoading: false, isError: false }),
  useEngagementAggregatedRequirements: () => ({ data: stableEmpty }),
  useActiveStaffWithSkills: () => ({ data: stableEmpty }),
  useCategories: () => ({ data: stableEmpty }),
}));

vi.mock("@/hooks/useCategoryStaff", () => ({
  useCategoryStaff: () => ({ partnerOptions: [], managerOptions: [], partners: [], managers: [] }),
}));

vi.mock("@/hooks/mutations", () => ({
  useCreateEngagement: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateEngagement: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSaveEngagementAssignments: () => ({ saveAssignments: vi.fn(), isSaving: false }),
}));

// StaffAssignmentsCard has its own Scheduler authorization and its own hook tree; stubbed out
// here (as in EngagementForm.teamRoles.test.tsx) so this suite only exercises EngagementForm's
// own read-only gating, never the Scheduler feature flag/card internals.
vi.mock("@/components/engagements/StaffAssignmentsCard", () => ({
  StaffAssignmentsCard: () => null,
}));

// El botón Eliminar tiene su propia suite; aquí solo importa que la ficha lo monte (o no).
vi.mock("@/components/engagements/EngagementDeleteButton", () => ({
  EngagementDeleteButton: () => <button type="button">delete-engagement-button</button>,
}));

// `can` is per-test controllable: engagement.update is the one permission this suite flips.
let mockCanUpdate = false;
// 1110-220: canEditEngagement() lee el alcance. "firm" (default) conserva la semántica previa de este
// suite; el bloque 1110-220 de abajo lo baja a assigned_engagements.
let mockScope: string = "firm";
let mockRoleKey = "manager";
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({
    scope: () => mockScope,
    can: (perm: string) => (perm === "engagement.update" ? mockCanUpdate : true),
    roleKey: mockRoleKey,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

// Determinístico independientemente de la fecha real de ejecución: sin esto,
// `getUpcomingClosingDates()` (ventana calculada desde "hoy") podría no incluir
// `mockEngagement.fecha_cierre`, forzando la rama "Otro" y derivando un año fiscal que no
// coincide con `mockEngagement.anio_fiscal` -- una discrepancia real pero AJENA a este suite
// (0828-185 no toca la derivación de año fiscal) que marcaría el formulario "sucio" por una
// razón que no es la que este archivo prueba.
vi.mock("@/lib/fiscalCalculations", () => ({
  getUpcomingClosingDates: () => [
    { value: "2027-09-30", key: "September 30", year: 2027, date: new Date(2027, 8, 30) },
  ],
  getFiscalYearForDate: () => 2027,
}));

// 1110-220 plan_v5: candidatos a Aprobador de horas (Rol → Persona) de un no-Cliente. Referencia estable: el hook real
// devuelve el mismo array entre renders.
const { stableHoursApprovers } = vi.hoisted(() => ({
  stableHoursApprovers: {
    candidates: [{ staff_id: "m1", display_name: "Ana Manager", role_key: "manager", society_id: "soc-1" }],
    isLoading: false,
    isFetching: false,
    isError: false,
  },
}));
vi.mock("@/hooks/useHoursApproverCandidates", () => ({
  useHoursApproverCandidates: () => stableHoursApprovers,
}));

vi.mock("@/hooks/useCurrentStaff", () => ({
  // Coincide con manager_id del fixture: habilita canViewContract sin activar autoasignación
  // (isEdit=true desactiva por completo la rama de autoasignación/bloqueo de 0810-172).
  useCurrentStaff: () => ({ staffRecord: { staff_id: "staff-manager" } }),
}));

import { EngagementForm } from "@/components/forms/EngagementForm";
import type { Engagement } from "@/hooks/useEmsData";

// 1110-220 plan_v3 (N16): la tarjeta "Política de Planilla" (Radix Switch, usa ResizeObserver) ahora
// también se muestra a Talento Humano en administrativos. Polyfill para JSDOM, mismo patrón que
// EngagementForm.servicesCatalog.test.tsx.
if (typeof (globalThis as any).ResizeObserver === "undefined") {
  (globalThis as any).ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mockEngagement: Engagement = {
  engagement_id: "eng-readonly-1",
  client_id: "client-1",
  engagement_name: "Audit FY2027",
  engagement_code: "2027.121.001",
  partner_id: "staff-partner",
  manager_id: "staff-manager",
  status: "active",
  start_date: "2026-10-01",
  end_date: "2027-09-30",
  created_at: "2026-05-22T00:00:00Z",
  work_order_required: true,
  activity_required: true,
  is_internal: false,
  approval_required: true,
  oficina: 1,
  practica: 2,
  // Cliente: la edición por asignación de Cliente no cambia con 1110-220 plan_v3. Los no-Cliente se prueban
  // explícitamente con `funcion: 0`.
  funcion: 1,
  anio_fiscal: 2027,
  anio_fiscal_override: false,
  fecha_cierre: "2027-09-30",
  sqr_id: null,
  encargado_id: null,
  specialist_it_id: null,
  specialist_tax_id: null,
  taxonomy_id: null,
  contract_file_path: "contracts/eng-readonly-1.pdf",
  society_id: null,
  engagement_state_override: null,
  work_order: null,
};

describe("EngagementForm — edición según asignación (1110-220, D8 y plan_v3)", () => {
  beforeEach(() => {
    mockCanUpdate = true;
    mockScope = "assigned_engagements";
    mockRoleKey = "manager";
  });

  it("con engagement.update asignado y siendo el Gerente del encargo: editable", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.queryByText("engagement.readOnlyNotice")).not.toBeInTheDocument();
    expect(screen.getByText("common.saveChanges")).toBeInTheDocument();
  });

  it("con engagement.update asignado pero sin ser creador, Gerente ni Socio: solo lectura", () => {
    render(
      <EngagementForm
        engagement={{ ...mockEngagement, manager_id: "staff-other", created_by_staff_id: "staff-other" }}
      />,
    );
    expect(screen.getByText("engagement.readOnlyNotice")).toBeInTheDocument();
    expect(screen.queryByText("common.saveChanges")).not.toBeInTheDocument();
  });

  it("el creador edita aunque no sea el Gerente", () => {
    render(
      <EngagementForm
        engagement={{ ...mockEngagement, manager_id: "staff-other", created_by_staff_id: "staff-manager" }}
      />,
    );
    expect(screen.queryByText("engagement.readOnlyNotice")).not.toBeInTheDocument();
  });

  it("secretariat_head ve un administrativo ajeno en solo lectura (no hereda la edición de Talento Humano)", () => {
    mockRoleKey = "secretariat_head";
    render(
      <EngagementForm
        engagement={{ ...mockEngagement, manager_id: "staff-other", created_by_staff_id: "staff-other", funcion: 0 }}
      />,
    );
    expect(screen.getByText("engagement.readOnlyNotice")).toBeInTheDocument();
    expect(screen.queryByText("common.saveChanges")).not.toBeInTheDocument();
  });

  it.each(["manager", "accounting_manager"])(
    "%s, Gerente de un no-Cliente, lo ve en solo lectura (solo aprueba horas)",
    (roleKey) => {
      mockRoleKey = roleKey;
      render(<EngagementForm engagement={{ ...mockEngagement, funcion: 0 }} />);
      expect(screen.getByText("engagement.readOnlyNotice")).toBeInTheDocument();
      expect(screen.queryByText("common.saveChanges")).not.toBeInTheDocument();
    },
  );

  // 1110-220 plan_v3 (N10): Talento Humano ve todos los administrativos, pero cada uno edita solo lo suyo.
  it("hr_manager ve un administrativo ajeno en solo lectura", () => {
    mockRoleKey = "hr_manager";
    render(
      <EngagementForm
        engagement={{ ...mockEngagement, manager_id: "staff-other", created_by_staff_id: "staff-other", funcion: 0 }}
      />,
    );
    expect(screen.getByText("engagement.readOnlyNotice")).toBeInTheDocument();
  });

  // 1110-220 plan_v3 (N15/N16): en un administrativo TH elige si lleva OT; la aprobación es fija.
  // 1110-220 plan_v5 (Q3): TH elige en su administrativo si sus horas requieren aprobación; el resto de la Política
  // de Planilla sigue siendo de admin. Ajuste administrativas (2026-12-07): "Requiere OT" ya no es de TH (oculto).
  it("hr_manager ve solo el switch de aprobación de horas en el administrativo que creó", () => {
    mockRoleKey = "hr_manager";
    render(<EngagementForm engagement={{ ...mockEngagement, funcion: 0, created_by_staff_id: "staff-manager" }} />);
    expect(screen.queryByText("engagement.workOrderRequired")).not.toBeInTheDocument();
    expect(screen.getByText("engagement.approvalRequired")).toBeInTheDocument();
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(1);
    switches.forEach((s) => expect(s).not.toBeDisabled());
    expect(screen.queryByText("engagement.isInternal")).not.toBeInTheDocument();
  });

  it("el Gerente normal no ve la Política de Planilla en un encargo de Cliente", () => {
    render(<EngagementForm engagement={{ ...mockEngagement, manager_id: "staff-manager" }} />);
    expect(screen.queryByText("engagement.workOrderRequired")).not.toBeInTheDocument();
  });

  // 1110-220 plan_v5 (N10): TH edita lo que creó; ser el Aprobador de horas (manager_id) no da edición.
  it("hr_manager edita el administrativo que creó, no el que solo aprueba", () => {
    mockRoleKey = "hr_manager";
    const { unmount } = render(
      <EngagementForm engagement={{ ...mockEngagement, funcion: 0, created_by_staff_id: "staff-manager" }} />,
    );
    expect(screen.queryByText("engagement.readOnlyNotice")).not.toBeInTheDocument();
    unmount();
    render(<EngagementForm engagement={{ ...mockEngagement, funcion: 0, created_by_staff_id: "staff-other" }} />);
    expect(screen.getByText("engagement.readOnlyNotice")).toBeInTheDocument();
  });
});

describe("EngagementForm — modo de solo lectura (0828-185)", () => {
  beforeEach(() => {
    mockCanUpdate = false;
    mockScope = "firm";
    mockRoleKey = "manager";
  });

  it("sin engagement.update: muestra el aviso de solo lectura", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.getByText("engagement.readOnlyNotice")).toBeInTheDocument();
  });

  it("con engagement.update: no muestra el aviso de solo lectura", () => {
    mockCanUpdate = true;
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.queryByText("engagement.readOnlyNotice")).not.toBeInTheDocument();
  });

  it("sin engagement.update: no hay botón Guardar", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.queryByText("common.saveChanges")).not.toBeInTheDocument();
  });

  it("con engagement.update: Guardar SÍ se muestra", () => {
    mockCanUpdate = true;
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.getByText("common.saveChanges")).toBeInTheDocument();
  });

  // Quién puede eliminar lo decide el servidor (vista previa), no el permiso de edición ni el candado.
  it("sin engagement.update: el botón Eliminar se monta igual", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.getByText("delete-engagement-button")).toBeInTheDocument();
  });

  it("sin engagement.update: Cancelar sigue habilitado", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.getByText("common.cancel").closest("button")).not.toBeDisabled();
  });

  it("sin engagement.update: los campos primarios del encargo quedan deshabilitados", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    // Regex parcial (no el texto "Test Client"): Radix Select espeja cada SelectItem en un
    // <select> nativo oculto para autofill/progressive enhancement, así que "Test Client" hace
    // match por duplicado (el span visible Y la <option> oculta). El nombre accesible del
    // combobox visible es único; se matchea por prefijo porque incluye el asterisco de
    // obligatorio en un <span> aparte ("engagement.client *").
    expect(screen.getByRole("combobox", { name: /^engagement\.client/ })).toBeDisabled();
    expect(screen.getByDisplayValue(mockEngagement.engagement_name)).toBeDisabled();
  });

  it("con engagement.update: los campos primarios quedan habilitados", () => {
    mockCanUpdate = true;
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.getByRole("combobox", { name: /^engagement\.client/ })).not.toBeDisabled();
    expect(screen.getByDisplayValue(mockEngagement.engagement_name)).not.toBeDisabled();
  });

  it("sin engagement.update: los seis selectores del bloque Equipo quedan deshabilitados", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.getByRole("combobox", { name: /^engagement\.partner/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /^engagement\.sqr/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /^engagement\.manager/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /^engagement\.encargado/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /^engagement\.specialistIt1/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /^engagement\.specialistTax1/ })).toBeDisabled();
  });

  it("sin engagement.update: la descarga del contrato autorizado sigue habilitada", () => {
    render(<EngagementForm engagement={mockEngagement} />);
    expect(screen.getByText("engagement.downloadContract").closest("button")).not.toBeDisabled();
  });

  it("sin engagement.update: el montaje reporta isDirty=false (no sucio) antes de cualquier interacción", () => {
    // Acotado a la primera notificación (justo tras montar/poblar), no al valor asentado tras
    // sucesivos renders: campos derivados ajenos a 0828-185 (año fiscal/fecha de cierre, ya
    // documentados como sensibles a una reconciliación propia de Radix Select en
    // EngagementForm.selfAssignment.test.tsx:62-68, "isDirty: true pese al shouldDirty: false de
    // la siembra") pueden recalcularse en renders posteriores por motivos previos a este fix. Lo
    // que 0828-185 necesita garantizar es que un campo DESHABILITADO no puede, por sí mismo,
    // originar una edición -- y eso ya lo cubren los tests de arriba (`disabled` en cada control).
    const onDirtyChange = vi.fn();
    render(<EngagementForm engagement={mockEngagement} onDirtyChange={onDirtyChange} />);
    expect(onDirtyChange.mock.calls[0]).toEqual([false]);
  });
});

describe("EngagementForm — datos editables solo en Pendiente o Rechazado", () => {
  const withState = (state: number): Engagement => ({ ...mockEngagement, engagement_state_override: state });

  beforeEach(() => {
    // Con engagement.update: el candado viene del estado, no del permiso.
    mockCanUpdate = true;
    mockScope = "firm";
    mockRoleKey = "manager";
  });

  const LOCKED_CASES = ["manager", "ita_manager", "tax_manager"].flatMap((role) =>
    [2, 3, 4, 5, 6, 7].map((state) => [role, state] as const),
  );

  it.each(LOCKED_CASES)("%s: solo lectura en el estado %s", (role, state) => {
      mockRoleKey = role;
      render(<EngagementForm engagement={withState(state)} />);
      expect(screen.getByText("engagement.lockedByStateNotice")).toBeInTheDocument();
      expect(screen.queryByText("engagement.readOnlyNotice")).not.toBeInTheDocument();
      expect(screen.queryByText("engagement.finalizedNotice")).not.toBeInTheDocument();
      expect(screen.queryByText("common.saveChanges")).not.toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: /^engagement\.client/ })).toBeDisabled();
      expect(screen.getByDisplayValue(mockEngagement.engagement_name)).toBeDisabled();
      expect(screen.getByRole("combobox", { name: /^engagement\.partner/ })).toBeDisabled();
      expect(screen.getByRole("combobox", { name: /^engagement\.specialistTax1/ })).toBeDisabled();
      expect(screen.getByText("common.cancel").closest("button")).not.toBeDisabled();
      expect(screen.getByText("engagement.downloadContract").closest("button")).not.toBeDisabled();
      // El botón Eliminar no depende del candado.
      expect(screen.getByText("delete-engagement-button")).toBeInTheDocument();
  });

  it.each([1, 8])("estado %s: editable, también al volver desde un estado bloqueado", (state) => {
    const { rerender } = render(<EngagementForm engagement={withState(4)} />);
    expect(screen.getByText("engagement.lockedByStateNotice")).toBeInTheDocument();
    rerender(<EngagementForm engagement={withState(state)} />);
    expect(screen.queryByText("engagement.lockedByStateNotice")).not.toBeInTheDocument();
    expect(screen.getByText("common.saveChanges")).toBeInTheDocument();
  });

  it("admin: edita un Finalizado con advertencia", () => {
    mockRoleKey = "admin";
    render(<EngagementForm engagement={withState(7)} />);
    expect(screen.getByText("engagement.adminEditFinalizedWarning")).toBeInTheDocument();
    expect(screen.queryByText("engagement.lockedByStateNotice")).not.toBeInTheDocument();
    expect(screen.getByText("common.saveChanges")).toBeInTheDocument();
  });

  it.each([2, 3, 4, 5, 6])("admin: edita el estado %s", (state) => {
    mockRoleKey = "admin";
    render(<EngagementForm engagement={withState(state)} />);
    expect(screen.queryByText("engagement.lockedByStateNotice")).not.toBeInTheDocument();
    expect(screen.getByText("common.saveChanges")).toBeInTheDocument();
  });
});
