// Spoken cues and beeps while riding (Menu → HUD → Spoken cues): workout steps, climbs, races. On
// the worker's clock, so they carry on in a hidden tab (riding while watching something).
import { useEffect } from "react";
import { workoutAt } from "@shared/workout";
import { beep } from "../audio";
import { climbAhead, routeClimbs, type ClimbAhead } from "../climbAhead";
import { roadHeight } from "../hills";
import { climbCues, raceCues, statusSpeech, stepPower, targetTone, workoutCues, type Cue } from "../cues";
import { categoryOf, raceLap, raceStandings } from "../raceStandings";
import { selectedTelemetry } from "../ble/state";
import { freshMetric } from "../rideEffort";
import { useHud } from "../hudPrefs";
import { getMap, getTrack } from "../mapClient";
import { every } from "../metronome";
import { rideHeld } from "../rideHold";
import { liveRef, useGame } from "../store";
import { useUnits } from "../units";
import { useWorkout } from "../workoutPlayer";

/** The spoken status said on its timer, while it's being said. */
let statusLine: SpeechSynthesisUtterance | null = null;
function utter(text: string): SpeechSynthesisUtterance {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1.05;
  speechSynthesis.speak(utterance);
  return utterance;
}
/** Nothing more said, not even what was queued. */
function hush() {
  statusLine = null;
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
}
export function speak(text: string) {
  if (typeof speechSynthesis === "undefined") return;
  // A cue is said when it's due: a timed status line still being said gives way (a race's "10
  // seconds" queued behind one was said with 6 to go).
  if (statusLine) hush();
  utter(text);
}
function play(cue: Cue) {
  if ("beep" in cue) beep(cue.beep === "go" ? 1320 : 880, cue.beep === "go" ? 380 : 110);
  else speak(cue.say);
}

/** The ride's numbers, said now: asked for (Say my numbers), over whatever is being said; on the
 *  spoken status's timer, only in a quiet moment of a ride that's moving (not over a cue, a coach's
 *  line, the menu or the summary). */
export function sayNumbers(timed = false) {
  if (typeof speechSynthesis === "undefined") return;
  if (!timed) hush();
  else if (rideHeld() || speechSynthesis.speaking || speechSynthesis.pending) return;
  const g = useGame.getState(), w = useWorkout.getState(), t = selectedTelemetry(), now = performance.now();
  const at = w.workout && !w.done ? workoutAt(w.workout, w.elapsed, g.myFtp, w.bias) : null;
  const line = utter(statusSpeech({ power: g.myPower, ...(t.mode === "trainer" && freshMetric(t.cadence, now) ? { cadence: t.cadence!.value } : {}), ...(t.heartRate ? { hr: t.heartRate } : {}),
    grade: g.myGrade, speedMps: g.myV, distanceM: g.rideDistance, units: useUnits.getState().units, ...(at ? { target: { watts: at.watts, left: at.left } } : {}) }));
  if (timed) { statusLine = line; line.onend = line.onerror = () => { if (statusLine === line) statusLine = null; }; }
}

export function VoiceCues() {
  const on = useHud(s => s.voice), status = useHud(s => s.status);
  // Say my numbers (key I, or any button set to it): asked for, always said.
  useEffect(() => { const say = () => sayNumbers(); window.addEventListener("openpack:say-numbers", say); return () => window.removeEventListener("openpack:say-numbers", say); }, []);
  // The spoken status: every `status` seconds.
  useEffect(() => status > 0 ? every(status * 1000, () => sayNumbers(true)) : undefined, [status]);
  // The ride over: nothing it asked for is said on the home page.
  useEffect(() => hush, []);
  useEffect(() => {
    if (!on) return;
    const track = getTrack(), map = getMap(), heightAt = roadHeight(track);
    const climbs = routeClimbs(map.controlPoints, track.closed, track.length, heightAt);
    let workout: { index: number; left: number } | null = null, wasDone = false, climb: ClimbAhead | null = null;
    let race: { phase: string; left: number; place?: number; lap?: number } | null = null, tick = 0;
    const power = stepPower();
    const stop = every(250, () => {
      const units = useUnits.getState().units, cues: Cue[] = [], g = useGame.getState(), w = useWorkout.getState();
      const at = w.workout && !w.done ? workoutAt(w.workout, w.elapsed, g.myFtp, w.bias) : null;
      const workoutNow = at ? { index: at.index, left: at.left, watts: at.watts, duration: at.step.duration, message: at.message } : null;
      cues.push(...workoutCues(workout, workoutNow, w.done && !wasDone && !!w.workout));
      workout = workoutNow; wasDone = w.done;
      const climbNow = climbAhead(climbs, liveRef.myS, track.length, track.closed, heightAt);
      cues.push(...climbCues(climb, climbNow, units));
      climb = climbNow;
      // Your place as the race panel shows it: in your category (keyboard or trainer), 0 when not placed.
      const mine = g.race?.entrants.find(e => e.id === g.myId);
      const place = g.race && mine?.finishMs !== undefined ? raceStandings(g.race, () => null, track.length, track.closed, g.myId, categoryOf(mine) ?? "trainer").find(r => r.me)?.place ?? 0 : undefined;
      // A race of laps: which one you're on (raceStandings' progress, from where you are).
      const laps = g.race?.phase === "racing" && mine && place === undefined ? raceLap(g.race.distance, track.length, track.closed, raceStandings(g.race, id => id === g.myId ? liveRef.mySnap : null, track.length, track.closed, g.myId, categoryOf(mine) ?? "trainer").find(r => r.me)?.progress) : null;
      const raceNow = g.race && mine ? { phase: g.race.phase, left: (g.race.startAt - (Date.now() + liveRef.serverOffset)) / 1000, ...(place !== undefined ? { place } : {}), ...(laps ? { lap: laps.lap, of: laps.of } : {}) } : null;
      cues.push(...raceCues(race, raceNow));
      race = raceNow;
      // Chasing a target by ear (no ERG): a tone every 4 s while 8 % off it, from the step's last 3 s ridden.
      const ridden = power(at ? at.index : null, g.myPower, rideHeld());
      if (++tick % 16 === 0 && at && w.mode === "chase" && !cues.length && ridden !== null) {
        const tone = targetTone(ridden, at.watts);
        if (tone) beep(tone === "high" ? 1175 : 440, 140);
      }
      cues.forEach(play);
    });
    // Turned off: what it was saying stops too.
    return () => { stop(); hush(); };
  }, [on]);
  return null;
}
