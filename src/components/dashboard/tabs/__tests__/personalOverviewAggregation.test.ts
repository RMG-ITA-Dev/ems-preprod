import { describe, it, expect } from "vitest";
import {
  toPersonalViewModel,
  closingEngagements,
  clientLabel,
  isClientFunction,
  buildAttentionItems,
  buildUpcomingDeadlines,
  buildCurrencyProgress,
  formatDDMMYYYY,
} from "../personalOverviewAggregation";
import {
  emptyPersonalOverviewPayload,
  type PersonalAssignedEngagement,
  type PersonalOverviewPayload,
} from "../personalOverviewTypes";

// dash_personal (bugs/dashboard/personal/plan_v2.md §9.3): pruebas puras de todas las reglas
// de agregación -- sin React/Supabase, mismo patrón que carteraOverviewAggregation.test.ts.

function basePayload(overrides: Partial<PersonalOverviewPayload> = {}): PersonalOverviewPayload {
  return {
    ...emptyPersonalOverviewPayload(),
    meta: {
      ...emptyPersonalOverviewPayload().meta,
      has_staff_record: true,
      today: "2026-09-21",
      current_week_start: "2026-09-21",
      operational_end: "2026-10-18",
    },
    ...overrides,
  };
}

function engagement(id: string, code: string, end: string | null): PersonalAssignedEngagement {
  return {
    engagement_id: id,
    engagement_code: code,
    engagement_name: null, client_short_name: "Corto",
    client_legal_name: "Legal",
    function_code: 1,
    end_date: end,
    reference_hours: null,
    executed_hours: 0,
  };
}

describe("toPersonalViewModel", () => {
  it("null/undefined -> factory vacío", () => {
    expect(toPersonalViewModel(null)).toEqual(emptyPersonalOverviewPayload());
    expect(toPersonalViewModel(undefined)).toEqual(emptyPersonalOverviewPayload());
  });

  it("coerciona strings/NaN/Infinity con safeNumber, nunca propaga NaN/Infinity", () => {
    const payload = basePayload({
      assigned_engagements: [
        { ...engagement("e1", "A", "2026-10-01"), reference_hours: null, executed_hours: "32" as unknown as number },
        { ...engagement("e2", "B", null), reference_hours: Number.POSITIVE_INFINITY, executed_hours: Number.NaN },
      ],
    });
    const vm = toPersonalViewModel(payload);
    expect(vm.assigned_engagements.map((e) => [e.reference_hours, e.executed_hours])).toEqual([
      [null, 32],
      [0, 0],
    ]);
  });
});

describe("closingEngagements", () => {
  const today = "2026-09-21";

  it("con 42 encargos devuelve 3 códigos distintos por fecha fin del encargo", () => {
    const list = Array.from({ length: 42 }, (_, i) =>
      engagement(`e${i}`, `C-${String(i).padStart(2, "0")}`, `2026-${String(12 - (i % 3)).padStart(2, "0")}-01`),
    );
    const closing = closingEngagements(list, today);
    expect(closing.map((e) => e.engagement_code)).toEqual(["C-02", "C-05", "C-08"]);
  });

  it("empate por código; la fecha pasada y la ausente quedan fuera; hoy entra", () => {
    const closing = closingEngagements(
      [
        engagement("e1", "B", "2026-09-30"),
        engagement("e2", "A", "2026-09-30"),
        engagement("e3", "PASADO", "2026-09-20"),
        engagement("e4", "SIN-FECHA", null),
        engagement("e5", "HOY", today),
      ],
      today,
    );
    expect(closing.map((e) => e.engagement_code)).toEqual(["HOY", "A", "B"]);
  });
});

describe("clientLabel / isClientFunction", () => {
  it("nombre corto, y el legal si falta", () => {
    expect(clientLabel({ engagement_name: null, client_short_name: "Corto", client_legal_name: "Legal S.A." })).toBe("Corto");
    expect(clientLabel({ engagement_name: null, client_short_name: "  ", client_legal_name: "Legal S.A." })).toBe("Legal S.A.");
    expect(clientLabel({})).toBe("—");
  });

  it("función 1 o NULL es Cliente; 0, 2 y 3 no", () => {
    expect([1, null, 0, 2, 3].map((c) => isClientFunction(c as never))).toEqual([true, true, false, false, false]);
  });
});

describe("buildCurrencyProgress", () => {
  it("BOB siempre presente aunque no haya datos", () => {
    const blocks = buildCurrencyProgress({
      fund_request_id: "fr1", request_number: "SF-024", purpose: null, status: "aprobado_gerente",
      request_currency: "BOB", due_back_date: null, amounts_by_currency: [], expenses: [], can_add_expenses: false,
    });
    expect(blocks).toHaveLength(1);
    expect(blocks[0].currency).toBe("BOB");
  });

  it("USD ausente cuando el RPC no entrega su bucket (sin solicitud/gasto USD)", () => {
    const blocks = buildCurrencyProgress({
      fund_request_id: "fr1", request_number: "SF-024", purpose: null, status: "aprobado_gerente",
      request_currency: "BOB", due_back_date: null,
      amounts_by_currency: [
        { currency: "BOB", requested_amount: 500, disbursed_amount: 500, expenses_loaded_amount: 300, manager_approved_amount: 300, accounting_reviewed_amount: 300 },
      ],
      expenses: [],
      can_add_expenses: false,
    });
    expect(blocks.map((b) => b.currency)).toEqual(["BOB"]);
  });

  // review.md Iteración 1, SHOULD FIX R1.3: el RPC ya solo agrega el bucket USD cuando
  // existe una solicitud o gasto en esa moneda -- su sola presencia (aunque todos los
  // importes vengan en cero, p.ej. una solicitud USD recién creada) es la señal real.
  it("USD visible si el RPC entrega su bucket, aunque todos los importes sean cero", () => {
    const blocks = buildCurrencyProgress({
      fund_request_id: "fr1", request_number: "SF-024", purpose: null, status: "borrador",
      request_currency: "USD", due_back_date: null,
      amounts_by_currency: [
        { currency: "USD", requested_amount: 0, disbursed_amount: 0, expenses_loaded_amount: 0, manager_approved_amount: 0, accounting_reviewed_amount: 0 },
      ],
      expenses: [],
      can_add_expenses: false,
    });
    expect(blocks.map((b) => b.currency)).toEqual(["BOB", "USD"]);
  });

  it("USD separado cuando existe algún importe distinto de cero -- nunca se mezcla con BOB", () => {
    const blocks = buildCurrencyProgress({
      fund_request_id: "fr1", request_number: "SF-024", purpose: null, status: "aprobado_gerente",
      request_currency: "BOB", due_back_date: null,
      amounts_by_currency: [
        { currency: "BOB", requested_amount: 500, disbursed_amount: 500, expenses_loaded_amount: 300, manager_approved_amount: 300, accounting_reviewed_amount: 100 },
        { currency: "USD", requested_amount: 0, disbursed_amount: 0, expenses_loaded_amount: 40, manager_approved_amount: 40, accounting_reviewed_amount: 0 },
      ],
      expenses: [],
      can_add_expenses: false,
    });
    expect(blocks.map((b) => b.currency)).toEqual(["BOB", "USD"]);
    const bob = blocks.find((b) => b.currency === "BOB")!;
    const usd = blocks.find((b) => b.currency === "USD")!;
    expect(bob.expenses_loaded_amount).toBe(300);
    expect(usd.expenses_loaded_amount).toBe(40);
  });

  it("pending_accounting_amount = manager_approved - accounting_reviewed, nunca negativo", () => {
    const blocks = buildCurrencyProgress({
      fund_request_id: "fr1", request_number: "SF-024", purpose: null, status: "aprobado_gerente",
      request_currency: "BOB", due_back_date: null,
      amounts_by_currency: [
        { currency: "BOB", requested_amount: 500, disbursed_amount: 500, expenses_loaded_amount: 300, manager_approved_amount: 200, accounting_reviewed_amount: 300 },
      ],
      expenses: [],
      can_add_expenses: false,
    });
    expect(blocks[0].pending_accounting_amount).toBe(0);
  });
});

describe("buildAttentionItems", () => {
  it("ordena por prioridad: rechazado > vencida > vence hoy > gasto > sin enviar > próxima", () => {
    const payload = basePayload({
      compliance_weeks: [
        { week_start: "2026-09-14", week_end: "2026-09-20", status: "REJECTED", saved_hours: 30, approved_hours: 0, period_id: "p1", deadline: null, submitted_at: "2026-09-20T00:00:00Z", review_notes: [] },
        { week_start: "2026-09-07", week_end: "2026-09-13", status: "NOT_SUBMITTED", saved_hours: 10, approved_hours: 0, period_id: null, deadline: null, submitted_at: null, review_notes: [] },
      ],
      fund_requests: [
        {
          fund_request_id: "fr-overdue", request_number: "SF-010", purpose: null, status: "aprobado_gerente",
          request_currency: "BOB", due_back_date: "2026-09-10",
          amounts_by_currency: [], expenses: [], can_add_expenses: false,
        },
        {
          fund_request_id: "fr-today", request_number: "SF-024", purpose: null, status: "aprobado_gerente",
          request_currency: "BOB", due_back_date: "2026-09-21",
          amounts_by_currency: [],
          expenses: [{ expense_id: "x1", expense_date: "2026-09-18", description: null, status: "observado", currency: "BOB", amount: 100, has_attachment: true, has_invoice_observation: true, invoice_observation_notes: null, returned_by_assistant: false, manager_notes: null, rejection_reason: null }],
          can_add_expenses: false,
        },
        {
          fund_request_id: "fr-soon", request_number: "SF-030", purpose: null, status: "aprobado_gerente",
          request_currency: "BOB", due_back_date: "2026-09-25",
          amounts_by_currency: [], expenses: [], can_add_expenses: false,
        },
      ],
    });
    const items = buildAttentionItems(payload);
    expect(items.map((i) => i.kind)).toEqual([
      "timesheetRejected",
      "fundOverdue",
      "fundDueToday",
      "expenseObserved",
      "timesheetNotSubmitted",
      "fundDueSoon",
    ]);
  });

  it("sin datos -> lista vacía", () => {
    expect(buildAttentionItems(basePayload())).toEqual([]);
  });

  // review.md Iteración 1, MUST FIX R1.1: fundRequestId (UUID) debe viajar separado de
  // code (etiqueta visible), para que el enlace de "Resolver" nunca use request_number.
  it("los ítems de fondos llevan fundRequestId (UUID) distinto de code (etiqueta visible)", () => {
    const payload = basePayload({
      fund_requests: [
        {
          fund_request_id: "fr-abc", request_number: "SF-050", purpose: null, status: "aprobado_gerente",
          request_currency: "BOB", due_back_date: "2026-09-21",
          amounts_by_currency: [], expenses: [], can_add_expenses: false,
        },
      ],
    });
    const item = buildAttentionItems(payload).find((i) => i.kind === "fundDueToday");
    expect(item?.code).toBe("SF-050");
    expect(item?.fundRequestId).toBe("fr-abc");
  });

  // review.md Iteración 1, MUST FIX R1.2: DRAFT (período creado, sin enviar) con horas
  // guardadas es "horas sin enviar" (decisiones.md) igual que NOT_SUBMITTED.
  it("DRAFT con saved_hours > 0 genera timesheetNotSubmitted", () => {
    const payload = basePayload({
      compliance_weeks: [
        { week_start: "2026-09-14", week_end: "2026-09-20", status: "DRAFT", saved_hours: 16, approved_hours: 0, period_id: "p1", deadline: null, submitted_at: null, review_notes: [] },
      ],
    });
    const items = buildAttentionItems(payload);
    expect(items).toEqual([{ kind: "timesheetNotSubmitted", weekStart: "2026-09-14", hours: 16 }]);
  });

  it("DRAFT con saved_hours = 0 no genera atención", () => {
    const payload = basePayload({
      compliance_weeks: [
        { week_start: "2026-09-14", week_end: "2026-09-20", status: "DRAFT", saved_hours: 0, approved_hours: 0, period_id: "p1", deadline: null, submitted_at: null, review_notes: [] },
      ],
    });
    expect(buildAttentionItems(payload)).toEqual([]);
  });
});

describe("buildUpcomingDeadlines", () => {
  it("limita las fechas a operational_end", () => {
    const payload = basePayload({
      fund_requests: [
        {
          fund_request_id: "fr-out", request_number: "SF-999", purpose: null, status: "aprobado_gerente",
          request_currency: "BOB", due_back_date: "2026-11-01",
          amounts_by_currency: [], expenses: [], can_add_expenses: false,
        },
      ],
    });
    expect(buildUpcomingDeadlines(payload)).toEqual([]);
  });

  it("incluye timesheetDue para una semana DRAFT con deadline dentro de la ventana (review.md iteración 3, G-01)", () => {
    const payload = basePayload({
      compliance_weeks: [
        { week_start: "2026-09-14", week_end: "2026-09-20", status: "DRAFT", saved_hours: 16, approved_hours: 0, period_id: "p1", deadline: "2026-10-15", submitted_at: null, review_notes: [] },
      ],
    });
    const items = buildUpcomingDeadlines(payload);
    expect(items).toContainEqual({ kind: "timesheetDue", date: "2026-10-15", code: null });
  });

  it("NO incluye timesheetDue para una semana ya APPROVED, aunque tenga deadline en la ventana", () => {
    const payload = basePayload({
      compliance_weeks: [
        { week_start: "2026-09-14", week_end: "2026-09-20", status: "APPROVED", saved_hours: 16, approved_hours: 16, period_id: "p1", deadline: "2026-10-15", submitted_at: "2026-09-20T00:00:00Z", review_notes: [] },
      ],
    });
    expect(buildUpcomingDeadlines(payload).map((i) => i.kind)).not.toContain("timesheetDue");
  });

  it("incluye inicio/fin de asignaciones dentro de la ventana", () => {
    const payload = basePayload({
      assignments: [
        { assignment_id: "a1", engagement_id: "e1", engagement_code: "AUD-1", engagement_name: "n", function_code: 1, start_date: "2026-09-22", end_date: "2026-10-05", hours_per_week: 16, status: "CONFIRMED" },
      ],
    });
    const kinds = buildUpcomingDeadlines(payload).map((i) => i.kind);
    expect(kinds).toContain("assignmentStarts");
    expect(kinds).toContain("assignmentEnds");
  });

  it("orden ascendente por fecha", () => {
    const payload = basePayload({
      fund_requests: [
        { fund_request_id: "fr1", request_number: "SF-1", purpose: null, status: "aprobado_gerente", request_currency: "BOB", due_back_date: "2026-09-30", amounts_by_currency: [], expenses: [], can_add_expenses: false },
        { fund_request_id: "fr2", request_number: "SF-2", purpose: null, status: "aprobado_gerente", request_currency: "BOB", due_back_date: "2026-09-21", amounts_by_currency: [], expenses: [], can_add_expenses: false },
      ],
    });
    const dates = buildUpcomingDeadlines(payload).map((i) => i.date);
    expect(dates).toEqual([...dates].sort());
  });
});

describe("formatDDMMYYYY", () => {
  it("formatea YYYY-MM-DD como DD/MM/YYYY", () => {
    expect(formatDDMMYYYY("2026-09-21")).toBe("21/09/2026");
  });
  it("formatea un timestamp ISO completo", () => {
    expect(formatDDMMYYYY("2026-09-21T14:30:00Z")).toBe("21/09/2026");
  });
  it("null/undefined/mal formado -> em dash", () => {
    expect(formatDDMMYYYY(null)).toBe("—");
    expect(formatDDMMYYYY(undefined)).toBe("—");
    expect(formatDDMMYYYY("not-a-date")).toBe("—");
  });
});

describe("rótulo de encargos administrativos", () => {
  const base = { engagement_name: "Capacitación interna", client_short_name: "Ruizmier", client_legal_name: "Ruizmier SRL" };

  it("usa el nombre del encargo en funciones 0, 2 y 3", () => {
    for (const function_code of [0, 2, 3] as const) {
      expect(clientLabel({ ...base, function_code })).toBe("Capacitación interna");
    }
  });

  it("mantiene el cliente en los encargos de Cliente y en datos sin función", () => {
    expect(clientLabel({ ...base, function_code: 1 })).toBe("Ruizmier");
    expect(clientLabel({ ...base, function_code: null })).toBe("Ruizmier");
  });
});
