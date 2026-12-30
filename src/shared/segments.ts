// Timed segments (a map's sprints, climbs and the like): which one a route station lies on, and how
// near its start and end a ride must cross for its time to count. The ride's own clock (the HUD,
// your records) and the room's (the official time, the boards) go by the same rule.
import type { TrackSegment } from "./mapFormat";

/** A segment is timed only when entered within this of its start and left within this past its end
 *  (m): a jump, a resync or a turn back in it rides it out untimed. */
export const SEGMENT_EDGE_M = 15;
/** Back in a room at speed (a reconnect, a deploy): a segment begun this soon after is untimed, as
 *  the speed the rider brought (the client's word) carries them into it (s). */
export const SEGMENT_ROLL_IN_S = 30;
/** The longest a segment is timed (s): longer (a rider stopped on it, left connected), it is ridden
 *  out untimed and its seconds let go (the rooms keep one a second of it). */
export const SEGMENT_MAX_S = 6 * 3600;
/** A board counts a person at their week's weight (a race's): ridden on some tick more than this
 *  lighter (kg) than the room moved them at, the time is theirs (their own record) but on no board
 *  (the rooms' rule, and why: the room's `lighter`). */
export const SEGMENT_KG_SLACK = 1;
export const SEGMENT_LIGHTER = "Lighter than your weight this week (a lower one counts after 7 days).";

/** The station lies on the segment (a segment over a loop's line runs from startS round to endS). */
export function onSegment(seg: Pick<TrackSegment, "startS" | "endS">, s: number): boolean {
  return seg.startS <= seg.endS ? s >= seg.startS && s <= seg.endS : s >= seg.startS || s <= seg.endS;
}

/** The first segment the station lies on. Segments may overlap (a climb's top and the descent after
 *  it): what times them takes each on its own (onSegment). */
export function segmentAt<T extends Pick<TrackSegment, "startS" | "endS">>(segments: readonly T[], s: number): T | null {
  return segments.find(seg => onSegment(seg, s)) ?? null;
}
