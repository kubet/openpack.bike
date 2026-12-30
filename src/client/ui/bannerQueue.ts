// The ride's one banner spot (SegmentBanner): what is up, what waits behind it, and what a race's
// panel holds back. A segment's time comes a trip after its line (the room's word), so on a loop
// whose sprint ends on the lap line it replaced the lap's banner and a first-time route badge at
// once; it now waits behind them, as a jersey waits behind the time.

export interface Shown<B> { banner: B; ms: number; keep: number }

/** How many banners wait behind the one up (more go: they would be old news). */
const QUEUE = 3;
/** A race that ends and comes back this soon (a reconnect's welcome, then the room's race) was
 *  never over: what it held back waits on (ms). */
export const RELEASE_MS = 1500;

type Timers = { set: (f: () => void, ms: number) => unknown; clear: (t: unknown) => void };
const realTimers: Timers = { set: (f, ms) => setTimeout(f, ms), clear: t => clearTimeout(t as ReturnType<typeof setTimeout>) };

export class BannerQueue<B> {
  private up: Shown<B> | null = null;
  private waiting: Shown<B>[] = [];
  /** The best banner of a race's time (`keep`: a jersey or a route's badge 2, a record 1), shown
   *  when its panel goes; the rest of what came then is let go. */
  private kept: Shown<B> | null = null;
  private racing = false;
  private hide: unknown = null;
  private release: unknown = null;

  constructor(private readonly draw: (banner: B | null) => void, private readonly timers: Timers = realTimers) {}

  /** Up now, in place of the one up. */
  show(banner: B, ms: number, keep = 0) {
    if (this.racing) { if (keep > 0 && keep >= (this.kept?.keep ?? 0)) this.kept = { banner, ms, keep }; return; }
    this.up = { banner, ms, keep };
    this.draw(banner);
    if (this.hide !== null) this.timers.clear(this.hide);
    this.hide = this.timers.set(() => {
      this.hide = null;
      const next = this.waiting.shift();
      if (next) this.show(next.banner, next.ms, next.keep);
      else { this.up = null; this.draw(null); }
    }, ms);
  }

  /** Up after the one up (and those already waiting). */
  after(banner: B, ms: number, keep = 0) {
    if (!this.up || this.racing) { this.show(banner, ms, keep); return; }
    this.waiting.push({ banner, ms, keep });
    if (this.waiting.length > QUEUE) this.waiting.shift();
  }

  /** Changes a banner wherever it is: up, waiting or held back (a segment's place on the board
   *  joins its time's line when the board answers). */
  amend(edit: (banner: B) => B) {
    const changed = (s: Shown<B> | null) => s && { ...s, banner: edit(s.banner) };
    this.waiting = this.waiting.map(s => changed(s)!);
    this.kept = changed(this.kept);
    if (this.up) { const next = changed(this.up)!; if (next.banner !== this.up.banner) { this.up = next; this.draw(next.banner); } }
  }

  /** A race's panel holds the spot: what is up goes, and banners are held back until it has been
   *  gone RELEASE_MS. */
  setRacing(racing: boolean) {
    if (racing === this.racing) return;
    this.racing = racing;
    if (this.release !== null) { this.timers.clear(this.release); this.release = null; }
    if (racing) {
      if (this.hide !== null) { this.timers.clear(this.hide); this.hide = null; }
      this.up = null; this.waiting = []; this.draw(null);
      return;
    }
    this.release = this.timers.set(() => {
      this.release = null;
      // Behind what the race's end said (out at the start), if anything.
      const held = this.kept;
      this.kept = null;
      if (held) this.after(held.banner, held.ms);
    }, RELEASE_MS);
  }

  stop() {
    if (this.hide !== null) this.timers.clear(this.hide);
    if (this.release !== null) this.timers.clear(this.release);
  }
}
