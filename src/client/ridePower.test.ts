import { expect, test } from "bun:test";
import { ridePower } from "./ridePower";

test("a measured ride's average power is its measured seconds' alone; other rides' all of it, called what it was", () => {
  // 93 % on the trainer at 190 W, 3 min on the keyboard at 300 W: 190 W measured (it said 198).
  const ride = { time: 2700, energy: 2520 * 190 + 180 * 300, measuredTime: 2520, measuredEnergy: 2520 * 190 };
  expect(ridePower(ride, false)).toEqual({ kind: "measured", watts: 190, joules: 2520 * 190 });
  // Half on the keyboard: mixed, the whole.
  expect(ridePower({ time: 2000, energy: 400_000, measuredTime: 1000, measuredEnergy: 200_000 }, false).kind).toBe("mixed");
  // None measured: the keyboard's, or a basic trainer's estimate.
  expect(ridePower({ time: 600, energy: 120_000, measuredTime: 0, measuredEnergy: 0 }, false)).toEqual({ kind: "keyboard", watts: 200, joules: 120_000 });
  expect(ridePower({ time: 600, energy: 120_000, measuredTime: 0, measuredEnergy: 0 }, true).kind).toBe("estimated");
  // A ride saved before the counts were kept: as it was said.
  expect(ridePower({ time: 600, energy: 120_000 }, false)).toEqual({ kind: "measured", watts: 200, joules: 120_000 });
});

test("seconds with the power signal lost are no power at all: a ride measured but for them is measured", () => {
  // 30 min on the trainer at 200 W, then 5 rolling with the signal lost (its fade counted as the ride's).
  const ride = { time: 2100, energy: 1800 * 200 + 300 * 20, measuredTime: 1800, measuredEnergy: 1800 * 200, unpoweredTime: 300 };
  expect(ridePower(ride, false)).toEqual({ kind: "measured", watts: 200, joules: 1800 * 200 });
});

test("a ride is measured on 90 % of its pedalled seconds, as the verdict beneath the summary and the account judge it", () => {
  // 30 min on the trainer at 200 W, then the keyboard for a 4 min descent rolled without a key: all
  // of its riding measured (it said "Mixed power 176 W" over "✓ Honest numbers: measured power").
  const rolled = { time: 2040, energy: 1800 * 200, measuredTime: 1800, measuredEnergy: 1800 * 200, unpoweredTime: 0, pedalledTime: 1800, trainerPedalledTime: 1800 };
  expect(ridePower(rolled, false)).toEqual({ kind: "measured", watts: 200, joules: 1800 * 200 });
  // 40 min on the trainer at 220 W, 15 coasting on it, 5 on the keyboard at 150 W: 89 % of its
  // riding on the trainer, mixed (it said "Avg power 160 W" over "Partly keyboard power").
  const pushed = { time: 3600, energy: 2400 * 220 + 300 * 150, measuredTime: 3300, measuredEnergy: 2400 * 220, unpoweredTime: 0, pedalledTime: 2700, trainerPedalledTime: 2400 };
  expect(ridePower(pushed, false)).toEqual({ kind: "mixed", watts: (2400 * 220 + 300 * 150) / 3600, joules: 2400 * 220 + 300 * 150 });
});
