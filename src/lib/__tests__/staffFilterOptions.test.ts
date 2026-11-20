import { describe, it, expect } from "vitest";
import { distinctStaffOptions, staffDisplayLabel } from "@/lib/staffFilterOptions";

// BUG 1118-240: opciones de Socio/Gerente derivadas de las filas visibles.

type Row = { id: string | null | undefined; name: string | null };

describe("staffDisplayLabel", () => {
  it("uses first + last name when both exist (trimmed)", () => {
    expect(staffDisplayLabel({ first_name: " Ana ", last_name: "Pérez ", short_name: "apérez" }, "—")).toBe("Ana Pérez");
  });

  it("falls back to short_name when a name part is missing", () => {
    expect(staffDisplayLabel({ first_name: "Ana", last_name: null, short_name: "apérez" }, "—")).toBe("apérez");
  });

  it("falls back to the given fallback when nothing exists", () => {
    expect(staffDisplayLabel({ first_name: "", last_name: null, short_name: "  " }, "—")).toBe("—");
    expect(staffDisplayLabel(null, "—")).toBe("—");
    expect(staffDisplayLabel(undefined, "—")).toBe("—");
  });
});

describe("distinctStaffOptions", () => {
  const opts = (rows: Row[] | null | undefined) =>
    distinctStaffOptions(rows, (r) => r.id, (r) => r.name, "—");

  it("dedupes by id and skips null/undefined ids", () => {
    expect(
      opts([
        { id: "p1", name: "Zoe" },
        { id: "p1", name: "Zoe" },
        { id: null, name: "Nobody" },
        { id: undefined, name: "Nobody" },
        { id: "p2", name: "Bruno" },
      ]),
    ).toEqual([
      { value: "p2", label: "Bruno" },
      { value: "p1", label: "Zoe" },
    ]);
  });

  it("sorts with Spanish collation (accented letters sort with their base letter)", () => {
    expect(
      opts([
        { id: "a", name: "Beto" },
        { id: "b", name: "Ángel" },
        { id: "c", name: "Carla" },
      ]).map((o) => o.label),
    ).toEqual(["Ángel", "Beto", "Carla"]);
  });

  it("keeps two different ids with the same label as two options", () => {
    expect(opts([{ id: "x", name: "Ana" }, { id: "y", name: "Ana" }])).toHaveLength(2);
  });

  it("uses the fallback when the label is empty or null", () => {
    expect(opts([{ id: "x", name: null }, { id: "y", name: "  " }]).map((o) => o.label)).toEqual(["—", "—"]);
  });

  it("returns [] for null/undefined input", () => {
    expect(opts(null)).toEqual([]);
    expect(opts(undefined)).toEqual([]);
  });
});
