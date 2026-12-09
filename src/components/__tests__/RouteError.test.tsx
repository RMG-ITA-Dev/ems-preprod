import React, { Suspense, lazy } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, Outlet } from "react-router-dom";
import es from "@/locales/es.json";

// Caso del incidente: una pestaña abierta antes de un despliegue pide el chunk diferido de una
// ruta; el servidor devuelve HTML y la importación dinámica rechaza. El errorElement de la ruta
// raíz tiene que mostrar la pantalla de recuperación en vez de "Unexpected Application Error!".

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], es) ??
      key,
    i18n: { language: "es" },
  }),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import RouteError from "../RouteError";
import { logger } from "@/lib/logger";

const CHUNK_ERROR =
  "Failed to fetch dynamically imported module: https://ems.example/assets/FundRequests-abc123.js";

function renderWithFailingLazyRoute() {
  const FailingPage = lazy(() => Promise.reject(new TypeError(CHUNK_ERROR)));
  const router = createMemoryRouter(
    [
      {
        element: (
          <Suspense fallback={<div>cargando</div>}>
            <Outlet />
          </Suspense>
        ),
        errorElement: <RouteError />,
        children: [{ path: "/fund-requests", element: <FailingPage /> }],
      },
    ],
    { initialEntries: ["/fund-requests"] },
  );
  return render(<RouterProvider router={router} />);
}

describe("RouteError", () => {
  const originalLocation = window.location;
  let mockReload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    // React y React Router escriben el error capturado en consola; es esperado aquí.
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockReload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { ...originalLocation, reload: mockReload },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: originalLocation,
    });
  });

  it("muestra el aviso de EMS cuando falla la importación diferida de la ruta", async () => {
    renderWithFailingLazyRoute();

    expect(await screen.findByRole("heading", { name: "No se pudo cargar la página" })).toBeInTheDocument();
    expect(screen.getByText("Recárgala para volver a intentarlo.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Recargar página" })).toBeEnabled();
  });

  it("no expone el detalle técnico en pantalla y lo registra con logger.error", async () => {
    renderWithFailingLazyRoute();
    await screen.findByRole("heading", { name: "No se pudo cargar la página" });

    expect(screen.queryByText(/Failed to fetch dynamically imported module/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unexpected Application Error/i)).not.toBeInTheDocument();
    expect(logger.error).toHaveBeenCalledWith(
      "Route error caught by RouteError:",
      expect.objectContaining({ message: CHUNK_ERROR }),
    );
  });

  it("al pulsar recargar pide la recarga y deshabilita el botón", async () => {
    renderWithFailingLazyRoute();
    const button = await screen.findByRole("button", { name: "Recargar página" });

    fireEvent.click(button);

    expect(mockReload).toHaveBeenCalledTimes(1);
    const busy = screen.getByRole("button", { name: "Recargando…" });
    expect(busy).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Recargando…");
  });

  it("si el documento sigue abierto tras 3 s vuelve a habilitar el botón sin recargar de nuevo", async () => {
    renderWithFailingLazyRoute();
    const button = await screen.findByRole("button", { name: "Recargar página" });

    vi.useFakeTimers();
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Recargando…" })).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByRole("button", { name: "Recargando…" })).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("button", { name: "Recargar página" })).toBeEnabled();
    // El temporizador solo rehabilita el botón; nunca dispara otra recarga.
    expect(mockReload).toHaveBeenCalledTimes(1);

    // Un segundo intento manual sí pide otra recarga.
    fireEvent.click(screen.getByRole("button", { name: "Recargar página" }));
    expect(mockReload).toHaveBeenCalledTimes(2);
  });

  it("limpia el temporizador al desmontar", async () => {
    const { unmount } = renderWithFailingLazyRoute();
    const button = await screen.findByRole("button", { name: "Recargar página" });

    vi.useFakeTimers();
    fireEvent.click(button);
    unmount();

    expect(vi.getTimerCount()).toBe(0);
    expect(mockReload).toHaveBeenCalledTimes(1);
  });
});
