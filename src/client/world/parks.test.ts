import { expect, test } from "bun:test";
import { pathHalf, WorldField } from "./worldField";
import { streetFurniture, type FurnitureContext } from "./streetFurniture";
import { QUAY_PROMENADE } from "./riverside";
import { parkFurniture, parkNet, type ParkKind, type ParkSpots, type RideRun } from "./parks";
import { AreaKind, BuildingKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldRoad } from "@shared/routeWorld";

// A town on a lake, nowhere in particular: a street along z = 0 with a sidewalk beside it (z = 8);
// south of it a mapped park (x −500..−100) and an unmapped town lawn (x −100..400) down to a
// lakeside walk (z = 270) 30 m from the shore (z = 300); in the park a walk across it (z = 150)
// and one down to the lake (x = −300), split where they cross, as maps split them; on the town
// lawn a walk along z = 120; a kiosk in the park. Town west of x = 400, country east of it.
const rect = (x0: number, z0: number, x1: number, z1: number) => [x0, z0, x1, z0, x1, z1, x0, z1];
const TREES: ParkKind[] = ["broadleaf", "poplar"];
const town = (x: number) => x < 400;
const bank = (x: number, z: number) => z > 300 ? Math.max(-6, -(z - 300)) : 0;
function lakeTown(opts: { walkZ?: number; reeds?: boolean } = {}): RouteWorld {
  const walkZ = opts.walkZ ?? 270;
  const road = (kind: RoadKind, width: number, pts: number[]): WorldRoad => ({ kind, width, pts });
  return {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
    roads: [
      road(RoadKind.Minor, 6, [-600, 0, 600, 0]),
      road(RoadKind.Footway, 2, [-500, 8, 380, 8]),
      road(RoadKind.Footway, 3, [-550, walkZ, -300, walkZ]), road(RoadKind.Footway, 3, [-300, walkZ, 550, walkZ]),
      road(RoadKind.Path, 2.5, [-500, 150, -300, 150]), road(RoadKind.Path, 2.5, [-300, 150, -100, 150]),
      road(RoadKind.Footway, 2, [-300, 20, -300, 150]), road(RoadKind.Footway, 2, [-300, 150, -300, walkZ]),
      road(RoadKind.Footway, 2, [-100, 120, 380, 120]),
    ],
    rails: [], waterways: [],
    water: [{ kind: AreaKind.Water, seed: 1, rings: [rect(-700, 300, 700, 900)], level: 0 }],
    areas: [
      { kind: AreaKind.Park, seed: 2, rings: [rect(-500, 10, -100, 300)] }, { kind: AreaKind.Grass, seed: 3, rings: [rect(-100, 10, 400, 300)] },
      ...(opts.reeds ? [{ kind: AreaKind.Wetland, seed: 4, rings: [rect(-700, 280, 700, 300)] }] : []),
    ],
    buildings: [{ ring: rect(-210, 60, -200, 70), height: 4, roof: RoofShape.Flat, kind: BuildingKind.Shed, seed: 5 }],
  };
}
const street = { town: (x: number) => town(x), ride: () => 99 };
function context(field: WorldField, cx: number, over: Partial<FurnitureContext> = {}): FurnitureContext {
  return { x0: cx * 512, z0: 0, x1: cx * 512 + 512, z1: 512, street, urban: x => town(x) ? .6 : 0, oldTown: () => 0, cover: (x, z) => field.coverAt(x, z), nearRide: () => false, ride: () => null, taken: [], lamps: [], height: bank, ...over };
}
/** Park furniture over the town's chunks (x −1024..512), each chunk as the terrain worker builds it: its meshes (the quays) first, then the streets' furniture, then the parks'. */
function furnish(field: WorldField, rideRuns: RideRun[] = [], over: Partial<FurnitureContext> = {}): ParkSpots {
  const all: ParkSpots = {};
  for (const cx of [-2, -1, 0]) {
    field.meshes(cx, 0, 512, bank, () => [0, 1, 0], () => false, street);
    const ctx = context(field, cx, over), spots = streetFurniture(field, ctx);
    for (const [k, v] of Object.entries(parkFurniture(field, ctx, spots, rideRuns))) (all[k as ParkKind] ??= []).push(...v);
  }
  return all;
}
const at = (spots: ParkSpots, kinds: ParkKind[]) => kinds.flatMap(k => { const l = spots[k] ?? [], r: { x: number; z: number; kind: ParkKind }[] = []; for (let i = 0; i < l.length; i += 4) r.push({ x: l[i], z: l[i + 1], kind: k }); return r; });

test("a town's lakeside walk 30 m inland gets a quay at the shore; not over a bank mapped reeds, nor with the walk 60 m off", () => {
  const quayAt = (w: RouteWorld) => { const f = new WorldField(w, bank); f.meshes(-1, 0, 512, bank, () => [0, 1, 0], () => false, street); return f.riverside.quayEdge(-250, 298, 8) < 0; };
  expect(quayAt(lakeTown())).toBe(true);
  expect(quayAt(lakeTown({ reeds: true }))).toBe(false);
  expect(quayAt(lakeTown({ walkZ: 240 }))).toBe(false);
});

test("park walks: paths joined where they run straight on, junctions where they cross; the sidewalk is a park's edge, not a walk", () => {
  const field = new WorldField(lakeTown(), bank), net = parkNet(field, street, x => town(x) ? .6 : 0);
  const along = (z: number) => net.walks.filter(w => !w.edge && w.z.every(v => Math.abs(v - z) < .5));
  // The park's cross walk (two lines) is one 400 m main walk; the path to the lake one 250 m walk.
  expect(along(150).map(w => Math.round(w.length))).toEqual([400]);
  expect(along(150)[0].main).toBe(true);
  expect(net.walks.filter(w => !w.edge && w.x.every(v => Math.abs(v + 300) < .5)).map(w => Math.round(w.length))).toEqual([250]);
  expect(net.junctions.some(j => Math.hypot(j.x + 300, j.z - 150) < .5 && j.arms.length === 4)).toBe(true);
  expect(net.junctions.some(j => Math.hypot(j.x + 300, j.z - 270) < .5 && j.arms.length === 3)).toBe(true);
  // The sidewalk by the street: an edge, with the lawn on its south side.
  expect(net.walks.filter(w => w.edge).every(w => w.z.every(v => Math.abs(v - 8) < .5))).toBe(true);
  expect(along(8).length).toBe(0);
  // Park land: the mapped park, the town lawn; not the country east of town, not the street.
  expect(net.park(-300, 100)).toBe(true);
  expect(net.park(200, 200)).toBe(true);
  expect(net.park(620, 200)).toBe(false);
});

test("park furniture: lamps along walks, benches with bins on the town lawn, allées on main walks, trees out on the lawns; nothing on paths, water, buildings or out of town", () => {
  const field = new WorldField(lakeTown(), bank), spots = furnish(field);
  const lamps = at(spots, ["lamp", "lantern"]), benches = at(spots, ["bench"]), bins = at(spots, ["bin"]), trees = at(spots, TREES), bushes = at(spots, ["bush"]);
  // Lamps along the town lawn's walk (z = 120, x −100..380): one side, about every 30 m.
  const walkLamps = lamps.filter(l => Math.abs(l.z - 120) < 3).sort((a, b) => a.x - b.x);
  expect(walkLamps.length).toBeGreaterThanOrEqual(13);
  expect(new Set(walkLamps.map(l => Math.sign(l.z - 120))).size).toBe(1);
  for (let i = 1; i < walkLamps.length; i++) expect(walkLamps[i].x - walkLamps[i - 1].x).toBeGreaterThan(20);
  // Benches with a bin beside each on the town lawn, 60–80 m apart along its walk; not on the
  // mapped park's walks (the streets' furniture seats those).
  const walkBenches = benches.filter(b => Math.abs(b.z - 120) < 3 && b.x > -90).sort((a, b) => a.x - b.x);
  expect(walkBenches.length).toBeGreaterThanOrEqual(5);
  for (let i = 1; i < walkBenches.length; i++) expect(walkBenches[i].x - walkBenches[i - 1].x).toBeGreaterThanOrEqual(59);
  for (const b of walkBenches) expect(bins.some(n => Math.hypot(n.x - b.x, n.z - b.z) < 1.6)).toBe(true);
  // The park's cross walk is an allée: trees both sides, one species, every 12 m, open at the junction.
  const cross = field.streetsIn(-500, 140, -100, 160).find(l => l.kind === RoadKind.Path)!, allee = trees.filter(t => Math.abs(Math.abs(t.z - 150) - (pathHalf(cross) + 2.6)) < .1 && t.x > -495 && t.x < -105);
  expect(allee.filter(t => t.z > 150).length).toBeGreaterThanOrEqual(20);
  expect(allee.filter(t => t.z < 150).length).toBeGreaterThanOrEqual(20);
  expect(new Set(allee.map(t => t.kind)).size).toBe(1);
  expect(allee.some(t => Math.abs(t.x + 300) < 9)).toBe(false);
  // The street's sidewalk along the lawns: one row of trees on the lawn side, none on the street's.
  const edge = trees.filter(t => t.z > 8 && t.z < 20);
  expect(edge.length).toBeGreaterThanOrEqual(20);
  expect(trees.some(t => t.z < 8 && t.x > -500 && t.x < 380)).toBe(false);
  // Trees out on the lawns, clear of the walks.
  expect(trees.filter(t => t.z > 30 && t.z < 250 && Math.abs(t.z - 150) > 8 && Math.abs(t.z - 120) > 8 && Math.abs(t.x + 300) > 8).length).toBeGreaterThan(15);
  // Nothing on paths or streets (lamps and seats at their edge), in the water, the kiosk, the quay's promenade or out of town.
  for (const s of [...lamps, ...benches, ...bins, ...trees, ...bushes]) {
    expect(field.pavedEdge(s.x, s.z, 4, street.town)).toBeGreaterThan(.2);
    expect(field.roadEdge(s.x, s.z, 4)).toBeGreaterThan(.2);
    expect(field.waterLevelAt(s.x, s.z)).toBeUndefined();
    expect(field.inBuilding(s.x, s.z)).toBe(false);
    // Town lawns reach 100 m (a town cell of 32 m) beyond the town's edge.
    expect(s.x).toBeLessThan(400 + 100 + 32);
    // Inland of the quay's promenade (QUAY_PROMENADE wide along the shore, z = 300, x −700..700).
    if (s.x > -700) expect(s.z).toBeLessThan(300 - QUAY_PROMENADE);
  }
  for (const t of trees) expect(field.shoreEdge(t.x, t.z, 8)).toBeGreaterThanOrEqual(8);
  // Standing apart: no two trees closer than 2.5 m, no two lights closer than 12 m.
  for (let i = 0; i < trees.length; i++) for (let k = i + 1; k < trees.length; k++) expect(Math.hypot(trees[i].x - trees[k].x, trees[i].z - trees[k].z)).toBeGreaterThan(2.5);
  for (let i = 0; i < lamps.length; i++) for (let k = i + 1; k < lamps.length; k++) expect(Math.hypot(lamps[i].x - lamps[k].x, lamps[i].z - lamps[k].z)).toBeGreaterThanOrEqual(12);
});

test("park furniture is the same whichever chunk builds it: the rhythm runs on across a chunk's edge", () => {
  // The town lawn's walk crosses x = 0 (chunks −1 and 0): its lamps keep their spacing there.
  const field = new WorldField(lakeTown(), bank), lamps = at(furnish(field), ["lamp"]).filter(l => Math.abs(l.z - 120) < 3).sort((a, b) => a.x - b.x);
  const gaps = lamps.slice(1).map((l, i) => l.x - lamps[i].x), across = lamps.findIndex(l => l.x >= 0);
  expect(across).toBeGreaterThan(0);
  expect(gaps[across - 1]).toBeCloseTo(30, 0);
  // And built again (a new worker), the same spots.
  const again = at(furnish(new WorldField(lakeTown(), bank)), ["lamp"]).filter(l => Math.abs(l.z - 120) < 3).sort((a, b) => a.x - b.x);
  expect(again).toEqual(lamps);
});

test("the ride along a lawn: a row of trees each side at the route's own distance, clear of its bed", () => {
  // The ride north (+z) along x = 200 over the town lawn, 2 m half wide, at route distance 1000–1250.
  const ride: RideRun[] = [{ x: [200, 200], z: [20, 270], h: [2, 2], s: [1000, 1250] }];
  const nearRide = (x: number, _z: number, m: number) => Math.abs(x - 200) < m + 2.5;
  const field = new WorldField(lakeTown(), bank), trees = at(furnish(field, ride, { nearRide }), TREES).filter(t => t.z > 20 && t.z < 250 && Math.abs(t.x - 200) < 12);
  // The row: 2.5 m of bed and 2.6 m beyond, 5.1 m from the ride's centre (further out by 1.5 m
  // steps, up to 6 m, where something stands there already), at multiples of 12 m of route
  // distance (z = 20 + 12k − 1000).
  const onRow = (t: { x: number; z: number }) => { const off = Math.abs(t.x - 200) - 5.1, m = ((t.z - 20 + 1000) % 12 + 12) % 12; return off > -.01 && off < 6.01 && Math.abs(off / 1.5 - Math.round(off / 1.5)) < .01 && Math.min(m, 12 - m) < .01; };
  for (const side of [1, -1]) {
    const r = trees.filter(t => Math.sign(t.x - 200) === side && onRow(t));
    expect(r.length).toBeGreaterThanOrEqual(15);
    expect(r.filter(t => Math.abs(Math.abs(t.x - 200) - 5.1) < .01).length).toBeGreaterThan(r.length * .75);
  }
  expect(trees.some(t => nearRide(t.x, t.z, 1.6))).toBe(false);
});

test("walk half widths: the painted half of a park's footway", () => {
  // The lamps' setback is measured from pathHalf; a 2 m footway paints wider than its mapped width.
  const field = new WorldField(lakeTown(), bank);
  const line = field.streetsIn(-100, 110, 380, 130).find(l => l.kind === RoadKind.Footway && Math.abs(l.z[0] - 120) < .5)!;
  const lamps = at(furnish(field), ["lamp"]).filter(l => Math.abs(l.z - 120) < 3);
  for (const l of lamps) expect(Math.abs(l.z - 120)).toBeCloseTo(pathHalf(line) + .6, 1);
});
