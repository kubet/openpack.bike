// Street furniture for real-world towns: where each lamp style, traffic signals, crossing and
// direction signs, benches, bins, bollards, bike racks, planters and stone cubes stand, each by a
// rule a real town follows. Worker-side and three.js-free: spots come out as [x, z, yaw, y] per kind
// (yaw turns the asset's +x toward what it faces); the terrain worker seats them on the chunk's own
// triangles where y is NaN, on a quay's promenade deck at y.

import { AreaKind, BuildingKind, RoadKind, type RouteWorld, type WorldBuilding } from "@shared/routeWorld";
import { ASSET_VARIANTS, type WorldAssetKind } from "../../terrain/scatter/worldScatter";
import { LIGHT_GAP } from "./streetLights";
import { SIDEWALK_WIDTH, type StreetContext, type StreetLine, type WorldField } from "./worldField";
import { QUAY_PILLAR, parapetFace, type QuaySample } from "./riverside";
import { islandAt, rayToCarriageway } from "./islands";

export type FurnitureKind = "lamp" | "lampCurved" | "lantern" | "signal" | "crossingSign" | "directionSign" | "bench" | "benchBlock" | "bin" | "bollard" | "post" | "bikeRack" | "planter" | "planterTree" | "stoneCube" | "railing"
  // Promenade trees on a grass bank grow in the ground.
  | "broadleaf"
  // The village and suburban street light; traffic signs (`roadSigns.ts`).
  | "bandera" | "stopSign" | "yieldSign" | "prioritySign" | "cycleSign" | "speed50Sign" | "speed80Sign" | "placeSign";
export type FurnitureSpots = Partial<Record<FurnitureKind, number[]>>;
/** The scatter batch (one instanced draw) and variant a placed kind is drawn in: the square arm
 *  lamp and the village pole share one, every traffic sign one (`ASSET_VARIANTS`). */
const BATCH: Partial<Record<FurnitureKind, [WorldAssetKind, number]>> = {
  bandera: ["lamp", ASSET_VARIANTS.lamp.indexOf("bandera")],
  ...Object.fromEntries(([["crossingSign", "crossing"], ["stopSign", "stop"], ["yieldSign", "yield"], ["prioritySign", "priority"], ["cycleSign", "cycle"], ["speed50Sign", "speed50"], ["speed80Sign", "speed80"], ["placeSign", "place"]] as const)
    .map(([kind, variant]) => [kind, ["sign", ASSET_VARIANTS.sign.indexOf(variant)]])),
};
export const furnitureBatch = (kind: FurnitureKind): [WorldAssetKind, number] => BATCH[kind] ?? [kind as WorldAssetKind, 0];

const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };
const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
/** Yaw that turns an asset's +x toward (dx, dz) (a rotation about +y). */
export const facing = (dx: number, dz: number) => Math.atan2(-dz, dx);

// ─── the street cross-section ───────────────────────────────────────

/** A street's cross-section where furniture stands: the kerb line's offset from the centre line
 *  and the sidewalk width beyond it (0 where there is none). */
export interface StreetSection { kerb: number; walk: number }
/**
 * The cross-section of a street at sample `i`: the one place placement reads kerbs and sidewalks
 * from (every setback below is measured from `kerb`). Today: the mapped carriageway's half width
 * (the ridden street's as every other's) and the class's sidewalk width in town (`SIDEWALK_WIDTH`).
 */
export function streetSection(line: StreetLine, i: number, street: StreetContext): StreetSection {
  const x = line.x[i], z = line.z[i], walk = street.town(x, z) ? SIDEWALK_WIDTH[line.kind as RoadKind] ?? 0 : 0;
  return { kerb: line.width / 2, walk };
}
/** The cross-section at the sample of a line nearest (x, z). */
function sectionNear(line: StreetLine, x: number, z: number, street: StreetContext): StreetSection {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < line.x.length; i++) { const d = (line.x[i] - x) ** 2 + (line.z[i] - z) ** 2; if (d < bestD) { bestD = d; best = i; } }
  return streetSection(line, best, street);
}

// ─── rules ──────────────────────────────────────────────────────────

/** The ride is a main street where its asphalt is at least this half wide: a mapped tertiary
 *  (6.5 m) drawn 1.25× wide; village streets and paths clamp to 3.75 (m). */
export const MAIN_RIDE_HALF = 4;
/** Paths and cycle tracks are painted at least this half wide (as `roadMask`, `streamMask`) (m). */
const PATH_EDGE_MIN = 1.1, CYCLE_HALF_MIN = 1.2;
/** Main streets: trunk to tertiary carriageways on the ground. */
export const isMain = (l: StreetLine) => !l.bridge && !l.rail && !l.unpaved && l.kind >= RoadKind.Trunk && l.kind <= RoadKind.Tertiary;
const isCarriageway = (l: StreetLine) => !l.bridge && !l.rail && l.kind < RoadKind.Path;

/** Traffic signals: street ends this close form one junction (dual carriageways, offset nodes);
 *  arms closer than ARM_MERGE (cos 35°) are one arm; only among town blocks this dense; the
 *  corner is looked for this far out along each arm; the pole stands this far behind the kerb (m). */
const JUNCTION_JOIN = 14, ARM_MERGE = .82, SIGNAL_URBAN = .5, CORNER_REACH = 30, SIGNAL_SETBACK = .45;
/** Signals stand on the approach's outer kerb (no carriageway within OUTER_KERB beyond it: not a
 *  median or a junction's island), never on an island narrower than SIGNAL_ISLAND nor on one
 *  ringed by carriageways within JUNCTION_INSIDE; one head per approach: none within SIGNAL_SAME
 *  of another facing the same traffic (m). */
const OUTER_KERB = 8, SIGNAL_ISLAND = 3, JUNCTION_INSIDE = 8, SIGNAL_SAME = 16;
/** Junction nodes within COMPLEX_JOIN are one junction; an arm with another of its nodes ahead
 *  (LINK_MIN to COMPLEX_JOIN + JUNCTION_JOIN on, within LINK_SIDE of its line) is a link inside it (m). */
const COMPLEX_JOIN = 40, LINK_MIN = 4, LINK_SIDE = 8;
/** A junction's area reaches this far out beyond its nodes (m). */
const AREA_GROW = 3;
/** Guard railings at signalled corners of streets with a kerb at least RAIL_KERB out: panels
 *  RAIL_PANEL long, RAIL_SETBACK behind the kerb (m). */
const RAIL_KERB = 4, RAIL_PANEL = 2, RAIL_PANELS = 2, RAIL_SETBACK = .3;
/** No crossing sign within this distance of a signalled junction: the signals mark it (m). */
const SIGNAL_QUIET = 32;
/** Signs stand this far behind the kerb (m). */
const SIGN_SETBACK = .6;
/** Direction signs: on the ride's approach to a signalled junction, this far out from its centre;
 *  this share of such junctions (at most a handful on a ride) (m). */
const DIRECTION_BACK = 22, DIRECTION_SHARE = .5;
/** Benches beside park paths and on pedestrian streets: spacing range (m). Every other bench has a bin. */
const BENCH_MIN = 26, BENCH_MAX = 38;
/** Park benches stand at least this far from a street carriageway (m). */
const BENCH_TRAFFIC = 4;
/** Lanterns along pedestrian streets (no two lights, lamps or lanterns, closer than LIGHT_GAP) (m). */
const LANTERN_SPACING = 24;
/** Promenades: one rhythm of lantern, tree, bench, tree every QUAY_EVERY along the path; spots
 *  stay QUAY_WALL from the shore, clear of a quay wall; a path within QUAY_REACH of the water runs
 *  along a quay (as `quayWalls`) (m). */
const QUAY_EVERY = 32, QUAY_WALL = .7, QUAY_REACH = 12;
/** Lamps within this distance of mapped water light a promenade (m). */
const QUAY_LIGHT = 14;
/** A path within this distance of mapped water, with town (blocks or town land cover) at it or
 *  PROMENADE_TOWN inland, is a promenade (m). */
const PROMENADE = 30, PROMENADE_TOWN = 50;
/** Promenade furniture on a quay stands in one line this far out from the path's edge (m). */
const PROMENADE_LINE = 2;
/** Posts along a cycle track: spacing, their setback from its edge, and the verge between the
 *  track and a street they guard (narrower is a kerb, wider is open ground); a main street's
 *  median hedge covers verges up to MEDIAN_MAX (as `medians`) (m). */
const POST_EVERY = 9, POST_SETBACK = .45, POST_VERGE_MIN = 2.5, POST_VERGE_MAX = 10, MEDIAN_MAX = 12;
/** Town ground, paved in blocks: promenade trees stand in planters there. */
const PAVED = new Set<number>([AreaKind.Paved, AreaKind.Commercial, AreaKind.Residential, AreaKind.Industrial]);
/** Pedestrian streets at least this wide get trees in planters (m). */
const PLANTER_STREET = 5;
/** Old town: lanterns where this weight exceeds one half. */
const OLD_TOWN = .5;
/** Bollards across a pedestrian street's mouth, this far apart; the row stands where the street
 *  leaves the crossing street's sidewalk (m). */
const BOLLARD_GAP = 1.45, MOUTH_SIDEWALK = 2.9;
/** Cycle tracks and shared paths at least this wide get a bollard at a street entrance (m). */
const ENTRANCE_PATH = 2.4, ENTRANCE_MIN_LENGTH = 20;
/** Kerb bollards (keeping cars off a wide sidewalk before shops): this share of shop blocks,
 *  every KERB_BOLLARD_EVERY along the kerb, this far behind it, on sidewalks at least KERB_WALK wide (m). */
const KERB_BOLLARD_SHARE = .7, KERB_BOLLARD_EVERY = 6.5, KERB_BOLLARD_SETBACK = .4, KERB_WALK = 2.8;
/** …and before this share of other blocks where town is this dense; only in rows of KERB_RUN or more. */
const KERB_BLOCK_SHARE = .35, KERB_BLOCKS_URBAN = .6, KERB_RUN = 3;
/** Bike racks: this share of shop fronts, standing this far behind the kerb, on sidewalks at
 *  least RACK_SIDEWALK wide, within RACK_REACH of the middle of the shop front (m). */
const RACK_SHARE = .3, RACK_SETBACK = 1.1, RACK_SIDEWALK = 2.6, RACK_REACH = 12;
/** A crossing's landing (the zebra and the sidewalk in line with it) stays clear this far along
 *  the street, and this far beyond the kerb (m). */
const LANDING_ALONG = 1.8, LANDING_BEYOND = 2.4;

/**
 * Old-town weight in [0, 1]: where mapped pedestrian streets cluster (the historic centre's lanes
 * and squares), from pedestrian street length per cell spread over the neighbouring cells.
 */
export function oldTownWeight(world: RouteWorld, cell = 60): (x: number, z: number) => number {
  const b = world.bounds, nx = Math.max(1, Math.ceil((b.maxX - b.minX) / cell)), nz = Math.max(1, Math.ceil((b.maxZ - b.minZ) / cell));
  let grid = new Float32Array(nx * nz);
  for (const road of world.roads) {
    if (road.kind !== RoadKind.Pedestrian || road.bridge) continue;
    for (let i = 2; i < road.pts.length; i += 2) {
      const x = (road.pts[i] + road.pts[i - 2]) / 2, z = (road.pts[i + 1] + road.pts[i - 1]) / 2;
      const gx = Math.floor((x - b.minX) / cell), gz = Math.floor((z - b.minZ) / cell);
      if (gx >= 0 && gz >= 0 && gx < nx && gz < nz) grid[gz * nx + gx] += Math.hypot(road.pts[i] - road.pts[i - 2], road.pts[i + 1] - road.pts[i - 1]);
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      let sum = 0, count = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, c = j + dj; if (a < 0 || c < 0 || a >= nx || c >= nz) continue; sum += grid[c * nx + a]; count++; }
      out[j * nx + i] = sum / count;
    }
    grid = out;
  }
  // About 50 m of pedestrian street per 60 m cell, averaged over the neighbourhood, is the old centre.
  return (x, z) => {
    const gx = (x - b.minX) / cell - .5, gz = (z - b.minZ) / cell - .5, i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
    const at = (a: number, c: number) => a < 0 || c < 0 || a >= nx || c >= nz ? 0 : grid[c * nx + a];
    const v = (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fz) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fz;
    return smooth((v - 18) / 30);
  };
}

/** What placement needs to know about the chunk and its surroundings. */
export interface FurnitureContext {
  /** Chunk bounds: a spot belongs to the chunk it stands in. */
  x0: number; z0: number; x1: number; z1: number;
  street: StreetContext;
  /** Building density, 0 open land … 1 dense town (`urbanWeight`). */
  urban: (x: number, z: number) => number;
  /** Old-town weight (`oldTownWeight`). */
  oldTown: (x: number, z: number) => number;
  /** Mapped land cover at a point (an AreaKind). */
  cover: (x: number, z: number) => number;
  /** Within `margin` of the ridden road's bed (see the terrain worker). */
  nearRide: (x: number, z: number, margin: number) => boolean;
  /** The ridden road nearest (x, z) within `reach`: its centre-line point, unit direction (the
   *  way the route runs), asphalt half width, distance and how much it is a cycle track (0–1). */
  ride: (x: number, z: number, reach: number) => { x: number; z: number; dx: number; dz: number; half: number; d: number; cycle?: number } | null;
  /** Things already standing (lamps, trees): [x, z, radius] triples. */
  taken: number[];
  /** Street lamps already standing: [x, z] pairs (lanterns keep LIGHT_GAP from them). */
  lamps: number[];
  /** The chunk's ground (for the riverside's quays; a flat default when absent). */
  height?: (x: number, z: number) => number;
  /** A city street (`streetLights.cityTest`), not a village's or a suburb of houses; all city when absent. */
  city?: (x: number, z: number) => boolean;
}

/**
 * A lamp's style from where it stands: a historic lantern in the old town, the square-post arm
 * lamp along town water (the promenade) and on a city's side streets, the curved-arm lamp on a
 * city's main streets (trunk to tertiary, or the ride where it is that wide), the tapered concrete
 * pole ("bandera") in villages and suburbs of houses.
 */
export function lampStyle(field: WorldField, ctx: FurnitureContext, x: number, z: number): "lamp" | "lampCurved" | "lantern" | "bandera" {
  if (ctx.oldTown(x, z) > OLD_TOWN) return "lantern";
  // Promenades by town water: the square-post arm lamp (as the reference quay).
  if (field.shoreEdge(x, z, QUAY_LIGHT) < QUAY_LIGHT) return "lamp";
  if (ctx.city && !ctx.city(x, z)) return "bandera";
  let best = Infinity, main = false;
  for (const line of field.streetsIn(x - 12, z - 12, x + 12, z + 12)) {
    if (!isCarriageway(line)) continue;
    const d = distanceTo(line, x, z) - line.width / 2;
    if (d < best) { best = d; main = isMain(line); }
  }
  const ride = ctx.ride(x, z, 12);
  if (ride && ride.d - ride.half < best) main = ride.half >= MAIN_RIDE_HALF;
  return main ? "lampCurved" : "lamp";
}

/** Distance from (x, z) to a line's centre. */
export function distanceTo(line: StreetLine, x: number, z: number): number {
  let best = Infinity;
  for (let i = 1; i < line.x.length; i++) {
    const ax = line.x[i - 1], az = line.z[i - 1], dx = line.x[i] - ax, dz = line.z[i] - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
  }
  return best;
}

/** A point `s` metres along a line from one end (0: its first point, 1: its last), with the unit tangent pointing on along it. */
export function along(line: StreetLine, s: number, fromEnd: 0 | 1): { x: number; z: number; tx: number; tz: number } {
  const n = line.x.length;
  for (let k = 1, run = 0; k < n; k++) {
    const i = fromEnd ? n - k : k - 1, j = fromEnd ? n - k - 1 : k, dx = line.x[j] - line.x[i], dz = line.z[j] - line.z[i], len = Math.hypot(dx, dz);
    if (run + len >= s || k === n - 1) { const t = len > 1e-6 ? Math.min(1, (s - run) / len) : 0; return { x: line.x[i] + dx * t, z: line.z[i] + dz * t, tx: dx / (len || 1), tz: dz / (len || 1) }; }
    run += len;
  }
  return { x: line.x[0], z: line.z[0], tx: 1, tz: 0 };
}

/** Stations every `every(k)` metres along a line (the k-th spacing), from a hashed phase: point,
 *  unit tangent, the sample before it and the station's index. Stable per line, whichever chunk asks. */
function stations(line: StreetLine, first: number, every: (k: number) => number, visit: (x: number, z: number, tx: number, tz: number, k: number, i: number) => void) {
  let next = first, k = 0;
  for (let i = 1, d = 0; i < line.x.length; i++) {
    const dx = line.x[i] - line.x[i - 1], dz = line.z[i] - line.z[i - 1], len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    while (next <= d + len) { const t = (next - d) / len; visit(line.x[i - 1] + dx * t, line.z[i - 1] + dz * t, dx / len, dz / len, k, t < .5 ? i - 1 : i); next += every(k++); }
    d += len;
  }
}

/** A junction's arm: where it leaves the junction, its unit direction (away from it), its kerb
 *  offset; whether it is the ride's, and whether traffic only leaves the junction along it (one way). */
interface Arm { x: number; z: number; ux: number; uz: number; kerb: number; ride?: true; exit?: true }
/** Whether traffic on a line runs toward its end `end` (0: its first point, 1: its last). */
const runsToward = (l: StreetLine, end: 0 | 1) => !l.oneway || (l.backward && l.lanes && l.backward >= l.lanes ? end === 0 : end === 1);
/** One arm per direction: the two halves of a dual carriageway are one; an arm traffic comes in
 *  along beats one it only leaves by, then the right-hand one (seen by traffic approaching), then
 *  (pieces of one street in line) the one starting farther out. */
function oneArmEach(arms: readonly Arm[]): Arm[] {
  const merged: Arm[] = [];
  for (const arm of arms) {
    const same = merged.findIndex(m => m.ux * arm.ux + m.uz * arm.uz > ARM_MERGE);
    if (same < 0) { merged.push(arm); continue; }
    const m = merged[same], dx = arm.x - m.x, dz = arm.z - m.z, side = dx * arm.uz - dz * arm.ux;
    if (!!m.exit !== !!arm.exit ? m.exit : Math.abs(side) > .5 ? side > 0 : dx * arm.ux + dz * arm.uz > 0) merged[same] = arm;
  }
  return merged;
}
/**
 * Junctions whose nodes lie within COMPLEX_JOIN of one another (a junction drawn as several nodes
 * joined by short links and slip lanes round islands) as one: its arms those leading out of it (an
 * arm running on to another of its nodes is a link inside it), one per direction.
 */
function junctionComplexes(junctions: readonly { x: number; z: number; arms: Arm[] }[]): { x: number; z: number; nodes: { x: number; z: number }[]; arms: Arm[] }[] {
  const group = junctions.map((_, i) => i), root = (i: number): number => group[i] === i ? i : (group[i] = root(group[i]));
  for (let a = 0; a < junctions.length; a++) for (let b = a + 1; b < junctions.length; b++) if (Math.hypot(junctions[a].x - junctions[b].x, junctions[a].z - junctions[b].z) < COMPLEX_JOIN) group[root(a)] = root(b);
  const out: { x: number; z: number; nodes: { x: number; z: number }[]; arms: Arm[] }[] = [];
  for (let i = 0; i < junctions.length; i++) {
    if (root(i) !== i) continue;
    const nodes = junctions.filter((_, k) => root(k) === i);
    const outward = nodes.flatMap(n => n.arms).filter(arm => !nodes.some(n => {
      const px = n.x - arm.x, pz = n.z - arm.z, ahead = px * arm.ux + pz * arm.uz;
      return ahead > LINK_MIN && ahead < COMPLEX_JOIN + JUNCTION_JOIN && Math.abs(px * arm.uz - pz * arm.ux) < LINK_SIDE;
    }));
    out.push({ x: nodes.reduce((a, n) => a + n.x, 0) / nodes.length, z: nodes.reduce((a, n) => a + n.z, 0) / nodes.length, nodes, arms: oneArmEach(outward) });
  }
  return out;
}

/** Ground already taken: discs in a hashed grid, so a free-spot test looks at its neighbourhood only. */
export class Room {
  private readonly cells = new Map<number, number[]>();
  private widest = 0;
  constructor(taken: readonly number[], private readonly cell = 8) { for (let i = 0; i < taken.length; i += 3) this.add(taken[i], taken[i + 1], taken[i + 2]); }
  private key(i: number, j: number) { return (i + 32768) * 65536 + (j + 32768); }
  add(x: number, z: number, r: number) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(z / this.cell));
    let list = this.cells.get(k); if (!list) this.cells.set(k, list = []);
    list.push(x, z, r); this.widest = Math.max(this.widest, r);
  }
  /** No disc within `r` of (x, z) (edge to edge). */
  free(x: number, z: number, r: number): boolean {
    const reach = r + this.widest, i0 = Math.floor((x - reach) / this.cell), i1 = Math.floor((x + reach) / this.cell), j0 = Math.floor((z - reach) / this.cell), j1 = Math.floor((z + reach) / this.cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const list = this.cells.get(this.key(i, j));
      if (list) for (let k = 0; k < list.length; k += 3) if (Math.hypot(list[k] - x, list[k + 1] - z) < r + list[k + 2]) return false;
    }
    return true;
  }
}

/**
 * Junctions of two main streets near the chunk: clusters of main-street ends (trunk to tertiary),
 * plus main streets passing straight through (the ridden ones among them, their arms marked), with three
 * or more distinct arms. Arms point away from the centre and carry their kerb offset.
 */
export function mainJunctions(field: WorldField, ctx: Pick<FurnitureContext, "x0" | "z0" | "x1" | "z1" | "street">, pad = 45): { x: number; z: number; arms: Arm[] }[] {
  const minX = ctx.x0 - pad, minZ = ctx.z0 - pad, maxX = ctx.x1 + pad, maxZ = ctx.z1 + pad;
  const lines = field.streetsIn(minX, minZ, maxX, maxZ).filter(isMain), ends: Arm[] = [], clusters: { x: number; z: number; ends: Arm[] }[] = [];
  for (const line of lines) {
    if (line.x.length < 2) continue;
    for (const end of [0, 1] as const) {
      const n = line.x.length, i = end ? n - 1 : 0, x = line.x[i], z = line.z[i];
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
      const p = along(line, 10, end), l = Math.hypot(p.x - x, p.z - z) || 1;
      ends.push({ x, z, ux: (p.x - x) / l, uz: (p.z - z) / l, kerb: streetSection(line, i, ctx.street).kerb, ...(line.ride ? { ride: true } as const : {}), ...(runsToward(line, end) ? {} : { exit: true } as const) });
    }
  }
  // In a fixed order, so every chunk that sees a junction clusters it the same way.
  ends.sort((a, b) => a.x - b.x || a.z - b.z);
  for (const arm of ends) {
    const near = clusters.find(c => Math.hypot(c.x - arm.x, c.z - arm.z) < JUNCTION_JOIN);
    if (near) { near.ends.push(arm); near.x += (arm.x - near.x) / near.ends.length; near.z += (arm.z - near.z) / near.ends.length; }
    else clusters.push({ x: arm.x, z: arm.z, ends: [arm] });
  }
  const out: { x: number; z: number; arms: Arm[] }[] = [];
  for (const c of clusters) {
    const arms = [...c.ends];
    // Main streets running straight through the junction add both directions.
    for (const line of lines) {
      const r = line.width / 2 + 3;
      if (c.x < line.box.minX - r || c.x > line.box.maxX + r || c.z < line.box.minZ - r || c.z > line.box.maxZ + r) continue;
      if (c.ends.some(e => Math.hypot(e.x - line.x[0], e.z - line.z[0]) < .01 || Math.hypot(e.x - line.x[line.x.length - 1], e.z - line.z[line.z.length - 1]) < .01)) continue;
      // At the foot of the perpendicular from the centre (the nearest point of the line).
      let best: { d: number; x: number; z: number; ux: number; uz: number; i: number } | null = null;
      for (let i = 1; i < line.x.length; i++) {
        const ax = line.x[i - 1], az = line.z[i - 1], dx = line.x[i] - ax, dz = line.z[i] - az, l2 = dx * dx + dz * dz, l = Math.sqrt(l2);
        if (l < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((c.x - ax) * dx + (c.z - az) * dz) / l2)), px = ax + dx * t, pz = az + dz * t, d = Math.hypot(px - c.x, pz - c.z);
        if (d <= r && (!best || d < best.d)) best = { d, x: px, z: pz, ux: dx / l, uz: dz / l, i: t < .5 ? i - 1 : i };
      }
      if (best) {
        // Traffic comes in against the line's way along the arm pointing with it, and with it along the other.
        const kerb = streetSection(line, best.i, ctx.street).kerb, ride = line.ride ? { ride: true } as const : {};
        arms.push({ x: best.x, z: best.z, ux: best.ux, uz: best.uz, kerb, ...ride, ...(runsToward(line, 0) ? {} : { exit: true } as const) }, { x: best.x, z: best.z, ux: -best.ux, uz: -best.uz, kerb, ...ride, ...(runsToward(line, 1) ? {} : { exit: true } as const) });
      }
    }
    const merged = oneArmEach(arms);
    if (merged.length >= 3) out.push({ x: c.x, z: c.z, arms: merged });
  }
  return out;
}

/**
 * The areas of junctions drawn as several nodes (links and slip lanes round islands) near a chunk:
 * each the convex hull of its nodes grown by AREA_GROW, as [x, z, …] rings. Nothing tall stands
 * inside one: no signal, no lamp.
 */
export function junctionAreas(field: WorldField, ctx: Pick<FurnitureContext, "x0" | "z0" | "x1" | "z1" | "street">): number[][] {
  const out: number[][] = [];
  for (const j of junctionComplexes(mainJunctions(field, ctx))) {
    if (j.nodes.length < 2) continue;
    // The nodes and the links between them (main streets with both ends at its nodes: slip lanes
    // round islands), each point grown outward from the middle; gift wrapping round them.
    const at = (x: number, z: number) => j.nodes.some(n => Math.hypot(n.x - x, n.z - z) < JUNCTION_JOIN), raw: [number, number][] = j.nodes.map(n => [n.x, n.z]);
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const n of j.nodes) { minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x); minZ = Math.min(minZ, n.z); maxZ = Math.max(maxZ, n.z); }
    for (const line of field.streetsIn(minX - JUNCTION_JOIN, minZ - JUNCTION_JOIN, maxX + JUNCTION_JOIN, maxZ + JUNCTION_JOIN)) {
      const n = line.x.length;
      if (isMain(line) && n >= 2 && at(line.x[0], line.z[0]) && at(line.x[n - 1], line.z[n - 1])) for (let i = 0; i < n; i++) raw.push([line.x[i], line.z[i]]);
    }
    const cx = raw.reduce((a, p) => a + p[0], 0) / raw.length, cz = raw.reduce((a, p) => a + p[1], 0) / raw.length;
    const pts = raw.map(([x, z]) => { const dx = x - cx, dz = z - cz, l = Math.hypot(dx, dz) || 1; return [x + dx / l * AREA_GROW, z + dz / l * AREA_GROW] as [number, number]; });
    if (pts.length === 2) { const [a, b] = pts, dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l * AREA_GROW, nz = dx / l * AREA_GROW; out.push([a[0] + nx, a[1] + nz, b[0] + nx, b[1] + nz, b[0] - nx, b[1] - nz, a[0] - nx, a[1] - nz]); continue; }
    const hull: [number, number][] = [], start = pts.reduce((m, p) => p[0] < m[0] || (p[0] === m[0] && p[1] < m[1]) ? p : m);
    for (let p = start, guard = 0; guard <= pts.length; guard++) {
      hull.push(p);
      let q = pts[0] === p ? pts[1] : pts[0];
      for (const r of pts) if (r !== p && ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]) < 0)) q = r;
      if (q === start) break;
      p = q;
    }
    out.push(hull.flat());
  }
  return out;
}
/** Inside a convex ring [x, z, …] (either winding). */
export function insideConvex(ring: readonly number[], x: number, z: number): boolean {
  let sign = 0;
  for (let i = 0, n = ring.length / 2; i < n; i++) {
    const ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[(i + 1) % n * 2], bz = ring[(i + 1) % n * 2 + 1], c = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    if (c === 0) continue;
    if (sign === 0) sign = Math.sign(c); else if (Math.sign(c) !== sign) return false;
  }
  return true;
}

/**
 * Street furniture for one chunk. Lamps (already placed) are restyled by `lampStyle`; the rest:
 * - traffic signals at junctions of two main streets in dense town, one per arm on the kerb to
 *   the right of the approaching traffic, just past the corner (so one per corner), never mid-block,
 *   with a short guard railing on along the kerb on wide streets;
 * - a direction sign on the ride's approach to some of those junctions (a handful on a ride);
 * - a crossing sign on each side of every zebra on a main street, facing the traffic on that
 *   side, except near signalled junctions;
 * - benches (every other one with a bin) beside paths in parks and along pedestrian streets,
 *   26–38 m apart, never on a carriageway or a path;
 * - lanterns along pedestrian streets, and trees in square planters along wide ones;
 * - promenades (a path or the ride along town water), on the water side every 32 m: a lamp, a
 *   tree, a bench facing the water, a tree; on a quay in one line 2 m out (planters, block
 *   benches), on a grass bank with the trees in the ground;
 * - bollards across the mouth of a pedestrian street where it leaves a street's sidewalk, with a
 *   planter or a pair of stone cubes on either side;
 * - square posts at the street entrances of cycle tracks and shared paths, and along a cycle
 *   track's verge toward a street;
 * - bollards along the kerb before some shop blocks (and blocks in dense town), and a bike rack
 *   before a few shops.
 * Nothing stands on a carriageway (junction interiors, driveways), on a crossing's landing, on or
 * beside the ridden road, in a building or in water.
 */
export function streetFurniture(field: WorldField, ctx: FurnitureContext): FurnitureSpots {
  const out: FurnitureSpots = {}, { x0, z0, x1, z1, street } = ctx;
  const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
  const near = (x: number, z: number, pad: number) => x >= x0 - pad && x < x1 + pad && z >= z0 - pad && z < z1 + pad;
  const room = new Room(ctx.taken), free = (x: number, z: number, r: number) => room.free(x, z, r);
  const put = (kind: FurnitureKind, x: number, z: number, yaw: number, r: number, y = NaN) => { (out[kind] ??= []).push(x, z, yaw, y); room.add(x, z, r); };
  const lights = new Room(ctx.lamps.flatMap((v, i) => i % 2 ? [v, LIGHT_GAP / 2] : [v]), LIGHT_GAP);
  const light = (x: number, z: number, yaw: number) => { if (lights.free(x, z, LIGHT_GAP / 2) && free(x, z, .4)) { put("lantern", x, z, yaw, .4); lights.add(x, z, LIGHT_GAP / 2); } };
  // Crossing landings near the chunk: centre, unit vector along the street, how far the landing
  // reaches across it (the carriageway and the sidewalks either side).
  const landings: { x: number; z: number; ux: number; uz: number; across: number }[] = [];
  for (const line of field.streetsIn(x0 - 12, z0 - 12, x1 + 12, z1 + 12)) for (const c of field.crossingSites(line, street)) if (near(c.x, c.z, 12)) landings.push({ ...c, across: line.width / 2 + LANDING_BEYOND });
  const onLanding = (x: number, z: number, r: number) => landings.some(l => { const px = x - l.x, pz = z - l.z; return Math.abs(px * l.ux + pz * l.uz) < LANDING_ALONG + r && Math.abs(-px * l.uz + pz * l.ux) < l.across + r; });
  // On the pavement: off every carriageway (junction interiors, driveways) and the ride, off crossing
  // landings, out of buildings and water.
  const cycleTracks = field.streetsIn(x0 - 6, z0 - 6, x1 + 6, z1 + 6).filter(l => l.kind === RoadKind.Cycleway && !l.bridge);
  const onCycleTrack = (x: number, z: number) => cycleTracks.some(l => x > l.box.minX - 4 && x < l.box.maxX + 4 && z > l.box.minZ - 4 && z < l.box.maxZ + 4 && distanceTo(l, x, z) < Math.max(l.width / 2, CYCLE_HALF_MIN) + .25);
  const pavement = (x: number, z: number, kerb = .3, onPath = false) => field.carriagewayEdge(x, z, 4) > kerb && !ctx.nearRide(x, z, kerb) && (onPath || !onCycleTrack(x, z)) && !field.inBuilding(x, z) && field.waterLevelAt(x, z) === undefined && !onLanding(x, z, kerb * .5);
  // A plain stretch of sidewalk, not a corner or a drive: from its middle, no carriageway is nearer than the kerb.
  const plainWalk = (x: number, z: number, nx: number, nz: number, setback: number, walk: number) => { const m = walk / 2 - setback; return field.carriagewayEdge(x + nx * m, z + nz * m, walk) > walk / 2 - .35; };

  // ─── traffic signals and direction signs ───
  const signalled: { x: number; z: number }[] = [], heads: { x: number; z: number; ux: number; uz: number }[] = [], areas = junctionAreas(field, ctx);
  for (const j of junctionComplexes(mainJunctions(field, ctx))) {
    if (ctx.urban(j.x, j.z) < SIGNAL_URBAN || !street.town(j.x, j.z)) continue;
    signalled.push(...j.nodes);
    if (!near(j.x, j.z, CORNER_REACH + COMPLEX_JOIN)) continue;
    for (const arm of j.arms) {
      // Traffic only leaving by it: no signal.
      if (arm.exit) continue;
      // Out along the arm to the corner: the first point where the kerb to the right of the
      // approach (traffic drives on the right) is clear of every other arm's carriageway: the
      // approach's stop line.
      const rx = arm.uz, rz = -arm.ux, kerb = arm.kerb + SIGNAL_SETBACK;
      for (let t = 3, tries = 0; t <= CORNER_REACH && tries < 24; t += .5) {
        const x = arm.x + arm.ux * t + rx * kerb, z = arm.z + arm.uz * t + rz * kerb;
        if (j.arms.some(b => {
          if (b === arm) return false;
          const px = x - b.x, pz = z - b.z, s = Math.max(0, px * b.ux + pz * b.uz);
          return Math.hypot(px - b.ux * s, pz - b.uz * s) < b.kerb + .6;
        })) continue;
        // Past the corner; a spot on another carriageway, in a wall or taken, on a median or an
        // island narrower than SIGNAL_ISLAND or ringed by carriageways (inside the junction),
        // moves on along the kerb.
        if (!pavement(x, z, .35) || !(inChunk(x, z) ? free(x, z, .35) : true)) { tries++; continue; }
        if (rayToCarriageway(field, x, z, rx, rz, OUTER_KERB) < OUTER_KERB || areas.some(a => insideConvex(a, x, z))) { tries++; continue; }
        const island = islandAt(field, x, z, JUNCTION_INSIDE);
        if (island.width < SIGNAL_ISLAND || island.enclosed) { tries++; continue; }
        // One head per approach: none where one (of this junction or a neighbouring node of the
        // same crossing) already faces this traffic.
        if (heads.some(h => h.ux * arm.ux + h.uz * arm.uz > ARM_MERGE && Math.hypot(h.x - x, h.z - z) < SIGNAL_SAME)) break;
        heads.push({ x, z, ux: arm.ux, uz: arm.uz });
        if (!inChunk(x, z)) break;
        put("signal", x, z, facing(arm.ux, arm.uz), .5);
        // On wide streets a guard railing runs on along the kerb behind the signal, so people
        // cross at the crossing, not across the junction mouth.
        if (arm.kerb >= RAIL_KERB) for (let k = 0; k < RAIL_PANELS; k++) {
          const d = t + 1 + RAIL_PANEL * (k + .5), px = arm.x + arm.ux * d + rx * (arm.kerb + RAIL_SETBACK), pz = arm.z + arm.uz * d + rz * (arm.kerb + RAIL_SETBACK);
          const ends = [-.5, .5].map(e => [px + arm.ux * e * RAIL_PANEL, pz + arm.uz * e * RAIL_PANEL] as const);
          if (!inChunk(px, pz) || !ends.every(([ex, ez]) => pavement(ex, ez, .25) && plainWalk(ex, ez, rx, rz, RAIL_SETBACK, SIDEWALK_WIDTH[RoadKind.Tertiary]!)) || !free(px, pz, .4)) break;
          put("railing", px, pz, facing(-rx, -rz), .4);
        }
        break;
      }
    }
    // A direction sign where the ride approaches (on the arm it comes in along), before the signal.
    const ride = ctx.ride(j.x, j.z, 16), come = ride && j.arms.find(a => a.ride && a.ux * ride.dx + a.uz * ride.dz < 0);
    if (come && hash(Math.round(j.x), Math.round(j.z)) < DIRECTION_SHARE) {
      const rx = come.uz, rz = -come.ux, x = come.x + come.ux * DIRECTION_BACK + rx * (come.kerb + SIGN_SETBACK), z = come.z + come.uz * DIRECTION_BACK + rz * (come.kerb + SIGN_SETBACK);
      if (inChunk(x, z) && pavement(x, z, .4) && free(x, z, .5)) put("directionSign", x, z, facing(come.ux, come.uz), .5);
    }
  }

  // ─── crossing signs ───
  for (const line of field.streetsIn(x0 - 8, z0 - 8, x1 + 8, z1 + 8)) {
    if (!isMain(line)) continue;
    for (const c of field.crossingSites(line, street)) {
      if (!near(c.x, c.z, 8) || signalled.some(j => Math.hypot(j.x - c.x, j.z - c.z) < SIGNAL_QUIET)) continue;
      const kerb = sectionNear(line, c.x, c.z, street).kerb + SIGN_SETBACK;
      for (const side of [1, -1]) {
        // The sign stands at the kerb beside the zebra's outer edge (the junction side is corner
        // and crossing street), facing the traffic on its side of the street.
        const vx = -c.uz * side, vz = c.ux * side, x = c.x - c.ux * (LANDING_ALONG + .4) + vx * kerb, z = c.z - c.uz * (LANDING_ALONG + .4) + vz * kerb;
        const dx = vz, dz = -vx;
        if (inChunk(x, z) && pavement(x, z) && free(x, z, .3)) put("crossingSign", x, z, facing(-dx, -dz), .4);
      }
    }
  }

  // ─── benches, bins and lanterns along paths, pedestrian streets and promenades ───
  const bench = (x: number, z: number, fx: number, fz: number, tx: number, tz: number, withBin: boolean, block = false) => {
    // The whole seat on open ground, its ends and the ground in front of it clear too.
    for (const e of [-1, 0, 1]) if (field.inBuilding(x + tx * e, z + tz * e) || field.roadEdge(x + tx * e, z + tz * e, 4) < .15 || field.carriagewayEdge(x + tx * e, z + tz * e, 4) < .6) return false;
    if (!inChunk(x, z) || ctx.nearRide(x, z, 1) || field.waterLevelAt(x, z) !== undefined || field.waterLevelAt(x + fx * .7, z + fz * .7) !== undefined || field.streamEdge(x, z, 3) < 1 || onLanding(x, z, .6) || !free(x, z, 1)) return false;
    put(block ? "benchBlock" : "bench", x, z, facing(fx, fz), .95);
    const bx = x + tx * 1.45, bz = z + tz * 1.45;
    if (withBin && inChunk(bx, bz) && !field.inBuilding(bx, bz) && field.roadEdge(bx, bz, 4) > .1 && field.carriagewayEdge(bx, bz, 4) > .6 && !ctx.nearRide(bx, bz, 1) && free(bx, bz, .3)) put("bin", bx, bz, facing(fx, fz), .35);
    return true;
  };
  // A path along water with town behind it is a promenade: which side the water lies on (0 when
  // it is not one).
  const waterSide = (px: number, pz: number, tx: number, tz: number, off: number) => {
    if (!field.waterIn(px - PROMENADE, pz - PROMENADE, px + PROMENADE, pz + PROMENADE).length) return 0;
    const left = field.shoreEdge(px - tz * off, pz + tx * off, PROMENADE), right = field.shoreEdge(px + tz * off, pz - tx * off, PROMENADE);
    if (Math.min(left, right) >= PROMENADE) return 0;
    const side = left < right ? 1 : -1, ix = px + tz * side * PROMENADE_TOWN, iz = pz - tx * side * PROMENADE_TOWN;
    return street.town(px, pz) || ctx.urban(px, pz) > .1 || street.town(ix, iz) || ctx.urban(ix, iz) > .3 ? side : 0;
  };
  const walks = field.streetsIn(x0 - 6, z0 - 6, x1 + 6, z1 + 6).filter(l => !l.bridge && !l.rail && !l.unpaved && l.x.length >= 2 && l.kind >= RoadKind.Path && l.kind <= RoadKind.Pedestrian);
  for (const line of walks) {
    const pedestrian = line.kind === RoadKind.Pedestrian, walk = line.kind === RoadKind.Footway || line.kind === RoadKind.Path;
    const half = Math.max(line.width / 2, PATH_EDGE_MIN), seed = Math.round(line.x[0] * 7) ^ Math.round(line.z[0] * 13);
    // Stations of the whole line (so the rhythm is the same from every chunk); work only near this one.
    if (pedestrian || walk) stations(line, hash(seed, 1) * BENCH_MAX, k => BENCH_MIN + hash(seed, k + 2) * (BENCH_MAX - BENCH_MIN), (px, pz, tx, tz, k) => {
      if (!near(px, pz, 4)) return;
      // Park paths and pedestrian streets: either side, facing the path (promenades are furnished below).
      if (walk && waterSide(px, pz, tx, tz, half + .75)) return;
      const side = hash(seed, k + 101) < .5 ? 1 : -1, nx = -tz * side, nz = tx * side, x = px + nx * (half + .75), z = pz + nz * (half + .75);
      if (!inChunk(x, z)) return;
      // Away from traffic; park benches in the park; pedestrian streets in town.
      if (walk ? field.carriagewayEdge(x, z, BENCH_TRAFFIC + 2) < BENCH_TRAFFIC || ctx.cover(x, z) !== AreaKind.Park || !(street.town(x, z) || ctx.urban(x, z) > .05) : !street.town(x, z)) return;
      // Room behind the seat: no wall within a metre.
      if (field.inBuilding(x + nx, z + nz)) return;
      bench(x, z, -nx, -nz, tx, tz, k % 2 === 0);
    });
    // Pedestrian streets: lanterns on alternate sides at the edges and, on wide ones, trees in
    // planters half-way between them, on the other side.
    if (pedestrian) stations(line, hash(seed, 3) * LANTERN_SPACING, () => LANTERN_SPACING / 2, (px, pz, tx, tz, k) => {
      if (!near(px, pz, 4)) return;
      const side = (k >> 1) % 2 ? 1 : -1;
      if (k % 2 === 0) {
        const x = px - tz * side * (half + .45), z = pz + tx * side * (half + .45);
        if (inChunk(x, z) && street.town(x, z) && pavement(x, z, .6) && !field.inBuilding(x - tz * side * .6, z + tx * side * .6)) light(x, z, facing(tz * side, -tx * side));
      } else if (half >= PLANTER_STREET / 2) {
        const x = px + tz * side * (half - 1.1), z = pz - tx * side * (half - 1.1);
        if (inChunk(x, z) && street.town(x, z) && pavement(x, z, .9, true) && !field.inBuilding(x + tz * side * 1.2, z - tx * side * 1.2) && free(x, z, .85)) put("planterTree", x, z, facing(tz * side, -tx * side), .85);
      }
    });
  }
  // Quay promenades (the riverside's paved band from the path to the parapet): the reference
  // promenade's line PROMENADE_LINE in from the parapet, on the slabs, in the pillars' rhythm: a
  // tree in a square planter mid-way between two pillars and, before the pillars in turn, a square
  // arm lamp (its arm over the promenade) and a block bench facing the water (a bin by every other
  // one). Never on a path through the parapet, before a pier or landing stage, on the ride.
  const quayRuns = field.riverside.quays(x0, z0, x1, z1, ctx.height ?? (() => 0), street, ctx.nearRide);
  const quayAt = (run: QuaySample[], s: number) => {
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1], b = run[i];
      if (s < a.s || s > b.s) continue;
      const t = (s - a.s) / (b.s - a.s || 1), l = Math.hypot(a.nx + (b.nx - a.nx) * t, a.nz + (b.nz - a.nz) * t) || 1, fa = parapetFace(a);
      return { px: a.px + (b.px - a.px) * t, pz: a.pz + (b.pz - a.pz) * t, nx: (a.nx + (b.nx - a.nx) * t) / l, nz: (a.nz + (b.nz - a.nz) * t) / l, y: a.y + (b.y - a.y) * t, face: fa + (parapetFace(b) - fa) * t, inner: Math.min(a.inner, b.inner) };
    }
    return null;
  };
  const QUAY_ITEM: Partial<Record<FurnitureKind, { across: number; along: number; r: number }>> = { planterTree: { across: .6, along: .6, r: .85 }, benchBlock: { across: .25, along: .9, r: .95 }, lamp: { across: .2, along: .2, r: .4 } };
  const quaySpot = (run: QuaySample[], s: number, kind: FurnitureKind, withBin = false) => {
    const q = quayAt(run, s), size = QUAY_ITEM[kind]!;
    if (!q) return;
    // On the slabs: PROMENADE_LINE in from the parapet, or the middle of a narrower band.
    let d = q.face + PROMENADE_LINE;
    if (d + size.across > q.inner - .2) { if (q.inner - q.face < 2 * size.across + .6) return; d = (q.face + q.inner) / 2; }
    const x = q.px + q.nx * d, z = q.pz + q.nz * d, tx = -q.nz, tz = q.nx;
    if (!inChunk(x, z) || !free(x, z, size.r)) return;
    for (const e of [-size.along, 0, size.along]) {
      const ex = x + tx * e, ez = z + tz * e;
      if (field.roadEdge(ex, ez, 3) < .3 || field.carriagewayEdge(ex, ez, 3) < .5 || ctx.nearRide(ex, ez, .5) || field.inBuilding(ex, ez) || onLanding(ex, ez, .3)) return;
    }
    // The way to an opening in the parapet stays clear: a path through it, a pier or landing stage beyond it.
    for (const e of [-2.5, 0, 2.5]) {
      const wx = q.px + q.nx * q.face + tx * e, wz = q.pz + q.nz * q.face + tz * e;
      if (field.roadEdge(wx - q.nx * .3, wz - q.nz * .3, 3) < .3 || field.riverside.pierAt(wx - q.nx * 1.5, wz - q.nz * 1.5)) return;
    }
    if (kind === "lamp") { if (!lights.free(x, z, LIGHT_GAP / 2)) return; lights.add(x, z, LIGHT_GAP / 2); }
    put(kind, x, z, kind === "lamp" ? facing(q.nx, q.nz) : facing(-q.nx, -q.nz), size.r, q.y);
    // The bin beside the bench: the same distance in from the parapet, on the deck where it stands.
    const qb = withBin ? quayAt(run, s + 1.45) : null, db = qb ? qb.face + (d - q.face) : 0;
    if (qb && db + .25 < qb.inner - .2) {
      const bx = qb.px + qb.nx * db, bz = qb.pz + qb.nz * db;
      if (inChunk(bx, bz) && field.roadEdge(bx, bz, 3) > .3 && !ctx.nearRide(bx, bz, .5) && free(bx, bz, .3)) put("bin", bx, bz, facing(-qb.nx, -qb.nz), .35, qb.y);
    }
  };
  for (const run of quayRuns) for (let i = 1; i < run.length; i++) {
    const a = run[i - 1], b = run[i], k = Math.floor(b.s / QUAY_PILLAR);
    if (Math.floor(a.s / QUAY_PILLAR) === k) continue;
    quaySpot(run, b.s, k % 2 ? "benchBlock" : "lamp", k % 4 === 1);
    quaySpot(run, b.s + QUAY_PILLAR / 2, "planterTree");
  }

  // Promenades: along a path (or the ridden street) by town water, on its water side, QUAY_EVERY / 4 apart:
  // a lamp, a tree, a bench, a tree. On a quay (paved town ground, or a town path close enough to
  // the water for a quay wall) all stand in one line PROMENADE_LINE out: trees in square planters,
  // concrete block benches. On a grass bank the lamp and a timber bench stand at the path, the
  // trees grow in the ground further back. Every spot on dry land, clear of the quay wall line.
  const benchRhythm = new Room([], 16), treeRhythm = new Room([], 8);
  const riddenStreets = field.streetsIn(x0 - 6, z0 - 6, x1 + 6, z1 + 6).filter(l => l.ride && !l.bridge && !l.rail && l.x.length >= 2 && !walks.includes(l));
  for (const line of [...walks.filter(l => l.kind !== RoadKind.Pedestrian), ...riddenStreets]) {
    const half = Math.max(line.width / 2, PATH_EDGE_MIN), seed = Math.round(line.x[0] * 3) ^ Math.round(line.z[0] * 17);
    stations(line, hash(seed, 5) * QUAY_EVERY, () => QUAY_EVERY / 4, (px, pz, tx, tz, k, i) => {
      if (!near(px, pz, 6)) return;
      const edge = line.kind < RoadKind.Path ? streetSection(line, i, street).kerb : half, water = waterSide(px, pz, tx, tz, edge + 1);
      if (!water) return;
      const nx = -tz * water, nz = tx * water, at = (d: number) => [px + nx * (edge + d), pz + nz * (edge + d)] as const;
      // Only the waterfront path: no other path or street between it and the water.
      for (let d = edge + 2.5, shore = field.shoreEdge(px, pz, PROMENADE) - 1; d < shore; d += 2) if (field.roadEdge(px + nx * d, pz + nz * d, 2) < -.3 || ctx.nearRide(px + nx * d, pz + nz * d, 0)) return;
      const dry = (x: number, z: number, r: number) => field.waterLevelAt(x + nx * r, z + nz * r) === undefined && field.shoreEdge(x, z, QUAY_WALL + r + .5) > QUAY_WALL + r;
      const [qx, qz] = at(PROMENADE_LINE), quay = PAVED.has(ctx.cover(qx, qz)) || field.shoreEdge(qx, qz, QUAY_REACH) < QUAY_REACH && (street.town(qx, qz) || ctx.urban(qx, qz) > .1);
      // A riverside quay's promenade is furnished above, in its pillars' rhythm.
      if (field.riverside.quayEdge(qx, qz, 6) < 3 || field.riverside.quayEdge(...at(.6), 6) < 1) return;
      const phase = k % 4;
      if (phase === 0) {
        // The promenade lamp (square post, arm over the path).
        const [x, z] = at(quay ? PROMENADE_LINE : .6);
        if (inChunk(x, z) && pavement(x, z, .4) && dry(x, z, .3) && field.roadEdge(x, z, 4) > -.35 && lights.free(x, z, LIGHT_GAP / 2) && free(x, z, .4)) { put("lamp", x, z, facing(-nx, -nz), .4); lights.add(x, z, LIGHT_GAP / 2); }
      } else if (phase === 2) {
        // Two promenade paths side by side share one rhythm of benches (and of trees).
        const [x, z] = at(quay ? PROMENADE_LINE : 1.1);
        if (dry(x, z, 1) && benchRhythm.free(x, z, QUAY_EVERY / 4) && bench(x, z, nx, nz, tx, tz, k % 8 === 2, quay)) benchRhythm.add(x, z, QUAY_EVERY / 4);
      } else {
        const [x, z] = at(quay ? PROMENADE_LINE : 2.6);
        if (!inChunk(x, z) || !treeRhythm.free(x, z, QUAY_EVERY / 8) || !dry(x, z, quay ? .8 : 1.8) || field.roadEdge(x, z, 4) < (quay ? .75 : 1.6) || !pavement(x, z, quay ? 1.2 : 2)) return;
        if (quay ? free(x, z, .85) : free(x, z, 2.5)) { put(quay ? "planterTree" : "broadleaf", x, z, facing(-nx, -nz), quay ? .85 : 1.3); treeRhythm.add(x, z, QUAY_EVERY / 8); }
      }
    });
  }

  // ─── posts along cycle tracks beside a street ───
  // Where a cycle track (ridden or not) runs beside a street with a verge between
  // them, square posts line the track's street side every POST_EVERY, so cars cannot drive or
  // park onto the verge and track; not where a boulevard's median hedge (`medians`) already does.
  for (const line of cycleTracks) {
    const seed = Math.round(line.x[0] * 11) ^ Math.round(line.z[0] * 3);
    stations(line, hash(seed, 9) * POST_EVERY, () => POST_EVERY, (px, pz, tx, tz) => {
      if (!near(px, pz, 2) || !(street.town(px, pz) || ctx.urban(px, pz) > .1)) return;
      const edge = Math.max(line.width / 2, CYCLE_HALF_MIN);
      for (const side of [1, -1]) {
        const nx = -tz * side, nz = tx * side;
        let gap = -1;
        for (let d = edge + 1; d <= edge + POST_VERGE_MAX; d += 1) {
          const hx = px + nx * d, hz = pz + nz * d;
          if (field.inBuilding(hx, hz) || field.waterLevelAt(hx, hz) !== undefined || field.roadEdge(hx, hz, 2) < -.5 && field.carriagewayEdge(hx, hz, 2) >= 0) break;
          if (field.carriagewayEdge(hx, hz, 2) < 0) {
            const main = field.streetsIn(hx - 1, hz - 1, hx + 1, hz + 1).some(l => isMain(l) && l.kind <= RoadKind.Secondary && distanceTo(l, hx, hz) <= l.width / 2 + .3);
            gap = main && d - edge <= MEDIAN_MAX ? -1 : d - edge;
            break;
          }
        }
        if (gap < POST_VERGE_MIN) continue;
        const x = px + nx * (edge + POST_SETBACK), z = pz + nz * (edge + POST_SETBACK);
        if (inChunk(x, z) && pavement(x, z, .3) && free(x, z, .3)) put("post", x, z, facing(nx, nz), .2);
      }
    });
  }

  // ─── bollards at pedestrian-street mouths and path entrances; planters and stone cubes ───
  for (const line of field.streetsIn(x0 - 20, z0 - 20, x1 + 20, z1 + 20)) {
    if (line.bridge || line.unpaved || line.rail || line.x.length < 2) continue;
    const pedestrian = line.kind === RoadKind.Pedestrian;
    // Cycle tracks and wide shared paths: long enough to be a route, not a connector.
    if (!pedestrian && !((line.kind === RoadKind.Cycleway || line.kind === RoadKind.Footway || line.kind === RoadKind.Path) && line.width >= ENTRANCE_PATH)) continue;
    const n = line.x.length, half = Math.max(line.width / 2, PATH_EDGE_MIN);
    if (!pedestrian) { let length = 0; for (let i = 1; i < n && length < ENTRANCE_MIN_LENGTH; i++) length += Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]); if (length < ENTRANCE_MIN_LENGTH) continue; }
    for (const end of [0, 1] as const) {
      const ex = line.x[end ? n - 1 : 0], ez = line.z[end ? n - 1 : 0];
      if (!near(ex, ez, 20)) continue;
      // It opens onto a carriageway (or the ride) here.
      if (field.carriagewayEdge(ex, ez, 6) > 1 && !ctx.nearRide(ex, ez, 1)) continue;
      // The mouth: where it leaves the crossing street's sidewalk.
      let mouth: { x: number; z: number; tx: number; tz: number } | null = null;
      for (let s = 1; s < 16; s += .5) {
        const p = along(line, s, end);
        if (field.carriagewayEdge(p.x, p.z, 8) > MOUTH_SIDEWALK && !ctx.nearRide(p.x, p.z, MOUTH_SIDEWALK + .5)) { mouth = p; break; }
      }
      if (!mouth || !street.town(mouth.x, mouth.z)) continue;
      const vx = -mouth.tz, vz = mouth.tx;
      if (!pedestrian) {
        // One square post in the middle of the entrance: it stops cars, bikes pass either side.
        if (inChunk(mouth.x, mouth.z) && pavement(mouth.x, mouth.z, .4, true) && !ctx.nearRide(mouth.x, mouth.z, 1.5) && free(mouth.x, mouth.z, .3)) put("post", mouth.x, mouth.z, facing(mouth.tx, mouth.tz), .2);
        continue;
      }
      const count = Math.max(2, Math.floor(2 * half / BOLLARD_GAP) + 1), style = hash(Math.round(ex * 5), Math.round(ez * 5));
      for (let b = 0; b < count; b++) {
        const o = (b - (count - 1) / 2) * BOLLARD_GAP, x = mouth.x + vx * o, z = mouth.z + vz * o;
        if (inChunk(x, z) && pavement(x, z, .4, true) && free(x, z, .15)) put("bollard", x, z, facing(mouth.tx, mouth.tz), .2);
      }
      // Either side of the mouth: a planter, or a pair of stone cubes (as the reference's plaza edge).
      for (const side of [1, -1]) {
        const o = side * ((count - 1) / 2 * BOLLARD_GAP + 1.1), x = mouth.x + vx * o, z = mouth.z + vz * o;
        if (!inChunk(x, z) || !pavement(x, z, .8) || !free(x, z, .55)) continue;
        if (style < .55) put("planter", x, z, facing(mouth.tx, mouth.tz), .6);
        else {
          put("stoneCube", x, z, facing(mouth.tx, mouth.tz) + (hash(Math.round(x * 3), 7) - .5) * .3, .45);
          const cx = x + vx * side * .95 + mouth.tx * .2, cz = z + vz * side * .95 + mouth.tz * .2;
          if (inChunk(cx, cz) && pavement(cx, cz, .8) && free(cx, cz, .45)) put("stoneCube", cx, cz, facing(mouth.tx, mouth.tz) + (hash(Math.round(cx * 3), 7) - .5) * .4, .45);
        }
      }
    }
  }

  // ─── kerb bollards and bike racks in front of shops and blocks ───
  // Walk each town street's kerb (the ridden ones' too): where the building behind the sidewalk is a
  // shop block (or, in dense blocks, any block), a row of bollards KERB_BOLLARD_SETBACK behind the
  // kerb on some, between the street trees; and a bike rack before the middle of a few shop fronts.
  const fronts = new Map<WorldBuilding, ReturnType<WorldField["shopFront"]>>(), racks = new Map<WorldBuilding, { d: number; x: number; z: number; nx: number; nz: number }>();
  const shop = (b: WorldBuilding) => { if (!fronts.has(b)) fronts.set(b, field.shopFront(b)); return fronts.get(b); };
  const behind = (x: number, z: number, nx: number, nz: number) => { for (const d of [.8, 2.5, 5]) { const b = field.buildingAt(x + nx * d, z + nz * d); if (b) return b; } return null; };
  for (const line of field.streetsIn(x0 - 8, z0 - 8, x1 + 8, z1 + 8)) {
    if (line.bridge || line.rail || line.unpaved || line.kind < RoadKind.Primary || line.kind > RoadKind.Minor || line.x.length < 2) continue;
    const seed = Math.round(line.x[0] * 5) ^ Math.round(line.z[0] * 11);
    for (const side of [1, -1]) {
      // Kerb bollards come in rows: stations that qualify, in order (k), kept in runs of KERB_RUN or more.
      const row: { k: number; x: number; z: number; yaw: number }[] = [];
      stations(line, hash(seed, side) * KERB_BOLLARD_EVERY, () => KERB_BOLLARD_EVERY, (px, pz, tx, tz, k, i) => {
        if (!near(px, pz, KERB_BOLLARD_EVERY * KERB_RUN)) return;
        const { kerb, walk } = streetSection(line, i, street), nx = -tz * side, nz = tx * side;
        if (walk < RACK_SIDEWALK) return;
        const b = behind(px + nx * (kerb + walk), pz + nz * (kerb + walk), nx, nz), front = b && shop(b);
        if (!b || b.kind !== BuildingKind.Block) return;
        const kx = px + nx * kerb, kz = pz + nz * kerb;
        // A bike rack before a few shops: the kerb station nearest the middle of its shop front.
        if (front) {
          const dist = Math.hypot(kx + nx * walk - front.x, kz + nz * walk - front.z), best = racks.get(b);
          if (hash(b.seed, 61) < RACK_SHARE && dist < RACK_REACH && (!best || dist < best.d)) racks.set(b, { d: dist, x: kx + nx * RACK_SETBACK, z: kz + nz * RACK_SETBACK, nx, nz });
        }
        // Kerb bollards before some shop blocks (and some blocks in dense town), on wide
        // sidewalks, not at corners or drives.
        if (walk < KERB_WALK || hash(b.seed, 67) >= (front ? KERB_BOLLARD_SHARE : ctx.urban(px, pz) > KERB_BLOCKS_URBAN ? KERB_BLOCK_SHARE : 0)) return;
        const x = kx + nx * KERB_BOLLARD_SETBACK, z = kz + nz * KERB_BOLLARD_SETBACK;
        if (pavement(x, z, .3) && plainWalk(x, z, nx, nz, KERB_BOLLARD_SETBACK, walk) && free(x, z, .45)) row.push({ k, x, z, yaw: facing(-nx, -nz) });
      });
      // A lone bollard or a pair is no row: only unbroken runs of KERB_RUN free stations stand.
      for (let a = 0; a < row.length;) {
        let b = a + 1;
        while (b < row.length && row[b].k === row[b - 1].k + 1) b++;
        if (b - a >= KERB_RUN) for (let q = a; q < b; q++) { const r = row[q]; if (inChunk(r.x, r.z)) put("bollard", r.x, r.z, r.yaw, .2); }
        a = b;
      }
    }
  }
  for (const r of racks.values()) if (inChunk(r.x, r.z) && pavement(r.x, r.z, .5) && free(r.x, r.z, 1)) put("bikeRack", r.x, r.z, facing(r.nx, r.nz), 1);
  return out;
}
