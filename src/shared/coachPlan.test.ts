import { expect, test } from "bun:test";
import { COACH_GOALS, COACH_MINUTES, coachId, coachWorkout, readCoachId } from "./coachPlan";
import { workoutDuration } from "./workout";

test("every session is as long as asked, warms up first, cools down last, and stays within the workout limits", () => {
  for (const { id } of COACH_GOALS) for (const minutes of COACH_MINUTES) {
    const w = coachWorkout(id, minutes), total = workoutDuration(w);
    if (minutes) expect(Math.abs(total - minutes * 60)).toBeLessThanOrEqual(1);
    else expect(total).toBeGreaterThan(3 * 3600);
    expect(w.steps[0].label).toBe("Warm up");
    if (minutes) expect(w.steps.at(-1)!.label).toBe("Cool down");
    expect(w.steps.length).toBeLessThanOrEqual(400);
    for (const s of w.steps) { expect(s.duration).toBeGreaterThan(0); expect(s.from).toBeGreaterThan(0); expect(s.from).toBeLessThanOrEqual(1.5); }
  }
});

test("the feels differ as the training research has them: steady stays aerobic, hard is VO2max intervals, all out a pyramid", () => {
  const work = (w: ReturnType<typeof coachWorkout>) => w.steps.filter(s => s.work);
  const steady = coachWorkout("steady", 60), hard = coachWorkout("hard", 45), all = coachWorkout("allout", 30);
  expect(Math.max(...steady.steps.map(s => s.from))).toBeLessThan(1);
  expect(work(hard).every(s => s.duration === 180 && s.from > 1)).toBe(true);
  expect(work(hard).length).toBeGreaterThanOrEqual(5);
  // The pyramid goes up in length and back down, and ends with everything.
  const efforts = work(all).map(s => s.duration);
  expect(efforts.slice(0, 5)).toEqual([60, 120, 180, 120, 60]);
  expect(work(all).at(-1)!.label).toBe("Everything");
  // Every effort says what heart rate it should bring.
  for (const w of [steady, hard, all]) for (const s of work(w)) expect(s.hr![0]).toBeGreaterThan(.7);
});

test("a session goes by its id in a ride's address", () => {
  expect(readCoachId(coachId("hard", 30))).toEqual({ goal: "hard", minutes: 30 });
  expect(readCoachId("coach-allout-0")).toEqual({ goal: "allout", minutes: 0 });
  expect(readCoachId("coach-hard-31")).toBeNull();
  expect(readCoachId("coach-sprint-30")).toBeNull();
});
