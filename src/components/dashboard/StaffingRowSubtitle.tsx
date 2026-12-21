import { useTranslation } from "react-i18next";
import type { StaffingViewRow } from "@/components/dashboard/tabs/encargoOverviewAggregation";

// Categoría de la persona y marcas de su fila de Staffing (socio del encargo, sin asignación, sin
// presupuesto). La comparten la tabla (escritorio) y las tarjetas (móvil) para decir lo mismo.
export function StaffingRowSubtitle({ row }: { row: StaffingViewRow }) {
  const { t } = useTranslation();
  const showPartnerHint =
    row.is_partner_exec && !!row.own_category_name && row.own_category_name !== row.category_name;
  return (
    <>
      {row.category_name ?? t("dashboard.encargo.unclassified")}
      {showPartnerHint && <> · {t("dashboard.encargo.partnerCategoryHint", { category: row.own_category_name })}</>}
      {!row.has_assignment && <> · {t("dashboard.encargo.unassigned")}</>}
      {!row.has_budget && <> · {t("dashboard.encargo.noBudget")}</>}
    </>
  );
}
