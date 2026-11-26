import { useRef, useEffect, useLayoutEffect } from "react";
import {
  LayoutDashboard,
  Briefcase,
  FolderKanban,
  Users,
  Settings,
  FileText,
  CheckSquare,
  Timer,
  Grid3X3,
  ListChecks,
  TableProperties,
  Wallet,
  Banknote,
  Receipt,
  CalendarRange,
  ChartColumnDecreasing,
  HandCoins,
  ShieldCheck,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { NavLink } from "@/components/NavLink";
import { useAuthorization } from "@/hooks/useAuthorization";
import { showsClientEngagementsMenu, showsWorkMatrixAndOrdersMenus } from "@/lib/engagementRoleAccess";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { useManagesAnyOt } from "@/hooks/useFundRequests";
import { canSeeGaps, canSeePlanning } from "@/lib/schedulerAccess";
import { canDoCollections } from "@/lib/collectionsAccess";
import { isSchedulerEnabled } from "@/lib/schedulerFeature";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarFooter,
} from "@/components/ui/sidebar";

let savedSidebarScrollTop = 0;

const getSavedScrollTop = () => {
  if (savedSidebarScrollTop > 0) return savedSidebarScrollTop;
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return Number(window.sessionStorage.getItem("sidebar_scroll_top") || 0);
    }
  } catch {
    // ignore
  }
  return 0;
};

const setSavedScrollTop = (top: number) => {
  savedSidebarScrollTop = top;
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.setItem("sidebar_scroll_top", String(top));
    }
  } catch {
    // ignore
  }
};

interface NavItem {
  title: string;
  url: string;
  icon: typeof LayoutDashboard;
  show: boolean;
}

export function AppSidebar() {
  const { t } = useTranslation();
  const { can, roleKey } = useAuthorization();
  const isAdmin = roleKey === "admin";
  const { data: staffRecord } = useCurrentStaff();
  const { data: managesAnyOt } = useManagesAnyOt(staffRecord?.staff_id);
  const contentRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    const initialTop = getSavedScrollTop();
    if (initialTop > 0) {
      el.scrollTop = initialTop;
      const rafId = requestAnimationFrame(() => {
        if (el) {
          el.scrollTop = initialTop;
        }
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, []);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setSavedScrollTop(e.currentTarget.scrollTop);
  };

  useEffect(() => {
    return () => {
      if (contentRef.current) {
        setSavedScrollTop(contentRef.current.scrollTop);
      }
    };
  }, []);

  // Fase 3 — Scheduler: predicados compartidos con rutas/mobile drawer
  // (src/lib/schedulerAccess.ts) para que la matriz de roles nunca diverja.
  // Fuente del rol: role_key (no el enum legacy) — ver el comentario de
  // cabecera de schedulerAccess.ts.
  const schedulerEnabled = isSchedulerEnabled();
  const canSeeSchedulerPlanning = schedulerEnabled && canSeePlanning(roleKey);
  const canSeeSchedulerGaps = schedulerEnabled && canSeeGaps(roleKey);

  // FASE 5: cada ítem se muestra por permiso (has_permission vía useAuthorization).
  // La aprobación de fondos conserva el acceso relacional (manager de una OT).
  const mainNavItems: NavItem[] = [
    { title: t("nav.dashboard"), url: "/", icon: LayoutDashboard, show: true },
    {
      title: t("nav.clients"),
      url: "/clients",
      icon: Briefcase,
      show: can("client.read"),
    },
    {
      title: t("nav.engagements"),
      url: "/engagements",
      icon: FolderKanban,
      // Analista de TH (2026-10-27), Gerente de Contabilidad y Jefe de Secretaría (1110-220) no ven
      // encargos de Cliente: trabajan solo desde Encargos Administrativos.
      show: can("engagement.read") && showsClientEngagementsMenu(roleKey),
    },
    {
      title: t("nav.administrativeEngagements"),
      url: "/administrative-engagements",
      icon: FolderKanban,
      show: true,
    },
    {
      title: t("nav.workMatrix"),
      url: "/worksheets",
      icon: TableProperties,
      show: can("worksheet.read") && showsWorkMatrixAndOrdersMenus(roleKey),
    },
    {
      title: t("nav.workOrders"),
      url: "/work-orders",
      icon: FileText,
      show: can("work_order.read") && showsWorkMatrixAndOrdersMenus(roleKey),
    },
  ].filter((i) => i.show);

  const operationsItems: NavItem[] = [
    {
      title: t("nav.tracker"),
      url: "/tracker",
      icon: Timer,
      show: can("time_entry.read"),
    },
    {
      title: t("nav.timeSheet"),
      url: "/timesheet",
      icon: Grid3X3,
      show: can("timesheet.read"),
    },
    // 0922-190: sin permiso — accesible a todos los roles, la RLS acota los datos. Salvo el
    // Supervisor de Riesgos (decisión del operador 2026-10-26): no se le asigna a encargos. Ni
    // el Analista de Talento Humano (2026-10-27): no carga horas (sin timesheet.*/time_entry.*).
    {
      title: t("nav.myAssignments"),
      url: "/timesheet/assignments",
      icon: ListChecks,
      show: roleKey !== "risk_supervisor" && roleKey !== "hr_analyst",
    },
    {
      title: t("nav.timesheetApprovals"),
      url: "/timesheet/approvals",
      icon: CheckSquare,
      show: can("timesheet_approval.read"),
    },
    // 1028-213: módulo de Riesgos, por permiso propio (no por nombre de rol).
    {
      title: t("nav.risks"),
      url: "/risks",
      icon: ShieldCheck,
      show: can("work_order.risk.read"),
    },
    {
      // Cobranzas (Fase 8): Gerente de Contabilidad y Analista de Cobranzas. Va por ROL y no
      // por un permiso de la matriz porque cobranzas todavia no tiene uno: el mismo criterio
      // que usa is_collections_role() en la base, dicho una sola vez en collectionsAccess.
      title: t("nav.collections"),
      url: "/collections",
      icon: HandCoins,
      show: canDoCollections(roleKey),
    },
  ].filter((i) => i.show);

  const expensesItems: NavItem[] = [
    {
      // Gastos por OT (Fase 5): Gerente y Analista de Contabilidad.
      title: t("nav.fundRequestWorkOrders"),
      url: "/fund-requests/work-orders",
      icon: Receipt,
      show: can("expense_settlement.read"),
    },
    {
      title: t("nav.fundRequests"),
      url: "/fund-requests",
      icon: Wallet,
      show: can("fund_request.read"),
    },
    {
      title: t("nav.fundRequestApprovals"),
      url: "/fund-requests/approvals",
      icon: CheckSquare,
      show: can("fund_approval.read") || !!managesAnyOt,
    },
    {
      title: t("nav.fundRequestDisbursements"),
      url: "/fund-requests/disbursements",
      icon: Banknote,
      show: can("fund_disbursement.read"),
    },
  ].filter((i) => i.show);

  // Settings: visible si puede ver algún tab. Se evalúa por permisos de LECTURA,
  // no de escritura: los roles con acceso de solo consulta a los catálogos (p.ej.
  // ita_manager / tax_manager con industry.read, category_rate.read, ...) tienen
  // tabs que mostrar aunque no puedan crear nada. Gatear por *.create dejaba a
  // esos roles sin entrada al menú y, con ella, sin forma de llegar al tab de
  // Cuenta para cambiar su contraseña — permiso que la matriz da a los 23 roles.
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
  const adminItems: NavItem[] = [
    {
      title: t("nav.staff"),
      url: "/staff",
      icon: Users,
      show: can("staff.read"),
    },
    {
      title: t("nav.settings"),
      url: "/settings",
      icon: Settings,
      show: canSeeSettings,
    },
  ].filter((i) => i.show);

  const renderGroup = (label: string, items: NavItem[], mt?: boolean) => {
    if (items.length === 0) return null;
    return (
      <SidebarGroup className={mt ? "mt-3" : undefined}>
        <SidebarGroupLabel className="text-sidebar-muted text-xs font-medium uppercase tracking-wider px-3 mb-2">
          {label}
        </SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu>
            {items.map((item) => (
              <SidebarMenuItem key={item.url}>
                <SidebarMenuButton asChild tooltip={item.title}>
                  <NavLink
                    to={item.url}
                    end={
                      item.url === "/" ||
                      item.url === "/timesheet" ||
                      item.url === "/fund-requests"
                    }
                    className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground transition-colors"
                    activeClassName="bg-sidebar-accent text-sidebar-foreground font-medium"
                  >
                    <item.icon className="h-4 w-4" />
                    <span>{item.title}</span>
                  </NavLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    );
  };

  // Fase 3 — Scheduler: Gap Reporting solo para roles firmwide.
  const planningItems: NavItem[] = [
    {
      title: t("nav.scheduler"),
      url: "/scheduler",
      icon: CalendarRange,
      show: true,
    },
    {
      title: t("nav.schedulerGaps"),
      url: "/scheduler/gaps",
      icon: ChartColumnDecreasing,
      show: canSeeSchedulerGaps,
    },
  ].filter((i) => i.show);

  return (
    <Sidebar className="border-r-0" collapsible="offcanvas">
      <SidebarContent
        ref={contentRef}
        onScroll={handleScroll}
        className="px-3 pb-4"
      >
        <div className="h-16 flex flex-row items-center gap-2 px-3 pt-4 -mb-2 justify-start">
          <img
            src="/logo.png"
            alt="EMS"
            className="h-12 w-auto shrink-0 brightness-0 invert"
          />
          <p className="text-xs font-medium leading-tight text-left text-sidebar-foreground">
            {t("auth.brandTagline")}
          </p>
        </div>
        <hr className="mt-4 h-px shrink-0 border-0 bg-sidebar-foreground/10" />
        {renderGroup(t("nav.main"), mainNavItems)}
        {canSeeSchedulerPlanning &&
          renderGroup(t("nav.planning"), planningItems, true)}
        {renderGroup(t("nav.operations"), operationsItems, true)}
        {renderGroup(t("nav.expenses"), expensesItems, true)}
        {renderGroup(t("nav.administration"), adminItems, true)}
      </SidebarContent>

      <SidebarFooter className="p-4 border-t border-sidebar-border">
        <SidebarMenu>
          <SidebarMenuItem>
            <div className="flex flex-col items-center gap-2 justify-center">
              <img
                src="/logo-oscuro.png"
                alt="Ruizmier Group"
                className="h-7 w-auto brightness-0 invert opacity-70"
              />
              <span className="rounded-full border border-sidebar-border bg-sidebar-accent/40 px-2 py-0.5 text-[10px] font-medium text-sidebar-foreground/70">
                v{__APP_VERSION__}
              </span>
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
