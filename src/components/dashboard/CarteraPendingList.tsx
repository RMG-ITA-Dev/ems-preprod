import { useTranslation } from "react-i18next";
import { CalendarClock } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatBsCompact, formatShortDate } from "@/components/dashboard/tabs/partnerOverviewAggregation";
import type {
  CarteraOverviewCollections,
  CarteraPendingItem,
  CarteraPendingState,
} from "@/components/dashboard/tabs/carteraOverviewTypes";

// «Pendientes» del bloque Facturación y cobranza (Cartera). Es la situación de HOY, no del período:
//   mora → facturación atrasada → próximos 7 días (por cobrar / por facturar).
// Un atraso no caduca: dura hasta que se factura / cobra o se reprograma. Los de más de 90 días se
// agrupan (facturación y cobro por separado) y cada grupo muestra SU MÁS ANTIGUO. Cada cuota se identifica
// por código del encargo y número de cuota (el cliente ya está en el filtro y va solo en el title); el ícono
// de reprogramar abre el plan de pagos de la OT y solo lo ve quien puede editarlo (can_reschedule, del servidor).

const STATE_KEY: Record<CarteraPendingState, string> = {
  billing_late: "billingLate",
  overdue: "overdue",
  billing_due_soon: "billingDueSoon",
  payment_due_soon: "paymentDueSoon",
};

const LATE_STATES: CarteraPendingState[] = ["billing_late", "overdue"];

interface Props {
  collections: CarteraOverviewCollections;
  /** Abre el plan de pagos de la OT (`/work-orders/:id?tab=payment`). */
  onReschedule: (woId: string) => void;
}

function RescheduleButton({ item, onReschedule }: { item: CarteraPendingItem; onReschedule: (woId: string) => void }) {
  const { t } = useTranslation();
  if (!item.can_reschedule) return <span className="w-3.5 shrink-0" aria-hidden />;
  return (
    <button
      type="button"
      className="shrink-0 text-muted-foreground hover:text-foreground"
      aria-label={t("dashboard.cartera.blocks.collections.pendingList.reschedule")}
      title={t("dashboard.cartera.blocks.collections.pendingList.reschedule")}
      onClick={() => onReschedule(item.wo_id)}
    >
      <CalendarClock className="h-3.5 w-3.5" />
    </button>
  );
}

function CuotaLabel({ item }: { item: Pick<CarteraPendingItem, "engagement_code" | "installment_number"> }) {
  const { t } = useTranslation();
  return (
    <>
      {item.engagement_code ?? "—"}
      {item.installment_number != null && (
        <> · {t("dashboard.cartera.blocks.collections.installmentShort", { number: item.installment_number })}</>
      )}
    </>
  );
}

function PendingRow({ item, onReschedule }: { item: CarteraPendingItem; onReschedule: (woId: string) => void }) {
  const { t, i18n } = useTranslation();
  const late = LATE_STATES.includes(item.state);
  const stateText = t(`dashboard.cartera.blocks.collections.pendingList.state.${STATE_KEY[item.state]}`);
  const when = late
    ? item.days > 0
      ? t("dashboard.cartera.blocks.collections.pendingList.days", { count: item.days })
      : ""
    : formatShortDate(item.date, i18n.language);
  return (
    <div className="flex items-center gap-2" data-testid="pending-row">
      <span className="truncate flex-1" title={item.client_legal_name}>
        <CuotaLabel item={item} />
      </span>
      <span className={cn("shrink-0", late ? "text-destructive" : "text-muted-foreground")}>
        {stateText}
        {when && ` · ${when}`}
      </span>
      <span className="font-mono shrink-0 w-12 text-right">{formatBsCompact(item.amount_bob)}</span>
      <RescheduleButton item={item} onReschedule={onReschedule} />
    </div>
  );
}

function AgedGroup({
  kind,
  group,
  onReschedule,
}: {
  kind: "billing" | "payment";
  group: { count: number; amount_bob: number; oldest: CarteraPendingItem | null };
  onReschedule: (woId: string) => void;
}) {
  const { t } = useTranslation();
  if (group.count === 0) return null;
  const oldest = group.oldest;
  return (
    <div className="rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1" data-testid={`pending-aged-${kind}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-destructive">
          {t(`dashboard.cartera.blocks.collections.pendingList.aged.${kind}`, { count: group.count })}
        </span>
        <span className="font-mono shrink-0">{formatBsCompact(group.amount_bob)}</span>
      </div>
      {oldest && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <span className="truncate flex-1" title={oldest.client_legal_name}>
            {t("dashboard.cartera.blocks.collections.pendingList.oldest")}: <CuotaLabel item={oldest} />
          </span>
          <span className="shrink-0">
            {t("dashboard.cartera.blocks.collections.pendingList.days", { count: oldest.days })}
          </span>
          <RescheduleButton item={oldest} onReschedule={onReschedule} />
        </div>
      )}
    </div>
  );
}

export function CarteraPendingList({ collections, onReschedule }: Props) {
  const { t } = useTranslation();
  const items = collections.pending ?? [];
  const aged = collections.pending_aged;
  const overdue = items.filter((i) => i.state === "overdue");
  const billingLate = items.filter((i) => i.state === "billing_late");
  const upcoming = items.filter((i) => i.state === "billing_due_soon" || i.state === "payment_due_soon");
  const open = collections.invoiced_open;
  const empty = items.length === 0 && (aged?.billing.count ?? 0) === 0 && (aged?.payment.count ?? 0) === 0;

  return (
    <div className="pt-2 border-t space-y-1">
      <p className="font-medium">{t("dashboard.cartera.blocks.collections.pendingList.title")}</p>
      {empty ? (
        <p className="text-muted-foreground">{t("dashboard.cartera.blocks.collections.pendingList.empty")}</p>
      ) : (
        <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
          {aged && <AgedGroup kind="payment" group={aged.payment} onReschedule={onReschedule} />}
          {overdue.map((i) => (
            <PendingRow key={i.installment_id} item={i} onReschedule={onReschedule} />
          ))}
          {aged && <AgedGroup kind="billing" group={aged.billing} onReschedule={onReschedule} />}
          {billingLate.map((i) => (
            <PendingRow key={i.installment_id} item={i} onReschedule={onReschedule} />
          ))}
          {upcoming.map((i) => (
            <PendingRow key={i.installment_id} item={i} onReschedule={onReschedule} />
          ))}
          {collections.pending_more > 0 && (
            <p className="text-muted-foreground">
              {t("dashboard.cartera.blocks.collections.pendingList.more", { count: collections.pending_more })}
            </p>
          )}
        </div>
      )}
      {open && open.count > 0 && (
        <p className="text-muted-foreground" data-testid="pending-invoiced-open">
          {t("dashboard.cartera.blocks.collections.pendingList.invoicedOpen", { count: open.count })} ·{" "}
          {formatBsCompact(open.amount_bob)}
        </p>
      )}
    </div>
  );
}
