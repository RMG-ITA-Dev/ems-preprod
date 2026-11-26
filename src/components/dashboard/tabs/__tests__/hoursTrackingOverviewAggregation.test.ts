import { describe, it, expect } from "vitest";
import {
  approvalPercentages,
  formatTrackingDate,
  safeNumber,
  toHoursTrackingViewModel,
} from "../hoursTrackingOverviewAggregation";
import {
  emptyHoursTrackingPayload,
  type HoursTrackingPayload,
} from "../hoursTrackingOverviewTypes";

// 1125-242 (plan_v2.md, Tests): el view-model nunca lanza ni produce NaN, ordena a los vencidos
// primero y marca como "sin práctica"/"sin responsable" lo que el RPC devuelve con NULL.

function payload(overrides: Partial<HoursTrackingPayload> = {}): HoursTrackingPayload {
  return { ...emptyHoursTrackingPayload(), ...overrides };
}

const EMPTY_VM_SHAPE = {
  today: null,
  societies: [],
  defaultSocietyId: null,
  trackingStart: null,
  hoursByPractice: [],
  totalClientHours: 0,
  totalAdminHours: 0,
  submission: { trackedPeople: 0, upToDate: 0, withOwedWeeks: 0, people: [] },
  approvals: { approved: 0, rejected: 0, pending: 0, total: 0, byApprover: [] },
};

describe("toHoursTrackingViewModel: payload vacío o malformado", () => {
  it("null/undefined -> view-model vacío", () => {
    expect(toHoursTrackingViewModel(null)).toEqual(EMPTY_VM_SHAPE);
    expect(toHoursTrackingViewModel(undefined)).toEqual(EMPTY_VM_SHAPE);
  });

  it("el payload vacío del factory -> view-model vacío", () => {
    expect(toHoursTrackingViewModel(emptyHoursTrackingPayload())).toEqual(EMPTY_VM_SHAPE);
  });

  it("claves faltantes o de tipo incorrecto no lanzan", () => {
    const malformed = {
      meta: "x",
      hours_by_practice: { not: "an array" },
      submission: { summary: null, people: "nope" },
      approvals: { lines: [], by_approver: 5 },
    } as unknown as HoursTrackingPayload;
    expect(toHoursTrackingViewModel(malformed)).toEqual(EMPTY_VM_SHAPE);
  });

  it("numéricos no finitos o de texto se normalizan, sin NaN", () => {
    expect(safeNumber("12.5")).toBe(12.5);
    expect(safeNumber(undefined)).toBe(0);
    expect(safeNumber(NaN)).toBe(0);
    expect(safeNumber(Infinity)).toBe(0);
    const vm = toHoursTrackingViewModel(
      payload({
        hours_by_practice: [
          { practica_code: 1, practica_name: "Audit", client_hours: "7" as unknown as number, admin_hours: NaN },
        ],
      }),
    );
    expect(vm.hoursByPractice[0].clientHours).toBe(7);
    expect(vm.hoursByPractice[0].adminHours).toBe(0);
    expect(vm.hoursByPractice[0].totalHours).toBe(7);
  });
});

describe("approvalPercentages", () => {
  it("los porcentajes suman ~100", () => {
    const p = approvalPercentages({ approved: 7, rejected: 2, pending: 1 });
    expect(p.approved).toBeCloseTo(70);
    expect(p.rejected).toBeCloseTo(20);
    expect(p.pending).toBeCloseTo(10);
    expect(p.approved + p.rejected + p.pending).toBeCloseTo(100);
  });

  it("total 0 -> 0 % en todo, nunca NaN", () => {
    const p = approvalPercentages({ approved: 0, rejected: 0, pending: 0 });
    expect(p).toEqual({ approved: 0, rejected: 0, pending: 0 });
    expect(Number.isNaN(p.approved)).toBe(false);
  });

  it("el view-model expone el total de líneas", () => {
    const vm = toHoursTrackingViewModel(
      payload({ approvals: { lines: { approved: 3, rejected: 1, pending: 2 }, by_approver: [] } }),
    );
    expect(vm.approvals.total).toBe(6);
  });
});

describe("toHoursTrackingViewModel: mapeos y orden", () => {
  it("práctica NULL -> isUnassigned (la UI la rotula 'Sin práctica'); totales Cliente/Administrativas", () => {
    const vm = toHoursTrackingViewModel(
      payload({
        hours_by_practice: [
          { practica_code: 1, practica_name: "Audit", client_hours: 10, admin_hours: 2 },
          { practica_code: null, practica_name: null, client_hours: 4, admin_hours: 1 },
        ],
      }),
    );
    expect(vm.hoursByPractice[0]).toMatchObject({ isUnassigned: false, practicaName: "Audit", totalHours: 12 });
    expect(vm.hoursByPractice[1]).toMatchObject({ isUnassigned: true, practicaCode: null, practicaName: null });
    expect(vm.totalClientHours).toBe(14);
    expect(vm.totalAdminHours).toBe(3);
  });

  it("personas: vencidas primero, luego más semanas, luego nombre; semanas por fecha", () => {
    const person = (id: string, name: string, owed: number, overdue: number, weeks: string[]) => ({
      staff_id: id,
      full_name: name,
      society_name: "S",
      practica_name: "P",
      owed_count: owed,
      overdue_count: overdue,
      weeks: weeks.map((w) => ({
        week_start: w,
        kind: "not_submitted" as const,
        deadline_state: "overdue" as const,
        saved_hours: 0,
      })),
    });
    const vm = toHoursTrackingViewModel(
      payload({
        submission: {
          summary: { tracked_people: 4, up_to_date: 0, with_owed_weeks: 4 },
          people: [
            person("d", "Dora", 1, 0, ["2026-11-23"]),
            person("b", "Bruno", 2, 2, ["2026-11-16", "2026-11-09"]),
            person("a", "Ana", 2, 2, ["2026-11-09"]),
            person("c", "Carla", 3, 1, ["2026-11-09"]),
          ],
        },
      }),
    );
    expect(vm.submission.people.map((p) => p.staffId)).toEqual(["a", "b", "c", "d"]);
    expect(vm.submission.people[1].weeks.map((w) => w.weekStart)).toEqual(["2026-11-09", "2026-11-16"]);
  });

  it("kind y deadline_state: valores conocidos pasan; los desconocidos caen a no enviada/vencida", () => {
    const vm = toHoursTrackingViewModel(
      payload({
        submission: {
          summary: { tracked_people: 1, up_to_date: 0, with_owed_weeks: 1 },
          people: [
            {
              staff_id: "x",
              full_name: "X",
              society_name: null,
              practica_name: null,
              owed_count: 3,
              overdue_count: 1,
              weeks: [
                { week_start: "2026-11-02", kind: "rejected", deadline_state: "pending", saved_hours: 8 },
                { week_start: "2026-11-09", kind: "weird" as never, deadline_state: "weird" as never, saved_hours: 0 },
              ],
            },
          ],
        },
      }),
    );
    expect(vm.submission.people[0].weeks).toEqual([
      { weekStart: "2026-11-02", kind: "rejected", deadlineState: "pending", savedHours: 8 },
      { weekStart: "2026-11-09", kind: "not_submitted", deadlineState: "overdue", savedHours: 0 },
    ]);
  });

  it("aprobador NULL -> isUnassigned ('Sin responsable'); ordenado por líneas pendientes", () => {
    const vm = toHoursTrackingViewModel(
      payload({
        approvals: {
          lines: { approved: 0, rejected: 0, pending: 9 },
          by_approver: [
            {
              approver_staff_id: "m1",
              approver_name: "Marta",
              distinct_users: 2,
              weekly_timesheets: 3,
              pending_lines: 3,
              oldest_pending_since: "2026-11-10",
            },
            {
              approver_staff_id: null,
              approver_name: null,
              distinct_users: 4,
              weekly_timesheets: 4,
              pending_lines: 6,
              oldest_pending_since: "2026-11-02",
            },
          ],
        },
      }),
    );
    expect(vm.approvals.byApprover.map((a) => a.pendingLines)).toEqual([6, 3]);
    expect(vm.approvals.byApprover[0]).toMatchObject({ isUnassigned: true, approverName: null });
    expect(vm.approvals.byApprover[1]).toMatchObject({ isUnassigned: false, approverName: "Marta" });
  });

  it("sociedades y sociedad por defecto del meta", () => {
    const base = emptyHoursTrackingPayload();
    const vm = toHoursTrackingViewModel({
      ...base,
      meta: {
        ...base.meta,
        default_society_id: "s1",
        tracking_start: "2026-11-02",
        societies: [{ society_id: "s1", name: "Uno" }],
      },
    });
    expect(vm.societies).toEqual([{ society_id: "s1", name: "Uno" }]);
    expect(vm.defaultSocietyId).toBe("s1");
    expect(vm.trackingStart).toBe("2026-11-02");
  });
});

describe("formatTrackingDate", () => {
  it("YYYY-MM-DD -> DD/MM/YYYY sin pasar por Date", () => {
    expect(formatTrackingDate("2026-11-09")).toBe("09/11/2026");
    expect(formatTrackingDate("2026-11-09T04:00:00Z")).toBe("09/11/2026");
  });
  it("vacío -> cadena vacía", () => {
    expect(formatTrackingDate(null)).toBe("");
    expect(formatTrackingDate(undefined)).toBe("");
  });
});
