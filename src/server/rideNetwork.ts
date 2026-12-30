// The ride as part of the one road network: the matched walk on the road graph, the ways made for
// the stretches no mapped way carries, and the road each route point lies on.
//
// The route world keeps every mapped way. The ways the ride follows are split where it joins and
// leaves them and flagged `ride`; stretches off the graph (unmatched GPS, a step across a link the
// map lacks) become `synthetic` ways from the smoothed GPS, joined to the graph where the ride
// leaves and rejoins it. Control points name their road (`w`), and take its width and class.

import type { TrackControlPoint } from "@shared/mapFormat";
import { RoadKind, roadWidth, type RouteWorld, type WorldRoad } from "@shared/routeWorld";
import type { PathPoint } from "./mapMatcher";
import type { RoadGraph } from "./roadGraph";

/** A way made from GPS for a route stretch with no mapped way. */
export interface SyntheticWay { kind: RoadKind; width: number; pts: number[] }

/** Width of a made path (m): a paved shared path, where the map shows none. */
export const SYNTHETIC_PATH_WIDTH = 3;
/** An unmapped stretch at most this long (m) joining two car roads is a street link, not a path. */
const STREET_LINK = 40;
/** Ridden intervals closer than this (m) are one; ends this near a node are at the node. */
const JOIN = .05;
/** A route point names the ridden road within this distance (m). */
const W_REACH = 4;

/** Edge indices of a path in travel order: edge i ends at point i (a loop's edge 0 closes it). */
function edges(n: number, closed: boolean) { const out: number[] = []; for (let i = 1; i < n; i++) out.push(i); if (closed && n > 2) out.push(0); return out; }
const segmentOf = (p: PathPoint) => p.segment ?? -1;

/**
 * Stretches of the walk off the graph as synthetic ways, their inner GPS points smoothed (the
 * returned walk carries the smoothed geometry, so the route runs exactly along its way). Kind by
 * context: a paved path, or a minor street where a short link joins two car roads.
 */
export function unmappedWays(graph: RoadGraph, points: readonly PathPoint[], closed: boolean): { points: PathPoint[]; ways: SyntheticWay[] } {
  const n = points.length, out = points.map(p => ({ ...p })), ways: SyntheticWay[] = [];
  if (n < 2) return { points: out, ways };
  const order = edges(n, closed), off = order.map(e => segmentOf(points[e]) < 0);
  if (off.every(v => !v)) return { points: out, ways };
  // Runs of consecutive off-graph edges; a loop's run may wrap past its seam.
  let first = 0;
  if (closed && off.every(v => v)) first = 0;
  else if (closed) { first = off.findIndex(v => !v); }
  const runs: number[][] = [];
  for (let k = 0; k < order.length; k++) {
    const j = (first + k) % order.length;
    if (!off[j]) continue;
    const last = runs.at(-1), prevJ = (j - 1 + order.length) % order.length;
    if (last && k > 0 && off[prevJ] && last.at(-1) === order[prevJ]) last.push(order[j]); else runs.push([order[j]]);
  }
  const kindAt = (s: number) => s >= 0 ? graph.attrs[graph.sattr[s]].kind : -1;
  const car = (k: number) => k >= 0 && k <= RoadKind.Service;
  for (const run of runs) {
    // Vertices: the point before the first edge, then each edge's end.
    const idx = [(run[0] - 1 + n) % n, ...run];
    // Smooth the inner points ([1 2 1] twice); the ends stay where the ride meets the graph.
    for (let pass = 0; pass < 2 && idx.length > 2; pass++) {
      const xs = idx.map(i => out[i].x), zs = idx.map(i => out[i].z);
      for (let k = 1; k + 1 < idx.length; k++) { out[idx[k]].x = (xs[k - 1] + 2 * xs[k] + xs[k + 1]) / 4; out[idx[k]].z = (zs[k - 1] + 2 * zs[k] + zs[k + 1]) / 4; }
    }
    const pts = idx.flatMap(i => [out[i].x, out[i].z]);
    let length = 0; for (let i = 2; i < pts.length; i += 2) length += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    // The ways the ride comes from and goes on to.
    const start = idx[0], end = idx.at(-1)!, before = start === 0 && !closed ? segmentOf(points[0]) : segmentOf(points[start]), after = closed || end + 1 < n ? segmentOf(points[(end + 1) % n]) : -1;
    const kind = car(kindAt(before)) && car(kindAt(after)) && length <= STREET_LINK ? RoadKind.Minor : RoadKind.Path;
    ways.push({ kind, width: kind === RoadKind.Path ? SYNTHETIC_PATH_WIDTH : roadWidth(kind), pts });
  }
  return { points: out, ways };
}

/**
 * The stretch of every graph segment the walk rides, as [t0, t1] intervals of the segment's own
 * parameter (a to b), merged. `cuts`: where the ride joins or leaves the graph, the parameter on
 * the segment there (the network is split at these points even inside a ridden interval).
 */
export function riddenIntervals(graph: RoadGraph, points: readonly PathPoint[], closed: boolean): { ridden: Map<number, [number, number][]>; cuts: Map<number, number[]> } {
  const n = points.length, ridden = new Map<number, [number, number][]>(), cuts = new Map<number, number[]>();
  const add = <T>(map: Map<number, T[]>, s: number, value: T) => { let list = map.get(s); if (!list) map.set(s, list = []); list.push(value); };
  const order = edges(n, closed);
  for (const e of order) {
    const s = segmentOf(points[e]), a = points[(e - 1 + n) % n], b = points[e];
    if (s < 0 || s >= graph.segmentCount) continue;
    const len = graph.slen[s] || 1, t0 = graph.distance(s, a.x, a.z).t, t1 = graph.distance(s, b.x, b.z).t;
    if (Math.abs(t1 - t0) * len > 1e-3) add(ridden, s, [Math.min(t0, t1), Math.max(t0, t1)]);
  }
  // Ends of off-graph stretches, on the segment of the ridden edge beside them.
  order.forEach((e, k) => {
    const next = order[k + 1] ?? (closed ? order[0] : -1);
    if (next < 0) return;
    const here = segmentOf(points[e]), after = segmentOf(points[next]), p = points[e];
    if ((here < 0) === (after < 0)) return;
    const s = here >= 0 ? here : after;
    if (s < graph.segmentCount) add(cuts, s, graph.distance(s, p.x, p.z).t);
  });
  if (!closed && n > 1 && segmentOf(points[1]) < 0 && segmentOf(points[0]) >= 0) add(cuts, segmentOf(points[0]), graph.distance(segmentOf(points[0]), points[0].x, points[0].z).t);
  for (const [s, list] of ridden) {
    const eps = JOIN / (graph.slen[s] || 1);
    list.sort((p, q) => p[0] - q[0]);
    const merged: [number, number][] = [];
    for (const [t0, t1] of list) {
      const last = merged.at(-1);
      if (last && t0 <= last[1] + eps) last[1] = Math.max(last[1], t1); else merged.push([t0, t1]);
    }
    for (const iv of merged) { if (iv[0] < eps) iv[0] = 0; if (iv[1] > 1 - eps) iv[1] = 1; }
    ridden.set(s, merged);
  }
  return { ridden, cuts };
}

/**
 * The road each route point lies on (`w`): the nearest ridden road (`ride` flag) running along
 * the route there, within W_REACH; undefined where none does (a tunnel, a stretch left out).
 */
export function rideRoadIndex(world: Pick<RouteWorld, "roads">, points: readonly { x: number; z: number }[], closed: boolean): (number | undefined)[] {
  const CELL = 16, grid = new Map<number, number[]>(), key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  const segs: { road: number; ax: number; az: number; bx: number; bz: number }[] = [];
  world.roads.forEach((road, r) => {
    if (!road.ride) return;
    for (let i = 2; i < road.pts.length; i += 2) {
      const s = segs.length, ax = road.pts[i - 2], az = road.pts[i - 1], bx = road.pts[i], bz = road.pts[i + 1];
      segs.push({ road: r, ax, az, bx, bz });
      for (let cx = Math.floor((Math.min(ax, bx) - W_REACH) / CELL); cx <= Math.floor((Math.max(ax, bx) + W_REACH) / CELL); cx++)
        for (let cz = Math.floor((Math.min(az, bz) - W_REACH) / CELL); cz <= Math.floor((Math.max(az, bz) + W_REACH) / CELL); cz++) { const k = key(cx, cz); let list = grid.get(k); if (!list) grid.set(k, list = []); list.push(s); }
    }
  });
  const n = points.length;
  return points.map((p, i) => {
    const a = points[i > 0 ? i - 1 : closed ? n - 1 : 0], b = points[i + 1 < n ? i + 1 : closed ? 0 : n - 1], tl = Math.hypot(b.x - a.x, b.z - a.z) || 1, tx = (b.x - a.x) / tl, tz = (b.z - a.z) / tl;
    let best: number | undefined, cost = Infinity;
    for (const s of grid.get(key(Math.floor(p.x / CELL), Math.floor(p.z / CELL))) ?? []) {
      const g = segs[s], dx = g.bx - g.ax, dz = g.bz - g.az, len2 = dx * dx + dz * dz;
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((p.x - g.ax) * dx + (p.z - g.az) * dz) / len2)) : 0;
      const d = Math.hypot(g.ax + dx * t - p.x, g.az + dz * t - p.z);
      if (d > W_REACH) continue;
      const cos = len2 > 1e-9 ? Math.abs((dx * tx + dz * tz) / Math.sqrt(len2)) : 1, c = d + (1 - cos) * 3;
      if (c < cost) { cost = c; best = g.road; }
    }
    return best;
  });
}

/** The street fields a control point takes from the road it lies on (see `streetFields`). */
export function roadFields(road: WorldRoad): { h: number; k: number; u?: 1; c?: 1 } {
  return { h: Math.round(road.width / 2 * 100) / 100, k: road.kind, ...(road.unpaved ? { u: 1 as const } : {}), ...(road.kind === RoadKind.Cycleway && !road.unpaved ? { c: 1 as const } : {}) };
}

/** Control points naming their road (`w`) and taking its street fields; points on no ridden road
 *  keep the fields they have (the graph's street under them) without `w`. */
export function withRoadFields<T extends TrackControlPoint>(world: Pick<RouteWorld, "roads">, points: readonly T[], closed: boolean): T[] {
  const index = rideRoadIndex(world, points, closed);
  return points.map((p, i) => {
    const { w: _w, ...rest } = p, w = index[i];
    if (w === undefined) return rest as T;
    const { h: _h, k: _k, u: _u, c: _c, ...plain } = rest;
    return { ...plain, ...roadFields(world.roads[w]), w } as T;
  });
}
