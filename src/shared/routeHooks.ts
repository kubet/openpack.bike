// GPS glitches and map matching can leave tiny hooks on a route: the line runs a few metres into
// a side street (or round a GPS knot) and comes straight back. Ridden, it is a jerk of the bars;
// drawn, the road ribbon folds into flaps and spikes, because no road bends that tightly. A
// stretch that returns within HOOK_GAP of where it left, over at most HOOK_LENGTH of road, is
// cut out. Real hairpins keep their legs more than a road width apart and stay, and so does a
// turn back the way the route came (an out-and-back's, a hill repeat's) on a route saved since:
// the rider rides to it (cut, it lost its metres and left two points on one spot, a route the
// server refuses).
import { createRouteCurve } from "./routeCurve";
import type { MapData } from "./mapFormat";

export interface HookOptions {
  /** Longest stretch that can be a hook (m of road). */
  maxLength?: number;
  /** A hook comes back this close to where it left (m). */
  maxGap?: number;
  /** A loop: its road goes on round the seam. */
  closed?: boolean;
  /** Turns back the way the route came are road, not hooks (a route saved since: `imported.turns`). */
  keepTurns?: boolean;
}
const HOOK_LENGTH = 40, HOOK_GAP = 6, HOOK_STRAIGHTNESS = .35, BACK_GAP = 12, BACK_MIN_M = 10, MAX_PASSES = 8, HOOK_ENDS = 40;

/** Math.hypot(dx, dz) < r, exactly: the squares settle all but a hair's breadth (1e-9) of cases, at
 *  a tenth of a hypot's cost (a crafted upload asks it of millions of pairs). */
const within = (dx: number, dz: number, r: number) => {
  const q = dx * dx + dz * dz, r2 = r * r;
  return q < r2 * (1 - 1e-9) || q <= r2 * (1 + 1e-9) && Math.hypot(dx, dz) < r;
};

/** Indices of the points to keep, in order. The ends (and a loop's seam) are always kept. */
export function hookFreeIndices(points: readonly { x: number; z: number }[], options: HookOptions = {}): number[] {
  const n = points.length, maxLength = options.maxLength ?? HOOK_LENGTH, maxGap = options.maxGap ?? HOOK_GAP;
  const st = new Float64Array(n);
  for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  // Stations round a loop twice (point k again at k + n), for walks across its seam.
  const total = st[n - 1] + (options.closed ? Math.hypot(points[0].x - points[n - 1].x, points[0].z - points[n - 1].z) : 0);
  const station = (k: number) => k < n ? st[k] : total + st[k - n];
  // The point `metres` of road on from `from` (step 1) or back from it (-1), round a loop's seam
  // (to the point before `from`), and how far that got (short of it at an open route's end). Found
  // by halves on the stations: a walk point by point cost a dense upload its points, not its road.
  const along = (from: number, step: 1 | -1, metres: number) => {
    const start = step < 0 && options.closed ? from + n : from, steps = options.closed ? n - 1 : step > 0 ? n - 1 - from : from;
    const road = (m: number) => (station(start + step * m) - station(start)) * step;
    if (!(road(steps) >= metres)) { const k = (start + step * steps) % n; return { x: points[k].x, z: points[k].z, d: road(steps) }; }
    let lo = 0, hi = steps;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (road(mid) >= metres) hi = mid; else lo = mid; }
    const a = points[(start + step * lo) % n], b = points[(start + step * hi) % n], d = road(lo), t = (metres - d) / (road(hi) - d);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, d: metres };
  };
  // Each point's walks once (a dense knot asked them for every pair: one crafted upload held the
  // server 5 minutes).
  const walks: ({ x: number; z: number; d: number } | undefined)[] = new Array(n * 4);
  const walk = (from: number, step: 1 | -1, metres: number) => walks[(from * 2 + (step > 0 ? 1 : 0)) * 2 + (metres > 25 ? 1 : 0)] ??= along(from, step, metres);
  // A turn back the way the route came: the road on from j runs back over the road behind i, 25 m
  // and 60 m out (a missed turn's stub leaves at an angle: at 60 m the roads are 13-74 m apart). A
  // walk that turns back itself by 60 m (repeats on a short stretch) says nothing there.
  const turnsBackBy = (i: number, j: number, metres: number) => {
    const back = walk(i, -1, metres), on = walk(j, 1, metres);
    if (metres > 25 && (within(back.x - points[i].x, back.z - points[i].z, metres / 2) || within(on.x - points[j].x, on.z - points[j].z, metres / 2))) return true;
    return back.d >= BACK_MIN_M && on.d >= BACK_MIN_M && within(back.x - on.x, back.z - on.z, BACK_GAP);
  };
  const turnsBack = (i: number, j: number) => turnsBackBy(i, j, 25) && turnsBackBy(i, j, 60);
  // Where a cut can start and end: at most HOOK_ENDS points to any maxLength of road, and the
  // route's last. A route's points all are (its densest 40 m hold 23); a crafted upload's dense
  // ones cost what its road does (a 431 m knot of 20,000 held the server 9 s; a straight line of
  // 20,000, 0.3 s to check and as long to serve).
  const ends: number[] = [];
  for (let k = 0; k < n; k++) if (ends.length < HOOK_ENDS || k === n - 1 || st[k] - st[ends[ends.length - HOOK_ENDS]] > maxLength) ends.push(k);
  const keep: number[] = [];
  for (let i = 0, e = 0; i < n;) {
    keep.push(i);
    let next = i + 1;
    while (ends[e] < i) e++;
    // The furthest return first, so a knot with several loops goes in one cut.
    if (ends[e] === i) for (let f = e + 1; f < ends.length && st[ends[f]] - st[i] <= maxLength; f++) {
      const j = ends[f];
      if (j < i + 2) continue;
      if (within(points[j].x - points[i].x, points[j].z - points[i].z, Math.min(maxGap, HOOK_STRAIGHTNESS * (st[j] - st[i]))) && !(options.keepTurns && turnsBack(i, j))) next = j;
    }
    i = next;
  }
  // One point where a cut lands on the spot it left (a pass snapped onto an earlier one): two there
  // fold the road back on itself (a 103 % grade at a turn), and the server refuses the route.
  const out: number[] = [];
  for (const k of keep) {
    const last = out.at(-1);
    if (last === undefined || Math.hypot(points[k].x - points[last].x, points[k].z - points[last].z) >= .01) out.push(k);
    else if (k === n - 1 && out.length > 1) out[out.length - 1] = k;
  }
  return out;
}

/**
 * The route without hooks. Stations stored on it (segments, bridge and tunnel spans) move with
 * the road; the length is re-measured. Returns the map itself when it has no hooks. Keeping turns,
 * it is cut until nothing more is: the server cuts what it stores again (one pass left a preview
 * of 173 m that rode 135).
 */
export function withoutHooks(map: MapData, options: HookOptions = {}): MapData {
  let out = cutHooks(map, options);
  // At most MAX_PASSES (a real route is done in a few; a crafted knot took a pass a point).
  for (let pass = 1; options.keepTurns && pass < Math.min(MAX_PASSES, map.controlPoints.length); pass++) {
    const next = cutHooks(out, options);
    if (next === out) break;
    out = next;
  }
  return out;
}

function cutHooks(map: MapData, options: HookOptions): MapData {
  const closed = map.closed !== false, cp = map.controlPoints, keep = hookFreeIndices(cp, { closed, ...options });
  if (keep.length === cp.length || keep.length < 4) return map;
  const controlPoints = keep.map(i => cp[i]);
  const length = createRouteCurve(controlPoints, closed).getLength();
  // Station map: old curve stations → old polyline stations → (kept vertices) → new polyline → new curve.
  const poly = (points: readonly { x: number; z: number }[]) => { const s = [0]; for (let i = 1; i < points.length; i++) s.push(s[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z)); return s; };
  const oldPoly = poly(cp), newPoly = poly(controlPoints);
  const wrap = (points: readonly { x: number; z: number }[]) => closed ? Math.hypot(points[0].x - points.at(-1)!.x, points[0].z - points.at(-1)!.z) : 0;
  const oldScale = (oldPoly.at(-1)! + wrap(cp)) / map.length, newScale = length / (newPoly.at(-1)! + wrap(controlPoints));
  const from = keep.map(i => oldPoly[i]), to = newPoly;
  const remap = (s: number) => {
    const p = s * oldScale;
    if (p <= from[0]) return p * newScale;
    if (p >= from.at(-1)!) return (to.at(-1)! + (p - from.at(-1)!)) * newScale;
    let lo = 0, hi = from.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (from[mid] <= p) lo = mid; else hi = mid; }
    const t = (p - from[lo]) / Math.max(1e-9, from[hi] - from[lo]);
    return (to[lo] + (to[hi] - to[lo]) * t) * newScale;
  };
  const round = (s: number) => Math.round(Math.min(length, Math.max(0, remap(s))) * 10) / 10;
  const meta = { ...map.meta };
  if (meta.segments) meta.segments = meta.segments.map(segment => ({ ...segment, startS: round(segment.startS), endS: round(segment.endS) }));
  const structures = meta.realWorld?.structures;
  if (meta.realWorld && structures) meta.realWorld = { ...meta.realWorld, structures: {
    bridges: structures.bridges.map(span => ({ start: round(span.start), end: round(span.end) })),
    tunnels: structures.tunnels.map(span => ({ start: round(span.start), end: round(span.end) })),
  } };
  return { ...map, meta, length, controlPoints };
}

/** A turn back up to WIDE_GAP across (a wide road's two sides, a dual carriageway's gap) within
 *  WIDE_LENGTH of road. Its ends are points WIDE_STEP of road apart at least: a crafted upload's
 *  dense points cost no more than a ride's. */
const WIDE_GAP = 25, WIDE_LENGTH = 100, WIDE_STEP = 1;

/**
 * Whether the route turns back the way it came on a turn too wide to be a hook: the road on from it
 * runs back over the road behind it, 25 m and 60 m out (as `keepTurns` tests a hook), within
 * WIDE_GAP. Nothing is cut there; but prepared on real streets, both legs are matched onto one
 * street and the turn is a hook (legs 8 m apart rode 63 m short).
 */
export function turnsBackWide(points: readonly { x: number; z: number }[], closed = false): boolean {
  const n = points.length;
  if (n < 4) return false;
  const st = new Float64Array(n);
  for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  const end = st[n - 1], total = end + (closed ? Math.hypot(points[0].x - points[n - 1].x, points[0].z - points[n - 1].z) : 0);
  if (!Number.isFinite(total) || total <= 0) return false;
  // The point at station s: round a loop's seam, at an open route's end as far as it goes.
  const at = (s: number) => {
    s = closed ? ((s % total) + total) % total : Math.max(0, Math.min(end, s));
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (st[mid] <= s) lo = mid; else hi = mid - 1; }
    const a = points[lo], b = points[(lo + 1) % n], length = (lo + 1 < n ? st[lo + 1] : total) - st[lo];
    if (lo + 1 >= n && !closed || !(length > 0)) return a;
    const t = (s - st[lo]) / length;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  const far = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
  const ends: number[] = [];
  for (let k = 0; k < n; k++) if (!ends.length || st[k] - st[ends.at(-1)!] >= WIDE_STEP) ends.push(k);
  // Each end's points 25 m and 60 m behind it and on from it, found once.
  const walks = ends.map(k => ({ back: [at(st[k] - 25), at(st[k] - 60)], on: [at(st[k] + 25), at(st[k] + 60)] }));
  const turnsBack = (a: number, b: number) => [25, 60].every((metres, m) => {
    const i = ends[a], j = ends[b], back = walks[a].back[m], on = walks[b].on[m];
    if (metres > 25 && Math.min(far(back, points[i]), far(on, points[j])) < metres / 2) return true;
    const walked = closed ? metres : Math.min(metres, st[i], end - st[j]);
    return walked >= BACK_MIN_M && far(back, on) < WIDE_GAP;
  });
  for (let a = 0; a < ends.length; a++)
    for (let b = a + 1; b < ends.length && st[ends[b]] - st[ends[a]] <= WIDE_LENGTH; b++)
      if (far(points[ends[a]], points[ends[b]]) < WIDE_GAP && turnsBack(a, b)) return true;
  return false;
}

/** The route as the server rides it: one saved since turns back are kept (`imported.turns`) keeps
 *  them; one saved before rides as it always has. */
export const riddenRoute = (map: MapData) => withoutHooks(map, { keepTurns: map.meta.imported?.turns === true });
