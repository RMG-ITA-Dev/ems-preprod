import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCopyToCurrentWeek } from "../useTimesheetMutations";

/**
 * BUG 1113-235: "Copiar a semana actual" omite las filas de Auditoría cuya actividad el rol del usuario ya no
 * permite (y avisa), en vez de dejar que el trigger enforce_audit_activity_role rechace el lote entero.
 * funcion/practica llegan en la misma list_own_engagement_labels() que ya trae las fechas de los encargos.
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

// Semana origen sin feriados: lun 2026-09-28 .. vie 2026-10-02. "Hoy" = 2026-10-07 (semana destino 2026-10-05).
const SOURCE_WEEK_START = new Date("2026-09-28T12:00:00");

const SOURCE_ENTRIES = [
  { engagement_id: "eng-aud", activity_id: "aud-a1", date_worked: "2026-09-28", hours_logged: 4, activity: { specialty: null } },
  { engagement_id: "eng-aud", activity_id: "aud-a6", date_worked: "2026-09-29", hours_logged: 3, activity: { specialty: "tax" } },
  { engagement_id: "eng-adm", activity_id: "adm", date_worked: "2026-09-30", hours_logged: 2, activity: { specialty: null } },
];

const ENGAGEMENT_LABELS = [
  { engagement_id: "eng-aud", engagement_code: "A-1", engagement_name: "Audit", start_date: null, end_date: null, funcion: 1, practica: 1 },
  { engagement_id: "eng-adm", engagement_code: "ADM", engagement_name: "Adm", start_date: null, end_date: null, funcion: 0, practica: null },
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
      if (timeEntriesCall <= 2) {
        const rows = timeEntriesCall === 1 ? [] : SOURCE_ENTRIES;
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
    if (table === "holidays") {
      return {
        select: vi.fn().mockReturnValue({
          gte: vi.fn().mockReturnValue({ lte: vi.fn().mockResolvedValue({ data: [], error: null }) }),
        }),
      } as any;
    }
    if (table === "global_settings") {
      return {
        select: vi.fn().mockReturnValue({
          in: vi.fn().mockResolvedValue({
            data: [
              { setting_key: "HOLIDAY_ENGAGEMENT_ID", setting_value: "eng-holiday" },
              { setting_key: "ADM_ACTIVITY_ID", setting_value: "adm" },
              { setting_key: "DAILY_MIN", setting_value: "8" },
            ],
            error: null,
          }),
        }),
      } as any;
    }
    throw new Error(`Unexpected table: ${table}`);
  });
  vi.mocked(supabase.rpc).mockImplementation(((fn: string) => {
    if (fn === "list_own_engagement_labels") return Promise.resolve({ data: ENGAGEMENT_LABELS, error: null });
    // fetchLoggableEngagementIds: sin datos => null => no filtra por sociedad.
    return Promise.resolve({ data: null, error: null });
  }) as any);
}

async function runCopy(roleKey: string | null) {
  const { result } = renderHook(() => useCopyToCurrentWeek(), { wrapper: createWrapper() });
  result.current.mutate({
    staffId: "staff-1",
    staffCity: "La Paz",
    sourceWeekStart: SOURCE_WEEK_START,
    workDays: 5,
    roleKey,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  return result.current.data!;
}

describe("useCopyToCurrentWeek — actividades de Auditoría por rol (BUG 1113-235)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-07T12:00:00"));
    mockSupabase();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("senior: omite la actividad Tax de Auditoría, copia la general y la administrativa, y avisa", async () => {
    const data = await runCopy("senior");
    expect(data.roleSkippedCount).toBe(1);
    expect(inserted.map((r) => r.activity_id).sort()).toEqual(["adm", "aud-a1"]);
    expect(toast.info).toHaveBeenCalledWith("timesheet.activityRoleEntriesSkipped");
  });

  it("tax_manager: copia Tax, omite la general de Auditoría; ADM no se toca", async () => {
    const data = await runCopy("tax_manager");
    expect(data.roleSkippedCount).toBe(1);
    expect(inserted.map((r) => r.activity_id).sort()).toEqual(["adm", "aud-a6"]);
  });

  it("admin: no omite nada", async () => {
    const data = await runCopy("admin");
    expect(data.roleSkippedCount).toBe(0);
    expect(inserted).toHaveLength(3);
  });
});
