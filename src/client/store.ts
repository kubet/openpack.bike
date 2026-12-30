// Zustand store: tiny global game state shared between scene + HUD.
// Keep it lean — anything in here re-renders subscribers.

import type { Sex } from "@shared/calories";
import type { GroupWorkout, SegmentResult } from "@shared/protocol";
import type { Workout } from "@shared/workout";
import { DEBUG_TOOLS, debugParam } from "./debugTools";
import { create } from "zustand";
import { RESERVE_J } from "@shared/attack";
import { riderKg } from "@shared/bikes";
import { noteWeight } from "./rideRecorder";
import { cleanGoal } from "./weekGoal";
import { isPackLevel, pacerWkg, type Jersey, type PackLevel, type RaceView } from "@shared/protocol";
import type { JerseyNote } from "./jerseys";
import type { CyclingPosture } from "./scene/cyclistAnimation";
import { appearanceEquals, appearanceForSeed, normalizeAppearance, type CyclistAppearance } from "@shared/appearance";
import { bikeAppearanceEquals, normalizeBikeAppearance, type BikeAppearance } from "@shared/bikeAppearance";

function loadBikeAppearance():BikeAppearance {
  try{
    // An earlier livery's look ({paint, accent, pattern}) reads as the same colours.
    const style=normalizeBikeAppearance(JSON.parse(localStorage.getItem("op:bikeAppearance")??"null"));
    localStorage.setItem("op:bikeAppearance",JSON.stringify(style));
    return style;
  }
  catch{return normalizeBikeAppearance(null);}
}

function loadAppearance(): CyclistAppearance {
  try {
    const saved = localStorage.getItem("op:appearance");
    if (saved) return normalizeAppearance(JSON.parse(saved));
  } catch { /* A malformed older preference gets a fresh coordinated look. */ }
  // getRandomValues also works on HTTP LAN hosts; randomUUID requires a secure context.
  const seed = crypto.getRandomValues(new Uint32Array(4));
  const appearance = appearanceForSeed(Array.from(seed).join(":"));
  localStorage.setItem("op:appearance", JSON.stringify(appearance));
  return appearance;
}

export type GhostChoice = "auto" | "last" | "best" | "recorded" | "off";
export interface PeerState {
  id: string;
  name: string;
  appearance: CyclistAppearance;
  bikeAppearance: BikeAppearance;
  /** The segment jersey they wear (the day's fastest on the route's sprint or climb). */
  jersey?: Jersey;
  // Latest server snap for interpolation buffer.
  bufS: number[];
  bufT: number[];
  v: number;
  power: number;
  lap: number;
}

interface BleSensorState {
  id: string;
  name: string;
  kind: import("./ble/types").SensorKind;
}

interface GameState {
  // Local rider live state, written by the physics tick in <Game>.
  myId: string | null;
  myName: string;
  myAppearance: CyclistAppearance;
  myBikeAppearance: BikeAppearance;
  myS: number;
  myV: number;
  myLat: number;
  myPower: number;
  /** The last 3 s of power, averaged (the HUD's "3 s power"). */
  myPower3s: number;
  /** This ride's normalized power so far (W); null for its first 30 s of riding. */
  rideNp: number | null;
  myLap: number;
  myGrade: number; // current road gradient as ratio (e.g. 0.05 = 5%)
  /** The surface's rolling resistance under the rider (tarmac 0.004, gravel 0.012). */
  myCrr: number;
  myDraft: number; // watts saved this tick by drafting (server-authoritative)
  /** Share of air resistance the wheel ahead takes off (0 to DRAFT_MAX_SHARE): the draft meter. */
  myDraftShare: number;
  ping: number;
  trackLength: number;
  
  // Ride stats
  rideDistance: number; // metres ridden this session
  rideTime: number; // seconds moving this session
  rideClimb: number; // metres climbed this session
  /** Joules pedalled while moving, top speed (m/s), laps completed and the best of them (ms). */
  rideEnergy: number;
  /** Calories this ride burned (kcal, calories.ts), and what they're estimated from. */
  rideKcal: number;
  rideKcalFrom: "power" | "heart" | null;
  rideMaxSpeed: number;
  rideLaps: number;
  rideBestLapMs: number;
  /** Metres ridden on measured power (a smart trainer or a power meter): a route badge is ridden on it. */
  rideMeasured: number;
  /** The moving seconds on measured power (a trainer's or power meter's) and their work (J): a
   *  measured ride's average power (ridePower.ts). */
  rideMeasuredTime: number;
  rideMeasuredEnergy: number;
  /** Moving seconds with the trainer's power signal lost: no power to say anything of. */
  rideUnpoweredTime: number;
  /** The seconds with any power (pedalled), and those on a trainer or power meter: a ride is
   *  measured on 90 % of them, as its samples are judged (the summary's verdict, the account). */
  ridePedalledTime: number;
  rideTrainerPedalledTime: number;
  /** This ride's ride ons: the names they came from, and how many the rider gave. */
  rideOnsFrom: string[];
  rideOnsGiven: number;
  /** A route badge this ride earned: the route ridden whole for the first time (routeBadges.ts). */
  routeBadge: { id: number; route: string } | null;
  /** The rider ended the ride from the menu: the summary card is up. */
  summaryOpen: boolean;
  /** The ride menu is up: the rider is held and the ride clock stops. */
  paused: boolean;
  /** Sprint reserve left, 0–1 (keyboard attacks). */
  myReserve: number;
  /** Most recent completed lap on a loop (drives the lap banner). `bestMs` is the standing
   *  best when this lap did not beat it, else 0. */
  lastLap: { id: number; lap: number; timeMs: number; distance: number; climb: number; bestMs: number; pb: boolean } | null;
  rideStartTime: number; // timestamp when ride started
  peers: Map<string, PeerState>;
  connected: boolean;
  /** The rooms turned this rider away (full): what they said, until a connection is let in. */
  roomRefusal: string | null;
  /** The room refused a guest: a group ride's is for riders with an account (the HUD offers to sign in). */
  roomNeedsAccount: boolean;

  // Segment timing
  activeSegment: { id: string; name: string; kind: string; elapsedMs: number } | null;
  /** The segment just finished: its time, and its place among your best on it (segmentRecords:
   *  1 a personal record, 2, 3, or 0). */
  lastSegmentTime: { id: string; timeMs: number; isPR: boolean; rank: number } | null;
  /** The room's official result for the last timed segment (its clock, the honest-numbers check). */
  officialSegment: (SegmentResult & { at: number }) | null;
  /** The last ride on: received (from), given and gone through (to), or asked with no one near. */
  rideOn: { kind: "from" | "to" | "none"; name: string; at: number } | null;
  /** When the road's own word last took the middle cue slot (RideCue; performance.now ms): the
   *  keyboard's start hint gives it the slot for good. */
  roadCueAt: number;
  /** The segment jersey this rider wears (the room's word), and the last change to say (won, lost). */
  myJersey: Jersey | null;
  jerseyNote: JerseyNote | null;
  /** Out of a race at its start (raceAccess.outAtTheGun), and whether the trainer had no reading. */
  raceOut: { id: number; noReading: boolean } | null;
  weather: string;

  // BLE sensors. `myHr` updated from any connected HRM at notification rate.
  myHr: number; // latest BPM, 0 = no signal
  myHrTs: number; // timestamp of last reading
  bleSensors: BleSensorState[];
  bleStatus: "idle" | "scanning" | "connecting" | "error";
  bleError: string | null;

  // Debug panel visibility. Writeable so the DebugPanel keypress toggle
  // and other surfaces (e.g. Minimap click-to-teleport) stay in sync.
  debugMode: boolean;
  setDebugMode(v: boolean): void;

  // Debug-only free-orbit camera. When true ChaseCamera hands control over
  // to a drag-orbit / wheel-zoom rig anchored on the rider.
  debugOrbit: boolean;
  /** The ghost you race on a route: "auto" (your last ride here, else the ride recorded in the
   *  route's file), "last", "recorded", or "off" (no ghosts, the lap record's neither). */
  ghostChoice: GhostChoice;
  setGhostChoice(v: GhostChoice): void;
  /** What there is to race on this route (menu labels), and a count bumped when a ride file is chosen. */
  ghostSources: { last?: string; best?: string; recorded?: string };
  ghostFile: number;
  /** The pack of AI riders you ride with (kept), and who chose the room's when not you. */
  /** Functional threshold power (W): workouts are set as shares of it. */
  myFtp: number;
  /** Whether the rider set it (myFtp is otherwise the 200 W default; one set to 200 is set). */
  myFtpSet: boolean;
  setFtp(watts: number): void;
  /** Age and sex, optional: only calories from heart rate use them (calories.ts). */
  myAge: number | null;
  mySex: Sex | null;
  setAgeSex(age: number | null, sex: Sex | null): void;
  /** Maximum heart rate (bpm) the rider measured (a hard test, a race), optional: Work me out sets
   *  its heart bands from it; without it, from the age (Tanaka, about ±10 bpm). */
  myHrMax: number | null;
  setHrMax(bpm: number | null): void;
  /** Hours a week the rider aims to ride (weekGoal.ts), or null for no goal. */
  myWeekGoal: number | null;
  setWeekGoal(hours: number | null): void;
  /** A pace partner at this W/kg, or null for none (kept). */
  pacerWkg: number | null;
  /** The pace partner for this session only (a workout chasing its targets): not saved. */
  holdPacerWkg(wkg: number | null): void;
  setPacerWkg(v: number | null): void;
  /** The rider's weight (kg): climbs follow watts per kilo. Sent when joining a ride. */
  myWeightKg: number;
  setWeight(kg: number): void;
  packLevel: PackLevel;
  setPackLevel(v: PackLevel): void;
  packHost: string | null;
  /** The room's race (from the server), and how this ride sends race actions (set by the Game). */
  race: RaceView | null;
  /** `tt`: start a time trial (no one drafting). */
  raceAction(action: "start" | "join" | "leave", distance?: number, tt?: boolean): void;
  /** The race whose results this rider closed. */
  raceClosed: number | null;
  /** A private room keeping its riders together, and the switch. */
  together: boolean;
  togetherAction(on: boolean): void;
  /** A private room's group workout, and its actions (start one; its host pauses, resumes, seeks, stops). */
  group: GroupWorkout | null;
  groupAction(action: "start" | "seek" | "pause" | "resume" | "stop", arg?: Workout | number): void;
  setDebugOrbit(v: boolean): void;

  // Setters
  setName(name: string): void;
  setMyId(id: string): void;
  setAppearance(appearance: CyclistAppearance): void;
  setBikeAppearance(style:BikeAppearance):void;
  setConnected(c: boolean): void;
  setPing(p: number): void;
  setTrackLength(l: number): void;
  upsertPeer(p: PeerState): void;
  removePeer(id: string): void;

  setActiveSegment(seg: GameState['activeSegment']): void;
  setLastSegmentTime(t: GameState['lastSegmentTime']): void;
  setWeather(w: string): void;
  
  addRideDistance(d: number): void;
  addRideTime(t: number): void;
}

/** A rider's setting cleared here stays as "none" (read as unset) so the account hears the clear
 *  and the rider's other devices drop it too; one never set stays absent. Not "": a tab still on an
 *  older build reads "" as 0 (age 10, a 1 W/kg pacer), "none" as no number at all. ("" from
 *  before reads as cleared too.) */
function clearSynced(key: string) {
  const v = localStorage.getItem(key);
  if (v && v !== "none") localStorage.setItem(key, "none");
}

/** Whether the rider set an FTP (myFtp is otherwise the 200 W default). */
export function ftpIsSet(): boolean {
  try { const v = localStorage.getItem("op:ftp"); return v !== null && v !== "none"; } catch { return false; }
}

export const useGame = create<GameState>((set) => ({
  myId: null,
  myName: localStorage.getItem("op:name") ?? "rider",
  myAppearance: loadAppearance(),
  myBikeAppearance: loadBikeAppearance(),
  myS: 0,
  myV: 0,
  myLat: 0,
  myPower: 0,
  myPower3s: 0,
  rideNp: null,
  myLap: 0,
  myGrade: 0,
  myCrr: .004,
  myDraft: 0,
  myDraftShare: 0,
  ping: 0,
  trackLength: 2050,
  rideDistance: 0,
  rideTime: 0,
  rideClimb: 0,
  rideEnergy: 0,
  rideKcal: 0,
  rideKcalFrom: null,
  rideMaxSpeed: 0,
  rideLaps: 0,
  rideBestLapMs: 0,
  rideMeasured: 0,
  rideMeasuredTime: 0,
  rideMeasuredEnergy: 0,
  rideUnpoweredTime: 0,
  ridePedalledTime: 0,
  rideTrainerPedalledTime: 0,
  rideOnsFrom: [],
  rideOnsGiven: 0,
  routeBadge: null,
  summaryOpen: false,
  paused: false,
  myReserve: 1,
  lastLap: null,
  rideStartTime: Date.now(),
  peers: new Map(),
  connected: false,
  roomRefusal: null,
  roomNeedsAccount: false,
  myHr: 0,
  myHrTs: 0,
  bleSensors: [],
  bleStatus: "idle",
  bleError: null,
  activeSegment: null,
  lastSegmentTime: null,
  officialSegment: null,
  rideOn: null,
  roadCueAt: 0,
  myJersey: null,
  jerseyNote: null,
  raceOut: null,
  weather: "sunny",
  debugMode: debugParam("debug", "1"),
  setDebugMode(v) {
    set({ debugMode: v && DEBUG_TOOLS });
  },
  debugOrbit: false,
  ghostChoice: (() => { try { const kept = localStorage.getItem("op:ghost"); return kept === "last" || kept === "best" || kept === "recorded" || kept === "off" ? kept : "auto"; } catch { return "auto"; } })(),
  setGhostChoice(v) {
    try { localStorage.setItem("op:ghost", v); } catch {}
    set({ ghostChoice: v });
  },
  ghostSources: {},
  ghostFile: 0,
  myFtp: (() => { try { const v = Number(localStorage.getItem("op:ftp")); return Number.isFinite(v) && v >= 50 && v <= 600 ? Math.round(v) : 200; } catch { return 200; } })(),
  myFtpSet: ftpIsSet(),
  setFtp(watts) {
    if (!Number.isFinite(watts)) return;
    const v = Math.round(Math.max(50, Math.min(600, watts)));
    try { localStorage.setItem("op:ftp", String(v)); } catch {}
    set({ myFtp: v, myFtpSet: true });
  },
  myAge: (() => { try { const v = Number(localStorage.getItem("op:age")); return Number.isInteger(v) && v >= 10 && v <= 100 ? v : null; } catch { return null; } })(),
  mySex: (() => { try { const v = localStorage.getItem("op:sex"); return v === "female" || v === "male" ? v : null; } catch { return null; } })(),
  setAgeSex(age, sex) {
    const a = age !== null && Number.isFinite(age) ? Math.round(Math.max(10, Math.min(100, age))) : null, x = sex === "female" || sex === "male" ? sex : null;
    try { if (a === null) clearSynced("op:age"); else localStorage.setItem("op:age", String(a)); if (x === null) clearSynced("op:sex"); else localStorage.setItem("op:sex", x); } catch {}
    set({ myAge: a, mySex: x });
  },
  myHrMax: (() => { try { const v = Number(localStorage.getItem("op:hrMax")); return Number.isInteger(v) && v >= 120 && v <= 230 ? v : null; } catch { return null; } })(),
  setHrMax(bpm) {
    const v = bpm !== null && Number.isFinite(bpm) && bpm >= 120 && bpm <= 230 ? Math.round(bpm) : null;
    try { if (v === null) clearSynced("op:hrMax"); else localStorage.setItem("op:hrMax", String(v)); } catch {}
    set({ myHrMax: v });
  },
  myWeekGoal: (() => { try { return cleanGoal(localStorage.getItem("op:weekGoal")); } catch { return null; } })(),
  setWeekGoal(hours) {
    const v = cleanGoal(hours);
    try { if (v === null) clearSynced("op:weekGoal"); else localStorage.setItem("op:weekGoal", String(v)); } catch {}
    set({ myWeekGoal: v });
  },
  pacerWkg: (() => { try { return pacerWkg(Number(localStorage.getItem("op:pacer") || NaN)); } catch { return null; } })(),
  holdPacerWkg(v) { set({ pacerWkg: pacerWkg(v) }); },
  setPacerWkg(v) {
    const wkg = pacerWkg(v);
    try { if (wkg === null) clearSynced("op:pacer"); else localStorage.setItem("op:pacer", String(wkg)); } catch {}
    set({ pacerWkg: wkg });
  },
  myWeightKg: (() => { try { return riderKg(Number(localStorage.getItem("op:weight") ?? NaN)); } catch { return riderKg(undefined); } })(),
  setWeight(kg) {
    const v = riderKg(kg);
    try { localStorage.setItem("op:weight", String(v)); } catch {}
    set({ myWeightKg: v });
    noteWeight(v);
  },
  packLevel: (() => { try { const kept = localStorage.getItem("op:pack"); return isPackLevel(kept) ? kept : "steady"; } catch { return "steady"; } })(),
  setPackLevel(v) {
    try { localStorage.setItem("op:pack", v); } catch {}
    set({ packLevel: v });
  },
  packHost: null,
  race: null,
  raceAction: () => {},
  raceClosed: null,
  together: false,
  togetherAction: () => {},
  group: null,
  groupAction: () => {},
  setDebugOrbit(v) {
    set({ debugOrbit: v });
  },

  setName(name) {
    localStorage.setItem("op:name", name);
    set({ myName: name });
  },
  setMyId(id) {
    set({ myId: id });
  },
  setAppearance(value) {
    set((state) => {
      const appearance = normalizeAppearance(value, state.myAppearance);
      if (appearanceEquals(appearance, state.myAppearance)) return state;
      localStorage.setItem("op:appearance", JSON.stringify(appearance));
      return { myAppearance: appearance };
    });
  },
  setConnected(c) {
    set({ connected: c });
  },
  setBikeAppearance(value){
    set(state=>{
      const style=normalizeBikeAppearance(value,state.myBikeAppearance);
      if(bikeAppearanceEquals(style,state.myBikeAppearance))return state;
      localStorage.setItem("op:bikeAppearance",JSON.stringify(style));return {myBikeAppearance:style};
    });
  },
  setPing(p) {
    set({ ping: p });
  },
  setTrackLength(l) {
    set({ trackLength: l });
  },
  upsertPeer(p) {
    set((s) => {
      const next = new Map(s.peers);
      next.set(p.id, p);
      return { peers: next };
    });
  },
  removePeer(id) {
    set((s) => {
      if (!s.peers.has(id)) return s;
      const next = new Map(s.peers);
      next.delete(id);
      return { peers: next };
    });
  },

  setActiveSegment(seg) {
    set({ activeSegment: seg });
  },
  setLastSegmentTime(t) {
    set({ lastSegmentTime: t });
  },
  setWeather(w) {
    set({ weather: w });
  },

  addRideDistance(d) {
    set((s) => ({ rideDistance: s.rideDistance + d }));
  },
  addRideTime(t) {
    set((s) => ({ rideTime: s.rideTime + t }));
  },
}));

// A studio opened beside the ride shares the same saved local rider profile.
window.addEventListener("storage", (event) => {
  if(event.key==="op:bikeAppearance" && event.newValue){try{useGame.getState().setBikeAppearance(normalizeBikeAppearance(JSON.parse(event.newValue)));}catch{}return;}
  if (event.key !== "op:appearance" || !event.newValue) return;
  try { useGame.getState().setAppearance(normalizeAppearance(JSON.parse(event.newValue))); } catch { /* Ignore partial/corrupt external preferences. */ }
});

// Mutable refs for hot-path values we don't want triggering React re-renders.
// Used by physics + interpolation in <Game>. The <Hud> reads via the store
// (which we update at lower frequency, ~10 Hz).
export const liveRef = {
  /** The weight this ride's room was told (kg): prediction uses it, whatever the settings say now. */
  myWeightKg: riderKg(undefined),
  /** The weight the ride moves (kg): the keyboard rider's on the keyboard, else myWeightKg. */
  rideWeightKg: riderKg(undefined),
  inputSource:"keyboard" as "keyboard"|"trainer",
  inputSignal:"live" as "live"|"waiting"|"stale",
  myS: 0,
  myV: 0,
  myLat: 0,
  myPower: 0,
  myLap: 0,
  pedal: 0,
  brake: 0,
  steer: 0,
  /** Keyboard attack: Shift held, and the sprint reserve left (J). */
  attacking: false,
  reserve: RESERVE_J,
  riderPosture: "auto" as CyclingPosture,
  riderStanding: 0,
  riderVictory: 0,
  riderDrops: 0,
  riderCadence: 0,
  /** When the 3D legs last gave their cadence (performance.now ms): stale without the 3D. */
  riderCadenceAt: -Infinity,
  riderPhase: 0,
  celebrationRequest: 0,
  celebrationUntil: 0,
  /** Ride ons asked (the R key, a controller, the phone, a tap in the riders list): the engine gives
   *  one to `rideOnTo` when a tap named someone still near, else to the nearest rider. */
  rideOnRequest: 0,
  rideOnTo: null as string | null,
  /** The lap (or the route) under way: performance.now() when it started (null before the rider
   *  first moves), laps completed, and whether it began mid-lap (a continued ride). The PB ghost
   *  rides against it. */
  lapStartedAt: null as number | null,
  /** The ride clock (ms, stopped while the ride is held): what lapStartedAt is on. */
  rideClock: 0,
  lapsDone: 0,
  lapPartial: false,
  /** Where the ride ghost is (station, m), or null (none, hidden), and what it is ("Last ride"). */
  ghostS: null as number | null,
  /** The ride ghost's speed (m/s), for its pedalling. */
  ghostV: 0,
  /** The race with it (rideGhost.ts ghostGap): metres ahead, and the time gap (s), or null. */
  ghostAheadM: null as number | null,
  ghostGapS: null as number | null,
  ghostLabel: "",
  // Bike lean (radians, signed) — written by Rider, read by ChaseCamera so
  // the camera can roll with the bike for that "lean into the turn" feel.
  bikeLean: 0,
  // Smoothed positive acceleration normalised to 0..1 (with 1.5 m/s² ≈ 1.0).
  // Drives bike sway and the camera FOV "punch" — both should kick in only
  // when the rider is actively attacking, not at steady cruise speed.
  accelNorm: 0,
  // Teleport request (arc-length s, metres). When non-null, the next physics
  // frame snaps the rider to this S, zeroes velocity, and clears this field.
  // Set by debug-mode minimap clicks.
  teleportS: null as number | null,
  // Watts saved THIS tick by drafting (mirrored from the latest server
  // snap). Drives the HUD drafting indicator.
  myDraft: 0,
  // Keep together: the room's tow on this rider (N, from the latest snap), in the prediction too;
  // ownLegs: towed or not, on their own legs this step (onOwnLegs: their metres measured).
  myTow: 0,
  ownLegs: true,
  // The same as a share of the air resistance at this speed and wind (the trainer's draft and the meter).
  draftShare: 0,
  // The server's clock minus this one (ms), from the latest snapshot; and this rider as the room last
  // placed it (station and the room's lap count), for a race's countdown and standings.
  serverOffset: 0,
  mySnap: null as { s: number; lap: number } | null,
  // Desired server-side power override in watts, or null for keyboard
  // pedal control. Set by the debug panel; the input timer in Game forwards
  // changes to the server via Net.wattOverride().
  wattOverride: null as number | null,
  // performance.now() of the most recent teleport apply. We ignore server
  // reconciliation for a short grace window after a teleport — otherwise an
  // in-flight server snap (computed before the server saw our teleport
  // message) would drag the rider straight back.
  teleportAt: 0,

  // Debug orbit camera (only active when store.debugOrbit === true). yaw
  // and pitch are world-space angles around the rider; dist is metres from
  // the rider's torso height. Mouse drag updates yaw/pitch, wheel zooms.
  orbitYaw: 0,
  orbitPitch: -0.15,
  orbitDist: 7,
  /** Profile inspection: a fixed camera [from x, y, z, to x, y, z] in orbit mode, or null. */
  debugLook: null as number[] | null,
};
