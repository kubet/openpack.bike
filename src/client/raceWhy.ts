// Why a race went as it did, in one line under the rider's result (the companion's word after a
// race; research/companion-community.md: riders work this out by hand in forum threads, "same W/kg
// as the winner, 12th"). From what the game saw: every entrant's progress a second apart while the
// race ran (recorded here, in memory, for this race only), and the rider's own seconds (power and
// the watts the draft saved). Up to three facts, all counted by code: where the gap to the winner
// grew most (or, for the winner, where they won it), with the road's grade there; the W′ the rider
// had left going into the final, when it was little (with their power model: Skiba's balance at
// their own recovery rate); and how much of the race they rode out of the draft. Nothing about how
// the rider felt.
import type { RaceView } from "@shared/protocol";

/** Every entrant's progress (m) at each recorded second (ms since the start). */
export interface RaceTrace { id: number; startAt: number; distance: number; t: number[]; progress: Record<string, number[]> }

let trace: RaceTrace | null = null;

/** One tick while a race runs: each entrant's progress (null: not on the road this tick). */
export function recordRaceTick(race: RaceView, now: number, progressOf: (id: string) => number | null) {
  if (race.phase !== "racing") return;
  // A race is its id and its start: every quick race's room counts its races from 1.
  if (!trace || trace.id !== race.id || trace.startAt !== race.startAt) trace = { id: race.id, startAt: race.startAt, distance: race.distance, t: [], progress: {} };
  const at = now - race.startAt;
  if (at < 0 || (trace.t.length && at - trace.t[trace.t.length - 1] < 900)) return;
  const i = trace.t.length;
  trace.t.push(at);
  for (const e of race.entrants) {
    const p = progressOf(e.id), row = trace.progress[e.id] ??= [];
    while (row.length < i) row.push(NaN);
    row.push(p === null ? NaN : Math.max(0, Math.min(race.distance, p)));
  }
}
export const raceTrace = () => trace;

/** When the series first reached `d` (ms since the start, interpolated), or NaN. */
function timeAt(t: readonly number[], p: readonly number[], d: number): number {
  let prevT = NaN, prevP = NaN;
  for (let i = 0; i < t.length; i++) {
    if (!Number.isFinite(p[i])) continue;
    if (p[i] >= d) return Number.isFinite(prevP) && p[i] > prevP ? prevT + (t[i] - prevT) * (d - prevP) / (p[i] - prevP) : t[i];
    prevT = t[i]; prevP = p[i];
  }
  return NaN;
}

/** The rider's own seconds of the race: power (W), draft saved (W), ride distance (m), altitude (m). */
export interface RaceSecond { t: number; p?: number; dr?: number; d: number; alt: number }

/** W′ left going into a race's final under this share is worth saying. */
export const LOW_W = .3;

/** The line, or null when the race gave too little to say (a solo race, no trace). `km` formats a
 *  distance from the start (m) in the rider's units; `final`: the share of W′ the rider had left
 *  `toGo` metres from the line, when their power model is known. */
export function raceWhy(tr: RaceTrace, me: { id: string; finishMs: number }, rival: { id: string; name: string; finishMs: number } | null, seconds: readonly RaceSecond[], km: (m: number) => string, final?: { share: number; toGo: number } | null): string | null {
  const facts: string[] = [];
  // Where the gap grew most, over a fifth of the race (or, the winner, where they won it).
  const mine = tr.progress[me.id], theirs = rival && tr.progress[rival.id];
  if (mine && theirs && tr.t.length >= 10) {
    const won = me.finishMs < rival!.finishMs, steps = 50, span = tr.distance / 5, at = (d: number) => timeAt(tr.t, mine, d) - timeAt(tr.t, theirs, d);
    let best: { from: number; to: number; by: number } | null = null;
    for (let k = 0; k + span / (tr.distance / steps) <= steps; k++) {
      const from = k * tr.distance / steps, to = from + span, by = (at(to) - at(from)) / 1000;
      if (!Number.isFinite(by)) continue;
      const better = won ? -by : by;
      if (!best || better > (won ? -best.by : best.by)) best = { from, to, by };
    }
    if (best && Math.abs(best.by) >= 2) {
      const grade = gradeOver(seconds, best.from, best.to), where = `from ${km(best.from)} to ${km(best.to)}${grade >= 2.5 ? ` (${Math.round(grade)} % up)` : grade <= -2.5 ? " (downhill)" : ""}`;
      facts.push(won ? `Won it ${where}: +${Math.round(-best.by)} s on ${rival!.name}` : `Lost ${Math.round(best.by)} s to ${rival!.name} ${where}`);
    }
  }
  // Into the final with little W′ left.
  if (final && final.share < LOW_W) facts.push(`W′ at ${Math.max(0, Math.round(final.share * 100))} % with ${km(final.toGo)} to go`);
  // Out of the draft: seconds pedalled where the draft saved under 8 % of the effort.
  const pedalled = seconds.filter(s => (s.p ?? 0) > 50 && s.dr !== undefined);
  if (pedalled.length >= 30) facts.push(`${Math.round(pedalled.filter(s => s.dr! / (s.p! + s.dr!) < .08).length / pedalled.length * 100)} % of the race out of the draft`);
  return facts.length ? `${facts.join("; ")}.` : null;
}

/** The grade (%) of the race's road between two distances from the start, from the rider's own
 *  altitude (their ride distance at the start plus the race's). */
function gradeOver(seconds: readonly RaceSecond[], from: number, to: number): number {
  if (seconds.length < 2) return 0;
  const d0 = seconds[0].d, altAt = (d: number) => { const s = seconds.find(x => x.d - d0 >= d) ?? seconds[seconds.length - 1]; return s.alt; };
  return to > from ? (altAt(to) - altAt(from)) / (to - from) * 100 : 0;
}

/** The rider's W′ balance (J) second by second, from full: above CP it drains by the work above it;
 *  below, it comes back toward full with time constant W′/(R·(CP − P)), R their recovery rate
 *  (backend/internal/analysis/curve.go, recovery.go); a step over 2.5 s is a pause, recovered at 0 W
 *  but its last second (as the backend's gapS), a second without power leaves it as it was. Fed one
 *  recorded second at a time, it returns the balance after it. */
export function wPrimeTracker(m: { cp: number; wPrime: number; recovery?: number }): (second: { t: number; p?: number }) => number {
  const rate = m.recovery ?? 1;
  let w = m.wPrime, last: number | null = null;
  const step = (p: number, dt: number) => { w = Math.min(m.wPrime, p > m.cp ? w - (p - m.cp) * dt : m.wPrime - (m.wPrime - w) * Math.exp(-rate * (m.cp - p) * dt / m.wPrime)); };
  return second => {
    let dt = last === null ? 1 : (second.t - last) / 1000;
    last = second.t;
    if (dt > 2.5) { step(0, dt - 1); dt = 1; }
    const p = second.p;
    if (p !== undefined && Number.isFinite(p)) step(p, dt);
    return w;
  };
}

/** The rider's W′ balance (J) at each of these seconds (wPrimeTracker). */
export function wPrimeBalance(seconds: readonly { t: number; p?: number }[], m: { cp: number; wPrime: number; recovery?: number }): number[] {
  const next = wPrimeTracker(m);
  return seconds.map(next);
}
