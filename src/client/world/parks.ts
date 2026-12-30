// Parks and town lawns, by the rules a town's parks department follows (the target shots' lawns
// with trees along the walks, lamps and benches). Park land is a mapped park, or grass or open
// ground in town or at its edge (the lawns between a town's streets and its water). Its paths
// (paths, footways, cycle tracks with most of their length on park land, not sidewalks mapped
// beside a street) are joined into walks, each running on through a joint the way it goes on the
// ground (strokes: the most nearly straight pairs of arms joined), so the rhythm runs on along a
// walk however the map splits it:
// - a lamp every LAMP_EVERY on one side of every walk and one at each junction: the square-post
//   lamp, a lantern in the old town;
// - a bench with a bin every BENCH_MIN–BENCH_MAX beside walks on town lawns (mapped parks' paths
//   already get theirs from `streetFurniture`), and one at each junction of walks;
// - main walks (wide ones, cycle tracks, long ones) lined with trees ALLEE apart both sides, one
//   species per walk, the allée opening round junctions and ends; a sidewalk, cycle track or the
//   ride along a park's edge, one row on the lawn side;
// - a low bed of shrubs in two corners of some junctions, a pair flanking the entrance where a
//   main walk leaves a street;
// - trees out on the lawns, single or in clumps of one species, with open meadow between.
// Every spot on open park ground: off paths, streets and sidewalks, the ride, water, streams,
// buildings and quay promenades, clear of what already stands (and of each other). The walks are
// found once per route (the same in every chunk); spots come out as [x, z, yaw, y] per kind, y NaN
// (seated on the chunk's ground by the terrain worker). Worker-side and three.js-free.
import { AreaKind, RoadKind } from "@shared/routeWorld";
import { pathHalf, type StreetContext, type StreetLine, type WorldField } from "./worldField";
import { facing, type FurnitureContext, type FurnitureSpots } from "./streetFurniture";

export type ParkKind = "lamp" | "lantern" | "bench" | "bin" | "broadleaf" | "poplar" | "bush";
export type ParkSpots = Partial<Record<ParkKind, number[]>>;

const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
/** How wooded a lawn is at a point, 0–1: value noise over LAWN_PATCH cells, eased so about a third
 *  of the lawn is open meadow. */
function wooded(x: number, z: number): number {
  const u = x / LAWN_PATCH, v = z / LAWN_PATCH, i = Math.floor(u), k = Math.floor(v), fu = u - i, fv = v - k, su = fu * fu * (3 - 2 * fu), sv = fv * fv * (3 - 2 * fv);
  const n = (hash(i, k) * (1 - su) + hash(i + 1, k) * su) * (1 - sv) + (hash(i, k + 1) * (1 - su) + hash(i + 1, k + 1) * su) * sv;
  return Math.max(0, Math.min(1, (n - .3) / .45));
}

/** Lamps along walks: spacing, setback from the path's edge; no two lights closer than LIGHT_GAP (m). */
const LAMP_EVERY = 30, LAMP_SETBACK = .6, LIGHT_GAP = 12, OLD_TOWN = .5;
/** Benches beside town-lawn walks: spacing range and setback; a bin BIN_ALONG beside each (m). */
const BENCH_MIN = 60, BENCH_MAX = 80, BENCH_SETBACK = .75, BIN_ALONG = 1.45;
/** A junction bench: none if another bench stands within JUNCTION_QUIET (m). */
const JUNCTION_QUIET = 30;
/** A path with a street within SIDEWALK_REACH along most of it is a sidewalk, not a park path (m). */
const SIDEWALK_REACH = 7;
/** Allées: trees this far apart each side, this far beyond the path's edge; not within ALLEE_OPEN
 *  of a junction or a walk's end; on main walks: mapped at least MAIN_WIDTH wide, cycle tracks,
 *  or at least MAIN_LENGTH long (m). */
const ALLEE = 12, ALLEE_SETBACK = 2.6, ALLEE_OPEN = 9, MAIN_WIDTH = 3, MAIN_LENGTH = 90;
/** A park's edge: a sidewalk or cycle track beside a street with park land at least EDGE_DEPTH
 *  deep beyond its other side gets a row of trees there, as an allée's; where the ride runs on
 *  it, beyond the ride's bed (RIDE_BED past its asphalt) (m). */
const EDGE_DEPTH = 12, RIDE_BED = .5;
/** Along the ride: the row may stand up to RIDE_ACROSS further out (across its sidewalk), one
 *  species per RIDE_STRETCH of the route (m). */
const RIDE_ACROSS = 6, RIDE_STRETCH = 240;
/** The species planted, by share: the town's own trees (standing in its chunks already, so no
 *  extra draw), each walk, edge, clump or stretch of the ride one of them. */
const SPECIES: ParkKind[] = ["broadleaf", "broadleaf", "poplar", "broadleaf"];
/** Junction beds: three shrubs out along a corner's bisector JUNCTION_BED beyond the widest path's
 *  edge, at BED_SHARE of junctions, none within BED_QUIET of another; entrance shrubs ENTRANCE_IN
 *  along a main walk from the street at its end (a carriageway within ENTRANCE_STREET) (m). */
const JUNCTION_BED = 1.6, BED_SHARE = .5, BED_QUIET = 36, ENTRANCE_IN = 3, ENTRANCE_STREET = 2.5;
/** Lawn trees: a LAWN_CELL cell holds 1–LAWN_MAX trees within LAWN_REACH of a jittered point at a
 *  share up to LAWN_WOODED, by how wooded the lawn is there (a smooth noise over LAWN_PATCH cells,
 *  so clumps and open meadows; one species per patch); each at least LAWN_OPEN from any path,
 *  street or the ride and LAWN_SHORE from the water (m). */
const LAWN_CELL = 26, LAWN_PATCH = 90, LAWN_WOODED = .6, LAWN_MAX = 3, LAWN_REACH = 5, LAWN_OPEN = 3.5, LAWN_SHORE = 8;
/** Open ground counts as town lawn where town lies within TOWN_REACH (tested on a TOWN_CELL grid);
 *  park land is known on a PARK_CELL grid; a path is sampled every PATH_SAMPLE (m). */
const TOWN_CELL = 32, TOWN_REACH = 100, PARK_CELL = 8, PATH_SAMPLE = 16;
/** Walks run on through a joint into the arm turning less than STROKE_TURN (rad); an arm's
 *  direction is taken ARM along it (m). */
const STROKE_TURN = Math.PI / 5, ARM = 3;
/** Footprint radii of what stands (m). */
const R: Record<ParkKind, number> = { lamp: .4, lantern: .4, bench: .95, bin: .35, broadleaf: 2.4, poplar: 1.2, bush: .6 };

/** A walk: park paths joined end to end where one runs straight on into the next, from its canonical
 *  end (the lesser key), with its painted half width, whether it is a main walk or a park's edge
 *  (a sidewalk or cycle track along a street, the lawn on one side), its seed. */
interface Walk { x: number[]; z: number[]; half: number; main: boolean; edge: boolean; length: number; seed: number; minX: number; minZ: number; maxX: number; maxZ: number }
/** A junction of three or more arms of walks: its point, the arms' unit directions, the widest half width. */
interface Junction { x: number; z: number; arms: [number, number][]; half: number }
export interface ParkNet { walks: Walk[]; junctions: Junction[]; park: (x: number, z: number) => boolean }

/** Ground already taken: discs in a hashed grid. */
class Room {
  private readonly cells = new Map<number, number[]>();
  private widest = 0;
  constructor(private readonly cell = 8) {}
  private key(i: number, j: number) { return (i + 32768) * 65536 + (j + 32768); }
  add(x: number, z: number, r: number) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(z / this.cell));
    let list = this.cells.get(k); if (!list) this.cells.set(k, list = []);
    list.push(x, z, r); this.widest = Math.max(this.widest, r);
  }
  free(x: number, z: number, r: number): boolean {
    const reach = r + this.widest, i0 = Math.floor((x - reach) / this.cell), i1 = Math.floor((x + reach) / this.cell), j0 = Math.floor((z - reach) / this.cell), j1 = Math.floor((z + reach) / this.cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const list = this.cells.get(this.key(i, j));
      if (list) for (let k = 0; k < list.length; k += 3) if (Math.hypot(list[k] - x, list[k + 1] - z) < r + list[k + 2]) return false;
    }
    return true;
  }
}

/** Stations every `every(k)` metres along a walk from a phase: point, unit tangent, arc length. */
function stations(w: Walk, first: number, every: (k: number) => number, visit: (x: number, z: number, tx: number, tz: number, s: number) => void) {
  let next = first, k = 0;
  for (let i = 1, d = 0; i < w.x.length; i++) {
    const dx = w.x[i] - w.x[i - 1], dz = w.z[i] - w.z[i - 1], len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    while (next <= d + len) { const t = (next - d) / len; visit(w.x[i - 1] + dx * t, w.z[i - 1] + dz * t, dx / len, dz / len, next); next += every(k++); }
    d += len;
  }
}

/** The unit direction a line leaves its vertex i in, stepping d (±1): toward its first point at
 *  least ARM away (or its end). */
function armFrom(l: { x: ArrayLike<number>; z: ArrayLike<number> }, i: number, d: 1 | -1): [number, number] {
  for (let m = i + d; m >= 0 && m < l.x.length; m += d) {
    const dx = l.x[m] - l.x[i], dz = l.z[m] - l.z[i], len = Math.hypot(dx, dz);
    if (len >= ARM || m === 0 || m === l.x.length - 1) return len > 1e-6 ? [dx / len, dz / len] : [0, 0];
  }
  return [0, 0];
}

const nets = new WeakMap<WorldField, ParkNet>();
/** The route's park walks and junctions, found once (park land by the town's weights). */
export function parkNet(field: WorldField, street: StreetContext, urban: (x: number, z: number) => number): ParkNet {
  const known = nets.get(field);
  if (known) return known;
  const towns = new Map<number, boolean>();
  const nearTown = (x: number, z: number) => {
    const i = Math.floor(x / TOWN_CELL), j = Math.floor(z / TOWN_CELL), k = i * 65536 + j;
    let v = towns.get(k);
    if (v === undefined) {
      const cx = (i + .5) * TOWN_CELL, cz = (j + .5) * TOWN_CELL;
      v = false;
      for (let a = -1; a < 8 && !v; a++) { const r = a < 0 ? 0 : TOWN_REACH, px = cx + r * Math.cos(a * Math.PI / 4), pz = cz + r * Math.sin(a * Math.PI / 4); v = street.town(px, pz) || urban(px, pz) > .3; }
      towns.set(k, v);
    }
    return v;
  };
  // On a PARK_CELL grid (land cover is coarser than that), cached for the route.
  const parks = new Map<number, boolean>();
  const park = (x: number, z: number) => {
    const i = Math.floor(x / PARK_CELL), j = Math.floor(z / PARK_CELL), k = i * 65536 + j;
    let v = parks.get(k);
    if (v === undefined) { const cx = (i + .5) * PARK_CELL, cz = (j + .5) * PARK_CELL, c = field.coverAt(cx, cz); v = c === AreaKind.Park || (c === AreaKind.Grass || c === AreaKind.None) && nearTown(cx, cz); parks.set(k, v); }
    return v;
  };
  const b = field.world.bounds;
  // Park paths (mostly on park land, not beside a street) and park edges (a path or cycle track
  // beside a street with a lawn at least EDGE_DEPTH deep along its other side). The ridden way is
  // neither: its row comes from the ride itself (below).
  const lines: StreetLine[] = [], edges: StreetLine[] = [];
  const lawnSide = (x: number, z: number, nx: number, nz: number, h: number) => park(x + nx * (h + 3), z + nz * (h + 3)) && park(x + nx * (h + EDGE_DEPTH), z + nz * (h + EDGE_DEPTH)) && !field.inBuilding(x + nx * (h + EDGE_DEPTH), z + nz * (h + EDGE_DEPTH));
  for (const l of field.streetsIn(b.minX, b.minZ, b.maxX, b.maxZ)) {
    if (l.bridge || l.rail || l.ride || l.x.length < 2 || l.kind !== RoadKind.Path && l.kind !== RoadKind.Footway && l.kind !== RoadKind.Cycleway) continue;
    let on = 0, beside = 0, lawn = 0, all = 0;
    const h = pathHalf(l);
    // Samples about every PATH_SAMPLE along it (its points are at most 4 m apart); either side.
    for (let i = 0; i < l.x.length; i += PATH_SAMPLE / 4) {
      const j = Math.min(l.x.length - 1, i + 1), k = Math.max(0, j - 1), dx = l.x[j] - l.x[k], dz = l.z[j] - l.z[k], len = Math.hypot(dx, dz) || 1, nx = -dz / len, nz = dx / len, x = l.x[i], z = l.z[i];
      all++;
      if (park(x + nx * (h + 2), z + nz * (h + 2)) || park(x - nx * (h + 2), z - nz * (h + 2))) on++;
      if (field.carriagewayEdge(x, z, SIDEWALK_REACH + 1) < SIDEWALK_REACH) beside++;
      if (lawnSide(x, z, nx, nz, h) || lawnSide(x, z, -nx, -nz, h)) lawn++;
    }
    if (on >= all * .6 && beside < all * .5) lines.push(l);
    else if (beside >= all * .5 && lawn >= all * .6) edges.push(l);
  }
  // The joints: a vertex's degree counts each line end there once and each line passing through twice.
  const key = (x: number, z: number) => `${Math.round(x * 2)},${Math.round(z * 2)}`, degree = new Map<string, number>();
  for (const l of lines) l.x.forEach((x, i) => { const k = key(x, l.z[i]); degree.set(k, (degree.get(k) ?? 0) + (i === 0 || i === l.x.length - 1 ? 1 : 2)); });
  // Walks as strokes: at every joint the two line ends that run on most nearly straight (turning
  // less than STROKE_TURN) are joined, most nearly straight pairs first; so a walk runs on through
  // a junction the way it goes on the ground, however the map splits it.
  const strokes = (lines: StreetLine[], edge: boolean, walks: Walk[]) => {
    const ends = new Map<string, { n: number; end: 0 | 1; ux: number; uz: number }[]>();
    lines.forEach((l, n) => { for (const i of [0, l.x.length - 1]) {
      const k = key(l.x[i], l.z[i]), [ux, uz] = armFrom(l, i, i === 0 ? 1 : -1), list = ends.get(k), e = { n, end: i === 0 ? 0 as const : 1 as const, ux, uz };
      if (list) list.push(e); else ends.set(k, [e]);
    } });
    const next = new Map<number, number>(), cosTurn = Math.cos(STROKE_TURN);
    for (const list of ends.values()) {
      if (list.length < 2) continue;
      const pairs: [number, number, number][] = [];
      for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
        if (list[a].n === list[b].n) continue;
        // Running on from one into the other: their outward arms nearly opposite.
        const straight = -(list[a].ux * list[b].ux + list[a].uz * list[b].uz);
        if (straight >= cosTurn) pairs.push([straight, a, b]);
      }
      pairs.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
      const taken = new Set<number>();
      for (const [, a, b] of pairs) {
        if (taken.has(a) || taken.has(b)) continue;
        taken.add(a); taken.add(b);
        const ea = list[a].n * 2 + list[a].end, eb = list[b].n * 2 + list[b].end;
        next.set(ea, eb); next.set(eb, ea);
      }
    }
    const used = new Uint8Array(lines.length);
    const pts = (n: number, reverse: boolean) => { const l = lines[n], out: [number, number][] = Array.from(l.x, (x, i) => [x, l.z[i]]); return reverse ? out.reverse() : out; };
    lines.forEach((l, n) => {
      if (used[n]) return;
      used[n] = 1;
      let chain = pts(n, false), half = pathHalf(l), width = l.width, kind = l.kind;
      // Forward from its end 1, back from its end 0.
      for (const forward of [true, false]) {
        let at = n * 2 + (forward ? 1 : 0);
        for (;;) {
          const into = next.get(at);
          if (into === undefined || used[into >> 1]) break;
          const o = into >> 1, fromStart = (into & 1) === 0;
          used[o] = 1; half = Math.max(half, pathHalf(lines[o])); width = Math.max(width, lines[o].width); if (lines[o].kind === RoadKind.Cycleway) kind = RoadKind.Cycleway;
          const run = pts(o, forward ? !fromStart : fromStart);
          chain = forward ? [...chain, ...run.slice(1)] : [...run.slice(0, -1), ...chain];
          at = o * 2 + (fromStart ? 1 : 0);
        }
      }
      // From its lesser end, so every worker walks it the same way.
      const a = chain[0], e = chain[chain.length - 1];
      if (key(a[0], a[1]) > key(e[0], e[1])) chain.reverse();
      let length = 0, minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      chain.forEach(([x, z], i) => { if (i) length += Math.hypot(x - chain[i - 1][0], z - chain[i - 1][1]); minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); });
      walks.push({ x: chain.map(p => p[0]), z: chain.map(p => p[1]), half, main: width >= MAIN_WIDTH || kind === RoadKind.Cycleway || length >= MAIN_LENGTH, edge, length, seed: Math.round(chain[0][0] * 7) ^ Math.round(chain[0][1] * 13), minX, minZ, maxX, maxZ });
    });
  };
  const walks: Walk[] = [];
  strokes(lines, false, walks);
  strokes(edges, true, walks);
  // Junctions: joints of three or more arms.
  const junctions = new Map<string, Junction>();
  for (const l of lines) l.x.forEach((x, i) => {
    const k = key(x, l.z[i]);
    if ((degree.get(k) ?? 0) < 3) return;
    let j = junctions.get(k);
    if (!j) junctions.set(k, j = { x, z: l.z[i], arms: [], half: 0 });
    j.half = Math.max(j.half, pathHalf(l));
    for (const d of [-1, 1] as const) if (i + d >= 0 && i + d < l.x.length) j.arms.push(armFrom(l, i, d));
  });
  const net = { walks, junctions: [...junctions.values()], park };
  nets.set(field, net);
  return net;
}

/** The ride over a chunk, off bridges and first passes only: points, half widths, the route's distance at each. */
export interface RideRun { x: number[]; z: number[]; h?: number[]; s?: number[] }

/**
 * Park furniture and planting for a chunk. `placed`: what the street furniture put there already
 * (its benches, lamps and trees count as taken); `rideRuns`: the ride over the chunk.
 */
export function parkFurniture(field: WorldField, ctx: FurnitureContext, placed: FurnitureSpots = {}, rideRuns: RideRun[] = []): ParkSpots {
  const out: ParkSpots = {}, { x0, z0, x1, z1, street } = ctx, net = parkNet(field, street, ctx.urban), park = net.park;
  const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
  const near = (x: number, z: number, pad: number) => x >= x0 - pad && x < x1 + pad && z >= z0 - pad && z < z1 + pad;
  const room = new Room(), lights = new Room(LIGHT_GAP), benches = new Room(16), beds = new Room(36);
  for (let i = 0; i < ctx.taken.length; i += 3) room.add(ctx.taken[i], ctx.taken[i + 1], ctx.taken[i + 2]);
  for (let i = 0; i < ctx.lamps.length; i += 2) lights.add(ctx.lamps[i], ctx.lamps[i + 1], LIGHT_GAP / 2);
  for (const [kind, list] of Object.entries(placed)) for (let i = 0; i < list.length; i += 4) {
    room.add(list[i], list[i + 1], kind === "bench" || kind === "benchBlock" ? .95 : kind === "broadleaf" || kind === "planterTree" ? 1.5 : .4);
    if (kind === "lamp" || kind === "lampCurved" || kind === "lantern") lights.add(list[i], list[i + 1], LIGHT_GAP / 2);
    if (kind === "bench" || kind === "benchBlock") benches.add(list[i], list[i + 1], JUNCTION_QUIET / 2);
  }
  const put = (kind: ParkKind, x: number, z: number, yaw: number) => { (out[kind] ??= []).push(x, z, yaw, NaN); room.add(x, z, R[kind]); };
  // Open park ground for a thing of radius r: off paint (paths, streets, sidewalks: `paint` — a seat
  // or a lamp may stand closer to it than its footprint), the ride, water and streams, buildings,
  // quay promenades and piers, clear of what stands.
  const open = (x: number, z: number, r: number, paint = r) => inChunk(x, z) && room.free(x, z, r) && park(x, z) && field.pavedEdge(x, z, paint + 2, street.town) > paint && field.roadEdge(x, z, paint + 2) > paint && !ctx.nearRide(x, z, paint + .5)
    && !field.inBuilding(x, z) && field.waterLevelAt(x, z) === undefined && field.streamEdge(x, z, r + 2) > r && field.riverside.quayEdge(x, z, r + 2) > r && !field.riverside.pierAt(x, z);
  const junctions = net.junctions.filter(j => j.x >= x0 - 40 && j.x < x1 + 40 && j.z >= z0 - 40 && j.z < z1 + 40);
  const nearJunction = (x: number, z: number, r: number) => junctions.some(j => Math.hypot(j.x - x, j.z - z) < r);

  for (const w of net.walks) {
    if (w.maxX < x0 - 10 || w.minX > x1 + 10 || w.maxZ < z0 - 10 || w.minZ > z1 + 10) continue;
    const half = w.half, seed = w.seed, side = hash(seed, 1) < .5 ? 1 : -1;
    // A park's edge: one row of trees along it on the lawn side, clear of the ride where it is ridden.
    if (w.edge) {
      if (w.length < 2 * ALLEE_OPEN + ALLEE) continue;
      const species = SPECIES[Math.floor(hash(seed, 5) * SPECIES.length)];
      stations(w, hash(seed, 6) * ALLEE, () => ALLEE, (px, pz, tx, tz, s) => {
        if (s < ALLEE_OPEN || s > w.length - ALLEE_OPEN || !near(px, pz, 12)) return;
        const ride = ctx.ride(px, pz, 4), at = Math.max(half, ride && ride.d < 1.5 ? ride.half + RIDE_BED : 0) + ALLEE_SETBACK;
        for (const e of [1, -1]) {
          const nx = -tz * e, nz = tx * e, x = px + nx * at, z = pz + nz * at;
          if (park(px + nx * (at + EDGE_DEPTH - 3), pz + nz * (at + EDGE_DEPTH - 3)) && open(x, z, Math.min(R[species], 1.6))) put(species, x, z, hash(Math.round(x), Math.round(z)) * Math.PI * 2);
        }
      });
      continue;
    }
    // Lamps, one side, from half a spacing along (junctions have their own).
    stations(w, LAMP_EVERY / 2, () => LAMP_EVERY, (px, pz, tx, tz) => {
      const nx = -tz * side, nz = tx * side, x = px + nx * (half + LAMP_SETBACK), z = pz + nz * (half + LAMP_SETBACK);
      if (!inChunk(x, z) || !lights.free(x, z, LIGHT_GAP / 2) || !open(x, z, .3, .3)) return;
      put(ctx.oldTown(x, z) > OLD_TOWN ? "lantern" : "lamp", x, z, facing(-nx, -nz)); lights.add(x, z, LIGHT_GAP / 2);
    });
    // Benches with bins beside town-lawn walks (the other side from the lamps), facing the path.
    stations(w, hash(seed, 3) * BENCH_MAX, k => BENCH_MIN + hash(seed, k + 4) * (BENCH_MAX - BENCH_MIN), (px, pz, tx, tz) => {
      const nx = tz * side, nz = -tx * side, x = px + nx * (half + BENCH_SETBACK), z = pz + nz * (half + BENCH_SETBACK);
      if (!inChunk(x, z) || field.coverAt(x, z) === AreaKind.Park || !benches.free(x, z, JUNCTION_QUIET / 2)) return;
      if (!open(x, z, .95, .4) || !open(x + tx * .9, z + tz * .9, .2, .4) || !open(x - tx * .9, z - tz * .9, .2, .4) || field.inBuilding(x + nx, z + nz)) return;
      put("bench", x, z, facing(-nx, -nz)); benches.add(x, z, JUNCTION_QUIET / 2);
      const bx = x + tx * BIN_ALONG, bz = z + tz * BIN_ALONG;
      if (open(bx, bz, .3, .3)) put("bin", bx, bz, facing(-nx, -nz));
    });
    // Allées on main walks.
    if (w.main && w.length >= 2 * ALLEE_OPEN + ALLEE) {
      const species = SPECIES[Math.floor(hash(seed, 5) * SPECIES.length)];
      stations(w, hash(seed, 6) * ALLEE, () => ALLEE, (px, pz, tx, tz, s) => {
        if (s < ALLEE_OPEN || s > w.length - ALLEE_OPEN || nearJunction(px, pz, ALLEE_OPEN)) return;
        for (const e of [1, -1]) {
          const nx = -tz * e, nz = tx * e, x = px + nx * (half + ALLEE_SETBACK), z = pz + nz * (half + ALLEE_SETBACK);
          if (open(x, z, Math.min(R[species], 1.6))) put(species, x, z, hash(Math.round(x), Math.round(z)) * Math.PI * 2);
        }
      });
    }
    // An entrance: a main walk's end at a street, shrubs flanking it.
    if (w.main) for (const end of [0, 1] as const) {
      const n = w.x.length, i = end ? n - 1 : 0, j = end ? n - 2 : 1, ex = w.x[i], ez = w.z[i];
      if (field.carriagewayEdge(ex, ez, ENTRANCE_STREET + 1) > ENTRANCE_STREET) continue;
      const dx = w.x[j] - ex, dz = w.z[j] - ez, len = Math.hypot(dx, dz) || 1, ux = dx / len, uz = dz / len;
      for (const e of [1, -1]) {
        const x = ex + ux * ENTRANCE_IN - uz * e * (half + 1.1), z = ez + uz * ENTRANCE_IN + ux * e * (half + 1.1);
        if (open(x, z, .6)) put("bush", x, z, hash(Math.round(x), Math.round(z)) * Math.PI * 2);
      }
    }
  }

  // The ride along a park's edge: a row of trees on the lawn side, as a park edge's, at
  // the route's own distance (the same trees whichever chunk asks); the first open ground from the
  // ride's bed out across its sidewalk.
  for (const run of rideRuns) {
    for (let i = 1; i < run.x.length; i++) {
      const sa = run.s?.[i - 1] ?? NaN, sb = run.s?.[i] ?? NaN, dx = run.x[i] - run.x[i - 1], dz = run.z[i] - run.z[i - 1], len = Math.hypot(dx, dz);
      if (!(sb > sa) || len < 1e-6) continue;
      for (let s = Math.ceil(sa / ALLEE) * ALLEE; s < sb; s += ALLEE) {
        const t = (s - sa) / (sb - sa), px = run.x[i - 1] + dx * t, pz = run.z[i - 1] + dz * t, tx = dx / len, tz = dz / len, half = (run.h?.[i - 1] ?? 2) + RIDE_BED;
        if (!near(px, pz, 12)) continue;
        const species = SPECIES[Math.floor(hash(Math.floor(s / RIDE_STRETCH), 11) * SPECIES.length)], r = Math.min(R[species], 1.6);
        for (const e of [1, -1]) {
          const nx = -tz * e, nz = tx * e;
          for (let at = half + ALLEE_SETBACK; at <= half + ALLEE_SETBACK + RIDE_ACROSS; at += 1.5) {
            const x = px + nx * at, z = pz + nz * at;
            if (!park(px + nx * (at + EDGE_DEPTH - 3), pz + nz * (at + EDGE_DEPTH - 3)) || !open(x, z, r)) continue;
            put(species, x, z, hash(Math.round(x), Math.round(z)) * Math.PI * 2);
            break;
          }
        }
      }
    }
  }

  // Junctions: a bench with a bin in the widest corner (none within JUNCTION_QUIET), a lamp in the
  // next, shrub beds in two others.
  for (const j of junctions) {
    const angles = j.arms.map(([ux, uz]) => Math.atan2(uz, ux)).sort((a, b) => a - b);
    const corners = angles.map((a, k) => { const b = k + 1 < angles.length ? angles[k + 1] : angles[0] + Math.PI * 2; return { a: (a + b) / 2, width: b - a }; }).filter(c => c.width > .5).sort((p, q) => q.width - p.width);
    const seed = Math.round(j.x * 5) ^ Math.round(j.z * 11), bed = hash(seed, 3) < BED_SHARE;
    corners.forEach((c, k) => {
      const ux = Math.cos(c.a), uz = Math.sin(c.a), d = (j.half + JUNCTION_BED) / Math.max(.35, Math.sin(Math.min(c.width, Math.PI) / 2));
      if (k === 0) {
        const x = j.x + ux * (d + .4), z = j.z + uz * (d + .4), tx = -uz, tz = ux;
        if (benches.free(x, z, JUNCTION_QUIET / 2) && open(x, z, .95, .4) && open(x + tx * .9, z + tz * .9, .2, .4) && open(x - tx * .9, z - tz * .9, .2, .4)) {
          put("bench", x, z, facing(-ux, -uz)); benches.add(x, z, JUNCTION_QUIET / 2);
          if (open(x + tx * BIN_ALONG, z + tz * BIN_ALONG, .3, .3)) put("bin", x + tx * BIN_ALONG, z + tz * BIN_ALONG, facing(-ux, -uz));
        }
        return;
      }
      if (k === 1) {
        const x = j.x + ux * (d - .6), z = j.z + uz * (d - .6);
        if (lights.free(x, z, LIGHT_GAP / 2) && open(x, z, .3, .3)) { put(ctx.oldTown(x, z) > OLD_TOWN ? "lantern" : "lamp", x, z, facing(-ux, -uz)); lights.add(x, z, LIGHT_GAP / 2); return; }
      }
      if (k > 3 || !bed || !beds.free(j.x, j.z, BED_QUIET / 2)) return;
      if (k >= 2) beds.add(j.x, j.z, BED_QUIET / 2);
      for (let b = 0; b < 3; b++) {
        const t = c.a + (b - 1) * .28, r = d + .5 + (b % 2) * .7, x = j.x + Math.cos(t) * r, z = j.z + Math.sin(t) * r;
        if (open(x, z, .55)) put("bush", x, z, hash(seed, 10 + k * 3 + b) * Math.PI * 2);
      }
    });
  }

  // Trees out on the lawns: clumps and single trees where the lawn is wooded, open meadow between.
  for (let i = Math.floor(x0 / LAWN_CELL); i * LAWN_CELL < x1; i++) for (let k = Math.floor(z0 / LAWN_CELL); k * LAWN_CELL < z1; k++) {
    const cx = (i + .2 + hash(i, k * 3 + 1) * .6) * LAWN_CELL, cz = (k + .2 + hash(i * 3 + 1, k) * .6) * LAWN_CELL;
    if (hash(i * 7919 + 3, k * 104729 + 7) >= LAWN_WOODED * wooded(cx, cz) || !inChunk(cx, cz) || !park(cx, cz)) continue;
    const pi = Math.floor(cx / LAWN_PATCH), pk = Math.floor(cz / LAWN_PATCH), species = SPECIES[Math.floor(hash(pi * 31 + 5, pk * 17 + 9) * SPECIES.length)];
    const count = 1 + Math.floor(hash(k, i) * LAWN_MAX);
    for (let t = 0; t < count; t++) {
      // Golden-angle spiral out from the centre: evenly spread, never in a grid.
      const a = t * 2.39996 + hash(i, k + t) * .6, d = count > 1 ? LAWN_REACH * Math.sqrt((t + .5) / count) : 0, x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
      if (open(x, z, Math.min(R[species], 1.8), LAWN_OPEN) && field.shoreEdge(x, z, LAWN_SHORE) >= LAWN_SHORE) put(species, x, z, hash(t, i + k) * Math.PI * 2);
    }
  }
  return out;
}
