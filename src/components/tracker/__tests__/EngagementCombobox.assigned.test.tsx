import React from "react";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

/**
 * 1113-230 en el Cronómetro: el selector de encargos de la barra, la carga manual y la edición de registros aplica
 * la misma regla que la Hoja de Tiempo -- asignados + feriados al abrir, el resto solo por código completo.
 */

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let mockAssigned: Set<string> | undefined;
const assignedSpy = vi.fn();
vi.mock("@/hooks/useAssignedEngagementIds", () => ({
  useMyAssignedEngagementIds: (refDate: string | undefined) => {
    assignedSpy(refDate);
    return mockAssigned;
  },
}));
vi.mock("@/hooks/useHolidays", () => ({
  useHolidayEngagementId: () => "hol",
}));

import { EngagementCombobox } from "../EngagementCombobox";

beforeAll(() => {
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});

const ENGAGEMENTS = [
  { engagement_id: "a", engagement_code: "2026.231.068", engagement_name: "Auditoría Asignada", client: null },
  { engagement_id: "b", engagement_code: "2026.231.099", engagement_name: "Otro Cliente", client: null },
  { engagement_id: "adm", engagement_code: "ADM.001", engagement_name: "Administrativo", client: null },
  { engagement_id: "hol", engagement_code: "FER.001", engagement_name: "Feriados", client: null },
];

function optionIds(): string[] {
  return screen.queryAllByRole("option").map((o) => o.textContent ?? "");
}

function open() {
  fireEvent.click(screen.getByRole("combobox"));
}

describe("EngagementCombobox (Cronómetro) — filtro por asignación (1113-230)", () => {
  beforeEach(() => {
    mockAssigned = new Set(["a"]);
    assignedSpy.mockClear();
  });

  it("con assignmentRefDate muestra solo asignados + feriados y el aviso de código completo", () => {
    render(
      <EngagementCombobox engagements={ENGAGEMENTS} value="" onValueChange={vi.fn()} assignmentRefDate="2026-11-26" />,
    );
    open();
    const texts = optionIds();
    expect(texts.some((t) => t.includes("Auditoría Asignada"))).toBe(true);
    expect(texts.some((t) => t.includes("Feriados"))).toBe(true);
    expect(texts.some((t) => t.includes("Otro Cliente"))).toBe(false);
    expect(texts.some((t) => t.includes("Administrativo"))).toBe(false);
    expect(screen.getByText("timesheet.searchByFullCodeHint")).toBeTruthy();
    expect(assignedSpy).toHaveBeenCalledWith("2026-11-26");
  });

  it("un no asignado aparece con su código completo (con otro separador), no por nombre", () => {
    render(
      <EngagementCombobox engagements={ENGAGEMENTS} value="" onValueChange={vi.fn()} assignmentRefDate="2026-11-26" />,
    );
    open();
    const input = screen.getByPlaceholderText("tracker.searchEngagement");
    fireEvent.change(input, { target: { value: "Otro" } });
    expect(optionIds().some((t) => t.includes("Otro Cliente"))).toBe(false);
    fireEvent.change(input, { target: { value: "2026-231-099" } });
    expect(optionIds().some((t) => t.includes("Otro Cliente"))).toBe(true);
  });

  // Código pegado con espacios a ambos lados (Excel, correo): cmdk lo ocultaba sin trimmedEngagementFilter.
  it.each([" 2026.231.099 ", "  2026-231-099  ", "2026.231.099 "])("admite el código completo con espacios alrededor (%j)", (q) => {
    render(
      <EngagementCombobox engagements={ENGAGEMENTS} value="" onValueChange={vi.fn()} assignmentRefDate="2026-11-26" />,
    );
    open();
    fireEvent.change(screen.getByPlaceholderText("tracker.searchEngagement"), { target: { value: q } });
    expect(optionIds().some((t) => t.includes("Otro Cliente"))).toBe(true);
  });

  it("alwaysIncludeId ofrece el encargo actual del registro aunque no esté asignado", () => {
    render(
      <EngagementCombobox
        engagements={ENGAGEMENTS}
        value="b"
        onValueChange={vi.fn()}
        assignmentRefDate="2026-11-26"
        alwaysIncludeId="b"
      />,
    );
    open();
    expect(optionIds().some((t) => t.includes("Otro Cliente"))).toBe(true);
    expect(optionIds().some((t) => t.includes("Administrativo"))).toBe(false);
  });

  it("fail-open: sin datos de asignación muestra la lista completa y sin aviso", () => {
    mockAssigned = undefined;
    render(
      <EngagementCombobox engagements={ENGAGEMENTS} value="" onValueChange={vi.fn()} assignmentRefDate="2026-11-26" />,
    );
    open();
    expect(optionIds()).toHaveLength(4);
    expect(screen.queryByText("timesheet.searchByFullCodeHint")).toBeNull();
  });

  it("sin assignmentRefDate no filtra", () => {
    render(<EngagementCombobox engagements={ENGAGEMENTS} value="" onValueChange={vi.fn()} />);
    open();
    expect(optionIds()).toHaveLength(4);
  });
});
