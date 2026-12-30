import { expect, test } from "bun:test";
import { planProgress, readPlanDoc } from "./trainingPlan";

test("a kept plan reads back; anything else is no plan", () => {
  const monday = new Date(2026, 9, 5).getTime();
  expect(readPlanDoc(JSON.stringify({ id: "ftp", startedAt: monday, done: ["plan-ftp-w1-1", "nonsense", "plan-ftp-w9-1"] })))
    .toEqual({ plan: { id: "ftp", startedAt: monday }, done: ["plan-ftp-w1-1"] });
  for (const raw of [null, "null", "{}", '{"id":"marathon","startedAt":1}', "not json"]) expect(readPlanDoc(raw)).toEqual({ plan: null, done: [] });
});

test("where the rider is: this week's sessions, which are done, the next; over after its last week", () => {
  const monday = new Date(2026, 9, 5).getTime(), plan = { id: "ftp" as const, startedAt: monday };
  const week2 = planProgress({ plan, done: ["plan-ftp-w2-1"] }, new Date(2026, 9, 14, 18).getTime())!;
  expect(week2.week).toBe(2);
  expect(week2.sessions).toEqual(["plan-ftp-w2-1", "plan-ftp-w2-2", "plan-ftp-w2-3", "plan-ftp-w2-4"]);
  expect(week2.done).toEqual(["plan-ftp-w2-1"]);
  expect(week2.next).toBe("plan-ftp-w2-2");
  expect(week2.over).toBe(false);
  expect(planProgress({ plan, done: [] }, new Date(2026, 10, 20).getTime())!.over).toBe(true);
  // Started on a Saturday: it begins on Monday, and says so.
  const next = new Date(2026, 9, 12).getTime();
  expect(planProgress({ plan: { id: "base", startedAt: next }, done: [] }, new Date(2026, 9, 10, 9).getTime())!.starts).toBe(next);
  expect(planProgress({ plan: null, done: [] })).toBeNull();
});

test("a session ridden to the end counts once, and only in the plan under way", async () => {
  const { notePlanDone, startPlan, stopPlan, useTrainingPlan } = await import("./trainingPlan");
  startPlan("ftp");
  notePlanDone("plan-ftp-w1-1"); notePlanDone("plan-ftp-w1-1");
  notePlanDone("plan-base-w1-1"); notePlanDone("endurance-45"); notePlanDone(null);
  expect(useTrainingPlan.getState().done).toEqual(["plan-ftp-w1-1"]);
  stopPlan();
  notePlanDone("plan-ftp-w1-2");
  expect(useTrainingPlan.getState()).toEqual({ plan: null, done: [] });
});
