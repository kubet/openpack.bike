import { expect, test } from "bun:test";
import { summarizeOutdoorRide } from "./outdoorRide";

test("an outdoor ride sums distance, moving time without the café stop, and climbing without GPS noise", () => {
  const t0 = Date.UTC(2026, 8, 20, 8), pts = [];
  // 20 minutes north at ~8 m/s climbing 100 m, with ±0.4 m altitude noise; then a 10-minute stop.
  for (let i = 0; i <= 1200; i++) pts.push({ lat: 45 + i * 8 / 111195, lon: 19, ele: 100 + i / 12 + (i % 2 ? .4 : -.4), time: t0 + i * 1000 });
  for (let i = 1; i <= 10; i++) pts.push({ lat: pts[1200].lat, lon: 19, ele: 200, time: t0 + (1200 + i * 60) * 1000 });
  const s = summarizeOutdoorRide(pts)!;
  expect(s.startedAt).toBe(t0);
  expect(Math.abs(s.distanceMeters - 9600)).toBeLessThan(30);
  expect(s.movingSeconds).toBe(1200);
  expect(Math.abs(s.climbMeters - 100)).toBeLessThan(6);
  expect(summarizeOutdoorRide([{ lat: 1, lon: 1 }])).toBeNull();
});
