import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Pencil, Plus, RotateCcw, UserMinus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ClientContactDialog } from "./ClientContactDialog";
import { collectionsDisplayContact, type ContactDraft } from "./clientContacts";

interface ClientContactsSectionProps {
  /** Los contactos activos del borrador, en el orden del field array. */
  contacts: ContactDraft[];
  /** Los retirados: inactivos de la base + retirados en esta sesión. */
  retired: ContactDraft[];
  readOnly: boolean;
  /** Solo quien edita la ficha (admin) ve los retirados y puede reactivarlos. */
  showRetired: boolean;
  /** Error del mínimo de contactos (uno general y uno de cobranza). */
  error?: string;
  onAdd: (contact: Pick<ContactDraft, "contact_type" | "full_name" | "email" | "phone">) => void;
  onUpdate: (index: number, contact: Pick<ContactDraft, "contact_type" | "full_name" | "email" | "phone">) => void;
  onRetire: (index: number) => void;
  onReactivate: (retiredIndex: number) => void;
}

const typeOrder = (c: ContactDraft) => (c.contact_type === "general" ? 0 : 1);

// 1116-237: lista compacta de contactos de la ficha. Una sola marca para escritorio y móvil: cada fila es una
// tarjeta apilada en pantallas chicas y una fila de grilla desde `md`. Sin paginación a propósito: el guardado
// manda el juego completo y la RPC desactiva lo que no viene, así que nada puede quedar fuera de la lista.
export function ClientContactsSection({
  contacts,
  retired,
  readOnly,
  showRetired,
  error,
  onAdd,
  onUpdate,
  onRetire,
  onReactivate,
}: ClientContactsSectionProps) {
  const { t } = useTranslation();
  // El contacto se copia al abrir: si el diálogo leyera contacts[index] en cada render, una referencia nueva
  // del formulario lo reiniciaría mientras se escribe.
  const [dialog, setDialog] = useState<{ open: boolean; index: number | null; contact: ContactDraft | null }>({
    open: false,
    index: null,
    contact: null,
  });
  const [addType, setAddType] = useState<ContactDraft["contact_type"]>("general");
  const [retireIndex, setRetireIndex] = useState<number | null>(null);

  // Orden de lectura (tipo y nombre) sin perder el índice del field array, que es lo que editan las acciones.
  const rows = contacts
    .map((contact, index) => ({ contact, index }))
    .sort((a, b) => typeOrder(a.contact) - typeOrder(b.contact) || a.contact.full_name.localeCompare(b.contact.full_name));

  const countOfType = (type: ContactDraft["contact_type"]) => contacts.filter((c) => c.contact_type === type).length;
  const typeLabel = (c: ContactDraft) =>
    c.contact_type === "cobranza" ? t("client.contacts.typeCobranza") : t("client.contacts.typeGeneral");

  // Un contacto nuevo arranca con el tipo que falta para el mínimo (primero general, después cobranza).
  const suggestedType: ContactDraft["contact_type"] =
    countOfType("general") === 0 ? "general" : countOfType("cobranza") === 0 ? "cobranza" : "general";

  const retireTarget = retireIndex !== null ? contacts[retireIndex] : undefined;
  // Si se retira el contacto que hoy muestra Cobranzas, se nombra al que lo reemplaza.
  const replacement =
    retireTarget && collectionsDisplayContact(contacts) === retireTarget
      ? collectionsDisplayContact(contacts.filter((_, i) => i !== retireIndex))
      : undefined;

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4" aria-labelledby="client-contacts-title">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h3 id="client-contacts-title" className="text-sm font-semibold">{t("client.contacts.title")}</h3>
          <p className="text-xs text-muted-foreground">{t("client.contacts.hint")}</p>
        </div>
        {/* Agregar va en morado (AGENTS.md, regla 1: Purple = Add/Save). */}
        {!readOnly && (
          <Button
            type="button"
            variant="default"
            size="sm"
            className="min-h-[44px] sm:min-h-0"
            onClick={() => {
              setAddType(suggestedType);
              setDialog({ open: true, index: null, contact: null });
            }}
          >
            <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
            {t("client.contacts.add")}
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
          {t("client.contacts.empty")}
        </p>
      ) : (
        <div className="rounded-md border border-border">
          <div className="hidden grid-cols-[7rem_minmax(0,1.5fr)_minmax(0,2fr)_minmax(0,1fr)_auto] gap-3 border-b border-border bg-muted/30 px-3 py-2 text-xs font-medium text-muted-foreground md:grid">
            <span>{t("client.contacts.type")}</span>
            <span>{t("client.contacts.name")}</span>
            <span>{t("client.contacts.email")}</span>
            <span>{t("client.contacts.phone")}</span>
            <span className="sr-only">{t("client.contacts.actions")}</span>
          </div>
          <ul className="max-h-72 divide-y divide-border overflow-y-auto" aria-label={t("client.contacts.title")}>
            {rows.map(({ contact, index }) => {
              const isLast = countOfType(contact.contact_type) === 1;
              return (
                <li
                  key={contact.contact_id ?? `new-${index}`}
                  data-testid="client-contact-row"
                  className="grid grid-cols-1 gap-1 px-3 py-2 text-sm md:grid-cols-[7rem_minmax(0,1.5fr)_minmax(0,2fr)_minmax(0,1fr)_auto] md:items-center md:gap-3"
                >
                  <span>
                    <Badge
                      variant="outline"
                      className={cn(
                        contact.contact_type === "cobranza"
                          ? "border-info/30 bg-info/10 text-info"
                          : "border-border bg-muted text-muted-foreground",
                      )}
                    >
                      {typeLabel(contact)}
                    </Badge>
                  </span>
                  <span className="truncate font-medium">{contact.full_name}</span>
                  <span className="truncate text-muted-foreground">{contact.email || "—"}</span>
                  <span className="truncate text-muted-foreground">{contact.phone || "—"}</span>
                  {!readOnly ? (
                    <span className="flex gap-1 pt-1 md:pt-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        // Editar en el color primario y Retirar en rojo: dos acciones de peso distinto, que de un
                        // vistazo no deben parecer la misma (feedback de UI 1116-237).
                        className="min-h-[44px] text-primary hover:bg-primary/10 hover:text-primary sm:min-h-0"
                        aria-label={`${t("client.contacts.edit")} ${contact.full_name}`}
                        onClick={() => setDialog({ open: true, index, contact })}
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                        <span className="md:sr-only ml-1">{t("client.contacts.edit")}</span>
                      </Button>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="min-h-[44px] text-destructive hover:bg-destructive/10 hover:text-destructive disabled:text-muted-foreground sm:min-h-0"
                                disabled={isLast}
                                aria-label={`${t("client.contacts.retire")} ${contact.full_name}`}
                                onClick={() => setRetireIndex(index)}
                              >
                                <UserMinus className="h-4 w-4" aria-hidden="true" />
                                <span className="md:sr-only ml-1">{t("client.contacts.retire")}</span>
                              </Button>
                            </span>
                          </TooltipTrigger>
                          {isLast && (
                            <TooltipContent>
                              <p>{t("client.contacts.lastOfType")}</p>
                            </TooltipContent>
                          )}
                        </Tooltip>
                      </TooltipProvider>
                    </span>
                  ) : (
                    <span className="hidden md:block" />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {showRetired && !readOnly && retired.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="group min-h-[44px] px-1 sm:min-h-0">
              <ChevronDown className="mr-1 h-4 w-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
              {t("client.contacts.retiredTitle", { count: retired.length })}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-1 divide-y divide-border rounded-md border border-dashed border-border">
              {retired.map((contact, retiredIndex) => (
                <li
                  key={contact.contact_id ?? `retired-${retiredIndex}`}
                  data-testid="client-retired-contact-row"
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm text-muted-foreground"
                >
                  <span className="min-w-0">
                    <span className="font-medium">{contact.full_name}</span> · {typeLabel(contact)}
                    {contact.email ? ` · ${contact.email}` : ""}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-[44px] sm:min-h-0"
                    aria-label={`${t("client.contacts.reactivate")} ${contact.full_name}`}
                    onClick={() => onReactivate(retiredIndex)}
                  >
                    <RotateCcw className="mr-1 h-4 w-4" aria-hidden="true" />
                    {t("client.contacts.reactivate")}
                  </Button>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}

      <ClientContactDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        contact={dialog.contact}
        defaultType={addType}
        onAccept={(c) => (dialog.index !== null ? onUpdate(dialog.index, c) : onAdd(c))}
      />

      <AlertDialog open={retireIndex !== null} onOpenChange={(open) => !open && setRetireIndex(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("client.contacts.retireConfirmTitle", { name: retireTarget?.full_name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("client.contacts.retireConfirmDescription")}
              {replacement && ` ${t("client.contacts.retireCollectionsSwitch", { name: replacement.full_name })}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            {/* Carmesí como el borrar de ClientForm (AGENTS.md, regla 1): retirar no es Agregar/Guardar. */}
            <AlertDialogAction
              className="bg-destructive/70 text-destructive-foreground hover:bg-destructive"
              onClick={() => {
                if (retireIndex !== null) onRetire(retireIndex);
                setRetireIndex(null);
              }}
            >
              {t("client.contacts.retire")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
