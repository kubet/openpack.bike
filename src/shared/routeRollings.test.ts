import { expect, test } from "bun:test";
import { CRR_GRAVEL, CRR_PAVING, ROLLING_RESISTANCE, roadLoadForce } from "./ridePhysics";
import { environmentSamples, routeEnvironmentSamples, routeRollings } from "./routeCurve";

const loop = (street: (i: number) => Record<string, unknown>) => {
  const n = 64, r = 400;
  return { closed: true, length: 2 * Math.PI * r, controlPoints: Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r, ...street(i) }; }), meta: { name: "t", seed: 1, weather: "sunny" } } as never;
};

test("a route's surfaces as rolling resistance: tarmac, an unpaved stretch as gravel, a pedestrian street as paving", () => {
  const map = loop(i => ({ h: 3, ...(i >= 16 && i < 32 ? { u: 1 } : {}), ...(i >= 40 && i < 44 ? { k: 11 } : {}) }));
  const crr = routeRollings(map, 640)!;
  expect(crr[0]).toBe(ROLLING_RESISTANCE);
  expect(crr[240]).toBe(CRR_GRAVEL);
  expect(crr[420]).toBe(CRR_PAVING);
  expect(routeEnvironmentSamples(map).rollings).toHaveLength(environmentSamples((map as { length: number }).length));
  // Tarmac all the way, or no street data (every route made here): nothing to send.
  expect(routeRollings(loop(() => ({ h: 3 })), 640)).toBeNull();
  expect(routeRollings(loop(() => ({})), 640)).toBeNull();
  expect(routeEnvironmentSamples(loop(() => ({}))).rollings).toBeUndefined();
});

test("gravel takes its toll: three times tarmac's rolling, a few km/h at the same watts", () => {
  const tarmac = roadLoadForce(8, 0, 83, .32), gravel = roadLoadForce(8, 0, 83, .32, 0, 0, CRR_GRAVEL);
  expect(gravel - tarmac).toBeCloseTo(83 * 9.80665 * (CRR_GRAVEL - ROLLING_RESISTANCE), 6);
});
