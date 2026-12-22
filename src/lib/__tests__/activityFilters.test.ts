import { describe, it, expect } from "vitest";
import {
  buildActivityRoleContext,
  filterActivitiesForEngagement,
  filterWorksheetActivitiesByPractice,
  getSpecialistAutoActivityId,
  isAuditActivityAllowedForRole,
  isAuditClientEngagement,
} from "@/lib/activityFilters";

type TestActivity = {
  activity_id: string;
  is_system: boolean;
  service?: { code: number } | null;
};

const aud1: TestActivity = { activity_id: "aud-1", is_system: false, service: { code: 1 } };
const aud2: TestActivity = { activity_id: "aud-2", is_system: false, service: { code: 1 } };
const tax1: TestActivity = { activity_id: "tax-1", is_system: false, service: { code: 3 } };
const adm: TestActivity = { activity_id: "adm", is_system: true, service: null };

const all = [aud1, aud2, tax1, adm];

const ids = (list: TestActivity[]) => list.map((a) => a.activity_id);

describe("filterActivitiesForEngagement", () => {
  describe("funcion === 1 (cliente)", () => {
    it("shows only the matching practica's activities, excluding ADM", () => {
      expect(ids(filterActivitiesForEngagement(all, 1, 1))).toEqual(["aud-1", "aud-2"]);
    });

    it("matches a different practica code", () => {
      expect(ids(filterActivitiesForEngagement(all, 1, 3))).toEqual(["tax-1"]);
    });

    it("excludes activities from another practica", () => {
      const result = filterActivitiesForEngagement(all, 1, 1);
      expect(ids(result)).not.toContain("tax-1");
    });

    it("returns an empty list when practica is null", () => {
      expect(filterActivitiesForEngagement(all, 1, null)).toEqual([]);
    });

    it("returns an empty list when practica is undefined", () => {
      expect(filterActivitiesForEngagement(all, 1, undefined)).toEqual([]);
    });

    it("keeps the currently-selected activity visible even if it does not match", () => {
      // practica = 3 (Tax) but the current selection is an AUD activity (e.g. practica changed)
      const result = filterActivitiesForEngagement(all, 1, 3, "aud-1");
      expect(ids(result)).toEqual(["aud-1", "tax-1"]);
    });

    it("does not duplicate the current selection when it already matches", () => {
      const result = filterActivitiesForEngagement(all, 1, 1, "aud-1");
      expect(ids(result)).toEqual(["aud-1", "aud-2"]);
    });

    it("keeps the current selection visible even when it is ADM (stale from a funcion change)", () => {
      const result = filterActivitiesForEngagement(all, 1, 1, "adm");
      expect(ids(result)).toEqual(["aud-1", "aud-2", "adm"]);
    });
  });

  describe("funcion 0/2/3 (administrativa/capacitación/calidad)", () => {
    it("shows only ADM for funcion = 0", () => {
      expect(ids(filterActivitiesForEngagement(all, 0, null))).toEqual(["adm"]);
    });

    it("shows only ADM for funcion = 2, regardless of practica", () => {
      expect(ids(filterActivitiesForEngagement(all, 2, 1))).toEqual(["adm"]);
    });

    it("shows only ADM for funcion = 3", () => {
      expect(ids(filterActivitiesForEngagement(all, 3, null))).toEqual(["adm"]);
    });
  });

  describe("funcion == null (legacy, fail-closed)", () => {
    it("returns an empty list", () => {
      expect(filterActivitiesForEngagement(all, null, 1)).toEqual([]);
    });

    it("returns an empty list when funcion is undefined", () => {
      expect(filterActivitiesForEngagement(all, undefined, 1)).toEqual([]);
    });

    it("still keeps the currently-selected activity visible", () => {
      const result = filterActivitiesForEngagement(all, null, 1, "aud-1");
      expect(ids(result)).toEqual(["aud-1"]);
    });
  });
});

// 0825-183: strict practice scope for the work-order budget matrix — unlike
// filterActivitiesForEngagement, global/system activities (e.g. ADM) are never included.
type PracticeActivity = { activity_id: string; practica_id: string | null; is_system: boolean };

const AUD_ID = "practica-aud";
const TAX_ID = "practica-tax";

const pAud1: PracticeActivity = { activity_id: "aud-1", practica_id: AUD_ID, is_system: false };
const pTax1: PracticeActivity = { activity_id: "tax-1", practica_id: TAX_ID, is_system: false };
const pAdm: PracticeActivity = { activity_id: "adm", practica_id: null, is_system: true };
const pGlobalNonSystem: PracticeActivity = { activity_id: "legacy-global", practica_id: null, is_system: false };

const practiceAll = [pAud1, pTax1, pAdm, pGlobalNonSystem];
const practiceIds = (list: PracticeActivity[]) => list.map((a) => a.activity_id);

describe("filterWorksheetActivitiesByPractice", () => {
  it("shows only the matching practice's activities", () => {
    expect(practiceIds(filterWorksheetActivitiesByPractice(practiceAll, AUD_ID))).toEqual(["aud-1"]);
  });

  it("excludes activities from another practice", () => {
    const result = filterWorksheetActivitiesByPractice(practiceAll, AUD_ID);
    expect(practiceIds(result)).not.toContain("tax-1");
  });

  it("excludes ADM (system, practica_id null)", () => {
    const result = filterWorksheetActivitiesByPractice(practiceAll, AUD_ID);
    expect(practiceIds(result)).not.toContain("adm");
  });

  it("excludes any activity with practica_id null, global or not", () => {
    const result = filterWorksheetActivitiesByPractice(practiceAll, AUD_ID);
    expect(practiceIds(result)).not.toContain("legacy-global");
  });

  it("excludes system activities even when practica_id would otherwise match", () => {
    const systemWithPractica: PracticeActivity = { activity_id: "sys-aud", practica_id: AUD_ID, is_system: true };
    const result = filterWorksheetActivitiesByPractice([...practiceAll, systemWithPractica], AUD_ID);
    expect(practiceIds(result)).not.toContain("sys-aud");
  });

  it("returns an empty list when the practice is null", () => {
    expect(filterWorksheetActivitiesByPractice(practiceAll, null)).toEqual([]);
  });

  it("returns an empty list when the practice is undefined", () => {
    expect(filterWorksheetActivitiesByPractice(practiceAll, undefined)).toEqual([]);
  });
});

// BUG 1113-235: actividades de Auditoría según el rol del usuario.
describe("Auditoría por rol (1113-235)", () => {
  type RoleActivity = TestActivity & { specialty?: string | null };
  const a1: RoleActivity = { activity_id: "a1", is_system: false, service: { code: 1 }, specialty: null };
  const a2: RoleActivity = { activity_id: "a2", is_system: false, service: { code: 1 }, specialty: null };
  const a3: RoleActivity = { activity_id: "a3", is_system: false, service: { code: 1 }, specialty: null };
  const a4: RoleActivity = { activity_id: "a4", is_system: false, service: { code: 1 } };
  const a5: RoleActivity = { activity_id: "a5", is_system: false, service: { code: 1 }, specialty: "ita" };
  const a6: RoleActivity = { activity_id: "a6", is_system: false, service: { code: 1 }, specialty: "tax" };
  const taxPractice: RoleActivity = { activity_id: "tax-a1", is_system: false, service: { code: 3 }, specialty: null };
  const admRow: RoleActivity = { activity_id: "adm", is_system: true, service: null, specialty: null };
  const catalog = [a1, a2, a3, a4, a5, a6, taxPractice, admRow];
  const ready = (roleKey: string | null) => ({ ready: true, roleKey });
  const roleIds = (list: RoleActivity[]) => list.map((a) => a.activity_id);

  it.each(["ita_manager", "ita_senior", "ita_assistant"])("%s ve solo Actividades IT Audit", (role) => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 1, undefined, ready(role)))).toEqual(["a5"]);
  });

  it.each(["tax_manager", "tax_senior", "tax_assistant"])("%s ve solo Actividades Tax", (role) => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 1, undefined, ready(role)))).toEqual(["a6"]);
  });

  it.each(["manager", "senior", "staff", "partner", null])("%s ve solo las cuatro generales", (role) => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 1, undefined, ready(role)))).toEqual([
      "a1", "a2", "a3", "a4",
    ]);
  });

  it("admin ve las seis", () => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 1, undefined, ready("admin")))).toEqual([
      "a1", "a2", "a3", "a4", "a5", "a6",
    ]);
  });

  it("con el rol sin cargar no ofrece ninguna, salvo la seleccionada", () => {
    const loading = { ready: false, roleKey: null };
    expect(filterActivitiesForEngagement(catalog, 1, 1, undefined, loading)).toEqual([]);
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 1, "a5", loading))).toEqual(["a5"]);
  });

  it("conserva la actividad seleccionada aunque el rol no la permita (solo para mostrarla)", () => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 1, "a5", ready("manager")))).toEqual([
      "a1", "a2", "a3", "a4", "a5",
    ]);
  });

  it("fuera de Auditoría no aplica la regla (especialista en otra práctica)", () => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 3, undefined, ready("ita_manager")))).toEqual(["tax-a1"]);
  });

  it("encargos administrativos siguen con ADM", () => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 0, 1, undefined, ready("tax_senior")))).toEqual(["adm"]);
  });

  it("sin roleContext el resultado no cambia (guards de históricos)", () => {
    expect(roleIds(filterActivitiesForEngagement(catalog, 1, 1))).toEqual(["a1", "a2", "a3", "a4", "a5", "a6"]);
  });

  it("la elegibilidad sigue a la marca de la actividad, no a su código", () => {
    const renumbered: RoleActivity = { activity_id: "aud-a2-ahora-ita", is_system: false, service: { code: 1 }, specialty: "ita" };
    expect(roleIds(filterActivitiesForEngagement([a1, renumbered], 1, 1, undefined, ready("ita_senior")))).toEqual([
      "aud-a2-ahora-ita",
    ]);
  });
});

describe("isAuditActivityAllowedForRole / helpers (1113-235)", () => {
  it("tabla rol × especialidad", () => {
    expect(isAuditActivityAllowedForRole("ita", "ita_senior")).toBe(true);
    expect(isAuditActivityAllowedForRole(null, "ita_senior")).toBe(false);
    expect(isAuditActivityAllowedForRole("tax", "ita_senior")).toBe(false);
    expect(isAuditActivityAllowedForRole("tax", "tax_assistant")).toBe(true);
    expect(isAuditActivityAllowedForRole(undefined, "manager")).toBe(true);
    expect(isAuditActivityAllowedForRole("ita", "manager")).toBe(false);
    expect(isAuditActivityAllowedForRole(null, null)).toBe(true);
    expect(isAuditActivityAllowedForRole("tax", undefined)).toBe(false);
    expect(isAuditActivityAllowedForRole("ita", "admin")).toBe(true);
    expect(isAuditActivityAllowedForRole(null, "admin")).toBe(true);
  });

  it("isAuditClientEngagement solo con funcion 1 y practica 1", () => {
    expect(isAuditClientEngagement(1, 1)).toBe(true);
    expect(isAuditClientEngagement(1, 3)).toBe(false);
    expect(isAuditClientEngagement(0, 1)).toBe(false);
    expect(isAuditClientEngagement(null, 1)).toBe(false);
  });

  it("buildActivityRoleContext: listo con ready o no-role", () => {
    expect(buildActivityRoleContext("ready", "manager")).toEqual({ ready: true, roleKey: "manager" });
    expect(buildActivityRoleContext("no-role", null)).toEqual({ ready: true, roleKey: null });
    expect(buildActivityRoleContext("loading", undefined)).toEqual({ ready: false, roleKey: null });
    expect(buildActivityRoleContext("error", "ita_senior")).toEqual({ ready: false, roleKey: "ita_senior" });
  });
});

describe("getSpecialistAutoActivityId", () => {
  const act = (activity_id: string, code: number | null, specialty: string | null = null) => ({
    activity_id,
    is_system: code === null,
    service: code === null ? null : { code },
    specialty,
  });
  const catalog = [act("adm", null), act("a1", 1), act("a5", 1, "ita"), act("a6", 1, "tax"), act("tax-a1", 3)];
  const ready = (roleKey: string | null) => ({ ready: true, roleKey });

  it.each([
    ["ita_manager", "a5"],
    ["ita_senior", "a5"],
    ["ita_assistant", "a5"],
    ["tax_manager", "a6"],
    ["tax_senior", "a6"],
    ["tax_assistant", "a6"],
  ])("%s en cliente de Auditoría: %s", (role, expected) => {
    expect(getSpecialistAutoActivityId(catalog, 1, 1, ready(role))).toBe(expected);
  });

  it.each(["manager", "senior", "admin", null])("%s: null, aunque solo se ofrezca una actividad", (role) => {
    expect(getSpecialistAutoActivityId([act("a1", 1)], 1, 1, ready(role))).toBeNull();
  });

  it.each([
    [1, 3],
    [1, null],
    [0, 1],
    [2, 1],
    [3, 1],
    [null, 1],
    [undefined, undefined],
  ])("funcion=%s practica=%s: null", (funcion, practica) => {
    expect(getSpecialistAutoActivityId(catalog, funcion, practica, ready("ita_senior"))).toBeNull();
  });

  it("rol sin cargar o sin contexto: null", () => {
    expect(getSpecialistAutoActivityId(catalog, 1, 1, { ready: false, roleKey: "ita_senior" })).toBeNull();
    expect(getSpecialistAutoActivityId(catalog, 1, 1, undefined)).toBeNull();
  });

  it("con ninguna o con varias actividades de la especialidad: null", () => {
    expect(getSpecialistAutoActivityId([act("a1", 1)], 1, 1, ready("ita_senior"))).toBeNull();
    expect(getSpecialistAutoActivityId([...catalog, act("a7", 1, "ita")], 1, 1, ready("ita_senior"))).toBeNull();
  });
});
