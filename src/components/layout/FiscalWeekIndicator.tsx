import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { parseISO } from "date-fns";
import { CalendarDays } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { WeekCalendar } from "@/components/timesheet/WeekCalendar";
import { useAuthorization } from "@/hooks/useAuthorization";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { getLaPazTodayDate } from "@/lib/fiscalCalculations";
import { getWeekDisplayInfo } from "@/lib/timesheetWeekDisplay";
import { getWeekMonday, toISODateString } from "@/lib/timesheetUtils";
import { timesheetWeekPath } from "@/lib/timesheetEntryWeek";

/**
 * Semana fiscal de hoy en el encabezado (dash_personal, plan_addendum_v1.md §3.2). El número se
 * calcula en el cliente; los estados se consultan solo al abrir el calendario.
 */
export function FiscalWeekIndicator() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { can } = useAuthorization();
  const { staffRecord } = useCurrentStaff();
  const [open, setOpen] = useState(false);

  const today = getLaPazTodayDate();
  const { weekNumber: week, fiscalYear: year } = getWeekDisplayInfo(toISODateString(getWeekMonday(today)));
  const title = t("header.fiscalWeek.open", { week, year });

  // Mismos límites de ingreso y salida que la hoja de tiempo.
  const earliestWeekStart = staffRecord?.hire_date ? getWeekMonday(parseISO(staffRecord.hire_date)) : undefined;
  const latestWeekStart = staffRecord?.termination_date
    ? getWeekMonday(parseISO(staffRecord.termination_date))
    : undefined;

  // Sin acceso a la hoja el calendario es de solo lectura.
  const selectWeek =
    can?.("timesheet.read") === true
      ? (monday: Date) => {
          setOpen(false);
          navigate(timesheetWeekPath(toISODateString(monday)));
        }
      : undefined;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={title}
          title={title}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border dark:border-foreground/30 bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted/60 transition-colors"
        >
          <CalendarDays className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="hidden sm:inline">{t("header.fiscalWeek.label", { week })}</span>
          <span className="sm:hidden">{t("header.fiscalWeek.short", { week })}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="end">
        <WeekCalendar
          staffId={can?.("timesheet.create") === true ? staffRecord?.staff_id : undefined}
          initialMonth={latestWeekStart && latestWeekStart < today ? latestWeekStart : today}
          earliestWeekStart={earliestWeekStart}
          latestWeekStart={latestWeekStart}
          onSelectWeek={selectWeek}
        />
      </PopoverContent>
    </Popover>
  );
}
