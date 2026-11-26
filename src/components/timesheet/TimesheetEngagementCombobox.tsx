import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { normalizeEngagementCode, selectEngagementOptions, trimmedEngagementFilter } from "@/lib/timesheetEngagementOptions";
import type { ApprovedEngagement } from "@/hooks/useTimesheetWeek";

interface TimesheetEngagementComboboxProps {
  engagements: ApprovedEngagement[];
  value: string;
  onValueChange: (id: string) => void;
  disabled?: boolean;
  placeholder?: string;
  /**
   * BUG 1113-230: encargos con asignación propia. Si viene, la lista inicial muestra solo
   * esos; el resto (administrativos incluidos) aparece al escribir su código completo.
   * undefined = sin filtro (comportamiento previo).
   */
  assignedEngagementIds?: Set<string>;
  /** Encargo que siempre se ofrece aunque no esté asignado: el de feriados (HOLIDAY_ENGAGEMENT_ID). */
  pinnedEngagementId?: string | null;
}

export function TimesheetEngagementCombobox({
  engagements,
  value,
  onValueChange,
  disabled = false,
  placeholder,
  assignedEngagementIds,
  pinnedEngagementId,
}: TimesheetEngagementComboboxProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  // El label se resuelve contra la colección completa: una fila en un encargo no asignado
  // conserva su nombre aunque no esté entre las opciones iniciales.
  const selected = engagements.find((e) => e.engagement_id === value);
  const selectedLabel = selected
    ? selected.engagement_code
      ? `${selected.engagement_code} - ${selected.engagement_name}`
      : selected.engagement_name
    : undefined;
  const options = selectEngagementOptions(engagements, assignedEngagementIds, search, pinnedEngagementId);
  const normalizedSearch = normalizeEngagementCode(search);
  const isCodeMatch = (eng: ApprovedEngagement) =>
    normalizedSearch !== "" &&
    eng.engagement_code != null &&
    normalizeEngagementCode(eng.engagement_code) === normalizedSearch;

  // cmdk filtra y reordena al escribir, pero antes de mover la selección al primer resultado hace scrollIntoView
  // del ítem que estaba seleccionado (ya reordenado, a media lista): la lista quedaba desplazada y los mejores
  // resultados fuera de la vista. Tras cada cambio de texto se vuelve al inicio, DESPUÉS de ese scroll de cmdk.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = 0;
    // El scrollIntoView de cmdk corre en un render posterior: se reinicia otra vez al terminar la tarea actual
    // (un requestAnimationFrame no basta: no corre en pestañas ocultas).
    const timer = setTimeout(() => { list.scrollTop = 0; }, 0);
    return () => clearTimeout(timer);
  }, [search]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setSearch("");
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          // Nombres largos: hasta 2 líneas y "…", con ancho tope, para que la columna Encargo no
          // estire la tabla y aparezca scroll horizontal (el botón hereda whitespace-nowrap de
          // buttonVariants). El nombre completo queda en el title.
          title={selectedLabel}
          className="w-full max-w-[22rem] min-w-0 justify-between whitespace-normal border-0 bg-transparent focus:ring-1 h-auto min-h-[2rem] font-normal px-2"
        >
          <span className="line-clamp-2 min-w-0 break-words text-left">
            {selectedLabel ?? (
              <span className="text-muted-foreground">
                {placeholder || t("timesheet.selectEngagement")}
              </span>
            )}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        // La altura se limita al espacio libre del lado donde Radix abre el popover: con una lista
        // larga y la fila cerca del borde, el buscador quedaba fuera de la pantalla. La lista hace
        // scroll dentro; el buscador y el aviso quedan siempre visibles.
        className="flex min-w-(--radix-popover-trigger-width) w-auto max-w-[600px] max-h-(--radix-popover-content-available-height) flex-col overflow-hidden p-0"
        align="start"
        collisionPadding={8}
      >
        <Command className="min-h-0" filter={trimmedEngagementFilter}>
          <CommandInput
            placeholder={t("timesheet.searchEngagement")}
            value={search}
            onValueChange={setSearch}
          />
          {assignedEngagementIds && (
            <p className="px-3 py-1.5 text-xs text-muted-foreground border-b border-border">
              {t("timesheet.searchByFullCodeHint")}
            </p>
          )}
          <CommandList ref={listRef} className="min-h-0">
            <CommandEmpty>{t("timesheet.noMatchingEngagements")}</CommandEmpty>
            <CommandGroup>
              {options.map((eng) => (
                <CommandItem
                  key={eng.engagement_id}
                  value={`${eng.engagement_code ?? ""} ${eng.engagement_name} ${eng.client?.client_legal_name ?? ""}`}
                  // 1113-230: el filtro difuso de cmdk ocultaría "2026-231-068" contra
                  // "2026.231.068"; el item que coincide por código completo lleva el texto
                  // tecleado como keyword para que cmdk también lo deje pasar.
                  keywords={isCodeMatch(eng) ? [search] : undefined}
                  onSelect={() => {
                    onValueChange(eng.engagement_id);
                    handleOpenChange(false);
                  }}
                >
                  <Check
                    className={cn(
                      "mr-2 h-4 w-4 shrink-0",
                      value === eng.engagement_id ? "opacity-100" : "opacity-0"
                    )}
                  />
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center">
                      {eng.engagement_code && (
                        <span className="font-mono text-xs opacity-60 mr-2 shrink-0">
                          {eng.engagement_code}
                        </span>
                      )}
                      <span className="truncate">{eng.engagement_name}</span>
                    </div>
                    {eng.client?.client_legal_name && (
                      <span className="text-xs opacity-70">
                        {eng.client.client_legal_name}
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
