import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ArrowRight, Clock, Loader2, RotateCcw } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Link } from "react-router-dom";
import { getWeekDisplayInfo } from "@/lib/timesheetWeekDisplay";
import { isWeekWithinEditableWindow, parseDateLocal } from "@/lib/timesheetUtils";
import { useTimesheetPolicies } from "@/hooks/useTimesheetPolicies";
import {
  useApprovedApprovalGroups,
  useRequestTimesheetReversal,
  useExecuteTimesheetReversal,
  usePendingEngagementReversals,
  type ApprovedApprovalGroup,
} from "@/hooks/useTimesheetReversals";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { TimesheetReversalDialog } from "./TimesheetReversalDialog";
import { ReversalFiltersBar, ReversalErrorState, formatReversalWeekRange } from "./reversalShared";

interface ApprovedLinesTabProps {
  /**
   * El usuario puede SOLICITAR reversión de encargo en algún encargo. 1110-220 plan_v5: todo aprobador no admin —
   * en Cliente con timesheet_approval.approve (`canApproveClient`), en no-Cliente por ser su Aprobador de horas.
   */
  canRequestReversal: boolean;
  /** timesheet_approval.approve: habilita la solicitud en encargos de Cliente (Gerente o Socio). */
  canApproveClient: boolean;
  /** El usuario es admin: puede EJECUTAR (revertir directo) sin pasar por una solicitud. */
  isAdmin: boolean;
}

// 0923-209 §c.5: grupos (staff x encargo x semana) con >=1 línea aprobada. Tres perfiles:
// sólo lectura (ni canRequestReversal ni isAdmin), aprobador (Solicitar reversión), admin
// (Revertir directo). Filtros por usuario/semana/encargo aplican para los tres.
export function ApprovedLinesTab({ canRequestReversal, canApproveClient, isAdmin }: ApprovedLinesTabProps) {
  const { t } = useTranslation();
  const { data: groups, isLoading, isError, refetch } = useApprovedApprovalGroups();
  const [staffSearch, setStaffSearch] = useState("");
  const [engagementSearch, setEngagementSearch] = useState("");
  const [weekFilter, setWeekFilter] = useState("");
  const [activeGroup, setActiveGroup] = useState<ApprovedApprovalGroup | null>(null);
  const [dialogMode, setDialogMode] = useState<"request" | "revert" | null>(null);

  const requestReversal = useRequestTimesheetReversal();
  const executeReversal = useExecuteTimesheetReversal();

  const filtered = (groups ?? []).filter((g) => {
    const staffName = g.staff.short_name || `${g.staff.first_name} ${g.staff.last_name}`;
    if (staffSearch && !staffName.toLowerCase().includes(staffSearch.toLowerCase())) return false;
    if (engagementSearch) {
      const engName = `${g.engagement.engagement_code ?? ""} ${g.engagement.engagement_name}`.toLowerCase();
      if (!engName.includes(engagementSearch.toLowerCase())) return false;
    }
    if (weekFilter && g.week_start_date !== weekFilter) return false;
    return true;
  });

  const showActions = canRequestReversal || isAdmin;

  // Elegibilidad por grupo (review iteración 10, hallazgo #2): request_timesheet_reversal delega
  // en can_approve_timesheet_line, que sólo autoriza al gerente/socio del encargo. El admin
  // (Revertir) no depende del encargo.
  const { staffRecord } = useCurrentStaff();

  // Con una solicitud ENCARGO abierta sobre el mismo (período, encargo) el botón se reemplaza por
  // un aviso deshabilitado (review iteración 14, hallazgo #1): la RPC respondería
  // REVERSAL_ALREADY_REQUESTED. Con solicitudes de FILA pendientes en el grupo (D3/D12) el botón
  // del gerente y el "Revertir" del admin se deshabilitan con su causa. Mientras la consulta carga,
  // el botón queda deshabilitado; si FALLA no se bloquea (el servidor sigue siendo la barrera).
  const { data: pendingGroups, isLoading: isCheckingPending } =
    usePendingEngagementReversals(canRequestReversal || isAdmin);
  const groupKey = (group: ApprovedApprovalGroup) => `${group.period_id}:${group.engagement_id}`;
  const hasPendingRequest = (group: ApprovedApprovalGroup) =>
    !isAdmin && !!pendingGroups?.engagement.has(groupKey(group));
  const pendingLinesIn = (group: ApprovedApprovalGroup) => pendingGroups?.lines.get(groupKey(group)) ?? 0;

  const renderRowAction = (group: ApprovedApprovalGroup, layout: "desktop" | "mobile") => {
    const className = layout === "mobile" ? "mt-2 w-full" : undefined;
    if (hasPendingRequest(group)) {
      return (
        <Button size="sm" variant="outline" className={className} disabled>
          <RotateCcw className="h-4 w-4 mr-1" />
          {t("timesheet.reversalPending")}
        </Button>
      );
    }
    const actionLabel = isAdmin ? t("approval.revert") : t("approval.requestReversal");
    const lineCount = pendingLinesIn(group);
    if (lineCount > 0) {
      const reasonId = `line-block-${layout}-${groupKey(group)}`;
      const reason = isAdmin
        ? t("approval.lineReversalBlock.admin", { count: lineCount })
        : t("approval.lineReversalBlock.manager", {
            count: lineCount,
            name: group.staff.short_name || `${group.staff.first_name} ${group.staff.last_name}`,
          });
      // En lugar de un botón deshabilitado con un párrafo largo: una etiqueta compacta
      // "N filas en revisión". El motivo completo va en el tooltip (escritorio), visible en
      // móvil (sin hover) y siempre enlazado por aria-describedby. Al admin la etiqueta lo lleva
      // a la cola de Solicitudes de reversión.
      const chipClass = cn(
        "inline-flex items-center justify-center gap-1.5 rounded-md border border-info/40 bg-info/10",
        "px-2.5 py-1 text-xs font-medium text-info whitespace-nowrap",
        layout === "mobile" && "mt-2 w-full",
        isAdmin && "hover:bg-info/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      );
      const chipContent = (
        <>
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {t("approval.lineReversalBlock.chip", { count: lineCount })}
          {isAdmin && <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
        </>
      );
      const chip = isAdmin ? (
        <Link
          to="/timesheet/approvals?tab=reversals"
          className={chipClass}
          aria-describedby={reasonId}
          data-testid="line-block-chip"
        >
          {chipContent}
        </Link>
      ) : (
        <span tabIndex={0} className={chipClass} aria-describedby={reasonId} data-testid="line-block-chip">
          {chipContent}
        </span>
      );
      if (layout === "mobile") {
        return (
          <>
            {chip}
            <p id={reasonId} className="mt-1 text-xs text-muted-foreground">{reason}</p>
          </>
        );
      }
      return (
        <>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>{chip}</TooltipTrigger>
              <TooltipContent>
                <p className="max-w-xs">{reason}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <span id={reasonId} className="sr-only">{reason}</span>
        </>
      );
    }
    return (
      <Button
        size="sm"
        variant="outline"
        className={className}
        onClick={() => openDialog(group)}
        disabled={isCheckingPending}
      >
        <RotateCcw className="h-4 w-4 mr-1" />
        {actionLabel}
      </Button>
    );
  };

  // Ventana de edición del colaborador (review iteración 15, hallazgo #2; decisión del operador):
  // revertir una semana que su dueño ya no podría editar ni reenviar no sirve, así que ni el
  // aprobador (Solicitar) ni el admin (Revertir) ven la acción fuera de esa ventana. Mientras las
  // políticas cargan se usan los valores por defecto de `useTimesheetPolicies` (30 días / 5 días).
  const { data: policies } = useTimesheetPolicies();
  // Sin políticas cargadas (`policies` indefinido) NO se ofrece ninguna acción (review iteración
  // 16, hallazgo #2): usar 30/5 por defecto podía mostrar "Revertir" para una semana fuera de la
  // ventana realmente configurada, o esconderla en una dentro. Si el fetch FALLA el hook ya
  // devuelve sus valores por defecto, así que no queda bloqueado para siempre.
  const isGroupWithinWindow = (group: ApprovedApprovalGroup) =>
    !!policies &&
    isWeekWithinEditableWindow(
      parseDateLocal(group.week_start_date),
      policies.workDays,
      policies.employeeRetroDays,
    );

  // 1110-220 plan_v5: espejo de is_hours_approver_of (la regla que usa request_timesheet_reversal vía
  // can_approve_timesheet_line). No-Cliente: solo su Aprobador de horas, sin permiso global. Cliente: el permiso
  // .approve y ser Gerente o Socio, como siempre — ser Aprobador de un no-Cliente no habilita Cliente.
  const isOwnApprovalGroup = (group: ApprovedApprovalGroup) => {
    const me = staffRecord?.staff_id;
    if (!me) return false;
    const funcion = group.engagement.funcion;
    if (funcion != null && funcion !== 1) return group.engagement.manager_id === me;
    return canApproveClient && (group.engagement.manager_id === me || group.engagement.partner_id === me);
  };
  const canActOnGroup = (group: ApprovedApprovalGroup) =>
    isGroupWithinWindow(group) && (isAdmin || (canRequestReversal && isOwnApprovalGroup(group)));

  const closeDialog = () => {
    setActiveGroup(null);
    setDialogMode(null);
  };

  const handleConfirm = (reason: string) => {
    if (!activeGroup) return;
    if (dialogMode === "request") {
      requestReversal.mutate(
        {
          periodId: activeGroup.period_id,
          scope: "engagement",
          engagementId: activeGroup.engagement_id,
          reason,
        },
        { onSuccess: closeDialog }
      );
    } else if (dialogMode === "revert") {
      executeReversal.mutate(
        {
          periodId: activeGroup.period_id,
          scope: "engagement",
          engagementId: activeGroup.engagement_id,
          reason,
        },
        { onSuccess: closeDialog }
      );
    }
  };

  const openDialog = (group: ApprovedApprovalGroup) => {
    setActiveGroup(group);
    setDialogMode(isAdmin ? "revert" : "request");
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (isError) {
    return <ReversalErrorState onRetry={() => refetch()} />;
  }

  return (
    <div className="space-y-4">
      <ReversalFiltersBar
        staffSearch={staffSearch}
        setStaffSearch={setStaffSearch}
        engagementSearch={engagementSearch}
        setEngagementSearch={setEngagementSearch}
        weekFilter={weekFilter}
        setWeekFilter={setWeekFilter}
      />

      {filtered.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">{t("approval.noPending")}</div>
      ) : (
        <>
          {/* Desktop: tabla (>= md) */}
          <div className="hidden md:block bg-card rounded-xl border border-border overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead className="font-semibold text-center border-r border-border">{t("staff.name")}</TableHead>
                  <TableHead className="font-semibold text-center border-r border-border">{t("timesheet.week")}</TableHead>
                  <TableHead className="font-semibold text-center border-r border-border">{t("timesheet.engagement")}</TableHead>
                  <TableHead className="font-semibold text-center border-r border-border">{t("approval.lines")}</TableHead>
                  {showActions && (
                    <TableHead className="w-10 text-center">{t("approval.actions")}</TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((group) => {
                  const weekDisplay = getWeekDisplayInfo(group.week_start_date);
                  const key = `${group.period_id}:${group.engagement_id}`;
                  return (
                    <TableRow key={key}>
                      <TableCell className="font-medium text-left border-r border-border">
                        {group.staff.short_name || `${group.staff.first_name} ${group.staff.last_name}`}
                      </TableCell>
                      <TableCell className="text-left border-r border-border">
                        <span className="text-muted-foreground mr-2">
                          {t("timesheet.week")} {weekDisplay.isValid ? weekDisplay.weekNumber : "—"}, {weekDisplay.isValid ? weekDisplay.fiscalYear : "—"}
                        </span>
                        <span className="text-sm">({formatReversalWeekRange(group.week_start_date)})</span>
                      </TableCell>
                      <TableCell className="text-left border-r border-border">
                        {group.engagement.engagement_code ? `${group.engagement.engagement_code} - ` : ""}
                        {group.engagement.engagement_name}
                      </TableCell>
                      <TableCell className="text-right font-mono border-r border-border">
                        {group.approvedLineCount}
                      </TableCell>
                      {showActions && (
                        <TableCell className="text-center">
                          {canActOnGroup(group) && renderRowAction(group, "desktop")}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {/* Mobile: tarjetas (< md) */}
          <div className="space-y-2 md:hidden">
            {filtered.map((group) => {
              const weekDisplay = getWeekDisplayInfo(group.week_start_date);
              const key = `${group.period_id}:${group.engagement_id}`;
              return (
                <Card key={key} className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {group.staff.short_name || `${group.staff.first_name} ${group.staff.last_name}`}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {t("timesheet.week")} {weekDisplay.isValid ? weekDisplay.weekNumber : "—"}, {weekDisplay.isValid ? weekDisplay.fiscalYear : "—"}
                        {" "}({formatReversalWeekRange(group.week_start_date)})
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {group.engagement.engagement_code ? `${group.engagement.engagement_code} - ` : ""}
                        {group.engagement.engagement_name}
                      </p>
                    </div>
                    <span className="font-mono text-sm text-foreground shrink-0">
                      {group.approvedLineCount} {t("approval.lines")}
                    </span>
                  </div>
                  {showActions && canActOnGroup(group) && renderRowAction(group, "mobile")}
                </Card>
              );
            })}
          </div>
        </>
      )}

      <TimesheetReversalDialog
        open={activeGroup !== null}
        onOpenChange={(next) => {
          if (!next) closeDialog();
        }}
        onConfirm={handleConfirm}
        isPending={requestReversal.isPending || executeReversal.isPending}
        confirmLabel={dialogMode === "revert" ? t("approval.revert") : t("approval.requestReversal")}
        title={dialogMode === "revert" ? t("approval.revertDialogTitle") : undefined}
        description={dialogMode === "revert" ? t("approval.revertDialogDescription") : undefined}
      />
    </div>
  );
}
