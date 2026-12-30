import { expect, test } from "bun:test";
import { fireHeat } from "./powerHeat";

test("the watts burn from 112% of threshold and are fully alight at twice it (the keyboard attack)", () => {
  expect(fireHeat(220, 220)).toBe(0);
  expect(fireHeat(245, 220)).toBe(0);
  expect(fireHeat(300, 220)).toBeGreaterThan(.1);
  expect(fireHeat(300, 220)).toBeLessThan(.4);
  expect(fireHeat(440, 220)).toBe(1);
  expect(fireHeat(484, 220)).toBe(1);
  // No threshold known, no fire.
  expect(fireHeat(900, 0)).toBe(0);
});
