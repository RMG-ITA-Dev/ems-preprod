import { useState, useMemo, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ChevronDown, Download, AlertTriangle } from "lucide-react";
import { useEngagementHoursDetail } from "@/hooks/useEngagementHoursDetail";
import { useQueryClient } from "@tanstack/react-query";
import { HoursExportAccessDeniedError, useEngagementHoursExport } from "@/hooks/useEngagementHoursExport";
import { useIsMobile } from "@/hooks/useMobile";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatHours, sumHours } from "@/lib/formatHours";
import { formatDmy } from "@/components/dashboard/tabs/encargoOverviewAggregation";
import {
  activityLabel,
  groupByCategory,
  reportTotals,
  toReportRows,
  type StaffHoursReportRow,
} from "@/lib/encargoHoursDetailExport";
import { downloadHoursReport, type ReportT } from "@/lib/encargoHoursReportXlsx";

// 261215-horas_usadas (plan_v2 §5, §7.3, §8): el detalle abre con TODO el rango recibido (el
// efectivo de Encargo, o las fechas de «Ver» de las horas posteriores, D41) y lee UN solo RPC
// (engagement_hours_detail) bajo demanda. Se retiran el año/semana propios y «Solo última
// semana»: los filtros son nombre, categoría, actividad, FY y semana fiscal. Rechazadas se
// muestran aparte y no suman; las enviadas sin línea (D37) van en un aviso plegable sobre la tabla.

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  engagementId: string | null;
  engagementCode: string;
  start: string | null;
  end: string | null;
}

// Orden: por categoría (orden del desglose) y por nombre dentro de cada una. Cada selector muestra
// el NOMBRE del filtro mientras no haya selección (la lista conserva «Todos»). «Exportar Excel»
// pide el RPC engagement_hours_export al pulsar y descarga el reporte completo del rango.
const ALL = "__all__";

export function StaffHoursDetailDialog({ open, onOpenChange, engagementId, engagementCode, start, end }: Props) {
  const { t, i18n } = useTranslation();
  const fmt = (n: number) => formatHours(n, i18n.language);
  const [selectedCategories, setSelectedCategories] = useState<Set<string>>(new Set());
  const [nameFilter, setNameFilter] = useState("");
  const [activityFilter, setActivityFilter] = useState(ALL);
  const [yearFilter, setYearFilter] = useState(ALL);
  const [weekFilter, setWeekFilter] = useState(ALL);

  const { data, isLoading, isError, refetch } = useEngagementHoursDetail(engagementId, start, end, open);
  const exportReport = useEngagementHoursExport();
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();

  // Pérdida de acceso con el diálogo abierto (detalle o exportación con selected_accessible=false):
  // se cierra y se invalida la pestaña para que EncargoTab limpie la selección y muestre su aviso.
  const handleAccessLost = useCallback(() => {
    onOpenChange(false);
    void queryClient.invalidateQueries({ queryKey: ["dashboard", "encargo"] });
  }, [onOpenChange, queryClient]);
  useEffect(() => {
    if (open && data?.meta.selected_accessible === false) handleAccessLost();
  }, [open, data, handleAccessLost]);

  const rows = useMemo(
    () => toReportRows(data?.rows ?? [], t("dashboard.encargo.unclassified")),
    [data?.rows, t],
  );

  // Todos los filtros vuelven a «todo» al cerrar: la próxima apertura parte del rango completo.
  useEffect(() => {
    if (!open) {
      setSelectedCategories(new Set());
      setNameFilter("");
      setActivityFilter(ALL);
      setYearFilter(ALL);
      setWeekFilter(ALL);
    }
  }, [open]);

  const categoryOptions = useMemo(() => Array.from(new Set(rows.map((r) => r.categoryName))), [rows]);
  const activityOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of rows) if (r.activityId && !seen.has(r.activityId)) seen.set(r.activityId, activityLabel(r));
    return Array.from(seen.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const yearOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.fiscalYear).filter((y): y is number => y !== null))).sort((a, b) => a - b),
    [rows],
  );
  const weekOptions = useMemo(() => {
    const seen = new Map<string, StaffHoursReportRow>();
    for (const r of rows) {
      if (r.weekNumber === null) continue;
      if (yearFilter !== ALL && String(r.fiscalYear) !== yearFilter) continue;
      if (!seen.has(r.weekStart)) seen.set(r.weekStart, r);
    }
    return Array.from(seen.values()).sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  }, [rows, yearFilter]);

  function toggleCategory(cat: string) {
    setSelectedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  }

  function handleYearChange(value: string) {
    setYearFilter(value);
    if (weekFilter !== ALL) {
      const stillThere = rows.some(
        (r) => r.weekStart === weekFilter && (value === ALL || String(r.fiscalYear) === value),
      );
      if (!stillThere) setWeekFilter(ALL);
    }
  }

  const categoryLabel =
    selectedCategories.size === 0
      ? t("dashboard.encargo.hoursDetail.category")
      : selectedCategories.size === 1
        ? [...selectedCategories][0]
        : t("dashboard.encargo.hoursDetail.nCategoriesSelected", { count: selectedCategories.size });

  // Texto del selector: el NOMBRE del filtro sin selección, la opción elegida con ella. Se pasa
  // siempre explícito a SelectValue (alternarlo con el texto automático de Radix deja el selector vacío).
  const activityDisplay =
    activityFilter === ALL
      ? t("dashboard.encargo.hoursDetail.activity")
      : (activityOptions.find(([id]) => id === activityFilter)?.[1] ?? t("dashboard.encargo.hoursDetail.activity"));
  const yearDisplay = yearFilter === ALL ? t("dashboard.encargo.hoursDetail.fiscalYear") : `FY ${yearFilter}`;
  const pickedWeek = weekOptions.find((r) => r.weekStart === weekFilter);
  const weekDisplay =
    weekFilter === ALL || !pickedWeek
      ? t("dashboard.encargo.hoursDetail.week")
      : `${pickedWeek.weekNumber} · FY ${pickedWeek.fiscalYear}`;

  const filtered = useMemo(() => {
    const q = nameFilter.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (selectedCategories.size === 0 || selectedCategories.has(r.categoryName)) &&
        (q === "" || r.staffName.toLowerCase().includes(q)) &&
        (activityFilter === ALL || r.activityId === activityFilter) &&
        (yearFilter === ALL || String(r.fiscalYear) === yearFilter) &&
        (weekFilter === ALL || r.weekStart === weekFilter),
    );
  }, [rows, selectedCategories, nameFilter, activityFilter, yearFilter, weekFilter]);

  const totals = useMemo(() => reportTotals(filtered), [filtered]);
  const inconsistencies = data?.inconsistencies ?? [];
  const inconsistentHours = sumHours(inconsistencies.map((i) => i.hours));
  const loadFailed = isError;

  async function handleExport() {
    if (isLoading || loadFailed || exportReport.isPending || !engagementId || !start || !end) return;
    // Las cadenas del Excel viven en dashboard.encargo.hoursDetail.report.* y siguen el idioma activo.
    const reportT: ReportT = (key, vars) => t(`dashboard.encargo.hoursDetail.report.${key}`, vars);
    try {
      const payload = await exportReport.mutateAsync({ engagementId, start, end });
      await downloadHoursReport(payload, reportT, i18n.language);
    } catch (err) {
      if (err instanceof HoursExportAccessDeniedError) {
        handleAccessLost();
        return;
      }
      toast.error(t("dashboard.encargo.hoursDetail.exportError"));
    }
  }

  const numCell = "py-2 text-right font-mono";

  // Vista móvil (< md): tarjetas con los mismos números que la tabla de nueve columnas, con el
  // subtotal por categoría y el TOTAL como tarjetas finales (AGENTS.md; review.md it.5 R5-02).
  const hours = (label: string, value: number, className = "") => (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`font-mono ${className}`}>{fmt(value)}</dd>
    </div>
  );
  const hoursGrid = (v: { approved: number; pending: number; rejected: number; executed: number }) => (
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
      {hours(t("dashboard.encargo.approved"), v.approved)}
      {hours(t("dashboard.encargo.pending"), v.pending)}
      {hours(t("dashboard.encargo.rejected"), v.rejected, "text-muted-foreground")}
      {hours(t("dashboard.encargo.executed"), v.executed, "font-semibold")}
    </dl>
  );
  const mobileView = isLoading ? (
    <div className="space-y-2">
      {[...Array(3)].map((_, i) => (
        <Skeleton key={i} className="h-24 w-full" />
      ))}
    </div>
  ) : loadFailed ? (
    <div className="text-center py-6">
      <p className="text-sm text-destructive mb-2">{t("dashboard.encargo.hoursDetail.loadError")}</p>
      <Button variant="outline" size="sm" onClick={() => void refetch()}>
        {t("dashboard.encargo.hoursDetail.retry")}
      </Button>
    </div>
  ) : filtered.length === 0 ? (
    <p className="text-center text-muted-foreground py-6 text-sm">{t("dashboard.encargo.hoursDetail.noData")}</p>
  ) : (
    <div className="space-y-2" data-testid="hours-detail-cards">
      {groupByCategory(filtered).flatMap((group) => [
        ...group.rows.map((row, idx) => (
          <div key={`${row.staffId}_${row.activityId}_${row.weekStart}_${idx}`} className="rounded-md border border-border p-3 text-sm">
            <div className="font-medium">{row.staffName}</div>
            {row.isPartnerExec && row.ownCategoryName && row.ownCategoryName !== row.categoryName && (
              <div className="text-xs text-muted-foreground">
                {t("dashboard.encargo.partnerCategoryHint", { category: row.ownCategoryName })}
              </div>
            )}
            <div className="text-xs text-muted-foreground">
              {row.categoryName} · {activityLabel(row)}
            </div>
            <div className="text-xs text-muted-foreground">
              {t("dashboard.encargo.hoursDetail.fiscalYear")} {row.fiscalYear ?? "—"} · {t("dashboard.encargo.hoursDetail.week")}{" "}
              {row.weekNumber ?? "—"}
            </div>
            {hoursGrid({ approved: row.approvedHours, pending: row.pendingHours, rejected: row.rejectedHours, executed: row.executedHours })}
          </div>
        )),
        <div key={`subtotal-${group.categoryName}`} className="rounded-md bg-muted/40 p-3 text-sm font-semibold">
          {group.categoryName} — {t("dashboard.encargo.hoursDetail.subtotal")}
          {hoursGrid({ approved: group.approvedSubtotal, pending: group.pendingSubtotal, rejected: group.rejectedSubtotal, executed: group.executedSubtotal })}
        </div>,
      ])}
      <div className="rounded-md bg-muted/70 p-3 text-sm font-bold border-t-4 border-border">
        {t("dashboard.encargo.hoursDetail.grandTotal")}
        {hoursGrid(totals)}
      </div>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{t("dashboard.encargo.hoursDetail.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("dashboard.encargo.hoursDetail.description")}</DialogDescription>
        </DialogHeader>

        <p className="text-xs text-muted-foreground">
          {t("dashboard.encargo.hoursDetail.period")}: {formatDmy(start)}–{formatDmy(end)}
        </p>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 pt-1">
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className="w-full sm:w-44 justify-between font-normal"
                aria-label={t("dashboard.encargo.hoursDetail.filterByCategory")}
              >
                <span className="truncate">{categoryLabel}</span>
                <ChevronDown className="ml-1 h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-52 p-2" align="start">
              <div className="flex items-center gap-2 py-1.5 px-2 rounded hover:bg-muted">
                <Checkbox
                  id="cat-filter-all"
                  checked={selectedCategories.size === 0}
                  onCheckedChange={() => setSelectedCategories(new Set())}
                />
                <label htmlFor="cat-filter-all" className="text-sm cursor-pointer flex-1 select-none">
                  {t("dashboard.encargo.hoursDetail.all")}
                </label>
              </div>
              {categoryOptions.map((cat) => (
                <div key={cat} className="flex items-center gap-2 py-1.5 px-2 rounded hover:bg-muted">
                  <Checkbox
                    id={`cat-filter-${cat}`}
                    checked={selectedCategories.has(cat)}
                    onCheckedChange={() => toggleCategory(cat)}
                  />
                  <label htmlFor={`cat-filter-${cat}`} className="text-sm cursor-pointer flex-1 select-none">
                    {cat}
                  </label>
                </div>
              ))}
            </PopoverContent>
          </Popover>

          <Select value={activityFilter} onValueChange={setActivityFilter}>
            <SelectTrigger className="w-full sm:w-44" aria-label={t("dashboard.encargo.hoursDetail.filterByActivity")}>
              <SelectValue placeholder={t("dashboard.encargo.hoursDetail.activity")}>{activityDisplay}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("dashboard.encargo.hoursDetail.all")}</SelectItem>
              {activityOptions.map(([id, label]) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={yearFilter} onValueChange={handleYearChange}>
            <SelectTrigger className="w-full sm:w-28" aria-label={t("dashboard.encargo.hoursDetail.fiscalYear")}>
              <SelectValue placeholder={t("dashboard.encargo.hoursDetail.fiscalYear")}>{yearDisplay}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("dashboard.encargo.hoursDetail.all")}</SelectItem>
              {yearOptions.map((year) => (
                <SelectItem key={year} value={String(year)}>
                  FY {year}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={weekFilter} onValueChange={setWeekFilter}>
            <SelectTrigger className="w-full sm:w-32" aria-label={t("dashboard.encargo.hoursDetail.filterByWeek")}>
              <SelectValue placeholder={t("dashboard.encargo.hoursDetail.week")}>{weekDisplay}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("dashboard.encargo.hoursDetail.all")}</SelectItem>
              {weekOptions.map((r) => (
                <SelectItem key={r.weekStart} value={r.weekStart}>
                  {r.weekNumber} · FY {r.fiscalYear}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Input
            className="w-full sm:flex-1 sm:min-w-40"
            placeholder={t("dashboard.encargo.hoursDetail.filterByStaff")}
            value={nameFilter}
            onChange={(e) => setNameFilter(e.target.value)}
          />

          <Button
            variant="outline"
            size="sm"
            className="gap-1 shrink-0 sm:ml-auto"
            onClick={handleExport}
            disabled={isLoading || loadFailed || exportReport.isPending}
          >
            <Download className="h-4 w-4" />
            {t("dashboard.encargo.hoursDetail.exportExcel")}
          </Button>
        </div>

        {/* D37: horas enviadas sin línea de aprobación -- no suman; se listan para revisión */}
        {inconsistencies.length > 0 && (
          <details className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
            <summary className="cursor-pointer flex items-center gap-2 font-medium">
              <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
              {t("dashboard.encargo.hoursDetail.inconsistencies", { hours: fmt(inconsistentHours) })}
            </summary>
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {inconsistencies.map((item, i) => (
                <li key={`${item.staff_name}-${item.date_worked}-${item.activity_code}-${i}`}>
                  {item.staff_name} · {item.activity_code ?? "—"} · {formatDmy(item.date_worked)} · {fmt(item.hours)}
                </li>
              ))}
            </ul>
          </details>
        )}

        {/* Table */}
        <div className="flex-1 overflow-auto mt-2">
          {isMobile ? (
            mobileView
          ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("dashboard.encargo.hoursDetail.staffName")}</TableHead>
                <TableHead>{t("dashboard.encargo.hoursDetail.category")}</TableHead>
                <TableHead>{t("dashboard.encargo.hoursDetail.activity")}</TableHead>
                <TableHead className="text-right">{t("dashboard.encargo.hoursDetail.fiscalYear")}</TableHead>
                <TableHead className="text-right">{t("dashboard.encargo.hoursDetail.week")}</TableHead>
                <TableHead className="text-right">{t("dashboard.encargo.approved")}</TableHead>
                <TableHead className="text-right">{t("dashboard.encargo.pending")}</TableHead>
                <TableHead className="text-right">{t("dashboard.encargo.rejected")}</TableHead>
                <TableHead className="text-right">{t("dashboard.encargo.executed")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                [...Array(5)].map((_, i) => (
                  <TableRow key={i}>
                    {[...Array(9)].map((__, j) => (
                      <TableCell key={j}>
                        <Skeleton className="h-4 w-full" />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : loadFailed ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-6">
                    <p className="text-sm text-destructive mb-2">{t("dashboard.encargo.hoursDetail.loadError")}</p>
                    <Button variant="outline" size="sm" onClick={() => void refetch()}>
                      {t("dashboard.encargo.hoursDetail.retry")}
                    </Button>
                  </TableCell>
                </TableRow>
              ) : filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center text-muted-foreground py-6">
                    {t("dashboard.encargo.hoursDetail.noData")}
                  </TableCell>
                </TableRow>
              ) : (
                <>
                  {groupByCategory(filtered).flatMap((group) => [
                    ...group.rows.map((row, idx) => (
                      <TableRow key={`${row.staffId}_${row.activityId}_${row.weekStart}_${idx}`} className="text-sm">
                        <TableCell className="py-2">
                          <div>{row.staffName}</div>
                          {row.isPartnerExec && row.ownCategoryName && row.ownCategoryName !== row.categoryName && (
                            <div className="text-xs text-muted-foreground">
                              {t("dashboard.encargo.partnerCategoryHint", { category: row.ownCategoryName })}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="py-2">{row.categoryName}</TableCell>
                        <TableCell className="py-2">{activityLabel(row)}</TableCell>
                        <TableCell className={numCell}>{row.fiscalYear ?? "—"}</TableCell>
                        <TableCell className={numCell}>{row.weekNumber ?? "—"}</TableCell>
                        <TableCell className={numCell}>{fmt(row.approvedHours)}</TableCell>
                        <TableCell className={numCell}>{fmt(row.pendingHours)}</TableCell>
                        <TableCell className={`${numCell} text-muted-foreground`}>{fmt(row.rejectedHours)}</TableCell>
                        <TableCell className={`${numCell} font-semibold`}>{fmt(row.executedHours)}</TableCell>
                      </TableRow>
                    )),
                    <TableRow key={`subtotal-${group.categoryName}`} className="bg-muted/40 font-semibold text-sm">
                      <TableCell className="py-2" />
                      <TableCell className="py-2" colSpan={2}>
                        {group.categoryName} — {t("dashboard.encargo.hoursDetail.subtotal")}
                      </TableCell>
                      <TableCell className={numCell}>—</TableCell>
                      <TableCell className={numCell}>—</TableCell>
                      <TableCell className={numCell}>{fmt(group.approvedSubtotal)}</TableCell>
                      <TableCell className={numCell}>{fmt(group.pendingSubtotal)}</TableCell>
                      <TableCell className={numCell}>{fmt(group.rejectedSubtotal)}</TableCell>
                      <TableCell className={numCell}>{fmt(group.executedSubtotal)}</TableCell>
                    </TableRow>,
                  ])}
                  <TableRow className="bg-muted/70 font-bold text-sm border-t-4 border-border">
                    <TableCell className="py-2" />
                    <TableCell className="py-2" colSpan={2}>
                      {t("dashboard.encargo.hoursDetail.grandTotal")}
                    </TableCell>
                    <TableCell className={numCell}>—</TableCell>
                    <TableCell className={numCell}>—</TableCell>
                    <TableCell className={numCell}>{fmt(totals.approved)}</TableCell>
                    <TableCell className={numCell}>{fmt(totals.pending)}</TableCell>
                    <TableCell className={numCell}>{fmt(totals.rejected)}</TableCell>
                    <TableCell className={numCell}>{fmt(totals.executed)}</TableCell>
                  </TableRow>
                </>
              )}
            </TableBody>
          </Table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
