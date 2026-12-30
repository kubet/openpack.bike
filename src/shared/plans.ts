// Training plans: a few weeks of workouts that build, as coaches build them. Three loading weeks get
// a little harder each (more time at the work's intensity, not more intensity), the fourth is easier
// so the body takes the work in, and the last ends with a ramp test, whose FTP the next plan starts
// from. Most of the riding is easy and steady; the hard sessions are few and short (the polarized
// and sweet-spot schools agree on that much). Each session is made from the rider's FTP on the day
// (targets are shares of it), so a plan follows the rider as they get fitter.
import { FTP_TESTS, RAMP_TEST_ID, rampTest, type Workout, type WorkoutStep } from "./workout";

export type PlanId = "base" | "ftp" | "short";
export interface PlanTemplate { id: PlanId; name: string; about: string; weeks: number; perWeek: number }

export const PLANS: readonly PlanTemplate[] = [
  { id: "base", name: "Get fit", about: "6 weeks, 3 rides a week, mostly steady: endurance that grows, one tempo ride. For riders new to training.", weeks: 6, perWeek: 3 },
  { id: "ftp", name: "FTP builder", about: "6 weeks, 4 rides a week: sweet spot and threshold that grow, two steady rides, an easier fourth week, a ramp test to finish.", weeks: 6, perWeek: 4 },
  { id: "short", name: "Short on time", about: "4 weeks, 3 rides of under an hour: intervals that do more in less, a ramp test to finish.", weeks: 4, perWeek: 3 },
];

const steady = (minutes: number, share: number): WorkoutStep => ({ duration: Math.round(minutes * 60), from: share, to: share });
const ramp = (minutes: number, from: number, to: number): WorkoutStep => ({ duration: Math.round(minutes * 60), from, to });
const repeat = (n: number, ...steps: WorkoutStep[]) => Array.from({ length: n }, () => steps).flat();
/** Warm up to `to`, the work, cool down. */
const session = (to: number, work: WorkoutStep[]): WorkoutStep[] => [ramp(10, .45, to), ...work, ramp(6, .6, .45)];

/** n blocks of `minutes` at `share`, with `rest` minutes easy between (none after the last). */
function blocks(n: number, minutes: number, share: number, rest: number): WorkoutStep[] {
  return repeat(n, steady(minutes, share), steady(rest, .55)).slice(0, -1);
}

type Session = { name: string; description: string; steps: WorkoutStep[] } | "ramp";
const endurance = (minutes: number, share = .67): Session => ({ name: `Endurance ${minutes}`, description: "Steady zone 2: the base the hard days stand on.", steps: [ramp(6, .45, share), steady(minutes - 10, share), ramp(4, share, .45)] });
const recovery = (minutes = 30): Session => ({ name: `Recovery ${minutes}`, description: "Easy spinning: this week the body takes in the last three.", steps: [steady(minutes, .5)] });
const intervals = (label: string, about: string, n: number, minutes: number, share: number, rest: number): Session =>
  ({ name: `${label} ${n} × ${minutes}`, description: about, steps: session(Math.min(.8, share - .1), blocks(n, minutes, share, rest)) });
const sweetSpot = (n: number, m: number) => intervals("Sweet spot", "Blocks at 90 % of FTP: hard enough to build, easy enough to repeat.", n, m, .9, Math.max(3, Math.round(m / 3)));
const threshold = (n: number, m: number) => intervals("Threshold", "Blocks just under FTP: the power you can hold for an hour.", n, m, .97, Math.max(4, Math.round(m / 2)));
const tempo = (n: number, m: number) => intervals("Tempo", "Steady blocks at 80 % of FTP: comfortably hard.", n, m, .8, 4);
const vo2 = (n: number, m: number) => intervals("VO₂ max", "Short hard efforts at 118 % of FTP, as much rest as work.", n, m, 1.18, m);

/** Each plan's sessions, week by week (a row a week, its rides in the order to ride them). */
const SCHEDULE: Record<PlanId, Session[][]> = {
  base: [
    [endurance(40), tempo(2, 8), endurance(60, .65)],
    [endurance(45), tempo(2, 10), endurance(70, .65)],
    [endurance(50), tempo(2, 12), endurance(80, .65)],
    [endurance(30), recovery(), endurance(45, .65)],
    [endurance(55), tempo(3, 10), endurance(90, .65)],
    [endurance(40), "ramp", endurance(60, .65)],
  ],
  ftp: [
    [sweetSpot(3, 10), endurance(60), threshold(2, 10), endurance(75, .65)],
    [sweetSpot(3, 12), endurance(60), threshold(2, 12), endurance(90, .65)],
    [sweetSpot(2, 20), endurance(75), threshold(2, 15), endurance(105, .65)],
    [sweetSpot(2, 10), endurance(45), recovery(), endurance(60, .65)],
    [sweetSpot(3, 15), endurance(75), threshold(2, 20), endurance(105, .65)],
    [endurance(45), "ramp", recovery(), endurance(60, .65)],
  ],
  short: [
    [vo2(5, 3), sweetSpot(2, 10), threshold(3, 8)],
    [vo2(6, 3), sweetSpot(2, 12), threshold(3, 9)],
    [vo2(5, 4), sweetSpot(3, 10), threshold(3, 10)],
    [endurance(45), "ramp", recovery()],
  ],
};

const ID = /^plan-(base|ftp|short)-w(\d{1,2})-(\d)$/;

/** A plan session's id: `plan-ftp-w3-2` (the plan, its week, the ride in it, from 1). */
export const planSessionId = (plan: PlanId, week: number, n: number) => `plan-${plan}-w${week}-${n}`;

/** A plan's week (from 1): its sessions' ids, in order; none past its end. */
export function planWeek(plan: PlanId, week: number): string[] {
  return (SCHEDULE[plan][week - 1] ?? []).map((_, i) => planSessionId(plan, week, i + 1));
}

/** Whether `id` names a plan session. */
export const isPlanSession = (id: unknown): id is string => typeof id === "string" && !!readSession(id);

function readSession(id: string): { plan: PlanId; week: number; n: number; session: Session } | null {
  const m = ID.exec(id);
  if (!m) return null;
  const plan = m[1] as PlanId, week = Number(m[2]), n = Number(m[3]), session = SCHEDULE[plan][week - 1]?.[n - 1];
  return session ? { plan, week, n, session } : null;
}

/** The ramp test, on its own or as a plan's session: its best minute sets a new FTP. */
export const isRampTest = (id: string | null | undefined) => id === RAMP_TEST_ID || (typeof id === "string" && readSession(id)?.session === "ramp");
/** The FTP test `id` rides (the ramp, on its own or a plan's, or the 20-minute): the window of
 *  measured power it takes its best of and the share of that that is the FTP; null for any other. */
export const ftpTestOf = (id: string | null | undefined) => isRampTest(id) ? FTP_TESTS[RAMP_TEST_ID] : id && Object.hasOwn(FTP_TESTS, id) ? FTP_TESTS[id] : null;

/** A plan session as a workout, from the rider's FTP (the ramp test's targets are in watts). */
export function planSession(id: string, ftp: number): Workout | null {
  const s = readSession(id);
  if (!s) return null;
  if (s.session === "ramp") { const test = rampTest(ftp); return { ...test, name: `Week ${s.week} · ${test.name}` }; }
  return { name: `Week ${s.week} · ${s.session.name}`, description: s.session.description, steps: s.session.steps };
}

/** Where a rider is in a plan started on `startedAt` (Unix ms, its first Monday): the week (from 1),
 *  or past its end. Weeks run Monday to Sunday, in the rider's own time. */
export function planWeekAt(plan: PlanId, startedAt: number, now = Date.now()): { week: number; over: boolean } {
  // Rounded: a day the clocks change on is 23 or 25 hours long.
  const days = Math.round((startOfDay(now) - startOfDay(startedAt)) / 86400000);
  const week = Math.max(1, Math.floor(days / 7) + 1), weeks = SCHEDULE[plan].length;
  return { week: Math.min(week, weeks), over: week > weeks };
}

/** The Monday a plan started today begins on (this week's, or the next when it is the weekend:
 *  a plan's first week shouldn't be two days long). */
export function planStart(now = Date.now()): number {
  const d = new Date(startOfDay(now)), dow = (d.getDay() + 6) % 7; // Monday 0 … Sunday 6
  d.setDate(d.getDate() - dow + (dow >= 5 ? 7 : 0));
  return d.getTime();
}

function startOfDay(t: number) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
