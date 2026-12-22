import { describe, expect, it } from "vitest";
import i18next from "i18next";
import es from "@/locales/es.json";
import {
  REPORT_COLUMNS,
  OFFICIAL_COLUMNS,
  EXTRA_COLUMNS,
  WORK_ORDER_COLUMN_COUNT,
  appliedExchangeRate,
  buildCollectionsReportLabels,
  buildCollectionsReportRows,
  isoToDate,
  workOrderGroups,
  type CollectionsReportRow,
  type ReportColumn,
} from "../collectionsReport";

/** Un `t` mínimo sobre es.json real: si falta una clave, devuelve la clave y el test lo nota. */
function tEs(key: string, options?: Record<string, unknown>): string {
  const value = key.split(".").reduce<unknown>(
    (node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined),
    es,
  );
  if (typeof value !== "string") return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""));
}

const labels = buildCollectionsReportLabels(tEs, { generatedAt: "17/12/2026 15:00", filters: [] });

const col = (key: ReportColumn): number => REPORT_COLUMNS.indexOf(key);

function row(over: Partial<CollectionsReportRow> = {}): CollectionsReportRow {
  return {
    installment_id: "i1",
    installment_number: 1,
    installment_type: "fee",
    wo_id: "wo1",
    engagement_code: "2026.11.154",
    engagement_state: 4,
    oficina: 1,
    service_name: "Auditoría externa",
    fecha_cierre: "2026-12-31",
    anio_fiscal: 2027,
    client_legal_name: "ACCL S.A.",
    partner_name: "Rene Vargas",
    manager_name: "Jorge Gonzales",
    wo_currency: "BOB",
    payment_days: 7,
    plan_exchange_rate: 6.96,
    fee_with_tax: 82824,
    percentage: 60,
    amount: 49694.4,
    adjustments_total: 0,
    currency: "BOB",
    status: "Pending",
    tab: "por_facturar",
    collection_invoice_date: null,
    invoice_exchange_rate: null,
    payment_date_actual: null,
    payment_exchange_rate: null,
    ...over,
  };
}

describe("columnas del reporte", () => {
  it("son las 25 oficiales en su orden, más las 3 del EMS al final", () => {
    expect(OFFICIAL_COLUMNS).toHaveLength(25);
    expect(REPORT_COLUMNS).toHaveLength(28);
    expect(REPORT_COLUMNS.slice(25)).toEqual([...EXTRA_COLUMNS]);
    const names = REPORT_COLUMNS.map((c) => labels.columns[c]);
    expect(names[0]).toBe("ESTADO");
    expect(names[24]).toBe("TOTAL POR COBRAR");
    expect(names.slice(25)).toEqual(["MONEDA DE LA CUOTA", "T/C APLICADO", "DESCUENTO"]);
  });

  it("todos los textos del archivo existen en es.json", () => {
    for (const c of REPORT_COLUMNS) expect(labels.columns[c]).not.toContain("collections.");
    for (const v of Object.values(labels.status)) expect(v).not.toContain("collections.");
    for (const v of Object.values(labels.office)) expect(v).not.toContain("collections.");
    expect(labels.title).toBe("EMS 2.0 | Reporte de Cobranzas");
    expect(labels.sheetName).toBe("Cobranzas");
    expect(labels.dataSheetName).toBe("Datos");
    expect(labels.generated).toBe("Generado: 17/12/2026 15:00");
    expect(labels.filters).toBe("Filtros: ninguno");
    expect(labels.note).not.toContain("collections.");
    expect(labels.expensePaymentForm).toBe("Gastos ejecutados");
    expect(labels.engagementState(4)).toBe("Aprobado");
  });

  it("con i18next real no escapa las barras de la fecha ni de los filtros", async () => {
    // i18next escapa los valores interpolados por defecto; el archivo no es HTML.
    const i18n = i18next.createInstance();
    await i18n.init({ lng: "es", resources: { es: { translation: es } } });
    const l = buildCollectionsReportLabels(i18n.getFixedT("es"), {
      generatedAt: "17/12/2026 15:00",
      filters: ["Desde: 01/12/2026"],
    });
    expect(l.generated).toBe("Generado: 17/12/2026 15:00");
    expect(l.filters).toBe("Filtros: Desde: 01/12/2026");
  });

  it("los filtros usados van en una línea", () => {
    const l = buildCollectionsReportLabels(tEs, { generatedAt: "x", filters: ["Moneda: USD", "Gerente: Ana"] });
    expect(l.filters).toBe("Filtros: Moneda: USD · Gerente: Ana");
  });

  it("cada fila tiene una celda por columna", () => {
    const [cells] = buildCollectionsReportRows([row()], labels);
    expect(cells).toHaveLength(REPORT_COLUMNS.length);
  });
});

describe("datos del encargo y de la OT", () => {
  const [cells] = buildCollectionsReportRows([row()], labels);

  it("ESTADO es el estado del encargo con el nombre del EMS", () => {
    expect(cells[col("estado")]).toBe("Aprobado");
  });

  it("CIUDAD, CORTE, GESTION y el resto salen tal cual", () => {
    expect(cells[col("ciudad")]).toBe("LA PAZ");
    expect(cells[col("cliente")]).toBe("ACCL S.A.");
    expect(cells[col("ot")]).toBe("2026.11.154");
    expect(cells[col("servicio")]).toBe("Auditoría externa");
    expect(cells[col("corte")]).toEqual(new Date(Date.UTC(2026, 11, 31)));
    expect(cells[col("gestion")]).toBe("FY 2027");
    expect(cells[col("monedaContrato")]).toBe("BOB");
    expect(cells[col("condicionesPago")]).toBe(7);
    expect(cells[col("socio")]).toBe("Rene Vargas");
    expect(cells[col("gerente")]).toBe("Jorge Gonzales");
  });

  it("FECHA CONTRATO va vacía en un encargo sin la fecha (anterior al campo)", () => {
    expect(cells[col("fechaContrato")]).toBeNull();
  });

  it("FECHA CONTRATO es la fecha del contrato del encargo (2026-12-22)", () => {
    const [r] = buildCollectionsReportRows([row({ contract_date: "2025-11-15" })], labels);
    expect(r[col("fechaContrato")]).toEqual(new Date(Date.UTC(2025, 10, 15)));
  });

  it("CIUDAD: oficina Ambos va como AMBOS y Santa Cruz en mayúsculas", () => {
    const [a] = buildCollectionsReportRows([row({ oficina: 0 })], labels);
    const [b] = buildCollectionsReportRows([row({ oficina: 2 })], labels);
    expect(a[col("ciudad")]).toBe("AMBOS");
    expect(b[col("ciudad")]).toBe("SANTA CRUZ");
  });

  it("FORMA DE PAGO es el porcentaje; una fila de gastos lo dice", () => {
    expect(cells[col("formaPago")]).toBe("60%");
    const [g] = buildCollectionsReportRows(
      [row({ installment_type: "expense_reimbursement", percentage: 0 })],
      labels,
    );
    expect(g[col("formaPago")]).toBe("Gastos ejecutados");
  });
});

describe("HONORARIOS", () => {
  it("van solo en la primera fila de cada OT", () => {
    const out = buildCollectionsReportRows(
      [
        row({ installment_number: 1 }),
        row({ installment_id: "i2", installment_number: 2 }),
        row({ installment_id: "i3", wo_id: "wo2", installment_number: 1 }),
      ],
      labels,
    );
    expect(out[0][col("honorariosBob")]).toBe(82824);
    expect(out[1][col("honorariosBob")]).toBeNull();
    expect(out[1][col("honorariosUsd")]).toBeNull();
    expect(out[2][col("honorariosBob")]).toBe(82824);
  });

  it("OT en BOB: el BOB es el dato y el USD sale con el TC del plan", () => {
    const [cells] = buildCollectionsReportRows([row({ fee_with_tax: 69600 })], labels);
    expect(cells[col("honorariosBob")]).toBe(69600);
    expect(cells[col("honorariosUsd")]).toBe(10000);
  });

  it("OT en USD: el USD es el dato y el BOB sale con el TC del plan", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ wo_currency: "USD", currency: "USD", fee_with_tax: 10000, plan_exchange_rate: 6.96 })],
      labels,
    );
    expect(cells[col("honorariosUsd")]).toBe(10000);
    expect(cells[col("honorariosBob")]).toBe(69600);
  });
});

describe("estado de la cuota y columnas de factura y cobro", () => {
  it("usa los nombres de las pestañas", () => {
    const out = buildCollectionsReportRows(
      [
        row({ tab: "por_facturar" }),
        row({ wo_id: "a", tab: "por_cobrar" }),
        row({ wo_id: "b", tab: "en_mora" }),
        row({ wo_id: "c", tab: "cobradas" }),
      ],
      labels,
    );
    expect(out.map((c) => c[col("status")])).toEqual([
      "POR FACTURAR",
      "POR COBRAR",
      "EN MORA",
      "COBRADA",
    ]);
  });

  it("por facturar: sin fecha ni importe facturado ni cobrado", () => {
    const [cells] = buildCollectionsReportRows([row({ collection_invoice_date: "2026-07-23" })], labels);
    expect(cells[col("fechaEmision")]).toBeNull();
    expect(cells[col("importeFacturado")]).toBeNull();
    expect(cells[col("tcEmision")]).toBeNull();
    expect(cells[col("fechaPago")]).toBeNull();
    expect(cells[col("importeRecibido")]).toBeNull();
  });

  it("cobrada: fecha y TC de emisión, importe facturado, fecha de pago e importe recibido", () => {
    const [cells] = buildCollectionsReportRows(
      [
        row({
          tab: "cobradas",
          status: "Completed",
          collection_invoice_date: "2026-07-23",
          invoice_exchange_rate: 6.96,
          payment_date_actual: "2026-07-30",
          payment_exchange_rate: 6.97,
        }),
      ],
      labels,
    );
    expect(cells[col("fechaEmision")]).toEqual(new Date(Date.UTC(2026, 6, 23)));
    expect(cells[col("importeFacturado")]).toBe(49694.4);
    expect(cells[col("tcEmision")]).toBe(6.96);
    expect(cells[col("fechaPago")]).toEqual(new Date(Date.UTC(2026, 6, 30)));
    expect(cells[col("importeRecibido")]).toBe(49694.4);
  });

  it("cobrada con descuento: IMPORTE RECIBIDO es lo que pagó el cliente, neto del descuento", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ tab: "cobradas", amount: 10000, adjustments_total: -1000, collection_invoice_date: "2026-07-23" })],
      labels,
    );
    expect(cells[col("cuota")]).toBe(10000);
    expect(cells[col("importeFacturado")]).toBe(10000);
    expect(cells[col("importeRecibido")]).toBe(9000);
    expect(cells[col("descuento")]).toBe(1000);
  });

  it("cobrada en USD a otro TC: lo facturado va al TC de factura y lo recibido al de pago", () => {
    const [cells] = buildCollectionsReportRows(
      [
        row({
          currency: "USD",
          amount: 1000,
          tab: "cobradas",
          invoice_exchange_rate: 6.96,
          payment_exchange_rate: 6.98,
        }),
      ],
      labels,
    );
    expect(cells[col("importeFacturado")]).toBe(6960);
    expect(cells[col("tcEmision")]).toBe(6.96);
    expect(cells[col("importeRecibido")]).toBe(6980);
    expect(cells[col("tcAplicado")]).toBe(6.98);
  });

  it("facturada en USD sin TC de factura: lo facturado cae al TC del plan", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ currency: "USD", amount: 1000, tab: "por_cobrar", invoice_exchange_rate: null, plan_exchange_rate: 6.96 })],
      labels,
    );
    expect(cells[col("importeFacturado")]).toBe(6960);
  });

  it("facturada sin cobrar: tiene factura pero no pago", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ tab: "en_mora", collection_invoice_date: "2026-07-23", invoice_exchange_rate: 6.96 })],
      labels,
    );
    expect(cells[col("importeFacturado")]).toBe(49694.4);
    expect(cells[col("fechaPago")]).toBeNull();
    expect(cells[col("importeRecibido")]).toBeNull();
  });
});

describe("saldos por cuota", () => {
  it("cada fila lleva lo suyo y la columna suma el total real", () => {
    const out = buildCollectionsReportRows(
      [
        row({ installment_number: 1, amount: 49694.4, tab: "cobradas" }),
        row({ installment_id: "i2", installment_number: 2, amount: 24847.2, tab: "por_cobrar" }),
        row({ installment_id: "i3", installment_number: 3, amount: 8282.4, tab: "por_facturar" }),
      ],
      labels,
    );
    expect(out.map((c) => c[col("porFacturar")])).toEqual([0, 0, 8282.4]);
    expect(out.map((c) => c[col("porCobrar")])).toEqual([0, 24847.2, 0]);
    expect(out.map((c) => c[col("totalPorCobrar")])).toEqual([0, 24847.2, 8282.4]);
  });

  it("los saldos van netos del descuento; CUOTA muestra el contrato y DESCUENTO la diferencia", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ amount: 10000, adjustments_total: -1000, tab: "por_cobrar" })],
      labels,
    );
    expect(cells[col("cuota")]).toBe(10000);
    expect(cells[col("descuento")]).toBe(1000);
    expect(cells[col("porCobrar")]).toBe(9000);
    expect(cells[col("totalPorCobrar")]).toBe(9000);
  });

  it("sin descuento, DESCUENTO es 0", () => {
    const [cells] = buildCollectionsReportRows([row()], labels);
    expect(cells[col("descuento")]).toBe(0);
  });
});

describe("conversión a BOB", () => {
  it("una cuota en BOB no se convierte y no lleva T/C APLICADO", () => {
    const [cells] = buildCollectionsReportRows([row()], labels);
    expect(cells[col("cuota")]).toBe(49694.4);
    expect(cells[col("monedaCuota")]).toBe("BOB");
    expect(cells[col("tcAplicado")]).toBeNull();
  });

  it("por facturar en USD: usa el TC del plan", () => {
    const r = row({ currency: "USD", wo_currency: "USD", amount: 1000, plan_exchange_rate: 6.96 });
    expect(appliedExchangeRate(r)).toBe(6.96);
    const [cells] = buildCollectionsReportRows([r], labels);
    expect(cells[col("cuota")]).toBe(6960);
    expect(cells[col("porFacturar")]).toBe(6960);
    expect(cells[col("monedaCuota")]).toBe("USD");
    expect(cells[col("tcAplicado")]).toBe(6.96);
  });

  it("facturada en USD: usa el TC de factura", () => {
    const r = row({
      currency: "USD",
      amount: 1000,
      tab: "por_cobrar",
      plan_exchange_rate: 6.96,
      invoice_exchange_rate: 6.97,
    });
    expect(appliedExchangeRate(r)).toBe(6.97);
    const [cells] = buildCollectionsReportRows([r], labels);
    expect(cells[col("porCobrar")]).toBe(6970);
  });

  it("cobrada en USD: usa el TC de pago, y si falta cae al de factura y luego al del plan", () => {
    const base = row({ currency: "USD", amount: 1000, tab: "cobradas", plan_exchange_rate: 6.96 });
    expect(appliedExchangeRate({ ...base, invoice_exchange_rate: 6.97, payment_exchange_rate: 6.98 })).toBe(6.98);
    expect(appliedExchangeRate({ ...base, invoice_exchange_rate: 6.97 })).toBe(6.97);
    expect(appliedExchangeRate(base)).toBe(6.96);
  });

  it("el descuento de una cuota en USD también va en BOB", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ currency: "USD", amount: 1000, adjustments_total: -100, plan_exchange_rate: 6.96 })],
      labels,
    );
    expect(cells[col("descuento")]).toBe(696);
    expect(cells[col("porFacturar")]).toBe(6264);
  });
});

describe("agrupado por OT", () => {
  it("las columnas que se combinan son las del encargo y la OT: de ESTADO a HONORARIOS IMPORTE BOB", () => {
    expect(WORK_ORDER_COLUMN_COUNT).toBe(14);
    expect(REPORT_COLUMNS[WORK_ORDER_COLUMN_COUNT - 1]).toBe("honorariosBob");
    expect(REPORT_COLUMNS[WORK_ORDER_COLUMN_COUNT]).toBe("formaPago");
  });

  it("junta solo las filas seguidas de una misma OT", () => {
    expect(workOrderGroups([{ wo_id: "a" }, { wo_id: "a" }, { wo_id: "b" }, { wo_id: "c" }, { wo_id: "c" }, { wo_id: "c" }]))
      .toEqual([[0, 1], [2, 2], [3, 5]]);
  });

  it("dos OT distintas no comparten tramo aunque se repitan más abajo", () => {
    expect(workOrderGroups([{ wo_id: "a" }, { wo_id: "b" }, { wo_id: "a" }])).toEqual([[0, 0], [1, 1], [2, 2]]);
  });

  it("sin filas no hay tramos", () => {
    expect(workOrderGroups([])).toEqual([]);
  });
});

describe("isoToDate", () => {
  it("convierte una fecha ISO en UTC y devuelve null si no hay fecha", () => {
    expect(isoToDate("2026-12-31")).toEqual(new Date(Date.UTC(2026, 11, 31)));
    expect(isoToDate(null)).toBeNull();
    expect(isoToDate("")).toBeNull();
  });
});
