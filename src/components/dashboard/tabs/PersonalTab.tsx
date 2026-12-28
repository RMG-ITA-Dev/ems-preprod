import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertTriangle, Briefcase, CalendarClock, Clock } from "lucide-react";
import { useDashboard } from "@/contexts/DashboardContext";
import { useAuthorization } from "@/hooks/useAuthorization";
import { usePersonalOverview } from "@/hooks/usePersonalOverview";
import { usePersonalHistory } from "@/hooks/usePersonalHistory";
import { usePersonalApprovalSummary } from "@/hooks/usePersonalApprovalSummary";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatHours } from "@/lib/formatHours";
import { timesheetWeekPath } from "@/lib/timesheetEntryWeek";
import { safeNumber } from "@/lib/queryHelpers";
import {
  toPersonalViewModel,
  buildAttentionItems,
  buildUpcomingDeadlines,
  closingEngagements,
  engagementLabel,
  formatDDMMYYYY,
  type AttentionItem,
  type DeadlineItem,
} from "./personalOverviewAggregation";
import { currentWeekHours, WEEKLY_REFERENCE_HOURS } from "./personalHoursAggregation";
import { CARD_CLASS, formatRounded } from "@/components/dashboard/personal/personalLabels";

// dash_personal (bugs/EMS/dashboard/personal/plan_v2.md §8): pestaña Personal. Tres consultas
// independientes: el panel (personal_overview_v2), el histórico y los contadores de aprobación.
// Un fallo del panel llega al TabErrorBoundary; los otros dos se quedan en su tarjeta.
// Las tarjetas pesadas se cargan aparte para mantener el chunk de la pestaña dentro del límite.

const PersonalHoursChart = lazy(() => import("@/components/dashboard/personal/PersonalHoursChart"));
const PersonalWorkloadCard = lazy(() => import("@/components/dashboard/personal/PersonalWorkloadCard"));
const PersonalComplianceCard = lazy(() => import("@/components/dashboard/personal/PersonalComplianceCard"));
const PersonalFundsCard = lazy(() => import("@/components/dashboard/personal/PersonalFundsCard"));
const PersonalHistoryCard = lazy(() => import("@/components/dashboard/personal/PersonalHistoryCard"));
const PersonalApprovalsCard = lazy(() => import("@/components/dashboard/personal/PersonalApprovalsCard"));

function Lazy({ children }: { children: ReactNode }) {
  return <Suspense fallback={<Skeleton className="h-32 w-full" />}>{children}</Suspense>;
}

export function PersonalTab() {
  const { t, i18n } = useTranslation();
  const { startDateStr, endDateStr } = useDashboard();
  const { can, status: authzStatus, permissions } = useAuthorization();
  const { data, isLoading, isError, error } = usePersonalOverview(startDateStr, endDateStr);
  const history = usePersonalHistory(startDateStr, endDateStr);
  const approvals = usePersonalApprovalSummary();
  const [attentionExpanded, setAttentionExpanded] = useState(false);

  if (isError) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error
          ? String((error as { message: unknown }).message)
          : String(error);
    throw new Error(message);
  }

  // 1113-232: registrar horas lo decide el rol a través de `timesheet.create`. Sin ese permiso
  // ningún aviso de horas aplica: se vacían las semanas de cumplimiento en un solo punto, y con
  // eso desaparecen los ítems de atención de timesheet (incluidas las semanas REJECTED, que sin
  // permiso no se pueden corregir), los vencimientos `timesheetDue` y la tarjeta de Cumplimiento.
  // Los datos no se tocan: si el rol recupera el permiso, los avisos vuelven solos.
  // Solo una denegación RESUELTA oculta los avisos. `can()` es fail-closed y devuelve false si
  // get_my_authorization_context() falla, pero la pestaña Personal sigue abierta en ese caso
  // (useDashboardAccess) y el RPC puede haber respondido: sin esta excepción, a quien sí carga
  // horas se le esconderían sus semanas rechazadas o sin enviar sin ningún error visible.
  // La excepción vale solo si NUNCA se resolvió un contexto: en TanStack v5 un refetch fallido deja
  // status "error" pero conserva los permisos en caché, y ahí la denegación sigue valiendo
  // (`permissions` es {} únicamente cuando no hay datos).
  const authzNeverResolved = authzStatus === "error" && Object.keys(permissions).length === 0;
  const canLogHours = authzNeverResolved || can("timesheet.create");

  const payload = useMemo(() => {
    const vm = toPersonalViewModel(data);
    return canLogHours ? vm : { ...vm, compliance_weeks: [], period_compliance_weeks: [] };
  }, [data, canLogHours]);
  const attentionItems = useMemo(() => buildAttentionItems(payload), [payload]);
  const deadlines = useMemo(() => buildUpcomingDeadlines(payload), [payload]);
  const closing = useMemo(() => closingEngagements(payload.assigned_engagements, payload.meta.today), [payload]);

  if (isLoading || !data) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-pulse">
        {[...Array(3)].map((_, i) => (
          <Skeleton key={i} className="h-32 w-full" />
        ))}
        <Skeleton className="h-64 w-full lg:col-span-3" />
      </div>
    );
  }

  if (!payload.meta.has_staff_record) {
    return (
      <div className="rounded-xl border border-border bg-card/50 backdrop-blur-sm p-12 text-center">
        <Briefcase className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
        <p className="text-muted-foreground">{t("dashboard.personal.empty.noStaffRecord")}</p>
      </div>
    );
  }

  const language = i18n.language;
  const loggedHours = currentWeekHours(payload.hours_chart_weeks, payload.meta.current_week_start);
  const shownAttention = attentionExpanded ? attentionItems : attentionItems.slice(0, 5);

  return (
    <div className="space-y-4">
      <div className="flex justify-end text-xs text-muted-foreground">
        <span>
          {t("dashboard.personal.header.historicalPeriod", {
            start: formatDDMMYYYY(startDateStr),
            end: formatDDMMYYYY(endDateStr),
          })}
        </span>
      </div>

      {/* Acciones que requieren atención: solo si hay alguna */}
      {attentionItems.length > 0 && (
        <Card className="border-warning/30 bg-warning/5">
          <CardContent className="py-4">
            <div className="flex items-center justify-between gap-2 mb-2">
              <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-warning" />
                {t("dashboard.personal.attention.title")}
              </p>
              {attentionItems.length > 5 && (
                <Button variant="outline" size="sm" onClick={() => setAttentionExpanded((v) => !v)}>
                  {attentionExpanded ? t("dashboard.personal.attention.showLess") : t("dashboard.personal.attention.viewAll")}
                </Button>
              )}
            </div>
            <ul className="space-y-2">
              {shownAttention.map((item, i) => (
                <AttentionRow key={`${item.kind}-${item.weekStart ?? item.code ?? i}`} item={item} t={t} />
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <Card className={CARD_CLASS}>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-2">
              <Clock className="h-4 w-4" />
              {t("dashboard.personal.kpi.thisWeek")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-bold font-mono text-foreground" title={formatHours(loggedHours, language)}>
              {t("dashboard.personal.kpi.loggedHours", { hours: formatRounded(loggedHours, language) })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("dashboard.personal.kpi.weeklyReference", { hours: WEEKLY_REFERENCE_HOURS })}
            </p>
          </CardContent>
        </Card>

        <Card className={CARD_CLASS}>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-2">
              <Briefcase className="h-4 w-4" />
              {t("dashboard.personal.closing.title")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {closing.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("dashboard.personal.closing.empty")}</p>
            ) : (
              <ul className="space-y-2">
                {closing.map((e) => (
                  <li key={e.engagement_id} data-testid="closing-engagement">
                    <p className="truncate text-sm font-semibold text-foreground" title={engagementLabel(e)}>
                      {engagementLabel(e)}
                    </p>
                    <p className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground">
                      <span>
                        {t("dashboard.personal.closing.endDate")}: {formatDDMMYYYY(e.end_date)}
                      </span>
                      <span>{t("dashboard.personal.closing.approved")}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Lazy>
          <PersonalFundsCard requests={payload.fund_requests} today={payload.meta.today} />
        </Lazy>
      </div>

      <Lazy>
        <PersonalHoursChart weeks={payload.hours_chart_weeks} />
      </Lazy>

      <Lazy>
        <PersonalWorkloadCard engagements={payload.assigned_engagements} />
      </Lazy>

      {/* Cumplimiento de timesheets (1113-232: solo para quien registra horas) */}
      {canLogHours && (
        <Lazy>
          <PersonalComplianceCard
            weeks={payload.period_compliance_weeks}
            currentWeekStart={payload.meta.current_week_start}
          />
        </Lazy>
      )}

      {/* Próximos vencimientos (1/3) y Análisis histórico (2/3) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <Card className={CARD_CLASS}>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <CalendarClock className="h-4 w-4" />
              {t("dashboard.personal.deadlines.title")}
            </CardTitle>
            <p className="text-xs text-muted-foreground">{t("dashboard.personal.header.operationalWindow")}</p>
          </CardHeader>
          <CardContent>
            {deadlines.length === 0 ? (
              <p className="text-center text-muted-foreground py-8 text-sm">{t("dashboard.personal.empty.noDeadlines")}</p>
            ) : (
              <ul className="space-y-2">
                {deadlines.map((item, i) => (
                  <DeadlineRow key={`${item.kind}-${item.date}-${item.code ?? i}`} item={item} t={t} />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="min-w-0 lg:col-span-2">
          <Lazy>
            <PersonalHistoryCard
              data={history.data}
              isLoading={history.isLoading}
              isError={history.isError}
              isFetching={history.isFetching}
              onRetry={() => void history.refetch()}
              periodStart={startDateStr}
              periodEnd={endDateStr}
            />
          </Lazy>
        </div>
      </div>

      <Suspense fallback={null}>
        <PersonalApprovalsCard data={approvals.data} isError={approvals.isError} onRetry={() => void approvals.refetch()} />
      </Suspense>
    </div>
  );
}

type T = (key: string, opts?: Record<string, unknown>) => string;

function AttentionRow({ item, t }: { item: AttentionItem; t: T }) {
  const label = attentionLabel(item, t);
  const linkTo =
    item.kind === "timesheetRejected" || item.kind === "timesheetNotSubmitted"
      ? timesheetWeekPath(item.weekStart)
      : item.fundRequestId
        ? `/fund-requests/${item.fundRequestId}/expenses`
        : undefined;

  return (
    <li className="flex items-center justify-between gap-2">
      <span className="text-sm text-foreground">{label}</span>
      {linkTo && (
        <Button variant="submit" size="sm" asChild className="shrink-0">
          <Link to={linkTo}>{t("dashboard.personal.attention.resolve")}</Link>
        </Button>
      )}
    </li>
  );
}

function attentionLabel(item: AttentionItem, t: T): string {
  switch (item.kind) {
    case "timesheetRejected":
      return t("dashboard.personal.attention.timesheetRejected", { week: formatDDMMYYYY(item.weekStart) });
    case "timesheetNotSubmitted":
      return t("dashboard.personal.attention.timesheetNotSubmitted", {
        week: formatDDMMYYYY(item.weekStart),
        hours: Math.round(safeNumber(item.hours)),
      });
    case "expenseObserved":
      return t("dashboard.personal.attention.expenseObserved", { code: item.code, count: item.count });
    case "expenseRejected":
      return t("dashboard.personal.attention.expenseRejected", { code: item.code, count: item.count });
    case "missingReceipt":
      return t("dashboard.personal.attention.missingReceipt", { code: item.code, count: item.count });
    case "fundDueToday":
      return t("dashboard.personal.attention.fundDueToday", { code: item.code });
    case "fundOverdue":
      return t("dashboard.personal.attention.fundOverdue", { code: item.code });
    case "fundDueSoon":
      return t("dashboard.personal.attention.fundDueSoon", { code: item.code, date: formatDDMMYYYY(item.date) });
    default:
      return "";
  }
}

function DeadlineRow({ item, t }: { item: DeadlineItem; t: T }) {
  const date = formatDDMMYYYY(item.date);
  let label: string;
  switch (item.kind) {
    case "timesheetDue":
      label = t("dashboard.personal.deadlines.timesheetDue", { date });
      break;
    case "fundDueToday":
      label = t("dashboard.personal.deadlines.fundDueToday");
      break;
    case "fundDueSoon":
      label = t("dashboard.personal.deadlines.fundDueSoon", { date });
      break;
    case "fundOverdue":
      label = t("dashboard.personal.deadlines.fundOverdue");
      break;
    case "assignmentStarts":
      label = t("dashboard.personal.deadlines.assignmentStarts", { code: item.code, date });
      break;
    case "assignmentEnds":
      label = t("dashboard.personal.deadlines.assignmentEnds", { code: item.code, date });
      break;
    case "expenseCorrection":
      label = t("dashboard.personal.deadlines.expenseCorrection", { code: item.code });
      break;
    default:
      label = "";
  }
  return (
    <li className="flex items-center justify-between gap-2 text-sm">
      <span>{label}</span>
      <span className="text-xs text-muted-foreground font-mono">{date}</span>
    </li>
  );
}
