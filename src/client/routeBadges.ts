// Route badges, as Zwift gives them: a route ridden once whole (a full lap of a loop, or start to
// finish) is done, ticked off on the route list. Earned on measured power, as records are (the
// keyboard is for play: raceAccess.ts). Kept in this browser; signed in, the account's (measured
// by the room, backend game/routes.go, with their XP) join them from any device.
const KEY = "op:badges";

/** The share of the route ridden on measured power since the last line, for its badge: a few
 *  metres go uncounted (a resync, the first push off), a jump's or the keyboard's never count. */
export const BADGE_SHARE = .9;
/** A lap ridden whole, for its badge and a lap record: the route's metres on measured power since
 *  the line but a few (a tenth of a short loop, BADGE_SLACK_M up to 50 km: a long route's tenth was
 *  16.7 km to skip by joining a friend up the road; then BADGE_LONG_SHARE: a 20 s dropout halfway
 *  round a 167 km day cost its badge). As game/routes.go. */
export const BADGE_SLACK_M = 250, BADGE_LONG_SHARE = .005;
export const wholeLap = (length: number) => length - Math.min(length * (1 - BADGE_SHARE), Math.max(BADGE_SLACK_M, length * BADGE_LONG_SHARE));
/** A lap record: ridden whole, from the line, not towed by the keep-together group, faster than `best` (0: none). */
export const lapRecord = (lapMs: number, best: number, whole: boolean, partial: boolean, towed: boolean) => whole && !partial && !towed && (best === 0 || lapMs < best);

/** Where a ride's lap timing starts: its laps, distance, climb and metres on measured power so far
 *  (a continued ride's own). From 0 measured metres, a continued ride's earlier ones made a first lap
 *  ridden on the keyboard a lap on measured power: its record, its badge. */
export function lapStartOf(start: { laps: number; distance: number; climb: number; measured?: number }) {
  return { laps: start.laps, startDistance: start.distance, startClimb: start.climb, measuredAt: start.measured ?? 0, towed: false };
}

/** The routes done, and when each first was (epoch ms). */
export function routeBadges(): Record<string, number> {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return kept && typeof kept === "object" && !Array.isArray(kept) ? Object.fromEntries(Object.entries(kept).filter(([, at]) => Number.isFinite(at))) as Record<string, number> : {};
  } catch { return {}; }
}

/** A route ridden whole: true when it is its first time (the badge is new). */
export function earnBadge(route: string, at = Date.now()): boolean {
  const kept = routeBadges();
  if (kept[route]) return false;
  try { localStorage.setItem(KEY, JSON.stringify({ ...kept, [route]: at })); } catch { /* storage unavailable: earned, not kept */ }
  return true;
}

/** The account's routes ridden whole join this browser's (the earlier of two dates kept). */
export function mergeBadges(account: readonly { map: string; at: number }[]) {
  const kept = routeBadges(), merged = { ...kept };
  for (const { map, at } of account) if (typeof map === "string" && Number.isFinite(at) && !(merged[map] && merged[map] <= at)) merged[map] = at;
  if (Object.keys(merged).some(k => merged[k] !== kept[k])) try { localStorage.setItem(KEY, JSON.stringify(merged)); } catch { /* storage unavailable */ }
}
