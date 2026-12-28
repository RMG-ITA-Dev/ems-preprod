import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Plus, Upload, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useAuthorization } from "@/hooks/useAuthorization";
import { cn } from "@/lib/utils";
import { buildCurrencyProgress, formatDDMMYYYY } from "@/components/dashboard/tabs/personalOverviewAggregation";
import type { PersonalFundRequest } from "@/components/dashboard/tabs/personalOverviewTypes";
import { CARD_CLASS, FUND_STATUS_KEY, formatRounded } from "./personalLabels";

// dash_personal (plan_v2.md §8.2, decisiones.md §4.1): única tarjeta de Fondos. "Crear solicitud"
// va al pie (también con la lista vacía) y "Subir gastos" es un botón de ícono por solicitud
// elegible. Las rutas y el servidor siguen validando; esto solo decide qué se ofrece.

interface Props {
  requests: PersonalFundRequest[];
  today: string;
}

export default function PersonalFundsCard({ requests, today }: Props) {
  const { t } = useTranslation();
  const { can } = useAuthorization();
  const canAddExpenses = can("fund_expense.read") && can("fund_expense.create");

  return (
    <Card className={CARD_CLASS}>
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-2">
          <Wallet className="h-4 w-4" />
          {t("dashboard.personal.funds.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("dashboard.personal.empty.noFunds")}</p>
        ) : (
          <div className="max-h-96 space-y-3 overflow-y-auto">
            {requests.map((fr) => (
              <FundRequestBlock key={fr.fund_request_id} fr={fr} today={today} canAddExpenses={canAddExpenses} />
            ))}
          </div>
        )}
        {can("fund_request.create") && (
          <Button variant="outline" size="sm" asChild>
            <Link to="/fund-requests/new">
              <Plus className="mr-1 h-4 w-4" />
              {t("dashboard.personal.funds.createRequest")}
            </Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function FundRequestBlock({
  fr,
  today,
  canAddExpenses,
}: {
  fr: PersonalFundRequest;
  today: string;
  canAddExpenses: boolean;
}) {
  const { t, i18n } = useTranslation();
  const blocks = buildCurrencyProgress(fr);
  const dueDateLabel = fr.due_back_date
    ? fr.due_back_date < today
      ? t("dashboard.personal.deadlines.fundOverdue")
      : fr.due_back_date === today
        ? t("dashboard.personal.deadlines.fundDueToday")
        : t("dashboard.personal.deadlines.fundDueSoon", { date: formatDDMMYYYY(fr.due_back_date) })
    : null;

  return (
    <div className="rounded-md border border-border p-3 space-y-3" data-testid={`fund-${fr.fund_request_id}`}>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="text-sm font-medium flex items-center gap-2">
          {fr.request_number ?? fr.fund_request_id}
          {FUND_STATUS_KEY[fr.status] && (
            <Badge variant="secondary" className="text-[10px]">
              {t(FUND_STATUS_KEY[fr.status])}
            </Badge>
          )}
        </span>
        {dueDateLabel && (
          <span
            className={cn(
              "text-xs",
              fr.due_back_date && fr.due_back_date <= today ? "text-destructive font-medium" : "text-muted-foreground",
            )}
          >
            {dueDateLabel}
          </span>
        )}
      </div>
      {blocks.map((block) => (
        <div key={block.currency} className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">
            {block.currency === "BOB" ? t("dashboard.personal.funds.currency.bob") : t("dashboard.personal.funds.currency.usd")}
          </p>
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
            {(
              [
                "dashboard.personal.funds.disbursed",
                "dashboard.personal.funds.loaded",
                "dashboard.personal.funds.pendingAccounting",
                "dashboard.personal.funds.reviewedAccounting",
              ] as const
            ).map((k) => (
              <span key={k} className="min-w-0 flex-1 break-words text-right">
                {t(k)}
              </span>
            ))}
          </div>
          <div className="flex items-center gap-1 text-xs font-mono">
            {[
              block.disbursed_amount,
              block.expenses_loaded_amount,
              block.pending_accounting_amount,
              block.accounting_reviewed_amount,
            ].map((v, i) => (
              <span key={i} className="flex-1 text-right">
                {formatRounded(v, i18n.language)}
              </span>
            ))}
          </div>
          <Progress
            value={
              block.expenses_loaded_amount > 0
                ? Math.min((block.accounting_reviewed_amount / block.expenses_loaded_amount) * 100, 100)
                : 0
            }
            className="h-1.5"
          />
        </div>
      ))}
      {fr.expenses.length > 0 && (
        <ul className="space-y-1">
          {fr.expenses.map((e) => (
            <li key={e.expense_id} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate">{e.description ?? formatDDMMYYYY(e.expense_date)}</span>
              <span className="flex items-center gap-1 shrink-0">
                {!e.has_attachment && (
                  <Badge variant="secondary" className="text-[10px]">
                    {t("dashboard.personal.funds.withoutReceipt")}
                  </Badge>
                )}
                <Badge
                  variant={e.status === "rechazado" || e.status === "observado" ? "destructive" : "secondary"}
                  className="text-[10px]"
                >
                  {t(FUND_STATUS_KEY[e.status] ?? "dashboard.personal.funds.status.pendingApproval")}
                </Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" asChild>
          <Link to={`/fund-requests/${fr.fund_request_id}/expenses`}>{t("dashboard.personal.funds.resolve")}</Link>
        </Button>
        {canAddExpenses && fr.can_add_expenses && (
          <Button variant="outline" size="icon" className="h-9 w-9" asChild>
            <Link
              to={`/fund-requests/${fr.fund_request_id}/expenses?new=1`}
              title={t("dashboard.personal.funds.addExpenses")}
              aria-label={t("dashboard.personal.funds.addExpenses")}
            >
              <Upload className="h-4 w-4" />
            </Link>
          </Button>
        )}
      </div>
    </div>
  );
}
