// A workout ridden on any route. Its clock runs with the ride's (a paused ride pauses it); each
// second the target goes to the trainer in ERG, or as the coach's wind in smart gears (Work me out:
// the target is what the rider's own cadence costs, and spinning faster costs more), or to the pace
// partner, to chase it (TPV's most-voted idea: ride the targets without ERG). Stopping puts the
// rider's own settings back.
import { create } from "zustand";
import { sanitizeWorkout, stepStart, workoutAt, workoutDuration, type Workout } from "@shared/workout";
import { ftpTestOf } from "@shared/plans";
import { notePlanDone } from "./trainingPlan";
import type { GroupWorkout } from "@shared/protocol";
import { bleManager } from "./ble/manager";
import { holdControlForSession, holdStepCadence, selectedTelemetry, useSensors, type ControlPreference } from "./ble/state";
import { liveRef, useGame } from "./store";
import type { SavedWorkout } from "./rideRecorder";
import { startWheel } from "./wheelGame";

export type WorkoutMode = "erg" | "chase" | "wind";
/** Intensity: 50-150 % of every target, in 5 % steps. */
export const BIAS_MIN = .5, BIAS_MAX = 1.5;

interface Before { preference: ControlPreference; ergWatts: number; pacer: number | null; hrTarget?: number | null }

// A workout's targets and choices hold for the session only: the rider's own saved settings stay as
// they were (a closed tab mid-interval must not leave the next ride in ERG at its watts).
const holdControl = (preference: ControlPreference) => bleManager.configureControl(preference, false).catch(() => {});
const holdWatts = (watts: number) => useSensors.setState({ ergWatts: Math.max(0, Math.min(600, Math.round(watts))) });
/** The rider's own settings back, as they were before the workout (session state; the saved ones
 *  never changed). The ride over (its trainer let go), only the session's state: not the trainer. */
function giveBack(b: Before) {
  holdControlForSession(false);
  useSensors.setState({ ergWatts: b.ergWatts, ...(b.hrTarget !== undefined ? { hrTarget: b.hrTarget } : {}) });
  if (useSensors.getState().controlPreference !== b.preference) {
    if (useSensors.getState().rideActive) holdControl(b.preference);
    else useSensors.setState({ controlPreference: b.preference });
  }
  useGame.getState().holdPacerWkg(b.pacer);
}
interface WorkoutState {
  workout: Workout | null;
  id: string | null;
  /** Seconds into the workout. */
  elapsed: number;
  mode: WorkoutMode;
  bias: number;
  done: boolean;
  /** An FTP test: its best window's average power so far (the ramp's minute, the 20-minute test's
   *  20), and the FTP it gives. */
  best: number;
  newFtp: number | null;
  /** A free step's average power so far (an all-out effort's number to ride by); null off one. */
  freeAvg: number | null;
  /** Seconds of it ridden (skips not counted). */
  ridden: number;
}
/** A workout ridden this much of its length (not skipped through) counts as done. */
export const RIDDEN_SHARE = .75;
export const useWorkout = create<WorkoutState>(() => ({ workout: null, id: null, elapsed: 0, mode: "erg", bias: 1, done: false, best: 0, newFtp: null, freeAvg: null, ridden: 0 }));

/** The target last applied: watts, null for a free-ride step, undefined when nothing is applied yet.
 *  `wanted`: how the workout asked to be ridden when the trainer couldn't yet (a resumed ride, a
 *  trainer still connecting): chase until it can, then that. */
let before: Before | null = null, lastSent: number | null | undefined, wanted: WorkoutMode | null = null;
/** An FTP test's rolling window of power, a tick a sample (watts; NaN: not measured, which breaks
 *  any window it is in), the sum of its measured watts and its unmeasured ticks. */
let span: number[] = [], spanSum = 0, spanBad = 0;
/** A test's FTP from its best window, held to what setFtp keeps (645 W was shown, 600 saved). */
const testFtp = (best: number, share: number) => Math.round(Math.max(50, Math.min(600, best * share)));
const clearSpan = () => { span = []; spanSum = 0; spanBad = 0; };
/** The free step being averaged (its index), and its watts × seconds and seconds so far. */
let freeIndex: number | null = null, freeSum = 0, freeS = 0;

/** Can the trainer ride targets as the coach's wind (smart gears, which need cadence)? */
export function windAvailable() { return ergAvailable() && !!useSensors.getState().sources.cadence; }
/** Smart gears for the coach's wind: auto gears keep the cadence comfortable. */
const GEARS: ControlPreference = "auto";

/** Can this setup hold targets on the trainer? */
export function ergAvailable() {
  const s = useSensors.getState(), device = s.devices.find(d => d.id === s.sources.control);
  return s.mode === "trainer" && !!device?.capabilities.erg;
}

/** The session ridden in this ride (its id, kept after it is done and closed: the ride is still that
 *  session's for the saves, the log and tomorrow's pick), by the ride it was started in. */
let session: { id: string; ride: number } | null = null;
export function rideSession(): string | undefined {
  const w = useWorkout.getState();
  return w.id && w.id !== GROUP_WORKOUT_ID ? w.id : session && session.ride === useGame.getState().rideStartTime ? session.id : undefined;
}

/** `prefer`: how to ride its targets when the setup can (a Work me out session prefers the wind). */
export function startWorkout(id: string, workout: Workout, prefer: WorkoutMode = "erg") {
  stopWorkout();
  if (id !== GROUP_WORKOUT_ID) session = { id, ride: useGame.getState().rideStartTime };
  // A workout sets the watts: riding by heart rate pauses for it (and comes back after).
  const s = useSensors.getState();
  before = { preference: s.controlPreference, ergWatts: s.ergWatts, pacer: useGame.getState().pacerWkg, hrTarget: s.hrTarget };
  holdControlForSession(true);
  if (s.hrTarget !== null) useSensors.setState({ hrTarget: null });
  lastSent = undefined; clearSpan(); freeIndex = null;
  const mode: WorkoutMode = prefer === "chase" ? "chase" : prefer === "wind" && windAvailable() ? "wind" : ergAvailable() ? "erg" : "chase";
  wanted = mode === "chase" && prefer !== "chase" ? prefer : null;
  startWheel(false);
  useWorkout.setState({ workout, id, elapsed: 0, mode, bias: 1, done: false, best: 0, newFtp: null, freeAvg: null, ridden: 0 });
  if (mode === "erg") holdControl("erg");
  if (mode === "wind") holdControl(GEARS);
}

/** The workout under way, for the saved ride (none once it is done). */
export function workoutSnapshot(): SavedWorkout | undefined {
  const w = useWorkout.getState();
  if (!w.workout || !w.id || w.done) return undefined;
  return { id: w.id, workout: w.workout, elapsed: w.elapsed, mode: w.mode, bias: w.bias, ...(before ? { before: { ...before } } : {}), ...(w.best > 0 ? { best: w.best } : {}) };
}

/** A saved ride's workout, carried on at its step: in ERG when the trainer can hold it (else chase,
 *  until the trainer is back), and with the settings from before it to give back when it ends. */
export function resumeWorkout(saved: SavedWorkout) {
  if (!Array.isArray(saved?.workout?.steps) || !saved.workout.steps.length || !Number.isFinite(saved.elapsed)) return;
  stopWorkout();
  if (saved.id !== GROUP_WORKOUT_ID) session = { id: saved.id, ride: useGame.getState().rideStartTime };
  const s = useSensors.getState();
  before = saved.before ? { preference: saved.before.preference as ControlPreference, ergWatts: saved.before.ergWatts, pacer: saved.before.pacer, ...(saved.before.hrTarget !== undefined ? { hrTarget: saved.before.hrTarget } : {}) } : { preference: s.controlPreference, ergWatts: s.ergWatts, pacer: useGame.getState().pacerWkg, hrTarget: s.hrTarget };
  holdControlForSession(true);
  if (s.hrTarget !== null) useSensors.setState({ hrTarget: null });
  lastSent = undefined; clearSpan(); freeIndex = null;
  const mode: WorkoutMode = saved.mode === "wind" && windAvailable() ? "wind" : saved.mode !== "chase" && ergAvailable() ? "erg" : "chase";
  wanted = mode === "chase" && saved.mode !== "chase" ? saved.mode : null;
  // An FTP test's best carries on (a reload doesn't lose the minutes ridden; bestMinute: saved by a
  // ramp test before the 20-minute test came).
  const test = ftpTestOf(saved.id), kept = Number(saved.best ?? saved.bestMinute), best = test && kept > 0 && kept < 2000 ? kept : 0;
  useWorkout.setState({ workout: saved.workout, id: saved.id, elapsed: Math.max(0, Math.min(workoutDuration(saved.workout), saved.elapsed)), mode, bias: Math.max(BIAS_MIN, Math.min(BIAS_MAX, saved.bias)), done: false, best, newFtp: test && best > 0 ? testFtp(best, test.share) : null, freeAvg: null, ridden: Math.max(0, Math.min(workoutDuration(saved.workout), saved.elapsed)) });
  if (mode === "erg") holdControl("erg");
  if (mode === "wind") holdControl(GEARS);
}

/** A private room's group workout (its host's, GroupWorkout): ridden on the room's clock, so every
 *  rider is at the same second. `leftGroup`: one this rider left, not taken up again. */
export const GROUP_WORKOUT_ID = "group";
let group: GroupWorkout | null = null, groupId: number | null = null, leftGroup: number | null = null;
export function followGroup(next: GroupWorkout | null) {
  group = next;
  const w = useWorkout.getState();
  // Over (stopped, or ended by the room after its last second): a finished one's card stays to close.
  // None (ended, or a room started anew, its ids from 1 again): none this rider left either.
  if (!next) { groupId = leftGroup = null; if (w.id === GROUP_WORKOUT_ID && !w.done) stopWorkout(); return; }
  if (next.id === leftGroup || (w.id === GROUP_WORKOUT_ID && groupId === next.id)) return;
  // The rider's own FTP test under way stays theirs: the room's workout is left to the others.
  if (ftpTestOf(w.id) && w.workout && !w.done) { leftGroup = next.id; return; }
  const workout = sanitizeWorkout(next.workout);
  // One already ridden to its end (arriving as the room ends it) isn't taken up.
  if (!workout || groupElapsed(next) >= workoutDuration(workout)) return;
  startWorkout(GROUP_WORKOUT_ID, workout);
  groupId = next.id;
}

/** Seconds into the group workout on the room's clock (the server's time, from the snapshots). */
export function groupElapsed(g: GroupWorkout, now = Date.now() + liveRef.serverOffset) { return Math.max(0, ((g.pausedAt ?? now) - g.startAt) / 1000); }

/** Rides the current step again from its start. */
export function repeatStep() { skipStep(0); }

/** Adds `seconds` to the current step (a longer interval, or more recovery). */
export function extendStep(seconds = 60) {
  const { workout, elapsed } = useWorkout.getState();
  if (!workout) return;
  const at = workoutAt(workout, elapsed, 1);
  if (!at) return;
  const steps = workout.steps.map((s, i) => i === at.index ? { ...s, duration: Math.min(4 * 3600, s.duration + seconds) } : s);
  lastSent = undefined;
  useWorkout.setState({ workout: { ...workout, steps } });
}

/** Ends the workout and puts the rider's own resistance, ERG target and pace partner back. */
export function stopWorkout() {
  const { workout, id } = useWorkout.getState();
  // Stopping the room's group workout here leaves it: its next change doesn't take this rider back.
  if (id === GROUP_WORKOUT_ID) leftGroup = groupId;
  bleManager.setCoachWatts(null);
  if (workout && before) giveBack(before);
  before = null; lastSent = undefined; wanted = null;
  holdControlForSession(false);
  startWheel(false);
  useWorkout.setState({ workout: null, id: null, elapsed: 0, done: false });
}

/** The rider ends the workout: an FTP test is done (its FTP shown to save, or why there is none);
 *  any other stops. (A ramp test ends when the legs do: its description says to stop.) */
export function endWorkout() {
  const w = useWorkout.getState();
  if (ftpTestOf(w.id) && !w.done) finish();
  else stopWorkout();
}

export function setWorkoutMode(mode: WorkoutMode) {
  const state = useWorkout.getState();
  if (!state.workout || state.mode === mode || (mode === "erg" && !ergAvailable())) return;
  if (mode === "wind" && !windAvailable()) return;
  wanted = null;
  lastSent = undefined;
  useWorkout.setState({ mode });
  // Hold the wheel is ridden on the legs: ERG or the coach's wind ends the game.
  if (mode !== "chase") startWheel(false);
  if (mode !== "wind") bleManager.setCoachWatts(null);
  if (mode === "erg") { holdControl("erg"); if (before) useGame.getState().holdPacerWkg(before.pacer); }
  else if (mode === "wind") { holdControl(GEARS); if (before) useGame.getState().holdPacerWkg(before.pacer); }
  else if (before) holdControl(before.preference === "erg" ? "auto" : before.preference);
}

export function setBias(bias: number) {
  lastSent = undefined;
  useWorkout.setState({ bias: Math.round(Math.max(BIAS_MIN, Math.min(BIAS_MAX, bias)) * 20) / 20 });
}

/** Jumps to the start of the step `delta` steps away (a skipped segment can be ridden again). */
export function skipStep(delta: number) {
  const { workout, elapsed } = useWorkout.getState();
  if (!workout) return;
  const at = workoutAt(workout, elapsed, 1), next = (at?.index ?? workout.steps.length - 1) + delta;
  lastSent = undefined; freeIndex = null;
  // On past the last step: the workout's end (it finishes on the next tick), not the last step again.
  if (next >= workout.steps.length) { useWorkout.setState({ elapsed: workoutDuration(workout) }); return; }
  useWorkout.setState({ elapsed: stepStart(workout, Math.max(0, next)), done: false });
}

/** Called on every HUD tick: advances the workout while the ride clock runs, sends the target. */
export function tickWorkout(dt: number, counting: boolean) {
  const state = useWorkout.getState();
  if (!state.workout || state.done) return;
  // The trainer is back (or ready at last): the workout rides as it asked to.
  if (wanted && state.mode === "chase") { const m = wanted === "wind" && windAvailable() ? "wind" : ergAvailable() ? "erg" : null; if (m) setWorkoutMode(m); }
  const ftp = useGame.getState().myFtp;
  // The room's group workout runs on the room's clock, whatever this rider's ride does; ridden, the
  // seconds of it this rider's clock ran (none counted, every finished one said "0:00 ridden").
  if (state.id === GROUP_WORKOUT_ID && group) {
    const elapsed = Math.min(workoutDuration(state.workout), groupElapsed(group));
    // (A tick's dt while the room's clock runs, at most to where it is: by the room's own steps, uneven
    // ticks undercounted a whole 600 s workout as 420.)
    useWorkout.setState({ elapsed, ...(counting && group.pausedAt === null && state.elapsed < workoutDuration(state.workout) ? { ridden: Math.min(elapsed, state.ridden + dt) } : {}) });
  }
  // A test paused is a test broken: its efforts either side aren't one (10 min, the menu open 10, 10
  // more: "Your FTP: 304 W" from two 10-minute efforts).
  else if (!counting) { if (span.length) clearSpan(); }
  else {
    const elapsed = Math.min(workoutDuration(state.workout), state.elapsed + dt);
    // An FTP test: the best rolling window of measured power (a smart trainer or power meter). The
    // keyboard's watts aren't the rider's, nor a basic trainer's guess from wheel speed: a second
    // of either breaks the window, as one outside a test's free block does (inFree), and one of a
    // signal lost (the watts fading to 0 aren't the rider's: 20 min at 300 W with a 60 s dropout, 271).
    const test = ftpTestOf(state.id);
    let best = state.best;
    if (test && dt > 0) {
      const step = workoutAt(state.workout, elapsed, 1), inTest = (!test.inFree || !!step?.step.free) && (step?.index ?? 0) >= (test.fromStep ?? 0);
      const p = inTest && liveRef.inputSource === "trainer" && liveRef.inputSignal === "live" && !selectedTelemetry().powerDevice?.estimated ? liveRef.myPower : NaN;
      // The HUD's ticks are even (rideEngine.ts): the window is a count of them.
      const n = Math.round(test.seconds / dt);
      span.push(p);
      if (Number.isFinite(p)) spanSum += p; else spanBad++;
      while (span.length > n) { const old = span.shift()!; if (Number.isFinite(old)) spanSum -= old; else spanBad--; }
      if (span.length === n && !spanBad) best = Math.max(best, spanSum / n);
    }
    useWorkout.setState({ elapsed, best, ridden: state.ridden + (elapsed - state.elapsed), ...(test && best > 0 ? { newFtp: testFtp(best, test.share) } : {}) });
  }
  const now = useWorkout.getState(), at = workoutAt(now.workout!, now.elapsed, ftp, now.bias);
  if (!at) { finish(); return; }
  // Its cadence for auto gears (chasing a torque block at 50 rpm, they'd shift it back up to 85).
  holdStepCadence(at.step.cadence ?? null);
  // A free step's average so far, from its start (or from where it was skipped back to).
  if (at.step.free) {
    if (freeIndex !== at.index) { freeIndex = at.index; freeSum = 0; freeS = 0; }
    if (counting && dt > 0) { freeSum += liveRef.myPower * dt; freeS += dt; useWorkout.setState({ freeAvg: freeSum / freeS }); }
  } else if (freeIndex !== null) { freeIndex = null; useWorkout.setState({ freeAvg: null }); }
  if (at.watts === lastSent) return;
  lastSent = at.watts;
  if (now.mode === "erg") {
    // A free-ride block gives the rider their own feel back; the next step takes ERG again.
    if (at.watts === null) { if (before) holdControl(before.preference === "erg" ? "auto" : before.preference); }
    else {
      if (useSensors.getState().controlPreference !== "erg") holdControl("erg");
      holdWatts(at.watts);
    }
  } else if (now.mode === "wind") {
    // A free-ride block: the road's own wind; the next step brings the coach's back.
    if (at.watts !== null && useSensors.getState().controlPreference !== GEARS) holdControl(GEARS);
    bleManager.setCoachWatts(at.watts);
  } else {
    useGame.getState().holdPacerWkg(at.watts === null ? null : at.watts / liveRef.myWeightKg);
  }
}

/** The last step is done: the rider's own settings come back; the panel shows the result. */
function finish() {
  useWorkout.setState({ done: true });
  // A plan's session ridden (most of it, not skipped through) counts as done (trainingPlan.ts); a
  // test once its FTP is saved (WorkoutPanel).
  const w = useWorkout.getState();
  if (!ftpTestOf(w.id) && w.workout && w.ridden >= workoutDuration(w.workout) * RIDDEN_SHARE) notePlanDone(w.id);
  bleManager.setCoachWatts(null);
  wanted = null;
  if (before) { const b = before; before = null; giveBack(b); }
  holdControlForSession(false);
}
