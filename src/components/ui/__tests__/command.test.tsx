import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Command, CommandInput, CommandList, CommandItem, CommandEmpty } from "@/components/ui/command";

// Polyfills para cmdk, que usa APIs que jsdom no implementa.
if (typeof window !== "undefined") {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
  if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

describe("CommandInput", () => {
  it("al escribir, la lista vuelve al inicio (cmdk conservaba el scroll y escondía los primeros resultados)", () => {
    const { container } = render(
      <Command>
        <CommandInput placeholder="Buscar" />
        <CommandList>
          <CommandEmpty>Nada</CommandEmpty>
          {["Banco Uno", "Banco Dos", "Banco Tres", "Cementos"].map((n) => (
            <CommandItem key={n} value={n}>
              {n}
            </CommandItem>
          ))}
        </CommandList>
      </Command>,
    );
    const list = container.querySelector<HTMLElement>("[cmdk-list]")!;
    let top = 250;
    const writes: number[] = [];
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        writes.push(v);
        top = v;
      },
    });
    fireEvent.change(screen.getByPlaceholderText("Buscar"), { target: { value: "banco" } });
    expect(top).toBe(0);
    expect(writes[0]).toBe(0);
  });

  it("sigue llamando al onValueChange del que lo usa", () => {
    const onValueChange = vi.fn();
    render(
      <Command>
        <CommandInput placeholder="Buscar" onValueChange={onValueChange} />
        <CommandList>
          <CommandItem value="a">A</CommandItem>
        </CommandList>
      </Command>,
    );
    fireEvent.change(screen.getByPlaceholderText("Buscar"), { target: { value: "x" } });
    expect(onValueChange).toHaveBeenCalledWith("x");
  });
});
