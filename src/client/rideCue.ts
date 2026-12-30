// A free ride's word in the middle of the screen (the workout's cue, when no workout or race has
// it): at a climb's foot, how long it is and the power that holds to its top, from the rider's own
// power model (their FTP until there is one); W′ running out, how far to ease; a new power best
// once its effort is over; a long lap's quarters, with about how long is left. Each for a few
// seconds, in turn: nothing else, and no watts advised to the keyboard (they aren't the rider's legs).
import { steadySpeed } from "@shared/routeTime";
import type { Climb, ClimbAhead } from "./climbAhead";
import type { PowerBest } from "./powerBests";
import { fmtClimb, fmtDistance, type Units } from "./units";

/** The legs a cue is worked out for: critical power, W′ (J) and the sprint (W) of Morton's model,
 *  and the rider's W′ recovery rate. */
export interface Legs { cp: number; wPrime: number; pmax: number; recovery?: number; from: "model" | "ftp" }
/** A rider with an FTP but no power model: CP taken as the FTP, W′ as 80 s of it (20 kJ at 250 W:
 *  a fixed 20 kJ asked a 120 W rider for twice their FTP up a 2-minute climb), the sprint as 3 × it
 *  (600 W at the least, as race plans have it). */
export const ftpLegs = (ftp: number): Legs => ({ cp: ftp, wPrime: 80 * ftp, pmax: Math.max(3 * ftp, 600), from: "ftp" });

/** What a rider holds for `seconds`: Morton's CP + W′/(t + τ), τ = W′/(Pmax − CP), the model their
 *  numbers were fitted to (from 2 minutes: a climb shorter is paced as one of 2). */
export const holds = (legs: Legs, seconds: number) => legs.cp + legs.wPrime / (Math.max(120, seconds) + legs.wPrime / Math.max(1, legs.pmax - legs.cp));

/** A climb ridden at what holds to its top, aimed a little under it (PACE_SHARE: one paced to the
 *  watt blows up near the top): the power, to 5 W, and how long it takes at it. */
export const PACE_SHARE = .95;
export function climbPace(c: Pick<Climb, "length" | "grade">, legs: Legs, massKg: number, cdA: number): { watts: number; seconds: number } {
  let watts = legs.cp, seconds = 0;
  for (let i = 0; i < 12; i++) {
    seconds = c.length / Math.max(.5, steadySpeed(watts, c.grade, massKg, cdA));
    watts = PACE_SHARE * holds(legs, seconds);
  }
  return { watts: Math.round(watts / 5) * 5, seconds: c.length / Math.max(.5, steadySpeed(Math.round(watts / 5) * 5, c.grade, massKg, cdA)) };
}

/** A climb is said as the rider rides onto it near its foot (the first FOOT_M: one joined higher up
 *  isn't), each time round, as the spoken cue: `was`, the climb they were on a moment ago. */
export const FOOT_M = 80;
export const atFoot = (at: ClimbAhead | null, was: number | null): at is Extract<ClimbAhead, { state: "on" }> => at?.state === "on" && at.climb.startS !== was && at.done * at.climb.length < FOOT_M;

/** W′ (the ride's own balance, raceWhy.ts) is said low under LOW_W of it, and again only once it
 *  has come back past BACK_W. */
export const LOW_W = .25, BACK_W = .6;

export interface Cue { big: string; small: string; tone?: "info" | "easy" | "go" }
const minutes = (s: number) => s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;

/** At a climb's foot: its length and grade; with legs, how long and the power that holds to the top
 *  (else how far up it goes). */
export function climbCue(c: Climb, legs: Legs | null, massKg: number, cdA: number, units: Units): Cue {
  const big = `Climb · ${fmtDistance(c.length, units, 1)} · ${Math.round(c.grade * 100)} %`;
  if (!legs) return { big, small: `${fmtClimb(c.gain, units)} up`, tone: "info" };
  const pace = climbPace(c, legs, massKg, cdA);
  return { big, small: `about ${minutes(pace.seconds)} · ${pace.watts} W holds to the top`, tone: "info" };
}

/** A long lap (LONG_LAP_M and more: the fondos, the 167 km tour) is said at each quarter: how far
 *  to go and, at the power the rider has ridden lately, about how long. */
export const LONG_LAP_M = 40_000;
const MARKS = [[.25, "A quarter done"], [.5, "Halfway"], [.75, "Three quarters done"]] as const;
/** The quarter crossed going from `was` to `now` (shares of the lap), riding: none on a new lap or a
 *  jump (a rider joining further on hasn't ridden the quarter). */
export function markCrossed(was: number, now: number): number | null {
  if (now < was || now - was > .02) return null;
  return MARKS.find(([m]) => was < m && now >= m)?.[0] ?? null;
}
/** About how long the road ahead takes at `watts` (s): each step at its steady speed (no draft). */
export function timeAhead(grades: readonly number[], headwinds: readonly number[], step: number, watts: number, massKg: number, cdA: number): number {
  let t = 0;
  for (let i = 0; i < grades.length; i++) t += step / steadySpeed(watts, grades[i], massKg, cdA, headwinds[i] ?? 0);
  return t;
}
/** The power the ride's last 20 minutes went at (what moved the bike: the keyboard's too, for an
 *  estimate), from 5 minutes of them; null before. */
export function recentWatts(samples: readonly { t: number; sp?: number; p?: number }[]): number | null {
  const last = samples.at(-1)?.t;
  if (last === undefined) return null;
  let sum = 0, n = 0;
  for (let i = samples.length - 1; i >= 0 && samples[i].t > last - 20 * 60_000; i--, n++) sum += samples[i].sp ?? samples[i].p ?? 0;
  return n >= 300 && sum / n >= 30 ? sum / n : null;
}
const hoursMinutes = (s: number) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
export function markCue(mark: number, leftM: number, seconds: number | null, units: Units): Cue {
  const name = MARKS.find(([m]) => m === mark)?.[1] ?? "";
  return { big: `${name} · ${fmtDistance(leftM, units, 0)} to go`, small: seconds === null ? "" : `about ${hoursMinutes(seconds)} at your recent power`, tone: "info" };
}

/** A new power best, as the ride summary says it (powerBests.ts): one, or the two longest. */
export function bestCue(bests: readonly PowerBest[]): Cue {
  const label = (s: number) => `${s / 60} min`;
  if (bests.length === 1) return { big: `New best · ${label(bests[0].seconds)}`, small: `${bests[0].watts} W, ${bests[0].by} W over your old`, tone: "go" };
  return { big: "New bests", small: bests.slice(0, 2).map(b => `${label(b.seconds)} ${b.watts} W (+${b.by})`).join(" · "), tone: "go" };
}

/** W′ running low: what's left, and the power under which it comes back. */
export function lowCue(bal: number, legs: Legs): Cue {
  return { big: `W′ ${Math.max(0, Math.round(bal / legs.wPrime * 100))} % left`, small: `ease under ${Math.round(legs.cp)} W and it comes back`, tone: "easy" };
}
