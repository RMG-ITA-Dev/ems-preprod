import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildReportData, dateFlags, filterBySociety } from "../reportes/reporte-datos.mjs";
import { writeWorkbook, writeWorkbookContabilidad } from "../reportes/reporte-libro.mjs";

// Fixture mínimo: una OT en BOB (TC 6,96) y una en USD, con horas, gastos, plan de pagos y una fila «no facturar».
const base = {
  legacy_client_id: "30", legacy_department_id: "1", legacy_service_id: "BE2100", legacy_partner_profile_id: "10", legacy_manager_profile_id: "89", ems_end_date: "2027-09-30",
  legacy_risk_code: "2", legacy_ceac_number: "4229", legacy_ceac_approved_date: "2026-05-29", legacy_san_request_id: "1391", legacy_san_approved_date: "2026-05-08", legacy_created_date: "2026-01-01", gestion: "2026",
};
const clientEngagements = [
  { ...base, legacy_cot: "2026.11.001", legacy_currency_raw: "0", legacy_exchange_rate: "6.96", legacy_fee_with_tax: "10000", legacy_fee_usd: "13095.24", legacy_fee_bob: "91100" },
  { ...base, legacy_cot: "2026.22.002", legacy_department_id: "2", legacy_currency_raw: "1", legacy_exchange_rate: "6.96", legacy_fee_with_tax: "5000", legacy_fee_usd: "7000", legacy_fee_bob: "48720" },
];
const planHours = [
  { legacy_cot: "2026.11.001", legacy_budget_hours: "100", legacy_budget_rate: "100" },
  { legacy_cot: "2026.11.001", legacy_budget_hours: "50", legacy_budget_rate: "200" },
  { legacy_cot: "2026.11.001", legacy_budget_hours: "0", legacy_budget_rate: "999" },
  { legacy_cot: "2026.22.002", legacy_budget_hours: "40", legacy_budget_rate: "250" },
];
const expenses = [
  { legacy_expense_budget_id: "1", legacy_cot: "2026.11.001", legacy_currency_raw: "0", legacy_exchange_rate: "6.96", legacy_expense_type_id: "2", legacy_amount_usd: "1000" },
  { legacy_expense_budget_id: "2", legacy_cot: "2026.11.001", legacy_currency_raw: "0", legacy_exchange_rate: "6.96", legacy_expense_type_id: "3", legacy_amount_usd: "0" },
];
const execution = (hours: string, day: string, extra = {}) => ({ legacy_cot: "2026.11.001", legacy_hours: hours, legacy_worked_at: day, approval_evidence_count: "1", approved_evidence_count: "1", legacy_pending_approval: "0", disposition: "migrable_aprobada", ...extra });
const executions = [execution("8", "2026-10-29"), execution("8", "2026-10-30"), execution("8", "2026-11-02"), execution("5", "2026-10-28", { approved_evidence_count: "0", disposition: "no_migrable" })];
const payment = (cot: string, id: string, number: string, percentage: string, date: string, currency: string, extra = {}) => ({ legacy_plan_payment_id: id, legacy_cot: cot, legacy_installment_number: number, legacy_detail: "", legacy_percentage: percentage, legacy_invoice_date: date, legacy_currency_raw: currency, legacy_exchange_rate: "6.96", proposed_disposition: "cuota_facturable", ...extra });
const payments = [
  payment("2026.11.001", "1", "1", "50", "2026-01-15", "0"), payment("2026.11.001", "2", "2", "50", "2026-02-15", "0"),
  payment("2026.11.001", "3", "3", "2", "2026-03-15", "0", { legacy_detail: "Ajuste (no facturar)", proposed_disposition: "nota_plan_confirmada" }),
  payment("2026.22.002", "4", "1", "100", "2025-11-20", "1", { legacy_detail: "Factura (ya fue facturado)", proposed_disposition: "cuota_facturada" }),
];
const source = {
  clientEngagements, planHours, expenses, payments, executions, toleranceCots: [],
  clients: [{ source_ref: "legacy:30", client_legal_name: "Cliente de Prueba S.A." }],
  staff: [{ legacy_profile_ids: "10", first_name: "Ana", last_name: "Socia" }, { legacy_profile_ids: "62", first_name: "Luis", last_name: "Gerente" }],
  services: [{ legacy_service_id: "BE2100", ems_service_name: "Servicio de Prueba" }],
};

describe("reportes Legacy ↔ EMS: datos", () => {
  const { ot, cuotas, observaciones } = buildReportData(source, { overdueReference: "2026-03-01" });
  const bob = ot.find((row) => row.cot === "2026.11.001"); const usd = ot.find((row) => row.cot === "2026.22.002");

  it("resuelve cliente, servicio, práctica, sociedad y responsables (el perfil 89 se absorbe en el 62)", () => {
    expect(bob).toMatchObject({ cliente: "Cliente de Prueba S.A.", servicio: "Servicio de Prueba", practica: "Auditoría", sociedad: "Ruizmier Pelaez", socio: "Ana Socia", gerente: "Luis Gerente", nivelRiesgo: "Moderado" });
    expect(usd).toMatchObject({ practica: "Compliance", sociedad: "Ruizmier Jauregui" });
  });

  it("el total de referencia es honorariosBs en OT BOB y honorariosSus en OT USD", () => {
    expect(bob).toMatchObject({ moneda: "BOB", totalAcordado: 91100, presupuestadoUsd: 10000 });
    expect(usd).toMatchObject({ moneda: "USD", totalAcordado: 7000 });
  });

  it("calcula el estándar, la realización y los gastos en la moneda de la OT", () => {
    expect(bob.estandarUsd).toBe(20000); // 100 × 100 + 50 × 200; la línea sin horas no cuenta
    expect(bob.estandarMoneda).toBe(139200); // por línea: 100 × 696 + 50 × 1392
    expect(bob.realizacion).toBeCloseTo(0.5, 10); // 10.000 ÷ 20.000
    expect(bob.gastos).toBe(6960); // 1.000 USD × 6,96; la fila en cero no cuenta
    expect(usd).toMatchObject({ estandarUsd: 10000, estandarMoneda: 10000, gastos: 0 });
  });

  it("suma solo horas aprobadas con día trabajado hasta el corte", () => {
    expect(bob.horasPresupuestadas).toBe(150);
    expect(bob.horasEjecutadas).toBe(16); // excluye la posterior al 30/10 y la no aprobada
    expect(bob.usoHoras).toBeCloseTo(16 / 150, 10);
    expect(usd.horasEjecutadas).toBe(0);
  });

  it("las cuotas suman exactamente el total acordado y las notas no llevan monto", () => {
    const rows = cuotas.filter((row) => row.cot === "2026.11.001");
    const billable = rows.filter((row) => row.monto !== null);
    expect(billable.map((row) => row.monto)).toEqual([45550, 45550]);
    expect(Math.round(billable.reduce((sum, row) => sum + row.monto, 0) * 100)).toBe(9110000);
    expect(rows.at(-1)).toMatchObject({ tipo: "Nota «no facturar»", monto: null, textoLegacy: "Ajuste (no facturar)" });
    expect(billable[0]).toMatchObject({ tcPlan: 6.96, montoBob: billable[0].monto }); // BOB: el TC se muestra y el monto en USD = monto ÷ TC
    expect(cuotas.find((row) => row.cot === "2026.22.002")).toMatchObject({ tipo: "Cuota facturada (por texto)", facturadaPorTexto: true, tcPlan: 6.96, monto: 7000 });
  });

  it("muestra cada cuota en USD y en BOB con el TC de la OT, y el control del total", () => {
    const bobRow = cuotas.find((row) => row.cot === "2026.11.001" && row.monto !== null)!; const usdRow = cuotas.find((row) => row.cot === "2026.22.002")!;
    expect(bobRow).toMatchObject({ moneda: "BOB", tcPlan: 6.96, montoBob: 45550, montoUsd: Math.round((45550 / 6.96) * 100) / 100 });
    expect(usdRow).toMatchObject({ moneda: "USD", montoUsd: 7000, montoBob: Math.round(7000 * 6.96 * 100) / 100 });
    const otBob = ot.find((row) => row.cot === "2026.11.001")!;
    expect(otBob.totalBob).toBe(otBob.totalAcordado); // OT en BOB: el total acordado es el de la columna BOB
    expect(ot.find((row) => row.cot === "2026.22.002")!.totalUsd).toBe(7000);
  });

  it("calcula la fecha de pago (30 días hábiles) y la bandera «vencida» con la fecha fija recibida", () => {
    const [first, second] = cuotas.filter((row) => row.cot === "2026.11.001" && row.monto !== null);
    expect(first.fechaPago).toBe("2026-02-26"); expect(first.vencida).toBe(true);
    expect(second.fechaPago).toBe("2026-03-27"); expect(second.vencida).toBe(false);
  });

  it("resume las observaciones para Contabilidad", () => {
    expect(observaciones).toMatchObject({ cuotasTotales: 3, notas: { cuotas: 1, ot: 1 }, facturadas: { cuotas: 1, ot: 1 }, vencidas: { cuotas: 2, ot: 2, otTodasVencidas: 1 } });
    expect(observaciones.fechasAtipicas.cuotas).toBe(0);
    expect(observaciones.porGerente.find((row) => row.gerente === "Luis Gerente")).toMatchObject({ ot: 2, vencidas: 2, otTodasVencidas: 1 });
  });
});

describe("reportes Legacy ↔ EMS: banderas de fecha", () => {
  const row = (number: string, date: string) => ({ legacy_installment_number: number, legacy_invoice_date: date });

  it("marca orden roto, anterior a la creación por más de 60 días y misma fecha, con su posible causa", () => {
    const broken = dateFlags([row("1", "2026-07-14"), row("2", "2026-03-10"), row("3", "2027-06-30")], "2026-08-28");
    expect(broken.get("1")).toBeUndefined(); // 45 días antes de la creación: dentro de los 60 días
    expect(broken.get("2")).toMatchObject({ kinds: ["orden", "creacion"], cause: "Posible año equivocado (¿2027?)", reason: expect.stringContaining("anterior a la de la cuota 1 (14/07/2026)") });
    expect(broken.get("3")).toBeUndefined();
    const sameDate = dateFlags([row("1", "2026-09-30"), row("2", "2026-09-30")], "2026-08-28");
    expect(sameDate.get("1")).toMatchObject({ kinds: ["misma"], cause: "Revisar con el gerente" }); // sumarle un año rompería el orden con la cuota 2
    expect(sameDate.get("2")).toMatchObject({ kinds: ["misma"], cause: "Posible año equivocado (¿2027?)" });
    const noFix = dateFlags([row("1", "2026-07-14"), row("2", "2026-03-10"), row("3", "2026-09-30")], "2026-08-28");
    expect(noFix.get("2")).toMatchObject({ cause: "Revisar con el gerente" }); // con un año más quedaría después de la cuota 3
  });

  it("un plan coherente no genera banderas", () => {
    expect(dateFlags([row("1", "2026-02-01"), row("2", "2026-03-01")], "2026-01-15").size).toBe(0);
  });
});

describe("reportes Legacy ↔ EMS: libro xlsx", () => {
  it("escribe las cuatro hojas con filtros, encabezados congelados y fórmulas de diferencia", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reporte-libro-"));
    try {
      const data = buildReportData(source, { overdueReference: "2026-03-01" });
      const path = join(dir, "libro.xlsx");
      await writeWorkbook(data, { generatedAt: "2026-11-16", overdueReference: "2026-03-01", hoursCutoff: "2026-10-30", files: ["a.csv"] }, path);
      const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(path);
      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["Léame", "OT", "Cuotas", "Observaciones"]);
      const otSheet = workbook.getWorksheet("OT")!;
      expect(otSheet.rowCount).toBe(2 + 2); expect(otSheet.autoFilter).toBeTruthy(); expect(otSheet.views[0]).toMatchObject({ state: "frozen", ySplit: 2 });
      const headers = otSheet.getRow(2).values as string[];
      const totalColumn = headers.indexOf("Total acordado original (moneda OT)"); const deltaColumn = headers.indexOf("Δ Total (EMS − Legacy)");
      expect(otSheet.getCell(3, totalColumn).value).toBe(91100);
      expect((otSheet.getCell(3, deltaColumn).value as { formula: string }).formula).toContain("IF(");
      expect(workbook.getWorksheet("Cuotas")!.rowCount).toBe(1 + 4);
      // R403-12: la primera tabla de Observaciones rotula sus cuatro columnas (antes quedaban en blanco).
      const obsSheet = workbook.getWorksheet("Observaciones")!;
      const headerRow = [1, 2, 3, 4].map((column) => obsSheet.getCell(4, column).value);
      expect(headerRow).toEqual(["Observación", "Cuotas", "OT", "Qué se pide"]);
      expect(obsSheet.getCell(5, 1).value).toBe("1. Fechas de factura atípicas");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("reportes Legacy ↔ EMS: versión para Contabilidad", () => {
  const data = buildReportData(source, { overdueReference: "2026-03-01" });

  it("calcula los días de atraso, la antigüedad y los gastos dentro de las cuotas", () => {
    const [first] = data.cuotas.filter((row) => row.cot === "2026.11.001" && row.monto !== null);
    expect(first.diasAtraso).toBe(3); // pago el 26/02 frente al 01/03
    expect(data.cuotas.find((row) => row.tipo === "Nota «no facturar»")!.diasAtraso).toBeNull();
    expect(data.observaciones.antiguedad).toEqual({ masDeUnAnio: 0, de181a365: 0, de91a180: 0, de31a90: 1, hasta30: 1 });
    expect(data.observaciones.conGastos).toEqual({ cuotas: 2, ot: 1, vencidas: 1 });
    expect(data.observaciones.gestionAnterior).toEqual({ cuotas: 0, vencidas: 0, ot: 0 });
  });

  it("escribe Léame, Obs - Conta, Cuotas y OT con columnas de respuesta y sin columnas EMS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reporte-conta-"));
    try {
      const path = join(dir, "conta.xlsx");
      await writeWorkbookContabilidad(data, { generatedAt: "2026-11-17", overdueReference: "2026-03-01", hoursCutoff: "2026-10-30", files: ["a.csv"] }, path);
      const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(path);
      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["Léame", "Obs - Conta", "Cuotas", "OT"]);
      const cuotas = workbook.getWorksheet("Cuotas")!;
      const headers = cuotas.getRow(1).values as string[];
      expect(headers).toContain("¿Cobrada? (Sí / No / Parcial)");
      expect(headers.some((header) => String(header).includes("EMS"))).toBe(false);
      expect(cuotas.autoFilter).toBeTruthy();
      const column = headers.indexOf("¿Cobrada? (Sí / No / Parcial)");
      const rows = [2, 3, 4, 5].map((row) => ({ tipo: cuotas.getCell(row, headers.indexOf("Tipo de fila")).value, validation: cuotas.getCell(row, column).dataValidation }));
      for (const row of rows) {
        if (String(row.tipo).startsWith("Nota")) expect(row.validation?.type).toBeUndefined();
        else expect(row.validation).toMatchObject({ type: "list", formulae: ['"Sí,No,Parcial"'] });
      }
      const obs = workbook.getWorksheet("Obs - Conta")!;
      const texts: string[] = []; obs.eachRow((row) => row.eachCell((cell) => texts.push(String(cell.value))));
      expect(texts).toContain("Resolución de Contabilidad");
      expect(texts.some((text) => text.startsWith("4. Gastos presupuestados dentro de las cuotas"))).toBe(true);
      const ot = workbook.getWorksheet("OT")!;
      expect((ot.getRow(2).values as string[]).some((header) => String(header).includes("Horas"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("reportes Legacy ↔ EMS: división por sociedad", () => {
  const data = buildReportData(source, { overdueReference: "2026-03-01" });

  it("separa las OT por sociedad con sus cuotas y recalcula las observaciones de cada una", () => {
    const pelaez = filterBySociety(data, "Ruizmier Pelaez"); const jauregui = filterBySociety(data, "Ruizmier Jauregui");
    expect(pelaez.ot.map((row) => row.cot)).toEqual(["2026.11.001"]);
    expect(jauregui.ot.map((row) => row.cot)).toEqual(["2026.22.002"]);
    expect(pelaez.cuotas).toHaveLength(3); // 2 cuotas y 1 nota «no facturar»
    expect(pelaez.observaciones).toMatchObject({ cuotasTotales: 2, notas: { cuotas: 1, ot: 1 }, facturadas: { cuotas: 0, ot: 0 }, conGastos: { cuotas: 2, ot: 1, vencidas: 1 } });
    expect(jauregui.observaciones).toMatchObject({ cuotasTotales: 1, notas: { cuotas: 0, ot: 0 }, facturadas: { cuotas: 1, ot: 1 }, conGastos: { cuotas: 0, ot: 0, vencidas: 0 } });
    expect(pelaez.cuotas.length + jauregui.cuotas.length).toBe(data.cuotas.length); // ninguna cuota se pierde ni se repite
    expect(pelaez.ot.length + jauregui.ot.length).toBe(data.ot.length);
  });

  it("el libro de una sociedad la nombra y cuenta solo sus filas", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reporte-sociedad-"));
    try {
      const subset = filterBySociety(data, "Ruizmier Jauregui");
      const path = join(dir, "jauregui.xlsx");
      await writeWorkbookContabilidad(subset, { generatedAt: "2026-11-17", overdueReference: "2026-03-01", hoursCutoff: "2026-10-30", sociedad: "Ruizmier Jauregui", files: ["a.csv"] }, path);
      const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(path);
      const text = (sheet: string, row: number) => String(workbook.getWorksheet(sheet)!.getCell(row, 1).value);
      expect(text("Léame", 1)).toContain("Ruizmier Jauregui");
      expect(text("Léame", 2)).toContain("1 OT de cliente de Ruizmier Jauregui");
      expect(text("Obs - Conta", 1)).toContain("Ruizmier Jauregui");
      expect(workbook.getWorksheet("OT")!.rowCount).toBe(2 + 1);
      expect(workbook.getWorksheet("Cuotas")!.rowCount).toBe(1 + 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
