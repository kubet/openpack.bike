// Where the ridden road meets itself or mapped streets.
//
// A GPS ride often covers one street twice (out-and-back, start/finish
// blocks). After street matching both passes share exact geometry, so the
// road is drawn once: later coincident stretches are hidden. Painted edge
// lines and gravel verges also stop wherever another road surface joins.

import * as THREE from "three";
import { RIDE_HALF_MAX } from "@shared/rideWidth";
import { RoadKind, type RouteWorld } from "@shared/routeWorld";
import type { TrackPath } from "../track";
import { SegmentGrid } from "../world/worldField";

const CELL = 12;
const SAMPLE = 2;
/** A later pass within this of an earlier one, and parallel, runs along it (m); runs of either kind
 *  shorter than REPEAT_RUN samples are absorbed. */
const REPEAT_REACH = 2.5, REPEAT_RUN = 6;
/** Passes this far apart in height are different roads (a bridge over the quay the ride took
 *  earlier): they neither hide nor repeat each other, and one's paint does not stop at the other (m). */
const LEVELS_APART = 4.5;

interface SelfIndex { grid: Map<number, number[]>; x: Float32Array; y: Float32Array; z: Float32Array; s: Float32Array }
const selfCache = new WeakMap<TrackPath, SelfIndex>();
function key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }

function selfIndex(track: TrackPath): SelfIndex {
  const cached = selfCache.get(track);
  if (cached) return cached;
  const n = track.points.length, x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n), s = new Float32Array(n), grid = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { x[i] = track.points[i].x; y[i] = track.points[i].y; z[i] = track.points[i].z; s[i] = i / track.samples * track.length; }
  for (let i = 0; i + 1 < n; i++) {
    const x0 = Math.floor(Math.min(x[i], x[i + 1]) / CELL), x1 = Math.floor(Math.max(x[i], x[i + 1]) / CELL), z0 = Math.floor(Math.min(z[i], z[i + 1]) / CELL), z1 = Math.floor(Math.max(z[i], z[i + 1]) / CELL);
    for (let a = x0; a <= x1; a++) for (let b = z0; b <= z1; b++) { const k = key(a, b); let list = grid.get(k); if (!list) grid.set(k, list = []); list.push(i); }
  }
  const index = { grid, x, y, z, s };
  selfCache.set(track, index);
  return index;
}

/** Distance to the route away from station `s` (excluding ±window) at about the same level as
 *  `py`, and that other station. */
function otherPass(track: TrackPath, px: number, py: number, pz: number, s: number, window: number, reach: number, skip?: (station: number) => boolean): { d: number; s: number } {
  const index = selfIndex(track), r = Math.ceil(reach / CELL), cx = Math.floor(px / CELL), cz = Math.floor(pz / CELL);
  let best = Infinity, bestS = -1;
  for (let a = cx - r; a <= cx + r; a++) for (let b = cz - r; b <= cz + r; b++) for (const i of index.grid.get(key(a, b)) ?? []) {
    const ax = index.x[i], az = index.z[i], dx = index.x[i + 1] - ax, dz = index.z[i + 1] - az, len2 = dx * dx + dz * dz;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2)) : 0;
    const station = index.s[i] + (index.s[i + 1] - index.s[i]) * t;
    let gap = Math.abs(station - s);
    if (track.closed) gap = Math.min(gap, track.length - gap);
    if (gap < window || skip?.(station) || Math.abs(index.y[i] + (index.y[i + 1] - index.y[i]) * t - py) > LEVELS_APART) continue;
    const d = Math.hypot(ax + dx * t - px, az + dz * t - pz);
    if (d < best) { best = d; bestS = station; }
  }
  return { d: best, s: bestS };
}

export interface RouteOverlap {
  /** True when the stretch starting at `s` repeats an earlier pass and is not drawn again. */
  hidden(s: number): boolean;
  /** 0 where a painted line at (s, lateral) would cross another road surface. */
  paint(s: number, lateral: number): number;
  /** Station of another drawn pass whose asphalt covers (s, lateral), or -1. */
  cover(s: number, lateral: number): number;
  /** True where the stretch at `s` runs along an earlier pass (parallel, within REPEAT_REACH of
   *  it): the earlier pass carries the kerbs, verges and markings, so they are not drawn twice. */
  repeat(s: number): boolean;
  /** The loop closes with a U-turn at the start line. */
  seamTurn: boolean;
}

const cache = new WeakMap<TrackPath, RouteOverlap>();
export function routeOverlap(track: TrackPath, world: RouteWorld | null): RouteOverlap {
  const cached = cache.get(track);
  if (cached) return cached;
  const samples = Math.ceil(track.length / SAMPLE) + 1, hiddenMask = new Uint8Array(samples), p = new THREE.Vector3();
  for (let i = 0; i < samples; i++) {
    const s = Math.min(track.length, i * SAMPLE);
    track.positionAt(p, s);
    const other = otherPass(track, p.x, p.y, p.z, s, 8, 2);
    // The first pass keeps the road; later coincident passes are hidden.
    if (other.d < .6 && other.s < s) hiddenMask[i] = 1;
  }
  // Remove single-sample flicker at the ends of hidden runs.
  for (let i = 1; i + 1 < samples; i++) if (hiddenMask[i - 1] === hiddenMask[i + 1] && hiddenMask[i] !== hiddenMask[i - 1]) hiddenMask[i] = hiddenMask[i - 1];
  // U-turns: the two passes meet at the tip, closer than the comparison window.
  // Hide the repeated side right up to the tip and keep paint off the tip itself.
  const wrap = (i: number) => track.closed ? ((i % (samples - 1)) + (samples - 1)) % (samples - 1) : Math.max(0, Math.min(samples - 1, i));
  const heading = (i: number, out: THREE.Vector3) => { track.tangentAt(out, Math.min(track.length, wrap(i) * SAMPLE)); out.y = 0; return out.normalize(); };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), cusps: number[] = [];
  const reversed = (i: number) => (track.closed || (i >= 4 && i <= samples - 5)) && heading(i - 3, a).dot(heading(i + 3, b)) <= -.8;
  for (let i = 0; i < samples; i++) {
    if (!reversed(i)) continue;
    // The tip is the middle of the run of reversed samples.
    let end = i; while (end + 1 < samples && reversed(end + 1)) end++;
    const tip = Math.round((i + end) / 2);
    i = end;
    if (cusps.length && Math.abs(cusps.at(-1)! - tip) < 6) continue;
    cusps.push(tip);
    const before = hiddenMask[wrap(tip - 6)] === 1, after = hiddenMask[wrap(tip + 6)] === 1;
    if (after && !before) for (let k = 0; k <= 6; k++) hiddenMask[wrap(tip + k)] = 1;
    else if (before && !after) for (let k = 0; k <= 6; k++) hiddenMask[wrap(tip - k)] = 1;
  }
  // Runs along an earlier pass: the later pass keeps its asphalt (the hidden mask above covers only
  // exact repeats) but not a second set of kerbs and lines a metre off the first.
  const repeatMask = new Uint8Array(samples), tan = new THREE.Vector3(), other = new THREE.Vector3();
  for (let i = 0; i < samples; i++) {
    const s = Math.min(track.length, i * SAMPLE);
    track.positionAt(p, s);
    const o = otherPass(track, p.x, p.y, p.z, s, 8, REPEAT_REACH);
    if (!(o.d < REPEAT_REACH && o.s < s)) continue;
    track.tangentAt(tan, s); track.tangentAt(other, o.s);
    if (Math.abs(tan.x * other.x + tan.z * other.z) / ((Math.hypot(tan.x, tan.z) * Math.hypot(other.x, other.z)) || 1) > .9) repeatMask[i] = 1;
  }
  // Short runs either way are flicker along a pass that wanders in and out of the reach.
  for (const v of [0, 1]) for (let a = 0; a < samples;) {
    let b = a; while (b + 1 < samples && repeatMask[b + 1] === repeatMask[a]) b++;
    if (repeatMask[a] === v && b - a + 1 < REPEAT_RUN && a > 0 && b < samples - 1) repeatMask.fill(1 - v, a, b + 1);
    a = b + 1;
  }
  const nearCusp = (s: number) => { const i = s / SAMPLE; return cusps.some(c => { let d = Math.abs(c - i); if (track.closed) d = Math.min(d, samples - 1 - d); return d < 4; }); };
  const network = new SegmentGrid(40);
  for (const road of world?.roads ?? []) {
    // Footways and cycle paths run beside streets; only junctions with roads interrupt paint (the
    // ride's own roads, in one-network worlds, are no junction of it).
    if (road.bridge || road.ride || road.dup || road.kind >= RoadKind.Path) continue;
    for (let i = 2; i < road.pts.length; i += 2) network.add(road.pts[i - 2], road.pts[i - 1], 0, road.pts[i], road.pts[i + 1], 0, road.width / 2, 0);
  }
  const probe = { edge: 0, d: 0, y: 0, half: 0, tag: 0, t: 0 };
  const hidden = (s: number) => hiddenMask[Math.max(0, Math.min(samples - 1, Math.round((track.closed ? ((s % track.length) + track.length) % track.length : s) / SAMPLE)))] === 1;
  const overlap: RouteOverlap = {
    hidden,
    seamTurn: cusps.some(c => c <= 1 || c >= samples - 2),
    paint: (s, lateral) => {
      if (nearCusp(track.closed ? ((s % track.length) + track.length) % track.length : s)) return 0;
      track.positionAt(p, s, lateral);
      // Only drawn passes count: a hidden repeat must not erase the first pass's lines.
      const other = otherPass(track, p.x, p.y, p.z, s, 14, RIDE_HALF_MAX + 1, hidden);
      if (other.d < track.halfWidthAt(other.s) - .05) return 0;
      if (world && network.nearest(p.x, p.z, 8, probe).tag >= 0 && probe.edge < .15) return 0;
      return 1;
    },
    repeat: s => repeatMask[Math.max(0, Math.min(samples - 1, Math.round((track.closed ? ((s % track.length) + track.length) % track.length : s) / SAMPLE)))] === 1,
    cover: (s, lateral) => {
      track.positionAt(p, s, lateral);
      const other = otherPass(track, p.x, p.y, p.z, s, 14, RIDE_HALF_MAX + 1, hidden);
      return other.s >= 0 && other.d < track.halfWidthAt(other.s) ? other.s : -1;
    },
  };
  cache.set(track, overlap);
  return overlap;
}
