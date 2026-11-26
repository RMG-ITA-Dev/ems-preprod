import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emptyHoursTrackingPayload, type HoursTrackingPayload } from "../hoursTrackingOverviewTypes";

// 1125-242 (plan_v2.md, Tests): se usa el DashboardProvider REAL y el hook REAL sobre un supabase
// simulado, para ejercitar de punta a punta el filtro de sociedad, el cambio de periodo y la
// ausencia de datos de la sociedad anterior.

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts && Object.keys(opts).length > 0) {
        return `${key}(${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",")})`;
      }
      return key;
    },
    i18n: { language: "en" },
  }),
}));

// Radix Select no se puede accionar bajo jsdom: se sustituye por un <select> nativo que conserva el
// contrato (value / onValueChange / SelectItem).
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <select data-testid="society-select" value={value ?? ""} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => <option value={value}>{children}</option>,
}));

let handler: (args: any) => Promise<{ data: unknown; error: unknown }>;
const mockRpc = vi.fn((_name: string, args: any) => ({ abortSignal: () => handler(args) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (name: string, args: any) => mockRpc(name, args) },
}));

let staffState: {
  staffRecord: { society_id: string | null } | null | undefined;
  isLoading: boolean;
  isError?: boolean;
  refetch?: () => unknown;
} = {
  staffRecord: { society_id: "soc-A" },
  isLoading: false,
};
vi.mock("@/hooks/useCurrentStaff", () => ({ useCurrentStaff: () => staffState }));

const mockExport = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/hoursTrackingExport", () => ({
  exportHoursTrackingToExcel: (...args: unknown[]) => mockExport(...args),
}));
const mockToastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...a: unknown[]) => mockToastError(...a) } }));

import { DashboardProvider, useDashboard } from "@/contexts/DashboardContext";
import { HoursTrackingTab, HoursTrackingFilters } from "../HoursTrackingTab";

function payloadFor(societyId: string | null, overrides: Partial<HoursTrackingPayload> = {}): HoursTrackingPayload {
  const base = emptyHoursTrackingPayload();
  return {
    ...base,
    meta: {
      ...base.meta,
      society_id: societyId,
      default_society_id: "soc-A",
      tracking_start: "2026-11-02",
      societies: [
        { society_id: "soc-A", name: "Sociedad A" },
        { society_id: "soc-B", name: "Sociedad B" },
      ],
    },
    hours_by_practice: [
      { practica_code: 1, practica_name: "Auditoría", client_hours: 120, admin_hours: 30 },
      { practica_code: null, practica_name: null, client_hours: 5, admin_hours: 0 },
    ],
    submission: {
      summary: { tracked_people: 10, up_to_date: 8, with_owed_weeks: 2 },
      people: [
        {
          staff_id: "p1",
          full_name: societyId === "soc-B" ? "Persona de B" : "Ana Pérez",
          society_name: "Sociedad A",
          practica_name: "Auditoría",
          owed_count: 2,
          overdue_count: 1,
          weeks: [
            { week_start: "2026-11-09", kind: "not_submitted", deadline_state: "overdue", saved_hours: 12 },
            { week_start: "2026-11-23", kind: "rejected", deadline_state: "pending", saved_hours: 8 },
          ],
        },
      ],
    },
    approvals: {
      lines: { approved: 6, rejected: 2, pending: 2 },
      by_approver: [
        {
          approver_staff_id: "m1",
          approver_name: "Marta Gerente",
          distinct_users: 3,
          weekly_timesheets: 4,
          pending_lines: 5,
          oldest_pending_since: "2026-11-10",
        },
        {
          approver_staff_id: null,
          approver_name: null,
          distinct_users: 1,
          weekly_timesheets: 1,
          pending_lines: 1,
          oldest_pending_since: "2026-11-12",
        },
      ],
    },
    ...overrides,
  };
}

/** Controles de prueba que mueven el estado real del contexto (periodo). */
function PeriodControls() {
  const { setYear, startDateStr } = useDashboard();
  return (
    <div>
      <span data-testid="start">{startDateStr}</span>
      <button onClick={() => setYear(2025)}>year-2025</button>
    </div>
  );
}

function renderTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <DashboardProvider defaultTab="seguimiento">
        <PeriodControls />
        <HoursTrackingFilters />
        <HoursTrackingTab />
      </DashboardProvider>
    </QueryClientProvider>,
  );
}

const rpcSocieties = () => mockRpc.mock.calls.map((c) => c[1].p_society_id);

describe("HoursTrackingTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    staffState = { staffRecord: { society_id: "soc-A" }, isLoading: false };
    handler = async (args) => ({ data: payloadFor(args.p_society_id), error: null });
  });

  it("renderiza los tres bloques con datos", async () => {
    renderTab();
    expect(await screen.findByTestId("hours-block")).toBeTruthy();
    expect(screen.getByTestId("submission-block")).toBeTruthy();
    expect(screen.getByTestId("approvals-block")).toBeTruthy();
    // Bloque 1: totales Cliente vs Administrativas (125 / 30)
    expect(screen.getByText(/dashboard\.seguimiento\.hours\.totals\(client=125\.0,admin=30\.0\)/)).toBeTruthy();
    // Bloque 2: KPI de personas
    expect(screen.getByText("10")).toBeTruthy();
    expect(screen.getByText("Ana Pérez")).toBeTruthy();
    // Bloque 3: porcentajes 60 / 20 / 20
    expect(screen.getByTestId("approval-pct-approved").textContent).toContain("60.0 %");
    expect(screen.getByTestId("approval-pct-rejected").textContent).toContain("20.0 %");
    expect(screen.getByTestId("approval-pct-pending").textContent).toContain("20.0 %");
    expect(screen.getByText(/dashboard\.seguimiento\.trackingStart\(date=02\/11\/2026\)/)).toBeTruthy();
  });

  it("una sola llamada al RPC en la carga en frío (Filtros y Tab comparten la query)", async () => {
    renderTab();
    await screen.findByTestId("hours-block");
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it("el filtro inicia con la sociedad del usuario", async () => {
    renderTab();
    await screen.findByTestId("hours-block");
    expect(rpcSocieties()).toEqual(["soc-A"]);
    expect((screen.getByTestId("society-select") as HTMLSelectElement).value).toBe("soc-A");
  });

  it("'Toda la firma' envía p_society_id = null", async () => {
    renderTab();
    await screen.findByTestId("hours-block");
    fireEvent.change(screen.getByTestId("society-select"), { target: { value: "__firm__" } });
    await waitFor(() => expect(rpcSocieties()).toEqual(["soc-A", null]));
  });

  it("elegir la otra sociedad vuelve a consultar con esa sociedad", async () => {
    renderTab();
    await screen.findByTestId("hours-block");
    fireEvent.change(screen.getByTestId("society-select"), { target: { value: "soc-B" } });
    await waitFor(() => expect(rpcSocieties()).toEqual(["soc-A", "soc-B"]));
    expect(await screen.findByText("Persona de B")).toBeTruthy();
  });

  it("un cambio de periodo vuelve a consultar con el nuevo rango", async () => {
    renderTab();
    await screen.findByTestId("hours-block");
    const firstStart = mockRpc.mock.calls[0][1].p_start;
    fireEvent.click(screen.getByText("year-2025"));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    expect(mockRpc.mock.calls[1][1].p_start).not.toBe(firstStart);
    expect(mockRpc.mock.calls[1][1].p_society_id).toBe("soc-A");
  });

  it("durante el cambio de sociedad no se muestran datos de la anterior", async () => {
    let resolveB: (v: { data: unknown; error: unknown }) => void = () => {};
    handler = (args) =>
      args.p_society_id === "soc-B"
        ? new Promise((r) => { resolveB = r; })
        : Promise.resolve({ data: payloadFor(args.p_society_id), error: null });
    renderTab();
    expect(await screen.findByText("Ana Pérez")).toBeTruthy();

    fireEvent.change(screen.getByTestId("society-select"), { target: { value: "soc-B" } });
    await waitFor(() => expect(screen.getByTestId("hours-tracking-loading")).toBeTruthy());
    expect(screen.queryByText("Ana Pérez")).toBeNull();
    expect(screen.queryByTestId("hours-block")).toBeNull();

    await act(async () => {
      resolveB({ data: payloadFor("soc-B"), error: null });
    });
    expect(await screen.findByText("Persona de B")).toBeTruthy();
  });

  it("durante el cambio de sociedad el selector conserva las opciones ya conocidas (R9)", async () => {
    let resolveB: (v: { data: unknown; error: unknown }) => void = () => {};
    handler = (args) =>
      args.p_society_id === "soc-B"
        ? new Promise((r) => { resolveB = r; })
        : Promise.resolve({ data: payloadFor(args.p_society_id), error: null });
    renderTab();
    await screen.findByText("Ana Pérez");

    fireEvent.change(screen.getByTestId("society-select"), { target: { value: "soc-B" } });
    await waitFor(() => expect(screen.getByTestId("hours-tracking-loading")).toBeTruthy());
    // Con la consulta pendiente sigue pudiendo elegirse cualquier sociedad (y volver a la anterior).
    expect(screen.getByRole("option", { name: "Sociedad A" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Sociedad B" })).toBeTruthy();
    await act(async () => {
      resolveB({ data: payloadFor("soc-B"), error: null });
    });
    await screen.findByText("Persona de B");
  });

  it("si la consulta de la sociedad elegida falla, el selector conserva las opciones (R9)", async () => {
    handler = async (args) =>
      args.p_society_id === "soc-B"
        ? { data: null, error: { message: "boom" } }
        : { data: payloadFor(args.p_society_id), error: null };
    renderTab();
    await screen.findByText("Ana Pérez");

    fireEvent.change(screen.getByTestId("society-select"), { target: { value: "soc-B" } });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Sociedad A" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Sociedad B" })).toBeTruthy();
  });

  it("si la ficha del usuario falla no se consulta la firma: error con reintento (R4)", async () => {
    const refetchStaff = vi.fn();
    staffState = { staffRecord: undefined, isLoading: false, isError: true, refetch: refetchStaff };
    renderTab();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(screen.queryByTestId("hours-block")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "dashboard.seguimiento.retry" }));
    expect(refetchStaff).toHaveBeenCalledTimes(1);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("los botones de la pestaña tienen altura táctil mínima en móvil (R6)", async () => {
    renderTab();
    await screen.findByTestId("hours-block");
    expect(
      screen.getByRole("button", { name: /dashboard.seguimiento.export.download/ }).className,
    ).toContain("min-h-[44px]");
  });

  it("expandir una persona muestra las semanas con sus insignias y fecha DD/MM/YYYY", async () => {
    renderTab();
    const toggle = await screen.findByRole("button", { name: /Ana Pérez/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("dashboard.seguimiento.submission.kind.not_submitted")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("dashboard.seguimiento.submission.weekOf(date=09/11/2026)")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.submission.weekOf(date=23/11/2026)")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.submission.kind.not_submitted")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.submission.kind.rejected")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.submission.deadline.overdue")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.submission.deadline.pending")).toBeTruthy();
    // Expandir no dispara otra consulta.
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it("tabla de aprobadores: columnas, 'Sin responsable' y fecha 'Enviada desde'", async () => {
    renderTab();
    await screen.findByTestId("approvals-block");
    for (const col of ["approver", "users", "timesheets", "lines", "since"]) {
      expect(screen.getByText(`dashboard.seguimiento.approvals.col.${col}`)).toBeTruthy();
    }
    expect(screen.getByText("Marta Gerente")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.noApprover")).toBeTruthy();
    expect(screen.getByText("10/11/2026")).toBeTruthy();
    expect(screen.getByText("12/11/2026")).toBeTruthy();
  });

  it("la fila sin práctica se rotula 'Sin práctica' (clave i18n)", async () => {
    renderTab();
    await screen.findByTestId("hours-block");
    // El gráfico no se dibuja bajo jsdom (sin ResizeObserver): se verifica a través del view-model
    // en hoursTrackingOverviewAggregation.test.ts; aquí solo que el bloque no se rompe con la fila.
    expect(screen.getByTestId("hours-block")).toBeTruthy();
  });

  it("estado de carga: esqueleto mientras no hay datos", async () => {
    handler = () => new Promise(() => {});
    renderTab();
    expect(await screen.findByTestId("hours-tracking-loading")).toBeTruthy();
  });

  it("estado de carga mientras la ficha del usuario no resolvió: no consulta", async () => {
    staffState = { staffRecord: null, isLoading: true };
    renderTab();
    expect(screen.getByTestId("hours-tracking-loading")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 10));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("estado de error: mensaje y reintento", async () => {
    handler = async () => ({ data: null, error: { message: "boom" } });
    renderTab();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("dashboard.seguimiento.error");
    handler = async (args) => ({ data: payloadFor(args.p_society_id), error: null });
    fireEvent.click(screen.getByText("dashboard.seguimiento.retry"));
    expect(await screen.findByTestId("hours-block")).toBeTruthy();
  });

  it("estado vacío: cada bloque muestra su mensaje y nada de NaN", async () => {
    handler = async () => ({ data: emptyHoursTrackingPayload(), error: null });
    renderTab();
    expect(await screen.findByText("dashboard.seguimiento.hours.empty")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.submission.empty")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.approvals.empty")).toBeTruthy();
    expect(screen.getByText("dashboard.seguimiento.approvals.byApproverEmpty")).toBeTruthy();
    expect(document.body.textContent).not.toContain("NaN");
  });

  describe("lista de personas: 10 y 'Mostrar todos (n)'; descarga de Excel", () => {
    function manyPeople(n: number) {
      return Array.from({ length: n }, (_, i) => ({
        staff_id: `p${i + 1}`,
        full_name: `Persona ${String(i + 1).padStart(2, "0")}`,
        society_name: "Sociedad A",
        practica_name: "Auditoría",
        owed_count: 1,
        overdue_count: 1,
        weeks: [{ week_start: "2026-11-09", kind: "not_submitted" as const, deadline_state: "overdue" as const, saved_hours: 0 }],
      }));
    }
    const withPeople = (n: number) => async (args: any) => ({
      data: payloadFor(args.p_society_id, {
        submission: { summary: { tracked_people: n, up_to_date: 0, with_owed_weeks: n }, people: manyPeople(n) },
      }),
      error: null,
    });

    it("con más de 10 personas muestra solo 10 y una fila 'Mostrar todos (n)' con el total", async () => {
      handler = withPeople(12);
      renderTab();
      await screen.findByText("Persona 01");
      expect(screen.getByText("Persona 10")).toBeTruthy();
      expect(screen.queryByText("Persona 11")).toBeNull();
      const more = screen.getByRole("button", { name: "dashboard.seguimiento.submission.showAll(count=12)" });
      expect(more.getAttribute("aria-expanded")).toBe("false");
    });

    it("'Mostrar todos' despliega la lista completa y permite volver a las 10 primeras", async () => {
      handler = withPeople(12);
      renderTab();
      fireEvent.click(await screen.findByRole("button", { name: "dashboard.seguimiento.submission.showAll(count=12)" }));
      expect(screen.getByText("Persona 11")).toBeTruthy();
      expect(screen.getByText("Persona 12")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "dashboard.seguimiento.submission.showLess(count=10)" }));
      expect(screen.queryByText("Persona 11")).toBeNull();
    });

    it("con 10 personas o menos no hay fila 'Mostrar todos'", async () => {
      handler = withPeople(10);
      renderTab();
      await screen.findByText("Persona 10");
      expect(screen.queryByRole("button", { name: /showAll/ })).toBeNull();
    });

    it("'Descargar Excel' exporta TODAS las personas (no solo las 10 visibles) con el nombre de la fecha del servidor", async () => {
      handler = async (args: any) => ({
        data: {
          ...payloadFor(args.p_society_id, {
            submission: { summary: { tracked_people: 12, up_to_date: 0, with_owed_weeks: 12 }, people: manyPeople(12) },
          }),
          meta: { ...payloadFor(args.p_society_id).meta, today: "2026-11-25" },
        },
        error: null,
      });
      renderTab();
      fireEvent.click(await screen.findByRole("button", { name: /dashboard\.seguimiento\.export\.download/ }));
      await waitFor(() => expect(mockExport).toHaveBeenCalledTimes(1));
      const [people, headers, filename] = mockExport.mock.calls[0];
      expect(people).toHaveLength(12);
      expect(headers.person).toBe("dashboard.seguimiento.export.person");
      expect(headers.kind.rejected).toBe("dashboard.seguimiento.submission.kind.rejected");
      expect(filename).toBe("dashboard.seguimiento.export.filenamePrefix_2026-11-25.xlsx");
    });

    it("'Descargar Excel' usa el fallback traducido cuando today es nulo", async () => {
      handler = async (args: any) => ({
        data: {
          ...payloadFor(args.p_society_id, {
            submission: { summary: { tracked_people: 12, up_to_date: 0, with_owed_weeks: 12 }, people: manyPeople(12) },
          }),
          meta: { ...payloadFor(args.p_society_id).meta, today: null as any },
        },
        error: null,
      });
      renderTab();
      fireEvent.click(await screen.findByRole("button", { name: /dashboard\.seguimiento\.export\.download/ }));
      await waitFor(() => expect(mockExport).toHaveBeenCalledTimes(1));
      const [, , filename] = mockExport.mock.calls[0];
      expect(filename).toBe("dashboard.seguimiento.export.filenamePrefix_dashboard.seguimiento.export.filenameFallback.xlsx");
    });

    it("si la exportación falla, avisa con un toast", async () => {
      mockExport.mockRejectedValueOnce(new Error("boom"));
      renderTab();
      fireEvent.click(await screen.findByRole("button", { name: /dashboard\.seguimiento\.export\.download/ }));
      await waitFor(() => expect(mockToastError).toHaveBeenCalledWith("dashboard.seguimiento.export.error"));
    });

    it("sin personas con deuda el botón de descarga está deshabilitado", async () => {
      handler = async () => ({ data: emptyHoursTrackingPayload(), error: null });
      renderTab();
      const btn = await screen.findByRole("button", { name: /dashboard\.seguimiento\.export\.download/ });
      expect((btn as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it("usuario sin sociedad: arranca en Toda la firma (p_society_id = null)", async () => {
    staffState = { staffRecord: { society_id: null }, isLoading: false };
    renderTab();
    await screen.findByTestId("hours-block");
    expect(rpcSocieties()).toEqual([null]);
    expect((screen.getByTestId("society-select") as HTMLSelectElement).value).toBe("__firm__");
  });
});
