import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Trash2, ArrowRight, Info, AlertTriangle, Plus, Minus, CalendarClock, Check, CheckCircle2, X, MessageSquare, BookUser, Percent, History, Send, Undo2, FileText, type LucideIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { NumericInput } from "@/components/ui/numeric-input";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { percentageForAmount } from "@/lib/contractTotal";
import { useIsMobile } from "@/hooks/useMobile";
import { rpcUntyped } from "@/lib/rpcUntyped";
import {
  useUpdateInstallmentStatus,
  useUpdateCollectionDate,
  useUpdateInstallmentExchangeRate,
  useRescheduleInstallment,
  useRecordInstallmentConfirmation,
  useCreateExpenseReimbursementRow,
  useSetExpenseReimbursementAmount,
  useAddInstallmentAdjustment,
  useDeleteInstallmentAdjustment,
  useSetInstallmentCurrency,
  useWithdrawBillingRequest,
} from "@/hooks/mutations";
import { useBillingRequests } from "@/hooks/useBillingRequests";
import {
  latestRequestForInstallment,
  requestsForInstallment,
  staffName,
  type BillingRequest,
} from "@/lib/billingRequest";
import {
  BillingRequestReturnDialog,
  BillingRequestSubmitDialog,
  BillingRequestViewBody,
  BillingRequestViewDialog,
  BillingRequestViewHeading,
} from "./BillingRequestDialog";
import { useBillableExpenses, totalBillable } from "@/hooks/useBillableExpenses";
import {
  useInstallmentAdjustments,
  adjustmentsForInstallment,
  adjustmentsTotal,
} from "@/hooks/useInstallmentAdjustments";
import { useInstallmentEvents, eventsForInstallment, type InstallmentEvent } from "@/hooks/useInstallmentEvents";
import { fetchSuggestedExchangeDifference } from "@/hooks/mutations/useWorkOrderPaymentPlanMutations";
import { useLatestExchangeRate } from "@/hooks/useExchangeRate";
import { useInstallmentNotes, notesForInstallment, planLevelNotes } from "@/hooks/useInstallmentNotes";
import { useWorkOrderClientContacts } from "@/hooks/useClientContacts";
import { InstallmentNotesThread } from "./InstallmentNotesThread";
import { InstallmentFlowSteps, InstallmentFlowSummary } from "./InstallmentFlow";
import { installmentFlow, isViewerTurn, summarizeFlows, type FlowViewer } from "@/lib/installmentFlow";
import { DateField } from "./DateField";
import { RateFromDatePicker } from "./RateFromDatePicker";
import {
  distributePercentages,
  computeAmount,
  computeAmountInCurrency,
  allocateInstallmentAmounts,
  convertAmount,
  computePaymentDate,
  isAlertDue,
  getInstallmentDisplay,
  currentDueDate,
  currentInvoiceDate,
  isInvoiceRateEditable,
  isPaymentRateEditable,
  isPaymentRateCaptureEditable,
  computeConvertedAmount,
  sumDecimals,
  applyExchangeRateMode,
  autoReasonKey,
} from "@/lib/workOrderPaymentPlan";
import type {
  PaymentPlanInput,
  PaymentInstallmentInput,
  PaymentInstallmentStatus,
  ExchangeRateMode,
} from "@/types/workOrderPaymentPlan";

interface WorkOrderPaymentPlanSectionProps {
  woId: string;
  currency: "BOB" | "USD" | "USDT";
  feeWithTax: number;
  plan: PaymentPlanInput | null;
  installments: PaymentInstallmentInput[];
  isEditable: boolean;
  isStatusEditable: boolean;
  isAdminDateEditable: boolean;
  // Decision del operador 2026-09-10 (ampliada el mismo dia): solo el gerente del
  // encargo (o un admin) puede editar el plan de pagos -- TC inicial, toggle
  // Fijo/Variable, dias de pago (calendario), cuotas y sus fechas/porcentajes. Un socio (partner_id),
  // pese a seguir siendo team member para el resto de la OT, ya NO puede escribir nada
  // de esta seccion -- reemplaza la primera version de esta decision, que dejaba
  // payment_days/cuotas/fechas abiertos a todo el equipo bajo isEditable solo. Reflejado
  // tambien en la policy RLS "Manager can manage payment plans/installments"
  // (20260908150000_0722-156b_plan_insert_guard.sql).
  canEditPaymentPlan: boolean;
  /**
   * 1028-214 (review de Codex): avisa mientras se trae el TC del encabezado desde una fecha.
   * El formulario deshabilita Guardar y Enviar a aprobación: guardar en ese momento persistía
   * el TC anterior, y enviar a aprobación bloqueaba el plan antes de que llegara el elegido.
   */
  onPlanRateLookupChange?: (pending: boolean) => void;
  /** Avisa si algun hilo de notas (plan, cuota o dialogo) tiene un borrador sin enviar (O6, CA-O6-04). */
  onNotesDirtyChange?: (dirty: boolean) => void;
  /**
   * Cobranzas Fase 2 (decisión del operador Q19): Contabilidad SÍ puede abrir una OT que
   * todavía no está aprobada, pero no puede cobrar sobre ella. En vez de dejar los
   * controles apagados sin explicación, se avisa por qué. El bloqueo real lo aplica el
   * servidor (wo_payment_installments_guard_exchange_rate y las RPC de cobranza); esto solo
   * lo cuenta.
   */
  collectionsApprovalStatus?: "Draft" | "Pending_Approval" | "Approved" | "Rejected" | null;
  /**
   * Solicitud de Facturacion: la OT aprobada, para cualquiera que mire. Con la OT aprobada,
   * confirmar una cuota de honorarios es "Confirmar y solicitar facturacion" (plan §6.1); antes
   * de aprobar no hay nada que facturar y se confirma como siempre.
   */
  woApproved?: boolean;
  /**
   * Cobranzas Fase 4 (decisión Q16): quién participa del hilo de notas — gerente y socio del
   * encargo, Contabilidad y admin. Es un conjunto más amplio que `canEditPaymentPlan`: el
   * SOCIO escribe notas aunque siga sin poder tocar el plan, y esa es justamente la vía que la
   * Fase 4 le da para dejar constancia.
   */
  canWriteNotes?: boolean;
  /**
   * Cobranzas Fase 7: las filas con las que Contabilidad le cobra al cliente los gastos ya
   * ejecutados. Llegan aparte de `installments` porque NO reparten el honorario: no entran en
   * la suma del 100%, no se redistribuyen y la pantalla no las manda al guardar el plan.
   */
  expenseRows?: PaymentInstallmentInput[];
  /** Cobranzas Fase 7 (decisión Q24): sólo Contabilidad factura los gastos ejecutados. */
  canBillExpenses?: boolean;
  /**
   * La alícuota de la OT, para mostrar cuánto del monto facturado es impuesto. Sale de la orden
   * y no de un 0,16 escrito acá: si alguna vez cambia, cambia en un solo lugar.
   */
  taxRate?: number;
  /** staff_id de quien mira: decide qué notas puede editar o borrar (sólo las propias, Q51). */
  currentStaffId?: string | null;
  isAdminViewer?: boolean;
  /**
   * Facturar sin solicitud del gerente (docs/plan-facturar-sin-solicitud.md): permiso
   * `work_order.installment.invoice_without_request` (Analista de Cobranzas y Gerente de Contabilidad).
   * Habilita "Facturado" sin solicitud enviada, con motivo obligatorio. El servidor lo verifica igual.
   */
  canInvoiceWithoutRequest?: boolean;
  /** Datos de solo lectura del diálogo de facturar sin solicitud. */
  billingContext?: { clientName?: string | null; engagementCode?: string | null };
  isPaymentPlanDirty?: boolean;
  onPlanChange: (plan: PaymentPlanInput) => void;
  onInstallmentsChange: (rows: PaymentInstallmentInput[]) => void;
}

const STATUS_COLORS: Record<PaymentInstallmentStatus, string> = {
  Pending:   "text-muted-foreground",
  Invoiced:  "text-info",
  Completed: "text-success",
  Overdue:   "text-destructive",
};

const STATUS_CHIP_CLASSES: Record<PaymentInstallmentStatus, string> = {
  Pending:   "bg-muted/60 text-muted-foreground",
  Invoiced:  "bg-info/15 text-info",
  Completed: "bg-success/15 text-success",
  Overdue:   "bg-destructive/15 text-destructive",
};

// Transiciones legales, siempre sobre el estado PERSISTIDO. Cobranzas Fase 1: antes se
// consultaba con el estado "efectivo" (una cuota Pendiente con su fecha de facturación
// pasada se leía como "Overdue"), que daba la misma lista por casualidad —
// STATUS_TRANSITIONS.Pending y .Overdue son ambos ["Invoiced"]— pero hacía creer que una
// cuota sin facturar estaba en mora. La condición de calendario ya no se mezcla con la
// etapa: va en su propia insignia.
const STATUS_TRANSITIONS: Record<PaymentInstallmentStatus, PaymentInstallmentStatus[]> = {
  Pending:   ["Invoiced"],
  Overdue:   ["Invoiced"],
  Invoiced:  ["Completed", "Overdue"],
  Completed: [],
};

const fmtDate = (d: string | null): string => {
  if (!d) return "—";
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
};

// Los avisos del encabezado del plan son una sola línea con el ícono al lado del texto. El
// Alert base posiciona el ícono en absoluto arriba a la izquierda y le fuerza text-foreground
// (pensado para un aviso con título y párrafo): en una línea quedaba desfasado hacia abajo y
// en blanco en vez del color del aviso. Esto lo devuelve al flujo del flex.
const INLINE_ALERT_ICON = "[&>svg]:static [&>svg~*]:pl-0 [&>svg+div]:translate-y-0";

// 1028-214: resultado de traer el TC de una fecha. `stale` = la respuesta llegó tarde y ya no
// corresponde aplicarla; `none` = no hay cotización para esa fecha ni para ninguna anterior.
type RateLookup =
  | { status: "ok"; rate: number; sourceDate: string }
  | { status: "none" }
  | { status: "stale" };

// Historial de la cuota: un icono y un tono por tipo de evento, para leer la linea de tiempo de un
// vistazo (verde = se avanzo, ambar = algo volvio atras, azul = tramite, gris = correccion).
type EventTone = "info" | "success" | "warning" | "destructive" | "muted";
const EVENT_TONE: Record<EventTone, string> = {
  info: "border-info/40 bg-info/15 text-info",
  success: "border-success/40 bg-success/15 text-success",
  warning: "border-warning/40 bg-warning/15 text-warning",
  destructive: "border-destructive/40 bg-destructive/15 text-destructive",
  muted: "border-border bg-muted text-muted-foreground",
};
function eventVisual(ev: InstallmentEvent): { icon: LucideIcon; tone: EventTone } {
  switch (ev.action) {
    case "billing_request_sent":
      return { icon: Send, tone: "info" };
    case "billing_request_returned":
      return { icon: Undo2, tone: "warning" };
    case "billing_request_withdrawn":
      return { icon: Undo2, tone: "muted" };
    case "confirmation":
      return ev.new_date ? { icon: Check, tone: "success" } : { icon: X, tone: "warning" };
    case "rescheduled":
    case "payment_date_corrected":
      return { icon: CalendarClock, tone: "muted" };
    case "status_change":
      if (ev.to_status === "Completed") return { icon: CheckCircle2, tone: "success" };
      if (ev.to_status === "Overdue") return { icon: AlertTriangle, tone: "destructive" };
      return { icon: FileText, tone: "info" };
    case "adjustment":
    case "adjustment_removed":
    case "reimbursement_amount_changed":
      return { icon: Percent, tone: "muted" };
    default:
      return { icon: History, tone: "muted" };
  }
}

// Acciones de la fila con forma de BOTON (rectangulo con borde y sombra), para que no se lean como
// las insignias de estado, que son pildoras sin borde.
const ROW_ACTION =
  "inline-flex h-7 items-center gap-1 rounded-md border border-input bg-background px-2.5 text-xs font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground";

export function WorkOrderPaymentPlanSection({
  woId,
  currency,
  feeWithTax,
  plan,
  installments,
  isEditable,
  isStatusEditable,
  isAdminDateEditable,
  canEditPaymentPlan,
  onPlanRateLookupChange,
  onNotesDirtyChange,
  collectionsApprovalStatus = null,
  woApproved = false,
  canWriteNotes = false,
  expenseRows = [],
  canBillExpenses = false,
  taxRate = 0.16,
  currentStaffId = null,
  isAdminViewer = false,
  canInvoiceWithoutRequest = false,
  billingContext,
  isPaymentPlanDirty = false,
  onPlanChange,
  onInstallmentsChange,
}: WorkOrderPaymentPlanSectionProps) {
  const { t, i18n } = useTranslation();
  const numericLocale = i18n.language?.startsWith("es") ? "es" : "en";
  // Borradores de los hilos de notas: hay hasta tres hilos montados a la vez (plan, aviso de facturar y dialogo de
  // cuota); la pantalla recibe un solo "hay borrador" para su proteccion de salida.
  const [notesDirtyBySlot, setNotesDirtyBySlot] = useState<Record<string, boolean>>({});
  const notesSlotCallback = (slot: string) => (dirty: boolean) =>
    setNotesDirtyBySlot((prev) => (prev[slot] === dirty ? prev : { ...prev, [slot]: dirty }));
  const anyNotesDirty = Object.values(notesDirtyBySlot).some(Boolean);
  const onNotesDirtyChangeRef = useRef(onNotesDirtyChange);
  onNotesDirtyChangeRef.current = onNotesDirtyChange;
  useEffect(() => {
    onNotesDirtyChangeRef.current?.(anyNotesDirty);
  }, [anyNotesDirty]);
  useEffect(() => () => onNotesDirtyChangeRef.current?.(false), []);
  const updateStatus = useUpdateInstallmentStatus();
  const updateCollectionDate = useUpdateCollectionDate();
  // Cobranzas Fase 3: confirmación con el cliente y reprogramación. Las dos son del gerente
  // del encargo o un admin (decisiones Q11 y Q42); el servidor lo verifica.
  // Confirmar y reprogramar las hace el gerente del encargo o un admin: el mismo predicado
  // que `canEditPaymentPlan`. Se le da nombre propio porque el permiso es sobre el CONTRATO
  // de la cuota (su fecha pactada), no sobre editar el plan mientras la OT está en Draft —
  // de hecho el caso normal es con la OT ya aprobada.
  const canManageSchedule = canEditPaymentPlan;
  // Cobranzas Fase 4: el hilo entero de la OT en UNA consulta — el banner del plan, los
  // contadores por fila y el bloque de los diálogos salen todos de acá (decisión Q6/Q34).
  const { data: notes } = useInstallmentNotes(woId || undefined);
  // Cobranzas Fase 5 (decisión Q57): los contactos del cliente se ven DENTRO del plan. Van por
  // RPC y no por la tabla porque el Gerente de Contabilidad no tiene `client.read`, y la
  // decisión fue mostrárselos acá en vez de abrirle la ficha entera del cliente.
  const { data: clientContacts } = useWorkOrderClientContacts(woId || undefined);
  const planNotes = planLevelNotes(notes);
  const [notesDialog, setNotesDialog] = useState<{ idx: number } | null>(null);
  // Los dos iconos de la cabecera del plan: contactos del cliente y todas las notas de la OT.
  const [contactsOpen, setContactsOpen] = useState(false);
  const [allNotesOpen, setAllNotesOpen] = useState(false);
  const [confirmDiscardNotes, setConfirmDiscardNotes] = useState(false);
  // Cerrar el modal desmonta sus hilos y con ellos el texto sin enviar: se pregunta antes.
  const onAllNotesOpenChange = (open: boolean) => {
    const hasDraft = Object.entries(notesDirtyBySlot).some(
      ([slot, dirty]) => dirty && (slot === "plan" || slot.startsWith("all:")),
    );
    if (!open && hasDraft) setConfirmDiscardNotes(true);
    else setAllNotesOpen(open);
  };
  const rescheduleInstallment = useRescheduleInstallment();
  const recordConfirmation = useRecordInstallmentConfirmation();
  // Solicitud de Facturacion: todas las versiones de todas las cuotas de la OT, en UNA consulta.
  const { data: billingRequests } = useBillingRequests(woId || undefined);
  const withdrawBillingRequest = useWithdrawBillingRequest();
  const [billingSubmit, setBillingSubmit] = useState<
    {
      installmentId: string;
      number: number;
      expectedInvoiceDate: string | null;
      newInvoiceDate?: string;
      paymentDays?: number;
    } | null
  >(null);
  // 2026-12-22 (reporte de Cobranzas): confirmar una cuota cuya fecha de facturacion ya paso pide antes la
  // fecha real (de hoy en adelante). `mode` dice a donde sigue: la solicitud o la confirmacion simple.
  const [pastDateDialog, setPastDateDialog] = useState<{ idx: number; mode: "billing" | "confirm" } | null>(null);
  const [pastDateValue, setPastDateValue] = useState("");
  const [billingView, setBillingView] = useState<BillingRequest | null>(null);
  const [billingWithdraw, setBillingWithdraw] = useState<BillingRequest | null>(null);
  const [billingWithdrawReason, setBillingWithdrawReason] = useState("");
  const [billingReturn, setBillingReturn] = useState<BillingRequest | null>(null);
  // `notConfirmed` abre el mismo diálogo que `reschedule` pero además registra que el
  // cliente dijo que no: es el flujo de un solo paso que pidió el operador (Q11).
  const [scheduleDialog, setScheduleDialog] = useState<
    { idx: number; mode: "reschedule" | "notConfirmed" } | null
  >(null);
  const [scheduleDate, setScheduleDate] = useState("");
  // Cobranzas Fase 6 (decisión Q49): al facturar, el TC se autocompleta según el modo del
  // plan, pero se puede corregir — a mano, o eligiendo una fecha y trayendo el TC de ese día.
  // `invoiceRateDate` vacío significa "escrito a mano", y así se guarda.
  const [invoiceRate, setInvoiceRate] = useState<number | null>(null);
  const [invoiceRateDate, setInvoiceRateDate] = useState("");
  // 1028-214: de qué cotización salió el TC del diálogo (su fecha_vigencia). Es lo que se
  // guarda en la cuota; `invoiceRateDate` es solo la fecha que se eligió en el calendario.
  // null = escrito a mano o TC del plan.
  const [invoiceRateOriginDate, setInvoiceRateOriginDate] = useState<string | null>(null);
  const [scheduleReason, setScheduleReason] = useState("");
  const updateInstallmentExchangeRate = useUpdateInstallmentExchangeRate();
  const latestRate = useLatestExchangeRate();
  const latestBuyRate = latestRate.data?.compra ?? null;
  // 1028-214: la cotización de la que sale el TC "del día" que se autocompleta.
  const latestBuyRateDate = latestRate.data?.fecha_vigencia ?? null;

  // Cobranzas Fase 6: el TC de una fecha concreta, para el calendario del diálogo de facturar.
  // Va por RPC porque la regla —si esa fecha no tiene cotización, vale la última anterior— vive
  // en la base (exchange_rate_on_detail), y repetirla acá sería un segundo criterio.
  // 1028-214: la misma consulta sirve al encabezado del plan y a las celdas por fila, y trae
  // también la fecha de la cotización usada, para avisar cuando no es la que se eligió.
  //
  // `key` identifica el campo que pidió el TC. Cada consulta toma un número de turno por campo
  // y, si al volver ya no es el último (se eligió otra fecha o se tecleó a mano mientras
  // esperaba), la respuesta se descarta: no puede pisar lo que la persona hizo después.
  const rateLookupSeqRef = useRef<Record<string, number>>({});
  // Review de Codex (1028-214): mientras la consulta no vuelve, el campo todavía muestra el TC
  // anterior. Confirmar en ese momento facturaba o cobraba —y congelaba— ese TC, no el de la
  // fecha recién elegida. Los botones que confirman miran este estado y esperan.
  const [rateLookupPending, setRateLookupPending] = useState<Record<string, boolean>>({});
  const setLookupPending = (key: string, pending: boolean) =>
    setRateLookupPending((prev) => (!!prev[key] === pending ? prev : { ...prev, [key]: pending }));
  const planRateLookupPending = !!rateLookupPending.plan;
  useEffect(() => {
    onPlanRateLookupChange?.(planRateLookupPending);
  }, [planRateLookupPending, onPlanRateLookupChange]);
  const lookupRate = async (key: string, date: string): Promise<RateLookup> => {
    const seq = (rateLookupSeqRef.current[key] ?? 0) + 1;
    rateLookupSeqRef.current[key] = seq;
    setLookupPending(key, true);
    const { data, error } = await rpcUntyped<{ compra: number; fecha_vigencia: string }[] | null>(
      "exchange_rate_on_detail",
      { p_date: date },
    );
    // Una respuesta vieja no toca el estado: la consulta que la reemplazó lo resuelve.
    if (rateLookupSeqRef.current[key] !== seq) return { status: "stale" };
    setLookupPending(key, false);
    const row = error ? null : data?.[0];
    if (!row) return { status: "none" };
    return { status: "ok", rate: Number(row.compra), sourceDate: row.fecha_vigencia };
  };
  // El aviso "se usó la del …" es solo visual (decisión del operador): no se guarda, y se
  // borra en cuanto la persona escribe el TC a mano.
  const [rateNotes, setRateNotes] = useState<Record<string, { requested: string; used: string }>>({});
  const setRateNote = (key: string, requested: string, used: string) =>
    setRateNotes((prev) => ({ ...prev, [key]: { requested, used } }));
  const clearRateNote = (key: string) => {
    // También invalida una consulta que todavía no volvió: ya no hay nada que esperar.
    rateLookupSeqRef.current[key] = (rateLookupSeqRef.current[key] ?? 0) + 1;
    setLookupPending(key, false);
    setRateNotes((prev) => {
      if (!(key in prev)) return prev;
      const { [key]: _removed, ...rest } = prev;
      return rest;
    });
  };
  const renderRateNote = (key: string, className: string) => {
    const note = rateNotes[key];
    if (!note || note.used === note.requested) return null;
    return (
      <p className={cn("text-info whitespace-pre-line", className)} data-testid={`rate-note-${key}`}>
        {t("workOrders.paymentPlan.rateFromEarlierDate", {
          requested: fmtDate(note.requested),
          used: fmtDate(note.used),
        })}
      </p>
    );
  };
  const [pendingChange, setPendingChange] = useState<{
    row: PaymentInstallmentInput;
    newStatus: "Invoiced" | "Completed" | "Overdue";
    /** Facturar sin solicitud del gerente: el diálogo pide el motivo y usa otra RPC. */
    withoutRequest?: boolean;
  } | null>(null);
  // Facturar sin solicitud: el motivo (obligatorio) que escribe Cobranzas en el diálogo.
  const [withoutRequestReason, setWithoutRequestReason] = useState("");
  // conta/fecha_pasada: la fecha real de facturación (Pending → Invoiced) o de pago (→ Completed)
  // que la persona elige en el diálogo. Arranca en hoy de La Paz y se reinicia en cada apertura.
  const [transitionDate, setTransitionDate] = useState("");
  // conta/fecha_pasada: true cuando el TC del diálogo ya no debe re-sugerirse al cambiar la fecha:
  // modo fijo, TC ya capturado en la cuota, tecleado a mano o elegido en el calendario de TC.
  const [dialogRatePinned, setDialogRatePinned] = useState(false);
  const [pendingCollectionDate, setPendingCollectionDate] = useState<{
    installmentId: string;
    newDate: string;
  } | null>(null);
  // 1028-214: Q48 dice "TC del día en que se factura", pero la Fecha Fact. se puede corregir
  // en cualquier momento y el TC ya está congelado. Nadie decidió qué hacer con el TC en ese
  // caso: el diálogo solo lo hace visible. No bloquea ni cambia el TC.
  const [collectionDateRateWarning, setCollectionDateRateWarning] = useState<{
    rate: number;
    rateDate: string;
    newDate: string;
    newRate: number;
    newRateDate: string;
  } | null>(null);
  const openCollectionDateDialog = async (inst: PaymentInstallmentInput, newDate: string) => {
    if (!inst.installment_id) return;
    setCollectionDateRateWarning(null);
    setPendingCollectionDate({ installmentId: inst.installment_id, newDate });
    // Solo vale para un TC ya congelado (cuota facturada) que salió de una cotización: uno
    // escrito a mano o el del plan no tiene una fecha con la cual compararse.
    const rate = inst.invoice_exchange_rate;
    const rateDate = inst.invoice_exchange_rate_date;
    if (inst.status === "Pending" || installmentCurrency(inst) === "BOB" || rate == null || !rateDate) {
      clearRateNote("collectionDate");
      return;
    }
    const result = await lookupRate("collectionDate", newDate);
    // Se compara contra la cotización VIGENTE para la fecha nueva, no contra la fecha cruda:
    // corregir a un domingo cuyo TC vigente es el del viernes ya usado no es un desfase.
    // Y también el valor: si el proveedor corrige la cotización de esa misma fecha, el sync la
    // pisa (upsert por fecha_vigencia) y el TC congelado ya no coincide (review de Codex).
    if (result.status !== "ok" || (result.sourceDate === rateDate && result.rate === rate)) return;
    setCollectionDateRateWarning({ rate, rateDate, newDate, newRate: result.rate, newRateDate: result.sourceDate });
  };
  const closeCollectionDateDialog = () => {
    clearRateNote("collectionDate");
    setCollectionDateRateWarning(null);
    setPendingCollectionDate(null);
  };
  // Iteración 18 #2: el TC de creación no persiste NULL sobre un valor ya real
  // (Iteración 17 #3), pero eso dejaba el campo re-mostrando el valor viejo de
  // inmediato al borrarlo -- la tecla siguiente se insertaba sobre ese valor en vez
  // de reemplazarlo. Este flag deja el input visualmente vacío mientras el usuario
  // escribe el valor nuevo, sin tocar el modelo real hasta que entra un número > 0;
  // si el usuario sale del campo sin terminar de escribir, vuelve a mostrar el
  // valor real (ver onBlur del input).
  const [rateInputBlank, setRateInputBlank] = useState(false);

  // Cobranzas Fase 7: los gastos de la OT que todavía se le pueden facturar al cliente. Sólo
  // se consulta si quien mira puede facturarlos — para el resto, el bloque es de lectura.
  const { data: billableExpenses } = useBillableExpenses(woId || undefined, canBillExpenses);
  const pendingBillable = totalBillable(billableExpenses);
  const createExpenseRow = useCreateExpenseReimbursementRow();
  const isMobile = useIsMobile();
  const setExpenseAmount = useSetExpenseReimbursementAmount();
  const setInstallmentCurrency = useSetInstallmentCurrency();
  // El monto se escribe en el input y se manda al salir del campo: mandarlo en cada tecla
  // dispararía un aviso al gerente por cada dígito.
  const [expenseAmountDraft, setExpenseAmountDraft] = useState<{ id: string; value: number } | null>(null);

  // Cobranzas Fase 9: los ajustes de todas las cuotas de la OT, en UNA consulta — el total por
  // fila y el dialogo salen del mismo arreglo.
  const { data: adjustments } = useInstallmentAdjustments(woId || undefined);
  // La bitácora de todas las cuotas de la OT, en UNA consulta.
  const { data: events } = useInstallmentEvents(woId || undefined);
  // Por ID de cuota y no por posición en `installments`: las filas de gastos facturados viven
  // en otro arreglo (`expenseRows`) y también tienen bitácora.
  const [historyDialog, setHistoryDialog] = useState<{ installmentId: string; number: number } | null>(null);
  // "Ver solicitud" desde el historial cambia el CONTENIDO del mismo modal (sin cerrar ni abrir
  // otro) y "Volver" regresa a la linea de tiempo en el mismo punto del scroll.
  const [historyView, setHistoryView] = useState<BillingRequest | null>(null);
  const historyScrollTop = useRef(0);
  const closeHistory = () => {
    setHistoryDialog(null);
    setHistoryView(null);
    historyScrollTop.current = 0;
  };
  const addAdjustment = useAddInstallmentAdjustment();
  const deleteAdjustment = useDeleteInstallmentAdjustment();
  const [adjustmentsDialog, setAdjustmentsDialog] = useState<{ installmentId: string } | null>(null);

  // El formulario se limpia al ABRIR, no sólo al cerrar. Limpiar sólo al cerrar dejaba los
  // valores de una cuota cargados en el diálogo de la siguiente: el botón "Cerrar" pone el
  // estado en null por su cuenta y Radix no dispara `onOpenChange`, así que ese camino nunca
  // limpiaba. Abrir es el único momento que garantiza empezar en blanco.
  const resetAdjustmentForm = () => {
    setAdjustmentType("descuento");
    setAdjustmentAmount(0);
    setAdjustmentReason("");
    setSuggestedDifference(null);
  };

  const openAdjustments = (installmentId: string) => {
    if (blockIfPlanDirty()) return;
    resetAdjustmentForm();
    setAdjustmentsDialog({ installmentId });
  };

  const closeAdjustments = () => {
    setAdjustmentsDialog(null);
    resetAdjustmentForm();
  };
  const [adjustmentType, setAdjustmentType] = useState<"descuento" | "diferencia_cambio">("descuento");
  const [adjustmentAmount, setAdjustmentAmount] = useState(0);
  const [adjustmentReason, setAdjustmentReason] = useState("");
  // El numero que la base propone para una diferencia de cambio; null = no hay cuenta que
  // hacer (la cuota no esta cobrada, va en Bs, o le falta alguno de los dos TC).
  const [suggestedDifference, setSuggestedDifference] = useState<number | null>(null);
  const dialogAdjustments = adjustmentsForInstallment(adjustments, adjustmentsDialog?.installmentId);
  // Con la cuota cobrada, su descuento ya no se retira (el servidor lo rechaza igual).
  const dialogInstallmentCompleted =
    installments.find((i) => i.installment_id === adjustmentsDialog?.installmentId)?.status === "Completed";
  const historyEvents = eventsForInstallment(events, historyDialog?.installmentId);
  const historyRequests = requestsForInstallment(billingRequests, historyDialog?.installmentId);
  // A que envio pertenece cada evento de la solicitud: los envios van en orden (version 1, 2...), asi
  // que se cuentan los "enviada" de la bitacora de la mas vieja a la mas nueva.
  const historyEventVersion = new Map<string, number>();
  {
    let version = 0;
    for (const ev of [...historyEvents].reverse()) {
      if (ev.action === "billing_request_sent") version += 1;
      if (ev.action.startsWith("billing_request_") && version > 0) historyEventVersion.set(ev.event_id, version);
    }
  }

  /**
   * Una línea por evento, en el idioma del negocio. La tabla guarda el QUÉ en bruto
   * (`action` más las columnas que ese tipo usa); traducirlo acá, y no al escribirlo, deja la
   * bitácora intacta si mañana cambia la redacción.
   */
  const describeEvent = (ev: InstallmentEvent): string => {
    switch (ev.action) {
      case "status_change": {
        // Facturar sin solicitud: el paso a Facturada con motivo solo lo escribe
        // invoice_installment_without_request(). El motivo se muestra debajo, como en los demás.
        const withoutRequest = ev.from_status === "Pending" && ev.to_status === "Invoiced" && !!ev.reason;
        const change = withoutRequest
          ? t("workOrders.paymentPlan.historyInvoicedWithoutRequest")
          : t("workOrders.paymentPlan.historyStatusChange", {
              from: ev.from_status ? t(`workOrders.paymentPlan.status${ev.from_status}`) : "—",
              to: ev.to_status ? t(`workOrders.paymentPlan.status${ev.to_status}`) : "—",
            });
        // 1028-214 (Q49): el TC con que se facturó o se cobró, y de qué cotización salió.
        if (ev.exchange_rate == null) return change;
        return (
          change +
          t("workOrders.paymentPlan.historyExchangeRate", { rate: formatRate(Number(ev.exchange_rate)) }) +
          (ev.exchange_rate_date
            ? t("workOrders.paymentPlan.historyExchangeRateDate", { date: fmtDate(ev.exchange_rate_date) })
            : t("workOrders.paymentPlan.historyExchangeRateManual"))
        );
      }
      case "rescheduled":
        return t("workOrders.paymentPlan.historyRescheduled", {
          from: fmtDate(ev.old_date),
          to: fmtDate(ev.new_date),
        });
      case "confirmation":
        // La confirmación lleva la fecha en `new_date`; el rechazo, la fecha que se rechazó en
        // `old_date`. Es lo que distingue "confirmó para el X" de "no confirmó el X".
        return ev.new_date
          ? t("workOrders.paymentPlan.historyConfirmed", { date: fmtDate(ev.new_date) })
          : t("workOrders.paymentPlan.historyNotConfirmed", { date: fmtDate(ev.old_date) });
      case "adjustment":
        return t("workOrders.paymentPlan.historyAdjustment", {
          amount: `${ev.currency ?? ""} ${formatAmount(ev.amount ?? 0, ev.currency ?? currency)}`.trim(),
        });
      case "adjustment_removed":
        return t("workOrders.paymentPlan.historyAdjustmentRemoved", {
          amount: `${ev.currency ?? ""} ${formatAmount(ev.amount ?? 0, ev.currency ?? currency)}`.trim(),
        });
      case "payment_date_corrected":
        return t("workOrders.paymentPlan.historyPaymentDateCorrected", {
          from: fmtDate(ev.old_date),
          to: fmtDate(ev.new_date),
        });
      case "reimbursement_amount_changed":
        return t("workOrders.paymentPlan.historyReimbursementAmount", {
          amount: `${ev.currency ?? ""} ${formatAmount(ev.amount ?? 0, ev.currency ?? "BOB")}`.trim(),
        });
      case "billing_request_sent":
        return t("workOrders.billingRequest.historySent");
      case "billing_request_returned":
        return t("workOrders.billingRequest.historyReturned");
      case "billing_request_withdrawn":
        return t("workOrders.billingRequest.historyWithdrawn");
      default:
        return ev.action;
    }
  };


  const currentPlan = plan ?? { wo_id: woId, exchange_rate: null, payment_days: 30, exchange_rate_mode: "fijo" as ExchangeRateMode };
  const numInstallments = installments.length;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/La_Paz" }).format(new Date());

  // conta/fecha_pasada: el selector de fecha real solo existe donde la transición la registra:
  // facturar (Pending → Invoiced) y cobrar (→ Completed). Overdue ↔ Invoiced conserva las fechas.
  const transitionDateVisible =
    !!pendingChange &&
    ((pendingChange.newStatus === "Invoiced" && pendingChange.row.status === "Pending") ||
      pendingChange.newStatus === "Completed");
  // La fecha con la que arranca el diálogo. Al facturar una cuota Pendiente que ya tiene su Fecha
  // Fact. de cobranza puesta en la columna (editable antes de facturar), se respeta esa fecha en
  // vez de volver a pedirla; vale solo si no es futura. Al cobrar, o sin fecha puesta, hoy.
  const initialTransitionDate = (row: PaymentInstallmentInput, newStatus: string) =>
    newStatus === "Invoiced" &&
    row.status === "Pending" &&
    row.collection_invoice_date &&
    row.collection_invoice_date <= today
      ? row.collection_invoice_date
      : today;
  // Re-sugiere el TC con la cotización de `d` (solo modo variable, moneda ≠ BOB y TC no fijado).
  // La usan el selector de fecha del diálogo y la apertura con una fecha ya puesta.
  const suggestRateForDate = async (row: PaymentInstallmentInput, d: string, pinned: boolean) => {
    if (installmentCurrency(row) === "BOB" || currentPlan.exchange_rate_mode !== "variable" || pinned) return;
    const result = await lookupRate("dialog", d);
    if (result.status === "stale") return;
    // Sin cotización para esa fecha ni anterior: se conserva el TC que había.
    if (result.status === "none") {
      toast.error(t("workOrders.paymentPlan.invoiceRateNotFound"));
      return;
    }
    setInvoiceRate(result.rate);
    setInvoiceRateOriginDate(result.sourceDate);
    setRateNote("dialog", d, result.sourceDate);
  };
  // Al cobrar, el pago no puede ser anterior a la factura (INSTALLMENT_DATE_BEFORE_INVOICE).
  const transitionMinDate =
    pendingChange?.newStatus === "Completed" ? pendingChange.row.collection_invoice_date ?? undefined : undefined;
  // Defensa: el calendario ya impide estas fechas, pero Confirmar no debe depender de eso.
  const transitionDateInvalid =
    transitionDateVisible &&
    (!transitionDate ||
      transitionDate > today ||
      (!!transitionMinDate && transitionDate < transitionMinDate));

  // MUST FIX review iteracion 2 #1/#3 (decision del operador 2026-09-07: "si una cuota
  // ya esta facturada, no se puede modificar o eliminar de ninguna manera"): una cuota
  // con status <> 'Pending' nunca participa de la redistribucion de porcentaje/monto,
  // nunca se renumera, y nunca puede quedar excluida al reducir la cantidad de cuotas.
  // Declarado antes del efecto de feeWithTax (0722-156b review iteracion 4 #4) porque
  // ese efecto tambien necesita excluir estas cuotas del recalculo de amount.
  const isLocked = (inst: PaymentInstallmentInput) => inst.status !== "Pending";

  const installmentCurrency = (inst: PaymentInstallmentInput) => inst.currency ?? currency;

  // El monto de una cuota EN SU MONEDA. Una cuota en otra moneda cobra el MISMO valor
  // convertido con el TC del plan (decisión del operador 2026-10-20), no un monto distinto:
  // así el porcentaje sigue significando lo que dice y el plan sigue repartiendo el 100% del
  // honorario.
  const amountFor = (inst: PaymentInstallmentInput, pct = inst.percentage) =>
    computeAmountInCurrency(pct, feeWithTax, installmentCurrency(inst), currency, currentPlan.exchange_rate);
  const recalculate = (rows: PaymentInstallmentInput[]) => {
    const calculated = allocateInstallmentAmounts(rows, feeWithTax, currency, currentPlan.exchange_rate);
    if (!calculated) { toast.error(t("workOrders.paymentPlan.validationAllocation")); return; }
    onInstallmentsChange(calculated);
  };
  const displayedAmount = (inst: PaymentInstallmentInput) => inst.amount ?? (isLocked(inst) ? 0 : amountFor(inst));
  // Equivalente en Bs de una cuota. Una cuota en Bs no se convierte, y una congelada sin importe
  // no tiene equivalente (displayedAmount la muestra como 0).
  const bobEquivalent = (inst: PaymentInstallmentInput, base: number, rate: number | null) =>
    installmentCurrency(inst) === "BOB" || (isLocked(inst) && inst.amount == null)
      ? null
      : computeConvertedAmount(base, rate);
  // TC del equivalente que muestra la tabla. Una cuota sin facturar y sin TC propio se estima al
  // TC actual (solo USD: USDT no se convierte); facturada, solo vale el TC registrado.
  const tableRate = (inst: PaymentInstallmentInput, stored: number | null) =>
    !isLocked(inst) && !(Number(stored) > 0) && installmentCurrency(inst) === "USD" ? latestBuyRate : stored;
  // Gris y chico mientras es un estimado; destacado cuando ya se facturó.
  const tableBobClass = (inst: PaymentInstallmentInput) =>
    cn("whitespace-nowrap mt-1", isLocked(inst) ? "text-sm font-semibold text-foreground" : "text-[10px] text-muted-foreground");

  const formatRate = (rate: number) =>
    Number(rate).toLocaleString(numericLocale === "es" ? "es-BO" : "en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    });

  // 1028-214: el TC "del día" con su cotización, para los diálogos de facturar/cobrar. Sin
  // cotización cae al TC del plan, que no sale de ninguna fecha.
  const todayDialogRate = (): { rate: number | null; date: string | null } =>
    latestBuyRate != null
      ? { rate: latestBuyRate, date: latestBuyRateDate }
      : { rate: currentPlan.exchange_rate, date: null };

  // 1028-214: "Cotización del …" debajo del TC de una cuota. No se repite si ya está a la
  // vista el aviso de que la cotización no es la del día elegido, que dice lo mismo.
  const renderRateOrigin = (rateDate: string | null | undefined, noteKey: string) => {
    if (!rateDate) return null;
    const note = rateNotes[noteKey];
    if (note && note.used !== note.requested) return null;
    return (
      <p className="text-[10px] text-muted-foreground" data-testid={`rate-origin-${noteKey}`}>
        {t("workOrders.paymentPlan.rateOriginDate", { date: fmtDate(rateDate) })}
      </p>
    );
  };

  const hasAlert = installments.some((inst) => isAlertDue(inst));

  const percentageSum = installments.reduce((s, i) => s + i.percentage, 0);
  const percentageSumDisplay = parseFloat(percentageSum.toFixed(2));
  const percentageValid = Math.abs(percentageSum - 100) <= 0.01;

  // Iteración 18 #3: debe sumar exactamente lo que se ve en cada fila (línea ~751)
  // -- una cuota isLocked muestra su inst.amount congelado, no el recálculo con el
  // fee actual; antes de este fix el total del footer sí lo recalculaba para TODAS
  // las cuotas, divergiendo del monto real si el fee cambiaba tras facturar.
  const totalAmount = installments.reduce((s, i) => {
    return s + displayedAmount(i);
  }, 0);

  // ----- Plan header handlers -----

  const handlePaymentDaysChange = (val: number) => {
    const updated = { ...currentPlan, payment_days: val };
    onPlanChange(updated);
    // Recalculate agreed_payment_date for any row that has agreed_invoice_date
    onInstallmentsChange(
      installments.map((inst) =>
        inst.agreed_invoice_date
          ? { ...inst, agreed_payment_date: computePaymentDate(inst.agreed_invoice_date, val) }
          : inst,
      ),
    );
  };

  // Iteración 17/18 (decisión del operador 2026-09-10): NULL sigue siendo un valor
  // válido solo mientras el plan NUNCA tuvo un TC real (exchange_rate_history vacía,
  // Decisión #7 de plan_v2.md) -- pero una vez que el campo tiene un valor real, no se
  // permite borrarlo a NULL (para corregirlo se tipea el número nuevo encima). Sin
  // esto, un plan con cuotas ya sincronizadas a un TC podía quedar en NULL mientras las
  // cuotas se quedaban con el TC viejo -- ver review.md, hallazgo cerrado reemplazando
  // el fix original (propagar NULL en el trigger de re-sync) por esta prevención en el
  // origen, replicada también en la base de datos (wo_payment_plan_guard_exchange_rate).
  const handleExchangeRateChange = (val: number) => {
    if (val <= 0 && currentPlan.exchange_rate != null) {
      setRateInputBlank(true);
      return;
    }
    setRateInputBlank(false);
    const updatedPlan = { ...currentPlan, exchange_rate: val > 0 ? val : null };
    onPlanChange(updatedPlan);
    // Modo Fijo: el TC de creacion se re-sincroniza a las 2 columnas de TC de toda
    // cuota aun editable (una ya congelada conserva su valor guardado sin cambios).
    if (updatedPlan.exchange_rate_mode === "fijo") {
      onInstallmentsChange(applyExchangeRateMode("fijo", updatedPlan.exchange_rate, installments));
    }
  };
  // Los handlers cierran sobre el plan y las cuotas del render en que se crearon. Una consulta
  // de TC por fecha aplica su resultado DESPUÉS de esperar la RPC, cuando ese render ya puede
  // ser viejo: sin este ref, aplicar el TC reescribiría el plan con un estado anterior y
  // perdería lo que se editó mientras tanto.
  const latestRateHandlersRef = useRef<{
    handleExchangeRateChange: (val: number) => void;
    handleInvoiceRateChange?: (idx: number, val: number, rateDate?: string | null) => void;
    handlePaymentRateChange?: (idx: number, val: number, rateDate?: string | null) => void;
  }>({ handleExchangeRateChange });
  latestRateHandlersRef.current.handleExchangeRateChange = handleExchangeRateChange;

  // 1028-214: el TC del plan desde una fecha. Se guarda con el plan, como si se hubiera
  // escrito: en modo Fijo, handleExchangeRateChange ya lo propaga a las cuotas.
  const applyPlanRateFromDate = async (date: string) => {
    const result = await lookupRate("plan", date);
    if (result.status === "stale") return;
    if (result.status === "none") {
      toast.error(t("workOrders.paymentPlan.invoiceRateNotFound"));
      return;
    }
    latestRateHandlersRef.current.handleExchangeRateChange(result.rate);
    setRateNote("plan", date, result.sourceDate);
  };

  // 0722-156b: cambiar de modo re-sincroniza (Fijo) o inicializa los campos aun sin
  // valor (Variable, con el ultimo TC de compra conocido — nunca pisa un valor ya
  // capturado por el usuario o ya congelado).
  //
  // MUST FIX review iteracion 21 #2 (codex): mismo bug que la iteracion 20 #2 (el
  // efecto de "resolucion tardia" del TC), pero en este otro code path -- cambiar
  // el modo a Variable rellenaba invoice_exchange_rate de una cuota YA guardada
  // (installment_id real) con TC null, y el trigger rechaza (EXCHANGE_RATE_LOCKED)
  // ese cambio mientras la OT no este Aprobada, bloqueando el guardado del cambio
  // de modo. Mismo guard: solo filas todavia sin persistir se autocompletan.
  const handleModeChange = (mode: ExchangeRateMode) => {
    const updatedPlan = { ...currentPlan, exchange_rate_mode: mode };
    onPlanChange(updatedPlan);
    if (mode === "fijo") {
      onInstallmentsChange(applyExchangeRateMode("fijo", updatedPlan.exchange_rate, installments));
    } else {
      onInstallmentsChange(
        installments.map((inst) => ({
          ...inst,
          invoice_exchange_rate:
            !inst.installment_id && isInvoiceRateEditable(inst.status) && inst.invoice_exchange_rate == null
              ? latestBuyRate
              : inst.invoice_exchange_rate,
          payment_exchange_rate:
            !inst.installment_id && isPaymentRateCaptureEditable(inst.status) && inst.payment_exchange_rate == null
              ? latestBuyRate
              : inst.payment_exchange_rate,
        })),
      );
    }
  };

  // Auto-initialize to 1 installment only for brand-new WOs (woId is empty string).
  // For existing WOs (woId is a UUID), data comes from DB hydration — don't override.
  useEffect(() => {
    if (!woId && installments.length === 0 && isEditable && canEditPaymentPlan) {
      handleNumInstallmentsChange(1);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Autocompleta el TC de creacion con el ultimo TC de compra conocido mientras este
  // vacio y editable. Sin ref de "una sola vez": ese candado permanente se quedaba
  // trabado si corria antes de que useLatestExchangeRate resolviera, o si una
  // rehidratacion posterior del work order (useWorkOrderById) volvia a pisar el plan
  // local con el valor null que todavia esta en la DB (BUG reportado 2026-09-05: la
  // caja de creacion se quedaba en 0 pese a que la referencia ya mostraba el TC
  // vigente). El propio chequeo `exchange_rate != null` ya evita reintentos una vez
  // que hay un valor (autocompletado o tecleado por el usuario).
  //
  // MUST FIX 0722-156b review iteracion 4 #5: este efecto no chequeaba
  // installments.length -- en una OT existente en Draft (USD/USDT) que todavia no
  // tiene NINGUN plan de pagos configurado, currentPlan es el objeto de fallback
  // (plan == null); apenas resolvia el TC de compra, este efecto llamaba a
  // onPlanChange y volvia "sucia" la pagina (WorkOrderEdit.tsx compara paymentPlan
  // contra originalPaymentPlan) sin que el usuario hubiera tocado nada -- y como
  // persistNonRiskChanges solo actua con installments.length > 0 o con un plan_id ya
  // existente, ese plan sintetico no se podia ni guardar ni descartar. Exigir al
  // menos 1 cuota antes de autocompletar evita crear un plan "fantasma".
  //
  // MUST FIX 0722-156b review iteracion 10 #5: tampoco chequeaba currency !== "BOB"
  // -- el TC (Decision #8 de plan_v2.md) solo aplica a USD/USDT, nunca a BOB, pero
  // useLatestExchangeRate() no esta filtrado por moneda de la OT, asi que este efecto
  // igual autocompletaba exchange_rate en una OT en BOB con al menos 1 cuota. Como
  // WorkOrderEdit.tsx compara paymentPlan contra originalPaymentPlan con un
  // JSON.stringify crudo (no el mas cuidadoso isPaymentPlanRestDirty), esto marcaba
  // "sin guardar" a CUALQUIER OT en BOB abierta para editar, sin que el usuario
  // tocara nada.
  //
  // Decision del operador 2026-09-10: mismo riesgo con canEditPaymentPlan -- si un
  // socio (no gerente del encargo) abre la OT, este efecto no debe autocompletar un
  // valor que ese usuario no podria guardar (el trigger lo rechazaria con
  // EXCHANGE_RATE_FORBIDDEN, y ahora ademas la RLS "Manager can manage payment plans"
  // rechazaria el UPDATE completo), dejando la pagina "sucia" sin que haya tocado nada.
  useEffect(() => {
    if (currency === "BOB") return;
    if (currentPlan.exchange_rate != null) return;
    if (!isEditable || !canEditPaymentPlan || latestBuyRate == null || installments.length === 0) return;
    onPlanChange({ ...currentPlan, exchange_rate: latestBuyRate });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currency, currentPlan.exchange_rate, isEditable, canEditPaymentPlan, latestBuyRate, installments.length]);

  // MUST FIX 0722-156b review iteracion 1 #2: el efecto de arriba solo autocompleta
  // plan.exchange_rate — nunca re-sincronizaba las cuotas ya creadas cuando
  // useLatestExchangeRate resuelve DESPUES de que las filas ya existian con TC null
  // (ej. el plan se crea con handleNumInstallmentsChange antes de que la query
  // resuelva). Sin esto, esas cuotas se quedaban mostrando "—" para siempre. En Fijo,
  // re-sincroniza con applyExchangeRateMode en cuanto haya TC de creacion; en
  // Variable, rellena solo los campos aun editables que sigan en null, igual que
  // handleModeChange ya hace al cambiar de modo.
  //
  // MUST FIX 0722-156b review iteracion 10 #5: mismo gate de currency !== "BOB" que
  // el efecto de arriba -- ver ese comentario.
  //
  // Decision del operador 2026-09-10: mismo gate de canEditPaymentPlan que el efecto
  // de arriba -- sin esto, un socio que solo puede VER una OT Draft ajena (via "Team
  // can view payment plans", que si lo sigue permitiendo) veria el plan marcarse
  // "sucio" apenas resuelve el TC de compra, sin poder ni guardarlo ni descartarlo.
  useEffect(() => {
    if (currency === "BOB") return;
    if (latestBuyRate == null || !isEditable || !canEditPaymentPlan || installments.length === 0) return;
    if (currentPlan.exchange_rate_mode === "fijo") {
      if (currentPlan.exchange_rate == null) return;
      const needsSync = installments.some(
        (inst) =>
          (isInvoiceRateEditable(inst.status) && inst.invoice_exchange_rate == null) ||
          (isPaymentRateEditable(inst.status) && inst.payment_exchange_rate == null),
      );
      if (needsSync) {
        onInstallmentsChange(applyExchangeRateMode("fijo", currentPlan.exchange_rate, installments));
      }
    } else {
      // MUST FIX review iteracion 20 #2 (codex): en modo Variable, el TC por cuota
      // es una captura independiente que el trigger (Iteracion 13) solo acepta con
      // la OT Aprobada -- una cuota que YA se guardo (tiene installment_id real)
      // con este campo en null (porque exchange_rate_history estaba vacia al
      // crearla) no debe autocompletarse mas tarde solo porque latestBuyRate
      // resolvio: si la OT sigue Draft/en revision, sync_wo_payment_installments
      // reenvia TODAS las cuotas en cada guardado, y el trigger rechaza (
      // EXCHANGE_RATE_LOCKED) ese cambio -- bloqueando CUALQUIER guardado
      // posterior del plan, no solo el de esta cuota. Decision del operador: una
      // vez guardada/enviada, se muestra el valor que ya tiene (aunque sea null),
      // nunca uno autocompletado nuevo. Este autocompletado solo debe alcanzar a
      // filas todavia sin persistir (installment_id ausente -- mismo criterio ya
      // usado por handleNumInstallmentsChange al crearlas, y por PEM17 para
      // "no persiste al hacer blur en una fila nueva").
      const needsInit = installments.some(
        (inst) =>
          (!inst.installment_id && isInvoiceRateEditable(inst.status) && inst.invoice_exchange_rate == null) ||
          (!inst.installment_id && isPaymentRateCaptureEditable(inst.status) && inst.payment_exchange_rate == null),
      );
      if (needsInit) {
        onInstallmentsChange(
          installments.map((inst) => ({
            ...inst,
            invoice_exchange_rate:
              !inst.installment_id && isInvoiceRateEditable(inst.status) && inst.invoice_exchange_rate == null
                ? latestBuyRate
                : inst.invoice_exchange_rate,
            payment_exchange_rate:
              !inst.installment_id && isPaymentRateCaptureEditable(inst.status) && inst.payment_exchange_rate == null
                ? latestBuyRate
                : inst.payment_exchange_rate,
          })),
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currency, latestBuyRate, isEditable, canEditPaymentPlan, currentPlan.exchange_rate_mode, currentPlan.exchange_rate, installments.length]);

  // When feeWithTax changes (e.g. adjustment edited), recompute stored amounts so
  // the saved value matches what the table displays. Guard via ref to avoid loops.
  //
  // MUST FIX 0722-156b review iteracion 4 #4: este recalculo tocaba `amount` de TODAS
  // las cuotas sin filtrar por status -- el trigger de freeze (INSTALLMENT_LOCKED)
  // rechaza cualquier cambio de amount en una cuota no-Pending, asi que revertir una
  // OT aprobada con una cuota ya facturada y corregir el ajuste/presupuesto despues
  // hacia fallar el guardado completo del plan. Las cuotas bloqueadas (isLocked)
  // conservan su amount ya congelado, igual que ya hace el guard de DB.
  const prevFeeWithTax = useRef(feeWithTax);
  const prevPlanRate = useRef(currentPlan.exchange_rate);
  const prevInstallmentCount = useRef(installments.length);
  useEffect(() => {
    const wasEmpty = prevInstallmentCount.current === 0;
    prevInstallmentCount.current = installments.length;
    const rateChanged = prevPlanRate.current !== currentPlan.exchange_rate;
    prevPlanRate.current = currentPlan.exchange_rate;
    if (wasEmpty && installments.some((inst) => inst.installment_id)) {
      prevFeeWithTax.current = feeWithTax;
      return;
    }
    const hasMixedCurrency = installments.some((inst) => installmentCurrency(inst) !== currency);
    if ((prevFeeWithTax.current === feeWithTax && !(rateChanged && hasMixedCurrency)) || installments.length === 0) {
      prevFeeWithTax.current = feeWithTax;
      return;
    }
    prevFeeWithTax.current = feeWithTax;
    recalculate(installments);
  }, [feeWithTax, installments.length, currentPlan.exchange_rate]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- Installment count handler -----

  // MUST FIX review iteracion 2 #4 (decision del operador: bloquear): si ya existe
  // alguna cuota facturada, el TC/modo del plan tampoco se puede tocar, aunque la OT
  // haya vuelto a Draft (revertir aprobacion + cambiar de modo dejaria el TC "oficial"
  // del plan desalineado del TC realmente aplicado a esa cuota). El trigger de DB
  // (wo_payment_plan_guard_exchange_rate) es la garantia real; esto es solo UX.
  const planLocked = installments.some(isLocked);

  const handleNumInstallmentsChange = (count: number) => {
    if (count < 0 || count > 24) return;
    const current = installments.length;
    if (count === current) return;

    const lockedCount = installments.filter(isLocked).length;
    if (count < lockedCount) {
      toast.error(t("workOrders.paymentPlan.validationCannotRemoveInvoiced"));
      return;
    }

    const lockedPercentageSum = installments
      .filter(isLocked)
      .reduce((s, i) => s + i.percentage, 0);
    const unlockedTargetCount = count - lockedCount;
    const unlockedPercentages = distributePercentages(unlockedTargetCount, 100 - lockedPercentageSum);

    let unlockedIdx = 0;
    const redistribute = (inst: PaymentInstallmentInput): PaymentInstallmentInput => {
      if (isLocked(inst)) return inst;
      const pct = unlockedPercentages[unlockedIdx++];
      return { ...inst, percentage: pct, amount: amountFor(inst, pct) };
    };

    if (count > current) {
      const addedCount = count - current;
      const initialRate = currentPlan.exchange_rate_mode === "fijo" ? currentPlan.exchange_rate : latestBuyRate;
      const nextNumber = Math.max(0, ...installments.map((i) => i.installment_number)) + 1;
      const redistributed = installments.map(redistribute);
      const added: PaymentInstallmentInput[] = Array.from({ length: addedCount }, (_, i) => {
        const pct = unlockedPercentages[unlockedIdx++];
        return {
          wo_id: woId,
          plan_id: plan?.plan_id,
          installment_number: nextNumber + i,
          agreed_invoice_date: null,
          agreed_payment_date: null,
          collection_invoice_date: null,
          collection_payment_date: null,
          payment_date_actual: null,
          percentage: pct,
          // Una cuota recien creada va SIEMPRE en la moneda de la OT (currency null), asi que
          // no hay nada que convertir: se cambia despues, con el selector de la fila.
          amount: computeAmount(pct, feeWithTax),
          status: "Pending" as PaymentInstallmentStatus,
          invoice_exchange_rate: initialRate,
          // MUST FIX review iteracion 21 #1 (codex): en modo Variable,
          // payment_exchange_rate nunca deberia tener valor mientras la cuota
          // sigue Pending -- isPaymentRateCaptureEditable la excluye a proposito
          // (es una captura independiente de contabilidad que arranca recien al
          // facturar, Decision #4). En Fijo si debe reflejar el TC del plan
          // desde la creacion, igual que invoice_exchange_rate -- ahi ambos son
          // siempre un espejo del mismo TC, nunca una captura independiente.
          payment_exchange_rate: currentPlan.exchange_rate_mode === "fijo" ? initialRate : null,
        };
      });
      recalculate([...redistributed, ...added]);
    } else {
      // Reducing: drop Pending rows starting from the END of the array (matches the
      // prior tail-drop behavior when nothing is locked); a locked row is never a
      // candidate for dropping — already guaranteed by the lockedCount guard above.
      let pendingToDrop = current - count;
      const dropAt = new Set<number>();
      for (let i = installments.length - 1; i >= 0 && pendingToDrop > 0; i--) {
        if (!isLocked(installments[i])) {
          dropAt.add(i);
          pendingToDrop--;
        }
      }
      recalculate(
        installments.filter((_, i) => !dropAt.has(i)).map(redistribute),
      );
    }
  };

  // ----- Row handlers -----

  const handleInvoiceDateChange = (idx: number, value: string) => {
    const updated = installments.map((inst, i) => {
      if (i !== idx) return inst;
      const newPaymentDate = value
        ? computePaymentDate(value, currentPlan.payment_days)
        : null;
      return { ...inst, agreed_invoice_date: value || null, agreed_payment_date: newPaymentDate };
    });
    onInstallmentsChange(updated);
  };

  const handlePercentageChange = (idx: number, val: number) => {
    recalculate(
      installments.map((inst, i) =>
        i === idx
          ? { ...inst, percentage: val, amount: amountFor(inst, val) }
          : inst,
      ),
    );
  };

  // Honorarios con centavos: el gerente escribe el MONTO de la cuota (en la moneda de la OT) y el
  // porcentaje se calcula (hasta 6 decimales) para que el monto salga exacto al centavo.
  const handleAmountChange = (idx: number, val: number) => {
    const pct = percentageForAmount(val, feeWithTax);
    if (pct === null) { toast.error(t("workOrders.paymentPlan.validationAmountRange")); return; }
    handlePercentageChange(idx, pct);
    // Con totales > 1.000.000,00 un porcentaje de 6 decimales puede no reproducir el monto exacto: se aplica el más cercano y se avisa.
    const reached = computeAmount(pct, feeWithTax);
    if (Math.round(reached * 100) !== Math.round(val * 100)) {
      toast.warning(t("workOrders.paymentPlan.amountInexact", { amount: formatAmount(reached) }));
    }
  };

  // MUST FIX review iteracion 6 #3: onChange (via onInstallmentsChange, que vive en el
  // padre) actualiza el estado de forma asincrona; el onBlur de mas abajo, que persiste
  // el valor con updateInstallmentExchangeRate.mutate(...), corre en el MISMO tick que
  // un onChange de normalizacion disparado por numeric-input.tsx al perder foco (ej.
  // limpiar un separador decimal colgado como "7,") -- si el onBlur lee `inst.*` del
  // closure del ultimo render, todavia no ve ese valor recien normalizado y persiste el
  // anterior. Este ref se actualiza de forma sincrona en el mismo evento, asi que el
  // onBlur siempre puede leer el valor mas reciente sin depender de que el re-render ya
  // haya ocurrido.
  const pendingRateEditsRef = useRef<Record<string, { invoice?: number | null; payment?: number | null }>>({});

  // 0722-156b: solo relevantes en modo Variable (en Fijo la celda es de solo lectura,
  // reflejando el TC de creacion) — el freeze real lo aplica el trigger de DB sobre
  // la columna status persistida, `disabled` aca es solo UX.
  // 1028-214: `rateDate` es la cotización de la que salió el TC (null = tecleado a mano).
  const handleInvoiceRateChange = (idx: number, val: number, rateDate: string | null = null) => {
    const inst = installments[idx];
    const normalized = val > 0 ? val : null;
    const key = inst.installment_id ?? String(idx);
    pendingRateEditsRef.current[key] = { ...pendingRateEditsRef.current[key], invoice: normalized };
    onInstallmentsChange(
      installments.map((i, idx2) =>
        idx2 === idx ? { ...i, invoice_exchange_rate: normalized, invoice_exchange_rate_date: rateDate } : i,
      ),
    );
  };

  const handlePaymentRateChange = (idx: number, val: number, rateDate: string | null = null) => {
    const inst = installments[idx];
    const normalized = val > 0 ? val : null;
    const key = inst.installment_id ?? String(idx);
    pendingRateEditsRef.current[key] = { ...pendingRateEditsRef.current[key], payment: normalized };
    onInstallmentsChange(
      installments.map((i, idx2) =>
        idx2 === idx ? { ...i, payment_exchange_rate: normalized, payment_exchange_rate_date: rateDate } : i,
      ),
    );
  };
  latestRateHandlersRef.current.handleInvoiceRateChange = handleInvoiceRateChange;
  latestRateHandlersRef.current.handlePaymentRateChange = handlePaymentRateChange;

  // Review de Codex (1028-214): el guardado de una celda de TC sale sin esperarlo, y la celda
  // se habilita apenas vuelve la consulta, no el guardado. Dos guardados seguidos de la misma
  // celda (otra fecha, o teclear y salir) podían llegar en desorden y dejar escrito el anterior.
  // Se encolan por celda: el último que se pide es el último que se escribe. El primero sale en
  // el acto; solo espera el que llega con otro todavía en vuelo.
  type RowRateSave = Parameters<typeof updateInstallmentExchangeRate.mutateAsync>[0];
  const rowRateSaveChainRef = useRef<Record<string, Promise<void>>>({});
  const saveRowRate = (vars: RowRateSave) => {
    const key = `${vars.installmentId}:${vars.field}`;
    // Un error ya lo informa el onError de la mutación; la cola sigue con el siguiente.
    const run = () => updateInstallmentExchangeRate.mutateAsync(vars).then(() => undefined, () => undefined);
    const previous = rowRateSaveChainRef.current[key];
    const current = previous ? previous.then(run) : run();
    rowRateSaveChainRef.current[key] = current;
    void current.then(() => {
      if (rowRateSaveChainRef.current[key] === current) delete rowRateSaveChainRef.current[key];
    });
  };

  // 1028-214: clave del aviso y del turno de consulta de una celda de TC.
  const rowRateKey = (inst: PaymentInstallmentInput, idx: number, field: "invoice" | "payment") =>
    `${inst.installment_id ?? String(idx)}:${field}`;
  // ¿Esta fila está trayendo el TC de una fecha (de facturación o de pago)?
  const rowRateLookupBusy = (inst: PaymentInstallmentInput, idx: number) =>
    !!rateLookupPending[rowRateKey(inst, idx, "invoice")] || !!rateLookupPending[rowRateKey(inst, idx, "payment")];

  // 1028-214: el TC de una cuota desde una fecha (modo Variable). Se guarda en el acto, igual
  // que el onBlur de la celda: con la OT aprobada no hay botón Guardar de página.
  const applyRowRateFromDate = async (idx: number, field: "invoice" | "payment", date: string) => {
    const inst = installments[idx];
    // Mismo guard que el onBlur: si el resto del plan tiene cambios sin guardar, el refetch
    // posterior a este guardado los pisaría.
    if (inst.installment_id && isPaymentPlanDirty) {
      toast.error(t("workOrders.paymentPlan.validationSavePlanFirst"));
      return;
    }
    const key = rowRateKey(inst, idx, field);
    const result = await lookupRate(key, date);
    if (result.status === "stale") return;
    if (result.status === "none") {
      toast.error(t("workOrders.paymentPlan.invoiceRateNotFound"));
      return;
    }
    if (field === "invoice") latestRateHandlersRef.current.handleInvoiceRateChange?.(idx, result.rate, result.sourceDate);
    else latestRateHandlersRef.current.handlePaymentRateChange?.(idx, result.rate, result.sourceDate);
    setRateNote(key, date, result.sourceDate);
    if (inst.installment_id) {
      // Ya se persiste aquí: un blur posterior sin edición nueva no debe volver a mandarlo.
      const pending = pendingRateEditsRef.current[inst.installment_id];
      if (pending) delete pending[field];
      saveRowRate({
        installmentId: inst.installment_id,
        field: field === "invoice" ? "invoice_exchange_rate" : "payment_exchange_rate",
        value: result.rate,
        rateDate: result.sourceDate,
        woId,
      });
    }
  };

  const handleCollectionInvoiceDateChange = (idx: number, value: string) => {
    onInstallmentsChange(
      installments.map((inst, i) => {
        if (i !== idx) return inst;
        const newPaymentDate = value
          ? computePaymentDate(value, currentPlan.payment_days)
          : null;
        return { ...inst, collection_invoice_date: value || null, collection_payment_date: newPaymentDate };
      }),
    );
  };

  // Cobranzas Fase 7: recibe la FILA, no su posición. Las filas de gastos ejecutados viven
  // fuera de `installments` —no reparten el honorario— pero se facturan y se cobran con este
  // mismo flujo, que es justamente el punto: para Contabilidad son plata a cobrar como
  // cualquier cuota.
  const handleStatusChange = (
    inst: PaymentInstallmentInput,
    newStatus: PaymentInstallmentStatus,
    // Cobranzas Fase 6: el TC que la persona confirmó en el diálogo de facturar, y de qué
    // cotización salió (1028-214; null = lo escribió a mano o es el TC del plan).
    // conta/fecha_pasada: `transitionDate` es la fecha real de facturación o de pago elegida en el
    // diálogo; sin ella (llamadores que no pasan por el diálogo) rige hoy de La Paz.
    // Facturar sin solicitud: el motivo del diálogo; con él la mutación usa la RPC de la excepción.
    rateOverride?: {
      invoiceRate: number | null;
      rateOriginDate: string | null;
      transitionDate?: string;
      withoutRequestReason?: string;
    },
  ) => {
    const updates: Partial<PaymentInstallmentInput> = { status: newStatus };
    const chosenDate = rateOverride?.transitionDate || today;
    // El TC del diálogo sólo vale para una cuota que NO va en Bs: en una cuota en bolivianos no
    // hay nada que convertir, y aplicarlo igual le escribía un TC sin sentido —a veces uno
    // heredado de otro diálogo— que en modo fijo hacía rebotar el cobro.
    const rate = installmentCurrency(inst) !== "BOB" ? rateOverride?.invoiceRate ?? null : null;

    if (newStatus === "Invoiced") {
      if (inst.status !== "Overdue") {
        // First invoice (Pending / auto-Overdue→Invoiced): set collection dates
        updates.collection_invoice_date = chosenDate;
        updates.collection_payment_date = computePaymentDate(chosenDate, currentPlan.payment_days);
      }
      // Manual Overdue→Invoiced revert: keep existing collection dates
      updates.payment_date_actual = null;
    }
    if (newStatus === "Completed") {
      updates.payment_date_actual = chosenDate;
      // El TC con el que se cobró, confirmado en el diálogo. Sin esto, se cobraba con lo que
      // hubiera quedado en la columna y después ya no se podía corregir.
      if (rate != null) {
        updates.payment_exchange_rate = rate;
        updates.payment_exchange_rate_date = rateOverride?.rateOriginDate ?? null;
      }
    }
    // Overdue (manual from Invoiced): keep existing collection dates, just change status

    // Sólo el plan de honorarios vive en el estado de la página. Una fila de gastos se
    // refresca sola cuando la mutación invalida la OT.
    if (inst.installment_type !== "expense_reimbursement") {
      onInstallmentsChange(
        installments.map((r) => (r.installment_id === inst.installment_id ? { ...r, ...updates } : r)),
      );
    }

    if (inst.installment_id) {
      updateStatus.mutate({
        installmentId: inst.installment_id,
        newStatus,
        prevStatus: inst.status as PaymentInstallmentStatus,
        woId,
        paymentDays: currentPlan.payment_days,
        // conta/fecha_pasada: solo las transiciones que registran fecha la mandan. La vuelta de
        // mora (Overdue → Invoiced) conserva las fechas de cobranza, así que no lleva invoiceDate.
        invoiceDate: newStatus === "Invoiced" && inst.status !== "Overdue" ? chosenDate : undefined,
        paymentDate: newStatus === "Completed" ? chosenDate : undefined,
        // 0722-156b: snapshot atomico del TC vigente en el local state al momento
        // de confirmar la transicion — el trigger de freeze evalua OLD.status, asi
        // que esto sigue permitido en la MISMA transicion que congela la cuota.
        invoiceExchangeRate:
          newStatus === "Invoiced"
            ? rate ?? inst.invoice_exchange_rate
            : undefined,
        invoiceExchangeRateDate:
          newStatus === "Invoiced" && rate != null ? rateOverride?.rateOriginDate ?? null : undefined,
        paymentExchangeRate:
          newStatus === "Completed"
            ? rate ?? inst.payment_exchange_rate
            : undefined,
        paymentExchangeRateDate:
          newStatus === "Completed" && rate != null ? rateOverride?.rateOriginDate ?? null : undefined,
        withoutRequestReason:
          newStatus === "Invoiced" && inst.status === "Pending" ? rateOverride?.withoutRequestReason : undefined,
      });
    }
  };

  // Las acciones de fila guardan por su cuenta y después refrescan la OT, y ese refresco
  // rehidrata TODO el plan desde la base: si había cambios sin guardar —porcentajes, fechas—
  // se perdían sin aviso. Es el mismo chequeo que ya tenía el selector de estado.
  const blockIfPlanDirty = (): boolean => {
    if (!isPaymentPlanDirty) return false;
    toast.error(t("workOrders.paymentPlan.validationSavePlanFirst"));
    return true;
  };

  const openScheduleDialog = (idx: number, mode: "reschedule" | "notConfirmed") => {
    if (blockIfPlanDirty()) return;
    setScheduleDate("");
    setScheduleReason("");
    setScheduleDialog({ idx, mode });
  };

  const handleScheduleSubmit = () => {
    if (!scheduleDialog) return;
    const inst = installments[scheduleDialog.idx];
    if (!inst?.installment_id) return;
    // La fecha vigente que la pantalla tenía al abrir: viaja como control de concurrencia.
    const expected = currentInvoiceDate(inst);

    if (scheduleDialog.mode === "notConfirmed") {
      recordConfirmation.mutate({
        installmentId: inst.installment_id,
        confirmed: false,
        expectedInvoiceDate: expected,
        note: scheduleReason,
        newInvoiceDate: scheduleDate,
        paymentDays: currentPlan.payment_days,
        woId,
      });
    } else {
      rescheduleInstallment.mutate({
        installmentId: inst.installment_id,
        newInvoiceDate: scheduleDate,
        reason: scheduleReason,
        expectedInvoiceDate: expected,
        paymentDays: currentPlan.payment_days,
        woId,
      });
    }
    setScheduleDialog(null);
  };

  /**
   * Abre el cambio de estado de una cuota (el selector de la fila y, desde la Fase 3 de la Solicitud de
   * Facturacion, el boton "Registrar facturada" de la solicitud enviada).
   */
  /** D17: esta cuota solo se factura con la solicitud enviada (salvo el admin). */
  const invoiceRequiresRequest = (inst: PaymentInstallmentInput): boolean =>
    woApproved &&
    !isAdminViewer &&
    !inst.billing_request_exempt &&
    inst.installment_type !== "expense_reimbursement" &&
    latestRequestForInstallment(billingRequests, inst.installment_id)?.status !== "enviada";

  /**
   * El selector de Estado de la fila. Con la solicitud del gerente enviada, elegir "Facturado" abre
   * primero la solicitud (glosa, contactos, TC) en vez del diálogo de facturar: así Cobranzas la ve
   * antes de facturar, y desde ahí sigue con "Registrar facturada" o la devuelve.
   */
  const pickStatusFromSelect = (inst: PaymentInstallmentInput, idx: number, s: PaymentInstallmentStatus) => {
    if (s === "Invoiced" && inst.status === "Pending" && woApproved) {
      const req = latestRequestForInstallment(billingRequests, inst.installment_id);
      if (req?.status === "enviada") {
        setBillingView(req);
        return;
      }
    }
    startStatusChange(inst, idx, s);
  };

  const startStatusChange = (inst: PaymentInstallmentInput, idx: number, s: PaymentInstallmentStatus) => {
    if (rowRateLookupBusy(inst, idx)) return;
    if (isPaymentPlanDirty && inst.installment_id) {
      toast.error(t("workOrders.paymentPlan.validationSavePlanFirst"));
      return;
    }
    if (s === "Invoiced" || s === "Completed" || s === "Overdue") {
      // conta/fecha_pasada: sin TC protegido hasta que alguna de las ramas
      // de abajo (o la persona, en el diálogo) lo fije.
      let pinnedNow = false;
      setDialogRatePinned(false);
      setTransitionDate(initialTransitionDate(inst, s));
      if (s === "Invoiced") {
        // El modo decide el VALOR POR DEFECTO, no si se puede tocar:
        // fijo trae el TC del plan, variable el del día (Q49).
        // 1028-214: salvo que en Variable alguien ya haya traído el TC
        // de una fecha desde la fila: esa elección se respeta.
        // Solicitud de Facturacion (§6.2): si no, el TC con que el gerente pidió la factura es el
        // valor inicial (editable). En modo fijo manda el del plan.
        const requestRate = (() => {
          const r = latestRequestForInstallment(billingRequests, inst.installment_id);
          return r?.status === "enviada" && r.exchange_rate != null && r.currency === installmentCurrency(inst)
            ? { rate: r.exchange_rate, date: r.rate_date }
            : null;
        })();
        const prefill =
          currentPlan.exchange_rate_mode === "fijo"
            ? { rate: currentPlan.exchange_rate, date: null }
            : inst.invoice_exchange_rate != null && inst.invoice_exchange_rate_date
              ? { rate: inst.invoice_exchange_rate, date: inst.invoice_exchange_rate_date }
              : requestRate ?? todayDialogRate();
        setInvoiceRate(prefill.rate);
        setInvoiceRateOriginDate(prefill.date);
        setInvoiceRateDate("");
        // Protegido: modo fijo, un TC que alguien ya trajo de una fecha o el de la solicitud.
        pinnedNow =
          currentPlan.exchange_rate_mode === "fijo" ||
          (inst.invoice_exchange_rate != null && !!inst.invoice_exchange_rate_date) ||
          requestRate != null;
        setDialogRatePinned(pinnedNow);
      }
      if (s === "Completed") {
        // Al cobrar, el TC por defecto es el del día: es el día en
        // que el dinero entró. Lo que ya tenga la cuota se respeta
        // si alguien lo capturó antes desde la columna.
        const prefill =
          inst.payment_exchange_rate != null
            ? { rate: inst.payment_exchange_rate, date: inst.payment_exchange_rate_date ?? null }
            : todayDialogRate();
        setInvoiceRate(prefill.rate);
        setInvoiceRateOriginDate(prefill.date);
        setInvoiceRateDate("");
        // Protegido: modo fijo, o un TC de pago ya capturado en la cuota.
        setDialogRatePinned(
          currentPlan.exchange_rate_mode === "fijo" || inst.payment_exchange_rate != null,
        );
      }
      // El aviso de "otra fecha" era de la cuota anterior.
      clearRateNote("dialog");
      // Facturar sin solicitud: una cuota de honorarios de una OT aprobada, sin solicitud enviada y
      // no exenta. El admin factura directo (D6); sin el permiso la opción ni se ofrece.
      const withoutRequest = s === "Invoiced" && inst.status === "Pending" && invoiceRequiresRequest(inst);
      if (withoutRequest && !canInvoiceWithoutRequest) return;
      setWithoutRequestReason("");
      setPendingChange({ row: inst, newStatus: s, withoutRequest });
      // El TC prellenado es el de hoy; con otra fecha de arranque, el de ese día.
      const startDate = initialTransitionDate(inst, s);
      if (startDate !== today) void suggestRateForDate(inst, startDate, pinnedNow);
    } else {
      handleStatusChange(inst, s);
    }
  };

  /** "Confirmar y solicitar facturacion", y tambien reenviar tras una devolucion o un retiro. */
  const openBillingSubmit = (idx: number, newInvoiceDate?: string) => {
    if (blockIfPlanDirty()) return;
    const inst = installments[idx];
    if (!inst?.installment_id) return;
    setBillingSubmit({
      installmentId: inst.installment_id,
      number: idx + 1,
      expectedInvoiceDate: currentInvoiceDate(inst),
      ...(newInvoiceDate ? { newInvoiceDate, paymentDays: currentPlan.payment_days } : {}),
    });
  };

  /**
   * 2026-12-22 (reporte de Cobranzas): el SIAT no emite facturas con fecha anterior, asi que confirmar una
   * fecha que ya paso deja un dato que nunca se cumple. Con la fecha vencida, primero se pide la fecha real
   * (hoy en adelante) y la RPC reprograma y confirma en un paso. El admin queda libre para corregir datos.
   */
  const startConfirm = (idx: number, mode: "billing" | "confirm") => {
    const inst = installments[idx];
    const current = inst ? currentInvoiceDate(inst) : null;
    if (!isAdminViewer && current && current < today) {
      if (blockIfPlanDirty()) return;
      setPastDateValue("");
      setPastDateDialog({ idx, mode });
      return;
    }
    if (mode === "billing") openBillingSubmit(idx);
    else handleConfirmClient(idx);
  };

  const handlePastDateContinue = () => {
    if (!pastDateDialog || !pastDateValue || pastDateValue < today) return;
    const { idx, mode } = pastDateDialog;
    setPastDateDialog(null);
    if (mode === "billing") openBillingSubmit(idx, pastDateValue);
    else handleConfirmClient(idx, pastDateValue);
  };

  const openBillingWithdraw = (request: BillingRequest) => {
    if (blockIfPlanDirty()) return;
    setBillingWithdrawReason("");
    setBillingWithdraw(request);
  };

  const handleBillingWithdraw = () => {
    if (!billingWithdraw) return;
    withdrawBillingRequest.mutate(
      { requestId: billingWithdraw.request_id, reason: billingWithdrawReason, woId },
      { onSuccess: () => setBillingWithdraw(null) },
    );
  };

  const handleConfirmClient = (idx: number, newInvoiceDate?: string) => {
    if (blockIfPlanDirty()) return;
    const inst = installments[idx];
    if (!inst?.installment_id) return;
    recordConfirmation.mutate({
      installmentId: inst.installment_id,
      confirmed: true,
      expectedInvoiceDate: currentInvoiceDate(inst),
      newInvoiceDate,
      paymentDays: currentPlan.payment_days,
      woId,
    });
  };

  /**
   * Cobranzas Fase 6 (decisión Q29, resuelta el 2026-10-20): cambiar la moneda de una cuota
   * CONVIERTE su monto con el tipo de cambio del plan. El cliente paga el mismo valor en otra
   * moneda, no un monto distinto, así que el porcentaje sigue significando lo que dice y el
   * plan sigue repartiendo el 100% del honorario.
   *
   * No se guarda directo: queda en el estado de la página y viaja con el "Guardar" del plan,
   * igual que el porcentaje y las fechas acordadas. Son todas partes del mismo contrato.
   */
  const handleInstallmentCurrencyChange = (idx: number, next: "BOB" | "USD" | "USDT") => {
    recalculate(
      installments.map((inst, i) => {
        if (i !== idx) return inst;
        // NULL = la moneda de la OT, que es el caso normal y lo que la base espera.
        const value = next === currency ? null : next;
        const updated = { ...inst, currency: value as PaymentInstallmentInput["currency"] };
        return { ...updated, amount: amountFor(updated) };
      }),
    );
  };

  const handleDeleteRow = (idx: number) => {
    // MUST FIX review iteracion 2 #1 (decision del operador): una cuota ya facturada no
    // se puede eliminar de ninguna manera — el trigger BEFORE DELETE de la migracion es
    // la garantia real; esto evita el viaje redondo innecesario al servidor.
    if (isLocked(installments[idx])) {
      toast.error(t("workOrders.paymentPlan.validationCannotRemoveInvoiced"));
      return;
    }
    const remaining = installments.filter((_, i) => i !== idx);
    if (remaining.length === 0) {
      onInstallmentsChange([]);
      return;
    }
    const lockedPercentageSum = remaining.filter(isLocked).reduce((s, i) => s + i.percentage, 0);
    const unlockedCount = remaining.filter((inst) => !isLocked(inst)).length;
    const unlockedPercentages = distributePercentages(unlockedCount, 100 - lockedPercentageSum);
    let unlockedIdx = 0;
    // installment_number deliberately left untouched (including for surviving unlocked
    // rows) — the visible "N°" column already uses array position, not this field, and
    // leaving it alone avoids ever touching a locked row's data.
    recalculate(
      remaining.map((inst) => {
        if (isLocked(inst)) return inst;
        const pct = unlockedPercentages[unlockedIdx++];
        return { ...inst, percentage: pct, amount: amountFor(inst, pct) };
      }),
    );
  };

  // ----- Formatting -----

  // Cobranzas Fase 6 (decisión Q29): una cuota puede ir en otra moneda que la OT. NULL = la de
  // la OT, que es el caso normal.

  const formatAmount = (amount: number, amountCurrency: string = currency) => {
    const amountLocale = amountCurrency === "BOB" ? "es-BO" : "en-US";
    // Honorarios con centavos: siempre 2 decimales; la cuota tiene que cuadrar con el contrato al centavo.
    return Number(amount).toLocaleString(amountLocale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  // Totales POR MONEDA. Nunca se suman montos nativos de monedas distintas: un total que mezcla
  // Bs y USD no significa nada. Si todas las cuotas van en la moneda de la OT —el caso normal—
  // esto da un solo subtotal y se ve igual que antes.
  const totalsByCurrency = installments.reduce<Record<string, number>>((acc, i) => {
    const cur = installmentCurrency(i);
    const amount = displayedAmount(i);
    acc[cur] = (acc[cur] ?? 0) + amount;
    return acc;
  }, {});

  // conta/fecha_pasada: la celda de la columna Fecha Pago. Una cuota completada con fecha real de
  // pago la muestra ENCIMA de la prevista (verde la real, plomo la prevista) y siempre las dos,
  // aunque coincidan. Sin fecha real (no completada, o dato importado antiguo), solo la prevista,
  // que hereda el color plomo de la celda.
  const renderPaymentDateCell = (row: PaymentInstallmentInput) => {
    if (row.status === "Completed" && row.payment_date_actual) {
      return (
        <>
          <span
            className="block text-success"
            title={t("workOrders.paymentPlan.paymentDateActualTitle")}
            data-testid="payment-date-actual"
          >
            {fmtDate(row.payment_date_actual)}
          </span>
          <span
            className="block text-muted-foreground"
            title={t("workOrders.paymentPlan.paymentDateExpectedTitle")}
            data-testid="payment-date-expected"
          >
            {fmtDate(row.collection_payment_date)}
          </span>
        </>
      );
    }
    return <span data-testid="payment-date-expected">{fmtDate(row.collection_payment_date)}</span>;
  };

  // Cobranzas Fase 7: las piezas de una fila de gastos facturados. Las usan la tabla (escritorio)
  // y la tarjeta (móvil, AGENTS.md regla 7), para que las dos vistas no se desincronicen.
  const expenseRowParts = (row: PaymentInstallmentInput) => {
    const display = getInstallmentDisplay(row);
    const stage = display.stage;
    const availableOptions = STATUS_TRANSITIONS[stage];
    // El monto sólo se corrige mientras la fila no se facturó: después, lo
    // que el cliente recibió ya está emitido.
    const amountEditable = canBillExpenses && row.status === "Pending";
    const rowEvents = eventsForInstallment(events, row.installment_id);
    const spent = (
      <>
        {formatAmount(row.net_amount ?? 0, "BOB")}
      </>
    );
    const billed = (
      <>
        {amountEditable ? (
          <NumericInput
            locale={numericLocale}
            value={
              expenseAmountDraft?.id === row.installment_id
                ? expenseAmountDraft.value
                : row.amount ?? 0
            }
            decimals={2}
            min={0}
            className="ml-auto h-8 w-32 text-right text-sm"
            onChange={(v) =>
              setExpenseAmountDraft({ id: row.installment_id!, value: v })
            }
            onBlur={() => {
              const draft = expenseAmountDraft;
              setExpenseAmountDraft(null);
              // Se manda sólo si de verdad cambió: así salir del campo sin
              // tocar nada no genera un aviso al gerente por un cambio que
              // no hubo.
              if (!draft || draft.id !== row.installment_id) return;
              if (draft.value <= 0 || draft.value === (row.amount ?? 0)) return;
              setExpenseAmount.mutate({
                installmentId: row.installment_id!,
                amount: draft.value,
                woId,
              });
            }}
          />
        ) : (
          <span className="font-mono text-xs">
            {formatAmount(row.amount ?? 0, row.currency ?? "BOB")}
          </span>
        )}
        {/* Cuánto de ese monto es impuesto. Sin esto, "gastado 500 / a
            facturar 574,71" se lee como si se le estuviera cobrando de más
            al cliente; con el IVA a la vista se entiende que la firma
            termina recuperando exactamente lo que gastó. */}
        <p className="mt-0.5 text-[10px] text-muted-foreground">
          {t("workOrders.paymentPlan.expenseRowsVat", {
            rate: (taxRate * 100).toFixed(0),
            amount: formatAmount((row.amount ?? 0) * taxRate, row.currency ?? "BOB"),
          })}
        </p>
      </>
    );
    const currencyCell = (
      <>
        {/* Decisión del operador 2026-10-20: la fila nace en Bs, que es la
            moneda en la que los gastos se rinden, pero se puede cobrar en
            otra. Al facturarla, el diálogo de la Fase 6 ya deja elegir el TC
            por fecha. Después de facturar la moneda queda congelada junto
            con el monto. USDT no se mezcla: sólo en una OT en USDT. */}
        {amountEditable ? (
          <Select
            value={row.currency ?? "BOB"}
            onValueChange={(v) => {
              const from = row.currency ?? "BOB";
              if (!row.installment_id || v === from) return;
              // Se convierte con el TC del plan, igual que una cuota de
              // honorarios: el cliente paga el mismo valor en otra moneda.
              const converted = convertAmount(row.amount ?? 0, from, v, currentPlan.exchange_rate);
              if (converted === null) {
                toast.error(t("workOrders.paymentPlan.errorCurrencyNoRate"));
                return;
              }
              setInstallmentCurrency.mutate({
                installmentId: row.installment_id,
                currency: v as "BOB" | "USD" | "USDT",
                amount: converted,
                woId,
              });
            }}
          >
            <SelectTrigger className="h-8 w-24 text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="BOB">BOB</SelectItem>
              {currency === "USDT" ? (
                <SelectItem value="USDT">USDT</SelectItem>
              ) : (
                <SelectItem value="USD">USD</SelectItem>
              )}
            </SelectContent>
          </Select>
        ) : (
          <span className="font-mono text-xs">{row.currency ?? "BOB"}</span>
        )}
      </>
    );
    const invoiceDate = (
      <>
        {fmtDate(row.collection_invoice_date)}
      </>
    );
    const paymentDate = renderPaymentDateCell(row);
    const statusCell = (
      <>
        {isStatusEditable && availableOptions.length > 0 ? (
          <Select
            value={stage}
            onValueChange={(val) => {
              const s = val as PaymentInstallmentStatus;
              if (s === "Invoiced" || s === "Completed" || s === "Overdue") {
                // Se reinicia al facturar Y al cobrar: el estado del TC es
                // compartido con el diálogo de las cuotas, y sin esto una
                // fila de gastos heredaba el último TC que alguien tecleó.
                // En Bs no hay TC; si la fila se pasó a otra moneda, arranca
                // con el del día, igual que una cuota.
                setInvoiceRate(
                  (row.currency ?? "BOB") === "BOB"
                    ? null
                    : latestBuyRate ?? currentPlan.exchange_rate,
                );
                setInvoiceRateDate("");
                setInvoiceRateOriginDate(
                  (row.currency ?? "BOB") !== "BOB" && latestBuyRate != null ? latestBuyRateDate : null,
                );
                // conta/fecha_pasada: en modo fijo el TC es el del plan y no se re-sugiere.
                const startDate = initialTransitionDate(row, s);
                const pinnedNow = currentPlan.exchange_rate_mode === "fijo";
                setDialogRatePinned(pinnedNow);
                setTransitionDate(startDate);
                clearRateNote("dialog");
                setPendingChange({ row, newStatus: s });
                // El TC que se prellenó arriba es el de hoy; si la fecha de arranque es otra, el de ese día.
                if (startDate !== today) void suggestRateForDate(row, startDate, pinnedNow);
              } else {
                handleStatusChange(row, s);
              }
            }}
          >
            <SelectTrigger className={cn("h-8 w-36 text-sm", STATUS_COLORS[stage])}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={stage} disabled className={cn("opacity-50", STATUS_COLORS[stage])}>
                {t(`workOrders.paymentPlan.status${stage}`)}
              </SelectItem>
              {availableOptions.map((val) => (
                <SelectItem key={val} value={val} className={STATUS_COLORS[val]}>
                  {t(`workOrders.paymentPlan.status${val}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
              STATUS_CHIP_CLASSES[stage],
            )}
          >
            {t(`workOrders.paymentPlan.status${stage}`)}
          </span>
        )}
        {/* La bitácora de la fila: ahí quedan la facturación, el cobro y cada corrección del
            monto. Sin este acceso, esos eventos se guardaban pero no se podían ver. */}
        {rowEvents.length > 0 && row.installment_id && (
          <button
            type="button"
            onClick={() =>
              setHistoryDialog({ installmentId: row.installment_id!, number: row.installment_number ?? 0 })
            }
            className={cn(ROW_ACTION, "ml-1")}
          >
            <History className="h-3.5 w-3.5" />
            {t("workOrders.paymentPlan.historyCount", { count: rowEvents.length })}
          </button>
        )}
      </>
    );
    return { spent, billed, currencyCell, invoiceDate, paymentDate, statusCell };
  };

  // Cobranzas (o admin) actua sobre la solicitud VIGENTE: devolverla al gerente o facturar con el
  // dialogo de siempre, que arranca con el TC de la solicitud (§6.2). Lo usan el modal propio de la
  // solicitud y el historial cuando la muestra; `done` cierra el que corresponda.
  const billingActionsFor = (req: BillingRequest | null, done: () => void) => {
    if (!req || req.status !== "enviada" || !isStatusEditable) return null;
    const idx = installments.findIndex((i) => i.installment_id === req.installment_id);
    const inst = installments[idx];
    if (!inst || getInstallmentDisplay(inst).stage !== "Pending") return null;
    return (
      <>
        <Button
          variant="outline"
          onClick={() => {
            done();
            setBillingReturn(req);
          }}
          data-testid="billing-request-return"
        >
          {t("workOrders.billingRequest.returnAction")}
        </Button>
        <Button
          variant="submit"
          onClick={() => {
            done();
            startStatusChange(inst, idx, "Invoiced");
          }}
          data-testid="billing-request-invoice"
        >
          {t("workOrders.billingRequest.invoiceAction")}
        </Button>
      </>
    );
  };

  // ── Seguimiento de cuotas (franja por cuota + resumen) ─────────────────────────────
  // Quién mira: el gerente confirma y solicita; Cobranzas factura y cobra; el admin hace
  // las dos partes. Con la OT sin aprobar no hay recorrido que seguir.
  const flowViewer: FlowViewer =
    isAdminViewer || (canManageSchedule && isStatusEditable)
      ? "both"
      : canManageSchedule
        ? "manager"
        : isStatusEditable
          ? "collections"
          : "other";
  const showFlow = woApproved;
  const flowFor = (
    inst: PaymentInstallmentInput,
    display: ReturnType<typeof getInstallmentDisplay>,
    request: BillingRequest | null,
    usesRequest: boolean,
  ) =>
    installmentFlow({
      stage: display.stage,
      calendar: display.calendar,
      isOverdue: display.isOverdue,
      confirmationStatus: inst.confirmation_status,
      usesBillingRequest: usesRequest,
      requestStatus: request?.status ?? null,
    });
  const flowSummary = showFlow
    ? summarizeFlows(
        installments
          .filter((i) => i.installment_id)
          .map((i) =>
            flowFor(
              i,
              getInstallmentDisplay(i),
              latestRequestForInstallment(billingRequests, i.installment_id),
              !i.billing_request_exempt,
            ),
          ),
        flowViewer,
      )
    : null;
  // Solo las cuotas que tienen notas, con el número que muestra la tabla.
  const installmentNoteGroups = installments
    .map((inst, idx) => ({ inst, number: idx + 1, notes: notesForInstallment(notes, inst.installment_id) }))
    .filter((group) => group.inst.installment_id && group.notes.length > 0);
  const allNotesCount = planNotes.length + installmentNoteGroups.reduce((sum, group) => sum + group.notes.length, 0);
  const showAllNotes = allNotesCount > 0 || canWriteNotes;
  // # + 2 fechas + % + monto [+ moneda] [+ 2 TC] + 3 de cobranza + borrar
  const tableColumnCount =
    5 + (currency !== "BOB" && currency !== "USDT" ? 1 : 0) + (currency !== "BOB" ? 2 : 0) + 3 + 1;

  return (
    <>
    <Card>
      <CardHeader className="py-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <CardTitle className="text-base">
            {t("workOrders.paymentPlan.title")}
          </CardTitle>
          {hasAlert && (
            <Alert className={cn("py-2 px-3 w-auto border-warning/50 bg-warning/10 flex items-center gap-2", INLINE_ALERT_ICON, "[&>svg]:text-warning")}>
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <AlertDescription className="text-warning text-sm">
                {t("workOrders.paymentPlan.alertBanner")}
              </AlertDescription>
            </Alert>
          )}
          {/* Cobranzas Fase 2 (Q19): la OT todavía no está aprobada, así que las acciones de
              cobranza están apagadas. Se dice por qué en vez de dejar los controles muertos. */}
          {collectionsApprovalStatus && collectionsApprovalStatus !== "Approved" && (
            <Alert className={cn("py-2 px-3 w-auto border-info/50 bg-info/10 flex items-center gap-2", INLINE_ALERT_ICON, "[&>svg]:text-info")}>
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <AlertDescription className="text-info text-sm">
                {t("workOrders.paymentPlan.collectionsNotApprovedBanner", {
                  status: t(`workOrders.paymentPlan.approvalStatus${collectionsApprovalStatus}`),
                })}
              </AlertDescription>
            </Alert>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Header fields */}
        <div className="flex flex-wrap gap-4">
          {/* Tipo de Cambio (creacion) — only for non-BOB currencies */}
          {currency !== "BOB" && (
            <div className="flex flex-col gap-1 min-w-[150px]">
              <Label>
                {t("workOrders.paymentPlan.exchangeRate")}
                {/* dash_socio (decisiones.md §4.1): campo requerido en cuanto existe
                    al menos una cuota -- espejo visual del NOT NULL/CHECK de
                    wo_payment_plan.exchange_rate. */}
                {installments.length > 0 && (
                  <span className="text-destructive ml-1" aria-hidden>*</span>
                )}
              </Label>
              <div className="flex items-center gap-2">
                <NumericInput
                  decimals={6}
                  locale={numericLocale}
                  min={0}
                  // Decision del operador 2026-10-20: el campo arranca con el TC de hoy a la
                  // vista y editable, no con un 0 y la cotizacion abajo como texto -- un 0 no es
                  // un tipo de cambio valido, y obligaba a copiar a mano un numero que la pagina
                  // ya tenia. Es solo lo que se MUESTRA: el valor no se escribe en el plan hasta
                  // que el usuario toca algo, para que abrir la pestana no deje la pagina
                  // "sin guardar" sin haber hecho nada. En cuanto hay una cuota, el efecto de
                  // autocompletado de mas arriba lo persiste.
                  value={rateInputBlank ? "" : (currentPlan.exchange_rate ?? latestBuyRate ?? 0)}
                  onChange={(val) => {
                    clearRateNote("plan");
                    handleExchangeRateChange(val);
                  }}
                  onBlur={() => setRateInputBlank(false)}
                  disabled={!isEditable || planLocked || !canEditPaymentPlan}
                  className="w-full"
                  data-testid="payment-plan-exchange-rate"
                />
                {/* 1028-214: quien arma el plan puede traer el TC de una fecha anterior. El
                    botón solo aparece cuando el campo se puede editar: a quien no puede
                    usarlo no se le muestra un control apagado. */}
                {isEditable && !planLocked && canEditPaymentPlan && (
                  <RateFromDatePicker
                    value={rateNotes.plan?.requested ?? null}
                    onPick={applyPlanRateFromDate}
                    loading={!!rateLookupPending.plan}
                    className="h-10"
                    testId="payment-plan-exchange-rate-date"
                  />
                )}
              </div>
              {renderRateNote("plan", "text-xs")}
              {latestBuyRate != null && (
                <p className="text-xs text-muted-foreground">
                  {t("workOrders.paymentPlan.currentBuyRateReference", { value: formatRate(latestBuyRate) })}
                </p>
              )}
              {currentPlan.exchange_rate == null && installments.length > 0 && (
                <p className="text-xs text-destructive">
                  {t("workOrders.paymentPlan.exchangeRateRequiredHint")}
                </p>
              )}
            </div>
          )}

          {/* Modo TC (Fijo/Variable) — only for non-BOB currencies */}
          {currency !== "BOB" && (
            <div className="flex flex-col gap-1 min-w-[220px]">
              <Label>{t("workOrders.paymentPlan.exchangeRateMode")}</Label>
              <div role="group" aria-label={t("workOrders.paymentPlan.exchangeRateMode")} className="flex gap-2">
                <Button
                  type="button"
                  variant={currentPlan.exchange_rate_mode === "fijo" ? "default" : "outline"}
                  size="sm"
                  onClick={() => handleModeChange("fijo")}
                  disabled={!isEditable || planLocked || !canEditPaymentPlan}
                  data-testid="payment-plan-exchange-rate-mode-fijo"
                  aria-pressed={currentPlan.exchange_rate_mode === "fijo"}
                >
                  {t("workOrders.paymentPlan.exchangeRateModeFijo")}
                </Button>
                <Button
                  type="button"
                  variant={currentPlan.exchange_rate_mode === "variable" ? "default" : "outline"}
                  size="sm"
                  onClick={() => handleModeChange("variable")}
                  disabled={!isEditable || planLocked || !canEditPaymentPlan}
                  data-testid="payment-plan-exchange-rate-mode-variable"
                  aria-pressed={currentPlan.exchange_rate_mode === "variable"}
                >
                  {t("workOrders.paymentPlan.exchangeRateModeVariable")}
                </Button>
              </div>
            </div>
          )}

          {/* Días de pago (calendario, E-07): el vencimiento = facturación + estos días corridos */}
          <div className="flex flex-col gap-1 min-w-[150px]">
            <Label>{t("workOrders.paymentPlan.paymentDays")}</Label>
            <NumericInput
              value={currentPlan.payment_days}
              onChange={handlePaymentDaysChange}
              disabled={!isEditable || !canEditPaymentPlan}
              decimals={0}
              min={1}
              className="w-full"
            />
          </div>

          {/* Número de Cuotas */}
          <div className="flex flex-col gap-1">
            <Label>{t("workOrders.paymentPlan.numInstallments")}</Label>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-10 w-10 shrink-0"
                onClick={() => handleNumInstallmentsChange(numInstallments - 1)}
                disabled={!isEditable || !canEditPaymentPlan || numInstallments <= 0}
                data-testid="payment-plan-installments-minus"
              >
                <Minus className="h-4 w-4" />
              </Button>
              <span className="w-8 text-center font-semibold text-base tabular-nums">
                {numInstallments}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-10 w-10 shrink-0"
                onClick={() => handleNumInstallmentsChange(numInstallments + 1)}
                disabled={!isEditable || !canEditPaymentPlan || numInstallments >= 24}
                data-testid="payment-plan-installments-plus"
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="ml-auto flex items-end gap-2 self-start pt-6">
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-10 w-10 [&_svg]:size-6"
                onClick={() => setContactsOpen(true)}
                aria-label={t("workOrders.paymentPlan.contactsTitle")}
                title={t("workOrders.paymentPlan.contactsTitle")}
                data-testid="plan-contacts-button"
              >
                <BookUser className="h-6 w-6" />
              </Button>
              {showAllNotes && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className={cn("relative h-10 w-10 [&_svg]:size-6", allNotesCount > 0 && "border-warning/60 text-warning")}
                  onClick={() => setAllNotesOpen(true)}
                  aria-label={t("workOrders.paymentPlan.notesTitle")}
                  title={t("workOrders.paymentPlan.notesTitle")}
                  data-testid="plan-notes-button"
                >
                  <MessageSquare className="h-6 w-6" />
                  {allNotesCount > 0 && (
                    <span
                      className="absolute -right-1.5 -top-1.5 min-w-[1.25rem] rounded-full bg-warning px-1 text-center text-xs font-semibold leading-5 text-warning-foreground"
                      data-testid="plan-notes-count"
                    >
                      {allNotesCount}
                    </span>
                  )}
                </Button>
              )}
          </div>
        </div>

        {flowSummary && installments.some((i) => i.installment_id) && (
          <InstallmentFlowSummary summary={flowSummary} viewer={flowViewer} />
        )}

        {/* Installments table */}
        {installments.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-separate border-spacing-0">
              <thead className="[&_th]:bg-primary/10 [&_th]:text-foreground [&_th]:font-semibold">
                <tr>
                  <th rowSpan={2} className="text-left py-3 px-3 w-10 align-bottom border-b-2 border-b-primary/40">
                    {t("workOrders.paymentPlan.installmentNumber")}
                  </th>
                  <th rowSpan={2} className="text-left py-3 px-3 min-w-[150px] align-bottom border-b-2 border-b-primary/40">
                    {t("workOrders.paymentPlan.agreedInvoiceDate")}
                  </th>
                  <th rowSpan={2} className="text-left py-3 px-3 min-w-[115px] align-bottom border-b-2 border-b-primary/40">
                    {t("workOrders.paymentPlan.agreedPaymentDate")}
                  </th>
                  <th rowSpan={2} className="text-left py-3 px-3 w-28 align-bottom border-b-2 border-b-primary/40">
                    {t("workOrders.paymentPlan.percentage")}
                  </th>
                  <th rowSpan={2} className="text-right py-3 px-3 min-w-[115px] align-bottom border-b-2 border-b-primary/40">
                    {/* Ya no dice "(USD)" fijo: con una cuota en otra moneda, el encabezado
                        estaria mintiendo sobre media columna. La moneda va por fila. */}
                    {t("workOrders.paymentPlan.amount")}
                  </th>
                  {/* Cobranzas Fase 6 (decisión Q29): la cuota puede cobrarse en Bs aunque la
                      OT sea en otra moneda. Solo tiene sentido ofrecerlo cuando hay dos
                      monedas en juego; en una OT en Bs no hay nada que elegir, y una OT en
                      USDT no mezcla. */}
                  {currency !== "BOB" && currency !== "USDT" && (
                    <th rowSpan={2} className="text-left py-3 px-3 w-24 align-bottom border-b-2 border-b-primary/40">
                      {t("workOrders.paymentPlan.expenseRowsCurrency")}
                    </th>
                  )}
                  {currency !== "BOB" && (
                    <th colSpan={2} className="text-center py-2 px-3 border-b border-l border-r border-border/50 text-primary text-xs uppercase tracking-wide">
                      {t("workOrders.paymentPlan.exchangeRate")}
                    </th>
                  )}
                  <th colSpan={3} className="text-center py-2 px-3 border-b border-l border-r border-border/50 text-primary text-xs uppercase tracking-wide">
                    {t("workOrders.paymentPlan.collectionTitle")}
                  </th>
                  <th rowSpan={2} className="w-8 border-b-2 border-b-primary/40" />
                </tr>
                <tr>
                  {currency !== "BOB" && (
                    <>
                      <th className="text-left py-2 px-3 text-xs min-w-[130px] border-b-2 border-b-primary/40 border-l border-border/50">
                        {t("workOrders.paymentPlan.invoiceExchangeRate")}
                      </th>
                      <th className="text-left py-2 px-3 text-xs min-w-[130px] border-b-2 border-b-primary/40 border-r border-border/50">
                        {t("workOrders.paymentPlan.paymentExchangeRate")}
                      </th>
                    </>
                  )}
                  <th className="text-left py-2 px-3 text-xs min-w-[120px] border-b-2 border-b-primary/40 border-l border-border/50">
                    {t("workOrders.paymentPlan.collectionInvoiceDate")}
                  </th>
                  <th className="text-left py-2 px-3 text-xs min-w-[115px] border-b-2 border-b-primary/40 border-border/50">
                    {t("workOrders.paymentPlan.collectionPaymentDate")}
                  </th>
                  <th className="text-left py-2 px-3 text-xs min-w-[135px] border-b-2 border-b-primary/40 border-r border-border/50">
                    {t("workOrders.paymentPlan.status")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {installments.map((inst, idx) => {
                  // MUST FIX review iteracion 6 #5: una cuota bloqueada conserva su
                  // `amount` congelado (ver el efecto de feeWithTax mas arriba) -- pero
                  // este monto de pantalla se recalculaba igual desde el fee ACTUAL,
                  // asi que la conversion a Bs (y la columna de monto) de una cuota ya
                  // facturada podia divergir del monto realmente congelado tras un
                  // cambio de fee tardio.
                  const instAmount = displayedAmount(inst);
                  const invoiceAmountBob = bobEquivalent(inst, instAmount, tableRate(inst, inst.invoice_exchange_rate));
                  const paymentAmountBob = bobEquivalent(inst, instAmount, tableRate(inst, inst.payment_exchange_rate));
                  // isAdminDateEditable es un bypass aparte (admin corrigiendo fuera de
                  // Draft) -- no lo toca la decision 2026-09-10, que solo restringe
                  // QUIEN puede editar el tramo normal (isEditable) del plan.
                  const dateEditable = (isEditable && canEditPaymentPlan) || isAdminDateEditable;
                  // Etapa persistida (lo que decide qué transiciones existen) y condición
                  // de calendario (lo que decide qué insignia se muestra), por separado.
                  const display = getInstallmentDisplay(inst);
                  const stage = display.stage;
                  const availableOptions = STATUS_TRANSITIONS[stage];
                  const rowNotes = notesForInstallment(notes, inst.installment_id);
                  const rowEvents = eventsForInstallment(events, inst.installment_id);
                  // Solicitud de Facturacion. Las cuotas exentas (P9: ya pedidas por Excel) y las
                  // de una OT sin aprobar se confirman como antes, sin solicitud.
                  const billingRequest = latestRequestForInstallment(billingRequests, inst.installment_id);
                  const billingOpen = billingRequest?.status === "enviada";
                  const usesBillingRequest = woApproved && !inst.billing_request_exempt;
                  // D17: sin solicitud enviada Cobranzas no factura (el admin si). El servidor lo
                  // exige igual; aca se apaga la opcion y se dice por que.
                  const invoiceNeedsRequest = usesBillingRequest && !billingOpen && !isAdminViewer;
                  // Cobranzas Fase 9: los ajustes vigentes de esta fila, en SU moneda. Un
                  // descuento va en la moneda de la cuota; una diferencia de cambio va en Bs y
                  // por eso no entra en esta suma.
                  const rowAdjustmentRows = adjustmentsForInstallment(adjustments, inst.installment_id);
                  const rowAdjustments = adjustmentsTotal(
                    adjustments, inst.installment_id, installmentCurrency(inst),
                  );
                  const calendarBadge =
                    display.isOverdue && stage !== "Overdue"
                      ? {
                          label: t("workOrders.paymentPlan.statusOverdue"),
                          title: t("workOrders.paymentPlan.statusOverduePaymentTooltip", { date: fmtDate(currentDueDate(inst)) }),
                          className: "bg-destructive/15 text-destructive",
                        }
                      : display.calendar === "billing_late"
                        ? {
                            label: t("workOrders.paymentPlan.statusBillingLate"),
                            title: t("workOrders.paymentPlan.statusBillingLateTooltip", { date: fmtDate(currentInvoiceDate(inst)) }),
                            className: "bg-warning/15 text-warning",
                          }
                        : null;

                  // Franja de la cuota: etapa, a quién le toca y los botones de gestión, a lo
                  // ancho y debajo de la fila (antes iban apretados bajo la fecha acordada).
                  const flow = flowFor(inst, display, billingRequest, usesBillingRequest);
                  const showActions = canManageSchedule && stage === "Pending" && !!inst.installment_id;
                  const showStrip = !!inst.installment_id && (showFlow || showActions || (stage === "Pending" && !!billingRequest));
                  const mine = showFlow && isViewerTurn(flow.owner, flowViewer);
                  // Fondo alterno por cuota (la fila y su franja juntas), para no confundir de
                  // qué cuota es cada franja.
                  // bg-muted casi no se distingue de la tarjeta en modo oscuro (20% vs 18% de luz): se tine con
                  // el color del texto, que da contraste en los dos temas.
                  const zebra = idx % 2 === 1 ? "bg-foreground/[0.06]" : "bg-transparent";

                  return (
                    <Fragment key={inst.installment_id ?? inst.installment_number}>
                    <tr className={cn("transition-colors", zebra, showStrip && "[&>td]:border-b-0")}>
                      <td className="py-3 px-3 text-muted-foreground font-medium border-b border-border/50">
                        {idx + 1}
                      </td>
                      <td className="py-3 px-3 border-b border-border/50 align-top">
                        <DateField
                          value={inst.agreed_invoice_date ?? ""}
                          onChange={(v) => handleInvoiceDateChange(idx, v)}
                          disabled={!dateEditable}
                          allowClear
                          className="h-8 text-sm"
                        />
                        {/* Cobranzas Fase 3 (issue #352). La fecha de arriba es la ACORDADA y
                            no se toca nunca: es el contrato. Lo que se mueve al reprogramar es
                            la fecha VIGENTE, que se muestra acá debajo. La gestión (confirmar, solicitar,
                            reprogramar) va en la franja de la cuota, debajo de la fila. */}
                        {inst.current_invoice_date && (
                          <div className="mt-1 text-xs text-muted-foreground">
                            <span className="font-medium">{t("workOrders.paymentPlan.currentInvoiceDateLabel")}</span>{" "}
                            <span className="font-mono">{fmtDate(inst.current_invoice_date)}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-muted-foreground font-mono text-xs border-b border-border/50">
                        {fmtDate(inst.agreed_payment_date)}
                      </td>
                      <td className="py-3 px-3 border-b border-border/50">
                        <NumericInput
                          decimals={6}
                          locale={numericLocale}
                          value={inst.percentage}
                          onChange={(val) => handlePercentageChange(idx, val)}
                          disabled={!isEditable || !canEditPaymentPlan}
                          min={0}
                          max={100}
                          className="w-full h-8"
                        />
                      </td>
                      <td className="py-3 px-3 text-right font-mono border-b border-border/50">
                        {isEditable && canEditPaymentPlan && !isLocked(inst) && installmentCurrency(inst) === currency ? (
                          <InstallmentAmountInput
                            value={instAmount}
                            locale={numericLocale}
                            onCommit={(val) => handleAmountChange(idx, val)}
                          />
                        ) : (
                          formatAmount(instAmount, installmentCurrency(inst))
                        )}
                        {inst.currency && inst.currency !== currency && (
                          <span className="ml-1 text-xs text-muted-foreground">{inst.currency}</span>
                        )}
                        {/* Cobranzas Fase 9: el monto de arriba es el CONTRATO. Si hay ajustes
                            vigentes, debajo va lo que queda por cobrar — los dos números, porque
                            la diferencia entre ellos es justamente lo que hay que explicar. */}
                        {rowAdjustments !== 0 && (
                          <div className="text-xs font-normal text-muted-foreground">
                            {t("workOrders.paymentPlan.adjustedToCollect", {
                              amount: formatAmount(sumDecimals([instAmount, rowAdjustments]), installmentCurrency(inst)),
                            })}
                          </div>
                        )}
                        {(canBillExpenses || rowAdjustmentRows.length > 0) && inst.installment_id && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="mt-0.5 h-7 px-2.5 text-xs font-normal"
                            onClick={() => openAdjustments(inst.installment_id!)}
                          >
                            <Percent className="mr-1 h-3 w-3" />
                            {rowAdjustmentRows.length > 0
                              ? t("workOrders.paymentPlan.adjustmentsCount", { count: rowAdjustmentRows.length })
                              : t("workOrders.paymentPlan.adjustmentsAdd")}
                          </Button>
                        )}
                      </td>
                      {currency !== "BOB" && currency !== "USDT" && (
                        <td className="py-3 px-3 border-b border-border/50">
                          {/* Una vez facturada, la moneda queda congelada junto con el monto y
                              el TC: cambiarla despues reescribiria lo que ya se le facturo al
                              cliente. El guard de la base aplica la misma regla. */}
                          {/* Con un ajuste vigente la moneda no se cambia: el descuento vive en
                              la moneda de cuando se cargó y dejaría de restar en silencio. El
                              servidor lo rechaza igual (INSTALLMENT_CURRENCY_HAS_ADJUSTMENTS);
                              acá se avisa antes. */}
                          {!isLocked(inst) && dateEditable &&
                            rowAdjustmentRows.some((a) => a.deleted_at === null) ? (
                            <span
                              className="font-mono text-xs text-muted-foreground"
                              title={t("workOrders.paymentPlan.currencyLockedByAdjustments")}
                            >
                              {installmentCurrency(inst)}
                            </span>
                          ) : !isLocked(inst) && dateEditable ? (
                            <Select
                              value={installmentCurrency(inst)}
                              onValueChange={(v) => handleInstallmentCurrencyChange(idx, v as "BOB" | "USD" | "USDT")}
                            >
                              <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value={currency}>{currency}</SelectItem>
                                <SelectItem value="BOB">BOB</SelectItem>
                              </SelectContent>
                            </Select>
                          ) : (
                            <span className="font-mono text-xs text-muted-foreground">
                              {installmentCurrency(inst)}
                            </span>
                          )}
                        </td>
                      )}
                      {/* Tipo de Cambio group — only for non-BOB currencies */}
                      {currency !== "BOB" && (
                        <>
                          <td className="py-3 px-3 border-b border-l border-border/50 bg-muted/10">
                            {currentPlan.exchange_rate_mode === "fijo" ? (
                              <span className="text-muted-foreground font-mono text-xs" data-testid="installment-invoice-rate-readonly">
                                {inst.invoice_exchange_rate != null ? formatRate(inst.invoice_exchange_rate) : "—"}
                              </span>
                            ) : (
                              <div className="flex items-center gap-1">
                                <NumericInput
                                  decimals={6}
                                  locale={numericLocale}
                                  min={0}
                                  value={inst.invoice_exchange_rate ?? 0}
                                  onChange={(val) => {
                                    clearRateNote(rowRateKey(inst, idx, "invoice"));
                                    handleInvoiceRateChange(idx, val);
                                  }}
                                  onBlur={() => {
                                    // Guardado directo e inmediato (0722-156b Amendment 2026-09-07):
                                    // este campo solo se habilita con la OT ya Aprobada, momento en el
                                    // que WorkOrderForm ya no ofrece un boton "Guardar" de pagina --
                                    // sin esto el valor quedaba atrapado en memoria para siempre.
                                    // MUST FIX review iteracion 2 #13: mismo guard que ya usa la fecha
                                    // de cobro -- no guardar directo si el resto del plan tiene cambios
                                    // sin guardar todavia (evita que el batch-save posterior pise esto).
                                    if (inst.installment_id) {
                                      if (isPaymentPlanDirty) {
                                        toast.error(t("workOrders.paymentPlan.validationSavePlanFirst"));
                                        return;
                                      }
                                      const pending = pendingRateEditsRef.current[inst.installment_id];
                                      const value = pending?.invoice !== undefined ? pending.invoice : inst.invoice_exchange_rate;
                                      // MUST FIX review iteracion 12 #3: pendingRateEditsRef nunca se
                                      // limpiaba -- un blur sin edicion nueva (ej. foco+blur accidental)
                                      // sobre una fila cuyo prop se refresco con un valor mas reciente
                                      // (otra pestana ya guardo uno distinto) volvia a leer el valor
                                      // viejo del ref y lo repersistia, pisando el mas nuevo en
                                      // silencio. Se borra la entrada apenas se lee, para que un blur
                                      // posterior sin edicion caiga al valor fresco de inst.*.
                                      // 1028-214: un valor tecleado ya no sale de una
                                      // cotización; un blur sin edición no toca la fecha.
                                      const typed = pending?.invoice !== undefined;
                                      if (pending) delete pending.invoice;
                                      saveRowRate({
                                        installmentId: inst.installment_id,
                                        field: "invoice_exchange_rate",
                                        value,
                                        ...(typed ? { rateDate: null } : {}),
                                        woId,
                                      });
                                    }
                                  }}
                                  disabled={!isStatusEditable || !isInvoiceRateEditable(inst.status)}
                                  className="w-full h-8"
                                  data-testid="installment-invoice-rate"
                                />
                                {/* 1028-214: solo para quien puede capturar este TC ahora
                                    (admin o Cobranzas, OT aprobada, cuota Pendiente). */}
                                {isStatusEditable && isInvoiceRateEditable(inst.status) && (
                                  <RateFromDatePicker
                                    compact
                                    value={rateNotes[rowRateKey(inst, idx, "invoice")]?.requested ?? null}
                                    onPick={(d) => applyRowRateFromDate(idx, "invoice", d)}
                                    loading={!!rateLookupPending[rowRateKey(inst, idx, "invoice")]}
                                    testId="installment-invoice-rate-date"
                                  />
                                )}
                              </div>
                            )}
                            {renderRateNote(rowRateKey(inst, idx, "invoice"), "text-[10px] mt-0.5")}
                            {renderRateOrigin(inst.invoice_exchange_rate_date, rowRateKey(inst, idx, "invoice"))}
                            {latestBuyRate != null && isInvoiceRateEditable(inst.status) && (
                              <p className="text-[10px] text-muted-foreground mt-0.5">
                                {t("workOrders.paymentPlan.currentBuyRateShort", { value: formatRate(latestBuyRate) })}
                              </p>
                            )}
                            {invoiceAmountBob !== null && (
                              <p
                                className={tableBobClass(inst)}
                                data-testid="installment-invoice-amount-bob"
                              >
                                {t("workOrders.paymentPlan.invoiceAmountBob", {
                                  value: formatAmount(invoiceAmountBob, "BOB"),
                                })}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-3 border-b border-r border-border/50 bg-muted/10">
                            {currentPlan.exchange_rate_mode === "fijo" ? (
                              <span className="text-muted-foreground font-mono text-xs" data-testid="installment-payment-rate-readonly">
                                {inst.payment_exchange_rate != null ? formatRate(inst.payment_exchange_rate) : "—"}
                              </span>
                            ) : (
                              <div className="flex items-center gap-1">
                                <NumericInput
                                  decimals={6}
                                  locale={numericLocale}
                                  min={0}
                                  value={inst.payment_exchange_rate ?? 0}
                                  onChange={(val) => {
                                    clearRateNote(rowRateKey(inst, idx, "payment"));
                                    handlePaymentRateChange(idx, val);
                                  }}
                                  onBlur={() => {
                                    if (inst.installment_id) {
                                      if (isPaymentPlanDirty) {
                                        toast.error(t("workOrders.paymentPlan.validationSavePlanFirst"));
                                        return;
                                      }
                                      const pending = pendingRateEditsRef.current[inst.installment_id];
                                      const value = pending?.payment !== undefined ? pending.payment : inst.payment_exchange_rate;
                                      // MUST FIX review iteracion 12 #3: ver el mismo fix en el onBlur
                                      // del TC de facturacion, arriba.
                                      // 1028-214: un valor tecleado ya no sale de una
                                      // cotización; un blur sin edición no toca la fecha.
                                      const typed = pending?.payment !== undefined;
                                      if (pending) delete pending.payment;
                                      saveRowRate({
                                        installmentId: inst.installment_id,
                                        field: "payment_exchange_rate",
                                        value,
                                        ...(typed ? { rateDate: null } : {}),
                                        woId,
                                      });
                                    }
                                  }}
                                  disabled={!isStatusEditable || !isPaymentRateCaptureEditable(inst.status)}
                                  className="w-full h-8"
                                  data-testid="installment-payment-rate"
                                />
                                {/* 1028-214: lo mismo, con la cuota Facturada o En mora. */}
                                {isStatusEditable && isPaymentRateCaptureEditable(inst.status) && (
                                  <RateFromDatePicker
                                    compact
                                    value={rateNotes[rowRateKey(inst, idx, "payment")]?.requested ?? null}
                                    onPick={(d) => applyRowRateFromDate(idx, "payment", d)}
                                    loading={!!rateLookupPending[rowRateKey(inst, idx, "payment")]}
                                    testId="installment-payment-rate-date"
                                  />
                                )}
                              </div>
                            )}
                            {renderRateNote(rowRateKey(inst, idx, "payment"), "text-[10px] mt-0.5")}
                            {renderRateOrigin(inst.payment_exchange_rate_date, rowRateKey(inst, idx, "payment"))}
                            {latestBuyRate != null && inst.status !== "Completed" && (
                              <p className="text-[10px] text-muted-foreground mt-0.5">
                                {t("workOrders.paymentPlan.currentBuyRateShort", { value: formatRate(latestBuyRate) })}
                              </p>
                            )}
                            {paymentAmountBob !== null && (
                              <p
                                className={tableBobClass(inst)}
                                data-testid="installment-payment-amount-bob"
                              >
                                {t("workOrders.paymentPlan.paymentAmountBob", {
                                  value: formatAmount(paymentAmountBob, "BOB"),
                                })}
                              </p>
                            )}
                          </td>
                        </>
                      )}
                      {/* Cobranza group */}
                      {/* Reportado 2026-09-09 como bug ("sigue editable en Completado") y
                         corregido con !isLocked(inst) -- REVERTIDO el mismo dia tras
                         verificar que esto es intencional, no un descuido: preexistente a
                         0722-156b (commit 0253f93e, "agregar la funcionalidad de
                         actualizacion de la fecha de cobro", 2026-06-29), con su propio
                         dialogo de CORRECCION (no de captura -- ver el Dialog de
                         pendingCollectionDate mas abajo, "admin direct-save") y su propia
                         mutacion dedicada (useUpdateCollectionDate). A diferencia de
                         percentage/amount/installment_number/TC (congelados desde la
                         Iteracion 2), el trigger de la base de datos NUNCA bloquea
                         collection_invoice_date/collection_payment_date por status --
                         confirmado leyendo wo_payment_installments_guard_exchange_rate
                         completo. Es decir, la base de datos permite a proposito corregir
                         esta fecha en cualquier momento (la fecha registrada al marcar
                         "Facturado" es cuando alguien toco el boton, no necesariamente la
                         fecha real de emision de Contabilidad) -- decision confirmada por
                         el operador de mantener este comportamiento tal como estaba. */}
                      <td className="py-3 px-3 border-b border-l border-border/50 bg-muted/10">
                        {isStatusEditable ? (
                          <DateField
                            value={inst.collection_invoice_date ?? ""}
                            onChange={(v) => {
                              if (inst.installment_id && v) {
                                if (isPaymentPlanDirty) {
                                  toast.error(t("workOrders.paymentPlan.validationSavePlanFirst"));
                                  return;
                                }
                                openCollectionDateDialog(inst, v);
                              } else {
                                handleCollectionInvoiceDateChange(idx, v);
                              }
                            }}
                            className="h-8 text-sm"
                          />
                        ) : (
                          <span className="text-muted-foreground font-mono text-xs">
                            {fmtDate(inst.collection_invoice_date)}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-muted-foreground font-mono text-xs border-b border-border/50 bg-muted/10">
                        {renderPaymentDateCell(inst)}
                      </td>
                      <td className="py-3 px-3 border-b border-r border-border/50 bg-muted/10">
                        <div className="flex flex-wrap items-center gap-1.5">
                        {isStatusEditable && availableOptions.length > 0 ? (
                          <Select
                            value={stage}
                            // Review de Codex (1028-214): con una consulta de TC de esta fila en
                            // curso, el diálogo se prellenaría con el TC anterior y facturar o cobrar
                            // lo congelaría, perdiendo el de la fecha recién elegida. Se espera a que
                            // la consulta vuelva.
                            disabled={rowRateLookupBusy(inst, idx)}
                            onValueChange={(val) => pickStatusFromSelect(inst, idx, val as PaymentInstallmentStatus)}
                          >
                            <SelectTrigger className={cn("h-8 text-sm", STATUS_COLORS[stage])}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {/* Current state shown as disabled so SelectValue has text to display */}
                              <SelectItem value={stage} disabled className={cn("opacity-50", STATUS_COLORS[stage])}>
                                {t(`workOrders.paymentPlan.status${stage}`)}
                              </SelectItem>
                              {availableOptions.map((val) => {
                                const needsRequest = val === "Invoiced" && stage === "Pending" && invoiceNeedsRequest;
                                // Facturar sin solicitud: con el permiso se ofrece igual, y el diálogo pide el motivo.
                                const blocked = needsRequest && !canInvoiceWithoutRequest;
                                return (
                                  <SelectItem
                                    key={val}
                                    value={val}
                                    disabled={blocked}
                                    className={STATUS_COLORS[val]}
                                  >
                                    {t(`workOrders.paymentPlan.status${val}`)}
                                    {blocked && ` (${t("workOrders.billingRequest.invoiceNeedsRequestShort")})`}
                                    {needsRequest && !blocked && ` (${t("workOrders.billingRequest.invoiceWithoutRequestShort")})`}
                                  </SelectItem>
                                );
                              })}
                            </SelectContent>
                          </Select>
                        ) : (
                          // Solo lectura: UN chip principal (decisión del operador Q2,
                          // priorizar la claridad). Si hay mora dice "En mora" venga de
                          // donde venga, y el tooltip aclara si fue a mano o por fecha.
                          <span
                            title={
                              display.overdueKind === "manual"
                                ? t("workOrders.paymentPlan.statusOverdueManualTooltip")
                                : display.overdueKind === "payment"
                                  ? t("workOrders.paymentPlan.statusOverduePaymentTooltip", { date: fmtDate(currentDueDate(inst)) })
                                  : undefined
                            }
                            className={cn(
                              "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
                              display.isOverdue ? STATUS_CHIP_CLASSES.Overdue : STATUS_CHIP_CLASSES[stage],
                            )}
                          >
                            {display.isOverdue
                              ? t("workOrders.paymentPlan.statusOverdue")
                              : t(`workOrders.paymentPlan.status${stage}`)}
                          </span>
                        )}
                        {/* La condición de calendario que la etapa no muestra: "facturación
                            atrasada" (todavía sin facturar) o "en mora" junto al selector. */}
                        {calendarBadge && (!display.isOverdue || isStatusEditable) && (
                          <span
                            title={calendarBadge.title}
                            className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", calendarBadge.className)}
                          >
                            {calendarBadge.label}
                          </span>
                        )}
                        {/* Cobranzas Fase 4: contador de notas de la fila. En color de
                            advertencia y no neutro porque el operador pidió que fueran
                            NOTORIAS (Q34): sin acuse de lectura, lo único que empuja a abrirlas
                            es que se vean. */}
                        {(rowNotes.length > 0 || canWriteNotes) && inst.installment_id && (
                          <button
                            type="button"
                            onClick={() => setNotesDialog({ idx })}
                            aria-label={t("workOrders.paymentPlan.notesDialogTitle", { number: idx + 1 })}
                            className={cn(ROW_ACTION, rowNotes.length > 0 && "border-warning/60 text-warning")}
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            {rowNotes.length > 0
                              ? t("workOrders.paymentPlan.notesCount", { count: rowNotes.length })
                              : t("workOrders.paymentPlan.notesShort")}
                          </button>
                        )}
                        {/* La bitácora. Se escribe sola desde la Fase 1 y nadie la puede
                            editar, pero hasta ahora no se veía en ninguna pantalla: el rastro
                            existía sólo en la base. Sin esto, cambiar un hecho ya registrado
                            —desconfirmar, reprogramar, corregir una fecha de cobro— no dejaba
                            nada visible, y es lo que hace que esos cambios sean defendibles. */}
                        {rowEvents.length > 0 && inst.installment_id && (
                          <button
                            type="button"
                            onClick={() => setHistoryDialog({ installmentId: inst.installment_id!, number: idx + 1 })}
                            className={ROW_ACTION}
                          >
                            <History className="h-3.5 w-3.5" />
                            {t("workOrders.paymentPlan.historyCount", { count: rowEvents.length })}
                          </button>
                        )}
                        </div>
                      </td>
                      <td className="py-3 px-1 border-b border-border/50">
                        {isEditable && canEditPaymentPlan && installments.length > 1 && !isLocked(inst) && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            onClick={() => handleDeleteRow(idx)}
                            type="button"
                            data-testid={`installment-delete-${idx}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </td>
                    </tr>
                    {showStrip && (
                      <tr data-testid={`installment-flow-${idx}`}>
                        <td colSpan={tableColumnCount} className={cn("px-3 pb-3 pt-0 border-b border-border/50", zebra)}>
                          <div
                            className={cn(
                              "sticky left-0 flex w-[calc(100vw-4rem)] flex-wrap items-center justify-between gap-x-4 md:static md:w-0 md:min-w-full gap-y-2 rounded-md border px-3 py-2",
                              mine ? "border-primary/40 bg-primary/5" : "border-border/60 bg-muted/10",
                            )}
                          >
                            {showFlow ? (
                              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                                <InstallmentFlowSteps steps={flow.steps} />
                                <span className="text-xs text-muted-foreground" data-testid={`installment-flow-next-${idx}`}>
                                  {flow.owner !== "none" && (
                                    <span className="font-medium text-foreground">
                                      {mine
                                        ? t("workOrders.paymentPlan.flow.ownerYou")
                                        : t(`workOrders.paymentPlan.flow.owner_${flow.owner}`)}
                                      {": "}
                                    </span>
                                  )}
                                  {t(`workOrders.paymentPlan.flow.next_${flow.next}`)}
                                  {flow.next === "fix_request" && billingRequest?.close_reason && (
                                    <span className="text-warning">
                                      {" "}
                                      {t("workOrders.paymentPlan.flow.returnReason", { reason: billingRequest.close_reason })}
                                    </span>
                                  )}
                                </span>
                              </div>
                            ) : (
                              <span />
                            )}
                            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                                  {canManageSchedule && stage === "Pending" && inst.installment_id && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {/* El check sólo aparece cuando la fecha está encima (≤7 días) o
                                          ya pasó: antes de eso preguntarle al cliente no tiene sentido. */}
                                      {(display.calendar === "billing_due_soon" || display.calendar === "billing_late") &&
                                        inst.confirmation_status !== "confirmada" && (
                                          <>
                                            <span className="text-xs text-muted-foreground">
                                              {t("workOrders.paymentPlan.confirmCheckLabel")}
                                            </span>
                                            {usesBillingRequest ? (
                                              <Button
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                className="h-7 px-2.5 text-xs"
                                                onClick={() => startConfirm(idx, "billing")}
                                                data-testid={`billing-request-confirm-${idx}`}
                                              >
                                                <Send className="h-3 w-3 mr-1" />
                                                {t("workOrders.billingRequest.confirmAndRequest")}
                                              </Button>
                                            ) : (
                                              <Button
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                className="h-7 px-2.5 text-xs"
                                                onClick={() => startConfirm(idx, "confirm")}
                                                data-testid={`installment-confirm-${idx}`}
                                              >
                                                <Check className="h-3 w-3 mr-1" />
                                                {t("workOrders.paymentPlan.confirmYes")}
                                              </Button>
                                            )}
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="outline"
                                              className="h-7 px-2.5 text-xs"
                                              onClick={() => openScheduleDialog(idx, "notConfirmed")}
                                            >
                                              <X className="h-3 w-3 mr-1" />
                                              {t("workOrders.paymentPlan.confirmNo")}
                                            </Button>
                                          </>
                                        )}
                                      {inst.confirmation_status === "confirmada" && (
                                        <>
                                          <span
                                            title={t("workOrders.paymentPlan.confirmedTooltip", {
                                              date: fmtDate(inst.confirmed_for_date ?? null),
                                              by: "",
                                            })}
                                            className="inline-flex items-center rounded-full bg-success/15 px-2 py-0.5 text-xs font-medium text-success"
                                          >
                                            <Check className="h-3 w-3 mr-1" />
                                            {t("workOrders.paymentPlan.confirmationConfirmed")}
                                          </span>
                                          {/* Una confirmación se puede dar vuelta: el cliente confirma y
                                              después llama para decir que no, y hasta acá eso no tenía
                                              salida por pantalla. Sirve también para el clic errado. No
                                              hay un "deshacer" a secas a propósito: cambiar un hecho ya
                                              registrado exige motivo y fecha nueva, que es justo lo que
                                              pide este camino. */}
                                          {usesBillingRequest && !billingOpen && (
                                            // Confirmada sin solicitud vigente: la primera (confirmada antes de
                                            // la OT aprobada), o reenviar tras una devolucion o un retiro.
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="outline"
                                              className="h-7 px-2.5 text-xs"
                                              onClick={() => startConfirm(idx, "billing")}
                                              data-testid={`billing-request-send-${idx}`}
                                            >
                                              <Send className="h-3 w-3 mr-1" />
                                              {billingRequest?.status === "devuelta"
                                                ? t("workOrders.billingRequest.fixAndResend")
                                                : billingRequest?.status === "retirada"
                                                  ? t("workOrders.billingRequest.resend")
                                                  : t("workOrders.billingRequest.request")}
                                            </Button>
                                          )}
                                          {billingOpen && billingRequest && (
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="outline"
                                              className="h-7 px-2.5 text-xs"
                                              onClick={() => openBillingWithdraw(billingRequest)}
                                              data-testid={`billing-request-withdraw-${idx}`}
                                            >
                                              <Undo2 className="h-3 w-3 mr-1" />
                                              {t("workOrders.billingRequest.withdrawAction")}
                                            </Button>
                                          )}
                                          {billingOpen ? (
                                            <span tabIndex={0} title={t("workOrders.billingRequest.lockedTooltip")}>
                                              <Button
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                className="h-7 px-2.5 text-xs pointer-events-none"
                                                disabled
                                              >
                                                <X className="h-3 w-3 mr-1" />
                                                {t("workOrders.paymentPlan.confirmNo")}
                                              </Button>
                                            </span>
                                          ) : (
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="outline"
                                              className="h-7 px-2.5 text-xs"
                                              onClick={() => openScheduleDialog(idx, "notConfirmed")}
                                            >
                                              <X className="h-3 w-3 mr-1" />
                                              {t("workOrders.paymentPlan.confirmNo")}
                                            </Button>
                                          )}
                                        </>
                                      )}
                                      {inst.confirmation_status === "no_confirmada" && (
                                        // Dice "la fecha ANTERIOR" a propósito: este estado sólo existe
                                        // justo después de una reprogramación, así que el chip habla de
                                        // la fecha rechazada mientras los botones de al lado preguntan
                                        // por la nueva. Sin esa palabra, las dos cosas se leían como si
                                        // hablaran de la misma fecha. Cuál era queda en el historial:
                                        // el RPC borra `confirmed_for_date` al rechazar.
                                        <span
                                          title={t("workOrders.paymentPlan.confirmationNotConfirmedTooltip")}
                                          className="inline-flex items-center rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning"
                                        >
                                          {t("workOrders.paymentPlan.confirmationNotConfirmed")}
                                        </span>
                                      )}
                                      {billingOpen ? (
                                        // D12: con la solicitud en manos de Cobranzas la fecha no se mueve.
                                        // Un boton apagado no dispara el tooltip: lo lleva el span.
                                        <span
                                          tabIndex={0}
                                          title={t("workOrders.billingRequest.lockedTooltip")}
                                          data-testid={`billing-request-reschedule-locked-${idx}`}
                                        >
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            className="h-7 px-2.5 text-xs pointer-events-none"
                                            disabled
                                          >
                                            <CalendarClock className="h-3 w-3 mr-1" />
                                            {t("workOrders.paymentPlan.rescheduleAction")}
                                          </Button>
                                        </span>
                                      ) : (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          className="h-7 px-2.5 text-xs"
                                          onClick={() => openScheduleDialog(idx, "reschedule")}
                                        >
                                          <CalendarClock className="h-3 w-3 mr-1" />
                                          {t("workOrders.paymentPlan.rescheduleAction")}
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                  {/* Estado de la solicitud: lo ve todo el que mira el plan (Cobranzas sabe
                                      que le toca; el socio, de quien es el atraso). Abre la foto enviada. */}
                                  {stage === "Pending" && billingRequest && billingRequest.status !== "facturada" && (
                                    <div>
                                      <button
                                        type="button"
                                        onClick={() => setBillingView(billingRequest)}
                                        title={
                                          billingRequest.status === "devuelta"
                                            ? t("workOrders.billingRequest.returnedReason", {
                                                by: staffName(billingRequest.closer) || t("workOrders.paymentPlan.historyUnknownActor"),
                                                reason: billingRequest.close_reason ?? "",
                                              })
                                            : t("workOrders.billingRequest.viewAction")
                                        }
                                        data-testid={`billing-request-chip-${idx}`}
                                        className={cn(
                                          ROW_ACTION,
                                          billingRequest.status === "enviada" && "border-info/60 text-info",
                                          billingRequest.status === "devuelta" && "border-warning/60 text-warning",
                                          billingRequest.status === "retirada" && "text-muted-foreground",
                                        )}
                                      >
                                        <FileText className="h-3.5 w-3.5" />
                                        {t(`workOrders.billingRequest.chip_${billingRequest.status}`)}
                                      </button>
                                    </div>
                                  )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-semibold [&>td]:border-t-2 [&>td]:border-primary/40 [&>td]:bg-primary/10">
                  <td className="py-3 px-3 text-foreground uppercase text-xs tracking-wide" colSpan={3}>
                    {t("workOrders.paymentPlan.total")}
                  </td>
                  <td className="py-3 px-3">
                    <span className={cn(!percentageValid && "text-destructive font-bold")}>
                      {percentageSumDisplay}%
                    </span>
                    {!percentageValid && (
                      <p className="text-xs text-destructive mt-0.5">
                        {t("workOrders.paymentPlan.validationPercentageSum")}
                      </p>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono">
                    {/* Cobranzas Fase 6: con cuotas en monedas distintas (decisión Q29), un
                        total único no significaría nada — se muestra un subtotal POR MONEDA.
                        Con todas las cuotas en la moneda de la OT, que es el caso normal, hay
                        un solo subtotal y se ve igual que antes. */}
                    {Object.keys(totalsByCurrency).length > 1 ? (
                      <div className="space-y-0.5" data-testid="totals-by-currency">
                        {Object.entries(totalsByCurrency).map(([cur, amount]) => (
                          <div key={cur}>
                            {formatAmount(amount, cur)}{" "}
                            <span className="text-xs text-muted-foreground">{cur}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      formatAmount(totalAmount)
                    )}
                  </td>
                  <td colSpan={currency !== "BOB" && currency !== "USDT" ? 7 : currency !== "BOB" ? 6 : 4} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* ── Cobranzas Fase 7: los gastos ejecutados que se le cobran al cliente ──────────
            Van en su propio bloque, no entre las cuotas, porque no son parte del mismo trato:
            las cuotas reparten el honorario pactado antes de empezar, y esto es lo que se
            gastó haciendo el trabajo. Mezclarlos haría que el total de la tabla dejara de
            cuadrar con el 100% del honorario. */}
        {(canBillExpenses || expenseRows.length > 0) && (
          <div className="mt-6 rounded-lg border border-border/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold">
                  {t("workOrders.paymentPlan.expenseRowsTitle")}
                </h4>
                <p className="text-xs text-muted-foreground">
                  {t("workOrders.paymentPlan.expenseRowsHelp")}
                </p>
              </div>
              {canBillExpenses && (
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  disabled={pendingBillable <= 0 || createExpenseRow.isPending}
                  onClick={() => createExpenseRow.mutate({ woId, paymentDays: currentPlan.payment_days })}
                >
                  <Plus className="h-4 w-4 mr-1" />
                  {pendingBillable > 0
                    ? t("workOrders.paymentPlan.expenseRowsBill", {
                        amount: formatAmount(pendingBillable, "BOB"),
                      })
                    : t("workOrders.paymentPlan.expenseRowsNothingToBill")}
                </Button>
              )}
            </div>

            {expenseRows.length === 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">
                {t("workOrders.paymentPlan.expenseRowsEmpty")}
              </p>
            ) : (
              isMobile ? (
                <div className="mt-3 space-y-2">
                  {expenseRows.map((row) => {
                    const p = expenseRowParts(row);
                    return (
                      <div key={row.installment_id} className="space-y-2 rounded-md border p-3 text-sm">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">{p.billed}</div>
                          <div className="shrink-0">{p.currencyCell}</div>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {t("workOrders.paymentPlan.expenseRowsSpent")} (BOB): {p.spent}
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <div className="text-muted-foreground">{t("workOrders.paymentPlan.collectionInvoiceDate")}</div>
                            {p.invoiceDate}
                          </div>
                          <div>
                            <div className="text-muted-foreground">{t("workOrders.paymentPlan.collectionPaymentDate")}</div>
                            {p.paymentDate}
                          </div>
                        </div>
                        <div>{p.statusCell}</div>
                      </div>
                    );
                  })}
                </div>
              ) : (
  <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                        {/* Montos a la derecha (AGENTS.md regla 4). Lo gastado siempre está en Bs: la
                            moneda va en el encabezado. El monto a facturar puede ir en otra
                            moneda, que tiene su propia columna al lado. */}
                        <th className="py-2 px-3 text-right">{t("workOrders.paymentPlan.expenseRowsSpent")} (BOB)</th>
                        <th className="py-2 px-3 text-right">{t("workOrders.paymentPlan.expenseRowsBilledAmount")}</th>
                        <th className="py-2 px-3 text-left">{t("workOrders.paymentPlan.expenseRowsCurrency")}</th>
                        <th className="py-2 px-3 text-left">{t("workOrders.paymentPlan.collectionInvoiceDate")}</th>
                        <th className="py-2 px-3 text-left">{t("workOrders.paymentPlan.collectionPaymentDate")}</th>
                        <th className="py-2 px-3 text-left">{t("workOrders.paymentPlan.status")}</th>
                      </tr>
                    </thead>
                    <tbody>
                    {expenseRows.map((row) => {
                      const p = expenseRowParts(row);
                      return (
                        <tr key={row.installment_id} className="hover:bg-muted/20 transition-colors">
                          <td className="py-2 px-3 text-right font-mono text-xs text-muted-foreground border-b border-border/50">{p.spent}</td>
                          <td className="py-2 px-3 text-right border-b border-border/50">{p.billed}</td>
                          <td className="py-2 px-3 border-b border-border/50">{p.currencyCell}</td>
                          <td className="py-2 px-3 font-mono text-xs text-muted-foreground border-b border-border/50">{p.invoiceDate}</td>
                          <td className="py-2 px-3 font-mono text-xs text-muted-foreground border-b border-border/50">{p.paymentDate}</td>
                          <td className="py-2 px-3 border-b border-border/50">{p.statusCell}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )
            )}
          </div>
        )}
      </CardContent>
    </Card>

    {/* Confirmation dialog for status changes that record a date */}
    {/* Cobranzas Fase 4: al facturar o al cobrar es cuando las notas pesan (decisión Q6), así
        que el diálogo las muestra. No se marcan como leídas (Q34): se muestran y ya. */}
    <Dialog open={!!pendingChange} onOpenChange={(open) => { if (!open) setPendingChange(null); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {pendingChange?.newStatus === "Invoiced" &&
              (pendingChange.withoutRequest
                ? t("workOrders.billingRequest.withoutRequestTitle")
                : t("workOrders.paymentPlan.confirmInvoicedTitle"))}
            {pendingChange?.newStatus === "Completed" && t("workOrders.paymentPlan.confirmCompletedTitle")}
            {pendingChange?.newStatus === "Overdue" && t("workOrders.paymentPlan.confirmOverdueTitle")}
          </DialogTitle>
          <DialogDescription className="pt-2 space-y-2">
            <span className="block">
              {pendingChange?.newStatus === "Invoiced" &&
                (pendingChange.row.status === "Overdue"
                  ? t("workOrders.paymentPlan.confirmRestoreInvoicedDesc")
                  : t("workOrders.paymentPlan.confirmInvoicedDesc", { date: fmtDate(transitionDate) }))}
              {pendingChange?.newStatus === "Completed" && t("workOrders.paymentPlan.confirmCompletedDesc", { date: fmtDate(transitionDate) })}
              {pendingChange?.newStatus === "Overdue" && t("workOrders.paymentPlan.confirmOverdueDesc")}
            </span>
            {pendingChange?.newStatus !== "Overdue" && (
              <span className="block text-destructive/80 text-xs font-medium">
                {t("workOrders.paymentPlan.confirmIrreversible")}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        {/* Pedido de Cobranzas (2026-12-29): qué cuota y cuánto se factura o se cobra, sin tener que
            volver a la tabla. Con ajustes vigentes, también lo que queda; en otra moneda, su
            equivalente en Bs con el TC del diálogo (se actualiza al cambiarlo). */}
        {pendingChange && (() => {
          const row = pendingChange.row;
          const cur = installmentCurrency(row);
          const position = installments.findIndex((r) => r.installment_id === row.installment_id) + 1;
          const amount = displayedAmount(row);
          const adj = adjustmentsTotal(adjustments, row.installment_id, cur);
          const net = sumDecimals([amount, adj]);
          const amountBob =
            pendingChange.newStatus === "Invoiced" || pendingChange.newStatus === "Completed"
              ? bobEquivalent(row, net, invoiceRate)
              : null;
          return (
            <dl
              className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-border/60 bg-muted/10 p-3 text-sm"
              data-testid="status-change-summary"
            >
              <dt className="text-muted-foreground">{t("workOrders.paymentPlan.dialogInstallment")}</dt>
              <dd>
                {position > 0
                  ? t("workOrders.paymentPlan.dialogInstallmentOf", { n: position, m: installments.length })
                  : "-"}
              </dd>
              <dt className="text-muted-foreground">{t("workOrders.paymentPlan.dialogAmount")}</dt>
              <dd className="tabular-nums font-medium" data-testid="status-change-amount">
                {cur} {formatAmount(amount, cur)}
              </dd>
              {adj !== 0 && (
                <>
                  <dt className="text-muted-foreground">{t("workOrders.paymentPlan.dialogAmountAdjusted")}</dt>
                  <dd className="tabular-nums font-medium" data-testid="status-change-amount-adjusted">
                    {cur} {formatAmount(net, cur)}
                  </dd>
                </>
              )}
              {amountBob !== null && (
                <>
                  <dt className="font-medium">
                    {pendingChange.newStatus === "Invoiced"
                      ? t("workOrders.paymentPlan.dialogAmountBobInvoice")
                      : t("workOrders.paymentPlan.dialogAmountBobPayment")}
                  </dt>
                  <dd className="tabular-nums text-base font-semibold" data-testid="status-change-amount-bob">
                    BOB {formatAmount(amountBob, "BOB")}
                  </dd>
                </>
              )}
            </dl>
          );
        })()}
        {/* Facturar sin solicitud del gerente: aviso, datos de la cuota y motivo obligatorio. */}
        {pendingChange?.withoutRequest && (() => {
          return (
            <div className="space-y-3 rounded-md border border-warning/50 bg-warning/10 p-3" data-testid="without-request-block">
              <div className="flex items-start gap-1.5 text-sm text-warning">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{t("workOrders.billingRequest.withoutRequestWarning")}</span>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">{t("workOrders.billingRequest.withoutRequestClient")}</dt>
                <dd>{billingContext?.clientName || "-"}</dd>
                <dt className="text-muted-foreground">{t("workOrders.billingRequest.withoutRequestEngagement")}</dt>
                <dd>{billingContext?.engagementCode || "-"}</dd>
              </dl>
              <div className="space-y-1">
                <Label htmlFor="without-request-reason" className="text-xs">
                  {t("workOrders.billingRequest.withoutRequestReason")} *
                </Label>
                <Textarea
                  id="without-request-reason"
                  data-testid="without-request-reason"
                  value={withoutRequestReason}
                  maxLength={1000}
                  rows={3}
                  placeholder={t("workOrders.billingRequest.withoutRequestReasonPlaceholder")}
                  onChange={(e) => setWithoutRequestReason(e.target.value)}
                />
              </div>
            </div>
          );
        })()}
        {/* Las notas de la cuota, acá y no en un enlace: es el momento en que pesan. */}
        {pendingChange && notesForInstallment(notes, pendingChange.row.installment_id).length > 0 && (
          <div className="rounded-md border border-warning/50 bg-warning/10 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-sm font-medium text-warning">
              <AlertTriangle className="h-4 w-4" />
              {t("workOrders.paymentPlan.notesOnInvoiceWarning")}
            </div>
            <InstallmentNotesThread
              woId={woId}
              installmentId={pendingChange.row.installment_id ?? null}
              notes={notesForInstallment(notes, pendingChange.row.installment_id)}
              currentStaffId={currentStaffId}
              canWrite={false}
              isAdmin={isAdminViewer}
              onDirtyChange={notesSlotCallback("invoice")}
            />
          </div>
        )}
        {/* conta/fecha_pasada: la fecha real de facturación o de pago. Hoy (La Paz) preseleccionado,
            sin fechas futuras; al cobrar, tampoco anteriores a la factura. También aparece en
            cuotas en Bs (no depende de que haya TC). En modo variable, elegir otra fecha trae el
            TC de ese día salvo que ya esté protegido (tecleado, elegido en su calendario,
            capturado en la cuota o modo fijo). */}
        {transitionDateVisible && pendingChange && (
          <div className="space-y-2 rounded-md border border-border/60 bg-muted/10 p-3">
            <Label className="text-xs">
              {pendingChange.newStatus === "Invoiced"
                ? t("workOrders.paymentPlan.transitionInvoiceDateLabel")
                : t("workOrders.paymentPlan.transitionPaymentDateLabel")}
            </Label>
            <div>
              <RateFromDatePicker
                value={transitionDate || null}
                loading={!!rateLookupPending.dialog}
                testId="transition-date"
                minDate={transitionMinDate}
                maxDate={today}
                ariaLabel={
                  pendingChange.newStatus === "Invoiced"
                    ? t("workOrders.paymentPlan.transitionInvoiceDateLabel")
                    : t("workOrders.paymentPlan.transitionPaymentDateLabel")
                }
                onPick={async (d) => {
                  setTransitionDate(d);
                  await suggestRateForDate(pendingChange.row, d, dialogRatePinned);
                }}
              />
            </div>
          </div>
        )}
        {/* Cobranzas Fase 6 (decisión Q49): el TC con el que se factura. Se autocompleta según
            el modo del plan y se puede corregir — a mano, o eligiendo una fecha y trayendo el
            TC de ese día. Sólo aparece cuando hay conversión que hacer.
            2026-10-21: el mismo bloque sale al COBRAR. Antes el TC de pago era una columna
            suelta que había que acordarse de editar ANTES de cambiar el estado, y si se
            olvidaba quedaba congelado — isPaymentRateCaptureEditable sólo lo deja tocar
            mientras la cuota sigue Facturada o En mora—, con la diferencia de cambio de la
            Fase 9 calculada sobre un número viejo. Misma decisión, mismo gesto. */}
        {(pendingChange?.newStatus === "Invoiced" || pendingChange?.newStatus === "Completed") &&
          installmentCurrency(pendingChange.row) !== "BOB" && (
            <div className="space-y-2 rounded-md border border-border/60 bg-muted/10 p-3">
              <Label className="text-xs">
                {pendingChange.newStatus === "Invoiced"
                  ? t("workOrders.paymentPlan.invoiceExchangeRate")
                  : t("workOrders.paymentPlan.paymentExchangeRate")}
              </Label>
              <div className="flex flex-wrap items-end gap-2">
                <NumericInput
                  locale={numericLocale}
                  value={invoiceRate ?? 0}
                  onChange={(v) => {
                    setInvoiceRate(v);
                    // Tecleado a mano: deja de venir de una fecha.
                    setInvoiceRateDate("");
                    setInvoiceRateOriginDate(null);
                    clearRateNote("dialog");
                    // conta/fecha_pasada: lo tecleado no se pisa al cambiar la fecha de la transición.
                    setDialogRatePinned(true);
                  }}
                  decimals={6}
                  min={0}
                  className="h-8 w-32"
                  data-testid="invoice-rate-input"
                />
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    {t("workOrders.paymentPlan.invoiceRateFromDate")}
                  </span>
                  {/* 1028-214: el mismo calendario que el encabezado del plan y las celdas. */}
                  <RateFromDatePicker
                    value={invoiceRateDate || null}
                    loading={!!rateLookupPending.dialog}
                    testId="invoice-rate-date"
                    onPick={async (d) => {
                      setInvoiceRateDate(d);
                      // conta/fecha_pasada: un TC elegido en su propio calendario tampoco se pisa.
                      setDialogRatePinned(true);
                      const result = await lookupRate("dialog", d);
                      if (result.status === "stale") return;
                      // Sin cotización para esa fecha ni ninguna anterior: se deja lo que haya
                      // y la persona lo carga a mano, en vez de pisarlo con un cero.
                      if (result.status === "none") {
                        toast.error(t("workOrders.paymentPlan.invoiceRateNotFound"));
                        return;
                      }
                      setInvoiceRate(result.rate);
                      setInvoiceRateOriginDate(result.sourceDate);
                      setRateNote("dialog", d, result.sourceDate);
                    }}
                  />
                </div>
              </div>
              {renderRateNote("dialog", "text-xs")}
              {/* 1028-214: de qué cotización sale el TC que se va a guardar. */}
              {invoiceRate != null && invoiceRate > 0 && (
                <p className="text-xs text-muted-foreground" data-testid="invoice-rate-origin">
                  {invoiceRateOriginDate
                    ? t("workOrders.paymentPlan.rateOriginDate", { date: fmtDate(invoiceRateOriginDate) })
                    : t("workOrders.paymentPlan.rateOriginManual")}
                </p>
              )}
            </div>
          )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setPendingChange(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant={pendingChange?.newStatus === "Overdue" ? "destructive" : "default"}
            // Review de Codex: no confirmar con el TC anterior mientras se trae el de la fecha.
            // conta/fecha_pasada: tampoco con una fecha vacía, futura o anterior a la factura.
            disabled={
              !!rateLookupPending.dialog ||
              transitionDateInvalid ||
              (!!pendingChange?.withoutRequest && !withoutRequestReason.trim())
            }
            data-testid="confirm-status-change"
            onClick={() => {
              if (pendingChange) {
                handleStatusChange(pendingChange.row, pendingChange.newStatus, {
                  invoiceRate,
                  rateOriginDate: invoiceRateOriginDate,
                  transitionDate: transitionDateVisible ? transitionDate : undefined,
                  withoutRequestReason: pendingChange.withoutRequest ? withoutRequestReason.trim() : undefined,
                });
                setPendingChange(null);
              }
            }}
          >
            {pendingChange?.newStatus === "Invoiced" && t("workOrders.paymentPlan.confirmInvoicedAction")}
            {pendingChange?.newStatus === "Completed" && t("workOrders.paymentPlan.confirmCompletedAction")}
            {pendingChange?.newStatus === "Overdue" && t("workOrders.paymentPlan.confirmOverdueAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Collection invoice date correction dialog (admin direct-save) */}
    <Dialog open={!!pendingCollectionDate} onOpenChange={(open) => { if (!open) closeCollectionDateDialog(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("workOrders.paymentPlan.confirmCollectionDateTitle")}</DialogTitle>
          <DialogDescription>
            {t("workOrders.paymentPlan.confirmCollectionDateDesc", { date: fmtDate(pendingCollectionDate?.newDate ?? null) })}
          </DialogDescription>
        </DialogHeader>
        {/* 1028-214: si la fecha nueva tiene otra cotización que la del TC ya congelado. */}
        {collectionDateRateWarning && (
          <div
            className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm text-warning"
            data-testid="collection-date-rate-warning"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {t("workOrders.paymentPlan.collectionDateRateMismatch", {
                rate: formatRate(collectionDateRateWarning.rate),
                rateDate: fmtDate(collectionDateRateWarning.rateDate),
                newDate: fmtDate(collectionDateRateWarning.newDate),
                newRate: formatRate(collectionDateRateWarning.newRate),
                newRateDate: fmtDate(collectionDateRateWarning.newRateDate),
              })}
            </span>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={closeCollectionDateDialog}>
            {t("common.cancel")}
          </Button>
          <Button
            // Review de Codex: esperar la comparación de cotizaciones; si no, se podía confirmar
            // antes de que apareciera el aviso, y cerrar el diálogo lo descartaba para siempre.
            disabled={!!rateLookupPending.collectionDate}
            data-testid="confirm-collection-date"
            onClick={async () => {
              if (pendingCollectionDate) {
                await updateCollectionDate.mutateAsync({
                  installmentId: pendingCollectionDate.installmentId,
                  collectionInvoiceDate: pendingCollectionDate.newDate,
                  paymentDays: currentPlan.payment_days,
                  woId,
                });
                closeCollectionDateDialog();
              }
            }}
          >
            {t("workOrders.paymentPlan.confirmCollectionDateAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Cobranzas Fase 3 (issue #352): reprogramar, y el caso "el cliente no confirma", que es
        el mismo formulario más el registro de que dijo que no. Un solo diálogo porque el
        operador pidió que fuera un solo paso (Q11): nota y fecha nueva juntas. */}
    <Dialog open={!!scheduleDialog} onOpenChange={(open) => { if (!open) setScheduleDialog(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {scheduleDialog?.mode === "notConfirmed"
              ? t("workOrders.paymentPlan.notConfirmedTitle")
              : t("workOrders.paymentPlan.rescheduleTitle")}
          </DialogTitle>
          <DialogDescription>
            {scheduleDialog?.mode === "notConfirmed"
              ? t("workOrders.paymentPlan.notConfirmedDesc")
              : t("workOrders.paymentPlan.rescheduleDesc", {
                  agreed: fmtDate(
                    scheduleDialog ? installments[scheduleDialog.idx]?.agreed_invoice_date ?? null : null,
                  ),
                })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="reschedule-date">{t("workOrders.paymentPlan.rescheduleNewDate")}</Label>
            {/* 2026-12-22: de hoy en adelante (el SIAT no emite facturas con fecha anterior). El admin
                queda libre para corregir datos. El servidor lo exige igual. */}
            <DateField
              id="reschedule-date"
              testId="reschedule-date"
              value={scheduleDate}
              onChange={setScheduleDate}
              minDate={isAdminViewer ? undefined : today}
            />
            {!isAdminViewer && (
              <p className="text-xs text-muted-foreground">{t("workOrders.paymentPlan.rescheduleMinHint")}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reschedule-reason">{t("workOrders.paymentPlan.rescheduleReason")}</Label>
            <Textarea
              id="reschedule-reason"
              value={scheduleReason}
              onChange={(e) => setScheduleReason(e.target.value)}
              placeholder={t("workOrders.paymentPlan.rescheduleReasonPlaceholder")}
              rows={3}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="cancel" onClick={() => setScheduleDialog(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            /* Motivo y fecha son obligatorios: sin ellos la cuota quedaría marcada como
               problemática sin decir qué pasa ni para cuándo, que es justo el vacío que
               describe el issue. El servidor los exige igual. */
            disabled={
              !scheduleDate || !scheduleReason.trim() || (!isAdminViewer && scheduleDate < today)
            }
            onClick={handleScheduleSubmit}
          >
            {t("workOrders.paymentPlan.rescheduleAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* 2026-12-22 (reporte de Cobranzas): confirmar una cuota con la fecha de facturacion vencida pide
        la fecha real, de hoy en adelante. Despues sigue a la solicitud o a la confirmacion simple. */}
    <Dialog open={!!pastDateDialog} onOpenChange={(open) => { if (!open) setPastDateDialog(null); }}>
      <DialogContent className="max-w-md" data-testid="past-date-dialog">
        <DialogHeader className="pr-6">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-warning/15 text-warning">
              <CalendarClock className="h-5 w-5" />
            </span>
            <div className="space-y-1 text-left">
              <DialogTitle>{t("workOrders.paymentPlan.pastDateTitle")}</DialogTitle>
              <DialogDescription>
                {t("workOrders.paymentPlan.pastDateDesc", {
                  number: (pastDateDialog?.idx ?? 0) + 1,
                  date: fmtDate(
                    pastDateDialog && installments[pastDateDialog.idx]
                      ? currentInvoiceDate(installments[pastDateDialog.idx])
                      : null,
                  ),
                })}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Antes y despues: la fecha vencida, tachada, y la nueva que elige el gerente. */}
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[auto_auto_minmax(0,1fr)]">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {t("workOrders.paymentPlan.pastDateExpired")}
            </span>
            <div
              className="flex h-10 items-center rounded-md border border-dashed border-warning/50 bg-warning/5 px-3 text-sm text-muted-foreground line-through"
              data-testid="past-date-expired"
            >
              {fmtDate(
                pastDateDialog && installments[pastDateDialog.idx]
                  ? currentInvoiceDate(installments[pastDateDialog.idx])
                  : null,
              )}
            </div>
          </div>
          <ArrowRight className="mb-3 hidden h-4 w-4 text-muted-foreground sm:block" aria-hidden />
          <div className="space-y-1.5">
            <Label htmlFor="past-date-value" className="text-xs">
              {t("workOrders.paymentPlan.pastDateLabel")}
            </Label>
            <DateField
              id="past-date-value"
              testId="past-date-value"
              value={pastDateValue}
              onChange={setPastDateValue}
              minDate={today}
            />
          </div>
        </div>

        <div className="flex items-start gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{t("workOrders.paymentPlan.pastDateNote")}</span>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="cancel" onClick={() => setPastDateDialog(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="submit"
            disabled={!pastDateValue || pastDateValue < today}
            onClick={handlePastDateContinue}
            data-testid="past-date-continue"
          >
            {t("workOrders.paymentPlan.pastDateContinue")}
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Cobranzas Fase 5 (Q57): a quién se le cobra, sin salir del plan a la ficha del cliente. */}
    <Dialog open={contactsOpen} onOpenChange={setContactsOpen}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("workOrders.paymentPlan.contactsTitle")}</DialogTitle>
        </DialogHeader>
        {!clientContacts?.length && (
          <p className="text-sm text-muted-foreground">{t("workOrders.paymentPlan.contactsEmpty")}</p>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="plan-contacts">
          {(clientContacts ?? []).map((c) => (
            <div key={c.contact_id} className="rounded-md border border-border/60 bg-muted/10 p-2.5 text-sm break-words">
              <div className="text-xs text-muted-foreground">
                {c.contact_type === "cobranza"
                  ? t("workOrders.paymentPlan.contactCobranza")
                  : t("workOrders.paymentPlan.contactGeneral")}
              </div>
              <div className="font-medium">{c.full_name}</div>
              {c.email && <div className="font-mono text-xs">{c.email}</div>}
              {c.phone && <div className="font-mono text-xs">{c.phone}</div>}
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="cancel" onClick={() => setContactsOpen(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Todas las notas de la OT: primero las del plan (las únicas que se escriben desde acá,
        Q33) y debajo las de cada cuota que tenga alguna. */}
    <Dialog open={allNotesOpen} onOpenChange={onAllNotesOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("workOrders.paymentPlan.notesTitle")}</DialogTitle>
          <DialogDescription>{t("workOrders.paymentPlan.notesPlanHelp")}</DialogDescription>
        </DialogHeader>
        <div data-testid="plan-notes" className="space-y-2">
          <h3 className="text-sm font-medium">{t("workOrders.paymentPlan.notesPlanTitle")}</h3>
          <InstallmentNotesThread
            woId={woId}
            installmentId={null}
            notes={planNotes}
            currentStaffId={currentStaffId}
            canWrite={canWriteNotes}
            isAdmin={isAdminViewer}
            onDirtyChange={notesSlotCallback("plan")}
          />
        </div>
        {installmentNoteGroups.map((group) => (
          <div
            key={group.inst.installment_id}
            data-testid="installment-notes-group"
            className="space-y-2 border-t border-border/60 pt-3"
          >
            <h3 className="text-sm font-medium">
              {t("workOrders.paymentPlan.notesDialogTitle", { number: group.number })}
            </h3>
            <InstallmentNotesThread
              woId={woId}
              installmentId={group.inst.installment_id ?? null}
              notes={group.notes}
              currentStaffId={currentStaffId}
              canWrite={false}
              isAdmin={isAdminViewer}
              onDirtyChange={notesSlotCallback(`all:${group.inst.installment_id}`)}
            />
          </div>
        ))}
        <DialogFooter>
          <Button variant="cancel" onClick={() => onAllNotesOpenChange(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={confirmDiscardNotes} onOpenChange={setConfirmDiscardNotes}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("workOrders.paymentPlan.notesDiscardTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("workOrders.paymentPlan.notesDiscardBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("workOrders.paymentPlan.notesKeepWriting")}</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive/70 text-destructive-foreground hover:bg-destructive"
            onClick={() => setAllNotesOpen(false)}
          >
            {t("workOrders.paymentPlan.notesDiscard")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    {/* Cobranzas Fase 4: el hilo de UNA cuota. Se abre desde el contador de la fila. */}
    <Dialog open={!!notesDialog} onOpenChange={(open) => { if (!open) setNotesDialog(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("workOrders.paymentPlan.notesDialogTitle", { number: (notesDialog?.idx ?? 0) + 1 })}
          </DialogTitle>
          <DialogDescription>{t("workOrders.paymentPlan.notesTitle")}</DialogDescription>
        </DialogHeader>
        {notesDialog && (
          <InstallmentNotesThread
            woId={woId}
            installmentId={installments[notesDialog.idx]?.installment_id ?? null}
            notes={notesForInstallment(notes, installments[notesDialog.idx]?.installment_id)}
            currentStaffId={currentStaffId}
            canWrite={canWriteNotes}
            isAdmin={isAdminViewer}
            onDirtyChange={notesSlotCallback("dialog")}
          />
        )}
        <DialogFooter>
          <Button variant="cancel" onClick={() => setNotesDialog(null)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Cobranzas Fase 9: los ajustes de una cuota.
        Un ajuste no pisa el monto: se lista aparte, y lo que queda por cobrar es el monto más
        la suma de los vigentes. Los retirados se muestran tachados, porque un descuento que
        estuvo vigente explica por qué la cuota cambió de monto a cobrar entre dos momentos. */}
    <Dialog
      open={!!adjustmentsDialog}
      onOpenChange={(open) => { if (!open) closeAdjustments(); }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("workOrders.paymentPlan.adjustmentsTitle")}</DialogTitle>
          <DialogDescription>{t("workOrders.paymentPlan.adjustmentsDesc")}</DialogDescription>
        </DialogHeader>

        {dialogAdjustments.length > 0 && (
          <div className="space-y-1.5 rounded-md border border-border/60 p-3">
            {dialogAdjustments.map((adj) => (
              <div
                key={adj.adjustment_id}
                className={cn(
                  "flex items-start justify-between gap-2 text-sm",
                  adj.deleted_at && "text-muted-foreground line-through",
                )}
              >
                <div className="min-w-0">
                  <span className="font-medium">
                    {t(`workOrders.paymentPlan.adjustmentType_${adj.adjustment_type}`)}
                  </span>
                  <span className="ml-2 font-mono">
                    {adj.currency} {formatAmount(adj.amount, adj.currency)}
                  </span>
                  <p className="truncate text-xs">{adj.reason}</p>
                </div>
                {!adj.deleted_at &&
                  canBillExpenses &&
                  !(adj.adjustment_type === "descuento" && dialogInstallmentCompleted) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 shrink-0 px-2 text-xs"
                    onClick={() =>
                      deleteAdjustment.mutate({ adjustmentId: adj.adjustment_id, woId })
                    }
                  >
                    {t("workOrders.paymentPlan.adjustmentRemove")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}

        {canBillExpenses && (
          <div className="space-y-3">
            <div>
              <Label className="text-xs">{t("workOrders.paymentPlan.adjustmentTypeLabel")}</Label>
              <Select
                value={adjustmentType}
                onValueChange={(v) => {
                  const next = v as "descuento" | "diferencia_cambio";
                  setAdjustmentType(next);
                  // La diferencia de cambio se sugiere sola: el sistema ya guarda los dos TC,
                  // así que hacer la cuenta a mano sería pedirle a alguien que repita algo que
                  // la base ya sabe. Confirmarla sigue siendo una decisión.
                  if (next === "diferencia_cambio" && adjustmentsDialog) {
                    void fetchSuggestedExchangeDifference(adjustmentsDialog.installmentId).then((value) => {
                      setSuggestedDifference(value);
                      if (value !== null) setAdjustmentAmount(value);
                    });
                  } else {
                    setSuggestedDifference(null);
                    setAdjustmentAmount(0);
                  }
                }}
              >
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="descuento">
                    {t("workOrders.paymentPlan.adjustmentType_descuento")}
                  </SelectItem>
                  <SelectItem value="diferencia_cambio">
                    {t("workOrders.paymentPlan.adjustmentType_diferencia_cambio")}
                  </SelectItem>
                </SelectContent>
              </Select>
              {/* Qué es cada tipo, dicho donde se elige. "Ajuste" no le dice nada a nadie, y
                  los dos tipos no son variantes de lo mismo: uno es una decisión comercial y
                  el otro es un hecho contable que ya ocurrió. */}
              <p className="mt-1 text-xs text-muted-foreground">
                {t(`workOrders.paymentPlan.adjustmentTypeHint_${adjustmentType}`)}
              </p>
            </div>

            <div>
              <Label className="text-xs">
                {adjustmentType === "descuento"
                  ? t("workOrders.paymentPlan.adjustmentDiscountAmount")
                  : t("workOrders.paymentPlan.adjustmentDifferenceAmount")}
              </Label>
              <NumericInput
                locale={numericLocale}
                decimals={2}
                value={adjustmentAmount}
                onChange={setAdjustmentAmount}
                className="h-9"
              />
              {adjustmentType === "diferencia_cambio" && suggestedDifference !== null && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("workOrders.paymentPlan.adjustmentSuggested", {
                    amount: formatAmount(suggestedDifference, "BOB"),
                  })}
                </p>
              )}
              {adjustmentType === "descuento" && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("workOrders.paymentPlan.adjustmentDiscountHint")}
                </p>
              )}
            </div>

            <div>
              <Label className="text-xs">{t("workOrders.paymentPlan.adjustmentReason")}</Label>
              <Textarea
                value={adjustmentReason}
                onChange={(e) => setAdjustmentReason(e.target.value)}
                rows={2}
                placeholder={t("workOrders.paymentPlan.adjustmentReasonPlaceholder")}
              />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="cancel" onClick={closeAdjustments}>
            {t("common.close")}
          </Button>
          {canBillExpenses && (
            <Button
              type="button"
              disabled={
                !adjustmentReason.trim() ||
                adjustmentAmount === 0 ||
                addAdjustment.isPending
              }
              onClick={() => {
                if (!adjustmentsDialog) return;
                addAdjustment.mutate(
                  {
                    installmentId: adjustmentsDialog.installmentId,
                    type: adjustmentType,
                    // Un descuento SIEMPRE resta: el signo lo fija el tipo, no quien carga, así
                    // que la pantalla pide el monto en positivo y lo manda negativo.
                    amount: adjustmentType === "descuento"
                      ? -Math.abs(adjustmentAmount)
                      : adjustmentAmount,
                    reason: adjustmentReason.trim(),
                    woId,
                  },
                  // Queda listo para cargar otro sobre la misma cuota, en blanco.
                  { onSuccess: resetAdjustmentForm },
                );
              }}
            >
              {t("workOrders.paymentPlan.adjustmentAdd")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* La bitácora de una cuota. Es de SOLO lectura y no tiene acciones a propósito: su valor
        está en que nadie la pueda tocar, ni siquiera quien la generó. */}
    <Dialog open={!!historyDialog} onOpenChange={(open) => { if (!open) closeHistory(); }}>
      {/* Cabecera y pie quedan fijos; solo el contenido se desplaza. Con una solicitud abierta el
          modal se ensancha para sus dos columnas. */}
      <DialogContent
        className={cn(
          "flex max-h-[90vh] flex-col overflow-hidden transition-[max-width] duration-200",
          historyView ? "max-w-3xl" : "max-w-lg",
        )}
      >
        {historyView ? (
          <>
            <DialogHeader className="pr-6">
              <BillingRequestViewHeading request={historyView} />
            </DialogHeader>
            <div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4 sm:-mx-6 sm:px-6" data-testid="history-request-view">
              <BillingRequestViewBody request={historyView} />
            </div>
          </>
        ) : (
        <>
        <DialogHeader>
          <DialogTitle>
            {t("workOrders.paymentPlan.historyTitle", { number: historyDialog?.number ?? 1 })}
          </DialogTitle>
          <DialogDescription>{t("workOrders.paymentPlan.historyDesc")}</DialogDescription>
        </DialogHeader>
        {/* Linea de tiempo, de lo mas nuevo a lo mas viejo. */}
        <div
          className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4 sm:-mx-6 sm:px-6"
          data-history-scroll
          ref={(el) => {
            // Al volver de una solicitud, la lista arranca donde estaba.
            if (el && historyScrollTop.current) {
              el.scrollTop = historyScrollTop.current;
              historyScrollTop.current = 0;
            }
          }}
        >
        <ol
          className="relative space-y-4 pl-10 before:absolute before:bottom-3 before:left-[0.875rem] before:top-3 before:w-px before:bg-border"
          data-testid="installment-history"
        >
          {historyEvents.map((ev) => {
            const visual = eventVisual(ev);
            const Icon = visual.icon;
            const version = historyEventVersion.get(ev.event_id);
            const request =
              ev.action === "billing_request_sent" && version
                ? historyRequests.find((r) => r.version === version) ?? null
                : null;
            return (
              <li key={ev.event_id} className="relative">
                <span
                  className={cn(
                    "absolute -left-10 top-0 flex h-7 w-7 items-center justify-center rounded-full border",
                    EVENT_TONE[visual.tone],
                  )}
                  aria-hidden
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <p className="text-sm font-medium leading-7">{describeEvent(ev)}</p>
                  {version && (
                    <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                      {t("workOrders.billingRequest.historyVersion", { version })}
                    </span>
                  )}
                  {request && (
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
                        request.status === "enviada" && "bg-info/15 text-info",
                        request.status === "devuelta" && "bg-warning/15 text-warning",
                        request.status === "retirada" && "bg-muted text-muted-foreground",
                        request.status === "facturada" && "bg-success/15 text-success",
                      )}
                    >
                      {t(`workOrders.billingRequest.status_${request.status}`)}
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono">
                    {new Date(ev.created_at).toLocaleString("es-BO", {
                      day: "2-digit", month: "2-digit", year: "numeric",
                      hour: "2-digit", minute: "2-digit",
                    })}
                  </span>
                  {" · "}
                  {[ev.actor?.first_name, ev.actor?.last_name].filter(Boolean).join(" ") ||
                    t("workOrders.paymentPlan.historyUnknownActor")}
                </p>
                {ev.reason && (
                  <p className="mt-1.5 rounded-md border-l-2 border-warning/60 bg-muted/40 px-2.5 py-1.5 text-xs">
                    {autoReasonKey(ev.reason) ? t(autoReasonKey(ev.reason)!) : ev.reason}
                  </p>
                )}
                {request && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2 h-7 px-2.5 text-xs"
                    onClick={(e) => {
                      const scroller = (e.currentTarget as HTMLElement).closest("[data-history-scroll]");
                      historyScrollTop.current = scroller?.scrollTop ?? 0;
                      setHistoryView(request);
                    }}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    {t("workOrders.billingRequest.viewAction")}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
        </div>
        </>
        )}
        <DialogFooter className="gap-2 border-t border-border/60 pt-4">
          {historyView && (
            <Button
              variant="outline"
              onClick={() => setHistoryView(null)}
              className="sm:mr-auto"
              data-testid="billing-request-back"
            >
              {t("workOrders.billingRequest.backToHistory")}
            </Button>
          )}
          {historyView && billingActionsFor(historyView, closeHistory)}
          <Button variant="cancel" onClick={closeHistory}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <BillingRequestSubmitDialog
      target={billingSubmit}
      woId={woId}
      lastRequest={latestRequestForInstallment(billingRequests, billingSubmit?.installmentId)}
      onClose={() => setBillingSubmit(null)}
    />

    <BillingRequestViewDialog
      request={billingView}
      onClose={() => setBillingView(null)}
      actions={billingActionsFor(billingView, () => setBillingView(null))}
    />

    <BillingRequestReturnDialog request={billingReturn} onClose={() => setBillingReturn(null)} />

    <Dialog
      open={!!billingWithdraw}
      onOpenChange={(open) => { if (!open && !withdrawBillingRequest.isPending) setBillingWithdraw(null); }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("workOrders.billingRequest.withdrawTitle")}</DialogTitle>
          <DialogDescription>{t("workOrders.billingRequest.withdrawDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="billing-withdraw-reason">{t("workOrders.billingRequest.withdrawReason")}</Label>
          <Textarea
            id="billing-withdraw-reason"
            data-testid="billing-withdraw-reason"
            value={billingWithdrawReason}
            onChange={(e) => setBillingWithdrawReason(e.target.value)}
            rows={3}
            placeholder={t("workOrders.billingRequest.withdrawReasonPlaceholder")}
          />
        </div>
        <DialogFooter>
          <Button variant="cancel" onClick={() => setBillingWithdraw(null)} disabled={withdrawBillingRequest.isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="destructive"
            onClick={handleBillingWithdraw}
            disabled={withdrawBillingRequest.isPending}
            data-testid="billing-withdraw-confirm"
          >
            {t("workOrders.billingRequest.withdrawAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    </>
  );
}

/**
 * Monto de una cuota editable con borrador local: se confirma al salir del campo o con Enter, así
 * el plan no se redistribuye (y el valor no salta) mientras el gerente todavía escribe.
 */
function InstallmentAmountInput({ value, locale, onCommit }: {
  value: number;
  locale: "es" | "en";
  onCommit: (amount: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  // NumericInput emite 0 al vaciar el campo: un campo vacío descarta la edición (un 0 escrito sí se aplica).
  const [raw, setRaw] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const next = draft;
    const empty = raw === "";
    setDraft(null);
    setRaw(null);
    if (empty) return;
    if (Math.round(next * 100) !== Math.round(value * 100)) onCommit(next);
  };
  return (
    <NumericInput
      decimals={2}
      locale={locale}
      value={draft ?? value}
      onChange={setDraft}
      onValueChange={setRaw}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
      min={0}
      className="w-full h-8 text-right font-mono"
    />
  );
}
