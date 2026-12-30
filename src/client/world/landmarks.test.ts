import { expect, test } from "bun:test";
import { MeshBuilder, WorldField } from "./worldField";
import { buildChurch, churchPlan, districtTop, towerMasts } from "./landmarks";
import { BuildingKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, Worship, type RouteWorld, type WorldBuilding, type WorldRoad } from "@shared/routeWorld";

/** A nave from x0 to x1 (half width h about z = 0) ending in a round apse of radius r beyond x1. */
function apsed(x0: number, x1: number, h: number, r: number): number[] {
  const ring = [x0, -h, x1, -h];
  for (let k = 1; k < 8; k++) { const a = -Math.PI / 2 + k / 8 * Math.PI; ring.push(x1 + Math.cos(a) * r, Math.sin(a) * r); }
  ring.push(x1, h, x0, h);
  return ring;
}
const church = (ring: number[], worship: Worship, seed = 5): WorldBuilding => ({ ring, height: 5, roof: RoofShape.Flat, kind: BuildingKind.Block, seed, worship });
const world = (buildings: WorldBuilding[], roads: WorldRoad[] = []): RouteWorld => ({
  version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -500, minZ: -500, maxX: 500, maxZ: 500 }, roads, rails: [], waterways: [], water: [], areas: [], buildings,
});
function build(b: WorldBuilding, roads: WorldRoad[] = [], ground = (x: number, z: number) => x * 0 + z * 0) {
  const field = new WorldField(world([b], roads), ground), far = new MeshBuilder(true), near = new MeshBuilder(true);
  const ok = buildChurch(field, b, ground, far, near, () => false);
  const extent = (m: MeshBuilder) => { let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity; for (let i = 0; i < m.p.length; i += 3) { minX = Math.min(minX, m.p[i]); maxX = Math.max(maxX, m.p[i]); minY = Math.min(minY, m.p[i + 1]); maxY = Math.max(maxY, m.p[i + 1]); minZ = Math.min(minZ, m.p[i + 2]); maxZ = Math.max(maxZ, m.p[i + 2]); } return { minX, maxX, minY, maxY, minZ, maxZ }; };
  return { ok, far, near, farBox: extent(far), nearBox: extent(near), tris: (m: MeshBuilder) => m.i.length / 3 };
}
const copper = (m: MeshBuilder, above: number) => { for (let i = 0; i < m.c.length; i += 3) if (m.p[i + 1] > above && m.c[i + 1] > m.c[i] * 1.15 && m.c[i + 1] > m.c[i + 2]) return true; return false; };

test("church plan: the nave runs from the entrance to the apse; a mapped tower base marks the entrance, else the flat end", () => {
  // Apse to the east: entrance west, the ridge stops where the apse begins.
  const plan = churchPlan(apsed(-20, 14, 8, 8))!;
  expect(plan.ax).toBeCloseTo(1, 3);
  expect(plan.nave).toBeCloseTo(16, 0);
  expect(plan.ridge1).toBeLessThan(plan.length / 2 - 4);
  expect(plan.tower && !plan.tower.mapped).toBe(true);
  // Apse to the west, a narrow tower base at the east end: the entrance is the tower's end.
  const withTower = [-12, -5, 12, -5, 12, -2.5, 17, -2.5, 17, 2.5, 12, 2.5, 12, 5, -12, 5, -14, 3, -15, 0, -14, -3];
  const p = churchPlan(withTower)!;
  expect(p.ax).toBeCloseTo(-1, 3);
  expect(p.tower!.mapped).toBe(true);
  expect(p.tower!.v1 - p.tower!.v0).toBeCloseTo(5, 0);
  // Everything the plan places lies on the footprint.
  expect(p.fits(p.tower!.u0, p.tower!.u1, p.tower!.v0 + .05, p.tower!.v1 - .05)).toBe(true);
  expect(p.fits(-p.length / 2, p.length / 2, -6, 6)).toBe(false);
  // Too small or too narrow for a church: left to the ordinary building.
  expect(churchPlan([0, 0, 5, 0, 5, 5, 0, 5])).toBeNull();
  expect(churchPlan([0, 0, 40, 0, 40, 3, 0, 3])).toBeNull();
});

test("an Orthodox cathedral stands on its footprint: copper domes on drums, crosses, within budget", () => {
  const b = church(apsed(-20, 14, 8, 8), Worship.Orthodox), r = build(b);
  expect(r.ok).toBe(true);
  // Fitted to the footprint (the tower and cornices proud by a few decimetres at most) and seated.
  expect(r.farBox.minX).toBeGreaterThan(-20.6); expect(r.farBox.maxX).toBeLessThan(22.6);
  expect(r.farBox.minZ).toBeGreaterThan(-8.6); expect(r.farBox.maxZ).toBeLessThan(8.6);
  expect(r.farBox.minY).toBeLessThanOrEqual(-.5);
  // A big dome well above the eaves, with a gold cross on top.
  expect(copper(r.far, 20)).toBe(true);
  expect(r.farBox.maxY).toBeGreaterThan(30);
  expect(r.tris(r.far)).toBeLessThan(1000);
  expect(r.tris(r.near)).toBeLessThan(1400);
});

test("western churches: a slate roof and a west tower under a spire; a village church a tower under a pyramid", () => {
  const gothic = build(church([-26, -11, 26, -11, 26, 11, -26, 11], Worship.Catholic));
  expect(gothic.ok).toBe(true);
  // A tall spire: more than three times the eaves.
  expect(gothic.farBox.maxY).toBeGreaterThan(55);
  expect(copper(gothic.far, 0)).toBe(false);
  const protestant = build(church(apsed(-14, 8, 6, 6), Worship.Protestant));
  expect(protestant.farBox.maxY).toBeGreaterThan(18);
  expect(protestant.farBox.maxY).toBeLessThan(gothic.farBox.maxY);
  // Small chapel (under 160 m²): a tower under a pyramid, a few hundred triangles.
  const chapel = build(church([-6, -4, 6, -4, 6, 4, -6, 4], Worship.Orthodox));
  expect(chapel.ok).toBe(true);
  expect(chapel.farBox.maxY).toBeGreaterThan(10);
  expect(chapel.tris(chapel.far) + chapel.tris(chapel.near)).toBeLessThan(500);
  // Other religions keep the ordinary building.
  expect(build(church([-10, -6, 10, -6, 10, 6, -10, 6], Worship.Muslim)).ok).toBe(false);
});

test("the plinth and the steps at the door stop short of the street; on a slope they reach the ground", () => {
  // A street across the west front, 2.5 m from the wall: steps fit only partly, never on it.
  const ring = apsed(-20, 14, 8, 8), road: WorldRoad = { kind: RoadKind.Minor, width: 5.5, pts: [-25, -40, -25, 40] };
  const r = build(church(ring, Worship.Orthodox), [road]);
  for (let i = 0; i < r.near.p.length; i += 3) expect(r.near.p[i]).toBeGreaterThan(-25 + 2.75);
  // Open ground falling away to the west: steps from the plinth down to the ground, none hanging.
  const slope = (x: number) => Math.min(0, x + 20) * .15;
  const s = build(church(ring, Worship.Orthodox), [], slope);
  let low = Infinity;
  for (let i = 0; i < s.near.p.length; i += 3) if (s.near.p[i] < -20.2) { low = Math.min(low, s.near.p[i + 1] - slope(s.near.p[i])); }
  expect(low).toBeLessThan(-.2);
});

test("the tallest tower of a district carries masts; its neighbours and lower towers do not", () => {
  const tower = (x: number, h: number, seed: number): WorldBuilding => ({ ring: [x, 0, x + 24, 0, x + 24, 16, x, 16], height: h, roof: RoofShape.Flat, kind: BuildingKind.Block, seed });
  const a = tower(0, 62, 1), b = tower(300, 55, 2), c = tower(2000, 45, 3), d = tower(2400, 30, 4), all = [a, b, c, d];
  expect(all.map(t => districtTop(all, t))).toEqual([true, false, true, false]);
  const field = new WorldField(world(all), () => 0), near = new MeshBuilder(true);
  towerMasts(field, b, () => 0, near);
  expect(near.empty).toBe(true);
  towerMasts(field, a, () => 0, near);
  let top = 0; for (let i = 1; i < near.p.length; i += 3) top = Math.max(top, near.p[i]);
  expect(top).toBeGreaterThan(62 + 3.45 + 8);
});
