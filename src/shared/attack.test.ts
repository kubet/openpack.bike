import { expect, test } from "bun:test";
import { keyboardAttack, ATTACK_MULTIPLIER, RESERVE_J } from "./attack";

test("an attack surges above threshold until the reserve runs out, then fades", () => {
  let reserve = RESERVE_J, seconds = 0, first = 0;
  for (; seconds < 200; seconds += .05) {
    const step = keyboardAttack(1, true, 220, reserve, .05);
    if (!first) first = step.power;
    reserve = step.reserve;
    if (step.power < 230) break;
  }
  expect(first).toBeCloseTo(220 * ATTACK_MULTIPLIER, 3);
  expect(seconds).toBeGreaterThan(50);
  expect(seconds).toBeLessThan(120);
  // Empty reserve: threshold power remains.
  expect(keyboardAttack(1, true, 220, 0, .05).power).toBeCloseTo(220, 5);
});

test("the reserve refills below threshold, fastest when coasting", () => {
  const coast = keyboardAttack(0, false, 220, 0, 10).reserve, ride = keyboardAttack(1, false, 220, 0, 10).reserve;
  expect(coast).toBeGreaterThan(ride);
  expect(ride).toBeGreaterThan(0);
  expect(keyboardAttack(1, false, 220, RESERVE_J, 1).reserve).toBeCloseTo(RESERVE_J, 5);
  // No pedalling, no attack power.
  expect(keyboardAttack(0, true, 220, RESERVE_J, .1).power).toBe(0);
});
