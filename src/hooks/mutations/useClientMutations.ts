import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { rpcUntyped } from "@/lib/rpcUntyped";
import { toast } from "sonner";
import { createMutationErrorHandler, handleError, ErrorCode } from "@/lib/error-handler";
import i18n from "@/i18n";
import {
  SCHEDULER_GAPS_KEY,
  SCHEDULER_L1_KEY,
  SCHEDULER_STAFF_LOAD_KEY,
  SCHEDULER_STAFF_TIMELINE_KEY,
} from "@/hooks/scheduler/keys";
import { clientDeletionCode } from "@/lib/clientDeletion";
import { clientRejectionCode } from "@/lib/clientRejection";
import { clientDuplicateError } from "@/lib/clientTaxId";

// NIT (salvo 99001) y razón social no se repiten: trg_clients_unique_identity responde con un código estable y el
// nombre del cliente que ya existe. Cualquier otro error, incluido un 23505 de otra tabla como client_contacts,
// va al manejador genérico.
//
// 1116-237: los rechazos del cliente relacionado (trg_clients_parent_graph) llegan con un código estable en el
// mensaje y tienen su propio texto; sin esto se verían como un error genérico de restricción.
const RELATION_ERROR_KEYS: Array<[string, string]> = [
  ["CLIENT_RELATION_SELF", "client.relation.errors.self"],
  ["CLIENT_RELATION_CYCLE", "client.relation.errors.cycle"],
  ["CLIENT_RELATION_INVALID", "client.relation.errors.invalid"],
  // Rechazo de clientes: la ficha del creador quedó vieja (otro rechazo, o ya lo activaron).
  ["CLIENT_REJECTION_CHANGED", "client.reject.errors.CLIENT_REJECTION_CHANGED"],
];

function handleClientError(error: Error, operation: string) {
  const duplicate = clientDuplicateError(error);
  if (duplicate) {
    toast.error(i18n.t(duplicate.messageKey, { name: duplicate.name }));
    return;
  }
  const message = error?.message ?? "";
  const relationKey = RELATION_ERROR_KEYS.find(([code]) => message.includes(code))?.[1];
  if (relationKey) {
    toast.error(i18n.t(relationKey));
    return;
  }
  createMutationErrorHandler(operation)(error);
}

export function useCreateClient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      // Cobranzas Fase 5: el alta ACEPTA el client_id que genera el formulario. Hacía falta
      // porque esta mutación no puede devolver la fila creada (ver el comentario de abajo
      // sobre el RETURNING) y los contactos, que se guardan aparte, necesitan ese id.
      client_id?: string;
      client_legal_name: string;
      tax_id: string;
      industry_id?: string | null;
      address?: string;
      is_active?: boolean;
    }) => {
      // Sin `.select()` a propósito: el RETURNING obliga a que la fila nueva pase
      // la política de LECTURA de clients, que para los roles con alcance
      // 'assigned_clients' exige is_assigned_to_client() — imposible de cumplir
      // para un cliente que acaba de nacer y todavía no tiene ningún encargo.
      // Con RETURNING, la creación fallaba para Socio, SQR, Director, Gerente y
      // los Gerentes Especialistas ITA/TAX. Nadie consume la fila devuelta:
      // ClientForm descarta el resultado y ClientNew navega a /clients.
      const { error } = await supabase.from("clients").insert(data);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      toast.success(i18n.t("messages.createSuccess", { entity: i18n.t("entities.client") }));
    },
    onError: (error) => handleClientError(error, "creating client"),
  });
}

export function useUpdateClient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      data,
    }: {
      id: string;
      data: Partial<{
        client_legal_name: string;
        tax_id: string;
        industry_id: string | null;
        address: string;
        is_active: boolean;
      }>;
    }) => {
      const { data: result, error } = await supabase
        .from("clients")
        .update(data)
        .eq("client_id", id)
        .select()
        .single();
      if (error) throw error;
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      toast.success(i18n.t("messages.updateSuccess", { entity: i18n.t("entities.client") }));
    },
    onError: (error) => handleClientError(error, "updating client"),
  });
}

// Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md): por la RPC delete_client, que valida la matriz
// (admin siempre; el creador solo su cliente Inactivo y sin encargos), borra en cascada los encargos en borrador,
// cancelados o rechazados sin historial (solo admin), registra la eliminación y limpia los avisos de activación.
// El DELETE directo sobre clients ya no borra nada (política USING (false)).
//
// Éxito solo si la RPC devuelve el mismo id: un null u otro id no cuenta. Sin reintento automático.
// Los rechazos con código (encargos, hijos, permiso...) no van a un toast: ClientDeleteButton los muestra dentro de la
// confirmación, que queda abierta. Cualquier otro error va al manejador genérico.
export function useDeleteClient() {
  const queryClient = useQueryClient();
  return useMutation({
    // expectedEngagementIds: los encargos que la confirmación mostró (todos los de la vista previa). Si en el servidor
    // ya no son esos, delete_client rechaza con CLIENT_DELETION_CHANGED y no borra nada.
    // reason: obligatorio cuando caen encargos en cascada; queda en el registro de eliminación de cada uno.
    mutationFn: async ({
      clientId,
      expectedEngagementIds,
      reason,
    }: {
      clientId: string;
      expectedEngagementIds: string[];
      reason?: string | null;
    }) => {
      const { data, error } = await rpcUntyped<string>("delete_client", {
        p_client_id: clientId,
        p_expected_engagement_ids: expectedEngagementIds,
        p_reason: reason ?? null,
      });
      if (error) throw error;
      if (data !== clientId) throw new Error("CLIENT_DELETE_UNCONFIRMED: la eliminación no se confirmó");
      return data;
    },
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      queryClient.invalidateQueries({ queryKey: ["clients_full"] });
      queryClient.invalidateQueries({ queryKey: ["client_deletion_preview"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      // Los encargos y OT que cayeron en cascada.
      queryClient.invalidateQueries({ queryKey: ["engagements"] });
      queryClient.invalidateQueries({ queryKey: ["work_orders"] });
      // Y con ellos, sus horas, cronómetro, matrices, asignaciones y vistas del Scheduler.
      for (const key of [
        "time-entries",
        "time_entries",
        "all_time_entries",
        "timesheet-period",
        "timesheet-week",
        "timer_entries",
        "timer_entries_unimported",
        "worksheets",
        "worksheet",
        "engagements-without-worksheet",
        "engagementAssignments",
        SCHEDULER_L1_KEY,
        SCHEDULER_STAFF_LOAD_KEY,
        SCHEDULER_STAFF_TIMELINE_KEY,
        SCHEDULER_GAPS_KEY,
      ]) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
      toast.success(i18n.t("messages.deleteSuccess", { entity: i18n.t("entities.client") }));
    },
    onError: (error: Error) => {
      if (clientDeletionCode(error?.message)) return;
      createMutationErrorHandler("deleting client")(error);
    },
  });
}

// 1028-211: activar o desactivar un cliente. Solo Cobranzas, el Gerente de Contabilidad y admin
// (client.activate); la RPC lo vuelve a exigir y limita a Cobranzas/Contabilidad a su sociedad. No
// pasa por client.update, que daría edición de toda la ficha.
export function useSetClientActive() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ clientId, active }: { clientId: string; active: boolean }) => {
      const { error } = await rpcUntyped("set_client_active", {
        p_client_id: clientId,
        p_active: active,
      });
      if (error) throw error;
    },
    onSuccess: (_d, v) => {
      // ['clients'] cubre la lista y el directorio (['clients', 'directory']); la ficha lee
      // ['clients_full'], que es otra clave: sin invalidarla, la ficha seguía mostrando el estado viejo.
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      queryClient.invalidateQueries({ queryKey: ["clients_full"] });
      toast.success(i18n.t(v.active ? "client.activatedSuccess" : "client.deactivatedSuccess"));
    },
    onError: createMutationErrorHandler("updating client status"),
  });
}

// ── Cobranzas Fase 5 (issue #352): contactos del cliente ─────────────────────────────────
// Reemplaza el juego completo de contactos. La RPC valida el mínimo —al menos un contacto
// activo de tipo `general` y uno de tipo `cobranza` (decisión Q52)— y decide quién puede
// escribirlos: quien mantiene al cliente (`client.update`), el gerente de un encargo suyo o un
// admin. Ese segundo caso es el que permite completarlos DESDE el plan de pagos, que es donde
// se descubre que falta el de finanzas (decisión Q21/Q22).
export function useSaveClientContacts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      clientId,
      contacts,
    }: {
      clientId: string;
      contacts: Array<{
        contact_id?: string;
        contact_type: "general" | "cobranza";
        full_name: string;
        email?: string;
        phone?: string;
        is_active?: boolean;
      }>;
      /** Presente cuando se guarda desde el plan: invalida también esa consulta. */
      woId?: string;
    }) => {
      const { error } = await rpcUntyped("save_client_contacts", {
        p_client_id: clientId,
        p_contacts: contacts,
      });
      if (error) throw error;
    },
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ["client_contacts", v.clientId] });
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      if (v.woId) queryClient.invalidateQueries({ queryKey: ["wo_client_contacts", v.woId] });
    },
    onError: createMutationErrorHandler("saving client contacts"),
  });
}

// La ficha y sus contactos en UNA llamada (save_client_with_contacts): si los contactos fallan,
// la ficha no queda grabada a medias. Reemplaza en ClientForm el par alta/edición + contactos.
export function useSaveClientWithContacts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      clientId,
      isNew,
      client,
      contacts,
    }: {
      clientId: string;
      isNew: boolean;
      client: {
        client_legal_name: string;
        tax_id: string;
        // 1028-211: ausente conserva el valor guardado; null lo limpia (save_client_with_contacts).
        industry_id?: string | null;
        address?: string;
        is_active?: boolean;
        // 1116-237: el cliente relacionado. Ausente conserva lo guardado; null lo quita. Viajan juntos.
        parent_client_id?: string | null;
        parent_relationship?: "proyecto_de" | "sucursal_de" | "administrado_por" | null;
        // Nombre corto (docs/plan-nombre-corto-cliente.md). Ausente conserva lo guardado; null o "" lo limpia.
        short_name?: string | null;
        // Rechazo de clientes: en el reenvío del creador, el rejected_at que muestra la ficha (dato de control).
        expected_rejected_at?: string;
      };
      /** Rechazo de clientes: es el reenvío del creador (otro mensaje de éxito y otras consultas que refrescar). */
      resubmit?: boolean;
      contacts: Array<{
        contact_id?: string;
        contact_type: "general" | "cobranza";
        full_name: string;
        email?: string;
        phone?: string;
        is_active?: boolean;
      }>;
    }) => {
      const { error } = await rpcUntyped("save_client_with_contacts", {
        p_client_id: clientId,
        p_is_new: isNew,
        p_client: client,
        p_contacts: contacts,
      });
      if (error) throw error;
    },
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      queryClient.invalidateQueries({ queryKey: ["client_contacts", v.clientId] });
      // 1116-237: la ficha lee ['clients_full'] (relación incluida); el plan de pagos y la cartera de Cobranzas
      // muestran los contactos, que pudieron cambiar o retirarse.
      queryClient.invalidateQueries({ queryKey: ["clients_full"] });
      queryClient.invalidateQueries({ queryKey: ["wo_client_contacts"] });
      queryClient.invalidateQueries({ queryKey: ["collections"] });
      if (v.resubmit) {
        queryClient.invalidateQueries({ queryKey: ["notifications"] });
        queryClient.invalidateQueries({ queryKey: ["client_deletion_preview"] });
        toast.success(i18n.t("client.reject.resubmitSuccess"));
        return;
      }
      toast.success(
        i18n.t(v.isNew ? "messages.createSuccess" : "messages.updateSuccess", { entity: i18n.t("entities.client") }),
      );
    },
    onError: (error, v) => {
      // Rechazo de clientes: la ficha del creador quedó vieja; se refresca para que muestre el estado real.
      if (error?.message?.includes("CLIENT_REJECTION_CHANGED")) {
        queryClient.invalidateQueries({ queryKey: ["clients_full"] });
      }
      handleClientError(error, v.isNew ? "creating client" : "updating client");
    },
  });
}

// Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §9.4): quien activa rechaza un cliente Pendiente con
// motivo. La RPC valida permiso, sociedad y estado; un rechazo con código lo muestra el diálogo, sin toast.
export function useRejectClient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ clientId, reason }: { clientId: string; reason: string }) => {
      const { error } = await rpcUntyped("reject_client", { p_client_id: clientId, p_reason: reason });
      if (error) throw error;
    },
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      queryClient.invalidateQueries({ queryKey: ["clients_full"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["client_deletion_preview"] });
      toast.success(i18n.t("client.reject.success"));
    },
    onError: (error: Error) => {
      if (clientRejectionCode(error?.message)) return;
      createMutationErrorHandler("rejecting client")(error);
    },
  });
}
