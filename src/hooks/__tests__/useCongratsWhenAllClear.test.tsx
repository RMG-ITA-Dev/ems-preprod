import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

/**
 * NOTIFICACIONES — felicitación "¡Sin pendientes!" (D-51, CA-42).
 * Con pendientes: 0 avisos. Sin pendientes: 1. Si la consulta falla: 0 y sin error visible.
 */

const rpcMock = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => rpcMock(...(args as [])) },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
  },
}));

vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: "s-1" } }),
}));

import { congratsWhenAllClear, useCongratsWhenAllClear } from "../useCongratsWhenAllClear";

const payload = (aggregates: Record<string, { count: number }>) => ({
  events: [],
  aggregates,
  unread_count: 0,
});

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useCongratsWhenAllClear", () => {
  it("con pendientes por aprobar no sale ningún aviso", async () => {
    rpcMock.mockResolvedValue({
      data: payload({ "approval.lines_to_approve": { count: 2 }, "fund.expense.approval_pending": { count: 0 } }),
      error: null,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useCongratsWhenAllClear(), { wrapper });

    await result.current("approver");

    expect(rpcMock).toHaveBeenCalledWith("get_my_notifications");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("sin pendientes sale un solo aviso, con la clave de traducción", async () => {
    rpcMock.mockResolvedValue({
      data: payload({ "approval.lines_to_approve": { count: 0 }, "fund.expense.approval_pending": { count: 0 } }),
      error: null,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useCongratsWhenAllClear(), { wrapper });

    await result.current("approver");

    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(toastSuccess).toHaveBeenCalledWith("notifications.congrats.allClear");
  });

  it("si la consulta falla no felicita ni muestra error", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "boom" } });
    const { wrapper } = setup();
    const { result } = renderHook(() => useCongratsWhenAllClear(), { wrapper });

    await expect(result.current("approver")).resolves.toBeUndefined();

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("ignora la caché fresca: siempre vuelve a pedir la bandeja", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(["notifications", "s-1"], payload({ "wo.risk.review_pending": { count: 3 } }));
    rpcMock.mockResolvedValue({ data: payload({ "wo.risk.review_pending": { count: 0 } }), error: null });
    const { result } = renderHook(() => useCongratsWhenAllClear(), { wrapper });

    await result.current("risk");

    await waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(1));
    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });
});

describe("congratsWhenAllClear (desde un hook de mutación, sin sesión a mano)", () => {
  it("toma el id de la bandeja ya montada en la caché", async () => {
    const { client } = setup();
    client.setQueryData(["notifications", "s-7"], payload({}));
    rpcMock.mockResolvedValue({ data: payload({ "wo.risk.review_pending": { count: 0 } }), error: null });

    await congratsWhenAllClear(client, "risk");

    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });

  it("sin bandeja en caché ni id, no consulta ni felicita", async () => {
    const { client } = setup();

    await congratsWhenAllClear(client, "risk");

    expect(rpcMock).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
