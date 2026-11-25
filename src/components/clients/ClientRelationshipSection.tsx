import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { useClientDirectory } from "@/hooks/useEmsData";
import { cn } from "@/lib/utils";
import { ClientHomonymTag } from "./ClientHomonymTag";
import { PARENT_RELATIONSHIPS, type ParentRelationship } from "./clientContacts";


interface ClientRelationshipSectionProps {
  /** El cliente de la ficha (undefined en el alta): no se ofrece como su propio padre. */
  clientId?: string;
  /** Nombre del cliente de la ficha, para la frase de resumen ("X es sucursal de Y"). */
  clientName?: string;
  parentClientId: string;
  relationship: ParentRelationship | "";
  readOnly: boolean;
  error?: string;
  onParentChange: (parentClientId: string) => void;
  onRelationshipChange: (relationship: ParentRelationship | "") => void;
  onClear: () => void;
}

// 1116-237: el cliente relacionado (un solo padre) y el tipo de relación. Los candidatos salen del directorio
// de clientes (nombre, estado y n.º de homónimo de toda la firma; nunca NIT ni contactos). Los ciclos, la
// autorreferencia y fideicomiso + sucursal_de los rechaza la base (trg_clients_parent_graph).
//
// Si el padre guardado no aparece en el directorio (todavía cargando, o sin acceso), se muestra como "no
// disponible" y el valor NO se toca: limpiar la relación por una etiqueta sin resolver sería borrar un dato.
export function ClientRelationshipSection({
  clientId,
  clientName,
  parentClientId,
  relationship,
  readOnly,
  error,
  onParentChange,
  onRelationshipChange,
  onClear,
}: ClientRelationshipSectionProps) {
  const { t } = useTranslation();
  const { data: directory, isLoading } = useClientDirectory();
  const [open, setOpen] = useState(false);

  const candidates = useMemo(
    () => (directory ?? []).filter((c) => c.client_id !== clientId),
    [directory, clientId],
  );
  const parent = parentClientId ? (directory ?? []).find((c) => c.client_id === parentClientId) : undefined;
  const parentLabel = parentClientId
    ? parent?.client_legal_name ?? (isLoading ? "…" : t("client.relation.unavailable"))
    : null;

  // Frase que despeja la dirección de la relación: "Cliente Demo es un proyecto de ASOBAN". Sin ella no se sabía si
  // "Proyecto de" hablaba del cliente de la ficha o del elegido (feedback de UI, 2026-11-25).
  const summary =
    parentClientId && relationship
      ? t(`client.relation.summary.${relationship}`, {
          client: clientName || t("client.relation.thisClient"),
          parent: parentLabel,
        })
      : null;

  if (readOnly) {
    return (
      <section className="space-y-1 rounded-lg border border-border bg-card p-4 mb-4">
        <h3 className="text-sm font-semibold">{t("client.relation.title")}</h3>
        <p className="text-sm text-muted-foreground" data-testid="client-relation-readonly">
          {summary ?? t("client.relation.none")}
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4 mb-4" aria-labelledby="client-relation-title">
      <div className="space-y-0.5">
        <h3 id="client-relation-title" className="text-sm font-semibold">{t("client.relation.title")}</h3>
        <p className="text-xs text-muted-foreground">{t("client.relation.hint")}</p>
      </div>
      {/* El tipo va primero porque se lee como frase: "Este cliente es… [Sucursal de] [ASOBAN]". */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] md:items-end">
        <div className="space-y-1">
          <Label className="text-xs" id="client-relation-type-label">
            {t("client.relation.type")}
          </Label>
          <Select
            value={relationship}
            // Mismo blindaje que el resto de la app contra el onValueChange("") espurio de Radix.
            onValueChange={(v) => {
              if (v !== "") onRelationshipChange(v as ParentRelationship);
            }}
          >
            <SelectTrigger className="h-9" aria-labelledby="client-relation-type-label">
              <SelectValue placeholder={t("client.relation.typePlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {PARENT_RELATIONSHIPS.map((r) => (
                <SelectItem key={r} value={r}>
                  {t(`client.relation.types.${r}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs" id="client-relation-parent-label">
            {t("client.relation.parent")}
          </Label>
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                role="combobox"
                aria-expanded={open}
                aria-labelledby="client-relation-parent-label"
                className={cn("h-9 w-full justify-between font-normal", !parentLabel && "text-muted-foreground")}
              >
                <span className="flex min-w-0 items-center gap-2 truncate">
                  {parent?.homonym_seq != null && <ClientHomonymTag seq={parent.homonym_seq} />}
                  <span className="truncate">{parentLabel ?? t("client.relation.parentPlaceholder")}</span>
                </span>
                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
              <Command>
                <CommandInput placeholder={t("client.relation.searchPlaceholder")} />
                <CommandList>
                  <CommandEmpty>{t("client.relation.noResults")}</CommandEmpty>
                  <CommandGroup>
                    {candidates.map((c) => (
                      <CommandItem
                        key={c.client_id}
                        // El value de cmdk es el texto que se filtra; el id va al final para que dos homónimos
                        // no compartan value (cmdk los confundiría al elegir).
                        value={`${c.client_legal_name} ${c.homonym_seq ?? ""} ${c.client_id}`}
                        onSelect={() => {
                          onParentChange(c.client_id);
                          setOpen(false);
                        }}
                      >
                        <Check
                          className={cn("mr-2 h-4 w-4", parentClientId === c.client_id ? "opacity-100" : "opacity-0")}
                          aria-hidden="true"
                        />
                        {c.homonym_seq != null && <ClientHomonymTag seq={c.homonym_seq} className="mr-2" />}
                        {c.client_legal_name}
                        {!c.is_active && ` (${t("status.inactive")})`}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        </div>
        {(parentClientId || relationship) && (
          <Button type="button" variant="ghost" size="sm" className="min-h-[44px] sm:min-h-9" onClick={onClear}>
            <X className="mr-1 h-4 w-4" aria-hidden="true" />
            {t("client.relation.clear")}
          </Button>
        )}
      </div>
      {summary && (
        <p className="rounded-md bg-muted/40 px-3 py-2 text-sm" data-testid="client-relation-summary">
          {summary}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
