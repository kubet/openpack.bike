// The rider's heart as the coach knows it, learned as they ride: a first-order response to power,
// τ·dHR/dt = a + b·P − HR (Hunt & Hurni 2019 steer cycle-ergometer heart rate to within 2.5-3.1 bpm
// RMS with such a model; measured τ is 41-55 s, Babcock 1994, Endo 2003). It is fitted on 5 s means
// by recursive least squares on HR[k+1] = α·HR[k] + β·P[k] + γ (α = e^(−5/τ), β = (1−α)·b,
// γ = (1−α)·a), starting from a prior (a heart at 55 % of max at no load and 90 % at FTP, τ 45 s)
// and forgetting slowly, so a session's drift moves `a` up as it goes. Pure: the coach feeds it.

/** Seconds a sample spans; how fast the fit forgets (per sample: about 17 minutes of memory). */
export const SAMPLE_S = 5, FORGET = .995;
/** Trusted once this many samples (3 minutes) fit within this many bpm. */
export const MIN_SAMPLES = 36, MAX_RESIDUAL = 4;

export interface HeartParams { a: number; b: number; tau: number }

/** A rider without history: 55 % of max at no load, 90 % at FTP, τ 45 s. */
export function priorHeart(hrMax: number, ftp: number): HeartParams {
  const a = .55 * hrMax;
  return { a, b: Math.max(.05, (.9 * hrMax - a) / Math.max(80, ftp)), tau: 45 };
}

const PRIOR_COV = [[1e-3, 0, 0], [0, 1e-3, 0], [0, 0, 4]], COV_CAP = 10 * (1e-3 + 1e-3 + 4);

export class HeartModel {
  private theta: number[];
  private cov: number[][];
  private window = { hr: 0, p: 0, s: 0 };
  private last: { hr: number; p: number } | null = null;
  private residual = 0;
  samples = 0;
  constructor(prior: HeartParams) {
    const alpha = Math.exp(-SAMPLE_S / prior.tau);
    this.theta = [alpha, (1 - alpha) * prior.b, (1 - alpha) * prior.a];
    // Wide on the gain and offset, tighter on α (the heart's speed varies less between riders).
    this.cov = PRIOR_COV.map(r => [...r]);
  }

  /** One second (or `dt`) of riding: a fresh heart rate and the power behind it. */
  add(hr: number, power: number, dt = 1) {
    this.window.hr += hr * dt; this.window.p += power * dt; this.window.s += dt;
    if (this.window.s < SAMPLE_S) return;
    const now = { hr: this.window.hr / this.window.s, p: this.window.p / this.window.s };
    this.window = { hr: 0, p: 0, s: 0 };
    if (this.last) this.fit([this.last.hr, this.last.p, 1], now.hr);
    this.last = now;
  }
  /** A gap in the heart rate (a strap's dropout): the next sample starts afresh. */
  gap() { this.window = { hr: 0, p: 0, s: 0 }; this.last = null; }

  private fit(x: number[], y: number) {
    const P = this.cov, Px = P.map(r => r[0] * x[0] + r[1] * x[1] + r[2] * x[2]);
    const denom = FORGET + x[0] * Px[0] + x[1] * Px[1] + x[2] * Px[2];
    const k = Px.map(v => v / denom), err = y - (this.theta[0] * x[0] + this.theta[1] * x[1] + this.theta[2] * x[2]);
    this.theta = this.theta.map((t, i) => t + k[i] * err);
    // Forgetting inflates the uncertainty; on long steady riding (nothing new to learn) it would grow
    // without bound and the next change would throw the fit: it stops at 10× the prior's.
    const next = P.map((r, i) => r.map((v, j) => v - k[i] * Px[j])), trace = next[0][0] + next[1][1] + next[2][2];
    this.cov = trace * (1 / FORGET) <= COV_CAP ? next.map(r => r.map(v => v / FORGET)) : next;
    this.residual = this.samples ? .9 * this.residual + .1 * err * err : err * err;
    this.samples++;
  }

  /** The heart's parameters now, or null while they make no physiological sense. */
  params(): HeartParams | null {
    const [alpha, beta, gamma] = this.theta;
    if (!(alpha > .5 && alpha < .99)) return null;
    const tau = -SAMPLE_S / Math.log(alpha), b = beta / (1 - alpha), a = gamma / (1 - alpha);
    return tau >= 15 && tau <= 180 && b >= .02 && b <= 1.5 && a >= 30 && a <= 160 ? { a, b, tau } : null;
  }
  /** Trusted: enough riding, fitting well, and sensible. */
  trusted(): boolean { return this.samples >= MIN_SAMPLES && Math.sqrt(this.residual) <= MAX_RESIDUAL && !!this.params(); }

  /** The heart rate after `seconds` at `power`, from `hr` now (capped at `hrMax`). */
  predict(hr: number, power: number, seconds: number, hrMax = Infinity): number {
    const m = this.params();
    if (!m) return hr;
    const steady = Math.min(hrMax, m.a + m.b * power);
    return steady + (hr - steady) * Math.exp(-seconds / m.tau);
  }
  /** The power that brings the heart from `hr` to `target` in `seconds` (null: none can). */
  powerFor(hr: number, target: number, seconds: number): number | null {
    const m = this.params();
    if (!m) return null;
    const e = Math.exp(-seconds / m.tau);
    if (e > .97) return null;
    const steady = (target - hr * e) / (1 - e);
    return Math.max(0, (steady - m.a) / m.b);
  }
}
