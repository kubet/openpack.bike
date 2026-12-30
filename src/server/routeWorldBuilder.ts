// Turns OpenMapTiles vector tiles into route-local real-world surroundings.

import { worldToGeo, type GeoReference } from "@shared/geography";
import { PolylineIndex, makeNearestRoadPoint } from "@shared/PolylineIndex";
import { ROAD_HALF } from "@shared/track";
import {
  AreaKind, BuildingKind, PIER_LINE_WIDTH, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, roadWidth, Worship,
  type RouteWorld, type WorldArea, type WorldBuilding, type WorldLine, type WorldRoad,
} from "@shared/routeWorld";
import { RoadGraph, type RoadAttributes } from "./roadGraph";
import type { PathPoint } from "./mapMatcher";
import { riddenIntervals, type SyntheticWay } from "./rideNetwork";
import { OSM_TILE_ZOOM, type DecodedTile } from "./osmTiles";
import type { TileFeature, TileValue } from "./vectorTile";

/** Distance from the recorded route inside which map data is fetched. */
export const WORLD_CORRIDOR = 1600;
const BUILDING_CORRIDOR = 750;
const ROAD_CORRIDOR = 1400;
const MAX_BUILDINGS = 60000;

export interface WorldTileId { x: number; y: number }
interface Box { minX: number; minZ: number; maxX: number; maxZ: number }

const R = 6378137;
function tileToLonLat(tx: number, ty: number, z: number) {
  const n = 2 ** z;
  return { lon: tx / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI };
}
function lonLatToTile(lon: number, lat: number, z: number) {
  const n = 2 ** z, rad = lat * Math.PI / 180;
  return { x: (lon + 180) / 360 * n, y: (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n };
}
export function projector(reference: GeoReference) {
  const cos = Math.cos(reference.projectionLatitude * Math.PI / 180);
  return (lon: number, lat: number) => {
    let dLon = lon - reference.longitude; dLon = ((dLon + 180) % 360 + 360) % 360 - 180;
    return { x: dLon * 111320 * cos, z: -(lat - reference.latitude) * 111320 };
  };
}
void R;

/** Every z14 tile whose area lies within the corridor of the recorded route. */
export function planWorldTiles(points: readonly { x: number; z: number }[], reference: GeoReference, corridor = WORLD_CORRIDOR, limit = 900): WorldTileId[] {
  const index = new PolylineIndex(points.map(p => ({ x: p.x, y: 0, z: p.z })));
  const project = projector(reference);
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const p of points) {
    const g = worldToGeo(p.x, p.z, reference);
    minLon = Math.min(minLon, g.longitude); maxLon = Math.max(maxLon, g.longitude); minLat = Math.min(minLat, g.latitude); maxLat = Math.max(maxLat, g.latitude);
  }
  const padLat = corridor / 111320, padLon = corridor / (111320 * Math.cos(reference.projectionLatitude * Math.PI / 180));
  const a = lonLatToTile(minLon - padLon, maxLat + padLat, OSM_TILE_ZOOM), b = lonLatToTile(maxLon + padLon, minLat - padLat, OSM_TILE_ZOOM);
  const tiles: WorldTileId[] = [], nearest = makeNearestRoadPoint();
  for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
    const nw = tileToLonLat(x, y, OSM_TILE_ZOOM), se = tileToLonLat(x + 1, y + 1, OSM_TILE_ZOOM);
    const p0 = project(nw.lon, nw.lat), p1 = project(se.lon, se.lat);
    const cx = (p0.x + p1.x) / 2, cz = (p0.z + p1.z) / 2, half = Math.hypot(p1.x - p0.x, p1.z - p0.z) / 2;
    if (Math.sqrt(index.nearest(cx, cz, nearest).distanceSq) <= corridor + half) tiles.push({ x: ((x % 2 ** OSM_TILE_ZOOM) + 2 ** OSM_TILE_ZOOM) % 2 ** OSM_TILE_ZOOM, y });
  }
  if (tiles.length > limit) throw new Error("This route covers too large an area for real-world map data. Ride it with stylized scenery.");
  return tiles;
}

// ─── geometry helpers ────────────────────────────────────────────────

function clipPolyline(pts: number[], min: number, max: number): number[][] {
  const out: number[][] = [];
  let current: number[] | null = null;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    let x0 = pts[i], y0 = pts[i + 1], x1 = pts[i + 2], y1 = pts[i + 3], t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    let visible = true;
    for (const [p, q] of [[-dx, x0 - min], [dx, max - x0], [-dy, y0 - min], [dy, max - y0]]) {
      if (p === 0) { if (q < 0) { visible = false; break; } continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) { visible = false; break; } if (r > t0) t0 = r; }
      else { if (r < t0) { visible = false; break; } if (r < t1) t1 = r; }
    }
    if (!visible) { current = null; continue; }
    const ax = x0 + dx * t0, ay = y0 + dy * t0, bx = x0 + dx * t1, by = y0 + dy * t1;
    if (!current || t0 > 0) { current = [ax, ay]; out.push(current); }
    current.push(bx, by);
    if (t1 < 1) current = null;
    void x1; void y1;
  }
  return out.filter(part => part.length >= 4);
}

function clipRing(ring: number[], minX: number, minY: number, maxX: number, maxY: number): number[] {
  let pts = ring;
  const edges: [(x: number, y: number) => boolean, (ax: number, ay: number, bx: number, by: number) => [number, number]][] = [
    [(x) => x >= minX, (ax, ay, bx, by) => [minX, ay + (by - ay) * (minX - ax) / (bx - ax)]],
    [(x) => x <= maxX, (ax, ay, bx, by) => [maxX, ay + (by - ay) * (maxX - ax) / (bx - ax)]],
    [(_, y) => y >= minY, (ax, ay, bx, by) => [ax + (bx - ax) * (minY - ay) / (by - ay), minY]],
    [(_, y) => y <= maxY, (ax, ay, bx, by) => [ax + (bx - ax) * (maxY - ay) / (by - ay), maxY]],
  ];
  for (const [inside, cut] of edges) {
    const n = pts.length / 2, next: number[] = [];
    if (!n) break;
    for (let i = 0; i < n; i++) {
      const ax = pts[i * 2], ay = pts[i * 2 + 1], j = (i + 1) % n, bx = pts[j * 2], by = pts[j * 2 + 1];
      const ia = inside(ax, ay), ib = inside(bx, by);
      if (ia) next.push(ax, ay);
      if (ia !== ib) next.push(...cut(ax, ay, bx, by));
    }
    pts = next;
  }
  return pts;
}

/** A polyline widened to a closed outline `half` either side (mitred, the mitre capped at 2×). */
function bufferLine(pts: number[], half: number): number[] {
  const n = pts.length / 2, left: number[] = [], right: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let tx = pts[b * 2] - pts[a * 2], tz = pts[b * 2 + 1] - pts[a * 2 + 1];
    const l = Math.hypot(tx, tz);
    if (l < 1e-6) continue;
    tx /= l; tz /= l;
    let k = 1;
    if (i > 0 && i < n - 1) { const ux = pts[i * 2] - pts[a * 2], uz = pts[i * 2 + 1] - pts[a * 2 + 1], ul = Math.hypot(ux, uz) || 1; k = Math.min(2, 1 / Math.max(.5, (ux * tx + uz * tz) / ul)); }
    left.push(pts[i * 2] - tz * half * k, pts[i * 2 + 1] + tx * half * k);
    right.push(pts[i * 2] + tz * half * k, pts[i * 2 + 1] - tx * half * k);
  }
  const out = [...left];
  for (let i = right.length - 2; i >= 0; i -= 2) out.push(right[i], right[i + 1]);
  return out;
}
function openRing(ring: number[]): number[] {
  const n = ring.length;
  return n >= 4 && ring[0] === ring[n - 2] && ring[1] === ring[n - 1] ? ring.slice(0, n - 2) : ring;
}
export function ringArea(ring: readonly number[]): number {
  let area = 0;
  for (let i = 0, n = ring.length / 2; i < n; i++) { const j = (i + 1) % n; area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
  return area / 2;
}
function simplify(pts: number[], tolerance: number, closed: boolean): number[] {
  const n = pts.length / 2;
  if (n <= (closed ? 4 : 2)) return pts;
  const keep = new Uint8Array(n); keep[0] = 1; keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let best = -1, bestD = tolerance;
    const ax = pts[a * 2], az = pts[a * 2 + 1], dx = pts[b * 2] - ax, dz = pts[b * 2 + 1] - az, len = Math.hypot(dx, dz);
    for (let i = a + 1; i < b; i++) {
      const px = pts[i * 2] - ax, pz = pts[i * 2 + 1] - az;
      const d = len > 1e-9 ? Math.abs(px * dz - pz * dx) / len : Math.hypot(px, pz);
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(Math.round(pts[i * 2] * 10) / 10, Math.round(pts[i * 2 + 1] * 10) / 10);
  return out;
}
/** A polyline without repeated consecutive points (rounding can make a short piece's ends meet). */
function dedupe(pts: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < pts.length; i += 2) if (!out.length || out.at(-2) !== pts[i] || out.at(-1) !== pts[i + 1]) out.push(pts[i], pts[i + 1]);
  return out;
}
function pointInRing(x: number, z: number, ring: readonly number[]): boolean {
  let inside = false;
  for (let i = 0, n = ring.length / 2, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2], zi = ring[i * 2 + 1], xj = ring[j * 2], zj = ring[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
export function pointInArea(x: number, z: number, rings: readonly number[][]): boolean {
  if (!rings.length || !pointInRing(x, z, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) if (pointInRing(x, z, rings[i])) return false;
  return true;
}
function bounds(rings: readonly number[][]): Box {
  const b = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (const r of rings) for (let i = 0; i < r.length; i += 2) { b.minX = Math.min(b.minX, r[i]); b.maxX = Math.max(b.maxX, r[i]); b.minZ = Math.min(b.minZ, r[i + 1]); b.maxZ = Math.max(b.maxZ, r[i + 1]); }
  return b;
}
function hash32(value: number): number { let h = Math.imul(value | 0, 0x9e3779b1) ^ Math.floor(value / 4294967296); h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; return h >>> 0; }
const str = (v: TileValue | undefined) => typeof v === "string" ? v : "";
const num = (v: TileValue | undefined) => typeof v === "number" && Number.isFinite(v) ? v : undefined;

// ─── classification ──────────────────────────────────────────────────

function roadKind(cls: string, sub: string): RoadKind | null {
  switch (cls) {
    case "motorway": return RoadKind.Motorway;
    case "trunk": return RoadKind.Trunk;
    case "primary": return RoadKind.Primary;
    case "secondary": return RoadKind.Secondary;
    case "tertiary": return RoadKind.Tertiary;
    case "minor": case "raceway": return RoadKind.Minor;
    case "service": case "busway": case "bus_guideway": return RoadKind.Service;
    case "track": return RoadKind.Track;
    case "path":
      if (sub === "cycleway") return RoadKind.Cycleway;
      if (sub === "footway" || sub === "sidewalk" || sub === "crossing" || sub === "corridor") return RoadKind.Footway;
      if (sub === "pedestrian") return RoadKind.Pedestrian;
      if (sub === "steps") return RoadKind.Steps;
      if (sub === "platform") return null;
      return RoadKind.Path;
    default: return null;
  }
}
function landcoverKind(cls: string, sub: string): AreaKind | null {
  if (cls === "wood") return AreaKind.Forest;
  if (cls === "farmland") return sub === "orchard" ? AreaKind.Orchard : sub === "vineyard" ? AreaKind.Vineyard : AreaKind.Farmland;
  if (cls === "grass") {
    if (sub === "scrub" || sub === "heath") return AreaKind.Scrub;
    if (["park", "garden", "golf_course", "village_green", "recreation_ground", "flowerbed", "allotments"].includes(sub)) return AreaKind.Park;
    return AreaKind.Grass;
  }
  if (cls === "wetland") return AreaKind.Wetland;
  if (cls === "sand") return AreaKind.Sand;
  if (cls === "rock" || cls === "ice") return AreaKind.Rock;
  return null;
}
function landuseKind(cls: string): AreaKind | null {
  switch (cls) {
    case "residential": return AreaKind.Residential;
    case "commercial": case "retail": return AreaKind.Commercial;
    case "industrial": case "garages": case "quarry": case "dam": return AreaKind.Industrial;
    case "railway": return AreaKind.Railway;
    case "cemetery": return AreaKind.Cemetery;
    case "pitch": case "stadium": case "playground": case "track": return AreaKind.Sports;
    case "school": case "university": case "college": case "kindergarten": case "hospital": case "library": case "education": return AreaKind.Residential;
    default: return null;
  }
}

interface FeaturePiece<T> { id: number; kind: T; parts: number[][]; props: Record<string, TileValue> }
export interface CollectedFeatures {
  graph: RoadGraph;
  rails: WorldLine[];
  waterways: WorldLine[];
  water: FeaturePiece<AreaKind>[];
  areas: FeaturePiece<AreaKind>[];
  buildings: { ring: number[]; holes: number[][]; props: Record<string, TileValue>; id: number; clipped: boolean }[];
  /** Pier decks (man_made=pier): outlines, and piers mapped as lines (centre lines). */
  piers?: number[][];
  pierLines?: number[][];
  /** Places of worship (poi class `place_of_worship`): position, religion (the poi subclass), names. */
  worship?: WorshipSite[];
}
export interface WorshipSite { x: number; z: number; religion: string; names: string[] }

/** Decode, project and clip every tile into route-local features and a road graph. */
export function collectFeatures(tiles: readonly DecodedTile[], reference: GeoReference, area: Box): CollectedFeatures {
  const project = projector(reference), graph = new RoadGraph();
  const out: CollectedFeatures = { graph, rails: [], waterways: [], water: [], areas: [], buildings: [], piers: [], pierLines: [], worship: [] };
  const inArea = (b: Box) => b.maxX >= area.minX && b.minX <= area.maxX && b.maxZ >= area.minZ && b.minZ <= area.maxZ;
  for (const tile of tiles) {
    const n = 2 ** tile.z;
    for (const layer of tile.layers) {
      const extent = layer.extent;
      const local = (pts: readonly number[]) => {
        const out: number[] = new Array(pts.length);
        for (let i = 0; i < pts.length; i += 2) {
          const tx = (tile.x + pts[i] / extent) / n, ty = (tile.y + pts[i + 1] / extent) / n;
          const p = project(tx * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * ty))) * 180 / Math.PI);
          out[i] = p.x; out[i + 1] = p.z;
        }
        return out;
      };
      // Polygons: rings clipped exactly to the tile edge so pieces abut without overlap.
      const polygons = (feature: TileFeature) => {
        const groups: number[][][] = [];
        let open = false;
        for (const raw of feature.parts) {
          const ring = openRing(raw);
          if (ring.length < 6) continue;
          const exterior = ringArea(ring) > 0; // MVT: exterior rings are clockwise in tile space (positive area, y down).
          if (!exterior && !open) continue;
          const clipped = clipRing(ring, 0, 0, extent, extent);
          if (clipped.length < 6) { if (exterior) open = false; continue; }
          const projected = local(clipped);
          if (exterior) { groups.push([projected]); open = true; } else groups.at(-1)!.push(projected);
        }
        return groups;
      };
      for (const feature of layer.features) {
        const p = feature.properties, cls = str(p.class), sub = str(p.subclass), id = feature.id ?? 0;
        if (layer.name === "poi") {
          // Places of worship: a point on the mapped footprint (or the mapped node); copies in the
          // neighbouring tiles' buffers lie outside the extent and are skipped.
          if (cls !== "place_of_worship" || feature.type !== 1) continue;
          for (const part of feature.parts) for (let i = 0; i + 1 < part.length; i += 2) {
            if (part[i] < 0 || part[i + 1] < 0 || part[i] >= extent || part[i + 1] >= extent) continue;
            const [x, z] = local([part[i], part[i + 1]]);
            if (x < area.minX || x > area.maxX || z < area.minZ || z > area.maxZ) continue;
            out.worship!.push({ x, z, religion: sub, names: Object.entries(p).filter(([k, v]) => k.startsWith("name") && typeof v === "string").map(([, v]) => v as string) });
          }
        } else if (layer.name === "transportation") {
          // Piers and landing stages: deck outlines (a mapped line is a deck PIER_LINE_WIDTH wide).
          if (cls === "pier") {
            if (feature.type === 3) { for (const rings of polygons(feature)) if (inArea(bounds(rings))) out.piers!.push(rings[0]); }
            else if (feature.type === 2) for (const part of feature.parts) for (const piece of clipPolyline(part, 0, extent)) { const line = local(piece); if (line.length >= 4 && inArea(bounds([line]))) out.pierLines!.push(line); }
            continue;
          }
          if (feature.type !== 2 || cls.endsWith("_construction")) continue;
          const brunnel = str(p.brunnel);
          if (cls === "rail" || cls === "transit") {
            if (brunnel === "tunnel" || !["rail", "narrow_gauge", "light_rail", "preserved"].includes(sub)) continue;
            for (const part of feature.parts) for (const piece of clipPolyline(part, 0, extent)) out.rails.push({ kind: 0, width: sub === "rail" ? 1.435 : 1, ...(brunnel === "bridge" ? { bridge: 1 as const } : {}), pts: local(piece) });
            continue;
          }
          const kind = roadKind(cls, sub);
          if (kind === null) continue;
          const attributes: RoadAttributes = { kind, width: num(p.ramp) === 1 ? 5 : roadWidth(kind), bridge: brunnel === "bridge", tunnel: brunnel === "tunnel", unpaved: str(p.surface) === "unpaved" || kind === RoadKind.Track, layer: num(p.layer) ?? 0 };
          for (const part of feature.parts) for (const piece of clipPolyline(part, 0, extent)) graph.addPolyline(local(piece), attributes);
        } else if (layer.name === "waterway") {
          if (feature.type !== 2 || str(p.brunnel) === "tunnel") continue;
          const width = cls === "river" ? 9 : cls === "canal" ? 6 : cls === "stream" ? 2.6 : 1.6;
          const intermittent = num(p.intermittent) === 1;
          for (const part of feature.parts) for (const piece of clipPolyline(part, 0, extent)) out.waterways.push({ kind: intermittent ? 1 : 0, width: intermittent ? width * .7 : width, ...(str(p.brunnel) === "bridge" ? { bridge: 1 as const } : {}), pts: local(piece) });
        } else if (layer.name === "water") {
          if (feature.type !== 3 || cls === "swimming_pool" || num(p.intermittent) === 1) continue;
          for (const rings of polygons(feature)) if (inArea(bounds(rings))) out.water.push({ id: id || hash32(rings[0][0] * 7 + rings[0][1]), kind: AreaKind.Water, parts: rings, props: p });
        } else if (layer.name === "landcover" || layer.name === "landuse") {
          if (feature.type !== 3) continue;
          const kind = layer.name === "landcover" ? landcoverKind(cls, sub) : landuseKind(cls);
          if (kind === null) continue;
          for (const rings of polygons(feature)) if (inArea(bounds(rings))) out.areas.push({ id, kind, parts: rings, props: p });
        } else if (layer.name === "building") {
          if (feature.type !== 3 || num(p.hide_3d) === 1) continue;
          let current: { ring: number[]; holes: number[][]; own: boolean; clipped: boolean } | null = null;
          const flush = () => { if (current?.own) out.buildings.push({ ring: current.ring, holes: current.holes, props: p, id, clipped: current.clipped }); current = null; };
          for (const raw of feature.parts) {
            const ring = openRing(raw);
            if (ring.length < 6) continue;
            if (ringArea(ring) > 0) {
              flush();
              // Owned by the tile containing the footprint centre; buffered copies elsewhere are skipped.
              let cx = 0, cy = 0, minT = Infinity, maxT = -Infinity;
              for (let i = 0; i < ring.length; i += 2) { cx += ring[i]; cy += ring[i + 1]; minT = Math.min(minT, ring[i], ring[i + 1]); maxT = Math.max(maxT, ring[i], ring[i + 1]); }
              cx /= ring.length / 2; cy /= ring.length / 2;
              current = { ring: local(ring), holes: [], own: cx >= 0 && cx < extent && cy >= 0 && cy < extent, clipped: minT <= -extent * .0145 || maxT >= extent * 1.0145 };
            } else if (current) (current as { holes: number[][] }).holes.push(local(ring));
          }
          flush();
        }
      }
    }
  }
  graph.repair();
  return out;
}

// ─── assembly around the final route ────────────────────────────────

/** Pier decks within the building corridor of the route, at centimetre precision: mapped outlines,
 *  and lines widened to PIER_LINE_WIDTH, except a line tracing an outline (a closed way comes as both). */
export function routePiers(features: CollectedFeatures, route: readonly { x: number; z: number }[]): number[][] {
  const index = new PolylineIndex(route.map(p => ({ x: p.x, y: 0, z: p.z }))), nearest = makeNearestRoadPoint(), outlines = features.piers ?? [];
  const onOutline = (x: number, z: number) => outlines.some(ring => { for (let i = 0, n = ring.length / 2; i < n; i++) { const j = (i + 1) % n, ax = ring[i * 2], az = ring[i * 2 + 1], dx = ring[j * 2] - ax, dz = ring[j * 2 + 1] - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))); if (Math.hypot(ax + dx * t - x, az + dz * t - z) < 1.5) return true; } return false; });
  const lines = (features.pierLines ?? []).filter(line => { for (let i = 0; i < line.length; i += 2) if (!onOutline(line[i], line[i + 1])) return true; return false; }).map(line => bufferLine(line, PIER_LINE_WIDTH / 2)).filter(deck => deck.length >= 6);
  return [...outlines, ...lines].filter(ring => { const b = bounds([ring]); return Math.sqrt(index.nearest((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2, nearest, BUILDING_CORRIDOR + 60).distanceSq) <= BUILDING_CORRIDOR; }).map(ring => ring.map(v => Math.round(v * 100) / 100));
}

export interface AssembleOptions {
  route: readonly { x: number; z: number }[];
  area: Box;
  /** Ground height relative to the route datum, or undefined outside the elevation area. */
  height?: (x: number, z: number) => number | undefined;
  /** Mean sea level relative to the route datum: the sea's surface. Under it the elevation data has
   *  the seabed in places (the English Channel at -35 m, the Gulf of Finland at -80). */
  seaLevel?: number;
  /** The ride's walk on `features.graph` (matched points with their segments) and the ways made
   *  for its unmapped stretches: ridden ways are split where the ride joins and leaves them and
   *  flagged `ride`; the made ways join the world as `ride` + `synthetic` roads. */
  walk?: { points: readonly PathPoint[]; closed: boolean; synthetic: readonly SyntheticWay[] };
}

/** The open sea's areas of the worlds assembled here, at sea level (a stored world keeps no water
 *  class). */
export const seaWater = new WeakSet<WorldArea>();

/** Ridden road pieces keep the mapped geometry node by node (only collinear points go). */
const RIDE_SIMPLIFY = .02;

export function assembleWorld(features: CollectedFeatures, options: AssembleOptions): RouteWorld {
  const { graph } = features, area = options.area;
  const route = new PolylineIndex(options.route.map(p => ({ x: p.x, y: 0, z: p.z })));
  const nearest = makeNearestRoadPoint();
  const routeDistance = (x: number, z: number, max = Infinity) => Math.sqrt(route.nearest(x, z, nearest, max).distanceSq);
  const clipArea = (ring: number[]) => clipRing(ring, area.minX, area.minZ, area.maxX, area.maxZ);

  // Roads: every way in the corridor, as chains through degree-2 nodes. The ride's own ways stay
  // (one network): they are split where the ride joins and leaves them, and flagged.
  const roads: WorldRoad[] = [];
  const tunnels: WorldLine[] = [];
  const visited = new Uint8Array(graph.segmentCount);
  const { ridden, cuts } = options.walk ? riddenIntervals(graph, options.walk.points, options.walk.closed) : { ridden: new Map<number, [number, number][]>(), cuts: new Map<number, number[]>() };
  const emit = (attr: RoadAttributes, pts: number[], ride: boolean) => {
    if (pts.length < 4 || attr.kind === RoadKind.Steps) return;
    const line = dedupe(simplify(pts, ride ? RIDE_SIMPLIFY : .25, false));
    if (line.length < 4) return;
    if(attr.tunnel){tunnels.push({kind:attr.kind,width:attr.width,tunnel:1,pts:line});return;}
    roads.push({ kind: attr.kind, width: attr.width, ...(attr.bridge ? { bridge: 1 as const } : {}), ...(attr.unpaved ? { unpaved: 1 as const } : {}), ...(attr.layer ? { layer: attr.layer } : {}), ...(ride ? { ride: 1 as const } : {}), pts: line });
  };
  for (let start = 0; start < graph.segmentCount; start++) {
    if (visited[start]) continue;
    const attr = graph.sattr[start];
    // Walk backwards to the chain start, then forwards.
    const chain: number[] = [start]; visited[start] = 1;
    const extend = (segment: number, fromNode: number, forward: boolean) => {
      let node = fromNode, seg = segment;
      for (;;) {
        if (graph.adjacency[node].length !== 2) return node;
        const next = graph.adjacency[node].find(s => s !== seg)!;
        if (visited[next] || graph.sattr[next] !== attr) return node;
        visited[next] = 1; if (forward) chain.push(next); else chain.unshift(next);
        node = graph.sa[next] === node ? graph.sb[next] : graph.sa[next]; seg = next;
      }
    };
    const headNode = extend(start, graph.sa[start], false);
    extend(start, graph.sb[start], true);
    // Chain node order.
    const nodes = [headNode];
    for (const s of chain) nodes.push(graph.sa[s] === nodes.at(-1) ? graph.sb[s] : graph.sa[s]);
    const a = graph.attrs[attr];
    // Pieces: cut where the ride starts or stops following the chain (exact points), where it
    // joins or leaves the graph, and where the chain leaves the road corridor (6 m steps).
    const pieces: { ride: boolean; pts: number[] }[] = [];
    let run: number[] = [], runRide = false, chainLength = 0;
    const flush = () => { if (run.length >= 4) pieces.push({ ride: runRide, pts: run }); run = []; };
    for (let i = 1; i < nodes.length; i++) {
      const s = chain[i - 1], forward = graph.sa[s] === nodes[i - 1];
      const ax = graph.nx[nodes[i - 1]], az = graph.nz[nodes[i - 1]], bx = graph.nx[nodes[i]], bz = graph.nz[nodes[i]];
      const len = Math.hypot(bx - ax, bz - az), steps = Math.max(1, Math.ceil(len / 6)), own = ridden.get(s) ?? [];
      chainLength += len;
      // Break parameters along the chain's direction; `hard` ones always end a piece.
      const breaks: { c: number; hard: boolean }[] = [{ c: 0, hard: false }, { c: 1, hard: false }];
      for (let k = 1; k < steps; k++) breaks.push({ c: k / steps, hard: false });
      for (const [t0, t1] of own) for (const t of [t0, t1]) breaks.push({ c: forward ? t : 1 - t, hard: true });
      for (const t of cuts.get(s) ?? []) breaks.push({ c: forward ? t : 1 - t, hard: true });
      breaks.sort((p, q) => p.c - q.c);
      const marks: { c: number; hard: boolean }[] = [];
      for (const m of breaks) { const last = marks.at(-1); if (last && m.c - last.c < 1e-9) last.hard ||= m.hard; else marks.push({ ...m }); }
      const at = (c: number) => [ax + (bx - ax) * c, az + (bz - az) * c];
      for (let k = 1; k < marks.length; k++) {
        const c0 = marks[k - 1].c, c1 = marks[k].c;
        const mid = (c0 + c1) / 2, tm = forward ? mid : 1 - mid, ride = own.some(([t0, t1]) => tm > t0 && tm < t1);
        const [x0, z0] = at(c0), [x1, z1] = at(c1);
        const keep = ride || routeDistance((x0 + x1) / 2, (z0 + z1) / 2, ROAD_CORRIDOR + 1) <= ROAD_CORRIDOR;
        if (!keep) { flush(); continue; }
        if (run.length && (ride !== runRide || marks[k - 1].hard)) flush();
        if (!run.length) { run.push(x0, z0); runRide = ride; }
        run.push(x1, z1);
      }
    }
    flush();
    if (chainLength < 1.5) continue;
    for (const piece of pieces) emit(a, piece.pts, piece.ride);
  }
  // Ways made for the ride's unmapped stretches.
  for (const way of options.walk?.synthetic ?? []) {
    const line = dedupe(simplify(way.pts, RIDE_SIMPLIFY, false));
    if (line.length >= 4) roads.push({ kind: way.kind, width: way.width, ride: 1, synthetic: 1, pts: line });
  }

  // Water surfaces: one level per mapped water body.
  const waterGroups = new Map<number, WorldArea>();
  const water: WorldArea[] = [];
  for (const piece of features.water) {
    const rings = piece.parts.map(clipArea).filter(r => r.length >= 6).map(r => simplify(r, .5, true)).filter(r => r.length >= 6);
    if (!rings.length || Math.abs(ringArea(rings[0])) < 40) continue;
    const areaItem: WorldArea = { kind: AreaKind.Water, seed: hash32(piece.id), rings };
    water.push(areaItem);
    if (piece.props?.class === "ocean") seaWater.add(areaItem);
    const group = waterGroups.get(piece.id);
    if (group) (group as WorldArea & { members?: WorldArea[] }).members!.push(areaItem);
    else waterGroups.set(piece.id, Object.assign(areaItem, { members: [areaItem] }));
  }
  // An inland sea is mapped as a lake too (the Caspian, 27 m below sea level, is both).
  const lakes = water.filter(w => !seaWater.has(w)).map(w => ({ w, b: bounds(w.rings) }));
  for (const group of waterGroups.values()) {
    const members = (group as WorldArea & { members: WorldArea[] }).members, sea = options.seaLevel !== undefined && seaWater.has(group);
    const samples: number[] = [];
    let inside = 0, inLake = 0;
    for (const member of members) {
      const b = bounds(member.rings), spacing = Math.max(12, Math.sqrt((b.maxX - b.minX) * (b.maxZ - b.minZ) / 160));
      const near = sea ? lakes.filter(l => l.b.maxX >= b.minX && l.b.minX <= b.maxX && l.b.maxZ >= b.minZ && l.b.minZ <= b.maxZ) : [];
      for (let z = b.minZ + spacing / 2; z < b.maxZ; z += spacing) for (let x = b.minX + spacing / 2; x < b.maxX; x += spacing) {
        if (!pointInArea(x, z, member.rings)) continue;
        const h = options.height?.(x, z); if (h !== undefined && Number.isFinite(h)) samples.push(h);
        if (sea) { inside++; if (near.some(({ w, b }) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInArea(x, z, w.rings))) inLake++; }
      }
      if (!samples.length) for (const ring of member.rings) for (let i = 0; i < ring.length; i += 2) { const h = options.height?.(ring[i], ring[i + 1]); if (h !== undefined) samples.push(h); }
    }
    // A sliver of sea (a few metres past a tile's edge) holds no grid point: points just inside its
    // edges ask instead (not its corners: an inland sea's lake ends on the same lines).
    if (sea && !inside) for (const member of members) {
      const b = bounds(member.rings), near = lakes.filter(l => l.b.maxX >= b.minX && l.b.minX <= b.maxX && l.b.maxZ >= b.minZ && l.b.minZ <= b.maxZ), ring = member.rings[0];
      // At most 256 edges asked (each asks the whole outline; a detailed coast's sliver took 0.8 s).
      for (let i = 0, step = 2 * Math.max(1, Math.ceil(ring.length / 512)); i < ring.length; i += step) {
        const j = (i + 2) % ring.length, dx = ring[j] - ring[i], dz = ring[j + 1] - ring[i + 1], length = Math.hypot(dx, dz);
        if (!(length > 0)) continue;
        const mx = (ring[i] + ring[j]) / 2, mz = (ring[i + 1] + ring[j + 1]) / 2, nx = -dz / length * .25, nz = dx / length * .25;
        const [x, z] = pointInArea(mx + nx, mz + nz, member.rings) ? [mx + nx, mz + nz] : pointInArea(mx - nx, mz - nz, member.rings) ? [mx - nx, mz - nz] : [NaN, NaN];
        if (!Number.isFinite(x)) continue;
        inside++;
        if (near.some(({ w, b }) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInArea(x, z, w.rings))) inLake++;
      }
    }
    samples.sort((a, b) => a - b);
    // The open sea is never below sea level: under it the elevation data has the seabed in places
    // (the Channel at -35 m). It can read above it, and then it stays: north of 60 N the data's sea is
    // 17 m up, its quays with it. Any other water: its own surface.
    const openSea = sea && inLake * 2 < inside, own = samples.length ? samples[Math.floor(samples.length * .3)] - .3 : 0;
    const level = openSea ? Math.max(options.seaLevel! - .3, own) : own;
    for (const member of members) { member.level = Math.round(level * 100) / 100; if (!openSea) seaWater.delete(member); }
  }
  for (const w of water) delete (w as WorldArea & { members?: unknown }).members;
  const waterIndex = water.map(w => ({ w, b: bounds(w.rings) }));
  const inWater = (x: number, z: number) => waterIndex.some(({ w, b }) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInArea(x, z, w.rings));

  // Streams outside mapped water bodies.
  const waterways: WorldLine[] = [];
  for (const line of features.waterways) {
    let run: number[] = [];
    const flush = () => { if (run.length >= 4) waterways.push({ ...line, pts: simplify(run, .3, false) }); run = []; };
    for (let i = 0; i + 3 < line.pts.length; i += 2) {
      const mx = (line.pts[i] + line.pts[i + 2]) / 2, mz = (line.pts[i + 1] + line.pts[i + 3]) / 2;
      const keep = mx >= area.minX && mx <= area.maxX && mz >= area.minZ && mz <= area.maxZ && !inWater(mx, mz) && routeDistance(mx, mz, WORLD_CORRIDOR) < WORLD_CORRIDOR;
      if (!keep) { flush(); continue; }
      if (!run.length) run.push(line.pts[i], line.pts[i + 1]);
      run.push(line.pts[i + 2], line.pts[i + 3]);
    }
    flush();
  }
  const rails = features.rails.filter(r => { const b = bounds([r.pts]); const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2; return routeDistance(cx, cz) < ROAD_CORRIDOR + Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) / 2; }).map(r => ({ ...r, pts: simplify(r.pts, .25, false) }));

  // Ground cover.
  const areas: WorldArea[] = [];
  for (const piece of features.areas) {
    const rings = piece.parts.map(clipArea).filter(r => r.length >= 6).map(r => simplify(r, .8, true)).filter(r => r.length >= 6);
    if (!rings.length || Math.abs(ringArea(rings[0])) < 120) continue;
    areas.push({ kind: piece.kind, seed: hash32(piece.id ^ Math.round(rings[0][0] * 3)), rings });
  }

  // Buildings near the ride, never on the ridden tarmac.
  const buildings: WorldBuilding[] = [];
  for (const b of features.buildings) {
    const box = bounds([b.ring]), cx = (box.minX + box.maxX) / 2, cz = (box.minZ + box.maxZ) / 2;
    if (cx < area.minX || cx > area.maxX || cz < area.minZ || cz > area.maxZ) continue;
    if (routeDistance(cx, cz, BUILDING_CORRIDOR + 60) > BUILDING_CORRIDOR) continue;
    const ring = simplify(b.ring, .2, true);
    if (ring.length < 6) continue;
    let blocked = false;
    for (let i = 0; i < ring.length && !blocked; i += 2) {
      const j = (i + 2) % ring.length;
      for (let k = 0; k <= 4 && !blocked; k++) {
        const x = ring[i] + (ring[j] - ring[i]) * k / 4, z = ring[i + 1] + (ring[j + 1] - ring[i + 1]) * k / 4;
        if (routeDistance(x, z, ROAD_HALF + 1) < ROAD_HALF + .6) blocked = true;
      }
    }
    if (blocked || pointInArea(route.points[0].x, route.points[0].z, [ring])) continue;
    const footprint = Math.abs(ringArea(ring));
    if (footprint < 8) continue;
    const renderHeight = Math.max(2.6, Math.min(300, num(b.props.render_height) ?? 6));
    const kind = footprint < 30 && renderHeight < 4.5 ? BuildingKind.Shed : renderHeight <= 9 && footprint < 450 ? BuildingKind.House : footprint > 1600 && renderHeight <= 14 ? BuildingKind.Industrial : BuildingKind.Block;
    const roof = !b.clipped && !b.holes.length && (kind === BuildingKind.House || kind === BuildingKind.Shed) ? pitchedRoof(ring) : RoofShape.Flat;
    const colour = str(b.props.colour);
    buildings.push({
      ring, ...(b.holes.length ? { holes: b.holes.map(h => simplify(h, .2, true)).filter(h => h.length >= 6) } : {}),
      height: Math.round((kind === BuildingKind.House ? Math.max(3, Math.min(renderHeight, 7.5)) : renderHeight) * 10) / 10,
      roof, kind, seed: hash32(b.id ^ Math.round(cx * 7) ^ Math.round(cz * 13)),
      ...(/^#[0-9a-f]{6}$/i.test(colour) ? { color: parseInt(colour.slice(1), 16) } : {}),
    });
  }
  // Dense cities: keep the buildings nearest the ride so data and memory stay bounded.
  const piers = routePiers(features, options.route);
  const kept = buildings.length > MAX_BUILDINGS ? buildings.map(b => { const box = bounds([b.ring]); return { b, d: routeDistance((box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2) }; }).sort((a, c) => a.d - c.d).slice(0, MAX_BUILDINGS).map(e => e.b) : buildings;
  tagWorship(kept, features.worship ?? []);
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { ...area }, roads, tunnels, rails, waterways, water, areas, buildings: kept, ...(piers.length ? { piers } : {}) };
}

// ─── places of worship ───────────────────────────────────────────────

/** A place of worship this far outside every footprint (m) is not matched to one. */
const WORSHIP_REACH = 6;
/** Footprints matched to a place of worship: at least a small chapel, at most a church (m²);
 *  bigger ones are monastery ranges or precincts, not the church itself. */
const WORSHIP_MIN_AREA = 40, WORSHIP_MAX_AREA = 6000;
/** Name markers of a Christian rite (lower case, without diacritics) in the languages the maps
 *  use. Only words that name a rite: a generic "crkva", "église" or "church" or a saint's name
 *  says nothing (Saint John the Baptist is no Baptist). Within one name, Protestant and Catholic
 *  markers are checked first: a Croatian "župa", "križ" or "Jurja" or a Hungarian "református"
 *  names a western church in an Orthodox town. */
const RITE_MARKERS: [Worship, string[]][] = [
  [Worship.Protestant, ["evangel", "ewangel", "еванђел", "евангел", "reformat", "реформат", "reformed", "reformiert", "luther", "лутер", "лютер", "methodist", "metodist", "методист", "baptist church", "baptisti", "баптисти", "adventist", "адвентист", "pentecost", "pentekost", "пентекост", "protestant", "протестант", "presbyter", "anglican", "calvin"]],
  [Worship.Catholic, ["katol", "catholic", "католи", "rimokat", "римокат", "zupa", "жупа", "kriz", "криж", "jurj", "јурј", "marijin", "маријин", "svetog roka", "светог рока", "basilica", "bazilika", "chram"]],
  [Worship.Orthodox, ["pravoslav", "православ", "orthodox", "ortodox", "ορθοδοξ", "hram", "храм", "saborn", "саборн", "manastir", "манастир", "bogorodic", "богородиц", "theotokos", "velikomucenik", "великомученик", "pokrov", "покров", "uspenj", "успењ", "успени", "vaznesenj", "вазнесењ", "sobor", "собор", "μοναστηρι"]],
];
const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** The rite of a mapped place of worship from its religion and names (undecided: Christian). */
export function worshipRite(religion: string, names: readonly string[]): Worship {
  if (religion === "muslim") return Worship.Muslim;
  if (religion === "jewish") return Worship.Jewish;
  if (religion && religion !== "christian") return Worship.Other;
  // Every name and translation votes for the first rite it names; the most votes win, so one
  // stray translation (a Czech "chrám" for an Orthodox cathedral) does not decide.
  const votes = new Map<Worship, number>();
  for (const name of names) {
    const text = plain(name), hit = RITE_MARKERS.find(([, markers]) => markers.some(m => text.includes(m)));
    if (hit) votes.set(hit[0], (votes.get(hit[0]) ?? 0) + 1);
  }
  let best = Worship.Christian, most = 0;
  for (const [rite] of RITE_MARKERS) if ((votes.get(rite) ?? 0) > most) { best = rite; most = votes.get(rite)!; }
  return best;
}
/**
 * Marks the footprints of mapped places of worship: the smallest footprint holding the site
 * (not in a courtyard), else the nearest within WORSHIP_REACH. A footprint with two sites (a
 * church and its parish) keeps the more specific rite. Churches whose rite the name leaves open
 * take the rite most of the world's churches share (two thirds or more), as a region's do.
 */
export function tagWorship(buildings: WorldBuilding[], sites: readonly WorshipSite[]): number {
  const index = buildings.map(b => ({ b, box: bounds([b.ring]), area: Math.abs(ringArea(b.ring)) }));
  const tagged = new Map<WorldBuilding, Worship>();
  for (const site of sites) {
    let best: { b: WorldBuilding; key: number } | null = null;
    for (const { b, box, area } of index) {
      if (area < WORSHIP_MIN_AREA || area > WORSHIP_MAX_AREA) continue;
      if (site.x < box.minX - WORSHIP_REACH || site.x > box.maxX + WORSHIP_REACH || site.z < box.minZ - WORSHIP_REACH || site.z > box.maxZ + WORSHIP_REACH) continue;
      // Inside: ranked by area; outside: after every containing footprint, by edge distance.
      let key: number;
      if (pointInArea(site.x, site.z, [b.ring, ...(b.holes ?? [])])) key = area;
      else {
        let d = Infinity;
        for (let i = 0, n = b.ring.length / 2; i < n; i++) { const j = (i + 1) % n, ax = b.ring[i * 2], az = b.ring[i * 2 + 1], dx = b.ring[j * 2] - ax, dz = b.ring[j * 2 + 1] - az, t = Math.max(0, Math.min(1, ((site.x - ax) * dx + (site.z - az) * dz) / (dx * dx + dz * dz || 1))); d = Math.min(d, Math.hypot(ax + dx * t - site.x, az + dz * t - site.z)); }
        if (d > WORSHIP_REACH) continue;
        key = 1e9 + d;
      }
      if (!best || key < best.key) best = { b, key };
    }
    if (!best) continue;
    const rite = worshipRite(site.religion, site.names), old = tagged.get(best.b);
    if (old === undefined || old === Worship.Christian) tagged.set(best.b, rite);
  }
  const count = (rite: Worship) => { let n = 0; for (const r of tagged.values()) if (r === rite) n++; return n; };
  const orthodox = count(Worship.Orthodox), catholic = count(Worship.Catholic), protestant = count(Worship.Protestant), western = catholic + protestant;
  const prior = orthodox + western < 3 ? Worship.Christian : orthodox >= 2 * western ? Worship.Orthodox
    : western >= 2 * orthodox ? catholic >= protestant ? Worship.Catholic : Worship.Protestant : Worship.Christian;
  for (const [b, rite] of tagged) b.worship = rite === Worship.Christian ? prior : rite;
  return tagged.size;
}

/** Near-rectangular small footprints get pitched roofs; everything else stays flat. */
function pitchedRoof(ring: readonly number[]): RoofShape {
  const rect = orientedBox(ring);
  if (!rect) return RoofShape.Flat;
  const area = Math.abs(ringArea(ring)), fill = area / (rect.length * rect.width);
  if (fill < .86 || rect.width < 3 || rect.length / rect.width > 4.5 || area > 420) return RoofShape.Flat;
  return rect.length / rect.width > 1.3 ? RoofShape.Gable : RoofShape.Hip;
}
export function orientedBox(ring: readonly number[]) {
  const n = ring.length / 2;
  let best: { area: number; angle: number; length: number; width: number; cx: number; cz: number } | null = null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = ring[j * 2] - ring[i * 2], dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    if (Math.hypot(dx, dz) < .5) continue;
    const angle = Math.atan2(dz, dx), c = Math.cos(angle), s = Math.sin(angle);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let k = 0; k < n; k++) {
      const u = ring[k * 2] * c + ring[k * 2 + 1] * s, v = -ring[k * 2] * s + ring[k * 2 + 1] * c;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) {
      const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2, du = maxU - minU, dv = maxV - minV;
      const along = du >= dv;
      best = { area, angle: along ? angle : angle + Math.PI / 2, length: Math.max(du, dv), width: Math.min(du, dv), cx: cu * c - cv * s, cz: cu * s + cv * c };
    }
  }
  return best;
}
