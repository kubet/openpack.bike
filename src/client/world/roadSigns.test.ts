import { expect, test } from "bun:test";
import { WorldField } from "./worldField";
import { roadSigns } from "./roadSigns";
import { type FurnitureContext, type FurnitureKind } from "./streetFurniture";
import { AreaKind, RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldRoad } from "@shared/routeWorld";

function world(roads: WorldRoad[], extra: Partial<RouteWorld> = {}): RouteWorld {
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -2000, minZ: -2000, maxX: 2000, maxZ: 2000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [], ...extra };
}
function context(over: Partial<FurnitureContext> = {}): FurnitureContext {
  return { x0: 0, z0: 0, x1: 512, z1: 512, street: { town: () => true, ride: () => 99 }, urban: () => 1, oldTown: () => 0, cover: () => AreaKind.Residential, nearRide: () => false, ride: () => null, taken: [], lamps: [], ...over };
}
const spots = (out: Partial<Record<FurnitureKind, number[]>>, kind: FurnitureKind) => { const list = out[kind] ?? [], r: { x: number; z: number; yaw: number }[] = []; for (let i = 0; i < list.length; i += 4) r.push({ x: list[i], z: list[i + 1], yaw: list[i + 2] }); return r; };
const faces = (yaw: number) => ({ x: Math.cos(yaw), z: -Math.sin(yaw) });
const all = (out: Partial<Record<FurnitureKind, number[]>>) => Object.values(out).reduce((n, l) => n + l!.length / 4, 0);

test("a minor street meeting a main street: one yield (STOP onto a primary) on its right kerb before the junction, facing its traffic", () => {
  // A secondary along x = 200; a residential street from the west ending on it at z = 250.
  const tee = (kind: RoadKind) => new WorldField(world([{ kind, width: 7, pts: [200, 0, 200, 500] }, { kind: RoadKind.Minor, width: 6, pts: [20, 250, 200, 250] }]), () => 0);
  const out = roadSigns(tee(RoadKind.Secondary), context()), yields = spots(out, "yieldSign");
  expect(yields.length + spots(out, "stopSign").length).toBe(1);
  const s = [...yields, ...spots(out, "stopSign")][0];
  // Traffic on the side street drives east (+x); its right is south (-z... +z in three's frame: right of +x is +z).
  expect(s.z).toBeGreaterThan(250 + 3); expect(s.z).toBeLessThan(250 + 3 + 1.01);
  expect(s.x).toBeLessThan(200 - 3.5); expect(s.x).toBeGreaterThan(200 - 3.5 - 13);
  expect(faces(s.yaw).x).toBeLessThan(-.99);
  expect(spots(roadSigns(tee(RoadKind.Primary), context()), "stopSign").length).toBe(1);
  // Two minor streets crossing, a side street onto a minor one: no sign (right before left).
  const minor = new WorldField(world([{ kind: RoadKind.Minor, width: 6, pts: [200, 0, 200, 500] }, { kind: RoadKind.Minor, width: 6, pts: [20, 250, 200, 250] }]), () => 0);
  expect(all(roadSigns(minor, context()))).toBe(0);
});

test("a one-way street leaving the junction gets no sign; a signalled junction none", () => {
  const f = (pts: number[]) => new WorldField(world([{ kind: RoadKind.Secondary, width: 7, pts: [200, 0, 200, 500] }, { kind: RoadKind.Minor, width: 6, pts, sec: [0] }], { sections: [{ oneway: 1, lanes: 1 }] }), () => 0);
  expect(all(roadSigns(f([200, 250, 20, 250]), context()))).toBe(0);
  expect(all(roadSigns(f([20, 250, 200, 250]), context()))).toBe(1);
  expect(all(roadSigns(f([20, 250, 200, 250]), context(), [205, 255]))).toBe(0);
});

test("the priority diamond: on the main street past half the priority junctions, for each direction, on its right", () => {
  const roads: WorldRoad[] = [{ kind: RoadKind.Secondary, width: 7, pts: [200, -40, 200, 560] }];
  for (let k = 0; k < 10; k++) roads.push({ kind: RoadKind.Minor, width: 6, pts: [20, 25 + 50 * k, 200, 25 + 50 * k] });
  const out = roadSigns(new WorldField(world(roads), () => 0), context()), diamonds = spots(out, "prioritySign");
  expect(diamonds.length).toBeGreaterThanOrEqual(2); expect(diamonds.length).toBeLessThanOrEqual(12);
  for (const d of diamonds) {
    // 15 m from a junction, off the kerb (3.5 + 0.7), facing the traffic it is for, on that traffic's right.
    const off = ((d.z - 25) % 50 + 50) % 50;
    expect(Math.min(Math.abs(off - 15), Math.abs(off - 35))).toBeLessThan(.5);
    expect(Math.abs(Math.abs(d.x - 200) - 4.2)).toBeLessThan(.01);
    const f = faces(d.yaw), travel = { x: -f.x, z: -f.z };
    expect(Math.abs(f.z)).toBeGreaterThan(.99);
    expect((d.x - 200) * -travel.z).toBeGreaterThan(0);
  }
  // Never two for the same traffic within 80 m.
  for (const a of diamonds) for (const b of diamonds) if (a !== b && faces(a.yaw).z * faces(b.yaw).z > 0) expect(Math.abs(a.z - b.z)).toBeGreaterThanOrEqual(80);
});

test("the cycle-track sign: where a cycle track starts, right of the cyclists entering it, facing them; not where it runs on", () => {
  const field = new WorldField(world([{ kind: RoadKind.Cycleway, width: 2.5, pts: [100, 100, 100, 300] }, { kind: RoadKind.Cycleway, width: 2.5, pts: [100, 300, 100, 400] }]), () => 0);
  const signs = spots(roadSigns(field, context()), "cycleSign");
  expect(signs.length).toBe(2);
  const south = signs.find(s => s.z < 200)!, north = signs.find(s => s.z > 200)!;
  // Entering at z = 100 northward (+z): the right is -x; the sign faces south, toward them.
  expect(south.z).toBeCloseTo(102.5, 1); expect(south.x).toBeCloseTo(100 - 1.5 - .6, 2); expect(faces(south.yaw).z).toBeLessThan(-.99);
  expect(north.z).toBeCloseTo(397.5, 1); expect(north.x).toBeCloseTo(100 + 1.5 + .6, 2); expect(faces(north.yaw).z).toBeGreaterThan(.99);
});

test("settlement entries: a place-name board at the boundary and a 50 disc 20 m in, for the traffic entering from open country", () => {
  // A country road running north into a village (town land from z = 300).
  const town = (_x: number, z: number) => z >= 300;
  const field = new WorldField(world([{ kind: RoadKind.Tertiary, width: 6.5, pts: [100, -200, 100, 500] }]), () => 0);
  const out = roadSigns(field, context({ street: { town, ride: () => 99 }, urban: (_x, z) => z >= 300 ? .6 : 0 }));
  const board = spots(out, "placeSign"), disc = spots(out, "speed50Sign");
  expect(board.length).toBe(1); expect(disc.length).toBe(1);
  // On the right of northbound traffic (-x), facing it (south), at the boundary; the disc 20 m in.
  expect(board[0].x).toBeCloseTo(100 - 3.25 - 1.4, 2); expect(Math.abs(board[0].z - 300)).toBeLessThan(10.01); expect(faces(board[0].yaw).z).toBeLessThan(-.99);
  expect(disc[0].x).toBeCloseTo(100 - 3.25 - .7, 2); expect(disc[0].z - board[0].z).toBeCloseTo(20, 1);
  // A gap between districts (buildings round it) is not open country: no board.
  const gap = roadSigns(field, context({ street: { town, ride: () => 99 }, urban: () => .6 }));
  expect(spots(gap, "placeSign").length).toBe(0);
});

test("a country road running on from an expressway: an 80 disc 20 m on, for the traffic leaving the expressway", () => {
  const field = new WorldField(world([{ kind: RoadKind.Trunk, width: 9, pts: [100, 0, 100, 250] }, { kind: RoadKind.Secondary, width: 7, pts: [100, 250, 100, 500] }]), () => 0);
  const discs = spots(roadSigns(field, context({ street: { town: () => false, ride: () => 99 }, urban: () => 0 })), "speed80Sign");
  expect(discs.length).toBe(1);
  expect(discs[0].z).toBeCloseTo(270, 1); expect(discs[0].x).toBeCloseTo(100 - 3.5 - .7, 2); expect(faces(discs[0].yaw).z).toBeLessThan(-.99);
});

test("never on an island narrower than 2 m, never two signs at one spot", () => {
  // A dual carriageway (two one-way secondaries 1.5 m apart kerb to kerb) with a side street from the west.
  const field = new WorldField(world([
    { kind: RoadKind.Secondary, width: 7, pts: [200, 0, 200, 500] }, { kind: RoadKind.Secondary, width: 7, pts: [191.5, 0, 191.5, 500] },
    { kind: RoadKind.Minor, width: 6, pts: [20, 250, 188, 250] },
  ]), () => 0);
  const out = roadSigns(field, context());
  expect(spots(out, "stopSign").length + spots(out, "yieldSign").length).toBe(1);
  for (const list of Object.values(out)) for (let i = 0; i < list!.length; i += 4) {
    // Not on the 1.5 m island between the carriageways (x 195 … 196.5).
    const x = list![i];
    expect(x < 194.9 || x > 196.6).toBe(true);
  }
  const every: { x: number; z: number }[] = [];
  for (const list of Object.values(out)) for (let i = 0; i < list!.length; i += 4) every.push({ x: list![i], z: list![i + 1] });
  for (const a of every) for (const b of every) if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(1);
});
