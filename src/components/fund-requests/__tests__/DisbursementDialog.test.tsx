import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, opts?: Record<string, unknown>) =>
      opts && "amount" in opts ? `${k}:${opts.amount}` : k,
    i18n: { language: "es" },
  }),
}));

// Radix AlertDialog usa focus traps que jsdom no soporta.
// AlertDialogAction tiene que ser un <button> real: handleConfirm recibe un
// React.MouseEvent y llama e.preventDefault() para bloquear el cierre.
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ children, open }: { children?: React.ReactNode; open?: boolean }) =>
    open ? <div role="dialog">{children}</div> : null,
  AlertDialogContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  AlertDialogHeader: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  AlertDialogTitle: ({ children }: { children?: React.ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children?: React.ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  AlertDialogCancel: ({ children }: { children?: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
  AlertDialogAction: ({
    children,
    onClick,
    disabled,
  }: {
    children?: React.ReactNode;
    onClick?: (e: React.MouseEvent) => void;
    disabled?: boolean;
  }) => (
    <button type="button" data-testid="confirm-disburse" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));

// ── Import under test (after all vi.mock hoists) ───────────────────────────────
import { DisbursementDialog } from "../DisbursementDialog";
import { laPazToday, monthStart } from "@/lib/fundRequestCalendar";

// ── Helpers ───────────────────────────────────────────────────────────────────

// "Hoy" fijo: con la fecha real, a fin de mes el mes actual cae en poco plazo y los tests de
// montos esperarían otro newMonth. 15/11/2026 12:00 La Paz → fecha fin del mes actual: 03/12.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T16:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

// Mes de la solicitud: el actual (fecha fin vigente) salvo que el test pida uno vencido.
function renderDialog(requestedAmount: number, periodMonth = monthStart(laPazToday())) {
  const onConfirm = vi.fn();
  const { container } = render(
    <DisbursementDialog
      open
      onOpenChange={vi.fn()}
      requestedAmount={requestedAmount}
      currency="BOB"
      periodMonth={periodMonth}
      onConfirm={onConfirm}
    />,
  );
  return {
    onConfirm,
    input: container.querySelector("#disbursed-amount") as HTMLInputElement,
    confirm: screen.getByTestId("confirm-disburse"),
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("DisbursementDialog — montos decimales (0722-161)", () => {
  it("entrega un monto con centavos tecleado con coma", () => {
    const { onConfirm, input, confirm } = renderDialog(2000);

    fireEvent.change(input, { target: { value: "1250,75" } });
    fireEvent.click(confirm);

    expect(onConfirm).toHaveBeenCalledWith({ amount: 1250.75, notes: "", newMonth: null });
  });

  it("entrega un monto con centavos tecleado con punto", () => {
    const { onConfirm, input, confirm } = renderDialog(2000);

    fireEvent.change(input, { target: { value: "1250.75" } });
    fireEvent.click(confirm);

    expect(onConfirm).toHaveBeenCalledWith({ amount: 1250.75, notes: "", newMonth: null });
  });

  it("sigue bloqueando un monto que excede lo solicitado, aun por centavos", () => {
    const { onConfirm, input, confirm } = renderDialog(1250.5);

    fireEvent.change(input, { target: { value: "1250,75" } });
    fireEvent.click(confirm);

    expect(onConfirm).not.toHaveBeenCalled();
    expect(
      screen.getByText("fundRequest.errors.disbursedAmountExceedsRequested"),
    ).toBeInTheDocument();
  });

  it("acepta un monto igual al solicitado con centavos", () => {
    const { onConfirm, input, confirm } = renderDialog(1250.75);

    fireEvent.change(input, { target: { value: "1250,75" } });
    fireEvent.click(confirm);

    expect(onConfirm).toHaveBeenCalledWith({ amount: 1250.75, notes: "", newMonth: null });
  });

  it("muestra el hint de lo solicitado con decimales, no redondeado", () => {
    // Antes: Math.round(1250.75) -> "1.251", contradiciendo el tope que
    // handleConfirm si aplica (rechaza cualquier cosa por encima de 1250,75).
    renderDialog(1250.75);

    expect(screen.getByText("fundRequest.requestedHint:1.250,75")).toBeInTheDocument();
  });
});

describe("DisbursementDialog — fecha fin vencida (Fase 3, U1)", () => {
  it("no desembolsa sin elegir un mes nuevo cuando la fecha fin ya venció", () => {
    // 2020-01 → fecha fin 03/02/2020: vencida siempre.
    const { onConfirm, confirm } = renderDialog(2000, "2020-01-01");

    expect(screen.getByText("fundRequest.dialog.disburseExpired")).toBeInTheDocument();
    fireEvent.click(confirm);

    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText("fundRequest.errors.newMonthRequired")).toBeInTheDocument();
  });
});

describe("DisbursementDialog — poco plazo (cambio B)", () => {
  it("con 5 días o más no ofrece cambiar de mes", () => {
    // 28/11 → fecha fin 03/12: 5 días.
    vi.setSystemTime(new Date("2026-11-28T16:00:00Z"));
    const { onConfirm, confirm } = renderDialog(2000, "2026-11-01");

    expect(screen.queryByTestId("disburse-short-window")).not.toBeInTheDocument();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith({ amount: 2000, notes: "", newMonth: null });
  });

  it("con menos de 5 días pasa al mes siguiente por defecto", () => {
    // 29/11 → 4 días para el 03/12.
    vi.setSystemTime(new Date("2026-11-29T16:00:00Z"));
    const { onConfirm, confirm } = renderDialog(2000, "2026-11-01");

    expect(screen.getByTestId("disburse-short-window")).toBeInTheDocument();
    expect(screen.getByText("fundRequest.dialog.disburseShortWindow")).toBeInTheDocument();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith({ amount: 2000, notes: "", newMonth: "2026-12-01" });
  });

  it("el último día avisa que es hoy y también pasa al mes siguiente", () => {
    // Caso real: mes noviembre, desembolso el 03/12 (fecha fin ese mismo día).
    vi.setSystemTime(new Date("2026-12-03T16:00:00Z"));
    const { onConfirm, confirm } = renderDialog(2000, "2026-11-01");

    expect(screen.getByText("fundRequest.dialog.disburseShortWindowToday")).toBeInTheDocument();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith({ amount: 2000, notes: "", newMonth: "2026-12-01" });
  });

  it("Contabilidad puede desmarcarlo y conservar el mes", () => {
    vi.setSystemTime(new Date("2026-12-01T16:00:00Z"));
    const { onConfirm, confirm } = renderDialog(2000, "2026-11-01");

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith({ amount: 2000, notes: "", newMonth: null });
  });
});
