import { afterEach, expect, test } from "bun:test";
import type { RideSample } from "./world/fitExport";

// Minimal localStorage and window for the stores.
const memory = new Map<string, string>();
(globalThis as { window?: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const { COACH_CHUNK, COACH_EVERY_MS, CoachLink, CoachVoice, coachSeconds } = await import("./liveCoach");
type CoachState = import("./liveCoach").CoachState;

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const ride = (n: number, keyboard = false) => ({ id: "r1", samples: Array.from({ length: n }, (_, i) => ({ t: i * 1000, d: i * 9, alt: 0, v: 9, c: 88, hr: 140, ...(keyboard ? { sp: 200 } : { p: 200 }) }) as RideSample) });
const ctx = { control: "route", massKg: 83, cdA: .32, units: "metric" as const };

test("the coach reads measured power, cadence, heart and speed; none for the keyboard's watts", () => {
  expect(coachSeconds(ride(2).samples, 0)).toEqual([{ t: 0, p: 200, c: 88, hr: 140, v: 9 }, { t: 1, p: 200, c: 88, hr: 140, v: 9 }]);
  expect(coachSeconds(ride(1, true).samples, 0)[0].p).toBeNull();
  // Nor a basic trainer's watts from wheel speed: an estimate, inside the coach's 5 % thresholds.
  const estimated = ride(1).samples.map(s => ({ ...s, src: "e" as const }));
  expect(coachSeconds(estimated, 0)[0].p).toBeNull();
});

test("a long ride is sent in chunks to catch up, a cue taken only once up to date, then every few seconds; a refusal ends it", async () => {
  const calls: { from: number; n: number; live: boolean }[] = [];
  let have = 0, status = 200;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ from: body.from, n: body.seconds.length, live: body.live });
    if (status !== 200) return new Response(JSON.stringify({ error: { message: "no" } }), { status });
    have = Math.max(have, body.from + body.seconds.length);
    return new Response(JSON.stringify({ next: have, ...(body.live ? { cue: { kind: "spin", big: "Spin: 60 rpm", small: "", tone: "info", say: "Spin." } } : {}) }), { status: 200 });
  }) as typeof fetch;
  const link = new CoachLink(), long = ride(2 * COACH_CHUNK + 100);
  expect(await link.tick(0, long, () => ctx)).toBeNull();
  expect(await link.tick(1, long, () => ctx)).toBeNull();
  const cue = await link.tick(2, long, () => ctx);
  expect(calls).toEqual([{ from: 0, n: COACH_CHUNK, live: false }, { from: COACH_CHUNK, n: COACH_CHUNK, live: false }, { from: 2 * COACH_CHUNK, n: 100, live: true }]);
  expect(cue?.big).toBe("Spin: 60 rpm");
  // Up to date: the next call after COACH_EVERY_MS, with the seconds since.
  long.samples.push(...ride(5).samples);
  expect(await link.tick(3, long, () => ctx)).toBeNull();
  expect(calls.length).toBe(3);
  await link.tick(2 + COACH_EVERY_MS, long, () => ctx);
  expect(calls.at(-1)).toEqual({ from: 2 * COACH_CHUNK + 100, n: 5, live: true });
  // No plan (any more): it stops asking.
  status = 403;
  long.samples.push(...ride(5).samples);
  await link.tick(10 * COACH_EVERY_MS, long, () => ctx);
  const n = calls.length;
  long.samples.push(...ride(5).samples);
  await link.tick(100 * COACH_EVERY_MS, long, () => ctx);
  expect(calls.length).toBe(n);
});

test("a call that never answers is given up; signed out waits a minute, not for good; a chunk stays well under 64 KB", async () => {
  let calls = 0, mode: "hang" | "401" | "ok" = "hang";
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init.body));
    if (mode === "hang") return new Promise<Response>(() => {});
    if (mode === "401") return new Response(JSON.stringify({ error: { message: "sign in" } }), { status: 401 });
    return new Response(JSON.stringify({ next: body.from + body.seconds.length }), { status: 200 });
  }) as typeof fetch;
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((f: () => void) => realTimeout(f, 0)) as typeof setTimeout;
  try {
    const link = new CoachLink(), r = ride(10);
    await link.tick(0, r, () => ctx);
    mode = "401";
    await link.tick(15_000, r, () => ctx);
    expect(calls).toBe(2);
    await link.tick(30_000, r, () => ctx);
    expect(calls).toBe(2);
    mode = "ok";
    await link.tick(80_000, r, () => ctx);
    expect(calls).toBe(3);
    expect(link.current(80_000)).toBe(true);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  // A fast group ride's chunk: rounded, small.
  const fast = { id: "r2", samples: Array.from({ length: COACH_CHUNK }, (_, i) => ({ t: i * 1000, d: i * 11, alt: 0, v: 11.080132871123464, c: 95.4, hr: 151.2, p: 287.6 }) as RideSample) };
  expect(JSON.stringify(coachSeconds(fast.samples, 0)).length).toBeLessThan(30_000);
});

test("the coach's voice: a state said as it changes, never HOLD, the same word not twice; two words a minute at most", () => {
  const st = (kind: CoachState["kind"]): CoachState => ({ kind, lo: 160, hi: 200, intent: "steady", why: "" });
  const v = new CoachVoice();
  expect(v.state(st("hold"), st("harder"), 0)).toBe("Up to 160 watts.");
  expect(v.state(st("harder"), st("hold"), 40_000)).toBeNull();
  // Back to HARDER (a pause and back): not said again within 90 s.
  expect(v.state(st("hold"), st("harder"), 60_000)).toBeNull();
  expect(v.state(st("hold"), st("easier"), 65_000)).toBe("Ease to 200 watts.");
  // A cue 5 s after a word: held (10 s apart); 11 s after, said (the minute's second); no third in it.
  expect(v.cue(70_000)).toBe(false);
  expect(v.cue(76_000)).toBe(true);
  expect(v.cue(100_000)).toBe(false);
  expect(v.cue(130_000)).toBe(true);
  expect(v.state(st("hold"), st("recover"), 150_000)).toBeNull();
  expect(v.state(st("hold"), st("recover"), 170_000)).toBe("Recover.");
});
