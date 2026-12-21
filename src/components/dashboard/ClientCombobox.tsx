import { useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { CLIENT_ID_SEP, matchesClientSearch } from "@/lib/clientSearch";

// Selector de cliente con búsqueda (Popover + Command, igual que EngagementSelector): se escribe
// el NIT, la razón social o el nombre corto y la lista se filtra localmente, sin acentos ni
// mayúsculas. La primera opción («Global») quita el filtro.

export interface ClientComboboxOption {
  client_id: string;
  client_legal_name: string;
  tax_id?: string | null;
  short_name?: string | null;
}

interface ClientComboboxProps {
  options: ClientComboboxOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** Texto del botón y de la primera opción cuando no hay cliente elegido. */
  globalLabel: string;
  searchPlaceholder: string;
  emptyText: string;
  className?: string;
}

const GLOBAL_VALUE = "__global__";

export function ClientCombobox({
  options,
  value,
  onChange,
  globalLabel,
  searchPlaceholder,
  emptyText,
  className,
}: ClientComboboxProps) {
  const [open, setOpen] = useState(false);
  const selected = options.find((c) => c.client_id === value);
  const label = selected ? selected.short_name?.trim() || selected.client_legal_name : globalLabel;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={globalLabel}
          className={cn("h-9 w-[180px] justify-between font-normal bg-card/80 backdrop-blur-sm", className)}
        >
          <span className="truncate text-left">{label}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[420px] max-w-[90vw] p-0" align="end">
        <Command filter={(value, search) => (matchesClientSearch(value, search) ? 1 : 0)}>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value={`${GLOBAL_VALUE} ${globalLabel}`}
                onSelect={() => {
                  onChange(null);
                  setOpen(false);
                }}
              >
                <Check className={cn("mr-2 h-4 w-4 shrink-0", value === null ? "opacity-100" : "opacity-0")} />
                {globalLabel}
              </CommandItem>
              {options.map((c) => (
                <CommandItem
                  key={c.client_id}
                  className="group"
                  value={`${c.tax_id ?? ""} ${c.short_name ?? ""} ${c.client_legal_name}${CLIENT_ID_SEP}${c.client_id}`}
                  onSelect={() => {
                    onChange(c.client_id);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn("mr-2 h-4 w-4 shrink-0", value === c.client_id ? "opacity-100" : "opacity-0")}
                  />
                  <div className="flex flex-col min-w-0">
                    <span className="truncate">{c.client_legal_name}</span>
                    {(c.tax_id || c.short_name) && (
                      <span className="text-xs text-muted-foreground group-data-[selected=true]:text-accent-foreground truncate">
                        {[c.tax_id ? `NIT ${c.tax_id}` : null, c.short_name?.trim() || null].filter(Boolean).join(" · ")}
                      </span>
                    )}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
