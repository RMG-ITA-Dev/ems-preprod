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

  // Eliminar OT, entrega 2 (docs/plan-eliminar-ot-consolidado.md §8): el alta y la sincronización van en una sola RPC
  // transaccional; el navegador ya no hace el INSERT. Si la sincronización falla, no queda OT.
  it("alta desde la matriz: una sola RPC create_work_order_from_worksheet, sin INSERT desde el navegador", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: "wo-new", error: null } as any);

    const { result } = renderHook(() => useCreateWorkOrderFromWorksheet(), { wrapper: createWrapper() });
    result.current.mutate({
      worksheetId: "ws-1",
      engagementId: "eng-1",
      currency: "BOB",
      seasonMode: "High",
      taxRate: 0.13,
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith("create_work_order_from_worksheet", {
      p_worksheet_id: "ws-1",
      p_currency: "BOB",
      p_season_mode: "High",
      p_tax_rate: 0.13,
    });
    expect(supabase.from).not.toHaveBeenCalledWith("work_orders");
    expect(result.current.data).toEqual({ wo_id: "wo-new", engagement_id: "eng-1" });
  });

  it.each([
    [{ code: "23505", message: "duplicate key value violates unique constraint \"work_orders_engagement_id_key\"" }, "workMatrix.createWOErrors.alreadyExists"],
    [{ message: "WORKSHEET_ALREADY_LINKED: la matriz ya esta enlazada a una OT" }, "workMatrix.createWOErrors.alreadyExists"],
    [{ code: "42501", message: "NOT_AUTHORIZED" }, "workMatrix.createWOErrors.notAuthorized"],
    [{ message: "WORKSHEET_ARCHIVED: la matriz esta archivada" }, "workMatrix.createWOErrors.archived"],
    [{ message: "boom" }, "messages.createError"],
  ])("alta rechazada (%o): toast con la causa", async (error, key) => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error } as any);
    const { result } = renderHook(() => useCreateWorkOrderFromWorksheet(), { wrapper: createWrapper() });
    result.current.mutate({ worksheetId: "ws-1", engagementId: "eng-1", currency: "USD", seasonMode: "High", taxRate: 0.13 });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.error).toHaveBeenCalledWith(key);
    expect(toast.success).not.toHaveBeenCalled();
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
