import { useTranslation } from "react-i18next";
import { formatHours } from "@/lib/formatHours";
import { StaffingRowSubtitle } from "@/components/dashboard/StaffingRowSubtitle";
import type { StaffingView } from "@/components/dashboard/tabs/encargoOverviewAggregation";

// Vista móvil (< md) de la tabla de Staffing: una tarjeta por persona con los mismos números que la
// tabla, el pie de presupuesto y el TOTAL (AGENTS.md: las tablas pasan a tarjetas en móvil;
// review.md it.4 R4-01). Se carga con React.lazy solo en móvil: no pesa en el chunk de EncargoTab.

export default function StaffingCards({ view }: { view: StaffingView }) {
  const { t, i18n } = useTranslation();
  const fmt = (n: number) => formatHours(n, i18n.language);
  const hasFooter = view.outOfPeriodBudget > 0 || view.undistributedBudget > 0;

  const figures = (v: { reference: number; approved: number; pending: number; executed: number }) => (
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
      <div>
        <dt className="text-muted-foreground">{t("dashboard.encargo.staffing.refBudget")}</dt>
        <dd className="font-mono text-muted-foreground">{fmt(v.reference)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t("dashboard.encargo.approved")}</dt>
        <dd className="font-mono">{fmt(v.approved)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t("dashboard.encargo.pending")}</dt>
        <dd className="font-mono">{fmt(v.pending)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t("dashboard.encargo.executed")}</dt>
        <dd className="font-mono font-semibold">{fmt(v.executed)}</dd>
      </div>
    </dl>
  );

  return (
    <div className="space-y-2" data-testid="staffing-cards">
      {view.rows.length === 0 && !hasFooter && (
        <p className="text-center text-muted-foreground py-4 text-sm">{t("dashboard.encargo.staffing.noRows")}</p>
      )}
      {view.rows.map((row) => (
        <div key={row.staff_id} className="rounded-md border border-border p-3 text-sm">
          <div className="font-medium">{row.display_name}</div>
          <div className="text-xs text-muted-foreground">
            <StaffingRowSubtitle row={row} />
          </div>
          {figures({ reference: row.reference_hours, approved: row.approved, pending: row.pending, executed: row.executed })}
        </div>
      ))}
      {view.outOfPeriodBudget > 0 && (
        <div className="flex justify-between gap-2 px-1 text-sm italic text-muted-foreground">
          <span>{t("dashboard.encargo.staffing.outOfPeriodBudget")}</span>
          <span className="font-mono not-italic">{fmt(view.outOfPeriodBudget)}</span>
        </div>
      )}
      {view.undistributedBudget > 0 && (
        <div className="flex justify-between gap-2 px-1 text-sm italic text-muted-foreground">
          <span>{t("dashboard.encargo.staffing.undistributedBudget")}</span>
          <span className="font-mono not-italic">{fmt(view.undistributedBudget)}</span>
        </div>
      )}
      <div className="rounded-md bg-muted/40 p-3 text-sm font-bold">
        <div>{t("dashboard.encargo.total")}</div>
        {figures(view.totals)}
      </div>
    </div>
  );
}
