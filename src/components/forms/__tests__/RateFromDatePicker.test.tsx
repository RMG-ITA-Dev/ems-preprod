import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { format } from "date-fns";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: "es" },
  }),
}));

beforeAll(() => {
  class MockResizeObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  (globalThis as any).ResizeObserver = MockResizeObserver;
  (Element.prototype as any).scrollIntoView = vi.fn();
});

import { RateFromDatePicker } from "../RateFromDatePicker";

// El día `n` del mes en curso, tal como lo pinta el calendario (un botón por día).
const dayButton = (n: number) =>
  screen.getAllByRole("gridcell").find((el) => el.textContent === String(n) && !el.className.includes("day-outside"))!;

describe("RateFromDatePicker (1028-214)", () => {
  it("RDP1: sin fecha dice 'Elegir fecha'; con fecha la muestra; compacto es solo el ícono con etiqueta", () => {
    const { rerender } = render(<RateFromDatePicker value={null} onPick={vi.fn()} testId="p" />);
    expect(screen.getByTestId("p")).toHaveTextContent("workOrders.paymentPlan.rateFromDatePick");
    expect(screen.getByTestId("p")).toHaveAttribute("aria-label", "workOrders.paymentPlan.rateFromDateAria");

    rerender(<RateFromDatePicker value="2026-10-09" onPick={vi.fn()} testId="p" />);
    expect(screen.getByTestId("p")).toHaveTextContent("09/10/2026");

    rerender(<RateFromDatePicker value="2026-10-09" onPick={vi.fn()} testId="p" compact />);
    expect(screen.getByTestId("p")).toHaveTextContent("");
    expect(screen.getByTestId("p")).toHaveAttribute("title", "workOrders.paymentPlan.rateFromDateAria");
  });

  it("RDP2: elegir un día devuelve yyyy-MM-dd en hora local y cierra el calendario", () => {
    const onPick = vi.fn();
    render(<RateFromDatePicker value={null} onPick={onPick} testId="p" />);
    fireEvent.click(screen.getByTestId("p"));

    fireEvent.click(dayButton(1));

    const now = new Date();
    expect(onPick).toHaveBeenCalledWith(format(new Date(now.getFullYear(), now.getMonth(), 1), "yyyy-MM-dd"));
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("RDP4: mientras carga el TC, el botón gira, avisa que está ocupado y no deja elegir otra fecha", () => {
    render(<RateFromDatePicker value={null} onPick={vi.fn()} testId="p" loading />);
    expect(screen.getByTestId("p")).toBeDisabled();
    expect(screen.getByTestId("p")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("p").querySelector(".animate-spin")).not.toBeNull();
  });

  it("RDP3: deshabilitado no abre, y los días futuros no se pueden elegir", () => {
    const { rerender } = render(<RateFromDatePicker value={null} onPick={vi.fn()} testId="p" disabled />);
    expect(screen.getByTestId("p")).toBeDisabled();

    const onPick = vi.fn();
    rerender(<RateFromDatePicker value={null} onPick={onPick} testId="p" />);
    fireEvent.click(screen.getByTestId("p"));
    // Pasar al mes siguiente: todos sus días son futuros.
    fireEvent.click(screen.getAllByRole("button").find((b) => b.getAttribute("name") === "next-month")!);
    fireEvent.click(dayButton(15));
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("RateFromDatePicker: límites y etiqueta propios (conta/fecha_pasada)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("RDP5: con maxDate, un navegador ya en 'mañana' no ofrece ese día, pero sí el último permitido", () => {
    // Hora local del navegador: 10/12/2026. La Paz (maxDate) todavía está en el 09/12.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 10, 9, 0, 0));
    const onPick = vi.fn();
    render(<RateFromDatePicker value={null} onPick={onPick} testId="p" maxDate="2026-12-09" />);
    fireEvent.click(screen.getByTestId("p"));

    expect(dayButton(10)).toBeDisabled();
    expect(dayButton(9)).not.toBeDisabled();
    fireEvent.click(dayButton(10));
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(dayButton(9));
    expect(onPick).toHaveBeenCalledWith("2026-12-09");
  });

  it("RDP6: con minDate, el día anterior no se puede elegir y el propio minDate sí (inclusivo)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 20, 9, 0, 0));
    const onPick = vi.fn();
    render(<RateFromDatePicker value={null} onPick={onPick} testId="p" minDate="2026-12-05" />);
    fireEvent.click(screen.getByTestId("p"));

    expect(dayButton(4)).toBeDisabled();
    fireEvent.click(dayButton(4));
    expect(onPick).not.toHaveBeenCalled();
    expect(dayButton(5)).not.toBeDisabled();
    fireEvent.click(dayButton(5));
    expect(onPick).toHaveBeenCalledWith("2026-12-05");
  });

  it("RDP7: ariaLabel reemplaza aria-label y title; sin la prop sigue la etiqueta de TC", () => {
    const { rerender } = render(<RateFromDatePicker value={null} onPick={vi.fn()} testId="p" ariaLabel="Fecha real de pago" />);
    expect(screen.getByTestId("p")).toHaveAttribute("aria-label", "Fecha real de pago");
    expect(screen.getByTestId("p")).toHaveAttribute("title", "Fecha real de pago");

    rerender(<RateFromDatePicker value={null} onPick={vi.fn()} testId="p" />);
    expect(screen.getByTestId("p")).toHaveAttribute("aria-label", "workOrders.paymentPlan.rateFromDateAria");
  });
});
