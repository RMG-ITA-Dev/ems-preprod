// 1116-237: la ficha de cliente muestra TODOS los contactos en una lista compacta y deja agregar, editar, retirar
// y (solo el admin) reactivar. Todo es borrador hasta Guardar: el guardado manda el juego completo de activos a
// save_client_with_contacts, que desactiva lo que no viene y reactiva lo que vuelve con su contact_id.

import React from "react";
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";

// `t` que deja ver los parámetros: el aviso de Cobranzas nombra al reemplazo.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string; count?: number }) =>
      opts?.name !== undefined ? `${key}[${opts.name}]` : opts?.count !== undefined ? `${key}[${opts.count}]` : key,
    i18n: { language: "es" },
  }),
}));

const stableIndustries: never[] = [];
const stableDirectory = { data: [], isLoading: false };
vi.mock("@/hooks/useEmsData", () => ({
  useIndustries: () => ({ data: stableIndustries }),
  useClientDirectory: () => stableDirectory,
}));

const mutateAsync = vi.fn();
vi.mock("@/hooks/mutations", () => ({
  useDeleteClient: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSaveClientWithContacts: () => ({ mutateAsync, isPending: false }),
}));

let canUpdate = true;
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (perm: string) => (perm === "client.update" ? canUpdate : true) }),
}));

let contactsState: { data: unknown[]; isFetched: boolean } = { data: [], isFetched: true };
const contactsCalls: unknown[][] = [];
vi.mock("@/hooks/useClientContacts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useClientContacts")>();
  return {
    ...real,
    useClientContacts: (...args: unknown[]) => {
      contactsCalls.push(args);
      return contactsState;
    },
  };
});

import { ClientForm } from "@/components/forms/ClientForm";
import type { ClientFull } from "@/hooks/useEmsData";

const ANA = { contact_id: "g", client_id: "c-1", contact_type: "general", full_name: "Ana", email: "ana@x.com", phone: null, is_active: true, created_at: "2026-01-01T00:00:00Z" };
const LUIS = { contact_id: "k", client_id: "c-1", contact_type: "cobranza", full_name: "Luis", email: "luis@x.com", phone: null, is_active: true, created_at: "2026-02-01T00:00:00Z" };
const MARTA = { contact_id: "k2", client_id: "c-1", contact_type: "cobranza", full_name: "Marta", email: "marta@x.com", phone: "77712345", is_active: true, created_at: "2026-03-01T00:00:00Z" };
const RETIRADO = { contact_id: "old", client_id: "c-1", contact_type: "cobranza", full_name: "Pedro", email: "pedro@x.com", phone: null, is_active: false, created_at: "2025-01-01T00:00:00Z" };

const client = {
  client_id: "c-1",
  client_legal_name: "Cliente Uno",
  tax_id: "123456",
  industry_id: null,
  address: "Calle 1",
  is_active: true,
  parent_client_id: null,
  parent_relationship: null,
} as unknown as ClientFull;

const onDirtyChange = vi.fn();
const renderEdit = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ClientForm client={client} compact onDirtyChange={onDirtyChange} onSaveSuccess={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
  vi.clearAllMocks();
  contactsCalls.length = 0;
  canUpdate = true;
  contactsState = { data: [ANA, LUIS, MARTA], isFetched: true };
  mutateAsync.mockResolvedValue(undefined);
  vi.mocked(supabase.from).mockImplementation(
    () => ({ select: () => ({ eq: () => Promise.resolve({ count: 0, error: null }) }) }) as any,
  );
});

const loaded = () => waitFor(() => expect(screen.getAllByTestId("client-contact-row").length).toBeGreaterThan(0));
const rows = () => screen.getAllByTestId("client-contact-row");
const save = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "common.saveChanges" }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  return mutateAsync.mock.calls[0][0].contacts as Array<Record<string, unknown>>;
};
const openDialog = async () => screen.findByRole("dialog");
const confirmRetire = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole("button", { name: `client.contacts.retire ${name}` }));
  const dialog = await screen.findByRole("alertdialog");
  return dialog;
};

describe("ClientForm — lista de contactos (1116-237)", () => {
  it("lista todos los activos con tipo, correo y teléfono", async () => {
    renderEdit();
    await loaded();
    expect(rows()).toHaveLength(3);
    // General primero, después cobranza por nombre.
    expect(rows().map((r) => within(r).getAllByText(/Ana|Luis|Marta/)[0].textContent)).toEqual(["Ana", "Luis", "Marta"]);
    expect(within(rows()[2]).getByText("client.contacts.typeCobranza")).toBeInTheDocument();
    expect(within(rows()[2]).getByText("77712345")).toBeInTheDocument();
    // El admin pide también los retirados.
    expect(contactsCalls[0]).toEqual(["c-1", { includeInactive: true }]);
  });

  it("agregar uno manda los previos con su id y el nuevo sin id", async () => {
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    await user.click(screen.getByRole("button", { name: "client.contacts.add" }));
    const dialog = await openDialog();
    await user.type(within(dialog).getByPlaceholderText("client.placeholderContactName"), "Rosa");
    await user.type(within(dialog).getByPlaceholderText("client.placeholderEmail"), "rosa@x.com");
    await user.click(within(dialog).getByRole("button", { name: "client.contacts.accept" }));
    expect(rows()).toHaveLength(4);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    const payload = await save(user);
    expect(payload.map((c) => c.contact_id)).toEqual(["g", "k", "k2", undefined]);
    expect(payload[3]).toEqual({ contact_type: "general", full_name: "Rosa", email: "rosa@x.com", phone: "" });
  });

  it("editar el segundo de cobranza solo cambia ese contacto", async () => {
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    await user.click(screen.getByRole("button", { name: "client.contacts.edit Marta" }));
    const dialog = await openDialog();
    const name = within(dialog).getByPlaceholderText("client.placeholderContactName") as HTMLInputElement;
    expect(name.value).toBe("Marta");
    await user.clear(name);
    await user.type(name, "Marta López");
    await user.click(within(dialog).getByRole("button", { name: "client.contacts.accept" }));

    const payload = await save(user);
    expect(payload).toEqual([
      { contact_id: "g", contact_type: "general", full_name: "Ana", email: "ana@x.com", phone: "" },
      { contact_id: "k", contact_type: "cobranza", full_name: "Luis", email: "luis@x.com", phone: "" },
      { contact_id: "k2", contact_type: "cobranza", full_name: "Marta López", email: "marta@x.com", phone: "77712345" },
    ]);
  });

  it("retirar uno lo saca del guardado y lo pasa a retirados", async () => {
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    const dialog = await confirmRetire(user, "Marta");
    await user.click(within(dialog).getByRole("button", { name: "client.contacts.retire" }));
    expect(rows()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "client.contacts.retiredTitle[1]" })).toBeInTheDocument();

    const payload = await save(user);
    expect(payload.map((c) => c.contact_id)).toEqual(["g", "k"]);
  });

  it("el último de su tipo no se puede retirar", async () => {
    renderEdit();
    await loaded();
    expect(screen.getByRole("button", { name: "client.contacts.retire Ana" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "client.contacts.retire Luis" })).not.toBeDisabled();
  });

  it("retirar el que muestra Cobranzas nombra al reemplazo", async () => {
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    // Luis es el de cobranza más antiguo: es el que ve la cartera hoy.
    const dialog = await confirmRetire(user, "Luis");
    expect(within(dialog).getByText(/client\.contacts\.retireCollectionsSwitch\[Marta\]/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "common.cancel" }));

    // Marta no es la que se muestra: no hay aviso de cambio.
    const other = await confirmRetire(user, "Marta");
    expect(within(other).queryByText(/retireCollectionsSwitch/)).not.toBeInTheDocument();
  });

  it("un retirado de la base aparece en retirados y Reactivar lo devuelve con su id", async () => {
    contactsState = { data: [ANA, LUIS, RETIRADO], isFetched: true };
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    expect(rows()).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "client.contacts.retiredTitle[1]" }));
    expect(screen.getByTestId("client-retired-contact-row")).toHaveTextContent("Pedro");
    await user.click(screen.getByRole("button", { name: "client.contacts.reactivate Pedro" }));
    expect(rows()).toHaveLength(3);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    const payload = await save(user);
    expect(payload.find((c) => c.contact_id === "old")).toMatchObject({ contact_type: "cobranza", full_name: "Pedro" });
  });

  it("sin client.update: solo lectura, sin acciones ni retirados", async () => {
    canUpdate = false;
    contactsState = { data: [ANA, LUIS, RETIRADO], isFetched: true };
    renderEdit();
    await loaded();
    expect(contactsCalls[0]).toEqual(["c-1", { includeInactive: false }]);
    expect(screen.queryByRole("button", { name: "client.contacts.add" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /client\.contacts\.edit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /client\.contacts\.retiredTitle/ })).not.toBeInTheDocument();
  });

  it("el diálogo exige correo válido y un teléfono con dígitos", async () => {
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    await user.click(screen.getByRole("button", { name: "client.contacts.add" }));
    const dialog = await openDialog();
    await user.type(within(dialog).getByPlaceholderText("client.placeholderContactName"), "Rosa");
    await user.type(within(dialog).getByPlaceholderText("client.placeholderEmail"), "no-es-correo");
    await user.type(within(dialog).getByPlaceholderText("+591 12345678"), "abc");
    await user.click(within(dialog).getByRole("button", { name: "client.contacts.accept" }));
    expect(await within(dialog).findByText("validation.emailInvalid")).toBeInTheDocument();
    expect(within(dialog).getByText("Phone can only contain digits and + - ( ) or spaces")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
  });

  it("sin contacto de cobranza (la captura del bug) no guarda y lo avisa", async () => {
    contactsState = { data: [ANA], isFetched: true };
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    await user.click(screen.getByRole("button", { name: "common.saveChanges" }));
    expect(await screen.findByText("validation.contactCobranzaRequired")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("el contacto nuevo arranca con el tipo que falta", async () => {
    contactsState = { data: [ANA], isFetched: true };
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    await user.click(screen.getByRole("button", { name: "client.contacts.add" }));
    const dialog = await openDialog();
    expect(within(dialog).getByRole("combobox", { name: "client.contacts.type" })).toHaveTextContent(
      "client.contacts.typeCobranza",
    );
  });

  it("si el guardado falla, los cambios en la lista se conservan", async () => {
    mutateAsync.mockRejectedValueOnce(new Error("boom"));
    const user = userEvent.setup();
    renderEdit();
    await loaded();
    const dialog = await confirmRetire(user, "Marta");
    await user.click(within(dialog).getByRole("button", { name: "client.contacts.retire" }));
    await save(user);
    expect(rows()).toHaveLength(2);
    expect(screen.queryByText("Marta")).not.toBeInTheDocument();
  });
});
