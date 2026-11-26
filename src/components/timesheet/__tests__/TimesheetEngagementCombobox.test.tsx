import React from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TimesheetEngagementCombobox } from "../TimesheetEngagementCombobox";
import type { ApprovedEngagement } from "@/hooks/useTimesheetWeek";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

// cmdk and Radix Popover use browser APIs unavailable in JSDOM; stub them
beforeAll(() => {
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});

function eng(
  id: string,
  code: string | null,
  name: string,
  clientName: string | null
): ApprovedEngagement {
  return {
    engagement_id: id,
    engagement_code: code,
    engagement_name: name,
    activity_required: false,
    work_order_required: false,
    is_internal: false,
    practica: null,
    funcion: null,
    start_date: null,
    end_date: null,
    client: clientName ? { client_id: id, client_legal_name: clientName } : null,
  };
}

const ENGAGEMENTS: ApprovedEngagement[] = [
  eng("1", "AUD-001", "Financial Audit", "ACME Corp"),
  eng("2", "ADM_01", "Feriados", null),
  eng("3", "PPC-010", "Tax Advisory", "Beta Ltd"),
];

describe("TimesheetEngagementCombobox (BUG 0220-57)", () => {
  it("al escribir en el buscador la lista vuelve al inicio del scroll (1125-242)", () => {
    render(
      <TimesheetEngagementCombobox engagements={ENGAGEMENTS} value="" onValueChange={vi.fn()} />
    );
    fireEvent.click(screen.getByRole("combobox"));
    const list = document.querySelector("[cmdk-list]") as HTMLElement;
    // jsdom no hace layout: se simula una lista desplazada con un scrollTop propio.
    let top = 120;
    Object.defineProperty(list, "scrollTop", { get: () => top, set: (v: number) => { top = v; }, configurable: true });
    fireEvent.change(screen.getByPlaceholderText("timesheet.searchEngagement"), { target: { value: "a" } });
    expect(top).toBe(0);
  });

  it("renders placeholder when no value is selected", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={vi.fn()}
        placeholder="timesheet.selectEngagement"
      />
    );
    expect(screen.getByText("timesheet.selectEngagement")).toBeTruthy();
  });

  it("renders selected engagement code and name when value is set", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value="1"
        onValueChange={vi.fn()}
      />
    );
    expect(screen.getByText("AUD-001 - Financial Audit")).toBeTruthy();
  });

  it("reveals a search input when opened", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={vi.fn()}
      />
    );
    const trigger = screen.getByRole("combobox");
    fireEvent.click(trigger);
    expect(screen.getByPlaceholderText("timesheet.searchEngagement")).toBeTruthy();
  });

  it("filters list by engagement_code", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("timesheet.searchEngagement");
    fireEvent.change(input, { target: { value: "AUD" } });
    expect(screen.getByText("Financial Audit")).toBeTruthy();
    expect(screen.queryByText("Tax Advisory")).toBeNull();
  });

  it("filters list by engagement_name", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("timesheet.searchEngagement");
    fireEvent.change(input, { target: { value: "Tax" } });
    expect(screen.getByText("Tax Advisory")).toBeTruthy();
    expect(screen.queryByText("Financial Audit")).toBeNull();
  });

  it("filters list by client_legal_name", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("timesheet.searchEngagement");
    fireEvent.change(input, { target: { value: "Beta" } });
    expect(screen.getByText("Tax Advisory")).toBeTruthy();
    expect(screen.queryByText("Financial Audit")).toBeNull();
  });

  it("shows empty state when no option matches", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("timesheet.searchEngagement");
    fireEvent.change(input, { target: { value: "zzznomatch" } });
    expect(screen.getByText("timesheet.noMatchingEngagements")).toBeTruthy();
  });

  it("calls onValueChange with engagement_id when an item is selected and closes the popover", () => {
    const onValueChange = vi.fn();
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={onValueChange}
      />
    );
    fireEvent.click(screen.getByRole("combobox"));
    const item = screen.getByText("Financial Audit");
    fireEvent.click(item);
    expect(onValueChange).toHaveBeenCalledWith("1");
    expect(screen.queryByPlaceholderText("timesheet.searchEngagement")).toBeNull();
  });

  it("renders trigger as disabled when disabled prop is true and does not open the popover", () => {
    render(
      <TimesheetEngagementCombobox
        engagements={ENGAGEMENTS}
        value=""
        onValueChange={vi.fn()}
        disabled
      />
    );
    const trigger = screen.getByRole("combobox");
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(screen.queryByPlaceholderText("timesheet.searchEngagement")).toBeNull();
  });
});

// BUG 1113-230: lista inicial por asignación; el resto se encuentra con el código completo.
describe("TimesheetEngagementCombobox — assigned engagements (BUG 1113-230)", () => {
  const ASSIGNED = eng("a", "2026.111.001", "Auditoría Anual", "ACME Corp");
  const UNASSIGNED = eng("b", "2026.231.068", "Precios de Transferencia", "AHK Bolivia");
  const ADMIN = { ...eng("adm", "ADM_01", "Feriados", null), funcion: 0 };
  const ALL = [ASSIGNED, UNASSIGNED, ADMIN];
  const ASSIGNED_IDS = new Set(["a"]);

  function renderCombobox(props: Partial<React.ComponentProps<typeof TimesheetEngagementCombobox>> = {}) {
    const onValueChange = vi.fn();
    render(
      <TimesheetEngagementCombobox
        engagements={ALL}
        value=""
        onValueChange={onValueChange}
        assignedEngagementIds={ASSIGNED_IDS}
        {...props}
      />
    );
    return { onValueChange };
  }

  it("initially shows only assigned engagements (no administrative ones), with the full-code hint", async () => {
    const user = userEvent.setup();
    renderCombobox();
    await user.click(screen.getByRole("combobox"));
    expect(screen.getByText("Auditoría Anual")).toBeTruthy();
    expect(screen.queryByText("Feriados")).toBeNull();
    expect(screen.queryByText("Precios de Transferencia")).toBeNull();
    expect(screen.getByText("timesheet.searchByFullCodeHint")).toBeTruthy();
  });

  it("reveals and selects an administrative engagement by its full code", async () => {
    const user = userEvent.setup();
    const { onValueChange } = renderCombobox();
    await user.click(screen.getByRole("combobox"));
    await user.type(screen.getByPlaceholderText("timesheet.searchEngagement"), "adm_01");
    await user.click(screen.getByText("Feriados"));
    expect(onValueChange).toHaveBeenCalledWith("adm");
  });

  it("keeps the trigger label of a selected administrative engagement", () => {
    renderCombobox({ value: "adm" });
    expect(screen.getByText("ADM_01 - Feriados")).toBeTruthy();
  });

  // jsdom no calcula posiciones: se fija que el popover se limite al espacio libre y que la lista
  // pueda achicarse, para que el buscador no quede fuera de la pantalla con una lista larga.
  it("caps the popover to the available height so the search input stays visible", async () => {
    const user = userEvent.setup();
    renderCombobox();
    await user.click(screen.getByRole("combobox"));
    const listbox = screen.getByRole("listbox");
    const popover = listbox.closest("[data-radix-popper-content-wrapper] > *") as HTMLElement;
    expect(popover.className).toContain("max-h-(--radix-popover-content-available-height)");
    expect(popover.className).toContain("overflow-hidden");
    expect(listbox.className).toContain("min-h-0");
  });

  it("does not reveal an unassigned engagement by a partial code", async () => {
    const user = userEvent.setup();
    renderCombobox();
    await user.click(screen.getByRole("combobox"));
    await user.type(screen.getByPlaceholderText("timesheet.searchEngagement"), "2026.231");
    expect(screen.queryByText("Precios de Transferencia")).toBeNull();
  });

  // " 2026.231.068 ": código pegado con espacios a ambos lados; cmdk lo ocultaba sin trimmedEngagementFilter.
  it.each(["2026.231.068", "2026231068", "2026-231-068", " 2026.231.068 ", "  2026-231-068  "])(
    "reveals and selects an unassigned engagement by its full code (%j)",
    async (code) => {
      const user = userEvent.setup();
      const { onValueChange } = renderCombobox();
      await user.click(screen.getByRole("combobox"));
      await user.type(screen.getByPlaceholderText("timesheet.searchEngagement"), code);
      await user.click(screen.getByText("Precios de Transferencia"));
      expect(onValueChange).toHaveBeenCalledWith("b");
    },
  );

  it("resets the search when the popover closes", async () => {
    const user = userEvent.setup();
    renderCombobox();
    await user.click(screen.getByRole("combobox"));
    await user.type(screen.getByPlaceholderText("timesheet.searchEngagement"), "2026.231.068");
    expect(screen.getByText("Precios de Transferencia")).toBeTruthy();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("combobox"));
    expect(screen.getByPlaceholderText("timesheet.searchEngagement")).toHaveValue("");
    expect(screen.queryByText("Precios de Transferencia")).toBeNull();
  });

  it("keeps the trigger label of a selected unassigned engagement", () => {
    renderCombobox({ value: "b" });
    expect(screen.getByText("2026.231.068 - Precios de Transferencia")).toBeTruthy();
  });

  // Nombres largos: el trigger se limita a 2 líneas sin scroll horizontal y deja el nombre
  // completo en el title (JSDOM no calcula layout; se fijan las clases y el title).
  it("clamps a long selected label to 2 lines and exposes the full name in the title", () => {
    const long = eng(
      "long",
      "2026.211.046",
      "AGROPECUARIA FRANCESCA S.A. - Other Assurance Engagements - 2026.21.153",
      "AGROPECUARIA FRANCESCA S.A.",
    );
    render(<TimesheetEngagementCombobox engagements={[long]} value="long" onValueChange={vi.fn()} />);
    const trigger = screen.getByRole("combobox");
    const fullLabel = "2026.211.046 - AGROPECUARIA FRANCESCA S.A. - Other Assurance Engagements - 2026.21.153";
    expect(trigger).toHaveAttribute("title", fullLabel);
    expect(trigger.className).toContain("whitespace-normal");
    expect(trigger.className).toContain("max-w-[22rem]");
    expect(screen.getByText(fullLabel).className).toContain("line-clamp-2");
  });

  it("has no title while nothing is selected", () => {
    renderCombobox();
    expect(screen.getByRole("combobox")).not.toHaveAttribute("title");
  });

  it("without assignedEngagementIds shows everything and no hint (previous behavior)", async () => {
    const user = userEvent.setup();
    renderCombobox({ assignedEngagementIds: undefined });
    await user.click(screen.getByRole("combobox"));
    expect(screen.getByText("Precios de Transferencia")).toBeTruthy();
    expect(screen.queryByText("timesheet.searchByFullCodeHint")).toBeNull();
  });
});
