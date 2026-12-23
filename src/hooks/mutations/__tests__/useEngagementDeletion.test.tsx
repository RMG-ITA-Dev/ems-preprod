import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useDeleteEngagement } from "@/hooks/mutations/useEngagementDeletion";

const input = { engagementId: "eng-1", reason: "duplicado", expectedRevision: "rev-1" };

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const { result } = renderHook(() => useDeleteEngagement(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { result, invalidate };
}

describe("useDeleteEngagement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("llama a delete_engagement y da éxito solo si devuelve el mismo id", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: "eng-1", error: null } as any);
    const { result, invalidate } = setup();

    result.current.mutate(input);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(supabase.rpc).toHaveBeenCalledWith("delete_engagement", {
      p_engagement_id: "eng-1",
      p_reason: "duplicado",
      p_expected_revision: "rev-1",
    });
    expect(supabase.from).not.toHaveBeenCalled();
    const keys = invalidate.mock.calls.map(([arg]) => (arg as any).queryKey[0]);
    for (const key of ["engagements", "work_orders", "worksheets", "time-entries", "timer_entries", "running_timer", "timer_entries_running", "schedulerL1"]) {
      expect(keys).toContain(key);
    }
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it("sin el id de vuelta no hay éxito", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
    const { result } = setup();

    result.current.mutate(input);
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(result.current.error?.message).toMatch(/^ENG_DELETE_UNCONFIRMED/);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("un rechazo con código no va a un toast (lo muestra la confirmación)", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: null,
      error: { message: "ENG_HAS_HOURS: el encargo tiene horas", code: "P0001" },
    } as any);
    const { result } = setup();

    result.current.mutate(input);
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("cualquier otro error va al manejador genérico", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: { message: "network error", code: "08006" } } as any);
    const { result } = setup();

    result.current.mutate(input);
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(toast.error).toHaveBeenCalled();
  });
});
