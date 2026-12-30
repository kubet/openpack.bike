import { expect, test } from "bun:test";
import { BIKE, riderCdA } from "./bikes";

test("a rider's drag area grows with body mass (Heil's frontal area and the bike's), the bike's own at 75 kg", () => {
  expect(riderCdA(75)).toBeCloseTo(BIKE.dragCoef * .45, 10);
  expect(riderCdA(50)).toBeCloseTo(.26, 2);
  expect(riderCdA(95)).toBeCloseTo(.371, 2);
  expect(riderCdA(110)).toBeGreaterThan(riderCdA(95));
  // Out of range weights are the range's ends.
  expect(riderCdA(500)).toBe(riderCdA(200));
});
