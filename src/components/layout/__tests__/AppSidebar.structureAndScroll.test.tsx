import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "../AppSidebar";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ signOut: vi.fn() }),
}));

vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => ({ data: { staff_id: "staff-1" } }),
}));

vi.mock("@/hooks/useFundRequests", () => ({
  useManagesAnyOt: () => ({ data: true }),
}));

const authState: { can: (p: string) => boolean; roleKey: string } = {
  can: () => true,
  roleKey: "accounting_manager",
};

vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => authState,
}));

function renderSidebar() {
  return render(
    <MemoryRouter>
      <SidebarProvider>
        <AppSidebar />
      </SidebarProvider>
    </MemoryRouter>,
  );
}

describe("AppSidebar — Estructura, Orden, Gastos y Scroll", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("renderiza la sección Operaciones en el orden exacto solicitado", () => {
    renderSidebar();

    const tracker = screen.getByText("nav.tracker");
    const timesheet = screen.getByText("nav.timeSheet");
    const assignments = screen.getByText("nav.myAssignments");
    const approvals = screen.getAllByText("nav.timesheetApprovals")[0];
    const risks = screen.getByText("nav.risks");
    const collections = screen.getByText("nav.collections");

    // Verificar que los enlaces correspondan a sus URLs
    expect(tracker.closest("a")).toHaveAttribute("href", "/tracker");
    expect(timesheet.closest("a")).toHaveAttribute("href", "/timesheet");
    expect(assignments.closest("a")).toHaveAttribute("href", "/timesheet/assignments");
    expect(approvals.closest("a")).toHaveAttribute("href", "/timesheet/approvals");
    expect(risks.closest("a")).toHaveAttribute("href", "/risks");
    expect(collections.closest("a")).toHaveAttribute("href", "/collections");

    // Verificar el orden relativo en el DOM
    const allLinks = screen.getAllByRole("link").map((el) => el.getAttribute("href"));
    const trackerIdx = allLinks.indexOf("/tracker");
    const timesheetIdx = allLinks.indexOf("/timesheet");
    const assignmentsIdx = allLinks.indexOf("/timesheet/assignments");
    const approvalsIdx = allLinks.indexOf("/timesheet/approvals");
    const risksIdx = allLinks.indexOf("/risks");
    const collectionsIdx = allLinks.indexOf("/collections");

    expect(trackerIdx).toBeLessThan(timesheetIdx);
    expect(timesheetIdx).toBeLessThan(assignmentsIdx);
    expect(assignmentsIdx).toBeLessThan(approvalsIdx);
    expect(approvalsIdx).toBeLessThan(risksIdx);
    expect(risksIdx).toBeLessThan(collectionsIdx);
  });

  it("renderiza la sección Gastos (nav.expenses) con sus ítems en orden", () => {
    renderSidebar();

    expect(screen.getByText("nav.expenses")).toBeInTheDocument();

    const allLinks = screen.getAllByRole("link").map((el) => el.getAttribute("href"));
    const workOrdersExpIdx = allLinks.indexOf("/fund-requests/work-orders");
    const fundRequestsIdx = allLinks.indexOf("/fund-requests");
    const fundApprovalsIdx = allLinks.indexOf("/fund-requests/approvals");
    const fundDisbursementsIdx = allLinks.indexOf("/fund-requests/disbursements");

    expect(workOrdersExpIdx).toBeGreaterThan(-1);
    expect(fundRequestsIdx).toBeGreaterThan(workOrdersExpIdx);
    expect(fundApprovalsIdx).toBeGreaterThan(fundRequestsIdx);
    expect(fundDisbursementsIdx).toBeGreaterThan(fundApprovalsIdx);
  });

  it("ubica Gastos entre Operaciones y Administración", () => {
    renderSidebar();

    const groupLabels = screen.getAllByText(/nav\.(main|operations|expenses|administration)/).map((el) => el.textContent);
    const opIdx = groupLabels.indexOf("nav.operations");
    const expIdx = groupLabels.indexOf("nav.expenses");
    const adminIdx = groupLabels.indexOf("nav.administration");

    expect(opIdx).toBeLessThan(expIdx);
    expect(expIdx).toBeLessThan(adminIdx);
  });

  it("utiliza espaciado mt-3 entre secciones para reducir a la mitad la separación", () => {
    const { container } = renderSidebar();
    const groupsWithMt = container.querySelectorAll(".mt-3");
    expect(groupsWithMt.length).toBeGreaterThan(0);
    const groupsWithMt6 = container.querySelectorAll(".mt-6");
    expect(groupsWithMt6.length).toBe(0);
  });

  it("guarda y restaura la posición del scroll al remontar", () => {
    sessionStorage.setItem("sidebar_scroll_top", "240");
    const { container, unmount } = renderSidebar();

    const scrollContainer = container.querySelector('[data-sidebar="content"]') as HTMLDivElement;
    expect(scrollContainer).toBeInTheDocument();
    expect(scrollContainer.scrollTop).toBe(240);

    // Simular un nuevo scroll
    fireEvent.scroll(scrollContainer, { target: { scrollTop: 350 } });
    expect(sessionStorage.getItem("sidebar_scroll_top")).toBe("350");

    unmount();

    // Al volver a montar otro sidebar, debe restaurar 350
    const { container: container2 } = renderSidebar();
    const scrollContainer2 = container2.querySelector('[data-sidebar="content"]') as HTMLDivElement;
    expect(scrollContainer2.scrollTop).toBe(350);
  });
});
