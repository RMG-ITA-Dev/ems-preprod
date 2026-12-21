import { describe, it, expect, vi, beforeEach } from "vitest";
import { HoursExportAccessDeniedError, fetchEngagementHoursExport } from "../useEngagementHoursExport";

// 261215-horas_usadas (review.md it.1 MF-02): el Excel solo se genera con una respuesta con acceso
// (selected_accessible === true); una denegación es un error propio y nunca un libro «en cero».

const mockRpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));

const PARAMS = { engagementId: "e1", start: "2026-10-01", end: "2026-12-20" };

describe("fetchEngagementHoursExport", () => {
  beforeEach(() => vi.clearAllMocks());

  it("llama al RPC con los tres parámetros y devuelve meta, categorías y entradas", async () => {
    mockRpc.mockResolvedValue({
      data: { meta: { selected_accessible: true, engagement_code: "E-1" }, categories: [{ category_name: "Socio" }], entries: [] },
      error: null,
    });
    const payload = await fetchEngagementHoursExport(PARAMS);
    expect(mockRpc).toHaveBeenCalledWith("engagement_hours_export", { p_engagement_id: "e1", p_start: "2026-10-01", p_end: "2026-12-20" });
    expect(payload.meta.engagement_code).toBe("E-1");
    expect(payload.categories).toHaveLength(1);
  });

  it("selected_accessible=false lanza HoursExportAccessDeniedError (no un libro vacío)", async () => {
    mockRpc.mockResolvedValue({ data: { meta: { selected_accessible: false }, categories: [], entries: [] }, error: null });
    await expect(fetchEngagementHoursExport(PARAMS)).rejects.toBeInstanceOf(HoursExportAccessDeniedError);
  });

  it("una respuesta sin selected_accessible o sin listas es un error, no un reporte", async () => {
    mockRpc.mockResolvedValue({ data: { meta: { engagement_code: "E-1" }, categories: [], entries: [] }, error: null });
    await expect(fetchEngagementHoursExport(PARAMS)).rejects.toThrow("respuesta incompleta");
    mockRpc.mockResolvedValue({ data: { meta: { selected_accessible: true } }, error: null });
    await expect(fetchEngagementHoursExport(PARAMS)).rejects.toThrow("respuesta incompleta");
  });

  it("sin meta o con error del RPC propaga el fallo", async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });
    await expect(fetchEngagementHoursExport(PARAMS)).rejects.toThrow("sin meta");
    mockRpc.mockResolvedValue({ data: null, error: new Error("rpc") });
    await expect(fetchEngagementHoursExport(PARAMS)).rejects.toThrow("rpc");
  });
});
