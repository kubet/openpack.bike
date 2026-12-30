// The route list: what riders read, and in what order. Names are a file's own (a GPX track's name,
// a readable file name) or the day ridden, never an id a device or site gave the file
// ("UW258GF…", a UUID, "route_<hash>", an activity number). Your routes come first, newest first;
// then the open road: routes with people on them now, the ones you ride most, short loops before
// long tours.
import { FT_PER_M, M_PER_MI, fmtClimb, fmtDistance, type Units } from "../units";
import { ghostRaces } from "./savedRides";

/** A title as a person would write it, or null when it's an id (or nothing). */
export function readableTitle(raw: string | null | undefined): string | null {
  const t = (raw ?? "").replace(/\.(gpx|fit|tcx)$/i, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  const ids = [
    /^(?=.*\d)(?=.*[a-z])[a-z\d]{12,}$/i, // letters and digits run together: a device's or site's id
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i, // a UUID
    /^[\da-f]{16,}$/i, // a hash
    /^\d{5,}$/, // an activity number
    /^route [\da-f]{16,}$/i, // one of ours (route_<hash>)
  ];
  return ids.some(r => r.test(t)) ? null : t.slice(0, 80);
}

/** An imported file's route name: the GPX track's own name, else the file's, else the day ridden. */
export function importedRouteName(fileName: string, trackName?: string, firstTime?: number): string {
  const named = readableTitle(trackName) ?? readableTitle(fileName.replace(/\.(gpx|fit|tcx)$/i, "").replace(/-/g, " "));
  if (named) return named;
  if (firstTime && Number.isFinite(firstTime)) return `Ride of ${new Date(firstTime).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
  return "Imported route";
}

export interface ListedRoute { name: string; title: string; length: number; saved?: true; source?: "real" | "stylized" | "loop" }

/** The title shown: its own, or (saved before names were checked) its kind and length. */
export function routeTitle(r: ListedRoute, units: Units): string {
  const own = readableTitle(r.title);
  if (own) return own;
  const kind = r.source === "real" ? "Real-world ride" : r.source === "stylized" ? "Imported ride" : r.source === "loop" ? "Your loop" : "Your route";
  return `${kind} · ${fmtDistance(r.length, units, r.length < 10_000 ? 1 : 0)}`;
}

/** A loaded route's title (the ride's screens, its log, its saved copy). */
/** A route's weather in the word the home and the loading screen both show (sunny is clear sky,
 *  sunset the golden hour). */
export function weatherLabel(w: string | undefined): string {
  switch (w) {
    case "sunset": return "GOLDEN HR";
    case "sunny": return "CLEAR";
    default: return w ? w.toUpperCase() : "—";
  }
}

export function mapTitle(map: { length: number; meta: { name: string; routeId?: string; realWorld?: unknown; imported?: unknown } }, units: Units): string {
  if (!map.meta.routeId) return map.meta.name; // a catalog route: named by us
  return routeTitle({ name: map.meta.routeId, title: map.meta.name, length: map.length, saved: true, source: map.meta.realWorld ? "real" : map.meta.imported ? "stylized" : "loop" }, units);
}

/** Your routes (as kept: newest first) and the open road, ordered: riders on it now, then how often
 *  you ride it, then shortest first (a quick loop before a day-long tour). */
export function orderRoutes<T extends ListedRoute>(routes: T[], riders: ReadonlyMap<string, number>, ridden: ReadonlyMap<string, number>): { yours: T[]; open: T[] } {
  const yours = routes.filter(r => r.saved), open = routes.filter(r => !r.saved);
  open.sort((a, b) => (riders.get(b.name) ?? 0) - (riders.get(a.name) ?? 0) || (ridden.get(b.name) ?? 0) - (ridden.get(a.name) ?? 0) || a.length - b.length);
  return { yours, open };
}

/** A route's numbers as listed (routeStats): metres up, the steepest 100 m, the steepest 500 m up and down (%). */
export interface RouteGrades { length: number; climb?: number; maxGrade?: number; climbGrade?: number; descentGrade?: number }

/** A road for training (a workout, Work me out): one where the grade doesn't decide the effort.
 *  The session sets the watts; a road that fights them breaks it whichever way it's ridden: in ERG
 *  the screen shows a climb the legs don't feel while the speed crawls or races, chasing the
 *  targets on a trainer without ERG the climb forces the watts up (or the descent lets them fall
 *  away), and the coach's wind would have to blow a gale to cancel it. Worked for an 85 kg rider and
 *  bike on Zwift's gears, a recovery of 75 W (half a 150 W FTP), with 10 % to spare:
 *  - climbs to 3.5 % over 500 m: in the easiest gear (0.75) at 75 rpm that recovery still rides (68 W);
 *  - descents to 5 % over 500 m: the hardest gear (5.49) still loads it under 85 rpm;
 *  - kicks to 6 % over 100 m: some 15 s, ridden on momentum;
 *  - 10 m up a kilometre at most: rolling, not hilly.
 *  A route without its numbers doesn't qualify. */
export const TRAINING_ROAD = { climbPerKm: 10, kick: 6, climb: 3.5, descent: 5 } as const;
/** Why a road isn't one for training, in a sentence (its worst grade first); null when it is. */
export function notForTraining(r: RouteGrades, units: Units = "metric"): string | null {
  const { climb, maxGrade, climbGrade, descentGrade } = r;
  if (climb === undefined || maxGrade === undefined || climbGrade === undefined || descentGrade === undefined) return "Its grades aren't measured yet.";
  if (climbGrade > TRAINING_ROAD.climb) return `It climbs ${climbGrade.toFixed(1)} % for ${fmtClimb(500, units)}.`;
  if (descentGrade > TRAINING_ROAD.descent) return `It drops ${descentGrade.toFixed(1)} % for ${fmtClimb(500, units)}.`;
  if (maxGrade > TRAINING_ROAD.kick) return `It has a ${maxGrade.toFixed(1)} % pitch.`;
  const perKm = climb / Math.max(.1, r.length / 1000);
  if (perKm > TRAINING_ROAD.climbPerKm) return units === "imperial" ? `It climbs ${Math.round(perKm * FT_PER_M * M_PER_MI / 1000)} ft every mile.` : `It climbs ${Math.round(perKm)} m every kilometre.`;
  return null;
}
export const trainingRoad = (r: RouteGrades): boolean => notForTraining(r) === null;

/** What a mode needs of a route, or null when any road will do. A catalog route lists the modes it
 *  is made for (`modes`, catalogRoutes.ts): a race only where a race is decided, a group ride on a
 *  road to ride together. Your own routes: a workout and Work me out need a road for training, a race
 *  and a group ride take any. A ghost race needs a ride of yours on it as it is now (`ghosts`: the
 *  route's length as each ride of 5 minutes or more rode it, by route: ghostRoutes); a free ride
 *  takes any route. */
export function routeSuits(mode: string, ghosts: ReadonlyMap<string, readonly number[]>): ((r: RouteGrades & { name: string; modes?: readonly string[] }) => boolean) | null {
  if (mode === "ghost") return r => (ghosts.get(r.name) ?? []).some(ridden => ghostRaces(ridden, r.length));
  if (mode === "free") return null;
  const yours = mode === "workout" || mode === "coach" ? trainingRoad : () => true;
  return r => r.modes ? r.modes.includes(mode) : yours(r);
}
/** The rail's heading for a mode's routes, and what it says when none suit. A workout's roads are
 *  the training roads (TRAINING_ROAD), not a terrain: a route's terrain is terrainOf's alone
 *  (routeTime.ts, the Terrain filter), so the heading names none ("FLAT ROADS" listed Dune Rollers,
 *  rolling at 7.6 m a km). */
const MODE_ROADS: Record<string, { heading: string; none: string }> = {
  workout: { heading: "TRAINING ROADS · THE WORKOUT SETS THE EFFORT", none: "No training road yet. Build one: Custom route, Hills set to Flat." },
  coach: { heading: "TRAINING ROADS · THE COACH SETS THE EFFORT", none: "No training road yet. Build one: Custom route, Hills set to Flat." },
  ghost: { heading: "YOUR GHOSTS · A RIDE OF YOURS TO RACE", none: "No ghost yet. Ride any route for 5 minutes on a trainer or power meter and it waits for you there." },
  race: { heading: "RACE ROUTES · CRITS, CIRCUITS, CLIMBS", none: "" },
  group: { heading: "GROUP RIDES · ROADS TO RIDE TOGETHER", none: "" },
};

/** The open road for a mode: only the routes that suit it, under its heading; `none` when nothing does. */
export function modeRail<T extends ListedRoute & RouteGrades & { modes?: readonly string[] }>(mode: string, open: T[], ghosts: ReadonlyMap<string, readonly number[]>): { routes: T[]; heading: string; none: string } {
  const suits = routeSuits(mode, ghosts), routes = suits ? open.filter(suits) : open;
  const words = MODE_ROADS[mode] ?? { heading: "THE OPEN ROAD · RIDE WITH ANYONE", none: "" };
  return { routes, heading: words.heading, none: words.none };
}
