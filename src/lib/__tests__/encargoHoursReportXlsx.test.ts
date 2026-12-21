import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import {
  buildHoursReportModel,
  buildReportFileName,
  createHoursReportBuffer,
  type HoursExportEntry,
  type HoursExportPayload,
  type ReportT,
} from "@/lib/encargoHoursReportXlsx";

// Reporte Excel del detalle de horas (espejo de bugs/consultas/horas_grupo_ganadero/
// generar_reporte.mjs): modelo puro + libro ExcelJS. El libro se relee y cada fórmula se
// recalcula con un evaluador mínimo para comprobar que lo que Excel recalcule al abrir
// (`fullCalcOnLoad`) coincide con los valores del modelo, incluido el socio del encargo y el SQR.

// Traducción de prueba: «clave» o «clave(var=valor,…)».
const t: ReportT = (key, vars) =>
  vars && Object.keys(vars).length ? `${key}(${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(",")})` : key;

function entry(o: Partial<HoursExportEntry> & { time_id: string; staff_name: string }): HoursExportEntry {
  return {
    date_worked: "2026-09-07",
    week_start: "2026-09-07",
    staff_id: `id-${o.staff_name}`,
    category_name: "Asistente",
    category_display_order: 8,
    own_category_name: "Asistente",
    is_partner_exec: false,
    is_sqr: false,
    activity_id: "act-3",
    activity_code: "AUD-A3",
    activity_description: "Ejecución",
    hours: 8,
    state: "approved",
    reviewed_by_name: "Carmen Ríos T",
    reviewed_at: "2026-09-22",
    ...o,
  };
}

const PAYLOAD: HoursExportPayload = {
  meta: {
    engagement_id: "eng-1",
    engagement_code: "2026.999.001",
    engagement_name: "Audit Engagements Regulados Nuevos",
    client_legal_name: "BANCO EJEMPLO S.A. - BEJSA",
    client_short_name: "Banco Ejemplo",
    partner_name: "Mario Ibáñez Quispe",
    manager_name: "Carmen Ríos T",
    start_date: "2026-08-15",
    end_date: "2027-09-30",
    generated_at: "2026-12-16 00:09",
    period_start: "2025-11-05",
    period_end: "2026-12-20",
    budget_status: "approved",
    cumulative_from: "2026-08-15",
    cumulative_through: "2026-12-20",
  },
  categories: [
    { category_id: "c-asi", category_name: "Asistente", display_order: 8, budget_hours: 970 },
    { category_id: "c-soc", category_name: "Socio", display_order: 1, budget_hours: 80 },
    { category_id: "c-ger", category_name: "Gerente", display_order: 4, budget_hours: 200 },
    { category_id: "c-sqr", category_name: "SQR", display_order: 2, budget_hours: 10 },
    { category_id: "c-dir", category_name: "Director", display_order: 3, budget_hours: 0 },
  ],
  entries: [
    // Socio del encargo: es Director, se cuenta en Socio.
    entry({ time_id: "t1", staff_name: "Mario Ibáñez Quispe", category_name: "Socio", category_display_order: 1, own_category_name: "Director", is_partner_exec: true, hours: 30, date_worked: "2026-09-10" }),
    entry({ time_id: "t2", staff_name: "Mario Ibáñez Quispe", category_name: "Socio", category_display_order: 1, own_category_name: "Director", is_partner_exec: true, hours: 2, state: "pending", reviewed_by_name: null, reviewed_at: null, date_worked: "2026-10-01" }),
    entry({ time_id: "t3", staff_name: "Mario Ibáñez Quispe", category_name: "Socio", category_display_order: 1, own_category_name: "Director", is_partner_exec: true, hours: 1.5, state: "rejected", date_worked: "2026-10-02" }),
    // SQR: es Gerente en su ficha pero en este encargo cuenta como SQR.
    entry({ time_id: "t4", staff_name: "Víctor Salas", category_name: "SQR", category_display_order: 2, own_category_name: "Gerente", is_sqr: true, hours: 4, date_worked: "2026-09-15" }),
    entry({ time_id: "t5", staff_name: "Carmen Ríos T", category_name: "Gerente", category_display_order: 4, own_category_name: "Gerente", hours: 53, date_worked: "2026-09-20" }),
    entry({ time_id: "t6", staff_name: "Carmen Ríos T", category_name: "Gerente", category_display_order: 4, own_category_name: "Gerente", hours: 13, state: "pending", reviewed_by_name: null, reviewed_at: null, date_worked: "2026-12-01" }),
    entry({ time_id: "t7", staff_name: "Camila Torres Soto", hours: 8, date_worked: "2026-12-17" }),
    entry({ time_id: "t8", staff_name: "Camila Torres Soto", hours: 4, state: "rejected", date_worked: "2026-09-08" }),
    // Categoría con horas y sin presupuesto.
    entry({ time_id: "t9", staff_name: "Rosa Vargas Peña", category_name: "Senior - Especialista Tax", category_display_order: 14, own_category_name: "Senior - Especialista Tax", hours: 3, date_worked: "2026-09-30" }),
  ],
};

describe("buildReportFileName", () => {
  const meta = PAYLOAD.meta;
  it("AAAAMMDD_código_nombreCorto.xlsx con la fecha de creación en La Paz", () => {
    expect(buildReportFileName(meta)).toBe("20261216_2026.999.001_Banco_Ejemplo.xlsx");
  });
  it("sin nombre corto usa la razón social, sin caracteres inválidos ni espacios", () => {
    expect(buildReportFileName({ ...meta, client_short_name: null })).toBe("20261216_2026.999.001_BANCO_EJEMPLO_S.A._-_BEJSA.xlsx");
    expect(buildReportFileName({ ...meta, client_short_name: "  " })).toContain("BANCO_EJEMPLO");
  });
  it("sanea caracteres no válidos en nombres de archivo", () => {
    const name = buildReportFileName({ ...meta, client_short_name: 'Gana/Valores: "Bolsa"?*<>|' });
    expect(name).toBe("20261216_2026.999.001_GanaValores_Bolsa.xlsx");
    expect(name).not.toMatch(/[\\/:*?"<>|\s]/);
  });
});

describe("buildHoursReportModel", () => {
  const model = buildHoursReportModel(PAYLOAD, t, "es");

  it("encabezado: título, código, equipo, vigencia, fecha de corte y cobertura completa", () => {
    expect(model.title).toBe("title(client=BANCO EJEMPLO S.A. - BEJSA)");
    expect(model.codeLine).toBe("engagementCode(code=2026.999.001)");
    expect(model.teamLine).toBe("team(partner=Mario Ibáñez Quispe,manager=Carmen Ríos T)");
    expect(model.coverageLine).toBe(
      "coverage(start=15/08/2026,end=30/09/2027,generated=16/12/2026 00:09,scope=scopeFull)",
    );
    expect(model.sheetName).toBe("2026.999.001 Banco Ejemplo");
    expect(model.fileName).toBe("20261216_2026.999.001_Banco_Ejemplo.xlsx");
  });

  it("cobertura = rango consultado cuando no abarca desde el inicio hasta hoy", () => {
    const partial = buildHoursReportModel(
      { ...PAYLOAD, meta: { ...PAYLOAD.meta, period_start: "2026-10-01", period_end: "2026-12-20" } },
      t,
      "es",
    );
    expect(partial.coverageLine).toContain("scope=scopePeriod(start=01/10/2026,end=20/12/2026)");
    const past = buildHoursReportModel(
      { ...PAYLOAD, meta: { ...PAYLOAD.meta, period_start: "2025-11-05", period_end: "2026-11-15" } },
      t,
      "es",
    );
    expect(past.coverageLine).toContain("scopePeriod");
  });

  it("categorías en el orden del desglose; con presupuesto o con horas; sin las de 0 presupuesto y 0 horas", () => {
    expect(model.categories.map((c) => c.name)).toEqual([
      "Socio",
      "SQR",
      "Gerente",
      "Asistente",
      "Senior - Especialista Tax",
    ]);
  });

  it("el socio del encargo (Director) se cuenta en Socio y el SQR en SQR, con observación", () => {
    const [socio, sqr, gerente, asistente, esp] = model.categories;
    expect(socio).toMatchObject({ budget: 80, approved: 30, pending: 2, executed: 32, balance: 48, rejected: 1.5, people: 1, highlight: true });
    expect(socio.note).toBe("observationPartner(hours=32,person=Mario Ibáñez Quispe,own=Director)");
    expect(sqr).toMatchObject({ budget: 10, executed: 4, people: 1, highlight: true });
    expect(sqr.note).toContain("observationSqr(hours=4,person=Víctor Salas,own=Gerente)");
    expect(gerente).toMatchObject({ budget: 200, approved: 53, pending: 13, executed: 66, highlight: false, note: null });
    expect(asistente).toMatchObject({ approved: 8, rejected: 4, executed: 8 });
    expect(esp).toMatchObject({ budget: 0, executed: 3, consumption: null, highlight: true });
  });

  it("los totales de la tabla por categoría suman exactamente las cargas (rechazadas aparte)", () => {
    const sum = (state: string) =>
      PAYLOAD.entries.filter((e) => e.state === state).reduce((s, e) => Math.round((s + e.hours) * 100) / 100, 0);
    expect(model.categoryTotals).toMatchObject({
      approved: sum("approved"),
      pending: sum("pending"),
      rejected: sum("rejected"),
      executed: sum("approved") + sum("pending"),
      budget: 1260,
    });
    expect(model.categoryTotals.balance).toBe(1260 - model.categoryTotals.executed);
    expect(model.peopleTotals).toMatchObject({ approved: sum("approved"), pending: sum("pending"), executed: sum("approved") + sum("pending") });
  });

  it("horas por persona con su categoría PROPIA, ordenadas por categoría y nombre, con % y fechas", () => {
    expect(model.people.map((p) => [p.name, p.ownCategory])).toEqual([
      ["Mario Ibáñez Quispe", "Director"],
      ["Carmen Ríos T", "Gerente"],
      ["Víctor Salas", "Gerente"],
      ["Camila Torres Soto", "Asistente"],
      ["Rosa Vargas Peña", "Senior - Especialista Tax"],
    ]);
    const rafael = model.people[0];
    expect(rafael).toMatchObject({ executed: 32, rejected: 1.5, first: "2026-09-10", last: "2026-10-02" });
    expect(model.people.reduce((s, p) => s + p.pct, 0)).toBeCloseTo(1, 10);
  });

  it("notas: definiciones, guardadas, socio, SQR, categorías sin presupuesto y horas con fecha de corte", () => {
    expect(model.notes).toEqual([
      "noteDefinitions(date=20/12/2026)",
      "noteSaved",
      "noteMovedPartner(person=Mario Ibáñez Quispe,own=Director,target=Socio)",
      "noteMovedSqr(person=Víctor Salas,own=Gerente,target=SQR)",
      "noteNoBudget(categories=Senior - Especialista Tax)",
      "noteFuture(hours=8,dates=17/12/2026,people=Camila Torres Soto)",
    ]);
  });

  it("detalle por semana; dentro de cada semana agrupado por categoría (orden del desglose), nombre y fecha", () => {
    expect(model.detail).toHaveLength(PAYLOAD.entries.length);
    // Todas las cargas del fixture son de la misma semana: Director, Gerente (por nombre), Asistente, especialista.
    expect(model.detail.map((d) => [d.category, d.person, d.date])).toEqual([
      ["Director", "Mario Ibáñez Quispe", "2026-09-10"],
      ["Director", "Mario Ibáñez Quispe", "2026-10-01"],
      ["Director", "Mario Ibáñez Quispe", "2026-10-02"],
      ["Gerente", "Carmen Ríos T", expect.any(String)],
      ["Gerente", "Carmen Ríos T", expect.any(String)],
      ["Gerente", "Víctor Salas", "2026-09-15"],
      ["Asistente", "Camila Torres Soto", "2026-09-08"],
      ["Asistente", "Camila Torres Soto", "2026-12-17"],
      ["Senior - Especialista Tax", "Rosa Vargas Peña", "2026-09-30"],
    ]);
    const t1 = model.detail.find((d) => d.date === "2026-09-10")!;
    expect(t1).toMatchObject({ category: "Director", stateLabel: "stateApproved", reviewedBy: "Carmen Ríos T", reviewedAt: "2026-09-22" });
  });

  it("las semanas van en orden cronológico y la categoría/nombre solo ordenan dentro de cada semana", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        entries: [
          entry({ time_id: "w2a", staff_name: "Ana Zapata", week_start: "2026-09-14", date_worked: "2026-09-14", category_name: "Socio", category_display_order: 1, own_category_name: "Socio" }),
          entry({ time_id: "w1a", staff_name: "Zoe Alvarez", week_start: "2026-09-07", date_worked: "2026-09-09" }),
          entry({ time_id: "w1b", staff_name: "Beto Soria", week_start: "2026-09-07", date_worked: "2026-09-08" }),
          entry({ time_id: "w1c", staff_name: "Carlos Gil", week_start: "2026-09-07", date_worked: "2026-09-07", category_name: "Gerente", category_display_order: 4, own_category_name: "Gerente" }),
        ],
      },
      t,
      "es",
    );
    expect(m.detail.map((d) => d.person)).toEqual(["Carlos Gil", "Beto Soria", "Zoe Alvarez", "Ana Zapata"]);
  });

  it("sin cargas ni presupuesto: modelo vacío sin romper", () => {
    const empty = buildHoursReportModel({ ...PAYLOAD, categories: [], entries: [] }, t, "es");
    expect(empty.categories).toEqual([]);
    expect(empty.people).toEqual([]);
    expect(empty.categoryTotals).toMatchObject({ budget: 0, executed: 0, consumption: null });
  });
});

describe("buildHoursReportModel — revisión 1 (MF-01, MF-03, MF-04, MF-05, SF-04)", () => {
  it("MF-01: dos personas con el mismo nombre no se fusionan (se agrupan por staff_id)", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        entries: [
          entry({ time_id: "h1", staff_id: "id-a", staff_name: "Juan Pérez", staff_short_name: "JPEREZ-A", category_name: "Socio", category_display_order: 1, own_category_name: "Director", is_partner_exec: true, hours: 10 }),
          entry({ time_id: "h2", staff_id: "id-b", staff_name: "Juan Pérez", staff_short_name: "JPEREZ-B", hours: 6, state: "pending" }),
          entry({ time_id: "h3", staff_id: "id-b", staff_name: "Juan Pérez", staff_short_name: "JPEREZ-B", hours: 2, date_worked: "2026-09-08" }),
        ],
      },
      t,
      "es",
    );
    expect(m.people).toHaveLength(2);
    expect(new Set(m.people.map((p) => p.name)).size).toBe(2);
    const socio = m.categories.find((c) => c.name === "Socio")!;
    const asistente = m.categories.find((c) => c.name === "Asistente")!;
    expect(socio).toMatchObject({ approved: 10, executed: 10, people: 1 });
    expect(asistente).toMatchObject({ approved: 2, pending: 6, executed: 8, people: 1 });
    expect(m.moved.map((x) => x.name)).toEqual(["Juan Pérez (JPEREZ-A)"]);
    // El detalle usa los mismos rótulos distintos que la tabla por persona.
    expect(new Set(m.detail.map((d) => d.person))).toEqual(new Set(m.people.map((p) => p.name)));
  });

  it("R5-01: nombres que solo difieren en mayúsculas son homónimos para Excel: las etiquetas son únicas sin distinguir mayúsculas", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        entries: [
          entry({ time_id: "c1", staff_id: "id-a", staff_name: "Ana Soto", staff_short_name: "ASOTO-A", hours: 1 }),
          entry({ time_id: "c2", staff_id: "id-b", staff_name: "ana soto", staff_short_name: "ASOTO-B", hours: 2 }),
        ],
      },
      t,
      "es",
    );
    const keys = m.people.map((p) => p.name.toLocaleLowerCase());
    expect(new Set(keys).size).toBe(2);
    // El detalle usa las mismas etiquetas que la tabla por persona.
    expect(new Set(m.detail.map((d) => d.person.toLocaleLowerCase()))).toEqual(new Set(keys));
  });

  it("MF-01: homónimos sin nombre corto ni categoría distinta reciben un número", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        entries: [
          entry({ time_id: "k1", staff_id: "id-a", staff_name: "Ana Soto", hours: 1 }),
          entry({ time_id: "k2", staff_id: "id-b", staff_name: "Ana Soto", hours: 2 }),
        ],
      },
      t,
      "es",
    );
    expect(new Set(m.people.map((p) => p.name)).size).toBe(2);
  });

  it("MF-03: cada fila del detalle trae su semana fiscal (07/12/2026 = semana 11, FY 2027)", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        entries: [
          entry({ time_id: "f1", staff_name: "Ana Soto", week_start: "2026-12-07", date_worked: "2026-12-09" }),
          entry({ time_id: "f2", staff_name: "Ana Soto", week_start: "2026-12-14", date_worked: "2026-12-14" }),
        ],
      },
      t,
      "es",
    );
    expect(m.detail.map((d) => d.fiscalWeek)).toEqual([
      "weekLabel(week=11,fiscalYear=2027,start=07/12/2026,end=13/12/2026)",
      "weekLabel(week=12,fiscalYear=2027,start=14/12/2026,end=20/12/2026)",
    ]);
    expect(m.labels.fiscalWeek).toBe("fiscalWeek");
  });

  it("MF-04: sin presupuesto aprobado vigente no hay saldo, consumo ni sobregiro; las horas se muestran", () => {
    const m = buildHoursReportModel({ ...PAYLOAD, meta: { ...PAYLOAD.meta, budget_status: "none" }, categories: PAYLOAD.categories.map((c) => ({ ...c, budget_hours: 0 })) }, t, "es");
    expect(m.hasBudget).toBe(false);
    expect(m.categories.every((c) => c.balance === null && c.consumption === null)).toBe(true);
    // Sin sobregiro: solo se resaltan las filas con traslado (socio/SQR).
    expect(m.categories.filter((c) => c.highlight).map((c) => c.name)).toEqual(["Socio", "SQR"]);
    expect(m.categoryTotals).toMatchObject({ balance: null, consumption: null });
    expect(m.categoryTotals.executed).toBeGreaterThan(0);
    expect(m.notes).toContain("noteNoApprovedBudget");
    expect(m.notes.some((n) => n.startsWith("noteNoBudget"))).toBe(false);
  });

  it("MF-05: el saldo y el consumo son contra lo ACUMULADO, no contra las horas exportadas (1.000 / 950 / 150)", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        categories: [{ category_id: "c-asi", category_name: "Asistente", display_order: 8, budget_hours: 1000, cumulative_hours: 950 }],
        entries: [entry({ time_id: "p1", staff_name: "Ana Soto", hours: 150 })],
      },
      t,
      "es",
    );
    expect(m.categories).toHaveLength(1);
    expect(m.categories[0]).toMatchObject({ budget: 1000, executed: 150, cumulative: 950, balance: 50, consumption: 0.95, highlight: false });
    expect(m.categoryTotals).toMatchObject({ executed: 150, cumulative: 950, balance: 50, consumption: 0.95 });
  });

  it("MF-05: una categoría sin horas en el rango pero con acumulado aparece con su saldo", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        categories: [
          { category_id: "c-asi", category_name: "Asistente", display_order: 8, budget_hours: 0, cumulative_hours: 12 },
        ],
        entries: [],
      },
      t,
      "es",
    );
    expect(m.categories.map((c) => c.name)).toEqual(["Asistente"]);
    expect(m.categories[0]).toMatchObject({ executed: 0, cumulative: 12, balance: -12 });
  });

  it("R2-01: las horas sin clasificar (category_name null) caen en UNA sola fila con su acumulado, sin contarse dos veces", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        categories: [
          { category_id: null, category_name: null as unknown as string, display_order: null, budget_hours: 0, cumulative_hours: 20 },
        ],
        entries: [
          entry({ time_id: "u1", staff_name: "Ana Soto", category_name: null, category_display_order: null, own_category_name: null, hours: 5 }),
        ],
      },
      t,
      "es",
    );
    expect(m.categories.map((c) => c.name)).toEqual(["—"]);
    expect(m.categories[0]).toMatchObject({ executed: 5, cumulative: 20, balance: -20 });
    expect(m.categoryTotals).toMatchObject({ executed: 5, cumulative: 20 });
  });

  it("R3-01: un re-mapeo de categoría entre prácticas NO se rotula «socio del encargo» (ni SQR)", () => {
    const m = buildHoursReportModel({
      ...PAYLOAD,
      entries: [
        // Re-mapeo por equivalencia de categoría entre prácticas: ni socio del encargo ni SQR.
        entry({ time_id: "r1", staff_id: "id-r", staff_name: "Ana Soto", category_name: "Semi-Senior", category_display_order: 7, own_category_name: "Semi Senior", hours: 6 }),
        entry({ time_id: "r2", staff_id: "id-s", staff_name: "Beto Soria", category_name: "Semi-Senior", category_display_order: 7, own_category_name: "Semi-Senior", hours: 4 }),
      ],
    }, t, "es");
    expect(m.moved).toEqual([{ name: "Ana Soto", own: "Semi Senior", target: "Semi-Senior", role: "remap", hours: 6 }]);
    expect(m.notes).toContain("noteMovedRemap(person=Ana Soto,own=Semi Senior,target=Semi-Senior)");
    expect(m.notes.some((n) => n.startsWith("noteMovedPartner") || n.startsWith("noteMovedSqr"))).toBe(false);
    const row = m.categories.find((c) => c.name === "Semi-Senior")!;
    expect(row.note).toBe("observationRemap(hours=6,person=Ana Soto,own=Semi Senior)");
    expect(row).toMatchObject({ executed: 10 });
  });

  it("SF-04: solo las fechas ESTRICTAMENTE posteriores al día de generación se avisan como anticipadas", () => {
    const m = buildHoursReportModel(
      {
        ...PAYLOAD,
        entries: [
          entry({ time_id: "d0", staff_name: "Ana Soto", date_worked: "2026-12-15", hours: 1 }),
          entry({ time_id: "d1", staff_name: "Ana Soto", date_worked: "2026-12-16", hours: 2 }),
          entry({ time_id: "d2", staff_name: "Ana Soto", date_worked: "2026-12-17", hours: 4 }),
        ],
      },
      t,
      "es",
    );
    const future = m.notes.filter((n) => n.startsWith("noteFuture"));
    expect(future).toEqual(["noteFuture(hours=4,dates=17/12/2026,people=Ana Soto)"]);
  });
});

// ── Evaluador mínimo de las fórmulas que escribe el reporte ───────────────────────────────

type Val = number | string | boolean | null;

function evaluateWorkbookFormulas(ws: ExcelJS.Worksheet): { checked: number; mismatches: string[] } {
  const cache = new Map<string, Val>();
  const col = (s: string) => s.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const rawOf = (addr: string): Val => {
    const cell = ws.getCell(addr);
    const v = cell.value as unknown;
    if (v && typeof v === "object" && "formula" in (v as object)) {
      if (!cache.has(addr)) cache.set(addr, evalFormula((v as { formula: string }).formula));
      return cache.get(addr) ?? null;
    }
    if (v instanceof Date) return Math.round(v.getTime() / 86400000) + 25569;
    return (v as Val) ?? null;
  };
  const rangeOf = (a: string, b: string): Val[] => {
    const [, c1, r1] = /^\$?([A-Z]+)\$?(\d+)$/.exec(a)!;
    const [, c2, r2] = /^\$?([A-Z]+)\$?(\d+)$/.exec(b)!;
    const out: Val[] = [];
    for (let r = Math.min(+r1, +r2); r <= Math.max(+r1, +r2); r++)
      for (let c = Math.min(col(c1), col(c2)); c <= Math.max(col(c1), col(c2)); c++) {
        let letters = "";
        for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
        out.push(rawOf(`${letters}${r}`));
      }
    return out;
  };
  const matches = (value: Val, criterion: Val): boolean => {
    let op = "=";
    let operand: Val = criterion;
    if (typeof criterion === "string") {
      const m = /^(<>|>=|<=|>|<|=)(.*)$/.exec(criterion);
      if (m) {
        op = m[1];
        operand = m[2] !== "" && !Number.isNaN(Number(m[2])) ? Number(m[2]) : m[2];
      }
    }
    const a = typeof value === "string" ? value.toLowerCase() : value;
    const b = typeof operand === "string" ? operand.toLowerCase() : operand;
    switch (op) {
      case "<>": return a !== b;
      case ">": return typeof a === "number" && typeof b === "number" && a > b;
      case "<": return typeof a === "number" && typeof b === "number" && a < b;
      case ">=": return typeof a === "number" && typeof b === "number" && a >= b;
      case "<=": return typeof a === "number" && typeof b === "number" && a <= b;
      default: return a === b;
    }
  };
  const picks = (args: Val[][], from: number): boolean[] => {
    const n = args[0].length;
    const ok = Array<boolean>(n).fill(true);
    for (let i = from; i < args.length; i += 2) {
      const range = args[i];
      const crit = args[i + 1][0];
      for (let k = 0; k < n; k++) ok[k] = ok[k] && matches(range[k], crit);
    }
    return ok;
  };

  function evalFormula(src: string): Val {
    const tokens: string[] = [];
    const re = /\s*(\d+(?:\.\d+)?|"(?:[^"]|"")*"|(?:_xlfn\.)?[A-Z]+\(|\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?|<>|>=|<=|[=<>&+\-*/(),])/gy;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) tokens.push(m[1]);
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const num = (v: Val) => (typeof v === "number" ? v : v === null ? 0 : Number(v));

    function expr(): Val { return cmp(); }
    function cmp(): Val {
      let left = concat();
      while (["=", "<>", ">", "<", ">=", "<="].includes(peek())) {
        const op = next();
        const right = concat();
        const l = typeof left === "string" ? left.toLowerCase() : left;
        const r = typeof right === "string" ? right.toLowerCase() : right;
        left = op === "=" ? l === r : op === "<>" ? l !== r : op === ">" ? num(l) > num(r) : op === "<" ? num(l) < num(r) : op === ">=" ? num(l) >= num(r) : num(l) <= num(r);
      }
      return left;
    }
    function concat(): Val {
      let left = add();
      while (peek() === "&") { next(); left = `${left ?? ""}${add() ?? ""}`; }
      return left;
    }
    function add(): Val {
      let left = mul();
      while (peek() === "+" || peek() === "-") { const op = next(); const r = mul(); left = op === "+" ? num(left) + num(r) : num(left) - num(r); }
      return left;
    }
    function mul(): Val {
      let left = unary();
      while (peek() === "*" || peek() === "/") { const op = next(); const r = unary(); left = op === "*" ? num(left) * num(r) : num(left) / num(r); }
      return left;
    }
    function unary(): Val {
      if (peek() === "-") { next(); return -num(unary()); }
      return primary();
    }
    function primary(): Val {
      const tok = next();
      if (/^\d/.test(tok)) return Number(tok);
      if (tok.startsWith('"')) return tok.slice(1, -1).replace(/""/g, '"');
      if (tok === "(") { const v = expr(); next(); return v; }
      if (tok.endsWith("(")) {
        const fn = tok.replace("_xlfn.", "").slice(0, -1);
        const args: Val[][] = [];
        while (peek() !== ")") {
          args.push(argument());
          if (peek() === ",") next();
        }
        next();
        return call(fn, args);
      }
      return rawOf(tok.replace(/\$/g, ""));
    }
    function argument(): Val[] {
      if (/^\$?[A-Z]+\$?\d+:/.test(peek() ?? "")) { const [a, b] = next().split(":"); return rangeOf(a, b); }
      return [expr()];
    }
    function call(fn: string, args: Val[][]): Val {
      const flat = (i: number) => args[i];
      switch (fn) {
        case "SUM": return args.flat().reduce<number>((s, v) => s + (typeof v === "number" ? v : 0), 0);
        case "ROUND": return Math.round(num(args[0][0]) * 100) / 100;
        case "IF": return args[0][0] ? args[1][0] : args[2][0];
        case "SUMIFS": { const ok = picks(args.slice(1), 0); return flat(0).reduce<number>((s, v, k) => s + (ok[k] ? num(v) : 0), 0); }
        case "COUNTIFS": return picks(args, 0).filter(Boolean).length;
        case "MINIFS": { const ok = picks(args.slice(1), 0); const xs = flat(0).filter((_, k) => ok[k]).map(num); return xs.length ? Math.min(...xs) : 0; }
        case "MAXIFS": { const ok = picks(args.slice(1), 0); const xs = flat(0).filter((_, k) => ok[k]).map(num); return xs.length ? Math.max(...xs) : 0; }
        default: throw new Error(`función no soportada: ${fn}`);
      }
    }
    return expr();
  }

  let checked = 0;
  const mismatches: string[] = [];
  ws.eachRow((row) =>
    row.eachCell((cell) => {
      const v = cell.value as unknown;
      if (!v || typeof v !== "object" || !("formula" in (v as object))) return;
      checked++;
      // ExcelJS devuelve undefined para un resultado 0 y Date para celdas con formato de fecha.
      let expected = (v as { result: Val | Date | undefined }).result;
      if (expected instanceof Date) expected = Math.round(expected.getTime() / 86400000) + 25569;
      if (expected === undefined) expected = 0;
      const got = rawOf(cell.address);
      const same =
        typeof expected === "number" && typeof got === "number"
          ? Math.abs(expected - got) < 1e-9
          : expected === got;
      if (!same) mismatches.push(`${cell.address}: ${(v as { formula: string }).formula} => ${String(got)} (resultado escrito ${String(expected)})`);
    }),
  );
  return { checked, mismatches };
}

describe("createHoursReportBuffer", () => {
  async function load(payload: HoursExportPayload) {
    const model = buildHoursReportModel(payload, t, "es");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await createHoursReportBuffer(model));
    return { model, wb, ws: wb.worksheets[0] };
  }

  it("una sola hoja con el nombre «código cliente», encabezado, indicadores y encabezados de las tablas", async () => {
    const { model, wb, ws } = await load(PAYLOAD);
    expect(wb.worksheets).toHaveLength(1);
    expect(ws.name).toBe("2026.999.001 Banco Ejemplo");
    expect(ws.getCell("A1").value).toBe(model.title);
    expect(ws.getCell("A2").value).toBe(model.codeLine);
    expect(ws.getCell("A3").value).toBe(model.teamLine);
    expect(ws.getCell("A4").value).toBe(model.coverageLine);
    expect(["A5", "B5", "C5", "D5", "E5", "F5", "G5"].map((a) => ws.getCell(a).value)).toEqual([
      "budget", "executed", "approved", "pending", "balance", "consumption", "rejected",
    ]);
    expect(ws.getCell("A8").value).toBe("sectionCategories");
    expect(Array.from({ length: 11 }, (_, i) => ws.getRow(9).getCell(i + 1).value)).toEqual([
      "category", "peopleWithHours", "budget", "approved", "pending", "executed", "balance", "consumption", "rejected", "observation",
      "cumulative(date=20/12/2026)",
    ]);
    expect(ws.getCell("A10").value).toBe("Socio");
    expect(ws.views[0].showGridLines).toBe(false);
    expect(ws.pageSetup.orientation).toBe("landscape");
  });

  it("detalle con autofiltro sobre su encabezado y una fila por carga", async () => {
    const { model, ws } = await load(PAYLOAD);
    let dH = 0;
    ws.eachRow((row, n) => { if (row.getCell(1).value === "sectionDetail") dH = n + 1; });
    expect(dH).toBeGreaterThan(0);
    expect(ws.getCell(`A${dH}`).value).toBe("person");
    expect(ws.autoFilter).toBe(`A${dH}:J${dH + model.detail.length}`);
    expect(ws.getCell(`I${dH}`).value).toBe("reviewedAt");
    expect(ws.getCell(`J${dH}`).value).toBe("fiscalWeek");
    expect(ws.getCell(`J${dH + 1}`).value).toBe(model.detail[0].fiscalWeek);
    expect(ws.getCell(`F${dH + 1}`).value).toBe(model.detail[0].stateLabel);
    expect(ws.getCell(`G${dH + 1}`).value).toBe(model.detail[0].hours);
    expect(ws.getCell(`C${dH + 1}`).numFmt).toBe("dd/mm/yyyy");
  });

  it("fórmulas SUMIFS/COUNTIFS/MINIFS/MAXIFS con resultado, y notas combinadas A:I", async () => {
    const { ws } = await load(PAYLOAD);
    const f = (a: string) => (ws.getCell(a).value as { formula: string }).formula;
    expect(f("D10")).toContain("SUMIFS($G$");
    // Socio recibe las horas del socio del encargo (Director); Gerente cede las del SQR.
    expect(f("D10")).toMatch(/\+SUMIFS\(\$G\$\d+:\$G\$\d+,\$A\$\d+:\$A\$\d+,\$A\$\d+,/);
    expect(f("D12")).toContain(`"<>"&$A$`); // fila Gerente: excluye al SQR (Gerente en su ficha)
    expect(f("B10")).toContain("COUNTIFS(");
    const people0 = 10 + 5 + 4; // c0 + categorías + total + 3
    expect(f(`G${people0}`)).toContain("_xlfn.MINIFS(");
    expect(f(`H${people0}`)).toContain("_xlfn.MAXIFS(");
    expect((ws.getCell("A6").value as { result: number }).result).toBe(1260);
    const merged = Object.keys((ws as unknown as { _merges: Record<string, unknown> })._merges);
    expect(merged.length).toBeGreaterThanOrEqual(6);
  });

  it("recalcular cada fórmula con los datos del detalle da exactamente los valores del modelo", async () => {
    const { ws } = await load(PAYLOAD);
    const { checked, mismatches } = evaluateWorkbookFormulas(ws);
    expect(checked).toBeGreaterThan(60);
    expect(mismatches).toEqual([]);
  });

  it("también cuando el socio es de categoría Socio (sin traslado) y no hay SQR", async () => {
    const payload: HoursExportPayload = {
      ...PAYLOAD,
      entries: PAYLOAD.entries
        .filter((e) => !e.is_sqr)
        .map((e) => (e.is_partner_exec ? { ...e, own_category_name: "Socio" } : e)),
    };
    const { model, ws } = await load(payload);
    expect(model.moved).toEqual([]);
    const { mismatches } = evaluateWorkbookFormulas(ws);
    expect(mismatches).toEqual([]);
  });

  it("MF-05: con exportación parcial, saldo y consumo salen de la columna de acumuladas y las fórmulas cuadran", async () => {
    const { model, ws } = await load({
      ...PAYLOAD,
      categories: [{ category_id: "c-asi", category_name: "Asistente", display_order: 8, budget_hours: 1000, cumulative_hours: 950 }],
      entries: [entry({ time_id: "p1", staff_name: "Ana Soto", hours: 150 })],
    });
    expect(model.categories[0].balance).toBe(50);
    expect(ws.getCell("K10").value).toBe(950);
    expect((ws.getCell("G10").value as { formula: string }).formula).toBe("ROUND(C10-K10,2)");
    const { mismatches } = evaluateWorkbookFormulas(ws);
    expect(mismatches).toEqual([]);
  });

  it("MF-04: sin presupuesto aprobado el libro deja presupuesto, saldo y consumo en «—» y no inventa fórmulas de saldo", async () => {
    const { ws } = await load({ ...PAYLOAD, meta: { ...PAYLOAD.meta, budget_status: "none" }, categories: [] });
    expect(ws.getCell("C10").value).toBe("—");
    expect(ws.getCell("G10").value).toBe("—");
    expect(ws.getCell("H10").value).toBe("—");
    expect((ws.getCell("A6").value as { result: string }).result).toBe("—");
    const { mismatches } = evaluateWorkbookFormulas(ws);
    expect(mismatches).toEqual([]);
  });

  it("MF-01: homónimos con categorías distintas: las fórmulas por persona recalculan igual que el modelo", async () => {
    const { ws } = await load({
      ...PAYLOAD,
      entries: [
        entry({ time_id: "h1", staff_id: "id-a", staff_name: "Juan Pérez", staff_short_name: "JPEREZ-A", category_name: "Socio", category_display_order: 1, own_category_name: "Director", is_partner_exec: true, hours: 10 }),
        entry({ time_id: "h2", staff_id: "id-b", staff_name: "Juan Pérez", staff_short_name: "JPEREZ-B", hours: 6 }),
      ],
    });
    const { checked, mismatches } = evaluateWorkbookFormulas(ws);
    expect(checked).toBeGreaterThan(20);
    expect(mismatches).toEqual([]);
  });

  it("R3-01: con un re-mapeo de categoría las fórmulas siguen ubicando las horas en la categoría de ejecución", async () => {
    const { model, ws } = await load({
      ...PAYLOAD,
      entries: [
        // Re-mapeo por equivalencia de categoría entre prácticas: ni socio del encargo ni SQR.
        entry({ time_id: "r1", staff_id: "id-r", staff_name: "Ana Soto", category_name: "Semi-Senior", category_display_order: 7, own_category_name: "Semi Senior", hours: 6 }),
        entry({ time_id: "r2", staff_id: "id-s", staff_name: "Beto Soria", category_name: "Semi-Senior", category_display_order: 7, own_category_name: "Semi-Senior", hours: 4 }),
      ],
    });
    expect(model.moved[0].role).toBe("remap");
    const { mismatches } = evaluateWorkbookFormulas(ws);
    expect(mismatches).toEqual([]);
  });

  it("R5-01: dos personas que solo difieren en mayúsculas: las fórmulas (sin distinguir mayúsculas, como Excel) recalculan igual que el modelo", async () => {
    const { model, ws } = await load({
      ...PAYLOAD,
      entries: [
        entry({ time_id: "c1", staff_id: "id-a", staff_name: "Ana Soto", staff_short_name: "ASOTO-A", hours: 5 }),
        entry({ time_id: "c2", staff_id: "id-b", staff_name: "ana soto", staff_short_name: "ASOTO-B", hours: 3, category_name: "Gerente", category_display_order: 4, own_category_name: "Gerente" }),
      ],
    });
    expect(model.people.map((p) => [p.executed])).toEqual(expect.arrayContaining([[5], [3]]));
    const { mismatches } = evaluateWorkbookFormulas(ws);
    expect(mismatches).toEqual([]);
  });

  it("sin horas ni presupuesto: libro válido sin referencias circulares", async () => {
    const { ws } = await load({ ...PAYLOAD, categories: [], entries: [] });
    const { mismatches } = evaluateWorkbookFormulas(ws);
    expect(mismatches).toEqual([]);
    expect(ws.getCell("A10").value).toBe("total");
    expect(ws.getCell("B10").value).toBe(0);
  });
});
