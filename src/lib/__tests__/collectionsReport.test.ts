import { describe, expect, it } from "vitest";
import {
  REPORT_COLUMNS,
  OFFICIAL_COLUMNS,
  EXTRA_COLUMNS,
  WORK_ORDER_COLUMN_COUNT,
  appliedExchangeRate,
  workOrderGroups,
  buildCollectionsReportRows,
  isoToDate,
  type CollectionsReportRow,
} from "../collectionsReport";

const STATE_NAMES: Record<number, string> = {
  1: "Pendiente",
  4: "Aprobado",
  7: "Finalizado",
};
const labels = { engagementState: (s: number) => STATE_NAMES[s] ?? `?${s}` };

const col = (name: string): number => {
  const i = REPORT_COLUMNS.indexOf(name);
  if (i < 0) throw new Error(`columna desconocida ${name}`);
  return i;
};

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
    expect(REPORT_COLUMNS[0]).toBe("ESTADO");
    expect(REPORT_COLUMNS[24]).toBe("TOTAL POR COBRAR");
    expect(REPORT_COLUMNS.slice(25)).toEqual([...EXTRA_COLUMNS]);
    expect(EXTRA_COLUMNS).toEqual(["MONEDA DE LA CUOTA", "T/C APLICADO", "DESCUENTO"]);
  });

  it("cada fila tiene una celda por columna", () => {
    const [cells] = buildCollectionsReportRows([row()], labels);
    expect(cells).toHaveLength(REPORT_COLUMNS.length);
  });
});

describe("datos del encargo y de la OT", () => {
  const [cells] = buildCollectionsReportRows([row()], labels);

  it("ESTADO es el estado del encargo con el nombre del EMS", () => {
    expect(cells[col("ESTADO")]).toBe("Aprobado");
  });

  it("CIUDAD, CORTE, GESTION y el resto salen tal cual", () => {
    expect(cells[col("CIUDAD")]).toBe("LA PAZ");
    expect(cells[col("CLIENTE")]).toBe("ACCL S.A.");
    expect(cells[col("OT")]).toBe("2026.11.154");
    expect(cells[col("SERVICIO")]).toBe("Auditoría externa");
    expect(cells[col("CORTE")]).toEqual(new Date(Date.UTC(2026, 11, 31)));
    expect(cells[col("GESTION")]).toBe("FY 2027");
    expect(cells[col("MONEDA CONTRATO")]).toBe("BOB");
    expect(cells[col("CONDICIONES DE PAGO / DIAS")]).toBe(7);
    expect(cells[col("SOCIO")]).toBe("Rene Vargas");
    expect(cells[col("GERENTE")]).toBe("Jorge Gonzales");
  });

  it("FECHA CONTRATO va vacía: el EMS no tiene ese dato", () => {
    expect(cells[col("FECHA CONTRATO")]).toBeNull();
  });

  it("CIUDAD: oficina Ambos va como AMBOS y Santa Cruz en mayúsculas", () => {
    const [a] = buildCollectionsReportRows([row({ oficina: 0 })], labels);
    const [b] = buildCollectionsReportRows([row({ oficina: 2 })], labels);
    expect(a[col("CIUDAD")]).toBe("AMBOS");
    expect(b[col("CIUDAD")]).toBe("SANTA CRUZ");
  });

  it("FORMA DE PAGO es el porcentaje; una fila de gastos lo dice", () => {
    expect(cells[col("FORMA DE PAGO / CUOTAS / PORCENTAJE")]).toBe("60%");
    const [g] = buildCollectionsReportRows(
      [row({ installment_type: "expense_reimbursement", percentage: 0 })],
      labels,
    );
    expect(g[col("FORMA DE PAGO / CUOTAS / PORCENTAJE")]).toBe("Gastos ejecutados");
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
    expect(out[0][col("HONORARIOS IMPORTE BOB")]).toBe(82824);
    expect(out[1][col("HONORARIOS IMPORTE BOB")]).toBeNull();
    expect(out[1][col("HONORARIOS IMPORTE USD")]).toBeNull();
    expect(out[2][col("HONORARIOS IMPORTE BOB")]).toBe(82824);
  });

  it("OT en BOB: el BOB es el dato y el USD sale con el TC del plan", () => {
    const [cells] = buildCollectionsReportRows([row({ fee_with_tax: 69600 })], labels);
    expect(cells[col("HONORARIOS IMPORTE BOB")]).toBe(69600);
    expect(cells[col("HONORARIOS IMPORTE USD")]).toBe(10000);
  });

  it("OT en USD: el USD es el dato y el BOB sale con el TC del plan", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ wo_currency: "USD", currency: "USD", fee_with_tax: 10000, plan_exchange_rate: 6.96 })],
      labels,
    );
    expect(cells[col("HONORARIOS IMPORTE USD")]).toBe(10000);
    expect(cells[col("HONORARIOS IMPORTE BOB")]).toBe(69600);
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
    expect(out.map((c) => c[col("STATUS DE LA FACTURA")])).toEqual([
      "POR FACTURAR",
      "POR COBRAR",
      "EN MORA",
      "COBRADA",
    ]);
  });

  it("por facturar: sin fecha ni importe facturado ni cobrado", () => {
    const [cells] = buildCollectionsReportRows([row({ collection_invoice_date: "2026-07-23" })], labels);
    expect(cells[col("FECHA DE EMISION")]).toBeNull();
    expect(cells[col("IMPORTE FACTURADO")]).toBeNull();
    expect(cells[col("T/C FECHA EMISION")]).toBeNull();
    expect(cells[col("FECHA DE PAGO")]).toBeNull();
    expect(cells[col("IMPORTE RECIBIDO")]).toBeNull();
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
    expect(cells[col("FECHA DE EMISION")]).toEqual(new Date(Date.UTC(2026, 6, 23)));
    expect(cells[col("IMPORTE FACTURADO")]).toBe(49694.4);
    expect(cells[col("T/C FECHA EMISION")]).toBe(6.96);
    expect(cells[col("FECHA DE PAGO")]).toEqual(new Date(Date.UTC(2026, 6, 30)));
    expect(cells[col("IMPORTE RECIBIDO")]).toBe(49694.4);
  });

  it("cobrada con descuento: IMPORTE RECIBIDO es lo que pagó el cliente, neto del descuento", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ tab: "cobradas", amount: 10000, adjustments_total: -1000, collection_invoice_date: "2026-07-23" })],
      labels,
    );
    expect(cells[col("CUOTA")]).toBe(10000);
    expect(cells[col("IMPORTE FACTURADO")]).toBe(10000);
    expect(cells[col("IMPORTE RECIBIDO")]).toBe(9000);
    expect(cells[col("DESCUENTO")]).toBe(1000);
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
    expect(cells[col("IMPORTE FACTURADO")]).toBe(6960);
    expect(cells[col("T/C FECHA EMISION")]).toBe(6.96);
    expect(cells[col("IMPORTE RECIBIDO")]).toBe(6980);
    expect(cells[col("T/C APLICADO")]).toBe(6.98);
  });

  it("facturada en USD sin TC de factura: lo facturado cae al TC del plan", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ currency: "USD", amount: 1000, tab: "por_cobrar", invoice_exchange_rate: null, plan_exchange_rate: 6.96 })],
      labels,
    );
    expect(cells[col("IMPORTE FACTURADO")]).toBe(6960);
  });

  it("facturada sin cobrar: tiene factura pero no pago", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ tab: "en_mora", collection_invoice_date: "2026-07-23", invoice_exchange_rate: 6.96 })],
      labels,
    );
    expect(cells[col("IMPORTE FACTURADO")]).toBe(49694.4);
    expect(cells[col("FECHA DE PAGO")]).toBeNull();
    expect(cells[col("IMPORTE RECIBIDO")]).toBeNull();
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
    expect(out.map((c) => c[col("IMPORTE POR FACTURAR")])).toEqual([0, 0, 8282.4]);
    expect(out.map((c) => c[col("FACTURAS POR COBRAR")])).toEqual([0, 24847.2, 0]);
    expect(out.map((c) => c[col("TOTAL POR COBRAR")])).toEqual([0, 24847.2, 8282.4]);
  });

  it("los saldos van netos del descuento; CUOTA muestra el contrato y DESCUENTO la diferencia", () => {
    const [cells] = buildCollectionsReportRows(
      [row({ amount: 10000, adjustments_total: -1000, tab: "por_cobrar" })],
      labels,
    );
    expect(cells[col("CUOTA")]).toBe(10000);
    expect(cells[col("DESCUENTO")]).toBe(1000);
    expect(cells[col("FACTURAS POR COBRAR")]).toBe(9000);
    expect(cells[col("TOTAL POR COBRAR")]).toBe(9000);
  });

  it("sin descuento, DESCUENTO es 0", () => {
    const [cells] = buildCollectionsReportRows([row()], labels);
    expect(cells[col("DESCUENTO")]).toBe(0);
  });
});

describe("conversión a BOB", () => {
  it("una cuota en BOB no se convierte y no lleva T/C APLICADO", () => {
    const [cells] = buildCollectionsReportRows([row()], labels);
    expect(cells[col("CUOTA")]).toBe(49694.4);
    expect(cells[col("MONEDA DE LA CUOTA")]).toBe("BOB");
    expect(cells[col("T/C APLICADO")]).toBeNull();
  });

  it("por facturar en USD: usa el TC del plan", () => {
    const r = row({ currency: "USD", wo_currency: "USD", amount: 1000, plan_exchange_rate: 6.96 });
    expect(appliedExchangeRate(r)).toBe(6.96);
    const [cells] = buildCollectionsReportRows([r], labels);
    expect(cells[col("CUOTA")]).toBe(6960);
    expect(cells[col("IMPORTE POR FACTURAR")]).toBe(6960);
    expect(cells[col("MONEDA DE LA CUOTA")]).toBe("USD");
    expect(cells[col("T/C APLICADO")]).toBe(6.96);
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
    expect(cells[col("FACTURAS POR COBRAR")]).toBe(6970);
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
    expect(cells[col("DESCUENTO")]).toBe(696);
    expect(cells[col("IMPORTE POR FACTURAR")]).toBe(6264);
  });
});

describe("agrupado por OT", () => {
  it("las columnas que se combinan son las del encargo y la OT: de ESTADO a HONORARIOS IMPORTE BOB", () => {
    expect(WORK_ORDER_COLUMN_COUNT).toBe(14);
    expect(REPORT_COLUMNS[WORK_ORDER_COLUMN_COUNT - 1]).toBe("HONORARIOS IMPORTE BOB");
    expect(REPORT_COLUMNS[WORK_ORDER_COLUMN_COUNT]).toBe("FORMA DE PAGO / CUOTAS / PORCENTAJE");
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
