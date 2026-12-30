import { expect, test } from "bun:test";
import { approachGrade, DECK_CLEARANCE, EMBANKMENTS, FILL_TOP, FillGrid, fillGround, raisedProfile, RAMP_GRADE_MAX, SIDE_SLOPE } from "./embankment";
import { WorldField } from "./worldField";
import { RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";

test("fill: a flat top to its half width, then side slopes of 1:1.5 down to the ground, never below it", () => {
  expect(fillGround(0, 6, 0, 8)).toBe(6);
  expect(fillGround(0, 6, 8, 8)).toBe(6);
  expect(fillGround(0, 6, 8 + 3, 8)).toBeCloseTo(6 - 3 / SIDE_SLOPE, 9);
  expect(fillGround(0, 6, 8 + 9, 8)).toBeCloseTo(0, 9);
  expect(fillGround(0, 6, 40, 8)).toBe(0);
  expect(fillGround(7, 6, 0, 8)).toBe(7);
});

test("approach profile: a deck end lifts its approach, falling away at the class grade; a short ramp steepens, up to the ramp limit", () => {
  const n = 61, st = Float32Array.from({ length: n }, (_, i) => i * 4), base = new Float32Array(n);
  const grade = approachGrade(RoadKind.Secondary);
  expect(grade).toBeCloseTo(.055, 6);
  expect(approachGrade(RoadKind.Trunk)).toBeLessThan(grade);
  expect(approachGrade(RoadKind.Footway)).toBeGreaterThan(grade);
  const y = raisedProfile(base, st, [{ i: 0, y: 6 }], grade);
  expect(y[0]).toBe(6);
  expect(y[10]).toBeCloseTo(6 - grade * 40, 4);
  for (let i = 1; i < n; i++) expect(y[i - 1] - y[i]).toBeLessThanOrEqual(grade * 4 + 1e-5);
  expect(y[40]).toBe(0);                                    // back on its own profile after 109 m
  // A 60 m ramp ending at a junction: it must be down by then, so it climbs at 10 %.
  const ramp = raisedProfile(base.subarray(0, 16), st.subarray(0, 16), [{ i: 0, y: 6, room: 60 }], grade);
  expect(ramp[15]).toBeCloseTo(0, 4);
  expect(ramp[5]).toBeCloseTo(6 - .1 * 20, 4);
  // Too short even for the steepest ramp: the limit holds.
  const short = raisedProfile(base.subarray(0, 6), st.subarray(0, 6), [{ i: 0, y: 6, room: 20 }], grade);
  expect(short[5]).toBeCloseTo(6 - RAMP_GRADE_MAX * 20, 4);
  // The line keeps its own profile where that is higher.
  const hill = Float32Array.from({ length: n }, (_, i) => i * .2);
  expect(raisedProfile(hill, st, [{ i: 0, y: 3 }], grade)[40]).toBeCloseTo(8, 4);
});

test("fill grid: side slopes beside a raised segment, and a square end at the deck falls away as a spill-through slope", () => {
  const grid = new FillGrid();
  // An approach along +z from z = 0 (4 m up) to z = 100 (6 m up, meeting a deck: square end).
  grid.addLine([0, 0, 0], [0, 50, 100], [4, 5, 6], 8, 6, () => true, false, true);
  expect(grid.height(0, 50)).toBeCloseTo(5, 6);                          // on the top
  expect(grid.height(8, 50)).toBeCloseTo(5, 6);                          // top edge
  expect(grid.height(11, 50)).toBeCloseTo(5 - 3 / SIDE_SLOPE, 6);         // side slope
  expect(grid.height(0, 103)).toBeCloseTo(6 - 3 / SIDE_SLOPE, 6);         // past the abutment: spill slope from the end line
  expect(grid.height(6, 103)).toBeCloseTo(6 - 3 / SIDE_SLOPE, 6);         // square across the top's width
  expect(grid.height(11, 104)).toBeCloseTo(6 - 5 / SIDE_SLOPE, 6);        // round the corner
  expect(grid.height(0, -3)).toBeCloseTo(4, 6);                          // the other end is round: flat within the top's half width
  expect(grid.height(0, 300)).toBe(-Infinity);
});

/** A secondary road's bridge (x = 200, z 100..160) beside a ridden bridge 6 m up (its twin: one
 *  structure), over a street on the ground (z = 130); its approaches (the same road, on to z = 0
 *  and z = 260) and a street on the ground alongside the south approach 20 m away, on flat ground
 *  at 0 (the elevation data has no embankments). */
function overpass(): RouteWorld {
  return {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
    roads: [
      { kind: RoadKind.Secondary, width: 7, pts: [200, -100, 200, 100] },
      { kind: RoadKind.Secondary, width: 7, bridge: 1, pts: [200, 100, 200, 160] },
      { kind: RoadKind.Secondary, width: 7, pts: [200, 160, 200, 260] },
      { kind: RoadKind.Minor, width: 6, pts: [120, 130, 280, 130] },
      { kind: RoadKind.Minor, width: 6, pts: [224, 10, 224, 90] },
    ],
    rails: [], waterways: [], water: [], areas: [], buildings: [],
  };
}
const ridden = (x: number, z: number) => Math.abs(x - 200) < 20 && z > 99 && z < 161 ? { y: 6, d: 7 } : null;

test.skipIf(!EMBANKMENTS)("a raised deck's approaches climb to it on embankments: flat top, 1:1.5 slopes, a spill-through end; streets on the ground keep their beds", () => {
  const field = new WorldField(overpass(), () => 0, ridden), lines = field.streetsIn(0, 0, 400, 300);
  const deck = lines.find(l => l.bridge)!, south = lines.find(l => !l.bridge && l.x[0] === 200 && l.z[0] === -100)!;
  const end = deck.y[0];
  expect(end).toBeCloseTo(6, 1);
  // The approach meets the deck end and falls away at no more than its grade, back to the ground.
  expect(south.y[south.y.length - 1]).toBeCloseTo(end, 3);
  for (let i = 1; i < south.y.length; i++) expect(Math.abs(south.y[i] - south.y[i - 1]) / Math.hypot(south.x[i] - south.x[i - 1], south.z[i] - south.z[i - 1])).toBeLessThanOrEqual(approachGrade(RoadKind.Secondary) + 1e-4);
  expect(south.y[0]).toBeCloseTo(0, 3);
  // The ground under the approach is its fill: flat across the carriageway, then a 1:1.5 slope.
  const at = (x: number, z: number) => field.shape(x, z, 0);
  expect(at(200, 96)).toBeGreaterThan(end - .5);
  expect(Math.abs(at(203, 96) - at(200, 96))).toBeLessThan(.1);
  const edge = 3.5 + .6 + FILL_TOP, top = at(200 - edge, 96);
  expect(top).toBeGreaterThan(end - .6);
  expect(at(200 - edge - 3, 96)).toBeCloseTo(top - 3 / SIDE_SLOPE, 1);
  expect(at(200 - edge - 12, 96)).toBe(0);
  // Past the deck end the fill falls away under the deck (spill-through), clear of its girder.
  expect(at(200, 106)).toBeCloseTo(end - .07 - 6 / SIDE_SLOPE, 2);
  // The street under the deck and the street alongside the approach keep their beds; the fill
  // drops at the latter's verge.
  expect(at(170, 130)).toBeCloseTo(-.07, 2);
  expect(at(224, 80)).toBeCloseTo(-.07, 2);
  expect(at(218, 80)).toBeLessThan(.2);
  // Far away: untouched.
  expect(at(320, 60)).toBe(0);
});

test.skipIf(!EMBANKMENTS)("a street meeting the ride where the ride is raised climbs to it at its grade; one alongside keeps its level", () => {
  const world: RouteWorld = {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
    roads: [{ kind: RoadKind.Minor, width: 6, pts: [200, 2, 200, -200] }, { kind: RoadKind.Minor, width: 6, pts: [0, -20, 400, -20] }],
    rails: [], waterways: [], water: [], areas: [], buildings: [],
  };
  // The ride runs along z = 0, 5 m up (a ramp's embankment), 3 m either side of its centre line.
  const ride = (x: number, z: number) => Math.abs(z) < 30 && x > -10 && x < 410 ? { y: 5, d: Math.abs(z), half: 3 } : null;
  const field = new WorldField(world, () => 0, undefined, ride), lines = field.streetsIn(-10, -210, 410, 10);
  const side = lines.find(l => l.x[0] === 200)!, along = lines.find(l => l.z[0] === -20)!;
  expect(side.y[0]).toBeCloseTo(5, 3);
  const g = approachGrade(RoadKind.Minor);
  for (let i = 1; i < side.y.length; i++) expect(side.y[i - 1] - side.y[i]).toBeLessThanOrEqual(g * Math.hypot(side.x[i] - side.x[i - 1], side.z[i] - side.z[i - 1]) + 1e-4);
  expect(side.y.at(-1)!).toBeCloseTo(0, 3);
  expect(Math.max(...along.y)).toBeCloseTo(0, 3);
});
