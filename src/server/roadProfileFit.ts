// Rideable road elevation from a terrain model.
//
// Elevation models describe the ground, not the road: bridge decks read as the
// river below, and surface-model noise shows up as bumps. The profile is
// smoothed along the road, bridges and tunnels span straight between their
// ends (raised where a river needs clearance), and grades are bounded.

export interface ProfilePoint { x: number; z: number; bridge: boolean; tunnel: boolean }
export interface ProfileOptions {
  closed: boolean;
  /** Ground height relative to the route datum. */
  ground: (x: number, z: number) => number;
  /** The water's surface under a point on a bridge, where there is water (the deck clears it). */
  water?: (x: number, z: number) => number | undefined;
  sigma?: number;
  maxGrade?: number;
  /** Recorded (e.g. barometric) elevation per point, any datum. When given, it shapes the
   *  road locally and the ground model only anchors it over long distances. */
  recorded?: readonly number[];
}

function gaussian(values: readonly number[], sigmaSamples: number, closed: boolean, include?: (i: number) => boolean): number[] {
  const n = values.length, radius = Math.max(1, Math.ceil(sigmaSamples * 3));
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, k) => Math.exp(-((k - radius) ** 2) / (2 * sigmaSamples * sigmaSamples)));
  return values.map((v, i) => {
    let sum = 0, weight = 0;
    for (let k = -radius; k <= radius; k++) {
      let j = i + k;
      if (closed) j = ((j % n) + n) % n; else if (j < 0 || j >= n) continue;
      if (include && !include(j)) continue;
      sum += values[j] * kernel[k + radius]; weight += kernel[k + radius];
    }
    return weight > 0 ? sum / weight : v;
  });
}

/** Recorded elevation is usable when it varies like a road and is not GPS-altitude noise. */
export function recordedElevationQuality(values: readonly number[], spacing: number, ground?: readonly number[], closed = false): { usable: boolean; noise: number } {
  if (values.length < 8) return { usable: false, noise: Infinity };
  const smooth = gaussian(values, Math.max(1, 12 / spacing), false);
  let sq = 0; for (let i = 0; i < values.length; i++) sq += (values[i] - smooth[i]) ** 2;
  const noise = Math.sqrt(sq / values.length), range = Math.max(...values) - Math.min(...values);
  let usable = noise < 1.2 && range > .5;
  if (usable && ground?.length === values.length) {
    // A smooth recording can still be wrong (GPS altitude drift, or an already fitted saved
    // route). Do not carve tens of metres into a hillside to preserve that error. Check the
    // locally anchored shape, ignoring bridge/tunnel ground, before choosing it over the DEM.
    const shape = gaussian(values, 24 / spacing, closed), valid = (i: number) => Number.isFinite(ground[i]);
    const offset = gaussian(ground.map((g, i) => valid(i) ? g - shape[i] : 0), 600 / spacing, closed, valid);
    const errors = shape.flatMap((h, i) => valid(i) ? [Math.abs(h + offset[i] - ground[i])] : []).sort((a, b) => a - b);
    usable = !errors.length || errors[Math.floor((errors.length - 1) * .9)] <= 8;
  }
  return { usable, noise };
}

export function fitRoadProfile(points: readonly ProfilePoint[], options: ProfileOptions): number[] {
  const n = points.length, closed = options.closed;
  const at = (i: number) => closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i));
  const spacing = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.z - points[i].z), 0) / Math.max(1, n - 1) || 1;
  const raw = points.map(p => options.ground(p.x, p.z));
  if (options.recorded && options.recorded.length === n) {
    const structure = (i: number) => points[i].bridge || points[i].tunnel;
    const shape = gaussian(options.recorded, 24 / spacing, closed);
    const offset = gaussian(raw.map((g, i) => g - shape[i]), 600 / spacing, closed, i => !structure(i));
    const heights = shape.map((h, i) => h + offset[i]);
    clampGrades(points, heights, closed, options.maxGrade ?? ROAD_MAX_GRADE);
    return heights;
  }
  // Gaussian smoothing along the road.
  const sigma = (options.sigma ?? 16) / spacing, radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, k) => Math.exp(-((k - radius) ** 2) / (2 * sigma * sigma)));
  const heights = raw.map((_, i) => {
    let sum = 0, weight = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + k;
      if (!closed && (j < 0 || j >= n)) continue;
      // Structure decks do not follow the ground under them.
      if (points[at(j)].bridge || points[at(j)].tunnel) continue;
      sum += raw[at(j)] * kernel[k + radius]; weight += kernel[k + radius];
    }
    return weight > 0 ? sum / weight : raw[i];
  });
  // Straight spans across structures. A loop is scanned from a point off them: one starting on a
  // long bridge split it there, each half anchored on the other's unfitted river bed.
  const structure = (i: number) => points[at(i)].bridge || points[at(i)].tunnel;
  const o = closed ? Math.max(0, points.findIndex(p => !(p.bridge || p.tunnel))) : 0;
  for (let i = o; i < o + n; i++) {
    const p = points[at(i)];
    if (!(p.bridge || p.tunnel) || (i > o && structure(i - 1))) continue;
    let end = i;
    while (end + 1 < o + n && structure(end + 1)) end++;
    const a = at(i - 1), b = at(end + 1);
    if (!closed && (i === 0 || end === n - 1)) { for (let k = i; k <= end; k++) heights[k] = heights[i === 0 ? b : a]; i = end; continue; }
    const ha = heights[a], hb = heights[b], count = end - i + 2;
    const base = (k: number) => ha + (hb - ha) * (k - i + 1) / count;
    for (let k = i; k <= end; k++) heights[at(k)] = base(k);
    const water = p.bridge ? options.water : undefined, level: (number | undefined)[] = [];
    // The water under the bridge and the crossing: how far its longest stretch reaches across it from
    // the stretch's first wet point (a U-turn on the bridge crosses the river once; summing both ways
    // made it a large one). A dry gap past 12 m starts another stretch, as the bridge's own water runs
    // (bridgeProfile): two streams under a viaduct are two crossings, not one river 780 m wide.
    let first = -1, crossing = 0;
    for (let k = i, along = 0, last = 0; water && k <= end; k++) {
      if (k > i) along += Math.hypot(points[at(k)].x - points[at(k - 1)].x, points[at(k)].z - points[at(k - 1)].z);
      if ((level[k - i] = water(points[at(k)].x, points[at(k)].z)) === undefined) continue;
      if (first < 0 || along - last > 12) first = k;
      last = along;
      crossing = Math.max(crossing, Math.hypot(points[at(k)].x - points[at(first)].x, points[at(k)].z - points[at(first)].z));
    }
    if (first >= 0) {
      // The deck clears the water by 3 m, a large river (a crossing past 200 m) by 7 m, blended over
      // 150-250 m: each pass of an out-and-back counts its own points, and a step at 200 m left the
      // passes' decks 4 m apart. (The water's bounding box had made a 60 m crossing a large river.)
      const clear = 3 + 4 * Math.min(1, Math.max(0, (crossing - 150) / 100));
      // s: stations from the span's first end (s[0]) to its last (s[count]).
      const s = [0];
      for (let k = i; k <= end + 1; k++) s.push(s[k - i] + Math.hypot(points[at(k)].x - points[at(k - 1)].x, points[at(k)].z - points[at(k - 1)].z));
      // The deck rises from its ends no steeper than a bridge's approach, never below their straight
      // line (an arch confined to the span was a 20 % wall); a span too short for the clearance clears
      // what it can (real approaches climb off the mapped bridge, where the road is not raised).
      // `reach`: the clearance over wet point j seen from k down a ramp; the highest is the best
      // behind or the best ahead (a sweep each way: every pair took 0.5 s on a long bridge).
      const reach = (k: number, j: number) => j < 0 ? -Infinity : level[j - i]! + clear - BRIDGE_RAMP * Math.abs(s[k - i + 1] - s[j - i + 1]), ahead: number[] = [];
      for (let k = end, j = -1; k >= i; k--) { if (level[k - i] !== undefined && reach(k, k) >= reach(k, j)) j = k; ahead[k - i] = j; }
      for (let k = i, j = -1; k <= end; k++) {
        if (level[k - i] !== undefined && reach(k, k) >= reach(k, j)) j = k;
        heights[at(k)] = Math.max(heights[at(k)], Math.min(Math.max(reach(k, j), reach(k, ahead[k - i])), ha + BRIDGE_RAMP * s[k - i + 1], hb + BRIDGE_RAMP * (s[count] - s[k - i + 1])));
      }
    }
    i = end;
  }
  clampGrades(points, heights, closed, options.maxGrade ?? ROAD_MAX_GRADE);
  return heights;
}

/** The steepest a road's profile may be, sample to sample (a fitted ground model's embankments and
 *  bridge abutments otherwise read as walls). */
export const ROAD_MAX_GRADE = .2;

/** The steepest a bridge deck rises from its ends to clear the water: 6 %, as steep as a bridge's
 *  approach is built (streets at town speeds, ramps for bikes and wheelchairs). */
const BRIDGE_RAMP = .06;

/** Bound a finished profile's grades: the last step after anything that moves heights (shared
 *  heights of repeated passes can open a step the fit had bounded). Returns how many heights moved. */
export function boundGrades(points: readonly { x: number; z: number }[], heights: number[], closed: boolean, limit = ROAD_MAX_GRADE): number {
  const before = heights.slice();
  clampGrades(points, heights, closed, limit);
  return heights.reduce((moved, h, i) => moved + (Math.abs(h - before[i]) > 1e-9 ? 1 : 0), 0);
}

/** Bound sample-to-sample grades in both directions. */
function clampGrades(points: readonly { x: number; z: number }[], heights: number[], closed: boolean, limit: number) {
  const n = points.length, at = (i: number) => closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i));
  for (let pass = 0; pass < 3; pass++) for (const direction of [1, -1]) for (let j = 0; j < n; j++) {
    const i = direction === 1 ? j : n - 1 - j, k = i - direction;
    if (!closed && (k < 0 || k >= n)) continue;
    const a = points[at(k)], b = points[i], max = limit * Math.hypot(b.x - a.x, b.z - a.z);
    heights[i] = Math.max(heights[at(k)] - max, Math.min(heights[at(k)] + max, heights[i]));
  }
}

/** Recorded elevation carried from the original GPS line onto the rebuilt road
 *  (monotonic nearest projection, so repeated passes keep their own order). */
export function transferRecorded(source: readonly { x: number; y: number; z: number }[], target: readonly { x: number; z: number }[]): number[] {
  const out: number[] = [];
  let cursor = 0;
  for (const p of target) {
    let best = Infinity, bestY = source[cursor]?.y ?? 0, bestIndex = cursor;
    for (let i = Math.max(0, cursor - 2); i < Math.min(source.length - 1, cursor + 60); i++) {
      const a = source[i], b = source[i + 1], dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz;
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0;
      const d = Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z);
      if (d < best - 1e-6) { best = d; bestY = a.y + (b.y - a.y) * t; bestIndex = i; }
    }
    cursor = bestIndex; out.push(bestY);
  }
  return out;
}

/** Station intervals for flagged points, using the polyline arc length scaled to the route length. */
export function structureSpans(points: readonly ProfilePoint[], closed: boolean, routeLength: number, flag: "bridge" | "tunnel", curveStations?: ArrayLike<number>): { start: number; end: number }[] {
  // Each point's station on the route curve where given (exact), else along the polyline scaled
  // to the route's length (drifts by metres over kilometres).
  const stations = [0];
  for (let i = 1; i < points.length; i++) stations.push(curveStations ? curveStations[i] : stations[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  const total = curveStations ? routeLength : stations.at(-1)! + (closed ? Math.hypot(points[0].x - points.at(-1)!.x, points[0].z - points.at(-1)!.z) : 0);
  const scale = total > 0 ? routeLength / total : 1, spans: { start: number; end: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    if (!points[i][flag]) continue;
    const start = i > 0 ? stations[i - 1] : 0;
    let end = i;
    while (end + 1 < points.length && points[end + 1][flag]) end++;
    const last = spans.at(-1), s0 = start * scale, s1 = stations[end] * scale;
    if (last && s0 - last.end < 6) last.end = s1; else if (s1 - s0 >= 3) spans.push({ start: s0, end: s1 });
    i = end;
  }
  return spans.map(s => ({ start: Math.round(s.start * 10) / 10, end: Math.round(s.end * 10) / 10 }));
}
