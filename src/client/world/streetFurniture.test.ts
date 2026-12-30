import { expect, test } from "bun:test";
import { SIDEWALK_WIDTH, WorldField } from "./worldField";
import { insideConvex, junctionAreas, lampStyle, mainJunctions, oldTownWeight, streetFurniture, streetSection, type FurnitureContext, type FurnitureKind } from "./streetFurniture";
import { streetLights } from "./streetLights";
import { parapetFace } from "./riverside";
import { AreaKind, BuildingKind, RoadKind, RoofShape, roadWidth, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldBuilding, type WorldRoad } from "@shared/routeWorld";

const square = (x: number, z: number, s: number) => [x, z, x + s, z, x + s, z + s, x, z + s];
function world(roads: WorldRoad[], extra: Partial<RouteWorld> = {}): RouteWorld {
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [], ...extra };
}
/** A dense town chunk (0..512) with no ride, unless the test says otherwise. */
function context(field: WorldField, over: Partial<FurnitureContext> = {}): FurnitureContext {
  return { x0: 0, z0: 0, x1: 512, z1: 512, street: { town: () => true, ride: () => 99 }, urban: () => 1, oldTown: () => 0, cover: () => AreaKind.Residential, nearRide: () => false, ride: () => null, taken: [], lamps: [], ...over };
}
const spots = (out: Partial<Record<FurnitureKind, number[]>>, kind: FurnitureKind) => { const list = out[kind] ?? [], r: { x: number; z: number; yaw: number; y: number }[] = []; for (let i = 0; i < list.length; i += 4) r.push({ x: list[i], z: list[i + 1], yaw: list[i + 2], y: list[i + 3] }); return r; };
/** The direction an asset faces (its +x) for a yaw. */
const faces = (yaw: number) => ({ x: Math.cos(yaw), z: -Math.sin(yaw) });
/** Two secondary streets crossing at (200, 200), split into four arms at the junction, as the road graph leaves them. */
const crossroads = (): WorldRoad[] => [[200, 0, 200, 200], [200, 200, 200, 400], [0, 200, 200, 200], [200, 200, 400, 200]].map(pts => ({ kind: RoadKind.Secondary, width: 7, pts }));
/** The ride along x = 200 (northward, +z) as a main street 4.4 m half wide. */
const rideAlong = (x = 200, half = 4.4) => (px: number, pz: number) => ({ x, z: pz, dx: 0, dz: 1, half, d: Math.abs(px - x) });
/** A block of shops (flat roof, 12 m) at x = 108..132 on a street at x = 100. */
const shopBlock = (seed: number, z: number): WorldBuilding => ({ ring: square(108, z, 24), height: 12, roof: RoofShape.Flat, kind: BuildingKind.Block, seed });

test("the street cross-section: carriageway half width and the class's sidewalk in town, the ridden street's as any other's", () => {
  const field = new WorldField(world([{ kind: RoadKind.Secondary, width: 7, pts: [100, 0, 100, 400] }, { kind: RoadKind.Minor, width: 5.5, pts: [300, 0, 300, 400] }, { kind: RoadKind.Tertiary, width: 8, pts: [450, 0, 450, 400], ride: 1 }]), () => 0);
  const [secondary, minor, ridden] = field.streetsIn(0, 0, 512, 512).sort((a, b) => a.x[0] - b.x[0]), town = { town: () => true, ride: () => 99 };
  expect(streetSection(secondary, 3, town)).toEqual({ kerb: 3.5, walk: SIDEWALK_WIDTH[RoadKind.Secondary]! });
  // A minor street still at the old 5.5 m class width takes today's (3 m lanes).
  expect(streetSection(minor, 3, town)).toEqual({ kerb: roadWidth(RoadKind.Minor) / 2, walk: SIDEWALK_WIDTH[RoadKind.Minor]! });
  expect(streetSection(minor, 3, { town: () => false, ride: () => 99 }).walk).toBe(0);
  // The ride on a street changes nothing: its mapped width and its class's sidewalk.
  expect(streetSection(minor, 3, { town: () => true, ride: () => 0, rideHalf: () => 4 }).kerb).toBe(roadWidth(RoadKind.Minor) / 2);
  expect(ridden.ride).toBe(true);
  expect(streetSection(ridden, 3, { town: () => true, ride: () => 0 })).toEqual({ kerb: 4, walk: SIDEWALK_WIDTH[RoadKind.Tertiary]! });
});

test("old town: where pedestrian streets cluster; nowhere else", () => {
  const roads: WorldRoad[] = [];
  for (let k = 0; k < 6; k++) roads.push({ kind: RoadKind.Pedestrian, width: 4, pts: [0, k * 25, 150, k * 25] }, { kind: RoadKind.Pedestrian, width: 4, pts: [k * 25, 0, k * 25, 150] });
  const old = oldTownWeight(world(roads));
  expect(old(75, 75)).toBeGreaterThan(.9);
  expect(old(700, 700)).toBe(0);
});

test("junctions of two main streets: four arms at a crossroads; none where a side street or the same street meets", () => {
  const field = new WorldField(world(crossroads()), () => 0), js = mainJunctions(field, context(field));
  expect(js.length).toBe(1);
  expect(Math.hypot(js[0].x - 200, js[0].z - 200)).toBeLessThan(1);
  expect(js[0].arms.length).toBe(4);
  for (const arm of js[0].arms) expect(arm.kerb).toBe(3.5);
  // A secondary with a minor side street, and a secondary continuing in two pieces: no junction.
  const side = new WorldField(world([{ kind: RoadKind.Secondary, width: 7, pts: [200, 0, 200, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [200, 200, 200, 400] }, { kind: RoadKind.Minor, width: 5.5, pts: [200, 200, 400, 200] }]), () => 0);
  expect(mainJunctions(side, context(side)).length).toBe(0);
  // The ridden street (flagged) as a main street makes the side street's end a junction, its arms
  // marked as the ride's; as a village street it does not.
  const tee = (ridden: WorldRoad) => { const f = new WorldField(world([{ kind: RoadKind.Tertiary, width: 6.5, pts: [200, 200, 400, 200] }, ridden]), () => 0); return mainJunctions(f, context(f)); };
  const main = tee({ kind: RoadKind.Secondary, width: 8.8, pts: [200, 0, 200, 400], ride: 1 });
  expect(main[0]?.arms.length).toBe(3); expect(main[0].arms.filter(a => a.ride).length).toBe(2);
  expect(tee({ kind: RoadKind.Minor, width: 7.5, pts: [200, 0, 200, 400], ride: 1 }).length).toBe(0);
});

test("traffic signals: one per arm at a main crossroads in town, on the pavement right of the approach, facing it; none in open country", () => {
  const field = new WorldField(world(crossroads()), () => 0), signals = spots(streetFurniture(field, context(field)), "signal");
  expect(signals.length).toBe(4);
  for (const s of signals) {
    expect(field.carriagewayEdge(s.x, s.z, 8)).toBeGreaterThan(.3);
    const d = Math.hypot(s.x - 200, s.z - 200);
    expect(d).toBeGreaterThan(4); expect(d).toBeLessThan(15); // at the corner, never mid-block
    // It faces out along its arm (toward approaching traffic), and stands right of that traffic.
    const f = faces(s.yaw), ux = Math.abs(s.x - 200) > Math.abs(s.z - 200) ? Math.sign(s.x - 200) : 0, uz = ux ? 0 : Math.sign(s.z - 200);
    expect(f.x * ux + f.z * uz).toBeGreaterThan(.99);
    expect((s.x - 200) * uz + (s.z - 200) * -ux).toBeGreaterThan(3);
  }
  expect(spots(streetFurniture(field, context(field, { urban: () => .2 })), "signal").length).toBe(0);
});

test("guard railings: on wide main streets, along the kerb just behind each signal, away from the junction; none on narrower ones", () => {
  const wide = crossroads().map(r => ({ ...r, kind: RoadKind.Primary, width: 9 })), field = new WorldField(world(wide), () => 0), out = streetFurniture(field, context(field));
  const rails = spots(out, "railing"), signals = spots(out, "signal");
  expect(signals.length).toBe(4); expect(rails.length).toBe(8);
  for (const r of rails) {
    // 0.3 m behind the kerb (x or z = 200 ± 4.8), the panel along it, beyond its arm's signal.
    const alongX = Math.abs(r.z - 200) < Math.abs(r.x - 200), off = alongX ? Math.abs(r.z - 200) : Math.abs(r.x - 200), out = alongX ? Math.abs(r.x - 200) : Math.abs(r.z - 200);
    expect(off).toBeCloseTo(4.8, 3);
    expect(Math.abs(alongX ? faces(r.yaw).z : faces(r.yaw).x)).toBeGreaterThan(.99);
    const signal = signals.find(s => alongX ? Math.abs(s.z - r.z) < .5 && Math.sign(s.x - 200) === Math.sign(r.x - 200) : Math.abs(s.x - r.x) < .5 && Math.sign(s.z - 200) === Math.sign(r.z - 200))!;
    expect(out).toBeGreaterThan((alongX ? Math.abs(signal.x - 200) : Math.abs(signal.z - 200)) + 1.9);
  }
  const narrow = new WorldField(world(crossroads()), () => 0);
  expect(spots(streetFurniture(narrow, context(narrow)), "railing").length).toBe(0);
});

test("a direction sign stands before some signalled junctions the ride approaches, on its right kerb, facing the rider", () => {
  // The ride runs north along x = 200 through a crossing main street at z = 200 + 40k; half of such
  // junctions (by position) carry a sign.
  // (The ridden street is one of the mapped roads, flagged.)
  const roads: WorldRoad[] = [{ kind: RoadKind.Secondary, width: 8.8, pts: [200, -20, 200, 460], ride: 1 }];
  for (let k = 0; k < 8; k++) roads.push({ kind: RoadKind.Secondary, width: 7, pts: [0, 40 + 50 * k, 196, 40 + 50 * k] }, { kind: RoadKind.Secondary, width: 7, pts: [204, 40 + 50 * k, 400, 40 + 50 * k] });
  const field = new WorldField(world(roads), () => 0), ride = rideAlong(200, 4.4);
  const out = streetFurniture(field, context(field, { ride, nearRide: (x, _z, m) => Math.abs(x - 200) < m + 4.4 })), signs = spots(out, "directionSign");
  expect(signs.length).toBeGreaterThanOrEqual(1); expect(signs.length).toBeLessThanOrEqual(6);
  for (const s of signs) {
    // Right of a rider going north (+z) is -x, off the kerb; 22 m before the junction; facing back down the ride.
    expect(s.x).toBeLessThan(200 - 4.4); expect(s.x).toBeGreaterThan(200 - 6.5);
    expect((s.z - 40) % 50).toBeGreaterThan(50 - 23); expect((s.z - 40) % 50).toBeLessThan(50 - 21);
    expect(faces(s.yaw).z).toBeLessThan(-.99);
  }
});

test("crossing signs: on both kerbs beside a zebra on a main street, facing opposite ways, off its landing; not on a side street", () => {
  // A tertiary street ending on a minor street at z = 200 (a zebra there), open at z = 0.
  const field = new WorldField(world([{ kind: RoadKind.Tertiary, width: 6.5, pts: [100, 0, 100, 200] }, { kind: RoadKind.Minor, width: 5.5, pts: [0, 200, 300, 200] }]), () => 0);
  const signs = spots(streetFurniture(field, context(field)), "crossingSign"), [zebra] = field.crossingSites(field.streetsIn(99, 100, 101, 101).find(l => l.kind === RoadKind.Tertiary)!, { town: () => true, ride: () => 99 });
  expect(signs.length).toBe(2);
  expect(Math.sign(signs[0].x - 100)).toBe(-Math.sign(signs[1].x - 100));
  for (const s of signs) {
    expect(s.z).toBeGreaterThan(185); expect(s.z).toBeLessThan(197);
    expect(Math.abs(s.z - zebra.z)).toBeGreaterThan(1.9);
    expect(Math.abs(Math.abs(s.x - 100) - 3.85)).toBeLessThan(.01);
    expect(Math.abs(faces(s.yaw).z)).toBeGreaterThan(.99);
  }
  expect(faces(signs[0].yaw).z * faces(signs[1].yaw).z).toBeLessThan(0);
});

test("park benches beside a path 26–38 m apart, never on it, facing it; a bin beside every other one", () => {
  const field = new WorldField(world([{ kind: RoadKind.Footway, width: 1.8, pts: [0, 100, 400, 100] }]), () => 0);
  const out = streetFurniture(field, context(field, { cover: () => AreaKind.Park })), benches = spots(out, "bench").sort((a, b) => a.x - b.x);
  expect(benches.length).toBeGreaterThanOrEqual(9); expect(benches.length).toBeLessThanOrEqual(16);
  for (let i = 0; i < benches.length; i++) {
    const b = benches[i];
    expect(Math.abs(b.z - 100)).toBeGreaterThan(1.6); expect(Math.abs(b.z - 100)).toBeLessThan(2.2);
    expect(field.roadEdge(b.x, b.z, 4)).toBeGreaterThan(.15);
    expect(faces(b.yaw).z * Math.sign(100 - b.z)).toBeGreaterThan(.99);
    if (i) { expect(b.x - benches[i - 1].x).toBeGreaterThan(25.9); expect(b.x - benches[i - 1].x).toBeLessThan(38.1); }
  }
  expect(spots(out, "bin").length).toBeGreaterThanOrEqual(Math.floor(benches.length / 2) - 1);
  // The same path through a housing estate: no benches.
  expect(spots(streetFurniture(field, context(field)), "bench").length).toBe(0);
});

test("a promenade on a town quay: lamps, trees in square planters and block benches in one line 2 m out on the water side", () => {
  // A footway 6 m off the shore (z = 200) of a town river: a quay.
  const w = world([{ kind: RoadKind.Footway, width: 2.5, pts: [0, 206, 400, 206] }], { water: [{ kind: AreaKind.Water, seed: 1, rings: [square(0, 0, 400).map((v, i) => i % 2 ? v * .5 : v)], level: -2 }] });
  const field = new WorldField(w, () => 0), out = streetFurniture(field, context(field)), along = (s: { x: number }) => s.x > 1 && s.x < 399;
  const lamps = spots(out, "lamp").filter(along), benches = spots(out, "benchBlock").filter(along), trees = spots(out, "planterTree").filter(along);
  expect(lamps.length).toBeGreaterThanOrEqual(10); expect(benches.length).toBeGreaterThanOrEqual(10); expect(trees.length).toBeGreaterThanOrEqual(20);
  expect(spots(out, "broadleaf").length + spots(out, "bench").length + spots(out, "lantern").length).toBe(0);
  // One line 2 m out from the path's edge, between it and the quay wall line (0.1–0.6 m in from the shore).
  for (const s of [...lamps, ...benches, ...trees]) expect(s.z).toBeCloseTo(206 - 1.25 - 2, 3);
  for (const l of lamps) expect(faces(l.yaw).z).toBeGreaterThan(.99);  // the arm over the path
  for (const b of benches) expect(Math.abs(faces(b.yaw).z)).toBeGreaterThan(.99);
  const line = [...lamps, ...benches, ...trees].sort((a, b) => a.x - b.x);
  for (let i = 1; i < line.length; i++) expect(line[i].x - line[i - 1].x).toBeGreaterThan(7.9);
  // Out of town (no blocks at it nor inland): none.
  const country = streetFurniture(field, context(field, { street: { town: () => false, ride: () => 99 }, urban: () => 0 }));
  expect(spots(country, "lamp").length + spots(country, "benchBlock").length + spots(country, "planterTree").length).toBe(0);
});

test("a riverside quay: planters, lamps and block benches stand on its slabs 2 m in from the parapet, in the pillars' rhythm", () => {
  // A lake (level −4) whose bank falls 1 m per metre from the shore (z = 150) to a bed 6 m down, and
  // a town footway 4 m off it: the riverside builds a quay (parapet land face at z ≈ 152.3).
  const w = world([{ kind: RoadKind.Footway, width: 2.5, pts: [250, 146, 350, 146] }], { water: [{ kind: AreaKind.Water, seed: 1, rings: [square(250, 150, 100)], level: -4 }] });
  const bank = (x: number, z: number) => x > 250 && x < 350 && z > 150 && z < 250 ? Math.max(-6, -(Math.min(z - 150, 250 - z, x - 250, 350 - x))) : 0;
  const field = new WorldField(w, bank), town = { town: () => true, ride: () => 99 };
  const [run] = field.riverside.quays(0, 0, 512, 512, bank, town, () => false), face = 150 - parapetFace(run[run.length >> 1]);
  const out = streetFurniture(field, context(field, { street: town, height: bank }));
  const trees = spots(out, "planterTree"), lamps = spots(out, "lamp"), benches = spots(out, "benchBlock");
  expect(trees.length).toBeGreaterThanOrEqual(5); expect(lamps.length).toBeGreaterThanOrEqual(2); expect(benches.length).toBeGreaterThanOrEqual(2);
  for (const s of [...trees, ...lamps, ...benches]) {
    // On the deck (its slabs at the promenade's height), 2 m in from the parapet's land face
    // (where the wall curves back to the shore at the run's ends, following it).
    if (s.x > 264 && s.x < 336) expect(s.z).toBeCloseTo(face - 2, 1);
    expect(s.z).toBeLessThan(150.6); expect(s.z).toBeGreaterThan(146 + 1.25 + .4);
    expect(s.y).toBeCloseTo(run[0].y, 3);
    expect(s.x).toBeGreaterThan(250); expect(s.x).toBeLessThan(350);
  }
  for (const b of benches) expect(faces(b.yaw).z).toBeGreaterThan(.99);   // facing the water (+z)
  for (const l of lamps) expect(faces(l.yaw).z).toBeLessThan(-.99);        // the arm over the promenade
  // Trees mid-way between pillars (every 14 m of shore), lamps and benches before them in turn.
  const all = [...trees, ...lamps, ...benches].sort((a, b) => a.x - b.x);
  for (let i = 1; i < all.length; i++) expect(all[i].x - all[i - 1].x).toBeGreaterThan(5);
  // No grass-bank furniture along the same footway, nor a second rhythm.
  expect(spots(out, "broadleaf").length + spots(out, "bench").length).toBe(0);
});

test("a promenade on a grass bank: its trees grow in the ground, further back; the inner of two paths gets nothing", () => {
  // Two footways along a river, 18 m and 27 m off the shore, over grass, with town inland.
  const w = world([{ kind: RoadKind.Footway, width: 2.5, pts: [0, 218, 400, 218] }, { kind: RoadKind.Footway, width: 2.5, pts: [0, 227, 400, 227] }], { water: [{ kind: AreaKind.Water, seed: 1, rings: [square(0, 0, 400).map((v, i) => i % 2 ? v * .5 : v)], level: -2 }] });
  const field = new WorldField(w, () => 0), out = streetFurniture(field, context(field, { cover: () => AreaKind.Grass, street: { town: (_x, z) => z > 250, ride: () => 99 }, urban: (_x, z) => z > 250 ? 1 : 0 }));
  const trees = spots(out, "broadleaf"), benches = spots(out, "bench");
  expect(spots(out, "planterTree").length + spots(out, "benchBlock").length).toBe(0);
  for (const l of spots(out, "lamp")) expect(218 - l.z).toBeCloseTo(1.25 + .6, 3);
  expect(trees.length).toBeGreaterThanOrEqual(15); expect(benches.length).toBeGreaterThanOrEqual(8);
  for (const s of [...trees, ...benches]) expect(s.z).toBeLessThan(218);
  for (const t of trees) expect(218 - t.z).toBeGreaterThan(3.5);
});

test("a pedestrian street's mouth on a street gets a row of bollards across it, off the carriageway; its dead end none", () => {
  const field = new WorldField(world([{ kind: RoadKind.Pedestrian, width: 4, pts: [100, 50, 100, 200] }, { kind: RoadKind.Minor, width: 5.5, pts: [0, 200, 300, 200] }]), () => 0);
  const out = streetFurniture(field, context(field)), bollards = spots(out, "bollard");
  expect(bollards.length).toBe(3);
  const z = bollards[0].z;
  for (const b of bollards) { expect(Math.abs(b.z - z)).toBeLessThan(.01); expect(b.z).toBeLessThan(200 - 2.75 - 2.8); expect(b.z).toBeGreaterThan(185); }
  expect(Math.max(...bollards.map(b => b.x)) - Math.min(...bollards.map(b => b.x))).toBeGreaterThan(2.5);
  // Lanterns light the pedestrian street, at its edges.
  const lanterns = spots(out, "lantern");
  expect(lanterns.length).toBeGreaterThanOrEqual(5);
  for (const l of lanterns) expect(Math.abs(Math.abs(l.x - 100) - 2.45)).toBeLessThan(.05);
});

test("a cycle track's street entrance gets one post in its middle, off the street's sidewalk; none where the ride uses it", () => {
  const roads: WorldRoad[] = [{ kind: RoadKind.Cycleway, width: 2.5, pts: [100, 50, 100, 200] }, { kind: RoadKind.Minor, width: 5.5, pts: [0, 200, 300, 200] }];
  const field = new WorldField(world(roads), () => 0), bollards = spots(streetFurniture(field, context(field)), "post");
  expect(bollards.length).toBe(1);
  expect(bollards[0].x).toBeCloseTo(100, 3); expect(200 - 2.75 - bollards[0].z).toBeGreaterThan(2.9); expect(200 - 2.75 - bollards[0].z).toBeLessThan(4);
  const ridden = streetFurniture(field, context(field, { nearRide: (x, _z, m) => Math.abs(x - 100) < m + 1.75 }));
  expect(spots(ridden, "post").length).toBe(0);
  // A short connector is no route: no post.
  const short = new WorldField(world([{ kind: RoadKind.Cycleway, width: 2.5, pts: [100, 185, 100, 200] }, roads[1]]), () => 0);
  expect(spots(streetFurniture(short, context(short)), "post").length).toBe(0);
});

test("posts line a cycle track's verge toward a street every 9 m; none on its other side, nor where a boulevard median hedge stands", () => {
  // A cycle track along x = 100 and a tertiary street 5 m of verge away (carriageway edge x = 107.25).
  const track: WorldRoad = { kind: RoadKind.Cycleway, width: 2.5, pts: [100, 0, 100, 400] };
  const field = new WorldField(world([track, { kind: RoadKind.Tertiary, width: 6.5, pts: [110.5, 0, 110.5, 400] }]), () => 0), posts = spots(streetFurniture(field, context(field)), "post").sort((a, b) => a.z - b.z);
  expect(posts.length).toBeGreaterThanOrEqual(38); expect(posts.length).toBeLessThanOrEqual(45);
  for (const p of posts) expect(p.x).toBeCloseTo(100 + 1.25 + .45, 3);
  for (let i = 1; i < posts.length; i++) expect(posts[i].z - posts[i - 1].z).toBeGreaterThan(8.9);
  // Beside a secondary the verge carries the boulevard's median hedge: no posts.
  const boulevard = new WorldField(world([track, { kind: RoadKind.Secondary, width: 7, pts: [110.75, 0, 110.75, 400] }]), () => 0);
  expect(spots(streetFurniture(boulevard, context(boulevard)), "post").length).toBe(0);
  // The ridden cycle track (flagged) gets them as any other; the ridden street itself none.
  const street: WorldRoad = { kind: RoadKind.Tertiary, width: 6.5, pts: [110.5, 0, 110.5, 400] };
  const rideCtx = (field: WorldField, x: number, half: number) => context(field, { ride: (px, z) => ({ x, z, dx: 0, dz: 1, half, d: Math.abs(px - x) }), nearRide: (px, _z, m) => Math.abs(px - x) < m + half });
  const ridden = new WorldField(world([{ ...track, ride: 1 }, street]), () => 0);
  expect(spots(streetFurniture(ridden, rideCtx(ridden, 100, 1.25)), "post").length).toBeGreaterThanOrEqual(38);
  const onStreet = new WorldField(world([{ ...street, ride: 1 }]), () => 0);
  expect(spots(streetFurniture(onStreet, rideCtx(onStreet, 110.5, 3.25)), "post").length).toBe(0);
});

test("shops: kerb bollards before some blocks and a bike rack before a few, on the sidewalk; none before houses, at a drive or on a cycle track", () => {
  // Shop blocks along a secondary street (carriageway edge x = 103.5, sidewalk 3.2 m) and houses further on.
  const blocks = Array.from({ length: 14 }, (_, k) => shopBlock(k + 1, 20 + k * 26)), houses = [{ ring: square(108, 400, 20), height: 6, roof: RoofShape.Gable, kind: BuildingKind.House, seed: 99 }];
  const roads: WorldRoad[] = [{ kind: RoadKind.Secondary, width: 7, pts: [100, 0, 100, 440] }, { kind: RoadKind.Service, width: 3.5, pts: [100, 150, 140, 150] }];
  const field = new WorldField(world(roads, { buildings: [...blocks, ...houses] }), () => 0), out = streetFurniture(field, context(field));
  const bollards = spots(out, "bollard"), racks = spots(out, "bikeRack");
  expect(bollards.length).toBeGreaterThanOrEqual(8); expect(racks.length).toBeGreaterThanOrEqual(1); expect(racks.length).toBeLessThanOrEqual(8);
  for (const b of bollards) {
    expect(b.x).toBeCloseTo(103.9, 3);
    expect(b.z).toBeLessThan(400);                       // before shops, not houses
    expect(Math.abs(b.z - 150)).toBeGreaterThan(1.75 + 1.2); // clear of the drive
    // In front of a shop block.
    expect(blocks.some(bl => b.z > bl.ring[1] - 3.3 && b.z < bl.ring[5] + 3.3)).toBe(true);
  }
  for (const r of racks) { expect(r.x).toBeCloseTo(104.6, 3); expect(Math.abs(faces(r.yaw).x)).toBeGreaterThan(.99); }
  // A cycle track along the kerb: no bollards on it.
  const lane = new WorldField(world([...roads, { kind: RoadKind.Cycleway, width: 2, pts: [104.5, 0, 104.5, 440] }], { buildings: blocks }), () => 0);
  expect(spots(streetFurniture(lane, context(lane)), "bollard").length).toBe(0);
});

test("kerb bollards before some blocks without shops in dense town only; none before houses", () => {
  // Blocks set 6.5 m back from the carriageway (no shops), behind a secondary street's sidewalk.
  const blocks = Array.from({ length: 14 }, (_, k): WorldBuilding => ({ ring: square(110, 20 + k * 26, 24), height: 12, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: k + 1 }));
  const field = new WorldField(world([{ kind: RoadKind.Secondary, width: 7, pts: [100, 0, 100, 400] }], { buildings: blocks }), () => 0);
  for (const b of blocks) expect(field.shopFront(b)).toBeNull();
  const dense = spots(streetFurniture(field, context(field)), "bollard");
  expect(dense.length).toBeGreaterThanOrEqual(4); expect(dense.length).toBeLessThan(40);
  for (const b of dense) expect(b.x).toBeCloseTo(103.9, 3);
  // In rows (three or more, 6.5 m apart), never a lone bollard.
  for (const b of dense) expect(dense.filter(o => o !== b && Math.abs(o.z - b.z) < 6.6).length).toBeGreaterThanOrEqual(1);
  expect(spots(streetFurniture(field, context(field, { urban: () => .5 })), "bollard").length).toBe(0);
});

test("nothing stands on or beside the ridden road", () => {
  const field = new WorldField(world([...crossroads(), { kind: RoadKind.Footway, width: 1.8, pts: [0, 100, 400, 100] }, { kind: RoadKind.Pedestrian, width: 4, pts: [100, 250, 100, 400] }]), () => 0);
  const all = streetFurniture(field, context(field, { cover: () => AreaKind.Park, nearRide: () => true }));
  for (const kind of ["signal", "crossingSign", "bench", "bin", "bollard", "lantern", "planterTree", "bikeRack"] as const) expect(spots(all, kind).length).toBe(0);
});

test("lamp styles: curved arms on main streets, square-post arms on side streets and by town water, lanterns in the old town", () => {
  const w = world([{ kind: RoadKind.Secondary, width: 7, pts: [100, 0, 100, 400] }, { kind: RoadKind.Minor, width: 5.5, pts: [300, 0, 300, 400] }], { water: [{ kind: AreaKind.Water, seed: 1, rings: [square(500, 0, 100)], level: -2 }] });
  const field = new WorldField(w, () => 0), ctx = context(field);
  expect(lampStyle(field, ctx, 105, 50)).toBe("lampCurved");
  expect(lampStyle(field, ctx, 304, 50)).toBe("lamp");
  expect(lampStyle(field, ctx, 492, 50)).toBe("lamp");
  expect(lampStyle(field, context(field, { oldTown: () => 1 }), 304, 50)).toBe("lantern");
  // Beside the ride: curved where it is a main street.
  expect(lampStyle(field, context(field, { ride: () => ({ x: 200, z: 50, dx: 0, dz: 1, half: 4.6, d: 5.5 }) }), 205.5, 50)).toBe("lampCurved");
});

test("a junction drawn as several nodes with a slip lane: one signal per approach on its outer kerb, none on the island or inside; no lamp there either", () => {
  // Two secondaries crossing at (200, 200), split at the nodes; a one-way slip lane from the west
  // arm (170, 200) to the south arm (200, 230) cuts the corner, leaving a triangular island.
  const roads: WorldRoad[] = [
    { kind: RoadKind.Secondary, width: 7, pts: [0, 200, 170, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [170, 200, 200, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [200, 200, 400, 200] },
    { kind: RoadKind.Secondary, width: 7, pts: [200, 0, 200, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [200, 200, 200, 230] }, { kind: RoadKind.Secondary, width: 7, pts: [200, 230, 200, 400] },
    { kind: RoadKind.Tertiary, width: 5, pts: [170, 200, 176, 215, 185, 224, 200, 230], sec: [0, 0, 0] },
  ];
  const field = new WorldField(world(roads, { sections: [{ oneway: 1, lanes: 1 }] }), () => 0), ctx = context(field);
  const signals = spots(streetFurniture(field, ctx), "signal"), areas = junctionAreas(field, ctx);
  expect(areas.length).toBe(1);
  expect(signals.length).toBe(4);
  // The island between the slip lane and the crossing.
  const island = [170, 200, 200, 200, 200, 230, 185, 224, 176, 215];
  for (const s of signals) { expect(areas.some(a => insideConvex(a, s.x, s.z))).toBe(false); expect(insideConvex(island, s.x, s.z)).toBe(false); }
  // One per approach: all four directions, none twice.
  const dirs = signals.map(s => { const f = faces(s.yaw); return Math.abs(f.x) > Math.abs(f.z) ? (f.x > 0 ? "E" : "W") : (f.z > 0 ? "S" : "N"); });
  expect(new Set(dirs).size).toBe(4);
  // Street lights keep out of the junction's area and off its island.
  const lights: number[] = streetLights(field, { x0: 0, z0: 0, x1: 512, z1: 512, street: { town: () => true, ride: () => 99 }, urban: () => .6, city: () => false, clear: () => true, taken: [], areas });
  for (let i = 0; i < lights.length; i += 3) { expect(areas.some(a => insideConvex(a, lights[i], lights[i + 1]))).toBe(false); expect(insideConvex(island, lights[i], lights[i + 1])).toBe(false); }
});

test("signals: none facing a one-way street that only leaves the junction; none on a median narrower than 3 m", () => {
  // A crossroads of secondaries; the east arm one-way away from the junction.
  const roads: WorldRoad[] = [{ kind: RoadKind.Secondary, width: 7, pts: [200, 0, 200, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [200, 200, 200, 400] }, { kind: RoadKind.Secondary, width: 7, pts: [0, 200, 200, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [200, 200, 400, 200], sec: [0] }];
  const field = new WorldField(world(roads, { sections: [{ oneway: 1, lanes: 2 }] }), () => 0), signals = spots(streetFurniture(field, context(field)), "signal");
  expect(signals.length).toBe(3);
  for (const s of signals) expect(s.x > 205 && Math.abs(s.z - 200) < 10 && faces(s.yaw).x > .9).toBe(false);
  // A dual carriageway (two one-way halves 1.5 m apart, kerb to kerb; traffic keeps right) crossing
  // a secondary: the approaches' heads stand on the outer kerbs, never on the median between them.
  const dual = new WorldField(world([
    { kind: RoadKind.Secondary, width: 7, pts: [195.75, 0, 195.75, 200], sec: [0] }, { kind: RoadKind.Secondary, width: 7, pts: [195.75, 200, 195.75, 400], sec: [0] },
    { kind: RoadKind.Secondary, width: 7, pts: [204.25, 400, 204.25, 200], sec: [0] }, { kind: RoadKind.Secondary, width: 7, pts: [204.25, 200, 204.25, 0], sec: [0] },
    { kind: RoadKind.Secondary, width: 7, pts: [0, 200, 195.75, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [195.75, 200, 204.25, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [204.25, 200, 400, 200] },
  ], { sections: [{ oneway: 1, lanes: 2 }] }), () => 0);
  const heads = spots(streetFurniture(dual, context(dual)), "signal");
  expect(heads.length).toBe(4);
  for (const s of heads) expect(Math.abs(s.x - 200) < 1).toBe(false);
});
