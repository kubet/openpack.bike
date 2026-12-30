import { expect, test } from "bun:test";
import { RoadKind } from "./routeWorld";
import {
  BIKE_SYMBOL, CYCLE_BESIDE, CYCLE_HALF_MIN, CYCLE_TRACK, cycleSplit, MINOR_WIDTH, streetWidth, edgeOf, laneMarks, PATH_HALF_MIN, RIDE_HALF_UNMAPPED, RideEdge, rideSections, RideSurface, ridenHalf,
  sampleControlStreets, SIDEWALK_BY_KIND, STREET_HALF_MIN, steadyTown, surfaceOf, WIDTH_TAPER, type RawStreets, KERB_STONE, RidePlace, sideIndex, ridingLines, RIDING_LINE, rideCycleLanes,
} from "./rideSection";
import { sampleControlHalfWidths } from "./rideWidth";

/** Raw street samples 8 m apart from runs of [count, kind, mapped half width, unpaved?]. */
function raw(runs: [number, number, number, boolean?][]): RawStreets {
  const kind: number[] = [], half: number[] = [], unpaved: number[] = [];
  for (const [count, k, h, u] of runs) for (let i = 0; i < count; i++) { kind.push(k); half.push(h); unpaved.push(u ? 1 : 0); }
  return { kind: Int8Array.from(kind), half: Float32Array.from(half), unpaved: Uint8Array.from(unpaved), road: new Int32Array(kind.length).fill(-1) };
}

test("each kind of way is ridden on its own surface, at its mapped width or a rideable minimum", () => {
  expect(surfaceOf(RoadKind.Tertiary, false)).toBe(RideSurface.Asphalt);
  expect(surfaceOf(RoadKind.Cycleway, false)).toBe(RideSurface.Cycle);
  for (const k of [RoadKind.Footway, RoadKind.Path, RoadKind.Pedestrian]) expect(surfaceOf(k, false)).toBe(RideSurface.Paving);
  expect(surfaceOf(RoadKind.Track, false)).toBe(RideSurface.Gravel);
  expect(surfaceOf(RoadKind.Tertiary, true)).toBe(RideSurface.Gravel);
  // Streets keep their mapped carriageway exactly (the painted network draws the same width).
  expect(ridenHalf(RoadKind.Tertiary, 3.25, false)).toBe(3.25);
  expect(ridenHalf(RoadKind.Primary, 4, false)).toBe(4);
  expect(ridenHalf(RoadKind.Service, 1.8, false)).toBe(STREET_HALF_MIN);
  expect(ridenHalf(RoadKind.Cycleway, 1.1, false)).toBe(CYCLE_HALF_MIN);
  // Minor streets are calibrated to 3 m lanes (the reference scenes' town lanes are 3–3.5 m), the
  // same width the painted network gets (`streetWidth`).
  expect(ridenHalf(RoadKind.Minor, 2.75, false)).toBe(MINOR_WIDTH / 2);
  expect(streetWidth(RoadKind.Minor, 5.5)).toBe(MINOR_WIDTH); expect(streetWidth(RoadKind.Secondary, 7)).toBe(7); expect(streetWidth(RoadKind.Minor, 7)).toBe(7);
  // A ridden cycleway (gameplay2): a 3 m red track right of the split with the rider (1.4 m right
  // of the line) and the whole pack (0.5–2.4 m right) on it, a 3 m footpath left of it.
  expect(CYCLE_HALF_MIN * 2).toBeCloseTo(CYCLE_TRACK + CYCLE_BESIDE, 5);
  expect(cycleSplit(CYCLE_HALF_MIN) + CYCLE_HALF_MIN).toBeCloseTo(CYCLE_TRACK, 5);
  for (const rider of [-.5, -1.4, -2.4]) { expect(rider).toBeLessThan(cycleSplit(CYCLE_HALF_MIN)); expect(rider).toBeGreaterThan(-CYCLE_HALF_MIN); }
  expect(ridenHalf(RoadKind.Footway, .9, false)).toBe(PATH_HALF_MIN);
  expect(ridenHalf(-1, NaN, false)).toBe(RIDE_HALF_UNMAPPED);
});

test("lane markings follow the painted network's rule, by class and carriageway width", () => {
  expect(laneMarks(RoadKind.Minor, 5.5, false)).toEqual({ lanes: 0, edges: false });
  expect(laneMarks(RoadKind.Service, 3.6, false)).toEqual({ lanes: 0, edges: false });
  expect(laneMarks(RoadKind.Tertiary, 6.5, false)).toEqual({ lanes: 2, edges: false });
  expect(laneMarks(RoadKind.Secondary, 7, false)).toEqual({ lanes: 2, edges: true });
  expect(laneMarks(RoadKind.Primary, 8, false)).toEqual({ lanes: 2, edges: true });
  expect(laneMarks(RoadKind.Trunk, 10, false)).toEqual({ lanes: 4, edges: true });
  expect(laneMarks(RoadKind.Tertiary, 6.5, true)).toEqual({ lanes: 0, edges: false });   // unpaved
  expect(laneMarks(RoadKind.Cycleway, 2.2, false)).toEqual({ lanes: 0, edges: false });  // its own lines
  expect(laneMarks(-1, NaN, false)).toEqual({ lanes: 2, edges: true });                  // unmatched
});

test("edges: a raised kerb and sidewalk of the class in town, a verge outside, flush on paths", () => {
  expect(edgeOf(RoadKind.Secondary, false, true)).toEqual({ edge: RideEdge.Kerb, walk: SIDEWALK_BY_KIND[RoadKind.Secondary]! });
  expect(edgeOf(RoadKind.Minor, false, true)).toEqual({ edge: RideEdge.Kerb, walk: SIDEWALK_BY_KIND[RoadKind.Minor]! });
  expect(edgeOf(RoadKind.Tertiary, false, false)).toEqual({ edge: RideEdge.Verge, walk: 0 });
  expect(edgeOf(RoadKind.Service, false, true)).toEqual({ edge: RideEdge.Flush, walk: 0 });
  expect(edgeOf(RoadKind.Cycleway, false, true).edge).toBe(RideEdge.Flush);
  expect(edgeOf(RoadKind.Footway, false, false).edge).toBe(RideEdge.Flush);
  expect(edgeOf(RoadKind.Track, true, true).edge).toBe(RideEdge.Verge);
  // One table for the ride and the network (`SIDEWALK_WIDTH` is this): the reference town streets'
  // 3–4 m (gameplay1, 3), widest on main streets.
  expect(SIDEWALK_BY_KIND).toEqual({ [RoadKind.Primary]: 4, [RoadKind.Secondary]: 3.6, [RoadKind.Tertiary]: 3.2, [RoadKind.Minor]: 2.8 });
});

test("control points give each route sample the nearer point's street; version 2 data still reads", () => {
  const controls = [...Array.from({ length: 10 }, (_, i) => ({ x: i * 10, z: 0, h: 3.25, k: RoadKind.Tertiary })), ...Array.from({ length: 10 }, (_, i) => ({ x: 100 + i * 10, z: 0, h: 1.1, k: RoadKind.Cycleway, c: 1 as const }))];
  const r = sampleControlStreets(controls, 38, false)!;
  expect(r.kind[5]).toBe(RoadKind.Tertiary); expect(r.half[5]).toBe(3.25);
  expect(r.kind[30]).toBe(RoadKind.Cycleway);
  // No class stored (version 2): the cycleway flag, else a street; no data: -1.
  const v2 = sampleControlStreets([{ x: 0, z: 0, h: 3.8, c: 1 }, { x: 10, z: 0, h: 3.3 }, { x: 20, z: 0 }], 20, false)!;
  expect(v2.kind[0]).toBe(RoadKind.Cycleway); expect(v2.kind[10]).toBe(RoadKind.Tertiary); expect(v2.kind[20]).toBe(-1);
  expect(sampleControlStreets([{ x: 0, z: 0 }, { x: 10, z: 0 }], 4, false)).toBeNull();
});

test("a street keeps its full width to the end of its run; the narrower way flares into it", () => {
  // 20 samples (160 m) of a 10 m trunk road, then a cycleway; 8 m apart.
  const r = rideSections(raw([[20, RoadKind.Trunk, 5], [20, RoadKind.Cycleway, 1.1]]), 8, false, null);
  for (let i = 0; i < 20; i++) expect(r.half[i]).toBeCloseTo(5, 5);
  expect(r.half[35]).toBeCloseTo(CYCLE_HALF_MIN, 5);
  for (let i = 1; i < r.half.length; i++) expect(Math.abs(r.half[i] - r.half[i - 1])).toBeLessThanOrEqual(WIDTH_TAPER * 8 + 1e-6);
  expect(r.half[20]).toBeGreaterThan(CYCLE_HALF_MIN);                          // the flare
  expect(r.surface[19]).toBe(RideSurface.Asphalt); expect(r.surface[20]).toBe(RideSurface.Cycle); // the surface changes cleanly
  expect(r.lanes[10]).toBe(4); expect(r.lanes[30]).toBe(0);
});

test("a short run of another kind (a junction box, a snapping blip) takes its neighbours' kind", () => {
  const r = rideSections(raw([[20, RoadKind.Secondary, 3.5], [2, RoadKind.Footway, .9], [20, RoadKind.Secondary, 3.5]]), 8, false, null);
  for (let i = 0; i < r.kind.length; i++) { expect(r.kind[i]).toBe(RoadKind.Secondary); expect(r.half[i]).toBeCloseTo(3.5, 5); }
  // A single odd width sample is filtered out; unknown samples take the nearest mapped street.
  const odd = rideSections(raw([[10, RoadKind.Primary, 4], [1, RoadKind.Primary, 5.5], [10, RoadKind.Primary, 4], [4, -1, NaN], [10, RoadKind.Primary, 4]]), 8, false, null);
  for (const h of odd.half) expect(h).toBeCloseTo(4, 5);
  expect(Array.from(odd.kind).every(k => k === RoadKind.Primary)).toBe(true);
});

test("town gives kerbs and sidewalks by class, urban open space a kerb alone; short patches do not flicker", () => {
  const town = Uint8Array.from({ length: 40 }, (_, i) => i < 20 ? RidePlace.Town : RidePlace.Country);
  const r = rideSections(raw([[40, RoadKind.Secondary, 3.5]]), 8, false, town);
  // Both sides start alike (sideIndex: left, right); the merge with the map fits each side later.
  for (const side of [1, -1]) {
    expect(r.edge[sideIndex(5, side)]).toBe(RideEdge.Kerb); expect(r.walk[sideIndex(5, side)]).toBeCloseTo(SIDEWALK_BY_KIND[RoadKind.Secondary]!, 5);
    expect(r.edge[sideIndex(30, side)]).toBe(RideEdge.Verge); expect(r.walk[sideIndex(30, side)]).toBe(0);
  }
  // A park or bridgehead among paths: streets kerbed, no sidewalk, never a country gravel verge.
  const park = rideSections(raw([[40, RoadKind.Minor, 3]]), 8, false, new Uint8Array(40).fill(RidePlace.Urban));
  expect(park.edge[sideIndex(10, 1)]).toBe(RideEdge.Kerb); expect(park.walk[sideIndex(10, 1)]).toBeCloseTo(KERB_STONE, 5);
  expect(edgeOf(RoadKind.Cycleway, false, RidePlace.Urban).edge).toBe(RideEdge.Flush);
  expect(r.edgeLines[5]).toBe(1);
  // Tertiary streets: edge lines inside a kerb in town, none out in the country.
  const t = rideSections(raw([[40, RoadKind.Tertiary, 3.25]]), 8, false, town);
  expect(t.edgeLines[5]).toBe(1); expect(t.edgeLines[30]).toBe(0); expect(t.lanes[30]).toBe(2);
  const blips = steadyTown(Uint8Array.from({ length: 40 }, (_, i) => i === 10 || (i >= 25 && i < 40) ? 1 : 0), 8, false);
  expect(blips[10]).toBe(0); expect(blips[30]).toBe(1);
});

test("the per-point half-width sampler reads the new data (class widths, minor streets calibrated)", () => {
  const controls = Array.from({ length: 50 }, (_, i) => ({ x: i * 5, z: 0, h: i < 25 ? 2.75 : 4, k: i < 25 ? RoadKind.Minor : RoadKind.Primary }));
  const h = sampleControlHalfWidths(controls, 100, false)!;
  expect(h[10]).toBeCloseTo(MINOR_WIDTH / 2, 5); expect(h[90]).toBeCloseTo(4, 5);
  expect(sampleControlHalfWidths(controls.map(({ x, z }) => ({ x, z })), 100, false)).toBeNull();
});

test("the bicycle symbol is 74 flat triangles, 1.54 m across, upright along the lane", () => {
  expect(BIKE_SYMBOL.length / 6).toBe(74);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < BIKE_SYMBOL.length; i += 2) { minX = Math.min(minX, BIKE_SYMBOL[i]); maxX = Math.max(maxX, BIKE_SYMBOL[i]); minY = Math.min(minY, BIKE_SYMBOL[i + 1]); maxY = Math.max(maxY, BIKE_SYMBOL[i + 1]); }
  expect(maxX - minX).toBeCloseTo(1.54, 1); expect(minY).toBeGreaterThanOrEqual(-.01); expect(maxY).toBeLessThan(1.3);
});

test("the riding line keeps to the right lane of a street, the middle of a cycle track or path, and eases between them", () => {
  const streets = raw([[30, RoadKind.Tertiary, 3.25], [30, RoadKind.Cycleway, 1.1], [30, RoadKind.Primary, 7]]);
  streets.road.fill(0);
  const { line, limit } = ridingLines(streets, false);
  // Street: 1.2 m in from the right edge; cycle track: its middle; four-lane road: the right lane.
  expect(line[10]).toBeCloseTo(-(3.25 - 1.2), 5); expect(line[45]).toBeCloseTo(0, 5); expect(line[80]).toBeCloseTo(-(7 - 1.2), 5);
  expect(limit[45]).toBeCloseTo(1.1 - .35, 5); expect(limit[10]).toBeCloseTo(3.25 - .35, 5);
  // Smoothed: no step larger than a seventh of the change between neighbouring samples.
  for (let i = 1; i < 90; i++) expect(Math.abs(line[i] - line[i - 1])).toBeLessThan(6 / 7 + 1e-5);
  // The line never lies beyond the steering limit.
  for (let i = 0; i < 90; i++) expect(limit[i]).toBeGreaterThanOrEqual(Math.abs(line[i]) - 1e-6);
  // Where the ride draws its own road (no network road), the standard line.
  const own = raw([[10, RoadKind.Tertiary, 3.25]]);
  expect(Array.from(ridingLines(own, false).line).every(v => Math.abs(v - RIDING_LINE) < 1e-6)).toBe(true);
});

test("the riding line and steering limit stay on the road the rider is on as it narrows", () => {
  // A primary road into a narrow street, a path, and back: smoothing alone carried the primary's
  // right lane 20 m into the narrow street, over its kerb.
  const streets = raw([[20, RoadKind.Primary, 5.25], [20, RoadKind.Minor, 3], [20, RoadKind.Footway, 1.2], [20, RoadKind.Primary, 5.25]]);
  streets.road.fill(0);
  const { line, limit } = ridingLines(streets, false);
  for (let i = 0; i < line.length; i++) {
    const h = streets.half[i], street = streets.kind[i] <= RoadKind.Service;
    const lane = street ? h - Math.min(1.2, h * .45) : h - .35;
    expect(Math.abs(line[i])).toBeLessThanOrEqual(lane + 1e-5);
    expect(limit[i]).toBeLessThanOrEqual(h - .35 + 1e-5);
    if (i) expect(Math.abs(line[i] - line[i - 1])).toBeLessThan(1);
  }
  // Away from the changes, each road's own line.
  expect(line[8]).toBeCloseTo(-(5.25 - 1.2), 5); expect(line[30]).toBeCloseTo(-(3 - 1.2), 5); expect(line[50]).toBeCloseTo(0, 5);
});

test("control points name their road per sample", () => {
  const r = sampleControlStreets([{ x: 0, z: 0, h: 3, k: RoadKind.Minor, w: 4 }, { x: 10, z: 0, h: 3, k: RoadKind.Minor, w: 4 }, { x: 20, z: 0, h: .9, k: RoadKind.Footway }, { x: 30, z: 0, h: .9, k: RoadKind.Footway, w: 7 }], 30, false)!;
  expect(r.road[0]).toBe(4); expect(r.road[20]).toBe(-1); expect(r.road[30]).toBe(7);
});

test("on roads of the network the ride's own road is drawn as the network draws them, gaps between them too", () => {
  // Footway, a two-sample gap with no road (a tunnel), footway, a cycleway, then a street.
  const streets = raw([[10, RoadKind.Footway, .9], [2, RoadKind.Tertiary, 3.25], [10, RoadKind.Footway, .9], [10, RoadKind.Cycleway, 1.1], [10, RoadKind.Tertiary, 3.25]]);
  streets.road.fill(3); streets.road[10] = streets.road[11] = -1;
  const r = rideSections(streets, 8, false, null);
  // Footways: the network's grey footpath, as wide as it paints them; the gap alike.
  for (const i of [5, 10, 11, 15]) { expect(r.surface[i]).toBe(RideSurface.Footpath); expect(r.half[i]).toBeCloseTo(1.5, 5); }
  // A short run of cycleway keeps its kind: a red track alone, 3 m.
  expect(r.surface[24]).toBe(RideSurface.CycleTrack); expect(r.half[24]).toBeCloseTo(1.5, 5);
  // A street at its mapped width (no rideable minimum, no median over its neighbours).
  expect(r.surface[40]).toBe(RideSurface.Asphalt); expect(r.half[40]).toBeCloseTo(3.25, 5);
});

test("street data is sampled at the control points' stations on the curve when given", () => {
  // Three points; by the curve the second lies 20 m along a 60 m route (the polyline says half way).
  const controls = [{ x: 0, z: 0, h: 3, k: RoadKind.Minor, w: 1 }, { x: 20, z: 0, h: 3, k: RoadKind.Minor, w: 2 }, { x: 40, z: 0, h: 3, k: RoadKind.Minor, w: 2 }];
  const exact = sampleControlStreets(controls, 60, false, [0, 20, 60], 60)!;
  expect(exact.road[9]).toBe(1); expect(exact.road[12]).toBe(2);
  const polyline = sampleControlStreets(controls, 60, false)!;
  expect(polyline.road[12]).toBe(1);
});

test("on a street with a painted cycle lane the rider keeps to the middle of the lane on the right", () => {
  // A 10 m two-way street drawn west to east, a 1.5 m cycle lane each side (the right one beside
  // 2 m of parking); ridden east (along it) and west (against it).
  const world = { version: 5, attribution: "", bounds: { minX: 0, minZ: 0, maxX: 0, maxZ: 0 }, rails: [], waterways: [], areas: [], buildings: [],
    roads: [{ kind: RoadKind.Tertiary, width: 10, pts: [0, 0, 200, 0], sec: [0] }], sections: [{ cycle: [1.5, 1.5] as [number, number], park: [0, 2] as [number, number] }] } as never;
  const east = Array.from({ length: 21 }, (_, i) => ({ x: i * 10, z: 0 })), west = [...east].reverse(), road = new Int32Array(21);
  const lanesEast = rideCycleLanes(east, road, world, false), lanesWest = rideCycleLanes(west, road, world, false);
  // East: the street's right side, the lane between the parking and the traffic lanes (5 - 2 - .75).
  expect(lanesEast[10]).toBeCloseTo(-2.25, 5);
  // West: its left side, no parking (5 - .75).
  expect(lanesWest[10]).toBeCloseTo(-4.25, 5);
  const streets = { ...raw([[21, RoadKind.Tertiary, 5]]), lane: lanesEast }; streets.road.fill(0);
  expect(ridingLines(streets, false).line[10]).toBeCloseTo(-2.25, 5);
  // A street without lanes: none.
  expect(Number.isNaN(rideCycleLanes(east, road, { ...(world as object), sections: [{}] } as never, false)[10])).toBe(true);
});
