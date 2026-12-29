// Cobranzas Fase 8 — la pantalla de Cobranzas.
//
// Se prueban las decisiones que la pantalla toma por su cuenta, no el pintado:
//   * la escalera de estados del rol (nunca un "no autorizado" mientras carga);
//   * qué filtros manda al servidor, porque TODO el filtrado y la paginación ocurren allá;
//   * que cambiar un filtro vuelva a la primera página;
//   * que los totales se muestren por moneda, sin sumarlas entre sí.

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { CollectionsFilters, CollectionsResult } from "@/hooks/useCollections";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Select nativo: en jsdom el de Radix no se puede manipular directamente.
// Tabs nativos: los de Radix no cambian de valor con un click sintetico en jsdom.
vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ value, onValueChange, children }: { value?: string; onValueChange?: (v: string) => void; children?: React.ReactNode }) => (
    <div data-testid="tabs" data-value={value} onClick={(e) => {
      const v = (e.target as HTMLElement).getAttribute("data-value");
      if (v) onValueChange?.(v);
    }}>{children}</div>
  ),
  TabsList: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  TabsTrigger: ({ value, children }: { value: string; children?: React.ReactNode }) => (
    <button type="button" data-value={value}>{children}</button>
  ),
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value?: string; onValueChange?: (v: string) => void; children?: React.ReactNode }) => (
    <select value={value ?? ""} onChange={(e) => onValueChange?.(e.target.value)}>{children}</select>
  ),
  SelectTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) => <option value={value}>{children}</option>,
}));

// En jsdom el ancho real es fijo: el test decide si la pantalla se pinta como teléfono.
let mobile = false;
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => mobile }));

const authState = {
  roleKey: "collections_analyst" as string | null,
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
};
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ ...authState, can: () => false }),
}));

const emptyResult: CollectionsResult = {
  today: "2026-06-15",
  tab: "por_facturar",
  limit: 50,
  offset: 0,
  total_count: 0,
  page_rows: 0,
  totals: { por_facturar_mes: {}, facturado_sin_cobrar: {}, en_mora: {} },
  rows: [],
};

let lastFilters: CollectionsFilters | undefined;
let lastEnabled: boolean | undefined;
let result: CollectionsResult = emptyResult;

vi.mock("@/hooks/useCollections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useCollections")>();
  return {
    ...actual,
    // El hook real SIEMPRE se llama; lo que decide si sale la consulta es `enabled`. Por eso
    // el test mira `enabled` y no si el hook se invoco.
    useCollections: (filters: CollectionsFilters, enabled = true) => {
      lastFilters = filters;
      lastEnabled = enabled;
      return { data: enabled ? result : undefined, isLoading: false, isError: false };
    },
    useCollectionsFilterOptions: () => ({
      data: {
        societies: [{ society_id: "s1", name: "Sociedad A" }],
        practicas: [{ code: 1, name: "Auditoría", abbreviation: "AUD" }],
        managers: [{ staff_id: "m1", name: "Ana Gerente" }],
        currencies: ["BOB", "USD"],
      },
    }),
  };
});

// Solicitud de Facturacion (Fase 3): la solicitud se lee por id; los dialogos son dobles que
// exponen que se abrio y con que acciones.
const billing = vi.hoisted(() => ({ request: null as null | Record<string, unknown>, lastId: null as string | null }));
vi.mock("@/hooks/useBillingRequests", () => ({
  useBillingRequest: (id: string | null) => {
    billing.lastId = id;
    return { data: id ? billing.request : undefined };
  },
}));
vi.mock("@/components/forms/BillingRequestDialog", () => ({
  BillingRequestViewDialog: ({ request, actions }: { request: { request_id: string } | null; actions?: React.ReactNode }) =>
    request ? <div data-testid="view-dialog" data-request={request.request_id}>{actions}</div> : null,
  BillingRequestReturnDialog: ({ request }: { request: { request_id: string } | null }) =>
    request ? <div data-testid="return-dialog" data-request={request.request_id} /> : null,
}));

import Collections from "@/pages/Collections";

const renderPage = (url = "/collections") =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Collections />
      <LocationProbe />
    </MemoryRouter>,
  );

// La URL actual, para ver qué filtros quedan en ella.
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-search">{location.search}</div>;
}

beforeEach(() => {
  authState.roleKey = "collections_analyst";
  authState.isLoading = false;
  authState.isError = false;
  lastFilters = undefined;
  lastEnabled = undefined;
  result = emptyResult;
  mobile = false;
});

describe("Collections — acceso", () => {
  it("mientras el rol carga no muestra ni el contenido ni el 'no autorizado'", () => {
    // Un flash de "no autorizado" en cada carga enseña a la gente a ignorarlo.
    authState.isLoading = true;
    renderPage();
    expect(screen.queryByText("collections.forbidden")).not.toBeInTheDocument();
    expect(screen.queryByText("collections.tab_por_facturar")).not.toBeInTheDocument();
    expect(lastEnabled).toBe(false);
  });

  it("un fallo al leer el rol es un ERROR con reintento, no un veredicto de permiso", () => {
    authState.isError = true;
    renderPage();
    expect(screen.getByText("collections.roleLoadFailed")).toBeInTheDocument();
    expect(screen.queryByText("collections.forbidden")).not.toBeInTheDocument();
  });

  it("el gerente del encargo ve el aviso y la pantalla no consulta nada", () => {
    authState.roleKey = "manager";
    renderPage();
    expect(screen.getByText("collections.forbidden")).toBeInTheDocument();
    expect(lastEnabled).toBe(false);
  });

  it("el Analista de Contabilidad tampoco entra", () => {
    authState.roleKey = "accounting_analyst";
    renderPage();
    expect(screen.getByText("collections.forbidden")).toBeInTheDocument();
  });

  it("el Gerente de Contabilidad entra igual que el Analista de Cobranzas", () => {
    authState.roleKey = "accounting_manager";
    renderPage();
    expect(screen.queryByText("collections.forbidden")).not.toBeInTheDocument();
    expect(lastFilters?.tab).toBe("por_facturar");
  });
});

describe("Collections — agrupado y orden", () => {
  it("entra agrupado por OT y se lo pide así al servidor", () => {
    // Quien cobra trabaja orden por orden, no cuota suelta por cuota suelta. Y el orden es del
    // SERVIDOR: agrupar en el cliente sobre un orden por fecha partiría una orden de 12 cuotas
    // entre dos páginas.
    renderPage();
    expect(lastFilters?.order).toBe("ot");
  });

  it("sin agrupar, el orden vuelve a ser por fecha", () => {
    // Es el modo del día a día: lo que vence primero, primero.
    const { container } = renderPage();
    const agrupar = Array.from(container.querySelectorAll("select")).find((el) =>
      Array.from(el.options).some((o) => o.value === "ninguno"),
    );
    if (!agrupar) throw new Error("no se encontró el selector de agrupado");
    fireEvent.change(agrupar, { target: { value: "ninguno" } });
    expect(lastFilters?.order).toBe("fecha");
  });
});

describe("Collections — lo que le pide al servidor", () => {
  it("abre en 'Por facturar', que es lo primero que se revisa cada día", () => {
    renderPage();
    expect(lastFilters?.tab).toBe("por_facturar");
    expect(lastFilters?.offset).toBe(0);
  });

  it("cambiar de pestaña vuelve a la primera página", () => {
    result = { ...emptyResult, total_count: 300, page_rows: 300 };
    renderPage();
    fireEvent.click(screen.getByText("collections.tab_en_mora"));
    expect(lastFilters?.tab).toBe("en_mora");
    expect(lastFilters?.offset).toBe(0);
  });

  it("las páginas salen de page_rows, no del total de filas", () => {
    // Agrupado por OT, una orden que cruza el borde viaja entera en la página anterior. Con 51
    // filas y la última orden empezando en la fila 48, contar filas anunciaba una página 2
    // vacía; el servidor manda page_rows = 49 y hay una sola página.
    result = { ...emptyResult, total_count: 51, page_rows: 49 };
    renderPage();
    expect(screen.queryByText("common.next")).not.toBeInTheDocument();
  });

  it("manda la búsqueda al servidor, no filtra en memoria", () => {
    // La cartera entera no cabe en el navegador: filtrar acá obligaría a traerla toda.
    renderPage();
    fireEvent.change(screen.getByPlaceholderText("collections.searchPlaceholder"), {
      target: { value: "acme" },
    });
    expect(lastFilters?.search).toBe("acme");
  });

  it("un filtro nuevo devuelve a la primera página", () => {
    // Quedarse en la página 4 de un resultado que ahora tiene una sola deja la tabla vacía
    // sin explicar por qué. Como admin: es quien ve el selector de sociedad.
    authState.roleKey = "admin";
    result = { ...emptyResult, total_count: 300, page_rows: 300 };
    const { container } = renderPage();
    fireEvent.click(screen.getByText("common.next"));
    expect(lastFilters?.offset).toBe(50);
    const societySelect = container.querySelectorAll("select")[0];
    fireEvent.change(societySelect, { target: { value: "s1" } });
    expect(lastFilters?.societyId).toBe("s1");
    expect(lastFilters?.offset).toBe(0);
  });

  it("los selectores en 'Todos' no mandan filtro", () => {
    renderPage();
    expect(lastFilters?.societyId).toBeNull();
    expect(lastFilters?.practica).toBeNull();
    expect(lastFilters?.managerId).toBeNull();
    expect(lastFilters?.currency).toBeNull();
  });

  it("el interruptor de gastos ejecutados viaja al servidor", () => {
    // Tiene que sacarlos también de los TOTALES, y eso sólo puede decidirlo la RPC.
    renderPage();
    expect(lastFilters?.includeExpenseRows).toBe(true);
    fireEvent.click(screen.getByLabelText("collections.includeExpenseRows"));
    expect(lastFilters?.includeExpenseRows).toBe(false);
  });
});

describe("Collections — totales", () => {
  it("muestra un subtotal por moneda y nunca uno solo sumado", () => {
    result = {
      ...emptyResult,
      totals: {
        por_facturar_mes: { BOB: 1000 },
        facturado_sin_cobrar: { BOB: 5000, USD: 500 },
        en_mora: {},
      },
    };
    renderPage();
    // Bs y USD aparecen por separado; 5500 (la suma) no existe en ningún lado.
    expect(screen.getByText("5.000")).toBeInTheDocument();
    expect(screen.getByText("500")).toBeInTheDocument();
    expect(screen.queryByText("5.500")).not.toBeInTheDocument();
    expect(screen.queryByText("5,500")).not.toBeInTheDocument();
  });

  it("la fila muestra el monto acordado Y lo que queda por cobrar", () => {
    // Cobranzas Fase 9: mostrar solo el acordado diria que el cliente debe mas de lo que se le
    // va a cobrar, justo en la pantalla que existe para saber cuanto falta.
    result = {
      ...emptyResult,
      total_count: 1,
      rows: [{
        installment_id: "i1", installment_number: 1, installment_type: "fee",
        wo_id: "wo1", engagement_id: "e1", engagement_code: "RM-001", engagement_name: "Auditoría",
        client_id: "c1", client_legal_name: "Cliente Uno", unique_tax_id: "1",
        society_id: "s1", practica: 1, manager_id: "m1", manager_name: "Ana",
        amount: 1000, adjustments_total: -200, amount_effective: 800, exchange_difference_bob: 0,
        currency: "BOB", status: "Invoiced", calendar_state: "on_track",
        confirmation_status: null, agreed_invoice_date: "2026-06-01", agreed_payment_date: "2026-07-01",
        invoice_date_vigente: "2026-06-01", due_date_vigente: "2026-07-01",
        collection_invoice_date: "2026-06-01", payment_date_actual: null,
        fecha_relevante: "2026-07-01", days_overdue: 0, was_rescheduled: false, has_notes: false,
        contact: null,
      }],
    };
    renderPage();
    expect(screen.getByText("1.000")).toBeInTheDocument();
    expect(screen.getByText(/800/)).toBeInTheDocument();
  });

  it("las tres tarjetas comparten las MISMAS monedas, con 0 donde no tienen", () => {
    // Si cada tarjeta mostrara solo sus monedas, las tres tendrian distinta forma y no se
    // podrian comparar de un vistazo. Ademas un hueco no distingue "no hay nada pendiente en
    // esa moneda" de "esa moneda no existe en la cartera"; un 0 si.
    result = {
      ...emptyResult,
      totals: {
        por_facturar_mes: { USD: 100 },
        facturado_sin_cobrar: { BOB: 5000, USD: 500 },
        en_mora: {},
      },
    };
    const { container } = renderPage();
    const tarjetas = container.querySelectorAll(".font-mono.text-lg");
    // 3 tarjetas x 2 monedas: ninguna se saltea una fila.
    expect(tarjetas).toHaveLength(6);
    // La de "en mora" no tiene nada, pero igual muestra las dos en cero.
    const enMora = Array.from(tarjetas).slice(4).map((el) => el.textContent);
    expect(enMora).toEqual(["BOB0", "USD0"]);
  });

  it("sin nada que mostrar, el total dice '—' en vez de 0", () => {
    // Un 0 se lee como "no hay deuda"; el guion dice "no hay nada en esta categoría".
    renderPage();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });
});

describe("Collections — móvil", () => {
  const twoRowsOneWo = (): CollectionsResult => {
    const base = {
      installment_type: "fee" as const,
      wo_id: "wo1", engagement_id: "e1", engagement_code: "RM-001", engagement_name: "Auditoría",
      client_id: "c1", client_legal_name: "Cliente Uno", unique_tax_id: "1",
      society_id: "s1", practica: 1, manager_id: "m1", manager_name: "Ana",
      amount: 1000, adjustments_total: 0, amount_effective: 1000, exchange_difference_bob: 0,
      currency: "BOB", status: "Invoiced" as const, calendar_state: "on_track" as const,
      confirmation_status: null, agreed_invoice_date: "2026-06-01", agreed_payment_date: "2026-07-01",
      invoice_date_vigente: "2026-06-01", due_date_vigente: "2026-07-01",
      collection_invoice_date: "2026-06-01", payment_date_actual: null,
      fecha_relevante: "2026-07-01", days_overdue: 0, was_rescheduled: false, has_notes: false,
      contact: null,
    };
    return {
      ...emptyResult,
      total_count: 2,
      rows: [
        { ...base, installment_id: "i1", installment_number: 1 },
        { ...base, installment_id: "i2", installment_number: 2 },
      ],
    };
  };

  it("en un teléfono cada cuota es una tarjeta, no una fila de tabla", () => {
    // AGENTS.md, regla 7: la tabla de 9 columnas no entra en una pantalla angosta.
    mobile = true;
    result = twoRowsOneWo();
    const { container } = renderPage();
    expect(screen.getAllByTestId("collections-card")).toHaveLength(2);
    expect(container.querySelector("table")).toBeNull();
    // Agrupado por OT igual que en escritorio: un solo encabezado para las dos cuotas.
    expect(screen.getAllByText(/collections\.groupRowCount/)).toHaveLength(1);
  });

  it("en escritorio sigue la tabla", () => {
    result = twoRowsOneWo();
    const { container } = renderPage();
    expect(container.querySelector("table")).not.toBeNull();
    expect(screen.queryByTestId("collections-card")).toBeNull();
  });
});


describe("Collections — alcance por sociedad", () => {
  it("Cobranzas no ve el selector de sociedad: la RPC ya lo limita a la suya", () => {
    renderPage();
    expect(screen.queryByText("collections.filterSociety")).not.toBeInTheDocument();
    expect(screen.queryByText("Sociedad A")).not.toBeInTheDocument();
  });

  it("un enlace con ?sociedad= no filtra para Cobranzas y el parámetro se limpia de la URL", () => {
    renderPage("/collections?sociedad=s1&tab=en_mora");
    expect(lastFilters?.societyId).toBeNull();
    expect(screen.getByTestId("location-search").textContent).toBe("?tab=en_mora");
  });

  it("al limpiar la sociedad también vuelve a la primera página: la del enlace puede no existir", () => {
    renderPage("/collections?sociedad=s1&page=3&tab=en_mora");
    expect(screen.getByTestId("location-search").textContent).toBe("?tab=en_mora");
    expect(lastFilters?.offset).toBe(0);
  });

  it("el Gerente de Contabilidad tampoco ve el selector", () => {
    authState.roleKey = "accounting_manager";
    renderPage();
    expect(screen.queryByText("collections.filterSociety")).not.toBeInTheDocument();
  });

  it("admin sí ve el selector y su filtro viaja al servidor", () => {
    authState.roleKey = "admin";
    renderPage("/collections?sociedad=s1");
    expect(screen.getByText("collections.filterSociety")).toBeInTheDocument();
    expect(lastFilters?.societyId).toBe("s1");
  });
});

describe("Collections — solicitud de facturación (Fase 3)", () => {
  const pendingRow = (over: Record<string, unknown> = {}) => ({
    installment_id: "i1", installment_number: 1, installment_type: "fee" as const,
    wo_id: "wo1", engagement_id: "e1", engagement_code: "RM-001", engagement_name: "Auditoría",
    client_id: "c1", client_legal_name: "Cliente Uno", unique_tax_id: "1",
    society_id: "s1", practica: 1, manager_id: "m1", manager_name: "Ana",
    amount: 1000, adjustments_total: 0, amount_effective: 1000, exchange_difference_bob: 0,
    currency: "BOB", status: "Pending" as const, calendar_state: "billing_due_soon",
    confirmation_status: "confirmada", agreed_invoice_date: "2026-06-20", agreed_payment_date: "2026-07-20",
    invoice_date_vigente: "2026-06-20", due_date_vigente: "2026-07-20",
    collection_invoice_date: null, payment_date_actual: null,
    fecha_relevante: "2026-06-20", days_overdue: 0, was_rescheduled: false, has_notes: false,
    contact: null, billing_request_id: "req-1", billing_request_status: "enviada" as const,
    billing_request_exempt: false,
    ...over,
  });

  beforeEach(() => {
    billing.request = null;
    billing.lastId = null;
  });

  it("el filtro 'Solo con solicitud enviada' viaja al servidor y queda en la URL", () => {
    renderPage();
    expect(lastFilters?.billingRequest).toBeNull();
    fireEvent.click(screen.getByTestId("collections-only-requested"));
    expect(lastFilters?.billingRequest).toBe("enviada");
    expect(screen.getByTestId("location-search").textContent).toContain("solicitud=enviada");
  });

  it("fuera de 'Por facturar' el filtro no aplica ni se ofrece", () => {
    renderPage("/collections?tab=por_cobrar&solicitud=enviada");
    expect(lastFilters?.billingRequest).toBeNull();
    expect(screen.queryByTestId("collections-only-requested")).not.toBeInTheDocument();
  });

  it("la fila muestra el estado de la solicitud y abre la solicitud con Devolver e Ir a la OT", () => {
    result = { ...emptyResult, total_count: 1, rows: [pendingRow()] };
    billing.request = { request_id: "req-1", wo_id: "wo1", status: "enviada" };
    renderPage("/collections?agrupar=ninguno");
    const chip = screen.getByTestId("collections-billing-chip-i1");
    expect(chip).toHaveTextContent("workOrders.billingRequest.chip_enviada");
    fireEvent.click(chip);
    // El clic en la solicitud no navega a la OT (la fila sí lo haría).
    expect(screen.getByTestId("location-search").textContent).not.toContain("wo1");
    expect(billing.lastId).toBe("req-1");
    expect(screen.getByTestId("view-dialog")).toHaveAttribute("data-request", "req-1");

    fireEvent.click(screen.getByTestId("collections-billing-return"));
    expect(screen.getByTestId("return-dialog")).toHaveAttribute("data-request", "req-1");
    expect(screen.queryByTestId("view-dialog")).not.toBeInTheDocument();
  });

  it("una solicitud ya devuelta se puede ver, pero sin acciones", () => {
    result = { ...emptyResult, total_count: 1, rows: [pendingRow({ billing_request_status: "devuelta" })] };
    billing.request = { request_id: "req-1", wo_id: "wo1", status: "devuelta" };
    renderPage("/collections?agrupar=ninguno");
    fireEvent.click(screen.getByTestId("collections-billing-chip-i1"));
    expect(screen.getByTestId("view-dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("collections-billing-return")).not.toBeInTheDocument();
  });

  it("sin solicitud dice 'Sin solicitud'; exenta o de gastos no muestra nada", () => {
    result = {
      ...emptyResult,
      total_count: 3,
      rows: [
        pendingRow({ billing_request_id: null, billing_request_status: null }),
        pendingRow({ installment_id: "i2", billing_request_id: null, billing_request_status: null, billing_request_exempt: true }),
        pendingRow({ installment_id: "i3", installment_type: "expense_reimbursement", billing_request_id: null, billing_request_status: null }),
      ],
    };
    renderPage("/collections?agrupar=ninguno");
    expect(screen.getAllByText("workOrders.billingRequest.chip_none")).toHaveLength(1);
  });

  // Facturar sin solicitud (D8): la cuota facturada así lleva su marca en la bandeja, con quién y por qué.
  it("la cuota facturada sin solicitud lleva la marca; la facturada con solicitud no", () => {
    result = {
      ...emptyResult,
      total_count: 2,
      rows: [
        pendingRow({
          status: "Invoiced", billing_request_id: null, billing_request_status: null,
          invoiced_without_request: { reason: "Gerente de viaje", by_name: "Ana Cobranza", at: "2026-12-26T14:00:00Z" },
        }),
        pendingRow({ installment_id: "i2", status: "Invoiced", billing_request_status: "facturada", invoiced_without_request: null }),
      ],
    };
    renderPage("/collections?tab=por_cobrar&agrupar=ninguno");
    const chip = screen.getByTestId("collections-without-request-i1");
    expect(chip).toHaveTextContent("workOrders.billingRequest.chipWithoutRequest");
    expect(chip).toHaveAttribute("title", "workOrders.billingRequest.chipWithoutRequestTooltip");
    expect(screen.queryByTestId("collections-without-request-i2")).not.toBeInTheDocument();
  });
});
