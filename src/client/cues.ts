// What the ride says out loud, decided from one moment to the next (so it's testable): a workout's
// 3-2-1 before each step and the step's target, a climb at its foot and near its top, and a race's
// start and your finish. Beeps for the countdowns, words for the rest.
import type { ClimbAhead } from "./climbAhead";
import { M_PER_MI, type Units } from "./units";
import { ordinal } from "./raceStandings";
import { FOOT_M } from "./rideCue";

export type Cue = { beep: "tick" | "go" } | { say: string };

const minutes = (s: number) => s >= 90 ? `${Math.round(s / 60)} minutes` : `${Math.round(s)} seconds`;
/** A length as said: "700 metres", "1.4 kilometres", "12 kilometres", "1 mile", "1.2 miles". */
export function spokenDistance(m: number, units: Units): string {
  const say = (n: number, unit: string) => { const r = +n.toFixed(1); return `${r} ${unit}${r === 1 ? "" : "s"}`; };
  if (units === "imperial") { const mi = m / M_PER_MI; return mi < .2 ? `${Math.round(m * 3.28084 / 50) * 50} feet` : say(mi, "mile"); }
  return m < 975 ? `${Math.round(m / 50) * 50} metres` : say(m / 1000, "kilometre");
}

/** The ride's numbers as said (Say my numbers, and the spoken status): power, then what's measured
 *  (cadence, heart rate), the grade, speed and distance, and a workout's target and time left. */
export function statusSpeech(s: { power: number; cadence?: number; hr?: number; grade: number; speedMps: number; distanceM: number; units: Units; target?: { watts: number | null; left: number } }): string {
  const speed = s.units === "imperial" ? `${Math.round(s.speedMps * 2.23694)} miles an hour` : `${Math.round(s.speedMps * 3.6)} k p h`;
  const grade = Math.round(s.grade * 100), parts = [`${Math.round(s.power)} watts`];
  if (s.cadence !== undefined) parts.push(`${Math.round(s.cadence)} r p m`);
  if (s.hr !== undefined) parts.push(`heart ${Math.round(s.hr)}`);
  parts.push(grade === 0 ? "flat" : `${grade < 0 ? "down" : "up"} ${Math.abs(grade)} percent`, speed, spokenDistance(s.distanceM, s.units));
  if (s.target) parts.push(s.target.watts === null ? `free ride, ${minutes(s.target.left)} left` : `target ${s.target.watts}, ${minutes(s.target.left)} left`);
  return parts.join(", ") + ".";
}

/** Chasing a workout's target by ear (no ERG): a high tone over it, a low one under it, silence
 *  within 8 %. `power`: a few seconds' average. */
export function targetTone(power: number, target: number | null): "high" | "low" | null {
  if (target === null || target <= 0) return null;
  return power > target * 1.08 ? "high" : power < target * .92 ? "low" : null;
}

/** The power a target tone judges: the last 3 s ridden in this workout step, sampled every 250 ms,
 *  once all 3 s are in. A new step starts it over (the step before had its own target), and so does
 *  a held ride (paused, the summary: its power reads 0). */
export function stepPower(): (step: number | null, watts: number, held: boolean) => number | null {
  let recent: number[] = [], was: number | null = null;
  return (step, watts, held) => {
    if (held || step !== was) recent = [];
    was = step;
    if (held || step === null) return null;
    recent.push(watts); if (recent.length > 12) recent.shift();
    return recent.length === 12 ? recent.reduce((a, b) => a + b, 0) / 12 : null;
  };
}

/** A workout step's seconds left, before and now, and whether the step changed (with its target). */
export function workoutCues(before: { index: number; left: number } | null, now: { index: number; left: number; watts: number | null; duration: number; message?: string | null } | null, done: boolean): Cue[] {
  if (done && before) return [{ beep: "go" }, { say: "Workout done. Well ridden." }];
  if (!now || !before) return [];
  // A free block with its own words (a sprint's "all out") says them.
  if (now.index !== before.index) return [{ beep: "go" }, { say: now.watts === null ? now.message ? `${now.message}.` : `${minutes(now.duration)} free ride.` : `${minutes(now.duration)} at ${now.watts} watts.` }];
  const cues: Cue[] = [];
  for (const second of [3, 2, 1]) if (before.left > second && now.left <= second) cues.push({ beep: "tick" });
  return cues;
}

/** A climb reached at its foot (one joined higher up isn't said whole, as on the screen), and near its top. */
export function climbCues(before: ClimbAhead | null, now: ClimbAhead | null, units: Units): Cue[] {
  if (now?.state !== "on") return [];
  const sameClimb = before?.state === "on" && before.climb.startS === now.climb.startS;
  if (!sameClimb) return now.done * now.climb.length >= FOOT_M ? [] : [{ say: `Climb. ${spokenDistance(now.climb.length, units)} at ${(now.climb.grade * 100).toFixed(0)} percent.` }];
  const near = units === "imperial" ? M_PER_MI / 10 : 200;
  if (before.state === "on" && before.toGo > near && now.toGo <= near) return [{ say: `${spokenDistance(near, units)} to the top.` }];
  return [];
}

/** A race's countdown (seconds to the start), its start, and your finish: `place` is your place in
 *  your category, as the race panel shows it (0: finished but not placed). */
export function raceCues(before: { phase: string; left: number; place?: number; lap?: number } | null, now: { phase: string; left: number; place?: number; lap?: number; of?: number } | null): Cue[] {
  if (!before || !now) return [];
  if (before.phase === "countdown" && now.phase === "countdown") {
    if (before.left > 10 && now.left <= 10) return [{ say: "Race starts in 10 seconds." }];
    const cues: Cue[] = [];
    for (const second of [3, 2, 1]) if (before.left > second && now.left <= second) cues.push({ beep: "tick" });
    return cues;
  }
  if (before.phase === "countdown" && now.phase === "racing") return [{ beep: "go" }, { say: "Go!" }];
  if (before.place === undefined && now.place !== undefined) return [{ say: now.place > 0 ? `You finished ${ordinal(now.place)}.` : "You finished, not placed." }];
  // A race of laps: the bell, on to its last.
  if (now.phase === "racing" && now.of && now.lap === now.of && before.lap !== undefined && before.lap < now.of) return [{ say: "Last lap." }];
  return [];
}
