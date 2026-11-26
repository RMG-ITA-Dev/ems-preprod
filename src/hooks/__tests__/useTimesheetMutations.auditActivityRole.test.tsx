import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useUpdateEntryActivity, useUpsertTimeEntry } from "../useTimesheetMutations";

/**
 * BUG 1113-235: el trigger enforce_audit_activity_role rechaza con AUDIT_ACTIVITY_ROLE_MISMATCH una actividad de
 * Auditoría que el rol del dueño no permite (p. ej. un día nuevo en una fila histórica). La Hoja lo traduce.
 */

vi.mock("sonner", () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

const ROLE_ERROR = { message: "AUDIT_ACTIVITY_ROLE_MISMATCH", code: "P0001", details: null };

describe("useTimesheetMutations — AUDIT_ACTIVITY_ROLE_MISMATCH (BUG 1113-235)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("al crear una hora muestra el mensaje traducido", async () => {
    vi.mocked(supabase.from).mockImplementation(
      () =>
        ({
          insert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({ data: null, error: ROLE_ERROR }),
            }),
          }),
          upsert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({ data: null, error: ROLE_ERROR }),
            }),
          }),
        }) as any,
    );
    const { result } = renderHook(() => useUpsertTimeEntry(), { wrapper: createWrapper() });
    result.current.mutate({
      staffId: "staff-1",
      engagementId: "eng-aud",
      activityId: "aud-a5",
      dateWorked: new Date("2026-11-17T12:00:00"),
      hours: 2,
      periodId: "p1",
      existingEntryId: null,
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.error).toHaveBeenCalledWith("timesheet.auditActivityRoleMismatch");
  });

  it("al cambiar la actividad de una fila muestra el mensaje traducido", async () => {
    vi.mocked(supabase.from).mockImplementation(
      () =>
        ({
          update: vi.fn().mockReturnValue({
            in: vi.fn().mockResolvedValue({ data: null, error: ROLE_ERROR }),
          }),
        }) as any,
    );
    const { result } = renderHook(() => useUpdateEntryActivity(), { wrapper: createWrapper() });
    result.current.mutate({ entryIds: ["t1"], newActivityId: "aud-a1" } as any);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.error).toHaveBeenCalledWith("timesheet.auditActivityRoleMismatch");
  });
});
