// 1116-237: la ficha de cliente puede pedir también los contactos retirados (solo el admin los ve y los
// reactiva). Por defecto el hook sigue trayendo solo los activos, que es lo que leen las demás pantallas, y los
// dos modos usan claves distintas para no mezclarse en la caché.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Call = [string, ...unknown[]];
let calls: Call[] = [];
let result: { data: unknown[] | null; error: unknown } = { data: [], error: null };

// Cadena .select().eq()…order().order() que registra cada llamada y resuelve al final.
function chain() {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  let orders = 0;
  builder.order = (...args: unknown[]) => {
    calls.push(["order", ...args]);
    orders += 1;
    return orders >= 2 ? Promise.resolve(result) : builder;
  };
  return builder;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      calls.push(["from", table]);
      return chain();
    },
  },
}));

import { useClientContacts } from "../useClientContacts";

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

beforeEach(() => {
  calls = [];
  result = { data: [{ contact_id: "g", is_active: true }], error: null };
});

describe("useClientContacts", () => {
  it("por defecto trae solo los activos, con la clave de siempre", async () => {
    const { qc, wrapper } = setup();
    const { result: hook } = renderHook(() => useClientContacts("c-1"), { wrapper });
    await waitFor(() => expect(hook.current.isSuccess).toBe(true));

    expect(calls).toContainEqual(["from", "client_contacts"]);
    expect(calls).toContainEqual(["eq", "client_id", "c-1"]);
    expect(calls).toContainEqual(["eq", "is_active", true]);
    expect(qc.getQueryData(["client_contacts", "c-1"])).toEqual(result.data);
  });

  it("con includeInactive no filtra por estado y usa otra clave", async () => {
    const { qc, wrapper } = setup();
    const { result: hook } = renderHook(() => useClientContacts("c-1", { includeInactive: true }), { wrapper });
    await waitFor(() => expect(hook.current.isSuccess).toBe(true));

    expect(calls).toContainEqual(["eq", "client_id", "c-1"]);
    expect(calls).not.toContainEqual(["eq", "is_active", true]);
    expect(qc.getQueryData(["client_contacts", "c-1", "all"])).toEqual(result.data);
    expect(qc.getQueryData(["client_contacts", "c-1"])).toBeUndefined();
  });

  it("ordena por tipo y nombre", async () => {
    const { wrapper } = setup();
    const { result: hook } = renderHook(() => useClientContacts("c-1"), { wrapper });
    await waitFor(() => expect(hook.current.isSuccess).toBe(true));
    expect(calls.filter(([m]) => m === "order").map(([, col]) => col)).toEqual(["contact_type", "full_name"]);
  });

  it("sin cliente no consulta", () => {
    const { wrapper } = setup();
    renderHook(() => useClientContacts(undefined, { includeInactive: true }), { wrapper });
    expect(calls).toEqual([]);
  });

  it("propaga el error", async () => {
    result = { data: null, error: new Error("boom") };
    const { wrapper } = setup();
    const { result: hook } = renderHook(() => useClientContacts("c-1"), { wrapper });
    await waitFor(() => expect(hook.current.isError).toBe(true));
    expect((hook.current.error as Error).message).toBe("boom");
  });
});
