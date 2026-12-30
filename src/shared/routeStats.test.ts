import { expect, test } from "bun:test";
import { Vector3 } from "three";
import { createRouteCurve } from "./routeCurve";
import { routeStats } from "./routeStats";

// The climb listed is the climb ridden: a road rising 40 m over 2 km with a metre-high roll every
// 40 m (the small rises a recorded road keeps) climbs its rolls too. Smoothed over ±25 m, the list
// left most of them out (an imported route listed at 3,150 m rode 3,400).
test("a route's climb is every metre up its road", () => {
  const cps = Array.from({ length: 201 }, (_, i) => ({ x: i * 10, y: i * .2 + (i % 4 === 2 ? 1 : 0), z: 0 }));
  const curve = createRouteCurve(cps, false), length = curve.getLength(), p = new Vector3();
  let ridden = 0, prev: number | null = null;
  for (let s = 0; s <= length; s += .5) { curve.getPointAt(Math.min(1, s / length), p); if (prev !== null) ridden += Math.max(0, p.y - prev); prev = p.y; }
  const stats = routeStats({ controlPoints: cps, length, closed: false });
  expect(ridden).toBeGreaterThan(75);
  expect(Math.abs(stats.climb - ridden) / ridden).toBeLessThan(.02);
  // The grades stay smoothed: the road's 2 %, not a roll's 10 % over its 10 m.
  expect(stats.kickUp).toBeLessThan(3);
});
