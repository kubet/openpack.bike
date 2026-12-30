// What a workout tells the rider in the middle of the screen, in a few big words (the owner's ask:
// "text on the centre of the screen, tell the user what to do"; the leaders' ways, researched
// 2026-10-04: Zwift's countdown and pick-it-up/ease-off messages, riders asking for the next interval
// 10-15 s ahead and for words that stay long enough to read): the step coming (from 10 s out, then
// 3, 2, 1), the step begun ("GO · 254 W", "RECOVER · 129 W"), halfway through a long one, and, where
// the rider's own legs hold the target (chasing a pace partner, the coach's wind), off it for a while;
// and from the rider's own heart and legs (the owner's: "Work me out has all the data, tell the rider
// what to do"): a heart over the block's band, a cadence bogging down in an effort.
// Pure: the HUD's WorkoutCue draws what this returns.
import type { Workout } from "@shared/workout";
import { workoutAt } from "@shared/workout";

export interface Cue {
  /** The big words (a number, a countdown). */
  big: string;
  /** One short line under them, or "". */
  small: string;
  /** go: harder; easy: easier; count: the countdown; mid: halfway; off: off target; info: words (a sentence). */
  tone: "go" | "easy" | "count" | "mid" | "off" | "info";
}

/** Seconds before a step it is announced; the countdown's last; how long a step's start is shown. */
export const AHEAD_S = 10, COUNT_S = 3, START_S = 4;
/** A step this long or longer is said halfway, for HALF_S. */
export const HALF_FROM_S = 180, HALF_S = 3;
/** Off target: by this share of it (3-second power), for this long (s). */
export const OFF_SHARE = .08, OFF_S = 6;
/** In an effort (a target at 85 % of FTP or more), a cadence under this (rpm) for OFF_S is bogging down. */
export const LOW_RPM = 75, EFFORT_SHARE = .85;
/** A step held to a cadence: this far under it is bogging down, this far over it is spinning past it. */
export const CADENCE_UNDER = 10, CADENCE_OVER = 15;
/** The cadence under which the legs bog down in this step: LOW_RPM, or under a slow step's own (a
 *  torque block's 50 rpm is the point of it, not a bog; a spin-up's 105 ridden at 90 is no bog). */
export const lowRpm = (step: { cadence?: number }) => step.cadence ? Math.min(step.cadence - CADENCE_UNDER, LOW_RPM) : LOW_RPM;
/** A heart over its block's band for this long (s) is said (the coach eases it after 15 s). */
export const HR_HIGH_S = 8;

/** Whether the rider's own legs hold a workout's watts: not a trainer's ERG, nor the keyboard (or the
 *  phone's PEDAL), whose watts aren't the rider's to set (on a pace partner's wheel the game eases them
 *  to 22-83 W with W held: "Push ↑ 93 W · you're at 74 W" while nothing more was there to give). */
export const legsHoldTarget = (workoutMode: string, inputMode: "keyboard" | "trainer") => workoutMode !== "erg" && inputMode !== "keyboard";

/** The rider as the sensors have them, and how long each has been off (s; 0 when on it). */
export interface Rider {
  power: number; offFor: number;
  /** The rider's legs hold the target (not the trainer's ERG). */
  legsHold: boolean;
  cadence?: number; lowCadenceFor?: number;
  /** How long the legs have spun past the step's own cadence (s). */
  highCadenceFor?: number;
  /** The heart, its block's band (bpm), and how long it has been over the band's top. */
  hr?: number; hrBand?: [number, number]; hrHighFor?: number;
}

/** A step's own cadence, said with its watts when it brings one (a torque block's 50 rpm). */
const newRpm = (before: { cadence?: number } | undefined, step: { cadence?: number }) => step.cadence && step.cadence !== before?.cadence ? ` · ${step.cadence} rpm` : "";
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** A step's character beside the one before it: harder by 5 % of the target or more, easier, or free.
 *  After a free block (an effort ridden by feel), a target under `easyUnder` W is a recovery. */
function change(before: number | null, now: number | null, easyUnder: number): "go" | "easy" | "free" | "same" {
  if (now === null) return before === null ? "same" : "free";
  if (before === null) return now < easyUnder ? "easy" : "go";
  return now >= before * 1.05 ? "go" : now <= before * .95 ? "easy" : "same";
}
/** A free block this short (a sprint) is ridden, not read: only its last seconds are counted. */
const SHORT_FREE_S = 60;
/** After a free block, a target under this share of FTP is a recovery. */
const RECOVER_SHARE = .75;

export function workoutCue(w: Workout, elapsed: number, ftp: number, bias: number, r: Rider): Cue | null {
  const { power, offFor, legsHold } = r;
  const at = workoutAt(w, elapsed, ftp, bias);
  if (!at) return null;
  const into = at.step.duration - at.left, easyUnder = ftp * bias * RECOVER_SHARE;
  // The step coming: announced from AHEAD_S out, counted down over the last COUNT_S (in a short free
  // block, a sprint, only counted down).
  if (at.next && at.left <= AHEAD_S && !(at.step.free && at.step.duration <= SHORT_FREE_S && at.left > COUNT_S)) {
    const kind = change(at.watts, at.nextWatts, easyUnder), what = at.nextWatts === null ? "ride free" : `${at.nextWatts} W`;
    if (kind !== "same") {
      if (at.left <= COUNT_S) return { big: String(Math.max(1, Math.ceil(at.left))), small: `${kind === "go" ? "next" : "then"} ${what}`, tone: "count" };
      // A free block's own words, when it has them, say what it is for.
      const words = at.next.free ? at.next.messages?.find(m => m.at === 0)?.text : undefined;
      return { big: kind === "go" ? `${what} next` : kind === "easy" ? `Easy next · ${what}` : "Ride free next", small: `in ${Math.ceil(at.left)} s · ${words ?? `for ${clock(at.next.duration)}`}${newRpm(at.step, at.next)}`, tone: kind === "go" ? "go" : "easy" };
    }
    // The same watts at a new cadence (spin-ups): said too.
    if (at.next.cadence && at.next.cadence !== at.step.cadence && at.left > COUNT_S)
      return { big: `${at.next.cadence} rpm next`, small: `in ${Math.ceil(at.left)} s · for ${clock(at.next.duration)}`, tone: "go" };
  }
  // The step begun.
  if (into < START_S) {
    const before = at.index > 0 ? workoutAt(w, elapsed - into - .5, ftp, bias)?.watts ?? null : null;
    const kind = at.index === 0 ? (at.watts === null ? "free" : "go") : change(before, at.watts, easyUnder);
    // A free block begins with its own words (a sprint's "all out"), big.
    if (at.step.free && at.message) return { big: at.message, small: `for ${clock(at.step.duration)}`, tone: "info" };
    if (kind !== "same") {
      const what = at.watts === null ? "Ride free" : `${at.watts} W`;
      return { big: kind === "go" ? `Go · ${what}` : kind === "easy" ? `Recover · ${what}` : what, small: `for ${clock(at.step.duration)}${newRpm(at.index > 0 ? w.steps[at.index - 1] : undefined, at.step)}`, tone: kind === "go" ? "go" : "easy" };
    }
    const cadenceBefore = at.index > 0 ? w.steps[at.index - 1].cadence : undefined;
    if (at.step.cadence && at.step.cadence !== cadenceBefore) return { big: `${at.step.cadence < 70 ? "Torque" : "Spin"} · ${at.step.cadence} rpm`, small: `for ${clock(at.step.duration)}`, tone: "go" };
  }
  // Halfway through a long one.
  if (at.step.duration >= HALF_FROM_S && into >= at.step.duration / 2 && into < at.step.duration / 2 + HALF_S)
    return { big: "Halfway", small: `${clock(at.left)} left${at.watts === null ? "" : ` · hold ${at.watts} W`}`, tone: "mid" };
  // The heart over its block's band: hold steady, or the coach eases it.
  if (r.hr !== undefined && r.hrBand && (r.hrHighFor ?? 0) >= HR_HIGH_S && r.hr > r.hrBand[1])
    return { big: `Heart high · ${Math.round(r.hr)} bpm`, small: `aim ${r.hrBand[0]}–${r.hrBand[1]}: steady, don't push`, tone: "off" };
  // The legs bogging down in an effort: spin up (the same watts at a higher cadence cost the legs less).
  if (at.watts !== null && at.watts >= ftp * EFFORT_SHARE * bias && r.cadence !== undefined && (r.lowCadenceFor ?? 0) >= OFF_S && r.cadence < lowRpm(at.step))
    return { big: `Spin up · ${at.step.cadence ?? 90} rpm`, small: `you're at ${Math.round(r.cadence)} rpm`, tone: "off" };
  // Spinning past a step's own cadence (a torque block ridden at 90): its point is the slow legs.
  if (at.step.cadence && r.cadence !== undefined && (r.highCadenceFor ?? 0) >= OFF_S && r.cadence > at.step.cadence + CADENCE_OVER)
    return { big: `Slower · ${at.step.cadence} rpm`, small: `you're at ${Math.round(r.cadence)} rpm`, tone: "off" };
  // Off target for a while, where the legs hold it.
  if (legsHold && at.watts !== null && offFor >= OFF_S && Math.abs(power - at.watts) > at.watts * OFF_SHARE) {
    const under = power < at.watts, by = Math.round(Math.abs(power - at.watts));
    return { big: under ? `Push ↑ ${at.watts} W` : `Ease off ↓ ${at.watts} W`, small: `you're at ${Math.round(power)} W · ${by} W ${under ? "under" : "over"}`, tone: "off" };
  }
  // The workout's own words, at their time.
  if (at.message) return { big: at.message, small: "", tone: "info" };
  return null;
}
