import React, { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, type Blocker } from "react-router-dom";
import { InstallmentNotesThread } from "../InstallmentNotesThread";
import { usePageLeaveLock } from "@/hooks/usePageLeaveLock";
import { notificationRefreshState } from "@/lib/notificationNavigation";
import type { InstallmentNote } from "@/hooks/useInstallmentNotes";

// O6 (notif, review R5/M12): el borrador de una nota cuenta como "sin guardar" para el refresco por aviso.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const mutation = { mutate: vi.fn(), isPending: false };
vi.mock("@/hooks/mutations", () => ({
  useAddInstallmentNote: () => mutation,
  useEditInstallmentNote: () => mutation,
  useDeleteInstallmentNote: () => mutation,
}));

const note = (id: string, body: string): InstallmentNote =>
  ({
    note_id: id,
    wo_id: "wo-1",
    installment_id: null,
    author_staff_id: "s-1",
    author_role: "manager",
    body,
    deleted_at: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    author: { first_name: "Ana", last_name: "Perez" },
  }) as unknown as InstallmentNote;

describe("InstallmentNotesThread — onDirtyChange", () => {
  const renderThread = (onDirtyChange: (d: boolean) => void, notes: InstallmentNote[] = []) =>
    render(
      <InstallmentNotesThread
        woId="wo-1"
        installmentId={null}
        notes={notes}
        currentStaffId="s-1"
        canWrite
        onDirtyChange={onDirtyChange}
      />,
    );

  it("avisa sucio al escribir y limpio al borrar o enviar", () => {
    const onDirty = vi.fn();
    renderThread(onDirty);
    expect(onDirty).toHaveBeenLastCalledWith(false);
    const box = screen.getByLabelText("workOrders.paymentPlan.notesAdd", { selector: "textarea" });
    fireEvent.change(box, { target: { value: "hola" } });
    expect(onDirty).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: /workOrders.paymentPlan.notesAdd/ }));
    expect(onDirty).toHaveBeenLastCalledWith(false);
  });

  it("solo espacios no cuenta como borrador", () => {
    const onDirty = vi.fn();
    renderThread(onDirty);
    const box = screen.getByLabelText("workOrders.paymentPlan.notesAdd", { selector: "textarea" });
    fireEvent.change(box, { target: { value: "   " } });
    expect(onDirty).not.toHaveBeenCalledWith(true);
  });

  it("una edicion con cambios es sucia; cancelar la deja limpia", () => {
    const onDirty = vi.fn();
    renderThread(onDirty, [note("n1", "original")]);
    fireEvent.click(screen.getByLabelText("workOrders.paymentPlan.notesEdit"));
    // Abrir la edicion sin tocar el texto no es un cambio.
    expect(onDirty).not.toHaveBeenCalledWith(true);
    fireEvent.change(screen.getByDisplayValue("original"), { target: { value: "original editado" } });
    expect(onDirty).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(onDirty).toHaveBeenLastCalledWith(false);
  });

  it("al desmontarse deja de contar", () => {
    const onDirty = vi.fn();
    const { unmount } = renderThread(onDirty);
    fireEvent.change(screen.getByLabelText("workOrders.paymentPlan.notesAdd", { selector: "textarea" }), {
      target: { value: "pendiente" },
    });
    expect(onDirty).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onDirty).toHaveBeenLastCalledWith(false);
  });
});

describe("borrador de nota + proteccion de salida (CA-O6-04)", () => {
  let lastBlocker: Blocker | null = null;

  function Page() {
    const [notesDirty, setNotesDirty] = useState(false);
    // El formulario principal esta limpio: solo el borrador de la nota protege la pantalla.
    const { blocker } = usePageLeaveLock({ locked: true, isDirty: false || notesDirty });
    lastBlocker = blocker;
    return (
      <>
        <div data-testid="state">{blocker.state}</div>
        <InstallmentNotesThread
          woId="wo-1"
          installmentId={null}
          notes={[]}
          canWrite
          onDirtyChange={setNotesDirty}
        />
      </>
    );
  }

  const setup = () => {
    const router = createMemoryRouter([{ path: "/wo", element: <Page /> }], { initialEntries: ["/wo"] });
    render(<RouterProvider router={router} />);
    return router;
  };

  it("con un borrador, el clic de aviso a la misma OT bloquea y 'Quedarme' conserva el texto", async () => {
    const router = setup();
    const box = () => screen.getByLabelText("workOrders.paymentPlan.notesAdd", { selector: "textarea" }) as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: "mi respuesta" } });
    await act(async () => {
      await router.navigate("/wo", { state: notificationRefreshState(), replace: true });
    });
    expect(screen.getByTestId("state").textContent).toBe("blocked");
    await act(async () => {
      (lastBlocker as Extract<Blocker, { state: "blocked" }>).reset();
    });
    expect(screen.getByTestId("state").textContent).toBe("unblocked");
    expect(box().value).toBe("mi respuesta");
  });

  it("sin borrador, el mismo clic no bloquea", async () => {
    const router = setup();
    const state = notificationRefreshState();
    await act(async () => {
      await router.navigate("/wo", { state, replace: true });
    });
    expect(screen.getByTestId("state").textContent).toBe("unblocked");
    expect(router.state.location.state).toEqual(state);
  });
});
