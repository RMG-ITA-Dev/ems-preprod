// dash_personal (plan_v2.md §8.2): Excel del histórico propio, con dos hojas (Horas y Gastos) y los
// mismos filtros que la pantalla. Igual que fundRequestExpenseReportExport.ts: el armado de las
// matrices es puro (testeable) y la descarga importa `xlsx` en el momento.

export interface PersonalHistoryExportHoursRow {
  period: string;
  code: string;
  client: string;
  functionLabel: string;
  hours: number;
}

export interface PersonalHistoryExportExpenseRow {
  period: string;
  date: string;
  request: string;
  code: string;
  client: string;
  functionLabel: string;
  description: string;
  status: string;
  currency: "BOB" | "USD";
  amount: number;
}

export interface PersonalHistoryExportLabels {
  hoursSheet: string;
  expensesSheet: string;
  period: string;
  code: string;
  client: string;
  function: string;
  hours: string;
  date: string;
  request: string;
  description: string;
  status: string;
  amountBob: string;
  amountUsd: string;
}

type Cell = string | number;

export function buildPersonalHistorySheets(
  hours: PersonalHistoryExportHoursRow[],
  expenses: PersonalHistoryExportExpenseRow[],
  labels: PersonalHistoryExportLabels,
): { hours: Cell[][]; expenses: Cell[][] } {
  return {
    hours: [
      [labels.period, labels.code, labels.client, labels.function, labels.hours],
      ...hours.map((r) => [r.period, r.code, r.client, r.functionLabel, r.hours]),
    ],
    expenses: [
      [
        labels.period,
        labels.date,
        labels.request,
        labels.code,
        labels.client,
        labels.function,
        labels.description,
        labels.status,
        labels.amountBob,
        labels.amountUsd,
      ],
      ...expenses.map((r) => [
        r.period,
        r.date,
        r.request,
        r.code,
        r.client,
        r.functionLabel,
        r.description,
        r.status,
        r.currency === "BOB" ? r.amount : "",
        r.currency === "USD" ? r.amount : "",
      ]),
    ],
  };
}

/** Genera y descarga el .xlsx. El texto libre se guarda como texto (nunca como fórmula). */
export async function exportPersonalHistory(
  hours: PersonalHistoryExportHoursRow[],
  expenses: PersonalHistoryExportExpenseRow[],
  labels: PersonalHistoryExportLabels,
  filename: string,
): Promise<void> {
  const XLSX = await import("xlsx");
  const sheets = buildPersonalHistorySheets(hours, expenses, labels);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheets.hours), labels.hoursSheet);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheets.expenses), labels.expensesSheet);
  XLSX.writeFile(wb, filename);
}
