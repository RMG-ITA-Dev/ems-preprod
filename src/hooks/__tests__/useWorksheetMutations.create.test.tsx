import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCreateWorkOrderFromWorksheet, useResyncWorksheetToWorkOrder } from "../useWorksheetMutations";

/**
 * BUG 1113-233 — sync_worksheet_to_wo_budget rechaza con WORK_ORDER_NOT_DRAFT toda OT que no esté
 * en Draft. La sincronización inicial (alta de OT desde la matriz) sigue funcionando porque la OT
 * se inserta en Draft antes de llamar a la RPC: este test fija ese contrato.
 */

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es", changeLanguage: vi.fn() } }),
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("useWorksheetMutations — sincronización con la OT (BUG 1113-233)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("alta desde la matriz: inserta la OT en Draft y después sincroniza con el wo_id devuelto", async () => {
    const created = { wo_id: "wo-new", engagement_id: "eng-1", approval_status: "Draft" };
    const mockSingle = vi.fn().mockResolvedValue({ data: created, error: null });
    const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockInsert = vi.fn().mockReturnValue({ select: mockSelect });
    vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);

    const { result } = renderHook(() => useCreateWorkOrderFromWorksheet(), { wrapper: createWrapper() });
    result.current.mutate({
      worksheetId: "ws-1",
      engagementId: "eng-1",
      currency: "BOB",
      seasonMode: "High",
      taxRate: 0.13,
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(supabase.from).toHaveBeenCalledWith("work_orders");
    expect(mockInsert).toHaveBeenCalledWith(expect.objectContaining({ approval_status: "Draft" }));
    expect(supabase.rpc).toHaveBeenCalledWith("sync_worksheet_to_wo_budget", {
      p_worksheet_id: "ws-1",
      p_wo_id: "wo-new",
    });
    // El INSERT va antes que la RPC: la RPC lee el estado de la OT ya creada.
    expect(mockInsert.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(supabase.rpc).mock.invocationCallOrder[0],
    );
    expect(result.current.data).toEqual(created);
  });

  it("resync rechazado por el backend (WORK_ORDER_NOT_DRAFT): la mutación falla y no hay toast de éxito", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: null,
      error: { message: "WORK_ORDER_NOT_DRAFT", details: "wo_id=wo-1 status=Approved" },
    } as any);

    const { result } = renderHook(() => useResyncWorksheetToWorkOrder(), { wrapper: createWrapper() });
    result.current.mutate({ worksheetId: "ws-1", woId: "wo-1" });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(supabase.rpc).toHaveBeenCalledWith("sync_worksheet_to_wo_budget", {
      p_worksheet_id: "ws-1",
      p_wo_id: "wo-1",
    });
    expect(toast.error).toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});
