// A ride that covers the same street twice must see one road surface.
//
// Recorded elevation drifts between passes (barometers drift by metres over a
// ride), so coincident stretches, self-crossings and junctions where the ride
// meets itself would otherwise carry two heights: the terrain follows whichever
// pass is nearest and cuts through the other. Wherever two passes' asphalt
// overlaps, both pull toward one shared height; the correction spreads smoothly
// along each pass so grades stay natural. Grade-separated crossings (bridges,
// tunnels, or passes several metres apart vertically) keep their own heights.

export interface RoutePoint { x: number; z: number }
export interface UnifyOptions {
  /** Horizontal distance (m) within which two passes' surfaces overlap and must be level. */
  reach?: number;
  /** Length (m) over which a correction fades out along a pass. */
  sigma?: number;
  iterations?: number;
  /** Height difference (m) above which two passes are a flyover, not a junction. */
  separation?: number;
  /** Extra corridor compatibility, used by presentation grading of parallel urban ways. */
  compatible?: (point:number,segment:number,distance:number)=>boolean;
}

/** Full pull while the surfaces overlap properly; it fades out over the last metres to `reach`. */
const FADE = 3;
const smoothstep = (t: number) => { const v = Math.max(0, Math.min(1, t)); return v * v * (3 - 2 * v); };

export function unifyRepeatedPasses(points: readonly (RoutePoint & { bridge?: boolean; tunnel?: boolean })[], heights: number[], closed: boolean, options: UnifyOptions = {}): number[] {
  const n = points.length;
  if (n < 8) return heights;
  const reach = options.reach ?? 10, iterations = options.iterations ?? 6, separation = options.separation ?? 4.5;
  const stations = new Float64Array(n);
  for (let i = 1; i < n; i++) stations[i] = stations[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  const total = stations[n - 1] + (closed ? Math.hypot(points[0].x - points[n - 1].x, points[0].z - points[n - 1].z) : 0);
  const spacing = total / Math.max(1, closed ? n : n - 1);
  const sigma = (options.sigma ?? 45) / spacing, sharedSigma = Math.max(.5, 8 / spacing);
  // Points closer than this along the road are the same pass (a bend, not a junction).
  const window = Math.max(3 * reach, 6 * spacing);
  const gap = (a: number, b: number) => { const d = Math.abs(stations[a] - stations[b]); return closed ? Math.min(d, total - d) : d; };
  const structure = (i: number) => !!(points[i].bridge || points[i].tunnel);
  // Segment grid for partner lookup.
  const cell = Math.max(8, reach), grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  const segments = closed ? n : n - 1;
  for (let i = 0; i < segments; i++) {
    const a = points[i], b = points[(i + 1) % n];
    for (let cx = Math.floor(Math.min(a.x, b.x) / cell); cx <= Math.floor(Math.max(a.x, b.x) / cell); cx++)
      for (let cz = Math.floor(Math.min(a.z, b.z) / cell); cz <= Math.floor(Math.max(a.z, b.z) / cell); cz++) {
        const k = key(cx, cz); let list = grid.get(k); if (!list) grid.set(k, list = []); list.push(i);
      }
  }
  // Partners per point: (segment, t, weight) on each other pass whose surface overlaps.
  // A pass's entry is looked up by its place along the route (buckets of 4 × reach), not by reading
  // every other pass's: on many laps that read was laps² a point (a 60-lap park loop, 5 s to load).
  // The same entry is found (the first made of those within 2 × reach), so the same partners.
  // Places only where every station searched round the seam is a finite number (else the plain search).
  const bucket = Math.max(1, 4 * reach), placed = Number.isFinite(2 * total + 8 * reach) && total / bucket < 1e6;
  // Each point's entries by place (emptied after it): one slot per bucket of the route.
  const byPlace: (number[] | undefined)[] = new Array(placed ? Math.ceil(total / bucket) + 2 : 0).fill(undefined), filled: number[] = [];
  const placeOf = (s: number) => Math.floor(stations[s] / bucket);
  const partners: { segment: number; t: number; w: number }[][] = points.map((p, i) => {
    const found: { segment: number; t: number; w: number; d:number }[] = [];
    if (structure(i)) return found;
    for (const b of filled) byPlace[b] = undefined;
    filled.length = 0;
    const nearPass = (s: number) => {
      if (!placed) return found.findIndex(f => gap(f.segment, s) < 2 * reach);
      let first = -1;
      const look = (at: number) => {
        for (let b = Math.floor((at - 2 * reach) / bucket) - 1, last = Math.floor((at + 2 * reach) / bucket) + 1; b <= last; b++)
          { const list = b >= 0 ? byPlace[b] : undefined; if (list) for (const k of list) if ((first < 0 || k < first) && gap(found[k].segment, s) < 2 * reach) first = k; }
      };
      // Round a loop's seam: only within 2 × reach of it (and a bucket's margin) is the gap the other way.
      look(stations[s]);
      if (closed && stations[s] < 2 * reach + bucket) look(stations[s] + total);
      if (closed && stations[s] > total - 2 * reach - bucket) look(stations[s] - total);
      return first;
    };
    const place = (k: number) => { const to = placeOf(found[k].segment); let list = byPlace[to]; if (!list) { byPlace[to] = list = []; filled.push(to); } list.push(k); };
    const unplace = (k: number) => { const list = byPlace[placeOf(found[k].segment)]!; list.splice(list.indexOf(k), 1); };
    const cx = Math.floor(p.x / cell), cz = Math.floor(p.z / cell);
    for (let a = cx - 1; a <= cx + 1; a++) for (let b = cz - 1; b <= cz + 1; b++) for (const s of grid.get(key(a, b)) ?? []) {
      const e = (s + 1) % n;
      if ((gap(s, i) < window && gap(e, i) < window) || structure(s) || structure(e)) continue;
      const A = points[s], B = points[e], dx = B.x - A.x, dz = B.z - A.z, len2 = dx * dx + dz * dz;
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((p.x - A.x) * dx + (p.z - A.z) * dz) / len2)) : 0;
      const d = Math.hypot(A.x + dx * t - p.x, A.z + dz * t - p.z);
      if (d > reach) continue;
      if(options.compatible&&!options.compatible(i,s,d))continue;
      // Several metres apart vertically: a flyover, not a junction.
      if (Math.abs(heights[s] + (heights[e] - heights[s]) * t - heights[i]) > separation) continue;
      const w = 1 - smoothstep((d - (reach - FADE)) / FADE);
      if (w < .02) continue;
      // One partner per other pass: keep the closest segment among neighbours along that pass.
      const near = nearPass(s);
      if (near >= 0) { if (d < found[near].d) { if (placed) unplace(near); Object.assign(found[near], { segment: s, t, w, d }); if (placed) place(near); } }
      else { found.push({ segment: s, t, w, d }); if (placed) place(found.length - 1); }
    }
    return found;
  });
  if (partners.every(list => !list.length)) return heights;
  const out = heights.slice();
  const index = (i: number) => closed ? ((i % n) + n) % n : i;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const residual = new Float64Array(n), shared: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!partners[i].length) continue;
      let sum = out[i], weight = 1;
      for (const { segment, t, w } of partners[i]) { sum += (out[segment] + (out[(segment + 1) % n] - out[segment]) * t) * w; weight += w; }
      residual[i] = sum / weight - out[i]; shared.push(i);
    }
    // Along each pass: a lightly smoothed correction on shared points, fading away from them
    // slowly enough that it adds at most ~1.5% of grade.
    const next = out.slice(), isShared = new Uint8Array(n);
    for (const i of shared) isShared[i] = 1;
    const smooth = (i: number) => {
      let num = 0, den = 0;
      for (let k = -Math.ceil(sharedSigma * 2); k <= Math.ceil(sharedSigma * 2); k++) { const j = index(i + k); if (j < 0 || j >= n || !isShared[j]) continue; const w = Math.exp(-(k * k) / (2 * sharedSigma * sharedSigma)); num += residual[j] * w; den += w; }
      return den > 0 ? num / den : 0;
    };
    const correction = new Float64Array(n);
    for (const i of shared) correction[i] = smooth(i);
    // Distance (in samples) to the nearest shared point before/after each point; loops wrap.
    const beforeD = new Int32Array(n).fill(-1), afterD = new Int32Array(n).fill(-1);
    for (let pass = 0, last = 0, seen = false; pass < (closed ? 2 : 1); pass++) for (let i = 0; i < n; i++) { const at = pass * n + i; if (isShared[i]) { last = at; seen = true; } else if (seen) beforeD[i] = at - last; }
    for (let pass = 0, last = 0, seen = false; pass < (closed ? 2 : 1); pass++) for (let i = n - 1; i >= 0; i--) { const at = i - pass * n; if (isShared[i]) { last = at; seen = true; } else if (seen) afterD[i] = last - at; }
    for (let i = 0; i < n; i++) {
      if (isShared[i]) { next[i] = out[i] + correction[i]; continue; }
      const before = beforeD[i], after = afterD[i];
      let value = 0;
      for (const [d, sign] of [[before, -1], [after, 1]] as const) {
        if (d < 0) continue;
        const c = correction[index(i + sign * d)], reachSamples = Math.max(sigma, Math.abs(c) * 60 / spacing);
        const w = Math.exp(-(d * d) / (2 * reachSamples * reachSamples));
        value = Math.abs(c * w) > Math.abs(value) ? c * w : value;
      }
      if (before >= 0 && after >= 0) {
        // Between two shared stretches: blend both corrections by distance.
        const cb = correction[index(i - before)], ca = correction[index(i + after)], t = before / (before + after);
        const rb = Math.max(sigma, Math.abs(cb) * 60 / spacing), ra = Math.max(sigma, Math.abs(ca) * 60 / spacing);
        value = cb * Math.exp(-(before * before) / (2 * rb * rb)) * (1 - t) + ca * Math.exp(-(after * after) / (2 * ra * ra)) * t;
      }
      next[i] = out[i] + value;
    }
    for (let i = 0; i < n; i++) out[i] = next[i];
  }
  return out;
}

/** Snap later passes of a GPS line onto the first pass over the same street.
 *  GPS noise puts two recordings of one street metres apart; after snapping they
 *  share exact geometry, so the street is drawn (and ridden) as one road.
 *  Each later pass follows one earlier pass continuously: short gaps (a bend where
 *  the headings disagree for a sample or two) are bridged along that pass, so a
 *  snapped street never kinks back to the raw GPS line in the middle. */
export function snapRepeatedPasses<T extends RoutePoint>(points: readonly T[], closed: boolean, options: { reach?: number; minLength?: number; blend?: number; maxGap?: number } = {}): { points: T[]; snapped: number } {
  // `blend`: metres over which a pass joins or leaves the street it repeats. Short, like a
  // real junction; a long blend fans two ribbons apart at a shallow angle.
  const n = points.length, reach = options.reach ?? 12, minLength = options.minLength ?? 30, blend = options.blend ?? 12, maxGap = options.maxGap ?? 45;
  if (n < 8) return { points: points.slice(), snapped: 0 };
  const stations = new Float64Array(n);
  for (let i = 1; i < n; i++) stations[i] = stations[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  const spacing = stations[n - 1] / Math.max(1, n - 1);
  const cell = Math.max(reach, 16), grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  for (let i = 0; i + 1 < n; i++) {
    const a = points[i], b = points[i + 1];
    for (let cx = Math.floor(Math.min(a.x, b.x) / cell); cx <= Math.floor(Math.max(a.x, b.x) / cell); cx++)
      for (let cz = Math.floor(Math.min(a.z, b.z) / cell); cz <= Math.floor(Math.max(a.z, b.z) / cell); cz++) { const k = key(cx, cz); let list = grid.get(k); if (!list) grid.set(k, list = []); list.push(i); }
  }
  const heading = (i: number) => { const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1; return [(b.x - a.x) / l, (b.z - a.z) / l]; };
  /** Position on the route at a station (the earlier pass being followed). */
  const at = (station: number) => {
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (stations[mid] <= station) lo = mid; else hi = mid - 1; }
    const j = Math.min(lo, n - 2), t = Math.max(0, Math.min(1, (station - stations[j]) / Math.max(1e-9, stations[j + 1] - stations[j])));
    return { x: points[j].x + (points[j + 1].x - points[j].x) * t, z: points[j].z + (points[j + 1].z - points[j].z) * t };
  };
  // Candidate stations on earlier passes within reach, running parallel or antiparallel.
  const candidates: number[][] = points.map((p, i) => {
    const [hx, hz] = heading(i), cx = Math.floor(p.x / cell), cz = Math.floor(p.z / cell), found: number[] = [];
    for (let a = cx - 1; a <= cx + 1; a++) for (let b = cz - 1; b <= cz + 1; b++) for (const s of grid.get(key(a, b)) ?? []) {
      if (stations[s + 1] > stations[i] - 60) continue;
      if (closed && stations[n - 1] - stations[i] + stations[s] < 60) continue;
      const A = points[s], B = points[s + 1], dx = B.x - A.x, dz = B.z - A.z, len = Math.hypot(dx, dz);
      if (len < 1e-6 || Math.abs((dx * hx + dz * hz) / len) < .85) continue;
      const t = Math.max(0, Math.min(1, ((p.x - A.x) * dx + (p.z - A.z) * dz) / (len * len)));
      if (Math.hypot(A.x + dx * t - p.x, A.z + dz * t - p.z) > reach) continue;
      found.push(stations[s] + len * t);
    }
    return found;
  });
  // Follow one earlier pass: continue from the previous target where possible, else take the earliest.
  const target = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const list = candidates[i];
    if (!list.length) continue;
    const prev = i > 0 ? target[i - 1] : NaN;
    let best = NaN;
    if (Number.isFinite(prev)) for (const c of list) if (Math.abs(c - prev) < spacing * 3 && (!Number.isFinite(best) || Math.abs(c - prev) < Math.abs(best - prev))) best = c;
    if (!Number.isFinite(best)) best = Math.min(...list);
    target[i] = best;
  }
  // Bridge short gaps along the same earlier pass.
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(target[i])) continue;
    const a = i - 1; let b = i; while (b < n && !Number.isFinite(target[b])) b++;
    if (a >= 0 && b < n && stations[b] - stations[a] <= maxGap + spacing) {
      const sa = target[a], sb = target[b], span = Math.abs(sb - sa);
      // Same pass continuing (not a jump to another street).
      if (span <= (stations[b] - stations[a]) * 1.6 + spacing) for (let k = i; k < b; k++) target[k] = sa + (sb - sa) * (stations[k] - stations[a]) / (stations[b] - stations[a]);
    }
    i = b;
  }
  const out = points.map(p => ({ ...p }));
  let snapped = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(target[i])) continue;
    let end = i; while (end + 1 < n && Number.isFinite(target[end + 1])) end++;
    if (stations[end] - stations[i] >= minLength) for (let k = i; k <= end; k++) {
      const w = Math.min(1, (stations[k] - stations[i] + spacing) / (blend + spacing), (stations[end] - stations[k] + spacing) / (blend + spacing)), p = at(target[k]);
      out[k].x += (p.x - out[k].x) * w; out[k].z += (p.z - out[k].z) * w;
      snapped++;
    }
    i = end;
  }
  // A fully snapped stretch copies the earlier pass's own vertices between its samples,
  // so it follows every bend exactly instead of cutting across it with a chord.
  const exact = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(target[i])) continue;
    let end = i; while (end + 1 < n && Number.isFinite(target[end + 1])) end++;
    if (stations[end] - stations[i] >= minLength) for (let k = i; k <= end; k++) {
      const w = Math.min(1, (stations[k] - stations[i] + spacing) / (blend + spacing), (stations[end] - stations[k] + spacing) / (blend + spacing));
      if (w >= 1) exact[k] = 1;
    }
    i = end;
  }
  const result: T[] = [];
  for (let k = 0; k < n; k++) {
    result.push(out[k]);
    if (k + 1 >= n || !exact[k] || !exact[k + 1]) continue;
    const a = target[k], b = target[k + 1], lo = Math.min(a, b), hi = Math.max(a, b);
    if (hi - lo > spacing * 3) continue;
    // The earlier pass's vertices strictly inside (lo + .5, hi - .5): stations only grow, so they
    // run from the first past lo + .5 (found by halving, not read from the start every time).
    const between: number[] = [];
    if (!Number.isFinite(stations[n - 1])) { for (let j = 0; j < n; j++) if (stations[j] > lo + .5 && stations[j] < hi - .5) between.push(j); }
    else {
      let j = 0, top = n;
      while (j < top) { const mid = (j + top) >> 1; if (stations[mid] > lo + .5) top = mid; else j = mid + 1; }
      for (; j < n && stations[j] < hi - .5; j++) between.push(j);
    }
    if (a > b) between.reverse();
    for (const j of between) {
      const t = (stations[j] - a) / (b - a);
      result.push({ ...out[k], x: points[j].x, z: points[j].z, ...("y" in out[k] ? { y: (out[k] as unknown as { y: number }).y + ((out[k + 1] as unknown as { y: number }).y - (out[k] as unknown as { y: number }).y) * t } : {}) });
    }
  }
  // Two samples can land on one spot (a pass that hesitates against the one it follows):
  // keep route vertices distinct.
  const distinct = result.filter((p, i) => i === 0 || Math.hypot(p.x - result[i - 1].x, p.z - result[i - 1].z) >= .3);
  const kept: T[] = [];
  for (const p of distinct) if (!kept.length || Math.hypot(p.x - kept[kept.length - 1].x, p.z - kept[kept.length - 1].z) >= .3) kept.push(p);
  if (closed) while (kept.length > 3 && Math.hypot(kept[0].x - kept[kept.length - 1].x, kept[0].z - kept[kept.length - 1].z) < .3) kept.pop();
  return { points: kept, snapped };
}

/** Index to begin a closed loop at: the straightest spot within `window` metres of the
 *  recorded start, so the start/finish line never wraps around a corner or a U-turn. */
export function straightSeam(points: readonly (RoutePoint & { bridge?: boolean })[], window = 100): number {
  const n = points.length;
  if (n < 12) return 0;
  const stations = new Float64Array(n);
  for (let i = 1; i < n; i++) stations[i] = stations[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  const total = stations[n - 1] + Math.hypot(points[0].x - points[n - 1].x, points[0].z - points[n - 1].z);
  const at = (i: number) => points[((i % n) + n) % n];
  // Straightness: angle between the headings 20 m behind and 20 m ahead.
  const spacing = total / n, reach = Math.max(1, Math.round(20 / spacing));
  let best = 0, bestScore = Infinity;
  for (let k = -n; k < n; k++) {
    const i = ((k % n) + n) % n, offset = k >= 0 ? stations[i] : stations[i] - total;
    if (Math.abs(offset) > window || (k < 0 && i === 0)) continue;
    const a = at(i - reach), p = at(i), b = at(i + reach);
    const ax = p.x - a.x, az = p.z - a.z, bx = b.x - p.x, bz = b.z - p.z, la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-6 || lb < 1e-6) continue;
    const turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb))));
    let structure = false;
    for (let d = -reach; d <= reach; d++) if (at(i + d).bridge) structure = true;
    const score = turn + (structure ? 10 : 0) + Math.abs(offset) / window * .05;
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}
