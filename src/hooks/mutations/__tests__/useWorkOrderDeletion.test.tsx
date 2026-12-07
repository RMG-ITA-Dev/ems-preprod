// Eliminar OT (docs/plan-eliminar-ot-consolidado.md §5.1): la mutación llama a delete_work_order, exige el mismo id de
// vuelta, no reintenta, invalida lo que cambia y deja los rechazos conocidos a la confirmación.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useDeleteWorkOrder } from "../useWorkOrderDeletion";

const genericHandler = vi.fn();
vi.mock("@/lib/error-handler", () => ({
  createMutationErrorHandler: () => genericHandler,
}));

let queryClient: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

const input = { woId: "wo-1", reason: "Moneda equivocada", expectedRevision: "rev-1" };

describe("useDeleteWorkOrder", () => {
  it("llama a delete_work_order con motivo y huella, e invalida OT, matrices, encargos y avisos", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: "wo-1", error: null } as any);
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useDeleteWorkOrder(), { wrapper });
    await result.current.mutateAsync(input);

    expect(supabase.rpc).toHaveBeenCalledWith("delete_work_order", {
      p_wo_id: "wo-1",
      p_reason: "Moneda equivocada",
      p_expected_revision: "rev-1",
    });
    const keys = spy.mock.calls.map(([f]) => JSON.stringify((f as any).queryKey));
    for (const k of [["work_orders"], ["worksheets"], ["worksheet"], ["worksheet-by-engagement"], ["engagements"],
                     ["dashboard"], ["risk_work_orders"], ["risk_work_order", "wo-1"], ["notifications"],
                     ["workOrderStaffingRequirements"]]) {
      expect(keys).toContain(JSON.stringify(k));
    }
    // La OT borrada no se vuelve a pedir mientras la ficha sigue montada.
    expect(spy.mock.calls.find(([f]) => JSON.stringify((f as any).queryKey) === JSON.stringify(["work_order", "wo-1"]))?.[0])
      .toMatchObject({ refetchType: "none" });
    expect(toast.success).toHaveBeenCalledWith("workOrders.delete.success");
  });

  it("si el servidor no devuelve el mismo id, falla y no avisa éxito", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
    const { result } = renderHook(() => useDeleteWorkOrder(), { wrapper });
    await expect(result.current.mutateAsync(input)).rejects.toThrow(/WO_DELETE_UNCONFIRMED/);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("rechazo conocido: sin toast genérico (lo muestra la confirmación) y sin reintento", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: { message: "WO_DELETE_STATE: solo borrador" } } as any);
    const { result } = renderHook(() => useDeleteWorkOrder(), { wrapper });
    await expect(result.current.mutateAsync(input)).rejects.toMatchObject({ message: "WO_DELETE_STATE: solo borrador" });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(genericHandler).not.toHaveBeenCalled();
  });

  it("error desconocido: manejador genérico", async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: { message: "boom" } } as any);
    const { result } = renderHook(() => useDeleteWorkOrder(), { wrapper });
    result.current.mutate(input);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(genericHandler).toHaveBeenCalled();
  });
});
