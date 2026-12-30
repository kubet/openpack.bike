// What changed in a rider's power model over six weeks (the backend's /me/fitness `change`), in
// words for Your fitness: only the changes past both fits' error. Nothing is said otherwise. And
// when Your fitness has no training load to show, the FTP its strip shows, and fitness in one number.
import type { Fitness, ModelChange, PMCDay, PowerModel } from "./accountAnalysis";

/** The Rides card's FTP, as the routes, workouts and Ride Lab use it: the one the rider set; with
 *  none set, the power model's (an estimate: `watts` null until the model has one); else none. */
export function cardFtp(m: PowerModel, ftp: number, ftpSet: boolean): { watts: number | null; est: boolean } | null {
  if (ftpSet) return { watts: ftp, est: false };
  return m.ok ? { watts: m.eftp > 0 ? Math.round(m.eftp) : null, est: true } : null;
}

/** Fitness in one number, Your fitness's top row: the change of the 6-week load (ctl) over the last
 *  six weeks in %, with its arrow; with no day six weeks back, or too little then for a percentage
 *  (under 10, about 70 a week: a new rider's first rides read "▲ 1492 %"), today's load as a whole
 *  number. Null with no day. */
const TREND_BASE = 10;
export function fitnessTrend(pmc: readonly PMCDay[]): { label: string; value: string; unit?: string } | null {
  const today = pmc.at(-1);
  if (!today) return null;
  const at = Date.parse(`${today.day}T00:00:00Z`), back = Number.isFinite(at) ? new Date(at - 42 * 864e5).toISOString().slice(0, 10) : "";
  const then = back ? pmc.find(d => d.day === back) : undefined;
  if (!then || then.ctl < TREND_BASE) return { label: "Fitness", value: String(Math.round(today.ctl)) };
  const pct = Math.round((today.ctl / then.ctl - 1) * 100);
  return { label: "Fitness · 6 weeks", value: `${pct > 0 ? "▲ " : pct < 0 ? "▼ " : ""}${Math.abs(pct)}`, unit: "%" };
}

/** Rides with power but none with a load: no FTP was set for them, and nothing could stand in. */
export const noFtp = (f: Fitness) => (f.noLoad ?? 0) > 0 && f.pmc.every(d => d.tss === 0);
/** No ride with power (the keyboard only): no load to judge, so no fitness, fatigue or form, not zeros.
 *  `powerLoads` counts a basic trainer's rides and those the plan let go; `powerRides` (curves) doesn't. */
export const noPower = (f: Fitness) => (f.powerLoads ?? f.powerRides) === 0 && f.pmc.every(d => d.tss === 0);
/** What keeps Your fitness from its load, said instead of zeros: an FTP to set (rides with power, none
 *  with a load) before the keyboard's none. */
export const loadMissing = (f: Fitness): "ftp" | "power" | null => noFtp(f) ? "ftp" : noPower(f) ? "power" : null;

/** What changed in the power model since six weeks ago, in words: only the changes past both fits'
 *  error; "" when none is. */
export function changeText(c: ModelChange): string {
  // The change is the ends as said, rounded (250.4 → 260.6 is 250 → 261, up 11 W, not 10).
  const cp = [Math.round(c.cp.from), Math.round(c.cp.to)], kj = [Math.round(c.wPrime.from / 100) / 10, Math.round(c.wPrime.to / 100) / 10];
  const parts = [
    c.cp.beyond ? `critical power ${c.cp.to > c.cp.from ? "up" : "down"} ${Math.abs(cp[1] - cp[0])} W (${cp[0]} → ${cp[1]})` : "",
    c.wPrime.beyond ? `W′ ${c.wPrime.to > c.wPrime.from ? "up" : "down"} ${Math.abs(kj[1] - kj[0]).toFixed(1)} kJ (${kj[0].toFixed(1)} → ${kj[1].toFixed(1)})` : "",
  ].filter(Boolean);
  if (!parts.length) return "";
  return `Since ${new Date(c.since).toLocaleDateString(undefined, { day: "numeric", month: "short" })}: ${parts.join("; ")}, more than the model's error.`;
}
