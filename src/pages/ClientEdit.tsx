import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Ban, History, UserPlus } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { ClientForm } from "@/components/forms/ClientForm";
import { ClientEngagementsTable } from "@/components/clients/ClientEngagementsTable";
import { ClientActivationButton } from "@/components/clients/ClientActivationButton";
import { ClientDeleteButton } from "@/components/clients/ClientDeleteButton";
import { ClientRejectionButton } from "@/components/clients/ClientRejectionButton";
import { Badge } from "@/components/ui/badge";
import {
  CLIENT_STATUS_BADGE,
  canResubmitClient,
  clientActivationInfo,
  clientCreationInfo,
  clientRejectionInfo,
  clientStatus,
} from "@/lib/clientActivation";
import { useClientsFull } from "@/hooks/useEmsData";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageLeaveLock } from "@/hooks/usePageLeaveLock";
import { LeavePageDialog } from "@/components/ui/leave-page-dialog";
import { LoadingButton } from "@/components/ui/loading-button";
import { useAuthorization } from "@/hooks/useAuthorization";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";

// 1116-237: el <form> de la ficha se envía desde los botones de la cabecera.
const CLIENT_FORM_ID = "client-edit-form";

const ClientEdit = () => {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: clients, isLoading, isError, refetch } = useClientsFull();
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  // Eliminar clientes: mientras se elimina no se guarda, ni se activa, ni se cancela.
  const [deleting, setDeleting] = useState(false);
  const { can } = useAuthorization();
  const { staffRecord } = useCurrentStaff();
  const { blocker, allowNextNavigation } = usePageLeaveLock({ locked: true, isDirty });

  const client = clients?.find((c) => c.client_id === id);
  // Mismo criterio que ClientForm: sin client.update la ficha es de solo lectura y no hay Guardar, salvo el creador de
  // un cliente Rechazado, que lo corrige y lo reenvía (docs/plan-rechazo-cliente-consolidado.md §9.3).
  const resubmit = client ? canResubmitClient(client, can("client.update"), staffRecord?.staff_id) : false;
  const canSave = can("client.update") || resubmit;
  // 1028-211: quién activó o desactivó el cliente por última vez, y cuándo.
  const activationInfo = client ? clientActivationInfo(client) : null;
  // Eliminar clientes: quién creó el cliente y cuándo.
  const creationInfo = client ? clientCreationInfo(client) : null;
  // Rechazo de clientes: cuatro estados (Activo, Pendiente, Rechazado, Inactivo) y, si está Rechazado, el motivo.
  const status = client ? clientStatus(client) : "pending";
  const statusBadge = { label: t(CLIENT_STATUS_BADGE[status].labelKey), className: CLIENT_STATUS_BADGE[status].className };
  const rejectionInfo = client ? clientRejectionInfo(client) : null;

  const handleCancel = () => {
    allowNextNavigation();
    navigate("/clients");
  };

  const handleSaveSuccess = () => {
    allowNextNavigation();
    navigate("/clients");
  };

  // Eliminar clientes: solo después de que el servidor confirmó. El bloqueo de salida (locked: true) se libera aquí,
  // no antes de llamar a la RPC ni si falla: la ficha borrada no debe pedir confirmación para salir.
  const handleDeleteSuccess = () => {
    allowNextNavigation();
    navigate("/clients");
  };

  if (isLoading) {
    return (
      <AppLayout title={t("nav.clients")} focusMode>
        <div className="space-y-6">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-96 w-full" />
        </div>
      </AppLayout>
    );
  }

  // `useClientsFull()` hace `throw error` cuando falla la consulta, y react-query deja
  // entonces `data` en `undefined` con `isLoading` ya en false — exactamente la misma forma
  // que un id inexistente. Sin esta rama, una red caida se le reportaba al usuario como
  // "este cliente no está disponible para usted", que es una respuesta falsa: el cliente
  // existe y lo que corresponde es reintentar, no mandarlo al listado.
  //
  // Va ANTES del chequeo de `client` a proposito: los dos miran el mismo `undefined` y solo
  // `isError` sabe distinguir por que. Misma rama, y por la misma razon, que EngagementEdit.tsx
  // tiene desde REVIEW 0828-185 (iteracion 2, #2).
  if (isError) {
    return (
      <AppLayout title={t("nav.clients")} focusMode>
        <div className="space-y-2">
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{t("client.loadError")}</AlertDescription>
          </Alert>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => refetch()}>
              {t("client.retry")}
            </Button>
            <Button variant="cancel" onClick={() => navigate("/clients")}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      </AppLayout>
    );
  }

  // Un id que no está en la lista deja `client` en `undefined`, y ClientForm lee
  // `isEdit = !!client`: sin esta rama la pantalla se volvía un formulario de ALTA silencioso
  // sobre una URL /clients/:id. Peor que confuso, era un agujero de permisos: `canSave` es
  // `!isEdit || can("client.update")`, o sea `true` cuando no hay cliente, y el submit caia en
  // `createMutation` — creando un cliente desde una ruta que solo exige `client.read`,
  // salteando el `client.create` que si gatea /clients/new.
  //
  // Se llega acá tecleando cualquier uuid, y también desde un aviso de `client.updated` /
  // `client.deactivated`: `notif_client_assigned()` incluye a los dos especialistas y
  // `is_assigned_to_client()` (la policy "clients read") no los miraba. Esa mitad se arregla
  // aparte; esta rama es la red que faltaba de todos modos.
  //
  // Misma rama que EngagementEdit.tsx ya tiene desde el BUG 0828-185, por el mismo motivo.
  if (!client) {
    return (
      <AppLayout title={t("nav.clients")} focusMode>
        <div className="space-y-2">
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{t("client.unavailable")}</AlertDescription>
          </Alert>
          <Button variant="cancel" onClick={() => navigate("/clients")}>
            {t("common.cancel")}
          </Button>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout title={t("nav.clients")} focusMode>
      {/* 1116-237 (feedback de UI): las acciones de la página van juntas en la cabecera (Desactivar, Cancelar,
          Guardar) en vez de repartidas entre la cabecera y el medio de la página; cada bloque es una tarjeta propia
          con aire entre ellas, y la tabla de encargos toma la altura de su contenido. */}
      <div className="space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold">{t("client.editClient")}</h1>
              {/* 1028-211: el estado siempre a la vista. Pendiente = nunca se activó (no admite encargos);
                  Inactivo = se desactivó después de haber estado activo; Rechazado = quien revisa no lo activó. */}
              <Badge variant="outline" className={statusBadge.className}>
                {statusBadge.label}
              </Badge>
            </div>
            {creationInfo && (
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <UserPlus className="h-3 w-3 shrink-0" aria-hidden="true" />
                {t(creationInfo.key, creationInfo.params)}
              </p>
            )}
            {activationInfo && (
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <History className="h-3 w-3 shrink-0" aria-hidden="true" />
                {t(activationInfo.key, activationInfo.params)}
              </p>
            )}
          </div>
          {/* Dos grupos: las acciones sobre el registro (Eliminar, Activar/Desactivar) y las del formulario
              (Cancelar/Guardar), separados por una línea vertical para que no se lean como un mismo bloque. */}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:gap-3">
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <ClientDeleteButton
                client={client}
                isDirty={isDirty}
                disabled={saving}
                onDeletingChange={setDeleting}
                onDeleted={handleDeleteSuccess}
              />
              <ClientRejectionButton
                clientId={client.client_id}
                clientName={client.client_legal_name}
                status={status}
                isDirty={isDirty}
                disabled={deleting || saving}
              />
              <ClientActivationButton clientId={client.client_id} isActive={!!client.is_active} disabled={deleting} />
            </div>
            <span aria-hidden="true" className="hidden h-6 w-px bg-border sm:block" />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <Button
              type="button"
              variant="cancel"
              size="sm"
              className="min-h-[44px] sm:min-h-0"
              onClick={handleCancel}
              disabled={deleting}
            >
              {t("common.cancel")}
            </Button>
            {canSave && (
              <LoadingButton
                type="submit"
                form={CLIENT_FORM_ID}
                size="sm"
                className="min-h-[44px] sm:min-h-0"
                loading={saving}
                disabled={deleting}
              >
                {resubmit ? t("client.reject.saveAndResubmit") : t("common.saveChanges")}
              </LoadingButton>
            )}
            </div>
          </div>
        </div>

        {rejectionInfo && (
          <Alert variant="destructive">
            <Ban className="h-4 w-4" />
            <AlertDescription className="space-y-1">
              <p className="font-medium">{t(rejectionInfo.key, rejectionInfo.params)}</p>
              <p className="whitespace-pre-line break-words">{rejectionInfo.reason}</p>
              {resubmit && <p className="text-xs">{t("client.reject.resubmitHint")}</p>}
            </AlertDescription>
          </Alert>
        )}

        <ClientForm
          client={client}
          resubmit={resubmit}
          compact
          formId={CLIENT_FORM_ID}
          onSavingChange={setSaving}
          onDirtyChange={setIsDirty}
          onCancel={handleCancel}
          onSaveSuccess={handleSaveSuccess}
        />

        <section className="rounded-lg border border-border bg-card p-4">
          {id && <ClientEngagementsTable clientId={id} clientActive={!!client.is_active} />}
        </section>
      </div>
      <LeavePageDialog blocker={blocker} isDirty={isDirty} />
    </AppLayout>
  );
};

export default ClientEdit;
