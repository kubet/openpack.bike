// Ride audio — subtle procedural wind (brown noise filtered by speed) and the freewheel's
// ticking while coasting.
// Uses Web Audio API (no external assets). Volume scales with air-speed
// so faster riding = louder wind. Very low CPU cost (~0.1ms/frame).

let ctx: AudioContext | null = null;
let noiseNode: AudioBufferSourceNode | null = null;
let filterNode: BiquadFilterNode | null = null;
let gainNode: GainNode | null = null;

/** A resume asked and not yet answered: asked once. */
let resuming = false;
/** The wind asked for while sound couldn't start yet: it starts with the page's first gesture. */
let windWanted = false;
/** No Web Audio here, or it refused a context: the ride rides on in silence. */
let unavailable = false;
/** Browsers keep a page's sound off until its first click or key (and warn for a context made
 *  before it): no context until then. */
const mayPlay = () => typeof navigator === "undefined" || !navigator.userActivation || navigator.userActivation.hasBeenActive;
function audioContext(): AudioContext | null {
  if (!ctx) {
    if (unavailable || !mayPlay()) return null;
    try { ctx = new AudioContext(); } catch { unavailable = true; return null; }
  }
  if (ctx.state === "suspended" && !resuming) {
    resuming = true;
    ctx.resume().catch(() => {}).finally(() => { resuming = false; });
  }
  return ctx;
}

// iPhone and iPad start or wake sound only inside a gesture (a touch's end, a key), not from the
// frame loop: each gesture starts the wind if it was asked for, or wakes the context, until it runs.
if (typeof window !== "undefined") {
  const GESTURES = ["pointerdown", "pointerup", "touchend", "keydown"];
  const wake = (event: Event) => {
    if (event.type === "pointerdown" && (event as PointerEvent).pointerType !== "mouse") return;
    if (ctx?.state === "running") { for (const type of GESTURES) removeEventListener(type, wake, true); return; }
    if (ctx) ctx.resume().catch(() => {});
    else if (windWanted) startWind();
  };
  for (const type of GESTURES) addEventListener(type, wake, true);
}

function createBrownNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const len = ctx.sampleRate * 2; // 2 seconds, looped
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + white * 0.035) / 1.035;
    data[i] = last * 0.55;
  }
  return buf;
}

export function startWind() {
  windWanted = true;
  const c = audioContext();
  if (!c || noiseNode) return; // not yet (no gesture), or already running

  const buffer = createBrownNoiseBuffer(c);
  noiseNode = c.createBufferSource();
  noiseNode.buffer = buffer;
  noiseNode.loop = true;

  // Lowpass filter — softer wind bed, less harsh hiss than pink/white noise.
  filterNode = c.createBiquadFilter();
  filterNode.type = "lowpass";
  filterNode.frequency.value = 420;
  filterNode.Q.value = 0.25;

  gainNode = c.createGain();
  gainNode.gain.value = 0;

  noiseNode.connect(filterNode);
  filterNode.connect(gainNode);
  gainNode.connect(c.destination);
  noiseNode.start();
  startFreewheel(c);
}

/** Freewheel: the pawls clicking over the ratchet while coasting, one click per engagement point
 *  passed. Each click is scheduled on the audio clock at the wheel's real rate and played at its
 *  own pitch: speeding up a recorded revolution raised the pitch with speed, and at 36 points it
 *  became a loud buzz that drowned the wind. 16 points, like a road hub; it starts only once the
 *  rider has really stopped pedalling (a tap of W between strokes stays silent), and fades in. */
const FREEWHEEL_POINTS = 16, WHEEL_CIRCUMFERENCE = 2.1, COAST_BEFORE_TICKS = .5, TICK_LEVEL = .03;
let clickBuffer: AudioBuffer | null = null;
let freewheelOut: GainNode | null = null, freewheelFilters: BiquadFilterNode[] = [];
let nextClick = 0, coastingSince = -1;
/** One pawl snapping over a ratchet tooth: a strike (a fraction of a millisecond of noise) ringing
 *  the hub's few metal resonances, each dying away at its own rate, over a soft low knock of the
 *  shell. Modal synthesis, the usual way to make a struck-metal sound; a single tone with noise read
 *  as a digital tick. */
function createClick(c: AudioContext): AudioBuffer {
  const len = Math.round(c.sampleRate * .022), buf = c.createBuffer(1, len, c.sampleRate), data = buf.getChannelData(0);
  const modes: [number, number, number][] = [[2480, .0042, .46], [3950, .0031, .32], [6150, .0018, .2], [9300, .0009, .1]];
  const phase = modes.map(() => Math.random() * Math.PI * 2);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / c.sampleRate;
    let v = (Math.random() * 2 - 1) * .5 * Math.exp(-t / .00025) + Math.sin(2 * Math.PI * 820 * t) * .16 * Math.exp(-t / .0016);
    modes.forEach(([f, decay, amp], k) => { v += Math.sin(2 * Math.PI * f * t + phase[k]) * amp * Math.exp(-t / decay); });
    data[i] = v; peak = Math.max(peak, Math.abs(v));
  }
  for (let i = 0; i < len; i++) data[i] /= peak;
  return buf;
}
function startFreewheel(c: AudioContext) {
  if (freewheelOut) return;
  clickBuffer = createClick(c);
  // Only the low rumble is taken off (the clicks' metal lives in 2-9 kHz); the top is softened a little.
  const low = c.createBiquadFilter(); low.type = "highpass"; low.frequency.value = 600;
  const high = c.createBiquadFilter(); high.type = "lowpass"; high.frequency.value = 9000;
  freewheelOut = c.createGain(); freewheelOut.gain.value = 1;
  freewheelOut.connect(low); low.connect(high); high.connect(c.destination); freewheelFilters = [low, high];
  nextClick = 0; coastingSince = -1;
}

/** Call every frame: ticks while coasting above walking pace, silent while pedalling. */
export function updateFreewheel(speedMs: number, powerW: number) {
  if (!freewheelOut || !clickBuffer) return;
  const c = audioContext();
  if (!c) return;
  const now = c.currentTime, coasting = powerW < 15 && speedMs > 1.5;
  if (!coasting) { coastingSince = -1; return; }
  if (coastingSince < 0) { coastingSince = now; nextClick = now + COAST_BEFORE_TICKS; }
  // Fade in over the first second of coasting, a little louder with speed.
  const level = TICK_LEVEL * Math.min(1, (now - coastingSince - COAST_BEFORE_TICKS) / 1) * Math.min(1, (speedMs - 1.5) / 5);
  if (level <= 0) return;
  const interval = WHEEL_CIRCUMFERENCE / (FREEWHEEL_POINTS * speedMs);
  // Schedule the next 250 ms of clicks (frames can be late, and Simple mode and a hidden tab step
  // the ride every 133 ms; the clock is exact).
  if (nextClick < now) nextClick = now;
  while (nextClick < now + .25) {
    const src = c.createBufferSource(), g = c.createGain();
    // Each click a touch different, as no two teeth ring alike.
    src.buffer = clickBuffer; src.playbackRate.value = .96 + Math.random() * .08;
    g.gain.value = level * (.7 + Math.random() * .3);
    src.connect(g); g.connect(freewheelOut); src.start(nextClick);
    nextClick += interval * (.96 + Math.random() * .08);
  }
}

export function stopWind() {
  windWanted = false;
  if (freewheelOut) { freewheelOut.disconnect(); for (const f of freewheelFilters) f.disconnect(); freewheelFilters = []; freewheelOut = null; clickBuffer = null; }
  // Faded out over a few tens of ms (a stop at full gain clicks), then the nodes let go.
  if (noiseNode && ctx) {
    const node = noiseNode, filter = filterNode, gain = gainNode, at = ctx.currentTime;
    gain?.gain.setTargetAtTime(0, at, .02);
    node.onended = () => { node.disconnect(); filter?.disconnect(); gain?.disconnect(); };
    try { node.stop(at + .12); } catch { node.disconnect(); filter?.disconnect(); gain?.disconnect(); }
  }
  noiseNode = null;
  filterNode = null;
  gainNode = null;
}

/** Call every frame with current speed (m/s). */
export function updateWind(speedMs: number) {
  // Asked for before the page's first gesture: it starts now that sound may.
  if (!gainNode && windWanted && mayPlay()) startWind();
  if (!gainNode || !filterNode || !ctx) return;
  // Volume: 0 at standstill, ramps to audible at ~5 m/s, max at 15 m/s
  const targetGain = Math.min(1, Math.max(0, (speedMs - 2) / 12)) * 0.1;
  gainNode.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.18);

  // Filter frequency rises with speed (higher pitch at speed)
  const targetFreq = 180 + speedMs * 24;
  filterNode.frequency.setTargetAtTime(targetFreq, ctx.currentTime, 0.18);
}

/** A short cue tone (the countdown's beeps: high and short, the change itself longer). */
export function beep(frequency = 880, durationMs = 120, volume = .18) {
  try {
    const c = audioContext();
    // A paused clock stands still: beeps asked for meanwhile would all sound at once when it runs.
    if (!c || c.state !== "running") return;
    const osc = c.createOscillator(), gain = c.createGain(), t = c.currentTime;
    osc.type = "sine"; osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0, t); gain.gain.linearRampToValueAtTime(volume, t + .01); gain.gain.setValueAtTime(volume, t + durationMs / 1000 - .03); gain.gain.linearRampToValueAtTime(0, t + durationMs / 1000);
    osc.connect(gain).connect(c.destination); osc.start(t); osc.stop(t + durationMs / 1000 + .02);
  } catch { /* no audio here */ }
}
