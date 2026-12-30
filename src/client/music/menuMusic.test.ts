import { afterAll, expect, test } from "bun:test";

// The menu loop renders on a stand-in OfflineAudioContext (every node takes any setting); the page's
// context starts its device and resumes after a delay, as the spec has it (Firefox, Safari, the iOS
// app): "suspended" until then.
const param = () => ({ value: 0, setValueAtTime() { return this; }, linearRampToValueAtTime() { return this; }, exponentialRampToValueAtTime() { return this; }, setTargetAtTime() { return this; } });
const anyNode = () => new Proxy<Record<string | symbol, unknown>>({ connect: (to: unknown) => to, disconnect() {}, start() {}, stop() {} }, { get: (t, k) => k in t ? t[k] : typeof k === "string" ? (t[k] = param()) : undefined });
class Buffer {
  numberOfChannels: number; length: number; sampleRate: number; private data: Float32Array[];
  constructor(a: number | { numberOfChannels: number; length: number; sampleRate: number }, length = 0, sampleRate = 0) {
    const o = typeof a === "number" ? { numberOfChannels: a, length, sampleRate } : a;
    this.numberOfChannels = o.numberOfChannels; this.length = o.length; this.sampleRate = o.sampleRate;
    this.data = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(c: number) { return this.data[c]; }
}
class Offline {
  destination = anyNode();
  constructor(public channels: number, public length: number, public sampleRate: number) {}
  createGain = anyNode; createBiquadFilter = anyNode; createOscillator = anyNode; createBufferSource = anyNode; createConvolver = anyNode;
  createDelay = anyNode; createDynamicsCompressor = anyNode; createStereoPanner = anyNode; createWaveShaper = anyNode;
  createBuffer(channels: number, length: number, sampleRate: number) { return new Buffer(channels, length, sampleRate); }
  suspend() { return Promise.resolve(); }
  resume() { return Promise.resolve(); }
  startRendering() { return Promise.resolve(new Buffer(this.channels, this.length, this.sampleRate)); }
}
class Live {
  static startMs = 0; static resumeMs = 0; static made: Live[] = [];
  state: "suspended" | "running" = "suspended"; currentTime = 0; destination = {}; gainTo = 0;
  constructor() {
    Live.made.push(this);
    if (Live.startMs <= 0) this.state = "running";
    else setTimeout(() => { if (this.state === "suspended" && !this.suspended) this.state = "running"; }, Live.startMs);
  }
  private suspended = false;
  resume() { return new Promise<void>(done => setTimeout(() => { this.state = "running"; this.suspended = false; done(); }, Live.resumeMs)); }
  suspend() { this.state = "suspended"; this.suspended = true; return Promise.resolve(); }
  createGain() { const ctx = this, gain = { value: 0, setValueAtTime() { return gain; }, cancelScheduledValues() { return gain; }, linearRampToValueAtTime(v: number) { ctx.gainTo = v; return gain; } }; return { gain, connect() {} }; }
  createBufferSource() { return { buffer: null as unknown, loop: false, connect() {}, start() {} }; }
}
/** Heard: the device runs and the music's gain is on its way up. */
const heard = (ctx: Live) => ctx.state === "running" && ctx.gainTo > 0;

const g = globalThis as Record<string, unknown>, saved = { window: g.window, document: g.document, OfflineAudioContext: g.OfflineAudioContext, AudioContext: g.AudioContext, AudioBuffer: g.AudioBuffer };
const memory = new Map<string, string>();
g.window ??= globalThis;
g.document ??= { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
g.localStorage ??= { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
Object.assign(g, { OfflineAudioContext: Offline, AudioContext: Live, AudioBuffer: Buffer });
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
afterAll(async () => { await sleep(600); Object.assign(g, saved); });
const gesture = (type: string, pointerType = "mouse") => { const e = new Event(type); Object.defineProperty(e, "pointerType", { value: pointerType }); dispatchEvent(e); };
/** menuMusic.ts fresh, as a page loads it, with the loop rendered ahead on the home page. */
async function home(page: string) {
  (g.localStorage as Storage).removeItem("op:music");
  const music = await import(`./menuMusic.ts?${page}`) as typeof import("./menuMusic");
  music.setMenuPage(true);
  await sleep(400);
  return music;
}

test("the visit's first click turns the music off: it stays off while the device starts", async () => {
  Live.startMs = 60; Live.resumeMs = 60;
  const music = await home("first-click-off"), made = Live.made.length;
  gesture("pointerdown"); gesture("pointerup");
  await sleep(5);
  music.useMusic.getState().toggle();
  await sleep(600);
  const ctx = Live.made[made];
  expect(music.useMusic.getState().on).toBe(false);
  expect(heard(ctx)).toBe(false);
  // On again: it plays (the loop rendered, the device runs).
  music.useMusic.getState().toggle();
  await sleep(200);
  expect(heard(ctx)).toBe(true);
  music.setMenuPage(false);
});

test("the visit's first tap starts a ride: the music doesn't fade in on it", async () => {
  Live.startMs = 150; Live.resumeMs = 150;
  const music = await home("first-tap-rides"), made = Live.made.length;
  gesture("pointerdown", "touch"); gesture("pointerup", "touch"); gesture("touchend", "touch");
  await sleep(30);
  music.setMenuPage(false);
  await sleep(700);
  expect(heard(Live.made[made])).toBe(false);
});

test("back on the menu and straight into a ride before the device wakes: the ride is quiet", async () => {
  Live.startMs = 0; Live.resumeMs = 300;
  const music = await home("back-and-ride"), made = Live.made.length;
  gesture("pointerdown");
  await sleep(100);
  gesture("pointerdown");
  await sleep(100);
  const ctx = Live.made[made];
  expect(heard(ctx)).toBe(true);
  music.setMenuPage(false);
  await sleep(600);
  expect(ctx.state).toBe("suspended");
  music.setMenuPage(true);
  await sleep(100);
  music.setMenuPage(false);
  await sleep(800);
  expect(heard(ctx)).toBe(false);
});
