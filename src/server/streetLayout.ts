// Street cross-sections from OpenStreetMap tags, for the route's corridor: lanes, carriageway
// width, sidewalks, cycle lanes and tracks per side, parking, and the mapped pedestrian crossings.
// The vector tiles carry a street's class and nothing of its layout. Tag rules follow osm2lanes
// (github.com/a-b-street/osm2lanes); widths follow its defaults and the NACTO street design guide.
// Sidewalks mapped as their own ways (common in Novi Sad: 28 km of footway=sidewalk within 400 m
// of the test ride) are found beside each street and become that street's sidewalk band, at their
// real offset, with the verge between left as ground.
//
// One bounded Overpass query per route corridor, cached on disk; any failure keeps the class rules.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { worldToGeo, inLongitudeRange, type GeoReference } from "@shared/geography";
import { publicShare } from "./routePlanner";
import { PolylineIndex, makeNearestRoadPoint } from "@shared/PolylineIndex";
import type { MapData } from "@shared/mapFormat";
import { RoadKind, ROUTE_WORLD_VERSION, validateRouteWorld, type RouteWorld, type RouteWorldManifest, type StreetSection, type WorldRoad } from "@shared/routeWorld";
import { projector } from "./routeWorldBuilder";
import { worldStore, type WorldStore } from "./worldStore";
import { withRoadFields } from "./rideNetwork";
import { fitCarriageways } from "./carriageway";
import { SharedWork } from "./sharedWork";

/** Version of the rules below; worlds built with an older one are rebuilt from the cached data
 *  (2: class sidewalk widths of 3–4 m). */
export const LAYOUT_VERSION = 2;
/** Streets within this distance of the route get cross-sections (m). Beyond it the painted detail
 *  is under a pixel from anywhere on the ride; the class rules stay. */
export const LAYOUT_CORRIDOR = 400;
// The public Overpass, or an instance of our own (OVERPASS_URL: no share to keep to, routePlanner.ts).
const OVERPASS_URL = process.env.OVERPASS_URL ?? "https://overpass-api.de/api/interpreter";
const USER_AGENT = "openpack/0.1 (street layout; one query per imported route; +https://openpack.bike)";
const HIGHWAYS = "motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|road|service|footway|path|cycleway";

/** Travel lane width by class (m): osm2lanes' 3.5 m on main roads, narrower on town streets (NACTO 3.0–3.3). */
const LANE: Partial<Record<RoadKind, number>> = {
  [RoadKind.Motorway]: 3.5, [RoadKind.Trunk]: 3.5, [RoadKind.Primary]: 3.5, [RoadKind.Secondary]: 3.5,
  [RoadKind.Tertiary]: 3.25, [RoadKind.Minor]: 3, [RoadKind.Service]: 2.75,
};
/** Narrowest mapped carriageway (m). */
const CARRIAGEWAY_MIN = 3.5;
/** A sidewalk at the kerb is at least as wide as the class gives (as the client's town rule does:
 *  main streets wide, side streets narrow), else osm2lanes' 2.5 m foot lane; painted cycle lane,
 *  cycle track (m; osm2lanes, NACTO). */
const SIDEWALK_CLASS: Partial<Record<RoadKind, number>> = { [RoadKind.Primary]: 4, [RoadKind.Secondary]: 3.6, [RoadKind.Tertiary]: 3.2, [RoadKind.Minor]: 2.8 };
const SIDEWALK_DEFAULT = 2.5, CYCLE_LANE = 1.5, CYCLE_TRACK = 2;
/** Parking on the carriageway by orientation (m, NACTO 2.1–2.7 parallel). */
const PARKING = { parallel: 2.2, diagonal: 4.5, perpendicular: 5 } as const;
/** A separately mapped footway without a width tag (m). */
const FOOTWAY_DEFAULT = 2;
/** Separately mapped sidewalks: how far out from the kerb a footway=sidewalk (or an untagged
 *  footway) still belongs to the street; nearer than VERGE_MIN it reaches the kerb (m). */
const SIDEWALK_REACH = 14, FOOTWAY_REACH = 6, VERGE_MIN = 1.2, WALK_MIN = 1.5;
/** Matching a line to a mapped way: distance and parallelism. */
const MATCH_DISTANCE = 4, PARALLEL = .9;
/** Samples along a line (m); runs shorter than these are the neighbours' (m). */
const SAMPLE = 5, CARRIAGE_RUN = 15, WALK_RUN = 10;

// ─── fetching and caching ────────────────────────────────────────────

export interface OverpassElement { type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string>; geometry?: ({ lat: number; lon: number } | null)[] }
export interface OverpassData { elements: OverpassElement[] }

function simplifyPoints(points: readonly { x: number; z: number }[], tolerance: number): { x: number; z: number }[] {
  const n = points.length;
  if (n <= 2) return [...points];
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!, ax = points[a].x, az = points[a].z, dx = points[b].x - ax, dz = points[b].z - az, len = Math.hypot(dx, dz);
    let best = -1, bestD = tolerance;
    for (let i = a + 1; i < b; i++) {
      const px = points[i].x - ax, pz = points[i].z - az, d = len > 1e-9 ? Math.abs(px * dz - pz * dx) / len : Math.hypot(px, pz);
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

/** One Overpass query for the streets, paths and crossings within `corridor` of the route. */
export function layoutQuery(points: readonly { x: number; z: number }[], reference: GeoReference, corridor = LAYOUT_CORRIDOR): string {
  // The corridor line is the route simplified well inside the corridor; long routes get coarser.
  let tolerance = 25, line = simplifyPoints(points, tolerance);
  while (line.length > 1200) line = simplifyPoints(points, tolerance *= 2);
  const around = `around:${corridor},${line.map(p => { const g = worldToGeo(p.x, p.z, reference); return `${g.latitude.toFixed(5)},${inLongitudeRange(g.longitude).toFixed(5)}`; }).join(",")}`;
  return `[out:json][timeout:60][maxsize:268435456];(way(${around})[highway~"^(${HIGHWAYS})$"];node(${around})[highway=crossing];);out tags geom qt;`;
}

export type LayoutFetcher = (url: string, init: RequestInit) => Promise<Response>;
export interface StreetLayoutServiceOptions { directory?: string; fetch?: LayoutFetcher; timeoutMs?: number; maxBytes?: number }

/** Overpass answers cached on disk by query (gzip JSON), so a route is fetched once and later
 *  preparation or loading works offline. */
export class StreetLayoutService {
  readonly directory: string;
  private readonly request: LayoutFetcher;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly inFlight = new SharedWork<OverpassData>();
  private readonly failed = new Map<string, number>();
  constructor(options: StreetLayoutServiceOptions = {}) {
    this.directory = options.directory ?? join(process.cwd(), "maps", "imported", "osm", "layout");
    this.request = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 60000;
    this.maxBytes = options.maxBytes ?? 256 * 1024 * 1024;
  }
  private path(query: string) { return join(this.directory, `${createHash("sha256").update(query).digest("hex")}.json.gz`); }

  /** The cached answer to a query, or null; never touches the network. */
  async cached(query: string): Promise<OverpassData | null> {
    try { return parseOverpass(gunzipSync(await readFile(this.path(query)), { maxOutputLength: 256 * 1024 * 1024 }).toString("utf8")); } catch { return null; }
  }

  /** Cached, or fetched and cached. Throws when the data cannot be had; a failed query is not
   *  retried for ten minutes (Overpass is a shared service). */
  async load(query: string, signal?: AbortSignal): Promise<OverpassData> {
    const cached = await this.cached(query);
    if (cached) return cached;
    const key = this.path(query);
    return this.inFlight.join(key, async stop => {
      if (Date.now() - (this.failed.get(key) ?? -Infinity) < 600_000) throw new Error("Street layout recently unavailable");
      // Past openpack's share of the public service: best effort, as an unanswered query (the streets
      // keep their class rules; a later load asks again).
      if (this.request === fetch && !publicShare.overpass?.take("all")) throw new Error("Street layout busy: openpack's share of the map service is in use");
      try {
        const response = await this.request(OVERPASS_URL, {
          method: "POST", headers: { "User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" }, body: `data=${encodeURIComponent(query)}`,
          signal: AbortSignal.any([stop, AbortSignal.timeout(this.timeoutMs)]),
        });
        if (!response.ok) throw new Error(`Overpass returned ${response.status}`);
        const text = await response.text();
        if (text.length > 256 * 1024 * 1024) throw new Error("Street layout exceeded the size limit");
        const data = parseOverpass(text);
        await this.store(key, text).catch(() => { /* cache is optional */ });
        return data;
      } catch (error) {
        if (!stop.aborted) this.failed.set(key, Date.now());
        throw error;
      }
    }, signal);
  }

  private async store(path: string, text: string) {
    await mkdir(this.directory, { recursive: true });
    let used = 0;
    for (const name of await readdir(this.directory)) used += (await stat(join(this.directory, name))).size;
    const gz = gzipSync(text, { level: 7 });
    if (used + gz.length > this.maxBytes) return;
    const temp = join(this.directory, `${randomUUID()}.tmp`);
    try { await writeFile(temp, gz); await rename(temp, path); } finally { await rm(temp, { force: true }); }
  }
}

function parseOverpass(text: string): OverpassData {
  const json = JSON.parse(text) as { elements?: unknown; remark?: unknown };
  // Overpass reports timeouts and memory limits as a remark beside partial data: not usable.
  if (!json || !Array.isArray(json.elements) || (typeof json.remark === "string" && /error|timed out|out of memory/i.test(json.remark))) throw new Error("Street layout response is incomplete");
  return json as OverpassData;
}

export const streetLayoutService = new StreetLayoutService();

// ─── tag rules ───────────────────────────────────────────────────────

type Tags = Record<string, string>;
type SideRule = { kind: "yes" | "no" | "separate"; width?: number } | undefined;
type CycleRule = { kind: "lane" | "track" | "separate" | "no"; width: number } | undefined;

/** A mapped street's cross-section in its own direction, from its tags alone. */
export interface WaySection {
  kind: RoadKind;
  /** Carriageway width when mapped (width tag, or lanes and their widths). */
  width?: number;
  lanes?: number; forward?: number; backward?: number;
  /** 1 along the way, -1 against it. */
  oneway: 0 | 1 | -1;
  walk: [SideRule, SideRule];
  cycle: [CycleRule, CycleRule];
  /** Parking lane widths on the carriageway; -1 not mapped. */
  park: [number, number];
}

const STREET_KINDS: Record<string, RoadKind> = {
  motorway: RoadKind.Motorway, motorway_link: RoadKind.Motorway, trunk: RoadKind.Trunk, trunk_link: RoadKind.Trunk,
  primary: RoadKind.Primary, primary_link: RoadKind.Primary, secondary: RoadKind.Secondary, secondary_link: RoadKind.Secondary,
  tertiary: RoadKind.Tertiary, tertiary_link: RoadKind.Tertiary, unclassified: RoadKind.Minor, residential: RoadKind.Minor,
  living_street: RoadKind.Minor, road: RoadKind.Minor, service: RoadKind.Service,
};

/** A length tag in metres ("7", "7.5 m", "7,5"), or undefined. */
export function metres(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(m|meters?|metres?)?\s*$/i.exec(value);
  const v = m ? parseFloat(m[1].replace(",", ".")) : NaN;
  return Number.isFinite(v) && v > 0 && v < 100 ? v : undefined;
}
const count = (value: string | undefined) => { const v = value && /^\s*\d+\s*$/.test(value) ? parseInt(value, 10) : NaN; return v >= 0 && v <= 16 ? v : undefined; };

function sideValue(value: string | undefined): SideRule {
  if (value === "yes" || value === "both" || value === "left" || value === "right") return { kind: "yes" };
  if (value === "no" || value === "none") return { kind: "no" };
  if (value === "separate") return { kind: "separate" };
  return undefined;
}

/** osm2lanes-style reading of a street's tags (right-hand traffic). */
export function waySection(tags: Tags, kind: RoadKind): WaySection {
  const onewayTag = tags.oneway, oneway: 0 | 1 | -1 = onewayTag === "-1" || onewayTag === "reverse" ? -1
    : onewayTag === "yes" || onewayTag === "true" || onewayTag === "1" || (onewayTag === undefined && (tags.junction === "roundabout" || tags.junction === "circular" || tags.highway === "motorway")) ? 1 : 0;
  // Sidewalks: sidewalk=both|left|right|no|separate, refined per side by sidewalk:both|left|right.
  const walk: [SideRule, SideRule] = [undefined, undefined];
  const main = tags.sidewalk;
  if (main === "both" || main === "yes") walk[0] = walk[1] = { kind: "yes" };
  else if (main === "left") { walk[0] = { kind: "yes" }; walk[1] = { kind: "no" }; }
  else if (main === "right") { walk[0] = { kind: "no" }; walk[1] = { kind: "yes" }; }
  else if (main === "no" || main === "none") walk[0] = walk[1] = { kind: "no" };
  else if (main === "separate") walk[0] = walk[1] = { kind: "separate" };
  const both = sideValue(tags["sidewalk:both"]);
  if (both) walk[0] = walk[1] = both;
  for (const [i, side] of [[0, "left"], [1, "right"]] as const) {
    const v = sideValue(tags[`sidewalk:${side}`]);
    if (v) walk[i] = v;
    const width = metres(tags[`sidewalk:${side}:width`]) ?? metres(tags["sidewalk:both:width"]) ?? metres(tags["sidewalk:width"]);
    if (walk[i]?.kind === "yes" && width) walk[i] = { kind: "yes", width: Math.min(8, Math.max(WALK_MIN, width)) };
  }
  // Cycle lanes: cycleway=lane|track on the side(s) traffic uses, opposite_* against a one-way;
  // cycleway:both|left|right per side.
  const cycle: [CycleRule, CycleRule] = [undefined, undefined];
  const rule = (value: string | undefined, fallback?: CycleRule): CycleRule => {
    if (value === "lane" || value === "opposite_lane") return { kind: "lane", width: CYCLE_LANE };
    if (value === "track" || value === "opposite_track") return { kind: "track", width: CYCLE_TRACK };
    if (value === "separate") return { kind: "separate", width: 0 };
    if (value === "no" || value === "none" || value === "shared_lane" || value === "share_busway" || value === "opposite" || value === "shoulder") return { kind: "no", width: 0 };
    return fallback;
  };
  const c = tags.cycleway, general = rule(c);
  if (general) {
    const opposite = c === "opposite_lane" || c === "opposite_track";
    // Right-hand traffic: a one-way's lane is on its right (left when mapped against the way),
    // an opposite lane on the other side; a two-way street has one each side.
    if (oneway === 0) cycle[0] = cycle[1] = general;
    else { const right = (oneway === 1) !== opposite ? 1 : 0; cycle[right] = general; cycle[1 - right] = { kind: "no", width: 0 }; }
  }
  const cycleBoth = rule(tags["cycleway:both"]);
  if (cycleBoth) cycle[0] = cycle[1] = cycleBoth;
  for (const [i, side] of [[0, "left"], [1, "right"]] as const) {
    cycle[i] = rule(tags[`cycleway:${side}`], cycle[i]);
    const width = metres(tags[`cycleway:${side}:width`]) ?? metres(tags["cycleway:both:width"]) ?? metres(tags["cycleway:width"]);
    const current = cycle[i];
    if (current && (current.kind === "lane" || current.kind === "track") && width) cycle[i] = { kind: current.kind, width: Math.min(4, Math.max(1, width)) };
  }
  // Parking on the carriageway (both tagging schemes): its width, by orientation.
  const park: [number, number] = [-1, -1];
  for (const [i, side] of [[0, "left"], [1, "right"]] as const) {
    const old = tags[`parking:lane:${side}`] ?? tags["parking:lane:both"], position = tags[`parking:lane:${side}:${old}`] ?? tags[`parking:lane:both:${old}`];
    const now = tags[`parking:${side}`] ?? tags["parking:both"], orientation = tags[`parking:${side}:orientation`] ?? tags["parking:both:orientation"];
    const on = (o: string | undefined, where: string | undefined) => {
      const w = o === "diagonal" ? PARKING.diagonal : o === "perpendicular" ? PARKING.perpendicular : PARKING.parallel;
      return where === "half_on_kerb" ? w / 2 : where === "on_kerb" || where === "street_side" || where === "lay_by" || where === "shoulder" ? 0 : w;
    };
    if (now === "lane" || now === "half_on_kerb" || now === "on_kerb" || now === "street_side" || now === "shoulder") park[i] = on(orientation, now === "lane" ? undefined : now);
    else if (now === "no" || now === "separate") park[i] = 0;
    else if (old === "parallel" || old === "diagonal" || old === "perpendicular") park[i] = on(old, position);
    else if (old === "marked") park[i] = on("parallel", position);
    else if (old && /^(no|no_parking|no_stopping|fire_lane|separate)$/.test(old)) park[i] = 0;
  }
  // Lanes: `lanes`, or forward + backward; a one-way's lanes all run its way.
  let lanes = count(tags.lanes);
  const forward = count(tags["lanes:forward"]), backward = count(tags["lanes:backward"]);
  if (!lanes && forward !== undefined && backward !== undefined) lanes = forward + backward || undefined;
  if (lanes === 0) lanes = undefined;
  const section: WaySection = { kind, oneway, walk, cycle, park };
  if (lanes) {
    section.lanes = lanes;
    if (!oneway) { section.backward = backward ?? (forward !== undefined ? Math.max(0, lanes - forward) : Math.floor(lanes / 2)); section.forward = lanes - section.backward; }
  }
  // Carriageway: the mapped width, else the lanes and whatever else lies on the asphalt.
  const mapped = metres(tags["width:carriageway"]) ?? metres(tags.width);
  if (mapped && mapped >= 2.5 && mapped <= 40) section.width = mapped;
  else if (lanes) {
    const extra = cycle.reduce((a, r) => a + (r?.kind === "lane" ? r.width : 0), 0) + park.reduce((a, w) => a + Math.max(0, w), 0);
    section.width = Math.max(CARRIAGEWAY_MIN, lanes * (LANE[kind] ?? 3) + extra);
  }
  if (section.width) section.width = Math.round(section.width * 10) / 10;
  return section;
}

/** Crossing kind from a highway=crossing node's tags: 0 none drawn, 1 marked, 2 marked with signals. */
export function crossingKind(tags: Tags): number {
  const crossing = tags.crossing, markings = tags["crossing:markings"];
  if (crossing === "no" || crossing === "unmarked" || markings === "no" || tags["crossing_ref"] === "unmarked") return 0;
  return crossing === "traffic_signals" ? 2 : 1;
}

// ─── parsed layout and lookups ───────────────────────────────────────

export interface LayoutStreet { section: WaySection; pts: number[] }
export interface LayoutWalk { width: number; sidewalk: boolean; pts: number[] }
export interface StreetLayout { streets: LayoutStreet[]; walks: LayoutWalk[]; crossings: { x: number; z: number; kind: number }[] }

/** Overpass ways and nodes in route-local metres. */
export function parseLayout(data: OverpassData, reference: GeoReference): StreetLayout {
  const project = projector(reference), out: StreetLayout = { streets: [], walks: [], crossings: [] };
  for (const e of data.elements) {
    const tags = e.tags ?? {};
    if (e.type === "node" && tags.highway === "crossing" && Number.isFinite(e.lat) && Number.isFinite(e.lon)) {
      const kind = crossingKind(tags);
      if (kind) { const p = project(e.lon!, e.lat!); out.crossings.push({ x: p.x, z: p.z, kind }); }
      continue;
    }
    if (e.type !== "way" || !Array.isArray(e.geometry) || tags.area === "yes" || tags.tunnel === "yes" || tags.indoor === "yes") continue;
    const pts: number[] = [];
    for (const g of e.geometry) if (g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) { const p = project(g.lon, g.lat); pts.push(p.x, p.z); }
    if (pts.length < 4) continue;
    const kind = STREET_KINDS[tags.highway ?? ""];
    if (kind !== undefined) out.streets.push({ section: waySection(tags, kind), pts });
    else if ((tags.highway === "footway" || tags.highway === "path") && tags.footway !== "crossing" && tags.footway !== "access_aisle" && tags.path !== "crossing") {
      const sidewalk = tags.footway === "sidewalk" || tags.path === "sidewalk";
      out.walks.push({ width: Math.min(6, Math.max(WALK_MIN, metres(tags.width) ?? FOOTWAY_DEFAULT)), sidewalk, pts });
    }
  }
  return out;
}

/** Segments of many polylines on a uniform grid. */
class SegmentGrid {
  private cells = new Map<number, number[]>();
  readonly owner: number[] = []; readonly index: number[] = [];
  constructor(private readonly cell = 32) {}
  private key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  add(owner: number, pts: readonly number[]) {
    for (let i = 2; i < pts.length; i += 2) {
      const id = this.owner.length; this.owner.push(owner); this.index.push(i);
      const x0 = Math.floor(Math.min(pts[i - 2], pts[i]) / this.cell), x1 = Math.floor(Math.max(pts[i - 2], pts[i]) / this.cell);
      const z0 = Math.floor(Math.min(pts[i - 1], pts[i + 1]) / this.cell), z1 = Math.floor(Math.max(pts[i - 1], pts[i + 1]) / this.cell);
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) { const k = this.key(cx, cz); let list = this.cells.get(k); if (!list) this.cells.set(k, list = []); list.push(id); }
    }
  }
  near(x: number, z: number, r: number, seen: Set<number>, visit: (id: number) => void) {
    seen.clear();
    for (let cx = Math.floor((x - r) / this.cell); cx <= Math.floor((x + r) / this.cell); cx++) for (let cz = Math.floor((z - r) / this.cell); cz <= Math.floor((z + r) / this.cell); cz++) {
      for (const id of this.cells.get(this.key(cx, cz)) ?? []) if (!seen.has(id)) { seen.add(id); visit(id); }
    }
  }
}

/** Mirror a way's cross-section for a line running the other way. */
function flipped(s: WaySection): WaySection {
  return { ...s, oneway: -s.oneway as 0 | 1 | -1, forward: s.backward, backward: s.forward, walk: [s.walk[1], s.walk[0]], cycle: [s.cycle[1], s.cycle[0]], park: [s.park[1], s.park[0]] };
}

/** Resolved layout at one point of a line, in the line's direction. */
interface Sample {
  /** Carriageway (same along a road): width (mapped, or NaN for the class width), lanes, one-way,
   *  cycle lanes, tracks and parking [l, r]. */
  width: number; lanes?: number; backward?: number; oneway?: 1; cycle: [number, number]; track: [number, number]; park: [number, number];
  /** Sidewalk band per side as offsets from the kerb, [from, to]: from = to none, NaN not mapped. */
  walk: [number, number, number, number];
  /** How each side was decided, for the coverage figures. */
  source: [WalkSource, WalkSource];
  mapped: boolean;
}
type WalkSource = "tag" | "separate" | "none";

export class LayoutIndex {
  private readonly streets = new SegmentGrid();
  private readonly walks = new SegmentGrid();
  private readonly seen = new Set<number>();
  constructor(readonly layout: StreetLayout) {
    layout.streets.forEach((s, i) => this.streets.add(i, s.pts));
    layout.walks.forEach((w, i) => this.walks.add(i, w.pts));
  }

  /** The mapped street a line lies on at (x, z), running along (tx, tz): its section in the
   *  line's direction, or null. Same-class ways win over a nearer different class. */
  street(x: number, z: number, tx: number, tz: number, kind?: RoadKind): WaySection | null {
    let best: WaySection | null = null, bestScore = Infinity;
    this.streets.near(x, z, MATCH_DISTANCE, this.seen, id => {
      const way = this.layout.streets[this.streets.owner[id]], i = this.streets.index[id], p = way.pts;
      const ax = p[i - 2], az = p[i - 1], dx = p[i] - ax, dz = p[i + 1] - az, l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) return;
      const cos = (dx * tx + dz * tz) / Math.sqrt(l2);
      if (Math.abs(cos) < PARALLEL) return;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), d = Math.hypot(ax + dx * t - x, az + dz * t - z);
      if (d > MATCH_DISTANCE) return;
      const score = d + (kind !== undefined && way.section.kind !== kind ? 2.5 : 0);
      if (score < bestScore) { bestScore = score; best = cos < 0 ? flipped(way.section) : way.section; }
    });
    return best;
  }

  /** The nearest separately mapped footway alongside (x, z) on one side (1 left, -1 right of
   *  (tx, tz)) whose centre lies beyond `kerb - 0.5` and within its reach of the kerb, with no
   *  other street nearer to it: offset of its centre from the line, and its width. */
  walkSide(x: number, z: number, tx: number, tz: number, side: 1 | -1, kerb: number, streetAt: (x: number, z: number) => number): { offset: number; width: number; sidewalk: boolean } | null {
    // Left of (tx, tz) with x east and z south (y up): (tz, -tx).
    const lx = tz * side, lz = -tx * side;
    let best: { offset: number; width: number; sidewalk: boolean } | null = null;
    this.walks.near(x + lx * (kerb + SIDEWALK_REACH / 2), z + lz * (kerb + SIDEWALK_REACH / 2), kerb + SIDEWALK_REACH, this.seen, id => {
      const walk = this.layout.walks[this.walks.owner[id]], i = this.walks.index[id], p = walk.pts;
      const ax = p[i - 2], az = p[i - 1], dx = p[i] - ax, dz = p[i + 1] - az, len = Math.hypot(dx, dz);
      if (len < 1e-3 || Math.abs((dx * tx + dz * tz) / len) < PARALLEL) return;
      // Where the perpendicular from (x, z) meets the footway's line, inside the segment.
      const denom = lx * dz - lz * dx;
      if (Math.abs(denom) < 1e-6) return;
      const offset = ((ax - x) * dz - (az - z) * dx) / denom, u = ((ax - x) * lz - (az - z) * lx) / denom;
      if (u < -.02 || u > 1.02) return;
      const reach = walk.sidewalk ? SIDEWALK_REACH : FOOTWAY_REACH;
      if (offset < kerb - .5 || offset > kerb + reach || (best && offset >= best.offset)) return;
      // A footway nearer another street is that street's.
      const qx = x + lx * offset, qz = z + lz * offset;
      if (streetAt(qx, qz) < offset - 1) return;
      best = { offset, width: walk.width, sidewalk: walk.sidewalk };
    });
    return best;
  }

  /** Distance from (x, z) to the nearest mapped street centre line, up to `reach`. */
  streetDistance(x: number, z: number, reach = SIDEWALK_REACH + 12): number {
    let best = reach;
    this.streets.near(x, z, reach, this.seen, id => {
      const p = this.layout.streets[this.streets.owner[id]].pts, i = this.streets.index[id];
      const ax = p[i - 2], az = p[i - 1], dx = p[i] - ax, dz = p[i + 1] - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
    });
    return best;
  }

  /** The cross-section at a point of a line of class `kind` (width `classWidth` unless mapped). */
  sample(x: number, z: number, tx: number, tz: number, kind: RoadKind, classWidth: number): Sample {
    const street = this.street(x, z, tx, tz, kind);
    const width = street?.width ?? NaN, half = (Number.isFinite(width) ? width : classWidth) / 2;
    const lane = (r: CycleRule) => r?.kind === "lane" ? r.width : 0, track = (r: CycleRule) => r?.kind === "track" ? r.width : 0;
    const out: Sample = {
      width, cycle: [lane(street?.cycle[0]), lane(street?.cycle[1])], track: [track(street?.cycle[0]), track(street?.cycle[1])],
      park: [Math.max(0, street?.park[0] ?? 0), Math.max(0, street?.park[1] ?? 0)], walk: [NaN, NaN, NaN, NaN], source: ["none", "none"], mapped: !!street,
    };
    if (street?.lanes) { out.lanes = street.lanes; if (street.oneway) out.oneway = 1; else out.backward = street.backward; }
    // This street's centre line is at distance ~0 from (x, z); a footway is another street's
    // when that one is nearer to it.
    const streetAt = (qx: number, qz: number) => this.streetDistance(qx, qz);
    for (const [k, side] of [[0, 1], [1, -1]] as const) {
      // Offsets from the kerb (the carriageway edge): a cycle track comes first, then any verge.
      const rule = street?.walk[k], track = out.track[k], classWidth = SIDEWALK_CLASS[kind] ?? SIDEWALK_DEFAULT;
      let band: [number, number] | null = null;
      if (rule?.kind === "no") band = [0, 0];
      else if (rule?.kind === "yes") band = [track, track + (rule.width ?? classWidth)];
      else {
        const found = this.walkSide(x, z, tx, tz, side, half + track, streetAt);
        if (found) {
          // Beyond a verge the sidewalk is where its way is; at the kerb it reaches out to its way's
          // back, and no narrower than the class gives (its width is rarely mapped).
          const from = found.offset - found.width / 2 - half, to = found.offset + found.width / 2 - half;
          band = from - track < VERGE_MIN ? [track, Math.max(to, track + classWidth)] : [from, Math.max(to, from + WALK_MIN)];
          out.source[k] = "separate";
        } else if (rule?.kind === "separate") band = [0, 0];
      }
      if (band) { out.walk[k * 2] = band[0]; out.walk[k * 2 + 1] = band[1]; if (out.source[k] === "none") out.source[k] = "tag"; }
    }
    return out;
  }
}

// ─── attaching to the route world ────────────────────────────────────

const q = (v: number) => Math.round(v * 4) / 4;
const carriageKey = (s: Sample) => `${Number.isFinite(s.width) ? s.width : "c"}|${s.lanes ?? ""}|${s.backward ?? ""}|${s.oneway ?? ""}|${s.cycle}|${s.track}|${s.park}`;

/** Runs of equal keys shorter than `min` (m) take the value of the longer neighbour. */
function settle<T>(values: T[], lengths: readonly number[], key: (v: T) => string, min: number): T[] {
  const out = values.slice();
  for (let pass = 0; pass < 3; pass++) {
    const runs: { a: number; b: number; len: number }[] = [];
    for (let i = 0; i < out.length;) {
      let j = i, len = 0; const k = key(out[i]);
      while (j < out.length && key(out[j]) === k) len += lengths[j++];
      runs.push({ a: i, b: j, len }); i = j;
    }
    if (runs.length < 2) break;
    let changed = false;
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      if (run.len >= min) continue;
      const prev = runs[r - 1], next = runs[r + 1], from = !prev ? next : !next ? prev : prev.len >= next.len ? prev : next;
      for (let i = run.a; i < run.b; i++) out[i] = out[from.a];
      changed = true;
    }
    if (!changed) break;
  }
  return out;
}

/** Median of the band offsets over ±2 samples, per side, then a quarter-metre grid. */
function smoothWalks(samples: Sample[]) {
  for (let k = 0; k < 4; k++) {
    const raw = samples.map(s => s.walk[k]);
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(raw[i]) || raw[i] === 0) continue;
      const window: number[] = [];
      for (let j = Math.max(0, i - 2); j <= Math.min(samples.length - 1, i + 2); j++) if (Number.isFinite(raw[j]) && raw[j] !== 0) window.push(raw[j]);
      window.sort((a, b) => a - b);
      samples[i].walk[k] = q(window[window.length >> 1]);
    }
  }
}

export interface LayoutCoverage { streets: number; lanes: number; walks: number; tagged: number; separate: number; crossings: number }

class SectionTable {
  readonly list: StreetSection[] = [];
  private keys = new Map<string, number>();
  id(s: Sample): number {
    const walk = s.walk.map(v => Number.isFinite(v) ? Math.round(v * 10) / 10 : -1) as [number, number, number, number];
    const section: StreetSection = {
      ...(s.lanes ? { lanes: s.lanes } : {}), ...(s.backward !== undefined ? { backward: s.backward } : {}), ...(s.oneway ? { oneway: 1 as const } : {}),
      ...(s.cycle[0] || s.cycle[1] ? { cycle: s.cycle } : {}), ...(s.track[0] || s.track[1] ? { track: s.track } : {}), ...(s.park[0] || s.park[1] ? { park: s.park } : {}),
      ...(walk.some(v => v >= 0) ? { walk } : {}),
    };
    if (!Object.keys(section).length) return -1;
    const key = JSON.stringify(section);
    let id = this.keys.get(key);
    if (id === undefined) { id = this.list.length; this.list.push(section); this.keys.set(key, id); }
    return id;
  }
}

/** A polyline cut into pieces of at most SAMPLE metres (never across a vertex), with the
 *  layout sampled at each piece's middle. */
function pieces(pts: readonly number[]) {
  const out: { i: number; t0: number; t1: number; x: number; z: number; tx: number; tz: number; len: number }[] = [];
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const dx = pts[i + 2] - pts[i], dz = pts[i + 3] - pts[i + 1], len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const m = Math.max(1, Math.ceil(len / SAMPLE));
    for (let k = 0; k < m; k++) out.push({ i, t0: k / m, t1: (k + 1) / m, x: pts[i] + dx * (k + .5) / m, z: pts[i + 1] + dz * (k + .5) / m, tx: dx / len, tz: dz / len, len: len / m });
  }
  return out;
}

/** Sections along a line: pieces, their samples (settled and smoothed) and section ids.
 *  `street` gives the class and class width the line has at a point (null: no street there). */
function sectionRuns(index: LayoutIndex, table: SectionTable, pts: readonly number[], street: (x: number, z: number, tx: number, tz: number) => { kind: RoadKind; width: number } | null, inside: (x: number, z: number) => boolean, coverage?: LayoutCoverage) {
  const parts = pieces(pts), lengths = parts.map(p => p.len);
  const unknown = (): Sample => ({ width: NaN, cycle: [0, 0], track: [0, 0], park: [0, 0], walk: [NaN, NaN, NaN, NaN], source: ["none", "none"], mapped: false });
  let samples = parts.map(p => { const at = inside(p.x, p.z) ? street(p.x, p.z, p.tx, p.tz) : null; return at ? index.sample(p.x, p.z, p.tx, p.tz, at.kind, at.width) : unknown(); });
  samples = settle(samples, lengths, carriageKey, CARRIAGE_RUN);
  // Per side: band present / none / not mapped, settled over WALK_RUN (a driveway, a gap in the
  // mapping), then the offsets smoothed.
  const state = (s: Sample, k: number) => Number.isFinite(s.walk[k * 2]) ? (s.walk[k * 2] === s.walk[k * 2 + 1] ? "0" : "1") : "?";
  for (const k of [0, 1]) {
    const states = samples.map(s => state(s, k)), settled = settle(states, lengths, v => v, WALK_RUN), source = samples.slice();
    // Nearest sample in each state, left and right of every index (two sweeps).
    const nearest = new Map<string, Int32Array>();
    for (const st of new Set(settled)) {
      const left = new Int32Array(states.length), right = new Int32Array(states.length);
      for (let i = 0, last = -1; i < states.length; i++) { if (states[i] === st) last = i; left[i] = last; }
      for (let i = states.length - 1, last = -1; i >= 0; i--) { if (states[i] === st) last = i; right[i] = last; }
      const pick = new Int32Array(states.length);
      for (let i = 0; i < states.length; i++) pick[i] = left[i] < 0 ? right[i] : right[i] < 0 ? left[i] : i - left[i] <= right[i] - i ? left[i] : right[i];
      nearest.set(st, pick);
    }
    samples = samples.map((s, i) => {
      if (states[i] === settled[i]) return s;
      // The band of the nearest sample in the settled state.
      const j = nearest.get(settled[i])![i], walk = s.walk.slice() as Sample["walk"];
      walk[k * 2] = j >= 0 ? source[j].walk[k * 2] : NaN; walk[k * 2 + 1] = j >= 0 ? source[j].walk[k * 2 + 1] : NaN;
      return { ...s, walk };
    });
  }
  smoothWalks(samples);
  if (coverage) for (let i = 0; i < parts.length; i++) {
    if (!inside(parts[i].x, parts[i].z)) continue;
    const s = samples[i], len = parts[i].len;
    coverage.streets += len;
    if (s.lanes || Number.isFinite(s.width)) coverage.lanes += len;
    for (const k of [0, 1]) if (Number.isFinite(s.walk[k * 2])) { coverage.walks += len / 2; if (s.source[k] === "separate") coverage.separate += len / 2; else coverage.tagged += len / 2; }
  }
  return { parts, samples, ids: samples.map(s => table.id(s)) };
}

const round = (v: number) => Math.round(v * 10) / 10 || 0;

/** Split a road where its carriageway changes; `sec` per segment. */
function sectionRoad(road: WorldRoad, index: LayoutIndex, table: SectionTable, inside: (x: number, z: number) => boolean, coverage: LayoutCoverage): WorldRoad[] {
  const { parts, samples, ids } = sectionRuns(index, table, road.pts, () => ({ kind: road.kind, width: road.width }), inside, coverage);
  if (!parts.length || ids.every(id => id < 0) && samples.every(s => !Number.isFinite(s.width))) return [road];
  const out: WorldRoad[] = [];
  let pts: number[] = [], sec: number[] = [], key = "", width = road.width;
  const flush = () => { if (pts.length >= 4) out.push({ ...road, width, pts, ...(sec.some(v => v >= 0) ? { sec } : {}) }); pts = []; sec = []; };
  const at = (i: number, t: number) => [round(road.pts[i] + (road.pts[i + 2] - road.pts[i]) * t), round(road.pts[i + 1] + (road.pts[i + 3] - road.pts[i + 1]) * t)] as const;
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p], s = samples[p], k = carriageKey(s);
    if (k !== key) {
      // A new carriageway: close this road at the boundary and start the next one there.
      const [x, z] = at(part.i, part.t0);
      if (pts.length) { if (pts.at(-2) !== x || pts.at(-1) !== z) { pts.push(x, z); sec.push(sec.at(-1) ?? -1); } flush(); }
      key = k; width = Number.isFinite(s.width) ? s.width : road.width;
      pts.push(x, z);
    }
    // Close the piece at its end (a vertex of the road, or where the section changes).
    const next = parts[p + 1], vertex = !next || next.i !== part.i || part.t1 >= 1 - 1e-9;
    const changes = !next || ids[p + 1] !== ids[p] || carriageKey(samples[p + 1]) !== k;
    if (vertex || changes) {
      const [x, z] = at(part.i, part.t1);
      if (pts.at(-2) !== x || pts.at(-1) !== z) { pts.push(x, z); sec.push(ids[p]); }
    }
  }
  flush();
  return out.length ? out : [road];
}

/**
 * The route world with street cross-sections: roads split where the carriageway changes and
 * sectioned per segment (the ridden ones too: they are in `roads`), and the mapped crossings.
 * `route` is the prepared route (the corridor is measured from it). A version 2 world's
 * `rideSides` are dropped: the network draws the ridden streets.
 */
export function attachLayout(world: RouteWorld, layout: StreetLayout, route: readonly { x: number; z: number }[]): { world: RouteWorld; coverage: LayoutCoverage } {
  const index = new LayoutIndex(layout), table = new SectionTable(), coverage: LayoutCoverage = { streets: 0, lanes: 0, walks: 0, tagged: 0, separate: 0, crossings: 0 };
  const routeIndex = new PolylineIndex(route.map(p => ({ x: p.x, y: 0, z: p.z }))), probe = makeNearestRoadPoint();
  // Well inside the queried corridor (it was measured from the simplified GPS line).
  const reach = LAYOUT_CORRIDOR - 40, inside = (x: number, z: number) => routeIndex.nearest(x, z, probe, reach).segment >= 0;
  const roads: WorldRoad[] = [];
  // Roads with no vertex near the corridor are left as they are (vertices are at most a few
  // hundred metres apart once simplified; the margin covers a long straight crossing it).
  const near = (pts: readonly number[]) => { for (let i = 0; i < pts.length; i += 2) if (routeIndex.nearest(pts[i], pts[i + 1], probe, reach + 400).segment >= 0) return true; return false; };
  for (const road of world.roads) {
    if (road.kind > RoadKind.Service || road.tunnel || !near(road.pts)) { roads.push(road); continue; }
    roads.push(...sectionRoad(road, index, table, inside, coverage));
  }
  // Crossings on streets, once each.
  const crossings: number[] = [];
  for (const c of layout.crossings) {
    if (!inside(c.x, c.z) || index.streetDistance(c.x, c.z, 3) >= 1.5) continue;
    let dup = false;
    for (let i = 0; i < crossings.length && !dup; i += 3) dup = Math.hypot(crossings[i] - c.x, crossings[i + 1] - c.z) < 2;
    if (!dup) crossings.push(round(c.x), round(c.z), c.kind);
  }
  coverage.crossings = crossings.length / 3;
  for (const key of ["streets", "lanes", "walks", "tagged", "separate"] as const) coverage[key] = Math.round(coverage[key]);
  return {
    world: { ...withoutRideSides(world), version: world.version === ROUTE_WORLD_VERSION ? ROUTE_WORLD_VERSION : 2, roads, sections: table.list, crossings },
    coverage,
  };
}

function withoutRideSides(world: RouteWorld): RouteWorld { const { rideSides: _, ...rest } = world; return rest; }

/** Half widths of the mapped carriageways the route lies on (NaN where unmapped). */
export function layoutHalfWidths(layout: StreetLayout, points: readonly { x: number; z: number }[]): number[] {
  const index = new LayoutIndex(layout);
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const width = index.street(p.x, p.z, (b.x - a.x) / l, (b.z - a.z) / l)?.width;
    return width ? width / 2 : NaN;
  });
}

export function layoutManifest(coverage: LayoutCoverage): NonNullable<RouteWorldManifest["layout"]> {
  return { version: LAYOUT_VERSION, source: "overpass", streets: coverage.streets, lanes: coverage.lanes, walks: coverage.walks, crossings: coverage.crossings };
}

// ─── routes prepared before the street layout ────────────────────────

const background = new Map<string, Promise<void>>();

/**
 * A saved real-world route with the street layout, for routes prepared without it: its world is
 * rebuilt once with the cross-sections (content-addressed like any world; the link from the old
 * world is kept beside the cached layout) and its ride widths follow the mapped carriageways.
 * Nothing is fetched on this path: when the layout is not cached yet it is fetched in the
 * background, `later` is called when it arrives, and this load keeps the class rules.
 */
export async function withStreetLayout(map: MapData, later?: () => void, layouts = streetLayoutService, store: WorldStore = worldStore): Promise<MapData> {
  const manifest = map.meta.realWorld, reference = map.meta.geoReference;
  if (!manifest || !reference || manifest.layout?.version === LAYOUT_VERSION) return map;
  const query = layoutQuery(map.controlPoints, reference), data = await layouts.cached(query);
  if (!data) {
    if (!background.has(query)) background.set(query, layouts.load(query).then(() => later?.(), error => console.warn(`[route] street layout unavailable for ${map.meta.routeId}: ${(error as Error).message}`)).finally(() => background.delete(query)));
    return map;
  }
  try {
    const layout = parseLayout(data, reference);
    const link = join(layouts.directory, "worlds", `${manifest.hash}-${LAYOUT_VERSION}.json`);
    let upgraded: { hash: string; bytes: number; layout: NonNullable<RouteWorldManifest["layout"]> } | null = null;
    try { const saved = JSON.parse(await readFile(link, "utf8")); await store.read(saved.hash); upgraded = saved; } catch { /* not built yet, or its world is gone */ }
    if (!upgraded) {
      const old = validateRouteWorld(JSON.parse(new TextDecoder().decode(gunzipSync(await store.read(manifest.hash)))));
      const attached = attachLayout(old, layout, map.controlPoints), coverage = attached.coverage, saved = await store.save(fitCarriageways(attached.world));
      upgraded = { hash: saved.hash, bytes: saved.bytes, layout: layoutManifest(coverage) };
      await mkdir(join(layouts.directory, "worlds"), { recursive: true });
      const temp = `${link}.${randomUUID()}.tmp`;
      try { await writeFile(temp, JSON.stringify(upgraded)); await rename(temp, link); } catch { /* rebuilt next time */ } finally { await rm(temp, { force: true }); }
      console.log(`[route] street layout for ${map.meta.routeId}: ${JSON.stringify(upgraded.layout)}`);
    }
    // One network (version 3): the roads were split again, so each point names its road anew and
    // takes that road's mapped width; older worlds take the layout's widths along the route.
    let controlPoints: MapData["controlPoints"];
    const world = validateRouteWorld(JSON.parse(new TextDecoder().decode(gunzipSync(await store.read(upgraded.hash)))));
    if (world.version === ROUTE_WORLD_VERSION) controlPoints = withRoadFields(world, map.controlPoints, map.closed !== false);
    else {
      const halves = layoutHalfWidths(layout, map.controlPoints);
      controlPoints = map.controlPoints.map((p, i) => Number.isFinite(halves[i]) ? { ...p, h: Math.round(halves[i] * 10) / 10 } : p);
    }
    return {
      ...map, controlPoints,
      meta: { ...map.meta, realWorld: { ...manifest, version: world.version, hash: upgraded.hash, bytes: upgraded.bytes, layout: upgraded.layout } },
    };
  } catch (error) {
    console.warn(`[route] street layout not applied to ${map.meta.routeId}: ${(error as Error).message}`);
    return map;
  }
}
