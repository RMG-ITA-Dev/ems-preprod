import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { formatHours } from "@/lib/formatHours";
import type { GroupedBreakdownCategory } from "@/components/dashboard/tabs/encargoOverviewAggregation";

// Vista móvil (< md) del desglose Categoría -> Actividad de Encargo: una tarjeta por categoría con
// sus actividades como líneas, y el TOTAL (AGENTS.md: las tablas pasan a tarjetas en móvil;
// review.md it.5 R5-02). Se carga con React.lazy solo en móvil: no pesa en el chunk de EncargoTab.

interface Props {
  groups: GroupedBreakdownCategory[];
  total: { budget_hours: number; actual_hours: number; variance_hours: number };
}

export default function CategoryActivityCards({ groups, total }: Props) {
  const { t, i18n } = useTranslation();
  const fmt = (n: number) => formatHours(n, i18n.language);
  const sign = (n: number) => (n >= 0 ? "+" : "");
  const varianceClass = (n: number) => (n >= 0 ? "text-success" : "text-destructive");

  const figures = (budget: number, actual: number, variance: number, className = "") => (
    <dl className={cn("mt-1 grid grid-cols-3 gap-x-2 text-xs", className)}>
      <div>
        <dt className="text-muted-foreground">{t("dashboard.encargo.budget")}</dt>
        <dd className="font-mono">{fmt(budget)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t("dashboard.encargo.executed")}</dt>
        <dd className="font-mono">{fmt(actual)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t("dashboard.encargo.variance")}</dt>
        <dd className={cn("font-mono", varianceClass(variance))}>
          {sign(variance)}
          {fmt(variance)}
        </dd>
      </div>
    </dl>
  );

  return (
    <div className="space-y-2 px-4 pb-4" data-testid="category-activity-cards">
      {groups.map((group) => (
        <div key={group.category_id ?? "none"} className="rounded-md border border-border p-3 text-sm">
          <div className="font-medium">
            {group.category_name ?? t("dashboard.encargo.unclassified")}
            {group.over_budget && (
              <AlertTriangle
                className="h-3.5 w-3.5 text-destructive inline-block ml-1.5"
                aria-label={t("dashboard.encargo.overBudget")}
              />
            )}
            {group.budget_hours === 0 && group.actual_hours > 0 && (
              <>
                <AlertTriangle
                  className="h-3.5 w-3.5 text-warning inline-block ml-1.5"
                  aria-label={t("dashboard.encargo.noBudget")}
                />
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">({t("dashboard.encargo.noBudget")})</span>
              </>
            )}
          </div>
          {figures(group.budget_hours, group.actual_hours, group.variance_hours)}
          {group.activities.map((activity) => (
            <div key={activity.activity_id} className="mt-2 border-t border-border/60 pt-1 text-muted-foreground">
              <div className="text-xs">{activity.activity_description ?? activity.activity_code}</div>
              {figures(activity.budget_hours, activity.actual_hours, activity.variance_hours)}
            </div>
          ))}
        </div>
      ))}
      <div className="rounded-md bg-muted/40 p-3 text-sm font-bold">
        <div>{t("dashboard.encargo.total")}</div>
        {figures(total.budget_hours, total.actual_hours, total.variance_hours)}
      </div>
    </div>
  );
}
