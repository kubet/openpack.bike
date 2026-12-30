import { expect, test } from "bun:test";
import type { Workout } from "@shared/workout";
import { legsHoldTarget, workoutCue } from "./workoutCue";

// Easy 2:00 at 55 %, hard 3:00 at 110 %, easy 2:00: at FTP 230, 127 W then 253 W then 127 W.
const w = { name: "t", description: "", steps: [{ duration: 120, from: .55, to: .55 }, { duration: 180, from: 1.1, to: 1.1 }, { duration: 120, from: .55, to: .55 }] } as unknown as Workout;
const cue = (t: number, power = 0, offFor = 0, legs = false, more = {}) => workoutCue(w, t, 230, 1, { power, offFor, legsHold: legs, ...more });

test("the next step is announced from 10 s out, then counted down, then begun in big words", () => {
  expect(cue(60)).toBeNull();
  expect(cue(111)).toEqual({ big: "253 W next", small: "in 9 s · for 3:00", tone: "go" });
  expect(cue(117.5)).toEqual({ big: "3", small: "next 253 W", tone: "count" });
  expect(cue(119.5)?.big).toBe("1");
  expect(cue(121)).toEqual({ big: "Go · 253 W", small: "for 3:00", tone: "go" });
  expect(cue(126)).toBeNull();
  expect(cue(292)?.big).toBe("Easy next · 127 W");
  expect(cue(301)).toEqual({ big: "Recover · 127 W", small: "for 2:00", tone: "easy" });
  // Halfway through the 3-minute block, for 3 s.
  expect(cue(211)).toEqual({ big: "Halfway", small: "1:29 left · hold 253 W", tone: "mid" });
  expect(cue(214)).toBeNull();
});

test("off target for a while is said only where the rider's legs hold it", () => {
  expect(cue(200, 180, 9, true)).toEqual({ big: "Push ↑ 253 W", small: "you're at 180 W · 73 W under", tone: "off" });
  expect(cue(200, 300, 9, true)?.big).toBe("Ease off ↓ 253 W");
  expect(cue(200, 180, 9, false)).toBeNull();
  expect(cue(200, 180, 5, true)).toBeNull();
  expect(cue(200, 240, 20, true)).toBeNull();
});

test("from the rider's own heart and legs: a heart over its band, a cadence bogging down in an effort", () => {
  expect(cue(200, 253, 0, false, { hr: 186, hrBand: [165, 182], hrHighFor: 9 })).toEqual({ big: "Heart high · 186 bpm", small: "aim 165–182: steady, don't push", tone: "off" });
  expect(cue(200, 253, 0, false, { hr: 186, hrBand: [165, 182], hrHighFor: 5 })).toBeNull();
  expect(cue(200, 253, 0, false, { cadence: 66, lowCadenceFor: 7 })).toEqual({ big: "Spin up · 90 rpm", small: "you're at 66 rpm", tone: "off" });
  // Not in recovery (an easy spin at a low cadence is fine).
  expect(cue(60, 127, 0, false, { cadence: 66, lowCadenceFor: 7 })).toBeNull();
});

test("around a sprint ridden free: its own words big, only the last 3 s counted, a recovery after it", async () => {
  const { builtIn, stepStart } = await import("@shared/workout");
  const sprints = builtIn("sprints-8x15")!, i = sprints.steps.findIndex(s => s.free), from = stepStart(sprints, i), c = (t: number) => workoutCue(sprints, t, 250, 1, { power: 0, offFor: 0, legsHold: false });
  expect(c(from + 1)).toEqual({ big: "Sprint: all out, 15 seconds", small: "for 0:15", tone: "info" });
  // In the sprint, no "next" words over it; its last 3 s counted.
  expect(c(from + 7)?.big).toBe("Sprint: all out, 15 seconds");
  expect(c(from + 11)).toBeNull();
  expect(c(from + 13)).toEqual({ big: "2", small: "then 125 W", tone: "count" });
  // After it: a recovery, not a go.
  expect(c(from + 16)).toEqual({ big: "Recover · 125 W", small: "for 3:45", tone: "easy" });
  // Before it: what it is for.
  expect(c(from - 8)).toEqual({ big: "Ride free next", small: "in 8 s · Sprint: all out, 15 seconds", tone: "easy" });
});

test("a new cadence at the same watts is said (spin-ups)", async () => {
  const { builtIn, stepStart } = await import("@shared/workout");
  const spin = builtIn("endurance-spinups")!, i = spin.steps.findIndex(s => s.cadence), from = stepStart(spin, i), c = (t: number) => workoutCue(spin, t, 250, 1, { power: 0, offFor: 0, legsHold: false });
  expect(c(from - 8)).toEqual({ big: "110 rpm next", small: "in 8 s · for 1:00", tone: "go" });
  expect(c(from + 1)).toEqual({ big: "Spin · 110 rpm", small: "for 1:00", tone: "go" });
});

// Torque work (10 × 1 min at FTP, 50 rpm): the slow legs are its point. "Spin up" at 50 rpm told the
// rider to undo it; spinning it at 90 went unsaid.
test("a step held to a slow cadence says so, warns only away from its own cadence, and when spun past it", async () => {
  const { builtIn, stepStart } = await import("@shared/workout");
  const t = builtIn("torque-10x1")!, at = stepStart(t, 1), torque = (s: number, more = {}) => workoutCue(t, at + s, 230, 1, { power: 230, offFor: 0, legsHold: false, ...more });
  // The workout as it ships: each block begins with its watts and its cadence (the cadence's own
  // "Torque" line only when the watts stay the same).
  expect(torque(1)).toEqual({ big: "Go · 230 W", small: "for 1:00 · 50 rpm", tone: "go" });
  expect(torque(-9)).toEqual({ big: "230 W next", small: "in 9 s · for 1:00 · 50 rpm", tone: "go" });
  expect(torque(61)?.small).toBe("for 2:00");
  expect(workoutCue({ ...t, steps: [{ duration: 60, from: 1, to: 1 }, ...t.steps.slice(1)] }, 61, 230, 1, { power: 230, offFor: 0, legsHold: false })?.big).toBe("Torque · 50 rpm");
  expect(torque(30, { cadence: 50, lowCadenceFor: 20 })).toBeNull();
  expect(torque(30, { cadence: 36, lowCadenceFor: 7 })).toEqual({ big: "Spin up · 50 rpm", small: "you're at 36 rpm", tone: "off" });
  expect(torque(30, { cadence: 88, highCadenceFor: 7 })).toEqual({ big: "Slower · 50 rpm", small: "you're at 88 rpm", tone: "off" });
  expect(torque(30, { cadence: 60, highCadenceFor: 7 })).toBeNull();
});

test("bogging down is under 75 rpm, or under a slow step's own cadence: a spin-up's 105 ridden at 90 isn't", async () => {
  const { lowRpm } = await import("./workoutCue");
  expect([lowRpm({}), lowRpm({ cadence: 105 }), lowRpm({ cadence: 50 })]).toEqual([75, 75, 40]);
});

test("only legs on a trainer outside ERG are told to push or ease: not ERG's, nor the keyboard's or the phone's", () => {
  expect(legsHoldTarget("chase", "trainer")).toBe(true);
  expect(legsHoldTarget("erg", "trainer")).toBe(false);
  expect(legsHoldTarget("chase", "keyboard")).toBe(false);
});
