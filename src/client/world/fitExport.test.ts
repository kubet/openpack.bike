import { describe, expect, test } from "bun:test";
import { encodeFitActivity, timerSeconds, type RideSample } from "./fitExport";
import { fitCrc, parseFit } from "./fitImport";

const T0 = Date.UTC(2026, 8, 29, 17, 0, 0);
function ride(geo: boolean) {
  const samples: RideSample[] = [];
  for (let i = 0; i < 120; i++) samples.push({ t: T0 + i * 1000, d: i * 8, alt: 80 + i * .5, v: 8, p: 210, c: 90, ...(i % 2 ? { hr: 150 } : {}), ...(geo ? { lat: 45.25 + i * 1e-4, lon: 19.84 } : {}) });
  return { samples, events: [{ t: T0, kind: "start" as const }], totals: { distance: 952, time: 119, climb: 60, energy: 119 * 210, maxSpeed: 8 } };
}

describe("FIT activity export", () => {
  test("writes a valid file whose track reads back", () => {
    const bytes = encodeFitActivity(ride(true)), view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe(".FIT");
    expect(view.getUint16(12, true)).toBe(fitCrc(bytes, 0, 12));
    expect(view.getUint32(4, true)).toBe(bytes.length - 16);
    const points = parseFit(bytes.buffer as ArrayBuffer);
    expect(points).toHaveLength(120);
    expect(points[0].lat).toBeCloseTo(45.25, 6);
    expect(points[119].lat).toBeCloseTo(45.2619, 6);
    // FIT altitude resolves 0.2 m.
    expect(Math.abs(points[119].ele! - 139.5)).toBeLessThanOrEqual(.2);
    expect(points[0].time).toBe(T0);
  });

  test("a route off the real map has no positions but still exports", () => {
    const bytes = encodeFitActivity(ride(false));
    expect(() => parseFit(bytes.buffer as ArrayBuffer)).toThrow(/no usable GPS/);
    expect(bytes.length).toBeGreaterThan(120 * 15);
  });

  test("calories as the ride estimated them (calories.ts), none without", () => {
    const has = (bytes: Uint8Array, lo: number, hi: number) => bytes.some((b, i) => b === lo && bytes[i + 1] === hi);
    const counted = ride(true); (counted.totals as { kcal?: number }).kcal = 1234;
    expect(has(encodeFitActivity(counted), 0xd2, 0x04)).toBe(true); // 1234 kcal, little-endian
    expect(has(encodeFitActivity(ride(true)), 0xd2, 0x04)).toBe(false);
  });

  test("power only when measured", () => {
    const keyboard = ride(true);
    for (const s of keyboard.samples) delete s.p;
    const withPower = encodeFitActivity(ride(true)), without = encodeFitActivity(keyboard);
    // Each record loses its two power bytes' worth of meaning: written as the invalid 0xFFFF.
    const invalidPower = (bytes: Uint8Array) => { let n = 0; for (let i = 0; i + 1 < bytes.length; i++) if (bytes[i] === 0xff && bytes[i + 1] === 0xff) n++; return n; };
    expect(invalidPower(without)).toBeGreaterThan(invalidPower(withPower) + 100);
    expect(parseFit(without.buffer as ArrayBuffer)).toHaveLength(120);
  });

  test("refuses an empty ride", () => {
    expect(() => encodeFitActivity({ samples: [], events: [], totals: { distance: 0, time: 0, climb: 0, energy: 0, maxSpeed: 0 } })).toThrow();
  });

  test("the ride clock leaves out pauses", () => {
    const events = [{ t: 0, kind: "start" as const }, { t: 60000, kind: "stop" as const }, { t: 90000, kind: "start" as const }];
    expect(timerSeconds(events, 120000)).toBe(90);
    expect(timerSeconds([...events, { t: 100000, kind: "stop" as const }], 120000)).toBe(70);
  });
});

/** A FIT's session fields (global 18), by field number: little-endian unsigned values. */
function sessionFields(bytes: Uint8Array): Map<number, number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset), end = bytes[0] + view.getUint32(4, true), defs = new Map<number, { global: number; fields: [number, number][] }>(), out = new Map<number, number>();
  for (let i = bytes[0]; i < end;) {
    const head = bytes[i++];
    if (head & 0x40) {
      const n = bytes[i + 4], fields: [number, number][] = [];
      for (let k = 0; k < n; k++) fields.push([bytes[i + 5 + 3 * k], bytes[i + 6 + 3 * k]]);
      defs.set(head & 0x0f, { global: view.getUint16(i + 2, true), fields }); i += 5 + 3 * n; continue;
    }
    const def = defs.get(head & (head & 0x80 ? 0x60 : 0x0f) >> (head & 0x80 ? 5 : 0))!;
    for (const [num, size] of def.fields) {
      if (def.global === 18) out.set(num, size === 1 ? bytes[i] : size === 2 ? view.getUint16(i, true) : view.getUint32(i, true));
      i += size;
    }
  }
  return out;
}

test("a ride's FIT reports heart rate as the ride page does: the moving seconds' mean, the highest held 5 s", () => {
  const samples: RideSample[] = [];
  // An hour at 150 bpm, a 5-minute stop at 95 in it, and a dry strap's 2 s at 220.
  for (let i = 0; i < 3600; i++) {
    const stopped = i >= 1800 && i < 2100;
    samples.push({ t: T0 + i * 1000, d: i * 9, alt: 80, v: stopped ? 0 : 9, p: stopped ? 0 : 180, hr: stopped ? 95 : i === 900 || i === 901 ? 220 : 150 });
  }
  const totals = { distance: 3600 * 9, time: 3300, climb: 0, energy: 3300 * 180, maxSpeed: 9 };
  const session = sessionFields(encodeFitActivity({ samples, events: [{ t: T0, kind: "start" }], totals }));
  expect(session.get(16)).toBe(150); // average heart rate
  expect(session.get(17)).toBe(150); // maximum heart rate
  // Heart rate only while stopped: the page shows none, nor does the file (0xFF: invalid).
  const still = samples.map(s => s.v ? { ...s, hr: undefined } : s);
  const none = sessionFields(encodeFitActivity({ samples: still, events: [{ t: T0, kind: "start" }], totals }));
  expect([none.get(16), none.get(17)]).toEqual([0xff, 0xff]);
});

test("a ride's FIT reports the work and average power of its measured seconds: the keyboard's game watts don't go to Strava", () => {
  const samples: RideSample[] = [];
  // 10 min at 200 W on a trainer, then 3 min on the keyboard (300 W of game watts, no measured power).
  for (let i = 0; i < 780; i++) samples.push({ t: T0 + i * 1000, d: i * 8, alt: 80, v: 8, ...(i < 600 ? { p: 200 } : { sp: 300 }) });
  const totals = { distance: 780 * 8, time: 780, climb: 0, energy: 600 * 200 + 180 * 300, maxSpeed: 8 };
  const session = sessionFields(encodeFitActivity({ samples, events: [{ t: T0, kind: "start" }], totals }));
  expect(session.get(48)).toBe(600 * 200); // total work (J)
  expect(session.get(20)).toBe(200); // average power (W)
});
