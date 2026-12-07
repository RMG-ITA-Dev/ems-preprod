// Eliminar OT (docs/plan-eliminar-ot-consolidado.md §5.2): botón de la ficha de la OT. Se ofrece con la OT en Draft o
// Rejected al admin y al gerente del encargo de Cliente; la vista previa decide si se habilita; la confirmación dice qué
// se borra y qué se conserva, exige el motivo y manda la huella; si el servidor rechaza, muestra el motivo y sigue
// abierta con el motivo escrito.

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params && Object.keys(params).length ? `${key} ${JSON.stringify(params)}` : key,
    i18n: { language: "es" },
  }),
}));

let roleKey = "admin";
let canUpdate = true;
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (p: string) => p === "work_order.update" && canUpdate, roleKey }),
}));

let staffId: string | null = "staff-me";
let staffLoading = false;
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: staffId ? { staff_id: staffId } : null, isLoading: staffLoading }),
}));

type Preview = {
  isError?: boolean;
  isSuccess?: boolean;
  isFetching?: boolean;
  data?: { can_delete: boolean; reason: string | null; summary: any; revision: string | null };
};
let preview: Preview = {};
const previewArgs: Array<[string | undefined, boolean]> = [];
const refetch = vi.fn();
vi.mock("@/hooks/useWorkOrderDeletionPreview", () => ({
  useWorkOrderDeletionPreview: (id: string | undefined, enabled: boolean) => {
    previewArgs.push([id, enabled]);
    return { ...preview, refetch };
  },
}));

const mutateAsync = vi.fn();
let isPending = false;
vi.mock("@/hooks/mutations/useWorkOrderDeletion", () => ({
  useDeleteWorkOrder: () => ({ mutateAsync, isPending }),
}));

import { WorkOrderDeleteButton } from "@/components/work-orders/WorkOrderDeleteButton";

const summary = {
  v: 1,
  engagement_id: "e-1",
  engagement_code: "2027.111.029",
  engagement_name: "Auditoria",
  currency: "BOB",
  approval_status: "Draft",
  risk_status: "Pending",
  budget_lines: { count: 9, budgeted_hours: 550 },
  expense_budget: { count: 0, amount: 0 },
  staffing_requirements: 0,
  payment_plan: { exists: true, exchange_rate: null, installments: 2, amount: 1000 },
  installment_notes: 0,
  worksheets_unlinked: [{ id: "ws-1", version: 1, status: "draft" }],
};

const draftWO = {
  wo_id: "wo-1",
  approval_status: "Draft",
  engagement: { funcion: 1, manager_id: "staff-me" },
};

const ok = (): Preview => ({
  isSuccess: true,
  data: { can_delete: true, reason: null, summary, revision: "rev-1" },
});

const button = () => screen.getByRole("button", { name: "workOrders.delete.button" });
const confirmButton = () => screen.getByRole("button", { name: "workOrders.delete.confirm" });

async function openAndType(reason = "Moneda equivocada") {
  const user = userEvent.setup();
  await user.click(button());
  await user.type(screen.getByLabelText("workOrders.delete.reasonLabel"), reason);
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  roleKey = "admin";
  canUpdate = true;
  staffId = "staff-me";
  staffLoading = false;
  preview = ok();
  previewArgs.length = 0;
  isPending = false;
});

describe("WorkOrderDeleteButton — quién lo ve", () => {
  it("admin: lo ve con la OT en Draft", () => {
    render(<WorkOrderDeleteButton workOrder={{ ...draftWO, engagement: { funcion: 1, manager_id: "x" } }} onDeleted={vi.fn()} />);
    expect(button()).toBeEnabled();
    expect(previewArgs.at(-1)).toEqual(["wo-1", true]);
  });

  it("admin: lo ve con la OT Rejected (aunque la ficha esté bloqueada para editar)", () => {
    render(<WorkOrderDeleteButton workOrder={{ ...draftWO, approval_status: "Rejected" }} onDeleted={vi.fn()} />);
    expect(button()).toBeEnabled();
  });

  it("nadie lo ve con la OT enviada o aprobada, y no se consulta la vista previa", () => {
    const { container, rerender } = render(
      <WorkOrderDeleteButton workOrder={{ ...draftWO, approval_status: "Pending_Approval" }} onDeleted={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<WorkOrderDeleteButton workOrder={{ ...draftWO, approval_status: "Approved" }} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    expect(previewArgs.every(([, enabled]) => enabled === false)).toBe(true);
  });

  it("gerente del encargo de Cliente con work_order.update: lo ve", () => {
    roleKey = "manager";
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    expect(button()).toBeEnabled();
  });

  it("gerente de otro encargo, sin work_order.update o en un no Cliente: no lo ve", () => {
    roleKey = "manager";
    const { container, rerender } = render(
      <WorkOrderDeleteButton workOrder={{ ...draftWO, engagement: { funcion: 1, manager_id: "otro" } }} onDeleted={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<WorkOrderDeleteButton workOrder={{ ...draftWO, engagement: { funcion: 2, manager_id: "staff-me" } }} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    canUpdate = false;
    rerender(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("mientras se resuelve el staff del gerente no se muestra", () => {
    roleKey = "manager";
    staffLoading = true;
    const { container } = render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("si el servidor dice FORBIDDEN o NOT_FOUND no se muestra", () => {
    preview = { isSuccess: true, data: { can_delete: false, reason: "WO_DELETE_FORBIDDEN", summary: null, revision: null } };
    const { container } = render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("WorkOrderDeleteButton — estado del botón", () => {
  it("bloqueada por firmas: deshabilitado con el motivo", () => {
    preview = { isSuccess: true, data: { can_delete: false, reason: "WO_DELETE_STATE", summary, revision: null } };
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
    expect(screen.getByText("workOrders.delete.errors.WO_DELETE_STATE")).toBeInTheDocument();
  });

  it("vista previa con error: deshabilitado con aviso", () => {
    preview = { isError: true };
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
    expect(screen.getByText("workOrders.delete.previewError")).toBeInTheDocument();
  });

  it("vista previa cargando: deshabilitado", () => {
    preview = {};
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
  });

  it("con cambios sin guardar: deshabilitado hasta guardarlos o descartarlos", () => {
    render(<WorkOrderDeleteButton workOrder={draftWO} isDirty onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
    expect(screen.getByText("workOrders.delete.unsavedChanges")).toBeInTheDocument();
  });

  it("la ficha está ocupada: deshabilitado", () => {
    render(<WorkOrderDeleteButton workOrder={draftWO} disabled onDeleted={vi.fn()} />);
    expect(button()).toBeDisabled();
  });
});

describe("WorkOrderDeleteButton — confirmación", () => {
  it("abre, pide de nuevo la vista previa y dice qué se borra y qué se conserva", async () => {
    const user = userEvent.setup();
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    await user.click(button());
    expect(refetch).toHaveBeenCalled();
    expect(screen.getByText(/workOrders\.delete\.budgetLines.*"count":9/)).toBeInTheDocument();
    expect(screen.getByText(/workOrders\.delete\.paymentPlan.*"count":2/)).toBeInTheDocument();
    expect(screen.queryByText(/workOrders\.delete\.expenseBudget/)).not.toBeInTheDocument();
    expect(screen.getByText("workOrders.delete.keeps")).toBeInTheDocument();
  });

  it("sin motivo (o solo espacios) no se puede confirmar", async () => {
    const user = userEvent.setup();
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    await user.click(button());
    expect(confirmButton()).toBeDisabled();
    await user.type(screen.getByLabelText("workOrders.delete.reasonLabel"), "   ");
    expect(confirmButton()).toBeDisabled();
  });

  it("el motivo se corta en 500 caracteres", async () => {
    const user = userEvent.setup();
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    await user.click(button());
    const box = screen.getByLabelText("workOrders.delete.reasonLabel") as HTMLTextAreaElement;
    expect(box.maxLength).toBe(500);
  });

  it("confirma con el motivo recortado y la huella, y avisa a la ficha con el resumen", async () => {
    mutateAsync.mockResolvedValue("wo-1");
    const onDeleted = vi.fn();
    const onDeletingChange = vi.fn();
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={onDeleted} onDeletingChange={onDeletingChange} />);
    const user = await openAndType("  Moneda equivocada  ");
    await user.click(confirmButton());
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(mutateAsync).toHaveBeenCalledWith({ woId: "wo-1", reason: "Moneda equivocada", expectedRevision: "rev-1" });
    expect(onDeleted).toHaveBeenCalledWith(summary);
    expect(onDeletingChange.mock.calls).toEqual([[true], [false]]);
  });

  it("cancelar no elimina", async () => {
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    const user = await openAndType();
    await user.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("doble clic: una sola llamada", async () => {
    let resolve: (v: string) => void = () => {};
    mutateAsync.mockReturnValue(new Promise<string>((r) => { resolve = r; }));
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    const user = await openAndType();
    await user.dblClick(confirmButton());
    resolve("wo-1");
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  });

  it("rechazo del servidor: el motivo queda en el diálogo abierto, con el texto escrito", async () => {
    mutateAsync.mockRejectedValue({ message: "WO_HAS_FUNDS: la OT esta en una solicitud de fondos" });
    const onDeleted = vi.fn();
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={onDeleted} />);
    const user = await openAndType("Moneda equivocada");
    await user.click(confirmButton());
    expect(await screen.findByText("workOrders.delete.errors.WO_HAS_FUNDS")).toBeInTheDocument();
    expect(screen.getByLabelText("workOrders.delete.reasonLabel")).toHaveValue("Moneda equivocada");
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("WO_DELETION_CHANGED: pide de nuevo la vista previa y avisa", async () => {
    mutateAsync.mockRejectedValue({ message: "WO_DELETION_CHANGED: la OT cambio" });
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    const user = await openAndType();
    refetch.mockClear();
    await user.click(confirmButton());
    expect(await screen.findByText("workOrders.delete.errors.WO_DELETION_CHANGED")).toBeInTheDocument();
    expect(refetch).toHaveBeenCalled();
  });

  it("error desconocido: mensaje genérico", async () => {
    mutateAsync.mockRejectedValue(new Error("boom"));
    render(<WorkOrderDeleteButton workOrder={draftWO} onDeleted={vi.fn()} />);
    const user = await openAndType();
    await user.click(confirmButton());
    expect(await screen.findByText("workOrders.delete.errors.generic")).toBeInTheDocument();
  });
});
