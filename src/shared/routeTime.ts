// "Ride for 45 minutes": how long a route takes this rider, from its elevation and their own
// endurance power and weight, so the route list can offer what fits the time they have.
import { DRIVETRAIN_EFFICIENCY, roadLoadForce } from "./ridePhysics";
import { KEYBOARD_RIDER_KG, KEYBOARD_THRESHOLD_W } from "./bikes";

/** A route for estimates: its grades (per mille) and headwinds (dm/s) over equal steps of the
 *  ridden length, from the same samples the ride's physics uses (`routeEnvironmentSamples`). */
export interface RouteShape { closed: boolean; length: number; climb: number; step: number; grades: number[]; winds: number[] }

/** The game's speed cap (m/s): descents are no faster in the estimate than on the road. */
export const MAX_SPEED = 22;
const MIN_STEP = 100, MAX_STEPS = 120;

/** Shape from the physics' evenly spaced grade (fraction) and headwind (m/s) samples. Each step
 *  holds its samples' mean: the step's rise over its run. `climb` is metres up per lap. */
export function routeShape(grades: number[], headwinds: number[], length: number, closed: boolean): RouteShape {
  const n = grades.length, spacing = length / Math.max(1, n), steps = Math.min(MAX_STEPS, Math.max(1, Math.round(length / MIN_STEP)));
  const out: RouteShape = { closed, length: Math.round(length), climb: 0, step: length / steps, grades: [], winds: [] };
  let climb = 0;
  for (const g of grades) climb += Math.max(0, g) * spacing;
  out.climb = Math.round(climb);
  for (let b = 0; b < steps && n > 0; b++) {
    const from = Math.floor(b * n / steps), to = Math.max(from + 1, Math.floor((b + 1) * n / steps));
    let g = 0, w = 0;
    for (let i = from; i < to; i++) { g += grades[i]; w += headwinds[i] ?? 0; }
    out.grades.push(Math.round(g / (to - from) * 1000));
    out.winds.push(Math.round(w / (to - from) * 10));
  }
  return out;
}

/** Steady speed (m/s) holding `watts` on a grade (fraction) into a headwind (m/s): where the power
 *  at the wheel meets the road load the ride's physics uses. Capped like the game. */
export function steadySpeed(watts: number, grade: number, massKg: number, cdA: number, headwind = 0): number {
  const surplus = (v: number) => watts * DRIVETRAIN_EFFICIENCY - v * roadLoadForce(v, grade, massKg, cdA, headwind);
  if (surplus(MAX_SPEED) >= 0) return MAX_SPEED;
  let lo = 0, hi = MAX_SPEED;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (surplus(mid) > 0) lo = mid; else hi = mid; }
  return Math.max(.5, lo);
}

/** Seconds for one lap (or the whole point-to-point route), for a rider of drag area `cdA` (m²). */
export function routeSeconds(shape: RouteShape, watts: number, massKg: number, cdA: number): number {
  return shape.grades.reduce((t, g, i) => t + shape.step / steadySpeed(watts, g / 1000, massKg, cdA, (shape.winds[i] ?? 0) / 10), 0);
}

/** How a route fills `targetSeconds`: laps of a loop (at least one), a point-to-point once, and
 *  how far off that is (0 is exact). */
export function ridePlan(shape: RouteShape, lapSeconds: number, targetSeconds: number): { laps: number; seconds: number; off: number } {
  const laps = shape.closed ? Math.max(1, Math.round(targetSeconds / lapSeconds)) : 1, seconds = laps * lapSeconds;
  return { laps, seconds, off: Math.abs(seconds - targetSeconds) / targetSeconds };
}

export type Terrain = "flat" | "rolling" | "hilly";
/** Metres up per km: 14 or more hilly, and so is a long day of 1,000 m and more however flat its
 *  roads between the climbs, and a route with a climb (a kilometre at 5 % or more). Flat is under
 *  6 m a km with nothing over 3.5 % for 500 m (the training roads' limit): a short sharp kick on a
 *  flat loop makes it rolling, as a loop with a few short punches is. */
export function terrainOf(shape: RouteShape): Terrain {
  const perKm = shape.climb / Math.max(.1, shape.length / 1000);
  if (perKm >= 14 || shape.climb >= 1000 || steepest(shape, 1000) >= 50) return "hilly";
  return perKm < 6 && steepest(shape, 500) <= 35 ? "flat" : "rolling";
}

/** The steepest mean grade (per mille) over `m` metres of the route (round the line on a loop). */
export function steepest(shape: RouteShape, m: number): number {
  const n = shape.grades.length, k = Math.min(n, Math.max(1, Math.round(m / shape.step)));
  let best = -Infinity;
  for (let i = 0; i + (shape.closed ? 0 : k) <= (shape.closed ? n - 1 : n); i++) {
    let sum = 0;
    for (let j = 0; j < k; j++) sum += shape.grades[(i + j) % n];
    best = Math.max(best, sum / k);
  }
  return n ? best : 0;
}

/** The power a route is estimated at: an endurance ride, 65% of FTP. */
export const ENDURANCE_SHARE = .65;

/** Who a route's time is for: on a trainer or power meter, the rider's endurance power at their
 *  weight; on the keyboard, the keyboard rider the room moves (bikes.ts: its threshold with the pedal
 *  down, at its weight, whatever weight was set), riding alone. */
export function estimateRider(keyboard: boolean, ftp: number, weightKg: number): { watts: number; weightKg: number } {
  return keyboard ? { watts: KEYBOARD_THRESHOLD_W, weightKg: KEYBOARD_RIDER_KG } : { watts: Math.round(ftp * ENDURANCE_SHARE), weightKg };
}
