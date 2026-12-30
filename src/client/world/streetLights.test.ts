import { expect, test } from "bun:test";
import { SIDEWALK_WIDTH, WorldField } from "./worldField";
import { LIGHT_GAP, cityTest, streetLights, type LightContext } from "./streetLights";
import { lampStyle, type FurnitureContext } from "./streetFurniture";
import { AreaKind, BuildingKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldRoad } from "@shared/routeWorld";

const square = (x: number, z: number, s: number) => [x, z, x + s, z, x + s, z + s, x, z + s];
function world(roads: WorldRoad[], extra: Partial<RouteWorld> = {}): RouteWorld {
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [], ...extra };
}
/** A settlement chunk (0..512): town land, houses (no city), nothing standing, the ride elsewhere. */
function context(over: Partial<LightContext> = {}): LightContext {
  return { x0: 0, z0: 0, x1: 512, z1: 512, street: { town: () => true, ride: () => 99 }, urban: () => .6, city: () => false, clear: () => true, taken: [], ...over };
}
const poles = (out: number[]) => { const r: { x: number; z: number; yaw: number }[] = []; for (let i = 0; i < out.length; i += 3) r.push({ x: out[i], z: out[i + 1], yaw: out[i + 2] }); return r; };
/** Where an asset's +x (a lamp's arm) points for a yaw. */
const faces = (yaw: number) => ({ x: Math.cos(yaw), z: -Math.sin(yaw) });

test("a residential street: a pole every 33 m on one side, 0.6 m behind the kerb, the arm over the road", () => {
  const field = new WorldField(world([{ kind: RoadKind.Minor, width: 6, pts: [200, 0, 200, 512] }]), () => 0), lights = poles(streetLights(field, context()));
  expect(lights.length).toBeGreaterThanOrEqual(14); expect(lights.length).toBeLessThanOrEqual(16);
  const side = Math.sign(lights[0].x - 200);
  for (const l of lights) {
    expect(Math.sign(l.x - 200)).toBe(side);
    expect(Math.abs(l.x - 200)).toBeCloseTo(3 + .6, 3);
    expect(faces(l.yaw).x * side).toBeLessThan(-.99);
  }
  const zs = lights.map(l => l.z).sort((a, b) => a - b);
  for (let i = 1; i < zs.length; i++) expect(zs[i] - zs[i - 1]).toBeCloseTo(33, 3);
  // Out of any settlement (no town land, no houses): unlit.
  expect(streetLights(field, context({ street: { town: () => false, ride: () => 99 }, urban: () => 0 })).length).toBe(0);
});

test("a village road with no sidewalk: the pole 1 m off the asphalt; one side along the whole street, across its pieces", () => {
  // A tertiary road split in two pieces at z = 250 (a layout change), through houses without mapped town land.
  const field = new WorldField(world([{ kind: RoadKind.Tertiary, width: 6.5, pts: [200, 0, 200, 250] }, { kind: RoadKind.Tertiary, width: 6.5, pts: [200, 250, 200, 512] }]), () => 0);
  const lights = poles(streetLights(field, context({ street: { town: () => false, ride: () => 99 }, urban: () => .5 })));
  expect(lights.length).toBeGreaterThanOrEqual(14);
  const side = Math.sign(lights[0].x - 200), zs = lights.map(l => l.z).sort((a, b) => a - b);
  for (const l of lights) { expect(Math.sign(l.x - 200)).toBe(side); expect(Math.abs(l.x - 200)).toBeCloseTo(3.25 + 1, 3); }
  // One rhythm through the split.
  for (let i = 1; i < zs.length; i++) expect(zs[i] - zs[i - 1]).toBeCloseTo(33, 2);
});

test("a city's main street keeps its staggered lamps every 40 m, 1.4 m behind the kerb; a wide street is lit from both sides", () => {
  const field = new WorldField(world([{ kind: RoadKind.Secondary, width: 7, pts: [200, 0, 200, 512] }]), () => 0);
  const main = poles(streetLights(field, context({ city: () => true, urban: () => 1 })));
  expect(main.filter(l => l.x < 200).length).toBeGreaterThan(4); expect(main.filter(l => l.x > 200).length).toBeGreaterThan(4);
  const zs = main.map(l => l.z).sort((a, b) => a - b);
  for (let i = 1; i < zs.length; i++) expect(zs[i] - zs[i - 1]).toBeCloseTo(40, 2);
  for (const l of main) expect(Math.abs(l.x - 200)).toBeCloseTo(3.5 + 1.4, 3);
  // A 10 m village street: 33 m, alternating sides.
  const wide = new WorldField(world([{ kind: RoadKind.Minor, width: 10, pts: [200, 0, 200, 512] }]), () => 0), w = poles(streetLights(wide, context())).sort((a, b) => a.z - b.z);
  for (let i = 1; i < w.length; i++) expect(Math.sign(w[i].x - 200)).toBe(-Math.sign(w[i - 1].x - 200));
});

test("poles never stand on a carriageway, in a wall, a tree, water or the ride's lane; a blocked spot moves along the street", () => {
  // A side street meets the lit street (a junction mouth), a house by the kerb, a tree, a pond.
  const roads: WorldRoad[] = [{ kind: RoadKind.Minor, width: 6, pts: [200, 0, 200, 512] }];
  for (let z = 40; z < 512; z += 45) roads.push({ kind: RoadKind.Minor, width: 6, pts: [203, z, 400, z] }, { kind: RoadKind.Minor, width: 6, pts: [0, z, 197, z] });
  const buildings = [{ ring: square(204, 300, 12), height: 6, roof: RoofShape.Gable, kind: BuildingKind.House, seed: 1 }, { ring: square(185, 300, 11), height: 6, roof: RoofShape.Gable, kind: BuildingKind.House, seed: 2 }];
  const water = [{ kind: AreaKind.Water, seed: 1, rings: [square(150, 420, 45)], level: 0 }, { kind: AreaKind.Water, seed: 2, rings: [square(210, 420, 40)], level: 0 }];
  const field = new WorldField(world(roads, { buildings, water }), () => 0), taken = [196.4, 150, .5, 203.6, 150, .5];
  const lights = poles(streetLights(field, context({ taken, clear: (x, z) => !(z > 470 && Math.abs(x - 200) < 5) })));
  expect(lights.length).toBeGreaterThan(6);
  for (const l of lights) {
    expect(field.carriagewayEdge(l.x, l.z, 8)).toBeGreaterThanOrEqual(.4);
    expect(field.inBuilding(l.x, l.z)).toBe(false);
    expect(field.waterLevelAt(l.x, l.z)).toBeUndefined();
    expect(field.shoreEdge(l.x, l.z, 14)).toBeGreaterThanOrEqual(14);
    expect(Math.hypot(l.x - 196.4, l.z - 150) > .85 && Math.hypot(l.x - 203.6, l.z - 150) > .85).toBe(true);
    expect(l.z > 470 && Math.abs(l.x - 200) < 5).toBe(false);
  }
  // No two lights within LIGHT_GAP, whichever streets they light.
  for (const a of lights) for (const b of lights) if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(LIGHT_GAP);
});

test("a street along water is lit from its landward side", () => {
  const field = new WorldField(world([{ kind: RoadKind.Minor, width: 6, pts: [200, 0, 200, 512] }], { water: [{ kind: AreaKind.Water, seed: 1, rings: [square(220, -100, 300)], level: 0 }] }), () => 0);
  const lights = poles(streetLights(field, context()));
  expect(lights.length).toBeGreaterThan(8);
  for (const l of lights) expect(l.x).toBeLessThan(200);
});

test("every chunk agrees: a street's poles near a chunk edge come out the same from either side", () => {
  const field = new WorldField(world([{ kind: RoadKind.Minor, width: 6, pts: [0, 300, 1000, 330] }, { kind: RoadKind.Minor, width: 6, pts: [500, 0, 505, 600] }]), () => 0);
  const whole = streetLights(field, context({ x0: 0, x1: 1024 })), halves = [...streetLights(field, context({ x0: 0, x1: 512 })), ...streetLights(field, context({ x0: 512, x1: 1024 }))];
  const key = (a: number[]) => poles(a).map(p => `${p.x.toFixed(3)},${p.z.toFixed(3)}`).sort();
  expect(key(halves)).toEqual(key(whole));
});

test("lamp styles: the village pole outside the city, the city's lamps kept; the city from blocks round the street", () => {
  const field = new WorldField(world([{ kind: RoadKind.Secondary, width: 7, pts: [200, 0, 200, 512] }, { kind: RoadKind.Minor, width: 6, pts: [0, 100, 196, 100] }]), () => 0);
  const ctx = (city: boolean): FurnitureContext => ({ x0: 0, z0: 0, x1: 512, z1: 512, street: { town: () => true, ride: () => 99 }, urban: () => 1, oldTown: () => 0, cover: () => AreaKind.Residential, nearRide: () => false, ride: () => null, taken: [], lamps: [], city: () => city });
  expect(lampStyle(field, ctx(true), 205, 300)).toBe("lampCurved");
  expect(lampStyle(field, ctx(true), 100, 104)).toBe("lamp");
  expect(lampStyle(field, ctx(false), 205, 300)).toBe("bandera");
  expect(lampStyle(field, ctx(false), 100, 104)).toBe("bandera");
  expect(lampStyle(field, { ...ctx(false), oldTown: () => 1 }, 205, 300)).toBe("lantern");
  // A city: ten blocks of flats within 400 m; a village's two blocks are not one.
  const blocks = (n: number, x0: number) => Array.from({ length: n }, (_, k) => ({ ring: square(x0 + (k % 5) * 40, (k >> 2) * 40, 20), height: 15, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: k }));
  const city = cityTest(world([], { buildings: [...blocks(10, 600), ...blocks(2, -800)] }));
  expect(city(650, 50)).toBe(true); expect(city(300, 50)).toBe(true); expect(city(-100, 50)).toBe(false); expect(city(-780, 10)).toBe(false);
  expect(SIDEWALK_WIDTH[RoadKind.Minor]).toBeGreaterThan(0);
});
