import { expect, test } from "bun:test";
import { pacePlan } from "./pacePlan";

const model = { cp: 280, wPrime: 20000, pmax: 1100 };
const course = (fn: (x: number) => number, km = 10) => Array.from({ length: km * 100 }, (_, i) => fn(i * 10));

test("on a climb and a descent, harder up and easier down beats the best even pace", () => {
  const grades = course(x => x < 4000 ? 0 : x < 6000 ? 0.06 : x < 8000 ? -0.06 : 0), plan = pacePlan(grades, grades.map(() => 0), 10, 83, 0.324, model)!;
  expect(plan.evenS - plan.planS).toBeGreaterThan(10);
  expect(plan.climbW).toBeGreaterThan(plan.flatW + 30);
  expect(plan.descentW).toBeLessThan(plan.flatW);
  // The even pace over a 17-minute effort sits a little above CP (W′ spent on the way).
  expect(plan.evenW).toBeGreaterThan(280);
  expect(plan.evenW).toBeLessThan(320);
  // Within PLAN_LOW..PLAN_HIGH of the even pace.
  for (const w of [plan.climbW, plan.flatW, plan.descentW]) { expect(w).toBeGreaterThanOrEqual(plan.evenW * 0.8 - 0.01); expect(w).toBeLessThanOrEqual(plan.evenW * 1.25 + 0.01); }
});

test("on the flat there's nothing to gain", () => {
  const grades = course(() => 0), plan = pacePlan(grades, grades.map(() => 0), 10, 83, 0.324, model)!;
  expect(Math.abs(plan.evenS - plan.planS)).toBeLessThan(2);
});

test("no model, no plan", () => {
  expect(pacePlan([0], [0], 10, 83, 0.3, { cp: 0, wPrime: 0, pmax: 0 })).toBeNull();
});

test("a rider whose W′ comes back faster can go harder: their plan is faster", () => {
  // Two climbs with a descent between (easing on it wins W′ back for the second); on one climb the
  // rate changes nothing (the plan is over CP all the way to the top).
  const grades = course(x => x < 2000 ? 0.06 : x < 4000 ? -0.06 : x < 6000 ? 0.06 : 0), headwinds = grades.map(() => 0);
  const usual = pacePlan(grades, headwinds, 10, 83, 0.324, model)!, fast = pacePlan(grades, headwinds, 10, 83, 0.324, { ...model, recovery: 2 })!;
  expect(fast.planS).toBeLessThan(usual.planS);
  expect(pacePlan(grades, headwinds, 10, 83, 0.324, { ...model, recovery: 1 })!.planS).toBe(usual.planS);
});
