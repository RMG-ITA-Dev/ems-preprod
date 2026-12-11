/**
 * NOTIFICACIONES — felicitación "¡Sin pendientes!" (D-51, D-66, CA-42).
 *
 * Función pura: decide, a partir de los contadores que devuelve `get_my_notifications()`, si
 * quien acaba de aprobar o rechazar ya no tiene nada por revisar en su perfil.
 *
 * Qué contadores le "aplican" a la persona lo decide el backend: `aggregates` solo trae los tipos
 * que la matriz le concede a su rol. Por eso:
 *   - un contador AUSENTE no cuenta como pendiente (no es suyo);
 *   - pero debe haber al menos un contador relevante PRESENTE para felicitar. Sin ninguno (p. ej.
 *     un admin sin esos tipos, o la RPC todavía sin aplicar) no hay base para decir "revisaste
 *     todo": quedaría un aviso falso.
 */

import type { AggregateBucket } from "@/lib/notifications";

/** Perfil desde el que se hizo la acción; define qué contadores se miran. */
export type PendingReviewProfile = "approver" | "risk" | "accounting";

/** Contadores que cuentan como "pendiente" para cada perfil (plan_v2 §3.8). */
export const PENDING_REVIEW_COUNTERS: Record<PendingReviewProfile, readonly string[]> = {
  // Boletas (por OT) y gastos por aprobar del gerente registrado.
  approver: ["approval.lines_to_approve", "fund.expense.approval_pending"],
  // OT por revisar de Riesgos (supervisor y socio de Riesgos).
  risk: ["wo.risk.review_pending"],
  // Colas de Contabilidad en Fondos.
  accounting: [
    "fund.expense.review_pending",
    "fund.disbursement.pending",
    "fund.settlement.pending",
    "fund.request.closure_pending",
  ],
};

export function isAllClear(
  aggregates: Record<string, AggregateBucket> | null | undefined,
  profile: PendingReviewProfile,
): boolean {
  if (!aggregates) return false;
  let present = 0;
  for (const key of PENDING_REVIEW_COUNTERS[profile]) {
    const bucket = aggregates[key];
    if (!bucket) continue;
    present += 1;
    if ((bucket.count ?? 0) > 0) return false;
  }
  return present > 0;
}
