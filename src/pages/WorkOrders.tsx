import { useState, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, Search, Sun, Snowflake, ArrowUpDown, ArrowUp, ArrowDown, Filter, ChevronDown } from "lucide-react";
import { useWorkOrders, WorkOrder } from "@/hooks/useEmsData";
import { useAuthorization } from "@/hooks/useAuthorization";
import { distinctStaffOptions, staffDisplayLabel } from "@/lib/staffFilterOptions";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableTopScrollbar } from "@/components/ui/table-top-scrollbar";
import { Badge } from "@/components/ui/badge";
import { badgeVariants } from "@/components/ui/badge-variants";
import { Card, CardContent } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { grossCents } from "@/lib/paymentMath.mjs";
import { normalizeTaxRate } from "@/lib/taxRate";
import { useIsMobile } from "@/hooks/useMobile";
import {
  DEFAULT_WO_STATUS_FILTER,
  STATUS_FILTER_I18N_KEY,
  STATUS_FILTER_OPTIONS,
  classifyWorkOrderApproval,
  classifyWorkOrderListStatus,
  matchesWorkOrderStatusFilter,
  normalizeStatusParam,
  workOrderTrackStates,
  type PartnerTrackState,
  type RiskTrackState,
  type WorkOrderApprovalStatus,
  type WorkOrderStatusFilter,
} from "@/lib/workOrderListStatus";

// BUG 1112-229: el punto y la etiqueta del chip «Estado» salen de la aprobación derivada
// (Socio + Riesgos), no de `approval_status` crudo. Mismos colores que antes: la leyenda sigue valiendo.
const approvalDotColors: Record<WorkOrderApprovalStatus, string> = {
  draft: "bg-warning",
  pending_partner: "bg-info",
  pending_risk: "bg-info",
  pending_both: "bg-info",
  approved: "bg-success",
  rejected: "bg-destructive",
};

type TrackState = PartnerTrackState | RiskTrackState;

const trackI18nKey: Record<TrackState, string> = {
  approved: "workOrders.trackApproved",
  emergency: "workOrders.trackEmergency",
  rejected: "workOrders.trackRejected",
  pending: "workOrders.trackPending",
};

const trackTextColor: Record<TrackState, string> = {
  approved: "text-success",
  emergency: "text-warning",
  rejected: "text-destructive",
  pending: "text-muted-foreground",
};

// Bug 0722-158: la etiqueta corta va en el chip; el nombre completo, en el title.
type StaffRef = { short_name?: string | null; first_name?: string | null; last_name?: string | null } | null | undefined;

const staffFullName = (person: StaffRef) =>
  person ? `${person.first_name || ""} ${person.last_name || ""}`.trim() : "-";

const staffLabel = (person: StaffRef) => (person ? person.short_name || staffFullName(person) : "-");

type SortDirection = "asc" | "desc" | null;
type SortColumn = "code" | "name" | "client" | "partner" | "manager" | "hours" | "standardFee" | "realization" | "adjustedFee" | "expenses" | "totalNoVAT" | "totalVAT" | null;

const WorkOrders = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // dash_socio: deep-link desde KPI 5 del tablero de Socio -- /work-orders?status=Pending_Approval.
  // FEAT 1105-219: sin ?status= abre en "No finalizadas"; Pending_Approval queda como alias crudo.
  const [searchParams] = useSearchParams();
  const { data: workOrders, isLoading } = useWorkOrders();
  // BUG 1118-240: Socio/Gerente ofrecen solo a quienes figuran en las OT cargadas (antes de pestaña de
  // moneda, búsqueda y filtros), no el directorio completo de la categoría.
  const notAvailable = t("common.notAvailable");
  const partnerOptions = useMemo(
    () =>
      distinctStaffOptions(
        workOrders,
        (wo) => wo.engagement?.partner_id,
        (wo) => staffDisplayLabel(wo.engagement?.partner, ""),
        notAvailable,
      ),
    [workOrders, notAvailable],
  );
  const managerOptions = useMemo(
    () =>
      distinctStaffOptions(
        workOrders,
        (wo) => wo.engagement?.manager_id,
        (wo) => staffDisplayLabel(wo.engagement?.manager, ""),
        notAvailable,
      ),
    [workOrders, notAvailable],
  );
  const { can } = useAuthorization();
  const canCreate = can("work_order.create");

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<WorkOrderStatusFilter>(() =>
    normalizeStatusParam(searchParams.get("status")),
  );
  const [partnerFilter, setPartnerFilter] = useState<string>("all");
  const [managerFilter, setManagerFilter] = useState<string>("all");
  const [currencyTab, setCurrencyTab] = useState<"BOB" | "USD" | "USDT">("BOB");
  const [sortColumn, setSortColumn] = useState<SortColumn>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>(null);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const isMobile = useIsMobile();
  // Bug 0722-158: el scroller real es el div interno de <Table>.
  const tableScrollRef = useRef<HTMLDivElement>(null);
  
  // Filter popover states
  const [partnerFilterOpen, setPartnerFilterOpen] = useState(false);
  const [managerFilterOpen, setManagerFilterOpen] = useState(false);

  const toggleRowExpanded = (id: string) => {
    const newExpanded = new Set(expandedRows);
    if (newExpanded.has(id)) {
      newExpanded.delete(id);
    } else {
      newExpanded.add(id);
    }
    setExpandedRows(newExpanded);
  };

  const formatCurrency = (amount: number) => {
    const rounded = Math.round(amount);
    return currencyTab === "BOB" 
      ? rounded.toLocaleString("es-BO", { maximumFractionDigits: 0 })
      : rounded.toLocaleString("en-US", { maximumFractionDigits: 0 });
  };

  const calculateTotals = (wo: WorkOrder) => {
    const totalHours = wo.budget_lines?.reduce(
      (sum, bl) => sum + Number(bl.budgeted_hours), 0
    ) || 0;
    
    const standardFee = wo.budget_lines?.reduce(
      (sum, bl) => sum + Number(bl.budgeted_hours) * Number(bl.standard_rate), 0
    ) || 0;
    
    const adjustment = Number(wo.adjustment_amount) || 0;
    const adjustedFee = standardFee + adjustment;
    const realizationPercent = standardFee > 0 ? (adjustedFee / standardFee) * 100 : 100;
    
    const totalExpenses = wo.expense_budget?.reduce(
      (sum, exp) => sum + Number(exp.budgeted_amount), 0
    ) || 0;
    
    const totalWithoutVAT = adjustedFee + totalExpenses;
    const taxRate = normalizeTaxRate(wo.tax_rate);
    const totalWithVAT = Number(grossCents(totalWithoutVAT.toFixed(4), taxRate.toFixed(4))) / 100;

    return { totalHours, standardFee, realizationPercent, adjustedFee, totalExpenses, totalWithoutVAT, totalWithVAT };
  };

  const handleSort = (column: SortColumn) => {
    if (sortColumn === column) {
      if (sortDirection === "asc") {
        setSortDirection("desc");
      } else if (sortDirection === "desc") {
        setSortColumn(null);
        setSortDirection(null);
      }
    } else {
      setSortColumn(column);
      setSortDirection("asc");
    }
  };

  const getSortIcon = (column: SortColumn) => {
    if (sortColumn !== column) {
      return <ArrowUpDown className="h-3 w-3 opacity-50" />;
    }
    if (sortDirection === "asc") {
      return <ArrowUp className="h-3 w-3 text-accent" />;
    }
    return <ArrowDown className="h-3 w-3 text-accent" />;
  };

  // Filter and sort work orders
  const filteredWorkOrders = useMemo(() => {
    let result = workOrders?.filter((wo) => {
      // Currency filter (tab)
      if (wo.currency !== currencyTab) return false;

      const matchesSearch =
        !searchQuery ||
        wo.engagement?.engagement_name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        wo.engagement?.engagement_code?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        wo.engagement?.client?.client_legal_name?.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesStatus = matchesWorkOrderStatusFilter(wo, statusFilter);
      const matchesPartner = partnerFilter === "all" || wo.engagement?.partner_id === partnerFilter;
      const matchesManager = managerFilter === "all" || wo.engagement?.manager_id === managerFilter;

      return matchesSearch && matchesStatus && matchesPartner && matchesManager;
    }) || [];

    // Apply sorting
    if (sortColumn && sortDirection) {
      result = [...result].sort((a, b) => {
        const totalsA = calculateTotals(a);
        const totalsB = calculateTotals(b);
        let comparison = 0;

        switch (sortColumn) {
          case "code":
            comparison = (a.engagement?.engagement_code || "").localeCompare(b.engagement?.engagement_code || "");
            break;
          case "name":
            comparison = (a.engagement?.engagement_name || "").localeCompare(b.engagement?.engagement_name || "");
            break;
          case "client":
            comparison = (a.engagement?.client?.client_legal_name || "").localeCompare(b.engagement?.client?.client_legal_name || "");
            break;
          case "partner": {
            const pA = a.engagement?.partner?.short_name || `${a.engagement?.partner?.first_name || ""} ${a.engagement?.partner?.last_name || ""}`;
            const pB = b.engagement?.partner?.short_name || `${b.engagement?.partner?.first_name || ""} ${b.engagement?.partner?.last_name || ""}`;
            comparison = pA.localeCompare(pB);
            break;
          }
          case "manager": {
            const mA = a.engagement?.manager?.short_name || `${a.engagement?.manager?.first_name || ""} ${a.engagement?.manager?.last_name || ""}`;
            const mB = b.engagement?.manager?.short_name || `${b.engagement?.manager?.first_name || ""} ${b.engagement?.manager?.last_name || ""}`;
            comparison = mA.localeCompare(mB);
            break;
          }
          case "hours":
            comparison = totalsA.totalHours - totalsB.totalHours;
            break;
          case "standardFee":
            comparison = totalsA.standardFee - totalsB.standardFee;
            break;
          case "realization":
            comparison = totalsA.realizationPercent - totalsB.realizationPercent;
            break;
          case "adjustedFee":
            comparison = totalsA.adjustedFee - totalsB.adjustedFee;
            break;
          case "expenses":
            comparison = totalsA.totalExpenses - totalsB.totalExpenses;
            break;
          case "totalNoVAT":
            comparison = totalsA.totalWithoutVAT - totalsB.totalWithoutVAT;
            break;
          case "totalVAT":
            comparison = totalsA.totalWithVAT - totalsB.totalWithVAT;
            break;
        }
        return sortDirection === "asc" ? comparison : -comparison;
      });
    }

    return result;
  }, [workOrders, currencyTab, searchQuery, statusFilter, partnerFilter, managerFilter, sortColumn, sortDirection]);

  // FEAT 1105-219 (review Codex): el chip «Estado» muestra la aprobación de la OT, que en un
  // encargo Cancelado o Finalizado suele seguir en «Aprobado». Este chip neutro aparte deja
  // ver el estado del encargo, para que el filtro «Cancelado»/«Finalizado» no parezca mentir.
  const renderEngagementTerminalChip = (wo: WorkOrder) => {
    const listStatus = classifyWorkOrderListStatus(wo);
    if (listStatus !== "cancelled" && listStatus !== "finalized") return null;
    return (
      <span
        className={cn(
          badgeVariants({ variant: "outline" }),
          "bg-muted text-muted-foreground font-normal text-[10px] px-1.5 py-0 gap-1",
        )}
      >
        <span className="opacity-70">{t("workOrders.engagementChip")}</span>
        <span className="opacity-40">·</span>
        {t(STATUS_FILTER_I18N_KEY[listStatus])}
      </span>
    );
  };

  // BUG 1112-229: chip «Estado» con la aprobación derivada y, debajo, el desglose por revisión
  // («Socio · X  Riesgos · Y»), visible sin tooltip para que funcione también en móvil. Las OT
  // administrativas no muestran Riesgos; un borrador sin decisiones solo muestra el chip. Incluye
  // el chip del encargo (Cancelado/Finalizado) entre ambos, para que el desglose quede al final.
  const renderApprovalStatus = (wo: WorkOrder) => {
    const approval = classifyWorkOrderApproval(wo);
    const tracks = workOrderTrackStates(wo);
    return (
      <>
        <span
          data-testid="wo-approval-chip"
          className={cn(
            badgeVariants({ variant: "outline" }),
            "bg-muted text-muted-foreground font-normal text-[10px] px-1.5 py-0 gap-1",
          )}
        >
          <span className={cn("h-2 w-2 rounded-full shrink-0", approvalDotColors[approval])} />
          <span className="opacity-70">{t("workOrders.statusColumn")}</span>
          <span className="opacity-40">·</span>
          {t(STATUS_FILTER_I18N_KEY[approval])}
        </span>
        {renderEngagementTerminalChip(wo)}
        {tracks.hasDecidedTrack && (
          <span data-testid="wo-approval-tracks" className="flex w-full flex-wrap items-center gap-x-2 text-[10px]">
            <span data-testid="wo-track-partner">
              <span className="text-muted-foreground">{t("workOrders.partnerActionsLabel")}</span>
              <span className="mx-1 opacity-40">·</span>
              <span className={cn("font-medium", trackTextColor[tracks.partner])}>
                {t(trackI18nKey[tracks.partner])}
              </span>
            </span>
            {tracks.risk !== null && (
              <span data-testid="wo-track-risk">
                <span className="text-muted-foreground">{t("workOrders.riskActionsLabel")}</span>
                <span className="mx-1 opacity-40">·</span>
                <span className={cn("font-medium", trackTextColor[tracks.risk])}>
                  {t(trackI18nKey[tracks.risk])}
                </span>
              </span>
            )}
          </span>
        )}
      </>
    );
  };

  // FEAT 1105-219: opciones del filtro de estado. El alias Pending_Approval (enlace del tablero
  // de Socio) solo se lista cuando está activo, para que el Select no quede en blanco.
  const statusFilterItems = (
    <>
      {statusFilter === "Pending_Approval" && (
        <SelectItem value="Pending_Approval">{t("workOrders.status.pending")}</SelectItem>
      )}
      {STATUS_FILTER_OPTIONS.map((option) => (
        <SelectItem key={option} value={option}>
          {t(STATUS_FILTER_I18N_KEY[option])}
        </SelectItem>
      ))}
    </>
  );

  return (
    <AppLayout title={t("workOrders.title")}>
      <div className="space-y-4">
        {/* Currency Tabs + Search + Status + Add Button.
            1105-219 (review Codex): apilado hasta `md` (768px, el límite móvil del repo; entre 640 y
            767 ya se ven cards) y con flex-wrap en fila, para que tabs + buscador + estado + botón
            no desborden en tablets ni en escritorio angosto con la barra lateral abierta. */}
        <div className="flex flex-col md:flex-row md:flex-wrap md:items-center justify-between gap-3 md:gap-4">
          <div className="flex flex-col md:flex-row md:flex-wrap md:items-center gap-3 md:gap-4 w-full md:w-auto">
            <Tabs value={currencyTab} onValueChange={(v) => setCurrencyTab(v as "BOB" | "USD" | "USDT")}>
              <TabsList>
                <TabsTrigger value="BOB">BOB</TabsTrigger>
                <TabsTrigger value="USD">USD</TabsTrigger>
                <TabsTrigger value="USDT">USDT</TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="relative w-full md:min-w-[300px] md:max-w-xl">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={t("workOrders.searchPlaceholder")}
                className="pl-9"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            {/* FEAT 1105-219: filtro de estado visible en la barra (escritorio y móvil). Antes vivía
                escondido en el embudo de la cabecera «Total c/IVA». */}
            <Select
              value={statusFilter}
              onValueChange={(val) => setStatusFilter(val as WorkOrderStatusFilter)}
            >
              <SelectTrigger
                className={cn(
                  "w-full md:w-[240px] min-h-[44px] md:min-h-0",
                  statusFilter !== DEFAULT_WO_STATUS_FILTER && "border-accent",
                )}
                aria-label={t("workOrders.statusColumn")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>{statusFilterItems}</SelectContent>
            </Select>
          </div>
          {canCreate && (
            <Button
              variant="default"
              onClick={() => navigate("/work-orders/new")}
              className="w-full md:w-auto min-h-[44px] md:min-h-0"
            >
              <Plus className="h-4 w-4 mr-2" />
              {t("workOrders.newWorkOrder")}
            </Button>
          )}
        </div>

        {/* Status & Season Legend — desktop only */}
        {!isMobile && (
          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground px-1">
            <div className="flex items-center gap-3">
              <span className="font-medium">{t("workOrders.season")}:</span>
              <span className="flex items-center gap-1">
                <Sun className="h-3.5 w-3.5 text-warning" />
                {t("workOrders.seasonHigh")}
              </span>
              <span className="flex items-center gap-1">
                <Snowflake className="h-3.5 w-3.5 text-info" />
                {t("workOrders.seasonLow")}
              </span>
            </div>
            <span className="text-border">|</span>
            <div className="flex items-center gap-3">
              <span className="font-medium">{t("workOrders.statusColumn")}:</span>
              <span className="flex items-center gap-1">
                <div className="h-2.5 w-2.5 rounded-full bg-warning" />
                {t("workOrders.status.draft")}
              </span>
              <span className="flex items-center gap-1">
                <div className="h-2.5 w-2.5 rounded-full bg-info" />
                {t("workOrders.status.pending")}
              </span>
              <span className="flex items-center gap-1">
                <div className="h-2.5 w-2.5 rounded-full bg-success" />
                {t("workOrders.status.approved")}
              </span>
              <span className="flex items-center gap-1">
                <div className="h-2.5 w-2.5 rounded-full bg-destructive" />
                {t("workOrders.status.rejected")}
              </span>
            </div>
          </div>
        )}

        {/* Mobile Cards View */}
        {isMobile ? (
          <div className="space-y-3">
            {isLoading ? (
              Array.from({ length: 3 }).map((_, i) => (
                <Card key={i} className="p-4">
                  <Skeleton className="h-4 w-1/2 mb-2" />
                  <Skeleton className="h-3 w-full" />
                </Card>
              ))
            ) : filteredWorkOrders.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                {t("common.noResults")}
              </div>
            ) : (
              filteredWorkOrders.map((wo) => {
                const { totalHours, standardFee, realizationPercent, adjustedFee, totalExpenses, totalWithoutVAT, totalWithVAT } = calculateTotals(wo);
                const approval = classifyWorkOrderApproval(wo);

                return (
                  <Card
                    key={wo.wo_id}
                    className="cursor-pointer hover:bg-muted/30 transition-colors"
                    onClick={() => navigate(`/work-orders/${wo.wo_id}`)}
                  >
                    <CardContent className="p-4 space-y-2">
                      {/* Primary info */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          {wo.season_mode === "High" ? (
                            <Sun className="h-4 w-4 text-warning shrink-0" />
                          ) : (
                            <Snowflake className="h-4 w-4 text-info shrink-0" />
                          )}
                          <div
                            className={cn(
                              "h-2.5 w-2.5 rounded-full shrink-0",
                              approvalDotColors[approval]
                            )}
                          />
                          <span className="font-medium truncate">{wo.engagement?.engagement_name}</span>
                        </div>
                        <span className="font-mono font-semibold shrink-0">
                          {formatCurrency(totalWithVAT)}
                        </span>
                      </div>
                      
                      <div className="flex items-center justify-between text-sm text-muted-foreground">
                        <span>{wo.engagement?.engagement_code}</span>
                        <span>{wo.engagement?.client?.client_legal_name}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {renderApprovalStatus(wo)}
                      </div>
                      
                      {/* Collapsible secondary info */}
                      <Collapsible open={expandedRows.has(wo.wo_id)}>
                        <CollapsibleTrigger
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRowExpanded(wo.wo_id);
                          }}
                          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground w-full justify-center pt-1"
                        >
                          <ChevronDown className={cn(
                            "h-3 w-3 transition-transform",
                            expandedRows.has(wo.wo_id) && "rotate-180"
                          )} />
                          {expandedRows.has(wo.wo_id) ? t("common.showLess") : t("common.showMore")}
                        </CollapsibleTrigger>
                        <CollapsibleContent className="pt-2 space-y-1 text-sm">
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <span className="text-muted-foreground text-xs">{t("engagement.partner")}</span>
                              <div>{wo.engagement?.partner?.short_name || `${wo.engagement?.partner?.first_name || ""} ${wo.engagement?.partner?.last_name || ""}`}</div>
                            </div>
                            <div>
                              <span className="text-muted-foreground text-xs">{t("engagement.manager")}</span>
                              <div>{wo.engagement?.manager?.short_name || `${wo.engagement?.manager?.first_name || ""} ${wo.engagement?.manager?.last_name || ""}`}</div>
                            </div>
                            <div>
                              <span className="text-muted-foreground text-xs">{t("workOrders.hours")}</span>
                              <div className="font-mono">{totalHours.toFixed(1)}</div>
                            </div>
                            <div>
                              <span className="text-muted-foreground text-xs">{t("workOrders.standardFee")}</span>
                              <div className="font-mono">{formatCurrency(standardFee)}</div>
                            </div>
                            <div>
                              <span className="text-muted-foreground text-xs">%</span>
                              <div className={cn("font-mono", realizationPercent < 100 && "text-warning")}>
                                {realizationPercent.toFixed(1)}%
                              </div>
                            </div>
                            <div>
                              <span className="text-muted-foreground text-xs">{t("workOrders.adjustedFee")}</span>
                              <div className="font-mono">{formatCurrency(adjustedFee)}</div>
                            </div>
                            <div>
                              <span className="text-muted-foreground text-xs">{t("workOrders.expenses")}</span>
                              <div className="font-mono">{formatCurrency(totalExpenses)}</div>
                            </div>
                            <div>
                              <span className="text-muted-foreground text-xs">{t("workOrders.totalWithoutVAT")}</span>
                              <div className="font-mono">{formatCurrency(totalWithoutVAT)}</div>
                            </div>
                          </div>
                        </CollapsibleContent>
                      </Collapsible>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </div>
        ) : (
          /* Desktop Table. Bug 0722-158: div plano externo que agrupa la franja de
             scroll con el marco de la tabla. El `overflow-x-auto` que estaba aqui
             era inerte: su unico hijo es el `w-full` de <Table>, asi que nunca
             desbordaba; el scroller real es el div interno del primitivo. */
          <div>
            <TableTopScrollbar targetRef={tableScrollRef} />
            <div className="border border-border rounded-lg overflow-hidden">
              <Table className="table-dense" containerRef={tableScrollRef}>
                <TableHeader>
                  <TableRow className="bg-muted/50">
                    {/* Bug 0722-158 - columna «Encargo»: nombre arriba, codigo debajo.
                        Los DOS ordenamientos se conservan como disparadores apilados. */}
                    <TableHead className="min-w-[260px] text-center border-r border-border">
                      <div className="flex flex-col items-center gap-0.5">
                        <span
                          className="cursor-pointer hover:text-foreground flex items-center gap-1"
                          onClick={() => handleSort("name")}
                        >
                          {t("engagement.name")}
                          {getSortIcon("name")}
                        </span>
                        <span
                          className="cursor-pointer hover:text-foreground flex items-center gap-1 text-xs font-normal text-muted-foreground"
                          onClick={() => handleSort("code")}
                        >
                          {t("engagement.code")}
                          {getSortIcon("code")}
                        </span>
                      </div>
                    </TableHead>
                    {/* Bug 0722-158 - columna «Cliente»: los filtros de Socio y Gerente se
                        trasladan aqui SIN MODIFICAR, junto con sus ordenamientos. */}
                    <TableHead className="min-w-[240px] text-center border-r border-border">
                      <div className="flex flex-col items-center gap-0.5">
                        <span
                          className="cursor-pointer hover:text-foreground flex items-center gap-1"
                          onClick={() => handleSort("client")}
                        >
                          {t("engagement.client")}
                          {getSortIcon("client")}
                        </span>
                        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 text-xs font-normal text-muted-foreground">
                          <div className="flex items-center gap-1 justify-center">
                            <span
                              className="cursor-pointer hover:text-foreground flex items-center gap-1"
                              onClick={() => handleSort("partner")}
                            >
                              {t("engagement.partner")}
                              {getSortIcon("partner")}
                            </span>
                            <Popover open={partnerFilterOpen} onOpenChange={setPartnerFilterOpen}>
                              <PopoverTrigger asChild>
                                <button className="p-0.5 hover:bg-muted rounded">
                                  <Filter className={`h-3 w-3 ${partnerFilter !== "all" ? "text-accent" : "opacity-50"}`} />
                                </button>
                              </PopoverTrigger>
                              <PopoverContent className="w-56 p-2" align="start">
                                <Select value={partnerFilter} onValueChange={(val) => {
                                  setPartnerFilter(val);
                                  setPartnerFilterOpen(false);
                                }}>
                                  <SelectTrigger>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="all">{t("common.all")}</SelectItem>
                                    {partnerOptions.map((p) => (
                                      <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                {partnerFilter !== "all" && (
                                  <Button variant="ghost" size="sm" onClick={() => {
                                    setPartnerFilter("all");
                                    setPartnerFilterOpen(false);
                                  }} className="w-full mt-2">
                                    {t("common.clear")}
                                  </Button>
                                )}
                              </PopoverContent>
                            </Popover>
                          </div>
                          <div className="flex items-center gap-1 justify-center">
                            <span
                              className="cursor-pointer hover:text-foreground flex items-center gap-1"
                              onClick={() => handleSort("manager")}
                            >
                              {t("engagement.manager")}
                              {getSortIcon("manager")}
                            </span>
                            <Popover open={managerFilterOpen} onOpenChange={setManagerFilterOpen}>
                              <PopoverTrigger asChild>
                                <button className="p-0.5 hover:bg-muted rounded">
                                  <Filter className={`h-3 w-3 ${managerFilter !== "all" ? "text-accent" : "opacity-50"}`} />
                                </button>
                              </PopoverTrigger>
                              <PopoverContent className="w-56 p-2" align="start">
                                <Select value={managerFilter} onValueChange={(val) => {
                                  setManagerFilter(val);
                                  setManagerFilterOpen(false);
                                }}>
                                  <SelectTrigger>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="all">{t("common.all")}</SelectItem>
                                    {managerOptions.map((m) => (
                                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                {managerFilter !== "all" && (
                                  <Button variant="ghost" size="sm" onClick={() => {
                                    setManagerFilter("all");
                                    setManagerFilterOpen(false);
                                  }} className="w-full mt-2">
                                    {t("common.clear")}
                                  </Button>
                                )}
                              </PopoverContent>
                            </Popover>
                          </div>
                        </div>
                      </div>
                    </TableHead>
                    <TableHead className="w-20 text-center border-r border-border">
                      <span
                        className="cursor-pointer hover:text-foreground flex items-center gap-1 justify-center"
                        onClick={() => handleSort("hours")}
                      >
                        {t("workOrders.hours")}
                        {getSortIcon("hours")}
                      </span>
                    </TableHead>
                    <TableHead className="w-28 text-center border-r border-border">
                      <span
                        className="cursor-pointer hover:text-foreground flex items-center gap-1 justify-center"
                        onClick={() => handleSort("standardFee")}
                      >
                        {t("workOrders.standardFee")} ({currencyTab})
                        {getSortIcon("standardFee")}
                      </span>
                    </TableHead>
                    <TableHead className="w-20 text-center border-r border-border">
                      <span
                        className="cursor-pointer hover:text-foreground flex items-center gap-1 justify-center"
                        onClick={() => handleSort("realization")}
                      >
                        %
                        {getSortIcon("realization")}
                      </span>
                    </TableHead>
                    <TableHead className="w-28 text-center border-r border-border">
                      <span
                        className="cursor-pointer hover:text-foreground flex items-center gap-1 justify-center"
                        onClick={() => handleSort("adjustedFee")}
                      >
                        {t("workOrders.adjustedFee")} ({currencyTab})
                        {getSortIcon("adjustedFee")}
                      </span>
                    </TableHead>
                    <TableHead className="w-24 text-center border-r border-border">
                      <span
                        className="cursor-pointer hover:text-foreground flex items-center gap-1 justify-center"
                        onClick={() => handleSort("expenses")}
                      >
                        {t("workOrders.expenses")} ({currencyTab})
                        {getSortIcon("expenses")}
                      </span>
                    </TableHead>
                    <TableHead className="w-28 text-center border-r border-border">
                      <span
                        className="cursor-pointer hover:text-foreground flex items-center gap-1 justify-center"
                        onClick={() => handleSort("totalNoVAT")}
                      >
                        {t("workOrders.totalWithoutVAT")} ({currencyTab})
                        {getSortIcon("totalNoVAT")}
                      </span>
                    </TableHead>
                    <TableHead className="w-28 text-center border-r border-border">
                      <div className="flex items-center gap-1 justify-center">
                        <span
                          className="cursor-pointer hover:text-foreground flex items-center gap-1"
                          onClick={() => handleSort("totalVAT")}
                        >
                          {t("workOrders.totalWithVAT")} ({currencyTab})
                          {getSortIcon("totalVAT")}
                        </span>
                      </div>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isLoading ? (
                    Array.from({ length: 5 }).map((_, i) => (
                      <TableRow key={i}>
                        {Array.from({ length: 9 }).map((_, j) => (
                          <TableCell key={j}><Skeleton className="h-4 w-full" /></TableCell>
                        ))}
                      </TableRow>
                    ))
                  ) : filteredWorkOrders.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                        {t("common.noResults")}
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredWorkOrders.map((wo) => {
                      const { totalHours, standardFee, realizationPercent, adjustedFee, totalExpenses, totalWithoutVAT, totalWithVAT } = calculateTotals(wo);

                      return (
                        <TableRow
                          key={wo.wo_id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => navigate(`/work-orders/${wo.wo_id}`)}
                        >
                          {/* Bug 0722-158 - «Encargo»: nombre, codigo y, como badges
                              etiquetados, Temporada y Estado. Ninguno de los dos se
                              filtra ni se ordena: no justificaban columnas propias. */}
                          <TableCell className="text-left border-r border-border min-w-[260px]">
                            <div className="font-medium truncate max-w-[260px]">
                              {wo.engagement?.engagement_name}
                            </div>
                            <div className="text-xs text-muted-foreground truncate max-w-[260px]">
                              {wo.engagement?.engagement_code || "-"}
                            </div>
                            <div className="flex flex-wrap items-center gap-1 mt-1">
                              <span
                                className={cn(
                                  badgeVariants({ variant: "outline" }),
                                  "bg-muted text-muted-foreground font-normal text-[10px] px-1.5 py-0 gap-1",
                                )}
                              >
                                {wo.season_mode === "High" ? (
                                  <Sun className="h-3 w-3 text-warning" />
                                ) : (
                                  <Snowflake className="h-3 w-3 text-info" />
                                )}
                                <span className="opacity-70">{t("workOrders.season")}</span>
                                <span className="opacity-40">·</span>
                                {wo.season_mode === "High"
                                  ? t("workOrders.seasonHighShort")
                                  : t("workOrders.seasonLowShort")}
                              </span>
                              {renderApprovalStatus(wo)}
                            </div>
                          </TableCell>
                          {/* Bug 0722-158 - «Cliente»: cliente arriba, Socio y Gerente como chips */}
                          <TableCell className="text-left border-r border-border min-w-[240px]">
                            <div className="truncate max-w-[240px]">
                              {wo.engagement?.client?.client_legal_name || "-"}
                            </div>
                            <div className="flex flex-wrap items-center gap-1 mt-1">
                              <Badge
                                variant="outline"
                                className="bg-muted text-muted-foreground font-normal text-[10px] px-1.5 py-0"
                                title={`${t("engagement.partner")}: ${staffFullName(wo.engagement?.partner)}`}
                              >
                                <span className="opacity-70">{t("common.partner")}</span>
                                <span className="mx-1 opacity-40">·</span>
                                {staffLabel(wo.engagement?.partner)}
                              </Badge>
                              <Badge
                                variant="outline"
                                className="bg-muted text-muted-foreground font-normal text-[10px] px-1.5 py-0"
                                title={`${t("engagement.manager")}: ${staffFullName(wo.engagement?.manager)}`}
                              >
                                <span className="opacity-70">{t("common.manager")}</span>
                                <span className="mx-1 opacity-40">·</span>
                                {staffLabel(wo.engagement?.manager)}
                              </Badge>
                            </div>
                          </TableCell>
                          {/* Total Hours */}
                          <TableCell className="text-right font-mono border-r border-border">
                            {totalHours.toFixed(1)}
                          </TableCell>
                          {/* Standard Fee */}
                          <TableCell className="text-right font-mono border-r border-border">
                            {formatCurrency(standardFee)}
                          </TableCell>
                          {/* Realization % */}
                          <TableCell className={cn(
                            "text-center font-mono border-r border-border",
                            realizationPercent < 100 && "text-warning"
                          )}>
                            {realizationPercent.toFixed(1)}%
                          </TableCell>
                          {/* Adjusted Fee */}
                          <TableCell className="text-right font-mono border-r border-border">
                            {formatCurrency(adjustedFee)}
                          </TableCell>
                          {/* Expenses */}
                          <TableCell className="text-right font-mono border-r border-border">
                            {formatCurrency(totalExpenses)}
                          </TableCell>
                          {/* Total without VAT */}
                          <TableCell className="text-right font-mono border-r border-border">
                            {formatCurrency(totalWithoutVAT)}
                          </TableCell>
                          {/* Total with VAT */}
                          <TableCell className="text-right font-mono font-medium">
                            {formatCurrency(totalWithVAT)}
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
};

export default WorkOrders;
