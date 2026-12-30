// Landmarks for the skyline, by tags and heights alone (any town): places of worship, towers
// (tower:type=bell_tower|clock|defensive) and tall buildings (height ≥ SKY_TALL m or SKY_LEVELS
// storeys) within SKYLINE_CORRIDOR of the route, and city walls beyond the fortifications'
// corridor. The route world holds buildings only near the route; these stand on the horizon, drawn
// far only (`client/world/skyline.ts`). One bounded Overpass query per route (tag-indexed
// statements over a few boxes along it), cached on disk beside the street layouts; any failure
// leaves the route without them and never holds it up.
import type { GeoReference } from "@shared/geography";
import { worldToGeo } from "@shared/geography";
import type { MapData } from "@shared/mapFormat";
import { PolylineIndex, makeNearestRoadPoint } from "@shared/PolylineIndex";
import { BuildingKind, FortPart, FortWallKind, RoofShape, SKYLINE_VERSION, validateRouteWorld, Worship, type FortWall, type RouteWorld, type WorldBuilding } from "@shared/routeWorld";
import { FORT_CORRIDOR } from "./fortifications";
import { projector, pointInArea, ringArea, worshipRite } from "./routeWorldBuilder";
import { metres, streetLayoutService, type OverpassData, type StreetLayoutService } from "./streetLayout";
import { worldStore, type WorldStore } from "./worldStore";

/** Landmarks within this distance of the route stand on its skyline (m). */
export const SKYLINE_CORRIDOR = 6000;
/** Tall buildings: mapped height (m) or storeys. */
const SKY_TALL = 40, SKY_LEVELS = 13, STOREY = 3.1;
/** One query box covers at most this much of the route across (m), so a long route asks for a
 *  few boxes along it rather than one over a whole region. */
const BOX = 24000;
/** Places of worship smaller or larger than this (m²) are shrines or grounds, not buildings. */
const WORSHIP_MIN = 60, WORSHIP_MAX = 8000;
/** Denominations (OSM denomination=*) by rite; others take the name rules of the route world. */
const DENOMINATIONS: [Worship, RegExp][] = [
  [Worship.Orthodox, /orthodox/],
  [Worship.Catholic, /catholic/],
  [Worship.Protestant, /protestant|lutheran|reformed|evangelical|methodist|baptist|anglican|calvinist|presbyterian|adventist|pentecostal/],
];

type Tags = Record<string, string>;
type Geometry = ({ lat: number; lon: number } | null)[] | undefined;

/** Douglas–Peucker on an open polyline of x, z pairs (a closed one keeps both ends). */
function simplify(pts: readonly number[], tolerance: number): number[] {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!, ax = pts[a * 2], az = pts[a * 2 + 1], dx = pts[b * 2] - ax, dz = pts[b * 2 + 1] - az, len = Math.hypot(dx, dz);
    let best = -1, bestD = tolerance;
    for (let i = a + 1; i < b; i++) { const px = pts[i * 2] - ax, pz = pts[i * 2 + 1] - az, d = len > 1e-9 ? Math.abs(px * dz - pz * dx) / len : Math.hypot(px, pz); if (d > bestD) { bestD = d; best = i; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(Math.round(pts[i * 2] * 100) / 100, Math.round(pts[i * 2 + 1] * 100) / 100);
  return out;
}

/** Boxes (route-local min/max) padded by the corridor that cover the route, each at most BOX across. */
export function skylineBoxes(points: readonly { x: number; z: number }[], corridor = SKYLINE_CORRIDOR): { minX: number; minZ: number; maxX: number; maxZ: number }[] {
  const flat: number[] = [];
  for (const p of points) flat.push(p.x, p.z);
  const line = simplify(flat, 200), boxes: { minX: number; minZ: number; maxX: number; maxZ: number }[] = [];
  let box: (typeof boxes)[number] | null = null;
  for (let i = 0; i < line.length; i += 2) {
    const x = line[i], z = line[i + 1];
    if (box && Math.max(box.maxX, x) - Math.min(box.minX, x) <= BOX && Math.max(box.maxZ, z) - Math.min(box.minZ, z) <= BOX) { box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x); box.minZ = Math.min(box.minZ, z); box.maxZ = Math.max(box.maxZ, z); continue; }
    // A new box starts at the last point of the previous one, so the route between is covered.
    const from: [number, number] = box && i >= 2 ? [line[i - 2], line[i - 1]] : [x, z];
    box = { minX: Math.min(from[0], x), maxX: Math.max(from[0], x), minZ: Math.min(from[1], z), maxZ: Math.max(from[1], z) };
    boxes.push(box);
  }
  return boxes.map(b => ({ minX: b.minX - corridor, minZ: b.minZ - corridor, maxX: b.maxX + corridor, maxZ: b.maxZ + corridor }));
}

/** One Overpass query for the skyline landmarks round the route. */
export function skylineQuery(points: readonly { x: number; z: number }[], reference: GeoReference, corridor = SKYLINE_CORRIDOR): string {
  const parts: string[] = [];
  for (const b of skylineBoxes(points, corridor)) {
    const sw = worldToGeo(b.minX, b.maxZ, reference), ne = worldToGeo(b.maxX, b.minZ, reference);
    const bb = `(${sw.latitude.toFixed(5)},${sw.longitude.toFixed(5)},${ne.latitude.toFixed(5)},${ne.longitude.toFixed(5)})`;
    parts.push(`way[amenity=place_of_worship]${bb};way[building~"^(church|cathedral|chapel|basilica|mosque|synagogue|temple)$"]${bb};`
      + `way[man_made=tower]["tower:type"~"^(bell_tower|clock|clock_tower|defensive)$"]${bb};way["building:levels"~"^(1[3-9]|[2-9][0-9])$"]${bb};`
      + `way[height~"^([4-9][0-9]|[1-9][0-9][0-9])([.,][0-9]+)? ?m?$"][building]${bb};way[barrier=city_wall]${bb};way[historic~"^(citywalls|city_walls)$"]${bb};`);
  }
  // Overpass gives up (timeout) before the service's own 60 s request timeout.
  return `[out:json][timeout:50][maxsize:33554432];(${parts.join("")});out tags geom qt;`;
}

/** The rite of a mapped place of worship: its denomination, else its religion and names. */
export function skylineRite(tags: Tags): Worship {
  const religion = tags.religion ?? "", denomination = (tags.denomination ?? "").toLowerCase();
  if (religion === "christian" || (!religion && denomination)) for (const [rite, pattern] of DENOMINATIONS) if (pattern.test(denomination)) return rite;
  return worshipRite(religion, Object.entries(tags).filter(([k]) => k === "name" || k.startsWith("name:") || k === "official_name").map(([, v]) => v));
}

const hashId = (id: number) => { let h = Math.imul(id | 0, 0x27d4eb2d) ^ Math.imul((id / 4294967296) | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return (h ^ (h >>> 13)) >>> 0; };

/** Overpass answer in route-local metres: the landmarks within `corridor` of the route (walls
 *  only beyond the fortifications' corridor, which holds those nearer). */
export function parseSkyline(data: OverpassData, reference: GeoReference, route: readonly { x: number; z: number }[], corridor = SKYLINE_CORRIDOR): { buildings: WorldBuilding[]; walls: FortWall[] } {
  const project = projector(reference), index = new PolylineIndex(route.map(p => ({ x: p.x, y: 0, z: p.z }))), probe = makeNearestRoadPoint();
  const distance = (x: number, z: number) => Math.sqrt(index.nearest(x, z, probe, corridor + 1).distanceSq);
  const toLocal = (geometry: Geometry) => { const pts: number[] = []; for (const g of geometry ?? []) if (g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) { const p = project(g.lon, g.lat); pts.push(p.x, p.z); } return pts; };
  const buildings: WorldBuilding[] = [], walls: FortWall[] = [], seen = new Set<number>();
  for (const e of data.elements) {
    if (e.type !== "way" || seen.has(e.id)) continue;
    seen.add(e.id);
    const tags = e.tags ?? {}, pts = toLocal(e.geometry);
    if (pts.length < 4) continue;
    const closed = pts.length >= 8 && Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < .01;
    if (!closed) {
      // City walls: lines, beyond the fortifications' corridor.
      if ((tags.barrier === "city_wall" || tags.historic === "citywalls" || tags.historic === "city_walls") && !(tags.tunnel && tags.tunnel !== "no")) {
        let far = true;
        for (let i = 0; i < pts.length && far; i += 2) far = distance(pts[i], pts[i + 1]) > FORT_CORRIDOR;
        let near = false;
        for (let i = 0; i < pts.length && !near; i += 2) near = distance(pts[i], pts[i + 1]) <= corridor;
        if (far && near) walls.push({ kind: FortWallKind.CityWall, pts: simplify(pts, 1), ...(metres(tags.height) ? { height: metres(tags.height)! } : {}) });
      }
      continue;
    }
    const ring = simplify(pts, .5).slice(0, -2), area = Math.abs(ringArea(ring));
    if (ring.length < 6) continue;
    let cx = 0, cz = 0; for (let i = 0; i < ring.length; i += 2) { cx += ring[i]; cz += ring[i + 1]; } cx /= ring.length / 2; cz /= ring.length / 2;
    if (distance(cx, cz) > corridor) continue;
    const levels = Number(tags["building:levels"]), mapped = metres(tags.height) ?? (levels > 0 ? levels * STOREY : undefined), seed = hashId(e.id);
    const type = tags["tower:type"], tower = tags.man_made === "tower" && type ? type === "clock" || type === "clock_tower" ? FortPart.Clock : FortPart.Tower : undefined;
    const worship = tags.amenity === "place_of_worship" || /^(church|cathedral|chapel|basilica|mosque|synagogue|temple)$/.test(tags.building ?? "");
    if (tower !== undefined) buildings.push({ ring, height: mapped ?? 1, roof: type === "bell_tower" ? RoofShape.Hip : RoofShape.Flat, kind: BuildingKind.House, seed, fort: tower });
    else if (worship && tags.building && area >= WORSHIP_MIN && area <= WORSHIP_MAX) buildings.push({ ring, height: mapped ?? 8, roof: RoofShape.Gable, kind: BuildingKind.House, seed, worship: skylineRite(tags) });
    else if (tags.building && mapped !== undefined && (mapped >= SKY_TALL || levels >= SKY_LEVELS)) buildings.push({ ring, height: Math.round(mapped * 10) / 10, roof: RoofShape.Flat, kind: BuildingKind.Block, seed });
  }
  return { buildings, walls };
}

/**
 * The world with its skyline: the landmarks it does not hold already (a building of the world
 * under a landmark's centre is the same one), Christian places of worship of unknown rite taking
 * the rite most of the region's share, as the world's own do (`tagWorship`).
 */
export function attachSkyline(world: RouteWorld, sky: { buildings: WorldBuilding[]; walls: FortWall[] }): RouteWorld {
  const cell = 64, grid = new Map<number, WorldBuilding[]>();
  for (const b of world.buildings) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < b.ring.length; i += 2) { minX = Math.min(minX, b.ring[i]); maxX = Math.max(maxX, b.ring[i]); minZ = Math.min(minZ, b.ring[i + 1]); maxZ = Math.max(maxZ, b.ring[i + 1]); }
    for (let i = Math.floor(minX / cell); i <= Math.floor(maxX / cell); i++) for (let j = Math.floor(minZ / cell); j <= Math.floor(maxZ / cell); j++) { const k = i * 65536 + j, list = grid.get(k); if (list) list.push(b); else grid.set(k, [b]); }
  }
  const held = (x: number, z: number) => (grid.get(Math.floor(x / cell) * 65536 + Math.floor(z / cell)) ?? []).some(b => pointInArea(x, z, [b.ring]));
  const buildings = sky.buildings.filter(b => { let x = 0, z = 0; const n = b.ring.length / 2; for (let i = 0; i < n; i++) { x += b.ring[i * 2]; z += b.ring[i * 2 + 1]; } return !held(x / n, z / n); });
  const rites = [...world.buildings, ...buildings].map(b => b.worship).filter(r => r !== undefined), count = (r: Worship) => rites.filter(v => v === r).length;
  const orthodox = count(Worship.Orthodox), catholic = count(Worship.Catholic), protestant = count(Worship.Protestant), western = catholic + protestant;
  const prior = orthodox + western < 3 ? Worship.Christian : orthodox >= 2 * western ? Worship.Orthodox : western >= 2 * orthodox ? catholic >= protestant ? Worship.Catholic : Worship.Protestant : Worship.Christian;
  const { skyline: _old, ...rest } = world; void _old;
  const list = buildings.map(b => b.worship === Worship.Christian ? { ...b, worship: prior } : b);
  return { ...rest, ...(list.length || sky.walls.length ? { skyline: { buildings: list, walls: sky.walls } } : {}) };
}

// ─── routes prepared before the skyline ──────────────────────────────

const background = new Map<string, Promise<void>>();

/**
 * A saved real-world route with its skyline, for routes prepared without it: its world gains the
 * far landmarks (a new content-addressed world). Nothing is fetched on this path: when the answer
 * is not cached yet it is fetched in the background, `later` is called when it arrives, and this
 * load goes on without.
 */
export async function withSkyline(map: MapData, later?: () => void, overpass: StreetLayoutService = streetLayoutService, store: WorldStore = worldStore): Promise<MapData> {
  const manifest = map.meta.realWorld, reference = map.meta.geoReference;
  if (!manifest || !reference || manifest.skyline === SKYLINE_VERSION) return map;
  const query = skylineQuery(map.controlPoints, reference), data = await overpass.cached(query);
  if (!data) {
    if (!background.has(query)) background.set(query, overpass.load(query).then(() => later?.(), error => console.warn(`[route] skyline unavailable for ${map.meta.routeId}: ${(error as Error).message}`)).finally(() => background.delete(query)));
    return map;
  }
  try {
    const sky = parseSkyline(data, reference, map.controlPoints);
    let saved = { hash: manifest.hash, bytes: manifest.bytes };
    if (sky.buildings.length || sky.walls.length) {
      const world = validateRouteWorld(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await store.read(manifest.hash)))));
      const joined = attachSkyline(world, sky);
      saved = await store.save(joined);
      console.log(`[route] skyline for ${map.meta.routeId}: ${joined.skyline?.buildings.length ?? 0} landmarks, ${joined.skyline?.walls.length ?? 0} walls`);
    }
    return { ...map, meta: { ...map.meta, realWorld: { ...manifest, ...saved, skyline: SKYLINE_VERSION } } };
  } catch (error) {
    console.warn(`[route] skyline not applied to ${map.meta.routeId}: ${(error as Error).message}`);
    return map;
  }
}
