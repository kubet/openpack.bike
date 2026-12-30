// In a room, a segment's record is the room's to decide: its official time (its clock, each line
// crossed within its tick) and its verdict (measured power by the honest-numbers check, not kept
// together). This browser's own clock and its measured share decided alone: a tow, a 2700 W glitch
// or a stalled frame (its clock held, its position pulled on to the room's) set personal records.
// Off a room, the ride's own rule is all there is.
import type { SegmentResult } from "@shared/protocol";

/** How long a segment's end waits for the room's word, and the word for the end (ms): the room's
 *  line comes a trip after this browser's, or a moment before. A word later still, up to LATE_MS
 *  after the end was let go without one (a trip of seconds), still counts (`late`). */
export const OFFICIAL_WAIT_MS = 3000, LATE_MS = 15_000;

/** A segment ridden: its time (ms), whether it counts for records, and the room's word on it
 *  (`late`: for an end already said without it). */
export interface SegmentDone { id: string; ms: number; counts: boolean; room?: SegmentResult; late?: true }

const fromRoom = (r: SegmentResult): SegmentDone => ({ id: r.id, ms: r.ms, counts: r.cat !== "kb" && r.verdict === "verified" && !r.towed, room: r });

/** Pairs the ride's end of each segment with the room's official result, in either order. */
export class SegmentOfficials {
  private ends = new Map<string, { ms: number; measured: boolean; at: number }>();
  private results = new Map<string, { result: SegmentResult; at: number }>();
  private unsaid = new Map<string, number>();

  /** The ride crossed a segment's end (`ms` on its clock, `measured` by its own rule): done now off
   *  a room or with the room's word in, else null (it waits for the word). */
  ended(id: string, ms: number, measured: boolean, now: number, inRoom: boolean): SegmentDone | null {
    const word = this.results.get(id);
    this.results.delete(id);
    if (word && now - word.at <= OFFICIAL_WAIT_MS) return fromRoom(word.result);
    if (!inRoom) return { id, ms, counts: measured };
    this.ends.set(id, { ms, measured, at: now });
    return null;
  }

  /** The room's official result: done when the ride's end is in, else kept a moment for it. */
  official(result: SegmentResult, now: number): SegmentDone | null {
    const end = this.ends.get(result.id), unsaid = this.unsaid.get(result.id);
    if (end) { this.ends.delete(result.id); return fromRoom(result); }
    this.unsaid.delete(result.id);
    if (unsaid !== undefined && now - unsaid <= LATE_MS) return { ...fromRoom(result), late: true };
    this.results.set(result.id, { result, at: now });
    return null;
  }

  /** Ends the room said nothing of in time: off the room since, by the ride's own rule; still in it,
   *  the room didn't time it (a jump, a resync), so no record. */
  expired(now: number, inRoom: boolean): SegmentDone[] {
    const out: SegmentDone[] = [];
    for (const [id, end] of this.ends) if (now - end.at > OFFICIAL_WAIT_MS) {
      this.ends.delete(id); out.push({ id, ms: end.ms, counts: !inRoom && end.measured });
      if (inRoom) this.unsaid.set(id, now);
    }
    for (const [id, word] of this.results) if (now - word.at > OFFICIAL_WAIT_MS) this.results.delete(id);
    for (const [id, at] of this.unsaid) if (now - at > LATE_MS) this.unsaid.delete(id);
    return out;
  }
}
