import { useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { formatHours } from "@/lib/formatHours";
import { useDashboard } from "@/contexts/DashboardContext";
import { StatCard } from "@/components/dashboard/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, Download, Users } from "lucide-react";
import { toast } from "sonner";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import {
  useHoursTrackingOverview,
  useTrackingSocietyResolution,
} from "@/hooks/useHoursTrackingOverview";
import {
  approvalPercentages,
  formatTrackingDate,
  toHoursTrackingViewModel,
} from "./hoursTrackingOverviewAggregation";
import type { HoursTrackingPersonVm } from "./hoursTrackingOverviewTypes";
import { exportHoursTrackingToExcel } from "@/lib/hoursTrackingExport";

// 1125-242 (bugs/1125-242/plan_v2.md): pestaña «Seguimiento de horas» -- tres bloques alimentados por
// un solo RPC `hours_tracking_overview`: horas aprobadas por práctica (Cliente vs Administrativas),
// envío de boletas y líneas de aprobación. `HoursTrackingFilters` se exporta aparte porque Index.tsx
// lo renderiza en la fila de pestañas; ambos comparten la misma queryKey, así que no hay round-trip
// duplicado.

const FIRM_VALUE = "__firm__";

const COLORS = {
  client: "hsl(var(--primary))",
  admin: "hsl(var(--muted-foreground))",
  approved: "hsl(var(--success))",
  rejected: "hsl(var(--destructive))",
  pending: "hsl(var(--warning))",
};

/** ResponsiveContainer envuelto: jsdom (vitest) no implementa ResizeObserver y recharts no lo
 * detecta antes de instanciarlo (mismo guard que PartnerTab.tsx). En navegadores reales es un
 * passthrough transparente. */
function ChartContainer({ children, height = "100%" }: { children: ReactElement; height?: number | `${number}%` }) {
  if (typeof ResizeObserver === "undefined") {
    return <div style={{ width: "100%", height }} />;
  }
  return (
    <ResponsiveContainer width="100%" height={height}>
      {children}
    </ResponsiveContainer>
  );
}

/** Cuántas personas con semanas adeudadas se listan antes de "Mostrar todos". */
const PEOPLE_PREVIEW = 10;

const formatPct = (n: number) => `${n.toFixed(1)} %`;

function useTrackingOverview() {
  const { startDateStr, endDateStr } = useDashboard();
  const { societyId, staffError, retryStaff } = useTrackingSocietyResolution();
  const query = useHoursTrackingOverview(startDateStr, endDateStr, societyId);
  return { ...query, societyId, staffError, retryStaff };
}

export function HoursTrackingFilters() {
  const { t } = useTranslation();
  const { setSelectedTrackingSocietyId } = useDashboard();
  const { data, societyId } = useTrackingOverview();
  // El catálogo de sociedades no depende del filtro: se conserva el último recibido mientras la consulta
  // de la selección nueva carga o falla (review 1125-242 it.1, R9). Los bloques de cifras siguen sin
  // keepPreviousData.
  const lastSocieties = useRef<ReturnType<typeof toHoursTrackingViewModel>["societies"]>([]);
  const fresh = toHoursTrackingViewModel(data).societies;
  if (fresh.length > 0) lastSocieties.current = fresh;
  const societies = fresh.length > 0 ? fresh : lastSocieties.current;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={societyId === undefined ? undefined : (societyId ?? FIRM_VALUE)}
        onValueChange={(v) => setSelectedTrackingSocietyId(v === FIRM_VALUE ? null : v)}
      >
        <SelectTrigger
          className="h-9 w-[220px] bg-card/80 backdrop-blur-sm"
          aria-label={t("dashboard.seguimiento.filters.society")}
        >
          <SelectValue placeholder={t("dashboard.seguimiento.filters.society")} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={FIRM_VALUE}>{t("dashboard.seguimiento.filters.firm")}</SelectItem>
          {societies.map((s) => (
            <SelectItem key={s.society_id} value={s.society_id}>
              {s.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function WeekBadges({ kind, deadlineState }: { kind: "not_submitted" | "rejected"; deadlineState: "pending" | "overdue" }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant={kind === "rejected" ? "destructive" : "secondary"}>
        {kind === "rejected"
          ? t("dashboard.seguimiento.submission.kind.rejected")
          : t("dashboard.seguimiento.submission.kind.not_submitted")}
      </Badge>
      <Badge variant={deadlineState === "overdue" ? "destructive" : "outline"}>
        {deadlineState === "overdue"
          ? t("dashboard.seguimiento.submission.deadline.overdue")
          : t("dashboard.seguimiento.submission.deadline.pending")}
      </Badge>
    </div>
  );
}

function PersonRow({ person }: { person: HoursTrackingPersonVm }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = `hours-tracking-person-${person.staffId}`;

  return (
    <li className="rounded-lg border border-border bg-card/60">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{person.fullName}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {[person.practicaName, person.societyName].filter(Boolean).join(" · ")}
          </span>
        </span>
        <Badge variant={person.overdueCount > 0 ? "destructive" : "secondary"}>
          {t("dashboard.seguimiento.submission.owedWeeks", { count: person.owedCount })}
        </Badge>
      </button>
      {open && (
        <ul id={panelId} className="space-y-2 border-t border-border px-3 py-2">
          {person.weeks.map((w) => (
            <li key={w.weekStart} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{t("dashboard.seguimiento.submission.weekOf", { date: formatTrackingDate(w.weekStart) })}</span>
              <WeekBadges kind={w.kind} deadlineState={w.deadlineState} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function HoursTrackingTab() {
  const { t, i18n } = useTranslation();
  const { data, isError, error, isLoading, refetch, staffError, retryStaff } = useTrackingOverview();
  const [showAllPeople, setShowAllPeople] = useState(false);

  async function handleDownload(people: HoursTrackingPersonVm[], today: string | null) {
    try {
      const prefix = t("dashboard.seguimiento.export.filenamePrefix");
      const fallback = t("dashboard.seguimiento.export.filenameFallback");
      await exportHoursTrackingToExcel(
        people,
        {
          person: t("dashboard.seguimiento.export.person"),
          practica: t("dashboard.seguimiento.export.practica"),
          society: t("dashboard.seguimiento.export.society"),
          owedWeeks: t("dashboard.seguimiento.export.owedWeeks"),
          sheetName: t("dashboard.seguimiento.export.sheetName"),
          kind: {
            not_submitted: t("dashboard.seguimiento.submission.kind.not_submitted"),
            rejected: t("dashboard.seguimiento.submission.kind.rejected"),
          },
          deadline: {
            pending: t("dashboard.seguimiento.submission.deadline.pending"),
            overdue: t("dashboard.seguimiento.submission.deadline.overdue"),
          },
        },
        `${prefix}_${today || fallback}.xlsx`,
      );
    } catch {
      toast.error(t("dashboard.seguimiento.export.error"));
    }
  }

  // La ficha del usuario no cargó: no se sabe su sociedad. No se cae a "Toda la firma" (review 1125-242
  // it.1, R4): se ofrece reintentar.
  if (staffError) {
    return (
      <Card role="alert">
        <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
          <p className="text-sm text-destructive">{t("dashboard.seguimiento.error")}</p>
          <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-0" onClick={retryStaff}>
            {t("dashboard.seguimiento.retry")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (isError) {
    return (
      <Card role="alert">
        <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
          <p className="text-sm text-destructive">{t("dashboard.seguimiento.error")}</p>
          <p className="text-xs text-muted-foreground">
            {error instanceof Error ? error.message : String(error ?? "")}
          </p>
          <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-0" onClick={() => refetch()}>
            {t("dashboard.seguimiento.retry")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  // Sin keepPreviousData: al cambiar de sociedad o de periodo `data` es undefined hasta que llega el
  // nuevo payload, y aquí solo se muestra el esqueleto -- nunca cifras de la selección anterior.
  if (isLoading || !data) {
    return (
      <div className="space-y-4" data-testid="hours-tracking-loading">
        <Skeleton className="h-64 w-full" />
        <div className="grid gap-4 grid-cols-1 sm:grid-cols-3">
          {[...Array(3)].map((_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const vm = toHoursTrackingViewModel(data);
  const pct = approvalPercentages(vm.approvals);
  const allPeople = vm.submission.people;
  const visiblePeople = showAllPeople ? allPeople : allPeople.slice(0, PEOPLE_PREVIEW);
  const hasMorePeople = allPeople.length > PEOPLE_PREVIEW;
  const chartRows = vm.hoursByPractice.map((r) => ({
    key: r.key,
    name: r.isUnassigned ? t("dashboard.seguimiento.noPractice") : (r.practicaName ?? ""),
    client: r.clientHours,
    admin: r.adminHours,
  }));
  const donut = [
    { key: "approved", value: vm.approvals.approved, color: COLORS.approved },
    { key: "rejected", value: vm.approvals.rejected, color: COLORS.rejected },
    { key: "pending", value: vm.approvals.pending, color: COLORS.pending },
  ];

  return (
    <div className="space-y-6">
      {vm.trackingStart && (
        <p className="text-xs text-muted-foreground">
          {t("dashboard.seguimiento.trackingStart", { date: formatTrackingDate(vm.trackingStart) })}
        </p>
      )}

      {/* Bloque 1: horas ejecutadas (aprobadas) por práctica, Cliente vs Administrativas */}
      <Card data-testid="hours-block">
        <CardHeader>
          <CardTitle className="text-base">{t("dashboard.seguimiento.hours.title")}</CardTitle>
          <p className="text-xs text-muted-foreground">{t("dashboard.seguimiento.hours.subtitle")}</p>
        </CardHeader>
        <CardContent>
          {chartRows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("dashboard.seguimiento.hours.empty")}</p>
          ) : (
            <>
              <p className="mb-3 text-sm">
                {t("dashboard.seguimiento.hours.totals", {
                  client: formatHours(vm.totalClientHours, i18n.language),
                  admin: formatHours(vm.totalAdminHours, i18n.language),
                })}
              </p>
              <div className="w-full min-w-0" role="img" aria-label={t("dashboard.seguimiento.hours.title")}>
                <ChartContainer height={Math.max(220, chartRows.length * 48)}>
                  <BarChart data={chartRows} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 8 }}>
                    <XAxis type="number" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={120}
                      tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    />
                    <Tooltip
                      cursor={{ fill: "hsl(var(--muted))" }}
                      formatter={(value: number) => formatHours(Number(value), i18n.language)}
                    />
                    <Legend />
                    <Bar
                      dataKey="client"
                      name={t("dashboard.seguimiento.hours.client")}
                      stackId="hours"
                      fill={COLORS.client}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="admin"
                      name={t("dashboard.seguimiento.hours.admin")}
                      stackId="hours"
                      fill={COLORS.admin}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ChartContainer>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Bloque 2: envío de boletas */}
      <section className="space-y-4" data-testid="submission-block">
        <h3 className="text-base font-semibold">{t("dashboard.seguimiento.submission.title")}</h3>
        <div className="grid gap-4 grid-cols-1 sm:grid-cols-3">
          <StatCard
            title={t("dashboard.seguimiento.submission.tracked")}
            value={vm.submission.trackedPeople}
            icon={<Users className="h-5 w-5" />}
          />
          <StatCard
            title={t("dashboard.seguimiento.submission.upToDate")}
            value={vm.submission.upToDate}
            icon={<CheckCircle2 className="h-5 w-5" />}
          />
          <StatCard
            title={t("dashboard.seguimiento.submission.withOwed")}
            value={vm.submission.withOwedWeeks}
            icon={<ClipboardCheck className="h-5 w-5" />}
          />
        </div>
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <CardTitle className="text-sm">{t("dashboard.seguimiento.submission.listTitle")}</CardTitle>
            <Button
              variant="outline"
              size="sm"
              className="min-h-[44px] sm:min-h-0"
              disabled={allPeople.length === 0}
              onClick={() => handleDownload(allPeople, vm.today)}
            >
              <Download className="mr-2 h-4 w-4" />
              {t("dashboard.seguimiento.export.download")}
            </Button>
          </CardHeader>
          <CardContent>
            {allPeople.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {t("dashboard.seguimiento.submission.empty")}
              </p>
            ) : (
              <ul className="space-y-2">
                {visiblePeople.map((p) => (
                  <PersonRow key={p.staffId} person={p} />
                ))}
                {hasMorePeople && (
                  // Se ve como una fila más de la lista; alterna entre las 10 primeras y todas.
                  <li className="rounded-lg border border-border bg-card/60">
                    <button
                      type="button"
                      className="flex w-full items-center justify-center gap-2 px-3 py-2 text-sm font-medium text-primary"
                      aria-expanded={showAllPeople}
                      onClick={() => setShowAllPeople((v) => !v)}
                    >
                      {showAllPeople
                        ? t("dashboard.seguimiento.submission.showLess", { count: PEOPLE_PREVIEW })
                        : t("dashboard.seguimiento.submission.showAll", { count: allPeople.length })}
                    </button>
                  </li>
                )}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Bloque 3: líneas de aprobación */}
      <section className="space-y-4" data-testid="approvals-block">
        <h3 className="text-base font-semibold">{t("dashboard.seguimiento.approvals.title")}</h3>
        <Card>
          <CardContent className="pt-6">
            {vm.approvals.total === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {t("dashboard.seguimiento.approvals.empty")}
              </p>
            ) : (
              <div className="flex flex-col items-center gap-6 md:flex-row">
                <div className="h-48 w-48 shrink-0" role="img" aria-label={t("dashboard.seguimiento.approvals.title")}>
                  <ChartContainer>
                    <PieChart>
                      <Pie
                        data={donut}
                        dataKey="value"
                        nameKey="key"
                        innerRadius="60%"
                        outerRadius="90%"
                        isAnimationActive={false}
                      >
                        {donut.map((d) => (
                          <Cell key={d.key} fill={d.color} />
                        ))}
                      </Pie>
                    </PieChart>
                  </ChartContainer>
                </div>
                <ul className="space-y-2 text-sm">
                  {(["approved", "rejected", "pending"] as const).map((k) => (
                    <li key={k} className="flex items-center gap-2" data-testid={`approval-pct-${k}`}>
                      <span
                        className="inline-block h-3 w-3 rounded-full"
                        style={{ backgroundColor: COLORS[k] }}
                        aria-hidden="true"
                      />
                      <span>{t(`dashboard.seguimiento.approvals.${k}`)}</span>
                      <span className="font-medium">
                        {vm.approvals[k]} ({formatPct(pct[k])})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("dashboard.seguimiento.approvals.byApproverTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            {vm.approvals.byApprover.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {t("dashboard.seguimiento.approvals.byApproverEmpty")}
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead className="hidden md:table-header-group">
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">{t("dashboard.seguimiento.approvals.col.approver")}</th>
                    <th className="py-2 pr-3 text-right font-medium">{t("dashboard.seguimiento.approvals.col.users")}</th>
                    <th className="py-2 pr-3 text-right font-medium">{t("dashboard.seguimiento.approvals.col.timesheets")}</th>
                    <th className="py-2 pr-3 text-right font-medium">{t("dashboard.seguimiento.approvals.col.lines")}</th>
                    <th className="py-2 text-right font-medium">{t("dashboard.seguimiento.approvals.col.since")}</th>
                  </tr>
                </thead>
                <tbody>
                  {vm.approvals.byApprover.map((a) => (
                    <tr
                      key={a.key}
                      className="block border-b border-border py-2 md:table-row md:py-0"
                    >
                      <td
                        data-label={t("dashboard.seguimiento.approvals.col.approver")}
                        className="block py-1 font-medium before:mr-2 before:text-xs before:font-normal before:text-muted-foreground before:content-[attr(data-label)] md:table-cell md:py-2 md:pr-3 md:before:content-none"
                      >
                        {a.isUnassigned ? t("dashboard.seguimiento.noApprover") : a.approverName}
                      </td>
                      <td
                        data-label={t("dashboard.seguimiento.approvals.col.users")}
                        className="block py-1 before:mr-2 before:text-xs before:text-muted-foreground before:content-[attr(data-label)] md:table-cell md:py-2 md:pr-3 md:text-right md:before:content-none"
                      >
                        {a.distinctUsers}
                      </td>
                      <td
                        data-label={t("dashboard.seguimiento.approvals.col.timesheets")}
                        className="block py-1 before:mr-2 before:text-xs before:text-muted-foreground before:content-[attr(data-label)] md:table-cell md:py-2 md:pr-3 md:text-right md:before:content-none"
                      >
                        {a.weeklyTimesheets}
                      </td>
                      <td
                        data-label={t("dashboard.seguimiento.approvals.col.lines")}
                        className="block py-1 before:mr-2 before:text-xs before:text-muted-foreground before:content-[attr(data-label)] md:table-cell md:py-2 md:pr-3 md:text-right md:before:content-none"
                      >
                        {a.pendingLines}
                      </td>
                      <td
                        data-label={t("dashboard.seguimiento.approvals.col.since")}
                        className="block py-1 before:mr-2 before:text-xs before:text-muted-foreground before:content-[attr(data-label)] md:table-cell md:py-2 md:text-right md:before:content-none"
                      >
                        {formatTrackingDate(a.oldestPendingSince)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
