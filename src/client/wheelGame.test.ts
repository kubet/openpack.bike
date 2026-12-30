import { expect, test } from "bun:test";
import { DROP_M, WARN_S, WHEEL_OFF, wheelStep, type Wheel } from "./wheelGame";

const on: Wheel = { ...WHEEL_OFF, state: "on" };
const ride = (w: Wheel, gaps: (number | null)[], dt = 1) => gaps.reduce<Wheel>((x, g) => wheelStep(x, g, dt, false), w);

test("on the wheel the game counts the time held; gapped, a countdown; it resets when the gap closes", () => {
  const held = ride(on, [5, 8, 3]);
  expect(held).toEqual({ state: "on", gap: 3, gappedFor: 0, heldS: 3 });
  const gapped = ride(held, [25, 30, 33]);
  expect(gapped.state).toBe("gapped");
  expect(gapped.gappedFor).toBe(3);
  expect(ride(gapped, [10]).gappedFor).toBe(0);
});

test("dropped: gapped for the whole countdown, or ever far behind; then it stays lost", () => {
  expect(ride(on, Array(WARN_S).fill(25)).state).toBe("dropped");
  expect(ride(on, Array(WARN_S - 1).fill(25)).state).toBe("gapped");
  const gone = ride(on, [DROP_M + 1]);
  expect(gone.state).toBe("dropped");
  expect(ride(gone, [2, 2]).state).toBe("dropped");
});

test("held to the end of the session; before the partner is on the road, nothing counts", () => {
  expect(wheelStep(ride(on, [4]), 4, 1, true).state).toBe("held");
  expect(ride(on, [null, null])).toEqual({ ...on, gap: null });
  expect(ride(WHEEL_OFF, [60])).toBe(WHEEL_OFF);
});

test("closing the gap holds the countdown (a recovery after an effort is the time to get back on)", () => {
  const gapped = ride(on, [30, 31, 32]);
  const closing = ride(gapped, Array(WARN_S).fill(0).map((_, i) => 31 - i * .5));
  expect(closing.state).toBe("gapped");
  expect(closing.gappedFor).toBe(gapped.gappedFor);
});
