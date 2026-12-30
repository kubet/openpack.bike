// Embankments: a road raised above the ground stands on fill. A bridge approach (or a street meeting
// the ride where the ride is raised) climbs to its deck along its own centre line at its class's
// grade; the ground under it is a flat top wide enough for the terrain grid to carry its painted
// surface flat, with side slopes of 1:SIDE_SLOPE down to the ground. Where the fill meets its deck
// it ends square at the abutment: past it the ground falls away at the same slope under the deck
// (a spill-through abutment). Other roads on the ground keep their beds: fill never buries them
// (it drops steeply at their edge instead). Everything here is a pure function of position.

import { RoadKind } from "@shared/routeWorld";

/** Raised approaches and the ride's fill banks (off until they read as real embankments: on the
 *  2026-09-27 build they heaped steep faceted mounds under every path near a bridgehead). */
export const EMBANKMENTS = false;

/** Fill side slopes: SIDE_SLOPE m out per metre down (1:1.5, as highway embankments). */
export const SIDE_SLOPE = 1.5;
/** Flat top of fill beyond the road bed, so every 8 m terrain triangle under the painted road lies
 *  on it (the ride's own corridor is ROAD_PROFILE.safeCorridor) (m). */
export const FILL_TOP = 10;
/** The same for paths, cycle tracks and footways, whose few metres of paving need less (m). */
export const FILL_TOP_PATH = 4;
/** Where fill meets a road bed on the ground it falls this steeply (m down per m out): as steep as
 *  one terrain cell can show; a retaining wall where it is tall. */
export const BED_DROP = 2;
/** A road's bed lies this far under its surface (m). */
export const BED_DEPTH = .07;
/** A raised profile shorter than this above the line's own profile is not fill (m). */
export const RAISE_MIN = .3;
/** A ramp with less room than its class grade needs (the line ends at a junction first) may
 *  climb this steeply (m per m). */
export const RAMP_GRADE_MAX = .12;

/** Steepest grade an approach climbs at, by class: motorways and trunk roads 4 %, main roads
 *  5.5 %, tertiary 6 %, minor streets, paths and cycle tracks 8 %, rails 2 %. */
export function approachGrade(kind: number, rail = false): number {
  if (rail) return .02;
  return kind <= RoadKind.Trunk ? .04 : kind <= RoadKind.Secondary ? .055 : kind === RoadKind.Tertiary ? .06 : .08;
}

/** Ground beside fill whose top stands at `top` and is flat to `half` from the centre line: the
 *  side slope down to `natural` (never below it). */
export function fillGround(natural: number, top: number, d: number, half: number): number {
  return Math.max(natural, top - Math.max(0, d - half) / SIDE_SLOPE);
}

/**
 * A line's profile lifted to meet raised points: each contact (vertex index, height) lifts the
 * line to that height, falling away along the line at `grade` until the line's own profile is
 * higher. `st` is the arc length at each vertex. `room` (optional, per contact) is how far the
 * lift may run before the line must be back on its own profile (a ramp ending at a junction): the
 * grade steepens to fit, up to RAMP_GRADE_MAX.
 */
export function raisedProfile(base: ArrayLike<number>, st: ArrayLike<number>, contacts: readonly { i: number; y: number; room?: number }[], grade: number): Float32Array {
  const n = base.length, out = Float32Array.from(base);
  for (const c of contacts) {
    const rise = c.y - base[c.i];
    if (!(rise > 0)) continue;
    const g = c.room !== undefined && c.room > 0 ? Math.min(RAMP_GRADE_MAX, Math.max(grade, rise / c.room)) : grade;
    for (let i = 0; i < n; i++) { const y = c.y - g * Math.abs(st[i] - st[c.i]); if (y > out[i]) out[i] = y; }
  }
  return out;
}

/**
 * Raised roads as fill: each segment carries its top height at both ends and the half width of its
 * flat top; a line's end marked square meets a deck: the fill stops at the abutment, square across
 * the top, and falls away beyond it at the side slope (spill-through). `height(x, z)` is the
 * highest fill ground at a point (-Infinity where there is none).
 */
export class FillGrid {
  private cells = new Map<number, number[]>();
  /** Per segment: ax, az, ay, bx, bz, by, half, line. */
  private readonly s: number[] = [];
  /** Per line, its square ends' end lines: point and outward unit direction (NaN where round). */
  private readonly cuts: number[] = [];
  constructor(private readonly cell = 48) {}
  get size() { return this.s.length / 8; }
  private key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  /** A raised line: vertices, top heights, the top's half width, how far its top stands above
   *  the ground at most (its slopes' reach), which segments are raised, square start and end. */
  addLine(x: ArrayLike<number>, z: ArrayLike<number>, y: ArrayLike<number>, half: number, drop: number, raised: (i: number) => boolean, squareStart: boolean, squareEnd: boolean) {
    const n = x.length, line = this.cuts.length / 8, pad = half + Math.max(0, drop) * SIDE_SLOPE + 1;
    const cut = (i: number, j: number, on: boolean) => { if (!on) return [NaN, NaN, NaN, NaN]; const dx = x[i] - x[j], dz = z[i] - z[j], l = Math.hypot(dx, dz) || 1; return [x[i], z[i], dx / l, dz / l]; };
    this.cuts.push(...cut(0, 1, squareStart), ...cut(n - 1, n - 2, squareEnd));
    for (let i = 1; i < n; i++) {
      if (!raised(i)) continue;
      const id = this.s.length / 8, ax = x[i - 1], az = z[i - 1], bx = x[i], bz = z[i];
      this.s.push(ax, az, y[i - 1], bx, bz, y[i], half, line);
      const x0 = Math.floor((Math.min(ax, bx) - pad) / this.cell), x1 = Math.floor((Math.max(ax, bx) + pad) / this.cell);
      const z0 = Math.floor((Math.min(az, bz) - pad) / this.cell), z1 = Math.floor((Math.max(az, bz) + pad) / this.cell);
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) { const k = this.key(cx, cz); let list = this.cells.get(k); if (!list) this.cells.set(k, list = []); list.push(id); }
    }
  }
  /** Fill ground at (x, z): the highest of each segment's top less its slope beyond the flat top;
   *  past a square end, measured from the end line (across the top's width), from no other segment. */
  height(x: number, z: number): number {
    const list = this.cells.get(this.key(Math.floor(x / this.cell), Math.floor(z / this.cell)));
    if (!list) return -Infinity;
    const s = this.s, c = this.cuts;
    let best = -Infinity;
    for (const id of list) {
      const o = id * 8, ax = s[o], az = s[o + 1], bx = s[o + 3], bz = s[o + 4], half = s[o + 6], k = s[o + 7] * 8;
      let run = -1, top = 0;
      for (const e of [k, k + 4]) {
        if (!(c[e] === c[e])) continue;
        const along = (x - c[e]) * c[e + 2] + (z - c[e + 1]) * c[e + 3];
        if (along <= 0) continue;
        // Beyond this square end: only the end's own segment counts, from the end line.
        const atA = Math.hypot(ax - c[e], az - c[e + 1]) < 1e-3, atB = Math.hypot(bx - c[e], bz - c[e + 1]) < 1e-3;
        if (!atA && !atB) { run = Infinity; break; }
        const lateral = Math.abs((x - c[e]) * c[e + 3] - (z - c[e + 1]) * c[e + 2]);
        run = Math.hypot(along, Math.max(0, lateral - half)); top = atA ? s[o + 2] : s[o + 5];
        break;
      }
      if (run === Infinity) continue;
      if (run < 0) {
        const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz, t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
        top = s[o + 2] + (s[o + 5] - s[o + 2]) * t;
        if (top <= best) continue;
        run = Math.max(0, Math.hypot(x - (ax + dx * t), z - (az + dz * t)) - half);
      }
      const y = top - run / SIDE_SLOPE;
      if (y > best) best = y;
    }
    return best;
  }
}

// ─── levels of the mapped network ────────────────────────────────────

/** A mapped line as the levels see it (worldField's PreparedLine). */
export interface LevelLine {
  kind: number; width: number; bridge: boolean; rail: boolean; ride?: true; synthetic?: true; flat?: true; pier?: 0 | 1 | 2; deck?: number; depth?: number;
  x: Float32Array; z: Float32Array; y: Float32Array;
}
/** What the levels need from the world: lines near a box, the ride nearest a point (its height,
 *  distance and half width, within some tens of metres) and the ride where it is on a deck. */
export interface LevelWorld {
  lines: readonly LevelLine[];
  near(minX: number, minZ: number, maxX: number, maxZ: number): Iterable<LevelLine>;
  ride?: (x: number, z: number) => { y: number; d: number; half?: number } | null;
  riddenDeck?: (x: number, z: number) => { y: number; d: number } | null;
}
/** Headroom under a mapped deck over a street, a rail or the ride, below its girder (m). */
export const DECK_CLEARANCE = 4.5;
/** Ends of lines this close meet (m). */
const END_JOIN = 2;
/** A line touches the ride within the ride's half width and this much more (m). */
const RIDE_TOUCH = 1.5;
/** A line continues another at an end when it runs on this straight (cosine): only continuations
 *  carry a climb on (side paths at a deck's end or along a ramp keep their level; fill stops at them). */
const ON_STRAIGHT = .7;
/** A street, rail or the ride passes under a deck well away from the deck's ends (at least this
 *  far in: nearer an end the deck is on the ground, as mapped, and paths there go round it), with
 *  its centre line under the deck (within its half width, or this near a narrow deck's vertices,
 *  which lie up to 2 m either side of a crossing), across it rather than alongside (m, cosine). */
const UNDER_IN = 25, UNDER_NEAR = 2.2, UNDER_ACROSS = .7;
/** The ride keeps its headroom under a deck anywhere but the deck's last few metres (m). */
const RIDE_UNDER_IN = 3;

const arcLength = (l: LevelLine) => { const n = l.x.length, st = new Float32Array(n); for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(l.x[i] - l.x[i - 1], l.z[i] - l.z[i - 1]); return st; };
/** Nearest point of a line to (x, z) within `reach`: its height, whether it is an end vertex and
 *  the line's direction there. */
function nearestOn(l: LevelLine, x: number, z: number, reach: number): { y: number; end: boolean; ux: number; uz: number } | null {
  let best = reach * reach, y = 0, end = false, ux = 0, uz = 0;
  for (let i = 1; i < l.x.length; i++) {
    const ax = l.x[i - 1], az = l.z[i - 1], dx = l.x[i] - ax, dz = l.z[i] - az, len2 = dx * dx + dz * dz;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0, px = ax + dx * t - x, pz = az + dz * t - z, d2 = px * px + pz * pz;
    if (d2 < best) { best = d2; y = l.y[i - 1] + (l.y[i] - l.y[i - 1]) * t; end = (i === 1 && t === 0) || (i === l.x.length - 1 && t === 1); const len = Math.sqrt(len2) || 1; ux = dx / len; uz = dz / len; }
  }
  return best < reach * reach ? { y, end, ux, uz } : null;
}

/**
 * Mapped decks clear what passes under them: where a street, a rail or the ride crosses under a
 * deck (away from its ends), the deck rises to DECK_CLEARANCE plus its girder above it, easing
 * back along the deck at its class's grade. (The elevation data has no embankments, so a deck
 * taken from the ground at its ends could cross a street, or the ride, at head height.)
 */
export function clearDecks(world: LevelWorld) {
  for (const deck of world.lines) {
    if (!deck.bridge || deck.ride || deck.pier !== undefined || deck.deck === undefined) continue;
    const n = deck.x.length, st = arcLength(deck), half = deck.width / 2, depth = deck.depth ?? .7, need: { i: number; y: number }[] = [];
    for (let i = 0; i < n; i++) {
      const inside = Math.min(st[i], st[n - 1] - st[i]);
      if (inside < RIDE_UNDER_IN) continue;
      const x = deck.x[i], z = deck.z[i];
      let under = -Infinity;
      const r = world.ride?.(x, z);
      if (r && r.d < half + (r.half ?? 2) + .5 && !world.riddenDeck?.(x, z)) under = r.y;
      const j = Math.min(n - 1, i + 1), k = Math.max(0, i - 1), l = Math.hypot(deck.x[j] - deck.x[k], deck.z[j] - deck.z[k]) || 1, tx = (deck.x[j] - deck.x[k]) / l, tz = (deck.z[j] - deck.z[k]) / l;
      if (inside >= UNDER_IN) for (const other of world.near(x - half - 8, z - half - 8, x + half + 8, z + half + 8)) {
        if (other === deck || other.bridge || other.flat || other.ride || other.synthetic || (!other.rail && other.kind > RoadKind.Service)) continue;
        const hit = nearestOn(other, x, z, Math.max(half - .3, UNDER_NEAR));
        if (hit && !hit.end && Math.abs(hit.ux * tx + hit.uz * tz) < UNDER_ACROSS) under = Math.max(under, hit.y);
      }
      if (under + DECK_CLEARANCE + depth > deck.y[i]) need.push({ i, y: under + DECK_CLEARANCE + depth });
    }
    if (need.length) deck.y.set(raisedProfile(deck.y, st, need, approachGrade(deck.kind, deck.rail)));
  }
}

/**
 * Roads climb to what they meet above them: a deck end standing above the road it continues into
 * (its approach), and the ride where the ride stands above the road (a street joining or crossing
 * a ramp); then the road continuing a road so raised, straight on. Each raised line keeps its class's grade (a line ending at
 * a junction before the climb is done steepens, up to RAMP_GRADE_MAX). Heights are changed in
 * place; returns the fill (flat top, side slopes, square ends at decks) and, per raised line, how
 * far each vertex was raised.
 */
export function raiseApproaches(world: LevelWorld): { fills: FillGrid; raised: Map<LevelLine, Float32Array> } {
  const fills = new FillGrid(), raised = new Map<LevelLine, Float32Array>(), square = new Map<LevelLine, Set<number>>();
  const ground = world.lines.filter(l => !l.bridge && !l.ride && !l.synthetic && l.x.length >= 2);
  const base = new Map<LevelLine, Float32Array>(ground.map(l => [l, Float32Array.from(l.y)]));
  const st = new Map<LevelLine, Float32Array>(ground.map(l => [l, arcLength(l)]));
  // Ends meeting at a point (a continuation has exactly one other line there).
  const endsNear = (x: number, z: number, not: LevelLine) => { let k = 0; for (const o of world.near(x - END_JOIN, z - END_JOIN, x + END_JOIN, z + END_JOIN)) { if (o === not || o.bridge) continue; const m = o.x.length - 1; if (Math.hypot(o.x[0] - x, o.z[0] - z) < END_JOIN || Math.hypot(o.x[m] - x, o.z[m] - z) < END_JOIN) k++; } return k; };
  const contacts = new Map<LevelLine, { i: number; y: number; room?: number }[]>();
  const add = (l: LevelLine, i: number, y: number, room?: number) => { if (y - l.y[i] < RAISE_MIN) return false; let list = contacts.get(l); if (!list) contacts.set(l, list = []); list.push({ i, y, room }); return true; };
  // A contact at an end: the far end decides the room (a single continuation carries the climb on).
  const endRoom = (l: LevelLine, i: number) => { const m = l.x.length - 1, far = i === 0 ? m : 0; return endsNear(l.x[far], l.z[far], l) === 1 ? undefined : st.get(l)![m]; };
  // Unit direction leaving a line at end vertex i, a few metres in.
  const inward = (l: LevelLine, i: number) => { const m = l.x.length - 1, step = i === 0 ? 1 : -1; let j = i + step; while (j > 0 && j < m && Math.hypot(l.x[j] - l.x[i], l.z[j] - l.z[i]) < 3) j += step; const dx = l.x[j] - l.x[i], dz = l.z[j] - l.z[i], len = Math.hypot(dx, dz) || 1; return [dx / len, dz / len]; };
  // Whether line l, at its end i, runs straight on from end e of line r (away from r).
  const continues = (r: LevelLine, e: number, l: LevelLine, i: number) => { const [ax, az] = inward(r, e), [bx, bz] = inward(l, i); return -(ax * bx + az * bz) >= ON_STRAIGHT; };
  // Deck ends.
  for (const deck of world.lines) {
    if (!deck.bridge || deck.ride || deck.pier !== undefined || deck.deck === undefined) continue;
    for (const e of [0, deck.x.length - 1]) {
      const x = deck.x[e], z = deck.z[e], y = deck.y[e];
      for (const l of world.near(x - END_JOIN, z - END_JOIN, x + END_JOIN, z + END_JOIN)) {
        if (l.bridge || l.ride || l.synthetic || !base.has(l)) continue;
        const m = l.x.length - 1, i = Math.hypot(l.x[0] - x, l.z[0] - z) < END_JOIN ? 0 : Math.hypot(l.x[m] - x, l.z[m] - z) < END_JOIN ? m : -1;
        if (i >= 0 && continues(deck, e, l, i) && add(l, i, y, endRoom(l, i))) { let s = square.get(l); if (!s) square.set(l, s = new Set()); s.add(i); }
      }
    }
  }
  // The raised ride (not where it is on its own deck: those roads pass under).
  if (world.ride) for (const l of ground) for (let i = 0; i < l.x.length; i++) {
    const r = world.ride(l.x[i], l.z[i]);
    if (r && r.d < (r.half ?? 3) + RIDE_TOUCH && r.y - l.y[i] >= RAISE_MIN && !world.riddenDeck?.(l.x[i], l.z[i])) add(l, i, r.y);
  }
  // Raise, then carry the climb on into lines ending on a raised one, until nothing changes.
  const apply = () => {
    const changed: LevelLine[] = [];
    for (const [l, list] of contacts) {
      const y = raisedProfile(l.y, st.get(l)!, list, approachGrade(l.kind, l.rail));
      let moved = false;
      for (let i = 0; i < y.length; i++) if (y[i] > l.y[i] + 1e-4) { l.y[i] = y[i]; moved = true; }
      if (moved) changed.push(l);
    }
    contacts.clear();
    return changed;
  };
  for (let pass = 0, changed = apply(); changed.length && pass < 8; pass++, changed = apply()) {
    for (const r of changed) {
      const b = base.get(r)!;
      for (const k of [0, r.x.length - 1]) {
        if (r.y[k] - b[k] < RAISE_MIN) continue;
        for (const l of world.near(r.x[k] - END_JOIN, r.z[k] - END_JOIN, r.x[k] + END_JOIN, r.z[k] + END_JOIN)) {
          if (l === r || !base.has(l)) continue;
          const m = l.x.length - 1;
          for (const i of [0, m]) if (Math.hypot(l.x[i] - r.x[k], l.z[i] - r.z[k]) < END_JOIN && continues(r, k, l, i)) add(l, i, r.y[k], endRoom(l, i));
        }
      }
    }
  }
  // Fill under every raised segment.
  for (const [l, b] of base) {
    const n = l.x.length, lift = new Float32Array(n);
    let any = false;
    for (let i = 0; i < n; i++) { lift[i] = Math.max(0, l.y[i] - b[i]); any ||= lift[i] > .05; }
    if (!any) continue;
    raised.set(l, lift);
    const ends = square.get(l), half = l.width / 2 + (l.rail ? 1.4 : .6) + (!l.rail && l.kind >= RoadKind.Path ? FILL_TOP_PATH : FILL_TOP);
    // Its top is the road's bed, as the beds of roads on the ground (`WorldField.shape`).
    fills.addLine(l.x, l.z, l.y.map(v => v - BED_DEPTH), half, Math.max(...lift) + 4, i => lift[i - 1] > .05 || lift[i] > .05, !!ends?.has(0), !!ends?.has(n - 1));
  }
  return { fills, raised };
}
