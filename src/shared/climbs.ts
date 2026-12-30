// Climbs on a recorded route, found the way cycling apps do it: sustained rises on
// smoothed elevation, tolerating short dips, rated by length × average grade.
// They become KOM segments: timed, with personal records, like on built-in routes.
import type { TrackControlPoint, TrackSegment } from "./mapFormat";

export interface ClimbOptions {
  /** Elevation smoothing half-window (m). */
  smooth?: number;
  /** Minimum average grade (fraction). */
  minGrade?: number;
  /** Minimum score: length (m) × average grade (%). 8000 is a Strava category-4 climb. */
  minScore?: number;
  maxClimbs?: number;
}

/** Strava-style climb category from length (m) × grade (%). */
export function climbCategory(score: number): string | null {
  return score >= 80000 ? "HC" : score >= 64000 ? "Cat 1" : score >= 32000 ? "Cat 2" : score >= 16000 ? "Cat 3" : score >= 8000 ? "Cat 4" : null;
}

export function detectClimbs(points: readonly TrackControlPoint[], closed: boolean, routeLength: number, options: ClimbOptions = {}): TrackSegment[] {
  const n = points.length;
  if (n < 8) return [];
  const half = options.smooth ?? 50, minGrade = options.minGrade ?? .03, minScore = options.minScore ?? 4000, maxClimbs = options.maxClimbs ?? 8;
  const st = new Float64Array(n);
  for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  const total = st[n - 1];
  if (total < 400) return [];
  // Smoothed elevation (moving average over ±half metres).
  const y = new Float64Array(n);
  for (let i = 0, a = 0, b = 0, sum = 0; i < n; i++) {
    while (b < n && st[b] <= st[i] + half) sum += points[b++].y;
    while (st[a] < st[i] - half) sum -= points[a++].y;
    y[i] = sum / (b - a);
  }
  // Elevation every BIN metres; a climb is a run of climbing bins (≥ 2 %), bridging up to
  // 600 m of easier road that gives back at most max(8 m, 15 % of the height gained), ending
  // on its last climbing bin.
  const BIN = 100, bins = Math.floor(total / BIN);
  if (bins < 4) return [];
  const at = new Float64Array(bins + 1);
  for (let k = 0, i = 0; k <= bins; k++) {
    const s = k * BIN;
    while (i < n - 2 && st[i + 1] < s) i++;
    const t = Math.max(0, Math.min(1, (s - st[i]) / Math.max(1e-6, st[i + 1] - st[i])));
    at[k] = y[i] + (y[i + 1] - y[i]) * t;
  }
  const climbing = (k: number) => (at[k + 1] - at[k]) / BIN >= .02;
  const found: { start: number; end: number; gain: number; length: number; grade: number; score: number }[] = [];
  for (let k = 0; k < bins;) {
    if (!climbing(k)) { k++; continue; }
    let end = k + 1, j = end;
    while (j < bins) {
      if (climbing(j)) { j++; end = j; continue; }
      // Look past an easier stretch: resume within 600 m without giving back too much height.
      let resume = -1;
      const allowance = Math.max(8, (at[end] - at[k]) * .15);
      for (let g = j; g < Math.min(bins, j + 6); g++) { if (at[g] < at[end] - allowance) break; if (climbing(g)) { resume = g; break; } }
      if (resume < 0) break;
      j = resume;
    }
    const gain = at[end] - at[k], length = (end - k) * BIN;
    found.push({ start: k, end, gain, length, grade: gain / length, score: length * (gain / length) * 100 });
    k = end;
  }
  const scale = routeLength / (total + (closed ? Math.hypot(points[0].x - points[n - 1].x, points[0].z - points[n - 1].z) : 0));
  return found.filter(c => c.length >= 300 && c.grade >= minGrade && c.score >= minScore).sort((a, b) => b.score - a.score).slice(0, maxClimbs).sort((a, b) => a.start - b.start).map(c => {
    const category = climbCategory(c.score), start = c.start * BIN * scale, end = c.end * BIN * scale;
    return {
      id: `climb-${Math.round(start)}`,
      name: `${category ? `${category} climb` : "Climb"} · ${((end - start) / 1000).toFixed(1)} km at ${(c.grade * 100).toFixed(1)}%`,
      startS: Math.round(start * 10) / 10,
      endS: Math.round(end * 10) / 10,
      kind: "kom",
    };
  });
}
