import { describe, expect, it } from "vitest";
import {
  installmentFlow,
  isViewerTurn,
  summarizeFlows,
  type InstallmentFlowInput,
} from "@/lib/installmentFlow";

const base: InstallmentFlowInput = {
  stage: "Pending",
  calendar: "on_track",
  isOverdue: false,
  confirmationStatus: "sin_gestionar",
  usesBillingRequest: true,
  requestStatus: null,
};

const states = (input: Partial<InstallmentFlowInput>) =>
  installmentFlow({ ...base, ...input }).steps.map((s) => `${s.key}:${s.state}`);

describe("installmentFlow", () => {
  it("lejos de la fecha no le toca a nadie", () => {
    const f = installmentFlow(base);
    expect(f.owner).toBe("none");
    expect(f.next).toBe("wait_window");
    expect(states({})).toEqual(["confirm:todo", "request:todo", "invoice:todo", "collect:todo"]);
  });

  it("en la ventana le toca al gerente confirmar", () => {
    const f = installmentFlow({ ...base, calendar: "billing_due_soon" });
    expect(f).toMatchObject({ owner: "manager", next: "confirm" });
    expect(f.steps[0].state).toBe("current");
  });

  it("no confirma: el gerente reconfirma cuando la fecha nueva entra en la ventana", () => {
    const f = installmentFlow({ ...base, calendar: "billing_due_soon", confirmationStatus: "no_confirmada" });
    expect(f).toMatchObject({ owner: "manager", next: "reconfirm" });
    expect(f.steps[0].state).toBe("warn");
  });

  it("no confirma con la fecha nueva lejos: no le toca a nadie todavia", () => {
    const f = installmentFlow({ ...base, confirmationStatus: "no_confirmada" });
    expect(f).toMatchObject({ owner: "none", next: "wait_window" });
    expect(f.steps[0].state).toBe("warn");
  });

  it("confirmada sin solicitud: el gerente la envia", () => {
    const f = installmentFlow({ ...base, confirmationStatus: "confirmada" });
    expect(f).toMatchObject({ owner: "manager", next: "request" });
    expect(states({ confirmationStatus: "confirmada" })).toEqual([
      "confirm:done", "request:current", "invoice:todo", "collect:todo",
    ]);
  });

  it("enviada: le toca a Cobranzas facturar", () => {
    const input = { confirmationStatus: "confirmada" as const, requestStatus: "enviada" as const };
    expect(installmentFlow({ ...base, ...input })).toMatchObject({ owner: "collections", next: "invoice" });
    expect(states(input)).toEqual(["confirm:done", "request:done", "invoice:current", "collect:todo"]);
  });

  it("devuelta: vuelve al gerente", () => {
    const f = installmentFlow({ ...base, confirmationStatus: "confirmada", requestStatus: "devuelta" });
    expect(f).toMatchObject({ owner: "manager", next: "fix_request" });
    expect(f.steps[1].state).toBe("warn");
  });

  it("exenta: salta la solicitud y Cobranzas factura al confirmar", () => {
    const input = { usesBillingRequest: false, confirmationStatus: "confirmada" as const };
    expect(installmentFlow({ ...base, ...input })).toMatchObject({ owner: "collections", next: "invoice" });
    expect(states(input)[1]).toBe("request:skip");
  });

  it("facturada: Cobranzas cobra; en mora lo marca", () => {
    expect(installmentFlow({ ...base, stage: "Invoiced" })).toMatchObject({ owner: "collections", next: "collect" });
    const late = installmentFlow({ ...base, stage: "Invoiced", isOverdue: true });
    expect(late.next).toBe("collect_overdue");
    expect(late.steps[3].state).toBe("warn");
    expect(late.steps.slice(0, 3).every((s) => s.state === "done")).toBe(true);
  });

  it("cobrada: todo hecho y sin dueño", () => {
    const f = installmentFlow({ ...base, stage: "Completed" });
    expect(f).toMatchObject({ owner: "none", next: "done" });
    expect(f.steps.every((s) => s.state === "done")).toBe(true);
  });
});

describe("isViewerTurn y summarizeFlows", () => {
  const flows = [
    installmentFlow({ ...base, calendar: "billing_late" }), // confirmar (gerente)
    installmentFlow({ ...base, confirmationStatus: "confirmada", requestStatus: "devuelta" }), // devuelta (gerente)
    installmentFlow({ ...base, confirmationStatus: "confirmada", requestStatus: "enviada" }), // facturar (Cobranzas)
    installmentFlow({ ...base, stage: "Invoiced" }), // cobrar (Cobranzas)
    installmentFlow({ ...base, stage: "Overdue", isOverdue: true }), // mora (Cobranzas)
    installmentFlow({ ...base, stage: "Completed" }), // nadie
  ];

  it("el admin hace las dos partes; otros roles nunca", () => {
    expect(isViewerTurn("manager", "both")).toBe(true);
    expect(isViewerTurn("collections", "manager")).toBe(false);
    expect(isViewerTurn("manager", "other")).toBe(false);
    expect(isViewerTurn("none", "both")).toBe(false);
  });

  it("cuenta por etapa y lo que le toca a quien mira", () => {
    expect(summarizeFlows(flows, "manager")).toEqual({
      toConfirm: 1, toRequest: 0, returned: 1, toInvoice: 1, toCollect: 1, overdue: 1, mine: 2,
    });
    expect(summarizeFlows(flows, "collections").mine).toBe(3);
    expect(summarizeFlows(flows, "both").mine).toBe(5);
    expect(summarizeFlows(flows, "other").mine).toBe(0);
  });
});
