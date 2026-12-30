// Streets fitted to the ways mapped beside them, for every street of a route world (from their
// calibrated widths, `streetWidth`: the client leaves one-network worlds as they come).
//
// A sidewalk mapped as its own way beside a street belongs to that street. The street's
// cross-section absorbs it: its sidewalk band runs from the kerb out to the mapped sidewalk's
// outer edge (keeping a verge where the way lies clear of the kerb), straight along the street's
// own centre line, and the way itself is flagged `sidewalk` and not drawn. Offsets are measured
// robustly: the median over each stretch of the street along which a sidewalk is mapped, never
// per vertex, so a sidewalk traced with jitter gives a straight band.
//
// Tagged lanes and class widths often disagree with the geometry mapped around a street (a
// sidewalk traced 4.4 m from the centre line of a street tagged with four lanes, the two halves
// of a dual carriageway closer than their lane counts allow). The mapped geometry wins where it is
// consistent: along a stretch, the carriageway reaches no further than the median inner edge of
// the way beside it less a kerb (another carriageway: half the gap between the centre lines less
// the kerb). Never narrower than one lane each way (one lane on a one-way street); a street
// narrowed below what its lanes need for their markings keeps fewer lanes (a two-way street two).
// A street is measured along the chain of pieces its way was split into (they continue one another
// at their nodes), so its pieces agree. A way lying on a street's centre line over most of its
// length is a duplicate mapping: it stays among the roads, flagged `dup`.

import { RoadKind, type RouteWorld, type StreetSection, type WorldRoad } from "@shared/routeWorld";
import { SIDEWALK_BY_KIND, streetWidth } from "@shared/rideSection";

/** Kerb between a carriageway and the way beside it (m). */
export const KERB_GAP = .15;
/** Narrowest carriageway: one lane of this width each way (m). Old-town streets run 4.5–5 m between
 *  their mapped sidewalks; a wider floor laid the carriageway over them. */
export const LANE_MIN = 2.25;
/** Lanes narrower than LANE_MARK carry no markings between them: a narrowed street keeps fewer
 *  lanes (a two-way street keeps one each way, its centre line). What a street needs for its
 *  markings: LANE_NEED per tagged lane, else CENTRE_LINE for a main street (m). */
const LANE_MARK = 2.5, CENTRE_LINE = 5.5, LANE_NEED = 3;
/** A way beside a street is consistently there when its offsets along a stretch spread (between the
 *  quartiles) by at most this; only then may it narrow the street below what its markings need (m). */
const CONSISTENT = 1;
/** A way beside a street counts along a stretch at least this long (m); shorter gaps in it (drives,
 *  a crossing) do not break it. A street shorter than 2 × ALONGSIDE counts what lies beside at
 *  least half of it (and SHORT_PIECE m). */
const ALONGSIDE = 15, SHORT_PIECE = 5;
/** Parallel: the directions' cosine at least this; pieces meeting at a node at least this straight
 *  on (cosine) continue one another. */
const PARALLEL = .9, CHAIN_STRAIGHT = .85;
/** A way this near a street's centre line (m) over DUP_SHARE of its length duplicates it. */
const DUP_DISTANCE = 1, DUP_SHARE = .7;
/** Width changes up to this (m) along a street take the narrowest; larger ones split it. */
const SPLIT_CHANGE = 1;
/** Street pieces sampled at most this long (m). */
const PIECE = 3;
/** Beside a shared end point (a junction, a fork, the next piece of the same way) this far (m),
 *  the ways meeting there are not beside each other. */
const JOINT = 30;
/** An end within this of another way's centre line (m) meets it there. */
const MEET = .5;
/** A footway or path whose inner edge lies at most HUG beyond the street's (tagged) kerb, or where
 *  the street layout maps a sidewalk on that side, is its sidewalk; further out it is a way of its
 *  own (a park path, a promenade) (m). */
const HUG = 3;
/** Absorbed sidewalk bands: a gap to the kerb narrower than VERGE is paved (the band starts at the
 *  kerb); a band is at least WALK_MIN wide, and the class's width where the way wanders beside the
 *  street (its offsets spread by more than CONSISTENT) (m). */
const VERGE = 1, WALK_MIN = 1.5;
/** A sidewalk way's pieces within this of where a street absorbed it (m) are that sidewalk. */
const ABSORBED = 2.5;
/** Where building fronts stand at most FRONTAGE beyond an absorbed sidewalk's outer edge along most
 *  of a stretch (FRONT_SHARE of it), the paving reaches them (the strip before a facade is paved)
 *  (m). */
const FRONTAGE = 3, FRONT_SHARE = .6;

const isStreet = (r: WorldRoad) => r.kind <= RoadKind.Service && !r.tunnel && !r.dup;
/** A paved footway or path that is not the ride's: it can be a street's sidewalk. */
const isSidewalk = (r: WorldRoad) => (r.kind === RoadKind.Footway || r.kind === RoadKind.Path) && !r.unpaved && !r.ride && !r.bridge && !r.tunnel && !r.dup;
const round = (v: number) => Math.round(v * 10) / 10 || 0;
const quarter = (v: number) => Math.round(v * 4) / 4 || 0;
/** The q-quantile of a list (linear between neighbours). */
const quantile = (v: readonly number[], q: number) => { const s = [...v].sort((a, b) => a - b), f = (s.length - 1) * q, i = Math.floor(f); return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (f - i) : s[i]; };
const median = (v: readonly number[]) => quantile(v, .5);
/** Spread of a list between its quartiles. */
const spread = (v: readonly number[]) => quantile(v, .75) - quantile(v, .25);

interface Seg { road: number; seg: number; ax: number; az: number; bx: number; bz: number }
class Grid {
  private cells = new Map<number, number[]>(); readonly segs: Seg[] = [];
  private stamp = new Uint32Array(0); private visit = 0;
  private key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  constructor(private cell = 24) {}
  add(s: Seg) {
    const id = this.segs.length; this.segs.push(s);
    for (let cx = Math.floor(Math.min(s.ax, s.bx) / this.cell); cx <= Math.floor(Math.max(s.ax, s.bx) / this.cell); cx++)
      for (let cz = Math.floor(Math.min(s.az, s.bz) / this.cell); cz <= Math.floor(Math.max(s.az, s.bz) / this.cell); cz++) { const k = this.key(cx, cz); let l = this.cells.get(k); if (!l) this.cells.set(k, l = []); l.push(id); }
  }
  near(x: number, z: number, r: number, visit: (s: Seg) => void) {
    if (this.stamp.length < this.segs.length) this.stamp = new Uint32Array(this.segs.length);
    const mark = ++this.visit;
    for (let cx = Math.floor((x - r) / this.cell); cx <= Math.floor((x + r) / this.cell); cx++)
      for (let cz = Math.floor((z - r) / this.cell); cz <= Math.floor((z + r) / this.cell); cz++)
        for (const id of this.cells.get(this.key(cx, cz)) ?? []) if (this.stamp[id] !== mark) { this.stamp[id] = mark; visit(this.segs[id]); }
  }
}

/** Pieces of a polyline of at most PIECE m (never across a vertex): segment start index, parameter
 *  range, middle, unit direction and length. */
function pieces(pts: readonly number[]) {
  const out: { i: number; t0: number; t1: number; x: number; z: number; tx: number; tz: number; len: number }[] = [];
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const dx = pts[i + 2] - pts[i], dz = pts[i + 3] - pts[i + 1], len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const m = Math.max(1, Math.ceil(len / PIECE));
    for (let k = 0; k < m; k++) out.push({ i, t0: k / m, t1: (k + 1) / m, x: pts[i] + dx * (k + .5) / m, z: pts[i + 1] + dz * (k + .5) / m, tx: dx / len, tz: dz / len, len: len / m });
  }
  return out;
}

/** Nearest interior point of a segment to (x, z) along a direction: lateral offset (left of
 *  (tx, tz) positive), |cos| and the foot of the perpendicular, or null where it misses it. */
function beside(s: Seg, x: number, z: number, tx: number, tz: number) {
  const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz;
  if (l2 < 1e-9) return null;
  const t = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
  if (t < 0 || t > 1) return null;
  const px = s.ax + dx * t - x, pz = s.az + dz * t - z, l = Math.sqrt(l2);
  // Left of (tx, tz) with x east and z south (y up): (tz, -tx).
  return { lat: px * tz - pz * tx, cos: Math.abs((dx * tx + dz * tz) / l), fx: s.ax + dx * t, fz: s.az + dz * t };
}

/** Flags steadied along a line of pieces: gaps shorter than ALONGSIDE inside a stretch are filled,
 *  stretches shorter than ALONGSIDE (or, on a short line, than half of it) are dropped. */
function steady(flags: boolean[], lengths: readonly number[]): boolean[] {
  const out = flags.slice(), total = lengths.reduce((a, b) => a + b, 0), keep = Math.max(SHORT_PIECE, Math.min(ALONGSIDE, total / 2));
  const runs = (v: boolean) => { const list: { from: number; to: number; len: number }[] = []; for (let k = 0; k < out.length;) { if (out[k] !== v) { k++; continue; } let e = k, len = 0; while (e < out.length && out[e] === v) len += lengths[e++]; list.push({ from: k, to: e, len }); k = e; } return list; };
  for (const gap of runs(false)) if (gap.from > 0 && gap.to < out.length && gap.len < ALONGSIDE) out.fill(true, gap.from, gap.to);
  for (const run of runs(true)) if (run.len < keep) out.fill(false, run.from, run.to);
  return out;
}

const importance = (r: WorldRoad) => (isStreet(r) ? 0 : 100) + r.kind - r.width / 100;

/** The world with every street's width fitted to the ways mapped beside it, the sidewalks mapped
 *  beside streets absorbed into them (flagged `sidewalk`) and duplicates flagged; streets split
 *  where the fitted width changes by more than SPLIT_CHANGE. */
export function fitCarriageways(world: RouteWorld): RouteWorld {
  // From the calibrated class widths the client draws streets at (`streetWidth`).
  const roads = world.roads.map(r => ({ ...r, width: streetWidth(r.kind, r.width) })), grid = new Grid(), fronts = new Grid(16);
  // Building outlines, for the paving before their fronts.
  world.buildings.forEach((b, i) => { const r = b.ring, n = r.length / 2; for (let k = 0, j = n - 1; k < n; j = k++) fronts.add({ road: i, seg: k, ax: r[j * 2], az: r[j * 2 + 1], bx: r[k * 2], bz: r[k * 2 + 1] }); });
  /** How far along the ray from (x, z) in direction (nx, nz) the first building outline is, up to `reach` (Infinity: none). */
  const front = (x: number, z: number, nx: number, nz: number, reach: number) => {
    let best = Infinity;
    fronts.near(x + nx * reach / 2, z + nz * reach / 2, reach / 2 + 1, s => {
      const dx = s.bx - s.ax, dz = s.bz - s.az, den = nx * dz - nz * dx;
      if (Math.abs(den) < 1e-9) return;
      const t = ((s.ax - x) * dz - (s.az - z) * dx) / den, u = ((s.ax - x) * nz - (s.az - z) * nx) / den;
      if (t >= 0 && t <= reach && u >= 0 && u <= 1 && t < best) best = t;
    });
    return best;
  };
  roads.forEach((r, road) => { if (!r.tunnel) for (let i = 2; i < r.pts.length; i += 2) grid.add({ road, seg: i - 2, ax: r.pts[i - 2], az: r.pts[i - 1], bx: r.pts[i], bz: r.pts[i + 1] }); });
  /** Where roads `r` and `o` meet: an end of either lying on the other (a fork, a way leaving from
   *  a street's side, the next piece of a way). Cached per pair. */
  const meets = new Map<number, number[]>();
  const onLine = (x: number, z: number, pts: readonly number[]) => { for (let i = 2; i < pts.length; i += 2) { const ax = pts[i - 2], az = pts[i - 1], dx = pts[i] - ax, dz = pts[i + 1] - az, l2 = dx * dx + dz * dz, t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0; if (Math.hypot(ax + dx * t - x, az + dz * t - z) < MEET) return true; } return false; };
  const meeting = (r: number, o: number) => {
    const key = r * roads.length + o;
    let list = meets.get(key);
    if (!list) {
      list = [];
      const a = roads[r].pts, b = roads[o].pts;
      for (const [x, z] of [[a[0], a[1]], [a.at(-2)!, a.at(-1)!]]) if (onLine(x, z, b)) list.push(x, z);
      for (const [x, z] of [[b[0], b[1]], [b.at(-2)!, b.at(-1)!]]) if (onLine(x, z, a)) list.push(x, z);
      meets.set(key, list);
    }
    return list;
  };
  /** Road `o` meets road `r` within JOINT of (x, z): there they are not beside each other. */
  const joined = (r: number, o: number, x: number, z: number) => {
    const list = meeting(r, o);
    for (let i = 0; i < list.length; i += 2) if (Math.hypot(list[i] - x, list[i + 1] - z) <= JOINT) return true;
    return false;
  };

  // Duplicates: a way on a more important way's centre line over most of its length.
  roads.forEach((n, ni) => {
    if (n.tunnel || n.ride) return;
    let total = 0, on = 0;
    for (const p of pieces(n.pts)) {
      total += p.len;
      let hit = false;
      grid.near(p.x, p.z, DUP_DISTANCE, s => {
        if (hit || s.road === ni || !!roads[s.road].bridge !== !!n.bridge || roads[s.road].dup || importance(roads[s.road]) >= importance(n)) return;
        const b = beside(s, p.x, p.z, p.tx, p.tz);
        if (b && b.cos > PARALLEL && Math.abs(b.lat) < DUP_DISTANCE) hit = true;
      });
      if (hit) on += p.len;
    }
    if (total > 0 && on / total >= DUP_SHARE) n.dup = 1;
  });

  const sections = (world.sections ?? []).slice(), sectionKey = new Map(sections.map((s, i) => [JSON.stringify(s), i]));
  const sectionId = (s: StreetSection) => { const k = JSON.stringify(s); let id = sectionKey.get(k); if (id === undefined) { id = sections.length; sections.push(s); sectionKey.set(k, id); } return id; };
  /** Where streets absorbed each sidewalk way: feet of the perpendiculars, per way. */
  const absorbed = new Map<number, number[]>();
  // Every street piece sampled: per piece and side (0 left, 1 right of the road's direction) the
  // sidewalk beside (nearest inner edge), and the narrowest half width another way beside allows
  // (another carriageway, a cycle track, a path that is not a sidewalk).
  type Walk = { road: number; inner: number; outer: number; fx: number; fz: number };
  type Part = ReturnType<typeof pieces>[number];
  const sampled = new Map<number, { parts: Part[]; walk: (Walk | null)[][]; cap: number[][] }>();
  roads.forEach((r, ri) => {
    if (!isStreet(r)) return;
    const half = r.width / 2, parts = pieces(r.pts);
    const walk = parts.map(() => [null, null] as (Walk | null)[]), cap = parts.map(() => [Infinity, Infinity]);
    parts.forEach((p, k) => {
      grid.near(p.x, p.z, Math.max(half * 2, half + HUG + 4) + 4, s => {
        const o = roads[s.road];
        if (s.road === ri || o.dup || o.tunnel || !!o.bridge !== !!r.bridge || (o.layer ?? 0) !== (r.layer ?? 0)) return;
        const b = beside(s, p.x, p.z, p.tx, p.tz);
        if (!b || b.cos < PARALLEL || joined(ri, s.road, p.x, p.z)) return;
        const side = b.lat > 0 ? 0 : 1, d = Math.abs(b.lat), oh = o.width / 2;
        if (isStreet(o)) { const allows = d / 2 - KERB_GAP; if (allows < half) cap[k][side] = Math.min(cap[k][side], allows); return; }
        if (d <= DUP_DISTANCE) return;
        // Where the layout maps this side's sidewalk (offsets from the tagged kerb).
        const id = r.sec?.[p.i / 2] ?? -1, band = id >= 0 ? sections[id]?.walk : undefined, mapped = band && band[side * 2] >= 0 && band[side * 2 + 1] > band[side * 2] ? [half + band[side * 2], half + band[side * 2 + 1]] : null;
        if (d - oh > half + HUG && !(isSidewalk(o) && mapped && d - oh < mapped[1] && d + oh > mapped[0])) return;
        if (isSidewalk(o)) { const w = walk[k][side]; if (!w || d - oh < w.inner) walk[k][side] = { road: s.road, inner: d - oh, outer: d + oh, fx: b.fx, fz: b.fz }; }
        else cap[k][side] = Math.min(cap[k][side], d - oh - KERB_GAP);
      });
    });
    sampled.set(ri, { parts, walk, cap });
  });

  // Streets run on through the pieces a way was split into (at the ride's joins, where the layout
  // changes): the pieces that continue one another at a node (same class and level, nearly
  // straight on) are one chain, measured as one.
  const endKey = (x: number, z: number) => `${Math.round(x * 20)},${Math.round(z * 20)}`;
  const nodes = new Map<string, { road: number; end: 0 | 1; dx: number; dz: number }[]>();
  for (const [ri, { parts }] of sampled) {
    if (!parts.length) continue;
    const r = roads[ri], n = r.pts.length;
    for (const end of [0, 1] as const) {
      const p = end ? parts[parts.length - 1] : parts[0], dx = end ? -p.tx : p.tx, dz = end ? -p.tz : p.tz, key = end ? endKey(r.pts[n - 2], r.pts[n - 1]) : endKey(r.pts[0], r.pts[1]);
      let list = nodes.get(key); if (!list) nodes.set(key, list = []); list.push({ road: ri, end, dx, dz });
    }
  }
  const partner = new Map<number, { road: number; end: 0 | 1 }>(), endId = (road: number, end: number) => road * 2 + end;
  for (const list of nodes.values()) {
    if (list.length < 2) continue;
    const pairs: [number, number, number][] = [];
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const A = list[a], B = list[b], ra = roads[A.road], rb = roads[B.road], dot = A.dx * B.dx + A.dz * B.dz;
      if (A.road !== B.road && ra.kind === rb.kind && !!ra.bridge === !!rb.bridge && (ra.layer ?? 0) === (rb.layer ?? 0) && dot < -CHAIN_STRAIGHT) pairs.push([dot, a, b]);
    }
    pairs.sort((x, y) => x[0] - y[0]);
    const used = new Set<number>();
    for (const [, a, b] of pairs) if (!used.has(a) && !used.has(b)) { used.add(a); used.add(b); partner.set(endId(list[a].road, list[a].end), { road: list[b].road, end: list[b].end }); partner.set(endId(list[b].road, list[b].end), { road: list[a].road, end: list[a].end }); }
  }
  // Chains, each road once, in order: `rev` walks a road from its last vertex to its first.
  const chains: { road: number; rev: boolean }[][] = [], inChain = new Set<number>();
  for (const ri of sampled.keys()) {
    if (inChain.has(ri)) continue;
    // Back to an end with no partner (or round a loop to where it started).
    let start = ri, rev = false;
    const seen = new Set<number>([ri]);
    for (;;) {
      const prev = partner.get(endId(start, rev ? 1 : 0));
      if (!prev || seen.has(prev.road) || inChain.has(prev.road)) break;
      start = prev.road; rev = prev.end === 0; seen.add(start);
    }
    const chain: { road: number; rev: boolean }[] = [];
    let road = start, back = rev;
    while (!inChain.has(road)) {
      inChain.add(road); chain.push({ road, rev: back });
      const next = partner.get(endId(road, back ? 0 : 1));
      if (!next) break;
      road = next.road; back = next.end === 1;
    }
    chains.push(chain);
  }

  // Per chain: the sides steadied along it, then stretches of equal sides and tagged width, each
  // taking the medians of what lies beside it.
  type Result = { half: number; walks: ([number, number] | null)[] };
  const results = new Map<number, (Result | null)[]>();
  for (const chain of chains) {
    const entries: { road: number; k: number; rev: boolean }[] = [];
    for (const { road, rev } of chain) { const n = sampled.get(road)!.parts.length; for (let j = 0; j < n; j++) entries.push({ road, k: rev ? n - 1 - j : j, rev }); results.set(road, Array(n).fill(null)); }
    if (!entries.length) continue;
    const part = (e: { road: number; k: number }) => sampled.get(e.road)!.parts[e.k];
    const walkAt = (e: { road: number; k: number; rev: boolean }, side: number) => sampled.get(e.road)!.walk[e.k][e.rev ? 1 - side : side];
    const capAt = (e: { road: number; k: number; rev: boolean }, side: number) => sampled.get(e.road)!.cap[e.k][e.rev ? 1 - side : side];
    const halfAt = (e: { road: number }) => roads[e.road].width / 2;
    const lengths = entries.map(e => part(e).len);
    const hasWalk = [0, 1].map(side => steady(entries.map(e => !!walkAt(e, side)), lengths)), hasCap = [0, 1].map(side => steady(entries.map(e => capAt(e, side) < halfAt(e)), lengths));
    if ([0, 1].every(side => !hasWalk[side].some(v => v) && !hasCap[side].some(v => v))) continue;
    const sig = (j: number) => `${+hasWalk[0][j]}${+hasWalk[1][j]}${+hasCap[0][j]}${+hasCap[1][j]}|${halfAt(entries[j])}`;
    for (let k = 0; k < entries.length;) {
      let e = k; while (e < entries.length && sig(e) === sig(k)) e++;
      const list = entries.slice(k, e), r = roads[list[0].road], half = halfAt(list[0]);
      // What the street needs for its markings: its tagged lanes, else a main street's centre line.
      const own = list.map(x => roads[x.road].sec?.[part(x).i / 2]).filter((v): v is number => v !== undefined && v >= 0).map(v => sections[v]), lanes = own.find(s => s?.lanes)?.lanes;
      const oneway = own.some(s => !!s?.oneway), need = Math.min(half, lanes ? lanes * LANE_NEED / 2 : r.kind <= RoadKind.Tertiary && !oneway ? CENTRE_LINE / 2 : LANE_MIN);
      // Each way beside narrows the street to its median inner edge less a kerb; below what the
      // markings need only when it lies there consistently.
      let fitted = half;
      const narrow = (values: readonly number[]) => { const m = median(values); fitted = Math.min(fitted, spread(values) <= CONSISTENT ? m : Math.max(m, need)); };
      const walks: ([number, number] | null)[] = [null, null], outer: number[] = [0, 0], inner: number[] = [Infinity, Infinity], steadyWalk = [true, true];
      for (const side of [0, 1]) {
        if (hasWalk[side][k]) {
          const found = list.map(x => walkAt(x, side)).filter((w): w is Walk => !!w);
          if (found.length) { inner[side] = median(found.map(w => w.inner)); outer[side] = median(found.map(w => w.outer)); steadyWalk[side] = spread(found.map(w => w.inner)) <= CONSISTENT; narrow(found.map(w => w.inner - KERB_GAP)); }
          for (const w of found) { let l = absorbed.get(w.road); if (!l) absorbed.set(w.road, l = []); l.push(w.fx, w.fz); }
        }
        if (hasCap[side][k]) { const c = list.map(x => capAt(x, side)).filter(v => v < half); if (c.length) narrow(c); }
      }
      fitted = Math.max(Math.min(half, oneway ? LANE_MIN / 2 : LANE_MIN), fitted);
      for (const side of [0, 1]) if (Number.isFinite(inner[side])) {
        // A sidewalk mapped consistently reaches its way's outer edge; one wandering beside the
        // street (traced off its kerb) is the class's width.
        const gap = inner[side] - fitted, from = gap < VERGE ? 0 : quarter(gap);
        let to = Math.max(outer[side] - fitted, from + (steadyWalk[side] ? WALK_MIN : SIDEWALK_BY_KIND[r.kind] ?? WALK_MIN));
        // Up to the building fronts where they stand just beyond it.
        const reach: number[] = [];
        for (const x of list) {
          const p = part(x), rs = x.rev ? 1 - side : side, nx = rs ? -p.tz : p.tz, nz = rs ? p.tx : -p.tx, t = front(p.x + nx * (fitted + to), p.z + nz * (fitted + to), nx, nz, FRONTAGE);
          if (Number.isFinite(t)) reach.push(t);
        }
        if (reach.length >= FRONT_SHARE * list.length) to += Math.max(0, median(reach) - .05);
        walks[side] = [from, quarter(to)];
      }
      const ahead: Result = { half: fitted, walks }, back: Result = { half: fitted, walks: [walks[1], walks[0]] };
      for (const x of list) results.get(x.road)![x.k] = x.rev ? back : ahead;
      k = e;
    }
  }

  // Each street piece: stretches of equal results; those whose widths differ by up to
  // SPLIT_CHANGE share one (the narrowest).
  const streets = new Map<number, WorldRoad[]>();
  for (const [ri, { parts }] of sampled) {
    const r = roads[ri], half = r.width / 2, res = results.get(ri);
    if (!parts.length || !res || res.every(v => !v || (v.half >= half - 1e-6 && !v.walks[0] && !v.walks[1]))) { streets.set(ri, [r]); continue; }
    type Stretch = { from: number; to: number; half: number; walks: ([number, number] | null)[] };
    const stretches: Stretch[] = [], same = (a: Result | null, b: Result | null) => a === b;
    for (let k = 0; k < parts.length;) {
      let e = k; while (e < parts.length && same(res[e], res[k])) e++;
      stretches.push({ from: k, to: e - 1, half: res[k]?.half ?? half, walks: res[k]?.walks ?? [null, null] });
      k = e;
    }
    const groups: { from: number; to: number; half: number; max: number; stretches: Stretch[] }[] = [];
    for (const s of stretches) {
      const g = groups.at(-1);
      if (g && (Math.max(g.max, s.half) - Math.min(g.half, s.half)) * 2 <= SPLIT_CHANGE) { g.to = s.to; g.half = Math.min(g.half, s.half); g.max = Math.max(g.max, s.half); g.stretches.push(s); }
      else groups.push({ from: s.from, to: s.to, half: s.half, max: s.half, stretches: [s] });
    }
    const at = (k: number, t: number) => { const p = parts[k], i = p.i; return [round(r.pts[i] + (r.pts[i + 2] - r.pts[i]) * t), round(r.pts[i + 1] + (r.pts[i + 3] - r.pts[i + 1]) * t)]; };
    const out: WorldRoad[] = [];
    for (const g of groups) {
      const width = g.half < half - 1e-6 ? round(g.half * 2) : r.width, pts: number[] = [], sec: number[] = [];
      const push = (x: number, z: number, s: number) => { if (pts.length && pts.at(-2) === x && pts.at(-1) === z) return; if (pts.length) sec.push(s); pts.push(x, z); };
      const [x0, z0] = at(g.from, parts[g.from].t0); pts.push(x0, z0);
      for (const s of g.stretches) for (let k = s.from; k <= s.to; k++) {
        const p = parts[k], vertex = k === s.to || parts[k + 1].i !== p.i;
        if (!vertex) continue;
        const [x, z] = at(k, p.t1);
        push(x, z, section(r.sec?.[p.i / 2] ?? -1, s.walks, width, half - width / 2));
      }
      if (pts.length < 4) continue;
      const { sec: _, ...base } = r;
      out.push({ ...base, width, pts, ...(sec.some(v => v >= 0) ? { sec } : {}) });
    }
    streets.set(ri, out.length ? out : [r]);
  }
  /** A segment's section with the absorbed sidewalk bands and, on a narrowed carriageway, the lanes
   *  its width holds (-1: none, and nothing absorbed). A layout's sidewalk beyond a verge keeps its
   *  place when the kerb moves in by `shift`. */
  function section(id: number, walks: readonly ([number, number] | null)[], width: number, shift: number): number {
    const s: StreetSection = id >= 0 ? sections[id] : {};
    const verge = shift > 1e-6 && [0, 1].some(side => !walks[side] && (s.walk?.[side * 2] ?? 0) > 0);
    if (!walks[0] && !walks[1] && !verge && (!s.lanes || width >= s.lanes * LANE_MARK)) return id;
    const out: StreetSection = { ...s };
    if (walks[0] || walks[1] || verge) {
      const w = (s.walk?.slice() ?? [-1, -1, -1, -1]) as [number, number, number, number];
      walks.forEach((band, side) => {
        if (band) { w[side * 2] = band[0]; w[side * 2 + 1] = band[1]; }
        else if (w[side * 2] > 0) { w[side * 2] = quarter(w[side * 2] + shift); w[side * 2 + 1] = quarter(w[side * 2 + 1] + shift); }
      });
      out.walk = w;
    }
    if (s.lanes && width < s.lanes * LANE_MARK) {
      // A two-way street keeps a lane each way (its centre line).
      const lanes = Math.max(s.oneway ? 1 : Math.min(2, s.lanes), Math.min(s.lanes, Math.floor(width / LANE_MARK)));
      out.lanes = lanes;
      if (!s.oneway) out.backward = Math.min(lanes - 1, Math.max(lanes > 1 ? 1 : 0, Math.round((s.backward ?? s.lanes / 2) * lanes / s.lanes)));
    }
    return sectionId(out);
  }

  // Sidewalk ways: the stretches streets absorbed (and short bits between or beyond them, a
  // corner round a junction) are flagged and not drawn; the rest stays a way of its own.
  const out: WorldRoad[] = [];
  roads.forEach((r, ri) => {
    const fitted = streets.get(ri);
    if (fitted) { out.push(...fitted); return; }
    const feet = absorbed.get(ri);
    if (!feet || !isSidewalk(r)) { out.push(r); return; }
    const parts = pieces(r.pts);
    if (!parts.length) { out.push(r); return; }
    const hit = parts.map(p => { for (let i = 0; i < feet.length; i += 2) if (Math.hypot(feet[i] - p.x, feet[i + 1] - p.z) <= ABSORBED) return true; return false; });
    const lengths = parts.map(p => p.len), flags = steady(hit, lengths);
    // Ends: a short stub beyond an absorbed stretch goes with it.
    for (const end of [0, 1]) {
      const idx = end ? [...flags.keys()].reverse() : [...flags.keys()];
      let len = 0, k = 0;
      while (k < idx.length && !flags[idx[k]]) len += lengths[idx[k++]];
      if (k < idx.length && k > 0 && len < ALONGSIDE) for (let j = 0; j < k; j++) flags[idx[j]] = true;
    }
    if (flags.every(v => v)) { out.push({ ...r, sidewalk: 1 }); return; }
    if (!flags.some(v => v)) { out.push(r); return; }
    // Split where the flag changes.
    const at = (k: number, t: number) => { const p = parts[k], i = p.i; return [round(r.pts[i] + (r.pts[i + 2] - r.pts[i]) * t), round(r.pts[i + 1] + (r.pts[i + 3] - r.pts[i + 1]) * t)]; };
    for (let k = 0; k < parts.length;) {
      let e = k; while (e < parts.length && flags[e] === flags[k]) e++;
      const pts: number[] = [], add = (x: number, z: number) => { if (!pts.length || pts.at(-2) !== x || pts.at(-1) !== z) pts.push(x, z); };
      add(...at(k, parts[k].t0) as [number, number]);
      for (let j = k; j < e; j++) if (j === e - 1 || parts[j + 1].i !== parts[j].i) add(...at(j, parts[j].t1) as [number, number]);
      const { sec: _, ...base } = r;
      if (pts.length >= 4) out.push({ ...base, pts, ...(flags[k] ? { sidewalk: 1 as const } : {}) });
      k = e;
    }
  });
  return { ...world, roads: out, ...(world.sections || sections.length ? { sections } : {}) };
}
