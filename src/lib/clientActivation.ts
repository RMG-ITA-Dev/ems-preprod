// 1028-211: el texto de trazabilidad de la ficha del cliente ("Activado por Ana Pérez el 06/11/2026").
// Sin React ni Supabase: recibe la fila y devuelve la clave i18n y sus parámetros.

import { format, parseISO } from "date-fns";

type Person = { first_name: string; last_name: string } | null | undefined;

export interface ClientActivationFields {
  is_active: boolean | null;
  activated_at?: string | null;
  deactivated_at?: string | null;
  activated_by?: Person;
  deactivated_by?: Person;
}

export interface ClientCreationFields {
  created_at?: string | null;
  created_by?: Person;
}

export interface CreationInfo {
  key: "client.createdBy" | "client.createdOn";
  params: { name?: string; date: string };
}

export interface RejectionInfo {
  key: "client.reject.rejectedBy" | "client.reject.rejectedOn";
  params: { name?: string; date: string };
  reason: string;
}

/** Estado del cliente (docs/plan-rechazo-cliente-consolidado.md §3.1). */
export type ClientStatus = "active" | "pending" | "rejected" | "inactive";

export interface ClientStatusFields {
  is_active: boolean | null;
  deactivated_at?: string | null;
  rejected_at?: string | null;
}

export interface ClientRejectionFields extends ClientStatusFields {
  rejection_reason?: string | null;
  rejected_by?: Person;
  created_by_staff_id?: string | null;
}

export interface ActivationInfo {
  key: "client.activatedBy" | "client.activatedOn" | "client.deactivatedBy" | "client.deactivatedOn";
  params: { name?: string; date: string };
}

const fullName = (person: Person): string | null => {
  const name = person ? `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() : "";
  return name || null;
};

/**
 * Lo que corresponde al estado ACTUAL: un cliente activo muestra su última activación y uno inactivo su
 * última desactivación. Sin fecha registrada (clientes anteriores a 1028-211, o un alta pendiente que
 * nunca se activó) devuelve null. Sin nombre (lo hizo el sistema, p. ej. la carga ETL) solo da la fecha.
 */
export function clientActivationInfo(client: ClientActivationFields): ActivationInfo | null {
  const active = client.is_active === true;
  const at = active ? client.activated_at : client.deactivated_at;
  if (!at) return null;
  const date = format(parseISO(at), "dd/MM/yyyy");
  const name = fullName(active ? client.activated_by : client.deactivated_by);
  if (active) return name ? { key: "client.activatedBy", params: { name, date } } : { key: "client.activatedOn", params: { date } };
  return name ? { key: "client.deactivatedBy", params: { name, date } } : { key: "client.deactivatedOn", params: { date } };
}

/**
 * Eliminar clientes: "Creado por Ana Pérez el 06/11/2026". Sin fecha no se muestra nada; sin nombre (carga ETL, o un
 * staff que la RLS no deja ver) solo la fecha. Un nombre ausente no quiere decir que la persona fue dada de baja.
 */
export function clientCreationInfo(client: ClientCreationFields): CreationInfo | null {
  if (!client.created_at) return null;
  const date = format(parseISO(client.created_at), "dd/MM/yyyy");
  const name = fullName(client.created_by);
  return name ? { key: "client.createdBy", params: { name, date } } : { key: "client.createdOn", params: { date } };
}

/**
 * Rechazo de clientes: Activo, Rechazado (inactivo con rechazo vigente), Inactivo (desactivado por un admin) o Pendiente
 * (nunca se activó). Un is_active NULL heredado se lee como no activo; las acciones las vuelve a decidir el servidor.
 */
export function clientStatus(client: ClientStatusFields): ClientStatus {
  if (client.is_active === true) return "active";
  if (client.is_active === false && client.rejected_at) return "rejected";
  if (client.deactivated_at) return "inactive";
  return "pending";
}

/** Clave i18n y estilo del badge de cada estado (lista y ficha). */
export const CLIENT_STATUS_BADGE: Record<ClientStatus, { labelKey: string; className: string }> = {
  active: { labelKey: "status.active", className: "bg-success/10 text-success border-success/20" },
  pending: { labelKey: "client.pendingActivation", className: "bg-warning/10 text-warning border-warning/20" },
  rejected: { labelKey: "client.reject.status", className: "bg-destructive/10 text-destructive border-destructive/20" },
  inactive: { labelKey: "status.inactive", className: "bg-muted text-muted-foreground" },
};

/** Motivo, quién y cuándo del rechazo vigente; null si el cliente no está Rechazado. Sin autor, solo la fecha. */
export function clientRejectionInfo(client: ClientRejectionFields): RejectionInfo | null {
  if (clientStatus(client) !== "rejected" || !client.rejected_at) return null;
  const date = format(parseISO(client.rejected_at), "dd/MM/yyyy");
  const name = fullName(client.rejected_by);
  const reason = client.rejection_reason ?? "";
  return name
    ? { key: "client.reject.rejectedBy", params: { name, date }, reason }
    : { key: "client.reject.rejectedOn", params: { date }, reason };
}

/**
 * ¿El usuario corrige y reenvía este cliente? Solo el creador (por staff_id, nunca el id de Auth), sin client.update
 * (admin edita sin reenviar) y con el cliente Rechazado. El servidor lo vuelve a exigir.
 */
export function canResubmitClient(
  client: ClientRejectionFields,
  canUpdate: boolean,
  myStaffId: string | null | undefined,
): boolean {
  return (
    !canUpdate &&
    !!myStaffId &&
    client.created_by_staff_id === myStaffId &&
    client.is_active === false &&
    !!client.rejected_at
  );
}
