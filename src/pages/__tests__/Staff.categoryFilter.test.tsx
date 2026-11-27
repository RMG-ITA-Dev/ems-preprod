import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import Staff from "@/pages/Staff";

const { useServices } = vi.hoisted(() => ({ useServices: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => false }),
}));
vi.mock("@/hooks/useCanSeeAllEngagements", () => ({
  useCanSeeAllEngagements: () => false,
}));
vi.mock("@/hooks/useEmsData", () => ({
  useStaffFull: () => ({ data: [], isLoading: false }),
  useEngagements: () => ({ data: [] }),
  useCategories: () => ({
    data: [
      { category_id: "a", category_name: "Gerente AUD", practica_id: "aud" },
      { category_id: "c", category_name: "Gerente COM", practica_id: "com" },
      { category_id: "t", category_name: "Gerente TAX", practica_id: "tax" },
    ],
  }),
  useServices,
}));
vi.mock("@/components/data-table/DataTable", () => ({
  DataTable: ({ filters }: { filters: { options: { value: string; label: string }[] }[] }) => (
    <ul>{filters.flatMap((filter) => filter.options).map((option) => (
      <li key={option.value}>{option.label}</li>
    ))}</ul>
  ),
}));

describe("Staff category filter", () => {
  beforeEach(() => vi.resetAllMocks());

  it("hides categories only when their practice is explicitly inactive", () => {
    useServices.mockReturnValue({
      data: [
        { practica_id: "aud", is_active: true },
        { practica_id: "com", is_active: false },
      ],
    });
    render(<Staff />, { wrapper: MemoryRouter });
    expect(screen.getByText("Gerente AUD")).toBeInTheDocument();
    expect(screen.queryByText("Gerente COM")).not.toBeInTheDocument();
    expect(screen.getByText("Gerente TAX")).toBeInTheDocument();
  });

  it("keeps all categories while practices are loading", () => {
    useServices.mockReturnValue({ data: undefined });
    render(<Staff />, { wrapper: MemoryRouter });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });
});
