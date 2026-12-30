// The workout on the HUD: the target now and what's next, time left in the step, the whole
// workout as a strip of blocks with where you are, and its controls (skip back or on, ERG, the
// coach's wind or chase the pace partner, intensity, stop). An FTP test ends with the FTP it
// found; a Work me out session names its block, the heart rate it should bring, and the coach's
// last word.
import { useGame } from "../store";
import { RIDDEN_SHARE, useWorkout, stopWorkout, endWorkout, skipStep, repeatStep, extendStep, setWorkoutMode, setBias, ergAvailable, windAvailable, BIAS_MIN, BIAS_MAX, GROUP_WORKOUT_ID } from "../workoutPlayer";
import { readCoachId, type CoachStep } from "@shared/coachPlan";
import { useCoach } from "../coach";
import { stepStart, workoutAt, workoutDuration, type Workout } from "@shared/workout";
import { ftpTestOf } from "@shared/plans";
import { notePlanDone } from "../trainingPlan";
import { useSensors } from "../ble/state";
import { fmtShort, useUnits } from "../units";
import { formatRideTime } from "./RideSave";
import { useEffect, useMemo, useRef, useState } from "react";
import { CADENCE_OVER, OFF_SHARE, legsHoldTarget, lowRpm, workoutCue } from "../workoutCue";
import { WARN_S, noteWheelBest, useWheel } from "../wheelGame";
import { selectedTelemetry } from "../ble/state";
import { freshMetric } from "../rideEffort";

export function WorkoutPanel() {
  const units = useUnits(u => u.units);
  const w = useWorkout(), ftp = useGame(g => g.myFtp), setFtp = useGame(g => g.setFtp), power3 = useGame(g => g.myPower3s), wheel = useWheel();
  // The room's group workout: its host leads it for everyone (skip, pause, stop); the others ride along.
  const group = useGame(g => g.group), myId = useGame(g => g.myId), groupAction = useGame(g => g.groupAction);
  const inGroup = w.id === GROUP_WORKOUT_ID && !!group, leads = inGroup && group!.host === myId;
  useSensors(s => s.devices);
  const inputMode = useSensors(s => s.mode);
  // On a touch screen the card's controls show once it is tapped, for a while after the last tap
  // (CSS): not a row of small buttons all ride.
  const [tapped, setTapped] = useState(0);
  useEffect(() => { if (!tapped) return; const t = setTimeout(() => setTapped(0), 8000); return () => clearTimeout(t); }, [tapped]);
  // The strip's blocks, drawn again only when one is done (not with every HUD tick).
  const done = w.workout ? stepsDone(w.workout, w.elapsed) : 0;
  const blocks = useMemo(() => w.workout && stripBlocks(w.workout, done), [w.workout, done]);
  if (!w.workout) return null;
  const total = workoutDuration(w.workout), at = workoutAt(w.workout, w.elapsed, ftp, w.bias);
  const erg = ergAvailable(), wind = windAvailable(), coached = !!readCoachId(w.id), test = ftpTestOf(w.id);
  if (w.done || !at) return <section className="hud-workout" aria-label="Workout" data-done="">
    <header><b>{w.workout.name}</b><span>done · {formatRideTime(Math.min(total, w.ridden))} ridden</span></header>
    {test && w.newFtp
      ? <div className="workout-result"><span>Your FTP: <b>{w.newFtp} W</b> (was {ftp} W)</span>
          <button type="button" onClick={() => { setFtp(w.newFtp!); notePlanDone(w.id); stopWorkout(); }}>Save it</button></div>
      : test ? <p>No FTP from this one: it needs {test.seconds === 60 ? "a full minute" : `${test.seconds / 60} full minutes`} of measured power, from a smart trainer or power meter.</p>
      : coached ? <p>{wheel.state === "held" ? "You held the wheel all the way. " : wheel.state === "dropped" ? `Dropped after ${formatRideTime(wheel.heldS)} on the wheel. ` : ""}Finished at {Math.round(w.bias * 100)} % of the plan{w.bias > 1.001 ? ": the coach found more in you." : w.bias < .999 ? ": the coach eased it to fit you today." : ", as planned."}</p>
      : <p>{w.ridden >= total * RIDDEN_SHARE ? "Well ridden." : `${formatRideTime(w.ridden)} of its ${formatRideTime(total)} ridden: skipped steps don't count it done.`}</p>}
    <footer><button type="button" onClick={() => { if (leads) groupAction("stop"); stopWorkout(); }}>Close</button></footer>
  </section>;
  const off = at.watts !== null ? power3 - at.watts : 0, n = w.workout.steps.length;
  // No small print on the card (the owner's): the strip is where the workout stands, the cues say the
  // wheel's gap and what comes next; a step held to a cadence (a torque block's 50 rpm, a spin-up's
  // 110) shows it as big as the rest, where Next is otherwise.
  const block = coached ? at.step as CoachStep : null, paused = inGroup && group!.pausedAt !== null;
  return <><WorkoutCue />
  <section className="hud-workout" aria-label="Workout" data-tapped={tapped ? "" : undefined} onPointerDown={() => setTapped(Date.now())}>
    <header><b>{w.workout.name}</b></header>
    <div className="workout-now" data-cadence={at.step.cadence ? "" : undefined}>
      {/* A free step: its average so far (an all-out effort is ridden by it). */}
      {at.step.free ? <div><small>{w.freeAvg === null ? "Ride free" : "Free · average"}</small><strong>{w.freeAvg === null ? "—" : Math.round(w.freeAvg)}<i>{w.freeAvg === null ? "" : "W"}</i></strong></div>
        : <div><small>Hold</small><strong data-off={at.watts !== null && legsHoldTarget(w.mode, inputMode) && Math.abs(off) > at.watts * OFF_SHARE ? (off > 0 ? "high" : "low") : undefined}>{at.watts}<i>W</i></strong></div>}
      <div><small>{paused ? "Paused" : "Left"}</small><strong>{formatRideTime(at.left)}</strong></div>
      {at.step.cadence ? <div><small>Cadence</small><strong className="workout-cadence">{at.step.cadence}<i>rpm</i></strong></div>
        : <div><small>Next</small><strong className="workout-next">{at.next ? at.nextWatts === null ? "Free" : `${at.nextWatts} W` : "End"}</strong></div>}
    </div>
    {block && <CoachLine block={block} />}
    {/* The workout's own words at their time (a .zwo's text events). */}
    {at.message && <p className="workout-message" role="status">{at.message}</p>}
    <svg className="workout-strip" viewBox={`0 0 ${total} 100`} preserveAspectRatio="none" aria-hidden="true">
      {blocks}
      <line x1={w.elapsed} x2={w.elapsed} y1={0} y2={100} />
    </svg>
    <footer>
      {inGroup ? leads && <>
        <button type="button" aria-label="Back one step" onClick={() => groupAction("seek", stepStart(w.workout!, Math.max(0, at.index - 1)))}>◀</button>
        <button type="button" aria-label="On one step" onClick={() => groupAction("seek", at.index + 1 < n ? stepStart(w.workout!, at.index + 1) : total)}>▶</button>
        <button type="button" aria-label={group!.pausedAt !== null ? "Resume the group" : "Pause the group"} onClick={() => groupAction(group!.pausedAt !== null ? "resume" : "pause")}>{group!.pausedAt !== null ? "▷" : "❚❚"}</button>
      </> : <>
        <button type="button" aria-label="Back one step" onClick={() => skipStep(-1)}>◀</button>
        <button type="button" aria-label="On one step" onClick={() => skipStep(1)}>▶</button>
        <button type="button" aria-label="Ride this step again" title="Ride this step again" onClick={repeatStep}>↺</button>
        <button type="button" aria-label="One more minute of this step" title="One more minute of this step" onClick={() => extendStep(60)}>+1′</button>
      </>}
      <button type="button" aria-pressed={w.mode === "erg"} disabled={!erg && w.mode !== "erg"} title={erg ? "Trainer holds the target" : "Needs a trainer with ERG"} onClick={() => setWorkoutMode("erg")}>ERG</button>
      {coached && <button type="button" aria-pressed={w.mode === "wind"} disabled={!wind && w.mode !== "wind"} title={wind ? "The target as a wind on the road: your own cadence rides it, spinning faster costs more" : "Needs a smart trainer with cadence"} onClick={() => setWorkoutMode("wind")}>Wind</button>}
      <button type="button" aria-pressed={w.mode === "chase"} title="Ride the targets by staying with your pace partner" onClick={() => setWorkoutMode("chase")}>Chase</button>
      <span className="workout-bias"><button type="button" aria-label="Easier" disabled={w.bias <= BIAS_MIN} onClick={() => setBias(w.bias - .05)}>−</button>{Math.round(w.bias * 100)}%<button type="button" aria-label="Harder" disabled={w.bias >= BIAS_MAX} onClick={() => setBias(w.bias + .05)}>+</button></span>
      {leads ? <button type="button" title="Ends it for everyone" onClick={() => groupAction("stop")}>Stop</button>
        : <button type="button" title={inGroup ? "You stop; the others ride on" : undefined} onClick={inGroup ? stopWorkout : endWorkout}>{inGroup ? "Leave" : "Stop"}</button>}
    </footer>
  </section></>;
}

/** Steps whose end the workout has passed (`elapsed` s in). */
function stepsDone(workout: Workout, elapsed: number) {
  let x = 0, n = 0;
  for (const s of workout.steps) { x += s.duration; if (x <= elapsed) n++; else break; }
  return n;
}

/** The workout's blocks on the strip, the first `done` of them done. */
function stripBlocks(workout: Workout, done: number) {
  const peak = Math.max(...workout.steps.map(s => Math.max(s.from, s.to, .3)));
  let x = 0;
  return workout.steps.map((s, i) => { const x0 = x; x += s.duration; const h0 = s.free ? 20 : s.from / peak * 100, h1 = s.free ? 20 : s.to / peak * 100;
    return <polygon key={i} points={`${x0},100 ${x0},${100 - h0} ${x},${100 - h1} ${x},100`} data-zone={s.free ? "free" : zone(Math.max(s.from, s.to))} data-done={i < done} />; });
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** How each way of riding the targets works, said once as the workout starts. */
const MODE_LINE = { erg: "the trainer holds it for you", wind: "the coach's wind sets it: ride at your own cadence", chase: "stay with your pace partner" } as const;

/** The workout's word in the middle of the screen, big (workoutCue.ts): the step coming, counted
 *  down, the step begun, off target for a while, the workout's and the coach's own words. */
function WorkoutCue() {
  const units = useUnits(u => u.units);
  const wheel = useWheel(), dropped = useRef<{ at: number | null; best: number }>({ at: null, best: 0 });
  // The best kept as the game is lost or won (once).
  useEffect(() => { const id = useWorkout.getState().id; if (id && (wheel.state === "dropped" || wheel.state === "held")) dropped.current.best = noteWheelBest(id, wheel.heldS).best; }, [wheel.state]);
  const w = useWorkout(), ftp = useGame(g => g.myFtp), power = useGame(g => g.myPower3s), note = useCoach(c => c.note), noteAt = useCoach(c => c.at), hrMax = useCoach(c => c.hrMax);
  // How long the rider has been off the target, bogging down, over the heart's band (the HUD redraws
  // every tick; counted on the clock).
  const since = useRef<{ off: number | null; low: number | null; high: number | null; fast: number | null }>({ off: null, low: null, high: null, fast: null });
  const spoken = useRef({ key: "", text: "" });
  if (!w.workout || w.done) return null;
  const at = workoutAt(w.workout, w.elapsed, ftp, w.bias), now = performance.now(), t = selectedTelemetry(now), legs = legsHoldTarget(w.mode, t.mode);
  const cadence = freshMetric(t.cadence, now) ? t.cadence!.value : undefined, hr = t.heartRate && t.heartRate > 0 ? t.heartRate : undefined;
  const block = at && readCoachId(w.id) ? at.step as CoachStep : null, hrBand = block?.hr ? [Math.round(block.hr[0] * hrMax), Math.round(block.hr[1] * hrMax)] as [number, number] : undefined;
  const held = (key: "off" | "low" | "high" | "fast", on: boolean) => { if (on) since.current[key] ??= now; else since.current[key] = null; return since.current[key] === null ? 0 : (now - since.current[key]!) / 1000; };
  // (Counted only where the legs hold the watts: a keyboard's half minute under, then a power meter
  // paired, said "Push" on its first second.)
  const offFor = held("off", legs && !!at && at.watts !== null && Math.abs(power - at.watts) > at.watts * OFF_SHARE);
  const lowCadenceFor = held("low", !!at && cadence !== undefined && cadence < lowRpm(at.step)), hrHighFor = held("high", hr !== undefined && !!hrBand && hr > hrBand[1]);
  const highCadenceFor = held("fast", !!at?.step.cadence && cadence !== undefined && cadence > at.step.cadence + CADENCE_OVER);
  let cue = workoutCue(w.workout, w.elapsed, ftp, w.bias, { power, offFor, legsHold: legs, cadence, lowCadenceFor, highCadenceFor, hr, hrBand, hrHighFor });
  // Hold the wheel (wheelGame.ts): gapped, the countdown; dropped, said for a while; above all else.
  if (wheel.state === "dropped") { dropped.current.at ??= now; if (now - dropped.current.at < 7000) cue = { big: "Dropped", small: `held ${clock(wheel.heldS)}${dropped.current.best ? ` · your best ${clock(dropped.current.best)}` : ""} · the session rides on`, tone: "off" }; }
  else { dropped.current.at = null; if (wheel.state === "gapped" && wheel.gap !== null && at?.watts) cue = { big: `Close the gap · ${fmtShort(wheel.gap, units)}`, small: `dropped in ${Math.max(1, Math.ceil(WARN_S - wheel.gappedFor))} s${legs ? ` · hold ${at.watts} W` : ""}`, tone: "off" }; }
  if (cue && at && at.index === 0 && cue.tone !== "count" && w.elapsed < 6) cue = { ...cue, small: `${cue.small} · ${wheel.state === "on" ? "stay on your pace partner's wheel: dropped, you lose" : MODE_LINE[w.mode]}` };
  if (!cue && note && now - noteAt < 6000) cue = { big: note, small: "", tone: "info" };
  // Keyed by its words, not its numbers: a gap or a heart rate changing doesn't replay its entrance (a
  // countdown's each count does). A screen reader hears a cue once, as it comes (its numbers then),
  // not each tick's new number: the spoken line changes only with the key.
  const key = cue ? (cue.tone === "count" ? cue.big : `${cue.tone}${cue.big.replace(/\d+/g, "#")}`) : "";
  if (cue && key !== spoken.current.key) spoken.current = { key, text: `${cue.big}${cue.small ? `. ${cue.small}` : ""}` };
  return <>
    <span className="sr-only" role="status" aria-live="polite">{spoken.current.text}</span>
    {cue && <div className="hud-workout-cue" aria-hidden="true" data-tone={cue.tone} key={key}>
      <strong>{cue.big}</strong>{cue.small && <span>{cue.small}</span>}
    </div>}
  </>;
}

/** A Work me out block: its name, and the coach's last word (for 10 s). (Its heart band is the
 *  cue's, said big when the heart goes over it.) */
function CoachLine({ block }: { block: CoachStep }) {
  const note = useCoach(c => c.note), at = useCoach(c => c.at);
  const fresh = note && performance.now() - at < 10000;
  return <p className="workout-coach"><b>{block.label}</b>{fresh && <em>{note}</em>}</p>;
}

/** Training zone of a share of FTP, for the strip's colours. */
function zone(share: number) { return share < .56 ? 1 : share < .76 ? 2 : share < .91 ? 3 : share < 1.06 ? 4 : share < 1.21 ? 5 : 6; }
