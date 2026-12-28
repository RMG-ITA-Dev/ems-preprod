import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// dash_personal (review.md I1-MF-01): guardar o borrar horas deja vieja la caché de Personal.

vi.mock("@/integrations/supabase/client", () => {
  const result = { data: {}, error: null };
  const chain: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown) => resolve(result),
  };
  for (const name of ["insert", "update", "delete", "eq", "in", "select", "single"]) chain[name] = () => chain;
  return { supabase: { from: () => chain } };
});

import {
  useDeleteRowEntries,
  useDeleteTimeEntry,
  useUpdateEntryActivity,
  useUpsertTimeEntry,
} from "../useTimesheetMutations";

const entry = {
  staffId: "s",
  engagementId: "e",
  activityId: "a",
  dateWorked: new Date(2026, 11, 14),
  hours: 8,
  periodId: "p",
  existingEntryId: null as string | null,
};

describe("caché del Dashboard Personal al cambiar horas", () => {
  it.each([
    ["crear", useUpsertTimeEntry, entry],
    ["actualizar", useUpsertTimeEntry, { ...entry, existingEntryId: "t" }],
    ["borrar al poner 0", useUpsertTimeEntry, { ...entry, hours: 0, existingEntryId: "t" }],
    ["borrar", useDeleteTimeEntry, "t"],
    ["borrar fila", useDeleteRowEntries, ["t"]],
    ["cambiar actividad", useUpdateEntryActivity, { entryIds: ["t"], newActivityId: "a2" }],
  ])("%s", async (_name, useHook, variables) => {
    const client = new QueryClient();
    const key = ["dashboard", "personal", "overview-v2", "2026-01-01", "2026-12-31"];
    client.setQueryData(key, {});
    const { result } = renderHook(() => (useHook as () => { mutateAsync: (v: unknown) => Promise<unknown> })(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await result.current.mutateAsync(variables);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
