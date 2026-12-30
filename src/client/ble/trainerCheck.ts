// The 30-second trainer check: is data arriving, and does the resistance really change? Riders
// lose rides to trainers that pair but don't respond (an app holding control, a firmware update);
// this finds out before the ride instead of on the first climb.

export interface PowerSample { t: number; w: number }

/** How long each part of the hill test lasts, and the part of it that is judged (the end, once the
 *  trainer has settled). */
export const HILL_STEP_MS = 6000, JUDGED_MS = 3000;
/** The test's hill: 8 % at full hill feel. */
export const TEST_GRADE = .08;
/** Below this the rider isn't pedalling enough for power to show anything. */
const PEDALLING_W = 40;
/** At steady cadence a real 8 % should lift power well over this. */
const RISE_EXPECTED = .15;

const settled = (samples: PowerSample[], end: number) => samples.filter(s => s.t > end - JUDGED_MS && s.t <= end);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Did power rise when the road tilted up? `works` is null when it can't tell (too few readings, or
 * the rider wasn't pedalling), so the rider is asked instead.
 */
export function hillVerdict(flat: PowerSample[], flatEnd: number, hill: PowerSample[], hillEnd: number): { flatW: number; hillW: number; rise: number; works: boolean | null } {
  const a = settled(flat, flatEnd), b = settled(hill, hillEnd);
  if (a.length < 3 || b.length < 3) return { flatW: 0, hillW: 0, rise: 0, works: null };
  const flatW = mean(a.map(s => s.w)), hillW = mean(b.map(s => s.w));
  if (flatW < PEDALLING_W) return { flatW, hillW, rise: 0, works: null };
  const rise = hillW / flatW - 1;
  return { flatW, hillW, rise, works: rise >= RISE_EXPECTED };
}

/** Readings a second over the last `windowMs`. */
export function readingRate(times: number[], now: number, windowMs = 3000): number {
  return times.filter(t => t > now - windowMs && t <= now).length / (windowMs / 1000);
}
