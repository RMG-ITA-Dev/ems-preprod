import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  useCreateIndustry,
  useUpdateIndustry,
  useDeleteIndustry,
} from "../useIndustryMutations";

// Create wrapper with fresh QueryClient
function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("useIndustryMutations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("useCreateIndustry", () => {
    it("should call supabase insert with correct data", async () => {
      const mockData = { industry_id: "1", industry_name: "Tech", fiscal_year_end: "December 31" };
      const mockSingle = vi.fn().mockResolvedValue({ data: mockData, error: null });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockInsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);

      const { result } = renderHook(() => useCreateIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({ industry_name: "Tech", fiscal_year_end: "December 31" });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.from).toHaveBeenCalledWith("industries");
      expect(mockInsert).toHaveBeenCalledWith({ industry_name: "Tech", fiscal_year_end: "December 31" });
      expect(toast.success).toHaveBeenCalled();
    });

    it("1028-218: forwards the selected status to insert", async () => {
      const mockSingle = vi.fn().mockResolvedValue({ data: { industry_id: "1" }, error: null });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockInsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);

      const { result } = renderHook(() => useCreateIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({ industry_name: "Tech", fiscal_year_end: "December 31", status: "inactive" });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockInsert).toHaveBeenCalledWith({
        industry_name: "Tech",
        fiscal_year_end: "December 31",
        status: "inactive",
      });
    });

    it("should handle errors correctly", async () => {
      const mockError = { message: "Database error" };
      const mockSingle = vi.fn().mockResolvedValue({ data: null, error: mockError });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockInsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);

      const { result } = renderHook(() => useCreateIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({ industry_name: "Tech", fiscal_year_end: "December 31" });

      await waitFor(() => expect(result.current.isError).toBe(true));
    });
  });

  describe("useUpdateIndustry", () => {
    it("should call supabase update with correct data", async () => {
      const mockData = { industry_id: "1", industry_name: "Updated Tech", fiscal_year_end: "March 31" };
      const mockSingle = vi.fn().mockResolvedValue({ data: mockData, error: null });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockEq = vi.fn().mockReturnValue({ select: mockSelect });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({ id: "1", data: { industry_name: "Updated Tech" } });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.from).toHaveBeenCalledWith("industries");
      expect(mockUpdate).toHaveBeenCalledWith({ industry_name: "Updated Tech" });
      expect(mockEq).toHaveBeenCalledWith("industry_id", "1");
      expect(toast.success).toHaveBeenCalled();
    });

    it("1028-218: forwards a status-only change and targets industry_id", async () => {
      const mockSingle = vi.fn().mockResolvedValue({ data: { industry_id: "1" }, error: null });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockEq = vi.fn().mockReturnValue({ select: mockSelect });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({ id: "1", data: { status: "inactive" } });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockUpdate).toHaveBeenCalledWith({ status: "inactive" });
      expect(mockEq).toHaveBeenCalledWith("industry_id", "1");
    });
  });

  describe("useDeleteIndustry", () => {
    it("should call supabase delete with correct id", async () => {
      const mockEq = vi.fn().mockResolvedValue({ error: null });
      const mockDelete = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ delete: mockDelete } as any);

      const { result } = renderHook(() => useDeleteIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate("1");

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.from).toHaveBeenCalledWith("industries");
      expect(mockDelete).toHaveBeenCalled();
      expect(mockEq).toHaveBeenCalledWith("industry_id", "1");
      expect(toast.success).toHaveBeenCalled();
    });

    it("1116-236: FK violation (23503) rejects without any toast (IndustryForm shows the dialog)", async () => {
      const mockEq = vi.fn().mockResolvedValue({
        error: {
          code: "23503",
          message:
            'update or delete on table "industries" violates foreign key constraint "clients_industry_id_fkey" on table "clients"',
        },
      });
      const mockDelete = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ delete: mockDelete } as any);

      const { result } = renderHook(() => useDeleteIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate("1");

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect((result.current.error as { code?: string } | null)?.code).toBe("23503");
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("1116-236: other delete errors keep the generic handler", async () => {
      const mockEq = vi.fn().mockResolvedValue({ error: { code: "42501", message: "permission denied" } });
      const mockDelete = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ delete: mockDelete } as any);

      const { result } = renderHook(() => useDeleteIndustry(), {
        wrapper: createWrapper(),
      });

      result.current.mutate("1");

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith("Error deleting industry", expect.anything());
      expect(toast.success).not.toHaveBeenCalled();
    });
  });
});
