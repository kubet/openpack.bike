// What a ride starts with, chosen on the home page: the open road, a workout, a Work me out session
// (a time and a feel; the coach shapes it as it goes), a race, a private room for friends, or your
// best ride here as a ghost. It goes to the ride in its address (so a link
// can start one too), the ride applies it once it is connected and the world is shown, and then
// takes it out of the address, so a reload or a resumed ride doesn't start it again.
import { create } from "zustand";
import { RAMP_TEST_ID, builtIn } from "@shared/workout";
import { isPlanSession } from "@shared/plans";
import { readCoachId } from "@shared/coachPlan";
import { RACE_MAX_M, RACE_MIN_M, newGroupRoomCode } from "@shared/protocol";
import { distanceUnit, fmtDistance, fmtRaceDistance, M_PER_MI, distance as toDistance, type Units } from "./units";
import { raceDistanceLabel, wholeLaps } from "./raceStandings";

export type RideMode = "free" | "workout" | "coach" | "race" | "group" | "ghost";
export const RIDE_MODES: readonly { id: RideMode; label: string; start: string }[] = [
  { id: "free", label: "Free ride", start: "Start riding" },
  { id: "workout", label: "Workout", start: "Start workout" },
  { id: "coach", label: "Work me out", start: "Work me out" },
  { id: "race", label: "Race", start: "Start race" },
  { id: "group", label: "Group ride", start: "Start group ride" },
  { id: "ghost", label: "Ghost", start: "Race your best" },
];
/** `workout`: a built-in's id, the ramp test, or `planned-<id>` (intervals.icu); `coach`: a Work me
 *  out session (coach-<feel>-<minutes>), `wheel` ridden as Hold the wheel (wheelGame.ts); `raceM`:
 *  the race's length, `tt` a time trial (no one drafting); `together`: a group ride keeps everyone
 *  together. */
export interface RidePlan { mode: RideMode; workout?: string; coach?: string; wheel?: boolean; raceM?: number; tt?: boolean; together?: boolean }

const isMode = (v: unknown): v is RideMode => RIDE_MODES.some(m => m.id === v);
const isWorkout = (v: unknown): v is string => typeof v === "string" && (!!builtIn(v) || v === RAMP_TEST_ID || isPlanSession(v) || /^planned-[\w-]{1,64}$/.test(v));
const isCoach = (v: unknown): v is string => typeof v === "string" && !!readCoachId(v);
const isRaceM = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= RACE_MIN_M && v <= RACE_MAX_M;

/** The plan's part of a ride's address (free riding adds nothing). */
export function planParams(plan: RidePlan): Record<string, string> {
  switch (plan.mode) {
    case "workout": return isWorkout(plan.workout) ? { mode: "workout", workout: plan.workout } : {};
    case "coach": return isCoach(plan.coach) ? { mode: "coach", coach: plan.coach, ...(plan.wheel ? { wheel: "1" } : {}) } : {};
    case "race": return isRaceM(plan.raceM) ? { mode: "race", race: String(Math.round(plan.raceM)), ...(plan.tt ? { tt: "1" } : {}) } : {};
    case "group": return plan.together ? { mode: "group", together: "1" } : { mode: "group" };
    case "ghost": return { mode: "ghost" };
    default: return {};
  }
}
/** The plan in a ride's address, if it has a valid one. */
export function readPlan(search: string): RidePlan | null {
  const q = new URLSearchParams(search), mode = q.get("mode");
  if (!isMode(mode) || mode === "free") return null;
  if (mode === "workout") { const workout = q.get("workout"); return isWorkout(workout) ? { mode, workout } : null; }
  if (mode === "coach") { const coach = q.get("coach"); return isCoach(coach) ? { mode, coach, ...(q.get("wheel") === "1" ? { wheel: true } : {}) } : null; }
  if (mode === "race") { const raceM = Number(q.get("race")); return isRaceM(raceM) ? { mode, raceM, ...(q.get("tt") === "1" ? { tt: true } : {}) } : null; }
  if (mode === "group") return { mode, together: q.get("together") === "1" };
  return { mode };
}
/** The address with the plan taken out (the ride has started it). */
export function withoutPlan(search: string): string {
  const q = new URLSearchParams(search);
  for (const key of ["mode", "workout", "coach", "wheel", "race", "tt", "together"]) q.delete(key);
  const rest = q.toString();
  return rest ? `?${rest}` : "";
}

/** A race's lengths on a route, from a station on it. A loop is raced in laps (a race of laps ends
 *  where it began, every lap the same road), or over a round distance shorter than a lap; never a
 *  distance that ends part way round a later lap. A point-to-point route's finish comes first (the
 *  race the route is made for: a summit finish finishes on the summit), then round distances that
 *  fit the road left. Round distances are in the rider's units (2, 5, 10, 20 km or 1, 3, 5, 10 mi);
 *  at most RACE_OPTIONS, the longest lap counts left out first. */
export function raceDistances(length: number, closed: boolean, units: Units, at = 0): { m: number; label: string; chip: string }[] {
  const roadLeft = closed ? length - 1 : Math.floor(length - at) - 10;
  const laps = closed ? RACE_LAPS.map(n => ({ n, m: Math.round(n * length) })).filter(l => l.m >= RACE_MIN_M && l.m <= RACE_MAX_M) : [];
  const round = (units === "imperial" ? [1, 3, 5, 10].map(mi => Math.round(mi * M_PER_MI)) : [2000, 5000, 10000, 20000]).filter(m => m <= roadLeft).map(m => { const label = `${Math.round(toDistance(m, units))} ${distanceUnit(units)}`; return { m, label, chip: label }; });
  const finish = !closed && roadLeft >= RACE_MIN_M && roadLeft <= RACE_MAX_M ? [{ m: roadLeft, label: `To the finish · ${fmtRaceDistance(roadLeft, units)}`, chip: `To the finish · ${fmtRaceDistance(roadLeft, units)}` }] : [];
  while (laps.length > 2 && laps.length + round.length > RACE_OPTIONS) laps.pop();
  // (`chip`: the home page's, short: a lap's length said once, on the first; said as the race panel
  // says it, raceDistanceLabel.)
  return [...laps.map(l => { const n = `${l.n} ${l.n === 1 ? "lap" : "laps"}`, label = `${n} · ${raceDistanceLabel(l.m, length, true, units)}`; return { m: l.m, label, chip: l.n === 1 ? label : n }; }), ...finish, ...round];
}
/** The option a race kept or scheduled (`raceM`) is: the same metres, or the same whole laps (one
 *  kept when the route list's lengths were whole metres: 2 laps of Dune Rollers were 16,996 m, now
 *  16,997). */
export function raceOption<T extends { m: number }>(options: T[], raceM: number | undefined, length: number, closed: boolean): T | undefined {
  if (raceM === undefined) return undefined;
  const laps = wholeLaps(raceM, length, closed);
  return options.find(o => o.m === raceM) ?? (laps ? options.find(o => wholeLaps(o.m, length, closed) === laps) : undefined);
}
/** A loop's races in laps: these many (those a race may be); the choices at most RACE_OPTIONS. */
const RACE_LAPS = [1, 2, 3, 5, 10, 20], RACE_OPTIONS = 6;

/** The home page's choice, kept on this device for next time. */
const KEY = "op:rideMode";
function load(): RidePlan {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { mode: isMode(v.mode) ? v.mode : "free", ...(isWorkout(v.workout) ? { workout: v.workout } : {}), ...(isCoach(v.coach) ? { coach: v.coach } : {}), ...(v.wheel === true ? { wheel: true } : {}), ...(isRaceM(v.raceM) ? { raceM: v.raceM } : {}), ...(v.tt === true ? { tt: true } : {}), together: v.together === true };
  } catch { return { mode: "free" }; }
}
/** `room`: the group ride's private room, the same for this tab's visit, so an invite link copied
 *  before a trip to the profile still meets you there; `invitedFor`: the route whose link was copied
 *  last (the room is the code on that route: another route's is another room). */
export const useRidePlan = create<RidePlan & { room: string; invitedFor: string | null; setPlan(p: Partial<RidePlan>): void }>(set => ({
  ...load(),
  room: newGroupRoomCode(),
  invitedFor: null,
  setPlan: p => set(s => {
    const next = { ...s, ...p };
    try { localStorage.setItem(KEY, JSON.stringify({ mode: next.mode, workout: next.workout, coach: next.coach, raceM: next.raceM, tt: next.tt, together: next.together })); } catch { /* kept for this visit */ }
    return next;
  }),
}));
