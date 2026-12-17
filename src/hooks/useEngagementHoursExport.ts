import { useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { HoursExportPayload } from "@/lib/encargoHoursReportXlsx";

// Reporte Excel del detalle de horas: el RPC `engagement_hours_export` (SECURITY DEFINER) trae las
// cargas por día con su estado y quién las revisó, el presupuesto por categoría y los datos del
// encabezado. Se llama SOLO al pulsar «Exportar Excel» (mutación, no consulta): abrir el diálogo
// no paga ese costo. El RPC aún no está en src/integrations/supabase/types.ts (autogenerado) --
// mismo escape `as never` que useEngagementHoursDetail.ts. Un error se propaga: nunca se genera
// un archivo a medias.

/** El RPC respondió «sin acceso» (selected_accessible=false): el permiso se perdió con el diálogo
 * abierto. NO es un fallo técnico; el diálogo lo trata como pérdida de acceso y no genera archivo. */
export class HoursExportAccessDeniedError extends Error {
  constructor() {
    super("engagement_hours_export: sin acceso al encargo");
    this.name = "HoursExportAccessDeniedError";
  }
}

export interface EngagementHoursExportParams {
  engagementId: string;
  start: string;
  end: string;
}

export async function fetchEngagementHoursExport({
  engagementId,
  start,
  end,
}: EngagementHoursExportParams): Promise<HoursExportPayload> {
  const { data, error } = await supabase.rpc(
    "engagement_hours_export" as never,
    { p_engagement_id: engagementId, p_start: start, p_end: end } as never,
  );
  if (error) throw error;
  const payload = (data ?? null) as unknown as Partial<HoursExportPayload> | null;
  if (!payload?.meta) throw new Error("engagement_hours_export: respuesta sin meta");
  // Solo `true` genera el archivo: una denegación (false) o un payload sin el campo no producen
  // un libro «en cero» con aspecto de real.
  if (payload.meta.selected_accessible === false) throw new HoursExportAccessDeniedError();
  if (payload.meta.selected_accessible !== true || !Array.isArray(payload.entries) || !Array.isArray(payload.categories)) {
    throw new Error("engagement_hours_export: respuesta incompleta");
  }
  return {
    meta: payload.meta,
    categories: payload.categories ?? [],
    entries: payload.entries ?? [],
  };
}

export function useEngagementHoursExport() {
  return useMutation({ mutationFn: fetchEngagementHoursExport });
}
