// 1110-220 — espejo en la UI de las reglas de BD para alta y edición de encargos (plan_v3: solo Talento Humano y
// Sistemas crean y escriben lo administrativo).
import { describe, it, expect } from "vitest";
import type { ScopeKey } from "@/hooks/useAuthorization";
import {
  ADMINISTRATIVE_CREATOR_ROLE_KEYS,
  ADMINISTRATIVE_ONLY_CREATOR_ROLE_KEYS,
  canCreateWorkOrderFor,
  canEditEngagement,
  canOverrideProfileScopeOnCreate,
  canWriteAdministrativeWork,
  defaultEngagementScopeView,
  engagementScopeTabs,
  isAdministrativeCreator,
  isAdministrativeOnlyCreator,
  isMyClientEngagement,
  isMySocietyEngagement,
  isSqrOnlyEngagement,
  matchesEngagementScopeView,
  ownEngagementsListRoute,
  showsWorkMatrixAndOrdersMenus,
  type EngagementEditTarget,
} from "@/lib/engagementRoleAccess";

const ME = "staff-me";
const OTHER = "staff-other";

const engagement = (over: Partial<EngagementEditTarget> = {}): EngagementEditTarget => ({
  manager_id: OTHER,
  partner_id: OTHER,
  funcion: 1,
  created_by_staff_id: OTHER,
  ...over,
});

const access = ({
  hasUpdate = true,
  updateScope = "assigned_engagements" as ScopeKey | null,
  roleKey = "accounting_manager" as string | null,
  myStaffId = ME as string | null,
  target = engagement(),
} = {}) =>
  canEditEngagement({
    can: (perm) => (perm === "engagement.update" ? hasUpdate : true),
    scope: (perm) => (perm === "engagement.update" ? updateScope : null),
    roleKey,
    myStaffId,
    engagement: target,
  });

describe("isAdministrativeOnlyCreator — espejo de enforce_engagement_profile_scope", () => {
  it.each(["hr_analyst", "hr_manager"])("%s solo crea encargos no-Cliente", (roleKey) => {
    expect(isAdministrativeOnlyCreator(roleKey)).toBe(true);
  });

  it.each(["admin", "manager", "partner", "director", "ita_manager", "tax_manager",
    "accounting_manager", "risk_supervisor", "secretariat_head"])(
    "%s no queda forzado al modo administrativo",
    (roleKey) => {
      expect(isAdministrativeOnlyCreator(roleKey)).toBe(false);
    },
  );

  it("sin rol (cargando o null) no fuerza nada", () => {
    expect(isAdministrativeOnlyCreator(null)).toBe(false);
    expect(isAdministrativeOnlyCreator(undefined)).toBe(false);
  });

  it("la lista es Talento Humano (Analista y Gerente)", () => {
    expect([...ADMINISTRATIVE_ONLY_CREATOR_ROLE_KEYS].sort()).toEqual(["hr_analyst", "hr_manager"]);
  });
});

describe("canOverrideProfileScopeOnCreate — 1116-238, espejo de enforce_engagement_profile_scope", () => {
  it.each(["hr_manager", "hr_analyst"])("%s elige sociedad/práctica/oficina en el alta administrativa", (roleKey) => {
    expect(canOverrideProfileScopeOnCreate(roleKey, { isEdit: false, administrativeMode: true })).toBe(true);
  });

  it.each(["hr_manager", "hr_analyst"])("%s no las elige al editar ni fuera del modo administrativo", (roleKey) => {
    expect(canOverrideProfileScopeOnCreate(roleKey, { isEdit: true, administrativeMode: true })).toBe(false);
    expect(canOverrideProfileScopeOnCreate(roleKey, { isEdit: false, administrativeMode: false })).toBe(false);
  });

  // admin y senior_partner eligen por canChooseProfileScopeFreely, no por esta regla.
  it.each(["admin", "senior_partner", "manager", "director", "partner", "ita_manager", "accounting_manager", null, undefined])(
    "%s no entra por esta regla",
    (roleKey) => {
      expect(canOverrideProfileScopeOnCreate(roleKey, { isEdit: false, administrativeMode: true })).toBe(false);
    },
  );
});

describe("isAdministrativeCreator — quién crea encargos no-Cliente (plan_v3, N1)", () => {
  it("la lista es Sistemas y Talento Humano, espejo del trigger", () => {
    expect([...ADMINISTRATIVE_CREATOR_ROLE_KEYS].sort()).toEqual(["admin", "hr_analyst", "hr_manager"]);
  });

  it.each(["manager", "ita_manager", "tax_manager", "accounting_manager", "risk_supervisor", "secretariat_head", "partner"])(
    "%s no crea encargos no-Cliente",
    (roleKey) => {
      expect(isAdministrativeCreator(roleKey)).toBe(false);
    },
  );

  it("sin rol no crea", () => {
    expect(isAdministrativeCreator(null)).toBe(false);
  });
});

describe("canWriteAdministrativeWork — espejo de can_write_administrative_work (plan_v3, N5)", () => {
  const target = (funcion: number | null, partner_id: string | null = OTHER, created_by_staff_id: string | null = OTHER) => ({
    funcion,
    partner_id,
    created_by_staff_id,
  });

  it("en Cliente no restringe a nadie (funcion 1 o NULL)", () => {
    expect(canWriteAdministrativeWork({ roleKey: "manager", myStaffId: ME, engagement: target(1) })).toBe(true);
    expect(canWriteAdministrativeWork({ roleKey: "manager", myStaffId: ME, engagement: target(null) })).toBe(true);
  });

  it("admin escribe en cualquier no-Cliente", () => {
    expect(canWriteAdministrativeWork({ roleKey: "admin", myStaffId: ME, engagement: target(0) })).toBe(true);
  });

  it.each(["hr_manager", "hr_analyst"])("%s escribe solo el no-Cliente que creó (plan_v5, N10)", (roleKey) => {
    expect(canWriteAdministrativeWork({ roleKey, myStaffId: ME, engagement: target(0, OTHER, ME) })).toBe(true);
    expect(canWriteAdministrativeWork({ roleKey, myStaffId: ME, engagement: target(0) })).toBe(false);
  });

  it.each(["manager", "ita_manager", "accounting_manager", "risk_supervisor", "secretariat_head"])(
    "%s no escribe en no-Cliente aunque sea el Gerente",
    (roleKey) => {
      expect(canWriteAdministrativeWork({ roleKey, myStaffId: ME, engagement: target(2) })).toBe(false);
    },
  );

  it("Control de Calidad (3): solo admin y el Socio escriben; Talento Humano no (N19)", () => {
    expect(canWriteAdministrativeWork({ roleKey: "admin", myStaffId: ME, engagement: target(3) })).toBe(true);
    expect(canWriteAdministrativeWork({ roleKey: "hr_manager", myStaffId: ME, engagement: target(3) })).toBe(false);
    expect(canWriteAdministrativeWork({ roleKey: "partner", myStaffId: ME, engagement: target(3, ME) })).toBe(true);
  });

  it("el Socio del encargo no-Cliente escribe (firma la OT)", () => {
    expect(canWriteAdministrativeWork({ roleKey: "partner", myStaffId: ME, engagement: target(0, ME) })).toBe(true);
    expect(canWriteAdministrativeWork({ roleKey: "partner", myStaffId: null, engagement: target(0, ME) })).toBe(false);
  });
});

describe("canCreateWorkOrderFor — espejo de las políticas INSERT de work_orders", () => {
  const eng = (over: { funcion?: number | null; manager_id?: string | null; created_by_staff_id?: string | null } = {}) => ({
    funcion: 1 as number | null,
    manager_id: OTHER as string | null,
    created_by_staff_id: OTHER as string | null,
    ...over,
  });

  it("admin crea en cualquier encargo", () => {
    expect(canCreateWorkOrderFor({ roleKey: "admin", myStaffId: null, engagement: eng({ funcion: 0 }) })).toBe(true);
  });

  it("en Cliente crea el Gerente del encargo", () => {
    expect(canCreateWorkOrderFor({ roleKey: "manager", myStaffId: ME, engagement: eng({ manager_id: ME }) })).toBe(true);
    expect(canCreateWorkOrderFor({ roleKey: "manager", myStaffId: ME, engagement: eng() })).toBe(false);
  });

  it.each(["manager", "accounting_manager", "risk_supervisor", "secretariat_head"])(
    "en no-Cliente %s no crea aunque sea el Gerente",
    (roleKey) => {
      expect(canCreateWorkOrderFor({ roleKey, myStaffId: ME, engagement: eng({ funcion: 0, manager_id: ME }) })).toBe(false);
    },
  );

  it("la OT de Control de Calidad la crea solo admin (N19)", () => {
    expect(canCreateWorkOrderFor({ roleKey: "admin", myStaffId: ME, engagement: eng({ funcion: 3 }) })).toBe(true);
    expect(canCreateWorkOrderFor({ roleKey: "hr_manager", myStaffId: ME, engagement: eng({ funcion: 3, manager_id: ME }) })).toBe(false);
  });

  it("en no-Cliente crea el Talento Humano que lo creó; ser su Aprobador de horas no alcanza (plan_v5)", () => {
    expect(canCreateWorkOrderFor({ roleKey: "hr_manager", myStaffId: ME, engagement: eng({ funcion: 0, created_by_staff_id: ME }) })).toBe(true);
    expect(canCreateWorkOrderFor({ roleKey: "hr_manager", myStaffId: ME, engagement: eng({ funcion: 0, manager_id: ME }) })).toBe(false);
    expect(canCreateWorkOrderFor({ roleKey: "hr_manager", myStaffId: ME, engagement: eng({ funcion: 0 }) })).toBe(false);
    expect(canCreateWorkOrderFor({ roleKey: "hr_analyst", myStaffId: ME, engagement: eng({ funcion: 2, created_by_staff_id: ME }) })).toBe(true);
    expect(canCreateWorkOrderFor({ roleKey: "hr_analyst", myStaffId: ME, engagement: eng({ funcion: 2 }) })).toBe(false);
  });
});

describe("canEditEngagement — espejo de las políticas UPDATE de engagements", () => {
  it("sin engagement.update nunca edita, aunque sea el creador", () => {
    expect(access({ hasUpdate: false, target: engagement({ created_by_staff_id: ME }) })).toBe(false);
  });

  it("alcance firm edita cualquier encargo", () => {
    expect(access({ updateScope: "firm", roleKey: "admin" })).toBe(true);
  });

  it("el creador edita su encargo", () => {
    expect(access({ target: engagement({ created_by_staff_id: ME }) })).toBe(true);
  });

  it("el Gerente asignado edita aunque no lo haya creado", () => {
    expect(access({ target: engagement({ manager_id: ME }) })).toBe(true);
  });

  it("el Socio asignado edita", () => {
    expect(access({ target: engagement({ partner_id: ME }) })).toBe(true);
  });

  it("quien solo lo ve por otro camino (p. ej. Riesgos o Contabilidad leyendo toda la firma) no edita", () => {
    expect(access({ roleKey: "risk_supervisor" })).toBe(false);
    expect(access({ roleKey: "accounting_manager" })).toBe(false);
  });

  it.each(["hr_manager", "hr_analyst"])(
    "%s edita solo los no-Cliente que creó; los demás (aunque sea su Aprobador) los ve en solo lectura (plan_v5, N10)",
    (roleKey) => {
      expect(access({ roleKey, target: engagement({ funcion: 0 }) })).toBe(false);
      expect(access({ roleKey, target: engagement({ funcion: 2 }) })).toBe(false);
      expect(access({ roleKey, target: engagement({ funcion: 0, created_by_staff_id: ME }) })).toBe(true);
      expect(access({ roleKey, target: engagement({ funcion: 2, manager_id: ME }) })).toBe(false);
    },
  );

  it.each(["accounting_manager", "secretariat_head", "risk_supervisor", "manager"])(
    "%s no edita un no-Cliente ni siendo su Gerente (plan_v3, N5)",
    (roleKey) => {
      expect(access({ roleKey, target: engagement({ funcion: 0 }) })).toBe(false);
      expect(access({ roleKey, target: engagement({ funcion: 0, manager_id: ME }) })).toBe(false);
      expect(access({ roleKey, target: engagement({ funcion: 0, created_by_staff_id: ME }) })).toBe(false);
    },
  );

  it("el Gerente normal sigue editando su encargo de Cliente", () => {
    expect(access({ roleKey: "manager", target: engagement({ manager_id: ME }) })).toBe(true);
  });

  it("Control de Calidad: solo admin edita el encargo, ni su Gerente ni su Socio (N19)", () => {
    expect(access({ roleKey: "admin", updateScope: "firm", target: engagement({ funcion: 3 }) })).toBe(true);
    expect(access({ roleKey: "hr_manager", target: engagement({ funcion: 3, manager_id: ME }) })).toBe(false);
    expect(access({ roleKey: "partner", target: engagement({ funcion: 3, partner_id: ME }) })).toBe(false);
  });

  it("el Socio edita su no-Cliente", () => {
    expect(access({ roleKey: "partner", target: engagement({ funcion: 0, partner_id: ME }) })).toBe(true);
  });

  it("sin staff resuelto queda en solo lectura (fail-closed)", () => {
    expect(access({ myStaffId: null, target: engagement({ created_by_staff_id: ME, manager_id: ME }) })).toBe(false);
  });

  it("un created_by_staff_id ausente no coincide con nadie", () => {
    expect(access({ target: { manager_id: OTHER, partner_id: OTHER, funcion: 1 } })).toBe(false);
  });
});

describe("showsWorkMatrixAndOrdersMenus", () => {
  it("oculta Matriz y Órdenes de Trabajo solo al Supervisor de Riesgos", () => {
    expect(showsWorkMatrixAndOrdersMenus("risk_supervisor")).toBe(false);
  });

  it("los demás roles, y el rol aún sin resolver, los siguen viendo", () => {
    for (const role of ["admin", "risk_partner", "partner", "manager", "hr_manager", "accounting_manager", null, undefined]) {
      expect(showsWorkMatrixAndOrdersMenus(role)).toBe(true);
    }
  });
});

describe("1116-239 — vistas del listado de Encargos (Socio / Director)", () => {
  const asPartner = { partner_id: ME, manager_id: OTHER, sqr_id: null };
  const asManager = { partner_id: OTHER, manager_id: ME, sqr_id: null };
  const sqrOnly = { partner_id: OTHER, manager_id: OTHER, sqr_id: ME };
  const partnerAndSqr = { partner_id: ME, manager_id: OTHER, sqr_id: ME };
  const unrelated = { partner_id: OTHER, manager_id: OTHER, sqr_id: OTHER };
  const MY_SOC = "soc-pelaez";
  const OTHER_SOC = "soc-jauregui";

  it("isMyClientEngagement: solo Socio o Gerente; SQR no cuenta; sin ficha, nada", () => {
    expect(isMyClientEngagement(asPartner, ME)).toBe(true);
    expect(isMyClientEngagement(asManager, ME)).toBe(true);
    expect(isMyClientEngagement(sqrOnly, ME)).toBe(false);
    expect(isMyClientEngagement(unrelated, ME)).toBe(false);
    expect(isMyClientEngagement(asPartner, null)).toBe(false);
    expect(isMyClientEngagement(asPartner, undefined)).toBe(false);
  });

  it("isSqrOnlyEngagement: SQR sin ser Socio ni Gerente (una fila nunca en dos pestañas)", () => {
    expect(isSqrOnlyEngagement(sqrOnly, ME)).toBe(true);
    expect(isSqrOnlyEngagement(partnerAndSqr, ME)).toBe(false);
    expect(isSqrOnlyEngagement(asPartner, ME)).toBe(false);
    expect(isSqrOnlyEngagement(unrelated, ME)).toBe(false);
    expect(isSqrOnlyEngagement(sqrOnly, null)).toBe(false);
  });

  it("engagementScopeTabs: Socio siempre con su sociedad; Director sin pestañas salvo que sea SQR", () => {
    expect(engagementScopeTabs("partner", false)).toEqual(["mine", "society"]);
    expect(engagementScopeTabs("partner", true)).toEqual(["mine", "sqr", "society"]);
    expect(engagementScopeTabs("director", false)).toBeNull();
    expect(engagementScopeTabs("director", true)).toEqual(["mine", "sqr"]);
    for (const role of ["admin", "manager", "senior_partner", "risk_partner", "sqr", null, undefined]) {
      expect(engagementScopeTabs(role, true)).toBeNull();
    }
  });

  it("defaultEngagementScopeView: Socio abre en su sociedad, Director en lo suyo", () => {
    expect(defaultEngagementScopeView("partner")).toBe("society");
    expect(defaultEngagementScopeView("director")).toBe("mine");
  });

  it("isMySocietyEngagement: solo la sociedad de la ficha; sin sociedad, nada", () => {
    expect(isMySocietyEngagement({ ...unrelated, society_id: MY_SOC }, MY_SOC)).toBe(true);
    expect(isMySocietyEngagement({ ...asPartner, society_id: OTHER_SOC }, MY_SOC)).toBe(false);
    expect(isMySocietyEngagement({ ...unrelated, society_id: null }, MY_SOC)).toBe(false);
    expect(isMySocietyEngagement({ ...unrelated, society_id: MY_SOC }, null)).toBe(false);
  });

  it("matchesEngagementScopeView reparte cada fila en su vista", () => {
    expect(matchesEngagementScopeView({ ...unrelated, society_id: MY_SOC }, "society", ME, MY_SOC)).toBe(true);
    // Encargo de OTRA sociedad donde soy Socio (bucket 2b del RPC): "Mis encargos", no "de mi sociedad".
    const otherSocietyMine = { ...asPartner, society_id: OTHER_SOC };
    expect(matchesEngagementScopeView(otherSocietyMine, "society", ME, MY_SOC)).toBe(false);
    expect(matchesEngagementScopeView(otherSocietyMine, "mine", ME, MY_SOC)).toBe(true);
    expect(matchesEngagementScopeView(asPartner, "mine", ME, MY_SOC)).toBe(true);
    expect(matchesEngagementScopeView(sqrOnly, "mine", ME, MY_SOC)).toBe(false);
    expect(matchesEngagementScopeView(sqrOnly, "sqr", ME, MY_SOC)).toBe(true);
    expect(matchesEngagementScopeView(partnerAndSqr, "sqr", ME, MY_SOC)).toBe(false);
    expect(matchesEngagementScopeView(unrelated, "sqr", ME, MY_SOC)).toBe(false);
  });
});

describe("ownEngagementsListRoute — contadores de encargos propios", () => {
  it.each([["manager", "/engagements"], ["partner", "/engagements"], ["accounting_manager", "/administrative-engagements"], ["hr_manager", "/administrative-engagements"], ["secretariat_head", "/administrative-engagements"]])(
    "%s va a %s",
    (roleKey, route) => expect(ownEngagementsListRoute(roleKey)).toBe(route),
  );
});
