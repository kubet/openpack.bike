// The companion's pick for today: one Work me out session (feel and length) and the one line that
// says why, from the rides logged here and on the rider's account (world/rideLog.ts, GET /me/today),
// on measured power only (keyboard watts are play). It proposes and the rider decides: the home page
// preselects the pick and writes its line in the mode's own note; a chip changed, the line goes.
// Pure: code makes the pick and every number in the line.
//
// The rules follow the evidence review of 2026-10-04 (research/today-science.md, 132 sources), in its
// order: a return after days off and a cold start first, then the vetoes on a quality session (Hard,
// All out), then the pick and its length. What the rides here can't tell (illness, overnight heart
// rate variability, sleep) waits for the inputs that can.
//  - The rider's own word: flat legs today vetoes a quality session (Steady instead); flat on 3 of
//    the last 5 days, a short Steady. Subjective measures tracked training load with "superior
//    sensitivity and consistency" to objective ones (Saw et al. 2016, 56 studies); fatigue and
//    readiness ratings picked out 78 % of amateurs struggling on a multi-day ride. Only ever down.
//  - 48 h between quality sessions: cardiac-autonomic recovery takes ≥ 48 h after high-intensity
//    work (Stanley 2013), and dense interval blocks blunt the gains.
//  - At most 2 quality sessions in 7 days without readiness data (elite practice 1-3 a week; the
//    trials that worked used 2-3; HRV-guided groups did as well on fewer).
//  - Hard is the default quality day (HIIT the most time-efficient for VO2max: strong evidence);
//    All out at most once a week, after a Hard that week, never on a return from days off.
//  - Days off: up to 3 change nothing; 4-7, no All out; 8-14, a Steady ride first; over 14, two
//    (VO2max -4 % and heart rate +11 bpm at the same pace after 14 days off: Houmard 1992).
//  - No history: a Steady 30 calibration ride, and a second before intervals.
// The line names the rule, never a mechanism the data can't show ("recovered", "form"). Its pattern
// (research/today-surface.md): counted facts from the rides, then the pick in the chips' own words
// ("Steady 30 today"), so the line can't describe another session than the chips hold. The spacing
// rules are read at noon today: the pick holds all day, on every device, until a new ride is saved.
import type { CoachGoal, CoachMinutes } from "@shared/coachPlan";
import { readCoachId } from "@shared/coachPlan";
import { dayKey } from "./todayPickState";
import type { LoggedRide } from "./world/rideLog";

export interface TodayPick { goal: CoachGoal; minutes: CoachMinutes; reason: string }

/** A ride counts toward the pick when at least half of it was on measured power. */
const MEASURED = .5;
/** A ride is a quality session at this intensity factor (NP over FTP) or more, held 20 minutes. */
export const HARD_IF = .85, HARD_MIN_S = 20 * 60;
/** Hours between quality sessions; quality sessions a week before the pick goes steady. */
export const RECOVER_H = 48, QUALITY_PER_WEEK = 2;

const DAY = 864e5, HOUR = 36e5;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Kind = "allout" | "hard" | "steady";
/** Of a Work me out session, the share ridden for it to count as its goal (left early, it is a
 *  ride like any other: hard by its power or not). */
const COACH_RIDDEN = .75;
/** What a ride was: a Work me out session by its goal (ridden most of the way; "until I stop" at
 *  20 minutes), else hard at HARD_IF for 20 minutes. */
export function kindOf(r: LoggedRide, ftpNow: number): Kind {
  const coach = readCoachId(r.session);
  if (coach && r.time >= (coach.minutes ? COACH_RIDDEN * coach.minutes * 60 : HARD_MIN_S)) return coach.goal;
  const ftp = r.ftp || ftpNow;
  return r.np && ftp > 0 && r.np / ftp >= HARD_IF && r.time >= HARD_MIN_S ? "hard" : "steady";
}

/** The length the rider rides: their usual Work me out length, else their usual ride's, else 30. */
function usualMinutes(rides: readonly LoggedRide[]): CoachMinutes {
  const coached = rides.map(r => readCoachId(r.session)?.minutes).filter((m): m is CoachMinutes => !!m);
  const pool = coached.length ? coached : rides.map(r => ([20, 30, 45, 60] as const).reduce((a, b) => Math.abs(b - r.time / 60) < Math.abs(a - r.time / 60) ? b : a));
  if (!pool.length) return 30;
  const counts = new Map<CoachMinutes, number>();
  for (const m of pool.slice(0, 8)) counts.set(m, (counts.get(m) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}
const clampMinutes = (m: CoachMinutes, lo: number, hi: number) => ([20, 30, 45, 60] as const).find(x => x >= Math.max(lo, Math.min(hi, m || 60))) ?? 60;

const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** "Yesterday's Hard 45", "Tuesday's hard ride": a quality ride, and when. */
function named(r: LoggedRide, kind: Kind, now: number): string {
  const coach = readCoachId(r.session), what = coach ? `${kind === "allout" ? "All out" : "Hard"}${coach.minutes ? ` ${coach.minutes}` : ""}` : "hard ride";
  const days = Math.round((startOfDay(now) - startOfDay(r.at)) / DAY);
  return `${days === 0 ? "Today" : days === 1 ? "Yesterday" : WEEKDAYS[new Date(r.at).getDay()]}'s ${what}`;
}

/** Days of the last 5 marked flat before the pick goes to a short steady ride. */
export const FLAT_OF_5 = 3;

/** Today's pick from the rides (any order) and the rider's FTP; `strap`: a heart-rate strap is
 *  paired (All out rides by the heart, so it needs one). `ahead` 1: tomorrow's, as the ride summary
 *  says it (the same rides at tomorrow's noon; the line's days named from today). `flatDays`: the
 *  days (local, YYYY-MM-DD) the rider said their legs were flat. */
export function todayPick(rides: readonly LoggedRide[], now: number, ftp: number, strap = false, ahead: 0 | 1 = 0, flatDays: readonly string[] = []): TodayPick {
  const base = ruledPick(rides, now, ftp, strap, ahead);
  const on = pickDay(now, ahead);
  if (!flatDays.includes(dayKey(on))) return base;
  // The rider's word: no quality session today; flat again and again, a short steady ride.
  const noon = startOfDay(on) + 12 * HOUR, flat = Array.from({ length: 5 }, (_, i) => dayKey(noon - i * DAY)).filter(d => flatDays.includes(d)).length;
  if (flat >= FLAT_OF_5) return { goal: "steady", minutes: 20, reason: `Flat legs ${flat} of the last 5 days: Steady 20 ${ahead ? "tomorrow" : "today"}.` };
  if (base.goal === "steady") return base;
  const minutes = clampMinutes(usualMinutes(rides.filter(r => (r.measured ?? 0) >= MEASURED && r.at <= now)), 20, 30);
  return { goal: "steady", minutes, reason: `Flat legs today: Steady ${minutes} ${ahead ? "tomorrow" : "today"}, no hard session.` };
}

/** The moment the pick is for: now, or tomorrow at noon by the calendar (24 h on misses a day
 *  around a clock change). */
const pickDay = (now: number, ahead: 0 | 1) => { if (!ahead) return now; const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12).getTime(); };

function ruledPick(rides: readonly LoggedRide[], now: number, ftp: number, strap: boolean, ahead: 0 | 1): TodayPick {
  const measured = rides.filter(r => (r.measured ?? 0) >= MEASURED && r.at <= now).sort((a, b) => b.at - a.at);
  const on = pickDay(now, ahead), usual = usualMinutes(measured), noon = startOfDay(on) + 12 * HOUR, day = ahead ? "tomorrow" : "today";
  /** Calendar days from a ride to the day picked for (rules), and to today (the line's words). */
  const daysTo = (r: LoggedRide) => Math.round((startOfDay(on) - startOfDay(r.at)) / DAY), ago = (r: LoggedRide) => Math.round((startOfDay(now) - startOfDay(r.at)) / DAY);
  const pick = (goal: CoachGoal, minutes: CoachMinutes, facts: string, after = ` ${day}`) =>
    ({ goal, minutes, reason: `${facts}: ${goal === "allout" ? "All out" : goal === "hard" ? "Hard" : "Steady"} ${minutes}${after}.` });
  // Cold start: a calibration ride, and a second before intervals.
  if (measured.length < 2) return measured.length ? pick("steady", 30, "One ride logged so far", ` ${day}, then Hard`) : pick("steady", 30, "No rides logged yet", ` ${day}, to calibrate`);
  const last = measured[0], daysOff = daysTo(last);
  // Back from days off: steady first (two rides after more than two weeks).
  if (daysOff > 14) return pick("steady", 30, `${ago(last)} days since your last ride`, ", twice before Hard");
  if (daysOff >= 8) return pick("steady", clampMinutes(usual, 30, 45), `${ago(last)} days since your last ride`, " to come back in");
  const gap = Math.round((startOfDay(last.at) - startOfDay(measured[1].at)) / DAY);
  if (gap > 14 && (measured.length < 3 || (measured[1].at - measured[2].at) / DAY <= 14)) return pick("steady", 30, `Back after ${gap} days`, " once more before Hard");
  const kinds = measured.map(r => kindOf(r, ftp)), quality = measured.filter((_, i) => kinds[i] !== "steady");
  const lastQuality = quality[0], lastKind = lastQuality ? kindOf(lastQuality, ftp) : null;
  // 48 h between quality sessions; the day after one, a shorter steady ride.
  if (lastQuality && noon - lastQuality.at < RECOVER_H * HOUR) return pick("steady", clampMinutes(usual, 20, 30), named(lastQuality, lastKind!, now), ` ${day}, 48 h between hard days`);
  const week = measured.filter((r, i) => kinds[i] !== "steady" && noon - r.at < 7 * DAY);
  if (week.length >= QUALITY_PER_WEEK) return pick("steady", usual, `${week.length} hard sessions in 7 days`);
  // All out once a week at most: after a Hard this week, not on a return, with a strap.
  const allOutThisWeek = measured.some((r, i) => kinds[i] === "allout" && noon - r.at < 7 * DAY);
  if (strap && daysOff <= 3 && week.length === 1 && kindOf(week[0], ftp) === "hard" && !allOutThisWeek && readCoachId(week[0].session))
    return pick("allout", clampMinutes(usual, 30, 45), `${named(week[0], "hard", now)}, ${ago(week[0])} days ago`);
  return pick("hard", usual, lastQuality ? `${named(lastQuality, lastKind!, now)} was ${ago(lastQuality)} days ago` : "No hard session in your recent rides");
}

/** The rides the pick reads: this device's log, and an account's rides from every device (their
 *  NP and measured share from the analysis); one ride logged both ways (the same ride id, or for an
 *  entry with none, ending within 10 minutes) counted once, the account's numbers kept with the
 *  session either knew. */
export function mergeRides(local: readonly LoggedRide[], account: readonly { id?: string; at: number; time: number; np?: number; ftp?: number; measured: number; session?: string }[]): LoggedRide[] {
  const out: LoggedRide[] = [...local];
  for (const a of account) {
    const byId = a.id ? out.findIndex(r => r.id === a.id) : -1;
    const same = byId >= 0 ? byId : out.findIndex(r => (!r.id || !a.id) && Math.abs(r.at - a.at) < 10 * 60e3);
    const entry: LoggedRide = { ...(a.id ? { id: a.id } : {}), at: a.at, route: "", title: "", distance: 0, time: a.time, climb: 0, power: 0, laps: 0, np: a.np, ftp: a.ftp, measured: a.measured, session: a.session };
    if (same < 0) out.push(entry);
    else out[same] = { ...out[same], np: a.np ?? out[same].np, ftp: a.ftp ?? out[same].ftp, measured: Math.max(a.measured, out[same].measured ?? 0), session: a.session || out[same].session };
  }
  return out.sort((a, b) => b.at - a.at);
}
