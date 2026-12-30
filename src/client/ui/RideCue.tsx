// The free ride's word in the middle of the screen (rideCue.ts): a climb's foot, W′ running low, a new
// best, a long lap's quarters; and, on the paid plan, the live coach's (liveCoach.ts: ease, push,
// spin, the wheel...). In the workout's cue slot, only while no workout or race of the rider's has
// it; gone after a while.
import { useEffect, useRef, useState } from "react";
import { riderCdA, systemMass } from "@shared/bikes";
import { useAccount } from "../account";
import { fetchFitness } from "../accountAnalysis";
import { useSensors } from "../ble/state";
import { climbAhead, routeClimbs } from "../climbAhead";
import { roadHeight } from "../hills";
import { getMap, getTrack, routeKey } from "../mapClient";
import { rideHeld } from "../rideHold";
import { wPrimeTracker } from "../raceWhy";
import { bestBars, endedBests, sayBests, type PowerBest } from "../powerBests";
import { routeDelta, routeEnvironmentSamples } from "@shared/routeCurve";
import { onSegment } from "@shared/segments";
import { BACK_W, LONG_LAP_M, LOW_W, atFoot, bestCue, climbCue, ftpLegs, lowCue, markCrossed, markCue, recentWatts, timeAhead, type Cue, type Legs } from "../rideCue";

import { currentRecording, type RideRecording } from "../rideRecorder";
import { ftpIsSet, liveRef, useGame } from "../store";
import { useUnits } from "../units";
import { useWorkout } from "../workoutPlayer";
import { CoachLink, CoachVoice, useCoachState, type CoachContext, type CoachState } from "../liveCoach";
import { roadAhead } from "@shared/routeAhead";
import { useHud } from "../hudPrefs";
import { speak } from "./VoiceCues";
import { listSavedRides } from "../world/savedRides";

const SHOW_MS = 8000, WAIT_MS = 12_000, BEST_EVERY_MS = 5000;

/** What this ride's bests must beat: the rides saved here and the account's (as the summary's). */
async function loadBars(rec: RideRecording) {
  const [saved, fit] = await Promise.all([listSavedRides(), useAccount.getState().status === "signedIn" ? fetchFitness(rec.id).catch(() => null) : null]);
  return bestBars(saved.filter(r => r.id !== rec.id), fit ? { rides: fit.powerRides ?? fit.rides, curve: fit.curveAll } : null);
}

/** The road around the rider for the coach: the climb they're on, the nearest rider ahead within
 *  60 m (the pack, people), the trainer's control, mass and drag, units; the road ahead (3 km in
 *  100 m steps) and the ride they asked for, for the free ride's state. */
function coachContext(at: ReturnType<typeof climbAhead>, track: ReturnType<typeof getTrack>, kg: number, road: { grades: number[]; headwinds: number[] }): CoachContext {
  let wheel = 0, who = "";
  for (const p of useGame.getState().peers.values()) {
    const s = p.bufS.at(-1);
    if (s === undefined) continue;
    const gap = routeDelta(s, liveRef.myS, track.length, track.closed);
    // A pace partner gives no draft (room.go): no wheel to get back on.
    if (gap > 0 && gap <= 60 && !p.id.startsWith("pacer-") && (!wheel || gap < wheel)) { wheel = gap; who = p.id; }
  }
  // The timed climb under the rider (a KOM segment) and how far into it, for the coach's memory of
  // their times there (by the route as the boards know it).
  const kom = at?.state === "on" ? getMap().meta.segments?.find(x => x.kind === "kom" && onSegment(x, liveRef.myS)) : undefined;
  const into = kom ? Math.max(0, Math.round(routeDelta(liveRef.myS, kom.startS, track.length, track.closed))) : 0;
  return { map: routeKey(), ...(at?.state === "on" ? { climb: { toGo: Math.round(at.toGo), grade: Math.round(at.gradeToGo * 1000) / 1000, ...(kom ? { segment: kom.id, into } : {}) } } : {}), ...(wheel ? { wheelGap: Math.round(wheel * 10) / 10, wheelId: who.slice(0, 64) } : {}),
    control: useSensors.getState().controlMode, massKg: systemMass(kg), cdA: riderCdA(kg), units: useUnits.getState().units,
    ahead: roadAhead(road.grades, road.headwinds, track.length, track.closed, liveRef.myS, 3000, 100), intent: useHud.getState().coachRide };
}

/** The same state, as far as the HUD's row shows it (a change re-renders it). */
const sameState = (a: CoachState | null, b: CoachState | null) => a === b || (!!a && !!b && a.kind === b.kind && a.lo === b.lo && a.hi === b.hi && !!a.spin === !!b.spin);

export function RideCue() {
  const [cue, setCue] = useState<{ cue: Cue; at: number } | null>(null);
  const signedIn = useAccount(a => a.status === "signedIn"), ftp = useGame(g => g.myFtp), trainer = useSensors(s => s.mode === "trainer");
  // The rider's legs, on a trainer (the keyboard's watts get no advice): their power model when the
  // account has one, else the FTP they set.
  const legs = useRef<Legs | null>(null);
  useEffect(() => {
    let alive = true;
    legs.current = trainer && ftpIsSet() ? ftpLegs(ftp) : null;
    if (trainer && signedIn) void fetchFitness().then(f => { if (alive && f?.model.ok) legs.current = { cp: f.model.cp, wPrime: f.model.wPrime, pmax: f.model.pmax, ...(f.recovery ? { recovery: f.recovery.r } : {}), from: "model" }; });
    return () => { alive = false; };
  }, [signedIn, ftp, trainer]);
  useEffect(() => {
    const track = getTrack(), map = getMap(), heightAt = roadHeight(track);
    const climbs = routeClimbs(map.controlPoints, track.closed, track.length, heightAt);
    // A cue waits while a segment's banner has the top of the screen (a climb's segment begins at its
    // foot) or another cue is up, then shows, while it's still worth it.
    let onClimb: number | null = null, low = false, waiting: { cue: Cue; since: number } | null = null, shownAt = -Infinity;
    // A long lap's quarters: where the rider was (a share of the lap), and the road's samples for the
    // time to go (made once, at the first quarter).
    let lapAt: number | null = null, road: { grades: number[]; headwinds: number[] } | null = null;
    const toGo = (s: number, watts: number, kg: number) => {
      road ??= routeEnvironmentSamples(map);
      const n = road.grades.length, step = track.length / (track.closed ? n : Math.max(1, n - 1)), from = Math.min(n, Math.floor(s / step));
      return timeAhead(road.grades.slice(from), road.headwinds.slice(from), step, watts, systemMass(kg), riderCdA(kg));
    };
    // W′ from the ride's recorded seconds (as the race panel's), taken up where it left off.
    let w: { rec: RideRecording; legs: Legs; at: number; next: ReturnType<typeof wPrimeTracker>; bal: number } | null = null;
    // New power bests (powerBests.ts: the summary's bars, measured power only), once an effort is over:
    // the bars loaded once a recording, checked every few seconds.
    type Bests = { rec: RideRecording; bars: Map<number, number | null> | null; checked: number; said: Map<number, PowerBest> };
    let bests: Bests | null = null;
    // The live coach (paid, on a trainer): its own line; its W′ words replace the one here.
    const coach = new CoachLink();
    // The free ride's state as shown (the HUD's COACH row); the coach's voice (its cues and the
    // state's words take turns).
    const voice = new CoachVoice();
    const showState = (next: CoachState | null, now: number) => {
      const before = useCoachState.getState().state;
      if (sameState(before, next)) return;
      useCoachState.setState({ state: next });
      const say = useHud.getState().voice ? voice.state(before, next, now) : null;
      if (say) speak(say);
    };
    const free = (now: number) => !document.querySelector(".hud-segment-banner") && now - shownAt >= SHOW_MS;
    const show = (c: Cue, now: number) => { if (free(now)) { shownAt = now; setCue({ cue: c, at: now }); } else waiting = { cue: c, since: now }; };
    const timer = setInterval(() => {
      const now = performance.now(), g = useGame.getState(), workout = useWorkout.getState();
      // Held (the menu, the summary), a workout, or a race the rider is in: the slot is theirs, and a
      // cue up or waiting goes.
      const racing = !!g.race && g.race.phase !== "done" && g.race.entrants.some(e => e.id === g.myId);
      if (rideHeld() || (workout.workout && !workout.done) || racing) {
        if (waiting || now - shownAt < SHOW_MS) { waiting = null; shownAt = -Infinity; setCue(null); }
        showState(null, now);
        return;
      }
      if (waiting && free(now)) { if (now - waiting.since < WAIT_MS) { shownAt = now; setCue({ cue: waiting.cue, at: now }); } waiting = null; }
      const trainer = useSensors.getState().mode === "trainer", l = trainer ? legs.current : null, kg = liveRef.myWeightKg;
      const at = climbAhead(climbs, liveRef.myS, track.length, track.closed, heightAt);
      // The coach paces climbs while it's up (from the legs the rider has now, late in a ride, on a
      // tired day): the foot's word then says the climb, not a fresh rider's watts.
      if (atFoot(at, onClimb)) show(climbCue(at.climb, coach.current(now) ? null : l, systemMass(kg), riderCdA(kg), useUnits.getState().units), now);
      onClimb = at?.state === "on" ? at.climb.startS : null;
      const rec = currentRecording();
      if (track.length >= LONG_LAP_M) {
        const share = liveRef.myS / track.length, mark = lapAt === null ? null : markCrossed(lapAt, share), watts = mark !== null && rec ? recentWatts(rec.samples) : null;
        lapAt = share;
        // At the weight the ride moves (rideEngine): on the keyboard the keyboard rider's, not the one set.
        if (mark !== null) show(markCue(mark, track.length - liveRef.myS, watts === null ? null : toGo(liveRef.myS, watts, liveRef.rideWeightKg), useUnits.getState().units), now);
      }
      if (trainer && rec) {
        if (bests?.rec !== rec) { const mine: Bests = bests = { rec, bars: null, checked: now, said: new Map() }; void loadBars(rec).then(b => { mine.bars = b; }).catch(() => {}); }
        else if (bests.bars && now - bests.checked >= BEST_EVERY_MS) {
          bests.checked = now;
          const say = sayBests(endedBests(rec, bests.bars), bests.bars, bests.said);
          if (say.length) show(bestCue(say), now);
        }
      }
      const coached = trainer && !!rec && !!useAccount.getState().plan?.coach && useHud.getState().coach;
      if (coached) {
        road ??= routeEnvironmentSamples(map);
        const roadNow = road;
        void coach.tick(now, rec, () => coachContext(at, track, kg, roadNow)).then(c => {
          // An answer that arrives once the ride is held (paused, ended) or a workout has begun isn't
          // said over the menu or the workout's own cues.
          const w = useWorkout.getState();
          if (!c || rideHeld() || (w.workout && !w.done)) return;
          show({ big: c.big, small: c.small, tone: c.tone }, performance.now());
          if (useHud.getState().voice && voice.cue(performance.now())) speak(c.say);
        });
      }
      showState(coached && coach.current(now) ? coach.state : null, now);
      // W′ on the rider's own model only (an FTP's W′ is a guess); the coach's own while it's up to date.
      if (coach.current(now) || l?.from !== "model" || !rec) { w = null; low = false; return; }
      if (!w || w.rec !== rec || w.legs !== l || rec.samples.length < w.at) w = { rec, legs: l, at: 0, next: wPrimeTracker(l), bal: l.wPrime };
      for (; w.at < rec.samples.length; w.at++) w.bal = w.next(rec.samples[w.at]);
      if (!low && w.bal < LOW_W * l.wPrime) { low = true; show(lowCue(w.bal, l), now); }
      else if (low && w.bal > BACK_W * l.wPrime) low = false;
    }, 250);
    return () => { clearInterval(timer); useCoachState.setState({ state: null }); };
  }, []);
  // Gone after its seconds: this cue only (the next may take the slot as it goes). Up, the slot is
  // the road's: the keyboard's start hint (StartHint) steps aside.
  useEffect(() => { if (!cue) return; useGame.setState({ roadCueAt: performance.now() }); const t = setTimeout(() => setCue(c => c === cue ? null : c), SHOW_MS); return () => clearTimeout(t); }, [cue]);
  if (!cue) return null;
  return <div className="hud-workout-cue" role="status" aria-live="polite" data-tone={cue.cue.tone} key={cue.at}>
    <strong>{cue.cue.big}</strong>{cue.cue.small && <span>{cue.cue.small}</span>}
  </div>;
}
