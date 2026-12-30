// The climb ahead (like Garmin's ClimbPro): the route's climbs, found as the timed segments are
// (sustained rises on smoothed elevation), and where the rider stands: the next one's distance,
// length, grade and height, or, on one, what is left to the top.
import { detectClimbs } from "@shared/climbs";
import type { TrackControlPoint } from "@shared/mapFormat";
import { routeHills } from "./hills";

export interface Climb { startS: number; endS: number; length: number; gain: number; grade: number }
export type ClimbAhead =
  | { state: "next"; climb: Climb; in: number }
  | { state: "on"; climb: Climb; toGo: number; gainToGo: number; gradeToGo: number; done: number };

/** How far ahead a climb is announced (m). */
export const CLIMB_NOTICE_M = 5000;

/** The route's climbs (a looser bar than the timed ones: 1 km at 3% counts), with the ridden
 *  road's own height (`heightAt`) for their gain and grade, each to the top the grade card shows
 *  (its hill's: the smoothed one fell up to 92 m short of it). */
export function routeClimbs(points: readonly TrackControlPoint[], closed: boolean, length: number, heightAt: (s: number) => number): Climb[] {
  const hills = routeHills(heightAt, length, closed).filter(h => h.gain > 0 && h.startS < h.endS);
  return detectClimbs(points, closed, length, { minScore: 3000, maxClimbs: 40 }).map(c => {
    const hill = hills.find(h => h.startS < c.endS && h.endS > c.startS && Math.abs(h.endS - c.endS) <= TOP_SNAP_M), endS = hill?.endS ?? c.endS;
    const gain = Math.max(0, heightAt(endS) - heightAt(c.startS)), len = endS - c.startS;
    return { startS: c.startS, endS, length: len, gain, grade: len > 0 ? gain / len : 0 };
  });
}
/** How far a climb's top may move to its hill's (m). */
const TOP_SNAP_M = 200;

/** Where the rider stands against the route's climbs at station `s`; null when none is near. */
export function climbAhead(climbs: readonly Climb[], s: number, length: number, closed: boolean, heightAt: (s: number) => number): ClimbAhead | null {
  const on = climbs.find(c => s >= c.startS && s < c.endS);
  if (on) {
    const toGo = on.endS - s, gainToGo = Math.max(0, heightAt(on.endS) - heightAt(s));
    return { state: "on", climb: on, toGo, gainToGo, gradeToGo: toGo > 0 ? gainToGo / toGo : 0, done: (s - on.startS) / on.length };
  }
  let best: { climb: Climb; in: number } | null = null;
  for (const c of climbs) {
    const gap = c.startS >= s ? c.startS - s : closed ? c.startS + length - s : Infinity;
    if (gap <= CLIMB_NOTICE_M && (!best || gap < best.in)) best = { climb: c, in: gap };
  }
  return best ? { state: "next", ...best } : null;
}
