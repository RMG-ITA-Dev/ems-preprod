import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDashboard } from "@/contexts/DashboardContext";
import { useDashboardEngagements } from "@/hooks/useDashboardEngagements";
import { useEncargoOverview } from "@/hooks/useEncargoOverview";
import { EngagementSelector } from "@/components/dashboard/EngagementSelector";
import { StaffingTable } from "@/components/dashboard/StaffingTable";
import { StatCard } from "@/components/dashboard/StatCard";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Clock,
  Users,
  FolderKanban,
  CalendarClock,
  CheckCircle2,
  Receipt,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { safeNumber } from "@/lib/queryHelpers";
import { formatHours } from "@/lib/formatHours";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";
import { useIsMobile } from "@/hooks/useMobile";
import {
  groupBreakdownByCategory,
  breakdownTotals,
  buildStaffingView,
  buildCategoryOrder,
  formatDmy,
  buildTeamRows,
  formatDaysSince,
  staffingRatioLabel,
  approvalQueueSeverity,
  type TeamRoleKey,
} from "./encargoOverviewAggregation";
import { formatShortDate } from "./partnerOverviewAggregation";
import type {
  EngagementOverviewDetail,
  EngagementOverviewMeta,
  EngagementRangeMode,
  ExpenseItem,
  RequestDisplayStatus,
} from "./encargoOverviewTypes";

// 261215-horas_usadas (plan_v2 §5): los dos diálogos se cargan bajo demanda (React.lazy) -- el
// detalle arrastra la tabla de filtros y el Excel, y solo se necesita al abrirlo.
const EngagementStaffingDialog = lazy(() =>
  import("@/components/dashboard/EngagementStaffingDialog").then((m) => ({ default: m.EngagementStaffingDialog })),
);
// review.md it.5 R5-02: vista de tarjetas del desglose, solo en móvil (no pesa en este chunk).
const CategoryActivityCards = lazy(() => import("@/components/dashboard/CategoryActivityCards"));
const StaffHoursDetailDialog = lazy(() =>
  import("@/components/dashboard/StaffHoursDetailDialog").then((m) => ({ default: m.StaffHoursDetailDialog })),
);

// dash_encargo (bugs/dashboard/encargo/plan_v2.md §5.4): pestaña Encargo -- 4 KPI sin
// montos, consumo de presupuesto, desglose Categoría->Actividad, equipo responsable,
// staffing (semana actual + modal de 9 semanas precargadas) y gastos, alimentados por un
// solo RPC `engagement_overview`. EncargoTab es el único dueño de datos de la pestaña --
// EngagementSelector pasa a ser presentacional (useDashboardEngagements() vive acá).

const TEAM_LABEL_KEY: Record<TeamRoleKey, string> = {
  partner: "dashboard.encargo.team.partner",
  manager: "dashboard.encargo.team.manager",
  encargado: "dashboard.encargo.team.encargado",
  specialist_it: "dashboard.encargo.team.specialistIt",
  specialist_tax: "dashboard.encargo.team.specialistTax",
  sqr: "dashboard.encargo.team.sqr",
};

const REQUEST_STATUS_KEY: Record<RequestDisplayStatus, string> = {
  pendiente_gerente: "dashboard.encargo.expenses.status.pendingManager",
  aprobado_pendiente_desembolso: "dashboard.encargo.expenses.status.pendingDisbursement",
  desembolsado: "dashboard.encargo.expenses.status.disbursed",
  observado: "dashboard.encargo.expenses.status.observed",
  rechazado: "dashboard.encargo.expenses.status.rejected",
};

const REQUEST_STATUS_VARIANT: Record<RequestDisplayStatus, "default" | "secondary" | "destructive"> = {
  pendiente_gerente: "secondary",
  aprobado_pendiente_desembolso: "secondary",
  desembolsado: "default",
  observado: "secondary",
  rechazado: "destructive",
};

export function EncargoTab() {
  const { t, i18n } = useTranslation();
  const {
    selectedEngagementId,
    setSelectedEngagementId,
    includeFinalizedEngagements: includeFinalized,
    setIncludeFinalizedEngagements: setIncludeFinalized,
    startDateStr,
    endDateStr,
  } = useDashboard();
  // Rango de un detalle abierto: null = el efectivo de la vista (meta.period_start..period_end);
  // «Ver» (D41) lo fija a las fechas de las horas posteriores al corte.
  const [detailRange, setDetailRange] = useState<{ start: string; end: string } | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailMounted, setDetailMounted] = useState(false);
  const [staffingOpen, setStaffingOpen] = useState(false);
  const [staffingMounted, setStaffingMounted] = useState(false);
  const [accessChangedNotice, setAccessChangedNotice] = useState(false);
  // 261215-horas_usadas (plan_v2 §4, D28, D29): Encargo abre completo; el modo es local a la
  // pestaña. Cambiar el selector general con la pestaña abierta pasa a «período»; volver a
  // «completo» NO toca el contexto, así las demás pestañas conservan su período.
  const [rangeMode, setRangeMode] = useState<EngagementRangeMode>("full");
  const lastGeneralRange = useRef(`${startDateStr}|${endDateStr}`);
  useEffect(() => {
    const key = `${startDateStr}|${endDateStr}`;
    if (key !== lastGeneralRange.current) {
      lastGeneralRange.current = key;
      setRangeMode("period");
    }
  }, [startDateStr, endDateStr]);

  const {
    data: engagements,
    isLoading: engagementsLoading,
    isError: engagementsIsError,
    error: engagementsError,
  } = useDashboardEngagements(includeFinalized);
  const { data, isLoading, isError, error } = useEncargoOverview(
    selectedEngagementId,
    rangeMode === "period" ? startDateStr : null,
    rangeMode === "period" ? endDateStr : null,
  );

  // Cambiar de encargo conserva el modo y cierra los diálogos (plan_v2 §4).
  useEffect(() => {
    setDetailOpen(false);
    setStaffingOpen(false);
  }, [selectedEngagementId]);

  // selected_accessible=false (encargo fuera de alcance/inexistente): limpiar la selección
  // y avisar -- la lista sigue usable, NO es un error de pestaña ni una lista vacía
  // (plan_v2.md §4.5).
  useEffect(() => {
    if (data?.meta.selected_accessible === false && selectedEngagementId) {
      setSelectedEngagementId(null);
      setAccessChangedNotice(true);
    }
  }, [data, selectedEngagementId, setSelectedEngagementId]);

  // Autoselección (corrección post-ejecución acordada con el operador, no estaba en
  // decisiones.md original): al montar, si no hay selección y la lista de encargos ya
  // cargó, preselecciona el de `end_date` más próxima -- incluidos vencidos, NULL al final
  // (nunca se autoseleccionan si hay al menos uno con end_date no nulo). El orden visible
  // del selector (por engagement_code) no cambia -- este cálculo es aparte. Corre una sola
  // vez por montaje del componente: `autoSelectedRef` queda en true apenas ya hay una
  // selección (venía de otra pestaña/sesión) o apenas se autoselecciona, y el handler de
  // selección manual también lo marca, para no pelear con una deselección intencional del
  // usuario.
  const autoSelectedRef = useRef(false);
  useEffect(() => {
    if (autoSelectedRef.current) return;
    if (selectedEngagementId) {
      autoSelectedRef.current = true;
      return;
    }
    if (!engagements || engagements.length === 0) return;
    autoSelectedRef.current = true;

    const withEndDate = engagements.filter((e) => e.end_date !== null) as (typeof engagements[number] & {
      end_date: string;
    })[];
    if (withEndDate.length === 0) return;

    const earliest = withEndDate.reduce((min, e) => (e.end_date < min.end_date ? e : min));
    setSelectedEngagementId(earliest.engagement_id);
  }, [engagements, selectedEngagementId, setSelectedEngagementId]);

  const handleSelectEngagement = (id: string | null) => {
    autoSelectedRef.current = true;
    setAccessChangedNotice(false);
    setSelectedEngagementId(id);
  };

  // D44: al desmarcar «Incluir finalizados» con un finalizado elegido, la selección deja de ser
  // válida para la lista y se limpia.
  const handleIncludeFinalized = (include: boolean) => {
    setIncludeFinalized(include);
    if (!include && selectedEngagementId) {
      const current = engagements?.find((e) => e.engagement_id === selectedEngagementId);
      if (current?.is_finalized || data?.meta.is_finalized) handleSelectEngagement(null);
    }
  };

  // Un solo payload: un error del RPC no se degrada a ceros -- se propaga para que
  // TabErrorBoundary lo capture (mismo patrón que CarteraTab.tsx). Cubre tanto el detalle
  // (engagement_overview) como la lista (list_dashboard_engagements, MF-03 review.md
  // iteración 1) -- un error en la lista antes se degradaba silenciosamente a "sin encargos".
  if (isError || engagementsIsError) {
    const rawError = isError ? error : engagementsError;
    const message =
      rawError instanceof Error
        ? rawError.message
        : typeof rawError === "object" && rawError !== null && "message" in rawError
          ? String((rawError as { message: unknown }).message)
          : String(rawError);
    throw new Error(message);
  }

  const detail = data?.detail ?? null;
  const meta = data?.meta;
  const categoryOrder = useMemo(
    () => buildCategoryOrder(detail?.category_totals, detail?.breakdown),
    [detail?.category_totals, detail?.breakdown],
  );
  const openDetail = (range: { start: string; end: string } | null) => {
    setDetailRange(range);
    setDetailMounted(true);
    setDetailOpen(true);
  };
  const detailStart = detailRange?.start ?? meta?.period_start ?? null;
  const detailEnd = detailRange?.end ?? meta?.period_end ?? null;

  return (
    <div className="space-y-4">
      <EngagementSelector
        options={engagements ?? []}
        value={selectedEngagementId}
        onChange={handleSelectEngagement}
        isLoading={engagementsLoading}
        includeFinalized={includeFinalized}
        onIncludeFinalizedChange={handleIncludeFinalized}
      />

      {accessChangedNotice && !selectedEngagementId && (
        <p className="text-sm text-warning">{t("dashboard.encargo.accessChanged")}</p>
      )}

      {!selectedEngagementId ? (
        <div className="rounded-xl border border-border bg-card/50 backdrop-blur-sm p-12 text-center">
          <FolderKanban className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-foreground">{t("dashboard.encargo.selectEngagement")}</h3>
          <p className="text-muted-foreground mt-2">{t("dashboard.encargo.noSelection")}</p>
        </div>
      ) : isLoading || !detail || !meta ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 animate-pulse">
          {[...Array(4)].map((_, i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
          <Skeleton className="h-16 w-full sm:col-span-2 lg:col-span-4" />
          <Skeleton className="h-64 w-full lg:col-span-2" />
          <Skeleton className="h-64 w-full lg:col-span-2" />
        </div>
      ) : (
        <EncargoDetail
          detail={detail}
          meta={meta}
          rangeMode={rangeMode}
          onRangeMode={setRangeMode}
          alertWeeks={meta.alert_weeks}
          locale={i18n.language}
          onViewHoursDetail={() => openDetail(null)}
          onViewLaterHours={(start, end) => openDetail({ start, end })}
          onViewOtherWeeks={() => {
            setStaffingMounted(true);
            setStaffingOpen(true);
          }}
        />
      )}

      {detailMounted && (
        <Suspense fallback={null}>
          <StaffHoursDetailDialog
            open={detailOpen}
            onOpenChange={setDetailOpen}
            engagementId={selectedEngagementId}
            engagementCode={meta?.engagement_code ?? ""}
            start={detailStart}
            end={detailEnd}
          />
        </Suspense>
      )}
      {detail && staffingMounted && (
        <Suspense fallback={null}>
          <EngagementStaffingDialog
            open={staffingOpen}
            onOpenChange={setStaffingOpen}
            people={detail.staffing.people}
            weeks={detail.staffing.weeks}
            undistributedHours={detail.staffing.undistributed_hours}
            categoryOrder={categoryOrder}
          />
        </Suspense>
      )}
    </div>
  );
}

function EncargoDetail({
  detail,
  meta,
  rangeMode,
  onRangeMode,
  alertWeeks,
  locale,
  onViewHoursDetail,
  onViewLaterHours,
  onViewOtherWeeks,
}: {
  detail: EngagementOverviewDetail;
  meta: EngagementOverviewMeta;
  rangeMode: EngagementRangeMode;
  onRangeMode: (mode: EngagementRangeMode) => void;
  alertWeeks: number;
  locale: string;
  onViewHoursDetail: () => void;
  onViewLaterHours: (start: string, end: string) => void;
  onViewOtherWeeks: () => void;
}) {
  const { t } = useTranslation();
  const [staffingTab, setStaffingTab] = useState<"period" | "week">("period");
  const fmt = (n: number | null | undefined) => formatHours(n, locale);
  const isMobile = useIsMobile();
  const hoursUnit = t("dashboard.encargo.units.hours");

  const { kpis, budget, breakdown, category_totals, team, staffing, expenses, approval_queue } = detail;
  const noBudget = meta.budget_status === "none" || budget.budget_hours === null;
  const consumedPercent =
    noBudget || budget.consumed_percent === null ? null : Math.round(safeNumber(budget.consumed_percent));
  const isOverBudget = budget.over_budget === true;
  const rangeLabel = `${formatDmy(meta.period_start)}–${formatDmy(meta.period_end)}`;

  const currentRatio = staffingRatioLabel(kpis.staffing.current.logged, kpis.staffing.current.assigned);
  const previousRatio = staffingRatioLabel(kpis.staffing.previous.logged, kpis.staffing.previous.assigned);

  const lastEntryLabel = formatDaysSince(kpis.last_time_entry.days);
  const lastApprovalLabel = formatDaysSince(kpis.last_approval.days);
  const formatKpiDate = (label: ReturnType<typeof formatDaysSince>) =>
    label.kind === "never"
      ? t("dashboard.encargo.kpis.never")
      : label.kind === "today"
        ? t("dashboard.encargo.kpis.today")
        : t("dashboard.encargo.kpis.daysAgo", { count: label.count });

  const groupedBreakdown = useMemo(
    () => groupBreakdownByCategory(breakdown, category_totals),
    [breakdown, category_totals],
  );
  const breakdownSum = breakdownTotals(groupedBreakdown);
  const teamRows = buildTeamRows(team);
  const currentWeek = staffing.weeks.find((w) => w.is_current);
  const categoryOrder = useMemo(() => buildCategoryOrder(category_totals, breakdown), [category_totals, breakdown]);
  const staffingView = useMemo(
    () =>
      buildStaffingView(
        staffing.people,
        staffingTab === "week" ? (currentWeek?.rows ?? []) : null,
        staffing.undistributed_hours,
        categoryOrder,
      ),
    [staffing, staffingTab, currentWeek, categoryOrder],
  );
  // CA-02: la tarjeta de la semana actual lleva el mismo rótulo fiscal que el diálogo de semanas
  // («Semana N · FY AAAA · inicio–fin», getWeekDisplayInfo), no solo «Semana actual».
  const currentWeekParts = currentWeek ? fiscalWeekParts(currentWeek.week_start, currentWeek.week_end) : null;
  const staffingTitle =
    staffingTab === "week"
      ? currentWeekParts
        ? t("dashboard.encargo.staffing.titleWeekFiscal", {
            week: currentWeekParts.week,
            fiscalYear: currentWeekParts.fiscalYear,
            start: currentWeekParts.start,
            end: currentWeekParts.end,
          })
        : t("dashboard.encargo.staffing.titleWeek")
      : rangeMode === "period"
        ? t("dashboard.encargo.staffing.titlePeriod")
        : t("dashboard.encargo.staffing.titleFull");

  // Cola de Aprobación (corrección post-ejecución #2): mismo patrón "top 5 + N más" que la
  // de dash_cartera (CarteraTab.tsx) -- "+N más" cuenta personas que quedaron fuera de las 5
  // mostradas, no líneas.
  const approvalItemsShown = approval_queue.items.slice(0, 5);
  const approvalRemaining = Math.max(approval_queue.distinct_people - approvalItemsShown.length, 0);
  const expensesPercent = Math.round(safeNumber(expenses.executed_percent));

  // Solo se llama para expenses.pending (pendiente_aprobacion | aprobado_gerente) --
  // revisado_asistente nunca llega acá, esos ítems viven en expenses.approved.
  const expenseStatusLabel = (status: ExpenseItem["status"]) =>
    status === "aprobado_gerente"
      ? t("dashboard.encargo.expenses.status.pendingAccounting")
      : t("dashboard.encargo.expenses.status.pendingManager");

  return (
    <>
      {/* Rango consultado: encargo completo o período del selector general (D28, D29) */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border border-border p-0.5" role="group">
          {(["full", "period"] as const).map((mode) => (
            <Button
              key={mode}
              size="sm"
              variant={rangeMode === mode ? "secondary" : "ghost"}
              className="h-7 text-xs"
              aria-pressed={rangeMode === mode}
              onClick={() => onRangeMode(mode)}
            >
              {t(mode === "full" ? "dashboard.encargo.range.full" : "dashboard.encargo.range.selected")}
            </Button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground font-mono">{rangeLabel}</span>
      </div>

      {meta.is_partial && (
        <div
          role="status"
          className="rounded-md border border-warning/50 bg-warning/10 p-3 text-sm flex flex-wrap items-center justify-between gap-2"
        >
          <div>
            <p className="font-medium">{t("dashboard.encargo.range.partialTitle")}</p>
            <p className="text-xs text-muted-foreground">
              {t("dashboard.encargo.range.partialBody", {
                start: formatDmy(meta.period_start),
                end: formatDmy(meta.period_end),
              })}
              {budget.remaining_hours !== null && (
                <> {t("dashboard.encargo.range.remainingBody", { hours: fmt(budget.remaining_hours) })}</>
              )}
            </p>
          </div>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onRangeMode("full")}>
            {t("dashboard.encargo.range.viewFull")}
          </Button>
        </div>
      )}

      {meta.later_hours && (
        <div
          role="status"
          className="rounded-md border border-border bg-muted/40 p-3 text-sm flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            {t("dashboard.encargo.range.laterHours", {
              hours: fmt(meta.later_hours.hours),
              date: formatDmy(meta.cumulative_through),
            })}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => onViewLaterHours(meta.later_hours!.first_date, meta.later_hours!.last_date)}
          >
            {t("dashboard.encargo.range.view")}
          </Button>
        </div>
      )}

      {/* 4 KPI cards, ninguna con montos (decisiones.md §4.1) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title={t("dashboard.encargo.kpis.staffing")}
          icon={<Users className="h-5 w-5" />}
          value={
            currentRatio.noAssignments
              ? t("dashboard.encargo.kpis.noAssignments")
              : `${currentRatio.logged}/${currentRatio.assigned}`
          }
          subtitle={`${t("dashboard.encargo.kpis.thisWeek")} · ${t("dashboard.encargo.kpis.lastWeek")}: ${
            previousRatio.noAssignments ? t("dashboard.encargo.kpis.noAssignments") : `${previousRatio.logged}/${previousRatio.assigned}`
          }`}
        />
        <StatCard
          title={t("dashboard.encargo.kpis.pendingApproval")}
          icon={<Clock className="h-5 w-5" />}
          value={`${fmt(kpis.pending_approval.last_week_hours)}${hoursUnit}`}
          subtitle={t("dashboard.encargo.kpis.pendingLastWeek")}
          footer={
            kpis.pending_approval.aged_hours > 0 ? (
              <p className="text-xs text-destructive flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" />
                {t("dashboard.encargo.kpis.agedPending", {
                  hours: fmt(kpis.pending_approval.aged_hours),
                  weeks: alertWeeks,
                })}
              </p>
            ) : undefined
          }
        />
        <StatCard
          title={t("dashboard.encargo.kpis.lastTimeEntry")}
          icon={<CalendarClock className="h-5 w-5" />}
          value={formatKpiDate(lastEntryLabel)}
        />
        <StatCard
          title={t("dashboard.encargo.kpis.lastApproval")}
          icon={<CheckCircle2 className="h-5 w-5" />}
          value={formatKpiDate(lastApprovalLabel)}
        />
      </div>

      {/* Consumo: acumulado de la OT (barra, % y saldo real) y, debajo, la ejecución del período (D22, D31) */}
      <Card className="bg-card/80 backdrop-blur-sm border-border">
        <CardContent className="pt-6 space-y-3">
          {noBudget ? (
            <p className="text-sm font-medium text-muted-foreground">{t("dashboard.encargo.noApprovedBudget")}</p>
          ) : (
            <div className="flex items-center gap-4">
              <Progress
                value={Math.min(consumedPercent ?? 0, 100)}
                className={cn(
                  "h-4 flex-1",
                  isOverBudget ? "[&>div]:bg-destructive" : (consumedPercent ?? 0) > 80 ? "[&>div]:bg-warning" : "",
                )}
              />
              <span
                className={cn(
                  "text-lg font-bold font-mono min-w-[60px] text-right",
                  isOverBudget ? "text-destructive" : (consumedPercent ?? 0) > 80 ? "text-warning" : "text-foreground",
                )}
              >
                {consumedPercent === null ? "—" : `${consumedPercent}%`}
              </span>
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-x-4 text-xs text-muted-foreground">
            <span>
              {fmt(budget.cumulative_hours)}
              {hoursUnit} {t("dashboard.encargo.cumulativeExecuted")}
            </span>
            {!noBudget && (
              <span>
                {fmt(budget.budget_hours)}
                {hoursUnit} {t("dashboard.encargo.budgeted")}
              </span>
            )}
          </div>
          {!noBudget && budget.remaining_hours !== null && (
            <p className={cn("text-xs font-medium", isOverBudget ? "text-destructive" : "text-foreground")}>
              {isOverBudget && <AlertTriangle className="h-3 w-3 inline mr-1" aria-hidden />}
              {isOverBudget ? `${t("dashboard.encargo.overBudget")} · ` : ""}
              {t("dashboard.encargo.remaining")}: {fmt(budget.remaining_hours)}
              {hoursUnit}
            </p>
          )}
          <div className="border-t border-border pt-3">
            <p className="text-xs text-muted-foreground mb-1">
              {t("dashboard.encargo.periodExecution")} · {rangeLabel}
            </p>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span>
                {t("dashboard.encargo.approved")}: <span className="font-mono">{fmt(budget.approved_hours)}</span>
              </span>
              <span className="text-warning">
                {t("dashboard.encargo.pending")}: <span className="font-mono">{fmt(budget.pending_hours)}</span>
              </span>
              <span className="font-semibold">
                {t("dashboard.encargo.executed")}: <span className="font-mono">{fmt(budget.actual_hours)}</span>
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Desglose Categoría->Actividad (2/3) + Equipo/Staffing (1/3 cada bloque, misma col) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="bg-card/80 backdrop-blur-sm border-border">
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium">{t("dashboard.encargo.categoryActivity.title")}</CardTitle>
            <Button variant="outline" size="sm" className="text-xs h-7 gap-1 shrink-0" onClick={onViewHoursDetail}>
              <Users className="h-3 w-3" />
              {t("dashboard.encargo.viewHoursDetail")}
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {groupedBreakdown.length > 0 ? (
              <>
                {meta.is_partial && (
                  <p className="px-4 pb-2 text-xs text-muted-foreground">{t("dashboard.encargo.varianceHint")}</p>
                )}
                {isMobile ? (
                  <Suspense fallback={null}>
                    <CategoryActivityCards groups={groupedBreakdown} total={breakdownSum} />
                  </Suspense>
                ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="text-xs">{t("category.name")}</TableHead>
                      <TableHead className="text-xs text-right">{t("dashboard.encargo.budget")}</TableHead>
                      <TableHead className="text-xs text-right">{t("dashboard.encargo.executed")}</TableHead>
                      <TableHead className="text-xs text-right">{t("dashboard.encargo.variance")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groupedBreakdown.map((group) => (
                      <Fragment key={group.category_id ?? "none"}>
                        <TableRow className="text-sm font-medium">
                          <TableCell className="py-2">
                            {group.category_name ?? t("dashboard.encargo.unclassified")}
                            {group.over_budget && (
                              <AlertTriangle
                                className="h-3.5 w-3.5 text-destructive inline-block ml-1.5"
                                aria-label={t("dashboard.encargo.overBudget")}
                              />
                            )}
                            {group.budget_hours === 0 && group.actual_hours > 0 && (
                              <>
                                {/* Misma alerta que el sobregiro, en amarillo: hay horas y no hay presupuesto. */}
                                <AlertTriangle
                                  className="h-3.5 w-3.5 text-warning inline-block ml-1.5"
                                  aria-label={t("dashboard.encargo.noBudget")}
                                />
                                <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                                  ({t("dashboard.encargo.noBudget")})
                                </span>
                              </>
                            )}
                          </TableCell>
                          <TableCell className="py-2 text-right font-mono">{fmt(group.budget_hours)}</TableCell>
                          <TableCell className="py-2 text-right font-mono">{fmt(group.actual_hours)}</TableCell>
                          <TableCell
                            className={cn(
                              "py-2 text-right font-mono",
                              group.variance_hours >= 0 ? "text-success" : "text-destructive",
                            )}
                          >
                            {group.variance_hours >= 0 ? "+" : ""}
                            {fmt(group.variance_hours)}
                          </TableCell>
                        </TableRow>
                        {group.activities.map((activity) => (
                          <TableRow key={activity.activity_id} className="text-sm text-muted-foreground">
                            <TableCell className="py-1.5 pl-6">{activity.activity_description ?? activity.activity_code}</TableCell>
                            <TableCell className="py-1.5 text-right font-mono">{fmt(activity.budget_hours)}</TableCell>
                            <TableCell className="py-1.5 text-right font-mono">{fmt(activity.actual_hours)}</TableCell>
                            <TableCell
                              className={cn(
                                "py-1.5 text-right font-mono",
                                activity.variance_hours >= 0 ? "text-success" : "text-destructive",
                              )}
                            >
                              {activity.variance_hours >= 0 ? "+" : ""}
                              {fmt(activity.variance_hours)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </Fragment>
                    ))}
                    <TableRow className="bg-muted/40 font-bold text-sm">
                      <TableCell className="py-2">{t("dashboard.encargo.total")}</TableCell>
                      <TableCell className="py-2 text-right font-mono">{fmt(breakdownSum.budget_hours)}</TableCell>
                      <TableCell className="py-2 text-right font-mono">{fmt(breakdownSum.actual_hours)}</TableCell>
                      <TableCell
                        className={cn(
                          "py-2 text-right font-mono",
                          breakdownSum.variance_hours >= 0 ? "text-success" : "text-destructive",
                        )}
                      >
                        {breakdownSum.variance_hours >= 0 ? "+" : ""}
                        {fmt(breakdownSum.variance_hours)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
                )}
              </>
            ) : (
              <p className="text-center text-muted-foreground py-8 text-sm">{t("dashboard.encargo.noData")}</p>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card className="bg-card/80 backdrop-blur-sm border-border">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-medium">{t("dashboard.encargo.team.title")}</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              {teamRows.map(({ role, member }) => (
                <div key={role} className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{t(TEAM_LABEL_KEY[role])}</span>
                  <span className="font-medium truncate">{member?.display_name ?? "—"}</span>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card className="bg-card/80 backdrop-blur-sm border-border">
            <CardHeader className="pb-3 space-y-2">
              <div className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium">{staffingTitle}</CardTitle>
                <Button variant="outline" size="sm" className="text-xs h-7 gap-1 shrink-0" onClick={onViewOtherWeeks}>
                  <Users className="h-3 w-3" />
                  {t("dashboard.encargo.staffing.otherWeeks")}
                </Button>
              </div>
              <div className="inline-flex self-start rounded-md border border-border p-0.5" role="tablist">
                {(["period", "week"] as const).map((tab) => (
                  <Button
                    key={tab}
                    role="tab"
                    aria-selected={staffingTab === tab}
                    size="sm"
                    variant={staffingTab === tab ? "secondary" : "ghost"}
                    className="h-6 text-xs px-2"
                    onClick={() => setStaffingTab(tab)}
                  >
                    {t(tab === "period" ? "dashboard.encargo.staffing.tabPeriod" : "dashboard.encargo.staffing.tabWeek")}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <StaffingTable view={staffingView} />
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Gastos (2/3) + Cola de Aprobación por persona (1/3) -- corrección post-ejecución #2 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="bg-card/80 backdrop-blur-sm border-border lg:col-span-2">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <Receipt className="h-4 w-4" />
            {t("dashboard.encargo.expenses.title")}
          </CardTitle>
          <p className="text-xs text-muted-foreground">{t("dashboard.encargo.expenses.amountsInBob")}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <div className="flex items-center gap-4">
              <Progress value={Math.min(expensesPercent, 100)} className={expensesPercent > 100 ? "[&>div]:bg-destructive" : undefined} />
              <span className="text-sm font-mono min-w-[48px] text-right">{expensesPercent}%</span>
            </div>
            <div className="flex justify-between text-xs text-muted-foreground mt-2">
              <span>
                {t("dashboard.encargo.expenses.executed")}: {Math.round(expenses.executed_bob)}
              </span>
              <span>
                {t("dashboard.encargo.expenses.budgeted")}: {Math.round(expenses.budget_bob)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            <div>
              <p className="font-medium mb-2">{t("dashboard.encargo.expenses.approvedRecent")}</p>
              {expenses.approved.length === 0 ? (
                <p className="text-muted-foreground text-xs">{t("dashboard.encargo.expenses.empty")}</p>
              ) : (
                <ul className="space-y-1.5">
                  {expenses.approved.map((item) => (
                    <li key={item.fre_id} className="flex justify-between gap-2 text-xs">
                      <span className="truncate">{item.description ?? formatShortDate(item.expense_date, locale)}</span>
                      <span
                        className="font-mono shrink-0"
                        title={
                          item.currency !== "BOB"
                            ? `${t("dashboard.encargo.expenses.originalAmount")}: ${item.amount} ${item.currency}`
                            : undefined
                        }
                      >
                        {Math.round(item.amount_bob)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <p className="font-medium mb-2">{t("dashboard.encargo.expenses.requests")}</p>
              {expenses.requests.length === 0 ? (
                <p className="text-muted-foreground text-xs">{t("dashboard.encargo.expenses.empty")}</p>
              ) : (
                <ul className="space-y-1.5 max-h-48 overflow-y-auto">
                  {expenses.requests.map((item) => (
                    <li key={item.fr_wo_id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate">{item.request_number ?? formatShortDate(item.submitted_at, locale)}</span>
                      <Badge variant={REQUEST_STATUS_VARIANT[item.display_status]} className="text-[10px] shrink-0">
                        {t(REQUEST_STATUS_KEY[item.display_status])}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <p className="font-medium mb-2">{t("dashboard.encargo.expenses.pendingExpenses")}</p>
              {expenses.pending.length === 0 ? (
                <p className="text-muted-foreground text-xs">{t("dashboard.encargo.expenses.empty")}</p>
              ) : (
                <ul className="space-y-1.5 max-h-48 overflow-y-auto">
                  {expenses.pending.map((item) => (
                    <li key={item.fre_id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate">{item.description ?? formatShortDate(item.expense_date, locale)}</span>
                      <Badge variant="secondary" className="text-[10px] shrink-0">
                        {expenseStatusLabel(item.status)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-card/80 backdrop-blur-sm border-border lg:col-span-1">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <Clock className="h-4 w-4" />
            {t("dashboard.encargo.approvalQueue.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {approval_queue.items.length === 0 ? (
            <p className="text-center text-muted-foreground py-8 text-xs">{t("dashboard.encargo.approvalQueue.empty")}</p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {t("dashboard.encargo.approvalQueue.summary", {
                  hours: fmt(approval_queue.total_hours),
                  people: approval_queue.distinct_people,
                })}
              </p>
              {approvalItemsShown.map((item) => {
                const severity = approvalQueueSeverity(item.alert);
                return (
                  <div key={item.staff_id} className="flex items-center justify-between p-2 rounded-md bg-muted/30">
                    <div className="text-xs font-medium truncate min-w-0">
                      {item.staff_name} · {fmt(item.hours)}{hoursUnit}
                    </div>
                    <div className="flex items-center gap-1 shrink-0 ml-2">
                      {severity === "critical" && <AlertTriangle className="h-3 w-3 text-destructive" aria-hidden />}
                      <Badge
                        variant={severity === "critical" ? "destructive" : "secondary"}
                        className="text-[10px]"
                        aria-label={severity === "critical" ? t("dashboard.encargo.approvalQueue.critical") : undefined}
                      >
                        {t("dashboard.encargo.approvalQueue.weeks", { count: item.weeks_old })}
                      </Badge>
                    </div>
                  </div>
                );
              })}
              {approvalRemaining > 0 && (
                <p className="text-[10px] text-muted-foreground text-center">
                  {t("dashboard.encargo.approvalQueue.more", { count: approvalRemaining })}
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
      </div>
    </>
  );
}
