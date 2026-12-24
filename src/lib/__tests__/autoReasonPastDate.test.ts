import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AUTO_REASON_PAST_DATE, autoReasonKey } from "@/lib/workOrderPaymentPlan";

/**
 * Review del PR (Codex): el motivo automatico de "fecha vencida al confirmar" es texto del sistema.
 * Se guarda en castellano y la pantalla lo traduce reconociendo el literal, asi que el literal del
 * frontend tiene que ser el mismo que escriben las dos funciones SQL.
 */
const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");

describe("motivo automatico de fecha vencida", () => {
  it("lo traduce solo si es el literal del sistema", () => {
    expect(autoReasonKey(AUTO_REASON_PAST_DATE)).toBe("workOrders.paymentPlan.reasonPastDateAuto");
    expect(autoReasonKey(` ${AUTO_REASON_PAST_DATE} `)).toBe("workOrders.paymentPlan.reasonPastDateAuto");
    expect(autoReasonKey("El cliente pidió otra fecha")).toBeNull();
    expect(autoReasonKey(null)).toBeNull();
  });

  it("coincide con el literal de reschedule via submit_billing_request y record_installment_confirmation", () => {
    const literal = `'${AUTO_REASON_PAST_DATE}'`;
    expect(read("supabase/migrations/20251204000002_cero_02_functions_tables_views.sql")).toContain(literal);
    expect(read("supabase/migrations/20261209090000_notif_reestructuracion_avisos.sql")).toContain(literal);
  });
});
