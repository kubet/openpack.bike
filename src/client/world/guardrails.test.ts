import { expect, test } from "bun:test";
import { WorldField } from "./worldField";
import { guardrails, joinMeshes, type GuardContext } from "./guardrails";
import { AreaKind, RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldRoad } from "@shared/routeWorld";

function world(roads: WorldRoad[]): RouteWorld {
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -2000, minZ: -2000, maxX: 2000, maxZ: 2000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [] };
}
function context(over: Partial<GuardContext> = {}): GuardContext {
  // The ride runs beside these roads (within 25 m), not on them.
  return { x0: 0, z0: 0, x1: 512, z1: 512, ground: () => 0, town: () => false, urban: () => 0, nearRide: (_x, _z, m) => m >= 25, ...over };
}
/** Vertices of a mesh as points, and the posts' footprint centres (vertices below ground level). */
const points = (m: ReturnType<typeof guardrails>) => { const p = m?.positions ?? new Float32Array(), out: [number, number, number][] = []; for (let i = 0; i < p.length; i += 3) out.push([p[i], p[i + 1], p[i + 2]]); return out; };

test("an embankment: guardrails along both edges where the ground falls more than 2 m within 3 m, none on flat ground", () => {
  // A country road along x = 200 on a 3 m bank for z 100…300, on the level elsewhere.
  const field = new WorldField(world([{ kind: RoadKind.Tertiary, width: 6, pts: [200, -100, 200, 612] }]), () => 0);
  const bank = (x: number, z: number) => z > 100 && z < 300 ? (Math.abs(x - 200) < 3.5 ? 3 : Math.max(0, 3 - (Math.abs(x - 200) - 3.5) * 2)) : 0;
  const m = guardrails(field, context({ ground: bank })), pts = points(m);
  expect(m).not.toBeNull();
  // Everything within the bank's stretch (plus the ramped ends), on both sides, 0.9 m off the edge (the beam's face a little nearer).
  const xs = new Set<number>();
  // The beam stays at road height (its top 0.78 m over the edge) where the ground falls away under the posts.
  for (const [x, y, z] of pts) { expect(z).toBeGreaterThan(95); expect(z).toBeLessThan(305); expect(Math.abs(x - 200)).toBeGreaterThan(3 + .65); expect(Math.abs(x - 200)).toBeLessThan(3 + 1.05); xs.add(Math.sign(x - 200)); expect(y).toBeLessThan(3 + .8); }
  expect(Math.max(...pts.map(p => p[1]))).toBeCloseTo(3.78, 2);
  expect(xs.size).toBe(2);
  expect(guardrails(field, context())).toBeNull();
  // In a settlement, or far from the ride: none.
  expect(guardrails(field, context({ ground: bank, town: () => true }))).toBeNull();
  expect(guardrails(field, context({ ground: bank, nearRide: () => false }))).toBeNull();
});

test("light: at most 40 triangles per 2 m module; posts stand in the ground; the beam faces the road", () => {
  const field = new WorldField(world([{ kind: RoadKind.Tertiary, width: 6, pts: [200, -100, 200, 612] }]), () => 0);
  const bank = (x: number, z: number) => z > 100 && z < 300 ? (Math.abs(x - 200) < 3.5 ? 3 : 0) : 0;
  const m = guardrails(field, context({ ground: bank }))!, tris = m.indices!.length / 3;
  // Two sides of ~200 m, posts every 2 m.
  const modules = 2 * 200 / 2;
  expect(tris / modules).toBeLessThanOrEqual(40);
  const pts = points(m);
  // Posts reach 0.3 m into the ground below them (here the foot of a cliff at the edge): nothing floats.
  expect(Math.min(...pts.map(p => p[1]))).toBeCloseTo(-.3, 2);
  // Facets on the road side of the posts face the road (normals toward x = 200).
  const n = m.normals, p = m.positions;
  let toward = 0, away = 0;
  for (let i = 0; i < p.length; i += 3) { if (Math.abs(n[i + 1]) > .9) continue; const s = Math.sign(p[i] - 200); if (n[i] * s < -.5) toward++; else if (n[i] * s > .5) away++; }
  expect(toward).toBeGreaterThan(away);
});

test("bridge approaches: guardrails on both sides within 24 m of a deck's end; the ride's decks too", () => {
  // A bridge over a stream (z 210…250).
  const field = new WorldField({ ...world([{ kind: RoadKind.Tertiary, width: 6, pts: [200, 0, 200, 200] }, { kind: RoadKind.Tertiary, width: 6, bridge: 1, pts: [200, 200, 200, 260] }, { kind: RoadKind.Tertiary, width: 6, pts: [200, 260, 200, 500] }]), water: [{ kind: AreaKind.Water, seed: 1, rings: [[150, 210, 250, 210, 250, 250, 150, 250]], level: -2 }] }, () => 0);
  const pts = points(guardrails(field, context()));
  expect(pts.length).toBeGreaterThan(0);
  for (const [x, , z] of pts) expect((z > 170 && z <= 200.5) || (z >= 259.5 && z < 290)).toBe(true);
  expect(new Set(pts.map(([x]) => Math.sign(x - 200))).size).toBe(2);
  // A ride's deck end (not a mapped line) has the same.
  const plain = new WorldField(world([{ kind: RoadKind.Tertiary, width: 6, pts: [200, 0, 200, 500] }]), () => 0);
  const ride = points(guardrails(plain, context({ bridgeEnds: [{ x: 200, z: 300 }] })));
  for (const [, , z] of ride) expect(Math.abs(z - 300)).toBeLessThan(26);
  expect(ride.length).toBeGreaterThan(0);
});

test("sharp bends: the outside only", () => {
  // A road turning 90° left (from +z to -x) round a 20 m radius about (180, 300).
  const pts: number[] = [200, 0, 200, 300];
  for (let k = 1; k <= 12; k++) { const a = k / 12 * Math.PI / 2; pts.push(180 + 20 * Math.cos(a), 300 + 20 * Math.sin(a)); }
  pts.push(0, 320);
  const field = new WorldField(world([{ kind: RoadKind.Minor, width: 6, pts }]), () => 0), out = points(guardrails(field, context()));
  expect(out.length).toBeGreaterThan(0);
  // Outside the bend: farther than the road's edge from the bend's centre, never inside it.
  for (const [x, , z] of out) if (z > 290 && x < 205 && x > 160) expect(Math.hypot(x - 180, z - 300)).toBeGreaterThan(20 + 3);
});

test("joined meshes keep both parts' triangles", () => {
  const a = { positions: new Float32Array(9), normals: new Float32Array(9), colors: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const j = joinMeshes(a, a)!;
  expect(Array.from(j.indices!)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(joinMeshes(null, a)).toBe(a);
});
