// Your best times on a route's segments, kept in this browser as Strava keeps them: the three best
// of each, so a finished effort can say "personal record", "2nd best" or "3rd best". (The boards,
// segmentBoards.ts, hold everyone's: the room's official times, signed in.)

/** Times kept per segment. */
const KEPT = 3;
/** Two timings of one effort differ by less than this (ms). */
const SAME_EFFORT_MS = 300;
const key = (route: string, segment: string) => `op:segTop:${route}:${segment}`;
/** Before the top three, only the best was kept, under this key: it starts the list. */
const oldKey = (route: string, segment: string) => `op:seg:${route}:${segment}`;

/** The best times so far, fastest first (ms). */
export function segmentBests(route: string, segment: string): number[] {
  try {
    const kept = JSON.parse(localStorage.getItem(key(route, segment)) ?? "null");
    if (Array.isArray(kept)) return kept.filter((ms): ms is number => Number.isFinite(ms) && ms > 0).slice(0, KEPT);
    const best = Number(localStorage.getItem(oldKey(route, segment)));
    return best > 0 ? [best] : [];
  } catch { return []; }
}

/** Keeps an effort among the best and says where it placed: 1 (a personal record), 2, 3, or 0
 *  (none of the three). Compared as the clock shows them, to the tenth: a time that only looks the
 *  same is not a record. */
export function recordEffort(route: string, segment: string, ms: number): number {
  const tenths = (t: number) => Math.round(t / 100), bests = segmentBests(route, segment), rank = bests.filter(b => tenths(b) <= tenths(ms)).length + 1;
  if (rank > KEPT) return 0;
  try { localStorage.setItem(key(route, segment), JSON.stringify([...bests, Math.round(ms)].sort((a, b) => a - b).slice(0, KEPT))); } catch { /* storage unavailable: still ranked */ }
  return rank;
}

/** Brings times from elsewhere (your account's, ridden on other devices) among the best kept here:
 *  the three fastest of both. An account time within SAME_EFFORT_MS of one kept here is that same
 *  effort (this browser's clock and the room's timed it a little apart), kept once at the faster;
 *  fastest first, each pairs with the nearest one unpaired (two efforts 0.2 s apart here were one). */
export function mergeBests(route: string, segment: string, times: readonly number[]) {
  const merged = [...segmentBests(route, segment)], matched = new Set<number>();
  for (const t of times.filter(t => Number.isFinite(t) && t > 0).sort((a, b) => a - b)) {
    let i = -1;
    merged.forEach((m, j) => { if (!matched.has(j) && Math.abs(m - t) < SAME_EFFORT_MS && (i < 0 || Math.abs(m - t) < Math.abs(merged[i] - t))) i = j; });
    if (i >= 0) { merged[i] = Math.min(merged[i], Math.round(t)); matched.add(i); } else { merged.push(Math.round(t)); matched.add(merged.length - 1); }
  }
  try { localStorage.setItem(key(route, segment), JSON.stringify(merged.sort((a, b) => a - b).slice(0, KEPT))); } catch { /* storage unavailable */ }
}

/** The words for a rank: "personal record", "2nd best", "3rd best", or null. */
export function rankWords(rank: number | undefined): string | null {
  return rank === 1 ? "personal record" : rank === 2 ? "2nd best" : rank === 3 ? "3rd best" : null;
}

/** A ride's segments for its summary, in the order first ridden: how often, the best time, and the
 *  best place among your best it reached (0: none). The time is the placed efforts' best when one
 *  was placed: a faster one that wasn't (the keyboard, towed) read "best 4:30 · personal record"
 *  beside a record of 5:00. */
export function rideSegments(efforts: readonly { id: string; name: string; ms: number; rank: number }[]): { id: string; name: string; count: number; bestMs: number; rank: number }[] {
  const out = new Map<string, { id: string; name: string; count: number; bestMs: number; rank: number; placedMs: number }>();
  for (const e of efforts) {
    const s = out.get(e.id) ?? { id: e.id, name: e.name, count: 0, bestMs: Infinity, rank: 0, placedMs: Infinity };
    s.count++; s.bestMs = Math.min(s.bestMs, e.ms);
    if (e.rank) { s.placedMs = Math.min(s.placedMs, e.ms); if (!s.rank || e.rank < s.rank) s.rank = e.rank; }
    out.set(e.id, s);
  }
  return [...out.values()].map(({ placedMs, ...s }) => ({ ...s, bestMs: s.rank ? placedMs : s.bestMs }));
}

/** How many of a ride's segments got a personal record (one bettered on two laps is one, as the summary counts). */
export function recordCount(efforts: readonly { id: string; rank: number }[] | undefined): number {
  return new Set(efforts?.filter(e => e.rank === 1).map(e => e.id)).size;
}
