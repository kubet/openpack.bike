// New power bests, in one line under the ride summary (the companion's word after a ride): this
// ride's best 1, 5 and 20 minutes against the rider's earlier rides saved in this browser, on
// measured power only (not estimated from wheel speed, not the keyboard), and only at a duration 3
// earlier rides held, so a first week of riding isn't a stream of "bests". Counted by code. A
// signed-in rider's account bests (every device's, Ride Lab's curve) are a bar too: at a duration
// the curve hasn't exactly, its point just under it (a shorter best is at least as high), so a
// best is never claimed that another device's ride holds.
import { powerCurve, type CurvePoint } from "./rideAnalysis";
import type { RideSample } from "./world/fitExport";

export const BEST_SECONDS = [1200, 300, 60] as const;
/** Earlier rides that held a duration before a best at it is worth saying. */
export const BEST_AFTER_RIDES = 3;

export interface PowerBest { seconds: number; watts: number; by: number; /** Where its window starts (epoch ms). */ at?: number }
type Ride = { samples: readonly RideSample[]; estimated?: boolean };

/** The account's best curve and how many rides it is from. */
export interface AccountBests { rides: number; curve: readonly { s: number; w: number }[] }

/** What a ride's best at each duration has to beat (whole watts): every earlier ride's and the
 *  account's; none where fewer than BEST_AFTER_RIDES rides held the duration. */
export function bestBars(earlier: readonly Ride[], account?: AccountBests | null): Map<number, number | null> {
  const theirs = earlier.filter(r => !r.estimated).map(r => powerCurve(r.samples, BEST_SECONDS)), bars = new Map<number, number | null>();
  for (const seconds of BEST_SECONDS) {
    const before = theirs.flatMap(c => c.filter(p => p.seconds === seconds).map(p => Math.round(p.watts)));
    const under = account?.curve.filter(p => p.s <= seconds).sort((a, b) => b.s - a.s)[0];
    if (under) before.push(Math.round(under.w));
    bars.set(seconds, before.length - (under ? 1 : 0) + (under ? account!.rides : 0) < BEST_AFTER_RIDES ? null : Math.max(...before));
  }
  return bars;
}

/** The durations a ride's curve beats its bars at (whole watts), longest first. */
export function bestsOver(curve: readonly CurvePoint[], bars: ReadonlyMap<number, number | null>): PowerBest[] {
  const out: PowerBest[] = [];
  for (const seconds of BEST_SECONDS) {
    const now = curve.find(p => p.seconds === seconds), bar = bars.get(seconds);
    if (!now || bar == null) continue;
    const by = Math.round(now.watts) - bar;
    if (by >= 1) out.push({ seconds, watts: Math.round(now.watts), by, at: now.at });
  }
  return out;
}

/** The durations this ride beat every earlier ride at (whole watts), longest first. */
export function powerBests(ride: Ride, earlier: readonly Ride[], account?: AccountBests | null): PowerBest[] {
  return ride.estimated ? [] : bestsOver(powerCurve(ride.samples, BEST_SECONDS), bestBars(earlier, account));
}

/** Mid-ride: the bests of efforts that are over (the last EASED_S seconds under EASED_SHARE of
 *  each), against the bars: a steady effort still going isn't said at every watt it adds. */
export const EASED_S = 30, EASED_SHARE = .9;
export function endedBests(ride: Ride, bars: ReadonlyMap<number, number | null>): PowerBest[] {
  if (ride.estimated) return [];
  const tail = ride.samples.slice(-EASED_S), now = tail.reduce((a, s) => a + (s.p ?? 0), 0) / Math.max(1, tail.length);
  return bestsOver(powerCurve(ride.samples, BEST_SECONDS).filter(p => now < EASED_SHARE * p.watts), bars);
}

/** Of the bests found mid-ride, the ones to say: not one whose window overlaps one said at its length
 *  (the same effort, its window taking in harder riding after it, a watt at a time). Each found
 *  raises its bar either way; the said are remembered. */
export function sayBests(found: readonly PowerBest[], bars: Map<number, number | null>, said: Map<number, PowerBest>): PowerBest[] {
  const out: PowerBest[] = [];
  for (const b of found) {
    bars.set(b.seconds, b.watts);
    const was = said.get(b.seconds), end = (x: PowerBest) => (x.at ?? 0) + x.seconds * 1000;
    if (was && (b.at ?? 0) < end(was) && (was.at ?? 0) < end(b)) continue;
    said.set(b.seconds, b);
    out.push(b);
  }
  return out;
}

const label = (s: number) => `${s / 60} min`;
/** "New best 5 min: 312 W, 6 W over your old" (or two: the longest first), or null. */
export function bestsLine(bests: readonly PowerBest[]): string | null {
  const top = bests.slice(0, 2);
  if (!top.length) return null;
  if (top.length === 1) return `New best ${label(top[0].seconds)}: ${top[0].watts} W, ${top[0].by} W over your old`;
  return `New bests: ${top.map(b => `${label(b.seconds)} ${b.watts} W (+${b.by})`).join(", ")}`;
}
