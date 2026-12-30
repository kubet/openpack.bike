// Your last ride on a route, raced as a ghost: where you were at each second of its ride clock,
// shown at the same second of this ride's clock (both clocks run between their start and stop
// events, so a pause, a coffee stop with the ride paused, moves neither).
import type { RideSample, RideTimerEvent } from "./world/fitExport";
import { METRES_PER_DEGREE, wrapLongitude, type GeoReference } from "@shared/geography";
import { recordedRide, type RecordedRide } from "@shared/recordedRide";
import { madeUpTimes } from "./world/routeImport";
import type { GpxPoint } from "./world/gpxImport";

/** Its distances' spread (a loop: spread into Math.max, a ride over 34 hours of seconds overflowed
 *  Chrome's stack). */
function spanOf(values: ArrayLike<number>): number {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < values.length; i++) { const v = values[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  return values.length ? hi - lo : 0;
}

/** A saved ride as the ghost rides it: at each sample, seconds on its ride clock and metres along
 *  the route from where it began (laps unwrapped), and the station it began at. */
export interface GhostPath { at: Float64Array; dist: Float64Array; start: number }

/** A ride shorter than this (s, or m along the route) is not worth racing. */
const GHOST_MIN_TIME = 30, GHOST_MIN_DISTANCE = 100;
/** A ride without stations began on the start line if it had ridden less than this there (m). A
 *  station that moves this much more (or less) than the ride's distance in a sample is a jump. */
const FRESH_START = 50, JUMP_M = 30;

/** Seconds on the ride clock at epoch ms `t`: the time between each start and its stop. */
export function rideClock(events: readonly RideTimerEvent[], t: number): number {
  let total = 0, since: number | null = null;
  for (const e of events) {
    if (e.t > t) break;
    if (e.kind === "start") { if (since === null) since = e.t; }
    else if (since !== null) { total += e.t - since; since = null; }
  }
  if (since !== null) total += t - since;
  return total / 1000;
}

/**
 * The ghost of a recorded ride on a route `length` m long, or null when there is too little of it.
 * Samples carry the station (`s`); a ride recorded before they did is placed by its distance, when
 * it began on the start line.
 */
export function ghostPath(samples: readonly RideSample[], events: readonly RideTimerEvent[], length: number, closed: boolean, rodeLength = length): GhostPath | null {
  const n = samples.length;
  if (n < 2 || !(length > 0) || !(rodeLength > 0)) return null;
  // Ridden on the route at another length (ghostRaces: within 1 %), its metres stretch to the route
  // as it is (wrapped at the new length, 5 laps of a loop 90 m longer ended 450 m short).
  const scale = length / rodeLength;
  const at = new Float64Array(n), dist = new Float64Array(n), stations = samples.every(p => p.s !== undefined && Number.isFinite(p.s));
  if (!stations && samples[0].d > FRESH_START) return null;
  for (let i = 0; i < n; i++) {
    at[i] = rideClock(events, samples[i].t);
    if (!stations) { dist[i] = samples[i].d * scale; continue; }
    if (!i) continue;
    let step = samples[i].s! - samples[i - 1].s!;
    // Round a loop's start line the station jumps back a lap.
    if (closed) step = ((step % rodeLength) + rodeLength * 1.5) % rodeLength - rodeLength / 2;
    // The rider moved, not ridden (a race's grid, a resync): the ghost rides on by the ride's own
    // distance, not the jump.
    const ridden = samples[i].d - samples[i - 1].d;
    if (Number.isFinite(ridden) && Math.abs(step - ridden) > JUMP_M) step = ridden;
    dist[i] = dist[i - 1] + step * scale;
  }
  if (at[n - 1] - at[0] < GHOST_MIN_TIME || spanOf(dist) < GHOST_MIN_DISTANCE) return null;
  return { at, dist, start: stations ? samples[0].s! * scale : 0 };
}

/** Metres along the route from the ghost's start at `seconds` on its ride clock; null before it
 *  set off or once it has finished. */
export function ghostDistance(path: GhostPath, seconds: number): number | null {
  const { at, dist } = path, n = at.length;
  if (seconds < at[0] || seconds > at[n - 1]) return null;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (at[mid] <= seconds) lo = mid; else hi = mid; }
  const span = at[hi] - at[lo];
  return span > 0 ? dist[lo] + (dist[hi] - dist[lo]) * (seconds - at[lo]) / span : dist[lo];
}

/** The second of its ride clock the ghost had ridden `metres` from its start; null when it never did. */
export function ghostTimeAt(path: GhostPath, metres: number): number | null {
  const { at, dist } = path, n = at.length;
  if (!(metres >= dist[0]) || metres > dist[n - 1]) return null;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (dist[mid] < metres) lo = mid; else hi = mid; }
  const span = dist[hi] - dist[lo];
  return span > 0 ? at[lo] + (at[hi] - at[lo]) * (metres - dist[lo]) / span : at[hi];
}

/** The race with the ghost at `seconds` of your ride, `ridden` m from where you set off (`start`, a
 *  station): how far it is ahead on the road, laps and all, and how long before you it rode where you
 *  are (s, behind negative; null when it never rode there). Null while it isn't riding. Where it set
 *  off from where you did counts the nearer way round a loop (one set off just before the line read a
 *  lap ahead). (On the road a loop's gap wraps at half a lap: a ghost a lap ahead read "wheel", 900 m
 *  ahead on a 1.4 km loop read behind.) */
export function ghostGap(path: GhostPath, seconds: number, start: number, ridden: number, length: number, closed: boolean): { m: number; s: number | null } | null {
  const d = ghostDistance(path, seconds);
  if (d === null) return null;
  let ahead = path.start - start;
  if (closed && length > 0) ahead = ((ahead % length) + length * 1.5) % length - length / 2;
  const t = ghostTimeAt(path, ridden - ahead);
  return { m: ahead + d - ridden, s: t === null ? null : seconds - t };
}

/** A recorded ride's point is on the route within OFF_ROUTE m (farther, riding to the start or a
 *  detour, it is left out); the rider covers at most MAX_SPEED m/s between two points. Where the
 *  route passes near itself, the place that keeps the rider's pace wins: each metre off the pace
 *  weighs PACE_WEIGHT m of distance from the route (a noisy point snapped 135 m ahead). */
const OFF_ROUTE = 60, MAX_SPEED = 25, PACE_WEIGHT = .2, START_PACE = 7;

/**
 * A ride recorded on the map (`RecordedRide`: seconds, latitude, longitude), placed on a route
 * sampled at `route` (x, z pairs `spacing` m apart from its start): each point where it lies along
 * the route, searched forward from the last so a street ridden twice is not taken for the other
 * pass, laps unwrapped. `project` puts a latitude and longitude on the route's ground.
 */
export function placeRide(ride: readonly number[], project: (lat: number, lon: number) => { x: number; z: number }, route: ArrayLike<number>, spacing: number, closed: boolean): GhostPath | null {
  const points = route.length / 2, segments = closed ? points : points - 1, length = segments * spacing;
  if (segments < 1 || ride.length < 6) return null;
  const at: number[] = [], dist: number[] = [];
  let last = -1, lastT = 0, start = 0, total = 0, previous = 0, pace = START_PACE;
  const wrapStep = (step: number) => closed ? ((step % length) + length * 1.5) % length - length / 2 : step;
  const onSegment = (k: number, x: number, z: number) => {
    const i = ((k % points) + points) % points, j = (i + 1) % points, ax = route[i * 2], az = route[i * 2 + 1], dx = route[j * 2] - ax, dz = route[j * 2 + 1] - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    return { d: Math.hypot(x - ax - dx * t, z - az - dz * t), s: (i + t) * spacing, k: i };
  };
  for (let n = 0; n < ride.length; n += 3) {
    const { x, z } = project(ride[n + 1], ride[n + 2]);
    let best = { d: Infinity, s: 0, k: -1 }, bestScore = Infinity;
    // The first point anywhere; after it, the stretch it could have reached since the last.
    const dt = ride[n] - lastT, from = last < 0 ? 0 : last - 2, to = last < 0 ? segments - 1 : last + Math.ceil((dt * MAX_SPEED + OFF_ROUTE) / spacing);
    for (let k = from; k <= (closed ? to : Math.min(to, segments - 1)); k++) {
      if (k < 0) continue;
      const c = onSegment(k, x, z), score = c.d + (last < 0 ? 0 : PACE_WEIGHT * Math.abs(wrapStep(c.s - previous) - pace * dt));
      if (c.d <= OFF_ROUTE && score < bestScore) { best = c; bestScore = score; }
    }
    if (best.k < 0) continue;
    if (last < 0) { start = previous = best.s; }
    else { const step = wrapStep(best.s - previous); total += step; previous = best.s; if (dt > 0) pace += (Math.max(0, Math.min(MAX_SPEED, step / dt)) - pace) * .5; }
    last = best.k; lastT = ride[n];
    at.push(ride[n]); dist.push(total);
  }
  if (at.length < 2 || spanOf(dist) < GHOST_MIN_DISTANCE) return null;
  // Its clock from its first point on the route: a ride to the start isn't the race.
  const t0 = at[0];
  return { at: Float64Array.from(at, t => t - t0), dist: Float64Array.from(dist), start };
}

/** The route a ghost belongs to: the map as the URL names it (saved rides carry the same key). */
export function ghostRouteKey(meta: { routeId?: string; name: string }): string {
  return (typeof location !== "undefined" ? new URLSearchParams(location.search).get("map") : null) ?? meta.routeId ?? meta.name;
}
/** Which ghost rides: the one chosen, or (none of it here) your last ride here, or the route's
 *  recorded ride (a file chosen on one route made the choice "recorded" on every other: none). */
export function pickGhost(choice: string, has: { last: boolean; best: boolean; recorded: boolean }): "last" | "best" | "recorded" | null {
  if (choice === "off") return null;
  if (choice === "best" && has.best) return "best";
  if (choice === "recorded" && has.recorded) return "recorded";
  return has.last ? "last" : has.recorded ? "recorded" : null;
}

/** A ride file's ride to race, or why there is none: a planner's course has times made up for it
 *  (as route import reads them; its ghost rode at 81 km/h). */
export function fileRide(points: readonly GpxPoint[]): RecordedRide | string {
  if (madeUpTimes(points)) return "That file is a planned course: its times aren't a ride to race.";
  return recordedRide(points) ?? "That file has no times to race.";
}
/** A ride file chosen to race on a route, kept in this browser. */
export interface GhostFile { name: string; ride: number[] }
export function loadGhostFile(route: string): GhostFile | null {
  try { const kept = JSON.parse(localStorage.getItem(`op:ghostfile:${route}`) ?? "null"); return kept && typeof kept.name === "string" && Array.isArray(kept.ride) ? kept : null; } catch { return null; }
}
export function saveGhostFile(route: string, file: GhostFile) {
  try { localStorage.setItem(`op:ghostfile:${route}`, JSON.stringify(file)); } catch { /* storage full or blocked: raced this session only */ }
}

/** A latitude and longitude on a route's ground (the projection routes are imported with). */
export function geoToRoute(lat: number, lon: number, geo: GeoReference): { x: number; z: number } {
  return { x: wrapLongitude(lon - geo.longitude) * METRES_PER_DEGREE * Math.cos(geo.projectionLatitude * Math.PI / 180), z: -(lat - geo.latitude) * METRES_PER_DEGREE };
}
/** A route's evenly spaced samples as x, z pairs (a loop's closing duplicate left out), for `placeRide`. */
export function routePoints(track: { closed: boolean; samples: number; points: readonly { x: number; z: number }[] }): Float64Array {
  const n = track.closed ? track.samples : track.samples + 1, out = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) { out[i * 2] = track.points[i].x; out[i * 2 + 1] = track.points[i].z; }
  return out;
}
