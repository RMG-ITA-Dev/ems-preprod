import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { StaffFull } from "@/hooks/useEmsData";

/**
 * Ajuste TH skills (2026-12-07, docs/plan-th-skills-personal.md): Talento Humano ve la ficha como tarjeta de solo
 * lectura (todos los datos del formulario de admin, sin inputs) y carga skills. Guardar toca solo staff_skills.
 * Con la persona inactiva, todo es de solo lectura.
 */

if (typeof (globalThis as any).PointerEvent === "undefined") (globalThis as any).PointerEvent = MouseEvent;
if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};
if (typeof (globalThis as any).ResizeObserver === "undefined") {
  (globalThis as any).ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const createCompetency = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const updateCompetency = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const deleteCompetency = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const updateStaff = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/hooks/useEmsData", () => ({
  useSocieties: () => ({ data: [{ society_id: "soc-pel", name: "Ruizmier Pelaez S.R.L.", is_active: true, created_at: "" }] }),
  useServices: () => ({ data: [{ practica_id: "svc-aud", name: "Auditoría", code: 1, is_active: true, created_at: "" }] }),
  useActiveSkills: () => ({
    data: [
      { skill_id: "sk-excel", name: "Excel", category: "technical" },
      { skill_id: "sk-ifrs", name: "IFRS", category: "technical" },
    ],
  }),
}));

vi.mock("@/hooks/mutations", () => ({
  useCreateStaffCompetency: () => ({ mutateAsync: createCompetency, isPending: false }),
  useUpdateStaffCompetency: () => ({ mutateAsync: updateCompetency, isPending: false }),
  useDeleteStaffCompetency: () => ({ mutateAsync: deleteCompetency, isPending: false }),
  useUpdateStaff: () => ({ mutateAsync: updateStaff, isPending: false }),
}));

import { StaffSkillsView } from "@/components/staff/StaffSkillsView";

const staff: StaffFull = {
  staff_id: "s-1",
  first_name: "Ana",
  last_name: "Pérez",
  short_name: "Anita",
  initials: "AP",
  email: "ana@example.com",
  category_id: "cat-1",
  society_id: "soc-pel",
  practica_id: "svc-aud",
  is_active: true,
  city: "La Paz",
  id_number: "1234567",
  aud_reg_number: "AUD-99",
  hire_date: "2024-02-01",
  termination_date: null,
  auth_user_id: "u-1",
  is_blocked: false,
  category: { category_id: "cat-1", category_name: "Senior" } as StaffFull["category"],
  staff_skills: [
    {
      staff_skill_id: "5f0c1e2a-0000-4000-8000-000000000001",
      skill_id: "sk-excel",
      proficiency_level: "Intermediate",
      last_evaluated_date: "2025-01-10",
      skill: { skill_id: "sk-excel", name: "Excel", category: "technical", is_active: true },
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("StaffSkillsView (Talento Humano)", () => {
  it("muestra los datos de la persona como texto, sin inputs de la ficha", () => {
    render(<StaffSkillsView staff={staff} onCancel={vi.fn()} onSaveSuccess={vi.fn()} />);

    expect(screen.getByText("Ana Pérez")).toBeInTheDocument();
    for (const value of ["ana@example.com", "La Paz", "1234567", "AUD-99", "Ruizmier Pelaez S.R.L.", "Auditoría", "AP"]) {
      expect(screen.getAllByText(value).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByText("Senior").length).toBeGreaterThan(0);
    expect(screen.getByText("status.active")).toBeInTheDocument();
    expect(screen.getByText("Anita")).toBeInTheDocument();
    // Sin inputs de la ficha: el único input de texto/fecha es el de la fila de skill.
    expect(screen.queryByDisplayValue("Ana")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("ana@example.com")).not.toBeInTheDocument();
  });

  it("agrega una skill y guarda solo staff_skills", async () => {
    const user = userEvent.setup();
    const onSaveSuccess = vi.fn();
    render(<StaffSkillsView staff={staff} onCancel={vi.fn()} onSaveSuccess={onSaveSuccess} />);

    await user.click(screen.getByText("staff.competencies.addButton"));
    const triggers = screen.getAllByRole("combobox");
    // Fila nueva: el selector de skill es el penúltimo combobox (skill, nivel).
    await user.click(triggers[triggers.length - 2]);
    await user.click(await screen.findByRole("option", { name: /IFRS/ }));
    await user.click(screen.getByText("common.saveChanges"));

    await waitFor(() => expect(createCompetency).toHaveBeenCalledTimes(1));
    expect(createCompetency).toHaveBeenCalledWith(expect.objectContaining({ staff_id: "s-1", skill_id: "sk-ifrs" }));
    expect(deleteCompetency).not.toHaveBeenCalled();
    expect(updateStaff).not.toHaveBeenCalled();
    expect(onSaveSuccess).toHaveBeenCalled();
  });

  it("con todo el catálogo asignado: 'Agregar' se deshabilita y explica por qué", async () => {
    const user = userEvent.setup();
    render(<StaffSkillsView staff={staff} onCancel={vi.fn()} onSaveSuccess={vi.fn()} />);

    const addButton = () => screen.getByText("staff.competencies.addButton").closest("button")!;
    expect(addButton()).not.toBeDisabled();
    await user.click(addButton());
    // Fila nueva sin elegir: abrir su desplegable ofrece solo IFRS (Excel ya está en la primera fila).
    const triggers = screen.getAllByRole("combobox");
    await user.click(triggers[triggers.length - 2]);
    await user.click(await screen.findByRole("option", { name: /IFRS/ }));
    // Excel e IFRS asignados: no queda nada en el catálogo para una fila nueva.
    await waitFor(() => expect(addButton()).toBeDisabled());
    expect(addButton()).toHaveAttribute("title", "staff.competencies.noneAvailable");
  });

  // Review (Greptile/Codex): una skill que llega en un refetch de la misma persona no se borra sin haberse mostrado.
  const ifrsAssigned = {
    staff_skill_id: "5f0c1e2a-0000-4000-8000-000000000002",
    skill_id: "sk-ifrs",
    proficiency_level: "Beginner",
    last_evaluated_date: "2025-02-01",
    skill: { skill_id: "sk-ifrs", name: "IFRS", category: "technical", is_active: true },
  };

  it("refetch sin cambios del usuario: muestra la skill nueva", async () => {
    const { rerender } = render(<StaffSkillsView staff={staff} onCancel={vi.fn()} onSaveSuccess={vi.fn()} />);
    // Una fila (skill + nivel = 2 combobox).
    expect(screen.getAllByRole("combobox")).toHaveLength(2);

    rerender(
      <StaffSkillsView staff={{ ...staff, staff_skills: [...staff.staff_skills!, ifrsAssigned] }} onCancel={vi.fn()} onSaveSuccess={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getAllByRole("combobox")).toHaveLength(4));
    expect(screen.getAllByRole("combobox")[2]).toHaveTextContent(/^IFRS/);
  });

  it("refetch con cambios sin guardar: conserva lo editado y no borra la skill que llegó", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<StaffSkillsView staff={staff} onCancel={vi.fn()} onSaveSuccess={vi.fn()} />);

    // Cambio del usuario: nivel de Excel a Avanzado.
    await user.click(screen.getAllByRole("combobox")[1]);
    await user.click(await screen.findByRole("option", { name: "staff.competencies.levels.advanced" }));

    // Llega IFRS (asignada por otra persona) mientras la ficha está abierta y editada.
    rerender(
      <StaffSkillsView staff={{ ...staff, staff_skills: [...staff.staff_skills!, ifrsAssigned] }} onCancel={vi.fn()} onSaveSuccess={vi.fn()} />,
    );
    expect(screen.getAllByRole("combobox")[1]).toHaveTextContent("staff.competencies.levels.advanced");

    await user.click(screen.getByText("common.saveChanges"));

    await waitFor(() => expect(updateCompetency).toHaveBeenCalledTimes(1));
    expect(deleteCompetency).not.toHaveBeenCalled();
    expect(createCompetency).not.toHaveBeenCalled();
  });

  it("falla parcial: el reintento no repite lo que ya se guardó", async () => {
    const user = userEvent.setup();
    createCompetency.mockRejectedValueOnce(new Error("network"));
    const onSaveSuccess = vi.fn();
    render(<StaffSkillsView staff={staff} onCancel={vi.fn()} onSaveSuccess={onSaveSuccess} />);

    // Cambio de nivel (se guarda) + skill nueva (falla la primera vez).
    await user.click(screen.getAllByRole("combobox")[1]);
    await user.click(await screen.findByRole("option", { name: "staff.competencies.levels.advanced" }));
    await user.click(screen.getByText("staff.competencies.addButton"));
    const triggers = screen.getAllByRole("combobox");
    await user.click(triggers[triggers.length - 2]);
    await user.click(await screen.findByRole("option", { name: /IFRS/ }));

    await user.click(screen.getByText("common.saveChanges"));
    await waitFor(() => expect(createCompetency).toHaveBeenCalledTimes(1));
    expect(updateCompetency).toHaveBeenCalledTimes(1);
    expect(onSaveSuccess).not.toHaveBeenCalled();

    // Reintento: solo la inserción que faltaba.
    await user.click(screen.getByText("common.saveChanges"));
    await waitFor(() => expect(createCompetency).toHaveBeenCalledTimes(2));
    expect(updateCompetency).toHaveBeenCalledTimes(1);
    expect(deleteCompetency).not.toHaveBeenCalled();
    await waitFor(() => expect(onSaveSuccess).toHaveBeenCalled());
  });

  it("persona inactiva: skills de solo lectura, sin agregar ni guardar", () => {
    render(<StaffSkillsView staff={{ ...staff, is_active: false, termination_date: "2026-06-30" }} onCancel={vi.fn()} onSaveSuccess={vi.fn()} />);

    expect(screen.getByText("staff.skillsView.inactiveNotice")).toBeInTheDocument();
    expect(screen.queryByText("staff.competencies.addButton")).not.toBeInTheDocument();
    expect(screen.queryByText("common.saveChanges")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("staff.competencies.remove")).not.toBeInTheDocument();
    expect(screen.getByText("common.back")).toBeInTheDocument();
  });
});
