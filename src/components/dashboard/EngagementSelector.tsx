import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronsUpDown, FolderKanban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import type { DashboardEngagementItem } from "@/components/dashboard/tabs/encargoOverviewTypes";

// dash_encargo (bugs/dashboard/encargo/plan_v2.md §5.4): componente presentacional -- ya no
// consulta Supabase ni decide el alcance por rol (eso ahora lo resuelve el RPC
// list_dashboard_engagements(), vía useDashboardEngagements()). El único dueño de datos de
// la pestaña Encargo es EncargoTab.tsx, que le pasa options/value/onChange/isLoading.
//
// 261215-horas_usadas (plan_v2 §5, D44, D47): Popover + Command (patrón de
// WorksheetEngagementCombobox) para buscar por código, nombre y cliente -- el filtrado es
// local (cmdk), sin consultas al escribir -- y casilla «Incluir finalizados».

interface EngagementSelectorProps {
  options: DashboardEngagementItem[];
  value: string | null;
  onChange: (id: string | null) => void;
  isLoading: boolean;
  includeFinalized?: boolean;
  onIncludeFinalizedChange?: (include: boolean) => void;
}

export function EngagementSelector({
  options,
  value,
  onChange,
  isLoading,
  includeFinalized = false,
  onIncludeFinalizedChange,
}: EngagementSelectorProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  if (isLoading) {
    return <div className="h-10 bg-muted/50 rounded-md animate-pulse" />;
  }

  const selected = options.find((e) => e.engagement_id === value);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <FolderKanban className="h-5 w-5 text-primary shrink-0" />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="w-full max-w-md justify-between font-normal bg-card/80 backdrop-blur-sm border-border"
          >
            <span className="truncate text-left">
              {selected ? (
                <>
                  <span className="font-medium text-primary">{selected.engagement_code || "—"}</span>
                  <span className="mx-2">·</span>
                  <span>{selected.engagement_name}</span>
                </>
              ) : (
                <span className="text-muted-foreground">{t("dashboard.encargo.selectEngagement")}</span>
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="min-w-(--radix-popover-trigger-width) w-auto max-w-[600px] p-0" align="start">
          <Command>
            <CommandInput placeholder={t("dashboard.encargo.selector.search")} />
            <CommandList>
              <CommandEmpty>{t("dashboard.encargo.noEngagements")}</CommandEmpty>
              <CommandGroup>
                {options.map((eng) => (
                  <CommandItem
                    key={eng.engagement_id}
                    className="group"
                    value={`${eng.engagement_code ?? ""} ${eng.engagement_name} ${eng.client_legal_name ?? ""}`}
                    onSelect={() => {
                      onChange(eng.engagement_id);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn("mr-2 h-4 w-4 shrink-0", value === eng.engagement_id ? "opacity-100" : "opacity-0")}
                    />
                    <div className="flex flex-col min-w-0">
                      <div className="flex items-center">
                        <span className="font-mono text-xs opacity-60 mr-2 shrink-0">{eng.engagement_code || "—"}</span>
                        <span className="truncate">{eng.engagement_name}</span>
                      </div>
                      <span className="text-xs opacity-70 text-muted-foreground group-data-[selected=true]:text-accent-foreground">
                        {eng.client_legal_name || "—"}
                      </span>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {onIncludeFinalizedChange && (
        <div className="flex items-center gap-2">
          <Checkbox
            id="encargo-include-finalized"
            checked={includeFinalized}
            onCheckedChange={(checked) => onIncludeFinalizedChange(checked === true)}
          />
          <label htmlFor="encargo-include-finalized" className="text-sm cursor-pointer select-none">
            {t("dashboard.encargo.selector.includeFinalized")}
          </label>
        </div>
      )}
    </div>
  );
}
