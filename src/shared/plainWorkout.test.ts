import { expect, test } from "bun:test";
import { readPlainWorkout } from "./plainWorkout";
import { parseTextWorkout, workoutDuration } from "./workout";

const text = (s: string, known = {}) => { const r = readPlainWorkout(s, known); if (!("text" in r)) throw new Error(JSON.stringify(r)); return r; };

test("intervals with their recovery, a warm-up and cool-down", () => {
  expect(text("10 min warm up, 3x8 at threshold with 4 min easy between, cool down 5").text).toBe("Warmup\n- 10m ramp 50-75%\n\nMain set 3x\n- 8m 98%\n- 4m 50%\n\nCooldown\n- 5m ramp 65-45%");
});

test("a whole length fills its warm-up and cool-down; recovery in its own clause", () => {
  const r = text("40 min, 3x8 at threshold, 4 easy between");
  expect(r.text).toBe("Warmup\n- 4m ramp 50-75%\n\nMain set 3x\n- 8m 98%\n- 4m 50%");
  expect(text("60 min, 2x10 tempo, 5 easy").text).toBe("Warmup\n- 10m ramp 50-75%\n\nMain set 2x\n- 10m 83%\n- 5m 50%\n\nCooldown\n- 20m ramp 65-45%");
  expect(r.seconds).toBe(40 * 60);
});

test("seconds, numbers given, zones and steady blocks", () => {
  expect(text("5x30s all out, 30s rest").text).toBe("Main set 5x\n- 30s 150%\n- 30s 50%");
  expect(text("2x20 min at 90-95% with 5 min rest").text).toBe("Main set 2x\n- 20m 90-95%\n- 5m 50%");
  expect(text("1 hour zone 2").text).toBe("Steady\n- 60m 65%");
  expect(text("20 min sweet spot then 10 min tempo").text).toBe("Steady\n- 20m 90%\n\nSteady\n- 10m 83%");
  expect(text("4×4' VO2 max, 3' easy").text).toBe("Main set 4x\n- 4m 115%\n- 3m 50%");
  expect(text("30 min at 200w").text).toBe("Steady\n- 30m 200w");
});

test("a phrase the table doesn't know is asked about; once known it reads", () => {
  expect(readPlainWorkout("3x10 min at crit pace, 5 min easy")).toEqual({ unknown: ["crit pace"] });
  expect(readPlainWorkout("10 min warm up, 3x5 min at crit pace, 3 easy between, cool down 5")).toEqual({ unknown: ["crit pace"] });
  expect(text("10 min warm up, 3x5 min at crit pace, 3 easy between, cool down 5", { "crit pace": "vo2max" }).text).toBe("Warmup\n- 10m ramp 50-75%\n\nMain set 3x\n- 5m 115%\n- 3m 50%\n\nCooldown\n- 5m ramp 65-45%");
  // A recovery said on its own needs a set before it.
  expect(readPlainWorkout("20 min tempo, 3 easy between")).toHaveProperty("error");
  expect(text("3x10 min at crit pace, 5 min easy", { "crit pace": "vo2max" }).text).toBe("Main set 3x\n- 10m 115%\n- 5m 50%");
});

test("what it can't read says why", () => {
  expect(readPlainWorkout("")).toHaveProperty("error");
  expect(readPlainWorkout("intervals please")).toHaveProperty("error");
  expect(readPlainWorkout("3x8")).toHaveProperty("error");
});

test("what it writes rides as parseTextWorkout reads it, as long as it says", () => {
  for (const s of ["10 min warm up, 3x8 at threshold with 4 min easy between, cool down 5", "40 min, 3x8 at threshold, 4 easy between", "5x30s all out, 30s rest", "1 hour zone 2", "4×4' VO2 max, 3' easy"]) {
    const r = text(s);
    expect(workoutDuration(parseTextWorkout(r.text, 250))).toBe(r.seconds);
  }
});
