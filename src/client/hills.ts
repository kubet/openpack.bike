// The road's hills for the grade card (GradeProfile.tsx): every rise and fall of HILL_MIN_M or
// more, a short kick like Harbour Crit's 250 m at 3.5 % included, found on the ridden road's own
// height; and where the rider stands against them: on one (how far to its top or bottom, how much
// height is left, how much is done), or the next within HILL_NOTICE_M.

import * as THREE from "three";

/** The physics road's height at station s (the chart's and the grade's, not the drawn road's
 *  re-graded one): what the card, the voice and the climb cue all read. */
export function roadHeight(track: { curve: THREE.Curve<THREE.Vector3>; length: number }): (s: number) => number {
  const p = new THREE.Vector3();
  return s => track.curve.getPointAt(Math.min(1, Math.max(0, s / track.length)), p).y;
}

export interface Hill { startS: number; endS: number; length: number; gain: number }
export type HillNow =
  | { state: "on"; hill: Hill; toGo: number; left: number; done: number }
  | { state: "next"; hill: Hill; in: number };

/** A hill: this much height (m) over its run of road at HILL_MIN_GRADE or more (up or down) read
 *  over RUN_M at a time, every STEP_M; a stretch under it of less than GAP_M (and giving back less
 *  than GIVE_M of height) doesn't end it. */
export const HILL_MIN_M = 8, HILL_MIN_GRADE = .015, HILL_NOTICE_M = 3000;
const STEP_M = 25, RUN_M = 100, GAP_M = 200, GIVE_M = 3;

export function routeHills(heightAt: (s: number) => number, length: number, closed: boolean): Hill[] {
  const n = Math.max(2, Math.floor(length / STEP_M)), scale = length / (n * STEP_M);
  const raw = Array.from({ length: closed ? n : n + 1 }, (_, i) => heightAt(Math.min(length, i * STEP_M * scale)));
  const at = (i: number) => closed ? raw[((i % n) + n) % n] : raw[Math.max(0, Math.min(n, i))];
  // A loop is read from its lowest point (no hill crosses where the reading starts).
  let from = 0;
  if (closed) for (let i = 1; i < n; i++) if (raw[i] < raw[from]) from = i;
  const N = closed ? n : n, h = (k: number) => at(from + k), w = RUN_M / STEP_M, gap = GAP_M / STEP_M;
  const station = (k: number) => closed ? ((((from + k) % n) + n) % n) * STEP_M * scale : Math.min(length, k * STEP_M * scale);
  const hills: Hill[] = [];
  for (const sign of [1, -1]) {
    // Each step's grade over the RUN_M ahead, this way up.
    const steep = (k: number) => sign * (h(Math.min(N, k + w)) - h(k)) / (Math.min(N, k + w) - k || 1) / STEP_M >= HILL_MIN_GRADE;
    for (let k = 0; k < N;) {
      if (!steep(k)) { k++; continue; }
      let end = Math.min(N, k + w), j = k + 1;
      while (j < N) {
        if (steep(j)) { end = Math.max(end, Math.min(N, j + w)); j++; continue; }
        // Past an easier stretch: on again within GAP_M, not having given back GIVE_M of height.
        let on = -1;
        for (let g = j; g < Math.min(N, j + gap); g++) { if (sign * (h(end) - h(g)) > GIVE_M) break; if (steep(g)) { on = g; break; } }
        if (on < 0) break;
        j = on;
      }
      // A hill when its run (to the run's own extreme) gains HILL_MIN_M; it runs from its foot to its
      // top (or bottom) less the easier road read into it at either end (read RUN_M ahead, a climb
      // began up to 75 m early on the flat, and a crest read "TO TOP 30 m ↑ 0 m").
      let top = k, foot = k;
      for (let m = k; m <= end; m++) if (sign * (h(m) - h(top)) > 0) top = m;
      if (sign * (h(top) - h(k)) >= HILL_MIN_M) {
        const rise = HILL_MIN_GRADE * STEP_M * scale, peak = top;
        while (foot < top && sign * (h(foot + 1) - h(foot)) < rise) foot++;
        while (top > foot && sign * (h(top) - h(top - 1)) < rise) top--;
        if (top <= foot) { foot = k; top = peak; }
        hills.push({ startS: station(foot), endS: station(top), length: (top - foot) * STEP_M * scale, gain: h(top) - h(foot) });
      }
      k = Math.max(end, top + 1);
    }
  }
  return hills.sort((a, b) => ((a.startS - station(0)) % length + length) % length - ((b.startS - station(0)) % length + length) % length);
}

/** The rider at station `s` against the route's hills; null when on none and none is near.
 *  `finish`: the road left to the rider's finish line (a race's), past which nothing counts: a hill
 *  over the line ends there, one beyond it isn't coming. */
export function hillNow(hills: readonly Hill[], s: number, length: number, closed: boolean, heightAt: (s: number) => number, finish = Infinity): HillNow | null {
  if (!(finish > 0)) return null;
  const ahead = (from: number, to: number) => { const d = to - from; return closed ? ((d % length) + length) % length : d; };
  const station = (x: number) => closed ? ((x % length) + length) % length : Math.min(length, x);
  for (const hill of hills) {
    const into = ahead(hill.startS, s);
    if (into >= 0 && into < hill.length) {
      const toGo = Math.min(hill.length - into, finish), end = toGo < hill.length - into ? station(s + toGo) : hill.endS;
      const left = Math.max(0, hill.gain > 0 ? heightAt(end) - heightAt(s) : heightAt(s) - heightAt(end));
      return { state: "on", hill, toGo, left, done: into / hill.length };
    }
  }
  let best: { hill: Hill; in: number } | null = null;
  for (const hill of hills) {
    const gap = ahead(s, hill.startS);
    if (gap > 0 && gap <= HILL_NOTICE_M && gap < finish && (!best || gap < best.in)) best = { hill, in: gap };
  }
  return best ? { state: "next", ...best } : null;
}
