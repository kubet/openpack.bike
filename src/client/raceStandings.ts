// A race's order as this rider sees it: finishers by time, then everyone else by how far they've
// come (their laps and station against where they started, from the room's snapshots). A started
// race is seen one category at a time: its people and the pack.
import type { RaceEntrant, RaceView } from "@shared/protocol";
import { fmtRaceDistance, type Units } from "./units";

/** `place` 0: in the order, but not placed (a time that isn't its category's kind of power). */
export interface Standing extends RaceEntrant { place: number; progress: number; me: boolean }
export type RaceCategoryKey = "trainer" | "kb";

/** The road left to this rider's finish line while they race in it (m); Infinity when they don't
 *  (no race, not in it, not started, or finished). `at`: their station and lap now. */
export function raceLeft(race: RaceView | null, myId: string | null, at: { s: number; lap: number } | null, trackLength: number, closed: boolean): number {
  const me = race?.phase === "racing" ? race.entrants.find(e => e.id === myId) : undefined;
  if (!race || !me || me.finishMs !== undefined || !at) return Infinity;
  return Math.max(0, race.distance - ((closed ? at.lap * trackLength : 0) + at.s - me.origin + me.offset));
}

/** A person's category (set at the start); bots ride in every category. */
export function categoryOf(e: RaceEntrant): RaceCategoryKey | null { return e.bot ? null : e.cat === "kb" ? "kb" : "trainer"; }
/** The categories a started race has people in, trainer first. */
export function raceCategories(race: RaceView): RaceCategoryKey[] {
  if (race.phase === "countdown") return [];
  const present = new Set(race.entrants.map(categoryOf));
  return (["trainer", "kb"] as const).filter(c => present.has(c));
}
/** A finished person is placed when their verdict is their category's: verified in the trainer
 *  category, unmeasured (keyboard power) in the keyboard one. */
function placed(e: RaceEntrant): boolean {
  return !e.verdict || e.verdict === (e.cat === "kb" ? "unmeasured" : "verified");
}

export function raceStandings(race: RaceView, where: (id: string) => { s: number; lap: number } | null, trackLength: number, closed: boolean, myId: string | null, category?: RaceCategoryKey): Standing[] {
  const field = category && race.phase !== "countdown" ? race.entrants.filter(e => e.bot || categoryOf(e) === category) : race.entrants;
  const rows = field.map(e => {
    const at = where(e.id);
    const progress = e.finishMs !== undefined ? race.distance : at ? (closed ? at.lap * trackLength : 0) + at.s - e.origin + e.offset : -Infinity;
    return { ...e, progress: race.phase === "countdown" ? 0 : Math.min(race.distance, progress), me: e.id === myId, place: 0 };
  });
  rows.sort((a, b) => a.finishMs !== undefined || b.finishMs !== undefined
    ? (a.finishMs ?? Infinity) - (b.finishMs ?? Infinity)
    : b.progress - a.progress);
  // Placed: a finisher whose power is their category's; while it runs, everyone out there by the
  // road covered; done, no one who didn't finish (DNF: never judged, so never placed).
  let place = 0;
  for (const r of rows) r.place = placed(r) && !(race.phase === "done" && r.finishMs === undefined) ? ++place : 0;
  return rows;
}

/** 1st, 2nd, 3rd, 4th… */
/** How many whole laps of a loop a race is (ridePlan.ts offers them), 0 for any other race. Raced
 *  to the metre; one chosen when the route list's lengths were whole metres is n of those: half a
 *  metre a lap either way. */
export function wholeLaps(distance: number, trackLength: number, closed: boolean): number {
  if (!closed || !(trackLength > 0)) return 0;
  const of = Math.round(distance / trackLength);
  return of >= 1 && Math.abs(distance - of * trackLength) <= .5 * of + .5 ? of : 0;
}
/** A race of two or more whole laps: how many, and the one `progress` metres in is on. Null for any other race. */
export function raceLap(distance: number, trackLength: number, closed: boolean, progress = 0): { lap: number; of: number } | null {
  const of = wholeLaps(distance, trackLength, closed);
  if (of < 2) return null;
  return { lap: Math.min(of, Math.max(1, Math.floor(progress / trackLength) + 1)), of };
}
/** A race's length as said everywhere (its chips, panel, summary, scheduled race): a race of whole
 *  laps from its laps (raced to the metre, a lap of 24,249.75 m read 24.3 km beside the route's
 *  24.2), any other its own. */
export function raceDistanceLabel(distance: number, trackLength: number, closed: boolean, units: Units): string {
  const of = wholeLaps(distance, trackLength, closed);
  return fmtRaceDistance(of ? of * trackLength : distance, units);
}

export function ordinal(n: number): string {
  const tens = n % 100, ones = n % 10;
  return `${n}${tens >= 11 && tens <= 13 ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th"}`;
}

/** A finish time, in whole tenths cut (as race clocks do): m:ss.s, or h:mm:ss from the first hour. */
export function raceTime(ms: number): string {
  const tenths = Math.floor(ms / 100), h = Math.floor(tenths / 36000), m = Math.floor(tenths / 600) % 60, s = Math.floor(tenths / 10) % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}.${tenths % 10}`;
}

/** How a race went, in words: "4th of 6 on the keyboard", or "not placed". */
export function racePlace(r: { place: number; of: number; category: RaceCategoryKey }): string {
  return r.place > 0 ? `${ordinal(r.place)} of ${r.of}${r.category === "kb" ? " on the keyboard" : ""}` : "not placed";
}
