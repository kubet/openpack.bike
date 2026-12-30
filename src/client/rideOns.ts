// Ride ons (a thumbs-up to another rider, the room passes it on): who one goes to.
import { routeDelta } from "@shared/routeCurve";
import { isBotId } from "@shared/protocol";

/** How far along the road the riders list reaches (m): ride ons go to someone in it. */
export const NEARBY_REACH_M = 1500;

/** The nearest person (not a bot) within NEARBY_REACH_M along the road, ahead or behind; null when
 *  there is none. */
export function rideOnTarget(peers: Iterable<{ id: string; bufS: readonly number[] }>, myS: number, track: { length: number; closed: boolean }): string | null {
  let best: string | null = null, nearest = Infinity;
  for (const p of peers) {
    if (isBotId(p.id) || !p.bufS.length) continue;
    const gap = Math.abs(routeDelta(p.bufS[p.bufS.length - 1], myS, track.length, track.closed));
    if (gap <= NEARBY_REACH_M && gap < nearest) { nearest = gap; best = p.id; }
  }
  return best;
}

/** The summary's line: "2 ride ons from Ana, Ben · 1 given" (three names, then how many more), or
 *  null with none either way. */
export function rideOnsLine(from: readonly string[], given: number): string | null {
  if (!from.length && !given) return null;
  const names = [...new Set(from)], shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "");
  return [from.length ? `${from.length} ride on${from.length === 1 ? "" : "s"} from ${shown}` : "", given ? `${given} given` : ""].filter(Boolean).join(" · ");
}
