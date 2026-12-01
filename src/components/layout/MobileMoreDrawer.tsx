import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Users,
  Briefcase,
  TableProperties,
  ClipboardList,
  CheckSquare,
  ListChecks,
  UserCog,
  Settings,
  LogOut,
  UserCheck,
  UserX,
  Wallet,
  Banknote,
  Receipt,
  CalendarRange,
  ChartColumnDecreasing,
  HandCoins,
  ShieldCheck,
} from "lucide-react";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/hooks/useAuth";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { useAuthorization } from "@/hooks/useAuthorization";
import { showsClientEngagementsMenu, showsWorkMatrixAndOrdersMenus } from "@/lib/engagementRoleAccess";
import { canDoCollections } from "@/lib/collectionsAccess";
import { useManagesAnyOt } from "@/hooks/useFundRequests";
import { canSeeGaps, canSeePlanning } from "@/lib/schedulerAccess";
import { isSchedulerEnabled } from "@/lib/schedulerFeature";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { accountDisplayName, accountInitials, roleReplacesCategory } from "@/lib/userDisplay";
import { useProfilePhoto } from "@/hooks/useProfilePhoto";

interface MobileMoreDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface DrawerNavItem {
  path: string;
  icon: typeof Users;
  labelKey: string;
  show: boolean;
}

export function MobileMoreDrawer({ open, onOpenChange }: MobileMoreDrawerProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { user, signOut } = useAuth();
  // Foto de Microsoft (solo si se ingresó con Microsoft); si no hay, las iniciales.
  const profilePhoto = useProfilePhoto(user?.id);
  const { data: staffRecord } = useCurrentStaff();
  const { can, roleKey } = useAuthorization();
  // Roles de soporte: su categoría es solo de tarifa ("Asistente" para TH), se muestra el rol.
  const staffChipLabel = roleReplacesCategory(roleKey)
    ? t(`authz.role.${roleKey}`)
    : staffRecord?.category?.category_name;
  const isAdmin = roleKey === "admin";
  const { data: managesAnyOt } = useManagesAnyOt(staffRecord?.staff_id);
  // Fase 3 — Scheduler: mismos predicados que AppSidebar/App.tsx
  // (src/lib/schedulerAccess.ts). Fuente del rol: role_key (no el enum
  // legacy) — ver el comentario de cabecera de schedulerAccess.ts.
  const schedulerEnabled = isSchedulerEnabled();
  const canSeeSchedulerPlanning = schedulerEnabled && canSeePlanning(roleKey);
  const canSeeSchedulerGaps = schedulerEnabled && canSeeGaps(roleKey);

  const userInitials = staffRecord?.initials
    ? staffRecord.initials
    : staffRecord
      ? `${staffRecord.first_name[0]}${staffRecord.last_name[0]}`.toUpperCase()
      : accountInitials(user?.user_metadata, user?.email);

  const displayName = staffRecord
    ? `${staffRecord.first_name} ${staffRecord.last_name}`
    : accountDisplayName(user?.user_metadata);

  const handleNavigate = (path: string) => {
    navigate(path);
    onOpenChange(false);
  };

  const handleSignOut = async () => {
    await signOut();
    onOpenChange(false);
  };

  // FASE 5: cada ítem por permiso; aprobación de fondos conserva acceso relacional.
  const mainItems: DrawerNavItem[] = [
    { path: "/clients", icon: Users, labelKey: "nav.clients", show: can("client.read") },
    { path: "/engagements", icon: Briefcase, labelKey: "nav.engagements", show: can("engagement.read") && showsClientEngagementsMenu(roleKey) },
    { path: "/administrative-engagements", icon: Briefcase, labelKey: "nav.administrativeEngagements", show: true },
    { path: "/worksheets", icon: TableProperties, labelKey: "nav.workMatrix", show: can("worksheet.read") && showsWorkMatrixAndOrdersMenus(roleKey) },
    { path: "/work-orders", icon: ClipboardList, labelKey: "nav.workOrders", show: can("work_order.read") && showsWorkMatrixAndOrdersMenus(roleKey) },
  ].filter((i) => i.show);

  const operationsItems: DrawerNavItem[] = [
    // 0922-190: sin permiso — mismo criterio que AppSidebar.tsx.
    { path: "/timesheet/assignments", icon: ListChecks, labelKey: "nav.myAssignments", show: roleKey !== "risk_supervisor" && roleKey !== "hr_analyst" },
    { path: "/timesheet/approvals", icon: CheckSquare, labelKey: "nav.timesheetApprovals", show: can("timesheet_approval.read") },
    // 1028-213: módulo de Riesgos, mismo predicado que AppSidebar.tsx.
    { path: "/risks", icon: ShieldCheck, labelKey: "nav.risks", show: can("work_order.risk.read") },
    // Cobranzas: mismo predicado que AppSidebar (canDoCollections). Faltaba acá, así que en
    // móvil —donde el sidebar no existe— Contabilidad no tenía cómo llegar a la pantalla.
    { path: "/collections", icon: HandCoins, labelKey: "nav.collections", show: canDoCollections(roleKey) },
  ].filter((i) => i.show);

  const expensesItems: DrawerNavItem[] = [
    { path: "/fund-requests/work-orders", icon: Receipt, labelKey: "nav.fundRequestWorkOrders", show: can("expense_settlement.read") },
    { path: "/fund-requests", icon: Wallet, labelKey: "nav.fundRequests", show: can("fund_request.read") },
    { path: "/fund-requests/approvals", icon: CheckSquare, labelKey: "nav.fundRequestApprovals", show: can("fund_approval.read") || !!managesAnyOt },
    { path: "/fund-requests/disbursements", icon: Banknote, labelKey: "nav.fundRequestDisbursements", show: can("fund_disbursement.read") },
  ].filter((i) => i.show);

  // Mismo predicado que AppSidebar.tsx — la matriz no puede divergir entre sidebar y drawer
  // (plan_merge_sche_rolper.md §G2). `account.password.change` es el permiso que la matriz da a
  // los 23 roles: sin él, cualquier rol de solo-lectura pierde su única forma de llegar al tab de
  // Cuenta para cambiar su contraseña.
  const canSeeSettings =
    isAdmin ||
    can("account.password.change") ||
    can("industry.read") ||
    can("competency.read") ||
    can("category_rate.read") ||
    can("activity_code.read") ||
    can("expense_type.read") ||
    can("holiday.read") ||
    can("user_role.read") ||
    can("global_settings.update");
  const adminItems: DrawerNavItem[] = [
    { path: "/staff", icon: UserCog, labelKey: "nav.staff", show: can("staff.read") },
    { path: "/settings", icon: Settings, labelKey: "nav.settings", show: canSeeSettings },
  ].filter((i) => i.show);

  const renderGroup = (label: string, items: DrawerNavItem[]) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider px-3 mb-2">
          {label}
        </p>
        {items.map((item) => (
          <button
            key={item.path}
            onClick={() => handleNavigate(item.path)}
            className="flex items-center gap-3 w-full px-3 py-3 rounded-lg text-foreground hover:bg-muted transition-colors"
          >
            <item.icon className="h-5 w-5 text-muted-foreground" />
            <span className="text-sm font-medium">{t(item.labelKey)}</span>
          </button>
        ))}
      </div>
    );
  };

  // Fase 3 — Scheduler: Gap Reporting solo para roles firmwide.
  const planningItems: DrawerNavItem[] = [
    { path: "/scheduler", icon: CalendarRange, labelKey: "nav.scheduler", show: true },
    { path: "/scheduler/gaps", icon: ChartColumnDecreasing, labelKey: "nav.schedulerGaps", show: canSeeSchedulerGaps },
  ].filter((i) => i.show);

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[85vh]">
        <DrawerHeader className="text-left">
          <DrawerTitle>{t("common.menu")}</DrawerTitle>
        </DrawerHeader>

        {/* Profile section */}
        <div className="px-4 pb-4 mb-2 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-accent flex items-center justify-center flex-shrink-0">
              {profilePhoto ? (
                <img src={profilePhoto} alt={displayName ?? ""} className="h-full w-full rounded-full object-cover" />
              ) : (
                <span className="text-accent-foreground font-medium text-sm">{userInitials}</span>
              )}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">{displayName || t("common.user")}</p>
              <p className="text-xs text-muted-foreground truncate">{user?.email}</p>
            </div>
          </div>
          <div className="mt-2 px-1">
            {staffRecord ? (
              <div className="flex items-center gap-2 text-xs">
                <UserCheck className="h-3.5 w-3.5 text-success" />
                <span className="text-muted-foreground">{t("header.linkedToStaff")} </span>
                {staffChipLabel && (
                  <Badge variant="secondary" className="text-xs">
                    {staffChipLabel}
                  </Badge>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <UserX className="h-3.5 w-3.5" />
                <span>{t("header.notLinkedToStaff")}</span>
              </div>
            )}
            <div className="flex items-center justify-between mt-2 px-1">
              <span className="text-xs text-muted-foreground">{t("theme.label")}</span>
              <ThemeToggle />
            </div>
          </div>
        </div>

        <div className="px-4 space-y-3 overflow-y-auto pb-[calc(5rem+env(safe-area-inset-bottom,0px))]">
          {renderGroup(t("nav.main"), mainItems)}
          {canSeeSchedulerPlanning && renderGroup(t("nav.planning"), planningItems)}
          {renderGroup(t("nav.operations"), operationsItems)}
          {renderGroup(t("nav.expenses"), expensesItems)}
          {renderGroup(t("nav.administration"), adminItems)}

          {/* Sign Out */}
          <div className="pt-2 border-t border-border">
            <button
              onClick={handleSignOut}
              className="flex items-center gap-3 w-full px-3 py-3 rounded-lg text-destructive hover:bg-destructive/10 transition-colors"
            >
              <LogOut className="h-5 w-5" />
              <span className="text-sm font-medium">{t("nav.signOut")}</span>
            </button>
          </div>

          <div className="flex flex-col items-center gap-2 pt-2">
            <img
              src="/logo-claro.png"
              alt="Ruizmier Group"
              className="h-6 w-auto dark:hidden"
            />
            <img
              src="/logo-oscuro.png"
              alt="Ruizmier Group"
              className="h-6 w-auto hidden dark:block"
            />
            <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              v{__APP_VERSION__}
            </span>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
