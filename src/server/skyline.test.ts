import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachSkyline, parseSkyline, skylineBoxes, skylineQuery, skylineRite, withSkyline } from "./skyline";
import { StreetLayoutService, type OverpassData } from "./streetLayout";
import { WorldStore } from "./worldStore";
import { BuildingKind, FortPart, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, SKYLINE_VERSION, validateRouteWorld, Worship, type RouteWorld } from "@shared/routeWorld";
import type { MapData } from "@shared/mapFormat";

// A synthetic region (a reference point with no place behind it): a route east along z = 0 and
// landmarks round it.
const reference = { latitude: 47.1, longitude: 8.4, projectionLatitude: 47.1, elevationOrigin: 400 };
const geo = (x: number, z: number) => ({ lat: reference.latitude - z / 111320, lon: reference.longitude + x / (111320 * Math.cos(reference.projectionLatitude * Math.PI / 180)) });
const way = (id: number, tags: Record<string, string>, pts: number[]) => ({ type: "way", id, tags, geometry: Array.from({ length: pts.length / 2 }, (_, i) => geo(pts[i * 2], pts[i * 2 + 1])) });
const square = (x: number, z: number, w: number, d = w) => [x, z, x + w, z, x + w, z + d, x, z + d, x, z];
const route = [{ x: 0, z: 0 }, { x: 5000, z: 0 }, { x: 10000, z: 0 }];
const data: OverpassData = { elements: [
  way(1, { building: "church", amenity: "place_of_worship", religion: "christian", denomination: "roman_catholic" }, square(2000, 3000, 30, 12)),
  way(2, { building: "church", religion: "christian", name: "Crkva Svetog Nikole" }, square(4000, -2500, 25, 10)),
  way(3, { building: "apartments", "building:levels": "15" }, square(6000, 1500, 20)),
  way(4, { building: "office", height: "57 m" }, square(6100, 1500, 20)),
  way(5, { building: "apartments", "building:levels": "9" }, square(6200, 1500, 20)),
  way(6, { amenity: "place_of_worship", building: "yes" }, square(7000, 800, 4)),
  way(7, { man_made: "tower", "tower:type": "bell_tower", building: "tower" }, square(8000, 500, 5)),
  way(8, { man_made: "tower", "tower:type": "clock", building: "yes" }, square(8100, 500, 5)),
  way(9, { building: "church", religion: "christian" }, square(3000, 8000, 25, 10)),
  way(10, { barrier: "city_wall" }, [2000, 3500, 2200, 3500, 2400, 3600]),
  way(11, { barrier: "city_wall" }, [5000, 800, 5200, 800]),
  way(12, { building: "mosque", religion: "muslim" }, square(9000, -1000, 20)),
] as OverpassData["elements"] };

test("rite by denomination, else by religion and names", () => {
  expect(skylineRite({ religion: "christian", denomination: "serbian_orthodox" })).toBe(Worship.Orthodox);
  expect(skylineRite({ religion: "christian", denomination: "greek_catholic" })).toBe(Worship.Catholic);
  expect(skylineRite({ religion: "christian", denomination: "lutheran" })).toBe(Worship.Protestant);
  expect(skylineRite({ religion: "muslim" })).toBe(Worship.Muslim);
  expect(skylineRite({ religion: "christian", name: "Pravoslavna crkva" })).toBe(Worship.Orthodox);
  expect(skylineRite({ religion: "christian" })).toBe(Worship.Christian);
});

test("skyline landmarks by tags and heights within the corridor; city walls only beyond the fortifications'", () => {
  const sky = parseSkyline(data, reference, route);
  const at = (x: number) => sky.buildings.find(b => Math.abs(b.ring[0] - x) < 1);
  expect(at(2000)!.worship).toBe(Worship.Catholic);
  expect(at(4000)!.worship).toBe(Worship.Christian);
  // Tall: 15 storeys (46.5 m) and a mapped 57 m; 9 storeys is not.
  expect(at(6000)!.height).toBeCloseTo(46.5, 1);
  expect(at(6100)!.height).toBe(57);
  expect(at(6000)!.kind).toBe(BuildingKind.Block);
  expect(at(6200)).toBeUndefined();
  // A 16 m² place of worship is a shrine; 8 km off the route is off the skyline.
  expect(at(7000)).toBeUndefined();
  expect(at(3000)).toBeUndefined();
  expect(at(8000)!.fort).toBe(FortPart.Tower);
  expect(at(8000)!.roof).toBe(RoofShape.Hip);
  expect(at(8100)!.fort).toBe(FortPart.Clock);
  expect(at(9000)!.worship).toBe(Worship.Muslim);
  // The wall 3.5 km off stands on the skyline; the one 800 m off is the fortifications' (FORT_CORRIDOR).
  expect(sky.walls.length).toBe(1);
  expect(sky.walls[0].pts[1]).toBeCloseTo(3500, 0);
});

test("attached to the route world: not the buildings it holds, the region's rite for unknown ones", () => {
  const ring = (x: number, z: number, w: number, d: number) => square(x, z, w, d).slice(0, 8);
  const orthodox = (x: number) => ({ ring: ring(x, 0, 20, 10), height: 8, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: x, worship: Worship.Orthodox });
  const world: RouteWorld = {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 11000, maxZ: 1000 },
    roads: [], rails: [], waterways: [], water: [], areas: [],
    // The 57 m office is already in the world; three Orthodox churches set the region's rite.
    buildings: [{ ring: ring(6095, 1495, 30, 30), height: 57, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 1 }, orthodox(100), orthodox(200), orthodox(300), orthodox(400)],
  };
  const joined = validateRouteWorld(attachSkyline(world, parseSkyline(data, reference, route)));
  const sky = joined.skyline!;
  expect(sky.buildings.some(b => Math.abs(b.ring[0] - 6100) < 1)).toBe(false);
  expect(sky.buildings.find(b => Math.abs(b.ring[0] - 4000) < 1)!.worship).toBe(Worship.Orthodox);
  expect(sky.buildings.find(b => Math.abs(b.ring[0] - 2000) < 1)!.worship).toBe(Worship.Catholic);
  expect(() => validateRouteWorld({ ...joined, skyline: { buildings: [], walls: [{ kind: 0, pts: [0, 0, 1, 1] }] } })).toThrow();
});

test("the query asks tag-indexed questions over a few boxes along the route", () => {
  const long = Array.from({ length: 30 }, (_, i) => ({ x: i * 3000, z: (i % 2) * 400 }));
  const boxes = skylineBoxes(long);
  expect(boxes.length).toBeGreaterThan(2);
  for (const b of boxes) expect(Math.max(b.maxX - b.minX, b.maxZ - b.minZ)).toBeLessThanOrEqual(24000 + 12000 + 1);
  // Every route point inside a box.
  for (const p of long) expect(boxes.some(b => p.x >= b.minX && p.x <= b.maxX && p.z >= b.minZ && p.z <= b.maxZ)).toBe(true);
  const q = skylineQuery(route, reference);
  for (const s of ["way[amenity=place_of_worship]", '"building:levels"~', "height~", '"tower:type"~', "barrier=city_wall", "out tags geom"]) expect(q).toContain(s);
  expect(q).not.toContain("around:");
});

test("routes prepared before the skyline get it on load from the cached answer, never fetching", async () => {
  const dir = await mkdtemp(join(tmpdir(), "skyline-"));
  try {
    let fetched = 0;
    const overpass = new StreetLayoutService({ directory: join(dir, "layout"), fetch: async () => { fetched++; return new Response(JSON.stringify(data)); } });
    const store = new WorldStore(join(dir, "world"));
    const world: RouteWorld = { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 11000, maxZ: 1000 }, roads: [], rails: [], waterways: [], water: [], areas: [], buildings: [] };
    const saved = await store.save(world);
    const map = { controlPoints: route.map(p => ({ ...p, y: 0 })), meta: { routeId: "route_test", geoReference: reference, realWorld: { version: ROUTE_WORLD_VERSION, source: "openfreemap", ...saved, matched: 1, counts: { roads: 0, buildings: 0, water: 0, areas: 0, waterways: 0, rails: 0 }, structures: { bridges: [], tunnels: [] } } } } as unknown as MapData;
    let arrived!: () => void;
    const later = new Promise<void>(resolve => { arrived = resolve; });
    expect((await withSkyline(map, arrived, overpass, store)).meta.realWorld!.skyline).toBeUndefined();
    await later;
    const upgraded = await withSkyline(map, undefined, overpass, store);
    expect(upgraded.meta.realWorld!.skyline).toBe(SKYLINE_VERSION);
    expect(fetched).toBe(1);
    const joined = validateRouteWorld(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await store.read(upgraded.meta.realWorld!.hash)))));
    expect(joined.skyline!.buildings.length).toBe(7);
    expect(await withSkyline(upgraded, undefined, overpass, store)).toBe(upgraded);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
