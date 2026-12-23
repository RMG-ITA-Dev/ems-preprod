// Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md §5.3): botón de la ficha. Se ofrece al admin y al creador
// de un cliente Inactivo; la vista previa decide si se habilita; la confirmación lista lo que cae en cascada y, si el
// servidor rechaza, muestra el motivo y sigue abierta.

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params && Object.keys(params).length ? `${key} ${JSON.stringify(params)}` : key,
    i18n: { language: "es" },
  }),
}));

let roleKey = "admin";
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => true, roleKey }),
}));

let staffId: string | null = "staff-me";
let staffLoading = false;
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: staffId ? { staff_id: staffId } : null, isLoading: staffLoading }),
}));

type Preview = {
  isError?: boolean;
  isSuccess?: boolean;
  isFetching?: boolean;
  data?: { can_delete: boolean; reason: string | null; engagements: any[] };
};
let preview: Preview = {};
const previewArgs: Array<[string | undefined, boolean]> = [];
const refetch = vi.fn();
vi.mock("@/hooks/useClientDeletionPreview", () => ({
  useClientDeletionPreview: (id: string | undefined, enabled: boolean) => {
    previewArgs.push([id, enabled]);
    return { ...preview, refetch };
  },
}));

const mutateAsync = vi.fn();
let isPending = false;
vi.mock("@/hooks/mutations", () => ({
  useDeleteClient: () => ({ mutateAsync, isPending }),
}));

import { ClientDeleteButton } from "@/components/clients/ClientDeleteButton";

const activeClient = {
  client_id: "c-1",
  client_legal_name: "ACME S.A.",
  is_active: true,
  deactivated_at: null,
  created_by_staff_id: "staff-other",
};
const myInactiveClient = {
  ...activeClient,
  is_active: false,
  deactivated_at: "2026-11-30T12:00:00Z",
  created_by_staff_id: "staff-me",
};

const ok = (engagements: any[] = []): Preview => ({
  isSuccess: true,
  data: { can_delete: true, reason: null, engagements },
});

const button = () => screen.getByRole("button", { name: "client.delete.button" });

beforeEach(() => {
  vi.clearAllMocks();
  roleKey = "admin";
  staffId = "staff-me";
  staffLoading = false;
  preview = ok();
  previewArgs.length = 0;
  isPending = false;
});

describe("ClientDeleteButton — quién lo ve", () => {
  it("admin: lo ve sobre un cliente activo ajeno", () => {
    render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    expect(button()).toBeEnabled();
    expect(previewArgs.at(-1)).toEqual(["c-1", true]);
  });

  it("creador: lo ve sobre su cliente Inactivo", () => {
    roleKey = "manager";
    render(<ClientDeleteButton client={myInactiveClient} onDeleted={vi.fn()} />);
    expect(button()).toBeEnabled();
  });

  it("creador: no lo ve sobre su cliente Pendiente ni Activo, y no consulta la vista previa", () => {
    roleKey = "manager";
    const { container, rerender } = render(
      <ClientDeleteButton client={{ ...myInactiveClient, deactivated_at: null }} onDeleted={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<ClientDeleteButton client={{ ...myInactiveClient, is_active: true }} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    expect(previewArgs.every(([, enabled]) => enabled === false)).toBe(true);
  });

  it("otro usuario no lo ve", () => {
    roleKey = "manager";
    const { container } = render(<ClientDeleteButton client={{ ...myInactiveClient, created_by_staff_id: "x" }} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("mientras se resuelve el staff del creador no se muestra", () => {
    roleKey = "manager";
    staffLoading = true;
    const { container } = render(<ClientDeleteButton client={myInactiveClient} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("si el servidor dice que no tiene permiso, no se muestra", () => {
    preview = { isSuccess: true, data: { can_delete: false, reason: "CLIENT_DELETE_FORBIDDEN", engagements: [] } };
    const { container } = render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ClientDeleteButton — vista previa", () => {
  it("cargando: deshabilitado", () => {
    preview = {};
    render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
  });

  it("con error: deshabilitado y explica por qué", () => {
    preview = { isError: true };
    render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
    expect(screen.getByText("client.delete.previewError")).toBeInTheDocument();
  });

  it("con encargos que bloquean: deshabilitado y nombra los encargos y el motivo", () => {
    preview = {
      isSuccess: true,
      data: {
        can_delete: false,
        reason: "CLIENT_HAS_BLOCKING_ENGAGEMENTS",
        engagements: [
          { engagement_id: "e1", engagement_code: "2027.1", engagement_name: "A", class: "blocked", reason: "hours" },
          { engagement_id: "e2", engagement_code: "2027.2", engagement_name: "B", class: "draft", reason: null },
        ],
      },
    };
    render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
    const hint = document.getElementById("client-delete-hint")!;
    expect(hint.textContent).toContain("client.delete.errors.CLIENT_HAS_BLOCKING_ENGAGEMENTS");
    expect(hint.textContent).toContain("2027.1 (client.delete.blockReason.hours)");
    expect(hint.textContent).not.toContain("2027.2");
  });

  it("mientras la ficha se guarda: deshabilitado", () => {
    render(<ClientDeleteButton client={activeClient} disabled onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
  });
});

describe("ClientDeleteButton — confirmación", () => {
  it("lista los encargos que caen con el cliente y avisa de cambios sin guardar", async () => {
    const user = userEvent.setup();
    preview = ok([
      { engagement_id: "e1", engagement_code: "2027.1", engagement_name: "Auditoría", class: "draft", reason: null },
      { engagement_id: "e2", engagement_code: "2027.2", engagement_name: "Impuestos", class: "rejected", reason: null, hours: 3.5, people: 2, forecast_hours: 8 },
    ]);
    render(<ClientDeleteButton client={activeClient} isDirty onDeleted={vi.fn()} />);
    await user.click(button());

    expect(screen.getByText("client.delete.confirmTitle")).toBeInTheDocument();
    expect(screen.getByText(/client.delete.cascadeIntro/)).toHaveTextContent('{"count":2}');
    expect(screen.getByText("2027.1")).toBeInTheDocument();
    expect(screen.getByText("· client.delete.class.rejected")).toBeInTheDocument();
    expect(screen.getByText(/client\.delete\.hoursLost/)).toHaveTextContent('{"hours":"3,5","people":2}');
    expect(screen.getByText(/client\.delete\.hoursLost/)).toHaveTextContent('engagement.delete.forecasts {"hours":"8"}');
    expect(screen.getByText("client.delete.unsavedChanges")).toBeInTheDocument();
  });

  it("cancelar no elimina ni navega", async () => {
    const user = userEvent.setup();
    const onDeleted = vi.fn();
    render(<ClientDeleteButton client={activeClient} onDeleted={onDeleted} />);
    await user.click(button());
    await user.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("confirmar elimina, avisa a la ficha y llama a onDeleted una vez", async () => {
    const user = userEvent.setup();
    mutateAsync.mockResolvedValue("c-1");
    const onDeleted = vi.fn();
    const onDeletingChange = vi.fn();
    render(<ClientDeleteButton client={activeClient} onDeleted={onDeleted} onDeletingChange={onDeletingChange} />);
    await user.click(button());
    await user.click(screen.getByRole("button", { name: "client.delete.confirm" }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(mutateAsync).toHaveBeenCalledWith({ clientId: "c-1", expectedEngagementIds: [], reason: null });
    expect(onDeletingChange.mock.calls).toEqual([[true], [false]]);
  });

  it("si el servidor rechaza, muestra el motivo y la confirmación sigue abierta", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue({
      message: "CLIENT_HAS_BLOCKING_ENGAGEMENTS: el cliente tiene encargos que no se pueden eliminar: 2027.9 (state)",
      details: null,
    });
    const onDeleted = vi.fn();
    render(<ClientDeleteButton client={activeClient} onDeleted={onDeleted} />);
    await user.click(button());
    await user.click(screen.getByRole("button", { name: "client.delete.confirm" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("client.delete.errors.CLIENT_HAS_BLOCKING_ENGAGEMENTS");
    expect(alert).toHaveTextContent("2027.9 (client.delete.blockReason.state)");
    expect(screen.getByText("client.delete.confirmTitle")).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("al abrir vuelve a pedir la vista previa y manda los encargos que muestra", async () => {
    const user = userEvent.setup();
    mutateAsync.mockResolvedValue("c-1");
    preview = ok([
      { engagement_id: "e1", engagement_code: "2027.1", engagement_name: "A", class: "draft", reason: null },
      { engagement_id: "e2", engagement_code: "2027.2", engagement_name: "B", class: "rejected", reason: null },
    ]);
    render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    await user.click(button());
    expect(refetch).toHaveBeenCalledTimes(1);
    // Con encargos en cascada el motivo es obligatorio.
    expect(screen.getByRole("button", { name: "client.delete.confirm" })).toBeDisabled();
    await user.type(screen.getByLabelText("client.delete.reasonLabel"), "  duplicado  ");
    await user.click(screen.getByRole("button", { name: "client.delete.confirm" }));
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ clientId: "c-1", expectedEngagementIds: ["e1", "e2"], reason: "duplicado" }),
    );
  });

  it("mientras la vista previa se actualiza no se puede confirmar", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    await user.click(button());
    preview = { ...ok(), isFetching: true };
    rerender(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    const confirm = screen.getByRole("button", { name: "client.delete.confirm" });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("si la vista previa nueva ya no permite eliminar, lo dice dentro de la confirmación", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    await user.click(button());
    preview = {
      isSuccess: true,
      data: {
        can_delete: false,
        reason: "CLIENT_HAS_BLOCKING_ENGAGEMENTS",
        engagements: [{ engagement_id: "e9", engagement_code: "2027.9", engagement_name: "Z", class: "blocked", reason: "hours" }],
      },
    };
    rerender(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("2027.9 (client.delete.blockReason.hours)");
    expect(screen.getByRole("button", { name: "client.delete.confirm" })).toBeDisabled();
  });

  it("si los encargos cambiaron en el servidor, actualiza la lista y lo avisa", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue({
      message: "CLIENT_DELETION_CHANGED: los encargos del cliente cambiaron desde la confirmacion",
      details: null,
    });
    const onDeleted = vi.fn();
    render(<ClientDeleteButton client={activeClient} onDeleted={onDeleted} />);
    await user.click(button());
    await user.click(screen.getByRole("button", { name: "client.delete.confirm" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("client.delete.errors.CLIENT_DELETION_CHANGED");
    // Una al abrir y otra tras el rechazo.
    expect(refetch).toHaveBeenCalledTimes(2);
    expect(screen.getByText("client.delete.confirmTitle")).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("si tras el cambio la vista previa nueva bloquea, muestra ese motivo en lugar del aviso", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue({ message: "CLIENT_DELETION_CHANGED: cambiaron", details: null });
    const { rerender } = render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    await user.click(button());
    await user.click(screen.getByRole("button", { name: "client.delete.confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("client.delete.errors.CLIENT_DELETION_CHANGED");

    preview = {
      isSuccess: true,
      data: {
        can_delete: false,
        reason: "CLIENT_HAS_BLOCKING_ENGAGEMENTS",
        engagements: [{ engagement_id: "e9", engagement_code: "2027.9", engagement_name: "Z", class: "blocked", reason: "state" }],
      },
    };
    rerender(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("2027.9 (client.delete.blockReason.state)");
    expect(alerts[0]).not.toHaveTextContent("CLIENT_DELETION_CHANGED");
    expect(screen.getByRole("button", { name: "client.delete.confirm" })).toBeDisabled();
  });

  it("un error sin código muestra el mensaje genérico", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue(new Error("network error"));
    render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    await user.click(button());
    await user.click(screen.getByRole("button", { name: "client.delete.confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("client.delete.errors.generic");
  });

  it("mientras elimina no se puede volver a confirmar ni cancelar", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    await user.click(button());
    isPending = true;
    rerender(<ClientDeleteButton client={activeClient} onDeleted={vi.fn()} />);
    // Cancelar y Eliminar (que muestra el spinner) quedan deshabilitados dentro de la confirmación.
    const dialogButtons = Array.from(screen.getByRole("alertdialog").querySelectorAll("button"));
    expect(dialogButtons.length).toBeGreaterThanOrEqual(2);
    for (const b of dialogButtons) expect(b).toBeDisabled();
  });
});
