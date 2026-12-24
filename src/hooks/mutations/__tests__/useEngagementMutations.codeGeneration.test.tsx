import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCreateEngagement } from "../useEngagementMutations";

function createWrapper() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe("useCreateEngagement — code generation (BUG 0306-82)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls supabase.rpc with create_engagement_with_code and all 25 params", async () => {
    const mockData = {
      engagement_id: "eng-100",
      engagement_name: "Audit FY2027",
      engagement_code: "2027.121.001",
    };
    vi.mocked(supabase.rpc).mockResolvedValue({ data: mockData, error: null } as any);

    const { result } = renderHook(() => useCreateEngagement(), {
      wrapper: createWrapper(),
    });

    result.current.mutate({
      engagement_name: "Audit FY2027",
      client_id: "client-uuid",
      partner_id: "partner-uuid",
      manager_id: "manager-uuid",
      start_date: "2027-01-01",
      end_date: "2027-09-30",
      status: "active",
      oficina: 1,
      practica: 2,
      funcion: 1,
      society_id: "society-uuid",
      anio_fiscal: 2027,
      fecha_cierre: "2026-09-30",
      anio_fiscal_override: false,
      work_order_required: true,
      activity_required: true,
      is_internal: false,
      approval_required: true,
      contract_file_path: "contracts/123-abc.pdf",
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(supabase.rpc).toHaveBeenCalledWith("create_engagement_with_code", {
      p_engagement_name:     "Audit FY2027",
      p_client_id:           "client-uuid",
      p_partner_id:          "partner-uuid",
      p_manager_id:          "manager-uuid",
      p_start_date:          "2027-01-01",
      p_end_date:            "2027-09-30",
      p_status:              "active",
      p_oficina:             1,
      p_practica:            2,
      p_funcion:             1,
      p_society_id:          "society-uuid",
      p_anio_fiscal:         2027,
      p_work_order_required: true,
      p_activity_required:   true,
      p_is_internal:         false,
      p_approval_required:   true,
      p_fecha_cierre:        "2026-09-30",
      p_anio_fiscal_override: false,
      p_sqr_id:              null,
      p_encargado_id:        null,
      p_specialist_it_id:    null,
      p_specialist_tax_id:   null,
      p_contract_file_path:  "contracts/123-abc.pdf",
      p_taxonomy_id:         null,
      // 2026-12-22: fecha del contrato; sin valor viaja null.
      p_contract_date:       null,
    });
  });

  it("BUG 0625-151 (Codex review): defaults p_contract_file_path to null when omitted (internal engagements)", async () => {
    const mockData = {
      engagement_id: "eng-102",
      engagement_name: "Internal Training",
      engagement_code: "2027.100.001",
    };
    vi.mocked(supabase.rpc).mockResolvedValue({ data: mockData, error: null } as any);

    const { result } = renderHook(() => useCreateEngagement(), {
      wrapper: createWrapper(),
    });

    await result.current.mutateAsync({
      engagement_name: "Internal Training",
      client_id: "client-uuid",
      oficina: 1,
      practica: 0,
      funcion: 0,
      society_id: "society-uuid",
      anio_fiscal: 2027,
      fecha_cierre: "2027-09-30",
      is_internal: true,
    });

    const [, callArgs] = vi.mocked(supabase.rpc).mock.calls[0];
    expect((callArgs as { p_contract_file_path: unknown }).p_contract_file_path).toBeNull();
  });

  it("exposes the server-assigned engagement_code on a successful mutation (BUG 0603-140)", async () => {
    const mockData = {
      engagement_id: "eng-101",
      engagement_name: "Audit FY2027",
      engagement_code: "2027.121.007",
    };
    vi.mocked(supabase.rpc).mockResolvedValue({ data: mockData, error: null } as any);

    const { result } = renderHook(() => useCreateEngagement(), {
      wrapper: createWrapper(),
    });

    const returned = await result.current.mutateAsync({
      engagement_name: "Audit FY2027",
      client_id: "client-uuid",
      oficina: 1,
      practica: 2,
      funcion: 1,
      society_id: "society-uuid",
      anio_fiscal: 2027,
      fecha_cierre: "2027-09-30",
    });

    expect(returned.engagement_code).toBe("2027.121.007");
    await waitFor(() => expect(result.current.data?.engagement_code).toBe("2027.121.007"));
  });

  it("surfaces an RPC error as a rejected mutation", async () => {
    const rpcError = { message: "Correlativo error", code: "P0001" };
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: rpcError } as any);

    const onError = vi.fn();
    const { result } = renderHook(() => useCreateEngagement(), {
      wrapper: createWrapper(),
    });

    result.current.mutate(
      {
        engagement_name: "Bad Engagement",
        client_id: "client-uuid",
        oficina: 1,
        practica: 1,
        funcion: 1,
        society_id: "society-uuid",
        anio_fiscal: 2027,
        fecha_cierre: "2027-09-30",
      },
      { onError }
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(onError).toHaveBeenCalledWith(rpcError, expect.anything(), undefined);
  });
});
