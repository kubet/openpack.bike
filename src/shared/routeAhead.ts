// The road ahead of a rider, for the coach (liveCoach.ts → internal/coach): from where they are,
// the next `horizonM` metres in steps of `stepM`, each step's mean grade (per mille) and headwind
// (dm/s), from the samples the ride's physics uses (routeEnvironmentSamples, a sample every few
// metres). Round the line on a loop; on a point-to-point route, up to its finish (whole steps: a
// short last one only when it is all that's left).
export interface RoadAhead { stepM: number; grades: number[]; winds: number[] }

export function roadAhead(grades: readonly number[], headwinds: readonly number[], length: number, closed: boolean, s: number, horizonM = 3000, stepM = 100): RoadAhead {
  const n = grades.length, out: RoadAhead = { stepM, grades: [], winds: [] };
  if (!n || !(length > 0)) return out;
  const spacing = length / (closed ? n : Math.max(1, n - 1)), left = closed ? horizonM : Math.min(horizonM, length - s);
  for (let from = 0; from + stepM <= left + 1e-6 || (from < left && out.grades.length === 0); from += stepM) {
    const a = Math.floor((s + from) / spacing), b = Math.max(a + 1, Math.floor((s + Math.min(left, from + stepM)) / spacing));
    let g = 0, w = 0;
    for (let k = a; k < b; k++) { const i = closed ? ((k % n) + n) % n : Math.min(n - 1, k); g += grades[i]; w += headwinds[i] ?? 0; }
    // (Held to ±300: a mapped road's step can read steeper than any road.)
    out.grades.push(Math.max(-300, Math.min(300, Math.round(g / (b - a) * 1000))));
    out.winds.push(Math.max(-300, Math.min(300, Math.round(w / (b - a) * 10))));
  }
  return out;
}
