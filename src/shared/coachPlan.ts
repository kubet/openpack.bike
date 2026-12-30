// Work me out: a session the rider asks for by time and feel, which the coach (client/coach.ts)
// then shapes to them as it goes. The plan is a workout: blocks of effort as a share of FTP, each
// with the heart rate it should bring (a share of maximum heart rate) for the coach to steer by.
//
// The shapes follow the training research: a gradual warm-up with short openers before hard work;
// Steady is endurance riding (about 75 % of FTP, heart rate 70-80 % of max) lifted by a minute of
// tempo every block, so it never goes flat; Hard is VO2max work, three-minute intervals at about
// 108 % of FTP with two easy minutes between (Rønnestad, Seiler: heart rate to 85-92 % of max);
// All out is a pyramid of efforts, short and sharp to long and back, ending in 30 s of everything;
// "until you stop" rides sets of Hard intervals with recovery between, up to the workout limit.
import type { Workout, WorkoutStep } from "./workout";

export type CoachGoal = "steady" | "hard" | "allout";
export const COACH_GOALS: readonly { id: CoachGoal; label: string; about: string }[] = [
  { id: "steady", label: "Steady", about: "Endurance with a lift every few minutes: long, comfortable, honest." },
  { id: "hard", label: "Hard", about: "Three-minute efforts above threshold with easy minutes between." },
  { id: "allout", label: "All out", about: "Efforts from 1 to 4 minutes and back, then everything you have left." },
];
/** Session lengths (minutes); 0: until you stop. */
export const COACH_MINUTES = [20, 30, 45, 60, 0] as const;
export type CoachMinutes = typeof COACH_MINUTES[number];

/** A step of a coached session: what it is called, the heart rate it should bring, and whether it
 *  is an effort (`work`) or a recovery (`rest`: the coach may let it run on while the heart is high). */
export interface CoachStep extends WorkoutStep { label: string; work?: true; rest?: true; hr?: [number, number] }
export interface CoachWorkout extends Workout { steps: CoachStep[]; goal: CoachGoal; minutes: CoachMinutes }

export const COACH_PREFIX = "coach-";
/** The id a session goes by in a ride's address: coach-<goal>-<minutes>. */
export const coachId = (goal: CoachGoal, minutes: CoachMinutes) => `${COACH_PREFIX}${goal}-${minutes}`;
export function readCoachId(id: string | null | undefined): { goal: CoachGoal; minutes: CoachMinutes } | null {
  const m = /^coach-(steady|hard|allout)-(\d+)$/.exec(id ?? "");
  const minutes = m ? Number(m[2]) as CoachMinutes : null;
  return m && COACH_MINUTES.includes(minutes!) ? { goal: m[1] as CoachGoal, minutes: minutes! } : null;
}

/** The longest a session runs ("until you stop" included). */
const ENDLESS_S = 4 * 3600;

// Recoveries ("Recover", "Easy") are marked as such: their names change ("Set 2 · Recover"), the mark doesn't.
const block = (label: string, seconds: number, from: number, to = from, extra: Partial<CoachStep> = {}): CoachStep => ({ label, duration: Math.round(seconds), from, to, ...(label === "Recover" || label === "Easy" ? { rest: true as const } : {}), ...extra });

function warmUp(minutes: CoachMinutes, openers: boolean): CoachStep[] {
  const short = minutes === 20;
  return [
    block("Warm up", short ? 180 : 240, .5, .7, { hr: [.55, .72] }),
    ...(openers ? [block("Opener", 20, 1.05, 1.05, { hr: [.65, .85] }), block("Easy", 40, .55), block("Opener", 20, 1.1, 1.1, { hr: [.65, .88] }), block("Easy", 40, .55)] : [block("Settle in", short ? 60 : 120, .7, .72)]),
  ];
}
const coolDown = (minutes: CoachMinutes) => [block("Cool down", minutes === 20 ? 150 : 240, .6, .45)];

/** The main part of a session in `seconds`. */
function main(goal: CoachGoal, seconds: number): CoachStep[] {
  const out: CoachStep[] = [];
  let left = seconds;
  const push = (step: CoachStep) => { if (step.duration > 0) { out.push(step); left -= step.duration; } };
  if (goal === "steady") {
    while (left >= 60) {
      push(block("Endurance", Math.min(420, Math.max(0, left - 60)), .75, .75, { hr: [.7, .8] }));
      if (left >= 60) push(block("Lift", 60, .92, .92, { work: true, hr: [.75, .86] }));
    }
    if (left > 0) push(block("Endurance", left, .75, .75, { hr: [.7, .8] }));
  } else if (goal === "hard") {
    let n = 1;
    while (left >= 300) { push(block(`Interval ${n++}`, 180, 1.08, 1.08, { work: true, hr: [.85, .92] })); push(block("Recover", 120, .55, .55, { hr: [.6, .75] })); }
    if (left > 0) push(block("Tempo", left, .82, .82, { hr: [.75, .85] }));
  } else {
    // Pyramids of efforts (minutes 1-2-3-4-3-2-1, or 1-2-3-2-1, or 1-2-1 when time is short) at
    // 120 → 102 → 120 %, rests half the effort (a minute at least); a second one after 4 easy minutes
    // when the time allows; then 30 s of everything.
    const share: Record<number, number> = { 60: 1.2, 120: 1.12, 180: 1.06, 240: 1.02 };
    const pyramids = [[60, 120, 180, 240, 180, 120, 60], [60, 120, 180, 120, 60], [60, 120, 60]];
    const span = (p: number[]) => p.reduce((t, e) => t + e + Math.max(60, e / 2), 0);
    let budget = seconds - 120, first = true;
    for (;;) {
      const fits = pyramids.find(p => span(p) + (first ? 0 : 240) <= budget);
      if (!fits) break;
      if (!first) push(block("Easy", 240, .55, .55, { hr: [.6, .75] }));
      for (const e of fits) { push(block(`${e / 60} min effort`, e, share[e], share[e], { work: true, hr: [.86, .95] })); push(block("Recover", Math.max(60, e / 2), .5, .5, { hr: [.6, .78] })); }
      budget -= span(fits) + (first ? 0 : 240); first = false;
    }
    if (left - 120 >= 120) push(block("Tempo", left - 120, .8, .8, { hr: [.75, .85] }));
    push(block("Everything", 30, 1.5, 1.5, { work: true, hr: [.88, 1] }));
    push(block("Recover", Math.max(60, left), .5, .5));
  }
  return out;
}

/** The session for a feel and a time (0: until you stop: sets of intervals with recovery between). */
export function coachWorkout(goal: CoachGoal, minutes: CoachMinutes): CoachWorkout {
  const name = `Work me out · ${COACH_GOALS.find(g => g.id === goal)!.label} · ${minutes ? `${minutes} min` : "until you stop"}`;
  const warm = warmUp(minutes, goal !== "steady");
  if (!minutes) {
    const steps = [...warm];
    let total = steps.reduce((t, s) => t + s.duration, 0), set = 1;
    while (total < ENDLESS_S - 1500) {
      for (const s of main(goal === "steady" ? "steady" : "hard", goal === "steady" ? 1200 : 1500)) steps.push({ ...s, label: goal === "steady" ? s.label : `Set ${set} · ${s.label}` });
      steps.push(block("Easy", 240, .6, .6, { hr: [.6, .72] }));
      total = steps.reduce((t, s) => t + s.duration, 0); set++;
    }
    return { name, goal, minutes, steps };
  }
  const cool = coolDown(minutes), fixed = [...warm, ...cool].reduce((t, s) => t + s.duration, 0);
  return { name, goal, minutes, steps: [...warm, ...main(goal, minutes * 60 - fixed), ...cool] };
}
