import React from "react";
import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useNotificationRefreshKey } from "../useNotificationRefresh";
import { notificationRefreshState } from "@/lib/notificationNavigation";

function Probe() {
  const key = useNotificationRefreshKey();
  return <div data-testid="key">{key}</div>;
}

const setup = (initialState?: unknown) => {
  const client = new QueryClient();
  const spy = vi.spyOn(client, "invalidateQueries");
  const router = createMemoryRouter([{ path: "/p", element: <Probe /> }], {
    initialEntries: [{ pathname: "/p", state: initialState }],
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, spy };
};

describe("useNotificationRefreshKey (O6)", () => {
  it("un nonce nuevo invalida la cache una vez y sube la clave en 1 (CA-O6-03)", async () => {
    const { router, spy } = setup();
    expect(screen.getByTestId("key").textContent).toBe("0");
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  it("dos clics seguidos son dos refrescos", async () => {
    const { router, spy } = setup();
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("key").textContent).toBe("2");
  });

  it("la clave no sube hasta que termina el refetch (respuesta diferida)", async () => {
    const { router, spy } = setup();
    let resolve!: () => void;
    spy.mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("key").textContent).toBe("0");
    await act(async () => {
      resolve();
    });
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  it("dos clics con el primer refetch pendiente: solo el ultimo remonta", async () => {
    const { router, spy } = setup();
    const resolvers: Array<() => void> = [];
    spy.mockImplementation(() => new Promise<void>((r) => { resolvers.push(r); }));
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]();
    });
    expect(screen.getByTestId("key").textContent).toBe("1");
    // El primero termina tarde: es obsoleto y no vuelve a remontar.
    await act(async () => {
      resolvers[0]();
    });
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  it("un refetch que falla igual remonta", async () => {
    const { router, spy } = setup();
    spy.mockImplementation(() => Promise.reject(new Error("red")));
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  it("el mismo nonce repetido no refresca de nuevo", async () => {
    const { router, spy } = setup();
    const state = notificationRefreshState();
    await act(async () => {
      await router.navigate("/p", { state, replace: true });
    });
    await act(async () => {
      await router.navigate("/p?x=1", { state, replace: true });
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  it("sin nonce no hace nada", async () => {
    const { router, spy } = setup();
    await act(async () => {
      await router.navigate("/p?x=1");
    });
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId("key").textContent).toBe("0");
  });

  it("un nonce que ya venia en el historial al montar (F5) no cuenta", () => {
    const { spy } = setup(notificationRefreshState());
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId("key").textContent).toBe("0");
  });
});
