import { expect, test } from "bun:test";
import { ghostDistance, ghostPath, placeRide, rideClock, fileRide, ghostGap, pickGhost } from "./rideGhost";
import type { RideSample, RideTimerEvent } from "./world/fitExport";

const T0 = 1_700_000_000_000;
/** One sample a second while the clock runs, at `v` m/s, starting at station `s0` of a loop. */
function ride(seconds: number, v: number, s0: number, length: number, pauseAt?: number): { samples: RideSample[]; events: RideTimerEvent[] } {
  const samples: RideSample[] = [], events: RideTimerEvent[] = [{ t: T0, kind: "start" }];
  let t = T0, d = 0;
  for (let i = 0; i <= seconds; i++) {
    // A two-minute pause: the clock stops, no samples.
    if (i === pauseAt) { events.push({ t, kind: "stop" }); t += 120_000; events.push({ t, kind: "start" }); }
    samples.push({ t, d, alt: 0, v, s: (s0 + d) % length });
    t += 1000; d += v;
  }
  return { samples, events };
}

test("the ride clock runs between each start and its stop", () => {
  const events: RideTimerEvent[] = [{ t: T0, kind: "start" }, { t: T0 + 10_000, kind: "stop" }, { t: T0 + 70_000, kind: "start" }];
  expect(rideClock(events, T0 + 5000)).toBe(5);
  expect(rideClock(events, T0 + 40_000)).toBe(10);
  expect(rideClock(events, T0 + 75_000)).toBe(15);
});

test("the ghost runs on round the loop at the pace it was ridden, pauses not counted", () => {
  const { samples, events } = ride(100, 8, 950, 1000, 40), path = ghostPath(samples, events, 1000, true)!;
  expect(path.start).toBe(950);
  // Past the start line (station 950 + 100 m) it is 100 m on, not a lap back.
  expect(ghostDistance(path, 12.5)).toBeCloseTo(100, 5);
  // Across the pause: 60 s on its clock is 480 m, however long it stood.
  expect(ghostDistance(path, 60)).toBeCloseTo(480, 5);
  // Before it set off and after it finished: nowhere.
  expect(ghostDistance(path, -1)).toBeNull(); expect(ghostDistance(path, 101)).toBeNull();
});

test("a ride too short to race, or recorded without stations away from the start, gives no ghost", () => {
  expect(ghostPath(ride(10, 8, 0, 1000).samples, ride(10, 8, 0, 1000).events, 1000, true)).toBeNull();
  const old = ride(100, 8, 0, 1000).samples.map(({ s: _s, ...p }) => ({ ...p, d: p.d + 500 }));
  expect(ghostPath(old, ride(100, 8, 0, 1000).events, 1000, true)).toBeNull();
  // From the start line, its distance places it.
  const fresh = ride(100, 8, 0, 1000).samples.map(({ s: _s, ...p }) => p);
  expect(ghostDistance(ghostPath(fresh, ride(100, 8, 0, 1000).events, 1000, true)!, 50)).toBeCloseTo(400, 5);
});

test("a recorded ride is placed along the route in order, one pass of a street never taken for the other", async () => {
  const { placeRide } = await import("./rideGhost");
  // An out-and-back on one street, drawn as the route: 1 km east, then back west 3 m to the south.
  const route: number[] = [];
  for (let x = 0; x <= 1000; x += 10) route.push(x, 0);
  for (let x = 1000; x >= 0; x -= 10) route.push(x, 3);
  // Ridden at 8 m/s, a point every 5 s, the way out and back on the same line (as the GPS records it).
  const ride: number[] = [];
  for (let t = 0; t <= 250; t += 5) { const d = t * 8, x = d <= 1000 ? d : 2000 - d; ride.push(t, x, 0); }
  const path = placeRide(ride, (a, b) => ({ x: a, z: b }), route, 10, false)!;
  // On the way back, 1400 m in (x = 600), it is on the return leg (the 41st sample of it, station
  // 1410 at this sampling), not back at 600 m on the way out.
  const i = [...path.at].indexOf(175);
  expect(path.start).toBe(0); expect(path.dist[i]).toBeCloseTo(1410, 5);
  expect([...path.dist].every((d, k) => !k || d >= path.dist[k - 1] - 1)).toBe(true);
});

test("a ride file's ghost sets off with you: its ride to the start line isn't the race", () => {
  // A 5 km road east; the file rides 10 minutes to its start from 3 km south, then the road at 8 m/s.
  const route: number[] = []; for (let x = 0; x <= 5000; x += 10) route.push(x, 0);
  const ride: number[] = [];
  for (let t = 0; t < 600; t += 5) ride.push(t, 0, 3000 - t * 5);
  for (let t = 600; t <= 1225; t += 5) ride.push(t, (t - 600) * 8, 0);
  const p = placeRide(ride, (a, b) => ({ x: a, z: b }), route, 10, false)!;
  expect(p.at[0]).toBe(0);
  expect(ghostDistance(p, 60)).toBeGreaterThan(350);
});

test("a saved ride moved on the road (a race's grid) rides on by its distance, not the jump", () => {
  const T0 = 1.7e12, L = 4000, samples: RideSample[] = [], events: RideTimerEvent[] = [{ t: T0, kind: "start" }];
  for (let i = 0; i <= 120; i++) {
    const d = i * 8, s = i < 60 ? d : d + 400; // at 60 s the grid puts it 400 m up the road
    samples.push({ t: T0 + i * 1000, d, alt: 0, v: 8, s: s % L });
  }
  const g = ghostPath(samples, events, L, true)!;
  expect(ghostDistance(g, 60)! - ghostDistance(g, 59)!).toBeLessThan(20);
  expect(ghostDistance(g, 120)).toBeCloseTo(960, -1);
});

test("a ride file with a planner's made-up times is no ride to race, and says so", () => {
  // A point every 40-120 m, a second apart (a planned course); then a ride, 8 m a second.
  const t0 = Date.UTC(2026, 5, 1), at = (m: number, i: number) => ({ lat: 45 + m / 111195, lon: 19, time: t0 + i * 1000 });
  let along = 0; const course = Array.from({ length: 200 }, (_, i) => at(along += 40 + i * 37 % 80, i));
  expect(fileRide(course)).toBe("That file is a planned course: its times aren't a ride to race.");
  expect(Array.isArray(fileRide(Array.from({ length: 200 }, (_, i) => at(i * 8, i))))).toBe(true);
});

test("the race with the ghost: metres ahead laps and all, and the time gap where you are", () => {
  // Round a 1.4 km loop at 9 m/s, you at 7.5 m/s.
  const ghost = (mps: number) => ({ at: Float64Array.from({ length: 1201 }, (_, i) => i), dist: Float64Array.from({ length: 1201 }, (_, i) => i * mps), start: 0 });
  // 900 m ahead (on the road, 500 m behind round the loop): it rode where you are 100 s before you.
  expect(ghostGap(ghost(9), 600, 0, 4500, 1400, true)).toEqual({ m: 900, s: 100 });
  // 1350 m ahead: 150 s.
  expect(ghostGap(ghost(9), 900, 0, 6750, 1400, true)).toEqual({ m: 1350, s: 150 });
  // Behind at 7 m/s: it reaches where you are 42.9 s after you.
  const behind = ghostGap(ghost(7), 600, 0, 4500, 1400, true)!;
  expect(behind.m).toBe(-300);
  expect(behind.s!).toBeCloseTo(-42.86, 1);
  // A ghost whose ride ended short of where you are: metres, no time.
  expect(ghostGap(ghost(3), 600, 0, 4500, 1400, true)).toEqual({ m: -2700, s: null });
  // One that set off 500 m up the road, as it is drawn there: 500 m ahead at the start, not "wheel".
  expect(ghostGap({ ...ghost(9), start: 500 }, 10, 0, 90, 1400, true)).toEqual({ m: 500, s: null });
  // One that set off 30 m before the line, you 4 m past it: 34 m behind it set off, not a lap ahead.
  expect(ghostGap({ ...ghost(9), start: 1370 }, 10, 4, 80, 1400, true)!.m).toBeCloseTo(-24, 6);
});

test("a ride on the route at another length (within 1 %) races it stretched, not a lap off", () => {
  // Five laps at 10 m/s of a loop then `was` long; the route is `now` long (the 10 km one ended 450 m
  // short before; the 1 km one came out right only by its seam jumps, 19 m a lap).
  for (const [was, now] of [[10000, 10090], [1000, 1009]]) {
    const laps = 5, seconds = laps * was / 10, t0 = Date.UTC(2026, 5, 1, 8);
    const samples = Array.from({ length: seconds + 1 }, (_, i) => ({ t: t0 + i * 1000, d: 10 * i, alt: 0, v: 10, s: (10 * i) % was })) as RideSample[];
    const ghost = ghostPath(samples, [{ t: t0, kind: "start" }, { t: t0 + seconds * 1000, kind: "stop" }], now, true, was)!;
    // On the line after five laps of the route as it is.
    expect(ghost.start + ghostDistance(ghost, seconds)!).toBeCloseTo(laps * now, 3);
  }
});

test("the ghost chosen, or your last ride here: a file chosen on one route left the others without one", () => {
  const has = (last: boolean, best: boolean, recorded: boolean) => ({ last, best, recorded });
  expect(pickGhost("recorded", has(true, false, false))).toBe("last");
  expect(pickGhost("best", has(true, false, true))).toBe("last");
  expect(pickGhost("best", has(true, true, true))).toBe("best");
  expect(pickGhost("recorded", has(true, true, true))).toBe("recorded");
  expect(pickGhost("last", has(false, false, true))).toBe("recorded");
  expect(pickGhost("off", has(true, true, true))).toBeNull();
});
