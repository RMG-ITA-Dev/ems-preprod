import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

// 1125-242 (plan_v2.md, Tests): hook delgado sobre el RPC hours_tracking_overview. Mismo patrón de
// mock que usePersonalOverview.test.tsx, con .abortSignal() encadenado.

const mockAbortSignal = vi.fn();
const mockRpc = vi.fn((..._args: any[]) => ({ abortSignal: mockAbortSignal }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (...args: any[]) => mockRpc(...args),
  },
}));

let dashboardState: Record<string, unknown> = {};
vi.mock("@/contexts/DashboardContext", () => ({
  useDashboard: () => dashboardState,
}));

let staffState: {
  staffRecord: { society_id: string | null } | null | undefined;
  isLoading: boolean;
  isError?: boolean;
  refetch?: () => unknown;
} = {
  staffRecord: null,
  isLoading: false,
};
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => staffState,
}));

import {
  useEffectiveTrackingSociety,
  useHoursTrackingOverview,
  useTrackingSocietyResolution,
} from "../useHoursTrackingOverview";
import { emptyHoursTrackingPayload } from "@/components/dashboard/tabs/hoursTrackingOverviewTypes";

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
    qc,
  };
}

describe("useHoursTrackingOverview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dashboardState = { selectedTrackingSocietyId: undefined };
    staffState = { staffRecord: null, isLoading: false };
    mockAbortSignal.mockResolvedValue({ data: emptyHoursTrackingPayload(), error: null });
  });

  it("llama a hours_tracking_overview con p_start/p_end/p_society_id y .abortSignal(signal)", async () => {
    const { wrapper } = createWrapper();
    const view = renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", "soc-A"), { wrapper });
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith("hours_tracking_overview", {
      p_start: "2026-01-01",
      p_end: "2026-12-31",
      p_society_id: "soc-A",
    });
    expect(mockAbortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("la queryKey incluye la sociedad (y el rango)", async () => {
    const { wrapper, qc } = createWrapper();
    renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", "soc-A"), { wrapper });
    await waitFor(() => expect(mockRpc).toHaveBeenCalled());
    const queries = qc.getQueryCache().findAll({ queryKey: ["dashboard", "seguimiento", "overview"] });
    expect(
      queries.some(
        (q) =>
          q.queryKey.includes("soc-A") && q.queryKey.includes("2026-01-01") && q.queryKey.includes("2026-12-31"),
      ),
    ).toBe(true);
  });

  it("sociedad undefined (sin resolver) -> consulta deshabilitada, no llama al RPC", async () => {
    const { wrapper } = createWrapper();
    renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", undefined), { wrapper });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("sin resolver (undefined) y 'Toda la firma' (null) NO comparten key: no se sirven cifras de la firma (R4)", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    // La firma ya está en caché (p. ej. de una visita anterior de la sesión).
    const firm = emptyHoursTrackingPayload();
    qc.setQueryData(["dashboard", "seguimiento", "overview", "2026-01-01", "2026-12-31", null], firm);

    const unresolved = renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", undefined), { wrapper });
    await new Promise((r) => setTimeout(r, 10));
    expect(unresolved.result.current.data).toBeUndefined();
    expect(mockRpc).not.toHaveBeenCalled();

    // Con la firma elegida explícitamente sí se sirve esa caché.
    const explicit = renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", null), { wrapper });
    expect(explicit.result.current.data).toBe(firm);
  });

  it("sociedad null -> 'Toda la firma': envía p_society_id = null", async () => {
    const { wrapper } = createWrapper();
    renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", null), { wrapper });
    await waitFor(() => expect(mockRpc).toHaveBeenCalled());
    expect(mockRpc.mock.calls[0][1]).toEqual({ p_start: "2026-01-01", p_end: "2026-12-31", p_society_id: null });
  });

  it("fechas vacías -> consulta deshabilitada", async () => {
    const { wrapper } = createWrapper();
    renderHook(() => useHoursTrackingOverview("", "", "soc-A"), { wrapper });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("data nulo -> payload vacío del factory", async () => {
    mockAbortSignal.mockResolvedValue({ data: null, error: null });
    const { wrapper } = createWrapper();
    const view = renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", null), { wrapper });
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.data).toEqual(emptyHoursTrackingPayload());
  });

  it("el error del RPC se propaga, no se degrada a un payload vacío", async () => {
    mockAbortSignal.mockResolvedValue({ data: null, error: { message: "boom" } });
    const { wrapper } = createWrapper();
    const view = renderHook(() => useHoursTrackingOverview("2026-01-01", "2026-12-31", null), { wrapper });
    await waitFor(() => expect(view.result.current.isError).toBe(true));
    expect(view.result.current.data).toBeUndefined();
  });

  it("cambiar de sociedad no conserva los datos de la anterior (sin keepPreviousData)", async () => {
    let resolveB: (v: unknown) => void = () => {};
    mockAbortSignal.mockImplementation(() => {
      const calls = mockRpc.mock.calls;
      const society = calls[calls.length - 1][1].p_society_id;
      if (society === "soc-B") return new Promise((r) => { resolveB = r; });
      return Promise.resolve({ data: emptyHoursTrackingPayload(), error: null });
    });
    const { wrapper } = createWrapper();
    const view = renderHook(({ s }) => useHoursTrackingOverview("2026-01-01", "2026-12-31", s), {
      wrapper,
      initialProps: { s: "soc-A" as string | null },
    });
    await waitFor(() => expect(view.result.current.data).toBeDefined());

    view.rerender({ s: "soc-B" });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    expect(view.result.current.data).toBeUndefined();
    resolveB({ data: emptyHoursTrackingPayload(), error: null });
  });
});

describe("useEffectiveTrackingSociety", () => {
  beforeEach(() => {
    dashboardState = { selectedTrackingSocietyId: undefined };
    staffState = { staffRecord: null, isLoading: false };
  });

  it("sin selección: la sociedad del usuario (staff.society_id)", () => {
    staffState = { staffRecord: { society_id: "soc-A" }, isLoading: false };
    const { result } = renderHook(() => useEffectiveTrackingSociety());
    expect(result.current).toBe("soc-A");
  });

  it("la selección del filtro prevalece, incluida null = Toda la firma", () => {
    staffState = { staffRecord: { society_id: "soc-A" }, isLoading: false };
    dashboardState = { selectedTrackingSocietyId: "soc-B" };
    expect(renderHook(() => useEffectiveTrackingSociety()).result.current).toBe("soc-B");
    dashboardState = { selectedTrackingSocietyId: null };
    expect(renderHook(() => useEffectiveTrackingSociety()).result.current).toBeNull();
  });

  it("ficha aún cargando -> undefined (sin resolver)", () => {
    staffState = { staffRecord: undefined, isLoading: true };
    expect(renderHook(() => useEffectiveTrackingSociety()).result.current).toBeUndefined();
  });

  it("la consulta de la ficha falló -> sin resolver (undefined) y staffError; NO cae a la firma (R4)", () => {
    const refetch = vi.fn();
    staffState = { staffRecord: undefined, isLoading: false, isError: true, refetch };
    const { result } = renderHook(() => useTrackingSocietyResolution());
    expect(result.current.societyId).toBeUndefined();
    expect(result.current.staffError).toBe(true);
    result.current.retryStaff();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("un refetch fallido de la ficha con datos previos conserva su sociedad", () => {
    staffState = { staffRecord: { society_id: "soc-A" }, isLoading: false, isError: true };
    const { result } = renderHook(() => useTrackingSocietyResolution());
    expect(result.current.societyId).toBe("soc-A");
    expect(result.current.staffError).toBe(false);
  });

  it("con una selección explícita el error de la ficha no bloquea", () => {
    staffState = { staffRecord: undefined, isLoading: false, isError: true };
    dashboardState = { selectedTrackingSocietyId: null };
    const { result } = renderHook(() => useTrackingSocietyResolution());
    expect(result.current.societyId).toBeNull();
    expect(result.current.staffError).toBe(false);
  });

  it("ficha cargada sin sociedad (o sin ficha) -> null: Toda la firma", () => {
    staffState = { staffRecord: { society_id: null }, isLoading: false };
    expect(renderHook(() => useEffectiveTrackingSociety()).result.current).toBeNull();
    staffState = { staffRecord: null, isLoading: false };
    expect(renderHook(() => useEffectiveTrackingSociety()).result.current).toBeNull();
  });
});
