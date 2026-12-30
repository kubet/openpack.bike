// Work me out sessions ridden by simulated riders, to judge the coach (coachAdapter.ts) against
// hearts it doesn't share a model with: the heart saturates towards its maximum, answers after 4 s,
// keeps climbing above threshold (the slow component) and drifts up through a session, with
// noise. Riders hold the coach's watts; their FTP is set wrong by a share and their maximum heart
// rate guessed wrong by some beats, as at home. Scored on the rider's true bands.
import { coachWorkout, type CoachGoal, type CoachMinutes, type CoachStep } from "@shared/coachPlan";
import { COACH_BIAS, CoachAdapter, type CoachOptions } from "./coachAdapter";
import type { HeartParams } from "./heartModel";

/** `cp`, `wPrime`: the rider's true limit above threshold (J): run out of W′ and they fail the effort
 *  (85 % of CP to its end); `recovery`: how fast their W′ truly comes back against Skiba's model. */
export interface SimRider { ftp: number; hrMax: number; tau: number; ftpSet: number; hrMaxGuess: number; restLift?: number; seed?: number; cp?: number; wPrime?: number; recovery?: number;
  /** Riding without a heart-rate strap (Steady and Hard don't need one): the coach has no heart. */
  noStrap?: boolean }
export interface SimScore { overBpmS: number; underBpmS: number; inBand: number; nearMaxS: number; kj: number; easings: number; failed: number; usual: HeartParams | null }

/** The rider's true steady heart at a power: saturating, 90 % of max at FTP. */
function steady(r: SimRider, p: number) {
  const rest = .5 * r.hrMax + (r.restLift ?? 0), k = r.ftp / Math.log(5);
  return rest + (r.hrMax - rest) * (1 - Math.exp(-p / k));
}

export function simulate(goal: CoachGoal, minutes: CoachMinutes, r: SimRider, options: CoachOptions): SimScore {
  const steps = coachWorkout(goal, minutes).steps.map(s => ({ ...s }));
  const coach = new CoachAdapter({ ftp: r.ftpSet, hrMax: r.hrMaxGuess, ...options });
  // (The maximum the coach is given is the rider's own when it is right; a wrong one is a guess.)
  let bias = 1, hrMax = r.hrMaxGuess, hrOwn = r.hrMaxGuess === r.hrMax, overMax = { s: 0, low: Infinity };
  let fast = steady(r, .5 * r.ftpSet), slow = 0, drift = 0, seed = r.seed ?? 7;
  const lag: number[] = [], noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - .5) * 5; };
  const score: SimScore = { overBpmS: 0, underBpmS: 0, inBand: 0, nearMaxS: 0, kj: 0, easings: 0, failed: 0, usual: null };
  let workS = 0, wbal = r.wPrime ?? Infinity;
  for (let index = 0; index < steps.length; index++) {
    let failed = false;
    for (let into = 0; into < steps[index].duration; into++) {
      const step = steps[index] as CoachStep, left = step.duration - into, share = step.from + (step.to - step.from) * into / step.duration;
      const target = share * r.ftpSet * bias;
      // W′ spent above CP, won back below it (Skiba); out of it, the effort is lost.
      if (r.cp && r.wPrime) {
        if (!failed && target > r.cp && wbal <= 0) { failed = true; score.failed++; }
        const p = failed ? Math.min(target, .85 * r.cp) : target;
        wbal = p > r.cp ? wbal - (p - r.cp) : r.wPrime - (r.wPrime - wbal) * Math.exp(-(r.recovery ?? 1) * (r.cp - p) / r.wPrime);
      }
      const power = failed ? Math.min(target, .85 * (r.cp ?? target)) : target;
      // The heart: fast part to the saturating steady value, slow climb above threshold, drift.
      fast += (steady(r, power) - fast) / r.tau;
      slow += ((power > .8 * r.ftp ? .1 * r.hrMax * (power / r.ftp - .8) : 0) - slow) / 240;
      if (power > .6 * r.ftp) drift += .5 / 60;
      lag.push(Math.min(r.hrMax, fast + slow + drift));
      const hr = Math.round((lag.length > 4 ? lag.shift()! : lag[0]) + noise());
      // The coach's maximum: a heart over it for 15 s is the rider's own (coach.ts).
      if (hr > hrMax) { overMax.s++; overMax.low = Math.min(overMax.low, hr); if (overMax.s >= 15) { hrMax = Math.min(220, overMax.low); hrOwn = true; overMax = { s: 0, low: Infinity }; } } else overMax = { s: 0, low: Infinity };
      const action = coach.step({ dt: 1, index, step, left, hr: r.noStrap ? undefined : hr, cadence: 90, hrMax, hrOwn, power, target, bias });
      if (action?.bias) { bias = Math.max(COACH_BIAS[0], Math.min(COACH_BIAS[1], bias + action.bias)); if (action.bias < 0) score.easings++; }
      if (action?.extend) step.duration += action.extend;
      score.kj += power / 1000;
      if (step.work && step.hr && into >= 60) {
        const lo = step.hr[0] * r.hrMax, hi = step.hr[1] * r.hrMax, h = hr;
        workS++;
        score.overBpmS += Math.max(0, h - hi); score.underBpmS += Math.max(0, lo - h);
        if (h >= lo && h <= hi) score.inBand++;
      }
      if (hr >= r.hrMax - 3) score.nearMaxS++;
    }
  }
  score.inBand = workS ? score.inBand / workS : 1;
  score.usual = coach.heart?.trusted() ? coach.heart.params() : null;
  return score;
}

/** The riders of the comparison: FTP set 12 % low to 12 % high, maximum heart rate guessed 8 beats
 *  either way, three heart speeds. */
export function population(): SimRider[] {
  const out: SimRider[] = [];
  let seed = 11;
  for (const m of [.88, .95, 1, 1.05, 1.12]) for (const e of [-8, 0, 8]) for (const tau of [35, 50, 65])
    out.push({ ftp: 250, hrMax: 186, tau, ftpSet: Math.round(250 * m), hrMaxGuess: 186 + e, seed: seed++ });
  return out;
}
