import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { rpcUntyped } from "@/lib/rpcUntyped";
import type { BillingRequest, BillingRequestPreview } from "@/lib/billingRequest";

// Los NUMERIC llegan como texto desde PostgREST: se convierten una vez, aca.
function normalizeRequest(r: BillingRequest): BillingRequest {
  return {
    ...r,
    amount: Number(r.amount),
    percentage: Number(r.percentage),
    wo_total: r.wo_total != null ? Number(r.wo_total) : null,
    exchange_rate: r.exchange_rate != null ? Number(r.exchange_rate) : null,
    amount_bob: r.amount_bob != null ? Number(r.amount_bob) : null,
  };
}

/**
 * Solicitud de Facturacion: todas las solicitudes de la OT (todas las versiones), en UNA
 * consulta, igual que la bitacora y las notas. El chip de cada fila, sus acciones y el historial
 * salen de este arreglo.
 */
export function useBillingRequests(woId: string | undefined) {
  return useQuery({
    queryKey: ["billing_requests", woId],
    queryFn: async (): Promise<BillingRequest[]> => {
      const { data, error } = await supabase
        .from("wo_installment_billing_requests" as never)
        .select(
          "*, sender:staff!wo_installment_billing_requests_sent_by_fkey(first_name, last_name)," +
            " closer:staff!wo_installment_billing_requests_closed_by_fkey(first_name, last_name)",
        )
        .eq("wo_id", woId!)
        .order("version", { ascending: true });
      if (error) throw error;
      return ((data ?? []) as unknown as BillingRequest[]).map(normalizeRequest);
    },
    enabled: !!woId,
  });
}

/**
 * La foto que se enviaria con esa fecha de TC (preview_billing_request). Se vuelve a pedir al
 * cambiar la fecha; mientras llega se conserva la anterior para que el modal no parpadee.
 */
export function useBillingRequestPreview(installmentId: string | null, rateDate: string | null) {
  return useQuery({
    queryKey: ["billing_request_preview", installmentId, rateDate],
    queryFn: async (): Promise<BillingRequestPreview> => {
      const { data, error } = await rpcUntyped("preview_billing_request", {
        p_installment_id: installmentId,
        p_rate_date: rateDate,
      });
      if (error) throw error;
      const p = data as BillingRequestPreview;
      return {
        ...p,
        amount: Number(p.amount),
        percentage: Number(p.percentage),
        wo_total: p.wo_total != null ? Number(p.wo_total) : null,
        exchange_rate: p.exchange_rate != null ? Number(p.exchange_rate) : null,
        amount_bob: p.amount_bob != null ? Number(p.amount_bob) : null,
      };
    },
    enabled: !!installmentId,
    // Solo entre fechas de la MISMA cuota: al abrir otra cuota no se muestra la foto de la anterior.
    placeholderData: (prev, prevQuery) =>
      prevQuery?.queryKey[1] === installmentId ? prev : undefined,
    // La foto cambia con el cliente y el plan: siempre fresca al abrir el modal.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Una solicitud por su id (la bandeja de Cobranzas trae solo el id y el estado de la ultima). */
export function useBillingRequest(requestId: string | null) {
  return useQuery({
    queryKey: ["billing_request", requestId],
    queryFn: async (): Promise<BillingRequest> => {
      const { data, error } = await supabase
        .from("wo_installment_billing_requests" as never)
        .select(
          "*, sender:staff!wo_installment_billing_requests_sent_by_fkey(first_name, last_name)," +
            " closer:staff!wo_installment_billing_requests_closed_by_fkey(first_name, last_name)",
        )
        .eq("request_id", requestId!)
        .single();
      if (error) throw error;
      return normalizeRequest(data as unknown as BillingRequest);
    },
    enabled: !!requestId,
  });
}
