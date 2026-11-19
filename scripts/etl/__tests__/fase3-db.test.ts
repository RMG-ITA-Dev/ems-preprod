import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createFase3DbAdapter } from "../fase3-db.mjs";

describe("ETL fase 3: adaptador SQL", () => {
  it.each([
    { function: 1, workOrderRequired: true, internal: false, approvalRequired: true, sourceKey: "2027.10.1", legacyApprovalSource: "legacy:Source:2027.10.1" },
    { function: 0, workOrderRequired: false, internal: true, approvalRequired: true, sourceKey: "2027.10.2", legacyApprovalSource: "legacy:Source:2027.10.1" },
    { function: 0, workOrderRequired: false, internal: true, approvalRequired: true, sourceKey: "2027.10.1", legacyApprovalSource: "inventada" },
  ])("rechaza aprobación legacy fuera del alcance administrativo/COT antes de conectar", async (engagement) => {
    const db = createFase3DbAdapter({ env: {} });
    await expect(db.createEngagements({ technicalAdminId: "actor", engagements: [engagement] })).rejects.toThrow(/aprobación legacy solo para administrativos/);
  });
  // 18/11/2026: las administrativas pueden ser función 0 (Administrativa), 2 (Capacitación/Training) o 3 (Calidad); la 4 no existe.
  // Con un psql falso inyectado: nunca se abre una conexión real. El guard deja pasar la función y el intento llega a «ejecutar SQL» (el psql falso falla al instante).
  it.each([0, 2, 3])("la aprobación legacy admite la función %i: el guard previo no la rechaza y se llega a ejecutar el SQL", async (fn) => {
    let psqlCalls = 0;
    const execFileImpl = (_bin: string, _args: string[], _options: object, done: (error: Error | null, stdout?: string, stderr?: string) => void) => {
      psqlCalls += 1; setImmediate(() => done(Object.assign(new Error("psql falso"), { code: "ENOENT" }), "", ""));
      return { stdin: { end: () => undefined } };
    };
    const db = createFase3DbAdapter({ env: {}, execFileImpl } as never);
    const message = await db.createEngagements({ technicalAdminId: "actor", engagements: [{ function: fn, workOrderRequired: false, internal: true, approvalRequired: true, sourceKey: "2027.10.1", legacyApprovalSource: "legacy:Source:2027.10.1" }] }).then(() => "", (error: Error) => error.message);
    expect(message).not.toMatch(/aprobación legacy solo para administrativos/);
    expect(psqlCalls).toBe(1);
  });
  it("la aprobación legacy sigue rechazando la función 4", async () => {
    const db = createFase3DbAdapter({ env: {} });
    await expect(db.createEngagements({ technicalAdminId: "actor", engagements: [{ function: 4, workOrderRequired: false, internal: true, approvalRequired: true, sourceKey: "2027.10.1", legacyApprovalSource: "legacy:Source:2027.10.1" }] })).rejects.toThrow(/aprobación legacy solo para administrativos/);
  });
  it("no puede ejecutar una unidad sin actor técnico", async () => {
    const db = createFase3DbAdapter({ env: {} }); await expect(db.executeBlock({ block: "matrices", payload: {}, technicalAdminId: "" })).rejects.toThrow(/actor técnico/);
  });
  it("no permite sincronizar una matriz sin los dos identificadores", async () => {
    const db = createFase3DbAdapter({ env: {} });
    await expect(db.syncWorksheetToWorkOrder({ technicalAdminId: "actor", worksheetId: "", woId: "ot" })).rejects.toThrow(/sincronización F3 inválida/);
    await expect(db.findWorkOrderSync({ worksheetId: "matriz", woId: "" })).rejects.toThrow(/relectura de sincronización F3 inválida/);
  });
  it("no puede insertar o releer un lote de gastos vacío", async () => {
    const db = createFase3DbAdapter({ env: {} });
    await expect(db.createExpenses({ technicalAdminId: "actor", expenses: [] })).rejects.toThrow(/gastos F3 inválidos/);
    await expect(db.findExpenseMatches({ expenses: [] })).rejects.toThrow(/relectura de gastos F3 inválida/);
  });
  it("exige identificadores reservados antes de mutar o releer pagos", async () => {
    const db = createFase3DbAdapter({ env: {} });
    await expect(db.createPayments({ technicalAdminId: "actor", payment: { woId: "wo", installments: [] } })).rejects.toThrow(/pagos F3 inválidos/);
    await expect(db.findPaymentMatches({ payment: { woId: "wo", planId: "plan", installments: [] } })).rejects.toThrow(/relectura de pagos F3 inválida/);
  });
  // Hallazgo de E1 (31/10): el CTE `updated` no es visible para el resto de la misma sentencia, así que `remaining`
  // contaba las filas recién contenidas y la primera llamada fallaba con «no conciliable».
  it("la contención de correos descuenta de `remaining` las filas que ella misma contiene", () => {
    const source = readFileSync(new URL("../fase3-db.mjs", import.meta.url), "utf8");
    const sql = source.slice(source.indexOf("async containOwnEmails"), source.indexOf("async engagementCatalog"));
    expect(sql).toContain("UPDATE public.notification_emails");
    expect(sql).toContain("'remaining',(SELECT count(*) FROM public.notification_emails n WHERE n.entity_id IN (SELECT entity_id FROM ids) AND n.status <> 'failed' AND n.email_id NOT IN (SELECT email_id FROM updated))");
    expect(sql).toContain("last_error='ETL_F3_NO_DELIVERY'");
  });
  // P-02 (fase3/plan_v2 §3): un plan BOB toma el DEFAULT efectivo del esquema; no hay migración que relaje NOT NULL.
  it("el plan BOB toma el DEFAULT del TC y sus cuotas heredan ese TC, sin escribir NULL", () => {
    const source = readFileSync(new URL("../fase3-db.mjs", import.meta.url), "utf8");
    const planInserts = source.match(/INSERT INTO public\.wo_payment_plan[^\n]*/g) ?? [];
    expect(planInserts).toHaveLength(2);
    for (const sql of planInserts) {
      expect(sql).toContain("public.latest_exchange_rate()");
      expect(sql).toContain("COALESCE(NULLIF(");
      expect(sql).toMatch(/'fijo'\)/);
      expect(sql).toContain("RETURNING plan_id,exchange_rate");
    }
    const installmentInserts = source.match(/INSERT INTO public\.wo_payment_installments[\s\S]*?RETURNING installment_id/g) ?? [];
    expect(installmentInserts).toHaveLength(2);
    for (const sql of installmentInserts) expect(sql).toMatch(/COALESCE\(NULLIF\([a-z]+->>'invoiceExchangeRate',''\)::numeric,(plan|p2)\.exchange_rate\)/);
    expect(source).not.toMatch(/ALTER COLUMN exchange_rate/);
  });
});
