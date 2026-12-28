import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuthorization } from "@/hooks/useAuthorization";
import type { PersonalApprovalSummary } from "@/components/dashboard/tabs/personalOverviewTypes";
import { CARD_CLASS } from "./personalLabels";

// dash_personal (plan_v2.md §8.2): pendientes que el usuario puede decidir. Visible si algún
// contador es mayor que cero, si tiene timesheet_approval.approve, o si la consulta falla y
// tiene ese permiso.

interface Props {
  data: PersonalApprovalSummary | undefined;
  isError: boolean;
  onRetry: () => void;
}

export default function PersonalApprovalsCard({ data, isError, onRetry }: Props) {
  const { t } = useTranslation();
  const { can } = useAuthorization();
  const canApproveHours = can("timesheet_approval.approve");

  const counters = data
    ? [
        { key: "workOrders", value: data.timesheets.work_orders },
        { key: "people", value: data.timesheets.people },
        { key: "requests", value: data.funds.requests },
        { key: "expenses", value: data.funds.expenses },
        { key: "requesters", value: data.funds.requesters },
      ]
    : [];
  const hasPending = counters.some((c) => c.value > 0);

  if (isError ? !canApproveHours : !data || (!hasPending && !canApproveHours)) return null;

  return (
    <Card className={CARD_CLASS}>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium">{t("dashboard.personal.management.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {isError ? (
          <div className="flex flex-wrap items-center gap-2" role="alert">
            <p className="text-sm text-destructive">{t("dashboard.personal.error.load")}</p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t("dashboard.personal.error.retry")}
            </Button>
          </div>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {counters.map((c) => (
                <div key={c.key} className="rounded-md border border-border p-2" data-testid={`approvals-${c.key}`}>
                  <dt className="text-xs text-muted-foreground">{t(`dashboard.personal.management.${c.key}`)}</dt>
                  <dd className="text-right text-xl font-bold font-mono">{c.value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-2">
              {can("timesheet_approval.read") && (canApproveHours || (data?.timesheets.people ?? 0) > 0) && (
                <Button variant="outline" size="sm" asChild>
                  <Link to="/timesheet/approvals">{t("dashboard.personal.management.approvals")}</Link>
                </Button>
              )}
              {(data?.funds.requests ?? 0) > 0 && (
                <Button variant="outline" size="sm" asChild>
                  <Link to="/fund-requests/approvals">{t("dashboard.personal.management.viewRequests")}</Link>
                </Button>
              )}
              {(data?.funds.expenses ?? 0) > 0 && (
                <Button variant="outline" size="sm" asChild>
                  <Link to="/fund-requests/approvals?tab=expenses">{t("dashboard.personal.management.viewExpenses")}</Link>
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
