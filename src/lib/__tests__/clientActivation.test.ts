// 1028-211: texto de trazabilidad de la activación en la ficha del cliente.
import { describe, it, expect } from "vitest";
import {
  canResubmitClient,
  clientActivationInfo,
  clientCreationInfo,
  clientRejectionInfo,
  clientStatus,
} from "@/lib/clientActivation";

const ana = { first_name: "Ana", last_name: "Pérez" };

describe("clientActivationInfo", () => {
  it("activo: quién y cuándo lo activó", () => {
    expect(
      clientActivationInfo({ is_active: true, activated_at: "2026-11-06T15:00:00Z", activated_by: ana }),
    ).toEqual({ key: "client.activatedBy", params: { name: "Ana Pérez", date: "06/11/2026" } });
  });

  it("activo por el sistema (sin nombre): solo la fecha", () => {
    expect(clientActivationInfo({ is_active: true, activated_at: "2026-11-06T15:00:00Z", activated_by: null })).toEqual({
      key: "client.activatedOn",
      params: { date: "06/11/2026" },
    });
  });

  it("inactivo: la última desactivación, aunque haya una activación anterior", () => {
    expect(
      clientActivationInfo({
        is_active: false,
        activated_at: "2026-11-01T15:00:00Z",
        activated_by: ana,
        deactivated_at: "2026-11-06T15:00:00Z",
        deactivated_by: { first_name: "Luis", last_name: "Rojas" },
      }),
    ).toEqual({ key: "client.deactivatedBy", params: { name: "Luis Rojas", date: "06/11/2026" } });
  });

  it("sin datos registrados (pendiente, o anterior a 1028-211): nada", () => {
    expect(clientActivationInfo({ is_active: false })).toBeNull();
    expect(clientActivationInfo({ is_active: true, activated_at: null })).toBeNull();
  });
});

// Eliminar clientes: línea "Creado por" de la ficha.
describe("clientCreationInfo", () => {
  it("con nombre: quién y cuándo lo creó", () => {
    expect(clientCreationInfo({ created_at: "2026-11-06T15:00:00Z", created_by: ana })).toEqual({
      key: "client.createdBy",
      params: { name: "Ana Pérez", date: "06/11/2026" },
    });
  });

  it("sin nombre (ETL o staff que no se ve): solo la fecha", () => {
    expect(clientCreationInfo({ created_at: "2026-11-06T15:00:00Z", created_by: null })).toEqual({
      key: "client.createdOn",
      params: { date: "06/11/2026" },
    });
  });

  it("sin fecha: no se muestra", () => {
    expect(clientCreationInfo({ created_at: null, created_by: ana })).toBeNull();
    expect(clientCreationInfo({})).toBeNull();
  });
});

// Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §3.1).
describe("clientStatus", () => {
  it("los cuatro estados", () => {
    expect(clientStatus({ is_active: true })).toBe("active");
    expect(clientStatus({ is_active: false })).toBe("pending");
    expect(clientStatus({ is_active: false, deactivated_at: "2026-11-30T12:00:00Z" })).toBe("inactive");
    expect(clientStatus({ is_active: false, rejected_at: "2026-12-02T15:00:00Z" })).toBe("rejected");
  });

  it("activo manda sobre un rechazo viejo; is_active NULL nunca es Rechazado", () => {
    expect(clientStatus({ is_active: true, rejected_at: "2026-12-02T15:00:00Z" })).toBe("active");
    expect(clientStatus({ is_active: null, rejected_at: "2026-12-02T15:00:00Z" })).toBe("pending");
  });
});

describe("clientRejectionInfo", () => {
  const rejected = { is_active: false, rejected_at: "2026-12-02T15:00:00Z", rejection_reason: "Falta el NIT" };

  it("motivo, quién y cuándo", () => {
    expect(clientRejectionInfo({ ...rejected, rejected_by: { first_name: "Cora", last_name: "Banzas" } })).toEqual({
      key: "client.reject.rejectedBy",
      params: { name: "Cora Banzas", date: "02/12/2026" },
      reason: "Falta el NIT",
    });
  });

  it("sin autor (se borró su ficha): solo la fecha", () => {
    expect(clientRejectionInfo({ ...rejected, rejected_by: null })).toEqual({
      key: "client.reject.rejectedOn",
      params: { date: "02/12/2026" },
      reason: "Falta el NIT",
    });
  });

  it("no Rechazado: null", () => {
    expect(clientRejectionInfo({ is_active: false })).toBeNull();
    expect(clientRejectionInfo({ ...rejected, is_active: true })).toBeNull();
  });
});

describe("canResubmitClient", () => {
  const mine = { is_active: false, rejected_at: "2026-12-02T15:00:00Z", created_by_staff_id: "me" };

  it("el creador de su cliente Rechazado, sin client.update", () => {
    expect(canResubmitClient(mine, false, "me")).toBe(true);
  });

  it("no con client.update (admin edita sin reenviar), ni otro usuario, ni sin staff", () => {
    expect(canResubmitClient(mine, true, "me")).toBe(false);
    expect(canResubmitClient(mine, false, "otro")).toBe(false);
    expect(canResubmitClient(mine, false, null)).toBe(false);
    expect(canResubmitClient({ ...mine, created_by_staff_id: null }, false, undefined)).toBe(false);
  });

  it("no si no está Rechazado", () => {
    expect(canResubmitClient({ ...mine, rejected_at: null }, false, "me")).toBe(false);
    expect(canResubmitClient({ ...mine, is_active: null }, false, "me")).toBe(false);
  });
});
