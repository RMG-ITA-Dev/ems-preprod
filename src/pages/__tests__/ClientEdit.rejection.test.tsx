import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §9.3): la ficha muestra el estado Rechazado con su
// motivo, ofrece Rechazar en Pendiente y deja al creador (y solo a él) corregir y reenviar.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, p?: Record<string, unknown>) => (p && Object.keys(p).length ? `${k} ${JSON.stringify(p)}` : k),
    i18n: { language: "es" },
  }),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ id: "cli-1" }) };
});

let client: Record<string, unknown> = {};
vi.mock("@/hooks/useEmsData", () => ({
  useClientsFull: () => ({ data: [client], isLoading: false, isError: false, refetch: vi.fn() }),
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: () => ({ blocker: { state: "unblocked" as const }, allowNextNavigation: vi.fn() }),
}));
vi.mock("@/components/ui/leave-page-dialog", () => ({ LeavePageDialog: () => null }));

let canUpdate = false;
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (p: string) => (p === "client.update" ? canUpdate : true) }),
}));
let myStaffId: string | null = "staff-creator";
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: myStaffId ? { staff_id: myStaffId } : null, isLoading: false }),
}));

vi.mock("@/components/clients/ClientEngagementsTable", () => ({ ClientEngagementsTable: () => null }));
vi.mock("@/components/clients/ClientActivationButton", () => ({ ClientActivationButton: () => null }));
vi.mock("@/components/clients/ClientDeleteButton", () => ({ ClientDeleteButton: () => null }));

let formProps: { resubmit?: boolean } | null = null;
vi.mock("@/components/forms/ClientForm", () => ({
  ClientForm: (props: any) => {
    formProps = props;
    return null;
  },
}));
let rejectionStatus: string | null = null;
vi.mock("@/components/clients/ClientRejectionButton", () => ({
  ClientRejectionButton: ({ status }: { status: string }) => {
    rejectionStatus = status;
    return null;
  },
}));

import ClientEdit from "../ClientEdit";

const rejected = {
  client_id: "cli-1",
  client_legal_name: "ACME",
  is_active: false,
  deactivated_at: null,
  rejected_at: "2026-12-02T15:00:00Z",
  rejection_reason: "Falta el NIT correcto",
  rejected_by: { first_name: "Cora", last_name: "Banzas" },
  created_by_staff_id: "staff-creator",
};

beforeEach(() => {
  client = { ...rejected };
  canUpdate = false;
  myStaffId = "staff-creator";
  formProps = null;
  rejectionStatus = null;
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <ClientEdit />
    </MemoryRouter>,
  );

describe("ClientEdit — rechazo", () => {
  it("Rechazado: badge, motivo, autor y fecha", () => {
    renderPage();
    expect(screen.getByText("client.reject.status")).toBeInTheDocument();
    expect(screen.getByText("Falta el NIT correcto")).toBeInTheDocument();
    expect(screen.getByText(/client\.reject\.rejectedBy/)).toHaveTextContent('"name":"Cora Banzas","date":"02/12/2026"');
  });

  it("el creador corrige: Guardar y reenviar, y el formulario en modo reenvío", () => {
    renderPage();
    expect(screen.getByRole("button", { name: "client.reject.saveAndResubmit" })).toBeInTheDocument();
    expect(screen.getByText("client.reject.resubmitHint")).toBeInTheDocument();
    expect(formProps?.resubmit).toBe(true);
  });

  it("otro usuario sin client.update no puede guardar", () => {
    myStaffId = "staff-otro";
    renderPage();
    expect(screen.queryByRole("button", { name: "client.reject.saveAndResubmit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "common.saveChanges" })).not.toBeInTheDocument();
    expect(screen.queryByText("client.reject.resubmitHint")).not.toBeInTheDocument();
    expect(formProps?.resubmit).toBe(false);
  });

  it("admin (client.update) guarda como siempre, sin reenviar, aunque sea el creador", () => {
    canUpdate = true;
    renderPage();
    expect(screen.getByRole("button", { name: "common.saveChanges" })).toBeInTheDocument();
    expect(formProps?.resubmit).toBe(false);
  });

  it("Pendiente: sin aviso de rechazo, y el botón Rechazar recibe el estado", () => {
    client = { ...rejected, rejected_at: null, rejection_reason: null, rejected_by: null };
    renderPage();
    expect(screen.getByText("client.pendingActivation")).toBeInTheDocument();
    expect(screen.queryByText("Falta el NIT correcto")).not.toBeInTheDocument();
    expect(rejectionStatus).toBe("pending");
  });
});
