import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockAbortSignal = vi.fn();
const mockRpc = vi.fn((..._args: unknown[]) => ({ abortSignal: mockAbortSignal }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));

import { usePersonalHistory } from "../usePersonalHistory";

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

describe("usePersonalHistory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAbortSignal.mockResolvedValue({ data: { hours: [] }, error: null });
  });

  it("llama a personal_history solo con el período, con señal y su queryKey", async () => {
    const { qc, wrapper } = setup();
    const view = renderHook(() => usePersonalHistory("2026-01-01", "2026-03-31"), { wrapper });
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
    expect(mockRpc).toHaveBeenCalledWith("personal_history", { p_start: "2026-01-01", p_end: "2026-03-31" });
    expect(mockAbortSignal).toHaveBeenCalledWith(expect.anything());
    expect(qc.getQueryCache().findAll({ queryKey: ["dashboard", "personal", "history", "2026-01-01"] })).toHaveLength(1);
  });

  it("propaga el error", async () => {
    mockAbortSignal.mockResolvedValue({ data: null, error: { message: "boom" } });
    const { wrapper } = setup();
    const view = renderHook(() => usePersonalHistory("2026-01-01", "2026-03-31"), { wrapper });
    await waitFor(() => expect(view.result.current.isError).toBe(true));
    expect(view.result.current.data).toBeUndefined();
  });
});
