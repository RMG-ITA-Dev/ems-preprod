import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import PersonalHoursChart from "../PersonalHoursChart";
import type { PersonalChartWeek, HoursBucket } from "@/components/dashboard/tabs/personalOverviewTypes";

// dash_personal (plan_v2.md §9.2, CA-04).

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}(${Object.values(opts).join(",")})` : key,
    i18n: { language: "es" },
  }),
}));

const item = (bucket: HoursBucket, hours: number, fn: 0 | 1 = 1, id = "e1") => ({
  engagement_id: id,
  engagement_code: id.toUpperCase(),
  engagement_name: null, client_short_name: "Corto",
  client_legal_name: "Legal",
  function_code: fn,
  bucket,
  hours,
});
const weeks: PersonalChartWeek[] = [
  { week_start: "2026-08-31", week_end: "2026-09-06", items: [] },
  { week_start: "2026-09-07", week_end: "2026-09-13", items: [] },
  { week_start: "2026-09-14", week_end: "2026-09-20", items: [] },
  {
    week_start: "2026-09-21",
    week_end: "2026-09-27",
    items: [item("approved", 24), item("no_line", 8), item("saved", 8, 0, "adm")],
  },
];

describe("PersonalHoursChart", () => {
  it("cuatro pares, en orden, con ambas barras sumando lo mismo", () => {
    render(<PersonalHoursChart weeks={weeks} />);
    const columns = screen.getAllByTestId("personal-chart-week");
    expect(columns).toHaveLength(4);
    const current = within(columns[3]);
    expect(current.getByText("dashboard.personal.units.hours(40)")).toBeInTheDocument();
    const functionBlocks = current.getByTestId("bar-function").querySelectorAll("[data-group]");
    expect([...functionBlocks].map((b) => [b.getAttribute("data-group"), b.getAttribute("data-hours")])).toEqual([
      ["administrative", "8"],
      ["client", "32"],
    ]);
  });

  it("la base de la primera barra es el encargo administrativo y las horas sin línea llevan trama", () => {
    render(<PersonalHoursChart weeks={weeks} />);
    const bar = screen.getAllByTestId("bar-engagement")[3];
    const blocks = [...bar.querySelectorAll("button")];
    expect(blocks[0].getAttribute("data-group")).toBe("administrative");
    expect(blocks.filter((b) => b.getAttribute("data-hatched") === "true").map((b) => b.getAttribute("data-bucket"))).toEqual([
      "no_line",
    ]);
  });

  it.each(["click", "focus"] as const)("el detalle abre con %s e identifica código, cliente, estado y horas", (how) => {
    render(<PersonalHoursChart weeks={weeks} />);
    const block = screen.getByRole("button", { name: /E1 – Corto · dashboard\.personal\.chart\.state\.approved/ });
    if (how === "click") fireEvent.click(block);
    else fireEvent.focus(block);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("dashboard.personal.chart.state.approved")).toBeInTheDocument();
    expect(within(dialog).getByText("dashboard.personal.units.hours(24)")).toBeInTheDocument();
    expect(within(dialog).getAllByText("E1 – Corto").length).toBeGreaterThan(0);
  });

  it("sin horas muestra el estado vacío", () => {
    render(<PersonalHoursChart weeks={weeks.slice(0, 3)} />);
    expect(screen.getByText("dashboard.personal.chart.empty")).toBeInTheDocument();
  });
});
