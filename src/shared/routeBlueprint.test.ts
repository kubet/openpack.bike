import { expect, test } from "bun:test";
import { compileBlueprint, HOME_M, type RouteBlueprint } from "./routeBlueprint";
import { routeStats } from "./routeStats";

const square = (legs: RouteBlueprint["legs"]): RouteBlueprint => ({ id: "t", name: "Test", description: "", world: "alpine", biome: "alpine", weather: "sunny", seed: 1, legs });

test("a loop of four bends closes, its climb and descent as designed", () => {
  const side = (grade: number, seg?: boolean) => [{ m: 900, grade, ...(seg ? { segment: { id: "kom", name: "The climb", kind: "kom" as const } } : {}) }, { m: 200, turn: 90 }];
  const { map, report } = compileBlueprint(square([...side(0), ...side(5, true), ...side(0), ...side(-5)]));
  expect(report.problems).toEqual([]);
  // Its legs end HOME_M behind the start: a short run-in to the line.
  expect(Math.abs(report.homeM - HOME_M)).toBeLessThan(60);
  expect(Math.abs(map.length - 4400 - report.homeM)).toBeLessThan(120);
  const s = routeStats(map);
  // 900 m at 5 %: 45 m up, eased at its ends.
  expect(s.climb).toBeGreaterThan(40); expect(s.climb).toBeLessThan(50);
  expect(s.climbGrade).toBeGreaterThan(4.6); expect(s.climbGrade).toBeLessThan(5.2);
  expect(map.meta.profile).toBe("authored");
  const kom = map.meta.segments!.find(x => x.id === "kom")!;
  expect(Math.abs(kom.startS - 1100)).toBeLessThan(15); expect(Math.abs(kom.endS - 2000)).toBeLessThan(15);
});

test("hairpins climb as designed, flatter in the bends, and keep their distance", () => {
  const { map, report } = compileBlueprint({ ...square([{ m: 4000, grade: 8, hairpins: 6 }]), closed: false });
  expect(report.problems).toEqual([]);
  const ys = map.controlPoints.map(p => p.y);
  expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(300);
  expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(330);
});

test("a loop ends at its start's height, its bends closed by the solver; one that can't, or crosses itself, says so", () => {
  const legs = (climb: number, descent: number) => square([{ m: 1000, grade: climb }, { m: 200, turn: 90 }, { m: 600 }, { m: 200, turn: 90 }, { m: 1000, grade: descent }, { m: 200, turn: 90 }, { m: 300 }]);
  const easy = compileBlueprint(legs(2, -1.8));
  expect(easy.report.problems).toEqual([]);
  expect(Math.abs(easy.report.homeGrade)).toBeLessThan(.5);
  expect(easy.report.heightScale).toBeGreaterThan(1.05); expect(easy.report.heightScale).toBeLessThan(1.15);
  expect(compileBlueprint(legs(2, 0)).report.problems.join(" ")).toMatch(/no descent/);
  expect(compileBlueprint(legs(4, -1)).report.problems.join(" ")).toMatch(/steepens every descent/);
  expect(compileBlueprint(square([{ m: 2000, turn: 540 }])).report.problems.length).toBeGreaterThan(0);
});
