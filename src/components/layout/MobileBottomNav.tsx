import { useLocation, useNavigate } from "react-router-dom";
import { LayoutDashboard, Grid3X3, Timer, Menu, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useAuthorization } from "@/hooks/useAuthorization";

interface MobileBottomNavProps {
  onMoreClick: () => void;
}

interface NavTabProps {
  icon: LucideIcon;
  label: string;
  active: boolean;
  onClick: () => void;
  /** "Más" abre un panel (drawer), no navega. */
  ariaHasPopup?: boolean;
}

/**
 * Pestaña de la barra inferior móvil.
 * - Activa: píldora detrás del ícono (mismo bg-sidebar-accent que el ítem activo de la barra
 *   lateral de escritorio) y etiqueta en negrita; antes solo cambiaba el tono del texto.
 * - Al tocar: leve reducción (active:scale-95); hover no existe en pantallas táctiles.
 * - Horizontal (landscape): ícono y etiqueta lado a lado para que la barra baje a 48px.
 */
function NavTab({ icon: Icon, label, active, onClick, ariaHasPopup }: NavTabProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-haspopup={ariaHasPopup ? "dialog" : undefined}
      className={cn(
        // Vertical: contenido alineado arriba, para que los íconos queden en la misma línea aunque
        // una etiqueta ocupe 2 líneas ("Registros de Tiempo"); centrado, ese ícono subía.
        // 6px + píldora 28px + 2px + 2 líneas de 11px ≈ 64px (h-16).
        "flex flex-1 min-w-0 h-full flex-col items-center justify-start gap-0.5 px-1 pt-1.5 transition-[color,transform] duration-150",
        "landscape:flex-row landscape:justify-center landscape:gap-1.5 landscape:pt-0",
        "active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/60",
        active
          ? "text-sidebar-accent-foreground"
          : "text-sidebar-foreground/70 hover:text-sidebar-foreground",
      )}
    >
      <span
        data-testid="nav-tab-indicator"
        className={cn(
          "flex h-7 w-12 shrink-0 items-center justify-center rounded-full transition-colors landscape:h-7 landscape:w-9",
          active && "bg-sidebar-accent",
        )}
      >
        <Icon className="h-5 w-5" />
      </span>
      <span
        className={cn(
          "line-clamp-2 max-w-full text-center text-[11px] leading-tight landscape:line-clamp-1",
          active ? "font-semibold" : "font-medium",
        )}
      >
        {label}
      </span>
    </button>
  );
}

export function MobileBottomNav({ onMoreClick }: MobileBottomNavProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { can } = useAuthorization();

  // FASE 5: Dashboard siempre; Hoja de Tiempo / Cronómetro por permiso
  // (roles sin Registros de Tiempo — Contabilidad/TH/Cobranzas — no los ven).
  const navItems = [
    { path: "/", icon: LayoutDashboard, labelKey: "nav.dashboard", show: true },
    { path: "/timesheet", icon: Grid3X3, labelKey: "nav.timeSheet", show: can("timesheet.read") },
    { path: "/tracker", icon: Timer, labelKey: "nav.tracker", show: can("time_entry.read") },
  ].filter((i) => i.show);

  // Coincidencia por ruta, no por prefijo de texto: /timesheet/assignments y /timesheet/approvals
  // se abren desde "Más" y no deben marcar la pestaña Hoja de Tiempo. /tracker/new y
  // /tracker/:id sí son subpantallas de Registros de Tiempo.
  const isActive = (path: string) => {
    const { pathname } = location;
    if (path === "/tracker") return pathname === path || pathname.startsWith(`${path}/`);
    return pathname === path;
  };

  // Rutas que no son una pestaña (Clientes, Encargos, ...) se abren desde "Más": se marca
  // "Más" para no perder la referencia de dónde se está.
  const isMoreActive = !navItems.some((item) => isActive(item.path));

  return (
    <nav
      className="fixed bottom-0 inset-x-0 z-[100] bg-sidebar border-t border-sidebar-border md:hidden safe-area-bottom"
    >
      <div className="flex items-stretch justify-around h-16 landscape:h-12">
        {navItems.map((item) => (
          <NavTab
            key={item.path}
            icon={item.icon}
            label={t(item.labelKey)}
            active={isActive(item.path)}
            onClick={() => navigate(item.path)}
          />
        ))}
        <NavTab
          icon={Menu}
          label={t("common.more")}
          active={isMoreActive}
          onClick={onMoreClick}
          ariaHasPopup
        />
      </div>
    </nav>
  );
}
