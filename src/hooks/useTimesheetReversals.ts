import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { subWeeks } from "date-fns";
import i18n from "@/i18n";
import { createMutationErrorHandler } from "@/lib/error-handler";
import { toISODateString } from "@/lib/timesheetUtils";
import { useCurrentStaff } from "@/hooks/useCurrentStaff";

// PostgREST trunca en silencio a 1000 filas por página (riesgo G4): "Aprobadas" es histórico
// y puede superarlo dentro del rango de semanas filtrado, así que se pagina hasta agotar.
// Mismo tope aplica a las listas de solicitudes -- "Mis solicitudes" acumula todo el
// historial (pending+executed+rejected) de un solicitante activo (review iteración 3,
// hallazgo #9).
const REVERSAL_LIST_PAGE_SIZE = 1000;

// Pagina por keyset (cursor = última fila de la página anterior), no por offset (review
// iteración 4, hallazgo #3): con `.range(from, to)` un INSERT/UPDATE/DELETE concurrente entre
// el fetch de una página y la siguiente puede correr una fila de lugar y dejarla fuera de
// ambas páginas. Con keyset cada página pide "lo que sigue después del cursor" según el mismo
// orden estable de la consulta, así que no depende de la posición y no le afectan los cambios
// concurrentes. `buildPage` reconstruye la consulta completa en cada vuelta (los query
// builders de supabase-js no son reutilizables) y aplica el cursor de la fila anterior.
async function fetchAllPages<T>(
  buildPage: (cursor: T | null) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  let cursor: T | null = null;
  for (;;) {
    const { data, error } = await buildPage(cursor);
    if (error) throw error;
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < REVERSAL_LIST_PAGE_SIZE) break;
    cursor = batch[batch.length - 1];
  }
  return rows;
}

// B3c-2: quien no tiene engagement.read (asistente, senior, semisenior) recibe null en el embed `engagement` de sus
// solicitudes de alcance ENCARGO (la RLS de engagements no se lo deja ver). list_own_engagement_labels() devuelve
// código y nombre solo de los encargos donde el llamador tiene registros propios (horas, timers o solicitudes), así
// que no abre el catálogo. Si la RPC falla se devuelven las filas tal cual: la pantalla pinta «Encargo» por `scope`.
async function fillMissingEngagementLabels(rows: ReversalRequest[]): Promise<ReversalRequest[]> {
  const missingIds = Array.from(
    new Set(rows.filter((r) => r.engagement_id && !r.engagement).map((r) => r.engagement_id as string)),
  );
  if (missingIds.length === 0) return rows;

  const { data, error } = await supabase.rpc("list_own_engagement_labels" as never, {
    p_engagement_ids: missingIds,
  } as never);
  if (error || !data) return rows;

  const byId = new Map<string, NonNullable<ReversalRequest["engagement"]>>();
  for (const l of data as NonNullable<ReversalRequest["engagement"]>[]) byId.set(l.engagement_id, l);
  return rows.map((r) => (r.engagement || !r.engagement_id ? r : { ...r, engagement: byId.get(r.engagement_id) }));
}

// "line" = UNA aprobación (period, engagement, activity): la pide sólo el dueño de las horas
// (docs/plan-reversion-por-fila-consolidado.md).
export type ReversalScope = "engagement" | "week" | "line";
export type ReversalStatus = "pending" | "executed" | "rejected";

export interface ReversalRequest {
  request_id: string;
  period_id: string;
  scope: ReversalScope;
  engagement_id: string | null;
  /** Sólo alcance `line`. */
  activity_id?: string | null;
  requested_by: string;
  requested_at: string;
  reason: string;
  status: ReversalStatus;
  is_direct: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_notes: string | null;
  period?: {
    period_id: string;
    week_start_date: string;
    week_number: number;
    year: number;
    staff_id: string;
    staff?: {
      staff_id: string;
      first_name: string;
      last_name: string;
      short_name: string | null;
    };
  };
  engagement?: {
    engagement_id: string;
    engagement_code: string | null;
    engagement_name: string;
  };
  activity?: {
    activity_id: string;
    activity_code: string | null;
    description: string | null;
  } | null;
}

// Embed común de las dos listas de solicitudes. `activity` sólo viene en alcance `line`.
const REVERSAL_REQUEST_SELECT = `
            *,
            period:timesheet_periods!inner(
              period_id,
              week_start_date,
              week_number,
              year,
              staff_id,
              staff:staff!timesheet_periods_staff_id_fkey(
                staff_id,
                first_name,
                last_name,
                short_name
              )
            ),
            engagement:engagements(
              engagement_id,
              engagement_code,
              engagement_name
            ),
            activity:activity_codes(
              activity_id,
              activity_code,
              description
            )
          `;

/** Una solicitud pendiente, reducida a lo que hace falta para decidir bloqueos (D3/D12). */
export interface PendingReversal {
  request_id: string;
  scope: ReversalScope;
  period_id: string;
  engagement_id: string | null;
  activity_id: string | null;
}

/** Clave de una fila de la hoja: (period, engagement, activity). */
export const lineReversalKey = (periodId: string, engagementId: string, activityId: string) =>
  `${periodId}:${engagementId}:${activityId}`;

// Mientras haya solicitudes pendientes, el admin las puede resolver desde otra sesión: se
// revalida al volver el foco y con un sondeo moderado (la RPC sigue resolviendo las carreras).
const PENDING_POLL_MS = 60_000;

export interface ApprovedApprovalGroup {
  period_id: string;
  engagement_id: string;
  staff_id: string;
  week_start_date: string;
  week_number: number;
  year: number;
  staff: {
    staff_id: string;
    first_name: string;
    last_name: string;
    short_name: string | null;
  };
  engagement: {
    engagement_id: string;
    engagement_code: string | null;
    engagement_name: string;
    // Sólo gerente/socio pueden solicitar reversión (can_approve_timesheet_line); la policy de
    // lectura `assigned_engagements` también muestra encargos donde se es sqr/encargado
    // (review iteración 10, hallazgo #2).
    manager_id?: string | null;
    partner_id?: string | null;
    /** 1110-220 plan_v5: en un no-Cliente (0/2/3) solo el Aprobador de horas (manager_id) solicita, sin permiso global. */
    funcion?: number | null;
  };
  approvedLineCount: number;
}

export interface ReversalFilters {
  staffId?: string;
  engagementId?: string;
  weeksBack?: number;
}

// Invalida el mismo set que useRequestRevision invalidaba, más las colas de reversión y
// la campana -- ambas mutaciones de admin y la de solicitud terminan escribiendo la misma
// tabla y, en alcance semana, también timesheet_periods.
function invalidateReversalQueries(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ["pending-approvals"] });
  queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  queryClient.invalidateQueries({ queryKey: ["pending-approval-summaries"] });
  queryClient.invalidateQueries({ queryKey: ["period-line-approvals"] });
  queryClient.invalidateQueries({ queryKey: ["staff-timesheet-for-approval"] });
  queryClient.invalidateQueries({ queryKey: ["timesheet-week"] });
  queryClient.invalidateQueries({ queryKey: ["timesheet-period"] });
  queryClient.invalidateQueries({ queryKey: ["reversal-requests"] });
  queryClient.invalidateQueries({ queryKey: ["week-statuses"] });
  queryClient.invalidateQueries({ queryKey: ["approved-approval-groups"] });
  queryClient.invalidateQueries({ queryKey: ["notifications"] });
}

// approval.reversalErrors.<token> -- mismo patrón que useUnsubmitTimesheet con UNSUBMIT_*.
const REVERSAL_ERROR_KEYS: Record<string, string> = {
  REVERSAL_NOT_FULLY_APPROVED: "approval.reversalErrors.notFullyApproved",
  REVERSAL_NOTHING_APPROVED: "approval.reversalErrors.nothingApproved",
  REVERSAL_BAD_SCOPE: "approval.reversalErrors.badScope",
  REVERSAL_REASON_REQUIRED: "approval.reversalErrors.reasonRequired",
  REVERSAL_NOT_SUBMITTED: "approval.reversalErrors.notSubmitted",
  REVERSAL_PERIOD_LOCKED: "approval.reversalErrors.periodLocked",
  REVERSAL_NOT_AUTHORIZED: "approval.reversalErrors.notAuthorized",
  REVERSAL_ALREADY_REQUESTED: "approval.reversalErrors.alreadyRequested",
  // Reversión por fila (D13): un código por proceso pendiente.
  REVERSAL_WEEK_PENDING: "approval.reversalErrors.weekPending",
  REVERSAL_ENGAGEMENT_PENDING: "approval.reversalErrors.engagementPending",
  REVERSAL_LINE_PENDING: "approval.reversalErrors.linePending",
  REVERSAL_NOT_ADMIN: "approval.reversalErrors.notAdmin",
  REVERSAL_NOT_PENDING: "approval.reversalErrors.notPending",
  REVERSAL_REJECT_NOTES_REQUIRED: "approval.reversalErrors.rejectNotesRequired",
};

// Tokens que significan "la pantalla tenía un dato viejo": después del toast se vuelve a
// consultar, para que el botón pase a deshabilitado con su causa (D13).
const STALE_STATE_TOKENS = [
  "REVERSAL_ALREADY_REQUESTED",
  "REVERSAL_WEEK_PENDING",
  "REVERSAL_ENGAGEMENT_PENDING",
  "REVERSAL_LINE_PENDING",
  "REVERSAL_NOT_PENDING",
  "REVERSAL_NOTHING_APPROVED",
];

function handleReversalError(context: string, queryClient?: ReturnType<typeof useQueryClient>) {
  return (error: Error) => {
    const msg = error.message || "";
    const matchedToken = Object.keys(REVERSAL_ERROR_KEYS).find((token) => msg.includes(token));
    if (matchedToken) {
      toast.error(i18n.t(REVERSAL_ERROR_KEYS[matchedToken]));
      if (queryClient && STALE_STATE_TOKENS.includes(matchedToken)) invalidateReversalQueries(queryClient);
      return;
    }
    createMutationErrorHandler(context)(error);
  };
}

// Grupos (staff, encargo, semana) con >=1 línea aprobada, acotados por RLS a lo que el
// llamante puede ver (can_approve_timesheet_line vía la policy de timesheet_line_approvals;
// el admin ve todo por is_admin()). Filtro de rango de semanas en servidor (default últimas
// 8): "approved" es histórico y PostgREST trunca en silencio a 1000 filas (riesgo G4).
type ApprovedLineRow = {
  approval_id: string;
  period_id: string;
  engagement_id: string;
  period: {
    period_id: string;
    week_start_date: string;
    week_number: number;
    year: number;
    staff_id: string;
    staff: ApprovedApprovalGroup["staff"] | null;
  } | null;
  engagement: ApprovedApprovalGroup["engagement"] | null;
} & Record<string, unknown>;

export function useApprovedApprovalGroups(filters: ReversalFilters = {}) {
  const weeksBack = filters.weeksBack ?? 8;

  return useQuery({
    queryKey: ["approved-approval-groups", filters.staffId, filters.engagementId, weeksBack],
    queryFn: async (): Promise<ApprovedApprovalGroup[]> => {
      const sinceDate = toISODateString(subWeeks(new Date(), weeksBack));

      // Página hasta agotar: una sola llamada sin paginar se corta en silencio a 1000 filas --
      // "aprobadas" es histórico y ese tope se puede superar aun dentro de las 8 semanas por
      // defecto (riesgo G4). Keyset por `approval_id` (orden estable, review iteración 2,
      // hallazgo #2) en vez de `.range()` (review iteración 4, hallazgo #3).
      const rows = await fetchAllPages<ApprovedLineRow>((cursor) => {
        let query = supabase
          .from("timesheet_line_approvals")
          .select(`
            approval_id,
            period_id,
            engagement_id,
            status,
            period:timesheet_periods!inner(
              period_id,
              week_start_date,
              week_number,
              year,
              staff_id,
              submitted_at,
              staff:staff!timesheet_periods_staff_id_fkey(
                staff_id,
                first_name,
                last_name,
                short_name
              )
            ),
            engagement:engagements(
              engagement_id,
              engagement_code,
              engagement_name,
              manager_id,
              partner_id,
              funcion
            )
          `)
          .eq("status", "approved")
          .gte("period.week_start_date", sinceDate)
          // Excluye períodos retirados (review iteración 5, hallazgo #3): un unsubmit parcial
          // (riesgo documentado en la iteración 3, hallazgo #3) puede dejar `submitted_at NULL`
          // con líneas `approved` sueltas -- ambas RPC rechazan con REVERSAL_NOT_SUBMITTED sobre
          // un período así, así que sin este filtro la fila se ve accionable pero cualquier
          // acción sobre ella siempre falla. Mismo filtro que ya aplica la query de "Pendientes"
          // (useTimesheetApprovals.ts).
          .not("period.submitted_at", "is", null)
          // Excluye períodos bloqueados (review iteración 9, hallazgo #2): ambas RPC rechazan con
          // REVERSAL_PERIOD_LOCKED, así que sin este filtro la fila ofrece acciones que siempre
          // fallan. `is.true` negado también deja pasar NULL, igual que `IF v_period.is_period_locked`.
          .not("period.is_period_locked", "is", true)
          .order("approval_id", { ascending: true })
          .limit(REVERSAL_LIST_PAGE_SIZE);

        if (cursor) query = query.gt("approval_id", cursor.approval_id);
        if (filters.staffId) query = query.eq("period.staff_id", filters.staffId);
        if (filters.engagementId) query = query.eq("engagement_id", filters.engagementId);

        return query as unknown as PromiseLike<{ data: ApprovedLineRow[] | null; error: unknown }>;
      });

      const groups = new Map<string, ApprovedApprovalGroup>();
      rows.forEach((row) => {
        if (!row.period || !row.period.staff || !row.engagement) return;
        const key = `${row.period_id}:${row.engagement_id}`;
        const existing = groups.get(key);
        if (existing) {
          existing.approvedLineCount++;
          return;
        }
        groups.set(key, {
          period_id: row.period_id,
          engagement_id: row.engagement_id,
          staff_id: row.period.staff_id,
          week_start_date: row.period.week_start_date,
          week_number: row.period.week_number,
          year: row.period.year,
          staff: row.period.staff,
          engagement: row.engagement,
          approvedLineCount: 1,
        });
      });

      return Array.from(groups.values()).sort((a, b) =>
        b.week_start_date.localeCompare(a.week_start_date)
      );
    },
  });
}

// Cursor compuesto para el orden `requested_at desc, request_id asc` que usan las dos listas
// de solicitudes: la próxima página son las filas con `requested_at` estrictamente menor, MÁS
// las que empatan en `requested_at` pero con `request_id` mayor (desempate del propio orden).
// Keyset en vez de `.range()` (review iteración 4, hallazgo #3): un `.range()` por offset
// puede correr una fila de página si se crea/resuelve una solicitud entre el fetch de una
// página y la siguiente.
function applyReversalRequestsCursor<
  Q extends { or: (filter: string) => Q },
>(query: Q, cursor: ReversalRequest | null): Q {
  if (!cursor) return query;
  return query.or(
    `requested_at.lt.${cursor.requested_at},and(requested_at.eq.${cursor.requested_at},request_id.gt.${cursor.request_id})`,
  );
}

// Cola de solicitudes (admin): todas las pending, o cualquier estado si se filtra distinto.
export function useReversalRequests(
  filters: ReversalFilters & { status?: ReversalStatus; enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: ["reversal-requests", "queue", filters.staffId, filters.engagementId, filters.status],
    enabled: filters.enabled ?? true,
    queryFn: async (): Promise<ReversalRequest[]> => {
      // Paginado (review iteración 3, hallazgo #9): sin esto, una cola con más de 1000 filas
      // se corta en silencio -- el badge "(N)" de la tab quedaría subcontando.
      const rows = await fetchAllPages<ReversalRequest>((cursor) => {
        let query = supabase
          .from("timesheet_reversal_requests" as never)
          .select(REVERSAL_REQUEST_SELECT)
          .eq("status", filters.status ?? "pending")
          .order("requested_at", { ascending: false })
          .order("request_id", { ascending: true })
          .limit(REVERSAL_LIST_PAGE_SIZE);

        query = applyReversalRequestsCursor(query, cursor);
        if (filters.staffId) query = query.eq("period.staff_id", filters.staffId);
        if (filters.engagementId) query = query.eq("engagement_id", filters.engagementId);

        return query as unknown as PromiseLike<{ data: ReversalRequest[] | null; error: unknown }>;
      });
      return fillMissingEngagementLabels(rows);
    },
  });
}

// "Mis solicitudes": todas las del usuario actual, de cualquier alcance y estado (decisión
// del operador, §i.2 -- incluidas las de su propia boleta). Filtra por `requested_by`: la RLS
// por sí sola es más amplia (también expone, a un aprobador, las solicitudes de alcance
// ENCARGO que OTRO aprobador hizo sobre un encargo que ambos pueden aprobar), así que sin este
// `.eq` "mis solicitudes" mostraba pedidos ajenos (review iteración 1, hallazgo #4).
export function useMyReversalRequests() {
  const { staffRecord } = useCurrentStaff();
  const staffId = staffRecord?.staff_id;

  return useQuery({
    queryKey: ["reversal-requests", "mine", staffId],
    enabled: !!staffId,
    queryFn: async (): Promise<ReversalRequest[]> => {
      // Paginado (review iteración 3, hallazgo #9): "Mis solicitudes" acumula TODO el
      // historial (pending+executed+rejected) de un solicitante activo -- sin paginar, un
      // solicitante frecuente puede perder en silencio sus solicitudes más viejas al superar
      // las 1000 filas de PostgREST. Keyset, no `.range()` (review iteración 4, hallazgo #3).
      const rows = await fetchAllPages<ReversalRequest>((cursor) => {
        let query = supabase
          .from("timesheet_reversal_requests" as never)
          .select(REVERSAL_REQUEST_SELECT)
          .eq("requested_by", staffId as string)
          .order("requested_at", { ascending: false })
          .order("request_id", { ascending: true })
          .limit(REVERSAL_LIST_PAGE_SIZE);

        query = applyReversalRequestsCursor(query, cursor);

        return query as unknown as PromiseLike<{ data: ReversalRequest[] | null; error: unknown }>;
      });
      return fillMissingEngagementLabels(rows);
    },
  });
}

// Solicitudes PENDIENTES de un período, de los tres alcances (docs/plan-reversion-por-fila-
// consolidado.md §5.1). Reemplaza a `usePendingWeekReversal`: la Hoja deriva de esta lista el
// bloqueo del botón de semana (fila pendiente), los encargos bloqueados (encargo pendiente) y las
// filas bloqueadas (fila o semana pendiente). El dueño las lee por RLS (trr_select_visible, rama
// "dueño del período"). Cuelga de ["reversal-requests"], que las mutaciones invalidan por prefijo.
export function usePendingPeriodReversals(periodId: string | null | undefined) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["reversal-requests", "pending-period", periodId],
    enabled: !!periodId,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      ((query.state.data as PendingReversal[] | undefined)?.length ?? 0) > 0 ? PENDING_POLL_MS : false,
    queryFn: async (): Promise<PendingReversal[]> => {
      const { data, error } = await supabase
        .from("timesheet_reversal_requests" as never)
        .select("request_id, scope, period_id, engagement_id, activity_id")
        .eq("period_id", periodId as string)
        .eq("status", "pending");
      if (error) throw error;
      return ((data as PendingReversal[] | null) ?? []).map((r) => ({ ...r, activity_id: r.activity_id ?? null }));
    },
  });

  // Cuando una solicitud desaparece de la lista, el admin la resolvió en otra sesión (la ejecutó o
  // la rechazó). Si la ejecutó, cambiaron las aprobaciones de la fila (pasa a rejected) o, en
  // alcance semana, el envío del período. Esas consultas no se sondean y la app tiene
  // refetchOnWindowFocus apagado: sin esto la grilla seguiría mostrando la fila aprobada y el
  // dueño no podría retirar el envío para corregirla sin recargar. Se compara por request_id
  // dentro del mismo período (cambiar de semana no cuenta como "resuelta").
  const previousRef = useRef<{ periodId: string | null | undefined; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (!query.data) return;
    const ids = new Set(query.data.map((r) => r.request_id));
    const previous = previousRef.current;
    previousRef.current = { periodId, ids };
    if (!previous || previous.periodId !== periodId) return;
    const resolved = [...previous.ids].some((id) => !ids.has(id));
    if (!resolved) return;
    queryClient.invalidateQueries({ queryKey: ["period-line-approvals"] });
    queryClient.invalidateQueries({ queryKey: ["timesheet-period"] });
    queryClient.invalidateQueries({ queryKey: ["timesheet-week"] });
  }, [query.data, periodId, queryClient]);

  return query;
}

/** Pendientes que la RLS le deja ver al aprobador o al admin en "Aprobadas", por grupo (período, encargo). */
export interface PendingGroupReversals {
  /** `period_id:engagement_id` con una solicitud de ENCARGO pendiente. */
  engagement: Set<string>;
  /** `period_id:engagement_id` -> cuántas solicitudes de FILA pendientes tiene ese grupo (D3/D12). */
  lines: Map<string, number>;
}

// Solicitudes ENCARGO y FILA abiertas visibles para el usuario, agrupadas por
// `period_id:engagement_id` (review iteración 14, hallazgo #1). `uq_trr_open_engagement` es único
// por (período, encargo) sin importar QUIÉN pidió -- por eso se traen todas las pendientes que la
// RLS deja ver, no sólo las propias. Las de FILA (pedidas por el dueño de las horas) bloquean el
// "Solicitar reversión" del gerente y el "Revertir" directo del admin (D12). Paginado: con filas
// puede haber varias solicitudes por encargo.
export function usePendingEngagementReversals(enabled: boolean) {
  return useQuery({
    queryKey: ["reversal-requests", "pending-engagement"],
    enabled,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<PendingGroupReversals> => {
      const rows = await fetchAllPages<PendingReversal>((cursor) => {
        let query = supabase
          .from("timesheet_reversal_requests" as never)
          .select("request_id, scope, period_id, engagement_id, activity_id")
          .in("scope", ["engagement", "line"])
          .eq("status", "pending")
          .order("request_id", { ascending: true })
          .limit(REVERSAL_LIST_PAGE_SIZE);
        if (cursor) query = query.gt("request_id", cursor.request_id);
        return query as unknown as PromiseLike<{ data: PendingReversal[] | null; error: unknown }>;
      });
      const result: PendingGroupReversals = { engagement: new Set(), lines: new Map() };
      for (const r of rows) {
        const key = `${r.period_id}:${r.engagement_id}`;
        if (r.scope === "engagement") result.engagement.add(key);
        else if (r.scope === "line") result.lines.set(key, (result.lines.get(key) ?? 0) + 1);
      }
      return result;
    },
  });
}

export function useRequestTimesheetReversal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (params: {
      periodId: string;
      scope: ReversalScope;
      engagementId: string | null;
      reason: string;
      /** Sólo alcance `line`. */
      activityId?: string | null;
    }) => {
      const { data, error } = await supabase.rpc("request_timesheet_reversal" as never, {
        p_period_id: params.periodId,
        p_scope: params.scope,
        p_engagement_id: params.engagementId,
        p_reason: params.reason,
        p_activity_id: params.activityId ?? null,
      } as never);
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      invalidateReversalQueries(queryClient);
      toast.success(i18n.t("timesheet.reversalRequested"));
    },
    onError: handleReversalError("requesting timesheet reversal", queryClient),
  });
}

export function useExecuteTimesheetReversal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (params: {
      periodId: string;
      scope: ReversalScope;
      engagementId?: string | null;
      reason: string;
      requestId?: string | null;
      /** Sólo alcance `line`; con `requestId` la RPC lo toma de la solicitud. */
      activityId?: string | null;
    }) => {
      const { data, error } = await supabase.rpc("execute_timesheet_reversal" as never, {
        p_period_id: params.periodId,
        p_scope: params.scope,
        p_engagement_id: params.engagementId ?? null,
        p_reason: params.reason,
        p_request_id: params.requestId ?? null,
        p_activity_id: params.activityId ?? null,
      } as never);
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      invalidateReversalQueries(queryClient);
      toast.success(i18n.t("approval.reversalExecuted"));
    },
    onError: handleReversalError("executing timesheet reversal", queryClient),
  });
}

export function useRejectTimesheetReversal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (params: { requestId: string; notes: string }) => {
      const { error } = await supabase.rpc("reject_timesheet_reversal" as never, {
        p_request_id: params.requestId,
        p_notes: params.notes,
      } as never);
      if (error) throw error;
      return { requestId: params.requestId };
    },
    onSuccess: () => {
      invalidateReversalQueries(queryClient);
      toast.success(i18n.t("approval.reversalRejected"));
    },
    onError: handleReversalError("rejecting timesheet reversal", queryClient),
  });
}
