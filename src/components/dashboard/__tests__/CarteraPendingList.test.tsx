import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { CarteraPendingList } from "../CarteraPendingList";
import {
  emptyCarteraOverviewPayload,
  type CarteraOverviewCollections,
  type CarteraPendingItem,
} from "@/components/dashboard/tabs/carteraOverviewTypes";

// t() devuelve «clave(var=valor,…)».
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0
        ? `${key}(${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",")})`
        : key,
    i18n: { language: "en" },
  }),
}));

function item(o: Partial<CarteraPendingItem> & { installment_id: string }): CarteraPendingItem {
  return {
    wo_id: `wo-${o.installment_id}`,
    engagement_code: "2026.211.045",
    installment_number: 2,
    client_legal_name: "ARTEX BOLIVIA S.A.",
    state: "billing_late",
    date: "2026-12-16",
    days: 1,
    amount_bob: 4200,
    can_reschedule: true,
    ...o,
  };
}

function collections(o: Partial<CarteraOverviewCollections> = {}): CarteraOverviewCollections {
  return { ...emptyCarteraOverviewPayload().collections, ...o };
}

const K = "dashboard.cartera.blocks.collections.pendingList";

describe("CarteraPendingList", () => {
  it("sin pendientes muestra el mensaje vacío y ninguna fila", () => {
    render(<CarteraPendingList collections={collections()} onReschedule={vi.fn()} />);
    expect(screen.getByText(`${K}.empty`)).toBeInTheDocument();
    expect(screen.queryAllByTestId("pending-row")).toHaveLength(0);
  });

  it("cada cuota se identifica por código y número de cuota, con su estado y los días (no el cliente)", () => {
    render(
      <CarteraPendingList
        collections={collections({
          pending: [
            item({ installment_id: "m1", state: "overdue", days: 12, engagement_code: "2027.111.008", installment_number: 2 }),
            item({ installment_id: "b1", state: "billing_late", days: 1 }),
          ],
        })}
        onReschedule={vi.fn()}
      />,
    );
    const rows = screen.getAllByTestId("pending-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("2027.111.008 · dashboard.cartera.blocks.collections.installmentShort(number=2)");
    expect(rows[0]).toHaveTextContent(`${K}.state.overdue · ${K}.days(count=12)`);
    expect(rows[1]).toHaveTextContent(`${K}.state.billingLate · ${K}.days(count=1)`);
    expect(screen.queryByText("ARTEX BOLIVIA S.A.")).not.toBeInTheDocument();
  });

  it("orden por secciones: mora, facturación atrasada y próximos", () => {
    render(
      <CarteraPendingList
        collections={collections({
          pending: [
            item({ installment_id: "m1", state: "overdue", days: 5, engagement_code: "MORA" }),
            item({ installment_id: "b1", state: "billing_late", days: 3, engagement_code: "ATRASADA" }),
            item({ installment_id: "u1", state: "billing_due_soon", days: 6, date: "2026-12-24", engagement_code: "PROXIMA" }),
          ],
        })}
        onReschedule={vi.fn()}
      />,
    );
    const codes = screen.getAllByTestId("pending-row").map((r) => r.textContent!.split(" · ")[0]);
    expect(codes).toEqual(["MORA", "ATRASADA", "PROXIMA"]);
  });

  it("el ícono de reprogramar solo sale con can_reschedule y abre el plan de pagos de esa OT", () => {
    const onReschedule = vi.fn();
    render(
      <CarteraPendingList
        collections={collections({
          pending: [
            item({ installment_id: "a", can_reschedule: true, wo_id: "wo-A", engagement_code: "AAA" }),
            item({ installment_id: "b", can_reschedule: false, wo_id: "wo-B", engagement_code: "BBB" }),
            item({ installment_id: "c", can_reschedule: true, state: "billing_due_soon", wo_id: "wo-C", engagement_code: "CCC", date: "2026-12-24" }),
          ],
        })}
        onReschedule={onReschedule}
      />,
    );
    const rows = screen.getAllByTestId("pending-row");
    expect(within(rows[0]).getByRole("button")).toBeInTheDocument();
    expect(within(rows[1]).queryByRole("button")).not.toBeInTheDocument();
    // también en los próximos por facturar
    expect(within(rows[2]).getByRole("button")).toBeInTheDocument();
    fireEvent.click(within(rows[2]).getByRole("button"));
    expect(onReschedule).toHaveBeenCalledWith("wo-C");
  });

  it("los atrasos de más de 90 días se agrupan por tipo y cada grupo muestra su más antiguo", () => {
    const onReschedule = vi.fn();
    render(
      <CarteraPendingList
        collections={collections({
          pending_aged: {
            billing: { count: 3, amount_bob: 302076, oldest: item({ installment_id: "o1", wo_id: "wo-old", engagement_code: "2027.111.038", installment_number: 1, days: 213 }) },
            payment: { count: 2, amount_bob: 90000, oldest: item({ installment_id: "o2", state: "overdue", engagement_code: "2025.111.001", installment_number: 4, days: 120, can_reschedule: false }) },
          },
        })}
        onReschedule={onReschedule}
      />,
    );
    const billing = screen.getByTestId("pending-aged-billing");
    expect(billing).toHaveTextContent(`${K}.aged.billing(count=3)`);
    expect(billing).toHaveTextContent("2027.111.038 · dashboard.cartera.blocks.collections.installmentShort(number=1)");
    expect(billing).toHaveTextContent(`${K}.days(count=213)`);
    fireEvent.click(within(billing).getByRole("button"));
    expect(onReschedule).toHaveBeenCalledWith("wo-old");
    const payment = screen.getByTestId("pending-aged-payment");
    expect(payment).toHaveTextContent(`${K}.aged.payment(count=2)`);
    expect(payment).toHaveTextContent("2025.111.001");
    expect(within(payment).queryByRole("button")).not.toBeInTheDocument(); // sin permiso
    expect(screen.queryByText(`${K}.empty`)).not.toBeInTheDocument();
  });

  it("muestra «+N más» y la línea de facturadas por cobrar (para que facturar no borre el rastro)", () => {
    render(
      <CarteraPendingList
        collections={collections({
          pending: [item({ installment_id: "a" })],
          pending_more: 18,
          invoiced_open: { count: 19, amount_bob: 2066113 },
        })}
        onReschedule={vi.fn()}
      />,
    );
    expect(screen.getByText(`${K}.more(count=18)`)).toBeInTheDocument();
    expect(screen.getByTestId("pending-invoiced-open")).toHaveTextContent(`${K}.invoicedOpen(count=19)`);
  });
});
