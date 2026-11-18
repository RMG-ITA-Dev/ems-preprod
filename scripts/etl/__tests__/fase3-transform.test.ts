import { describe, expect, it } from "vitest";
import { addBusinessDays, adjustedFee, aliasProfile, budgetInOtCurrency, buildAdministrativeEngagementPayloads, buildClientEngagementPayloads, consolidateExecutions, consolidateResolvedHours, decimalUnits, executionContributions, expensePayload, feeWithTax, paymentArtifacts, seasonForIndustry } from "../fase3-transform.mjs";

describe("ETL fase 3: transformaciones", () => {
  it("mantiene 30/70 como residuo y consolida sin período/forecast", () => {
    const rows = [{ legacy_execution_id: "1", legacy_cot: "C", legacy_profile_id: "S", legacy_sqr_profile_id: "", legacy_department_id: "1", legacy_category_id: "3", legacy_specialty_id: "2", legacy_hours: "1.01", legacy_worked_at: "2026-01-01" }];
    const result = executionContributions(rows[0]); expect(result.map((item) => item.hours)).toEqual(["0.3", "0.71"]);
    const consolidated = consolidateExecutions(rows); expect(consolidated).toEqual(expect.arrayContaining([expect.objectContaining({ hours: "0.3", period_id: null, is_forecast: false }), expect.objectContaining({ hours: "0.71", period_id: null, is_forecast: false })]));
  });
  it("parte técnicamente una celda que excede 99,99 sin perder la trazabilidad de la PK", () => {
    const base = { legacy_cot: "C", legacy_profile_id: "S", legacy_sqr_profile_id: "", legacy_department_id: "1", legacy_category_id: "9", legacy_specialty_id: "2", legacy_worked_at: "2026-01-01" };
    const result = consolidateExecutions([{ ...base, legacy_execution_id: "1", legacy_hours: "80" }, { ...base, legacy_execution_id: "2", legacy_hours: "30" }]);
    expect(result).toHaveLength(2);
    expect(result.map((row) => row.hours)).toEqual(["99.99", "10.01"]);
    expect(result.map((row) => row.source_allocations)).toEqual([
      [{ legacy_execution_id: "1", hours: "80" }, { legacy_execution_id: "2", hours: "19.99" }],
      [{ legacy_execution_id: "2", hours: "10.01" }],
    ]);
    expect(result.every((row) => decimalUnits(row.hours) <= 9999n && row.period_id === null && row.is_forecast === false)).toBe(true);
  });
  it("prioriza SQR, bloquea colisión especialista y aplica especialidad histórica", () => {
    const base = { legacy_execution_id: "1", legacy_cot: "C", legacy_profile_id: "S", legacy_sqr_profile_id: "S", legacy_department_id: "3", legacy_category_id: "1", legacy_specialty_id: "2", legacy_hours: "2", legacy_worked_at: "2026-01-01" };
    expect(executionContributions(base)[0].activity_code).toBe("TAX-A1");
    expect(() => executionContributions({ ...base, legacy_department_id: "1", legacy_specialty_id: "1" })).toThrow(/colisión/);
  });
  it("calcula temporadas, honorario y calendario sin flotantes acumulados", () => {
    expect(seasonForIndustry(10)).toBe("High"); expect(seasonForIndustry(12)).toBe("High"); expect(seasonForIndustry(37)).toBe("High"); expect(seasonForIndustry(11)).toBe("High"); expect(decimalUnits("2.0000")).toBe(200n); expect(adjustedFee("10", "12.34")).toBe("2.34"); expect(feeWithTax("84")).toBe("100"); expect(feeWithTax("100")).toBe("119.05"); expect(feeWithTax("2940")).toBe("3500"); expect(feeWithTax("170352.96")).toBe("202801.15"); expect(feeWithTax("28352")).toBe("33752.39"); expect(feeWithTax("10")).toBe("11.91");
    // Lunes a viernes, sin feriados: el 25/12 (feriado) cuenta como día laborable y el fin de semana se salta.
    expect(addBusinessDays("2026-12-24", 1)).toBe("2026-12-25"); expect(addBusinessDays("2026-12-25", 1)).toBe("2026-12-28");
  });
  it("convierte gastos BOB con su TC legacy y conserva USD", () => {
    expect(expensePayload({ legacy_expense_budget_id: "g-bob", legacy_currency_raw: "0", legacy_exchange_rate: "6.96", legacy_amount_usd: "100", legacy_expense_type_id: "2" })).toMatchObject({ currency: "BOB", amount: "696", expense_type: "Viaje" });
    expect(expensePayload({ legacy_expense_budget_id: "g-usd", legacy_currency_raw: " 1 ", legacy_exchange_rate: "", legacy_amount_usd: "100.25", legacy_expense_type_id: "4" })).toMatchObject({ currency: "USD", amount: "100.25", expense_type: "Reproducción" });
  });
  it("sólo ajusta el último porcentaje y nunca absorbe una nota", () => {
    const rows = [{ legacy_cot: "2026.11.001", legacy_installment_number: "1", legacy_percentage: "50", legacy_invoice_date: "2026-01-01", legacy_currency_raw: "0" }, { legacy_cot: "2026.11.001", legacy_installment_number: "2", legacy_percentage: "50", legacy_invoice_date: "2026-02-01", legacy_currency_raw: "0" }];
    const result = paymentArtifacts(rows, "100"); expect(result.installments.map((row) => row.amount)).toEqual(["50", "50"]); expect(result.notes).toHaveLength(0);
  });
  it("aplica F3-Q08 a toda OT, conserva seis decimales y cuadra el último importe", () => {
    const rows = Array.from({ length: 13 }, (_, index) => ({ legacy_cot: "2026.22.007", legacy_installment_number: String(index + 1), legacy_percentage: index === 12 ? "4.000000" : "8.333000", legacy_invoice_date: "2026-01-01", legacy_currency_raw: "0", proposed_disposition: index === 12 ? "nota_plan_confirmada" : "cuota_facturable" }));
    const result = paymentArtifacts(rows, "5783.91");
    expect(result.installments).toHaveLength(12);
    expect(result.installments.at(-1)).toMatchObject({ percentage: "8.337", amount: "482.24" });
    expect(result.installments.reduce((sum, row) => sum + Number(row.amount), 0)).toBeCloseTo(5783.91, 2);
  });
  it("preserva snapshots BOB/USD y usa exactamente treinta días laborables (lunes a viernes, sin feriados)", () => {
    const bob = paymentArtifacts([{ legacy_cot: "C", legacy_installment_number: "1", legacy_percentage: "100.000000", legacy_invoice_date: "2026-12-24", legacy_currency_raw: "0" }], "100");
    const usd = paymentArtifacts([{ legacy_cot: "U", legacy_installment_number: "1", legacy_percentage: "100.000000", legacy_invoice_date: "2026-01-01", legacy_currency_raw: "1" }], "100");
    expect(bob.installments[0]).toMatchObject({ percentage: "100", exchange_rate_mode: null, payment_days: 30, payment_due_date: "2027-02-04" });
    expect(usd.installments[0]).toMatchObject({ exchange_rate_mode: "fijo", amount: "100" });
  });
  const engagementMaps = {
    clients: { "legacy:9": { id: "client", name: "Cliente Legal" }, "NEW-RP": { id: "internal-rp", name: "Ruizmier Pelaez S.R.L." }, "NEW-RJ": { id: "internal-rj", name: "Ruizmier Jauregui S.R.L." } },
    services: { "17": { id: "service", name: "Auditoría" } }, staff: { "legacy:1": "partner", "legacy:2": "manager", "legacy:62": "mary", "legacy:68": "partner-rj", "legacy:94": "hr" },
    societies: { Pelaez: "rp", Jauregui: "rj" }, internalClientId: "internal-rp", internalClients: { Pelaez: "internal-rp", Jauregui: "internal-rj" },
    officeByStaffId: { partner: 2, "partner-rj": 1 }, societyKeyByStaffId: { partner: "Pelaez", "partner-rj": "Jauregui" },
  };
  const clientRow = { legacy_cot: "2026.21.098", gestion: "2026", legacy_department_id: "1", legacy_client_id: "9", legacy_service_id: "17", legacy_partner_profile_id: "1", legacy_manager_profile_id: "2", legacy_sqr_profile_id: "", legacy_manager_in_charge_profile_id: "", legacy_it_specialist_profile_id: "", legacy_tax_specialist_profile_id: "", legacy_city_id: "1", ems_start_date: "2026-03-29", ems_end_date: "2026-11-30" };
  const endDates = { allowed: ["2026-11-30", "2027-09-30"], byYear: null, counts: { "2026-11-30": 1, "2027-09-30": 1 } };
  it("construye encargos cliente: nombre {cliente} - {servicio} - {COT}, fin desde el CSV validado por el manifiesto, años fiscales 2024 a 2027", () => {
    const [client] = buildClientEngagementPayloads([clientRow], engagementMaps, { endDates });
    expect(client).toMatchObject({ name: "Cliente Legal - Auditoría - 2026.21.098", startDate: "2026-03-29", endDate: "2026-11-30", closingDate: "2026-09-30", fiscalYear: 2026, societyId: "rp", practice: 1, function: 1 });
    const [old] = buildClientEngagementPayloads([{ ...clientRow, legacy_cot: "2024.22.007", gestion: "2024", ems_end_date: "2027-09-30" }], engagementMaps, { endDates });
    expect(old).toMatchObject({ name: "Cliente Legal - Auditoría - 2024.22.007", endDate: "2027-09-30", closingDate: "2024-09-30", fiscalYear: 2024 });
    // Un fin que el manifiesto no permite, o ausente sin fin por gestión, bloquea.
    expect(() => buildClientEngagementPayloads([{ ...clientRow, ems_end_date: "2026-11-15" }], engagementMaps, { endDates })).toThrow(/no permitido/);
    expect(() => buildClientEngagementPayloads([{ ...clientRow, ems_end_date: "" }], engagementMaps, { endDates })).toThrow(/no resuelto/);
    expect(() => buildClientEngagementPayloads([clientRow], engagementMaps)).toThrow(/exige endDates/);
    // Regresión del 23/10: sin ems_end_date el manifiesto da el fin por gestión.
    const legacyDates = { allowed: ["2026-11-15", "2027-09-30"], byYear: { "2026": "2026-11-15", "2027": "2027-09-30" }, counts: null };
    expect(buildClientEngagementPayloads([{ ...clientRow, ems_end_date: "" }], engagementMaps, { endDates: legacyDates })[0].endDate).toBe("2026-11-15");
  });
  it("el perfil legacy 89 se absorbe en el 62 en cualquier responsable", () => {
    expect(aliasProfile(89)).toBe("62"); expect(aliasProfile("62")).toBe("62"); expect(aliasProfile(" 94 ")).toBe("94");
    const [client] = buildClientEngagementPayloads([{ ...clientRow, legacy_manager_profile_id: "89" }], engagementMaps, { endDates });
    expect(client.managerId).toBe("mary");
  });
  it("administrativas: socio y gerente (el aprobador), sociedad y cliente interno según el socio", () => {
    const row = { legacy_cot: "2027.10.101", legacy_engagement_name: "  Administrativo  ", legacy_partner_profile_id: "1", legacy_approver_profile_id: "94", legacy_created_date: "2026-10-01", ems_practice_code: "0", ems_function_code: "0" };
    const [admin] = buildAdministrativeEngagementPayloads([row], engagementMaps);
    expect(admin).toMatchObject({ name: "Administrativo", clientId: "internal-rp", partnerId: "partner", managerId: "hr", sqrId: null, encargadoId: null, itSpecialistId: null, taxSpecialistId: null, office: 2, practice: 0, function: 0, societyId: "rp", endDate: "2027-09-30" });
    const [jauregui] = buildAdministrativeEngagementPayloads([{ ...row, legacy_partner_profile_id: "68", legacy_approver_profile_id: "89" }], engagementMaps);
    expect(jauregui).toMatchObject({ clientId: "internal-rj", societyId: "rj", partnerId: "partner-rj", managerId: "mary", office: 1 });
    // 18/11/2026: práctica y función salen del CSV (Training = función 2; Legal = práctica 6), ya no son 0/0 fijos.
    const [training] = buildAdministrativeEngagementPayloads([{ ...row, ems_practice_code: "3", ems_function_code: "2" }], engagementMaps);
    expect(training).toMatchObject({ practice: 3, function: 2, internal: true, workOrderRequired: false, activityRequired: false });
    expect(buildAdministrativeEngagementPayloads([{ ...row, ems_practice_code: "6" }], engagementMaps)[0]).toMatchObject({ practice: 6, function: 0 });
    expect(() => buildAdministrativeEngagementPayloads([{ ...row, legacy_approver_profile_id: "999" }], engagementMaps)).toThrow(/aprobador administrativo/);
    expect(() => buildAdministrativeEngagementPayloads([row], { ...engagementMaps, societyKeyByStaffId: {} })).toThrow(/sociedad del socio/);
    const [approved] = buildAdministrativeEngagementPayloads([row], engagementMaps, { approvalOrigin: "TimeControlDB_20261106_1600" });
    expect(approved).toMatchObject({ legacyApprovalSource: "legacy:TimeControlDB_20261106_1600:2027.10.101", status: "active", workOrderRequired: false, approvalRequired: true });
    expect(Object.keys(approved).filter(k => /decided|signed|approvedAt/i.test(k))).toEqual([]);
  });
  it("D26: el honorario de una OT en BOB es presupuestoHoras × TC de la OT (hacia arriba al centavo); en USD no cambia", () => {
    const bob = (fee: string, rate: string) => budgetInOtCurrency({ legacy_cot: "x", legacy_fee_with_tax: fee, legacy_currency_raw: "0", legacy_exchange_rate: rate });
    expect(bob("24476", "6.96")).toBe("170352.96"); expect(bob("112452", "12.26")).toBe("1378661.52");
    expect(bob("0.13", "6.96")).toBe("0.91");
    expect(budgetInOtCurrency({ legacy_cot: "x", legacy_fee_with_tax: "2940", legacy_currency_raw: "1", legacy_exchange_rate: "6.96" })).toBe("2940");
    expect(() => bob("100", "0")).toThrow(/TC BOB/);
    expect(() => budgetInOtCurrency({ legacy_cot: "x", legacy_fee_with_tax: "1", legacy_currency_raw: "7", legacy_exchange_rate: "1" })).toThrow(/moneda legacy/);
  });
  it("D18: solo los COT con tolerancia aprobada pueden sumar 100,03 % (la última cuota absorbe el exceso); D19: marca las cuotas facturadas", () => {
    const rows = (cot: string, total: number) => Array.from({ length: 7 }, (_, index) => ({ legacy_cot: cot, legacy_installment_number: String(index + 1), legacy_percentage: index < 6 ? "14.290000" : `${(total - 85.74).toFixed(6)}`, legacy_invoice_date: "2024-06-15", legacy_currency_raw: "1", proposed_disposition: index === 0 ? "cuota_facturada" : "cuota_facturable" }));
    const result = paymentArtifacts(rows("2024.22.002", 100.03), "16890.80", { toleranceCots: ["2024.22.002"] });
    expect(result.installments).toHaveLength(7); expect(result.installments[0].invoiced).toBe(true); expect(result.installments[1].invoiced).toBe(false);
    expect(result.installments.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0)).toBe(1689080);
    expect(() => paymentArtifacts(rows("2024.22.002", 100.03), "16890.80")).toThrow(/no conciliable/);
    expect(() => paymentArtifacts(rows("2024.22.009", 100.03), "16890.80", { toleranceCots: ["2024.22.002"] })).toThrow(/no conciliable/);
    expect(() => paymentArtifacts(rows("2024.22.002", 100.04), "16890.80", { toleranceCots: ["2024.22.002"] })).toThrow(/no conciliable/);
  });
  it("reconsolida perfiles legacy equivalentes en la clave única EMS", () => {
    const common = { engagementId: "e", activityId: "a", dateWorked: "2026-06-01", isForecast: false, periodId: null };
    const result = consolidateResolvedHours([{ ...common, sourceKey: "1", staffId: "s", hours: "80", sourceAllocations: [{ legacy_execution_id: "1", hours: "80" }] }, { ...common, sourceKey: "2", staffId: "s", hours: "30", sourceAllocations: [{ legacy_execution_id: "2", hours: "30" }] }]);
    expect(result.map((row) => row.hours)).toEqual(["99.99", "10.01"]);
    expect(result.every((row) => row.sourceKey.startsWith("resolved:s|e|a|2026-06-01|false:"))).toBe(true);
  });
});

describe("ETL fase 3: redondeo de gastos BOB", () => {
  const bob = (amount: string) => expensePayload({ legacy_expense_budget_id: "g-bob", legacy_currency_raw: "0", legacy_exchange_rate: "6.96", legacy_amount_usd: amount, legacy_expense_type_id: "2" });
  it("redondea HACIA ARRIBA a centavos (D29), igual que la conciliación (BOB_ROUNDING), sin truncar ni perder centavos", () => {
    expect(bob("10.10")).toMatchObject({ amount: "70.3" }); // 70,296 → 70,30
    expect(bob("10.01")).toMatchObject({ amount: "69.67" }); // 69,6696 → 69,67
    expect(bob("10.02")).toMatchObject({ amount: "69.74" }); // 69,7392 → 69,74 (half-up también daba 69,74)
    expect(bob("10.11")).toMatchObject({ amount: "70.37" }); // 70,3656 → 70,37
    expect(bob("0.13")).toMatchObject({ amount: "0.91" }); // 0,9048 → 0,91: hacia arriba (half-up daba 0,90)
    expect(bob("100")).toMatchObject({ amount: "696" });
  });
});
