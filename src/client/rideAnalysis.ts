// A saved ride's numbers for its page: the seconds ridden (a pause is a gap in the samples, which
// are kept once a second while the ride clock runs), the power curve, normalized power and what it
// makes of the rider's FTP, time in the power zones, and the best curve over the other rides.
import type { RideSample } from "./world/fitExport";

/** The power curve's durations (s). */
export const CURVE_SECONDS = [1, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600] as const;
/** A gap between samples longer than this (s) is a pause: windows never span it. */
const GAP_S = 2.5;
/** Coggan's power zones, as fractions of FTP: Z1 under 55 %, … Z7 from 150 %. */
export const POWER_ZONES = [
  { name: "Recovery", upTo: .55 }, { name: "Endurance", upTo: .75 }, { name: "Tempo", upTo: .9 },
  { name: "Threshold", upTo: 1.05 }, { name: "VO₂ max", upTo: 1.2 }, { name: "Anaerobic", upTo: 1.5 }, { name: "Sprint", upTo: Infinity },
] as const;

/** The heart-rate zone (1–5) of this heart rate at this max: from 60, 70, 80 and 90 % of it (a rate
 *  on a boundary in the zone above, as the account's analysis counts). */
export function hrZone(bpm: number, hrMax: number): number {
  return 1 + [.6, .7, .8, .9].filter(top => bpm / hrMax >= top).length;
}

/** The power zone (1–7, POWER_ZONES) these watts are in at this FTP: watts on a boundary in the
 *  zone below (Coggan's 56–75 % starts above 55 %), as the account's analysis counts them. */
export function powerZone(watts: number, ftp: number): number {
  return POWER_ZONES.findIndex(z => watts / ftp <= z.upTo) + 1;
}

/** Runs of consecutive seconds: a pause (or a gap in the recording) starts a new run. */
export function riddenRuns(samples: readonly RideSample[]): RideSample[][] {
  const runs: RideSample[][] = [];
  let run: RideSample[] = [];
  for (const s of samples) {
    if (run.length && (s.t - run[run.length - 1].t) / 1000 > GAP_S) { runs.push(run); run = []; }
    run.push(s);
  }
  if (run.length) runs.push(run);
  return runs;
}

/** The ridden runs' stretches of measured power: a window (NP, a best effort, a zone's seconds)
 *  never takes keyboard seconds as 0 W nor spans them. */
export function measuredRuns(samples: readonly RideSample[]): RideSample[][] {
  const out: RideSample[][] = [];
  for (const run of riddenRuns(samples)) {
    let part: RideSample[] = [];
    for (const s of run) {
      if (s.p === undefined) { if (part.length) out.push(part); part = []; } else part.push(s);
    }
    if (part.length) out.push(part);
  }
  return out;
}

/** The rider was moving (over 0.5 m/s, as the ride's moving time counts): stopped without pausing,
 *  the seconds go on being recorded, and in no average (the page said 170 W where the summary said
 *  194). A sample without speed counts. */
export const moving = (s: RideSample) => !(s.v !== undefined && s.v <= .5);

/** Whether the ride measured its power (a trainer or a power meter): a keyboard ride has none. */
export const measuredPower = (samples: readonly RideSample[]) => samples.some(s => s.p !== undefined);

export interface CurvePoint { seconds: number; watts: number; /** Epoch ms where the best window starts. */ at: number }
/** The best mean power held for each duration (a second a sample, windows within a run), for the
 *  durations the ride is long enough for. */
export function powerCurve(samples: readonly RideSample[], durations: readonly number[] = CURVE_SECONDS): CurvePoint[] {
  if (!measuredPower(samples)) return [];
  const runs = measuredRuns(samples), out: CurvePoint[] = [];
  for (const seconds of durations) {
    let best: CurvePoint | null = null;
    for (const run of runs) {
      if (run.length < seconds) continue;
      let sum = 0;
      for (let i = 0; i < run.length; i++) {
        sum += run[i].p ?? 0;
        if (i >= seconds) sum -= run[i - seconds].p ?? 0;
        if (i >= seconds - 1 && (!best || sum / seconds > best.watts)) best = { seconds, watts: sum / seconds, at: run[i - seconds + 1].t };
      }
    }
    if (best) out.push(best);
  }
  return out;
}

/** The best of several curves at each duration (your best over other rides). */
export function bestCurve(curves: readonly (readonly CurvePoint[])[]): CurvePoint[] {
  const best = new Map<number, CurvePoint>();
  for (const curve of curves) for (const p of curve) { const was = best.get(p.seconds); if (!was || p.watts > was.watts) best.set(p.seconds, p); }
  return [...best.values()].sort((a, b) => a.seconds - b.seconds);
}

/** Normalized power (Coggan): the 30 s rolling mean, each second once a run has 30 s, as a
 *  fourth-power mean; null for a ride with no 30 s run of measured power. */
export function normalizedPower(samples: readonly RideSample[]): number | null {
  if (!measuredPower(samples)) return null;
  let sum4 = 0, n = 0;
  for (const all of measuredRuns(samples)) {
    // Its moving seconds (a stop closes up, as the ride's own NP counts).
    const run = all.filter(moving);
    let sum = 0;
    for (let i = 0; i < run.length; i++) {
      sum += run[i].p ?? 0;
      if (i >= 30) sum -= run[i - 30].p ?? 0;
      if (i >= 29) { sum4 += Math.max(0, sum / 30) ** 4; n++; }
    }
  }
  return n ? (sum4 / n) ** .25 : null;
}

/** Intensity factor and training stress score for the ridden seconds at this NP and FTP. */
export function trainingLoad(np: number, seconds: number, ftp: number): { intensity: number; tss: number } {
  const intensity = np / ftp;
  return { intensity, tss: seconds * np * intensity / (ftp * 3600) * 100 };
}

/** IF and TSS over the moving seconds of measured power, as the account's analysis counts them:
 *  keyboard seconds carry no load (an hour half on the keyboard said TSS 100 here, 50 in Ride Lab).
 *  Null without 30 s of measured power. */
export function rideLoad(samples: readonly RideSample[], ftp: number, np = normalizedPower(samples)): { intensity: number; tss: number } | null {
  if (np === null) return null;
  const seconds = measuredRuns(samples).reduce((n, run) => n + run.filter(moving).length, 0);
  return trainingLoad(np, seconds, ftp);
}

/** Seconds in each power zone (POWER_ZONES) at this FTP. */
export function zoneSeconds(samples: readonly RideSample[], ftp: number): number[] {
  const out = POWER_ZONES.map(() => 0);
  if (!measuredPower(samples) || !(ftp > 0)) return out;
  // Stopped without pausing (braked to rest), the seconds are in no zone, as the analysis has them.
  for (const run of measuredRuns(samples)) for (const s of run) if (moving(s)) {
    out[powerZone(s.p ?? 0, ftp) - 1]++;
  }
  return out;
}

/** Mean and maximum of a sample field over the seconds that have it (heart rate, cadence while
 *  pedalling); null when none do. */
export function meanMax(samples: readonly RideSample[], value: (s: RideSample) => number | undefined): { mean: number; max: number } | null {
  let sum = 0, n = 0, max = -Infinity;
  for (const s of samples) { const v = value(s); if (v === undefined || !Number.isFinite(v)) continue; sum += v; n++; max = Math.max(max, v); }
  return n ? { mean: sum / n, max } : null;
}

/** The highest value held for `seconds` samples in a row (the lowest of each such stretch, the best
 *  of those), as the analysis takes a ride's highest heart rate: a dry strap's spike of a few
 *  readings is no peak. With no such stretch, the highest value; null when no sample has one. */
export function heldPeak(samples: readonly RideSample[], value: (s: RideSample) => number | undefined, seconds = 5): number | null {
  let best = -Infinity, top = -Infinity;
  const run: number[] = [];
  for (const s of samples) {
    const v = value(s);
    if (v === undefined || !Number.isFinite(v)) { run.length = 0; continue; }
    top = Math.max(top, v); run.push(v);
    if (run.length > seconds) run.shift();
    if (run.length === seconds) best = Math.max(best, Math.min(...run));
  }
  return best > -Infinity ? best : top > -Infinity ? top : null;
}

/** The ride over its distance for the graphs: at most `points` points, each the mean of its
 *  stretch (power evened out that way, as a 10 s mean reads), with the field's own gaps kept. */
export function overDistance(samples: readonly RideSample[], value: (s: RideSample) => number | undefined, points = 600): { d: number; v: number | null }[] {
  if (!samples.length) return [];
  const step = Math.max(1, Math.ceil(samples.length / points)), out: { d: number; v: number | null }[] = [];
  for (let i = 0; i < samples.length; i += step) {
    let sum = 0, n = 0;
    for (let j = i; j < Math.min(samples.length, i + step); j++) { const v = value(samples[j]); if (v !== undefined && Number.isFinite(v)) { sum += v; n++; } }
    out.push({ d: samples[Math.min(samples.length - 1, i + (step >> 1))].d, v: n ? sum / n : null });
  }
  return out;
}
