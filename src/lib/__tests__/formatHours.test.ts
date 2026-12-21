import { describe, it, expect } from "vitest";
import { formatHours, sumHours } from "@/lib/formatHours";

// 261215-horas_usadas (D16, CA-65): hasta dos decimales, sin ceros de relleno y con miles siempre.
describe("formatHours", () => {
  it.each([
    [10, "10", "10"],
    [10.5, "10,5", "10.5"],
    [10.25, "10,25", "10.25"],
    [1223.75, "1.223,75", "1,223.75"],
    [0, "0", "0"],
    [1000, "1.000", "1,000"],
  ])("%s -> es «%s», en «%s»", (value, es, en) => {
    expect(formatHours(value, "es")).toBe(es);
    expect(formatHours(value, "en")).toBe(en);
  });

  it("acepta es-BO / en-US como idioma y cae a inglés con idioma desconocido", () => {
    expect(formatHours(1223.75, "es-BO")).toBe("1.223,75");
    expect(formatHours(1223.75, "en-US")).toBe("1,223.75");
    expect(formatHours(1223.75, "")).toBe("1,223.75");
  });

  it("recorta a dos decimales y trata null/NaN como 0", () => {
    expect(formatHours(10.239, "en")).toBe("10.24");
    expect(formatHours(null, "en")).toBe("0");
    expect(formatHours(Number.NaN, "es")).toBe("0");
  });
});

describe("sumHours", () => {
  it("suma en centésimas: 0,1 + 0,2 = 0,3 exacto", () => {
    expect(sumHours([0.1, 0.2])).toBe(0.3);
  });
  it("ignora null/NaN", () => {
    expect(sumHours([1.25, null, undefined, Number.NaN, 2.5])).toBe(3.75);
  });
  it("vacío = 0", () => {
    expect(sumHours([])).toBe(0);
  });
});
