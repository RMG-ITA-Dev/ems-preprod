import { useState, useEffect, useMemo, useRef } from "react";
import { useParams, useNavigate, useSearchParams, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AppLayout } from "@/components/layout/AppLayout";
import { usePageLeaveLock } from "@/hooks/usePageLeaveLock";
import { useAuthorization } from "@/hooks/useAuthorization";
import { canWriteAdministrativeWork, isNonClientFuncion } from "@/lib/engagementRoleAccess";
import { isCollectionsRole as isCollectionsRoleKey } from "@/lib/collectionsAccess";
import { LeavePageDialog } from "@/components/ui/leave-page-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { FileSpreadsheet, RefreshCw } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import {
  WorkOrderForm,
  BudgetLineInput,
  ExpenseBudgetInput,
  WorkOrderStatusBadge,
  WorkOrderTrackStatus,
} from "@/components/forms/WorkOrderForm";
import {
  useWorkOrderById,
  useSetting,
  useCategories,
  useServices,
  useActiveSkills,
  useWorkOrderStaffingRequirements,
} from "@/hooks/useEmsData";
import {
  useUpdateWorkOrder,
  useCreateBudgetLine,
  useUpdateBudgetLine,
  useDeleteBudgetLine,
  useCreateExpenseBudget,
  useUpdateExpenseBudget,
  useDeleteExpenseBudget,
  useSubmitWorkOrder,
  useApproveWorkOrder,
  useApproveRisk,
  useApproveEmergencyReview,
  useApproveEmergencyPartner,
  useRejectRisk,
  useRevertSocioApproval,
  useRevertRiskApproval,
  useCompleteRiskAssessment,
  useRejectWorkOrder,
  useUnsubmitWorkOrder,
  useUpsertPaymentPlan,
  useBatchUpsertInstallments,
  useDeletePaymentPlan,
  useSaveWorkOrderStaffing,
} from "@/hooks/mutations";
import {
  budgetStaffingCategoryIds,
  hydrateFromPersisted,
  isStaffingDirty,
  mergeBudgetCategoriesIntoStaffing,
  validateStaffing,
  STAFFING_VALIDATION_ERROR_I18N_KEY,
  type StaffingRequirementInput,
} from "@/lib/workOrderStaffing";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { isSchedulerEnabled } from "@/lib/schedulerFeature";
import type { PaymentPlanInput, PaymentInstallmentInput } from "@/types/workOrderPaymentPlan";
import { allocateInstallmentAmounts, applyExchangeRateMode, isPaymentPlanRestDirty } from "@/lib/workOrderPaymentPlan";
import { grossCents } from "@/lib/paymentMath.mjs";
import { normalizeTaxRate } from "@/lib/taxRate";
import { useWorksheetByEngagementId } from "@/hooks/useWorksheetData";
import { useResyncWorksheetToWorkOrder } from "@/hooks/useWorksheetMutations";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { isFinalizedEngagement } from "@/lib/engagementStatus";
import { classifyWorkOrderApproval } from "@/lib/workOrderListStatus";
import { WorkOrderDeleteButton } from "@/components/work-orders/WorkOrderDeleteButton";
import { workOrderDeletionDestination, type WorkOrderDeletionSummary } from "@/lib/workOrderDeletion";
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

function cloneStaffingRequirements(
  requirements: readonly StaffingRequirementInput[],
): StaffingRequirementInput[] {
  return requirements.map((requirement) => ({
    ...requirement,
    skills: requirement.skills.map((skill) => ({ ...skill })),
  }));
}

const WorkOrderEdit = () => {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const { data: workOrder, isLoading } = useWorkOrderById(id || "");
  const {
    data: categories,
    isLoading: categoriesLoading,
    isError: categoriesIsError,
  } = useCategories();
  const { staffRecord } = useCurrentStaff();
  const globalTaxRate = useSetting("TAX_RATE");

  // Check if this WO has a linked worksheet
  const { data: linkedWorksheet } = useWorksheetByEngagementId(workOrder?.engagement_id);

  // Staffing Requirements (Fase 4) — data sources
  const {
    data: services,
    isLoading: servicesLoading,
    isError: servicesIsError,
  } = useServices();
  const {
    data: activeSkills,
    isLoading: activeSkillsLoading,
    isError: activeSkillsIsError,
  } = useActiveSkills();
  const {
    data: staffingRows,
    isLoading: staffingRequirementsLoading,
    isError: staffingRequirementsIsError,
  } = useWorkOrderStaffingRequirements(workOrder?.wo_id);
  const staffingLoading =
    staffingRequirementsLoading || categoriesLoading || servicesLoading || activeSkillsLoading;
  const staffingIsError =
    staffingRequirementsIsError || categoriesIsError || servicesIsError || activeSkillsIsError;

  const updateWorkOrder = useUpdateWorkOrder();
  const createBudgetLine = useCreateBudgetLine();
  const updateBudgetLine = useUpdateBudgetLine();
  const deleteBudgetLine = useDeleteBudgetLine();
  const createExpenseBudget = useCreateExpenseBudget();
  const updateExpenseBudget = useUpdateExpenseBudget();
  const deleteExpenseBudget = useDeleteExpenseBudget();
  const submitWorkOrder = useSubmitWorkOrder();
  const approveWorkOrder = useApproveWorkOrder();
  const approveRisk = useApproveRisk();
  const approveEmergencyReview = useApproveEmergencyReview();
  const approveEmergencyPartner = useApproveEmergencyPartner();
  const rejectRisk = useRejectRisk();
  const revertSocioApproval = useRevertSocioApproval();
  const revertRiskApproval = useRevertRiskApproval();
  const completeRiskAssessment = useCompleteRiskAssessment();
  const rejectWorkOrder = useRejectWorkOrder();
  const unsubmitWorkOrder = useUnsubmitWorkOrder();
  const resyncWorksheet = useResyncWorksheetToWorkOrder();
  const upsertPaymentPlan = useUpsertPaymentPlan();
  const batchUpsertInstallments = useBatchUpsertInstallments();
  const deletePaymentPlan = useDeletePaymentPlan();
  const saveWorkOrderStaffing = useSaveWorkOrderStaffing();

  const [currency, setCurrency] = useState<"USD" | "BOB" | "USDT">("BOB");
  const [seasonMode, setSeasonMode] = useState<"High" | "Low">("High");
  const [adjustmentAmount, setAdjustmentAmount] = useState(0);
  const [budgetLines, setBudgetLines] = useState<BudgetLineInput[]>([]);
  const [expenseBudget, setExpenseBudget] = useState<ExpenseBudgetInput[]>([]);
  const [paymentPlan, setPaymentPlan] = useState<PaymentPlanInput | null>(null);
  const [paymentInstallments, setPaymentInstallments] = useState<PaymentInstallmentInput[]>([]);
  // Cobranzas Fase 7: las filas con las que Contabilidad le cobra al cliente los gastos ya
  // ejecutados. Viven aparte del plan de honorarios y son de sólo lectura para esta pantalla.
  const [expenseRows, setExpenseRows] = useState<PaymentInstallmentInput[]>([]);
  const [originalPaymentPlan, setOriginalPaymentPlan] = useState<PaymentPlanInput | null>(null);
  const [originalInstallments, setOriginalInstallments] = useState<PaymentInstallmentInput[]>([]);
  const [originalBudgetLines, setOriginalBudgetLines] = useState<string[]>([]);
  const [originalExpenses, setOriginalExpenses] = useState<string[]>([]);
  const [showResyncDialog, setShowResyncDialog] = useState(false);
  // Eliminar OT (docs/plan-eliminar-ot-consolidado.md §5.2): mientras se elimina, las demás acciones quedan bloqueadas.
  const [isDeletingWorkOrder, setIsDeletingWorkOrder] = useState(false);
  const [showRejectDialog, setShowRejectDialog] = useState(false);
  const [rejectNotes, setRejectNotes] = useState("");

  const [ceacCompletedAt, setCeacCompletedAt] = useState<string | null>(null);
  const [ceacNotes, setCeacNotes] = useState<string | null>(null);
  const [sanCompletedAt, setSanCompletedAt] = useState<string | null>(null);
  const [sanNotes, setSanNotes] = useState<string | null>(null);
  const [ceacNumber, setCeacNumber] = useState<string | null>(null);
  const [sanApprovalId, setSanApprovalId] = useState<string | null>(null);
  const [riskLevel, setRiskLevel] = useState<string | null>(null);
  const [originalCeacCompletedAt, setOriginalCeacCompletedAt] = useState<string | null>(null);
  const [originalSanCompletedAt, setOriginalSanCompletedAt] = useState<string | null>(null);
  const [originalCeacNotes, setOriginalCeacNotes] = useState<string | null>(null);
  const [originalSanNotes, setOriginalSanNotes] = useState<string | null>(null);
  const [originalCeacNumber, setOriginalCeacNumber] = useState<string | null>(null);
  const [originalSanApprovalId, setOriginalSanApprovalId] = useState<string | null>(null);
  const [originalRiskLevel, setOriginalRiskLevel] = useState<string | null>(null);

  // Prevents the useEffect from clobbering in-progress risk edits when a non-risk save triggers a refetch.
  // Set to true on any user edit; reset to false after risk data is persisted to DB.
  const riskEditedRef = useRef(false);

  // Staffing Requirements (Fase 4)
  const [staffing, setStaffing] = useState<StaffingRequirementInput[]>([]);
  const [originalStaffing, setOriginalStaffing] = useState<StaffingRequirementInput[]>([]);
  // Same guard as riskEditedRef: a refetch (e.g. after a non-staffing save) must not
  // clobber in-progress staffing edits. Reset to false only after a successful save,
  // right before the invalidated query re-hydrates the fresh persisted baseline.
  const staffingEditedRef = useRef(false);
  const [staffingFocusSignal, setStaffingFocusSignal] = useState(0);
  // Fase 8 (0817-176): activa la pestaña de Riesgos en WorkOrderForm cuando falla la
  // validación de riesgo al "Enviar para Aprobación" (análogo a staffingFocusSignal).
  const [riskFocusSignal, setRiskFocusSignal] = useState(0);
  // Idem para la pestaña de Pagos cuando falla la validación de porcentajes en
  // persistNonRiskChanges (Decisión del operador #4: auto-switch ante cualquier
  // fallo de validación al guardar/enviar, no solo staffing/riesgo).
  // dash_socio: reutiliza este mismo signal como deep-link `?tab=payment` (Bloque C
  // del tablero de Socio navega aquí desde una cuota) -- el valor solo importa como
  // "> 0", no como contador, así que arrancar en 1 en vez de 0 alcanza para activar
  // el mismo efecto de WorkOrderForm que ya abre la pestaña de Pagos.
  const [paymentFocusSignal, setPaymentFocusSignal] = useState(() =>
    searchParams.get("tab") === "payment" ? 1 : 0
  );

  // Track original values for dirty check
  const [originalAdjustment, setOriginalAdjustment] = useState(0);
  const [originalExpenseData, setOriginalExpenseData] = useState<ExpenseBudgetInput[]>([]);

  const taxRate = normalizeTaxRate(globalTaxRate);

  // Load work order data
  useEffect(() => {
    if (workOrder) {
      setCurrency(workOrder.currency);
      setSeasonMode(workOrder.season_mode);
      const adj = Number(workOrder.adjustment_amount) || 0;
      setAdjustmentAmount(adj);
      setOriginalAdjustment(adj);

      // Load budget lines - sorted by category display_order
      const lines: BudgetLineInput[] = (workOrder.budget_lines || [])
        .sort((a, b) => {
          const orderA = a.category?.display_order ?? 999;
          const orderB = b.category?.display_order ?? 999;
          return orderA - orderB;
        })
        .map((bl) => ({
          id: bl.wo_line_id,
          category_id: bl.category_id,
          budgeted_hours: Number(bl.budgeted_hours),
          standard_rate: Number(bl.standard_rate),
        }));
      setBudgetLines(lines);
      setOriginalBudgetLines(lines.map((l) => l.id));

      // Load expense budgets
      const expenses: ExpenseBudgetInput[] = (workOrder.expense_budget || []).map((exp) => ({
        id: exp.wo_exp_id,
        expense_type_id: exp.expense_type_id,
        budgeted_amount: Number(exp.budgeted_amount),
      }));
      setExpenseBudget(expenses);
      setOriginalExpenses(expenses.map((e) => e.id));
      setOriginalExpenseData(JSON.parse(JSON.stringify(expenses))); // Deep copy

      // Load payment plan
      if (workOrder.payment_plan) {
        const plan: PaymentPlanInput = {
          plan_id: workOrder.payment_plan.plan_id,
          wo_id: workOrder.payment_plan.wo_id,
          exchange_rate: workOrder.payment_plan.exchange_rate,
          payment_days: workOrder.payment_plan.payment_days,
          exchange_rate_mode: workOrder.payment_plan.exchange_rate_mode as PaymentPlanInput["exchange_rate_mode"],
        };
        const installs: PaymentInstallmentInput[] = (workOrder.payment_plan.installments ?? [])
          .sort((a, b) => a.installment_number - b.installment_number)
          .map((i) => ({
            installment_id: i.installment_id,
            plan_id: i.plan_id,
            wo_id: i.wo_id,
            installment_number: i.installment_number,
            agreed_invoice_date: i.agreed_invoice_date,
            agreed_payment_date: i.agreed_payment_date,
            collection_invoice_date: i.collection_invoice_date,
            collection_payment_date: i.collection_payment_date,
            payment_date_actual: i.payment_date_actual,
            percentage: Number(i.percentage),
            amount: i.amount !== null ? Number(i.amount) : null,
            status: i.status as PaymentInstallmentInput["status"],
            invoice_exchange_rate: i.invoice_exchange_rate !== null ? Number(i.invoice_exchange_rate) : null,
            payment_exchange_rate: i.payment_exchange_rate !== null ? Number(i.payment_exchange_rate) : null,
            // Cobranzas Fases 3 a 7: se arrastran tal cual. Antes se perdían en este map, y
            // con ellas la fecha reprogramada, la confirmación del cliente y la moneda de la
            // cuota: la pantalla volvía a mostrar la fecha acordada en cuanto se recargaba.
            current_invoice_date: i.current_invoice_date,
            current_payment_date: i.current_payment_date,
            confirmation_status: i.confirmation_status ?? undefined,
            confirmed_for_date: i.confirmed_for_date,
            confirmed_by: i.confirmed_by,
            confirmed_at: i.confirmed_at,
            currency: i.currency,
            invoice_exchange_rate_date: i.invoice_exchange_rate_date,
            payment_exchange_rate_date: i.payment_exchange_rate_date,
            installment_type: i.installment_type ?? "fee",
            // Solicitud de Facturacion (P9). Todavia no esta en types.ts (se regenera contra el proyecto).
            billing_request_exempt: (i as { billing_request_exempt?: boolean }).billing_request_exempt ?? false,
            net_amount: i.net_amount !== null && i.net_amount !== undefined ? Number(i.net_amount) : null,
          }));
        // Cobranzas Fase 7: las filas de gastos ejecutados NO son parte del plan de
        // honorarios. Se separan acá para que no entren en el reparto del 100%, no se manden
        // al guardar (sync_wo_payment_installments sólo toca las de honorarios) y no cuenten
        // como cambio pendiente: las crea y las edita Contabilidad, por sus propias RPC.
        const feeInstalls = installs.filter((i) => i.installment_type !== "expense_reimbursement");
        const expenseInstalls = installs.filter((i) => i.installment_type === "expense_reimbursement");
        setPaymentPlan(plan);
        setPaymentInstallments(feeInstalls);
        setExpenseRows(expenseInstalls);
        setOriginalPaymentPlan(plan);
        setOriginalInstallments(JSON.parse(JSON.stringify(feeInstalls)));
      } else {
        setPaymentPlan(null);
        setPaymentInstallments([]);
        setExpenseRows([]);
        setOriginalPaymentPlan(null);
        setOriginalInstallments([]);
      }

      const riskCeac = workOrder.ceac_completed_at ?? null;
      const riskSan = workOrder.san_completed_at ?? null;
      // Only reset current risk state from DB when the user hasn't edited them locally.
      // Prevents non-risk saves (handleSubmit) from clobbering in-progress risk edits via refetch.
      if (!riskEditedRef.current) {
        setCeacCompletedAt(riskCeac);
        setCeacNotes(workOrder.ceac_notes ?? null);
        setSanCompletedAt(riskSan);
        setSanNotes(workOrder.san_notes ?? null);
        setCeacNumber(workOrder.ceac_number ?? null);
        setSanApprovalId(workOrder.san_approval_id ?? null);
        setRiskLevel(workOrder.risk_level ?? null);
      }
      setOriginalCeacCompletedAt(riskCeac);
      setOriginalSanCompletedAt(riskSan);
      setOriginalCeacNotes(workOrder.ceac_notes ?? null);
      setOriginalSanNotes(workOrder.san_notes ?? null);
      setOriginalCeacNumber(workOrder.ceac_number ?? null);
      setOriginalSanApprovalId(workOrder.san_approval_id ?? null);
      setOriginalRiskLevel(workOrder.risk_level ?? null);
    }
  }, [workOrder]);

  // Load staffing requirements once the query resolves. Skipped while the user has
  // in-progress edits (staffingEditedRef) so a non-staffing save's refetch doesn't
  // clobber them; the ref is reset to false only after a successful staffing save,
  // so the invalidated refetch below re-hydrates both `staffing` and `originalStaffing`
  // from the freshly persisted state.
  // 0923-204: al cambiar de OT sin desmontar la página, olvidar el estado de la OT
  // anterior: la sincronización con el presupuesto marca staffingEditedRef sin que el
  // usuario edite, y si quedara en true la hidratación de la OT nueva se saltaría.
  // Declarado ANTES de la hidratación para que corra primero en el mismo commit.
  const budgetStaffingSyncSignatureRef = useRef<string | null>(null);
  const staffingWoIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (staffingWoIdRef.current === workOrder?.wo_id) return;
    staffingWoIdRef.current = workOrder?.wo_id;
    staffingEditedRef.current = false;
    budgetStaffingSyncSignatureRef.current = null;
  }, [workOrder?.wo_id]);

  useEffect(() => {
    if (staffingRows && !staffingEditedRef.current) {
      const hydrated = hydrateFromPersisted(staffingRows);
      setStaffing(hydrated);
      setOriginalStaffing(cloneStaffingRequirements(hydrated));
      // 0923-204: la hidratación reemplaza `staffing`; volver a sumar las sugerencias.
      budgetStaffingSyncSignatureRef.current = null;
    }
  }, [staffingRows]);

  // Engagement's service, resolved the same way as WorksheetEdit.tsx: practica ->
  // services.code -> practica_id. practica === null (legacy engagement, no service
  // assigned) intentionally leaves staffing unscoped (matches save_wo_staffing,
  // which skips the cross-service check when the engagement has no practica).
  const practica = workOrder?.engagement?.practica ?? null;
  const isAdministrativeEngagement = workOrder?.engagement?.funcion != null && workOrder.engagement.funcion !== 1;
  const engagementService = useMemo(
    () => (services ?? []).find((s) => s.code === practica),
    [services, practica],
  );
  // False only when practica IS set but doesn't resolve to any service — a genuine
  // data issue that must block staffing saves with a translated error.
  const staffingServiceResolved = practica === null || !!engagementService;
  const staffingCategories = useMemo(() => {
    if (!categories) return [];
    if (practica === null) return categories;
    return categories.filter((c) => c.practica_id === engagementService?.practica_id);
  }, [categories, practica, engagementService]);
  // null = no cross-service check (practica === null, see above). Otherwise the
  // exact allow-list validateStaffing enforces, including for historical rows
  // whose category no longer belongs to the engagement's current service.
  const staffingServiceCategoryIds = useMemo(
    () => (practica === null ? null : new Set(staffingCategories.map((c) => c.category_id))),
    [practica, staffingCategories],
  );

  const handleStaffingRequirementsChange = (reqs: StaffingRequirementInput[]) => {
    staffingEditedRef.current = true;
    setStaffing(reqs);
  };

  // Check if user can approve — FASE 3b: por permiso (matriz "Enviar Aprobación OT"),
  // ya no por categoría (can_approve_wo).
  const { can, roleKey } = useAuthorization();
  const isAdmin = roleKey === "admin";
  // Escribir la OT (incluida la aprobación, que es un UPDATE más) exige ser Socio o
  // Gerente DEL encargo, o admin: es el predicado real de la policy "wo_team_update"
  // (Ola F) -> is_engagement_team_member(), que mira solo partner_id y manager_id, más
  // "Admins can manage work orders". Se calcula ANTES de canApprove para poder acotarlo.
  //
  // Hace falta distinguirlo desde 20260730010000: esa migración dio lectura de la OT
  // a SQR y Encargado (decisión de negocio: solo lectura). Sin este gate veían los
  // campos de presupuesto editables y el guardado fallaba por RLS.
  //
  // La aprobación de RIESGOS (admin y roles de Riesgos) va por `canApproveRisk`,
  // que WorkOrderForm recibe como prop independiente de `isLocked`.
  // 1110-220 plan_v5: espejo de is_engagement_team_member() (que suma al Talento Humano creador de un
  // encargo no-Cliente) y de la RESTRICTIVE de escritura: en no-Cliente solo escriben admin, el TH que lo
  // creó y el Socio; el Aprobador de horas (manager_id) abre la OT en solo lectura.
  const isEngagementTeamMember =
    !!staffRecord &&
    (workOrder?.engagement?.partner_id === staffRecord.staff_id ||
      workOrder?.engagement?.manager_id === staffRecord.staff_id ||
      ((roleKey === "hr_analyst" || roleKey === "hr_manager") &&
        isNonClientFuncion(workOrder?.engagement?.funcion) &&
        workOrder?.engagement?.created_by_staff_id === staffRecord.staff_id));
  // BUG 0817-178: con el encargo 7 Finalizado la OT es de solo lectura para todos menos el admin
  // (espejo del trigger block_writes_on_finalized_engagement). Plegado en canWriteWorkOrder, arrastra
  // isLocked (campos, Guardar, Enviar, staffing, resync, estructura del plan) y canApprove. NO toca
  // la cobranza: isStatusEditable, canBillExpenses, canWriteNotes ni canEditPaymentPlan (que también
  // gobierna confirmar/reprogramar cuotas). Fail-closed: roleKey undefined => isAdmin false.
  const lockedByFinalized =
    !isAdmin && !!workOrder?.engagement && isFinalizedEngagement(workOrder.engagement, workOrder);
  const canWriteWorkOrder =
    isAdmin ||
    (!lockedByFinalized &&
    (isEngagementTeamMember &&
      !!workOrder?.engagement &&
      canWriteAdministrativeWork({ roleKey, myStaffId: staffRecord?.staff_id, engagement: workOrder.engagement })));
  // Decision del operador 2026-09-10: a diferencia de canWriteWorkOrder (socio O
  // gerente), el TC inicial del plan de pagos y el toggle Fijo/Variable quedan
  // reservados solo al gerente DEL encargo (o admin) -- "esta parte de TC" no debe
  // quedar abierta al socio igual que el resto del plan. Mismo trigger de base de
  // datos que ya rechaza esto (wo_payment_plan_guard_exchange_rate, migracion
  // 20260908150000) -- este flag solo evita mostrarlo habilitado en pantalla para
  // quien igual lo tendria rechazado al guardar.
  //
  // Decision del operador 2026-09-10 (ampliada el mismo dia): ya no es solo el TC --
  // el mismo gerente-o-admin es el unico que puede editar CUALQUIER parte del plan de
  // pagos (dias, cuotas, fechas, porcentajes), reflejado tambien en la policy RLS
  // "Manager can manage payment plans/installments".
  const isEngagementManager =
    !!staffRecord && workOrder?.engagement?.manager_id === staffRecord.staff_id;
  const canEditPaymentPlan = isAdmin || isEngagementManager;
  // (Las OTs no-Cliente no tienen plan de pagos, así que la RESTRICTIVE de 1110-220 no cambia esto.)
  // Cobranzas Fase 2 (decisión del operador Q17): el Gerente de Contabilidad y el Analista de
  // Cobranzas abren la OT solo para cobrar, así que ven únicamente Plan de pagos y
  // Presupuesto. El merge del Carril B (etapa B3p) ya les dio `work_order.read`, así que la
  // ruta se abre sola; lo que faltaba era acotar QUÉ ven. Admin queda fuera: ve la OT entera.
  const isCollectionsRole = isCollectionsRoleKey(roleKey);
  const collectionsOnlyView = !isAdmin && isCollectionsRole;
  // Cobranzas Fase 4 (decisión Q16): el hilo de notas lo escriben los cinco que participan de
  // él. Es un conjunto más amplio que `canEditPaymentPlan`: incluye al SOCIO del encargo, que
  // sigue sin poder tocar el plan de pagos y para quien ésta es justamente la vía de dejar
  // constancia. El servidor aplica el mismo corte en wo_notes_participant().
  const isEngagementPartner =
    !!staffRecord && workOrder?.engagement?.partner_id === staffRecord.staff_id;
  const canWriteNotes = isAdmin || isCollectionsRole || isEngagementManager || isEngagementPartner;
  // work_order.submit da scope 'firm' a senior_partner pero 'assigned_engagements' a
  // partner/director (authz_fase2_seed.sql:431-434) — sin acotar, un senior_partner veía
  // el botón habilitado en cualquier OT (y la RLS lo rechazaba salvo que además fuera
  // manager/partner del encargo), y un director lo veía siempre sin poder completarlo
  // nunca (is_engagement_team_member() no lo contempla). Se acota al mismo predicado
  // real de escritura (`canWriteWorkOrder`) — igual que `canApproveRisk` ya hace con su
  // propio scope — en vez de solo chequear el permiso (iteración 6, review.md).
  const canApprove = can("work_order.submit") && canWriteWorkOrder;
  // Aprobación de la sección de Riesgos: espeja el guard backend can_approve_wo_risk.
  // 1028-213 (D-23): solo admin y los roles de Riesgos (risk_partner / risk_supervisor, que
  // tienen 'work_order.risk.approve') aprueban o rechazan; el SQR del encargo ya no.
  // Necesita staff record porque risk_approved_by referencia staff(staff_id).
  const canApproveRisk = !!staffRecord && !lockedByFinalized && (isAdmin || can("work_order.risk.approve"));
  // D-38 / H-6: el paso 2 de emergencia (firma del Socio de Riesgos) es solo de risk_partner y admin.
  const canSignEmergency = !lockedByFinalized && (isAdmin || can("work_order.risk.emergency_sign"));

  const approvalStatus = workOrder?.approval_status as "Draft" | "Pending_Approval" | "Approved" | "Rejected" || "Draft";

  const isLocked =
    approvalStatus === "Approved" ||
    approvalStatus === "Pending_Approval" ||
    approvalStatus === "Rejected" ||
    // Fail-closed mientras carga el staff: mejor un instante sin editar que
    // ofrecer un guardado que RLS va a rechazar.
    !canWriteWorkOrder;

  // 0923-204: horas por categoría leídas de la OT misma (no del estado `budgetLines`, que
  // se copia en un efecto y va un render atrasado al cambiar de OT), en orden de categoría.
  const budgetHoursLines = useMemo(
    () =>
      [...(workOrder?.budget_lines ?? [])]
        .sort((a, b) => (a.category?.display_order ?? 999) - (b.category?.display_order ?? 999))
        .map((bl) => ({ category_id: bl.category_id, budgeted_hours: Number(bl.budgeted_hours) })),
    [workOrder?.budget_lines],
  );

  // 0923-204: toda categoría con horas en Líneas de Presupuesto aparece en Requisitos de
  // Staffing con cantidad 1 (sugerida, para revisar). Solo en una OT de Cliente en Draft
  // editable y con el staffing ya cargado: fuera de Draft save_wo_staffing la rechaza
  // (WOS_WO_LOCKED), y en las administrativas el Staffing es opcional (1110-220).
  const canAutoSyncStaffing =
    isSchedulerEnabled() &&
    !!workOrder &&
    !isAdministrativeEngagement &&
    approvalStatus === "Draft" &&
    !workOrder.approved_at &&
    !isLocked &&
    !staffingLoading &&
    !staffingIsError &&
    staffingServiceResolved &&
    staffingRows !== undefined;

  // Categorías que el presupuesto exige en Staffing: su fila no se puede quitar ni cambiar
  // de categoría (si no, la sincronización la volvería a agregar al reabrir). Para sacarla,
  // se quitan sus horas en la matriz y se resincroniza.
  const budgetLockedCategoryIds = useMemo<ReadonlySet<string>>(
    () =>
      canAutoSyncStaffing
        ? new Set(budgetStaffingCategoryIds(budgetHoursLines, staffingServiceCategoryIds))
        : new Set(),
    [canAutoSyncStaffing, budgetHoursLines, staffingServiceCategoryIds],
  );

  // Base de "no cambió nada" para el usuario: lo persistido + las sugerencias vigentes.
  // Derivada (no estado): sigue sola al presupuesto y a lo persistido.
  const staffingBaseline = useMemo(
    () =>
      canAutoSyncStaffing
        ? mergeBudgetCategoriesIntoStaffing(originalStaffing, budgetHoursLines, {
            serviceCategoryIds: staffingServiceCategoryIds,
            categories: staffingCategories,
          }).requirements
        : originalStaffing,
    [canAutoSyncStaffing, originalStaffing, budgetHoursLines, staffingServiceCategoryIds, staffingCategories],
  );

  // "El usuario cambió algo": alimenta isDirty (aviso al salir, marca "sin guardar").
  // Abrir la OT y ver las sugerencias no cuenta como cambio.
  const staffingDirty = useMemo(
    () => isStaffingDirty(staffingBaseline, staffing),
    [staffingBaseline, staffing],
  );

  // "Hay que escribir el staffing": lo persistido difiere de la pantalla, sugerencias
  // incluidas. Alimenta hasNonRiskDirty y los guards de persistNonRiskChanges, así
  // Guardar/Enviar/Retirar escriben las sugerencias aunque el usuario no tocara nada.
  const staffingNeedsPersist = useMemo(
    () => isStaffingDirty(originalStaffing, staffing),
    [originalStaffing, staffing],
  );

  // Re-sincroniza solo cuando cambia el conjunto de categorías del presupuesto (p. ej.
  // tras Resincronizar), no en cada render; la firma se reinicia al cambiar de OT (arriba).
  const budgetStaffingSignature = useMemo(
    () => [...budgetLockedCategoryIds].sort().join("|"),
    [budgetLockedCategoryIds],
  );

  useEffect(() => {
    if (!canAutoSyncStaffing) return;
    if (budgetStaffingSyncSignatureRef.current === budgetStaffingSignature) return;
    budgetStaffingSyncSignatureRef.current = budgetStaffingSignature;
    // Updater funcional: el resultado no depende del orden en que llegan las queries.
    // NO marca staffingEditedRef: las sugerencias no son una edición del usuario. Si una
    // recarga trae filas persistidas más nuevas (otra sesión, caché viejo), la hidratación
    // debe reemplazarlas; reinicia la firma y este efecto vuelve a sumar las sugerencias
    // encima de las filas frescas, en el mismo commit.
    setStaffing((prev) =>
      mergeBudgetCategoriesIntoStaffing(prev, budgetHoursLines, {
        serviceCategoryIds: staffingServiceCategoryIds,
        categories: staffingCategories,
      }).requirements,
    );
    // staffingRows: tras cada hidratación (que reinicia la firma) se vuelve a sumar.
  }, [canAutoSyncStaffing, budgetStaffingSignature, budgetHoursLines, staffingServiceCategoryIds, staffingCategories, staffingRows]);

  // Compute dirty state - only for expenses and adjustment (budget lines are read-only)
  const isDirty = useMemo(() => {
    if (!workOrder) return false;

    // Compare adjustment amount
    if (adjustmentAmount !== originalAdjustment) return true;

    // Compare expense count
    if (expenseBudget.length !== originalExpenseData.length) return true;

    // Compare expense IDs
    const currentExpIds = expenseBudget.map((e) => e.id).sort();
    const originalExpIds = originalExpenseData.map((e) => e.id).sort();
    if (JSON.stringify(currentExpIds) !== JSON.stringify(originalExpIds)) return true;

    // Compare expense values
    for (const exp of expenseBudget) {
      const orig = originalExpenseData.find((e) => e.id === exp.id);
      if (!orig) return true;
      if (orig.expense_type_id !== exp.expense_type_id) return true;
      if (orig.budgeted_amount !== exp.budgeted_amount) return true;
    }

    if (ceacCompletedAt !== originalCeacCompletedAt) return true;
    if (sanCompletedAt !== originalSanCompletedAt) return true;
    if ((ceacNotes ?? null) !== originalCeacNotes) return true;
    if ((sanNotes ?? null) !== originalSanNotes) return true;
    if ((ceacNumber ?? null) !== originalCeacNumber) return true;
    if ((sanApprovalId ?? null) !== originalSanApprovalId) return true;
    if ((riskLevel ?? null) !== originalRiskLevel) return true;

    // Payment plan
    if (JSON.stringify(paymentPlan) !== JSON.stringify(originalPaymentPlan)) return true;
    if (JSON.stringify(paymentInstallments) !== JSON.stringify(originalInstallments)) return true;

    // Staffing Requirements (Fase 4)
    if (staffingDirty) return true;

    return false;
  }, [workOrder, adjustmentAmount, originalAdjustment, expenseBudget, originalExpenseData, ceacCompletedAt, originalCeacCompletedAt, sanCompletedAt, originalSanCompletedAt, ceacNotes, originalCeacNotes, sanNotes, originalSanNotes, ceacNumber, originalCeacNumber, sanApprovalId, originalSanApprovalId, riskLevel, originalRiskLevel, paymentPlan, originalPaymentPlan, paymentInstallments, originalInstallments, staffingDirty]);

  // Tracks only fields that handleSubmit persists (not risk fields — those are saved atomically by submitWorkOrder)
  const hasNonRiskDirty = useMemo(() => {
    if (!workOrder) return false;
    if (adjustmentAmount !== originalAdjustment) return true;
    if (expenseBudget.length !== originalExpenseData.length) return true;
    const currentExpIds = expenseBudget.map((e) => e.id).sort();
    const originalExpIds = originalExpenseData.map((e) => e.id).sort();
    if (JSON.stringify(currentExpIds) !== JSON.stringify(originalExpIds)) return true;
    for (const exp of expenseBudget) {
      const orig = originalExpenseData.find((e) => e.id === exp.id);
      if (!orig) return true;
      if (orig.expense_type_id !== exp.expense_type_id) return true;
      if (orig.budgeted_amount !== exp.budgeted_amount) return true;
    }
    // Payment plan
    if (JSON.stringify(paymentPlan) !== JSON.stringify(originalPaymentPlan)) return true;
    if (JSON.stringify(paymentInstallments) !== JSON.stringify(originalInstallments)) return true;
    // Staffing Requirements (Fase 4) — persisted by handleSubmit, like expenses/payment plan.
    // 0923-204: incluye las sugerencias del presupuesto aún no escritas.
    if (staffingNeedsPersist) return true;
    return false;
  }, [workOrder, adjustmentAmount, originalAdjustment, expenseBudget, originalExpenseData, paymentPlan, originalPaymentPlan, paymentInstallments, originalInstallments, staffingNeedsPersist]);

  // Un borrador de nota del plan de pagos tambien es "sin guardar" para la salida y para el refresco por aviso (O6),
  // pero NO habilita Guardar: por eso se suma solo aqui y no dentro de `isDirty`.
  const [notesDraftDirty, setNotesDraftDirty] = useState(false);
  const { blocker, allowNextNavigation } = usePageLeaveLock({ locked: true, isDirty: isDirty || notesDraftDirty });

  // 0819-181: extraído para reutilizarlo también en WorkOrderTrackStatus, fusionada
  // ahora en la tarjeta "Encargo" (antes solo se pasaba inline a WorkOrderForm).
  const isSubmitting =
    updateWorkOrder.isPending ||
    submitWorkOrder.isPending ||
    approveWorkOrder.isPending ||
    approveRisk.isPending ||
    approveEmergencyReview.isPending ||
    approveEmergencyPartner.isPending ||
    rejectRisk.isPending ||
    revertSocioApproval.isPending ||
    revertRiskApproval.isPending ||
    completeRiskAssessment.isPending ||
    rejectWorkOrder.isPending ||
    unsubmitWorkOrder.isPending ||
    saveWorkOrderStaffing.isPending ||
    isDeletingWorkOrder;

  // Eliminar OT: la OT ya no existe. Se libera el bloqueo de salida justo antes de navegar, una sola vez, a la matriz
  // que quedó sin enlace (ahí se crea de nuevo) o, si no hay, a la lista de OT.
  const handleWorkOrderDeleted = (summary: WorkOrderDeletionSummary | null) => {
    allowNextNavigation();
    navigate(workOrderDeletionDestination(summary));
  };

  // Persists everything "Enviar para Aprobación" doesn't otherwise touch (adjustment,
  // expenses, payment plan, staffing) — the same steps handleSubmit ("Guardar") runs.
  // Shared so a single click on either button can both save and proceed, instead of
  // forcing a separate Guardar first. Returns false (already toasted) on a validation
  // failure; lets a mutation failure propagate (its own onError already toasted) so
  // the caller aborts without marking anything as submitted.
  const persistNonRiskChanges = async (): Promise<boolean> => {
    if (!workOrder) return false;
    // BUG 0817-178: re-chequeo en el handler (render viejo o encargo finalizado con la pantalla abierta).
    if (lockedByFinalized) {
      toast.error(t("messages.engagementFinalizedRejected"));
      return false;
    }

    // Validate before any mutations to avoid partial saves
    if (!isAdministrativeEngagement && paymentInstallments.length > 0) {
      if (paymentInstallments.some((i) => i.percentage < 0 || i.percentage > 100)) {
        toast.error(t("workOrders.paymentPlan.validationPercentageRange"));
        setPaymentFocusSignal((n) => n + 1);
        return false;
      }
      const pctSum = paymentInstallments.reduce((s, i) => s + i.percentage, 0);
      if (Math.abs(pctSum - 100) > 0.01) {
        toast.error(t("workOrders.paymentPlan.validationPercentageSum"));
        setPaymentFocusSignal((n) => n + 1);
        return false;
      }
      const standard = budgetLines.reduce((sum, line) => sum + line.budgeted_hours * line.standard_rate, 0);
      const expenses = expenseBudget.reduce((sum, expense) => sum + expense.budgeted_amount, 0);
      const gross = Number(grossCents((standard + adjustmentAmount + expenses).toFixed(4), normalizeTaxRate(workOrder.tax_rate, taxRate).toFixed(4))) / 100;
      const budgetChanged = adjustmentAmount !== originalAdjustment || JSON.stringify(expenseBudget) !== JSON.stringify(originalExpenseData);
      if (budgetChanged && !allocateInstallmentAmounts(paymentInstallments, gross, currency, paymentPlan?.exchange_rate)) {
        toast.error(t("workOrders.paymentPlan.validationAllocation"));
        setPaymentFocusSignal((n) => n + 1);
        return false;
      }
      // dash_socio (decisiones.md §4.1): el TC inicial del plan pasa a ser
      // obligatorio en la UI en cuanto la OT en moneda extranjera tiene al menos
      // una cuota -- espejo del CHECK/NOT NULL de wo_payment_plan.exchange_rate.
      if (currency !== "BOB" && !(paymentPlan?.exchange_rate > 0)) {
        toast.error(t("workOrders.paymentPlan.validationExchangeRateRequired"));
        setPaymentFocusSignal((n) => n + 1);
        return false;
      }
    }

    // Staffing must validate before ANY mutation runs (todo-o-nada) — including the
    // read query having actually loaded OK, so a schema/network error is never
    // mistaken for "no staffing" and saved as a silent wipe.
    // Fase 7 (plan v2 §B.4#6): con el flag apagado, la sección de staffing está
    // oculta (WorkOrderForm.tsx §B.4#5) — validar filas persistidas que el usuario
    // no puede ver bloquearía el guardado de la OT con un toast sin dónde apuntar.
    if (isSchedulerEnabled() && staffingNeedsPersist) {
      if (staffingLoading || staffingIsError) {
        toast.error(t("workOrders.staffingRequirements.errorLoading"));
        return false;
      }
      const staffingValidationError = validateStaffing(staffing, {
        serviceCategoryIds: staffingServiceCategoryIds,
      });
      if (staffingValidationError) {
        toast.error(t(STAFFING_VALIDATION_ERROR_I18N_KEY[staffingValidationError.code]));
        setStaffingFocusSignal((n) => n + 1);
        return false;
      }
    }

    // Update work order. silent: el aviso de éxito va al final, cuando terminó todo el guardado (si no, salían dos).
    await updateWorkOrder.mutateAsync({
      id: workOrder.wo_id,
      data: {
        adjustment_amount: adjustmentAmount,
      },
      silent: true,
    });

    // Handle budget lines - now read-only, so skip budget line updates
    // Budget lines are only modified via Resync from Work Matrix

    // Handle expense budgets
    const currentExpIds = expenseBudget.map((e) => e.id);
    const deletedExpIds = originalExpenses.filter((id) => !currentExpIds.includes(id));

    for (const expId of deletedExpIds) {
      await deleteExpenseBudget.mutateAsync(expId);
    }

    for (const exp of expenseBudget) {
      if (exp.expense_type_id && exp.budgeted_amount > 0) {
        if (originalExpenses.includes(exp.id)) {
          await updateExpenseBudget.mutateAsync({
            id: exp.id,
            data: {
              expense_type_id: exp.expense_type_id,
              budgeted_amount: exp.budgeted_amount,
            },
          });
        } else {
          await createExpenseBudget.mutateAsync({
            wo_id: workOrder.wo_id,
            expense_type_id: exp.expense_type_id,
            budgeted_amount: exp.budgeted_amount,
          });
        }
      }
    }

    // Persist payment plan
    if (!isAdministrativeEngagement && paymentInstallments.length > 0) {
      const mode = paymentPlan?.exchange_rate_mode ?? "fijo";
      const exchangeRate = paymentPlan?.exchange_rate ?? null;
      const savedPlan = await upsertPaymentPlan.mutateAsync({
        plan_id: paymentPlan?.plan_id,
        wo_id: workOrder.wo_id,
        exchange_rate: exchangeRate,
        payment_days: paymentPlan?.payment_days ?? 30,
        exchange_rate_mode: mode,
      });
      // El TC de las cuotas sale del plan YA GUARDADO, no del que se mandó: si se mandó null
      // (OT en BOB, que nunca captura TC), la columna toma su DEFAULT latest_exchange_rate()
      // y, en modo fijo, el guard exige que la cuota nueva traiga ese mismo TC. Con el null
      // local, el primer guardado de una OT en BOB sin plan rebotaba con EXCHANGE_RATE_LOCKED.
      const syncedInstallments = applyExchangeRateMode(
        mode,
        exchangeRate ?? savedPlan.exchange_rate,
        paymentInstallments,
      );
      await batchUpsertInstallments.mutateAsync({
        planId: savedPlan.plan_id,
        woId: workOrder.wo_id,
        installments: syncedInstallments,
      });
      const updatedPlan: PaymentPlanInput = {
        plan_id: savedPlan.plan_id,
        wo_id: savedPlan.wo_id,
        exchange_rate: savedPlan.exchange_rate,
        payment_days: savedPlan.payment_days,
        exchange_rate_mode: savedPlan.exchange_rate_mode,
      };
      setPaymentInstallments(syncedInstallments);
      setOriginalPaymentPlan(updatedPlan);
      setOriginalInstallments(JSON.parse(JSON.stringify(syncedInstallments)));
    } else if (!isAdministrativeEngagement && paymentPlan?.plan_id && expenseRows.length === 0) {
      // All installments removed → delete the plan (cascades to installments).
      // Cobranzas Fase 7: salvo que cuelguen de él las filas de gastos ejecutados. El borrado
      // en cascada se las llevaría, y son de Contabilidad, no del plan de honorarios: quitar
      // la última cuota de honorarios no puede borrar lo que ya se le facturó al cliente.
      await deletePaymentPlan.mutateAsync({
        planId: paymentPlan.plan_id,
        woId: workOrder.wo_id,
      });
      setOriginalPaymentPlan(null);
      setOriginalInstallments([]);
    }

    // Reset dirty state tracking after successful save
    setOriginalAdjustment(adjustmentAmount);
    setOriginalExpenses(expenseBudget.map((e) => e.id));
    setOriginalExpenseData(JSON.parse(JSON.stringify(expenseBudget)));

    // Staffing: invoked last, only when dirty, in a single RPC call. A failure here
    // propagates (the caller's try/catch aborts) and must leave staffing dirty + the
    // form open so the user can retry (the RPC is transactional — retrying never
    // creates duplicates).
    // Fase 7 (plan v2 §B.4#6): mismo gate que la validación de arriba.
    if (isSchedulerEnabled() && staffingNeedsPersist) {
      await saveWorkOrderStaffing.mutateAsync({ woId: workOrder.wo_id, requirements: staffing });
      // The submission was validated before the RPC and the RPC confirmed it. Set the
      // baseline immediately instead of depending on an asynchronous cache refetch;
      // the invalidation still refreshes DB IDs/catalog metadata in the background.
      setOriginalStaffing(cloneStaffingRequirements(staffing));
      // 0923-204: guardadas, las cantidades sugeridas ya no están "por revisar".
      setStaffing((prev) =>
        prev.some((r) => r.needsReview) ? prev.map((r) => ({ ...r, needsReview: false })) : prev,
      );
      staffingEditedRef.current = false;
    }

    return true;
  };

  const handleSubmit = async () => {
    try {
      const persisted = await persistNonRiskChanges();
      if (!persisted) return;
      toast.success(t("messages.updateSuccess", { entity: t("entities.workOrder") }));
    } catch (error) {
      // Error handled by mutations
    }
  };

  const handleSubmitForApproval = async (emergencyJustification?: string) => {
    if (!workOrder) return;

    // Staffing must have at least one requirement to submit — checked BEFORE
    // persistNonRiskChanges() (todo-o-nada, like the payment-plan validation above it)
    // so a blocked submission never persists a Staffing deletion that led to the empty
    // state. Checked here (not earlier) so the same gate also covers the Rejected/resend
    // branch below.
    // 1110-220 (decisión del operador, 2026-11-11): en OT administrativas el Staffing es
    // OPCIONAL — pueden tener o no requisitos, y un encargo Firmwide ni siquiera tiene
    // categorías, así que exigirlo dejaba la OT sin forma de enviarse. Solo Cliente lo exige.
    if (isSchedulerEnabled() && !isAdministrativeEngagement) {
      if (staffingLoading || staffingIsError) {
        toast.error(t("workOrders.staffingRequirements.errorLoading"));
        return;
      }
      if (staffing.length === 0) {
        toast.error(t("workOrders.staffingRequirements.errors.requirementsEmpty"));
        setStaffingFocusSignal((n) => n + 1);
        return;
      }
    }

    // Enviar para Aprobación now saves any pending non-risk edits (ajuste/gastos/plan
    // de pagos/staffing) first, in the same click — no separate "Guardar" required.
    // A validation failure or a mutation failure here must cancel the submission
    // entirely (no partial "saved but not submitted, or submitted but not saved").
    if (hasNonRiskDirty) {
      try {
        const persisted = await persistNonRiskChanges();
        if (!persisted) return;
      } catch (error) {
        // Error already toasted by the failing mutation's own onError; abort the submit.
        return;
      }
    }

    // Reenvío de la pista Socio en corrección (estado Rejected): no se re-evalúa ni se
    // reescribe Riesgos; solo se reabre la pista Socio a Pending_Approval. La pista de
    // Riesgos conserva su estado (aprobada, o rechazada y corregida por separado).
    if (workOrder.approval_status === "Rejected") {
      await updateWorkOrder.mutateAsync({
        id: workOrder.wo_id,
        data: { approval_status: "Pending_Approval" },
      });
      return;
    }
    if (isAdministrativeEngagement) {
      await submitWorkOrder.mutateAsync({
        woId: workOrder.wo_id,
      });
      return;
    }
    // El formato de los códigos va a cambiar: basta con que no estén vacíos.
    const allComplete =
      !!ceacCompletedAt && (ceacNumber ?? '').trim().length > 0
      && !!sanCompletedAt && (sanApprovalId ?? '').trim().length > 0
      && !!riskLevel;
    const allEmpty =
      !ceacCompletedAt && !ceacNumber && !sanCompletedAt && !sanApprovalId && !riskLevel;
    // All-or-nothing: complete (normal) or empty (emergency). Partial is blocked.
    if (!allComplete && !allEmpty) {
      toast.error(t("workOrders.riskAssessmentRequired"));
      setRiskFocusSignal((n) => n + 1);
      return;
    }
    await submitWorkOrder.mutateAsync({
      woId: workOrder.wo_id,
      ceacCompletedAt,
      ceacNotes,
      sanCompletedAt,
      sanNotes,
      ceacNumber,
      sanApprovalId,
      riskLevel,
      // Emergency justification:
      //   null  → normal submit with data (clear any stale value).
      //   value → new emergency submit (from modal).
      //   undefined → Risk track already Emergency_Approved, re-submitting Socio only;
      //               useSubmitWorkOrder will skip writing the key, preserving DB value.
      emergencyJustification: !allEmpty
        ? null
        : workOrder.risk_status === "Emergency_Approved"
          ? undefined
          : (emergencyJustification ?? null),
      // Reset Risk track from Rejected → Pending so the Risk team gets a fresh review
      // signal. Approved/Emergency_Approved are preserved (independent tracks, A1).
      resetRiskToPending: workOrder.risk_status === "Rejected",
    });
    riskEditedRef.current = false;
  };

  const handleApprove = async () => {
    if (!workOrder || !staffRecord) return;
    await approveWorkOrder.mutateAsync({
      woId: workOrder.wo_id,
      staffId: staffRecord.staff_id,
    });
  };

  const handleApproveRisk = async () => {
    if (!workOrder) return;
    await approveRisk.mutateAsync({ woId: workOrder.wo_id });
  };

  // Emergency step 1: Riesgo (assistant).
  const handleApproveEmergencyReview = async () => {
    if (!workOrder) return;
    await approveEmergencyReview.mutateAsync({ woId: workOrder.wo_id });
  };

  // Emergency step 2: Socio de Riesgos (starts the deadline, closes the OT).
  const handleApproveEmergencyPartner = async () => {
    if (!workOrder) return;
    await approveEmergencyPartner.mutateAsync({ woId: workOrder.wo_id });
  };

  const handleRejectRisk = async (riskNotes: string | null) => {
    if (!workOrder) return;
    await rejectRisk.mutateAsync({ woId: workOrder.wo_id, riskNotes });
  };

  // Admin-only: revertir aprobaciones accidentales.
  const handleRevertSocio = async () => {
    if (!workOrder) return;
    await revertSocioApproval.mutateAsync({ woId: workOrder.wo_id });
  };

  const handleRevertRisk = async () => {
    if (!workOrder) return;
    await revertRiskApproval.mutateAsync({ woId: workOrder.wo_id });
  };

  const handleCompleteRisk = async (emergencyJustification?: string) => {
    if (!workOrder) return;
    const justification =
      typeof emergencyJustification === "string" ? emergencyJustification : undefined;
    await completeRiskAssessment.mutateAsync({
      woId: workOrder.wo_id,
      ceacCompletedAt,
      ceacNotes,
      sanCompletedAt,
      sanNotes,
      ceacNumber,
      sanApprovalId,
      riskLevel,
      emergencyJustification: justification,
      // FEAT 0602-135: reenvío tras RECHAZO de Riesgos de una OT ya cerrada → bajar el Socio a
      // Pending_Approval para que NO sea cargable hasta que Riesgos vuelva a aprobar. La
      // compleción de emergencia (risk no rechazado) no lo activa y sigue cargable.
      resetSocioToPending:
        workOrder.approval_status === "Approved" && workOrder.risk_status === "Rejected",
    });
    riskEditedRef.current = false;
  };

  const handleClearRiskData = () => {
    riskEditedRef.current = true;
    setCeacCompletedAt(null);
    setCeacNumber(null);
    setSanCompletedAt(null);
    setSanApprovalId(null);
    setRiskLevel(null);
  };

  const handleReject = () => {
    setShowRejectDialog(true);
  };

  const handleRejectConfirm = async () => {
    if (!workOrder) return;
    await rejectWorkOrder.mutateAsync({ woId: workOrder.wo_id, notes: rejectNotes });
    setShowRejectDialog(false);
    setRejectNotes("");
  };

  const handleUnsubmit = async () => {
    if (!workOrder) return;
    // 0923-196 (review iteración 3, R1-a): "Retirar" ahora puede dispararse en
    // corrección "en sitio" (Rejected, gastos/ajuste/plan de pagos editables). Sin
    // esto, el refetch que sigue a unsubmitWorkOrder re-hidrata esos campos desde la
    // BD (sin guard, a diferencia de riesgo/staffing) y descarta en silencio
    // cualquier edición local no guardada. Se persiste primero, mismo patrón que
    // handleSubmitForApproval.
    if (hasNonRiskDirty) {
      try {
        const persisted = await persistNonRiskChanges();
        if (!persisted) return;
      } catch (error) {
        // Error already toasted by the failing mutation's own onError; abort the withdrawal.
        return;
      }
    }
    await unsubmitWorkOrder.mutateAsync({
      woId: workOrder.wo_id,
      currentRiskStatus: workOrder.risk_status,
    });
  };

  const handleResync = async () => {
    // 1113-233: también isLocked — un modal abierto en Draft no debe confirmar si la OT ya se bloqueó.
    if (!workOrder || !linkedWorksheet || lockedByFinalized || isLocked) return;
    await resyncWorksheet.mutateAsync({
      worksheetId: linkedWorksheet.id,
      woId: workOrder.wo_id,
    });
    setShowResyncDialog(false);
  };

  const handleRiskAssessmentChange = (field: string, value: string | null) => {
    riskEditedRef.current = true;
    if (field === 'ceacCompletedAt') setCeacCompletedAt(value);
    else if (field === 'ceacNotes') setCeacNotes(value);
    else if (field === 'sanCompletedAt') setSanCompletedAt(value);
    else if (field === 'sanNotes') setSanNotes(value);
    else if (field === 'ceacNumber') setCeacNumber(value);
    else if (field === 'sanApprovalId') setSanApprovalId(value);
    else if (field === 'riskLevel') setRiskLevel(value);
  };

  if (isLoading) {
    return (
      <AppLayout title={t("entities.workOrder")} focusMode>
        <div className="space-y-6">
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-64 w-full" />
        </div>
      </AppLayout>
    );
  }

  if (!workOrder) {
    return (
      <AppLayout title={t("entities.workOrder")} focusMode>
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <h1 className="text-2xl font-semibold text-foreground">
            {t("authz.accessDenied.title", "Sin acceso")}
          </h1>
          <p className="max-w-md text-muted-foreground">
            {t(
              "authz.accessDenied.description",
              "No tienes permiso para ver esta sección. Si crees que es un error, contacta a un administrador.",
            )}
          </p>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout title={`${t("entities.workOrder")} - ${workOrder.engagement?.engagement_code || ""}`} focusMode>
      <div className="space-y-6">
        {/* Engagement Info + Estado/Moneda/Temporada/Pistas (0819-181: fusión de
            tarjetas — antes esta franja vivía duplicada en el header de
            WorkOrderForm). Izquierda: descripción del encargo + chip de Estado.
            Derecha: botones de hoja de trabajo (si aplica) / Moneda+Temporada /
            pista Socio+Riesgos (si hay algo decidido). */}
        <Card className="bg-muted/30">
          <CardContent className="py-4">
            <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
              <div>
                <p className="text-sm text-muted-foreground">{t("entities.engagement")}</p>
                <p className="font-semibold">
                  {workOrder.engagement?.engagement_code} - {workOrder.engagement?.engagement_name}
                </p>
                <p className="text-sm text-muted-foreground">{workOrder.engagement?.client?.client_legal_name}</p>
                <div className="mt-2">
                  <WorkOrderStatusBadge
                    approvalStatus={approvalStatus}
                    approvalSummary={classifyWorkOrderApproval(workOrder)}
                    isLocked={isLocked}
                    isDirty={isDirty}
                  />
                </div>
              </div>
              <div className="flex flex-col items-start md:items-end gap-2 shrink-0">
                {/* Show linked worksheet buttons if exists - always in same position */}
                {linkedWorksheet?.wo_id === workOrder.wo_id && (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowResyncDialog(true)}
                      disabled={isLocked || resyncWorksheet.isPending || isDeletingWorkOrder || currency === "USDT"}
                      className="gap-2 bg-info/10 hover:bg-info/20 text-info border-info/30"
                    >
                      <RefreshCw className={`h-4 w-4 ${resyncWorksheet.isPending ? "animate-spin" : ""}`} />
                      {t("workMatrix.resyncToWorkOrder")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => { allowNextNavigation(); navigate(`/worksheets/${linkedWorksheet.id}`); }}
                      className="gap-2 bg-primary/10 hover:bg-primary/20 text-primary border-primary/30"
                    >
                      <FileSpreadsheet className="h-4 w-4" />
                      {t("workMatrix.viewWorksheet")}
                    </Button>
                  </div>
                )}
                <div className="flex items-center gap-4 text-sm">
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">{t("workOrders.currency")}:</span>
                    <span className="font-semibold">{currency}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">{t("workOrders.season")}:</span>
                    <span className="font-semibold">
                      {seasonMode === "High" ? t("industry.high") : t("industry.low")}
                    </span>
                  </div>
                </div>
                <WorkOrderDeleteButton
                  workOrder={workOrder}
                  isDirty={isDirty}
                  disabled={isSubmitting || resyncWorksheet.isPending}
                  onDeletingChange={setIsDeletingWorkOrder}
                  onDeleted={handleWorkOrderDeleted}
                />
                <WorkOrderTrackStatus
                  approvalStatus={approvalStatus}
                  approvedAt={workOrder.approved_at}
                  riskStatus={workOrder.risk_status}
                  isAdministrative={isAdministrativeEngagement}
                  canRevert={isAdmin}
                  onRevertSocio={handleRevertSocio}
                  onRevertRisk={handleRevertRisk}
                  isSubmitting={isSubmitting}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* BUG 0817-178: aviso de solo lectura por encargo Finalizado. */}
        {lockedByFinalized && (
          <Alert>
            <AlertDescription>{t("engagement.finalizedNotice")}</AlertDescription>
          </Alert>
        )}

        {/* Work Order Form */}
        <WorkOrderForm
          currency={currency}
          seasonMode={seasonMode}
          approvalStatus={approvalStatus}
          approvedAt={workOrder.approved_at}
          adjustmentAmount={adjustmentAmount}
          taxRate={normalizeTaxRate(workOrder.tax_rate, taxRate)}
          budgetLines={budgetLines}
          expenseBudget={expenseBudget}
          isNew={false}
          isAdministrative={isAdministrativeEngagement}
          isDirty={isDirty}
          hasNonRiskDirty={hasNonRiskDirty}
          onCurrencyChange={setCurrency}
          onSeasonChange={setSeasonMode}
          onAdjustmentChange={setAdjustmentAmount}
          onBudgetLinesChange={setBudgetLines}
          onExpenseBudgetChange={setExpenseBudget}
          onSubmit={handleSubmit}
          onSubmitForApproval={handleSubmitForApproval}
          onApprove={handleApprove}
          onReject={handleReject}
          onUnsubmit={handleUnsubmit}
          // Vuelve A DONDE SE ENTRÓ, no siempre a la lista de OT: desde Cobranzas, Cancelar
          // tenía que devolver a Cobranzas, con su pestaña y sus filtros (que viven en la URL).
          // `location.key === "default"` es una pestaña abierta directamente en esta OT: ahí no
          // hay historial propio al que volver y la lista de OT es el destino razonable.
          onCancel={() => {
            allowNextNavigation();
            if (location.key !== "default") navigate(-1);
            else navigate("/work-orders");
          }}
          rejectionNote={workOrder?.notes ?? null}
          isLocked={isLocked}
          engagementFinalizedLock={lockedByFinalized}
          canApprove={canApprove}
          canApproveRisk={canApproveRisk}
          canSignEmergency={canSignEmergency}
          riskStatus={workOrder.risk_status}
          emergencyDeadlineAt={workOrder.emergency_deadline_at}
          emergencyReviewAt={workOrder.emergency_review_at}
          emergencyPartnerAt={workOrder.emergency_partner_at}
          emergencyJustification={workOrder.emergency_justification}
          onApproveRisk={handleApproveRisk}
          onRejectRisk={handleRejectRisk}
          onApproveEmergencyReview={handleApproveEmergencyReview}
          onApproveEmergencyPartner={handleApproveEmergencyPartner}
          // Riesgos solo lee los datos de riesgo: cargarlos, limpiarlos y reenviarlos es del
          // gerente del encargo. Sin estos callbacks WorkOrderForm deja los campos en lectura.
          onCompleteRisk={handleCompleteRisk}
          onClearRiskData={handleClearRiskData}
          riskNote={workOrder.risk_notes}
          canRevert={isAdmin}
          onRevertSocio={handleRevertSocio}
          onRevertRisk={handleRevertRisk}
          ceacCompletedAt={ceacCompletedAt}
          ceacNotes={ceacNotes}
          sanCompletedAt={sanCompletedAt}
          sanNotes={sanNotes}
          ceacNumber={ceacNumber}
          sanApprovalId={sanApprovalId}
          riskLevel={riskLevel}
          onRiskAssessmentChange={isAdministrativeEngagement ? undefined : handleRiskAssessmentChange}
          woId={workOrder.wo_id}
          paymentPlan={isAdministrativeEngagement ? null : paymentPlan}
          paymentInstallments={isAdministrativeEngagement ? [] : paymentInstallments}
          paymentExpenseRows={isAdministrativeEngagement ? [] : expenseRows}
          // Cobranzas Fase 7 (decisión Q24): facturar los gastos ejecutados es de
          // Contabilidad, y sólo con la OT aprobada — antes de aprobar no hay nada ejecutado.
          // El servidor lo verifica igual en create_expense_reimbursement_row().
          canBillExpenses={(isAdmin || isCollectionsRole) && approvalStatus === "Approved"}
          // Es el bypass de ADMIN para corregir fechas del plan fuera del flujo del gerente
          // (ver WorkOrderPaymentPlanSection, dateEditable). Antes miraba el permiso
          // work_order.payment_plan.approve, que también tienen Cobranzas, Gerente de
          // Contabilidad, socios, SQR y directores: con la OT en Borrador o Rechazada todos
          // ellos veían editables la fecha acordada y la moneda de cada cuota.
          isAdminDateEditable={(approvalStatus === "Draft" || approvalStatus === "Rejected") && isAdmin}
          // 0722-156b (Amendment 2026-09-07): Cobranza/Estado/TC por cuota son el registro de
          // lo que efectivamente pasa -- solo tiene sentido, y solo hay boton "Guardar" de
          // pagina, una vez que la OT esta Approved (antes de eso, define el "contrato":
          // TC de creacion, modo, dias, cuotas, fecha/porcentaje acordados).
          // Cobranzas Fase 1 (decision del operador Q58): el Gerente de Contabilidad
          // (accounting_manager) tiene EXACTAMENTE los mismos permisos de cobranza que el
          // Analista de Cobranzas (collections_analyst). Hasta ahora quedaba fuera de
          // esta condicion, asi que no podia facturar ni marcar cobrada ninguna cuota. La
          // policy RLS y el trigger de la base se abrieron al mismo par de roles via
          // is_collections_role().
          isStatusEditable={(isAdmin || isCollectionsRole) && approvalStatus === "Approved"}
          collectionsOnly={collectionsOnlyView}
          canWriteNotes={canWriteNotes}
          onNotesDirtyChange={setNotesDraftDirty}
          currentStaffId={staffRecord?.staff_id ?? null}
          isAdminViewer={isAdmin}
          // Facturar sin solicitud del gerente (docs/plan-facturar-sin-solicitud.md): Analista de Cobranzas y
          // Gerente de Contabilidad. El admin no lo necesita: factura directo (D6).
          canInvoiceWithoutRequest={!isAdmin && can("work_order.installment.invoice_without_request")}
          billingContext={{
            clientName: workOrder.engagement?.client?.client_legal_name ?? null,
            engagementCode: workOrder.engagement?.engagement_code ?? null,
          }}
          canEditPaymentPlan={canEditPaymentPlan}
          // MUST FIX review iteracion 3 #4: invoice_exchange_rate/payment_exchange_rate se
          // guardan directo en su propio onBlur (no via el flujo de pagina) -- si se cuentan
          // en esta comparacion, el propio tipeo del usuario en esos campos se refleja aca
          // (via onInstallmentsChange) antes de que el blur dispare el guard, bloqueando el
          // guardado que el guard deberia permitir. Ver isPaymentPlanRestDirty.
          isPaymentPlanDirty={
            isPaymentPlanRestDirty(paymentInstallments, originalInstallments, paymentPlan, originalPaymentPlan)
          }
          onPaymentPlanChange={isAdministrativeEngagement ? undefined : setPaymentPlan}
          onPaymentInstallmentsChange={isAdministrativeEngagement ? undefined : setPaymentInstallments}
          staffingRequirements={staffing}
          budgetLockedCategoryIds={budgetLockedCategoryIds}
          onStaffingRequirementsChange={handleStaffingRequirementsChange}
          staffingCategories={staffingCategories}
          activeSkills={activeSkills ?? []}
          staffingLoading={staffingLoading}
          staffingError={staffingIsError}
          staffingServiceResolved={staffingServiceResolved}
          staffingServiceId={engagementService?.practica_id ?? null}
          staffingFocusSignal={staffingFocusSignal}
          riskFocusSignal={riskFocusSignal}
          paymentFocusSignal={paymentFocusSignal}
          isSubmitting={isSubmitting}
        />
      </div>

      {/* Resync Confirmation Dialog */}
      <AlertDialog open={showResyncDialog} onOpenChange={setShowResyncDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("workMatrix.resyncConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("workMatrix.resyncConfirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction 
              onClick={handleResync}
              disabled={resyncWorksheet.isPending || isLocked}
            >
              {resyncWorksheet.isPending ? t("common.loading") : t("workMatrix.resyncToWorkOrder")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Rejection Note Dialog */}
      <AlertDialog open={showRejectDialog} onOpenChange={setShowRejectDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("workOrders.rejectDialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("workOrders.rejectDialogDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-4">
            <Textarea
              placeholder={t("workOrders.rejectNotePlaceholder")}
              value={rejectNotes}
              onChange={(e) => setRejectNotes(e.target.value)}
              rows={3}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setRejectNotes("")}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRejectConfirm}
              disabled={rejectWorkOrder.isPending}
              className="bg-destructive hover:bg-destructive/90"
            >
              {t("workOrders.rejectDialogConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <LeavePageDialog blocker={blocker} isDirty={isDirty} />
    </AppLayout>
  );
};

export default WorkOrderEdit;
