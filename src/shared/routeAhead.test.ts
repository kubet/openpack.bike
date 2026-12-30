import { expect, test } from "bun:test";
import { roadAhead } from "./routeAhead";

test("the road ahead in steps: round the line on a loop, to the finish on a point-to-point", () => {
  // A 1,000 m loop sampled every 10 m: flat, then 5 % from 600 to 800 m, a 2 m/s headwind on it.
  const grades = Array.from({ length: 100 }, (_, i) => i >= 60 && i < 80 ? .05 : 0), winds = grades.map(g => g ? 2 : 0);
  const loop = roadAhead(grades, winds, 1000, true, 500, 600, 100);
  expect(loop).toEqual({ stepM: 100, grades: [0, 50, 50, 0, 0, 0], winds: [0, 20, 20, 0, 0, 0] });
  // Across the line: 900 m on, the steps wrap to the loop's start.
  expect(roadAhead(grades, winds, 1000, true, 900, 300, 100).grades).toEqual([0, 0, 0]);
  // A point-to-point route (samples at both ends): only what's left of it, in whole steps.
  const p2p = roadAhead(Array(101).fill(.02), Array(101).fill(0), 1000, false, 750, 600, 100);
  expect(p2p.grades).toEqual([20, 20]);
  expect(roadAhead(Array(101).fill(.02), Array(101).fill(0), 1000, false, 1000, 600, 100).grades).toEqual([]);
});
