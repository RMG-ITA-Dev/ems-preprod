import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// O7 (notif): `?tab=` decide la pestana inicial de /fund-requests/approvals.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/data-table/DataTable", () => ({
  DataTable: () => <div data-testid="datatable" />,
}));

vi.mock("@/hooks/useFundRequests", () => ({
  useFundRequests: () => ({ data: [], isLoading: false }),
  useManagesAnyOt: () => ({ data: true, isLoading: false }),
}));
vi.mock("@/hooks/useFundRequestExpenseCounts", () => ({
  useFundRequestExpenseCounts: () => ({ data: {} }),
}));
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ staffRecord: { staff_id: "s1" } }),
}));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => true, isLoading: false }),
}));

import FundRequestApprovals, { parseApprovalTab } from "../FundRequestApprovals";

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <FundRequestApprovals />
    </MemoryRouter>,
  );

const activeTab = () =>
  screen
    .getAllByRole("tab")
    .find((el) => el.getAttribute("data-state") === "active")
    ?.textContent;

describe("parseApprovalTab", () => {
  it.each(["pending", "approved", "returned", "expenses"])("acepta %s", (v) => {
    expect(parseApprovalTab(v)).toBe(v);
  });

  it("cae a pending con null, vacio o un valor invalido", () => {
    expect(parseApprovalTab(null)).toBe("pending");
    expect(parseApprovalTab("")).toBe("pending");
    expect(parseApprovalTab("x")).toBe("pending");
  });
});

describe("FundRequestApprovals — pestana inicial (CA-O7-01..03)", () => {
  it("?tab=expenses abre Gastos por aprobar", () => {
    renderAt("/fund-requests/approvals?tab=expenses");
    expect(activeTab()).toContain("fundRequest.tabs.expensesToApprove");
  });

  it("sin parametro abre Pendientes", () => {
    renderAt("/fund-requests/approvals");
    expect(activeTab()).toContain("fundRequest.tabs.pending");
  });

  it("?tab=x abre Pendientes", () => {
    renderAt("/fund-requests/approvals?tab=x");
    expect(activeTab()).toContain("fundRequest.tabs.pending");
  });

  it("el usuario puede cambiar de pestana a mano despues de aterrizar", () => {
    renderAt("/fund-requests/approvals?tab=expenses");
    const approved = screen.getByRole("tab", { name: /fundRequest\.tabs\.approved/ });
    fireEvent.mouseDown(approved);
    fireEvent.click(approved);
    expect(activeTab()).toContain("fundRequest.tabs.approved");
  });
});
