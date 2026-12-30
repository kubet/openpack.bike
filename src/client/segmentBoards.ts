// The boards a timed segment's official time goes on (the room times it, the API keeps it): which
// board a result counts on, why it counts on none, and the line the segment banner shows.
import type { SegmentResult } from "@shared/protocol";
import { ordinal } from "./raceStandings";
import { SEGMENT_LIGHTER } from "@shared/segments";

export interface BoardRow { rank: number; name: string; ms: number; at: number; you?: boolean }
export interface Board { rows: BoardRow[]; riders: number; you?: BoardRow }
/** One of your own efforts: its time, mean measured power and share ridden in a draft when known. */
export interface MyEffort { segment: string; cat: "trainer" | "kb"; ms: number; at: number; avgW?: number; draftPct?: number }

/** The account's times on each segment that are bests to beat: those on a trainer or power meter
 *  (a keyboard time is play, never a record: segmentRecords.ts keeps measured ones only). */
export function accountBests(efforts: readonly MyEffort[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const e of efforts) if (e.cat === "trainer") out.set(e.segment, [...out.get(e.segment) ?? [], e.ms]);
  return out;
}

/** Your efforts on one segment and board, in a line: how many, your best, and your last (newest
 *  first in), each with its power and drafting when known. Null without any. */
export function historyLine(efforts: MyEffort[], clock: (ms: number) => string): string | null {
  if (!efforts.length) return null;
  const say = (e: MyEffort) => `${clock(e.ms)}${e.avgW != null ? ` at ${Math.round(e.avgW)} W` : ""}${e.draftPct != null ? `, ${Math.round(e.draftPct)}% drafting` : ""}`;
  const best = efforts.reduce((b, e) => e.ms < b.ms ? e : b), last = efforts[0];
  return efforts.length === 1 ? `You: ${say(last)}` : `You, ${efforts.length} times: best ${say(best)}${last !== best ? ` · last ${say(last)}` : ""}`;
}

/** The board a result counts on (a trainer's verified time), or why it counts on none. */
export function boardFor(r: SegmentResult): { cat: "trainer" | "kb" } | { none: string } {
  // The keyboard is for play (raceAccess.ts): its times are on no board.
  if (r.cat === "kb") return { none: "the keyboard is for play" };
  if (r.verdict === "verified" && r.lighter) return { none: SEGMENT_LIGHTER };
  if (r.verdict === "verified") return { cat: "trainer" };
  return { none: r.verdict === "estimated" ? "power estimated from wheel speed" : r.verdict === "unmeasured" ? "too little measured power" : r.flag ?? "flagged" };
}

/** Your place on the day's board, and who is fastest when it isn't you: "3rd of 12 today ·
 *  fastest 1:01.2 Ana". Null when you aren't on it. */
export function placeLine(board: Board, clock: (ms: number) => string, kb: boolean): string | null {
  if (!board.you) return null;
  const top = board.rows[0], place = `${ordinal(board.you.rank)} of ${board.riders} today${kb ? " on the keyboard" : ""}`;
  return top && !top.you ? `${place} · fastest ${clock(top.ms)} ${top.name}` : place;
}

/** Lap times as m:ss.t, or h:mm:ss from the first hour. */
export function lapClock(ms: number) {
  // Rounded to the tenth first, then split: 59.96 s is 1:00.0, not 0:60.0.
  const tenths = Math.round(Math.max(0, ms) / 100), h = Math.floor(tenths / 36000), m = Math.floor(tenths / 600) % 60, s = tenths % 600 / 10;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(Math.floor(s)).padStart(2, "0")}` : `${m}:${s.toFixed(1).padStart(4, "0")}`;
}
