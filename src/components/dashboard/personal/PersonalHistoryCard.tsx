import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";
import { formatHours, sumHours } from "@/lib/formatHours";
import { logger } from "@/lib/logger";
import { safeNumber } from "@/lib/queryHelpers";
import { exportPersonalHistory } from "@/lib/personalHistoryExport";
import { clientLabel, engagementLabel, formatDDMMYYYY } from "@/components/dashboard/tabs/personalOverviewAggregation";
import {
  ALL_PERIODS,
  DEFAULT_HISTORY_FILTERS,
  filterExpenses,
  filterHours,
  periodOptions,
  totalsByCurrency,
  type HistoryFilters,
  type HistoryGroupFilter,
  type HistoryView,
} from "@/components/dashboard/tabs/personalHistoryAggregation";
import type { PersonalHistoryPayload } from "@/components/dashboard/tabs/personalOverviewTypes";
import { CARD_CLASS, FUND_STATUS_KEY, FUNCTION_LABEL_KEY, formatRounded, fridayOf } from "./personalLabels";

// dash_personal (plan_v2.md §8.2, decisiones.md §4.2): historial propio. La tabla, los totales y el
// Excel salen de las mismas filas filtradas. Un fallo se queda dentro de esta tarjeta.

interface Props {
  data: PersonalHistoryPayload | undefined;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
  periodStart: string;
  periodEnd: string;
}

const EMPTY: PersonalHistoryPayload = {
  meta: { has_staff_record: false, history_start: "", history_end: "", through: "" },
  engagements: [],
  hours: [],
  expenses: [],
};

export default function PersonalHistoryCard({
  data,
  isLoading,
  isError,
  isFetching,
  onRetry,
  periodStart,
  periodEnd,
}: Props) {
  const { t, i18n } = useTranslation();
  const [filters, setFilters] = useState<HistoryFilters>(DEFAULT_HISTORY_FILTERS);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const exportingRef = useRef(false);
  const payload = data ?? EMPTY;

  // El período global elige otros encargos: el período interno vuelve a "todo".
  useEffect(() => {
    setFilters((f) => ({ ...f, period: ALL_PERIODS }));
  }, [periodStart, periodEnd]);

  const hourRows = useMemo(() => filterHours(payload, filters), [payload, filters]);
  const expenseRows = useMemo(() => filterExpenses(payload, filters), [payload, filters]);
  const options = useMemo(() => periodOptions(payload, filters.view), [payload, filters.view]);
  const hoursTotal = sumHours(hourRows.map((r) => r.hours));
  const amountTotals = totalsByCurrency(expenseRows);

  const rounded = (n: number) => <span title={formatHours(n, i18n.language)}>{formatRounded(n, i18n.language)}</span>;
  const periodLabel = (key: string) => {
    if (filters.view === "month") return `${key.slice(5, 7)}/${key.slice(0, 4)}`;
    const parts = fiscalWeekParts(key, fridayOf(key));
    return parts
      ? t("dashboard.personal.compliance.weekRange", { week: parts.week, start: parts.start, end: parts.end })
      : formatDDMMYYYY(key);
  };
  const statusLabel = (status: string) =>
    t(FUND_STATUS_KEY[status] ?? "dashboard.personal.funds.status.pendingApproval");

  const handleExport = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    setExportError(false);
    try {
      await exportPersonalHistory(
        hourRows.map((r) => ({
          period: periodLabel(r.period),
          code: r.engagement.engagement_code ?? "—",
          client: clientLabel(r.engagement),
          functionLabel: t(FUNCTION_LABEL_KEY[String(r.engagement.function_code)]),
          hours: r.hours,
        })),
        expenseRows.map((r) => ({
          period: periodLabel(r.period),
          date: formatDDMMYYYY(r.expense_date),
          request: r.request_number ?? "—",
          code: r.engagement.engagement_code ?? "—",
          client: clientLabel(r.engagement),
          functionLabel: t(FUNCTION_LABEL_KEY[String(r.engagement.function_code)]),
          description: r.description ?? "",
          status: statusLabel(r.status),
          currency: r.currency,
          amount: safeNumber(r.amount),
        })),
        {
          hoursSheet: t("dashboard.personal.historical.tabs.hours"),
          expensesSheet: t("dashboard.personal.historical.tabs.expenses"),
          period: t("dashboard.personal.historical.period"),
          code: t("dashboard.personal.historical.code"),
          client: t("dashboard.personal.historical.client"),
          function: t("dashboard.personal.historical.function"),
          hours: t("dashboard.personal.historical.hours"),
          date: t("dashboard.personal.historical.date"),
          request: t("dashboard.personal.historical.request"),
          description: t("dashboard.personal.historical.description"),
          status: t("dashboard.personal.historical.status"),
          amountBob: t("dashboard.personal.historical.amountBob"),
          amountUsd: t("dashboard.personal.historical.amountUsd"),
        },
        `${t("dashboard.personal.historical.filename")}.xlsx`,
      );
    } catch (error) {
      logger.error("personal history export failed", error);
      setExportError(true);
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  const exportDisabled =
    exporting || isLoading || isFetching || isError || (hourRows.length === 0 && expenseRows.length === 0);

  const toggle = <T extends string>(value: T, current: T, label: string, onSelect: () => void) => (
    <Button
      key={value}
      type="button"
      size="sm"
      variant={value === current ? "secondary" : "outline"}
      aria-pressed={value === current}
      className="h-8 px-2 text-xs"
      onClick={onSelect}
    >
      {label}
    </Button>
  );

  const emptyMessage = (kind: "hours" | "expenses") => {
    const source = kind === "hours" ? payload.hours : payload.expenses;
    const key =
      source.length > 0
        ? "dashboard.personal.historical.noResults"
        : kind === "hours"
          ? "dashboard.personal.empty.noHistorical"
          : "dashboard.personal.empty.noHistoricalExpenses";
    return <p className="py-6 text-center text-sm text-muted-foreground">{t(key)}</p>;
  };

  let body: ReactNode;
  if (isError) {
    body = (
      <div className="flex flex-wrap items-center gap-2" role="alert">
        <p className="text-sm text-destructive">{t("dashboard.personal.error.load")}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t("dashboard.personal.error.retry")}
        </Button>
      </div>
    );
  } else if (isLoading) {
    body = <Skeleton className="h-40 w-full" />;
  } else {
    body = (
      <Tabs defaultValue="hours" className="space-y-3">
        <TabsList>
          <TabsTrigger value="hours">{t("dashboard.personal.historical.tabs.hours")}</TabsTrigger>
          <TabsTrigger value="expenses">{t("dashboard.personal.historical.tabs.expenses")}</TabsTrigger>
        </TabsList>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1">
            {(["all", "administrative", "client"] as HistoryGroupFilter[]).map((group) =>
              toggle(group, filters.group, t(`dashboard.personal.group.${group}`), () =>
                setFilters((f) => ({ ...f, group })),
              ),
            )}
          </div>
          <div className="flex gap-1">
            {(["week", "month"] as HistoryView[]).map((view) =>
              toggle(
                view,
                filters.view,
                t(view === "week" ? "dashboard.personal.historical.fiscalWeek" : "dashboard.personal.historical.month"),
                () => setFilters((f) => ({ ...f, view, period: ALL_PERIODS })),
              ),
            )}
          </div>
          <select
            aria-label={t("dashboard.personal.historical.period")}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            value={filters.period}
            onChange={(e) => setFilters((f) => ({ ...f, period: e.target.value }))}
          >
            <option value={ALL_PERIODS}>{t("dashboard.personal.historical.allPeriods")}</option>
            {options.map((key) => (
              <option key={key} value={key}>
                {periodLabel(key)}
              </option>
            ))}
          </select>
          <Input
            type="search"
            className="h-8 w-full text-xs sm:w-56"
            placeholder={t("dashboard.personal.historical.search")}
            aria-label={t("dashboard.personal.historical.search")}
            value={filters.search}
            onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
          />
        </div>

        <TabsContent value="hours">
          {hourRows.length === 0 ? (
            emptyMessage("hours")
          ) : (
            <div className="max-h-96 overflow-auto">
              {/* Tarjetas (< md) */}
              <div className="md:hidden space-y-2">
                {hourRows.map((r) => (
                  <div key={`${r.period}:${r.engagement.engagement_id}`} className="rounded-md border border-border p-2 text-xs">
                    <p className="font-medium">{engagementLabel(r.engagement)}</p>
                    <div className="flex justify-between gap-2 text-muted-foreground">
                      <span>{periodLabel(r.period)}</span>
                      <span className="font-mono text-foreground">{rounded(r.hours)}</span>
                    </div>
                  </div>
                ))}
                <div className="flex justify-between px-2 text-xs font-medium">
                  <span>{t("dashboard.personal.historical.total")}</span>
                  <span className="font-mono">{rounded(hoursTotal)}</span>
                </div>
              </div>
              <Table containerClassName="hidden md:block">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-xs">{t("dashboard.personal.historical.period")}</TableHead>
                    <TableHead className="text-xs">{t("dashboard.personal.historical.code")}</TableHead>
                    <TableHead className="text-xs">{t("dashboard.personal.historical.client")}</TableHead>
                    <TableHead className="text-xs text-right">{t("dashboard.personal.historical.hours")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {hourRows.map((r) => (
                    <TableRow key={`${r.period}:${r.engagement.engagement_id}`} className="text-xs">
                      <TableCell className="py-1.5">{periodLabel(r.period)}</TableCell>
                      <TableCell className="py-1.5 whitespace-nowrap">{r.engagement.engagement_code ?? "—"}</TableCell>
                      <TableCell className="py-1.5" title={engagementLabel(r.engagement)}>
                        {clientLabel(r.engagement)}
                      </TableCell>
                      <TableCell className="py-1.5 text-right font-mono">{rounded(r.hours)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow className="text-xs" data-testid="history-hours-total">
                    <TableCell colSpan={3}>{t("dashboard.personal.historical.total")}</TableCell>
                    <TableCell className="text-right font-mono">{rounded(hoursTotal)}</TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="expenses">
          {expenseRows.length === 0 ? (
            emptyMessage("expenses")
          ) : (
            <div className="max-h-96 overflow-auto">
              {/* Tarjetas (< md) */}
              <div className="md:hidden space-y-2">
                {expenseRows.map((r) => (
                  <div key={r.fre_id} className="rounded-md border border-border p-2 text-xs">
                    <p className="font-medium">{engagementLabel(r.engagement)}</p>
                    <div className="flex flex-wrap justify-between gap-x-2 text-muted-foreground">
                      <span>
                        {formatDDMMYYYY(r.expense_date)} · {r.request_number ?? "—"}
                      </span>
                      <span>{statusLabel(r.status)}</span>
                    </div>
                    {r.description && <p className="text-muted-foreground">{r.description}</p>}
                    <p className="text-right font-mono">
                      {t(`dashboard.personal.historical.${r.currency === "BOB" ? "amountBob" : "amountUsd"}`)}: {rounded(safeNumber(r.amount))}
                    </p>
                  </div>
                ))}
                {(["BOB", "USD"] as const).map((currency) => (
                  <div key={currency} className="flex justify-between px-2 text-xs font-medium">
                    <span>
                      {t("dashboard.personal.historical.total")} {currency}
                    </span>
                    <span className="font-mono">{rounded(amountTotals[currency])}</span>
                  </div>
                ))}
              </div>
              <Table containerClassName="hidden md:block">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-xs">{t("dashboard.personal.historical.date")}</TableHead>
                    <TableHead className="text-xs">{t("dashboard.personal.historical.request")}</TableHead>
                    <TableHead className="text-xs">{t("dashboard.personal.historical.client")}</TableHead>
                    <TableHead className="text-xs">{t("dashboard.personal.historical.status")}</TableHead>
                    <TableHead className="text-xs text-right">{t("dashboard.personal.historical.amountBob")}</TableHead>
                    <TableHead className="text-xs text-right">{t("dashboard.personal.historical.amountUsd")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {expenseRows.map((r) => (
                    <TableRow key={r.fre_id} className="text-xs">
                      <TableCell className="py-1.5 whitespace-nowrap">{formatDDMMYYYY(r.expense_date)}</TableCell>
                      <TableCell className="py-1.5">
                        <span className="block whitespace-nowrap">{r.request_number ?? "—"}</span>
                        {r.description && <span className="block text-muted-foreground">{r.description}</span>}
                      </TableCell>
                      <TableCell className="py-1.5">{engagementLabel(r.engagement)}</TableCell>
                      <TableCell className="py-1.5">{statusLabel(r.status)}</TableCell>
                      <TableCell className="py-1.5 text-right font-mono">
                        {r.currency === "BOB" ? rounded(safeNumber(r.amount)) : ""}
                      </TableCell>
                      <TableCell className="py-1.5 text-right font-mono">
                        {r.currency === "USD" ? rounded(safeNumber(r.amount)) : ""}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow className="text-xs" data-testid="history-expenses-total">
                    <TableCell colSpan={4}>{t("dashboard.personal.historical.total")}</TableCell>
                    <TableCell className="text-right font-mono">{rounded(amountTotals.BOB)}</TableCell>
                    <TableCell className="text-right font-mono">{rounded(amountTotals.USD)}</TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>
    );
  }

  return (
    <Card className={CARD_CLASS}>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-sm font-medium">{t("dashboard.personal.historical.title")}</CardTitle>
        <Button variant="outline" size="sm" onClick={handleExport} disabled={exportDisabled}>
          <Download className="mr-1 h-4 w-4" />
          {t("dashboard.personal.historical.export")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {exportError && (
          <p className="text-sm text-destructive" role="alert">
            {t("dashboard.personal.historical.exportError")}
          </p>
        )}
        {body}
      </CardContent>
    </Card>
  );
}
