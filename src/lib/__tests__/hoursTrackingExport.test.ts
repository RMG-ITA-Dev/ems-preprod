import { describe, it, expect, vi, beforeEach } from "vitest";
import * as XLSX from "xlsx";
import {
  buildHoursTrackingSheet,
  exportHoursTrackingToExcel,
  owedWeekColumns,
  type HoursTrackingExportHeaders,
} from "@/lib/hoursTrackingExport";
import type { HoursTrackingPersonVm } from "@/components/dashboard/tabs/hoursTrackingOverviewTypes";

vi.mock("xlsx", () => ({
  utils: {
    book_new: vi.fn(() => ({})),
    aoa_to_sheet: vi.fn((data: unknown[][]) => ({ __data: data })),
    book_append_sheet: vi.fn(),
  },
  writeFile: vi.fn(),
}));

const headers: HoursTrackingExportHeaders = {
  person: "Persona",
  practica: "Práctica",
  society: "Sociedad",
  owedWeeks: "Semanas adeudadas",
  sheetName: "Semanas pendientes",
  kind: { not_submitted: "No enviada", rejected: "Rechazada" },
  deadline: { pending: "Pendiente", overdue: "Vencida" },
};

function person(
  id: string,
  name: string,
  weeks: { w: string; kind?: "not_submitted" | "rejected"; d?: "pending" | "overdue" }[],
): HoursTrackingPersonVm {
  return {
    staffId: id,
    fullName: name,
    societyName: "Sociedad A",
    practicaName: "Auditoría",
    owedCount: weeks.length,
    overdueCount: weeks.filter((x) => (x.d ?? "overdue") === "overdue").length,
    weeks: weeks.map((x) => ({
      weekStart: x.w,
      kind: x.kind ?? "not_submitted",
      deadlineState: x.d ?? "overdue",
      savedHours: 0,
    })),
  };
}

describe("owedWeekColumns", () => {
  it("une las semanas adeudadas de todas las personas, sin repetir y de la más antigua a la más reciente", () => {
    const cols = owedWeekColumns([
      person("a", "Ana", [{ w: "2026-11-16" }, { w: "2026-11-02" }]),
      person("b", "Beto", [{ w: "2026-11-09" }, { w: "2026-11-02" }]),
    ]);
    expect(cols).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
  });

  it("sin personas no hay columnas", () => {
    expect(owedWeekColumns([])).toEqual([]);
  });
});

describe("buildHoursTrackingSheet", () => {
  const people = [
    person("a", "Ana Pérez", [
      { w: "2026-11-02" },
      { w: "2026-11-16", kind: "rejected" },
    ]),
    person("b", "Beto Ruiz", [{ w: "2026-11-09" }, { w: "2026-11-23", d: "pending" }]),
  ];

  it("encabezado: datos de la persona + una columna por semana adeudada (DD/MM/YYYY)", () => {
    const [header] = buildHoursTrackingSheet(people, headers);
    expect(header).toEqual([
      "Persona", "Práctica", "Sociedad", "Semanas adeudadas",
      "02/11/2026", "09/11/2026", "16/11/2026", "23/11/2026",
    ]);
  });

  it("una fila por persona; la celda dice el motivo y queda vacía si la semana no se debe", () => {
    const [, ana, beto] = buildHoursTrackingSheet(people, headers);
    expect(ana).toEqual([
      "Ana Pérez", "Auditoría", "Sociedad A", 2,
      "No enviada · Vencida", "", "Rechazada · Vencida", "",
    ]);
    expect(beto).toEqual([
      "Beto Ruiz", "Auditoría", "Sociedad A", 2,
      "", "No enviada · Vencida", "", "No enviada · Pendiente",
    ]);
  });

  it("no incluye semanas que nadie debe: sin personas solo queda el encabezado fijo", () => {
    expect(buildHoursTrackingSheet([], headers)).toEqual([
      ["Persona", "Práctica", "Sociedad", "Semanas adeudadas"],
    ]);
  });

  it("práctica o sociedad nulas salen como celda vacía", () => {
    const p = { ...person("c", "Cata", [{ w: "2026-11-02" }]), practicaName: null, societyName: null };
    expect(buildHoursTrackingSheet([p], headers)[1].slice(0, 3)).toEqual(["Cata", "", ""]);
  });
});

describe("exportHoursTrackingToExcel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("escribe un libro con la hoja y el nombre de archivo indicados", async () => {
    await exportHoursTrackingToExcel(
      [person("a", "Ana", [{ w: "2026-11-02" }])],
      headers,
      "seguimiento_horas_2026-11-25.xlsx",
    );
    expect(XLSX.utils.book_append_sheet).toHaveBeenCalledWith(expect.anything(), expect.anything(), "Semanas pendientes");
    expect(XLSX.writeFile).toHaveBeenCalledWith(expect.anything(), "seguimiento_horas_2026-11-25.xlsx");
  });
});
