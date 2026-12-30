// The ridden road's cross-section along a real-world route. On routes of the one road network
// (street data version 5) the ride lies on roads of the route world (`w`), which the network
// draws like any other; this cross-section is then drawn only where the ride has no such road
// (its bridge decks, tunnels, stretches without street data, and older routes), and it gives the
// terrain the ridden width and physics the riding line (`ridingLines`). Where drawn, the ribbon
// is the way followed: a street keeps its mapped carriageway width, lane markings by the same rule
// as the painted network, and a raised kerb with a sidewalk of its class in town (a soft verge in
// the country); a cycleway is a red cycle track with white edges; a footway, path or pedestrian
// street is slab paving; an unpaved way is gravel. Paths are widened to a rideable minimum.
// Changes of kind are clean (one 2 m ribbon step); widths taper, the wider way winning.
// Worker-safe: no three.js.
import { RoadKind, type RouteWorld } from "./routeWorld";

/** Cycle: the ride's own cycleway, a red track with the footpath beside it; Footpath and
 *  CycleTrack: a footway or cycleway of the road network drawn by the ride (on its decks), as the
 *  network paints them: grey asphalt, a red track alone. */
export enum RideSurface { Asphalt = 0, Cycle = 1, Paving = 2, Gravel = 3, Footpath = 4, CycleTrack = 5 }
/** What edges one side of the ridden surface. */
export enum RideEdge { Verge = 0, Kerb = 1, Flush = 2,
  /** None: a road of the network drawn by the ride (off its decks: a tunnel, a gap) ends at its
   *  edge on the ground, as the network paints it. */
  Bare = 3 }

/** Kerb height above the ridden surface and the light kerb stone on top of it, the same as the
 *  network's kerbs (KERB_HEIGHT, KERB_TOP), so the two meet flush where a side street's kerb
 *  takes over from the ride's corner; the slightly darker band of paving behind the stone
 *  (gameplay1: ~0.3 m); the corner radius where a side street's kerb meets the ride's (m). */
export const RIDE_KERB = .14, KERB_STONE = .2, KERB_BAND = .3, KERB_CORNER = 2.5;
/** Town sidewalks by street class (m), as the network paints them (`SIDEWALK_WIDTH`). */
export const SIDEWALK_BY_KIND: Partial<Record<RoadKind, number>> = {
  [RoadKind.Primary]: 4, [RoadKind.Secondary]: 3.6, [RoadKind.Tertiary]: 3.2, [RoadKind.Minor]: 2.8,
};
/** Sidewalk beside a ridden stretch that follows no mapped street, in town (m). */
export const SIDEWALK_UNMAPPED = 3.2;
/** Carriageway widths calibrated to the reference scenes (gameplay1–4: town lanes 3–3.5 m): the
 *  class widths the map gives are kept, except minor streets, widened from 2.75 m lanes to 3 m.
 *  Applied alike to the painted network's streets (see `calibratedWorld`) and the ridden one, so
 *  a street keeps one width whether it is ridden or not. */
export const MINOR_WIDTH = 6;
/** The carriageway width a mapped street of `kind`, mapped `width` wide, is drawn at (m). */
export function streetWidth(kind: number, width: number): number {
  return kind === RoadKind.Minor ? Math.max(width, MINOR_WIDTH) : width;
}
/** A ridden cycleway (gameplay2): a red track CYCLE_TRACK wide right of the route's line, under
 *  the riding line (the rider keeps 1.4 m right of it, mid-track), and on its left the grey asphalt
 *  footpath CYCLE_BESIDE wide that runs beside a cycle track; each with white edge lines (m). */
export const CYCLE_TRACK = 3, CYCLE_BESIDE = 3;
/** Rideable minimum half widths (m): a street (a service lane becomes a lane and a half), a
 *  cycleway (its track and footpath), any paved or gravel path; and the widest ridden carriageway. */
export const STREET_HALF_MIN = 2.25, CYCLE_HALF_MIN = (CYCLE_TRACK + CYCLE_BESIDE) / 2, PATH_HALF_MIN = 2, RIDE_HALF_LIMIT = 6;
/** Lateral offset (left positive) of the ridden cycle track's left edge, where the footpath begins,
 *  on a cycleway ridden `half` wide (the route's line itself at the minimum width). */
export function cycleSplit(half: number): number { return half - CYCLE_BESIDE; }
/** Half width where the route follows no mapped street and none is near (m). */
export const RIDE_HALF_UNMAPPED = 4.5;
/** Carriageways at least this wide are four lanes (the network's `FOUR_LANES`). */
export const FOUR_LANE_WIDTH = 9.5;
/** Width change per metre of road where the way changes (m/m: a metre over 12.5 m, so both edge
 *  lines stay smooth offsets of the one curve), and the shortest run of one kind kept (m): shorter
 *  ones (a junction box, a snapping blip, a cycle track's first metres at a hairpin) take their
 *  neighbours' kind, so a surface never flashes on and off. */
export const WIDTH_TAPER = .08, KIND_MIN_RUN = 40;

/** The surface a mapped way is ridden on. */
export function surfaceOf(kind: number, unpaved: boolean): RideSurface {
  if (unpaved || kind === RoadKind.Track) return RideSurface.Gravel;
  if (kind === RoadKind.Cycleway) return RideSurface.Cycle;
  if (kind >= RoadKind.Path) return RideSurface.Paving;
  return RideSurface.Asphalt;
}

/** The painted network's minimum half widths (`worldField`: PATH_HALF_MIN, CYCLE_HALF_MIN,
 *  FOOTPATH_HALF): where the ride draws a road of the network, it draws it as wide (m). */
export const NETWORK_PATH_HALF = 1.1, NETWORK_CYCLE_HALF = 1.5, NETWORK_FOOTPATH_HALF = 1.5;
/** The surface the painted network gives a way (`worldField.roadMask`, `streamMask`). */
export function networkSurface(kind: number, unpaved: boolean): RideSurface {
  if (unpaved) return RideSurface.Gravel;
  if (kind === RoadKind.Cycleway) return RideSurface.CycleTrack;
  if (kind === RoadKind.Footway || kind === RoadKind.Path) return RideSurface.Footpath;
  if (kind >= RoadKind.Path) return RideSurface.Paving;
  return RideSurface.Asphalt;
}
/** The half width the painted network draws a way at (its mapped half width `half`, m). */
export function networkHalf(kind: number, half: number, unpaved: boolean): number {
  const surface = networkSurface(kind, unpaved);
  return surface === RideSurface.Asphalt ? half : Math.max(half, surface === RideSurface.CycleTrack ? NETWORK_CYCLE_HALF : surface === RideSurface.Footpath ? NETWORK_FOOTPATH_HALF : NETWORK_PATH_HALF);
}

/** Ridden half width of a way of `kind` whose mapped half width is `half` (NaN: not mapped). */
export function ridenHalf(kind: number, half: number, unpaved: boolean): number {
  if (kind < 0 || !Number.isFinite(half)) return RIDE_HALF_UNMAPPED;
  const surface = surfaceOf(kind, unpaved), min = surface === RideSurface.Asphalt ? STREET_HALF_MIN : surface === RideSurface.Cycle ? CYCLE_HALF_MIN : PATH_HALF_MIN;
  return Math.min(RIDE_HALF_LIMIT, Math.max(min, surface === RideSurface.Asphalt ? streetWidth(kind, half * 2) / 2 : half));
}

/**
 * Lane markings of a carriageway, by the painted network's rule (`laneMarkings`, `dashed`): no
 * lines on minor, service and narrower streets; two lanes with a dashed centre line; four lanes
 * (FOUR_LANE_WIDTH and up) with a double solid centre line and dashed dividers; solid edge lines
 * 0.3 m in on secondary roads and up. A stretch that follows no mapped street keeps two lanes
 * and edge lines.
 */
export function laneMarks(kind: number, width: number, unpaved: boolean): { lanes: 0 | 2 | 4; edges: boolean } {
  if (kind < 0) return { lanes: 2, edges: true };
  if (unpaved || surfaceOf(kind, unpaved) !== RideSurface.Asphalt || kind > RoadKind.Tertiary || width < 6) return { lanes: 0, edges: false };
  return { lanes: width >= FOUR_LANE_WIDTH ? 4 : 2, edges: kind <= RoadKind.Secondary };
}

/** Where a stretch runs: open country, town (sidewalks by class), or urban open space such as a
 *  park or a bridgehead among paths (streets kerbed, grass beyond; `rideContext.rideTownFlags`). */
export enum RidePlace { Country = 0, Town = 1, Urban = 2 }

/** Edge treatment and sidewalk width (0 = none) of a stretch of `kind` in a place (a boolean
 *  `town` is Town or Country). A kerb alone is walk KERB_STONE. */
export function edgeOf(kind: number, unpaved: boolean, place: RidePlace | boolean): { edge: RideEdge; walk: number } {
  const surface = kind < 0 ? RideSurface.Asphalt : surfaceOf(kind, unpaved), where = place === true ? RidePlace.Town : place === false ? RidePlace.Country : place;
  if (surface === RideSurface.Gravel) return { edge: RideEdge.Verge, walk: 0 };
  if (surface !== RideSurface.Asphalt) return { edge: RideEdge.Flush, walk: 0 };
  if (where === RidePlace.Country) return { edge: RideEdge.Verge, walk: 0 };
  if (where === RidePlace.Urban) return { edge: RideEdge.Kerb, walk: KERB_STONE };
  const walk = kind < 0 ? SIDEWALK_UNMAPPED : SIDEWALK_BY_KIND[kind as RoadKind] ?? 0;
  return walk > 0 ? { edge: RideEdge.Kerb, walk } : { edge: RideEdge.Flush, walk: 0 };
}

/** Per route sample (equally spaced): what the ride follows, raw from the control points; `road`
 *  the route world road it lies on (`w`, -1 where none: the ride draws its own road there). */
export interface RawStreets { kind: Int8Array; half: Float32Array; unpaved: Uint8Array; road: Int32Array;
  /** Where the street has a painted cycle lane on the rider's right: the lane's middle (m from the
   *  street's centre line, left positive), NaN where none (`rideCycleLanes`). */
  lane?: Float32Array }
/** Per route sample: the ridden cross-section. */
export interface RideSections {
  kind: Int8Array; unpaved: Uint8Array; surface: Uint8Array;
  /** Ridden surface half width (smoothed, tapered). */
  half: Float32Array;
  /** Lane count (0, 2, 4) and edge lines (0/1) of the carriageway. */
  lanes: Uint8Array; edgeLines: Uint8Array;
  /** Edge treatment (`RideEdge`) and sidewalk width (m, 0 none; KERB_STONE a kerb alone) of each
   *  side: index `sideIndex(i, side)` (left, then right), by the place's rule. */
  edge: Uint8Array; walk: Float32Array;
}
/** Index of sample i's side (+1 left, -1 right) in `RideSections.edge` and `walk`. */
export const sideIndex = (i: number, side: number) => i * 2 + (side > 0 ? 0 : 1);

/** Street data of control points sampled at `samples + 1` equally spaced route points, or null
 *  where the route carries none. `stations`: each control point's station on the route curve and
 *  `length` the curve's (`curveStations`: exact); without them, the position along the control
 *  polyline (which drifts from the curve's stations by metres over kilometres). */
export function sampleControlStreets(controls: readonly { x: number; z: number; h?: number; k?: number; u?: 1; c?: 1; w?: number }[], samples: number, closed: boolean, stations?: ArrayLike<number>, length?: number, roads?: readonly { width: number }[]): RawStreets | null {
  if (!controls.length || controls.every(c => c.h === undefined)) return null;
  const n = controls.length, st = new Float64Array(n + 1);
  if (stations && length !== undefined) { for (let i = 0; i < n; i++) st[i] = stations[i]; st[n] = length; }
  else {
    for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(controls[i].x - controls[i - 1].x, controls[i].z - controls[i - 1].z);
    st[n] = st[n - 1] + (closed ? Math.hypot(controls[0].x - controls[n - 1].x, controls[0].z - controls[n - 1].z) : 0);
  }
  const total = closed ? st[n] : st[n - 1], out: RawStreets = { kind: new Int8Array(samples + 1), half: new Float32Array(samples + 1), unpaved: new Uint8Array(samples + 1), road: new Int32Array(samples + 1) };
  for (let k = 0, i = 0; k <= samples; k++) {
    const s = k / samples * total;
    while (i < n - 1 && st[i + 1] < s) i++;
    // The nearer control point's street (kinds do not interpolate).
    const j = i + 1 < n && s - st[i] > st[i + 1] - s ? i + 1 : closed && i + 1 === n && s - st[i] > st[n] - s ? 0 : i, c = controls[j];
    const known = c.h !== undefined && Number.isFinite(c.h);
    // Version 2 data had no class: a cycleway flag, else a street.
    out.kind[k] = !known ? -1 : c.k ?? (c.c ? RoadKind.Cycleway : RoadKind.Tertiary);
    // The displayed network is authoritative after width calibration, including
    // cached routes whose control points still carry the old fitted width.
    out.half[k] = c.w !== undefined && roads?.[c.w] ? roads[c.w].width / 2 : known ? c.h! : NaN;
    out.unpaved[k] = c.u ? 1 : 0;
    out.road[k] = c.w !== undefined && Number.isInteger(c.w) && c.w >= 0 ? c.w : -1;
  }
  return out;
}

/** Where the ride's road is unknown (and on the ride's own ribbon): the riding line (m right of
 *  the route line, clear of the centre dashes) and how far either side a rider may steer (m). */
export const RIDING_LINE = -1.4, LATERAL_LIMIT = 2.5;
/** On a street a rider keeps this far in from the right edge (m, at most this share of the half
 *  width); off the carriageway, and on a road this narrow, no nearer than LATERAL_EDGE to its edges. */
const KEEP_IN = 1.2, KEEP_SHARE = .45, LATERAL_EDGE = .35;

/**
 * The riding line and steering limit at every sample (lateral, left positive): on a street of the
 * road network its painted cycle lane on the right (`raw.lane`), else the right lane (KEEP_IN from
 * the edge), on a cycle track, path or footway its middle, within that road's width; where the
 * ride draws its own road, the standard line.
 * Smoothed along the route (a change of road is a gradual move across), and never wider than the
 * road the rider is on: the move off a wide street is made before a narrow one begins. (Smoothed
 * alone, the line of a primary road carried on for 20 m into the next street, over its kerb.)
 */
export function ridingLines(raw: RawStreets, closed: boolean): { line: Float32Array; limit: Float32Array } {
  const n = raw.kind.length, line = new Float32Array(n), limit = new Float32Array(n), reach = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = raw.kind[i], h = raw.half[i];
    if (raw.road[i] < 0 || k < 0 || !Number.isFinite(h)) { line[i] = RIDING_LINE; limit[i] = reach[i] = LATERAL_LIMIT; continue; }
    limit[i] = Math.max(LATERAL_EDGE, h - LATERAL_EDGE);
    const lane = raw.lane?.[i];
    line[i] = k > RoadKind.Service ? 0 : lane !== undefined && Number.isFinite(lane) ? Math.max(-limit[i], Math.min(limit[i], lane)) : -Math.max(0, h - Math.min(KEEP_IN, h * KEEP_SHARE));
    // How far out the line may lie on this road: a street's right lane, a path's width.
    reach[i] = Math.max(Math.abs(line[i]), limit[i] * (k <= RoadKind.Service ? 0 : 1));
  }
  const R = 3, at = (a: Float32Array, i: number) => closed ? a[((i % n) + n) % n] : a[Math.max(0, Math.min(n - 1, i))];
  const smooth = (a: Float32Array) => Float32Array.from(a, (_, i) => { let sum = 0; for (let d = -R; d <= R; d++) sum += at(a, i + d); return sum / (2 * R + 1); });
  // The narrowest reach within the smoothing window: every sample averaged into sample i is held
  // to it, so the average stays within sample i's own road.
  const narrowest = (a: Float32Array) => Float32Array.from(a, (_, i) => { let m = Infinity; for (let d = -R; d <= R; d++) m = Math.min(m, at(a, i + d)); return m; });
  const within = narrowest(reach), roomy = narrowest(limit);
  const line2 = smooth(line.map((v, i) => Math.max(-within[i], Math.min(within[i], v)))), limit2 = smooth(roomy);
  // The line never leaves the road the rider is on.
  for (let i = 0; i < n; i++) { limit2[i] = Math.max(limit2[i], Math.abs(line2[i])); }
  return { line: line2, limit: limit2 };
}

/**
 * The middle of the painted cycle lane on the rider's right at every route sample (m from the
 * street's centre line, left positive; NaN where the street has none), as the network paints it:
 * between the traffic lanes and any parking. The side is the street's right or left as the ride
 * runs along or against its drawing. `points` are the route's samples, `road` their streets.
 */
export function rideCycleLanes(points: ArrayLike<{ x: number; z: number }>, road: Int32Array, world: RouteWorld, closed: boolean): Float32Array {
  const n = road.length, out = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const w = road[i] >= 0 ? world.roads[road[i]] : undefined;
    if (!w || w.kind > RoadKind.Service || !w.sec) continue;
    const mapped = w.sec.find(v => v >= 0), sec = mapped === undefined ? undefined : world.sections?.[mapped];
    if (!sec?.cycle) continue;
    const p = points[i], a = points[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = points[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    let best = Infinity, along = 0;
    for (let j = 2; j < w.pts.length; j += 2) {
      const ax = w.pts[j - 2], az = w.pts[j - 1], dx = w.pts[j] - ax, dz = w.pts[j + 1] - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.z - az) * dz) / l2)), d = Math.hypot(p.x - ax - dx * t, p.z - az - dz * t);
      if (d < best) { best = d; along = dx * (b.x - a.x) + dz * (b.z - a.z); }
    }
    // Along the street's drawing its right side (index 1) is the rider's right; against it, its left.
    const side = along >= 0 ? 1 : 0, lane = sec.cycle[side];
    if (lane > 0) out[i] = -(w.width / 2 - (sec.park?.[side] ?? 0) - lane / 2);
  }
  return out;
}

/** Runs shorter than `minRun` samples take the kind of their longer neighbour (repeated until
 *  stable), so a short blip never switches the surface. `key` gives each sample's kind. */
function absorbShortRuns(key: Int32Array, minRun: number, closed: boolean) {
  const n = key.length;
  for (let pass = 0; pass < 8; pass++) {
    const runs: { a: number; b: number }[] = [];
    for (let a = 0; a < n;) { let b = a; while (b + 1 < n && key[b + 1] === key[a]) b++; runs.push({ a, b }); a = b + 1; }
    if (runs.length < 2) return;
    // A loop's first and last runs are one run across the seam.
    const len = (r: number) => runs[r].b - runs[r].a + 1 + (closed && runs.length > 1 && (r === 0 || r === runs.length - 1) && key[0] === key[n - 1] ? runs[r === 0 ? runs.length - 1 : 0].b - runs[r === 0 ? runs.length - 1 : 0].a + 1 : 0);
    let changed = false;
    for (let r = 0; r < runs.length; r++) {
      if (len(r) >= minRun) continue;
      const prev = r > 0 ? r - 1 : closed ? runs.length - 1 : -1, next = r + 1 < runs.length ? r + 1 : closed ? 0 : -1;
      const pick = prev < 0 ? next : next < 0 ? prev : len(prev) >= len(next) ? prev : next;
      if (pick < 0 || pick === r) continue;
      const v = key[runs[pick].a];
      if (v === key[runs[r].a]) continue;
      key.fill(v, runs[r].a, runs[r].b + 1); changed = true;
    }
    if (!changed) return;
  }
}

/**
 * The ridden cross-section at every route sample (`spacing` metres apart), from the raw street
 * data and the place of each sample (`RidePlace`; null: all country). Unmapped samples take the nearest
 * mapped street; short runs of one kind are absorbed; the half width is median-filtered, then
 * tapered at WIDTH_TAPER with the wider way winning.
 */
export function rideSections(raw: RawStreets, spacing: number, closed: boolean, town: Uint8Array | null): RideSections {
  const n = raw.kind.length, kind = Int8Array.from(raw.kind), half = Float32Array.from(raw.half), unpaved = Uint8Array.from(raw.unpaved);
  // Gaps (a GPS stretch between mapped streets) take the nearest mapped street, forward then back.
  if (kind.some(k => k >= 0)) for (let pass = 0; pass < 2; pass++) for (let p = 0; p < n; p++) {
    const q = pass ? n - 1 - p : p, prev = pass ? q + 1 : q - 1;
    if (kind[q] < 0 && prev >= 0 && prev < n && kind[prev] >= 0) { kind[q] = kind[prev]; half[q] = half[prev]; unpaved[q] = unpaved[prev]; }
  }
  // On a road of the network (`raw.road`) the ride draws it as the network does (its decks join
  // the network's roads end to end), and between two such roads (a tunnel, a stretch left out) as
  // the nearer of them; elsewhere the way followed, at a rideable width.
  const styled = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (raw.road[i] >= 0 && raw.kind[i] >= 0 && Number.isFinite(raw.half[i])) styled[i] = i;
  if (raw.road.some(r => r >= 0)) for (let a = 0; a < n;) {
    if (styled[a] >= 0) { a++; continue; }
    let b = a; while (b + 1 < n && styled[b + 1] < 0) b++;
    const before = a > 0 ? styled[a - 1] : -1, after = b + 1 < n ? styled[b + 1] : -1;
    if (before >= 0 && after >= 0) for (let i = a; i <= b; i++) {
      const j = i - a < b - i ? before : after;
      styled[i] = j; kind[i] = raw.kind[j]; half[i] = raw.half[j]; unpaved[i] = raw.unpaved[j];
    }
    a = b + 1;
  }
  // One key per kind of way: class and surface (a street's width changes do not split it).
  const key = Int32Array.from(kind, (k, i) => (k + 1) * 2 + unpaved[i]), minRun = Math.max(1, Math.round(KIND_MIN_RUN / spacing));
  absorbShortRuns(key, minRun, closed);
  for (let i = 0; i < n; i++) {
    const k = (key[i] >> 1) - 1, u = key[i] & 1;
    // (A road of the network keeps its own kind, however short: the network draws it so.)
    if (k === kind[i] && u === unpaved[i] || styled[i] >= 0) continue;
    // The absorbed sample takes the width of the nearest sample of its new kind.
    let j = -1;
    for (let d = 1; d < n && j < 0; d++) for (const c of [i - d, i + d]) { const w = closed ? ((c % n) + n) % n : c; if (w >= 0 && w < n && raw.kind[w] === k && (raw.unpaved[w] & 1) === u) { j = w; break; } }
    kind[i] = k; unpaved[i] = u; half[i] = j >= 0 ? raw.half[j] : half[i];
  }
  const network = (i: number) => styled[i] >= 0 && kind[i] >= 0 && Number.isFinite(half[i]);
  const target = Float32Array.from(kind, (k, i) => network(i) ? networkHalf(k, half[i], unpaved[i] === 1) : ridenHalf(k, half[i], unpaved[i] === 1));
  // Median of MEDIAN samples: a single odd sample never counts.
  const MEDIAN = 5, at = (a: Float32Array, i: number) => closed ? a[((i % n) + n) % n] : a[Math.max(0, Math.min(n - 1, i))], window: number[] = [];
  const out = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    window.length = 0;
    if (network(p)) { out[p] = target[p]; continue; }
    for (let k = -(MEDIAN >> 1); k <= MEDIAN >> 1; k++) window.push(at(target, p + k));
    window.sort((a, b) => a - b); out[p] = window[MEDIAN >> 1];
  }
  // Taper, the wider way winning: the covered street is not painted under the ribbon, so the
  // ribbon must keep its full width to the end of its run; the narrower way flares into it.
  const own = Float32Array.from(out), step = WIDTH_TAPER * spacing;
  for (let pass = 0; pass < 3; pass++) for (const dir of [1, -1]) for (let k = 0; k < n; k++) {
    const p = dir === 1 ? k : n - 1 - k, q = p - dir;
    if ((q < 0 || q >= n) && !closed) continue;
    out[p] = Math.max(out[p], out[((q % n) + n) % n] - step);
  }
  // Round the ramps' ends (a straight ramp meets the flat width at a corner the edge line shows):
  // widen by one sample first, so the rounding happens beyond a run's end, then a binomial filter.
  // A way never drops below its own width, though.
  const wide = Float32Array.from(out, (_, p) => Math.max(at(out, p - 1), out[p], at(out, p + 1)));
  for (let p = 0; p < n; p++) out[p] = Math.max(own[p], (at(wide, p - 2) + 4 * at(wide, p - 1) + 6 * wide[p] + 4 * at(wide, p + 1) + at(wide, p + 2)) / 16);
  // A road of the network is drawn at its own width to its ends (the network's road it joins is
  // drawn at its own too: no taper between them).
  for (let p = 0; p < n; p++) if (network(p)) out[p] = target[p];
  const surface = new Uint8Array(n), lanes = new Uint8Array(n), edgeLines = new Uint8Array(n), edge = new Uint8Array(n * 2), walk = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const k = kind[i], u = unpaved[i] === 1;
    surface[i] = k < 0 ? RideSurface.Asphalt : network(i) ? networkSurface(k, u) : surfaceOf(k, u);
    // Markings follow the mapped carriageway width (the class rule), not the widened ribbon.
    const marks = laneMarks(k, Number.isFinite(half[i]) ? streetWidth(k, half[i] * 2) : out[i] * 2, u);
    const e = edgeOf(k, u, (town?.[i] ?? RidePlace.Country) as RidePlace);
    // Kerbed streets with lanes carry edge lines inside the kerb (gameplay1, gameplay3).
    lanes[i] = marks.lanes; edgeLines[i] = marks.edges || (marks.lanes > 0 && e.edge === RideEdge.Kerb) ? 1 : 0;
    edge[i * 2] = edge[i * 2 + 1] = network(i) ? RideEdge.Bare : e.edge; walk[i * 2] = walk[i * 2 + 1] = network(i) ? 0 : e.walk;
  }
  return { kind, unpaved, surface, half: out, lanes, edgeLines, edge, walk };
}

/** Town runs shorter than this are not town (a farm among fields, a gap between blocks) (m). */
export const TOWN_MIN_RUN = 40;
/** A town flag per sample with runs shorter than TOWN_MIN_RUN absorbed by their neighbours. */
export function steadyTown(town: Uint8Array, spacing: number, closed: boolean): Uint8Array {
  const key = Int32Array.from(town);
  absorbShortRuns(key, Math.max(1, Math.round(TOWN_MIN_RUN / spacing)), closed);
  return Uint8Array.from(key);
}

/**
 * The references' cycle-lane pictogram as flat triangles (x, y pairs, 6 numbers each) in lane
 * metres: x across the lane to the rider's right, y along it (forward). A side-view bicycle whose
 * wheels sit side by side across the lane, as painted (upright to a rider approaching it): two
 * 14-sided rings, the frame, saddle and handlebar as 6.5 cm strokes, stretched 1.3× along the
 * lane for the rider's low view. 1.54 m across, 74 triangles.
 */
export const BIKE_SYMBOL: Float32Array = (() => {
  const out: number[] = [], w = .065, stretch = 1.3, P = (x: number, y: number) => [x, y * stretch];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
  const stroke = (ax: number, ay: number, bx: number, by: number) => {
    const l = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / l * w / 2, uy = (by - ay) / l * w / 2;
    quad(P(ax - ux - uy, ay - uy + ux), P(bx + ux - uy, by + uy + ux), P(bx + ux + uy, by + uy - ux), P(ax - ux + uy, ay - uy - ux));
  };
  const ring = (cx: number, cy: number, r: number) => {
    for (let k = 0; k < 14; k++) {
      const a0 = k / 14 * Math.PI * 2, a1 = (k + 1) / 14 * Math.PI * 2, at = (a: number, rr: number) => P(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      quad(at(a0, r - w), at(a1, r - w), at(a1, r), at(a0, r));
    }
  };
  ring(-.47, .32, .3); ring(.47, .32, .3);
  const R = [-.47, .32], B = [-.04, .32], S = [-.2, .76], H = [.34, .76], F = [.47, .32];
  for (const [a, b] of [[R, B], [B, S], [S, R], [S, H], [H, B], [H, F]]) stroke(a[0], a[1], b[0], b[1]);
  stroke(-.31, .84, -.09, .84);                     // saddle
  stroke(.34, .76, .3, .9); stroke(.24, .9, .42, .9); // stem and handlebar
  return Float32Array.from(out);
})();
