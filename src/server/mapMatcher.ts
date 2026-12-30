// Hidden-Markov map matching (Newson & Krumm) of a recorded ride onto the
// street graph. Repeated passes over one street therefore share one exact
// geometry instead of two GPS-noisy roads side by side.

import { RoadKind } from "@shared/routeWorld";
import type { GraphPosition, RoadGraph } from "./roadGraph";

/**
 * Flags describe the path edge that ends at this point. `segment` is the road-graph segment that
 * edge lies on (both its ends on it), or -1 (absent: unknown) where it leaves the graph: unmatched
 * GPS, a step across an unmapped link. The first point of an open path carries the segment it lies
 * on; on a loop, point 0 describes the closing edge from the last point.
 */
export interface PathPoint { x: number; z: number; bridge: boolean; tunnel: boolean; segment?: number }
export interface MatchResult { points: PathPoint[]; matchedFraction: number; usedSegments: Set<number> }

const STEP = 12;           // m between matched GPS samples
const SEARCH = 32;         // m candidate radius
const SIGMA = 7;           // m GPS noise
const BETA = 6;            // m route/GPS distance mismatch scale
const MAX_CANDIDATES = 8;
/** Emission cost of a way running across the GPS heading (times 1 - |cos|): a street crossing the
 *  ride is rarely the one ridden, however near. */
const HEADING = 4;
/**
 * Transition costs that keep the match on one way (towns map a street, its sidewalks and cycle
 * tracks as separate parallel ways a few metres apart; free hopping between them turned the ride
 * into a zig-zag):
 * - SWITCH: changing to a way of another class, unless the GPS turns by SWITCH_TURN or more there;
 * - REVERSE: a route that turns back on itself (a hook to a junction node and back) by more than
 *   the GPS turns plus REVERSE_SLACK, per half turn of excess.
 */
const SWITCH = 1.2, SWITCH_TURN = .6, REVERSE = 5, REVERSE_SLACK = 1.2;
/** A route that turns back on itself (a single turn over U_TURN, counting the GPS heading at
 *  either end: leaving against the way the rider was going is turning back too) where the GPS
 *  turns less than GPS_U_TURN is no way the rider went: never taken (a step across or a break). */
const U_TURN = 2.6, GPS_U_TURN = Math.PI / 2;
/** A step whose net move (over BACK_MIN m) runs against the GPS's own move (over BACK_GPS m) by
 *  more than BACK_COS is backwards: never taken either. */
const BACK_MIN = 3, BACK_GPS = 4, BACK_COS = -.3;
/**
 * Off the map: every sample may also be ridden where no mapped way runs (a path the map lacks, a
 * square, a car park), at the GPS itself. Its emission is that of a way OFF_DISTANCE away, and
 * leaving or rejoining the ways costs OFF_ENTER, so a mapped way within reach always wins unless
 * reaching it means turning back or a detour the GPS never made. Off stretches become synthetic ways.
 */
const OFF_DISTANCE = 22, OFF_ENTER = 2, OFF_EMISSION = .5 * (OFF_DISTANCE / SIGMA) ** 2;
/**
 * Unmapped links: the map often lacks the few metres joining a street to the cycle track or path
 * beside it (a kerb ramp, a crossing), so the graph route between them is a detour to the next
 * junction and back. Where it is longer than HOP_DETOUR × the straight gap (plus HOP_EXTRA) and the
 * gap is under HOP_MAX, the match may step straight across at a cost of HOP.
 */
const HOP_MAX = 15, HOP_DETOUR = 1.8, HOP_EXTRA = 10, HOP = 2.5;
/** Matched runs are simplified to this tolerance (m): street geometry stays straight. */
const SIMPLIFY = .3;
/** Detours: the path leaving and coming back within DETOUR_CLOSE after at least DETOUR_MIN of road,
 *  whose far end no GPS sample comes within DETOUR_GPS of (nor, on a route that turns back, the GPS
 *  turns back beside), is cut (m). */
const DETOUR_CLOSE = 3, DETOUR_MIN = 12, DETOUR_MAX = 120, DETOUR_GPS = 6;
/** Knots: within KNOT_WINDOW of path, a stretch KNOT_SAVING longer than (and KNOT_RATIO times) the
 *  shortest way between its ends, with every GPS sample of it within DETOUR_GPS of that way, is
 *  replaced by it (junction clusters of tiny ways make GPS noise into triangles and zig-zags). */
const KNOT_WINDOW = 40, KNOT_SAVING = 3, KNOT_RATIO = 1.3;
/** Spurs the GPS made (see gpsTurnsBack): its samples SPUR_BACK (m: most of a STEP, so the sample
 *  before a straight run into the turn counts) behind the tip, within SPUR_SLACK samples either side
 *  of the spike's own, and no more than SPUR_SAMPLES before its tip's (a run of cuts leaves the last
 *  point kept far back). */
const SPUR_BACK = 10, SPUR_SLACK = 2, SPUR_SAMPLES = 20;

const KIND_PENALTY: Partial<Record<RoadKind, number>> = {
  [RoadKind.Motorway]: 7, [RoadKind.Trunk]: .4, [RoadKind.Service]: .5, [RoadKind.Track]: .6, [RoadKind.Path]: 1.2,
  [RoadKind.Cycleway]: .15, [RoadKind.Footway]: 1.4, [RoadKind.Pedestrian]: .8, [RoadKind.Steps]: 9,
};
const TRAVEL_COST: Partial<Record<RoadKind, number>> = {
  [RoadKind.Motorway]: 4, [RoadKind.Footway]: 1.35, [RoadKind.Path]: 1.25, [RoadKind.Pedestrian]: 1.15, [RoadKind.Steps]: 6,
};

/** `off`: the rider off the mapped ways, at the GPS sample itself (segment -1). */
interface Candidate extends GraphPosition { emission: number; prior?: number; off?: true }

function resample(points: readonly { x: number; z: number }[], step: number) {
  const out: { x: number; z: number; hx: number; hz: number }[] = [];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-6) continue;
    const hx = (b.x - a.x) / len, hz = (b.z - a.z) / len;
    for (let d = carry; d < len; d += step) out.push({ x: a.x + hx * d, z: a.z + hz * d, hx, hz });
    carry = (carry - len) % step; if (carry < 0) carry += step;
  }
  const last = points.at(-1)!, prev = out.at(-1);
  if (!prev || Math.hypot(prev.x - last.x, prev.z - last.z) > step * .4) out.push({ x: last.x, z: last.z, hx: prev?.hx ?? 1, hz: prev?.hz ?? 0 });
  return out;
}

/** Total absolute turning (rad) along a polyline given as x, z pairs; legs under .5 m are skipped. */
export function turning(pts: readonly number[]): number { return turns(pts).total; }
/** Total and largest single turn (rad) along a polyline (legs under .5 m skipped). */
function turns(pts: readonly number[]): { total: number; max: number } {
  let total = 0, max = 0, px = NaN, pz = NaN;
  for (let i = 2; i < pts.length; i += 2) {
    const dx = pts[i] - pts[i - 2], dz = pts[i + 1] - pts[i - 1], l = Math.hypot(dx, dz);
    if (l < .5) continue;
    if (Number.isFinite(px)) { const a = Math.acos(Math.max(-1, Math.min(1, (px * dx + pz * dz) / l))); total += a; max = Math.max(max, a); }
    px = dx / l; pz = dz / l;
  }
  return { total, max };
}

/** `turnsBack`: the recording turns back (meta.imported.turns, so its ride keeps turns): a detour whose
 *  far end the GPS turned back beside is kept (elsewhere the ride cuts every hook, part of a kept one). */
export function matchRoute(graph: RoadGraph, input: readonly { x: number; z: number }[], closed: boolean, turnsBack = false): MatchResult {
  const samples = resample(closed ? [...input, input[0]] : input, STEP);
  const near: number[] = [];
  const travel = (segment: number) => TRAVEL_COST[graph.attrs[graph.sattr[segment]].kind] ?? 1;
  const kindOf = (segment: number) => segment < 0 ? -1 : graph.attrs[graph.sattr[segment]].kind;
  const atGrade = (segment: number) => { if (segment < 0) return true; const a = graph.attrs[graph.sattr[segment]]; return !a.bridge && !a.tunnel; };
  // Off the map a rider may reach a footway or cycle deck (its ramps and stairs are often not
  // joined to the paths below in the tiles), never a carriageway deck or a tunnel.
  const steppable = (segment: number) => { if (atGrade(segment)) return true; const a = graph.attrs[graph.sattr[segment]]; return !a.tunnel && a.kind >= RoadKind.Path && a.kind !== RoadKind.Steps; };
  // How far the GPS turns between two samples, over a sample either side (the recorded heading
  // is noisy at one step).
  const gpsTurn = (t: number) => {
    const a = samples[Math.max(0, t - 2)], b = samples[Math.min(samples.length - 1, t + 1)];
    return Math.acos(Math.max(-1, Math.min(1, a.hx * b.hx + a.hz * b.hz)));
  };

  // Candidate positions per sample.
  const candidates: Candidate[][] = samples.map(sample => {
    const list: Candidate[] = [];
    for (const s of graph.segmentsNear(sample.x, sample.z, SEARCH, near)) {
      const attr = graph.attrs[graph.sattr[s]];
      const hit = graph.distance(s, sample.x, sample.z);
      const a = graph.sa[s], b = graph.sb[s], len = graph.slen[s] || 1;
      const cos = Math.abs(((graph.nx[b] - graph.nx[a]) * sample.hx + (graph.nz[b] - graph.nz[a]) * sample.hz) / len);
      const emission = .5 * (hit.d / SIGMA) ** 2 + (KIND_PENALTY[attr.kind] ?? 0) + (1 - cos) * HEADING;
      list.push({ segment: s, t: hit.t, x: hit.x, z: hit.z, emission, prior: (KIND_PENALTY[attr.kind] ?? 0) + (1 - cos) * HEADING });
    }
    list.sort((p, q) => p.emission - q.emission);
    const kept: Candidate[] = [];
    for (const c of list) {
      if (kept.some(k => Math.hypot(k.x - c.x, k.z - c.z) < 2)) continue;
      kept.push(c); if (kept.length >= MAX_CANDIDATES) break;
    }
    // Kind/heading priors rank mapped ways against each other. They must not make a forest
    // footway less likely than unmapped ground at the same distance.
    const prior = kept.length ? Math.min(...kept.map(c => c.prior ?? 0)) : 0;
    kept.push({ segment: -1, t: 0, x: sample.x, z: sample.z, emission: OFF_EMISSION + prior, off: true });
    return kept;
  });

  // Viterbi with explicit breaks where no connected hypothesis survives. `hop[t][j]`: the best way
  // into candidate j at sample t steps straight across an unmapped link.
  const score: number[][] = [], back: number[][] = [], hop: boolean[][] = [];
  const chains: { start: number; end: number }[] = [];
  let chainStart = -1;
  const closeChain = (end: number) => { if (chainStart >= 0 && end >= chainStart) chains.push({ start: chainStart, end }); chainStart = -1; };
  for (let t = 0; t < samples.length; t++) {
    const current = candidates[t];
    score[t] = current.map(c => c.emission); back[t] = current.map(() => -1); hop[t] = current.map(() => false);
    if (!current.length) { closeChain(t - 1); continue; }
    if (chainStart < 0) { chainStart = t; continue; }
    const previous = candidates[t - 1], gx = samples[t].x - samples[t - 1].x, gz = samples[t].z - samples[t - 1].z, gps = Math.hypot(gx, gz);
    const limit = Math.max(60, gps * 3 + 20), turn = gpsTurn(t);
    const next = current.map(() => Infinity), from = current.map(() => -1), hopped = current.map(() => false);
    previous.forEach((p, i) => {
      if (!Number.isFinite(score[t - 1][i])) return;
      const routes = p.off ? current.map(() => ({ distance: Infinity, path: [] as number[] })) : graph.distances(p, current, limit, travel);
      routes.forEach((route, j) => {
        const c = current[j], mx = c.x - p.x, mz = c.z - p.z, moved = Math.hypot(mx, mz);
        if (moved > BACK_MIN && gps > BACK_GPS && (mx * gx + mz * gz) / (moved * gps) < BACK_COS) return;
        if (p.off || c.off) {
          // Along the GPS off the map, or leaving / rejoining the mapped ways straight; never onto
          // or off a carriageway deck or a tunnel (their ends are mapped).
          if (!steppable(p.segment) || !steppable(c.segment)) return;
          const value = score[t - 1][i] + (p.off && c.off ? 0 : Math.abs(moved - gps) / BETA + OFF_ENTER) + c.emission;
          if (value < next[j]) { next[j] = value; from[j] = i; hopped[j] = false; }
          return;
        }
        const switched = kindOf(p.segment) !== kindOf(c.segment) ? (turn >= SWITCH_TURN ? SWITCH * .25 : SWITCH) : 0;
        let cost = Infinity;
        if (Number.isFinite(route.distance)) {
          const pts = [p.x, p.z];
          for (const node of route.path) pts.push(graph.nx[node], graph.nz[node]);
          pts.push(c.x, c.z);
          const excess = Math.max(0, turning(pts) - turn - REVERSE_SLACK);
          const a = samples[t - 1], b = samples[t], ends = [p.x - a.hx * 2, p.z - a.hz * 2, ...pts, c.x + b.hx * 2, c.z + b.hz * 2];
          if (!(turn < GPS_U_TURN && turns(ends).max > U_TURN)) cost = Math.abs(route.distance - gps) / BETA + switched + REVERSE * excess / Math.PI;
        }
        const gap = Math.hypot(c.x - p.x, c.z - p.z);
        let viaHop = false;
        // Never onto or off a bridge or tunnel: those change level, and their ends are mapped.
        if (gap < HOP_MAX && atGrade(p.segment) && atGrade(c.segment) && !(route.distance <= gap * HOP_DETOUR + HOP_EXTRA)) {
          const hopCost = Math.abs(gap - gps) / BETA + HOP + switched;
          if (hopCost < cost) { cost = hopCost; viaHop = true; }
        }
        if (!Number.isFinite(cost)) return;
        const value = score[t - 1][i] + cost + c.emission;
        if (value < next[j]) { next[j] = value; from[j] = i; hopped[j] = viaHop; }
      });
    });
    if (next.every(v => !Number.isFinite(v))) { closeChain(t - 1); chainStart = t; continue; }
    score[t] = next; back[t] = from; hop[t] = hopped;
  }
  closeChain(samples.length - 1);

  // Backtrack each chain and rebuild geometry along the graph.
  const points: PathPoint[] = [], used = new Set<number>(), sampleOf: number[] = [];
  let matchedSamples = 0;
  const push = (x: number, z: number, segment: number, sample: number) => {
    const attr = segment >= 0 ? graph.attrs[graph.sattr[segment]] : undefined;
    const last = points.at(-1);
    if (last && Math.hypot(last.x - x, last.z - z) < .05) return;
    points.push({ x, z, bridge: !!attr?.bridge, tunnel: !!attr?.tunnel, segment }); sampleOf.push(sample);
  };
  let cursor = 0;
  for (const chain of chains) {
    // Unmatched GPS between chains stays as recorded.
    for (; cursor < chain.start; cursor++) push(samples[cursor].x, samples[cursor].z, -1, cursor);
    const chosen: Candidate[] = [], hops: boolean[] = [];
    let best = 0;
    for (let i = 1; i < score[chain.end].length; i++) if (score[chain.end][i] < score[chain.end][best]) best = i;
    for (let t = chain.end; t >= chain.start; t--) { chosen.push(candidates[t][best]); hops.push(hop[t][best]); best = back[t][best]; if (best < 0 && t > chain.start) best = 0; }
    chosen.reverse(); hops.reverse();
    matchedSamples += chosen.filter(c => !c.off).length;
    let previous = chosen[0];
    // Reached from unmatched GPS or across a break: that edge is off the graph.
    push(previous.x, previous.z, points.length ? -1 : previous.segment, chain.start); if (!previous.off) used.add(previous.segment);
    for (let k = 1; k < chosen.length; k++) {
      const next = chosen[k], t = chain.start + k;
      if (next.off || previous.off) { push(next.x, next.z, -1, t); if (!next.off) used.add(next.segment); previous = next; continue; }
      if (next.segment === previous.segment) {
        // Ignore sub-step GPS jitter backwards along the same street.
        if (Math.hypot(next.x - previous.x, next.z - previous.z) < 1) continue;
        push(next.x, next.z, next.segment, t); previous = next; continue;
      }
      const route = hops[k] ? null : graph.distances(previous, [next], 400, travel)[0];
      if (!route || !Number.isFinite(route.distance)) { push(next.x, next.z, -1, t); used.add(next.segment); previous = next; continue; }
      let lastNode = -1;
      for (const node of route.path) {
        const seg = lastNode < 0 ? previous.segment : segmentBetween(graph, lastNode, node);
        push(graph.nx[node], graph.nz[node], seg, t);
        if (seg >= 0) used.add(seg);
        lastNode = node;
      }
      push(next.x, next.z, next.segment, t); used.add(next.segment);
      previous = next;
    }
    cursor = chain.end + 1;
  }
  for (; cursor < samples.length; cursor++) push(samples[cursor].x, samples[cursor].z, -1, cursor);
  // The GPS a turn back is judged by (detours, spurs): the recording's samples (a loop's hop from its
  // end back to its start is none: a loop recorded on past its start turns back there only by that hop).
  let recordedLength = 0;
  for (let i = 1; i < input.length; i++) recordedLength += Math.hypot(input[i].x - input[i - 1].x, input[i].z - input[i - 1].z);
  const recorded = closed ? samples.slice(0, Math.floor(recordedLength / STEP) + 1) : samples;
  const cut = withoutDetours(points, sampleOf, samples, turnsBack ? recorded : undefined), untied = withoutKnots(graph, cut.points, cut.sampleOf, samples);
  // Spurs go first: simplification would merge a spike's short legs into long ones it keeps.
  // Cuts join points that no longer share a segment: every edge's segment is checked again.
  const cleaned = simplifyRuns(resolveSegments(graph, removeSpurs(untied.points, { sampleOf: untied.sampleOf, sampleTo: untied.sampleTo, samples: recorded }), false));
  return { points: closed ? resolveSegments(graph, closeLoop(cleaned, graph, travel), true) : cleaned, matchedFraction: samples.length ? matchedSamples / samples.length : 0, usedSegments: used };
}

/** A point lies on a segment within this distance (m): the path's graph points are projections. */
const ON_SEGMENT = .05;

/**
 * Every edge's `segment` made true: kept where both ends lie on it, else the segment both ends lie
 * on (a cut joined two points of one street), else -1. The first point of an open path gets the
 * segment it lies on; on a loop, point 0 gets the closing edge's.
 */
export function resolveSegments(graph: RoadGraph, points: readonly PathPoint[], closed: boolean): PathPoint[] {
  const n = points.length, near: number[] = [];
  const on = (s: number, p: PathPoint) => s >= 0 && s < graph.segmentCount && graph.distance(s, p.x, p.z).d < ON_SEGMENT;
  const shared = (a: PathPoint, b: PathPoint) => {
    for (const s of graph.segmentsNear((a.x + b.x) / 2, (a.z + b.z) / 2, Math.hypot(b.x - a.x, b.z - a.z) / 2 + ON_SEGMENT, near)) if (on(s, a) && on(s, b)) return s;
    return -1;
  };
  return points.map((p, i) => {
    const s = p.segment ?? -1;
    if (i === 0 && !closed) {
      if (on(s, p)) return p;
      const next = points[1], edge = next ? next.segment ?? -1 : -1;
      return { ...p, segment: on(edge, p) ? edge : -1 };
    }
    const a = points[(i - 1 + n) % n];
    if (on(s, a) && on(s, p)) return p;
    // The edge's own flags stay (a bridge edge between two points of a deck is still on it).
    const found = shared(a, p);
    return found === s ? p : { ...p, segment: found };
  });
}

/**
 * Detours the GPS never made: wherever the path leaves a point and comes back within DETOUR_CLOSE
 * after DETOUR_MIN–DETOUR_MAX of road, and no GPS sample of that stretch (nor one either side)
 * comes within DETOUR_GPS of the loop's far end, the loop is cut; given the recorded GPS (`recorded`),
 * not where a sample comes within HOP_MAX of that end and the GPS turned back on its line across the
 * road (gpsTurnsBack: a U-turn ridden on a way beside it).
 * `sampleOf[i]` is the GPS sample point i was matched from.
 */
export function withoutDetours(points: readonly PathPoint[], sampleOf: readonly number[], samples: readonly { x: number; z: number }[], recorded?: readonly { x: number; z: number }[]): { points: PathPoint[]; sampleOf: number[] } {
  const n = points.length, st = new Float64Array(n), keep = new Uint8Array(n).fill(1);
  for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    // The last point within DETOUR_CLOSE of i, DETOUR_MIN..DETOUR_MAX of road later.
    let close = -1;
    for (let j = i + 1; j < n && st[j] - st[i] <= DETOUR_MAX; j++) if (st[j] - st[i] >= DETOUR_MIN && Math.hypot(points[j].x - points[i].x, points[j].z - points[i].z) < DETOUR_CLOSE) close = j;
    if (close < 0) continue;
    let tip = i, far = 0;
    for (let k = i + 1; k < close; k++) { const d = Math.hypot(points[k].x - points[i].x, points[k].z - points[i].z); if (d > far) { far = d; tip = k; } }
    if (far < DETOUR_CLOSE * 2) continue;
    const t0 = Math.max(0, sampleOf[i] - 1), t1 = Math.min(samples.length - 1, sampleOf[close] + 1);
    let gps = Infinity;
    for (let t = t0; t <= t1; t++) gps = Math.min(gps, Math.hypot(samples[t].x - points[tip].x, samples[t].z - points[tip].z));
    if (gps <= DETOUR_GPS || recorded && gps <= HOP_MAX && gpsTurnsBack(points[i], points[tip], points[close], sampleOf[i], sampleOf[tip], sampleOf[close], recorded)) continue;
    for (let k = i + 1; k < close; k++) keep[k] = 0;
    i = close - 1;
  }
  return { points: points.filter((_, i) => keep[i]), sampleOf: sampleOf.filter((_, i) => keep[i]) };
}

/**
 * Knots cut (see KNOT_WINDOW): the matched path between two of its points replaced by the shortest
 * way along the graph where that is much shorter and the GPS of the stretch lies along it. Only
 * stretches wholly on the graph are touched (a step across an unmapped link stays). The way's
 * points stand for the stretch's samples: `sampleOf` its start's, `sampleTo` its end's (any other
 * point: its own in both).
 */
export function withoutKnots(graph: RoadGraph, input: readonly PathPoint[], sampleOf: readonly number[], samples: readonly { x: number; z: number }[]): { points: PathPoint[]; sampleOf: number[]; sampleTo: number[] } {
  const points = input.slice(), n = points.length, st = new Float64Array(n);
  for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  const on = (s: number | undefined, p: PathPoint) => s !== undefined && s >= 0 && graph.distance(s, p.x, p.z).d < ON_SEGMENT;
  const position = (i: number): GraphPosition | null => {
    const p = points[i], s = on(points[i].segment, p) ? points[i].segment! : i + 1 < n && on(points[i + 1].segment, p) ? points[i + 1].segment! : -1;
    return s < 0 ? null : { segment: s, t: graph.distance(s, p.x, p.z).t, x: p.x, z: p.z };
  };
  const nearWay = (x: number, z: number, way: readonly number[]) => {
    let best = Infinity;
    for (let k = 2; k < way.length; k += 2) { const ax = way[k - 2], az = way[k - 1], dx = way[k] - ax, dz = way[k + 1] - az, l2 = dx * dx + dz * dz, t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0; best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z)); }
    return best;
  };
  const out: PathPoint[] = [], outSample: number[] = [], outTo: number[] = [];
  for (let i = 0; i < n;) {
    // (A cut's end may coincide with the last node of its way.)
    const last = out.at(-1);
    if (!last || Math.hypot(last.x - points[i].x, last.z - points[i].z) >= .05) { out.push(points[i]); outSample.push(sampleOf[i]); outTo.push(sampleOf[i]); }
    const from = position(i);
    const ends: number[] = [], targets: GraphPosition[] = [];
    if (from) for (let j = i + 1; j < n && st[j] - st[i] <= KNOT_WINDOW; j++) {
      if ((points[j].segment ?? -1) < 0) break;
      const at = on(points[j].segment, points[j]) ? points[j].segment! : -1;
      if (j >= i + 2 && at >= 0) { ends.push(j); targets.push({ segment: at, t: graph.distance(at, points[j].x, points[j].z).t, x: points[j].x, z: points[j].z }); }
    }
    let next = i + 1;
    if (from && ends.length) {
      const routes = graph.distances(from, targets, KNOT_WINDOW * 1.2, () => 1);
      for (let e = ends.length - 1; e >= 0; e--) {
        const j = ends[e], route = routes[e], walked = st[j] - st[i];
        if (!Number.isFinite(route.distance) || walked - route.distance < KNOT_SAVING || walked < route.distance * KNOT_RATIO) continue;
        const way = [points[i].x, points[i].z];
        for (const node of route.path) way.push(graph.nx[node], graph.nz[node]);
        way.push(points[j].x, points[j].z);
        let fits = true;
        for (let t = sampleOf[i]; t <= sampleOf[j] && fits; t++) fits = nearWay(samples[t].x, samples[t].z, way) <= DETOUR_GPS;
        if (!fits) continue;
        let last = -1;
        for (const node of route.path) {
          const seg = last < 0 ? from.segment : segmentBetween(graph, last, node), attr = seg >= 0 ? graph.attrs[graph.sattr[seg]] : undefined;
          if (Math.hypot(graph.nx[node] - out.at(-1)!.x, graph.nz[node] - out.at(-1)!.z) >= .05) { out.push({ x: graph.nx[node], z: graph.nz[node], bridge: !!attr?.bridge, tunnel: !!attr?.tunnel, segment: seg }); outSample.push(sampleOf[i]); outTo.push(sampleOf[j]); }
          last = node;
        }
        // Point j now ends an edge along its own segment; it may start the next cut.
        const attr = graph.attrs[graph.sattr[targets[e].segment]];
        points[j] = { ...points[j], bridge: !!attr.bridge, tunnel: !!attr.tunnel, segment: targets[e].segment };
        next = j;
        break;
      }
    }
    i = next;
  }
  return { points: out, sampleOf: outSample, sampleTo: outTo };
}

/** Douglas–Peucker to SIMPLIFY over the whole path, keeping every point whose bridge or tunnel
 *  flag differs from its neighbours' (structure ends stay exact) and every point where the path
 *  moves onto another graph segment (it follows the mapped geometry node by node). */
export function simplifyRuns(points: readonly PathPoint[], tolerance = SIMPLIFY): PathPoint[] {
  const n = points.length;
  if (n < 3) return points.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  for (let i = 1; i < n - 1; i++) if (points[i].bridge !== points[i - 1].bridge || points[i].tunnel !== points[i - 1].tunnel || points[i].bridge !== points[i + 1].bridge || points[i].tunnel !== points[i + 1].tunnel
    || (points[i].segment ?? -1) !== (points[i + 1].segment ?? -1)) keep[i] = 1;
  const stack: [number, number][] = [];
  for (let a = 0, b = 1; b < n; b++) if (keep[b]) { stack.push([a, b]); a = b; }
  while (stack.length) {
    const [a, b] = stack.pop()!;
    if (b - a < 2) continue;
    const ax = points[a].x, az = points[a].z, dx = points[b].x - ax, dz = points[b].z - az, len2 = dx * dx + dz * dz;
    let worst = -1, far = tolerance;
    for (let k = a + 1; k < b; k++) {
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((points[k].x - ax) * dx + (points[k].z - az) * dz) / len2)) : 0;
      const d = Math.hypot(ax + dx * t - points[k].x, az + dz * t - points[k].z);
      if (d > far) { far = d; worst = k; }
    }
    if (worst < 0) continue;
    keep[worst] = 1; stack.push([a, worst], [worst, b]);
  }
  return points.filter((_, i) => keep[i]);
}

function segmentBetween(graph: RoadGraph, a: number, b: number): number {
  for (const s of graph.adjacency[a]) if (graph.sa[s] === b || graph.sb[s] === b) return s;
  return -1;
}

/** A recorded loop rarely ends exactly where it began: trim an overrun past the
 *  start, or route a short remaining gap along the streets. */
export function closeLoop(points: PathPoint[], graph: RoadGraph, travel: (segment: number) => number): PathPoint[] {
  if (points.length < 8) return points;
  const start = points[0];
  // Overrun: the final stretch passes the start again (within 4 m) — cut it there.
  let walked = 0;
  for (let k = points.length - 2; k > points.length / 2 && walked < 400; k--) {
    const a = points[k], b = points[k + 1], dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz;
    walked += Math.sqrt(len2);
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((start.x - a.x) * dx + (start.z - a.z) * dz) / len2)) : 0;
    if (Math.hypot(a.x + dx * t - start.x, a.z + dz * t - start.z) < 4) {
      const out = points.slice(0, k + 1);
      if (t > .05 && Math.hypot(a.x + dx * t - a.x, a.z + dz * t - a.z) > .5 && Math.hypot(a.x + dx * t - start.x, a.z + dz * t - start.z) > .5) out.push({ ...b, x: a.x + dx * t, z: a.z + dz * t });
      while (out.length > 2 && Math.hypot(out.at(-1)!.x - start.x, out.at(-1)!.z - start.z) < .5) out.pop();
      return out;
    }
  }
  // Short gap: continue along the street graph back to the start.
  const last = points.at(-1)!, gap = Math.hypot(last.x - start.x, last.z - start.z);
  if (gap < .5) return points.slice(0, -1);
  if (gap > 400) return points;
  const near: number[] = [];
  const position = (p: PathPoint) => { let best = -1, hit = { d: Infinity, t: 0, x: 0, z: 0 }; for (const s of graph.segmentsNear(p.x, p.z, 3, near)) { const h = graph.distance(s, p.x, p.z); if (h.d < hit.d) { hit = h; best = s; } } return best < 0 ? null : { segment: best, t: hit.t, x: hit.x, z: hit.z }; };
  const from = position(last), to = position(start);
  if (!from || !to) return points;
  const route = graph.distances(from, [to], gap * 3 + 60, travel)[0];
  if (!Number.isFinite(route.distance)) return points;
  const out = points.slice();
  let previous = -1;
  for (const node of route.path) {
    const seg = previous < 0 ? from.segment : segmentBetween(graph, previous, node);
    const attr = seg >= 0 ? graph.attrs[graph.sattr[seg]] : undefined;
    out.push({ x: graph.nx[node], z: graph.nz[node], bridge: !!attr?.bridge, tunnel: !!attr?.tunnel, segment: seg });
    previous = node;
  }
  while (out.length > 2 && Math.hypot(out.at(-1)!.x - start.x, out.at(-1)!.z - start.z) < .5) out.pop();
  // Spurs where the closing way joins (the path before it was cleaned with its GPS).
  const join = Math.max(0, points.length - 2);
  return [...out.slice(0, join), ...removeSpurs(out.slice(join))];
}

/**
 * Remove short out-and-back spikes created by candidate jitter at junctions. Given the GPS (each
 * point's sample, the samples), a spike it made itself stays: an out-and-back's or a U-turn's turn,
 * a ride into a side street and back (cut, every pass took a sample off each leg: a U-turn's tip
 * came ~50 m short of the GPS's).
 */
export function removeSpurs(points: PathPoint[], gps?: { sampleOf: readonly number[]; sampleTo?: readonly number[]; samples: readonly { x: number; z: number }[] }): PathPoint[] {
  // A point's samples: sampleOf[i]..sampleTo[i] (a knot's way spans its stretch's). A spike's GPS runs
  // on at most one sample past its next point's own: a stop's jitter can fill a knot's samples.
  let out = points, sampleOf = gps?.sampleOf, sampleTo = gps?.sampleTo ?? gps?.sampleOf;
  for (let pass = 0; pass < 4; pass++) {
    const next: PathPoint[] = [], nextSample: number[] = [], nextTo: number[] = [];
    let changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = next.at(-1), b = out[i], c = out[i + 1];
      if (a && c) {
        const ab = Math.hypot(b.x - a.x, b.z - a.z), bc = Math.hypot(c.x - b.x, c.z - b.z);
        const dot = ((b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z)) / Math.max(1e-6, ab * bc);
        if (dot < -.92 && Math.min(ab, bc) < 18 && !(gps && sampleOf && gpsTurnsBack(a, b, c, nextSample.at(-1)!, sampleOf[i], Math.min(sampleTo![i + 1], sampleOf[i + 1] + 1), gps.samples))) { changed = true; continue; }
      }
      next.push(b); if (sampleOf) { nextSample.push(sampleOf[i]); nextTo.push(sampleTo![i]); }
    }
    out = next; if (sampleOf) { sampleOf = nextSample; sampleTo = nextTo; }
    if (!changed) break;
  }
  return out;
}

/** Whether the GPS turned back at the tip b of the spike a → b → c (their samples sa ≤ sb ≤ sc): along
 *  the spike, a sample within DETOUR_GPS of the tip's line across it, with one before it and one
 *  after it SPUR_BACK behind both it and the tip (noise between samples a STEP apart makes no such
 *  fall). */
function gpsTurnsBack(a: PathPoint, b: PathPoint, c: PathPoint, sa: number, sb: number, sc: number, samples: readonly { x: number; z: number }[]): boolean {
  const ab = Math.hypot(b.x - a.x, b.z - a.z), bc = Math.hypot(c.x - b.x, c.z - b.z);
  // Into the tip: between the way in and the way back out.
  let vx = (b.x - a.x) / ab - (c.x - b.x) / bc, vz = (b.z - a.z) / ab - (c.z - b.z) / bc;
  const v = Math.hypot(vx, vz); vx /= v; vz /= v;
  const t0 = Math.max(0, sa - SPUR_SLACK, sb - SPUR_SAMPLES), t1 = Math.min(samples.length - 1, sc + SPUR_SLACK);
  let low = Infinity, peak = Infinity;
  for (let t = t0; t <= t1; t++) {
    const s = samples[t], dx = s.x - b.x, dz = s.z - b.z, along = dx * vx + dz * vz;
    // Behind: back along the spike, within 45° of it (not off to one side, as a bend's GPS is).
    const behind = Math.abs(dx * vz - dz * vx) <= -along;
    if (behind && peak < Infinity && along <= Math.min(-SPUR_BACK, peak - SPUR_BACK)) return true;
    if (along >= -DETOUR_GPS && low <= Math.min(-SPUR_BACK, along - SPUR_BACK)) peak = Math.min(peak, along);
    if (behind) low = Math.min(low, along);
  }
  return false;
}

/** Round junction corners so the road ribbon never folds on its inner edge. */
export function filletCorners(points: readonly PathPoint[], closed: boolean, radius = 9): PathPoint[] {
  const n = points.length;
  if (n < 3) return points.slice();
  const out: PathPoint[] = [];
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const hasPrev = closed || i > 0, hasNext = closed || i < n - 1;
    if (!hasPrev || !hasNext) { out.push(p); continue; }
    const a = points[(i - 1 + n) % n], c = points[(i + 1) % n];
    const ax = p.x - a.x, az = p.z - a.z, cx = c.x - p.x, cz = c.z - p.z;
    const la = Math.hypot(ax, az), lc = Math.hypot(cx, cz);
    if (la < .01 || lc < .01) { out.push(p); continue; }
    const dot = Math.max(-1, Math.min(1, (ax * cx + az * cz) / (la * lc))), turn = Math.acos(dot);
    if (turn < .18 || turn > 2.9) { out.push(p); continue; }
    let tangent = radius * Math.tan(turn / 2);
    tangent = Math.min(tangent, la * .48, lc * .48);
    if (tangent < .6) { out.push(p); continue; }
    const r = tangent / Math.tan(turn / 2);
    const sx = p.x - ax / la * tangent, sz = p.z - az / la * tangent, ex = p.x + cx / lc * tangent, ez = p.z + cz / lc * tangent;
    // Arc centre lies along the inward normal at the start tangent point.
    const side = Math.sign(ax * cz - az * cx) || 1, nx = -az / la * side, nz = ax / la * side;
    const ox = sx + nx * r, oz = sz + nz * r;
    const a0 = Math.atan2(sz - oz, sx - ox), a1 = Math.atan2(ez - oz, ex - ox);
    let sweep = a1 - a0; while (sweep > Math.PI) sweep -= Math.PI * 2; while (sweep < -Math.PI) sweep += Math.PI * 2;
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) * r / 2.5));
    for (let k = 0; k <= steps; k++) {
      const ang = a0 + sweep * k / steps;
      const edge = k * 2 <= steps ? p : c;
      out.push({ x: ox + Math.cos(ang) * r, z: oz + Math.sin(ang) * r, bridge: edge.bridge, tunnel: edge.tunnel, segment: edge.segment });
    }
  }
  return out;
}

/** Uniform arc-length resampling; each output point keeps its edge flags. */
export function resamplePath(points: readonly PathPoint[], spacing: number, closed: boolean): PathPoint[] {
  const pts = closed ? [...points, points[0]] : points.slice();
  const stations = [0];
  for (let i = 1; i < pts.length; i++) stations.push(stations[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const total = stations.at(-1)!, count = Math.max(4, Math.round(total / spacing));
  const out: PathPoint[] = [];
  let cursor = 0;
  for (let i = 0; i < (closed ? count : count + 1); i++) {
    const s = i / count * total;
    while (cursor < pts.length - 2 && stations[cursor + 1] < s) cursor++;
    const a = pts[cursor], b = pts[cursor + 1], span = stations[cursor + 1] - stations[cursor], t = span > 1e-9 ? (s - stations[cursor]) / span : 0;
    out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, bridge: b.bridge, tunnel: b.tunnel, segment: b.segment });
  }
  return out;
}
