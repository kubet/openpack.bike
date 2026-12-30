// A route's scenery zones (mapFormat.ts ZoneMark) at a station: the zone begun last, with the one
// before (or after) mixed in over the 150 m either side of where they meet, so a forest thins into
// meadow instead of ending on a line. Worker-safe.
import type { SceneryZone, ZoneMark } from "./mapFormat";

/** Scenery this far from the road (m) still takes its zone; beyond, none. */
export const ZONE_REACH = 800;
/** The blend either side of a zone's start (m). */
export const ZONE_BLEND = 150;

/** `marks` in order of station; `pick` a random 0-1 (the same point always draws the same). */
export function zoneAtStation(marks: readonly ZoneMark[], s: number, pick: number): SceneryZone | null {
  let lo = 0, hi = marks.length - 1, i = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (marks[mid].s <= s) { i = mid; lo = mid + 1; } else hi = mid - 1; }
  if (i < 0) return null;
  const into = s - marks[i].s, next = marks[i + 1];
  if (i > 0 && into < ZONE_BLEND && pick > .5 + into / (2 * ZONE_BLEND)) return marks[i - 1].zone;
  if (next && next.s - s < ZONE_BLEND && pick < .5 - (next.s - s) / (2 * ZONE_BLEND)) return next.zone;
  return marks[i].zone;
}

/** The marks a route's scenery is read by: a loop's last zone runs on round to its first (from 0). */
export function zoneMarks(zones: readonly ZoneMark[] | undefined, closed: boolean): ZoneMark[] {
  if (!zones?.length) return [];
  const sorted = [...zones].sort((a, b) => a.s - b.s);
  return closed && sorted[0].s > 0 ? [{ s: 0, zone: sorted[sorted.length - 1].zone }, ...sorted] : sorted;
}
