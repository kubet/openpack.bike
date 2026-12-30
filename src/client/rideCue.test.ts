import { expect, test } from "bun:test";
import { atFoot, bestCue, climbCue, climbPace, ftpLegs, holds, lowCue, markCrossed, markCue, recentWatts, timeAhead, type Legs } from "./rideCue";
import { bestBars, endedBests, sayBests, type PowerBest } from "./powerBests";
import type { RideSample } from "./world/fitExport";
import { KEYBOARD_RIDER_KG, riderCdA, systemMass } from "@shared/bikes";
import { TICK_DT } from "@shared/protocol";
import { routeEnvironmentSamples } from "@shared/routeCurve";
import { loadMap } from "../server/mapLoader";
import { Room } from "../server/room";

const legs: Legs = { cp: 260, wPrime: 20_000, pmax: 1000, recovery: 1, from: "model" };

test("a climb's pace stays under the rider's own model (Morton's τ counted), a FTP-only rider's W′ scaled to them", () => {
  // CP 250, W′ 30 kJ, sprint 900 W (τ 46 s), 1 km at 5 %: the model's all-out for the time it takes is the most.
  const m: Legs = { cp: 250, wPrime: 30_000, pmax: 900, from: "model" }, at = climbPace({ length: 1000, grade: .05 }, m, 83, .32);
  expect(at.watts).toBeLessThanOrEqual(250 + 30_000 / (Math.max(120, at.seconds) + 30_000 / 650));
  // A 120 W rider up 400 m at 10 %: under 1.6 × their FTP, not twice it.
  const low = climbPace({ length: 400, grade: .1 }, ftpLegs(120), 68, .3);
  expect(low.watts / 120).toBeLessThan(1.6);
  expect(ftpLegs(250)).toMatchObject({ wPrime: 20_000, pmax: 750 });
});

test("a climb's pace is what holds to its top, a little under: long climbs near CP, short ones above", () => {
  const long = climbPace({ length: 10_000, grade: .07 }, legs, 83, .32), short = climbPace({ length: 800, grade: .06 }, legs, 83, .32);
  expect(long.seconds).toBeGreaterThan(1800);
  expect(long.watts).toBeGreaterThan(240); expect(long.watts).toBeLessThan(265);
  expect(short.watts).toBeGreaterThan(long.watts);
  // Ridden at it, the time it takes is what that power holds for.
  expect(short.watts).toBeLessThanOrEqual(holds(legs, short.seconds));
});

test("a climb is said riding onto it near its foot, each time round; not joined higher up, not twice", () => {
  const c = { startS: 1000, endS: 3000, length: 2000, gain: 120, grade: .06 };
  const on = (s: number) => ({ state: "on" as const, climb: c, toGo: c.endS - s, gainToGo: 0, gradeToGo: 0, done: (s - c.startS) / c.length });
  expect(atFoot(on(1010), null)).toBe(true);
  expect(atFoot(on(1030), c.startS)).toBe(false);
  expect(atFoot(on(1500), null)).toBe(false);
  expect(atFoot({ state: "next", climb: c, in: 100 }, null)).toBe(false);
  // The next lap: off it a while ago, on it again.
  expect(atFoot(on(1005), null)).toBe(true);
});

test("the words: a climb with the rider's numbers, without them its height; W′ low with where it comes back", () => {
  const c = { startS: 0, endS: 2100, length: 2100, gain: 126, grade: .06 };
  expect(climbCue(c, legs, 83, .32, "metric")).toMatchObject({ big: "Climb · 2.1 km · 6 %" });
  expect(climbCue(c, legs, 83, .32, "metric").small).toMatch(/^about \d+ min · \d+ W holds to the top$/);
  expect(climbCue(c, null, 83, .32, "metric").small).toBe("126 m up");
  expect(climbCue(c, null, 83, .32, "imperial").big).toBe("Climb · 1.3 mi · 6 %");
  expect(lowCue(4000, legs)).toEqual({ big: "W′ 20 % left", small: "ease under 260 W and it comes back", tone: "easy" });
});

/** A ride a second a sample from t0 (ms): `blocks` of [seconds, watts]. */
const ride = (blocks: [number, number][], t0 = 0) => {
  const samples: RideSample[] = [];
  let t = 0;
  for (const [n, w] of blocks) for (let i = 0; i < n; i++) samples.push({ t: t0 + (t++) * 1000, d: t * 9, alt: 0, p: w } as RideSample);
  return { samples };
};

test("a best said once its effort is over (not while it goes on), against the summary's bars", () => {
  const usual = ride([[600, 200], [300, 300], [1200, 250]]), bars = bestBars([usual, usual, usual]);
  // 5 min at 330 W, then easy: over, said; still riding it, not.
  const going = ride([[300, 200], [300, 330]]), over = ride([[300, 200], [300, 330], [20, 150]]);
  expect(endedBests(going, bars)).toEqual([]);
  const said = endedBests(over, bars);
  expect(said.map(b => [b.seconds, b.watts, b.by])).toEqual([[300, 330, 30], [60, 330, 30]]);
  expect(bestCue(said)).toEqual({ big: "New bests", small: "5 min 330 W (+30) · 1 min 330 W (+30)", tone: "go" });
  expect(bestCue(said.slice(0, 1))).toEqual({ big: "New best · 5 min", small: "330 W, 30 W over your old", tone: "go" });
  // Said, the bar is it: the same effort isn't said again; a better one is.
  for (const b of said) bars.set(b.seconds, b.watts);
  expect(endedBests(over, bars)).toEqual([]);
  // Too few earlier rides: nothing.
  expect(endedBests(over, bestBars([usual]))).toEqual([]);
});

test("a long lap's quarters, said riding through them (not on a new lap or a jump), with about how long at recent power", () => {
  expect(markCrossed(.249, .251)).toBe(.25);
  expect(markCrossed(.4995, .5)).toBe(.5);
  expect(markCrossed(.30, .31)).toBeNull();
  expect(markCrossed(.99, .01)).toBeNull();          // the next lap
  expect(markCrossed(.10, .40)).toBeNull();          // a jump, not ridden
  // 10 km flat at 200 W, 83 kg: about 20 minutes; more power, less time.
  const flat = Array(100).fill(0), still = Array(100).fill(0);
  const t200 = timeAhead(flat, still, 100, 200, 83, .32);
  expect(t200).toBeGreaterThan(900); expect(t200).toBeLessThan(1500);
  expect(timeAhead(flat, still, 100, 260, 83, .32)).toBeLessThan(t200);
  // The last 20 minutes' power, from 5 minutes of them.
  const at = (n: number, w: number) => Array.from({ length: n }, (_, i) => ({ t: i * 1000, sp: w }));
  expect(recentWatts(at(299, 200))).toBeNull();
  expect(recentWatts([...at(3000, 100), ...at(1200, 200).map(x => ({ ...x, t: x.t + 3_000_000 }))])).toBeCloseTo(200, 0);
  expect(markCue(.5, 83_400, 10_500, "metric")).toEqual({ big: "Halfway · 83 km to go", small: "about 2 h 55 min at your recent power", tone: "info" });
  expect(markCue(.25, 120_000, null, "imperial").big).toBe("A quarter done · 75 mi to go");
});

// Tour of the Peaks from its quarter, on the keyboard and alone: the room takes 4 h 03 whatever weight
// was set; the cue said 4 h 28 to a rider who set 95 kg and 3 h 44 to one who set 60. The ride moves
// the keyboard rider's weight on the keyboard (rideEngine: liveRef.rideWeightKg), and the cue takes it.
test("a long lap's time to go on the keyboard is at the keyboard rider's weight, as the room moves it, whatever weight was set", async () => {
  const map = await loadMap("tour_of_the_peaks"), quarter = map.length / 4;
  // The cue's road ahead (RideCue toGo).
  const road = routeEnvironmentSamples(map), step = map.length / road.grades.length, from = Math.floor(quarter / step);
  const cue = (watts: number, kg: number) => timeAhead(road.grades.slice(from), road.headwinds.slice(from), step, watts, systemMass(kg), riderCdA(kg));
  for (const set of [60, 95]) {
    const room = new Room(map) as unknown as { add: Room["add"]; integrate(r: unknown): void };
    const r = room.add({ data: { id: "kb" }, send() {} } as unknown as Parameters<Room["add"]>[0], "KB", undefined, undefined, undefined, undefined, set);
    r.brake = 0; r.pedal = 1;
    let t = 0, atQuarter = 0;
    while (r.lap < 1) { r.inputAt = Date.now(); room.integrate(r); t += TICK_DT; if (!atQuarter && r.s >= quarter) atQuarter = t; }
    const left = t - atQuarter;
    expect(Math.abs(cue(r.power, KEYBOARD_RIDER_KG) / left - 1)).toBeLessThan(.02);
    // At the weight set it was 8-10 % off.
    expect(Math.abs(cue(r.power, set) / left - 1)).toBeGreaterThan(.05);
  }
});

test("a best said once, not again as its window takes in the harder riding after it, watt by watt", () => {
  // A review's ride: warm-up at 150 W, 3 minutes at 400, then 220 W; checked every 5 s as the cue does.
  const usual = ride([[600, 200], [300, 300], [1200, 250]]), bars = bestBars([usual, usual, usual]), said = new Map<number, PowerBest>();
  const all = ride([[300, 150], [180, 400], [400, 220]]).samples, cues: string[] = [];
  for (let n = 485; n <= all.length; n += 5) {
    const say = sayBests(endedBests({ samples: all.slice(0, n) }, bars), bars, said);
    if (say.length) cues.push(bestCue(say).big);
  }
  // Its minute, then its 5 minutes once that beat the bar (306 W): not the 5 minutes again at 307,
  // 308 ... 328 W as 220 W seconds replace the warm-up's in its window.
  expect(cues).toEqual(["New best · 1 min", "New best · 5 min"]);
  // Another effort later, apart from the first: said.
  const more = [...all, ...ride([[300, 150], [180, 450], [60, 150]], all.at(-1)!.t + 1000).samples];
  expect(sayBests(endedBests({ samples: more }, bars), bars, said).map(b => b.seconds)).toContain(60);
});
