import type { ComplianceWeekStatus } from "@/components/dashboard/tabs/personalOverviewTypes";
import { formatAmount } from "@/lib/utils";

// dash_personal (plan_v2.md §4, §5.2): rótulos y clases compartidos por las tarjetas de Personal.

export const CARD_CLASS = "bg-card/80 backdrop-blur-sm border-border";

export const COMPLIANCE_STATUS_KEY: Record<ComplianceWeekStatus, string> = {
  APPROVED: "dashboard.personal.compliance.status.approved",
  PENDING: "dashboard.personal.compliance.status.pending",
  REJECTED: "dashboard.personal.compliance.status.rejected",
  DRAFT: "dashboard.personal.compliance.status.draft",
  NOT_SUBMITTED: "dashboard.personal.compliance.status.notSubmitted",
  NOT_LOGGED: "dashboard.personal.compliance.status.notLogged",
  FUTURE: "dashboard.personal.compliance.status.future",
};

/** Gris sin enviar, amarillo pendiente, verde aprobada, rojo rechazada (decisiones.md §4.1). */
export const COMPLIANCE_STATUS_CLASSES: Record<ComplianceWeekStatus, string> = {
  APPROVED: "bg-success/10 text-success border-success/30",
  PENDING: "bg-warning/10 text-warning border-warning/30",
  REJECTED: "bg-destructive/10 text-destructive border-destructive/30",
  DRAFT: "bg-muted text-muted-foreground border-border",
  NOT_SUBMITTED: "bg-muted text-muted-foreground border-border",
  NOT_LOGGED: "bg-muted text-muted-foreground border-border",
  FUTURE: "bg-muted/50 text-muted-foreground border-border",
};

// Un solo mapa para gastos y solicitudes: aprobado_gerente se etiqueta "Pendiente de
// contabilidad" en AMBOS dominios y ningún valor real de ambos enums choca entre sí.
export const FUND_STATUS_KEY: Record<string, string> = {
  borrador: "dashboard.personal.funds.status.draft",
  pendiente_aprobacion: "dashboard.personal.funds.status.pendingApproval",
  aprobado_gerente: "dashboard.personal.funds.status.pendingAccounting",
  observado: "dashboard.personal.funds.status.observed",
  rechazado: "dashboard.personal.funds.status.rejected",
  revisado_asistente: "dashboard.personal.funds.status.reviewed",
  fondos_entregados: "dashboard.personal.funds.status.delivered",
  en_liquidacion: "dashboard.personal.funds.status.inSettlement",
  cerrado: "dashboard.personal.funds.status.reviewed",
  vencido: "dashboard.personal.funds.status.expired",
};

export const FUNCTION_LABEL_KEY: Record<string, string> = {
  "0": "dashboard.personal.function.administrative",
  "1": "dashboard.personal.function.client",
  "2": "dashboard.personal.function.training",
  "3": "dashboard.personal.function.quality",
  // Datos legados sin función: se tratan como Cliente.
  null: "dashboard.personal.function.client",
};

/** Entero con separador de miles; el valor exacto va en `title` con formatHours(). */
export function formatRounded(n: number, language: string): string {
  return formatAmount(n, language?.toLowerCase().startsWith("es") ? "es" : "en");
}

/** Viernes de la semana que empieza en `weekStart` (lunes), sin corrimiento por zona horaria. */
export function fridayOf(weekStart: string): string {
  const [y, m, d] = weekStart.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 4)).toISOString().slice(0, 10);
}
