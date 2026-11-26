import { useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { useMyAssignedEngagementIds } from "@/hooks/useAssignedEngagementIds";
import { useHolidayEngagementId } from "@/hooks/useHolidays";

interface EngagementOption {
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string;
  recordedOnly?: boolean;
  client?: { client_legal_name: string } | null;
}

interface EngagementComboboxProps {
  engagements: EngagementOption[];
  value: string;
  onValueChange: (id: string) => void;
  disabled?: boolean;
  placeholder?: string;
  /**
   * Fecha (yyyy-MM-dd) que se carga. Si viene, la lista inicial muestra solo los encargos con asignación propia
   * en esa fecha ±2 semanas + el de feriados; el resto (administrativos incluidos) aparece al escribir su código
   * completo -- misma regla que la Hoja de Tiempo (1113-230). undefined = sin filtro.
   */
  assignmentRefDate?: string;
  /** Encargo que se ofrece aunque no esté asignado (Edición de registro: el encargo que ya tiene el registro). */
  alwaysIncludeId?: string | null;
}

function formatEngagementLabel(code: string | null, name: string): string {
  return code ? `${code} - ${name}` : name;
}

export function EngagementCombobox({
  engagements,
  value,
  onValueChange,
  disabled = false,
  placeholder,
  assignmentRefDate,
  alwaysIncludeId,
}: EngagementComboboxProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  const myAssignedIds = useMyAssignedEngagementIds(assignmentRefDate);
  const holidayEngagementId = useHolidayEngagementId();
  const assignedIds = useMemo(() => {
    if (!assignmentRefDate || !myAssignedIds) return undefined;
    if (!alwaysIncludeId || myAssignedIds.has(alwaysIncludeId)) return myAssignedIds;
    return new Set([...myAssignedIds, alwaysIncludeId]);
  }, [assignmentRefDate, myAssignedIds, alwaysIncludeId]);

  const selected = engagements.find((e) => e.engagement_id === value);
  const options = selectEngagementOptions(engagements, assignedIds, search, holidayEngagementId);
  const normalizedSearch = normalizeEngagementCode(search);
  const isCodeMatch = (eng: EngagementOption) =>
    normalizedSearch !== "" &&
    eng.engagement_code != null &&
    normalizeEngagementCode(eng.engagement_code) === normalizedSearch;

  // Igual que TimesheetEngagementCombobox: tras cada cambio de texto la lista vuelve al inicio, después del
  // scrollIntoView que hace cmdk sobre el ítem antes seleccionado.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = 0;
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
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between h-10 font-normal"
        >
          <span className="truncate">
            {selected
              ? formatEngagementLabel(selected.engagement_code, selected.engagement_name)
              : placeholder || t("tracker.selectEngagement")}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="flex min-w-(--radix-popover-trigger-width) w-auto max-w-[600px] max-h-(--radix-popover-content-available-height) flex-col overflow-hidden p-0"
        align="start"
        collisionPadding={8}
      >
        <Command className="min-h-0" filter={trimmedEngagementFilter}>
          <CommandInput
            placeholder={t("tracker.searchEngagement")}
            value={search}
            onValueChange={setSearch}
          />
          {assignedIds && (
            <p className="px-3 py-1.5 text-xs text-muted-foreground border-b border-border">
              {t("timesheet.searchByFullCodeHint")}
            </p>
          )}
          <CommandList ref={listRef} className="min-h-0">
            <CommandEmpty>{t("tracker.noMatchingEngagements")}</CommandEmpty>
            <CommandGroup>
              {options.map((eng) => (
                <CommandItem
                  key={eng.engagement_id}
                  value={`${eng.engagement_code ?? ""} ${eng.engagement_name} ${eng.client?.client_legal_name ?? ""}`}
                  // 1113-230: el filtro difuso de cmdk ocultaría "2026-231-068" contra "2026.231.068"; el ítem que
                  // coincide por código completo lleva el texto tecleado como keyword.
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
                    <div>
                      {eng.engagement_code ? (
                        <>
                          <span className="font-medium">{eng.engagement_code}</span>
                          <span className="opacity-70 ml-2 whitespace-normal">- {eng.engagement_name}</span>
                        </>
                      ) : (
                        <span>{eng.engagement_name}</span>
                      )}
                    </div>
                    {eng.client?.client_legal_name && (
                      <span className="text-xs opacity-70">{eng.client.client_legal_name}</span>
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
