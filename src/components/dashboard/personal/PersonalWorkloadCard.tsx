import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatHours } from "@/lib/formatHours";
import { engagementLabel, formatDDMMYYYY } from "@/components/dashboard/tabs/personalOverviewAggregation";
import type { PersonalAssignedEngagement } from "@/components/dashboard/tabs/personalOverviewTypes";
import { CARD_CLASS, FUNCTION_LABEL_KEY, formatRounded } from "./personalLabels";

// dash_personal (plan_v2.md §8.2, decisiones.md §4.1): una fila por encargo asignado, aunque no
// tenga horas. 10 filas iniciales y "Ver todos (N)".

export const WORKLOAD_INITIAL_ROWS = 10;

export default function PersonalWorkloadCard({ engagements }: { engagements: PersonalAssignedEngagement[] }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const rows = expanded ? engagements : engagements.slice(0, WORKLOAD_INITIAL_ROWS);
  const number = (n: number | null) =>
    n === null ? <span>—</span> : <span title={formatHours(n, i18n.language)}>{formatRounded(n, i18n.language)}</span>;

  return (
    <Card className={CARD_CLASS}>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium">{t("dashboard.personal.assignments.title")}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {engagements.length === 0 ? (
          <p className="text-center text-muted-foreground py-8 text-sm">{t("dashboard.personal.empty.noAssignments")}</p>
        ) : (
          <>
            {/* Tabla (>= md) */}
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-xs">{t("dashboard.personal.assignments.engagement")}</TableHead>
                    <TableHead className="text-xs">{t("dashboard.personal.assignments.function")}</TableHead>
                    <TableHead className="text-xs">{t("dashboard.personal.assignments.endDate")}</TableHead>
                    <TableHead className="text-xs text-right">{t("dashboard.personal.assignments.reference")}</TableHead>
                    <TableHead className="text-xs text-right">{t("dashboard.personal.assignments.executed")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((e) => (
                    <TableRow key={e.engagement_id} className="text-sm">
                      <TableCell className="max-w-0 w-2/5 truncate py-2" title={engagementLabel(e)}>
                        {engagementLabel(e)}
                      </TableCell>
                      <TableCell className="py-2 text-muted-foreground">
                        {t(FUNCTION_LABEL_KEY[String(e.function_code)])}
                      </TableCell>
                      <TableCell className="py-2 whitespace-nowrap">{formatDDMMYYYY(e.end_date)}</TableCell>
                      <TableCell className="py-2 text-right font-mono">{number(e.reference_hours)}</TableCell>
                      <TableCell className="py-2 text-right font-mono">{number(e.executed_hours)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {/* Tarjetas (< md) */}
            <div className="md:hidden space-y-2 p-4">
              {rows.map((e) => (
                <div key={e.engagement_id} className="rounded-md border border-border p-2 text-sm">
                  <p className="truncate font-medium" title={engagementLabel(e)}>
                    {engagementLabel(e)}
                  </p>
                  <div className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground">
                    <span>{t(FUNCTION_LABEL_KEY[String(e.function_code)])}</span>
                    <span>
                      {t("dashboard.personal.assignments.endDate")}: {formatDDMMYYYY(e.end_date)}
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between text-xs">
                    <span className="text-muted-foreground">{t("dashboard.personal.assignments.reference")}</span>
                    <span className="font-mono">{number(e.reference_hours)}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">{t("dashboard.personal.assignments.executed")}</span>
                    <span className="font-mono">{number(e.executed_hours)}</span>
                  </div>
                </div>
              ))}
            </div>
            {engagements.length > WORKLOAD_INITIAL_ROWS && (
              <div className="px-4 pb-3">
                <Button variant="outline" size="sm" onClick={() => setExpanded((v) => !v)}>
                  {expanded
                    ? t("dashboard.personal.assignments.showLess")
                    : t("dashboard.personal.assignments.viewAll", { count: engagements.length })}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
