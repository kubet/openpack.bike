// Authoritative game room. One room for now — sharding/instancing later.
// Tick at TICK_RATE Hz, integrate every rider's 1D motion along the track,
// broadcast a snapshot. Clients predict locally and reconcile.
//
// The rooms riders use run in the Go backend (backend/internal/game), a port of this file, pack.ts
// and the shared physics; this room serves when that backend is unreachable. Change them together:
// `bun bin/room-trace.ts` rewrites the trace the Go rooms are tested against.

import type { ServerWebSocket } from "bun";
import { appearanceEquals, appearanceForSeed, normalizeAppearance, type CyclistAppearance } from "@shared/appearance";
import {
  TICK_RATE,
  TICK_DT,
  type C2S,
  type RiderSnap,
  type PackLevel,
  isPackLevel,
  pacerWkg,
  riderFtp,
  encode,
  SNAP_FULL_EVERY, SNAP_NEAR_M, SNAP_NEAR_MAX,
  RACE_COUNTDOWN_MS, RACE_GRACE_MS, RACE_GRID_M, RACE_KEEP_MS, RACE_MAX_M, RACE_MAX_MS, RACE_MIN_M, RACE_MIN_MEASURED_S, RACE_SWITCH_GRACE_S,
  type RaceEntrant,
  type RaceView,
  type GroupWorkout,
  groupWorkoutFits,
} from "@shared/protocol";
import { checkEffort, type EffortSample } from "@shared/honesty";
import { snapEntry, snapFrame } from "@shared/snapshotCodec";
import { KEYBOARD_RIDER_KG, KEYBOARD_THRESHOLD_W, riderCdA, riderKg, systemMass } from "@shared/bikes";
import type { MapData } from "@shared/mapFormat";
import { routeDelta, routeEnvironmentSamples, routeStation } from "@shared/routeCurve";
import { SEGMENT_EDGE_M, SEGMENT_KG_SLACK, SEGMENT_MAX_S, SEGMENT_ROLL_IN_S, onSegment } from "@shared/segments";
import {aerodynamicForce,roadLoadForce,DRIVETRAIN_EFFICIENCY,ROLLING_RESISTANCE,DRAFT_MAX_SHARE,DRAFT_BIKE_LEN_M,DRAFT_END_M,draftOneWheel,holdPower,sitInSpeed} from "@shared/ridePhysics";
import { normalizeBikeAppearance, bikeAppearanceEquals, type BikeAppearance } from "@shared/bikeAppearance";
import { keyboardAttack, RESERVE_J } from "@shared/attack";
import { CHASE_M, PACK, STOPPED_MPS, WAIT_BRAKE, WAIT_M, packPower, packRider, packStarts, packState, type PackRider, type PackState } from "./pack";
import { BIKE_APPEARANCE_PRESETS } from "@shared/bikeAppearance";
import { goReads } from "./inbound";

/** AI pack riders in every room (OPENPACK_PACK=0 turns them off). */
export const PACK_ENABLED = process.env.OPENPACK_PACK !== "0";

interface ClientData {
  id: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rider?: any;
}

interface Rider {
  id: string;
  name: string;
  /** Body weight (kg), fixed for the connection; the bike's is added (systemMass). */
  weightKg: number;
  /** A signed-in person's weight for races, when above their own: the highest their account stood
   *  at this week (the backend's RaceWeight). Their races ride and are judged at it. */
  raceKg?: number;
  /** The rider's account (what the backend adds for a signed-in rider): races are for accounts. */
  userId?: string;
  /** Just joined: the next snapshot it gets is the whole room's (not only the riders near it). */
  wholeRoomDue?: boolean;
  /** Its number in the room (the lowest free when it came): binary snapshots name riders by it. */
  slot: number;
  /** A person whose client takes binary snapshots (protocol v2, snapshotCodec.ts). */
  binary?: boolean;
  /** A person's FTP (W), for a "match" pack; the room's bots have their own. */
  ftp: number;
  s: number;
  v: number;
  /** Back at speed: segments begun before this tick are untimed (SEGMENT_ROLL_IN_S). */
  rollInTick?: number;
  lap: number;
  // Latest input from client; clamped 0..1.
  pedal: number;
  brake: number;
  /** Keyboard attack held, and the anaerobic reserve it draws on (J). */
  attack: boolean;
  reserve: number;
  // If non-null, OVERRIDES pedal-derived power with this exact wattage
  // (debug panel uses this for physics testing). The rider's effective
  // pedal/seq still flow normally — only the resulting power is replaced.
  wattOverride: number | null;
  /** The watts the physics rides on a trainer (0 while it gives no reading); null: not on one. */
  trainerPower:number|null;
  /** The trainer power as reported, before the physics' 2500 W cap: what a race's honest-numbers
   *  check judges (a reading over SPIKE_W is a glitch or made up, and the cap would hide it). Null
   *  without a reading (the signal gone, a sensor not yet heard): no measured power then, for the
   *  gun or a race's or a segment's seconds (it was a measured 0 W). As the Go room. */
  reportedPower?:number|null;
  /** Its trainer power is estimated from wheel speed (a basic trainer), not measured. */
  estimated?:boolean;
  cadence:number|undefined;
  inputAt:number;
  // Power applied last tick (W) — for HUD display.
  power: number;
  // Watts saved THIS tick by drafting (= aero saving). Computed each tick
  // before integrate, broadcast in the snap.
  draft: number;
  /** Keep together: the force toward the group this tick (N), see computeTows. */
  tow?: number;
  /** A keyboard rider's pedal this tick, eased to sit on the wheel ahead (computeSitIns). */
  sit?: number;
  // Last input sequence number echoed back for client reconciliation.
  ackSeq: number;
  /** Messages that make the room tell everyone, as a token bucket (chatter()). */
  chatter?: { tokens: number; at: number };
  celebrationUntil: number;
  appearance: CyclistAppearance;
  bikeAppearance:BikeAppearance;
  /** Humans only; pack riders have no connection. */
  ws?: ServerWebSocket<ClientData>;
  /** The client's key for this ride (the hello's `seat`), and while a dropped racer's place is held,
   *  the hold's end (Date.now ms). */
  seat?: string;
  heldUntil?: number;
  pack?: { index: number; rider: PackRider; state: PackState };
  /** A rider's pace partner: whose it is, and the W/kg it holds. */
  pacer?: { owner: string; wkg: number };
  /** The pack a human asked for (the room rides with its first human's). */
  packWish?: PackLevel;
  /** The timed segments the rider is on, by id (they may overlap: each is timed on its own): entered
   *  `startTick`, its start crossed `lead` s before it; untimed when entered away from its start
   *  (`partial`); `towed` by the keep-together group on a tick of it, `lighter` than the week's
   *  weight on one (SEGMENT_KG_SLACK); its seconds kept as a race entrant's for the honest-numbers
   *  check. */
  segments?: Map<string, { id: string; endS: number; startTick: number; lead: number; partial: boolean; towed?: true; lighter?: true; runner: RaceRunner }>;
  /** When this person last gave a ride on to each other one (ms). */
  rideOnsGiven?: Map<string, number>;
}

// Physics tunables (real-world calibrated; the road load itself is @shared/ridePhysics).
//   • Keyboard riders: KEYBOARD_THRESHOLD_W at KEYBOARD_RIDER_KG, the same for all (bikes.ts).
//   • Each rider's drag area from their weight (riderCdA, bikes.ts): 0.32 m² at 75 kg.
//   • MAX_SPEED capped at 22 m/s ≈ 79 km/h to bound descent terminal velocity.
const MIN_SPEED = 0.0;
const MAX_SPEED = 22.0;

// Drafting, from the research: one wheel ahead cuts ~38% of the air (Olds 1998's fit of Kyle 1979,
// full to a 0.5 m wheel gap, fading out by 6 m); a line of riders ahead cuts more (Barry 2015,
// Blocken 2018: 2nd, 3rd and 4th wheel ≈ 38%, 46%, 49%); a leader with someone on the wheel gains
// ~2% (Blocken 2013/2018). Gaps are wheel to wheel: the route gap less a bike length (closer than a
// bike length is alongside, and the draft comes from the wheel beyond).
// The one-wheel curve and the gaps are shared with the HUD's draft strip (@shared/ridePhysics).
const BIKE_LEN_M = DRAFT_BIKE_LEN_M;
const DRAFT_LINE = [1, 1.2, 1.3];
const DRAFT_CAP = 0.5;
const DRAFT_LEAD = DRAFT_MAX_SHARE - DRAFT_CAP;
const DRAFT_LEAD_M = 1;
/** Pack riders ride round a rider slower than this (m/s), not on its wheel. */
const WHEEL_MIN_MPS = 3;
/** A pace partner starts this far ahead of its rider (m). */
const PACER_LEAD_M = 8;
/** Most steps a room catches up in one go after a stall (0.5 s at 20 Hz). */
const MAX_CATCH_UP_STEPS = 10;

/** A race entrant as the room keeps it: its seconds of measured power for the honest-numbers check,
 *  whether its power was ever set by hand or estimated, and its seconds on each input (a race counts
 *  one kind of power: its category's). */
/** `trainerS` / `keyboardS`: seconds ridden on each kind of power, counted tick by tick; `tick`:
 *  this second so far, every tick of it (a sample is the second's mean, not one tick of it: power
 *  sent honest on the sampled tick and huge between would otherwise pass). */
interface RaceRunner extends RaceEntrant { samples: EffortSample[]; override: boolean; estimated: boolean; trainerS: number; keyboardS: number; tick: { power: number; powerTicks: number; cadence: number; cadenceTicks: number }; segment?: true }
/** Reported trainer watts are kept up to this for the honest-numbers check (the physics caps at 2500). */
const REPORTED_MAX_W = 20000;
/** Messages that make the room tell everyone (settings, races, group rides): a few a second per
 *  rider, CHATTER_PER_S up to CHATTER_BURST at once, so no one can flood the others' connections. */
const CHATTER_KINDS: ReadonlySet<string> = new Set(["pacer", "celebrate", "group", "together", "ftp", "pack", "appearance", "bikeAppearance", "race", "rideOn"]);
/** One ride on from a person to another this often at most (ms). */
const RIDE_ON_GAP_MS = 30_000;
const CHATTER_PER_S = 2, CHATTER_BURST = 6;
function chatter(rider: Rider, now: number): boolean {
  const c = rider.chatter ??= { tokens: CHATTER_BURST, at: now };
  c.tokens = Math.min(CHATTER_BURST, c.tokens + Math.max(0, now - c.at) / 1000 * CHATTER_PER_S); c.at = now;
  if (c.tokens < 1) return false;
  c.tokens -= 1;
  return true;
}
/** `lastInAt`: when a person last crossed the line. */
interface RaceState { id: number; phase: RaceView["phase"]; distance: number; tt: boolean; host: string; startAt: number; startS: number; startTick: number; entrants: RaceRunner[]; firstFinishAt: number; lastInAt: number; doneAt: number }

/** Keep together: riders ride free within this of the group's middle (m); past it, a spring (N/m)
 *  and a damper on the speed apart (N per m/s) pull them back, never more than TOGETHER_MAX_N. A 4
 *  W/kg rider with a 3 W/kg one on an 8% climb needs about 8 N; 40 holds a 200 W gap at 5 m/s. */
export const TOGETHER_FREE_M = 3, TOGETHER_SPRING = 4, TOGETHER_DAMP = 30, TOGETHER_MAX_N = 40;
/** A newcomer to a private room starts this far (m) behind its first person (hub.go joinBehindM). */
const JOIN_BEHIND_M = 4;
/** A group workout ends this long (s) after its last second (every rider's own clock has marked it
 *  done by then). */
const GROUP_END_GRACE_S = 10;

/** What others are told of a rider (its join): its slot names it in binary snapshots. */
const riderInfo = (r: Rider) => ({ id: r.id, name: r.name, appearance: r.appearance, bikeAppearance: r.bikeAppearance, slot: r.slot });

/** A racer whose connection drops mid-race keeps their place (and their race) this long; back with
 *  the same seat key, they ride on in it (the Go rooms' RaceHoldMs). */
export const RACE_HOLD_MS = 30_000;
/** Stands in for a held racer's dropped connection: still a person in the room, told nothing. */
const HELD = { send() {}, readyState: 3, data: { id: "" } } as unknown as ServerWebSocket<ClientData>;

export class Room {
  riders = new Map<string, Rider>();
  /** The room's race: counting down, racing, or done (results kept a while). */
  private race: RaceState | null = null;
  /** The pack the room rides with now; a change asked for while a race is on waits for its end. */
  private packLevel: PackLevel = "off";
  private packDue = false;
  /** Development tools: jumps along the route ("teleport") and power set by hand ("wattOverride",
   *  the debug panel's). Allowed on a development server (OPENPACK_DEV=1) and in scripted runs that
   *  set it; a jump never to a rider in a race. Elsewhere a rider's watts are their own. */
  devTools = process.env.OPENPACK_DEV === "1";
  /** A private room (a ride-together link): its riders may choose to keep together. */
  privateRoom = false;
  private together = false;
  private group: GroupWorkout | null = null;
  private groupSeq = 0;
  /** The group workout's length (s): it ends GROUP_END_GRACE_S after it. */
  private groupLengthS = 0;
  private raceSeq = 0;
  tick = 0;
  startedAt = Date.now();
  // Loaded map drives physics — track length & grade come from this.
  private map: MapData;
  private trackLength: number;
  // Pre-computed grade samples — indexed by `s`-bucket for fast lookup.
  private gradeSamples: number[];
  private headwindSamples:number[];
  /** The surface's rolling resistance along the route, where it isn't tarmac all the way. */
  private rollingSamples:number[]|undefined;

  constructor(map: MapData) {
    this.map = map;
    this.trackLength = map.length;
    const environment=routeEnvironmentSamples(map);this.gradeSamples=environment.grades;this.headwindSamples=environment.headwinds;this.rollingSamples=environment.rollings;
  }
  private interval: ReturnType<typeof setInterval> | null = null;
  private lastAdvance = 0;
  private owed = 0;

  /** A tick threw (advanceOrEnd): the room has ended and its riders went to a new one. */
  crashed = false;
  /** Called once when the room crashes: the server forgets it, so riders coming back get a new one. */
  onCrash?: () => void;

  start() {
    if (this.interval) return;
    this.lastAdvance = performance.now();
    this.interval = setInterval(() => this.advanceOrEnd(), 1000 / TICK_RATE);
    console.log(`[room] tick loop started @ ${TICK_RATE}Hz`);
  }

  /** One tick. An error in it ends this room alone, logged: thrown from a timer it ended the
   *  process, the site and every ride with it. Its riders' connections close and they come back
   *  to a new room, where they were (the backend's rooms do the same: Room.advance). */
  private advanceOrEnd() {
    try { this.advance(); }
    catch (error) {
      console.error("[room] a tick threw; the room ends and its riders come back to a new one:", error);
      this.crashed = true;
      this.stop();
      for (const x of this.riders.values()) try { x.ws?.close(1011, "Room restarting"); } catch { /* already gone */ }
      this.onCrash?.();
    }
  }

  /** Runs the fixed steps the clock owes, then sends one snapshot. A main-thread stall (a route
   *  import, world preparation) used to freeze every ride for its length while clients kept
   *  riding on; the world now catches up, at most MAX_CATCH_UP_STEPS at once. */
  private advance() {
    const now = performance.now();
    this.owed = Math.min(this.owed + (now - this.lastAdvance) / 1000, MAX_CATCH_UP_STEPS * TICK_DT);
    this.lastAdvance = now;
    let steps = 0;
    while (this.owed >= TICK_DT) { this.owed -= TICK_DT; this.simulate(); steps++; }
    if (steps) this.sendSnapshot();
  }

  stop() {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  add(ws: ServerWebSocket<ClientData>, name: string, appearance?: CyclistAppearance, bikeAppearance?:BikeAppearance, at?: { s: number; lap: number; v?: number }, pack?: PackLevel, weightKg?: number, pacer?: number, ftp?: number, seat?: string): Rider {
    // The same seat again (a reconnect, maybe before the old connection is known to be gone): the
    // rider it is, on this connection.
    const seated = seat ? this.seated(seat) : undefined;
    if (seated) { this.reseat(seated, ws); return seated; }
    if (seat && this.privateRoom) this.seatsSeen.add(seat);
    const id = ws.data.id;
    // On the start line, or where the rider was: a reconnect or a continued ride keeps its place.
    // Lateral lane offset on the client keeps multiple riders from overlapping visually.
    const closed = this.map.closed !== false, len = this.trackLength || 1;
    let offset = at && Number.isFinite(at.s) ? routeStation(at.s, len, closed) : 0;
    let lap = closed && at && Number.isFinite(at.lap) ? Math.max(0, Math.min(100000, Math.floor(at.lap))) : 0;
    // Back at the speed it had (a reconnect, a deploy): stopped dead, it lost 110 m in 40 s.
    const v = at && Number.isFinite(at.v) ? Math.max(0, Math.min(MAX_SPEED, at.v!)) : 0;
    // A private room's newcomer with no place of its own starts just behind its first person riding
    // (else its first), on the group's wheel (hub.go's leaderFor, whose friend to start next to comes
    // only in an API ticket); never at a point-to-point route's finish. On a loop, a step back over
    // the line is the lap before (none before the first: on the line); a point-to-point route has none.
    const people = !at && this.privateRoom ? [...this.riders.values()].filter(r => r.ws && (closed || r.s < this.trackLength)) : [];
    const now = Date.now(), leader = people.find(r => r.brake < 1 && now - r.inputAt <= 2000) ?? people[0];
    if (leader) {
      offset = closed && leader.s - JOIN_BEHIND_M < 0 && leader.lap === 0 ? 0 : routeStation(leader.s - JOIN_BEHIND_M, len, closed);
      lap = closed ? (leader.s - JOIN_BEHIND_M < 0 && leader.lap > 0 ? leader.lap - 1 : leader.lap) : 0;
    }
    const rider: Rider = {
      id,
      slot: this.freeSlot(),
      wholeRoomDue: true,
      name: (typeof name === "string" ? name.slice(0, 24) : "") || `rider-${id.slice(0, 4)}`,
      weightKg: riderKg(weightKg),
      ftp: riderFtp(ftp),
      s: offset,
      v,
      lap,
      pedal: 0,
      // Brakes on until the first input: a rider still loading the world doesn't roll off downhill.
      brake: v > 0 ? 0 : 1,
      ...(v > 0 ? { rollInTick: this.tick + SEGMENT_ROLL_IN_S * TICK_RATE } : {}),
      attack: false,
      reserve: RESERVE_J,
      wattOverride: null,
      trainerPower:null,
      cadence:undefined,
      inputAt:Date.now(),
      power: 0,
      draft: 0,
      ackSeq: 0,
      celebrationUntil: 0,
      appearance: normalizeAppearance(appearance, appearanceForSeed(id)),
      bikeAppearance:normalizeBikeAppearance(bikeAppearance),
      ws,
      packWish: isPackLevel(pack) ? pack : undefined,
      ...(seat ? { seat } : {}),
    };
    this.placeOnSegments(rider);
    this.riders.set(id, rider);
    ws.data.rider = rider;
    // Notify others.
    this.broadcastExcept(id, { t: "join", rider: riderInfo(rider) });
    // Welcome the new client.
    ws.send(
      encode({
        t: "welcome",
        id,
        slot: rider.slot,
        trackLength: this.trackLength,
        tickRate: TICK_RATE,
      })
    );
    this.settlePack(rider);
    this.setPacer(rider, pacerWkg(pacer));
    // A race counting down (or its results): the newcomer sees it, and can join in time.
    if (this.race) ws.send(encode({ t: "race", race: this.raceView() }));
    // Keep-together and the group workout as they are, off and none too: one back from a drop, or in
    // a room started anew, may still hold what was.
    ws.send(encode({ t: "together", on: this.together }));
    ws.send(encode({ t: "group", group: this.group }));
    return rider;
  }

  /** The seats that rode in this private room: a guest may come back on theirs (guestMayJoin). */
  private seatsSeen = new Set<string>();
  /** A guest in a private room rides it alone (a group ride is for accounts; hub.go says it the
   *  same): not where another person rides, unless coming back on a seat of theirs. */
  guestMayJoin(seat?: string): boolean { return !this.humans() || (!!seat && this.seatsSeen.has(seat)); }

  /** The person riding with this seat key, if any. */
  seated(seat: string): Rider | undefined {
    for (const r of this.riders.values()) if (r.seat === seat && r.ws) return r;
    return undefined;
  }

  /** A rider on a new connection (the same seat): told what a newcomer is (the roster after, as for
   *  one), as the rider they were; everyone else sees them ride on. */
  private reseat(rider: Rider, ws: ServerWebSocket<ClientData>) {
    rider.ws = ws; rider.heldUntil = undefined; rider.wholeRoomDue = true;
    ws.data.rider = rider;
    ws.send(encode({ t: "welcome", id: rider.id, slot: rider.slot, trackLength: this.trackLength, tickRate: TICK_RATE }));
    this.settlePack();
    if (this.race) ws.send(encode({ t: "race", race: this.raceView() }));
    // Keep-together and the group workout as they are, off and none too: one back from a drop, or in
    // a room started anew, may still hold what was.
    ws.send(encode({ t: "together", on: this.together }));
    ws.send(encode({ t: "group", group: this.group }));
  }

  /** A person out (`ws`: only while that connection is still theirs). A racer mid-race with a seat
   *  key is held instead (RACE_HOLD_MS): still on the road and in the race until back, or the hold
   *  ends (the tick takes them out then). */
  remove(id: string, ws?: ServerWebSocket<ClientData>, holdOver = false) {
    const rider = this.riders.get(id);
    if (!rider || (ws && rider.ws !== ws)) return;
    if (!holdOver && rider.seat && !rider.heldUntil && this.racingUnfinished(id)) {
      rider.ws = HELD; rider.heldUntil = Date.now() + RACE_HOLD_MS;
      rider.pedal = 0; rider.brake = 0; rider.attack = false;
      return;
    }
    if (!this.riders.delete(id)) return;
    this.broadcast({ t: "leave", id });
    this.dropRunner(id);
    // Their pace partner goes with them.
    if (this.riders.delete(`pacer-${id}`)) this.broadcast({ t: "leave", id: `pacer-${id}` });
    // Nobody left to ride with, the pack goes home too; the first rider gone, the next one's choice holds.
    this.settlePack();
    // A group workout's host gone: the next person in the room hosts it (none left: it ends).
    if (this.group?.host === id) {
      const next = [...this.riders.values()].find(r => r.ws);
      this.group = next ? { ...this.group, host: next.id } : null;
      this.broadcast({ t: "group", group: this.group });
    }
  }

  /**
   * The room rides with the pack its first human asked for (a steady one unless they chose): none,
   * or one at that strength. A pack is brought to where `near` rides (the rider who arrived or
   * asked for one); a new choice of strength changes the riders on the road, not where they are.
   * Every human hears which pack it is, and whose choice when not theirs. While a race is on its
   * field rides as it lined up: a new choice (or host, or the host's FTP) takes effect at its end.
   */
  settlePack(near?: Rider) {
    const all = [...this.riders.values()], host = all.find(r => r.ws), pack = all.filter(r => r.pack);
    if (host && this.raceLive()) {
      this.packDue = true;
      for (const r of all) r.ws?.send(encode({ t: "pack", level: this.packLevel, ...(r !== host ? { host: host.name } : {}) }));
      return;
    }
    this.packDue = false;
    const level: PackLevel = this.packLevel = PACK_ENABLED && host ? host.packWish ?? "steady" : "off";
    const hostWkg = host ? host.ftp / host.weightKg : undefined;
    if (level === "off") this.dropPack();
    else if (!pack.length) this.spawnPack(level, (near ?? host)!.s, hostWkg);
    else for (const r of pack) r.pack!.rider = packRider(r.pack!.index, level, hostWkg);
    for (const r of all) r.ws?.send(encode({ t: "pack", level, ...(host && r !== host ? { host: host.name } : {}) }));
  }

  /** Takes the pack riders out. */
  private dropPack() {
    for (const r of [...this.riders.values()]) if (r.pack) { this.riders.delete(r.id); this.broadcast({ t: "leave", id: r.id }); this.dropRunner(r.id); }
  }

  /** A rider's pace partner: their weight, just ahead, holding `wkg` exactly; null: none.
   *  A new pace for one already riding changes it where it is (a workout's steps move it). */
  private setPacer(owner: Rider, wkg: number | null) {
    const id = `pacer-${owner.id}`, current = this.riders.get(id);
    if (current && wkg !== null) {
      current.pacer!.wkg = wkg;
      current.name = `Pacer ${wkg.toFixed(1)}`;
      this.broadcast({ t: "join", rider: riderInfo(current) });
      return;
    }
    if (this.riders.delete(id)) this.broadcast({ t: "leave", id });
    if (wkg === null) return;
    const closed = this.map.closed !== false, s = routeStation(owner.s + PACER_LEAD_M, this.trackLength || 1, closed);
    const pacer: Rider = {
      id, slot: this.freeSlot(), name: `Pacer ${wkg.toFixed(1)}`, weightKg: owner.weightKg, ftp: owner.ftp, s, v: owner.v, lap: owner.lap, pedal: 0, brake: 0, attack: false, reserve: RESERVE_J,
      wattOverride: wkg * owner.weightKg, trainerPower: null, cadence: undefined, inputAt: Date.now(), power: 0, draft: 0, ackSeq: 0, celebrationUntil: 0,
      appearance: appearanceForSeed("pacer"), bikeAppearance: normalizeBikeAppearance(BIKE_APPEARANCE_PRESETS[0].style),
      pacer: { owner: owner.id, wkg },
    };
    this.riders.set(id, pacer);
    this.broadcast({ t: "join", rider: riderInfo(pacer) });
  }

  private spawnPack(level: Exclude<PackLevel, "off">, from: number, hostWkg?: number) {
    const starts = packStarts(this.trackLength, this.map.closed !== false, from);
    PACK.forEach((_, i) => {
      const id = `pack-${i}`, rider = packRider(i, level, hostWkg);
      const bot: Rider = {
        id, slot: this.freeSlot(), name: rider.name, weightKg: rider.weightKg, ftp: rider.ftp, s: starts[i] ?? 0, v: 6, lap: 0, pedal: 0, brake: 0, attack: false, reserve: RESERVE_J,
        wattOverride: null, trainerPower: null, cadence: undefined, inputAt: Date.now(), power: 0, draft: 0, ackSeq: 0, celebrationUntil: 0,
        appearance: appearanceForSeed(id), bikeAppearance: normalizeBikeAppearance(BIKE_APPEARANCE_PRESETS[(i * 2 + 1) % BIKE_APPEARANCE_PRESETS.length].style),
        pack: { index: i, rider, state: packState(i + 1, (Date.now() - this.startedAt) / 1000) },
      };
      this.riders.set(id, bot);
      this.broadcast({ t: "join", rider: riderInfo(bot) });
    });
  }

  handle(rider: Rider, msg: C2S) {
    // (A message the Go rooms wouldn't read, with a field of another type, isn't read here either.)
    if (!goReads(msg)) return;
    if (rider.heldUntil) return;
    if (CHATTER_KINDS.has(msg.t) && !chatter(rider, Date.now())) return;
    switch (msg.t) {
      case "input":
        rider.pedal = clamp01(msg.pedal);
        rider.brake = clamp01(msg.brake);
        rider.attack = msg.attack === 1;
        rider.ackSeq = msg.seq | 0;
        rider.inputAt=Date.now();
        // No trainer, or trainer null: the keyboard (as the Go room reads it).
        rider.reportedPower=msg.trainer!=null&&typeof msg.trainer.power==="number"&&Number.isFinite(msg.trainer.power)?Math.max(0,Math.min(REPORTED_MAX_W,msg.trainer.power)):null;
        rider.trainerPower=msg.trainer==null?null:Math.min(2500,rider.reportedPower??0);
        rider.estimated=msg.trainer?.est===1;
        rider.cadence=typeof msg.trainer?.cadence==="number"&&Number.isFinite(msg.trainer.cadence)?Math.max(0,Math.min(220,msg.trainer.cadence)):undefined;
        return;
      case "ping":
        rider.ws?.send(encode({ t: "pong", ts: msg.ts, serverTs: Date.now() }));
        return;
      case "teleport": {
        // A development tool (the profiler's jumps): never in a race, and only on a development server.
        if (!this.devTools || this.racing(rider.id)) return;
        const len = this.trackLength || 1;
        const target = routeStation(msg.s,len,this.map.closed!==false);
        rider.s = target;
        rider.v = 0;
        rider.segments?.forEach(seg => { seg.partial = true; });
        if(this.map.closed===false)rider.lap=0;
        return;
      }
      case "wattOverride":
        if (!this.devTools) return;
        rider.inputAt=Date.now();
        rider.wattOverride =
          msg.w == null || msg.w <= 0 || !Number.isFinite(msg.w)
            ? null
            : Math.min(2000, msg.w);
        return;
      case "celebrate":
        rider.celebrationUntil = Date.now() + 3500;
        return;
      case "rideOn": {
        // To another person here (not a bot, not yourself), once a pair every RIDE_ON_GAP_MS: they
        // are told who it is from, the giver that it went.
        const to = typeof msg.to === "string" ? this.riders.get(msg.to) : undefined, now = Date.now();
        if (!to?.ws || to === rider) return;
        const given = rider.rideOnsGiven ??= new Map(), last = given.get(to.id);
        if (last !== undefined && now - last < RIDE_ON_GAP_MS) return;
        given.set(to.id, now);
        to.ws.send(encode({ t: "rideOn", from: rider.id, name: rider.name }));
        rider.ws?.send(encode({ t: "rideOn", to: to.id, name: to.name }));
        return;
      }
      case "group":
        this.groupMessage(rider, msg);
        return;
      case "together":
        if (!this.privateRoom || typeof msg.on !== "boolean" || msg.on === this.together) return;
        this.together = msg.on;
        this.broadcast({ t: "together", on: msg.on });
        return;
      case "pacer": {
        const wkg = pacerWkg(msg.wkg), current = this.riders.get(`pacer-${rider.id}`)?.pacer?.wkg ?? null;
        if (wkg !== current) this.setPacer(rider, wkg);
        return;
      }
      case "ftp": {
        // A "match" pack follows its host's FTP.
        const ftp = riderFtp(msg.w);
        if (ftp === rider.ftp) return;
        rider.ftp = ftp;
        if ([...this.riders.values()].find(r => r.ws) === rider && rider.packWish === "match") this.settlePack();
        return;
      }
      case "pack":
        if (!isPackLevel(msg.level) || msg.level === rider.packWish) return;
        rider.packWish = msg.level;
        this.settlePack(rider);
        return;
      case "appearance": {
        const appearance = normalizeAppearance(msg.appearance, rider.appearance);
        if (appearanceEquals(appearance, rider.appearance)) return;
        rider.appearance = appearance;
        this.broadcast({ t: "appearance", id: rider.id, appearance });
        return;
      }
      case "bikeAppearance": {
        const style=normalizeBikeAppearance(msg.bikeAppearance,rider.bikeAppearance);
        if(bikeAppearanceEquals(style,rider.bikeAppearance))return;
        rider.bikeAppearance=style;this.broadcast({t:"bikeAppearance",id:rider.id,bikeAppearance:style});return;
      }
      case "race":
        this.raceMessage(rider, msg);
        return;
      // hello is handled in the WS open handshake — ignore here.
    }
  }

  // ---- Races ----------------------------------------------------------------

  /** In a race counting down or under way, not over its line yet. */
  private racingUnfinished(id: string): boolean {
    return this.raceLive() && this.race!.entrants.some(e => e.id === id && e.finishMs === undefined);
  }

  /** Racing, under way and not over the line: gone to the keyboard, the rider rolls (the switch grace
   *  spares the flag, not keyboard watts in a race on measured power). */
  private rollsInRace(r: Rider): boolean {
    return this.race?.phase === "racing" && this.racingUnfinished(r.id);
  }

  /** A race counting down or under way. */
  private raceLive(): boolean {
    return !!this.race && (this.race.phase === "countdown" || this.race.phase === "racing");
  }

  /** In a race counting down or under way. */
  private racing(id: string): boolean {
    return !!this.race && (this.race.phase === "countdown" || this.race.phase === "racing") && this.race.entrants.some(e => e.id === id);
  }

  private raceView(): RaceView | null {
    const race = this.race;
    if (!race) return null;
    return {
      id: race.id, phase: race.phase, distance: race.distance, ...(race.tt ? { tt: true as const } : {}), startS: race.startS, host: race.host, startAt: race.startAt,
      entrants: race.entrants.map(e => ({ id: e.id, name: e.name, ...(e.bot ? { bot: true as const } : {}), ...(e.cat ? { cat: e.cat } : {}), origin: e.origin, offset: e.offset, ...(e.kg !== undefined ? { kg: e.kg } : {}), ...(e.finishMs !== undefined ? { finishMs: e.finishMs } : {}), ...(e.verdict ? { verdict: e.verdict } : {}), ...(e.flag ? { flag: e.flag } : {}) })),
    };
  }
  private announceRace() { this.broadcast({ t: "race", race: this.raceView() }); }
  private runner(x: Rider): RaceRunner { return { id: x.id, name: x.name, ...(x.ws ? {} : { bot: true as const }), origin: 0, offset: 0, ...(x.ws && x.raceKg !== undefined && x.raceKg > x.weightKg ? { kg: x.raceKg } : {}), samples: [], override: false, estimated: false, trainerS: 0, keyboardS: 0, tick: { power: 0, powerTicks: 0, cadence: 0, cadenceTicks: 0 } }; }

  /** A race is for a person with an account (the backend's signed-in rider); the pack's bots race too. */
  private mayEnter(x: Rider): boolean { return !x.ws || !!x.userId; }

  /** Start a race (none running): the starter and the pack are in; others join in the countdown. */
  private raceMessage(rider: Rider, msg: Extract<C2S, { t: "race" }>) {
    const race = this.race;
    if (!this.mayEnter(rider)) return;
    if (msg.action === "start") {
      if (race && race.phase !== "done") return;
      const want = typeof msg.distance === "number" ? msg.distance : NaN;
      if (!Number.isFinite(want)) return;
      let distance = Math.round(Math.max(RACE_MIN_M, Math.min(RACE_MAX_M, want)));
      // A point-to-point route: no further than the road left.
      if (this.map.closed === false) distance = Math.min(distance, Math.floor(this.trackLength - rider.s) - 10);
      if (distance < RACE_MIN_M) return;
      const bots = [...this.riders.values()].filter(x => x.pack);
      this.race = { id: ++this.raceSeq, phase: "countdown", distance, tt: msg.tt === true, host: rider.id, startAt: Date.now() + RACE_COUNTDOWN_MS, startS: rider.s, startTick: 0, entrants: [this.runner(rider), ...bots.map(b => this.runner(b))], firstFinishAt: 0, lastInAt: 0, doneAt: 0 };
      this.announceRace();
      return;
    }
    if (!race) return;
    const at = race.entrants.findIndex(e => e.id === rider.id);
    if (msg.action === "join") {
      if (race.phase !== "countdown" || at >= 0) return;
      // People line up ahead of the bots.
      const firstBot = race.entrants.findIndex(e => e.bot);
      race.entrants.splice(firstBot < 0 ? race.entrants.length : firstBot, 0, this.runner(rider));
      this.announceRace();
    } else if (msg.action === "leave" && at >= 0) this.dropRunner(rider.id);
  }

  /** An entrant out (left the race or the room): a finished result stays; a race nobody is in any
   *  more is called off. */
  private dropRunner(id: string) {
    const race = this.race;
    if (!race) return;
    const at = race.entrants.findIndex(e => e.id === id);
    if (at < 0 || race.entrants[at].finishMs !== undefined) return;
    race.entrants.splice(at, 1);
    if (!race.entrants.some(e => !e.bot)) this.race = null;
    this.announceRace();
    if (!this.race && this.packDue) this.settlePack();
  }

  /** The countdown's end: everyone in on measured power lines up on one grid behind the starter's
   *  line, stopped; anyone on the keyboard is out (it is for play). */
  private raceStart(now: number) {
    const race = this.race;
    if (!race || race.phase !== "countdown" || now < race.startAt) return;
    // (A basic trainer's wheel-speed estimate isn't a measurement, and a trainer giving no reading
    // measures nothing: out too. Power set by hand, a development server's tool, stays in to be flagged.)
    race.entrants = race.entrants.filter(e => { const x = this.riders.get(e.id); return e.bot || (!!x && ((x.reportedPower != null && !x.estimated) || x.wattOverride !== null)); });
    // Nobody left to race: no race (a scheduled one is not called again: it was, and nobody could ride it).
    if (!race.entrants.some(e => !e.bot)) {
      this.race = null;
      this.announceRace();
      if (this.packDue) this.settlePack();
      return;
    }
    race.phase = "racing";
    race.startTick = this.tick;
    const len = this.trackLength || 1, closed = this.map.closed !== false;
    race.entrants.forEach((e, i) => {
      const x = this.riders.get(e.id)!;
      // A time trial starts side by side (no wheel to make the grid's metres back up on).
      if (race.tt) i = 0;
      x.s = closed ? routeStation(race.startS - i * RACE_GRID_M, len, true) : Math.max(0, race.startS - i * RACE_GRID_M);
      x.v = 0;
      // Moved by the server: the segments they were on are ridden out untimed (as the Go room).
      x.segments?.forEach(seg => { seg.partial = true; });
      e.origin = (closed ? x.lap * len : 0) + x.s;
      e.offset = closed ? 0 - i * RACE_GRID_M : x.s - race.startS;
    });
    this.announceRace();
  }

  /** Each tick of a race: a second of each person's power, finishes (judged by the honest-numbers
   *  check), and the end; a done race's results are cleared after a while. */
  private raceProgress(now: number) {
    const race = this.race;
    if (!race) return;
    if (race.phase === "done") {
      if (now - race.doneAt >= RACE_KEEP_MS) { this.race = null; this.announceRace(); }
      return;
    }
    if (race.phase !== "racing") return;
    const len = this.trackLength || 1, closed = this.map.closed !== false, second = (this.tick - race.startTick) % TICK_RATE === 0;
    let changed = false;
    for (const e of race.entrants) {
      const x = this.riders.get(e.id);
      if (!x || e.finishMs !== undefined) continue;
      if (!e.bot) this.sampleTick(e, x, now, race.startTick, second);
      const past = (closed ? x.lap * len : 0) + x.s - e.origin + e.offset - race.distance;
      if (past >= 0) {
        // The line was crossed within this tick: timed where, from the metres past it at this speed
        // (a bunch sprint isn't decided by the tick's 50 ms, nor by who entered first).
        e.finishMs = now - race.startAt - Math.round(Math.min(TICK_DT, past / Math.max(x.v, .1)) * 1000);
        if (!e.bot) { this.judge(e, x); if (!race.firstFinishAt) race.firstFinishAt = now; race.lastInAt = now; }
        changed = true;
      }
    }
    // Done when everyone is in (the bots too), or the others' time after the first person home is up:
    // 3 minutes, or half the winner's time in a longer race (a slower rider in a 20 km time trial
    // isn't cut off a few minutes behind). Every person in, the bots still out have 3 minutes after
    // the last (a winner waited 48 minutes for a bot, unable to race again).
    const grace = Math.max(RACE_GRACE_MS, Math.floor((race.firstFinishAt - race.startAt) / 2)), people = race.entrants.every(e => e.bot || e.finishMs !== undefined);
    if (race.entrants.every(e => e.finishMs !== undefined) || (race.firstFinishAt && now - race.firstFinishAt >= grace) || (people && race.lastInAt && now - race.lastInAt >= RACE_GRACE_MS) || now - race.startAt >= RACE_MAX_MS) {
      race.phase = "done";
      race.doneAt = now;
      changed = true;
    }
    if (changed) this.announceRace();
    if (race.phase === "done" && this.packDue) this.settlePack();
  }

  /** A tick of a person's effort (a race, a segment) since `startTick`: its power (as reported) and
   *  cadence into this second, its kind of power into the seconds ridden on it; each second the
   *  sample is the second's mean. */
  private sampleTick(e: RaceRunner, x: Rider, now: number, startTick: number, second: boolean) {
    if (x.wattOverride !== null) e.override = true;
    if (x.estimated) e.estimated = true;
    // On a trainer, a second is the trainer's; its power only from a reading (none while the signal is
    // gone: no sample, not a measured 0 W).
    const stale = now - x.inputAt > 2000, acc = e.tick;
    if (x.trainerPower !== null) {
      if (x.reportedPower != null) { acc.power += stale ? 0 : x.reportedPower; acc.powerTicks++; }
      e.trainerS += 1 / TICK_RATE;
    } else if (!stale && x.wattOverride === null) e.keyboardS += 1 / TICK_RATE;
    if (x.cadence !== undefined) { acc.cadence += x.cadence; acc.cadenceTicks++; }
    if (second) {
      e.samples.push({ t: (this.tick - startTick) / TICK_RATE * 1000, ...(acc.powerTicks ? { p: acc.power / acc.powerTicks } : {}), ...(acc.cadenceTicks ? { c: acc.cadence / acc.cadenceTicks } : {}) });
      e.tick = { power: 0, powerTicks: 0, cadence: 0, cadenceTicks: 0 };
    }
  }

  /** A rider joining on a segment (a sprint starting on the line, a friend's wheel in one) rides it
   *  out untimed, as one entered part-way does: loading and a standing start aren't riding it. */
  private placeOnSegments(x: Rider) {
    for (const seg of this.map.meta.segments ?? []) {
      if (onSegment(seg, x.s)) (x.segments ??= new Map()).set(seg.id, { id: seg.id, endS: seg.endS, startTick: this.tick, lead: 0, partial: true, runner: { id: x.id, name: x.name, origin: 0, offset: 0, samples: [], override: false, estimated: false, trainerS: 0, keyboardS: 0, tick: { power: 0, powerTicks: 0, cadence: 0, cadenceTicks: 0 }, segment: true } });
    }
  }

  /** Each tick, each person's timed segment (the map's): entered over its start, ridden off over its
   *  end, it is timed on the room's clock, judged by the honest-numbers check as a race is (its
   *  category what supplied the watts as it began), and the official time sent to them. */
  private segmentProgress(now: number) {
    const segments = this.map.meta.segments;
    if (!segments?.length) return;
    const len = this.trackLength || 1, closed = this.map.closed !== false;
    for (const x of this.riders.values()) {
      if (!x.ws) continue;
      // Each segment on its own, in the route's order: off one (over its end: timed), onto another.
      // A climb's top and the descent after it may overlap.
      for (const seg of segments) {
        const on = onSegment(seg, x.s), held = x.segments?.get(seg.id);
        if (held && !on) {
          x.segments!.delete(seg.id);
          const pastEnd = routeDelta(x.s, held.endS, len, closed);
          if (!held.partial && pastEnd >= 0 && pastEnd <= SEGMENT_EDGE_M) {
            const e = held.runner;
            this.judge(e, x);
            // Timed between its lines, each crossed within its tick (as a race's finish is).
            const ms = Math.round(((this.tick - held.startTick) / TICK_RATE + held.lead - Math.min(TICK_DT, pastEnd / Math.max(x.v, .1))) * 1000);
            x.ws.send(encode({ t: "segment", id: held.id, ms, ...(e.cat ? { cat: e.cat } : {}), verdict: e.verdict!, ...(e.flag ? { flag: e.flag } : {}), ...(held.towed ? { towed: true } : {}), ...(held.lighter ? { lighter: true } : {}) }));
          }
        }
        if (on && !held) {
          // A segment's effort has no switch grace (a racer on the keyboard rolls through it, a
          // segment's rider pedals on: any keyboard second is keyboard watts in the time).
          const runner: RaceRunner = { id: x.id, name: x.name, origin: 0, offset: 0, samples: [], override: false, estimated: false, trainerS: 0, keyboardS: 0, tick: { power: 0, powerTicks: 0, cadence: 0, cadenceTicks: 0 }, segment: true, ...(x.trainerPower === null ? { cat: "kb" as const } : {}) };
          const into = routeDelta(x.s, seg.startS, len, closed), partial = Math.abs(into) > SEGMENT_EDGE_M || this.tick < (x.rollInTick ?? 0);
          (x.segments ??= new Map()).set(seg.id, { id: seg.id, endS: seg.endS, startTick: this.tick, lead: partial ? 0 : Math.min(TICK_DT, Math.max(0, into) / Math.max(x.v, .1)), partial, runner });
        }
      }
      for (const seg of x.segments?.values() ?? []) {
        if (this.tick - seg.startTick > SEGMENT_MAX_S * TICK_RATE) { seg.partial = true; seg.runner.samples = []; continue; }
        if ((x.tow ?? 0) !== 0) seg.towed = true;
        if (x.raceKg !== undefined && x.raceKg > this.bodyWeight(x) + SEGMENT_KG_SLACK) seg.lighter = true;
        this.sampleTick(seg.runner, x, now, seg.startTick, (this.tick - seg.startTick) % TICK_RATE === 0);
      }
    }
  }

  private judge(e: RaceRunner, x: Rider) {
    if (e.override) { e.verdict = "flagged"; e.flag = "Power was set by hand, not measured."; return; }
    // An estimate isn't a measurement: there is nothing to check it against.
    if (e.estimated) { e.verdict = "estimated"; return; }
    const switched = e.cat === "kb" ? e.trainerS : e.keyboardS;
    if (switched > (e.segment ? 0 : RACE_SWITCH_GRACE_S)) { const s = Math.max(1, Math.round(switched)); e.verdict = "flagged"; e.flag = e.cat === "kb" ? `Rode ${s} s on a trainer in the keyboard category.` : `Rode ${s} s on the keyboard in the trainer category.`; return; }
    if (e.cat === "kb") { e.verdict = "unmeasured"; return; }
    const h = checkEffort(e.samples, e.kg ?? x.weightKg, false, RACE_MIN_MEASURED_S);
    e.verdict = !h.measured ? "unmeasured" : h.verified ? "verified" : "flagged";
    if (h.measured && !h.verified) e.flag = h.flags[0].detail;
  }

  // ---- Sim ------------------------------------------------------------------

  /** One tick: simulate, then send the snapshot (the tests step a room tick by tick with it; the
   *  room's own clock runs `advance`). */
  private step() {
    this.simulate();
    this.sendSnapshot();
  }

  private simulate() {
    this.tick++;
    const now = Date.now();
    // A held racer not back in time leaves.
    for (const r of [...this.riders.values()]) if (r.heldUntil && now >= r.heldUntil) this.remove(r.id, undefined, true);
    this.raceStart(now);
    this.groupEnd(now);
    // Compute drafting BEFORE integrate so each rider's aero this tick
    // already accounts for the leader they're sitting on.
    this.computeDrafts();
    this.computeSitIns();
    this.computeTows();
    this.drivePack();
    for (const r of this.riders.values()) this.integrate(r);
    this.raceProgress(now);
    this.segmentProgress(now);
    // A pack rider that reaches the end of a point-to-point route leaves the ride.
    if (this.map.closed === false) for (const r of [...this.riders.values()]) if ((r.pack || r.pacer) && r.s >= this.trackLength) { this.riders.delete(r.id); this.broadcast({ t: "leave", id: r.id }); this.dropRunner(r.id); }
  }

  /** The tick everyone was last sent everyone (null: not yet). */
  private fullSnapTick: number | null = null;

  /** Each person's snapshot (SNAP_NEAR_M): everyone on a full tick, else the riders near them. Each
   *  rider's entry is written once a tick, whoever it goes to. */
  private sendSnapshot() {
    const all = [...this.riders.values()], people = all.filter(r => r.ws);
    if (!people.length) return;
    const now = Date.now(), len = this.trackLength, closed = this.map.closed !== false;
    const snaps = all.map(r => ({
      id: r.id,
      s: Math.round(r.s * 100) / 100,
      v: Math.round(r.v * 100) / 100,
      lap: r.lap,
      power: Math.round(r.power),
      // Whole rpm, as a binary snapshot carries it.
      ...(r.trainerPower!==null&&r.cadence!==undefined?{cadence:now-r.inputAt>2000?0:Math.round(r.cadence)}:{}),
      draft: Math.round(r.draft),
      ...((tow: number) => tow ? { tow } : {})(Math.round((r.tow ?? 0) * 10) / 10),
      ...(r.celebrationUntil > now ? { celebrating: true } : {}),
    } satisfies RiderSnap));
    // JSON for v1 clients, binary for v2 (each written only when someone takes it).
    const entries = people.some(r => !r.binary) ? snaps.map(x => JSON.stringify(x)) : [];
    const bins = people.some(r => r.binary) ? snaps.map((x, i) => snapEntry({ ...x, slot: all[i].slot })) : [];
    const head = `{"t":"snap","tick":${this.tick},"ts":${now},"riders":[`;
    let whole: string | undefined, wholeBin: Uint8Array | undefined;
    const send = (r: Rider, pick?: number[]) => {
      if (r.binary) r.ws!.send(pick ? snapFrame(this.tick, now, pick.map(i => bins[i])) : (wholeBin ??= snapFrame(this.tick, now, bins)));
      else r.ws!.send(pick ? head + pick.map(i => entries[i]).join(",") + "]}" : (whole ??= head + entries.join(",") + "]}"));
    };
    if (this.fullSnapTick === null || this.tick - this.fullSnapTick >= SNAP_FULL_EVERY) {
      this.fullSnapTick = this.tick;
      for (const r of people) { r.wholeRoomDue = false; send(r); }
      return;
    }
    for (const x of people) {
      // A newcomer sees everyone at once (else far riders would wait at the start for the next whole one).
      if (x.wholeRoomDue) { x.wholeRoomDue = false; send(x); continue; }
      // Within reach along the road (the receiver at distance -1: always in), nearest first when
      // there are too many, then in the room's order.
      let near = all.map((r, i) => ({ i, d: r === x ? -1 : Math.abs(routeDelta(r.s, x.s, len, closed)) })).filter(e => e.d <= SNAP_NEAR_M);
      if (near.length > SNAP_NEAR_MAX + 1) near = near.sort((a, b) => a.d - b.d || a.i - b.i).slice(0, SNAP_NEAR_MAX + 1).sort((a, b) => a.i - b.i);
      send(x, near.map(e => e.i));
    }
  }

  /** Pack riders choose their power from the road and the riders around them. */
  private drivePack() {
    const time = (Date.now() - this.startedAt) / 1000, len = this.trackLength, closed = this.map.closed !== false, list = [...this.riders.values()];
    // Bots in a race race: they don't ease off for the people behind.
    const racing = new Map(this.race?.phase === "racing" ? this.race.entrants.filter(e => e.bot && e.finishMs === undefined).map(e => [e.id, e]) : []);
    const raceTo = this.race?.distance ?? 0, tt = !!this.race?.tt;
    const toLineOf = (r: Rider, e: RaceRunner) => raceTo - ((closed ? r.lap * len : 0) + r.s - e.origin + e.offset);
    // The first racing bot's metres to the line: one far behind it chases (CHASE_M).
    let lead = Infinity;
    for (const r of list) { const e = racing.get(r.id); if (r.pack && e) lead = Math.min(lead, toLineOf(r, e)); }
    const gap = (from: number, to: number) => { let d = to - from; if (closed) { d = ((d % len) + len) % len; } return d; };
    // A person with this bot's group: each rider from them up to it within a draft's reach of the
    // next. Their own draft read so, a bot on their wheel (its leader's bonus) made the bunch stop
    // waiting: on long routes it drifted kilometres apart and never regrouped.
    const withBunch = (h: Rider, b: Rider) => {
      const span = gap(h.s, b.s), xs = list.map(o => gap(h.s, o.s)).filter(x => x > 0 && x <= span).sort((x, y) => x - y);
      let at = 0;
      for (const x of xs) { if (x - at > DRAFT_BIKE_LEN_M + DRAFT_END_M) return false; at = x; }
      return true;
    };
    // The bunch's pace: the pack's average W/kg at its strength.
    let paceWkg = 0, bots = 0;
    for (const r of list) if (r.pack) { paceWkg += r.pack.rider.ftp / r.weightKg; bots++; }
    paceWkg = bots ? paceWkg / bots : 0;
    for (const r of list) {
      // A pace partner holds its W/kg exactly: the rider's weight, whatever the road or the group.
      if (r.pacer) { r.wattOverride = r.pacer.wkg * r.weightKg; r.inputAt = Date.now(); continue; }
      if (!r.pack) continue;
      // The wheel: the nearest rider ahead within 40 m that is riding (one stopped is ridden round).
      let wheel: Rider | undefined, wheelAhead: number | undefined, humanBehind: number | undefined, humanDrafts = false, humanV = 0, ridingNear = false;
      for (const o of list) {
        if (o === r) continue;
        const ahead = gap(r.s, o.s), behind = gap(o.s, r.s);
        if (ahead > .5 && ahead <= 40 && o.v >= WHEEL_MIN_MPS && (wheelAhead === undefined || ahead < wheelAhead)) { wheel = o; wheelAhead = ahead; }
        if (o.ws && !racing.has(r.id) && behind > .5 && behind <= WAIT_M && (humanBehind === undefined || behind < humanBehind)) { humanBehind = behind; humanDrafts = withBunch(o, r); humanV = o.v; }
        if (o.ws && o.v >= STOPPED_MPS && (ahead <= WAIT_M || behind <= WAIT_M)) ridingNear = true;
      }
      const humanStopped = humanBehind !== undefined && humanV < STOPPED_MPS && !ridingNear;
      const grade = this.gradeAt(r.s), headwind = this.headwindAt(r.s), mass = systemMass(r.weightKg);
      const cdA = riderCdA(r.weightKg), crr = this.crrAt(r.s), hold = (speed: number) => holdPower(r.v, speed, grade, mass, cdA, headwind, r.draft, crr);
      // A racing bot knows how far its line is (its kick), and whether the race is a time trial.
      const entrant = racing.get(r.id), toLine = entrant ? toLineOf(r, entrant) : undefined;
      r.wattOverride = packPower(r.pack.rider, r.pack.state, { grade, speed: r.v, time, wheelAhead, wheelSpeed: wheel?.v, humanBehind, humanDrafts, humanStopped, paceWkg, hold, racing: !!entrant, ...(entrant ? { toLine, tt, chase: !tt && toLine! > lead + CHASE_M } : {}) }, TICK_DT);
      // Waiting for a person who hasn't set off: the bunch pulls up, and rolls when they do.
      r.brake = humanStopped && humanBehind! > 4 && !humanDrafts && r.v > .5 ? WAIT_BRAKE : 0;
      r.inputAt = Date.now();
    }
  }

  // Sitting in: a keyboard rider closing on a wheel eases the pedal to hold it SIT_GAP_M behind,
  // as a rider on a trainer does by feel, instead of riding into it and out of the draft. Never
  // harder than the rider pedals; Shift (an attack) rides past.
  private computeSitIns() {
    const len = this.trackLength, closed = this.map.closed !== false, list = [...this.riders.values()];
    for (const r of list) {
      r.sit = r.pedal;
      if (!r.ws || r.attack || r.pedal <= 0 || r.trainerPower != null || r.wattOverride != null) continue;
      let wheel: Rider | undefined, wheelGap = Infinity;
      for (const o of list) {
        if (o === r) continue;
        let d = o.s - r.s;
        if (closed) d = ((d % len) + len) % len;
        if (d > .5 && d <= DRAFT_BIKE_LEN_M + DRAFT_END_M && d < wheelGap) { wheel = o; wheelGap = d; }
      }
      if (!wheel) continue;
      const want = sitInSpeed(wheelGap, wheel.v);
      if (r.v <= want) continue;
      const power = holdPower(r.v, want, this.gradeAt(r.s), systemMass(KEYBOARD_RIDER_KG), riderCdA(KEYBOARD_RIDER_KG), this.headwindAt(r.s), r.draft, this.crrAt(r.s));
      r.sit = Math.min(r.pedal, power / KEYBOARD_THRESHOLD_W);
    }
  }

  // Each rider's wheel ahead (the nearest rider a bike length to a bike length + 6 m ahead; ties to
  // the lower id), then the saving: the wheel's gap, how many wheels are in line ahead (up to three),
  // and whether someone sits on this rider's wheel. Stored as the watts saved this tick.
  private computeDrafts() {
    const len = this.trackLength, closed = this.map.closed !== false, list = [...this.riders.values()];
    const ahead = new Map<Rider, { rider: Rider; gap: number }>(), onWheel = new Map<Rider, number>();
    // While a race runs, its riders still racing (people and the pack) draft only off each other, and
    // the rest of the room off each other: no one outside it pulls a racer along or sits on a racer's
    // wheel to lend the lead's saving. A time trial's racers draft off no one, as a pace partner.
    const racing = new Set(this.race?.phase === "racing" ? this.race.entrants.filter(e => e.finishMs === undefined).map(e => e.id) : []);
    const alone = (r: Rider) => !!r.pacer || (!!this.race?.tt && racing.has(r.id));
    for (const r of list) {
      // A pace partner takes no draft and gives none: its speed is its W/kg's alone, so a group can't
      // drag it faster, and staying with it is riding that W/kg (in a race, on a segment, anywhere).
      if (alone(r)) continue;
      let best: Rider | null = null, bestGap = Infinity;
      for (const o of list) {
        if (o === r || alone(o) || racing.has(o.id) !== racing.has(r.id)) continue;
        let gap = o.s - r.s;
        if (gap < 0) { if (!closed) continue; gap += len; }
        if (gap < BIKE_LEN_M || gap > BIKE_LEN_M + DRAFT_END_M) continue;
        if (gap < bestGap || (gap === bestGap && best !== null && o.id < best.id)) { best = o; bestGap = gap; }
      }
      if (!best) continue;
      ahead.set(r, { rider: best, gap: bestGap });
      onWheel.set(best, Math.min(onWheel.get(best) ?? Infinity, bestGap - BIKE_LEN_M));
    }
    for (const r of list) {
      if (alone(r)) { r.draft = 0; continue; }
      let cut = 0;
      const a = ahead.get(r);
      if (a) {
        const one = draftOneWheel(a.gap - BIKE_LEN_M);
        const a2 = ahead.get(a.rider), wheels = 1 + (a2 ? 1 : 0) + (a2 && ahead.get(a2.rider) ? 1 : 0);
        cut = Math.min(DRAFT_CAP, one * DRAFT_LINE[wheels - 1]);
      }
      if ((onWheel.get(r) ?? Infinity) <= DRAFT_LEAD_M) cut += DRAFT_LEAD;
      if (cut === 0) { r.draft = 0; continue; }
      const v = Math.max(r.v, 0.5);
      const fAeroFull = Math.max(0,aerodynamicForce(v,this.headwindAt(r.s),riderCdA(this.rideWeight(r))));
      r.draft = cut * fAeroFull * v;
    }
  }

  /** A group workout ridden past its end (and the grace) is over: the room says so, and anyone may
   *  start the next. */
  private groupEnd(now: number) {
    const g = this.group;
    if (!g || g.pausedAt !== null || now - g.startAt < (this.groupLengthS + GROUP_END_GRACE_S) * 1000) return;
    this.group = null;
    this.broadcast({ t: "group", group: null });
  }

  // A private room's group workout (GroupWorkout): anyone starts one and hosts it, which keeps the
  // group together too; only its host pauses, resumes, seeks or stops it.
  private groupMessage(rider: Rider, msg: Extract<C2S, { t: "group" }>) {
    if (!this.privateRoom) return;
    const now = Date.now();
    if (msg.action === "start") {
      // One at a time: while a group workout runs only its host starts another (no taking it over).
      if (this.group && this.group.host !== rider.id) return;
      const w = msg.workout as unknown as { steps?: unknown };
      if (!w || typeof w !== "object" || Array.isArray(w) || !Array.isArray(w.steps) || !w.steps.length || !groupWorkoutFits(w)) return;
      // Its length: the steps a rider's app rides (1 s to 4 h each); none, no workout.
      let length = 0;
      for (const st of w.steps as { duration?: unknown }[]) { const d = st && typeof st === "object" && !Array.isArray(st) ? st.duration : undefined; if (typeof d === "number" && d >= 1 && d <= 14400) length += d; }
      if (!length) return;
      this.groupLengthS = length;
      this.group = { id: ++this.groupSeq, workout: msg.workout, host: rider.id, startAt: now, pausedAt: null };
      if (!this.together) { this.together = true; this.broadcast({ t: "together", on: true }); }
    } else {
      const g = this.group;
      if (!g || g.host !== rider.id) return;
      if (msg.action === "stop") this.group = null;
      else if (msg.action === "pause") { if (g.pausedAt !== null) return; g.pausedAt = now; }
      else if (msg.action === "resume") { if (g.pausedAt === null) return; g.startAt += now - g.pausedAt; g.pausedAt = null; }
      else if (msg.action === "seek") { if (typeof msg.elapsed !== "number" || !Number.isFinite(msg.elapsed)) return; g.startAt = (g.pausedAt ?? now) - Math.round(Math.max(0, Math.min(86400, msg.elapsed)) * 1000); }
      else return;
    }
    this.broadcast({ t: "group", group: this.group });
  }

  // Keep together (a private room's choice, not while racing): a person more than TOGETHER_FREE_M
  // from the group's middle is towed toward it, a spring on the distance past that and a damper on
  // their speed apart from the group's, capped at TOGETHER_MAX_N. Inside it everyone rides free and
  // drafts as ever. On a loop, distances go the short way round.
  /** Keep together (a private room's choice, not while racing): a person more than TOGETHER_FREE_M
   *  from the group's middle is towed toward it. The group is the people riding: one held (paused,
   *  loading, their ride ended: brakes full on), gone quiet (no input) or finished on a
   *  point-to-point route is neither pulled along nor holds the others back. */
  private computeTows() {
    const now = Date.now(), len = this.trackLength, closed = this.map.closed !== false;
    const group = new Set([...this.riders.values()].filter(r => r.ws && r.brake < 1 && now - r.inputAt <= 2000 && (closed || r.s < len)));
    const people = [...group];
    if (!this.together || people.length < 2 || this.race?.phase === "racing") { for (const r of this.riders.values()) r.tow = 0; return; }
    const ref = people[0];
    const off = (r: Rider) => { let d = r.s - ref.s; if (closed) { d = ((d % len) + len) % len; if (d > len / 2) d -= len; } return d; };
    let mean = 0, speed = 0;
    for (const r of people) { mean += off(r); speed += r.v; }
    mean /= people.length; speed /= people.length;
    for (const r of this.riders.values()) {
      if (!group.has(r)) { r.tow = 0; continue; }
      const gap = off(r) - mean, past = gap > TOGETHER_FREE_M ? gap - TOGETHER_FREE_M : gap < -TOGETHER_FREE_M ? gap + TOGETHER_FREE_M : 0;
      r.tow = past === 0 ? 0 : Math.max(-TOGETHER_MAX_N, Math.min(TOGETHER_MAX_N, -TOGETHER_SPRING * past - TOGETHER_DAMP * (r.v - speed)));
    }
  }

  /** The weight a rider moves as: the keyboard rider's on the keyboard (bikes.ts), else their own. */
  private rideWeight(r: Rider) { return Date.now() - r.inputAt <= 2000 && r.trainerPower == null && r.wattOverride == null && !this.rollsInRace(r) ? KEYBOARD_RIDER_KG : this.bodyWeight(r); }

  /** A person's own weight, or their race weight (RaceEntrant.kg) while in a race they haven't finished. */
  private bodyWeight(r: Rider) {
    const e = this.race && this.race.phase !== "done" ? this.race.entrants.find(e => e.id === r.id) : undefined;
    return e?.kg !== undefined && e.finishMs === undefined ? e.kg : r.weightKg;
  }

  private integrate(r: Rider) {
    if(this.map.closed===false && r.s>=this.trackLength){r.v=0;r.power=0;r.lap=1;return;}
    // Single source of truth for power: a trainer's, else wattOverride (bots, pacers, the debug
    // panel), else the keyboard. The server is authoritative for what the rider is putting down.
    // Keyboard riders: pedal × the keyboard rider's threshold at its weight, with Shift attacks
    // drawing on the reserve.
    const keyboard = keyboardAttack(r.sit ?? r.pedal, r.attack, KEYBOARD_THRESHOLD_W, r.reserve, TICK_DT);
    const stale = Date.now()-r.inputAt>2000, onKeys = !stale && r.trainerPower==null && r.wattOverride==null;
    const rolling = onKeys && this.rollsInRace(r), usesKeyboard = onKeys && !rolling;
    r.reserve = usesKeyboard ? keyboard.reserve : keyboardAttack(0, false, 1, r.reserve, TICK_DT).reserve;
    const power = stale || rolling ? 0 : r.trainerPower!=null ? r.trainerPower :
      r.wattOverride != null
        ? r.wattOverride
        : keyboard.power;
    r.power = power;

    // Forces along travel direction. v in m/s.
    const v = Math.max(r.v, 0.5); // avoid div-by-zero at standstill
    const grade = this.gradeAt(r.s);
    const weight=usesKeyboard?KEYBOARD_RIDER_KG:this.bodyWeight(r),mass=systemMass(weight);
    const resistance=roadLoadForce(r.v,grade,mass,riderCdA(weight),this.headwindAt(r.s),r.draft,this.crrAt(r.s));
    const fBrake = r.brake * 350;                         // brake force (N)
    const fDrive = power*DRIVETRAIN_EFFICIENCY/v;
    const fNet = fDrive-resistance-fBrake+(r.tow ?? 0);

    const dv = (fNet / mass) * TICK_DT;
    let nv = r.v + dv;
    if (nv < MIN_SPEED) nv = MIN_SPEED;
    if (nv > MAX_SPEED) nv = MAX_SPEED;
    r.v = nv;

    r.s += r.v * TICK_DT;
    if(this.map.closed===false){if(r.s>=this.trackLength){r.s=this.trackLength;r.v=0;r.lap=1;}return;}
    while (r.s >= this.trackLength) {
      r.s -= this.trackLength;
      r.lap++;
    }
  }

  private gradeAt(s: number): number {
    const N = this.gradeSamples.length;
    const u = routeStation(s,this.trackLength,this.map.closed!==false)/this.trackLength;
    const idx = Math.min(N - 1, Math.floor(u * (this.map.closed===false?N-1:N)));
    return this.gradeSamples[idx];
  }
  private headwindAt(s:number):number{
    const n=this.headwindSamples.length,u=routeStation(s,this.trackLength,this.map.closed!==false)/this.trackLength;
    return this.headwindSamples[Math.min(n-1,Math.floor(u*(this.map.closed===false?n-1:n)))];
  }
  private crrAt(s:number):number{
    const samples=this.rollingSamples;if(!samples)return ROLLING_RESISTANCE;
    const n=samples.length,u=routeStation(s,this.trackLength,this.map.closed!==false)/this.trackLength;
    return samples[Math.min(n-1,Math.floor(u*(this.map.closed===false?n-1:n)))];
  }

  // ---- Broadcast helpers ----------------------------------------------------

  broadcast(msg: object) {
    const payload = encode(msg as never);
    for (const r of this.riders.values()) r.ws?.send(payload);
  }

  broadcastExcept(skipId: string, msg: object) {
    const payload = encode(msg as never);
    for (const r of this.riders.values()) {
      if (r.id !== skipId) r.ws?.send(payload);
    }
  }

  /** Connected humans (pack riders excluded). */
  /** The people connected (a racer whose place is held isn't, and doesn't keep the room). */
  humans(): number { let n = 0; for (const r of this.riders.values()) if (r.ws && !r.heldUntil) n++; return n; }

  /** The lowest slot no rider in the room has. */
  private freeSlot(): number {
    const used = new Set([...this.riders.values()].map(r => r.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    return slot;
  }

  rosterFor(id: string) {
    const others = [];
    for (const r of this.riders.values()) {
      if (r.id === id) continue;
      others.push(riderInfo(r));
    }
    return others;
  }
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}
