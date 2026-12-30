import { expect, test } from "bun:test";
import { unfoldOffsetLine } from "./track";

test("an offset line folded at a tight corner is cut at its crossing; a clean line is untouched", () => {
  // Inner edge of a right-angle turn offset further than the corner radius: along +x, then back
  // over itself (the fold), then along +z.
  const pts = [[0, 0], [4, 0], [8, 0], [6, -1], [5, -3], [5, 2], [5, 6], [5, 10]];
  const flat = pts.flatMap(([x, z]) => [x, 0, z]);
  expect(unfoldOffsetLine(flat, 3, 0, pts.length)).toBe(1);
  // Vertices on the loop sit on the crossing (5, 0); the rest keep their places.
  for (const k of [2, 3, 4]) { expect(flat[k * 3]).toBeCloseTo(5, 6); expect(flat[k * 3 + 2]).toBeCloseTo(0, 6); }
  expect([flat[0], flat[2], flat[21], flat[23]]).toEqual([0, 0, 5, 10]);
  const clean = [0, 0, 0, 4, 0, 1, 8, 0, 3, 12, 0, 6].slice();
  expect(unfoldOffsetLine(clean, 3, 0, 4)).toBe(0);
});
