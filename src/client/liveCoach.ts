// The live coach (paid; backend internal/coach, api/coach.go): the ride's recorded seconds sent as
// they come, with the road around the rider, every few seconds; what comes back is a word for the
// middle of the screen (ease, push, go, spin, the wheel, the heart, fuel), or nothing. The numbers
// are the server's, from the rider's own power model.
import { create } from "zustand";
import { api } from "./account";
import type { RideSample } from "./world/fitExport";
import type { RoadAhead } from "@shared/routeAhead";

/** The road around the rider: the climb they're on (metres to its top, its grade ahead), the gap to
 *  the nearest rider ahead (m), how the trainer is controlled, mass (kg), drag area (m²), units. */
/** `map`: the route (as the boards key it); a climb's `segment` (the timed climb under the rider,
 *  when there is one) and `into` it (m): for the coach's memory of the rider's own times there. */
/** `ahead`: the road from the rider on (routeAhead.ts), `intent`: the ride they asked for: with them
 *  the coach holds the free ride's state (backend coach/pace.go). */
export interface CoachContext { map?: string; climb?: { toGo: number; grade: number; segment?: string; into?: number }; wheelGap?: number; wheelId?: string; control: string; massKg: number; cdA: number; units: "metric" | "imperial"; ahead?: RoadAhead; intent?: string }
export interface CoachCue { kind: string; big: string; small: string; tone: "easy" | "go" | "info"; say: string }
/** The free ride's word: harder, hold, easier, recover; the band of power (W) it is held against;
 *  spin when the cadence is low for the work; the ride's intent; why, in a few words. */
export interface CoachState { kind: "harder" | "hold" | "easier" | "recover"; lo: number; hi: number; spin?: boolean; intent: string; why: string }
/** The state the HUD shows (null: none: not coached, not up to date, a workout or race has the ride). */
export const useCoachState = create<{ state: CoachState | null }>(() => ({ state: null }));

export const COACH_EVERY_MS = 5000, COACH_CHUNK = 600, COACH_TIMEOUT_MS = 10_000;

/** The seconds the coach reads, from `from`: when (s since the ride began: a gap is a pause, W′
 *  comes back over it), measured power (none on the keyboard), cadence, heart rate, speed; rounded
 *  (a chunk stays well under the server's 64 KB). */
export function coachSeconds(samples: readonly RideSample[], from: number) {
  const t0 = samples[0]?.t ?? 0;
  // A wheel-speed estimate isn't the rider's measured watts (the coach's 5 % thresholds are inside its error).
  return samples.slice(from, from + COACH_CHUNK).map(s => ({ t: Math.max(0, Math.round((s.t - t0) / 1000)), p: s.p === undefined || s.src === "e" ? null : Math.round(s.p), c: Math.round(s.c ?? 0), hr: Math.round(s.hr ?? 0), v: Math.round((s.v ?? 0) * 10) / 10 }));
}

/** One ride's line to the coach: what it has of the ride (`sent`), one call at a time (given up
 *  after COACH_TIMEOUT_MS), every COACH_EVERY_MS while up to date and at once while catching up; no
 *  plan (403) ends it, signed out (401) waits a minute. */
export class CoachLink {
  private ride: string | null = null;
  private sent = 0;
  private busy = false;
  private after = 0;
  private off = false;
  private liveAt = -Infinity;
  /** The last live answer's state (the coach's word between calls). */
  state: CoachState | null = null;

  /** The coach has the ride up to now (a live answer in the last 15 s): its words stand for the
   *  game's own W′ one. */
  current(now: number) { return !this.off && now - this.liveAt < 15_000; }

  /** `context`: made only when a call goes (the road around the rider, its 3 km ahead). */
  async tick(now: number, rec: { id: string; samples: readonly RideSample[] }, context: () => CoachContext): Promise<CoachCue | null> {
    if (this.off || this.busy || now < this.after) return null;
    if (rec.id !== this.ride) { this.ride = rec.id; this.sent = 0; }
    const seconds = coachSeconds(rec.samples, this.sent);
    if (!seconds.length) { this.after = now + COACH_EVERY_MS; return null; }
    const live = this.sent + seconds.length >= rec.samples.length;
    this.busy = true;
    const ride = rec.id;
    try {
      const res = await Promise.race([
        api<{ next: number; cue?: CoachCue; state?: CoachState }>("POST", "/me/coach", { ride, from: this.sent, seconds, live, context: context() }),
        new Promise<null>(done => setTimeout(() => done(null), COACH_TIMEOUT_MS)),
      ]);
      if (ride !== this.ride) return null;
      if (!res || !res.ok) {
        if (res?.status === 403) this.off = true;
        this.after = now + (res?.status === 401 ? 60_000 : res?.status === 429 ? 30_000 : 15_000);
        return null;
      }
      this.sent = res.data.next;
      this.after = live ? now + COACH_EVERY_MS : now;
      if (!live) return null;
      this.liveAt = now;
      this.state = res.data.state ?? null;
      return res.data.cue ?? null;
    } finally {
      this.busy = false;
    }
  }
}

/** The coach's voice: its cues and the state's words take turns, at most two a minute and
 *  VOICE_GAP_MS apart; a state's word not within STATE_SAY_GAP_MS of the last said, never HOLD,
 *  and the same word not again within SAME_WORD_MS (a pause and back doesn't say it twice). */
export const VOICE_GAP_MS = 10_000, STATE_SAY_GAP_MS = 30_000, SAME_WORD_MS = 90_000;
export class CoachVoice {
  private said: number[] = [];
  private word: string | null = null;
  private wordAt = -Infinity;
  private may(now: number, gap: number) {
    this.said = this.said.filter(t => now - t < 60_000);
    return this.said.length < 2 && (!this.said.length || now - this.said[this.said.length - 1] >= gap);
  }
  /** A cue may be said now (and counts as said). */
  cue(now: number): boolean {
    if (!this.may(now, VOICE_GAP_MS)) return false;
    this.said.push(now);
    return true;
  }
  /** The words for a state that has just changed, or null. */
  state(before: CoachState | null, next: CoachState | null, now: number): string | null {
    if (!next || next.kind === before?.kind || next.kind === "hold" || (next.kind === this.word && now - this.wordAt < SAME_WORD_MS) || !this.may(now, STATE_SAY_GAP_MS)) return null;
    this.said.push(now);
    this.word = next.kind; this.wordAt = now;
    return next.kind === "harder" ? `Up to ${next.lo} watts.` : next.kind === "easier" ? `Ease to ${next.hi} watts.` : "Recover.";
  }
}
