import { expect, test } from "bun:test";
import { CoachAdapter, hrMaxFor } from "./coachAdapter";
import { coachWorkout, type CoachStep } from "@shared/coachPlan";

const effort: CoachStep = { label: "Interval 1", duration: 180, from: 1.08, to: 1.08, work: true, hr: [.85, .92] };
const recover: CoachStep = { label: "Recover", duration: 120, from: .55, to: .55, rest: true, hr: [.6, .75] };
/** Rides `seconds` of a step at a heart rate and cadence (the maximum, 190, the rider's own unless
 *  `hrOwn` is false); the actions the coach takes. */
function ride(c: CoachAdapter, index: number, step: CoachStep, seconds: number, hr?: number, cadence?: number, hrOwn = true) {
  const out = [];
  for (let t = 0; t < seconds; t++) { const a = c.step({ dt: 1, index, step, left: seconds - t, hr, cadence, hrMax: 190, hrOwn }); if (a) out.push(a); }
  return out;
}

test("maximum heart rate from age (Tanaka), and a guess without one", () => {
  expect(hrMaxFor(40)).toBe(180);
  expect(hrMaxFor(null)).toBe(185);
});

test("a heart over the effort's band eases the session; one under it after the effort makes the next harder", () => {
  // 92 % of 190 is 175: at 180 bpm, eased after 15 s, then not again for 30 s.
  const c = new CoachAdapter();
  const over = ride(c, 1, effort, 60, 180, 90);
  expect(over.map(a => a.bias)).toEqual([-.05, -.05]);
  expect(over[0].note).toMatch(/Heart rate high/);
  // At 150 bpm (under 85 %, 161): no change during it; at the next step, 5 % harder.
  const low = new CoachAdapter();
  expect(ride(low, 1, effort, 180, 150, 90)).toEqual([]);
  expect(low.step({ dt: 1, index: 2, step: recover, left: 120, hr: 140, hrMax: 190, hrOwn: true })).toEqual({ bias: .05, note: "Heart rate stayed low · the next effort 5 % harder" });
});

test("a maximum guessed from age never makes a session harder: a heart under its band may be the top of the rider's", () => {
  // A guess of 190 over a real 165: 152 bpm is under 85 % of the guess and 92 % of the real one.
  const guessed = new CoachAdapter({ hrMax: 190 });
  for (let i = 1; i <= 7; i += 2) {
    ride(guessed, i, effort, 180, 152, 90, false);
    expect(ride(guessed, i + 1, recover, 120, 130, 90, false).filter(a => a.bias)).toEqual([]);
  }
  // Over its band it still eases, guess or not.
  expect(ride(new CoachAdapter(), 1, effort, 60, 180, 90, false)[0]?.bias).toBe(-.05);
});

test("legs bogging down ease it; without a heart, spinning well through an effort asks for a little more", () => {
  const c = new CoachAdapter();
  expect(ride(c, 1, effort, 20, undefined, 55)[0]).toEqual({ bias: -.05, note: "Legs bogging down · easing 5 %" });
  const spin = new CoachAdapter();
  ride(spin, 1, effort, 180, undefined, 92);
  expect(spin.step({ dt: 1, index: 2, step: recover, left: 120, hrMax: 190 })?.bias).toBe(.05);
});

test("a recovery runs on while the heart is still high, a minute at most", () => {
  const c = new CoachAdapter();
  const actions = [...ride(c, 2, recover, 120, 170), ...ride(c, 2, recover, 5, 170), ...ride(c, 2, recover, 5, 170)];
  expect(actions.filter(a => a.extend).map(a => a.extend)).toEqual([30, 30]);
  // A heart that came down: no more.
  const calm = new CoachAdapter();
  expect(ride(calm, 2, recover, 120, 130)).toEqual([]);
});

test("the recoveries of a session that runs until you stop are recoveries too, whatever their names", () => {
  const steps = coachWorkout("hard", 0).steps, setRecover = steps.find(s => /^Set 2 · Recover$/.test(s.label))!;
  expect(setRecover.rest).toBe(true);
  expect(steps.filter(s => /Recover|Easy/.test(s.label)).every(s => s.rest)).toBe(true);
  const c = new CoachAdapter();
  // (This helper doesn't add the 30 s, so the coach asks again a second later: as in the test above.)
  expect(ride(c, 2, setRecover, setRecover.duration, 170).filter(a => a.extend).length).toBeGreaterThan(0);
});

test("an effort skipped early tells nothing of the heart: the next isn't made harder", () => {
  // 10 s of a 3-minute interval with the heart still low, then on: no "5 % harder".
  const c = new CoachAdapter();
  ride(c, 1, effort, 10, 120);
  expect(ride(c, 2, recover, 5, 120).filter(a => a.bias)).toEqual([]);
  // Ridden through with the heart low, it is.
  const full = new CoachAdapter();
  ride(full, 1, effort, 180, 120);
  expect(ride(full, 2, recover, 1, 120)[0]?.bias).toBe(.05);
});
