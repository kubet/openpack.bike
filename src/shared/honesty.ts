// The honest-numbers check: is a ride's measured effort one a person can ride? It flags what no
// rider has held (by W/kg, so a heavy rider's big watts are fine, and by watts, which no weight
// typed in buys), sensor spikes, "sticky" watts
// (the same number for a minute with the pedals still), power at 0 rpm, and a weight changed
// mid-ride. Races and leaderboards count verified rides only; the rider always sees why.

/** One second of a ride: measured power (W) and cadence (rpm) when a sensor gave them. */
export interface EffortSample { t: number; p?: number; c?: number }
export type HonestyRule = "power" | "spike" | "sticky" | "cadence" | "weight";
export interface HonestyFlag { rule: HonestyRule; detail: string }
/** `measured`: enough seconds of sensor power to judge (a keyboard ride has none). */
export interface Honesty { measured: boolean; verified: boolean; flags: HonestyFlag[] }

/** Held power above these W/kg, or these watts at any weight, is beyond the world records (with a
 *  margin), for 5 s to 20 min. */
export const CEILINGS: readonly (readonly [number, number, number])[] = [[5, 26, 2500], [60, 12.5, 1500], [300, 8, 750], [1200, 7, 600]];
/** The shortest stretch judged (s): a second or two between pauses is a blip, not an effort. */
const SHORTEST_S = 3;
/** A single reading above this is a glitch or made up (sprinters peak near 2,400 W). */
export const SPIKE_W = 2600;
/** Seconds of measured power needed to judge a ride. */
export const MIN_MEASURED_S = 60;
const STICKY_S = 60, STICKY_MIN_W = 50, NO_CADENCE_S = 120, NO_CADENCE_MIN_W = 150;
/** Samples further apart than this (a pause, a dropout) start a new stretch. */
const GAP_MS = 3000;

// A window or a stretch in words: "5-second", "20-minute", or one of odd length "3 min 28 s"
// (never "3.4666666666666667-minute"). The Go port says the same (game/honesty.go effortWindow).
const window = (s: number) => s < 60 ? `${s}-second` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60}-minute`;

/** `minMeasured`: seconds of sensor power needed to judge (a short race passes fewer). */
export function checkEffort(samples: EffortSample[], weightKg: number, weightChanged = false, minMeasured = MIN_MEASURED_S): Honesty {
  const flags: HonestyFlag[] = [];
  const measured = samples.filter(s => s.p !== undefined);
  if (measured.length < minMeasured) return { measured: false, verified: false, flags };

  // Stretches of consecutive measured seconds.
  const stretches: EffortSample[][] = [];
  let run: EffortSample[] = [];
  for (const s of measured) {
    if (run.length && s.t - run[run.length - 1].t > GAP_MS) { stretches.push(run); run = []; }
    run.push(s);
  }
  if (run.length) stretches.push(run);

  // Best mean power over each window, within a stretch.
  for (const [seconds, wkg, watts] of CEILINGS) {
    let best = 0;
    for (const r of stretches) {
      if (r.length < seconds) continue;
      let sum = 0;
      for (let i = 0; i < r.length; i++) {
        sum += r[i].p!;
        if (i >= seconds) sum -= r[i - seconds].p!;
        if (i >= seconds - 1) best = Math.max(best, sum / seconds);
      }
    }
    if (best / weightKg >= wkg || best >= watts) {
      flags.push({ rule: "power", detail: `${window(seconds)} power of ${Math.round(best)} W (${(best / weightKg).toFixed(1)} W/kg at ${Math.round(weightKg)} kg) is more than anyone has held.` });
      break;
    }
  }

  // A stretch shorter than a window (a short race, an effort between pauses) is judged on its own
  // length, against the limit between the windows either side of it (log-linear in time): a
  // 55-second effort meets 12.8 W/kg, not only the 5-second 26. One of 3 or 4 s (a sprint between
  // a few keyboard seconds) meets the 5-second limit itself.
  if (!flags.some(f => f.rule === "power")) for (const r of stretches) {
    const k = CEILINGS.findIndex(([s]) => s > r.length);
    if (k < 0 || (k === 0 && r.length < SHORTEST_S)) continue;
    const limit = (j: 1 | 2) => {
      if (k === 0) return CEILINGS[0][j];
      const [s0] = CEILINGS[k - 1], [s1] = CEILINGS[k], w0 = CEILINGS[k - 1][j], w1 = CEILINGS[k][j];
      return Math.exp(Math.log(w0) + (Math.log(w1) - Math.log(w0)) * (Math.log(r.length) - Math.log(s0)) / (Math.log(s1) - Math.log(s0)));
    };
    let sum = 0;
    for (const s of r) sum += s.p!;
    const mean = sum / r.length;
    if (mean / weightKg >= limit(1) || mean >= limit(2)) {
      flags.push({ rule: "power", detail: `${window(r.length)} power of ${Math.round(mean)} W (${(mean / weightKg).toFixed(1)} W/kg at ${Math.round(weightKg)} kg) is more than anyone has held.` });
      break;
    }
  }

  // (A loop: spread into Math.max, a ride over 34 hours of seconds overflowed Chrome's stack.)
  let peak = 0;
  for (const s of measured) peak = Math.max(peak, s.p!);
  if (peak > SPIKE_W) flags.push({ rule: "spike", detail: `A reading of ${Math.round(peak)} W: a sensor glitch, or not a person.` });

  // The same watts to the unit for a minute, pedals still or no cadence at all: a stuck or faked sensor.
  for (const r of stretches) {
    let same = 1, flagged = false;
    for (let i = 1; i < r.length && !flagged; i++) {
      const still = !(r[i].c! > 0);
      same = r[i].p === r[i - 1].p && r[i].p! >= STICKY_MIN_W && still ? same + 1 : 1;
      if (same >= STICKY_S) { flags.push({ rule: "sticky", detail: `Power stayed at exactly ${r[i].p} W for a minute with the pedals still.` }); flagged = true; }
    }
    if (flagged) break;
  }

  // A cadence sensor that reads 0 while real power flows, for two minutes.
  if (measured.some(s => (s.c ?? 0) > 0)) {
    let zero = 0;
    for (let i = 1; i < measured.length; i++) {
      const s = measured[i], dt = (s.t - measured[i - 1].t) / 1000;
      zero = s.c === 0 && s.p! >= NO_CADENCE_MIN_W && dt <= GAP_MS / 1000 ? zero + dt : 0;
      if (zero >= NO_CADENCE_S) { flags.push({ rule: "cadence", detail: `${NO_CADENCE_MIN_W} W or more for two minutes at 0 rpm.` }); break; }
    }
  }

  if (weightChanged) flags.push({ rule: "weight", detail: "Your weight changed during the ride." });
  return { measured: true, verified: flags.length === 0, flags };
}
