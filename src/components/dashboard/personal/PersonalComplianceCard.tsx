import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";
import { formatHours } from "@/lib/formatHours";
import { timesheetWeekPath } from "@/lib/timesheetEntryWeek";
import { cn } from "@/lib/utils";
import { formatDDMMYYYY } from "@/components/dashboard/tabs/personalOverviewAggregation";
import type { PersonalComplianceWeek } from "@/components/dashboard/tabs/personalOverviewTypes";
import { CARD_CLASS, COMPLIANCE_STATUS_CLASSES, COMPLIANCE_STATUS_KEY, formatRounded, fridayOf } from "./personalLabels";

// dash_personal (plan_v2.md §8.2): semanas del período elegido, con número fiscal y lunes a
// viernes. Cuando no caben se desplazan con las flechas (sin barra de desplazamiento visible).

interface Props {
  weeks: PersonalComplianceWeek[];
  currentWeekStart: string;
}

export default function PersonalComplianceCard({ weeks, currentWeekStart }: Props) {
  const { t, i18n } = useTranslation();
  const [selectedStart, setSelectedStart] = useState<string | null>(null);
  const [overflows, setOverflows] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const selected = weeks.find((w) => w.week_start === selectedStart) ?? null;

  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setOverflows(el.scrollWidth > el.clientWidth + 1);
  }, []);

  // El ancho del contenedor también cambia sin redimensionar la ventana (barra lateral).
  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (scroller.current) observer?.observe(scroller.current);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [measure, weeks]);

  // Al cargar o cambiar de período se muestra la semana actual (o la última del período).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const current = el.querySelector<HTMLElement>('[data-current="true"]');
    el.scrollLeft = current ? current.offsetLeft - el.clientWidth + current.offsetWidth : el.scrollWidth;
  }, [weeks]);

  const scrollByPage = (direction: -1 | 1) => {
    const el = scroller.current;
    el?.scrollBy?.({ left: direction * el.clientWidth * 0.8, behavior: "smooth" });
  };

  const rounded = (n: number) => <span title={formatHours(n, i18n.language)}>{formatRounded(n, i18n.language)}</span>;
  const parts = (week: PersonalComplianceWeek) => fiscalWeekParts(week.week_start, fridayOf(week.week_start));
  const fullRange = (week: PersonalComplianceWeek) => {
    const p = parts(week);
    return p
      ? t("dashboard.personal.compliance.weekRange", { week: p.week, start: p.start, end: p.end })
      : formatDDMMYYYY(week.week_start);
  };

  return (
    <Card className={CARD_CLASS}>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-sm font-medium">{t("dashboard.personal.compliance.title")}</CardTitle>
        {overflows && (
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="icon"
              className="h-7 w-7"
              aria-label={t("dashboard.personal.compliance.previous")}
              title={t("dashboard.personal.compliance.previous")}
              onClick={() => scrollByPage(-1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="h-7 w-7"
              aria-label={t("dashboard.personal.compliance.next")}
              title={t("dashboard.personal.compliance.next")}
              onClick={() => scrollByPage(1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <div ref={scroller} className="relative flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {weeks.map((week) => {
            const p = parts(week);
            const isCurrent = week.week_start === currentWeekStart;
            const label = `${fullRange(week)} · ${t(COMPLIANCE_STATUS_KEY[week.status])}`;
            return (
              <button
                key={week.week_start}
                type="button"
                data-current={isCurrent ? "true" : undefined}
                aria-pressed={week.week_start === selectedStart}
                aria-label={label}
                title={label}
                onClick={() => setSelectedStart(week.week_start === selectedStart ? null : week.week_start)}
                className={cn(
                  "shrink-0 rounded-md border px-2 py-1 text-center text-[10px] leading-tight",
                  COMPLIANCE_STATUS_CLASSES[week.status],
                  isCurrent && "border-2 border-info",
                  week.week_start === selectedStart && "ring-2 ring-primary ring-inset",
                )}
              >
                <span className="block font-semibold">
                  {p ? t("dashboard.personal.compliance.week", { week: p.week }) : formatDDMMYYYY(week.week_start)}
                </span>
                {p && (
                  <span className="block whitespace-nowrap">
                    {p.start.slice(0, 5)}–{p.end.slice(0, 5)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {selected && (
          <div className="rounded-md border border-border p-3 text-sm space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{fullRange(selected)}</span>
              <Badge variant="outline" className={cn("text-[10px]", COMPLIANCE_STATUS_CLASSES[selected.status])}>
                {t(COMPLIANCE_STATUS_KEY[selected.status])}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <span>
                {t("dashboard.personal.compliance.savedHours")}: {rounded(selected.saved_hours)}
              </span>
              <span>
                {t("dashboard.personal.compliance.approvedHours")}: {rounded(selected.approved_hours)}
              </span>
              {selected.deadline && (
                <span>
                  {t("dashboard.personal.compliance.deadline")}: {formatDDMMYYYY(selected.deadline)}
                </span>
              )}
            </div>
            {selected.review_notes.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-medium">{t("dashboard.personal.compliance.reviewNotes")}</p>
                {selected.review_notes.map((note) => (
                  <p key={note.approval_id} className="text-xs text-muted-foreground">
                    {note.engagement_code ?? note.engagement_name} · {note.activity_code ?? ""}: {note.notes}
                  </p>
                ))}
              </div>
            )}
            <Button variant="outline" size="sm" asChild>
              <Link to={timesheetWeekPath(selected.week_start)}>{t("dashboard.personal.compliance.openTimesheet")}</Link>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
