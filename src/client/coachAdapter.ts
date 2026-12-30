// The coach of a Work me out session (shared/coachPlan.ts): it steers the session to the rider as it
// goes, by heart rate when there is one, else by the legs. The intensity of the whole session (the
// workout's bias) eases when the heart runs over an effort's band or the cadence bogs down, and rises
// when an effort ends with the heart under its band; a recovery runs on (up to a minute more) while
// the heart is still high. The intensity moves at most every 30 s, within 75-120 %.
//
// A heart answers a change of effort over a minute or so, so a rule that waits for it to cross the
// band acts late: the coach learns the rider's heart as they ride (heartModel.ts) and, once it knows
// it, eases as soon as an effort is heading over its band, by as much as keeps it under (2-10 %).
// Until then it reads the heart in 15 s spells and moves 5 % at a time. At the end of the warm-up it
// compares the heart with this rider's own from earlier sessions at the same power: one running 6 bpm
// or more higher (a day's normal spread is about ±3) eases the session 5 %; it never pushes on that.
// With the rider's power model (an account's Ride Lab fit: CP and W′), it keeps their W′ balance as
// they ride (Skiba's differential model) and eases an effort over CP that the balance can't carry to
// its end with a tenth of W′ to spare: a heart can't see that coming in a minute-long effort.
import type { CoachStep } from "@shared/coachPlan";
import { HeartModel, priorHeart, type HeartParams } from "./heartModel";

/** The intensity the coach keeps a session within. */
export const COACH_BIAS = [.75, 1.2] as const;
/** Maximum heart rate from age (Tanaka 2001: 208 − 0.7 × age); 185 when the age isn't known. */
export const hrMaxFor = (age: number | null) => age ? Math.round(208 - .7 * age) : 185;

/** `power`: what the rider rides now (W); `target`: the step's watts at the session's intensity
 *  `bias`. Without them the coach goes by the heart's spells alone. `hrOwn`: `hrMax` is the rider's
 *  (set, or a heart held over it), not a guess from age: only then does a heart under its band ask for
 *  more (a guess 15 over a real 165 read 152 bpm as low, four times: 120 %). */
export interface CoachInput { dt: number; index: number; step: CoachStep; left: number; hr?: number; cadence?: number; hrMax: number; hrOwn?: boolean; power?: number; target?: number | null; bias?: number }
export interface CoachAction { bias?: number; extend?: number; note?: string }
/** The rider's heart from earlier sessions (`heart`), and the FTP for a first guess at it; `model`
 *  false: the rules alone (as before the model; the simulation compares the two). */
export interface CoachOptions { heart?: HeartParams | null; ftp?: number; hrMax?: number; model?: boolean; power?: PowerModel | null }
/** The rider's critical power (W) and W′ (J), from their measured rides, and how fast W′ comes
 *  back against Skiba's model (1 unless their rides show more). */
export interface PowerModel { cp: number; wPrime: number; recovery?: number }
/** The share of W′ an effort is planned to leave; the most the guard takes off one effort. */
const W_RESERVE = .1, MAX_GUARD = .15;

/** A heart heading over the band by more than this (bpm) is eased; the most one change takes off. */
const AHEAD_BPM = 2, MAX_EASE = .1, MIN_EASE = .02;
/** A heart reading this fresh at an effort's end (s) can raise the next one. */
const HR_FRESH_S = 10;
/** A warm-up heart this much over the rider's usual (bpm) eases the session. */
export const WARM_HIGH_BPM = 6;

export class CoachAdapter {
  private index = -1;
  private previous: CoachStep | null = null;
  private lastHr: number | undefined;
  /** Seconds since the last heart reading: a strap gone quiet raises nothing on its old number. */
  private hrAge = 0;
  private over = 0;
  private bog = 0;
  private sinceChange = Infinity;
  private extended = 0;
  private cadence = { sum: 0, n: 0 };
  /** Seconds ridden in the current step (a step skipped early wasn't ridden through). */
  private ridden = 0;
  /** The heart as learned this session; the rider's usual heart (earlier sessions) run alongside on
   *  the same watts, and the last 20 s of both in the warm-up. */
  readonly heart: HeartModel | null;
  private usual: { params: HeartParams; hr: number | null } | null;
  private warmEnd = { hr: 0, usual: 0, power: 0, s: 0 };
  private hrSeen = false;
  private power: PowerModel | null = null;
  /** W′ balance (J), and whether this step's effort was guarded already. */
  wbal = 0;
  private guarded = -1;
  constructor(o: CoachOptions = {}) {
    this.heart = o.model === false ? null : new HeartModel(o.heart ?? priorHeart(o.hrMax ?? 185, o.ftp ?? 200));
    this.usual = o.model !== false && o.heart ? { params: o.heart, hr: null } : null;
    if (o.power) this.setPower(o.power);
  }
  /** The rider's power model, when it arrives (the account answers after the session starts). */
  setPower(m: PowerModel | null) {
    this.power = m && m.cp > 0 && m.wPrime > 0 ? m : null;
    if (this.power) this.wbal = this.power.wPrime;
  }
  step(i: CoachInput): CoachAction | null {
    this.sinceChange += i.dt;
    let action: CoachAction | null = null;
    this.learn(i);
    if (i.index !== this.index) {
      const warmed = this.warmedUp(i);
      if (warmed) action = warmed;
      // An effort just ended: the heart under its band (a long enough effort to tell, ridden through,
      // not skipped) asks for more; without a heart, legs that spun well through it a little more.
      const ended = this.previous;
      if (!action && ended?.work && ended.duration >= 120 && this.ridden >= .9 * ended.duration) {
        if (i.hrOwn && this.lastHr !== undefined && this.hrAge <= HR_FRESH_S && ended.hr && this.lastHr < ended.hr[0] * i.hrMax) action = { bias: .05, note: "Heart rate stayed low · the next effort 5 % harder" };
        else if (this.lastHr === undefined && this.cadence.n && this.cadence.sum / this.cadence.n >= 85) action = { bias: .05, note: "Spinning well · the next effort 5 % harder" };
      }
      this.index = i.index; this.previous = i.step; this.over = 0; this.bog = 0; this.extended = 0; this.cadence = { sum: 0, n: 0 }; this.ridden = 0;
      if (action) { this.sinceChange = 0; return action; }
    }
    this.ridden += i.dt;
    if (i.hr !== undefined) { this.lastHr = i.hr; this.hrAge = 0; } else this.hrAge += i.dt;
    if (i.step.work) {
      // An effort the rider's W′ can't finish: eased now, once in the step, to what it can.
      const guard = this.guard(i);
      if (guard) return guard;
      if (i.cadence !== undefined) { this.cadence.sum += i.cadence; this.cadence.n++; }
      this.over = i.hr !== undefined && i.step.hr && i.hr > i.step.hr[1] * i.hrMax ? this.over + i.dt : Math.max(0, this.over - i.dt);
      this.bog = i.cadence !== undefined && i.cadence < 60 ? this.bog + i.dt : Math.max(0, this.bog - i.dt);
      // A heart the coach knows: eased as soon as the effort is heading over its band.
      if (this.heart?.trusted() && i.hr !== undefined && i.target && i.step.hr) {
        if (this.sinceChange >= 30 && this.ridden >= 20 && i.left >= 30) {
          const top = i.step.hr[1] * i.hrMax, ahead = this.heart.predict(i.hr, i.target, i.left, i.hrMax + 5);
          if (ahead > top + AHEAD_BPM) {
            const holds = this.heart.powerFor(i.hr, top, i.left), bias = i.bias ?? 1;
            const ease = holds === null ? MAX_EASE : Math.min(MAX_EASE, Math.max(MIN_EASE, 1 - holds / i.target));
            const delta = Math.round(ease * 100) / 100;
            this.sinceChange = 0; this.over = 0;
            return { bias: -Math.round(delta * bias * 1000) / 1000, note: `Heart heading to ${Math.round(ahead)} · easing ${Math.round(delta * 100)} %` };
          }
        }
      }
      // Over the band for 15 s: eased, model or not (a backstop for a heart the model misreads).
      if (this.sinceChange >= 30 && this.over >= 15) { this.sinceChange = 0; this.over = 0; return { bias: -.05, note: "Heart rate high · easing 5 %" }; }
      if (this.sinceChange >= 30 && this.bog >= 15) { this.sinceChange = 0; this.bog = 0; return { bias: -.05, note: "Legs bogging down · easing 5 %" }; }
    } else if (i.step.rest && i.left <= 3 && this.extended < 60 && i.hr !== undefined && i.hr > Math.max(i.step.hr?.[1] ?? .75, .75) * i.hrMax) {
      this.extended += 30;
      return { extend: 30, note: "Heart still high · 30 s more recovery" };
    }
    return null;
  }

  /** Each second's heart and watts teach the model; a gap in the heart restarts its samples. */
  private learn(i: CoachInput) {
    if (this.power && i.power !== undefined) {
      const { cp, wPrime, recovery = 1 } = this.power;
      this.wbal = i.power > cp ? Math.max(0, this.wbal - (i.power - cp) * i.dt) : Math.min(wPrime, this.wbal + (wPrime - this.wbal) * (1 - Math.exp(-recovery * (cp - i.power) / wPrime * i.dt)));
    }
    if (!this.heart) return;
    if (i.hr === undefined || i.power === undefined) { if (this.hrSeen) this.heart.gap(); this.hrSeen = false; return; }
    this.heart.add(i.hr, i.power, i.dt); this.hrSeen = true;
    if (this.usual) {
      const u = this.usual.params;
      this.usual.hr = this.usual.hr === null ? i.hr : this.usual.hr + (u.a + u.b * i.power - this.usual.hr) * Math.min(1, i.dt / u.tau);
      if (i.step.label === "Warm up" && i.left <= 20) {
        this.warmEnd.hr += i.hr * i.dt; this.warmEnd.usual += this.usual.hr * i.dt; this.warmEnd.power += i.power * i.dt; this.warmEnd.s += i.dt;
      }
    }
  }
  /** The W′ an effort needs to its end against what is left (less a tenth of W′): short, eased. */
  private guard(i: CoachInput): CoachAction | null {
    if (!this.power || !i.target || i.target <= this.power.cp || this.guarded === i.index || this.ridden < 3 || i.left < 10) return null;
    const { cp, wPrime } = this.power, spare = this.wbal - W_RESERVE * wPrime;
    if ((i.target - cp) * i.left <= spare) return null;
    const holds = cp + Math.max(0, spare) / i.left, ease = Math.min(MAX_GUARD, Math.max(MIN_EASE, 1 - holds / i.target)), bias = i.bias ?? 1;
    this.guarded = i.index; this.sinceChange = 0;
    return { bias: -Math.round(Math.round(ease * 100) / 100 * bias * 1000) / 1000, note: `W′ ${(this.wbal / 1000).toFixed(1)} kJ left · easing ${Math.round(ease * 100)} %` };
  }
  /** Leaving the warm-up: a heart well over this rider's usual at the same watts eases the session. */
  private warmedUp(i: CoachInput): CoachAction | null {
    if (this.previous?.label !== "Warm up" || this.warmEnd.s < 10) return null;
    const over = (this.warmEnd.hr - this.warmEnd.usual) / this.warmEnd.s, watts = this.warmEnd.power / this.warmEnd.s;
    this.warmEnd = { hr: 0, usual: 0, power: 0, s: 0 };
    if (over < WARM_HIGH_BPM) return null;
    this.sinceChange = 0;
    return { bias: -Math.round(.05 * (i.bias ?? 1) * 1000) / 1000, note: `Heart ${Math.round(over)} bpm over your usual at ${Math.round(watts)} W · easing 5 %` };
  }
}
