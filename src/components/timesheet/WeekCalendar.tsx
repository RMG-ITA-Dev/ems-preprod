import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDayPicker, type WeekNumberProps } from "react-day-picker";
import { addDays, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameDay, startOfMonth, startOfWeek } from "date-fns";
import { enUS, es } from "date-fns/locale";
import { Calendar } from "@/components/ui/calendar";
import { useWeekStatuses, type WeekStatusCode } from "@/hooks/useWeekStatuses";
import { getWeekDisplayInfo } from "@/lib/timesheetWeekDisplay";
import { getWeekMonday, toISODateString } from "@/lib/timesheetUtils";

// Calendario de semanas compartido por el encabezado y la hoja de tiempo (dash_personal,
// plan_addendum_v1.md §3.1): lunes a domingo, columna con la semana FISCAL y, con staffId, el
// estado de cada semana.

interface WeekCalendarProps {
  /** undefined = sin estados ni leyenda. */
  staffId?: string;
  selected?: Date;
  initialMonth: Date;
  earliestWeekStart?: Date;
  latestWeekStart?: Date;
  /** Sin él, solo lectura. */
  onSelectWeek?: (monday: Date) => void;
}

const WEEK_STARTS_ON = 1;

function FiscalHeadRow() {
  const { t } = useTranslation();
  const { classNames, locale, weekStartsOn, formatters, labels } = useDayPicker();
  const monday = startOfWeek(new Date(), { weekStartsOn });
  return (
    <tr className={classNames.head_row}>
      <th
        scope="col"
        className={`${classNames.head_cell} !text-brand-teal-text`}
        aria-label={t("timesheet.calendar.fyColumnLabel")}
        title={t("timesheet.calendar.fyColumnLabel")}
      >
        {t("timesheet.calendar.fyColumn")}
      </th>
      {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((day) => (
        <th
          key={day.getDay()}
          scope="col"
          className={classNames.head_cell}
          aria-label={labels.labelWeekday(day, { locale })}
        >
          {formatters.formatWeekdayName(day, { locale })}
        </th>
      ))}
    </tr>
  );
}

// La numeración de la librería no se usa: la fila empieza en lunes y su número es el fiscal.
function FiscalWeekNumber({ dates }: WeekNumberProps) {
  const { t } = useTranslation();
  const { weekNumber } = getWeekDisplayInfo(toISODateString(dates[0]));
  return (
    <span
      className="flex h-9 w-9 items-center justify-center text-xs font-semibold text-brand-teal-text"
      title={`${t("timesheet.calendar.fyColumnLabel")} ${weekNumber}`}
      data-testid="fiscal-week-number"
    >
      {weekNumber}
    </span>
  );
}

export function WeekCalendar({
  staffId,
  selected,
  initialMonth,
  earliestWeekStart,
  latestWeekStart,
  onSelectWeek,
}: WeekCalendarProps) {
  const { t, i18n } = useTranslation();
  const [month, setMonth] = useState(initialMonth);

  // Rango de la grilla visible (lunes a domingo).
  const gridStart = useMemo(() => startOfWeek(startOfMonth(month), { weekStartsOn: WEEK_STARTS_ON }), [month]);
  const gridEnd = useMemo(() => endOfWeek(endOfMonth(month), { weekStartsOn: WEEK_STARTS_ON }), [month]);

  const { data: weekStatuses } = useWeekStatuses(
    staffId,
    format(gridStart, "yyyy-MM-dd"),
    format(gridEnd, "yyyy-MM-dd"),
  );

  const { modifiers, modifiersClassNames } = useMemo(() => {
    if (!staffId || !weekStatuses?.length) return { modifiers: {}, modifiersClassNames: {} };

    const statusMap = new Map<string, WeekStatusCode>(weekStatuses.map((ws) => [ws.week_start, ws.status]));
    const groups: Record<"approved" | "pending" | "rejected" | "notReported", Date[]> = {
      approved: [],
      pending: [],
      rejected: [],
      notReported: [],
    };
    const today = new Date();

    eachDayOfInterval({ start: gridStart, end: gridEnd }).forEach((day) => {
      // Hoy y los fines de semana quedan sin tinte.
      if (isSameDay(day, today) || day.getDay() === 0 || day.getDay() === 6) return;
      const status = statusMap.get(format(getWeekMonday(day), "yyyy-MM-dd"));
      if (!status || status === "FUTURE" || status === "CURRENT") return;

      if (status === "APPROVED") groups.approved.push(day);
      else if (status === "PENDING_APPROVAL") groups.pending.push(day);
      else if (status === "REJECTED") groups.rejected.push(day);
      else groups.notReported.push(day); // DRAFT, NOT_SUBMITTED, NOT_LOGGED
    });

    return {
      modifiers: groups,
      modifiersClassNames: {
        approved: "bg-success/30",
        pending: "bg-warning/35",
        rejected: "bg-destructive/25",
        notReported: "bg-[hsl(var(--week-not-reported))]/30",
      },
    };
  }, [staffId, weekStatuses, gridStart, gridEnd]);

  return (
    <>
      <Calendar
        mode="single"
        selected={selected}
        onSelect={(date) => date && onSelectWeek?.(getWeekMonday(date))}
        month={month}
        onMonthChange={setMonth}
        fromDate={earliestWeekStart}
        toDate={latestWeekStart ? addDays(latestWeekStart, 6) : undefined}
        locale={i18n.language?.startsWith("es") ? es : enUS}
        weekStartsOn={WEEK_STARTS_ON}
        showWeekNumber
        components={{ HeadRow: FiscalHeadRow, WeekNumber: FiscalWeekNumber }}
        className="pointer-events-auto week-status-calendar"
        modifiers={modifiers}
        modifiersClassNames={modifiersClassNames}
      />
      {staffId && (
        <div className="flex max-w-72 flex-wrap gap-x-3 gap-y-1 px-3 pb-3 pt-1 text-[0.65rem] text-muted-foreground">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-success/40" />
            {t("timesheet.legend.approved")}
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-warning/40" />
            {t("timesheet.legend.pending")}
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-destructive/40" />
            {t("timesheet.legend.rejected")}
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[hsl(var(--week-not-reported))]/40" />
            {t("timesheet.legend.notReported")}
          </span>
        </div>
      )}
    </>
  );
}
