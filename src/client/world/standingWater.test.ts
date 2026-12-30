import { expect, test } from "bun:test";
import { bankRing, isStandingWater, MAX_DROP, RING, RING_RISE, RING_TOP, settledLevel } from "./standingWater";
import { WorldField } from "./worldField";
import { AreaKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";

const square = (x: number, z: number, s: number, t = s) => [x, z, x + s, z, x + s, z + t, x, z + t];
const bounds = { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 };

test("standing water: compact ponds and lakes, not river reaches nor water clipped at the corridor's edge", () => {
  expect(isStandingWater({ kind: AreaKind.Water, seed: 1, rings: [square(0, 0, 50)] }, bounds)).toBe(true);
  expect(isStandingWater({ kind: AreaKind.Water, seed: 1, rings: [square(0, 0, 400, 300)] }, bounds)).toBe(true);
  expect(isStandingWater({ kind: AreaKind.Water, seed: 1, rings: [square(0, -600, 40, 700)] }, bounds)).toBe(false);   // a river reach
  expect(isStandingWater({ kind: AreaKind.Water, seed: 1, rings: [square(0, 0, 900)] }, bounds)).toBe(false);          // too large
  expect(isStandingWater({ kind: AreaKind.Water, seed: 1, rings: [square(960, 0, 40)] }, bounds)).toBe(false);         // clipped
});

test("the level settles toward the low shore, at most MAX_DROP; a flat shore keeps it", () => {
  expect(settledLevel(5, Array(40).fill(5.3))).toBe(5);
  const slope = Array.from({ length: 40 }, (_, i) => 4 + i * .1);   // shore from 4 m to 7.9 m
  expect(settledLevel(5, slope)).toBeCloseTo(4.4 - .1, 6);           // its 10th percentile, less the freeboard
  expect(settledLevel(9, slope)).toBe(9 - MAX_DROP);
  expect(settledLevel(5, [])).toBe(5);
});

test("the bank ring lifts low ground to just above the water by the shore and eases back to it", () => {
  expect(bankRing(2, 4, 1)).toBeCloseTo(4 + RING_RISE, 6);
  expect(bankRing(2, 4, RING_TOP)).toBeCloseTo(4 + RING_RISE, 6);
  const mid = bankRing(2, 4, (RING_TOP + RING) / 2);
  expect(mid).toBeLessThan(4 + RING_RISE); expect(mid).toBeGreaterThan(2);
  expect(bankRing(2, 4, RING)).toBe(2);
  expect(bankRing(6, 4, 1)).toBe(6);
});

/** A 60 m pond on a 5 % slope (ground rising with z), its level taken as the route world does:
 *  the 30th percentile of the ground inside it, less 0.3 m. */
function slopePond(): { world: RouteWorld; ground: (x: number, z: number) => number } {
  const ground = (_x: number, z: number) => z * .05, level = (100 + .3 * 60) * .05 - .3;
  return { ground, world: { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds, roads: [], rails: [], waterways: [], areas: [], buildings: [],
    water: [{ kind: AreaKind.Water, seed: 1, rings: [square(100, 100, 60)], level }] } };
}

test("a pond on a slope never stands above its shore: the level settles, the downhill shore rises into a bank, the water's edge stays under the ground", () => {
  const { world, ground } = slopePond(), field = new WorldField(world, ground), before = world.water[0].level!;
  const surface = (x: number, z: number) => field.shapeBase(x, z, ground(x, z));
  expect(ground(130, 98)).toBeLessThan(before);                     // the mapped level floats over the downhill shore
  field.settleWater(surface);
  const level = world.water[0].level!;
  expect(level).toBeLessThan(before);
  expect(level).toBeGreaterThanOrEqual(before - MAX_DROP);
  // Every shore point, just outside the water, is at or above the water.
  const finished = (x: number, z: number) => field.bankRing(x, z, surface(x, z));
  for (let t = 100; t <= 160; t += 2) for (const [x, z] of [[t, 98], [t, 162], [98, t], [162, t]]) expect(finished(x, z)).toBeGreaterThanOrEqual(level);
  // No dam wall: the downhill bank is no higher than the level less the lowest shore.
  expect(finished(130, 98) - ground(130, 98)).toBeLessThan(.5);
  // The water's lattice: outside corners under the ground.
  const water = field.meshes(0, 0, 512, finished, () => [0, 1, 0], () => false).water!, p = water.positions;
  for (let i = 0; i < p.length; i += 3) if (field.waterLevelAt(p[i], p[i + 2]) === undefined) expect(p[i + 1]).toBeLessThanOrEqual(finished(p[i], p[i + 2]) + 1e-3);
});
