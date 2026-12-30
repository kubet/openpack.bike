import { afterAll, expect, test } from "bun:test";

// A small Web Audio: nodes remember what they feed, sources and oscillators when they start; the
// clock is set by the test.
class Param { constructor(public value = 0) {} setValueAtTime() { return this; } linearRampToValueAtTime() { return this; } setTargetAtTime() { return this; } cancelScheduledValues() { return this; } }
class Node {
  outputs = new Set<unknown>(); startedAt = -1;
  constructor(public ctx: FakeContext, public kind: string) { ctx.nodes.push(this); }
  connect<T>(to: T): T { this.outputs.add(to); return to; }
  disconnect() { this.outputs.clear(); }
  start(at = 0) { this.startedAt = at; }
  stop() {}
}
class FakeContext {
  static paused = false;
  static last: FakeContext | null = null;
  state = FakeContext.paused ? "suspended" : "running"; currentTime = 0; sampleRate = 48000; nodes: Node[] = []; destination = new Node(this, "destination");
  constructor() { FakeContext.last = this; }
  /** A paused context's resume isn't answered here: the test says when it runs. */
  resume() { return new Promise<void>(() => {}); }
  createGain() { return Object.assign(new Node(this, "gain"), { gain: new Param(1) }); }
  createBiquadFilter() { return Object.assign(new Node(this, "filter"), { type: "lowpass", frequency: new Param(350), Q: new Param(1) }); }
  createBufferSource() { return Object.assign(new Node(this, "source"), { buffer: null as unknown, loop: false, playbackRate: new Param(1), onended: null }); }
  createOscillator() { return Object.assign(new Node(this, "oscillator"), { type: "sine", frequency: new Param(440) }); }
  createBuffer(channels: number, length: number, sampleRate: number) { const data = Array.from({ length: channels }, () => new Float32Array(length)); return { length, sampleRate, getChannelData: (c: number) => data[c] }; }
}
const g = globalThis as Record<string, unknown>, had = g.AudioContext;
afterAll(() => { g.AudioContext = had; });
/** audio.ts fresh, as a page loads it. */
const load = (page: string) => import(`./audio.ts?${page}`) as Promise<typeof import("./audio")>;

test("without Web Audio the ride rides on in silence", async () => {
  delete g.AudioContext;
  const audio = await load("none");
  expect(() => { audio.startWind(); audio.updateWind(8); audio.updateFreewheel(8, 0); audio.beep(); audio.stopWind(); }).not.toThrow();
});

test("beeps asked for while the ride's sound is paused are dropped, not piled up to sound at once", async () => {
  g.AudioContext = FakeContext; FakeContext.paused = true;
  const audio = await load("paused");
  for (let i = 0; i < 20; i++) audio.beep();
  const ctx = FakeContext.last!, beeps = () => ctx.nodes.filter(n => n.kind === "oscillator").length;
  expect(beeps()).toBe(0);
  ctx.state = "running";
  audio.beep();
  expect(beeps()).toBe(1);
});

test("a ride's freewheel lets go of the speakers when the ride ends", async () => {
  g.AudioContext = FakeContext; FakeContext.paused = false;
  const audio = await load("rides");
  for (let ride = 0; ride < 3; ride++) { audio.startWind(); audio.stopWind(); }
  expect(FakeContext.last!.nodes.filter(n => n.kind === "filter" && n.outputs.has(FakeContext.last!.destination))).toHaveLength(0);
});

test("the freewheel ticks without holes when the ride steps every 133 ms (Simple mode, a hidden tab)", async () => {
  g.AudioContext = FakeContext; FakeContext.paused = false;
  const audio = await load("coast");
  audio.startWind();
  const ctx = FakeContext.last!, noise = ctx.nodes.find(n => n.kind === "source");
  for (let step = 0; step * .133 < 6; step++) { ctx.currentTime = step * .133; audio.updateFreewheel(15, 0); }
  // Once faded in (after the half second's wait and a second's fade): one click per 16th of a turn.
  const clicks = ctx.nodes.filter(n => n.kind === "source" && n !== noise).map(n => n.startedAt).filter(t => t > 2).sort((a, b) => a - b);
  const interval = 2.1 / (16 * 15), gaps = clicks.slice(1).map((t, i) => t - clicks[i]);
  expect(clicks.length).toBeGreaterThan(300);
  expect(Math.max(...gaps)).toBeLessThan(interval * 1.1);
});
