import { supabase } from "@/integrations/supabase/client";
import { edgeRegionOption } from "@/lib/edgeRegion";

export interface RoleAssignmentResult {
  role: string;
  isFirstUser: boolean;
}

/**
 * Red de seguridad: le pide a la edge function `assign-user-role` que cree el rol de una cuenta
 * que no tiene fila en `user_roles` (primer usuario = admin, el resto = staff/assistant).
 *
 * Ya NO va en el camino del login. El trigger `on_auth_user_created` (`handle_new_user`) asigna el
 * rol cuando se crea la cuenta, así que en la práctica toda cuenta nace con rol; medido el
 * 18/11/2026: 0 cuentas sin rol en Test (168) y en producción (18). Esta llamada solo se hace si
 * `useUserRole` encuentra la fila vacía, en vez de costarle ≈ 0,9–1,5 s a todos los logins.
 * Los errores se tragan (devuelve `null`): sin rol la app cae a `staff`, como siempre.
 */
export async function assignUserRole(accessToken: string): Promise<RoleAssignmentResult | null> {
  try {
    const { data, error } = await supabase.functions.invoke("assign-user-role", {
      headers: { Authorization: `Bearer ${accessToken}` },
      ...edgeRegionOption(),
    });

    if (error) {
      console.error("Failed to assign role:", error);
      return null;
    }

    return data as RoleAssignmentResult;
  } catch (err) {
    console.error("Error calling assign-user-role:", err);
    return null;
  }
}
