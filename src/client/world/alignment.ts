// Drawn centre lines as roads are built: straights and circular arcs. A mapped line is first
// smoothed (its jitter averaged out, never more than ALIGN_TOL off the mapped line) and simplified
// (Douglas–Peucker, within half that: the shape stays), then every kink left is rounded by a fillet, at least the class's
// FILLET radius where the line leaves room for it, larger where that stays within FILLET_DEV of
// the kink (a gentle curve comes back as the arcs it was drawn from). Pieces of one street (or
// path) meeting end to end, straight on, are aligned as one line and cut back apart, so a joint is
// no kink; where their widths differ the width changes over TAPER metres.
//
// The same alignment feeds the ground's exact road shading (`vectorRoads.ts`), the painted masks,
// and the kerbs, sidewalks and markings built along the line.

import { RoadKind } from "@shared/routeWorld";

/** Simplification tolerance: how far the drawn line may leave the mapped nodes on a straight (m). */
export const ALIGN_TOL = .5;
/** How far a fillet may round a kink beyond its minimum radius (m, at the kink). */
export const FILLET_DEV = .5;
/** A width change runs over this length, centred on the joint where it is mapped (m). */
export const TAPER = 20;
/** Pieces meeting end to end are one line where they run on within this angle (cos; as `linkChains`). */
const CHAIN_STRAIGHT = .85;
/** An arc is drawn as chords of at most ARC_STEP metres and ARC_ANGLE radians. */
const ARC_STEP = 4, ARC_ANGLE = Math.PI / 18;

/** Minimum fillet radius by class (m): paths and cycle tracks 3, minor streets 6, main roads 10. */
export function filletRadius(kind: number): number { return kind >= RoadKind.Track ? 3 : kind >= RoadKind.Tertiary ? 6 : 10; }

/** One piece of an alignment: a straight from (ax, az) to (bx, bz), or an arc round (cx, cz) of
 *  radius r from angle a0 turning `sweep` (radians, positive toward +z from +x). `s` is the
 *  arc length at its start, `len` its length. */
export type Prim =
  | { arc: false; ax: number; az: number; bx: number; bz: number; s: number; len: number }
  | { arc: true; cx: number; cz: number; r: number; a0: number; sweep: number; s: number; len: number };

/** Jitter smoothing: resampled every SMOOTH_STEP and averaged with Gaussian weights over
 *  SMOOTH_SIGMA (m; the window shrinking toward the ends, which stay where mapped), each point kept
 *  within ALIGN_TOL of the mapped line. */
const SMOOTH_STEP = 2, SMOOTH_SIGMA = 3;
export function smoothLine(pts: readonly number[]): number[] {
  const n = pts.length / 2;
  if (n < 3) return pts.slice();
  const st = [0];
  for (let i = 1; i < n; i++) st.push(st[i - 1] + Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]));
  const total = st[n - 1], m = Math.max(2, Math.round(total / SMOOTH_STEP));
  if (total < SMOOTH_STEP * 3) return pts.slice();
  const xs: number[] = [], zs: number[] = [], seg: number[] = [];
  for (let k = 0, i = 0; k <= m; k++) {
    const s = total * k / m;
    while (i < n - 2 && st[i + 1] < s) i++;
    const t = st[i + 1] > st[i] ? (s - st[i]) / (st[i + 1] - st[i]) : 0;
    xs.push(pts[i * 2] + (pts[i * 2 + 2] - pts[i * 2]) * t); zs.push(pts[i * 2 + 1] + (pts[i * 2 + 3] - pts[i * 2 + 1]) * t); seg.push(i);
  }
  const sigma = SMOOTH_SIGMA / (total / m), reach = Math.ceil(sigma * 2.5), out: number[] = [];
  for (let k = 0; k <= m; k++) {
    const r = Math.min(reach, k, m - k);
    let x = 0, z = 0, w = 0;
    for (let j = -r; j <= r; j++) { const g = Math.exp(-(j * j) / (2 * sigma * sigma)); x += xs[k + j] * g; z += zs[k + j] * g; w += g; }
    x /= w; z /= w;
    // Within ALIGN_TOL of the mapped line (searched near the sample's own segment).
    let best = Infinity, bx = x, bz = z;
    for (let i = Math.max(1, seg[k] - 3); i <= Math.min(n - 1, seg[k] + 4); i++) {
      const ax = pts[i * 2 - 2], az = pts[i * 2 - 1], dx = pts[i * 2] - ax, dz = pts[i * 2 + 1] - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), d = Math.hypot(ax + dx * t - x, az + dz * t - z);
      if (d < best) { best = d; bx = ax + dx * t; bz = az + dz * t; }
    }
    if (best > ALIGN_TOL) { x = bx + (x - bx) * ALIGN_TOL / best; z = bz + (z - bz) * ALIGN_TOL / best; }
    out.push(x, z);
  }
  return out;
}

/** Douglas–Peucker on interleaved x, z (ends kept). */
export function simplify(pts: readonly number[], tol: number): number[] {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const ax = pts[i * 2], az = pts[i * 2 + 1], dx = pts[j * 2] - ax, dz = pts[j * 2 + 1] - az, l2 = dx * dx + dz * dz;
    let worst = -1, at = -1;
    for (let k = i + 1; k < j; k++) {
      const px = pts[k * 2] - ax, pz = pts[k * 2 + 1] - az, t = l2 > 1e-12 ? Math.max(0, Math.min(1, (px * dx + pz * dz) / l2)) : 0;
      const d = Math.hypot(px - dx * t, pz - dz * t);
      if (d > worst) { worst = d; at = k; }
    }
    if (worst > tol) { keep[at] = 1; stack.push([i, at], [at, j]); }
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(pts[k * 2], pts[k * 2 + 1]);
  return out;
}

/**
 * Straights and fillets through a simplified polyline (interleaved x, z; ends kept where they
 * are). Each kink's fillet takes a tangent length along both legs: what its minimum radius needs,
 * more while it stays within FILLET_DEV of the kink, never more than its share of either leg (a
 * leg is shared by its two kinks in proportion to what they want).
 */
export function fillet(pts: readonly number[], rMin: number, dev = FILLET_DEV): Prim[] {
  const n = pts.length / 2, prims: Prim[] = [];
  if (n < 2) return prims;
  const leg: number[] = [], ux: number[] = [], uz: number[] = [];
  for (let i = 1; i < n; i++) {
    const dx = pts[i * 2] - pts[i * 2 - 2], dz = pts[i * 2 + 1] - pts[i * 2 - 1], l = Math.hypot(dx, dz);
    leg.push(l); ux.push(l > 1e-9 ? dx / l : 1); uz.push(l > 1e-9 ? dz / l : 0);
  }
  // Turn at each interior vertex (signed, + toward +z of +x: left of the direction in this frame).
  const turn = new Float64Array(n), want = new Float64Array(n), tan = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const cross = ux[i - 1] * uz[i] - uz[i - 1] * ux[i], dot = ux[i - 1] * ux[i] + uz[i - 1] * uz[i];
    turn[i] = Math.atan2(cross, dot);
    const a = Math.abs(turn[i]);
    if (a < 1e-3 || a > Math.PI - 1e-3) continue;
    want[i] = Math.max(rMin * Math.tan(a / 2), dev / Math.tan(a / 4));
  }
  for (let i = 1; i < n - 1; i++) {
    if (!want[i]) continue;
    const share = (l: number, mine: number, other: number) => l * mine / (mine + other);
    tan[i] = Math.min(want[i], share(leg[i - 1], want[i], want[i - 1]), share(leg[i], want[i], want[i + 1]));
  }
  let s = 0, px = pts[0], pz = pts[1];
  const line = (bx: number, bz: number) => {
    const len = Math.hypot(bx - px, bz - pz);
    if (len > 1e-6) { prims.push({ arc: false, ax: px, az: pz, bx, bz, s, len }); s += len; }
    px = bx; pz = bz;
  };
  for (let i = 1; i < n - 1; i++) {
    const vx = pts[i * 2], vz = pts[i * 2 + 1], t = tan[i];
    if (!(t > 1e-4)) { line(vx, vz); continue; }
    const a = Math.abs(turn[i]), r = t / Math.tan(a / 2), side = turn[i] > 0 ? 1 : -1;
    const p1x = vx - ux[i - 1] * t, p1z = vz - uz[i - 1] * t;
    line(p1x, p1z);
    // Centre: from the first tangent point, along the incoming leg's normal toward the turn.
    const cx = p1x - uz[i - 1] * r * side, cz = p1z + ux[i - 1] * r * side, a0 = Math.atan2(p1z - cz, p1x - cx), sweep = turn[i];
    prims.push({ arc: true, cx, cz, r, a0, sweep, s, len: r * a });
    s += r * a;
    px = vx + ux[i] * t; pz = vz + uz[i] * t;
  }
  line(pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
  return prims;
}

/** Total length of an alignment. */
export const alignmentLength = (prims: readonly Prim[]) => prims.length ? prims[prims.length - 1].s + prims[prims.length - 1].len : 0;

/** Point and unit direction at arc length s (clamped to the alignment). */
export function pointAt(prims: readonly Prim[], s: number): { x: number; z: number; dx: number; dz: number } {
  let k = 0;
  while (k < prims.length - 1 && prims[k].s + prims[k].len < s) k++;
  const p = prims[k], t = Math.max(0, Math.min(p.len, s - p.s));
  if (!p.arc) { const dx = (p.bx - p.ax) / p.len, dz = (p.bz - p.az) / p.len; return { x: p.ax + dx * t, z: p.az + dz * t, dx, dz }; }
  const dir = Math.sign(p.sweep), a = p.a0 + dir * t / p.r, x = p.cx + Math.cos(a) * p.r, z = p.cz + Math.sin(a) * p.r;
  return { x, z, dx: -Math.sin(a) * dir, dz: Math.cos(a) * dir };
}

/** The alignment between arc lengths s0 < s1, its arc lengths kept (s0 onward). */
export function slice(prims: readonly Prim[], s0: number, s1: number): Prim[] {
  const out: Prim[] = [];
  for (const p of prims) {
    const a = Math.max(s0, p.s), b = Math.min(s1, p.s + p.len);
    if (b - a <= 1e-6) continue;
    if (!p.arc) {
      const dx = (p.bx - p.ax) / p.len, dz = (p.bz - p.az) / p.len, ta = a - p.s, tb = b - p.s;
      out.push({ arc: false, ax: p.ax + dx * ta, az: p.az + dz * ta, bx: p.ax + dx * tb, bz: p.az + dz * tb, s: a, len: b - a });
    } else {
      const dir = Math.sign(p.sweep);
      out.push({ arc: true, cx: p.cx, cz: p.cz, r: p.r, a0: p.a0 + dir * (a - p.s) / p.r, sweep: dir * (b - a) / p.r, s: a, len: b - a });
    }
  }
  return out;
}

/** The alignment run the other way, arc length from its new start. */
export function reverse(prims: readonly Prim[]): Prim[] {
  const total = alignmentLength(prims), out: Prim[] = [];
  for (let k = prims.length - 1; k >= 0; k--) {
    const p = prims[k], s = total - p.s - p.len;
    if (!p.arc) out.push({ arc: false, ax: p.bx, az: p.bz, bx: p.ax, bz: p.az, s, len: p.len });
    else out.push({ arc: true, cx: p.cx, cz: p.cz, r: p.r, a0: p.a0 + p.sweep, sweep: -p.sweep, s, len: p.len });
  }
  return out;
}

/** Arc lengths shifted so the alignment starts at `s0`. */
export const rebase = (prims: readonly Prim[], s0: number): Prim[] => { const d = prims.length ? s0 - prims[0].s : 0; return prims.map(p => ({ ...p, s: p.s + d })); };

/**
 * The alignment as a polyline (interleaved x, z): each straight's ends, each arc in chords of at
 * most ARC_STEP metres and ARC_ANGLE radians; with each vertex's arc length in `stations`.
 */
export function sample(prims: readonly Prim[], stations?: number[]): number[] {
  const out: number[] = [];
  const push = (x: number, z: number, s: number) => {
    const n = out.length;
    if (n && Math.abs(out[n - 2] - x) < 1e-6 && Math.abs(out[n - 1] - z) < 1e-6) return;
    out.push(x, z); stations?.push(s);
  };
  for (const p of prims) {
    if (!p.arc) { push(p.ax, p.az, p.s); push(p.bx, p.bz, p.s + p.len); continue; }
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(p.sweep) / ARC_ANGLE, p.len / ARC_STEP))), dir = Math.sign(p.sweep);
    for (let k = 0; k <= steps; k++) { const t = p.len * k / steps, a = p.a0 + dir * t / p.r; push(p.cx + Math.cos(a) * p.r, p.cz + Math.sin(a) * p.r, p.s + t); }
  }
  return out;
}

/** Nearest arc length on an alignment to (x, z), searched within [from, to]. */
export function project(prims: readonly Prim[], x: number, z: number, from = -Infinity, to = Infinity): number {
  let best = Infinity, at = 0;
  for (const p of prims) {
    if (p.s + p.len < from || p.s > to) continue;
    let t: number;
    if (!p.arc) { const dx = p.bx - p.ax, dz = p.bz - p.az; t = Math.max(0, Math.min(p.len, ((x - p.ax) * dx + (z - p.az) * dz) / p.len)); }
    else {
      const dir = Math.sign(p.sweep), a = Math.atan2(z - p.cz, x - p.cx);
      let d = (a - p.a0) * dir; d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const span = Math.abs(p.sweep);
      t = d <= span ? d * p.r : (d - span < 2 * Math.PI - d ? p.len : 0);
    }
    const q = pointAt([p], p.s + t), dist = Math.hypot(q.x - x, q.z - z);
    if (dist < best) { best = dist; at = p.s + t; }
  }
  return Math.max(from, Math.min(to, at));
}

/** A road as the aligner takes it: its mapped points and what decides which pieces are one line. */
export interface AlignInput { pts: readonly number[]; kind: number; width: number; bridge?: unknown; layer?: number; unpaved?: unknown }
/** A road's drawn line: its alignment (running as its mapped points do, arc length from 0) and
 *  its carriageway half width at arc length s (tapered toward the pieces it runs on into). */
export interface Aligned { prims: Prim[]; half: (s: number) => number }

/**
 * Every road's drawn line. Roads that are not drawn along a line of their own (bridges: straight
 * between their ends, as built) are null. Pieces meeting end to end straight on, of one class and
 * level, are aligned together.
 */
export function alignRoads(roads: readonly AlignInput[], skip: (r: AlignInput, i: number) => boolean): (Aligned | null)[] {
  const key = (x: number, z: number) => `${Math.round(x * 20)},${Math.round(z * 20)}`;
  const ends = new Map<string, { i: number; end: 0 | 1; dx: number; dz: number }[]>();
  roads.forEach((r, i) => {
    if (skip(r, i) || r.pts.length < 4) return;
    const n = r.pts.length / 2;
    for (const end of [0, 1] as const) {
      const k0 = end ? n - 1 : 0;
      // Direction leaving the end, from a point a few metres along.
      let j = end ? n - 2 : 1;
      while (j > 0 && j < n - 1 && Math.hypot(r.pts[j * 2] - r.pts[k0 * 2], r.pts[j * 2 + 1] - r.pts[k0 * 2 + 1]) < 3) j += end ? -1 : 1;
      const dx = r.pts[j * 2] - r.pts[k0 * 2], dz = r.pts[j * 2 + 1] - r.pts[k0 * 2 + 1], l = Math.hypot(dx, dz) || 1, k = key(r.pts[k0 * 2], r.pts[k0 * 2 + 1]);
      let list = ends.get(k); if (!list) ends.set(k, list = []); list.push({ i, end, dx: dx / l, dz: dz / l });
    }
  });
  const next = new Map<number, number>();
  const pathish = (k: number) => k >= RoadKind.Track;
  for (const list of ends.values()) {
    const pairs: [number, number, number][] = [];
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const A = list[a], B = list[b], ra = roads[A.i], rb = roads[B.i], dot = A.dx * B.dx + A.dz * B.dz;
      if (A.i === B.i || ra.kind !== rb.kind || (ra.layer ?? 0) !== (rb.layer ?? 0) || dot > -CHAIN_STRAIGHT) continue;
      // Paths: only where nothing else ends there (a way split in parts), not at a junction of paths.
      if (pathish(ra.kind) && list.length !== 2) continue;
      pairs.push([dot, a, b]);
    }
    pairs.sort((x, y) => x[0] - y[0]);
    const used = new Set<number>();
    for (const [, a, b] of pairs) if (!used.has(a) && !used.has(b)) {
      used.add(a); used.add(b);
      next.set(list[a].i * 2 + list[a].end, list[b].i * 2 + list[b].end); next.set(list[b].i * 2 + list[b].end, list[a].i * 2 + list[a].end);
    }
  }
  const out: (Aligned | null)[] = roads.map(() => null), done = new Uint8Array(roads.length);
  const run = (start: number, entry: 0 | 1) => {
    // The chain from `start` entered at its end `entry`, each piece with the end it is entered by.
    const pieces: [number, 0 | 1][] = [];
    let i = start, e = entry;
    while (!done[i]) {
      done[i] = 1; pieces.push([i, e]);
      const nx = next.get(i * 2 + (1 - e));
      if (nx === undefined) break;
      i = nx >> 1; e = (nx & 1) as 0 | 1;
    }
    alignChain(roads, pieces, out);
  };
  roads.forEach((r, i) => { if (done[i] || skip(r, i) || r.pts.length < 4) return; if (!next.has(i * 2)) run(i, 0); else if (!next.has(i * 2 + 1)) run(i, 1); });
  roads.forEach((r, i) => { if (!done[i] && !skip(r, i) && r.pts.length >= 4) run(i, 0); });
  return out;
}

/** One chain: its pieces joined in order, aligned as one line, cut back at the joints (each
 *  piece's joint projected onto the aligned line), each piece's half width tapered at its joints. */
function alignChain(roads: readonly AlignInput[], pieces: [number, 0 | 1][], out: (Aligned | null)[]) {
  const pts: number[] = [], joints: [number, number][] = [];
  for (const [i, e] of pieces) {
    const p = roads[i].pts, n = p.length / 2;
    if (pts.length) joints.push([pts[pts.length - 2], pts[pts.length - 1]]);
    for (let k = pts.length ? 1 : 0; k < n; k++) { const j = e ? n - 1 - k : k; pts.push(p[j * 2], p[j * 2 + 1]); }
  }
  const kind = roads[pieces[0][0]].kind, prims = fillet(simplify(smoothLine(pts), ALIGN_TOL / 2), filletRadius(kind)), total = alignmentLength(prims);
  // Cuts: the chain's ends, and each joint where the aligned line passes it.
  const cuts = [0];
  let from = 0;
  for (const [x, z] of joints) { const s = project(prims, x, z, from); cuts.push(s); from = s; }
  cuts.push(total);
  const halves = pieces.map(([i]) => roads[i].width / 2);
  pieces.forEach(([i, e], k) => {
    const s0 = cuts[k], s1 = Math.max(cuts[k + 1], s0 + 1e-3), len = s1 - s0;
    let own = rebase(slice(prims, s0, s1), 0);
    if (e) own = reverse(own);
    // Half width: its own, easing to the mean with a neighbour of another width at a joint over
    // TAPER / 2 (at most half the piece), in the piece's own direction.
    const h = halves[k], before = k > 0 ? (halves[k - 1] + h) / 2 : h, after = k < pieces.length - 1 ? (halves[k + 1] + h) / 2 : h;
    const ramp = Math.min(TAPER / 2, len / 2), atStart = e ? after : before, atEnd = e ? before : after;
    const half = atStart === h && atEnd === h ? () => h : (s: number) => {
      if (s < ramp && atStart !== h) return atStart + (h - atStart) * Math.max(0, s) / ramp;
      if (s > len - ramp && atEnd !== h) return atEnd + (h - atEnd) * Math.max(0, len - s) / ramp;
      return h;
    };
    out[i] = { prims: own, half };
  });
}

/** For each segment of `drawn` (interleaved x, z), the index of the segment of `mapped` nearest
 *  its middle (both run the same way: the search moves on along `mapped`). */
export function mappedSegments(mapped: readonly number[], drawn: readonly number[]): number[] {
  const m = mapped.length / 2, out: number[] = [];
  let at = 0;
  const dist = (i: number, x: number, z: number) => {
    const ax = mapped[i * 2], az = mapped[i * 2 + 1], dx = mapped[i * 2 + 2] - ax, dz = mapped[i * 2 + 3] - az, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    return Math.hypot(ax + dx * t - x, az + dz * t - z);
  };
  for (let k = 2; k < drawn.length; k += 2) {
    const x = (drawn[k - 2] + drawn[k]) / 2, z = (drawn[k - 1] + drawn[k + 1]) / 2;
    let best = dist(at, x, z), bi = at;
    for (let i = at + 1; i < m - 1; i++) { const d = dist(i, x, z); if (d < best) { best = d; bi = i; } else if (d > best + 30) break; }
    at = bi; out.push(bi);
  }
  return out;
}
