import { expect, test } from "bun:test";
import { HeartRateHold } from "./heartRateHold";

// A simple heart: it heads toward 60 bpm + watts / 2.2 with a 40-second lag.
function ride(hold: HeartRateHold, target: number, seconds: number, hr0: number) {
  let hr = hr0, watts = hold.watts;
  for (let t = 0; t < seconds; t += .5) { watts = hold.step(hr, target, .5); hr += (60 + watts / 2.2 - hr) * .5 / 40; }
  return { hr, watts };
}
test("holds a heart rate: settles near the target without swinging past it by much", () => {
  const hold = new HeartRateHold(120);
  let peak = 0, hr = 100, watts = 120;
  for (let t = 0; t < 1200; t += .5) { watts = hold.step(hr, 135, .5); hr += (60 + watts / 2.2 - hr) * .5 / 40; peak = Math.max(peak, hr); }
  expect(Math.abs(hr - 135)).toBeLessThan(2);         // settled
  expect(watts).toBeGreaterThan(150); expect(watts).toBeLessThan(180); // (135 − 60) × 2.2 = 165 W
  expect(peak).toBeLessThan(141);                      // no big overshoot
});
test("comes down faster than it goes up; no heart rate holds the watts; bounds", () => {
  const up = new HeartRateHold(150), down = new HeartRateHold(150);
  up.step(115, 135, 10); down.step(155, 135, 10);
  expect(up.watts).toBe(155); expect(down.watts).toBe(140);
  expect(new HeartRateHold(150).step(undefined, 135, 30)).toBe(150);
  expect(new HeartRateHold(10).watts).toBe(50);
  expect(ride(new HeartRateHold(60), 180, 3000, 70).watts).toBeLessThanOrEqual(600);
});
