import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, CheckCircle2, Circle, CircleDot, MinusCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { FlowStep, FlowStepState, FlowSummary, FlowViewer } from "@/lib/installmentFlow";

const STEP_STYLE: Record<FlowStepState, { icon: typeof Circle; className: string }> = {
  done: { icon: CheckCircle2, className: "text-success" },
  current: { icon: CircleDot, className: "text-info font-medium" },
  warn: { icon: AlertCircle, className: "text-warning font-medium" },
  skip: { icon: MinusCircle, className: "text-muted-foreground/70 line-through" },
  todo: { icon: Circle, className: "text-muted-foreground/70" },
};

/** Las 4 etapas de una cuota en una línea: Confirmación, Solicitud, Facturada, Cobrada. */
export function InstallmentFlowSteps({ steps }: { steps: FlowStep[] }) {
  const { t } = useTranslation();
  return (
    <ol className="flex flex-wrap items-center gap-1 text-xs" aria-label={t("workOrders.paymentPlan.flow.stepsAria")}>
      {steps.map((step, i) => {
        const { icon: Icon, className } = STEP_STYLE[step.state];
        return (
          <Fragment key={step.key}>
            {i > 0 && <li aria-hidden className="h-px w-3 bg-border" />}
            <li
              className={cn("inline-flex items-center gap-1 whitespace-nowrap", className)}
              title={t(`workOrders.paymentPlan.flow.state_${step.state}`)}
              data-step={step.key}
              data-state={step.state}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {t(`workOrders.paymentPlan.flow.step_${step.key}`)}
              <span className="sr-only">: {t(`workOrders.paymentPlan.flow.state_${step.state}`)}</span>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}

type Tile = { key: keyof Omit<FlowSummary, "mine">; tone: "info" | "warning" | "destructive" | "muted" };

// Cada uno ve primero lo suyo; lo del otro va al final y apagado.
const MANAGER_TILES: Tile[] = [
  { key: "toConfirm", tone: "info" },
  { key: "toRequest", tone: "info" },
  { key: "returned", tone: "warning" },
];
const COLLECTIONS_TILES: Tile[] = [
  { key: "toInvoice", tone: "info" },
  { key: "toCollect", tone: "info" },
  { key: "overdue", tone: "destructive" },
];
const muted = (tiles: Tile[]): Tile[] => tiles.map((x) => ({ ...x, tone: "muted" }));

function tilesFor(viewer: FlowViewer): Tile[] {
  if (viewer === "manager") return [...MANAGER_TILES, ...muted(COLLECTIONS_TILES)];
  if (viewer === "collections") return [...COLLECTIONS_TILES, ...muted(MANAGER_TILES)];
  return [...MANAGER_TILES, ...COLLECTIONS_TILES];
}

const TONE: Record<Tile["tone"], string> = {
  info: "border-info/30 bg-info/5 text-info",
  warning: "border-warning/40 bg-warning/10 text-warning",
  destructive: "border-destructive/30 bg-destructive/5 text-destructive",
  muted: "border-border/60 bg-muted/10 text-muted-foreground",
};

/** Resumen del plan arriba de la tabla: cuántas cuotas hay en cada paso y cuántas le tocan a
 *  quien mira. Los contadores en cero se ven apagados para que salte lo que sí hay. */
export function InstallmentFlowSummary({ summary, viewer }: { summary: FlowSummary; viewer: FlowViewer }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-md border border-border/60 p-3" data-testid="installment-flow-summary">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{t("workOrders.paymentPlan.flow.summaryTitle")}</span>
        {viewer !== "other" && (
          <span
            data-testid="installment-flow-mine"
            className={cn(
              "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
              summary.mine > 0 ? "bg-primary/10 text-primary" : "bg-success/10 text-success",
            )}
          >
            {summary.mine > 0
              ? t("workOrders.paymentPlan.flow.mineCount", { count: summary.mine })
              : t("workOrders.paymentPlan.flow.mineNone")}
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {tilesFor(viewer).map(({ key, tone }) => {
          const value = summary[key];
          return (
            <div
              key={key}
              data-testid={`installment-flow-tile-${key}`}
              className={cn("rounded-md border px-3 py-2", value > 0 ? TONE[tone] : TONE.muted, value === 0 && "opacity-60")}
            >
              <div className="text-lg font-semibold tabular-nums leading-tight">{value}</div>
              <div className="text-xs">{t(`workOrders.paymentPlan.flow.tile_${key}`)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
