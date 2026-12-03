import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md §5.3): la ficha coordina la eliminación. Al confirmarse
// libera el bloqueo de salida (locked: true) y navega una sola vez; mientras elimina, Guardar, Activar y Cancelar quedan
// deshabilitados; y muestra quién creó el cliente.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
}));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate, useParams: () => ({ id: "cli-1" }) };
});

const client = {
  client_id: "cli-1",
  client_legal_name: "ACME",
  is_active: true,
  created_at: "2026-11-02T15:00:00Z",
  created_by: { first_name: "Ana", last_name: "Pérez" },
};
vi.mock("@/hooks/useEmsData", () => ({
  useClientsFull: () => ({ data: [client], isLoading: false, isError: false, refetch: vi.fn() }),
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: any) => <div>{children}</div>,
}));
const allowNextNavigation = vi.fn();
vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: () => ({ blocker: { state: "unblocked" as const }, allowNextNavigation }),
}));
vi.mock("@/components/ui/leave-page-dialog", () => ({ LeavePageDialog: () => null }));
vi.mock("@/hooks/useAuthorization", () => ({ useAuthorization: () => ({ can: () => true }) }));
vi.mock("@/hooks/useCurrentStaff", () => ({ useCurrentStaff: () => ({ staffRecord: null, isLoading: false }) }));
vi.mock("@/components/clients/ClientRejectionButton", () => ({ ClientRejectionButton: () => null }));
vi.mock("@/components/clients/ClientEngagementsTable", () => ({ ClientEngagementsTable: () => null }));
vi.mock("@/components/forms/ClientForm", () => ({ ClientForm: () => null }));

let activationDisabled: boolean | undefined;
vi.mock("@/components/clients/ClientActivationButton", () => ({
  ClientActivationButton: ({ disabled }: { disabled?: boolean }) => {
    activationDisabled = disabled;
    return null;
  },
}));

// Doble del botón: expone los callbacks que la ficha le pasa.
let deleteProps: { onDeleted: () => void; onDeletingChange?: (d: boolean) => void; disabled?: boolean } | null = null;
vi.mock("@/components/clients/ClientDeleteButton", () => ({
  ClientDeleteButton: (props: any) => {
    deleteProps = props;
    return <div data-testid="delete-button" />;
  },
}));

import ClientEdit from "../ClientEdit";

beforeEach(() => {
  vi.clearAllMocks();
  deleteProps = null;
  activationDisabled = undefined;
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <ClientEdit />
    </MemoryRouter>,
  );

describe("ClientEdit — eliminar cliente", () => {
  it("monta el botón de eliminar junto a las acciones del registro", () => {
    renderPage();
    expect(screen.getByTestId("delete-button")).toBeInTheDocument();
    expect(deleteProps?.disabled).toBe(false);
  });

  it("al confirmarse la eliminación libera el bloqueo de salida y navega una vez", () => {
    renderPage();
    act(() => deleteProps!.onDeleted());
    expect(allowNextNavigation).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith("/clients");
    // El bloqueo se libera antes de navegar.
    expect(allowNextNavigation.mock.invocationCallOrder[0]).toBeLessThan(mockNavigate.mock.invocationCallOrder[0]);
  });

  it("mientras elimina, Guardar, Cancelar y Activar quedan deshabilitados", () => {
    renderPage();
    expect(screen.getByRole("button", { name: "common.cancel" })).toBeEnabled();
    act(() => deleteProps!.onDeletingChange!(true));
    expect(screen.getByRole("button", { name: "common.cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "common.saveChanges" })).toBeDisabled();
    expect(activationDisabled).toBe(true);
    expect(mockNavigate).not.toHaveBeenCalled();

    act(() => deleteProps!.onDeletingChange!(false));
    expect(screen.getByRole("button", { name: "common.cancel" })).toBeEnabled();
  });

  it("muestra quién creó el cliente", () => {
    renderPage();
    expect(screen.getByText("client.createdBy")).toBeInTheDocument();
  });
});
