import { expect, test } from "bun:test";
import { PLANS, ftpTestOf, isPlanSession, isRampTest, planSession, planStart, planWeek, planWeekAt } from "./plans";
import { RAMP_TEST_ID } from "./workout";
import { workoutDuration, type Workout } from "./workout";

/** Minutes a workout spends at or above `share` of FTP. */
const minutesAbove = (w: Workout, share: number) => w.steps.filter(s => Math.min(s.from, s.to) >= share).reduce((t, s) => t + s.duration, 0) / 60;

test("every plan's every session is a sound workout: sane targets, under two hours", () => {
  for (const p of PLANS) for (let week = 1; week <= p.weeks; week++) {
    const ids = planWeek(p.id, week);
    expect(ids.length).toBe(p.perWeek);
    for (const id of ids) {
      expect(isPlanSession(id)).toBe(true);
      const w = planSession(id, 250)!;
      expect(w.name.startsWith(`Week ${week} · `)).toBe(true);
      expect(workoutDuration(w)).toBeLessThanOrEqual(2 * 3600);
      if (!/Ramp test/.test(w.name)) for (const s of w.steps) { expect(s.from).toBeGreaterThanOrEqual(.4); expect(s.to).toBeLessThanOrEqual(1.25); }
    }
  }
  expect(planWeek("ftp", 7)).toEqual([]);
  expect(isPlanSession("plan-ftp-w7-1")).toBe(false);
  expect(isPlanSession("plan-ftp-w1-9")).toBe(false);
  expect(planSession("endurance-45", 250)).toBeNull();
  // A plan's ramp test is a ramp test (its best minute sets the FTP), as the one on its own is.
  expect(isRampTest(RAMP_TEST_ID)).toBe(true);
  expect(isRampTest("plan-ftp-w6-2")).toBe(true);
  expect(isRampTest("plan-ftp-w6-1")).toBe(false);
  // The FTP tests: the ramp's best minute (a plan's too), the 20-minute test's best 20; no other.
  expect(ftpTestOf("plan-ftp-w6-2")).toEqual({ seconds: 60, share: .75, fromStep: 1 });
  expect(ftpTestOf("ftp-test-20")).toEqual({ seconds: 1200, share: .95, inFree: true });
  for (const id of ["endurance-45", "cp-test-3-12", "constructor", null]) expect(ftpTestOf(id)).toBeNull();
});

test("three weeks build, the fourth is easier, the fifth builds again, the last ends in a ramp test", () => {
  for (const p of PLANS.filter(p => p.weeks === 6)) {
    const hard = (week: number) => planWeek(p.id, week).map(id => planSession(id, 250)!).reduce((t, w) => t + minutesAbove(w, .78), 0);
    const total = (week: number) => planWeek(p.id, week).map(id => workoutDuration(planSession(id, 250)!)).reduce((a, b) => a + b, 0);
    expect(hard(2)).toBeGreaterThan(hard(1));
    expect(hard(3)).toBeGreaterThan(hard(2));
    expect(hard(4)).toBeLessThan(hard(3) * .6);
    expect(total(4)).toBeLessThan(total(3) * .7);
    expect(hard(5)).toBeGreaterThanOrEqual(hard(3));
    expect(planWeek(p.id, 6).some(id => /Ramp test/.test(planSession(id, 250)!.name))).toBe(true);
  }
  // Mostly easy: in the FTP builder's hardest week, under a third of the time is at 78 % of FTP or more.
  const week3 = planWeek("ftp", 3).map(id => planSession(id, 250)!);
  expect(week3.reduce((t, w) => t + minutesAbove(w, .78), 0) / (week3.reduce((t, w) => t + workoutDuration(w), 0) / 60)).toBeLessThan(1 / 3);
});

test("a plan's weeks run Monday to Sunday from its start; a weekend start waits for Monday", () => {
  const wednesday = new Date(2026, 9, 7, 18).getTime(), monday = new Date(2026, 9, 5).getTime();
  expect(planStart(wednesday)).toBe(monday);
  expect(planStart(new Date(2026, 9, 10, 9).getTime())).toBe(new Date(2026, 9, 12).getTime());
  expect(planWeekAt("ftp", monday, new Date(2026, 9, 11, 23).getTime())).toEqual({ week: 1, over: false });
  expect(planWeekAt("ftp", monday, new Date(2026, 9, 12, 0, 30).getTime())).toEqual({ week: 2, over: false });
  // Across the clocks going back (25 October 2026 in Europe): still a week a Monday.
  expect(planWeekAt("ftp", monday, new Date(2026, 9, 26, 8).getTime())).toEqual({ week: 4, over: false });
  expect(planWeekAt("ftp", monday, new Date(2026, 10, 16, 8).getTime())).toEqual({ week: 6, over: true });
  expect(planWeekAt("ftp", monday, new Date(2026, 10, 15, 8).getTime())).toEqual({ week: 6, over: false });
});
