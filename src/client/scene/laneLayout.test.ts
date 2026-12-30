import { describe, expect, test } from "bun:test";
import { laneTargets } from "./laneLayout";

const rider = (id: string, s: number, home = 0) => ({ id, home, state: { s } });
const lines = (riders: ReturnType<typeof rider>[], me = { s: 0, lat: 0 }, len = 1000, closed = true) => {
  const { order, targets } = laneTargets(riders, me, len, closed, p => p.home);
  return Object.fromEntries(order.map((p, i) => [p.id, Math.round(targets[i] * 100) / 100]));
};

describe("laneTargets", () => {
  test("a rider on a wheel takes its line; one further back stays in its own", () => {
    expect(lines([rider("front", 50, 1.2), rider("wheel", 47, -.4), rider("back", 40, -.4)], { s: 0, lat: 3 })).toEqual({ front: 1.2, wheel: 1.2, back: -.4 });
  });

  test("a bunch on each other's wheels rides single file, front to back", () => {
    expect(lines([rider("a", 60, .4), rider("b", 57, -1.2), rider("c", 54, 1.2), rider("d", 51, -.4)], { s: 0, lat: 3 })).toEqual({ a: .4, b: .4, c: .4, d: .4 });
  });

  test("two alongside in one line: the one behind eases to the free side", () => {
    expect(lines([rider("a", 50, .4), rider("b", 49.5, .2)], { s: 0, lat: 3 })).toEqual({ a: .4, b: -1.1 });
  });

  test("no one rides right behind you, between you and the camera", () => {
    expect(lines([rider("behind", 98, .2)], { s: 100, lat: 0 })).toEqual({ behind: 1.7 });
  });

  test("on a loop, riders half a lap from you meet across the line", () => {
    // You at 50 m of a 100 m loop: one 0.5 m before the line, one 0.5 m after it.
    expect(lines([rider("before", 99.5, .4), rider("after", .5, .4)], { s: 50, lat: 3 }, 100)).toEqual({ before: .4, after: 1.9 });
    // On a point-to-point route, those are a whole route apart.
    expect(lines([rider("start", .5, .4), rider("end", 99.5, .4)], { s: 50, lat: 3 }, 100, false)).toEqual({ end: .4, start: .4 });
  });
});
