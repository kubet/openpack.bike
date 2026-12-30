// What the rider set for today's pick (Rider & bike: on, off, or paused for 7 days), and the day's
// memory: the pick made today (one a day, made again only after a new ride) and the rider's own
// change today, which wins for the rest of the day. This browser only; nothing about the rider's
// choices goes anywhere else.
import type { TodayPick } from "./todayPick";

const PREF = "op:todayPick", DAY = "op:todayPickDay", PAUSE_MS = 7 * 864e5;

export type PickPref = "on" | "off" | "paused";
export function pickPref(now = Date.now()): PickPref {
  try {
    const v = localStorage.getItem(PREF);
    if (v === "off") return "off";
    if (v && Number(v) > now) return "paused";
  } catch { /* storage unavailable: on */ }
  return "on";
}
export function setPickPref(pref: "on" | "off" | "pause", now = Date.now()) {
  try { localStorage.setItem(PREF, pref === "pause" ? String(now + PAUSE_MS) : pref); } catch { /* for this visit only */ }
}
/** When a pause ends (epoch ms), or null. */
export function pausedUntil(now = Date.now()): number | null {
  try { const v = Number(localStorage.getItem(PREF)); return v > now ? v : null; } catch { return null; }
}

/** The day's memory: `day` (local, YYYY-MM-DD), the newest ride the pick was made from and a key of
 *  all of them, the pick, the session the rider chose instead (its coach id), if they did, and
 *  whether the pick was made with the rider's legs flat, a strap paired, the account's rides. */
export interface PickDay { day: string; latest: number; key?: string; pick: TodayPick; chosen?: string; flat?: boolean; strap?: boolean; account?: boolean }
export const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export function readPickDay(now = Date.now()): PickDay | null {
  try { const v = JSON.parse(localStorage.getItem(DAY) ?? "null"); return v && v.day === dayKey(now) && v.pick?.goal ? v as PickDay : null; } catch { return null; }
}
export function writePickDay(day: PickDay) {
  try { localStorage.setItem(DAY, JSON.stringify(day)); } catch { /* for this visit only */ }
}

const FLAT = "op:flatDays", FLAT_KEEP = 14;
/** The days the rider said their legs were flat (local, YYYY-MM-DD), the last two weeks'. */
export function readFlatDays(): string[] {
  try { const v = JSON.parse(localStorage.getItem(FLAT) ?? "[]"); return Array.isArray(v) ? v.filter(d => typeof d === "string") : []; } catch { return []; }
}
/** Marks today flat or not. */
export function setFlatToday(flat: boolean, now = Date.now()) {
  const today = dayKey(now), days = readFlatDays().filter(d => d !== today);
  try { localStorage.setItem(FLAT, JSON.stringify((flat ? [...days, today] : days).sort().slice(-FLAT_KEEP))); } catch { /* for this visit only */ }
}
