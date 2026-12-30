import { expect, test } from "bun:test";
import { hillVerdict, readingRate } from "./trainerCheck";

const steady = (from: number, to: number, w: number) => Array.from({ length: (to - from) / 250 }, (_, i) => ({ t: from + (i + 1) * 250, w }));

test("the hill test sees resistance working when power climbs with the road", () => {
  const v = hillVerdict(steady(0, 6000, 150), 6000, steady(6000, 12000, 205), 12000);
  expect(v.works).toBe(true);
  expect(v.rise).toBeCloseTo(205 / 150 - 1, 5);
});

test("a trainer that ignores the hill is caught; a rider who stopped pedalling is asked instead", () => {
  expect(hillVerdict(steady(0, 6000, 150), 6000, steady(6000, 12000, 156), 12000).works).toBe(false);
  expect(hillVerdict(steady(0, 6000, 10), 6000, steady(6000, 12000, 30), 12000).works).toBeNull();
  expect(hillVerdict([], 6000, steady(6000, 12000, 200), 12000).works).toBeNull();
});

test("only the settled end of each step is judged", () => {
  // Power still ramping in the first seconds of the hill does not count.
  const hill = [...steady(6000, 9000, 150), ...steady(9000, 12000, 200)];
  expect(hillVerdict(steady(0, 6000, 150), 6000, hill, 12000).hillW).toBe(200);
});

test("reading rate counts the last three seconds", () => {
  expect(readingRate([100, 1100, 2100, 3100, 4100], 4100)).toBeCloseTo(1, 5);
  expect(readingRate([], 1000)).toBe(0);
});
