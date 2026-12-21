import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

// 261215-horas_usadas (plan_v2 §5, §7.3): el detalle de horas es UN solo RPC, bajo demanda
// (enabled: open), con .abortSignal(signal), staleTime 0 y error propagado (no se degrada a vacío).

const mockAbortSignal = vi.fn();
const mockRpc = vi.fn((..._args: unknown[]) => ({ abortSignal: mockAbortSignal }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));

import { useEngagementHoursDetail } from "../useEngagementHoursDetail";

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
    qc,
  };
}

const PAYLOAD = {
  meta: { selected_accessible: true, engagement_code: "E-1" },
  rows: [{ staff_id: "s1", week_start: "2026-12-07", approved: 8, pending: 2, rejected: 0 }],
  inconsistencies: [],
};

describe("useEngagementHoursDetail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAbortSignal.mockResolvedValue({ data: PAYLOAD, error: null });
  });

  it("(a) una sola consulta: engagement_hours_detail con los tres parámetros y .abortSignal", async () => {
    const { wrapper } = createWrapper();
    const view = renderHook(() => useEngagementHoursDetail("e1", "2026-10-01", "2026-12-20", true), { wrapper });
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith("engagement_hours_detail", {
      p_engagement_id: "e1",
      p_start: "2026-10-01",
      p_end: "2026-12-20",
    });
    expect(mockAbortSignal).toHaveBeenCalledWith(expect.anything());
    expect(view.result.current.data?.rows).toHaveLength(1);
  });

  it("(b) solo al abrir: con open=false no consulta", async () => {
    const { wrapper } = createWrapper();
    renderHook(() => useEngagementHoursDetail("e1", "2026-10-01", "2026-12-20", false), { wrapper });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("(c) sin encargo o sin fechas no consulta (el RPC exige ambas fechas)", async () => {
    const { wrapper } = createWrapper();
    renderHook(() => useEngagementHoursDetail(null, "2026-10-01", "2026-12-20", true), { wrapper });
    renderHook(() => useEngagementHoursDetail("e1", null, "2026-12-20", true), { wrapper });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("(d) la clave incluye encargo y fechas", async () => {
    const { wrapper, qc } = createWrapper();
    renderHook(() => useEngagementHoursDetail("e1", "2026-10-01", "2026-12-20", true), { wrapper });
    await waitFor(() => expect(mockRpc).toHaveBeenCalled());
    const keys = qc.getQueryCache().findAll({ queryKey: ["dashboard", "encargo", "hours-detail"] }).map((q) => q.queryKey);
    expect(keys[0]).toEqual(["dashboard", "encargo", "hours-detail", "e1", "2026-10-01", "2026-12-20"]);
  });

  it("(e) payload nulo -> detalle vacío no accesible, sin romper", async () => {
    mockAbortSignal.mockResolvedValue({ data: null, error: null });
    const { wrapper } = createWrapper();
    const view = renderHook(() => useEngagementHoursDetail("e1", "2026-10-01", "2026-12-20", true), { wrapper });
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.data).toEqual({ meta: { selected_accessible: false }, rows: [], inconsistencies: [] });
  });

  it("(f) el error del RPC se propaga (no se interpreta como detalle vacío)", async () => {
    mockAbortSignal.mockResolvedValue({ data: null, error: { message: "boom" } });
    const { wrapper } = createWrapper();
    const view = renderHook(() => useEngagementHoursDetail("e1", "2026-10-01", "2026-12-20", true), { wrapper });
    await waitFor(() => expect(view.result.current.isError).toBe(true));
    expect(view.result.current.data).toBeUndefined();
  });
});
