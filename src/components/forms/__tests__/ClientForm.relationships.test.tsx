// 1116-237: el cliente relacionado (un solo padre + tipo de relación) se ve y se define en la ficha. Se manda a la
// RPC solo si cambió (clave ausente = la base conserva lo guardado, p. ej. lo que cargó ETL; null = se quita), y
// una etiqueta que todavía no se resolvió nunca limpia el valor guardado.

import React from "react";
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";

// `t` que deja ver los parámetros de la frase de resumen ("X es sucursal de Y").
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { client?: string; parent?: string }) =>
      opts?.parent !== undefined ? `${key}[${opts.client}|${opts.parent}]` : key,
    i18n: { language: "es" },
  }),
}));

type DirectoryEntry = { client_id: string; client_legal_name: string; is_active: boolean; homonym_seq: number | null };
const DIRECTORY: DirectoryEntry[] = [
  { client_id: "c-1", client_legal_name: "Cliente Uno", is_active: true, homonym_seq: null },
  { client_id: "c-padre", client_legal_name: "Grupo Padre", is_active: true, homonym_seq: null },
  { client_id: "c-homo-1", client_legal_name: "Homónimo SA", is_active: true, homonym_seq: 1 },
  { client_id: "c-homo-2", client_legal_name: "Homónimo SA", is_active: false, homonym_seq: 2 },
];
let directoryState: { data: DirectoryEntry[] | undefined; isLoading: boolean } = { data: DIRECTORY, isLoading: false };
const stableIndustries: never[] = [];
vi.mock("@/hooks/useEmsData", () => ({
  useIndustries: () => ({ data: stableIndustries }),
  useClientDirectory: () => directoryState,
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

const CONTACTS = [
  { contact_id: "g", client_id: "c-1", contact_type: "general", full_name: "Ana", email: "ana@x.com", phone: null, is_active: true },
  { contact_id: "k", client_id: "c-1", contact_type: "cobranza", full_name: "Luis", email: "luis@x.com", phone: null, is_active: true },
];
const stableContacts = { data: CONTACTS, isFetched: true };
vi.mock("@/hooks/useClientContacts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useClientContacts")>();
  return { ...real, useClientContacts: () => stableContacts };
});

import { ClientForm } from "@/components/forms/ClientForm";
import type { ClientFull } from "@/hooks/useEmsData";

const clientWith = (parent_client_id: string | null, parent_relationship: string | null) =>
  ({
    client_id: "c-1",
    client_legal_name: "Cliente Uno",
    tax_id: "123456",
    industry_id: null,
    address: "Calle 1",
    is_active: true,
    parent_client_id,
    parent_relationship,
  }) as unknown as ClientFull;

const tree = (client: ClientFull) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>
      <ClientForm client={client} compact onSaveSuccess={() => {}} />
    </MemoryRouter>
  </QueryClientProvider>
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
  canUpdate = true;
  directoryState = { data: DIRECTORY, isLoading: false };
  mutateAsync.mockResolvedValue(undefined);
  vi.mocked(supabase.from).mockImplementation(
    () => ({ select: () => ({ eq: () => Promise.resolve({ count: 0, error: null }) }) }) as any,
  );
});

const parentCombo = () => screen.getByRole("combobox", { name: "client.relation.parent" });
const typeCombo = () => screen.getByRole("combobox", { name: "client.relation.type" });
const ready = () =>
  waitFor(() => expect((document.querySelector('[name="client_legal_name"]') as HTMLInputElement).disabled).toBe(false));
const save = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "common.saveChanges" }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  return mutateAsync.mock.calls[0][0].client as Record<string, unknown>;
};
const pickParent = async (user: ReturnType<typeof userEvent.setup>, optionName: RegExp | string) => {
  await user.click(parentCombo());
  await user.click(await screen.findByRole("option", { name: optionName }));
};
const pickType = async (user: ReturnType<typeof userEvent.setup>, type: string) => {
  await user.click(typeCombo());
  await user.click(await screen.findByRole("option", { name: `client.relation.types.${type}` }));
};

describe("ClientForm — cliente relacionado (1116-237)", () => {
  it("muestra la relación guardada", async () => {
    render(tree(clientWith("c-padre", "sucursal_de")));
    await ready();
    expect(parentCombo()).toHaveTextContent("Grupo Padre");
    expect(typeCombo()).toHaveTextContent("client.relation.types.sucursal_de");
    // La frase despeja la dirección: el cliente de la ficha es la sucursal; el elegido, el padre.
    expect(screen.getByTestId("client-relation-summary")).toHaveTextContent(
      "client.relation.summary.sucursal_de[Cliente Uno|Grupo Padre]",
    );
  });

  it("sin relación completa no hay frase de resumen", async () => {
    const user = userEvent.setup();
    render(tree(clientWith(null, null)));
    await ready();
    await pickParent(user, /Grupo Padre/);
    expect(screen.queryByTestId("client-relation-summary")).not.toBeInTheDocument();
    await pickType(user, "proyecto_de");
    expect(screen.getByTestId("client-relation-summary")).toHaveTextContent(
      "client.relation.summary.proyecto_de[Cliente Uno|Grupo Padre]",
    );
  });

  it("no ofrece al propio cliente como relacionado", async () => {
    const user = userEvent.setup();
    render(tree(clientWith(null, null)));
    await ready();
    await user.click(parentCombo());
    const listbox = await screen.findByRole("listbox");
    const names = within(listbox).getAllByRole("option").map((o) => o.textContent);
    expect(names.some((n) => n?.includes("Cliente Uno"))).toBe(false);
    expect(names.some((n) => n?.includes("Grupo Padre"))).toBe(true);
  });

  it("dos homónimos se distinguen y se manda el id elegido", async () => {
    const user = userEvent.setup();
    render(tree(clientWith(null, null)));
    await ready();
    // El inactivo se ofrece igual (decisión del operador), rotulado.
    await pickParent(user, /Homónimo SA \(status\.inactive\)/);
    await pickType(user, "administrado_por");
    const saved = await save(user);
    expect(saved).toMatchObject({ parent_client_id: "c-homo-2", parent_relationship: "administrado_por" });
  });

  it("definir una relación manda el par", async () => {
    const user = userEvent.setup();
    render(tree(clientWith(null, null)));
    await ready();
    await pickParent(user, /Grupo Padre/);
    await pickType(user, "proyecto_de");
    const saved = await save(user);
    expect(saved).toMatchObject({ parent_client_id: "c-padre", parent_relationship: "proyecto_de" });
  });

  it("quitar la relación manda las dos claves en null", async () => {
    const user = userEvent.setup();
    render(tree(clientWith("c-padre", "sucursal_de")));
    await ready();
    await user.click(screen.getByRole("button", { name: "client.relation.clear" }));
    expect(parentCombo()).toHaveTextContent("client.relation.parentPlaceholder");
    const saved = await save(user);
    expect(saved).toHaveProperty("parent_client_id", null);
    expect(saved).toHaveProperty("parent_relationship", null);
  });

  it("sin tocar la relación, el guardado no manda las claves", async () => {
    const user = userEvent.setup();
    render(tree(clientWith("c-padre", "sucursal_de")));
    await ready();
    await user.type(document.querySelector('[name="address"]') as HTMLInputElement, " 2");
    const saved = await save(user);
    expect(saved).not.toHaveProperty("parent_client_id");
    expect(saved).not.toHaveProperty("parent_relationship");
  });

  it("padre sin tipo: avisa y no guarda", async () => {
    const user = userEvent.setup();
    render(tree(clientWith(null, null)));
    await ready();
    await pickParent(user, /Grupo Padre/);
    await user.click(screen.getByRole("button", { name: "common.saveChanges" }));
    expect(await screen.findByText("client.relation.pairRequired")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("si el directorio llega tarde, la relación guardada no se pierde", async () => {
    directoryState = { data: undefined, isLoading: true };
    const user = userEvent.setup();
    const client = clientWith("c-padre", "sucursal_de");
    const { rerender } = render(tree(client));
    await ready();
    expect(parentCombo()).toHaveTextContent("…");

    directoryState = { data: DIRECTORY, isLoading: false };
    rerender(tree(client));
    expect(parentCombo()).toHaveTextContent("Grupo Padre");
    const saved = await save(user);
    expect(saved).not.toHaveProperty("parent_client_id");
  });

  it("un padre que no está en el directorio se muestra como no disponible y se conserva", async () => {
    const user = userEvent.setup();
    render(tree(clientWith("c-ajeno", "proyecto_de")));
    await ready();
    expect(parentCombo()).toHaveTextContent("client.relation.unavailable");
    const saved = await save(user);
    expect(saved).not.toHaveProperty("parent_client_id");
  });

  it("sin client.update se muestra en solo lectura", async () => {
    canUpdate = false;
    render(tree(clientWith("c-padre", "sucursal_de")));
    await waitFor(() =>
      expect(screen.getByTestId("client-relation-readonly")).toHaveTextContent(
        "client.relation.summary.sucursal_de[Cliente Uno|Grupo Padre]",
      ),
    );
    expect(screen.queryByRole("combobox", { name: "client.relation.parent" })).not.toBeInTheDocument();
  });
});
