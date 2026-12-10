import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// Idioma controlable: el punto del componente es que el formato NO dependa de él.
const lang = vi.hoisted(() => ({ value: "es" }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: lang.value },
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

import { DateField } from "../DateField";

// El día `n` del mes abierto, tal como lo pinta el calendario (un botón por día).
const dayButton = (n: number) =>
  screen.getAllByRole("gridcell").find((el) => el.textContent === String(n) && !el.className.includes("day-outside"))!;

describe("DateField: fecha con formato fijo DD/MM/YYYY", () => {
  beforeEach(() => {
    lang.value = "es";
    // Hora local 15/12/2026; solo se falsea Date.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 9, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("DF1: sin valor muestra 'common.pickDate'; con valor, dd/MM/yyyy (30 de junio = 30/06/2026, no 06/30)", () => {
    const { rerender } = render(<DateField value="" onChange={vi.fn()} testId="d" />);
    expect(screen.getByTestId("d")).toHaveTextContent("common.pickDate");

    rerender(<DateField value="2026-06-30" onChange={vi.fn()} testId="d" />);
    expect(screen.getByTestId("d")).toHaveTextContent("30/06/2026");
  });

  it("DF2: el formato no cambia con el idioma de la interfaz (en inglés sigue siendo dd/MM/yyyy)", () => {
    lang.value = "en";
    render(<DateField value="2026-08-11" onChange={vi.fn()} testId="d" />);
    expect(screen.getByTestId("d")).toHaveTextContent("11/08/2026");
  });

  it("DF3: elegir un día devuelve yyyy-MM-dd en hora local y cierra el calendario", () => {
    const onChange = vi.fn();
    render(<DateField value="" onChange={onChange} testId="d" />);
    fireEvent.click(screen.getByTestId("d"));
    fireEvent.click(dayButton(10));
    expect(onChange).toHaveBeenCalledWith("2026-12-10");
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("DF4: sin límites ofrece cualquier día (incluso futuro y pasado); con min/max respeta ambos extremos", () => {
    const onChange = vi.fn();
    const { rerender } = render(<DateField value="" onChange={onChange} testId="d" />);
    fireEvent.click(screen.getByTestId("d"));
    expect(dayButton(28)).not.toBeDisabled(); // futuro respecto del 15/12
    expect(dayButton(2)).not.toBeDisabled();
    fireEvent.click(dayButton(2)); // cierra
    onChange.mockClear();

    rerender(<DateField value="" onChange={onChange} testId="d" minDate="2026-12-05" maxDate="2026-12-20" />);
    fireEvent.click(screen.getByTestId("d"));
    expect(dayButton(4)).toBeDisabled();
    expect(dayButton(5)).not.toBeDisabled();
    expect(dayButton(20)).not.toBeDisabled();
    expect(dayButton(21)).toBeDisabled();
    fireEvent.click(dayButton(21));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("DF5: volver a elegir el día ya elegido lo limpia solo con allowClear", () => {
    const onChange = vi.fn();
    const { rerender } = render(<DateField value="2026-12-10" onChange={onChange} testId="d" />);
    fireEvent.click(screen.getByTestId("d"));
    fireEvent.click(dayButton(10));
    expect(onChange).not.toHaveBeenCalled();
    // Sin allowClear el calendario sigue abierto: no se vuelve a pulsar el botón.
    expect(screen.getByRole("grid")).toBeInTheDocument();

    rerender(<DateField value="2026-12-10" onChange={onChange} testId="d" allowClear />);
    fireEvent.click(dayButton(10));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("DF6: deshabilitado no abre el calendario; el id llega al botón para su <label htmlFor>", () => {
    render(
      <>
        <label htmlFor="f">Fecha</label>
        <DateField id="f" value="" onChange={vi.fn()} disabled testId="d" />
      </>,
    );
    expect(screen.getByTestId("d")).toBeDisabled();
    expect(screen.getByLabelText("Fecha")).toBe(screen.getByTestId("d"));
    fireEvent.click(screen.getByTestId("d"));
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("DF7: el calendario siempre tiene 6 semanas (febrero de 2026 ocupa 5 por sí solo), así no cambia de alto entre meses", () => {
    render(<DateField value="2026-02-10" onChange={vi.fn()} testId="d" />);
    fireEvent.click(screen.getByTestId("d"));
    expect(screen.getAllByRole("gridcell")).toHaveLength(42);
  });
});
