import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EngagementSelector } from "../EngagementSelector";
import type { DashboardEngagementItem } from "@/components/dashboard/tabs/encargoOverviewTypes";

// dash_encargo (plan_v2 §9.3): EngagementSelector es presentacional (options/value/onChange/isLoading
// vía props) -- no consulta Supabase ni depende de ningún hook de dashboard. 261215-horas_usadas
// (plan_v2 §5, D44, D47): Popover + Command con búsqueda por código, nombre y cliente (filtrado
// local) y casilla «Incluir finalizados».

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// Polyfills para Radix/cmdk, que usan APIs que jsdom no implementa.
if (typeof window !== "undefined") {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => undefined;
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => undefined;
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
  if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

const OPTIONS: DashboardEngagementItem[] = [
  { engagement_id: "e1", engagement_code: "E-001", engagement_name: "Auditoría Anual", client_legal_name: "Banco Alfa", end_date: null },
  { engagement_id: "e2", engagement_code: "E-002", engagement_name: "Revisión Fiscal", client_legal_name: "Cementos Beta", end_date: null, is_finalized: true },
];

async function openList() {
  await userEvent.click(screen.getByRole("combobox"));
}

describe("EngagementSelector (presentacional)", () => {
  it("(a) 0 opciones -> noEngagements", async () => {
    render(<EngagementSelector options={[]} value={null} onChange={vi.fn()} isLoading={false} />);
    await openList();
    expect(screen.getByText("dashboard.encargo.noEngagements")).toBeInTheDocument();
  });

  it("(b) N opciones -> N elementos en el orden recibido", async () => {
    render(<EngagementSelector options={OPTIONS} value={null} onChange={vi.fn()} isLoading={false} />);
    await openList();
    const items = screen.getAllByRole("option");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("E-001");
    expect(items[1]).toHaveTextContent("E-002");
  });

  it("(c) elegir uno llama onChange", async () => {
    const onChange = vi.fn();
    render(<EngagementSelector options={OPTIONS} value={null} onChange={onChange} isLoading={false} />);
    await openList();
    await userEvent.click(screen.getByRole("option", { name: /E-002/ }));
    expect(onChange).toHaveBeenCalledWith("e2");
  });

  it("(d) value que no está en options no rompe el render", () => {
    expect(() =>
      render(<EngagementSelector options={OPTIONS} value="not-in-list" onChange={vi.fn()} isLoading={false} />),
    ).not.toThrow();
  });

  it("(e) el botón muestra código y nombre del encargo elegido", () => {
    render(<EngagementSelector options={OPTIONS} value="e1" onChange={vi.fn()} isLoading={false} />);
    expect(screen.getByRole("combobox")).toHaveTextContent("E-001");
    expect(screen.getByRole("combobox")).toHaveTextContent("Auditoría Anual");
  });

  it("(f) busca por código, por nombre y por cliente (D47) sin consultar nada", async () => {
    render(<EngagementSelector options={OPTIONS} value={null} onChange={vi.fn()} isLoading={false} />);
    await openList();
    const search = screen.getByPlaceholderText("dashboard.encargo.selector.search");

    await userEvent.type(search, "E-002");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("Revisión Fiscal");

    await userEvent.clear(search);
    await userEvent.type(search, "auditor");
    expect(screen.getByRole("option")).toHaveTextContent("E-001");

    await userEvent.clear(search);
    await userEvent.type(search, "cementos");
    expect(screen.getByRole("option")).toHaveTextContent("E-002");
  });

  it("(g) «Incluir finalizados»: refleja el estado y avisa el cambio", async () => {
    const onIncludeFinalizedChange = vi.fn();
    const { rerender } = render(
      <EngagementSelector
        options={OPTIONS}
        value={null}
        onChange={vi.fn()}
        isLoading={false}
        includeFinalized={false}
        onIncludeFinalizedChange={onIncludeFinalizedChange}
      />,
    );
    const box = screen.getByRole("checkbox", { name: "dashboard.encargo.selector.includeFinalized" });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    expect(onIncludeFinalizedChange).toHaveBeenCalledWith(true);

    rerender(
      <EngagementSelector
        options={OPTIONS}
        value={null}
        onChange={vi.fn()}
        isLoading={false}
        includeFinalized
        onIncludeFinalizedChange={onIncludeFinalizedChange}
      />,
    );
    expect(screen.getByRole("checkbox", { name: "dashboard.encargo.selector.includeFinalized" })).toBeChecked();
  });

  it("isLoading=true -> skeleton, sin combobox", () => {
    render(<EngagementSelector options={[]} value={null} onChange={vi.fn()} isLoading />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});
