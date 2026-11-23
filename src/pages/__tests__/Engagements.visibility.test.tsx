import React from "react";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

/**
 * BUG 1116-239 — pestañas de vista en Encargos (bugs/1116-239/plan_v2.md §c.2, §e).
 * Socio: "Mis encargos" | "Como SQR" (si tiene) | "Encargos de mi sociedad" (inicial).
 * Director: "Mis encargos" (inicial) | "Como SQR"; sin pestañas si no es SQR de nada.
 * El RPC (mockeado) ya decidió qué filas llegan; acá se prueba solo el reparto en pestañas.
 * DataTable es el REAL: el reinicio de página al cambiar de vista solo se ve con su paginación.
 */

beforeAll(() => {
  class MockResizeObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = MockResizeObserver;
  if (typeof Element !== "undefined" && !Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
  }
  if (typeof Element !== "undefined") Element.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: 1280 });
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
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
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

let mockRoleKey: string | null = "partner";
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ can: () => false, roleKey: mockRoleKey }),
}));

const ME = "staff-me";
const OTHER = "staff-other";
const MY_SOC = "soc-pelaez";
const OTHER_SOC = "soc-jauregui";
let mockStaff: { staffRecord: { staff_id: string; society_id: string } | null; isLoading: boolean } = {
  staffRecord: { staff_id: ME, society_id: MY_SOC },
  isLoading: false,
};
vi.mock("@/hooks/useCurrentStaff", () => ({
  useCurrentStaff: () => mockStaff,
}));

vi.mock("@/hooks/useEmsData", () => ({
  useSocieties: () => ({ data: [] }),
}));

type Row = {
  engagement_id: string;
  engagement_name: string;
  engagement_code: string;
  funcion: number | null;
  partner_id: string | null;
  manager_id: string | null;
  sqr_id: string | null;
  created_by_staff_id: string | null;
  partner: { staff_id: string; short_name: string } | null;
  manager: { staff_id: string; short_name: string } | null;
  client: { client_legal_name: string };
  society_id: string;
  society: null;
  work_order: null;
};

function row(id: string, over: Partial<Row> = {}): Row {
  const partner_id = over.partner_id ?? OTHER;
  const manager_id = over.manager_id ?? OTHER;
  const label = (sid: string | null) => (sid === ME ? "yo" : "otro");
  return {
    engagement_id: id,
    engagement_name: `Encargo ${id}`,
    engagement_code: `2026.231.${id}`,
    funcion: 1,
    sqr_id: null,
    created_by_staff_id: OTHER,
    society_id: MY_SOC,
    society: null,
    work_order: null,
    client: { client_legal_name: `Cliente ${id}` },
    ...over,
    partner_id,
    manager_id,
    partner: partner_id ? { staff_id: partner_id, short_name: label(partner_id) } : null,
    manager: manager_id ? { staff_id: manager_id, short_name: label(manager_id) } : null,
  };
}

// 25 encargos de Cliente de mi sociedad (más de una página de 20) + 1 de otra sociedad + 1 administrativo.
//  m1: Socio = yo · m2: Gerente = yo · ps: Socio y SQR = yo (solo en "Mis encargos")
//  sq: solo SQR = yo · cr: solo creado por mí (no cuenta) · s01..s20: de la sociedad, ajenos
//  xs: de OTRA sociedad donde soy Socio (bucket 2b del RPC): va en "Mis encargos", NO en "de mi sociedad"
const MINE = ["m1", "m2", "ps", "xs"];
const SQR_ONLY = ["sq"];
function buildRows(withSqr = true): Row[] {
  const rows: Row[] = [
    row("m1", { partner_id: ME }),
    row("m2", { manager_id: ME }),
    row("ps", { partner_id: ME, sqr_id: ME }),
    row("cr", { created_by_staff_id: ME }),
    row("xs", { partner_id: ME, society_id: OTHER_SOC }),
    ...Array.from({ length: 20 }, (_, i) => row(`s${String(i + 1).padStart(2, "0")}`)),
    row("adm", { funcion: 0, partner_id: ME }),
  ];
  if (withSqr) rows.splice(3, 0, row("sq", { sqr_id: ME }));
  return rows;
}

let mockRows: Row[] = buildRows();
vi.mock("@/hooks/usePortfolioEngagements", () => ({
  usePortfolioEngagements: () => ({ data: mockRows, isLoading: false }),
}));

import Engagements from "../Engagements";

function renderPage() {
  return render(
    <MemoryRouter>
      <Engagements />
    </MemoryRouter>,
  );
}

const visibleIds = () =>
  screen
    .queryAllByText(/^Encargo /)
    .map((el) => el.textContent!.replace("Encargo ", ""))
    .sort();

const tabLabels = () => screen.queryAllByRole("tab").map((tab) => tab.textContent);

beforeEach(() => {
  mockRoleKey = "partner";
  mockStaff = { staffRecord: { staff_id: ME, society_id: MY_SOC }, isLoading: false };
  mockRows = buildRows();
});

describe("Encargos — pestañas del Socio (1116-239)", () => {
  it("muestra Mis encargos, Como SQR y Encargos de mi sociedad con conteos; abre en la sociedad", () => {
    renderPage();
    expect(tabLabels()).toEqual([
      "engagement.scopeTabMine (4)",
      "engagement.scopeTabSqr (1)",
      "engagement.scopeTabSociety (25)",
    ]);
    expect(screen.getByRole("tab", { name: "engagement.scopeTabSociety (25)" })).toHaveAttribute(
      "data-state",
      "active",
    );
  });

  it("Encargos de mi sociedad: solo Cliente de MI sociedad; ni el administrativo ni el de otra sociedad", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(visibleIds()).not.toContain("adm");
    expect(visibleIds()).not.toContain("xs");
    expect(visibleIds()).toHaveLength(20); // primera página de 25
    const pager = screen.getByText("common.page").parentElement!;
    await user.click(within(pager).getAllByRole("button")[1]);
    expect(visibleIds()).toHaveLength(5);
    expect(visibleIds()).not.toContain("xs");
  });

  it("Mis encargos: solo donde soy Socio o Gerente; ni el solo-SQR ni el solo-creado", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: /scopeTabMine/ }));
    expect(visibleIds()).toEqual([...MINE].sort());
  });

  it("Como SQR: solo el solo-SQR; el que también firmo como Socio no se repite", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: /scopeTabSqr/ }));
    expect(visibleIds()).toEqual(SQR_ONLY);
  });

  it("sin encargos como SQR no aparece la pestaña Como SQR", () => {
    mockRows = buildRows(false);
    renderPage();
    expect(tabLabels()).toEqual(["engagement.scopeTabMine (4)", "engagement.scopeTabSociety (24)"]);
  });

  it("al cambiar de vista vuelve a la página 1 (no queda en una página vacía)", async () => {
    const user = userEvent.setup();
    renderPage();
    const pager = screen.getByText("common.page").parentElement!;
    await user.click(within(pager).getAllByRole("button")[1]); // página 2 de la sociedad
    expect(visibleIds()).toHaveLength(5);
    await user.click(screen.getByRole("tab", { name: /scopeTabMine/ }));
    expect(visibleIds()).toEqual([...MINE].sort());
  });

  it("mientras carga la ficha del usuario la tabla queda cargando, no vacía", () => {
    mockStaff = { staffRecord: null, isLoading: true };
    renderPage();
    expect(screen.queryByText("common.noResults")).not.toBeInTheDocument();
    expect(visibleIds()).toHaveLength(0);
  });

  it("si la ficha no llega (error o usuario sin ficha): sin pestañas y la lista completa del RPC, no 'Sin resultados'", () => {
    mockStaff = { staffRecord: null, isLoading: false };
    renderPage();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.queryByText("common.noResults")).not.toBeInTheDocument();
    expect(visibleIds()).toHaveLength(20); // 26 filas de Cliente, página 1
  });
});

describe("Encargos — pestañas del Director (1116-239)", () => {
  beforeEach(() => {
    mockRoleKey = "director";
  });

  it("con encargos como SQR: Mis encargos (inicial) y Como SQR, sin la sociedad", () => {
    // El RPC del Director solo trae lo asignado: Socio, Gerente o SQR.
    mockRows = buildRows().filter((r) => [...MINE, ...SQR_ONLY].includes(r.engagement_id));
    renderPage();
    expect(tabLabels()).toEqual(["engagement.scopeTabMine (4)", "engagement.scopeTabSqr (1)"]);
    expect(visibleIds()).toEqual([...MINE].sort());
  });

  it("sin encargos como SQR: sin pestañas, lista todo lo que trae el RPC", () => {
    mockRows = buildRows(false).filter((r) => MINE.includes(r.engagement_id));
    renderPage();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(visibleIds()).toEqual([...MINE].sort());
  });
});

describe("Encargos — otros roles sin pestañas (1116-239)", () => {
  it.each(["manager", "admin"])("%s: sin pestañas, todo lo de Cliente del RPC", (role) => {
    mockRoleKey = role;
    renderPage();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(visibleIds()).toHaveLength(20); // 26 filas de Cliente (sin filtro de sociedad), página 1
  });
});
