import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachForts, fortQuery, isFortress, parseForts, partKind, wallKind, withForts } from "./fortifications";
import { StreetLayoutService, type OverpassData } from "./streetLayout";
import { WorldStore } from "./worldStore";
import { BuildingKind, FORTS_VERSION, FortPart, FortWallKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, validateRouteWorld, type RouteWorld } from "@shared/routeWorld";
import type { MapData } from "@shared/mapFormat";

// A synthetic town (a reference point with no place behind it): a star fort mapped as a
// multipolygon of two outer ways, its escarps, a castle that is a palace with a garden wall, a
// city wall in several tagging styles, towers and a gate.
const reference = { latitude: 48.5, longitude: 11.25, projectionLatitude: 48.5, elevationOrigin: 300 };
const geo = (x: number, z: number) => ({ lat: reference.latitude - z / 111320, lon: reference.longitude + x / (111320 * Math.cos(reference.projectionLatitude * Math.PI / 180)) });
const way = (id: number, tags: Record<string, string>, pts: number[]) => ({ type: "way", id, tags, geometry: Array.from({ length: pts.length / 2 }, (_, i) => geo(pts[i * 2], pts[i * 2 + 1])) });
const square = (x: number, z: number, s: number) => [x, z, x + s, z, x + s, z + s, x, z + s, x, z];
const star: number[] = [];
for (let k = 10; k >= 0; k--) { const a = k / 10 * Math.PI * 2, r = k % 2 ? 95 : 150; star.push(r * Math.cos(a), r * Math.sin(a)); }
const half = star.length / 2 + (star.length / 2) % 2;
const data: OverpassData = { elements: [
  { type: "relation", id: 1, tags: { historic: "fort", type: "multipolygon" }, members: [
    { type: "way", role: "outer", geometry: way(0, {}, star.slice(0, half + 2)).geometry },
    { type: "way", role: "outer", geometry: way(0, {}, [...star.slice(half), star[0], star[1]]).geometry },
  ] } as unknown as OverpassData["elements"][number],
  // The escarp, and a wall running out of the fort and on for a kilometre along a river.
  way(2, { barrier: "retaining_wall" }, star.map(v => v * .98)),
  way(3, { barrier: "retaining_wall" }, [140, 0, 170, 0, 1200, 0]),
  way(4, { barrier: "wall", tunnel: "yes" }, [0, 0, 50, 0]),
  way(5, { historic: "castle", castle_type: "palace" }, square(1000, 400, 100)),
  way(6, { barrier: "wall" }, [1010, 410, 1090, 410]),
  // City walls: barrier=city_wall with a height, historic=citywalls alone, a castle wall, a wide wall mapped as an area.
  way(7, { barrier: "city_wall", height: "9" }, [2000, 0, 2100, 0]),
  way(8, { historic: "citywalls" }, [2100, 0, 2200, 50]),
  way(9, { barrier: "wall", wall: "castle_wall" }, [2200, 50, 2250, 120]),
  way(10, { barrier: "city_wall", building: "wall" }, square(2300, 100, 20)),
  // Towers and a gate.
  way(11, { man_made: "tower", "tower:type": "clock_tower", building: "yes" }, square(10, 10, 5)),
  way(12, { man_made: "tower", "tower:type": "defensive", building: "tower" }, square(2100, -8, 6)),
  way(13, { man_made: "tower", "tower:type": "defensive", "building:part": "yes" }, square(-40, -40, 4)),
  way(14, { historic: "city_gate", building: "gatehouse" }, square(-20, 60, 10)),
  way(15, { man_made: "tower", "tower:type": "communication" }, square(60, -60, 4)),
] as OverpassData["elements"] };

test("tag rules: fortresses, walls, towers by OSM tags alone", () => {
  expect(isFortress({ historic: "castle", castle_type: "fortress" })).toBe(true);
  expect(isFortress({ historic: "citadel" })).toBe(true);
  expect(isFortress({ historic: "castle", castle_type: "manor" })).toBe(false);
  expect(wallKind({ barrier: "city_wall" })).toBe(FortWallKind.CityWall);
  expect(wallKind({ historic: "citywalls" })).toBe(FortWallKind.CityWall);
  expect(wallKind({ barrier: "wall", wall: "castle_wall" })).toBe(FortWallKind.CityWall);
  expect(wallKind({ barrier: "retaining_wall" })).toBe(FortWallKind.Retaining);
  expect(wallKind({ barrier: "wall", tunnel: "yes" })).toBeUndefined();
  expect(partKind({ man_made: "tower", "tower:type": "clock" })).toBe(FortPart.Clock);
  expect(partKind({ building: "clock_tower" })).toBe(FortPart.Clock);
  expect(partKind({ man_made: "tower", "tower:type": "defensive" })).toBe(FortPart.Tower);
  expect(partKind({ man_made: "tower", "tower:type": "bell_tower" })).toBeUndefined();
  expect(partKind({ historic: "city_gate" })).toBe(FortPart.Gate);
});

test("a star fort, its walls clipped to it, city walls anywhere, towers and gates", () => {
  const f = parseForts(data, reference);
  // The multipolygon's two outer ways joined into one ring; the palace is no fortress.
  expect(f.outlines.length).toBe(1);
  expect(f.outlines[0].length / 2).toBeGreaterThanOrEqual(10);
  const lengths = (k: FortWallKind) => f.walls.filter(w => w.kind === k).map(w => { let l = 0; for (let i = 2; i < w.pts.length; i += 2) l += Math.hypot(w.pts[i] - w.pts[i - 2], w.pts[i + 1] - w.pts[i - 1]); return Math.round(l); }).sort((a, b) => a - b);
  // The escarp whole; the river wall only as far as the margin beyond the fort (to x 170).
  const retaining = lengths(FortWallKind.Retaining);
  expect(retaining.length).toBe(2);
  expect(retaining[0]).toBe(30);
  expect(retaining[1]).toBeGreaterThan(880);
  // The palace garden wall and the wall in a tunnel are not fortifications.
  expect(lengths(FortWallKind.Wall)).toEqual([]);
  // Three city walls as lines (one with its mapped height); the wide one as a wall block.
  expect(lengths(FortWallKind.CityWall).length).toBe(3);
  expect(f.walls.find(w => w.kind === FortWallKind.CityWall && w.height)?.height).toBe(9);
  const parts = f.parts.map(p => [p.part, p.building]).sort();
  expect(parts).toEqual([[FortPart.Clock, true], [FortPart.Gate, true], [FortPart.Tower, false], [FortPart.Tower, true], [FortPart.Wall, true]].sort());
  // The query asks for exactly these kinds of features, round the route.
  const q = fortQuery([{ x: 0, z: 0 }, { x: 500, z: 0 }], reference);
  for (const s of ['historic~"^(fort|castle|citadel)$"', "map_to_area", "barrier=city_wall", "citywalls", "wall=castle_wall", '"tower:type"~"^(defensive|clock|clock_tower)$"', "building=clock_tower", "historic=city_gate", "around:2000,"]) expect(q).toContain(s);
});

test("fortifications join the route world: parts tag the matching buildings, unmatched towers and walls become blocks", () => {
  const ring = (x: number, z: number, s: number) => square(x, z, s).slice(0, 8);
  const world: RouteWorld = {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -500, minZ: -500, maxX: 2500, maxZ: 500 },
    roads: [], rails: [], waterways: [], water: [], areas: [],
    buildings: [
      { ring: ring(10, 10, 5), height: 5, roof: RoofShape.Hip, kind: BuildingKind.House, seed: 1 },
      { ring: ring(2100, -8, 6), height: 5, roof: RoofShape.Flat, kind: BuildingKind.House, seed: 2 },
      // The gatehouse inside a much larger building: left to it, no block.
      { ring: ring(-60, 40, 80), height: 12, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 3 },
      { ring: ring(150, 150, 20), height: 5, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 4 },
    ],
  };
  const joined = validateRouteWorld(attachForts(world, parseForts(data, reference)));
  expect(joined.buildings.map(b => b.fort)).toEqual([FortPart.Clock, FortPart.Tower, undefined, undefined]);
  // The tower mapped as a building part and the wide wall with no building of the tiles.
  expect(joined.forts!.blocks!.map(b => b.part).sort()).toEqual([FortPart.Tower, FortPart.Wall]);
  // Walls within the world's bounds only (the river wall reaches in; all three city walls do).
  expect(joined.forts!.walls.length).toBe(5);
  expect(() => validateRouteWorld({ ...joined, forts: { outlines: [], walls: [{ kind: 7 as FortWallKind, pts: [0, 0, 1, 1] }] } })).toThrow();
  expect(() => validateRouteWorld({ ...joined, buildings: [{ ...joined.buildings[0], fort: 9 as FortPart }] })).toThrow();
});

test("routes prepared before fortifications get them on load from the cached answer, never fetching", async () => {
  const dir = await mkdtemp(join(tmpdir(), "forts-"));
  try {
    let fetched = 0;
    const overpass = new StreetLayoutService({ directory: join(dir, "layout"), fetch: async () => { fetched++; return new Response(JSON.stringify(data)); } });
    const store = new WorldStore(join(dir, "world"));
    const world: RouteWorld = { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -500, minZ: -500, maxX: 2500, maxZ: 500 }, roads: [], rails: [], waterways: [], water: [], areas: [], buildings: [] };
    const saved = await store.save(world);
    const map = { controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 500, y: 0, z: 0 }], meta: { routeId: "route_test", geoReference: reference, realWorld: { version: ROUTE_WORLD_VERSION, source: "openfreemap", ...saved, matched: 1, counts: { roads: 0, buildings: 0, water: 0, areas: 0, waterways: 0, rails: 0 }, structures: { bridges: [], tunnels: [] } } } } as unknown as MapData;
    // Not cached: this load goes on without; the answer is fetched in the background.
    let arrived!: () => void;
    const later = new Promise<void>(resolve => { arrived = resolve; });
    expect((await withForts(map, arrived, overpass, store)).meta.realWorld!.forts).toBeUndefined();
    await later;
    expect(fetched).toBe(1);
    const upgraded = await withForts(map, undefined, overpass, store);
    expect(upgraded.meta.realWorld!.forts).toBe(FORTS_VERSION);
    expect(fetched).toBe(1);
    const joined = validateRouteWorld(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await store.read(upgraded.meta.realWorld!.hash)))));
    expect(joined.forts!.walls.length).toBe(5);
    // Current: nothing to do.
    expect(await withForts(upgraded, undefined, overpass, store)).toBe(upgraded);
    // An unreachable service: the route loads without fortifications.
    const down = new StreetLayoutService({ directory: join(dir, "down"), fetch: async () => { throw new Error("offline"); } });
    let failed = false;
    const none = await withForts(map, () => { failed = true; }, down, store);
    expect(none.meta.realWorld!.forts).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(failed).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
