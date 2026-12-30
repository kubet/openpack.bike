import { expect, test } from "bun:test";
import { detectClimbs, climbCategory } from "./climbs";

/** A loop-free route along x with a given elevation profile y(s). */
const route = (length: number, y: (s: number) => number) => Array.from({ length: Math.round(length / 15) + 1 }, (_, i) => ({ x: i * 15, y: y(i * 15), z: 0 }));

test("finds a climb, trims its flat run-in and run-out, and rates it", () => {
  // 3 km flat, 5 km at 6 % (with a 300 m easier bit in the middle), 3 km flat.
  const y = (s: number) => s < 3000 ? 0 : s < 8000 ? (s - 3000) * .06 - (s > 5500 && s < 5800 ? (s - 5500) * .06 : s >= 5800 ? 18 : 0) : 282;
  const [climb, ...rest] = detectClimbs(route(11000, y), false, 11000);
  expect(rest.length).toBe(0);
  expect(climb.kind).toBe("kom");
  expect(Math.abs(climb.startS - 3000)).toBeLessThan(250);
  expect(Math.abs(climb.endS - 8000)).toBeLessThan(250);
  expect(climb.name).toMatch(/Cat 3 climb · 5\.\d km at 5\.\d%/);
});

test("rolling or flat roads have no climbs; categories follow length × grade", () => {
  expect(detectClimbs(route(20000, s => Math.sin(s / 300) * 4), false, 20000)).toEqual([]);
  expect(detectClimbs(route(20000, () => 80), false, 20000)).toEqual([]);
  expect(climbCategory(10000)).toBe("Cat 4");
  expect(climbCategory(90000)).toBe("HC");
  expect(climbCategory(3000)).toBeNull();
});
