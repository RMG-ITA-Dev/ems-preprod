import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";
import { formatHours } from "@/lib/formatHours";
import { cn } from "@/lib/utils";
import { buildHoursChart, type HoursChartBlock, type HoursChartWeek } from "@/components/dashboard/tabs/personalHoursAggregation";
import { clientLabel, engagementLabel } from "@/components/dashboard/tabs/personalOverviewAggregation";
import type { HoursBucket, PersonalChartWeek } from "@/components/dashboard/tabs/personalOverviewTypes";
import { CARD_CLASS, formatRounded, fridayOf } from "./personalLabels";

// dash_personal (plan_v2.md §8.2): 4 semanas, dos barras por semana con el mismo total. HTML/CSS:
// cada bloque es un botón nativo, así que el detalle abre con cursor, teclado y toque.

const BUCKET_CLASSES: Record<HoursBucket, string> = {
  saved: "bg-muted-foreground",
  pending: "bg-warning",
  no_line: "bg-warning",
  approved: "bg-success",
  rejected: "bg-destructive",
};

const BUCKET_LABEL_KEY: Record<HoursBucket, string> = {
  saved: "dashboard.personal.chart.state.saved",
  pending: "dashboard.personal.chart.state.pending",
  no_line: "dashboard.personal.chart.state.noLine",
  approved: "dashboard.personal.chart.state.approved",
  rejected: "dashboard.personal.chart.state.rejected",
};

/** Trama diagonal de las horas enviadas sin línea de aprobación. */
const HATCH: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(45deg, transparent 0 3px, hsl(var(--card) / 0.75) 3px 6px)",
};

/** Margen para pasar del bloque al detalle (o volver) sin que se cierre. */
const CLOSE_DELAY_MS = 150;

const LEGEND_BUCKETS: HoursBucket[] = ["saved", "pending", "no_line", "approved", "rejected"];

export default function PersonalHoursChart({ weeks }: { weeks: PersonalChartWeek[] }) {
  const { t, i18n } = useTranslation();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const chart = useMemo(() => buildHoursChart(weeks), [weeks]);
  const max = Math.max(...chart.map((w) => w.total), 0);
  const hours = (n: number) => t("dashboard.personal.units.hours", { hours: formatRounded(n, i18n.language) });

  return (
    <Card className={CARD_CLASS}>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium">{t("dashboard.personal.chart.title")}</CardTitle>
        <p className="text-xs text-muted-foreground">
          {t("dashboard.personal.chart.byEngagement")} · {t("dashboard.personal.chart.byFunction")}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {max === 0 ? (
          <p className="text-center text-muted-foreground py-8 text-sm">{t("dashboard.personal.chart.empty")}</p>
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2 sm:gap-6">
              {chart.map((week) => (
                <WeekColumn
                  key={week.week_start}
                  week={week}
                  max={max}
                  openKey={openKey}
                  setOpenKey={setOpenKey}
                  hours={hours}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              {LEGEND_BUCKETS.map((bucket) => (
                <span key={bucket} className="flex items-center gap-1">
                  <span
                    className={cn("h-2.5 w-2.5 rounded-sm", BUCKET_CLASSES[bucket])}
                    style={bucket === "no_line" ? HATCH : undefined}
                  />
                  {t(BUCKET_LABEL_KEY[bucket])}
                </span>
              ))}
              <span className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-secondary" />
                {t("dashboard.personal.group.administrative")}
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-primary" />
                {t("dashboard.personal.group.client")}
              </span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

interface WeekColumnProps {
  week: HoursChartWeek;
  max: number;
  openKey: string | null;
  setOpenKey: Dispatch<SetStateAction<string | null>>;
  hours: (n: number) => string;
}

function WeekColumn({ week, max, openKey, setOpenKey, hours }: WeekColumnProps) {
  const { t, i18n } = useTranslation();
  const parts = fiscalWeekParts(week.week_start, fridayOf(week.week_start));
  const fullLabel = parts
    ? t("dashboard.personal.compliance.weekRange", { week: parts.week, start: parts.start, end: parts.end })
    : week.week_start;
  const pct = (n: number) => `${max > 0 ? (n / max) * 100 : 0}%`;

  return (
    <div className="flex min-w-0 flex-col items-stretch gap-1" data-testid="personal-chart-week">
      <p className="text-right text-xs font-mono" title={formatHours(week.total, i18n.language)}>
        {hours(week.total)}
      </p>
      <div className="flex h-48 items-end justify-center gap-1">
        <div className="flex h-full w-full max-w-16 flex-col-reverse" data-testid="bar-engagement">
          {week.engagementBlocks.map((block) => (
            <ChartBlock
              key={block.key}
              id={`${week.week_start}:${block.key}`}
              siblings={week.engagementBlocks}
              block={block}
              height={pct(block.hours)}
              openKey={openKey}
              setOpenKey={setOpenKey}
              hours={hours}
              weekLabel={fullLabel}
            />
          ))}
        </div>
        <div className="flex h-full w-full max-w-16 flex-col-reverse" data-testid="bar-function">
          {week.functionBlocks.map((block) => {
            const label = `${t(`dashboard.personal.group.${block.group}`)} · ${hours(block.hours)}`;
            return (
              <div
                key={block.group}
                role="img"
                tabIndex={0}
                aria-label={label}
                title={label}
                data-group={block.group}
                data-hours={block.hours}
                className={cn(
                  "w-full border-t border-card",
                  block.group === "client" ? "bg-primary" : "bg-secondary",
                )}
                style={{ height: pct(block.hours) }}
              />
            );
          })}
        </div>
      </div>
      <p className="truncate text-center text-[11px] text-muted-foreground" title={fullLabel}>
        {parts ? (
          <>
            <span className="block font-medium text-foreground">
              {t("dashboard.personal.compliance.week", { week: parts.week })}
            </span>
            {parts.start.slice(0, 5)}–{parts.end.slice(0, 5)}
          </>
        ) : (
          week.week_start
        )}
      </p>
    </div>
  );
}

interface ChartBlockProps {
  id: string;
  block: HoursChartBlock;
  siblings: HoursChartBlock[];
  height: string;
  openKey: string | null;
  setOpenKey: Dispatch<SetStateAction<string | null>>;
  hours: (n: number) => string;
  weekLabel: string;
}

function ChartBlock({ id, block, siblings, height, openKey, setOpenKey, hours, weekLabel }: ChartBlockProps) {
  const { t } = useTranslation();
  const label = `${engagementLabel(block)} · ${t(BUCKET_LABEL_KEY[block.bucket])} · ${hours(block.hours)}`;

  // El detalle sigue abierto mientras el puntero o el foco estén en el bloque o dentro de él: con
  // muchos encargos hay que entrar para desplazar la lista.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pointerInContent = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const inContent = (node: Element | null) => !!node && !!contentRef.current?.contains(node);
  const cancelClose = () => clearTimeout(closeTimer.current);
  const close = () => {
    cancelClose();
    pointerInContent.current = false;
    // Solo cierra el propio: otro bloque puede haber abierto el suyo mientras tanto.
    setOpenKey((key) => (key === id ? null : key));
  };
  const open = () => {
    cancelClose();
    setOpenKey(id);
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      const focused = document.activeElement;
      if (focused !== triggerRef.current && !inContent(focused)) close();
    }, CLOSE_DELAY_MS);
  };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  // El bloque elegido queda a la vista aunque la lista no quepa.
  const showActive = useCallback((node: HTMLLIElement | null) => node?.scrollIntoView?.({ block: "nearest" }), []);

  return (
    <Popover open={openKey === id} onOpenChange={(next) => !next && close()}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label={label}
          data-bucket={block.bucket}
          data-group={block.group}
          data-hatched={block.bucket === "no_line" ? "true" : undefined}
          className={cn(
            "min-h-1 w-full border-t border-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            BUCKET_CLASSES[block.bucket],
          )}
          style={{ height, ...(block.bucket === "no_line" ? HATCH : {}) }}
          // preventDefault: que el clic no alterne; en táctil el foco ya lo abrió.
          onClick={(e) => {
            e.preventDefault();
            open();
            // Con Enter o Espacio (sin clics del puntero) se entra al detalle para recorrerlo.
            if (e.detail === 0) contentRef.current?.focus();
          }}
          onMouseEnter={open}
          onMouseLeave={scheduleClose}
          onFocus={open}
          onBlur={(e) => {
            if (!pointerInContent.current && !inContent(e.relatedTarget)) close();
          }}
        />
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        side="top"
        // Pegado al bloque: con separación, el puntero cruzaría el bloque vecino y cambiaría el detalle.
        sideOffset={0}
        className="max-h-64 w-64 overflow-y-auto p-2 text-xs"
        onPointerEnter={() => {
          pointerInContent.current = true;
          cancelClose();
        }}
        onPointerDown={() => {
          pointerInContent.current = true;
        }}
        onPointerLeave={(e) => {
          // En táctil el puntero "sale" al levantar el dedo: ahí cierran el toque fuera y Escape.
          if (e.pointerType === "touch") return;
          pointerInContent.current = false;
          scheduleClose();
        }}
        onBlur={(e) => {
          if (e.relatedTarget !== triggerRef.current && !inContent(e.relatedTarget)) close();
        }}
        // El contenido va en un portal: se devuelve el foco al bloque para seguir desde ahí.
        onKeyDown={(e) => {
          if (e.key === "Tab") triggerRef.current?.focus();
        }}
        onEscapeKeyDown={() => {
          if (inContent(document.activeElement)) triggerRef.current?.focus();
        }}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <p className="mb-1 font-medium">{weekLabel}</p>
        <ul className="space-y-1">
          {[...siblings].reverse().map((s) => (
            <li
              key={s.key}
              ref={s.key === block.key ? showActive : undefined}
              className={cn("flex items-start gap-2 rounded px-1 py-0.5", s.key === block.key && "bg-muted font-medium")}
            >
              <span
                className={cn("mt-1 h-2 w-2 shrink-0 rounded-sm", BUCKET_CLASSES[s.bucket])}
                style={s.bucket === "no_line" ? HATCH : undefined}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate" title={engagementLabel(s)}>
                  {s.engagement_code ?? "—"} – {clientLabel(s)}
                </span>
                <span className="text-muted-foreground">{t(BUCKET_LABEL_KEY[s.bucket])}</span>
              </span>
              <span className="shrink-0 text-right font-mono">{hours(s.hours)}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
