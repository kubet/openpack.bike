// The ride as it happens, for the .FIT download and for a ride saved to continue later: one sample
// a second while the ride clock runs. The Game records; the pause menu and the summary read it.
import type { RideSample, RideTimerEvent } from "./world/fitExport";
import type { RaceVerdict } from "@shared/protocol";
import type { Workout } from "@shared/workout";

/** A workout under way, kept with the saved ride so a reload or a crash picks it up at its step,
 *  with its intensity and mode, and still knows the rider's own settings to give back after. */
export interface SavedWorkout { id: string; workout: Workout; elapsed: number; mode: "erg" | "chase" | "wind"; bias: number; before?: { preference: string; ergWatts: number; pacer: number | null; hrTarget?: number | null }; /** An FTP test's best window so far (W; bestMinute: a ramp test's, saved before the 20-minute test). */ best?: number; bestMinute?: number }

export interface RideStats { distance: number; time: number; climb: number; energy: number; maxSpeed: number; laps: number; bestLapMs: number; /** Calories burned (kcal), when measured power or heart rate gave them, and from which. */ kcal?: number; kcalFrom?: "power" | "heart"; /** Metres of it on measured power. */ measured?: number; /** Moving seconds on measured power, and their work (J); with the power signal lost. */ measuredTime?: number; measuredEnergy?: number; unpoweredTime?: number; /** Seconds with any power, and those on a trainer or power meter. */ pedalledTime?: number; trainerPedalledTime?: number }
export interface RideRecording {
  id: string;
  /** The map to ride again (`/play?map=`), and its title. */
  map: string;
  title: string;
  samples: RideSample[];
  events: RideTimerEvent[];
  /** Epoch ms of the last save to this browser. */
  savedAt?: number;
  /** The rider's weight when the ride began, and whether it changed once riding (the honest-numbers check). */
  weightKg?: number;
  weightChanged?: boolean;
  /** Some of its power was estimated from wheel speed (a basic trainer), not measured. */
  estimated?: boolean;
  /** The intervals.icu planned workout ridden (its event id): the upload is paired with it. */
  plannedEvent?: string;
  /** The workout under way when the ride was saved. */
  workout?: SavedWorkout;
  /** The races ridden on it, in order. */
  races?: RaceResult[];
  /** The segments ridden on it, in order. */
  efforts?: SegmentEffort[];
  /** The account it was ridden on (its first save while signed in): only that account finishes it
   *  later (a browser shared by two riders sent one's ride to the other's account and apps). */
  owner?: string;
}
/** A timed segment ridden: its time, and its place among your best on it (1 a personal record, 2,
 *  3, or 0: segmentRecords.ts). `at`: when it ended. */
export interface SegmentEffort { id: string; name: string; kind: string; ms: number; rank: number; at: number }
/** A race finished on a ride: its length, your time, your place in your category (0: listed, not
 *  placed) of how many in it, which category, and the honest-numbers verdict. `at`: the race's start,
 *  which tells it apart across saves. */
/** `tt`: a time trial (no one drafting). */
export interface RaceResult { at: number; distance: number; timeMs: number; place: number; of: number; category: "trainer" | "kb"; verdict?: RaceVerdict; tt?: true }
/** A ride kept in this browser: where to continue from and the totals as they stood. */
export interface SavedRide extends RideRecording {
  savedAt: number;
  /** The session ridden (a workout's id), kept once the workout is done (workoutPlayer rideSession). */
  session?: string;
  /** The rider was at the finish of a point-to-point route: nothing left to continue. */
  finished: boolean;
  /** Route station (m). */
  s: number;
  routeLength: number;
  closed: boolean;
  stats: RideStats;
  /** The rider left the ride (not a crash or a reload): reopening the route starts a new one. */
  ended?: boolean;
  /** Left, but its account hasn't had it as finished yet (the connection was down): sent again. */
  unsent?: boolean;
}

let recording: RideRecording | null = null, running = false;
// The second a sample covers: power, cadence, heart rate and draft are its means (a sample taken on
// one tick of ten would be a guess, and 1 s means are what power files hold); the rest its last look.
const MEANS = ["p", "sp", "c", "hr", "dr"] as const;
let sums: Partial<Record<(typeof MEANS)[number], { sum: number; time: number }>> = {}, lastTickAt = 0;

function newId(): string {
  // getRandomValues also works on HTTP LAN hosts; randomUUID requires a secure context.
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
}

/** A fresh ride, or a saved one carried on: its samples stay, and the gap is a pause. */
export function beginRecording(meta: { map: string; title: string }, resume?: SavedRide | null) {
  unkept.clear();
  const events = resume ? resume.events.slice() : [];
  const last = resume?.samples[resume.samples.length - 1];
  if (last && events[events.length - 1]?.kind === "start") events.push({ t: last.t, kind: "stop" });
  recording = { id: resume?.id ?? newId(), map: meta.map, title: meta.title, samples: resume ? resume.samples.slice() : [], events, ...(resume ? { savedAt: resume.savedAt } : {}), ...(resume?.plannedEvent ? { plannedEvent: resume.plannedEvent } : {}), ...(resume?.races ? { races: resume.races.slice() } : {}), ...(resume?.efforts ? { efforts: resume.efforts.slice() } : {}), ...(resume?.owner ? { owner: resume.owner } : {}),
    // What the honest-numbers check needs goes on with the ride: estimated power, the weight and a change of it.
    ...(resume?.estimated ? { estimated: true } : {}), ...(resume?.weightKg !== undefined ? { weightKg: resume.weightKg } : {}), ...(resume?.weightChanged ? { weightChanged: true } : {}) };
  running = false;
  // The second under way belongs to the ride left: the new one's first sample starts from nothing.
  sums = {}; lastTickAt = 0;
}

export function currentRecording(): RideRecording | null { return recording; }

/** A race finished on this ride (once per race). */
export function noteRaceResult(result: RaceResult) {
  if (!recording) return;
  const races = recording.races ??= [];
  if (!races.some(r => r.at === result.at)) races.push(result);
}

/** A segment finished on this ride (at most MAX_EFFORTS kept). */
export function noteSegmentEffort(effort: SegmentEffort) {
  if (!recording) return;
  const efforts = recording.efforts ??= [];
  if (efforts.length < MAX_EFFORTS) { efforts.push(effort); unkept.delete(effort.id); } else unkept.add(effort.id);
}
const MAX_EFFORTS = 200;
/** Segments whose last effort came past the cap: an earlier one isn't it. */
const unkept = new Set<string>();
/** The room's late word on the ride's last effort on a segment: its official time and place. */
export function amendSegmentEffort(id: string, ms: number, rank: number) {
  if (unkept.has(id)) return;
  const effort = recording?.efforts?.findLast(e => e.id === id);
  if (effort) { effort.ms = ms; effort.rank = rank; }
}

/** A planned workout started on this ride (intervals.icu event id). */
export function notePlannedWorkout(eventId: string) { if (recording) recording.plannedEvent = eventId; }

/** This second's power was estimated (a basic trainer's speed curve): the ride can't be verified. */
export function noteEstimated() { if (recording) recording.estimated = true; }

/** The rider's weight now: a change after the ride has started counts against its numbers. */
export function noteWeight(kg: number) {
  if (!recording) return;
  if (recording.weightKg !== undefined && recording.weightKg !== kg && recording.samples.length > 0) recording.weightChanged = true;
  recording.weightKg = kg;
}

/** Called on every HUD tick. `active`: the ride clock may run (not paused, loading or ended).
 *  The clock starts with the first movement and stops when the ride is paused. */
export function recordTick(now: number, active: boolean, moving: boolean, sample: () => Omit<RideSample, "t">) {
  if (!recording) return;
  if (!active) {
    if (running) { recording.events.push({ t: now, kind: "stop" }); running = false; }
    sums = {}; lastTickAt = 0;
    return;
  }
  if (!running) {
    if (!moving) return;
    running = true;
    recording.events.push({ t: now, kind: "start" });
  }
  const look = sample(), dt = lastTickAt ? Math.min(.5, Math.max(0, (now - lastTickAt) / 1000)) : .1;
  lastTickAt = now;
  for (const k of MEANS) { const v = look[k]; if (typeof v === "number" && Number.isFinite(v)) { const m = sums[k] ??= { sum: 0, time: 0 }; m.sum += v * dt; m.time += dt; } }
  const last = recording.samples[recording.samples.length - 1];
  // One sample in each wall-clock second, so FIT timestamps never repeat.
  if (last && Math.floor(now / 1000) <= Math.floor(last.t / 1000)) return;
  const point: RideSample = { t: now, ...look };
  for (const k of MEANS) { const m = sums[k]; if (m && m.time > 0) point[k] = Math.round(m.sum / m.time * 10) / 10; else delete point[k]; }
  sums = {};
  recording.samples.push(point);
}

// A saved ride chosen on the landing page, read before the ride mounts so the rider starts where
// it stopped (the world loads around that spot, not the start line).
let pendingResume: SavedRide | null = null;
export function setPendingResume(ride: SavedRide | null) { pendingResume = ride; }
export function pendingResumeFor(map: string): SavedRide | null { return pendingResume && pendingResume.map === map ? pendingResume : null; }
