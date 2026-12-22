import React from "react";
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { ManualEntryDialog } from "../ManualEntryDialog";

// BUG 0827-184: the Activity selector must be scoped by engagement.funcion, not the stored
// activity_required flag — funcion=1 (cliente) sees only its own practica's activities
// (never ADM); funcion 0/2/3 sees only ADM.

// BUG 1113-235: rol del usuario, controlable por test. Por defecto listo y general (roleKey null).
const authz = vi.hoisted(() => ({ status: "ready" as string, roleKey: null as string | null }));
vi.mock("@/hooks/useAuthorization", () => ({
  useAuthorization: () => ({ status: authz.status, roleKey: authz.roleKey, can: () => false, scope: () => null }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const ENGAGEMENTS = [
  { engagement_id: "eng-client", engagement_code: "E-CLI", engagement_name: "Client Eng", funcion: 1, practica: 1 },
  { engagement_id: "eng-adm", engagement_code: "E-ADM", engagement_name: "Admin Eng", funcion: 0, practica: null },
  { engagement_id: "eng-legacy", engagement_code: "E-LEG", engagement_name: "Legacy Eng", funcion: null, practica: 1 },
];

vi.mock("@/hooks/useManualEntryEngagements", () => ({
  useManualEntryEngagements: () => ({ data: ENGAGEMENTS }),
}));

vi.mock("@/hooks/useEmsData", () => ({
  useActivityCodes: () => ({
    data: [
      { activity_id: "adm-1", activity_code: "ADM", description: "Administrative", is_active: true, is_system: true },
      { activity_id: "aud-1", activity_code: "AUD-1", description: "Audit work", is_active: true, is_system: false, service: { code: 1 } },
      { activity_id: "aud-ita", activity_code: "AUD-A5", description: "Actividades IT Audit", is_active: true, is_system: false, service: { code: 1 }, specialty: "ita" },
      { activity_id: "aud-tax", activity_code: "AUD-A6", description: "Actividades Tax", is_active: true, is_system: false, service: { code: 1 }, specialty: "tax" },
      { activity_id: "tax-1", activity_code: "TAX-1", description: "Tax work", is_active: true, is_system: false, service: { code: 3 } },
    ],
  }),
}));

vi.mock("@/hooks/useAdminActivity", () => ({
  useAdminActivityId: () => "adm-1",
}));

vi.mock("@/components/tracker/EngagementCombobox", () => ({
  EngagementCombobox: ({
    engagements,
    value,
    onValueChange,
  }: {
    engagements: Array<{ engagement_id: string; engagement_name: string }>;
    value: string;
    onValueChange: (id: string) => void;
  }) => (
    <select
      data-testid="engagement-select"
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" />
      {engagements.map((eng) => (
        <option key={eng.engagement_id} value={eng.engagement_id}>
          {eng.engagement_name}
        </option>
      ))}
    </select>
  ),
}));

// Simplified native <select> so options are directly queryable in jsdom.
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    disabled?: boolean;
    children?: React.ReactNode;
  }) => (
    <select
      data-testid="activity-select"
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      {/* Sin opción vacía jsdom muestra la primera aunque el valor sea "". */}
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

function optionValues(select: HTMLSelectElement): string[] {
  return within(select)
    .queryAllByRole("option")
    .map((o) => (o as HTMLOptionElement).value)
    .filter((v) => v !== "");
}

describe("ManualEntryDialog activity scope (BUG 0827-184)", () => {
  it("funcion=1 (cliente): only the matching practica's activities, ADM excluded", () => {
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-client" } });

    const activitySelect = screen.getByTestId("activity-select") as HTMLSelectElement;
    expect(activitySelect).not.toBeDisabled();
    expect(optionValues(activitySelect)).toEqual(["aud-1"]);
  });

  it("funcion=0 (administrativa): activity selector disabled, ADM auto-assigned", () => {
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-adm" } });

    const activitySelect = screen.getByTestId("activity-select") as HTMLSelectElement;
    expect(activitySelect).toBeDisabled();
    expect(activitySelect.value).toBe("adm-1");
  });

  it("no engagement selected: activity selector disabled", () => {
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    const activitySelect = screen.getByTestId("activity-select") as HTMLSelectElement;
    expect(activitySelect).toBeDisabled();
  });

  it("funcion=null (legacy, unset): activity selector disabled and fails closed", () => {
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-legacy" } });

    const activitySelect = screen.getByTestId("activity-select") as HTMLSelectElement;
    expect(activitySelect).toBeDisabled();
    expect(optionValues(activitySelect)).toEqual([]);
  });
});

describe("ManualEntryDialog: actividades de Auditoría por rol (BUG 1113-235)", () => {
  afterEach(() => {
    authz.status = "ready";
    authz.roleKey = null;
  });

  it.each([
    ["ita_assistant", ["aud-ita"]],
    ["tax_manager", ["aud-tax"]],
    ["senior", ["aud-1"]],
    ["admin", ["aud-1", "aud-ita", "aud-tax"]],
  ])("%s ve %j", (role, expected) => {
    authz.roleKey = role;
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-client" } });
    expect(optionValues(screen.getByTestId("activity-select") as HTMLSelectElement)).toEqual(expected);
  });

  it("con el rol cargando no ofrece actividades de Auditoría", () => {
    authz.status = "loading";
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-client" } });
    expect(optionValues(screen.getByTestId("activity-select") as HTMLSelectElement)).toEqual([]);
  });

  it.each([
    ["ita_senior", "aud-ita"],
    ["tax_assistant", "aud-tax"],
  ])("%s: al elegir un encargo de Auditoría queda y se envía %s", (role, expected) => {
    authz.roleKey = role;
    const onSubmit = vi.fn();
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-client" } });
    expect((screen.getByTestId("activity-select") as HTMLSelectElement).value).toBe(expected);
    fireEvent.click(screen.getByRole("button", { name: "tracker.addEntry" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ engagement_id: "eng-client", activity_id: expected }),
    );
  });

  it.each([
    ["senior", "ready"],
    ["ita_senior", "loading"],
  ])("%s (%s): la actividad queda vacía y no se puede enviar", (role, status) => {
    authz.roleKey = role;
    authz.status = status;
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-client" } });
    expect((screen.getByTestId("activity-select") as HTMLSelectElement).value).toBe("");
    expect(screen.getByRole("button", { name: "tracker.addEntry" })).toBeDisabled();
  });

  it("encargo administrativo sin cambios para un especialista", () => {
    authz.roleKey = "ita_manager";
    render(<ManualEntryDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId("engagement-select"), { target: { value: "eng-adm" } });
    expect((screen.getByTestId("activity-select") as HTMLSelectElement).value).toBe("adm-1");
  });
});
