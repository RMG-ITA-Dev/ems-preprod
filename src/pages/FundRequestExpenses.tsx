import { useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertTriangle, Info, Download } from "lucide-react";
import { toast } from "sonner";
import {
  downloadExpenseReportXlsx,
  reportFilename,
  type ExpenseReportLabels,
} from "@/lib/fundRequestExpenseReportExport";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DataTable, Column } from "@/components/data-table/DataTable";
import { FundRequestExpenseStatusBadge } from "@/components/fund-requests/FundRequestExpenseStatusBadge";
import { FundRequestTimeline } from "@/components/fund-requests/FundRequestTimeline";
import { FundRequestExpenseDialog } from "@/components/fund-requests/FundRequestExpenseDialog";
import {
  ApprovalDecisionDialog,
  type DecisionMode,
} from "@/components/fund-requests/ApprovalDecisionDialog";
import { useFundRequestById } from "@/hooks/useFundRequests";
import {
  useFundRequestExpenses,
  type FundRequestExpense,
} from "@/hooks/useFundRequestExpenses";
import {
  useSubmitAllFundRequestExpenses,
  useDecideAllFundRequestExpenses,
} from "@/hooks/mutations/useFundRequestExpenseMutations";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { useAuthorization } from "@/hooks/useAuthorization";
import { useFundRequestEvents } from "@/hooks/useFundRequestEvents";
import {
  daysUntilDeadline,
  formatDateDMY,
  fundRequestDeadline,
  isDeadlinePassed,
  laPazToday,
} from "@/lib/fundRequestCalendar";
import { parseDateLocal } from "@/lib/timesheetUtils";

const formatCurrency = (n: number, currency: "BOB" | "USD") =>
  Number(n).toLocaleString(currency === "BOB" ? "es-BO" : "en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const formatDate = (iso: string | null | undefined) => {
  if (!iso) return "-";
  // expense_date es un DATE (YYYY-MM-DD): parsear como fecha local para evitar
  // el corrimiento de un día que provoca new Date() al interpretarlo como UTC.
  return parseDateLocal(iso).toLocaleDateString("es-BO", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
};

const FundRequestExpenses = () => {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const {
    data: fr,
    isLoading: frLoading,
    isFetching: frFetching,
    isError: frError,
    isFetchedAfterMount: frRefreshed,
    refetch: refetchFr,
  } = useFundRequestById(id);
  const {
    data: expenses,
    isLoading: expLoading,
    isFetching: expFetching,
    isError: expError,
    isFetchedAfterMount: expRefreshed,
    refetch: refetchExpenses,
  } = useFundRequestExpenses(id);
  const { data: events } = useFundRequestEvents(id);
  // Con una sola OT, su aprobación ya es la de la solicitud: se muestra una sola línea.
  const singleWorkOrder = (fr?.fund_request_work_orders ?? []).length <= 1;
  const historyEvents = (events ?? []).filter(
    (e) => !(singleWorkOrder && e.action === "wo_approved"),
  );
  const {
    staffRecord,
    isPending: staffPending,
    isFetching: staffFetching,
    isError: staffError,
  } = useCurrentStaff();
  const [searchParams, setSearchParams] = useSearchParams();
  // "Ve todo el pedido" es el rol de Contabilidad (liquidación), no admin. El
  // comentario original decía "admin (contabilidad por ahora)": ahora se decide
  // por el permiso real, así que el Gerente y el Analista de Contabilidad
  // también lo ven, como manda la matriz.
  const { can, roleKey } = useAuthorization();
  const isAdmin = roleKey === "admin";
  const canSettleExpenses = can("expense_settlement.read");

  const submitAll = useSubmitAllFundRequestExpenses();
  const decideAll = useDecideAllFundRequestExpenses();

  // Modal: undefined = cerrado, null = crear, objeto = ver/editar
  const [dialogExpense, setDialogExpense] = useState<FundRequestExpense | null | undefined>(
    undefined,
  );
  const [showSubmitAll, setShowSubmitAll] = useState(false);
  const [decisionMode, setDecisionMode] = useState<DecisionMode | null>(null);

  const isRequester =
    !!staffRecord && !!fr && fr.requester_staff_id === staffRecord.staff_id;
  // Gerente de alguna OT de esta solicitud.
  const isManagerOfThisFr =
    !!staffRecord &&
    (fr?.fund_request_work_orders ?? []).some((o) => o.manager_staff_id === staffRecord.staff_id);
  // Solo los actores del flujo pueden descargar el reporte: solicitante, gerente
  // de OT, o admin (contabilidad por ahora). Y solo si hay gastos que reportar.
  const canExport =
    (isRequester || isManagerOfThisFr || canSettleExpenses) && (expenses?.length ?? 0) > 0;
  // Vista "acotada al gerente": por RLS, un gerente puro (no solicitante ni admin)
  // solo ve SUS OTs y los gastos de esas OTs.
  // Excepción: si gestiona TODAS las OTs (su asignado == lo solicitado), ve la
  // solicitud completa y puede mostrar el Entregado/Saldo REALES (exactos). Solo
  // cuando ve un subconjunto se usa el marco de presupuesto (Asignado/Por gastar),
  // porque el entregado total no se puede atribuir a sus OTs (desembolso es global
  // y puede ser parcial).
  const myAllocatedTotal = (fr?.fund_request_work_orders ?? []).reduce(
    (s, o) => s + Number(o.allocated_amount || 0),
    0,
  );
  const seesWholeRequest =
    Math.abs(myAllocatedTotal - Number(fr?.total_requested_amount ?? 0)) < 0.01;
  const isManagerScoped =
    isManagerOfThisFr && !isRequester && !canSettleExpenses && !seesWholeRequest;
  // Calendario (Fase 3): el solicitante registra y envía gastos desde el desembolso hasta la
  // fecha fin (día 3 del mes siguiente al mes de la solicitud). Puede enviar VARIOS lotes, pero
  // uno a la vez: mientras el gerente no decida el lote enviado, no registra ni envía otro. El
  // servidor valida lo mismo (fre_enforce_window).
  const today = laPazToday();
  const deadline = fr ? fundRequestDeadline(fr.expense_period_month) : null;
  // Días que quedan hasta la fecha fin (0 = hoy es el último día).
  const daysLeft = fr ? daysUntilDeadline(fr.expense_period_month, today) : null;
  const windowOpen =
    !!fr &&
    fr.status === "fondos_entregados" &&
    !!fr.disbursed_at &&
    !isDeadlinePassed(fr.expense_period_month, today);
  // Gastos devueltos por contabilidad: se corrigen y reenvían UNO POR UNO desde su modal
  // (vuelven directo a contabilidad, no al gerente).
  const hasReturnedByAssistant = (expenses ?? []).some(
    (e) => e.status === "observado" && e.returned_by_assistant,
  );
  const hasPendingBatch = (expenses ?? []).some((e) => e.status === "pendiente_aprobacion");
  const canAddExpenses = isRequester && windowOpen && !hasPendingBatch;

  // `?new=1` (atajo "Subir gastos" del Dashboard Personal): abre el formulario de gasto una sola
  // vez, y solo con datos recién leídos para no decidir sobre un lote o un estado viejo.
  const openNewRequested = searchParams.get("new") === "1";
  const stillReading =
    frLoading || expLoading || !!staffPending || !!frFetching || !!expFetching || !!staffFetching;
  const readFailed = !!frError || !!expError || !!staffError;
  // La caché puede tener menos de 60 s y no releerse sola: el atajo pide una lectura nueva.
  useEffect(() => {
    if (!openNewRequested) return;
    void refetchFr();
    void refetchExpenses();
  }, [openNewRequested, refetchFr, refetchExpenses]);
  const refreshed = !!frRefreshed && !!expRefreshed;
  useEffect(() => {
    if (!openNewRequested || !refreshed || stillReading) return;
    if (!readFailed) {
      if (canAddExpenses) setDialogExpense(null);
      else toast.error(t("fundRequestExpense.cannotAddNow"), { id: "cannot-add-expense" });
    }
    const next = new URLSearchParams(searchParams);
    next.delete("new");
    setSearchParams(next, { replace: true });
  }, [openNewRequested, refreshed, stillReading, readFailed, canAddExpenses, searchParams, setSearchParams, t]);

  // Gastos que se pueden enviar en lote al gerente (excluye los devueltos por
  // contabilidad, que se reenvían individualmente).
  const submittable = useMemo(
    () =>
      (expenses ?? []).filter(
        (e) =>
          ["borrador", "observado", "rechazado"].includes(e.status) &&
          !e.returned_by_assistant,
      ),
    [expenses],
  );
  // Enviar el lote (borradores y correcciones para el gerente) mientras la ventana esté abierta.
  const canSubmitAll = isRequester && windowOpen && !hasPendingBatch && submittable.length > 0;

  const handleSubmitAll = async () => {
    if (!id) return;
    try {
      await submitAll.mutateAsync({ fundRequestId: id, ids: submittable.map((e) => e.fre_id) });
      setShowSubmitAll(false);
    } catch {
      /* toast por mutation */
    }
  };

  // Gastos pendientes que ESTE gerente debe decidir (los de SUS OTs). El admin ve todos.
  // Contabilidad NO decide gastos: su permiso (expense_settlement.*) sirve para ver y revisar,
  // y la RLS solo tiene fre_update_admin y fre_update_manager. Antes el permiso contable abría
  // los tres botones de decisión sobre TODOS los pendientes, y el click moría en la RLS.
  const myPendingExpenses = useMemo(() => {
    const list = (expenses ?? []).filter((e) => e.status === "pendiente_aprobacion");
    if (isAdmin) return list;
    if (!staffRecord || !fr) return [];
    const myWoIds = new Set(
      (fr.fund_request_work_orders ?? [])
        .filter((o) => o.manager_staff_id === staffRecord.staff_id)
        .map((o) => o.wo_id),
    );
    return list.filter((e) => myWoIds.has(e.wo_id));
  }, [expenses, fr, staffRecord, isAdmin]);

  // El gerente decide hasta la fecha fin y solo con la solicitud en fondos_entregados: después
  // el job aprueba solo (fre_enforce_window) y la RLS fre_update_manager exige ese estado.
  // windowOpen ya exige fondos_entregados y que no haya pasado la fecha fin. El admin queda
  // exento, igual que en fre_enforce_window y en la policy fre_update_admin.
  const canDecideAll = myPendingExpenses.length > 0 && (isAdmin || windowOpen);

  const handleDecideAll = async (notes: string) => {
    if (!id || !decisionMode) return;
    const decision =
      decisionMode === "approve"
        ? "aprobado_gerente"
        : decisionMode === "observe"
          ? "observado"
          : "rechazado";
    try {
      await decideAll.mutateAsync({
        fundRequestId: id,
        ids: myPendingExpenses.map((e) => e.fre_id),
        decision,
        notes,
      });
      setDecisionMode(null);
    } catch {
      /* toast por mutation */
    }
  };

  const currency = (fr?.currency ?? "BOB") as "BOB" | "USD";

  const totals = useMemo(() => {
    const list = expenses ?? [];
    const spent = list.reduce((s, e) => s + Number(e.amount || 0), 0);
    const ivaPenalty = list.reduce((s, e) => s + Number(e.iva_penalty_amount || 0), 0);
    // Para un gerente acotado, la referencia es el asignado de SUS OTs visibles
    // (no el entregado total de la solicitud), así el saldo cuadra con lo que ve.
    const disbursed = isManagerScoped
      ? (fr?.fund_request_work_orders ?? []).reduce(
          (s, o) => s + Number(o.allocated_amount || 0),
          0,
        )
      : Number(fr?.total_disbursed_amount ?? 0);
    const balance = disbursed - spent;
    return { spent, ivaPenalty, disbursed, balance };
  }, [expenses, fr, isManagerScoped]);

  const handleExport = async () => {
    if (!fr) return;
    const labels: ExpenseReportLabels = {
      title: t("fundRequestExpense.report.title"),
      sheetName: t("fundRequestExpense.report.sheetName"),
      summary: {
        requester: t("fundRequest.requester"),
        status: t("common.status"),
        disbursed: isManagerScoped
          ? t("fundRequestExpense.report.allocatedScoped")
          : t("fundRequest.totalDisbursed"),
        spent: t("fundRequestExpense.totalSpent"),
        balance: t("fundRequestExpense.balance"),
        ivaTotal: t("fundRequestExpense.totalIvaPenalty"),
      },
      workOrders: {
        section: t("fundRequestExpense.report.workOrdersSection"),
        code: t("fundRequestExpense.workOrder"),
        engagement: t("fundRequestExpense.report.engagement"),
        manager: t("fundRequest.manager"),
        allocated: t("fundRequestExpense.report.allocated"),
        status: t("common.status"),
      },
      detail: {
        section: t("fundRequestExpense.report.detailSection"),
        date: t("fundRequestExpense.expenseDate"),
        workOrder: t("fundRequestExpense.workOrder"),
        expenseType: t("fundRequestExpense.expenseType"),
        description: t("fundRequestExpense.description"),
        documentNumber: t("fundRequestExpense.report.documentNumber"),
        supplier: t("fundRequestExpense.report.supplier"),
        supplierTaxId: t("fundRequestExpense.report.supplierTaxId"),
        amount: t("fundRequestExpense.amount"),
        currency: t("fundRequestExpense.report.currency"),
        iva: t("fundRequestExpense.report.iva"),
        status: t("common.status"),
        total: t("fundRequestExpense.report.total"),
      },
      frStatusLabel: (s) => t(`fundRequest.status.${s}`),
      otStatusLabel: (s) => t(`fundRequest.otApproval.status.${s}`),
      expenseStatusLabel: (s) => t(`fundRequestExpense.status.${s}`),
      history: {
        section: t("fundRequestEvent.title"),
        dateTime: t("fundRequestEvent.report.dateTime"),
        action: t("fundRequestEvent.report.action"),
        actor: t("fundRequestEvent.report.actor"),
        workOrder: t("fundRequestEvent.report.workOrder"),
        notes: t("fundRequestEvent.report.notes"),
        amount: t("fundRequestEvent.report.amount"),
        system: t("fundRequestEvent.system"),
      },
      actionLabel: (a) => t(`fundRequestEvent.actions.${a}`, { defaultValue: a }),
    };
    try {
      await downloadExpenseReportXlsx(
        { fr, expenses: expenses ?? [], totals, events: events ?? [] },
        labels,
        reportFilename(
          fr.request_number,
          t("fundRequestExpense.report.filenamePrefix"),
          t("fundRequestExpense.report.filenameFallback"),
        ),
      );
    } catch {
      toast.error(t("fundRequestExpense.report.exportError"));
    }
  };

  const columns: Column<FundRequestExpense>[] = [
    {
      key: "expense_date",
      label: t("fundRequestExpense.expenseDate"),
      sortable: true,
      mobilePriority: "primary",
      render: (row) => formatDate(row.expense_date),
    },
    {
      key: "work_order.engagement.engagement_code",
      label: t("fundRequestExpense.workOrder"),
      sortable: true,
      mobilePriority: "secondary",
      render: (row) => (
        <span className="font-mono text-xs">
          {row.work_order?.engagement?.engagement_code ?? "-"}
        </span>
      ),
    },
    {
      key: "expense_type.expense_name",
      label: t("fundRequestExpense.expenseType"),
      sortable: true,
      mobilePriority: "secondary",
      render: (row) => row.expense_type?.expense_name ?? "-",
    },
    {
      key: "description",
      label: t("fundRequestExpense.description"),
      mobilePriority: "secondary",
      render: (row) => (
        <span className="text-muted-foreground line-clamp-1">{row.description || "-"}</span>
      ),
    },
    {
      key: "amount",
      label: t("fundRequestExpense.amount"),
      sortable: true,
      mobilePriority: "primary",
      className: "text-right",
      render: (row) => (
        <span className="font-mono">
          {formatCurrency(Number(row.amount), row.currency)} {row.currency}
        </span>
      ),
    },
    {
      key: "status",
      label: t("common.status"),
      sortable: true,
      filterKey: "status",
      mobilePriority: "primary",
      render: (row) => <FundRequestExpenseStatusBadge status={row.status} />,
    },
  ];

  // expLoading cuenta igual que frLoading: casi todo lo de esta pantalla (lote pendiente,
  // totales, botones de decisión) sale de `expenses`, y con la lista a medio cargar se muestra
  // "Nuevo Gasto" habilitado y Total gastado 0 por un instante.
  if (frLoading || expLoading) {
    return (
      <AppLayout title={t("fundRequestExpense.title")} focusMode>
        <div className="space-y-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </AppLayout>
    );
  }

  if (!fr) {
    return (
      <AppLayout title={t("fundRequestExpense.title")} focusMode>
        <div className="text-center py-12 text-muted-foreground">{t("common.noResults")}</div>
      </AppLayout>
    );
  }

  return (
    <AppLayout title={`${t("fundRequestExpense.title")} — ${fr.request_number}`} focusMode>
      <div className="space-y-6">
        {/* Acciones + resumen de saldo */}
        <Card className="bg-muted/30">
          <CardContent className="py-4 space-y-4">
            <div className="flex items-start justify-between flex-wrap gap-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                <div>
                  <p className="text-muted-foreground">
                    {isManagerScoped
                      ? t("fundRequestExpense.report.allocatedScoped")
                      : t("fundRequest.totalDisbursed")}
                  </p>
                  <p className="font-mono font-semibold">
                    {formatCurrency(totals.disbursed, currency)} {currency}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">{t("fundRequestExpense.totalSpent")}</p>
                  <p className="font-mono font-semibold">
                    {formatCurrency(totals.spent, currency)} {currency}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">{t("fundRequestExpense.balance")}</p>
                  <p
                    className={
                      totals.balance < 0
                        ? "font-mono font-semibold text-destructive"
                        : "font-mono font-semibold text-success"
                    }
                  >
                    {formatCurrency(totals.balance, currency)} {currency}
                  </p>
                </div>
                {totals.ivaPenalty > 0 && (
                  <div>
                    <p className="text-muted-foreground">{t("fundRequestExpense.totalIvaPenalty")}</p>
                    <p className="font-mono font-semibold text-warning">
                      {formatCurrency(totals.ivaPenalty, currency)} {currency}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex gap-2 flex-wrap justify-end">
                <Button variant="cancel" onClick={() => navigate(-1)}>
                  {t("common.back")}
                </Button>
                {canExport && (
                  <Button variant="outline" onClick={handleExport}>
                    <Download className="h-4 w-4 mr-1" />
                    {t("fundRequestExpense.report.exportButton")}
                  </Button>
                )}
                {canAddExpenses && (
                  <Button variant="outline" onClick={() => setDialogExpense(null)}>
                    {t("fundRequestExpense.newExpense")}
                  </Button>
                )}
                {canSubmitAll && (
                  <Button onClick={() => setShowSubmitAll(true)} disabled={submitAll.isPending}>
                    {t("fundRequestExpense.actions.submitAll")}
                  </Button>
                )}

                {canDecideAll && (
                  <>
                    <Button
                      variant="destructive"
                      onClick={() => setDecisionMode("reject")}
                      disabled={decideAll.isPending}
                    >
                      {t("fundRequestExpense.actions.rejectAll")}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => setDecisionMode("observe")}
                      disabled={decideAll.isPending}
                    >
                      {t("fundRequestExpense.actions.observeAll")}
                    </Button>
                    <Button onClick={() => setDecisionMode("approve")} disabled={decideAll.isPending}>
                      {t("fundRequestExpense.actions.approveAll")}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Banner: plazo para registrar y enviar gastos (Fase 3). Solo al solicitante: le habla a él
            ("Tienes hasta…", "tus gastos") y es quien carga y envía; al gerente y a Contabilidad no les aplica. */}
        {isRequester && fr.status === "fondos_entregados" && deadline && (
          windowOpen ? (
            // Destacado (antes era un Alert neutro y se perdía): azul con la fecha en negrita y los
            // días que quedan; en los últimos 3 días pasa a amarillo.
            <Alert
              className={
                daysLeft !== null && daysLeft <= 3
                  ? "border-warning/40 bg-warning/10 text-warning [&>svg]:text-warning"
                  : "border-info/40 bg-info/10 text-info [&>svg]:text-info"
              }
              data-testid="expense-window-open"
            >
              <Info className="h-4 w-4" />
              <AlertDescription>
                <Trans
                  i18nKey="fundRequestExpense.window.open"
                  values={{ date: formatDateDMY(deadline) }}
                  components={{ b: <strong className="font-semibold" /> }}
                />
                {daysLeft !== null && daysLeft >= 0 && (
                  <span className="font-semibold">
                    {" "}
                    {daysLeft === 0
                      ? t("fundRequestExpense.window.lastDay")
                      : t("fundRequestExpense.window.daysLeft", { count: daysLeft })}
                  </span>
                )}
              </AlertDescription>
            </Alert>
          ) : (
            <Alert className="border-warning/30 bg-warning/5 text-warning [&>svg]:text-warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                {t("fundRequestExpense.window.closed", { date: formatDateDMY(deadline) })}
              </AlertDescription>
            </Alert>
          )
        )}

        {/* Banner: un lote a la vez; el gerente todavía no decidió el enviado */}
        {isRequester && windowOpen && hasPendingBatch && (
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription>{t("fundRequestExpense.pendingBatchHint")}</AlertDescription>
          </Alert>
        )}

        {/* Banner: contabilidad devolvió gastos; se corrigen y reenvían uno por uno */}
        {isRequester && windowOpen && hasReturnedByAssistant && (
          <Alert className="border-warning/30 bg-warning/5 text-warning [&>svg]:text-warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{t("fundRequestExpense.returnedLockHint")}</AlertDescription>
          </Alert>
        )}

        <DataTable
          data={expenses ?? []}
          columns={columns}
          searchPlaceholder={t("fundRequestExpense.searchPlaceholder")}
          searchKeys={["description", "document_number", "supplier_name"]}
          isLoading={expLoading}
          onRowClick={(row) => setDialogExpense(row)}
          getRowId={(row) => row.fre_id}
          statusFilter={{
            key: "status",
            options: [
              { value: "borrador", label: t("fundRequestExpense.status.borrador") },
              { value: "pendiente_aprobacion", label: t("fundRequestExpense.status.pendiente_aprobacion") },
              { value: "aprobado_gerente", label: t("fundRequestExpense.status.aprobado_gerente") },
              { value: "observado", label: t("fundRequestExpense.status.observado") },
              { value: "rechazado", label: t("fundRequestExpense.status.rechazado") },
              { value: "revisado_asistente", label: t("fundRequestExpense.status.revisado_asistente") },
            ],
          }}
        />

        {/* Historial de la solicitud y de todos sus gastos, incluidos los eliminados. Una solicitud
            desembolsada abre directo en esta página, así que aquí también tiene que verse. */}
        {historyEvents.length > 0 && (
          <Card>
            <CardContent className="pt-6 space-y-4">
              <p className="text-sm font-medium">{t("fundRequestEvent.title")}</p>
              <FundRequestTimeline
                className="max-h-96 overflow-y-auto"
                events={historyEvents}
                workOrderLabel={(woId) =>
                  (fr?.fund_request_work_orders ?? []).find((o) => o.wo_id === woId)?.work_order
                    ?.engagement?.engagement_code
                }
                expenseLabel={(freId) => {
                  const expense = (expenses ?? []).find((e) => e.fre_id === freId);
                  return expense?.description || expense?.document_number || undefined;
                }}
              />
            </CardContent>
          </Card>
        )}
      </div>

      {fr && dialogExpense !== undefined && (
        <FundRequestExpenseDialog
          open
          onOpenChange={(o) => !o && setDialogExpense(undefined)}
          fundRequest={fr}
          expense={dialogExpense}
        />
      )}

      <AlertDialog open={showSubmitAll} onOpenChange={setShowSubmitAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("fundRequestExpense.confirmSubmitAll.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("fundRequestExpense.confirmSubmitAll.body", { count: submittable.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitAll.isPending}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleSubmitAll} disabled={submitAll.isPending}>
              {t("fundRequestExpense.actions.submitAll")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Decisión en lote del gerente (aprobar/observar/rechazar todo) */}
      <ApprovalDecisionDialog
        open={decisionMode !== null}
        onOpenChange={(o) => !o && setDecisionMode(null)}
        mode={decisionMode ?? "approve"}
        entity="expense"
        isSubmitting={decideAll.isPending}
        onConfirm={handleDecideAll}
      />
    </AppLayout>
  );
};

export default FundRequestExpenses;
