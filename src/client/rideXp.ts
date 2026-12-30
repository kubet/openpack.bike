// The account's XP and level as a ride began, for the summary's "+N XP": kept with the ride's
// recording, so a ride continued after a reload counts from where it first began (the account
// already has the part saved before the reload), not from the reload.

const KEY = "op:rideXpFrom";

export interface XpFrom { xp: number; level: number }

/** Where this ride's XP counts from: the one kept for ride `id`, else `now` (kept for it). */
export function rideXpFrom(id: string | undefined, now: XpFrom): XpFrom {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as (XpFrom & { id?: unknown }) | null;
    // An account's XP never falls with a ride on: a higher one kept is another account's.
    if (id && kept?.id === id && Number.isFinite(kept.xp) && Number.isFinite(kept.level) && kept.xp <= now.xp) return { xp: kept.xp, level: kept.level };
    if (id) localStorage.setItem(KEY, JSON.stringify({ id, xp: now.xp, level: now.level }));
  } catch { /* storage off: this page's start */ }
  return now;
}
