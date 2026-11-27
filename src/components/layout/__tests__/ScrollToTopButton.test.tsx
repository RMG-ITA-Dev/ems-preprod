import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ScrollToTopButton } from "../ScrollToTopButton";
import { MAIN_CONTENT_ID } from "@/lib/scrollToTop";
import { useScrollToTopVisibility, SHORT_VIEWPORT_QUERY } from "@/hooks/useScrollToTopVisibility";

// Plan: docs/plan-boton-volver-arriba-consolidado.md (§4.3, §4.4, §4.6, §6).

let mockLanguage = "es";
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      key === "common.backToTop" ? (mockLanguage === "es" ? "Volver arriba" : "Back to top") : key,
    i18n: { language: mockLanguage },
  }),
}));

const originalMatchMedia = window.matchMedia;
let shortViewport = false;
let reducedMotion = false;

function installMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches:
        (query === SHORT_VIEWPORT_QUERY && shortViewport) ||
        (query.includes("prefers-reduced-motion") && reducedMotion),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function setScrollY(y: number) {
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: y });
}

function scrollTo(y: number) {
  setScrollY(y);
  act(() => {
    window.dispatchEvent(new Event("scroll"));
  });
}

let lastPath = "";
function LocationProbe() {
  lastPath = useLocation().pathname;
  return null;
}

/** Arnés mínimo con el mismo cableado que AppHeader: hook + botón + <main> destino del foco. */
function Harness({ canHideHeader }: { canHideHeader?: () => boolean }) {
  const { showBackToTop, headerHidden } = useScrollToTopVisibility({ canHideHeader });
  return (
    <>
      <header data-testid="header" data-hidden={headerHidden}>
        <ScrollToTopButton visible={showBackToTop} />
      </header>
      <main id={MAIN_CONTENT_ID} tabIndex={-1} />
      <LocationProbe />
    </>
  );
}

function renderHarness(props: { canHideHeader?: () => boolean } = {}) {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <TooltipProvider>
        <Harness {...props} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

const button = () => screen.getByRole("button", { name: "Volver arriba", hidden: true });
const header = () => screen.getByTestId("header");

describe("ScrollToTopButton + useScrollToTopVisibility", () => {
  beforeEach(() => {
    mockLanguage = "es";
    shortViewport = false;
    reducedMotion = false;
    installMatchMedia();
    setScrollY(0);
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 800 });
    // rAF síncrono: cada evento de scroll se procesa de inmediato.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: originalMatchMedia });
  });

  it("arriba de la página el botón está oculto", () => {
    renderHarness();
    expect(button()).toHaveAttribute("data-visible", "false");
    expect(button()).toHaveClass("invisible");
  });

  it("aparece al pasar una pantalla y se vuelve a ocultar al subir", () => {
    renderHarness();
    scrollTo(801);
    expect(button()).toHaveAttribute("data-visible", "true");
    scrollTo(400);
    expect(button()).toHaveAttribute("data-visible", "false");
  });

  it("recalcula en resize cuando cambia el alto de la ventana", () => {
    renderHarness();
    scrollTo(700);
    expect(button()).toHaveAttribute("data-visible", "false");
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 600 });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(button()).toHaveAttribute("data-visible", "true");
  });

  it("al hacer clic sube con scroll suave, mueve el foco a <main> y no navega", () => {
    renderHarness();
    scrollTo(2000);
    fireEvent.click(button());
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(document.activeElement).toBe(document.getElementById(MAIN_CONTENT_ID));
    expect(lastPath).toBe("/dashboard");
  });

  it("con prefers-reduced-motion sube sin animación", () => {
    reducedMotion = true;
    renderHarness();
    scrollTo(2000);
    fireEvent.click(button());
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });

  it("usa la etiqueta traducida en inglés", () => {
    mockLanguage = "en";
    renderHarness();
    expect(screen.getByRole("button", { name: "Back to top", hidden: true })).toBeInTheDocument();
  });

  it("quita los listeners al desmontar", () => {
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const { unmount } = renderHarness();
    unmount();
    const removed = removeSpy.mock.calls.map(([type]) => type);
    expect(removed).toEqual(expect.arrayContaining(["scroll", "resize"]));
  });

  describe("pantallas bajas (max-height: 500px)", () => {
    it("bajar esconde el header y subir lo muestra", () => {
      shortViewport = true;
      renderHarness();
      scrollTo(200);
      expect(header()).toHaveAttribute("data-hidden", "true");
      scrollTo(150);
      expect(header()).toHaveAttribute("data-hidden", "false");
    });

    it("ignora movimientos menores a la tolerancia", () => {
      shortViewport = true;
      renderHarness();
      scrollTo(200);
      expect(header()).toHaveAttribute("data-hidden", "true");
      scrollTo(195);
      expect(header()).toHaveAttribute("data-hidden", "true");
    });

    it("arriba de la página el header siempre se ve", () => {
      shortViewport = true;
      renderHarness();
      scrollTo(300);
      expect(header()).toHaveAttribute("data-hidden", "true");
      scrollTo(10);
      expect(header()).toHaveAttribute("data-hidden", "false");
    });

    it("no se esconde si canHideHeader lo impide (menú abierto o foco de teclado)", () => {
      shortViewport = true;
      renderHarness({ canHideHeader: () => false });
      scrollTo(300);
      expect(header()).toHaveAttribute("data-hidden", "false");
    });
  });

  it("en pantallas normales la dirección del scroll no esconde el header", () => {
    renderHarness();
    scrollTo(300);
    scrollTo(1200);
    expect(header()).toHaveAttribute("data-hidden", "false");
  });

  describe("frames pendientes de requestAnimationFrame", () => {
    // rAF en cola con IDs distintos de cero: el callback espera hasta flush(), como en el navegador.
    let pending: Map<number, FrameRequestCallback>;
    let rafSpy: ReturnType<typeof vi.spyOn>;
    let cancelSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      pending = new Map();
      let nextId = 1;
      rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
        const id = nextId++;
        pending.set(id, cb);
        return id;
      });
      cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
        pending.delete(id);
      });
    });

    function flush() {
      act(() => {
        const callbacks = [...pending.values()];
        pending.clear();
        callbacks.forEach((cb) => cb(0));
      });
    }

    it("agrupa varios eventos de scroll en un solo frame", () => {
      renderHarness();
      scrollTo(300);
      scrollTo(600);
      scrollTo(900);
      expect(rafSpy).toHaveBeenCalledTimes(1);
      expect(button()).toHaveAttribute("data-visible", "false");

      flush();
      expect(button()).toHaveAttribute("data-visible", "true");

      // Ya procesado el frame, el siguiente scroll agenda uno nuevo.
      scrollTo(100);
      expect(rafSpy).toHaveBeenCalledTimes(2);
    });

    it("al desmontar cancela el frame pendiente", () => {
      const { unmount } = renderHarness();
      scrollTo(900);
      const frameId = rafSpy.mock.results[0]?.value;
      expect(frameId).toBeGreaterThan(0);

      unmount();
      expect(cancelSpy).toHaveBeenCalledWith(frameId);
      expect(pending.size).toBe(0);
    });
  });
});
