// Pack riders: AI cyclists that share the road in every room, so a free ride is never
// an empty road. They ride as a bunch on the same physics as humans: the rider at the front sets
// the pace (the pack's W/kg at its own weight: steady on the flat, harder on climbs, coasting fast
// descents); everyone else rides the wheel ahead, at its speed half a metre or so behind it, which
// the draft makes cheap. The front eases for a human dropped just behind, so there is a group to
// join; now and then someone surges off the front. A rider holds what it can: up to 150% of its
// threshold on an anaerobic reserve, its threshold once that is spent, so on a climb the weaker
// ones lose the wheel.
import { PACK_FTP, PACK_STRENGTH, type PackLevel } from "@shared/protocol";
import { DEFAULT_RIDER_KG, KEYBOARD_THRESHOLD_W } from "@shared/bikes";
import { RESERVE_J } from "@shared/attack";
import { DRAFT_BIKE_LEN_M } from "@shared/ridePhysics";

export interface PackRider {
  name: string;
  /** Sustainable power (W). */
  ftp: number;
  /** Body weight (kg); the bike's is added. */
  weightKg: number;
  /** Seconds between surges on average. */
  surgeEvery: number;
}

/** The pack every room gets: a spread of abilities around a keyboard rider's 220 W. */
export const PACK: readonly PackRider[] = [
  { name: "Mara", ftp: 215, weightKg: 64, surgeEvery: 420 },
  { name: "Tobi", ftp: 245, weightKg: 72, surgeEvery: 300 },
  { name: "Lena", ftp: 200, weightKg: 58, surgeEvery: 600 },
  { name: "Jovan", ftp: 190, weightKg: 84, surgeEvery: 900 },
  { name: "Sofi", ftp: 265, weightKg: 68, surgeEvery: 360 },
];

/** The pack's average W/kg; a "match" pack scales each rider from it to the host's W/kg. */
export const PACK_WKG = PACK.reduce((sum, r) => sum + r.ftp / r.weightKg, 0) / PACK.length;

/** A pack rider at a strength (`PACK_STRENGTH`), or at the host's W/kg (`match`: each rider keeps
 *  its place in the spread, so the group rides around the host). */
export function packRider(index: number, level: Exclude<PackLevel, "off">, hostWkg = PACK_FTP / DEFAULT_RIDER_KG): PackRider {
  const rider = PACK[index];
  return { ...rider, ftp: Math.round(level === "match" ? rider.ftp * hostWkg / PACK_WKG : rider.ftp * PACK_STRENGTH[level]) };
}

/** `gap`: the wheel gap (m) this rider sits at; `reserve`: its anaerobic reserve (J), -1 until it rides. */
export interface PackState { power: number; surgeUntil: number; nextSurge: number; phase: number; gap: number; reserve: number }
export interface PackSituation {
  grade: number;
  /** m/s */
  speed: number;
  /** Seconds since the room started. */
  time: number;
  /** Gap (m, along the road) to the nearest rider ahead within 40 m that is riding, and its speed. */
  wheelAhead?: number;
  wheelSpeed?: number;
  /** Gap (m) to the nearest human behind, if within WAIT_M, and whether that human is on a wheel. */
  humanBehind?: number;
  humanDrafts?: boolean;
  /** That human isn't riding yet (or has stopped: under STOPPED_MPS), and no other person rides
   *  within WAIT_M: the pack waits for them, rolling to a halt, rather than riding off. */
  humanStopped?: boolean;
  /** The bunch's W/kg at the front: the pack's average at its strength. */
  paceWkg: number;
  /** The power (W) that brings this rider to a speed (m/s) in HOLD_S, here and now (holdPower). */
  hold: (speed: number) => number;
  /** In a race: a wheel that goes is chased on the reserve, not let go. */
  racing?: boolean;
  /** In a race: metres to its line, where each bot kicks (its own distance out, KICK_M), and
   *  whether it is a time trial (no wheel to follow: each rides its own pace, TT_SHARE). */
  toLine?: number;
  tt?: boolean;
  /** In a race: off the back of the bots' lead (over CHASE_M behind the first of them): it rides
   *  at least its own race pace, chasing. */
  chase?: boolean;
}

/** A racing bot's kick for the line: from 200-360 m out (by rider), at about 2-2.8 times its
 *  threshold on its reserve. Without one a bunch finish was always the human's: the bots rode
 *  the last metres at their flat pace, nose to tail. */
export const KICK_M = 200, KICK_X = 2.4;
/** A time trial's own pace (a share of threshold, more up a climb, less down): the bots sat on the
 *  human's wheel, a wheel that gives no draft, and finished a second behind whatever they rode. */
export const TT_SHARE = .97;
/** A racing bot this far behind the first bot (m) has lost the bots' group: it chases at its own
 *  race pace. It rode the bunch's easy pace alone, or held a fading wheel up a rise, and finished
 *  slower than it time-trials (Sofi, the strongest, 64 s down on Dune Rollers behind Jovan). The
 *  bots' answer to a person's attack is the wheel's as before (`racing`). */
export const CHASE_M = 60;

/** The front waits for a human dropped up to this far behind (m). */
export const WAIT_M = 300;
/** A person under this speed (m/s) isn't riding: one the pack waits for, pulling up on WAIT_BRAKE
 *  (about 1 m/s²: coasting alone a bunch rolls on 200 m). A walking pace: at 2 m/s a 150 W rider
 *  climbing 8.6 % was "stopped", and every bot braked and stood on and off all the way up. */
export const STOPPED_MPS = .7, WAIT_BRAKE = .25;

/** `now`: the room's clock (s) when the rider joins, so the first surge comes 1-5 minutes into
 *  this pack's ride, not the moment a pack joins a room that has been open for a while. */
export function packState(seed: number, now = 0): PackState {
  return { power: 0, surgeUntil: 0, nextSurge: now + 60 + (seed * 97) % 240, phase: seed * 1.7, gap: .45 + .125 * (seed % 3), reserve: -1 };
}

/** A rider's anaerobic reserve (J): the keyboard rider's, scaled to its threshold. */
const reserveOf = (ftp: number) => RESERVE_J * ftp / KEYBOARD_THRESHOLD_W;

/** Power for one step: on a wheel, what holds it; at the front, the bunch's pace; then surges, the
 *  rider's limit, smoothing, and the reserve drawn or refilled. */
export function packPower(rider: PackRider, state: PackState, s: PackSituation, dt: number): number {
  const g = s.grade;
  // Feel at the front: flat ~78% of the pace, rising to ~115% on steep climbs, easing on descents.
  let intensity = g > .02 ? .78 + Math.min(.37, (g - .02) * 5.3) : g < -.02 ? Math.max(.25, .7 + (g + .02) * 8) : .78;
  if (g < -.03 && s.speed > 12.5) intensity = 0;          // tuck and coast
  if (s.speed > 16) intensity = 0;
  const full = reserveOf(rider.ftp);
  if (state.reserve < 0) state.reserve = full;
  // Surges: 15–25 s at ~140% of threshold, more likely on climbs.
  if (s.time >= state.nextSurge) {
    const length = 15 + (Math.sin(state.phase * 13.1 + s.time) * .5 + .5) * 10;
    state.surgeUntil = s.time + length;
    state.nextSurge = s.time + rider.surgeEvery * (.6 + (Math.sin(state.phase * 7.3 + s.time * .01) * .5 + .5) * .8) * (g > .03 ? .6 : 1);
  }
  // A human dropped behind (not on a wheel): the bunch eases so they can rejoin, the more the
  // further back (86% just off it, 70% from 60 m), and nobody surges or chases until they are in.
  const waiting = s.humanBehind !== undefined && s.humanBehind > 4 && !s.humanDrafts;
  const ease = waiting ? 1 - Math.min(.3, .14 + Math.max(0, s.humanBehind! - 10) * .0032) : 1;
  // At the front: the bunch's pace, the pack's W/kg at this rider's weight.
  const pace = intensity * s.paceWkg * rider.weightKg * (1 + .04 * Math.sin(s.time * .11 + state.phase)) * ease;
  let target = pace;
  if (s.wheelAhead !== undefined && s.wheelSpeed !== undefined && !(s.racing && s.tt)) {
    // On a wheel: its speed, closing to (or dropping back to) this rider's gap behind it. Outside a
    // race no harder than just over threshold: a wheel that surges goes off the front alone.
    target = s.hold(s.wheelSpeed + Math.max(-1.5, Math.min(2.5, .5 * (s.wheelAhead - DRAFT_BIKE_LEN_M - state.gap))));
    if (!s.racing) target = Math.min(target, rider.ftp * 1.05);
    if (waiting) target = Math.min(target, pace);
  }
  if (s.time < state.surgeUntil && intensity > 0 && !waiting) target = Math.max(target, rider.ftp * 1.4);
  // Its own race pace (a share of threshold, more up a climb, less down): a time trial's, and a
  // chase's off the back of the bots' lead.
  const own = intensity === 0 ? 0 : rider.ftp * TT_SHARE * (g > .02 ? Math.min(1.12, 1 + (g - .02) * 3) : g < -.02 ? .8 : 1);
  if (s.racing && s.tt) target = own;
  else if (s.racing && s.chase) target = Math.max(target, own);
  let kick = 0;
  if (s.racing && s.toLine !== undefined && s.toLine < KICK_M + 40 * (state.phase % 4)) target = kick = rider.ftp * KICK_X * (.85 + .1 * (state.phase % 3));
  // A person who hasn't set off (loading in, the first ride's questions, a stop): the pack waits.
  if (waiting && s.humanStopped) target = 0;
  // What it can hold now: up to 150% of threshold on its reserve, fading to threshold as it runs out.
  const cap = Math.max(rider.ftp * (1 + .5 * Math.min(1, state.reserve / (full * .15))), state.reserve > 0 ? kick : 0);
  target = Math.max(0, Math.min(cap, target));
  state.power += (target - state.power) * Math.min(1, dt / .6);
  const power = Math.max(0, state.power);
  // The reserve: drawn above threshold, refilled below it (faster the easier the riding).
  state.reserve = power > rider.ftp ? Math.max(0, state.reserve - (power - rider.ftp) * dt) : Math.min(full, state.reserve + (full - state.reserve) * (1 - power / rider.ftp) * dt / 60);
  return power;
}

/** Where the pack starts, around the rider who brings it (station `from`, the start line for a
 *  new ride): a group just up the road so the rider sees it at once, and (on loops) one rider just
 *  behind. A continued ride or a reconnect used to find its pack back on the start line. */
export function packStarts(length: number, closed: boolean, from = 0): number[] {
  const end = Math.max(0, length - 5), at = (d: number) => closed ? ((from + d) % length + length) % length : Math.max(0, Math.min(end, from + d));
  return [...[22, 34, 58, 140].map(at), closed ? at(-30) : at(260)];
}
