import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { InstallmentNotesThread } from "../InstallmentNotesThread";
import type { InstallmentNote } from "@/hooks/useInstallmentNotes";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const mutation = { mutate: vi.fn(), isPending: false };
vi.mock("@/hooks/mutations", () => ({
  useAddInstallmentNote: () => mutation,
  useEditInstallmentNote: () => mutation,
  useDeleteInstallmentNote: () => mutation,
}));

const note = (id: string, body: string, day: number): InstallmentNote =>
  ({
    note_id: id,
    wo_id: "wo-1",
    installment_id: null,
    author_staff_id: "s-1",
    author_role: "manager",
    body,
    deleted_at: null,
    created_at: `2026-12-0${day}T10:00:00Z`,
    updated_at: `2026-12-0${day}T10:00:00Z`,
    author: { first_name: "Ana", last_name: "Perez" },
  }) as unknown as InstallmentNote;

describe("InstallmentNotesThread — la ultima nota se distingue", () => {
  it("solo la mas reciente lleva el borde amarillo", () => {
    render(
      <InstallmentNotesThread
        woId="wo-1"
        installmentId={null}
        notes={[note("n1", "vieja", 1), note("n2", "nueva", 2)]}
        canWrite={false}
      />,
    );
    const latest = screen.getByTestId("note-latest");
    expect(latest).toHaveTextContent("nueva");
    expect(latest).toHaveClass("border-warning/50");
    expect(screen.getAllByTestId("note-latest")).toHaveLength(1);
    expect(screen.getByText("vieja").closest("div[class*='border']")).not.toHaveClass("border-warning/50");
  });

  it("una sola nota es la ultima", () => {
    render(<InstallmentNotesThread woId="wo-1" installmentId={null} notes={[note("n1", "unica", 1)]} canWrite={false} />);
    expect(screen.getByTestId("note-latest")).toHaveTextContent("unica");
  });
});
