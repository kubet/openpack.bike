import { expect, test } from "bun:test";
import { gzipStream, rideStream } from "./rideStream";
import type { SavedRide } from "./rideRecorder";

const ride = (samples: SavedRide["samples"]): SavedRide => ({ id: "r", map: "alpine_loop", title: "Alpine", samples, events: [{ t: 1000, kind: "start" }], savedAt: 0, finished: false, s: 0, routeLength: 4000, closed: true, weightKg: 70,
  stats: { distance: 0, time: 0, climb: 0, energy: 0, maxSpeed: 0, laps: 0, bestLapMs: 0 } });
const second = (i: number, extra: Partial<SavedRide["samples"][number]> = {}) => ({ t: 1000 + i * 1000, d: i * 8.04, s: i * 8.04, alt: 100 + i * .3, v: 8.123, sp: 250.04, g: .03749, w: -1.234, cr: .004, dr: 12.34, src: "t" as const, p: 250.04, ...extra });

test("a ride's seconds become columns, with what the physics rode with", () => {
  const s = rideStream(ride([second(0), second(1, { hr: 150, c: 90, tg: 240 }), second(2, { src: "k", p: undefined })]), { weightKg: 75, ftp: 260, age: 40 })!;
  expect(s.version).toBe(1);
  // Heart-rate zones only from a max the rider set, never one guessed from age (40: 180).
  expect(s.meta).toMatchObject({ weightKg: 70, bikeKg: 8, eta: .97, rho: 1.225, ftp: 260, hrMax: null, map: "alpine_loop", routeLength: 4000, closed: true });
  expect(rideStream(ride([second(0), second(1)]), { weightKg: 75, ftp: 260, age: 40, hrMax: 192 })!.meta.hrMax).toBe(192);
  expect(s.t).toEqual([0, 1000, 2000]);
  expect(s.v).toEqual([8.12, 8.12, 8.12]);
  expect(s.p).toEqual([250, 250, null]);
  expect(s.hr).toEqual([null, 150, null]);
  expect(s.tg).toEqual([null, 240, null]);
  expect(s.g).toEqual([.0375, .0375, .0375]);
  expect(s.src).toBe("ttk");
  expect(s.ev).toEqual([[0, "start"]]);
});

test("a ride recorded before the analysis columns gets no stream (no guessing)", () => {
  expect(rideStream(ride([second(0), { t: 2000, d: 8, alt: 100, v: 8, p: 200 }]), { weightKg: 75, ftp: null, age: null })).toBeNull();
});

test("the upload is gzip that opens to the same stream", async () => {
  const r = ride([second(0), second(1)]), blob = (await gzipStream(r, { weightKg: 75, ftp: null, age: null }))!;
  const text = await new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).text();
  expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(rideStream(r, { weightKg: 75, ftp: null, age: null }))));
});
