import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockAbortSignal = vi.fn();
const mockRpc = vi.fn((..._args: unknown[]) => ({ abortSignal: mockAbortSignal }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));

import { usePersonalApprovalSummary } from "../usePersonalApprovalSummary";

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

describe("usePersonalApprovalSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAbortSignal.mockResolvedValue({ data: { has_staff_record: true }, error: null });
  });

  it("llama a personal_approval_summary sin parámetros, con señal y queryKey sin período", async () => {
    const { qc, wrapper } = setup();
    const view = renderHook(() => usePersonalApprovalSummary(), { wrapper });
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
    expect(mockRpc).toHaveBeenCalledWith("personal_approval_summary");
    expect(mockAbortSignal).toHaveBeenCalledWith(expect.anything());
    expect(qc.getQueryCache().findAll({ queryKey: ["dashboard", "personal", "approvals"] })).toHaveLength(1);
  });

  it("propaga el error", async () => {
    mockAbortSignal.mockResolvedValue({ data: null, error: { message: "boom" } });
    const { wrapper } = setup();
    const view = renderHook(() => usePersonalApprovalSummary(), { wrapper });
    await waitFor(() => expect(view.result.current.isError).toBe(true));
  });
});
