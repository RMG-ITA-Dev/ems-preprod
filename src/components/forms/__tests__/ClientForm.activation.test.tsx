// 1028-211 Fase 2: el estado inicial del alta depende de quién crea. Sin client.activate (gerentes,
// socios…) el switch "Activo" queda deshabilitado y apagado, con el aviso de que el cliente quedará
// pendiente; con el permiso (admin) queda habilitado y encendido. El backend lo fuerza igual
// (trg_clients_enforce_activation): esto es solo lo que ve el usuario.

import React from "react";
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));

const stableIndustries: never[] = [];
const stableDirectory = { data: [], isLoading: false };
vi.mock("@/hooks/useEmsData", () => ({
  useIndustries: () => ({ data: stableIndustries }),
  useClientDirectory: () => stableDirectory,
}));

const mutateAsync = vi.fn();
vi.mock("@/hooks/mutations", () => ({
  useSaveClientWithContacts: () => ({ mutateAsync, isPending: false }),
}));

let canActivate = false;
let canUpdate = true;
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({
    can: (perm: string) => (perm === "client.activate" ? canActivate : perm === "client.update" ? canUpdate : true),
  }),
}));

const stableContacts = { data: [], isFetched: true };
vi.mock("@/hooks/useClientContacts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useClientContacts")>();
  return { ...real, useClientContacts: () => stableContacts };
});

import { ClientForm } from "@/components/forms/ClientForm";
import type { ClientFull } from "@/hooks/useEmsData";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.clearAllMocks();
  canUpdate = true;
  mutateAsync.mockResolvedValue(undefined);
});

const renderNew = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ClientForm onSaveSuccess={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

const input = (name: string) => document.querySelector(`[name="${name}"]`) as HTMLInputElement;

async function addContact(user: ReturnType<typeof userEvent.setup>, name: string, email: string) {
  await user.click(screen.getByRole("button", { name: "client.contacts.add" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByPlaceholderText("client.placeholderContactName"), name);
  await user.type(within(dialog).getByPlaceholderText("client.placeholderEmail"), email);
  await user.click(within(dialog).getByRole("button", { name: "client.contacts.accept" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}

async function fillAndSave(user: ReturnType<typeof userEvent.setup>) {
  await user.type(input("client_legal_name"), "Cliente Nuevo");
  await user.type(input("tax_id"), "99001");
  // 1116-237: los contactos se cargan por el diálogo de la lista; el tipo arranca en el que falta.
  await addContact(user, "Ana", "ana@x.com");
  await addContact(user, "Luis", "luis@x.com");
  await user.click(screen.getByRole("button", { name: "client.createClient" }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
}

describe("ClientForm — estado inicial del alta (1028-211)", () => {
  it("sin client.activate: switch apagado y deshabilitado, aviso de pendiente y alta inactiva", async () => {
    canActivate = false;
    const user = userEvent.setup();
    renderNew();
    const toggle = screen.getByRole("switch");
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("client.pendingActivationHint")).toBeInTheDocument();

    await fillAndSave(user);
    expect(mutateAsync.mock.calls[0][0].client.is_active).toBe(false);
    expect(mutateAsync.mock.calls[0][0].contacts).toEqual([
      { contact_type: "general", full_name: "Ana", email: "ana@x.com", phone: "" },
      { contact_type: "cobranza", full_name: "Luis", email: "luis@x.com", phone: "" },
    ]);
  });

  it("con client.activate: switch encendido y habilitado, alta activa", async () => {
    canActivate = true;
    const user = userEvent.setup();
    renderNew();
    const toggle = screen.getByRole("switch");
    expect(toggle).not.toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText("client.pendingActivationHint")).not.toBeInTheDocument();

    await fillAndSave(user);
    expect(mutateAsync.mock.calls[0][0].client.is_active).toBe(true);
  });
});

describe("ClientForm — ficha de solo lectura sin client.update (1028-211)", () => {
  const client = {
    client_id: "c-1",
    client_legal_name: "Cliente Pendiente",
    tax_id: "2346789",
    industry_id: null,
    address: "Calle 1",
    is_active: false,
  } as unknown as ClientFull;
  const renderEdit = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <ClientForm client={client} compact onSaveSuccess={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it("Cobranzas/Contabilidad: campos y switch deshabilitados, aviso, sin Guardar y con Cancelar", () => {
    canUpdate = false;
    canActivate = true;
    renderEdit();
    expect(input("client_legal_name")).toBeDisabled();
    expect(input("address")).toBeDisabled();
    // El estado se cambia con el botón de la cabecera, no con un switch en la ficha.
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.getByText("client.readOnlyNotice client.readOnlyActivateHint")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "common.saveChanges" })).not.toBeInTheDocument();
    // 1116-237: sin client.update tampoco se tocan contactos ni relación.
    expect(screen.queryByRole("button", { name: "client.contacts.add" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "client.relation.parent" })).not.toBeInTheDocument();
    expect(screen.getByTestId("client-relation-readonly")).toHaveTextContent("client.relation.none");
    expect(screen.getByRole("button", { name: "common.cancel" })).not.toBeDisabled();
  });

  it("admin (client.update): la ficha se edita y no hay aviso", () => {
    canUpdate = true;
    canActivate = true;
    renderEdit();
    expect(input("client_legal_name")).not.toBeDisabled();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByText(/client.readOnlyNotice/)).not.toBeInTheDocument();
  });

  // Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §9.3): el creador de un cliente Rechazado lo corrige
  // sin client.update; guardar manda el rechazo que tiene a la vista y lo reenvía.
  it("creador de un Rechazado: edita, y guardar reenvía con expected_rejected_at", async () => {
    canUpdate = false;
    canActivate = false;
    const user = userEvent.setup();
    const rejected = { ...client, rejected_at: "2026-12-02T15:00:00.123456+00:00", rejection_reason: "Falta el NIT" } as ClientFull;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <ClientForm client={rejected} compact resubmit onSaveSuccess={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(input("client_legal_name")).not.toBeDisabled();
    expect(screen.queryByText(/client.readOnlyNotice/)).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();

    await addContact(user, "Ana", "ana@x.com");
    await addContact(user, "Luis", "luis@x.com");
    await user.click(screen.getByRole("button", { name: "common.saveChanges" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const call = mutateAsync.mock.calls[0][0];
    expect(call.resubmit).toBe(true);
    expect(call.client.expected_rejected_at).toBe("2026-12-02T15:00:00.123456+00:00");
    expect(call.client).not.toHaveProperty("is_active");
  });

  // Greptile/Codex: si con el borrador sucio llega un rechazo nuevo, el guardado manda el rechazo con el que se cargó
  // ese borrador (la RPC responde CHANGED), no el nuevo, que dejaría pasar el borrador viejo y borraría el rechazo.
  it("borrador sucio + rechazo nuevo: manda el rechazo con el que se cargó", async () => {
    canUpdate = false;
    canActivate = false;
    const user = userEvent.setup();
    const first = { ...client, rejected_at: "2026-12-02T15:00:00+00:00", rejection_reason: "Falta el NIT" } as ClientFull;
    const tree = (c: ClientFull) => (
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <ClientForm client={c} compact resubmit onSaveSuccess={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(first));
    await addContact(user, "Ana", "ana@x.com");
    await addContact(user, "Luis", "luis@x.com");
    rerender(tree({ ...first, rejected_at: "2026-12-03T10:00:00+00:00", rejection_reason: "Otro motivo" } as ClientFull));
    await user.click(screen.getByRole("button", { name: "common.saveChanges" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0].client.expected_rejected_at).toBe("2026-12-02T15:00:00+00:00");
  });
});
