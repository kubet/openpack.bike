import { describe, expect, test } from "bun:test";
import type { RouteWorld } from "@shared/routeWorld";
import { clearOfScatter, standable } from "./standable";

// A street along x (8 m wide), a sidewalk way beside it, a house, a pond, a railway, a bridge.
const world = {
  roads: [
    { kind: 3, width: 8, pts: [0, 0, 200, 0] },
    { kind: 9, width: 2, sidewalk: 1, pts: [0, 6, 200, 6] },
    { kind: 3, width: 6, bridge: 1, pts: [150, -60, 150, 60] },
  ],
  buildings: [{ ring: [40, 10, 60, 10, 60, 25, 40, 25], height: 8, roof: 0, kind: 0, seed: 1 }],
  water: [{ kind: 0, seed: 1, rings: [[80, 10, 100, 10, 100, 30, 80, 30]] }],
  waterways: [], rails: [{ kind: 0, width: 1.5, pts: [0, -30, 200, -30] }], areas: [],
} as unknown as RouteWorld;

describe("standable", () => {
  const can = standable(world, { minX: 0, minZ: -50, maxX: 200, maxZ: 50 });
  test("off the carriageway, on its verge and its mapped sidewalk", () => {
    expect(can(20, 0)).toBe(false);
    expect(can(20, 4.3)).toBe(false);
    expect(can(20, 5)).toBe(true);
    expect(can(20, 6)).toBe(true);
    expect(can(20, -6)).toBe(true);
  });
  test("never in or against a building, in water, on a railway, or beside a bridge", () => {
    expect(can(50, 18)).toBe(false);
    expect(can(50, 10.3)).toBe(false);
    expect(can(50, 9)).toBe(true);
    expect(can(90, 20)).toBe(false);
    expect(can(90, 9.5)).toBe(false);
    expect(can(20, -30.5)).toBe(false);
    expect(can(20, -33)).toBe(true);
    expect(can(155, 20)).toBe(false);
    expect(can(160, 20)).toBe(true);
  });
  test("nowhere outside the area it was asked about", () => {
    expect(can(-200, 0)).toBe(false);
  });
});

describe("clearOfScatter", () => {
  test("keeps a fan off a tree's trunk (by the tree's size) and a lamp's post", () => {
    const clear = clearOfScatter([["broadleaf", [10, 0, 10, 0, 1.5, 1.5, 1.5, 1]], ["lamp", [20, 0, 10, 0, 1, 1, 1, 1]]]);
    expect(clear(10, 11.2)).toBe(false);
    expect(clear(10, 11.6)).toBe(true);
    expect(clear(20.4, 10)).toBe(false);
    expect(clear(20.6, 10)).toBe(true);
  });
  test("stands among the grass and tufts", () => {
    const clear = clearOfScatter([["tuft", [10, 0, 10, 0, 1, 1, 1, 1]], ["grass", [10, 0, 10, 0, 3, 3, 3, 1]]]);
    expect(clear(10, 10)).toBe(true);
  });
});
