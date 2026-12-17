import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

// 261215-horas_usadas (plan_v2 §7.1, D44): p_include_finalized viaja en la llamada y en la clave.

const mockAbortSignal = vi.fn();
const mockRpc = vi.fn((..._args: unknown[]) => ({ abortSignal: mockAbortSignal }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));

import { useDashboardEngagements } from "../useDashboardEngagements";

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
    qc,
  };
}

describe("useDashboardEngagements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAbortSignal.mockResolvedValue({ data: [], error: null });
  });

  it("por defecto no incluye finalizados", async () => {
    const { wrapper } = createWrapper();
    const view = renderHook(() => useDashboardEngagements(), { wrapper });
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(mockRpc).toHaveBeenCalledWith("list_dashboard_engagements", { p_include_finalized: false });
  });

  it("incluir finalizados -> otra consulta con p_include_finalized=true", async () => {
    const { wrapper } = createWrapper();
    const view = renderHook((p: { inc: boolean }) => useDashboardEngagements(p.inc), {
      wrapper,
      initialProps: { inc: false },
    });
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    view.rerender({ inc: true });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    expect(mockRpc).toHaveBeenLastCalledWith("list_dashboard_engagements", { p_include_finalized: true });
  });

  it("el error se propaga", async () => {
    mockAbortSignal.mockResolvedValue({ data: null, error: { message: "boom" } });
    const { wrapper } = createWrapper();
    const view = renderHook(() => useDashboardEngagements(), { wrapper });
    await waitFor(() => expect(view.result.current.isError).toBe(true));
  });
});
