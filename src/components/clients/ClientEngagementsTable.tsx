import { useCallback, useMemo, useState } from "react";
import { parseDateLocal } from "@/lib/timesheetUtils";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useStaff, type Engagement } from "@/hooks/useEmsData";
import { usePortfolioEngagements } from "@/hooks/usePortfolioEngagements";
import { useAuthorization } from "@/hooks/useAuthorization";
import { isAdministrativeOnlyCreator } from "@/lib/engagementRoleAccess";
import { distinctStaffOptions, staffDisplayLabel } from "@/lib/staffFilterOptions";
import {
  effectiveEngagementState,
  engagementStateI18nKey,
  engagementStateBadgeClass,
  ENGAGEMENT_STATES,
} from "@/lib/engagementStatus";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Plus, ArrowUpDown, ArrowUp, ArrowDown, Filter } from "lucide-react";
import { format } from "date-fns";

interface ClientEngagementsTableProps {
  clientId: string;
  /** 1028-211: un cliente inactivo (pendiente de activación) no admite encargos nuevos. */
  clientActive?: boolean;
}

type SortField = "engagement_code" | "engagement_name" | "partner" | "manager" | "start_date" | "end_date" | "fecha_cierre" | "status";
type SortDirection = "asc" | "desc" | null;

export function ClientEngagementsTable({ clientId, clientActive = true }: ClientEngagementsTableProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: engagements, isLoading } = usePortfolioEngagements();
  const { data: staff } = useStaff();
  const { can, scope, roleKey } = useAuthorization();
  // Quien no lee todos los encargos de la firma (por asignación o por sociedad) no puede afirmar que el cliente no tenga.
  const seesAllEngagements = scope("engagement.read") === "firm";
  // 1110-220: quien solo crea encargos no-Cliente no los da de alta desde la ficha del cliente.
  const canCreateEngagement = can("engagement.create") && !isAdministrativeOnlyCreator(roleKey);

  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [partnerFilter, setPartnerFilter] = useState<string>("all");
  const [managerFilter, setManagerFilter] = useState<string>("all");

  // Filter engagements for this client
  const clientEngagements = useMemo(() => {
    if (!engagements) return [];
    return engagements.filter((e) => e.client_id === clientId);
  }, [engagements, clientId]);

  // BUG 1118-240: Socio/Gerente ofrecen solo a quienes figuran en los encargos de este cliente que
  // el usuario ve, no el directorio completo de la categoría. Nombre embebido por la RPC; si falta,
  // el del directorio.
  const filterOptions = useMemo(() => {
    const notAvailable = t("common.notAvailable");
    const staffById = new Map((staff ?? []).map((s) => [s.staff_id, s]));
    const labelFor = (embedded: Engagement["partner"], id: string | null) =>
      staffDisplayLabel(embedded, staffDisplayLabel(id ? staffById.get(id) : undefined, ""));
    return {
      partners: distinctStaffOptions(clientEngagements, (e) => e.partner_id, (e) => labelFor(e.partner, e.partner_id), notAvailable),
      managers: distinctStaffOptions(clientEngagements, (e) => e.manager_id, (e) => labelFor(e.manager, e.manager_id), notAvailable),
    };
  }, [clientEngagements, staff, t]);

  // Get staff short_name by ID (with fallback to full name)
  // Cobranzas y Contabilidad no leen el directorio de personal: se usa el nombre que trae la RPC.
  const getStaffName = useCallback((staffId: string | null, embedded?: Engagement["partner"]) => {
    if (!staffId) return "-";
    const member = staff?.find((s) => s.staff_id === staffId) ?? embedded;
    return member ? member.short_name || `${member.first_name} ${member.last_name}` : "-";
  }, [staff]);

  // Apply filters and sorting
  const filteredAndSorted = useMemo(() => {
    let result = [...clientEngagements];

    // Search filter
    if (search) {
      const searchLower = search.toLowerCase();
      result = result.filter(
        (e) =>
          e.engagement_name.toLowerCase().includes(searchLower) ||
          e.engagement_code?.toLowerCase().includes(searchLower)
      );
    }

    // Status filter (FEAT 0602-135: por estado efectivo del encargo)
    if (statusFilter !== "all") {
      result = result.filter(
        (e) => String(effectiveEngagementState(e, e.work_order)) === statusFilter,
      );
    }

    // Partner filter
    if (partnerFilter !== "all") {
      result = result.filter((e) => e.partner_id === partnerFilter);
    }

    // Manager filter
    if (managerFilter !== "all") {
      result = result.filter((e) => e.manager_id === managerFilter);
    }

    // Sorting
    if (sortField && sortDirection) {
      result.sort((a, b) => {
        let aVal: string | null = "";
        let bVal: string | null = "";

        switch (sortField) {
          case "engagement_code":
            aVal = a.engagement_code || "";
            bVal = b.engagement_code || "";
            break;
          case "engagement_name":
            aVal = a.engagement_name;
            bVal = b.engagement_name;
            break;
          case "partner":
            aVal = getStaffName(a.partner_id, a.partner);
            bVal = getStaffName(b.partner_id, b.partner);
            break;
          case "manager":
            aVal = getStaffName(a.manager_id, a.manager);
            bVal = getStaffName(b.manager_id, b.manager);
            break;
          case "start_date":
            aVal = a.start_date || "";
            bVal = b.start_date || "";
            break;
          case "end_date":
            aVal = a.end_date || "";
            bVal = b.end_date || "";
            break;
          case "fecha_cierre":
            aVal = a.fecha_cierre || "";
            bVal = b.fecha_cierre || "";
            break;
          case "status":
            aVal = String(effectiveEngagementState(a, a.work_order));
            bVal = String(effectiveEngagementState(b, b.work_order));
            break;
        }

        const comparison = aVal.localeCompare(bVal);
        return sortDirection === "asc" ? comparison : -comparison;
      });
    }

    return result;
  }, [clientEngagements, search, statusFilter, partnerFilter, managerFilter, sortField, sortDirection, getStaffName]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      if (sortDirection === "asc") {
        setSortDirection("desc");
      } else if (sortDirection === "desc") {
        setSortField(null);
        setSortDirection(null);
      }
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const getSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 ml-1" />;
    if (sortDirection === "asc") return <ArrowUp className="h-3 w-3 ml-1" />;
    return <ArrowDown className="h-3 w-3 ml-1" />;
  };

  // FEAT 0602-135: badge por estado efectivo del encargo (9 estados).
  const getStateBadge = (engagement: Engagement) => {
    const state = effectiveEngagementState(engagement, engagement.work_order);
    return (
      <Badge variant="outline" className={engagementStateBadgeClass(state)}>
        {t(engagementStateI18nKey(state))}
      </Badge>
    );
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "-";
    return format(parseDateLocal(dateStr), "dd/MM/yyyy");
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header with filters */}
      {/* 1116-237: flex-wrap para que los filtros bajen de línea en pantallas angostas en vez de desbordar. */}
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <h3 className="text-sm font-semibold">{t("client.clientEngagements")}</h3>
        <div className="flex-1" />
        <Input
          placeholder={t("common.search")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-48 h-8 text-sm"
        />
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-32 h-8 text-sm">
            <SelectValue placeholder={t("common.allStatus")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("common.allStatus")}</SelectItem>
            {ENGAGEMENT_STATES.map((s) => (
              <SelectItem key={s} value={String(s)}>
                {t(engagementStateI18nKey(s))}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={partnerFilter} onValueChange={setPartnerFilter}>
          <SelectTrigger className="w-36 h-8 text-sm">
            <Filter className={`h-3 w-3 mr-1 ${partnerFilter !== "all" ? "text-accent" : ""}`} />
            <SelectValue placeholder={t("engagement.partner")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("common.all")} {t("engagement.partner")}</SelectItem>
            {filterOptions.partners.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={managerFilter} onValueChange={setManagerFilter}>
          <SelectTrigger className="w-36 h-8 text-sm">
            <Filter className={`h-3 w-3 mr-1 ${managerFilter !== "all" ? "text-accent" : ""}`} />
            <SelectValue placeholder={t("engagement.manager")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("common.all")} {t("engagement.manager")}</SelectItem>
            {filterOptions.managers.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canCreateEngagement && clientActive && (
          <Button
            size="sm"
            className="h-8"
            onClick={() => navigate(`/engagements/new?client_id=${clientId}`)}
          >
            <Plus className="h-4 w-4 mr-1" />
            {t("engagement.newEngagement")}
          </Button>
        )}
        {/* 1028-211: el backend rechaza el encargo sobre un cliente inactivo; acá se explica antes. */}
        {canCreateEngagement && !clientActive && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0}>
                  <Button size="sm" className="h-8" disabled>
                    <Plus className="h-4 w-4 mr-1" />
                    {t("engagement.newEngagement")}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                <p>{t("client.newEngagementInactive")}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </div>

      {/* Scrollable table */}
      <ScrollArea className="flex-1 border rounded-lg">
        <Table className="table-dense">
          <TableHeader>
            <TableRow className="bg-muted/50">
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center border-r border-border"
                onClick={() => handleSort("engagement_code")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.code")}
                  {getSortIcon("engagement_code")}
                </div>
              </TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center border-r border-border"
                onClick={() => handleSort("engagement_name")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.name")}
                  {getSortIcon("engagement_name")}
                </div>
              </TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center border-r border-border"
                onClick={() => handleSort("partner")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.partner")}
                  {getSortIcon("partner")}
                </div>
              </TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center border-r border-border"
                onClick={() => handleSort("manager")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.manager")}
                  {getSortIcon("manager")}
                </div>
              </TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center border-r border-border"
                onClick={() => handleSort("start_date")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.startDate")}
                  {getSortIcon("start_date")}
                </div>
              </TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center border-r border-border"
                onClick={() => handleSort("end_date")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.endDate")}
                  {getSortIcon("end_date")}
                </div>
              </TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center border-r border-border"
                onClick={() => handleSort("fecha_cierre")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.closingDate")}
                  {getSortIcon("fecha_cierre")}
                </div>
              </TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/80 text-center"
                onClick={() => handleSort("status")}
              >
                <div className="flex items-center justify-center">
                  {t("engagement.status")}
                  {getSortIcon("status")}
                </div>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-muted-foreground py-8">
                  {t("common.loading")}
                </TableCell>
              </TableRow>
            ) : filteredAndSorted.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-muted-foreground py-8">
                  {t(clientEngagements.length > 0 || seesAllEngagements ? "client.noEngagements" : "client.noVisibleEngagements")}
                </TableCell>
              </TableRow>
            ) : (
              filteredAndSorted.map((engagement) => (
                <TableRow
                  key={engagement.engagement_id}
                  className="cursor-pointer hover:bg-muted/50"
                  onClick={() => navigate(`/engagements/${engagement.engagement_id}`)}
                >
                  <TableCell className="font-mono text-sm text-left border-r border-border">{engagement.engagement_code || "-"}</TableCell>
                  <TableCell className="text-left border-r border-border">{engagement.engagement_name}</TableCell>
                  <TableCell className="text-left border-r border-border">{getStaffName(engagement.partner_id, engagement.partner)}</TableCell>
                  <TableCell className="text-left border-r border-border">{getStaffName(engagement.manager_id, engagement.manager)}</TableCell>
                  <TableCell className="text-center border-r border-border">{formatDate(engagement.start_date)}</TableCell>
                  <TableCell className="text-center border-r border-border">{formatDate(engagement.end_date)}</TableCell>
                  <TableCell className="text-center border-r border-border">{formatDate(engagement.fecha_cierre)}</TableCell>
                  <TableCell className="text-center">{getStateBadge(engagement)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </ScrollArea>
    </div>
  );
}
