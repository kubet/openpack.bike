import { expect, test } from "bun:test";
import { modeRail, routeSuits, trainingRoad, TRAINING_ROAD } from "./routeList";
import { roadLoadForce, DRIVETRAIN_EFFICIENCY } from "@shared/ridePhysics";
import { gearRatio, GEAR_COUNT, WHEEL_CIRCUMFERENCE } from "../ble/virtualGears";

// The catalog's own numbers (routeStats): length, metres up, steepest 100 m, steepest 500 m up and down.
const route = (name: string, length: number, climb: number, maxGrade: number, climbGrade: number, descentGrade: number) => ({ name, title: name, length, climb, maxGrade, climbGrade, descentGrade });
const open = [
  route("alpine_loop", 2300, 83, 14, 8.5, 8.5),
  route("desert_oval", 1400, 12, 5.6, 1.4, 1.9),
  route("sunset_descent", 2100, 22, 4.9, 4, 2.8),
  route("proc_sunset", 92400, 320, 4, 3.3, 2.7),
  route("fjord_coast", 1400, 21, 9.7, 2.4, 2.1),
];

test("a road for training: rolling at most, no sustained climb or descent that decides the effort", () => {
  expect(open.filter(trainingRoad).map(r => r.name)).toEqual(["desert_oval", "proc_sunset"]);
  // A route without its numbers (a route kept before they were measured) doesn't qualify.
  expect(trainingRoad({ length: 1000, climb: 0, maxGrade: 0 })).toBe(false);
});

test("the limits are the physics: a 75 W recovery rides the steepest allowed climb in the easiest gear, the hardest gear loads it down the steepest descent", () => {
  const mass = 85, recovery = 75;
  // Climb: the easiest gear at 75 rpm, with 10 % to spare.
  const crawl = 75 / 60 * gearRatio(1) * WHEEL_CIRCUMFERENCE;
  const up = roadLoadForce(crawl, TRAINING_ROAD.climb / 100, mass, .324) * crawl / DRIVETRAIN_EFFICIENCY;
  expect(up * 1.1).toBeLessThanOrEqual(recovery);
  expect(roadLoadForce(crawl, (TRAINING_ROAD.climb + .5) / 100, mass, .324) * crawl / DRIVETRAIN_EFFICIENCY * 1.1).toBeGreaterThan(recovery);
  // Descent: the speed where the road takes 75 W, in the hardest gear, under 85 rpm.
  let v = 1;
  while (roadLoadForce(v, -TRAINING_ROAD.descent / 100, mass, .324) * v / DRIVETRAIN_EFFICIENCY < recovery) v += .01;
  expect(v / (gearRatio(GEAR_COUNT) * WHEEL_CIRCUMFERENCE) * 60).toBeLessThan(85);
});

test("a mode lists only the routes it can be ridden on; a free ride takes any, and so do a race and a group ride on routes that don't say their modes (yours)", () => {
  const workout = modeRail("workout", open, new Map());
  expect(workout.routes.map(r => r.name)).toEqual(["desert_oval", "proc_sunset"]);
  expect(workout.heading).toMatch(/^TRAINING ROADS/);
  expect(modeRail("coach", open, new Map()).routes.map(r => r.name)).toEqual(["desert_oval", "proc_sunset"]);
  // A ride of yours on the fjord coast as it is now (1400 m), and one on the desert oval before it was built again (1300 m).
  const ghost = modeRail("ghost", open, new Map([["fjord_coast", [1400]], ["desert_oval", [1300]]]));
  expect(ghost.routes.map(r => r.name)).toEqual(["fjord_coast"]);
  const none = modeRail("ghost", open, new Map());
  expect(none.routes).toEqual([]);
  expect(none.none).toMatch(/Ride any route for 5 minutes/);
  for (const mode of ["free", "race", "group"]) expect(modeRail(mode, open, new Map()).routes).toEqual(open);
  expect(routeSuits("free", new Map())).toBeNull();
});
