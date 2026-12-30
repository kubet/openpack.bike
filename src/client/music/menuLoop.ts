// The menus' music: an original 16-bar boom-bap loop in the late-'90s Balkan hip-hop mood (dusty
// swung drums, round bass, a Rhodes on a minor progression; a vibraphone line and a pad come in
// for the second eight). 100 BPM: Monteniggers' 1996–98 tracks sit at 96–108 (Spotify's tempo data). Written here as notes and synthesised once into a buffer, so it costs
// nothing to play and loops without a seam: the reverb and delay tails of the last bars are
// rendered past the end and folded back onto the first.

export const BPM = 100;
const BEAT = 60 / BPM, STEP = BEAT / 4, BAR = BEAT * 4;
export const BARS = 16;
/** Late 16ths: how far the off-beat 16ths lean back (of a 16th). */
const SWING = .14;
const TAIL_BARS = 2;
/** Seconds of sound rendered at a time (renderMenuLoop). */
const RENDER_CHUNK_S = 1;

const NOTE: Record<string, number> = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
/** "A4" → Hz. */
export function hz(name: string): number {
  const m = /^([A-G][#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  return 440 * 2 ** ((NOTE[m[1]] + (Number(m[2]) + 1) * 12 - 69) / 12);
}

/** Two bars each: i – VI – iv – V in D minor, as rootless voicings over the bass. */
export const CHORDS = [
  { bass: "D2", keys: ["F3", "A3", "C4", "E4"] },   // Dm9
  { bass: "Bb1", keys: ["F3", "A3", "C4", "D4"] },  // Bbmaj9
  { bass: "G1", keys: ["Bb3", "D4", "F4", "A4"] },  // Gm9
  { bass: "A1", keys: ["G3", "C#4", "F4"] },        // A7(b13)
];

/** The vibraphone line of the second eight: [bar, beat, beats, note]. */
export const MELODY: [number, number, number, string][] = [
  [0, 0, 1.5, "A4"], [0, 1.5, .5, "C5"], [0, 2, 2, "D5"],
  [1, .5, 1, "E5"], [1, 1.5, .5, "D5"], [1, 2, 1, "C5"], [1, 3, 1, "A4"],
  [2, 0, 2, "D5"], [2, 2, 1, "C5"], [2, 3, 1, "A4"],
  [3, 0, 3, "F4"],
  [4, 0, 1.5, "D5"], [4, 1.5, .5, "F5"], [4, 2, 2, "D5"],
  [5, 0, 2, "Bb4"], [5, 2, 2, "A4"],
  [6, 0, 1, "C#5"], [6, 1, 1, "E5"], [6, 2, 1, "F5"], [6, 3, 1, "E5"],
  [7, 0, 3, "C#5"], [7, 3, 1, "A4"],
];

/** Seconds from the loop's start of a 16th step in a bar, swung. */
const at = (bar: number, step: number) => bar * BAR + step * STEP + (step % 2 ? SWING * STEP : 0);

function noiseBuffer(ctx: BaseAudioContext, seconds: number, seed = 1): AudioBuffer {
  let s = seed >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2147483648 - 1; };
  const b = ctx.createBuffer(1, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = rand();
  return b;
}

/** A small room: stereo noise decaying over `seconds`, darker as it fades. */
function roomImpulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.ceil(seconds * ctx.sampleRate), b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let s = 9 + ch, low = 0;
    for (let i = 0; i < n; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const t = i / n, white = s / 2147483648 - 1;
      low += (white - low) * (.55 - .45 * t);
      d[i] = low * (1 - t) ** 2.4 * .6;
    }
  }
  return b;
}

/** Renders the loop: stereo, `BARS` bars long, seamless. */
export async function renderMenuLoop(sampleRate = 22050): Promise<AudioBuffer> {
  const loopSeconds = BARS * BAR, total = loopSeconds + TAIL_BARS * BAR;
  const ctx = new OfflineAudioContext(2, Math.ceil(total * sampleRate), sampleRate);

  // Bus: gentle tape saturation, a glue compressor, a dusty top and a clean bottom.
  // About −17 dB RMS into the bus: the saturation colours rather than crushes.
  const bus = ctx.createGain(); bus.gain.value = .42;
  const shaper = ctx.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(1.6 * x) / Math.tanh(1.6); }
  shaper.curve = curve;
  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = -16; glue.ratio.value = 3; glue.attack.value = .012; glue.release.value = .22; glue.knee.value = 8;
  const top = ctx.createBiquadFilter(); top.type = "lowpass"; top.frequency.value = 10500; top.Q.value = .5;
  const bottom = ctx.createBiquadFilter(); bottom.type = "highpass"; bottom.frequency.value = 32;
  bus.connect(shaper).connect(glue).connect(top).connect(bottom).connect(ctx.destination);

  const room = ctx.createConvolver(); room.buffer = roomImpulse(ctx, 2.2);
  const roomOut = ctx.createGain(); roomOut.gain.value = .5;
  // No lows in the reverb: they would only blur the bass.
  const roomClean = ctx.createBiquadFilter(); roomClean.type = "highpass"; roomClean.frequency.value = 240;
  room.connect(roomClean).connect(roomOut).connect(bus);
  // Dotted-eighth echo for the vibraphone, fading and darkening.
  const echo = ctx.createDelay(2); echo.delayTime.value = STEP * 3;
  const echoFeedback = ctx.createGain(); echoFeedback.gain.value = .32;
  const echoTone = ctx.createBiquadFilter(); echoTone.type = "lowpass"; echoTone.frequency.value = 2600;
  const echoOut = ctx.createGain(); echoOut.gain.value = .28;
  echo.connect(echoTone).connect(echoFeedback).connect(echo);
  echoTone.connect(echoOut).connect(bus); echoOut.connect(room);

  // The keys, pad and vibraphone duck under each kick, as a sampled loop would.
  const music = ctx.createGain(); music.connect(bus);
  const toRoom = (gain: number) => { const g = ctx.createGain(); g.gain.value = gain; g.connect(room); return g; };
  const musicRoom = toRoom(.22);

  const noise = noiseBuffer(ctx, 1.5, 3);
  // Seeded: the same loop every time.
  let seed = 21;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  // ── Drums ──
  const kick = (t: number, v: number) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(135, t); o.frequency.exponentialRampToValueAtTime(52, t + .06); o.frequency.exponentialRampToValueAtTime(44, t + .25);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.5 * v, t + .004); g.gain.exponentialRampToValueAtTime(.001, t + .28);
    o.connect(g).connect(bus); o.start(t); o.stop(t + .3);
    const c = ctx.createBufferSource(), cf = ctx.createBiquadFilter(), cg = ctx.createGain();
    c.buffer = noise; cf.type = "highpass"; cf.frequency.value = 2400;
    cg.gain.setValueAtTime(.3 * v, t); cg.gain.exponentialRampToValueAtTime(.001, t + .016);
    c.connect(cf).connect(cg).connect(bus); c.start(t, rand() * .5, .02);
    music.gain.setValueAtTime(1, t); music.gain.linearRampToValueAtTime(.72, t + .01); music.gain.setTargetAtTime(1, t + .03, .09);
  };
  const snare = (t: number, v: number) => {
    const n = ctx.createBufferSource(), band = ctx.createBiquadFilter(), high = ctx.createBiquadFilter(), g = ctx.createGain();
    n.buffer = noise; band.type = "bandpass"; band.frequency.value = 1900; band.Q.value = .7; high.type = "highpass"; high.frequency.value = 650;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.8 * v, t + .003); g.gain.exponentialRampToValueAtTime(.001, t + .22);
    n.connect(band).connect(high).connect(g); g.connect(bus); g.connect(toRoom(.3));
    n.start(t, rand() * .8, .25);
    const body = ctx.createOscillator(), bg = ctx.createGain();
    body.type = "triangle"; body.frequency.setValueAtTime(205, t); body.frequency.exponentialRampToValueAtTime(168, t + .08);
    bg.gain.setValueAtTime(.5 * v, t); bg.gain.exponentialRampToValueAtTime(.001, t + .11);
    body.connect(bg).connect(bus); body.start(t); body.stop(t + .13);
  };
  const hat = (t: number, v: number, open = false) => {
    const n = ctx.createBufferSource(), high = ctx.createBiquadFilter(), band = ctx.createBiquadFilter(), g = ctx.createGain(), pan = ctx.createStereoPanner();
    n.buffer = noise; high.type = "highpass"; high.frequency.value = 7200; band.type = "bandpass"; band.frequency.value = 10200; band.Q.value = .8;
    const length = open ? .3 : .045;
    g.gain.setValueAtTime(.24 * v, t); g.gain.exponentialRampToValueAtTime(.001, t + length);
    pan.pan.value = .22;
    n.connect(high).connect(band).connect(g).connect(pan).connect(bus); n.start(t, rand() * 1.1, length + .02);
  };

  for (let bar = 0; bar < BARS; bar++) {
    const b = bar, fourth = b % 4 === 3;
    kick(at(bar, 0), 1); kick(at(bar, 7), .55); kick(at(bar, 10), .9);
    if (fourth) kick(at(bar, 14), .6);
    snare(at(bar, 4), 1); snare(at(bar, 12), 1);
    if (b % 2 === 1) snare(at(bar, 15), .22);
    for (let s = 0; s < 16; s += 2) hat(at(bar, s), s % 4 === 0 ? 1 : .62, fourth && s === 14);
    hat(at(bar, 3), .28); hat(at(bar, 11), .28);
    if (b % 8 === 7) hat(at(bar, 13), .3);
  }

  // ── Bass: the root on one, a push on the and of two, the fifth or octave into the next bar. ──
  const bass = (t: number, f: number, beats: number, v = 1) => {
    const o = ctx.createOscillator(), o2 = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
    o.frequency.value = f; o2.type = "triangle"; o2.frequency.value = f * 2; o2.detune.value = 4;
    const g2 = ctx.createGain(); g2.gain.value = .5;
    lp.type = "lowpass"; lp.frequency.setValueAtTime(1300, t); lp.frequency.exponentialRampToValueAtTime(520, t + .25);
    const end = t + beats * BEAT;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.24 * v, t + .01); g.gain.setTargetAtTime(.17 * v, t + .02, .35); g.gain.setTargetAtTime(0, end - .04, .03);
    o.connect(lp); o2.connect(g2).connect(lp); lp.connect(g).connect(bus);
    o.start(t); o2.start(t); o.stop(end + .2); o2.stop(end + .2);
  };
  for (let bar = 0; bar < BARS; bar++) {
    const chord = CHORDS[Math.floor(bar / 2) % CHORDS.length], root = hz(chord.bass), second = bar % 2 === 1;
    bass(at(bar, 0), root, 1.6);
    bass(at(bar, 7), root, .45, .75);
    bass(at(bar, 10), root, second ? .9 : 1.4, .9);
    if (second) bass(at(bar, 14), root * 1.5, .45, .7);
  }

  // ── Rhodes: a tine over a warm body, a little stereo tremolo. ──
  const tremolo = ctx.createOscillator(), depth = ctx.createGain(), keysPan = ctx.createStereoPanner();
  tremolo.frequency.value = 4.2; depth.gain.value = .28; tremolo.connect(depth).connect(keysPan.pan); tremolo.start(0);
  keysPan.connect(music); keysPan.connect(musicRoom);
  const rhodes = (t: number, f: number, beats: number, v: number) => {
    const carrier = ctx.createOscillator(), mod = ctx.createOscillator(), modGain = ctx.createGain(), tine = ctx.createOscillator(), tineGain = ctx.createGain(), g = ctx.createGain();
    carrier.frequency.value = f; mod.frequency.value = f; tine.frequency.value = f * 14;
    modGain.gain.setValueAtTime(f * 1.9 * v, t); modGain.gain.exponentialRampToValueAtTime(f * .25, t + .7);
    tineGain.gain.setValueAtTime(f * .9 * v, t); tineGain.gain.exponentialRampToValueAtTime(f * .01, t + .06);
    mod.connect(modGain).connect(carrier.frequency); tine.connect(tineGain).connect(carrier.frequency);
    const end = t + beats * BEAT;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.2 * v, t + .006); g.gain.setTargetAtTime(.12 * v, t + .01, .5); g.gain.setTargetAtTime(0, end, .12);
    carrier.connect(g).connect(keysPan);
    for (const o of [carrier, mod, tine]) { o.start(t); o.stop(end + .8); }
  };
  for (let bar = 0; bar < BARS; bar++) {
    const chord = CHORDS[Math.floor(bar / 2) % CHORDS.length], second = bar % 2 === 1;
    // Rolled a few milliseconds, low to high, like hands on keys.
    const hit = (step: number, beats: number, v: number) => chord.keys.forEach((n, i) => rhodes(at(bar, step) + i * .008, hz(n), beats, v * (1 - i * .06)));
    hit(0, 1.6, 1);
    hit(6, .5, .55);
    if (second) hit(11, 1.1, .7); else hit(10, 1.4, .75);
  }

  // ── Second eight: a soft pad and the vibraphone line. ──
  const pad = (t: number, f: number, beats: number) => {
    const end = t + beats * BEAT, lp = ctx.createBiquadFilter(), g = ctx.createGain();
    lp.type = "lowpass"; lp.frequency.setValueAtTime(700, t); lp.frequency.linearRampToValueAtTime(1500, t + beats * BEAT / 2); lp.frequency.linearRampToValueAtTime(800, end);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.035, t + .9); g.gain.setValueAtTime(.035, end - .5); g.gain.linearRampToValueAtTime(0, end + .3);
    for (const detune of [-7, 7]) { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = detune; o.connect(lp); o.start(t); o.stop(end + .4); }
    lp.connect(g); g.connect(music); g.connect(musicRoom);
  };
  const vibes = (t: number, f: number, beats: number) => {
    const carrier = ctx.createOscillator(), mod = ctx.createOscillator(), modGain = ctx.createGain(), g = ctx.createGain(), pan = ctx.createStereoPanner();
    carrier.frequency.value = f; mod.frequency.value = f * 3.5;
    modGain.gain.setValueAtTime(f * 1.1, t); modGain.gain.exponentialRampToValueAtTime(f * .02, t + .5);
    mod.connect(modGain).connect(carrier.frequency);
    const end = t + beats * BEAT;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.13, t + .004); g.gain.exponentialRampToValueAtTime(.025, t + 1.2); g.gain.setTargetAtTime(0, end, .15);
    pan.pan.value = -.18;
    carrier.connect(g).connect(pan); pan.connect(music); pan.connect(echo); pan.connect(musicRoom);
    carrier.start(t); mod.start(t); carrier.stop(end + 1); mod.stop(end + 1);
  };
  for (let bar = 8; bar < BARS; bar++) {
    const b = bar - 8, chord = CHORDS[Math.floor(b / 2) % CHORDS.length];
    if (b % 2 === 0) for (const n of chord.keys) pad(at(bar, 0), hz(n), 8);
    for (const [mb, beat, beats, note] of MELODY) if (mb === b) vibes(bar * BAR + beat * BEAT, hz(note), beats);
  }

  // ── Vinyl: a faint hiss and the odd crackle. ──
  // Written straight into one buffer (hundreds of tiny nodes rendered slowly): hiss, and clicks
  // of a few samples each, now and then a louder pop.
  const vinyl = ctx.createBuffer(1, Math.ceil(loopSeconds * sampleRate), sampleRate), grain = vinyl.getChannelData(0);
  let lastWhite = 0;
  for (let i = 0; i < grain.length; i++) { const white = rand() * 2 - 1; grain[i] = (white - lastWhite) * .0045; lastWhite = white; }
  for (let i = 0; i < grain.length; i += Math.round((.02 + rand() * .16) * sampleRate)) {
    const loud = rand() < .08 ? .09 : .02, amp = .015 + rand() * loud, width = 2 + Math.floor(rand() * 5);
    for (let k = 0; k < width && i + k < grain.length; k++) grain[i + k] += amp * (rand() * 2 - 1) * (1 - k / width);
  }
  const vinylSource = ctx.createBufferSource(), vinylTone = ctx.createBiquadFilter();
  vinylSource.buffer = vinyl; vinylTone.type = "highpass"; vinylTone.frequency.value = 1400;
  vinylSource.connect(vinylTone).connect(bus); vinylSource.start(0);

  // Rendered a second of sound at a time, yielding between: rendering can't be stopped, and a page
  // can't unload while it runs (all of it at once held a navigation away from the menu for seconds).
  for (let t = RENDER_CHUNK_S; t < total; t += RENDER_CHUNK_S) ctx.suspend(t).then(() => setTimeout(() => ctx.resume()));
  const rendered = await ctx.startRendering();
  // Fold the tail (what rang on past the last bar) back onto the start: a loop without a seam.
  const loopLength = Math.round(loopSeconds * sampleRate), out = new AudioBuffer({ numberOfChannels: 2, length: loopLength, sampleRate });
  for (let ch = 0; ch < 2; ch++) {
    const src = rendered.getChannelData(ch), dst = out.getChannelData(ch);
    dst.set(src.subarray(0, loopLength));
    // The start rang on from silence; in a loop it rings on from the end.
    for (let i = loopLength; i < src.length; i++) dst[i - loopLength] += src[i];
  }
  return out;
}
