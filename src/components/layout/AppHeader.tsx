import { Menu, LogOut, UserCheck, UserX, Sun, Moon, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { NotificationsPanel } from "@/components/layout/NotificationsPanel";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTheme } from "@/components/theme/ThemeProvider";
import { Badge } from "@/components/ui/badge";
import { RunningTimerChip } from "@/components/tracker/RunningTimerChip";
import { ExchangeRateIndicator } from "@/components/layout/ExchangeRateIndicator";
import { FiscalWeekIndicator } from "@/components/layout/FiscalWeekIndicator";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { useAuthorization } from "@/hooks/useAuthorization";
import { accountDisplayName, accountInitials, roleReplacesCategory } from "@/lib/userDisplay";
import { useProfilePhoto } from "@/hooks/useProfilePhoto";
import { useScrollToTopVisibility } from "@/hooks/useScrollToTopVisibility";
import { ScrollToTopButton } from "@/components/layout/ScrollToTopButton";
import { useCallback, useRef } from "react";

const THEME_OPTIONS = [
  { value: "light", icon: Sun },
  { value: "system", icon: Monitor },
  { value: "dark", icon: Moon },
] as const;

interface AppHeaderProps {
  title?: string;
  focusMode?: boolean;
}

export function AppHeader({ title = "Dashboard", focusMode }: AppHeaderProps) {
  const { t } = useTranslation();
  const { user, signOut } = useAuth();
  // Foto de Microsoft (solo si se ingresó con Microsoft); si no hay, las iniciales.
  const profilePhoto = useProfilePhoto(user?.id);
  const { data: staffRecord } = useCurrentStaff();
  const { roleKey } = useAuthorization();
  // Roles de soporte: su categoría es solo de tarifa ("Asistente" para TH), se muestra el rol.
  const staffChipLabel = roleReplacesCategory(roleKey)
    ? t(`authz.role.${roleKey}`)
    : staffRecord?.category?.category_name;
  const { theme, setTheme } = useTheme();
  const { state: sidebarState } = useSidebar();
  const navigate = useNavigate();
  // From md the sidebar (offcanvas) shows the EMS logo while expanded; AppLayout does not render
  // it in focus mode.
  const sidebarLogoVisible = !focusMode && sidebarState === "expanded";

  const displayName = staffRecord
    ? (staffRecord.short_name || `${staffRecord.first_name} ${staffRecord.last_name}`)
    : accountDisplayName(user?.user_metadata);

  const userInitials = staffRecord?.initials
    ? staffRecord.initials
    : staffRecord
      ? `${staffRecord.first_name[0]}${staffRecord.last_name[0]}`.toUpperCase()
      : accountInitials(user?.user_metadata, user?.email);

  const handleSignOut = async () => {
    await signOut();
    navigate("/auth");
  };

  // En pantallas bajas el header se aparta al bajar (plan-boton-volver-arriba-consolidado §4.6),
  // salvo con un menú propio abierto o con foco de teclado adentro.
  const headerRef = useRef<HTMLElement>(null);
  const canHideHeader = useCallback(() => {
    const el = headerRef.current;
    if (!el) return true;
    if (el.querySelector('[aria-expanded="true"]')) return false;
    try {
      return !el.querySelector(":focus-visible");
    } catch {
      return !el.contains(document.activeElement);
    }
  }, []);
  const { showBackToTop, headerHidden, revealHeader } = useScrollToTopVisibility({ canHideHeader });

  return (
    // Sticky fuera de <main>: su scrollport es la ventana, así que sí se fija (el sticky inerte del
    // bug 0722-158 es solo para lo que está dentro de <main>). z-40: debajo de menús y diálogos (z-50).
    <header
      ref={headerRef}
      onFocus={revealHeader}
      data-hidden={headerHidden}
      className={cn(
        "sticky top-0 z-40 print:static h-16 border-b border-border bg-card px-4 md:px-6 flex gap-3 md:gap-0 md:grid md:grid-cols-[1fr_auto_1fr] items-center",
        "transition-transform duration-200 motion-reduce:transition-none",
        headerHidden && "-translate-y-full",
      )}
    >
      {/* Left zone: trigger + title */}
      <div className="flex items-center gap-4 min-w-0 flex-1">
        {!focusMode && (
          <div className="hidden md:block">
            <SidebarTrigger>
              <Menu className="h-5 w-5" />
            </SidebarTrigger>
          </div>
        )}
        <h1 
          className="text-sm md:text-base font-semibold text-foreground truncate"
          title={title}
        >
          {title}
        </h1>
      </div>

      {/* Center zone: brand. Full name from xl, where it fits next to the right zone. Below xl,
          the logo only when the sidebar (which already shows it) is not on screen: phones (< md),
          focus mode, or sidebar collapsed — otherwise there would be two EMS logos side by side. */}
      {/* The zone is a stable slot (min 44 px) shared with "Back to top": past one screen of scroll
          the brand fades out and the button takes its place, so neither the title nor the right
          zone moves when it appears. */}
      <div className="flex items-center justify-center px-2 shrink-0">
        <div className="relative flex min-w-11 items-center justify-center">
          <div
            className={cn(
              "flex items-center justify-center transition-[opacity,visibility] duration-150 motion-reduce:transition-none",
              showBackToTop ? "invisible opacity-0" : "visible opacity-100",
            )}
          >
            <img
              src="/logo.png"
              alt="EMS"
              className={cn(
                "h-8 w-auto shrink-0 dark:brightness-0 dark:invert",
                sidebarLogoVisible ? "md:hidden" : "xl:hidden",
              )}
            />
            <span
              className="hidden xl:inline font-bold text-brand-teal-text text-xl leading-none whitespace-nowrap"
              style={{ fontFamily: '"IBM Plex Sans", system-ui, sans-serif' }}
            >
              {/* Dark mode: only "EMS 2.0" keeps the teal, so the brand does not compete with the page
                  title; in light mode the whole name stays teal. */}
              <span className="dark:text-foreground">RuizmierGroup - </span>EMS 2.0
            </span>
          </div>
          <ScrollToTopButton
            visible={showBackToTop}
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
          />
        </div>
      </div>

      {/* Right zone: running timer chip + fiscal week + exchange rate + bell + purple user name + avatar dropdown.
          No min-w-0 here on purpose: its 1fr track must keep at least the width of its content, so
          on narrow screens the title (left, truncated) gives way instead of this zone overlapping
          the brand. */}
      <div className="flex items-center gap-1.5 sm:gap-2 lg:gap-3 justify-self-end shrink-0">
        <RunningTimerChip />
        <FiscalWeekIndicator />
        <ExchangeRateIndicator />
        <NotificationsPanel />
        <div className="hidden sm:block">
          <ThemeToggle />
        </div>
        {/* Name only from lg; below that it is in the avatar menu. */}
        <span
          className="text-base font-bold text-brand-purple-text truncate max-w-48 hidden lg:inline"
          title={displayName || t("common.user")}
        >
          {displayName || t("common.user")}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            {/* En oscuro, bg-accent casi se funde con el header (2:1); el anillo marca el contorno. */}
            <button className="h-9 w-9 rounded-full bg-accent dark:ring-1 dark:ring-foreground/40 flex items-center justify-center cursor-pointer hover:opacity-90 transition-opacity shrink-0">
              {profilePhoto ? (
                <img src={profilePhoto} alt={displayName ?? ""} className="h-full w-full rounded-full object-cover" />
              ) : (
                <span className="text-accent-foreground font-medium text-sm">{userInitials}</span>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <div className="px-2 py-1.5">
              <p className="text-sm font-medium">{displayName || t("common.user")}</p>
              <p className="text-xs text-muted-foreground">{user?.email}</p>
            </div>
            <DropdownMenuSeparator />
            <div className="px-2 py-1.5">
              {staffRecord ? (
                // Texto arriba y categoría abajo: en una sola línea, una categoría larga
                // ("Gerente de Contabilidad") no entraba en el menú de 16rem y se deformaba.
                <div className="flex items-start gap-2 text-xs">
                  <UserCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                  <div className="flex min-w-0 flex-col items-start gap-1">
                    <span className="text-muted-foreground">{t("header.linkedToStaff")}</span>
                    {staffChipLabel && (
                      <Badge
                        variant="secondary"
                        className="max-w-full whitespace-normal break-words text-left text-xs leading-tight"
                      >
                        {staffChipLabel}
                      </Badge>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <UserX className="h-3.5 w-3.5" />
                  <span>{t("header.notLinkedToStaff")}</span>
                </div>
              )}
            </div>
            <DropdownMenuSeparator />
            {/* Below sm the theme button is hidden from the bar; the choice lives here instead. */}
            <div className="sm:hidden" data-testid="header-theme-options">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                {t("theme.label")}
              </DropdownMenuLabel>
              {THEME_OPTIONS.map(({ value, icon: Icon }) => (
                <DropdownMenuItem key={value} onClick={() => setTheme(value)}>
                  <Icon className="mr-2 h-4 w-4" />
                  {t(`theme.${value}`)}
                  {theme === value && <span className="ml-auto">&#10003;</span>}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </div>
            <DropdownMenuItem onClick={handleSignOut} className="text-destructive focus:text-destructive">
              <LogOut className="mr-2 h-4 w-4" />
              {t("nav.signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
