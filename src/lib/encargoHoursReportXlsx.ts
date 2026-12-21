import type { Worksheet, CellValue } from "exceljs";
import { sumHours } from "@/lib/formatHours";
import { fiscalWeekParts } from "@/lib/fiscalWeekLabel";
import { safeNumber } from "@/lib/queryHelpers";

// Reporte Excel del «Detalle de Horas por Personal» (una hoja, como el reporte de referencia
// bugs/consultas/horas_grupo_ganadero/generar_reporte.mjs). Dos capas:
//   1. `buildHoursReportModel` -- PURA: payload del RPC `engagement_hours_export` + función de
//      traducción -> modelo de filas ya sumadas (categorías, personas, notas, detalle).
//   2. `createHoursReportBuffer` -- escribe el modelo con ExcelJS: mismas secciones, estilos,
//      anchos y fórmulas (SUMIFS/COUNTIFS/MINIFS/MAXIFS) que el generador; cada celda con fórmula
//      lleva también su `result` para verse sin recalcular. `exceljs` se importa dinámicamente:
//      su chunk se descarga solo al pulsar «Exportar Excel».
// Ejecutadas = Aprobadas + Pendientes; las rechazadas se muestran aparte y no suman. La categoría
// de la tabla «Horas por categoría» es la de EJECUCIÓN (socio del encargo -> Socio, SQR -> SQR);
// «Horas por persona» y el detalle usan la categoría PROPIA de la persona.

export type HoursExportState = "approved" | "pending" | "rejected";

export interface HoursExportMeta {
  /** false = el RPC negó el acceso (sin datos); el hook lo trata como error. */
  selected_accessible?: boolean;
  engagement_id: string;
  engagement_code: string | null;
  engagement_name: string | null;
  client_legal_name: string | null;
  client_short_name: string | null;
  partner_name: string | null;
  manager_name: string | null;
  /** Vigencia del encargo. */
  start_date: string | null;
  end_date: string | null;
  /** 'YYYY-MM-DD HH24:MI' en La Paz. */
  generated_at: string;
  period_start: string | null;
  period_end: string | null;
  budget_status: "approved" | "none";
  /** Acumulado del encargo [cumulative_from, cumulative_through] (mismo corte que engagement_overview). */
  cumulative_from?: string | null;
  cumulative_through?: string | null;
}

export interface HoursExportCategory {
  category_id: string | null;
  category_name: string;
  display_order: number | null;
  budget_hours: number;
  /** Ejecutadas (aprobadas + pendientes) acumuladas del encargo en esta categoría; no depende del rango exportado. */
  cumulative_hours?: number;
}

export interface HoursExportEntry {
  time_id: string;
  date_worked: string;
  week_start: string;
  staff_id: string;
  staff_name: string;
  staff_short_name?: string | null;
  /** Categoría de EJECUCIÓN. */
  category_name: string | null;
  category_display_order: number | null;
  /** Categoría propia de la persona. */
  own_category_name: string | null;
  is_partner_exec: boolean;
  is_sqr: boolean;
  activity_id: string | null;
  activity_code: string | null;
  activity_description: string | null;
  hours: number;
  state: HoursExportState;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
}

export interface HoursExportPayload {
  meta: HoursExportMeta;
  categories: HoursExportCategory[];
  entries: HoursExportEntry[];
}

/** Traduce una clave del reporte (sin prefijo) con variables de interpolación. */
export type ReportT = (key: string, vars?: Record<string, string | number>) => string;

export interface MovedPerson {
  name: string;
  own: string;
  target: string;
  /** partner/sqr = asignación real en el encargo; remap = solo equivalencia de categoría entre prácticas. */
  role: "partner" | "sqr" | "remap";
  /** Horas que no son rechazadas. */
  hours: number;
}

export interface ReportCategoryRow {
  name: string;
  people: number;
  budget: number;
  approved: number;
  pending: number;
  executed: number;
  /** Ejecutadas acumuladas del encargo hasta el corte (no solo las del rango exportado). */
  cumulative: number;
  /** Presupuesto − acumuladas; null = sin presupuesto aprobado vigente. */
  balance: number | null;
  /** null = sin presupuesto. */
  consumption: number | null;
  rejected: number;
  note: string | null;
  highlight: boolean;
}

export interface ReportPersonRow {
  name: string;
  ownCategory: string;
  approved: number;
  pending: number;
  executed: number;
  pct: number;
  first: string | null;
  last: string | null;
  rejected: number;
}

export interface ReportDetailRow {
  person: string;
  category: string;
  date: string;
  weekStart: string;
  /** «Semana N · FY AAAA · inicio–fin» (numeración fiscal). */
  fiscalWeek: string;
  activity: string;
  state: HoursExportState;
  stateLabel: string;
  hours: number;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

export interface ReportTotals {
  people: number;
  budget: number;
  approved: number;
  pending: number;
  executed: number;
  cumulative: number;
  balance: number | null;
  consumption: number | null;
  rejected: number;
}

export interface HoursReportLabels {
  budget: string;
  executed: string;
  approved: string;
  pending: string;
  balance: string;
  consumption: string;
  rejected: string;
  sectionCategories: string;
  category: string;
  peopleWithHours: string;
  observation: string;
  noBudget: string;
  sectionPeople: string;
  person: string;
  pctExecuted: string;
  firstDate: string;
  lastDate: string;
  total: string;
  sectionDetail: string;
  date: string;
  weekOf: string;
  fiscalWeek: string;
  /** «Ejecutadas acumuladas al dd/mm/yyyy». */
  cumulative: string;
  noValue: string;
  activity: string;
  state: string;
  hours: string;
  reviewedBy: string;
  reviewedAt: string;
  stateApproved: string;
  statePending: string;
  stateRejected: string;
}

export interface HoursReportModel {
  fileName: string;
  sheetName: string;
  title: string;
  codeLine: string;
  teamLine: string;
  coverageLine: string;
  labels: HoursReportLabels;
  /** false = la OT no tiene presupuesto aprobado vigente: presupuesto, saldo y consumo no se calculan (D51). */
  hasBudget: boolean;
  categories: ReportCategoryRow[];
  categoryTotals: ReportTotals;
  people: ReportPersonRow[];
  peopleTotals: { approved: number; pending: number; executed: number; rejected: number };
  moved: MovedPerson[];
  notes: string[];
  detail: ReportDetailRow[];
}

// Orden de respaldo cuando una categoría no trae `display_order` (catálogo de Auditoría).
const FALLBACK_ORDER = [
  "Socio",
  "SQR",
  "Director",
  "Gerente",
  "Supervisor",
  "Senior",
  "Semi-Senior",
  "Asistente",
  "Pasante",
  "Gerente - Especialista ITA",
  "Senior - Especialista ITA",
  "Asistente - Especialista ITA",
  "Gerente - Especialista Tax",
  "Senior - Especialista Tax",
  "Asistente - Especialista Tax",
];

const NO_VALUE = "—";

/** Claves de traducción de la observación (fila de la categoría) y de la nota según el motivo del traslado. */
const MOVED_KEYS: Record<MovedPerson["role"], { observation: string; note: string }> = {
  partner: { observation: "observationPartner", note: "noteMovedPartner" },
  sqr: { observation: "observationSqr", note: "noteMovedSqr" },
  remap: { observation: "observationRemap", note: "noteMovedRemap" },
};

function dmy(date: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : NO_VALUE;
}

/** 'YYYY-MM-DD HH24:MI' -> 'dd/mm/yyyy HH:MM'. */
function dmyHm(stamp: string | null | undefined): string {
  const s = stamp ?? "";
  const time = /\s(\d{2}:\d{2})/.exec(s)?.[1];
  return time ? `${dmy(s)} ${time}` : dmy(s);
}

/** Parte de un nombre de archivo: sin caracteres inválidos en Windows, espacios -> «_». */
function sanitizeFilePart(value: string): string {
  return value
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");
}

/** `<AAAAMMDD>_<códigoEncargo>_<nombreCortoCliente>.xlsx`. La fecha es la de creación en La Paz
 * (`generated_at`, que fija el servidor); sin nombre corto se usa la razón social. */
export function buildReportFileName(meta: HoursExportMeta): string {
  const stamp = (meta.generated_at ?? "").slice(0, 10).replace(/-/g, "");
  const code = sanitizeFilePart(meta.engagement_code ?? "") || "encargo";
  const client = sanitizeFilePart(meta.client_short_name?.trim() || meta.client_legal_name || "").slice(0, 80);
  return [stamp, code, client].filter(Boolean).join("_") + ".xlsx";
}

/** Nombre de la hoja: «<código> <cliente>», máx. 31 caracteres y sin `[]:*?/\`. */
function buildSheetName(meta: HoursExportMeta): string {
  const raw = `${meta.engagement_code ?? ""} ${meta.client_short_name?.trim() || meta.client_legal_name || ""}`;
  return raw.replace(/[[\]:*?/\\]/g, "").trim().slice(0, 31) || "Horas";
}

function buildLabels(t: ReportT, cumulativeThrough: string): HoursReportLabels {
  const keys: Exclude<keyof HoursReportLabels, "cumulative" | "noValue">[] = [
    "budget", "executed", "approved", "pending", "balance", "consumption", "rejected",
    "sectionCategories", "category", "peopleWithHours", "observation", "noBudget", "sectionPeople",
    "person", "pctExecuted", "firstDate", "lastDate", "total", "sectionDetail", "date", "weekOf",
    "fiscalWeek", "activity", "state", "hours", "reviewedBy", "reviewedAt", "stateApproved",
    "statePending", "stateRejected",
  ];
  return {
    ...(Object.fromEntries(keys.map((k) => [k, t(k)])) as unknown as HoursReportLabels),
    cumulative: t("cumulative", { date: cumulativeThrough }),
    noValue: NO_VALUE,
  };
}

/** Rótulo de la semana fiscal de un lunes (mismo texto que la tarjeta y el diálogo de Staffing). */
function fiscalWeekText(weekStart: string, t: ReportT): string {
  const parts = fiscalWeekParts(weekStart);
  return parts
    ? t("weekLabel", { week: parts.week, fiscalYear: parts.fiscalYear, start: parts.start, end: parts.end })
    : NO_VALUE;
}

/** Arma el modelo del reporte. Función pura: no lee fecha actual ni red. */
export function buildHoursReportModel(payload: HoursExportPayload, t: ReportT, lang: string): HoursReportModel {
  const meta = payload.meta;
  const hasBudget = meta.budget_status !== "none";
  const labels = buildLabels(t, dmy(meta.cumulative_through));
  const cmp = (a: string, b: string) => a.localeCompare(b, lang);
  const stateLabel: Record<HoursExportState, string> = {
    approved: labels.stateApproved,
    pending: labels.statePending,
    rejected: labels.stateRejected,
  };

  // Orden de categorías: display_order del payload y de las horas; si falta, el catálogo base.
  const orderByName = new Map<string, number>();
  for (const c of payload.categories) if (c.display_order != null) orderByName.set(c.category_name, c.display_order);
  for (const e of payload.entries) {
    if (e.category_name && e.category_display_order != null && !orderByName.has(e.category_name)) {
      orderByName.set(e.category_name, e.category_display_order);
    }
  }
  const orderOf = (name: string): number => {
    const known = orderByName.get(name);
    if (known != null) return known;
    const idx = FALLBACK_ORDER.indexOf(name);
    return idx >= 0 ? idx + 1 : 999;
  };
  const byCategory = (a: string, b: string) => orderOf(a) - orderOf(b) || cmp(a, b);

  // Detalle: por semana; dentro de cada semana agrupado por categoría (la que muestra la fila,
  // en el orden del desglose), luego por persona, fecha y actividad.
  const shownCategory = (e: HoursExportEntry) => e.own_category_name ?? e.category_name ?? NO_VALUE;

  // Las personas se identifican por staff_id, no por nombre: dos homónimos no se fusionan. Si un
  // nombre lo llevan varias personas, el rótulo visible se distingue con su nombre corto (o su
  // categoría) y, en último caso, con un número; así los SUMIFS por columna A siguen separándolas.
  // review.md it.5 R5-01: Excel compara el texto de SUMIFS SIN distinguir mayúsculas, así que los
  // nombres y las etiquetas se comparan con `labelKey` («Ana Soto» y «ana soto» son la misma etiqueta).
  const labelKey = (value: string) => value.trim().toLocaleLowerCase();
  const idsByName = new Map<string, Set<string>>();
  const firstEntryById = new Map<string, HoursExportEntry>();
  for (const e of [...payload.entries].sort((a, b) => a.date_worked.localeCompare(b.date_worked))) {
    if (!firstEntryById.has(e.staff_id)) firstEntryById.set(e.staff_id, e);
    const ids = idsByName.get(labelKey(e.staff_name)) ?? new Set<string>();
    ids.add(e.staff_id);
    idsByName.set(labelKey(e.staff_name), ids);
  }
  const labelById = new Map<string, string>();
  const usedLabels = new Set<string>();
  for (const [id, first] of [...firstEntryById.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const homonyms = (idsByName.get(labelKey(first.staff_name))?.size ?? 1) > 1;
    const extra = first.staff_short_name?.trim() || first.own_category_name || first.category_name || "";
    let label = homonyms && extra ? `${first.staff_name} (${extra})` : first.staff_name;
    for (let n = 2; usedLabels.has(labelKey(label)); n++) label = `${first.staff_name} (${extra ? extra + " " : ""}${n})`;
    usedLabels.add(labelKey(label));
    labelById.set(id, label);
  }
  const labelOf = (e: HoursExportEntry) => labelById.get(e.staff_id) ?? e.staff_name;

  const detail: ReportDetailRow[] = [...payload.entries]
    .sort(
      (a, b) =>
        a.week_start.localeCompare(b.week_start) ||
        byCategory(shownCategory(a), shownCategory(b)) ||
        cmp(labelOf(a), labelOf(b)) ||
        a.date_worked.localeCompare(b.date_worked) ||
        (a.activity_code ?? "").localeCompare(b.activity_code ?? "") ||
        a.time_id.localeCompare(b.time_id),
    )
    .map((e) => ({
      person: labelOf(e),
      category: e.own_category_name ?? e.category_name ?? NO_VALUE,
      date: e.date_worked,
      weekStart: e.week_start,
      fiscalWeek: fiscalWeekText(e.week_start, t),
      activity: e.activity_description ?? e.activity_code ?? NO_VALUE,
      state: e.state,
      stateLabel: stateLabel[e.state],
      hours: safeNumber(e.hours),
      reviewedBy: e.reviewed_by_name,
      reviewedAt: e.reviewed_at,
    }));

  // Cada persona tiene UNA categoría de ejecución en el encargo (socio -> Socio, SQR -> SQR, o la
  // suya): se toma de su primera carga y las tablas por categoría suman por persona.
  interface PersonAgg {
    name: string;
    own: string;
    exec: string;
    role: "partner" | "sqr" | null;
    entries: HoursExportEntry[];
  }
  const persons = new Map<string, PersonAgg>();
  for (const e of [...payload.entries].sort((a, b) => a.date_worked.localeCompare(b.date_worked))) {
    const key = e.staff_id;
    let p = persons.get(key);
    if (!p) {
      const exec = e.category_name ?? e.own_category_name ?? NO_VALUE;
      p = {
        name: labelOf(e),
        own: e.own_category_name ?? exec,
        exec,
        role: e.is_sqr ? "sqr" : e.is_partner_exec ? "partner" : null,
        entries: [],
      };
      persons.set(key, p);
    }
    p.entries.push(e);
  }
  const hoursOf = (entries: HoursExportEntry[], s: HoursExportState) =>
    sumHours(entries.filter((e) => e.state === s).map((e) => e.hours));

  const people: ReportPersonRow[] = [...persons.values()]
    .sort((a, b) => byCategory(a.own, b.own) || cmp(a.name, b.name))
    .map((p) => {
      const approved = hoursOf(p.entries, "approved");
      const pending = hoursOf(p.entries, "pending");
      const dates = p.entries.map((e) => e.date_worked).sort();
      return {
        name: p.name,
        ownCategory: p.own,
        approved,
        pending,
        executed: sumHours([approved, pending]),
        pct: 0,
        first: dates[0] ?? null,
        last: dates[dates.length - 1] ?? null,
        rejected: hoursOf(p.entries, "rejected"),
      };
    });
  const peopleTotals = {
    approved: sumHours(people.map((p) => p.approved)),
    pending: sumHours(people.map((p) => p.pending)),
    executed: sumHours(people.map((p) => p.executed)),
    rejected: sumHours(people.map((p) => p.rejected)),
  };
  for (const p of people) p.pct = peopleTotals.executed === 0 ? 0 : p.executed / peopleTotals.executed;

  // Personas cuya categoría de ejecución difiere de la propia (socio del encargo, SQR).
  const personByLabel = new Map([...persons.values()].map((p) => [p.name, p]));
  const moved: MovedPerson[] = people
    .map((row) => ({ row, agg: personByLabel.get(row.name)! }))
    .filter(({ agg }) => agg.exec !== agg.own)
    .map(({ agg }) => ({
      name: agg.name,
      own: agg.own,
      target: agg.exec,
      // review.md it.3 R3-01: sin indicador de socio ni de SQR, la diferencia es solo la equivalencia de
      // categoría con la práctica del encargo (v_exec_category_map); nunca se rotula «socio».
      role: agg.role ?? "remap",
      hours: sumHours(agg.entries.filter((e) => e.state !== "rejected").map((e) => e.hours)),
    }));

  // Tabla por categoría (de ejecución): con presupuesto > 0 o con horas.
  // review.md it.2 R2-01: las horas sin categoría de ejecución llegan con category_name = null; se
  // rotulan «—» (como las personas) para que presupuesto, acumulado y horas caigan en UNA sola fila.
  const budgetByName = new Map<string, number>();
  const cumulativeByName = new Map<string, number>();
  for (const c of payload.categories) {
    const key = c.category_name ?? NO_VALUE;
    budgetByName.set(key, sumHours([budgetByName.get(key) ?? 0, c.budget_hours]));
    if (c.cumulative_hours != null) {
      cumulativeByName.set(key, sumHours([cumulativeByName.get(key) ?? 0, c.cumulative_hours]));
    }
  }
  const names = new Set<string>();
  for (const [n, b] of budgetByName) if (b > 0) names.add(n);
  for (const [n, h] of cumulativeByName) if (h > 0) names.add(n);
  for (const p of persons.values()) names.add(p.exec);

  const categories: ReportCategoryRow[] = [...names].sort(byCategory).map((name) => {
    const members = [...persons.values()].filter((p) => p.exec === name);
    const all = members.flatMap((p) => p.entries);
    const approved = hoursOf(all, "approved");
    const pending = hoursOf(all, "pending");
    const budget = budgetByName.get(name) ?? 0;
    const executedRange = sumHours([approved, pending]);
    // Sin el acumulado del RPC (payload antiguo), se usa lo exportado.
    const cumulative = cumulativeByName.get(name) ?? executedRange;
    const movedHere = moved.filter((m) => m.target === name);
    const note = movedHere.length
      ? movedHere
          .map((m) =>
            t(MOVED_KEYS[m.role].observation, {
              hours: String(m.hours).replace(".", lang.startsWith("es") ? "," : "."),
              person: m.name,
              own: m.own,
            }),
          )
          .join(" ")
      : null;
    return {
      name,
      people: members.filter((p) => sumHours([hoursOf(p.entries, "approved"), hoursOf(p.entries, "pending")]) > 0).length,
      budget,
      approved,
      pending,
      executed: executedRange,
      cumulative,
      balance: hasBudget ? sumHours([budget, -cumulative]) : null,
      consumption: !hasBudget || budget === 0 ? null : cumulative / budget,
      rejected: hoursOf(all, "rejected"),
      note,
      highlight: (hasBudget && cumulative > budget) || movedHere.length > 0,
    };
  });
  const totApproved = sumHours(categories.map((c) => c.approved));
  const totPending = sumHours(categories.map((c) => c.pending));
  const totBudget = sumHours(categories.map((c) => c.budget));
  const totCumulative = sumHours(categories.map((c) => c.cumulative));
  const categoryTotals: ReportTotals = {
    people: categories.reduce((s, c) => s + c.people, 0),
    budget: totBudget,
    approved: totApproved,
    pending: totPending,
    executed: sumHours([totApproved, totPending]),
    cumulative: totCumulative,
    balance: hasBudget ? sumHours([totBudget, -totCumulative]) : null,
    consumption: !hasBudget || totBudget === 0 ? null : totCumulative / totBudget,
    rejected: sumHours(categories.map((c) => c.rejected)),
  };

  // Notas.
  const generatedDate = (meta.generated_at ?? "").slice(0, 10);
  const notes: string[] = [t("noteDefinitions", { date: dmy(meta.cumulative_through) }), t("noteSaved")];
  for (const m of moved) {
    notes.push(
      t(MOVED_KEYS[m.role].note, { person: m.name, own: m.own, target: m.target }),
    );
  }
  if (!hasBudget) {
    notes.push(t("noteNoApprovedBudget"));
  } else {
    const withoutBudget = categories.filter((c) => c.budget === 0).map((c) => c.name);
    if (withoutBudget.length) notes.push(t("noteNoBudget", { categories: withoutBudget.join(", ") }));
  }
  // Fecha estrictamente posterior al día de generación: el payload no trae la fecha de carga, así
  // que no se afirma cuándo se cargaron.
  const future = payload.entries.filter((e) => generatedDate && e.date_worked > generatedDate);
  if (future.length) {
    notes.push(
      t("noteFuture", {
        hours: String(sumHours(future.map((e) => e.hours))),
        dates: [...new Set(future.map((e) => dmy(e.date_worked)))].join(", "),
        people: [...new Set(future.map(labelOf))].join(", "),
      }),
    );
  }

  // Cobertura (línea 4): el encargo completo si el rango empieza en/antes de la vigencia y llega
  // hasta la fecha de generación; si no, el rango consultado.
  const fullRange =
    (!meta.period_start || !meta.start_date || meta.period_start <= meta.start_date) &&
    (!meta.period_end || !generatedDate || meta.period_end >= generatedDate);
  const scope = fullRange
    ? t("scopeFull")
    : t("scopePeriod", { start: dmy(meta.period_start), end: dmy(meta.period_end) });

  return {
    fileName: buildReportFileName(meta),
    sheetName: buildSheetName(meta),
    title: t("title", { client: meta.client_legal_name ?? NO_VALUE }),
    codeLine: t("engagementCode", { code: meta.engagement_code ?? NO_VALUE }),
    teamLine: t("team", { partner: meta.partner_name ?? NO_VALUE, manager: meta.manager_name ?? NO_VALUE }),
    coverageLine: t("coverage", {
      start: dmy(meta.start_date),
      end: dmy(meta.end_date),
      generated: dmyHm(meta.generated_at),
      scope,
    }),
    labels,
    hasBudget,
    categories,
    categoryTotals,
    people,
    peopleTotals,
    moved,
    notes,
    detail,
  };
}

// ── Escritura con ExcelJS ─────────────────────────────────────────────────────────────────

const FONT = "Arial";
const NAVY = "FF1F3864";
const GREY = "FFF2F2F2";
const AMBER = "FFFFF2CC";
const THIN_LINE = { style: "thin" as const, color: { argb: "FFD9D9D9" } };
const COLUMN_WIDTHS = [34, 29, 14, 14, 22, 14, 13, 27, 14, 48, 18];
const LETTERS = "ABCDEFGHIJK";

interface PutOptions {
  size?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  fmt?: string;
  fill?: string;
  h?: "left" | "center" | "right";
  wrap?: boolean;
  border?: boolean;
  top?: boolean;
}

function put(ws: Worksheet, addr: string, value: CellValue, o: PutOptions = {}) {
  const c = ws.getCell(addr);
  c.value = value;
  c.font = { name: FONT, size: o.size ?? 10, bold: !!o.bold, italic: !!o.italic, color: { argb: o.color ?? "FF000000" } };
  if (o.fmt) c.numFmt = o.fmt;
  if (o.fill) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: o.fill } };
  c.alignment = { horizontal: o.h, vertical: "middle", wrapText: !!o.wrap };
  if (o.border) c.border = { bottom: THIN_LINE };
  if (o.top) c.border = { top: { style: "thin" }, bottom: { style: "thin" } };
}

/** Fórmula con su resultado ya calculado (se ve sin recalcular; `fullCalcOnLoad` la recalcula). */
const F = (formula: string, result: number | string): CellValue => ({ formula, result });

/** Número de horas entero -> sin decimales; con fracción -> hasta dos. */
const numFmt = (v: number) =>
  Number.isInteger(Math.round(v * 100) / 100) ? "#,##0;[Red]-#,##0;0" : "#,##0.0#;[Red]-#,##0.0#;0";

/** Serie de fecha de Excel para 'YYYY-MM-DD' (días desde 1899-12-30, en UTC). */
function excelSerial(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000) + 25569;
}

const toDate = (s: string | null): Date | null => (s ? new Date(`${s}T00:00:00Z`) : null);

function writeSheet(ws: Worksheet, model: HoursReportModel) {
  const L = model.labels;
  const { categories: cats, people, detail, notes, moved } = model;
  COLUMN_WIDTHS.forEach((w, i) => (ws.getColumn(i + 1).width = w));

  const head = (r: number, headers: string[]) => {
    headers.forEach((h, i) =>
      put(ws, `${LETTERS[i]}${r}`, h, { bold: true, color: "FFFFFFFF", fill: NAVY, h: i < 1 ? "left" : "center", wrap: true }),
    );
    ws.getRow(r).height = 30;
  };
  const section = (r: number, text: string) => put(ws, `A${r}`, text, { bold: true, size: 12, color: NAVY });

  // Posiciones.
  const c0 = 10;
  const c1 = c0 + cats.length - 1;
  const cT = c1 + 1;
  const p0 = cT + 4;
  const p1 = p0 + people.length - 1;
  const pT = p1 + 1;
  const n0 = pT + 2;
  const dH = n0 + notes.length + 2;
  const d0 = dH + 1;
  const d1 = Math.max(dH + detail.length, d0);
  const R = (c: string) => `$${c}$${d0}:$${c}$${d1}`;
  const P = (c: string) => `$${c}$${p0}:$${c}$${Math.max(p1, p0)}`;
  const personCell = (name: string) => `$A$${p0 + people.findIndex((p) => p.name === name)}`;
  const stateText: Record<string, string> = {
    approved: L.stateApproved,
    pending: L.statePending,
    rejected: L.stateRejected,
  };

  // Encabezado.
  put(ws, "A1", model.title, { bold: true, size: 14, color: NAVY });
  put(ws, "A2", model.codeLine, { bold: true, size: 12 });
  put(ws, "A3", model.teamLine);
  put(ws, "A4", model.coverageLine, { color: "FF595959" });

  const T = model.categoryTotals;
  const hasBudget = model.hasBudget;
  const hasBudgetNow = model.hasBudget;
  const consumptionResult = !hasBudgetNow ? L.noValue : T.consumption === null ? L.noBudget : T.consumption;
  const balanceResult = T.balance === null ? L.noValue : T.balance;
  const budgetResult = hasBudget ? T.budget : L.noValue;
  const indicators: [string, string, number | string][] = [
    [L.budget, `C${cT}`, budgetResult],
    [L.executed, `F${cT}`, T.executed],
    [L.approved, `D${cT}`, T.approved],
    [L.pending, `E${cT}`, T.pending],
    [L.balance, `G${cT}`, balanceResult],
    [L.consumption, `H${cT}`, consumptionResult],
    [L.rejected, `I${cT}`, T.rejected],
  ];
  indicators.forEach(([label, ref, value], i) => {
    const col = "ABCDEFG"[i];
    put(ws, `${col}5`, label, { h: "center", fill: GREY, color: "FF595959" });
    put(ws, `${col}6`, F(ref, value), {
      h: "center",
      fill: GREY,
      bold: true,
      size: 14,
      fmt: ref === `H${cT}` ? "0.0%" : typeof value === "number" ? numFmt(value) : undefined,
    });
  });
  ws.getRow(6).height = 24;

  // Horas por categoría.
  section(8, L.sectionCategories);
  head(9, [L.category, L.peopleWithHours, L.budget, L.approved, L.pending, L.executed, L.balance, L.consumption, L.rejected, L.observation, L.cumulative]);
  const sumState = (colKey: string, r: number, s: HoursExportState, cat: string) => {
    // Suma del estado en la categoría `cat` (columna B del detalle = categoría propia): menos las
    // personas cuya ejecución va a otra categoría, más las que se cuentan aquí desde otra.
    const out = moved.filter((m) => m.own === cat);
    const into = moved.filter((m) => m.target === cat);
    const base = `SUMIFS(${R("G")},${R(colKey)},$A${r},${R("F")},"${stateText[s]}"${out.map((m) => `,${R("A")},"<>"&${personCell(m.name)}`).join("")})`;
    const extra = into.map((m) => `SUMIFS(${R("G")},${R("A")},${personCell(m.name)},${R("F")},"${stateText[s]}")`).join("+");
    return `ROUND(${base}${extra ? `+${extra}` : ""},2)`;
  };
  const countPeople = (r: number, cat: string) => {
    const out = moved.filter((m) => m.own === cat);
    const into = moved.filter((m) => m.target === cat);
    const base = `COUNTIFS(${P("B")},$A${r},${P("F")},">0"${out.map((m) => `,${P("A")},"<>"&${personCell(m.name)}`).join("")})`;
    const extra = into.map((m) => `COUNTIFS(${P("A")},${personCell(m.name)},${P("F")},">0")`).join("+");
    return `${base}${extra ? `+${extra}` : ""}`;
  };
  const border = { border: true, h: "right" as const };
  cats.forEach((c, i) => {
    const r = c0 + i;
    const fill = c.highlight ? AMBER : undefined;
    put(ws, `A${r}`, c.name, { border: true, fill });
    put(ws, `B${r}`, F(countPeople(r, c.name), c.people), { ...border, h: "center", fmt: "0", fill });
    put(ws, `C${r}`, hasBudget ? c.budget : L.noValue, { ...border, fmt: numFmt(c.budget), fill });
    put(ws, `D${r}`, F(sumState("B", r, "approved", c.name), c.approved), { ...border, fmt: numFmt(c.approved), fill });
    put(ws, `E${r}`, F(sumState("B", r, "pending", c.name), c.pending), { ...border, fmt: numFmt(c.pending), fill });
    put(ws, `F${r}`, F(`D${r}+E${r}`, c.executed), { ...border, bold: true, fmt: numFmt(c.executed), fill });
    // Saldo y consumo son contra lo ACUMULADO del encargo (columna K), no contra lo exportado; sin
    // presupuesto aprobado vigente no se calculan (D51).
    if (hasBudget && c.balance !== null) {
      put(ws, `G${r}`, F(`ROUND(C${r}-K${r},2)`, c.balance), { ...border, fmt: numFmt(c.balance), fill });
      put(ws, `H${r}`, F(`IF(C${r}=0,"${L.noBudget}",K${r}/C${r})`, c.consumption === null ? L.noBudget : c.consumption), { ...border, fmt: "0.0%", fill });
    } else {
      put(ws, `G${r}`, L.noValue, { ...border, fill });
      put(ws, `H${r}`, L.noValue, { ...border, fill });
    }
    put(ws, `I${r}`, F(sumState("B", r, "rejected", c.name), c.rejected), { ...border, fmt: numFmt(c.rejected), fill });
    if (c.note) {
      put(ws, `J${r}`, c.note, { border: true, fill, wrap: true, size: 9, bold: true });
      ws.getRow(r).height = 26;
    } else if (fill) {
      put(ws, `J${r}`, null, { border: true, fill });
    }
    put(ws, `K${r}`, c.cumulative, { ...border, fmt: numFmt(c.cumulative), fill });
  });

  const totalRow = (r: number, a: number, b: number, sums: Record<string, number>) => {
    put(ws, `A${r}`, L.total, { bold: true, top: true, fill: GREY });
    for (const col of "BCDEFGHI") put(ws, `${col}${r}`, null, { bold: true, top: true, fill: GREY, h: "right" });
    for (const [col, value] of Object.entries(sums)) {
      const cell = ws.getCell(`${col}${r}`);
      cell.value = b >= a ? F(`SUM(${col}${a}:${col}${b})`, value) : value;
      cell.numFmt = numFmt(value);
    }
  };
  totalRow(cT, c0, c1, { D: T.approved, E: T.pending, F: T.executed, I: T.rejected });
  const setTotal = (col: string, value: CellValue, fmt: string) => {
    const cell = ws.getCell(`${col}${cT}`);
    cell.value = value;
    cell.numFmt = fmt;
  };
  setTotal("B", c1 >= c0 ? F(`SUM(B${c0}:B${c1})`, T.people) : 0, "0");
  put(ws, `K${cT}`, null, { bold: true, top: true, fill: GREY, h: "right" });
  setTotal("K", c1 >= c0 ? F(`SUM(K${c0}:K${c1})`, T.cumulative) : 0, numFmt(T.cumulative));
  if (hasBudget && T.balance !== null) {
    setTotal("C", c1 >= c0 ? F(`SUM(C${c0}:C${c1})`, T.budget) : 0, numFmt(T.budget));
    setTotal("G", F(`ROUND(C${cT}-K${cT},2)`, T.balance), numFmt(T.balance));
    setTotal("H", F(`IF(C${cT}=0,"${L.noBudget}",K${cT}/C${cT})`, consumptionResult), "0.0%");
  } else {
    setTotal("C", L.noValue, "General");
    setTotal("G", L.noValue, "General");
    setTotal("H", L.noValue, "General");
  }
  ws.getCell(`B${cT}`).alignment = { horizontal: "center", vertical: "middle" };

  // Horas por persona.
  section(p0 - 2, L.sectionPeople);
  head(p0 - 1, [L.person, L.category, L.pctExecuted, L.approved, L.pending, L.executed, L.firstDate, L.lastDate, L.rejected]);
  const sumPerson = (r: number, s: HoursExportState) => `ROUND(SUMIFS(${R("G")},${R("A")},$A${r},${R("F")},"${stateText[s]}"),2)`;
  people.forEach((p, i) => {
    const r = p0 + i;
    put(ws, `A${r}`, p.name, { border: true });
    put(ws, `B${r}`, p.ownCategory, { border: true });
    put(ws, `C${r}`, F(`IF($F$${pT}=0,0,F${r}/$F$${pT})`, p.pct), { ...border, fmt: "0.0%" });
    put(ws, `D${r}`, F(sumPerson(r, "approved"), p.approved), { ...border, fmt: numFmt(p.approved) });
    put(ws, `E${r}`, F(sumPerson(r, "pending"), p.pending), { ...border, fmt: numFmt(p.pending) });
    put(ws, `F${r}`, F(`D${r}+E${r}`, p.executed), { ...border, bold: true, fmt: numFmt(p.executed) });
    put(ws, `G${r}`, F(`_xlfn.MINIFS(${R("C")},${R("A")},$A${r})`, p.first ? excelSerial(p.first) : 0), { ...border, h: "center", fmt: "dd/mm/yyyy" });
    put(ws, `H${r}`, F(`_xlfn.MAXIFS(${R("C")},${R("A")},$A${r})`, p.last ? excelSerial(p.last) : 0), { ...border, h: "center", fmt: "dd/mm/yyyy" });
    put(ws, `I${r}`, F(sumPerson(r, "rejected"), p.rejected), { ...border, fmt: numFmt(p.rejected) });
  });
  const PT = model.peopleTotals;
  totalRow(pT, p0, p1, { D: PT.approved, E: PT.pending, F: PT.executed, I: PT.rejected });
  const pctTotal = ws.getCell(`C${pT}`);
  pctTotal.value = p1 >= p0 ? F(`SUM(C${p0}:C${p1})`, PT.executed === 0 ? 0 : 1) : 0;
  pctTotal.numFmt = "0.0%";

  // Notas.
  notes.forEach((text, i) => {
    const r = n0 + i;
    ws.mergeCells(`A${r}:I${r}`);
    put(ws, `A${r}`, text, { italic: true, size: 9, color: "FF595959", wrap: true });
    ws.getRow(r).height = text.length > 175 ? 25 : 14;
  });

  // Detalle.
  section(dH - 1, L.sectionDetail);
  head(dH, [L.person, L.category, L.date, L.weekOf, L.activity, L.state, L.hours, L.reviewedBy, L.reviewedAt, L.fiscalWeek]);
  detail.forEach((x, i) => {
    const r = d0 + i;
    const o = { border: true, size: 9 };
    put(ws, `A${r}`, x.person, o);
    put(ws, `B${r}`, x.category, o);
    put(ws, `C${r}`, toDate(x.date), { ...o, h: "center", fmt: "dd/mm/yyyy" });
    put(ws, `D${r}`, toDate(x.weekStart), { ...o, h: "center", fmt: "dd/mm/yyyy" });
    put(ws, `E${r}`, x.activity, o);
    put(ws, `F${r}`, x.stateLabel, {
      ...o,
      h: "center",
      color: x.state === "rejected" ? "FFC00000" : x.state === "pending" ? "FF9C5700" : undefined,
    });
    put(ws, `G${r}`, x.hours, { ...o, h: "right", fmt: numFmt(x.hours) });
    put(ws, `H${r}`, x.reviewedBy || null, o);
    put(ws, `I${r}`, toDate(x.reviewedAt), { ...o, h: "center", fmt: "dd/mm/yyyy" });
    put(ws, `J${r}`, x.fiscalWeek, o);
  });
  ws.autoFilter = `A${dH}:J${d1}`;
}

/** Libro de una sola hoja, listo para guardar. Carga `exceljs` bajo demanda. */
export async function createHoursReportBuffer(model: HoursReportModel): Promise<ArrayBuffer> {
  const mod = await import("exceljs");
  const ExcelJS = (mod as unknown as { default?: typeof mod }).default ?? mod;
  const wb = new ExcelJS.Workbook();
  wb.creator = "EMS 2.0";
  wb.calcProperties.fullCalcOnLoad = true;
  const ws = wb.addWorksheet(model.sheetName, {
    views: [{ showGridLines: false }],
    pageSetup: {
      orientation: "landscape",
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
    },
  });
  writeSheet(ws, model);
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Descarga el archivo por Blob + enlace temporal. */
export function saveBuffer(buffer: ArrayBuffer, fileName: string): void {
  const url = URL.createObjectURL(new Blob([buffer], { type: XLSX_MIME }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Payload del RPC -> modelo -> libro -> descarga. */
export async function downloadHoursReport(payload: HoursExportPayload, t: ReportT, lang: string): Promise<void> {
  const model = buildHoursReportModel(payload, t, lang);
  saveBuffer(await createHoursReportBuffer(model), model.fileName);
}
