import { describe, expect, it } from "vitest";
import {
  ROLES_EXENTOS_HORAS_PROPIAS,
  capacidadSemanalAplicable,
  esRolExentoHorasPropias,
  estadoSemanasVacio,
  excluirExentosDeHorasPropias,
} from "../horasPropias";

describe("horasPropias — roles que no registran horas propias (senior_partner, D-01/D-13)", () => {
  it("la lista contiene exactamente senior_partner", () => {
    expect([...ROLES_EXENTOS_HORAS_PROPIAS]).toEqual(["senior_partner"]);
  });

  it("esRolExentoHorasPropias: senior_partner sí; partner, admin, vacío y nulos no (INV-02, D-16)", () => {
    expect(esRolExentoHorasPropias("senior_partner")).toBe(true);
    expect(esRolExentoHorasPropias("partner")).toBe(false);
    expect(esRolExentoHorasPropias("admin")).toBe(false);
    expect(esRolExentoHorasPropias("")).toBe(false);
    expect(esRolExentoHorasPropias(null)).toBe(false);
    expect(esRolExentoHorasPropias(undefined)).toBe(false);
  });

  describe("excluirExentosDeHorasPropias", () => {
    const A = { staff_id: "A", auth_user_id: "ua", weekly_capacity_hours: 40 };
    const B = { staff_id: "B", auth_user_id: "ub", weekly_capacity_hours: 40 };
    const C = { staff_id: "C", auth_user_id: "uc", weekly_capacity_hours: 40 };
    const roles = { ua: "manager", ub: "senior", uc: "senior_partner" };

    it("saca al senior_partner y conserva el orden del resto", () => {
      expect(excluirExentosDeHorasPropias([A, B, C], roles).map((s) => s.staff_id)).toEqual(["A", "B"]);
    });

    it("el senior_partner no cuenta como capacidad con cero horas: con 40/40 y horas 32/40 la capacidad es 80 y las horas 72 (90 %)", () => {
      const horas: Record<string, number> = { A: 32, B: 40, C: 0 };
      const aplicables = excluirExentosDeHorasPropias([A, B, C], roles);
      const capacidad = aplicables.reduce((t, s) => t + s.weekly_capacity_hours, 0);
      const registradas = aplicables.reduce((t, s) => t + horas[s.staff_id], 0);
      expect(capacidad).toBe(80);
      expect(registradas).toBe(72);
      expect((registradas / capacidad) * 100).toBe(90);
      // Sin la exclusión, la misma persona bajaba el porcentaje a 60 %.
      const sinExcluir = [A, B, C];
      expect((72 / sinExcluir.reduce((t, s) => t + s.weekly_capacity_hours, 0)) * 100).toBe(60);
    });

    it("conserva a quien no tiene cuenta o cuyo rol no se conoce (solo excluye con un role_key exento confirmado)", () => {
      const sinCuenta = { staff_id: "D", auth_user_id: null };
      const sinSuRol = { staff_id: "E", auth_user_id: "ue" };
      expect(excluirExentosDeHorasPropias([sinCuenta, sinSuRol, C], roles).map((s) => s.staff_id)).toEqual(["D", "E"]);
    });

    it("no modifica la lista recibida", () => {
      const lista = [A, B, C];
      excluirExentosDeHorasPropias(lista, roles);
      expect(lista).toHaveLength(3);
    });
  });

  it("capacidadSemanalAplicable: null para senior_partner, la capacidad para los demás", () => {
    expect(capacidadSemanalAplicable("senior_partner", 40)).toBeNull();
    expect(capacidadSemanalAplicable("manager", 40)).toBe(40);
    expect(capacidadSemanalAplicable("partner", 32)).toBe(32);
    expect(capacidadSemanalAplicable(null, 40)).toBe(40);
  });

  it("estadoSemanasVacio: sin semanas y con los seis contadores en cero", () => {
    expect(estadoSemanasVacio()).toEqual({
      weeks: [],
      summary: { approved: 0, pending: 0, draft: 0, rejected: 0, missing: 0, overdue: 0 },
    });
  });
});
