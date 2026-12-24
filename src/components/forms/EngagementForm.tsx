import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { format, startOfDay, isBefore } from "date-fns";
import { parseDateLocal } from "@/lib/timesheetUtils";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { LoadingButton } from "@/components/ui/loading-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Calendar } from "@/components/ui/calendar";
import { DateField } from "./DateField";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { EngagementCreatedDialog } from "@/components/forms/EngagementCreatedDialog";
import { StaffAssignmentsCard } from "@/components/engagements/StaffAssignmentsCard";
import { COVERAGE_ASSIGNMENTS_HASH } from "@/lib/notifications";
import { isSchedulerEnabled } from "@/lib/schedulerFeature";
import { TaxonomyCombobox, NO_APLICA_VALUE } from "@/components/forms/TaxonomyCombobox";
import { Engagement, useClientDirectory, useServices, useTaxonomies, useSocieties } from "@/hooks/useEmsData";
import { useEngagementTeamCandidates } from "@/hooks/useEngagementTeamCandidates";
import { useEngagementPendingLineApprovals } from "@/hooks/useEngagementPendingLineApprovals";
import { useAdministrativeInternalClients } from "@/hooks/useAdministrativeEngagements";
import {
  withSavedStaff,
  withSelfCandidate,
  type TeamCandidateOption,
} from "@/lib/engagementTeamCandidates";
import {
  resolveSelfAssignedTeamField,
  selfCandidateOption,
} from "@/lib/engagementSelfAssignment";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";
import { canCreateWorkOrderFor, canEditEngagement, canOverrideProfileScopeOnCreate, canWriteAdministrativeWork, isAdministrativeOnlyCreator, isNonClientFuncion } from "@/lib/engagementRoleAccess";
import { useHoursApproverCandidates } from "@/hooks/useHoursApproverCandidates";
import { isPartnerSigned, needsEngagementPartnerApproval } from "@/lib/engagementPartnerApproval";
import { EngagementPartnerApprovalCard } from "@/components/engagements/EngagementPartnerApprovalCard";
import {
  eligibleHoursApprovers,
  hoursApproverRolesWithCandidates,
  hoursApproversOfRole,
  roleOfHoursApprover,
} from "@/lib/hoursApproverCandidates";
import { useCreateEngagement, useUpdateEngagement, useDeleteEngagement } from "@/hooks/mutations";
import { Trash2, CalendarIcon, AlertCircle, ChevronsUpDown, Check, Upload, X, FileText } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { useAuthorization } from "@/hooks/useAuthorization";
import {
  ENGAGEMENT_STATES,
  engagementStateI18nKey,
  engagementStateBadgeClass,
  effectiveEngagementState,
  EngagementState,
} from "@/lib/engagementStatus";
import { getUpcomingClosingDates, getFiscalYearForDate } from "@/lib/fiscalCalculations";
import {
  buildEngagementNamePreview,
  buildEngagementNameSegments,
  ENGAGEMENT_NAME_DESCRIPTION_MAX_LENGTH,
  administrativeAreaOptions,
  buildEngagementName,
  engagementClientLabel,
  fixedAdministrativeArea,
  ENGAGEMENT_NAME_MAX_LENGTH,
  ENGAGEMENT_NAME_MANUAL_MIN_LENGTH,
  STRUCTURED_ADMINISTRATIVE_NAME_ENABLED,
  ENGAGEMENT_NAME_SEPARATOR,
  parseAdministrativeName,
} from "@/lib/engagementName";
import { clientNameWithSeq } from "@/lib/clientLabels";
import { ClientCombobox } from "@/components/clients/ClientCombobox";

interface StaffComboboxProps {
  label: string;
  required?: boolean;
  placeholder: string;
  searchPlaceholder: string;
  noResultsText: string;
  noAplicaText: string;
  options: { value: string; label: string }[];
  value: string | null;
  onChange: (value: string | null) => void;
  showNoAplica?: boolean;
  /**
   * BUG 0722-162 (review de Codex): se deshabilita mientras los candidatos no sean confiables
   * —refetch en background tras invalidar, error del RPC, o servicio del encargo sin resolver—
   * para que no se pueda elegir de un conjunto obsoleto. Se deshabilita el SELECTOR y no el
   * guardado: en edición, bloquear Guardar impediría editar el resto del encargo (nombre,
   * fechas, políticas), que no tiene nada que ver con el bloque Equipo.
   */
  // BUG 0810-172: los seis campos comparten este componente, pero solo `partner_id`/`manager_id`
  // reciben estas dos props — el resto las deja en undefined y se comporta igual que antes.
  disabled?: boolean;
  helperText?: string;
}

function StaffCombobox({
  label,
  required = false,
  placeholder,
  searchPlaceholder,
  noResultsText,
  noAplicaText,
  options = [],
  value,
  onChange,
  showNoAplica = true,
  helperText,
  disabled = false,
}: StaffComboboxProps) {
  const [open, setOpen] = useState(false);
  const selectedLabel = value ? options.find((o) => o.value === value)?.label : null;

  return (
    <FormItem>
      <FormLabel>
        {label}
        {required && <span className="text-destructive"> *</span>}
      </FormLabel>
      {/* BUG 0810-172: `open` se fuerza a false cuando el campo pasa a deshabilitado. Un botón
          disabled ya no dispara click, pero la clasificación del usuario puede resolverse MIENTRAS
          el popover está abierto — sin esto quedaría abierto y seleccionable sobre un campo
          bloqueado. */}
      <Popover open={disabled ? false : open} onOpenChange={disabled ? undefined : setOpen}>
        <PopoverTrigger asChild>
          <FormControl>
            <Button
              type="button"
              variant="outline"
              role="combobox"
              disabled={disabled}
              className={cn("w-full justify-between font-normal", !selectedLabel && "text-muted-foreground")}
            >
              {selectedLabel ?? placeholder}
              {/* 0722-157 (feedback): azul de acento para distinguir de un vistazo que este
                  control es un combobox de búsqueda (mismo tratamiento que TaxonomyCombobox). */}
              <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 text-info" />
            </Button>
          </FormControl>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
          <Command>
            <CommandInput placeholder={searchPlaceholder} />
            <CommandList>
              <CommandEmpty>{noResultsText}</CommandEmpty>
              <CommandGroup>
                {showNoAplica && (
                  <CommandItem
                    value="__no_aplica__"
                    onSelect={() => { onChange(null); setOpen(false); }}
                  >
                    <Check className={cn("mr-2 h-4 w-4", value === null ? "opacity-100" : "opacity-0")} />
                    {noAplicaText}
                  </CommandItem>
                )}
                {options.map((opt) => (
                  <CommandItem
                    key={opt.value}
                    value={opt.label}
                    onSelect={() => { onChange(opt.value); setOpen(false); }}
                  >
                    <Check className={cn("mr-2 h-4 w-4", value === opt.value ? "opacity-100" : "opacity-0")} />
                    {opt.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {helperText && <p className="text-xs text-muted-foreground">{helperText}</p>}
      <FormMessage />
    </FormItem>
  );
}

const suggestFiscalYear = (): number => {
  const now = new Date()
  return now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear()
}
const FISCAL_YEAR_START = 2025
const FISCAL_YEAR_LOOKAHEAD = 3

const FUNCION_LABEL_KEYS: Record<number, string> = {
  0: "engagement.funcion_adm",
  1: "engagement.funcion_cli",
  2: "engagement.funcion_cap",
  3: "engagement.funcion_calidad",
}
const FUNCION_CLIENTE = 1

const formSchema = z.object({
  // Nombre automático (src/lib/engagementName.ts): sin mínimo en Zod. Si falta un dato que lo
  // compone, el error sale en ese campo (onSubmit), no en el nombre, que no es editable.
  engagement_name: z.string().max(ENGAGEMENT_NAME_MAX_LENGTH),
  // Solo no-Cliente: texto que va al final del nombre automático ("… · Vacación"). No viaja al
  // backend por separado: forma parte de engagement_name. Sin max() en Zod: un nombre viejo de más
  // de 80 caracteres precargado aquí bloquearía el guardado aunque no se toque; el input limita lo
  // que se teclea y buildEngagementName corta a 80 lo que entra al nombre.
  name_description: z.string().optional(),
  // Solo Administrativa (funcion 0): área del nombre "ADM <ÁREA> <Descripción>" (GRAL, TH, …).
  // Capacitación y Control de Calidad tienen área fija (CAP, CC). Tampoco viaja al backend.
  name_area: z.string().optional(),
  anio_fiscal: z.number().int().min(2020).max(2100, "Invalid fiscal year").optional(),
  oficina:     z.number().int().min(0).max(2,   "Invalid office").optional(),
  practica:    z.number().int().min(0).max(9,   "Invalid practice").optional(),
  funcion:     z.number().int().min(0).max(3,   "Invalid function").optional(),
  taxonomy_id: z.string().optional(),
  // FEAT 0714-155: sociedad interna (firma) del encargo — optional at the Zod level;
  // required-in-creation is validated manually, mirroring oficina/practica/funcion.
  society_id:  z.string().optional(),
  client_id: z.string().min(1, "Client is required"),
  partner_id: z.string().optional(),
  manager_id: z.string().optional(),
  start_date: z.date({ required_error: "Start date is required" }),
  end_date: z.date({ required_error: "End date is required" }),
  status: z.string(),
  // FEAT 0602-135: override manual del estado del encargo. "auto" = derivado de la OT; "1".."9" = override.
  engagement_state_override: z.string().optional(),
  sqr_id: z.string().nullable().optional(),
  encargado_id: z.string().nullable().optional(),
  specialist_it_id: z.string().nullable().optional(),
  specialist_tax_id: z.string().nullable().optional(),
  closing_date_option: z.string().optional(), // "yyyy-MM-dd" of a standard close, or "Otro"
  closing_date_custom: z.date().optional(),
  // 2026-12-22 (Cobranzas): fecha del contrato, "yyyy-MM-dd" o "". Solo encargos Cliente; obligatoria al
  // crear (va con el contrato, que ya es obligatorio). Libre: sin minimo ni maximo.
  contract_date: z.string().optional(),
}).refine((data) => {
  if (data.start_date && data.end_date) {
    return data.end_date >= data.start_date;
  }
  return true;
}, {
  message: "End date must be on or after the start date",
  path: ["end_date"],
});

type FormData = z.infer<typeof formSchema>;

interface EngagementFormProps {
  engagement?: Engagement | null;
  administrativeMode?: boolean;
  // BUG 0922-195 (Defecto 2): cliente preseleccionado vía deep-link
  // (ClientEngagementsTable.tsx -> /engagements/new?client_id=...), hidratado una sola vez
  // en creación cuando el catálogo de clientes lo incluya — ver el efecto más abajo.
  initialClientId?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onCancel?: () => void;
  onSaveSuccess?: () => void;
  onGoToWorkMatrix?: (engagementId?: string) => void;
  // 1112-228: "Crear orden de trabajo" del modal de confirmación de un encargo administrativo.
  onCreateWorkOrder?: (engagementId?: string) => void;
}

/**
 * 0722-160 — `is_internal` y el override de año fiscal son clasificación del sistema en un
 * encargo administrativo, y por eso se DERIVAN (`effectiveIsInternal` / `effectiveOverride`) en
 * vez de escribirse sobre el estado: el trigger enforce_administrative_engagement_rules() fuerza
 * is_internal=true en la base y sus controles están deshabilitados.
 *
 * work_order_required/approval_required NO son eso: sus switches quedan habilitados para
 * administrativas y su texto de ayuda dice explícitamente que se pueden desactivar
 * ("desactívelo cuando no la necesite" / "desactívelo solo en encargos que no requieran
 * aprobación"). Review fix (Codex): forzarlos siempre los pisaba al EDITAR — el efecto de
 * hidratación siembra el valor guardado, eso resuelve `funcion`, isAdministrativeFunction pasa
 * a true y el efecto los devolvía a true; la política guardada se mostraba mal y cualquier
 * guardado ajeno la sobrescribía en silencio. Son valores por defecto del alta, nada más.
 */
export function shouldSeedAdministrativePolicyDefaults(
  isAdministrativeFunction: boolean,
  isEdit: boolean,
): boolean {
  return isAdministrativeFunction && !isEdit;
}

/**
 * Valores por defecto del alta administrativa (plan_v2 §3 de 0722-160). `activity_required` no
 * entra acá: se deriva de `funcion` en el payload de guardado.
 *
 * `workOrderRequired: true` desde 1110-220 plan_v3: el alta administrativa nace exigiendo OT aprobada
 * por el Socio (estado 1 Pendiente, sin horas hasta que la OT se aprueba). Es solo el valor inicial:
 * admin y Talento Humano ven el switch y lo apagan cuando el encargo no puede tener OT (N16). Antes
 * el valor era `false` porque hr_analyst no podía crear OTs; ahora crea las del encargo que crea.
 * `approvalRequired: true` es también solo el valor inicial: desde plan_v5 (reemplaza N15) admin y Talento
 * Humano pueden apagarlo al crear, y entonces el envío autoaprueba las líneas.
 */
/** NIT de Ruizmier Pelaez S.R.L.: único cliente interno que ofrece el alta no-Cliente. */
export const ADMINISTRATIVE_CREATE_CLIENT_NIT = "1006979026";

export const ADMINISTRATIVE_POLICY_DEFAULTS = {
  workOrderRequired: true,
  approvalRequired: true,
} as const;

export type CreatedWorkOrderAction = "create" | "blocked" | "none";

/**
 * 1112-228 — qué ofrece el modal de confirmación respecto de la OT de un encargo recién creado.
 * Espejo del filtro de elegibilidad de WorkOrderNew (activo, `canCreateWorkOrderFor`, "Requiere OT"
 * encendido en un no-Cliente): el botón solo aparece cuando `?engagement=` va a preseleccionar.
 * - "none": Cliente (sigue la Matriz de Trabajo) o no-Cliente con "Requiere OT" apagado (no lleva OT).
 * - "create": quien creó el encargo puede crear su OT.
 * - "blocked": la OT es obligatoria pero este usuario no puede crearla (p. ej. TH en Control de Calidad).
 * El encargo aún no tiene OT y `created_by_staff_id` lo fija el trigger con get_my_staff_id(), así
 * que el creador es el usuario actual.
 */
export function resolveCreatedWorkOrderAction(input: {
  funcion: number | null | undefined;
  workOrderRequired: boolean;
  status: string | null | undefined;
  canCreateWorkOrder: boolean;
  roleKey: string | null | undefined;
  myStaffId: string | null | undefined;
  managerId: string | null | undefined;
}): CreatedWorkOrderAction {
  if (!isNonClientFuncion(input.funcion)) return "none";
  if (!input.workOrderRequired) return "none";
  const eligible =
    input.status === "active" &&
    input.canCreateWorkOrder &&
    canCreateWorkOrderFor({
      roleKey: input.roleKey,
      myStaffId: input.myStaffId,
      engagement: {
        funcion: input.funcion ?? null,
        manager_id: input.managerId ?? null,
        created_by_staff_id: input.myStaffId ?? null,
      },
    });
  return eligible ? "create" : "blocked";
}

export function EngagementForm({ engagement, administrativeMode = false, initialClientId, onDirtyChange, onCancel, onSaveSuccess, onGoToWorkMatrix, onCreateWorkOrder }: EngagementFormProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // `isAdmin` ya NO sale del enum legacy: se deriva de `role_key`, que es la
  // autoridad del motor de autorización. Los 12 gates de solo-admin de este
  // archivo (selección de servicio, override de año fiscal, piso de fecha de
  // inicio, práctica por defecto, bloques de UI) quedan cubiertos con este único
  // cambio, sin tocar cada sitio.
  //
  // Este archivo ya NO usa el enum legacy: todo sale de `role_key` y de los
  // permisos. El toggle de congelamiento del Gerente (`isManager`) se eliminó
  // (0722-157); el estado "Congelado" se retiró del sistema (0817-179).
  const { can, scope, roleKey, isLoading: roleLoading, isFetching: roleFetching, isError: roleError } = useAuthorization();
  const isAdmin = roleKey === "admin";
  // BUG 0817-180: Super Admin (role_key admin) y Senior Partner eligen sociedad/practica/oficina
  // libres al crear; el resto queda clasificado por su ficha. Espejo exacto del trigger de BD
  // `enforce_engagement_profile_scope` — si se toca uno, tocar el otro.
  const canChooseProfileScopeFreely = roleKey === "admin" || roleKey === "senior_partner";
  const isEdit = !!engagement;
  useEffect(() => {
    // El aviso "Posiciones por cubrir" abre la ficha con `#asignaciones` para caer donde se cubren. Se lee de
    // `window.location` y no de `useLocation()`: la ficha se monta ya con el hash puesto, y asi no exige un Router.
    if (!isEdit || window.location.hash !== COVERAGE_ASSIGNMENTS_HASH) return;
    // Un respiro para que la tarjeta pinte su contenido antes de desplazar.
    const timer = window.setTimeout(() => {
      document.getElementById("asignaciones")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [isEdit]);
  // 1116-238: en el ALTA administrativa (Administrativa/Capacitación) Talento Humano también elige
  // sociedad (vía cliente interno), práctica y oficina. A diferencia de admin, sigue necesitando la
  // ficha completa (`canChooseProfileScopeFreely` sigue gobernando carga/error/ficha incompleta) y
  // práctica/oficina se siguen precargando desde la ficha como valor inicial editable. En edición
  // no aplica: la sociedad solo la cambia admin y oficina/práctica son inmutables. Espejo del
  // trigger `enforce_engagement_profile_scope`.
  const hrProfileOverride = canOverrideProfileScopeOnCreate(roleKey, { isEdit, administrativeMode });
  const profileScopeEditable = canChooseProfileScopeFreely || hrProfileOverride;
  // Función: por default todo creador queda fijo en Cliente (no elige). Solo Admin y Talento
  // Humano (Gerente/Analista) eligen las 4 — TH crea encargos Administrativa/Capacitación para
  // el personal, así que necesita el mismo control total que Admin en este campo.
  const canChooseFuncionFreely = roleKey === "admin" || roleKey === "hr_manager" || roleKey === "hr_analyst";
  // Al editar, el guardado exige poder editar ESTE encargo (`canEditThisEngagement`, más abajo,
  // tras resolver la ficha del usuario); al crear, la ruta ya gatea engagement.create.
  // BUG 0828-185 (plan_v2 §c.3): esta pantalla se llega vía la ruta /engagements/:id, gateada
  // solo por engagement.read -- un caller sin engagement.update (p.ej. quien ve el encargo por
  // own_society/own_management del nuevo portafolio) hasta ahora veía todos los campos
  // interactivamente editables pese a no tener botón de Guardar. `readOnly` deshabilita los
  // campos del encargo y del bloque Equipo y muestra un aviso explícito; Cancelar, la descarga
  // del contrato autorizada y StaffAssignmentsCard (autorización propia del Scheduler) siguen
  // intactos. Equivale a `!canSave` (canSave ya es exactamente `can("engagement.update")` en
  // edición) -- se deriva aparte por trazabilidad con la decisión del operador.
  // 1110-220 (D8): `readOnly`/`canSave`/`canEditClosing` se definen más abajo con
  // `canEditThisEngagement`, que necesita el staff_id del usuario.
  // BUG #0604-143: closing date (and the FY it derives) may be edited by Admin/Gerente/Socio/Director;
  // oficina/practica/funcion/engagement_code remain fully immutable after create.
  // BUG 0817-180: sociedad se suma a la lista de campos con edición restringida tras la creación
  // (solo Admin, ver el Select de society_id más abajo) — oficina/práctica siguen sin excepción
  // de rol, ahora también reforzado por el trigger de BD `enforce_engagement_profile_scope`.
  // Editar la fecha de cierre es parte de editar el encargo, así que se decide por
  // el mismo permiso que habilita el guardado (`canSave`, más abajo). Antes era una
  // banda del enum legacy (admin||manager||partner||director), que habilitaba el
  // campo a roles sin `engagement.update`: veían el campo editable y después no
  // tenían botón de guardar. No cambia lo que nadie PUEDE hacer — solo deja de
  // ofrecer una edición que no se puede persistir.
  // FEAT 0602-135: control del estado del encargo, ahora en el encabezado de "Información
  // Básica" — Admin edita con <Select> (los 8 estados + "Automático"); el resto ve un badge
  // de solo lectura (0722-157: se retira el toggle de congelar/descongelar del Gerente).
  const savedEffectiveState = engagement
    ? effectiveEngagementState(engagement, engagement.work_order)
    : null;
  // Decisión A: en estados terminales (6 Cancelado, 7 Finalizado) NO se
  // editan las fechas. Excepción: el Admin sí (necesario para reabrir un Finalizado extendiendo la
  // fecha fin — Política 6, Opción 1).
  const datesLockedByState =
    isEdit &&
    !isAdmin &&
    (savedEffectiveState === EngagementState.Cancelado ||
      savedEffectiveState === EngagementState.Finalizado);

  // B3c (RLS de clients): el selector de cliente usa el directorio (nombre y estado de todos los
  // clientes), no la tabla. Con la RLS activa, un gerente solo ve en `clients` los de sus encargos y
  // no podría crear un encargo para otro cliente existente; hr_manager/hr_analyst (sin client.read)
  // no verían ninguno.
  const { data: clients, isError: clientsError } = useClientDirectory();
  // Review fix (Codex): hr_manager/hr_analyst have engagement.create but not client.read, so
  // `clients` (tabla) devolvía nada para ellos. This narrow RPC exposes only the two controlled
  // internal clients regardless of client.read — see administrativeClientOptions below.
  const { data: administrativeInternalClients } = useAdministrativeInternalClients();
  const { data: allServices, isLoading: servicesLoading, isFetching: servicesFetching, isError: servicesError } = useServices();
  const { data: allTaxonomies } = useTaxonomies();
  const { data: societies, isLoading: societiesLoading, isFetching: societiesFetching, isError: societiesError } = useSocieties();
  // BUG 0722-162: los seis selectores del bloque Equipo se alimentan de `role_key`, no de la
  // categoría del personal. `useCategoryStaff` ya no se usa acá (sus otros cuatro consumidores
  // —Engagements, SchedulerL1, WorkOrders, ClientEngagementsTable— quedan intactos).
  const {
    partnerDirectorOptions,
    managerRoleOptions,
    encargadoOptions,
    specialistItOptions,
    specialistTaxOptions,
    isFetching: teamCandidatesFetching,
    isError: teamCandidatesError,
  } = useEngagementTeamCandidates();
  const { staffRecord, isLoading: currentStaffLoading, isFetching: currentStaffFetching, isError: currentStaffError } = useCurrentStaff();

  // 1110-220 (D8): `can("engagement.update")` ignora el alcance. Con `assigned_engagements` la base
  // solo deja guardar al creador, al Gerente/Socio asignado o (no-Cliente) a los editores
  // administrativos; sin este espejo, quien ve el encargo por otro camino (p. ej. Riesgos, que lee
  // toda la firma, o Contabilidad, toda su sociedad) lo veía editable y el guardado fallaba por RLS.
  // Fail-closed mientras la ficha carga.
  // 1110-220 plan_v5 (Q4/Q5, §6.6): un no-Cliente ya aprobado por el Socio (OT aprobada, o firma del encargo sin OT)
  // no se modifica; solo admin, con un aviso. Espejo del trigger enforce_engagement_partner_approval.
  const signedByPartner = !!engagement && isPartnerSigned(engagement, engagement.work_order);
  const lockedBySignature = signedByPartner && !isAdmin;
  // BUG 0817-178: un encargo 7 Finalizado es de solo lectura para todos menos el admin (que puede
  // reabrirlo extendiendo la fecha fin). Espejo del trigger block_finalized_engagement_edit.
  // Fail-closed mientras carga el rol: roleKey undefined => isAdmin false => bloqueado.
  const isFinalized = savedEffectiveState === EngagementState.Finalizado;
  const lockedByFinalized = isEdit && isFinalized && !isAdmin;
  const canEditThisEngagement = !!engagement && !lockedBySignature && !lockedByFinalized && canEditEngagement({
    can,
    scope,
    roleKey,
    myStaffId: staffRecord?.staff_id ?? null,
    engagement,
  });
  const canSave = !isEdit || canEditThisEngagement;
  const readOnly = isEdit && !canEditThisEngagement;
  // En creación conserva la regla previa (el permiso): `canEditClosing` también decide si el alta
  // persiste la fecha de cierre.
  const canEditClosing = isEdit ? canEditThisEngagement : can("engagement.update");

  // ── BUG 0817-180: sociedad/práctica/oficina derivadas de la ficha del creador restringido ────
  //
  // Espejo de `enforce_engagement_profile_scope` en BD: para todo role_key distinto de
  // admin/senior_partner, estos tres campos NO son una elección — se derivan de
  // staff.society_id/practica_id/city, tal cual estén (incluida una práctica Firmwide si así
  // está la ficha, decisión del operador OQ5). `undefined` cuando la ficha o el catálogo no
  // resuelven (fail-closed): nunca se inventa un valor.
  const derivedSocietyId = staffRecord?.society_id ?? undefined;
  const derivedOficina = useMemo<number | undefined>(() => {
    if (staffRecord?.city === "La Paz") return 1;
    if (staffRecord?.city === "Santa Cruz") return 2;
    return undefined;
  }, [staffRecord?.city]);
  const derivedPractica = useMemo<number | undefined>(
    () =>
      (allServices ?? []).find(
        (s) => s.practica_id === staffRecord?.practica_id && s.is_active
      )?.code,
    [allServices, staffRecord?.practica_id]
  );
  // Ventana de carga propia de la tríada (distinta de `classificationPending` de más abajo, que
  // gobierna el bloque Equipo): además del rol/ficha, `derivedPractica` depende del catálogo de
  // servicios — sin esperarlo, un catálogo aún cargando se leería como "práctica no resoluble" y
  // bloquearía a un creador con ficha completa.
  //
  // Review de Codex (0817-180, 2026-08-28): `isLoading` no alcanza — con datos en cache, TanStack
  // devuelve `isLoading: false` y refetchea por detrás (p.ej. tras `useUpdateStaff` invalidando
  // `current_staff`), así que la tríada se sembraría con la ficha VIEJA y el trigger de BD
  // rechazaría el submit. Se suma `isFetching` de los tres hooks, mismo criterio ya aplicado en
  // `useEngagementTeamCandidates` para el bloque Equipo (0722-162).
  // BUG 0922-195 (Defecto 1): se suma la carga de useSocieties() — antes su ausencia acá dejaba
  // que el efecto de siembra de más abajo escribiera society_id en el formulario antes de que el
  // catálogo tuviera el <SelectItem> correspondiente, y Radix lo silenciaba a vacío (mismo gotcha
  // ya documentado en EngagementForm.society.test.tsx / EngagementForm.code-generation.test.tsx).
  const profileLoading =
    !isEdit &&
    !canChooseProfileScopeFreely &&
    (roleLoading || currentStaffLoading || servicesLoading || societiesLoading ||
      roleFetching || currentStaffFetching || servicesFetching || societiesFetching);
  // Review de Codex (0817-180, 2026-08-28): un error de red/servidor en cualquiera de las tres
  // queries (agotado el `retry: 1` global, sin refetch automático — `App.tsx`) deja los derivados
  // en `undefined`, indistinguible de una ficha real incompleta. Se separa para no decirle al
  // usuario "te falta un dato en tu ficha" cuando en realidad fue un fallo de carga — mismo
  // criterio que `teamCandidatesError` para el bloque Equipo.
  // BUG 0922-195 (review H3, chatgpt-codex-connector): faltaba `societiesError` acá — `profileLoading`
  // ya sumaba societiesLoading/societiesFetching, pero un fallo real de useSocieties() (no "sigue
  // cargando") dejaba profileError en false, y como derivedSocietyId sale de staffRecord (no del
  // catálogo), missingProfileFields tampoco lo detectaba: profileBlocksCreation quedaba en false y
  // Guardar se habilitaba con Sociedad vacía/deshabilitada y sin ningún aviso.
  // BUG 0922-195 (review H8, greptile): `isError` de TanStack Query no implica "sin catálogo
  // utilizable" — el reducer del caso 'error' (query-core/src/query.ts) deja `status: 'error'` SIN
  // tocar `data`, así que un refresco en segundo plano fallido deja `societiesError: true` con
  // `societies` todavía poblado de la carga anterior. Por eso, a diferencia de
  // roleError/currentStaffError/servicesError (preexistentes de BUG 0817-180, fuera de alcance acá
  // — mismo criterio que H6), `societiesError` solo bloquea si además no hay catálogo utilizable.
  const profileError =
    !isEdit &&
    !canChooseProfileScopeFreely &&
    (roleError || currentStaffError || servicesError || (societiesError && societies === undefined));
  // BUG 0922-195 (review H2, chatgpt-codex-connector): en edición, el gate del populate effect de
  // más abajo espera a `clients`/`allServices`/`societies` (evita el mismo race del catálogo que
  // Defecto 1), pero un fallo real de red (agotado el `retry: 1` global, sin refetch automático —
  // App.tsx) deja cualquiera de los tres en `undefined` para siempre, indistinguible de "sigue
  // cargando": el effect nunca corre, `engagementLoaded` nunca pasa a true, y Guardar queda
  // deshabilitado sin ninguna explicación. Sin el guard `!isEdit` a propósito — mismo criterio que
  // `teamCandidatesError` (arriba): un fallo de catálogo importa igual o más en edición, donde el
  // formulario entero queda sin poblar.
  // BUG 0922-195 (review H4): se suma `clientsError` — H2 solo cubría services/societies y dejaba
  // el mismo síntoma (formulario congelado sin aviso) si la que fallaba era useClients(), otro
  // prerequisito del mismo populate effect y del mismo guard de Guardar.
  // BUG 0922-195 (review H10, chatgpt-codex-connector): mismo criterio que H8 (profileError) —
  // `isError` no implica "sin catálogo utilizable" (TanStack Query conserva `data` de la última
  // carga exitosa aunque un refresco en segundo plano falle, ver query-core/src/query.ts). El gate
  // del populate effect de abajo no revisa estos flags de error, así que si el catálogo sigue en
  // caché la hidratación funciona igual y Guardar se habilita — pero este Alert se mostraba de
  // todas formas, por revisar solo el error sin considerar si el dato está disponible.
  // BUG 0922-195 (review H11, greptile): `=== undefined` no cubre un catálogo cacheado como array
  // vacío (`[]`) — un refresco fallido con `[]` en caché ocultaba el aviso pese a que el campo
  // dependiente no tiene ninguna opción seleccionable. `!x?.length` cubre ambos casos.
  const engagementCatalogError =
    isEdit &&
    ((clientsError && !clients?.length) ||
      (servicesError && !allServices?.length) ||
      (societiesError && !societies?.length));
  const missingProfileFields: string[] = [];
  if (!isEdit && !canChooseProfileScopeFreely && !profileLoading && !profileError) {
    if (!staffRecord?.staff_id) {
      missingProfileFields.push(t("engagement.profileMissingStaff"));
    } else {
      if (derivedSocietyId == null) missingProfileFields.push(t("engagement.society"));
      if (derivedOficina == null) missingProfileFields.push(t("engagement.oficina"));
      if (derivedPractica == null) missingProfileFields.push(t("engagement.practica"));
    }
  }
  // Fail-closed: durante la carga tampoco se permite enviar, aunque todavía no se afirme qué
  // falta (evita el Alert parpadeando falso mientras el catálogo/ficha resuelven).
  const profileBlocksCreation =
    !isEdit &&
    !canChooseProfileScopeFreely &&
    (profileLoading || profileError || missingProfileFields.length > 0);

  // ── BUG 0810-172: autoasignación y bloqueo del Socio/Director o Gerente en CREACIÓN ─────────
  //
  // El discriminador es `role_key`, no la categoría del personal — ver el comentario de cabecera
  // de src/lib/engagementSelfAssignment.ts, donde está la evidencia que descartó las tres
  // variantes de "categoría". El guard de BD (trigger `trg_engagements_creator_team`) espeja
  // exactamente este mapa, así que la UI muestra siempre lo que el backend va a persistir.
  const classificationPending = roleLoading || currentStaffLoading;
  const selfAssignedField = resolveSelfAssignedTeamField({
    isEdit,
    isAdmin,
    classificationPending,
    roleKey,
    hasStaffRecord: !!staffRecord?.staff_id,
  });
  const selfOption = useMemo(
    () => (selfAssignedField ? selfCandidateOption(staffRecord) : null),
    // Depende de primitivos y no del objeto `staffRecord`: react-query devuelve una referencia
    // nueva en cada refetch, y un memo inestable acá se propagaría a los memos de opciones y de
    // ahí al efecto de siembra (loop de re-render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selfAssignedField, staffRecord?.staff_id, staffRecord?.first_name, staffRecord?.last_name]
  );
  const partnerLocked = selfAssignedField === "partner_id";
  const managerLocked = selfAssignedField === "manager_id";
  // Ventana de clasificación: mientras no se sepa el rol, los DOS campos quedan deshabilitados en
  // creación. Si no, el usuario podría elegir un Gerente y verlo sobrescrito al resolverse su
  // propio rol. Si la consulta falla, `isLoading` pasa a false y los campos se desbloquean: nunca
  // queda un bloqueo permanente.
  const teamLockPending = !isEdit && classificationPending;

  const activeServiceOptions = useMemo(
    () => (allServices ?? []).filter((s) => s.is_active || s.code === engagement?.practica),
    [allServices, engagement?.practica]
  );

  // BUG 0817-180: en creación, práctica queda libre solo para admin/senior_partner (espejo del
  // guard de BD) y, desde 1116-238, para Talento Humano en el alta administrativa; en edición
  // sigue inmutable para todos (sin cambios).
  const serviceSelectDisabled = isEdit || !profileScopeEditable;

  const activeTaxonomyOptions = useMemo(
    () =>
      (allTaxonomies ?? [])
        .filter((tx) => tx.is_active || tx.taxonomy_id === engagement?.taxonomy_id)
        // 0722-157 (feedback): ordenar por nombre (A-Z), no por código.
        .sort((a, b) => a.name.localeCompare(b.name)),
    [allTaxonomies, engagement?.taxonomy_id]
  );

  const serviceNameByCode = useMemo(() => {
    const map: Record<number, string> = {};
    (allServices ?? []).forEach((s) => { map[s.code] = s.name; });
    return map;
  }, [allServices]);
  const createMutation = useCreateEngagement();
  const updateMutation = useUpdateEngagement();
  const deleteMutation = useDeleteEngagement();

  // BUG #0625-151: contrato escaneado — solo se sube en modo creación, antes de guardar el
  // encargo (permite cancelar/reseleccionar con el botón X). No se edita/reemplaza en isEdit.
  const contractFileInputRef = useRef<HTMLInputElement>(null);
  const [contractFilePath, setContractFilePath] = useState<string | null>(null);
  const [contractFileName, setContractFileName] = useState<string | null>(null);
  const [contractUploading, setContractUploading] = useState(false);
  const [contractProgress, setContractProgress] = useState(0);
  const [contractError, setContractError] = useState<string | null>(null);
  const [downloadingContract, setDownloadingContract] = useState(false);

  // BUG 0922-195 (review H1, greptile): un cliente INACTIVO sigue siendo alcanzable por el
  // deep-link "Nuevo Encargo" (ClientEngagementsTable.tsx solo lo gatea por engagement.create,
  // no por is_active), y el efecto de hidratación de más abajo busca en `clients` sin filtrar —
  // si ese cliente no aparece aquí, Radix no tiene <SelectItem> que empareje el value sembrado y
  // lo silencia a vacío (operador: debe autocompletarse igual, editable a mano).
  const clientOptions = useMemo(
    () =>
      clients?.filter(
        c => c.is_active || c.client_id === engagement?.client_id || c.client_id === initialClientId
      ) ?? [],
    [clients, engagement?.client_id, initialClientId]
  );

  // FEAT 0714-155 (review fix): unlike clients/taxonomies (fetched in full, filtered
  // client-side), useSocieties() filters is_active=true server-side — reused as-is per
  // plan (no crear hook nuevo). Filtering that already-active-only list can never surface
  // a historical (now-inactive) sociedad, so it's merged in explicitly from the engagement
  // embed instead, keeping the same "stay visible when editing" guarantee as the siblings.
  const societyOptions = useMemo(() => {
    const active = societies ?? [];
    const historicalSociety = engagement?.society;
    if (historicalSociety && !active.some(s => s.society_id === historicalSociety.society_id)) {
      return [...active, historicalSociety];
    }
    return active;
  }, [societies, engagement?.society]);

  const initializedEngagementIdRef = useRef<string | null>(null);
  // BUG 0922-195 (Defecto 2): siembra el `client_id` del deep-link una sola vez por montaje —
  // igual criterio de "ref de inicialización" que `initializedEngagementIdRef`, no `isDirty`.
  const initialClientHydratedRef = useRef(false);

  // NOTA (BUG 0722-162, actualizado 0817-180): el aviso de personal faltante del bloque Equipo se
  // calcula MÁS ABAJO, después de los memos de opciones de cada campo — ya no hay filtro por
  // servicio que aplicarles (eliminado en 0817-180), pero el aviso sigue necesitando las listas
  // YA RESUELTAS. Ver el bloque "aviso de personal faltante" junto a `partnerFieldOptions`.

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      engagement_name: "",
      name_description: "",
      name_area: "",
      anio_fiscal: suggestFiscalYear(),
      oficina: undefined,
      practica: undefined,
      funcion: undefined,
      taxonomy_id: undefined,
      society_id: undefined,
      client_id: "",
      partner_id: "",
      manager_id: "",
      status: "active",
      engagement_state_override: "auto",
      sqr_id: null,
      encargado_id: null,
      specialist_it_id: null,
      specialist_tax_id: null,
      closing_date_option: undefined,
      closing_date_custom: undefined,
      contract_date: "",
      // BUG #0602-134: suggest today (≈ future created_at) as the default start date on create
      start_date: engagement ? undefined : startOfDay(new Date()),
    },
  });

  const selectedFuncion = form.watch("funcion");
  const selectedClientId = form.watch("client_id");
  // 1028-211: un encargo solo se crea sobre un cliente activo (el backend lo exige:
  // trg_engagements_enforce_client_active). El inactivo que llega por deep-link sigue visible en el
  // selector, rotulado "(Inactivo)", para que se vea cuál es; lo que se corta es el guardado. En edición
  // se permite seguir con el cliente del encargo aunque se haya inactivado después.
  const selectedClientInactive = useMemo(() => {
    if (!selectedClientId) return false;
    if (isEdit && selectedClientId === engagement?.client_id) return false;
    const option = clients?.find((c) => c.client_id === selectedClientId);
    return option ? !option.is_active : false;
  }, [clients, engagement?.client_id, isEdit, selectedClientId]);
  const selectedSocietyId = form.watch("society_id");
  const isAdministrativeFunction = selectedFuncion != null && selectedFuncion !== FUNCION_CLIENTE;
  const administrativeSocietyIdByNit = useMemo<Record<string, string | undefined>>(() => ({
    "1006979026": societyOptions.find((society) => society.name === "Ruizmier Pelaez S.R.L.")?.society_id,
    "184046021": societyOptions.find((society) => society.name === "Ruizmier Jauregui S.R.L.")?.society_id,
  }), [societyOptions]);
  const administrativeClientOptions = useMemo(
    () => {
      // Sourced from the narrow list_administrative_internal_clients() RPC, not clientOptions:
      // hr_manager/hr_analyst have engagement.create but not client.read, so clientOptions (RLS
      // on the full `clients` table) is empty for them and they'd never be able to select the
      // required internal client. The RPC only ever returns the two controlled clients, gated on
      // engagement.create instead.
      const allInternalClients = administrativeInternalClients ?? [];
      // Review fix (Codex): enforce_engagement_profile_scope() pins a NEW engagement's
      // society_id to the creator's own staff.society_id for every non-admin/senior_partner
      // role. Offering both internal clients (and therefore both societies) to a creator who
      // can only ever save one of them lets the enabled selector offer a choice that always
      // fails at submit with a generic FORBIDDEN. Admin/senior_partner already choose society
      // freely everywhere else in this form, so they keep both.
      //
      // Review fix (Codex, 2da vuelta): el filtro corre igual en EDICIÓN. El selector de
      // cliente sólo se deshabilita por `readOnly`, así que un hr_manager/hr_analyst puede
      // cambiarlo — pero su selector de sociedad está deshabilitado (`isEdit ? !isAdmin`) y
      // `society_id` no viaja en el payload salvo para Admin (0722-157), y el efecto que
      // deriva la sociedad del cliente no corre en edición. La sociedad guardada NO se mueve,
      // así que ofrecer el cliente interno de la OTRA sociedad es ofrecer una opción que
      // enforce_administrative_engagement_rules() rechaza siempre — el mismo defecto que el
      // párrafo de arriba arregló para el alta.
      //
      // La sociedad de referencia sale del formulario, no de la ficha del editor: en el alta
      // el efecto de más abajo la siembra desde `derivedSocietyId`, pero en edición es la del
      // ENCARGO, que puede no coincidir con la del staff que lo edita (un Admin pudo moverla
      // con 0722-157, o la ficha del editor pudo cambiar de sociedad después).
      //
      // 1116-238: en el ALTA, Talento Humano elige también el cliente interno de la otra sociedad
      // (`profileScopeEditable`); en edición `hrProfileOverride` es false y el filtro sigue igual.
      //
      // Ajuste administrativas (2026-12-07): en el ALTA se ofrece solo Ruizmier Pelaez, para
      // todos los roles, para no confundir. Es una restricción solo de front: la base sigue
      // aceptando Jauregui. Alcanza porque solo admin y Talento Humano crean no-Cliente y ambos
      // eligen sociedad en el alta (enforce_engagement_profile_scope / 1116-238). En edición no
      // cambia: TH no puede mover la sociedad y el trigger rechazaría el cambio de cliente.
      const scopedSocietyId = isEdit ? selectedSocietyId : derivedSocietyId;
      const controlledClients = !isEdit
        ? allInternalClients.filter((client) => client.unique_tax_id === ADMINISTRATIVE_CREATE_CLIENT_NIT)
        : (!profileScopeEditable && scopedSocietyId)
          ? allInternalClients.filter((client) => administrativeSocietyIdByNit[client.unique_tax_id] === scopedSocietyId)
          : allInternalClients;
      // Historical administrative engagements remain editable. Their existing client
      // stays visible, but the selector offers only the controlled internal clients
      // for any new choice; the database trigger enforces that transition.
      const historicalClient = isEdit && selectedClientId
        ? clientOptions.find((client) => client.client_id === selectedClientId)
        : undefined;
      return historicalClient && !controlledClients.some((client) => client.client_id === historicalClient.client_id)
        ? [...controlledClients, historicalClient]
        : controlledClients;
    },
    [administrativeInternalClients, administrativeSocietyIdByNit, profileScopeEditable, clientOptions, derivedSocietyId, isEdit, selectedClientId, selectedSocietyId]
  );
  const internalClientIds = useMemo(
    () => new Set((administrativeInternalClients ?? []).map((client) => client.client_id)),
    [administrativeInternalClients]
  );
  // El NIT sale de la RPC de clientes internos por client_id, no del elemento de la lista: con la
  // RLS de clients (B3c) el cliente histórico que `clientOptions` agrega en edición viene del directorio
  // (sin NIT). Para un cliente interno filtrado por sociedad el resultado es el mismo que antes
  // (su NIT está en la RPC); para uno no interno sigue siendo undefined, como antes.
  const administrativeSocietyIdByClientId = useMemo(() => {
    const nitByClientId = new Map((administrativeInternalClients ?? []).map((c) => [c.client_id, c.unique_tax_id]));
    return new Map(
      administrativeClientOptions.map((client) => [
        client.client_id,
        administrativeSocietyIdByNit[nitByClientId.get(client.client_id) ?? ""],
      ]),
    );
  }, [administrativeClientOptions, administrativeInternalClients, administrativeSocietyIdByNit]);
  // La sociedad se deriva del cliente administrativo elegido. No se filtra la
  // lista por la sociedad actual: hacerlo deja visible solamente el cliente ya
  // seleccionado e impide cambiar a la otra sociedad.
  const visibleClientOptions = isAdministrativeFunction ? administrativeClientOptions : clientOptions;
  // 1028-211: la razón social puede repetirse (ETL 02). Los homónimos llevan su número correlativo
  // (#1, #2…), que calcula la vista clients_directory sobre toda la firma: el mismo cliente tiene el
  // mismo número en todas las pantallas. Los clientes internos del modo administrativo vienen de otra
  // RPC, sin número (son dos y de nombre distinto).
  const homonymSeqOf = (client: object): number | null =>
    (client as { homonym_seq?: number | null }).homonym_seq ?? null;

  // BUG #0603-140: data assigned by the server, shown in a confirmation modal after create
  const [createdInfo, setCreatedInfo] = useState<{
    code: string;
    name: string;
    clientName: string;
    anioFiscal: number;
    service: string;
    funcion: string;
    status: string;
    society: string;
    engagementId: string;
    // 0722-157 (feedback): "Ir a Matriz de Trabajo" solo tiene sentido para encargos de
    // Cliente — Administrativa/Capacitación/Control de Calidad no presupuestan horas ahí.
    isCliente: boolean;
    // 1112-228: acción de OT para encargos no-Cliente (ver resolveCreatedWorkOrderAction).
    workOrderAction: CreatedWorkOrderAction;
  } | null>(null);

  // Policy flags state (outside react-hook-form since they're admin-only)
  const [workOrderRequired, setWorkOrderRequired] = useState(engagement?.work_order_required ?? true);
  // Review de Codex 1110-220: un no-Cliente que ya tiene OT no apaga "Requiere OT" (enforce_engagement_partner_approval
  // lo rechaza). Con el switch encendido y OT creada, queda deshabilitado con el motivo.
  const workOrderSwitchLockedByOt =
    !!engagement && isNonClientFuncion(engagement.funcion) && !!engagement.work_order && workOrderRequired;
  const [isInternal, setIsInternal] = useState(engagement?.is_internal ?? false);
  const [approvalRequired, setApprovalRequired] = useState(engagement?.approval_required ?? true);
  // 1110-220 plan_v5 (reemplaza N15): en un no-Cliente la aprobación de horas también se elige. Apagada, el
  // envío autoaprueba las líneas; la firma del Socio sigue siendo obligatoria.
  const effectiveApprovalRequired = approvalRequired;
  // Review de Codex 1110-220: un no-Cliente con horas pendientes de aprobación no apaga "Requiere aprobación de horas"
  // (enforce_engagement_partner_approval lo rechaza; apagado, el encargo sale de la cola y esas líneas quedarían sin
  // decidir). Solo se consulta al editar un no-Cliente que hoy la exige.
  const { data: hasPendingLineApprovals } = useEngagementPendingLineApprovals(
    engagement?.engagement_id,
    !!engagement && isNonClientFuncion(engagement.funcion) && !!engagement.approval_required,
  );
  const approvalSwitchLockedByPending = !!hasPendingLineApprovals && approvalRequired;
  // 1110-220 plan_v5 (Q3): en un no-Cliente, Talento Humano elige si sus horas requieren aprobación; el resto
  // de los switches sigue siendo de admin. "Requiere OT" dejó de ser de TH (ajuste administrativas
  // 2026-12-07): solo admin lo ve. Esta bandera decide si se muestra la tarjeta de política.
  const canSetWorkOrderPolicy =
    isAdmin || ((roleKey === "hr_manager" || roleKey === "hr_analyst") && isAdministrativeFunction && !readOnly);
  // BUG #0604-143: admin-only manual override of the derived Año Fiscal.
  const [overrideOn, setOverrideOn] = useState(engagement?.anio_fiscal_override ?? false);

  // 0722-160 — un encargo administrativo SIEMPRE es interno (lo fuerza también el trigger
  // enforce_administrative_engagement_rules()). Review fix (Codex): eso se deriva, no se escribe
  // sobre `isInternal`. Escribirlo era irreversible: admin/hr elegían una función administrativa
  // en el alta y volvían a Cliente, y el flag quedaba encendido — para hr el switch está
  // deshabilitado y no podía corregirlo, y el encargo de Cliente se creaba como interno,
  // salteándose además el contrato obligatorio. `isInternal` guarda sólo la elección del modo
  // Cliente; este derivado es el que manda. Mismo criterio que `effectiveOverride`.
  const effectiveIsInternal = isAdministrativeFunction || isInternal;
  // BUG #0604-143: dated closing-date options (upcoming quarter-ends, each carrying its full
  // date so the derived FY is unambiguous). "Otro" reveals a calendar for client-specific dates.
  const closingDateOptions = useMemo(() => getUpcomingClosingDates(), []);

  // BUG #0206-19 + #0220-48: Minimum allowed start date (bypassed for internal)
  const minStartDate = useMemo(() => {
    if (effectiveIsInternal) return undefined;
    if (isEdit && engagement?.created_at) {
      return startOfDay(new Date(engagement.created_at));
    }
    return startOfDay(new Date());
  }, [effectiveIsInternal, isEdit, engagement?.created_at]);

  // BUG #0602-134: admin has no floor on start_date at all — create or edit
  const effectiveMinStartDate = isAdmin ? undefined : minStartDate;

  // Destructure isDirty before effects that depend on it
  const { isDirty } = form.formState;

  // 1116-238: campos de la tríada que Talento Humano eligió a mano en este alta. Un ref y no
  // `getFieldState().isDirty`: la siembra usa `shouldDirty: false`, que no mueve la baseline de RHF
  // (0922-195 H6), así que `isDirty` no distingue con fiabilidad "sembrado" de "elegido".
  const profileOverriddenRef = useRef(new Set<"practica" | "oficina">());

  // BUG 0817-180 (reemplaza 0625-148): siembra sociedad/práctica/oficina desde la ficha del
  // creador restringido — nunca antes de que rol, ficha y catálogo de servicios resuelvan, para
  // no pisar una elección válida en plena carrera de carga. `shouldDirty: false`: es clasificación
  // del sistema, no una edición del usuario.
  useEffect(() => {
    if (isEdit || canChooseProfileScopeFreely || profileLoading) return;
    // shouldValidate se omite a propósito: oficina/practica/society_id son `.optional()` a nivel
    // Zod (lo obligatorio se revisa a mano en onSubmit vía form.setError, como el resto de la
    // tríada), y disparar el resolver acá solo agregaba una vuelta de validación asíncrona
    // innecesaria — que además reabría una ventana donde `isDirty` se recalculaba ignorando
    // `shouldDirty: false` (ver EngagementForm.selfAssignment.test.tsx, "la siembra no marca el
    // formulario como sucio"). Mismo criterio que el efecto de año fiscal derivado (más abajo,
    // `shouldValidate: false`).
    //
    // 1116-238: con `hrProfileOverride` (Talento Humano en el alta administrativa) la sociedad NO se
    // siembra: la deriva el cliente interno elegido, y re-sembrarla desde la ficha en una recarga
    // (profileLoading true -> false) rompería la pareja cliente <-> sociedad que exige 0722-160.
    // Práctica/oficina sí se precargan, pero nunca pisan lo que el usuario ya eligió a mano.
    if (!hrProfileOverride && derivedSocietyId !== undefined && form.getValues("society_id") !== derivedSocietyId) {
      form.setValue("society_id", derivedSocietyId, { shouldDirty: false, shouldValidate: false });
    }
    if (derivedPractica !== undefined && !profileOverriddenRef.current.has("practica") && form.getValues("practica") !== derivedPractica) {
      form.setValue("practica", derivedPractica, { shouldDirty: false, shouldValidate: false });
    }
    if (derivedOficina !== undefined && !profileOverriddenRef.current.has("oficina") && form.getValues("oficina") !== derivedOficina) {
      form.setValue("oficina", derivedOficina, { shouldDirty: false, shouldValidate: false });
    }
  }, [isEdit, canChooseProfileScopeFreely, hrProfileOverride, profileLoading, derivedSocietyId, derivedPractica, derivedOficina, form]);

  // Función: el creador sin elección libre queda fijo en Cliente — nunca una elección, así que
  // no espera a ningún catálogo (a diferencia de la tríada de arriba). `shouldValidate: false`
  // por el mismo motivo que la siembra de sociedad/práctica/oficina.
  useEffect(() => {
    // 1110-220 plan_v3 (N18): desde Encargos el alta es SIEMPRE Cliente, también para admin; los no-Cliente
    // se crean solo desde Encargos Administrativos (administrativeMode).
    if (isEdit || administrativeMode) return;
    if (form.getValues("funcion") !== FUNCION_CLIENTE) {
      form.setValue("funcion", FUNCION_CLIENTE, { shouldDirty: false, shouldValidate: false });
    }
  }, [isEdit, administrativeMode, form]);

  // En modo administrativo Cliente no es una opción. Además de sembrar el vacío, se corrige un
  // Cliente ya sembrado: EngagementNew.tsx activa el modo para hr_analyst recién cuando llega su
  // role_key, y para entonces el efecto de arriba (sin rol todavía, sin elección libre) ya fijó
  // FUNCION_CLIENTE — un valor que el Select no muestra y que el trigger de BD rechaza.
  useEffect(() => {
    if (isEdit || !administrativeMode) return;
    const current = form.getValues("funcion");
    if (current == null || current === FUNCION_CLIENTE) {
      form.setValue("funcion", 0, { shouldDirty: false, shouldValidate: false });
    }
  }, [isEdit, administrativeMode, form]);

  useEffect(() => {
    if (shouldSeedAdministrativePolicyDefaults(isAdministrativeFunction, isEdit)) {
      setWorkOrderRequired(ADMINISTRATIVE_POLICY_DEFAULTS.workOrderRequired);
      setApprovalRequired(ADMINISTRATIVE_POLICY_DEFAULTS.approvalRequired);
    }
  }, [isAdministrativeFunction, isEdit]);

  // 0722-160 (review fix, Greptile + Codex) — el par cliente/sociedad cruzaba mal la frontera
  // Cliente ↔ administrativa, y la derivación del `onValueChange` del cliente era de un solo
  // disparo. Tres síntomas, una sola causa:
  //
  //   * Cliente → administrativa: el cliente externo ya elegido desaparece de la lista
  //     (`visibleClientOptions` cambia) pero sigue en el formulario, y el alta muere en
  //     enforce_administrative_engagement_rules() con un cliente que el selector ya no muestra.
  //   * administrativa → Cliente: queda seleccionado un cliente interno de la firma, y ahí la
  //     base NO valida nada — el trigger sólo mira `funcion <> 1`. Se creaba un encargo de
  //     Cliente contra la propia sociedad.
  //   * `societyOptions` (useSocieties) y `administrativeInternalClients` (RPC) cargan por
  //     separado: si el catálogo de sociedades no llegó todavía cuando se elige el cliente
  //     interno, `administrativeSocietyIdByClientId` devuelve undefined y `society_id` queda
  //     vacío. Con el selector de sociedad deshabilitado en el alta administrativa, el
  //     formulario quedaba trabado en requiredSociety sin ningún control para corregirlo.
  //
  // En edición no corre: ahí el par lo repara el admin a mano con los dos selectores abiertos
  // (ver el `disabled` del selector de sociedad).
  useEffect(() => {
    if (isEdit || !selectedClientId) return;
    if (!isAdministrativeFunction) {
      if (internalClientIds.has(selectedClientId)) {
        form.setValue("client_id", "", { shouldDirty: false, shouldValidate: false });
      }
      return;
    }
    if (!administrativeSocietyIdByClientId.has(selectedClientId)) {
      form.setValue("client_id", "", { shouldDirty: false, shouldValidate: false });
      return;
    }
    const derived = administrativeSocietyIdByClientId.get(selectedClientId);
    if (derived && form.getValues("society_id") !== derived) {
      form.setValue("society_id", derived, { shouldDirty: false, shouldValidate: true });
    }
  }, [isEdit, isAdministrativeFunction, selectedClientId, internalClientIds, administrativeSocietyIdByClientId, form]);

  // Ajuste administrativas (2026-12-07): en el alta no-Cliente la única opción es Ruizmier Pelaez,
  // así que se preselecciona (y el selector queda bloqueado). El efecto de arriba deriva la sociedad.
  const singleAdministrativeClientId =
    !isEdit && isAdministrativeFunction && administrativeClientOptions.length === 1
      ? administrativeClientOptions[0].client_id
      : undefined;
  useEffect(() => {
    if (!singleAdministrativeClientId || selectedClientId) return;
    form.setValue("client_id", singleAdministrativeClientId, { shouldDirty: false, shouldValidate: false });
  }, [singleAdministrativeClientId, selectedClientId, form]);

  // BUG 0922-195 (Defecto 2): ClientEngagementsTable.tsx navega a "Nuevo Encargo" con
  // ?client_id=... en la URL, pero EngagementNew.tsx lo descartaba — Cliente quedaba vacío pese
  // a venir de un deep-link. Se hidrata UNA sola vez (ref, no `isDirty`), solo en creación, solo
  // cuando `clients` ya incluye ese id (mismo gotcha de Radix que el resto del formulario: sembrar
  // un value sin su <SelectItem> lo deja vacío), y solo si el campo sigue sin una elección manual
  // del usuario — `!administrativeMode` porque esa función deriva Cliente de
  // `administrativeClientOptions` (la RPC de clientes internos controlados), una fuente distinta
  // de `clients`, donde este `initialClientId` externo no tiene sentido.
  // BUG 0922-195 (review H6, investigado pero NO resuelto acá — ver nota en review.md): el bot
  // señaló que `setValue(..., { shouldDirty: false })` no actualiza la baseline de RHF, así que
  // una recomputación posterior de isDirty (mismo mecanismo de #0819-181) podría encontrar
  // client_id distinto de su default. Comprobado con un diagnóstico dirigido: el mismo síntoma ya
  // existe HOY, sin ningún cambio de esta rama, para la siembra de sociedad/práctica/oficina de un
  // creador restringido (líneas ~725-731, mismo patrón `shouldDirty: false`) — es una limitación
  // preexistente y transversal a TODO el formulario, no algo introducido ni corregible acá sin
  // rediseñar el tracking de dirty de todos los campos sembrados por el sistema. Se mantiene
  // `setValue` (mismo patrón que el resto del archivo) en vez de `resetField`/`reset`, que se
  // probaron y no lo resuelven tampoco (confirmado empíricamente) y solo agregan riesgo.
  useEffect(() => {
    if (isEdit || administrativeMode || !initialClientId || initialClientHydratedRef.current) return;
    if (!clients?.some((c) => c.client_id === initialClientId)) return;
    if (form.getValues("client_id")) return;
    form.setValue("client_id", initialClientId, { shouldDirty: false, shouldValidate: false });
    initialClientHydratedRef.current = true;
  }, [isEdit, administrativeMode, initialClientId, clients, form]);

  useEffect(() => {
    // BUG 0922-195 (Defecto 1): además de `clients`, esperar a `allServices` y `societies` — el
    // reset de abajo siembra practica/society_id directo del encargo (sin pasar por su derivado),
    // y si el catálogo respectivo no tiene todavía el <SelectItem> correspondiente Radix lo
    // silencia a un valor vacío/0 no reeditable (serviceSelectDisabled bloquea Práctica para
    // TODOS los roles en edición, incluido admin — ver Root Cause del plan).
    // BUG 0922-195 (review H5): los campos mutables (Nombre, fechas, Equipo) solo se deshabilitan
    // por `readOnly` (permisos), no por esta ventana de carga — si el usuario edita algo antes de
    // que el catálogo resuelva, ese cambio quedaría dirty. `keepDirtyValues` en el reset de abajo
    // preserva esos campos tocados en vez de pisarlos en silencio cuando el efecto finalmente
    // corre (no depende de `isDirty` para decidir SI corre — eso ya lo resolvió #0819-181 — solo
    // cambia QUÉ valores aplica).
    if (
      engagement &&
      clients &&
      allServices &&
      societies &&
      initializedEngagementIdRef.current !== engagement.engagement_id
    ) {
      initializedEngagementIdRef.current = engagement.engagement_id;
      // Reconstruct the closing-date control: if the stored date is one of the offered dated
      // options select it; otherwise (past close or client-specific date) fall back to "Otro"
      // with the date prefilled.
      const storedClosing = engagement.fecha_cierre || undefined;
      const closingInWindow = storedClosing != null && closingDateOptions.some((o) => o.value === storedClosing);
      const closingDateOption = storedClosing ? (closingInWindow ? storedClosing : "Otro") : undefined;
      form.reset({
        engagement_name: engagement.engagement_name,
        // Solo no-Cliente: área y descripción salen del nombre guardado ("ADM TH Onboarding").
        // En Cliente quedan vacías (no se muestran ni se validan).
        name_description: engagement.funcion != null && engagement.funcion !== FUNCION_CLIENTE
          ? parseAdministrativeName(engagement.engagement_name).description
          : "",
        name_area: engagement.funcion != null && engagement.funcion !== FUNCION_CLIENTE
          ? parseAdministrativeName(engagement.engagement_name).area ?? ""
          : "",
        anio_fiscal: engagement.anio_fiscal ?? undefined,
        oficina:     engagement.oficina     ?? undefined,
        practica:    engagement.practica    ?? undefined,
        funcion:     engagement.funcion     ?? undefined,
        taxonomy_id: engagement.taxonomy_id ?? undefined,
        society_id:  engagement.society_id  ?? undefined,
        client_id: engagement.client_id,
        partner_id: engagement.partner_id || "",
        manager_id: engagement.manager_id || "",
        status: engagement.status,
        engagement_state_override:
          engagement.engagement_state_override != null ? String(engagement.engagement_state_override) : "auto",
        start_date: engagement.start_date ? parseDateLocal(engagement.start_date) : undefined,
        end_date: engagement.end_date ? parseDateLocal(engagement.end_date) : undefined,
        sqr_id: engagement.sqr_id ?? null,
        encargado_id: engagement.encargado_id ?? null,
        specialist_it_id: engagement.specialist_it_id ?? null,
        specialist_tax_id: engagement.specialist_tax_id ?? null,
        closing_date_option: closingDateOption,
        closing_date_custom: closingDateOption === "Otro" && storedClosing ? parseDateLocal(storedClosing) : undefined,
        contract_date: engagement.contract_date?.slice(0, 10) ?? "",
      }, { keepDirtyValues: true });
      setWorkOrderRequired(engagement.work_order_required ?? true);
      setIsInternal(engagement.is_internal ?? false);
      setApprovalRequired(engagement.approval_required ?? true);
      setOverrideOn(engagement.anio_fiscal_override ?? false);
    }
  }, [engagement, clients, allServices, societies, form, closingDateOptions]);

  // Fase 5 (bugs/scheduler/fase_5/plan_v2.md §6): StaffAssignmentsCard tiene su propio ciclo de
  // guardado (RPC directa) — el submit principal NUNCA lo ejecuta. Su dirty state SÍ participa
  // del page-leave lock combinado que ya consume EngagementEdit vía onDirtyChange.
  const [assignmentsDirty, setAssignmentsDirty] = useState(false);


  // Fase 5 O9: con assignments pendientes de guardar, cambiar servicio/fechas/partner/manager
  // puede invalidar segmentos existentes o revocar el permiso de escritura del usuario. `practica`
  // es inmutable en edición (omitida del payload de update) — sin advertencia de servicio.
  // Fuera de Borrador (Pendiente)/Rechazado el Admin cambia sin advertencia; cualquier otro
  // usuario recibe una advertencia (no bloqueante) al tocar fecha/partner/manager.
  const [wPartnerId, wManagerId, wStartDate, wEndDate] = form.watch([
    "partner_id",
    "manager_id",
    "start_date",
    "end_date",
  ]);
  const structuralFieldsChanged =
    isEdit &&
    !!engagement &&
    ((wPartnerId || "") !== (engagement.partner_id || "") ||
      (wManagerId || "") !== (engagement.manager_id || "") ||
      (!!wStartDate && !!engagement.start_date && format(wStartDate, "yyyy-MM-dd") !== engagement.start_date) ||
      (!!wEndDate && !!engagement.end_date && format(wEndDate, "yyyy-MM-dd") !== engagement.end_date));
  const showAssignmentsHeaderWarning =
    isEdit &&
    assignmentsDirty &&
    structuralFieldsChanged &&
    !isAdmin &&
    savedEffectiveState !== EngagementState.Pendiente &&
    savedEffectiveState !== EngagementState.Rechazado;


  // BUG #0604-143: derive Año Fiscal from the closing date in real time. Standard options
  // carry their full "yyyy-MM-dd" value; "Otro" carries its own picked date.
  const [wClosingOption, wClosingCustom] = form.watch(["closing_date_option", "closing_date_custom"]);
  const resolvedClosingDate = useMemo(() => {
    if (wClosingOption === "Otro") return wClosingCustom ?? null;
    return wClosingOption ? parseDateLocal(wClosingOption) : null;
  }, [wClosingOption, wClosingCustom]);
  const derivedFiscalYear = resolvedClosingDate ? getFiscalYearForDate(resolvedClosingDate) : null;
  // REVIEW FIX (0604-143 it.1): `overrideOn` already reflects the persisted anio_fiscal_override —
  // only an admin can flip it via the Switch below, non-admins simply inherit it on load — so the
  // *effective* override must not depend on the current viewer's role. Gating it on `isAdmin` here
  // made a Manager/Partner save silently discard an admin's override (it forced the derived value
  // and wrote anio_fiscal_override: false). `isAdmin` still gates whether the editable Select
  // (vs. the read-only Input) is rendered.
  const effectiveOverride = isAdministrativeFunction ? false : overrideOn;
  const showOverrideSelect = isAdmin && overrideOn && !isAdministrativeFunction;

  // Keep the effective anio_fiscal in sync with the derived value unless an override is active.
  // BUG #0819-181: in edit mode, wait for the engagement's real data to be loaded into the form
  // (see the populate effect above) before deriving anything from closing_date_option — otherwise
  // this fires on mount against the still-empty placeholder defaults and overwrites anio_fiscal,
  // which permanently (falsely) marks the form dirty and blocks that populate effect forever.
  const engagementLoaded = !isEdit || initializedEngagementIdRef.current === engagement?.engagement_id;

  // Review de Codex 1110-220: los switches de política (Requiere OT / Requiere aprobación de horas) viven en useState,
  // fuera de React Hook Form, así que no entran en isDirty. En edición se comparan con lo guardado (mismos defaults que
  // la siembra del encargo) para que cuenten como cambio sin guardar: en el aviso de salir de la página y en la tarjeta de
  // firma (Reenviar no debe mandarle al Socio la versión vieja).
  const policyDirty =
    isEdit && !!engagement && engagementLoaded &&
    (workOrderRequired !== (engagement.work_order_required ?? true) ||
      approvalRequired !== (engagement.approval_required ?? true));
  const hasUnsavedChanges = isDirty || assignmentsDirty || policyDirty;

  // Report combined dirty state to parent
  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);
  useEffect(() => {
    if (!effectiveOverride && engagementLoaded) {
      form.setValue("anio_fiscal", derivedFiscalYear ?? undefined, { shouldValidate: false, shouldDirty: false });
    }
  }, [derivedFiscalYear, effectiveOverride, engagementLoaded, form]);

  // Nombre automático del encargo (src/lib/engagementName.ts):
  // RAZÓN SOCIAL · servicio (o función) · fecha de corte (sin año fiscal desde 2026-12-08).
  // El servicio sale del mapa fijo por nombre o código (AUD-RN…); si no está, la práctica (AUD).
  // El usuario ya no lo escribe. En edición se conserva el nombre guardado mientras no cambien el
  // cliente, el servicio ni la fecha de cierre (práctica y función son inmutables tras el alta):
  // abrir un encargo viejo no lo reescribe, pero cambiarle cualquiera de esos datos sí lo regenera.
  const [wNamePractica, wNameTaxonomyId, wNameDescription, wNameArea] = form.watch(["practica", "taxonomy_id", "name_description", "name_area"]);
  const resolvedClosingDateKey = resolvedClosingDate ? format(resolvedClosingDate, "yyyy-MM-dd") : null;
  const engagementNameParts = useMemo(() => {
    const client =
      clients?.find((c) => c.client_id === selectedClientId) ??
      administrativeInternalClients?.find((c) => c.client_id === selectedClientId);
    // `practicas.abbreviation` es nullable (una práctica nueva de Configuración puede no tenerla):
    // en ese caso va el nombre de la práctica.
    const practica = (allServices ?? []).find((s) => s.code === wNamePractica);
    const servicio = (allTaxonomies ?? []).find((tx) => tx.taxonomy_id === wNameTaxonomyId);
    return {
      // Nombre corto del cliente si lo tiene; si no, la razón social (docs/plan-nombre-corto-cliente.md).
      clientName: engagementClientLabel(client),
      funcion: selectedFuncion,
      service: servicio,
      practicaAbbreviation: practica?.abbreviation?.trim() || practica?.name,
      closingDate: resolvedClosingDateKey ? parseDateLocal(resolvedClosingDateKey) : null,
      area: wNameArea,
      description: wNameDescription,
    };
  }, [clients, administrativeInternalClients, allServices, allTaxonomies, selectedClientId, selectedFuncion, wNamePractica, wNameTaxonomyId, resolvedClosingDateKey, wNameDescription, wNameArea]);
  const generatedNameSegments = useMemo(() => buildEngagementNameSegments(engagementNameParts), [engagementNameParts]);
  // Vista parcial: cada parte aparece apenas se elige su dato; la que falta se muestra con su
  // etiqueta atenuada. Solo pantalla: el valor del formulario es el nombre completo o vacío.
  const engagementNamePreview = useMemo(() => buildEngagementNamePreview(engagementNameParts), [engagementNameParts]);
  const generatedEngagementName = useMemo(() => buildEngagementName(engagementNameParts), [engagementNameParts]);
  const fixedNameArea = fixedAdministrativeArea(selectedFuncion);
  // No-Cliente: con el formato ADM apagado (ver STRUCTURED_ADMINISTRATIVE_NAME_ENABLED) el nombre se
  // escribe a mano, como antes; con él encendido se arma con área + descripción.
  // En edición la función no cambia: se toma la guardada para que el campo sea editable desde el
  // primer render, antes de que el formulario termine de hidratarse.
  const nameFuncion = isEdit && engagement ? engagement.funcion : selectedFuncion;
  const nameIsAdministrative = nameFuncion != null && nameFuncion !== FUNCION_CLIENTE;
  const structuredAdministrativeName = nameIsAdministrative && STRUCTURED_ADMINISTRATIVE_NAME_ENABLED;
  const manualAdministrativeName = nameIsAdministrative && !STRUCTURED_ADMINISTRATIVE_NAME_ENABLED;
  // Al cambiar la función en el alta, el área elegida antes deja de valer si la nueva función la
  // fija (Capacitación → CAP, Control de Calidad → CC) o no la ofrece: se limpia y se vuelve a
  // elegir. La descripción se conserva.
  useEffect(() => {
    if (isEdit) return;
    const area = form.getValues("name_area");
    if (area && (fixedNameArea != null || !administrativeAreaOptions(selectedFuncion).includes(area))) {
      form.setValue("name_area", "", { shouldDirty: false, shouldValidate: false });
    }
  }, [isEdit, selectedFuncion, fixedNameArea, form]);
  const savedAdministrativeName = useMemo(
    () => parseAdministrativeName(engagement?.engagement_name),
    [engagement?.engagement_name],
  );
  // En edición, el nombre guardado se conserva mientras no cambie lo que lo compone.
  // Cliente: cliente, servicio y fecha de cierre. No-Cliente: solo lo que escribe o elige el
  // usuario (descripción y, en Administrativa, el área); el área fija no cuenta, así un
  // "ADM RI …" viejo de Control de Calidad no pasa solo a "ADM CC …" al abrirlo.
  const nameInputsMatchSaved =
    isEdit &&
    !!engagement &&
    (isAdministrativeFunction
      ? (wNameDescription ?? "").trim() === savedAdministrativeName.description &&
        (fixedNameArea != null || (wNameArea || null) === savedAdministrativeName.area)
      : selectedClientId === engagement.client_id &&
        (wNameTaxonomyId && wNameTaxonomyId !== NO_APLICA_VALUE ? wNameTaxonomyId : null) === (engagement.taxonomy_id || null) &&
        resolvedClosingDateKey === (engagement.fecha_cierre?.slice(0, 10) ?? null));
  useEffect(() => {
    if (!engagementLoaded || readOnly || manualAdministrativeName) return;
    const next = nameInputsMatchSaved
      ? engagement?.engagement_name ?? ""
      : generatedEngagementName ?? "";
    if (form.getValues("engagement_name") !== next) {
      form.setValue("engagement_name", next, { shouldValidate: false, shouldDirty: false });
    }
  }, [engagementLoaded, readOnly, manualAdministrativeName, nameInputsMatchSaved, generatedEngagementName, engagement?.engagement_name, form]);

  const handleOverrideToggle = (checked: boolean) => {
    setOverrideOn(checked);
    if (checked && form.getValues("anio_fiscal") == null) {
      form.setValue("anio_fiscal", suggestFiscalYear());
    }
  };

  // BUG #0625-151: solo Admin o el Socio/Gerente asignado al encargo pueden ver/descargar
  // el contrato escaneado. La restricción real ocurre en la política de Storage; esto solo
  // controla si se muestra el botón.
  const canViewContract =
    isAdmin ||
    (!!staffRecord?.staff_id &&
      (staffRecord.staff_id === engagement?.partner_id || staffRecord.staff_id === engagement?.manager_id));

  const showContractSection = isEdit
    ? !!engagement?.contract_file_path && canViewContract
    : true;
  // La fecha del contrato solo existe en encargos Cliente (no internos).
  const showContractDate = selectedFuncion === FUNCION_CLIENTE && !effectiveIsInternal;

  // Ajuste administrativas (2026-12-07): en no-Cliente el archivo no es un contrato sino un
  // "Adjunto". Solo cambian los textos; bucket y columna (contract_file_path) son los mismos.
  const attachmentKeys = isAdministrativeFunction
    ? {
        label: "engagement.attachment",
        upload: "engagement.uploadAttachment",
        download: "engagement.downloadAttachment",
        uploaded: "engagement.attachmentUploaded",
        uploadFailed: "engagement.attachmentUploadFailed",
        downloadFailed: "engagement.attachmentDownloadFailed",
      }
    : {
        label: "engagement.contractScanned",
        upload: "engagement.uploadContract",
        download: "engagement.downloadContract",
        uploaded: "engagement.contractUploaded",
        uploadFailed: "engagement.contractUploadFailed",
        downloadFailed: "engagement.contractDownloadFailed",
      };

  const handleContractFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.type !== "application/pdf") {
      toast.error(t("engagement.invalidContractFileType"));
      if (contractFileInputRef.current) contractFileInputRef.current.value = "";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t("engagement.contractFileTooLarge"));
      if (contractFileInputRef.current) contractFileInputRef.current.value = "";
      return;
    }

    setContractUploading(true);
    setContractProgress(0);

    try {
      const path = `contracts/${Date.now()}-${Math.random().toString(36).substring(7)}.pdf`;

      const progressInterval = setInterval(() => {
        setContractProgress((p) => Math.min(p + 10, 90));
      }, 100);

      const { data, error } = await supabase.storage
        .from("engagement-contracts")
        .upload(path, file, { cacheControl: "3600", upsert: false });

      clearInterval(progressInterval);
      if (error) throw error;

      setContractProgress(100);
      setContractFilePath(data.path);
      setContractFileName(file.name);
      setContractError(null);
      toast.success(t(attachmentKeys.uploaded));
    } catch (err) {
      console.error("Contract upload error:", err);
      toast.error(t(attachmentKeys.uploadFailed));
    } finally {
      setContractUploading(false);
      if (contractFileInputRef.current) contractFileInputRef.current.value = "";
    }
  };

  const handleRemoveContractFile = async () => {
    if (contractFilePath) {
      const { error } = await supabase.storage.from("engagement-contracts").remove([contractFilePath]);
      if (error) console.error("Contract remove error:", error);
    }
    setContractFilePath(null);
    setContractFileName(null);
    setContractProgress(0);
  };

  const handleDownloadContract = async () => {
    if (!engagement?.contract_file_path) return;
    setDownloadingContract(true);
    try {
      const { data, error } = await supabase.storage
        .from("engagement-contracts")
        .createSignedUrl(engagement.contract_file_path, 300);
      if (error) throw error;
      window.open(data.signedUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      console.error("Contract download error:", err);
      toast.error(t(attachmentKeys.downloadFailed));
    } finally {
      setDownloadingContract(false);
    }
  };

  // 0722-157: scroll + foco al primer campo inválido tras un submit fallido — cubre tanto los
  // errores del resolver de Zod (pasado como segundo argumento de `form.handleSubmit`) como los
  // `form.setError` manuales de más abajo. `requestAnimationFrame` espera a que React pinte el
  // `aria-invalid="true"` antes de buscarlo en el DOM.
  const formRef = useRef<HTMLFormElement>(null);
  const focusFirstInvalidField = () => {
    requestAnimationFrame(() => {
      const el = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.focus();
    });
  };

  const onSubmit = async (data: FormData) => {
    // BUG 0817-178: re-chequeo en el handler — protege contra un render viejo (Enter en un campo,
    // o el encargo se finalizó con la pantalla abierta). La base rechaza igual.
    if (lockedByFinalized) {
      toast.error(t("messages.engagementFinalizedRejected"));
      return;
    }
    if (selectedClientInactive) {
      form.setError("client_id", { message: t("engagement.clientPendingActivation") });
      return;
    }
    // BUG #0206-19 + #0220-48: skip for internal engagements; BUG #0602-134: admin has no floor.
    // BUG 0923-198: una fecha de inicio histórica ya guardada (la fijó un admin) que sigue sin
    // cambios no bloquea el guardado del resto del encargo; el piso aplica solo a un valor nuevo.
    // Se compara el valor y no `dirtyFields`: la hidratación usa `keepDirtyValues`.
    const startDateUnchanged =
      isEdit &&
      !!engagement?.start_date &&
      !!data.start_date &&
      format(data.start_date, "yyyy-MM-dd") === engagement.start_date;
    if (!startDateUnchanged && !effectiveIsInternal && effectiveMinStartDate && data.start_date && isBefore(startOfDay(data.start_date), effectiveMinStartDate)) {
      form.setError("start_date", {
        message: t("engagement.startDateBeforeCreation"),
      });
      focusFirstInvalidField();
      return;
    }

    // REVIEW FIX (0604-143 it.1): moved out of the Zod schema (which has no access to `t()`, so it
    // could only carry a hardcoded English string) into a localized setError, mirroring the
    // required-code-field checks below.
    if (data.closing_date_option === "Otro" && !data.closing_date_custom) {
      form.setError("closing_date_custom", { message: t("engagement.requiredClosingDateCustom") });
      focusFirstInvalidField();
      return;
    }

    if (!isEdit) {
      let missingCodeField = false;
      if (data.anio_fiscal === undefined) { form.setError("anio_fiscal", { message: t("engagement.requiredAnioFiscal") }); missingCodeField = true; }
      if (data.oficina    === undefined) { form.setError("oficina",     { message: t("engagement.requiredOficina")    }); missingCodeField = true; }
      if (data.practica   === undefined) { form.setError("practica",    { message: t("engagement.requiredPractica")   }); missingCodeField = true; }
      if (data.funcion    === undefined) { form.setError("funcion",     { message: t("engagement.requiredFuncion")    }); missingCodeField = true; }
      // BUG 0922-195: endurecido de `=== undefined` a falsy — el `""` espurio que deja Radix
      // cuando el catálogo de sociedades resuelve tarde (ver Root Cause) esquivaba este guard.
      if (!data.society_id) { form.setError("society_id", { message: t("engagement.requiredSociety")    }); missingCodeField = true; }
      if (data.closing_date_option === undefined) { form.setError("closing_date_option", { message: t("engagement.requiredClosingDate") }); missingCodeField = true; }
      if (missingCodeField) { focusFirstInvalidField(); return; }
    }

    // Área y descripción se exigen solo si el nombre se va a regenerar: un administrativo viejo fuera
    // de formato ("Old Client Engagement") que se guarda sin tocar su nombre no se bloquea.
    if (structuredAdministrativeName && !nameInputsMatchSaved && !fixedNameArea && !data.name_area) {
      form.setError("name_area", { message: t("engagement.nameAreaRequired") });
      focusFirstInvalidField();
      return;
    }

    if (structuredAdministrativeName && !nameInputsMatchSaved && !data.name_description?.trim()) {
      form.setError("name_description", { message: t("engagement.nameDescriptionRequired") });
      focusFirstInvalidField();
      return;
    }

    if (manualAdministrativeName && data.engagement_name.trim().length < ENGAGEMENT_NAME_MANUAL_MIN_LENGTH) {
      form.setError("engagement_name", { message: t("engagement.nameManualMinLength", { min: ENGAGEMENT_NAME_MANUAL_MIN_LENGTH }) });
      focusFirstInvalidField();
      return;
    }

    if (!data.engagement_name.trim()) {
      form.setError("engagement_name", { message: t("engagement.nameNotGenerated") });
      focusFirstInvalidField();
      return;
    }

    // BUG #0625-151: el contrato escaneado es obligatorio solo para encargos de cliente
    // (no aplica a internos). El archivo ya se subió a Storage al seleccionarlo, así que
    // solo validamos que exista una ruta antes de crear el encargo.
    if (!isEdit && data.funcion === FUNCION_CLIENTE && !effectiveIsInternal && !contractFilePath) {
      setContractError(t("engagement.contractRequired"));
      focusFirstInvalidField();
      return;
    }
    setContractError(null);

    // 2026-12-22 (Cobranzas): el contrato va con su fecha. Al crear un Cliente el contrato ya es
    // obligatorio, asi que la fecha tambien. En edicion queda libre: los encargos anteriores no la tienen.
    if (!isEdit && data.funcion === FUNCION_CLIENTE && !effectiveIsInternal && !data.contract_date) {
      form.setError("contract_date", { message: t("engagement.contractDateRequired") });
      focusFirstInvalidField();
      return;
    }

    // Socio y Gerente son obligatorios tanto en creación como en edición: de ellos
    // depende el ruteo de aprobaciones y notificaciones (0722-160 review fix).
    {
      let missingTeamRole = false;
      if (!data.partner_id) {
        form.setError("partner_id", { message: t("engagement.requiredPartner") });
        missingTeamRole = true;
      }
      if (!data.manager_id) {
        form.setError("manager_id", { message: t("engagement.requiredManager") });
        missingTeamRole = true;
      }
      if (missingTeamRole) {
        focusFirstInvalidField();
        return;
      }
    }

    // 0602-136: taxonomy is mandatory for Cliente engagements — "No aplica" does not
    // satisfy it (unlike other funciones, where it's a valid explicit opt-out).
    if (data.funcion === FUNCION_CLIENTE && (!data.taxonomy_id || data.taxonomy_id === NO_APLICA_VALUE)) {
      form.setError("taxonomy_id", { message: t("engagement.requiredTaxonomyCliente") });
      focusFirstInvalidField();
      return;
    }
    const taxonomyIdPayload = !isAdministrativeFunction && data.taxonomy_id && data.taxonomy_id !== NO_APLICA_VALUE
      ? data.taxonomy_id
      : null;

    // BUG 0828-185 (plan_v0 §5b): el mismo staff no puede ser a la vez Gerente y Especialista
    // TI/Impuestos del mismo encargo. Guard final -- defensa en profundidad además del filtro de
    // opciones de arriba y la CHECK de BD -- válido tanto en creación como en edición.
    if (data.manager_id && (data.manager_id === data.specialist_it_id || data.manager_id === data.specialist_tax_id)) {
      form.setError("manager_id", { message: t("engagement.managerCannotBeSpecialist") });
      focusFirstInvalidField();
      return;
    }

    // Resolve the closing date from the submitted values: standard option carries its
    // "yyyy-MM-dd" value; "Otro" carries the picked custom date.
    const resolveClosing = (): Date | null =>
      data.closing_date_option === "Otro"
        ? (data.closing_date_custom ?? null)
        : (data.closing_date_option ? parseDateLocal(data.closing_date_option) : null);

    if (isEdit && engagement) {
      const closingDateResolved = canEditClosing ? resolveClosing() : null;
      await updateMutation.mutateAsync({
        id: engagement.engagement_id,
        data: {
          engagement_name:     data.engagement_name,
          client_id:           data.client_id,
          partner_id:          data.partner_id || undefined,
          manager_id:          data.manager_id || undefined,
          start_date:          data.start_date ? format(data.start_date, "yyyy-MM-dd") : undefined,
          end_date:            data.end_date   ? format(data.end_date,   "yyyy-MM-dd") : undefined,
          status:              data.status,
          work_order_required: workOrderRequired,
          // 0827-184: derived read-only from funcion (immutable after create), not an
          // independently-editable flag — see the read-only Switch below. Omitted when
          // funcion is unset (legacy row) so an unrelated edit doesn't stomp the value the
          // backfill deliberately left untouched (`WHERE funcion IS NOT NULL`).
          ...(data.funcion != null ? { activity_required: data.funcion === FUNCION_CLIENTE } : {}),
          is_internal:         effectiveIsInternal,
          approval_required:   effectiveApprovalRequired,
          sqr_id:              data.sqr_id ?? null,
          encargado_id:        data.encargado_id ?? null,
          specialist_it_id:    data.specialist_it_id ?? null,
          specialist_tax_id:   data.specialist_tax_id ?? null,
          taxonomy_id:         taxonomyIdPayload,
          // 2026-12-22 (Cobranzas): solo Cliente. Los administrativos no la tocan.
          ...(data.funcion === FUNCION_CLIENTE ? { contract_date: data.contract_date || null } : {}),
          // FEAT 0602-135 (0722-157: se retira el control del Gerente): solo el Admin
          // escribe el override manual del estado — el resto no renderiza el control.
          ...(isAdmin
            ? {
                engagement_state_override:
                  !data.engagement_state_override || data.engagement_state_override === "auto"
                    ? null
                    : Number(data.engagement_state_override),
              }
            : {}),
          // 0722-157: Sociedad es editable solo por Admin tras la creación (sin migración,
          // frontend-only); para el resto se omite del payload, igual que antes para todos.
          ...(isAdmin ? { society_id: data.society_id as string } : {}),
          // oficina, practica, funcion, engagement_code intentionally omitted — immutable after create
          ...(canEditClosing && closingDateResolved
            ? {
                anio_fiscal:          data.anio_fiscal as number,
                fecha_cierre:         format(closingDateResolved, "yyyy-MM-dd"),
                anio_fiscal_override: effectiveOverride,
              }
            : {}),
        },
      });
      // Fase 5 (plan_v2.md §6): con assignments sin guardar, el header nunca navega — el
      // Engagement y los assignments no se presentan como una única transacción. Solo se
      // resetea el baseline del FORM (limpia su propio isDirty); assignmentsDirty sigue
      // gobernando el page-leave lock combinado hasta que el usuario guarde/descarte la card.
      if (assignmentsDirty) {
        form.reset(data);
        toast.info(t("engagement.assignments.pendingChanges"));
        return;
      }
      if (onSaveSuccess) {
        onSaveSuccess();
      } else {
        navigate("/engagements");
      }
      return;
    }

    const closingDateResolved = resolveClosing() as Date;
    const created = await createMutation.mutateAsync({
      engagement_name:     data.engagement_name,
      client_id:           data.client_id,
      partner_id:          data.partner_id || undefined,
      manager_id:          data.manager_id || undefined,
      start_date:          data.start_date ? format(data.start_date, "yyyy-MM-dd") : undefined,
      end_date:            data.end_date   ? format(data.end_date,   "yyyy-MM-dd") : undefined,
      status:              data.status,
      oficina:             data.oficina    as number,
      practica:            data.practica   as number,
      funcion:             data.funcion    as number,
      society_id:          data.society_id as string,
      anio_fiscal:         data.anio_fiscal as number,
      fecha_cierre:        format(closingDateResolved, "yyyy-MM-dd"),
      anio_fiscal_override: effectiveOverride,
      // Ajuste administrativas (2026-12-07): solo admin elige; el resto crea siempre con OT
      // (para Talento Humano el switch está oculto; a los demás roles el trigger ya lo fuerza).
      work_order_required: isAdmin ? workOrderRequired : true,
      activity_required:   data.funcion === FUNCION_CLIENTE,
      is_internal:         effectiveIsInternal,
      approval_required:   effectiveApprovalRequired,
      sqr_id:              data.sqr_id ?? null,
      encargado_id:        data.encargado_id ?? null,
      specialist_it_id:    data.specialist_it_id ?? null,
      specialist_tax_id:   data.specialist_tax_id ?? null,
      taxonomy_id:         taxonomyIdPayload,
      // BUG #0625-151 (Codex review): linked inside the RPC (SECURITY DEFINER) instead of a
      // separate client-side update — the old update() was subject to the "Team can update
      // engagements" RLS policy, which a creator who isn't the assigned partner/manager/admin
      // (e.g. a Director assigning others) would fail, silently saving a client engagement
      // without its mandatory contract. The file itself is already durably in Storage either way.
      contract_file_path:  contractFilePath,
      contract_date:       data.funcion === FUNCION_CLIENTE && data.contract_date ? data.contract_date : null,
    });

    // BUG #0603-140: the engagement is now persisted, so clear the dirty state before the
    // confirmation modal opens. Otherwise isDirty stays true while the modal is up and a
    // browser back-button would trigger a misleading "unsaved changes" warning.
    form.reset(data);

    // BUG #0603-140: show the assigned code in a confirmation modal; navigation is
    // deferred until it closes. Defensive fallback: if no code came back, navigate as before.
    if (created?.engagement_code) {
      // Review fix (Codex): se resuelve sobre visibleClientOptions y no sobre clientOptions.
      // hr_manager/hr_analyst tienen engagement.create pero no client.read, asi que para ellos
      // clientOptions viene vacio y el cliente interno solo existe en administrativeClientOptions
      // (el RPC list_administrative_internal_clients). Con clientOptions el modal de confirmacion
      // mostraba el cliente en blanco aunque el encargo se hubiera guardado bien.
      const selectedClient = visibleClientOptions.find((c) => c.client_id === data.client_id);
      const clientName = clientNameWithSeq(
        selectedClient?.client_legal_name ?? "",
        selectedClient ? homonymSeqOf(selectedClient) : null,
      );
      setCreatedInfo({
        code: created.engagement_code,
        name: data.engagement_name,
        clientName,
        anioFiscal: data.anio_fiscal as number,
        service: data.practica != null ? (serviceNameByCode[data.practica] ?? String(data.practica)) : "",
        funcion: data.funcion != null ? t(FUNCION_LABEL_KEYS[data.funcion]) : "",
        status: t(`status.${data.status}`),
        society: societyOptions.find((s) => s.society_id === data.society_id)?.name ?? "",
        engagementId: created.engagement_id,
        isCliente: data.funcion === FUNCION_CLIENTE,
        workOrderAction: resolveCreatedWorkOrderAction({
          funcion: data.funcion,
          workOrderRequired: isAdmin ? workOrderRequired : true,
          status: data.status,
          canCreateWorkOrder: can("work_order.create"),
          roleKey,
          myStaffId: staffRecord?.staff_id ?? null,
          managerId: data.manager_id ?? null,
        }),
      });
      return;
    }
    if (onSaveSuccess) {
      onSaveSuccess();
    } else {
      navigate("/engagements");
    }
  };

  const handleDelete = async () => {
    if (lockedByFinalized) return; // BUG 0817-178
    if (engagement) {
      await deleteMutation.mutateAsync(engagement.engagement_id);
      if (onSaveSuccess) {
        onSaveSuccess();
      } else {
        navigate("/engagements");
      }
    }
  };

  const fiscalYearOptions = Array.from(
    { length: new Date().getFullYear() + FISCAL_YEAR_LOOKAHEAD - FISCAL_YEAR_START + 1 },
    (_, i) => FISCAL_YEAR_START + i
  )

  // BUG #0603-140: live code preview during creation. Mirrors the server format
  // FY.[oficina][practica][funcion].[correlativo] (migration 20260601100000, lines 113-115);
  // the correlativo is unknown until insert, so it shows as the placeholder `---`.
  const [wAnio, wOficina, wPractica, wFuncion] = form.watch(["anio_fiscal", "oficina", "practica", "funcion"]);
  // REVIEW FIX (0604-143 it.1): fecha_cierre is always required (NOT NULL), independent of an
  // admin override on anio_fiscal, so the preview must not look "complete" without a closing date.
  const previewIncomplete =
    wAnio == null || wOficina == null || wPractica == null || wFuncion == null ||
    wClosingOption == null;
  const previewCodePrefix = previewIncomplete
    ? null
    : `${wAnio}.${wOficina}${wPractica}${wFuncion}.`;

  // ── BUG 0722-162, revertido 2026-08-27 (decisión del operador): opciones del bloque Equipo ──
  // Cada campo ofrece SOLO los roles que le corresponden (el RPC ya filtró por rol) — SIN
  // restringir además por la práctica del encargo. La firma solo tiene 4 Socios y ninguno está
  // "asignado" a una práctica en particular (todos manejan de todo), así que filtrar Socio/
  // Director/SQR/Gerente/Encargado/Especialistas por coincidencia de práctica dejaba esos campos
  // vacíos para cualquier creador cuya práctica de ficha no tuviera un Socio con esa misma
  // práctica — no solo para Talento Humano. La elegibilidad depende ÚNICAMENTE del rol
  // (candidate_group), nunca de la práctica del creador ni de la del candidato.
  //
  // `withSavedStaff` se aplica igual que antes: un asignado histórico que ya no califica por rol
  // debe seguir viéndose en SU campo, o `StaffCombobox` no encontraría el id en `options` y
  // mostraría el placeholder en un campo obligatorio que sí está lleno. Mismo patrón que
  // societyOptions / clientOptions / activeServiceOptions.
  //
  // Review de Codex (0722-162): se le pasa el VALOR VIGENTE del campo. El merge existe para no
  // perder de vista lo guardado, no para volver elegible a alguien que no califica — en cuanto el
  // editor elige un reemplazo válido, el histórico deja de ofrecerse (si no, podría re-seleccionarse
  // y persistirse, y el update path no valida elegibilidad). De ahí el watch de los cuatro campos
  // opcionales; partner_id y manager_id ya vienen del watch de más arriba.
  const [wSqrId, wEncargadoId, wSpecialistItId, wSpecialistTaxId] = form.watch([
    "sqr_id",
    "encargado_id",
    "specialist_it_id",
    "specialist_tax_id",
  ]);

  // BUG 0810-172: `withSelfCandidate` va DESPUÉS de todo lo demás y solo en el campo bloqueado.
  // Al vivir acá dentro resuelve de una vez el label del combobox y el aviso de personal faltante.
  const partnerFieldOptions = useMemo(() => {
    const base = withSavedStaff(partnerDirectorOptions, engagement?.partner, wPartnerId);
    return partnerLocked ? withSelfCandidate(base, selfOption) : base;
  }, [partnerDirectorOptions, engagement?.partner, wPartnerId, partnerLocked, selfOption]);
  const sqrFieldOptions = useMemo(
    () => withSavedStaff(partnerDirectorOptions, engagement?.sqr, wSqrId),
    [partnerDirectorOptions, engagement?.sqr, wSqrId]
  );
  // BUG 0828-185 (plan_v0 §5b): el mismo staff no puede ser a la vez Gerente y Especialista TI/
  // Impuestos del MISMO encargo (CHECK chk_engagements_manager_not_specialist en BD). Se excluye
  // en las opciones ANTES de `withSelfCandidate` -- si el creador autoasignado como Gerente ya
  // estuviera elegido como especialista, igual se re-ofrece por la siembra, pero el guard de
  // `onSubmit` de más abajo es el freno real; esto es la primera línea, no la única.
  // 1110-220 plan_v5 (§6.1/§6.2): en Cliente, el grupo de gerentes. En un no-Cliente, manager_id es el
  // "Aprobador de horas": se elige Rol → Persona entre 14 roles (get_hours_approver_candidates), igual para
  // admin y Talento Humano. Quien no elige (p. ej. el Socio editando) ve el valor guardado, no la lista.
  const canChooseHoursApprover = isAdmin || isAdministrativeOnlyCreator(roleKey);
  const approverEnabled = isAdministrativeFunction && canChooseHoursApprover && !readOnly;
  const {
    candidates: approverRows,
    isFetching: approverFetching,
    isError: approverError,
  } = useHoursApproverCandidates(approverEnabled);
  const eligibleApprovers = useMemo(
    () => eligibleHoursApprovers(approverRows, selectedSocietyId),
    [approverRows, selectedSocietyId]
  );
  const approverRoleOptions = useMemo(() => hoursApproverRolesWithCandidates(eligibleApprovers), [eligibleApprovers]);
  // Rol elegido en el primer paso. Al editar se deduce de la persona guardada (efecto de abajo), sin marcar el
  // formulario como modificado; cambiarlo limpia la persona.
  const [approverRole, setApproverRole] = useState<string | null>(null);
  useEffect(() => {
    if (!approverEnabled || approverRole || !wManagerId) return;
    const role = roleOfHoursApprover(eligibleApprovers, wManagerId);
    if (role) setApproverRole(role);
  }, [approverEnabled, approverRole, wManagerId, eligibleApprovers]);
  // Review de Codex (2026-11-12): si cambia la sociedad de un no-Cliente, un Aprobador con alcance por sociedad (Contabilidad)
  // deja de valer y el trigger lo rechaza. Desde 2026-11-16 el resto de roles aprueba encargos de cualquier sociedad: solo se
  // limpia si la persona ya no está entre los elegibles de la sociedad nueva. Pasa al editar (admin cambia la
  // sociedad) y en el alta (admin cambia al cliente interno de la otra sociedad, que la deriva). Se limpian persona y rol
  // para que elija uno de la sociedad nueva, en vez de recibir un FORBIDDEN al guardar. La primera sociedad que llega
  // (el reset que siembra el encargo, la del primer cliente interno elegido o la de la ficha) no cuenta como cambio.
  const lastSocietyIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = lastSocietyIdRef.current;
    lastSocietyIdRef.current = selectedSocietyId;
    if (!approverEnabled || !previous || !selectedSocietyId || previous === selectedSocietyId) return;
    const current = form.getValues("manager_id");
    if (current && eligibleApprovers.some((r) => r.staff_id === current)) return;
    setApproverRole(null);
    form.setValue("manager_id", "", { shouldDirty: true, shouldValidate: false });
  }, [approverEnabled, selectedSocietyId, form, eligibleApprovers]);
  const approverResolved = !approverEnabled || (!approverFetching && !approverError);
  const managerCandidates = useMemo<TeamCandidateOption[]>(() => {
    if (!isAdministrativeFunction) return managerRoleOptions;
    return hoursApproversOfRole(eligibleApprovers, approverRole).map((r) => ({
      value: r.staff_id,
      label: r.display_name,
      serviceId: null,
    }));
  }, [isAdministrativeFunction, managerRoleOptions, eligibleApprovers, approverRole]);
  const managerFieldOptions = useMemo(() => {
    const base = withSavedStaff(managerCandidates, engagement?.manager, wManagerId).filter(
      (o) => o.value !== wSpecialistItId && o.value !== wSpecialistTaxId
    );
    return managerLocked ? withSelfCandidate(base, selfOption) : base;
  }, [
    managerCandidates,
    engagement?.manager,
    wManagerId,
    managerLocked,
    selfOption,
    wSpecialistItId,
    wSpecialistTaxId,
  ]);
  const encargadoFieldOptions = useMemo(
    () => withSavedStaff(encargadoOptions, engagement?.encargado, wEncargadoId),
    [encargadoOptions, engagement?.encargado, wEncargadoId]
  );
  const specialistItFieldOptions = useMemo(
    () =>
      withSavedStaff(specialistItOptions, engagement?.specialist_it, wSpecialistItId).filter(
        (o) => o.value !== wManagerId
      ),
    [specialistItOptions, engagement?.specialist_it, wSpecialistItId, wManagerId]
  );
  const specialistTaxFieldOptions = useMemo(
    () =>
      withSavedStaff(specialistTaxOptions, engagement?.specialist_tax, wSpecialistTaxId).filter(
        (o) => o.value !== wManagerId
      ),
    [specialistTaxOptions, engagement?.specialist_tax, wSpecialistTaxId, wManagerId]
  );

  // ── Aviso de personal faltante (los dos campos obligatorios) ─────────────────────────────
  //
  // Se decide por ROL, no por presencia de categorías en cierto rango de display_order — si no,
  // evaluaría un criterio distinto al que filtra los selectores.
  //
  // Review de Codex #2: "sin candidatos" y "no se pudieron cargar los candidatos" NO son lo
  // mismo. El hook devuelve buckets vacíos también cuando el RPC falla (p. ej. frontend
  // desplegado antes de aplicar la migración), y tratar eso como "faltan roles" manda al usuario
  // a asignar roles que quizá ya existen. Solo se concluye "falta personal" sobre una respuesta
  // exitosa; el error se informa aparte y mientras carga no se afirma nada.
  //
  // Review de Codex #2 (0722-162): "sin candidatos" y "no se pudieron cargar los candidatos" NO
  // son lo mismo — el hook devuelve buckets vacíos también cuando el RPC falla, y tratar eso como
  // "faltan roles" manda al usuario a asignar roles que quizá ya existen.
  //
  // Review de Codex: se mira `isFetching`, no `isLoading`. Con datos en cache TanStack devuelve
  // isLoading:false y refetchea por detrás sirviendo el conjunto VIEJO — y como las mutaciones de
  // personal y de roles ahora invalidan esta query, ese refetch al montar es el camino normal, no
  // la excepción. Hasta que la respuesta llegue, los candidatos no son confiables: no se afirma
  // nada y no se deja crear (`refetchOnWindowFocus/Reconnect` están en false, así que esto no
  // produce parpadeos espontáneos — solo cubre la carga real).
  const teamSelectionResolved = !teamCandidatesFetching && !teamCandidatesError;
  const missingTeamRoles: string[] = [];
  if (teamSelectionResolved) {
    if (partnerFieldOptions.length === 0) missingTeamRoles.push(t("engagement.partner"));
    // 1110-220 plan_v5: en un no-Cliente falta Aprobador solo si ningún rol de los 14 tiene candidatos (sin rol
    // elegido la lista de personas está vacía a propósito).
    if (isAdministrativeFunction) {
      // Sin sociedad todavía (admin antes de elegir el cliente interno) no se afirma que falte: la lista se llena al elegirla.
      if (approverEnabled && approverResolved && !!selectedSocietyId && eligibleApprovers.length === 0) {
        missingTeamRoles.push(t("engagement.hoursApprover"));
      }
    } else if (managerFieldOptions.length === 0) {
      missingTeamRoles.push(t("engagement.manager"));
    }
  }
  const hasMissingTeamRoles = missingTeamRoles.length > 0;

  const teamBlocksCreation =
    hasMissingTeamRoles || teamCandidatesError || teamCandidatesFetching || !approverResolved;

  // ── BUG 0810-172: siembra del campo autoasignado ─────────────────────────────────────────
  //
  // `withSelfCandidate` solo agrega al creador a las OPCIONES; el valor de React Hook Form sigue
  // en su default vacío. Sin esta siembra el campo bloqueado queda vacío y sin salida: el trigger
  // muestra el placeholder, Zod corta con "Manager is required" antes del onSubmit, y como el
  // selector está deshabilitado el usuario no puede corregirlo — el trigger de BD
  // `trg_engagements_creator_team`, que canonizaría el valor, nunca se alcanza.
  //
  // `shouldDirty: false`: la autoasignación es del sistema, no una edición del usuario, así que no
  // debe disparar el aviso de "cambios sin guardar" (usePageLeaveLock / onDirtyChange).
  //
  // `wPartnerId`/`wManagerId` van en las dependencias para que la siembra NO sea de un solo
  // disparo: cubre el remonte y también el `form.reset` de `handleCreateAnother`, que devuelve el
  // campo a "" sin cambiar ninguna identidad.
  useEffect(() => {
    if (isEdit) return;
    // Ventana de clasificación: hasta saber el rol no se siembra nada (si no, se escribiría un
    // valor que después habría que revertir).
    if (classificationPending) return;
    if (!selfAssignedField || !selfOption) return;

    if (selfAssignedField === "partner_id" && wPartnerId !== selfOption.value) {
      form.setValue("partner_id", selfOption.value, { shouldDirty: false, shouldValidate: false });
    }
    if (selfAssignedField === "manager_id" && wManagerId !== selfOption.value) {
      form.setValue("manager_id", selfOption.value, { shouldDirty: false, shouldValidate: false });
    }
  }, [isEdit, classificationPending, selfAssignedField, selfOption, wPartnerId, wManagerId, form]);

  // Defer navigation until the success modal is dismissed (Close button or `X`), so
  // the user always sees the assigned code before leaving the form.
  const handleSuccessDialogClose = () => {
    setCreatedInfo(null);
    if (onSaveSuccess) {
      onSaveSuccess();
    } else {
      navigate("/engagements");
    }
  };

  // Create another: clear the modal, reset the form to creation defaults and policy
  // flags, and stay on the page. form.reset() clears isDirty, so no LeavePageDialog fires.
  const handleCreateAnother = () => {
    setCreatedInfo(null);
    // 1116-238: el alta nueva vuelve a precargar práctica/oficina de la ficha.
    profileOverriddenRef.current.clear();
    form.reset({
      engagement_name: "",
      name_description: "",
      name_area: "",
      anio_fiscal: suggestFiscalYear(),
      oficina: canChooseProfileScopeFreely ? undefined : derivedOficina,
      practica: canChooseProfileScopeFreely ? undefined : derivedPractica,
      funcion: administrativeMode ? 0 : FUNCION_CLIENTE,
      taxonomy_id: undefined,
      // 1116-238: para Talento Humano la sociedad sale del cliente interno, que también se vacía.
      society_id: canChooseProfileScopeFreely || hrProfileOverride ? undefined : derivedSocietyId,
      client_id: "",
      partner_id: "",
      manager_id: "",
      status: "active",
      engagement_state_override: "auto",
      sqr_id: null,
      encargado_id: null,
      specialist_it_id: null,
      specialist_tax_id: null,
      closing_date_option: undefined,
      closing_date_custom: undefined,
      contract_date: "",
      start_date: startOfDay(new Date()),
    });
    setWorkOrderRequired(true);
    setIsInternal(administrativeMode);
    setApprovalRequired(true);
    setOverrideOn(false);
    // BUG #0625-151 (Codex review): the previous engagement's contract was already uploaded
    // and linked — without this reset, the next engagement would start with that same file
    // "attached," pass the mandatory-contract check unnoticed, and link the same private
    // contract to a different engagement/team. Only clears local state, not the Storage object
    // (which correctly still belongs to the engagement just created).
    setContractFilePath(null);
    setContractFileName(null);
    setContractProgress(0);
    setContractError(null);
  };

  const handleGoToWorkMatrix = () => {
    const engagementId = createdInfo?.engagementId;
    setCreatedInfo(null);
    if (onGoToWorkMatrix) {
      onGoToWorkMatrix(engagementId);
    } else {
      navigate(engagementId ? `/worksheets/new?engagement=${encodeURIComponent(engagementId)}` : "/worksheets/new");
    }
  };

  // 1112-228: mismo patrón que handleGoToWorkMatrix; WorkOrderNew valida la preselección.
  const handleCreateWorkOrder = () => {
    const engagementId = createdInfo?.engagementId;
    setCreatedInfo(null);
    if (onCreateWorkOrder) {
      onCreateWorkOrder(engagementId);
    } else {
      navigate(engagementId ? `/work-orders/new?engagement=${encodeURIComponent(engagementId)}` : "/work-orders/new");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">
          {isEdit ? t("engagement.editEngagement") : t("engagement.newEngagement")}
        </h1>
        {isEdit && !readOnly && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive">
                <Trash2 className="h-4 w-4 mr-2" />
                {t("common.delete")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("engagement.deleteEngagement")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("common.confirmDelete", { name: engagement?.engagement_name })} {t("common.deleteWarning")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                <AlertDialogAction onClick={handleDelete} className="bg-destructive/70 text-destructive-foreground hover:bg-destructive">
                  {t("common.delete")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>

      {/* Review de Codex: SIN el guard `!isEdit`, a diferencia del aviso de roles faltantes de
          abajo. Un fallo de carga importa igual o más en edición: los selectores quedan vacíos
          (solo `withSavedStaff` rescata al asignado actual), así que el editor no puede elegir
          reemplazo — y sin este mensaje no tendría ninguna explicación de por qué. */}
      {teamCandidatesError && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{t("messages.teamCandidatesLoadError")}</AlertDescription>
        </Alert>
      )}

      {hasMissingTeamRoles && !isEdit && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t("messages.missingTeamRoles", { roles: missingTeamRoles.join(", ") })}
          </AlertDescription>
        </Alert>
      )}

      {/* BUG 0817-180 (review de Codex, 2026-08-28): fallo de carga del rol/ficha/catálogo — se
          muestra aparte de "perfil incompleto" para no acusar a la ficha de un problema técnico
          pasajero. Mismo patrón que `teamCandidatesError` arriba. */}
      {profileError && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{t("messages.profileLoadError")}</AlertDescription>
        </Alert>
      )}

      {/* BUG 0922-195 (review H2): fallo de allServices/societies en edición — mismo patrón que
          teamCandidatesError arriba (sin guard !isEdit), para no dejar Guardar deshabilitado sin
          ninguna explicación mientras el catálogo falló en vez de seguir cargando. */}
      {engagementCatalogError && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{t("messages.engagementCatalogLoadError")}</AlertDescription>
        </Alert>
      )}

      {/* BUG 0817-180: perfil incompleto para el creador restringido — fail-closed, con el
          detalle de qué falta en su ficha de personal. */}
      {missingProfileFields.length > 0 && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t("messages.profileIncompleteForEngagement", { fields: missingProfileFields.join(", ") })}
          </AlertDescription>
        </Alert>
      )}

      {/* BUG 0828-185: aviso explícito de solo-lectura -- antes el único indicio era la
          ausencia del botón Guardar, con todos los campos igual interactivos. */}
      {readOnly && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t(
              lockedByFinalized
                ? "engagement.finalizedNotice"
                : lockedBySignature
                  ? "engagement.lockedBySignatureNotice"
                  : "engagement.readOnlyNotice",
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* 1110-220 plan_v5 (Q5): admin puede editar un no-Cliente ya aprobado por el Socio, con advertencia. */}
      {isEdit && isAdmin && signedByPartner && (
        <Alert className="border-warning/50 bg-warning/10 [&>svg]:text-warning">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{t("engagement.adminEditSignedWarning")}</AlertDescription>
        </Alert>
      )}

      {/* BUG 0817-178: admin puede editar o reabrir un encargo Finalizado, con advertencia. */}
      {isEdit && isAdmin && isFinalized && (
        <Alert className="border-warning/50 bg-warning/10 [&>svg]:text-warning">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{t("engagement.adminEditFinalizedWarning")}</AlertDescription>
        </Alert>
      )}

      {/* 1110-220 plan_v5 (§6.5): firma del Socio de un no-Cliente sin OT. */}
      {isEdit && engagement && needsEngagementPartnerApproval(engagement) && (
        <EngagementPartnerApprovalCard
          engagement={engagement}
          myStaffId={staffRecord?.staff_id ?? null}
          roleKey={roleKey}
          hasUnsavedChanges={hasUnsavedChanges}
          actionsLocked={lockedByFinalized}
        />
      )}

      <div className="bg-card rounded-xl border border-border p-6">
        <Form {...form}>
          <form ref={formRef} onSubmit={form.handleSubmit(onSubmit, focusFirstInvalidField)} className="space-y-6">

            <div className="border border-border bg-background/50 rounded-xl p-8">
              <div className="space-y-6">
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <h3 className="font-medium text-lg">{t("common.basicInfo")}</h3>
                <div className="flex items-center gap-3 flex-wrap">
                  {/* 0722-157 (feedback): el Código del Encargo se muestra junto al Estado en
                      el encabezado, en vez de ocupar un lugar en la grilla de Clasificación. */}
                  {isEdit ? (
                    <Input
                      data-testid="engagement-code-readonly"
                      aria-label={t("engagement.engagementCode")}
                      value={engagement?.engagement_code ?? ""}
                      readOnly
                      disabled
                      // 0722-157 (feedback): conservar el mismo dorado/warning de la vista de
                      // creación — antes esta vista solo tenía el borde, sin el relleno/texto.
                      className="h-8 w-40 font-mono border-warning/40 bg-warning/10 text-warning disabled:!opacity-100"
                    />
                  ) : (
                    <div className="space-y-0.5">
                      <div
                        data-testid="engagement-code-preview"
                        aria-label={t("engagement.engagementCode")}
                        className="flex h-8 items-center rounded-md border border-warning/30 bg-warning/10 px-3 text-xs"
                      >
                        {previewIncomplete ? (
                          <span className="text-muted-foreground">{t("engagement.engagementCode")}</span>
                        ) : (
                          <span className="font-mono text-warning">
                            {previewCodePrefix}
                            <span className="text-warning/60">---</span>
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground">{t("engagement.codePreviewHelp")}</p>
                    </div>
                  )}

                  {/* FEAT 0602-135 (0722-157: movido al encabezado, sin el toggle del Gerente):
                      Admin edita con <Select> los 8 estados + Automático; el resto ve el badge de
                      solo lectura, reutilizando el patrón de la tabla de Encargos. */}
                  {isEdit && isAdmin ? (
                    <FormField
                      control={form.control}
                      name="engagement_state_override"
                      render={({ field }) => (
                        <FormItem className="space-y-0">
                          <Select onValueChange={field.onChange} value={field.value ?? "auto"}>
                            <FormControl>
                              <SelectTrigger
                                className="h-8 w-[180px] [&_svg]:text-info [&_svg]:opacity-100"
                                aria-label={t("engagement.status")}
                              >
                                {/* 0722-157 (feedback): cuando sigue el derivado de la OT
                                    ("auto"), mostrar el estado real vigente en vez de la
                                    palabra "Automático" — mucho más claro de un vistazo. */}
                                <SelectValue>
                                  {field.value && field.value !== "auto"
                                    ? t(engagementStateI18nKey(Number(field.value)))
                                    : savedEffectiveState
                                      ? t(engagementStateI18nKey(savedEffectiveState))
                                      : t("engagementState.auto")}
                                </SelectValue>
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="auto">{t("engagementState.auto")}</SelectItem>
                              {ENGAGEMENT_STATES.map((s) => (
                                <SelectItem key={s} value={String(s)}>
                                  {t(engagementStateI18nKey(s))}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </FormItem>
                      )}
                    />
                  ) : savedEffectiveState ? (
                    <Badge variant="outline" className={engagementStateBadgeClass(savedEffectiveState)}>
                      {t(engagementStateI18nKey(savedEffectiveState))}
                    </Badge>
                  ) : (
                    // 0722-157 (feedback): al crear todavía no existe un encargo (ni OT), así
                    // que "Pendiente" (1) describe mejor el punto de partida que "Automático".
                    <Badge variant="outline" className={engagementStateBadgeClass(EngagementState.Pendiente)}>
                      {t(engagementStateI18nKey(EngagementState.Pendiente))}
                    </Badge>
                  )}
                </div>
              </div>

              {/* Ajuste administrativas (2026-12-07): sin Servicio (oculto en no-Cliente) la fila pasa a dos columnas. */}
              <div className={cn("grid grid-cols-1 gap-4", isAdministrativeFunction ? "md:grid-cols-2" : "md:grid-cols-3")}>
                <FormField
                  control={form.control}
                  name="client_id"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("engagement.client")} <span className="text-destructive">*</span></FormLabel>
                      {/* Cliente: lista larga, con buscador. Administrativos: solo los clientes internos. */}
                      {!isAdministrativeFunction ? (
                        <ClientCombobox
                          clients={clientOptions}
                          value={field.value}
                          onChange={field.onChange}
                          disabled={readOnly}
                        />
                      ) : (
                      <Select
                        disabled={readOnly || !!singleAdministrativeClientId}
                        // La sociedad la deriva el efecto de arriba, no este handler: derivar acá
                        // era de un solo disparo y no reintentaba si el catálogo de sociedades
                        // llegaba después (review fix, Greptile).
                        // BUG 0922-195 (review H1): mismo blindaje que Sociedad/Práctica/Función
                        // contra el "" espurio de Radix — sin esto, el `initialClientId` de un
                        // cliente inactivo (visible ahora en clientOptions) se perdía apenas el
                        // Select montaba, porque Radix dispara onValueChange("") cuando cree que
                        // no hay ningún <SelectItem> que empareje el value todavía.
                        onValueChange={(v) => { if (v !== "") field.onChange(v); }}
                        value={field.value}
                      >
                        <FormControl>
                          <SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100">
                            <SelectValue placeholder={t("engagement.selectClient")} />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {visibleClientOptions.map((client) => (
                            <SelectItem key={client.client_id} value={client.client_id}>
                              {client.client_legal_name}
                              {` — ${societyOptions.find((society) => society.society_id === administrativeSocietyIdByClientId.get(client.client_id))?.name ?? t("engagement.society")}`}
                              {!client.is_active && ` (${t("status.inactive")})`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      )}
                      {selectedClientInactive && !form.formState.errors.client_id && (
                        <Alert variant="destructive" className="mt-2">
                          <AlertDescription>{t("engagement.clientPendingActivation")}</AlertDescription>
                        </Alert>
                      )}
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField control={form.control} name="society_id" render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("engagement.society")} <span className="text-destructive">*</span></FormLabel>
                    <Select
                      // Review fix (Codex): en el ALTA de una función administrativa la sociedad
                      // la deriva el cliente interno elegido (ver el onValueChange del selector
                      // de cliente). Dejarla editable —admin y senior_partner tienen
                      // canChooseProfileScopeFreely— ofrecía un par cliente/sociedad que
                      // enforce_administrative_engagement_rules() rechaza siempre: las dos
                      // opciones se presentaban como válidas y el guardado moría en el trigger.
                      //
                      // En EDICIÓN no se bloquea, y no es una concesión: el trigger revalida el
                      // par cuando cambia cualquiera de los dos, y ahí el selector de cliente
                      // sigue habilitado. Bloquear sólo la sociedad dejaría al admin sin forma de
                      // re-emparejar — justo la reparación que el trigger espera. Además 0722-157
                      // le concede explícitamente esa edición (EngagementForm.society.test.tsx).
                      disabled={isEdit
                        ? (!isAdmin || readOnly)
                        : (isAdministrativeFunction || !canChooseProfileScopeFreely)}
                      // BUG 0922-195: Radix puede disparar onValueChange("") cuando el <Select>
                      // pierde momentáneamente su SelectItem seleccionado (catálogo resolviendo);
                      // propagar ese "" borraría un valor válido ya sembrado por el efecto de arriba.
                      onValueChange={(v) => { if (v !== "") field.onChange(v); }}
                      value={field.value ?? ""}
                    >
                      <FormControl><SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100"><SelectValue placeholder={t("engagement.selectSociety")} /></SelectTrigger></FormControl>
                      <SelectContent>
                        {societyOptions.map((soc) => (
                          <SelectItem key={soc.society_id} value={soc.society_id}>
                            {soc.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {/* BUG 0817-180: el creador restringido ve estos tres campos pre-llenados
                        y bloqueados — la elección libre es solo de admin/senior_partner (y, desde
                        1116-238, de Talento Humano en el alta administrativa, vía cliente interno).
                        0722-160: en el alta de una función administrativa la sociedad sale del
                        cliente interno para cualquier rol, así que el motivo del bloqueo es otro. */}
                    {!isEdit && isAdministrativeFunction ? (
                      <p className="text-xs text-muted-foreground">{t("engagement.societyFromInternalClientHint")}</p>
                    ) : !isEdit && !canChooseProfileScopeFreely && (
                      <p className="text-xs text-muted-foreground">{t("engagement.profileScopeHint")}</p>
                    )}
                    <FormMessage />
                  </FormItem>
                )} />

                {/* Ajuste administrativas (2026-12-07): en no-Cliente el Servicio no aplica: se oculta (alta y
                    edición) y el payload envía taxonomy_id NULL. */}
                {!isAdministrativeFunction && (
                  <FormField
                    control={form.control}
                    name="taxonomy_id"
                    render={({ field, fieldState }) => (
                      <FormItem>
                        <FormLabel>
                          {t("engagement.taxonomy")}
                          {form.watch("funcion") === FUNCION_CLIENTE && (
                            <span className="text-destructive"> *</span>
                          )}
                        </FormLabel>
                        <TaxonomyCombobox
                          taxonomies={activeTaxonomyOptions}
                          value={field.value}
                          onValueChange={field.onChange}
                          showNoAplica={form.watch("funcion") !== FUNCION_CLIENTE}
                          aria-invalid={!!fieldState.error}
                          disabled={readOnly}
                        />
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="min-w-0 space-y-4">
                <FormField
                  control={form.control}
                  name="engagement_name"
                  render={({ field }) => manualAdministrativeName ? (
                    // No-Cliente con el formato ADM apagado: nombre libre, como antes.
                    <FormItem>
                      <FormLabel>{t("engagement.name")} <span className="text-destructive">*</span></FormLabel>
                      <FormControl>
                        <Input maxLength={ENGAGEMENT_NAME_MAX_LENGTH} disabled={readOnly} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  ) : (
                    <FormItem>
                      {/* Sin asterisco: no se escribe, lo arma el sistema. */}
                      <FormLabel>{t("engagement.name")}</FormLabel>
                      {/* El input real queda solo para lectores de pantalla y el formulario; lo visible
                          es la caja de abajo, que recorta SOLO la razón social ("COMPAÑÍA BOLIVIANA DE… ·
                          AUD · 31/12/2026") para que práctica/función y fecha se vean siempre, con el
                          separador en negrita. Se guarda completo y en texto plano. */}
                      <FormControl>
                        <input
                          readOnly
                          tabIndex={-1}
                          className="sr-only"
                          disabled={readOnly}
                          {...field}
                        />
                      </FormControl>
                      <div
                        aria-hidden="true"
                        data-testid="engagement-name-display"
                        title={field.value || undefined}
                        className={cn(
                          "flex h-10 w-full min-w-0 items-center overflow-hidden rounded-md border border-input bg-muted px-3 text-sm",
                          readOnly && "cursor-not-allowed opacity-50",
                        )}
                      >
                        {field.value && field.value !== generatedEngagementName ? (
                          // Nombre guardado que no sigue el formato (encargo viejo sin cambios).
                          <span className="truncate">{field.value}</span>
                        ) : isAdministrativeFunction ? (
                          // No-Cliente: "ADM <ÁREA> <Descripción>"; la descripción se recorta si no entra.
                          <>
                            <span className="shrink-0 whitespace-pre">
                              {"ADM "}
                              <span className={cn(!engagementNamePreview.area && "italic text-muted-foreground")}>
                                {engagementNamePreview.area ?? t("engagement.namePartArea")}
                              </span>
                              {" "}
                            </span>
                            <span
                              className={cn("min-w-0 truncate", !engagementNamePreview.description && "italic text-muted-foreground")}
                              data-testid="engagement-name-description"
                            >
                              {engagementNamePreview.description ?? t("engagement.namePartDescription")}
                            </span>
                          </>
                        ) : (
                          <>
                            <span
                              className={cn("min-w-0 truncate", !engagementNamePreview.client && "italic text-muted-foreground")}
                            >
                              {generatedNameSegments?.client ?? engagementNamePreview.client ?? t("engagement.namePartClient")}
                            </span>
                            <span className="shrink-0 whitespace-pre" data-testid="engagement-name-details">
                              {[
                                { key: "service", value: engagementNamePreview.service, label: t("engagement.namePartService") },
                                { key: "closing", value: engagementNamePreview.closingDate, label: t("engagement.namePartClosingDate") },
                              ].map((part) => (
                                <span key={part.key}>
                                  <strong className="font-bold">{ENGAGEMENT_NAME_SEPARATOR}</strong>
                                  <span className={cn(!part.value && "italic text-muted-foreground")}>
                                    {part.value ?? part.label}
                                  </span>
                                </span>
                              ))}
                            </span>
                          </>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t(isAdministrativeFunction ? "engagement.nameAutoHelperAdministrative" : "engagement.nameAutoHelper")}
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                </div>

                {/* 2026-12-24 (pedido del equipo): fecha del contrato y contrato en una sola fila, la fecha
                    primero. En movil se apilan en el mismo orden; si solo se ve uno, ocupa la fila entera. */}
                <div className="min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-4 content-start">
                {/* 2026-12-22 (Cobranzas): fecha del contrato. Solo encargos Cliente; los administrativos
                    siguen igual. Obligatoria al crear; en edicion se completa en los encargos anteriores. */}
                {showContractDate && (
                  <FormField
                    control={form.control}
                    name="contract_date"
                    render={({ field, fieldState }) => (
                      <FormItem className={cn("flex min-w-0 flex-col", !showContractSection && "sm:col-span-2")}>
                        <FormLabel>
                          {t("engagement.contractDate")}
                          {!isEdit && <span className="text-destructive"> *</span>}
                        </FormLabel>
                        <FormControl>
                          <DateField
                            id="engagement-contract-date"
                            testId="engagement-contract-date"
                            value={field.value ?? ""}
                            onChange={(v) => {
                              field.onChange(v);
                              if (v) form.clearErrors("contract_date");
                            }}
                            disabled={readOnly}
                            allowClear={isEdit}
                            className={cn(fieldState.error && "border-destructive")}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {showContractSection && (
                  <div className={cn("min-w-0 space-y-2", !showContractDate && "sm:col-span-2")}>
                    <Label className={cn(contractError && "text-destructive")}>
                      {t(attachmentKeys.label)}
                      {!isEdit && selectedFuncion === FUNCION_CLIENTE && !effectiveIsInternal && <span className="text-destructive"> *</span>}
                    </Label>

                    {!isEdit ? (
                      <div className="">
                        {contractFilePath ? (
                          <div className="flex h-10 items-center gap-2 px-3 border rounded-md bg-muted/50">
                            <FileText className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                            <span className="text-sm truncate flex-1">{contractFileName}</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              onClick={handleRemoveContractFile}
                              aria-label={t("engagement.removeContract")}
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          </div>
                        ) : (
                          <div>
                            {/* 0722-157 (feedback): the hidden file input still counts as a
                                sibling for `space-y-*`, which was pushing the Button below the
                                height of "Nombre del Encargo" — no gap needed since it's hidden. */}
                            <input
                              ref={contractFileInputRef}
                              type="file"
                              accept="application/pdf"
                              onChange={handleContractFileSelect}
                              className="hidden"
                              id="engagement-contract-upload"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              aria-invalid={!!contractError}
                              onClick={() => contractFileInputRef.current?.click()}
                              disabled={contractUploading}
                              className="h-10 w-full justify-start font-normal"
                            >
                              <Upload className="h-4 w-4 mr-2 text-info" />
                              {t(attachmentKeys.upload)}
                            </Button>
                            {contractUploading && <Progress value={contractProgress} className="h-2 mt-2" />}
                          </div>
                        )}
                        {contractError && (
                          <p className="text-sm font-medium text-destructive">{contractError}</p>
                        )}
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleDownloadContract}
                        disabled={downloadingContract}
                        className="w-full justify-start font-normal"
                      >
                        <FileText className="h-4 w-4 mr-2" />
                        {t(attachmentKeys.download)}
                      </Button>
                    )}
                  </div>
                )}
                </div>
              </div>
              </div>

            <div className="space-y-6 mt-6">
              {/* 0722-157 (feedback): se quita el h3 "Fechas" — la sección ya queda clara por
                  su posición inmediatamente debajo de Información Básica. */}
              {datesLockedByState && (
                <p className="text-xs text-muted-foreground">{t("engagement.datesLockedByState")}</p>
              )}
              <div className={cn(
                "grid grid-cols-1 sm:grid-cols-3 gap-4",
                wClosingOption === "Otro" ? "md:grid-cols-4" : "md:grid-cols-3"
              )}>

                <FormField
                  control={form.control}
                  name="start_date"
                  render={({ field }) => (
                    <FormItem className="flex flex-col">
                      <FormLabel>{t("engagement.startDate")} <span className="text-destructive">*</span></FormLabel>
                      <Popover>
                        <PopoverTrigger asChild>
                          <FormControl>
                            <Button
                              variant="outline"
                              disabled={datesLockedByState || readOnly}
                              className={cn(
                                "w-full pl-3 text-left font-normal",
                                !field.value && "text-muted-foreground"
                              )}
                            >
                              {field.value ? format(field.value, "dd/MM/yyyy") : t("common.pickDate")}
                              <CalendarIcon className="ml-auto h-4 w-4 text-info" />
                            </Button>
                          </FormControl>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={field.value}
                            onSelect={field.onChange}
                            disabled={effectiveMinStartDate ? (date) => isBefore(startOfDay(date), effectiveMinStartDate) : undefined}
                            initialFocus
                            className="pointer-events-auto"
                          />
                        </PopoverContent>
                      </Popover>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="end_date"
                  render={({ field }) => (
                    <FormItem className="flex flex-col">
                      <FormLabel>{t("engagement.endDate")} <span className="text-destructive">*</span></FormLabel>
                      <Popover>
                        <PopoverTrigger asChild>
                          <FormControl>
                            <Button
                              variant="outline"
                              disabled={datesLockedByState || readOnly}
                              className={cn(
                                "w-full pl-3 text-left font-normal",
                                !field.value && "text-muted-foreground"
                              )}
                            >
                              {field.value ? format(field.value, "dd/MM/yyyy") : t("common.pickDate")}
                              <CalendarIcon className="ml-auto h-4 w-4 text-info" />
                            </Button>
                          </FormControl>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={field.value}
                            onSelect={field.onChange}
                            disabled={(date) => {
                              const startDate = form.getValues("start_date");
                              if (startDate) return isBefore(startOfDay(date), startOfDay(startDate));
                              if (minStartDate) return isBefore(startOfDay(date), minStartDate);
                              return false;
                            }}
                            initialFocus
                            className="pointer-events-auto"
                          />
                        </PopoverContent>
                      </Popover>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField control={form.control} name="closing_date_option" render={({ field }) => (
                  <FormItem className="flex flex-col">
                    <FormLabel>{t("engagement.closingDate")} <span className="text-destructive">*</span></FormLabel>
                    <Select
                      disabled={isEdit && (!canEditClosing || (overrideOn && !isAdmin) || datesLockedByState)}
                      onValueChange={field.onChange}
                      value={field.value ?? ""}
                    >
                      <FormControl><SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100"><SelectValue placeholder={t("engagement.selectClosingDate")} /></SelectTrigger></FormControl>
                      <SelectContent>
                        {closingDateOptions.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {format(opt.date, "dd/MM/yyyy")}
                          </SelectItem>
                        ))}
                        <SelectItem value="Otro">{t("engagement.closingDate_otro")}</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )} />

                {wClosingOption === "Otro" && (
                  <FormField
                    control={form.control}
                    name="closing_date_custom"
                    render={({ field }) => (
                      <FormItem className="flex flex-col">
                        <FormLabel>{t("engagement.closingDateCustom")} <span className="text-destructive">*</span></FormLabel>
                        <Popover>
                          <PopoverTrigger asChild>
                            <FormControl>
                              <Button
                                type="button"
                                variant="outline"
                                disabled={isEdit && (!canEditClosing || (overrideOn && !isAdmin) || datesLockedByState)}
                                className={cn(
                                  "w-full pl-3 text-left font-normal",
                                  !field.value && "text-muted-foreground"
                                )}
                              >
                                {field.value ? format(field.value, "dd/MM/yyyy") : t("common.pickDate")}
                                <CalendarIcon className="ml-auto h-4 w-4 text-info" />
                              </Button>
                            </FormControl>
                          </PopoverTrigger>
                          <PopoverContent className="w-auto p-0" align="start">
                            <Calendar
                              mode="single"
                              selected={field.value}
                              onSelect={field.onChange}
                              initialFocus
                              className="pointer-events-auto"
                            />
                          </PopoverContent>
                        </Popover>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
              </div>
              </div>

              <div className="mt-8">
              {/* 0722-157 (feedback): se quita el h3 "Clasificación" — la separación con
                  Fechas la marca el `mt-8` de este bloque. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                <FormField control={form.control} name="anio_fiscal" render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("engagement.anioFiscal")} <span className="text-destructive">*</span></FormLabel>
                    {showOverrideSelect ? (
                      <Select
                        onValueChange={(v) => field.onChange(Number(v))}
                        value={field.value ? String(field.value) : ""}
                      >
                        <FormControl><SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100"><SelectValue placeholder={t("engagement.selectAnioFiscal")} /></SelectTrigger></FormControl>
                        <SelectContent>
                          {fiscalYearOptions.map((fy) => (
                            <SelectItem key={fy} value={String(fy)}>{fy}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        data-testid="anio-fiscal-derived"
                        readOnly
                        disabled
                        value={field.value ?? ""}
                        className="font-mono"
                      />
                    )}
                    {isAdmin && !isAdministrativeFunction && (
                      <div className="flex items-center gap-2 pt-1">
                        {/* BUG 0922-195 (review H7): deshabilitado mientras isEdit && !engagementLoaded
                            — keepDirtyValues (H5) protege los campos de RHF, pero este switch vive en
                            useState y lo pisa el mismo populate effect en cuanto el catálogo resuelve. */}
                        <Switch
                          checked={overrideOn}
                          onCheckedChange={handleOverrideToggle}
                          disabled={isEdit && !engagementLoaded}
                        />
                        <span className="text-xs text-muted-foreground">{t("engagement.fiscalYearOverride")}</span>
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground">{t("engagement.fiscalYearHelper")}</p>
                    <FormMessage />
                  </FormItem>
                )} />

                <FormField control={form.control} name="oficina" render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("engagement.oficina")} <span className="text-destructive">*</span></FormLabel>
                    <Select
                      disabled={isEdit || !profileScopeEditable}
                      // 1116-238: un "" espurio de Radix sería `Number("") = 0` ("Ambos") y además
                      // marcaría la oficina como elegida a mano, así que se ignora como en Práctica.
                      onValueChange={(v) => {
                        if (v === "") return;
                        profileOverriddenRef.current.add("oficina");
                        field.onChange(Number(v));
                      }}
                      value={field.value != null ? String(field.value) : ""}
                    >
                      <FormControl><SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100"><SelectValue placeholder={t("engagement.selectOficina")} /></SelectTrigger></FormControl>
                      <SelectContent>
                        <SelectItem value="0">{t("engagement.oficina_ambos")}</SelectItem>
                        <SelectItem value="1">{t("engagement.oficina_laPaz")}</SelectItem>
                        <SelectItem value="2">{t("engagement.oficina_santaCruz")}</SelectItem>
                      </SelectContent>
                    </Select>
                    {!isEdit && !profileScopeEditable && (
                      <p className="text-xs text-muted-foreground">{t("engagement.profileScopeHint")}</p>
                    )}
                    <FormMessage />
                  </FormItem>
                )} />

                <FormField control={form.control} name="practica" render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("engagement.practica")} <span className="text-destructive">*</span></FormLabel>
                    <Select
                      disabled={serviceSelectDisabled}
                      // BUG 0922-195: mismo blindaje que Sociedad — un "" espurio de Radix aquí
                      // se convertía en `Number("") = 0`, un código de práctica potencialmente real.
                      onValueChange={(v) => {
                        if (v === "") return;
                        profileOverriddenRef.current.add("practica");
                        field.onChange(Number(v));
                      }}
                      value={field.value != null ? String(field.value) : ""}
                    >
                      <FormControl><SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100"><SelectValue placeholder={t("engagement.selectPractica")} /></SelectTrigger></FormControl>
                      <SelectContent>
                        {activeServiceOptions.map((s) => (
                          <SelectItem key={s.code} value={String(s.code)}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {!isEdit && !profileScopeEditable && (
                      <p className="text-xs text-muted-foreground">{t("engagement.profileScopeHint")}</p>
                    )}
                    <FormMessage />
                  </FormItem>
                )} />

                <FormField control={form.control} name="funcion" render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("engagement.funcion")} <span className="text-destructive">*</span></FormLabel>
                    <Select
                      // 1110-220 plan_v3 (N18): fuera de Encargos Administrativos la función es Cliente fija.
                      disabled={isEdit || !(canChooseFuncionFreely && administrativeMode)}
                      // BUG 0922-195: mismo blindaje que Sociedad/Práctica contra el "" espurio de Radix.
                      onValueChange={(v) => { if (v !== "") field.onChange(Number(v)); }}
                      value={field.value !== undefined ? String(field.value) : ""}
                    >
                      <FormControl><SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100"><SelectValue placeholder={t("engagement.selectFuncion")} /></SelectTrigger></FormControl>
                      <SelectContent>
                        {/* 1110-220 plan_v3 (N18): Encargos = solo Cliente; Encargos Administrativos =
                            solo no-Cliente. En edición todas, para pintar el valor guardado. */}
                        {(administrativeMode || isEdit) && <SelectItem value="0">{t("engagement.funcion_adm")}</SelectItem>}
                        {(!administrativeMode || isEdit) && <SelectItem value="1">{t("engagement.funcion_cli")}</SelectItem>}
                        {(administrativeMode || isEdit) && <SelectItem value="2">{t("engagement.funcion_cap")}</SelectItem>}
                        {/* 1110-220 plan_v3 (N13): Control de Calidad solo lo crea admin; Talento
                            Humano crea Administrativa y Capacitación. En edición se muestra igual
                            (el Select está deshabilitado y tiene que poder pintar el valor guardado). */}
                        {((isAdmin && administrativeMode) || isEdit) && <SelectItem value="3">{t("engagement.funcion_calidad")}</SelectItem>}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )} />

                {/* Solo no-Cliente: área + descripción del nombre "ADM <ÁREA> <Descripción>". La
                    descripción es lo que distingue a cada administrativo ("Vacación", "Feriado"…). Van después
                    de Función porque dependen de ella (Capacitación y Control de Calidad fijan el área). */}
                {structuredAdministrativeName && (
                  <div className="col-span-full grid grid-cols-1 sm:grid-cols-[12rem_minmax(0,1fr)] gap-4">
                  <FormField
                    control={form.control}
                    name="name_area"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t("engagement.nameArea")} <span className="text-destructive">*</span></FormLabel>
                        <Select
                          // Remonta al cambiar la función: la lista de áreas cambia (5 o 1 fija) y
                          // Radix no debe arrastrar el valor anterior. Ignora el "" espurio de Radix.
                          key={selectedFuncion ?? "none"}
                          value={fixedNameArea ?? (field.value || undefined)}
                          onValueChange={(v) => { if (v !== "") field.onChange(v); }}
                          disabled={readOnly || fixedNameArea != null}
                        >
                          <FormControl>
                            <SelectTrigger className="[&_svg]:text-info [&_svg]:opacity-100">
                              <SelectValue placeholder={t("engagement.namePartArea")} />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {administrativeAreaOptions(selectedFuncion).map((area) => (
                              <SelectItem key={area} value={area}>
                                {area} - {t(`engagement.nameAreas.${area}`)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="name_description"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t("engagement.nameDescription")} <span className="text-destructive">*</span></FormLabel>
                        <FormControl>
                          <Input
                            placeholder={t("engagement.nameDescriptionPlaceholder")}
                            maxLength={ENGAGEMENT_NAME_DESCRIPTION_MAX_LENGTH}
                            disabled={readOnly}
                            {...field}
                            value={field.value ?? ""}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  </div>
                )}
              </div>
              </div>
            </div>

            <div className="border border-border bg-background/50 rounded-xl p-8">
              <div className="space-y-4">
              <h3 className="font-medium text-lg">{t("common.team")}</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <FormField
                  control={form.control}
                  name="partner_id"
                  render={({ field }) => (
                    <StaffCombobox
                      label={t("engagement.partner")}
                      required
                      placeholder={t("engagement.selectPartner")}
                      searchPlaceholder={t("engagement.searchStaff")}
                      noResultsText={t("engagement.noStaffFound")}
                      noAplicaText={t("engagement.noAplica")}
                      options={partnerFieldOptions}
                      value={field.value || null}
                      onChange={(v) => field.onChange(v ?? "")}
                      showNoAplica={false}
                      // Un merge dejó dos atributos `disabled` acá: el de 0722-162 (candidatos
                      // no confiables) y el de 0810-172 (autoasignación). En JSX gana el último,
                      // así que la primera condición quedaba inerte en los DOS campos
                      // obligatorios. Se combinan.
                      disabled={!teamSelectionResolved || teamLockPending || partnerLocked || readOnly}
                      helperText={partnerLocked ? t("engagement.selfAssignedLocked") : undefined}
                    />
                  )}
                />

                {/* 1110-220 (operador 2026-11-12): en un no-Cliente solo Socio y Aprobador de horas. SQR, Encargado y
                    Especialistas se ocultan (solo visual; los valores guardados no se tocan). */}
                {!isAdministrativeFunction && (
                  <FormField
                    control={form.control}
                    name="sqr_id"
                    render={({ field }) => (
                      <StaffCombobox
                        label={t("engagement.sqr")}
                        placeholder={t("engagement.selectSqr")}
                        searchPlaceholder={t("engagement.searchStaff")}
                        noResultsText={t("engagement.noStaffFound")}
                        noAplicaText={t("engagement.noAplica")}
                        options={sqrFieldOptions}
                        disabled={!teamSelectionResolved || readOnly}
                        value={field.value ?? null}
                        onChange={field.onChange}
                      />
                    )}
                  />
                )}

                {/* Solo quien elige ve el selector de Rol; en solo lectura basta la persona (sin catálogo no hay rol que mostrar). */}
                {isAdministrativeFunction && approverEnabled && (
                  <div className="space-y-2">
                    <Label htmlFor="hours-approver-role">
                      {t("engagement.hoursApproverRole")}
                      <span className="text-destructive"> *</span>
                    </Label>
                    <Select
                      value={approverRole ?? ""}
                      onValueChange={(v) => {
                        setApproverRole(v);
                        // Cambiar de rol limpia la persona: la anterior no es de este rol.
                        form.setValue("manager_id", "", { shouldDirty: true, shouldValidate: false });
                      }}
                      disabled={!approverEnabled || !approverResolved || readOnly}
                    >
                      <SelectTrigger id="hours-approver-role">
                        <SelectValue placeholder={t("engagement.selectHoursApproverRole")} />
                      </SelectTrigger>
                      <SelectContent>
                        {approverRoleOptions.map((roleKeyOption) => (
                          <SelectItem key={roleKeyOption} value={roleKeyOption}>
                            {t(`authz.role.${roleKeyOption}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {approverError && (
                      <p className="text-xs text-destructive">{t("engagement.hoursApproverLoadError")}</p>
                    )}
                  </div>
                )}

                <FormField
                  control={form.control}
                  name="manager_id"
                  render={({ field }) => (
                    <StaffCombobox
                      label={t(isAdministrativeFunction ? "engagement.hoursApprover" : "engagement.manager")}
                      required
                      placeholder={t(isAdministrativeFunction ? "engagement.selectHoursApprover" : "engagement.selectManager")}
                      searchPlaceholder={t("engagement.searchStaff")}
                      noResultsText={t("engagement.noStaffFound")}
                      noAplicaText={t("engagement.noAplica")}
                      options={managerFieldOptions}
                      value={field.value || null}
                      onChange={(v) => field.onChange(v ?? "")}
                      showNoAplica={false}
                      // Un merge dejó dos atributos `disabled` acá: el de 0722-162 (candidatos
                      // no confiables) y el de 0810-172 (autoasignación). En JSX gana el último,
                      // así que la primera condición quedaba inerte en los DOS campos
                      // obligatorios. Se combinan. 1110-220 plan_v5: en no-Cliente, además, sin rol
                      // elegido no se ofrece a nadie.
                      disabled={
                        !teamSelectionResolved ||
                        teamLockPending ||
                        managerLocked ||
                        readOnly ||
                        (isAdministrativeFunction && (!approverEnabled || !approverResolved || !approverRole))
                      }
                      helperText={
                        managerLocked
                          ? t("engagement.selfAssignedLocked")
                          : isAdministrativeFunction
                            ? t("engagement.hoursApproverHelp")
                            : undefined
                      }
                    />
                  )}
                />

                {!isAdministrativeFunction && (
                  <FormField
                    control={form.control}
                    name="encargado_id"
                    render={({ field }) => (
                      <StaffCombobox
                        label={t("engagement.encargado")}
                        placeholder={t("engagement.selectEncargado")}
                        searchPlaceholder={t("engagement.searchStaff")}
                        noResultsText={t("engagement.noStaffFound")}
                        noAplicaText={t("engagement.noAplica")}
                        options={encargadoFieldOptions}
                        disabled={!teamSelectionResolved || readOnly}
                        value={field.value ?? null}
                        onChange={field.onChange}
                      />
                    )}
                  />
                )}

                {!isAdministrativeFunction && (
                  <FormField
                    control={form.control}
                    name="specialist_it_id"
                    render={({ field }) => (
                      <StaffCombobox
                        label={t("engagement.specialistIt1")}
                        placeholder={t("engagement.selectSpecialistIt1")}
                        searchPlaceholder={t("engagement.searchStaff")}
                        noResultsText={t("engagement.noStaffFound")}
                        noAplicaText={t("engagement.noAplica")}
                        options={specialistItFieldOptions}
                        disabled={!teamSelectionResolved || readOnly}
                        value={field.value ?? null}
                        onChange={field.onChange}
                      />
                    )}
                  />
                )}

                {!isAdministrativeFunction && (
                  <FormField
                    control={form.control}
                    name="specialist_tax_id"
                    render={({ field }) => (
                      <StaffCombobox
                        label={t("engagement.specialistTax1")}
                        placeholder={t("engagement.selectSpecialistTax1")}
                        searchPlaceholder={t("engagement.searchStaff")}
                        noResultsText={t("engagement.noStaffFound")}
                        noAplicaText={t("engagement.noAplica")}
                        options={specialistTaxFieldOptions}
                        disabled={!teamSelectionResolved || readOnly}
                        value={field.value ?? null}
                        onChange={field.onChange}
                      />
                    )}
                  />
                )}
              </div>
              </div>
            </div>

            {/* Fase 5 (plan_v2.md §6): la administración de assignments SOLO se muestra para un
                Engagement ya persistido — EngagementNew nunca renderiza esta sección. Guardado
                independiente: la card tiene sus propios botones, el submit de arriba nunca la
                toca. */}
            {/* Fase 7 (plan v2 §B.4#4): con el flag apagado se omite la sección completa —
                ambas ramas dependen del Scheduler, dejar solo el placeholder sería un
                huérfano sin sentido. */}
            {isSchedulerEnabled() && (isEdit && engagement ? (
              <div id="asignaciones" className="border border-border bg-background/50 rounded-xl p-8 space-y-4 scroll-mt-4">
                <StaffAssignmentsCard
                  engagement={engagement}
                  onDirtyChange={setAssignmentsDirty}
                  // 1110-220: en un no-Cliente el equipo lo escriben admin, el TH creador y el Socio (Calidad: admin y
                  // Socio), no el Aprobador de horas ni otro TH. Espejo de save_engagement_assignments.
                  // Además, un no-Cliente SIN OT no carga horas: su asignación de personal no se edita (solo admin).
                  canWriteAdministrative={
                    canWriteAdministrativeWork({
                      roleKey,
                      myStaffId: staffRecord?.staff_id ?? null,
                      engagement,
                    }) &&
                    (isAdmin || !needsEngagementPartnerApproval(engagement))
                  }
                />
                {showAssignmentsHeaderWarning && (
                  <Alert>
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>
                      {t("engagement.assignments.warnings.headerChangeWithPending")}
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            ) : (
              <div className="border border-border bg-background/50 rounded-xl p-8">
                <h3 className="font-medium text-lg">{t("engagement.assignments.title")}</h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  {t("engagement.assignments.availableAfterSave")}
                </p>
              </div>
            ))}

            {canSetWorkOrderPolicy && (
              <div className="border border-border bg-background/50 rounded-xl p-8">
                <div className="space-y-4">
                <h3 className="text-sm font-semibold text-foreground">{t("engagement.timesheetPolicy")}</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Ajuste administrativas (2026-12-07): el switch de OT es solo de admin. Talento Humano
                    no lo ve y sus encargos nacen siempre con OT (ver el payload de creación); sigue
                    eligiendo la aprobación de horas (plan_v5). Restricción solo de front. */}
                {isAdmin && (
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">{t("engagement.workOrderRequired")}</p>
                    <p className="text-xs text-muted-foreground">
                      {t(isAdministrativeFunction ? "engagement.workOrderRequiredAdministrativeHelp" : "engagement.workOrderRequiredHelp")}
                    </p>
                    {workOrderSwitchLockedByOt && (
                      <p className="text-xs text-muted-foreground">{t("engagement.workOrderRequiredLockedByOt")}</p>
                    )}
                  </div>
                  {/* BUG 0922-195 (review H7): deshabilitado mientras isEdit && !engagementLoaded —
                      este switch vive en useState (fuera de RHF), así que keepDirtyValues (H5) no
                      lo protege del populate effect que lo pisa apenas el catálogo resuelve. */}
                  <Switch
                    checked={workOrderRequired}
                    onCheckedChange={setWorkOrderRequired}
                    disabled={!isAdmin || (isEdit && !engagementLoaded) || workOrderSwitchLockedByOt}
                  />
                </div>
                )}
                {/* 1110-220 plan_v5: Talento Humano ve solo el switch de aprobación de
                    horas; el resto (fijo para ellos) es solo de admin. */}
                {isAdmin && (<>
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">{t("engagement.activityRequired")}</p>
                    <p className="text-xs text-muted-foreground">{t("engagement.activityRequiredHelp")}</p>
                  </div>
                  <Switch checked={wFuncion === FUNCION_CLIENTE} disabled />
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">{t("engagement.isInternal")}</p>
                    <p className="text-xs text-muted-foreground">{t("engagement.isInternalHelp")}</p>
                  </div>
                  {/* BUG 0922-195 (review H7): mismo criterio que workOrderRequired arriba. */}
                  <Switch
                    checked={effectiveIsInternal}
                    onCheckedChange={setIsInternal}
                    disabled={!isAdmin || isAdministrativeFunction || (isEdit && !engagementLoaded)}
                  />
                </div>
                </>)}
                {/* 1110-220 plan_v5 (Q3): en un no-Cliente admin y Talento Humano eligen la aprobación de horas;
                    en Cliente sigue siendo solo de admin. */}
                {(isAdmin || isAdministrativeFunction) && (
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">{t("engagement.approvalRequired")}</p>
                    <p className="text-xs text-muted-foreground">
                      {t(isAdministrativeFunction ? "engagement.approvalRequiredAdministrativeHelp" : "engagement.approvalRequiredHelp")}
                    </p>
                    {approvalSwitchLockedByPending && (
                      <p className="text-xs text-muted-foreground">{t("engagement.approvalRequiredLockedByPending")}</p>
                    )}
                  </div>
                  {/* BUG 0922-195 (review H7): mismo criterio que workOrderRequired arriba. */}
                  <Switch
                    checked={effectiveApprovalRequired}
                    onCheckedChange={setApprovalRequired}
                    disabled={!canSetWorkOrderPolicy || (!isAdmin && !isAdministrativeFunction) || (isEdit && !engagementLoaded) || approvalSwitchLockedByPending}
                  />
                </div>
                )}
                </div>
                </div>
              </div>
            )}

            {!isEdit && (
              <p className="text-xs text-muted-foreground">{t("engagement.immutabilityHint")}</p>
            )}

            <p className="text-xs text-muted-foreground">{t("engagement.requiredFieldsLegend")}</p>

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 sm:gap-4 pt-4">
              <Button type="button" variant="cancel" onClick={() => onCancel ? onCancel() : navigate("/engagements")} className="w-full sm:w-auto min-h-[44px] sm:min-h-0">
                {t("common.cancel")}
              </Button>
              {canSave && (
                <LoadingButton
                  type="submit"
                  variant="default"
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0"
                  loading={createMutation.isPending || updateMutation.isPending}
                  // BUG 0922-195: en edición, bloquear Guardar mientras el reset de hidratación
                  // (más arriba) no haya corrido todavía para este encargo — evita guardar en la
                  // ventana donde practica/society_id pueden estar en su placeholder en blanco
                  // porque allServices/societies aún no resolvieron. Reusa `engagementLoaded`
                  // (el mismo ref de inicialización de BUG #0819-181), no `isDirty`.
                  disabled={(teamBlocksCreation && !isEdit) || profileBlocksCreation || (isEdit && !engagementLoaded)}
                >
                  {isEdit ? t("common.saveChanges") : t("engagement.createEngagement")}
                </LoadingButton>
              )}
            </div>
          </form>
        </Form>
      </div>

      {/* BUG #0603-140: confirmation modal showing the server-assigned code */}
      <EngagementCreatedDialog
        open={!!createdInfo}
        code={createdInfo?.code ?? ""}
        name={createdInfo?.name ?? ""}
        clientName={createdInfo?.clientName ?? ""}
        anioFiscal={createdInfo?.anioFiscal ?? ""}
        service={createdInfo?.service ?? ""}
        funcion={createdInfo?.funcion ?? ""}
        status={createdInfo?.status ?? ""}
        society={createdInfo?.society ?? ""}
        showGoToWorkMatrix={createdInfo?.isCliente ?? false}
        onClose={handleSuccessDialogClose}
        onCreateAnother={handleCreateAnother}
        onGoToWorkMatrix={handleGoToWorkMatrix}
        workOrderAction={createdInfo?.workOrderAction ?? "none"}
        onCreateWorkOrder={handleCreateWorkOrder}
      />
    </div>
  );
}
