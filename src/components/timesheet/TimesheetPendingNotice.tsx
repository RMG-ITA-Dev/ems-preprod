import { addDays, parseISO } from "date-fns";
import { useTranslation } from "react-i18next";
import { Info } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useWeekStatuses } from "@/hooks/useWeekStatuses";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";
import { splitPendingWeeks, type PendingSearchRange } from "@/lib/timesheetEntryWeek";
import { getWeekMonday, toISODateString } from "@/lib/timesheetUtils";

// dash_personal (plan_addendum_v1.md §3.4): por qué se abrió la semana y qué quedó fuera de plazo.
// Tiene su propia suscripción (misma clave que useTimesheetEntryWeek) para no sumar renders a la hoja.

const MAX_LISTED_WEEKS = 6;

interface Props {
  staffId: string;
  /** null = quien no carga horas: no se consulta ni se muestra nada. */
  range: PendingSearchRange | null;
  currentWeekStart: Date;
  autoOpenedWeek: string | null;
  onGoToCurrent: () => void;
}

export function TimesheetPendingNotice({ staffId, range, currentWeekStart, autoOpenedWeek, onGoToCurrent }: Props) {
  const { t } = useTranslation();
  const { data, isError } = useWeekStatuses(range ? staffId : undefined, range?.start ?? "", range?.end ?? "");
  if (!range || !data || isError) return null;

  const { editable, outside } = splitPendingWeeks(data, range.editableStart);
  const viewed = toISODateString(currentWeekStart);
  const opened = viewed === autoOpenedWeek ? editable.find((w) => w.week_start === viewed) : undefined;
  const viewedOutside = outside.some((w) => w.week_start === viewed);
  const others = outside.filter((w) => w.week_start !== viewed);
  if (!opened && !viewedOutside && others.length === 0) return null;

  const parts = (weekStart: string) =>
    fiscalWeekParts(weekStart, toISODateString(addDays(parseISO(weekStart), 4)))!;
  const openedParts = opened ? parts(opened.week_start) : null;
  const listed = others.slice(0, MAX_LISTED_WEEKS).map((w) => {
    const p = parts(w.week_start);
    return t("timesheet.pendingNotice.weekItem", { week: p.week, start: p.start });
  });
  if (others.length > MAX_LISTED_WEEKS) {
    listed.push(t("timesheet.pendingNotice.more", { count: others.length - MAX_LISTED_WEEKS }));
  }

  return (
    <Alert className="border-info/50 bg-info/10 [&>svg]:text-info" data-testid="timesheet-pending-notice">
      <Info className="h-4 w-4" />
      <AlertDescription className="space-y-1">
        {openedParts && (
          <p>
            {t(
              opened!.status === "REJECTED"
                ? "timesheet.pendingNotice.openedRejected"
                : "timesheet.pendingNotice.openedNotSubmitted",
              { week: openedParts.week, start: openedParts.start, end: openedParts.end },
            )}
          </p>
        )}
        {viewedOutside && <p>{t("timesheet.pendingNotice.currentOutside")}</p>}
        {others.length > 0 && (
          <p>{t("timesheet.pendingNotice.outside", { count: others.length, weeks: listed.join(", ") })}</p>
        )}
        {opened && viewed !== toISODateString(getWeekMonday(new Date())) && (
          <Button variant="outline" size="sm" onClick={onGoToCurrent}>
            {t("timesheet.pendingNotice.goToCurrent")}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}
