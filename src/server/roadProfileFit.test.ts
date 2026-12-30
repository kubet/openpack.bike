import { expect, test } from "bun:test";
import { boundGrades, fitRoadProfile, ROAD_MAX_GRADE } from "./roadProfileFit";

test("a finished profile's walls come down to the road's bound, whatever step made them", () => {
  // A path every 4.5 m, flat, with a 7 m hump over 20 m (two passes' shared heights did this).
  const points = Array.from({ length: 60 }, (_, i) => ({ x: i * 4.5, z: 0 }));
  const heights = points.map((_, i) => i >= 20 && i <= 24 ? 7 * Math.sin((i - 20) / 4 * Math.PI) : 0);
  expect(boundGrades(points, heights, false)).toBeGreaterThan(0);
  for (let i = 1; i < heights.length; i++) expect(Math.abs(heights[i] - heights[i - 1]) / 4.5).toBeLessThanOrEqual(ROAD_MAX_GRADE + 1e-9);
  // A road already within it is left alone.
  const gentle = points.map((_, i) => i * .2);
  expect(boundGrades(points, gentle, false)).toBe(0);
});

test("a U-turn on a bridge crosses its river once: the deck clears it as one crossing does", () => {
  // Out over a 140 m bridge and a 120 m river, round at the bridge's far end and back: one run of
  // bridge points both ways. Counting both ways' water made it a large river's (6.7 m up, not 2.7).
  const pts = [...Array.from({ length: 116 }, (_, i) => ({ x: i * 4.5, z: 0 })), ...Array.from({ length: 116 }, (_, i) => ({ x: (115 - i) * 4.5, z: 4 }))].map(p => ({ ...p, bridge: p.x > 380 && p.x < 520, tunnel: false }));
  const heights = fitRoadProfile(pts, { closed: false, ground: () => 0, water: x => (x > 390 && x < 510 ? -.3 : undefined) });
  expect(Math.max(...heights)).toBeCloseTo(-.3 + 3, 9);
  for (let i = 1; i < pts.length; i++) expect(Math.abs(heights[i] - heights[i - 1]) / Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)).toBeLessThanOrEqual(.06 + 1e-9);
});

test("a loop that starts on a long bridge spans it whole", () => {
  // A loop starting half-way over a 450 m bridge (the seam's window all bridge), the elevation data
  // reading the river bed 10 m down under 360 m of water: split at the start, each half was anchored
  // on the other's unfitted bed and the deck dove under the water.
  const n = 1000, R = n * 4.5 / (2 * Math.PI), pts = Array.from({ length: n }, (_, i) => ({ x: Math.cos(2 * Math.PI * i / n) * R, z: Math.sin(2 * Math.PI * i / n) * R, bridge: i < 50 || i >= n - 50, tunnel: false }));
  const river = (x: number, z: number) => { const i = ((Math.round(Math.atan2(z, x) / (2 * Math.PI) * n) % n) + n) % n; return i < 40 || i >= n - 40; };
  const heights = fitRoadProfile(pts, { closed: true, ground: (x, z) => (river(x, z) ? -10 : 0), water: (x, z) => (river(x, z) ? -1 : undefined) });
  // One deck from bank to bank: never below its ends, 6 % ramps, 7 m over the river mid-way.
  for (let i = -50; i < 50; i++) expect(heights[(i + n) % n]).toBeGreaterThanOrEqual(-1e-9);
  for (let i = -50; i <= 50; i++) { const a = (i - 1 + n) % n, b = (i + n) % n; expect(Math.abs(heights[b] - heights[a]) / Math.hypot(pts[b].x - pts[a].x, pts[b].z - pts[a].z)).toBeLessThanOrEqual(.06 + 1e-9); }
  expect(heights[0]).toBeCloseTo(-1 + 7, 9);
});

test("two streams under one viaduct are two small crossings, not one large river", () => {
  // A 1 km viaduct over two 20 m streams 780 m apart (the review's repro): measured from the first
  // wet point to the farthest, across the dry floodplain, they made a large river (6.6 m up over each).
  const pts = Array.from({ length: 241 }, (_, i) => ({ x: i * 5, z: 0, bridge: i * 5 > 100 && i * 5 < 1100, tunnel: false }));
  const heights = fitRoadProfile(pts, { closed: false, ground: () => 0, water: x => ((x >= 200 && x <= 220) || (x >= 980 && x <= 1000) ? 0 : undefined) });
  expect(heights[42]).toBeCloseTo(3, 9); expect(heights[198]).toBeCloseTo(3, 9);
  expect(heights.reduce((climb, h, i) => climb + Math.max(0, h - (heights[i - 1] ?? h)), 0)).toBeCloseTo(6, 6);
});
