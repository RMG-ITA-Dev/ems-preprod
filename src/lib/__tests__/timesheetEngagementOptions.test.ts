import { describe, it, expect } from "vitest";
import {
  sortEngagements,
  engagementCoversDate,
  normalizeEngagementCode,
  selectEngagementOptions,
} from "../timesheetEngagementOptions";
import type { ApprovedEngagement } from "@/hooks/useTimesheetWeek";

function eng(
  id: string,
  code: string | null,
  name: string,
  clientName: string | null
): ApprovedEngagement {
  return {
    engagement_id: id,
    engagement_code: code,
    engagement_name: name,
    activity_required: false,
    work_order_required: false,
    is_internal: false,
    practica: null,
    funcion: null,
    start_date: null,
    end_date: null,
    client: clientName ? { client_id: id, client_legal_name: clientName } : null,
  };
}

describe("sortEngagements (BUG 0220-57)", () => {
  it("sorts by client_legal_name A-Z when clients differ", () => {
    const input = [
      eng("2", "B-001", "Beta", "Zebra Corp"),
      eng("1", "A-001", "Alpha", "Alpha Inc"),
    ];
    const result = sortEngagements(input);
    expect(result[0].engagement_id).toBe("1");
    expect(result[1].engagement_id).toBe("2");
  });

  it("sorts by engagement_code within the same client", () => {
    const input = [
      eng("2", "C-002", "Charlie", "Same Client"),
      eng("1", "A-001", "Alpha", "Same Client"),
      eng("3", "B-001", "Beta", "Same Client"),
    ];
    const result = sortEngagements(input);
    expect(result.map((e) => e.engagement_id)).toEqual(["1", "3", "2"]);
  });

  it("places null-client engagements before named-client engagements", () => {
    const input = [
      eng("2", "B-001", "Named", "ACME Corp"),
      eng("1", "A-001", "Internal", null),
    ];
    const result = sortEngagements(input);
    expect(result[0].engagement_id).toBe("1");
    expect(result[1].engagement_id).toBe("2");
  });

  it("falls back to engagement_name when engagement_code is null", () => {
    const input = [
      eng("2", null, "Zeta Project", "Same Client"),
      eng("1", null, "Alpha Project", "Same Client"),
    ];
    const result = sortEngagements(input);
    expect(result[0].engagement_id).toBe("1");
    expect(result[1].engagement_id).toBe("2");
  });

  it("does not mutate the original array", () => {
    const input = [
      eng("2", "B-001", "Beta", "Zebra Corp"),
      eng("1", "A-001", "Alpha", "Alpha Inc"),
    ];
    const original = [...input];
    sortEngagements(input);
    expect(input[0].engagement_id).toBe(original[0].engagement_id);
    expect(input[1].engagement_id).toBe(original[1].engagement_id);
  });
});

describe("engagementCoversDate (BUG 1028-217)", () => {
  const D = "2026-10-27";

  it("same-day engagement covers only its date", () => {
    const e = { start_date: D, end_date: D };
    expect(engagementCoversDate(e, D)).toBe(true);
    expect(engagementCoversDate(e, "2026-10-26")).toBe(false);
    expect(engagementCoversDate(e, "2026-10-28")).toBe(false);
  });

  it("null bounds are open", () => {
    expect(engagementCoversDate({ start_date: null, end_date: null }, D)).toBe(true);
    expect(engagementCoversDate({ start_date: null, end_date: D }, "2026-01-01")).toBe(true);
    expect(engagementCoversDate({ start_date: D, end_date: null }, "2027-01-01")).toBe(true);
  });
});

// BUG 1113-230: lista inicial por asignación + búsqueda por código completo tolerante.
describe("normalizeEngagementCode (BUG 1113-230)", () => {
  it("ignores case, spaces, dots and dashes", () => {
    for (const v of ["2026.231.068", "2026231068", "2026-231-068", " 2026 . 231 . 068 "]) {
      expect(normalizeEngagementCode(v)).toBe("2026231068");
    }
    expect(normalizeEngagementCode("ADM_01")).toBe(normalizeEngagementCode("adm_01"));
  });
});

describe("selectEngagementOptions (BUG 1113-230)", () => {
  const assigned = eng("a", "2026.111.001", "Auditoría", "ACME");
  const other = eng("b", "2026.231.068", "Precios de transferencia", "AHK Bolivia");
  const admin = { ...eng("adm", "ADM_01", "Feriados", null), funcion: 0 };
  const training = { ...eng("cap", "CAP_01", "Capacitación", null), funcion: 2 };
  const noCode = eng("nc", null, "Sin código", "Beta");
  const available = [assigned, other, admin, training, noCode];
  const ids = (list: { engagement_id: string }[]) => list.map((e) => e.engagement_id);

  it("returns everything when assignedIds is undefined (fail-open)", () => {
    expect(selectEngagementOptions(available, undefined, "")).toEqual(available);
  });

  // Administrativos por sociedad (2026-11-20, review del PR).
  it("always offers the pinned holiday engagement, even unassigned and with an empty search", () => {
    expect(ids(selectEngagementOptions(available, new Set(["a"]), "", "cap"))).toEqual(["a", "cap"]);
    expect(ids(selectEngagementOptions(available, new Set(), "", "cap"))).toEqual(["cap"]);
  });

  it("never offers a recordedOnly engagement, not by assignment, code or fail-open", () => {
    const recorded = { ...eng("rec", "ADM-J-01", "Administrativo Jauregui", null), funcion: 0, recordedOnly: true };
    const withRecorded = [...available, recorded];
    expect(ids(selectEngagementOptions(withRecorded, new Set(["rec"]), "ADM-J-01"))).not.toContain("rec");
    expect(ids(selectEngagementOptions(withRecorded, undefined, ""))).not.toContain("rec");
    expect(ids(selectEngagementOptions(withRecorded, new Set(), "", "rec"))).not.toContain("rec");
  });

  it("with an empty search shows assigned engagements only (administrative ones are not listed)", () => {
    expect(ids(selectEngagementOptions(available, new Set(["a"]), ""))).toEqual(["a"]);
  });

  it("with no assignments shows nothing until a full code is typed", () => {
    expect(ids(selectEngagementOptions(available, new Set(), ""))).toEqual([]);
  });

  it.each(["ADM_01", "adm_01", " ADM_01 "])("admits an administrative engagement by its full code (%s)", (q) => {
    expect(ids(selectEngagementOptions(available, new Set(["a"]), q))).toEqual(["a", "adm"]);
  });

  it.each(["ADM", "Feriados"])("never reveals an administrative engagement by a partial code or name (%s)", (q) => {
    expect(ids(selectEngagementOptions(available, new Set(), q))).toEqual([]);
  });

  it("keeps an assigned administrative engagement in the initial list", () => {
    expect(ids(selectEngagementOptions(available, new Set(["cap"]), ""))).toEqual(["cap"]);
  });

  it.each(["2026.231.068", "2026231068", "2026-231-068", " 2026.231.068 "])(
    "admits an unassigned engagement by its full code (%s)",
    (q) => {
      expect(ids(selectEngagementOptions(available, new Set(["a"]), q))).toEqual(["a", "b"]);
    },
  );

  it.each(["2026.231", "Precios", "AHK", "231.068"])(
    "never reveals an unassigned engagement by a partial code, name or client (%s)",
    (q) => {
      expect(ids(selectEngagementOptions(available, new Set(["a"]), q))).not.toContain("b");
    },
  );

  it("never matches an engagement with a null code", () => {
    expect(ids(selectEngagementOptions(available, new Set(), "Sin código"))).not.toContain("nc");
  });

  it("keeps the input order and does not duplicate an assigned engagement matched by code", () => {
    const result = ids(selectEngagementOptions(available, new Set(["a", "b"]), "2026.231.068"));
    expect(result).toEqual(["a", "b"]);
  });

  it("only searches inside `available` (an engagement out of the week is not revealed)", () => {
    expect(selectEngagementOptions([assigned], new Set(["a"]), "2026.231.068")).toEqual([assigned]);
  });
});
