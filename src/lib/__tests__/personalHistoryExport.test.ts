import { describe, it, expect, vi, beforeEach } from "vitest";
import * as XLSX from "xlsx";
import {
  buildPersonalHistorySheets,
  exportPersonalHistory,
  type PersonalHistoryExportLabels,
} from "@/lib/personalHistoryExport";

// dash_personal (plan_v2.md §9.2): dos hojas, importes numéricos por moneda y texto libre como texto.

vi.mock("xlsx", async () => {
  const actual = await vi.importActual<typeof import("xlsx")>("xlsx");
  return { ...actual, writeFile: vi.fn() };
});

const labels: PersonalHistoryExportLabels = {
  hoursSheet: "Horas",
  expensesSheet: "Gastos",
  period: "Período",
  code: "Código",
  client: "Cliente",
  function: "Función",
  hours: "Horas",
  date: "Fecha",
  request: "Solicitud",
  description: "Descripción",
  status: "Estado",
  amountBob: "Importe (BOB)",
  amountUsd: "Importe (USD)",
};
const hours = [{ period: "09/2026", code: "002", client: "Cliente", functionLabel: "Cliente", hours: 8.25 }];
const expense = (currency: "BOB" | "USD", amount: number, description: string) => ({
  period: "09/2026",
  date: "28/09/2026",
  request: "SF-1",
  code: "002",
  client: "Cliente",
  functionLabel: "Cliente",
  description,
  status: "Observado",
  currency,
  amount,
});

describe("personalHistoryExport", () => {
  beforeEach(() => vi.clearAllMocks());

  it("cada importe va en la columna de su moneda, como número", () => {
    const sheets = buildPersonalHistorySheets(hours, [expense("BOB", 100, "a"), expense("USD", 7, "b")], labels);
    expect(sheets.hours[1]).toEqual(["09/2026", "002", "Cliente", "Cliente", 8.25]);
    expect(sheets.expenses[0].slice(-2)).toEqual(["Importe (BOB)", "Importe (USD)"]);
    expect(sheets.expenses[1].slice(-2)).toEqual([100, ""]);
    expect(sheets.expenses[2].slice(-2)).toEqual(["", 7]);
  });

  it("genera Horas y Gastos; el texto que empieza con = no es una fórmula", async () => {
    await exportPersonalHistory(hours, [expense("BOB", 100, "=1+1")], labels, "h.xlsx");
    const [wb, filename] = vi.mocked(XLSX.writeFile).mock.calls[0];
    expect(filename).toBe("h.xlsx");
    expect(wb.SheetNames).toEqual(["Horas", "Gastos"]);
    const cell = wb.Sheets.Gastos.G2;
    expect(cell).toMatchObject({ t: "s", v: "=1+1" });
    expect(cell.f).toBeUndefined();
  });

  it("una hoja vacía conserva sus encabezados", async () => {
    await exportPersonalHistory([], [], labels, "h.xlsx");
    const [wb] = vi.mocked(XLSX.writeFile).mock.calls[0];
    expect(wb.Sheets.Horas.A1.v).toBe("Período");
    expect(wb.Sheets.Gastos.J1.v).toBe("Importe (USD)");
  });
});
