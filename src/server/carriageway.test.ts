import { expect, test } from "bun:test";
import { BuildingKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, validateRouteWorld, type RouteWorld, type StreetSection } from "@shared/routeWorld";
import { fitCarriageways, LANE_MIN } from "./carriageway";

const world = (roads: RouteWorld["roads"], sections?: StreetSection[]): RouteWorld => ({ version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -500, minZ: -500, maxX: 500, maxZ: 500 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [], ...(sections ? { sections } : {}) });
const footway = (z: number, x0 = 0, x1 = 200) => ({ kind: RoadKind.Footway, width: 1.8, pts: [x0, z, x1, z] });

test("a street tagged four lanes narrows to the sidewalk traced 4.4 m from its centre line; the far sidewalk keeps its place", () => {
  // Along +x the left side is -z. Four lanes (14 m); a sidewalk way 4.4 m to the left, one 11.3 m to the right.
  const out = fitCarriageways(world([
    { kind: RoadKind.Secondary, width: 14, ride: 1, pts: [0, 0, 200, 0], sec: [0] },
    footway(-4.4), footway(11.3),
  ], [{ lanes: 4, backward: 2, walk: [0, 2, 3.5, 5.25] }]));
  validateRouteWorld(out);
  const street = out.roads.filter(r => r.kind === RoadKind.Secondary);
  expect(street.length).toBe(1);
  // To the left sidewalk's inner edge (4.4 − 0.9) less the kerb, both sides alike.
  expect(street[0].width).toBeCloseTo(2 * (4.4 - .9 - .15), 5);
  expect(street[0].ride).toBe(1);
  // Sidewalk bands follow the ways: left from the kerb to the footway's back, right where its way is.
  const walk = out.sections![street[0].sec![0]].walk!;
  expect(walk[0]).toBe(0); expect(walk[1]).toBeCloseTo(2, 5);
  expect(walk[2]).toBeCloseTo(7, 5); expect(walk[3]).toBeCloseTo(8.75, 5);
  // The footways keep their widths.
  expect(out.roads.filter(r => r.kind === RoadKind.Footway).every(r => r.width === 1.8)).toBe(true);
});

test("dual carriageway halves each take half the gap between their centre lines", () => {
  const out = fitCarriageways(world([
    { kind: RoadKind.Secondary, width: 7, pts: [0, 0, 300, 0] },
    { kind: RoadKind.Secondary, width: 7, pts: [300, 6, 0, 6] },
  ]));
  expect(out.roads.map(r => r.width)).toEqual([5.7, 5.7]);
});

test("never narrower than one lane each way (one lane on a one-way street)", () => {
  const two = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 200, 0] }, footway(2)]));
  expect(two.roads[0].width).toBe(Math.round(2 * LANE_MIN * 10) / 10);
  const one = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 200, 0], sec: [0] }, footway(2)], [{ lanes: 2, oneway: 1 }]));
  expect(one.roads[0].width).toBe(Math.round(LANE_MIN * 10) / 10);
});

test("a way on the street's centre line is a duplicate: flagged, and it narrows nothing", () => {
  const out = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 200, 0] }, footway(.5)]));
  expect(out.roads[0].width).toBe(7); expect(out.roads[0].dup).toBeUndefined();
  expect(out.roads[1].dup).toBe(1);
  validateRouteWorld(out);
});

test("a ridden footway is never hidden as duplicate carriageway mapping", () => {
  const out = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 200, 0] }, { ...footway(.5), ride: 1 }]));
  expect(out.roads.find(r => r.ride)?.dup).toBeUndefined();
  expect(out.roads.find(r => r.ride)?.sidewalk).toBeUndefined();
});

test("short neighbours, forks and ways at the street's ends leave it as mapped; a change along it splits it", () => {
  // 10 m of footway beside: too short to count.
  expect(fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 200, 0] }, footway(-3, 100, 110)])).roads[0].width).toBe(7);
  // A street forking off at the start node at a shallow angle: not beside it within 30 m.
  const fork = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 40, 0] }, { kind: RoadKind.Minor, width: 6, pts: [0, 0, 40, 5] }]));
  expect(fork.roads.map(r => r.width)).toEqual([7, 6]);
  // A sidewalk intruding over the middle 100 m only: three pieces, the middle one narrower.
  const split = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 300, 0] }, footway(-4, 100, 200)]));
  const streets = split.roads.filter(r => r.kind === RoadKind.Tertiary);
  expect(streets.map(r => r.width)).toEqual([7, 2 * (4 - .9 - .15), 7].map(w => Math.round(w * 10) / 10));
  expect(streets[0].pts.at(-2)).toBe(streets[1].pts[0]); expect(streets[1].pts.at(-2)).toBe(streets[2].pts[0]);
});

test("a path leaving from a street's side at a shallow angle does not narrow it near where it leaves", () => {
  const out = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 200, 0] }, { kind: RoadKind.Path, width: 1.8, pts: [60, 0, 90, -3, 200, -30] }]));
  expect(out.roads[0].width).toBe(7);
});

test("a sidewalk traced with jitter beside a street is absorbed: one straight band out to its outer edge, the way flagged and not drawn", () => {
  // A two-lane secondary (7 m) along +x; a footway 3.9 m to its left traced with ±0.3 m of jitter.
  const pts: number[] = [];
  for (let x = 0; x <= 200; x += 5) pts.push(x, -3.9 + (Math.floor(x / 5) % 2 ? .3 : -.3));
  const out = fitCarriageways(world([{ kind: RoadKind.Secondary, width: 7, pts: [0, 0, 200, 0], sec: [0] }, { kind: RoadKind.Footway, width: 1.8, pts }], [{ lanes: 2, backward: 1 }]));
  validateRouteWorld(out);
  const street = out.roads.filter(r => r.kind === RoadKind.Secondary);
  expect(street.length).toBe(1);
  // To the median inner edge (3.9 − 0.9) less the kerb, both sides alike; two lanes kept.
  expect(street[0].width).toBeCloseTo(2 * (3.9 - .9 - .15), 1);
  const sec = out.sections![street[0].sec![0]];
  expect(sec.lanes).toBe(2);
  // One band along the whole street (left: from the kerb out to the way's outer edge).
  expect(new Set(street[0].sec).size).toBe(1);
  expect(sec.walk![0]).toBe(0); expect(sec.walk![1]).toBeCloseTo(3.9 + .9 - street[0].width / 2, 0);
  const walk = out.roads.filter(r => r.kind === RoadKind.Footway);
  expect(walk.every(r => r.sidewalk === 1)).toBe(true);
});

test("a sidewalk wandering off a four-lane street's kerb keeps the street what its lanes need, the band the class's width", () => {
  // Four lanes tagged (14 m); the footway beside it drifts from 6.8 m to 3.3 m and back.
  const pts: number[] = [];
  for (let x = 0; x <= 240; x += 6) pts.push(x, 3.3 + 3.5 * Math.abs(x - 120) / 120);
  const out = fitCarriageways(world([{ kind: RoadKind.Secondary, width: 14, pts: [0, 0, 240, 0], sec: [0] }, { kind: RoadKind.Footway, width: 1.8, pts }], [{ lanes: 4, backward: 2 }]));
  validateRouteWorld(out);
  const street = out.roads.filter(r => r.kind === RoadKind.Secondary);
  expect(street.length).toBe(1);
  expect(street[0].width).toBeCloseTo(12, 5);
  const sec = out.sections![street[0].sec![0]];
  expect(sec.lanes).toBe(4); expect(sec.walk![2]).toBe(0); expect(sec.walk![3]).toBeCloseTo(3.5, 0);
});

test("a street split into pieces is measured along its chain: every piece the same width and band", () => {
  // One street in three pieces (split where the ride joins it), a sidewalk along all of it; the
  // middle piece alone is too short to measure by itself.
  const out = fitCarriageways(world([
    { kind: RoadKind.Secondary, width: 7, pts: [0, 0, 90, 0], sec: [0] },
    { kind: RoadKind.Secondary, width: 7, pts: [90, 0, 96, 0], sec: [0], ride: 1 },
    { kind: RoadKind.Secondary, width: 7, pts: [96, 0, 200, 0], sec: [0] },
    footway(-3.6),
  ], [{ lanes: 2, backward: 1 }]));
  validateRouteWorld(out);
  const streets = out.roads.filter(r => r.kind === RoadKind.Secondary);
  expect(streets.length).toBe(3);
  expect(new Set(streets.map(r => r.width)).size).toBe(1);
  expect(new Set(streets.map(r => JSON.stringify(out.sections![r.sec![0]]))).size).toBe(1);
});

test("a park path well off the kerb and a ridden footway beside the street stay ways of their own", () => {
  const out = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 7, pts: [0, 0, 200, 0] }, footway(-9), { kind: RoadKind.Footway, width: 1.8, ride: 1, pts: [0, 4.6, 200, 4.6] }]));
  expect(out.roads.filter(r => r.kind === RoadKind.Footway).every(r => !r.sidewalk)).toBe(true);
});

test("the paving reaches building fronts standing just beyond an absorbed sidewalk", () => {
  // A sidewalk 3.9 m out (outer edge 4.8 m); a row of blocks fronting 6.3 m out.
  const out = fitCarriageways(world([{ kind: RoadKind.Tertiary, width: 6.5, pts: [0, 0, 200, 0], sec: [0] }, footway(-3.9)], [{}]));
  const plain = out.sections![out.roads[0].sec![0]].walk![1];
  const w = world([{ kind: RoadKind.Tertiary, width: 6.5, pts: [0, 0, 200, 0], sec: [0] }, footway(-3.9)], [{}]);
  w.buildings = [{ ring: [0, -6.3, 200, -6.3, 200, -20, 0, -20], height: 12, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 1 }];
  const fronted = fitCarriageways(w), band = fronted.sections![fronted.roads[0].sec![0]].walk!;
  expect(band[0]).toBe(0);
  expect(band[1]).toBeGreaterThan(plain + 1);
  expect(fronted.roads[0].width / 2 + band[1]).toBeCloseTo(6.25, 0);
});
