// Traffic signs by the rules of European roads (ref2 SIGNS row): STOP or yield where a minor street
// meets a main street, the priority-road diamond on the main street after some of those junctions,
// the blue cycle-track sign where a cycle track starts, place-name boards and 50 discs at the
// entries of settlements, and an 80 disc where a country road steps down from an expressway.
// Traffic keeps right; a sign stands on the right of the traffic it is for, 0.5–1 m off the kerb
// or the asphalt's edge, facing that traffic. Worker-side and three.js-free: spots as
// streetFurniture's ([x, z, yaw, NaN] per kind; yaw turns the sign's face, its +x, to the traffic).

import { RoadKind } from "@shared/routeWorld";
import type { StreetLine, WorldField } from "./worldField";
import { Room, along, distanceTo, facing, isMain, type FurnitureContext, type FurnitureKind, type FurnitureSpots } from "./streetFurniture";
import { Chains, arcPoint, byCell, lengthOf } from "./streetChains";

/** Signs stand this far off the kerb or the asphalt's edge (to the post; m). */
const SIGN_SETBACK = .7;
/** No two signs within this of each other (edge to edge): never two at one spot (m). */
const SIGN_ROOM = 1;
/** Never on an island between carriageways narrower than this (m). */
const ISLAND_MIN = 2;
/** A minor approach: a street at least APPROACH_MIN long (not a link or slip road) ending on a
 *  main street it is not in line with (|cos| under APPROACH_CROSS); its sign stands from its kerb
 *  line APPROACH_FROM out along it, up to APPROACH_REACH beyond (a corner's curve, a drive) (m). */
const APPROACH_MIN = 20, APPROACH_CROSS = .9, APPROACH_FROM = 1.2, APPROACH_REACH = 12;
/** STOP where the main street is a trunk or primary road, and on this share of the rest (poor sight
 *  lines); yield elsewhere. */
const STOP_SHARE = .2;
/** A junction's signals quiet its approaches within this (m). */
const SIGNAL_QUIET = 35;
/** The priority-road diamond: after this share of priority junctions ("every other one"), this far
 *  past the side street, for traffic in both directions; none within PRIORITY_GAP of another for
 *  the same traffic (m). */
const PRIORITY_SHARE = .5, PRIORITY_PAST = 15, PRIORITY_GAP = 80;
/** Cycle tracks at least CYCLE_MIN long start at an end no other cycle track runs on from (an end
 *  within CYCLE_JOIN: the way was only split there), so where one begins and again past each street
 *  it crosses; the sign stands CYCLE_IN along it, CYCLE_SETBACK off its edge, none within CYCLE_GAP
 *  of another for the same way (m). */
const CYCLE_MIN = 40, CYCLE_JOIN = 4, CYCLE_IN = 2.5, CYCLE_SETBACK = .6, CYCLE_GAP = 150;
/** Cycle tracks are painted at least this half wide (as `WorldField` paints them) (m). */
const CYCLE_HALF_MIN = 1.5;
/** Settlement entries: a road leaves at least ENTRY_OUT of open country (no mapped settlement, no
 *  buildings round it: building density under OPEN_URBAN; sampled every ENTRY_STEP), not a town
 *  park or a gap between districts, for at least ENTRY_IN of mapped settlement; the place-name board stands at the boundary,
 *  PLACE_SETBACK from the edge to its middle (its near edge SIGN_SETBACK off), the 50 disc
 *  LIMIT_IN further in; none within ENTRY_GAP of another board (m). */
const ENTRY_STEP = 10, ENTRY_OUT = 200, ENTRY_IN = 60, OPEN_URBAN = .15, PLACE_SETBACK = 1.4, LIMIT_IN = 20, ENTRY_GAP = 25;
/** Streets are followed this far round the chunk (an entry's runs either side of it) (m). */
const ENTRY_REACH = ENTRY_OUT + ENTRY_IN + LIMIT_IN;
/** Where a country road runs on as a lower class with a lower limit (an expressway into a main
 *  road), the new limit's disc this far in (m). */
const STEP_DOWN_IN = 20;
/** Open-road limits by class (km/h): expressways 100, every other road 80. */
const openLimit = (kind: number) => kind <= RoadKind.Trunk ? 100 : 80;

const hash = (a: number, b = 0) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
const isRoad = (l: StreetLine) => !l.bridge && !l.rail && l.kind <= RoadKind.Minor && l.x.length >= 2;
/** Whether traffic runs along a line toward its end `end` (0: its first point, 1: its last). */
const towardEnd = (l: StreetLine, end: 0 | 1) => !l.oneway || (l.backward && l.lanes && l.backward >= l.lanes ? end === 0 : end === 1);

/**
 * Traffic signs for one chunk, clear of what already stands (`ctx.taken`) and of each other:
 * - STOP (onto trunk and primary roads, and a share of the rest) or yield on each approach of a
 *   minor street to a main street, on its right kerb just before the junction; none where the
 *   junction has signals (`signals`: x, z pairs);
 * - the priority diamond on the main street 15 m past half of those junctions, for each direction;
 * - the cycle-track sign on the right of a cycle track's start, facing the cyclists entering it;
 * - a place-name board (its back struck through, for the traffic leaving) where a road enters a
 *   mapped settlement from open land, and a 50 disc 20 m further in;
 * - an 80 disc where a country road runs on from an expressway.
 * Never on a carriageway, the ride's lane, a cycle track, a path, an island narrower than 2 m, in
 * a building or water; one sign per approach.
 */
export function roadSigns(field: WorldField, ctx: FurnitureContext, signals: readonly number[] = []): FurnitureSpots {
  const out: FurnitureSpots = {}, { x0, z0, x1, z1, street } = ctx;
  const inChunk = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
  const room = new Room(ctx.taken), signs = new Room([], 4);
  // The post's ground: off every carriageway, path and cycle track and the ride, out of walls and
  // water; not on an island narrower than ISLAND_MIN (a carriageway just beyond, `nx, nz` outward).
  const stands = (x: number, z: number, nx: number, nz: number, setback: number, paths = .3) => field.carriagewayEdge(x, z, 4) >= setback - .2 && field.pavedEdge(x, z, 3) >= Math.min(paths, setback - .2) && !ctx.nearRide(x, z, .3)
    && !field.inBuilding(x, z) && field.waterLevelAt(x, z) === undefined && field.streamEdge(x, z, 3) >= .4
    && field.carriagewayEdge(x + nx * (ISLAND_MIN - setback), z + nz * (ISLAND_MIN - setback), 4) >= 0 && field.carriagewayEdge(x + nx * (ISLAND_MIN - setback) / 2, z + nz * (ISLAND_MIN - setback) / 2, 4) >= 0;
  const put = (kind: FurnitureKind, x: number, z: number, vx: number, vz: number, r = .4) => {
    if (!inChunk(x, z) || !room.free(x, z, r) || !signs.free(x, z, SIGN_ROOM)) return false;
    (out[kind] ??= []).push(x, z, facing(-vx, -vz), NaN); room.add(x, z, r); signs.add(x, z, r);
    return true;
  };
  /** The spot `off` right of traffic travelling (vx, vz) at (px, pz), if a sign can stand there. */
  const right = (px: number, pz: number, vx: number, vz: number, off: number, setback = SIGN_SETBACK) => {
    const nx = -vz, nz = vx, x = px + nx * off, z = pz + nz * off;
    return stands(x, z, nx, nz, setback) ? { x, z } : null;
  };
  const quiet = (x: number, z: number) => { for (let i = 0; i < signals.length; i += 2) if (Math.hypot(signals[i] - x, signals[i + 1] - z) < SIGNAL_QUIET) return true; return false; };
  const pad = 40, lines = field.streetsIn(x0 - pad, z0 - pad, x1 + pad, z1 + pad);
  // Streets are split where their layout changes (a sidewalk starts, a crossing node): signs are
  // placed along each street's chain of pieces, far enough round the chunk for an entry's runs.
  const chains = new Chains(field.streetsIn(x0 - ENTRY_REACH, z0 - ENTRY_REACH, x1 + ENTRY_REACH, z1 + ENTRY_REACH).filter(isRoad));
  /** The point `s` metres from a line's end along its street, the tangent pointing away from that end. */
  const walk = (line: StreetLine, end: 0 | 1, s: number) => {
    if (line.chain === undefined || line.phase === undefined) return s <= lengthOf(line) ? { ...along(line, s, end), line } : null;
    const e = Chains.end(line, end), p = chains.at(line.chain, e.a + e.k * s);
    return p && { x: p.x, z: p.z, tx: p.tx * e.k, tz: p.tz * e.k, line: p.line };
  };
  const near = (x: number, z: number, m: number) => x >= x0 - m && x < x1 + m && z >= z0 - m && z < z1 + m;

  // ─── STOP and yield on minor approaches; the priority diamond past some of them ───
  const priority: { x: number; z: number; key: number; main: StreetLine }[] = [];
  for (const line of lines) {
    if (!isRoad(line) || line.kind < RoadKind.Tertiary) continue;
    for (const end of [0, 1] as const) {
      const n = line.x.length, ex = line.x[end ? n - 1 : 0], ez = line.z[end ? n - 1 : 0];
      if (!near(ex, ez, APPROACH_REACH + 4) || !towardEnd(line, end) || !walk(line, end, APPROACH_MIN)) continue;
      const into = along(line, Math.min(6, lengthOf(line)), end), vx = -into.tx, vz = -into.tz;
      // The main street it ends on: a higher class, crossing it, the end on its carriageway.
      let main: StreetLine | null = null;
      for (const m of field.streetsIn(ex - 2, ez - 2, ex + 2, ez + 2)) {
        if (m === line || !isMain(m) || m.kind >= line.kind || distanceTo(m, ex, ez) > m.width / 2 + 1.5) continue;
        const t = tangentAt(m, ex, ez);
        if (Math.abs(t.tx * vx + t.tz * vz) < APPROACH_CROSS && (!main || m.kind < main.kind)) main = m;
      }
      if (!main || quiet(ex, ez)) continue;
      const key = Math.round(ex) * 7919 + Math.round(ez);
      priority.push({ x: ex, z: ez, key, main });
      const stop = main.kind <= RoadKind.Primary || hash(Math.round(ex), Math.round(ez)) < STOP_SHARE;
      // Back from the junction along the approach until the right kerb is clear of the corner.
      for (let s = main.width / 2 + APPROACH_FROM; s <= main.width / 2 + APPROACH_REACH; s += .5) {
        const p = walk(line, end, s), spot = p && right(p.x, p.z, -p.tx, -p.tz, p.line.width / 2 + SIGN_SETBACK);
        if (spot) { put(stop ? "stopSign" : "yieldSign", spot.x, spot.z, -p!.tx, -p!.tz); break; }
      }
    }
  }
  const prio: { x: number; z: number; vx: number; vz: number }[] = [];
  for (const j of priority.sort((a, b) => a.key - b.key)) {
    if (hash(j.key, 17) >= PRIORITY_SHARE || !near(j.x, j.z, PRIORITY_PAST + 4)) continue;
    const foot = footOn(j.main, j.x, j.z);
    for (const d of [1, -1]) {
      const p = arcPoint(j.main, foot.s + d * PRIORITY_PAST);
      if (!p) continue;
      const vx = p.tx * d, vz = p.tz * d;
      if (prio.some(o => o.vx * vx + o.vz * vz > .7 && Math.hypot(o.x - p.x, o.z - p.z) < PRIORITY_GAP)) continue;
      const spot = right(p.x, p.z, vx, vz, j.main.width / 2 + SIGN_SETBACK);
      if (spot && put("prioritySign", spot.x, spot.z, vx, vz)) prio.push({ x: p.x, z: p.z, vx, vz });
    }
  }

  // ─── the cycle-track sign where a cycle track starts ───
  // (Starts within CYCLE_GAP round the chunk count, so neighbouring chunks space them alike.)
  const tracks = field.streetsIn(x0 - CYCLE_GAP, z0 - CYCLE_GAP, x1 + CYCLE_GAP, z1 + CYCLE_GAP).filter(l => l.kind === RoadKind.Cycleway && !l.bridge && !l.unpaved && l.x.length >= 2);
  const cycled: { x: number; z: number; vx: number; vz: number }[] = [];
  for (const line of tracks.sort((a, b) => a.x[0] - b.x[0] || a.z[0] - b.z[0])) {
    if (lengthOf(line) < CYCLE_MIN) continue;
    for (const end of [0, 1] as const) {
      const n = line.x.length, ex = line.x[end ? n - 1 : 0], ez = line.z[end ? n - 1 : 0];
      if (!near(ex, ez, CYCLE_GAP)) continue;
      // A start: no other cycle track's end here (the way was only split: it runs on).
      if (tracks.some(o => o !== line && [0, o.x.length - 1].some(i => Math.hypot(o.x[i] - ex, o.z[i] - ez) < CYCLE_JOIN))) continue;
      const p = along(line, CYCLE_IN, end), half = Math.max(line.width / 2, CYCLE_HALF_MIN);
      const nx = -p.tz, nz = p.tx, x = p.x + nx * (half + CYCLE_SETBACK), z = p.z + nz * (half + CYCLE_SETBACK);
      if (cycled.some(o => o.vx * p.tx + o.vz * p.tz > .7 && Math.hypot(o.x - x, o.z - z) < CYCLE_GAP)) continue;
      if (!stands(x, z, nx, nz, CYCLE_SETBACK, CYCLE_SETBACK - .15)) continue;
      cycled.push({ x, z, vx: p.tx, vz: p.tz });
      put("cycleSign", x, z, p.tx, p.tz, .3);
    }
  }

  // ─── settlement entries: the place-name board and the 50 disc; a lower limit's disc ───
  const boards: { x: number; z: number }[] = [], settled = byCell(street.town), edge = LIMIT_IN + 6 + ENTRY_STEP;
  for (const [, pieces] of chains.all()) {
    const kind = pieces[0].line.kind;
    if (pieces[0].line.unpaved || kind === RoadKind.Motorway || !pieces.some(p => overlaps(p.line.box, x0 - edge, z0 - edge, x1 + edge, z1 + edge))) continue;
    const lo = pieces[0].a0, hi = Math.max(...pieces.map(p => p.a1)), town: (boolean | null)[] = [], chain = pieces[0].line.chain!;
    if (hi - lo < ENTRY_OUT + ENTRY_IN) continue;
    // Per sample: settlement (true), open country (false), or neither (a bridge, buildings without
    // mapped settlement, a piece out of reach: null). Near the chunk first: most streets never
    // change there (all town, all country), and are done.
    const points: (ReturnType<Chains["at"]>)[] = [];
    let seen = 0;
    for (let a = lo; a <= hi; a += ENTRY_STEP) {
      const p = chains.at(chain, a);
      points.push(p && near(p.x, p.z, ENTRY_REACH) ? p : null);
      if (p && near(p.x, p.z, edge)) seen |= settled(p.x, p.z) ? 1 : 2;
    }
    if (seen !== 3) continue;
    for (const p of points) town.push(!p || p.line.bridge ? null : settled(p.x, p.z) ? true : ctx.urban(p.x, p.z) < OPEN_URBAN ? false : null);
    for (let k = 1; k < town.length; k++) {
      if (town[k] === null || town[k - 1] === null || town[k] === town[k - 1]) continue;
      // Entering along the chain where it turns town, against it where it turns open land.
      const d = town[k] ? 1 : -1, inside = d > 0 ? k : k - 1, outside = d > 0 ? k - 1 : k;
      const run = (from: number, step: number, want: boolean) => { let m = 0; for (let i = from; i >= 0 && i < town.length && town[i] === want; i += step) m++; return m * ENTRY_STEP; };
      if (run(outside, -d, false) < ENTRY_OUT || run(inside, d, true) < ENTRY_IN) continue;
      const a = lo + inside * ENTRY_STEP, p = chains.at(chain, a)!, vx = p.tx * d, vz = p.tz * d;
      if (!towardEnd(p.line, (d * (p.line.dir ?? 1)) > 0 ? 1 : 0) || !near(p.x, p.z, LIMIT_IN + 6) || boards.some(b => Math.hypot(b.x - p.x, b.z - p.z) < ENTRY_GAP)) continue;
      boards.push({ x: p.x, z: p.z });
      const board = right(p.x, p.z, vx, vz, p.line.width / 2 + PLACE_SETBACK, PLACE_SETBACK);
      if (board) put("placeSign", board.x, board.z, vx, vz, .8);
      const q = chains.at(chain, a + d * LIMIT_IN), disc = q && right(q.x, q.z, q.tx * d, q.tz * d, q.line.width / 2 + SIGN_SETBACK);
      if (disc) put("speed50Sign", disc.x, disc.z, q!.tx * d, q!.tz * d);
    }
  }
  for (const line of lines) {
    if (!isRoad(line) || line.unpaved) continue;
    for (const end of [0, 1] as const) {
      const n = line.x.length, ex = line.x[end ? n - 1 : 0], ez = line.z[end ? n - 1 : 0];
      if (!near(ex, ez, STEP_DOWN_IN + 4) || street.town(ex, ez)) continue;
      // Exactly one other road ends here (the road runs on, no junction), a class with a higher limit.
      const meeting = field.streetsIn(ex - 1, ez - 1, ex + 1, ez + 1).filter(o => o !== line && !o.rail && o.kind < RoadKind.Path && distanceTo(o, ex, ez) < o.width / 2 + 1);
      const others = meeting.filter(o => [0, o.x.length - 1].some(i => Math.hypot(o.x[i] - ex, o.z[i] - ez) < 1));
      if (others.length !== 1 || meeting.length !== 1 || openLimit(others[0].kind) <= openLimit(line.kind) || !towardEnd(line, end ? 0 : 1)) continue;
      const p = walk(line, end, STEP_DOWN_IN), spot = p && right(p.x, p.z, p.tx, p.tz, p.line.width / 2 + SIGN_SETBACK);
      if (spot) put("speed80Sign", spot.x, spot.z, p!.tx, p!.tz);
    }
  }
  return out;
}

const overlaps = (b: { minX: number; minZ: number; maxX: number; maxZ: number }, x0: number, z0: number, x1: number, z1: number) => b.maxX >= x0 && b.minX <= x1 && b.maxZ >= z0 && b.minZ <= z1;

/** The unit tangent of a line at its point nearest (x, z). */
function tangentAt(line: StreetLine, x: number, z: number): { tx: number; tz: number } {
  const f = footOn(line, x, z);
  return { tx: f.tx, tz: f.tz };
}
/** The point of a line nearest (x, z): its arc length from the start and the unit tangent there. */
function footOn(line: StreetLine, x: number, z: number): { s: number; tx: number; tz: number } {
  let best = Infinity, out = { s: 0, tx: 1, tz: 0 };
  for (let i = 1, run = 0; i < line.x.length; i++) {
    const ax = line.x[i - 1], az = line.z[i - 1], dx = line.x[i] - ax, dz = line.z[i] - az, len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (len * len))), d = Math.hypot(ax + dx * t - x, az + dz * t - z);
    if (d < best) { best = d; out = { s: run + t * len, tx: dx / len, tz: dz / len }; }
    run += len;
  }
  return out;
}
