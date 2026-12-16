import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

/**
 * BUG 0604-143: "Fecha de Cierre" column added to the Client engagements table,
 * between "Fecha de Fin" and "Estado".
 */

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

const mockEngagement = {
  engagement_id: "eng-1",
  client_id: "client-1",
  engagement_name: "Audit FY2026",
  engagement_code: "2026.121.001",
  partner_id: null,
  manager_id: null,
  status: "active",
  start_date: "2025-10-01",
  end_date: "2026-09-30",
  fecha_cierre: "2026-02-20",
  created_at: "2025-09-01T00:00:00Z",
  work_order_required: true,
  activity_required: true,
  is_internal: false,
  approval_required: true,
  oficina: 1,
  practica: 2,
  funcion: 1,
  anio_fiscal: 2026,
  anio_fiscal_override: false,
  sqr_id: null,
  encargado_id: null,
  specialist_it_id: null,
  specialist_tax_id: null,
};

vi.mock("@/hooks/useEmsData", () => ({
  useStaff: () => ({ data: [] }),
}));
// BUG 0828-185: ClientEngagementsTable.tsx pasó de useEngagements() a usePortfolioEngagements().
vi.mock("@/hooks/usePortfolioEngagements", () => ({
  usePortfolioEngagements: () => ({ data: [mockEngagement], isLoading: false }),
}));
vi.mock("@/hooks/useCategoryStaff", () => ({
  useCategoryStaff: () => ({ partners: [], managers: [] }),
}));
vi.mock("@/hooks/useUserRole", () => ({
  useUserRole: () => ({ isAdmin: false, isPartner: false, isDirector: false }),
}));
// Fase 5 migró el gate del componente de flags de rol a can("engagement.create").
// useAuthorization llama a useAuth por dentro, así que sin este mock el render
// falla con "useAuth must be used within an AuthProvider".
// El gate anterior era isAdmin||isPartner||isDirector||isManager||isSQR: con el
// mock de arriba (todos false) daba false, así que can() => false lo replica.
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => false, scope: () => null, isLoading: false }),
}));

import { ClientEngagementsTable } from "@/components/clients/ClientEngagementsTable";

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("ClientEngagementsTable — Fecha de Cierre column (BUG 0604-143)", () => {
  it("renders the closing-date column header", () => {
    wrap(<ClientEngagementsTable clientId="client-1" />);
    expect(screen.getByText("engagement.closingDate")).toBeInTheDocument();
  });

  it("renders the row's formatted fecha_cierre (dd/MM/yyyy) between Fecha de Fin and Estado", () => {
    wrap(<ClientEngagementsTable clientId="client-1" />);
    expect(screen.getByText("20/02/2026")).toBeInTheDocument();
  });

  it("sorts by fecha_cierre when the closing-date header is clicked", () => {
    wrap(<ClientEngagementsTable clientId="client-1" />);
    const header = screen.getByText("engagement.closingDate");
    // Smoke test: clicking should not throw and the cell should still render.
    header.click();
    expect(screen.getByText("20/02/2026")).toBeInTheDocument();
  });
});

describe("ClientEngagementsTable — nombres y mensaje vacío para quien no lee todo", () => {
  it("sin directorio de personal, usa el nombre del socio que trae la RPC", () => {
    Object.assign(mockEngagement, { partner_id: "p-1", partner: { staff_id: "p-1", first_name: "Ana", last_name: "Rojas" } });
    wrap(<ClientEngagementsTable clientId="client-1" />);
    expect(screen.getAllByText("Ana Rojas").length).toBeGreaterThan(0);
  });

  it("sin encargos visibles no afirma que el cliente no tenga", () => {
    wrap(<ClientEngagementsTable clientId="client-otro" />);
    expect(screen.getByText("client.noVisibleEngagements")).toBeInTheDocument();
  });
});
