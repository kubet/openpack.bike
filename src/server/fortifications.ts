// Fortifications near the route from OpenStreetMap, by tags and geometry alone (any town):
// fortress areas (historic=fort|castle|citadel; castles that are homes excluded by castle_type),
// the walls mapped in or along them (barrier=retaining_wall|wall|city_wall), city walls anywhere
// near the route (barrier=city_wall, historic=citywalls, barrier=wall + wall=castle_wall), and the
// fortification buildings: towers (man_made=tower + tower:type=defensive|clock, building=
// clock_tower), gatehouses (historic=city_gate) and walls mapped as areas. The vector tiles carry
// no barriers, so this is one bounded Overpass query per route corridor, cached on disk beside the
// street layouts; any failure leaves the route without fortifications and never holds it up.
import type { GeoReference } from "@shared/geography";
import { worldToGeo, inLongitudeRange } from "@shared/geography";
import type { MapData } from "@shared/mapFormat";
import { FORTS_VERSION, FortPart, FortWallKind, validateRouteWorld, type FortBlock, type FortWall, type RouteWorld, type WorldBuilding } from "@shared/routeWorld";
import { projector, pointInArea, ringArea } from "./routeWorldBuilder";
import { metres, streetLayoutService, type OverpassData, type StreetLayoutService } from "./streetLayout";
import { worldStore, type WorldStore } from "./worldStore";

/** Fortifications within this distance of the route are read: a hilltop fortress reads from the
 *  ride kilometres away (m). */
export const FORT_CORRIDOR = 2000;
/** Route preparation waits at most this long for the answer once the street layout is in (ms). */
export const FORT_WAIT = 8000;
/** Walls this far outside a fortress outline are still its own: ditches and outworks (m). */
const FORT_MARGIN = 30;
/** Castles that are homes, not fortresses (OSM castle_type). */
const NOT_FORTRESS = new Set(["palace", "manor", "stately", "schloss", "hunting_lodge", "fortified_church"]);
const WALLS = "retaining_wall|wall|city_wall";
/** A mapped part matches a building of the tiles whose area is within this factor of its own. */
const MATCH = 2.5;
/** Least area of a fortress outline (m²): smaller "castles" are ruins of a tower or a marker. */
const OUTLINE_MIN = 400;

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

// ─── tag rules ───────────────────────────────────────────────────────

/** A fortress area: a fort, a citadel, or a castle that is not a home. */
export function isFortress(tags: Tags): boolean {
  return (tags.historic === "fort" || tags.historic === "citadel" || tags.historic === "castle") && !NOT_FORTRESS.has(tags.castle_type ?? "");
}
/** The fortification wall a way is, or undefined. City walls count anywhere; retaining and plain
 *  walls only in a fortress (the caller decides). Walls in tunnels are underground. */
export function wallKind(tags: Tags): FortWallKind | undefined {
  if (tags.tunnel && tags.tunnel !== "no") return undefined;
  if (tags.barrier === "city_wall" || tags.historic === "citywalls" || tags.historic === "city_walls" || (tags.barrier === "wall" && tags.wall === "castle_wall")) return FortWallKind.CityWall;
  if (tags.barrier === "retaining_wall") return FortWallKind.Retaining;
  if (tags.barrier === "wall") return FortWallKind.Wall;
  return undefined;
}
/** The fortification building a mapped footprint is: the clock tower treatment only where mapped
 *  as a clock tower. */
export function partKind(tags: Tags): FortPart | undefined {
  const type = tags["tower:type"];
  if (tags.building === "clock_tower" || tags["building:part"] === "clock_tower" || (tags.man_made === "tower" && (type === "clock" || type === "clock_tower"))) return FortPart.Clock;
  if (tags.man_made === "tower" && type === "defensive") return FortPart.Tower;
  if (tags.historic === "city_gate" || tags.building === "gatehouse") return FortPart.Gate;
  return undefined;
}

/** One Overpass query for the fortifications within FORT_CORRIDOR of the route. */
export function fortQuery(points: readonly { x: number; z: number }[], reference: GeoReference, corridor = FORT_CORRIDOR): string {
  // The corridor line is the route simplified well inside the corridor; long routes get coarser.
  const flat: number[] = [];
  for (const p of points) flat.push(p.x, p.z);
  let tolerance = 100, line = simplify(flat, tolerance);
  while (line.length > 1200) line = simplify(flat, tolerance *= 2);
  const a = `around:${corridor},${Array.from({ length: line.length / 2 }, (_, i) => { const g = worldToGeo(line[i * 2], line[i * 2 + 1], reference); return `${g.latitude.toFixed(5)},${inLongitudeRange(g.longitude).toFixed(5)}`; }).join(",")}`;
  // Overpass gives up (timeout) before the service's own 60 s request timeout.
  return `[out:json][timeout:50][maxsize:67108864];(way(${a})[historic~"^(fort|castle|citadel)$"];relation(${a})[historic~"^(fort|castle|citadel)$"];)->.forts;.forts map_to_area->.inside;`
    + `(.forts;way(area.inside)[barrier~"^(${WALLS})$"];way(around.forts:${FORT_MARGIN})[barrier~"^(${WALLS})$"];way(area.inside)[man_made=tower];`
    + `way(${a})[barrier=city_wall];way(${a})[historic~"^(citywalls|city_walls)$"];way(${a})[barrier=wall][wall=castle_wall];`
    + `way(${a})[man_made=tower]["tower:type"~"^(defensive|clock|clock_tower)$"];way(${a})[building=clock_tower];way(${a})[historic=city_gate];);out tags geom qt;`;
}

export interface FortPartSite { part: FortPart; ring: number[]; height?: number; /** Mapped as a building (so the tiles have it). */ building: boolean }
export interface ParsedForts { outlines: number[][]; walls: FortWall[]; parts: FortPartSite[] }

/** Closed rings from a relation's outer member ways, joined end to end. */
function joinRings(lines: number[][]): number[][] {
  const rings: number[][] = [], open = lines.filter(l => l.length >= 4).map(l => l.slice());
  const same = (l: number[], i: number, m: number[], j: number) => Math.abs(l[i] - m[j]) < .01 && Math.abs(l[i + 1] - m[j + 1]) < .01;
  while (open.length) {
    let ring = open.pop()!;
    for (let grew = true; grew && !same(ring, 0, ring, ring.length - 2);) {
      grew = false;
      for (let k = 0; k < open.length; k++) {
        const m = open[k], e = ring.length - 2, f = m.length - 2;
        const rev = () => { const r: number[] = []; for (let i = m.length - 2; i >= 0; i -= 2) r.push(m[i], m[i + 1]); return r; };
        if (same(ring, e, m, 0)) ring = [...ring, ...m.slice(2)];
        else if (same(ring, e, m, f)) ring = [...ring, ...rev().slice(2)];
        else if (same(ring, 0, m, f)) ring = [...m, ...ring.slice(2)];
        else if (same(ring, 0, m, 0)) ring = [...rev(), ...ring.slice(2)];
        else continue;
        open.splice(k, 1); grew = true; break;
      }
    }
    if (ring.length >= 8 && same(ring, 0, ring, ring.length - 2)) rings.push(ring.slice(0, -2));
  }
  return rings;
}

/** Overpass answer in route-local metres: fortress outlines, the walls that belong to one (inside
 *  or within FORT_MARGIN of an outline; city walls everywhere), and the fortification buildings. */
export function parseForts(data: OverpassData, reference: GeoReference): ParsedForts {
  const project = projector(reference), outlines: number[][] = [], lines: { kind: FortWallKind; height?: number; pts: number[] }[] = [], parts: FortPartSite[] = [];
  const toLocal = (geometry: Geometry) => {
    const pts: number[] = [];
    for (const g of geometry ?? []) if (g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) { const p = project(g.lon, g.lat); pts.push(p.x, p.z); }
    return pts;
  };
  const closedRing = (pts: number[]) => pts.length >= 8 && Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < .01 ? pts.slice(0, -2) : null;
  const outline = (ring: number[]) => { if (Math.abs(ringArea(ring)) > OUTLINE_MIN) outlines.push(simplify([...ring, ring[0], ring[1]], .5).slice(0, -2)); };
  const seen = new Set<number>();
  for (const e of data.elements) {
    const tags = e.tags ?? {};
    if (e.type === "relation") {
      if (isFortress(tags)) for (const ring of joinRings(((e as { members?: { role?: string; type?: string; geometry?: Geometry }[] }).members ?? []).filter(m => m.type === "way" && m.role !== "inner").map(m => toLocal(m.geometry)))) outline(ring);
      continue;
    }
    if (e.type !== "way" || seen.has(e.id)) continue;
    seen.add(e.id);
    const pts = toLocal(e.geometry), ring = closedRing(pts);
    // A fortress area that is also mapped as a building (a keep, a fort block) is a building too.
    if (isFortress(tags) && ring) { outline(ring); if (!tags.building) continue; }
    const part = partKind(tags), wall = wallKind(tags), height = metres(tags.height) ?? (Number(tags["building:levels"]) > 0 ? Number(tags["building:levels"]) * 3.2 : undefined);
    const building = !!tags.building && tags.building !== "no";
    if (ring && (part !== undefined || (wall !== undefined && (building || tags["building:part"] || tags.area === "yes")))) {
      // A wall mapped as an area (a wide wall's outline) is a block of masonry, not a line round it.
      parts.push({ part: part ?? FortPart.Wall, ring, building, ...(height ? { height } : {}) });
      continue;
    }
    if (wall !== undefined && pts.length >= 4) lines.push({ kind: wall, pts, ...(height ? { height } : {}) });
  }
  // Walls: the pieces inside a fortress or near its outline; city walls whole.
  const boxes = outlines.map(r => { let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity; for (let i = 0; i < r.length; i += 2) { minX = Math.min(minX, r[i]); maxX = Math.max(maxX, r[i]); minZ = Math.min(minZ, r[i + 1]); maxZ = Math.max(maxZ, r[i + 1]); } return { minX, minZ, maxX, maxZ }; });
  const near = (x: number, z: number) => outlines.some((ring, k) => {
    const b = boxes[k];
    if (x < b.minX - FORT_MARGIN || x > b.maxX + FORT_MARGIN || z < b.minZ - FORT_MARGIN || z > b.maxZ + FORT_MARGIN) return false;
    if (pointInArea(x, z, [ring])) return true;
    for (let i = 0, n = ring.length / 2; i < n; i++) { const j = (i + 1) % n, ax = ring[i * 2], az = ring[i * 2 + 1], dx = ring[j * 2] - ax, dz = ring[j * 2 + 1] - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))); if (Math.hypot(ax + dx * t - x, az + dz * t - z) < FORT_MARGIN) return true; }
    return false;
  });
  const walls: FortWall[] = [];
  for (const line of lines) {
    let run: number[] = [];
    const flush = () => { if (run.length >= 4) { const pts = simplify(run, .3); if (pts.length >= 4) walls.push({ kind: line.kind, pts, ...(line.height ? { height: line.height } : {}) }); } run = []; };
    for (let i = 0; i + 3 < line.pts.length; i += 2) {
      const keep = line.kind === FortWallKind.CityWall || near((line.pts[i] + line.pts[i + 2]) / 2, (line.pts[i + 1] + line.pts[i + 3]) / 2);
      if (!keep) { flush(); continue; }
      if (!run.length) run.push(line.pts[i], line.pts[i + 1]);
      run.push(line.pts[i + 2], line.pts[i + 3]);
    }
    flush();
  }
  const round = (r: number[]) => r.map(v => Math.round(v * 100) / 100);
  return { outlines: outlines.map(round), walls, parts: parts.map(p => ({ ...p, ring: round(p.ring) })) };
}

/** The world with its fortifications (within its bounds): each mapped part tags the building of
 *  the tiles it matches (the smallest holding its centre, of a like area); a tower with none (a
 *  building part, or rising from a bigger building) and a wall area on no building of the tiles
 *  become blocks of their own. */
export function attachForts(world: RouteWorld, forts: ParsedForts): RouteWorld {
  const b = world.bounds, inside = (pts: readonly number[]) => { for (let i = 0; i < pts.length; i += 2) if (pts[i] >= b.minX && pts[i] <= b.maxX && pts[i + 1] >= b.minZ && pts[i + 1] <= b.maxZ) return true; return false; };
  const outlines = forts.outlines.filter(inside), walls = forts.walls.filter(w => inside(w.pts)), blocks: FortBlock[] = [], tagged = new Map<WorldBuilding, FortPart>();
  const boxes = world.buildings.map(bld => { let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity; for (let i = 0; i < bld.ring.length; i += 2) { minX = Math.min(minX, bld.ring[i]); maxX = Math.max(maxX, bld.ring[i]); minZ = Math.min(minZ, bld.ring[i + 1]); maxZ = Math.max(maxZ, bld.ring[i + 1]); } return { minX, minZ, maxX, maxZ }; });
  for (const p of forts.parts) {
    if (!inside(p.ring)) continue;
    const n = p.ring.length / 2, area = Math.abs(ringArea(p.ring));
    let cx = 0, cz = 0; for (let i = 0; i < n; i++) { cx += p.ring[i * 2]; cz += p.ring[i * 2 + 1]; } cx /= n; cz /= n;
    let host: WorldBuilding | null = null, hostArea = Infinity;
    world.buildings.forEach((bld, i) => {
      const box = boxes[i];
      if (cx < box.minX || cx > box.maxX || cz < box.minZ || cz > box.maxZ) return;
      const a = Math.abs(ringArea(bld.ring));
      if (a < hostArea && pointInArea(cx, cz, [bld.ring])) { host = bld; hostArea = a; }
    });
    if (host && hostArea <= area * MATCH && area <= hostArea * MATCH) { if (!tagged.has(host)) tagged.set(host, p.part); continue; }
    // Unmatched: towers stand as blocks of their own (through a bigger host's roof), walls only
    // where nothing of the tiles stands; a gate is a passage, never a block across it.
    if (p.part === FortPart.Clock || p.part === FortPart.Tower || (p.part === FortPart.Wall && !host)) blocks.push({ part: p.part, ring: p.ring, ...(p.height ? { height: p.height } : {}) });
  }
  const buildings = tagged.size ? world.buildings.map(o => tagged.has(o) ? { ...o, fort: tagged.get(o)! } : o) : world.buildings;
  const { forts: _old, ...rest } = world; void _old;
  return { ...rest, buildings, ...(outlines.length || walls.length || blocks.length ? { forts: { outlines, walls, ...(blocks.length ? { blocks } : {}) } } : {}) };
}

// ─── routes prepared before fortifications ───────────────────────────

const background = new Map<string, Promise<void>>();

/**
 * A saved real-world route with its fortifications, for routes prepared without them: its world
 * gains the walls and parts (a new content-addressed world). Nothing is fetched on this path: when
 * the answer is not cached yet it is fetched in the background, `later` is called when it
 * arrives, and this load goes on without.
 */
export async function withForts(map: MapData, later?: () => void, overpass: StreetLayoutService = streetLayoutService, store: WorldStore = worldStore): Promise<MapData> {
  const manifest = map.meta.realWorld, reference = map.meta.geoReference;
  if (!manifest || !reference || manifest.forts === FORTS_VERSION) return map;
  const query = fortQuery(map.controlPoints, reference), data = await overpass.cached(query);
  if (!data) {
    if (!background.has(query)) background.set(query, overpass.load(query).then(() => later?.(), error => console.warn(`[route] fortifications unavailable for ${map.meta.routeId}: ${(error as Error).message}`)).finally(() => background.delete(query)));
    return map;
  }
  try {
    const forts = parseForts(data, reference);
    let saved = { hash: manifest.hash, bytes: manifest.bytes };
    if (forts.walls.length || forts.parts.length || forts.outlines.length) {
      const world = validateRouteWorld(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await store.read(manifest.hash)))));
      const joined = attachForts(world, forts);
      saved = await store.save(joined);
      console.log(`[route] fortifications for ${map.meta.routeId}: ${joined.forts?.outlines.length ?? 0} fortresses, ${joined.forts?.walls.length ?? 0} walls, ${joined.forts?.blocks?.length ?? 0} blocks, ${joined.buildings.filter(b => b.fort).length} buildings`);
    }
    return { ...map, meta: { ...map.meta, realWorld: { ...manifest, ...saved, forts: FORTS_VERSION } } };
  } catch (error) {
    console.warn(`[route] fortifications not applied to ${map.meta.routeId}: ${(error as Error).message}`);
    return map;
  }
}
