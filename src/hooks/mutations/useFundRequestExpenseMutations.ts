import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { createMutationErrorHandler } from "@/lib/error-handler";
import i18n from "@/i18n";
import { congratsWhenAllClear } from "@/hooks/useCongratsWhenAllClear";

// NOTE: fund_request_expenses is NOT yet in the generated Supabase types.
// Cast the client to `any` until Lovable regenerates types after the migration.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sb = supabase as any;

/**
 * Verifica que un UPDATE/DELETE haya afectado filas.
 *
 * Imprescindible en este archivo: cuando RLS bloquea un UPDATE o un DELETE,
 * Postgres NO lanza error — la sentencia afecta 0 filas y PostgREST responde 204
 * limpio, así que `error` viene null, la mutación resuelve y `onSuccess` canta
 * éxito sin que nada haya cambiado.
 *
 * Reportado 2026-07-31: el Gerente de Contabilidad revisaba una factura, veía
 * "Factura revisada" y el gasto seguía en "Aprobado Gerente" (le faltaba la policy
 * de UPDATE, que agrega 20260731010000). Las 11 mutaciones de este archivo tenían
 * el mismo patrón, así que la verificación se centraliza acá en vez de repetirse.
 *
 * @param affected filas devueltas por `.select(...)` tras el update/delete
 * @param expected cantidad esperada; si se omite, basta con que haya al menos una
 */
function assertAffected(affected: unknown, expected?: number): void {
  const rows = Array.isArray(affected) ? affected.length : 0;
  if (rows === 0 || (expected !== undefined && rows < expected)) {
    throw new Error(i18n.t("fundRequestExpense.errors.notPermittedOrChanged"));
  }
}

export interface FundRequestExpenseInput {
  fund_request_id: string;
  wo_id: string;
  expense_type_id?: string | null;
  expense_date: string;
  expense_date_end?: string | null;
  days?: number | null;
  amount: number;
  currency: "BOB" | "USD";
  description?: string | null;
  document_number?: string | null;
  supplier_name?: string | null;
  supplier_tax_id?: string | null;
  attachment_url?: string | null;
}

const invalidate = (
  qc: ReturnType<typeof useQueryClient>,
  fundRequestId?: string,
  expenseId?: string,
) => {
  qc.invalidateQueries({ queryKey: ["fund_request_expenses", fundRequestId] });
  if (expenseId) qc.invalidateQueries({ queryKey: ["fund_request_expense", expenseId] });
  // Indicadores de las listas (conteos por estado)
  qc.invalidateQueries({ queryKey: ["fund_request_expense_counts"] });
  // La bitácora la escriben triggers: cualquier cambio de estado agrega eventos.
  qc.invalidateQueries({ queryKey: ["fund_request_events"] });
  // dash_personal: la pestaña Personal muestra solicitudes y gastos propios.
  qc.invalidateQueries({ queryKey: ["dashboard", "personal"] });
};

export function useCreateFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: FundRequestExpenseInput) => {
      const { data, error } = await sb
        .from("fund_request_expenses")
        .insert({ ...input, status: "borrador" })
        .select()
        .single();
      if (error) throw error;
      return data as { fre_id: string; fund_request_id: string };
    },
    onSuccess: (created) => {
      invalidate(queryClient, created.fund_request_id);
      toast.success(i18n.t("messages.createSuccess", { entity: i18n.t("entities.expense") }));
    },
    onError: createMutationErrorHandler("creating fund request expense"),
  });
}

export function useUpdateFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      data,
    }: {
      id: string;
      data: Partial<FundRequestExpenseInput>;
    }) => {
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update(data)
        .eq("fre_id", id)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected);
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("messages.updateSuccess", { entity: i18n.t("entities.expense") }));
    },
    onError: createMutationErrorHandler("updating fund request expense"),
  });
}

export function useSubmitFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update({ status: "pendiente_aprobacion", submitted_at: new Date().toISOString() })
        .eq("fre_id", id)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected);
      return { fre_id: id };
    },
    onSuccess: (_, id) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.submittedSuccess"));
    },
    onError: createMutationErrorHandler("submitting fund request expense"),
  });
}

/**
 * Envío en LOTE: manda todos los gastos indicados a aprobación de una sola vez
 * (modelo "rendición": se envía el conjunto, no uno por uno).
 */
export function useSubmitAllFundRequestExpenses() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      fundRequestId,
      ids,
    }: {
      fundRequestId: string;
      ids: string[];
    }) => {
      if (ids.length === 0) return { fundRequestId, count: 0 };
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update({
          status: "pendiente_aprobacion",
          submitted_at: new Date().toISOString(),
          // Limpia la decisión previa (al reenviar un gasto observado/rechazado
          // arranca un ciclo nuevo; el gerente no debe ver la nota vieja).
          manager_notes: null,
          rejection_reason: null,
          manager_decided_at: null,
        })
        .in("fre_id", ids)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected, ids.length);
      return { fundRequestId, count: ids.length };
    },
    onSuccess: ({ fundRequestId, count }) => {
      invalidate(queryClient, fundRequestId);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.allSubmittedSuccess", { count }));
    },
    onError: createMutationErrorHandler("submitting fund request expenses"),
  });
}

/**
 * El solicitante reenvía DIRECTO a contabilidad un gasto que el asistente
 * había devuelto: adjunta el respaldo y vuelve a 'aprobado_gerente' (no pasa
 * por el gerente otra vez). Solo se cambia el respaldo; el resto queda igual.
 */
// Reenvío directo a Contabilidad de un gasto devuelto: el solicitante puede haber corregido
// cualquier campo (decisión S3), así que viaja el gasto completo junto con el cambio de estado.
export function useResendReturnedExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Record<string, unknown> }) => {
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update({
          ...data,
          status: "aprobado_gerente",
          returned_by_assistant: false,
        })
        .eq("fre_id", id)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected);
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.resentToAccountingSuccess"));
    },
    onError: createMutationErrorHandler("resending returned expense"),
  });
}

/**
 * Asistente devuelve un gasto por falta de respaldo: vuelve al solicitante
 * (observado) con el flag para que, al reenviar, regrese DIRECTO al asistente.
 */
export function useReturnFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes: string }) => {
      const { error } = await sb.rpc("fund_request_expense_review", {
        p_fre_id: id,
        p_decision: "return",
        p_notes: notes,
      });
      if (error) throw error;
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.returnedSuccess"));
    },
    onError: createMutationErrorHandler("returning fund request expense"),
  });
}

/**
 * Contabilidad rechaza un gasto en los días 4 y 5 (pasada la fecha fin ya nadie podría
 * corregirlo, así que no se devuelve). El servidor valida la ventana.
 */
export function useAccountingRejectFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes: string }) => {
      const { error } = await sb.rpc("fund_request_expense_review", {
        p_fre_id: id,
        p_decision: "reject",
        p_notes: notes,
      });
      if (error) throw error;
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.rejectedByAccountingSuccess"));
    },
    onError: createMutationErrorHandler("rejecting fund request expense"),
  });
}

/**
 * Decisión en LOTE del gerente: aprueba / observa / rechaza TODOS los gastos
 * indicados de una sola vez (no uno por uno). RLS filtra por OT del gerente.
 */
export function useDecideAllFundRequestExpenses() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      fundRequestId,
      ids,
      decision,
      notes,
    }: {
      fundRequestId: string;
      ids: string[];
      decision: "aprobado_gerente" | "observado" | "rechazado";
      notes?: string;
    }) => {
      if (ids.length === 0) return { fundRequestId, decision, count: 0 };
      const now = new Date().toISOString();
      const update: Record<string, unknown> =
        decision === "rechazado"
          ? {
              status: "rechazado",
              manager_decided_at: now,
              rejection_reason: notes?.trim() || null,
              manager_notes: null,
            }
          : {
              status: decision,
              manager_decided_at: now,
              manager_notes: notes?.trim() || null,
              rejection_reason: null,
            };
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update(update)
        .in("fre_id", ids)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected, ids.length);
      return { fundRequestId, decision, count: ids.length };
    },
    onSuccess: ({ fundRequestId, decision, count }) => {
      invalidate(queryClient, fundRequestId);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      const key =
        decision === "aprobado_gerente"
          ? "fundRequestExpense.messages.allApprovedSuccess"
          : decision === "observado"
            ? "fundRequestExpense.messages.allObservedSuccess"
            : "fundRequestExpense.messages.allRejectedSuccess";
      toast.success(i18n.t(key, { count }));
      // D-51: al aprobar o rechazar los gastos de una solicitud, felicitar si al gerente ya no
      // le queda nada por aprobar (boletas ni gastos). Observar los devuelve, no los resuelve.
      if (decision !== "observado" && count > 0) {
        void congratsWhenAllClear(queryClient, "approver");
      }
    },
    onError: createMutationErrorHandler("deciding fund request expenses"),
  });
}

export function useApproveFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes?: string }) => {
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update({
          status: "aprobado_gerente",
          manager_decided_at: new Date().toISOString(),
          manager_notes: notes?.trim() || null,
          rejection_reason: null,
        })
        .eq("fre_id", id)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected);
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.approvedSuccess"));
    },
    onError: createMutationErrorHandler("approving fund request expense"),
  });
}

export function useObserveFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes: string }) => {
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update({
          status: "observado",
          manager_decided_at: new Date().toISOString(),
          manager_notes: notes.trim(),
          rejection_reason: null,
        })
        .eq("fre_id", id)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected);
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.observedSuccess"));
    },
    onError: createMutationErrorHandler("observing fund request expense"),
  });
}

export function useRejectFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      const { data: affected, error } = await sb
        .from("fund_request_expenses")
        .update({
          status: "rechazado",
          manager_decided_at: new Date().toISOString(),
          rejection_reason: reason.trim(),
          manager_notes: null,
        })
        .eq("fre_id", id)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected);
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.rejectedSuccess"));
    },
    onError: createMutationErrorHandler("rejecting fund request expense"),
  });
}

// Contabilidad revisa la factura por RPC (fund_request_expense_review): con
// observación se valida igual con 13% de IVA, que calcula el servidor. El revisor
// sale de la sesión.
export function useReviewFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      hasObservation,
      observationNotes,
    }: {
      id: string;
      hasObservation: boolean;
      observationNotes?: string;
    }) => {
      const { error } = await sb.rpc("fund_request_expense_review", {
        p_fre_id: id,
        p_decision: hasObservation ? "incorrect" : "correct",
        p_notes: hasObservation ? observationNotes ?? null : null,
      });
      if (error) throw error;
      return { fre_id: id };
    },
    onSuccess: (_, { id }) => {
      invalidate(queryClient, undefined, id);
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      toast.success(i18n.t("fundRequestExpense.messages.reviewedSuccess"));
      // D-66: Contabilidad sin colas de Fondos pendientes -> felicitación (solo en el sistema).
      void congratsWhenAllClear(queryClient, "accounting");
    },
    onError: createMutationErrorHandler("reviewing fund request expense"),
  });
}

export function useDeleteFundRequestExpense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data: affected, error } = await sb.from("fund_request_expenses").delete().eq("fre_id", id)
        .select("fre_id");
      if (error) throw error;
      assertAffected(affected);
      return { fre_id: id };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["fund_request_expenses"] });
      queryClient.invalidateQueries({ queryKey: ["fund_request_expense_counts"] });
      queryClient.invalidateQueries({ queryKey: ["fund_request_events"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard", "personal"] });
      toast.success(i18n.t("messages.deleteSuccess", { entity: i18n.t("entities.expense") }));
    },
    onError: createMutationErrorHandler("deleting fund request expense"),
  });
}
