import { Suspense, lazy } from "react";
import { useTranslation } from "react-i18next";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatHours } from "@/lib/formatHours";
import { useIsMobile } from "@/hooks/useMobile";
import { StaffingRowSubtitle } from "@/components/dashboard/StaffingRowSubtitle";
import type { StaffingView } from "@/components/dashboard/tabs/encargoOverviewAggregation";

// Vista móvil (< md): tarjetas por persona (AGENTS.md; review.md it.4 R4-01), cargada bajo demanda
// para que el chunk de la pestaña no cargue con ella en escritorio.
const StaffingCards = lazy(() => import("@/components/dashboard/StaffingCards"));

// 261215-horas_usadas (plan_v2 §5, §8; D26, D32): tabla de Staffing compartida por la tarjeta de
// Encargo y el diálogo de semanas. Cinco columnas -- Nombre, Presup. ref., Aprobadas,
// Pendientes, Ejecutadas --, dos filas de pie solo de presupuesto (colaboradores sin carga en la
// vista y presupuesto sin distribuir) y TOTAL. El presupuesto referencial va con menos énfasis
// (text-muted-foreground, CA-57) y NO genera alerta individual (D27). Por debajo de `md` (768 px)
// se muestran tarjetas con los mismos números (StaffingCards).

export function StaffingTable({ view }: { view: StaffingView }) {
  const { t, i18n } = useTranslation();
  const fmt = (n: number) => formatHours(n, i18n.language);
  const isMobile = useIsMobile();
  const hasFooter = view.outOfPeriodBudget > 0 || view.undistributedBudget > 0;

  if (isMobile) {
    return (
      <Suspense fallback={null}>
        <StaffingCards view={view} />
      </Suspense>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="text-xs">{t("dashboard.encargo.hoursDetail.staffName")}</TableHead>
          <TableHead className="text-xs text-right text-muted-foreground" title={t("dashboard.encargo.staffing.refBudgetHint")}>
            {t("dashboard.encargo.staffing.refBudget")}
          </TableHead>
          <TableHead className="text-xs text-right">{t("dashboard.encargo.approved")}</TableHead>
          <TableHead className="text-xs text-right">{t("dashboard.encargo.pending")}</TableHead>
          <TableHead className="text-xs text-right">{t("dashboard.encargo.executed")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {view.rows.length === 0 && !hasFooter ? (
          <TableRow>
            <TableCell colSpan={5} className="text-center text-muted-foreground py-4 text-sm">
              {t("dashboard.encargo.staffing.noRows")}
            </TableCell>
          </TableRow>
        ) : (
          view.rows.map((row) => (
            <TableRow key={row.staff_id} className="text-sm">
              <TableCell className="py-2">
                <div>{row.display_name}</div>
                <div className="text-xs text-muted-foreground">
                  <StaffingRowSubtitle row={row} />
                </div>
              </TableCell>
              <TableCell className="py-2 text-right font-mono text-muted-foreground">{fmt(row.reference_hours)}</TableCell>
              <TableCell className="py-2 text-right font-mono">{fmt(row.approved)}</TableCell>
              <TableCell className="py-2 text-right font-mono">{fmt(row.pending)}</TableCell>
              <TableCell className="py-2 text-right font-mono font-semibold">{fmt(row.executed)}</TableCell>
            </TableRow>
          ))
        )}
        {view.outOfPeriodBudget > 0 && (
          <TableRow className="text-sm text-muted-foreground">
            <TableCell className="py-1.5 italic">{t("dashboard.encargo.staffing.outOfPeriodBudget")}</TableCell>
            <TableCell className="py-1.5 text-right font-mono">{fmt(view.outOfPeriodBudget)}</TableCell>
            <TableCell colSpan={3} />
          </TableRow>
        )}
        {view.undistributedBudget > 0 && (
          <TableRow className="text-sm text-muted-foreground">
            <TableCell className="py-1.5 italic">{t("dashboard.encargo.staffing.undistributedBudget")}</TableCell>
            <TableCell className="py-1.5 text-right font-mono">{fmt(view.undistributedBudget)}</TableCell>
            <TableCell colSpan={3} />
          </TableRow>
        )}
        <TableRow className="bg-muted/40 font-bold text-sm">
          <TableCell className="py-2">{t("dashboard.encargo.total")}</TableCell>
          <TableCell className="py-2 text-right font-mono text-muted-foreground">{fmt(view.totals.reference)}</TableCell>
          <TableCell className="py-2 text-right font-mono">{fmt(view.totals.approved)}</TableCell>
          <TableCell className="py-2 text-right font-mono">{fmt(view.totals.pending)}</TableCell>
          <TableCell className="py-2 text-right font-mono">{fmt(view.totals.executed)}</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}
