import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCopyPreviousWeek } from "../useTimesheetMutations";

/**
 * BUG 1113-235: "Copiar semana anterior" omite las filas de Auditoría cuya actividad el rol del usuario ya no
 * permite (y avisa), en vez de dejar que el trigger enforce_audit_activity_role rechace el lote entero.
 * funcion/practica del encargo llegan por list_own_engagement_labels() (engagements tiene RLS).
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

// Semana destino: lun 2026-11-16. Semana origen: lun 2026-11-09.
const CURRENT_WEEK_START = new Date("2026-11-16T12:00:00");

const PREV_ENTRIES = [
  // Auditoría, actividad general
  { engagement_id: "eng-aud", activity_id: "aud-a1", date_worked: "2026-11-09", activity: { specialty: null } },
  // Auditoría, IT Audit
  { engagement_id: "eng-aud", activity_id: "aud-a5", date_worked: "2026-11-10", activity: { specialty: "ita" } },
  // Otra práctica (TAX): la regla no aplica
  { engagement_id: "eng-tax", activity_id: "tax-a1", date_worked: "2026-11-11", activity: { specialty: null } },
];

const ENGAGEMENT_LABELS = [
  { engagement_id: "eng-aud", funcion: 1, practica: 1 },
  { engagement_id: "eng-tax", funcion: 1, practica: 3 },
];

let inserted: Array<{ engagement_id: string; activity_id: string }> = [];

function mockSupabase() {
  inserted = [];
  let timeEntriesCall = 0;
  vi.mocked(supabase.from).mockImplementation((table: string) => {
    if (table === "timesheet_periods") {
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
            }),
          }),
        }),
      } as any;
    }
    if (table === "time_entries") {
      timeEntriesCall += 1;
      const rows = timeEntriesCall === 1 ? PREV_ENTRIES : [];
      if (timeEntriesCall <= 2) {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({ data: rows, error: null }),
                }),
              }),
            }),
          }),
        } as any;
      }
      return {
        insert: vi.fn().mockImplementation((rowsToInsert: typeof inserted) => {
          inserted = rowsToInsert;
          return Promise.resolve({ error: null });
        }),
      } as any;
    }
    throw new Error(`Unexpected table: ${table}`);
  });
  vi.mocked(supabase.rpc).mockImplementation(((fn: string) => {
    if (fn === "list_own_engagement_labels") return Promise.resolve({ data: ENGAGEMENT_LABELS, error: null });
    if (fn === "list_loggable_engagements") {
      return Promise.resolve({ data: [{ engagement_id: "eng-aud" }, { engagement_id: "eng-tax" }], error: null });
    }
    return Promise.resolve({ data: null, error: null });
  }) as any);
}

async function runCopy(roleKey: string | null) {
  const { result } = renderHook(() => useCopyPreviousWeek(), { wrapper: createWrapper() });
  result.current.mutate({
    staffId: "staff-1",
    currentWeekStart: CURRENT_WEEK_START,
    periodId: null,
    workDays: 5,
    roleKey,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  return result.current.data!;
}

describe("useCopyPreviousWeek — actividades de Auditoría por rol (BUG 1113-235)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSupabase();
  });

  it("manager: omite IT Audit, copia el resto y avisa", async () => {
    const data = await runCopy("manager");
    expect(data.roleSkippedCount).toBe(1);
    expect(data.copiedCount).toBe(2);
    expect(inserted.map((r) => r.activity_id).sort()).toEqual(["aud-a1", "tax-a1"]);
    expect(toast.info).toHaveBeenCalledWith("timesheet.activityRoleEntriesSkipped");
  });

  it("ita_senior: omite la actividad general de Auditoría; la de otra práctica se copia", async () => {
    const data = await runCopy("ita_senior");
    expect(data.roleSkippedCount).toBe(1);
    expect(inserted.map((r) => r.activity_id).sort()).toEqual(["aud-a5", "tax-a1"]);
  });

  it("admin: no omite nada y no consulta los encargos", async () => {
    const data = await runCopy("admin");
    expect(data.roleSkippedCount).toBe(0);
    expect(data.copiedCount).toBe(3);
    expect(vi.mocked(supabase.rpc)).not.toHaveBeenCalledWith("list_own_engagement_labels", expect.anything());
  });

  it("si la consulta de encargos falla no omite nada (decide el backend)", async () => {
    vi.mocked(supabase.rpc).mockImplementation(((fn: string) => {
      if (fn === "list_own_engagement_labels") return Promise.resolve({ data: null, error: { message: "boom" } });
      return Promise.resolve({ data: null, error: null });
    }) as any);
    const data = await runCopy("manager");
    expect(data.roleSkippedCount).toBe(0);
    expect(data.copiedCount).toBe(3);
  });

  it("si todo se omite por el rol no muestra 'semana ya copiada'", async () => {
    const data = await runCopy("tax_assistant");
    // tax_assistant: aud-a1 y aud-a5 no corresponden; tax-a1 (otra práctica) sí se copia.
    expect(data.roleSkippedCount).toBe(2);
    expect(toast.info).not.toHaveBeenCalledWith("timesheet.previousWeekAlreadyCopied");
  });
});
