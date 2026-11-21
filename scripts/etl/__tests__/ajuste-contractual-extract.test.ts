// T3 (plan_v2.md §9): extractor de la hoja «BASE COBRANZAS FY24-FY27».
// Libro sintético con fechas nativas y texto mixto, fecha ambigua, fórmulas, dos cuotas del mismo COT
// y la división de la cuota de la 020. Detecta fuente alterada, mapeo duplicado, celda faltante y
// desfase de fila. Al final, una comprobación contra el libro REAL de Contabilidad si está en disco
// (bugs/ está fuera de Git, así que en CI esa parte se omite).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  COLUMNS, PROJECTION_FIRST_COLUMN, PROJECTION_LAST_COLUMN, SHEET_NAME, assertExtractable, buildAnchors, csvField, decimalText,
  extractBase, fatalIssues, loadWorkbook, monthHeaderToYm, parseDateText, parseUsdSchedule, pickProjection, sha256Hex, toCsv,
} from "../ajuste-contractual-extract.mjs";

const HEADERS = [
  "ESTADO", "CIUDAD", "CLIENTE", "OT", "SOCIEDAD", "SERVICIO", "CORTE", "GESTION", "FECHA CONTRATO", "CONDICIONES DE PAGO / DIAS", "SOCIO", "GERENTE",
  "MONEDA CONTRATO", "HONORARIOS IMPORTE BOB", "PAGOS A CUENTA", "FORMA DE PAGO", "STATUS", "CUOTA", "FACTURA", "FECHA DE EMISION", "IMPORTE FACTURADO",
  "T/C FECHA EMISION", "FECHA DE PAGO", "IMPORTE RECIBIDO", "IMPORTE POR FACTURAR", "FACTURAS POR COBRAR", "TOTAL POR COBRAR", "PROYECCION",
];
const MONTH_NAMES = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
const monthHeader = (offset: number) => { const index = 1 + offset; return `${MONTH_NAMES[index % 12]}\n${2026 + Math.floor(index / 12)}`; }; // offset 0 = febrero 2026
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

type Spec = Record<string, unknown>;
// Una fila de la hoja a partir de un objeto por nombre de columna. `proy` = { "2026-07": 49694.4 }.
function buildWorkbook(rows: Spec[], { headers = HEADERS, sheetName = SHEET_NAME }: { headers?: string[]; sheetName?: string } = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  headers.forEach((h, i) => { ws.getCell(1, i + 1).value = h; });
  for (let col = PROJECTION_FIRST_COLUMN; col <= PROJECTION_LAST_COLUMN; col++) ws.getCell(1, col).value = monthHeader(col - PROJECTION_FIRST_COLUMN);
  rows.forEach((spec, index) => {
    const r = index + 2;
    for (const [name, value] of Object.entries(spec)) {
      if (name === "proy") {
        for (const [ym, amount] of Object.entries(value as Record<string, number>)) {
          const [y, m] = ym.split("-").map(Number);
          const offset = (y - 2026) * 12 + (m - 2);
          ws.getCell(r, PROJECTION_FIRST_COLUMN + offset).value = amount as number;
        }
      } else if (name === "notas") {
        for (const [addr, text] of Object.entries(value as Record<string, string>)) ws.getCell(addr).note = text;
      } else {
        const col = (COLUMNS as Record<string, number>)[name];
        if (!col) throw new Error(`columna desconocida del helper: ${name}`);
        ws.getCell(r, col).value = value as ExcelJS.CellValue;
      }
    }
  });
  return wb;
}

const base = (cot: string, extra: Spec = {}): Spec => ({ estado: "EN EJECUCION", cot, moneda: "BOB", status: "PENDIENTE", cuota: 100, ...extra });

describe("T3 · cabecera y hoja", () => {
  it("rechaza un libro sin la hoja esperada", () => {
    const wb = buildWorkbook([], { sheetName: "OTRA" });
    expect(() => extractBase(wb)).toThrow(/falta la hoja/);
  });

  it("rechaza una cabecera movida y no interpreta ninguna fila", () => {
    const headers = [...HEADERS]; [headers[3], headers[4]] = [headers[4], headers[3]];
    const result = extractBase(buildWorkbook([base("2026.11.001")], { headers }));
    expect(result.rows).toEqual([]);
    expect(fatalIssues(result.issues).map((i) => i.code)).toContain("HEADER_MISMATCH");
    expect(() => assertExtractable(result)).toThrow(/HEADER_MISMATCH/);
  });

  it("la cuadrícula de proyección debe ser mes a mes sin huecos", () => {
    const wb = buildWorkbook([base("2026.11.001")]);
    wb.getWorksheet(SHEET_NAME)!.getCell(1, PROJECTION_FIRST_COLUMN + 3).value = "OCTUBRE\n2026"; // salta de abril a octubre
    const result = extractBase(wb);
    expect(result.issues.some((i) => i.code === "HEADER_MISMATCH" && /salta/.test(i.message))).toBe(true);
  });

  it("convierte «FEBRERO\\n2026» en 2026-02 y rechaza lo que no es un mes", () => {
    expect(monthHeaderToYm("FEBRERO\n2026")).toBe("2026-02");
    expect(monthHeaderToYm("septiembre 2028")).toBe("2028-09");
    expect(monthHeaderToYm("ENE-27")).toBe("2027-01");
    expect(monthHeaderToYm("TOTAL")).toBeNull();
    expect(monthHeaderToYm("")).toBeNull();
  });
});

describe("T3 · fechas (nativas y texto mixto)", () => {
  it("lee la fecha nativa de Excel en UTC, sin correrla de día", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { status: "OK", fechaEmision: utc(2026, 7, 23), fechaPago: utc(2026, 7, 30) })]));
    expect(result.rows[0]).toMatchObject({ invoice_date: "2026-07-23", invoice_date_rule: "excel_nativa", payment_date: "2026-07-30" });
  });

  it("interpreta texto «dd-mm-yy» y «m/d/yy» cuando una sola lectura es válida", () => {
    expect(parseDateText("25-12-26")).toMatchObject({ iso: "2026-12-25", rule: "unico_valido", ambiguous: false });
    expect(parseDateText("12/25/26")).toMatchObject({ iso: "2026-12-25", rule: "unico_valido", ambiguous: false });
    expect(parseDateText("2026-11-04")).toMatchObject({ iso: "2026-11-04", rule: "iso" });
    expect(parseDateText("05/05/2026")).toMatchObject({ iso: "2026-05-05", ambiguous: false }); // las dos lecturas coinciden
  });

  it("marca como AMBIGUA una fecha cuyas dos lecturas son válidas y distintas, sin adivinar", () => {
    const dayFirst = parseDateText("03-04-26"); const monthFirst = parseDateText("03/04/26");
    expect(dayFirst).toMatchObject({ ambiguous: true, rule: "ambigua_por_separador", iso: "2026-04-03" }); // provisional
    expect(monthFirst).toMatchObject({ ambiguous: true, iso: "2026-03-04" });
  });

  it("una fecha ambigua bloquea la fila hasta que se fije la lectura por celda", () => {
    const wb = () => buildWorkbook([base("2026.11.001", { status: "OK", fechaEmision: "03-04-26", fechaPago: utc(2026, 5, 1) })]);
    const blocked = extractBase(wb());
    expect(fatalIssues(blocked.issues).map((i) => i.code)).toContain("AMBIGUOUS_DATE");
    expect(blocked.rows[0].review).toBe(1);
    expect(() => assertExtractable(blocked)).toThrow(/AMBIGUOUS_DATE/);

    const resolved = extractBase(wb(), { dateOverrides: { T2: "2026-03-04" } });
    expect(fatalIssues(resolved.issues)).toEqual([]);
    expect(resolved.rows[0]).toMatchObject({ invoice_date: "2026-03-04", invoice_date_rule: "override", invoice_date_raw: "03-04-26" });
  });

  it("un texto que no es fecha o una fecha imposible es fatal", () => {
    expect(parseDateText("31/02/26")).toBeNull();
    expect(parseDateText("pagará en mayo")).toBeNull();
    const result = extractBase(buildWorkbook([base("2026.11.001", { status: "OK", fechaEmision: "pagará en mayo", fechaPago: "31-02-26" })]));
    expect(fatalIssues(result.issues).filter((i) => i.code === "DATE_UNPARSEABLE")).toHaveLength(2);
  });

  it("el guion «-» y la celda vacía no son fecha ni error", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { fechaEmision: "-" })]));
    expect(fatalIssues(result.issues)).toEqual([]);
    expect(result.rows[0].invoice_date).toBe("");
  });

  it("avisa (sin bloquear) si una fecha nativa trae hora", () => {
    const withTime = new Date(Date.UTC(2026, 6, 23, 18, 30));
    const result = extractBase(buildWorkbook([base("2026.11.001", { status: "OK", fechaEmision: withTime, fechaPago: utc(2026, 7, 30) })]));
    expect(result.issues.find((i) => i.code === "DATE_HAS_TIME")?.fatal).toBe(false);
  });
});

describe("T3 · fórmulas, TC y estados", () => {
  it("conserva la fórmula y su RESULTADO, sin ruido de coma flotante", () => {
    const result = extractBase(buildWorkbook([
      base("2027.21.019", { moneda: "USD", status: "OK", honorario: { formula: "126788*100/90", result: 140875.55555555556 }, cuota: { formula: "N2*0.9", result: 126788.00000000001 }, fechaEmision: utc(2026, 10, 15), fechaPago: utc(2026, 10, 21), importeFacturado: 126788 }),
    ]));
    expect(result.rows[0]).toMatchObject({ fee_formula: "126788*100/90", fee_value: "140875.555556", installment_amount: "126788", installment_formula: "N2*0.9" });
    expect(decimalText(126788.00000000001)).toBe("126788");
    expect(decimalText(200176.977, 3)).toBe("200176.977");
  });

  it("una fórmula sin resultado verificable bloquea el extracto", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { honorario: { formula: "SUM(A1:A2)" } as never })]));
    expect(fatalIssues(result.issues).map((i) => i.code)).toContain("FORMULA_UNVERIFIABLE");
  });

  it("un error de Excel en una celda usada bloquea el extracto", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { cuota: { error: "#REF!" } as never })]));
    expect(fatalIssues(result.issues).map((i) => i.code)).toContain("FORMULA_UNVERIFIABLE");
  });

  it("clasifica el T/C: número, «-», vacío, cero y texto numérico con coma", () => {
    const rows = [
      base("2026.11.001", { tcEmision: 11.13 }), base("2026.11.002", { tcEmision: "-" }), base("2026.11.003", { tcEmision: "" }),
      base("2026.11.004", { tcEmision: 0 }), base("2026.11.005", { tcEmision: "12,06" }),
    ];
    const result = extractBase(buildWorkbook(rows));
    expect(result.rows.map((r) => [r.invoice_tc, r.invoice_tc_rule])).toEqual([["11.13", "numero"], ["", "guion"], ["", "sin_tc"], ["", "cero"], ["12.06", "texto_numerico"]]);
  });

  it("mapea los estados de la BASE a los de EMS y marca la retención", () => {
    const rows = ["OK", "POR COBRAR", "PENDIENTE", "RETENCIONES"].map((status, i) => base(`2026.11.00${i + 1}`, { status }));
    const result = extractBase(buildWorkbook(rows));
    expect(result.rows.map((r) => [r.status, r.retention])).toEqual([["Completed", 0], ["Invoiced", 0], ["Pending", 0], ["Completed", 1]]);
  });

  it("un estado o una moneda desconocidos son fatales", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { status: "ANULADO", moneda: "EUR" })]));
    expect(fatalIssues(result.issues).map((i) => i.code).sort()).toEqual(["CURRENCY_UNKNOWN", "STATUS_UNKNOWN"]);
  });
});

describe("T3 · cuotas del mismo COT, 020 dividida y desfase de fila", () => {
  const rows020 = [
    base("2027.21.020", { moneda: "USD", status: "OK", cuota: 46615.02, fechaEmision: utc(2026, 7, 6), fechaPago: utc(2026, 7, 14) }),
    base("2027.21.020", { moneda: "USD", cuota: 9988.9335, proy: { "2027-04": 19977.867 } }),
    base("2027.21.020", { moneda: "USD", cuota: 9988.9335 }), // 3.ª cuota añadida por Contabilidad: sin mes
  ];

  it("numera las cuotas de un mismo COT por su orden y deja la 3.ª de la 020 sin mes", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001"), ...rows020, base("2026.11.002")]));
    expect(result.rows.map((r) => [r.cot, r.installment_origin, r.installment_destination, r.source_row])).toEqual([
      ["2026.11.001", 1, 1, 2], ["2027.21.020", 1, 1, 3], ["2027.21.020", 2, 2, 4], ["2027.21.020", 3, 3, 5], ["2026.11.002", 1, 1, 6],
    ]);
    expect(result.rows[2]).toMatchObject({ projection_month: "2027-04", projection_amount: "19977.867" });
    expect(result.rows[3]).toMatchObject({ projection_month: "", status: "Pending" });
  });

  it("detecta el desfase de fila: la 020 empezaba en la fila 3 y ahora empieza en la 4", () => {
    const original = extractBase(buildWorkbook([base("2026.11.001"), ...rows020]));
    const anchors = buildAnchors(original.rows);
    expect(anchors.rowAnchors["2027.21.020"]).toBe(3);
    expect(anchors.rowsPerOt["2027.21.020"]).toBe(3);

    const shifted = extractBase(buildWorkbook([base("2026.11.001"), base("2026.11.001"), ...rows020]), { rowAnchors: anchors.rowAnchors });
    const codes = fatalIssues(shifted.issues).map((i) => i.code);
    expect(codes).toContain("ROW_DRIFT");
    expect(fatalIssues(shifted.issues).some((i) => /2027\.21\.020.*fila 3 y ahora en 4/.test(i.message))).toBe(true);
  });

  it("detecta que una OT perdió o ganó cuotas respecto del manifiesto", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001"), ...rows020]), { expectedRowsPerOt: { "2027.21.020": 2 } });
    expect(fatalIssues(result.issues).some((i) => i.code === "ROW_DRIFT" && /tenía 2 cuotas y ahora 3/.test(i.message))).toBe(true);
  });

  it("detecta una OT nueva que el manifiesto no conoce", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001"), base("2026.11.009")]), { rowAnchors: { "2026.11.001": 2 } });
    expect(fatalIssues(result.issues).some((i) => /2026\.11\.009 no figura en el manifiesto/.test(i.message))).toBe(true);
  });

  it("detecta el mapeo duplicado: dos filas apuntan a la misma cuota destino", () => {
    const wb = () => buildWorkbook([base("2026.11.001"), base("2026.11.001")]);
    expect(fatalIssues(extractBase(wb()).issues)).toEqual([]);
    const result = extractBase(wb(), { destinationOverrides: { 3: 1 } });
    expect(fatalIssues(result.issues).map((i) => i.code)).toEqual(["DUPLICATE_MAPPING"]);
    expect(result.rows[1].mapping_rule).toBe("destino_explicito");
  });

  it("una renumeración explícita sin choque es válida", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001"), base("2026.11.001")]), { destinationOverrides: { 2: 2, 3: 1 } });
    expect(fatalIssues(result.issues)).toEqual([]);
    expect(result.rows.map((r) => [r.installment_origin, r.installment_destination])).toEqual([[1, 2], [2, 1]]);
  });

  it("detecta conteos distintos de filas y de COT", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001"), base("2026.11.002")]), { expectedRowCount: 3, expectedOtCount: 1 });
    expect(fatalIssues(result.issues).map((i) => i.code).sort()).toEqual(["OT_COUNT", "ROW_COUNT"]);
  });
});

describe("T3 · celdas faltantes", () => {
  it("falta la moneda, el estado o el importe de la cuota → fatal con la celda exacta", () => {
    const result = extractBase(buildWorkbook([{ estado: "EN EJECUCION", cot: "2026.11.001" }]));
    const missing = fatalIssues(result.issues).filter((i) => i.code === "MISSING_CELL");
    expect(missing.map((i) => i.cell).sort()).toEqual(["M2", "Q2", "R2"]);
  });

  it("una fila con datos pero sin COT es fatal; una fila vacía se ignora", () => {
    const wb = buildWorkbook([{ moneda: "BOB", status: "OK", cuota: 5 }, {}, base("2026.11.001")]);
    const result = extractBase(wb);
    expect(fatalIssues(result.issues).filter((i) => i.cell === "D2")).toHaveLength(1);
    expect(result.rows).toHaveLength(1);
  });

  it("un COT mal formado es fatal", () => {
    const result = extractBase(buildWorkbook([base("2026-11-001")]));
    expect(fatalIssues(result.issues).map((i) => i.code)).toContain("COT_FORMAT");
  });
});

describe("T3 · proyección", () => {
  it("toma el mes con importe y conserva su celda", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { proy: { "2026-07": 49694.4 } })]));
    expect(result.rows[0]).toMatchObject({ projection_month: "2026-07", projection_cell: "AH2", projection_amount: "49694.4" });
  });

  it("una fila sin importe de proyección queda sin mes y un 0 no cuenta", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { proy: { "2026-08": 0 } })]));
    expect(result.rows[0].projection_month).toBe("");
  });

  it("con varios meses elige el que coincide con la cuota (015) y lo anota", () => {
    const entries = [{ month: "2027-05", cell: "AR192", amount: 200176.977 }, { month: "2027-07", cell: "AT192", amount: 13080 }];
    const picked = pickProjection(entries, 200176.977);
    expect(picked).toMatchObject({ month: "2027-05", cell: "AR192" });
    expect(picked.note).toMatch(/coincide con la cuota/);
  });

  it("con varios meses sin un ganador claro toma el primero y lo marca para revisión", () => {
    const entries = [{ month: "2027-05", cell: "AR1", amount: 100 }, { month: "2027-07", cell: "AT1", amount: 100 }];
    const picked = pickProjection(entries, 500);
    expect(picked.month).toBe("2027-05");
    expect(picked.note).toMatch(/REVISAR/);
    const result = extractBase(buildWorkbook([base("2026.11.001", { cuota: 500, proy: { "2027-05": 100, "2027-07": 100 } })]));
    expect(result.issues.find((i) => i.code === "MULTI_PROJECTION")).toMatchObject({ fatal: false, requiresReview: true });
    expect(result.rows[0].review).toBe(1);
  });
});

describe("T3 · notas de celda, fuente y CSV", () => {
  it("recoge las notas de celda de la fila con su dirección", () => {
    const result = extractBase(buildWorkbook([base("2026.11.001", { notas: { AH2: "IMPORTE NO COINCIDE CON EL FACTURADO", N2: "CONTRATO POR 3 GESTIONES" } })]));
    expect(result.rows[0].cell_notes).toBe("N2: CONTRATO POR 3 GESTIONES | AH2: IMPORTE NO COINCIDE CON EL FACTURADO");
  });

  it("detecta una fuente alterada por su SHA-256", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ajuste-extract-"));
    try {
      const path = join(dir, "base.xlsx");
      await buildWorkbook([base("2026.11.001")]).xlsx.writeFile(path);
      const sha = sha256Hex(readFileSync(path));
      const loaded = await loadWorkbook(path, { expectedSha256: sha });
      expect(loaded.sha256).toBe(sha);
      expect(extractBase(loaded.workbook).rows).toHaveLength(1);
      await expect(loadWorkbook(path, { expectedSha256: "0".repeat(64) })).rejects.toThrow(/SHA-256 del Excel distinto/);

      const wb = buildWorkbook([base("2026.11.001", { cuota: 101 })]); // alguien editó un importe
      const edited = join(dir, "editado.xlsx");
      await wb.xlsx.writeFile(edited);
      await expect(loadWorkbook(edited, { expectedSha256: sha })).rejects.toThrow(/SHA-256/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("el CSV es determinista: LF, separador «;» y comillas solo donde hacen falta", () => {
    expect(csvField("a;b")).toBe('"a;b"');
    expect(csvField('di "hola"')).toBe('"di ""hola"""');
    expect(csvField("linea\nsalto")).toBe('"linea\nsalto"');
    expect(csvField(null)).toBe("");
    const rows = extractBase(buildWorkbook([base("2026.11.001"), base("2026.11.002")])).rows;
    const first = toCsv(rows); const second = toCsv(extractBase(buildWorkbook([base("2026.11.001"), base("2026.11.002")])).rows);
    expect(first).toBe(second);
    expect(sha256Hex(first)).toBe(sha256Hex(second));
    expect(first.includes("\r")).toBe(false);
    expect(first.endsWith("\n")).toBe(true);
    expect(first.split("\n")[0].startsWith("version;sheet;source_row;")).toBe(true);
  });
});

describe("T3 · cronograma USD de Contabilidad", () => {
  const csv = "cot;cliente;honorario_usd_con_iva;mes;cuota_usd\n2026.11.139;Cia. Minera Colquiri S.A.;8620.69;OCT;4310.35\n2026.11.139;Cia. Minera Colquiri S.A.;8620.69;ENE;4310.34\n";
  it("lo agrupa por COT y numera las cuotas", () => {
    const schedule = parseUsdSchedule(csv).get("2026.11.139")!;
    expect(schedule.feeUsd).toBe("8620.69");
    expect(schedule.installments).toEqual([{ number: 1, month: "OCT", amountUsd: "4310.35" }, { number: 2, month: "ENE", amountUsd: "4310.34" }]);
  });
  it("rechaza cabecera, COT, importes o honorarios inconsistentes", () => {
    expect(() => parseUsdSchedule("a;b\n1;2")).toThrow(/cabecera/);
    expect(() => parseUsdSchedule(csv.replace("2026.11.139;Cia. Minera Colquiri S.A.;8620.69;OCT", "139;Cia;8620.69;OCT"))).toThrow(/COT inválido/);
    expect(() => parseUsdSchedule(csv.replace("4310.35", "4310.355"))).toThrow(/importe inválido/);
    expect(() => parseUsdSchedule(csv.replace("8620.69;ENE", "8620.70;ENE"))).toThrow(/inconsistente/);
  });
});

// Comprobación contra el libro real. bugs/ está en .gitignore: sin el archivo, se omite.
const REAL = join(process.cwd(), "bugs/plan_pagos/evidencia/Consulta_Contabilidad_Pelaez_JCA_1_respondida_20261119.xlsx");
const REAL_SHA = "e180a93b7773c5629bcc6e4788394976dd911fd729d21697774ecf9adca9bbb0";
describe.skipIf(!existsSync(REAL))("T3 · libro real de Contabilidad (BASE actualizada del 19/11)", { timeout: 120_000 }, () => {
  it("se extrae sin hallazgos y con los conteos de la BASE: 214 cuotas, 71 OT, 76 OK, 11 POR COBRAR, 4 RETENCIONES, 123 PENDIENTE", async () => {
    const { workbook, sha256 } = await loadWorkbook(REAL, { expectedSha256: REAL_SHA });
    expect(sha256).toBe(REAL_SHA);
    const result = extractBase(workbook, { expectedRowCount: 214, expectedOtCount: 71 });
    expect(result.issues).toEqual([]);
    const count = (predicate: (row: Record<string, unknown>) => boolean) => result.rows.filter(predicate).length;
    expect(count((r) => r.status === "Completed" && r.retention === 0)).toBe(76);
    expect(count((r) => r.status === "Invoiced")).toBe(11);
    expect(count((r) => r.retention === 1)).toBe(4);
    expect(count((r) => r.status === "Pending")).toBe(123);
    // 21 pendientes sin mes + la 3.ª cuota de la 020, que Contabilidad añadió sin proyección propia.
    const noMonth = result.rows.filter((r) => r.status === "Pending" && r.projection_month === "");
    expect(noMonth).toHaveLength(22);
    expect(noMonth.map((r) => r.source_row)).toContain(187);
    // La 020 se dividió: 3 cuotas desde la fila 185. 128 es una OT con dos servicios (filas 19 a 24).
    expect(buildAnchors(result.rows).rowAnchors["2027.21.020"]).toBe(185);
    expect(buildAnchors(result.rows).rowsPerOt["2026.11.128"]).toBe(6);
    // 015: la proyección de julio (Bs 13.080) no es una cuota; manda la de mayo.
    expect(result.rows.find((r) => r.source_row === 192)).toMatchObject({ projection_month: "2027-05" });
  });
});
