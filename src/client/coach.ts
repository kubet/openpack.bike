// Runs the coach of a Work me out session (coachAdapter.ts) on the ride's clock: the heart rate,
// cadence and watts in, the session's intensity and recoveries out, and its last word for the
// workout panel. The heart it learns is kept (this browser) as the rider's usual: the next session
// starts from it and checks the warm-up against it.
import { create } from "zustand";
import { readCoachId, type CoachGoal, type CoachMinutes, type CoachStep } from "@shared/coachPlan";
import { COACH_BIAS, CoachAdapter, hrMaxFor } from "./coachAdapter";
import { workoutAt } from "@shared/workout";
import { useWorkout, setBias, extendStep } from "./workoutPlayer";
import { useGame } from "./store";
import { selectedTelemetry, useSensors } from "./ble/state";
import { freshMetric } from "./rideEffort";
import type { HeartParams } from "./heartModel";
import { useAccount } from "./account";
import { fetchFitness } from "./accountAnalysis";

const HEART_KEY = "op:heart";
/** The rider's usual heart (heartModel.ts), from earlier sessions; null before the first. */
export function usualHeart(): HeartParams | null {
  try { const v = JSON.parse(localStorage.getItem(HEART_KEY) ?? "null"); return v && [v.a, v.b, v.tau].every(Number.isFinite) ? { a: v.a, b: v.b, tau: v.tau } : null; } catch { return null; }
}
/** Kept once a session has ridden 15 minutes with the heart learned, a third of the way to the new
 *  one each time (one odd day doesn't make the rider's usual). */
function keepHeart(now: HeartParams) {
  const old = usualHeart(), mix = (o: number, n: number) => Math.round((old ? o + (n - o) / 3 : n) * 1000) / 1000;
  try { localStorage.setItem(HEART_KEY, JSON.stringify({ a: mix(old?.a ?? 0, now.a), b: mix(old?.b ?? 0, now.b), tau: mix(old?.tau ?? 0, now.tau) })); } catch { /* kept for this ride only */ }
}
const KEEP_AFTER_S = 15 * 60;
let ridden = 0, kept = false;

/** The coach's last word, for the workout panel. */
export const useCoach = create<{ note: string | null; at: number; hrMax: number; hrOwn: boolean }>(() => ({ note: null, at: 0, hrMax: 185, hrOwn: false }));

let adapter: CoachAdapter | null = null, sessionId: string | null = null;
/** A heart over the session's maximum: how long (s), and its lowest. */
let overMax = { s: 0, low: Infinity };
const HR_MAX_CAP = 220;
/** The maximum the rider had set when the session took theirs (null: none). */
let setMax: number | null = null;

/** Each ride tick: steers a Work me out session while its clock runs. */
export function tickCoach(dt: number, counting: boolean) {
  const w = useWorkout.getState();
  if (!w.workout || w.done || !readCoachId(w.id)) { adapter = null; sessionId = null; return; }
  if (sessionId !== w.id) {
    const g = useGame.getState(), hrMax = g.myHrMax ?? hrMaxFor(g.myAge);
    adapter = new CoachAdapter({ heart: usualHeart(), ftp: g.myFtp, hrMax }); sessionId = w.id; overMax = { s: 0, low: Infinity }; ridden = 0; kept = false;
    setMax = g.myHrMax; useCoach.setState({ note: null, hrMax, hrOwn: g.myHrMax !== null });
    // A signed-in rider's power model (Ride Lab, from their measured rides): the coach keeps their W′,
    // at the rate their hardest interval rides showed it comes back.
    if (useAccount.getState().status === "signedIn") {
      const forSession = adapter;
      void fetchFitness().then(f => { if (f?.model.ok && adapter === forSession) forSession.setPower({ cp: f.model.cp, wPrime: f.model.wPrime, recovery: f.recovery?.r }); }).catch(() => {});
    }
  }
  // A maximum set (or cleared) during the session is the rider's word from then on.
  const g = useGame.getState();
  if (g.myHrMax !== setMax) { setMax = g.myHrMax; useCoach.setState({ hrMax: g.myHrMax ?? hrMaxFor(g.myAge), hrOwn: g.myHrMax !== null }); }
  if (!counting) return;
  const at = workoutAt(w.workout, w.elapsed, useGame.getState().myFtp, w.bias);
  if (!at) return;
  const now = performance.now(), t = selectedTelemetry(now);
  const hr = t.heartRate && t.heartRate > 0 ? t.heartRate : undefined, cadence = freshMetric(t.cadence, now) ? t.cadence!.value : undefined;
  const power = freshMetric(t.power, now) ? t.power!.value : undefined;
  // A heart over the estimate, held 15 s, is the rider's own maximum (the lowest of that spell, at most
  // 220): a strap's spike for a second or two is not, and would make the session's bands unreachable.
  const hrMax = useCoach.getState().hrMax;
  if (hr !== undefined && hr > hrMax) {
    overMax.s += dt; overMax.low = Math.min(overMax.low, hr);
    if (overMax.s >= 15) { useCoach.setState({ hrMax: Math.min(HR_MAX_CAP, Math.round(overMax.low)), hrOwn: true }); overMax = { s: 0, low: Infinity }; }
  } else overMax = { s: 0, low: Infinity };
  const action = adapter!.step({ dt, index: at.index, step: at.step as CoachStep, left: at.left, hr, cadence, hrMax: useCoach.getState().hrMax, hrOwn: useCoach.getState().hrOwn, power, target: at.watts, bias: w.bias });
  ridden += dt;
  if (!kept && ridden >= KEEP_AFTER_S && adapter!.heart?.trusted()) { kept = true; keepHeart(adapter!.heart.params()!); }
  if (!action) return;
  if (action.bias) setBias(Math.max(COACH_BIAS[0], Math.min(COACH_BIAS[1], w.bias + action.bias)));
  if (action.extend) extendStep(action.extend);
  if (action.note) useCoach.setState({ note: action.note, at: now });
}

/** What a session needs that isn't there: a smart trainer for every one (it works the legs through
 *  the trainer), a heart-rate strap for All out and for riding until you stop (the coach steers
 *  those by the heart, and keeps them safe); null: ready. */
export function coachMissing(goal: CoachGoal, minutes: CoachMinutes, s = useSensors.getState()): string | null {
  const trainer = s.devices.find(d => d.id === s.sources.control);
  if (!trainer?.capabilities.erg) return "a smart trainer";
  if ((goal === "allout" || minutes === 0) && !s.sources.hr) return "a heart-rate strap";
  return null;
}
