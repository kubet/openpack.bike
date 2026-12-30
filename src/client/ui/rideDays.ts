// The Rides tab's one list: the rides kept in this browser and the account's from other devices,
// together by day, newest first.
import { startOfDay } from "./dayLabel";

/** A row: a ride kept here or one on the account only; at: when it began, as its row says (a kept
 *  ride's first second: one saved past midnight is the day it began, as the account has it). */
export type RideRow<L, A> = { kept: true; at: number; ride: L } | { kept: false; at: number; ride: A };

/** The rides by day (each day's start), newest first, each day's newest first. A ride on the account
 *  that is kept here too is its kept row, once. */
export function rideDays<L extends { id: string; savedAt: number; samples: { t: number }[] }, A extends { clientId: string; startedAt: number }>(kept: L[], account: A[]): [number, RideRow<L, A>[]][] {
  const here = new Set(kept.map(r => r.id));
  const rows: RideRow<L, A>[] = [
    ...kept.map(ride => ({ kept: true as const, at: ride.samples[0]?.t ?? ride.savedAt, ride })),
    ...account.filter(r => !here.has(r.clientId)).map(ride => ({ kept: false as const, at: ride.startedAt, ride })),
  ].sort((a, b) => b.at - a.at);
  const byDay = new Map<number, RideRow<L, A>[]>();
  for (const row of rows) { const day = startOfDay(row.at); byDay.set(day, [...byDay.get(day) ?? [], row]); }
  return [...byDay.entries()];
}
