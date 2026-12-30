import { expect, test } from "bun:test";
import { climbAhead, routeClimbs } from "./climbAhead";

// A 10 km loop: flat, then 2 km at 6% from 4 km to 6 km, then down.
const height = (s: number) => s < 4000 ? 0 : s < 6000 ? (s - 4000) * .06 : Math.max(0, 120 - (s - 6000) * .04);
const points = Array.from({ length: 201 }, (_, i) => ({ x: i * 50, y: height(i * 50), z: 0 }));

test("a climb is found with its length, gain and grade, and announced before it starts", () => {
  const climbs = routeClimbs(points, false, 10000, height);
  expect(climbs.length).toBe(1);
  const [c] = climbs;
  expect(c.length).toBeGreaterThan(1500);
  expect(c.grade).toBeGreaterThan(.05);
  expect(c.gain).toBeGreaterThan(90);
  // 1.5 km before it: next, in 1.5 km; 6 km before: not yet.
  expect(climbAhead(climbs, c.startS - 1500, 10000, false, height)).toMatchObject({ state: "next", in: 1500 });
  expect(climbAhead(climbs, 0, 10000, true, height)?.state).toBe(c.startS <= 5000 ? "next" : undefined);
  // Halfway up: what's left to the top.
  const mid = (c.startS + c.endS) / 2, on = climbAhead(climbs, mid, 10000, false, height)!;
  expect(on.state).toBe("on");
  if (on.state === "on") {
    expect(on.toGo).toBeCloseTo(c.endS - mid, 6);
    expect(on.gradeToGo).toBeGreaterThan(.04);
    expect(on.done).toBeCloseTo(.5, 2);
  }
  // Past the top, on a loop: the same climb comes round again, announced within 5 km.
  expect(climbAhead(climbs, 9500, 10000, true, height)).toMatchObject({ state: "next" });
  expect(climbAhead(climbs, 9500, 10000, false, height)).toBeNull();
});

// The voice and the grade card say the same top: the smoothed climb's ended up to 92 m short of it
// (here 2 km at 6 %, easing to 2 % for its last 400 m: 100 m short).
test("a climb's top is the grade card's", async () => {
  const { routeHills } = await import("./hills");
  const easing = (s: number) => s < 4000 ? 0 : s < 6000 ? (s - 4000) * .06 : s < 6400 ? 120 + (s - 6000) * .02 : Math.max(0, 128 - (s - 6400) * .04);
  const road = Array.from({ length: 201 }, (_, i) => ({ x: i * 50, y: easing(i * 50), z: 0 }));
  const [c] = routeClimbs(road, false, 10000, easing), top = routeHills(easing, 10000, false).find(h => h.gain > 0)!;
  expect(c.endS).toBe(top.endS);
});
