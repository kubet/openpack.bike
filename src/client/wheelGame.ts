// Hold the wheel (the owner's Work me out game: "if you get dropped you lose"): the pace partner
// rides the session's watts, steered as ever by the coach (heart rate, cadence: coachAdapter.ts), and
// the rider must stay on its wheel. Gapped by WARN_M a countdown runs (held while the rider is closing
// the gap); gapped through it, or ever DROP_M behind, the rider is dropped and the game is lost (the
// session rides on).
// Held to the end, the wheel is held. Pure rules here (wheelStep); the ride's tick feeds it the gap
// to the pace partner (tickWheel).
import { create } from "zustand";

/** Behind the wheel by this much (m), the countdown runs; this much, dropped at once; this long
 *  (s) behind by WARN_M, dropped. */
export const WARN_M = 20, DROP_M = 50, WARN_S = 15;
/** Closing faster than this (m/s), the countdown holds. */
export const CLOSING_MS = .3;

export type WheelState = "off" | "on" | "gapped" | "dropped" | "held";
export interface Wheel {
  state: WheelState;
  /** Metres behind the pace partner (negative: ahead); null until it is on the road. */
  gap: number | null;
  /** Seconds gapped by WARN_M so far. */
  gappedFor: number;
  /** Seconds ridden on the wheel this session. */
  heldS: number;
}

export const WHEEL_OFF: Wheel = { state: "off", gap: null, gappedFor: 0, heldS: 0 };

/** One tick of the game: `gap` the metres behind the wheel now (null: the partner not there yet). */
export function wheelStep(w: Wheel, gap: number | null, dt: number, done: boolean): Wheel {
  if (w.state === "off" || w.state === "dropped" || w.state === "held") return w;
  if (done) return { ...w, state: "held" };
  if (gap === null) return { ...w, gap };
  const closing = w.gap !== null && (w.gap - gap) / dt >= CLOSING_MS;
  const gappedFor = gap > WARN_M ? w.gappedFor + (closing ? 0 : dt) : 0;
  if (gap > DROP_M || gappedFor >= WARN_S) return { ...w, gap, gappedFor, state: "dropped" };
  return { state: gap > WARN_M ? "gapped" : "on", gap, gappedFor, heldS: w.heldS + dt };
}

export const useWheel = create<Wheel>(() => WHEEL_OFF);

/** A session ridden as the game starts it; any other ends it. */
export function startWheel(on: boolean) { useWheel.setState(on ? { ...WHEEL_OFF, state: "on" } : WHEEL_OFF); }

/** The ride's tick: the game on, from the gap to the pace partner. */
export function tickWheel(gap: number | null, dt: number, counting: boolean, done: boolean) {
  const w = useWheel.getState();
  if (w.state === "off" || !counting && !done) return;
  const next = wheelStep(w, gap, dt, done);
  if (next !== w) useWheel.setState(next);
}

/** The best a rider has held the wheel on a session (s), kept in this browser; true when `held` beats it. */
export function noteWheelBest(session: string, held: number): { best: number; beaten: boolean } {
  const key = `op:wheel:${session}`;
  let best = 0;
  try { best = Number(localStorage.getItem(key)) || 0; } catch { /* storage unavailable */ }
  if (held <= best) return { best, beaten: false };
  try { localStorage.setItem(key, String(Math.round(held))); } catch { /* kept for the ride only */ }
  return { best: held, beaten: true };
}
