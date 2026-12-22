import { rpcUntyped } from "@/lib/rpcUntyped";

/**
 * Reporte Excel de Cobranzas (docs/plan-reporte-excel-cobranzas.md).
 *
 * La planilla de Cobranzas: las 25 columnas oficiales que pasó el área, en su orden, más 3
 * columnas del EMS al final (moneda de la cuota, TC aplicado y descuento). Una fila por cuota,
 * con las cuatro pestañas juntas y los filtros que tenga la pantalla.
 *
 * La RPC `collections_report_rows` trae los datos crudos (montos en la moneda de la cuota, los
 * TC por separado). Acá se convierte a BOB y se arman las columnas, en una función pura
 * (`buildCollectionsReportRows`) para poder probarla sin tocar el disco ni cargar `exceljs`.
 */

export type CollectionsReportTab = "por_facturar" | "por_cobrar" | "en_mora" | "cobradas";

export interface CollectionsReportRow {
  installment_id: string;
  installment_number: number;
  installment_type: "fee" | "expense_reimbursement";
  wo_id: string;
  engagement_code: string | null;
  engagement_state: number | null;
  oficina: number | null;
  service_name: string | null;
  fecha_cierre: string | null;
  /** 2026-12-22: fecha del contrato del encargo. NULL en los encargos anteriores al campo. */
  contract_date?: string | null;
  anio_fiscal: number | null;
  client_legal_name: string;
  partner_name: string | null;
  manager_name: string | null;
  wo_currency: string;
  payment_days: number | null;
  plan_exchange_rate: number | null;
  fee_with_tax: number | null;
  percentage: number | null;
  amount: number | null;
  adjustments_total: number;
  currency: string;
  status: string;
  tab: CollectionsReportTab;
  collection_invoice_date: string | null;
  invoice_exchange_rate: number | null;
  payment_date_actual: string | null;
  payment_exchange_rate: number | null;
}

export interface CollectionsReportFilters {
  societyId?: string | null;
  practica?: number | null;
  managerId?: string | null;
  clientId?: string | null;
  currency?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  search?: string | null;
  includeExpenseRows?: boolean;
}

export interface CollectionsReportData {
  today: string;
  rows: CollectionsReportRow[];
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));

/** Trae todas las cuotas del reporte. PostgREST entrega los NUMERIC como texto: se convierten acá. */
export async function fetchCollectionsReport(filters: CollectionsReportFilters): Promise<CollectionsReportData> {
  const { data, error } = await rpcUntyped("collections_report_rows", {
    p_society_id: filters.societyId ?? null,
    p_practica: filters.practica ?? null,
    p_manager_id: filters.managerId ?? null,
    p_client_id: filters.clientId ?? null,
    p_date_from: filters.dateFrom || null,
    p_date_to: filters.dateTo || null,
    p_currency: filters.currency ?? null,
    p_search: filters.search || null,
    p_include_expense_rows: filters.includeExpenseRows ?? true,
  });
  if (error) throw error;
  const raw = (data ?? {}) as { today?: string; rows?: Record<string, unknown>[] };
  return {
    today: raw.today ?? "",
    rows: (raw.rows ?? []).map((r) => ({
      ...(r as unknown as CollectionsReportRow),
      engagement_state: num(r.engagement_state),
      oficina: num(r.oficina),
      anio_fiscal: num(r.anio_fiscal),
      payment_days: num(r.payment_days),
      plan_exchange_rate: num(r.plan_exchange_rate),
      fee_with_tax: num(r.fee_with_tax),
      percentage: num(r.percentage),
      amount: num(r.amount),
      adjustments_total: num(r.adjustments_total) ?? 0,
      invoice_exchange_rate: num(r.invoice_exchange_rate),
      payment_exchange_rate: num(r.payment_exchange_rate),
    })),
  };
}

/**
 * Las 25 columnas oficiales de Cobranzas, en su orden, por su clave. El texto de cada encabezado
 * sale de i18n (`collections.reportFile.col.<clave>`).
 */
export const OFFICIAL_COLUMNS = [
  "estado",
  "ciudad",
  "cliente",
  "ot",
  "servicio",
  "corte",
  "gestion",
  "fechaContrato",
  "monedaContrato",
  "condicionesPago",
  "socio",
  "gerente",
  "honorariosUsd",
  "honorariosBob",
  "formaPago",
  "cuota",
  "status",
  "fechaEmision",
  "importeFacturado",
  "tcEmision",
  "fechaPago",
  "importeRecibido",
  "porFacturar",
  "porCobrar",
  "totalPorCobrar",
] as const;

/** Las columnas del EMS que van después de las oficiales (D9, D10). */
export const EXTRA_COLUMNS = ["monedaCuota", "tcAplicado", "descuento"] as const;

export type ReportColumn = (typeof OFFICIAL_COLUMNS)[number] | (typeof EXTRA_COLUMNS)[number];

export const REPORT_COLUMNS: readonly ReportColumn[] = [...OFFICIAL_COLUMNS, ...EXTRA_COLUMNS];

export const REPORT_TABS: readonly CollectionsReportTab[] = ["por_facturar", "por_cobrar", "en_mora", "cobradas"];

/** Las oficinas del encargo (`engagements.oficina`). */
export const REPORT_OFFICES = [0, 1, 2] as const;

export type ReportCell = string | number | Date | null;

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** Una fecha ISO (YYYY-MM-DD) como Date en UTC, para que Excel la trate como fecha y no como texto. */
export function isoToDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * El TC con que una cuota en otra moneda pasa a BOB (D6): el de pago si ya se cobró, el de
 * factura si está facturada, el del plan si todavía no se facturó. Cada uno cae al siguiente si
 * falta. `null` en una cuota en BOB: no hay nada que convertir.
 */
export function appliedExchangeRate(row: CollectionsReportRow): number | null {
  if (row.currency === "BOB") return null;
  if (row.tab === "cobradas") {
    return row.payment_exchange_rate ?? row.invoice_exchange_rate ?? row.plan_exchange_rate;
  }
  if (row.tab === "por_cobrar" || row.tab === "en_mora") {
    return row.invoice_exchange_rate ?? row.plan_exchange_rate;
  }
  return row.plan_exchange_rate;
}

/** Un monto de la cuota en BOB. `null` si la cuota no es en BOB y no hay TC con que convertirla. */
function toBob(amount: number, row: CollectionsReportRow): number | null {
  return convertToBob(amount, row, appliedExchangeRate(row));
}

/** Un monto de la cuota en BOB con un TC dado. En una cuota en BOB el TC no se usa. */
function convertToBob(amount: number, row: CollectionsReportRow, rate: number | null): number | null {
  if (row.currency === "BOB") return round2(amount);
  return rate ? round2(amount * rate) : null;
}

/** Honorarios de la OT en USD y BOB: el de su moneda es el dato, el otro sale con el TC del plan (D8). */
function feeUsdBob(row: CollectionsReportRow): [number | null, number | null] {
  const fee = row.fee_with_tax;
  if (fee === null) return [null, null];
  const rate = row.plan_exchange_rate;
  if (row.wo_currency === "BOB") return [rate ? round2(fee / rate) : null, round2(fee)];
  return [round2(fee), rate ? round2(fee * rate) : null];
}

/** Todos los textos del archivo, ya traducidos. La planilla de Cobranzas se arma en castellano. */
export interface CollectionsReportLabels {
  /** El nombre del estado del encargo (1..8), tal como lo muestra el EMS (D4). */
  engagementState: (state: number) => string;
  columns: Record<ReportColumn, string>;
  /** El estado de la cuota, con el nombre de su pestaña (D5). */
  status: Record<CollectionsReportTab, string>;
  /** La ciudad por oficina del encargo (D14). */
  office: Record<number, string>;
  /** FORMA DE PAGO de una fila de gastos ejecutados. */
  expensePaymentForm: string;
  title: string;
  sheetName: string;
  /** La segunda hoja: los mismos datos sin combinar, para filtrar y armar tablas dinámicas. */
  dataSheetName: string;
  /** "Generado: {{date}}" ya resuelto con la fecha. */
  generated: string;
  /** "Filtros: {{filters}}" ya resuelto, o el texto de "sin filtros". */
  filters: string;
  note: string;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * Los textos del archivo a partir de un `t` de i18n. La pantalla pasa `i18n.getFixedT("es")`: la
 * planilla de Cobranzas es en castellano aunque el usuario tenga la interfaz en inglés.
 */
export function buildCollectionsReportLabels(
  t: Translate,
  context: { generatedAt: string; filters: string[] },
): CollectionsReportLabels {
  const k = "collections.reportFile";
  // El archivo no es HTML: los valores van sin escapar aunque la configuración global cambie.
  const raw = { interpolation: { escapeValue: false } };
  return {
    engagementState: (state) => t(`engagementState.${state}`),
    columns: Object.fromEntries(REPORT_COLUMNS.map((c) => [c, t(`${k}.col.${c}`)])) as Record<ReportColumn, string>,
    status: Object.fromEntries(REPORT_TABS.map((tab) => [tab, t(`${k}.status.${tab}`)])) as Record<
      CollectionsReportTab,
      string
    >,
    office: Object.fromEntries(REPORT_OFFICES.map((o) => [o, t(`${k}.office.${o}`)])),
    expensePaymentForm: t(`${k}.expensePaymentForm`),
    title: t(`${k}.title`),
    sheetName: t(`${k}.sheetName`),
    dataSheetName: t(`${k}.dataSheetName`),
    generated: t(`${k}.generated`, { date: context.generatedAt, ...raw }),
    filters:
      context.filters.length > 0
        ? t(`${k}.filters`, { filters: context.filters.join(" · "), ...raw })
        : t(`${k}.filtersNone`),
    note: t(`${k}.note`),
  };
}

/**
 * Las filas de datos del reporte, una por cuota, en el orden en que vienen (cliente, OT, cuota).
 * Cada fila tiene `REPORT_COLUMNS.length` celdas.
 */
export function buildCollectionsReportRows(
  rows: CollectionsReportRow[],
  labels: CollectionsReportLabels,
): ReportCell[][] {
  const seenWo = new Set<string>();

  return rows.map((row) => {
    const firstOfWo = !seenWo.has(row.wo_id);
    seenWo.add(row.wo_id);

    const amount = row.amount ?? 0;
    const net = amount + row.adjustments_total;
    const cuotaBob = toBob(amount, row);
    // Lo facturado va al TC de la factura aunque la cuota ya se haya cobrado a otro TC: la factura
    // no cambia. Lo recibido va al TC de pago (el aplicado en una cuota cobrada) y neto del
    // descuento, porque es lo que el cliente pagó.
    const invoicedBob = convertToBob(amount, row, row.invoice_exchange_rate ?? row.plan_exchange_rate);
    const netBob = toBob(net, row);
    const discountBob = toBob(-row.adjustments_total, row);
    const invoiced = row.tab !== "por_facturar";
    const collected = row.tab === "cobradas";
    const toInvoice = row.tab === "por_facturar" ? netBob : 0;
    const toCollect = row.tab === "por_cobrar" || row.tab === "en_mora" ? netBob : 0;
    const [feeUsd, feeBob] = firstOfWo ? feeUsdBob(row) : [null, null];

    return [
      row.engagement_state !== null ? labels.engagementState(row.engagement_state) : null,
      row.oficina !== null ? (labels.office[row.oficina] ?? null) : null,
      row.client_legal_name,
      row.engagement_code,
      row.service_name,
      isoToDate(row.fecha_cierre),
      row.anio_fiscal !== null ? `FY ${row.anio_fiscal}` : null,
      // FECHA CONTRATO (2026-12-22): la del encargo. Vacia en los encargos anteriores al campo.
      isoToDate(row.contract_date ?? null),
      row.wo_currency,
      row.payment_days,
      row.partner_name,
      row.manager_name,
      // HONORARIOS es el total de la OT: solo en su primera fila, para que sumar la columna no
      // lo cuente una vez por cuota.
      feeUsd,
      feeBob,
      row.installment_type === "expense_reimbursement"
        ? labels.expensePaymentForm
        : `${Number(row.percentage ?? 0).toLocaleString("es-BO", { maximumFractionDigits: 6 })}%`,
      cuotaBob,
      labels.status[row.tab],
      invoiced ? isoToDate(row.collection_invoice_date) : null,
      invoiced ? invoicedBob : null,
      invoiced ? row.invoice_exchange_rate : null,
      collected ? isoToDate(row.payment_date_actual) : null,
      collected ? netBob : null,
      // Saldos por cuota (D7): cada fila lleva lo suyo, neto de descuentos (D10).
      toInvoice,
      toCollect,
      toInvoice === null || toCollect === null ? null : round2(toInvoice + toCollect),
      row.currency,
      appliedExchangeRate(row),
      discountBob,
    ];
  });
}

/**
 * Las columnas con datos del encargo y de la OT, que se repiten en todas sus cuotas: de ESTADO a
 * HONORARIOS IMPORTE BOB. En el archivo se combinan en una celda por OT.
 */
export const WORK_ORDER_COLUMN_COUNT = OFFICIAL_COLUMNS.indexOf("honorariosBob") + 1;

/**
 * Los tramos de filas contiguas de una misma OT, como pares [primera, última] (índices en `rows`).
 * Solo junta filas seguidas: dos OT distintas nunca comparten tramo, aunque tengan la misma ciudad
 * o el mismo cliente.
 */
export function workOrderGroups(rows: Pick<CollectionsReportRow, "wo_id">[]): Array<[number, number]> {
  const groups: Array<[number, number]> = [];
  rows.forEach((row, i) => {
    const last = groups[groups.length - 1];
    if (last && rows[last[1]].wo_id === row.wo_id) last[1] = i;
    else groups.push([i, i]);
  });
  return groups;
}

/** Columnas con montos (índices en REPORT_COLUMNS), para darles formato numérico. */
const AMOUNT_COLUMNS = new Set<ReportColumn>([
  "honorariosUsd",
  "honorariosBob",
  "cuota",
  "importeFacturado",
  "importeRecibido",
  "porFacturar",
  "porCobrar",
  "totalPorCobrar",
  "descuento",
]);
const RATE_COLUMNS = new Set<ReportColumn>(["tcEmision", "tcAplicado"]);
const DATE_COLUMNS = new Set<ReportColumn>(["corte", "fechaContrato", "fechaEmision", "fechaPago"]);
const WIDE_COLUMNS = new Set<ReportColumn>(["servicio", "socio", "gerente"]);

const NAVY = "FF0B1F5B";
const OFFICIAL_HEADER = "FF1F3A7A";
const EXTRA_HEADER = "FF2A9D8F";
const WHITE = "FFFFFFFF";

/** Fila de la cabecera de columnas; las de datos empiezan en la siguiente. */
const HEADER_ROW = 6;

export interface CollectionsReportExportOptions {
  filename: string;
  labels: CollectionsReportLabels;
  /** URL del logo blanco para fondo oscuro. */
  logoUrl?: string;
}

async function loadLogoBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  } catch {
    // Sin logo el reporte sigue sirviendo: no vale la pena fallar la descarga por eso.
    return null;
  }
}

/** Escribe el encabezado de columnas en `headerRow`, los datos debajo, el formato y el filtro. */
function writeTable(
  ws: import("exceljs").Worksheet,
  headerRow: number,
  data: ReportCell[][],
  labels: CollectionsReportLabels,
): void {
  const header = ws.getRow(headerRow);
  REPORT_COLUMNS.forEach((key, i) => {
    const cell = header.getCell(i + 1);
    cell.value = labels.columns[key];
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: WHITE } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: i < OFFICIAL_COLUMNS.length ? OFFICIAL_HEADER : EXTRA_HEADER },
    };
  });
  header.height = 36;

  data.forEach((cells, r) => {
    const row = ws.getRow(headerRow + 1 + r);
    cells.forEach((value, c) => {
      const cell = row.getCell(c + 1);
      cell.value = value;
      cell.font = { name: "Arial", size: 10 };
    });
  });

  REPORT_COLUMNS.forEach((key, i) => {
    const col = ws.getColumn(i + 1);
    if (AMOUNT_COLUMNS.has(key)) {
      col.numFmt = "#,##0.00";
      col.width = 16;
    } else if (RATE_COLUMNS.has(key)) {
      col.numFmt = "0.00####";
      col.width = 12;
    } else if (DATE_COLUMNS.has(key)) {
      col.numFmt = "dd/mm/yyyy";
      col.width = 13;
    } else if (key === "cliente") {
      col.width = 45;
    } else if (WIDE_COLUMNS.has(key)) {
      col.width = 28;
    } else {
      col.width = 15;
    }
  });

  ws.autoFilter = {
    from: { row: headerRow, column: 1 },
    // El rango incluye los datos: con solo el encabezado, Excel muestra los botones pero no filtra.
    to: { row: headerRow + Math.max(data.length, 1), column: REPORT_COLUMNS.length },
  };
}

/** Arma y descarga el archivo. `exceljs` se carga solo acá, y solo cuando alguien exporta. */
export async function exportCollectionsReport(
  rows: CollectionsReportRow[],
  options: CollectionsReportExportOptions,
): Promise<void> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "EMS 2.0";
  const labels = options.labels;
  const ws = wb.addWorksheet(labels.sheetName, {
    views: [{ state: "frozen", ySplit: HEADER_ROW, showGridLines: false }],
  });

  const nCols = REPORT_COLUMNS.length;

  // Cabecera: banda azul marino con el logo a la izquierda y el título centrado.
  ws.mergeCells(1, 1, 1, nCols);
  const title = ws.getCell(1, 1);
  title.value = labels.title;
  title.font = { name: "Arial", size: 16, bold: true, color: { argb: WHITE } };
  title.alignment = { horizontal: "center", vertical: "middle" };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
  ws.getRow(1).height = 40;

  if (options.logoUrl) {
    const base64 = await loadLogoBase64(options.logoUrl);
    if (base64) {
      const imageId = wb.addImage({ base64, extension: "png" });
      ws.addImage(imageId, { tl: { col: 0.15, row: 0.2 }, ext: { width: 180, height: 32 } });
    }
  }

  const info = (rowNumber: number, text: string, italic = false) => {
    ws.mergeCells(rowNumber, 1, rowNumber, nCols);
    const cell = ws.getCell(rowNumber, 1);
    cell.value = text;
    cell.font = { name: "Arial", size: 10, italic, color: { argb: "FF333333" } };
  };
  info(2, labels.generated);
  info(3, labels.filters);
  info(4, labels.note, true);

  const data = buildCollectionsReportRows(rows, labels);
  writeTable(ws, HEADER_ROW, data, labels);

  // Las cuotas de una misma OT quedan juntas: los datos del encargo y de la OT van en una sola
  // celda combinada por OT, y una línea separa una OT de la siguiente.
  for (const [start, end] of workOrderGroups(rows)) {
    const top = HEADER_ROW + 1 + start;
    const bottom = HEADER_ROW + 1 + end;
    for (let c = 1; c <= nCols; c++) {
      ws.getCell(top, c).border = { top: { style: "thin", color: { argb: "FF7F8FA6" } } };
    }
    for (let c = 1; c <= WORK_ORDER_COLUMN_COUNT; c++) {
      if (end > start) ws.mergeCells(top, c, bottom, c);
      ws.getCell(top, c).alignment = { vertical: "middle", wrapText: c === REPORT_COLUMNS.indexOf("cliente") + 1 };
    }
  }

  // La hoja "Datos": lo mismo sin combinar, con los datos de la OT repetidos en cada cuota. Es la
  // que sirve para filtrar por cliente o gerente y para tablas dinámicas: en la hoja principal las
  // celdas combinadas dejan vacías las cuotas que siguen a la primera de cada OT.
  const dataWs = wb.addWorksheet(labels.dataSheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  writeTable(dataWs, 1, data, labels);

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = options.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
