import React from "react";
import { describe, it, expect } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, type Blocker } from "react-router-dom";
import { usePageLeaveLock, hasDirtyPageLock } from "../usePageLeaveLock";
import { notificationRefreshState } from "@/lib/notificationNavigation";

// O6 (notif): un clic de aviso hacia la pantalla actual se trata como salida SOLO con datos sin guardar.

let lastBlocker: Blocker | null = null;

function Page({ locked, isDirty }: { locked: boolean; isDirty: boolean }) {
  const { blocker } = usePageLeaveLock({ locked, isDirty });
  lastBlocker = blocker;
  return <div data-testid="state">{blocker.state}</div>;
}

const setup = (locked: boolean, isDirty: boolean) => {
  const router = createMemoryRouter(
    [
      { path: "/edit", element: <Page locked={locked} isDirty={isDirty} /> },
      { path: "/other", element: <div>other</div> },
    ],
    { initialEntries: ["/edit"] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

describe("usePageLeaveLock — refresco por aviso (O6)", () => {
  it("con cambios sin guardar, un nonce hacia la misma ruta bloquea (CA-O6-04)", async () => {
    const router = setup(true, true);
    await act(async () => {
      await router.navigate("/edit", { state: notificationRefreshState(), replace: true });
    });
    expect(screen.getByTestId("state").textContent).toBe("blocked");
  });

  it("'Quedarme' (reset) conserva la pantalla y deja de bloquear", async () => {
    const router = setup(true, true);
    await act(async () => {
      await router.navigate("/edit", { state: notificationRefreshState(), replace: true });
    });
    await act(async () => {
      (lastBlocker as Extract<Blocker, { state: "blocked" }>).reset();
    });
    expect(screen.getByTestId("state").textContent).toBe("unblocked");
    expect(router.state.location.state).toBeNull();
  });

  it("'Salir de todas formas' (proceed) completa la navegacion con el nonce", async () => {
    const router = setup(true, true);
    const state = notificationRefreshState();
    await act(async () => {
      await router.navigate("/edit", { state, replace: true });
    });
    await act(async () => {
      (lastBlocker as Extract<Blocker, { state: "blocked" }>).proceed();
    });
    expect(router.state.location.state).toEqual(state);
  });

  it("sin cambios sin guardar no bloquea y navega (CA-O6-05)", async () => {
    const router = setup(true, false);
    const state = notificationRefreshState();
    await act(async () => {
      await router.navigate("/edit", { state, replace: true });
    });
    expect(screen.getByTestId("state").textContent).toBe("unblocked");
    expect(router.state.location.state).toEqual(state);
  });

  it("una navegacion a la misma ruta SIN nonce no bloquea, aunque haya cambios", async () => {
    const router = setup(true, true);
    await act(async () => {
      await router.navigate("/edit?x=1");
    });
    expect(screen.getByTestId("state").textContent).toBe("unblocked");
  });

  it("locked + otra ruta bloquea como antes (CA-O6-07)", async () => {
    const router = setup(true, false);
    await act(async () => {
      await router.navigate("/other");
    });
    expect(screen.getByTestId("state").textContent).toBe("blocked");
  });

  it("sin locked y sin cambios, otra ruta navega libre", async () => {
    const router = setup(false, false);
    await act(async () => {
      await router.navigate("/other");
    });
    expect(router.state.location.pathname).toBe("/other");
  });

  it("registra las pantallas con cambios sin guardar y las libera al desmontar (R9)", async () => {
    expect(hasDirtyPageLock()).toBe(false);
    const router = setup(true, true);
    expect(hasDirtyPageLock()).toBe(true);
    await act(async () => {
      await router.navigate("/other");
    });
    await act(async () => {
      (lastBlocker as Extract<Blocker, { state: "blocked" }>).proceed();
    });
    expect(hasDirtyPageLock()).toBe(false);
  });

  it("una pantalla limpia no cuenta como sucia", () => {
    setup(true, false);
    expect(hasDirtyPageLock()).toBe(false);
  });
});
