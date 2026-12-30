import { expect, test } from "bun:test";
import { recordedRide, validRecordedRide } from "./recordedRide";

const T0 = Date.UTC(2026, 8, 28, 7);
/** One point a second heading north, with a 20-minute stop (the device paused) after `stopAt` s. */
const points = (seconds: number, stopAt = Infinity) => Array.from({ length: seconds }, (_, i) => ({ lat: 45 + i * 1e-4, lon: 19, time: T0 + (i + (i > stopAt ? 1200 : 0)) * 1000 }));

test("a recorded ride keeps a point every five seconds of riding; a paused stop does not count", () => {
  const ride = recordedRide(points(300, 100))!;
  expect(ride.length / 3).toBe(60);
  // Past the stop the clock runs on from where it paused (one second for the gap), not 20 minutes later.
  const clocks = ride.filter((_, i) => i % 3 === 0);
  expect(Math.max(...clocks)).toBeLessThan(300);
  expect(clocks.every((t, i) => !i || t > clocks[i - 1])).toBe(true);
});

test("a file without times, or too short a ride, has nothing to race", () => {
  expect(recordedRide(points(300).map(({ time: _t, ...p }) => p))).toBeNull();
  expect(recordedRide(points(20))).toBeNull();
});

test("an uploaded route's ride is checked", () => {
  const ride = recordedRide(points(300))!;
  expect(validRecordedRide(ride)).toEqual(ride);
  expect(validRecordedRide(ride.slice(0, -1))).toBeUndefined();
  const backwards = ride.slice(); backwards[3] = 1e9;
  expect(validRecordedRide(backwards)).toBeUndefined();
  expect(validRecordedRide("x")).toBeUndefined();
});

test("a gap ridden through counts whole: a device logging every 15 s, a tunnel; a stop the device paused through counts a second", () => {
  // 8 m/s north, a point every 15 s (120 m), then a 90 s tunnel (720 m), then a 60 s pause on the spot.
  const t0 = Date.UTC(2026, 5, 1, 8), at = (m: number, s: number) => ({ lat: 45 + m / 111195, lon: 19, time: t0 + s * 1000 });
  const points = Array.from({ length: 20 }, (_, i) => at(i * 120, i * 15));
  points.push(at(19 * 120 + 720, 19 * 15 + 90), at(19 * 120 + 720, 19 * 15 + 150), ...Array.from({ length: 12 }, (_, i) => at(19 * 120 + 720 + (i + 1) * 40, 19 * 15 + 150 + (i + 1) * 5)));
  const ride = recordedRide(points)!, seconds = ride.at(-3)!;
  // Ridden: 19 × 15 + 90 + 12 × 5 = 435 s; paused: 60 s, one counted.
  expect(seconds).toBe(436);
});
