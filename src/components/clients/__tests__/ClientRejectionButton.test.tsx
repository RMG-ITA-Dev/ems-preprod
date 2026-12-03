// Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §9.3): botón Rechazar de la ficha. Solo para quien
// activa y con el cliente Pendiente; motivo obligatorio de hasta 1000; si el servidor rechaza, el motivo se conserva
// y el error queda dentro del diálogo.

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params && Object.keys(params).length ? `${key} ${JSON.stringify(params)}` : key,
    i18n: { language: "es" },
  }),
}));

let canActivate = true;
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (p: string) => (p === "client.activate" ? canActivate : false) }),
}));

const invalidateQueries = vi.fn();
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries }) }));

const mutateAsync = vi.fn();
let isPending = false;
vi.mock("@/hooks/mutations", () => ({
  useRejectClient: () => ({ mutateAsync, isPending }),
}));

import { ClientRejectionButton } from "@/components/clients/ClientRejectionButton";

const props = { clientId: "c-1", clientName: "ACME S.A.", status: "pending" as const };
const button = () => screen.getByRole("button", { name: "client.reject.button" });
const confirm = () => screen.getByRole("button", { name: "client.reject.confirm" });

beforeEach(() => {
  vi.clearAllMocks();
  canActivate = true;
  isPending = false;
});

describe("ClientRejectionButton — quién lo ve", () => {
  it("quien activa, con el cliente Pendiente", () => {
    render(<ClientRejectionButton {...props} />);
    expect(button()).toBeEnabled();
  });

  it("sin client.activate no se muestra", () => {
    canActivate = false;
    const { container } = render(<ClientRejectionButton {...props} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("solo en Pendiente: no en Activo, Rechazado ni Inactivo", () => {
    for (const status of ["active", "rejected", "inactive"] as const) {
      const { container, unmount } = render(<ClientRejectionButton {...props} status={status} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it("con cambios sin guardar: deshabilitado y explica por qué", () => {
    render(<ClientRejectionButton {...props} isDirty />);
    expect(button()).toBeDisabled();
    expect(document.getElementById("client-reject-hint")).toHaveTextContent("client.reject.unsavedChanges");
  });

  it("mientras la ficha guarda o elimina: deshabilitado", () => {
    render(<ClientRejectionButton {...props} disabled />);
    expect(button()).toBeDisabled();
  });
});

describe("ClientRejectionButton — diálogo", () => {
  it("el motivo es obligatorio: sin texto (o solo espacios) no se confirma", async () => {
    const user = userEvent.setup();
    render(<ClientRejectionButton {...props} />);
    await user.click(button());
    expect(confirm()).toBeDisabled();
    await user.type(screen.getByLabelText("client.reject.reasonLabel"), "   ");
    expect(confirm()).toBeDisabled();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("más de 1000 caracteres: no se confirma y el contador lo marca", async () => {
    const user = userEvent.setup();
    render(<ClientRejectionButton {...props} />);
    await user.click(button());
    fireEvent.change(screen.getByLabelText("client.reject.reasonLabel"), { target: { value: "m".repeat(1001) } });
    expect(confirm()).toBeDisabled();
    expect(screen.getByText(/client.reject.reasonCount/)).toHaveClass("text-destructive");
  });

  it("confirmar manda el motivo sin espacios en los extremos y cierra", async () => {
    const user = userEvent.setup();
    mutateAsync.mockResolvedValue(undefined);
    render(<ClientRejectionButton {...props} />);
    await user.click(button());
    await user.type(screen.getByLabelText("client.reject.reasonLabel"), "  Falta el NIT  ");
    await user.click(confirm());
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ clientId: "c-1", reason: "Falta el NIT" }));
    await waitFor(() => expect(screen.queryByText("client.reject.confirmTitle")).not.toBeInTheDocument());
  });

  it("si el servidor rechaza, muestra el motivo, conserva lo escrito y refresca si ya no está Pendiente", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue({ message: "CLIENT_NOT_PENDING: solo se puede rechazar un cliente pendiente" });
    render(<ClientRejectionButton {...props} />);
    await user.click(button());
    await user.type(screen.getByLabelText("client.reject.reasonLabel"), "Duplicado");
    await user.click(confirm());
    expect(await screen.findByRole("alert")).toHaveTextContent("client.reject.errors.CLIENT_NOT_PENDING");
    expect(screen.getByLabelText("client.reject.reasonLabel")).toHaveValue("Duplicado");
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["clients_full"] });
  });

  it("un error sin código muestra el mensaje genérico", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue(new Error("network error"));
    render(<ClientRejectionButton {...props} />);
    await user.click(button());
    await user.type(screen.getByLabelText("client.reject.reasonLabel"), "x");
    await user.click(confirm());
    expect(await screen.findByRole("alert")).toHaveTextContent("client.reject.errors.generic");
  });

  it("mientras rechaza no se puede volver a confirmar ni cancelar", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ClientRejectionButton {...props} />);
    await user.click(button());
    isPending = true;
    rerender(<ClientRejectionButton {...props} />);
    const dialogButtons = Array.from(screen.getByRole("alertdialog").querySelectorAll("button"));
    expect(dialogButtons.length).toBeGreaterThanOrEqual(2);
    for (const b of dialogButtons) expect(b).toBeDisabled();
  });
});
