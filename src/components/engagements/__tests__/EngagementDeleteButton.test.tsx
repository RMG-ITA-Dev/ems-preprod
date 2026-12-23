// Eliminar encargo (plan no_edicion §8): el botón aparece solo con permiso del servidor, la confirmación pide motivo y
// manda la huella de lo que se ve; los rechazos quedan dentro de la confirmación.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params && Object.keys(params).length ? `${key} ${JSON.stringify(params)}` : key,
    i18n: { language: "es" },
  }),
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (m: string) => toastError(m), success: vi.fn() } }));

type Preview = { isError?: boolean; isSuccess?: boolean; isFetching?: boolean; data?: any };
let preview: Preview = {};
const refetch = vi.fn();
vi.mock("@/hooks/useEngagementDeletionPreview", () => ({
  useEngagementDeletionPreview: () => ({ ...preview, refetch }),
}));

const mutateAsync = vi.fn();
let isPending = false;
vi.mock("@/hooks/mutations/useEngagementDeletion", () => ({
  useDeleteEngagement: () => ({ mutateAsync, isPending }),
}));

import { EngagementDeleteButton } from "@/components/engagements/EngagementDeleteButton";

const summary = {
  engagement_code: "2027.1",
  engagement_name: "Auditoría",
  wo_id: null,
  worksheets: 1,
  assignments: 2,
  timers: 0,
  hours: 12.5,
  people: 2,
  forecast_hours: 40,
  forecast_people: 1,
};
const ok = (): Preview => ({ isSuccess: true, data: { can_delete: true, reason: null, summary, revision: "rev-1" } });
const refused = (reason: string): Preview => ({
  isSuccess: true,
  data: { can_delete: false, reason, summary: null, revision: null },
});

const trigger = () => screen.getByRole("button", { name: "engagement.delete.button" });
const confirm = () => screen.getByRole("button", { name: "engagement.delete.confirm" });
const reasonField = () => screen.getByLabelText("engagement.delete.reasonLabel");
const element = (props: Partial<React.ComponentProps<typeof EngagementDeleteButton>> = {}) => (
  <EngagementDeleteButton engagementId="eng-1" onDeleted={vi.fn()} {...props} />
);

beforeEach(() => {
  vi.clearAllMocks();
  preview = ok();
  isPending = false;
});

describe("EngagementDeleteButton — visibilidad", () => {
  it.each([
    ["cargando", {} as Preview],
    ["con error", { isError: true } as Preview],
    ["con error y una respuesta anterior en caché", { ...ok(), isSuccess: false, isError: true } as Preview],
    ["sin permiso", refused("ENG_DELETE_FORBIDDEN")],
    ["con horas", refused("ENG_HAS_HOURS")],
    ["en otro estado", refused("ENG_DELETE_STATE")],
  ])("%s: no se muestra", (_name, value) => {
    preview = value;
    const { container } = render(element());
    expect(container).toBeEmptyDOMElement();
  });

  it("con permiso se muestra, y se deshabilita mientras la ficha guarda", () => {
    const { rerender } = render(element());
    expect(trigger()).toBeEnabled();
    rerender(element({ disabled: true }));
    expect(trigger()).toBeDisabled();
  });
});

describe("EngagementDeleteButton — confirmación", () => {
  it("vuelve a pedir la vista previa, muestra horas y pronósticos, y exige motivo", async () => {
    const user = userEvent.setup();
    render(element({ isDirty: true }));
    await user.click(trigger());

    expect(refetch).toHaveBeenCalled();
    expect(screen.getByText(/engagement\.delete\.confirmDescription/)).toHaveTextContent('{"count":2,"hours":"12,5"}');
    expect(screen.getByText(/engagement\.delete\.forecasts/)).toHaveTextContent('{"hours":"40"}');
    expect(screen.getByText("engagement.delete.unsavedChanges")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
    await user.type(reasonField(), "   ");
    expect(confirm()).toBeDisabled();
  });

  it("confirmar manda el motivo recortado y la huella, y avisa una sola vez", async () => {
    const user = userEvent.setup();
    mutateAsync.mockResolvedValue("eng-1");
    const onDeleted = vi.fn();
    render(element({ onDeleted }));
    await user.click(trigger());
    await user.type(reasonField(), "  duplicado  ");
    await user.dblClick(confirm());

    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync).toHaveBeenCalledWith({ engagementId: "eng-1", reason: "duplicado", expectedRevision: "rev-1" });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("ENG_DELETION_CHANGED: refresca, explica y sigue abierta", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue(new Error("ENG_DELETION_CHANGED: el encargo cambió"));
    const onDeleted = vi.fn();
    render(element({ onDeleted }));
    await user.click(trigger());
    await user.type(reasonField(), "duplicado");
    await user.click(confirm());

    expect(await screen.findByRole("alert")).toHaveTextContent("engagement.delete.errors.ENG_DELETION_CHANGED");
    expect(refetch).toHaveBeenCalledTimes(2);
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("rechazo al confirmar: el motivo queda dentro de la confirmación", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue(new Error("ENG_HAS_HOURS: horas"));
    render(element());
    await user.click(trigger());
    await user.type(reasonField(), "duplicado");
    await user.click(confirm());

    expect(await screen.findByRole("alert")).toHaveTextContent("engagement.delete.errors.ENG_HAS_HOURS");
  });

  it.each(["ENG_HAS_HOURS", "ENG_DELETE_STATE", "ENG_DELETE_FORBIDDEN"])(
    "%s con una vista previa en caché: vuelve a consultar y Eliminar queda deshabilitado",
    async (code) => {
      const user = userEvent.setup();
      mutateAsync.mockImplementation(async () => {
        // El refetch posterior al rechazo trae el veredicto vigente.
        refetch.mockImplementationOnce(() => {
          preview = refused(code);
        });
        throw new Error(`${code}: rechazo`);
      });
      const { rerender } = render(element());
      await user.click(trigger());
      await user.type(reasonField(), "duplicado");
      await user.click(confirm());
      rerender(element());

      expect(refetch).toHaveBeenCalledTimes(2);
      expect(confirm()).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "common.cancel" }));
      expect(screen.queryByRole("button", { name: "engagement.delete.button" })).not.toBeInTheDocument();
    },
  );

  it("ENG_REASON_INVALID no vuelve a consultar la elegibilidad", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue(new Error("ENG_REASON_INVALID: motivo"));
    render(element());
    await user.click(trigger());
    await user.type(reasonField(), "duplicado");
    await user.click(confirm());

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("ENG_NOT_FOUND al confirmar: avisa y sale de la ficha", async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValue(new Error("ENG_NOT_FOUND: el encargo no existe"));
    const onDeleted = vi.fn();
    render(element({ onDeleted }));
    await user.click(trigger());
    await user.type(reasonField(), "duplicado");
    await user.click(confirm());

    expect(toastError).toHaveBeenCalledWith("engagement.delete.errors.ENG_NOT_FOUND");
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("ENG_NOT_FOUND al refrescar: avisa y sale de la ficha", async () => {
    const user = userEvent.setup();
    const onDeleted = vi.fn();
    const { rerender } = render(element({ onDeleted }));
    await user.click(trigger());
    preview = refused("ENG_NOT_FOUND");
    rerender(element({ onDeleted }));

    expect(toastError).toHaveBeenCalledWith("engagement.delete.errors.ENG_NOT_FOUND");
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("cancelar no elimina", async () => {
    const user = userEvent.setup();
    render(element());
    await user.click(trigger());
    await user.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});
