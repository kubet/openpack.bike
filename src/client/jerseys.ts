// Segment jerseys as the rider hears of them: the words for each, and what a change of their own
// jersey says (the room's word: protocol.ts "jersey").
import type { Jersey } from "@shared/protocol";

/** A jersey in words. */
export const JERSEY_WORDS: Record<Jersey, string> = { sprint: "sprint jersey", kom: "climber's jersey" };

/** `led`: the day's fastest on the jersey's segment, wearing the other (the sprint's comes first). */
export interface JerseyNote { jersey: Jersey; won: boolean; beaten?: boolean; led?: true; at: number }

/** What a change of the rider's own jersey says: one lost to a faster time before one won; one won
 *  (the sprint's over the climb's they keep: the sprint comes first) as won; one lost (its time aged
 *  off the day's board); nothing for what was (a join, the room's first look) or no change. The
 *  room's word that they lead a segment whose jersey they don't wear (`led`) is said too. */
export function jerseyNote(before: Jersey | null, now: Jersey | null, how: { quiet: boolean; beaten: boolean; led?: Jersey }, at = Date.now()): JerseyNote | null {
  if (how.led && !how.quiet && now === before) return { jersey: how.led, won: true, led: true, at };
  if (how.quiet || now === before) return null;
  if (before && (how.beaten || !now)) return { jersey: before, won: false, beaten: how.beaten, at };
  return now ? { jersey: now, won: true, at } : null;
}
