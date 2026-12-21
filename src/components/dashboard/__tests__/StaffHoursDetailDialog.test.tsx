import React from "react";
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StaffHoursDetailDialog } from "../StaffHoursDetailDialog";
import type { HoursDetailPayload, HoursDetailRow } from "@/components/dashboard/tabs/encargoOverviewTypes";

// 261215-horas_usadas (plan_v2 §5, §7.3, §9; CA-59..68, CA-91, CA-104): el detalle lee UN RPC
// (useEngagementHoursDetail), abre con todo el rango recibido, muestra rechazadas aparte (no
// suman), el aviso D37, la indicación de socio del encargo, el orden por categoría y nombre, los
// selectores que muestran el nombre del filtro y el Excel (RPC de exportación + descarga).

const mockDownloadReport = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/encargoHoursReportXlsx", () => ({
  downloadHoursReport: (...args: unknown[]) => mockDownloadReport(...args),
}));

const mockExportMutate = vi.fn();
const mockExportState = { isPending: false };
vi.mock("@/hooks/useEngagementHoursExport", () => {
  class HoursExportAccessDeniedError extends Error {}
  return {
    HoursExportAccessDeniedError,
    useEngagementHoursExport: () => ({ mutateAsync: mockExportMutate, isPending: mockExportState.isPending }),
  };
});

// MF-02: perder el acceso con el diálogo abierto invalida la pestaña para que EncargoTab limpie la selección.
const mockInvalidate = vi.fn();
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: (...args: unknown[]) => mockInvalidate(...args) }),
}));

if (typeof window !== "undefined") {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => undefined;
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => undefined;
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0
        ? `${key}(${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",")})`
        : key,
    i18n: { language: "en" },
  }),
}));

let mobile = false;
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => mobile }));

const mockToastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => mockToastError(...args) } }));

const mockHook = vi.fn();
vi.mock("@/hooks/useEngagementHoursDetail", () => ({
  useEngagementHoursDetail: (...args: unknown[]) => mockHook(...args),
}));

function row(overrides: Partial<HoursDetailRow> & { staff_id: string }): HoursDetailRow {
  return {
    staff_name: "Ana Gomez",
    category_id: "cat-senior",
    category_name: "Senior",
    category_display_order: 3,
    activity_id: "act-1",
    activity_code: "A01",
    activity_description: "Planificación",
    week_start: "2026-12-07",
    approved: 8,
    pending: 2,
    rejected: 0,
    own_category_name: "Senior",
    is_partner_exec: false,
    ...overrides,
  };
}

function payload(rows: HoursDetailRow[], inconsistencies: HoursDetailPayload["inconsistencies"] = []): HoursDetailPayload {
  return { meta: { selected_accessible: true, engagement_code: "SSU-001", engagement_name: "Banco" }, rows, inconsistencies };
}

function ok(rows: HoursDetailRow[], inconsistencies: HoursDetailPayload["inconsistencies"] = []) {
  mockHook.mockReturnValue({ data: payload(rows, inconsistencies), isLoading: false, isError: false, refetch: vi.fn() });
}

const defaultProps = {
  open: true,
  onOpenChange: vi.fn(),
  engagementId: "eng-001",
  engagementCode: "SSU-001",
  start: "2026-10-01",
  end: "2026-12-20",
};

const originalConsoleError = console.error.bind(console);
beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation((msg: unknown, ...rest: unknown[]) => {
    const s = typeof msg === "string" ? msg : "";
    if (s.includes("not wrapped in act") || s.includes("aria-describedby")) return;
    originalConsoleError(msg, ...rest);
  });
});
afterAll(() => {
  vi.mocked(console.error).mockRestore();
});

beforeEach(() => {
  vi.clearAllMocks();
  mobile = false;
  mockExportState.isPending = false;
  mockExportMutate.mockResolvedValue({ meta: { engagement_code: "SSU-001" }, categories: [], entries: [] });
  mockDownloadReport.mockResolvedValue(undefined);
  ok([]);
});

describe("StaffHoursDetailDialog", () => {
  it("(R5-02) móvil: tarjetas con los mismos números, subtotal por categoría y TOTAL; sin tabla", () => {
    mobile = true;
    ok([
      row({ staff_id: "s1", staff_name: "Ana G", approved: 8, pending: 2, rejected: 1 }),
      row({ staff_id: "s2", staff_name: "Luis P", approved: 4, pending: 0, rejected: 0 }),
    ]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const cards = screen.getByTestId("hours-detail-cards");
    const ana = within(cards).getByText("Ana G").closest("div.rounded-md") as HTMLElement;
    expect(ana).toHaveTextContent("Senior");
    expect(ana).toHaveTextContent("Planificación");
    expect(ana).toHaveTextContent("10"); // ejecutadas = 8 + 2
    const subtotal = within(cards).getByText(/dashboard.encargo.hoursDetail.subtotal/).closest("div.rounded-md") as HTMLElement;
    expect(subtotal).toHaveTextContent("12"); // aprobadas 8 + 4
    const total = within(cards).getByText("dashboard.encargo.hoursDetail.grandTotal").closest("div.rounded-md") as HTMLElement;
    expect(total).toHaveTextContent("14"); // ejecutadas 10 + 4
  });

  it("(R5-02) móvil: sin datos muestra el mensaje y con error de carga, el reintento", () => {
    mobile = true;
    ok([]);
    const { rerender } = render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByText("dashboard.encargo.hoursDetail.noData")).toBeInTheDocument();
    mockHook.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: vi.fn() });
    rerender(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByText("dashboard.encargo.hoursDetail.loadError")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "dashboard.encargo.hoursDetail.retry" })).toBeInTheDocument();
  });

  it("renderiza el título con open y no el contenido cerrado", () => {
    const { rerender } = render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByText("dashboard.encargo.hoursDetail.title")).toBeInTheDocument();
    rerender(<StaffHoursDetailDialog {...defaultProps} open={false} />);
    expect(screen.queryByText("dashboard.encargo.hoursDetail.title")).not.toBeInTheDocument();
  });

  it("(CA-60) pide el detalle con el rango recibido y solo al abrir", () => {
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(mockHook).toHaveBeenCalledWith("eng-001", "2026-10-01", "2026-12-20", true);
    expect(screen.getByText(/01\/10\/2026–20\/12\/2026/)).toBeInTheDocument();
  });

  it("abre con TODO el rango: sin filtros iniciales, ve todas las semanas", () => {
    ok([
      row({ staff_id: "s1", staff_name: "Ana G", week_start: "2026-11-30" }),
      row({ staff_id: "s2", staff_name: "Luis P", week_start: "2026-12-07" }),
    ]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByText("Ana G")).toBeInTheDocument();
    expect(screen.getByText("Luis P")).toBeInTheDocument();
  });

  it("muestra categoría, actividad, FY y semana FISCAL (07/12/2026 = 11 · FY 2027), rechazadas aparte y ejecutadas", () => {
    ok([row({ staff_id: "s1", approved: 8, pending: 2.25, rejected: 3 })]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    const data = screen.getByText("Ana Gomez").closest("tr")!;
    const cells = within(data).getAllByRole("cell").map((c) => c.textContent);
    expect(cells).toEqual(["Ana Gomez", "Senior", "A01 — Planificación", "2027", "11", "8", "2.25", "3", "10.25"]);
  });

  it("subtotal por categoría y total general suman lo filtrado; las rechazadas no entran en ejecutadas", () => {
    ok([
      row({ staff_id: "s1", approved: 8, pending: 2, rejected: 5 }),
      row({ staff_id: "s2", staff_name: "Luis P", category_name: "Socio", category_display_order: 1, approved: 4, pending: 0, rejected: 1 }),
    ]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    const total = screen.getByText("dashboard.encargo.hoursDetail.grandTotal").closest("tr")!;
    expect(within(total).getAllByRole("cell").map((c) => c.textContent)).toEqual(["", "dashboard.encargo.hoursDetail.grandTotal", "—", "—", "12", "2", "6", "14"]);
    expect(screen.getAllByText(/dashboard\.encargo\.hoursDetail\.subtotal/)).toHaveLength(2);
  });

  it("(CA-104) el socio del encargo imputado a Socio muestra «Director · socio del encargo»; el resto no", () => {
    ok([
      row({ staff_id: "p1", staff_name: "Socio Dir", category_name: "Socio", own_category_name: "Director", is_partner_exec: true }),
      row({ staff_id: "p2", staff_name: "Otro Dir", category_name: "Director", own_category_name: "Director", is_partner_exec: false }),
    ]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getAllByText("dashboard.encargo.partnerCategoryHint(category=Director)")).toHaveLength(1);
    expect(screen.getByText("Socio Dir").closest("tr")).toHaveTextContent("partnerCategoryHint");
  });

  it("(CA-91) aviso D37 plegable con las horas enviadas sin línea; no suman al total", () => {
    ok(
      [row({ staff_id: "s1", approved: 8, pending: 2 })],
      [
        { staff_name: "Ana Gomez", activity_code: "A01", date_worked: "2026-12-08", hours: 1.5 },
        { staff_name: "Luis P", activity_code: "A02", date_worked: "2026-12-09", hours: 2.5 },
      ],
    );
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByText("dashboard.encargo.hoursDetail.inconsistencies(hours=4)")).toBeInTheDocument();
    expect(screen.getByText(/Luis P · A02 · 09\/12\/2026 · 2\.5/)).toBeInTheDocument();
    const total = screen.getByText("dashboard.encargo.hoursDetail.grandTotal").closest("tr")!;
    expect(total).toHaveTextContent("10"); // ejecutadas del total: 8 + 2, sin las 4 h
  });

  it("sin inconsistencias no hay aviso", () => {
    ok([row({ staff_id: "s1" })]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.queryByText(/hoursDetail\.inconsistencies/)).not.toBeInTheDocument();
  });

  it("filtra por nombre", async () => {
    ok([row({ staff_id: "s1", staff_name: "Ana G" }), row({ staff_id: "s2", staff_name: "Luis P" })]);
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} />);
    await user.type(screen.getByPlaceholderText("dashboard.encargo.hoursDetail.filterByStaff"), "luis");
    expect(screen.getByText("Luis P")).toBeInTheDocument();
    expect(screen.queryByText("Ana G")).not.toBeInTheDocument();
  });

  it("filtra por actividad y por semana fiscal", async () => {
    ok([
      row({ staff_id: "s1", staff_name: "Ana G", activity_id: "act-1", activity_code: "A01", week_start: "2026-11-30" }),
      row({ staff_id: "s2", staff_name: "Luis P", activity_id: "act-2", activity_code: "A02", activity_description: "Ejecución", week_start: "2026-12-07" }),
    ]);
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} />);

    await user.click(screen.getByRole("combobox", { name: "dashboard.encargo.hoursDetail.filterByActivity" }));
    await user.click(await screen.findByRole("option", { name: "A02 — Ejecución" }));
    expect(screen.getByText("Luis P")).toBeInTheDocument();
    expect(screen.queryByText("Ana G")).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "dashboard.encargo.hoursDetail.filterByActivity" }));
    await user.click(await screen.findByRole("option", { name: "dashboard.encargo.hoursDetail.all" }));
    await user.click(screen.getByRole("combobox", { name: "dashboard.encargo.hoursDetail.filterByWeek" }));
    await user.click(await screen.findByRole("option", { name: "10 · FY 2027" }));
    expect(screen.getByText("Ana G")).toBeInTheDocument();
    expect(screen.queryByText("Luis P")).not.toBeInTheDocument();
  });

  it("(CA-68) error de carga: mensaje con reintento y Excel deshabilitado; no hay desglose", async () => {
    const refetch = vi.fn();
    mockHook.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByText("dashboard.encargo.hoursDetail.loadError")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /exportExcel/ })).toBeDisabled();
    expect(screen.queryByText("dashboard.encargo.hoursDetail.grandTotal")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "dashboard.encargo.hoursDetail.retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("cargando: Excel deshabilitado y esqueleto", () => {
    mockHook.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByRole("button", { name: /exportExcel/ })).toBeDisabled();
  });

  it("sin datos -> noData", () => {
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByText("dashboard.encargo.hoursDetail.noData")).toBeInTheDocument();
  });

  it("(CA-63) Excel: pide el RPC de exportación con el rango del diálogo (sin los filtros de pantalla) y descarga el reporte", async () => {
    ok([row({ staff_id: "s1", staff_name: "Ana G" }), row({ staff_id: "s2", staff_name: "Luis P" })]);
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} />);
    await user.type(screen.getByPlaceholderText("dashboard.encargo.hoursDetail.filterByStaff"), "luis");
    // Abrir el diálogo no pide el export: solo el clic.
    expect(mockExportMutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /exportExcel/ }));

    expect(mockExportMutate).toHaveBeenCalledTimes(1);
    expect(mockExportMutate).toHaveBeenCalledWith({ engagementId: "eng-001", start: "2026-10-01", end: "2026-12-20" });
    expect(mockDownloadReport).toHaveBeenCalledTimes(1);
    const [payload, reportT, lang] = mockDownloadReport.mock.calls[0] as [
      { meta: { engagement_code: string } },
      (key: string, vars?: Record<string, string>) => string,
      string,
    ];
    expect(payload.meta.engagement_code).toBe("SSU-001");
    expect(lang).toBe("en");
    expect(reportT("title")).toBe("dashboard.encargo.hoursDetail.report.title");
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("Excel: si el RPC falla avisa con un error y no descarga nada", async () => {
    ok([row({ staff_id: "s1" })]);
    mockExportMutate.mockRejectedValueOnce(new Error("boom"));
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} />);
    await user.click(screen.getByRole("button", { name: /exportExcel/ }));
    expect(mockDownloadReport).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith("dashboard.encargo.hoursDetail.exportError");
  });

  it("(MF-02) Excel: si el RPC responde «sin acceso» cierra el diálogo, invalida Encargo y no avisa de error ni descarga", async () => {
    const { HoursExportAccessDeniedError } = await import("@/hooks/useEngagementHoursExport");
    ok([row({ staff_id: "s1" })]);
    mockExportMutate.mockRejectedValueOnce(new HoursExportAccessDeniedError());
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole("button", { name: /exportExcel/ }));
    expect(mockDownloadReport).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "encargo"] });
  });

  it("(MF-02) el detalle con selected_accessible=false cierra el diálogo e invalida Encargo", () => {
    mockHook.mockReturnValue({
      data: { meta: { selected_accessible: false }, rows: [], inconsistencies: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    const onOpenChange = vi.fn();
    render(<StaffHoursDetailDialog {...defaultProps} onOpenChange={onOpenChange} />);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "encargo"] });
  });

  it("Excel: mientras el RPC está en curso el botón queda deshabilitado", () => {
    ok([row({ staff_id: "s1" })]);
    mockExportState.isPending = true;
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByRole("button", { name: /exportExcel/ })).toBeDisabled();
  });

  it("(CA-65) las horas fraccionadas se muestran con hasta dos decimales y sin ceros sobrantes", () => {
    ok([row({ staff_id: "s1", approved: 10.5, pending: 0.25, rejected: 0 })]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    const data = screen.getByText("Ana Gomez").closest("tr")!;
    const cells = within(data).getAllByRole("cell").map((c) => c.textContent);
    expect(cells.slice(5)).toEqual(["10.5", "0.25", "0", "10.75"]);
  });

  it("ordena por categoría (orden del desglose) y por nombre dentro de cada una, no por semana", () => {
    ok([
      row({ staff_id: "s1", staff_name: "Zoe", category_name: "Asistente", category_display_order: 8, week_start: "2026-12-07" }),
      row({ staff_id: "s2", staff_name: "Pepe", category_name: "Socio", category_display_order: 1, week_start: "2026-12-14" }),
      row({ staff_id: "s3", staff_name: "Ana", category_name: "Asistente", category_display_order: 8, week_start: "2026-12-14" }),
      row({ staff_id: "s4", staff_name: "Mario", category_name: "Gerente", category_display_order: 4, week_start: "2026-12-07" }),
    ]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    const order = screen
      .getAllByText(/^(Zoe|Pepe|Ana|Mario)$/)
      .map((el) => el.textContent);
    expect(order).toEqual(["Pepe", "Mario", "Ana", "Zoe"]);
  });

  it("los selectores muestran el nombre del filtro mientras no hay selección (no «Todos»)", () => {
    ok([row({ staff_id: "s1" })]);
    render(<StaffHoursDetailDialog {...defaultProps} />);
    expect(screen.getByRole("button", { name: "dashboard.encargo.hoursDetail.filterByCategory" })).toHaveTextContent(
      /^dashboard\.encargo\.hoursDetail\.category$/,
    );
    expect(screen.getByRole("combobox", { name: "dashboard.encargo.hoursDetail.filterByActivity" })).toHaveTextContent(
      /^dashboard\.encargo\.hoursDetail\.activity$/,
    );
    expect(screen.getByRole("combobox", { name: "dashboard.encargo.hoursDetail.fiscalYear" })).toHaveTextContent(
      /^dashboard\.encargo\.hoursDetail\.fiscalYear$/,
    );
    expect(screen.getByRole("combobox", { name: "dashboard.encargo.hoursDetail.filterByWeek" })).toHaveTextContent(
      /^dashboard\.encargo\.hoursDetail\.week$/,
    );
  });

  it("actividad: con una selección muestra esa opción; al elegir «Todos» vuelve al nombre del filtro", async () => {
    ok([row({ staff_id: "s1", activity_id: "act-2", activity_code: "A02", activity_description: "Ejecución" })]);
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} />);
    const trigger = () => screen.getByRole("combobox", { name: "dashboard.encargo.hoursDetail.filterByActivity" });

    await user.click(trigger());
    await user.click(await screen.findByRole("option", { name: "A02 — Ejecución" }));
    expect(trigger()).toHaveTextContent("A02 — Ejecución");

    await user.click(trigger());
    await user.click(await screen.findByRole("option", { name: "dashboard.encargo.hoursDetail.all" }));
    expect(trigger()).toHaveTextContent(/^dashboard\.encargo\.hoursDetail\.activity$/);
  });

  it("categorías: lista en orden del desglose con fila «Todos»; 1 -> su nombre, varias -> «N categorías», «Todos» limpia", async () => {
    ok([
      row({ staff_id: "s1", staff_name: "Ana", category_name: "Asistente", category_display_order: 8 }),
      row({ staff_id: "s2", staff_name: "Pepe", category_name: "Socio", category_display_order: 1 }),
      row({ staff_id: "s3", staff_name: "Mario", category_name: "Gerente", category_display_order: 4 }),
    ]);
    const user = userEvent.setup();
    render(<StaffHoursDetailDialog {...defaultProps} />);
    const trigger = () => screen.getByRole("button", { name: "dashboard.encargo.hoursDetail.filterByCategory" });

    await user.click(trigger());
    const labels = (await screen.findAllByRole("checkbox")).map((c) => c.closest("div")!.textContent);
    expect(labels).toEqual(["dashboard.encargo.hoursDetail.all", "Socio", "Gerente", "Asistente"]);

    await user.click(screen.getByRole("checkbox", { name: "Gerente" }));
    expect(trigger()).toHaveTextContent("Gerente");
    await user.click(screen.getByRole("checkbox", { name: "Socio" }));
    expect(trigger()).toHaveTextContent("dashboard.encargo.hoursDetail.nCategoriesSelected(count=2)");

    await user.click(screen.getByRole("checkbox", { name: "dashboard.encargo.hoursDetail.all" }));
    expect(trigger()).toHaveTextContent(/^dashboard\.encargo\.hoursDetail\.category$/);
  });
});
