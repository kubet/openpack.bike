// Wire protocol between client and server. Keep names short — this hits the wire 20×/s.
// Versioned so we can evolve without breaking deployed clients.

import type { CyclistAppearance } from "./appearance";
import type { BikeAppearance } from "./bikeAppearance";
import type { Workout } from "./workout";

/** 2: snapshots in binary (snapshotCodec.ts), riders named by their slot; everything else as 1,
 *  which rooms still speak to a tab opened before a deploy (JSON snapshots). */
export const PROTOCOL_VERSION = 2;
export const isProtocolVersion = (v: unknown): v is 1 | 2 => v === 1 || v === 2;
export const TICK_RATE = 20; // Hz
export const TICK_DT = 1 / TICK_RATE;

/** The pack of AI riders a rider asks for: its strength, or none. A room rides with the pack its
 *  first rider chose (`Room.settlePack`). */
/** "match": the pack at the rider's own W/kg (its spread kept), so there's always a group at their level. */
export type PackLevel = "off" | "easy" | "steady" | "strong" | "match";
export const PACK_LEVELS: readonly PackLevel[] = ["off", "easy", "steady", "strong", "match"];
export const isPackLevel = (v: unknown): v is PackLevel => PACK_LEVELS.includes(v as PackLevel);
/** A pack's strength: its riders' thresholds scaled from a steady pack's, which average PACK_FTP W. */
export const PACK_STRENGTH: Record<Exclude<PackLevel, "off" | "match">, number> = { easy: .8, steady: 1, strong: 1.25 };
export const PACK_FTP = 220;
/** A rider's FTP as the room keeps it (W); unknown or out of range: PACK_FTP. */
export function riderFtp(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 50 && value <= 600 ? Math.round(value) : PACK_FTP;
}
/** Riders the room simulates (the pack, a rider's pacer) have ids with these prefixes; the app
 *  labels them as bots, so nobody mistakes them for people. */
export const isBotId = (id: string) => id.startsWith("pack-") || id.startsWith("pacer-");
/** Pace partners ride between these W/kg, set in 0.1 steps. */
/** A pace partner's W/kg: up to 8 (a workout's hardest targets, chased without a trainer); the ride
 *  menu offers PACER_MENU_MAX_WKG at most. */
export const PACER_MIN_WKG = 1, PACER_MAX_WKG = 8, PACER_MENU_MAX_WKG = 5;
/** Private room codes: what a ride-together link carries. */
export const ROOM_CODE = /^[a-z0-9]{6,16}$/;
/** A ride's seat key (the hello's `seat`): 16 to 64 URL-safe characters. */
export const SEAT_KEY = /^[A-Za-z0-9_-]{16,64}$/;
export function newSeatKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}
export function newRoomCode(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789", bytes = crypto.getRandomValues(new Uint8Array(10));
  const code = Array.from(bytes, b => alphabet[b % alphabet.length]).join("");
  // Never one that reads as a group ride's.
  return isGroupRoom(code) ? newRoomCode() : code;
}
/** A group ride's room (the Group tab's link): "grp" and nine more, for riders with an account
 *  (the rooms refuse a guest: hub.go, server.ts). */
export const isGroupRoom = (code: string | undefined) => !!code && /^grp[a-z0-9]{3,13}$/.test(code);
export function newGroupRoomCode(): string {
  return `grp${newRoomCode().slice(0, 9)}`;
}
/** What a guest is told at a group ride's door (hub.go GroupNeedsAccount says it the same). */
export const GROUP_NEEDS_ACCOUNT = "Group rides are for riders with an account. Signing in is free.";
/** A rider's own route (imported or built): private, ridden alone or with the people they invite.
 *  The catalog's routes are the open, multiplayer roads. */
export const isCustomRoute = (map: string) => /^route_[a-f0-9]{32}$/.test(map);
export function pacerWkg(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(Math.max(PACER_MIN_WKG, Math.min(PACER_MAX_WKG, value)) * 10) / 10;
}

// --- Client -> Server ----------------------------------------------------

export type C2S =
  /** `at`: where the rider is (route station m, laps done) when reconnecting or continuing a saved
   *  ride; the server spawns the rider there instead of on the start line. `pack`: the pack asked for.
   *  `weightKg`: the rider's weight. */
  | { t: "hello"; v: number; name: string; map?: string; appearance?: CyclistAppearance; bikeAppearance?: BikeAppearance; at?: { s: number; lap: number; v?: number }; pack?: PackLevel;
      /** The client's random key for this ride, the same on every reconnect (SEAT_KEY): a connection
       *  with it takes over the rider it is, a dropped racer's held place included. */
      seat?: string;
      /** The rider's weight (kg), fixed for the connection: changing it mid-ride would change how fast they climb. */
      weightKg?: number;
      /** A pace partner at this W/kg (see `pacer`), brought back on a reconnect. */
      pacerWkg?: number;
      /** The rider's FTP (W): a "match" pack rides at their W/kg. */
      ftp?: number;
      /** A private room's code (a link shared with friends): its own room on the route. */
      room?: string;
      /** Start next to this account instead of on the start line: a friend's (the API's ticket vouches). */
      near?: string }
  /** A pace partner for this rider: a bot with the rider's weight that holds `wkg` exactly
   *  (no draft, never dragged by a group); null sends it home. */
  | { t: "pacer"; wkg: number | null }
  | { t: "pack"; level: PackLevel }
  /** The rider's FTP changed (W). */
  | { t: "ftp"; w: number }
  | { t: "input"; pedal: number; brake: number; seq: number; trainer?:{/** The reading as the sensor gave it; absent without one (the signal gone). */power?:number;cadence?:number;/** Estimated from wheel speed (a basic trainer), not measured. */est?:1}; /** Keyboard attack held (Shift). */ attack?: 1 }
  | { t: "ping"; ts: number }
  // Debug: snap server-side rider position to arc-length `s`. Without this,
  // local teleport gets immediately undone by server reconciliation since
  // the server is authoritative for `s`.
  | { t: "teleport"; s: number }
  // Override the rider's pedal-derived power output with an explicit
  // wattage (used by the debug panel for physics testing). `w = null`
  // clears the override and reverts to keyboard pedal control.
  | { t: "wattOverride"; w: number | null }
  | { t: "celebrate" } // short seated victory animation; does not alter physics
  /** A ride on (a thumbs-up) to another person in the room. */
  | { t: "rideOn"; to: string }
  | { t: "appearance"; appearance: CyclistAppearance }
  | { t: "bikeAppearance"; bikeAppearance: BikeAppearance }
  /** Races: start one over `distance` m (the room's riders may join during the countdown; `tt`: a
   *  time trial, no one drafting), join it, or leave it. */
  | { t: "race"; action: "start"; distance: number; tt?: boolean }
  | { t: "race"; action: "join" | "leave" }
  /** A private room keeps its riders together (on) or lets them ride apart. */
  | { t: "together"; on: boolean }
  /** A private room's group workout: anyone starts one (and hosts it); its host pauses, resumes,
   *  seeks (seconds into it) or stops it. */
  | { t: "group"; action: "start"; workout: Workout }
  | { t: "group"; action: "pause" | "resume" | "stop" }
  | { t: "group"; action: "seek"; elapsed: number };

/** A private room's group workout: everyone rides the host's workout on the room's clock, seconds
 *  in = ((pausedAt ?? now) − startAt) / 1000; each rider's watts are their own FTP's. `id` changes
 *  with each start. */
export interface GroupWorkout { id: number; workout: Workout; host: string; startAt: number; pausedAt: number | null }
/** The largest workout a room relays (its JSON), and the most steps. */
export const GROUP_WORKOUT_MAX_BYTES = 32768, GROUP_WORKOUT_MAX_STEPS = 400;
/** A workout within both (its JSON in UTF-8 bytes, as the Go room counts it). */
export function groupWorkoutFits(w: object): boolean {
  const steps = (w as { steps?: unknown }).steps;
  return Array.isArray(steps) && steps.length <= GROUP_WORKOUT_MAX_STEPS && new TextEncoder().encode(JSON.stringify(w)).length <= GROUP_WORKOUT_MAX_BYTES;
}

// --- Races ------------------------------------------------------------------

/** A race's countdown: time to join, then everyone lines up on one start grid. */
export const RACE_COUNTDOWN_MS = 15_000;
export const RACE_MIN_M = 500, RACE_MAX_M = 100_000;
/** Places on the start grid are this far apart, behind the start line (m). */
export const RACE_GRID_M = 2;
/** After the first person finishes, the others have this long; then the race is done. */
export const RACE_GRACE_MS = 180_000;
/** A finished race's results stay up this long (or until the next race). */
export const RACE_KEEP_MS = 120_000;
/** The longest a race runs. */
export const RACE_MAX_MS = 4 * 3600_000;
/** How a person's numbers stood up (the honest-numbers check): measured and within reach,
 *  not measured (the keyboard), estimated (a basic trainer's speed curve), or flagged (with the
 *  reason). Bots have none. */
export type RaceVerdict = "verified" | "unmeasured" | "estimated" | "flagged";
/** A race's categories, set at the start by what supplies each person's watts: a trainer or power
 *  meter (absent), or the keyboard ("kb"). Both ride the same road; each is placed only against its
 *  own category, as categories are in other cycling games. The bots ride in both. */
export type RaceCategory = "kb";
/** Seconds a person may ride on the other input than their category's (a trainer reconnecting)
 *  before their time is flagged: a race counts one kind of power. */
export const RACE_SWITCH_GRACE_S = 5;
/** Seconds of measured power a race needs to judge (a 500 m race lasts under a minute). */
export const RACE_MIN_MEASURED_S = 10;
/** `origin` and `offset` (set at the start): the rider's progress is its laps × route length +
 *  station − origin + offset (offset: its grid place behind the line, ≤ 0). */
/** `kg`: the weight the entrant races at, when the room holds them above their own (a weight that
 *  dropped within the week counts in races once it has stood 7 days: the account's highest of the
 *  week). */
export interface RaceEntrant { id: string; name: string; bot?: true; cat?: RaceCategory; origin: number; offset: number; kg?: number; finishMs?: number; verdict?: RaceVerdict; flag?: string }
/** `event`: a scheduled ride's race, called by its room at its time (no host); `tt`: a time trial,
 *  its racers taking no draft and giving none; `startS`: its start line (route station, m). */
export interface RaceView { id: number; event?: true; quick?: true; phase: "countdown" | "racing" | "done"; distance: number; tt?: true; startS: number; host: string; startAt: number; entrants: RaceEntrant[] }

// --- Server -> Client ----------------------------------------------------

export type S2C =
  | { t: "welcome"; id: string; slot?: number; trackLength: number; tickRate: number }
  | { t: "snap"; tick: number; ts: number; riders: RiderSnap[] }
  | { t: "join"; rider: RiderInfo }
  | { t: "leave"; id: string }
  | { t: "appearance"; id: string; appearance: CyclistAppearance }
  | { t: "bikeAppearance"; id: string; bikeAppearance: BikeAppearance }
  | { t: "pong"; ts: number; serverTs: number }
  /** A ride on: to its receiver who it is from, to its giver that it went (`to`), with the other's name. */
  | { t: "rideOn"; from?: string; to?: string; name: string }
  /** A rider's segment jersey now (the Go rooms: the day's fastest on the route's sprint or climb,
   *  measured); null: none. `quiet`: what was (a join, the room's first look), not a change just
   *  now; `beaten`: lost to a faster time (else its time aged off the day's board); `led`: to the
   *  rider alone, they lead that jersey's segment too but wear this one (the sprint's comes first). */
  | { t: "jersey"; id: string; jersey: Jersey | null; quiet?: true; beaten?: true; led?: Jersey }
  /** The room counted a catalog route ridden whole on measured power, the account's badge and its XP
   *  (the Go rooms, a signed-in rider): the game shows the badge on this, as the account has it. */
  | { t: "routeBadge" }
  /** A timed segment ridden over its start and end: its official time on the room's clock (ms),
   *  its category (absent: a trainer or power meter; "kb": the keyboard) and the honest-numbers
   *  verdict, as a race judges it; `towed`: pulled or held back by the keep-together group on some
   *  of it (the group's pull in the time: on no board, and no record); `lighter`: ridden lighter
   *  than the week's weight (segments.ts SEGMENT_KG_SLACK: the rider's record, on no board). */
  | { t: "segment"; id: string; ms: number; cat?: RaceCategory; verdict: RaceVerdict; flag?: string; towed?: true; lighter?: true }
  /** The pack the room rides with, and whose choice it is when not the receiver's. */
  | { t: "pack"; level: PackLevel; host?: string }
  /** The room's race, sent when it changes; null: none. */
  | { t: "race"; race: RaceView | null }
  /** A private room keeps its riders together, or not (sent when it changes, and to a newcomer when on). */
  | { t: "together"; on: boolean }
  /** A private room's group workout when it changes, and to a newcomer while one runs; null: none. */
  | { t: "group"; group: GroupWorkout | null }
  /** Refused or failed; `code` "full": the rooms take no more people now, "roomFull": this room. */
  /** `account`: a group ride's room, for riders with an account (GROUP_NEEDS_ACCOUNT). */
  | { t: "err"; msg: string; code?: "full" | "roomFull" | "account" };

/** A segment jersey: the day's fastest on a route's sprint ("sprint") or climb ("kom"). */
export type Jersey = "sprint" | "kom";
export interface RiderInfo {
  id: string;
  name: string;
  jersey?: Jersey;
  /** Its number in the room: binary snapshots name riders by it. */
  slot?: number;
  appearance?: CyclistAppearance;
  bikeAppearance?: BikeAppearance;
}

/** Snapshots, as each person is sent them: the riders within SNAP_NEAR_M along the road (at most the
 *  SNAP_NEAR_MAX nearest) every tick, the receiver always, and everyone every SNAP_FULL_EVERY ticks
 *  (twice a second): what is drawn close up and drafted behind moves 20 times a second, the far
 *  riders on the map and in the lists twice, carried on at their speed in between. Positions and
 *  speeds to the centimetre. (A room of 50 spread along a route sent each person all 50, 20 times
 *  a second: 110 KB/s, and as much again through the game server.) */
export const SNAP_NEAR_M = 300, SNAP_NEAR_MAX = 32, SNAP_FULL_EVERY = 10;

// Compact per-tick rider state. `s` is arc-length along the closed-loop track in metres.
export interface RiderSnap {
  id: string;
  s: number;       // arc-length position along track (m)
  v: number;       // speed along track (m/s)
  lap: number;     // completed laps
  power: number;   // current power (W) — HUD and cycling posture/cadence
  cadence?:number; // measured trainer cadence, including an explicit stopped crank
  // Watts saved THIS tick by sitting in another rider's draft (0 if not
  // drafting). Computed server-side from the gap to the nearest rider
  // ahead; the rider's effective aero drag is reduced by the same factor.
  draft: number;
  /** Keep together (a private room's choice): the force towing this rider toward the group (N; <0
   *  holds a rider ahead back). Omitted when none. */
  tow?: number;
  celebrating?: boolean;
}

export function encode(msg: C2S | S2C): string {
  return JSON.stringify(msg);
}

export function decode<T = unknown>(raw: string | ArrayBuffer): T {
  if (typeof raw === "string") return JSON.parse(raw) as T;
  return JSON.parse(new TextDecoder().decode(raw)) as T;
}

/** A timed segment's official result, as the room sends it. */
export type SegmentResult = Omit<Extract<S2C, { t: "segment" }>, "t">;
