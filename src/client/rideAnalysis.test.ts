import { expect, test } from "bun:test";
import { bestCurve, heldPeak, meanMax, moving, normalizedPower, overDistance, powerCurve, riddenRuns, rideLoad, trainingLoad, zoneSeconds } from "./rideAnalysis";
import type { RideSample } from "./world/fitExport";

/** A ride a second a sample: [seconds, watts] blocks; `pause` (s) before a block leaves a gap. */
function ride(blocks: { seconds: number; watts?: number; pause?: number; hr?: number }[]): RideSample[] {
  const out: RideSample[] = [];
  let t = 1_700_000_000_000, d = 0;
  for (const b of blocks) {
    t += (b.pause ?? 0) * 1000;
    for (let i = 0; i < b.seconds; i++) { out.push({ t, d, alt: 0, v: 9, ...(b.watts !== undefined ? { p: b.watts } : {}), ...(b.hr ? { hr: b.hr } : {}) }); t += 1000; d += 9; }
  }
  return out;
}

test("a pause splits the ride, and no best effort spans it", () => {
  const r = ride([{ seconds: 30, watts: 400 }, { seconds: 30, watts: 400, pause: 600 }]);
  expect(riddenRuns(r).map(run => run.length)).toEqual([30, 30]);
  const curve = powerCurve(r, [30, 60]);
  // 30 s at 400 W twice, but not a minute: the pause is between them.
  expect(curve).toEqual([{ seconds: 30, watts: 400, at: r[0].t }]);
});

test("the power curve: the best mean held for each duration, where it starts", () => {
  const r = ride([{ seconds: 600, watts: 200 }, { seconds: 60, watts: 400 }, { seconds: 300, watts: 150 }]);
  const at = Object.fromEntries(powerCurve(r).map(p => [p.seconds, p]));
  expect(at[1].watts).toBe(400); expect(at[60].watts).toBe(400); expect(at[60].at).toBe(r[600].t);
  // Five minutes: 4 at 200 W into the minute at 400 W beats the minute at 400 W into 150 W.
  expect(at[300].watts).toBeCloseTo(240, 9);
  expect(at[600].watts).toBeCloseTo((540 * 200 + 60 * 400) / 600, 9);
  expect(at[1800]).toBeUndefined();
  // A keyboard ride measured no power: no curve.
  expect(powerCurve(ride([{ seconds: 120 }]))).toEqual([]);
});

test("normalized power is the average for a steady ride and above it for a surging one; IF and TSS from FTP", () => {
  expect(normalizedPower(ride([{ seconds: 600, watts: 200 }]))).toBeCloseTo(200, 6);
  const surges = ride(Array.from({ length: 20 }, (_, i) => ({ seconds: 30, watts: i % 2 ? 300 : 100 })));
  expect(normalizedPower(surges)!).toBeGreaterThan(215);
  expect(normalizedPower(ride([{ seconds: 20, watts: 300 }]))).toBeNull();
  // An hour at FTP is IF 1, TSS 100.
  const hour = trainingLoad(250, 3600, 250);
  expect(hour.intensity).toBe(1); expect(hour.tss).toBeCloseTo(100, 9);
});

test("a ride's load counts its moving seconds of measured power only, as Ride Lab", () => {
  // Half an hour at FTP on the trainer, then half an hour on the keyboard (no measured power).
  const r = ride([{ seconds: 1800, watts: 200 }, { seconds: 1800 }]);
  const load = rideLoad(r, 200)!;
  expect(load.intensity).toBeCloseTo(1, 9); expect(load.tss).toBeCloseTo(50, 9);
  // A stop without pausing is no load either; a keyboard ride has none.
  const stopped = ride([{ seconds: 1800, watts: 200 }]).map((s, i) => i >= 900 && i < 1200 ? { ...s, v: 0, p: 0 } : s);
  expect(rideLoad(stopped, 200)!.tss).toBeCloseTo(1500 / 3600 * 100 * (normalizedPower(stopped)! / 200) ** 2, 9);
  expect(rideLoad(ride([{ seconds: 600 }]), 200)).toBeNull();
});

test("time in the power zones at an FTP, and the best curve over other rides", () => {
  const r = ride([{ seconds: 60, watts: 200 }, { seconds: 30, watts: 0 }, { seconds: 10, watts: 500 }]);
  // FTP 250: 200 W is tempo (80 %), coasting is recovery, 500 W (200 %) is sprint.
  expect(zoneSeconds(r, 250)).toEqual([30, 0, 60, 0, 0, 0, 10]);
  const a = powerCurve(ride([{ seconds: 60, watts: 300 }]), [5, 60]), b = powerCurve(ride([{ seconds: 5, watts: 700 }, { seconds: 55, watts: 100 }]), [5, 60]);
  expect(bestCurve([a, b]).map(p => [p.seconds, Math.round(p.watts)])).toEqual([[5, 700], [60, 300]]);
});

test("heart rate's mean and peak over the seconds it was measured; the graphs at most a few hundred points", () => {
  const r = ride([{ seconds: 100, watts: 200 }, { seconds: 100, watts: 200, hr: 150 }, { seconds: 100, watts: 200, hr: 170 }]);
  expect(meanMax(r, s => s.hr)).toEqual({ mean: 160, max: 170 });
  expect(meanMax(r, s => s.c)).toBeNull();
  const graph = overDistance(r, s => s.hr, 30);
  expect(graph.length).toBeLessThanOrEqual(30);
  expect(graph[0].v).toBeNull(); expect(graph.at(-1)!.v).toBe(170);
  expect(graph[1].d).toBeGreaterThan(graph[0].d);
});

// As the analysis has them: a stop without pausing (300 s braked to rest at 0 W) is in no zone and
// no heart-rate mean, and one reading's spike (a dry strap's 230 among 140s) is no peak.
test("a stop is in no zone and no heart-rate mean; a peak is held 5 s, not a spike", () => {
  const r = ride([{ seconds: 3600, watts: 200, hr: 140 }]).map((s, i) => i >= 1000 && i < 1300 ? { ...s, v: 0, p: 0, hr: 120 } : s);
  expect(zoneSeconds(r, 250)).toEqual([0, 0, 3300, 0, 0, 0, 0]);
  expect(meanMax(r, s => moving(s) ? s.hr : undefined)!.mean).toBe(140);
  r[2000] = { ...r[2000], hr: 230 };
  expect(heldPeak(r, s => s.hr)).toBe(140);
  for (let i = 2500; i < 2506; i++) r[i] = { ...r[i], hr: 175 };
  expect(heldPeak(r, s => s.hr)).toBe(175);
  expect(heldPeak(ride([{ seconds: 3, watts: 200, hr: 150 }]), s => s.hr)).toBe(150);
  expect(heldPeak(ride([{ seconds: 3, watts: 200 }]), s => s.hr)).toBeNull();
});

// Keyboard seconds carry no measured power: 20 min at 250 W on the meter, then 10 min on the
// keyboard, is NP 250 (it was 226, under the 250 W average) with no keyboard minute in zone 1.
test("keyboard seconds are neither 0 W in NP nor zone-1 seconds", () => {
  const r = ride([{ seconds: 1200, watts: 250 }, { seconds: 600 }]);
  expect(normalizedPower(r)).toBeCloseTo(250, 6);
  expect(zoneSeconds(r, 250).reduce((a, b) => a + b, 0)).toBe(1200);
});

test("NP is over the moving seconds: stopped without pausing, the ride's seconds are in no average", async () => {
  const { normalizedPower, moving } = await import("./rideAnalysis");
  const ride = (stop: boolean) => Array.from({ length: 1200 }, (_, i) => {
    const still = stop && i >= 600 && i < 720;
    return { t: i * 1000, d: i * 8, alt: 0, v: still ? .3 : 8, p: still ? 0 : 200 + (i % 60) };
  });
  // Two minutes stopped in the middle: the same NP as the ride without them (it fell with their zeros).
  expect(Math.abs(normalizedPower(ride(true))! - normalizedPower(ride(false))!)).toBeLessThan(2);
  expect(moving({ t: 0, d: 0, alt: 0, v: .3 } as never)).toBe(false);
  expect(moving({ t: 0, d: 0, alt: 0 } as never)).toBe(true);
});

test("the power zone of a moment: Coggan's seven, at the rider's FTP", async () => {
  const { powerZone } = await import("./rideAnalysis");
  expect([100, 140, 160, 200, 230, 280, 350].map(w => powerZone(w, 200))).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(powerZone(0, 250)).toBe(1);
  expect(powerZone(1000, 250)).toBe(7);
  // On a boundary, the zone below, as the account's Ride Lab has it: 55 % is recovery, 90 % tempo
  // (a sweet-spot block at 90 % read Z4 here and Z3 there).
  expect([110, 150, 180, 210, 240, 300].map(w => powerZone(w, 200))).toEqual([1, 2, 3, 4, 5, 6]);
});

test("the heart-rate zone of a moment: five, from 60, 70, 80 and 90 % of the rider's max", async () => {
  const { hrZone } = await import("./rideAnalysis");
  expect([100, 114, 133, 152, 171, 190].map(b => hrZone(b, 190))).toEqual([1, 2, 3, 4, 5, 5]);
  expect(hrZone(171, 190)).toBe(5); // 90 % exactly: the zone above
});
