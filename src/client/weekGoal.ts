// The weekly goal (hours a week, the rider's own, kept with the account): this week's riding against
// it. The riding is the account's pedalled rides (GET /me's week: a trainer, a power meter or
// outdoors; the keyboard's don't count), from Monday in the rider's own time.
import type { Ridden } from "./account";

/** Hours a week a goal can be: half-hour steps. */
export const GOAL_MIN_H = 1, GOAL_MAX_H = 30;
/** The goals offered as chips. */
export const GOAL_CHOICES = [2, 3, 4, 6, 8, 10] as const;

/** A goal as kept (hours), or null for none. */
export function cleanGoal(h: unknown): number | null {
  const v = Number(h);
  return h !== null && h !== "" && Number.isFinite(v) && v >= GOAL_MIN_H && v <= GOAL_MAX_H ? Math.round(v * 2) / 2 : null;
}

/** Monday 00:00 of this week, in the rider's own time. */
export function weekStart(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (d.getDay() + 6) % 7);
  return d.getTime();
}

/** This week's pedalled rides: how many, and their seconds. */
export function weekRides(week: Ridden[] | undefined, now = Date.now()): { rides: number; s: number } {
  const from = weekStart(now), these = (week ?? []).filter(r => r.at >= from);
  return { rides: these.length, s: these.reduce((t, r) => t + Math.max(0, r.s), 0) };
}

/** Seconds pedalled this week. */
export function weekRidden(week: Ridden[] | undefined, now = Date.now()): number {
  return weekRides(week, now).s;
}

/** A time in hours and minutes: "2 h 10", "4 h", "45 min". */
export function hoursText(s: number): string {
  const m = Math.round(s / 60), h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} h${r ? ` ${String(r).padStart(2, "0")}` : ""}` : `${m} min`;
}

/** The week against its goal: "2 h 10 of 4 h · 1 h 50 to go" ("4 h to go" before a ride), or met. */
export function weekLine(riddenS: number, goalH: number): string {
  const left = goalH * 3600 - riddenS;
  if (left <= 30) return `Goal met ✓ · ${hoursText(riddenS)} of ${goalH} h`;
  return riddenS < 60 ? `${hoursText(left)} to go` : `${hoursText(riddenS)} of ${goalH} h · ${hoursText(left)} to go`;
}

/** The home ticker's line for the week (null: nothing to say): the goal, or the hours pedalled, and
 *  a streak of two weeks or more. */
export function weekTicker(riddenS: number, goalH: number | null, streakWeeks = 0): string | null {
  const streak = streakWeeks >= 2 ? ` · ${streakWeeks}-week streak` : "";
  const line = goalH ? weekLine(riddenS, goalH) : riddenS >= 60 ? `${hoursText(riddenS)} this week` : null;
  return line ? `${line}${streak}`.toUpperCase() : null;
}
