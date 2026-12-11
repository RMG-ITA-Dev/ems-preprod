import React from "react";
import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, type Blocker } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useNotificationRefreshKey } from "../useNotificationRefresh";
import { notificationRefreshState } from "@/lib/notificationNavigation";
import { usePageLeaveLock } from "../usePageLeaveLock";

let setDirtyExterno: (v: boolean) => void = () => undefined;
let blockerExterno: Blocker | null = null;

// Pantalla que declara cambios sin guardar como lo hacen los formularios (usePageLeaveLock).
function PantallaConLock({ inicial }: { inicial: boolean }) {
  const [dirty, setDirty] = React.useState(inicial);
  setDirtyExterno = setDirty;
  const { blocker } = usePageLeaveLock({ locked: dirty, isDirty: dirty });
  blockerExterno = blocker;
  return null;
}

function Probe({ conLock = false, sucia = false }: { conLock?: boolean; sucia?: boolean }) {
  const key = useNotificationRefreshKey();
  return (
    <div>
      <div data-testid="key">{key}</div>
      {/* Un formulario real vuelve limpio tras remontarse: solo el primer montaje nace sucio. */}
      {conLock && <PantallaConLock key={key} inicial={sucia && key === 0} />}
    </div>
  );
}

const setup = (initialState?: unknown, opts: { conLock?: boolean; sucia?: boolean } = {}) => {
  const client = new QueryClient();
  const spy = vi.spyOn(client, "invalidateQueries");
  const router = createMemoryRouter([{ path: "/p", element: <Probe {...opts} /> }, { path: "/q", element: <Probe /> }], {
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

  it("si el usuario navego a otra ubicacion durante la espera, no remonta la pantalla nueva", async () => {
    const { router, spy } = setup();
    let resolve!: () => void;
    spy.mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    await act(async () => {
      await router.navigate("/q");
    });
    await act(async () => {
      resolve();
    });
    expect(screen.getByTestId("key").textContent).toBe("0");
  });

  it("si la pantalla quedo con cambios sin guardar durante la espera, no remonta (y conserva la edicion)", async () => {
    const { router, spy } = setup(undefined, { conLock: true, sucia: false });
    let resolve!: () => void;
    spy.mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    await act(async () => {
      setDirtyExterno(true);
    });
    await act(async () => {
      resolve();
    });
    expect(screen.getByTestId("key").textContent).toBe("0");
  });

  it("si seguia limpia al terminar la espera, remonta", async () => {
    const { router, spy } = setup(undefined, { conLock: true, sucia: false });
    let resolve!: () => void;
    spy.mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    await act(async () => {
      setDirtyExterno(true);
      setDirtyExterno(false);
    });
    await act(async () => {
      resolve();
    });
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  // R11: el descarte confirmado se aplica al confirmar; lo escrito despues no se pierde al terminar el refetch.
  const confirmarDescarte = async (spy: ReturnType<typeof setup>["spy"], router: ReturnType<typeof setup>["router"]) => {
    let resolve!: () => void;
    spy.mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    await act(async () => {
      await router.navigate("/p", { state: notificationRefreshState(), replace: true });
    });
    expect(blockerExterno?.state).toBe("blocked");
    expect(spy).not.toHaveBeenCalled();
    await act(async () => {
      (blockerExterno as Extract<Blocker, { state: "blocked" }>).proceed();
    });
    expect(spy).toHaveBeenCalledTimes(1);
    return resolve;
  };

  it("sucia al iniciar y descarte confirmado: remonta de inmediato, sin esperar el refetch", async () => {
    const { router, spy } = setup(undefined, { conLock: true, sucia: true });
    await confirmarDescarte(spy, router);
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  it("tras confirmar el descarte, lo escrito durante la espera no se pierde al terminar el refetch", async () => {
    const { router, spy } = setup(undefined, { conLock: true, sucia: true });
    const resolve = await confirmarDescarte(spy, router);
    await act(async () => {
      setDirtyExterno(true);
    });
    await act(async () => {
      resolve();
    });
    expect(screen.getByTestId("key").textContent).toBe("1");
  });

  it("tras confirmar el descarte, si la pantalla queda limpia, remonta otra vez al terminar el refetch", async () => {
    const { router, spy } = setup(undefined, { conLock: true, sucia: true });
    const resolve = await confirmarDescarte(spy, router);
    await act(async () => {
      resolve();
    });
    expect(screen.getByTestId("key").textContent).toBe("2");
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
