import { expect, test } from "bun:test";
import { climbCues, raceCues, spokenDistance, stepPower, targetTone, workoutCues } from "./cues";
import type { Climb } from "./climbAhead";

test("a workout beeps 3-2-1 and says the next step", () => {
  expect(workoutCues({ index: 0, left: 3.4 }, { index: 0, left: 2.9, watts: 200, duration: 300 }, false)).toEqual([{ beep: "tick" }]);
  expect(workoutCues({ index: 0, left: 3.4 }, { index: 0, left: .9, watts: 200, duration: 300 }, false)).toEqual([{ beep: "tick" }, { beep: "tick" }, { beep: "tick" }]);
  expect(workoutCues({ index: 0, left: .1 }, { index: 1, left: 299.9, watts: 250, duration: 300 }, false)).toEqual([{ beep: "go" }, { say: "5 minutes at 250 watts." }]);
  expect(workoutCues({ index: 1, left: .1 }, { index: 2, left: 59, watts: null, duration: 60 }, false)).toEqual([{ beep: "go" }, { say: "60 seconds free ride." }]);
  // A free block with its own words says them.
  expect(workoutCues({ index: 1, left: .1 }, { index: 2, left: 15, watts: null, duration: 15, message: "Sprint: all out, 15 seconds" }, false)).toEqual([{ beep: "go" }, { say: "Sprint: all out, 15 seconds." }]);
  expect(workoutCues({ index: 2, left: .1 }, null, true)[1]).toEqual({ say: "Workout done. Well ridden." });
});

test("a climb is announced at its foot and near its top, in the rider's units", () => {
  const climb: Climb = { startS: 1000, endS: 2400, length: 1400, gain: 112, grade: .08 };
  const on = (toGo: number) => ({ state: "on" as const, climb, toGo, gainToGo: 0, gradeToGo: .08, done: 0 });
  expect(climbCues({ state: "next", climb, in: 10 }, on(1400), "metric")).toEqual([{ say: "Climb. 1.4 kilometres at 8 percent." }]);
  expect(climbCues(on(210), on(190), "metric")).toEqual([{ say: "200 metres to the top." }]);
  expect(climbCues(on(170), on(150), "imperial")).toEqual([{ say: "550 feet to the top." }]);
  expect(climbCues(on(800), on(790), "metric")).toEqual([]);
  expect(spokenDistance(400, "imperial")).toBe("0.2 miles");
});

test("a race counts down, starts, and says your place", () => {
  expect(raceCues({ phase: "countdown", left: 10.2 }, { phase: "countdown", left: 9.9 })).toEqual([{ say: "Race starts in 10 seconds." }]);
  expect(raceCues({ phase: "countdown", left: 3.2 }, { phase: "countdown", left: 2.9 })).toEqual([{ beep: "tick" }]);
  expect(raceCues({ phase: "countdown", left: .2 }, { phase: "racing", left: 0 })).toEqual([{ beep: "go" }, { say: "Go!" }]);
  expect(raceCues({ phase: "racing", left: 0 }, { phase: "racing", left: 0, place: 2 })).toEqual([{ say: "You finished 2nd." }]);
  // A race of laps: the last one said as it begins, once.
  expect(raceCues({ phase: "racing", left: 0, lap: 4 }, { phase: "racing", left: 0, lap: 5, of: 5 })).toEqual([{ say: "Last lap." }]);
  expect(raceCues({ phase: "racing", left: 0, lap: 5 }, { phase: "racing", left: 0, lap: 5, of: 5 })).toEqual([]);
  expect(raceCues({ phase: "racing", left: 0, lap: 2 }, { phase: "racing", left: 0, lap: 3, of: 5 })).toEqual([]);
  // Finished but not placed in your category (the panel shows "–"): not given a place.
  expect(raceCues({ phase: "racing", left: 0 }, { phase: "racing", left: 0, place: 0 })).toEqual([{ say: "You finished, not placed." }]);
});

test("the ride's numbers as said, and the tone when chasing a target by ear", async () => {
  const { statusSpeech, targetTone } = await import("./cues");
  expect(statusSpeech({ power: 221.4, cadence: 88.2, hr: 141.6, grade: .043, speedMps: 8.3, distanceM: 12340, units: "metric" })).toBe("221 watts, 88 r p m, heart 142, up 4 percent, 30 k p h, 12.3 kilometres.");
  expect(statusSpeech({ power: 150, grade: -.02, speedMps: 11.2, distanceM: 1609.344 * 3, units: "imperial", target: { watts: 180, left: 125 } })).toBe("150 watts, down 2 percent, 25 miles an hour, 3 miles, target 180, 2 minutes left.");
  expect(statusSpeech({ power: 0, grade: .004, speedMps: 0, distanceM: 20, units: "metric", target: { watts: null, left: 40 } })).toBe("0 watts, flat, 0 k p h, 0 metres, free ride, 40 seconds left.");
  expect(targetTone(200, 180)).toBe("high"); expect(targetTone(160, 180)).toBe("low"); expect(targetTone(185, 180)).toBeNull(); expect(targetTone(100, null)).toBeNull();
});

test("a climb joined higher up isn't announced as if from its foot (nor is it on the screen); its top still is", () => {
  const climb: Climb = { startS: 1000, endS: 2500, length: 1500, gain: 90, grade: .06 };
  const at = (done: number) => ({ state: "on" as const, climb, toGo: climb.length * (1 - done), gainToGo: 0, gradeToGo: .06, done });
  expect(climbCues(null, at(.02), "metric")).toEqual([{ say: "Climb. 1.5 kilometres at 6 percent." }]);
  // Joined 300 m from the top (a rejoin, cues turned on there): not "1.5 kilometres" to come.
  expect(climbCues(null, at(.8), "metric")).toEqual([]);
  expect(climbCues(at(.86), at(.87), "metric")).toEqual([{ say: "200 metres to the top." }]);
});

test("lengths are said whole when they are whole, and 990 m is a kilometre", () => {
  expect(spokenDistance(12000, "metric")).toBe("12 kilometres");
  expect(spokenDistance(990, "metric")).toBe("1 kilometre");
  expect(spokenDistance(950, "metric")).toBe("950 metres");
  expect(spokenDistance(12340, "metric")).toBe("12.3 kilometres");
  expect(spokenDistance(1609.344, "imperial")).toBe("1 mile");
  expect(spokenDistance(1609.344 * 3, "imperial")).toBe("3 miles");
});

test("the chase tone judges this step's own last 3 s ridden: not the step before's, not a pause's", () => {
  const power = stepPower();
  // 30/30 s at 300 and 150 W ridden exactly on target, judged every 250 ms: never off.
  let off = 0;
  for (let t = 0; t < 300; t += .25) {
    const step = Math.floor(t / 30), watts = step % 2 ? 150 : 300, ridden = power(step, watts, false);
    if (ridden !== null && targetTone(ridden, watts)) off++;
  }
  expect(off).toBe(0);
  // Paused (power reads 0): nothing to judge, and the pause isn't in what comes after.
  for (let i = 0; i < 40; i++) expect(power(10, 0, true)).toBeNull();
  for (let i = 0; i < 11; i++) expect(power(10, 200, false)).toBeNull();
  expect(power(10, 200, false)).toBe(200);
});
