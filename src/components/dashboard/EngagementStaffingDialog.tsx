import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { StaffingTable } from "@/components/dashboard/StaffingTable";
import { buildStaffingView } from "@/components/dashboard/tabs/encargoOverviewAggregation";
import type { StaffingPerson, StaffingWeek } from "@/components/dashboard/tabs/encargoOverviewTypes";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";

// dash_encargo (bugs/dashboard/encargo/plan_v2.md §4.5/§5.3/§7.4): navega las semanas YA
// PRECARGADAS en el payload de engagement_overview() -- en memoria, sin ninguna llamada a
// Supabase al mover las flechas.
//
// 261215-horas_usadas (plan_v2 §5, §7.2): ya no son 9 semanas fijas (-4..+4) sino la semana
// actual más toda semana con ejecución (un encargo finalizado conserva sus semanas antiguas,
// D14). Abre en la semana actual; el rótulo es «Semana N · FY AAAA · inicio–fin» con la
// numeración FISCAL de getWeekDisplayInfo(week_start) -- nunca la ISO (CA-01, CA-02). El
// presupuesto referencial es de toda la OT y no cambia con la semana (D23).

interface EngagementStaffingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: StaffingPerson[];
  weeks: StaffingWeek[];
  undistributedHours: number;
  /** Orden de las categorías del desglose; sin él, el orden cae al nombre de la categoría. */
  categoryOrder?: ReadonlyMap<string, number>;
}

export function EngagementStaffingDialog({
  open,
  onOpenChange,
  people,
  weeks,
  undistributedHours,
  categoryOrder,
}: EngagementStaffingDialogProps) {
  const { t } = useTranslation();
  const ordered = useMemo(() => [...weeks].sort((a, b) => a.week_start.localeCompare(b.week_start)), [weeks]);
  const currentIndex = Math.max(
    0,
    ordered.findIndex((w) => w.is_current),
  );
  const [index, setIndex] = useState(currentIndex);

  // Abre siempre en la semana actual, sin importar dónde quedó la última vez.
  useEffect(() => {
    if (open) setIndex(currentIndex);
  }, [open, currentIndex]);

  const week = ordered[index];
  const view = useMemo(
    () => buildStaffingView(people, week?.rows ?? [], undistributedHours, categoryOrder),
    [people, week, undistributedHours, categoryOrder],
  );

  const parts = week ? fiscalWeekParts(week.week_start, week.week_end) : null;
  const weekLabel = parts
    ? t("dashboard.encargo.staffing.weekLabel", {
        week: parts.week,
        fiscalYear: parts.fiscalYear,
        start: parts.start,
        end: parts.end,
      })
    : "—";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("dashboard.encargo.staffing.dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dashboard.encargo.staffing.dialogDescription")}</DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={t("dashboard.encargo.staffing.previousWeek")}
            disabled={index <= 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-sm font-medium text-center">{weekLabel}</span>
          <Button
            variant="outline"
            size="icon"
            aria-label={t("dashboard.encargo.staffing.nextWeek")}
            disabled={index >= ordered.length - 1}
            onClick={() => setIndex((i) => Math.min(ordered.length - 1, i + 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        <div className="overflow-x-auto">
          <StaffingTable view={view} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
