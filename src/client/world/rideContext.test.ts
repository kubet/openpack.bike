import { expect, test } from "bun:test";
import { RidePlace } from "@shared/rideSection";
import { ridingLines, rideSections, sampleControlStreets } from "@shared/rideSection";
import { AreaKind, RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";
import { calibratedWorld, rideTownFlags } from "./rideContext";

function world(roads: RouteWorld["roads"], areas: RouteWorld["areas"] = [], version: RouteWorld["version"] = ROUTE_WORLD_VERSION): RouteWorld {
  return { version, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -100, minZ: -300, maxX: 700, maxZ: 300 }, roads, rails: [], waterways: [], water: [], areas, buildings: [] };
}

test("parks and bridgeheads among paths are urban (kerbed), open fields country", () => {
  const points = Array.from({ length: 60 }, (_, i) => ({ x: i * 10, z: 0 }));
  // A web of paths round x 0..200, nothing round x 400..600.
  const paths: RouteWorld["roads"] = [];
  for (let k = -3; k <= 3; k++) paths.push({ kind: RoadKind.Footway, width: 1.8, pts: [0, k * 12, 200, k * 12] }, { kind: RoadKind.Footway, width: 1.8, pts: [k * 30 + 100, -40, k * 30 + 100, 40] });
  const flags = rideTownFlags(points, 10, false, world(paths, [{ kind: AreaKind.Residential, seed: 1, rings: [[900, -50, 1000, -50, 1000, 50, 900, 50]] }]));
  expect(flags[5]).toBe(RidePlace.Urban); expect(flags[50]).toBe(RidePlace.Country);
});

test("regular roads keep carriageway width in cached and older worlds", () => {
  const roads = [{ kind: RoadKind.Minor, width: 5, pts: [0, 0, 100, 0] }];
  expect(calibratedWorld(world(roads, [], 2)).roads[0].width).toBe(6.5);
  const fitted = calibratedWorld(world(roads));
  expect(fitted.roads[0].width).toBe(6.5);
  expect(calibratedWorld(fitted)).toBe(fitted);
});

test("widening shares the riding bounds and leaves mapped sidewalk outer edges fixed", () => {
  const source = world([
    {kind:RoadKind.Tertiary,width:2.3,pts:[0,0,100,0],sec:[0]},
    {kind:RoadKind.Cycleway,width:3,pts:[0,12,100,12]},
    {kind:RoadKind.Service,width:3.6,tunnel:1,pts:[0,20,100,20]},
  ]);
  source.sections=[{oneway:1,lanes:1,walk:[0,0,3,5]}];
  const result=calibratedWorld(source),road=result.roads[0],walk=result.sections![road.sec![0]].walk!;
  expect(road.width).toBe(4.25);
  expect(road.width/2+walk[3]).toBeCloseTo(2.3/2+5,6);
  expect(walk.slice(0,2)).toEqual([0,0]);
  expect(result.roads[1]).toBe(source.roads[1]);expect(result.roads[2]).toBe(source.roads[2]);
  expect(source.sections[0].walk).toEqual([0,0,3,5]);expect(source.roads[0].width).toBe(2.3);
  const raw=sampleControlStreets([{x:0,z:0,h:1.15,k:RoadKind.Tertiary,w:0},{x:100,z:0,h:1.15,k:RoadKind.Tertiary,w:0}],20,false,undefined,undefined,result.roads)!;
  const sections=rideSections(raw,5,false,null),lines=ridingLines(raw,false);
  expect(sections.half[10]).toBeCloseTo(road.width/2,5);
  expect(lines.limit[10]).toBeCloseTo(road.width/2-.35,5);
});
