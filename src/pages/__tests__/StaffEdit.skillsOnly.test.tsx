import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * Ajuste TH skills (2026-12-07): admin (staff.update) ve el formulario de siempre; Talento Humano (competency.update
 * sin staff.update) ve la tarjeta de solo lectura + skills.
 */

let perms: string[] = [];

vi.mock("react-router-dom", () => ({
  useParams: () => ({ id: "s-1" }),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/hooks/usePageLeaveLock", () => ({
  usePageLeaveLock: () => ({ blocker: null, allowNextNavigation: vi.fn() }),
}));
vi.mock("@/components/ui/leave-page-dialog", () => ({ LeavePageDialog: () => null }));
vi.mock("@/hooks/useEmsData", () => ({
  useStaffFull: () => ({ data: [{ staff_id: "s-1", first_name: "Ana", last_name: "Pérez" }], isLoading: false }),
}));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: (p: string) => perms.includes(p) }),
}));
vi.mock("@/components/forms/StaffForm", () => ({ StaffForm: () => <div>full-form</div> }));
vi.mock("@/components/staff/StaffSkillsView", () => ({ StaffSkillsView: () => <div>skills-view</div> }));

import StaffEdit from "@/pages/StaffEdit";

describe("StaffEdit — vista según permisos", () => {
  it("admin (staff.update) ve el formulario completo", () => {
    perms = ["staff.read", "staff.update", "competency.update"];
    render(<StaffEdit />);
    expect(screen.getByText("full-form")).toBeInTheDocument();
    expect(screen.queryByText("skills-view")).not.toBeInTheDocument();
  });

  it("Talento Humano (competency.update sin staff.update) ve la tarjeta + skills", () => {
    perms = ["staff.read", "competency.update"];
    render(<StaffEdit />);
    expect(screen.getByText("skills-view")).toBeInTheDocument();
    expect(screen.queryByText("full-form")).not.toBeInTheDocument();
  });

  it("otro rol con solo staff.read sigue viendo el formulario (bloqueado) como hoy", () => {
    perms = ["staff.read"];
    render(<StaffEdit />);
    expect(screen.getByText("full-form")).toBeInTheDocument();
  });
});
