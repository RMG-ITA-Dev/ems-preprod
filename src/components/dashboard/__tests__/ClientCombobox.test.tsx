import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ClientCombobox } from "../ClientCombobox";
import { matchesClientSearch } from "@/lib/clientSearch";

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

const options = [
  { client_id: "c1", client_legal_name: "BANCO EJEMPLO S.A. - BEJSA", tax_id: "5550001234", short_name: "Banco Ejemplo" },
  { client_id: "c2", client_legal_name: "ADMINISTRADORA DE TARJETAS DE CRÉDITO S.A. - A.T.C. S.A.", tax_id: "1020703023", short_name: null },
  { client_id: "c3", client_legal_name: "ANTALIS BOLIVIA S.R.L.", tax_id: null, short_name: "Antalis" },
];

describe("matchesClientSearch", () => {
  it("busca por NIT, razón social y nombre corto, sin acentos ni mayúsculas", () => {
    const idx = "5550001234 Banco Ejemplo BANCO EJEMPLO S.A. - BEJSA \u00a6c1";
    expect(matchesClientSearch(idx, "5550001")).toBe(true);
    expect(matchesClientSearch(idx, "ejemplo")).toBe(true);
    expect(matchesClientSearch(idx, "BEJSA")).toBe(true);
    expect(matchesClientSearch("ADMINISTRADORA DE TARJETAS DE CRÉDITO \u00a6c2", "credito")).toBe(true);
    expect(matchesClientSearch(idx, "zzz")).toBe(false);
    expect(matchesClientSearch(idx, "")).toBe(true);
  });

  it("no busca dentro del identificador interno", () => {
    expect(matchesClientSearch("ANTALIS \u00a6c1-9f3a", "9f3a")).toBe(false);
  });

  it("un NIT escrito con separadores igual coincide", () => {
    expect(matchesClientSearch("5550001234 BANCO \u00a6c1", "5550-001.234")).toBe(true);
  });
});

describe("ClientCombobox", () => {
  const props = { globalLabel: "Global", searchPlaceholder: "Buscar", emptyText: "Nada" };

  it("muestra «Global» sin selección y el nombre corto (o la razón social) con selección", () => {
    const { rerender } = render(<ClientCombobox {...props} options={options} value={null} onChange={vi.fn()} />);
    expect(screen.getByRole("combobox")).toHaveTextContent("Global");
    rerender(<ClientCombobox {...props} options={options} value="c1" onChange={vi.fn()} />);
    expect(screen.getByRole("combobox")).toHaveTextContent("Banco Ejemplo");
    rerender(<ClientCombobox {...props} options={options} value="c2" onChange={vi.fn()} />);
    expect(screen.getByRole("combobox")).toHaveTextContent("ADMINISTRADORA DE TARJETAS");
  });

  it("al escribir filtra por NIT y al elegir llama onChange con el id; «Global» limpia", () => {
    const onChange = vi.fn();
    render(<ClientCombobox {...props} options={options} value="c1" onChange={onChange} />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.change(screen.getByPlaceholderText("Buscar"), { target: { value: "1020703" } });
    expect(screen.queryByText("BANCO EJEMPLO S.A. - BEJSA")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText(/ADMINISTRADORA DE TARJETAS/));
    expect(onChange).toHaveBeenCalledWith("c2");

    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.change(screen.getByPlaceholderText("Buscar"), { target: { value: "" } });
    fireEvent.click(screen.getAllByText("Global").find((el) => el.getAttribute("role") !== "combobox" && !el.closest("button"))!);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("sin coincidencias muestra el texto vacío", () => {
    render(<ClientCombobox {...props} options={options} value={null} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.change(screen.getByPlaceholderText("Buscar"), { target: { value: "qqqq" } });
    expect(screen.getByText("Nada")).toBeInTheDocument();
  });
});
