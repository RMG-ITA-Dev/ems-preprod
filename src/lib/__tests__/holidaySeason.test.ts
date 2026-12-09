import { describe, expect, it } from "vitest";
import { isHolidaySeason } from "../holidaySeason";

describe("isHolidaySeason", () => {
  it.each([
    [new Date(2026, 11, 1), true],
    [new Date(2026, 11, 25), true],
    [new Date(2026, 11, 31), true],
    [new Date(2027, 0, 1), true],
    [new Date(2027, 0, 6, 23, 59), true],
    [new Date(2027, 0, 7), false],
    [new Date(2026, 10, 30, 23, 59), false],
    [new Date(2026, 6, 15), false],
  ])("%s -> %s", (date, expected) => {
    expect(isHolidaySeason(date)).toBe(expected);
  });
});
