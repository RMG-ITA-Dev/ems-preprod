import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormControl } from "@/components/ui/form";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { ClientHomonymTag } from "@/components/clients/ClientHomonymTag";
import { matchesClientSearch } from "@/lib/clientLabels";
import { cn } from "@/lib/utils";

interface ClientOption {
  client_id: string;
  client_legal_name: string;
  is_active: boolean;
  homonym_seq?: number | null;
  short_name?: string | null;
}

interface ClientComboboxProps {
  clients: ClientOption[];
  value: string;
  onChange: (clientId: string) => void;
  disabled?: boolean;
}

/** Selector de cliente con buscador por razón social y nombre corto. Va dentro de un FormField (usa FormControl). */
export function ClientCombobox({ clients, value, onChange, disabled = false }: ClientComboboxProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const selected = clients.find((c) => c.client_id === value);

  // El número de homónimo va ANTES del nombre: el botón cerrado muestra una línea y corta lo que no entra.
  const label = (client: ClientOption) => (
    <>
      {client.homonym_seq != null && <ClientHomonymTag seq={client.homonym_seq} className="mr-2" />}
      {client.client_legal_name}
      {!client.is_active && ` (${t("status.inactive")})`}
    </>
  );

  return (
    <Popover open={!disabled && open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FormControl>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={!disabled && open}
            disabled={disabled}
            className={cn("w-full justify-between font-normal", !selected && "text-muted-foreground")}
          >
            <span className="truncate">{selected ? label(selected) : t("engagement.selectClient")}</span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
          </Button>
        </FormControl>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
        {/* Filtro propio: el de cmdk acepta letras salteadas y no ignora tildes. El value es el id, que no se busca. */}
        <Command filter={(_id, search, keywords) => (matchesClientSearch(keywords ?? [], search) ? 1 : 0)}>
          <CommandInput placeholder={t("engagement.searchClient")} />
          <CommandList>
            <CommandEmpty>{t("client.relation.noResults")}</CommandEmpty>
            <CommandGroup>
              {clients.map((client) => (
                <CommandItem
                  key={client.client_id}
                  value={client.client_id}
                  keywords={[client.client_legal_name, client.short_name ?? ""]}
                  onSelect={() => {
                    onChange(client.client_id);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn("mr-2 h-4 w-4 shrink-0", client.client_id === value ? "opacity-100" : "opacity-0")}
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    {label(client)}
                    {client.short_name && (
                      <span className="block text-xs text-muted-foreground">{client.short_name}</span>
                    )}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
