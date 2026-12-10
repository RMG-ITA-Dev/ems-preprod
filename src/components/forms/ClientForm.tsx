import { useEffect, useMemo, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { LoadingButton } from "@/components/ui/loading-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ClientFull, useIndustries } from "@/hooks/useEmsData";
import { useSaveClientWithContacts } from "@/hooks/mutations";
import { useAuthorization } from "@/hooks/useAuthorization";
import { toast } from "sonner";
import { Info } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useClientContacts, type ClientContact } from "@/hooks/useClientContacts";
import { CLIENT_SHORT_NAME_MAX_LENGTH } from "@/lib/engagementName";
import { ClientContactsSection } from "@/components/clients/ClientContactsSection";
import { ClientRelationshipSection } from "@/components/clients/ClientRelationshipSection";
// 1116-237: el esquema del teléfono vive ahora en clientContacts.ts (buildPhoneSchema, lo usa el diálogo de contacto).
import { isUsableContact, PARENT_RELATIONSHIPS, type ContactDraft } from "@/components/clients/clientContacts";

// Los mensajes de los contactos pasan por i18n: eran texto fijo en español (y el de formato de
// correo en inglés), así que según qué fallara el formulario mezclaba idiomas. `t` por defecto
// devuelve la clave, que es lo que ven los tests del schema.
type Translate = (key: string, options?: Record<string, unknown>) => string;

// 1116-237: un contacto del borrador. El correo y el teléfono pueden venir vacíos de ETL; el diálogo exige
// correo en lo que se agrega o edita, y el mínimo de abajo lo exige en uno de cada tipo.
const contactItemSchema = z.object({
  contact_id: z.string().optional(),
  contact_type: z.enum(["general", "cobranza"]),
  full_name: z.string(),
  email: z.string(),
  phone: z.string(),
  created_at: z.string().optional(),
});

export const buildFormSchema = (t: Translate = (k) => k) => z.object({
  client_legal_name: z.string().min(1, "Client name is required"),
  // Nombre corto (docs/plan-nombre-corto-cliente.md): opcional, solo para armar el nombre del encargo.
  short_name: z
    .string()
    .max(CLIENT_SHORT_NAME_MAX_LENGTH, t("validation.clientShortNameMax", { max: CLIENT_SHORT_NAME_MAX_LENGTH }))
    .optional(),
  tax_id: z
    .string()
    .min(1, "NIT is required")
    .max(15, t("validation.taxIdMax15"))
    .regex(/^\d+$/, "NIT must contain only digits (0–9)"),
  industry_id: z.string().optional(),
  // Cobranzas Fase 5 (issue #352, decisiones Q20/Q52) + 1116-237: varios contactos por tipo, en una lista.
  // Lo obligatorio es el conjunto: al menos uno general y uno de cobranza (finanzas), con nombre y correo
  // (decisión del operador 2026-10-20: el cobro se reclama por correo). Es la misma regla de la RPC.
  contacts: z.array(contactItemSchema),
  // 1116-237: cliente relacionado. "" = sin relación; los dos van juntos.
  parent_client_id: z.string(),
  parent_relationship: z.union([z.enum(PARENT_RELATIONSHIPS), z.literal("")]),
  address: z.string().optional(),
  is_active: z.boolean(),
}).superRefine((data, ctx) => {
  const usable = (type: ContactDraft["contact_type"]) =>
    // El cast: sin strictNullChecks, z.infer deja opcionales las claves del objeto.
    (data.contacts as ContactDraft[]).some((c) => c.contact_type === type && isUsableContact(c));
  if (!usable("general")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contacts"], message: t("validation.contactGeneralRequired") });
  } else if (!usable("cobranza")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contacts"], message: t("validation.contactCobranzaRequired") });
  }
  if (!data.parent_client_id !== !data.parent_relationship) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["parent_relationship"], message: t("client.relation.pairRequired") });
  }
});

const toDraft = (c: ClientContact): ContactDraft => ({
  contact_id: c.contact_id,
  contact_type: c.contact_type,
  full_name: c.full_name,
  email: c.email ?? "",
  phone: c.phone ?? "",
  ...(c.created_at ? { created_at: c.created_at } : {}),
});

export const formSchema = buildFormSchema();

type FormData = z.infer<typeof formSchema>;

// 1028-211: valor de la opción "sin industria". Radix Select no admite un <SelectItem value="">,
// así que la opción usa este centinela y el cambio lo traduce a "" (el vacío del formulario).
// El centinela nunca llega al payload.
const NO_INDUSTRY = "__none__";

interface ClientFormProps {
  client?: ClientFull | null;
  compact?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onCancel?: () => void;
  onSaveSuccess?: () => void;
  /**
   * 1116-237 (feedback de UI): id del <form> para que la página ponga Cancelar/Guardar en su cabecera, junto a
   * Desactivar, con `<button form={formId}>`. Con él, el layout compacto no dibuja sus propios botones.
   */
  formId?: string;
  /** Avisa si se está guardando, para el spinner del botón Guardar de la cabecera. */
  onSavingChange?: (saving: boolean) => void;
  /**
   * Rechazo de clientes: el creador corrige su cliente Rechazado (canResubmitClient, que decide la página). La ficha
   * se vuelve editable sin client.update y guardar lo reenvía a revisión.
   */
  resubmit?: boolean;
}

export function ClientForm({
  client,
  compact = false,
  onDirtyChange,
  onCancel,
  onSaveSuccess,
  formId,
  onSavingChange,
  resubmit = false,
}: ClientFormProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { can } = useAuthorization();
  const isEdit = !!client;
  // Al editar, el guardado exige client.update (o ser el creador de un cliente Rechazado, que lo reenvía); al crear,
  // la ruta ya gatea client.create.
  const canSave = !isEdit || can("client.update") || resubmit;
  // 1028-211: solo Cobranzas, el Gerente de Contabilidad y admin activan clientes. Sin el permiso el
  // alta nace inactiva (el backend lo fuerza igual: trg_clients_enforce_activation) y el switch queda
  // deshabilitado, con el aviso de que el cliente quedará pendiente.
  const canActivate = can("client.activate");
  // 1028-211: sin client.update (solo lo tiene admin) la ficha es de solo lectura. Antes los campos se
  // veían editables aunque no hubiera botón Guardar; Cobranzas y el Gerente de Contabilidad la abren
  // para activar el cliente, y eso lo hacen con el botón de la cabecera (ClientActivationButton).
  const readOnly = isEdit && !canSave;
  const { data: industries } = useIndustries();
  // 1028-211: para asignar se ofrecen solo las industrias activas, más la que el cliente ya tiene
  // guardada aunque esté inactiva (si no, Radix no tendría <SelectItem> para el valor hidratado y
  // lo mostraría vacío). Se compara contra el valor GUARDADO, no el del formulario: elegir otra
  // no hace desaparecer la actual del menú hasta guardar. El catálogo completo lo siguen usando
  // los listados y filtros (Clients.tsx), que pueden mostrar inactivas para consultar historia.
  const selectableIndustries = useMemo(
    () =>
      (industries ?? []).filter(
        (industry) => industry.status === "active" || industry.industry_id === client?.industry_id,
      ),
    [industries, client?.industry_id],
  );
  const handleIndustryChange = (onChange: (value: string) => void) => (value: string) => {
    if (value === NO_INDUSTRY) onChange("");
    // Mismo blindaje que EngagementForm contra el onValueChange("") espurio de Radix, que llega
    // cuando todavía no hay un <SelectItem> que empareje el valor (catálogo que llega tarde).
    else if (value !== "") onChange(value);
  };
  const industryItems = (
    <>
      <SelectItem value={NO_INDUSTRY}>{t("common.none")}</SelectItem>
      {selectableIndustries.map((ind) => (
        <SelectItem key={ind.industry_id} value={ind.industry_id}>
          {ind.industry_name}
          {ind.status !== "active" && ` (${t("status.inactive")})`}
        </SelectItem>
      ))}
    </>
  );
  // Cobranzas Fase 5: los contactos ya no son columnas de la ficha; se leen y se guardan
  // aparte, y la RPC valida que haya al menos uno de cada tipo.
  // La ficha y los contactos se guardan JUNTOS, en una transacción: si los contactos fallan,
  // no queda una ficha a medias (ver save_client_with_contacts).
  const saveClient = useSaveClientWithContacts();
  // 1116-237: quien edita la ficha (admin) trae también los retirados, para verlos y reactivarlos.
  const { data: clientContacts, isFetched: contactsFetched } = useClientContacts(client?.client_id, {
    includeInactive: isEdit && canSave,
  });
  // Los retirados no son parte del formulario: no viajan al guardar (la RPC los deja inactivos por no venir).
  // Reactivar uno lo devuelve a `contacts`, con su contact_id.
  const [retiredContacts, setRetiredContacts] = useState<ContactDraft[]>([]);
  const schema = useMemo(() => buildFormSchema(t), [t]);
  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      client_legal_name: "",
      short_name: "",
      tax_id: "",
      industry_id: "",
      contacts: [],
      parent_client_id: "",
      parent_relationship: "",
      address: "",
      is_active: canActivate,
    },
  });
  // keyName propio: el `id` por defecto de useFieldArray pisaría cualquier campo `id` del ítem; con
  // `_key` el contact_id viaja intacto.
  const contactsArray = useFieldArray({ control: form.control, name: "contacts", keyName: "_key" });
  const watchedContacts = form.watch("contacts") as ContactDraft[];
  const watchedParentId = form.watch("parent_client_id");
  const watchedRelationship = form.watch("parent_relationship");

  // Se carga la ficha cuando llegaron el cliente Y sus contactos. Los contactos vienen en otra
  // consulta que casi siempre llega después: antes el formulario se reseteaba dos veces, y si en
  // el medio se empezaba a escribir, el segundo reset borraba lo tecleado. Hasta esa primera
  // carga los campos quedan deshabilitados (`loaded`), así que no hay nada que perder; después,
  // una consulta repetida en segundo plano no pisa un formulario con cambios.
  const [loaded, setLoaded] = useState(!client);
  // Rechazo de clientes: el rechazo con el que se cargó el borrador. Se fija junto con los valores del formulario y no
  // se toma del `client` vigente: si el borrador tiene cambios y llega un rechazo nuevo, mandar el nuevo con el
  // borrador viejo pasaría el control de concurrencia y borraría ese rechazo.
  const [hydratedRejectedAt, setHydratedRejectedAt] = useState<string | null>(null);
  useEffect(() => {
    if (client && contactsFetched && (!loaded || !form.formState.isDirty)) {
      setHydratedRejectedAt(client.rejected_at ?? null);
      form.reset({
        client_legal_name: client.client_legal_name,
        short_name: client.short_name ?? "",
        tax_id: client.tax_id,
        industry_id: client.industry_id || "",
        // 1116-237: TODOS los contactos activos entran a la lista (antes solo el primero de cada tipo).
        contacts: (clientContacts ?? []).filter((c) => c.is_active).map(toDraft),
        parent_client_id: client.parent_client_id ?? "",
        parent_relationship: client.parent_relationship ?? "",
        address: client.address || "",
        is_active: client.is_active,
      });
      setRetiredContacts((clientContacts ?? []).filter((c) => !c.is_active).map(toDraft));
      setLoaded(true);
    }
  }, [client, form, contactsFetched, loaded, clientContacts]);

  useEffect(() => {
    onSavingChange?.(saveClient.isPending);
  }, [saveClient.isPending, onSavingChange]);

  // Report dirty state to parent
  const { isDirty } = form.formState;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const onSubmit = async (data: FormData) => {
    // 1028-211: NIT y razón social pueden repetirse (ETL 02: proyectos, sucursales y fideicomisos
    // comparten NIT), así que ya no hay consultas previas de duplicados.
    const trimmedName = data.client_legal_name.trim();

    // El alta no puede devolver la fila creada: el RETURNING la haría pasar por la policy de
    // LECTURA de clients, que varios roles no pasan (ver useCreateClient). Así que el id se
    // genera acá y los contactos se guardan contra ese mismo id.
    const isNew = !(isEdit && client);

    // 1028-211: industry_id es nullable. En la RPC, una clave AUSENTE conserva el valor y `null`
    // lo limpia. El alta manda siempre la clave (id o null); la edición la manda solo si cambió
    // respecto de lo guardado. Se compara el valor y no `dirtyFields`: el proxy de RHF solo
    // calcula `dirtyFields` si se leyó en el render (mismo criterio que 0923-198).
    const nextIndustryId = data.industry_id || null;
    const industryChanged = isNew || nextIndustryId !== (client?.industry_id ?? null);
    const nextParentId = data.parent_client_id || null;
    const nextRelationship = data.parent_relationship || null;
    const relationChanged = isNew
      ? nextParentId !== null
      : nextParentId !== (client?.parent_client_id ?? null) || nextRelationship !== (client?.parent_relationship ?? null);

    const payload = {
      client_legal_name: trimmedName,
      // Nombre corto: siempre se manda; vacío o en blanco lo limpia (null) y el encargo usa la razón social.
      short_name: data.short_name?.trim() || null,
      tax_id: data.tax_id,
      ...(industryChanged ? { industry_id: nextIndustryId } : {}),
      address: data.address || undefined,
      // 1028-211: el estado solo se elige en el alta. En la ficha lo cambia el botón Activar/Desactivar
      // (set_client_active) y el formulario no se recarga mientras tiene cambios: si mandara is_active,
      // un guardado posterior revertiría en silencio esa activación. Clave ausente = la RPC conserva.
      ...(isNew ? { is_active: data.is_active } : {}),
      // 1116-237: el cliente relacionado, con la misma regla que industry_id. Se manda el par solo si cambió:
      // una clave ausente conserva lo guardado (p. ej. lo que cargó ETL) y null lo quita.
      ...(relationChanged ? { parent_client_id: nextParentId, parent_relationship: nextRelationship } : {}),
      // Rechazo de clientes: el rechazo con el que se cargó el borrador (no el `client` vigente). Si cambió en el
      // servidor (otro rechazo, o ya lo activaron), la RPC responde CLIENT_REJECTION_CHANGED y no guarda nada.
      ...(resubmit && hydratedRejectedAt ? { expected_rejected_at: hydratedRejectedAt } : {}),
    };

    // La lista COMPLETA de contactos activos del borrador. La RPC desactiva todo contacto activo que no venga
    // (así se retira uno) y reactiva el inactivo que vuelve con su contact_id. Sin paginación ni filtros en la
    // lista, nada visible puede quedar fuera de este payload.
    const contactsPayload = data.contacts.map((c) => ({
      ...(c.contact_id ? { contact_id: c.contact_id } : {}),
      contact_type: c.contact_type,
      full_name: c.full_name,
      email: c.email,
      phone: c.phone,
    }));

    try {
      await saveClient.mutateAsync({
        clientId: isNew ? crypto.randomUUID() : client!.client_id,
        isNew,
        client: payload,
        contacts: contactsPayload,
        resubmit: !isNew && resubmit,
      });
    } catch {
      return; // el toast lo pone la mutación; la ficha no quedó grabada a medias
    }
    if (onSaveSuccess) {
      onSaveSuccess();
    } else {
      navigate("/clients");
    }
  };

  // 1116-237: las dos secciones nuevas, iguales en el layout de edición y en el de alta. Todo cambio pasa por
  // el formulario (shouldDirty), así el aviso de salir con cambios cubre también contactos y relación.
  const contactsError = (form.formState.errors.contacts as { message?: string } | undefined)?.message
    ?? form.formState.errors.contacts?.root?.message;
  const relationSection = (
    <ClientRelationshipSection
      clientId={client?.client_id}
      clientName={(form.watch("client_legal_name") ?? "").trim() || client?.client_legal_name}
      parentClientId={watchedParentId}
      relationship={watchedRelationship}
      readOnly={readOnly}
      error={form.formState.errors.parent_relationship?.message}
      onParentChange={(id) => form.setValue("parent_client_id", id, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
      onRelationshipChange={(r) => form.setValue("parent_relationship", r, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
      onClear={() => {
        form.setValue("parent_client_id", "", { shouldDirty: true });
        form.setValue("parent_relationship", "", { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
      }}
    />
  );
  const revalidateContacts = () => {
    if (form.formState.isSubmitted) void form.trigger("contacts");
  };
  const contactsSection = (
    <ClientContactsSection
      contacts={watchedContacts}
      retired={retiredContacts}
      readOnly={readOnly}
      showRetired={canSave}
      error={contactsError}
      onAdd={(c) => {
        contactsArray.append({ ...c });
        revalidateContacts();
      }}
      onUpdate={(index, c) => {
        contactsArray.update(index, { ...watchedContacts[index], ...c });
        revalidateContacts();
      }}
      onRetire={(index) => {
        const retired = watchedContacts[index];
        contactsArray.remove(index);
        // Uno que nunca se guardó no tiene nada que reactivar: solo desaparece.
        if (retired.contact_id) setRetiredContacts((prev) => [...prev, retired]);
        revalidateContacts();
      }}
      onReactivate={(retiredIndex) => {
        const back = retiredContacts[retiredIndex];
        setRetiredContacts((prev) => prev.filter((_, i) => i !== retiredIndex));
        contactsArray.append({ ...back });
        revalidateContacts();
      }}
    />
  );

  // Compact layout for edit page with engagement list
  if (compact) {
    return (
      // 1116-237 (feedback de UI): cada sección es una tarjeta propia (datos, relación, contactos), separadas, en vez
      // de un solo recuadro con todo pegado.
      <div>
        <Form {...form}>
          <form id={formId} onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <fieldset disabled={!loaded} className="contents">
            {readOnly && (
              // Recuadro propio y no <Alert>: el Alert fija el ícono a top-4 y, con el texto chico de este layout,
              // el ícono quedaba debajo de la línea.
              <div role="note" className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground mb-4">
                <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("client.readOnlyNotice")}{canActivate && !client?.is_active ? ` ${t("client.readOnlyActivateHint")}` : ""}</span>
              </div>
            )}
            <fieldset disabled={readOnly} className="contents">
            <section className="space-y-3 rounded-lg border border-border bg-card p-4 mb-4" aria-labelledby="client-basic-title">
            <h3 id="client-basic-title" className="text-sm font-semibold">{t("common.basicInfo")}</h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <FormField
                control={form.control}
                name="client_legal_name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t("client.legalName")} *</FormLabel>
                    <FormControl>
                      <Input className="h-8 text-sm" placeholder={t("client.placeholderLegalName")} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="short_name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t("client.shortName")}</FormLabel>
                    <FormControl>
                      <Input
                        className="h-8 text-sm"
                        placeholder={t("client.placeholderShortName")}
                        maxLength={CLIENT_SHORT_NAME_MAX_LENGTH}
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormDescription className="text-xs">{t("client.shortNameHint")}</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="tax_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t("client.nitLabel")} *</FormLabel>
                    <FormControl>
                      <Input
                          className="h-8 text-sm"
                          placeholder="123456789"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={15}
                          {...field}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const stripped = raw.replace(/\D/g, "");
                            if (raw !== stripped) {
                              form.setError("tax_id", { type: "manual", message: t("client.nitOnlyNumbers") });
                            } else {
                              form.clearErrors("tax_id");
                            }
                            field.onChange(stripped);
                          }}
                        />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="industry_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t("client.industry")}</FormLabel>
                    <Select onValueChange={handleIndustryChange(field.onChange)} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="h-8 text-sm">
                          <SelectValue placeholder={t("client.selectIndustry")} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>{industryItems}</SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {/* 1028-211: en la ficha (este layout es el de edición) el estado no se edita aquí: lo muestra
                  la etiqueta "Pendiente de activación" de la cabecera y lo cambia el botón Activar/Desactivar
                  (ClientEdit). Un switch además duplicaba el control, y deshabilitado parecía roto. */}
              {/* 1116-237: los contactos dejaron la grilla y pasaron a su propia lista, abajo; la dirección
                  ocupa la cuarta columna de los datos básicos. */}
              <FormField
                control={form.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t("client.address")}</FormLabel>
                    <FormControl>
                      <Input className="h-8 text-sm" placeholder={t("client.placeholderAddress")} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            </section>

            {relationSection}

            {contactsSection}

            </fieldset>
            {!formId && (
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="cancel" size="sm" onClick={() => onCancel ? onCancel() : navigate("/clients")}>
                {t("common.cancel")}
              </Button>
              {canSave && (
                <LoadingButton
                  type="submit"
                  size="sm"
                  variant="default"
                  loading={saveClient.isPending}
                >
                  {t("common.saveChanges")}
                </LoadingButton>
              )}
            </div>
            )}
            </fieldset>
          </form>
        </Form>
      </div>
    );
  }

  // Full layout for new client page
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">
          {isEdit ? t("client.editClient") : t("client.newClient")}
        </h1>
      </div>

      <div className="bg-card rounded-xl border border-border p-6">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            <fieldset disabled={!loaded} className="contents">
            {readOnly && (
              <div role="note" className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
                <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("client.readOnlyNotice")}{canActivate && !client?.is_active ? ` ${t("client.readOnlyActivateHint")}` : ""}</span>
              </div>
            )}
            <fieldset disabled={readOnly} className="contents">
            <div className="space-y-4">
              <h3 className="font-medium text-lg">{t("common.basicInfo")}</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="client_legal_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("client.legalName")} *</FormLabel>
                      <FormControl>
                        <Input placeholder={t("client.placeholderLegalName")} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="short_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("client.shortName")}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t("client.placeholderShortName")}
                          maxLength={CLIENT_SHORT_NAME_MAX_LENGTH}
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormDescription>{t("client.shortNameHint")}</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="tax_id"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("client.nitLabel")} *</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="123456789"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={15}
                          {...field}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const stripped = raw.replace(/\D/g, "");
                            if (raw !== stripped) {
                              form.setError("tax_id", { type: "manual", message: t("client.nitOnlyNumbers") });
                            } else {
                              form.clearErrors("tax_id");
                            }
                            field.onChange(stripped);
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="industry_id"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("client.industry")}</FormLabel>
                      <Select onValueChange={handleIndustryChange(field.onChange)} value={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder={t("client.selectIndustry")} />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>{industryItems}</SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* 1028-211: el switch solo existe en el alta; en la ficha el estado se cambia con el botón. */}
                {!isEdit && (
                <FormField
                  control={form.control}
                  name="is_active"
                  render={({ field }) => (
                    <FormItem className="flex items-center justify-between rounded-lg border p-4">
                      <div className="space-y-0.5">
                        <FormLabel className="text-base">{t("common.active")}</FormLabel>
                        <FormDescription>
                          {canActivate ? t("client.activeDescription") : t("client.pendingActivationHint")}
                        </FormDescription>
                      </div>
                      <FormControl>
                        <Switch checked={field.value} onCheckedChange={field.onChange} disabled={!canActivate} />
                      </FormControl>
                    </FormItem>
                  )}
                />
                )}
              </div>
            </div>

            {relationSection}

            <div className="space-y-4">
              <h3 className="font-medium text-lg">{t("common.contactInfo")}</h3>
              {contactsSection}

              <FormField
                control={form.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("client.address")}</FormLabel>
                    <FormControl>
                      <Textarea placeholder={t("client.placeholderAddressFull")} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            </fieldset>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 sm:gap-4 pt-4">
              <Button type="button" variant="cancel" onClick={() => onCancel ? onCancel() : navigate("/clients")} className="w-full sm:w-auto min-h-[44px] sm:min-h-0">
                {t("common.cancel")}
              </Button>
              {canSave && (
                <LoadingButton
                  type="submit"
                  variant="default"
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0"
                  loading={saveClient.isPending}
                >
                  {isEdit ? t("common.saveChanges") : t("client.createClient")}
                </LoadingButton>
              )}
            </div>
            </fieldset>
          </form>
        </Form>
      </div>
    </div>
  );
}