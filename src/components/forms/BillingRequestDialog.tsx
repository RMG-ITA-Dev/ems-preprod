import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronDown, Copy, Info, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useBillingRequestPreview } from "@/hooks/useBillingRequests";
import { useReturnBillingRequest, useSubmitBillingRequest } from "@/hooks/mutations";
import { todayInLaPaz } from "@/lib/workOrderPaymentPlan";
import {
  GLOSA_MAX_LENGTH,
  billingRequestErrorKey,
  initialGlosa,
  staffName,
  suggestedGlosa,
  type BillingRequest,
  type BillingRequestContact,
  type BillingRequestSnapshot,
} from "@/lib/billingRequest";
import { RateFromDatePicker } from "./RateFromDatePicker";

const fmtDate = (d: string | null | undefined): string => {
  if (!d) return "-";
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
};

const fmtMoney = (amount: number | null | undefined): string =>
  amount == null
    ? "-"
    : Number(amount).toLocaleString("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtRate = (rate: number | null | undefined): string =>
  rate == null
    ? "-"
    : Number(rate).toLocaleString("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 6 });

const fmtPct = (p: number): string => Number(p).toLocaleString("es-BO", { maximumFractionDigits: 2 });

const STATUS_TONE: Record<BillingRequest["status"], string> = {
  enviada: "bg-info/15 text-info",
  devuelta: "bg-warning/15 text-warning",
  retirada: "bg-muted text-muted-foreground",
  facturada: "bg-success/15 text-success",
};

const contactLine = (c: BillingRequestContact): string =>
  [c.name, c.email ? `<${c.email}>` : null].filter(Boolean).join(" ");

/** Copia un valor al portapapeles (Cobranzas lo pasa al facturador). */
function CopyButton({ value, label, testId }: { value: string; label: string; testId?: string }) {
  const { t } = useTranslation();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("workOrders.billingRequest.copied", { what: label }));
    } catch {
      toast.error(t("workOrders.billingRequest.copyError"));
    }
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 shrink-0 px-2 text-xs"
      onClick={copy}
      aria-label={t("workOrders.billingRequest.copyAria", { what: label })}
      data-testid={testId}
    >
      <Copy className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">{t("workOrders.billingRequest.copy")}</span>
    </Button>
  );
}

/** Un bloque con titulo: tarjeta con borde. */
function Panel({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border border-border/60 bg-card", className)}>
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        {action}
      </div>
      <div className="space-y-3 px-3 py-3 text-sm">{children}</div>
    </section>
  );
}

/** Un dato: etiqueta chica arriba, valor abajo, y un boton opcional a la derecha. */
function Field({ label, children, action, testId }: { label: string; children: ReactNode; action?: ReactNode; testId?: string }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="break-words" data-testid={testId}>{children}</div>
      </div>
      {action}
    </div>
  );
}

/**
 * La foto de la solicitud. Arriba lo que define la factura (importe, cuota, condicion); despues la
 * glosa, que es lo que Cobranzas copia, junto a los datos de la factura y el contacto; al final, plegados,
 * los datos informativos (D15/D16). La glosa y el selector de TC llegan como "slots" porque en el
 * modal de envio son editables y en la vista de una solicitud ya enviada, no.
 */
export function BillingRequestDetails({
  snapshot,
  glosa,
  copyGlosa,
  rateControl,
  requestedRateDate,
}: {
  snapshot: BillingRequestSnapshot;
  glosa: ReactNode;
  /** El texto de la glosa ya enviada: con el, el bloque ofrece copiarla. */
  copyGlosa?: string;
  rateControl?: ReactNode;
  /** La fecha que eligio el gerente. Si la cotizacion usada es de otro dia (fin de semana,
   *  feriado o sin publicar), se avisa igual que en el plan de pagos (1028-214). */
  requestedRateDate?: string | null;
}) {
  const { t } = useTranslation();
  const s = snapshot;
  const converts = s.currency === "USD";
  return (
    <div className="space-y-3">
      {/* Importe: lo primero que se mira. */}
      <section className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-3 sm:px-4" data-testid="billing-request-summary">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-mono text-2xl font-semibold tabular-nums" data-testid="billing-request-amount">
            {s.currency} {fmtMoney(s.amount)}
          </span>
          <span className="text-xs text-muted-foreground">{t("workOrders.billingRequest.includesTax")}</span>
        </div>
        {converts && (
          <div className="mt-2 space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="font-mono tabular-nums" data-testid="billing-request-amount-bob">
                BOB {fmtMoney(s.amount_bob)}
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="text-muted-foreground">{t("workOrders.billingRequest.exchangeRate")}</span>
              <span className="font-mono" data-testid="billing-request-rate">
                {t("workOrders.billingRequest.rateWithDate", {
                  rate: fmtRate(s.exchange_rate),
                  date: fmtDate(s.rate_date),
                })}
              </span>
              {rateControl}
            </div>
            {requestedRateDate && s.rate_date && s.rate_date !== requestedRateDate && (
              <p className="text-xs text-info whitespace-pre-line" data-testid="billing-request-rate-note">
                {t("workOrders.paymentPlan.rateFromEarlierDate", {
                  requested: fmtDate(requestedRateDate),
                  used: fmtDate(s.rate_date),
                })}
              </p>
            )}
          </div>
        )}
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>
            {t("workOrders.billingRequest.installment")}{" "}
            <span className="font-medium text-foreground">
              {t("workOrders.billingRequest.installmentOf", {
                number: s.installment_number,
                count: s.installment_count,
                pct: fmtPct(s.percentage),
              })}
            </span>
          </span>
          <span>
            {t("workOrders.billingRequest.woTotal")}{" "}
            <span className="font-mono font-medium text-foreground">
              {s.wo_total == null ? t("workOrders.billingRequest.woTotalMixed") : `${s.currency} ${fmtMoney(s.wo_total)}`}
            </span>
          </span>
          <span>{t("workOrders.billingRequest.paymentDays", { days: s.payment_days })}</span>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Panel
          title={t("workOrders.billingRequest.glosa")}
          action={copyGlosa ? <CopyButton value={copyGlosa} label={t("workOrders.billingRequest.glosa")} testId="billing-request-copy-glosa" /> : undefined}
        >
          {glosa}
        </Panel>

        <div className="space-y-3">
          <Panel title={t("workOrders.billingRequest.sectionInvoice")}>
            <Field
              label={t("workOrders.billingRequest.businessName")}
              action={s.business_name ? <CopyButton value={s.business_name} label={t("workOrders.billingRequest.businessName")} /> : undefined}
            >
              {s.business_name || "-"}
            </Field>
            <Field
              label={t("workOrders.billingRequest.nit")}
              action={s.nit ? <CopyButton value={s.nit} label={t("workOrders.billingRequest.nit")} /> : undefined}
            >
              <span className="font-mono">{s.nit || "-"}</span>
            </Field>
          </Panel>

          <Panel title={t("workOrders.billingRequest.sectionContact")}>
            {s.contacts.length === 0 ? (
              <p className="text-warning">{t("workOrders.billingRequest.noBillingContact")}</p>
            ) : (
              s.contacts.map((c, i) => (
                <div key={`${c.email ?? ""}-${i}`} className="min-w-0">
                  <div className="font-medium">{c.name || "-"}</div>
                  <div className="break-all text-xs text-muted-foreground">{c.email || "-"}</div>
                </div>
              ))
            )}
            <Field label={t("workOrders.billingRequest.contactCc")}>
              <span className="break-all text-xs">
                {s.cc_contacts.length === 0 ? "-" : s.cc_contacts.map(contactLine).join("; ")}
              </span>
            </Field>
          </Panel>
        </div>
      </div>

      {/* Informativos: Cobranzas los usa a veces; plegados para no alargar el modal. */}
      <details className="group rounded-lg border border-border/60" data-testid="billing-request-info">
        <summary className="flex cursor-pointer list-none items-center [&::-webkit-details-marker]:hidden justify-between gap-2 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <span>{t("workOrders.billingRequest.sectionInfo")}</span>
          <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
        </summary>
        <dl className="grid grid-cols-1 gap-3 border-t border-border/60 px-3 py-3 text-sm sm:grid-cols-2">
          <Field label={t("workOrders.billingRequest.engagementCode")}>
            <span className="font-mono">{s.engagement_code || "-"}</span>
          </Field>
          <Field label={t("workOrders.billingRequest.service")}>{s.service_name || "-"}</Field>
          <Field label={t("workOrders.billingRequest.fiscalClose")}>{fmtDate(s.fiscal_close_date)}</Field>
          <Field label={t("workOrders.billingRequest.managerInCharge")}>{s.manager_name || "-"}</Field>
        </dl>
      </details>
    </div>
  );
}

interface SubmitTarget {
  installmentId: string;
  number: number;
  /** La fecha vigente que la pantalla tenia al abrir: viaja como control de concurrencia. */
  expectedInvoiceDate: string | null;
  /**
   * Solo cuando la fecha vigente ya paso (2026-12-22): la fecha real de facturacion que eligio el
   * gerente. Al enviar, la cuota se reprograma a esta fecha.
   */
  newInvoiceDate?: string;
  /** Dias de pago del plan: con la fecha nueva, la RPC necesita tambien la fecha de pago prevista. */
  paymentDays?: number;
}

/**
 * "Confirmar y solicitar facturacion" (plan §6.1). Muestra la foto que arma el servidor y deja
 * escribir SOLO la glosa (D5) y elegir la fecha del TC (D1). Enviar confirma la cuota con el
 * cliente y manda el correo a Cobranzas, al Gerente de Contabilidad, al gerente y al socio.
 */
export function BillingRequestSubmitDialog({
  target,
  woId,
  lastRequest,
  onClose,
}: {
  target: SubmitTarget | null;
  woId: string;
  /** El ultimo envio de la cuota, si lo hubo: para avisar el motivo de una devolucion. */
  lastRequest: BillingRequest | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [rateDate, setRateDate] = useState<string>(todayInLaPaz());
  const [glosa, setGlosa] = useState("");
  const [glosaReady, setGlosaReady] = useState(false);
  const preview = useBillingRequestPreview(target?.installmentId ?? null, target ? rateDate : null);
  const submit = useSubmitBillingRequest();

  // Cada apertura empieza en limpio: TC de hoy y glosa precargada de nuevo.
  useEffect(() => {
    if (!target) return;
    setRateDate(todayInLaPaz());
    setGlosa("");
    setGlosaReady(false);
  }, [target]);

  // La glosa se precarga UNA vez por apertura, con la primera foto. Cambiar la fecha del TC trae
  // otra foto, pero no debe pisar lo que el gerente ya escribio.
  useEffect(() => {
    if (!target || glosaReady || !preview.data || preview.data.installment_id !== target.installmentId) return;
    setGlosa(initialGlosa(preview.data));
    setGlosaReady(true);
  }, [target, glosaReady, preview.data]);

  const data = preview.data && preview.data.installment_id === target?.installmentId ? preview.data : null;
  const rateMissing = ((preview.error as { message?: string } | null)?.message ?? "").includes("EXCHANGE_RATE_REQUIRED");
  const errorMessage = preview.error
    ? (() => {
        const raw = (preview.error as { message?: string }).message ?? "";
        const key = billingRequestErrorKey(raw);
        if (key) return t(key);
        if (raw.includes("EXCHANGE_RATE_REQUIRED")) return t("workOrders.billingRequest.errorNoRate");
        if (raw.includes("INSTALLMENT_LOCKED")) return t("workOrders.billingRequest.errorLocked");
        return t("workOrders.billingRequest.errorPreview");
      })()
    : null;

  const trimmed = glosa.trim();
  const tooLong = glosa.length > GLOSA_MAX_LENGTH;
  const canSend = !!data && !preview.isFetching && !submit.isPending && trimmed !== "" && !tooLong;

  const handleSend = () => {
    if (!target || !canSend) return;
    submit.mutate(
      {
        installmentId: target.installmentId,
        expectedInvoiceDate: target.expectedInvoiceDate,
        glosa,
        rateDate: data?.currency === "USD" ? rateDate : null,
        newInvoiceDate: target.newInvoiceDate,
        paymentDays: target.paymentDays,
        woId,
      },
      { onSuccess: onClose },
    );
  };

  const returned = lastRequest?.status === "devuelta" ? lastRequest : null;

  return (
    <Dialog open={!!target} onOpenChange={(open) => { if (!open && !submit.isPending) onClose(); }}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden">
        <DialogHeader className="pr-6">
          <DialogTitle>{t("workOrders.billingRequest.submitTitle", { number: target?.number ?? 1 })}</DialogTitle>
          <DialogDescription>{t("workOrders.billingRequest.submitDesc")}</DialogDescription>
        </DialogHeader>

        {/* Cabecera y botones fijos; solo el contenido se desplaza. */}
        <div className="-mx-4 min-h-0 flex-1 space-y-4 overflow-y-auto px-4 sm:-mx-6 sm:px-6">
        {target?.newInvoiceDate && (
          <Alert className="border-info/40 bg-info/10" data-testid="billing-request-new-date">
            <Info className="h-4 w-4" />
            <AlertDescription>
              {t("workOrders.billingRequest.newDateNote", {
                date: fmtDate(target.newInvoiceDate),
                previous: fmtDate(target.expectedInvoiceDate),
              })}
            </AlertDescription>
          </Alert>
        )}
        {returned && (
          <Alert className="border-warning/40 bg-warning/10 text-warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              {t("workOrders.billingRequest.returnedBanner", {
                by: staffName(returned.closer) || t("workOrders.paymentPlan.historyUnknownActor"),
                reason: returned.close_reason ?? "",
              })}
            </AlertDescription>
          </Alert>
        )}

        {errorMessage ? (
          <div className="space-y-3">
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription data-testid="billing-request-preview-error">{errorMessage}</AlertDescription>
            </Alert>
            {/* Sin TC para la fecha elegida: el selector sigue a mano para elegir otra sin cerrar el modal
                (la glosa ya escrita se conserva). */}
            {rateMissing && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted-foreground">{t("workOrders.billingRequest.exchangeRate")}</span>
                <RateFromDatePicker
                  value={rateDate}
                  onPick={setRateDate}
                  loading={preview.isFetching}
                  testId="billing-request-rate-date"
                  ariaLabel={t("workOrders.billingRequest.rateDateAria")}
                />
              </div>
            )}
          </div>
        ) : !data ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("common.loading")}
          </div>
        ) : (
          <BillingRequestDetails
            snapshot={data}
            requestedRateDate={rateDate}
            rateControl={
              <RateFromDatePicker
                value={rateDate}
                onPick={setRateDate}
                loading={preview.isFetching}
                testId="billing-request-rate-date"
                ariaLabel={t("workOrders.billingRequest.rateDateAria")}
              />
            }
            glosa={
              <div className="space-y-1.5">
                <Label htmlFor="billing-request-glosa" className="sr-only">
                  {t("workOrders.billingRequest.glosa")}
                </Label>
                <Textarea
                  id="billing-request-glosa"
                  data-testid="billing-request-glosa"
                  value={glosa}
                  onChange={(e) => setGlosa(e.target.value)}
                  rows={6}
                  aria-invalid={trimmed === "" || tooLong}
                  placeholder={t("workOrders.billingRequest.glosaPlaceholder")}
                />
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {data.last_glosa_source === "installment"
                      ? t("workOrders.billingRequest.glosaFromInstallment")
                      : data.last_glosa_source === "work_order"
                        ? t("workOrders.billingRequest.glosaFromWorkOrder")
                        : t("workOrders.billingRequest.glosaSuggested")}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    onClick={() => setGlosa(suggestedGlosa(data))}
                    data-testid="billing-request-glosa-reset"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t("workOrders.billingRequest.glosaReset")}
                  </Button>
                </div>
                {trimmed === "" && (
                  <p className="text-xs text-destructive">{t("workOrders.billingRequest.errorGlosaRequired")}</p>
                )}
                {tooLong && (
                  <p className="text-xs text-destructive">{t("workOrders.billingRequest.errorGlosaTooLong")}</p>
                )}
              </div>
            }
          />
        )}

        <Alert className="border-info/40 bg-info/10">
          <Info className="h-4 w-4" />
          <AlertDescription>{t("workOrders.billingRequest.recipientsNote")}</AlertDescription>
        </Alert>
        </div>

        <DialogFooter className="gap-2 border-t border-border/60 pt-4">
          <Button variant="cancel" onClick={onClose} disabled={submit.isPending}>
            {t("common.cancel")}
          </Button>
          <Button variant="submit" onClick={handleSend} disabled={!canSend} data-testid="billing-request-send">
            {submit.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("workOrders.billingRequest.sendAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Cobranzas devuelve la solicitud al gerente (D6): el motivo es obligatorio y le llega por campana
 * y correo. La cuota sigue Pendiente; el gerente corrige y reenvia.
 */
export function BillingRequestReturnDialog({
  request,
  onClose,
}: {
  request: BillingRequest | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const returnRequest = useReturnBillingRequest();

  useEffect(() => {
    if (request) setReason("");
  }, [request]);

  const handleReturn = () => {
    if (!request || !reason.trim()) return;
    returnRequest.mutate(
      { requestId: request.request_id, reason: reason.trim(), woId: request.wo_id },
      { onSuccess: onClose },
    );
  };

  return (
    <Dialog open={!!request} onOpenChange={(open) => { if (!open && !returnRequest.isPending) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("workOrders.billingRequest.returnTitle")}</DialogTitle>
          <DialogDescription>{t("workOrders.billingRequest.returnDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="billing-return-reason">{t("workOrders.billingRequest.returnReason")}</Label>
          <Textarea
            id="billing-return-reason"
            data-testid="billing-return-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            placeholder={t("workOrders.billingRequest.returnReasonPlaceholder")}
          />
        </div>
        <DialogFooter>
          <Button variant="cancel" onClick={onClose} disabled={returnRequest.isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="destructive"
            onClick={handleReturn}
            disabled={!reason.trim() || returnRequest.isPending}
            data-testid="billing-return-confirm"
          >
            {returnRequest.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("workOrders.billingRequest.returnAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Titulo de una solicitud ya enviada: cuota, envio, estado y quien la mando. Va dentro de un
 * DialogHeader; lo usan el modal propio de la solicitud y el historial de la cuota cuando la muestra.
 */
export function BillingRequestViewHeading({ request }: { request: BillingRequest }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <DialogTitle>
          {t("workOrders.billingRequest.viewTitle", {
            number: request.installment_number,
            version: request.version,
          })}
        </DialogTitle>
        <span
          className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS_TONE[request.status])}
          data-testid="billing-request-view-status"
        >
          {t(`workOrders.billingRequest.status_${request.status}`)}
        </span>
      </div>
      <DialogDescription>
        {t("workOrders.billingRequest.viewDesc", {
          by: staffName(request.sender) || t("workOrders.paymentPlan.historyUnknownActor"),
          date: new Date(request.sent_at).toLocaleString("es-BO", {
            day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
          }),
        })}
      </DialogDescription>
    </>
  );
}

/** El cuerpo de una solicitud ya enviada, en solo lectura: el motivo si se cerro y la foto. */
export function BillingRequestViewBody({ request }: { request: BillingRequest }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      {request.close_reason && (
        <Alert className="border-warning/40 bg-warning/10 text-warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {t(
              request.status === "devuelta"
                ? "workOrders.billingRequest.returnedReason"
                : "workOrders.billingRequest.withdrawnReason",
              {
                by: staffName(request.closer) || t("workOrders.paymentPlan.historyUnknownActor"),
                reason: request.close_reason,
              },
            )}
          </AlertDescription>
        </Alert>
      )}
      <BillingRequestDetails
        snapshot={request}
        copyGlosa={request.glosa}
        glosa={<p className="whitespace-pre-wrap" data-testid="billing-request-view-glosa">{request.glosa}</p>}
      />
    </div>
  );
}

/** Una solicitud ya enviada en su propio modal (desde la fila del plan o desde /collections). */
export function BillingRequestViewDialog({
  request,
  onClose,
  actions,
}: {
  request: BillingRequest | null;
  onClose: () => void;
  /** Acciones extra del pie (Cobranzas: devolver / facturar; Fase 3). */
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={!!request} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden">
        {request && (
          <>
            <DialogHeader className="pr-6">
              <BillingRequestViewHeading request={request} />
            </DialogHeader>
            <div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4 sm:-mx-6 sm:px-6">
              <BillingRequestViewBody request={request} />
            </div>
          </>
        )}
        <DialogFooter className="gap-2 border-t border-border/60 pt-4">
          {actions}
          <Button variant="cancel" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
