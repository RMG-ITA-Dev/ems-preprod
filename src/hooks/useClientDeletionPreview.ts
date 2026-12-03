import { useQuery } from "@tanstack/react-query";
import { rpcUntyped } from "@/lib/rpcUntyped";
import type { ClientDeletionPreview } from "@/lib/clientDeletion";

// Eliminar clientes (plan §4.3): lo que la ficha necesita antes de ofrecer Eliminar. Si se puede, qué lo impide y, para
// el admin, qué encargos caerían con el cliente. Es informativo: delete_client vuelve a validar todo.
// `enabled` lo decide quien llama (canOfferClientDeletion): sin permiso no se consulta.
export function useClientDeletionPreview(clientId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["client_deletion_preview", clientId],
    queryFn: async () => {
      const { data, error } = await rpcUntyped<ClientDeletionPreview>("client_deletion_preview", {
        p_client_id: clientId,
      });
      if (error) throw error;
      if (!data || typeof data.can_delete !== "boolean") {
        throw new Error("CLIENT_DELETION_PREVIEW_INVALID: respuesta inesperada");
      }
      return { ...data, engagements: data.engagements ?? [] };
    },
    enabled: enabled && !!clientId,
    retry: false,
  });
}
